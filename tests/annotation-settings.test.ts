import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectScope, shallowRef } from 'vue';
import {
  AnnotationSettings,
  ANNOTATION_CONTROLS,
} from '../src/ui/annotations/AnnotationSettings.ts';
import { useAnnotationParameters } from '../src/ui/annotations/useAnnotationParameters.ts';

test('descriptors contain accepted fractions, tight gaps, equal stems and boundary values', () => {
  const settings = new AnnotationSettings();
  for (const patch of [
    { distanceNear: 2.05, distanceFar: 2.1, stemLength: 64.5, maxStemLength: 64.6 },
    { distanceNear: 0.5, distanceFar: 0.5000000000000001, stemLength: 60, maxStemLength: 60 },
    { distanceNear: 19.95, distanceFar: 20, stemLength: 160, maxStemLength: 300 },
    { distanceNear: 10, distanceFar: 15, stemLength: 120, maxStemLength: 150 },
  ]) {
    settings.configure({ ...settings.parameters, ...patch });
    for (const { key } of ANNOTATION_CONTROLS) {
      const d = settings.parameterDescriptors[key];
      assert.ok(d.min <= settings.parameters[key] && settings.parameters[key] <= d.max, key);
      assert.ok(Object.isFrozen(d));
    }
    assert.ok(settings.parameterDescriptors.distanceNear.max <= 20);
    assert.ok(settings.parameterDescriptors.distanceFar.min >= 0.5);
  }
  settings.configure({ ...settings.parameters, distanceNear: 2.05, distanceFar: 2.1 });
  assert.equal(settings.parameterDescriptors.distanceNear.step, 'any');
});

test('base validation rejects invalid snapshots without changing descriptors or notifying', () => {
  const settings = new AnnotationSettings();
  const before = settings.parameters,
    descriptors = settings.parameterDescriptors;
  let changes = 0;
  settings.onChange(() => changes++);
  for (const patch of [
    { distanceFar: 50 },
    { distanceNear: 0.1 },
    { distanceNear: 6 },
    { stemLength: 121 },
    { depthBlur: NaN },
    { depthBlur: Infinity },
  ]) {
    assert.throws(() => settings.configure({ ...before, ...patch }), RangeError);
    assert.equal(settings.parameters, before);
    assert.deepEqual(settings.parameterDescriptors, descriptors);
  }
  assert.equal(changes, 0);
});

test('one scoped subscription follows owner replacement and reset without storing parameter copies', () => {
  const first = new AnnotationSettings(),
    second = new AnnotationSettings();
  const owner = shallowRef(first),
    scope = effectScope();
  const binding = scope.run(() => useAnnotationParameters(() => owner.value))!;
  first.configure({ ...first.parameters, distanceNear: 2.05, distanceFar: 2.1 });
  assert.equal(binding.parameters.value, first.parameters);
  assert.equal(binding.parameterDescriptors.value.distanceNear.max, 2.05);
  owner.value = second;
  first.reset();
  assert.equal(binding.parameters.value, second.parameters);
  binding.parameters.value = { ...second.parameters, distanceFar: 12 };
  assert.equal(second.parameters.distanceFar, 12);
  second.reset();
  assert.equal(binding.parameters.value.distanceFar, 6);
  const descriptors = binding.parameterDescriptors.value;
  scope.stop();
  second.configure({ ...second.parameters, distanceFar: 15 });
  assert.equal(
    binding.parameterDescriptors.value,
    descriptors,
    'disposed subscription must not invalidate',
  );
});
