import {
  DataUtils,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  NoColorSpace,
  NoToneMapping,
  PerspectiveCamera,
  RedFormat,
  RenderTarget,
  Scene,
} from 'three/webgpu';
import { rtt, vec2, vec4 } from 'three/tsl';
import { SplatFramePipeline } from '../src/engine/pipeline/SplatFramePipeline.ts';
import { OutlineStyle } from '../src/engine/passes/outline/OutlineStyle.ts';
import { pyramidLevelSize } from '../src/math/geometry.ts';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/** Test-only graph: exercises reduced targets and signed fields without adding an outline algorithm. */
export async function runOutlineGraphChecks(renderer) {
  const baseline = renderer.info.memory.renderTargets;
  const original = {
    colorSpace: renderer.outputColorSpace,
    toneMapping: renderer.toneMapping,
    autoReset: renderer.info.autoReset,
  };
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  renderer.info.autoReset = false;
  const ownedTargets = [];
  const filter = {
    onChange() {
      return () => {};
    },
    build({ fullMask: mask, uv }) {
      check(
        mask.value.minFilter === LinearFilter && mask.value.magFilter === LinearFilter,
        'Source mask must support bilinear sampling.',
      );
      const options = {
        format: RedFormat,
        type: HalfFloatType,
        colorSpace: NoColorSpace,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        generateMipmaps: false,
        depthBuffer: false,
        samples: 0,
      };
      const half = rtt(vec4(mask.sample(uv).r.add(0.75), 0, 0, 1), 1, 1, options);
      const quarter = rtt(vec4(half.sample(uv).r.sub(1), 0, 0, 1), 1, 1, options);
      ownedTargets.push(half.renderTarget, quarter.renderTarget);
      let nodes = [half, quarter];
      return {
        coverage: vec2(quarter.sample(uv).r.negate(), 0),
        visibility: vec2(1),
        resize(width, height) {
          for (const [index, node] of nodes.entries()) {
            node.setSize(...pyramidLevelSize(width, height, index + 1));
          }
        },
        dispose() {
          for (const node of nodes) {
            node.dispose();
          }
          nodes = [];
        },
      };
    },
  };
  const scene = new Scene();
  const pipeline = new SplatFramePipeline({
    renderer,

    scene,
    camera: new PerspectiveCamera(),
    outline: filter,
    outlineStyle: new OutlineStyle(),
    invalidate() {},
  });
  const capture = new RenderTarget(1, 1, { type: HalfFloatType });
  capture.texture.colorSpace = NoColorSpace;
  const results = [];
  try {
    for (const [cssWidth, cssHeight] of [
      [1, 1],
      [1, 17],
      [17, 1],
      [5, 3],
      [65, 33],
    ]) {
      for (const ratio of [1, 1.25, 1.5, 2]) {
        renderer.setPixelRatio(ratio);
        renderer.setSize(cssWidth, cssHeight);
        const width = Math.floor(cssWidth * ratio);
        const height = Math.floor(cssHeight * ratio);
        capture.setSize(width, height);
        // Exercise render's sizing boundary without a separate pipeline.resize call.
        await new Promise(requestAnimationFrame);
        renderer.info.reset();
        renderer.setRenderTarget(capture);
        pipeline.render();
        check(
          renderer.info.render.drawCalls === 3,
          'The graph must draw two reduced passes and the composite.',
        );
        for (let index = 0; index < ownedTargets.length; index++) {
          const target = ownedTargets[index];
          const divisor = 2 ** (index + 1);
          check(
            target.width === Math.max(1, Math.floor(width / divisor)) &&
              target.height === Math.max(1, Math.floor(height / divisor)),
            'Level dimensions must use exact integer division and stay at least 1×1.',
          );
        }
        // Read the negated signed field through RGBA16F. The pinned Three backend
        // cannot map a single R16F texel: WebGPU requires a four-byte readback size.
        const pixel = await renderer.readRenderTargetPixelsAsync(capture, 0, 0, 1, 1);
        const expected = [0, 0.25, 0.25, 0.25];
        check(
          expected.every(
            (value, index) => Math.abs(DataUtils.fromHalfFloat(pixel[index]) - value) < 0.001,
          ),
          'Reduced fields must reach the common composite.',
        );
        results.push({ width, height, ratio });
      }
    }
    return { cases: results.length, signedResponse: -0.25 };
  } finally {
    renderer.setRenderTarget(null);
    await pipeline.dispose();
    capture.dispose();
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = original.colorSpace;
    renderer.toneMapping = original.toneMapping;
    renderer.info.autoReset = original.autoReset;
    check(
      renderer.info.memory.renderTargets === baseline,
      'The graph must release its reduced targets.',
    );
  }
}
