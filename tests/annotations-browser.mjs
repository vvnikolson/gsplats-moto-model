import { check, frame, waitFor, verifyLeaders } from './annotation-browser-checks.mjs';
import { nextTick } from 'vue';
import { PerspectiveCamera, Sphere, Vector3, WebGPUCoordinateSystem } from 'three/webgpu';
import { motoAssembly } from '../src/assemblies/moto.ts';
import { AssemblyLoader, SPZGeometrySource } from '../src/engine/splats/AssemblyLoader.ts';
import { AnnotationSensor } from '../src/engine/annotations/AnnotationSensor.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import { AnnotationPresentation } from '../src/ui/annotations/AnnotationPresentation.ts';
import { AnnotationSettings } from '../src/ui/annotations/AnnotationSettings.ts';

export async function checkRealAngles() {
  const started = performance.now();
  const compiled = await new AssemblyLoader(new SPZGeometrySource()).load(
    motoAssembly,
    new AbortController().signal,
  );
  const camera = new PerspectiveCamera(50, 4 / 3, 0.01, 100);
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  const assembly = new SplatAssembly(compiled, camera, console.error, () => performance.now());
  const loadAndCompileMs = performance.now() - started;
  try {
    const bounds = assembly.getWorldBounds(new Sphere());
    const cases = [];
    let time = 0;
    for (const [width, height] of [
      [1280, 960],
      [360, 640],
    ]) {
      const viewport = { width, height, obstacles: [] };
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      let current;
      const presentation = new AnnotationPresentation({
        settings: new AnnotationSettings(),
        snapshot: () => current,
        viewport: () => viewport,
        sizes: () =>
          motoAssembly.parts
            .filter((part) => part.interactive)
            .map((part) => ({
              partKey: part.key,
              width: 160,
              height: 32,
            })),
        selected: () => 'crash_bars',
        reducedMotion: () => false,
      });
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
        let observed;
        let ticks = 0;
        do {
          observed = assembly.annotations.project((time += 50));
          check(++ticks <= 20, 'Real assembly did not finish sampling.');
        } while (observed.nextUpdateAt !== null);
        const crash = observed.snapshot.parts.find((part) => part.partKey === 'crash_bars');
        check(
          crash?.regions.some((region) => region.visibility >= 0.5),
          `Crash bars disappeared at angle ${angle}.`,
        );
        check(
          observed.snapshot.coverage
            .flat()
            .every(
              (p) =>
                Number.isFinite(p.x) &&
                Number.isFinite(p.y) &&
                p.x >= 0 &&
                p.x <= 1 &&
                p.y >= 0 &&
                p.y <= 1,
            ),
          'Envelope left normalized viewport bounds.',
        );
        current = observed.snapshot;
        let result,
          frames = 0;
        do {
          result = presentation.advance((time += 8));
          for (const pin of result.pins) {
            const length = Math.hypot(pin.leaderX, pin.leaderY);
            check(
              length >= 8 - 1e-6 && length <= 120 + 1e-6,
              `Leader length ${length} at angle ${angle}, viewport ${width}x${height}.`,
            );
          }
          check(++frames < 200, 'Real-model presentation did not settle.');
        } while (result.animating);
        check(
          !result.pins.length || result.pins.some((pin) => pin.partKey === 'crash_bars'),
          `Selected crash bars lost placement priority at ${angle}, width ${width}.`,
        );
        cases.push({ angle, width, height, placements: result.pins.length });
      }
    }
    return { cases, loadAndCompileMs, coverageBlocks: compiled.annotations.coverageCount };
  } finally {
    assembly.dispose();
  }
}

export async function runAnnotationsAcceptance() {
  const originalObserve = Object.getOwnPropertyDescriptor(
    AnnotationSensor.prototype,
    'project',
  ).value;
  const originalPick = Object.getOwnPropertyDescriptor(SplatAssembly.prototype, 'pick').value;
  let active = false,
    rays = 0,
    observations = 0;
  let latest = { parts: [], coverage: [] };
  const samples = [],
    uiSamples = [];
  const originalAdvance = Object.getOwnPropertyDescriptor(
    AnnotationPresentation.prototype,
    'advance',
  ).value;
  AnnotationPresentation.prototype.advance = function (...args) {
    const start = performance.now();
    try {
      return Reflect.apply(originalAdvance, this, args);
    } finally {
      uiSamples.push(performance.now() - start);
    }
  };
  SplatAssembly.prototype.pick = function (...args) {
    if (active) {
      rays++;
    }
    return Reflect.apply(originalPick, this, args);
  };
  AnnotationSensor.prototype.project = function (...args) {
    rays = 0;
    active = true;
    const started = performance.now();
    try {
      const result = Reflect.apply(originalObserve, this, args);
      latest = result.snapshot;
      observations++;
      samples.push({ rays, ms: performance.now() - started });
      check(rays <= 32, `One observation issued ${rays} rays.`);
      return result;
    } finally {
      active = false;
    }
  };
  try {
    await import('../src/main.ts');
    const viewer = document.querySelector('.viewer');
    await waitFor(
      () => viewer.querySelector('button.part-annotation:not(:disabled)'),
      'Real model has no callouts in the overview.',
    );
    let projectionChecks = verifyLeaders(viewer, latest);
    const first = viewer.querySelector('button.part-annotation:not(:disabled)');
    const key = first.dataset.part;
    const transforms = () =>
      [...viewer.querySelectorAll('.spatial-pin')]
        .map((pin) => `${pin.style.transform}|${pin.querySelector('.pin-offset').style.transform}`)
        .join(';');
    const geometry = transforms();
    first.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    check(
      viewer.dataset.hoveredPart === key && transforms() === geometry,
      'Pin hover missed canonical highlights or changed geometry.',
    );
    first.click();
    await nextTick();
    check(viewer.dataset.selectedPart === key, 'Pin activation missed canonical selection.');
    check(
      getComputedStyle(document.querySelector('.parts')).display === 'none',
      'Free showed the parts list.',
    );
    let quietSince = performance.now(),
      seen = observations;
    const deadline = performance.now() + 30000;
    const frameTimes = [];
    while (performance.now() - quietSince < 150) {
      frameTimes.push(await frame());
      await nextTick();
      check(performance.now() < deadline, 'Final focus pose never settled.');
      projectionChecks += verifyLeaders(viewer, latest);
      if (observations !== seen) {
        quietSince = performance.now();
        seen = observations;
      }
    }
    const settled = observations;
    for (let i = 0; i < 4; i++) {
      await frame();
    }
    check(observations === settled, 'Idle scene keeps observing.');
    let lastUi = uiSamples.length,
      quietUiSince = performance.now();
    while (performance.now() - quietUiSince < 100) {
      await frame();
      check(performance.now() < deadline, 'UI did not settle.');
      if (uiSamples.length !== lastUi) {
        lastUi = uiSamples.length;
        quietUiSince = performance.now();
      }
    }
    const beforeSettings = observations;
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyD',
        ctrlKey: true,
        shiftKey: true,
      }),
    );
    const inspector = () => document.querySelector('[data-settings-inspector]');
    await waitFor(inspector, 'The settings inspector did not open.');
    [...inspector().querySelectorAll('button')]
      .find((button) => button.textContent === 'Annotations')
      .click();
    const field = (label) =>
      [...inspector().querySelectorAll('.tp-lblv_l')]
        .find((element) => element.textContent === label)
        .closest('.tp-lblv');
    const slider = field('Preferred line').querySelector('input');
    slider.value = '80';
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 20; i++) {
      await frame();
    }
    check(observations === beforeSettings, 'Annotation slider woke the observation loop.');
    const quorum = field('Visibility quorum').querySelector('select');
    quorum.selectedIndex = 2;
    quorum.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 20; i++) {
      await frame();
    }
    check(observations === beforeSettings, 'Quorum change issued fresh rays.');
    const workspace = document.querySelector('.workspace');
    workspace.style.display = 'none';
    await waitFor(
      () => !viewer.querySelector('.spatial-pin button.part-annotation'),
      'Hidden viewport retained callouts.',
    );
    check(!viewer.dataset.hoveredPart, 'Hidden viewport retained annotation hover.');
    workspace.style.display = '';
    await waitFor(
      () => observations > settled && viewer.clientWidth > 0,
      'Restored viewport did not sample.',
    );
    // A focused model may leave no room for labels. That is allowed; CPU visibility is tested separately.

    const times = samples
      .filter((sample) => sample.rays > 0)
      .map((sample) => sample.ms)
      .sort((a, b) => a - b);
    const intervals = frameTimes
      .slice(1)
      .map((time, i) => time - frameTimes[i])
      .sort((a, b) => a - b);
    uiSamples.sort((a, b) => a - b);
    return {
      passed: true,
      presentationCpuP95Ms: uiSamples[Math.floor(uiSamples.length * 0.95)],

      projectionChecks,
      observations,
      maxRaysPerObservation: Math.max(...samples.map((sample) => sample.rays)),
      observationCpuP95Ms: times[Math.floor(times.length * 0.95)],
      focusFrameIntervalP95Ms: intervals[Math.floor(intervals.length * 0.95)],
      viewport: [innerWidth, innerHeight],
      dpr: devicePixelRatio,
    };
  } finally {
    AnnotationPresentation.prototype.advance = originalAdvance;
    AnnotationSensor.prototype.project = originalObserve;
    SplatAssembly.prototype.pick = originalPick;
  }
}

/** Exercise mode switches through the real workspace, camera and observation loop. */
export async function runRealDisplayModes() {
  const { SplatViewer } = await import('../src/engine/core/SplatViewer.ts');
  const load = Object.getOwnPropertyDescriptor(SplatViewer.prototype, 'loadAssembly').value;
  const project = Object.getOwnPropertyDescriptor(AnnotationSensor.prototype, 'project').value;
  let engine,
    latestFrame,
    observations = 0;
  SplatViewer.prototype.loadAssembly = function (...args) {
    engine = this;
    this.view.onFrame((value) => {
      latestFrame = value;
    });
    return Reflect.apply(load, this, args);
  };
  AnnotationSensor.prototype.project = function (...args) {
    observations++;
    return Reflect.apply(project, this, args);
  };
  const pin = () => document.querySelector('.spatial-pin button:not(:disabled)');
  const mode = (value) => document.querySelector(`[data-mode="${value}"]`).click();
  try {
    await import('../src/main.ts');
    await waitFor(pin, 'Real mode fixture has no overview annotations.');
    const overview = engine.view.getCameraPose();
    const key = pin().dataset.part;
    mode('contextual');
    await nextTick();
    check(!pin(), 'Contextual mode retained idle labels.');
    mode('all');
    const overviewPin = () =>
      document.querySelector(`.spatial-pin button[data-part="${key}"]:not(:disabled)`);
    await waitFor(overviewPin, 'All mode did not restore the overview label.');
    overviewPin().dispatchEvent(new PointerEvent('pointerenter'));
    mode('contextual');
    await waitFor(pin, 'Real hover did not admit an annotation.');
    check(
      pin().closest('.spatial-pin').style.filter === 'blur(0px)',
      'Real contextual hover is blurred.',
    );
    const hoveredPin = pin();
    check(hoveredPin.dataset.part === key, 'Contextual mode changed the hovered part.');
    hoveredPin.click();
    hoveredPin.dispatchEvent(new PointerEvent('pointerleave'));
    await waitFor(
      () => latestFrame?.focusedPart === key,
      'Real activation did not focus its part.',
    );
    const selectedPin = () =>
      document.querySelector(`.spatial-pin button[data-part="${key}"]:not(:disabled)`);
    await waitFor(() => engine.isInteractive, 'Real focus flight did not arrive.');
    // Keep the reached target, but make enough room for a label around a small part.
    engine.view.setCameraPose({ ...engine.view.getCameraPose(), distance: overview.distance });
    engine.navigate({ type: 'orbit', x: 0.001, y: 0 });
    await waitFor(
      () => engine.isInteractive && selectedPin(),
      'Orbit lost the selected real annotation.',
    );
    check(latestFrame.focusedPart === key, 'Orbit cleared the real part focus.');
    engine.navigate({ type: 'dolly', scale: 1.05 });
    await waitFor(
      () => engine.isInteractive && selectedPin(),
      'Zoom lost the selected real annotation.',
    );
    check(
      document.querySelector('.viewer').dataset.selectedPart === key,
      'Zoom cleared real selection.',
    );
    engine.navigate({ type: 'pan', x: 0.02, y: 0 });
    await waitFor(
      () =>
        latestFrame.focusedPart === null &&
        !document.querySelector('.viewer').dataset.selectedPart &&
        !selectedPin(),
      'Leaving the real target did not clear focus, selection and annotation together.',
    );
    mode('all');
    await waitFor(pin, 'All mode did not restore labels after pan.');
    const nextKey = pin().dataset.part;
    pin().click();
    await waitFor(
      () => latestFrame.focusedPart === nextKey,
      'Part could not be refocused after pan.',
    );
    const before = engine.view.getCameraPose();
    mode('clean');
    check(
      JSON.stringify(engine.view.getCameraPose()) === JSON.stringify(before),
      'Clean entry moved the camera.',
    );
    await nextTick();
    const paused = observations;
    check(!document.querySelector('.part-annotations'), 'Clean mode retained real annotation DOM.');
    const canvas = document.querySelector('.viewer canvas');
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, cancelable: true }));
    await waitFor(
      () => engine.view.getCameraPose().distance !== before.distance,
      'Clean mode blocked manual camera navigation.',
    );
    for (let index = 0; index < 4; index++) {
      await frame();
    }
    check(observations === paused, 'Clean navigation still ran the real annotation sensor.');
    mode('contextual');
    await waitFor(() => observations > paused, 'Clean exit did not resume sampling by deadline.');
    await nextTick();
    check(!pin() && latestFrame.focusedPart === null, 'Clean exit restored an old focus.');
    engine.view.setCameraPose(overview);
    mode('all');
    await waitFor(pin, 'All mode did not restore overview annotations.');

    mode('parts');
    const part = document.querySelector('.parts button[data-part="case"]');
    await waitFor(
      () => part.getAttribute('aria-pressed') === 'true' && engine.isInteractive,
      'Parts did not arrive at the first real part.',
    );
    const arrived = engine.view.getCameraPose();
    engine.navigate({ type: 'pan', x: 0.08, y: 0 });
    await frame();
    check(
      JSON.stringify(engine.view.getCameraPose()) === JSON.stringify(arrived),
      'Parts allowed a manual target change.',
    );
    engine.navigate({ type: 'orbit', x: 0.002, y: 0 });
    await waitFor(
      () => engine.view.getCameraPose().azimuth !== arrived.azimuth,
      'Parts blocked orbit after arrival.',
    );
    check(
      JSON.stringify(engine.view.getCameraPose().target) === JSON.stringify(arrived.target),
      'Parts orbit changed the target.',
    );
  } finally {
    SplatViewer.prototype.loadAssembly = load;
    AnnotationSensor.prototype.project = project;
  }
}
