import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { checkArchitecture, checkImports, checkTypes } from '../scripts/architecture.ts';

const root = process.cwd();
const sources = (entries: Record<string, string>) =>
  new Map(
    Object.entries(entries).map(([name, text]) => [
      path.resolve(root, 'src', name).replaceAll('\\', '/'),
      text,
    ]),
  );

test('production sources obey domain, gateway and public-type boundaries', () => {
  assert.deepEqual(checkArchitecture(root), []);
});

test('allowed imports work with aliases, relative paths and both Vue script blocks', () => {
  const files = sources({
    'ui/workspace/Positive.vue': `<script lang="ts">import type { ViewerPort } from '@/engine';</script><script setup lang="ts">import { AnnotationSettings } from '../annotations/index.ts';</script>`,
    'engine/positive.ts': `import { CameraFlight } from '../math/index.ts';`,
    'workspace/Positive.ts': `import type { NavigationCommand } from '../engine/index.ts';`,
    'engine/core/Positive.ts': `import type { OutlineComposition } from '../outline/runtime.ts';`,
    'engine/ports-positive.ts': `import type { OutlineControls } from './outline/index.ts';`,
    'engine/core/SplatViewer.ts': `import { AnnotationController } from '../annotations/runtime.ts';`,
    'engine/splats/SplatAssembly.ts': `import { createAnnotationProjector } from '../annotations/runtime.ts';`,
    'engine/splats/CompiledSplatAssembly.ts': `import { compileAnnotationSource } from '../annotations/runtime.ts';`,
    'engine/annotations/Positive.ts': `import { isPickableSplat } from '../geometry/splatEligibility.ts';`,
  });
  assert.deepEqual(checkImports(root, files), []);
});

for (const [name, file, code, reason] of [
  [
    'Vue in annotation presentation',
    'ui/annotations/AnnotationPresentation.ts',
    `import { watch } from 'vue';`,
    /cannot depend on Vue/,
  ],
  [
    'UI adapter behind annotation model',
    'ui/annotations/AnnotationPresentation.ts',
    `import { useAnnotationMeasurements } from './useAnnotationMeasurements.ts';`,
    /cannot depend on UI adapters/,
  ],
  [
    'browser API in annotation driver',
    'ui/annotations/AnnotationDriver.ts',
    `const request = requestAnimationFrame;`,
    /Browser API/,
  ],
  [
    'platform clock in annotation presentation',
    'ui/annotations/AnnotationPresentation.ts',
    `const now = performance.now();`,
    /platform state/,
  ],
  [
    'annotation UI wildcard facade',
    'ui/annotations/index.ts',
    `export * from './AnnotationSettings.ts';`,
    /must be explicit/,
  ],
  [
    'Tweakpane outside inspector',
    'ui/workspace/Bad.ts',
    `import { Pane } from 'tweakpane';`,
    /Tweakpane is private/,
  ],
  [
    'static settings inspector import',
    'ui/workspace/settingsInspectorActivation.ts',
    `import { mountSettingsInspector } from './settingsInspector/index.ts';`,
    /only through its dynamic activation/,
  ],
  [
    'second inspector entry',
    'ui/workspace/Bad.ts',
    `const panel = import('./settingsInspector/index.ts');`,
    /only through its dynamic activation/,
  ],
  [
    'duplicate inspector import',
    'ui/workspace/settingsInspectorActivation.ts',
    `const a = import('./settingsInspector/index.ts'); const b = import('./settingsInspector/index.ts');`,
    /exactly one dynamic import/,
  ],
  [
    'annotation sensor alias bypass',
    'engine/Bad.ts',
    `import { AnnotationSensor } from '@/engine/annotations/AnnotationSensor';`,
    /Annotations implementation is private/,
  ],
  [
    'annotation type reexport bypass',
    'engine/Bad.ts',
    `export type { AnnotationSourceData } from './annotations/contracts.ts';`,
    /Annotations implementation is private/,
  ],
  [
    'annotation import type bypass',
    'engine/Bad.ts',
    `type Source = import('./annotations/contracts.ts').AnnotationSourceData<string>;`,
    /Annotations implementation is private/,
  ],
  [
    'annotation dynamic bypass',
    'engine/Bad.ts',
    `const source = import('./annotations/CompiledAnnotationSource.ts');`,
    /Annotations implementation is private/,
  ],
  [
    'annotation own DTO facade',
    'engine/annotations/Bad.ts',
    `import type { AnnotationSnapshot } from './index.ts';`,
    /own facade/,
  ],
  [
    'annotation own runtime facade',
    'engine/annotations/Bad.ts',
    `import { AnnotationController } from './runtime.ts';`,
    /own facade/,
  ],
  [
    'annotation runtime outside composition',
    'engine/Bad.ts',
    `import { AnnotationController } from './annotations/runtime.ts';`,
    /reserved/,
  ],
  [
    'annotation runtime from UI',
    'ui/annotations/Bad.ts',
    `import { AnnotationController } from '@/engine/annotations/runtime.ts';`,
    /reserved|Deep import/,
  ],
  [
    'annotation reverse dependency',
    'engine/annotations/Bad.ts',
    `import type { CompiledSplatAssembly } from '../splats/CompiledSplatAssembly.ts';`,
    /cannot depend on splats/,
  ],
  [
    'annotation viewer dependency',
    'engine/annotations/Bad.ts',
    `import type { SplatViewer } from '../core/SplatViewer.ts';`,
    /cannot depend on splats/,
  ],
  [
    'geometry feature dependency',
    'engine/geometry/Bad.ts',
    `import type { AnnotationSnapshot } from '../annotations/index.ts';`,
    /Geometry cannot depend/,
  ],
  [
    'annotation wildcard DTO facade',
    'engine/annotations/index.ts',
    `export * from './public.ts';`,
    /must be explicit/,
  ],
  [
    'annotation wildcard runtime facade',
    'engine/annotations/runtime.ts',
    `export * from './contracts.ts';`,
    /must be explicit/,
  ],
  [
    'outline public declaration bypass',
    'engine/Bad.ts',
    `export type { ParameterDescriptor } from './outline/public.ts';`,
    /Outline implementation is private/,
  ],
  [
    'outline alias filter bypass',
    'engine/Bad.ts',
    `import { Cross4Outline } from '@/engine/outline/filters/Cross4Outline';`,
    /Outline implementation is private/,
  ],
  [
    'outline contracts import expression',
    'engine/Bad.ts',
    `type Graph = import('./outline/contracts.ts').OutlineGraph;`,
    /Outline implementation is private/,
  ],
  [
    'outline dynamic style bypass',
    'engine/Bad.ts',
    `const style = import('./outline/OutlineStyle.ts');`,
    /Outline implementation is private/,
  ],
  [
    'outline own configuration facade',
    'engine/outline/Bad.ts',
    `import type { OutlineControl } from './index.ts';`,
    /own facade/,
  ],
  [
    'outline own runtime facade',
    'engine/outline/Bad.ts',
    `import { OutlineController } from './runtime.ts';`,
    /own facade/,
  ],
  [
    'outline runtime from UI',
    'ui/outline/Bad.ts',
    `import { OutlineController } from '@/engine/outline/runtime.ts';`,
    /Deep import/,
  ],
  [
    'outline wildcard facade',
    'engine/outline/index.ts',
    `export * from './public.ts';`,
    /must be explicit/,
  ],
  [
    'outline wildcard runtime facade',
    'engine/outline/runtime.ts',
    `export * from './contracts.ts';`,
    /must be explicit/,
  ],
  [
    'type-only graphics',
    'ui/annotations/Bad.ts',
    `import type { PerspectiveCamera } from 'three/webgpu';`,
    /Graphics import/,
  ],
  [
    'alias deep import',
    'ui/annotations/Bad.ts',
    `import type { SplatViewer } from '@/engine/core/SplatViewer';`,
    /Deep import/,
  ],
  [
    'relative deep import',
    'ui/annotations/Bad.ts',
    `export { CameraRig } from '../../engine/core/CameraRig.ts';`,
    /Deep import/,
  ],
  [
    'import type expression',
    'ui/annotations/Bad.ts',
    `type Hidden = import('@/engine/core/CameraRig.ts').CameraRig;`,
    /Deep import/,
  ],
  [
    'static dynamic import',
    'ui/annotations/Bad.ts',
    `const module = import('@/engine/core/CameraRig.ts');`,
    /Deep import/,
  ],
  [
    'computed dynamic import',
    'ui/annotations/Bad.ts',
    `const module = import(name);`,
    /static string/,
  ],
  [
    'Vue setup import',
    'ui/outline/Bad.vue',
    `<script setup lang="ts">import type { Node } from 'three/webgpu';</script>`,
    /Graphics import/,
  ],
  [
    'Vue normal script import',
    'ui/outline/Bad.vue',
    `<script lang="ts">export { CameraRig } from '@/engine/core/CameraRig';</script>`,
    /Deep import/,
  ],
  [
    'wrong direction',
    'engine/Bad.ts',
    `import { createCanvasViewer } from '../workspace/index.ts';`,
    /Forbidden direction/,
  ],
  [
    'private UI sibling',
    'ui/annotations/Bad.ts',
    `import { useCanvasViewer } from '../workspace/useCanvasViewer.ts';`,
    /UI slice is private/,
  ],
  [
    'runtime bridge in UI',
    'ui/outline/Bad.ts',
    `import type { GraphicsRuntime } from '@/engine/runtime.ts';`,
    /Deep import/,
  ],
  [
    'graphics outside adapter',
    'workspace/Bad.ts',
    `import { WebGPURenderer } from 'three/webgpu';`,
    /Graphics import/,
  ],
  [
    'browser type in engine',
    'engine/Bad.ts',
    `interface Bad { canvas: HTMLCanvasElement }`,
    /Browser API/,
  ],
  ['clock in math', 'math/Bad.ts', `const time = performance.now();`, /platform state/],
  [
    'runtime loader bypass',
    'ui/outline/Bad.ts',
    `const module = require('three/webgpu');`,
    /bypass/,
  ],
  [
    'inline suppression',
    'ui/outline/Bad.ts',
    `// @vite-ignore\nconst module = import(name);`,
    /disabled inline/,
  ],
  [
    'wildcard public export',
    'engine/index.ts',
    `export * from './contracts.ts';`,
    /must be explicit/,
  ],
] as const) {
  test(`architecture rejects ${name}`, () => {
    assert.match(checkImports(root, sources({ [file]: code })).join('\n'), reason);
  });
}

test('a type-only dependency cycle is rejected', () => {
  const result = checkImports(
    root,
    sources({
      'engine/contracts.ts': `import type { CanvasViewerPort } from '../workspace/index.ts';`,
      'workspace/contracts.ts': `import type { ViewerPort } from '../engine/index.ts';`,
    }),
  );
  assert.ok(result.some((message) => message.includes('Domain cycle')));
});

test('outline public declarations are allowed but private graph types remain closed', () => {
  assert.deepEqual(checkTypes(root), []);
  const api = fs.readFileSync('src/engine/index.ts', 'utf8');
  const files = sources({
    'engine/index.ts': api + `\nexport type { OutlineGraph } from './outline/contracts.ts';`,
  });
  assert.match(checkTypes(root, files).join('\n'), /private type|external type/);
});

test('annotation DTOs stay public while source and projector capabilities remain private', () => {
  const api = fs.readFileSync('src/engine/index.ts', 'utf8');
  const files = sources({
    'engine/index.ts':
      api +
      `\nexport type { AnnotationSourceData, AnnotationProjector } from './annotations/contracts.ts';`,
  });
  assert.match(checkTypes(root, files).join('\n'), /private type|external type/);
});

for (const [name, declaration, reason] of [
  [
    'nested graphics alias',
    `import type { PerspectiveCamera } from 'three/webgpu'; export type Leak = Readonly<{ nested: readonly PerspectiveCamera[] }>;`,
    /external type/,
  ],
  [
    'inherited graphics type',
    `import type { PerspectiveCamera } from 'three/webgpu'; export interface Leak extends PerspectiveCamera {}`,
    /external type|private type|browser types/,
  ],
  ['browser alias', `export type Leak = { container: HTMLElement };`, /browser types/],
  ['any payload', `export interface Leak { payload: any }`, /any is forbidden/],
  ['unknown payload', `export interface Leak { payload: unknown }`, /unknown is only allowed/],
  [
    'generic graphics constraint',
    `import type { PerspectiveCamera } from 'three/webgpu'; export interface Leak<T extends PerspectiveCamera> { readonly value: T }`,
    /external type/,
  ],
  ['Date in DTO', `export interface Leak { readonly value: Date }`, /plain data/],
  [
    'callback in DTO',
    `export interface Leak { readonly callback: () => void }`,
    /DTOs cannot contain functions/,
  ],
  [
    'mutable DTO array',
    `export interface Leak { readonly values: number[] }`,
    /DTO arrays must be readonly/,
  ],
] as const) {
  test(`public type closure rejects ${name}`, () => {
    const files = sources({ 'engine/index.ts': declaration });
    assert.match(checkTypes(root, files).join('\n'), reason);
  });
}

test('structural typing cannot smuggle a Three instance into a numerical kernel', () => {
  const bridge = fs.readFileSync('src/engine/runtime.ts', 'utf8');
  const files = sources({
    'engine/runtime.ts':
      bridge +
      `\nimport { Box3 } from 'three/webgpu';\nimport { includeSplatBounds } from '../math/index.ts';\nincludeSplatBounds([], [], 0, new Box3());`,
  });
  assert.match(checkTypes(root, files).join('\n'), /Three.js instances cannot be passed/);
});

test('a double type assertion cannot hide a numerical boundary violation', () => {
  const bridge = fs.readFileSync('src/engine/runtime.ts', 'utf8');
  const files = sources({
    'engine/runtime.ts':
      bridge +
      `
    import { Box3 } from 'three/webgpu';
    import { includeSplatBounds, type Bounds3 } from '../math/index.ts';
    includeSplatBounds([], [], 0, (new Box3() as unknown as Bounds3));
  `,
  });
  assert.match(checkTypes(root, files).join('\n'), /Three.js instances cannot be passed/);
});
