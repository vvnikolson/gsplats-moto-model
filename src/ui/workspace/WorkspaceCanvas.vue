<script setup vapor lang="ts" generic="K extends string">
import { computed, useTemplateRef } from 'vue';
import type {
  AssemblyManifest,
  CameraNavigationLimits,
  HighlightState,
  PartPointerEvent,
} from '@/engine/index.ts';
import type { CanvasViewerFactory, ViewerDiagnostics } from '@/workspace/index.ts';
import {
  AnnotationsOverlay,
  AnnotationControls,
  AnnotationSettings,
} from '../annotations/index.ts';
import { OutlineControls } from '../outline/index.ts';
import { useCanvasViewer } from './useCanvasViewer.ts';
import { usePartInteraction } from './usePartInteraction.ts';
import { useHudViewport } from './useHudViewport.ts';

const props = defineProps<{
  manifest: AssemblyManifest<K>;
  labels: Readonly<Record<K, string>>;
  createViewer: CanvasViewerFactory;
  navigationLimits?: CameraNavigationLimits;
  diagnostics?: ViewerDiagnostics;
}>();
const container = useTemplateRef<HTMLElement>('container');
const partsPanel = useTemplateRef<HTMLElement>('partsPanel');
const outlinePanel = useTemplateRef<HTMLElement>('outlinePanel');
const host = useCanvasViewer<K>({
  container: () => container.value,
  createViewer: props.createViewer,
  manifest: () => props.manifest,
  highlights: (): HighlightState<K> => interaction.highlights.value,
  onPartPointerEvent,
  navigationLimits: props.navigationLimits,
  diagnostics: props.diagnostics,
});
const interaction = usePartInteraction<K>(host.focusPart);
const { highlights, setHover, activatePart } = interaction;
const { frame, outlines, loadError } = host;
const viewport = useHudViewport(
  () => container.value,
  () => [partsPanel.value, outlinePanel.value],
);
const interactiveParts = computed(() => props.manifest.parts.filter((part) => part.interactive));
const annotationParts = computed(() =>
  interactiveParts.value.map((part) => ({ key: part.key, label: props.labels[part.key] })),
);
const annotationSettings = new AnnotationSettings();

function onPartPointerEvent(event: PartPointerEvent<K>): void {
  if (event.type === 'hover') {
    setHover('scene', event.partKey);
  } else {
    activatePart(event.partKey);
  }
}
</script>

<template>
  <main class="workspace">
    <div
      ref="container"
      class="viewer"
      :style="{ cursor: highlights.hovered ? 'pointer' : 'grab' }"
      :data-hovered-part="highlights.hovered"
      :data-selected-part="highlights.selected"
    >
      <p v-if="loadError" class="viewer-error" role="alert">could not load the model</p>
      <AnnotationsOverlay
        :frame="frame"
        :settings="annotationSettings"
        :viewport="viewport"
        :parts="annotationParts"
        :hovered="highlights.hovered"
        :selected="highlights.selected"
        @activate="activatePart"
        @hover-change="setHover('annotation', $event)"
      />
    </div>
    <div ref="outlinePanel" class="outline-panel">
      <AnnotationControls :settings="annotationSettings" />
      <OutlineControls v-if="outlines" :controls="outlines" />
    </div>
    <nav ref="partsPanel" class="parts" aria-label="Motorcycle parts">
      <button
        v-for="part in interactiveParts"
        :key="part.key"
        type="button"
        :aria-pressed="highlights.selected === part.key"
        @pointerenter="setHover('list', part.key)"
        @pointerleave="setHover('list', null)"
        @click="activatePart(part.key)"
      >
        {{ part.key }}
      </button>
    </nav>
  </main>
</template>

<style scoped>
.workspace {
  position: relative;
  display: flex;
  width: 100%;
  height: 100dvh;
}

.parts {
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 3;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: calc(100% - 24px);
  max-width: calc(100% - 24px);
  overflow: auto;
}

.outline-panel {
  display: grid;
  gap: 8px;
  position: absolute;
  bottom: 12px;
  right: 12px;
  z-index: 3;
  width: 224px;
  max-height: calc(100% - 24px);
  overflow: auto;
}

.parts button {
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--bg);
  color: var(--text-h);
  font: 12px/1.4 var(--mono);
  text-align: left;
  cursor: pointer;
}

.parts button[aria-pressed='true'] {
  border-color: var(--accent);
  color: var(--accent);
}

.parts button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

@media (max-width: 600px) {
  .outline-panel {
    width: min(224px, calc(100% - 24px));
    max-height: calc(50% - 18px);
  }
  .parts {
    max-height: calc(50% - 18px);
  }
}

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
