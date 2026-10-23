import { MathUtils, PerspectiveCamera, type Sphere } from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/** Armed means pressed without motion; settling means inertia after release. */
type NavigationState = 'idle' | 'armed' | 'moving' | 'settling';
type NavigationEvent = 'start' | 'change' | 'end' | 'settled' | 'reset';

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
  /** Requests camera/input work on the next frame. */
  readonly invalidate: () => void;
  /** Called only when isInteractive changes, after the camera operation finishes. */
  readonly onInteractivityChange: () => void;
}

/** Owns the camera, navigation input, framing, and damping lifetime. */
export class CameraRig {
  readonly camera = new PerspectiveCamera(50, 1, 0.01, 100);
  #controls: OrbitControls;
  #navigation: NavigationState | 'disposed' = 'idle';
  #options: CameraRigOptions;

  constructor(options: CameraRigOptions) {
    this.#options = options;
    this.camera.position.set(0, 0.35, 3.2);
    this.#controls = new OrbitControls(this.camera, options.element);
    this.#controls.enableDamping = true;
    this.#observeControls();
  }

  /** A stationary press permits hover; camera motion and its inertia suspend it. */
  get isInteractive(): boolean {
    return this.#navigation === 'idle' || this.#navigation === 'armed';
  }

  /** Updates projection for a nonzero viewport. */
  resize(width: number, height: number): void {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /** Fits the narrower view cone and starts a new navigation lifetime atomically. */
  fitToSphere(sphere: Sphere): void {
    if (this.#navigation === 'disposed') {
      return;
    }

    const controls = this.#controls;
    // disconnect() removes DOM input only. Hide reset/update events until the pose is final.
    this.#unobserveControls();
    controls.disconnect();
    try {
      // reset() alone retains inertia. A non-damped update drains it before fitting.
      controls.enableDamping = false;
      controls.update();

      const radius = Math.max(sphere.radius, 0.01);
      const halfVerticalFov = MathUtils.degToRad(this.camera.fov / 2);
      const halfHorizontalFov = Math.atan(Math.tan(halfVerticalFov) * this.camera.aspect);
      const distance = radius / Math.sin(Math.min(halfVerticalFov, halfHorizontalFov));
      this.camera.position
        .set(1, 0.35, 1)
        .normalize()
        .multiplyScalar(distance * 1.15)
        .add(sphere.center);
      this.camera.near = Math.max(distance / 1000, 0.001);
      this.camera.far = Math.max(distance * 10, 10);
      controls.minDistance = radius * 1.1;
      // A narrow portrait viewport may need more than eight radii to fit the model.
      controls.maxDistance = Math.max(radius * 8, distance * 1.15);
      controls.target.copy(sphere.center);
      controls.saveState();
      controls.reset();
      this.camera.updateMatrixWorld();
    } finally {
      controls.enableDamping = true;
      controls.connect(this.#options.element);
      this.#observeControls();
    }
    this.#navigate('reset');
  }

  /** Advances camera motion before picking and returns whether another frame is needed. */
  update(): boolean {
    let changed = false;
    if (this.#navigation !== 'disposed' && !this.isInteractive) {
      changed = this.#controls.update();
      if (!changed) {
        // Stop ticking here: even a quiet update can leave subpixel inertia.
        this.#navigate('settled');
      }
    }
    this.camera.updateMatrixWorld();
    return changed;
  }

  /** Removes controls and listeners once. No change event is sent on disposal. */
  dispose(): void {
    if (this.#navigation === 'disposed') {
      return;
    }
    this.#navigation = 'disposed';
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
    const wasInteractive = this.isInteractive;
    this.#navigation = NAVIGATION_TRANSITIONS[this.#navigation][event];
    if (wasInteractive !== this.isInteractive) {
      this.#options.onInteractivityChange();
    }
    if (
      event === 'change' ||
      event === 'reset' ||
      (event === 'end' && this.#navigation === 'settling')
    ) {
      this.#options.invalidate();
    }
  }

  #onNavigationStart = (): void => this.#navigate('start');
  #onNavigationEnd = (): void => this.#navigate('end');
  #onViewChange = (): void => this.#navigate('change');
}
