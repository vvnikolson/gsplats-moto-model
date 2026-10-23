import type { MotoPartKey } from '../src/assemblies/moto.ts';
import assert from 'node:assert/strict';
import { after, beforeEach, mock, test, type TestContext } from 'node:test';
import * as THREE from 'three/webgpu';
import { computed, shallowRef, watch } from 'vue';
import type {
  AssemblyManifest,
  HighlightState,
  PartPointerEvent,
} from '../src/viewer/contracts.ts';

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
  constructor(compiled: Compiled) {
    this.compiled = compiled;
    Model.instances.push(this);
  }
  setHighlightedParts(state: HighlightState<MotoPartKey>) {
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
  pick(raycaster: THREE.Raycaster) {
    this.rays.push(raycaster.ray.clone());
    return this.part;
  }
}

class Renderer {
  static instances: Renderer[] = [];
  static nextInit: Promise<void> = Promise.resolve();
  static deferCompile = false;
  readonly domElement = Object.assign(new EventTarget(), {
    remove: () => this.removals++,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  });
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
    if (!Renderer.deferCompile) {
      result.resolve();
    }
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
mock.module('three/webgpu', { namedExports: { ...THREE, WebGPURenderer: Renderer } });
mock.module('three/addons/controls/OrbitControls.js', {
  namedExports: { OrbitControls: Controls },
});
mock.module('../src/viewer/AssemblyLoader.ts', {
  namedExports: { AssemblyLoader: Loader, SPZGeometrySource: class {} },
});
mock.module('../src/viewer/SplatAssembly.ts', { namedExports: { SplatAssembly: Model } });
const { SplatViewer } = await import('../src/viewer/SplatViewer.ts');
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
  Observer.instances = [];
  Renderer.nextInit = Promise.resolve();
  Renderer.deferCompile = false;
});

function setup(t: TestContext) {
  const container = {
    clientWidth: 800,
    clientHeight: 600,
    appendChild() {},
  } as unknown as HTMLElement;
  const viewer = new SplatViewer<MotoPartKey>({ container });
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
