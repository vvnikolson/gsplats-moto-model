import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { CameraRig } from '../src/engine/core/CameraRig.ts';
import { Sphere, Vector3 } from 'three/webgpu';

test('engine imports only graphics, math and shared signals, with no browser UI APIs', () => {
  const root = new URL('../src/engine/', import.meta.url);
  const forbidden = new Set([
    'window',
    'document',
    'HTMLElement',
    'ResizeObserver',
    'DOMException',
    'getBoundingClientRect',
    'clientWidth',
    'clientHeight',
    'appendChild',
    'domElement',
    'CSSStyleDeclaration',
  ]);
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) {
      continue;
    }
    const file = path.join(entry.parentPath, entry.name);
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        assert.notEqual(node.name.text, 'style', file);
      }
      if (ts.isIdentifier(node)) {
        assert.equal(forbidden.has(node.text), false, `${file}: ${node.text}`);
      }
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        assert.ok(ts.isStringLiteral(node.moduleSpecifier));
        const name = node.moduleSpecifier.text;
        assert.equal(/\.(vue|css|scss)(\?|$)/.test(name), false, `${file}: ${name}`);
        if (name.startsWith('.')) {
          const target = path.resolve(path.dirname(file), name);
          const src = path.resolve('src');
          assert.ok(
            ['engine', 'math', 'shared'].some((folder) =>
              target.startsWith(path.join(src, folder) + path.sep),
            ),
            `${file}: ${name}`,
          );
        } else {
          assert.ok(
            name === 'three/webgpu' ||
              name === 'three/tsl' ||
              /^three\/addons\/(objects|loaders|utils)\//.test(name),
            `${file}: ${name}`,
          );
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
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
