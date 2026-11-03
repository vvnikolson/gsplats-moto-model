import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Group,
  PerspectiveCamera,
  Sphere,
  Vector2,
  Vector3,
  WebGPUCoordinateSystem,
  WebGLCoordinateSystem,
} from 'three/webgpu';
import { compileAnnotationProbes } from '../src/engine/splats/annotationProbes.ts';
import { compileSplatAssembly } from '../src/engine/splats/CompiledSplatAssembly.ts';
import { PartRegistry } from '../src/engine/splats/PartRegistry.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import {
  AnnotationSensor,
  type AnnotationSensorOptions,
} from '../src/engine/passes/sensors/AnnotationSensor.ts';
import { type AnnotationSnapshot, EMPTY_ANNOTATION_SNAPSHOT } from '../src/engine/contracts.ts';

function regions(snapshot: AnnotationSnapshot<string>) {
  return snapshot.parts.flatMap((part) =>
    part.regions.map((region) => ({ ...region, partKey: part.partKey })),
  );
}

function geometry(points: readonly number[], opacity = 255): BufferGeometry {
  const count = points.length / 3;
  const covariance = new Float32Array(count * 6);
  const colors = new Uint8ClampedArray(count * 4);
  for (let index = 0; index < count; index++) {
    covariance.set([0.01, 0, 0, 0.01, 0, 0.01], index * 6);
    colors.set([128, 128, 128, opacity], index * 4);
  }
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(points), 3))
    .setAttribute('covariance', new BufferAttribute(covariance, 6))
    .setAttribute('color', new BufferAttribute(colors, 4, true));
}

function camera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(50, 4 / 3, 0.01, 100);
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

function observer(
  t: TestContext,
  sources: ReadonlyMap<string, BufferGeometry>,
  overrides: Partial<AnnotationSensorOptions<string>> = {},
) {
  const compiled = compileSplatAssembly(
    sources,
    new PartRegistry([...sources.keys()].map((key) => ({ key, url: key, interactive: true }))),
    { rotation: [0, 0, 0] },
  );
  const view = camera();
  const object = new Group();
  const errors: unknown[] = [];
  const options = {
    compiled,
    camera: view,
    object,
    pick: () => null,
    now: () => 0,
    onError: (error: unknown) => errors.push(error),
    ...overrides,
  };
  const annotations = new AnnotationSensor(options);
  t.after(() => {
    compiled.dispose();
    for (const source of sources.values()) {
      source.dispose();
    }
  });
  return { annotations, compiled, view: options.camera, object: options.object, errors };
}

test('compilation trims anchor outliers but samples the full cloud without modifying attributes', (t) => {
  const points = Array.from({ length: 100 }, (_, i) => [
    (i % 10) / 10,
    Math.floor(i / 10) / 10,
    0,
  ]).flat();
  points.push(100, 0, 0);
  const input = geometry(points);
  t.after(() => input.dispose());
  const result = compileAnnotationProbes(input, 10)!;
  assert.deepEqual(result, compileAnnotationProbes(input, 10));
  const probes = result.flatMap((region) => region.probes);
  assert.equal(result.length, 4);
  assert.equal(probes.length, 16);
  assert.equal(new Set(probes).size, 16);
  assert.ok(result.every((region) => region.anchor < 110 && region.probes.includes(region.anchor)));
  assert.ok(
    Object.isFrozen(result) &&
      result.every((region) => Object.isFrozen(region) && Object.isFrozen(region.probes)),
  );
  assert.deepEqual([...input.getAttribute('position').array], [...new Float32Array(points)]);
  // Independent representatives must reach the cloud's outer cells, not just the anchor's neighborhood.
  const positions = probes.map((index) =>
    new Vector3().fromBufferAttribute(input.getAttribute('position'), index - 10),
  );
  assert.ok(positions.some((point) => point.x > 0.7));
  assert.ok(positions.some((point) => point.x < 0.2));
});

test('empty, faint, zero-size and coincident clouds have bounded annotation geometry', (t) => {
  const empty = geometry([]),
    faint = geometry([0, 0, 0], 50),
    zero = geometry([0, 0, 0]),
    coincident = geometry(Array(300).fill(0));
  zero.getAttribute('covariance').array.fill(0);
  t.after(() => [empty, faint, zero, coincident].forEach((value) => value.dispose()));
  for (const source of [empty, faint, zero]) {
    assert.equal(compileAnnotationProbes(source, 0), null);
  }
  assert.deepEqual(compileAnnotationProbes(coincident, 7), [{ anchor: 7, probes: [7] }]);
});

for (const [name, points] of [
  [
    'ring',
    Array.from({ length: 128 }, (_, i) => [
      Math.cos((i * Math.PI) / 64),
      Math.sin((i * Math.PI) / 64),
      0,
    ]).flat(),
  ],
  ['paired', Array.from({ length: 128 }, (_, i) => [i % 2 ? -1 : 1, i / 64 - 1, 0]).flat()],
  [
    'U-shaped',
    Array.from({ length: 128 }, (_, i) => [
      Math.cos((i * Math.PI) / 127),
      Math.sin((i * Math.PI) / 127),
      0,
    ]).flat(),
  ],
  ['long', Array.from({ length: 128 }, (_, i) => [i / 10, 0, 0]).flat()],
] as const) {
  test(`${name} anchors are real, deterministic source splats`, (t) => {
    const source = geometry(points);
    t.after(() => source.dispose());
    const result = compileAnnotationProbes(source, 0)!;
    assert.ok(
      result.every(
        (region) =>
          Number.isInteger(region.anchor) &&
          region.anchor >= 0 &&
          region.anchor < points.length / 3,
      ),
    );
    assert.deepEqual(result, compileAnnotationProbes(source, 0));
  });
}

test('sensor publishes all regional scores and projects anchors between sampling ticks', (t) => {
  const source = geometry(Array.from({ length: 64 }, (_, i) => [i / 32 - 1, 0, 0]).flat());
  let calls = 0;
  let mode = 0;
  const { annotations, compiled, view } = observer(t, new Map([['part', source]]), {
    pick: () => {
      calls++;
      return mode === 0 ? (calls <= 8 ? 'part' : null) : null;
    },
  });
  const first = regions(annotations.project(0).snapshot)[0]!;
  assert.equal(calls, 16);
  assert.equal(regions(annotations.project(0).snapshot).length, 4);
  const anchor = compiled.copyPartAnnotationAnchor('part', 0, new Vector3())!.project(view);
  compiled.forEachPartAnnotationProbe('part', 0, (...args) => {
    assert.equal(args.length, 1, 'owned arrays must not escape through callback arguments');
  });
  assert.equal(first.u, (anchor.x + 1) / 2);
  mode = 1;
  calls = 0;
  view.position.x += 0.2;
  view.lookAt(0, 0, 0);
  view.updateMatrixWorld();
  const between = annotations.project(10);
  assert.equal(calls, 0);
  assert.equal(regions(between.snapshot).length, 4);
  assert.notEqual(regions(between.snapshot)[0]!.u, first.u);
  assert.equal(between.nextUpdateAt, 50);
  const final = annotations.project(50);
  assert.equal(calls, 16);
  assert.ok(regions(final.snapshot).every((region) => region.visibility === 0));
  assert.equal(final.nextUpdateAt, null);

  assert.ok(Object.isFrozen(final.snapshot.parts) && Object.isFrozen(final.snapshot));
});

test('round-robin caps two complete parts, catches up after stopping and then sleeps', (t) => {
  const keys = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const rays: string[] = [];
  const sources = new Map(keys.map((key, index) => [key, geometry([index / 10, 0, 0])]));
  const { annotations, view } = observer(t, sources, {
    pick: () => {
      rays.push('ray');
      return null;
    },
  });
  for (const time of [0, 8, 16, 24]) {
    const before = rays.length;
    const result = annotations.project(time);
    assert.ok(rays.length - before <= 2);
    assert.equal(result.nextUpdateAt, time === 24 ? null : time);
  }
  assert.equal(rays.length, 7);
  annotations.project(30);
  assert.equal(rays.length, 7);
  view.position.x += 0.1;
  view.updateMatrixWorld();
  assert.equal(annotations.project(32).nextUpdateAt, 50);
  for (const time of [50, 58, 66, 74]) {
    annotations.project(time);
  }
  assert.equal(rays.length, 14);
  assert.equal(annotations.project(100).nextUpdateAt, null);
  assert.equal(rays.length, 14);
  annotations.reset();
  annotations.project(101);
  assert.equal(rays.length, 16, 'restoration starts a new epoch immediately');
});

test('a slow part completes atomically and stops the tick before the next part', (t) => {
  let elapsed = 0;
  let rays = 0;
  const { annotations } = observer(
    t,
    new Map(
      ['a', 'b', 'c'].map((key) => [
        key,
        geometry(Array.from({ length: 32 }, (_, i) => [i / 32, 0, 0]).flat()),
      ]),
    ),
    {
      now: () => elapsed,
      pick: () => {
        elapsed += 0.2;
        rays++;
        return 'a';
      },
    },
  );
  const result = annotations.project(0);
  assert.equal(rays, 16);
  assert.deepEqual(
    result.snapshot.parts.map((part) => part.partKey),
    ['a', 'b', 'c'],
  );
  assert.ok(result.snapshot.parts[0].regions.every((region) => region.visibility === 1));
  assert.ok(result.snapshot.parts[1].regions.every((region) => region.visibility === 0));
  assert.equal(result.nextUpdateAt, 0);
});

test('a failed query preserves the whole previous measurement and respects retry cooldown', (t) => {
  let fail = false,
    calls = 0;
  const { annotations, compiled, view, errors } = observer(
    t,
    new Map([['part', geometry(Array.from({ length: 32 }, (_, i) => [i / 32, 0, 0]).flat())]]),
    {
      pick: () => {
        calls++;
        if (fail && calls === 8) {
          throw new Error('query failed');
        }
        return fail ? null : 'part';
      },
    },
  );
  const first = regions(annotations.project(0).snapshot)[0]!;
  fail = true;
  calls = 0;
  view.position.x += 0.1;
  view.updateMatrixWorld();
  const failed = annotations.project(50);
  assert.equal(regions(failed.snapshot).length, 4);
  const expected = compiled.copyPartAnnotationAnchor('part', 0, new Vector3())!.project(view);
  assert.equal(regions(failed.snapshot)[0]!.u, (expected.x + 1) / 2);
  assert.equal(regions(failed.snapshot)[0]!.partKey, first.partKey);
  assert.equal(failed.nextUpdateAt, 100);
  assert.equal(errors.length, 1);
  annotations.project(75);
  assert.equal(calls, 8);
  fail = false;
  assert.equal(annotations.project(100).nextUpdateAt, null);
});

for (const coordinateSystem of [WebGLCoordinateSystem, WebGPUCoordinateSystem]) {
  test(`body occlusion removes annotations and reopening restores them (${coordinateSystem})`, (t) => {
    const body = geometry([0, 0, 1]),
      part = geometry([0, 0, 0]);
    const compiled = compileSplatAssembly(
      new Map([
        ['body', body],
        ['part', part],
      ]),
      new PartRegistry([
        { key: 'body', url: 'body', interactive: false },
        { key: 'part', url: 'part', interactive: true },
      ]),
      { rotation: [0, 0, 0] },
    );
    const view = camera();
    view.coordinateSystem = coordinateSystem;
    view.updateProjectionMatrix();
    const assembly = new SplatAssembly(compiled, view, console.error, () => performance.now());
    t.after(() => {
      assembly.dispose();
      body.dispose();
      part.dispose();
    });
    assert.ok(
      regions(assembly.observeAnnotations(0).snapshot).every((region) => region.visibility === 0),
    );
    view.position.z = -5;
    view.lookAt(0, 0, 0);
    view.updateMatrixWorld();
    assert.equal(regions(assembly.observeAnnotations(50).snapshot)[0]!.partKey, 'part');
    view.far = 1;
    view.updateProjectionMatrix();
    assert.deepEqual(regions(assembly.observeAnnotations(100).snapshot), []);
    assembly.dispose();
    assert.deepEqual(assembly.observeAnnotations(150), {
      snapshot: EMPTY_ANNOTATION_SNAPSHOT,
      nextUpdateAt: null,
    });
  });

  for (const [name, bodyDepth, partDepth, expected] of [
    ['body entry before near', 1.1, 2, null],
    ['body before near', 0.5, 2, 'part'],
    ['body overlaps near', 0.9, 2, 'part'],
    ['part entry before near', null, 1.1, 'part'],
    ['part center before near', null, 0.9, null],
    ['part center beyond far', null, 3.1, null],
    ['part exit beyond far', null, 2.9, 'part'],
  ] as const) {
    test(`${name}, convention ${coordinateSystem}`, (t) => {
      const point = (depth: number) => [0.4 * depth, 0, -depth];
      const part = geometry(point(partDepth)),
        body = geometry(bodyDepth === null ? [10, 0, -2] : point(bodyDepth));
      const compiled = compileSplatAssembly(
        new Map([
          ['body', body],
          ['part', part],
        ]),
        new PartRegistry([
          { key: 'body', url: 'body', interactive: false },
          { key: 'part', url: 'part', interactive: true },
        ]),
        { rotation: [0, 0, 0] },
      );
      const view = new PerspectiveCamera(50, 4 / 3, 1, 3);
      view.coordinateSystem = coordinateSystem;
      view.updateProjectionMatrix();
      view.updateMatrixWorld();
      const assembly = new SplatAssembly(compiled, view, console.error, () => performance.now());
      t.after(() => {
        assembly.dispose();
        body.dispose();
        part.dispose();
      });
      const projected = new Vector3(...point(partDepth)).project(view);
      assert.equal(assembly.pick(new Vector2(projected.x, projected.y)), expected);
      const observed = regions(assembly.observeAnnotations(0).snapshot);
      if (partDepth < 1 || partDepth > 3) {
        assert.deepEqual(observed, []);
      } else {
        assert.deepEqual(
          observed.filter((region) => region.visibility >= 0.5).map((part) => part.partKey),
          expected === null ? [] : ['part'],
        );
      }
    });
  }
}

test('world transforms, depth and off-screen coordinates follow the rendered geometry', (t) => {
  const { annotations, compiled, object, view } = observer(
    t,
    new Map([['part', geometry([1, 2, 0])]]),
    { pick: () => 'part' },
  );
  const parent = new Group();
  parent.position.set(2, 1, -3);
  parent.rotation.y = 0.3;
  parent.scale.set(2, 1, 3);
  parent.add(object);
  object.rotation.z = 0.2;
  object.position.set(1, 0, 0);
  parent.updateMatrixWorld(true);
  const point = compiled
    .copyPartAnnotationAnchor('part', 0, new Vector3())!
    .applyMatrix4(object.matrixWorld);
  view.position.copy(point).add(new Vector3(0, 0, 5));
  view.lookAt(point);
  view.updateMatrixWorld();
  const pin = regions(annotations.project(0).snapshot)[0]!;
  assert.ok(Math.abs(pin.u - 0.5) < 1e-8 && Math.abs(pin.v - 0.5) < 1e-8);
  const bounds = compiled.getLocalBounds(new Sphere()).applyMatrix4(object.matrixWorld);
  const anchorDepth = -point.clone().applyMatrix4(view.matrixWorldInverse).z;
  const centerDepth = -bounds.center.applyMatrix4(view.matrixWorldInverse).z;
  assert.ok(
    Math.abs(pin.depth - (anchorDepth - centerDepth + bounds.radius) / (2 * bounds.radius)) < 1e-8,
  );
  parent.position.x += 5;
  parent.updateMatrixWorld(true);
  assert.deepEqual(
    regions(annotations.project(10).snapshot),
    [],
    'off-screen anchors disappear rather than clamp to an edge',
  );
});

test('the renderer minimum center depth applies even when near is smaller', (t) => {
  const view = new PerspectiveCamera(50, 1, 0.001, 1);
  view.updateMatrixWorld();
  const { annotations } = observer(t, new Map([['part', geometry([0, 0, -0.005])]]), {
    camera: view,
    pick: () => 'part',
  });
  assert.deepEqual(regions(annotations.project(0).snapshot), []);
  view.position.z = 0.02;
  view.updateMatrixWorld();
  assert.equal(regions(annotations.project(50).snapshot)[0]!.partKey, 'part');
});

test('center clipping stays in camera space under a nonuniform parent transform', (t) => {
  const body = geometry([0, 0, -1.1]),
    part = geometry([0, 0, -2]);
  const compiled = compileSplatAssembly(
    new Map([
      ['body', body],
      ['part', part],
    ]),
    new PartRegistry([
      { key: 'body', url: 'body', interactive: false },
      { key: 'part', url: 'part', interactive: true },
    ]),
    { rotation: [0.2, 0.6, 0.1], position: [3, 4, 5], scale: 2 },
  );
  const view = new PerspectiveCamera(50, 1, 1, 100);
  const assembly = new SplatAssembly(compiled, view, console.error, () => performance.now());
  t.after(() => {
    assembly.dispose();
    body.dispose();
    part.dispose();
  });
  const parent = new Group();
  parent.position.set(-4, 2, 1);
  parent.rotation.z = 0.3;
  parent.scale.set(2, 1, 3);
  parent.add(assembly.object);
  parent.updateMatrixWorld(true);
  const origin = new Vector3().applyMatrix4(assembly.object.matrixWorld);
  const target = new Vector3(0, 0, -1).applyMatrix4(assembly.object.matrixWorld);
  view.position.copy(origin);
  view.lookAt(target);
  view.near = origin.distanceTo(target);
  view.updateProjectionMatrix();
  view.updateMatrixWorld();
  assert.equal(assembly.pick(new Vector2()), null);
  assert.ok(
    regions(assembly.observeAnnotations(0).snapshot).every((region) => region.visibility === 0),
  );
  view.near *= 1.2;
  view.updateProjectionMatrix();
  assert.equal(assembly.pick(new Vector2()), 'part');
  assert.equal(regions(assembly.observeAnnotations(50).snapshot)[0]!.partKey, 'part');
});

test('lateral distance and camera dolly do not distort normalized depth', (t) => {
  const { annotations, view } = observer(
    t,
    new Map([
      ['a', geometry([-1, 0, 0])],
      ['b', geometry([2, 0, 0])],
    ]),
    { pick: (ndc) => (ndc.x < 0 ? 'a' : 'b') },
  );
  const first = regions(annotations.project(0).snapshot);
  assert.equal(first[0]!.depth, 0.5);
  assert.equal(first[1]!.depth, 0.5);
  view.position.z = 10;
  view.updateMatrixWorld();
  const second = regions(annotations.project(10).snapshot);
  assert.equal(second[0]!.depth, 0.5);
  assert.equal(second[1]!.depth, 0.5);
  assert.ok(second.every((region, index) => region.cameraDistance > first[index]!.cameraDistance));
});

test('three open neighbours keep a region visible while its fixed anchor is blocked', (t) => {
  const open = new Set<string>();
  const { annotations, compiled, view } = observer(
    t,
    new Map([['part', geometry(Array.from({ length: 64 }, (_, i) => [i / 32 - 1, 0, 0]).flat())]]),
    { pick: (ndc) => (open.has(ndc.x.toFixed(10)) ? 'part' : null) },
  );
  const anchor = compiled.copyPartAnnotationAnchor('part', 0, new Vector3())!.project(view);
  compiled.forEachPartAnnotationProbe('part', 0, (index) => {
    const projected = compiled.copySplatLocalPosition(index, new Vector3()).project(view);
    if (Math.abs(projected.x - anchor.x) > 1e-10) {
      open.add(projected.x.toFixed(10));
    }
  });
  assert.equal(open.size, 3);
  const observed = regions(annotations.project(0).snapshot);
  assert.equal(observed.length, 4);
  assert.equal(observed[0]!.visibility, 0.75);
  assert.equal(observed[0]!.u, (anchor.x + 1) / 2);
});

test('raw scores change without UI selection, and every projected region stays available', (t) => {
  let scores = [0.75, 0.5, 0, 0],
    calls = 0;
  const { annotations, view } = observer(
    t,
    new Map([['part', geometry(Array.from({ length: 64 }, (_, i) => [i / 32 - 1, 0, 0]).flat())]]),
    {
      pick: () => {
        const index = calls++;
        return index % 4 < scores[Math.floor(index / 4)]! * 4 ? 'part' : null;
      },
    },
  );
  const first = annotations.project(0).snapshot;
  assert.deepEqual(
    first.parts[0]!.regions.map((region) => region.visibility),
    scores,
  );
  assert.equal(annotations.project(10).snapshot, first);
  scores = [0.5, 0.75, 0.25, 1];
  calls = 0;
  view.position.z += 0.01;
  view.updateMatrixWorld();
  const next = annotations.project(50).snapshot;
  assert.equal(next.sourceId, first.sourceId);
  assert.deepEqual(
    next.parts[0]!.regions.map((region) => region.visibility),
    scores,
  );
  assert.equal(calls, 16);
  assert.ok(Object.isFrozen(next.parts[0]!.regions));
});

test('closed parts keep fresh projections and coverage for presentation fading', (t) => {
  const { annotations, view } = observer(t, new Map([['part', geometry([0, 0, 0])]]));
  const first = annotations.project(0).snapshot;
  view.position.x += 0.1;
  view.updateMatrixWorld();
  const next = annotations.project(10).snapshot;
  assert.equal(next.parts[0]!.regions[0]!.visibility, 0);
  assert.notEqual(next.parts[0]!.regions[0]!.u, first.parts[0]!.regions[0]!.u);
  assert.ok(next.coverage.length > 0);
  assert.equal(annotations.project(20).snapshot, next);
});

test('coverage includes faint splats and body, copies its boxes, and is capped at sixteen', (t) => {
  const body = geometry([-10, 0, 0]);
  const faint = geometry(Array.from({ length: 64 }, (_, i) => [i / 8, i % 3, 0]).flat(), 1);
  const compiled = compileSplatAssembly(
    new Map([
      ['body', body],
      ['faint', faint],
    ]),
    new PartRegistry([
      { key: 'body', url: 'body', interactive: false },
      { key: 'faint', url: 'faint', interactive: true },
    ]),
    { rotation: [0, 0, 0] },
  );
  t.after(() => {
    compiled.dispose();
    body.dispose();
    faint.dispose();
  });
  assert.equal(compiled.getPartAnnotationRegionCount('body'), 0);
  assert.equal(compiled.getPartAnnotationRegionCount('faint'), 0);
  assert.ok(compiled.annotationCoverageCount > 1 && compiled.annotationCoverageCount <= 16);
  const boxes = Array.from({ length: compiled.annotationCoverageCount }, (_, i) =>
    compiled.copyAnnotationCoverageBox(i, new Box3())!,
  );
  assert.ok(boxes.some((box) => box.containsPoint(new Vector3(-10.19, 0, 0))));
  assert.ok(boxes.some((box) => box.containsPoint(new Vector3(63 / 8 + 0.19, 0, 0))));
  const original = boxes[0]!.clone();
  boxes[0]!.makeEmpty();
  assert.deepEqual(compiled.copyAnnotationCoverageBox(0, new Box3()), original);
});

for (const convention of [WebGLCoordinateSystem, WebGPUCoordinateSystem]) {
  test(`envelope includes box edges crossing both clipping planes (${convention})`, (t) => {
    const source = geometry([0, 0, -0.2]);
    source.getAttribute('covariance').array.set([0.25, 0, 0, 0.25, 0, 0.25]);
    const view = new PerspectiveCamera(50, 1, 0.1, 0.5);
    view.coordinateSystem = convention;
    view.updateProjectionMatrix();
    view.updateMatrixWorld();
    const { annotations, object } = observer(t, new Map([['part', source]]), { camera: view });
    object.updateMatrixWorld();
    assert.deepEqual(
      annotations
        .project(0)
        .snapshot.coverage.map((polygon) => [...polygon].sort((a, b) => a.x - b.x || a.y - b.y)),
      [
        [
          { x: 0, y: 0 },
          { x: 0, y: 1 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
        ],
      ],
    );
    object.position.z = 10;
    object.updateMatrixWorld();
    assert.deepEqual(annotations.project(0).snapshot.coverage, []);
    object.position.z = -10;
    object.updateMatrixWorld();
    assert.deepEqual(annotations.project(0).snapshot.coverage, []);
  });
}
