import { MathUtils, PerspectiveCamera, Spherical, Vector3, type Sphere } from 'three/webgpu';
import {
  CameraFlight,
  createFlightSample,
  type FlightPose,
  type FlightSample,
} from '../../math/index.ts';
import type { CameraNavigationLimits, CameraPose, NavigationCommand } from '../contracts.ts';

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

/** Manual navigation policy. Focused orbit and zoom start once the flight arrives. */
export type CameraNavigationMode = 'free' | 'focus-orbit';

// Position and linear speed scale with the view; angular speed stays in radians per second.
const FOCUS_RELATIVE_POSITION_TOLERANCE = 1e-7;
const FOCUS_RELATIVE_LINEAR_SPEED_TOLERANCE = 1e-7;
const FOCUS_ANGULAR_SPEED_TOLERANCE = 1e-7;
const FOCUS_ROUNDOFF_MARGIN = 16 * Number.EPSILON;
const MIN_ORBIT_RADIUS_FACTOR = 1.5;
const MAX_OVERVIEW_DISTANCE_FACTOR = 2;
const POLE_MARGIN = 1e-6;

/** Keeps equivalent revolutions out of public snapshots and removes negative zero. */
function wrapAzimuth(angle: number): number {
  if (angle >= -Math.PI && angle < Math.PI) {
    return angle === 0 ? 0 : angle;
  }
  const wrapped = (((angle % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
  return wrapped === 0 ? 0 : wrapped;
}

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
}

/** Owns the camera, navigation input, framing, and damping lifetime. */
export class CameraRig {
  readonly camera = new PerspectiveCamera(50, 1, 0.01, 100);
  readonly #target = new Vector3();
  readonly #orbit = new Spherical();
  readonly #pan = new Vector3();
  readonly #axis = new Vector3();
  #thetaDelta = 0;
  #phiDelta = 0;
  #zoomScale = 1;
  #minDistance = 0;
  #maxDistance = Infinity;
  #navigation: NavigationState | 'disposed' = 'idle';
  #navigationMode: CameraNavigationMode = 'free';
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
    const lower = Math.max(min, POLE_MARGIN);
    const upper = Math.min(max, Math.PI - POLE_MARGIN);
    if (lower > upper) {
      throw new RangeError('Camera polar limits must exclude the poles.');
    }
    this.#limits = Object.freeze({ minPolarAngle: lower, maxPolarAngle: upper });
    this.#orbit.setFromVector3(new Vector3(0, 0.35, 3.2));
    this.#orbit.phi = MathUtils.clamp(this.#orbit.phi, lower, upper);
    this.#updateCamera();
  }

  /** Copies only the displayed orbit, never a flight goal or mutable scratch buffer. */
  getPose(): CameraPose {
    return Object.freeze({
      target: Object.freeze({ x: this.#target.x, y: this.#target.y, z: this.#target.z }),
      azimuth: this.#orbit.theta,
      polar: this.#orbit.phi,
      distance: this.#orbit.radius,
    });
  }

  /** Validates before cancelling motion, then commits pose, clipping and navigation together. */
  setPose(pose: CameraPose): void {
    if (this.#navigation === 'disposed') {
      return;
    }
    if (this.#navigationMode === 'focus-orbit') {
      throw new Error('Cannot set the camera pose in focus-orbit mode.');
    }
    if (!this.#bounds) {
      throw new Error('Camera pose requires a loaded assembly.');
    }
    const orbit = this.#validatedOrbit(pose, this.#bounds);
    if (this.#target.equals(pose.target)) {
      this.#interruptFlight();
    } else {
      this.clearFocus();
    }
    this.#cancelInput();
    this.#target.copy(pose.target);
    this.#orbit.copy(orbit);
    this.#updateCamera();
    this.#updateDistanceLimits(this.#focusGoal?.bounds.radius ?? this.#bounds.radius);
    this.#navigate('reset');
  }

  /** Validation uses a candidate so rejected input cannot disturb motion or working buffers. */
  #validatedOrbit(pose: CameraPose, bounds: Sphere): Spherical {
    // JavaScript callers do not receive TypeScript's structural checks.
    if (!pose || typeof pose !== 'object' || !pose.target || typeof pose.target !== 'object') {
      throw new RangeError('Invalid camera pose.');
    }
    const { target, azimuth, polar, distance } = pose;
    if (
      ![target.x, target.y, target.z, azimuth, polar, distance].every(Number.isFinite) ||
      distance <= 0 ||
      polar < 0 ||
      polar > Math.PI
    ) {
      throw new RangeError('Invalid camera pose.');
    }
    const orbit = new Spherical(
      distance,
      MathUtils.clamp(polar, this.#limits.minPolarAngle, this.#limits.maxPolarAngle),
      wrapAzimuth(azimuth),
    );
    const position = new Vector3().setFromSpherical(orbit).add(target);
    // Finite input can still overflow or lose the entire offset far from the origin.
    const offset = position.clone().sub(target);
    const reach =
      Math.hypot(
        position.x - bounds.center.x,
        position.y - bounds.center.y,
        position.z - bounds.center.z,
      ) +
      bounds.radius * 2;
    if (
      !Number.isFinite(reach) ||
      !Number.isFinite(position.lengthSq()) ||
      !Number.isFinite(offset.lengthSq()) ||
      offset.lengthSq() === 0
    ) {
      throw new RangeError('Camera pose cannot be represented by the camera.');
    }
    return orbit;
  }

  /** A stationary press permits hover; camera motion and its inertia suspend it. */
  get isInteractive(): boolean {
    return this.#flight === null && (this.#navigation === 'idle' || this.#navigation === 'armed');
  }

  /** Reached focus survives orbit/zoom. An interrupted approach or a pan releases it. */
  get isFocused(): boolean {
    return this.#focusGoal !== null;
  }

  /** Cancels focus at the displayed pose. Focused orbit also loses its manual input. */
  clearFocus(): void {
    if (this.#navigation === 'disposed' || !this.#focusGoal) {
      return;
    }
    if (this.#flight) {
      this.#updateDistanceLimits(this.#focusGoal.bounds.radius);
    }
    this.#focusGoal = null;
    this.#setFlight(null);
    if (this.#navigationMode === 'focus-orbit') {
      this.#resetManualMotion();
    }
    this.#options.invalidate();
  }

  get #hasPendingInput(): boolean {
    return (
      this.#thetaDelta !== 0 ||
      this.#phiDelta !== 0 ||
      this.#zoomScale !== 1 ||
      this.#pan.lengthSq() !== 0
    );
  }

  /** A held drag can suspend hover after motion stops; it must not keep the render loop awake. */
  get needsUpdate(): boolean {
    return this.#flight !== null || this.#navigation === 'settling' || this.#hasPendingInput;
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
      this.#setFlight(this.#createFlight(this.#focusGoal, from, remaining));
      this.#options.invalidate();
    }
  }

  /** Stops the flight clock while its canvas has no drawable area. */
  pause(): void {
    this.#lastFlightTime = null;
  }

  /** Switches manual input policy at the current pose, keeping any accepted flight. */
  setNavigationMode(mode: CameraNavigationMode): void {
    if (this.#navigation === 'disposed' || this.#navigationMode === mode) {
      return;
    }
    this.#navigationMode = mode;
    this.#resetManualMotion();
    this.#options.invalidate();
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
    this.#resetManualMotion();
    this.#focusGoal = goal;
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
      this.#setFlight(null);
      this.#updateDistanceLimits(goal.bounds.radius);
      return;
    }
    this.#setFlight(flight);
    this.#options.invalidate();
  }

  /** Commits scene bounds and one view. Invalid initial poses fall back to the fitted overview. */
  fitToSphere(sphere: Sphere, initialPose?: CameraPose): boolean {
    if (this.#navigation === 'disposed') {
      return false;
    }
    let restored = false;
    let target = sphere.center;
    let orbit = new Spherical().setFromVector3(new Vector3(1, 0.35, 1));
    orbit.radius = this.#fitDistance(sphere.radius);
    orbit.phi = MathUtils.clamp(orbit.phi, this.#limits.minPolarAngle, this.#limits.maxPolarAngle);
    if (initialPose) {
      try {
        orbit = this.#validatedOrbit(initialPose, sphere);
        target = new Vector3().copy(initialPose.target);
        restored = true;
      } catch (error: unknown) {
        if (!(error instanceof RangeError)) {
          throw error;
        }
      }
    }
    // No observer sees an overview followed by a restore: bounds and the chosen orbit commit once.
    this.#bounds = sphere.clone();
    this.#setFlight(null);
    this.#focusGoal = null;
    this.#cancelInput();
    this.#target.copy(target);
    this.#orbit.copy(orbit);
    this.#updateCamera();
    this.#updateDistanceLimits(sphere.radius);
    this.#navigate('reset');
    return restored;
  }

  /** Advances camera motion before picking and returns whether another frame is needed. */
  update(timeMs: number): boolean {
    if (this.#navigation === 'disposed') {
      return false;
    }
    if (this.#flight && this.#hasPendingInput) {
      // Test manual input against the displayed pose, using this focus's distance limits.
      this.#updateDistanceLimits(this.#focusGoal!.bounds.radius);
      const moving = this.#updateInput();
      if (!moving) {
        // A clamped delta must not wake up later when the flight leaves the limit.
        this.#cancelInput();
        this.#navigate('settled');
      }
      if (!this.#flight) {
        return this.needsUpdate;
      }
    }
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
      this.#target.copy(pose.target);
      this.#orbit.copy(pose.orbit);
      this.#updateCamera();
      if (this.#flightElapsedMs >= flight.durationMs) {
        this.#updateDistanceLimits(this.#focusGoal!.bounds.radius);
        // Flight completion must not release a pointer that is still held down.
        this.#setFlight(null);
        return this.needsUpdate;
      }
      return true;
    }
    let changed = false;
    if (!this.isInteractive) {
      changed = this.#updateInput();
      if (!changed) {
        // Stop ticking here: even a quiet update can leave subpixel inertia.
        this.#cancelInput();
        this.#navigate('settled');
      }
    }
    return changed;
  }

  /** Ends motion once. No change event is sent on disposal. */
  dispose(): void {
    if (this.#navigation === 'disposed') {
      return;
    }
    this.#setNavigation('disposed');
    this.#setFlight(null);
    this.#focusGoal = null;
    this.#cancelInput();
  }

  #cancelInput(): void {
    this.#thetaDelta = this.#phiDelta = 0;
    this.#zoomScale = 1;
    this.#pan.set(0, 0, 0);
  }

  #resetManualMotion(): void {
    this.#cancelInput();
    // The browser still owns the contact, so its next move arrives without a new start.
    const held = this.#navigation === 'armed' || this.#navigation === 'moving';
    this.#setNavigation(held ? 'armed' : 'idle');
  }

  /** Damping changes the owned orbit; camera transforms are only its projection. */
  #updateInput(): boolean {
    const { x, y, z } = this.camera.position;
    const targetX = this.#target.x,
      targetY = this.#target.y,
      targetZ = this.#target.z;
    const { theta, phi, radius } = this.#orbit;
    const amount = 0.05;
    this.#orbit.theta += this.#thetaDelta * amount;
    this.#orbit.phi = MathUtils.clamp(
      this.#orbit.phi + this.#phiDelta * amount,
      this.#limits.minPolarAngle,
      this.#limits.maxPolarAngle,
    );
    this.#orbit.radius = MathUtils.clamp(
      this.#orbit.radius * this.#zoomScale,
      this.#minDistance,
      this.#maxDistance,
    );
    this.#target.addScaledVector(this.#pan, amount);
    const targetMovement =
      (targetX - this.#target.x) ** 2 +
      (targetY - this.#target.y) ** 2 +
      (targetZ - this.#target.z) ** 2;
    this.#updateCamera();
    const position = this.camera.position;
    const targetChanged =
      targetX !== this.#target.x || targetY !== this.#target.y || targetZ !== this.#target.z;
    if (targetChanged) {
      this.clearFocus();
    } else if (
      theta !== this.#orbit.theta ||
      phi !== this.#orbit.phi ||
      radius !== this.#orbit.radius
    ) {
      this.#interruptFlight();
    }
    this.#thetaDelta *= 1 - amount;
    this.#phiDelta *= 1 - amount;
    this.#pan.multiplyScalar(1 - amount);
    this.#zoomScale = 1;
    return (
      (position.x - x) ** 2 + (position.y - y) ** 2 + (position.z - z) ** 2 > 1e-12 ||
      targetMovement > 1e-12
    );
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

  #setNavigation(state: NavigationState | 'disposed'): void {
    this.#navigation = state;
  }

  /** An interrupted approach cannot claim its destination. A nearly finished one may keep focus. */
  #interruptFlight(): void {
    if (!this.#flight) {
      return;
    }
    const goal = this.#focusGoal!;
    const viewScale = Math.max(
      this.#orbit.radius,
      this.#fitDistance(goal.bounds.radius) * goal.distanceFactor,
    );
    const positionTolerance = Math.max(
      viewScale * FOCUS_RELATIVE_POSITION_TOLERANCE,
      Math.max(this.#target.length(), goal.bounds.center.length()) * FOCUS_ROUNDOFF_MARGIN,
    );
    if (this.#target.distanceToSquared(goal.bounds.center) > positionTolerance ** 2) {
      this.clearFocus();
      return;
    }
    this.#updateDistanceLimits(goal.bounds.radius);
    this.#setFlight(null);
  }

  /** Flight clocks are independent of pressed/dragging pointer state. */
  #setFlight(flight: CameraFlight | null): void {
    this.#flight = flight;
    this.#flightElapsedMs = 0;
    if (!flight) {
      this.#lastFlightTime = null;
    }
  }

  #fitDistance(radius: number): number {
    const vertical = MathUtils.degToRad(this.camera.fov / 2);
    const horizontal = Math.atan(Math.tan(vertical) * this.camera.aspect);
    return (Math.max(radius, 0.01) / Math.sin(Math.min(vertical, horizontal))) * 1.15;
  }

  #readPose(): CameraSample {
    this.#sample.target.copy(this.#target);
    this.#sample.orbit.copy(this.#orbit);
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
    this.#orbit.theta = wrapAzimuth(this.#orbit.theta);
    this.camera.position.copy(this.#target).add(this.#offset.setFromSpherical(this.#orbit));
    this.camera.lookAt(this.#target);
    if (this.#bounds) {
      const distance = this.#orbit.radius;
      // A restored close-up may be smaller than the usual near-plane floor.
      this.camera.near = Math.max(
        Math.min(this.#bounds.radius, distance) / 1000,
        Math.min(1e-5, distance / 1000),
      );
      this.camera.far = Math.max(
        10,
        Math.hypot(
          this.camera.position.x - this.#bounds.center.x,
          this.camera.position.y - this.#bounds.center.y,
          this.camera.position.z - this.#bounds.center.z,
        ) +
          this.#bounds.radius * 2,
      );
      this.camera.updateProjectionMatrix();
    }
    this.camera.updateMatrixWorld();
  }

  /** One zoom policy for overview and focus; handoff always preserves the displayed pose. */
  #updateDistanceLimits(radius: number): void {
    const distance = this.#orbit.radius;
    this.#minDistance = Math.min(Math.max(radius, 0.01) * MIN_ORBIT_RADIUS_FACTOR, distance);
    this.#maxDistance = Math.max(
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
    if (
      ('x' in command && command.x === 0 && command.y === 0) ||
      ('scale' in command && command.scale === 1)
    ) {
      return;
    }
    if (command.type === 'start' || command.type === 'end') {
      this.#navigate(command.type);
      return;
    }
    // Track contact lifetime during flight, but discard deltas before they can accumulate.
    if (
      this.#navigationMode === 'focus-orbit' &&
      (command.type === 'pan' || this.#flight !== null || this.#focusGoal === null)
    ) {
      return;
    }
    switch (command.type) {
      case 'orbit':
        this.#thetaDelta -= command.x * 2 * Math.PI;
        this.#phiDelta -= command.y * 2 * Math.PI;
        break;
      case 'pan': {
        const reach = 2 * this.#orbit.radius * Math.tan(MathUtils.degToRad(this.camera.fov / 2));
        this.#pan.addScaledVector(
          this.#axis.setFromMatrixColumn(this.camera.matrix, 0),
          -command.x * reach,
        );
        this.#pan.addScaledVector(
          this.#axis.setFromMatrixColumn(this.camera.matrix, 1),
          command.y * reach,
        );
        break;
      }
      case 'dolly':
        this.#zoomScale *= command.scale;
        break;
    }
    this.#navigate('change');
  }
}
