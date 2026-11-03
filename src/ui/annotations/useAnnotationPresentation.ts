import { onScopeDispose, shallowRef, watch } from 'vue';
import type { AnnotationFrame } from '@/engine/index.ts';
import { AnnotationDriver } from './AnnotationDriver.ts';
import {
  AnnotationPresentation,
  type AnnotationPresentationOptions,
  type PresentedAnnotation,
} from './AnnotationPresentation.ts';

/** Reactive inputs are declared once; the adapter owns every subscription. */
export interface AnnotationPresentationBinding<K extends string> extends Omit<
  AnnotationPresentationOptions<K>,
  'snapshot' | 'reducedMotion'
> {
  readonly frame: () => AnnotationFrame<K>;
}

/** Connects Vue inputs to one on-demand UI driver; no state is copied into the renderer. */
export function useAnnotationPresentation<K extends string>(
  options: AnnotationPresentationBinding<K>,
) {
  const pins = shallowRef<readonly PresentedAnnotation<K>[]>([]);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const presentation = new AnnotationPresentation({
    ...options,
    snapshot: () => options.frame().snapshot,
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
    (snapshot) => {
      pins.value = snapshot;
    },
  );
  watch(options.frame, (frame) => driver.update(frame.timeMs), { flush: 'sync' });
  // Initial replay uses the current clock; fresh engine observations carry their own timestamp.
  watch([options.viewport, options.sizes, options.selected], () => driver.update(), {
    flush: 'sync',
    immediate: true,
  });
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
  return pins;
}
