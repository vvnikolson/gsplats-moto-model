import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import * as tsl from 'three/tsl';
import { DataTexture, RTTNode } from 'three/webgpu';

const allocate = mock.fn(tsl.rtt);
const createFunction = mock.fn(tsl.Fn);
mock.module('three/tsl', {
  namedExports: { ...tsl, rtt: allocate, Fn: createFunction },
});
const { PyramidDoGOutline } = await import('../src/engine/outline/filters/PyramidDoGOutline.ts');
const { SeparableDilationOutline } =
  await import('../src/engine/outline/filters/SeparableDilationOutline.ts');

for (const count of [2, 4]) {
  void test(`DoG releases ${count} owned targets when the next allocation fails`, (t) => {
    const input = new DataTexture();
    t.after(() => input.dispose());
    const sourceDispose = t.mock.method(input, 'dispose');
    const released = t.mock.method(RTTNode.prototype, 'dispose');
    const failure = new Error('RTT allocation failed');
    allocate.mock.mockImplementationOnce(() => {
      throw failure;
    }, allocate.mock.callCount() + count);
    assert.throws(
      () =>
        new PyramidDoGOutline().build({
          fullMask: tsl.texture(input),
          visibleMask: tsl.texture(input),
          uv: tsl.uv(),
        }),
      (error) => error === failure,
    );
    const owned = allocate.mock.calls.slice(-count - 1, -1).map((call) => call.result);
    assert.deepEqual(
      released.mock.calls.map((call) => call.this),
      owned,
    );
    assert.equal(new Set(owned).size, count);
    assert.equal(sourceDispose.mock.callCount(), 0);
  });
}

void test('dilation releases its target if final graph construction fails', (t) => {
  const input = new DataTexture();
  t.after(() => input.dispose());
  const sourceDispose = t.mock.method(input, 'dispose');
  const released = t.mock.method(RTTNode.prototype, 'dispose');
  const failure = new Error('TSL function construction failed');
  createFunction.mock.mockImplementationOnce(() => {
    throw failure;
  }, createFunction.mock.callCount() + 1);
  assert.throws(
    () =>
      new SeparableDilationOutline().build({
        fullMask: tsl.texture(input),
        visibleMask: tsl.texture(input),
        uv: tsl.uv(),
      }),
    (error) => error === failure,
  );
  assert.deepEqual(
    released.mock.calls.map((call) => call.this),
    [allocate.mock.calls.at(-1)!.result],
  );
  assert.equal(sourceDispose.mock.callCount(), 0);
});
