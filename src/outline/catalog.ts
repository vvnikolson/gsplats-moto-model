import type { Component } from 'vue';
import type { OutlineFilter } from '@/engine/passes/outline/contracts';
import { Cross4Outline } from '@/engine/passes/outline/Cross4Outline';
import { SeparableDilationOutline } from '@/engine/passes/outline/SeparableDilationOutline';
import { PyramidDoGOutline } from '@/engine/passes/outline/PyramidDoGOutline';
import Cross4OutlineEditor from '@/components/outline/Cross4OutlineEditor.vue';
import DilationOutlineEditor from '@/components/outline/DilationOutlineEditor.vue';
import PyramidDoGOutlineEditor from '@/components/outline/PyramidDoGOutlineEditor.vue';

/** Application registration. Renderer code never imports editors or this catalog. */
export interface OutlineDefinition {
  readonly id: string;
  readonly label: string;
  readonly editor: Component;
  create(): OutlineFilter;
}

/** An application-owned filter instance and its matching editor. GPU graphs have a shorter lifetime. */
export interface OutlineSelection {
  readonly definition: OutlineDefinition;
  readonly filter: OutlineFilter;
}

/** Checks the editor against the factory before erasing the concrete type for dynamic Vue rendering. */
interface OutlineRegistration<F extends OutlineFilter> {
  readonly id: string;
  readonly label: string;
  readonly editor: Component<{ readonly filter: NoInfer<F> }>;
  create(): F;
}

function defineOutline<F extends OutlineFilter>(
  definition: OutlineRegistration<F>,
): OutlineDefinition {
  return definition;
}

const outlineDefinitions: readonly OutlineDefinition[] = [
  defineOutline({
    id: 'cross4',
    label: 'Cross · 1 px',
    editor: Cross4OutlineEditor,
    create: () => new Cross4Outline(),
  }),
  defineOutline({
    id: 'dilation',
    label: 'Square dilation',
    editor: DilationOutlineEditor,
    create: () => new SeparableDilationOutline(),
  }),
  defineOutline({
    id: 'pyramid-dog',
    label: 'DoG · contour + glow',
    editor: PyramidDoGOutlineEditor,
    create: () => new PyramidDoGOutline(),
  }),
];

/** Creates one set per application mount. Selecting an entry reuses its uniforms and settings. */
export function createOutlineSelections(): readonly OutlineSelection[] {
  return outlineDefinitions.map((definition) => ({ definition, filter: definition.create() }));
}
