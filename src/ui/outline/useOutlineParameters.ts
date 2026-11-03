import { customRef, watch } from 'vue';
import type { OutlineControl, OutlineKind } from '@/engine/index.ts';

/** Adapts domain notifications to Vue without copying settings. Writes apply one complete snapshot. */
export function useOutlineParameters<P extends object>(
  getFilter: () => OutlineControl<OutlineKind, P>,
) {
  return customRef<P>((track, trigger) => {
    watch(
      getFilter,
      (filter, _previous, onCleanup) => {
        onCleanup(filter.onChange(trigger));
      },
      { immediate: true, flush: 'sync' },
    );
    return {
      get() {
        track();
        return getFilter().parameters;
      },
      set(parameters) {
        getFilter().configure(parameters);
      },
    };
  });
}
