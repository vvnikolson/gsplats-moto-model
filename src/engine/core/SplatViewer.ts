import * as THREE from 'three/webgpu';
import { AssemblyLoader, SPZGeometrySource } from '../splats/AssemblyLoader.ts';
import { CameraRig } from './CameraRig.ts';
import { SplatAssembly } from '../splats/SplatAssembly.ts';
import { SplatFramePipeline } from '../pipeline/SplatFramePipeline.ts';
import type { OutlineFilter } from '../passes/outline/contracts.ts';
import type { OutlineStyle } from '../passes/outline/OutlineStyle.ts';
import { EMPTY_ANNOTATION_SNAPSHOT } from '../contracts.ts';
import type {
  AssemblyManifest,
  CameraNavigationLimits,
  HighlightState,
  AnnotationSnapshot,
  AnnotationObservation,
  EngineFrame,
  RenderViewport,
  NavigationCommand,
  ViewChange,
  UnsubscribeFn,
} from '../contracts.ts';

/** Draw only after a request, or on every available animation tick. */
export type RenderMode = 'on-demand' | 'continuous';

/** Creates one inspector after the renderer is ready. The renderer owns its cleanup. */
export type InspectorFactory = () => THREE.InspectorBase;

/** Fixed diagnostic dependencies for one viewer. Omit them for normal on-demand rendering. */
export interface ViewerDiagnosticsOptions {
  /** Continuous draws do not request extra camera or picking updates. */
  readonly renderMode: RenderMode;
  /** Loads the factory without creating an inspector or attaching UI. */
  readonly loadInspector: () => Promise<InspectorFactory>;
}

/** Graphics dependencies. The caller owns canvas placement, measurements and browser input. */
export interface SplatViewerOptions {
  readonly canvas: HTMLCanvasElement;
  readonly viewport: RenderViewport;
  readonly onError?: (error: unknown) => void;
  readonly navigationLimits?: CameraNavigationLimits;
  readonly outline: OutlineFilter;
  readonly outlineStyle: OutlineStyle;
  /** Optional diagnostics, chosen before initialization. */
  readonly diagnostics?: ViewerDiagnosticsOptions;
}

/** Update includes camera/input work; render only draws the current scene state. */
type FrameRequest = 'none' | 'render' | 'update';

/** update includes drawing and observation; sample only refreshes pending visibility scores. */
type FrameWork = 'update' | 'render' | 'observe' | 'sample';

/** Owns scene transactions, GPU resources and the ordered render loop. */
export class SplatViewer<K extends string> {
  readonly #onError: (error: unknown) => void;
  #scene = new THREE.Scene();
  #renderer: THREE.WebGPURenderer;
  readonly #diagnostics: ViewerDiagnosticsOptions | undefined;
  #rig: CameraRig;
  #pipeline: SplatFramePipeline;
  #loader = new AssemblyLoader(new SPZGeometrySource());
  #assembly: SplatAssembly<K> | null = null;
  #highlights: HighlightState<K> = Object.freeze({ hovered: null, selected: null });
  #frameListeners = new Set<(frame: EngineFrame) => void>();
  #viewListeners = new Set<(change: ViewChange) => void>();
  #state: 'new' | 'initializing' | 'ready' | 'disposed' = 'new';
  #initPromise: Promise<void> | null = null;
  #disposePromise: Promise<void> | null = null;
  #abortController: AbortController | null = null;
  #loads = new Set<Promise<void>>();
  #frameRequest: FrameRequest = 'update';
  #pointerNdc = new THREE.Vector2();
  #size = new THREE.Vector2();
  #nextAnnotationUpdateAt: number | null = null;
  #annotationSnapshot: AnnotationSnapshot<K> = EMPTY_ANNOTATION_SNAPSHOT;
  #annotationListeners = new Set<(snapshot: AnnotationSnapshot<K>) => void>();

  constructor(options: SplatViewerOptions) {
    this.#onError = options.onError ?? console.error;
    this.#diagnostics = options.diagnostics;
    this.#renderer = new THREE.WebGPURenderer({ canvas: options.canvas, antialias: false });
    this.#rig = new CameraRig({
      limits: options.navigationLimits,
      invalidate: this.#invalidate,
      onInteractivityChange: () => this.#notifyView('navigation'),
    });
    this.#setViewport(options.viewport);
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
      throw error;
    }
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
      return Promise.reject(
        Object.assign(new Error('Viewer is disposed.'), { name: 'AbortError' }),
      );
    }
    return (this.#initPromise ??= this.#initialize());
  }

  /**
   * Loads and prepares a complete replacement before committing it to the scene.
   * Superseded loads reject with AbortError; failures leave the current assembly intact.
   */
  loadAssembly(manifest: AssemblyManifest<K>): Promise<void> {
    if (this.#disposed) {
      return Promise.reject(
        Object.assign(new Error('Viewer is disposed.'), { name: 'AbortError' }),
      );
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

  /** Runs after camera commit and before drawing; callbacks receive no scene objects. */
  onFrame(callback: (frame: EngineFrame) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#frameListeners.add(callback);
    return () => {
      this.#frameListeners.delete(callback);
    };
  }

  /** Notifies the host when pointer projections need refreshing. */
  onViewChange(callback: (change: ViewChange) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#viewListeners.add(callback);
    return () => {
      this.#viewListeners.delete(callback);
    };
  }

  get isInteractive(): boolean {
    return this.#rig.isInteractive;
  }

  /** Accepts semantic input; motion is applied at the next requested frame. */
  navigate(command: NavigationCommand): void {
    this.#rig.navigate(command);
  }

  requestFrame(): void {
    this.#invalidate();
  }

  /** Picking uses normalized device coordinates and the current committed camera. */
  pick(ndc: { readonly x: number; readonly y: number }): K | null {
    if (
      this.#disposed ||
      !this.#assembly ||
      !Number.isFinite(ndc.x) ||
      !Number.isFinite(ndc.y) ||
      Math.abs(ndc.x) > 1 ||
      Math.abs(ndc.y) > 1
    ) {
      return null;
    }
    this.#pointerNdc.set(ndc.x, ndc.y);
    return this.#assembly.pick(this.#pointerNdc);
  }

  /** The host supplies physical scale and logical size; no CSS is touched here. */
  resize(viewport: RenderViewport): void {
    if (this.#disposed) {
      return;
    }
    this.#setViewport(viewport);
    this.#pipeline.resize();
    this.#notifyView('resize');
    this.#invalidate();
  }

  /** Subscribes to complete canvas-relative snapshots, starting with the current one. */
  onAnnotations(callback: (snapshot: AnnotationSnapshot<K>) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#annotationListeners.add(callback);
    try {
      callback(this.#annotationSnapshot);
    } catch (error: unknown) {
      this.#onError(error);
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
    this.#rig.dispose();
    this.#frameListeners.clear();
    this.#viewListeners.clear();
    this.#annotationListeners.clear();
    this.#nextAnnotationUpdateAt = null;
    this.#annotationSnapshot = EMPTY_ANNOTATION_SNAPSHOT;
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
      candidate = new SplatAssembly(compiled, this.#rig.camera, this.#onError);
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
    this.#notifyView('assembly');
    this.#invalidate();
  }

  #setViewport({ width, height, pixelRatio }: RenderViewport): void {
    if (
      ![width, height, pixelRatio].every(Number.isFinite) ||
      width < 0 ||
      height < 0 ||
      pixelRatio <= 0
    ) {
      throw new RangeError('Invalid render viewport.');
    }
    this.#size.set(width, height);
    this.#renderer.setPixelRatio(pixelRatio);
    this.#renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    if (width === 0 || height === 0) {
      this.#rig.pause();
      this.#nextAnnotationUpdateAt = null;
      this.#assembly?.annotationSensor.reset();
      this.#publishAnnotations(EMPTY_ANNOTATION_SNAPSHOT);
    } else {
      this.#rig.resize(width, height);
    }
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

  /** Derives frame work without consuming requests while shader preparation owns the renderer. */
  #frameWork(timeMs: number): FrameWork | null {
    if (
      this.#state !== 'ready' ||
      !this.#pipeline.canRender ||
      this.#size.x === 0 ||
      this.#size.y === 0
    ) {
      return null;
    }
    if (this.#frameRequest === 'update') {
      return 'update';
    }
    const draw = this.#frameRequest === 'render' || this.#diagnostics?.renderMode === 'continuous';
    if (this.#nextAnnotationUpdateAt !== null && timeMs >= this.#nextAnnotationUpdateAt) {
      return draw ? 'observe' : 'sample';
    }
    return draw ? 'render' : null;
  }

  #render = (timeMs = 0): void => {
    const work = this.#frameWork(timeMs);
    if (work === null) {
      return;
    }
    if (work === 'update') {
      this.#frameRequest = this.#rig.update(timeMs) ? 'update' : 'none';
      this.#notifyFrame(timeMs);
    }
    if (this.#disposed) {
      return;
    }
    this.#frameRequest = this.#frameRequest === 'update' ? 'update' : 'none';
    if (work !== 'sample') {
      this.#pipeline.render();
    }
    if (work !== 'render') {
      this.#publishObservation(this.#assembly?.annotationSensor.project(timeMs));
    }
  };

  #notifyFrame(timeMs: number): void {
    this.#notify(
      this.#frameListeners,
      Object.freeze({ timeMs, interactive: this.#rig.isInteractive }),
    );
  }

  #publishObservation(observation: AnnotationObservation<K> | undefined): void {
    if (!observation) {
      return;
    }
    this.#nextAnnotationUpdateAt = observation.nextUpdateAt;
    this.#publishAnnotations(observation.snapshot);
  }

  #publishAnnotations(snapshot: AnnotationSnapshot<K>): void {
    if (snapshot === this.#annotationSnapshot) {
      return;
    }
    this.#annotationSnapshot = snapshot;
    for (const callback of this.#annotationListeners) {
      try {
        callback(snapshot);
      } catch (error: unknown) {
        this.#onError(error);
      }
    }
  }

  #notifyView(reason: ViewChange['reason']): void {
    this.#notify(this.#viewListeners, Object.freeze({ reason }));
  }

  #notify<T>(listeners: ReadonlySet<(event: T) => void>, event: T): void {
    for (const callback of listeners) {
      try {
        callback(event);
      } catch (error: unknown) {
        this.#onError(error);
      }
    }
  }

  async #release(): Promise<void> {
    if (this.#initPromise) {
      await Promise.allSettled([this.#initPromise]);
    }
    await Promise.allSettled(this.#loads);
    this.#assembly?.dispose();
    this.#assembly = null;
    await this.#pipeline.dispose();
    // Disposing a renderer that never initialized would start GPU initialization in Three.js.
    if (this.#renderer.hasInitialized()) {
      await this.#renderer.dispose();
    }
  }
}
