import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CALLOUT_HEIGHT,
  CalloutLayout,
  calloutColumnWidth,
  calloutLeaderPoints,
  createCalloutViewport,
} from '../src/annotations/calloutLayout.ts';

test('composition selects one free interval per column, with upper tie preference', () => {
  const viewport = createCalloutViewport(800, 600, [
    { left: 0, right: 180, top: 200, bottom: 400 },
  ]);
  assert.deepEqual(viewport.leftColumn, { top: 12, bottom: 192 });
  assert.deepEqual(viewport.rightColumn, { top: 12, bottom: 588 });
  const blocked = createCalloutViewport(800, 600, [{ left: 0, right: 800, top: 0, bottom: 600 }]);
  assert.deepEqual(
    new CalloutLayout(() => ['part']).update([{ partKey: 'part', u: 0.2, v: 0.5 }], blocked),
    [],
  );
});

test('admission uses manifest order, placement uses vertical order, and overflow does not change sides', () => {
  const viewport = {
    width: 800,
    height: 300,
    leftColumn: { top: 10, bottom: 114 },
    rightColumn: { top: 10, bottom: 290 },
  };
  const layout = new CalloutLayout(() => ['a', 'b', 'c', 'd']);
  const result = layout.update(
    [
      { partKey: 'd', u: 0.2, v: 0.1 },
      { partKey: 'c', u: 0.2, v: 0.2 },
      { partKey: 'b', u: 0.2, v: 0.3 },
      { partKey: 'a', u: 0.2, v: 0.4 },
    ],
    viewport,
  );
  assert.deepEqual(
    result.map((point) => point.partKey),
    ['b', 'a'],
  );
  assert.ok(
    result.every(
      (point) => point.side === 'left' && point.y >= 10 && point.y + CALLOUT_HEIGHT <= 114,
    ),
  );
});

test('side hysteresis retains a side through the center and has exact leader shelf geometry', () => {
  const layout = new CalloutLayout(() => ['part']);
  const viewport = createCalloutViewport(800, 600, []);
  const at = (u: number) => layout.update([{ partKey: 'part', u, v: 0.5 }], viewport)[0]!;
  assert.equal(at(0.49).side, 'left');
  assert.equal(at(0.55).side, 'left');
  const right = at(0.56);
  assert.equal(right.side, 'right');
  assert.equal(at(0.45).side, 'right');
  assert.equal(at(0.44).side, 'left');
  const shelfY = right.y + CALLOUT_HEIGHT;
  assert.equal(
    calloutLeaderPoints(right),
    `${right.anchorX},${right.anchorY} ${right.x},${shelfY} ${right.x + right.width},${shelfY}`,
  );
});

test('seeded layouts keep all admitted rectangles inside their columns and apart at tiny and large sizes', () => {
  const keys = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  let seed = 42;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  for (let iteration = 0; iteration < 500; iteration++) {
    const width = Math.floor(random() * 1200);
    const height = Math.floor(random() * 1000);
    const viewport = createCalloutViewport(width, height, [
      { left: 0, right: 200, top: 0, bottom: height / 3 },
    ]);
    const input = keys.map((partKey) => ({ partKey, u: random(), v: random() }));
    const layout = new CalloutLayout(() => keys);
    const output = layout.update(input, viewport);
    assert.deepEqual(
      layout.update(input, viewport),
      output,
      'same observation must retain its layout',
    );
    assert.ok(calloutColumnWidth(width) <= 160);
    for (const point of output) {
      const bounds = point.side === 'left' ? viewport.leftColumn : viewport.rightColumn;
      assert.ok(Number.isFinite(point.x + point.y));
      assert.ok(point.x >= 0 && point.x + point.width <= width);
      assert.ok(point.y >= bounds.top - 1e-10 && point.y + CALLOUT_HEIGHT <= bounds.bottom + 1e-10);
      for (const other of output) {
        if (other.partKey !== point.partKey && other.side === point.side) {
          assert.ok(Math.abs(other.y - point.y) >= CALLOUT_HEIGHT + 8 - 1e-10);
        }
      }
    }
  }
});

test('key identity retains hysteresis through replacement, reorder and occlusion; removal ends it', () => {
  let keys = ['a', 'b'];
  const layout = new CalloutLayout(() => keys);
  const viewport = createCalloutViewport(800, 600, []);
  const at = (u: number) =>
    layout.update(
      keys.map((partKey) => ({ partKey, u, v: 0.5 })),
      viewport,
    );
  assert.ok(at(0.44).every((entry) => entry.side === 'left'));
  keys = [...keys];
  assert.ok(at(0.52).every((entry) => entry.side === 'left'));
  keys = ['b', 'a'];
  assert.deepEqual(
    at(0.52).map((entry) => entry.partKey),
    keys,
    'equal v follows current manifest order',
  );
  layout.update([], viewport);
  assert.ok(
    at(0.52).every((entry) => entry.side === 'left'),
    'occlusion retains history',
  );
  keys = ['b'];
  at(0.52);
  keys = ['a', 'b'];
  assert.deepEqual(
    at(0.52).map(({ partKey, side }) => [partKey, side]),
    [
      ['b', 'left'],
      ['a', 'right'],
    ],
  );
});
