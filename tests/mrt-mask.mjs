import {
  BufferAttribute,
  BufferGeometry,
  DataUtils,
  PerspectiveCamera,
  RenderTarget,
  Scene,
} from 'three/webgpu';
import { AssemblyLoader } from '../src/viewer/AssemblyLoader.ts';
import { SplatAssembly } from '../src/viewer/SplatAssembly.ts';
import { SplatFramePipeline } from '../src/viewer/SplatFramePipeline.ts';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/** Primary colors make each part's blended contribution directly observable. */
function source(key, sphericalHarmonics) {
  const [z, rgb] = {
    body: [0.4, [0, 0, 255]],
    far: [0, [255, 0, 0]],
    near: [0.8, [0, 255, 0]],
  }[key];
  const geometry = new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array([0, 0, z]), 3))
    .setAttribute(
      'covariance',
      new BufferAttribute(new Float32Array([0.09, 0, 0, 0.09, 0, 0.09]), 6),
    )
    .setAttribute('color', new BufferAttribute(new Uint8ClampedArray([...rgb, 230]), 4, true));
  if (sphericalHarmonics) {
    // Packed 128 decodes to zero, preserving the primary colors while exercising SH compute.
    geometry.setAttribute(
      'sphericalHarmonics1',
      new BufferAttribute(new Uint32Array(3).fill(0x80808080), 3),
    );
  }
  return geometry;
}

async function pixel(renderer, target, attachment) {
  const values = await renderer.readRenderTargetPixelsAsync(target, 32, 32, 1, 1, attachment);
  return Array.from(values, (value) => DataUtils.fromHalfFloat(value));
}

/** Checks the production MRT and blit, with and without the native SH compute path. */
export async function runMrtMaskChecks(renderer) {
  const results = [];
  for (const sphericalHarmonics of [false, true]) {
    const targetCount = renderer.info.memory.renderTargets;
    const compiled = await new AssemblyLoader({
      load: async (key) => source(key, sphericalHarmonics),
    }).load(
      {
        parts: [
          { key: 'body', url: 'body', interactive: false },
          { key: 'far', url: 'far', interactive: true },
          { key: 'near', url: 'near', interactive: true },
        ],
        rootTransform: { rotation: [0, 0, 0] },
      },
      new AbortController().signal,
    );
    const assembly = new SplatAssembly(compiled);
    const scene = new Scene();
    scene.add(assembly.object);
    const camera = new PerspectiveCamera(50, 1, 0.01, 10);
    const pipeline = new SplatFramePipeline({ renderer, scene, camera, invalidate() {} });
    const blit = new RenderTarget(64, 64);
    const originalRender = renderer.render;
    let target;
    let sceneDraws = 0;
    const draw = async () => {
      // PassNode updates once per animation frame, just like the viewer.
      await new Promise(requestAnimationFrame);
      pipeline.render();
    };
    // Observe the public render boundary; never inspect GaussianSplat's buffers.
    renderer.render = function (drawScene, drawCamera) {
      if (drawScene === scene) {
        target = this.getRenderTarget();
        sceneDraws++;
      }
      return originalRender.call(this, drawScene, drawCamera);
    };
    try {
      renderer.setSize(64, 64);
      pipeline.resize();
      camera.position.set(0, 0, 3);
      camera.lookAt(0, 0, 0.4);
      camera.updateMatrixWorld();
      await pipeline.prepare(assembly.object, new AbortController().signal);
      assembly.setHighlightedParts({ hovered: 'far', selected: 'near' });
      renderer.setRenderTarget(blit);
      await draw();
      check(sceneDraws === 1, 'The pipeline must draw the assembly exactly once.');
      const frontColor = await pixel(renderer, target, 0);
      const frontMask = await pixel(renderer, target, 1);
      for (const channel of [0, 1, 3]) {
        check(
          Math.abs(frontMask[channel] - frontColor[channel]) < 0.002,
          'Mask and color must share alpha, discard, and blending.',
        );
      }
      check(
        frontMask[0] < 0.02 && frontMask[1] > 0.8,
        'Body and near splats must hide the far part.',
      );
      const screen = Array.from(await renderer.readRenderTargetPixelsAsync(blit, 32, 32, 1, 1));
      check(screen[0] === screen[1] && screen[1] === screen[2], 'Debug output must be grayscale.');

      camera.position.set(0, 0, -3);
      camera.lookAt(0, 0, 0.4);
      camera.updateMatrixWorld();
      await draw();
      const backColor = await pixel(renderer, target, 0);
      const backMask = await pixel(renderer, target, 1);
      check(backMask[0] > 0.8 && backMask[1] < 0.02, 'Mask IDs must follow native sorting.');
      check(
        Math.abs(backMask[0] - backColor[0]) < 0.002,
        'The reordered source ID must stay aligned.',
      );

      assembly.setHighlightedParts({ hovered: 'far', selected: 'far' });
      await draw();
      const same = await pixel(renderer, target, 1);
      check(same[0] > 0.8 && same[0] === same[1], 'Hover and selection may name the same part.');

      assembly.setHighlightedParts({ hovered: 'body', selected: null });
      await draw();
      const cleared = await pixel(renderer, target, 1);
      check(
        cleared[0] === 0 && cleared[1] === 0,
        `ID zero must never highlight the body: ${cleared.join(', ')}.`,
      );
      results.push({ sphericalHarmonics, frontMask, backMask, screen, cleared, sceneDraws });
      renderer.setPixelRatio(1.5);
      renderer.setSize(65, 33);
      pipeline.resize();
      await draw();
      check(
        target.width === 97 && target.height === 49,
        'MRT resize must use drawing-buffer pixels.',
      );
    } finally {
      renderer.render = originalRender;
      renderer.setRenderTarget(null);
      await pipeline.dispose();
      blit.dispose();
      assembly.dispose();
      renderer.setPixelRatio(1);
    }
    check(
      renderer.info.memory.renderTargets === targetCount,
      'MRT and blit targets must be released.',
    );
  }
  return results;
}
