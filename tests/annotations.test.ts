import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  PerspectiveCamera,
  Sphere,
  Vector2,
  Vector3,
  WebGPUCoordinateSystem,
  WebGLCoordinateSystem,
} from 'three/webgpu';
import { compileAnnotationProbes } from '../src/viewer/annotationProbes.ts';
import { compileSplatAssembly } from '../src/viewer/CompiledSplatAssembly.ts';
import { PartRegistry } from '../src/viewer/PartRegistry.ts';
import { SplatAssembly } from '../src/viewer/SplatAssembly.ts';
import { PartAnnotations, type PartAnnotationsOptions } from '../src/viewer/PartAnnotations.ts';

function geometry(points: readonly number[], opacity = 255): BufferGeometry {
  const count = points.length / 3;
  const covariance = new Float32Array(count * 6);
  const colors = new Uint8ClampedArray(count * 4);
  for (let index = 0; index < count; index++) {
    covariance.set([0.01, 0, 0, 0.01, 0, 0.01], index * 6);
    colors.set([128, 128, 128, opacity], index * 4);
  }
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(points), 3))
    .setAttribute('covariance', new BufferAttribute(covariance, 6))
    .setAttribute('color', new BufferAttribute(colors, 4, true));
}

function camera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(50, 4 / 3, 0.01, 100);
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

function observer(
  t: TestContext,
  sources: ReadonlyMap<string, BufferGeometry>,
  overrides: Partial<PartAnnotationsOptions<string>> = {},
) {
  const compiled = compileSplatAssembly(
    sources,
    new PartRegistry([...sources.keys()].map((key) => ({ key, url: key, interactive: true }))),
    { rotation: [0, 0, 0] },
  );
  const view = camera();
  const object = new Group();
  const errors: unknown[] = [];
  const options = {
    compiled,
    camera: view,
    object,
    pick: () => null,
    now: () => 0,
    onError: (error: unknown) => errors.push(error),
    ...overrides,
  };
  const annotations = new PartAnnotations(options);
  t.after(() => {
    compiled.dispose();
    for (const source of sources.values()) {
      source.dispose();
    }
  });
  return { annotations, compiled, view: options.camera, object: options.object, errors };
}

test('compilation trims anchor outliers but samples the full cloud without modifying attributes', (t) => {
  const points = Array.from({ length: 100 }, (_, i) => [
    (i % 10) / 10,
    Math.floor(i / 10) / 10,
    0,
  ]).flat();
  points.push(100, 0, 0);
  const input = geometry(points);
  t.after(() => input.dispose());
  const result = compileAnnotationProbes(input, 10)!;
  assert.deepEqual(result, compileAnnotationProbes(input, 10));
  assert.equal(result.probes.length, 16);
  assert.equal(new Set(result.probes).size, 16);
  assert.ok(result.anchor < 110);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.probes));
  assert.deepEqual([...input.getAttribute('position').array], [...new Float32Array(points)]);
  // Independent representatives must reach the cloud's outer cells, not just the anchor's neighborhood.
  const positions = result.probes.map((index) =>
    new Vector3().fromBufferAttribute(input.getAttribute('position'), index - 10),
  );
  assert.ok(positions.some((point) => point.x > 0.7));
  assert.ok(positions.some((point) => point.x < 0.2));
});

test('empty, faint, zero-size and coincident clouds have bounded annotation geometry', (t) => {
  const empty = geometry([]),
    faint = geometry([0, 0, 0], 50),
    zero = geometry([0, 0, 0]),
    coincident = geometry(Array(300).fill(0));
  zero.getAttribute('covariance').array.fill(0);
  t.after(() => [empty, faint, zero, coincident].forEach((value) => value.dispose()));
  for (const source of [empty, faint, zero]) {
    assert.equal(compileAnnotationProbes(source, 0), null);
  }
  assert.deepEqual(compileAnnotationProbes(coincident, 7), { anchor: 7, probes: [7] });
});

for (const [name, points] of [
  [
    'ring',
    Array.from({ length: 128 }, (_, i) => [
      Math.cos((i * Math.PI) / 64),
      Math.sin((i * Math.PI) / 64),
      0,
    ]).flat(),
  ],
  ['paired', Array.from({ length: 128 }, (_, i) => [i % 2 ? -1 : 1, i / 64 - 1, 0]).flat()],
  [
    'U-shaped',
    Array.from({ length: 128 }, (_, i) => [
      Math.cos((i * Math.PI) / 127),
      Math.sin((i * Math.PI) / 127),
      0,
    ]).flat(),
  ],
  ['long', Array.from({ length: 128 }, (_, i) => [i / 10, 0, 0]).flat()],
] as const) {
  test(`${name} anchors are real, deterministic source splats`, (t) => {
    const source = geometry(points);
    t.after(() => source.dispose());
    const result = compileAnnotationProbes(source, 0)!;
    assert.ok(
      Number.isInteger(result.anchor) && result.anchor >= 0 && result.anchor < points.length / 3,
    );
    assert.deepEqual(result, compileAnnotationProbes(source, 0));
  });
}

test('every probe contributes to visibility while rejected probes never replace the anchor', (t) => {
  const source = geometry(Array.from({ length: 64 }, (_, i) => [i / 32 - 1, 0, 0]).flat());
  let calls = 0;
  let mode = 0;
  const { annotations, compiled, view } = observer(t, new Map([['part', source]]), {
    pick: () => {
      calls++;
      return mode === 0 ? (calls <= 8 ? 'part' : null) : null;
    },
  });
  const first = annotations.observe(0).annotations[0]!;
  assert.equal(calls, 16);
  assert.equal(first.visibility, 0.5);
  const anchor = compiled.copyPartAnnotationAnchor('part', new Vector3())!.project(view);
  compiled.forEachPartAnnotationProbe('part', (...args) => {
    assert.equal(args.length, 1, 'owned arrays must not escape through callback arguments');
  });
  assert.equal(first.u, (anchor.x + 1) / 2);
  mode = 1;
  calls = 0;
  view.position.x += 0.2;
  view.lookAt(0, 0, 0);
  view.updateMatrixWorld();
  const between = annotations.observe(10);
  assert.equal(calls, 0);
  assert.equal(between.annotations[0]!.visibility, 0.5);
  assert.notEqual(between.annotations[0]!.u, first.u);
  assert.equal(between.nextUpdateAt, 50);
  const final = annotations.observe(50);
  assert.equal(calls, 16);
  assert.equal(final.annotations[0]!.visibility, 0);
  assert.equal(final.nextUpdateAt, null);
  assert.equal(final.annotations[0]!.u, between.annotations[0]!.u);
  assert.ok(Object.isFrozen(final.annotations) && Object.isFrozen(final.annotations[0]));
});

test('round-robin caps two complete parts, catches up after stopping and then sleeps', (t) => {
  const keys = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const rays: string[] = [];
  const sources = new Map(keys.map((key, index) => [key, geometry([index / 10, 0, 0])]));
  const { annotations, view } = observer(t, sources, {
    pick: () => {
      rays.push('ray');
      return null;
    },
  });
  for (const time of [0, 8, 16, 24]) {
    const before = rays.length;
    const result = annotations.observe(time);
    assert.ok(rays.length - before <= 2);
    assert.equal(result.nextUpdateAt, time === 24 ? null : time);
  }
  assert.equal(rays.length, 7);
  annotations.observe(30);
  assert.equal(rays.length, 7);
  view.position.x += 0.1;
  view.updateMatrixWorld();
  assert.equal(annotations.observe(32).nextUpdateAt, 50);
  for (const time of [50, 58, 66, 74]) {
    annotations.observe(time);
  }
  assert.equal(rays.length, 14);
  assert.equal(annotations.observe(100).nextUpdateAt, null);
  assert.equal(rays.length, 14);
  annotations.reset();
  annotations.observe(101);
  assert.equal(rays.length, 16, 'restoration starts a new epoch immediately');
});

test('a slow part completes atomically and stops the tick before the next part', (t) => {
  let elapsed = 0;
  let rays = 0;
  const { annotations } = observer(
    t,
    new Map(
      ['a', 'b', 'c'].map((key) => [
        key,
        geometry(Array.from({ length: 32 }, (_, i) => [i / 32, 0, 0]).flat()),
      ]),
    ),
    {
      now: () => elapsed,
      pick: () => {
        elapsed += 0.2;
        rays++;
        return 'a';
      },
    },
  );
  const result = annotations.observe(0);
  assert.equal(rays, 16);
  assert.equal(result.annotations[0]!.visibility, 1);
  assert.equal(result.annotations[1]!.visibility, 0);
  assert.equal(result.nextUpdateAt, 0);
});

test('a failed query preserves the whole previous measurement and respects retry cooldown', (t) => {
  let fail = false,
    calls = 0;
  const { annotations, view, errors } = observer(
    t,
    new Map([['part', geometry(Array.from({ length: 32 }, (_, i) => [i / 32, 0, 0]).flat())]]),
    {
      pick: () => {
        calls++;
        if (fail && calls === 8) {
          throw new Error('query failed');
        }
        return fail ? null : 'part';
      },
    },
  );
  assert.equal(annotations.observe(0).annotations[0]!.visibility, 1);
  fail = true;
  calls = 0;
  view.position.x += 0.1;
  view.updateMatrixWorld();
  const failed = annotations.observe(50);
  assert.equal(failed.annotations[0]!.visibility, 1);
  assert.equal(failed.nextUpdateAt, 100);
  assert.equal(errors.length, 1);
  annotations.observe(75);
  assert.equal(calls, 8);
  fail = false;
  assert.equal(annotations.observe(100).nextUpdateAt, null);
});

for (const coordinateSystem of [WebGLCoordinateSystem, WebGPUCoordinateSystem]) {
  test(`body occlusion changes visibility but leaves the canonical projection present (${coordinateSystem})`, (t) => {
    const body = geometry([0, 0, 1]),
      part = geometry([0, 0, 0]);
    const compiled = compileSplatAssembly(
      new Map([
        ['body', body],
        ['part', part],
      ]),
      new PartRegistry([
        { key: 'body', url: 'body', interactive: false },
        { key: 'part', url: 'part', interactive: true },
      ]),
      { rotation: [0, 0, 0] },
    );
    const view = camera();
    view.coordinateSystem = coordinateSystem;
    view.updateProjectionMatrix();
    const assembly = new SplatAssembly(compiled, view);
    t.after(() => {
      assembly.dispose();
      body.dispose();
      part.dispose();
    });
    assert.equal(assembly.observeAnnotations(0).annotations[0]!.visibility, 0);
    view.position.z = -5;
    view.lookAt(0, 0, 0);
    view.updateMatrixWorld();
    assert.equal(assembly.observeAnnotations(50).annotations[0]!.visibility, 1);
    view.far = 1;
    view.updateProjectionMatrix();
    assert.deepEqual(assembly.observeAnnotations(100).annotations, []);
    assembly.dispose();
    assert.deepEqual(assembly.observeAnnotations(150), { annotations: [], nextUpdateAt: null });
  });

  for (const [name, bodyDepth, partDepth, expected] of [
    ['body entry before near', 1.1, 2, null],
    ['body before near', 0.5, 2, 'part'],
    ['body overlaps near', 0.9, 2, 'part'],
    ['part entry before near', null, 1.1, 'part'],
    ['part center before near', null, 0.9, null],
    ['part center beyond far', null, 3.1, null],
    ['part exit beyond far', null, 2.9, 'part'],
  ] as const) {
    test(`${name}, convention ${coordinateSystem}`, (t) => {
      const point = (depth: number) => [0.4 * depth, 0, -depth];
      const part = geometry(point(partDepth)),
        body = geometry(bodyDepth === null ? [10, 0, -2] : point(bodyDepth));
      const compiled = compileSplatAssembly(
        new Map([
          ['body', body],
          ['part', part],
        ]),
        new PartRegistry([
          { key: 'body', url: 'body', interactive: false },
          { key: 'part', url: 'part', interactive: true },
        ]),
        { rotation: [0, 0, 0] },
      );
      const view = new PerspectiveCamera(50, 4 / 3, 1, 3);
      view.coordinateSystem = coordinateSystem;
      view.updateProjectionMatrix();
      view.updateMatrixWorld();
      const assembly = new SplatAssembly(compiled, view);
      t.after(() => {
        assembly.dispose();
        body.dispose();
        part.dispose();
      });
      const projected = new Vector3(...point(partDepth)).project(view);
      assert.equal(assembly.pick(new Vector2(projected.x, projected.y)), expected);
      const observed = assembly.observeAnnotations(0).annotations;
      if (partDepth < 1 || partDepth > 3) {
        assert.deepEqual(observed, []);
      } else {
        assert.equal(observed[0]!.visibility, expected === null ? 0 : 1);
      }
    });
  }
}

test('world transforms, depth and off-screen coordinates follow the rendered geometry', (t) => {
  const { annotations, compiled, object, view } = observer(
    t,
    new Map([['part', geometry([1, 2, 0])]]),
    { pick: () => 'part' },
  );
  const parent = new Group();
  parent.position.set(2, 1, -3);
  parent.rotation.y = 0.3;
  parent.scale.set(2, 1, 3);
  parent.add(object);
  object.rotation.z = 0.2;
  object.position.set(1, 0, 0);
  parent.updateMatrixWorld(true);
  const point = compiled
    .copyPartAnnotationAnchor('part', new Vector3())!
    .applyMatrix4(object.matrixWorld);
  view.position.copy(point).add(new Vector3(0, 0, 5));
  view.lookAt(point);
  view.updateMatrixWorld();
  let pin = annotations.observe(0).annotations[0]!;
  assert.ok(Math.abs(pin.u - 0.5) < 1e-8 && Math.abs(pin.v - 0.5) < 1e-8);
  const bounds = compiled.getLocalBounds(new Sphere()).applyMatrix4(object.matrixWorld);
  const anchorDepth = -point.clone().applyMatrix4(view.matrixWorldInverse).z;
  const centerDepth = -bounds.center.applyMatrix4(view.matrixWorldInverse).z;
  assert.ok(
    Math.abs(pin.depth - (anchorDepth - centerDepth + bounds.radius) / (2 * bounds.radius)) < 1e-8,
  );
  parent.position.x += 5;
  parent.updateMatrixWorld(true);
  pin = annotations.observe(10).annotations[0]!;
  assert.ok(pin.u > 1, 'off-screen anchors must never stick to the screen edge');
});

test('the renderer minimum center depth applies even when near is smaller', (t) => {
  const view = new PerspectiveCamera(50, 1, 0.001, 1);
  view.updateMatrixWorld();
  const { annotations } = observer(t, new Map([['part', geometry([0, 0, -0.005])]]), {
    camera: view,
    pick: () => 'part',
  });
  assert.deepEqual(annotations.observe(0).annotations, []);
  view.position.z = 0.02;
  view.updateMatrixWorld();
  assert.equal(annotations.observe(50).annotations[0]!.visibility, 1);
});

test('center clipping stays in camera space under a nonuniform parent transform', (t) => {
  const body = geometry([0, 0, -1.1]),
    part = geometry([0, 0, -2]);
  const compiled = compileSplatAssembly(
    new Map([
      ['body', body],
      ['part', part],
    ]),
    new PartRegistry([
      { key: 'body', url: 'body', interactive: false },
      { key: 'part', url: 'part', interactive: true },
    ]),
    { rotation: [0.2, 0.6, 0.1], position: [3, 4, 5], scale: 2 },
  );
  const view = new PerspectiveCamera(50, 1, 1, 100);
  const assembly = new SplatAssembly(compiled, view);
  t.after(() => {
    assembly.dispose();
    body.dispose();
    part.dispose();
  });
  const parent = new Group();
  parent.position.set(-4, 2, 1);
  parent.rotation.z = 0.3;
  parent.scale.set(2, 1, 3);
  parent.add(assembly.object);
  parent.updateMatrixWorld(true);
  const origin = new Vector3().applyMatrix4(assembly.object.matrixWorld);
  const target = new Vector3(0, 0, -1).applyMatrix4(assembly.object.matrixWorld);
  view.position.copy(origin);
  view.lookAt(target);
  view.near = origin.distanceTo(target);
  view.updateProjectionMatrix();
  view.updateMatrixWorld();
  assert.equal(assembly.pick(new Vector2()), null);
  assert.equal(assembly.observeAnnotations(0).annotations[0]!.visibility, 0);
  view.near *= 1.2;
  view.updateProjectionMatrix();
  assert.equal(assembly.pick(new Vector2()), 'part');
  assert.equal(assembly.observeAnnotations(50).annotations[0]!.visibility, 1);
});

test('lateral distance and camera dolly do not distort normalized depth', (t) => {
  const { annotations, view } = observer(
    t,
    new Map([
      ['a', geometry([-1, 0, 0])],
      ['b', geometry([2, 0, 0])],
    ]),
  );
  const first = annotations.observe(0).annotations;
  assert.equal(first[0]!.depth, 0.5);
  assert.equal(first[1]!.depth, 0.5);
  view.position.z = 10;
  view.updateMatrixWorld();
  const second = annotations.observe(10).annotations;
  assert.equal(second[0]!.depth, 0.5);
  assert.equal(second[1]!.depth, 0.5);
});
