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
import { OutlineSystem } from '../src/engine/outline/OutlineSystem.ts';
import { SplatFramePipeline } from '../src/engine/pipeline/SplatFramePipeline.ts';
import { AssemblyLoader } from '../src/engine/splats/AssemblyLoader.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';

const size = 64;

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function thrownBy(action) {
  try {
    action();
  } catch (error) {
    return error;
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
  const assembly = new SplatAssembly(compiled, camera);
  const scene = new Scene();
  scene.add(assembly.object);
  const composite = new RenderTarget(size, size, { type: HalfFloatType, depthBuffer: false });
  composite.texture.colorSpace = NoColorSpace;
  const { outputColorSpace, toneMapping } = renderer;
  let pipeline;
  let drawRequests = 0;
  let notifications = 0;
  const reported = [];
  const onError = (error) => reported.push({ error, selected: outline.snapshot.selected });
  const outline = new OutlineSystem({
    install: (build) => pipeline.setOutline(build),
    requestRender: () => {
      drawRequests++;
    },
    onError,
  });
  // The pixel checks below look for cyan regardless of the viewer's default color.
  outline.configure({ color: '#00ffff' });
  drawRequests = 0;
  const subscriberError = new Error('Outline subscriber failed.');
  const cleanupError = new Error('Previous graph cleanup failed.');
  const stopThrowing = outline.onChange(() => {
    throw subscriberError;
  });
  outline.onChange(() => {
    notifications++;
  });
  let mrt;
  scene.onBeforeRender = () => {
    mrt = renderer.getRenderTarget();
  };
  const draw = async (hovered, selected, expectedPasses) => {
    assembly.setHighlightedParts({ hovered, selected });
    // PassNode updates once per animation frame.
    await new Promise(requestAnimationFrame);
    mrt = null;
    renderer.setRenderTarget(composite);
    const calls = renderer.info.render.calls;
    pipeline.render(assembly.hasHighlights);
    check(mrt, 'The frame must draw the assembly into its MRT.');
    check(
      renderer.info.render.calls - calls === expectedPasses,
      `Expected ${expectedPasses} render passes.`,
    );
  };
  const read = async (target, attachment = 0) =>
    Float32Array.from(
      await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size, attachment),
      (value) => DataUtils.fromHalfFloat(value),
    );
  // Only RG encode highlights. The visible attachment also stores the splat alpha.
  const readMask = async (attachment) => {
    const data = await read(mrt, attachment);
    return attachment === 1 ? data.filter((_, i) => i % 4 < 2) : data;
  };
  const checkEmptyMasks = async (message) => {
    for (const attachment of [1, 2]) {
      check(
        (await readMask(attachment)).every((value) => value === 0),
        message,
      );
    }
  };
  const hasCyanContour = (color, outlined) =>
    color.some(
      (_, i) =>
        i % 4 === 0 &&
        outlined[i + 1] > color[i + 1] + 0.02 &&
        outlined[i + 2] > color[i + 2] + 0.02,
    );

  device.pushErrorScope('validation');
  try {
    renderer.outputColorSpace = LinearSRGBColorSpace;
    renderer.toneMapping = NoToneMapping;
    pipeline = new SplatFramePipeline({
      renderer,
      scene,
      camera,
      buildOutline(source) {
        const graph = outline.build(source);
        return {
          ...graph,
          dispose() {
            graph.dispose();
            throw cleanupError;
          },
        };
      },
      composeOutline: outline.compose,
      invalidate() {},
      onError,
    });
    await pipeline.prepare(assembly.object, signal);

    const initialOutline = outline.snapshot;
    check(initialOutline.selected === 'pyramid-dog', 'Pyramid DoG must be the default.');
    outline.select(initialOutline.selected);
    for (const reject of [
      () => outline.select('unknown'),
      () => outline.configure({ cross4: { threshold: 0.5 }, pyramid: { thresholdHigh: 0.2 } }),
    ]) {
      check(
        thrownBy(reject) instanceof RangeError,
        'Invalid keys and threshold pairs must be rejected.',
      );
    }
    check(
      outline.snapshot === initialOutline && drawRequests === 0 && notifications === 0,
      'No-op selection and rejected settings must leave the outline untouched.',
    );
    outline.configure({ cross4: { threshold: 0.5 } });
    check(drawRequests === 0 && notifications === 1, 'An inactive edit publishes without drawing.');
    check(reported[0]?.error === subscriberError, 'Subscriber errors must reach the host.');
    stopThrowing();

    await draw('body', 'body', 2);
    await checkEmptyMasks('ID zero must never highlight the body.');

    await draw('near', 'far', 7);
    const center = (size / 2) * (size + 1) * 2;
    const visible = await readMask(1);
    const full = await readMask(2);
    check(visible[center] > 0.5, 'The hovered near splat must contribute to the visible mask.');
    check(
      visible[center + 1] < 0.05 && full[center + 1] > 0.5,
      'The occluded selection must retain its full mask.',
    );
    const color = await read(mrt);
    const outlined = await read(composite);
    check(
      hasCyanContour(color, outlined),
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

    const dogTargets = renderer.info.memory.renderTargets;
    outline.select('cross4');
    check(outline.snapshot.cross4.threshold === 0.5, 'Cross4 must retain its inactive edit.');
    await draw('near', 'far', 2);
    check(
      reported[1]?.error === cleanupError && reported[1].selected === 'cross4',
      'Cleanup errors must reach the host after the replacement is published.',
    );
    check(
      hasCyanContour(await read(mrt), await read(composite)),
      'Cross4 must draw a cyan contour.',
    );
    check(
      renderer.info.memory.renderTargets === dogTargets - 5,
      'Switching to Cross4 must free all five DoG targets.',
    );
    outline.select('pyramid-dog');
    await draw('near', 'far', 7);
    check(
      hasCyanContour(await read(mrt), await read(composite)),
      'DoG must draw again after switching back.',
    );
    check(
      renderer.info.memory.renderTargets === dogTargets,
      'Rebuilding DoG must restore the original target count.',
    );
    check(
      drawRequests === 2 && notifications === 3,
      'Each switch must request one draw and publish once.',
    );

    await draw(null, null, 2);
    await checkEmptyMasks('Clearing highlights must empty both masks.');
    const cleared = await read(composite);
    const base = await read(mrt);
    check(base[center * 2 + 1] > 0.5, 'The attachment must still contain the rendered splat.');
    check(
      cleared.every((value, i) => Math.abs(value - base[i]) <= 0.01),
      'The cleared composite must match the scene color.',
    );

    await draw('near', null, 7);
    check(
      hasCyanContour(await read(mrt), await read(composite)),
      'The outline must return on the first highlighted frame.',
    );

    const lastSnapshot = outline.snapshot;
    outline.dispose();
    for (const reject of [
      () => outline.select(lastSnapshot.selected),
      () => outline.select('cross4'),
      () => outline.configure({ color: '#ff0000' }),
      () => outline.onChange(() => {}),
    ]) {
      check(
        thrownBy(reject)?.message === 'Viewer is disposed.',
        'Closed outline controls must reject commands and subscriptions.',
      );
    }
    check(
      outline.snapshot === lastSnapshot && notifications === 3,
      'Disposal must retain the last snapshot without publishing.',
    );
  } finally {
    outline.dispose();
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
