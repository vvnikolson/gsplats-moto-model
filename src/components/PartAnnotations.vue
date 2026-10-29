<script setup vapor lang="ts" generic="K extends string">
import { onBeforeUnmount, shallowRef, watch } from 'vue';
import {
  CALLOUT_HEIGHT,
  CalloutLayout,
  calloutLeaderPoints,
  type CalloutLayoutViewport,
  type CalloutPlacement,
} from '@/annotations/calloutLayout';
import type { PartAnnotation } from '@/viewer/contracts';

/** UI text stays outside the renderer and follows the manifest's order. */
interface AnnotationLabel {
  readonly key: K;
  readonly label: string;
}

/** Complete observation plus UI-owned space; highlights affect styling only. */
const props = defineProps<{
  annotations: readonly PartAnnotation<K>[];
  parts: readonly AnnotationLabel[];
  viewport: CalloutLayoutViewport;
  hovered: K | null;
  selected: K | null;
}>();
const emit = defineEmits<{
  activate: [key: K];
  hoverChange: [key: K | null];
}>();
const placements = shallowRef<readonly CalloutPlacement<K>[]>([]);
let labels: readonly AnnotationLabel[] | null = null;
let layout: CalloutLayout<K> | null = null;
let pointerPart: K | null = null;

function setHovered(key: K | null): void {
  if (key !== pointerPart) {
    pointerPart = key;
    emit('hoverChange', key);
  }
}

function leave(key: K): void {
  if (pointerPart === key) {
    setHovered(null);
  }
}

function labelFor(key: K): string {
  return props.parts.find((part) => part.key === key)?.label ?? key;
}

watch(
  [() => props.annotations, () => props.viewport, () => props.parts],
  () => {
    if (labels !== props.parts || !layout) {
      labels = props.parts;
      layout = new CalloutLayout(labels.map((part) => part.key));
    }
    placements.value = layout.update(props.annotations, props.viewport);
    // Removing a hovered button does not reliably deliver pointerleave.
    if (
      pointerPart !== null &&
      !placements.value.some((placement) => placement.partKey === pointerPart)
    ) {
      setHovered(null);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => setHovered(null));
</script>

<template>
  <div class="part-annotations" role="group" aria-label="Visible motorcycle parts">
    <svg
      aria-hidden="true"
      class="leaders"
      :viewBox="`0 0 ${Math.max(1, viewport.width)} ${Math.max(1, viewport.height)}`"
    >
      <polyline
        v-for="placement in placements"
        :key="placement.partKey"
        :points="calloutLeaderPoints(placement)"
      />
    </svg>
    <button
      v-for="placement in placements"
      :key="placement.partKey"
      type="button"
      class="part-annotation"
      :class="{ 'is-hovered': hovered === placement.partKey }"
      :data-part="placement.partKey"
      :data-side="placement.side"
      :aria-pressed="selected === placement.partKey"
      :title="labelFor(placement.partKey)"
      :style="{
        transform: `translate(${placement.x}px, ${placement.y}px)`,
        width: `${placement.width}px`,
        height: `${CALLOUT_HEIGHT}px`,
      }"
      @pointerenter="setHovered(placement.partKey)"
      @pointerleave="leave(placement.partKey)"
      @click="emit('activate', placement.partKey)"
    >
      {{ labelFor(placement.partKey) }}
    </button>
  </div>
</template>

<style scoped>
.part-annotations {
  position: absolute;
  inset: 0;
  z-index: 2;
  overflow: hidden;
  pointer-events: none;
}
.leaders {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.5;
}
.part-annotation {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  padding: 5px 8px;
  border: 0;
  background: var(--bg);
  color: var(--accent);
  font: 12px/20px var(--sans);
  text-align: left;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  cursor: pointer;
  pointer-events: auto;
}
.part-annotation[data-side='right'] {
  text-align: right;
}
.part-annotation.is-hovered,
.part-annotation[aria-pressed='true'] {
  color: var(--text-h);
}
.part-annotation:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
</style>
