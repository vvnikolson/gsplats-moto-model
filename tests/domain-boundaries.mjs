import { createVaporApp, nextTick } from 'vue';
import '../src/style.css';
import { WorkspaceCanvas } from '../src/ui/workspace/index.ts';
import { fakeHost } from './fake-host.ts';

const check = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};
const frame = () => new Promise(requestAnimationFrame);
async function until(condition) {
  const deadline = performance.now() + 5000;
  while (!condition()) {
    check(performance.now() < deadline, 'UI fixture timed out.');
    await frame();
  }
}

export async function runDisplayModeChecks() {
  const fake = fakeHost();
  const app = createVaporApp(WorkspaceCanvas, {
    manifest: {
      parts: [
        { key: 'a', url: 'unused', interactive: true },
        { key: 'b', url: 'unused', interactive: true },
      ],
      rootTransform: { rotation: [0, 0, 0] },
    },
    labels: { a: 'Part A', b: 'Part B' },
    createViewer: () => fake.createViewer,
  });
  const button = (key) => document.querySelector(`.spatial-pin button[data-part="${key}"]`);
  const mode = async (value) => {
    document.querySelector(`[data-mode="${value}"]`).click();
    await nextTick();
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 240));
  try {
    app.mount('#app');
    await until(() => button('a') && !button('a').disabled && button('b') && !button('b').disabled);
    const list = document.querySelector('.parts');
    check(getComputedStyle(list).display === 'none', 'Free showed the parts list.');
    check(fake.annotationSubscriptions === 1, 'Initial mode must subscribe exactly once.');
    await mode('contextual');
    check(!button('a') && !button('b'), 'Contextual mode admitted idle annotations.');
    fake.emit({ type: 'hover', partKey: 'a' });
    await until(() => button('a') && !button('a').disabled);
    check(
      button('a').closest('.spatial-pin').style.filter === 'blur(0px)',
      'Contextual hover annotation is blurred.',
    );
    await mode('all');
    check(
      button('a').closest('.spatial-pin').style.filter !== 'blur(0px)',
      'All mode did not restore blur without a new sensor snapshot.',
    );
    await mode('contextual');
    check(
      button('a').closest('.spatial-pin').style.filter === 'blur(0px)',
      'Contextual mode did not clear blur on the existing annotation.',
    );
    fake.emit({ type: 'hover', partKey: null });
    check(fake.highlights.at(-1).hovered === null, 'Preview delayed the outline.');
    await nextTick();
    check(button('a'), 'Scene leave did not retain its preview.');
    check(
      document.querySelector('.viewer').style.cursor === 'grab',
      'Preview retained the pointer cursor.',
    );
    button('a').dispatchEvent(new PointerEvent('pointerenter'));
    button('a').click();
    button('a').dispatchEvent(new PointerEvent('pointerleave'));
    await pause();
    check(button('a'), 'Focused annotation disappeared after pointer leave.');
    check(fake.highlights.at(-1).selected === 'a', 'Focus lost its selected outline.');
    fake.emit({ type: 'hover', partKey: 'b' });
    await until(() => button('b') && !button('b').disabled);
    check(button('a'), 'Hover displaced the focused annotation.');
    fake.emit({ type: 'hover', partKey: null });
    fake.emit({ type: 'click', partKey: null });
    await nextTick();
    check(!button('a') && !button('b'), 'Empty click retained a focus or preview.');

    fake.emit({ type: 'hover', partKey: 'a' });
    await until(() => button('a') && !button('a').disabled);
    button('a').click();
    fake.emit({ type: 'hover', partKey: null });
    fake.frame(
      { target: { x: 0, y: 0, z: 0 }, azimuth: 0.2, polar: Math.PI / 2, distance: 3 },
      undefined,
      'a',
    );
    await nextTick();
    check(
      button('a') && fake.highlights.at(-1).selected === 'a',
      'Orbit retired a selected annotation.',
    );
    fake.frame({ target: { x: 0.2, y: 0, z: 0 }, azimuth: 0.2, polar: Math.PI / 2, distance: 3 });
    await nextTick();
    check(
      !button('a') && fake.highlights.at(-1).selected === null,
      'Leaving the target did not retire selection and annotation together.',
    );

    check(
      fake.annotationSubscriptions === 1 && fake.annotationUnsubscriptions === 0,
      'Contextual hover restarted the sensor subscription.',
    );

    fake.emit({ type: 'hover', partKey: 'a' });
    await until(() => button('a') && !button('a').disabled);
    fake.emit({ type: 'hover', partKey: null });
    await mode('clean');
    check(!document.querySelector('.part-annotations'), 'Clean mode retained the overlay.');
    check(
      getComputedStyle(document.querySelector('.parts')).display === 'none',
      'Clean mode retained the list.',
    );
    check(
      getComputedStyle(document.querySelector('.camera-hud')).display === 'none',
      'Clean mode retained camera HUD.',
    );
    check(
      !fake.interactionEnabled && fake.annotationUnsubscriptions === 1,
      'Clean mode did not disable picking and observations.',
    );
    const focuses = fake.focused.length;
    fake.emit({ type: 'click', partKey: 'b' });
    check(fake.focused.length === focuses, 'Disabled activation reached the engine.');
    check(
      fake.highlights.at(-1).hovered === null && fake.highlights.at(-1).selected === null,
      'Clean mode retained a GPU highlight.',
    );
    await mode('contextual');
    await pause();
    check(!button('a') && !button('b'), 'Clean exit restored stale focus or an old preview timer.');
    check(
      fake.annotationSubscriptions === 2 && fake.interactionEnabled,
      'Clean exit did not resume its capabilities.',
    );
    await mode('all');
    await until(() => button('a') && !button('a').disabled && button('b') && !button('b').disabled);
    check(
      button('b').closest('.spatial-pin').style.filter !== 'blur(0px)',
      'All mode lost its depth blur.',
    );
    check(fake.annotationSubscriptions === 2, 'All/contextual transition restarted sampling.');

    fake.emit({ type: 'click', partKey: 'b' });
    button('b').focus();
    const focusCount = fake.focused.length;
    await mode('parts');
    check(fake.focused.length === focusCount, 'Parts reframed an existing focus.');
    check(fake.inputMode === 'focus-orbit', 'Parts did not restrict camera input.');
    check(getComputedStyle(list).display !== 'none', 'Parts did not show its list.');
    check(!document.querySelector('[data-mode="contextual"]'), 'Parts showed Free controls.');
    check(!button('a') && button('b')?.disabled, 'Parts retained another pin or an active pin.');
    check(document.activeElement !== button('b'), 'The passive pin retained keyboard focus.');
    check(
      getComputedStyle(button('b')).pointerEvents === 'none',
      'The pin blocked canvas gestures.',
    );
    check(fake.annotationSubscriptions === 2, 'Parts restarted a warm annotation subscription.');
    const partA = list.querySelector('[data-part="a"]');
    const partB = list.querySelector('[data-part="b"]');
    partB.click();
    fake.emit({ type: 'hover', partKey: 'a' });
    fake.emit({ type: 'click', partKey: 'a' });
    check(fake.highlights.at(-1).hovered === null, 'Picking produced a Parts outline.');
    check(fake.focused.length === focusCount, 'Repeated or canvas activation changed Parts focus.');
    partA.click();
    check(fake.highlights.at(-1).selected === 'a', 'Parts highlight missed the focus command.');
    await nextTick();
    check(!button('b'), 'The old pin waited for another sensor observation.');
    await until(() => button('a')?.disabled);
    check(partA.getAttribute('aria-pressed') === 'true', 'List disagreed with accepted focus.');

    await mode('free');
    check(fake.focused.at(-1) === null, 'Leaving Parts retained focus.');
    check(
      document.querySelector('[data-mode="all"]').getAttribute('aria-pressed') === 'true',
      'Free did not restore its display preference.',
    );
    await mode('clean');
    await mode('parts');
    check(fake.focused.at(-1) === 'a', 'Parts did not default to the first part.');
    await until(() => button('a')?.disabled);
    await mode('free');
    check(fake.inputMode === 'free-camera', 'Parts return enabled picking in Only model.');
    check(
      !document.querySelector('.part-annotations'),
      'Parts return retained a pin in Only model.',
    );
    check(
      fake.highlights.at(-1).selected === null,
      'Parts return retained an outline in Only model.',
    );
    check(
      fake.annotationSubscriptions === fake.annotationUnsubscriptions,
      'Only model kept a live subscription.',
    );
  } finally {
    app.unmount();
  }
}

export async function checkHiddenHudObstacles() {
  const { createApp, h, shallowRef } = await import('vue');
  const { useHudViewport } = await import('../src/ui/workspace/useHudViewport.ts');
  let viewport;
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({
    setup() {
      const root = shallowRef(),
        visible = shallowRef(),
        hidden = shallowRef();
      viewport = useHudViewport(
        () => root.value,
        () => [visible.value, hidden.value],
      );
      return () =>
        h(
          'div',
          { ref: root, style: 'position:absolute;left:91px;top:53px;width:400px;height:300px' },
          [
            h('div', {
              ref: visible,
              style: 'position:absolute;left:12px;top:10px;width:30px;height:20px',
            }),
            h('div', { ref: hidden, style: 'display:none' }),
          ],
        );
    },
  });
  try {
    app.mount(host);
    await until(() => viewport.value.width === 400);
    check(
      viewport.value.obstacles.length === 1,
      'Hidden HUD created an obstacle outside a shifted canvas.',
    );
    const rect = viewport.value.obstacles[0];
    check(
      rect.left === 12 && rect.top === 10 && rect.right === 42 && rect.bottom === 30,
      'HUD coordinates are not relative to the canvas.',
    );
  } finally {
    app.unmount();
    host.remove();
  }
}

export async function checkUnobservedFocusLoss() {
  const fake = fakeHost();
  const requested = [];
  const app = createVaporApp(WorkspaceCanvas, {
    manifest: {
      parts: [{ key: 'a', url: 'unused', interactive: true }],
      rootTransform: { rotation: [0, 0, 0] },
    },
    labels: { a: 'Part A' },
    createViewer: () => (options) => {
      const viewer = fake.createViewer(options);
      return {
        ...viewer,
        view: {
          ...viewer.view,
          // Accept the DOM command, but let the next camera frame report that it was interrupted.
          focusPart(key) {
            requested.push(key);
            return key;
          },
        },
      };
    },
  });
  const pin = () => document.querySelector('.spatial-pin button:not(:disabled)');
  try {
    app.mount('#app');
    for (const source of ['scene', 'annotation']) {
      document.querySelector('[data-mode="all"]').click();
      await until(pin);
      if (source === 'scene') {
        fake.emit({ type: 'click', partKey: 'a' });
      } else {
        pin().click();
      }
      check(
        requested.at(-1) === 'a' && fake.highlights.at(-1).selected === 'a',
        'DOM activation did not synchronously select the requested part.',
      );
      document.querySelector('[data-mode="contextual"]').click();
      fake.frame({ target: { x: 0.5, y: 0, z: 0 }, azimuth: 0, polar: Math.PI / 2, distance: 3 });
      check(fake.highlights.at(-1).selected === null, 'Unobserved focus loss retained selection.');
      await nextTick();
      check(!pin(), 'Unobserved focus loss retained the pinned annotation.');
    }
  } finally {
    app.unmount();
  }
}
export async function runWorkspaceChecks() {
  const fake = fakeHost();
  const app = createVaporApp(WorkspaceCanvas, {
    manifest: {
      parts: [
        { key: 'a', url: 'unused', interactive: true },
        { key: 'b', url: 'unused', interactive: true },
      ],
      rootTransform: { rotation: [0, 0, 0] },
    },
    labels: { a: 'Part A', b: 'Part B' },
    createViewer: () => fake.createViewer,
  });
  try {
    app.mount('#app');
    await until(() => document.querySelector('.spatial-pin button:not(:disabled)'));
    const host = document.querySelector('.viewer');
    fake.emit({ type: 'hover', partKey: 'b' });
    check(
      fake.highlights.at(-1).hovered === 'b',
      'Scene hover did not reach the real synchronous Vue bridge.',
    );
    await until(() => document.querySelector('.spatial-pin button[data-part="a"]:not(:disabled)'));
    const hoverPin = document.querySelector('.spatial-pin button[data-part="a"]');
    hoverPin.dispatchEvent(new PointerEvent('pointerenter'));
    check(
      fake.highlights.at(-1).hovered === 'a',
      'Annotation hover must override scene hover immediately.',
    );
    await nextTick();
    check(host.dataset.hoveredPart === 'a', 'Annotation hover did not reach the UI.');
    hoverPin.dispatchEvent(new PointerEvent('pointerleave'));
    check(
      fake.highlights.at(-1).hovered === 'b',
      'Leaving the annotation must restore scene hover immediately.',
    );
    hoverPin.click();
    check(fake.highlights.at(-1).selected === 'a', 'Pin selection waited for a Vue render turn.');
    await nextTick();
    check(
      host.dataset.selectedPart === 'a' && fake.focused.at(-1) === 'a',
      'Pin activation did not use the canonical command.',
    );
    const focusCount = fake.focused.length;
    hoverPin.click();
    check(
      fake.focused.length === focusCount + 1 && fake.focused.at(-1) === 'a',
      'Repeated activation did not refocus the selected part.',
    );
    fake.emit({ type: 'click', partKey: null });
    check(
      fake.highlights.at(-1).selected === null,
      'Empty scene click did not clear selection immediately.',
    );
    check(fake.highlights.at(-1).hovered === 'b', 'Clearing selection changed hover.');
    check(
      fake.focused.length === focusCount + 2 && fake.focused.at(-1) === null,
      'Empty scene click did not cancel camera focus.',
    );
    fake.emit({ type: 'click', partKey: 'b' });
    check(fake.highlights.at(-1).selected === 'b', 'Scene selection waited for a Vue render turn.');
    await nextTick();
    check(
      host.dataset.selectedPart === 'b' && fake.focused.at(-1) === 'b',
      'Scene activation did not use the canonical command.',
    );
    const pin = document.querySelector('.spatial-pin button:not(:disabled)');
    pin.click();
    await nextTick();
    check(
      host.dataset.selectedPart === pin.dataset.part && fake.focused.at(-1) === pin.dataset.part,
      'Annotation activation diverged.',
    );
    check(!document.querySelector('[data-settings-inspector]'), 'Normal UI mounted the inspector.');
    check(
      !performance
        .getEntriesByType('resource')
        .some((entry) => /three_webgpu|three_tsl|\/three\//.test(entry.name)),
      'Isolated UI loaded Three.js.',
    );
    return { noGraphicsImports: true, activationSources: 2, hoverPriority: true };
  } finally {
    app.unmount();
    check(fake.disposals === 1, 'UI unmount must dispose its host exactly once.');
    const publications = fake.highlights.length;
    fake.emit({ type: 'hover', partKey: 'a' });
    fake.emit({ type: 'click', partKey: 'a' });
    check(
      fake.highlights.length === publications,
      'Retired scene events reached the unmounted UI.',
    );
  }
}
