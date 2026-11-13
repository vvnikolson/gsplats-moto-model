import { computed, onMounted, onScopeDispose, shallowRef, watch, type WatchStopHandle } from 'vue';
import { EMPTY_ANNOTATION_SNAPSHOT } from '@/engine/index.ts';
import type {
  AnnotationSnapshot,
  AssemblyManifest,
  CameraNavigationLimits,
  HighlightState,
  OutlineControls,
  UnsubscribeFn,
} from '@/engine/index.ts';
import type {
  CanvasViewerFactory,
  CanvasViewerPort,
  ViewerDiagnostics,
} from '@/workspace/index.ts';

/** Fixed host dependencies plus reactive application inputs. No renderer enters this boundary. */
export interface CanvasViewerBinding<K extends string> {
  readonly container: () => HTMLElement | null;
  readonly createViewer: CanvasViewerFactory;
  readonly manifest: () => AssemblyManifest<K>;
  readonly navigationLimits?: CameraNavigationLimits;
  readonly diagnostics?: ViewerDiagnostics;
  /** Attaches workspace tools to the viewer and returns their teardown. */
  readonly mountTools: (outlines: OutlineControls) => UnsubscribeFn;
}

/** One selection and independent hover sources, replaced together on each interaction. */
interface PartInteraction<K extends string> {
  readonly selected: K | null;
  /** Leaving a label restores list hover, then scene hover, without losing either source. */
  readonly hover: Readonly<Record<'scene' | 'list' | 'annotation', K | null>>;
}

/** Owns the mounted host, application interaction state and their subscriptions. */
export function useCanvasViewer<K extends string>(options: CanvasViewerBinding<K>) {
  const state = shallowRef<PartInteraction<K>>({
    selected: null,
    hover: { scene: null, list: null, annotation: null },
  });
  const highlights = computed<HighlightState<K>>(() => ({
    hovered: state.value.hover.annotation ?? state.value.hover.list ?? state.value.hover.scene,
    selected: state.value.selected,
  }));
  const snapshot = shallowRef<AnnotationSnapshot<K>>(EMPTY_ANNOTATION_SNAPSHOT);
  const loadError = shallowRef<Error | null>(null);
  const subscriptions: UnsubscribeFn[] = [];
  let stopLoading: WatchStopHandle | undefined;
  let viewer: CanvasViewerPort<K> | null = null;

  function commit(next: PartInteraction<K>): void {
    state.value = next;
    // Pointer callbacks run inside a frame. Both GPU channels must change before it draws.
    viewer?.setHighlightedParts(highlights.value);
  }

  function setHover(source: keyof PartInteraction<K>['hover'], key: K | null): void {
    if (state.value.hover[source] === key) {
      return;
    }
    commit({ ...state.value, hover: { ...state.value.hover, [source]: key } });
  }

  function activatePart(key: K | null): void {
    commit({ ...state.value, selected: key });
    // A repeated activation must still focus the part, even when selection is unchanged.
    if (key !== null) {
      viewer?.focusPart(key);
    }
  }

  onMounted(() => {
    const container = options.container();
    if (!container) {
      return;
    }
    const instance = options.createViewer<K>({
      container,
      navigationLimits: options.navigationLimits,
      diagnostics: options.diagnostics,
    });
    viewer = instance;
    subscriptions.push(options.mountTools(instance.outlines));
    subscriptions.push(
      instance.onPartPointerEvent((event) => {
        if (event.type === 'hover') {
          setHover('scene', event.partKey);
        } else {
          activatePart(event.partKey);
        }
      }),
    );
    subscriptions.push(
      instance.onAnnotations((value) => {
        snapshot.value = value;
      }),
    );
    instance.setHighlightedParts(highlights.value);
    stopLoading = watch(
      options.manifest,
      async (manifest, _previous, onCleanup) => {
        const lifetime = new AbortController();
        onCleanup(() => lifetime.abort());
        loadError.value = null;
        try {
          await instance.loadAssembly(manifest);
        } catch (error: unknown) {
          if (lifetime.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
            return;
          }
          loadError.value = error instanceof Error ? error : new Error(String(error));
          console.error(error);
        }
      },
      { immediate: true },
    );
  });
  onScopeDispose(() => {
    stopLoading?.();
    for (const unsubscribe of subscriptions) {
      unsubscribe();
    }
    void viewer?.dispose().catch(console.error);
    viewer = null;
  });
  return { snapshot, loadError, highlights, setHover, activatePart };
}
