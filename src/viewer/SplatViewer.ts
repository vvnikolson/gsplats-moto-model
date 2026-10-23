import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { AssemblyLoader, SPZGeometrySource } from './AssemblyLoader.ts';
import { InteractionController } from './InteractionController.ts';
import { SplatAssembly } from './SplatAssembly.ts';
import type {
  AssemblyManifest,
  HighlightState,
  PartKey,
  PartPointerEvent,
  UnsubscribeFn,
} from './contracts.ts';

/** Viewer composition root. Canvas dimensions come from the host's layout. */
export interface SplatViewerOptions {
  readonly container: HTMLElement;
}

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

/** Owns the scene, load transactions, input adapters, and renderer lifetime. */
export class SplatViewer {
  #container: HTMLElement;
  #scene = new THREE.Scene();
  #camera = new THREE.PerspectiveCamera(50, 1, 0.01, 100);
  #renderer: THREE.WebGPURenderer;
  #controls: OrbitControls;
  #navigation: NavigationState = 'idle';
  #loader = new AssemblyLoader(new SPZGeometrySource());
  #interaction: InteractionController;
  #resizeObserver: ResizeObserver;
  #assembly: SplatAssembly | null = null;
  #highlights: HighlightState = Object.freeze({ hovered: null, selected: null });
  #partListeners = new Set<(event: PartPointerEvent) => void>();
  #state: 'new' | 'initializing' | 'ready' | 'disposed' = 'new';
  #initPromise: Promise<void> | null = null;
  #disposePromise: Promise<void> | null = null;
  #abortController: AbortController | null = null;
  #loads = new Set<Promise<void>>();
  #compileQueue: Promise<void> = Promise.resolve();
  #frameRequested = true;
  #raycaster = new THREE.Raycaster();
  #pointerNdc = new THREE.Vector2();

  constructor(options: SplatViewerOptions) {
    this.#container = options.container;
    this.#camera.position.set(0, 0.35, 3.2);
    this.#renderer = new THREE.WebGPURenderer({ antialias: false });
    this.#renderer.setPixelRatio(window.devicePixelRatio);
    this.#container.appendChild(this.#renderer.domElement);
    this.#applySize();
    this.#controls = this.#createControls();
    this.#interaction = new InteractionController({
      element: this.#renderer.domElement,
      pick: this.#pick,
      canHover: this.#canHover,
      invalidate: this.#invalidate,
      emit: this.#emit,
    });
    this.#resizeObserver = new ResizeObserver(() => {
      if (this.#disposed) {
        return;
      }
      this.#applySize();
      this.#interaction.invalidateView();
      this.#invalidate();
    });
    this.#resizeObserver.observe(this.#container);
  }

  /** Starts WebGPU once. Concurrent calls share the same promise, including failures. */
  init(): Promise<void> {
    if (this.#disposed) {
      return Promise.reject(new DOMException('Viewer is disposed.', 'AbortError'));
    }
    return (this.#initPromise ??= this.#initialize());
  }

  /**
   * Loads and prepares a complete replacement before committing it to the scene.
   * Superseded loads reject with AbortError; failures leave the current assembly intact.
   */
  loadAssembly(manifest: AssemblyManifest): Promise<void> {
    if (this.#disposed) {
      return Promise.reject(new DOMException('Viewer is disposed.', 'AbortError'));
    }
    this.#abortController?.abort();
    const controller = new AbortController();
    this.#abortController = controller;
    const task = this.#loadAssembly(manifest, controller.signal);
    this.#loads.add(task);
    const finish = (): void => {
      this.#loads.delete(task);
      if (this.#abortController === controller) {
        this.#abortController = null;
      }
    };
    void task.then(finish, finish);
    return task;
  }

  /** Applies a full domain snapshot in O(1); absent and noninteractive keys resolve to zero. */
  setHighlightedParts(state: HighlightState): void {
    if (this.#disposed) {
      return;
    }
    if (
      state.hovered === this.#highlights.hovered &&
      state.selected === this.#highlights.selected
    ) {
      return;
    }
    this.#highlights = Object.freeze({ hovered: state.hovered, selected: state.selected });
    this.#assembly?.setHighlightedParts(this.#highlights);
    this.#invalidate();
  }

  /** Subscribes to hit results. Selection remains owned by the application. */
  onPartPointerEvent(callback: (event: PartPointerEvent) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#partListeners.add(callback);
    return () => {
      this.#partListeners.delete(callback);
    };
  }

  /** Cancels input and loads, waits for initialization/preparation, then frees resources once. */
  dispose(): Promise<void> {
    if (this.#disposePromise) {
      return this.#disposePromise;
    }
    this.#state = 'disposed';
    this.#abortController?.abort();
    this.#resizeObserver.disconnect();
    this.#interaction.dispose();
    this.#disposeControls();
    this.#partListeners.clear();
    return (this.#disposePromise = this.#release());
  }

  get #disposed(): boolean {
    return this.#state === 'disposed';
  }

  async #initialize(): Promise<void> {
    this.#state = 'initializing';
    await this.#renderer.init();
    if (this.#disposed) {
      return;
    }
    await this.#renderer.setAnimationLoop(this.#render);
    if (this.#disposed) {
      return;
    }
    this.#state = 'ready';
    this.#invalidate();
  }

  async #loadAssembly(manifest: AssemblyManifest, signal: AbortSignal): Promise<void> {
    // Initialization and I/O may finish in either order. Both must settle before cleanup.
    const [initialization, compilation] = await Promise.allSettled([
      this.init(),
      this.#loader.load(manifest, signal),
    ]);
    if (compilation.status === 'rejected') {
      signal.throwIfAborted();
      throw compilation.reason;
    }
    const compiled = compilation.value;
    let candidate: SplatAssembly;
    try {
      signal.throwIfAborted();
      if (initialization.status === 'rejected') {
        throw initialization.reason;
      }
      candidate = new SplatAssembly(compiled);
    } catch (error: unknown) {
      compiled.dispose();
      throw error;
    }

    try {
      // Shader compilation shares renderer state, so overlapping loads prepare serially.
      const preparation = this.#compileQueue.then(async () => {
        signal.throwIfAborted();
        await this.#renderer.compileAsync(candidate.object, this.#camera, this.#scene);
        signal.throwIfAborted();
      });
      this.#compileQueue = preparation.catch(() => {});
      await preparation;
      candidate.setHighlightedParts(this.#highlights);
      const previous = this.#assembly;
      this.#scene.add(candidate.object);
      this.#assembly = candidate;
      previous?.dispose();
      this.#fitCamera(candidate);
    } catch (error: unknown) {
      candidate.dispose();
      throw error;
    }
    this.#interaction.reset();
    this.#invalidate();
  }

  #createControls(): OrbitControls {
    const controls = new OrbitControls(this.#camera, this.#renderer.domElement);
    controls.enableDamping = true;
    controls.addEventListener('start', this.#onNavigationStart);
    controls.addEventListener('end', this.#onNavigationEnd);
    controls.addEventListener('change', this.#onViewChange);
    return controls;
  }

  #disposeControls(): void {
    this.#controls.removeEventListener('start', this.#onNavigationStart);
    this.#controls.removeEventListener('end', this.#onNavigationEnd);
    this.#controls.removeEventListener('change', this.#onViewChange);
    this.#controls.dispose();
    this.#navigate('reset');
  }

  #fitCamera(assembly: SplatAssembly): void {
    const sphere = assembly.getWorldBounds();
    const radius = Math.max(sphere.radius, 0.01);
    const halfVerticalFov = THREE.MathUtils.degToRad(this.#camera.fov / 2);
    const halfHorizontalFov = Math.atan(Math.tan(halfVerticalFov) * this.#camera.aspect);
    // Frame the sphere against the narrower cone, including portrait viewports.
    const distance = radius / Math.sin(Math.min(halfVerticalFov, halfHorizontalFov));
    this.#camera.position
      .set(1, 0.35, 1)
      .normalize()
      .multiplyScalar(distance * 1.15)
      .add(sphere.center);
    this.#camera.near = Math.max(distance / 1000, 0.001);
    this.#camera.far = Math.max(distance * 10, 10);
    this.#camera.updateProjectionMatrix();
    // Controls own their damping history. A new assembly starts with a fresh controller.
    this.#disposeControls();
    this.#controls = this.#createControls();
    this.#controls.minDistance = radius * 1.1;
    this.#controls.maxDistance = radius * 8;
    this.#controls.target.copy(sphere.center);
    this.#controls.update();
  }

  #applySize(): void {
    const width = this.#container.clientWidth;
    const height = this.#container.clientHeight;
    if (width === 0 || height === 0) {
      return;
    }
    this.#camera.aspect = width / height;
    this.#camera.updateProjectionMatrix();
    this.#renderer.setSize(width, height);
  }

  #invalidate = (): void => {
    if (!this.#disposed) {
      this.#frameRequested = true;
    }
  };

  #canHover = (): boolean => this.#navigation === 'idle' || this.#navigation === 'armed';

  #navigate(event: NavigationEvent): void {
    if (this.#disposed) {
      return;
    }
    const couldHover = this.#canHover();
    this.#navigation = NAVIGATION_TRANSITIONS[this.#navigation][event];
    if (couldHover !== this.#canHover()) {
      this.#interaction.invalidateView();
    }
    if (event === 'change' || (event === 'end' && this.#navigation === 'settling')) {
      this.#invalidate();
    }
  }

  #onNavigationStart = (): void => {
    this.#navigate('start');
  };

  #onNavigationEnd = (): void => {
    // OrbitControls.end ends input, not the camera's residual motion.
    this.#navigate('end');
  };

  #onViewChange = (): void => {
    this.#navigate('change');
  };

  #render = (): void => {
    if (this.#state !== 'ready' || !this.#frameRequested) {
      return;
    }
    if (this.#container.clientWidth === 0 || this.#container.clientHeight === 0) {
      this.#frameRequested = false;
      return;
    }
    // A quiet update ends animation, not all residual damping. Idle frames leave
    // the displayed camera untouched until controls report a new input change.
    let changed = false;
    if (!this.#canHover()) {
      changed = this.#controls.update();
      if (!changed) {
        this.#navigate('settled');
      }
    }
    // Consume navigation invalidations in this frame; motion requests the next one.
    this.#frameRequested = false;
    if (changed) {
      this.#invalidate();
    }
    this.#camera.updateMatrixWorld();
    this.#interaction.update();
    if (this.#disposed) {
      return;
    }
    // GaussianSplat alone owns sorting and SH updates in onBeforeRender.
    this.#renderer.render(this.#scene, this.#camera);
  };

  #pick = (position: { clientX: number; clientY: number }): PartKey | null => {
    if (!this.#assembly) {
      return null;
    }
    const rect = this.#renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return null;
    }
    const x = (position.clientX - rect.left) / rect.width;
    const y = (position.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) {
      return null;
    }
    this.#pointerNdc.set(x * 2 - 1, 1 - y * 2);
    this.#raycaster.setFromCamera(this.#pointerNdc, this.#camera);
    return this.#assembly.pick(this.#raycaster);
  };

  #emit = (event: PartPointerEvent): void => {
    const snapshot = Object.freeze(event);
    for (const callback of this.#partListeners) {
      // Subscriber errors must not interrupt scene replacement or resource cleanup.
      try {
        callback(snapshot);
      } catch (error: unknown) {
        reportError(error);
      }
    }
  };

  async #release(): Promise<void> {
    const initialization = this.#initPromise
      ? (await Promise.allSettled([this.#initPromise]))[0]
      : null;
    await Promise.allSettled(this.#loads);
    try {
      this.#assembly?.dispose();
      this.#assembly = null;
      // Calling Renderer.dispose before successful init starts init again in this Three version.
      if (initialization?.status === 'fulfilled') {
        await this.#renderer.dispose();
      }
    } finally {
      this.#renderer.domElement.remove();
    }
  }
}
