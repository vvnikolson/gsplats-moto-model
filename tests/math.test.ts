import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { BoxCoverageProjector } from '../src/math/box-projection.ts';

import { clipPolygon, convexHull } from '../src/math/polygon.ts';
import { pyramidLevelSize, type Bounds3, type Ray3 } from '../src/math/geometry.ts';
import { rayBoxEntry, raySplatDistance } from '../src/math/ray.ts';
import { partitionSplatIndices } from '../src/math/spatial-partition.ts';
import { sampleSpatialRegions } from '../src/math/spatial-sampling.ts';
import { includeSplatBounds } from '../src/math/splat-bounds.ts';
import { SplatBVH } from '../src/math/splat-bvh.ts';

void test('copied math runs in Node without the application or installed packages', (t) => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'splat-math-'));
  t.after(() => {
    // Remove only this test's own directory, never an unchecked computed path.
    const directory = realpathSync(scratch);
    const temporaryRoot = realpathSync(tmpdir()) + path.sep;
    assert.ok(directory.startsWith(temporaryRoot));
    assert.ok(path.basename(directory).startsWith('splat-math-'));
    rmSync(directory, { recursive: true });
  });
  cpSync(new URL('../src/math/', import.meta.url), path.join(scratch, 'math'), { recursive: true });
  const module = pathToFileURL(path.join(scratch, 'math/index.ts')).href;
  const script = `
    import assert from 'node:assert/strict';
    const math = await import(${JSON.stringify(module)});
    const bvh = new math.SplatBVH(new Float64Array([0, 0, -3]), new Float64Array([1, 0, 0, 1, 0, 1]), new Uint32Array([0]));
    assert.equal(bvh.firstHit({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }, () => true), 0);
    bvh.dispose();
    const layout = new math.SpatialPinLayout({ width: 1000, height: 800, obstacles: [] }, [], { stemLength: 64, maxStemLength: 120, coveragePadding: 12, stickiness: 0.35, radialBias: 0.5 });
    assert.notEqual(layout.find({ anchorX: 500, anchorY: 400, width: 140, height: 32, scale: 1 }, { x: 0.5, y: 0.5 }, null), null);
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: scratch,
    stdio: 'pipe',
  });
});

void test('convex hull removes duplicates, interior points and collinear vertices without mutating input', () => {
  const points = [
    { x: 1, y: 1 },
    { x: 0, y: 0 },
    { x: 0.5, y: 0 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: 1, y: 1 },
    { x: 0.5, y: 0.5 },
  ];
  const saved = structuredClone(points);
  assert.deepEqual(convexHull(points), [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ]);
  assert.deepEqual(points, saved);
  assert.deepEqual(convexHull([]), []);
  assert.deepEqual(
    convexHull([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ]),
    [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
    ],
  );
});

void test('polygon clipping preserves winding and computes intersections with each rectangle side', () => {
  const polygon = [
    { x: -1, y: -1 },
    { x: 2, y: -1 },
    { x: 2, y: 2 },
    { x: -1, y: 2 },
  ];
  const rect = { left: 0, top: 0, right: 1, bottom: 1 };
  const signedArea = (points: typeof polygon) =>
    points.reduce((sum, a, index) => {
      const b = points[(index + 1) % points.length]!;
      return sum + a.x * b.y - a.y * b.x;
    }, 0) / 2;
  for (const input of [polygon, polygon.toReversed()]) {
    const clipped = clipPolygon(input, rect);
    assert.equal(clipped.length, 4);
    assert.equal(signedArea(clipped), Math.sign(signedArea(input)));
    assert.ok(clipped.every(({ x, y }) => x >= 0 && x <= 1 && y >= 0 && y <= 1));
  }
  assert.deepEqual(clipPolygon(polygon, { left: 3, top: 3, right: 4, bottom: 4 }), []);
  assert.deepEqual(clipPolygon([], rect), []);
});

void test('spatial partitioning owns only the index permutation and breaks coordinate ties by source index', () => {
  const positions = new Float64Array([0, 0, 0, 0, 0, 0, 10, 0, 0, 10, 0, 0]);
  const saved = positions.slice();
  assert.deepEqual(partitionSplatIndices(positions, [3, 1, 2, 0], 1), [
    [0, 1],
    [2, 3],
  ]);
  assert.deepEqual(positions, saved);
  assert.deepEqual(partitionSplatIndices(new Float64Array(12), [0, 1, 2, 3], 8), [[0, 1, 2, 3]]);
});

void test('spatial sampling keeps bounded real representatives, includes anchors and applies source offsets', () => {
  const positions = Float64Array.from(
    Array.from({ length: 101 }, (_, index) => [index, index % 7, 0]).flat(),
  );
  const saved = positions.slice();
  const indices = Array.from({ length: 101 }, (_, index) => index);
  const regions = sampleSpatialRegions(positions, [...indices], 200)!;
  assert.deepEqual(regions, sampleSpatialRegions(positions, [...indices], 200));
  assert.equal(regions.length, 4);
  const probes = regions.flatMap((region) => region.probes);
  assert.equal(probes.length, 16);
  assert.equal(new Set(probes).size, 16);
  assert.ok(regions.every((region) => region.probes.includes(region.anchor)));
  assert.ok(probes.every((index) => index >= 200 && index < 301));
  assert.deepEqual(positions, saved);
  assert.deepEqual(sampleSpatialRegions(new Float64Array(9), [0, 1, 2], 10), [
    { anchor: 10, probes: [10] },
  ]);
  assert.equal(sampleSpatialRegions([], [], 0), null);
});

void test('Gaussian bounds include two standard deviations on every axis and union into the same box', () => {
  const box: Bounds3 = {
    min: { x: Infinity, y: Infinity, z: Infinity },
    max: { x: -Infinity, y: -Infinity, z: -Infinity },
  };
  includeSplatBounds([1, 2, 3, 10, -5, 0], [4, 1, 0, 1, 0, 9, 0, 0, 0, 0, 0, 0], 0, box);
  assert.deepEqual(box, { min: { x: -3, y: 0, z: -3 }, max: { x: 5, y: 4, z: 9 } });
  includeSplatBounds([1, 2, 3, 10, -5, 0], [4, 1, 0, 1, 0, 9, 0, 0, 0, 0, 0, 0], 1, box);
  assert.deepEqual(box, { min: { x: -3, y: -5, z: -3 }, max: { x: 10, y: 4, z: 9 } });
});

const ray: Ray3 = { origin: { x: 0, y: 0, z: 5 }, direction: { x: 0, y: 0, z: -1 } };

void test('ray slabs handle parallel boundaries, inside origins, reversed rays and finite distance limits', () => {
  const bounds = new Float64Array([-1, -1, -1, 1, 1, 1]);
  assert.equal(rayBoxEntry(ray, bounds, 0, Infinity), 4);
  assert.equal(rayBoxEntry({ ...ray, origin: { x: 1, y: 0, z: 5 } }, bounds, 0, Infinity), 4);
  assert.equal(
    rayBoxEntry({ ...ray, origin: { x: 1.01, y: 0, z: 5 } }, bounds, 0, Infinity),
    Infinity,
  );
  assert.equal(rayBoxEntry({ ...ray, origin: { x: 0, y: 0, z: 0 } }, bounds, 0, Infinity), 0);
  assert.equal(
    rayBoxEntry({ ...ray, direction: { x: 0, y: 0, z: 1 } }, bounds, 0, Infinity),
    Infinity,
  );
  assert.equal(rayBoxEntry(ray, bounds, 0, 3.9), Infinity);
});

void test('ellipsoid intersections preserve regularization, exit hits from inside and singular rejection', () => {
  const covariance = [1, 0, 0, 1, 0, 1];
  const radius = 2 * Math.sqrt(1.0001);
  assert.ok(Math.abs(raySplatDistance(ray, [0, 0, 0], covariance, 0) - (5 - radius)) < 1e-12);
  assert.ok(
    Math.abs(
      raySplatDistance({ ...ray, origin: { x: 0, y: 0, z: 0 } }, [0, 0, 0], covariance, 0) - radius,
    ) < 1e-12,
  );
  assert.equal(raySplatDistance(ray, [10, 0, 0], covariance, 0), Infinity);
  assert.equal(raySplatDistance(ray, [0, 0, 0], [0, 0, 0, 0, 0, 0], 0), Infinity);
  assert.equal(raySplatDistance(ray, [0, 0, 0], [1, 2, 0, 1, 0, 1], 0), Infinity);
  assert.ok(Number.isFinite(raySplatDistance(ray, [0, 0, 0], [1, 0, 0, 1, 0, 0], 0)));
});

void test('numeric BVH agrees with exhaustive hits, preserves source buffers and resolves ties by source index', () => {
  const count = 257;
  const positions = new Float64Array(count * 3);
  const covariances = new Float64Array(count * 6);
  for (let index = 0; index < count; index++) {
    positions.set([index % 17, Math.floor(index / 17), 0], index * 3);
    covariances.set([0.01, 0, 0, 0.02, 0, 0.03], index * 6);
  }
  const savedPositions = positions.slice(),
    savedCovariances = covariances.slice();
  const bvh = new SplatBVH(
    positions,
    covariances,
    Uint32Array.from({ length: count }, (_, i) => i),
  );
  const eligible = (x: number) => x < 12;
  for (let sample = 0; sample < 500; sample++) {
    const query = {
      ...ray,
      origin: { x: (sample % 20) - 0.05, y: Math.floor(sample / 20) - 0.05, z: 5 },
    };
    let expected: number | null = null,
      closest = Infinity;
    for (let index = 0; index < count; index++) {
      if (!eligible(positions[index * 3]!)) {
        continue;
      }
      const distance = raySplatDistance(query, positions, covariances, index);
      if (distance < closest) {
        closest = distance;
        expected = index;
      }
    }
    assert.equal(bvh.firstHit(query, eligible), expected);
  }
  assert.deepEqual(positions, savedPositions);
  assert.deepEqual(covariances, savedCovariances);
  bvh.dispose();
  bvh.dispose();
  assert.equal(
    bvh.firstHit(ray, () => true),
    null,
  );
  const tied = new SplatBVH(
    new Float64Array(300 * 3),
    new Float64Array(Array.from({ length: 300 }, () => [1, 0, 0, 1, 0, 1]).flat()),
    Uint32Array.from({ length: 300 }, (_, i) => 299 - i),
  );
  assert.equal(
    tied.firstHit(ray, () => true),
    0,
  );
});

void test('numeric box projection includes clipping-plane crossings and rejects boxes behind the view', () => {
  const projector = new BoxCoverageProjector();
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const projection = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -2, 0];
  const box = { min: { x: -1, y: -1, z: -4 }, max: { x: 1, y: 1, z: -2 } };
  const hull = projector.project(box, identity, projection, 1, 10);
  assert.deepEqual(hull, [
    { x: 0.25, y: 0.25 },
    { x: 0.75, y: 0.25 },
    { x: 0.75, y: 0.75 },
    { x: 0.25, y: 0.75 },
  ]);
  const crossing = { min: { x: -2, y: -2, z: -20 }, max: { x: 2, y: 2, z: 0 } };
  const full = projector.project(crossing, identity, projection, 1, 10);
  assert.equal(full.length, 4);
  assert.deepEqual(
    new Set(full.map(({ x, y }) => `${x},${y}`)),
    new Set(['0,0', '1,0', '1,1', '0,1']),
  );
  assert.deepEqual(
    projector.project(
      { min: { x: -1, y: -1, z: 1 }, max: { x: 1, y: 1, z: 2 } },
      identity,
      projection,
      1,
      10,
    ),
    [],
  );
});

void test('level sizes use integer division and stay positive for small and odd viewports', () => {
  assert.deepEqual(pyramidLevelSize(65, 33, 0), [65, 33]);
  assert.deepEqual(pyramidLevelSize(65, 33, 1), [32, 16]);
  assert.deepEqual(pyramidLevelSize(65, 33, 2), [16, 8]);
  assert.deepEqual(pyramidLevelSize(65, 33, 5), [2, 1]);
  assert.deepEqual(pyramidLevelSize(65, 33, 6), [1, 1]);
  assert.deepEqual(pyramidLevelSize(1, 17, 3), [1, 2]);
  assert.deepEqual(pyramidLevelSize(17, 1, 3), [2, 1]);
  assert.deepEqual(pyramidLevelSize(1, 1, 20), [1, 1]);
});
