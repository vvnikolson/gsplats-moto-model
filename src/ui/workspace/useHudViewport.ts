import { onBeforeUnmount, onMounted, shallowRef } from 'vue';
import type { SpatialPinViewport } from '@/math/pin-solver';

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
        obstacles: panels.flatMap((panel) => {
          const rect = panel.getBoundingClientRect();
          // display:none has a zero rect in window coordinates, not in canvas coordinates.
          return rect.width > 0 && rect.height > 0
            ? [
                {
                  left: rect.left - origin.left,
                  right: rect.right - origin.left,
                  top: rect.top - origin.top,
                  bottom: rect.bottom - origin.top,
                },
              ]
            : [];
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
