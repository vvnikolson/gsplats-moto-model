import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutSpatialPins } from '../src/annotations/spatialPinLayout.ts';
import type { PartAnnotation } from '../src/viewer/contracts.ts';

const viewport = { width: 800, height: 600 };
const sizes = ['a', 'b', 'c'].map((partKey) => ({ partKey, width: 160, height: 32 }));
const point = (
  partKey: string,
  u: number,
  v: number,
  depth = 0.5,
  visibility = 1,
): PartAnnotation<string> => ({ partKey, u, v, depth, visibility });

test('anchors are exact, close labels repel locally, and raw visibility cannot move them', () => {
  const input = [point('a', 0.5, 0.5), point('b', 0.51, 0.52), point('c', 0.8, 0.8)];
  const result = layoutSpatialPins(input, sizes, viewport);
  assert.equal(result[0]!.anchorX, 400);
  assert.equal(result[0]!.anchorY, 300);
  assert.ok(Math.hypot(result[0]!.offsetX, result[0]!.offsetY) > 0);
  assert.equal(result[2]!.offsetX, 0);
  assert.equal(result[2]!.offsetY, 0);
  assert.deepEqual(
    layoutSpatialPins(
      input.map((pin) => ({ ...pin, visibility: 0 })),
      sizes,
      viewport,
    ),
    result,
  );
});

test('diagonal crossings and coincident centers stay continuous without axis selection', () => {
  const measure = (dx: number, dy: number) =>
    layoutSpatialPins(
      [point('a', 0.5, 0.5), point('b', 0.5 + dx / 800, 0.5 + dy / 600)],
      sizes.slice(0, 2),
      viewport,
    )[0]!;
  const before = measure(140.1, 12);
  const after = measure(139.9, 12.1);
  assert.ok(Math.hypot(after.offsetX - before.offsetX, after.offsetY - before.offsetY) < 1);
  const same = measure(0, 0);
  assert.equal(same.offsetX, 0);
  assert.equal(same.offsetY, 0);
  const near = measure(0.000001, 0.000001);
  assert.ok(Math.hypot(near.offsetX, near.offsetY) < 0.0001);
});

test('depth sorts whole pin groups, manifest resolves ties, and screen edges never clamp anchors', () => {
  const result = layoutSpatialPins(
    [point('a', -0.1, 0.5, 0.9), point('b', 0.5, 0.5, 0.1), point('c', 0.5, 0.5, 0.1)],
    sizes,
    viewport,
  );
  assert.equal(result[0]!.anchorX, -80);
  assert.equal(result[0]!.inViewport, false);
  assert.equal(result[0]!.depthScale, 0.82);
  assert.ok(result[1]!.zIndex > result[0]!.zIndex);
  assert.ok(result[2]!.zIndex > result[1]!.zIndex);
  assert.deepEqual(layoutSpatialPins([], sizes, viewport), []);
  assert.deepEqual(layoutSpatialPins([point('a', 0.5, 0.5)], sizes, { width: 0, height: 600 }), []);
});

test('dense clusters stay finite and within the leash, including all coincident projections', () => {
  for (const count of [1, 2, 7, 30]) {
    const labels = Array.from({ length: count }, (_, index) => ({
      partKey: String(index),
      width: 30 + index * 4,
      height: 32,
    }));
    for (const spread of [0, 0.0001, 0.01, 0.1]) {
      const points = labels.map((label, index) =>
        point(
          label.partKey,
          0.5 + Math.cos(index) * spread,
          0.5 + Math.sin(index) * spread,
          index / count,
        ),
      );
      for (const pin of layoutSpatialPins(points, labels, viewport)) {
        assert.ok(Number.isFinite(pin.offsetX) && Number.isFinite(pin.offsetY));
        assert.ok(Math.hypot(pin.offsetX, pin.offsetY) < 30);
      }
    }
  }
});
