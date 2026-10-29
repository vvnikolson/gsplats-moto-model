import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  PerspectiveCamera,
  Vector3,
  WebGPUCoordinateSystem,
  WebGLCoordinateSystem,
} from 'three/webgpu';
import { compileAnnotationProbes } from '../src/viewer/annotationProbes.ts';
import { compileSplatAssembly } from '../src/viewer/CompiledSplatAssembly.ts';
import { PartRegistry } from '../src/viewer/PartRegistry.ts';
import { SplatAssembly } from '../src/viewer/SplatAssembly.ts';
import { PartAnnotations } from '../src/viewer/PartAnnotations.ts';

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

function camera(position = new Vector3(0, 0, 5), target = new Vector3()): PerspectiveCamera {
  const value = new PerspectiveCamera(50, 4 / 3, 0.01, 100);
  value.position.copy(position);
  value.lookAt(target);
  value.updateMatrixWorld();
  return value;
}

test('local backups spread through the neighborhood, remain deterministic and preserve source attributes', (t) => {
  const points: number[] = [];
  for (let y = 0; y <= 100; y++) {
    for (let x = 0; x <= 100; x++) {
      points.push(x / 50 - 1, y / 50 - 1, 0);
    }
  }
  const input = geometry(points);
  t.after(() => input.dispose());
  const groups = compileAnnotationProbes(input, 100);
  assert.deepEqual(groups, compileAnnotationProbes(input, 100));
  assert.equal(groups.length, 4);
  assert.deepEqual([...input.getAttribute('position').array], [...new Float32Array(points)]);
  for (const group of groups) {
    assert.equal(group.length, 4);
    assert.equal(new Set(group).size, group.length);
    const primary = new Vector3().fromBufferAttribute(
      input.getAttribute('position'),
      group[0]! - 100,
    );
    for (const index of group.slice(1)) {
      const distance = new Vector3()
        .fromBufferAttribute(input.getAttribute('position'), index - 100)
        .distanceTo(primary);
      assert.ok(distance > 0.04, 'backup must not be the immediately adjacent dense splat');
      assert.ok(distance < 0.16, 'backup must stay in the local neighborhood');
    }
    assert.ok(Object.isFrozen(group));
  }
  assert.ok(Object.isFrozen(groups));
});

test('empty, faint, zero-size and coincident clouds have bounded probe sets', (t) => {
  const faint = geometry([0, 0, 0], 50);
  const zero = geometry([0, 0, 0]);
  zero.getAttribute('covariance').array.fill(0);
  const coincident = geometry(Array.from({ length: 300 }, () => 0));
  t.after(() => [faint, zero, coincident].forEach((value) => value.dispose()));
  assert.deepEqual(compileAnnotationProbes(faint, 0), []);
  assert.deepEqual(compileAnnotationProbes(zero, 0), []);
  assert.deepEqual(compileAnnotationProbes(coincident, 7), [[7]]);
});

for (const coordinateSystem of [WebGLCoordinateSystem, WebGPUCoordinateSystem]) {
  test(`real picking observes body occlusion and clipping in camera convention ${coordinateSystem}`, (t) => {
    const body = geometry([0, 0, 1]);
    const part = geometry([0, 0, 0]);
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
    const assembly = new SplatAssembly(compiled);
    t.after(() => {
      assembly.dispose();
      body.dispose();
      part.dispose();
    });
    const view = camera();
    view.coordinateSystem = coordinateSystem;
    view.updateProjectionMatrix();
    assert.deepEqual(assembly.observeAnnotations(view), [], 'body blocks the part');
    view.position.z = -5;
    view.lookAt(0, 0, 0);
    view.updateMatrixWorld();
    const visible = assembly.observeAnnotations(view);
    assert.deepEqual(visible, [{ partKey: 'part', u: 0.5, v: 0.5 }]);
    assert.ok(Object.isFrozen(visible) && Object.isFrozen(visible[0]));
    view.far = 1;
    view.updateProjectionMatrix();
    assert.deepEqual(assembly.observeAnnotations(view), []);
    view.far = 100;
    view.lookAt(0, 0, -10);
    view.updateProjectionMatrix();
    assert.deepEqual(assembly.observeAnnotations(view), []);
  });
}

test('root and parent transforms agree with the annotation point and nearest-hit path', (t) => {
  const source = geometry([1, 2, 0]);
  const compiled = compileSplatAssembly(
    new Map([['part', source]]),
    new PartRegistry([{ key: 'part', url: 'part', interactive: true }]),
    { rotation: [Math.PI, 0.3, 0], position: [3, 4, 0], scale: 2 },
  );
  const assembly = new SplatAssembly(compiled);
  const parent = new Group();
  parent.rotation.z = 0.2;
  parent.position.set(1, 1, 0);
  parent.add(assembly.object);
  parent.updateMatrixWorld(true);
  const point = new Vector3(1, 2, 0).applyMatrix4(assembly.object.matrixWorld);
  const view = camera(point.clone().add(new Vector3(0, 0, 5)), point);
  const pick = t.mock.method(assembly, 'pick');
  const first = assembly.observeAnnotations(view)[0]!;
  assert.equal(first.partKey, 'part');
  assert.ok(Math.abs(first.u - 0.5) < 1e-8 && Math.abs(first.v - 0.5) < 1e-8);
  assembly.observeAnnotations(view);
  assert.equal(pick.mock.callCount(), 2, 'the retained successful probe needs only one ray');
  assembly.dispose();
  assert.deepEqual(assembly.observeAnnotations(view), []);
  source.dispose();
});

test('replacement probes use the current projection of the old source point after a large camera step', (t) => {
  const points: number[] = [];
  for (let y = 0; y < 41; y++) {
    for (let x = 0; x < 41; x++) {
      points.push(x / 20 - 1, y / 20 - 1, (x - y) / 100);
    }
  }
  const input = geometry(points);
  const compiled = compileSplatAssembly(
    new Map([['part', input]]),
    new PartRegistry([{ key: 'part', url: 'part', interactive: true }]),
    { rotation: [0, 0, 0] },
  );
  t.after(() => {
    compiled.dispose();
    input.dispose();
  });
  const object = new Group();
  const probes: { sourceIndex: number; group: number }[] = [];
  compiled.forEachPartAnnotationProbe('part', (sourceIndex, group) =>
    probes.push({ sourceIndex, group }),
  );
  const calls: Vector3[] = [];
  let rejectFirst = false;
  const observer = new PartAnnotations({
    compiled,
    object,
    pick: (ray) => {
      calls.push(ray.ray.direction.clone());
      return rejectFirst && calls.length === 1 ? null : 'part';
    },
  });
  const view = camera();
  observer.observe(view);
  const active = probes[0]!;
  const activePosition = compiled.copySplatLocalPosition(active.sourceIndex, new Vector3());
  view.position.set(3, 1, 4);
  view.lookAt(0, 0, 0);
  view.updateMatrixWorld();
  const reference = activePosition.clone().project(view);
  const alternatives = probes
    .filter((probe) => probe.sourceIndex !== active.sourceIndex && probe.group === active.group)
    .map((probe) => ({
      ...probe,
      point: compiled.copySplatLocalPosition(probe.sourceIndex, new Vector3()).project(view),
    }));
  alternatives.sort(
    (a, b) =>
      (a.point.x - reference.x) ** 2 +
        (a.point.y - reference.y) ** 2 -
        (b.point.x - reference.x) ** 2 -
        (b.point.y - reference.y) ** 2 || a.sourceIndex - b.sourceIndex,
  );
  assert.ok(alternatives.length > 0);
  calls.length = 0;
  rejectFirst = true;
  const observed = observer.observe(view)[0]!;
  assert.equal(calls.length, 2);
  assert.ok(Math.abs(observed.u - (alternatives[0]!.point.x + 1) / 2) < 1e-10);
  assert.ok(Math.abs(observed.v - (1 - alternatives[0]!.point.y) / 2) < 1e-10);
});

test('a former probe behind the camera falls back to finite candidates in the new view', (t) => {
  const input = geometry([-2, -1.5, -1, -0.5, 0.5, 1, 1.5, 2].flatMap((z) => [0, 0, z]));
  const compiled = compileSplatAssembly(
    new Map([['part', input]]),
    new PartRegistry([{ key: 'part', url: 'part', interactive: true }]),
    { rotation: [0, 0, 0] },
  );
  t.after(() => {
    compiled.dispose();
    input.dispose();
  });
  let rays = 0;
  const observer = new PartAnnotations({
    compiled,
    object: new Group(),
    pick: () => {
      rays++;
      return 'part';
    },
  });
  const view = camera();
  assert.equal(observer.observe(view).length, 1);
  view.position.set(0, 0, 0);
  view.lookAt(0, 0, 1);
  view.updateMatrixWorld();
  const result = observer.observe(view);
  assert.equal(rays, 2, 'behind-camera probes are not raycast');
  assert.deepEqual(result, [{ partKey: 'part', u: 0.5, v: 0.5 }]);
});

test('a query failure cannot commit only some parts of the new anchor history', (t) => {
  const points: number[] = [];
  for (let y = 0; y < 41; y++) {
    for (let x = 0; x < 41; x++) {
      points.push(-1 + x / 100, y / 100 - 0.2, 0);
    }
  }
  const a = geometry(points);
  const b = geometry([1, 0, 0]);
  const compiled = compileSplatAssembly(
    new Map([
      ['a', a],
      ['b', b],
    ]),
    new PartRegistry([
      { key: 'a', url: 'a', interactive: true },
      { key: 'b', url: 'b', interactive: true },
    ]),
    { rotation: [0, 0, 0] },
  );
  t.after(() => {
    compiled.dispose();
    a.dispose();
    b.dispose();
  });
  let fail = false;
  let queries = 0;
  const observer = new PartAnnotations({
    compiled,
    object: new Group(),
    pick: (ray) => {
      queries++;
      if (ray.ray.direction.x > 0) {
        if (fail) {
          throw new Error('query failed');
        }
        return 'b';
      }
      return fail && queries === 1 ? null : 'a';
    },
  });
  const view = camera();
  const original = observer.observe(view);
  fail = true;
  queries = 0;
  assert.throws(() => observer.observe(view), /query failed/);
  fail = false;
  assert.deepEqual(observer.observe(view), original);
});
