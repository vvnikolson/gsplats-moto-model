import {
  BufferAttribute,
  BufferGeometry,
  NoColorSpace,
  PerspectiveCamera,
  RenderTarget,
  Scene,
  StorageBufferAttribute,
  WebGPURenderer,
} from 'three/webgpu';
import { Fn, instanceIndex, storage, vec4 } from 'three/tsl';
import { AssemblyLoader } from '../src/engine/splats/AssemblyLoader.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import { runMrtMaskChecks } from './mrt-mask.mjs';
import { runOutlineFilterChecks } from './outline-filters.mjs';
import { runOutlineGraphChecks } from './outline-graph.mjs';
import { runInspectorChecks } from './inspector-foundation.mjs';
import { runPyramidOutlineChecks } from './pyramid-outline.mjs';
import { runOpacityUnionChecks, runXrayOutlineChecks } from './xray-outline.mjs';

/** Two overlapping, differently colored splats make sorting observable in a pixel. */
function splat(z, color, opacity) {
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array([0, 0, z]), 3))
    .setAttribute(
      'covariance',
      new BufferAttribute(new Float32Array([0.09, 0, 0, 0.09, 0, 0.09]), 6),
    )
    .setAttribute(
      'color',
      new BufferAttribute(new Uint8ClampedArray([...color, opacity]), 4, true),
    );
}

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/** Runs real WebGPU checks without reading GaussianSplat's private buffers or shader names. */
export async function runGaussianFoundationChecks() {
  const compiled = await new AssemblyLoader({
    load: async (url) => {
      const id = Number(url);
      return id === 255 ? splat(0.4, [0, 255, 0], 230) : splat(0, [255, 0, 0], id === 1 ? 230 : 0);
    },
  }).load(
    {
      parts: [
        { key: 'body', url: '0', interactive: false },
        ...Array.from({ length: 255 }, (_, index) => ({
          key: `part-${index + 1}`,
          url: String(index + 1),
          interactive: true,
        })),
      ],
      rootTransform: { rotation: [0, 0, 0] },
    },
    new AbortController().signal,
  );
  const camera = new PerspectiveCamera(50, 1, 0.01, 10);
  const assembly = new SplatAssembly(compiled, camera, console.error, () => performance.now());
  const renderer = new WebGPURenderer({ antialias: false });
  const target = new RenderTarget(64, 64);
  target.texture.name = 'output';
  target.texture.colorSpace = NoColorSpace;
  try {
    await renderer.init();
    renderer.setSize(64, 64);
    renderer.setClearColor(0, 0);
    const scene = new Scene();
    scene.add(assembly.object);
    camera.position.set(0, 0, 3);
    camera.lookAt(0, 0, 0.2);
    camera.updateMatrixWorld();
    renderer.setRenderTarget(target);
    await renderer.compileAsync(scene, camera);
    renderer.render(scene, camera);
    const front = Array.from(await renderer.readRenderTargetPixelsAsync(target, 32, 32, 1, 1));
    check(front[1] > front[0], 'The nearer green splat should dominate from the front.');

    // A public NodeMaterial assignment is not a supported GaussianSplat vertex extension.
    const replacement = vec4(2, 2, 2, 1);
    assembly.object.material.vertexNode = replacement;
    renderer.render(scene, camera);
    const vertexOverrideRetained = assembly.object.material.vertexNode === replacement;
    check(!vertexOverrideRetained, 'Review the engine adapter: vertex-node ownership changed.');

    camera.position.set(0, 0, -3);
    camera.lookAt(0, 0, 0.2);
    camera.updateMatrixWorld();
    renderer.render(scene, camera);
    const back = Array.from(await renderer.readRenderTargetPixelsAsync(target, 32, 32, 1, 1));
    check(back[0] > back[1], 'Native sorting must make the red splat dominate from the back.');

    // This supplied permutation tests the texture contract, not access to the engine sorter.
    const indices = Uint32Array.from({ length: 512 }, (_, index) =>
      index < 256 ? index : 511 - index,
    );
    const order = storage(
      new StorageBufferAttribute(indices, 1),
      'uint',
      indices.length,
    ).toReadOnly();
    const values = new StorageBufferAttribute(new Uint32Array(indices.length), 1);
    const result = storage(values, 'uint', indices.length);
    const lookup = Fn(() => {
      const originalIndex = order.element(instanceIndex);
      result.element(instanceIndex).assign(assembly.partIdNode(originalIndex));
    })().compute(indices.length);
    await renderer.computeAsync(lookup);
    const ids = Array.from(new Uint32Array(await renderer.getArrayBufferAsync(values)));
    check(
      ids.every((id, index) => id === indices[index]),
      'All byte IDs must survive GPU decoding and reordering.',
    );
    renderer.setRenderTarget(null);
    return {
      front,
      back,
      byteIdsChecked: 256,
      reorderedLookupsChecked: ids.length,
      vertexOverrideRetained,
      mrt: await runMrtMaskChecks(renderer),
      outlines: await runOutlineFilterChecks(renderer),
      outlineGraph: await runOutlineGraphChecks(renderer),
      pyramid: await runPyramidOutlineChecks(renderer),
      xray: await runXrayOutlineChecks(renderer),
      opacityUnion: await runOpacityUnionChecks(renderer),
      inspector: await runInspectorChecks(),
    };
  } finally {
    renderer.setRenderTarget(null);
    target.dispose();
    assembly.dispose();
    await renderer.dispose();
  }
}
