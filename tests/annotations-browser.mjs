import '../src/main.ts';
import { createApp, h, nextTick, shallowRef, vaporInteropPlugin } from 'vue';
import { PerspectiveCamera, Sphere, Vector3, WebGPUCoordinateSystem } from 'three/webgpu';
import { motoAssembly } from '../src/assemblies/moto.ts';
import { AssemblyLoader, SPZGeometrySource } from '../src/engine/splats/AssemblyLoader.ts';
import { AnnotationSensor } from '../src/engine/annotations/AnnotationSensor.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import { AnnotationPresentation } from '../src/ui/annotations/AnnotationPresentation.ts';
import { AnnotationDriver } from '../src/ui/annotations/AnnotationDriver.ts';
import { AnnotationSettings } from '../src/ui/annotations/AnnotationSettings.ts';
import PartAnnotations from '../src/ui/annotations/AnnotationsOverlay.vue';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}
const frame = () => new Promise(requestAnimationFrame);
async function waitFor(condition, message) {
  const deadline = performance.now() + 30000;
  while (!condition()) {
    check(performance.now() < deadline, message);
    await frame();
  }
}
const region = (regionId = 0, visibility = 1, depth = 0.1, u = 0.5) => ({
  regionId,
  visibility,
  depth,
  u,
  v: 0.5,
  cameraDistance: 2,
});
function verifyLeaders(host, snapshot) {
  const origin = host.getBoundingClientRect();
  let checked = 0;
  for (const root of host.querySelectorAll('.spatial-pin')) {
    const button = root.querySelector('button:not(:disabled)');
    if (!button) {
      continue;
    }
    const observed = snapshot.parts
      .find((part) => part.partKey === root.dataset.part)
      ?.regions.find((region) => region.regionId === Number(root.dataset.region));
    check(observed, 'Rendered region is absent from the current raw snapshot.');
    const transform = new DOMMatrix(root.style.transform);
    check(
      Math.abs(transform.m41 - observed.u * host.clientWidth) < 0.01 &&
        Math.abs(transform.m42 - observed.v * host.clientHeight) < 0.01,
      'Anchor differs from the rendered camera.',
    );
    const line = root.querySelector('line');
    const lx = line.x2.baseVal.value,
      ly = line.y2.baseVal.value;
    const length = Math.hypot(lx, ly);
    check(length >= 7.99999 && length <= 120.00001, 'Line is outside its visible length limits.');
    const x = origin.left + transform.m41 + lx,
      y = origin.top + transform.m42 + ly;
    const rect = button.getBoundingClientRect();
    check(
      x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1,
      'Leader misses its scaled capsule: ' +
        JSON.stringify({
          key: root.dataset.part,
          x,
          y,
          rect: rect.toJSON(),
          offset: root.querySelector('.pin-offset').style.transform,
        }),
    );
    check(
      Math.min(
        Math.abs(x - rect.left),
        Math.abs(x - rect.right),
        Math.abs(y - rect.top),
        Math.abs(y - rect.bottom),
      ) <= 7,
      'Leader ends inside the label: ' +
        JSON.stringify({ key: root.dataset.part, lx, ly, x, y, rect: rect.toJSON() }),
    );
    checked++;
  }
  return checked;
}
async function checkComponent() {
  const host = document.createElement('div');
  const width = Math.min(800, innerWidth),
    height = Math.min(600, innerHeight);
  host.style.cssText =
    'position:fixed;left:0;top:0;pointer-events:none;z-index:10;width:' +
    width +
    'px;height:' +
    height +
    'px';
  document.body.append(host);
  const viewport = shallowRef({ width, height, obstacles: [] });
  const parts = shallowRef([
    { key: 'front', label: 'Front label' },
    { key: 'back', label: 'Back label' },
  ]);
  let sourceId = crypto.randomUUID();
  const raw = (front = region(), back = region(0, 1, 0.9)) => ({
    sourceId,
    parts: [
      { partKey: 'front', regions: [front] },
      { partKey: 'back', regions: [back] },
    ],
    coverage: [],
    modelCenter: { x: 0.5, y: 0.5 },
  });
  const snapshot = shallowRef(raw()),
    hovered = shallowRef(null);
  const settings = new AnnotationSettings();
  const hovers = [],
    activations = [];
  const NativeResizeObserver = window.ResizeObserver;
  const measurements = [];
  // Observe the real DOM, but retain callbacks so retired-node delivery can be tested explicitly.
  window.ResizeObserver = class {
    nodes = new Set();
    observations = 0;
    constructor(callback) {
      this.deliver = (entries) => callback(entries, this);
      this.native = new NativeResizeObserver(this.deliver);
      measurements.push(this);
    }
    observe(element, options) {
      this.nodes.add(element);
      this.observations++;
      this.native.observe(element, options);
    }
    unobserve(element) {
      this.nodes.delete(element);
      this.native.unobserve(element);
    }
    disconnect() {
      this.nodes.clear();
      this.native.disconnect();
    }
  };
  const app = createApp({
    setup: () => () =>
      h(PartAnnotations, {
        settings,
        parts: parts.value,
        snapshot: snapshot.value,
        viewport: viewport.value,
        hovered: hovered.value,
        selected: null,
        onHoverChange: (key) => {
          hovers.push(key);
          hovered.value = key;
        },
        onActivate: (key) => activations.push(key),
      }),
  }).use(vaporInteropPlugin);
  let cameraLayoutReads = 0;
  try {
    app.mount(host);
    const button = (key) => host.querySelector('button[data-part="' + key + '"]');
    const group = (key) => host.querySelector('.spatial-pin[data-part="' + key + '"]');
    await waitFor(
      () =>
        button('front') && !button('front').disabled && button('back') && !button('back').disabled,
      'Synthetic pins did not enter.',
    );
    check(measurements.length === 1, 'Labels created more than one observer.');
    const measurement = measurements[0];
    check(measurement.nodes.size === 2, 'Initial refs were not connected at mount.');
    const initialObservations = measurement.observations;
    for (let i = 0; i < 12; i++) {
      await frame();
    }
    check(verifyLeaders(host, snapshot.value) === 2, 'Synthetic leaders were not checked.');
    check(
      Number(group('front').style.zIndex) > Number(group('back').style.zIndex),
      'Depth order is reversed.',
    );
    check(
      parseFloat(group('back').style.filter.slice(5)) >
        parseFloat(group('front').style.filter.slice(5)),
      'Depth blur is missing.',
    );

    // Dispatch synchronously after publication, while the keyed DOM still represents the old frame.
    const publishAndDispatch = async (change) => {
      const previousButton = button('front');
      const update = Object.getOwnPropertyDescriptor(AnnotationDriver.prototype, 'update').value;
      let dispatched = false;
      AnnotationDriver.prototype.update = function (...args) {
        const result = Reflect.apply(update, this, args);
        if (!dispatched) {
          dispatched = true;
          check(
            previousButton.isConnected,
            'The pre-patch event did not exercise a connected button.',
          );
          previousButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          previousButton.dispatchEvent(new PointerEvent('pointerenter'));
          previousButton.dispatchEvent(new PointerEvent('pointerleave'));
        }
        return result;
      };
      try {
        change();
        await nextTick();
        check(dispatched, 'The publication did not run.');
      } finally {
        AnnotationDriver.prototype.update = update;
      }
    };
    const beforeRepublish = activations.length;
    await publishAndDispatch(() => settings.configure({ ...settings.parameters, depthBlur: 4 }));
    check(
      activations.length === beforeRepublish + 1,
      'A fresh DTO rejected an interactive part before DOM patch.',
    );
    settings.configure({ ...settings.parameters, transitionDuration: 0 });
    await nextTick();
    const beforeSourceChange = activations.length;
    await publishAndDispatch(() => {
      sourceId = crypto.randomUUID();
      snapshot.value = raw();
    });
    check(
      activations.length === beforeSourceChange && hovers.at(-1) === null,
      'The connected old-source button affected the new source before DOM patch.',
    );
    settings.reset();
    await nextTick();

    const front = button('front');
    parts.value = [{ key: 'front', label: 'Renamed front label' }, parts.value[1]];
    await nextTick();
    check(
      button('front') === front && front.textContent.trim() === 'Renamed front label',
      'Metadata replacement lost the keyed button.',
    );
    check(
      measurement.observations === initialObservations,
      'Metadata replacement re-observed existing nodes.',
    );
    for (let i = 0; i < 10; i++) {
      await frame();
    }
    front.focus();
    front.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    check(hovers.at(-1) === 'front', 'Hover adapter missed the part.');
    snapshot.value = raw(region(0, 0.25));
    await nextTick();
    check(
      (!front.isConnected || front.disabled) &&
        document.activeElement !== front &&
        hovers.at(-1) === null,
      'Ineligible region retained interaction.',
    );
    const beforeFadingClick = activations.length;
    front.click();
    check(activations.length === beforeFadingClick, 'Fading callout activated.');
    snapshot.value = raw();
    await nextTick();
    await waitFor(
      () => button('front') && !button('front').disabled,
      'Region recovery did not restore interaction.',
    );
    const heldButton = button('front');
    const heldGroup = group('front');
    snapshot.value = {
      ...raw(),
      parts: [
        { partKey: 'front', regions: [region(0, 0.25), region(1)] },
        { partKey: 'back', regions: [region(0, 1, 0.9)] },
      ],
    };
    await waitFor(
      () => group('front')?.dataset.region === '1' && !button('front').disabled,
      'Region handover did not finish.',
    );
    check(
      button('front') === heldButton && group('front') === heldGroup,
      'Region handover replaced the part DOM.',
    );
    button('front').click();
    check(activations.at(-1) === 'front', 'Recovered pin did not activate.');
    const retired = button('front');
    retired.focus();
    retired.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    sourceId = crypto.randomUUID();
    snapshot.value = raw();
    await nextTick();
    check(
      !retired.isConnected && document.activeElement !== retired && hovers.at(-1) === null,
      'Source replacement retained old focus or hover.',
    );
    await waitFor(() => button('front') && !button('front').disabled, 'New source did not enter.');
    const activated = activations.length;
    button('front').dispatchEvent(new PointerEvent('pointerenter'));
    retired.dispatchEvent(new PointerEvent('pointerleave'));
    check(hovers.at(-1) === 'front', 'Retired source cleared new hover.');
    retired.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    check(activations.length === activated, 'Retired source activated a reused part key.');
    retired.dispatchEvent(new PointerEvent('pointerenter'));
    button('front').dispatchEvent(new PointerEvent('pointerleave'));
    check(hovers.at(-1) === null, 'Retired source retained hover.');
    parts.value = [{ key: 'front', label: 'iiiii' }, parts.value[1]];
    const naturalWidth = () =>
      host.querySelector('[data-measure-part="front"]').getBoundingClientRect().width;
    await waitFor(
      () => Math.abs(parseFloat(button('front').style.width) - naturalWidth()) < 0.01,
      'Text changes did not update measured width.',
    );
    const previousWidth = naturalWidth();
    host.style.setProperty('--sans', 'monospace');
    await waitFor(
      () =>
        Math.abs(naturalWidth() - previousWidth) > 1 &&
        Math.abs(parseFloat(button('front').style.width) - naturalWidth()) < 0.01,
      'A font change did not update label measurement.',
    );
    const originalRect = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'getBoundingClientRect',
    ).value;
    Element.prototype.getBoundingClientRect = function (...args) {
      if (host.contains(this)) {
        cameraLayoutReads++;
      }
      return Reflect.apply(originalRect, this, args);
    };
    try {
      for (let i = 0; i < 20; i++) {
        snapshot.value = raw(region(0, 1, 0.1, 0.5 + i / 10000));
        await nextTick();
      }
      check(cameraLayoutReads === 0, 'Camera updates force DOM geometry reads.');
      check(
        measurement.observations === initialObservations,
        'Camera updates re-observed measurement nodes.',
      );
    } finally {
      Element.prototype.getBoundingClientRect = originalRect;
    }
    settings.configure({ ...settings.parameters, maxStemLength: 60, stemLength: 60 });
    for (let i = 0; i < 20; i++) {
      await frame();
      for (const line of host.querySelectorAll('line')) {
        check(
          Math.hypot(line.x2.baseVal.value, line.y2.baseVal.value) <= 60.00001,
          'Live cap was exceeded.',
        );
      }
    }
    viewport.value = { ...viewport.value, width: 360 };
    host.style.width = '360px';
    await nextTick();
    check(
      Math.abs(new DOMMatrix(group('back').style.transform).m41 - 180) < 0.01,
      'Viewport resize did not update projection.',
    );
    const retiredMeasurement = host.querySelector('[data-measure-part="front"]');
    const retiredButton = button('front');
    parts.value = [];
    await nextTick();
    check(!host.querySelector('button'), 'Removed metadata retained buttons.');
    check(measurement.nodes.size === 0, 'Removed refs retained observer registrations.');
    parts.value = [{ key: 'front', label: 'New' }];
    await nextTick();
    measurement.deliver([{ target: retiredMeasurement, borderBoxSize: [{ inlineSize: 999 }] }]);
    await waitFor(
      () => button('front') && !button('front').disabled,
      'Reinserted label did not enter.',
    );
    check(
      parseFloat(button('front').style.width) < 160,
      'Retired measurement overwrote the new width.',
    );
    const beforeRetiredEvents = activations.length;
    button('front').dispatchEvent(new PointerEvent('pointerenter'));
    retiredButton.dispatchEvent(new PointerEvent('pointerleave'));
    retiredButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    check(
      hovers.at(-1) === 'front' && activations.length === beforeRetiredEvents,
      'Removed part events affected a reinserted part of the same source.',
    );
    return { cameraLayoutReads, stableRegionDom: true, measurementLifecycle: true };
  } finally {
    app.unmount();
    check(
      measurements.every((measurement) => measurement.nodes.size === 0),
      'Unmount retained measured nodes.',
    );
    for (const measurement of measurements) {
      measurement.deliver([{ target: host, borderBoxSize: [{ inlineSize: 999 }] }]);
    }
    window.ResizeObserver = NativeResizeObserver;
    host.remove();
  }
}

async function checkRealAngles() {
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
    const angles = [];
    let time = 0;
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
      angles.push(angle);
    }
    return { angles, loadAndCompileMs, coverageBlocks: compiled.annotations.coverageCount };
  } finally {
    assembly.dispose();
  }
}

async function run() {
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
    const component = await checkComponent();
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
      [...document.querySelectorAll('.parts button')].some(
        (button) =>
          button.textContent.trim() === key && button.getAttribute('aria-pressed') === 'true',
      ),
      'List and pin selection diverged.',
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
    const real = await checkRealAngles();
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
      ...component,
      ...real,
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

const output = document.querySelector('#result');
try {
  output.textContent = JSON.stringify(await run(), null, 2);
  output.dataset.status = 'passed';
  document.title = 'Annotations PASS';
} catch (error) {
  output.textContent = String(error?.stack ?? error);
  output.dataset.status = 'failed';
  document.title = 'Annotations FAIL';
  console.error(error);
}
output.hidden = false;
