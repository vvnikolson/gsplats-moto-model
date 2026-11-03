import * as THREE from 'three/webgpu';
import { AssemblyLoader, type SplatGeometrySource } from '../splats/AssemblyLoader.ts';
import { CameraRig } from './CameraRig.ts';
import { SplatAssembly } from '../splats/SplatAssembly.ts';
import { SplatFramePipeline } from '../pipeline/SplatFramePipeline.ts';
import type { OutlineFilter } from '../passes/outline/contracts.ts';
import type { OutlineStyle } from '../passes/outline/OutlineStyle.ts';
import type { GraphicsRuntime } from '../graphics.ts';
import { EMPTY_ANNOTATION_SNAPSHOT } from '../contracts.ts';
import type {
  AssemblyManifest,
  CameraNavigationLimits,
  HighlightState,
  AnnotationSnapshot,
  AnnotationFrame,
  AnnotationObservation,
  EngineFrame,
  RenderViewport,
  NavigationCommand,
  ViewChange,
  UnsubscribeFn,
} from '../contracts.ts';

/** Fixed dependencies. Each created runtime belongs exclusively to this viewer. */
export interface SplatViewerOptions {
  readonly createRuntime: () => GraphicsRuntime;
  readonly geometrySource: SplatGeometrySource;
  readonly viewport: RenderViewport;
  readonly onError?: (error: unknown) => void;
  readonly navigationLimits?: CameraNavigationLimits;
  /** Reads the canonical selection when the first GPU graph is created. */
  readonly outline: () => OutlineFilter;
  readonly outlineStyle: OutlineStyle;
}

/** Update includes camera/input work; render only draws the current scene state. */
type FrameRequest = 'none' | 'render' | 'update';

/** update includes drawing and observation; sample only refreshes pending visibility scores. */
type FrameWork = 'update' | 'render' | 'observe' | 'sample';

/** Owns scene transactions, GPU resources and the ordered render loop. */
export class SplatViewer<K extends string> {
  readonly #onError: (error: unknown) => void;
  #scene = new THREE.Scene();
  #runtime: GraphicsRuntime | null = null;
  readonly #createRuntime: () => GraphicsRuntime;
  readonly #getOutline: () => OutlineFilter;
  readonly #outlineStyle: OutlineStyle;
  #pixelRatio = 1;
  #resourceRelease: Promise<void> | null = null;
  readonly #lifetime = new AbortController();
  #rig: CameraRig;
  #pipeline: SplatFramePipeline | null = null;
  readonly #loader: AssemblyLoader;
  #assembly: SplatAssembly<K> | null = null;
  #highlights: HighlightState<K> = Object.freeze({ hovered: null, selected: null });
  #frameListeners = new Set<(frame: EngineFrame) => void>();
  #viewListeners = new Set<(change: ViewChange) => void>();
  #state: 'new' | 'initializing' | 'ready' | 'failed' | 'disposed' = 'new';
  #initPromise: Promise<void> | null = null;
  #disposePromise: Promise<void> | null = null;
  #abortController: AbortController | null = null;
  #loads = new Set<Promise<void>>();
  #frameRequest: FrameRequest = 'update';
  #pointerNdc = new THREE.Vector2();
  #size = new THREE.Vector2();
  #nextAnnotationUpdateAt: number | null = null;
  #annotationFrame: AnnotationFrame<K> = Object.freeze({
    timeMs: 0,
    snapshot: EMPTY_ANNOTATION_SNAPSHOT,
  });
  #annotationListeners = new Set<(frame: AnnotationFrame<K>) => void>();

  constructor(options: SplatViewerOptions) {
    this.#onError = options.onError ?? console.error;
    this.#createRuntime = options.createRuntime;
    this.#loader = new AssemblyLoader(options.geometrySource);
    this.#getOutline = options.outline;
    this.#outlineStyle = options.outlineStyle;
    this.#rig = new CameraRig({
      limits: options.navigationLimits,
      invalidate: this.#invalidate,
      onInteractivityChange: () => this.#notifyView('navigation'),
    });
    this.#setViewport(options.viewport);
  }

  /** Installs a graph when ready. The controller remains the sole owner of selection. */
  replaceOutlineGraph(filter: OutlineFilter): void {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#pipeline?.setOutline(filter);
  }

  /** Starts WebGPU once. Concurrent calls share the same promise, including failures. */
  init(): Promise<void> {
    if (this.#disposed) {
      return Promise.reject(
        Object.assign(new Error('Viewer is disposed.'), { name: 'AbortError' }),
      );
    }
    return (this.#initPromise ??= this.#initialize().catch(async (error: unknown) => {
      if (!this.#disposed) {
        this.#state = 'failed';
      }
      // dispose() waits for init; awaiting it here would wait on this same promise.
      try {
        await this.#releaseResources();
      } catch (cleanupError: unknown) {
        this.#onError(cleanupError);
      }
      throw error;
    }));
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
    return !this.#disposed && this.#rig.isInteractive;
  }

  /** Accepts semantic input; motion is applied at the next requested frame. */
  navigate(command: NavigationCommand): void {
    if (!this.#disposed) {
      this.#rig.navigate(command);
    }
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
    this.#pipeline?.resize();
    this.#notifyView('resize');
    this.#invalidate();
  }

  /** Subscribes to complete canvas-relative snapshots, starting with the current one. */
  onAnnotations(callback: (frame: AnnotationFrame<K>) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#annotationListeners.add(callback);
    try {
      callback(this.#annotationFrame);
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
    // Stop late inspector attachment now; renderer release waits for active GPU work.
    this.#lifetime.abort();
    this.#frameListeners.clear();
    this.#viewListeners.clear();
    this.#annotationListeners.clear();
    this.#nextAnnotationUpdateAt = null;
    this.#annotationFrame = Object.freeze({
      timeMs: this.#annotationFrame.timeMs,
      snapshot: EMPTY_ANNOTATION_SNAPSHOT,
    });
    return (this.#disposePromise = this.#release());
  }

  get #disposed(): boolean {
    return this.#state === 'disposed';
  }

  async #initialize(): Promise<void> {
    this.#state = 'initializing';
    // No runtime or GPU graph is created by the constructor.
    this.#runtime = this.#createRuntime();
    await this.#runtime.init(this.#lifetime.signal);
    if (this.#disposed) {
      return;
    }
    if (!this.#renderer.hasFeature('core-features-and-limits')) {
      throw new Error('Full-silhouette outlines require WebGPU with independent MRT blending.');
    }
    this.#renderer.setPixelRatio(this.#pixelRatio);
    this.#renderer.setSize(Math.max(1, this.#size.x), Math.max(1, this.#size.y), false);
    this.#pipeline = new SplatFramePipeline({
      renderer: this.#renderer,
      scene: this.#scene,
      camera: this.#rig.camera,
      outline: this.#getOutline(),
      outlineStyle: this.#outlineStyle,
      invalidate: () => this.#requestRender(),
    });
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
      candidate = new SplatAssembly(compiled, this.#rig.camera, this.#onError, this.#runtime!.now);
    } catch (error: unknown) {
      compiled.dispose();
      throw error;
    }

    try {
      await this.#pipeline!.prepare(candidate.object, signal);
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
    this.#pixelRatio = pixelRatio;
    this.#runtime?.renderer.setPixelRatio(pixelRatio);
    this.#runtime?.renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    if (width === 0 || height === 0) {
      this.#rig.pause();
      this.#nextAnnotationUpdateAt = null;
      this.#assembly?.resetAnnotations();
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
      !this.#pipeline?.canRender ||
      this.#size.x === 0 ||
      this.#size.y === 0
    ) {
      return null;
    }
    if (this.#frameRequest === 'update') {
      return 'update';
    }
    const draw = this.#frameRequest === 'render' || this.#runtime?.renderMode === 'continuous';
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
      this.#pipeline!.render();
    }
    if (work !== 'render') {
      this.#publishObservation(this.#assembly?.observeAnnotations(timeMs), timeMs);
    }
  };

  #notifyFrame(timeMs: number): void {
    this.#notify(
      this.#frameListeners,
      Object.freeze({ timeMs, interactive: this.#rig.isInteractive }),
    );
  }

  #publishObservation(observation: AnnotationObservation<K> | undefined, timeMs: number): void {
    if (!observation) {
      return;
    }
    this.#nextAnnotationUpdateAt = observation.nextUpdateAt;
    this.#publishAnnotations(observation.snapshot, timeMs);
  }

  #publishAnnotations(
    snapshot: AnnotationSnapshot<K>,
    timeMs = this.#annotationFrame.timeMs,
  ): void {
    if (snapshot === this.#annotationFrame.snapshot) {
      return;
    }
    const frame = Object.freeze({ timeMs, snapshot });
    this.#annotationFrame = frame;
    for (const callback of this.#annotationListeners) {
      try {
        callback(frame);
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
    await this.#releaseResources();
  }

  get #renderer(): THREE.WebGPURenderer {
    if (!this.#runtime) {
      throw new Error('Graphics runtime is not initialized.');
    }
    return this.#runtime.renderer;
  }

  #releaseResources(): Promise<void> {
    return (this.#resourceRelease ??= this.#freeResources());
  }

  async #freeResources(): Promise<void> {
    const errors: unknown[] = [];
    try {
      this.#rig.dispose();
    } catch (error: unknown) {
      errors.push(error);
    }
    // One failed release must not skip the remaining owners.
    try {
      this.#assembly?.dispose();
    } catch (error: unknown) {
      errors.push(error);
    }
    this.#assembly = null;
    try {
      await this.#pipeline?.dispose();
    } catch (error: unknown) {
      errors.push(error);
    }
    this.#pipeline = null;
    try {
      await this.#runtime?.dispose();
    } catch (error: unknown) {
      errors.push(error);
    }
    if (errors.length) {
      throw new AggregateError(errors, 'Viewer cleanup failed.');
    }
  }
}
