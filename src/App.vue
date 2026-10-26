<script vapor setup lang="ts">
import { computed, onScopeDispose, shallowRef, triggerRef, useTemplateRef, watch } from 'vue';
import { motoAssembly, motoNavigationLimits, type MotoPartKey } from './assemblies/moto';
import WorkspaceCanvas from './components/WorkspaceCanvas.vue';
import OutlineControls from './components/OutlineControls.vue';
import { Cross4Outline } from './viewer/outline/Cross4Outline';
import { SeparableDilationOutline } from './viewer/outline/SeparableDilationOutline';
import { OutlineStyle } from './viewer/outline/OutlineStyle';
import type { HighlightState, PartPointerEvent } from './viewer/contracts';

const highlights = shallowRef<HighlightState<MotoPartKey>>({ hovered: null, selected: null });
const canvas = useTemplateRef('canvas');
const interactiveParts = computed(() => motoAssembly.parts.filter((part) => part.interactive));
const outline = shallowRef<Cross4Outline | SeparableDilationOutline>(new Cross4Outline());
const outlineStyle = shallowRef(new OutlineStyle());

// Notify Vue without keeping a second copy of uniforms in form state.
watch(
  () => outline.value,
  (filter, _previous, onCleanup) => {
    onCleanup(filter.onChange(() => triggerRef(outline)));
  },
  { immediate: true, flush: 'sync' },
);
onScopeDispose(outlineStyle.value.onChange(() => triggerRef(outlineStyle)));

function getOutline() {
  return outline.value;
}

function selectOutline(kind: 'cross4' | 'dilation'): void {
  if (kind === outline.value.kind) {
    return;
  }
  const { threshold } = outline.value.parameters;
  outline.value =
    kind === 'cross4'
      ? new Cross4Outline({ threshold })
      : new SeparableDilationOutline({ threshold, radius: 3 });
}

function setThreshold(threshold: number): void {
  const filter = outline.value;
  if (filter.kind === 'dilation') {
    filter.configure({ ...filter.parameters, threshold });
  } else {
    filter.configure({ threshold });
  }
}

function setRadius(radius: number): void {
  const filter = outline.value;
  if (filter.kind === 'dilation') {
    filter.configure({ ...filter.parameters, radius });
  }
}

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
      :outline="getOutline"
      :outline-style="outlineStyle"
      @part-pointer-event="onPartPointerEvent"
    />
    <OutlineControls
      :kind="outline.kind"
      :parameters="outline.parameters"
      :color="outlineStyle.color"
      @filter-change="selectOutline"
      @threshold-change="setThreshold"
      @radius-change="setRadius"
      @color-change="outlineStyle.setColor($event)"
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

@media (max-width: 600px) {
  .parts {
    max-height: calc(50% - 18px);
  }
}
</style>
