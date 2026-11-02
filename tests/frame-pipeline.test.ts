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
import { Cross4Outline } from '../src/engine/passes/outline/Cross4Outline.ts';
import { OutlineStyle } from '../src/engine/passes/outline/OutlineStyle.ts';

/** Only GPU compilation is replaced. Layout ownership and preparation are production code. */
function rendererFixture() {
  const originalTarget = new RenderTarget(7, 5);
  const originalMRT = new MRTNode({});
  let target: RenderTarget | null = originalTarget;
  let mrt: MRTNode | null = originalMRT;
  const compilations: { target: RenderTarget; names: string[]; mrt: MRTNode | null }[] = [];
  const renderer = {
    getDrawingBufferSize: (size: { set(x: number, y: number): unknown }) => size.set(65, 33),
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
  return { renderer, originalTarget, originalMRT, compilations };
}

test('preparation compiles one fixed MRT layout and every render reuses one root', async (t) => {
  const fixture = rendererFixture();
  const pipeline = new SplatFramePipeline({
    renderer: fixture.renderer as unknown as WebGPURenderer,
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    outline: new Cross4Outline(),
    outlineStyle: new OutlineStyle(),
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
    outlineStyle: new OutlineStyle(),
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
