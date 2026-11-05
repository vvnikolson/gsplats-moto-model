import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AnnotationController } from '../src/engine/annotations/AnnotationController.ts';
import type { AnnotationProjector } from '../src/engine/annotations/contracts.ts';
import { EMPTY_ANNOTATION_SNAPSHOT, type AnnotationFrame } from '../src/engine/index.ts';

function source(): AnnotationProjector<string> {
  const snapshot = Object.freeze({ ...EMPTY_ANNOTATION_SNAPSHOT, sourceId: crypto.randomUUID() });
  return {
    sourceId: snapshot.sourceId,
    project: () => ({ snapshot, nextUpdateAt: 50 }),
    reset() {},
  };
}

test('a reset from a subscriber cannot deliver an old frame after the empty frame', () => {
  const controller = new AnnotationController<string>(assert.fail);
  controller.onAnnotations((frame) => {
    if (frame.snapshot.sourceId !== null) {
      controller.reset();
    }
  });
  const delivered: AnnotationFrame<string>[] = [];
  controller.onAnnotations((frame) => delivered.push(frame));
  controller.setSource(source());
  controller.observe(10);
  assert.ok(delivered.every((frame) => frame.snapshot === EMPTY_ANNOTATION_SNAPSHOT));
  assert.equal(controller.nextUpdateAt, null);
});

test('source replacement retires the old snapshot and deadline before any new observation', () => {
  const controller = new AnnotationController<string>(assert.fail);
  const frames: AnnotationFrame<string>[] = [];
  const deadlines: (number | null)[] = [];
  controller.onAnnotations((frame) => {
    frames.push(frame);
    deadlines.push(controller.nextUpdateAt);
  });
  const first = source(),
    second = source();
  controller.setSource(first);
  controller.observe(10);
  assert.equal(frames.at(-1)!.snapshot.sourceId, first.sourceId);
  assert.equal(deadlines.at(-1), 50);
  controller.setSource(first);
  assert.equal(frames.length, 2);
  controller.setSource(second);
  assert.equal(frames.at(-1)!.snapshot, EMPTY_ANNOTATION_SNAPSHOT);
  assert.equal(deadlines.at(-1), null);
  const replayed: AnnotationFrame<string>[] = [];
  controller.onAnnotations((frame) => replayed.push(frame));
  assert.equal(replayed[0]!.snapshot, EMPTY_ANNOTATION_SNAPSHOT);
  controller.observe(20);
  assert.equal(frames.at(-1)!.snapshot.sourceId, second.sourceId);
  assert.equal(frames.at(-1)!.timeMs, 20);
});

test('unchanged snapshots update deadlines silently; reset and disposal end publication', () => {
  const errors: unknown[] = [];
  const controller = new AnnotationController<string>((error) => errors.push(error));
  const projector = source();
  let deadline: number | null = 50,
    resets = 0;
  const observation = projector.project(0);
  const frames: AnnotationFrame<string>[] = [];
  const stop = controller.onAnnotations((frame) => frames.push(frame));
  controller.onAnnotations(() => {
    throw new Error('subscriber failed');
  });
  controller.setSource({
    ...projector,
    project: () => ({ ...observation, nextUpdateAt: deadline }),
    reset: () => {
      resets++;
    },
  });
  controller.observe(10);
  deadline = null;
  controller.observe(50);
  assert.equal(frames.length, 2);
  assert.equal(controller.nextUpdateAt, null);
  controller.reset();
  assert.equal(resets, 1);
  assert.equal(frames.at(-1)!.snapshot, EMPTY_ANNOTATION_SNAPSHOT);
  assert.equal(errors.length, 3);
  stop();
  stop();
  controller.dispose();
  controller.dispose();
  controller.observe(100);
  assert.equal(frames.length, 3);
  assert.throws(() => controller.onAnnotations(() => {}), /disposed/);
});
