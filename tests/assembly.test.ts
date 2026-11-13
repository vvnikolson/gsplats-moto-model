import type { MotoPartKey } from '../src/assemblies/moto.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  PerspectiveCamera,
  Vector2,
  RedFormat,
  Sphere,
  Texture,
  UnsignedByteType,
  Vector3,
} from 'three/webgpu';
import { AssemblyLoader, SPZGeometrySource } from '../src/engine/splats/AssemblyLoader.ts';
import { compileSplatAssembly } from '../src/engine/splats/CompiledSplatAssembly.ts';
import { PartRegistry } from '../src/engine/splats/PartRegistry.ts';
import { SplatAssembly } from '../src/engine/splats/SplatAssembly.ts';
import { SplatPickIndex } from '../src/engine/splats/SplatPickIndex.ts';
import type { AssemblyManifest } from '../src/engine/contracts.ts';

const manifest: AssemblyManifest<MotoPartKey> = {
  parts: [
    { key: 'body', url: 'body.spz', interactive: false },
    { key: 'case', url: 'case.spz', interactive: true },
    { key: 'exhaust_pipe', url: 'exhaust.spz', interactive: true },
  ],
  rootTransform: { rotation: [0, 0, 0] },
};

function geometry(x: number, z = 0, count = 1): BufferGeometry {
  const repeat = (values: number[]) => Array.from({ length: count }, () => values).flat();
  const value = new BufferGeometry();
  value.setAttribute('position', new BufferAttribute(new Float32Array(repeat([x, 0, z])), 3));
  value.setAttribute(
    'covariance',
    new BufferAttribute(new Float32Array(repeat([0.01, 0, 0, 0.01, 0, 0.01])), 6),
  );
  value.setAttribute(
    'color',
    new BufferAttribute(new Uint8ClampedArray(repeat([128, 128, 128, 255])), 4, true),
  );
  return value;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

void test('merge order preserves source IDs despite reversed download completion', async () => {
  const downloads = manifest.parts.map(() => deferred<BufferGeometry>());
  const inputs = [geometry(0), geometry(1), geometry(2)];
  const disposed = [0, 0, 0];
  inputs.forEach((value, index) => value.addEventListener('dispose', () => disposed[index]!++));
  let next = 0;
  const loader = new AssemblyLoader({ load: () => downloads[next++]!.promise });
  const loading = loader.load(manifest, new AbortController().signal);
  downloads[2]!.resolve(inputs[2]!);
  downloads[1]!.resolve(inputs[1]!);
  downloads[0]!.resolve(inputs[0]!);
  const compiled = await loading;
  assert.deepEqual(
    [...compiled.mergedGeometry.getAttribute('position').array],
    [0, 0, 0, 1, 0, 0, 2, 0, 0],
  );
  assert.equal(compiled.mergedGeometry.hasAttribute('partId'), false);
  assert.ok(inputs.every((input) => !input.hasAttribute('partId')));
  assert.deepEqual([...compiled.partIdLookup.image.data!], [0, 1, 2, 0]);
  assert.deepEqual(
    [compiled.partKeyAt(0), compiled.partKeyAt(1), compiled.partKeyAt(2)],
    [null, 'case', 'exhaust_pipe'],
  );
  assert.equal(compiled.partKeyAt(-1), null);
  assert.equal(compiled.partKeyAt(3), null);
  assert.equal(compiled.partKeyAt(0.5), null);
  assert.equal(compiled.parts.numericIdFor('body'), 0);
  assert.equal(compiled.parts.numericIdFor('right_mirror'), 0);
  assert.deepEqual(disposed, [1, 1, 1]);
  let textureDisposals = 0;
  let mergedDisposals = 0;
  compiled.partIdLookup.addEventListener('dispose', () => textureDisposals++);
  compiled.mergedGeometry.addEventListener('dispose', () => mergedDisposals++);
  compiled.dispose();
  compiled.dispose();
  assert.equal(textureDisposals, 1);
  assert.equal(mergedDisposals, 1);
});

void test('compilation aligns unequal part ranges across texture rows in registry order', (t) => {
  const inputs = new Map<MotoPartKey, BufferGeometry>([
    ['exhaust_pipe', geometry(20, 0, 3)],
    ['case', geometry(10, 0, 5)],
    ['body', geometry(0, 0, 2)],
  ]);
  t.after(() => inputs.forEach((input) => input.dispose()));
  const compiled = compileSplatAssembly(
    inputs,
    new PartRegistry(manifest.parts),
    manifest.rootTransform,
  );
  t.after(() => compiled.dispose());
  assert.equal(compiled.splatCount, 10);
  assert.equal(compiled.partIdLookup.image.width, 4);
  assert.equal(compiled.partIdLookup.image.height, 3);
  assert.deepEqual([...compiled.partIdLookup.image.data!], [0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 0, 0]);
  assert.deepEqual(
    Array.from({ length: 12 }, (_, index) => compiled.partKeyAt(index)),
    [
      null,
      null,
      'case',
      'case',
      'case',
      'case',
      'case',
      'exhaust_pipe',
      'exhaust_pipe',
      'exhaust_pipe',
      null,
      null,
    ],
  );
  const positions = compiled.mergedGeometry.getAttribute('position');
  assert.deepEqual(
    Array.from({ length: 10 }, (_, index) => positions.getX(index)),
    [0, 0, 10, 10, 10, 10, 10, 20, 20, 20],
  );
  assert.ok(
    [...inputs.values(), compiled.mergedGeometry].every((input) => !input.hasAttribute('partId')),
  );
  assert.equal(inputs.get('case')!.getAttribute('position').count, 5);
  assert.deepEqual(
    compiled.getPartLocalBounds('case', new Sphere())!.center,
    new Vector3(10, 0, 0),
  );
  assert.deepEqual(
    compiled.getPartLocalBounds('exhaust_pipe', new Sphere())!.center,
    new Vector3(20, 0, 0),
  );
});

for (const invalid of ['missing', 'extra'] as const) {
  void test(`compilation rejects ${invalid} source keys without taking ownership`, () => {
    const input = geometry(0);
    let disposals = 0;
    input.addEventListener('dispose', () => disposals++);
    const inputs = new Map<MotoPartKey, BufferGeometry>([
      ['body', input],
      ['case', input],
      ['exhaust_pipe', input],
    ]);
    if (invalid === 'missing') {
      inputs.delete('case');
    } else {
      inputs.set('right_mirror', input);
    }
    assert.throws(
      () => compileSplatAssembly(inputs, new PartRegistry(manifest.parts), manifest.rootTransform),
      /Missing source geometry|keys must match/,
    );
    assert.equal(disposals, 0);
    assert.equal(input.hasAttribute('partId'), false);
    input.dispose();
  });
}

void test('mismatched per-part covariance counts cannot hide behind a matching merged total', async () => {
  const inputs = [geometry(0), geometry(1)];
  inputs[0]!.setAttribute('covariance', new BufferAttribute(new Float32Array(12), 6));
  inputs[1]!.setAttribute('covariance', new BufferAttribute(new Float32Array(0), 6));
  const disposals = [0, 0];
  inputs.forEach((input, index) => input.addEventListener('dispose', () => disposals[index]!++));
  let next = 0;
  await assert.rejects(
    new AssemblyLoader({ load: async () => inputs[next++]! }).load(
      { parts: [manifest.parts[0], manifest.parts[1]!], rootTransform: manifest.rootTransform },
      new AbortController().signal,
    ),
    /matching position, covariance, and color/,
  );
  assert.deepEqual(disposals, [1, 1]);
});

void test('factory failure releases the merged geometry, texture, and pick index exactly once', async (t) => {
  const input = geometry(0);
  const failure = new Error('texture setup failed');
  const geometryDisposals = t.mock.method(BufferGeometry.prototype, 'dispose');
  const textureDisposals = t.mock.method(DataTexture.prototype, 'dispose');
  const indexDisposals = t.mock.method(SplatPickIndex.prototype, 'dispose');
  t.mock.setter(Texture.prototype, 'needsUpdate', () => {
    throw failure;
  });
  await assert.rejects(
    new AssemblyLoader({ load: async () => input }).load(
      { parts: [manifest.parts[0]], rootTransform: manifest.rootTransform },
      new AbortController().signal,
    ),
    (error) => error === failure,
  );
  const disposedGeometries = geometryDisposals.mock.calls.map((call) => call.this);
  assert.equal(disposedGeometries.length, 2);
  assert.equal(new Set(disposedGeometries).size, 2);
  assert.ok(disposedGeometries.includes(input));
  assert.equal(textureDisposals.mock.callCount(), 1);
  assert.equal(indexDisposals.mock.callCount(), 1);
});

void test('failure waits for late geometries and disposes every successful sibling', async () => {
  const late = deferred<BufferGeometry>();
  const first = geometry(0);
  const last = geometry(2);
  let disposalCount = 0;
  first.addEventListener('dispose', () => disposalCount++);
  last.addEventListener('dispose', () => disposalCount++);
  const loader = new AssemblyLoader({
    async load(url) {
      if (url === 'body.spz') {
        return first;
      }
      if (url === 'case.spz') {
        throw new Error('broken SPZ');
      }
      return late.promise;
    },
  });
  const loading = loader.load(manifest, new AbortController().signal);
  const rejected = assert.rejects(loading, /broken SPZ/);
  late.resolve(last);
  await rejected;
  assert.equal(disposalCount, 2);
});

void test('cancellation also disposes a decoder result that arrives after abort', async () => {
  const pending = deferred<BufferGeometry>();
  const input = geometry(0);
  let disposed = 0;
  input.addEventListener('dispose', () => disposed++);
  const controller = new AbortController();
  const loading = new AssemblyLoader({ load: () => pending.promise }).load(
    {
      parts: [manifest.parts[0]],
      rootTransform: manifest.rootTransform,
    },
    controller.signal,
  );
  const rejected = assert.rejects(loading, { name: 'AbortError' });
  controller.abort();
  pending.resolve(input);
  await rejected;
  assert.equal(disposed, 1);
});

void test('manifest and root transform are snapshotted before awaiting I/O', async () => {
  const pending = deferred<BufferGeometry>();
  const mutable: {
    parts: [{ key: MotoPartKey; url: string; interactive: boolean }];
    rootTransform: {
      rotation: [number, number, number];
      position: [number, number, number];
      scale: number;
    };
  } = {
    parts: [{ key: 'case', url: 'original.spz', interactive: true }],
    rootTransform: { rotation: [0, 0, 0], position: [1, 2, 3], scale: 2 },
  };
  const loading = new AssemblyLoader({ load: () => pending.promise }).load(
    mutable,
    new AbortController().signal,
  );
  mutable.parts[0]!.key = 'body';
  mutable.rootTransform.position[0] = 100;
  mutable.rootTransform.scale = 10;
  pending.resolve(geometry(0));
  const compiled = await loading;
  assert.equal(compiled.partKeyAt(0), 'case');
  assert.deepEqual(compiled.rootTransform, { rotation: [0, 0, 0], position: [1, 2, 3], scale: 2 });
  assert.ok(Object.isFrozen(compiled.rootTransform));
  assert.ok(Object.isFrozen(compiled.rootTransform.position));
  compiled.dispose();
});

void test('invalid manifests fail before any network request', async () => {
  let loads = 0;
  const loader = new AssemblyLoader({
    async load() {
      loads++;
      return geometry(0);
    },
  });
  const signal = new AbortController().signal;
  await assert.rejects(
    loader.load({ ...manifest, parts: [manifest.parts[0], manifest.parts[0]] }, signal),
    /Duplicate/,
  );
  await assert.rejects(
    loader.load({ ...manifest, rootTransform: { rotation: [0, NaN, 0] } }, signal),
    /finite/,
  );
  await assert.rejects(
    loader.load({ ...manifest, rootTransform: { rotation: [0, 0, 0], scale: 0 } }, signal),
    /positive/,
  );
  await assert.rejects(
    loader.load({ ...manifest, parts: [{ ...manifest.parts[0], url: ' ' }] }, signal),
    /URL/,
  );
  assert.equal(loads, 0);
});

void test('view presets are optional, validated before I/O, and snapshotted with part identity', async () => {
  let loads = 0;
  const pending = deferred<BufferGeometry>();
  const loader = new AssemblyLoader({
    load: async () => {
      loads++;
      return pending.promise;
    },
  });
  for (const preset of [
    { direction: [0, 0, 0] as const },
    { direction: [NaN, 1, 0] as const },
    { direction: [1, 0, 0] as const, distanceFactor: 0.9 },
    { direction: [1, 0, 0] as const, distanceFactor: Infinity },
  ]) {
    await assert.rejects(
      loader.load(
        {
          parts: [{ key: 'case', url: 'case.spz', interactive: true, viewPreset: preset }],
          rootTransform: { rotation: [0, 0, 0] },
        },
        new AbortController().signal,
      ),
      /view preset/,
    );
  }
  assert.equal(loads, 0);
  const direction: [number, number, number] = [1, 0, 0];
  const preset = { direction, distanceFactor: 1.5 };
  const loading = loader.load(
    {
      parts: [{ key: 'case', url: 'case.spz', interactive: true, viewPreset: preset }],
      rootTransform: { rotation: [0, Math.PI / 2, 0], position: [2, 3, 4], scale: 2 },
    },
    new AbortController().signal,
  );
  direction[0] = 100;
  preset.distanceFactor = 10;
  pending.resolve(geometry(0));
  const compiled = await loading;
  const model = new SplatAssembly(compiled, new PerspectiveCamera(), console.error, () =>
    performance.now(),
  );
  try {
    const focus = model.getPartFocusTarget('case')!;
    assert.equal(focus.distanceFactor, 1.5);
    assert.ok(focus.direction!.distanceTo(new Vector3(0, 0, -1)) < 1e-12);
    assert.ok(focus.bounds.center.distanceTo(new Vector3(2, 3, 4)) < 1e-12);
    // @ts-expect-error Unknown keys must also be rejected at runtime.
    assert.equal(model.getPartFocusTarget('missing'), null);
    focus.direction!.set(0, 1, 0);
    focus.bounds.center.set(100, 100, 100);
    assert.ok(
      model.getPartFocusTarget('case')!.direction!.distanceTo(new Vector3(0, 0, -1)) < 1e-12,
    );
  } finally {
    model.dispose();
  }
  const automatic = await new AssemblyLoader({ load: async () => geometry(0) }).load(
    {
      parts: [{ key: 'case', url: 'case.spz', interactive: true }],
      rootTransform: { rotation: [0, 0, 0] },
    },
    new AbortController().signal,
  );
  const automaticModel = new SplatAssembly(automatic, new PerspectiveCamera(), console.error, () =>
    performance.now(),
  );
  assert.equal(automaticModel.getPartFocusTarget('case')!.direction, null);
  automaticModel.dispose();
});

void test('255 interactive parts retain byte IDs with additional noninteractive parts', async (t) => {
  const compiled = await new AssemblyLoader({ load: async () => geometry(0) }).load(
    {
      parts: [
        { key: 'front-occluder', url: 'front.spz', interactive: false },
        ...Array.from({ length: 255 }, (_, index) => ({
          key: `part-${index + 1}`,
          url: `part-${index + 1}.spz`,
          interactive: true,
        })),
        { key: 'rear-occluder', url: 'rear.spz', interactive: false },
      ],
      rootTransform: manifest.rootTransform,
    },
    new AbortController().signal,
  );
  t.after(() => compiled.dispose());
  const ids = compiled.partIdLookup.image.data!;
  assert.ok(ids instanceof Uint8Array);
  assert.equal(compiled.partIdLookup.type, UnsignedByteType);
  assert.equal(compiled.partIdLookup.format, RedFormat);
  assert.equal(compiled.mergedGeometry.hasAttribute('partId'), false);
  assert.equal(ids[0], 0);
  assert.equal(ids[255], 255);
  assert.equal(ids[256], 0);
  assert.equal(compiled.parts.numericIdFor('part-255'), 255);
  assert.equal(compiled.partKeyAt(255), 'part-255');
  assert.equal(compiled.partKeyAt(256), null);
});

void test('the 256th interactive part is rejected before any network request', async () => {
  let loads = 0;
  const loader = new AssemblyLoader({
    async load() {
      loads++;
      return geometry(0);
    },
  });
  await assert.rejects(
    loader.load(
      {
        parts: [
          { key: 'first', url: 'first.spz', interactive: true },
          ...Array.from({ length: 255 }, (_, index) => ({
            key: `part-${index + 2}`,
            url: `part-${index + 2}.spz`,
            interactive: true,
          })),
        ],
        rootTransform: manifest.rootTransform,
      },
      new AbortController().signal,
    ),
    /at most 255 interactive parts/,
  );
  assert.equal(loads, 0);
});

void test('caller cancellation reaches all parts with the original reason', async () => {
  const controller = new AbortController();
  const signals: AbortSignal[] = [];
  const loader = new AssemblyLoader({
    load(_url, signal) {
      signals.push(signal);
      return new Promise<BufferGeometry>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  const reason = new Error('assembly cancelled');
  const rejected = assert.rejects(
    loader.load(manifest, controller.signal),
    (error) => error === reason,
  );
  controller.abort(reason);
  await rejected;
  assert.equal(signals.length, manifest.parts.length);
  for (const signal of signals) {
    assert.equal(signal, signals[0]);
    assert.equal(signal.aborted, true);
    assert.equal(signal.reason, reason);
  }
});

void test('a failed part cancels its siblings without aborting the caller', async () => {
  const controller = new AbortController();
  const signals: AbortSignal[] = [];
  const failure = new Error('broken SPZ');
  const loader = new AssemblyLoader({
    load(url, signal) {
      signals.push(signal);
      if (url === 'case.spz') {
        return Promise.reject(failure);
      }
      return new Promise<BufferGeometry>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  await assert.rejects(loader.load(manifest, controller.signal), (error) => error === failure);
  assert.equal(controller.signal.aborted, false);
  assert.equal(signals.length, manifest.parts.length);
  for (const signal of signals) {
    assert.equal(signal, signals[0]);
    assert.equal(signal.aborted, true);
  }
});

void test('part names and interactivity belong to the manifest, including an interactive body', async () => {
  const compiled = await new AssemblyLoader({ load: async () => geometry(0) }).load(
    {
      parts: [
        { key: 'body', url: 'generic-body.spz', interactive: true },
        { key: 'housing', url: 'housing.spz', interactive: true },
        { key: 'occluder', url: 'occluder.spz', interactive: false },
      ],
      rootTransform: { rotation: [0, 0, 0] },
    },
    new AbortController().signal,
  );
  assert.deepEqual(
    [0, 1, 2].map((index) => compiled.partKeyAt(index)),
    ['body', 'housing', null],
  );
  const model = new SplatAssembly(compiled, new PerspectiveCamera(), console.error, () =>
    performance.now(),
  );
  model.setHighlightedParts({ hovered: 'housing', selected: 'body' });
  assert.equal(model.highlightUniforms.hovered.value, 2);
  assert.equal(model.highlightUniforms.selected.value, 1);
  model.dispose();
});

void test('body blocks a rear part; root transforms apply equally to rendering and picking', async () => {
  const compiled = await new AssemblyLoader({
    async load(url) {
      return url === 'body.spz' ? geometry(0, 2) : geometry(0);
    },
  }).load(
    {
      parts: [manifest.parts[0], manifest.parts[1]!],
      rootTransform: { rotation: [0, Math.PI / 2, 0], position: [10, 0, 0], scale: 2 },
    },
    new AbortController().signal,
  );
  const camera = new PerspectiveCamera(50, 1, 0.01, 100);
  const model = new SplatAssembly(compiled, camera, console.error, () => performance.now());
  const at = (position: Vector3, target: Vector3) => {
    camera.position.copy(position);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    return model.pick(new Vector2());
  };
  assert.equal(at(new Vector3(20, 0, 0), new Vector3(10, 0, 0)), null);
  assert.equal(at(new Vector3(0, 0, 0), new Vector3(10, 0, 0)), 'case');
  assert.equal(at(new Vector3(0, 10, 0), new Vector3(10, 10, 0)), null);
  camera.near = 7;
  camera.updateProjectionMatrix();
  assert.equal(at(new Vector3(20, 0, 0), new Vector3(10, 0, 0)), 'case');
  camera.near = 0.01;
  camera.far = 5;
  camera.updateProjectionMatrix();
  assert.equal(at(new Vector3(20, 0, 0), new Vector3(10, 0, 0)), null);
  model.dispose();
});

void test('hover and selection have independent uniforms and never rewrite geometry', async () => {
  const compiled = await new AssemblyLoader({
    async load() {
      return geometry(0);
    },
  }).load(manifest, new AbortController().signal);
  const model = new SplatAssembly(compiled, new PerspectiveCamera(), console.error, () =>
    performance.now(),
  );
  const geometryBefore = compiled.mergedGeometry;
  const positions = geometryBefore.getAttribute('position');
  const lookup = compiled.partIdLookup;
  const ids = lookup.image.data!;
  const bytesBefore = Uint8Array.from(ids);
  assert.ok(positions instanceof BufferAttribute);
  const versions = [positions.version, lookup.version];
  model.setHighlightedParts({ hovered: 'case', selected: 'exhaust_pipe' });
  assert.equal(model.highlightUniforms.hovered.value, 1);
  assert.equal(model.highlightUniforms.selected.value, 2);
  model.setHighlightedParts({ hovered: null, selected: 'exhaust_pipe' });
  assert.equal(model.highlightUniforms.hovered.value, 0);
  assert.equal(model.highlightUniforms.selected.value, 2);
  assert.equal(model.object.splatGeometry, geometryBefore);
  assert.deepEqual([positions.version, lookup.version], versions);
  assert.equal(lookup.image.data, ids);
  assert.deepEqual(ids, bytesBefore);
  const disposals = [0, 0, 0, 0];
  [
    model.object.geometry,
    model.object.material,
    compiled.mergedGeometry,
    compiled.partIdLookup,
  ].forEach((resource, index) => {
    resource.addEventListener('dispose', () => disposals[index]!++);
  });
  model.dispose();
  model.dispose();
  assert.deepEqual(disposals, [1, 1, 1, 1]);
});

void test('same-URL requests use separate fetch signals and retain the SPZ decoder', async (t) => {
  const first = new AbortController();
  const second = new AbortController();
  const signals: AbortSignal[] = [];
  const raw = new Uint8Array(35);
  const header = new DataView(raw.buffer);
  header.setUint32(0, 0x5053474e, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, 1, true);
  raw[13] = 12;
  raw[25] = 255;
  raw.fill(128, 26);
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const signal = options.signal!;
    signals.push(signal);
    if (signal === first.signal) {
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return new Response(Uint8Array.from(gzipSync(raw)));
  });
  const source = new SPZGeometrySource();
  const old = assert.rejects(source.load('same.spz', first.signal), { name: 'AbortError' });
  const current = source.load('same.spz', second.signal);
  first.abort();
  await old;
  const decoded = await current;
  assert.deepEqual(signals, [first.signal, second.signal]);
  assert.equal(decoded.getAttribute('position').count, 1);
  assert.equal(second.signal.aborted, false);
  decoded.dispose();
});
