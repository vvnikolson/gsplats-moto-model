import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BufferAttribute, BufferGeometry, Euler, Matrix4, Raycaster, Vector3 } from 'three/webgpu';
import { GaussianSplat } from 'three/addons/objects/GaussianSplat.js';
import type { SplatBVH } from '../src/math/index.ts';

import { compileSplatAssembly } from '../src/engine/splats/CompiledSplatAssembly.ts';
import { PartRegistry } from '../src/engine/splats/PartRegistry.ts';

function compileSource(geometry: BufferGeometry) {
  return compileSplatAssembly(
    new Map([['part', geometry]]),
    new PartRegistry([{ key: 'part', url: 'part', interactive: true }]),
    { rotation: [0, 0, 0] },
  );
}

/** Independent center-depth slab, aligned with an arbitrary test ray. */
function query(raycaster: Raycaster): Parameters<SplatBVH['firstHit']> {
  return [
    raycaster.ray,
    (x, y, z) => {
      const origin = raycaster.ray.origin,
        direction = raycaster.ray.direction;
      const depth =
        (x - origin.x) * direction.x + (y - origin.y) * direction.y + (z - origin.z) * direction.z;
      return depth >= raycaster.near && depth <= raycaster.far;
    },
  ];
}

function nativeHit(native: GaussianSplat, raycaster: Raycaster): number | null {
  const [, containsCenter] = query(raycaster);
  const ray = new Raycaster(raycaster.ray.origin, raycaster.ray.direction);
  const positions = native.splatGeometry.getAttribute('position');
  return (
    ray
      .intersectObject(native, false)
      .find((hit) =>
        containsCenter(
          positions.getX(hit.index!),
          positions.getY(hit.index!),
          positions.getZ(hit.index!),
        ),
      )?.index ?? null
  );
}

function geometry(
  positions: Float32Array,
  covariances?: Float32Array,
  alphas?: number[],
): BufferGeometry {
  const count = positions.length / 3;
  const covariance = covariances ?? new Float32Array(count * 6);
  const colors = new Uint8ClampedArray(count * 4).fill(255);
  for (let index = 0; index < count; index++) {
    if (!covariances) {
      covariance[index * 6] = 0.01;
      covariance[index * 6 + 3] = 0.01;
      covariance[index * 6 + 5] = 0.01;
    }
    if (alphas) {
      colors[index * 4 + 3] = alphas[index]!;
    }
  }
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(positions, 3))
    .setAttribute('covariance', new BufferAttribute(covariance, 6))
    .setAttribute('color', new BufferAttribute(colors, 4, true));
}

void test('BVH matches native ellipsoid hits for seeded rays, flat splats, and clipping', () => {
  let seed = 123456;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const count = 513;
  const positions = new Float32Array(count * 3);
  const covariances = new Float32Array(count * 6);
  const alphas: number[] = [];
  const rotation = new Matrix4();
  for (let index = 0; index < count; index++) {
    positions.set([random() * 16 - 8, random() * 16 - 8, random() * 16 - 8], index * 3);
    rotation.makeRotationFromEuler(new Euler(random() * 6, random() * 6, random() * 6));
    const scale = [0.02 + random() * 0.6, random() * 0.1, index % 3 === 0 ? 0 : random() * 0.3];
    const entry = (row: number, column: number) =>
      scale.reduce(
        (sum, value, axis) =>
          sum +
          rotation.elements[axis * 4 + row]! *
            rotation.elements[axis * 4 + column]! *
            value *
            value,
        0,
      );
    covariances.set(
      [entry(0, 0), entry(0, 1), entry(0, 2), entry(1, 1), entry(1, 2), entry(2, 2)],
      index * 6,
    );
    alphas.push([0, 50, 51, 255][index % 4]!);
  }
  const source = geometry(positions, covariances, alphas);
  const originalPositions = positions.slice();
  const indexAssembly = compileSource(source);
  const index = indexAssembly.pickIndex;
  const native = new GaussianSplat(source);
  let hits = 0;
  for (let sample = 0; sample < 1500; sample++) {
    const target = new Vector3().fromBufferAttribute(
      source.getAttribute('position'),
      Math.floor(random() * count),
    );
    const origin =
      sample % 10 === 0
        ? target.clone()
        : new Vector3(random() * 40 - 20, random() * 40 - 20, random() * 40 - 20);
    const direction = target
      .clone()
      .addScalar((random() - 0.5) * 0.2)
      .sub(origin)
      .normalize();
    const ray = new Raycaster(
      origin,
      direction,
      sample % 5 === 0 ? random() * 5 : 0,
      sample % 7 === 0 ? random() * 15 : Infinity,
    );
    const expected = nativeHit(native, ray);
    assert.equal(index.firstHit(...query(ray)), expected, `ray ${sample}`);
    if (expected !== null) {
      hits++;
    }
  }
  assert.ok(hits > 100, 'exercise hits as well as misses');
  assert.deepEqual(positions, originalPositions, 'building the index never reorders render data');
  indexAssembly.dispose();
  native.geometry.dispose();
  native.material.dispose();
  source.dispose();
});

void test('parallel rays, tangent hits, inside origins, and stable ties survive partitioning', () => {
  const source = geometry(new Float32Array(300 * 3));
  const indexAssembly = compileSource(source);
  const index = indexAssembly.pickIndex;
  const native = new GaussianSplat(source);
  const radius = 2 * Math.sqrt(source.getAttribute('covariance').getComponent(0, 0));
  const rays = [
    new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1)),
    new Raycaster(new Vector3(radius, 0, 5), new Vector3(0, 0, -1)),
    new Raycaster(new Vector3(0, 0, 0), new Vector3(0, 0, 1)),
    new Raycaster(new Vector3(10, 0, 0), new Vector3(0, 1, 0)),
    new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1), 4.9),
    new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1), 0, 4),
  ];
  for (const ray of rays) {
    assert.equal(index.firstHit(...query(ray)), nativeHit(native, ray));
  }
  assert.equal(index.firstHit(...query(rays[0]!)), 0);
  indexAssembly.dispose();
  indexAssembly.dispose();
  assert.equal(index.firstHit(...query(rays[0]!)), null);
  native.geometry.dispose();
  native.material.dispose();
  source.dispose();
});

void test('faint and zero-size splats never enter the acceleration structure', () => {
  const dense = geometry(new Float32Array([0, 0, 2, 0, 0, 1, 0, 0, 0]), undefined, [50, 51, 255]);
  const denseIndexAssembly = compileSource(dense);
  const denseIndex = denseIndexAssembly.pickIndex;
  assert.equal(
    denseIndex.firstHit(...query(new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1)))),
    1,
  );
  denseIndexAssembly.dispose();
  dense.dispose();
  const source = geometry(new Float32Array(9), new Float32Array(18), [0, 50, 255]);
  const indexAssembly = compileSource(source);
  const index = indexAssembly.pickIndex;
  assert.equal(
    index.firstHit(...query(new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1)))),
    null,
  );
  indexAssembly.dispose();
  source.dispose();
});

void test('a localized query tests a bounded set of candidates instead of scanning every splat', (t) => {
  const positions = new Float32Array(4096 * 3);
  for (let index = 0; index < 4096; index++) {
    positions.set([index % 64, Math.floor(index / 64), 0], index * 3);
  }
  const source = geometry(positions);
  const indexAssembly = compileSource(source);
  const index = indexAssembly.pickIndex;
  const [ray, filter] = query(new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1)));
  const containsCenter = t.mock.fn(filter);
  assert.equal(index.firstHit(ray, containsCenter), 0);
  const candidates = containsCenter.mock.calls.length;
  assert.ok(candidates > 0 && candidates <= 64, `tested ${candidates} candidate centers`);
  indexAssembly.dispose();
  source.dispose();
});

void test('normalized source attributes retain native ellipsoid hits at the numeric boundary', (t) => {
  const source = new BufferGeometry()
    .setAttribute(
      'position',
      new BufferAttribute(new Int16Array([0, 0, 16384, 0, 0, -16384]), 3, true),
    )
    .setAttribute(
      'covariance',
      new BufferAttribute(
        new Uint16Array([655, 0, 0, 655, 0, 655, 655, 0, 0, 655, 0, 655]),
        6,
        true,
      ),
    )
    .setAttribute('color', new BufferAttribute(new Uint8Array(8).fill(255), 4, true));
  const indexAssembly = compileSource(source);
  const index = indexAssembly.pickIndex;
  const native = new GaussianSplat(source);
  t.after(() => {
    indexAssembly.dispose();
    native.geometry.dispose();
    native.material.dispose();
    source.dispose();
  });
  for (const ray of [
    new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1)),
    new Raycaster(new Vector3(0, 0, -5), new Vector3(0, 0, 1)),
    new Raycaster(new Vector3(2, 0, 5), new Vector3(0, 0, -1)),
  ]) {
    assert.equal(index.firstHit(...query(ray)), nativeHit(native, ray));
  }
});
