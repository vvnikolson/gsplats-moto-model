import {
  Mesh,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  StorageBufferAttribute,
  WebGPURenderer,
} from 'three/webgpu';
import { Fn, storage } from 'three/tsl';
import { SplatFramePipeline } from '../src/engine/pipeline/SplatFramePipeline.ts';
import { Cross4Outline } from '../src/engine/outline/filters/Cross4Outline.ts';
import { SeparableDilationOutline } from '../src/engine/outline/filters/SeparableDilationOutline.ts';
import { OutlineStyle } from '../src/engine/outline/OutlineStyle.ts';
import { PyramidDoGOutline } from '../src/engine/outline/filters/PyramidDoGOutline.ts';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/** Checks the stock Inspector on a WebGPU device with timestamp support. */
export async function runInspectorChecks() {
  const renderer = new WebGPURenderer({ antialias: false });
  const errors = [];
  renderer.onError = (error) => errors.push(error.message);
  const geometry = new PlaneGeometry();
  const material = new MeshBasicNodeMaterial({ color: 0xff0000 });
  const scene = new Scene();
  scene.add(new Mesh(geometry, material));
  const camera = new PerspectiveCamera(50, 1, 0.01, 10);
  camera.position.z = 3;
  const values = storage(new StorageBufferAttribute(new Uint32Array(1), 1), 'uint', 1);
  const compute = Fn(() => {
    values.element(0).assign(1);
  })()
    .compute(1)
    .setName('Inspector smoke compute');
  let pipeline;
  let inspector;
  try {
    await renderer.init();
    if (!renderer.hasFeature('timestamp-query')) {
      return { skipped: 'Inspector GPU checks require timestamp-query.' };
    }
    renderer.setSize(64, 64);
    document.body.appendChild(renderer.domElement);
    const { Inspector } = await import('three/addons/inspector/Inspector.js');
    inspector = new Inspector();
    renderer.inspector = inspector;
    pipeline = new SplatFramePipeline({
      renderer,

      scene,
      camera,
      outline: new Cross4Outline(),
      outlineComposition: new OutlineStyle(),
      invalidate() {},
    });

    async function capture(expectedDraws, expectedNames) {
      let resolve;
      let reject;
      const sample = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      });
      const timeout = setTimeout(
        () => reject(new Error('Inspector did not resolve pass timings.')),
        10000,
      );
      try {
        await renderer.setAnimationLoop(() => {
          try {
            void renderer.compute(compute);
            pipeline.render();
            const rows = [...inspector.domElement.querySelectorAll('.list-item-row')].map((row) =>
              [...row.querySelectorAll('.list-item-cell')].map((cell) => cell.textContent),
            );
            const passes = expectedNames.map((name) => rows.find((row) => row[0] === name));
            if (passes.some((row) => !row)) {
              return;
            }
            check(
              renderer.info.render.drawCalls === expectedDraws,
              'Inspector must not add scene draws.',
            );
            for (const row of passes) {
              check(
                Number.isFinite(Number.parseFloat(row[1])),
                `Missing CPU timing for ${row[0]}.`,
              );
              check(
                Number.isFinite(Number.parseFloat(row[2])),
                `Missing GPU timing for ${row[0]}.`,
              );
            }
            resolve(passes);
          } catch (error) {
            reject(error);
          }
        });
        return await sample;
      } finally {
        clearTimeout(timeout);
        await renderer.setAnimationLoop(null);
      }
    }

    const names = [
      'Frame Stats',
      'Splats MRT',
      'Render Pipeline',
      'Inspector smoke compute [ Compute ]',
    ];
    const cross4 = await capture(2, names);
    pipeline.setOutline(new SeparableDilationOutline());
    const dilation = await capture(3, [...names, 'Outline dilation horizontal [ RTT ]']);
    pipeline.setOutline(new PyramidDoGOutline());
    const pyramid = await capture(7, [
      ...names,
      'OutlineDoGMask [ RTT ]',
      'OutlineDoGDown1 [ RTT ]',
      'OutlineDoGDown2 [ RTT ]',
      'OutlineDoGNear [ RTT ]',
      'OutlineDoGFar [ RTT ]',
    ]);
    check(errors.length === 0, `GPU errors: ${errors.join('; ')}`);
    return { cross4, dilation, pyramid };
  } finally {
    if (renderer.hasInitialized()) {
      await renderer.setAnimationLoop(null);
    }
    await pipeline?.dispose();
    geometry.dispose();
    material.dispose();
    compute.dispose();
    if (renderer.hasInitialized()) {
      await renderer.dispose();
    }
    renderer.domElement.remove();
    check(!inspector?.domElement.isConnected, 'Renderer disposal must remove the Inspector UI.');
  }
}
