import * as THREE from 'three/webgpu';
import { AssemblyLoader, SPZGeometrySource } from '../splats/AssemblyLoader.ts';
import { CameraRig, type CameraNavigationMode } from './CameraRig.ts';
import { createStudioFloor } from './studioFloor.ts';
import { SplatAssembly } from '../splats/SplatAssembly.ts';
import { SplatFramePipeline } from '../pipeline/SplatFramePipeline.ts';
import { OutlineSystem } from '../outline/OutlineSystem.ts';
import { AnnotationSystem } from '../annotations/AnnotationSystem.ts';
import type { AnnotationSnapshot } from '../annotations/index.ts';
import type {
  AssemblyManifest,
  AssemblyLoadResult,
  CameraNavigationLimits,
  CameraPose,
  CameraView,
  ViewerPort,
  HighlightState,
  EngineFrame,
  RenderViewport,
  NavigationCommand,
  ViewChange,
  UnsubscribeFn,
} from '../contracts.ts';

/** Graphics setup and initial camera policy for one viewer. */
export interface SplatViewerOptions {
  /** Creates an uninitialized renderer. The viewer owns it from this point on. */
  readonly createRenderer: () => THREE.WebGPURenderer;
  /** Lazily loads an inspector constructor and opts in to continuous drawing. */
  readonly loadInspector?: () => Promise<() => THREE.InspectorBase>;
  readonly viewport: RenderViewport;
  readonly onError?: (error: unknown) => void;
  readonly navigationLimits?: CameraNavigationLimits;
}

/** Update includes camera/input work; render only draws the current scene state. */
type FrameRequest = 'none' | 'render' | 'update';

/** update includes drawing and observation; sample only refreshes pending visibility scores. */
type FrameWork = 'update' | 'render' | 'observe' | 'sample';
type StudioFloor = ReturnType<typeof createStudioFloor>;

const EMPTY_HIGHLIGHTS = Object.freeze({ hovered: null, selected: null });
const now = () => performance.now();

/** Owns scene transactions, GPU resources and the ordered render loop. */
export class SplatViewer<K extends string> {
  /** Public scene capability excludes GPU/browser lifetime and host-only input methods. */
  readonly view: ViewerPort<K>;
  readonly #onError: (error: unknown) => void;
  readonly #scene: THREE.Scene;
  readonly #studioBackground: THREE.Color;
  #studioFloor: StudioFloor | null = null;
  #renderer: THREE.WebGPURenderer | null = null;
  readonly #createRenderer: SplatViewerOptions['createRenderer'];
  readonly #loadInspector: SplatViewerOptions['loadInspector'];
  readonly #outline: OutlineSystem;
  #pixelRatio = 1;
  #resourceRelease: Promise<void> | null = null;
  #rig: CameraRig;
  #pipeline: SplatFramePipeline | null = null;
  readonly #loader: AssemblyLoader;
  #assembly: SplatAssembly<K> | null = null;
  #highlights: HighlightState<K> = EMPTY_HIGHLIGHTS;
  #focusedPart: K | null = null;
  #inputListeners = new Set<() => void>();
  #frameListeners = new Set<(frame: EngineFrame<K>) => void>();
  #viewListeners = new Set<(change: ViewChange) => void>();
  #state: 'new' | 'initializing' | 'ready' | 'failed' | 'disposed' = 'new';
  #initPromise: Promise<void> | null = null;
  #disposePromise: Promise<void> | null = null;
  #abortController: AbortController | null = null;
  #loads = new Set<Promise<AssemblyLoadResult<K>>>();
  #frameRequest: FrameRequest = 'update';
  #pointerNdc = new THREE.Vector2();
  #size = new THREE.Vector2();
  readonly #annotations: AnnotationSystem<K>;

  constructor(options: SplatViewerOptions) {
    // OutlineSystem constructs color uniforms before GPU initialization.
    THREE.ColorManagement.workingColorSpace = THREE.SRGBColorSpace;
    this.#scene = new THREE.Scene();
    this.#studioBackground = new THREE.Color(0x0c0d0f);
    this.#onError = options.onError ?? console.error;
    this.#createRenderer = options.createRenderer;
    this.#loadInspector = options.loadInspector;
    this.#loader = new AssemblyLoader(new SPZGeometrySource());
    this.#outline = new OutlineSystem({
      install: (build) => this.#pipeline?.setOutline(build),
      requestRender: this.#requestRender,
      onError: this.#reportOutlineError,
    });
    // Bind at the owner once. Browser hosts expose this exact capability without mirroring it.
    this.view = Object.freeze({
      outlines: this.#outline,
      loadAssembly: this.loadAssembly.bind(this),
      setHighlightedParts: this.setHighlightedParts.bind(this),
      focusPart: this.focusPart.bind(this),
      getCameraPose: this.getCameraPose.bind(this),
      setCameraPose: this.setCameraPose.bind(this),
      onFrame: this.onFrame.bind(this),
      onAnnotations: this.onAnnotations.bind(this),
    });
    this.#rig = new CameraRig({
      limits: options.navigationLimits,
      invalidate: this.#invalidate,
    });
    this.#annotations = new AnnotationSystem(this.#rig.camera, this.#onError);
    this.#setViewport(options.viewport);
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
   * Starts initialization and geometry loading together; a prior init() call is optional.
   * Superseded loads reject with AbortError; failures leave the current assembly intact.
   */
  loadAssembly(
    manifest: AssemblyManifest<K>,
    initialPose?: CameraPose,
  ): Promise<AssemblyLoadResult<K>> {
    if (this.#disposed) {
      return Promise.reject(
        Object.assign(new Error('Viewer is disposed.'), { name: 'AbortError' }),
      );
    }
    this.#abortController?.abort();
    const controller = new AbortController();
    this.#abortController = controller;
    // Inputs belong to this load even if the caller edits its object while I/O is pending.
    const pose = initialPose && { ...initialPose, target: { ...initialPose.target } };
    const task = this.#loadAssembly(manifest, controller.signal, pose);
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

  /** Requests or cancels a part view and returns the accepted focus. */
  focusPart(key: K | null): K | null {
    if (this.#disposed) {
      return null;
    }
    const target = key === null ? null : this.#assembly?.getPartFocusTarget(key);
    if (key !== null && !target) {
      return this.#focusedPart;
    }
    const previous = this.#focusedPart;
    const interactive = this.#rig.isInteractive;
    if (target) {
      this.#rig.focus(target);
    } else {
      this.#rig.clearFocus();
    }
    this.#focusedPart = this.#rig.isFocused ? key : null;
    if (previous !== this.#focusedPart || interactive !== this.#rig.isInteractive) {
      this.#invalidate();
    }
    if (interactive !== this.#rig.isInteractive) {
      this.#notifyView('navigation');
    }
    return this.#focusedPart;
  }

  /** Snapshots the displayed orbit without exposing camera or controls. */
  getCameraPose(): CameraPose {
    return this.#rig.getPose();
  }

  /** Replaces the loaded view immediately; each later load chooses its own initial camera. */
  setCameraPose(pose: CameraPose): void {
    if (this.#disposed) {
      return;
    }
    this.#rig.setPose(pose);
    if (!this.#rig.isFocused) {
      this.#focusedPart = null;
    }
    this.#notifyView('pose');
  }

  /** Runs after camera commit and before drawing; callbacks receive no scene objects. */
  onFrame(callback: (frame: EngineFrame<K>) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#frameListeners.add(callback);
    return () => {
      this.#frameListeners.delete(callback);
    };
  }

  /** Host-only input phase. Commands here reach the public snapshot in this same frame. */
  onBeforeFrame(callback: () => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#inputListeners.add(callback);
    return () => {
      this.#inputListeners.delete(callback);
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

  /** Updates the camera's manual input policy without changing gesture ownership. */
  setNavigationMode(mode: CameraNavigationMode): void {
    if (!this.#disposed) {
      const interactive = this.#rig.isInteractive;
      this.#rig.setNavigationMode(mode);
      if (interactive !== this.#rig.isInteractive) {
        this.#notifyView('navigation');
      }
    }
  }

  /** Accepts semantic input; motion is applied at the next requested frame. */
  navigate(command: NavigationCommand): void {
    if (!this.#disposed) {
      const interactive = this.#rig.isInteractive;
      this.#rig.navigate(command);
      if (interactive !== this.#rig.isInteractive) {
        this.#notifyView('navigation');
      }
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
  onAnnotations(callback: (snapshot: AnnotationSnapshot<K>) => void): UnsubscribeFn {
    return this.#annotations.onAnnotations(callback);
  }

  /** Cancels input and loads, waits for initialization/preparation, then frees resources once. */
  dispose(): Promise<void> {
    if (this.#disposePromise) {
      return this.#disposePromise;
    }
    this.#state = 'disposed';
    this.#outline.dispose();
    this.#abortController?.abort();
    this.#frameListeners.clear();
    this.#inputListeners.clear();
    this.#viewListeners.clear();
    this.#annotations.dispose();
    return (this.#disposePromise = this.#release());
  }

  get #disposed(): boolean {
    return this.#state === 'disposed';
  }

  async #initialize(): Promise<void> {
    this.#state = 'initializing';
    const renderer = (this.#renderer = this.#createRenderer());
    // Settle both before cleanup, even if either operation fails first.
    const [gpu, inspector] = await Promise.allSettled([
      renderer.init(),
      Promise.resolve().then(() => this.#loadInspector?.()),
    ]);
    if (gpu.status === 'rejected') {
      throw gpu.reason;
    }
    if (inspector.status === 'rejected') {
      throw inspector.reason;
    }
    if (this.#disposed) {
      return;
    }
    if (inspector.value) {
      renderer.inspector = inspector.value();
    }
    if (!renderer.hasFeature('core-features-and-limits')) {
      throw new Error('Full-silhouette outlines require WebGPU with independent MRT blending.');
    }
    renderer.setPixelRatio(this.#pixelRatio);
    renderer.setSize(Math.max(1, this.#size.x), Math.max(1, this.#size.y), false);
    this.#pipeline = new SplatFramePipeline({
      renderer,
      scene: this.#scene,
      camera: this.#rig.camera,
      buildOutline: this.#outline.build,
      composeOutline: this.#outline.compose,
      invalidate: this.#requestRender,
      onError: this.#reportOutlineError,
    });
    await renderer.setAnimationLoop(this.#render);
    if (this.#disposed) {
      return;
    }
    this.#state = 'ready';
    this.#invalidate();
  }

  async #loadAssembly(
    manifest: AssemblyManifest<K>,
    signal: AbortSignal,
    initialPose?: CameraPose,
  ): Promise<AssemblyLoadResult<K>> {
    const contacts = manifest.studioContacts;
    const studioContacts =
      contacts &&
      ([
        new THREE.Vector3(...contacts.frontWheel),
        new THREE.Vector3(...contacts.rearWheel),
        new THREE.Vector3(...contacts.sideStand),
      ] as const);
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
      candidate = new SplatAssembly(compiled, this.#rig.camera);
    } catch (error: unknown) {
      compiled.dispose();
      throw error;
    }

    let bounds: THREE.Sphere;
    let nextHighlights: HighlightState<K>;
    let floor: StudioFloor | null = null;
    try {
      let preparation: THREE.Object3D = candidate.object;
      if (studioContacts) {
        for (const point of studioContacts) {
          point.applyMatrix4(candidate.object.matrixWorld);
        }
        floor = createStudioFloor(studioContacts, this.#studioBackground);
        // Compile both draws together. The live scene keeps its floor until commit.
        preparation = new THREE.Group().add(candidate.object, floor);
      }
      await this.#pipeline!.prepare(preparation, signal);
      signal.throwIfAborted();
      bounds = candidate.getWorldBounds();
      // Preload highlights belong to the first scene. Live highlights belong to the current scene.
      nextHighlights = this.#assembly === null ? this.#highlights : EMPTY_HIGHLIGHTS;
      candidate.setHighlightedParts(nextHighlights);
    } catch (error: unknown) {
      try {
        candidate.dispose();
      } finally {
        this.#disposeStudioFloor(floor);
      }
      throw error;
    }

    // Preparation can roll back. Once published, the candidate is the live resource owner.
    const restored = this.#rig.fitToSphere(bounds, initialPose);
    this.#focusedPart = null;
    const result: AssemblyLoadResult<K> = Object.freeze({
      sourceId: compiled.annotations.sourceId,
      cameraRestore: restored ? 'restored' : initialPose ? 'invalid-pose' : 'overview',
      ...this.#cameraView(),
    });
    const previous = this.#assembly;
    const previousFloor = this.#studioFloor;
    this.#scene.add(candidate.object);
    if (floor) {
      this.#scene.add(floor);
    }
    this.#scene.background = floor ? this.#studioBackground : null;
    this.#studioFloor = floor;
    this.#assembly = candidate;
    this.#highlights = nextHighlights;
    this.#annotations.setTarget({
      data: compiled.annotations,
      object: candidate.object,
      preparePick: candidate.preparePick,
    });
    try {
      try {
        previous?.dispose();
      } finally {
        this.#disposeStudioFloor(previousFloor);
      }
    } catch (error: unknown) {
      this.#onError(error);
    }
    this.#notifyView('assembly');
    this.#invalidate();
    return result;
  }

  #disposeStudioFloor(floor: StudioFloor | null): void {
    if (floor) {
      floor.removeFromParent();
      try {
        floor.geometry.dispose();
      } finally {
        floor.material.dispose();
      }
    }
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
    this.#renderer?.setPixelRatio(pixelRatio);
    this.#renderer?.setSize(Math.max(1, width), Math.max(1, height), false);
    if (width === 0 || height === 0) {
      this.#rig.pause();
      this.#annotations.reset();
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
  #requestRender = (): void => {
    if (!this.#disposed && this.#frameRequest === 'none') {
      this.#frameRequest = 'render';
    }
  };

  #reportOutlineError = (error: unknown): void => {
    try {
      this.#onError(error);
    } catch (handlerError: unknown) {
      // A host error handler must not interrupt outline notifications or escape a cleanup task.
      console.error('Outline error handler failed.', error, handlerError);
    }
  };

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
    const draw = this.#frameRequest === 'render' || this.#loadInspector !== undefined;
    const deadline = this.#annotations.nextUpdateAt;
    if (deadline !== null && timeMs >= deadline) {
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
      const interactive = this.#rig.isInteractive;
      this.#rig.update(timeMs);
      // Consume camera work before callbacks: their new update requests belong to the next frame.
      this.#frameRequest = this.#rig.needsUpdate ? 'update' : 'none';
      if (interactive !== this.#rig.isInteractive) {
        this.#notifyView('navigation');
      }
      for (const callback of this.#inputListeners) {
        if (this.#disposed) {
          return;
        }
        try {
          callback();
        } catch (error: unknown) {
          this.#onError(error);
        }
      }
      if (!this.#rig.isFocused) {
        this.#focusedPart = null;
      }
      if (this.#disposed) {
        return;
      }
      this.#notifyFrame(timeMs);
    }
    if (this.#disposed || this.#size.x === 0 || this.#size.y === 0 || !this.#pipeline?.canRender) {
      return;
    }
    this.#frameRequest = this.#frameRequest === 'update' ? 'update' : 'none';
    if (work !== 'sample') {
      this.#pipeline.render(this.#assembly?.hasHighlights ?? false);
    }
    if (work !== 'render') {
      this.#annotations.observe(timeMs, now);
    }
  };

  #notifyFrame(timeMs: number): void {
    this.#notify(
      this.#frameListeners,
      Object.freeze({
        timeMs,
        interactive: this.#rig.isInteractive,
        ...this.#cameraView(),
      }),
    );
  }

  /** Publish the actual committed transform, not a second spherical conversion in the UI. */
  #cameraView(): CameraView<K> {
    const { x, y, z } = this.#rig.camera.position;
    return {
      cameraPose: this.#rig.getPose(),
      cameraPosition: Object.freeze({ x, y, z }),
      focusedPart: this.#focusedPart,
    };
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
      this.#disposeStudioFloor(this.#studioFloor);
    } catch (error: unknown) {
      errors.push(error);
    }
    this.#studioFloor = null;
    try {
      await this.#pipeline?.dispose();
    } catch (error: unknown) {
      errors.push(error);
    }
    this.#pipeline = null;
    const renderer = this.#renderer;
    this.#renderer = null;
    try {
      // Three's dispose() re-awaits init(), including a rejected init promise.
      if (renderer?.hasInitialized()) {
        await renderer.dispose();
      }
    } catch (error: unknown) {
      errors.push(error);
    }
    if (errors.length) {
      throw new AggregateError(errors, 'Viewer cleanup failed.');
    }
  }
}
