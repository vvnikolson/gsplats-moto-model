import { computed, customRef, watch } from 'vue';
import type { AnnotationParameters, AnnotationSettings } from './AnnotationSettings.ts';

/** One subscription tracks settings and their derived limits, including owner replacement. */
export function useAnnotationParameters(getSettings: () => AnnotationSettings) {
  const settings = customRef<AnnotationSettings>((track, trigger) => {
    watch(
      getSettings,
      (owner, _previous, onCleanup) => {
        onCleanup(owner.onChange(trigger));
        trigger();
      },
      { immediate: true, flush: 'sync' },
    );
    return {
      get() {
        track();
        return getSettings();
      },
      set() {
        throw new Error('The component owns settings selection.');
      },
    };
  });
  return {
    parameters: computed({
      get: () => settings.value.parameters,
      set: (parameters: Readonly<AnnotationParameters>) => settings.value.configure(parameters),
    }),
    parameterDescriptors: computed(() => settings.value.parameterDescriptors),
  };
}
