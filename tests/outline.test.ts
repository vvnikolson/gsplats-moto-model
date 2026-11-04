import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Color, DataTexture, NodeMaterial, RenderTarget, RTTNode } from 'three/webgpu';
import { texture, uv } from 'three/tsl';
import { Cross4Outline } from '../src/engine/outline/filters/Cross4Outline.ts';
import { SeparableDilationOutline } from '../src/engine/outline/filters/SeparableDilationOutline.ts';
import { PyramidDoGOutline } from '../src/engine/outline/filters/PyramidDoGOutline.ts';
import { OutlineStyle } from '../src/engine/outline/OutlineStyle.ts';
import { createChangeSignal } from '../src/shared/changeSignal.ts';
import { effectScope, shallowRef, watch } from 'vue';
import { useOutlineParameters } from '../src/ui/outline/useOutlineParameters.ts';

test('filter configuration validates the full snapshot before one notification', () => {
  const filter = new SeparableDilationOutline();
  const snapshots: unknown[] = [];
  const unsubscribe = filter.onChange(() => snapshots.push(filter.parameters));
  filter.configure({ threshold: 0.7, radius: 8 });
  assert.deepEqual(snapshots, [{ threshold: 0.7, radius: 8 }]);
  filter.configure({ threshold: 0.7, radius: 8 });
  for (const radius of [0, 9, 1.5, NaN, Infinity]) {
    assert.throws(() => filter.configure({ threshold: 0.2, radius }), RangeError);
  }
  for (const threshold of [-0.1, 1.1, NaN, Infinity]) {
    assert.throws(() => filter.configure({ threshold, radius: 1 }), RangeError);
  }
  assert.deepEqual(filter.parameters, { threshold: 0.7, radius: 8 });
  assert.equal(snapshots.length, 1);
  const copy = { ...filter.parameters };
  copy.radius = 1;
  assert.equal(filter.parameters.radius, 8);
  unsubscribe();
  unsubscribe();
  filter.configure({ threshold: 0, radius: 1 });
  assert.equal(snapshots.length, 1);
});

test('Cross4 preserves defaults and rejects invalid thresholds without notifications', () => {
  const filter = new Cross4Outline();
  let changes = 0;
  filter.onChange(() => changes++);
  assert.deepEqual(filter.parameters, { threshold: 0.55 });
  assert.throws(() => filter.configure({ threshold: NaN }), RangeError);
  filter.configure({ threshold: 0.55 });
  assert.equal(changes, 0);
  filter.configure({ threshold: 1 });
  assert.equal(changes, 1);
});

test('DoG validates the entire snapshot before notifying or changing uniforms', () => {
  const filter = new PyramidDoGOutline();
  const initial = filter.parameters;
  const snapshots: unknown[] = [];
  filter.onChange(() => snapshots.push(filter.parameters));
  filter.configure(initial);
  for (const [key, value] of [
    ['maskSmoothing', -0.1],
    ['maskSmoothing', 1.1],
    ['thresholdLow', -0.1],
    ['thresholdHigh', 1.1],
    ['thresholdLow', 0.6],
    ['coreRadius', 0.49],
    ['coreRadius', 1.51],
    ['coreGain', 8.1],
    ['nearWeight', -1],
    ['farWeight', 4.1],
    ...Object.keys(initial).flatMap((key) => [NaN, Infinity].map((value) => [key, value])),
  ]) {
    assert.throws(() => filter.configure({ ...initial, [key as string]: value }), RangeError);
    assert.deepEqual(filter.parameters, initial);
  }
  assert.equal(snapshots.length, 0);
  const next = { ...initial, thresholdLow: 0.2, farWeight: 2 };
  filter.configure(next);
  filter.configure(next);
  assert.deepEqual(snapshots, [next]);
  next.farWeight = 3;
  assert.equal(filter.parameters.farWeight, 2);
});

test('descriptors retain defaults, expose every parameter and stay immutable', () => {
  for (const filter of [
    new Cross4Outline(),
    new SeparableDilationOutline(),
    new PyramidDoGOutline(),
  ]) {
    const descriptors = filter.parameterDescriptors;
    const parameters = filter.parameters;
    assert.equal(Object.isFrozen(descriptors), true);
    assert.deepEqual(Object.keys(descriptors), Object.keys(parameters));
    for (const key of Object.keys(parameters)) {
      const descriptor = descriptors[key as keyof typeof descriptors];
      assert.equal(Object.isFrozen(descriptor), true);
      assert.equal(parameters[key as keyof typeof parameters], descriptor.default);
      assert.ok(descriptor.step > 0);
      assert.ok(descriptor.default >= descriptor.min && descriptor.default <= descriptor.max);
    }
  }
});

test('step does not quantize configuration and DoG limits include sub-step gaps', () => {
  const cross = new Cross4Outline({ threshold: 0.553 });
  const dilation = new SeparableDilationOutline({ threshold: 0.553, radius: 2 });
  assert.equal(cross.parameters.threshold, 0.553);
  assert.equal(dilation.parameters.threshold, 0.553);
  assert.throws(() => dilation.configure({ threshold: 0.553, radius: 2.5 }), RangeError);
  const filter = new PyramidDoGOutline();
  filter.configure({
    ...filter.parameters,
    thresholdLow: 0.7,
    thresholdHigh: 0.705,
    coreGain: 1.234,
  });
  const descriptors = filter.parameterDescriptors;
  assert.equal(descriptors.thresholdLow.max, 0.7);
  assert.equal(descriptors.thresholdHigh.min, 0.705);
  assert.equal(descriptors.thresholdLow.default, 0.35);
  assert.equal(descriptors.thresholdHigh.default, 0.6);
  assert.equal(filter.parameters.coreGain, 1.234);
  // Both thresholds can move together beyond the previous slider limits.
  filter.configure({ ...filter.parameters, thresholdLow: 0.9, thresholdHigh: 1 });
  assert.equal(filter.parameterDescriptors.thresholdLow.max, 0.99);
  assert.equal(filter.parameterDescriptors.thresholdHigh.min, 0.91);
  assert.equal(descriptors.thresholdLow.max, 0.7, 'old snapshots must not change');
});

test('one editor subscription refreshes parameters and descriptors and detaches on replacement', () => {
  const first = new PyramidDoGOutline();
  const second = new PyramidDoGOutline({
    ...first.parameters,
    thresholdLow: 0.2,
    thresholdHigh: 0.8,
  });
  const selected = shallowRef(first);
  const scope = effectScope();
  const snapshots: unknown[] = [];
  const editor = scope.run(() => {
    const editor = useOutlineParameters(() => selected.value);
    watch(editor.parameterDescriptors, (value) => snapshots.push(value), { flush: 'sync' });
    return editor;
  })!;
  assert.equal(editor.parameterDescriptors.value.thresholdLow.max, 0.59);
  editor.parameters.value = { ...editor.parameters.value, thresholdHigh: 0.5 };
  assert.equal(editor.parameterDescriptors.value.thresholdLow.max, 0.49);
  first.configure({ ...first.parameters, thresholdLow: 0.1 });
  assert.equal(editor.parameterDescriptors.value.thresholdHigh.min, 0.11);
  selected.value = second;
  assert.equal(editor.parameters.value.thresholdHigh, 0.8);
  assert.equal(editor.parameterDescriptors.value.thresholdLow.max, 0.79);
  const count = snapshots.length;
  first.configure({ ...first.parameters, thresholdHigh: 0.9 });
  assert.equal(snapshots.length, count);
  second.configure({ ...second.parameters, thresholdHigh: 0.6 });
  assert.equal(snapshots.length, count + 1);
  assert.equal(editor.parameters.value.thresholdHigh, 0.6);
  assert.equal(editor.parameterDescriptors.value.thresholdLow.max, 0.59);
  scope.stop();
  second.configure({ ...second.parameters, thresholdHigh: 0.7 });
  assert.equal(snapshots.length, count + 1);
});

test('DoG graphs own five sized targets and release partial construction on failure', (t) => {
  const input = new DataTexture();
  const dispose = t.mock.method(input, 'dispose');
  const rttDispose = t.mock.method(RTTNode.prototype, 'dispose');
  const size = t.mock.method(RTTNode.prototype, 'setSize');
  const filter = new PyramidDoGOutline();
  const first = filter.build({ fullMask: texture(input), visibleMask: texture(input), uv: uv() });
  const second = filter.build({ fullMask: texture(input), visibleMask: texture(input), uv: uv() });
  first.resize(65, 33);
  assert.deepEqual(
    size.mock.calls.slice(-5).map((call) => call.arguments),
    [
      [65, 33],
      [32, 16],
      [16, 8],
      [32, 16],
      [32, 16],
    ],
  );
  first.dispose();
  first.dispose();
  first.resize(2, 2);
  assert.equal(rttDispose.mock.callCount(), 5);
  second.dispose();
  assert.equal(rttDispose.mock.callCount(), 10);
  assert.equal(dispose.mock.callCount(), 0);
  const name = Object.getOwnPropertyDescriptor(RTTNode.prototype, 'name');
  let rejectedName = 'OutlineDoGDown2';
  Object.defineProperty(RTTNode.prototype, 'name', {
    configurable: true,
    set(value) {
      if (value === rejectedName) {
        throw new Error('Target initialization failed.');
      }
    },
  });
  try {
    assert.throws(
      () => filter.build({ fullMask: texture(input), visibleMask: texture(input), uv: uv() }),
      /initialization failed/,
    );
    assert.equal(rttDispose.mock.callCount(), 13);
    rejectedName = 'OutlineDoGFar';
    assert.throws(
      () => filter.build({ fullMask: texture(input), visibleMask: texture(input), uv: uv() }),
      /initialization failed/,
    );
    assert.equal(rttDispose.mock.callCount(), 18);
  } finally {
    if (name) {
      Object.defineProperty(RTTNode.prototype, 'name', name);
    } else {
      Reflect.deleteProperty(RTTNode.prototype, 'name');
    }
  }
});

test('style converts sRGB once, keeps its node and does not expose a mutable color', () => {
  const style = new OutlineStyle();
  const node = style.colorNode;
  const colors: string[] = [];
  const unsubscribe = style.onChange(() => colors.push(style.color));
  style.setColor('#808080');
  style.setColor('#808080');
  assert.equal(style.colorNode, node);
  assert.deepEqual(colors, ['#808080']);
  assert.ok(new Color(style.color).r < 0.22, 'hex input must decode to linear working space');
  for (const color of ['red', '#xyzxyz', '#fff', '808080']) {
    assert.throws(() => style.setColor(color), TypeError);
  }
  assert.equal(style.color, '#808080');
  unsubscribe();
  unsubscribe();
  style.setColor('#00ffff');
  assert.equal(colors.length, 1);
});

test('hidden opacity validates before publishing one uniform change', () => {
  const style = new OutlineStyle();
  const node = style.hiddenOpacityNode;
  let changes = 0;
  style.onChange(() => changes++);
  assert.equal(style.hiddenOpacity, 0.35);
  style.setHiddenOpacity(0.35);
  for (const value of [-1, 1.01, NaN, Infinity]) {
    assert.throws(() => style.setHiddenOpacity(value), RangeError);
  }
  assert.equal(changes, 0);
  assert.equal(style.hiddenOpacity, 0.35);
  style.setHiddenOpacity(0);
  style.setHiddenOpacity(0);
  assert.equal(changes, 1);
  assert.equal(style.hiddenOpacity, 0);
  assert.equal(style.hiddenOpacityNode, node);
});

test('dilation construction failure releases its target without disposing source masks', (t) => {
  const input = new DataTexture();
  const dispose = t.mock.method(input, 'dispose');
  const release = t.mock.method(RTTNode.prototype, 'dispose');
  const name = Object.getOwnPropertyDescriptor(RTTNode.prototype, 'name');
  Object.defineProperty(RTTNode.prototype, 'name', {
    configurable: true,
    set(value) {
      if (value === 'Outline dilation horizontal') {
        throw new Error('dilation initialization failed');
      }
    },
  });
  try {
    assert.throws(
      () =>
        new SeparableDilationOutline().build({
          fullMask: texture(input),
          visibleMask: texture(input),
          uv: uv(),
        }),
      /dilation initialization failed/,
    );
    assert.equal(release.mock.callCount(), 1);
    assert.equal(dispose.mock.callCount(), 0);
  } finally {
    if (name) {
      Object.defineProperty(RTTNode.prototype, 'name', name);
    } else {
      Reflect.deleteProperty(RTTNode.prototype, 'name');
    }
  }
});

test('each dilation graph owns its RTT and material, but borrows the source texture', (t) => {
  const targetDispose = t.mock.method(RenderTarget.prototype, 'dispose');
  const materialDispose = t.mock.method(NodeMaterial.prototype, 'dispose');
  const rttDispose = t.mock.method(RTTNode.prototype, 'dispose');
  const input = new DataTexture();
  let inputDisposals = 0;
  input.addEventListener('dispose', () => inputDisposals++);
  const source = { fullMask: texture(input), visibleMask: texture(input), uv: uv() };
  const filter = new SeparableDilationOutline();
  const first = filter.build(source);
  const second = filter.build(source);
  filter.configure({ threshold: 0.4, radius: 1 });
  first.dispose();
  first.dispose();
  assert.equal(rttDispose.mock.callCount(), 1);
  assert.equal(targetDispose.mock.callCount(), 1);
  assert.equal(materialDispose.mock.callCount(), 1);
  assert.equal(inputDisposals, 0);
  second.dispose();
  assert.equal(rttDispose.mock.callCount(), 2);
  assert.equal(targetDispose.mock.callCount(), 2);
  assert.equal(materialDispose.mock.callCount(), 2);
  input.dispose();
});

test('change signals isolate listener failures and keep unsubscribe idempotent', () => {
  const errors: unknown[] = [];
  const changes = createChangeSignal((error) => errors.push(error));
  const failure = new Error('listener failed');
  changes.subscribe(() => {
    throw failure;
  });
  let notifications = 0;
  const listener = () => {
    notifications++;
  };
  const unsubscribe = changes.subscribe(listener);
  changes.subscribe(listener);
  changes.emit();
  assert.equal(notifications, 1, 'the same listener is registered once');
  assert.deepEqual(errors, [failure]);
  unsubscribe();
  unsubscribe();
  changes.emit();
  assert.equal(notifications, 1);
  assert.deepEqual(errors, [failure, failure]);
});

test('editor settings read canonical parameters and detach from replaced filters and scopes', () => {
  const first = new Cross4Outline();
  const second = new Cross4Outline({ threshold: 0.4 });
  const selected = shallowRef(first);
  const snapshots: unknown[] = [];
  const scope = effectScope();
  scope.run(() => {
    const { parameters } = useOutlineParameters(() => selected.value);
    watch(parameters, (value) => snapshots.push(value), { immediate: true, flush: 'sync' });
    parameters.value = { threshold: 0.7 };
    assert.deepEqual(first.parameters, { threshold: 0.7 });
    assert.deepEqual(parameters.value, first.parameters);
    selected.value = second;
    assert.deepEqual(parameters.value, second.parameters);
  });
  const count = snapshots.length;
  first.configure({ threshold: 0.2 });
  assert.equal(snapshots.length, count, 'old filters must not trigger editor updates');
  second.configure({ threshold: 0.3 });
  assert.equal(snapshots.length, count + 1);
  scope.stop();
  second.configure({ threshold: 0.6 });
  assert.equal(snapshots.length, count + 1);
});
