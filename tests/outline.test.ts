import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Color, DataTexture, NodeMaterial, RenderTarget, RTTNode } from 'three/webgpu';
import { texture, uv } from 'three/tsl';
import { Cross4Outline } from '../src/viewer/outline/Cross4Outline.ts';
import { SeparableDilationOutline } from '../src/viewer/outline/SeparableDilationOutline.ts';
import { OutlineStyle } from '../src/viewer/outline/OutlineStyle.ts';
import { createChangeSignal } from '../src/viewer/outline/changeSignal.ts';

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

test('each dilation graph owns its RTT and material, but borrows the source texture', (t) => {
  const targetDispose = t.mock.method(RenderTarget.prototype, 'dispose');
  const materialDispose = t.mock.method(NodeMaterial.prototype, 'dispose');
  const rttDispose = t.mock.method(RTTNode.prototype, 'dispose');
  const input = new DataTexture();
  let inputDisposals = 0;
  input.addEventListener('dispose', () => inputDisposals++);
  const source = { mask: texture(input), uv: uv() };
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

test('change signals isolate listener failures and keep unsubscribe idempotent', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'reportError');
  const errors: unknown[] = [];
  Object.defineProperty(globalThis, 'reportError', {
    configurable: true,
    value: (error: unknown) => errors.push(error),
  });
  t.after(() => {
    if (original) {
      Object.defineProperty(globalThis, 'reportError', original);
    } else {
      Reflect.deleteProperty(globalThis, 'reportError');
    }
  });
  const changes = createChangeSignal();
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
