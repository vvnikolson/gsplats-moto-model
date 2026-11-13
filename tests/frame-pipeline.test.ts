import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MRTNode,
  Object3D,
  PerspectiveCamera,
  RenderPipeline,
  RenderTarget,
  Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { SplatFramePipeline } from '../src/engine/pipeline/SplatFramePipeline.ts';
import { Cross4Outline } from '../src/engine/outline/filters/Cross4Outline.ts';
import { PyramidDoGOutline } from '../src/engine/outline/filters/PyramidDoGOutline.ts';
import { OutlineStyle } from '../src/engine/outline/OutlineStyle.ts';

/** Only GPU compilation is replaced. Layout ownership and preparation are production code. */
function rendererFixture() {
  const size = { width: 65, height: 33 };
  const originalTarget = new RenderTarget(7, 5);
  const originalMRT = new MRTNode({});
  let target: RenderTarget | null = originalTarget;
  let mrt: MRTNode | null = originalMRT;
  const compilations: { target: RenderTarget; names: string[]; mrt: MRTNode | null }[] = [];
  const renderer = {
    getDrawingBufferSize: (targetSize: { set(x: number, y: number): unknown }) =>
      targetSize.set(size.width, size.height),
    getRenderTarget: () => target,
    setRenderTarget: (value: RenderTarget | null) => {
      target = value;
    },
    getMRT: () => mrt,
    setMRT: (value: MRTNode | null) => {
      mrt = value;
    },
    async compileAsync(this: void) {
      compilations.push({ target: target!, names: target!.textures.map((t) => t.name), mrt });
    },
  };
  return { renderer, originalTarget, originalMRT, compilations, size };
}

void test('preparation compiles one fixed MRT layout and every render reuses one root', async (t) => {
  const fixture = rendererFixture();
  const pipeline = new SplatFramePipeline({
    renderer: fixture.renderer as unknown as WebGPURenderer,
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    outline: new Cross4Outline(),
    outlineComposition: new OutlineStyle(),
    invalidate() {},
  });
  t.after(async () => {
    await pipeline.dispose();
    fixture.originalTarget.dispose();
  });
  await pipeline.prepare(new Object3D(), new AbortController().signal);
  assert.deepEqual(
    fixture.compilations.map((c) => c.names),
    [['output', 'visibleMask', 'fullMask']],
  );
  assert.equal(fixture.renderer.getRenderTarget(), fixture.originalTarget);
  assert.equal(fixture.renderer.getMRT(), fixture.originalMRT);
  const owned = fixture.compilations[0]!.target;
  const attachments = owned.textures;
  const roots: unknown[] = [];
  t.mock.method(RenderPipeline.prototype, 'render', function (this: RenderPipeline) {
    assert.equal(owned.textures, attachments);
    assert.deepEqual(
      attachments.map((texture) => texture.name),
      ['output', 'visibleMask', 'fullMask'],
    );
    roots.push(this.outputNode);
  });
  pipeline.render();
  pipeline.render();
  assert.equal(roots.length, 2);
  assert.equal(roots[0], roots[1]);
});

void test('a compile failure restores renderer state and releases preparation for a retry', async (t) => {
  const fixture = rendererFixture();
  const pipeline = new SplatFramePipeline({
    renderer: fixture.renderer as unknown as WebGPURenderer,
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    outline: new Cross4Outline(),
    outlineComposition: new OutlineStyle(),
    invalidate() {},
  });
  t.after(async () => {
    await pipeline.dispose();
    fixture.originalTarget.dispose();
  });
  const failure = t.mock.method(fixture.renderer, 'compileAsync', async () => {
    throw new Error('compile failure');
  });
  await assert.rejects(
    pipeline.prepare(new Object3D(), new AbortController().signal),
    /compile failure/,
  );
  assert.equal(pipeline.canRender, true);
  assert.equal(fixture.renderer.getRenderTarget(), fixture.originalTarget);
  assert.equal(fixture.renderer.getMRT(), fixture.originalMRT);
  failure.mock.restore();
  await pipeline.prepare(new Object3D(), new AbortController().signal);
  assert.equal(fixture.compilations.length, 1);
});

void test('uniform edits and target resizes reuse the composite root; switching builds one new root', async (t) => {
  const fixture = rendererFixture();
  const style = new OutlineStyle();
  const first = new Cross4Outline();
  const second = new PyramidDoGOutline();
  const buildFirst = t.mock.method(first, 'build');
  const buildSecond = t.mock.method(second, 'build');
  const compose = t.mock.method(style, 'compose');
  const colorNode = style.colorNode;
  const opacityNode = style.hiddenOpacityNode;
  let invalidations = 0;
  const pipeline = new SplatFramePipeline({
    renderer: fixture.renderer as unknown as WebGPURenderer,
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    outline: first,
    outlineComposition: style,
    invalidate: () => invalidations++,
  });
  t.after(async () => {
    await pipeline.dispose();
    fixture.originalTarget.dispose();
  });
  const roots: unknown[] = [];
  t.mock.method(RenderPipeline.prototype, 'render', function (this: RenderPipeline) {
    roots.push(this.outputNode);
    this.needsUpdate = false;
  });
  pipeline.render();
  first.configure({ threshold: 0.553 });
  style.setColor('#ff8800');
  style.setHiddenOpacity(0.42);
  assert.equal(invalidations, 3);
  fixture.size.width = 17;
  pipeline.resize();
  pipeline.render();
  assert.equal(roots[0], roots[1]);
  assert.equal(buildFirst.mock.callCount(), 1);
  assert.equal(compose.mock.callCount(), 1);
  assert.equal(style.colorNode, colorNode);
  assert.equal(style.hiddenOpacityNode, opacityNode);
  pipeline.setOutline(second);
  pipeline.render();
  assert.notEqual(roots[2], roots[1]);
  assert.equal(buildSecond.mock.callCount(), 1);
  assert.equal(compose.mock.callCount(), 2);
  second.configure({ ...second.parameters, coreGain: 3.333 });
  fixture.size.height = 9;
  pipeline.resize();
  pipeline.render();
  assert.equal(roots[3], roots[2]);
  assert.equal(compose.mock.callCount(), 2);
  const count = invalidations;
  first.configure({ threshold: 0.6 });
  assert.equal(invalidations, count, 'inactive filters must not request a draw');
  await pipeline.dispose();
  style.setColor('#00ff00');
  second.configure({ ...second.parameters, coreGain: 2 });
  assert.equal(invalidations, count, 'disposed pipelines must detach both subscriptions');
});

for (const stage of ['build', 'resize', 'subscribe']) {
  void test(`failed outline ${stage} preserves the active graph and releases the candidate`, async (t) => {
    const fixture = rendererFixture();
    const active = new Cross4Outline(),
      candidate = new PyramidDoGOutline();
    let invalidations = 0,
      releases = 0;
    const pipeline = new SplatFramePipeline({
      renderer: fixture.renderer as unknown as WebGPURenderer,
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      outline: active,
      outlineComposition: new OutlineStyle(),
      invalidate: () => {
        invalidations++;
      },
    });
    t.after(async () => {
      await pipeline.dispose();
      fixture.originalTarget.dispose();
    });
    const failure = new Error(stage + ' failed');
    const build = candidate.build.bind(candidate);
    t.mock.method(candidate, 'build', (source: Parameters<typeof build>[0]) => {
      if (stage === 'build') {
        throw failure;
      }
      const graph = build(source),
        dispose = graph.dispose.bind(graph);
      t.mock.method(graph, 'dispose', () => {
        releases++;
        dispose();
      });
      if (stage === 'resize') {
        t.mock.method(graph, 'resize', () => {
          throw failure;
        });
      }
      return graph;
    });
    if (stage === 'subscribe') {
      t.mock.method(candidate, 'onChange', () => {
        throw failure;
      });
    }
    assert.throws(
      () => pipeline.setOutline(candidate),
      (error) => error === failure,
    );
    assert.equal(releases, stage === 'build' ? 0 : 1);
    active.configure({ threshold: 0.7 });
    assert.equal(invalidations, 1, 'the previous subscription remains active');
    assert.equal(fixture.renderer.getRenderTarget(), fixture.originalTarget);
    assert.equal(fixture.renderer.getMRT(), fixture.originalMRT);
  });
}

void test('resizing and replacing a graph during preparation use the last committed scene size', async (t) => {
  const fixture = rendererFixture();
  const first = new PyramidDoGOutline(),
    second = new PyramidDoGOutline();
  const firstBuild = t.mock.method(first, 'build');
  const buildSecond = second.build.bind(second);
  const nextSizes: [number, number][] = [];
  t.mock.method(second, 'build', (source: Parameters<typeof buildSecond>[0]) => {
    const next = buildSecond(source),
      resize = next.resize.bind(next);
    t.mock.method(next, 'resize', (width: number, height: number) => {
      nextSizes.push([width, height]);
      resize(width, height);
    });
    return next;
  });
  const pipeline = new SplatFramePipeline({
    renderer: fixture.renderer as unknown as WebGPURenderer,
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    outline: first,
    outlineComposition: new OutlineStyle(),
    invalidate() {},
  });
  t.after(async () => {
    await pipeline.dispose();
    fixture.originalTarget.dispose();
  });
  const graph = firstBuild.mock.calls[0]!.result!;
  const resized = t.mock.method(graph, 'resize');
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  t.mock.method(fixture.renderer, 'compileAsync', () => pending);
  const preparation = pipeline.prepare(new Object3D(), new AbortController().signal);
  await Promise.resolve();
  fixture.size.width = 17;
  fixture.size.height = 9;
  pipeline.resize();
  assert.equal(resized.mock.callCount(), 0);
  pipeline.setOutline(second);
  assert.deepEqual(nextSizes, [[65, 33]], 'candidate starts at the last committed scene size');
  finish();
  await preparation;
  assert.deepEqual(nextSizes, [
    [65, 33],
    [17, 9],
  ]);
  assert.equal(fixture.renderer.getRenderTarget(), fixture.originalTarget);
  assert.equal(fixture.renderer.getMRT(), fixture.originalMRT);
});
