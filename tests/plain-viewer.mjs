import { createCanvasViewer } from '../src/workspace/index.ts';
import { motoAssembly } from '../src/assemblies/moto.ts';

const output = document.querySelector('#result');
const container = document.querySelector('#viewer');
const viewer = createCanvasViewer({ container });
const observations = [];
viewer.onAnnotations((frame) => {
  observations.push(frame);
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
  while (!observations.at(-1).snapshot.sourceId) {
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
  if (!(observations.at(-1).timeMs > 0)) {
    throw new Error('Committed observations must carry the engine frame timestamp.');
  }
  await viewer.dispose();
  if (container.querySelector('canvas')) {
    throw new Error('Disposed canvas remains mounted.');
  }
  output.dataset.status = 'passed';
  output.textContent = JSON.stringify({
    passed: true,
    noVueApplication: true,
    observations: observations.length,
    timeMs: observations.at(-1).timeMs,
  });
} catch (error) {
  await viewer.dispose();
  output.dataset.status = 'failed';
  output.textContent = String(error.stack ?? error);
}
