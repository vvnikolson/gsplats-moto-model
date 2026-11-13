import { createCanvasViewer } from '../src/workspace/index.ts';
import { motoAssembly } from '../src/assemblies/moto.ts';

export async function runPlainViewerChecks() {
  const container = document.createElement('div');
  container.style.cssText = 'width:800px;height:600px';
  document.querySelector('#app').append(container);
  const viewer = createCanvasViewer({ container });
  const observations = [];
  viewer.onAnnotations((snapshot) => {
    observations.push(snapshot);
  });
  try {
    viewer.outlines.select('pyramid-dog');
    await viewer.loadAssembly(motoAssembly);
    if (viewer.outlines.selected !== 'pyramid-dog') {
      throw new Error('Pre-init outline selection was lost.');
    }
    viewer.outlines.select('dilation');
    viewer.outlines.dilation.configure({ threshold: 0.55, radius: 3 });
    viewer.focusPart('case');
    const deadline = performance.now() + 10000;
    while (!observations.at(-1).sourceId) {
      if (performance.now() > deadline) {
        throw new Error('No committed annotation observation.');
      }
      await new Promise(requestAnimationFrame);
    }
    // Vite may inject Vue DevTools; this fixture itself mounts no Vue application.
    if (container.hasAttribute('data-v-app')) {
      throw new Error('Plain viewer mounted a Vue application.');
    }
    if (!Object.isFrozen(observations.at(-1))) {
      throw new Error('Observation must be immutable.');
    }
    if (!Object.isFrozen(observations.at(-1).parts)) {
      throw new Error('Published annotation parts must be immutable.');
    }
    await viewer.dispose();
    if (container.querySelector('canvas')) {
      throw new Error('Disposed canvas remains mounted.');
    }
    return { noVueApplication: true, observations: observations.length };
  } finally {
    await viewer.dispose();
    container.remove();
  }
}
