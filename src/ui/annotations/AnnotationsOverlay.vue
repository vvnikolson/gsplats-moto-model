<script setup vapor lang="ts" generic="K extends string">
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import { PIN_CORNER_RADIUS, type SpatialPinViewport } from '@/math/index.ts';
import { AnnotationSettings } from '@/ui/annotations/AnnotationSettings';
import { useAnnotationPresentation } from '@/ui/annotations/useAnnotationPresentation';
import type { AnnotationFrame } from '@/engine/index.ts';

const PIN_HEIGHT = 32;
const PIN_MAX_WIDTH = 160;

/** Application-owned text and identity, in manifest order. */
interface AnnotationLabel {
  readonly key: K;
  readonly label: string;
}

const props = defineProps<{
  frame: AnnotationFrame<K>;
  /** Fixed settings owner for this overlay lifetime. */
  settings: AnnotationSettings;
  viewport: SpatialPinViewport;
  parts: readonly AnnotationLabel[];
  hovered: K | null;
  selected: K | null;
}>();
const emit = defineEmits<{
  activate: [key: K];
  hoverChange: [key: K | null];
}>();
const overlay = useTemplateRef<HTMLDivElement>('overlay');
const widths = shallowRef<ReadonlyMap<K, number>>(new Map());
const measured = new Set<HTMLElement>();
let observer: ResizeObserver | null = null;
let pointerPart: K | null = null;

const sizes = computed(() =>
  props.parts.flatMap((part) => {
    const width = widths.value.get(part.key);
    return width === undefined ? [] : [{ partKey: part.key, width, height: PIN_HEIGHT }];
  }),
);
const pins = useAnnotationPresentation({
  settings: props.settings,
  frame: () => props.frame,
  viewport: () => props.viewport,
  sizes: () => sizes.value,
  selected: () => props.selected,
});
const labels = computed(() => new Map(props.parts.map((part) => [part.key, part.label])));
const items = computed(() =>
  pins.value.map((pin) => ({
    ...pin,
    sourceId: props.frame.snapshot.sourceId,
    label: labels.value.get(pin.partKey) ?? pin.partKey,
  })),
);

// Source identity ends hover and focus even when the new asset reuses part and region keys.
watch(
  () => props.frame.snapshot.sourceId,
  () => {
    setHovered(null);
    const focused = document.activeElement;
    if (focused instanceof HTMLButtonElement && overlay.value?.contains(focused)) {
      focused.blur();
    }
  },
  { flush: 'sync' },
);

watch(
  pins,
  (current) => {
    if (
      pointerPart !== null &&
      !current.some((pin) => pin.partKey === pointerPart && pin.interactive)
    ) {
      setHovered(null);
    }
    const focused = document.activeElement;
    if (
      focused instanceof HTMLButtonElement &&
      overlay.value?.contains(focused) &&
      !current.some((pin) => pin.partKey === focused.dataset.part && pin.interactive)
    ) {
      focused.blur();
    }
  },
  { flush: 'post' },
);

/** A queued event from a retired keyed node must consult the current presentation. */
function isInteractive(sourceId: string | null, key: K, regionId: number): boolean {
  return (
    sourceId === props.frame.snapshot.sourceId &&
    pins.value.some((pin) => pin.partKey === key && pin.regionId === regionId && pin.interactive)
  );
}

function setHovered(key: K | null): void {
  if (key !== pointerPart) {
    pointerPart = key;
    emit('hoverChange', key);
  }
}

function leave(sourceId: string | null, key: K): void {
  if (sourceId === props.frame.snapshot.sourceId && pointerPart === key) {
    setHovered(null);
  }
}

/** Measure all labels, even those not admitted. Use real buttons: native text defaults can differ from spans. */
function observeLabels(): void {
  const current = new Set(
    overlay.value?.querySelectorAll<HTMLElement>('[data-measure-part]') ?? [],
  );
  for (const element of measured) {
    if (!current.has(element)) {
      observer?.unobserve(element);
      measured.delete(element);
    }
  }
  for (const element of current) {
    if (!measured.has(element)) {
      measured.add(element);
      observer?.observe(element, { box: 'border-box' });
    }
  }
  const retained = new Map(
    [...widths.value].filter(([key]) => props.parts.some((part) => part.key === key)),
  );
  if (retained.size !== widths.value.size) {
    widths.value = retained;
  }
}

watch(() => props.parts, observeLabels, { flush: 'post' });

onMounted(() => {
  observer = new ResizeObserver((entries) => {
    const next = new Map(widths.value);
    let changed = false;
    for (const entry of entries) {
      if (entry.target instanceof HTMLElement && measured.has(entry.target)) {
        const key = entry.target.dataset.measurePart as K;
        const width = entry.borderBoxSize[0]!.inlineSize;
        if (width !== next.get(key)) {
          next.set(key, width);
          changed = true;
        }
      }
    }
    if (changed) {
      widths.value = next;
    }
  });
  observeLabels();
});

onBeforeUnmount(() => {
  observer?.disconnect();
  measured.clear();
  setHovered(null);
});
</script>

<template>
  <div
    ref="overlay"
    class="part-annotations"
    role="group"
    aria-label="Motorcycle parts"
    :style="{
      '--pin-max-width': `${PIN_MAX_WIDTH}px`,
      '--pin-height': `${PIN_HEIGHT}px`,
      '--pin-corner-radius': `${PIN_CORNER_RADIUS}px`,
    }"
  >
    <div class="pin-measurements" aria-hidden="true" inert>
      <button
        type="button"
        disabled
        v-for="part in parts"
        :key="part.key"
        class="part-annotation"
        :data-measure-part="part.key"
      >
        {{ part.label }}
      </button>
    </div>
    <div
      v-for="item in items"
      :key="`${item.sourceId}:${item.partKey}:${item.regionId}`"
      class="spatial-pin"
      :data-part="item.partKey"
      :data-region="item.regionId"
      :style="{
        transform: `translate(${item.anchorX}px, ${item.anchorY}px)`,
        zIndex: item.zIndex,
        opacity: item.opacity,
        filter: `blur(${item.blur}px)`,
      }"
    >
      <svg aria-hidden="true" class="pin-leader" width="1" height="1">
        <line x1="0" y1="0" :x2="item.leaderX" :y2="item.leaderY" />
        <circle cx="0" cy="0" r="2.5" />
      </svg>
      <div
        class="pin-offset"
        :style="{
          transform: `translate(${item.offsetX}px, ${item.offsetY}px) scale(${item.scale})`,
        }"
      >
        <button
          type="button"
          class="part-annotation"
          :data-part="item.partKey"
          :style="{ width: `${item.width}px` }"
          :class="{ 'is-hovered': hovered === item.partKey }"
          :aria-pressed="selected === item.partKey"
          :disabled="!item.interactive"
          :title="item.label"
          @pointerenter="
            isInteractive(item.sourceId, item.partKey, item.regionId) && setHovered(item.partKey)
          "
          @pointerleave="leave(item.sourceId, item.partKey)"
          @click="
            isInteractive(item.sourceId, item.partKey, item.regionId) &&
            emit('activate', item.partKey)
          "
        >
          {{ item.label }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.part-annotations {
  position: absolute;
  inset: 0;
  z-index: 2;
  overflow: hidden;
  isolation: isolate;
  pointer-events: none;
}
.pin-measurements {
  position: absolute;
  visibility: hidden;
}
.spatial-pin,
.pin-leader,
.pin-offset {
  position: absolute;
  top: 0;
  left: 0;
}
.pin-leader {
  overflow: visible;
  fill: var(--accent);
  stroke: var(--accent);
  stroke-width: 1.5;
}
.pin-offset {
  width: max-content;
  transform-origin: 0 0;
}
.part-annotation {
  display: block;
  box-sizing: border-box;
  width: max-content;
  max-width: var(--pin-max-width);
  height: var(--pin-height);
  padding: 5px 8px;
  border: 0;
  border-radius: var(--pin-corner-radius);
  background: var(--bg);
  color: var(--accent);
  font: 12px/20px var(--sans);
  text-align: center;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
button.part-annotation {
  cursor: pointer;
  pointer-events: auto;
  transform: translate(-50%, -50%);
}
.part-annotation:disabled {
  pointer-events: none;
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
