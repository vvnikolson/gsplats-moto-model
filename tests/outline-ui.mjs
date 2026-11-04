import { createVaporApp, nextTick } from 'vue';
import { OutlineController } from '../src/engine/outline/runtime.ts';
import { OutlineControls } from '../src/ui/outline/index.ts';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const controller = new OutlineController(() => {});
const controls = controller.controls;
controls.select('pyramid-dog');
const app = createVaporApp(OutlineControls, { controls });
const output = document.querySelector('#result');

try {
  app.mount('#app');
  const low = document.querySelector('#outline-low');
  const high = document.querySelector('#outline-high');
  check(Number(low.max) === 0.59, 'Initial low limit is wrong.');
  high.value = '0.5';
  high.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  check(controls.pyramid.parameters.thresholdHigh === 0.5, 'Slider bypassed configure().');
  check(Number(low.max) === 0.49, 'High edit left a stale low limit.');
  low.value = '0.2';
  low.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  check(Math.abs(Number(high.min) - 0.21) < 1e-12, 'Low edit left a stale high limit.');
  controls.pyramid.configure({
    ...controls.pyramid.parameters,
    thresholdLow: 0.7,
    thresholdHigh: 0.705,
  });
  await nextTick();
  check(Number(low.max) === 0.7 && Number(high.min) === 0.705, 'Sub-step API gap was lost.');
  check(
    low === document.querySelector('#outline-low') &&
      high === document.querySelector('#outline-high'),
    'Parameter edits remounted the editor.',
  );
  controls.select('cross4');
  await nextTick();
  controls.pyramid.configure({ ...controls.pyramid.parameters, thresholdHigh: 0.9 });
  controls.select('pyramid-dog');
  await nextTick();
  check(
    Number(document.querySelector('#outline-low').max) === 0.89,
    'Switch restored stale limits.',
  );
  app.unmount();
  output.dataset.status = 'passed';
  output.textContent = JSON.stringify({ passed: true, liveDescriptors: true, noRemount: true });
} catch (error) {
  app.unmount();
  output.dataset.status = 'failed';
  output.textContent = String(error.stack ?? error);
}
