import '../src/main.ts';
import { createApp, h, nextTick, shallowRef, vaporInteropPlugin } from 'vue';
import { SplatAssembly } from '../src/viewer/SplatAssembly.ts';
import PartAnnotations from '../src/components/PartAnnotations.vue';
import { createCalloutViewport } from '../src/annotations/calloutLayout.ts';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const frame = () => new Promise(requestAnimationFrame);

async function waitFor(condition, message) {
  const deadline = performance.now() + 15000;
  while (!condition()) {
    check(performance.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function checkComponentLifecycle() {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
  document.body.append(host);
  const parts = shallowRef([{ key: 'part', label: 'Original label' }]);
  const annotations = shallowRef([{ partKey: 'part', u: 0.44, v: 0.5005 }]);
  const events = [];
  const app = createApp({
    setup: () => () =>
      h(PartAnnotations, {
        parts: parts.value,
        annotations: annotations.value,
        viewport: createCalloutViewport(800, 600, []),
        hovered: null,
        selected: null,
        onHoverChange: (key) => events.push(key),
      }),
  }).use(vaporInteropPlugin);
  try {
    app.mount(host);
    await nextTick();
    const button = host.querySelector('button');
    check(button?.dataset.side === 'left', 'Initial component side is wrong.');
    annotations.value = [{ partKey: 'part', u: 0.52, v: 0.5005 }];
    parts.value = [{ key: 'part', label: 'Renamed label' }];
    await nextTick();
    check(
      host.querySelector('button') === button,
      'Metadata replacement replaced the keyed button.',
    );
    check(button.dataset.side === 'left', 'Metadata replacement reset side hysteresis.');
    check(
      button.title === 'Renamed label' && button.textContent.trim() === 'Renamed label',
      'Label metadata did not update.',
    );
    check(
      getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)',
      'Button background hides the leader shelf.',
    );
    const line = host.querySelector('polyline');
    const rect = button.getBoundingClientRect();
    check(
      Math.abs(line.points.getItem(1).y - rect.bottom) < 0.01,
      'Leader shelf and button use different geometry.',
    );
    button.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    parts.value = [];
    await nextTick();
    check(
      !host.querySelector('button') && events.at(-1) === null,
      'Removing metadata retained a hovered button.',
    );
    parts.value = [{ key: 'part', label: 'Returned label' }];
    await nextTick();
    check(
      host.querySelector('button')?.dataset.side === 'right',
      'A removed key retained its old side history.',
    );
  } finally {
    app.unmount();
    host.remove();
  }
}

async function run() {
  await checkComponentLifecycle();
  // Instrument the public observation boundary; renderer and BVH stay real.
  const observationMethod = Object.getOwnPropertyDescriptor(
    SplatAssembly.prototype,
    'observeAnnotations',
  );
  check(
    observationMethod && typeof observationMethod.value === 'function',
    'Observation API is missing.',
  );
  let observations = 0;
  SplatAssembly.prototype.observeAnnotations = function () {
    observations++;
    return Reflect.apply(observationMethod.value, this, []);
  };
  try {
    await waitFor(
      () => document.querySelector('.part-annotation'),
      'Initial annotations did not load.',
    );
    const viewer = document.querySelector('.viewer');
    const canvas = viewer.querySelector('canvas');
    const initial = document.querySelector('.part-annotation');
    const key = initial.dataset.part;
    const geometry = () =>
      [...document.querySelectorAll('.part-annotation')]
        .map((element) => element.style.transform)
        .join('|');
    const beforeGeometry = geometry();
    const beforeHover = observations;
    initial.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    check(
      viewer.dataset.hoveredPart === key,
      'Annotation hover did not reach the canonical highlight.',
    );
    await frame();
    await frame();
    check(geometry() === beforeGeometry, 'Hover moved annotation buttons.');
    check(observations === beforeHover, 'Stationary hover repeated visibility work.');

    // The scene's leave must not erase the independent annotation hover source.
    const anchor = document.querySelector('.leaders polyline').points.getItem(0);
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: rect.left + anchor.x,
        clientY: rect.top + anchor.y,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
      }),
    );
    await frame();
    await frame();
    initial.dispatchEvent(new PointerEvent('pointerleave'));
    await nextTick();
    check(
      viewer.dataset.hoveredPart === key,
      'Scene probe did not establish its own hover source.',
    );
    initial.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    canvas.dispatchEvent(new PointerEvent('pointerleave', { isPrimary: true }));
    await nextTick();
    check(viewer.dataset.hoveredPart === key, 'Scene leave cleared annotation hover.');
    initial.dispatchEvent(new PointerEvent('pointerleave'));
    await nextTick();
    check(!viewer.dataset.hoveredPart, 'Annotation hover did not clear.');

    initial.focus();
    initial.click();
    await nextTick();
    check(viewer.dataset.selectedPart === key, 'Annotation click did not select the part.');
    const listButton = [...document.querySelectorAll('.parts button')].find(
      (button) => button.textContent.trim() === key,
    );
    check(
      listButton?.getAttribute('aria-pressed') === 'true',
      'List and annotation selection diverged.',
    );
    // A slow GPU frame can take longer than a wall-clock quiet period during a flight.
    // Only actual consecutive frames without observations establish an idle view.
    const deadline = performance.now() + 15000;
    let seen = observations;
    let quietFrames = 0;
    while (quietFrames < 3) {
      await frame();
      check(performance.now() < deadline, 'Focus did not reach an idle rendered pose.');
      quietFrames = observations === seen ? quietFrames + 1 : 0;
      seen = observations;
    }
    const settled = observations;
    await frame();
    await frame();
    check(observations === settled, 'Idle view continued annotation queries.');

    const hovered = document.querySelector('.part-annotation');
    check(hovered, 'No annotations after focus.');
    hovered.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    const workspace = document.querySelector('.workspace');
    workspace.style.display = 'none';
    await waitFor(
      () => document.querySelectorAll('.part-annotation').length === 0,
      'Hidden canvas retained annotations.',
    );
    await nextTick();
    check(!viewer.dataset.hoveredPart, 'Removing a hovered label retained its hover source.');
    workspace.style.display = '';
    await waitFor(
      () => document.querySelector('.part-annotation'),
      'Restored canvas did not observe again.',
    );

    const overlaps = (a, b) =>
      a.left < b.right - 0.5 &&
      a.right > b.left + 0.5 &&
      a.top < b.bottom - 0.5 &&
      a.bottom > b.top + 0.5;
    const labels = [...document.querySelectorAll('.part-annotation')];
    const panels = [...document.querySelectorAll('.parts,.outline-panel')].map((panel) =>
      panel.getBoundingClientRect(),
    );
    for (const [index, label] of labels.entries()) {
      const bounds = label.getBoundingClientRect();
      const host = viewer.getBoundingClientRect();
      check(
        bounds.left >= host.left - 0.5 &&
          bounds.right <= host.right + 0.5 &&
          bounds.top >= host.top - 0.5 &&
          bounds.bottom <= host.bottom + 0.5,
        'Label escaped its canvas.',
      );
      check(!panels.some((panel) => overlaps(bounds, panel)), 'Label overlaps a UI panel.');
      check(
        !labels.slice(index + 1).some((other) => overlaps(bounds, other.getBoundingClientRect())),
        'Labels overlap.',
      );
    }
    return {
      passed: true,
      observations,
      labels: labels.map((label) => label.dataset.part),
      dpr: devicePixelRatio,
      viewport: [innerWidth, innerHeight],
    };
  } finally {
    Object.defineProperty(SplatAssembly.prototype, 'observeAnnotations', observationMethod);
  }
}

const output = document.querySelector('#result');
try {
  const result = await run();
  output.textContent = JSON.stringify(result, null, 2);
  output.dataset.status = 'passed';
} catch (error) {
  output.textContent = String(error?.stack ?? error);
  output.dataset.status = 'failed';
  console.error(error);
}
