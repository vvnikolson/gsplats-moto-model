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
import { AssemblyLoader } from '../src/viewer/AssemblyLoader.ts';
import { SplatAssembly } from '../src/viewer/SplatAssembly.ts';
import { SplatFramePipeline } from '../src/viewer/SplatFramePipeline.ts';
import { Cross4Outline } from '../src/viewer/outline/Cross4Outline.ts';
import { OutlineStyle } from '../src/viewer/outline/OutlineStyle.ts';
import { SeparableDilationOutline } from '../src/viewer/outline/SeparableDilationOutline.ts';
import { PyramidDoGOutline } from '../src/viewer/outline/PyramidDoGOutline.ts';
import { pyramidReference } from './pyramid-reference.mjs';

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

/** Checks fractional contour coverage against CPU quad derivatives of the actual mask. */
export async function checkComposite(renderer, target, composite, parameters = {}) {
  const { radius = 0, threshold = 0.55, color: outlineColor = [0, 1, 1, 1] } = parameters;
  const { width, height } = target;
  const read = async (source, attachment = 0) => {
    const values = await renderer.readRenderTargetPixelsAsync(
      source,
      0,
      0,
      width,
      height,
      attachment,
    );
    // Three's WebGPU readback retains 256-byte row padding; these targets are RGBA16F.
    const stride = Math.ceil((width * 8) / 256) * 128;
    const decoded = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let channel = 0; channel < width * 4; channel++) {
        decoded[y * width * 4 + channel] = DataUtils.fromHalfFloat(values[y * stride + channel]);
      }
    }
    return decoded;
  };
  const color = await read(target);
  const mask = await read(target, 1);
  const screen = await read(composite);
  if ('coreRadius' in parameters) {
    const expected = pyramidReference(mask, width, height, parameters).coverage;
    let edges = 0;
    let partialEdges = 0;
    let error = 0;
    for (let pixel = 0; pixel < width * height; pixel++) {
      const coverage = Math.max(expected[pixel * 2], expected[pixel * 2 + 1]);
      edges += Number(coverage > 0.001);
      partialEdges += Number(coverage > 0.001 && coverage < 0.999);
      for (let c = 0; c < 4; c++) {
        const i = pixel * 4 + c;
        error = Math.max(
          error,
          Math.abs(screen[i] - (color[i] + (outlineColor[c] - color[i]) * coverage)),
        );
      }
    }
    // The spatial mask adds one FP16 write before the core samples its boundary.
    check(error < 0.003, `Splat DoG composite mismatch: ${error}.`);
    return { edges, partialEdges, pixels: width * height, error };
  }
  const fields = [0, 1].map(
    (channel) => (x, y) =>
      mask[
        (Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))) * 4 +
          channel
      ],
  );
  // Include helper lanes for derivatives at odd image dimensions. In the vertical
  // pass, an out-of-range X reads the last stored horizontal texel.
  const expandedFields = fields.map((field) => {
    const expandedValues = new Float32Array((width + 1) * (height + 1));
    for (let y = 0; y <= height; y++) {
      for (let x = 0; x <= width; x++) {
        let expanded = 0;
        if (radius === 0) {
          expanded = Math.max(
            field(x, y),
            field(x, y + 1),
            field(x, y - 1),
            field(x - 1, y),
            field(x + 1, y),
          );
        } else {
          const column = Math.min(width - 1, x);
          // Independent square reference, not a copy of the two GPU passes.
          for (let dy = -radius; dy <= radius; dy++) {
            for (let dx = -radius; dx <= radius; dx++) {
              expanded = Math.max(expanded, field(column + dx, y + dy));
            }
          }
        }
        expandedValues[y * (width + 1) + x] = expanded;
      }
    }
    return (x, y) => expandedValues[y * (width + 1) + x];
  });
  // WGSL permits fine or coarse derivatives. A reference must match one consistent
  // quad policy across the whole capture, rather than choose per-pixel tolerances.
  const references = [];
  for (const dx of ['fine', 0, 1]) {
    for (const dy of ['fine', 0, 1]) {
      references.push({ dx, dy, error: 0, edges: 0, partialEdges: 0, mismatch: '' });
    }
  }
  const coverage = (field, x, y, reference) => {
    const quadX = x - (x % 2);
    const quadY = y - (y % 2);
    const row = reference.dx === 'fine' ? y : quadY + reference.dx;
    const column = reference.dy === 'fine' ? x : quadX + reference.dy;
    const dx = Math.abs(field(quadX + 1, row) - field(quadX, row));
    const dy = Math.abs(field(column, quadY + 1) - field(column, quadY));
    const halfWidth = Math.max(dx + dy, 1e-6) * 0.5;
    const t = Math.max(0, Math.min(1, (field(x, y) - (threshold - halfWidth)) / (2 * halfWidth)));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      for (const reference of references) {
        const edge = Math.max(
          0,
          ...fields.map((field, channel) =>
            Math.min(
              1,
              coverage(expandedFields[channel], x, y, reference) - coverage(field, x, y, reference),
            ),
          ),
        );
        if (edge > 0.001) {
          reference.edges++;
          if (edge < 0.999) {
            reference.partialEdges++;
          }
        }
        for (let channel = 0; channel < 4; channel++) {
          const base = color[offset + channel];
          const expected = base + (outlineColor[channel] - base) * edge;
          const error = Math.abs(screen[offset + channel] - expected);
          check(Number.isFinite(error), 'Flat masks and zero derivatives must remain finite.');
          if (error > reference.error) {
            reference.error = error;
            reference.mismatch = `(${x}, ${y}), channel ${channel}: expected ${expected}, got ${screen[offset + channel]}`;
          }
        }
      }
    }
  }
  const best = references.reduce((a, b) => (a.error <= b.error ? a : b));
  check(best.error < 0.002, `Composite mismatch at ${best.mismatch}; error ${best.error}.`);
  return {
    edges: best.edges,
    partialEdges: best.partialEdges,
    pixels: width * height,
    error: best.error,
  };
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
    const assembly = new SplatAssembly(compiled);
    const scene = new Scene();
    scene.add(assembly.object);
    const camera = new PerspectiveCamera(50, 1, 0.01, 10);
    const originalColorSpace = renderer.outputColorSpace;
    const originalToneMapping = renderer.toneMapping;
    const originalAutoReset = renderer.info.autoReset;
    renderer.outputColorSpace = LinearSRGBColorSpace;
    renderer.toneMapping = NoToneMapping;
    renderer.info.autoReset = false;
    const pipeline = new SplatFramePipeline({
      renderer,
      scene,
      camera,
      outline,
      outlineStyle: new OutlineStyle(),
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
          (outline.kind === 'cross4' ? 2 : outline.kind === 'pyramid-dog' ? 6 : 3),
        'The frame must use the expected scene and fullscreen draw budget.',
      );
      return checkComposite(renderer, target, composite, outline.parameters);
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
      renderer.setRenderTarget(composite);
      const front = await draw();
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

      assembly.setHighlightedParts({ hovered: 'far', selected: 'far' });
      const coincident = await draw();
      check(coincident.edges === back.edges, 'Selection must not change the hover outline.');
      const same = await pixel(renderer, target, 1);
      check(same[0] > 0.8 && same[0] === same[1], 'Hover and selection may name the same part.');

      assembly.setHighlightedParts({ hovered: 'body', selected: null });
      check((await draw()).edges === 0, 'The body must never produce an outline.');
      const cleared = await pixel(renderer, target, 1);
      check(
        cleared[0] === 0 && cleared[1] === 0,
        `ID zero must never highlight the body: ${cleared.join(', ')}.`,
      );
      assembly.setHighlightedParts({ hovered: null, selected: 'far' });
      check((await draw()).edges > 0, 'Selection must remain outlined without hover.');
      assembly.setHighlightedParts({ hovered: 'near', selected: 'far' });
      await draw();
      assembly.setHighlightedParts({ hovered: null, selected: null });
      check((await draw()).edges === 0, 'Clearing hover must remove every outline pixel.');

      camera.position.set(0, 0, 3);
      camera.lookAt(0, 0, 0.4);
      camera.updateMatrixWorld();
      assembly.setHighlightedParts({ hovered: 'near', selected: null });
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
