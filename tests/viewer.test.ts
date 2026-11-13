import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  BufferAttribute,
  BufferGeometry,
  ColorManagement,
  LinearSRGBColorSpace,
  SRGBColorSpace,
  Vector2,
  type WebGPURenderer,
  type RenderTarget,
  type MRTNode,
  type PerspectiveCamera,
} from 'three/webgpu';
import { SplatViewer } from '../src/engine/core/SplatViewer.ts';
import { createSplatViewer } from '../src/engine/runtime.ts';
import { SplatFramePipeline } from '../src/engine/pipeline/SplatFramePipeline.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import { AnnotationSensor } from '../src/engine/annotations/AnnotationSensor.ts';
import { SeparableDilationOutline } from '../src/engine/outline/filters/SeparableDilationOutline.ts';
import { OutlineStyle } from '../src/engine/outline/OutlineStyle.ts';
import {
  EMPTY_ANNOTATION_SNAPSHOT,
  type AnnotationSnapshot,
  type AssemblyManifest,
} from '../src/engine/index.ts';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const manifest: AssemblyManifest<string> = {
  parts: [{ key: 'part', url: 'part', interactive: true }],
  rootTransform: { rotation: [0, 0, 0] },
};
function geometry() {
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0]), 3))
    .setAttribute(
      'covariance',
      new BufferAttribute(new Float32Array([0.09, 0, 0, 0.09, 0, 0.09]), 6),
    )
    .setAttribute('color', new BufferAttribute(new Uint8Array([255, 0, 0, 255]), 4, true));
}

// Effects only: no assembly, camera, loader or pipeline state is reimplemented here.
function setup(t: TestContext) {
  const size = new Vector2(300, 150);
  let loop: ((time: number) => void) | null = null;
  let target: RenderTarget | null = null,
    mrt: MRTNode | null = null,
    ratio = 1;
  const renderer = {
    hasFeature: t.mock.fn(() => true),
    setAnimationLoop: t.mock.fn(async (value: typeof loop) => {
      loop = value;
    }),
    setPixelRatio: t.mock.fn((value: number) => {
      ratio = value;
    }),
    setSize: t.mock.fn((w: number, h: number) => {
      size.set(Math.floor(w * ratio), Math.floor(h * ratio));
    }),
    getDrawingBufferSize: (out: Vector2) => out.copy(size),
    getRenderTarget: () => target,
    setRenderTarget: (value: typeof target) => {
      target = value;
    },
    getMRT: () => mrt,
    setMRT: (value: typeof mrt) => {
      mrt = value;
    },
    compileAsync: t.mock.fn(async (..._args: unknown[]) => {}),
  };
  const runtime = {
    renderer: renderer as unknown as WebGPURenderer,
    renderMode: 'on-demand' as 'on-demand' | 'continuous',
    now: () => 0,
    init: t.mock.fn(async (_signal: AbortSignal) => {}),
    dispose: t.mock.fn(async () => {
      loop = null;
    }),
  };
  const source = { load: t.mock.fn(async (_url: string, _signal: AbortSignal) => geometry()) };
  const createRuntime = t.mock.fn(() => runtime);
  const onError = t.mock.fn();
  const viewer = new SplatViewer<string>({
    createRuntime,
    geometrySource: source,
    onError,
    viewport: { width: 800, height: 600, pixelRatio: 1 },
  });
  const draw = t.mock.method(SplatFramePipeline.prototype, 'render', () => {});
  const dispose = t.mock.method(viewer, 'dispose');
  t.after(async () => {
    if (dispose.mock.callCount() === 0) {
      await viewer.dispose();
    }
  });
  return {
    viewer,
    renderer,
    runtime,
    source,
    outline: viewer.outlines.cross4,
    style: viewer.outlines.appearance,
    createRuntime,
    onError,
    draw,
    frame: (time = 0) => {
      assert.ok(loop, 'frame loop is initialized');
      loop(time);
    },
  };
}

void test('constructor and unused disposal create no runtime; subscriptions replay immutable state', async (t) => {
  const { viewer, createRuntime } = setup(t);
  const snapshots: AnnotationSnapshot<string>[] = [];
  viewer.onAnnotations((snapshot) => snapshots.push(snapshot));
  assert.deepEqual(snapshots, [EMPTY_ANNOTATION_SNAPSHOT]);
  assert.ok(Object.isFrozen(snapshots[0]));
  const disposal = viewer.dispose();
  assert.equal(viewer.dispose(), disposal);
  await disposal;
  assert.equal(createRuntime.mock.callCount(), 0);
  await assert.rejects(viewer.init(), { name: 'AbortError' });
  await assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  assert.throws(() => viewer.onAnnotations(() => {}), /disposed/);
});

void test('initialization is shared and idle frames submit no further draws', async (t) => {
  const { viewer, runtime, createRuntime, draw, frame } = setup(t);
  const first = viewer.init();
  assert.equal(viewer.init(), first);
  await first;
  frame();
  frame(16);
  frame(32);
  assert.equal(createRuntime.mock.callCount(), 1);
  assert.equal(runtime.init.mock.callCount(), 1);
  assert.equal(draw.mock.callCount(), 1);
});

void test('runtime creation failure is retained without a cleanup deadlock', async (t) => {
  const { viewer, createRuntime } = setup(t);
  const failure = new Error('runtime factory failed');
  createRuntime.mock.mockImplementation(() => {
    throw failure;
  });
  const first = viewer.init();
  await assert.rejects(first, (error) => error === failure);
  assert.equal(viewer.init(), first);
  await viewer.dispose();
  assert.equal(createRuntime.mock.callCount(), 1);
});

void test('initialization failure releases compiled data and never prepares an assembly', async (t) => {
  const { viewer, runtime, renderer } = setup(t);
  const released = t.mock.method(BufferGeometry.prototype, 'dispose');
  runtime.init.mock.mockImplementation(async () => {
    throw new Error('device failure');
  });
  await assert.rejects(viewer.loadAssembly(manifest), /device failure/);
  assert.equal(renderer.compileAsync.mock.callCount(), 0);
  assert.ok(released.mock.callCount() >= 2, 'source and compiled geometry were released');
  await viewer.dispose();
  assert.equal(runtime.dispose.mock.callCount(), 1);
});

void test('missing independent MRT support fails before drawing', async (t) => {
  const { viewer, renderer, runtime, draw } = setup(t);
  renderer.hasFeature.mock.mockImplementation(() => false);
  await assert.rejects(viewer.init(), /independent MRT blending/);
  assert.equal(draw.mock.callCount(), 0);
  assert.equal(renderer.setAnimationLoop.mock.callCount(), 0);
  assert.equal(runtime.dispose.mock.callCount(), 1);
});

void test('dispose aborts pending init and waits before releasing the runtime', async (t) => {
  const { viewer, runtime, renderer } = setup(t);
  const pending = deferred();
  runtime.init.mock.mockImplementation(() => pending.promise);
  const initialized = viewer.init();
  const disposal = viewer.dispose();
  assert.equal(runtime.init.mock.calls[0]!.arguments[0].aborted, true);
  assert.equal(runtime.dispose.mock.callCount(), 0);
  pending.resolve();
  await initialized;
  await disposal;
  assert.equal(runtime.dispose.mock.callCount(), 1);
  assert.equal(renderer.setAnimationLoop.mock.callCount(), 0);
});

void test('failed download and failed GPU preparation preserve the current real assembly', async (t) => {
  const { viewer, source, renderer, frame } = setup(t);
  const releases = t.mock.method(SplatAssembly.prototype, 'dispose');
  await viewer.loadAssembly(manifest);
  frame();
  const snapshots: AnnotationSnapshot<string>[] = [];
  viewer.onAnnotations((value) => snapshots.push(value));
  const original = snapshots.at(-1);
  source.load.mock.mockImplementationOnce(async () => {
    throw new Error('download failure');
  });
  await assert.rejects(viewer.loadAssembly(manifest), /download failure/);
  assert.equal(snapshots.at(-1), original);
  renderer.compileAsync.mock.mockImplementationOnce(async () => {
    throw new Error('shader failure');
  });
  await assert.rejects(viewer.loadAssembly(manifest), /shader failure/);
  assert.equal(snapshots.at(-1), original);
  assert.equal(releases.mock.callCount(), 1, 'only the candidate assembly was released');
  assert.equal(viewer.pick({ x: 0, y: 0 }), 'part');
});

void test('replacement retires old annotations before the next frame, including identical camera poses', async (t) => {
  const { viewer, frame } = setup(t);
  const snapshots: AnnotationSnapshot<string>[] = [];
  viewer.onAnnotations((value) => snapshots.push(value));
  await viewer.loadAssembly(manifest);
  frame();
  const sourceId = snapshots.at(-1)!.sourceId;
  const release = t.mock.method(SplatAssembly.prototype, 'dispose');
  await viewer.loadAssembly(manifest);
  assert.equal(release.mock.callCount(), 1);
  assert.equal(snapshots.at(-1), EMPTY_ANNOTATION_SNAPSHOT);
  frame(50);
  assert.notEqual(snapshots.at(-1)!.sourceId, sourceId);
  assert.ok(Object.isFrozen(snapshots.at(-1)!.parts));
});

void test('an old assembly release failure cannot release the newly committed source', async (t) => {
  const { viewer, frame, onError } = setup(t);
  await viewer.loadAssembly(manifest);
  frame();
  const error = new Error('old release failed');
  // eslint-disable-next-line typescript/unbound-method -- invoked with its explicit receiver below.
  const original = SplatAssembly.prototype.dispose;
  const release = t.mock.method(
    SplatAssembly.prototype,
    'dispose',
    function (this: SplatAssembly<string>) {
      original.call(this);
      throw error;
    },
  );
  await viewer.loadAssembly(manifest);
  release.mock.restore();
  frame(50);
  assert.equal(viewer.pick({ x: 0, y: 0 }), 'part');
  assert.equal(onError.mock.calls[0]!.arguments[0], error);
});

void test('a superseded decoder result cannot commit and is disposed exactly once', async (t) => {
  const { viewer, source, renderer } = setup(t);
  const late = deferred<BufferGeometry>();
  source.load.mock.mockImplementationOnce(() => late.promise);
  const first = assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  await viewer.loadAssembly(manifest);
  assert.equal(source.load.mock.calls[0]!.arguments[1].aborted, true);
  const geometrySource = geometry(),
    dispose = t.mock.method(geometrySource, 'dispose');
  late.resolve(geometrySource);
  await first;
  assert.equal(dispose.mock.callCount(), 1);
  assert.equal(renderer.compileAsync.mock.callCount(), 1);
});

void test('preparation is serialized and a cancelled compilation cannot commit', async (t) => {
  const { viewer, renderer } = setup(t);
  const pending = deferred();
  renderer.compileAsync.mock.mockImplementationOnce(() => pending.promise);
  const first = assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  await flush();
  const second = viewer.loadAssembly(manifest);
  await flush();
  assert.equal(renderer.compileAsync.mock.callCount(), 1);
  pending.resolve();
  await first;
  await second;
  assert.equal(renderer.compileAsync.mock.callCount(), 2);
  assert.equal(viewer.pick({ x: 0, y: 0 }), 'part');
});

void test('active preparation defers draws and restores the borrowed renderer state after failure', async (t) => {
  const { viewer, renderer, frame, draw } = setup(t);
  await viewer.init();
  frame();
  const pending = deferred();
  renderer.compileAsync.mock.mockImplementationOnce(() => pending.promise);
  const originalTarget = renderer.getRenderTarget(),
    originalMRT = renderer.getMRT();
  const loading = assert.rejects(viewer.loadAssembly(manifest), /compile failure/);
  await flush();
  assert.notEqual(renderer.getRenderTarget(), originalTarget);
  viewer.setHighlightedParts({ hovered: 'part', selected: null });
  frame(16);
  assert.equal(draw.mock.callCount(), 1);
  pending.reject(new Error('compile failure'));
  await loading;
  assert.equal(renderer.getRenderTarget(), originalTarget);
  assert.equal(renderer.getMRT(), originalMRT);
  frame(32);
  assert.equal(draw.mock.callCount(), 2);
});

void test('dispose waits for late decoding and active shader compilation', async (t) => {
  const { viewer, source, runtime } = setup(t);
  const pending = deferred<BufferGeometry>();
  source.load.mock.mockImplementationOnce(() => pending.promise);
  const loading = assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  const disposal = viewer.dispose();
  await flush();
  assert.equal(runtime.dispose.mock.callCount(), 0);
  const value = geometry(),
    released = t.mock.method(value, 'dispose');
  pending.resolve(value);
  await loading;
  await disposal;
  assert.equal(released.mock.callCount(), 1);
  assert.equal(runtime.dispose.mock.callCount(), 1);
});

void test('dispose keeps the runtime alive until active compilation settles', async (t) => {
  const { viewer, renderer, runtime } = setup(t);
  const pending = deferred();
  renderer.compileAsync.mock.mockImplementationOnce(() => pending.promise);
  const loading = assert.rejects(viewer.loadAssembly(manifest), { name: 'AbortError' });
  await flush();
  const disposal = viewer.dispose();
  assert.equal(runtime.dispose.mock.callCount(), 0);
  pending.resolve();
  await loading;
  await disposal;
  assert.equal(runtime.dispose.mock.callCount(), 1);
});

void test('highlight snapshots survive loading and uniform edits coalesce without camera work', async (t) => {
  const { viewer, outline, style, frame, draw } = setup(t);
  const highlight = t.mock.method(SplatAssembly.prototype, 'setHighlightedParts');
  viewer.setHighlightedParts({ hovered: 'part', selected: 'part' });
  await viewer.loadAssembly(manifest);
  frame();
  assert.deepEqual(highlight.mock.calls[0]!.arguments[0], { hovered: 'part', selected: 'part' });
  let frames = 0;
  viewer.onFrame(() => {
    frames++;
  });
  outline.configure({ threshold: 0.7 });
  style.setHiddenOpacity(0.5);
  frame(16);
  frame(32);
  assert.equal(draw.mock.callCount(), 2);
  assert.equal(frames, 0);
});

void test('hidden viewports suspend draws and observations; restoration refreshes the real source', async (t) => {
  const { viewer, frame, draw } = setup(t);
  const observed = t.mock.method(AnnotationSensor.prototype, 'project');
  const snapshots: AnnotationSnapshot<string>[] = [];
  viewer.onAnnotations((value) => snapshots.push(value));
  await viewer.loadAssembly(manifest);
  frame();
  const before = observed.mock.callCount();
  viewer.resize({ width: 0, height: 0, pixelRatio: 1 });
  frame(50);
  assert.equal(snapshots.at(-1), EMPTY_ANNOTATION_SNAPSHOT);
  assert.equal(observed.mock.callCount(), before);
  assert.equal(draw.mock.callCount(), 1);
  await viewer.loadAssembly(manifest);
  frame(100);
  assert.equal(snapshots.at(-1), EMPTY_ANNOTATION_SNAPSHOT);
  viewer.resize({ width: 800, height: 600, pixelRatio: 1 });
  frame(150);
  assert.ok(snapshots.at(-1)!.sourceId);
  assert.ok(observed.mock.callCount() > before);
});

void test('continuous diagnostics draw without repeating camera or unchanged observations', async (t) => {
  const { viewer, runtime, frame, draw } = setup(t);
  runtime.renderMode = 'continuous';
  const observed = t.mock.method(AnnotationSensor.prototype, 'project');
  await viewer.loadAssembly(manifest);
  frame();
  const before = observed.mock.callCount();
  let frames = 0;
  viewer.onFrame(() => {
    frames++;
  });
  frame(100);
  frame(200);
  assert.equal(draw.mock.callCount(), 3);
  assert.equal(observed.mock.callCount(), before);
  assert.equal(frames, 0);
  viewer.resize({ width: 0, height: 0, pixelRatio: 1 });
  frame(300);
  assert.equal(draw.mock.callCount(), 3);
});

void test('annotation deadlines sample without drawing or advancing navigation', async (t) => {
  const { viewer, frame, draw } = setup(t);
  const project = t.mock.method(AnnotationSensor.prototype, 'project');
  await viewer.loadAssembly(manifest);
  const snapshot = EMPTY_ANNOTATION_SNAPSHOT;
  project.mock.mockImplementationOnce(() => ({ snapshot, nextUpdateAt: 50 }));
  frame(0);
  const calls = project.mock.callCount();
  let frames = 0;
  viewer.onFrame(() => {
    frames++;
  });
  frame(49);
  assert.equal(project.mock.callCount(), calls);
  frame(50);
  assert.equal(project.mock.callCount(), calls + 1);
  assert.equal(draw.mock.callCount(), 1);
  assert.equal(frames, 0);
});

void test('requests from frame subscribers survive the current draw', async (t) => {
  const { viewer, frame, draw } = setup(t);
  await viewer.loadAssembly(manifest);
  let frames = 0;
  viewer.onFrame(() => {
    if (++frames === 1) {
      viewer.requestFrame();
    }
  });
  frame();
  frame(16);
  frame(32);
  assert.equal(frames, 2);
  assert.equal(draw.mock.callCount(), 2);
});

void test('real camera commit precedes input, draw and annotation observation in the same frame', async (t) => {
  const { viewer, renderer, frame, draw } = setup(t);
  await viewer.loadAssembly(manifest);
  frame();
  const camera = renderer.compileAsync.mock.calls[0]!.arguments[1] as PerspectiveCamera;
  const before = camera.position.clone(),
    phases: string[] = [],
    poses: number[][] = [];
  viewer.onFrame(() => {
    phases.push('input');
    poses.push(camera.position.toArray());
  });
  draw.mock.mockImplementation(() => {
    phases.push('draw');
    poses.push(camera.position.toArray());
  });
  // eslint-disable-next-line typescript/unbound-method -- invoked with the real sensor receiver below.
  const project = AnnotationSensor.prototype.project;
  t.mock.method(
    AnnotationSensor.prototype,
    'project',
    function (this: AnnotationSensor<string>, time: number) {
      phases.push('observe');
      poses.push(camera.position.toArray());
      return project.call(this, time);
    },
  );
  viewer.navigate({ type: 'orbit', x: 0.1, y: 0.05 });
  frame(100);
  assert.deepEqual(phases, ['input', 'draw', 'observe']);
  assert.ok(camera.position.distanceTo(before) > 0.01);
  assert.deepEqual(poses[0], poses[1]);
  assert.deepEqual(poses[1], poses[2]);
});

void test('disposal from a frame subscriber prevents the pending draw', async (t) => {
  const { viewer, frame, draw } = setup(t);
  await viewer.init();
  let disposal!: Promise<void>;
  viewer.onFrame(() => {
    disposal = viewer.dispose();
  });
  frame();
  await disposal;
  assert.equal(draw.mock.callCount(), 0);
});

void test('renderer sizing commits initial DPR and hidden dimensions before graph construction', async (t) => {
  const { viewer, renderer } = setup(t);
  viewer.resize({ width: 639, height: 359, pixelRatio: 1.5 });
  await viewer.init();
  assert.deepEqual(renderer.getDrawingBufferSize(new Vector2()).toArray(), [958, 538]);
  assert.equal(renderer.setSize.mock.callCount(), 1);
  viewer.resize({ width: 0, height: 0, pixelRatio: 1 });
  assert.deepEqual(renderer.getDrawingBufferSize(new Vector2()).toArray(), [1, 1]);
});

void test('outline changes during preparation preserve pending work and renderer state', async (t) => {
  const { viewer, renderer, outline, frame, draw } = setup(t);
  await viewer.loadAssembly(manifest);
  frame();
  const pending = deferred();
  renderer.compileAsync.mock.mockImplementationOnce(() => pending.promise);
  const loading = viewer.loadAssembly(manifest);
  await flush();
  const target = renderer.getRenderTarget(),
    mrt = renderer.getMRT();
  outline.configure({ threshold: 0.8 });
  viewer.requestFrame();
  frame(16);
  assert.equal(renderer.getRenderTarget(), target);
  assert.equal(renderer.getMRT(), mrt);
  assert.equal(draw.mock.callCount(), 1);
  pending.resolve();
  await loading;
  frame(32);
  assert.equal(draw.mock.callCount(), 2);
});

void test('outline replacement detaches old changes and retains the installed graph after candidate failure', async (t) => {
  const { viewer, outline, frame, draw } = setup(t);
  await viewer.init();
  frame();
  let selections = 0;
  viewer.outlines.onSelectionChange(() => selections++);
  const build = t.mock.method(SeparableDilationOutline.prototype, 'build', () => {
    throw new Error('candidate failed');
  });
  assert.throws(() => viewer.outlines.select('dilation'), /candidate failed/);
  assert.equal(viewer.outlines.selected, 'cross4');
  assert.equal(selections, 0);
  outline.configure({ threshold: 0.7 });
  frame(16);
  assert.equal(draw.mock.callCount(), 2);
  build.mock.restore();
  viewer.outlines.select('dilation');
  assert.equal(viewer.outlines.selected, 'dilation');
  assert.equal(selections, 1);
  frame(32);
  outline.configure({ threshold: 0.8 });
  frame(48);
  assert.equal(draw.mock.callCount(), 3);
  await viewer.dispose();
  assert.throws(() => viewer.outlines.select('cross4'), /disposed/);
  assert.equal(viewer.outlines.selected, 'dilation');
  assert.equal(selections, 1);
});

void test('pipeline cleanup executes before its injected failure and runtime cleanup still completes', async (t) => {
  const { viewer, runtime } = setup(t);
  await viewer.init();
  // eslint-disable-next-line typescript/unbound-method -- invoked with its explicit receiver below.
  const original = SplatFramePipeline.prototype.dispose;
  const failure = new Error('pipeline release failed');
  let originalCompleted = false;
  t.mock.method(SplatFramePipeline.prototype, 'dispose', async function (this: SplatFramePipeline) {
    await original.call(this);
    originalCompleted = true;
    throw failure;
  });
  await assert.rejects(
    viewer.dispose(),
    (error) => error instanceof AggregateError && error.errors.includes(failure),
  );
  assert.equal(originalCompleted, true);
  assert.equal(runtime.dispose.mock.callCount(), 1);
});

void test('focus uses the current real assembly, ignores unavailable commands and never changes selection', async (t) => {
  const { viewer, frame } = setup(t);
  const focus = t.mock.method(SplatAssembly.prototype, 'getPartFocusTarget');
  const highlights = t.mock.method(SplatAssembly.prototype, 'setHighlightedParts');
  viewer.focusPart('part');
  assert.equal(focus.mock.callCount(), 0, 'preload focus is not queued');
  await viewer.loadAssembly({
    parts: [
      { key: 'part', url: 'part', interactive: true, viewPreset: { direction: [1, 0, 0] } },
      { key: 'body', url: 'body', interactive: false },
    ],
    rootTransform: { rotation: [0, 0, 0] },
  });
  viewer.setHighlightedParts({ hovered: null, selected: 'part' });
  frame();
  const updates = highlights.mock.callCount();
  viewer.focusPart('body');
  viewer.focusPart('missing');
  viewer.focusPart('part');
  frame(0);
  frame(400);
  frame(1200);
  assert.deepEqual(
    focus.mock.calls.map((call) => call.arguments[0]),
    ['body', 'missing', 'part'],
  );
  assert.equal(highlights.mock.callCount(), updates);
  assert.equal(viewer.isInteractive, true);
  await viewer.dispose();
  viewer.focusPart('part');
  assert.equal(focus.mock.callCount(), 3);
});

void test('public composition sets color policy before pre-init outline configuration', async (t) => {
  const previous = ColorManagement.workingColorSpace;
  t.after(() => {
    ColorManagement.workingColorSpace = previous;
  });
  ColorManagement.workingColorSpace = LinearSRGBColorSpace;
  // eslint-disable-next-line typescript/unbound-method -- called with the actual style below.
  const setColor = OutlineStyle.prototype.setColor;
  const configureColor = t.mock.method(
    OutlineStyle.prototype,
    'setColor',
    function (this: OutlineStyle, color: string) {
      assert.equal(ColorManagement.workingColorSpace, SRGBColorSpace);
      setColor.call(this, color);
    },
  );
  const viewer = createSplatViewer({
    createRuntime() {
      throw new Error('Unexpected runtime');
    },
    geometrySource: {
      async load() {
        throw new Error('Unexpected I/O');
      },
    },
    viewport: { width: 800, height: 600, pixelRatio: 1 },
  });
  assert.equal(ColorManagement.workingColorSpace, SRGBColorSpace);
  assert.equal(configureColor.mock.callCount(), 1, 'the policy must precede style construction');
  assert.ok(Object.isFrozen(viewer));
  assert.equal('replaceOutlineGraph' in viewer, false);
  assert.equal('compose' in viewer.outlines.appearance, false);
  assert.equal(viewer.outlines.appearance.color, '#00ffff');
  viewer.outlines.appearance.setColor('#123456');
  viewer.outlines.select('pyramid-dog');
  assert.equal(viewer.outlines.appearance.color, '#123456');
  assert.equal(viewer.outlines.selected, 'pyramid-dog');
  await viewer.dispose();
});
