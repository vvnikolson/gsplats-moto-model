import { onScopeDispose, shallowRef, watch, type ShallowRef } from 'vue';
import { AnnotationDriver } from './AnnotationDriver.ts';
import {
  AnnotationPresentation,
  type AnnotationPresentationOptions,
  EMPTY_ANNOTATION_PRESENTATION,
  type AnnotationPresentationResult,
} from './AnnotationPresentation.ts';

/** Reactive inputs are declared once; the adapter owns every subscription. */
export type AnnotationPresentationBinding<K extends string> = Omit<
  AnnotationPresentationOptions<K>,
  'reducedMotion'
>;

/** Connects Vue inputs to one on-demand UI driver; no state is copied into the renderer. */
export function useAnnotationPresentation<K extends string>(
  options: AnnotationPresentationBinding<K>,
): Readonly<ShallowRef<AnnotationPresentationResult<K>>> {
  const result = shallowRef<AnnotationPresentationResult<K>>(EMPTY_ANNOTATION_PRESENTATION);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const presentation = new AnnotationPresentation({
    ...options,
    reducedMotion: () => reducedMotion.matches,
  });
  const driver = new AnnotationDriver(
    presentation,
    {
      // Both immediate input updates and rAF continuations use the document's frame clock.
      now: () => {
        const time = document.timeline.currentTime;
        return typeof time === 'number' ? time : performance.now();
      },
      request: (callback) => requestAnimationFrame(callback),
      cancel: (id) => cancelAnimationFrame(id),
    },
    (publication) => {
      result.value = publication;
    },
  );
  watch(
    [
      options.snapshot,
      options.viewport,
      options.sizes,
      options.selected,
      () => options.allowedParts?.() ?? null,
      () => options.blurEnabled?.() ?? true,
    ],
    () => driver.update(),
    {
      flush: 'sync',
      immediate: true,
    },
  );
  const unsubscribe = options.settings.onChange(() => driver.update());
  const updateMotion = () => driver.update();
  const updateVisibility = () => {
    if (document.hidden) {
      driver.suspend();
    } else {
      driver.resume();
    }
  };
  reducedMotion.addEventListener('change', updateMotion);
  document.addEventListener('visibilitychange', updateVisibility);
  if (document.hidden) {
    driver.suspend();
  }
  onScopeDispose(() => {
    unsubscribe();
    reducedMotion.removeEventListener('change', updateMotion);
    document.removeEventListener('visibilitychange', updateVisibility);
    driver.dispose();
  });
  return result;
}
