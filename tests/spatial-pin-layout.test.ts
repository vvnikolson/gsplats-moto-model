import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  layoutSpatialPins,
  type SpatialPinPlacement,
  type SpatialPinViewport,
} from '../src/annotations/spatialPinLayout.ts';
import type { Point2, Rectangle } from '../src/annotations/polygon.ts';
import {
  EMPTY_ANNOTATION_SNAPSHOT,
  type AnnotationSnapshot,
  type PartAnnotation,
} from '../src/viewer/contracts.ts';

const viewport: SpatialPinViewport = { width: 800, height: 600, obstacles: [] };
const sizes = ['a', 'b', 'c'].map((partKey) => ({ partKey, width: 160, height: 32 }));
const point = (partKey: string, u = 0.5, v = 0.5, depth = 0.5): PartAnnotation<string> => ({
  partKey,
  u,
  v,
  depth,
});
const snapshot = (
  annotations: readonly PartAnnotation<string>[],
  envelope: readonly Point2[] = [
    { x: 0.35, y: 0.3 },
    { x: 0.65, y: 0.3 },
    { x: 0.65, y: 0.7 },
    { x: 0.35, y: 0.7 },
  ],
): AnnotationSnapshot<string> => ({ annotations, envelope });

function box(pin: SpatialPinPlacement<string>): Rectangle {
  const x = pin.anchorX + pin.offsetX;
  const y = pin.anchorY + pin.offsetY;
  return {
    left: x - pin.width / 2,
    right: x + pin.width / 2,
    top: y - pin.height / 2,
    bottom: y + pin.height / 2,
  };
}

function corners(rect: Rectangle): Point2[] {
  return [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom },
    { x: rect.left, y: rect.bottom },
  ];
}

// Independent separating-axis check: no production polygon helpers are used in these assertions.
function separated(a: readonly Point2[], b: readonly Point2[]): boolean {
  for (const polygon of [a, b]) {
    for (let i = 0; i < polygon.length; i++) {
      const p = polygon[i]!,
        q = polygon[(i + 1) % polygon.length]!;
      const nx = p.y - q.y,
        ny = q.x - p.x;
      const first = a.map((v) => v.x * nx + v.y * ny);
      const second = b.map((v) => v.x * nx + v.y * ny);
      if (
        Math.max(...first) <= Math.min(...second) + 1e-6 ||
        Math.max(...second) <= Math.min(...first) + 1e-6
      ) {
        return true;
      }
    }
  }
  return false;
}

function edgeDistance(point: Point2, a: Point2, b: Point2): number {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
}

function verify(
  input: AnnotationSnapshot<string>,
  pins: readonly SpatialPinPlacement<string>[],
  view = viewport,
): void {
  const polygon = input.envelope.map((p) => ({ x: p.x * view.width, y: p.y * view.height }));
  for (const [index, pin] of pins.entries()) {
    const source = input.annotations.find((p) => p.partKey === pin.partKey)!;
    assert.equal(pin.anchorX, source.u * view.width);
    assert.equal(pin.anchorY, source.v * view.height);
    const rect = box(pin),
      vertices = corners(rect);
    assert.ok(Object.values(rect).every(Number.isFinite));
    assert.ok(rect.left >= 12 - 1e-6 && rect.right <= view.width - 12 + 1e-6);
    assert.ok(rect.top >= 12 - 1e-6 && rect.bottom <= view.height - 12 + 1e-6);
    assert.ok(separated(polygon, vertices), 'label overlaps the model envelope');
    let distance = Infinity;
    for (const [a, b] of [
      [polygon, vertices],
      [vertices, polygon],
    ]) {
      for (const p of a!) {
        for (let i = 0; i < b!.length; i++) {
          distance = Math.min(distance, edgeDistance(p, b![i]!, b![(i + 1) % b!.length]!));
        }
      }
    }
    assert.ok(distance >= 12 - 1e-5, `model clearance is ${distance}`);
    for (const other of [...view.obstacles, ...pins.slice(0, index).map(box)]) {
      assert.ok(
        rect.right + 8 <= other.left + 1e-6 ||
          other.right + 8 <= rect.left + 1e-6 ||
          rect.bottom + 8 <= other.top + 1e-6 ||
          other.bottom + 8 <= rect.top + 1e-6,
        'label overlaps another label or panel',
      );
    }
    const end = { x: pin.anchorX + pin.leaderX, y: pin.anchorY + pin.leaderY };
    assert.ok(
      end.x >= rect.left - 1e-6 &&
        end.x <= rect.right + 1e-6 &&
        end.y >= rect.top - 1e-6 &&
        end.y <= rect.bottom + 1e-6,
    );
    assert.ok(
      Math.min(
        Math.abs(end.x - rect.left),
        Math.abs(end.x - rect.right),
        Math.abs(end.y - rect.top),
        Math.abs(end.y - rect.bottom),
      ) < 1e-6,
    );
    assert.ok(Math.hypot(pin.leaderX, pin.leaderY) >= 12);
  }
}

test('an isolated annotation has an exact anchor and a visible leader outside the model', () => {
  const input = snapshot([point('a')]);
  const pins = layoutSpatialPins(input, sizes, viewport, null);
  assert.equal(pins.length, 1);
  verify(input, pins);
});

test('wide labels and coincident anchors remain separate, deterministic, and in depth order', () => {
  const input = snapshot([
    point('a', 0.5, 0.5, 0.9),
    point('b', 0.5, 0.5, 0.1),
    point('c', 0.5, 0.5, 0.1),
  ]);
  const labels = sizes.map((size, i) => ({ ...size, width: [130, 80, 160][i]! }));
  const pins = layoutSpatialPins(input, labels, viewport, null);
  assert.equal(pins.length, 3);
  assert.deepEqual(layoutSpatialPins(input, labels, viewport, null), pins);
  assert.ok(pins[1]!.zIndex > pins[0]!.zIndex && pins[2]!.zIndex > pins[1]!.zIndex);
  verify(input, pins);
});

test('labels respect sloped edges and sharp corners with their whole rectangles', () => {
  const input = snapshot(
    [point('a'), point('b', 0.52), point('c', 0.48)],
    [
      { x: 0.15, y: 0.65 },
      { x: 0.6, y: 0.15 },
      { x: 0.8, y: 0.7 },
    ],
  );
  const pins = layoutSpatialPins(input, sizes, viewport, null);
  assert.equal(pins.length, 3);
  verify(input, pins);
});

test('a blocked model perimeter still allows placement farther away, along panel boundaries', () => {
  const input = snapshot(
    [point('a')],
    [
      { x: 0.45, y: 0.45 },
      { x: 0.55, y: 0.45 },
      { x: 0.55, y: 0.55 },
      { x: 0.45, y: 0.55 },
    ],
  );
  const view = {
    ...viewport,
    obstacles: [
      { left: 270, right: 330, top: 210, bottom: 390 },
      { left: 470, right: 530, top: 210, bottom: 390 },
      { left: 270, right: 530, top: 210, bottom: 260 },
      { left: 270, right: 530, top: 340, bottom: 390 },
    ],
  };
  const pins = layoutSpatialPins(input, [{ partKey: 'a', width: 80, height: 32 }], view, null);
  assert.equal(pins.length, 1);
  verify(input, pins, view);
});

test('selected has first admission when only one label fits; hidden selection adds no annotation', () => {
  const input = snapshot(
    [point('a', 0.5, 0.75), point('b', 0.5, 0.75), point('c', 0.5, 0.75)],
    [
      { x: 0, y: 0.5 },
      { x: 1, y: 0.5 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ],
  );
  const view = { width: 220, height: 160, obstacles: [] };
  const normal = layoutSpatialPins(input, sizes, view, null);
  const selected = layoutSpatialPins(input, sizes, view, 'c');
  assert.deepEqual(
    normal.map((p) => p.partKey),
    ['a'],
  );
  assert.deepEqual(
    selected.map((p) => p.partKey),
    ['c'],
  );
  assert.deepEqual(layoutSpatialPins(input, sizes, view, 'missing'), normal);
  verify(input, selected, view);
});

test('zoom can leave free space, while a screen-filling envelope admits no labels', () => {
  const input = snapshot(
    [point('a')],
    [
      { x: 0, y: 0.2 },
      { x: 1, y: 0.2 },
      { x: 1, y: 0.8 },
      { x: 0, y: 0.8 },
    ],
  );
  const pins = layoutSpatialPins(input, sizes, viewport, null);
  assert.equal(pins.length, 1);
  verify(input, pins);
  const full = snapshot(input.annotations, [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ]);
  assert.deepEqual(layoutSpatialPins(full, sizes, viewport, 'a'), []);
  assert.deepEqual(layoutSpatialPins(EMPTY_ANNOTATION_SNAPSHOT, sizes, viewport, null), []);
  assert.deepEqual(layoutSpatialPins(input, sizes, { ...viewport, width: 0 }, null), []);
});

test('seeded dense layouts satisfy geometry invariants across sizes and obstacles', () => {
  let seed = 789;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let run = 0; run < 60; run++) {
    const view = {
      width: 320 + random() * 800,
      height: 240 + random() * 600,
      obstacles: [{ left: 12, top: 12, right: 150, bottom: 120 }],
    };
    const labels = Array.from({ length: 1 + Math.floor(random() * 12) }, (_, i) => ({
      partKey: String(i),
      width: 40 + random() * 120,
      height: 32,
    }));
    const input = snapshot(
      labels.map((label) => point(label.partKey, 0.45 + random() * 0.1, 0.45 + random() * 0.1)),
      Array.from({ length: 7 }, (_, i) => ({
        x: 0.5 + 0.25 * Math.cos((i * 2 * Math.PI) / 7),
        y: 0.5 + 0.25 * Math.sin((i * 2 * Math.PI) / 7),
      })),
    );
    const pins = layoutSpatialPins(input, labels, view, null);
    verify(input, pins, view);
  }
});
