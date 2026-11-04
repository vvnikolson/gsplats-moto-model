import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OutlineController } from '../src/engine/outline/runtime.ts';
import { SplatViewer } from '../src/engine/core/SplatViewer.ts';
import type { GraphicsRuntime } from '../src/engine/runtime.ts';
import { EMPTY_ANNOTATION_SNAPSHOT } from '../src/engine/index.ts';
import { createSplatViewer } from '../src/engine/runtime.ts';
import { ColorManagement, LinearSRGBColorSpace, SRGBColorSpace } from 'three/webgpu';

test('engine composition sets color policy before pre-init configuration', async (t) => {
  const previous = ColorManagement.workingColorSpace;
  t.after(() => {
    ColorManagement.workingColorSpace = previous;
  });
  ColorManagement.workingColorSpace = LinearSRGBColorSpace;
  const viewer = createSplatViewer({
    createRuntime() {
      throw new Error('No graphics work before init.');
    },
    geometrySource: {
      load(): never {
        throw new Error('Unexpected I/O');
      },
    },
    viewport: { width: 800, height: 600, pixelRatio: 1 },
  });
  assert.equal(ColorManagement.workingColorSpace, SRGBColorSpace);
  viewer.outlines.appearance.setColor('#123456');
  assert.equal(viewer.outlines.appearance.color, '#123456');
  viewer.outlines.select('pyramid-dog');
  assert.equal(viewer.outlines.selected, 'pyramid-dog');
  await viewer.dispose();
});

test('outline capabilities expose only configuration and retain settings across switches', () => {
  const replaced: unknown[] = [];
  const controller = new OutlineController((filter) => {
    replaced.push(filter);
  });
  const controls = controller.controls;
  assert.equal(Object.isFrozen(controls), true);
  assert.equal(Object.isFrozen(controls.cross4), true);
  assert.equal(Object.isFrozen(controls.cross4.parameters), true);
  assert.equal('build' in controls.cross4, false);
  assert.equal('colorNode' in controls.appearance, false);
  assert.equal('hiddenOpacityNode' in controls.appearance, false);
  controls.cross4.configure({ threshold: 0.7 });
  controls.select('dilation');
  controls.select('cross4');
  assert.equal(replaced.length, 2);
  assert.equal(controls.cross4.parameters.threshold, 0.7);
  assert.equal(controls.selected, 'cross4');
});

test('outline selection is not published when graph installation fails', () => {
  const controller = new OutlineController(() => {
    throw new Error('graph failed');
  });
  let changes = 0;
  controller.controls.onSelectionChange(() => {
    changes++;
  });
  assert.throws(() => controller.controls.select('dilation'), /graph failed/);
  assert.equal(controller.controls.selected, 'cross4');
  assert.equal(changes, 0);
});

test('outline selection, parameter and appearance notifications stay independent', () => {
  const installed: unknown[] = [];
  const controller = new OutlineController((filter) => installed.push(filter));
  const controls = controller.controls;
  let selections = 0;
  let parameters = 0;
  let appearance = 0;
  const unsubscribe = controls.onSelectionChange(() => selections++);
  controls.cross4.onChange(() => parameters++);
  controls.appearance.onChange(() => appearance++);
  assert.equal('onChange' in controls, false);
  assert.equal('colorNode' in controller.composition, false);
  assert.equal('setColor' in controller.composition, false);
  controls.cross4.configure({ threshold: 0.65 });
  controls.appearance.setColor('#ff8800');
  controls.appearance.setHiddenOpacity(0.5);
  assert.deepEqual([selections, parameters, appearance], [0, 1, 2]);
  controls.select('cross4');
  assert.equal(installed.length, 0);
  controls.select('dilation');
  assert.deepEqual([selections, parameters, appearance], [1, 1, 2]);
  unsubscribe();
  unsubscribe();
  controls.select('cross4');
  assert.equal(selections, 1);
});

function options(createRuntime: () => GraphicsRuntime) {
  const outline = new OutlineController(() => {});
  return {
    createRuntime,
    geometrySource: {
      load(): never {
        throw new Error('Unexpected I/O');
      },
    },
    viewport: { width: 800, height: 600, pixelRatio: 1 },
    outline: () => outline.filter,
    outlineComposition: outline.composition,
  };
}

test('constructing and disposing an unused viewer never creates a runtime', async () => {
  let creations = 0;
  const viewer = new SplatViewer(
    options(() => {
      creations++;
      throw new Error('Unexpected runtime');
    }),
  );
  const observations: unknown[] = [];
  viewer.onAnnotations((frame) => {
    assert.equal(Object.isFrozen(frame), true);
    observations.push(frame);
  });
  assert.deepEqual(observations, [{ timeMs: 0, snapshot: EMPTY_ANNOTATION_SNAPSHOT }]);
  const disposal = viewer.dispose();
  assert.equal(viewer.dispose(), disposal);
  await disposal;
  assert.equal(creations, 0);
});

test('runtime factory failure is retained and cleanup does not await its own init', async () => {
  let creations = 0;
  const failure = new Error('runtime factory failed');
  const viewer = new SplatViewer(
    options(() => {
      creations++;
      throw failure;
    }),
  );
  const initialization = viewer.init();
  await assert.rejects(initialization, (error) => error === failure);
  assert.equal(viewer.init(), initialization);
  await viewer.dispose();
  assert.equal(creations, 1);
});

test('disposal aborts initialization and waits before releasing its runtime', async () => {
  let finish!: () => void;
  let signal!: AbortSignal;
  let released = 0;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const viewer = new SplatViewer(
    options(() => ({
      get renderer(): never {
        throw new Error('No renderer access after cancellation');
      },
      renderMode: 'on-demand',
      now: () => 0,
      init(value) {
        signal = value;
        return pending;
      },
      async dispose() {
        released++;
      },
    })),
  );
  const initialization = viewer.init();
  const disposal = viewer.dispose();
  assert.equal(signal.aborted, true);
  assert.equal(released, 0);
  finish();
  await initialization;
  await disposal;
  assert.equal(released, 1);
});
