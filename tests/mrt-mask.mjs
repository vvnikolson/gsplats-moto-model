import {
  BufferAttribute,
  BufferGeometry,
  DataUtils,
  HalfFloatType,
  LinearSRGBColorSpace,
  NoColorSpace,
  NoToneMapping,
  PerspectiveCamera,
  RenderTarget,
  Scene,
} from 'three/webgpu';
import { PyramidDoGOutline } from '../src/engine/outline/filters/PyramidDoGOutline.ts';
import { OutlineStyle } from '../src/engine/outline/OutlineStyle.ts';
import { SplatFramePipeline } from '../src/engine/pipeline/SplatFramePipeline.ts';
import { AssemblyLoader } from '../src/engine/splats/AssemblyLoader.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';

const size = 64;

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function source(key) {
  const [z, rgb] = {
    body: [0.4, [0, 0, 255]],
    far: [0, [255, 0, 0]],
    near: [0.8, [0, 255, 0]],
  }[key];
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array([0, 0, z]), 3))
    .setAttribute(
      'covariance',
      new BufferAttribute(new Float32Array([0.09, 0, 0, 0.09, 0, 0.09]), 6),
    )
    .setAttribute('color', new BufferAttribute(new Uint8ClampedArray([...rgb, 230]), 4, true));
}

export async function runMrtMaskChecks(renderer) {
  const targetCount = renderer.info.memory.renderTargets;
  const { device } = renderer.backend;
  const signal = new AbortController().signal;
  const compiled = await new AssemblyLoader({ load: async (key) => source(key) }).load(
    {
      parts: [
        { key: 'body', url: 'body', interactive: false },
        { key: 'near', url: 'near', interactive: true },
        { key: 'far', url: 'far', interactive: true },
      ],
      rootTransform: { rotation: [0, 0, 0] },
    },
    signal,
  );
  const camera = new PerspectiveCamera(50, 1, 0.01, 10);
  camera.position.set(0, 0, 3);
  camera.lookAt(0, 0, 0.4);
  camera.updateMatrixWorld();
  const assembly = new SplatAssembly(compiled, camera, console.error, () => performance.now());
  const scene = new Scene();
  scene.add(assembly.object);
  const composite = new RenderTarget(size, size, { type: HalfFloatType, depthBuffer: false });
  composite.texture.colorSpace = NoColorSpace;
  const { outputColorSpace, toneMapping } = renderer;
  let pipeline;
  let mrt;
  scene.onBeforeRender = () => {
    mrt = renderer.getRenderTarget();
  };
  const draw = async (hovered, selected) => {
    assembly.setHighlightedParts({ hovered, selected });
    // PassNode updates once per animation frame.
    await new Promise(requestAnimationFrame);
    mrt = null;
    renderer.setRenderTarget(composite);
    pipeline.render();
    check(mrt, 'The frame must draw the assembly into its MRT.');
  };
  const read = async (target, attachment = 0) =>
    Float32Array.from(
      await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size, attachment),
      (value) => DataUtils.fromHalfFloat(value),
    );
  const checkEmptyMasks = async (message) => {
    for (const attachment of [1, 2]) {
      check(
        (await read(mrt, attachment)).every((value) => value === 0),
        message,
      );
    }
  };

  device.pushErrorScope('validation');
  try {
    renderer.outputColorSpace = LinearSRGBColorSpace;
    renderer.toneMapping = NoToneMapping;
    pipeline = new SplatFramePipeline({
      renderer,
      scene,
      camera,
      outline: new PyramidDoGOutline(),
      outlineComposition: new OutlineStyle(),
      invalidate() {},
    });
    await pipeline.prepare(assembly.object, signal);

    await draw('body', 'body');
    await checkEmptyMasks('ID zero must never highlight the body.');

    await draw('near', 'far');
    const center = (size / 2) * (size + 1) * 2;
    const visible = await read(mrt, 1);
    const full = await read(mrt, 2);
    check(visible[center] > 0.5, 'The hovered near splat must contribute to the visible mask.');
    check(
      visible[center + 1] < 0.05 && full[center + 1] > 0.5,
      'The occluded selection must retain its full mask.',
    );
    const color = await read(mrt);
    const outlined = await read(composite);
    check(
      color.some(
        (_, i) =>
          i % 4 === 0 &&
          outlined[i + 1] > color[i + 1] + 0.02 &&
          outlined[i + 2] > color[i + 2] + 0.02,
      ),
      'Pyramid DoG must add cyan contour pixels to the composite.',
    );
    for (const corner of [0, size - 1, size * (size - 1), size * size - 1]) {
      const offset = corner * 4;
      check(
        outlined
          .subarray(offset, offset + 4)
          .every((value, i) => Math.abs(value - color[offset + i]) <= 0.01),
        'The contour must leave the background corners unchanged.',
      );
    }

    await draw(null, null);
    await checkEmptyMasks('Clearing highlights must empty both masks.');
    const cleared = await read(composite);
    const base = await read(mrt);
    check(base[center * 2 + 1] > 0.5, 'The attachment must still contain the rendered splat.');
    check(
      cleared.every((value, i) => Math.abs(value - base[i]) <= 0.01),
      'The cleared composite must match the scene color.',
    );
  } finally {
    renderer.setRenderTarget(null);
    renderer.setMRT(null);
    renderer.outputColorSpace = outputColorSpace;
    renderer.toneMapping = toneMapping;
    try {
      await pipeline?.dispose();
    } finally {
      composite.dispose();
      assembly.dispose();
      const error = await device.popErrorScope();
      check(!error, `WebGPU validation failed: ${error?.message}`);
    }
  }
  check(renderer.info.memory.renderTargets === targetCount, 'All render targets must be released.');
}
