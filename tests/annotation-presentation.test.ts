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
function setup() {
  const settings = new AnnotationSettings();
  let snapshot: AnnotationSnapshot<string> = {
    sourceId: crypto.randomUUID(),
    parts: [{ partKey: 'a', regions: [region()] }],
    coverage: [],
    modelCenter: { x: 0.5, y: 0.5 },
  };
  let selected: string | null = null,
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

for (const mode of ['reduced-motion', 'zero-duration'] as const) {
  test(`unreachable relocation settles in the same tick with ${mode}`, () => {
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
    } else {
      settings.configure({ ...settings.parameters, transitionDuration: 0 });
    }
    // Both slots are legal, but the straight path between them crosses the panel.
    const after = presentation.advance(108);
    assert.ok(after.pins[0]!.offsetX > 0);
    assert.equal(after.pins[0]!.opacity, 1);
    assert.equal(after.pins[0]!.interactive, true);
    assert.equal(after.animating, false);
  });
}

test('valid region stays held even when a neighbour scores better', () => {
  const { presentation, input } = setup();
  input([region(0, 0.5), region(1, 1, 0.7)]);
  const result = presentation.advance(110);
  assert.equal(result.pins[0]!.regionId, 0);
  assert.equal(result.pins[0]!.anchorX, 500);
});

test('handover uses fresh old projection until zero, then chooses the latest candidate', () => {
  const { presentation, input } = setup();
  input([region(0, 0.25, 0.51), region(1, 1, 0.7)]);
  const old = presentation.advance(120).pins[0]!;
  assert.equal(old.regionId, 0);
  assert.equal(old.anchorX, 510);
  assert.ok(old.opacity > 0);
  assert.equal(old.interactive, false);
  input([region(0, 0.25, 0.52), region(1, 0.25, 0.7), region(2, 1, 0.3)]);
  const next = presentation.advance(160).pins[0]!;
  assert.equal(next.regionId, 2);
  assert.equal(next.opacity, 0);
  assert.ok(presentation.advance(210).pins[0]!.opacity > 0);
});

test('current region recovers during fade and cancels replacement', () => {
  const { presentation, input } = setup();
  input([region(0, 0.25), region(1, 1, 0.7)]);
  presentation.advance(120);
  input([region(0, 0.5), region(1, 1, 0.7)]);
  const recovered = presentation.advance(130).pins[0]!;
  assert.equal(recovered.regionId, 0);
  assert.ok(recovered.opacity > 0);
  assert.equal(recovered.interactive, true);
});

test('same timestamp applies the newest projection without integrating fade twice', () => {
  const { presentation, input } = setup();
  input([region(0, 0.25), region(1, 1, 0.7)]);
  const a = presentation.advance(120).pins[0]!;
  input([region(0, 0.25, 0.5002), region(1, 1, 0.7)]);
  const b = presentation.advance(120).pins[0]!;
  assert.equal(b.opacity, a.opacity);
  assert.equal(b.anchorX, 500.2);
});

test('quorum is a presentation setting and can re-evaluate a cached raw snapshot', () => {
  const { presentation, input, settings } = setup();
  input([region(0, 0.5), region(1, 0.75, 0.7)]);
  assert.equal(presentation.advance(110).pins[0]!.regionId, 0);
  settings.configure({ ...settings.parameters, quorumThreshold: 0.75 });
  assert.equal(presentation.advance(170).pins[0]!.regionId, 1);
  assert.equal(presentation.advance(220).pins[0]!.interactive, true);
});

test('live geometry changes stay visible and every emitted leader respects the current cap', () => {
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

test('distance optics react to camera dolly even with constant relative depth', () => {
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

test('missing or replaced sources clear region and motion history', () => {
  const { presentation, source } = setup();
  source(EMPTY_ANNOTATION_SNAPSHOT);
  assert.deepEqual(presentation.advance(110), { pins: [], animating: false });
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

test('reduced motion settles atomically and blocked geometry never spins the driver', () => {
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
  assert.deepEqual(presentation.advance(102), { pins: [], animating: false });
});

for (const order of ['viewer-first', 'ui-first']) {
  test('driver synchronizes fresh camera data in the same frame: ' + order, () => {
    const { presentation, input } = setup();
    let now = 100,
      sequence = 0,
      published = 0;
    const pending = new Map<number, (time: number) => void>();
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
    const driver = new AnnotationDriver(presentation, clock, (pins) => {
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
      callback(now);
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
    assert.equal(pending.size, 0);
  });
}

for (const order of ['viewer-first', 'ui-first'] as const) {
  test(`moving projections stay current during a region handover: ${order}`, () => {
    const { presentation, input } = setup();
    let now = 100,
      id = 0;
    const pending = new Map<number, (time: number) => void>();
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
      (pins) => {
        latest = pins;
      },
    );
    input([region(0, 0, 0.4), region(1, 1, 0.6)]);
    driver.update();
    for (now = 108; now <= 252; now += 8) {
      const update = () => {
        input([region(0, 0, 0.4 + now / 10000), region(1, 1, 0.6 + now / 10000)]);
        driver.update(now);
      };
      const tick = () => {
        const request = pending.entries().next().value;
        if (request) {
          pending.delete(request[0]);
          request[1](now);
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

test('replayed observation timestamps cannot rewind the animation clock', () => {
  const first = setup(),
    reference = setup();
  let latest: readonly PresentedAnnotation<string>[] = [];
  const driver = new AnnotationDriver(
    first.presentation,
    { now: () => 200, request: () => 1, cancel() {} },
    (pins) => {
      latest = pins;
    },
  );
  first.input([region(0, 0.5)]);
  reference.input([region(0, 0.5)]);
  driver.update(200);
  reference.presentation.advance(200);
  driver.update(216);
  reference.presentation.advance(216);
  driver.update(100);
  driver.update(224);
  const expected = reference.presentation.advance(224);
  assert.equal(latest[0]!.opacity, expected.pins[0]!.opacity);
  driver.dispose();
});

test('settings validate the entire snapshot before one publication and support reset', () => {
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

test('invalidated slot changes location only at zero presence', () => {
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

test('initial region ties use depth then region identity, independent of input order', () => {
  const { presentation, source } = setup();
  source({
    sourceId: crypto.randomUUID(),
    parts: [{ partKey: 'a', regions: [{ ...region(3), depth: 0.7 }, region(2), region(1)] }],
    coverage: [],
    modelCenter: null,
  });
  assert.equal(presentation.advance(101).pins[0]!.regionId, 1);
});

test('clipped current anchors switch at zero instead of retaining stale screen coordinates', () => {
  const { presentation, input } = setup();
  input([region(1, 1, 0.7)]);
  const pin = presentation.advance(108).pins[0]!;
  assert.equal(pin.regionId, 1);
  assert.equal(pin.anchorX, 700);
  assert.equal(pin.opacity, 0);
});

test('selection does not bypass visibility quorum', () => {
  const { presentation, input, setSelected } = setup();
  setSelected('a');
  input([region(0, 0.25)]);
  assert.equal(presentation.advance(108).pins[0]!.interactive, false);
  assert.deepEqual(presentation.advance(160), { pins: [], animating: false });
});
