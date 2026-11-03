import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { checkImports } from '../scripts/architecture.ts';
import { CameraRig } from '../src/engine/core/CameraRig.ts';
import { Sphere, Vector3 } from 'three/webgpu';

test('engine imports obey the shared architecture policy', () => {
  const root = new URL('../src/engine/', import.meta.url);
  const sources = new Map<string, string>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) {
      continue;
    }
    const file = path.join(entry.parentPath, entry.name).replaceAll('\\', '/');
    sources.set(file, readFileSync(file, 'utf8'));
  }
  assert.deepEqual(checkImports(process.cwd(), sources), []);
});

test('numeric navigation never moves the camera between frame updates', () => {
  const rig = new CameraRig({ invalidate() {}, onInteractivityChange() {} });
  rig.resize(800, 600);
  rig.fitToSphere(new Sphere(new Vector3(), 1));
  const before = rig.camera.position.clone();
  rig.navigate({ type: 'start' });
  rig.navigate({ type: 'orbit', x: 0.1, y: 0.05 });
  rig.navigate({ type: 'end' });
  assert.deepEqual(rig.camera.position, before);
  assert.equal(rig.update(0), true);
  assert.ok(rig.camera.position.distanceTo(before) > 0.01);
  for (let frame = 1; frame < 500; frame++) {
    rig.update(frame * 16);
  }
  assert.equal(rig.isInteractive, true);
  const settled = rig.camera.position.clone();
  assert.equal(rig.update(9000), false);
  assert.deepEqual(rig.camera.position, settled);
  rig.dispose();
});
