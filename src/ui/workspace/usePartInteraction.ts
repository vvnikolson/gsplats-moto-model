import { computed, shallowRef } from 'vue';
import type { HighlightState } from '@/engine/index.ts';

/** Independent hover producers and selection share one atomic application state. */
interface PartInteraction<K extends string> {
  readonly selected: K | null;
  readonly hover: Readonly<Record<'scene' | 'list' | 'annotation', K | null>>;
}

/** All activation sources use the same selection and camera command. */
export function usePartInteraction<K extends string>(focusPart: (key: K) => void) {
  const state = shallowRef<PartInteraction<K>>({
    selected: null,
    hover: { scene: null, list: null, annotation: null },
  });
  const highlights = computed<HighlightState<K>>(() => ({
    hovered: state.value.hover.annotation ?? state.value.hover.list ?? state.value.hover.scene,
    selected: state.value.selected,
  }));
  function setHover(source: keyof PartInteraction<K>['hover'], key: K | null): void {
    if (state.value.hover[source] === key) {
      return;
    }
    state.value = { ...state.value, hover: { ...state.value.hover, [source]: key } };
  }
  function activatePart(key: K | null): void {
    state.value = { ...state.value, selected: key };
    if (key !== null) {
      focusPart(key);
    }
  }
  return { highlights, setHover, activatePart };
}
