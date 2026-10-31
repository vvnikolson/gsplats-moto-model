import '../src/main.ts';
import { createApp, h, nextTick, shallowRef, vaporInteropPlugin } from 'vue';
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
const pin = (partKey, depth, visibility = 1) => ({ partKey, u: 0.5, v: 0.5, depth, visibility });

async function checkComponent() {
  const host = document.createElement('div');
  host.style.cssText =
    'position:fixed;left:0;top:0;width:min(800px,100vw);height:min(600px,100dvh);pointer-events:none;z-index:10';
  document.body.append(host);
  const parts = shallowRef([
    { key: 'front', label: 'Front label' },
    { key: 'back', label: 'Back label' },
  ]);
  const annotations = shallowRef([pin('front', 0.1), pin('back', 0.9)]);
  const hovers = [],
    activations = [];
  const app = createApp({
    setup: () => () =>
      h(PartAnnotations, {
        parts: parts.value,
        annotations: annotations.value,
        hovered: null,
        selected: null,
        onHoverChange: (key) => hovers.push(key),
        onActivate: (key) => activations.push(key),
      }),
  }).use(vaporInteropPlugin);
  try {
    app.mount(host);
    const button = (key) => host.querySelector(`button[data-part="${key}"]`);
    const group = (key) => host.querySelector(`.spatial-pin[data-part="${key}"]`);
    await waitFor(
      () => button('front') && !button('front').disabled,
      'Synthetic pins did not measure.',
    );
    await nextTick();
    const front = button('front');
    check(
      Number(group('front').style.zIndex) > Number(group('back').style.zIndex),
      'Depth order is reversed.',
    );
    check(
      document.elementFromPoint(host.clientWidth / 2, host.clientHeight / 2) === front,
      'Near pin does not own the overlap hit.',
    );
    const background = getComputedStyle(front).backgroundColor;
    check(
      background !== 'transparent' && !background.endsWith(', 0)'),
      'Capsule background is transparent.',
    );
    const originalTransform = group('front').style.transform;
    parts.value = [{ key: 'front', label: 'Renamed front label' }, parts.value[1]];
    await nextTick();
    check(
      button('front') === front && front.textContent.trim() === 'Renamed front label',
      'Keyed metadata replacement lost the button.',
    );
    front.focus();
    front.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    check(hovers.at(-1) === 'front', 'Hover was not emitted.');
    annotations.value = [pin('front', 0.1, 0.2), pin('back', 0.9)];
    await nextTick();
    check(
      front.disabled && getComputedStyle(front).pointerEvents === 'none',
      'Occluded pin is interactive.',
    );
    check(
      document.activeElement !== front && hovers.at(-1) === null,
      'Occluded pin retained focus or hover.',
    );
    check(group('front').style.transform === originalTransform, 'Visibility moved the anchor.');
    check(
      document.elementFromPoint(host.clientWidth / 2, host.clientHeight / 2) === button('back'),
      'Disabled near pin blocks the far pin.',
    );
    check(
      front.style.opacity === '' && group('front').style.opacity === '0.2',
      'Opacity is split across the capsule and group.',
    );
    front.click();
    check(activations.length === 0, 'Disabled pin activated.');
    annotations.value = [pin('front', 0.1), pin('back', 0.9)];
    await nextTick();
    front.focus();
    front.click();
    check(activations.at(-1) === 'front', 'Restored pin did not activate.');
    host.style.width = '360px';
    await waitFor(
      () => Math.abs(new DOMMatrix(group('front').style.transform).m41 - 180) < 0.01,
      'Overlay resize did not update projection.',
    );
    annotations.value = [{ ...pin('front', 0.1), u: 1.05 }, pin('back', 0.9)];
    await nextTick();
    check(
      new DOMMatrix(group('front').style.transform).m41 > 360,
      'Off-screen anchor was clamped.',
    );
    parts.value = [];
    await nextTick();
    check(!host.querySelector('button'), 'Removed metadata retained buttons.');
  } finally {
    app.unmount();
    host.remove();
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
  let latest = [];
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
      latest = result.annotations;
      observations++;
      samples.push({ rays, ms: performance.now() - started });
      check(rays <= 32, `One observation issued ${rays} rays.`);
      return result;
    } finally {
      active = false;
    }
  };
  try {
    await checkComponent();
    await waitFor(
      () => document.querySelector('.viewer .part-annotation:not(:disabled)'),
      'Real model has no interactive pins.',
    );
    const viewer = document.querySelector('.viewer');
    const first = viewer.querySelector('.part-annotation:not(:disabled)');
    const key = first.dataset.part;
    const transforms = () =>
      [...viewer.querySelectorAll('.spatial-pin')]
        .map((pin) => `${pin.style.transform}|${pin.querySelector('.pin-offset').style.transform}`)
        .join(';');
    const geometry = transforms();
    first.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    check(viewer.dataset.hoveredPart === key, 'Pin hover missed canonical highlights.');
    check(transforms() === geometry, 'Hover moved a pin.');
    first.focus();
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
    let projectionChecks = 0;
    const frameTimes = [];
    while (performance.now() - quietSince < 120) {
      frameTimes.push(await frame());
      await nextTick();
      check(performance.now() < deadline, 'Final pose never settled.');
      const width = viewer.clientWidth,
        height = viewer.clientHeight;
      for (const observation of latest) {
        const root = viewer.querySelector(`.spatial-pin[data-part="${observation.partKey}"]`);
        if (!root) {
          continue;
        }
        const transform = new DOMMatrix(root.style.transform);
        check(
          Math.abs(transform.m41 - observation.u * width) < 0.01 &&
            Math.abs(transform.m42 - observation.v * height) < 0.01,
          `DOM projection mismatch ${observation.partKey}: actual=(${transform.m41},${transform.m42}), expected=(${observation.u * width},${observation.v * height}), viewport=${width}x${height}.`,
        );
        const line = root.querySelector('line');
        const offset = new DOMMatrix(root.querySelector('.pin-offset').style.transform);
        check(
          Math.abs(line.x2.baseVal.value - offset.m41) < 0.01 &&
            Math.abs(line.y2.baseVal.value - offset.m42) < 0.01,
          'Connector detached from the label.',
        );
        check(Math.hypot(offset.m41, offset.m42) < 30, 'Pin escaped its leash.');
        projectionChecks++;
      }
      if (observations !== seen) {
        quietSince = performance.now();
        seen = observations;
      }
    }
    const settled = observations;
    for (let index = 0; index < 4; index++) {
      await frame();
    }
    check(observations === settled, 'Idle scene keeps observing.');
    const hovered = viewer.querySelector('.part-annotation:not(:disabled)');
    hovered?.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    const workspace = document.querySelector('.workspace');
    workspace.style.display = 'none';
    await waitFor(
      () => !viewer.querySelector('.part-annotation'),
      'Hidden viewport retained pins.',
    );
    check(!viewer.dataset.hoveredPart, 'Hidden viewport retained annotation hover.');
    workspace.style.display = '';
    await waitFor(
      () => viewer.querySelector('.part-annotation:not(:disabled)'),
      'Restored viewport did not sample.',
    );
    const timings = samples
      .filter((sample) => sample.rays > 0)
      .map((sample) => sample.ms)
      .sort((a, b) => a - b);
    const intervals = frameTimes
      .slice(1)
      .map((time, index) => time - frameTimes[index])
      .sort((a, b) => a - b);
    return {
      passed: true,
      focusFrameIntervalP95Ms: intervals[Math.floor(intervals.length * 0.95)],
      observations,
      projectionChecks,
      maxRaysPerObservation: Math.max(...samples.map((sample) => sample.rays)),
      observationCpuP95Ms: timings[Math.floor(timings.length * 0.95)],
      dpr: devicePixelRatio,
      viewport: [innerWidth, innerHeight],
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
} catch (error) {
  output.textContent = String(error?.stack ?? error);
  output.dataset.status = 'failed';
  console.error(error);
}
