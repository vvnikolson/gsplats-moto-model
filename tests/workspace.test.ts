import assert from 'node:assert/strict';
import { mock, test, type TestContext } from 'node:test';
import { InspectorBase, type WebGPURenderer } from 'three/webgpu';
import { CanvasViewer } from '../src/workspace/CanvasViewer.ts';
import {
  BrowserGraphicsRuntime,
  loadInspector,
  type InspectorFactory,
} from '../src/workspace/BrowserGraphicsRuntime.ts';
import { resolveViewerDiagnostics } from '../src/workspace/threeInspector.ts';
import type { HostEngine } from '../src/engine/runtime.ts';
import type { EngineFrame, ViewChange, RenderViewport } from '../src/engine/index.ts';
import { fakeHost } from './fake-host.ts';

function setupCanvas(t: TestContext) {
  const documentEvents = new EventTarget();
  const captured = new Set<number>();
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: documentEvents,
    setPointerCapture: (id: number) => captured.add(id),
    hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture: (id: number) => captured.delete(id),
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 600 }),
    remove: t.mock.fn(),
  });
  const container = { clientWidth: 800, clientHeight: 600, appendChild: t.mock.fn() };
  let frame: (value: EngineFrame) => void = () => {},
    input: () => void = () => {},
    view: (value: ViewChange) => void = () => {};
  const host = fakeHost(),
    base = host.createViewer<string>({ container: container as unknown as HTMLElement });
  const engine: HostEngine<string> = {
    view: {
      ...base.view,
      onFrame: (callback) => {
        frame = callback;
        return () => {
          frame = () => {};
        };
      },
    },
    init: async () => {},
    isInteractive: true,
    setNavigationMode: t.mock.fn(),
    navigate: t.mock.fn(),
    resize: t.mock.fn(),
    pick: t.mock.fn(() => 'part'),
    requestFrame: t.mock.fn(),
    onBeforeFrame: (callback) => {
      input = callback;
      return () => {
        input = () => {};
      };
    },
    dispose: t.mock.fn(async () => {
      await base.dispose();
    }),
    onViewChange: (callback) => {
      view = callback;
      return () => {
        view = () => {};
      };
    },
  };
  const disconnect = t.mock.fn();
  let resize: () => void = () => {};
  class Observer {
    constructor(callback: () => void) {
      resize = callback;
    }
    observe() {}
    disconnect = disconnect;
  }
  for (const [key, value] of Object.entries({
    document: { createElement: () => canvas },
    window: { devicePixelRatio: 1.5 },
    ResizeObserver: Observer,
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
    });
  }
  const createEngine = t.mock.fn((_canvas: HTMLCanvasElement, _viewport: RenderViewport) => engine);
  const viewer = new CanvasViewer<string>(
    { container: container as unknown as HTMLElement },
    createEngine,
  );
  const dispose = t.mock.method(viewer, 'dispose');
  t.after(async () => {
    if (dispose.mock.callCount() === 0) {
      await viewer.dispose();
    }
  });
  return {
    viewer,
    engine,
    canvas,
    container,
    documentEvents,
    disconnect,
    host,
    createEngine,
    frame: () => {
      input();
      frame({
        timeMs: 0,
        interactive: engine.isInteractive,
        cameraPose: engine.view.getCameraPose(),
        cameraPosition: { x: 0, y: 0, z: 3 },
        focusedPart: null,
      });
    },
    view: (reason: ViewChange['reason']) => view({ reason }),
    resize: () => resize(),
  };
}
function pointer(target: EventTarget, type: string, x = 410) {
  target.dispatchEvent(
    Object.assign(new Event(type), {
      clientX: x,
      clientY: 320,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
    }),
  );
}

void test('canvas forwards its initial viewport and publishes immutable pointer events before returning from a frame', async (t) => {
  const { viewer, canvas, engine, frame, createEngine } = setupCanvas(t);
  assert.deepEqual(createEngine.mock.calls[0]!.arguments, [
    canvas,
    { width: 800, height: 600, pixelRatio: 1.5 },
  ]);
  const events: unknown[] = [];
  viewer.onPartPointerEvent((event) => {
    assert.ok(Object.isFrozen(event));
    events.push(event);
  });
  const pick = t.mock.method(engine, 'pick');
  pointer(canvas, 'pointermove');
  pointer(canvas, 'pointermove');
  assert.equal(pick.mock.callCount(), 0);
  frame();
  assert.deepEqual(pick.mock.calls[0]!.arguments, [{ x: 0, y: 0 }]);
  assert.deepEqual(events, [{ type: 'hover', partKey: 'part' }]);
});

void test('view notifications refresh picking without requesting a redundant camera frame', (t) => {
  const { canvas, engine, frame, view } = setupCanvas(t);
  pointer(canvas, 'pointermove');
  frame();
  const requests = t.mock.method(engine, 'requestFrame');
  const pick = t.mock.method(engine, 'pick');
  view('navigation');
  assert.equal(requests.mock.callCount(), 0);
  frame();
  assert.equal(pick.mock.callCount(), 1);
  assert.equal(requests.mock.callCount(), 0);
});

void test('canvas converts DPR and container resizes into one atomic viewport', (t) => {
  const { container, engine, resize } = setupCanvas(t);
  const resized = t.mock.method(engine, 'resize');
  container.clientWidth = 900;
  container.clientHeight = 0;
  resize();
  assert.deepEqual(resized.mock.calls[0]!.arguments, [{ width: 900, height: 0, pixelRatio: 1.5 }]);
});

void test('stationary press requests no frame and click uses a fresh query', (t) => {
  const { viewer, canvas, engine, frame } = setupCanvas(t);
  const events: unknown[] = [],
    pick = t.mock.method(engine, 'pick'),
    requested = t.mock.method(engine, 'requestFrame');
  viewer.onPartPointerEvent((event) => events.push(event));
  pointer(canvas, 'pointermove');
  frame();
  const count = requested.mock.callCount();
  pointer(canvas, 'pointerdown');
  assert.equal(requested.mock.callCount(), count);
  pointer(canvas, 'pointerup');
  frame();
  assert.equal(pick.mock.callCount(), 2);
  assert.deepEqual(events, [
    { type: 'hover', partKey: 'part' },
    { type: 'click', partKey: 'part' },
  ]);
});

void test('assembly replacement clears pending input and resets gesture ownership', (t) => {
  const { viewer, canvas, frame, view } = setupCanvas(t);
  const events: unknown[] = [];
  viewer.onPartPointerEvent((event) => events.push(event));
  pointer(canvas, 'pointerdown');
  pointer(canvas, 'pointerup');
  view('assembly');
  frame();
  assert.deepEqual(events, []);
});

void test('pose replacement resets a held browser gesture and refreshes pointer projection', (t) => {
  const { viewer, canvas, documentEvents, engine, frame, view } = setupCanvas(t);
  const events: string[] = [];
  viewer.onPartPointerEvent((event) => events.push(event.type));
  const navigate = t.mock.method(engine, 'navigate');
  const pick = t.mock.method(engine, 'pick');
  pointer(canvas, 'pointermove');
  frame();
  pointer(canvas, 'pointerdown');
  assert.equal(canvas.hasPointerCapture(1), true);
  const commands = navigate.mock.callCount();
  view('pose');
  assert.equal(canvas.hasPointerCapture(1), false, 'reset releases capture before pointerup');
  pointer(documentEvents, 'pointermove', 500);
  pointer(canvas, 'pointerup');
  pointer(documentEvents, 'pointerup');
  assert.equal(navigate.mock.callCount(), commands, 'old gesture must not continue after restore');
  const count = pick.mock.callCount();
  frame();
  assert.equal(pick.mock.callCount(), count + 1);
  assert.equal(events.includes('click'), false, 'the old press must not click the restored scene');
  assert.equal(viewer.view, engine.view, 'the browser host must expose the same scene capability');
});

void test('input and viewport invalidation raised by click subscribers survive until the next frame', (t) => {
  const { viewer, canvas, engine, frame, view } = setupCanvas(t);
  const pick = t.mock.method(engine, 'pick');
  viewer.onPartPointerEvent((event) => {
    if (event.type === 'click') {
      view('resize');
      pointer(canvas, 'pointermove', 500);
    }
  });
  pointer(canvas, 'pointerdown');
  pointer(canvas, 'pointerup');
  frame();
  const count = pick.mock.callCount();
  frame();
  assert.equal(pick.mock.callCount(), count + 1);
});

void test('dispose disconnects browser bindings before awaiting engine release and removes canvas last', async (t) => {
  const { viewer, engine, canvas, disconnect, frame } = setupCanvas(t);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const release = t.mock.method(engine, 'dispose', () => pending);
  const requested = t.mock.method(engine, 'requestFrame');
  const disposal = viewer.dispose();
  assert.equal(viewer.dispose(), disposal);
  assert.equal(disconnect.mock.callCount(), 1);
  assert.equal(release.mock.callCount(), 1);
  assert.equal(canvas.remove.mock.callCount(), 0);
  pointer(canvas, 'pointermove');
  frame();
  assert.equal(requested.mock.callCount(), 0);
  finish();
  await disposal;
  assert.equal(canvas.remove.mock.callCount(), 1);
  assert.throws(() => viewer.onPartPointerEvent(() => {}), /disposed/);
});

void test('observer cleanup failure still releases engine and canvas, retaining the actual error', async (t) => {
  const { viewer, canvas, disconnect, host } = setupCanvas(t);
  const failure = new Error('disconnect failed');
  disconnect.mock.mockImplementation(() => {
    throw failure;
  });
  await assert.rejects(
    viewer.dispose(),
    (error) => error instanceof AggregateError && error.errors.includes(failure),
  );
  assert.equal(host.disposals, 1);
  assert.equal(canvas.remove.mock.callCount(), 1);
});

void test('engine cleanup failure still removes the canvas', async (t) => {
  const { viewer, canvas, engine } = setupCanvas(t);
  const failure = new Error('engine release failed');
  t.mock.method(engine, 'dispose', async () => {
    throw failure;
  });
  await assert.rejects(
    viewer.dispose(),
    (error) => error instanceof AggregateError && error.errors.includes(failure),
  );
  assert.equal(canvas.remove.mock.callCount(), 1);
});

const construct = mock.fn();
mock.module('three/addons/inspector/Inspector.js', {
  namedExports: {
    Inspector: class extends InspectorBase {
      constructor() {
        super();
        construct();
      }
    },
  },
});

void test('diagnostics require the explicit inspector=1 opt-in', () => {
  for (const search of ['', '?other=1', '?inspector', '?inspector=0', '?inspector=true']) {
    assert.equal(resolveViewerDiagnostics(search), undefined);
  }
  assert.equal(resolveViewerDiagnostics('?other=1&inspector=1')!.renderMode, 'continuous');
});

void test('loading diagnostics returns a factory without constructing UI', async () => {
  assert.equal(construct.mock.callCount(), 0);
  const factory = await loadInspector();
  assert.equal(construct.mock.callCount(), 0);
  const first = factory();
  const second = factory();
  assert.ok(first instanceof InspectorBase);
  assert.notEqual(first, second, 'each viewer owns its inspector');
  assert.equal(construct.mock.callCount(), 2);
  first.dispose();
  second.dispose();
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setupRuntime(t: TestContext) {
  const gpu = deferred(),
    loading = deferred<InspectorFactory>();
  let initialized = false;
  const inspector = new InspectorBase();
  const inspectorDispose = t.mock.method(inspector, 'dispose');
  const renderer = {
    inspector: null as InspectorBase | null,
    init: t.mock.fn(async () => {
      await gpu.promise;
      initialized = true;
    }),
    hasInitialized: () => initialized,
    dispose: t.mock.fn(async () => {
      renderer.inspector?.dispose();
    }),
  };
  const factory = t.mock.fn(() => inspector);
  const load = t.mock.fn(() => loading.promise);
  const runtime = new BrowserGraphicsRuntime(renderer as unknown as WebGPURenderer, {
    renderMode: 'continuous',
    loadInspector: load,
  });
  return { gpu, loading, renderer, runtime, factory, load, inspectorDispose };
}

void test('unused runtime disposal starts neither renderer nor inspector loading', async (t) => {
  const { runtime, renderer, load } = setupRuntime(t);
  const disposal = runtime.dispose();
  assert.equal(runtime.dispose(), disposal);
  await disposal;
  assert.equal(renderer.init.mock.callCount(), 0);
  assert.equal(renderer.dispose.mock.callCount(), 0);
  assert.equal(load.mock.callCount(), 0);
  await assert.rejects(runtime.init(new AbortController().signal), /disposed/);
});

for (const first of ['gpu', 'inspector']) {
  void test(`inspector attachment waits for both operations when ${first} completes first`, async (t) => {
    const { runtime, renderer, gpu, loading, factory, inspectorDispose } = setupRuntime(t);
    const signal = new AbortController().signal;
    const initialization = runtime.init(signal);
    assert.equal(runtime.init(signal), initialization);
    if (first === 'gpu') {
      gpu.resolve();
    } else {
      loading.resolve(factory);
    }
    await flush();
    assert.equal(factory.mock.callCount(), 0);
    if (first === 'gpu') {
      loading.resolve(factory);
    } else {
      gpu.resolve();
    }
    await initialization;
    assert.equal(factory.mock.callCount(), 1);
    assert.ok(renderer.inspector);
    assert.equal(runtime.renderMode, 'continuous');
    await runtime.dispose();
    assert.equal(inspectorDispose.mock.callCount(), 1);
    assert.equal(renderer.dispose.mock.callCount(), 1);
  });

  void test(`disposal prevents late inspector attachment while ${first} remains pending`, async (t) => {
    const { runtime, renderer, gpu, loading, factory } = setupRuntime(t);
    const controller = new AbortController();
    const initialization = runtime.init(controller.signal);
    if (first === 'gpu') {
      loading.resolve(factory);
    } else {
      gpu.resolve();
    }
    controller.abort();
    const disposal = runtime.dispose();
    await flush();
    assert.equal(renderer.dispose.mock.callCount(), 0);
    if (first === 'gpu') {
      gpu.resolve();
    } else {
      loading.resolve(factory);
    }
    await initialization;
    await disposal;
    assert.equal(factory.mock.callCount(), 0);
    assert.equal(renderer.dispose.mock.callCount(), 1);
  });
}

void test('GPU failure waits for inspector loading without constructing or disposing an uninitialized renderer', async (t) => {
  const { runtime, renderer, gpu, loading, factory } = setupRuntime(t);
  const failure = new Error('GPU init failed');
  const initialization = assert.rejects(
    runtime.init(new AbortController().signal),
    (error) => error === failure,
  );
  gpu.reject(failure);
  const disposal = runtime.dispose();
  await flush();
  assert.equal(renderer.dispose.mock.callCount(), 0);
  loading.resolve(factory);
  await initialization;
  await disposal;
  assert.equal(factory.mock.callCount(), 0);
  assert.equal(renderer.dispose.mock.callCount(), 0);
});

void test('inspector import failure waits for GPU initialization before releasing it', async (t) => {
  const { runtime, renderer, gpu, loading, factory } = setupRuntime(t);
  const failure = new Error('import failed');
  const initialization = assert.rejects(
    runtime.init(new AbortController().signal),
    (error) => error === failure,
  );
  loading.reject(failure);
  const disposal = runtime.dispose();
  await flush();
  assert.equal(renderer.dispose.mock.callCount(), 0);
  gpu.resolve();
  await initialization;
  await disposal;
  assert.equal(factory.mock.callCount(), 0);
  assert.equal(renderer.dispose.mock.callCount(), 1);
});

for (const stage of ['load', 'construct']) {
  void test(`synchronous inspector ${stage} failure preserves cleanup`, async (t) => {
    const { runtime, renderer, gpu, loading, factory, load } = setupRuntime(t);
    const failure = new Error(stage + ' failed');
    if (stage === 'load') {
      load.mock.mockImplementation(() => {
        throw failure;
      });
    } else {
      factory.mock.mockImplementation(() => {
        throw failure;
      });
      loading.resolve(factory);
    }
    gpu.resolve();
    await assert.rejects(runtime.init(new AbortController().signal), (error) => error === failure);
    await runtime.dispose();
    assert.equal(renderer.dispose.mock.callCount(), 1);
  });
}

void test('renderer error wins if both initialization operations fail', async (t) => {
  const { runtime, gpu, loading } = setupRuntime(t);
  const failure = new Error('GPU failed');
  const initialization = assert.rejects(
    runtime.init(new AbortController().signal),
    (error) => error === failure,
  );
  gpu.reject(failure);
  loading.reject(new Error('import failed'));
  await initialization;
  await runtime.dispose();
});
