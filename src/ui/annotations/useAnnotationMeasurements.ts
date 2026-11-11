import {
  onBeforeUnmount,
  onMounted,
  shallowRef,
  type ComponentPublicInstance,
  type ShallowRef,
} from 'vue';

type LabelRef = (value: Element | ComponentPublicInstance | null) => void;

/** One button registration. Its callback belongs to this node lifetime, not just its part key. */
interface LabelRegistration {
  element: HTMLElement | null;
  readonly bind: LabelRef;
}

/** Readonly measured widths and stable ref callbacks for this overlay lifetime. */
interface AnnotationMeasurements<K extends string> {
  readonly widths: Readonly<ShallowRef<ReadonlyMap<K, number>>>;
  readonly bind: (key: K) => LabelRef;
}

/** Measures natural button widths independently of camera and presentation updates. */
export function useAnnotationMeasurements<K extends string>(): AnnotationMeasurements<K> {
  const widths = shallowRef<ReadonlyMap<K, number>>(new Map());
  const registrations = new Map<K, LabelRegistration>();
  let observer: ResizeObserver | null = null;
  let pendingWidths: Map<K, number> | null = null;

  // Many refs can retire in one DOM patch. Their cleanup and new measurements share one publication.
  const editWidths = (): Map<K, number> => {
    if (pendingWidths) {
      return pendingWidths;
    }
    const next = new Map(widths.value);
    pendingWidths = next;
    queueMicrotask(() => {
      if (pendingWidths !== next) {
        return;
      }
      pendingWidths = null;
      if (observer) {
        widths.value = next;
      }
    });
    return next;
  };

  const bind = (key: K): LabelRegistration['bind'] => {
    const existing = registrations.get(key);
    if (existing) {
      return existing.bind;
    }
    const registration: LabelRegistration = {
      element: null,
      bind(value) {
        if (registrations.get(key) !== registration) {
          return;
        }
        const element = value instanceof HTMLElement ? value : null;
        if (element === registration.element) {
          return;
        }
        if (registration.element) {
          observer?.unobserve(registration.element);
        }
        registration.element = element;
        // A replacement must wait for its own measurement, never reuse the retired width.
        if ((pendingWidths ?? widths.value).has(key)) {
          editWidths().delete(key);
        }
        if (element) {
          observer?.observe(element, { box: 'border-box' });
        } else {
          registrations.delete(key);
        }
      },
    };
    registrations.set(key, registration);
    return registration.bind;
  };

  onMounted(() => {
    observer = new ResizeObserver((entries) => {
      if (!observer) {
        return;
      }
      for (const entry of entries) {
        for (const [key, registration] of registrations) {
          if (registration.element === entry.target) {
            const width = entry.borderBoxSize[0]!.inlineSize;
            if (width !== (pendingWidths ?? widths.value).get(key)) {
              editWidths().set(key, width);
            }
            break;
          }
        }
      }
    });
    // Function refs run before mounted. Connect the nodes collected during the first render.
    for (const { element } of registrations.values()) {
      if (element) {
        observer.observe(element, { box: 'border-box' });
      }
    }
  });

  onBeforeUnmount(() => {
    observer?.disconnect();
    observer = null;
    pendingWidths = null;
    registrations.clear();
  });
  return { widths, bind };
}
