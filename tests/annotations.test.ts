import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BufferAttribute,
  BufferGeometry,
  PerspectiveCamera,
  Sphere,
  Vector2,
  Vector3,
  WebGPUCoordinateSystem,
  WebGLCoordinateSystem,
} from 'three/webgpu';
import { compileAnnotationProbes } from '../src/engine/annotations/annotationProbes.ts';
import { compileAnnotationSource } from '../src/engine/annotations/CompiledAnnotationSource.ts';
import type { AnnotationSnapshot } from '../src/engine/annotations/index.ts';
import { compileSplatAssembly } from '../src/engine/splats/CompiledSplatAssembly.ts';
import { PartRegistry } from '../src/engine/splats/PartRegistry.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';

void test('source data compiles independently of assembly classes and never lends owned geometry', (t) => {
  const geometrySource = geometry([1, 2, 3, 4, 5, 6]);
  t.after(() => geometrySource.dispose());
  const source = compileAnnotationSource(
    [{ partKey: 'part', interactive: true, geometry: geometrySource }],
    geometrySource,
    new Sphere(new Vector3(2, 3, 4), 5),
  );
  const parts: [string, number][] = [];
  source.forEachPart((key, count) => parts.push([key, count]));
  assert.deepEqual(parts, [['part', 2]]);
  const anchor = source.copyAnchor('part', 0, new Vector3())!;
  const original = anchor.clone();
  anchor.set(100, 100, 100);
  assert.deepEqual(source.copyAnchor('part', 0, anchor), original);
  source.forEachProbe('part', 0, (...coordinates) => {
    assert.equal(coordinates.length, 3);
    coordinates.fill(100);
  });
  assert.deepEqual(source.copyAnchor('part', 0, anchor), original);
  const bounds = source.copyLocalBounds(new Sphere());
  bounds.radius = 100;
  assert.equal(source.copyLocalBounds(bounds).radius, 5);
  const target = new Vector3(7, 8, 9);
  // @ts-expect-error Unknown keys must also be rejected at runtime.
  assert.equal(source.copyAnchor('missing', 0, target), null);
  assert.deepEqual(target.toArray(), [7, 8, 9]);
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
  const result = compileAnnotationProbes(input, 10)!;
  assert.deepEqual(result, compileAnnotationProbes(input, 10));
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
  for (const source of [empty, faint, zero]) {
    assert.equal(compileAnnotationProbes(source, 0), null);
  }
  assert.deepEqual(compileAnnotationProbes(coincident, 7), [{ anchor: 7, probes: [7] }]);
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
    const result = compileAnnotationProbes(source, 0)!;
    assert.ok(
      result.every(
        (region) =>
          Number.isInteger(region.anchor) &&
          region.anchor >= 0 &&
          region.anchor < points.length / 3,
      ),
    );
    assert.deepEqual(result, compileAnnotationProbes(source, 0));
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
    const assembly = new SplatAssembly(compiled, view, console.error, () => performance.now());
    t.after(() => {
      assembly.dispose();
      body.dispose();
      part.dispose();
    });
    assert.ok(
      regions(assembly.annotations.project(0).snapshot).every((region) => region.visibility === 0),
    );
    view.position.z = -5;
    view.lookAt(0, 0, 0);
    view.updateMatrixWorld();
    assert.equal(regions(assembly.annotations.project(50).snapshot)[0]!.partKey, 'part');
    view.far = 1;
    view.updateProjectionMatrix();
    assert.deepEqual(regions(assembly.annotations.project(100).snapshot), []);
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
      const assembly = new SplatAssembly(compiled, view, console.error, () => performance.now());
      t.after(() => {
        assembly.dispose();
        body.dispose();
        part.dispose();
      });
      const projected = new Vector3(...point(partDepth)).project(view);
      assert.equal(assembly.pick(new Vector2(projected.x, projected.y)), expected);
      const observed = regions(assembly.annotations.project(0).snapshot);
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
