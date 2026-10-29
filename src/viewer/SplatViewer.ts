import * as THREE from 'three/webgpu';
import { AssemblyLoader, SPZGeometrySource } from './AssemblyLoader.ts';
import { CameraRig } from './CameraRig.ts';
import { InteractionController } from './InteractionController.ts';
import { SplatAssembly } from './SplatAssembly.ts';
import { SplatFramePipeline } from './SplatFramePipeline.ts';
import type { OutlineFilter } from './outline/contracts.ts';
import type { OutlineStyle } from './outline/OutlineStyle.ts';
import type {
  AssemblyManifest,
  CameraNavigationLimits,
  HighlightState,
  PartAnnotation,
  PartPointerEvent,
  UnsubscribeFn,
  ViewerDiagnosticsOptions,
} from './contracts.ts';

/** Fixed dependencies for one viewer. The container determines the canvas size. */
export interface SplatViewerOptions {
  readonly container: HTMLElement;
  readonly navigationLimits?: CameraNavigationLimits;
  readonly outline: OutlineFilter;
  readonly outlineStyle: OutlineStyle;
  /** Optional diagnostics, chosen before initialization. */
  readonly diagnostics?: ViewerDiagnosticsOptions;
}

/** Update includes camera/input work; render only draws the current scene state. */
type FrameRequest = 'none' | 'render' | 'update';

/** Cache key for one completed observation. Matrices are reused across frames. */
interface AnnotationView<K extends string> {
  assembly: SplatAssembly<K>;
  readonly world: THREE.Matrix4;
  readonly projection: THREE.Matrix4;
  width: number;
  height: number;
}

/** Owns the scene, load transactions, input adapters, and renderer lifetime. */
export class SplatViewer<K extends string> {
  #container: HTMLElement;
  #scene = new THREE.Scene();
  #renderer: THREE.WebGPURenderer;
  readonly #diagnostics: ViewerDiagnosticsOptions | undefined;
  #rig: CameraRig;
  #pipeline: SplatFramePipeline;
  #loader = new AssemblyLoader(new SPZGeometrySource());
  #interaction: InteractionController<K>;
  #resizeObserver: ResizeObserver;
  #assembly: SplatAssembly<K> | null = null;
  #highlights: HighlightState<K> = Object.freeze({ hovered: null, selected: null });
  #partListeners = new Set<(event: PartPointerEvent<K>) => void>();
  #state: 'new' | 'initializing' | 'ready' | 'disposed' = 'new';
  #initPromise: Promise<void> | null = null;
  #disposePromise: Promise<void> | null = null;
  #abortController: AbortController | null = null;
  #loads = new Set<Promise<void>>();
  #frameRequest: FrameRequest = 'update';
  #raycaster = new THREE.Raycaster();
  #pointerNdc = new THREE.Vector2();
  #size = new THREE.Vector2();
  #annotationView: AnnotationView<K> | null = null;
  #annotations: readonly PartAnnotation<K>[] = Object.freeze([]);
  #annotationListeners = new Set<(annotations: readonly PartAnnotation<K>[]) => void>();

  constructor(options: SplatViewerOptions) {
    this.#container = options.container;
    this.#diagnostics = options.diagnostics;
    this.#renderer = new THREE.WebGPURenderer({ antialias: false });
    this.#renderer.setPixelRatio(window.devicePixelRatio);
    this.#container.appendChild(this.#renderer.domElement);
    this.#rig = new CameraRig({
      element: this.#renderer.domElement,
      limits: options.navigationLimits,
      invalidate: this.#invalidate,
      onInteractivityChange: () => this.#interaction.invalidateView(),
    });
    // Size renderer and camera before the pipeline creates and sizes its targets.
    this.#applySize();
    try {
      this.#pipeline = new SplatFramePipeline({
        renderer: this.#renderer,
        scene: this.#scene,
        camera: this.#rig.camera,
        outline: options.outline,
        outlineStyle: options.outlineStyle,
        invalidate: () => this.#requestRender(),
      });
    } catch (error: unknown) {
      this.#rig.dispose();
      // The renderer has not initialized; dispose() would start it in this Three version.
      this.#renderer.domElement.remove();
      throw error;
    }
    this.#interaction = new InteractionController<K>({
      element: this.#renderer.domElement,
      pick: this.#pick,
      canHover: () => this.#rig.isInteractive,
      invalidate: this.#invalidate,
      emit: this.#emit,
    });
    this.#resizeObserver = new ResizeObserver(() => {
      if (this.#disposed) {
        return;
      }
      this.#applySize();
      this.#pipeline.resize();
      this.#interaction.invalidateView();
      this.#invalidate();
    });
    this.#resizeObserver.observe(this.#container);
  }

  /** Replaces only the outline graph; scene, picking and camera stay attached. */
  setOutline(filter: OutlineFilter): void {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#pipeline.setOutline(filter);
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
  loadAssembly(manifest: AssemblyManifest<K>): Promise<void> {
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
  setHighlightedParts(state: HighlightState<K>): void {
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
    this.#requestRender();
  }

  /** Requests a part view independently of hover and selection. Missing parts are ignored. */
  focusPart(key: K): void {
    if (this.#disposed) {
      return;
    }
    const target = this.#assembly?.getPartFocusTarget(key);
    if (target) {
      this.#rig.focus(target);
    }
  }

  /** Subscribes to hit results. Selection remains owned by the application. */
  onPartPointerEvent(callback: (event: PartPointerEvent<K>) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#partListeners.add(callback);
    return () => {
      this.#partListeners.delete(callback);
    };
  }

  /** Subscribes to complete canvas-relative snapshots, starting with the current one. */
  onAnnotations(callback: (annotations: readonly PartAnnotation<K>[]) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#annotationListeners.add(callback);
    try {
      callback(this.#annotations);
    } catch (error: unknown) {
      reportError(error);
    }
    return () => {
      this.#annotationListeners.delete(callback);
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
    this.#rig.dispose();
    this.#partListeners.clear();
    this.#annotationListeners.clear();
    this.#annotationView = null;
    this.#annotations = Object.freeze([]);
    return (this.#disposePromise = this.#release());
  }

  get #disposed(): boolean {
    return this.#state === 'disposed';
  }

  async #initialize(): Promise<void> {
    this.#state = 'initializing';
    // Both operations must settle before cleanup, even if either one fails.
    const [initialization, inspector] = await Promise.allSettled([
      this.#renderer.init(),
      // Also turn a synchronous loader error into a rejected promise.
      Promise.resolve().then(() => this.#diagnostics?.loadInspector()),
    ]);
    if (initialization.status === 'rejected') {
      throw initialization.reason;
    }
    if (inspector.status === 'rejected') {
      throw inspector.reason;
    }
    if (this.#disposed) {
      return;
    }
    // Independent MRT blending is required; compatibility backends silently use material blending.
    if (!this.#renderer.hasFeature('core-features-and-limits')) {
      throw new Error('Full-silhouette outlines require WebGPU with independent MRT blending.');
    }
    if (inspector.value) {
      // No UI is created until GPU init and factory loading have both succeeded.
      this.#renderer.inspector = inspector.value();
    }
    await this.#renderer.setAnimationLoop(this.#render);
    if (this.#disposed) {
      return;
    }
    this.#state = 'ready';
    this.#invalidate();
  }

  async #loadAssembly(manifest: AssemblyManifest<K>, signal: AbortSignal): Promise<void> {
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
    let candidate: SplatAssembly<K>;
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
      await this.#pipeline.prepare(candidate.object, signal);
      candidate.setHighlightedParts(this.#highlights);
      const previous = this.#assembly;
      this.#scene.add(candidate.object);
      this.#assembly = candidate;
      previous?.dispose();
      this.#rig.fitToSphere(candidate.getWorldBounds());
    } catch (error: unknown) {
      candidate.dispose();
      throw error;
    }
    this.#interaction.reset();
    this.#invalidate();
  }

  #applySize(): void {
    const width = this.#container.clientWidth;
    const height = this.#container.clientHeight;
    this.#size.set(width, height);
    // A hidden host still starts with valid, minimal target dimensions.
    this.#renderer.setSize(Math.max(1, width), Math.max(1, height));
    if (width === 0 || height === 0) {
      this.#rig.pause();
      return;
    }
    this.#rig.resize(width, height);
  }

  /** Requests camera/input work, including requests made by pointer subscribers. */
  #invalidate = (): void => {
    if (!this.#disposed) {
      this.#frameRequest = 'update';
    }
  };

  /** Uniform changes need a draw and must never replace pending camera/input work. */
  #requestRender(): void {
    if (!this.#disposed && this.#frameRequest === 'none') {
      this.#frameRequest = 'render';
    }
  }

  #render = (timeMs = performance.now()): void => {
    if (
      this.#state !== 'ready' ||
      (this.#frameRequest === 'none' && this.#diagnostics?.renderMode !== 'continuous')
    ) {
      return;
    }
    // Keep the request intact while compilation owns the MRT context.
    if (!this.#pipeline.canRender) {
      return;
    }
    if (this.#container.clientWidth === 0 || this.#container.clientHeight === 0) {
      this.#annotationView = null;
      this.#publishAnnotations(Object.freeze([]));
      this.#frameRequest = 'none';
      return;
    }
    const updateRequested = this.#frameRequest === 'update';
    if (updateRequested) {
      const changed = this.#rig.update(timeMs);
      // Camera/input work up to this point belongs to this frame. Later requests survive.
      this.#frameRequest = changed ? 'update' : 'none';
      this.#interaction.update();
    }
    if (this.#disposed) {
      return;
    }
    // Synchronous uniform changes are visible now; queued camera/input work is not consumed.
    if (this.#frameRequest !== 'update') {
      this.#frameRequest = 'none';
    }
    // GaussianSplat alone owns sorting and SH updates in onBeforeRender.
    this.#pipeline.render();
    if (updateRequested && !this.#disposed) {
      // The first draw can establish the renderer's camera clip convention.
      // Observe that rendered pose, including a flight's final update returning false.
      this.#observeAnnotations();
    }
  };

  #observeAnnotations(): void {
    const assembly = this.#assembly;
    if (!assembly) {
      return;
    }
    const camera = this.#rig.camera;
    const previous = this.#annotationView;
    if (
      previous?.assembly === assembly &&
      previous.width === this.#size.x &&
      previous.height === this.#size.y &&
      previous.world.equals(camera.matrixWorld) &&
      previous.projection.equals(camera.projectionMatrix)
    ) {
      return;
    }
    const view = previous ?? {
      assembly,
      world: new THREE.Matrix4(),
      projection: new THREE.Matrix4(),
      width: 0,
      height: 0,
    };
    const annotations = assembly.observeAnnotations(camera);
    view.assembly = assembly;
    view.width = this.#size.x;
    view.height = this.#size.y;
    view.world.copy(camera.matrixWorld);
    view.projection.copy(camera.projectionMatrix);
    this.#annotationView = view;
    this.#publishAnnotations(annotations);
  }

  #publishAnnotations(annotations: readonly PartAnnotation<K>[]): void {
    if (annotations.length === 0 && this.#annotations.length === 0) {
      return;
    }
    this.#annotations = annotations;
    for (const callback of this.#annotationListeners) {
      try {
        callback(annotations);
      } catch (error: unknown) {
        reportError(error);
      }
    }
  }

  #pick = (position: { clientX: number; clientY: number }): K | null => {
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
    this.#raycaster.setFromCamera(this.#pointerNdc, this.#rig.camera);
    return this.#assembly.pick(this.#raycaster);
  };

  #emit = (event: PartPointerEvent<K>): void => {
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
    if (this.#initPromise) {
      await Promise.allSettled([this.#initPromise]);
    }
    await Promise.allSettled(this.#loads);
    try {
      this.#assembly?.dispose();
      this.#assembly = null;
      await this.#pipeline.dispose();
      // Diagnostics can fail after GPU init. Only the renderer knows if it needs cleanup.
      // Disposing an uninitialized renderer would start init again in this Three version.
      if (this.#renderer.hasInitialized()) {
        await this.#renderer.dispose();
      }
    } finally {
      this.#renderer.domElement.remove();
    }
  }
}
