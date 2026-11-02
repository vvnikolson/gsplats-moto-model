import { customRef, watch } from 'vue';
import type { ConfigurableOutlineFilter } from '@/engine/passes/outline/contracts';

/** Adapts domain notifications to Vue without copying settings. Writes apply one complete snapshot. */
export function useOutlineParameters<P extends object>(
  getFilter: () => ConfigurableOutlineFilter<string, P>,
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
