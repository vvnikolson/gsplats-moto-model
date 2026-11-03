import { onBeforeUnmount, onMounted, shallowRef } from 'vue';
import type { SpatialPinViewport } from '@/math/index.ts';

/** Measures only elements owned by the workspace composition, relative to the canvas host. */
export function useHudViewport(
  canvas: () => HTMLElement | null,
  obstacles: () => readonly (HTMLElement | null)[],
) {
  const viewport = shallowRef<SpatialPinViewport>({ width: 0, height: 0, obstacles: [] });
  let observer: ResizeObserver | null = null;
  onMounted(() => {
    const root = canvas();
    if (!root) {
      return;
    }
    const panels = obstacles().filter((panel) => panel !== null);
    const measure = (): void => {
      const origin = root.getBoundingClientRect();
      viewport.value = {
        width: root.clientWidth,
        height: root.clientHeight,
        obstacles: panels.map((panel) => {
          const rect = panel.getBoundingClientRect();
          return {
            left: rect.left - origin.left,
            right: rect.right - origin.left,
            top: rect.top - origin.top,
            bottom: rect.bottom - origin.top,
          };
        }),
      };
    };
    observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const panel of panels) {
      observer.observe(panel);
    }
    measure();
  });
  onBeforeUnmount(() => observer?.disconnect());
  return viewport;
}
