import { MathUtils, PerspectiveCamera, Spherical, Vector3, type Sphere } from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CameraFlight, type FlightPose, type FlightSample } from '../math/camera-flight.ts';
import type { CameraNavigationLimits, PartFocusTarget } from './contracts.ts';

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

/** A flight owns its goal, elapsed time, and last rendered timestamp together. */
interface FlightState {
  readonly type: 'flight';
  readonly goal: PartFocusTarget;
  readonly path: CameraFlight;
  elapsedMs: number;
  lastTime: number | null;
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

/** Fixed DOM and notification dependencies for camera navigation. */
export interface CameraRigOptions {
  readonly element: HTMLElement;
  readonly limits?: CameraNavigationLimits;
  /** Requests camera/input work on the next frame. */
  readonly invalidate: () => void;
  /** Called only when isInteractive changes, after the camera operation finishes. */
  readonly onInteractivityChange: () => void;
}

/** Owns the camera, navigation input, framing, and damping lifetime. */
export class CameraRig {
  readonly camera = new PerspectiveCamera(50, 1, 0.01, 100);
  #controls: OrbitControls;
  #navigation: NavigationState | FlightState | 'disposed' = 'idle';
  #options: CameraRigOptions;
  #limits: CameraNavigationLimits;
  #bounds: Sphere | null = null;
  #inputListeners = new AbortController();
  #sample = createCameraSample();
  #offset = new Vector3();
  #resetPosition = new Vector3();
  #resetTarget = new Vector3();

  constructor(options: CameraRigOptions) {
    this.#options = options;
    const min = options.limits?.minPolarAngle ?? 0;
    const max = options.limits?.maxPolarAngle ?? Math.PI;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max > Math.PI || min > max) {
      throw new Error('Camera polar limits must satisfy 0 <= min <= max <= PI.');
    }
    this.#limits = Object.freeze({ minPolarAngle: min, maxPolarAngle: max });
    this.camera.position.set(0, 0.35, 3.2);
    // Capture runs before OrbitControls handles the same input and changes the pose.
    const inputOptions = { capture: true, signal: this.#inputListeners.signal };
    options.element.addEventListener('pointerdown', this.#onManualInput, inputOptions);
    options.element.addEventListener('wheel', this.#onManualInput, inputOptions);
    this.#controls = new OrbitControls(this.camera, options.element);
    this.#controls.minPolarAngle = min;
    this.#controls.maxPolarAngle = max;
    this.#controls.enableDamping = true;
    this.#observeControls();
  }

  /** A stationary press permits hover; camera motion and its inertia suspend it. */
  get isInteractive(): boolean {
    return this.#navigation === 'idle' || this.#navigation === 'armed';
  }

  /** Updates projection for a nonzero viewport. */
  resize(width: number, height: number): void {
    if (this.#navigation === 'disposed' || width <= 0 || height <= 0) {
      return;
    }
    const previousAspect = this.camera.aspect;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const flight = this.#navigation;
    if (typeof flight === 'object' && previousAspect !== this.camera.aspect) {
      // Keep the displayed pose, speed, and remaining time. Only the goal distance changes.
      this.#navigation = this.#createFlight(
        flight.goal,
        flight.path.sample(flight.elapsedMs, this.#sample),
        Math.max(1, flight.path.durationMs - flight.elapsedMs),
        flight.lastTime,
      );
      this.#options.invalidate();
    }
  }

  /** Stops the flight clock while its canvas has no drawable area. */
  pause(): void {
    if (typeof this.#navigation === 'object') {
      this.#navigation.lastTime = null;
    }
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
    const current = typeof this.#navigation === 'object' ? this.#navigation : null;
    const from = current ? current.path.sample(current.elapsedMs, this.#sample) : this.#readPose();
    const flight = this.#createFlight(goal, from, 1200, current?.lastTime ?? null);
    const end = flight.path.sample(flight.path.durationMs, createCameraSample());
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
    this.#setNavigation(flight);
    this.#options.invalidate();
  }

  /** Fits the narrower view cone and starts a new navigation lifetime atomically. */
  fitToSphere(sphere: Sphere): void {
    if (this.#navigation === 'disposed') {
      return;
    }

    this.#bounds = sphere.clone();
    this.#resetControls();
    const controls = this.#controls;
    this.#unobserveControls();
    try {
      const radius = Math.max(sphere.radius, 0.01);
      const distance = this.#fitDistance(radius);
      this.camera.position.set(1, 0.35, 1).normalize().multiplyScalar(distance).add(sphere.center);
      controls.target.copy(sphere.center);
      this.#updateDistanceLimits(sphere.radius);
      controls.saveState();
      controls.update();
      this.#updateCamera();
    } finally {
      controls.enableDamping = true;
      this.#observeControls();
    }
    this.#navigate('reset');
  }

  /** Advances camera motion before picking and returns whether another frame is needed. */
  update(timeMs = performance.now()): boolean {
    const flight = this.#navigation;
    if (typeof flight === 'object') {
      if (flight.lastTime === null) {
        this.#resetControls();
      } else {
        flight.elapsedMs = Math.min(
          flight.path.durationMs,
          flight.elapsedMs + Math.max(0, timeMs - flight.lastTime),
        );
      }
      flight.lastTime = timeMs;
      const pose = flight.path.sample(flight.elapsedMs, this.#sample);
      this.#unobserveControls();
      try {
        this.#controls.enableDamping = false;
        this.#controls.minDistance = 1e-6;
        this.#controls.maxDistance = Infinity;
        this.#controls.target.copy(pose.target);
        this.camera.position.copy(pose.target).add(this.#offset.setFromSpherical(pose.orbit));
        this.#controls.update();
        this.#updateCamera();
      } finally {
        this.#observeControls();
      }
      if (flight.elapsedMs >= flight.path.durationMs) {
        this.#restoreNavigation(flight.goal.bounds.radius);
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
    this.#navigation = 'disposed';
    this.#inputListeners.abort();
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
    const state = typeof this.#navigation === 'object' ? 'idle' : this.#navigation;
    this.#setNavigation(NAVIGATION_TRANSITIONS[state][event]);
    if (
      event === 'change' ||
      event === 'reset' ||
      (event === 'end' && this.#navigation === 'settling')
    ) {
      this.#options.invalidate();
    }
  }

  #setNavigation(state: NavigationState | FlightState): void {
    const wasInteractive = this.isInteractive;
    this.#navigation = state;
    if (wasInteractive !== this.isInteractive) {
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

  #createFlight(
    goal: PartFocusTarget,
    from: FlightSample,
    durationMs: number,
    lastTime: number | null,
  ): FlightState {
    const direction =
      goal.direction?.clone() ?? goal.bounds.center.clone().sub(this.#bounds!.center);
    if (direction.lengthSq() < 1e-16) {
      direction.set(Math.sin(from.orbit.theta), 0, Math.cos(from.orbit.theta));
    }
    const orbit = new Spherical().setFromVector3(direction.normalize());
    orbit.phi = MathUtils.clamp(orbit.phi, this.#limits.minPolarAngle, this.#limits.maxPolarAngle);
    orbit.radius = this.#fitDistance(goal.bounds.radius) * goal.distanceFactor;
    const to: FlightPose = { target: goal.bounds.center, orbit };
    const angle = orbit.theta - from.orbit.theta;
    return {
      type: 'flight',
      goal,
      elapsedMs: 0,
      lastTime,
      path: new CameraFlight({
        from,
        to,
        durationMs,
        limits: this.#limits,
        arcHeight: 1.25 * this.#bounds!.radius * Math.sin(angle / 2) ** 2,
      }),
    };
  }

  #resetControls(): void {
    this.#resetPosition.copy(this.camera.position);
    this.#resetTarget.copy(this.#controls.target);
    this.#unobserveControls();
    this.#controls.disconnect();
    try {
      // Drain old damping, then restore the displayed pose before any render or callback.
      this.#controls.enableDamping = false;
      this.#controls.update();
      this.camera.position.copy(this.#resetPosition);
      this.#controls.target.copy(this.#resetTarget);
      this.#controls.update();
    } finally {
      this.#controls.connect(this.#options.element);
      this.#observeControls();
    }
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

  #onManualInput = (): void => {
    if (typeof this.#navigation !== 'object') {
      return;
    }
    this.#restoreNavigation(this.#navigation.goal.bounds.radius);
    this.#setNavigation('idle');
    this.#options.invalidate();
  };

  #onNavigationStart = (): void => this.#navigate('start');
  #onNavigationEnd = (): void => this.#navigate('end');
  #onViewChange = (): void => this.#navigate('change');
}
