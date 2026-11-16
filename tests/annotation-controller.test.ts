import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AnnotationController } from '../src/engine/annotations/AnnotationController.ts';
import type { AnnotationProjector } from '../src/engine/annotations/contracts.ts';
import { EMPTY_ANNOTATION_SNAPSHOT, type AnnotationSnapshot } from '../src/engine/index.ts';

function source(): AnnotationProjector<string> {
  const snapshot = Object.freeze({ ...EMPTY_ANNOTATION_SNAPSHOT, sourceId: crypto.randomUUID() });
  return {
    sourceId: snapshot.sourceId,
    project: () => ({ snapshot, nextUpdateAt: 50 }),
    reset() {},
  };
}

void test('a reset from a subscriber cannot deliver an old snapshot after the empty snapshot', () => {
  const controller = new AnnotationController<string>((error) => assert.fail(String(error)));
  controller.onAnnotations((snapshot) => {
    if (snapshot.sourceId !== null) {
      controller.reset();
    }
  });
  const delivered: AnnotationSnapshot<string>[] = [];
  controller.onAnnotations((snapshot) => delivered.push(snapshot));
  controller.setSource(source());
  controller.observe(10);
  assert.ok(delivered.every((snapshot) => snapshot === EMPTY_ANNOTATION_SNAPSHOT));
  assert.equal(controller.nextUpdateAt, 0);
});

void test('demand pauses the projector and resumes by deadline; a second subscriber keeps the warm snapshot', () => {
  const controller = new AnnotationController<string>((error) => assert.fail(String(error)));
  const projector = source();
  let projects = 0,
    resets = 0;
  controller.setSource({
    ...projector,
    project: (time) => {
      projects++;
      return projector.project(time);
    },
    reset: () => {
      resets++;
    },
  });
  controller.observe(0);
  assert.equal(projects, 0);
  assert.equal(controller.nextUpdateAt, null);
  const stop = controller.onAnnotations(() => {});
  assert.equal(controller.nextUpdateAt, 0);
  controller.observe(10);
  const replay: AnnotationSnapshot<string>[] = [];
  const stopSecond = controller.onAnnotations((value) => replay.push(value));
  assert.equal(replay[0]!.sourceId, projector.sourceId);
  assert.equal(controller.nextUpdateAt, 50);
  stop();
  assert.equal(resets, 0);
  stopSecond();
  stopSecond();
  assert.equal(resets, 1);
  assert.equal(controller.nextUpdateAt, null);
  controller.observe(100);
  assert.equal(projects, 1);
  controller.onAnnotations((value) => replay.push(value));
  assert.equal(replay.at(-1), EMPTY_ANNOTATION_SNAPSHOT);
  assert.equal(controller.nextUpdateAt, 0);
});

void test('last unsubscribe during publication cannot restore an obsolete deadline', () => {
  const controller = new AnnotationController<string>((error) => assert.fail(String(error)));
  controller.setSource(source());
  const stop = controller.onAnnotations((snapshot) => {
    if (snapshot.sourceId !== null) {
      stop();
    }
  });
  controller.observe(10);
  assert.equal(controller.nextUpdateAt, null);
  const replay: AnnotationSnapshot<string>[] = [];
  controller.onAnnotations((value) => replay.push(value));
  assert.equal(replay[0], EMPTY_ANNOTATION_SNAPSHOT);
  assert.equal(controller.nextUpdateAt, 0);
});

void test('source replacement retires the old snapshot and deadline before any new observation', () => {
  const controller = new AnnotationController<string>((error) => assert.fail(String(error)));
  const snapshots: AnnotationSnapshot<string>[] = [];
  const deadlines: (number | null)[] = [];
  controller.onAnnotations((snapshot) => {
    snapshots.push(snapshot);
    deadlines.push(controller.nextUpdateAt);
  });
  const first = source(),
    second = source();
  controller.setSource(first);
  controller.observe(10);
  assert.equal(snapshots.at(-1)!.sourceId, first.sourceId);
  assert.equal(deadlines.at(-1), 50);
  controller.setSource(first);
  assert.equal(snapshots.length, 2);
  controller.setSource(second);
  assert.equal(snapshots.at(-1), EMPTY_ANNOTATION_SNAPSHOT);
  assert.equal(deadlines.at(-1), 0);
  const replayed: AnnotationSnapshot<string>[] = [];
  controller.onAnnotations((snapshot) => replayed.push(snapshot));
  assert.equal(replayed[0], EMPTY_ANNOTATION_SNAPSHOT);
  controller.observe(20);
  assert.equal(snapshots.at(-1)!.sourceId, second.sourceId);
});

void test('unchanged snapshots update deadlines silently; reset and disposal end publication', () => {
  const errors: unknown[] = [];
  const controller = new AnnotationController<string>((error) => errors.push(error));
  const projector = source();
  let deadline: number | null = 50,
    resets = 0;
  const observation = projector.project(0);
  const snapshots: AnnotationSnapshot<string>[] = [];
  const stop = controller.onAnnotations((snapshot) => snapshots.push(snapshot));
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
  assert.equal(snapshots.length, 2);
  assert.equal(controller.nextUpdateAt, null);
  controller.reset();
  assert.equal(resets, 1);
  assert.equal(snapshots.at(-1), EMPTY_ANNOTATION_SNAPSHOT);
  assert.equal(errors.length, 3);
  stop();
  stop();
  controller.dispose();
  controller.dispose();
  controller.observe(100);
  assert.equal(snapshots.length, 3);
  assert.throws(() => controller.onAnnotations(() => {}), /disposed/);
});
