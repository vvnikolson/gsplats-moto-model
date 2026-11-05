import { createApp, h, nextTick, shallowRef, vaporInteropPlugin } from 'vue';
import {
  AnnotationSettings,
  ANNOTATION_CONTROLS,
} from '../src/ui/annotations/AnnotationSettings.ts';
import AnnotationControls from '../src/ui/annotations/AnnotationControls.vue';

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const owner = shallowRef(new AnnotationSettings());
const app = createApp({ setup: () => () => h(AnnotationControls, { settings: owner.value }) }).use(
  vaporInteropPlugin,
);
const result = document.querySelector('#result');
function verify() {
  for (const { key } of ANNOTATION_CONTROLS) {
    const input = document.querySelector('#annotation-' + key);
    const descriptor = owner.value.parameterDescriptors[key];
    const expected = owner.value.parameters[key];
    // Chrome serializes range values with limited precision. Settings and the exact output own the number.
    const tolerance = Number.EPSILON * Math.max(1, Math.abs(expected)) * 32;
    check(
      Math.abs(input.valueAsNumber - expected) <= tolerance,
      key + ' thumb differs from its value',
    );
    check(
      Number(input.min) === descriptor.min && Number(input.max) === descriptor.max,
      key + ' limits are stale',
    );
    check(!input.validity.stepMismatch, key + ' is outside its step grid');
    check(
      input.valueAsNumber >= descriptor.min - tolerance &&
        input.valueAsNumber <= descriptor.max + tolerance,
      key + ' is outside its range',
    );
    check(
      Number(input.previousElementSibling.querySelector('output').textContent) ===
        owner.value.parameters[key],
      key + ' output was rounded',
    );
  }
}
try {
  app.mount('#app');
  const near = document.querySelector('#annotation-distanceNear');
  for (const patch of [
    { distanceNear: 2.05, distanceFar: 2.1, stemLength: 64.5, maxStemLength: 64.6 },
    { distanceNear: 0.5, distanceFar: 0.5000000000000001, stemLength: 60, maxStemLength: 60 },
    { distanceNear: 19.95, distanceFar: 20, stemLength: 160, maxStemLength: 300 },
    { distanceNear: 10, distanceFar: 15, stemLength: 120, maxStemLength: 150 },
  ]) {
    owner.value.configure({ ...owner.value.parameters, ...patch });
    const configured = owner.value.parameters;
    await nextTick();
    verify();
    check(owner.value.parameters === configured, 'DOM rounding changed canonical settings');
    if (patch.distanceNear === 2.05) {
      check(
        near.valueAsNumber === 2.05 &&
          document.querySelector('#annotation-distanceFar').valueAsNumber === 2.1,
        'Sub-step fractions were lost',
      );
    }
    const far = document.querySelector('#annotation-distanceFar');
    if (!far.validity.valid) {
      far.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
      check(owner.value.parameters === configured, 'Invalid native rounding reached configure');
    }
    check(
      near === document.querySelector('#annotation-distanceNear'),
      'Configuration remounted controls',
    );
  }
  near.value = '11';
  near.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  check(owner.value.parameters.distanceNear === 11, 'Slider bypassed configure');
  verify();
  const previous = owner.value;
  owner.value = new AnnotationSettings();
  await nextTick();
  previous.reset();
  await nextTick();
  verify();
  owner.value.configure({ ...owner.value.parameters, distanceNear: 3.05, distanceFar: 3.1 });
  await nextTick();
  document.querySelector('button.reset').click();
  await nextTick();
  verify();
  app.unmount();
  result.dataset.status = 'passed';
  result.textContent = JSON.stringify({
    passed: true,
    exactSettings: true,
    liveDescriptors: true,
  });
} catch (error) {
  app.unmount();
  result.dataset.status = 'failed';
  result.textContent = String(error.stack ?? error);
}
