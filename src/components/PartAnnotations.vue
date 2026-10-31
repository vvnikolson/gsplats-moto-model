<script setup vapor lang="ts" generic="K extends string">
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import {
  layoutSpatialPins,
  PIN_HEIGHT,
  PIN_MAX_WIDTH,
  PIN_MIN_OCCLUSION_SCALE,
  type SpatialPinViewport,
} from '@/annotations/spatialPinLayout';
import type { PartAnnotation } from '@/viewer/contracts';

/** Text and identity stay with the application, in manifest order. */
interface AnnotationLabel {
  readonly key: K;
  readonly label: string;
}

/** Browser measurements are the only UI-owned geometry state. */
interface PinMeasurements {
  readonly viewport: SpatialPinViewport;
  readonly widths: ReadonlyMap<K, number>;
}

const props = defineProps<{
  annotations: readonly PartAnnotation<K>[];
  parts: readonly AnnotationLabel[];
  hovered: K | null;
  selected: K | null;
}>();
const emit = defineEmits<{
  activate: [key: K];
  hoverChange: [key: K | null];
}>();
const overlay = useTemplateRef<HTMLDivElement>('overlay');
const measurements = shallowRef<PinMeasurements>({
  viewport: { width: 0, height: 0 },
  widths: new Map(),
});
const buttons = new Set<HTMLButtonElement>();
let observer: ResizeObserver | null = null;
let pointerPart: K | null = null;

const pins = computed(() => {
  const labels = new Map(props.parts.map((part) => [part.key, part.label]));
  const observations = new Map(props.annotations.map((part) => [part.partKey, part]));
  const sizes = props.parts.map((part) => ({
    partKey: part.key,
    width: measurements.value.widths.get(part.key) ?? PIN_MAX_WIDTH,
    height: PIN_HEIGHT,
  }));
  return layoutSpatialPins(props.annotations, sizes, measurements.value.viewport).map(
    (placement) => {
      const visibility = observations.get(placement.partKey)!.visibility;
      return {
        ...placement,
        label: labels.get(placement.partKey)!,
        visibility,
        interactive: visibility >= 0.35 && placement.inViewport,
      };
    },
  );
});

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

/** Observe membership changes only; camera frames never read layout from the DOM. */
function observeButtons(): void {
  const current = new Set(
    overlay.value?.querySelectorAll<HTMLButtonElement>('button[data-part]') ?? [],
  );
  for (const button of buttons) {
    if (!current.has(button)) {
      observer?.unobserve(button);
      buttons.delete(button);
    }
  }
  for (const button of current) {
    if (!buttons.has(button)) {
      buttons.add(button);
      observer?.observe(button, { box: 'border-box' });
    }
  }
}

watch(
  () => props.parts,
  () => {
    const widths = new Map(
      [...measurements.value.widths].filter(([key]) =>
        props.parts.some((part) => part.key === key),
      ),
    );
    if (widths.size !== measurements.value.widths.size) {
      measurements.value = { ...measurements.value, widths };
    }
  },
  { flush: 'post' },
);

watch(
  pins,
  (current, previous) => {
    // Compare existing arrays; camera-only frames need no DOM query or key allocation.
    for (let index = 0; index < Math.max(current.length, previous.length); index++) {
      if (current[index]?.partKey !== previous[index]?.partKey) {
        observeButtons();
        break;
      }
    }
    // Disabled nodes remain mounted for optical transitions, so pointerleave is insufficient.
    if (
      pointerPart !== null &&
      !current.some((pin) => pin.partKey === pointerPart && pin.interactive)
    ) {
      setHovered(null);
    }
    const focused = document.activeElement;
    if (
      focused instanceof HTMLButtonElement &&
      buttons.has(focused) &&
      !current.some((pin) => pin.partKey === focused.dataset.part && pin.interactive)
    ) {
      focused.blur();
    }
  },
  { flush: 'post' },
);

onMounted(() => {
  observer = new ResizeObserver((entries) => {
    let viewport = measurements.value.viewport;
    const widths = new Map(measurements.value.widths);
    for (const entry of entries) {
      if (entry.target === overlay.value) {
        // Match canvas sizing: clientWidth rounds fractional CSS layout in the viewer too.
        viewport = { width: entry.target.clientWidth, height: entry.target.clientHeight };
      } else if (entry.target instanceof HTMLButtonElement && buttons.has(entry.target)) {
        // Border-box size excludes CSS transforms, including the optical scale transition.
        widths.set(entry.target.dataset.part as K, entry.borderBoxSize[0]!.inlineSize);
      }
    }
    measurements.value = { viewport, widths };
  });
  if (overlay.value) {
    observer.observe(overlay.value);
  }
  observeButtons();
});

onBeforeUnmount(() => {
  observer?.disconnect();
  buttons.clear();
  setHovered(null);
});
</script>

<template>
  <div ref="overlay" class="part-annotations" role="group" aria-label="Motorcycle parts">
    <div
      v-for="pin in pins"
      :key="pin.partKey"
      class="spatial-pin"
      :data-part="pin.partKey"
      :style="{
        transform: `translate(${pin.anchorX}px, ${pin.anchorY}px)`,
        zIndex: pin.zIndex,
        opacity: pin.visibility,
        filter: `blur(${4 * (1 - pin.visibility) ** 2}px)`,
      }"
    >
      <svg aria-hidden="true" class="pin-leader" width="1" height="1">
        <line x1="0" y1="0" :x2="pin.offsetX" :y2="pin.offsetY" />
        <circle cx="0" cy="0" r="2.5" />
      </svg>
      <div
        class="pin-offset"
        :style="{
          transform: `translate(${pin.offsetX}px, ${pin.offsetY}px) scale(${pin.depthScale})`,
        }"
      >
        <div
          class="pin-optics"
          :style="{
            transform: `scale(${PIN_MIN_OCCLUSION_SCALE + (1 - PIN_MIN_OCCLUSION_SCALE) * pin.visibility})`,
          }"
        >
          <button
            type="button"
            class="part-annotation"
            :data-part="pin.partKey"
            :class="{ 'is-hovered': hovered === pin.partKey }"
            :aria-pressed="selected === pin.partKey"
            :disabled="!pin.interactive"
            :title="pin.label"
            :style="{ pointerEvents: pin.interactive ? 'auto' : 'none' }"
            @pointerenter="pin.interactive && setHovered(pin.partKey)"
            @pointerleave="leave(pin.partKey)"
            @click="pin.interactive && emit('activate', pin.partKey)"
          >
            {{ pin.label }}
          </button>
        </div>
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
.spatial-pin {
  position: absolute;
  top: 0;
  left: 0;
  transition:
    opacity 100ms linear,
    filter 100ms linear;
}
.pin-leader {
  position: absolute;
  top: 0;
  left: 0;
  overflow: visible;
  fill: var(--accent);
  stroke: var(--accent);
  stroke-width: 1.5;
}
.pin-offset {
  position: absolute;
  top: 0;
  left: 0;
  width: max-content;
  transform-origin: 0 0;
}
.pin-optics {
  width: max-content;
  transform-origin: 0 0;
  transition: transform 100ms linear;
}
.part-annotation {
  display: block;
  box-sizing: border-box;
  width: max-content;
  max-width: 160px;
  height: 32px;
  padding: 5px 8px;
  border: 0;
  border-radius: 6px;
  background: var(--bg);
  color: var(--accent);
  font: 12px/20px var(--sans);
  text-align: center;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  cursor: pointer;
  transform: translate(-50%, -50%);
}
.part-annotation.is-hovered,
.part-annotation[aria-pressed='true'] {
  color: var(--text-h);
}
.part-annotation:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
@media (prefers-reduced-motion: reduce) {
  .spatial-pin,
  .pin-optics {
    transition: none;
  }
}
</style>
