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
  RGFormat,
  Scene,
} from 'three/webgpu';
import { AssemblyLoader } from '../src/engine/splats/AssemblyLoader.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import { SplatFramePipeline } from '../src/engine/pipeline/SplatFramePipeline.ts';
import { Cross4Outline } from '../src/engine/outline/filters/Cross4Outline.ts';
import { OutlineStyle } from '../src/engine/outline/OutlineStyle.ts';
import { SeparableDilationOutline } from '../src/engine/outline/filters/SeparableDilationOutline.ts';
import { PyramidDoGOutline } from '../src/engine/outline/filters/PyramidDoGOutline.ts';
import { checkComposite } from './composite-reference.mjs';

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

/** Checks the production MRT and composite, with and without native SH compute. */
export async function runMrtMaskChecks(renderer) {
  const results = [];
  for (const { sphericalHarmonics, outline } of [false, true].flatMap((sphericalHarmonics) => [
    { sphericalHarmonics, outline: new Cross4Outline() },
    { sphericalHarmonics, outline: new SeparableDilationOutline() },
    { sphericalHarmonics, outline: new PyramidDoGOutline() },
  ])) {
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
    const camera = new PerspectiveCamera(50, 1, 0.01, 10);
    const assembly = new SplatAssembly(compiled, camera, console.error, () => performance.now());
    const scene = new Scene();
    scene.add(assembly.object);
    const originalColorSpace = renderer.outputColorSpace;
    const originalToneMapping = renderer.toneMapping;
    const originalAutoReset = renderer.info.autoReset;
    renderer.outputColorSpace = LinearSRGBColorSpace;
    renderer.toneMapping = NoToneMapping;
    renderer.info.autoReset = false;
    const highlight = (state) => {
      assembly.setHighlightedParts(state);
    };
    const pipeline = new SplatFramePipeline({
      renderer,
      scene,
      camera,
      outline,
      outlineComposition: new OutlineStyle(),
      invalidate() {},
    });
    const composite = new RenderTarget(64, 64, { type: HalfFloatType });
    composite.texture.colorSpace = NoColorSpace;
    const originalRender = renderer.render;
    let target;
    let sceneDraws = 0;
    const draw = async () => {
      // PassNode updates once per animation frame, just like the viewer.
      await new Promise(requestAnimationFrame);
      const before = sceneDraws;
      renderer.info.reset();
      pipeline.render();
      check(sceneDraws === before + 1, 'The pipeline must draw the assembly exactly once.');
      check(
        renderer.info.render.drawCalls ===
          (outline.kind === 'cross4' ? 2 : outline.kind === 'pyramid-dog' ? 7 : 3),
        'The frame must use the expected scene and fullscreen draw budget.',
      );
      return checkComposite(renderer, target, composite, outline.parameters).catch((error) => {
        throw new Error(`${outline.kind}: ${error.message}`, { cause: error });
      });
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
      highlight({ hovered: 'far', selected: 'near' });
      renderer.setRenderTarget(composite);
      const front = await draw();
      const frontColor = await pixel(renderer, target, 0);
      const frontMask = await pixel(renderer, target, 1);
      const fullFront = await pixel(renderer, target, 2);
      check(
        fullFront[0] > 0.8 && fullFront[1] > 0.8,
        'Both full masks must survive front occluders.',
      );
      check(
        target.textures[2].format === RGFormat && target.textures[1].format === RGFormat,
        'Both masks must use RGFormat.',
      );
      for (const channel of [0, 1]) {
        check(
          Math.abs(frontMask[channel] - frontColor[channel]) < 0.002,
          'Mask and color must share alpha, discard, and blending.',
        );
      }
      check(
        frontMask[0] < 0.02 && frontMask[1] > 0.8,
        'Body and near splats must hide the far part.',
      );
      camera.position.set(0, 0, -3);
      camera.lookAt(0, 0, 0.4);
      camera.updateMatrixWorld();
      const back = await draw();
      check(back.edges > 0, 'A visible hovered part must produce cyan edges.');
      check(
        back.partialEdges > 0,
        'The boundary must contain fractional coverage, not binary steps.',
      );
      const backColor = await pixel(renderer, target, 0);
      const backMask = await pixel(renderer, target, 1);
      check(backMask[0] > 0.8 && backMask[1] < 0.02, 'Mask IDs must follow native sorting.');
      check(
        Math.abs(backMask[0] - backColor[0]) < 0.002,
        'The reordered source ID must stay aligned.',
      );

      const motion = [];
      for (const x of [0.002, 0.004, 0.006]) {
        camera.position.x = x;
        camera.updateMatrixWorld();
        const result = await draw();
        check(
          result.partialEdges > 0,
          'Subpixel camera motion must retain fractional boundary coverage.',
        );
        motion.push(result);
      }
      camera.position.x = 0;
      camera.updateMatrixWorld();

      highlight({ hovered: 'far', selected: null });
      const hoverOnly = await draw();
      highlight({ hovered: 'far', selected: 'far' });
      const coincident = await draw();
      check(coincident.edges === hoverOnly.edges, 'Coincident selection must not brighten hover.');
      const same = await pixel(renderer, target, 1);
      check(same[0] > 0.8 && same[0] === same[1], 'Hover and selection may name the same part.');

      highlight({ hovered: 'body', selected: null });
      check((await draw()).edges === 0, 'The body must never produce an outline.');
      const cleared = await pixel(renderer, target, 1);
      check(
        cleared[0] === 0 && cleared[1] === 0,
        `ID zero must never highlight the body: ${cleared.join(', ')}.`,
      );
      highlight({ hovered: null, selected: 'far' });
      check((await draw()).edges > 0, 'Selection must remain outlined without hover.');
      highlight({ hovered: 'near', selected: 'far' });
      await draw();
      highlight({ hovered: null, selected: null });
      check((await draw()).edges === 0, 'Clearing hover must remove every outline pixel.');

      camera.position.set(0, 0, 3);
      camera.lookAt(0, 0, 0.4);
      camera.updateMatrixWorld();
      highlight({ hovered: 'near', selected: null });
      const resized = [];
      for (const ratio of [1, 1.25, 1.5, 2]) {
        renderer.setPixelRatio(ratio);
        renderer.setSize(65, 33);
        pipeline.resize();
        const width = Math.floor(65 * ratio);
        const height = Math.floor(33 * ratio);
        composite.setSize(width, height);
        const result = await draw();
        check(
          target.width === width && target.height === height,
          'MRT must use drawing-buffer pixels.',
        );
        check(result.edges > 0, 'The outline must survive resize and DPR changes.');
        resized.push({ ratio, ...result });
      }

      renderer.setPixelRatio(1);
      renderer.setSize(64, 64);
      pipeline.resize();
      composite.setSize(64, 64);
      assembly.object.position.x = 1.2;
      assembly.object.updateMatrixWorld();
      const clipped = await draw();
      const boundary = await renderer.readRenderTargetPixelsAsync(target, 63, 32, 1, 1, 1);
      check(
        DataUtils.fromHalfFloat(boundary[0]) > 0.01,
        'The clamp fixture must touch the image edge.',
      );
      check(clipped.edges > 0, 'The clipped hovered part must retain its outline.');
      results.push({
        filter: outline.kind,
        sphericalHarmonics,
        frontMask,
        backMask,
        cleared,
        front,
        back,
        motion,
        resized,
        clipped,
        sceneDraws,
      });
    } finally {
      renderer.render = originalRender;
      renderer.setRenderTarget(null);
      await pipeline.dispose();
      composite.dispose();
      assembly.dispose();
      renderer.setPixelRatio(1);
      renderer.outputColorSpace = originalColorSpace;
      renderer.toneMapping = originalToneMapping;
      renderer.info.autoReset = originalAutoReset;
    }
    check(
      renderer.info.memory.renderTargets === targetCount,
      'MRT and composite targets must be released.',
    );
  }
  return results;
}
