import assert from 'node:assert/strict';
import { after, beforeEach, mock, test, type TestContext } from 'node:test';
import * as THREE from 'three/webgpu';
import type {
  AssemblyManifest,
  HighlightState,
  PartPointerEvent,
} from '../src/viewer/contracts.ts';
import type { InteractionOptions } from '../src/viewer/InteractionController.ts';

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
  load(_manifest: AssemblyManifest, signal: AbortSignal) {
    const result = deferred<Compiled>();
    Loader.requests.push({ signal, result });
    return result.promise;
  }
}

class Model {
  static instances: Model[] = [];
  readonly object = new THREE.Object3D();
  readonly compiled: Compiled;
  highlights: HighlightState[] = [];
  disposals = 0;
  constructor(compiled: Compiled) {
    this.compiled = compiled;
    Model.instances.push(this);
  }
  setHighlightedParts(state: HighlightState) {
    this.highlights.push(state);
  }
  getWorldBounds() {
    return new THREE.Sphere(new THREE.Vector3(), 1);
  }
  dispose() {
    this.disposals++;
    this.object.removeFromParent();
    this.compiled.dispose();
  }
  pick() {
    return null;
  }
}

class Renderer {
  static instances: Renderer[] = [];
  static nextInit: Promise<void> = Promise.resolve();
  static deferCompile = false;
  readonly domElement = { remove: () => this.removals++ };
  readonly initialization = Renderer.nextInit;
  readonly preparations: ReturnType<typeof deferred<void>>[] = [];
  loop: (() => void) | null = null;
  initCalls = 0;
  disposals = 0;
  removals = 0;
  frames: THREE.Object3D[][] = [];
  constructor() {
    Renderer.instances.push(this);
  }
  init() {
    this.initCalls++;
    return this.initialization;
  }
  async setAnimationLoop(loop: (() => void) | null) {
    this.loop = loop;
  }
  compileAsync() {
    const result = deferred();
    this.preparations.push(result);
    if (!Renderer.deferCompile) result.resolve();
    return result.promise;
  }
  render(scene: THREE.Scene) {
    this.frames.push([...scene.children]);
  }
  setPixelRatio() {}
  setSize() {}
  async dispose() {
    this.disposals++;
    this.loop = null;
  }
}

class Controls extends THREE.EventDispatcher<{ change: {} }> {
  static instances: Controls[] = [];
  target = new THREE.Vector3();
  enableDamping = false;
  minDistance = 0;
  maxDistance = Infinity;
  constructor() {
    super();
    Controls.instances.push(this);
  }
  update() {}
  dispose() {}
}

class Interaction {
  static instances: Interaction[] = [];
  readonly options: InteractionOptions;
  viewInvalidations = 0;
  constructor(options: InteractionOptions) {
    this.options = options;
    Interaction.instances.push(this);
  }
  update() {}
  invalidateView() {
    this.viewInvalidations++;
    this.options.invalidate();
  }
  reset() {
    this.options.invalidate();
  }
  dispose() {}
}

// Mock only external effects. The actual viewer owns every tested state transition.
mock.module('three/webgpu', { namedExports: { ...THREE, WebGPURenderer: Renderer } });
mock.module('three/addons/controls/OrbitControls.js', {
  namedExports: { OrbitControls: Controls },
});
mock.module('../src/viewer/AssemblyLoader.ts', {
  namedExports: { AssemblyLoader: Loader, SPZGeometrySource: class {} },
});
mock.module('../src/viewer/SplatAssembly.ts', { namedExports: { SplatAssembly: Model } });
mock.module('../src/viewer/InteractionController.ts', {
  namedExports: { InteractionController: Interaction },
});
const { SplatViewer } = await import('../src/viewer/SplatViewer.ts');
const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const savedObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
Object.defineProperty(globalThis, 'window', { configurable: true, value: { devicePixelRatio: 1 } });
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: class {
    observe() {}
    disconnect() {}
  },
});
after(() => {
  if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (savedObserver) Object.defineProperty(globalThis, 'ResizeObserver', savedObserver);
  else Reflect.deleteProperty(globalThis, 'ResizeObserver');
});

const manifest: AssemblyManifest = {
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
  Interaction.instances = [];
  Renderer.nextInit = Promise.resolve();
  Renderer.deferCompile = false;
});

function setup(t: TestContext) {
  const container = {
    clientWidth: 800,
    clientHeight: 600,
    appendChild() {},
  } as unknown as HTMLElement;
  const viewer = new SplatViewer({ container });
  t.after(() => viewer.dispose());
  return { viewer, renderer: Renderer.instances[0]! };
}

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

test('highlight updates redraw without invalidating the pointer ray; camera changes invalidate it', async (t) => {
  const { viewer, renderer } = setup(t);
  await viewer.init();
  const input = Interaction.instances[0]!;
  renderer.loop!();
  viewer.setHighlightedParts({ hovered: 'case', selected: 'exhaust_pipe' });
  renderer.loop!();
  assert.equal(input.viewInvalidations, 0);
  assert.equal(renderer.frames.length, 2);
  Controls.instances.at(-1)!.dispatchEvent({ type: 'change' });
  assert.equal(input.viewInvalidations, 1);
  renderer.loop!();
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
  const events: PartPointerEvent[] = [];
  const unsubscribe = viewer.onPartPointerEvent((event) => events.push(event));
  Interaction.instances[0]!.options.emit({ type: 'hover', partKey: 'right_mirror' });
  assert.equal(events[0]!.partKey, 'right_mirror');
  assert.equal(model.highlights.length, 1);
  viewer.setHighlightedParts({ hovered: 'right_mirror', selected: 'exhaust_pipe' });
  assert.deepEqual(model.highlights.at(-1), { hovered: 'right_mirror', selected: 'exhaust_pipe' });
  unsubscribe();
  unsubscribe();
  Interaction.instances[0]!.options.emit({ type: 'click', partKey: null });
  assert.equal(events.length, 1);
});
