<script vapor setup lang="ts">
import { computed, shallowRef, useTemplateRef } from 'vue';
import { motoAssembly, motoNavigationLimits, type MotoPartKey } from './assemblies/moto';
import WorkspaceCanvas from './components/WorkspaceCanvas.vue';
import type { HighlightState, PartPointerEvent } from './viewer/contracts';

const highlights = shallowRef<HighlightState<MotoPartKey>>({ hovered: null, selected: null });
const canvas = useTemplateRef('canvas');
const interactiveParts = computed(() => motoAssembly.parts.filter((part) => part.interactive));

function getHighlights(): HighlightState<MotoPartKey> {
  return highlights.value;
}

function onPartPointerEvent(event: PartPointerEvent<MotoPartKey>): void {
  if (event.type === 'hover') {
    highlights.value = { ...highlights.value, hovered: event.partKey };
    if (event.partKey !== null) {
      console.log(`[hover] ${event.partKey}`);
    }
  } else {
    activatePart(event.partKey);
  }
}

/** Both click sources select immediately, even when no camera transition is needed. */
function activatePart(key: MotoPartKey | null): void {
  highlights.value = { ...highlights.value, selected: key };
  if (key !== null) {
    console.log(`[click] ${key}`);
    canvas.value?.focusPart(key);
  }
}
</script>

<template>
  <main class="workspace">
    <WorkspaceCanvas
      ref="canvas"
      :manifest="motoAssembly"
      :navigation-limits="motoNavigationLimits"
      :highlights="getHighlights"
      @part-pointer-event="onPartPointerEvent"
    />
    <nav class="parts" aria-label="Motorcycle parts">
      <button
        v-for="part in interactiveParts"
        :key="part.key"
        type="button"
        :aria-pressed="highlights.selected === part.key"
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
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: calc(100% - 24px);
  max-width: calc(100% - 24px);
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
</style>
