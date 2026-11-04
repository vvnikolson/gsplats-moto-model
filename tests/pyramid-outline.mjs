import {
  Color,
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  Mesh,
  NearestFilter,
  NodeMaterial,
  NoBlending,
  NoColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  RGFormat,
  RenderTarget,
  Scene,
} from 'three/webgpu';
import { mrt, output, texture, vec4 } from 'three/tsl';
import { SplatFramePipeline } from '../src/engine/pipeline/SplatFramePipeline.ts';
import { Cross4Outline } from '../src/engine/outline/filters/Cross4Outline.ts';
import { SeparableDilationOutline } from '../src/engine/outline/filters/SeparableDilationOutline.ts';
import { PyramidDoGOutline } from '../src/engine/outline/filters/PyramidDoGOutline.ts';
import { OutlineStyle } from '../src/engine/outline/OutlineStyle.ts';
import { checkComposite } from './mrt-mask.mjs';
import { pyramidCompositeReference, pyramidReference, readRgba16 } from './pyramid-reference.mjs';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/** Runs real two-channel graphs against CPU convolution and persistent-selection cases. */
export async function runPyramidOutlineChecks(renderer) {
  const baseline = renderer.info.memory.renderTargets;
  const previous = {
    colorSpace: renderer.outputColorSpace,
    toneMapping: renderer.toneMapping,
    autoReset: renderer.info.autoReset,
    onNodeBuilderCreated: renderer.debug.onNodeBuilderCreated,
  };
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  renderer.info.autoReset = false;
  const shaders = [];
  renderer.debug.onNodeBuilderCreated = (builder, object) => {
    previous.onNodeBuilderCreated?.(builder, object);
    // The hook runs before build(); keep the builder and read its WGSL after rendering.
    shaders.push({ name: builder.object.name, builder });
  };
  const input = new DataTexture(new Float32Array(2), 1, 1, RGFormat, FloatType);
  input.minFilter = input.magFilter = NearestFilter;
  const material = new NodeMaterial();
  material.colorNode = vec4(0.125, 0.25, 0.375, 0.25);
  material.transparent = true;
  material.blending = NoBlending;
  material.mrtNode = mrt({
    output,
    fullMask: vec4(texture(input).rg, 0, 0),
    visibleMask: vec4(texture(input).rg, 0, 1),
  });
  const geometry = new PlaneGeometry(2, 2);
  const scene = new Scene();
  scene.add(new Mesh(geometry, material));
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  const style = new OutlineStyle();
  const filter = new PyramidDoGOutline();
  const defaults = filter.parameters;
  const pipeline = new SplatFramePipeline({
    renderer,

    scene,
    camera,
    outline: filter,
    outlineComposition: style,
    invalidate() {},
  });
  const capture = new RenderTarget(1, 1, { type: HalfFloatType });
  capture.texture.colorSpace = NoColorSpace;
  const render = renderer.render;
  let source;
  let sceneDraws = 0;
  const prepared = {};
  const calls = [];
  const targets = new Set();
  renderer.render = function (drawScene, drawCamera) {
    calls.push(drawScene.name || 'scene');
    const target = this.getRenderTarget();
    if (drawScene === scene) {
      source = target;
      sceneDraws++;
    } else if (target !== capture) {
      targets.add(target);
      const level = drawScene.name.includes('Mask') ? 0 : drawScene.name.includes('Down2') ? 2 : 1;
      check(
        target.width === Math.max(1, Math.floor(capture.width / 2 ** level)) &&
          target.height === Math.max(1, Math.floor(capture.height / 2 ** level)),
        'Incorrect pyramid target dimensions.',
      );
      check(
        target.texture.type === HalfFloatType && target.texture.format === RGBAFormat,
        'Pyramid fields must use RGBA16F.',
      );
      check(
        target.texture.minFilter === LinearFilter &&
          target.texture.magFilter === LinearFilter &&
          !target.texture.generateMipmaps &&
          !target.depthBuffer &&
          target.samples === 0,
        'Unexpected pyramid target settings.',
      );
      prepared[drawScene.name] = target;
    }
    return render.call(this, drawScene, drawCamera);
  };
  const upload = (width, height, hover, selected) => {
    input.dispose();
    const data = new Float32Array(width * height * 2);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        data[(y * width + x) * 2] = hover(x, y, width, height);
        data[(y * width + x) * 2 + 1] = selected(x, y, width, height);
      }
    }
    input.image = { data, width, height };
    input.needsUpdate = true;
  };
  const resize = (width, height, ratio) => {
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height);
    capture.setSize(Math.floor(width * ratio), Math.floor(height * ratio));
  };
  let maxError = 0;
  let maxNormalizedError = 0;
  let maxFieldError = 0;
  let maxGraphError = 0;
  let cases = 0;
  let signedNegative = false;
  let signedPositive = false;
  const draw = async (active = filter) => {
    await new Promise(requestAnimationFrame);
    const before = sceneDraws;
    renderer.setRenderTarget(capture);
    renderer.info.reset();
    calls.length = 0;
    pipeline.render();
    check(sceneDraws === before + 1, 'Scene must render once.');
    check(
      renderer.info.render.drawCalls === (active === filter ? 7 : active.kind === 'cross4' ? 2 : 3),
      `Unexpected ${active.kind} draw budget: ${renderer.info.render.drawCalls}; calls ${calls.join(', ')}; shaders ${shaders.map((s) => s.name).join(', ')}.`,
    );
    const screen = await readRgba16(renderer, capture);
    if (active !== filter) {
      await checkComposite(renderer, source, capture, active.parameters);
      return screen;
    }
    const mask = await readRgba16(renderer, source, 2);
    const color = await readRgba16(renderer, source);
    const parameters = filter.parameters;
    const isDefault = Object.entries(defaults).every(([key, value]) => parameters[key] === value);
    const reference = pyramidReference(mask, capture.width, capture.height, parameters);
    const fields = await readRgba16(renderer, prepared['OutlineDoGNear [ RTT ]']);
    const farFields = await readRgba16(renderer, prepared['OutlineDoGFar [ RTT ]']);
    const halfFields = await readRgba16(renderer, prepared['OutlineDoGDown1 [ RTT ]']);
    let fieldError = 0;
    for (let i = 0; i < fields.length / 4; i++) {
      for (let c = 0; c < 2; c++) {
        fieldError = Math.max(
          fieldError,
          Math.abs(fields[i * 4 + c] - reference.near.data[i * 2 + c]),
          Math.abs(farFields[i * 4 + c] - reference.far.data[i * 2 + c]),
        );
      }
    }
    check(fieldError < 0.002, `DoG convolution mismatch: ${fieldError}.`);
    maxFieldError = Math.max(maxFieldError, fieldError);
    // Hardware bilinear filtering has finite subtexel precision. Strong weights amplify its
    // upstream error, so validate convolution and final reconstruction at their own boundaries.
    const expected = pyramidCompositeReference(
      mask,
      capture.width,
      capture.height,
      parameters,
      fields,
      farFields,
      halfFields,
    );
    const amplification = Math.max(
      1,
      parameters.coreGain / defaults.coreGain,
      parameters.nearWeight,
      parameters.farWeight,
    );
    let frameError = 0;
    const tint = [...new Color(style.color).toArray(), 1];
    for (let pixel = 0; pixel < capture.width * capture.height; pixel++) {
      for (let c = 0; c < 4; c++) {
        const i = pixel * 4 + c;
        const coverage = Math.max(expected.coverage[pixel * 2], expected.coverage[pixel * 2 + 1]);
        const value = color[i] + (tint[c] - color[i]) * coverage;
        const error = Math.abs(screen[i] - value);
        check(Number.isFinite(error), 'DoG output must stay finite.');
        frameError = Math.max(frameError, error);
        const graphCoverage = Math.max(
          reference.coverage[pixel * 2],
          reference.coverage[pixel * 2 + 1],
        );
        const graphError = Math.abs(screen[i] - (color[i] + (tint[c] - color[i]) * graphCoverage));
        maxGraphError = Math.max(maxGraphError, graphError);
        if (isDefault) {
          check(graphError < 0.003, `Default DoG graph mismatch: ${graphError}.`);
        }
      }
    }
    check(
      frameError / amplification < 0.003,
      `DoG reconstruction mismatch: ${frameError}; ${JSON.stringify(parameters)}.`,
    );
    maxError = Math.max(maxError, frameError);
    maxNormalizedError = Math.max(maxNormalizedError, frameError / amplification);
    for (let i = 0; i < fields.length; i += 4) {
      signedNegative ||=
        farFields[i] - halfFields[i] < -0.01 || farFields[i + 1] - halfFields[i + 1] < -0.01;
      signedPositive ||=
        farFields[i] - halfFields[i] > 0.01 || farFields[i + 1] - halfFields[i + 1] > 0.01;
    }
    cases++;
    return screen;
  };
  const patterns = {
    zero: () => 0,
    flat: () => 0.4,
    full: () => 1,
    step: (x, _y, w) => (x < w / 2 ? 0.9 : 0.1),
    diagonal: (x, y, w, h) => (x / w + y / h < 1 ? 0.8 : 0.2),
    impulse: (x, y, w, h) => (x === Math.floor(w / 2) && y === Math.floor(h / 2) ? 1 : 0),
    line: (x, _y, w) => (x === Math.floor(w / 3) ? 0.8 : 0),
    hole: (x, y, w, h) => (Math.abs(x - w / 2) < 2 && Math.abs(y - h / 2) < 2 ? 0 : 1),
    corners: (x, y, w, h) => (x < 2 || y > h - 3 || x > w - 3 ? 0.9 : 0),
  };
  try {
    for (const [width, height] of [
      [1, 1],
      [1, 17],
      [17, 1],
      [32, 24],
      [33, 25],
    ]) {
      for (const ratio of [1, 1.25, 1.5, 2, 3]) {
        resize(width, height, ratio);
        for (const pattern of Object.values(patterns)) {
          upload(capture.width, capture.height, pattern, (x, y, w, h) =>
            pattern(w - 1 - x, h - 1 - y, w, h),
          );
          await draw();
        }
      }
    }
    check(targets.size === 5, 'Resize and parameter changes must reuse the five targets.');
    check(
      signedNegative && signedPositive,
      'Far subtraction must retain both signs before rectification.',
    );
    resize(33, 25, 1.5);
    upload(capture.width, capture.height, patterns.diagonal, patterns.corners);
    style.setColor('#ff8000');
    for (const changes of [
      { maskSmoothing: 0 },
      { maskSmoothing: 0.5 },
      { coreRadius: 0.5, coreGain: 0 },
      { coreRadius: 1.5, coreGain: 8 },
      { thresholdLow: 0.2, thresholdHigh: 0.8, nearWeight: 0, farWeight: 4 },
      { thresholdLow: 0.1, thresholdHigh: 0.9, nearWeight: 4, farWeight: 0 },
    ]) {
      filter.configure({ ...defaults, ...changes });
      await draw();
    }
    check(targets.size === 5, 'Parameter updates must not rebuild targets.');
    filter.configure(defaults);
    style.setColor('#00ffff');
    resize(129, 65, 1);
    const fringe = (x, y, w, h) =>
      x < w / 3 || (x < w * 0.82 && (y === Math.floor(h / 3) || y === Math.floor((h * 2) / 3)))
        ? 1
        : 0;
    upload(129, 65, fringe, patterns.zero);
    filter.configure({ ...defaults, maskSmoothing: 0 });
    const rawFringe = await draw();
    filter.configure(defaults);
    const cleanFringe = await draw();
    const peak = (screen, from, to) => {
      let result = 0;
      for (let y = 0; y < capture.height; y++) {
        for (let x = from; x < to; x++) {
          result = Math.max(result, 1 - screen[(y * capture.width + x) * 4] / 0.125);
        }
      }
      return result;
    };
    const rawFilamentPeak = peak(rawFringe, 70, 95);
    const cleanFilamentPeak = peak(cleanFringe, 70, 95);
    check(
      rawFilamentPeak > 0.25 && cleanFilamentPeak < 0.01,
      'Spatial conditioning must suppress isolated one-pixel spurs.',
    );
    check(peak(cleanFringe, 40, 48) > 0.1, 'Conditioning must retain the solid object boundary.');
    upload(129, 65, patterns.zero, (x) => (x === 96 || x === 97 ? 1 : 0));
    const thinPartPeak = peak(await draw(), 90, 104);
    check(thinPartPeak > 0.1, 'A supported two-pixel selection must still produce an outline.');
    // Verify the whole visible result cannot lose selection while hover moves or clears.
    renderer.render = render;
    resize(65, 33, 1);
    let persistenceCases = 0;
    for (const active of [filter, new Cross4Outline(), new SeparableDilationOutline()]) {
      pipeline.setOutline(active);
      // The wrapper above only validates pyramid resources; observe the scene for other filters.
      renderer.render = function (drawScene, drawCamera) {
        if (drawScene === scene) {
          source = this.getRenderTarget();
          sceneDraws++;
        } else if (
          active === filter &&
          this.getRenderTarget() !== capture &&
          this.getRenderTarget().texture.format === RGBAFormat
        ) {
          prepared[drawScene.name] = this.getRenderTarget();
        }
        return render.call(this, drawScene, drawCamera);
      };
      upload(65, 33, patterns.zero, patterns.diagonal);
      const selected = await draw(active);
      for (const hover of [patterns.step, patterns.corners, patterns.diagonal, patterns.zero]) {
        upload(65, 33, hover, patterns.diagonal);
        const mixed = await draw(active);
        for (let i = 0; i < mixed.length; i += 4) {
          // Cyan reduces the red channel: less red means at least as much coverage.
          check(mixed[i] <= selected[i] + 0.002, 'Hover must never reduce selected coverage.');
          if (hover === patterns.diagonal || hover === patterns.zero) {
            check(
              Math.abs(mixed[i] - selected[i]) < 0.002,
              'Coincident or cleared hover must not change selection.',
            );
          }
        }
        persistenceCases++;
      }
    }
    const finalShaders = shaders.filter(({ name }) => name === 'Render Pipeline');
    check(
      finalShaders.some(
        ({ builder }) => (builder.fragmentShader.match(/\btextureSample\w*\(/g) ?? []).length === 9,
      ),
      'DoG composite must use nine texture samples.',
    );
    return {
      cases,
      persistenceCases,
      maxError,
      maxNormalizedError,
      maxFieldError,
      maxGraphError,
      signedNegative,
      signedPositive,
      compositeSamples: 9,
      spatialChecks: { rawFilamentPeak, cleanFilamentPeak, thinPartPeak },
    };
  } finally {
    renderer.render = render;
    renderer.debug.onNodeBuilderCreated = previous.onNodeBuilderCreated;
    renderer.setRenderTarget(null);
    await pipeline.dispose();
    capture.dispose();
    input.dispose();
    geometry.dispose();
    material.dispose();
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = previous.colorSpace;
    renderer.toneMapping = previous.toneMapping;
    renderer.info.autoReset = previous.autoReset;
    check(renderer.info.memory.renderTargets === baseline, 'Pyramid checks leaked render targets.');
  }
}
