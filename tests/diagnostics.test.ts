import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { InspectorBase } from 'three/webgpu';
import { resolveViewerDiagnostics } from '../src/profiling/threeInspector.ts';

const construct = mock.fn();
mock.module('three/addons/inspector/Inspector.js', {
  namedExports: {
    Inspector: class extends InspectorBase {
      constructor() {
        super();
        construct();
      }
    },
  },
});

test('diagnostics require the explicit inspector=1 opt-in', () => {
  for (const search of ['', '?other=1', '?inspector', '?inspector=0', '?inspector=true']) {
    assert.equal(resolveViewerDiagnostics(search), undefined);
  }
  assert.equal(resolveViewerDiagnostics('?other=1&inspector=1')!.renderMode, 'continuous');
});

test('loading diagnostics returns a factory without constructing UI', async () => {
  const diagnostics = resolveViewerDiagnostics('?inspector=1')!;
  assert.equal(construct.mock.callCount(), 0);
  const factory = await diagnostics.loadInspector();
  assert.equal(construct.mock.callCount(), 0);
  const first = factory();
  const second = factory();
  assert.ok(first instanceof InspectorBase);
  assert.notEqual(first, second, 'each viewer owns its inspector');
  assert.equal(construct.mock.callCount(), 2);
  first.dispose();
  second.dispose();
});
