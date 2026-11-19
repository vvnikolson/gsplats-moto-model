<script setup vapor lang="ts" generic="K extends string">
import { computed, onBeforeUnmount, useTemplateRef, watch } from 'vue';
import { PIN_CORNER_RADIUS, type SpatialPinViewport } from '@/math/index.ts';
import { AnnotationSettings } from './AnnotationSettings.ts';
import { useAnnotationPresentation } from './useAnnotationPresentation.ts';
import { useAnnotationMeasurements } from './useAnnotationMeasurements.ts';
import type { AnnotationSnapshot } from '@/engine/index.ts';

const PIN_HEIGHT = 32;
const PIN_MAX_WIDTH = 160;

/** Application-owned text and identity, in manifest order. */
interface AnnotationLabel {
  readonly key: K;
  readonly label: string;
}

const props = withDefaults(
  defineProps<{
    snapshot: AnnotationSnapshot<K>;
    /** Fixed settings owner for this overlay lifetime. */
    settings: AnnotationSettings;
    viewport: SpatialPinViewport;
    parts: readonly AnnotationLabel[];
    hovered: K | null;
    selected: K | null;
    /** Null or omitted admits every part; membership never bypasses geometry eligibility. */
    allowedParts?: readonly K[] | null;
    /** Defaults to true; applies to both depth and occlusion blur. */
    blurEnabled?: boolean;
    /** Passive labels keep their placement and let pointer input reach the canvas. */
    interactive?: boolean;
  }>(),
  { blurEnabled: true, interactive: true },
);
const emit = defineEmits<{
  activate: [key: K];
  hoverChange: [key: K | null];
}>();
const overlay = useTemplateRef<HTMLDivElement>('overlay');
const { widths, bind: measureLabel } = useAnnotationMeasurements<K>();
let pointerPart: K | null = null;

const sizes = computed(() =>
  props.parts.flatMap((part) => {
    const width = widths.value.get(part.key);
    return width === undefined ? [] : [{ partKey: part.key, width, height: PIN_HEIGHT }];
  }),
);
const presentation = useAnnotationPresentation({
  settings: props.settings,
  snapshot: () => props.snapshot,
  viewport: () => props.viewport,
  sizes: () => sizes.value,
  selected: () => props.selected,
  allowedParts: () => props.allowedParts ?? null,
  blurEnabled: () => props.blurEnabled ?? true,
});
const labels = computed(() => new Map(props.parts.map((part) => [part.key, part.label])));

// A new source or a passive overlay retires the current button's hover and focus.
watch(
  [() => presentation.value.sourceId, () => props.interactive],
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
  presentation,
  ({ pins: current }) => {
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

/** The old source's button may still be attached between publication and the keyed DOM patch. */
function ownsEvent(event: Event): boolean {
  return (
    event.currentTarget instanceof HTMLButtonElement &&
    overlay.value?.contains(event.currentTarget) === true &&
    event.currentTarget.dataset.source === presentation.value.sourceId
  );
}

/** Frame DTOs are replaceable; part identity and current eligibility decide interaction. */
function isInteractive(event: Event, key: K): boolean {
  return (
    props.interactive &&
    ownsEvent(event) &&
    presentation.value.pins.some((pin) => pin.partKey === key && pin.interactive)
  );
}

function setHovered(key: K | null): void {
  if (key !== pointerPart) {
    pointerPart = key;
    emit('hoverChange', key);
  }
}

function leave(event: PointerEvent, key: K): void {
  if (ownsEvent(event) && pointerPart === key) {
    setHovered(null);
  }
}

onBeforeUnmount(() => {
  setHovered(null);
});
</script>

<template>
  <div
    ref="overlay"
    class="part-annotations"
    role="group"
    aria-label="Part annotations"
    :style="{
      '--pin-max-width': `${PIN_MAX_WIDTH}px`,
      '--pin-height': `${PIN_HEIGHT}px`,
      '--pin-corner-radius': `${PIN_CORNER_RADIUS}px`,
    }"
  >
    <!-- Real buttons keep text defaults and font metrics identical to the displayed labels. -->
    <div class="pin-measurements" aria-hidden="true" inert>
      <button
        type="button"
        disabled
        v-for="part in parts"
        :key="part.key"
        :ref="measureLabel(part.key)"
        class="part-annotation"
        :data-measure-part="part.key"
      >
        {{ part.label }}
      </button>
    </div>
    <div
      v-for="item in presentation.pins"
      :key="`${presentation.sourceId}:${item.partKey}`"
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
          :data-source="presentation.sourceId"
          :style="{ width: `${item.width}px` }"
          :class="{ 'is-hovered': hovered === item.partKey }"
          :aria-pressed="selected === item.partKey"
          :disabled="!interactive || !item.interactive"
          :title="labels.get(item.partKey) ?? item.partKey"
          @pointerenter="isInteractive($event, item.partKey) && setHovered(item.partKey)"
          @pointerleave="leave($event, item.partKey)"
          @click="isInteractive($event, item.partKey) && emit('activate', item.partKey)"
        >
          {{ labels.get(item.partKey) ?? item.partKey }}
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
