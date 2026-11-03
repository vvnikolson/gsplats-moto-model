import { MathUtils, PerspectiveCamera, Spherical, Vector3, type Sphere } from 'three/webgpu';
import { OrbitNavigation } from './OrbitNavigation.ts';
import {
  CameraFlight,
  createFlightSample,
  type FlightPose,
  type FlightSample,
} from '../../math/index.ts';
import type { CameraNavigationLimits, NavigationCommand } from '../contracts.ts';

/** A resolved view in world coordinates. The camera copies it when accepting a command. */
export interface PartFocusTarget {
  readonly bounds: Sphere;
  /** Null lets the camera choose an outward view from the assembly center. */
  readonly direction: Vector3 | null;
  readonly distanceFactor: number;
}

/** Three.js coordinates are allocated at the camera boundary; trajectory math only writes numbers. */
interface CameraSample extends FlightSample {
  readonly target: Vector3;
  readonly orbit: Spherical;
  readonly targetVelocity: Vector3;
}

function createCameraSample(): CameraSample {
  return {
    target: new Vector3(),
    orbit: new Spherical(),
    targetVelocity: new Vector3(),
    radialVelocity: 0,
    polarVelocity: 0,
    azimuthVelocity: 0,
  };
}

/** Armed means pressed without motion; settling means inertia after release. */
type NavigationState = 'idle' | 'armed' | 'moving' | 'settling';
type NavigationEvent = 'start' | 'change' | 'end' | 'settled' | 'reset';

// Position and linear speed scale with the view; angular speed stays in radians per second.
const FOCUS_RELATIVE_POSITION_TOLERANCE = 1e-7;
const FOCUS_RELATIVE_LINEAR_SPEED_TOLERANCE = 1e-7;
const FOCUS_ANGULAR_SPEED_TOLERANCE = 1e-7;
const FOCUS_ROUNDOFF_MARGIN = 16 * Number.EPSILON;
const MIN_ORBIT_RADIUS_FACTOR = 1.5;
const MAX_OVERVIEW_DISTANCE_FACTOR = 2;

// Armed input preserves hover; resuming an unsettled camera preserves motion.
const NAVIGATION_TRANSITIONS: Record<NavigationState, Record<NavigationEvent, NavigationState>> = {
  idle: { start: 'armed', change: 'settling', end: 'idle', settled: 'idle', reset: 'idle' },
  armed: { start: 'armed', change: 'moving', end: 'idle', settled: 'armed', reset: 'idle' },
  moving: { start: 'moving', change: 'moving', end: 'settling', settled: 'moving', reset: 'idle' },
  settling: {
    start: 'moving',
    change: 'settling',
    end: 'settling',
    settled: 'idle',
    reset: 'idle',
  },
};

/** Fixed camera policy and frame notifications. Input arrives as numeric commands. */
export interface CameraRigOptions {
  readonly limits?: CameraNavigationLimits;
  /** Requests camera/input work on the next frame. */
  readonly invalidate: () => void;
  /** Called only when isInteractive changes, after the camera operation finishes. */
  readonly onInteractivityChange: () => void;
}

/** Owns the camera, navigation input, framing, and damping lifetime. */
export class CameraRig {
  readonly camera = new PerspectiveCamera(50, 1, 0.01, 100);
  #controls: OrbitNavigation;
  #navigation: NavigationState | 'disposed' = 'idle';
  #flight: CameraFlight | null = null;
  #focusGoal: PartFocusTarget | null = null;
  #flightElapsedMs = 0;
  #lastFlightTime: number | null = null;
  #options: CameraRigOptions;
  #limits: CameraNavigationLimits;
  #bounds: Sphere | null = null;
  #sample = createCameraSample();
  readonly #numericSample = createFlightSample();
  #offset = new Vector3();

  constructor(options: CameraRigOptions) {
    this.#options = options;
    const min = options.limits?.minPolarAngle ?? 0;
    const max = options.limits?.maxPolarAngle ?? Math.PI;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max > Math.PI || min > max) {
      throw new Error('Camera polar limits must satisfy 0 <= min <= max <= PI.');
    }
    this.#limits = Object.freeze({ minPolarAngle: min, maxPolarAngle: max });
    this.camera.position.set(0, 0.35, 3.2);
    this.#controls = new OrbitNavigation(this.camera);
    this.#controls.minPolarAngle = min;
    this.#controls.maxPolarAngle = max;
    this.#controls.enableDamping = true;
    this.#observeControls();
  }

  /** A stationary press permits hover; camera motion and its inertia suspend it. */
  get isInteractive(): boolean {
    return this.#flight === null && (this.#navigation === 'idle' || this.#navigation === 'armed');
  }

  /** Updates projection for a nonzero viewport. */
  resize(width: number, height: number): void {
    if (this.#navigation === 'disposed' || width <= 0 || height <= 0) {
      return;
    }
    const previousAspect = this.camera.aspect;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.#flight && this.#focusGoal && previousAspect !== this.camera.aspect) {
      const from = this.#sampleFlight(this.#flight, this.#flightElapsedMs, this.#sample);
      const remaining = Math.max(1, this.#flight.durationMs - this.#flightElapsedMs);
      this.#setNavigation('idle', this.#createFlight(this.#focusGoal, from, remaining));
      this.#options.invalidate();
    }
  }

  /** Stops the flight clock while its canvas has no drawable area. */
  pause(): void {
    this.#lastFlightTime = null;
  }

  /** Queues a view command without changing selection or the rendered camera pose. */
  focus(target: PartFocusTarget): void {
    if (this.#navigation === 'disposed' || !this.#bounds) {
      return;
    }
    const goal: PartFocusTarget = {
      bounds: target.bounds.clone(),
      direction: target.direction?.clone() ?? null,
      distanceFactor: target.distanceFactor,
    };
    const from = this.#flight
      ? this.#sampleFlight(this.#flight, this.#flightElapsedMs, this.#sample)
      : this.#readPose();
    const flight = this.#createFlight(goal, from, 1200);
    const end = this.#sampleFlight(flight, flight.durationMs, createCameraSample());
    const viewScale = Math.max(from.orbit.radius, end.orbit.radius);
    // Size sets the visual tolerance. World coordinates only cover rounding far from the origin.
    const positionTolerance = Math.max(
      viewScale * FOCUS_RELATIVE_POSITION_TOLERANCE,
      Math.max(from.target.length(), end.target.length()) * FOCUS_ROUNDOFF_MARGIN,
    );
    const linearSpeedTolerance = viewScale * FOCUS_RELATIVE_LINEAR_SPEED_TOLERANCE;
    if (
      from.target.distanceToSquared(end.target) <= positionTolerance ** 2 &&
      this.#offset
        .setFromSpherical(from.orbit)
        .distanceToSquared(new Vector3().setFromSpherical(end.orbit)) <=
        positionTolerance ** 2 &&
      from.targetVelocity.lengthSq() <= linearSpeedTolerance ** 2 &&
      Math.abs(from.radialVelocity) <= linearSpeedTolerance &&
      Math.abs(from.polarVelocity) <= FOCUS_ANGULAR_SPEED_TOLERANCE &&
      Math.abs(from.azimuthVelocity) <= FOCUS_ANGULAR_SPEED_TOLERANCE
    ) {
      return;
    }
    this.#focusGoal = goal;
    this.#controls.cancel();
    this.#setNavigation('idle', flight);
    this.#options.invalidate();
  }

  /** Fits the narrower view cone and starts a new navigation lifetime atomically. */
  fitToSphere(sphere: Sphere): void {
    if (this.#navigation === 'disposed') {
      return;
    }

    this.#bounds = sphere.clone();
    this.#focusGoal = null;
    this.#controls.cancel();
    const controls = this.#controls;
    this.#unobserveControls();
    try {
      const radius = Math.max(sphere.radius, 0.01);
      const distance = this.#fitDistance(radius);
      this.camera.position.set(1, 0.35, 1).normalize().multiplyScalar(distance).add(sphere.center);
      controls.target.copy(sphere.center);
      this.#updateDistanceLimits(sphere.radius);
      controls.update();
      this.#updateCamera();
    } finally {
      controls.enableDamping = true;
      this.#observeControls();
    }
    this.#navigate('reset');
  }

  /** Advances camera motion before picking and returns whether another frame is needed. */
  update(timeMs: number): boolean {
    const flight = this.#flight;
    if (flight) {
      if (this.#lastFlightTime !== null) {
        this.#flightElapsedMs = Math.min(
          flight.durationMs,
          this.#flightElapsedMs + Math.max(0, timeMs - this.#lastFlightTime),
        );
      }
      this.#lastFlightTime = timeMs;
      const pose = this.#sampleFlight(flight, this.#flightElapsedMs, this.#sample);
      this.#controls.target.copy(pose.target);
      this.camera.position.copy(pose.target).add(this.#offset.setFromSpherical(pose.orbit));
      this.camera.lookAt(pose.target);
      this.#updateCamera();
      if (this.#flightElapsedMs >= flight.durationMs) {
        this.#restoreNavigation(this.#focusGoal!.bounds.radius);
        this.#setNavigation('idle');
        return false;
      }
      return true;
    }
    let changed = false;
    if (this.#navigation !== 'disposed' && !this.isInteractive) {
      changed = this.#controls.update();
      if (!changed) {
        // Stop ticking here: even a quiet update can leave subpixel inertia.
        this.#navigate('settled');
      }
    }
    this.#updateCamera();
    return changed;
  }

  /** Removes controls and listeners once. No change event is sent on disposal. */
  dispose(): void {
    if (this.#navigation === 'disposed') {
      return;
    }
    this.#setNavigation('disposed');
    this.#unobserveControls();
    this.#controls.dispose();
  }

  #observeControls(): void {
    this.#controls.addEventListener('start', this.#onNavigationStart);
    this.#controls.addEventListener('end', this.#onNavigationEnd);
    this.#controls.addEventListener('change', this.#onViewChange);
  }

  #unobserveControls(): void {
    this.#controls.removeEventListener('start', this.#onNavigationStart);
    this.#controls.removeEventListener('end', this.#onNavigationEnd);
    this.#controls.removeEventListener('change', this.#onViewChange);
  }

  #navigate(event: NavigationEvent): void {
    if (this.#navigation === 'disposed') {
      return;
    }
    const state = this.#navigation;
    this.#setNavigation(NAVIGATION_TRANSITIONS[state][event]);
    if (
      event === 'change' ||
      event === 'reset' ||
      (event === 'end' && this.#navigation === 'settling')
    ) {
      this.#options.invalidate();
    }
  }

  #setNavigation(state: NavigationState | 'disposed', flight: CameraFlight | null = null): void {
    const wasInteractive = this.isInteractive;
    this.#navigation = state;
    this.#flight = flight;
    this.#flightElapsedMs = 0;
    if (!flight) {
      this.#lastFlightTime = null;
    }
    if (state !== 'disposed' && wasInteractive !== this.isInteractive) {
      this.#options.onInteractivityChange();
    }
  }

  #fitDistance(radius: number): number {
    const vertical = MathUtils.degToRad(this.camera.fov / 2);
    const horizontal = Math.atan(Math.tan(vertical) * this.camera.aspect);
    return (Math.max(radius, 0.01) / Math.sin(Math.min(vertical, horizontal))) * 1.15;
  }

  #readPose(): CameraSample {
    this.#sample.target.copy(this.#controls.target);
    this.#sample.orbit.setFromVector3(
      this.#offset.subVectors(this.camera.position, this.#controls.target),
    );
    this.#sample.targetVelocity.set(0, 0, 0);
    this.#sample.radialVelocity = 0;
    this.#sample.polarVelocity = 0;
    this.#sample.azimuthVelocity = 0;
    return this.#sample;
  }

  /** Copies the unchanged numeric flight result into camera-owned Three scratch objects. */
  #sampleFlight(flight: CameraFlight, timeMs: number, target: CameraSample): CameraSample {
    const sample = flight.sample(timeMs, this.#numericSample);
    target.target.set(sample.target.x, sample.target.y, sample.target.z);
    target.orbit.set(sample.orbit.radius, sample.orbit.phi, sample.orbit.theta);
    target.targetVelocity.set(
      sample.targetVelocity.x,
      sample.targetVelocity.y,
      sample.targetVelocity.z,
    );
    target.radialVelocity = sample.radialVelocity;
    target.polarVelocity = sample.polarVelocity;
    target.azimuthVelocity = sample.azimuthVelocity;
    return target;
  }

  #createFlight(goal: PartFocusTarget, from: FlightSample, durationMs: number): CameraFlight {
    const direction =
      goal.direction?.clone() ?? goal.bounds.center.clone().sub(this.#bounds!.center);
    if (direction.lengthSq() < 1e-16) {
      direction.set(Math.sin(from.orbit.theta), 0, Math.cos(from.orbit.theta));
    }
    const orbit = new Spherical().setFromVector3(direction.normalize());
    orbit.phi = MathUtils.clamp(orbit.phi, this.#limits.minPolarAngle, this.#limits.maxPolarAngle);
    orbit.radius = this.#fitDistance(goal.bounds.radius) * goal.distanceFactor;
    const to: FlightPose = {
      target: { x: goal.bounds.center.x, y: goal.bounds.center.y, z: goal.bounds.center.z },
      orbit: { radius: orbit.radius, phi: orbit.phi, theta: orbit.theta },
    };
    const angle = orbit.theta - from.orbit.theta;
    return new CameraFlight({
      // Camera objects stop here; the numerical kernel snapshots plain coordinates.
      from: {
        target: { x: from.target.x, y: from.target.y, z: from.target.z },
        orbit: { radius: from.orbit.radius, phi: from.orbit.phi, theta: from.orbit.theta },
        targetVelocity: {
          x: from.targetVelocity.x,
          y: from.targetVelocity.y,
          z: from.targetVelocity.z,
        },
        radialVelocity: from.radialVelocity,
        polarVelocity: from.polarVelocity,
        azimuthVelocity: from.azimuthVelocity,
      },
      to,
      durationMs,
      limits: this.#limits,
      arcHeight: 1.25 * this.#bounds!.radius * Math.sin(angle / 2) ** 2,
    });
  }

  /** Commits world and projection matrices together for every navigation mode. */
  #updateCamera(): void {
    if (this.#bounds) {
      const distance = this.camera.position.distanceTo(this.#controls.target);
      this.camera.near = Math.max(Math.min(this.#bounds.radius, distance) / 1000, 1e-5);
      this.camera.far = Math.max(
        10,
        this.camera.position.distanceTo(this.#bounds.center) + this.#bounds.radius * 2,
      );
      this.camera.updateProjectionMatrix();
    }
    this.camera.updateMatrixWorld();
  }

  #restoreNavigation(radius: number): void {
    this.#controls.enableDamping = true;
    this.#updateDistanceLimits(radius);
  }

  /** One zoom policy for overview and focus; handoff always preserves the displayed pose. */
  #updateDistanceLimits(radius: number): void {
    const distance = this.camera.position.distanceTo(this.#controls.target);
    this.#controls.minDistance = Math.min(
      Math.max(radius, 0.01) * MIN_ORBIT_RADIUS_FACTOR,
      distance,
    );
    this.#controls.maxDistance = Math.max(
      this.#fitDistance(this.#bounds!.radius) * MAX_OVERVIEW_DISTANCE_FACTOR,
      distance,
    );
  }

  /** Browser adapters supply commands; only update() advances camera motion. */
  navigate(command: NavigationCommand): void {
    if (this.#navigation === 'disposed') {
      return;
    }
    if (
      ('x' in command && (!Number.isFinite(command.x) || !Number.isFinite(command.y))) ||
      ('scale' in command && (!Number.isFinite(command.scale) || command.scale <= 0))
    ) {
      throw new RangeError('Invalid navigation command.');
    }
    if (command.type !== 'end' && this.#flight && this.#focusGoal) {
      this.#restoreNavigation(this.#focusGoal.bounds.radius);
      this.#setNavigation('idle');
    }
    this.#controls.input(command);
  }

  #onNavigationStart = (): void => this.#navigate('start');
  #onNavigationEnd = (): void => this.#navigate('end');
  #onViewChange = (): void => this.#navigate('change');
}
