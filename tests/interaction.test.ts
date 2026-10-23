import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InteractionController } from '../src/viewer/InteractionController.ts';
import type { PartKey, PartPointerEvent } from '../src/viewer/contracts.ts';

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

test('pointer moves coalesce into one hover hit per frame; camera motion refreshes hover', () => {
  const element = new EventTarget();
  const events: PartPointerEvent[] = [];
  let calls = 0;
  let part: PartKey | null = 'case';
  const controller = new InteractionController({
    element: element as HTMLElement,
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

test('click uses its own coordinates and dragging back to the origin is not a click', () => {
  const element = new EventTarget();
  const events: PartPointerEvent[] = [];
  const controller = new InteractionController({
    element: element as HTMLElement,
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

test('cancel, assembly replacement, and disposal discard pending input', () => {
  const element = new EventTarget();
  const events: PartPointerEvent[] = [];
  let invalidations = 0;
  const controller = new InteractionController({
    element: element as HTMLElement,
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
