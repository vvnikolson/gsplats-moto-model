import type { Component } from 'vue';
import type { OutlineControl, OutlineControls, OutlineKind } from '@/engine/index.ts';
import Cross4OutlineEditor from './editors/Cross4OutlineEditor.vue';
import DilationOutlineEditor from './editors/DilationOutlineEditor.vue';
import PyramidDoGOutlineEditor from './editors/PyramidDoGOutlineEditor.vue';

/** UI registration contains presentation metadata, never GPU factories. */
export interface OutlineDefinition {
  readonly id: OutlineKind;
  readonly label: string;
  readonly editor: Component;
}

/** An editor paired with a configuration-only capability. */
export interface OutlineSelection {
  readonly definition: OutlineDefinition;
  readonly filter: OutlineControl<OutlineKind, object>;
}

/** Checks each editor's concrete parameter type before dynamic component rendering. */
function selection<K extends OutlineKind, P extends object>(
  filter: OutlineControl<K, P>,
  label: string,
  editor: Component<{ readonly filter: NoInfer<OutlineControl<K, P>> }>,
): OutlineSelection {
  return { definition: { id: filter.kind, label, editor }, filter };
}

/** All capabilities are borrowed from one viewer; the UI does not construct filters. */
export function createOutlineSelections(controls: OutlineControls): readonly OutlineSelection[] {
  return [
    selection(controls.cross4, 'Cross · 1 px', Cross4OutlineEditor),
    selection(controls.dilation, 'Square dilation', DilationOutlineEditor),
    selection(controls.pyramid, 'DoG · contour + glow', PyramidDoGOutlineEditor),
  ];
}
