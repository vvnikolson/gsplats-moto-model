<template>
  <div
    ref="containerRef"
    class="viewer"
    :style="{ cursor: highlights.hovered ? 'pointer' : 'grab' }"
    :data-hovered-part="highlights.hovered"
    :data-selected-part="highlights.selected"
  >
    <p v-if="loadError" class="viewer-error" role="alert">could not load the model</p>
    <slot name="overlay" :snapshot="annotationSnapshot" />
  </div>
</template>

<script setup vapor lang="ts" generic="K extends string">
import { computed, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import type { ViewerDiagnosticsOptions } from '@/engine/core/SplatViewer';
import { CanvasViewer } from '@/workspace/CanvasViewer';
import { EMPTY_ANNOTATION_SNAPSHOT } from '@/engine/contracts';
import type { OutlineFilter } from '@/engine/passes/outline/contracts';
import type { OutlineStyle } from '@/engine/passes/outline/OutlineStyle';
import type {
  AssemblyManifest,
  CameraNavigationLimits,
  HighlightState,
  AnnotationSnapshot,
  PartPointerEvent,
  UnsubscribeFn,
} from '@/engine/contracts';

/** Connects an application-owned assembly and highlight state to the viewer. */
const props = defineProps<{
  manifest: AssemblyManifest<K>;
  /** Fixed camera policy, applied when the viewer is created. */
  navigationLimits?: CameraNavigationLimits;
  /** Reads application state synchronously, without waiting for a parent render. */
  highlights: () => HighlightState<K>;
  /** Reads the selected filter; parameters notify the viewer directly. */
  outline: () => OutlineFilter;
  /** Fixed style instance, independent of the selected filter. */
  outlineStyle: OutlineStyle;
  /** Fixed diagnostic dependencies, passed through when the viewer is created. */
  diagnostics?: ViewerDiagnosticsOptions;
}>();
const emit = defineEmits<{
  partPointerEvent: [event: PartPointerEvent<K>];
}>();
defineSlots<{
  overlay(props: { snapshot: AnnotationSnapshot<K> }): unknown;
}>();

const containerRef = useTemplateRef<HTMLDivElement>('containerRef');
const highlights = computed(() => props.highlights());
const loadError = shallowRef<Error | null>(null);
const annotationSnapshot = shallowRef<AnnotationSnapshot<K>>(EMPTY_ANNOTATION_SNAPSHOT);
let viewer: CanvasViewer<K> | null = null;
let unsubscribe: UnsubscribeFn | null = null;
let unsubscribeAnnotations: UnsubscribeFn | null = null;

/** The component exposes a command, never the viewer's mutable camera or scene. */
function focusPart(key: K): void {
  viewer?.focusPart(key);
}

defineExpose({ focusPart });

onMounted(() => {
  if (!containerRef.value) {
    return;
  }
  const instance = new CanvasViewer<K>({
    container: containerRef.value,
    navigationLimits: props.navigationLimits,
    outline: props.outline(),
    outlineStyle: props.outlineStyle,
    diagnostics: props.diagnostics,
  });
  viewer = instance;
  unsubscribe = instance.onPartPointerEvent((event) => emit('partPointerEvent', event));
  unsubscribeAnnotations = instance.onAnnotations((snapshot) => {
    annotationSnapshot.value = snapshot;
  });

  watch(
    () => props.outline(),
    (filter) => instance.setOutline(filter),
    { flush: 'sync' },
  );

  // One atomic snapshot reaches the viewer before interaction.update() returns.
  watch(highlights, (state) => instance.setHighlightedParts(state), {
    flush: 'sync',
    immediate: true,
  });

  watch(
    () => props.manifest,
    async (manifest) => {
      loadError.value = null;
      try {
        await instance.loadAssembly(manifest);
      } catch (error: unknown) {
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        loadError.value = error instanceof Error ? error : new Error(String(error));
        console.error(loadError.value);
      }
    },
    { immediate: true },
  );
});

onUnmounted(() => {
  unsubscribe?.();
  unsubscribeAnnotations?.();
  void viewer?.dispose().catch((error: unknown) => console.error(error));
  viewer = null;
});
</script>

<style scoped>
.viewer {
  position: relative;
  flex: 1;
  min-height: 0;
  width: 100%;
}

.viewer :deep(canvas) {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}

.viewer-error {
  position: absolute;
  inset: 1rem;
  z-index: 4;
  height: fit-content;
  padding: 1rem;
  background: var(--bg);
  color: var(--text-h);
}
</style>
