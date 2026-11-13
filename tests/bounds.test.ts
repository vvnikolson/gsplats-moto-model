import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  PerspectiveCamera,
  Sphere,
  Vector3,
} from 'three/webgpu';
import { AssemblyLoader } from '../src/engine/splats/AssemblyLoader.ts';
import { compileSplatAssembly } from '../src/engine/splats/CompiledSplatAssembly.ts';
import { PartRegistry } from '../src/engine/splats/PartRegistry.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';

function splat(
  position: readonly [number, number, number],
  covariance: readonly [number, number, number, number, number, number],
  opacity = 255,
): BufferGeometry {
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(position), 3))
    .setAttribute('covariance', new BufferAttribute(new Float32Array(covariance), 6))
    .setAttribute(
      'color',
      new BufferAttribute(new Uint8ClampedArray([128, 128, 128, opacity]), 4, true),
    );
}

void test('one splat has nonzero bounds that contain its covariance extents', async (t) => {
  const input = splat([1, 2, 3], [4, 0, 0, 1, 0, 9]);
  const compiled = await new AssemblyLoader({ load: async () => input }).load(
    {
      parts: [{ key: 'part', url: 'part.spz', interactive: true }],
      rootTransform: { rotation: [0, 0, 0] },
    },
    new AbortController().signal,
  );
  t.after(() => compiled.dispose());
  const target = new Sphere();
  assert.equal(compiled.getLocalBounds(target), target);
  assert.deepEqual(target.center, new Vector3(1, 2, 3));
  for (const point of [
    [-3, 2, 3],
    [5, 2, 3],
    [1, 0, 3],
    [1, 4, 3],
    [1, 2, -3],
    [1, 2, 9],
  ]) {
    assert.ok(target.containsPoint(new Vector3(...point)), `missing extent ${point.join(',')}`);
  }
  const part = new Sphere();
  assert.equal(compiled.getPartLocalBounds('part', part), part);
  assert.deepEqual(part, target);
});

void test('part bounds stay separate; whole bounds include occluders and faint splats', async (t) => {
  const inputs = new Map([
    ['body.spz', splat([-20, 0, 0], [1, 0, 0, 1, 0, 1])],
    ['part.spz', splat([4, 2, 0], [1, 0, 0, 1, 0, 1], 1)],
    ['other.spz', splat([30, 0, 0], [1, 0, 0, 1, 0, 1])],
  ]);
  const compiled = await new AssemblyLoader({ load: async (url) => inputs.get(url)! }).load(
    {
      parts: [
        { key: 'body', url: 'body.spz', interactive: false },
        { key: 'part', url: 'part.spz', interactive: true },
        { key: 'other', url: 'other.spz', interactive: true },
      ],
      rootTransform: { rotation: [0, 0, 0] },
    },
    new AbortController().signal,
  );
  t.after(() => compiled.dispose());
  const whole = compiled.getLocalBounds(new Sphere());
  assert.ok(whole.containsPoint(new Vector3(-22, 0, 0)));
  assert.ok(whole.containsPoint(new Vector3(32, 0, 0)));
  const part = compiled.getPartLocalBounds('part', new Sphere())!;
  assert.deepEqual(part.center, new Vector3(4, 2, 0));
  assert.ok(part.radius > 0, 'picking opacity thresholds must not affect framing');
  assert.equal(part.containsPoint(new Vector3(30, 0, 0)), false);
  const unchanged = new Sphere(new Vector3(9, 8, 7), 6);
  const before = unchanged.clone();
  assert.equal(compiled.getPartLocalBounds('body', unchanged), null);
  // @ts-expect-error Unknown keys must also be rejected at runtime.
  assert.equal(compiled.getPartLocalBounds('missing', unchanged), null);
  assert.deepEqual(unchanged, before);
  // Returned spheres are caller-owned; later reads must not inherit their mutations.
  const expectedPart = part.clone();
  part.center.set(100, 100, 100);
  part.radius = 100;
  whole.center.set(200, 200, 200);
  whole.radius = 200;
  assert.deepEqual(compiled.getPartLocalBounds('part', new Sphere()), expectedPart);
  assert.ok(compiled.getLocalBounds(new Sphere()).containsPoint(new Vector3(-22, 0, 0)));
});

void test('whole bounds enclose the union of part boxes rather than the union of part spheres', async (t) => {
  const inputs = new Map([
    ['body.spz', splat([-10, 0, 0], [4, 0, 0, 0, 0, 0])],
    ['part.spz', splat([10, 3, 0], [0, 0, 0, 1, 0, 0], 0)],
  ]);
  const compiled = await new AssemblyLoader({ load: async (url) => inputs.get(url)! }).load(
    {
      parts: [
        { key: 'body', url: 'body.spz', interactive: false },
        { key: 'part', url: 'part.spz', interactive: true },
      ],
      rootTransform: { rotation: [0, 0, 0] },
    },
    new AbortController().signal,
  );
  t.after(() => compiled.dispose());
  // Union: [-14, 0, 0] to [10, 5, 0]. Spheres would inflate the unused axes.
  const whole = compiled.getLocalBounds(new Sphere());
  assert.deepEqual(whole.center, new Vector3(-2, 2.5, 0));
  assert.ok(Math.abs(whole.radius - Math.sqrt(601) / 2) < 1e-12);
  assert.deepEqual(
    compiled.getPartLocalBounds('part', new Sphere()),
    new Sphere(new Vector3(10, 3, 0), 2),
  );
});

void test('world bounds apply current root and parent transforms without changing local bounds', async (t) => {
  const compiled = await new AssemblyLoader({
    load: async () => splat([2, 0, 0], [4, 0, 0, 1, 0, 1]),
  }).load(
    {
      parts: [{ key: 'part', url: 'part.spz', interactive: true }],
      rootTransform: { rotation: [0, 0, Math.PI / 2], position: [5, 6, 7], scale: 2 },
    },
    new AbortController().signal,
  );
  const assembly = new SplatAssembly(compiled, new PerspectiveCamera(), console.error, () =>
    performance.now(),
  );
  t.after(() => assembly.dispose());
  const local = compiled.getPartLocalBounds('part', new Sphere())!;
  const parent = new Group();
  parent.add(assembly.object);
  parent.position.set(10, -3, 1);
  parent.rotation.z = Math.PI / 2;
  parent.scale.setScalar(3);
  // No scene traversal here: the query must update stale ancestor matrices itself.
  const target = new Sphere();
  assert.equal(assembly.getPartWorldBounds('part', target), target);
  assert.ok(target.center.distanceTo(new Vector3(-20, 12, 22)) < 1e-12);
  assert.ok(Math.abs(target.radius - local.radius * 6) < 1e-12);
  const first = target.clone();
  assert.deepEqual(assembly.getPartWorldBounds('part', target), first);
  assert.deepEqual(compiled.getPartLocalBounds('part', new Sphere()), local);
  parent.position.x += 10;
  assert.equal(assembly.getWorldBounds(target), target);
  assert.ok(target.center.distanceTo(new Vector3(-10, 12, 22)) < 1e-12);
  assert.ok(Math.abs(target.radius - local.radius * 6) < 1e-12);
  const unchanged = target.clone();
  // @ts-expect-error Unknown keys must also be rejected at runtime.
  assert.equal(assembly.getPartWorldBounds('missing', target), null);
  assert.deepEqual(target, unchanged);
});

void test('rotated anisotropic splats fit inside their source bounds', async (t) => {
  // A long axis rotated 45 degrees in XY: covariance is R * diag(9, 1, 0) * R^T.
  const compiled = await new AssemblyLoader({
    load: async () => splat([0, 0, 0], [5, 4, 0, 5, 0, 0]),
  }).load(
    {
      parts: [{ key: 'part', url: 'part.spz', interactive: true }],
      rootTransform: { rotation: [0, 0, 0] },
    },
    new AbortController().signal,
  );
  t.after(() => compiled.dispose());
  const bounds = compiled.getPartLocalBounds('part', new Sphere())!;
  for (let step = 0; step < 64; step++) {
    const angle = (step / 64) * Math.PI * 2;
    const x = 6 * Math.cos(angle);
    const y = 2 * Math.sin(angle);
    const point = new Vector3((x - y) / Math.SQRT2, (x + y) / Math.SQRT2, 0);
    assert.ok(bounds.containsPoint(point));
  }
});

void test('all splats of one part contribute to the same bounds', async (t) => {
  const input = splat([0, 0, 0], [1, 0, 0, 1, 0, 1]);
  input.setAttribute('position', new BufferAttribute(new Float32Array([-3, 0, 0, 3, 0, 0]), 3));
  input.setAttribute(
    'covariance',
    new BufferAttribute(new Float32Array([1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 0, 1]), 6),
  );
  input.setAttribute(
    'color',
    new BufferAttribute(new Uint8ClampedArray([128, 128, 128, 255, 128, 128, 128, 255]), 4, true),
  );
  const compiled = await new AssemblyLoader({ load: async () => input }).load(
    {
      parts: [{ key: 'part', url: 'part.spz', interactive: true }],
      rootTransform: { rotation: [0, 0, 0] },
    },
    new AbortController().signal,
  );
  t.after(() => compiled.dispose());
  const bounds = compiled.getPartLocalBounds('part', new Sphere())!;
  assert.deepEqual(bounds.center, new Vector3());
  assert.ok(bounds.containsPoint(new Vector3(-5, 0, 0)));
  assert.ok(bounds.containsPoint(new Vector3(5, 0, 0)));
});

for (const invalid of ['position', 'covariance', 'variance', 'count', 'overflow'] as const) {
  void test(`invalid ${invalid} rejects loading and disposes each allocated geometry once`, async (t) => {
    const input = splat([0, 0, 0], [1, 0, 0, 1, 0, 1]);
    if (invalid === 'position') {
      input.getAttribute('position').setX(0, Infinity);
    } else if (invalid === 'covariance') {
      input.getAttribute('covariance').setComponent(0, 1, NaN);
    } else if (invalid === 'variance') {
      input.getAttribute('covariance').setComponent(0, 0, -1);
    } else if (invalid === 'count') {
      input.setAttribute('covariance', new BufferAttribute(new Float32Array(12), 6));
    } else {
      input.setAttribute(
        'position',
        new BufferAttribute(new Float64Array([Number.MAX_VALUE, 0, 0]), 3),
      );
    }
    const dispose = t.mock.method(BufferGeometry.prototype, 'dispose');
    await assert.rejects(
      new AssemblyLoader({ load: async () => input }).load(
        {
          parts: [{ key: 'part', url: 'part.spz', interactive: true }],
          rootTransform: { rotation: [0, 0, 0] },
        },
        new AbortController().signal,
      ),
      /Nonfinite splat|Negative splat|matching position|bounds must be finite/,
    );
    const disposals = dispose.mock.calls.map((call) => call.this);
    assert.equal(disposals.length, 1);
    assert.equal(new Set(disposals).size, 1);
    assert.equal(disposals.includes(input), true);
  });
}

void test('source geometry cannot supply its own part IDs', () => {
  const input = splat([0, 0, 0], [1, 0, 0, 1, 0, 1]);
  input.setAttribute('partId', new BufferAttribute(new Uint8Array([2]), 1));
  const registry = new PartRegistry([{ key: 'part', url: 'part.spz', interactive: true }]);
  assert.throws(
    () => compileSplatAssembly(new Map([['part', input]]), registry, { rotation: [0, 0, 0] }),
    /Part IDs belong to assembly compilation/,
  );
  input.dispose();
});
