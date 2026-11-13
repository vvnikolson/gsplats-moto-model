import { check, frame, waitFor, verifyLeaders } from './annotation-browser-checks.mjs';
import '../src/style.css';
import { createApp, h, nextTick, shallowRef, vaporInteropPlugin } from 'vue';
import { AnnotationSettings } from '../src/ui/annotations/AnnotationSettings.ts';
import PartAnnotations from '../src/ui/annotations/AnnotationsOverlay.vue';

const region = (regionId = 0, visibility = 1, depth = 0.1, u = 0.5) => ({
  regionId,
  visibility,
  depth,
  u,
  v: 0.5,
  cameraDistance: 2,
});
export async function checkComponent() {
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
    const labels = [...measurement.nodes];
    const ownRect = labels.map((element) =>
      Object.getOwnPropertyDescriptor(element, 'getBoundingClientRect'),
    );
    for (const element of labels) {
      const readRect = element.getBoundingClientRect.bind(element);
      element.getBoundingClientRect = () => {
        cameraLayoutReads++;
        return readRect();
      };
    }
    try {
      for (let i = 0; i < 20; i++) {
        snapshot.value = raw(region(0, 1, 0.1, 0.5 + i / 10000));
        await nextTick();
      }
      check(cameraLayoutReads === 0, 'Camera updates synchronously remeasure labels.');
      check(
        measurement.observations === initialObservations,
        'Camera updates re-observed measurement nodes.',
      );
    } finally {
      labels.forEach((element, index) => {
        if (ownRect[index]) {
          Object.defineProperty(element, 'getBoundingClientRect', ownRect[index]);
        } else {
          delete element.getBoundingClientRect;
        }
      });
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
