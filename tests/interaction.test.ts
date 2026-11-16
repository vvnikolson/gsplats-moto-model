import type { MotoPartKey } from '../src/assemblies/moto.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InteractionController } from '../src/workspace/InteractionController.ts';
import type { PartPointerEvent } from '../src/engine/contracts.ts';

function pointer(element: EventTarget, type: string, x = 10, overrides = {}) {
  const event = new Event(type);
  Object.assign(event, {
    clientX: x,
    clientY: 20,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    ...overrides,
  });
  element.dispatchEvent(event);
}

void test('disabled input tracks the pointer without picking or retaining clicks', () => {
  const element = new EventTarget();
  const events: PartPointerEvent<string>[] = [];
  let requests = 0,
    picks = 0,
    pickedX = 0;
  const controller = new InteractionController({
    element: element as HTMLElement,
    canHover: () => true,
    pick: ({ clientX }) => {
      picks++;
      pickedX = clientX;
      return 'a';
    },
    invalidate: () => {
      requests++;
    },
    emit: (value) => events.push(value),
  });
  pointer(element, 'pointermove', 10);
  pointer(element, 'pointerdown');
  pointer(element, 'pointerup');
  controller.setEnabled(false);
  const before = requests;
  pointer(element, 'pointermove', 50);
  pointer(element, 'pointerdown');
  pointer(element, 'pointerup');
  controller.update();
  assert.equal(requests, before);
  assert.equal(picks, 0);
  controller.setEnabled(true);
  controller.update();
  assert.equal(pickedX, 50);
  assert.deepEqual(events, [{ type: 'hover', partKey: 'a' }]);
  controller.setEnabled(false);
  pointer(element, 'pointerleave');
  controller.setEnabled(true);
  controller.update();
  assert.equal(picks, 1, 'a pointer that left while disabled must not be picked');
  controller.dispose();
});

void test('pointer moves coalesce into one hover hit per frame; view changes refresh hover', () => {
  const element = new EventTarget();
  const events: PartPointerEvent<MotoPartKey>[] = [];
  let calls = 0;
  let part: MotoPartKey | null = 'case';
  const controller = new InteractionController({
    element: element as HTMLElement,
    canHover: () => true,
    pick: () => {
      calls++;
      return part;
    },
    invalidate: () => {},
    emit: (event) => events.push(event),
  });
  pointer(element, 'pointermove', 1);
  pointer(element, 'pointermove', 2);
  pointer(element, 'pointermove', 3);
  assert.equal(calls, 0);
  controller.update();
  assert.equal(calls, 1);
  assert.deepEqual(events, [{ type: 'hover', partKey: 'case' }]);
  controller.update();
  assert.equal(events.length, 1);
  assert.equal(calls, 1);
  part = 'exhaust_pipe';
  controller.invalidateView();
  controller.update();
  assert.deepEqual(events[1], { type: 'hover', partKey: 'exhaust_pipe' });
  pointer(element, 'pointerleave');
  controller.update();
  assert.deepEqual(events[2], { type: 'hover', partKey: null });
  controller.dispose();
});

void test('leaving clears hover before another surface takes over, without a deferred reset', () => {
  const element = new EventTarget();
  const events: PartPointerEvent<MotoPartKey>[] = [];
  let hovered: MotoPartKey | null = null;
  const controller = new InteractionController<MotoPartKey>({
    element: element as HTMLElement,
    canHover: () => true,
    pick: () => 'case',
    invalidate: () => {},
    emit: (event) => {
      events.push(event);
      hovered = event.partKey;
    },
  });

  pointer(element, 'pointermove');
  controller.update();
  pointer(element, 'pointerleave');
  assert.equal(hovered, null);

  hovered = 'exhaust_pipe';
  controller.update();
  assert.equal(hovered, 'exhaust_pipe');
  assert.deepEqual(events, [
    { type: 'hover', partKey: 'case' },
    { type: 'hover', partKey: null },
  ]);
  controller.dispose();
});

void test('click uses its own coordinates and dragging back to the origin is not a click', () => {
  const element = new EventTarget();
  const events: PartPointerEvent<MotoPartKey>[] = [];
  const controller = new InteractionController({
    element: element as HTMLElement,
    canHover: () => true,
    pick: (position) => (position.clientX < 20 ? 'case' : 'exhaust_pipe'),
    invalidate: () => {},
    emit: (event) => events.push(event),
  });
  pointer(element, 'pointerdown', 30);
  pointer(element, 'pointerup', 31);
  pointer(element, 'pointermove', 10);
  controller.update();
  assert.deepEqual(events, [
    { type: 'hover', partKey: 'case' },
    { type: 'click', partKey: 'exhaust_pipe' },
  ]);
  events.length = 0;
  pointer(element, 'pointerdown', 10);
  pointer(element, 'pointermove', 100);
  pointer(element, 'pointermove', 10);
  pointer(element, 'pointerup', 10);
  controller.update();
  assert.deepEqual(events, []);
  pointer(element, 'pointerdown', 10, { button: 2 });
  pointer(element, 'pointerup', 10, { button: 2 });
  controller.update();
  assert.deepEqual(events, []);
  controller.dispose();
});

void test('cancel, assembly replacement, and disposal discard pending input', () => {
  const element = new EventTarget();
  const events: PartPointerEvent<MotoPartKey>[] = [];
  let invalidations = 0;
  const controller = new InteractionController({
    element: element as HTMLElement,
    canHover: () => true,
    pick: () => 'case',
    invalidate: () => invalidations++,
    emit: (event) => events.push(event),
  });
  pointer(element, 'pointerdown');
  pointer(element, 'pointercancel');
  pointer(element, 'pointerup');
  controller.update();
  assert.deepEqual(events, []);
  pointer(element, 'pointerdown');
  pointer(element, 'pointerup');
  controller.reset();
  controller.update();
  assert.deepEqual(events, []);
  controller.dispose();
  const before = invalidations;
  pointer(element, 'pointermove');
  pointer(element, 'pointerdown');
  pointer(element, 'pointerup');
  assert.equal(invalidations, before);
  assert.deepEqual(events, []);
});

void test('navigation clears hover and defers pointer and viewport queries until the view is stable', () => {
  const element = new EventTarget();
  const events: PartPointerEvent<MotoPartKey>[] = [];
  const positions: number[] = [];
  let stable = true;
  const controller = new InteractionController({
    element: element as HTMLElement,
    canHover: () => stable,
    pick: (position) => {
      assert.ok(stable, 'hover must not query a moving view');
      positions.push(position.clientX);
      return position.clientX < 20 ? 'case' : 'exhaust_pipe';
    },
    invalidate: () => {},
    emit: (event) => events.push(event),
  });
  pointer(element, 'pointermove', 10);
  controller.update();
  stable = false;
  controller.invalidateView();
  for (let frame = 0; frame < 30; frame++) {
    pointer(element, 'pointermove', 30 + frame);
    controller.invalidateView();
    controller.update();
  }
  assert.deepEqual(positions, [10]);
  assert.deepEqual(events, [
    { type: 'hover', partKey: 'case' },
    { type: 'hover', partKey: null },
  ]);
  stable = true;
  controller.update();
  controller.update();
  assert.deepEqual(positions, [10, 59]);
  assert.deepEqual(events.at(-1), { type: 'hover', partKey: 'exhaust_pipe' });

  stable = false;
  pointer(element, 'pointerleave');
  controller.update();
  stable = true;
  controller.update();
  assert.deepEqual(positions, [10, 59], 'leaving during navigation must not restore hover');
  assert.deepEqual(events.at(-1), { type: 'hover', partKey: null });
  controller.dispose();
});

void test('clicks query their own position even when hover is stale or suspended', () => {
  const element = new EventTarget();
  const events: PartPointerEvent<MotoPartKey>[] = [];
  let stable = true;
  let part: MotoPartKey = 'case';
  let calls = 0;
  const controller = new InteractionController({
    element: element as HTMLElement,
    canHover: () => stable,
    pick: () => {
      calls++;
      return part;
    },
    invalidate: () => {},
    emit: (event) => events.push(event),
  });
  pointer(element, 'pointermove', 10);
  controller.update();
  part = 'exhaust_pipe';
  pointer(element, 'pointerdown', 10);
  pointer(element, 'pointerup', 10);
  controller.update();
  assert.equal(calls, 2);
  assert.deepEqual(events.at(-1), { type: 'click', partKey: 'exhaust_pipe' });

  stable = false;
  part = 'right_mirror';
  controller.invalidateView();
  pointer(element, 'pointerdown', 10);
  pointer(element, 'pointerup', 10);
  controller.update();
  assert.equal(calls, 3, 'a click during damping performs exactly one independent query');
  assert.deepEqual(events.slice(-2), [
    { type: 'hover', partKey: null },
    { type: 'click', partKey: 'right_mirror' },
  ]);
  controller.dispose();
});

for (const part of ['case', null] as const) {
  void test(`hover and click share a fresh ${part ?? 'miss'} only within the current frame`, () => {
    const element = new EventTarget();
    const events: PartPointerEvent<MotoPartKey>[] = [];
    let current: MotoPartKey | null = part;
    let calls = 0;
    const controller = new InteractionController({
      element: element as HTMLElement,
      canHover: () => true,
      pick: () => {
        calls++;
        return current;
      },
      invalidate: () => {},
      emit: (event) => events.push(event),
    });
    pointer(element, 'pointermove');
    pointer(element, 'pointerdown');
    pointer(element, 'pointerup');
    controller.update();
    assert.equal(calls, 1, 'a fresh hover query also resolves the click, including a miss');
    assert.deepEqual(events.at(-1), { type: 'click', partKey: part });

    current = 'exhaust_pipe';
    pointer(element, 'pointerdown');
    pointer(element, 'pointerup');
    controller.update();
    assert.equal(calls, 2, 'the previous frame cannot supply a click result');
    assert.deepEqual(events.at(-1), { type: 'click', partKey: 'exhaust_pipe' });
    controller.dispose();
  });
}

void test('suspended pointer input keeps the latest position without requesting render frames', () => {
  const element = new EventTarget();
  let canHover = false;
  let invalidations = 0;
  const positions: number[] = [];
  const controller = new InteractionController({
    element: element as HTMLElement,
    canHover: () => canHover,
    pick: (position) => {
      positions.push(position.clientX);
      return null;
    },
    invalidate: () => invalidations++,
    emit: () => {},
  });
  for (let x = 10; x < 40; x++) {
    pointer(element, 'pointermove', x);
  }
  assert.equal(invalidations, 0);
  assert.deepEqual(positions, []);
  canHover = true;
  controller.invalidateView();
  assert.equal(invalidations, 0, 'the engine already owns the view-change frame');
  controller.update();
  assert.deepEqual(positions, [39]);
  controller.dispose();
});

void test('disposal from a click subscriber stops the remaining queued queries', () => {
  const element = new EventTarget();
  let calls = 0;
  const controller = new InteractionController({
    element: element as HTMLElement,
    canHover: () => true,
    pick: () => {
      calls++;
      return null;
    },
    invalidate: () => {},
    emit: () => controller.dispose(),
  });
  pointer(element, 'pointerdown', 10);
  pointer(element, 'pointerup', 10);
  pointer(element, 'pointerdown', 30);
  pointer(element, 'pointerup', 30);
  controller.update();
  assert.equal(calls, 1);
});
