import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  BufferAttribute,
  BufferGeometry,
  Object3D,
  PerspectiveCamera,
  Sphere,
  Vector2,
  Vector3,
  WebGPUCoordinateSystem,
  WebGLCoordinateSystem,
} from 'three/webgpu';
import { AnnotationSystem } from '../src/engine/annotations/AnnotationSystem.ts';
import {
  EMPTY_ANNOTATION_SNAPSHOT,
  type AnnotationSnapshot,
} from '../src/engine/annotations/index.ts';
import {
  compileSplatAssembly,
  type CompiledSplatAssembly,
} from '../src/engine/splats/CompiledSplatAssembly.ts';
import { PartRegistry } from '../src/engine/splats/PartRegistry.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import { sampleSpatialRegions } from '../src/math/spatial-sampling.ts';

void test('compiled annotations own coordinates and retain normalized attribute precision', (t) => {
  const input = geometry([0, 0, 0, 0, 0, 0]);
  const positions = new BufferAttribute(new Int16Array([1, 2, 3, 4, 5, 6]), 3, true);
  input.setAttribute('position', positions);
  t.after(() => input.dispose());
  const compiled = compilePart(input);
  t.after(() => compiled.dispose());
  const expected = [0, 1].map((index) => {
    const point = new Vector3().fromBufferAttribute(positions, index).toArray();
    return new Float64Array([...point, ...point]);
  });
  assert.notEqual(expected[0]![0], Math.fround(expected[0]![0]));
  assert.deepEqual(compiled.annotations.parts, [{ partKey: 'part', regions: expected }]);
  positions.array.fill(0);
  compiled.mergedGeometry.getAttribute('position').array.fill(0);
  assert.deepEqual(compiled.annotations.parts, [{ partKey: 'part', regions: expected }]);
  const bounds = compiled.getLocalBounds(new Sphere());
  const localBounds = [...bounds.center.toArray(), bounds.radius];
  bounds.radius = 100;
  assert.deepEqual(compiled.annotations.localBounds, localBounds);
});

function regions(snapshot: AnnotationSnapshot<string>) {
  return snapshot.parts.flatMap((part) =>
    part.regions.map((region) => ({ ...region, partKey: part.partKey })),
  );
}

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

function compilePart(input: BufferGeometry): CompiledSplatAssembly<'part'> {
  return compileSplatAssembly(
    new Map([['part', input]]),
    new PartRegistry([{ key: 'part', url: 'part', interactive: true }]),
    { rotation: [0, 0, 0] },
  );
}

function observeAssembly<K extends string>(
  t: TestContext,
  compiled: CompiledSplatAssembly<K>,
  assembly: SplatAssembly<K>,
  view: PerspectiveCamera,
): (timeMs: number) => AnnotationSnapshot<K> {
  const errors: unknown[] = [];
  const system = new AnnotationSystem<K>(view, (error) => errors.push(error));
  t.after(() => {
    system.dispose();
    assert.deepEqual(errors, []);
  });
  system.setTarget({
    data: compiled.annotations,
    object: assembly.object,
    preparePick: assembly.preparePick,
  });
  let snapshot: AnnotationSnapshot<K> = EMPTY_ANNOTATION_SNAPSHOT;
  system.onAnnotations((value) => (snapshot = value));
  return (timeMs) => {
    system.observe(timeMs, () => 0);
    return snapshot;
  };
}

function camera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(50, 4 / 3, 0.01, 100);
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

void test('compilation trims anchor outliers but samples the full cloud without modifying attributes', (t) => {
  const points = Array.from({ length: 100 }, (_, i) => [
    (i % 10) / 10,
    Math.floor(i / 10) / 10,
    0,
  ]).flat();
  points.push(100, 0, 0);
  const input = geometry(points);
  t.after(() => input.dispose());
  const attribute = input.getAttribute('position');
  const indices = Array.from({ length: attribute.count }, (_, index) => index);
  const result = sampleSpatialRegions(attribute.array, indices.slice(), 10)!;
  assert.deepEqual(result, sampleSpatialRegions(attribute.array, indices, 10));
  const probes = result.flatMap((region) => region.probes);
  assert.equal(result.length, 4);
  assert.equal(probes.length, 16);
  assert.equal(new Set(probes).size, 16);
  assert.ok(result.every((region) => region.anchor < 110 && region.probes.includes(region.anchor)));
  assert.ok(
    Object.isFrozen(result) &&
      result.every((region) => Object.isFrozen(region) && Object.isFrozen(region.probes)),
  );
  assert.deepEqual([...input.getAttribute('position').array], [...new Float32Array(points)]);
  const compiled = compilePart(input);
  t.after(() => compiled.dispose());
  assert.deepEqual(
    compiled.annotations.parts[0]?.regions,
    result.map(({ anchor, probes }) =>
      Float64Array.from(
        [anchor, ...probes].flatMap((index) =>
          new Vector3().fromBufferAttribute(attribute, index - 10).toArray(),
        ),
      ),
    ),
  );
  // Independent representatives must reach the cloud's outer cells, not just the anchor's neighborhood.
  const positions = probes.map((index) =>
    new Vector3().fromBufferAttribute(input.getAttribute('position'), index - 10),
  );
  assert.ok(positions.some((point) => point.x > 0.7));
  assert.ok(positions.some((point) => point.x < 0.2));
});

void test('empty, faint, zero-size and coincident clouds have bounded annotation geometry', (t) => {
  const empty = geometry([]),
    faint = geometry([0, 0, 0], 50),
    zero = geometry([0, 0, 0]),
    coincident = geometry(Array(300).fill(0));
  zero.getAttribute('covariance').array.fill(0);
  t.after(() => [empty, faint, zero, coincident].forEach((value) => value.dispose()));
  assert.equal(sampleSpatialRegions(empty.getAttribute('position').array, [], 0), null);
  for (const source of [faint, zero]) {
    const compiled = compilePart(source);
    t.after(() => compiled.dispose());
    assert.deepEqual(compiled.annotations.parts, []);
    assert.equal(compiled.annotations.coverage.length, 1);
  }
  const compiled = compilePart(coincident);
  t.after(() => compiled.dispose());
  assert.deepEqual(compiled.annotations.parts[0]?.regions, [new Float64Array(6)]);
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
  void test(`${name} anchors are real, deterministic source splats`, (t) => {
    const source = geometry(points);
    t.after(() => source.dispose());
    const first = compilePart(source);
    const second = compilePart(source);
    t.after(() => {
      first.dispose();
      second.dispose();
    });
    const result = first.annotations.parts[0]!.regions;
    const packed = source.getAttribute('position').array;
    assert.ok(
      result.every(([x, y, z]) =>
        packed.some(
          (value, index) =>
            index % 3 === 0 && value === x && packed[index + 1] === y && packed[index + 2] === z,
        ),
      ),
    );
    assert.deepEqual(result, second.annotations.parts[0]?.regions);
  });
}

for (const coordinateSystem of [WebGLCoordinateSystem, WebGPUCoordinateSystem]) {
  void test(`body occlusion removes annotations and reopening restores them (${coordinateSystem})`, (t) => {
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
    const observe = observeAssembly(t, compiled, assembly, view);
    t.after(() => {
      assembly.dispose();
      body.dispose();
      part.dispose();
    });
    const occluded = regions(observe(0));
    assert.ok(occluded.length > 0);
    assert.ok(occluded.every((region) => region.visibility === 0));
    view.position.z = -5;
    view.lookAt(0, 0, 0);
    view.updateMatrixWorld();
    assert.equal(regions(observe(50))[0]!.visibility, 1);
    view.far = 1;
    view.updateProjectionMatrix();
    assert.deepEqual(regions(observe(100)), []);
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
    void test(`${name}, convention ${coordinateSystem}`, (t) => {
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
      const observe = observeAssembly(t, compiled, assembly, view);
      t.after(() => {
        assembly.dispose();
        body.dispose();
        part.dispose();
      });
      const projected = new Vector3(...point(partDepth)).project(view);
      assert.equal(assembly.pick(new Vector2(projected.x, projected.y)), expected);
      const observed = regions(observe(0));
      if (partDepth < 1 || partDepth > 3) {
        assert.deepEqual(observed, []);
      } else {
        assert.deepEqual(
          observed.filter((region) => region.visibility >= 0.5).map((part) => part.partKey),
          expected === null ? [] : ['part'],
        );
      }
    });
  }
}

void test('picking prepares once for a batch and skips preparation during cooldown or clipping', (t) => {
  const input = geometry([-0.5, 0, 0, 0.5, 0, 0]);
  const compiled = compilePart(input);
  const view = camera();
  const assembly = new SplatAssembly(compiled, view);
  const errors: unknown[] = [];
  const system = new AnnotationSystem<'part'>(view, (error) => errors.push(error));
  t.after(() => {
    system.dispose();
    assembly.dispose();
    input.dispose();
    assert.deepEqual(errors, []);
  });
  const preparePick = t.mock.fn(assembly.preparePick);
  const target = { data: compiled.annotations, object: assembly.object, preparePick };
  system.setTarget(target);
  const snapshots: AnnotationSnapshot<'part'>[] = [];
  const stop = system.onAnnotations((snapshot) => snapshots.push(snapshot));
  assert.deepEqual(snapshots, [EMPTY_ANNOTATION_SNAPSHOT]);
  system.observe(0, () => 0);
  assert.equal(preparePick.mock.callCount(), 1);
  const visible = snapshots[1]!;
  assert.deepEqual(
    regions(visible).map((region) => region.visibility),
    [1, 1],
  );
  assert.ok(visible.coverage[0]?.[0]);
  assert.ok(Object.isFrozen(visible.coverage[0][0]));
  system.setTarget({ ...target });
  assert.equal(snapshots.length, 2);

  view.position.z = 6;
  view.updateMatrixWorld();
  system.observe(10, () => 0);
  assert.equal(system.nextUpdateAt, 50);
  assert.equal(preparePick.mock.callCount(), 1);

  view.far = 1;
  view.updateProjectionMatrix();
  system.observe(50, () => 0);
  assert.equal(preparePick.mock.callCount(), 1);
  assert.equal(system.nextUpdateAt, null);
  stop();
  system.onAnnotations((snapshot) => assert.equal(snapshot, EMPTY_ANNOTATION_SNAPSHOT));
  assert.equal(system.nextUpdateAt, 0);
});

void test('a failed probe keeps the previous measurement for every region of that part', (t) => {
  const input = geometry([-0.5, 0, 0, 0.5, 0, 0]);
  const compiled = compilePart(input);
  const view = camera();
  const failure = new Error('second probe failed');
  const errors: unknown[] = [];
  const system = new AnnotationSystem<'part'>(view, (error) => errors.push(error));
  t.after(() => {
    system.dispose();
    compiled.dispose();
    input.dispose();
  });
  let shouldFail = false;
  let rays = 0;
  system.setTarget({
    data: compiled.annotations,
    object: new Object3D(),
    preparePick: () => () => {
      if (!shouldFail) {
        return 'part';
      }
      if (++rays === 2) {
        throw failure;
      }
      return null;
    },
  });
  let snapshot: AnnotationSnapshot<'part'> = EMPTY_ANNOTATION_SNAPSHOT;
  system.onAnnotations((value) => (snapshot = value));
  system.observe(0, () => 0);
  assert.deepEqual(
    regions(snapshot).map((region) => region.visibility),
    [1, 1],
  );
  shouldFail = true;
  view.position.z = 6;
  view.updateMatrixWorld();
  system.observe(50, () => 0);
  assert.deepEqual(errors, [failure]);
  assert.equal(rays, 2);
  assert.deepEqual(
    regions(snapshot).map((region) => region.visibility),
    [1, 1],
  );
  assert.equal(system.nextUpdateAt, 100);
});

void test('changing the object during publication stops delivery of the retired snapshot', (t) => {
  const input = geometry([0, 0, 0]);
  const compiled = compilePart(input);
  const errors: unknown[] = [];
  const system = new AnnotationSystem<'part'>(camera(), (error) => errors.push(error));
  t.after(() => {
    system.dispose();
    compiled.dispose();
    input.dispose();
    assert.deepEqual(errors, []);
  });
  const preparePick = () => () => 'part' as const;
  const first = { data: compiled.annotations, object: new Object3D(), preparePick };
  const next = { ...first, object: new Object3D() };
  system.setTarget(first);
  let replacing = true;
  system.onAnnotations((snapshot) => {
    if (replacing && snapshot.sourceId !== null) {
      replacing = false;
      system.setTarget(next);
    }
  });
  const received: (string | null)[] = [];
  system.onAnnotations((snapshot) => received.push(snapshot.sourceId));
  system.observe(0, () => 0);
  assert.deepEqual(received, [null, null]);
  assert.equal(system.nextUpdateAt, 0);
  system.observe(1, () => 0);
  assert.deepEqual(received, [null, null, compiled.annotations.sourceId]);
});
