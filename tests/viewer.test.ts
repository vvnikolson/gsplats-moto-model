import type {
  ViewerDiagnosticsOptions,
  InspectorFactory,
} from '../src/workspace/BrowserGraphicsRuntime.ts';
import type { MotoPartKey } from '../src/assemblies/moto.ts';
import assert from 'node:assert/strict';
import { after, beforeEach, mock, test, type TestContext } from 'node:test';
import * as THREE from 'three/webgpu';
import { Cross4Outline } from '../src/engine/outline/filters/Cross4Outline.ts';
import { SeparableDilationOutline } from '../src/engine/outline/filters/SeparableDilationOutline.ts';
import { OutlineStyle } from '../src/engine/outline/OutlineStyle.ts';
import type { OutlineFilter, OutlineGraph, OutlineSource } from '../src/engine/outline/runtime.ts';
import { computed, shallowRef, watch } from 'vue';
import {
  SplatFramePipeline,
  type SplatFramePipelineOptions,
} from '../src/engine/pipeline/SplatFramePipeline.ts';
import type {
  AssemblyManifest,
  HighlightState,
  PartPointerEvent,
} from '../src/engine/contracts.ts';
import type { AnnotationSnapshot } from '../src/engine/annotations/index.ts';
import type { AnnotationObservation } from '../src/engine/annotations/contracts.ts';
import type { PartFocusTarget } from '../src/engine/core/CameraRig.ts';
import { EMPTY_ANNOTATION_SNAPSHOT } from '../src/engine/annotations/index.ts';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

class Compiled {
  readonly label: string;
  disposals = 0;
  constructor(label: string) {
    this.label = label;
  }
  dispose() {
    this.disposals++;
  }
}

class Loader {
  static requests: { signal: AbortSignal; result: ReturnType<typeof deferred<Compiled>> }[] = [];
  load(_manifest: AssemblyManifest<MotoPartKey>, signal: AbortSignal) {
    const result = deferred<Compiled>();
    Loader.requests.push({ signal, result });
    return result.promise;
  }
}

class Model {
  static instances: Model[] = [];
  readonly object = new THREE.Object3D();
  readonly compiled: Compiled;
  highlights: HighlightState<MotoPartKey>[] = [];
  disposals = 0;
  part: MotoPartKey | null = null;
  rays: THREE.Ray[] = [];
  focusQueries: MotoPartKey[] = [];
  annotationPoses: THREE.Vector3[] = [];
  readonly camera: THREE.PerspectiveCamera;
  constructor(compiled: Compiled, camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.compiled = compiled;
    Model.instances.push(this);
  }
  setHighlightedParts(state: HighlightState<MotoPartKey>) {
    this.highlights.push(state);
  }
  getWorldBounds() {
    return new THREE.Sphere(new THREE.Vector3(), 1);
  }
  getPartFocusTarget(key: MotoPartKey): PartFocusTarget | null {
    this.focusQueries.push(key);
    return key === 'body'
      ? null
      : {
          bounds: new THREE.Sphere(new THREE.Vector3(2, 0, 0), 0.1),
          direction: new THREE.Vector3(1, 0, 0),
          distanceFactor: 1,
        };
  }
  dispose() {
    this.disposals++;
    this.object.removeFromParent();
    this.compiled.dispose();
  }
  pick(ndc: THREE.Vector2) {
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);
    this.rays.push(raycaster.ray.clone());
    return this.part;
  }
  nextAnnotationUpdateAt: number | null = null;
  observationTimes: number[] = [];
  annotationView: { world: THREE.Matrix4; projection: THREE.Matrix4 } | null = null;
  readonly annotationSourceId = crypto.randomUUID();
  annotationSnapshot: AnnotationSnapshot<MotoPartKey> = EMPTY_ANNOTATION_SNAPSHOT;
  readonly annotations = {
    sourceId: this.annotationSourceId,
    project: (timeMs: number) => this.observeAnnotations(timeMs),
    reset: () => this.resetAnnotations(),
  };
  resetAnnotations() {
    this.annotationView = null;
  }
  observeAnnotations(timeMs: number): AnnotationObservation<MotoPartKey> {
    this.observationTimes.push(timeMs);
    if (
      !this.annotationView ||
      !this.annotationView.world.equals(this.camera.matrixWorld) ||
      !this.annotationView.projection.equals(this.camera.projectionMatrix)
    ) {
      this.annotationPoses.push(this.camera.position.clone());
      this.annotationView = {
        world: this.camera.matrixWorld.clone(),
        projection: this.camera.projectionMatrix.clone(),
      };
      this.annotationSnapshot = Object.freeze({
        sourceId: this.annotationSourceId,
        modelCenter: { x: 0.5, y: 0.5 },
        parts: Object.freeze([
          Object.freeze({
            partKey: 'case' as const,
            regions: [
              { regionId: 0, u: 0.5, v: 0.5, depth: 0.5, cameraDistance: 3, visibility: 1 },
            ],
          }),
        ]),
        coverage: Object.freeze([
          [
            { x: 0.4, y: 0.4 },
            { x: 0.6, y: 0.4 },
            { x: 0.5, y: 0.6 },
          ],
        ]),
      });
    }
    return { snapshot: this.annotationSnapshot, nextUpdateAt: this.nextAnnotationUpdateAt };
  }
}

class Renderer {
  supportsIndependentMRT = true;
  hasFeature(name: string) {
    return name === 'core-features-and-limits' && this.supportsIndependentMRT;
  }
  static instances: Renderer[] = [];
  static nextInit: Promise<void> = Promise.resolve();
  static deferCompile = false;
  readonly domElement: HTMLCanvasElement;
  readonly initialization = Renderer.nextInit;
  readonly preparations: ReturnType<typeof deferred<void>>[] = [];
  loop: ((timeMs?: number) => void) | null = null;
  initCalls = 0;
  disposals = 0;
  removals = 0;
  frames: THREE.Object3D[][] = [];
  poses: THREE.Vector3[] = [];
  target: THREE.RenderTarget | null = null;
  mrt: THREE.MRTNode | null = null;
  drawingSize = new THREE.Vector2(300, 150);
  sizes: [number, number][] = [];
  pixelRatio = 1;
  inspector: THREE.InspectorBase | null = null;
  #initialized = false;
  constructor({ canvas }: { canvas: HTMLCanvasElement }) {
    this.domElement = canvas;
    canvas.remove = () => {
      this.removals++;
    };
    Renderer.instances.push(this);
  }
  async init() {
    this.initCalls++;
    await this.initialization;
    this.#initialized = true;
  }
  hasInitialized() {
    return this.#initialized;
  }
  async setAnimationLoop(loop: ((timeMs?: number) => void) | null) {
    this.loop = loop;
  }
  compileAsync() {
    const result = deferred();
    this.preparations.push(result);
    if (!Renderer.deferCompile) {
      result.resolve();
    }
    return result.promise;
  }
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.frames.push([...scene.children]);
    this.poses.push(camera.position.clone());
  }
  setPixelRatio(ratio: number) {
    this.pixelRatio = ratio;
  }
  setSize(width: number, height: number) {
    this.sizes.push([width, height]);
    this.drawingSize.set(Math.floor(width * this.pixelRatio), Math.floor(height * this.pixelRatio));
  }
  getDrawingBufferSize(target: THREE.Vector2) {
    return target.copy(this.drawingSize);
  }
  getRenderTarget() {
    return this.target;
  }
  setRenderTarget(target: THREE.RenderTarget | null) {
    this.target = target;
  }
  getMRT() {
    return this.mrt;
  }
  setMRT(mrt: THREE.MRTNode | null) {
    this.mrt = mrt;
  }
  async dispose() {
    this.disposals++;
    this.inspector?.dispose();
    this.loop = null;
  }
}

class Controls extends THREE.EventDispatcher<{ change: {}; start: {}; end: {} }> {
  static instances: Controls[] = [];
  target = new THREE.Vector3();
  enableDamping = false;
  minDistance = 0;
  maxDistance = Infinity;
  changes: boolean[] = [];
  updates = 0;
  readonly domElement: HTMLElement;
  readonly camera: THREE.PerspectiveCamera;
  constructor(camera: THREE.PerspectiveCamera, element: HTMLElement) {
    super();
    this.camera = camera;
    this.domElement = element;
    Controls.instances.push(this);
  }
  update() {
    this.updates++;
    const changed = this.changes.shift() ?? false;
    if (changed) {
      this.camera.position.x += 0.1;
      this.dispatchEvent({ type: 'change' });
    }
    return changed;
  }
  input(command: { type: string }) {
    if (command.type === 'start' || command.type === 'end') {
      this.dispatchEvent({ type: command.type });
    } else {
      this.dispatchEvent({ type: 'change' });
    }
  }
  cancel() {
    this.changes.length = 0;
  }
  dispose() {}
  disconnect() {
    this.changes.length = 0;
  }
  connect() {}
  saveState() {}
  reset() {
    this.dispatchEvent({ type: 'change' });
    this.update();
  }
}

// Mock only external effects. The actual viewer owns every tested state transition.
class FramePipeline extends SplatFramePipeline {
  #dependencies: SplatFramePipelineOptions;
  constructor(options: SplatFramePipelineOptions) {
    super(options);
    this.#dependencies = options;
  }
  override render() {
    // Keep the real preparation lifecycle; only replace the GPU draw.
    this.#dependencies.renderer.render(this.#dependencies.scene, this.#dependencies.camera);
  }
}
mock.module('../src/engine/pipeline/SplatFramePipeline.ts', {
  namedExports: { SplatFramePipeline: FramePipeline },
});
mock.module('three/webgpu', { namedExports: { ...THREE, WebGPURenderer: Renderer } });
mock.module('../src/engine/core/OrbitNavigation.ts', {
  namedExports: { OrbitNavigation: Controls },
});
mock.module('../src/engine/splats/AssemblyLoader.ts', {
  namedExports: { AssemblyLoader: Loader, SPZGeometrySource: class {} },
});
mock.module('../src/engine/splats/SplatAssembly.ts', { namedExports: { SplatAssembly: Model } });
const { CanvasViewer } = await import('../src/workspace/CanvasViewer.ts');
const { SplatViewer: EngineViewer } = await import('../src/engine/core/SplatViewer.ts');
const { BrowserGraphicsRuntime } = await import('../src/workspace/BrowserGraphicsRuntime.ts');
const { OutlineController } = await import('../src/engine/outline/runtime.ts');

/** Test composition keeps the original assertions while injecting effects at the real boundary. */
class SplatViewer<K extends string> {
  readonly #host: InstanceType<typeof CanvasViewer<K>>;
  readonly #engine: InstanceType<typeof EngineViewer<K>>;
  constructor(options: {
    container: HTMLElement;
    outline: OutlineFilter;
    outlineComposition: OutlineStyle;
    diagnostics?: ViewerDiagnosticsOptions;
  }) {
    let engine!: InstanceType<typeof EngineViewer<K>>;
    this.#host = new CanvasViewer<K>(options, (canvas, viewport) => {
      // Eager allocation exists only in this test fixture, never in production composition.
      const renderer = new Renderer({ canvas });
      engine = new EngineViewer<K>({
        viewport,
        outline: () => options.outline,
        outlineComposition: options.outlineComposition,
        geometrySource: {
          load() {
            throw new Error('Mock loader owns I/O.');
          },
        },
        createRuntime: () =>
          new BrowserGraphicsRuntime(
            renderer as unknown as THREE.WebGPURenderer,
            options.diagnostics,
          ),
      });
      const outlines = new OutlineController((filter) => engine.replaceOutlineGraph(filter));
      return Object.assign(engine, { outlines: outlines.controls });
    });
    this.#engine = engine;
  }
  init() {
    return this.#host.init();
  }
  loadAssembly(manifest: AssemblyManifest<K>) {
    return this.#host.loadAssembly(manifest);
  }
  setHighlightedParts(state: HighlightState<K>) {
    this.#host.setHighlightedParts(state);
  }
  focusPart(key: K) {
    this.#host.focusPart(key);
  }
  setOutline(filter: OutlineFilter) {
    this.#engine.replaceOutlineGraph(filter);
  }
  onAnnotations(callback: (snapshot: AnnotationSnapshot<K>) => void) {
    return this.#host.onAnnotations((frame) => callback(frame.snapshot));
  }
  onPartPointerEvent(callback: (event: PartPointerEvent<K>) => void) {
    return this.#host.onPartPointerEvent(callback);
  }
  dispose() {
    return this.#host.dispose();
  }
}

const savedDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: {
    createElement: () =>
      Object.assign(new EventTarget(), {
        ownerDocument: new EventTarget(),
        setPointerCapture() {},
        releasePointerCapture() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
        remove() {},
      }),
  },
});
const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const savedObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
class Observer {
  static instances: Observer[] = [];
  readonly notify: () => void;
  constructor(notify: () => void) {
    this.notify = notify;
    Observer.instances.push(this);
  }
  observe() {}
  disconnect() {}
}
Object.defineProperty(globalThis, 'window', { configurable: true, value: { devicePixelRatio: 1 } });
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: Observer,
});
after(() => {
  if (savedDocument) {
    Object.defineProperty(globalThis, 'document', savedDocument);
  } else {
    Reflect.deleteProperty(globalThis, 'document');
  }
  if (savedWindow) {
    Object.defineProperty(globalThis, 'window', savedWindow);
  } else {
    Reflect.deleteProperty(globalThis, 'window');
  }
  if (savedObserver) {
    Object.defineProperty(globalThis, 'ResizeObserver', savedObserver);
  } else {
    Reflect.deleteProperty(globalThis, 'ResizeObserver');
  }
});

const manifest: AssemblyManifest<MotoPartKey> = {
  parts: [{ key: 'body', url: 'body.spz', interactive: false }],
  rootTransform: { rotation: [0, 0, 0] },
};
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test('GPU preparation failure disposes the candidate and preserves the previous scene', async (t) => {
  const { viewer, renderer } = setup(t);
  const initial = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('old'));
  await initial;
  const previous = Model.instances[0]!;
  Renderer.deferCompile = true;
  const failed = assert.rejects(viewer.loadAssembly(manifest), /shader failure/);
  const candidate = new Compiled('broken');
  Loader.requests[1]!.result.resolve(candidate);
  await flush();
  renderer.preparations[1]!.reject(new Error('shader failure'));
  await failed;
  assert.equal(candidate.disposals, 1);
  assert.equal(previous.disposals, 0);
  renderer.loop!();
  assert.deepEqual(renderer.frames.at(-1), [previous.object]);
});

test('MRT preparation defers draws and restores renderer state after failure', async (t) => {
  const { viewer, renderer } = setup(t);
  await viewer.init();
  renderer.loop!();
  const frames = renderer.frames.length;
  const originalTarget = new THREE.RenderTarget(7, 5);
  const originalMRT = new THREE.MRTNode({});
  renderer.setRenderTarget(originalTarget);
  renderer.setMRT(originalMRT);
  Renderer.deferCompile = true;
  const loading = assert.rejects(viewer.loadAssembly(manifest), /shader failure/);
  Loader.requests[0]!.result.resolve(new Compiled('candidate'));
  await flush();
  assert.notEqual(renderer.getRenderTarget(), originalTarget);
  assert.equal(renderer.getRenderTarget()!.textures[1]!.name, 'visibleMask');
  assert.equal(renderer.getMRT()!.getBlendMode('visibleMask').blending, THREE.MaterialBlending);
  const full = renderer.getRenderTarget()!.textures[2]!;
  assert.equal(full.name, 'fullMask');
  assert.equal(full.format, THREE.RGFormat);
  assert.equal(full.type, THREE.HalfFloatType);
  const blend = renderer.getMRT()!.getBlendMode('fullMask');
  assert.equal(blend.blending, THREE.CustomBlending);
  assert.equal(blend.blendSrc, THREE.OneFactor);
  assert.equal(blend.blendDst, THREE.OneMinusSrcColorFactor);
  assert.equal(blend.blendEquation, THREE.AddEquation);
  assert.equal(blend.blendSrcAlpha, THREE.OneFactor);
  assert.equal(blend.blendDstAlpha, THREE.ZeroFactor);
  viewer.setHighlightedParts({ hovered: 'case', selected: null });
  renderer.loop!();
  assert.equal(renderer.frames.length, frames);
  renderer.preparations[0]!.reject(new Error('shader failure'));
  await loading;
  assert.equal(renderer.getRenderTarget(), originalTarget);
  assert.equal(renderer.getMRT(), originalMRT);
  renderer.loop!();
  assert.equal(renderer.frames.length, frames + 1);
  originalTarget.dispose();
});

test('init failure frees loaded data without accidentally restarting the renderer in dispose', async (t) => {
  const pending = deferred();
  Renderer.nextInit = pending.promise;
  const { viewer, renderer } = setup(t);
  const failed = assert.rejects(viewer.loadAssembly(manifest), /device failure/);
  const compiled = new Compiled('decoded');
  Loader.requests[0]!.result.resolve(compiled);
  pending.reject(new Error('device failure'));
  await failed;
  await viewer.dispose();
  assert.equal(compiled.disposals, 1);
  assert.equal(Model.instances.length, 0);
  assert.equal(renderer.initCalls, 1);
  assert.equal(renderer.disposals, 0);
  assert.equal(renderer.removals, 1);
});

test('a backend without independent MRT blending rejects initialization without starting draws', async (t) => {
  const { viewer, renderer } = setup(t);
  renderer.supportsIndependentMRT = false;
  await assert.rejects(viewer.init(), /independent MRT blending/);
  assert.equal(renderer.loop, null);
  assert.equal(renderer.frames.length, 0);
  await viewer.dispose();
  assert.equal(renderer.disposals, 1);
});

test('disposal before init creates no GPU work', async (t) => {
  const { viewer, renderer } = setup(t);
  await viewer.dispose();
  assert.equal(renderer.initCalls, 0);
  assert.equal(renderer.disposals, 0);
  assert.equal(renderer.removals, 1);
});

beforeEach(() => {
  Loader.requests = [];
  Model.instances = [];
  Renderer.instances = [];
  Controls.instances = [];
  Observer.instances = [];
  Renderer.nextInit = Promise.resolve();
  Renderer.deferCompile = false;
});

function setup(t: TestContext, diagnostics?: ViewerDiagnosticsOptions) {
  const container = {
    clientWidth: 800,
    clientHeight: 600,
    appendChild() {},
  } as unknown as HTMLElement;
  const outline = new Cross4Outline();
  const outlineComposition = new OutlineStyle();
  const viewer = new SplatViewer<MotoPartKey>({
    container,
    outline,
    outlineComposition,
    diagnostics,
  });
  t.after(() => viewer.dispose());
  return { viewer, renderer: Renderer.instances[0]!, container, outline, outlineComposition };
}

test('annotations follow the rendered view, skip stationary input and recover from a hidden host', async (t) => {
  const { viewer, renderer, container } = setup(t);
  const snapshots: AnnotationSnapshot<MotoPartKey>[] = [];
  const unsubscribe = viewer.onAnnotations((snapshot) => snapshots.push(snapshot));
  assert.deepEqual(snapshots, [EMPTY_ANNOTATION_SNAPSHOT]);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  renderer.loop!(0);
  assert.equal(model.annotationPoses.length, 1);
  assert.deepEqual(model.annotationPoses.at(-1), renderer.poses.at(-1));
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!(10);
  viewer.setHighlightedParts({ hovered: 'case', selected: 'case' });
  renderer.loop!(20);
  assert.equal(model.annotationPoses.length, 1, 'hover and uniforms do not repeat visibility work');
  Object.assign(container, { clientWidth: 900 });
  Observer.instances[0]!.notify();
  renderer.loop!(30);
  assert.equal(model.annotationPoses.length, 2);
  Object.assign(container, { clientWidth: 0 });
  Observer.instances[0]!.notify();
  renderer.loop!(40);
  assert.equal(snapshots.at(-1), EMPTY_ANNOTATION_SNAPSHOT);
  assert.equal(model.annotationPoses.length, 2);
  Object.assign(container, { clientWidth: 900 });
  Observer.instances[0]!.notify();
  renderer.loop!(50);
  assert.equal(model.annotationPoses.length, 3, 'the same restored size must still observe again');
  unsubscribe();
  unsubscribe();
  const delivered = snapshots.length;
  viewer.focusPart('case');
  renderer.loop!(60);
  renderer.loop!(660);
  renderer.loop!(1260);
  assert.deepEqual(
    model.annotationPoses.at(-1),
    renderer.poses.at(-1),
    'final flight pose is observed',
  );
  const count = model.annotationPoses.length;
  renderer.loop!(1360);
  assert.equal(model.annotationPoses.length, count);
  assert.equal(snapshots.length, delivered);
  await viewer.dispose();
  assert.throws(() => viewer.onAnnotations(() => {}), /disposed/);
});

test('annotation cache preserves failed replacement and observes a new assembly at an identical pose', async (t) => {
  const { viewer, renderer } = setup(t);
  const snapshots: AnnotationSnapshot<MotoPartKey>[] = [];
  viewer.onAnnotations((snapshot) => snapshots.push(snapshot));
  const first = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('first'));
  await first;
  renderer.loop!();
  const previous = Model.instances[0]!;
  const published = snapshots.at(-1);
  const failed = assert.rejects(viewer.loadAssembly(manifest), /download/);
  Loader.requests[1]!.result.reject(new Error('download'));
  await failed;
  assert.equal(snapshots.at(-1), published, 'failed loading must retain the active source');
  renderer.loop!();
  assert.equal(previous.annotationPoses.length, 1);
  const replacement = viewer.loadAssembly(manifest);
  Loader.requests[2]!.result.resolve(new Compiled('second'));
  await replacement;
  assert.equal(snapshots.at(-1), EMPTY_ANNOTATION_SNAPSHOT, 'commit retires old labels before rAF');
  renderer.loop!();
  assert.notEqual(snapshots.at(-1)!.sourceId, published!.sourceId);
  assert.equal(previous.annotationPoses.length, 1);
  assert.equal(Model.instances[1]!.annotationPoses.length, 1);
});

test('a hidden viewport commits a replacement without publishing its labels until restoration', async (t) => {
  const { viewer, renderer, container } = setup(t);
  const snapshots: AnnotationSnapshot<MotoPartKey>[] = [];
  viewer.onAnnotations((snapshot) => snapshots.push(snapshot));
  const first = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('first'));
  await first;
  renderer.loop!(0);
  const oldId = snapshots.at(-1)!.sourceId;
  Object.assign(container, { clientWidth: 0 });
  Observer.instances[0]!.notify();
  const replacement = viewer.loadAssembly(manifest);
  Loader.requests[1]!.result.resolve(new Compiled('second'));
  await replacement;
  renderer.loop!(50);
  assert.equal(snapshots.at(-1), EMPTY_ANNOTATION_SNAPSHOT);
  assert.equal(Model.instances[1]!.observationTimes.length, 0);
  Object.assign(container, { clientWidth: 900 });
  Observer.instances[0]!.notify();
  renderer.loop!(100);
  assert.notEqual(snapshots.at(-1)!.sourceId, oldId);
  assert.notEqual(snapshots.at(-1), EMPTY_ANNOTATION_SNAPSHOT);
});

test('a failed old assembly release cannot dispose the newly committed annotation source', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const { viewer, renderer } = setup(t);
  const first = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('first'));
  await first;
  renderer.loop!(0);
  const previous = Model.instances[0]!;
  const dispose = previous.dispose.bind(previous);
  t.mock.method(previous, 'dispose', () => {
    dispose();
    throw new Error('old release failed');
  });
  const replacement = viewer.loadAssembly(manifest);
  Loader.requests[1]!.result.resolve(new Compiled('second'));
  await replacement;
  const current = Model.instances[1]!;
  assert.equal(current.disposals, 0);
  assert.equal(errors.mock.callCount(), 1);
  renderer.loop!(50);
  assert.deepEqual(renderer.frames.at(-1), [current.object]);
  assert.equal(current.annotationPoses.length, 1);
});

test('continuous diagnostics do not repeat annotation queries or snapshots without a changed view', async (t) => {
  const { viewer, renderer } = setup(t, {
    renderMode: 'continuous',
    loadInspector: async () => () => new THREE.InspectorBase(),
  });
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  renderer.loop!(0);
  const delivered = mock.fn();
  viewer.onAnnotations(delivered);
  renderer.loop!(10);
  renderer.loop!(20);
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!(30);
  assert.equal(Model.instances[0]!.annotationPoses.length, 1);
  assert.equal(delivered.mock.callCount(), 1);
});

test('raw score-only observations are published without a GPU draw', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  model.nextAnnotationUpdateAt = 50;
  renderer.loop!(0);
  const first = model.annotationSnapshot;
  const changed = {
    ...first,
    parts: first.parts.map((part) => ({
      ...part,
      regions: part.regions.map((region) => ({ ...region, visibility: 0.25 })),
    })),
  };
  t.mock.method(model, 'observeAnnotations', () => ({ snapshot: changed, nextUpdateAt: null }));
  const frames = renderer.frames.length;
  const delivered = mock.fn();
  viewer.onAnnotations(delivered);
  renderer.loop!(49);
  assert.equal(delivered.mock.callCount(), 1);
  renderer.loop!(50);
  assert.equal(delivered.mock.calls.at(-1)!.arguments[0], changed);
  assert.equal(delivered.mock.callCount(), 2);
  assert.equal(renderer.frames.length, frames);
});

test('init and dispose are idempotent; idle frames do not submit scene renders', async (t) => {
  const { viewer, renderer } = setup(t);
  const first = viewer.init();
  assert.equal(viewer.init(), first);
  await first;
  assert.equal(renderer.initCalls, 1);
  renderer.loop!();
  renderer.loop!();
  assert.equal(renderer.frames.length, 1);
  Controls.instances.at(-1)!.dispatchEvent({ type: 'change' });
  renderer.loop!();
  renderer.loop!();
  assert.equal(renderer.frames.length, 2);
  const closing = viewer.dispose();
  assert.equal(viewer.dispose(), closing);
  await closing;
  assert.equal(renderer.disposals, 1);
  assert.equal(renderer.removals, 1);
});

for (const first of ['renderer', 'inspector'] as const) {
  test(`diagnostics wait for both operations when ${first} finishes first`, async (t) => {
    const gpu = deferred();
    const module = deferred<InspectorFactory>();
    Renderer.nextInit = gpu.promise;
    const inspector = new THREE.InspectorBase();
    const createInspector = mock.fn(() => inspector);
    const loadInspector = mock.fn(() => module.promise);
    const { viewer, renderer } = setup(t, { renderMode: 'continuous', loadInspector });
    const initialization = viewer.init();
    assert.equal(viewer.init(), initialization);
    await flush();
    assert.equal(renderer.initCalls, 1);
    assert.equal(loadInspector.mock.callCount(), 1, 'loading starts before GPU init settles');
    if (first === 'renderer') {
      gpu.resolve();
    } else {
      module.resolve(createInspector);
    }
    await flush();
    assert.equal(createInspector.mock.callCount(), 0);
    assert.equal(renderer.inspector, null);
    assert.equal(renderer.loop, null);
    gpu.resolve();
    module.resolve(createInspector);
    await initialization;
    assert.equal(createInspector.mock.callCount(), 1);
    assert.equal(renderer.inspector, inspector);
    const disposed = mock.fn();
    inspector.addEventListener('dispose', disposed);
    await viewer.dispose();
    await viewer.dispose();
    assert.equal(disposed.mock.callCount(), 1, 'the renderer owns attached inspector cleanup');
  });

  test(`dispose creates no inspector while ${first} is still pending`, async (t) => {
    const gpu = deferred();
    const module = deferred<InspectorFactory>();
    Renderer.nextInit = gpu.promise;
    const createInspector = mock.fn(() => new THREE.InspectorBase());
    const { viewer, renderer } = setup(t, {
      renderMode: 'continuous',
      loadInspector: () => module.promise,
    });
    const initialization = viewer.init();
    if (first === 'renderer') {
      module.resolve(createInspector);
    } else {
      gpu.resolve();
    }
    await flush();
    const closing = viewer.dispose();
    await flush();
    assert.equal(renderer.removals, 0, 'cleanup must wait for both operations');
    gpu.resolve();
    module.resolve(createInspector);
    await initialization;
    await closing;
    assert.equal(createInspector.mock.callCount(), 0);
    assert.equal(renderer.inspector, null);
    assert.equal(renderer.loop, null);
    assert.equal(renderer.disposals, 1);
    assert.equal(renderer.removals, 1);
  });
}

test('GPU failure waits for the inspector loader and never creates UI', async (t) => {
  const gpu = deferred();
  const module = deferred<InspectorFactory>();
  Renderer.nextInit = gpu.promise;
  const createInspector = mock.fn(() => new THREE.InspectorBase());
  const { viewer, renderer } = setup(t, {
    renderMode: 'continuous',
    loadInspector: () => module.promise,
  });
  const failed = assert.rejects(viewer.init(), /device failure/);
  gpu.reject(new Error('device failure'));
  const closing = viewer.dispose();
  await flush();
  assert.equal(renderer.removals, 0);
  module.resolve(createInspector);
  await failed;
  await closing;
  assert.equal(createInspector.mock.callCount(), 0);
  assert.equal(renderer.disposals, 0);
  assert.equal(renderer.removals, 1);
});

test('loader failure waits for GPU init and releases the successfully initialized renderer', async (t) => {
  const gpu = deferred();
  Renderer.nextInit = gpu.promise;
  const { viewer, renderer } = setup(t, {
    renderMode: 'continuous',
    loadInspector: () => Promise.reject(new Error('chunk failure')),
  });
  const failed = assert.rejects(viewer.init(), /chunk failure/);
  const closing = viewer.dispose();
  await flush();
  assert.equal(renderer.removals, 0);
  gpu.resolve();
  await failed;
  await closing;
  assert.equal(renderer.inspector, null);
  assert.equal(renderer.disposals, 1);
  assert.equal(renderer.initCalls, 1);
});

for (const stage of ['loader', 'factory'] as const) {
  test(`a synchronous ${stage} failure does not leak an initialized renderer`, async (t) => {
    const failure = new Error(`${stage} failure`);
    const fail = () => {
      throw failure;
    };
    const { viewer, renderer } = setup(t, {
      renderMode: 'continuous',
      loadInspector: stage === 'loader' ? fail : async () => fail,
    });
    const initialization = viewer.init();
    await assert.rejects(initialization, (error) => error === failure);
    assert.equal(viewer.init(), initialization, 'failure is shared, not retried');
    await viewer.dispose();
    assert.equal(renderer.inspector, null);
    assert.equal(renderer.disposals, 1);
    assert.equal(renderer.removals, 1);
  });
}

test('renderer errors take precedence when both initialization operations fail', async (t) => {
  const gpu = deferred();
  const module = deferred<InspectorFactory>();
  Renderer.nextInit = gpu.promise;
  const { viewer, renderer } = setup(t, {
    renderMode: 'continuous',
    loadInspector: () => module.promise,
  });
  const failure = new Error('device failure');
  const failed = assert.rejects(viewer.init(), (error) => error === failure);
  module.reject(new Error('chunk failure'));
  gpu.reject(failure);
  await failed;
  await viewer.dispose();
  assert.equal(renderer.disposals, 0);
});

test('continuous draws reuse the pipeline without extra camera updates or picking', async (t) => {
  const { viewer, renderer } = setup(t, {
    renderMode: 'continuous',
    loadInspector: async () => () => new THREE.InspectorBase(),
  });
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  const controls = Controls.instances.at(-1)!;
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();
  assert.equal(model.rays.length, 1);
  const updates = controls.updates;
  for (let i = 0; i < 5; i++) {
    renderer.loop!();
  }
  assert.equal(renderer.frames.length, 6);
  assert.equal(controls.updates, updates);
  assert.equal(model.rays.length, 1);
  controls.dispatchEvent({ type: 'change' });
  renderer.loop!();
  assert.ok(controls.updates > updates);
  assert.equal(model.rays.length, 2);

  Renderer.deferCompile = true;
  const replacement = viewer.loadAssembly(manifest);
  Loader.requests[1]!.result.resolve(new Compiled('replacement'));
  await flush();
  const frames = renderer.frames.length;
  renderer.loop!();
  assert.equal(renderer.frames.length, frames, 'continuous mode respects MRT preparation');
  renderer.preparations[1]!.resolve();
  await replacement;
  renderer.loop!();
  assert.equal(renderer.frames.length, frames + 1);
});

test('diagnostics can retain on-demand rendering', async (t) => {
  const { viewer, renderer } = setup(t, {
    renderMode: 'on-demand',
    loadInspector: async () => () => new THREE.InspectorBase(),
  });
  await viewer.init();
  renderer.loop!();
  renderer.loop!();
  assert.equal(renderer.frames.length, 1);
});

test('continuous rendering skips a hidden viewport and never restarts after disposal', async (t) => {
  const { viewer, renderer, container } = setup(t, {
    renderMode: 'continuous',
    loadInspector: async () => () => new THREE.InspectorBase(),
  });
  await viewer.init();
  const tick = renderer.loop!;
  tick();
  const host = container as unknown as { clientWidth: number; clientHeight: number };
  host.clientWidth = 0;
  host.clientHeight = 0;
  Observer.instances.at(-1)!.notify();
  tick();
  tick();
  assert.equal(renderer.frames.length, 1);
  host.clientWidth = 800;
  host.clientHeight = 600;
  Observer.instances.at(-1)!.notify();
  tick();
  assert.equal(renderer.frames.length, 2);
  await viewer.dispose();
  tick();
  assert.equal(renderer.frames.length, 2);
});

test('highlight updates only redraw; camera changes refresh hover after settling', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  model.part = 'case';
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();
  assert.equal(model.rays.length, 1);
  viewer.setHighlightedParts({ hovered: 'case', selected: 'exhaust_pipe' });
  renderer.loop!();
  assert.equal(model.rays.length, 1);
  assert.equal(renderer.frames.length, 2);
  Controls.instances.at(-1)!.dispatchEvent({ type: 'change' });
  renderer.loop!();
  assert.equal(model.rays.length, 2);
  assert.equal(renderer.frames.length, 3);
});

test('failed replacement preserves the current scene; success releases the previous assembly', async (t) => {
  const { viewer, renderer } = setup(t);
  const first = viewer.loadAssembly(manifest);
  const old = new Compiled('old');
  Loader.requests[0]!.result.resolve(old);
  await first;
  const original = Model.instances[0]!;
  const failed = assert.rejects(viewer.loadAssembly(manifest), /broken/);
  Loader.requests[1]!.result.reject(new Error('broken'));
  await failed;
  renderer.loop!();
  assert.deepEqual(renderer.frames.at(-1), [original.object]);
  assert.equal(old.disposals, 0);
  const replacement = viewer.loadAssembly(manifest);
  Loader.requests[2]!.result.resolve(new Compiled('replacement'));
  await replacement;
  renderer.loop!();
  assert.deepEqual(renderer.frames.at(-1), [Model.instances[1]!.object]);
  assert.equal(old.disposals, 1);
  assert.equal(original.disposals, 1);
});

test('a superseded download cannot commit even if it ignores cancellation', async (t) => {
  const { viewer } = setup(t);
  const first = assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  const second = viewer.loadAssembly(manifest);
  assert.ok(Loader.requests[0]!.signal.aborted);
  Loader.requests[1]!.result.resolve(new Compiled('new'));
  await second;
  const stale = new Compiled('stale');
  Loader.requests[0]!.result.resolve(stale);
  await first;
  assert.equal(stale.disposals, 1);
  assert.deepEqual(
    Model.instances.map((model) => model.compiled.label),
    ['new'],
  );
});

test('preparation is serialized and cancellation during compilation never replaces the scene', async (t) => {
  Renderer.deferCompile = true;
  const { viewer, renderer } = setup(t);
  const first = assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  Loader.requests[0]!.result.resolve(new Compiled('stale'));
  await flush();
  assert.equal(renderer.preparations.length, 1);
  const second = viewer.loadAssembly(manifest);
  Loader.requests[1]!.result.resolve(new Compiled('new'));
  await flush();
  assert.equal(renderer.preparations.length, 1);
  renderer.preparations[0]!.resolve();
  await first;
  await flush();
  assert.equal(Model.instances[0]!.disposals, 1);
  assert.equal(renderer.preparations.length, 2);
  renderer.preparations[1]!.resolve();
  await second;
  renderer.loop!();
  assert.deepEqual(renderer.frames.at(-1), [Model.instances[1]!.object]);
});

test('dispose waits for init and late decoding; no resource can arrive after cleanup', async (t) => {
  const pendingInit = deferred();
  Renderer.nextInit = pendingInit.promise;
  const { viewer, renderer } = setup(t);
  const loading = assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  let closed = false;
  const closing = viewer.dispose().then(() => {
    closed = true;
  });
  await flush();
  assert.equal(closed, false);
  const compiled = new Compiled('late');
  Loader.requests[0]!.result.resolve(compiled);
  pendingInit.resolve();
  await loading;
  await closing;
  assert.equal(compiled.disposals, 1);
  assert.equal(Model.instances.length, 0);
  assert.equal(renderer.disposals, 1);
  await assert.rejects(viewer.init(), { name: 'AbortError' });
  await assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  assert.equal(Loader.requests.length, 1);
});

test('dispose waits for an active shader compilation before releasing the renderer', async (t) => {
  Renderer.deferCompile = true;
  const { viewer, renderer } = setup(t);
  const loading = assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  Loader.requests[0]!.result.resolve(new Compiled('preparing'));
  await flush();
  const closing = viewer.dispose();
  await flush();
  assert.equal(renderer.disposals, 0);
  renderer.preparations[0]!.resolve();
  await loading;
  await closing;
  assert.equal(Model.instances[0]!.disposals, 1);
  assert.equal(renderer.disposals, 1);
});

test('highlight snapshots survive loading and selection remains independent of pointer events', async (t) => {
  const { viewer } = setup(t);
  const state: { hovered: 'case' | null; selected: 'exhaust_pipe' | null } = {
    hovered: 'case',
    selected: 'exhaust_pipe',
  };
  viewer.setHighlightedParts(state);
  state.selected = null;
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('new'));
  await loading;
  const model = Model.instances[0]!;
  assert.deepEqual(model.highlights.at(-1), { hovered: 'case', selected: 'exhaust_pipe' });
  const events: PartPointerEvent<MotoPartKey>[] = [];
  const unsubscribe = viewer.onPartPointerEvent((event) => events.push(event));
  model.part = 'right_mirror';
  const renderer = Renderer.instances[0]!;
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();
  assert.equal(events[0]!.partKey, 'right_mirror');
  assert.equal(model.highlights.length, 1);
  viewer.setHighlightedParts({ hovered: 'right_mirror', selected: 'exhaust_pipe' });
  assert.deepEqual(model.highlights.at(-1), { hovered: 'right_mirror', selected: 'exhaust_pipe' });
  unsubscribe();
  unsubscribe();
  pointer(renderer.domElement, 'pointerdown');
  pointer(renderer.domElement, 'pointerup');
  renderer.loop!();
  assert.equal(events.length, 1);
});

function pointer(element: EventTarget, type: string, x = 10, overrides = {}) {
  const event = new Event(type);
  Object.assign(event, {
    clientX: x,
    clientY: 20,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    ...overrides,
  });
  element.dispatchEvent(event);
  // Real pointer releases bubble from the canvas to its document.
  if (type === 'pointerup' && 'ownerDocument' in element) {
    (element.ownerDocument as EventTarget).dispatchEvent(event);
  }
}

test('a stationary press preserves hover and requests no frame; release queries the click once', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  const controls = Controls.instances.at(-1)!;
  const events: PartPointerEvent<MotoPartKey>[] = [];
  viewer.onPartPointerEvent((event) => {
    events.push(event);
    if (event.type === 'hover') {
      viewer.setHighlightedParts({ hovered: event.partKey, selected: null });
    }
  });
  model.part = 'exhaust_pipe';
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();
  renderer.loop!();
  const frames = renderer.frames.length;
  const updates = controls.updates;

  controls.dispatchEvent({ type: 'start' });
  pointer(renderer.domElement, 'pointerdown');
  for (let frame = 0; frame < 8; frame++) {
    renderer.loop!();
  }
  assert.equal(renderer.frames.length, frames);
  assert.equal(model.rays.length, 1);
  assert.deepEqual(events, [{ type: 'hover', partKey: 'exhaust_pipe' }]);

  pointer(renderer.domElement, 'pointerup');
  controls.dispatchEvent({ type: 'end' });
  renderer.loop!();
  renderer.loop!();
  assert.equal(renderer.frames.length, frames + 1);
  assert.equal(model.rays.length, 2, 'release performs one fresh query, with no hover restoration');
  assert.equal(controls.updates, updates, 'idle input must not advance residual damping');
  assert.deepEqual(events, [
    { type: 'hover', partKey: 'exhaust_pipe' },
    { type: 'click', partKey: 'exhaust_pipe' },
  ]);
});

test('a click before the hover frame shares that frame query', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  const controls = Controls.instances.at(-1)!;
  const events: PartPointerEvent<MotoPartKey>[] = [];
  viewer.onPartPointerEvent((event) => events.push(event));
  model.part = 'case';
  pointer(renderer.domElement, 'pointermove');
  controls.dispatchEvent({ type: 'start' });
  pointer(renderer.domElement, 'pointerdown');
  pointer(renderer.domElement, 'pointerup');
  controls.dispatchEvent({ type: 'end' });
  renderer.loop!();
  assert.equal(model.rays.length, 1);
  assert.deepEqual(events, [
    { type: 'hover', partKey: 'case' },
    { type: 'click', partKey: 'case' },
  ]);
});

test('paused navigation ignores pointer-only frames but still redraws viewport changes', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  const controls = Controls.instances.at(-1)!;
  model.part = 'case';
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();
  controls.dispatchEvent({ type: 'start' });
  controls.dispatchEvent({ type: 'change' });
  renderer.loop!();
  const frames = renderer.frames.length;
  const updates = controls.updates;
  controls.dispatchEvent({ type: 'start' });
  for (let x = 10; x < 40; x++) {
    pointer(renderer.domElement, 'pointermove', x);
    renderer.loop!();
  }
  assert.equal(renderer.frames.length, frames);
  assert.equal(controls.updates, updates);
  assert.equal(model.rays.length, 1);

  Observer.instances.at(-1)!.notify();
  renderer.loop!();
  assert.equal(
    renderer.frames.length,
    frames + 1,
    'resize must redraw even while hover is suspended',
  );
  assert.equal(model.rays.length, 1);
  controls.dispatchEvent({ type: 'end' });
  renderer.loop!();
  assert.equal(model.rays.length, 2);
});

for (const input of [
  { name: 'rotation', button: 0, pointerType: 'mouse' },
  { name: 'pan', button: 2, pointerType: 'mouse' },
  { name: 'dolly', button: 1, pointerType: 'mouse' },
  { name: 'touch', button: 0, pointerType: 'touch' },
]) {
  test(`${input.name} suspends hover through input and damping, then queries once`, async (t) => {
    const { viewer, renderer } = setup(t);
    const loading = viewer.loadAssembly(manifest);
    Loader.requests[0]!.result.resolve(new Compiled('model'));
    await loading;
    const model = Model.instances[0]!;
    const controls = Controls.instances.at(-1)!;
    const events: PartPointerEvent<MotoPartKey>[] = [];
    viewer.onPartPointerEvent((event) => events.push(event));
    model.part = 'case';
    pointer(renderer.domElement, 'pointermove');
    renderer.loop!();
    assert.equal(model.rays.length, 1);

    controls.dispatchEvent({ type: 'start' });
    pointer(renderer.domElement, 'pointerdown', 10, input);
    controls.changes.push(true, false, true);
    for (let frame = 0; frame < 3; frame++) {
      pointer(renderer.domElement, 'pointermove', 30 + frame, input);
      controls.dispatchEvent({ type: 'change' });
      renderer.loop!();
    }
    assert.equal(model.rays.length, 1, 'even a quiet frame during input must not restore hover');
    assert.deepEqual(events, [
      { type: 'hover', partKey: 'case' },
      { type: 'hover', partKey: null },
    ]);

    pointer(renderer.domElement, 'pointerup', 32, input);
    controls.dispatchEvent({ type: 'end' });
    model.part = 'exhaust_pipe';
    controls.changes.push(true, true, true, false);
    for (let frame = 0; frame < 3; frame++) {
      renderer.loop!();
    }
    assert.equal(model.rays.length, 1, 'ending input must not end damping');
    assert.equal(events.length, 2);
    renderer.loop!();
    assert.equal(model.rays.length, 2, 'settling refreshes the stationary pointer exactly once');
    assert.deepEqual(events.at(-1), { type: 'hover', partKey: 'exhaust_pipe' });
    assert.ok(model.rays.at(-1)!.origin.distanceTo(controls.camera.position) < 1e-12);
    renderer.loop!();
    renderer.loop!();
    assert.equal(model.rays.length, 2);
  });
}

test('wheel-like input without a pointer press suspends hover and can resume during damping', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  const controls = Controls.instances.at(-1)!;
  model.part = 'case';
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();
  controls.dispatchEvent({ type: 'start' });
  controls.dispatchEvent({ type: 'change' });
  controls.dispatchEvent({ type: 'end' });
  controls.changes.push(true);
  renderer.loop!();
  assert.equal(model.rays.length, 1);

  controls.dispatchEvent({ type: 'start' });
  renderer.loop!();
  assert.equal(
    model.rays.length,
    1,
    'new input keeps hover suspended even without camera movement',
  );
  controls.dispatchEvent({ type: 'end' });
  renderer.loop!();
  assert.equal(model.rays.length, 2);
  renderer.loop!();
  assert.equal(model.rays.length, 2);
});

test('a click during damping queries the current camera independently of hover', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  const controls = Controls.instances.at(-1)!;
  const events: PartPointerEvent<MotoPartKey>[] = [];
  viewer.onPartPointerEvent((event) => events.push(event));
  model.part = 'case';
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();

  controls.dispatchEvent({ type: 'start' });
  controls.dispatchEvent({ type: 'change' });
  controls.dispatchEvent({ type: 'end' });
  controls.changes.push(true, true, false);
  renderer.loop!();
  model.part = 'right_mirror';
  pointer(renderer.domElement, 'pointerdown');
  pointer(renderer.domElement, 'pointerup');
  renderer.loop!();
  assert.equal(model.rays.length, 2, 'only the explicit click may query during damping');
  assert.deepEqual(events, [
    { type: 'hover', partKey: 'case' },
    { type: 'hover', partKey: null },
    { type: 'click', partKey: 'right_mirror' },
  ]);
  assert.ok(model.rays.at(-1)!.origin.distanceTo(controls.camera.position) < 1e-12);
  renderer.loop!();
  assert.equal(model.rays.length, 3);
  assert.deepEqual(events.at(-1), { type: 'hover', partKey: 'right_mirror' });
});

test('replacing an assembly resets navigation, reuses controls, and restores hover', async (t) => {
  const { viewer, renderer } = setup(t);
  const first = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('old'));
  await first;
  const oldModel = Model.instances[0]!;
  const oldControls = Controls.instances.at(-1)!;
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();
  oldControls.dispatchEvent({ type: 'start' });
  oldControls.dispatchEvent({ type: 'change' });
  oldControls.changes.push(true, true);
  renderer.loop!();

  const second = viewer.loadAssembly(manifest);
  Loader.requests[1]!.result.resolve(new Compiled('new'));
  await second;
  assert.equal(Controls.instances.length, 1, 'assembly changes must reuse the camera rig');
  const model = Model.instances[1]!;
  model.part = 'exhaust_pipe';
  renderer.loop!();
  assert.equal(model.rays.length, 1);
  renderer.loop!();
  assert.equal(model.rays.length, 1, 'old inertia must not request more queries');
  assert.equal(oldModel.rays.length, 1);
  pointer(renderer.domElement, 'pointermove', 11);
  renderer.loop!();
  assert.equal(model.rays.length, 2);

  const loop = renderer.loop!;
  await viewer.dispose();
  const controls = Controls.instances.at(-1)!;
  controls.dispatchEvent({ type: 'start' });
  controls.dispatchEvent({ type: 'change' });
  controls.dispatchEvent({ type: 'end' });
  pointer(renderer.domElement, 'pointermove', 12);
  loop();
  assert.equal(model.rays.length, 2);
});

test('Vue highlight feedback reaches the current render without requesting a second frame', async (t) => {
  const { viewer, renderer } = setup(t);
  const state = shallowRef<HighlightState<MotoPartKey>>({ hovered: null, selected: 'case' });
  // WorkspaceCanvas observes a getter into App state, so parent props need no render turn.
  const getHighlights = () => state.value;
  const highlights = computed(() => getHighlights());
  t.after(watch(highlights, (value) => viewer.setHighlightedParts(value), { flush: 'sync' }));
  viewer.onPartPointerEvent((event) => {
    state.value =
      event.type === 'hover'
        ? { ...state.value, hovered: event.partKey }
        : { ...state.value, selected: event.partKey };
  });
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  model.part = 'exhaust_pipe';
  const render = t.mock.method(renderer, 'render', () => {
    assert.deepEqual(model.highlights.at(-1), state.value);
  });
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();
  renderer.loop!();
  assert.equal(render.mock.callCount(), 1);
  assert.deepEqual(state.value, { hovered: 'exhaust_pipe', selected: 'case' });
  pointer(renderer.domElement, 'pointerdown');
  pointer(renderer.domElement, 'pointerup');
  renderer.loop!();
  renderer.loop!();
  assert.equal(render.mock.callCount(), 2);
  assert.deepEqual(state.value, { hovered: 'exhaust_pipe', selected: 'exhaust_pipe' });
  state.value = { hovered: 'exhaust_pipe', selected: null };
  renderer.loop!();
  renderer.loop!();
  assert.equal(render.mock.callCount(), 3, 'UI selection changes still request a frame');
});

test('a viewport invalidation from a click subscriber survives the current render', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  model.part = 'case';
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!();
  const frames = renderer.frames.length;
  viewer.onPartPointerEvent((event) => {
    if (event.type === 'click') {
      Observer.instances[0]!.notify();
      viewer.setHighlightedParts({ hovered: 'case', selected: 'case' });
    }
  });
  pointer(renderer.domElement, 'pointerdown');
  pointer(renderer.domElement, 'pointerup');
  renderer.loop!();
  assert.equal(model.rays.length, 2);
  renderer.loop!();
  assert.equal(model.rays.length, 3, 'the next frame must refresh the invalidated view');
  renderer.loop!();
  assert.equal(renderer.frames.length, frames + 2);
});

test('input queued by a click subscriber is processed on the next frame', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  renderer.loop!();
  const events: PartPointerEvent<MotoPartKey>[] = [];
  viewer.onPartPointerEvent((event) => {
    if (event.type !== 'click') {
      return;
    }
    events.push(event);
    if (events.length === 1) {
      pointer(renderer.domElement, 'pointerdown', 20);
      pointer(renderer.domElement, 'pointerup', 20);
    }
  });
  pointer(renderer.domElement, 'pointerdown');
  pointer(renderer.domElement, 'pointerup');
  renderer.loop!();
  assert.equal(events.length, 1);
  renderer.loop!();
  assert.equal(events.length, 2, 'a request raised during interaction must not be cleared');
});

test('a click subscriber starts focus on the next frame and hover resumes once after arrival', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  model.part = 'case';
  const events: PartPointerEvent<MotoPartKey>[] = [];
  viewer.onPartPointerEvent((event) => {
    events.push(event);
    if (event.type === 'click' && event.partKey) {
      viewer.focusPart(event.partKey);
    }
  });
  pointer(renderer.domElement, 'pointermove');
  renderer.loop!(0);
  const before = renderer.poses.at(-1)!.clone();
  pointer(renderer.domElement, 'pointerdown');
  pointer(renderer.domElement, 'pointerup');
  renderer.loop!(10);
  assert.deepEqual(
    renderer.poses.at(-1),
    before,
    'focus must not mutate the camera inside picking',
  );
  assert.deepEqual(model.focusQueries, ['case']);
  renderer.loop!(20);
  renderer.loop!(620);
  assert.ok(renderer.poses.at(-1)!.distanceTo(before) > 0.01);
  assert.equal(model.rays.length, 2, 'flight frames must not query hover');
  renderer.loop!(1220);
  assert.equal(model.rays.length, 3);
  assert.deepEqual(events, [
    { type: 'hover', partKey: 'case' },
    { type: 'click', partKey: 'case' },
    { type: 'hover', partKey: null },
    { type: 'hover', partKey: 'case' },
  ]);
  const frames = renderer.frames.length;
  renderer.loop!(1300);
  renderer.loop!(1400);
  assert.equal(renderer.frames.length, frames);
});

test('direct focus and repeated focus are independent of selection; unavailable commands are discarded', async (t) => {
  const { viewer, renderer } = setup(t);
  viewer.focusPart('case');
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  const model = Model.instances[0]!;
  assert.deepEqual(model.focusQueries, [], 'preload commands must not be replayed');
  viewer.setHighlightedParts({ hovered: null, selected: 'exhaust_pipe' });
  renderer.loop!(0);
  const before = renderer.poses.at(-1)!.clone();
  viewer.focusPart('body');
  renderer.loop!(10);
  assert.deepEqual(renderer.poses.at(-1), before);
  viewer.focusPart('case');
  renderer.loop!(20);
  renderer.loop!(1220);
  assert.deepEqual(model.highlights.at(-1), { hovered: null, selected: 'exhaust_pipe' });
  viewer.focusPart('case');
  assert.deepEqual(model.focusQueries, ['body', 'case', 'case']);
  const frames = renderer.frames.length;
  renderer.loop!(1300);
  assert.equal(renderer.frames.length, frames, 'an attained pose should remain idle');
  await viewer.dispose();
  viewer.focusPart('case');
  assert.equal(model.focusQueries.length, 3);
});

test('a zero-sized canvas pauses a flight, while a successful assembly commit cancels it', async (t) => {
  const { viewer, renderer, container } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('model'));
  await loading;
  viewer.focusPart('case');
  renderer.loop!(0);
  renderer.loop!(400);
  const displayed = renderer.poses.at(-1)!.clone();
  Object.assign(container, { clientWidth: 0 });
  Observer.instances.at(-1)!.notify();
  renderer.loop!(9000);
  Object.assign(container, { clientWidth: 800 });
  Observer.instances.at(-1)!.notify();
  renderer.loop!(10000);
  assert.deepEqual(renderer.poses.at(-1), displayed);
  renderer.loop!(10800);
  const controls = Controls.instances.at(-1)!;
  controls.changes.push(true);
  controls.dispatchEvent({ type: 'change' });
  renderer.loop!(10810);
  const failed = viewer.loadAssembly(manifest);
  const rejection = assert.rejects(failed, /failed/);
  viewer.focusPart('case');
  renderer.loop!(10820);
  const beforeFailure = renderer.poses.at(-1)!.clone();
  Loader.requests[1]!.result.reject(new Error('failed'));
  await rejection;
  renderer.loop!(10900);
  assert.ok(
    renderer.poses.at(-1)!.distanceTo(beforeFailure) > 1e-5,
    'failed load must preserve the active flight',
  );
  const replacement = viewer.loadAssembly(manifest);
  Loader.requests[2]!.result.resolve(new Compiled('replacement'));
  await replacement;
  renderer.loop!(11000);
  const frames = renderer.frames.length;
  renderer.loop!(12000);
  assert.equal(renderer.frames.length, frames, 'old flight must not continue after replacement');
});

/** Records ownership at the filter boundary without mocking pipeline transitions. */
class TrackedOutline implements OutlineFilter {
  sources: OutlineSource[] = [];
  sizes: [number, number][] = [];
  releases = 0;
  listeners = new Set<() => void>();
  build(source: OutlineSource): OutlineGraph {
    this.sources.push(source);
    return {
      coverage: source.fullMask.rg,
      visibility: source.visibleMask.rg,
      resize: (width, height) => {
        this.sizes.push([width, height]);
      },
      dispose: () => {
        this.releases++;
      },
    };
  }
  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  change() {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

test('initial renderer size reaches the graph once, before pipeline construction', async (t) => {
  const original = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio')!;
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1.5 });
  t.after(() => Object.defineProperty(window, 'devicePixelRatio', original));
  const outline = new TrackedOutline();
  const viewer = new SplatViewer({
    container: { clientWidth: 639, clientHeight: 359, appendChild() {} } as unknown as HTMLElement,
    outline,
    outlineComposition: new OutlineStyle(),
  });
  t.after(() => viewer.dispose());
  await viewer.init();
  const renderer = Renderer.instances[0]!;
  assert.deepEqual(renderer.sizes, [[639, 359]], 'renderer must not be sized twice on startup');
  assert.deepEqual(outline.sizes, [[958, 538]], 'graph must never see the default 300×150 size');
  assert.equal(renderer.initCalls, 1);
});

test('an initially hidden host starts its graph at 1×1', async (t) => {
  const outline = new TrackedOutline();
  const viewer = new SplatViewer({
    container: { clientWidth: 0, clientHeight: 0, appendChild() {} } as unknown as HTMLElement,
    outline,
    outlineComposition: new OutlineStyle(),
  });
  t.after(() => viewer.dispose());
  await viewer.init();
  assert.deepEqual(Renderer.instances[0]!.sizes, [[1, 1]]);
  assert.deepEqual(outline.sizes, [[1, 1]]);
});

test('outline and style changes coalesce into one draw without advancing the camera', async (t) => {
  const { viewer, renderer, outline, outlineComposition } = setup(t);
  await viewer.init();
  renderer.loop!();
  const updates = Controls.instances.at(-1)!.updates;
  const frames = renderer.frames.length;
  outline.configure({ threshold: 0.6 });
  outlineComposition.setColor('#ff8000');
  renderer.loop!();
  renderer.loop!();
  assert.equal(renderer.frames.length, frames + 1);
  assert.equal(Controls.instances.at(-1)!.updates, updates);
  outline.configure({ threshold: 0.6 });
  outlineComposition.setColor('#ff8000');
  renderer.loop!();
  assert.equal(renderer.frames.length, frames + 1);
});

test('outline replacement has one owner, ignores identical filters and preserves a failed candidate', async (t) => {
  const { viewer, renderer, outlineComposition } = setup(t);
  await viewer.init();
  const first = new TrackedOutline();
  const second = new TrackedOutline();
  viewer.setOutline(first);
  viewer.setOutline(first);
  assert.equal(first.sources.length, 1);
  assert.equal(first.releases, 0);
  assert.throws(
    () =>
      viewer.setOutline({
        build() {
          throw new Error('build failed');
        },
        onChange() {
          throw new Error('must not subscribe');
        },
      }),
    /build failed/,
  );
  assert.equal(first.releases, 0);
  assert.equal(first.listeners.size, 1);
  viewer.setOutline(second);
  assert.equal(first.releases, 1);
  assert.equal(first.listeners.size, 0);
  assert.equal(second.sources[0]!.fullMask, first.sources[0]!.fullMask);
  renderer.loop!();
  const frames = renderer.frames.length;
  first.change();
  renderer.loop!();
  assert.equal(renderer.frames.length, frames);
  await viewer.dispose();
  await viewer.dispose();
  assert.equal(second.releases, 1);
  assert.equal(second.listeners.size, 0);
  assert.throws(() => viewer.setOutline(first), /disposed/);
  outlineComposition.setColor('#112233');
  second.change();
  assert.equal(renderer.frames.length, frames);
});

test('a subscription failure releases the candidate graph and keeps the active filter attached', async (t) => {
  const { viewer } = setup(t);
  await viewer.init();
  const active = new TrackedOutline();
  const candidate = new TrackedOutline();
  candidate.onChange = () => {
    throw new Error('subscription failed');
  };
  viewer.setOutline(active);
  assert.throws(() => viewer.setOutline(candidate), /subscription failed/);
  assert.equal(candidate.releases, 1);
  assert.equal(active.releases, 0);
  assert.equal(active.listeners.size, 1);
});

test('a failed initial filter releases its graph and renderer during init', async () => {
  const filter = new TrackedOutline();
  filter.onChange = () => {
    throw new Error('initial subscription failed');
  };
  const viewer = new SplatViewer({
    container: { clientWidth: 800, clientHeight: 600, appendChild() {} } as unknown as HTMLElement,
    outline: filter,
    outlineComposition: new OutlineStyle(),
  });
  await assert.rejects(viewer.init(), /initial subscription failed/);
  assert.equal(filter.releases, 1);
  assert.equal(Renderer.instances[0]!.disposals, 1);
  await viewer.dispose();
  assert.equal(Renderer.instances[0]!.removals, 1);
  assert.equal(Renderer.instances[0]!.initCalls, 1);
});

test('outline changes during preparation preserve renderer state and pending camera work', async (t) => {
  const { viewer, renderer, outlineComposition } = setup(t);
  const initial = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('initial'));
  await initial;
  renderer.loop!();
  Renderer.deferCompile = true;
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[1]!.result.resolve(new Compiled('replacement'));
  await flush();
  const target = renderer.target;
  const mrt = renderer.mrt;
  const frames = renderer.frames.length;
  const outline = new SeparableDilationOutline();
  viewer.setOutline(outline);
  outline.configure({ threshold: 0.7, radius: 8 });
  outlineComposition.setColor('#ff0000');
  assert.equal(renderer.target, target);
  assert.equal(renderer.mrt, mrt);
  renderer.loop!();
  assert.equal(renderer.frames.length, frames);
  renderer.preparations[1]!.resolve();
  await loading;
  const controls = Controls.instances.at(-1)!;
  controls.dispatchEvent({ type: 'change' });
  const updates = controls.updates;
  outline.configure({ threshold: 0.6, radius: 3 });
  renderer.loop!();
  assert.equal(renderer.frames.length, frames + 1);
  assert.ok(controls.updates > updates, 'uniform updates must not downgrade a pending update');
});

test('graph sizing follows the scene and defers resize until preparation releases the renderer', async (t) => {
  const { viewer, renderer, container } = setup(t);
  await viewer.init();
  const first = new TrackedOutline();
  viewer.setOutline(first);
  assert.deepEqual(first.sizes, [[800, 600]]);
  Object.assign(container, { clientWidth: 65, clientHeight: 33 });
  Observer.instances.at(-1)!.notify();
  Observer.instances.at(-1)!.notify();
  assert.deepEqual(
    first.sizes,
    [
      [800, 600],
      [65, 33],
    ],
    'unchanged sizes must not resize RTTs again',
  );

  Renderer.deferCompile = true;
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('sizing'));
  await flush();
  Object.assign(container, { clientWidth: 1, clientHeight: 17 });
  Observer.instances.at(-1)!.notify();
  assert.equal(first.sizes.length, 2);
  const second = new TrackedOutline();
  viewer.setOutline(second);
  assert.deepEqual(second.sizes, [[65, 33]], 'candidate starts at the last committed scene size');
  renderer.preparations[0]!.resolve();
  await loading;
  assert.deepEqual(second.sizes, [
    [65, 33],
    [1, 17],
  ]);
  Object.assign(container, { clientWidth: 0, clientHeight: 0 });
  Observer.instances.at(-1)!.notify();
  assert.deepEqual(second.sizes.at(-1), [1, 1]);
});

test('a failed candidate resize releases its graph without replacing the current filter', async (t) => {
  const { viewer } = setup(t);
  await viewer.init();
  const active = new TrackedOutline();
  viewer.setOutline(active);
  class InvalidSizeOutline extends TrackedOutline {
    override build(source: OutlineSource): OutlineGraph {
      const graph = super.build(source);
      graph.resize = () => {
        throw new Error('resize failed');
      };
      return graph;
    }
  }
  const candidate = new InvalidSizeOutline();
  assert.throws(() => viewer.setOutline(candidate), /resize failed/);
  assert.equal(candidate.releases, 1);
  assert.equal(active.releases, 0);
  assert.equal(active.listeners.size, 1);
});

test('a failed pipeline release still disposes the renderer and removes the canvas', async (t) => {
  const release = t.mock.method(
    SplatFramePipeline.prototype,
    'dispose',
    async function (this: SplatFramePipeline) {
      await release.mock.original.call(this);
      throw new Error('pipeline release failed');
    },
  );
  const viewer = new SplatViewer({
    container: { clientWidth: 800, clientHeight: 600, appendChild() {} } as unknown as HTMLElement,
    outline: new Cross4Outline(),
    outlineComposition: new OutlineStyle(),
  });
  await viewer.init();
  await assert.rejects(viewer.dispose(), /cleanup failed/);
  assert.equal(Renderer.instances[0]!.disposals, 1);
  assert.equal(Renderer.instances[0]!.removals, 1);
});

test('a failed observer disconnect does not skip engine cleanup', async (t) => {
  const viewer = new SplatViewer({
    container: { clientWidth: 800, clientHeight: 600, appendChild() {} } as unknown as HTMLElement,
    outline: new Cross4Outline(),
    outlineComposition: new OutlineStyle(),
  });
  await viewer.init();
  t.mock.method(Observer.instances[0]!, 'disconnect', () => {
    throw new Error('observer failed');
  });
  await assert.rejects(viewer.dispose(), /cleanup failed/);
  assert.equal(Renderer.instances[0]!.disposals, 1);
  assert.equal(Renderer.instances[0]!.removals, 1);
});

test('annotation deadlines skip all work before due time and sample without a GPU draw', async (t) => {
  const { viewer, renderer } = setup(t);
  const loading = viewer.loadAssembly(manifest);
  Loader.requests[0]!.result.resolve(new Compiled('deadline'));
  await loading;
  const model = Model.instances[0]!;
  model.nextAnnotationUpdateAt = 130;
  renderer.loop!(100);
  const frames = renderer.frames.length;
  const controls = Controls.instances.at(-1)!;
  const updates = controls.updates;
  const rays = model.rays.length;
  for (const time of [108, 116, 125]) {
    renderer.loop!(time);
  }
  assert.deepEqual(model.observationTimes, [100]);
  assert.equal(renderer.frames.length, frames);
  assert.equal(controls.updates, updates);
  assert.equal(model.rays.length, rays);
  model.nextAnnotationUpdateAt = null;
  renderer.loop!(133);
  assert.deepEqual(model.observationTimes, [100, 133]);
  assert.equal(renderer.frames.length, frames);
  assert.equal(controls.updates, updates);
  assert.equal(model.rays.length, rays);
  renderer.loop!(150);
  assert.deepEqual(model.observationTimes, [100, 133]);
});
