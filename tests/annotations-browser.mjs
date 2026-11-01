import '../src/main.ts';
import { createApp, h, nextTick, shallowRef, vaporInteropPlugin } from 'vue';
import { PerspectiveCamera, Sphere, Vector3, WebGPUCoordinateSystem } from 'three/webgpu';
import { motoAssembly } from '../src/assemblies/moto.ts';
import { AssemblyLoader, SPZGeometrySource } from '../src/viewer/AssemblyLoader.ts';
import { SplatAssembly } from '../src/viewer/SplatAssembly.ts';
import PartAnnotations from '../src/components/PartAnnotations.vue';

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
const pin = (partKey, depth) => ({ partKey, u: 0.5, v: 0.5, depth });
const envelope = [
  { x: 0.45, y: 0.45 },
  { x: 0.55, y: 0.45 },
  { x: 0.55, y: 0.55 },
  { x: 0.45, y: 0.55 },
];

function verifyLeaders(host, snapshot) {
  const origin = host.getBoundingClientRect();
  let checked = 0;
  for (const observation of snapshot.annotations) {
    const root = host.querySelector(`.spatial-pin[data-part="${observation.partKey}"]`);
    const button = root?.querySelector('button:not(:disabled)');
    if (!button) {
      continue;
    }
    const transform = new DOMMatrix(root.style.transform);
    check(
      Math.abs(transform.m41 - observation.u * host.clientWidth) < 0.01 &&
        Math.abs(transform.m42 - observation.v * host.clientHeight) < 0.01,
      'Anchor projection differs from the rendered pose.',
    );
    const line = root.querySelector('line');
    const x = origin.left + transform.m41 + line.x2.baseVal.value;
    const y = origin.top + transform.m42 + line.y2.baseVal.value;
    const rect = button.getBoundingClientRect();
    check(
      x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1,
      'Leader misses the capsule.',
    );
    check(
      Math.min(
        Math.abs(x - rect.left),
        Math.abs(x - rect.right),
        Math.abs(y - rect.top),
        Math.abs(y - rect.bottom),
      ) < 1,
      'Leader ends inside the text.',
    );
    check(
      Math.hypot(line.x2.baseVal.value, line.y2.baseVal.value) > 12,
      'Leader is hidden under its capsule.',
    );
    check(
      getComputedStyle(root).filter === 'none' && rect.height === 32,
      'Text is blurred or scaled.',
    );
    checked++;
  }
  return checked;
}

async function checkComponent() {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:10';
  document.body.append(host);
  const viewport = shallowRef({
    width: Math.min(800, innerWidth),
    height: Math.min(600, innerHeight),
    obstacles: [],
  });
  host.style.width = `${viewport.value.width}px`;
  host.style.height = `${viewport.value.height}px`;
  const parts = shallowRef([
    { key: 'front', label: 'Front label' },
    { key: 'back', label: 'Back label' },
  ]);
  const snapshot = shallowRef({ annotations: [pin('front', 0.1), pin('back', 0.9)], envelope });
  const hovered = shallowRef(null);
  const hovers = [],
    activations = [];
  const app = createApp({
    setup: () => () =>
      h(PartAnnotations, {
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
  try {
    app.mount(host);
    const button = (key) => host.querySelector(`button[data-part="${key}"]`);
    const group = (key) => host.querySelector(`.spatial-pin[data-part="${key}"]`);
    await waitFor(() => button('front') && button('back'), 'Synthetic callouts did not mount.');
    await frame();
    await frame();
    check(verifyLeaders(host, snapshot.value) === 2, 'Synthetic leaders were not checked.');
    const front = button('front');
    check(
      Number(group('front').style.zIndex) > Number(group('back').style.zIndex),
      'Depth order is reversed.',
    );
    const firstBox = front.getBoundingClientRect(),
      secondBox = button('back').getBoundingClientRect();
    check(
      firstBox.right <= secondBox.left ||
        secondBox.right <= firstBox.left ||
        firstBox.bottom <= secondBox.top ||
        secondBox.bottom <= firstBox.top,
      'Callout capsules overlap.',
    );
    parts.value = [{ key: 'front', label: 'Renamed front label' }, parts.value[1]];
    await nextTick();
    check(
      button('front') === front && front.textContent.trim() === 'Renamed front label',
      'Metadata replacement lost the keyed button.',
    );
    await frame();
    const transform = group('front').style.transform;
    front.focus();
    front.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    check(
      hovers.at(-1) === 'front' && group('front').style.transform === transform,
      'Hover changes geometry or misses its adapter.',
    );
    snapshot.value = { annotations: [pin('back', 0.9)], envelope };
    await nextTick();
    check(
      front.disabled && document.activeElement !== front && hovers.at(-1) === null,
      'Leaving callout retained interaction.',
    );
    front.click();
    check(activations.length === 0, 'Leaving callout activated.');
    // Re-enter during leave: the transition must restore the existing node's disabled state.
    snapshot.value = { annotations: [pin('front', 0.1), pin('back', 0.9)], envelope };
    await nextTick();
    check(
      button('front') === front && !front.disabled,
      'Cancelled leave did not restore the keyed button.',
    );
    front.click();
    check(activations.at(-1) === 'front', 'Restored callout did not activate.');
    await frame();
    await frame();
    const originalRect = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'getBoundingClientRect',
    ).value;
    let cameraLayoutReads = 0;
    Element.prototype.getBoundingClientRect = function (...args) {
      if (host.contains(this)) {
        cameraLayoutReads++;
      }
      return Reflect.apply(originalRect, this, args);
    };
    try {
      for (let index = 0; index < 20; index++) {
        snapshot.value = {
          annotations: [{ ...pin('front', 0.1), u: 0.5 + index / 10000 }, pin('back', 0.9)],
          envelope,
        };
        await nextTick();
      }
      check(
        cameraLayoutReads === 0,
        `Camera updates read overlay layout ${cameraLayoutReads} times.`,
      );
    } finally {
      Element.prototype.getBoundingClientRect = originalRect;
    }
    viewport.value = { ...viewport.value, width: 360 };
    host.style.width = '360px';
    await nextTick();
    check(
      Math.abs(new DOMMatrix(group('back').style.transform).m41 - 180) < 0.01,
      'Viewport resize did not update anchors.',
    );
    parts.value = [];
    await nextTick();
    await waitFor(() => !host.querySelector('button'), 'Removed metadata retained buttons.');
    return { cameraLayoutReads };
  } finally {
    app.unmount();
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
  const assembly = new SplatAssembly(compiled, camera);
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
        observed = assembly.observeAnnotations((time += 50));
        check(++ticks <= 20, 'Real assembly did not finish sampling.');
      } while (observed.nextUpdateAt !== null);
      const crash = observed.snapshot.annotations.find((part) => part.partKey === 'crash_bars');
      check(crash, `Crash bars disappeared at angle ${angle}.`);
      check(
        observed.snapshot.envelope.every(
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
    return { angles, loadAndCompileMs, coverageBlocks: compiled.annotationCoverageCount };
  } finally {
    assembly.dispose();
  }
}

async function run() {
  const originalObserve = Object.getOwnPropertyDescriptor(
    SplatAssembly.prototype,
    'observeAnnotations',
  ).value;
  const originalPick = Object.getOwnPropertyDescriptor(SplatAssembly.prototype, 'pick').value;
  let active = false,
    rays = 0,
    observations = 0;
  let latest = { annotations: [], envelope: [] };
  const samples = [];
  SplatAssembly.prototype.pick = function (...args) {
    if (active) {
      rays++;
    }
    return Reflect.apply(originalPick, this, args);
  };
  SplatAssembly.prototype.observeAnnotations = function (...args) {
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
    const workspace = document.querySelector('.workspace');
    workspace.style.display = 'none';
    await waitFor(
      () => !viewer.querySelector('button.part-annotation'),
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
    return {
      passed: true,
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
    SplatAssembly.prototype.observeAnnotations = originalObserve;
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
