<script setup vapor lang="ts" generic="K extends string">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  Transition,
  useTemplateRef,
  watch,
} from 'vue';
import {
  layoutSpatialPins,
  PIN_HEIGHT,
  PIN_MAX_WIDTH,
  type SpatialPinViewport,
} from '@/annotations/spatialPinLayout';
import type { AnnotationSnapshot } from '@/viewer/contracts';

/** Application-owned text and identity, in manifest order. */
interface AnnotationLabel {
  readonly key: K;
  readonly label: string;
}

const props = defineProps<{
  snapshot: AnnotationSnapshot<K>;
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

const items = computed(() => {
  // A callout needs its measured box before its leader can meet the actual button edge.
  const sizes = props.parts.flatMap((part) => {
    const width = widths.value.get(part.key);
    return width === undefined ? [] : [{ partKey: part.key, width, height: PIN_HEIGHT }];
  });
  const placements = new Map(
    layoutSpatialPins(props.snapshot, sizes, props.viewport, props.selected).map((placement) => [
      placement.partKey,
      placement,
    ]),
  );
  return props.parts.map((part) => ({ ...part, placement: placements.get(part.key) }));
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

/** Leaving DOM survives the opacity transition, but must stop interacting immediately. */
function retirePin(element: Element): void {
  const button = element.querySelector('button');
  if (!button) {
    return;
  }
  button.disabled = true;
  if (document.activeElement === button) {
    button.blur();
  }
  leave(button.dataset.part as K);
}

function restorePin(element: Element): void {
  const button = element.querySelector('button');
  if (button) {
    button.disabled = false;
  }
}

/** Measure all labels, even those not admitted. Otherwise a wide fallback can hide a label forever. */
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
    :style="{ '--pin-max-width': `${PIN_MAX_WIDTH}px`, '--pin-height': `${PIN_HEIGHT}px` }"
  >
    <div class="pin-measurements" aria-hidden="true" inert>
      <span
        v-for="part in parts"
        :key="part.key"
        class="part-annotation"
        :data-measure-part="part.key"
      >
        {{ part.label }}
      </span>
    </div>
    <!-- Separate transitions avoid TransitionGroup's position reads on camera updates. -->
    <template v-for="item in items" :key="item.key">
      <Transition
        name="pin"
        @before-leave="retirePin"
        @before-enter="restorePin"
        @leave-cancelled="restorePin"
      >
        <div
          v-if="item.placement"
          class="spatial-pin"
          :data-part="item.key"
          :style="{
            transform: `translate(${item.placement.anchorX}px, ${item.placement.anchorY}px)`,
            zIndex: item.placement.zIndex,
          }"
        >
          <svg aria-hidden="true" class="pin-leader" width="1" height="1">
            <line x1="0" y1="0" :x2="item.placement.leaderX" :y2="item.placement.leaderY" />
            <circle cx="0" cy="0" r="2.5" />
          </svg>
          <div
            class="pin-offset"
            :style="{
              transform: `translate(${item.placement.offsetX}px, ${item.placement.offsetY}px)`,
            }"
          >
            <button
              type="button"
              class="part-annotation"
              :data-part="item.key"
              :class="{ 'is-hovered': hovered === item.key }"
              :aria-pressed="selected === item.key"
              :title="item.label"
              @pointerenter="setHovered(item.key)"
              @pointerleave="leave(item.key)"
              @click="emit('activate', item.key)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>
      </Transition>
    </template>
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
}
.part-annotation {
  display: block;
  box-sizing: border-box;
  width: max-content;
  max-width: var(--pin-max-width);
  height: var(--pin-height);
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
.pin-enter-active,
.pin-leave-active {
  transition: opacity 100ms linear;
}
.pin-enter-from,
.pin-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .pin-enter-active,
  .pin-leave-active {
    transition: none;
  }
}
</style>
