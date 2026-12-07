import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PIN_CORNER_RADIUS,
  SpatialPinLayout,
  type PinSolverParameters,
  type SpatialPinViewport,
} from '../src/math/pin-solver.ts';
import type { Point2 } from '../src/math/polygon.ts';

function setup() {
  const parameters: PinSolverParameters = Object.freeze({
    stemLength: 64,
    maxStemLength: 120,
    coveragePadding: 12,
    stickiness: 0.35,
    radialBias: 0.5,
  });
  const viewport = { width: 1000, height: 800, obstacles: [] };
  const pin = { anchorX: 500, anchorY: 400, width: 140, height: 32, scale: 0.8 };
  const createLayout = (
    bounds: SpatialPinViewport = viewport,
    polygons: readonly (readonly Point2[])[] = [],
    changes: Partial<PinSolverParameters> = {},
  ) => new SpatialPinLayout(bounds, polygons, { ...parameters, ...changes });
  return { layout: createLayout(), viewport, pin, createLayout };
}

void test('valid slots require eight visible pixels beyond the scaled button edge', () => {
  const { layout, pin } = setup();
  for (const scale of [0.5, 0.8, 1]) {
    const geometry = { ...pin, scale };
    const radius = (pin.width * scale) / 2;
    for (const x of [0, radius - 1, radius, radius + 7.99]) {
      assert.equal(layout.isValid(geometry, { x, y: 0 }), false);
    }
    assert.equal(layout.isValid(geometry, { x: radius + 8, y: 0 }), true);
    assert.equal(layout.isValid(geometry, { x: radius + 120, y: 0 }), true);
    assert.equal(layout.isValid(geometry, { x: radius + 120.01, y: 0 }), false);
  }
});

void test('boundary candidates cannot place a button over its own anchor', () => {
  const { pin, createLayout } = setup();
  // Only the anchor fits the full slot; a coverage edge also passes through it.
  const layout = createLayout({ width: 164, height: 56, obstacles: [] }, [
    [
      { x: 0.5, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0.5, y: 1 },
    ],
  ]);
  const geometry = { ...pin, anchorX: 82, anchorY: 28, scale: 1 };
  assert.equal(layout.find(geometry, null, { x: 0, y: 0 }), null);
  assert.equal(layout.shorten(geometry, { x: 0, y: 0 }), null);
});

void test('local search respects actual scaled-edge reach and reserves unscaled label slots', () => {
  const { layout, pin } = setup();
  const a = layout.find(pin, { x: 0.5, y: 0.5 }, null)!;
  assert.ok(layout.isValid(pin, a));
  assert.ok(Math.hypot(...Object.values(layout.leader(pin, a))) <= 120 + 1e-6);
  layout.reserve(pin, a);
  const b = layout.find(pin, { x: 0.5, y: 0.5 }, null)!;
  assert.ok(
    Math.abs(a.x - b.x) >= pin.width + 8 - 1e-6 || Math.abs(a.y - b.y) >= pin.height + 8 - 1e-6,
  );
});

void test('model coverage is soft, including when it fills the entire screen', () => {
  const { viewport, pin, createLayout } = setup();
  const layout = createLayout(viewport, [
    [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ],
  ]);
  assert.ok(layout.find(pin, null, null));
});

void test('separate coverage polygons preserve the open gap between model blocks', () => {
  const { viewport, pin, createLayout } = setup();
  const layout = createLayout(
    viewport,
    [
      [
        { x: 0, y: 0 },
        { x: 0.4, y: 0 },
        { x: 0.4, y: 1 },
        { x: 0, y: 1 },
      ],
      [
        { x: 0.6, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0.6, y: 1 },
      ],
    ],
    { coveragePadding: 0, radialBias: 0 },
  );
  const offset = layout.find(pin, null, null)!;
  assert.ok(Math.abs(offset.x) < 1e-6);
});

void test('a 0.2px model-center move retains the valid local offset', () => {
  const { layout, pin, createLayout } = setup();
  const first = layout.find(pin, { x: 0.4998, y: 0.5 }, null)!;
  const second = createLayout().find({ ...pin, anchorX: 500.2 }, { x: 0.5, y: 0.5 }, first)!;
  assert.deepEqual(second, first);
});

void test('shrinking the cap safely clamps the same ray without exceeding the edge limit', () => {
  const { viewport, pin, createLayout } = setup();
  const first = createLayout(viewport, [], { stemLength: 140, maxStemLength: 200 }).find(
    pin,
    null,
    null,
  )!;
  const layout = createLayout(viewport, [], { stemLength: 60, maxStemLength: 60 });
  const next = layout.shorten(pin, first)!;
  assert.ok(next);
  assert.ok(Math.hypot(next.x, next.y) < Math.hypot(first.x, first.y));
  assert.ok(Math.hypot(...Object.values(layout.leader(pin, next))) <= 60 + 1e-6);
});

void test('a legal destination across a panel is not a legal straight transition', () => {
  const { viewport, pin, createLayout } = setup();
  const layout = createLayout(
    { ...viewport, obstacles: [{ left: 480, right: 520, top: 350, bottom: 450 }] },
    [],
    { maxStemLength: 300 },
  );
  const from = { x: -180, y: 0 },
    to = { x: 180, y: 0 };
  assert.ok(layout.isValid(pin, from) && layout.isValid(pin, to));
  assert.equal(layout.canMove(pin, from, to), false);
});

void test('panel coverage and a tiny viewport reject impossible slots', () => {
  const { viewport, pin, createLayout } = setup();
  const covered = createLayout(
    { ...viewport, obstacles: [{ left: 0, right: 1000, top: 0, bottom: 800 }] },
    [],
  );
  assert.equal(covered.find(pin, null, null), null);
  const tiny = createLayout({ width: 100, height: 40, obstacles: [] }, []);
  assert.equal(tiny.find({ ...pin, anchorX: 50, anchorY: 20 }, null, null), null);
});

void test('validation, shortening and leader geometry work immediately after construction', () => {
  const { layout, pin } = setup();
  const offset = { x: 100, y: 0 };
  assert.equal(layout.isValid(pin, offset), true);
  assert.equal(layout.canMove(pin, offset, { x: 110, y: 0 }), true);
  const shortened = layout.shorten(pin, { x: 250, y: 0 })!;
  assert.ok(shortened);
  assert.equal(layout.isValid(pin, shortened), true);
  assert.ok(Math.abs(layout.leader(pin, shortened).x - 120) < 1e-6);

  // Switching geometry cannot change subsequent checks for the original pin.
  layout.leader({ ...pin, width: 20, scale: 1 }, offset);
  assert.equal(layout.isValid(pin, offset), true);
  assert.deepEqual(layout.shorten(pin, { x: 250, y: 0 }), shortened);
});

void test('placement passes keep reservations and policies independent', () => {
  const { layout, viewport, pin, createLayout } = setup();
  const first = layout.find(pin, null, null)!;
  layout.reserve(pin, first);
  assert.equal(layout.isValid(pin, first), false);

  const fresh = createLayout();
  assert.equal(fresh.isValid(pin, first), true);
  assert.deepEqual(fresh.find(pin, null, null), first);

  const shorter = createLayout(viewport, [], { stemLength: 60, maxStemLength: 60 });
  const long = { x: 156, y: 0 }; // 100 units beyond the scaled edge.
  assert.equal(shorter.isValid(pin, long), false);
  assert.equal(fresh.isValid(pin, long), true);
});

void test('leader meets the rounded button edge for every direction and optical scale', () => {
  const { layout, pin } = setup();
  for (const width of [20, 70, 160]) {
    for (const scale of [0.5, 0.8, 1]) {
      for (let degrees = 0; degrees < 360; degrees += 5) {
        const angle = (degrees * Math.PI) / 180;
        const offset = { x: 200 * Math.cos(angle), y: 200 * Math.sin(angle) };
        const geometry = { ...pin, width, scale };
        const end = layout.leader(geometry, offset);
        const radius = Math.min(
          PIN_CORNER_RADIUS * scale,
          (width * scale) / 2,
          (pin.height * scale) / 2,
        );
        const qx = Math.abs(end.x - offset.x) - (width * scale) / 2 + radius;
        const qy = Math.abs(end.y - offset.y) - (pin.height * scale) / 2 + radius;
        const signedDistance =
          Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
        assert.ok(Math.abs(signedDistance) < 1e-6, 'Endpoint is not on the rounded edge');
      }
    }
  }
});
