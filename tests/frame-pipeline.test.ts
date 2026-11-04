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

test('preparation compiles one fixed MRT layout and every render reuses one root', async (t) => {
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

test('a compile failure restores renderer state and releases preparation for a retry', async (t) => {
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

test('uniform edits and target resizes reuse the composite root; switching builds one new root', async (t) => {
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
