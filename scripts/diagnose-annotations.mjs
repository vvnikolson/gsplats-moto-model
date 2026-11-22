import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SPZLoader } from 'three/addons/loaders/SPZLoader.js';
import { PerspectiveCamera, Sphere, Vector3, WebGPUCoordinateSystem } from 'three/webgpu';
import { AnnotationSystem } from '../src/engine/annotations/AnnotationSystem.ts';
import { AssemblyLoader } from '../src/engine/splats/AssemblyLoader.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import { AnnotationPresentation } from '../src/ui/annotations/AnnotationPresentation.ts';
import { DEFAULT_ANNOTATION_PARAMETERS } from '../src/ui/annotations/AnnotationSettings.ts';

// Optional local-model check: the SPZ files are deliberately not part of the unit suite.
const manifest = {
  parts: [
    'body.spz',
    'Case.spz',
    'Crash_bars.spz',
    'Exhaust_pipe.spz',
    'Rear_brake_pedal.spz',
    'Right_footpeg.spz',
    'Right_mirror.spz',
    'Right_pass_footpeg.spz',
  ].map((name) => ({
    key: name.slice(0, -4).toLowerCase(),
    url: new URL(`../public/models/moto/${name}`, import.meta.url).href,
    interactive: name !== 'body.spz',
  })),
  rootTransform: { rotation: [Math.PI, 0, 0] },
};
const started = performance.now();
const compiled = await new AssemblyLoader({
  async load(url) {
    const bytes = await readFile(new URL(url));
    const geometry = await new SPZLoader().parse(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    );
    assert.ok(geometry, `Cannot decode ${url}`);
    return geometry;
  },
}).load(manifest, new AbortController().signal);
const loadAndCompileMs = performance.now() - started;
const camera = new PerspectiveCamera(50, 1, 0.01, 100);
camera.coordinateSystem = WebGPUCoordinateSystem;
const assembly = new SplatAssembly(compiled, camera);
const annotations = new AnnotationSystem(camera, console.error);

try {
  const bounds = assembly.getWorldBounds(new Sphere());
  const now = () => performance.now();
  let rays = 0,
    preparations = 0,
    time = 0,
    maxRays = 0;
  const samples = [],
    cases = [];
  let pick;
  const countRay = (ndc) => {
    rays++;
    return pick(ndc);
  };
  annotations.setTarget({
    data: compiled.annotations,
    object: assembly.object,
    preparePick: () => {
      preparations++;
      pick = assembly.preparePick();
      return countRay;
    },
  });
  let snapshot;
  annotations.onAnnotations((value) => (snapshot = value));
  const sizes = manifest.parts
    .filter((part) => part.interactive)
    .map(({ key }) => ({ partKey: key, width: 160, height: 32 }));
  for (const viewport of [
    { width: 1280, height: 960, obstacles: [] },
    { width: 360, height: 640, obstacles: [] },
  ]) {
    camera.aspect = viewport.width / viewport.height;
    camera.updateProjectionMatrix();
    const presentation = new AnnotationPresentation();
    for (let angle = 0; angle < 360; angle += 30) {
      const a = (angle * Math.PI) / 180;
      camera.position
        .copy(bounds.center)
        .add(
          new Vector3(Math.cos(a), 0.15, Math.sin(a))
            .normalize()
            .multiplyScalar(bounds.radius * 2.8),
        );
      camera.lookAt(bounds.center);
      camera.updateMatrixWorld();
      let ticks = 0;
      do {
        rays = 0;
        preparations = 0;
        const before = performance.now();
        annotations.observe((time += 50), now);
        samples.push(performance.now() - before);
        maxRays = Math.max(maxRays, rays);
        assert.ok(rays <= 32, 'Sampling budget exceeded');
        assert.equal(preparations, Number(rays > 0), 'Expected one preparation per ray batch');
        assert.ok(++ticks <= 20, 'Sampling did not settle');
      } while (annotations.nextUpdateAt !== null);
      assert.ok(
        snapshot.parts.some(
          (part) =>
            part.partKey === 'crash_bars' &&
            part.regions.some((region) => region.visibility >= 0.5),
        ),
        `Crash bars hidden at ${angle}, width ${viewport.width}`,
      );
      assert.ok(
        Object.isFrozen(snapshot) &&
          Object.isFrozen(snapshot.parts) &&
          Object.isFrozen(snapshot.coverage),
      );
      for (const point of snapshot.coverage.flat()) {
        assert.ok(
          Number.isFinite(point.x) &&
            point.x >= 0 &&
            point.x <= 1 &&
            Number.isFinite(point.y) &&
            point.y >= 0 &&
            point.y <= 1,
        );
      }
      const input = {
        parameters: DEFAULT_ANNOTATION_PARAMETERS,
        snapshot,
        viewport,
        sizes,
        selected: 'crash_bars',
        allowedParts: null,
        blurEnabled: true,
        reducedMotion: false,
      };
      let result,
        frames = 0;
      const uiStart = performance.now();
      do {
        result = presentation.advance((time += 8), input);
        for (const pin of result.pins) {
          const length = Math.hypot(pin.leaderX, pin.leaderY);
          assert.ok(length >= 8 - 1e-6 && length <= 120 + 1e-6);
        }
        assert.ok(++frames < 200, 'UI did not settle');
      } while (result.animating);
      const placements = result.pins;
      const uiMs = performance.now() - uiStart;
      // Selected is placed before every other label, whenever its own rectangle fits.
      if (placements.length) {
        assert.ok(placements.some((pin) => pin.partKey === 'crash_bars'));
      }
      cases.push({
        width: viewport.width,
        angle,
        annotations: snapshot.parts.length,
        placements: placements.length,
        presentationCpuPerFrameMs: uiMs / frames,
      });
    }
  }
  samples.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        passed: true,
        splats: compiled.splatCount,
        coverageBlocks: compiled.annotations.coverage.length,
        loadAndCompileMs,
        maxRaysPerObservation: maxRays,
        observationCpuP95Ms: samples[Math.floor(samples.length * 0.95)],
        cases,
      },
      null,
      2,
    ),
  );
} finally {
  annotations.dispose();
  assembly.dispose();
}
