import type {
  AnnotationFrame,
  OutlineControl,
  OutlineControls,
  OutlineKind,
  ParameterDescriptors,
  PartPointerEvent,
} from '../src/engine/index.ts';
import { EMPTY_ANNOTATION_SNAPSHOT } from '../src/engine/index.ts';
import type { CanvasViewerFactory, CanvasViewerPort } from '../src/workspace/index.ts';

/** A numeric control double. It has no graphics constructor or GPU build method. */
function control<K extends OutlineKind, P extends object>(
  kind: K,
  initial: P,
  descriptors: ParameterDescriptors<P> | ((parameters: Readonly<P>) => ParameterDescriptors<P>),
): OutlineControl<K, P> {
  let parameters = Object.freeze({ ...initial });
  const listeners = new Set<() => void>();
  return Object.freeze({
    kind,
    get parameters() {
      return parameters;
    },
    get parameterDescriptors() {
      return typeof descriptors === 'function' ? descriptors(parameters) : descriptors;
    },
    configure(value) {
      parameters = Object.freeze({ ...value });
      for (const listener of listeners) {
        listener();
      }
    },
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } satisfies OutlineControl<K, P>);
}

/** A host double implementing only public contracts, suitable for isolated UI layout. */
export function fakeHost() {
  const focused: string[] = [];
  let disposals = 0;
  let send: (event: PartPointerEvent<string>) => void = () => {};
  const createViewer: CanvasViewerFactory = <K extends string>(): CanvasViewerPort<K> => {
    let frame: AnnotationFrame<K> = { timeMs: 0, snapshot: EMPTY_ANNOTATION_SNAPSHOT };
    const observations = new Set<(value: AnnotationFrame<K>) => void>();
    const selectionListeners = new Set<() => void>();
    const appearanceListeners = new Set<() => void>();
    let selected: OutlineKind = 'cross4';
    let color = '#00ffff',
      hiddenOpacity = 0.35;
    const outlines: OutlineControls = {
      get selected() {
        return selected;
      },
      // Deliberately differ from production limits so browser checks catch UI hardcoding.
      cross4: control('cross4', { threshold: 0.55 }, ({ threshold }) => ({
        threshold:
          threshold > 1
            ? { min: 2, max: 3, step: 0.025, default: 2.5 }
            : { min: 0.1, max: 0.9, step: 0.025, default: 0.55 },
      })),
      dilation: control(
        'dilation',
        { threshold: 0.55, radius: 3 },
        {
          threshold: { min: 0.1, max: 0.9, step: 0.025, default: 0.55 },
          radius: { min: 2, max: 6, step: 2, default: 3 },
        },
      ),
      pyramid: control(
        'pyramid-dog',
        {
          maskSmoothing: 1,
          thresholdLow: 0.35,
          thresholdHigh: 0.6,
          coreRadius: 1.2,
          coreGain: 4,
          nearWeight: 1,
          farWeight: 0.5,
        },
        {
          maskSmoothing: { min: 0, max: 1, step: 0.05, default: 1 },
          thresholdLow: { min: 0, max: 1, step: 0.01, default: 0.35 },
          thresholdHigh: { min: 0, max: 1, step: 0.01, default: 0.6 },
          coreRadius: { min: 0.5, max: 1.5, step: 0.05, default: 1.2 },
          coreGain: { min: 0, max: 8, step: 0.1, default: 4 },
          nearWeight: { min: 0, max: 4, step: 0.05, default: 1 },
          farWeight: { min: 0, max: 4, step: 0.05, default: 0.5 },
        },
      ),
      appearance: {
        get color() {
          return color;
        },
        get hiddenOpacity() {
          return hiddenOpacity;
        },
        setColor(value) {
          color = value;
          for (const listener of appearanceListeners) {
            listener();
          }
        },
        setHiddenOpacity(value) {
          hiddenOpacity = value;
          for (const listener of appearanceListeners) {
            listener();
          }
        },
        onChange(listener) {
          appearanceListeners.add(listener);
          return () => {
            appearanceListeners.delete(listener);
          };
        },
      },
      select(kind) {
        selected = kind;
        for (const listener of selectionListeners) {
          listener();
        }
      },
      onSelectionChange(listener) {
        selectionListeners.add(listener);
        return () => {
          selectionListeners.delete(listener);
        };
      },
    };
    return {
      outlines,
      async init() {},
      async loadAssembly(manifest) {
        frame = Object.freeze({
          timeMs: Number(document.timeline.currentTime ?? performance.now()),
          snapshot: Object.freeze({
            sourceId: 'fake',
            modelCenter: Object.freeze({ x: 0.5, y: 0.5 }),
            coverage: Object.freeze([]),
            parts: Object.freeze(
              manifest.parts
                .filter((part) => part.interactive)
                .map((part, index) =>
                  Object.freeze({
                    partKey: part.key,
                    regions: Object.freeze([
                      Object.freeze({
                        regionId: 0,
                        u: 0.4 + index * 0.2,
                        v: 0.45,
                        depth: 0.2,
                        cameraDistance: 2,
                        visibility: 1,
                      }),
                    ]),
                  }),
                ),
            ),
          }),
        });
        for (const listener of observations) {
          listener(frame);
        }
      },
      setHighlightedParts() {},
      focusPart(key) {
        focused.push(key);
      },
      onAnnotations(listener) {
        observations.add(listener);
        listener(frame);
        return () => {
          observations.delete(listener);
        };
      },
      onPartPointerEvent(listener) {
        send = (event) => listener(event as PartPointerEvent<K>);
        return () => {
          send = () => {};
        };
      },
      async dispose() {
        disposals++;
        observations.clear();
      },
    };
  };
  return {
    createViewer,
    focused,
    emit: (event: PartPointerEvent<string>) => send(event),
    get disposals() {
      return disposals;
    },
  };
}
