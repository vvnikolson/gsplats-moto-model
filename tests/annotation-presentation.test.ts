import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AnnotationPresentation,
  type PresentedAnnotation,
} from '../src/ui/annotations/AnnotationPresentation.ts';
import { AnnotationDriver, type AnnotationClock } from '../src/ui/annotations/AnnotationDriver.ts';
import { AnnotationSettings } from '../src/ui/annotations/AnnotationSettings.ts';
import {
  EMPTY_ANNOTATION_SNAPSHOT,
  type AnnotationSnapshot,
  type RegionAnnotation,
} from '../src/engine/annotations/index.ts';

function region(regionId = 0, visibility = 1, u = 0.5): RegionAnnotation {
  return { regionId, visibility, u, v: 0.5, depth: 0.2, cameraDistance: 2 };
}

void test('admission precedes layout and excluded pins lose their placement history', () => {
  let allowed: readonly string[] | null = null;
  const sizes = ['a', 'b', 'c'].map((partKey) => ({ partKey, width: 140, height: 32 }));
  const presentation = new AnnotationPresentation({
    settings: new AnnotationSettings(),
    snapshot: () => ({
      sourceId: 'source',
      coverage: [],
      modelCenter: null,
      parts: sizes.map(({ partKey }) => ({ partKey, regions: [region()] })),
    }),
    viewport: () => ({ width: 200, height: 112, obstacles: [] }),
    sizes: () => sizes,
    selected: () => 'a',
    reducedMotion: () => true,
    allowedParts: () => allowed,
  });
  assert.deepEqual(
    presentation.advance(0).pins.map((pin) => pin.partKey),
    ['a', 'b'],
  );
  allowed = ['c'];
  assert.deepEqual(
    presentation.advance(0).pins.map((pin) => pin.partKey),
    ['c'],
  );
  allowed = [];
  assert.deepEqual(presentation.advance(0).pins, []);
  allowed = null;
  assert.deepEqual(
    presentation.advance(0).pins.map((pin) => pin.partKey),
    ['a', 'b'],
  );
});
function setup() {
  const settings = new AnnotationSettings();
  let snapshot: AnnotationSnapshot<string> = {
    sourceId: crypto.randomUUID(),
    parts: [{ partKey: 'a', regions: [region()] }],
    coverage: [],
    modelCenter: { x: 0.5, y: 0.5 },
  };
  let selected: string | null = null,
    blurEnabled = true,
    reducedMotion = false;
  let viewport = {
    width: 1000,
    height: 800,
    obstacles: [] as { left: number; right: number; top: number; bottom: number }[],
  };
  const presentation = new AnnotationPresentation({
    settings,
    snapshot: () => snapshot,
    viewport: () => viewport,
    sizes: () => [{ partKey: 'a', width: 140, height: 32 }],
    selected: () => selected,
    blurEnabled: () => blurEnabled,
    reducedMotion: () => reducedMotion,
  });
  const input = (regions: RegionAnnotation[]) => {
    snapshot = { ...snapshot, parts: [{ partKey: 'a', regions }] };
  };
  presentation.advance(0);
  presentation.advance(100);
  return {
    settings,
    presentation,
    input,
    setSelected: (value: string | null) => {
      selected = value;
    },
    setBlurEnabled: (value: boolean) => {
      blurEnabled = value;
    },
    source: (value: AnnotationSnapshot<string>) => {
      snapshot = value;
    },
    reduced: () => {
      reducedMotion = true;
    },
    viewport: (value: typeof viewport) => {
      viewport = value;
    },
  };
}

void test('waking after idle starts a region fade instead of spending the idle interval', () => {
  const { presentation, input } = setup();
  const before = presentation.advance(100).pins[0]!;
  input([region(0, 0.25), region(1, 1, 0.7)]);
  const wake = presentation.advance(10_100);
  assert.equal(wake.pins[0]!.regionId, 0);
  assert.equal(wake.pins[0]!.opacity, before.opacity);
  assert.equal(wake.pins[0]!.interactive, false);
  assert.equal(wake.animating, true);
  assert.ok(presentation.advance(10_116).pins[0]!.opacity < before.opacity);
  const replacement = presentation.advance(10_150).pins[0]!;
  assert.equal(replacement.regionId, 1);
  assert.equal(replacement.opacity, 0);
  assert.ok(presentation.advance(10_166).pins[0]!.opacity > 0);
});

void test('waking after idle starts visibility smoothing from the displayed value', () => {
  const { presentation, input } = setup();
  const before = presentation.advance(100).pins[0]!;
  input([region(0, 0.5)]);
  const wake = presentation.advance(10_100);
  assert.equal(wake.pins[0]!.opacity, before.opacity);
  assert.equal(wake.animating, true);
  const next = presentation.advance(10_116).pins[0]!;
  assert.ok(next.opacity < before.opacity && next.opacity > before.opacity / 2);
});

void test("newly measured and returning pins never spend another pin's elapsed time", () => {
  const settings = new AnnotationSettings();
  const a = { partKey: 'a', width: 140, height: 32 };
  const b = { partKey: 'b', width: 140, height: 32 };
  let sizes = [a];
  const presentation = new AnnotationPresentation({
    settings,
    snapshot: () => ({
      sourceId: 'source',
      coverage: [],
      modelCenter: null,
      parts: [
        { partKey: 'a', regions: [region(0, 1, 0.3)] },
        { partKey: 'b', regions: [region(0, 1, 0.7)] },
      ],
    }),
    viewport: () => ({ width: 1000, height: 800, obstacles: [] }),
    sizes: () => sizes,
    selected: () => null,
    reducedMotion: () => false,
  });
  presentation.advance(0);
  sizes = [a, b];
  const active = presentation.advance(40);
  assert.ok(active.pins[0]!.opacity > 0);
  assert.equal(active.pins[1]!.opacity, 0);
  assert.equal(active.pins[1]!.interactive, false);
  assert.equal(presentation.advance(90).animating, false);
  sizes = [a];
  presentation.advance(100);
  sizes = [a, b];
  assert.equal(presentation.advance(10_100).pins[1]!.opacity, 0);
  assert.ok(presentation.advance(10_116).pins[1]!.opacity > 0);
});

void test('a blocked layout sleeps and admits a fresh slot at zero presence when room returns', () => {
  const { presentation, viewport } = setup();
  viewport({
    width: 1000,
    height: 800,
    obstacles: [{ left: 0, right: 1000, top: 0, bottom: 800 }],
  });
  const blocked = presentation.advance(120);
  assert.deepEqual(blocked.pins, []);
  assert.equal(blocked.animating, false);
  viewport({ width: 1000, height: 800, obstacles: [] });
  const admitted = presentation.advance(10_120);
  assert.equal(admitted.pins[0]!.opacity, 0);
  assert.equal(admitted.animating, true);
  assert.ok(presentation.advance(10_136).pins[0]!.opacity > 0);
});

void test('placement priority is independent of manifest output order and preserves depth ties', () => {
  let selected: string | null = null;
  const sizes = ['a', 'b', 'c'].map((partKey) => ({ partKey, width: 140, height: 32 }));
  const presentation = new AnnotationPresentation({
    settings: new AnnotationSettings(),
    snapshot: () => ({
      sourceId: 'source',
      coverage: [],
      modelCenter: null,
      parts: sizes.map(({ partKey }) => ({ partKey, regions: [region()] })),
    }),
    viewport: () => ({ width: 200, height: 112, obstacles: [] }),
    sizes: () => sizes,
    selected: () => selected,
    reducedMotion: () => true,
  });
  assert.deepEqual(
    presentation.advance(0).pins.map((pin) => pin.partKey),
    ['a', 'b'],
  );
  selected = 'c';
  const result = presentation.advance(0);
  assert.deepEqual(
    result.pins.map((pin) => pin.partKey),
    ['a', 'c'],
  );
  assert.equal(result.pins[1]!.zIndex, 1);
  assert.equal(result.pins[0]!.zIndex, 2);
});

void test('published geometry and source identity stay frozen after later updates', () => {
  const { presentation, input } = setup();
  const result = presentation.advance(110);
  const before = JSON.stringify(result);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.pins));
  assert.ok(result.pins.every(Object.isFrozen));
  assert.ok(result.pins.every((pin) => !('depth' in pin)));
  input([region(0, 0.5, 0.6)]);
  presentation.advance(120);
  presentation.advance(136);
  assert.equal(JSON.stringify(result), before);
});

for (const action of ['suspend', 'dispose'] as const) {
  void test(`${action} during publication cannot schedule another callback`, () => {
    const { presentation } = setup();
    presentation.reset();
    const pending = new Map<number, () => void>();
    let sequence = 0;
    const driver = new AnnotationDriver(
      presentation,
      {
        now: () => 0,
        request(callback) {
          pending.set(++sequence, callback);
          return sequence;
        },
        cancel(id) {
          pending.delete(id);
        },
      },
      () => driver[action](),
    );
    driver.update();
    assert.equal(pending.size, 0);
    driver.dispose();
  });
}

void test('a nested publication update cannot be overwritten by the outer scheduling decision', () => {
  const { presentation, reduced } = setup();
  presentation.reset();
  const pending = new Set<number>();
  let sequence = 0;
  const driver = new AnnotationDriver(
    presentation,
    {
      now: () => 0,
      request() {
        pending.add(++sequence);
        return sequence;
      },
      cancel(id) {
        pending.delete(id);
      },
    },
    (result) => {
      if (result.animating) {
        reduced();
        driver.update();
      }
    },
  );
  driver.update();
  assert.equal(pending.size, 0);
  driver.dispose();
});

for (const mode of ['idle-wake', 'reduced-motion', 'zero-duration'] as const) {
  void test(`unreachable relocation respects its animation interval: ${mode}`, () => {
    const settings = new AnnotationSettings();
    settings.configure({ ...settings.parameters, radialBias: 1, stickiness: 0 });
    let modelCenter = { x: 0.7, y: 0.5 };
    let reducedMotion = false;
    const snapshot: AnnotationSnapshot<string> = {
      sourceId: crypto.randomUUID(),
      parts: [{ partKey: 'a', regions: [region()] }],
      coverage: [],
      modelCenter: null,
    };
    const presentation = new AnnotationPresentation({
      settings,
      snapshot: () => ({ ...snapshot, modelCenter }),
      viewport: () => ({
        width: 1000,
        height: 800,
        obstacles: [{ left: 495, right: 505, top: 380, bottom: 420 }],
      }),
      sizes: () => [{ partKey: 'a', width: 140, height: 32 }],
      selected: () => 'a',
      reducedMotion: () => reducedMotion,
    });
    presentation.advance(0);
    const before = presentation.advance(100);
    assert.ok(before.pins[0]!.offsetX < 0);
    assert.equal(before.pins[0]!.opacity, 1);

    modelCenter = { x: 0.3, y: 0.5 };
    if (mode === 'reduced-motion') {
      reducedMotion = true;
    } else if (mode === 'zero-duration') {
      settings.configure({ ...settings.parameters, transitionDuration: 0 });
    }
    // Both slots are legal, but the straight path between them crosses the panel.
    if (mode === 'idle-wake') {
      const wake = presentation.advance(10_100);
      assert.equal(wake.pins[0]!.offsetX, before.pins[0]!.offsetX);
      assert.equal(wake.pins[0]!.opacity, 1);
      assert.equal(wake.pins[0]!.interactive, false);
      assert.equal(wake.animating, true);
      const fading = presentation.advance(10_116);
      assert.ok(fading.pins[0]!.opacity > 0 && fading.pins[0]!.opacity < 1);
      const moved = presentation.advance(10_150);
      assert.ok(moved.pins[0]!.offsetX > 0);
      assert.equal(moved.pins[0]!.opacity, 0);
      const settled = presentation.advance(10_200);
      assert.equal(settled.pins[0]!.opacity, 1);
      assert.equal(settled.animating, false);
      return;
    }
    const after = presentation.advance(108);
    assert.ok(after.pins[0]!.offsetX > 0);
    assert.equal(after.pins[0]!.opacity, 1);
    assert.equal(after.pins[0]!.interactive, true);
    assert.equal(after.animating, false);
  });
}

void test('valid region stays held even when a neighbour scores better', () => {
  const { presentation, input } = setup();
  input([region(0, 0.5), region(1, 1, 0.7)]);
  const result = presentation.advance(110);
  assert.equal(result.pins[0]!.regionId, 0);
  assert.equal(result.pins[0]!.anchorX, 500);
});

void test('handover uses fresh old projection until zero, then chooses the latest candidate', () => {
  const { presentation, input } = setup();
  input([region(0, 0.25, 0.51), region(1, 1, 0.7)]);
  const old = presentation.advance(120).pins[0]!;
  assert.equal(old.regionId, 0);
  assert.equal(old.anchorX, 510);
  assert.ok(old.opacity > 0);
  assert.equal(old.interactive, false);
  input([region(0, 0.25, 0.52), region(1, 0.25, 0.7), region(2, 1, 0.3)]);
  const next = presentation.advance(180).pins[0]!;
  assert.equal(next.regionId, 2);
  assert.equal(next.opacity, 0);
  assert.ok(presentation.advance(230).pins[0]!.opacity > 0);
});

void test('current region recovers during fade and cancels replacement', () => {
  const { presentation, input } = setup();
  input([region(0, 0.25), region(1, 1, 0.7)]);
  presentation.advance(120);
  input([region(0, 0.5), region(1, 1, 0.7)]);
  const recovered = presentation.advance(130).pins[0]!;
  assert.equal(recovered.regionId, 0);
  assert.ok(recovered.opacity > 0);
  assert.equal(recovered.interactive, true);
});

void test('same timestamp applies the newest projection without integrating fade twice', () => {
  const { presentation, input } = setup();
  input([region(0, 0.25), region(1, 1, 0.7)]);
  const a = presentation.advance(120).pins[0]!;
  input([region(0, 0.25, 0.5002), region(1, 1, 0.7)]);
  const b = presentation.advance(120).pins[0]!;
  assert.equal(b.opacity, a.opacity);
  assert.equal(b.anchorX, 500.2);
});

void test('quorum is a presentation setting and can re-evaluate a cached raw snapshot', () => {
  const { presentation, input, settings } = setup();
  input([region(0, 0.5), region(1, 0.75, 0.7)]);
  assert.equal(presentation.advance(110).pins[0]!.regionId, 0);
  settings.configure({ ...settings.parameters, quorumThreshold: 0.75 });
  assert.equal(presentation.advance(170).pins[0]!.regionId, 1);
  assert.equal(presentation.advance(220).pins[0]!.interactive, true);
});

void test('live geometry changes stay visible and every emitted leader respects the current cap', () => {
  const { presentation, settings } = setup();
  let time = 100;
  for (const maxStemLength of [160, 200, 120, 80, 60, 100, 200]) {
    settings.configure({
      ...settings.parameters,
      stemLength: Math.min(160, maxStemLength),
      maxStemLength,
    });
    for (let frame = 0; frame < 12; frame++) {
      const pin = presentation.advance((time += 8)).pins[0]!;
      assert.ok(pin.opacity > 0, 'slider changes must not repeatedly fade');
      assert.ok(Math.hypot(pin.leaderX, pin.leaderY) <= maxStemLength + 1e-6);
    }
  }
});

void test('distance optics react to camera dolly even with constant relative depth', () => {
  const { presentation, input, setSelected } = setup();
  const near = presentation.advance(110).pins[0]!;
  input([{ ...region(), cameraDistance: 8 }]);
  const far = presentation.advance(120).pins[0]!;
  assert.ok(far.blur > near.blur && far.scale < near.scale && far.opacity < near.opacity);
  setSelected('a');
  const active = presentation.advance(120).pins[0]!;
  assert.equal(active.blur, 0);
  assert.equal(active.opacity, 1);
});

void test('disabling blur keeps distant and partially occluded labels sharp without changing layout', () => {
  const { presentation, input, setBlurEnabled } = setup();
  input([{ ...region(0, 0.75), depth: 0.9, cameraDistance: 8 }]);
  const blurred = presentation.advance(120).pins[0]!;
  assert.ok(blurred.blur > 0);
  setBlurEnabled(false);
  const sharp = presentation.advance(120).pins[0]!;
  assert.equal(sharp.blur, 0);
  assert.deepEqual({ ...sharp, blur: blurred.blur }, blurred);
  setBlurEnabled(true);
  assert.equal(presentation.advance(120).pins[0]!.blur, blurred.blur);
});

void test('missing or replaced sources clear region and motion history', () => {
  const { presentation, source } = setup();
  source(EMPTY_ANNOTATION_SNAPSHOT);
  assert.deepEqual(presentation.advance(110), { sourceId: null, pins: [], animating: false });
  source({
    sourceId: crypto.randomUUID(),
    parts: [{ partKey: 'a', regions: [region(3)] }],
    coverage: [],
    modelCenter: null,
  });
  const pin = presentation.advance(120).pins[0]!;
  assert.equal(pin.regionId, 3);
  assert.equal(pin.opacity, 0);
});

void test('reduced motion settles atomically and blocked geometry never spins the driver', () => {
  const { presentation, input, reduced, viewport } = setup();
  reduced();
  input([region(0, 0.25), region(1, 1, 0.7)]);
  const result = presentation.advance(101);
  assert.equal(result.pins[0]!.regionId, 1);
  assert.ok(result.pins[0]!.opacity > 0);
  assert.equal(result.animating, false);
  viewport({
    width: 1000,
    height: 800,
    obstacles: [{ left: 0, right: 1000, top: 0, bottom: 800 }],
  });
  const blocked = presentation.advance(102);
  assert.deepEqual(blocked.pins, []);
  assert.equal(blocked.animating, false);
});

for (const order of ['viewer-first', 'ui-first']) {
  void test('driver synchronizes fresh camera data in the same frame: ' + order, () => {
    const { presentation, input } = setup();
    let now = 100,
      sequence = 0,
      published = 0;
    const pending = new Map<number, () => void>();
    const clock: AnnotationClock = {
      now: () => now,
      request: (callback) => {
        pending.set(++sequence, callback);
        return sequence;
      },
      cancel: (id) => {
        pending.delete(id);
      },
    };
    let latest: readonly PresentedAnnotation<string>[] = [];
    const driver = new AnnotationDriver(presentation, clock, ({ pins }) => {
      latest = pins;
      published++;
    });
    input([region(0, 0.5)]);
    driver.update();
    assert.equal(pending.size, 1);
    now = 108;
    const tick = () => {
      const [id, callback] = pending.entries().next().value!;
      pending.delete(id);
      callback();
    };
    const camera = () => {
      input([region(0, 0.5, 0.51)]);
      driver.update();
    };
    if (order === 'viewer-first') {
      camera();
      tick();
    } else {
      tick();
      camera();
    }
    assert.equal(latest[0]!.anchorX, 510);
    assert.equal(latest[0]!.opacity, presentation.advance(now).pins[0]!.opacity);
    assert.ok(pending.size <= 1);
    for (let frame = 0; pending.size && frame < 200; frame++) {
      now += 8;
      tick();
    }
    assert.equal(pending.size, 0, 'driver must sleep after convergence');
    input([region(0, 0.75)]);
    driver.update();
    assert.equal(pending.size, 1);
    driver.suspend();
    assert.equal(pending.size, 0);
    const count = published;
    driver.update();
    assert.equal(published, count);
    driver.resume();
    driver.dispose();
    const disposedCount = published;
    driver.resume();
    driver.update();
    driver.suspend();
    driver.dispose();
    assert.equal(published, disposedCount);
    assert.equal(pending.size, 0);
  });
}

for (const order of ['viewer-first', 'ui-first'] as const) {
  void test(`moving projections stay current during a region handover: ${order}`, () => {
    const { presentation, input } = setup();
    let now = 100,
      id = 0;
    const pending = new Map<number, () => void>();
    let latest: readonly PresentedAnnotation<string>[] = [];
    const driver = new AnnotationDriver(
      presentation,
      {
        now: () => now,
        request(callback) {
          pending.set(++id, callback);
          return id;
        },
        cancel(value) {
          pending.delete(value);
        },
      },
      ({ pins }) => {
        latest = pins;
      },
    );
    input([region(0, 0, 0.4), region(1, 1, 0.6)]);
    driver.update();
    for (now = 108; now <= 252; now += 8) {
      const update = () => {
        input([region(0, 0, 0.4 + now / 10000), region(1, 1, 0.6 + now / 10000)]);
        driver.update();
      };
      const tick = () => {
        const request = pending.entries().next().value;
        if (request) {
          pending.delete(request[0]);
          request[1]();
        }
      };
      if (order === 'ui-first') {
        tick();
        update();
      } else {
        update();
        tick();
      }
      for (const pin of latest) {
        const u = (pin.regionId === 0 ? 0.4 : 0.6) + now / 10000;
        assert.equal(pin.anchorX, u * 1000);
      }
    }
    assert.equal(latest[0]!.regionId, 1);
    driver.dispose();
    assert.equal(pending.size, 0);
  });
}

void test('the injected clock cannot rewind an active animation interval', () => {
  let now = 200;
  const first = setup(),
    reference = setup();
  let latest: readonly PresentedAnnotation<string>[] = [];
  const driver = new AnnotationDriver(
    first.presentation,
    { now: () => now, request: () => 1, cancel() {} },
    ({ pins }) => {
      latest = pins;
    },
  );
  first.input([region(0, 0.5)]);
  reference.input([region(0, 0.5)]);
  now = 200;
  driver.update();
  reference.presentation.advance(200);
  now = 216;
  driver.update();
  reference.presentation.advance(216);
  now = 100;
  driver.update();
  now = 224;
  driver.update();
  const expected = reference.presentation.advance(224);
  assert.equal(latest[0]!.opacity, expected.pins[0]!.opacity);
  driver.dispose();
});

void test('settings validate the entire snapshot before one publication and support reset', () => {
  const settings = new AnnotationSettings();
  let changes = 0;
  const stop = settings.onChange(() => {
    changes++;
  });
  const before = settings.parameters;
  assert.throws(
    () => settings.configure({ ...before, distanceNear: 8, distanceFar: 6 }),
    RangeError,
  );
  assert.equal(settings.parameters, before);
  assert.equal(changes, 0);
  settings.configure({ ...before, stemLength: 80 });
  assert.equal(changes, 1);
  assert.ok(Object.isFrozen(settings.parameters));
  settings.configure(settings.parameters);
  assert.equal(changes, 1);
  settings.reset();
  assert.equal(changes, 2);
  stop();
  settings.configure({ ...before, stemLength: 90 });
  assert.equal(changes, 2);
});

void test('invalidated slot changes location only at zero presence', () => {
  const { presentation, viewport } = setup();
  const old = presentation.advance(100).pins[0]!;
  const x = old.anchorX + old.offsetX,
    y = old.anchorY + old.offsetY;
  viewport({
    width: 1000,
    height: 800,
    obstacles: [{ left: x - 70, right: x + 70, top: y - 16, bottom: y + 16 }],
  });
  const next = presentation.advance(108).pins[0]!;
  assert.ok(next);
  assert.equal(next.opacity, 0);
  assert.equal(next.interactive, false);
});

void test('initial region ties use depth then region identity, independent of input order', () => {
  const { presentation, source } = setup();
  source({
    sourceId: crypto.randomUUID(),
    parts: [{ partKey: 'a', regions: [{ ...region(3), depth: 0.7 }, region(2), region(1)] }],
    coverage: [],
    modelCenter: null,
  });
  assert.equal(presentation.advance(101).pins[0]!.regionId, 1);
});

void test('clipped current anchors switch at zero instead of retaining stale screen coordinates', () => {
  const { presentation, input } = setup();
  input([region(1, 1, 0.7)]);
  const pin = presentation.advance(108).pins[0]!;
  assert.equal(pin.regionId, 1);
  assert.equal(pin.anchorX, 700);
  assert.equal(pin.opacity, 0);
});

void test('source replacement starts a fresh time base even when the new clock starts earlier', () => {
  const { presentation, input, source } = setup();
  input([region(0, 0.5)]);
  presentation.advance(10_100);
  presentation.advance(10_116);
  source({
    sourceId: 'replacement',
    coverage: [],
    modelCenter: null,
    parts: [{ partKey: 'a', regions: [region(2)] }],
  });
  const first = presentation.advance(1);
  assert.equal(first.sourceId, 'replacement');
  assert.equal(first.pins[0]!.regionId, 2);
  assert.equal(first.pins[0]!.opacity, 0);
  assert.ok(presentation.advance(17).pins[0]!.opacity > 0);
});

void test('selection does not bypass visibility quorum', () => {
  const { presentation, input, setSelected } = setup();
  setSelected('a');
  input([region(0, 0.25)]);
  assert.equal(presentation.advance(108).pins[0]!.interactive, false);
  const hidden = presentation.advance(160);
  assert.deepEqual(hidden.pins, []);
  assert.equal(hidden.animating, false);
});
