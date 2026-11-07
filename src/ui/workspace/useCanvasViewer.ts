import { onMounted, onScopeDispose, shallowRef, watch, type WatchStopHandle } from 'vue';
import { EMPTY_ANNOTATION_SNAPSHOT } from '@/engine/index.ts';
import type {
  AnnotationFrame,
  AssemblyManifest,
  CameraNavigationLimits,
  HighlightState,
  OutlineControls,
  PartPointerEvent,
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
  readonly highlights: () => HighlightState<K>;
  readonly onPartPointerEvent: (event: PartPointerEvent<K>) => void;
  readonly navigationLimits?: CameraNavigationLimits;
  readonly diagnostics?: ViewerDiagnostics;
  /** Attaches workspace tools to the viewer and returns their teardown. */
  readonly mountTools: (outlines: OutlineControls) => UnsubscribeFn;
}

/** Owns the mounted host, its subscriptions and the synchronous highlight bridge. */
export function useCanvasViewer<K extends string>(options: CanvasViewerBinding<K>) {
  const frame = shallowRef<AnnotationFrame<K>>(
    Object.freeze({ timeMs: 0, snapshot: EMPTY_ANNOTATION_SNAPSHOT }),
  );
  const loadError = shallowRef<Error | null>(null);
  const subscriptions: UnsubscribeFn[] = [];
  const watches: WatchStopHandle[] = [];
  let viewer: CanvasViewerPort<K> | null = null;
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
    subscriptions.push(instance.onPartPointerEvent(options.onPartPointerEvent));
    subscriptions.push(
      instance.onAnnotations((value) => {
        frame.value = value;
      }),
    );
    // Picking subscribers must update both channels before the current draw continues.
    watches.push(
      watch(options.highlights, (state) => instance.setHighlightedParts(state), {
        flush: 'sync',
        immediate: true,
      }),
    );
    watches.push(
      watch(
        options.manifest,
        async (manifest, _previous, onCleanup) => {
          const lifetime = new AbortController();
          onCleanup(() => lifetime.abort());
          loadError.value = null;
          try {
            await instance.loadAssembly(manifest);
          } catch (error: unknown) {
            if (
              lifetime.signal.aborted ||
              (error instanceof Error && error.name === 'AbortError')
            ) {
              return;
            }
            loadError.value = error instanceof Error ? error : new Error(String(error));
            console.error(error);
          }
        },
        { immediate: true },
      ),
    );
  });
  onScopeDispose(() => {
    for (const stop of watches) {
      stop();
    }
    for (const unsubscribe of subscriptions) {
      unsubscribe();
    }
    void viewer?.dispose().catch(console.error);
    viewer = null;
  });
  return { frame, loadError, focusPart: (key: K) => viewer?.focusPart(key) };
}
