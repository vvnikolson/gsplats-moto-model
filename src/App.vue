<script vapor setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  onScopeDispose,
  shallowRef,
  triggerRef,
  useTemplateRef,
} from 'vue';
import type { SpatialPinViewport } from './annotations/spatialPinLayout';
import { motoAssembly, motoNavigationLimits, type MotoPartKey } from './assemblies/moto';
import WorkspaceCanvas from './components/WorkspaceCanvas.vue';
import OutlineControls from './components/OutlineControls.vue';
import AnnotationControls from './components/AnnotationControls.vue';
import { AnnotationSettings } from './annotations/AnnotationSettings';
import PartAnnotations from './components/PartAnnotations.vue';
import { createOutlineSelections } from './outline/catalog';
import { OutlineStyle } from './viewer/outline/OutlineStyle';
import { resolveViewerDiagnostics } from './profiling/threeInspector';
import type { HighlightState, PartPointerEvent } from './viewer/contracts';

/** Actual hover producers own separate inputs; the displayed highlight is derived. */
interface WorkspaceInteraction {
  readonly selected: MotoPartKey | null;
  readonly hover: Readonly<Record<'scene' | 'list' | 'annotation', MotoPartKey | null>>;
}

const interaction = shallowRef<WorkspaceInteraction>({
  selected: null,
  hover: { scene: null, list: null, annotation: null },
});
const highlights = computed<HighlightState<MotoPartKey>>(() => ({
  hovered:
    interaction.value.hover.annotation ??
    interaction.value.hover.list ??
    interaction.value.hover.scene,
  selected: interaction.value.selected,
}));
const canvas = useTemplateRef('canvas');
const workspace = useTemplateRef<HTMLElement>('workspace');
const partsPanel = useTemplateRef<HTMLElement>('partsPanel');
const outlinePanel = useTemplateRef<HTMLDivElement>('outlinePanel');
const annotationViewport = shallowRef<SpatialPinViewport>({ width: 0, height: 0, obstacles: [] });
let layoutObserver: ResizeObserver | null = null;

onMounted(() => {
  const root = workspace.value;
  if (!root) {
    return;
  }
  const panels = [partsPanel.value, outlinePanel.value].filter((panel) => panel !== null);
  // The composition owns these panels. Camera updates never measure foreign DOM.
  const measure = (): void => {
    const origin = root.getBoundingClientRect();
    annotationViewport.value = {
      width: root.clientWidth,
      height: root.clientHeight,
      obstacles: panels.map((panel) => {
        const rect = panel.getBoundingClientRect();
        return {
          left: rect.left - origin.left,
          right: rect.right - origin.left,
          top: rect.top - origin.top,
          bottom: rect.bottom - origin.top,
        };
      }),
    };
  };
  layoutObserver = new ResizeObserver(measure);
  layoutObserver.observe(root);
  for (const panel of panels) {
    layoutObserver.observe(panel);
  }
  measure();
});
onBeforeUnmount(() => layoutObserver?.disconnect());
const interactiveParts = computed(() => motoAssembly.parts.filter((part) => part.interactive));
const partLabels: Readonly<Record<MotoPartKey, string>> = {
  body: 'Body',
  case: 'Case',
  crash_bars: 'Crash bars',
  exhaust_pipe: 'Exhaust pipe',
  rear_brake_pedal: 'Rear brake pedal',
  right_footpeg: 'Right footpeg',
  right_mirror: 'Right mirror',
  right_pass_footpeg: 'Passenger footpeg',
};
const annotationParts = computed(() =>
  interactiveParts.value.map((part) => ({ key: part.key, label: partLabels[part.key] })),
);
const outlineSelections = createOutlineSelections();
const outline = shallowRef(outlineSelections[0]!);
const outlineStyle = shallowRef(new OutlineStyle());
const annotationSettings = new AnnotationSettings();
const diagnostics = resolveViewerDiagnostics(window.location.search);

onScopeDispose(outlineStyle.value.onChange(() => triggerRef(outlineStyle)));

function setHover(source: keyof WorkspaceInteraction['hover'], key: MotoPartKey | null): void {
  if (interaction.value.hover[source] !== key) {
    interaction.value = {
      ...interaction.value,
      hover: { ...interaction.value.hover, [source]: key },
    };
  }
}

function getOutline() {
  return outline.value.filter;
}

function selectOutline(id: string): void {
  const selection = outlineSelections.find((entry) => entry.definition.id === id);
  if (selection) {
    outline.value = selection;
  }
}

function getHighlights(): HighlightState<MotoPartKey> {
  return highlights.value;
}

function onPartPointerEvent(event: PartPointerEvent<MotoPartKey>): void {
  if (event.type === 'hover') {
    setHover('scene', event.partKey);
    if (event.partKey !== null) {
      console.log(`[hover] ${event.partKey}`);
    }
  } else {
    activatePart(event.partKey);
  }
}

/** Both click sources select immediately, even when no camera transition is needed. */
function activatePart(key: MotoPartKey | null): void {
  interaction.value = { ...interaction.value, selected: key };
  if (key !== null) {
    console.log(`[click] ${key}`);
    canvas.value?.focusPart(key);
  }
}
</script>

<template>
  <main ref="workspace" class="workspace">
    <WorkspaceCanvas
      ref="canvas"
      :manifest="motoAssembly"
      :navigation-limits="motoNavigationLimits"
      :highlights="getHighlights"
      :outline="getOutline"
      :outline-style="outlineStyle"
      :diagnostics="diagnostics"
      @part-pointer-event="onPartPointerEvent"
    >
      <template #overlay="{ snapshot }">
        <PartAnnotations
          :snapshot="snapshot"
          :settings="annotationSettings"
          :viewport="annotationViewport"
          :parts="annotationParts"
          :hovered="highlights.hovered"
          :selected="highlights.selected"
          @activate="activatePart"
          @hover-change="setHover('annotation', $event)"
        />
      </template>
    </WorkspaceCanvas>
    <div ref="outlinePanel" class="outline-panel">
      <AnnotationControls :settings="annotationSettings" />
      <OutlineControls
        :selection="outline"
        :selections="outlineSelections"
        :color="outlineStyle.color"
        @filter-change="selectOutline"
        @color-change="outlineStyle.setColor($event)"
      />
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
</style>
