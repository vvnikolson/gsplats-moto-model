import {
  Color,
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
  PlaneGeometry,
  RedFormat,
  RGFormat,
  RenderTarget,
  Scene,
} from 'three/webgpu';
import { mrt, output, texture, vec4 } from 'three/tsl';
import { SplatFramePipeline } from '../src/viewer/SplatFramePipeline.ts';
import { Cross4Outline } from '../src/viewer/outline/Cross4Outline.ts';
import { OutlineStyle } from '../src/viewer/outline/OutlineStyle.ts';
import { SeparableDilationOutline } from '../src/viewer/outline/SeparableDilationOutline.ts';
import { checkComposite } from './mrt-mask.mjs';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/** Exercises production graphs using masks whose shape is independent of Gaussian rendering. */
export async function runOutlineFilterChecks(renderer) {
  const targetCount = renderer.info.memory.renderTargets;
  const original = {
    colorSpace: renderer.outputColorSpace,
    toneMapping: renderer.toneMapping,
    autoReset: renderer.info.autoReset,
    onNodeBuilderCreated: renderer.debug.onNodeBuilderCreated,
  };
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  renderer.info.autoReset = false;
  const builtShaders = [];
  renderer.debug.onNodeBuilderCreated = (builder, object) => {
    original.onNodeBuilderCreated?.(builder, object);
    builtShaders.push(builder);
  };
  let shaderLoops = 0;
  const mask = new DataTexture(new Float32Array(1), 1, 1, RedFormat, FloatType);
  mask.minFilter = mask.magFilter = NearestFilter;
  const material = new NodeMaterial();
  // colorNode keeps NodeMaterial's MRT path; fragmentNode would bypass it.
  material.colorNode = vec4(0.125, 0.25, 0.375, 0.25);
  material.transparent = true;
  material.blending = NoBlending;
  material.mrtNode = mrt({ output, mask: vec4(texture(mask).r, 0, 0, 1) });
  const object = new Mesh(new PlaneGeometry(2, 2), material);
  const scene = new Scene();
  scene.add(object);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  const style = new OutlineStyle();
  const cross = new Cross4Outline();
  const dilation = new SeparableDilationOutline();
  const pipeline = new SplatFramePipeline({
    renderer,
    scene,
    camera,
    outline: cross,
    outlineStyle: style,
    invalidate() {},
  });
  const capture = new RenderTarget(1, 1, { type: HalfFloatType });
  capture.texture.colorSpace = NoColorSpace;
  let sceneTarget;
  let sceneDraws = 0;
  const intermediates = new Set();
  let dilationGraphs = 0;
  const render = renderer.render;
  renderer.render = function (drawScene, drawCamera) {
    const target = this.getRenderTarget();
    if (drawScene === scene) {
      sceneTarget = target;
      sceneDraws++;
    } else if (target !== capture) {
      check(
        target.width === capture.width && target.height === capture.height,
        'RTT must follow drawing-buffer size.',
      );
      check(
        target.texture.format === RGFormat && target.texture.type === HalfFloatType,
        'Intermediate must keep both channels in RG16F.',
      );
      check(
        !target.depthBuffer && target.samples === 0,
        'Intermediate must not allocate depth or MSAA.',
      );
      check(
        target.texture.minFilter === NearestFilter &&
          target.texture.magFilter === NearestFilter &&
          !target.texture.generateMipmaps,
        'Intermediate must not interpolate or use mipmaps.',
      );
      intermediates.add(target);
    }
    return render.call(this, drawScene, drawCamera);
  };
  const patterns = {
    zero: () => 0,
    flat: () => 0.55,
    full: () => 1,
    step: (x, _y, width) => (x < Math.floor(width / 3) ? 0.8 : 0.1),
    diagonal: (x, y, width, height) => (x / width + y / height < 0.8 ? 0.75 : 0.25),
    impulse: (x, y, width, height) =>
      x === Math.floor(width * 0.3) && y === Math.floor(height * 0.7) ? 1 : 0,
    corners: (x, y, width, height) =>
      (x < 2 && y < 4) || (x > width - 4 && y > height - 2) ? 0.9 : 0,
    fractional: (x, y) => [0.53, 0.54, 0.55, 0.56, 0.57][(x + 2 * y) % 5],
    // Near-threshold edge stripes expose changes to helper-lane reads in fwidth.
    rightEdge: (x, _y, width) => (x === width - 2 ? 0.56 : 0.5),
    bottomEdge: (_x, y, _width, height) => (y === height - 2 ? 0.56 : 0.5),
  };
  const results = [];
  try {
    for (const [cssWidth, cssHeight] of [
      [32, 24],
      [33, 25],
    ]) {
      for (const ratio of [1, 1.25, 1.5, 2]) {
        renderer.setPixelRatio(ratio);
        renderer.setSize(cssWidth, cssHeight);
        pipeline.resize();
        const width = Math.floor(cssWidth * ratio);
        const height = Math.floor(cssHeight * ratio);
        capture.setSize(width, height);
        for (const [name, pattern] of Object.entries(patterns)) {
          // Replace immutable texture dimensions; uploading different-sized data in place
          // would leave Three's existing GPU allocation at the old size.
          mask.dispose();
          const values = new Float32Array(width * height);
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              values[y * width + x] = pattern(x, y, width, height);
            }
          }
          mask.image = { data: values, width, height };
          mask.needsUpdate = true;
          for (const filter of [cross, dilation]) {
            pipeline.setOutline(filter);
            if (filter === dilation) {
              dilationGraphs++;
            }
            for (const radius of filter === dilation ? [1, 3, 8] : [0]) {
              const threshold = name === 'fractional' ? 0.56 : 0.55;
              if (filter === dilation) {
                dilation.configure({ radius, threshold });
              } else {
                cross.configure({ threshold });
              }
              style.setColor(name === 'fractional' ? '#ff8000' : '#00ffff');
              await new Promise(requestAnimationFrame);
              const before = sceneDraws;
              renderer.info.reset();
              renderer.setRenderTarget(capture);
              pipeline.render();
              for (const builder of builtShaders.splice(0)) {
                const shader = builder.fragmentShader;
                const loops = [...shader.matchAll(/for\s*\([^\n]*\)\s*\{([^{}]*)\}/g)];
                if (loops.length > 0) {
                  check(
                    (shader.match(/\btextureDimensions\(/g) ?? []).length === 1,
                    'Each dilation pass must measure its shared grid once.',
                  );
                  check(
                    (shader.match(/\bfloor\(/g) ?? []).length === 1,
                    'Each dilation pass must compute its shared pixel coordinates once.',
                  );
                }
                for (const loop of loops) {
                  check(
                    !/textureDimensions|floor|vec2<f32>/.test(loop[1]),
                    'Dilation loop must not recompute its grid or convert coordinates to floats.',
                  );
                  check(
                    (loop[1].match(/\bclamp\(/g) ?? []).length === 1,
                    'Dilation loop must clamp only its moving axis.',
                  );
                  shaderLoops++;
                }
              }
              check(sceneDraws === before + 1, 'Each graph must render the scene once.');
              check(
                renderer.info.render.drawCalls === (filter === dilation ? 3 : 2),
                `Unexpected draw budget for ${filter.kind}: ${renderer.info.render.drawCalls}.`,
              );
              const result = await checkComposite(renderer, sceneTarget, capture, {
                ...filter.parameters,
                color: [...new Color(style.color).toArray(), 1],
              });
              if (name === 'zero' || name === 'flat' || name === 'full') {
                check(result.edges === 0, 'Constant fields must not create an outline.');
              }
              results.push({ name, filter: filter.kind, radius, ratio, width, height, ...result });
            }
          }
        }
      }
    }
    check(intermediates.size === dilationGraphs, 'Changing radius must reuse the active RTT.');
    check(shaderLoops > 0, 'Generated dilation shaders must be checked.');
    return {
      cases: results.length,
      maxError: Math.max(...results.map((result) => result.error)),
      intermediateTargets: intermediates.size,
      sceneDraws,
      shaderLoops,
    };
  } finally {
    renderer.render = render;
    renderer.setRenderTarget(null);
    await pipeline.dispose();
    capture.dispose();
    mask.dispose();
    material.dispose();
    object.geometry.dispose();
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = original.colorSpace;
    renderer.toneMapping = original.toneMapping;
    renderer.info.autoReset = original.autoReset;
    renderer.debug.onNodeBuilderCreated = original.onNodeBuilderCreated;
    check(
      renderer.info.memory.renderTargets === targetCount,
      'Repeated swaps must release all render targets.',
    );
  }
}
