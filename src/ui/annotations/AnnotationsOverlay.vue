<script setup vapor lang="ts" generic="K extends string">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  shallowReactive,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue';
import type { AnnotationSnapshot } from '@/engine/annotations/index.ts';
import { PIN_CORNER_RADIUS, type SpatialPinViewport } from '@/math/pin-solver.ts';
import {
  AnnotationPresentation,
  EMPTY_ANNOTATION_PRESENTATION,
  type AnnotationFrameInput,
  type AnnotationPresentationResult,
} from './AnnotationPresentation.ts';
import type { AnnotationSettings } from './AnnotationSettings.ts';

const PIN_HEIGHT = 32;
const PIN_MAX_WIDTH = 160;

/** Application-owned text and identity, in manifest order. */
interface AnnotationLabel {
  readonly key: K;
  readonly label: string;
}

/** One stable ref and its current measurement button. */
interface LabelRegistration {
  button: HTMLButtonElement | null;
  readonly ref: (value: unknown) => void;
}

/** Scene inputs and interaction state for this overlay. */
interface OverlayProps {
  snapshot: AnnotationSnapshot<K>;
  /** Fixed settings owner for this overlay lifetime. */
  settings: AnnotationSettings;
  viewport: SpatialPinViewport;
  parts: readonly AnnotationLabel[];
  hovered: K | null;
  selected: K | null;
  /** Null or omitted admits every part; each still needs a valid slot. */
  allowedParts?: readonly K[] | null;
  /** Applies to both depth and occlusion blur. */
  blurEnabled?: boolean;
  /** Passive labels keep their placement and let pointer input reach the canvas. */
  interactive?: boolean;
}

const props = withDefaults(defineProps<OverlayProps>(), { blurEnabled: true, interactive: true });
const emit = defineEmits<{
  activate: [key: K];
  hoverChange: [key: K | null];
}>();
const overlay = useTemplateRef<HTMLDivElement>('overlay');
const lifetime = new AbortController();
const registrations = new Map<K, LabelRegistration>();
const buttonKeys = new WeakMap<Element, K>();
const widths = shallowReactive(new Map<K, number>());
const settings = props.settings;
const parameters = shallowRef(settings.parameters);
const visible = shallowRef(false);
const reducedMotion = shallowRef(false);
const presenter = new AnnotationPresentation<K>();
const presentation = shallowRef<AnnotationPresentationResult<K>>(EMPTY_ANNOTATION_PRESENTATION);
let observer: ResizeObserver | null = null;
let unsubscribeSettings: (() => void) | undefined;
let frameId: number | null = null;
let lastTime: number | null = null;
let lastInput: AnnotationFrameInput<K> | null = null;
let pointerPart: K | null = null;

const sizes = computed(() =>
  props.parts.flatMap((part) => {
    const width = widths.get(part.key);
    return width === undefined ? [] : [{ partKey: part.key, width, height: PIN_HEIGHT }];
  }),
);
const frameInput = computed<AnnotationFrameInput<K>>(() => ({
  parameters: parameters.value,
  snapshot: props.snapshot,
  viewport: props.viewport,
  sizes: sizes.value,
  selected: props.selected,
  allowedParts: props.allowedParts ?? null,
  blurEnabled: props.blurEnabled,
  reducedMotion: reducedMotion.value,
}));
const labels = computed(() => new Map(props.parts.map((part) => [part.key, part.label])));

watch(
  () => (visible.value ? frameInput.value : null),
  (input) => {
    if (input) {
      advance(input);
    }
  },
  { flush: 'pre' },
);

watch(
  () => props.interactive,
  (interactive) => {
    if (!interactive) {
      clearInteraction();
    }
  },
  { flush: 'sync' },
);

function measureLabel(key: K): LabelRegistration['ref'] {
  const existing = registrations.get(key);
  if (existing) {
    return existing.ref;
  }
  const registration: LabelRegistration = {
    button: null,
    ref(value) {
      if (lifetime.signal.aborted || registrations.get(key) !== registration) {
        return;
      }
      const button = value instanceof HTMLButtonElement ? value : null;
      const previous = registration.button;
      if (previous && previous === button) {
        return;
      }
      if (previous) {
        observer?.unobserve(previous);
        buttonKeys.delete(previous);
        widths.delete(key);
      }
      registration.button = button;
      if (button) {
        buttonKeys.set(button, key);
        observer?.observe(button, { box: 'border-box' });
      } else {
        registrations.delete(key);
      }
    },
  };
  registrations.set(key, registration);
  return registration.ref;
}

function advance(input: AnnotationFrameInput<K>): void {
  if (lifetime.signal.aborted || !visible.value || document.hidden) {
    return;
  }
  const timelineTime = document.timeline.currentTime;
  const now = typeof timelineTime === 'number' ? timelineTime : performance.now();
  // A Vue flush can run between the viewer's rAF and ours. Fresh inputs still apply at the same time.
  if (now === lastTime && input === lastInput) {
    if (presentation.value.animating) {
      scheduleFrame();
    }
    return;
  }
  const next = presenter.advance(now, input);
  lastTime = now;
  lastInput = input;
  if (next.animating) {
    scheduleFrame();
  } else {
    cancelFrame();
  }
  // Commit the next frame before blur or hover events can trigger a new update.
  publish(next);
}

function scheduleFrame(): void {
  if (frameId === null) {
    frameId = requestAnimationFrame(() => {
      frameId = null;
      advance(frameInput.value);
    });
  }
}

function cancelFrame(): void {
  if (frameId !== null) {
    cancelAnimationFrame(frameId);
    frameId = null;
  }
}

function syncVisibility(): void {
  const next = !document.hidden;
  if (visible.value === next) {
    return;
  }
  visible.value = next;
  if (!next) {
    cancelFrame();
    presenter.reset();
    lastInput = null;
    lastTime = null;
    publish(EMPTY_ANNOTATION_PRESENTATION);
  }
}

function publish(next: AnnotationPresentationResult<K>): void {
  const sourceChanged = next.sourceId !== presentation.value.sourceId;
  presentation.value = next;
  clearInteraction(sourceChanged || !props.interactive ? undefined : next);
}

/** Check the old DOM against the newly committed result before Vue patches the buttons. */
function clearInteraction(next?: AnnotationPresentationResult<K>): void {
  const isAvailable = (key: string | undefined) =>
    next?.pins.some((pin) => pin.partKey === key && pin.interactive);
  const focused = document.activeElement;
  if (
    focused instanceof HTMLButtonElement &&
    overlay.value?.contains(focused) &&
    !isAvailable(focused.dataset.part)
  ) {
    focused.blur();
  }
  if (pointerPart !== null && !isAvailable(pointerPart)) {
    setHovered(null);
  }
}

/** The old source's button may still be attached between publication and the keyed DOM patch. */
function ownsEvent(event: Event): boolean {
  return (
    !lifetime.signal.aborted &&
    event.currentTarget instanceof HTMLButtonElement &&
    overlay.value?.contains(event.currentTarget) === true &&
    props.snapshot.sourceId === presentation.value.sourceId &&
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

onMounted(() => {
  observer = new ResizeObserver((entries) => {
    if (lifetime.signal.aborted) {
      return;
    }
    for (const entry of entries) {
      const key = buttonKeys.get(entry.target);
      const button = key === undefined ? null : registrations.get(key)?.button;
      if (key === undefined || !button || button !== entry.target) {
        continue;
      }
      // The layout needs the full button, including padding.
      const width = entry.borderBoxSize?.[0]?.inlineSize ?? button.offsetWidth;
      if (Number.isFinite(width) && width > 0) {
        widths.set(key, width);
      }
    }
  });
  // Function refs are already bound when the observer starts.
  for (const { button } of registrations.values()) {
    if (button) {
      observer.observe(button, { box: 'border-box' });
    }
  }
  const readSettings = () => {
    parameters.value = settings.parameters;
  };
  unsubscribeSettings = settings.onChange(readSettings);
  readSettings();
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  reducedMotion.value = motion.matches;
  motion.addEventListener(
    'change',
    (event) => {
      reducedMotion.value = event.matches;
    },
    { signal: lifetime.signal },
  );
  document.addEventListener('visibilitychange', syncVisibility, { signal: lifetime.signal });
  syncVisibility();
});

onBeforeUnmount(() => {
  lifetime.abort();
  cancelFrame();
  observer?.disconnect();
  unsubscribeSettings?.();
  registrations.clear();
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
        filter: item.blur > 0 ? `blur(${item.blur}px)` : undefined,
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
