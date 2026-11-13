import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearSRGBColorSpace,
  Mesh,
  NearestFilter,
  NodeMaterial,
  NoBlending,
  NoColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RGBAFormat,
  RenderTarget,
  Scene,
} from 'three/webgpu';
import { mrt, output, texture, vec4 } from 'three/tsl';
import { SplatFramePipeline } from '../src/engine/pipeline/SplatFramePipeline.ts';
import { AssemblyLoader } from '../src/engine/splats/AssemblyLoader.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import { Cross4Outline } from '../src/engine/outline/filters/Cross4Outline.ts';
import { SeparableDilationOutline } from '../src/engine/outline/filters/SeparableDilationOutline.ts';
import { PyramidDoGOutline } from '../src/engine/outline/filters/PyramidDoGOutline.ts';
import { OutlineStyle } from '../src/engine/outline/OutlineStyle.ts';
import { checkComposite } from './composite-reference.mjs';
import { readRgba16 } from './pyramid-reference.mjs';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/** Full/visible fields vary independently, including far-only tails outside Down1. */
export async function runXrayOutlineChecks(renderer) {
  const baseline = renderer.info.memory.renderTargets;
  const previous = {
    colorSpace: renderer.outputColorSpace,
    toneMapping: renderer.toneMapping,
  };
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  const width = 129;
  const height = 65;
  renderer.setSize(width, height);
  const input = new DataTexture(
    new Float32Array(width * height * 4),
    width,
    height,
    RGBAFormat,
    FloatType,
  );
  input.minFilter = input.magFilter = NearestFilter;
  const material = new NodeMaterial();
  material.colorNode = vec4(0.125, 0.25, 0.375, 0.25);
  material.blending = NoBlending;
  const field = texture(input);
  material.mrtNode = mrt({
    output,
    fullMask: vec4(field.rg, 0, 0),
    visibleMask: vec4(field.ba, 0, 1),
  });
  const geometry = new PlaneGeometry(2, 2);
  const scene = new Scene();
  scene.add(new Mesh(geometry, material));
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  const style = new OutlineStyle();
  const dog = new PyramidDoGOutline();
  const defaults = dog.parameters;
  const pipeline = new SplatFramePipeline({
    renderer,

    scene,
    camera,
    outline: dog,
    outlineComposition: style,
    invalidate() {},
  });
  const capture = new RenderTarget(width, height, { type: HalfFloatType });
  capture.texture.colorSpace = NoColorSpace;
  const render = renderer.render;
  let source;
  renderer.render = function (drawScene, drawCamera) {
    if (drawScene === scene) {
      source = this.getRenderTarget();
    }
    return render.call(this, drawScene, drawCamera);
  };
  const upload = (transmission) => {
    const values = input.image.data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        values[i] = x >= 16 && x < 64 ? 1 : 0;
        values[i + 1] = x > 88 && y > 16 && y < 48 ? 0.9 : 0;
        values[i + 2] = values[i] * transmission(x, y, 0);
        values[i + 3] = values[i + 1] * transmission(x, y, 1);
      }
    }
    input.needsUpdate = true;
  };
  const draw = async (filter) => {
    await new Promise(requestAnimationFrame);
    renderer.setRenderTarget(capture);
    pipeline.render();
    await checkComposite(renderer, source, capture, {
      ...filter.parameters,
      hiddenOpacity: style.hiddenOpacity,
    });
    return readRgba16(renderer, capture);
  };
  let cases = 0;
  let farTailPixels = 0;
  let maxError = 0;
  try {
    for (const filter of [new Cross4Outline(), new SeparableDilationOutline(), dog]) {
      pipeline.setOutline(filter);
      const configurations =
        filter === dog
          ? [
              defaults,
              { ...defaults, coreGain: 4, nearWeight: 0, farWeight: 0 },
              { ...defaults, coreGain: 0, nearWeight: 1, farWeight: 0 },
              { ...defaults, coreGain: 0, nearWeight: 0, farWeight: 1 },
            ]
          : [filter.parameters];
      for (const parameters of configurations) {
        filter.configure(parameters);
        upload(() => 1);
        const open = await draw(filter);
        for (const hiddenOpacity of [0, 0.35, 1]) {
          style.setHiddenOpacity(hiddenOpacity);
          upload(() => 1);
          const openAtOpacity = await draw(filter);
          upload(() => 0);
          const closedAtOpacity = await draw(filter);
          for (const transmission of [0, 0.25, 0.5, 1]) {
            upload(() => transmission);
            const screen = await draw(filter);
            let mismatch;
            for (let i = 0; i < screen.length; i++) {
              // Unsupported AA tips retain hiddenOpacity even for an open mask.
              // Supported pixels must still interpolate linearly with transmission.
              const base = closedAtOpacity[i];
              const expected = base + (openAtOpacity[i] - base) * transmission;
              const error = Math.abs(screen[i] - expected);
              if (error > maxError) {
                maxError = error;
                mismatch = { i, base, open: openAtOpacity[i], screen: screen[i], transmission };
              }
            }
            check(
              maxError < 0.003,
              `${filter.kind}: uniform transmission changed the silhouette: ${maxError}; hidden=${hiddenOpacity}, transmission=${transmission}; ${JSON.stringify(mismatch)}.`,
            );
            cases++;
          }
        }
        style.setHiddenOpacity(0.35);
        upload((x, y) => (x < 48 ? 1 : y < 32 ? 0 : 0.5));
        await draw(filter);
        cases++;
        if (filter === dog && parameters.coreGain === 0 && parameters.nearWeight === 0) {
          // Right of x=70, Down1 has no support for the rectangle ending at x=64.
          for (let x = 71; x < 80; x++) {
            if (Math.abs(open[(32 * width + x) * 4] - 0.125) > 0.0001) {
              farTailPixels++;
            }
          }
        }
      }
      if (filter.kind === 'cross4') {
        upload(() => 1);
        const emptyCorner = (16 * width + 88) * 4;
        const zero = await draw(filter);
        check(zero[emptyCorner + 1] > 0.255, 'Fixture must include an unsupported AA corner.');
        input.image.data[emptyCorner + 1] = 1e-6;
        input.image.data[emptyCorner + 3] = 0;
        input.needsUpdate = true;
        const faint = await draw(filter);
        input.image.data[emptyCorner + 1] = 0;
        input.needsUpdate = true;
        const gone = await draw(filter);
        check(
          Math.abs(faint[emptyCorner + 1] - zero[emptyCorner + 1]) < 0.001 &&
            Math.abs(gone[emptyCorner + 1] - faint[emptyCorner + 1]) < 0.001,
          'Deleting negligible hidden support must not brighten an unsupported AA corner.',
        );
        cases++;
      }
      if (filter !== dog) {
        for (const radius of filter.kind === 'dilation' ? [1, 3, 8] : [1]) {
          if (filter.kind === 'dilation') {
            filter.configure({ threshold: 0.55, radius });
          }
          upload(() => 1);
          const open = await draw(filter);
          // A tiny closed speck is closer than the real open edge, but cannot form a contour.
          upload(() => 1);
          const ghost = (32 * width + 16 - radius) * 4;
          input.image.data[ghost] = 1e-6;
          input.image.data[ghost + 2] = 0;
          input.needsUpdate = true;
          const faint = await draw(filter);
          check(
            Math.abs(faint[ghost + 1] - open[ghost + 1]) < 0.002,
            'Faint noise must not steal boundary ownership.',
          );
          input.image.data[ghost] = 0;
          input.needsUpdate = true;
          const gone = await draw(filter);
          check(
            Math.abs(gone[ghost + 1] - faint[ghost + 1]) < 0.002,
            'Removing faint noise must not flip AA visibility.',
          );
          cases += 2;
          for (const channel of [0, 1]) {
            const values = input.image.data;
            values.fill(0);
            for (let y = 0; y < height; y++) {
              for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4 + channel;
                values[i] = x <= 16 ? 0.9 : x >= 18 ? 0.8 : 0;
                values[i + 2] = x >= 18 ? values[i] : 0;
              }
            }
            input.needsUpdate = true;
            const hiddenWinner = await draw(filter);
            // Center x=17 sees a stronger hidden source on the left and a weaker open source on the right.
            check(
              Math.abs(hiddenWinner[(32 * width + 17) * 4 + 1] - (0.25 + 0.75 * 0.35)) < 0.002,
              `${filter.kind}: visibility must follow the full-opacity winner in channel ${channel}.`,
            );
            cases++;
          }
          if (filter.kind === 'dilation') {
            for (const axis of ['horizontal', 'vertical']) {
              for (const channel of [0, 1]) {
                const values = input.image.data;
                values.fill(0);
                for (let y = 0; y < height; y++) {
                  for (let x = 0; x < width; x++) {
                    const i = (y * width + x) * 4 + channel;
                    const normal = axis === 'horizontal' ? y : x;
                    values[i] = normal >= 16 && normal <= 48 ? 1 : 0;
                    values[i + 2] = values[i];
                  }
                }
                input.needsUpdate = true;
                const openPlateau = await draw(filter);
                for (let y = 0; y < height; y++) {
                  for (let x = 0; x < width; x++) {
                    if ((axis === 'horizontal' ? x : y) === 32) {
                      values[(y * width + x) * 4 + channel + 2] = 0;
                    }
                  }
                }
                input.needsUpdate = true;
                const hiddenPlateau = await draw(filter);
                const x = axis === 'horizontal' ? 32 : 16 - radius;
                const y = axis === 'horizontal' ? 16 - radius : 32;
                const i = (y * width + x) * 4 + 1;
                const expected = 0.25 + (openPlateau[i] - 0.25) * 0.35;
                check(
                  openPlateau[i] > 0.9,
                  `Plateau fixture must have a visible ${axis} outline: ${openPlateau[i]}.`,
                );
                check(
                  Math.abs(hiddenPlateau[i] - expected) < 0.002,
                  `Equal-opacity visibility shifted along ${axis} at radius ${radius}, channel ${channel}.`,
                );
                cases++;
              }
            }
          }
          if (radius >= 3) {
            for (const leftVisibility of [0, 1]) {
              const values = input.image.data;
              for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                  const i = (y * width + x) * 4;
                  values[i] = x <= 16 || x >= 20 ? 1 : 0;
                  values[i + 1] = values[i + 3] = 0;
                  values[i + 2] = values[i] * (x <= 16 ? leftVisibility : 1 - leftVisibility);
                }
              }
              input.needsUpdate = true;
              const tied = await draw(filter);
              const expected = 0.25 + 0.75 * (0.35 + 0.65 * leftVisibility);
              check(
                Math.abs(tied[(32 * width + 18) * 4 + 1] - expected) < 0.002,
                'Equidistant equal-opacity sources must keep the negative column, never greater visibility.',
              );
              cases++;
            }
          }
        }
      }
    }
    check(farTailPixels > 0, 'The fixture must exercise a visible far-only tail.');
    return { cases, maxError, farTailPixels };
  } finally {
    renderer.render = render;
    renderer.setRenderTarget(null);
    await pipeline.dispose();
    capture.dispose();
    input.dispose();
    material.dispose();
    geometry.dispose();
    renderer.outputColorSpace = previous.colorSpace;
    renderer.toneMapping = previous.toneMapping;
    check(renderer.info.memory.renderTargets === baseline, 'X-Ray graph leaked targets.');
  }
}

/** Real splats verify opacity union and attenuation, rather than only supplying synthetic fields. */
export async function runOpacityUnionChecks(renderer) {
  const baseline = renderer.info.memory.renderTargets;
  renderer.setSize(64, 64);
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.01, 10);
  camera.position.z = 3;
  camera.updateMatrixWorld();
  const pipeline = new SplatFramePipeline({
    renderer,

    scene,
    camera,
    outline: new Cross4Outline(),
    outlineComposition: new OutlineStyle(),
    invalidate() {},
  });
  const capture = new RenderTarget(64, 64, { type: HalfFloatType });
  const render = renderer.render;
  let source;
  let assembly;
  renderer.render = function (drawScene, drawCamera) {
    if (drawScene === scene) {
      source = this.getRenderTarget();
    }
    return render.call(this, drawScene, drawCamera);
  };
  const geometry = (count, z, alpha, rgb) => {
    const positions = new Float32Array(count * 3);
    const covariance = new Float32Array(count * 6);
    const colors = new Uint8ClampedArray(count * 4);
    for (let i = 0; i < count; i++) {
      positions[i * 3 + 2] = z;
      covariance.set([0.09, 0, 0, 0.09, 0, 0.09], i * 6);
      colors.set([...rgb, alpha], i * 4);
    }
    return new BufferGeometry()
      .setAttribute('position', new BufferAttribute(positions, 3))
      .setAttribute('covariance', new BufferAttribute(covariance, 6))
      .setAttribute('color', new BufferAttribute(colors, 4, true));
  };
  let singleAlpha;
  let maxError = 0;
  const results = [];
  try {
    for (const [layers, blockerAlpha] of [
      [1, 0],
      [30, 0],
      [30, 128],
      [30, 255],
    ]) {
      const compiled = await new AssemblyLoader({
        load: async (key) =>
          key === 'part'
            ? geometry(layers, 0, 20, [255, 0, 0])
            : geometry(1, 0.5, blockerAlpha, [0, 0, 255]),
      }).load(
        {
          parts: [
            { key: 'part', url: 'part', interactive: true },
            { key: 'body', url: 'body', interactive: false },
          ],
          rootTransform: { rotation: [0, 0, 0] },
        },
        new AbortController().signal,
      );
      assembly = new SplatAssembly(compiled, camera, console.error, () => performance.now());
      scene.add(assembly.object);
      assembly.setHighlightedParts({ hovered: 'part', selected: 'part' });
      await pipeline.prepare(assembly.object, new AbortController().signal);
      await new Promise(requestAnimationFrame);
      renderer.setRenderTarget(capture);
      pipeline.render();
      const full = await readRgba16(renderer, source, 2);
      const visible = await readRgba16(renderer, source, 1);
      const color = await readRgba16(renderer, source);
      const i = (32 * 64 + 32) * 4;
      singleAlpha ??= full[i];
      const expected = 1 - (1 - singleAlpha) ** layers;
      maxError = Math.max(maxError, Math.abs(full[i] - expected));
      check(maxError < 0.002, `Opacity union must accumulate weak layers: ${maxError}.`);
      check(
        Math.abs(visible[i] - color[i]) < 0.002,
        'Visible mask must match the selected red contribution.',
      );
      if (blockerAlpha === 0) {
        check(
          Math.abs(full[i] - visible[i]) < 0.002,
          'An open part must retain its full contribution.',
        );
      } else {
        check(
          visible[i] < full[i] * (blockerAlpha === 255 ? 0.01 : 0.6),
          'Body splats must attenuate only visible opacity.',
        );
      }
      for (let p = 0; p < full.length; p += 4) {
        for (const channel of [0, 1]) {
          check(
            visible[p + channel] >= -0.002 &&
              visible[p + channel] <= full[p + channel] + 0.002 &&
              full[p + channel] <= 1.002,
            'MRT opacity ordering exceeded the FP16 tolerance.',
          );
        }
      }
      results.push({ layers, blockerAlpha, full: full[i], visible: visible[i] });
      assembly.dispose();
      assembly = null;
    }
    return { cases: results.length, maxError, results };
  } finally {
    renderer.render = render;
    renderer.setRenderTarget(null);
    assembly?.dispose();
    await pipeline.dispose();
    capture.dispose();
    check(renderer.info.memory.renderTargets === baseline, 'Opacity checks leaked targets.');
  }
}
