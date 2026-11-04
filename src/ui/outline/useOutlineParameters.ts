import { computed, customRef, watch } from 'vue';
import type { OutlineControl, OutlineKind } from '@/engine/index.ts';

/** One subscription drives both live parameters and slider limits without storing copies. */
export function useOutlineParameters<P extends object>(
  getFilter: () => OutlineControl<OutlineKind, P>,
) {
  const control = customRef<OutlineControl<OutlineKind, P>>((track, trigger) => {
    watch(
      getFilter,
      (filter, _previous, onCleanup) => {
        onCleanup(filter.onChange(trigger));
        trigger();
      },
      { immediate: true, flush: 'sync' },
    );
    return {
      get() {
        track();
        return getFilter();
      },
      // The getter supplied by the editor owns which control is active.
      set() {
        throw new Error('The editor owns control selection.');
      },
    };
  });
  return {
    parameters: computed({
      get: () => control.value.parameters,
      set: (parameters: P) => control.value.configure(parameters),
    }),
    // Reading the control ref tracks the same notification as parameters. A plain getter cannot.
    parameterDescriptors: computed(() => control.value.parameterDescriptors),
  };
}
