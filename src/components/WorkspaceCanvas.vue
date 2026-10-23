<template>
  <div
    ref="containerRef"
    class="viewer"
    :style="{ cursor: highlights.hovered ? 'pointer' : 'grab' }"
    :data-hovered-part="highlights.hovered"
    :data-selected-part="highlights.selected"
  >
    <p v-if="loadError" class="viewer-error" role="alert">could not load the model</p>
  </div>
</template>

<script setup vapor lang="ts">
import { onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import { motoAssembly } from '@/assemblies/moto';
import { SplatViewer } from '@/viewer/SplatViewer';
import type { HighlightState, UnsubscribeFn } from '@/viewer/contracts';

const containerRef = useTemplateRef<HTMLDivElement>('containerRef');
const highlights = shallowRef<HighlightState>({ hovered: null, selected: null });
const loadError = shallowRef<Error | null>(null);
let viewer: SplatViewer | null = null;
let unsubscribe: UnsubscribeFn | null = null;

// Hover and selection always cross the viewer boundary as one snapshot.
watch(highlights, (state) => viewer?.setHighlightedParts(state), { flush: 'sync' });

onMounted(async () => {
  if (!containerRef.value) {
    return;
  }
  const instance = new SplatViewer({ container: containerRef.value });
  viewer = instance;
  unsubscribe = instance.onPartPointerEvent((event) => {
    highlights.value =
      event.type === 'hover'
        ? { ...highlights.value, hovered: event.partKey }
        : { ...highlights.value, selected: event.partKey };
  });

  try {
    await instance.loadAssembly(motoAssembly);
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return;
    }
    loadError.value = error instanceof Error ? error : new Error(String(error));
    console.error(loadError.value);
  }
});

onUnmounted(() => {
  unsubscribe?.();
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

.viewer-error {
  position: absolute;
  inset: 1rem;
  z-index: 1;
  height: fit-content;
  padding: 1rem;
  background: var(--bg);
  color: var(--text-h);
}
</style>
