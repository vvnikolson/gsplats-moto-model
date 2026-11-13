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
    const list = document.querySelector('.parts button');
    fake.emit({ type: 'hover', partKey: 'b' });
    check(
      fake.highlights.at(-1).hovered === 'b',
      'Scene hover did not reach the real synchronous Vue bridge.',
    );
    list.dispatchEvent(new PointerEvent('pointerenter'));
    await nextTick();
    check(host.dataset.hoveredPart === 'a', 'List hover must override scene hover.');
    list.dispatchEvent(new PointerEvent('pointerleave'));
    await nextTick();
    check(host.dataset.hoveredPart === 'b', 'Leaving the list must restore scene hover.');
    list.click();
    await nextTick();
    check(
      host.dataset.selectedPart === 'a' && fake.focused.at(-1) === 'a',
      'List activation did not use the canonical command.',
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
    return { noGraphicsImports: true, activationSources: 3, hoverPriority: true };
  } finally {
    app.unmount();
    check(fake.disposals === 1, 'UI unmount must dispose its host exactly once.');
  }
}
