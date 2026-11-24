<script setup vapor lang="ts" generic="K extends string">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  useTemplateRef,
  watch,
  type WatchStopHandle,
} from 'vue';
import { EMPTY_ANNOTATION_SNAPSHOT, type AnnotationSnapshot } from '@/engine/annotations/index.ts';
import type {
  AssemblyManifest,
  CameraNavigationLimits,
  CameraPose,
  CameraView,
  HighlightState,
  UnsubscribeFn,
} from '@/engine/contracts.ts';
import { AnnotationSettings } from '../annotations/AnnotationSettings.ts';
import AnnotationsOverlay from '../annotations/AnnotationsOverlay.vue';
import { CanvasViewer, type CanvasInputMode } from './CanvasViewer.ts';
import { bindSettingsInspector } from './settingsInspectorActivation.ts';
import { useHudViewport } from './useHudViewport.ts';

const props = defineProps<{
  manifest: AssemblyManifest<K>;
  /** Labels belong to this manifest; a pending replacement cannot relabel the displayed scene. */
  labels: Readonly<Record<K, string>>;
  navigationLimits?: CameraNavigationLimits;
}>();

/** One committed scene's presentation. Requested manifests stay inputs until loading succeeds. */
interface SceneView {
  readonly sourceId: string;
  /** Request identity keeps replacement labels away from the scene still on screen. */
  readonly manifest: AssemblyManifest<K>;
  readonly parts: readonly { readonly key: K; readonly label: string }[];
  readonly annotations: AnnotationSnapshot<K>;
  readonly focusedPart: K | null;
  readonly hover: Readonly<Record<'scene' | 'annotation', K | null>>;
  /** The label lingers after hover ends. Outlines and the cursor follow live hover. */
  readonly preview: K | null;
}

type ViewMode = 'free' | 'parts';
type FreeDisplay = 'clean' | 'contextual' | 'all';
const viewModes = [
  { value: 'free', label: 'Free' },
  { value: 'parts', label: 'Parts' },
] as const;
const displayModes = [
  { value: 'clean', label: 'Only model' },
  { value: 'contextual', label: 'On hover' },
  { value: 'all', label: 'All annotations' },
] as const;
const NO_HOVER = Object.freeze({ scene: null, annotation: null });
const EMPTY_PARTS = Object.freeze([]);

/** Loading and failure may retain a working scene; a ready state always has one. */
type WorkspaceState = { readonly mode: ViewMode; readonly freeDisplay: FreeDisplay } & (
  | { readonly phase: 'loading'; readonly scene: SceneView | null }
  | { readonly phase: 'ready'; readonly scene: SceneView }
  | { readonly phase: 'error'; readonly scene: SceneView | null }
);

/** A temporary result belongs to the view on which its operation was performed. */
interface CameraStatus {
  readonly pose: CameraPose;
  readonly message: string;
}

/** The committed orbit and position shown in the HUD. */
type CameraCoordinates = Pick<CameraView, 'cameraPose' | 'cameraPosition'>;

function sameCameraPose(a: CameraPose, b: CameraPose): boolean {
  return (
    a.target.x === b.target.x &&
    a.target.y === b.target.y &&
    a.target.z === b.target.z &&
    a.azimuth === b.azimuth &&
    a.polar === b.polar &&
    a.distance === b.distance
  );
}

/** Decode syntax only. The camera owner decides whether the numbers form a valid pose. */
function parseCameraPose(raw: string | null): CameraPose | undefined {
  if (raw === null) {
    return undefined;
  }
  const fields = raw.split(',');
  const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  if (fields.length !== 6 || !fields.every((field) => decimal.test(field))) {
    return undefined;
  }
  const [x, y, z, azimuth, polar, distance] = fields.map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return { target: { x, y, z }, azimuth, polar, distance };
}

function formatCameraPose(pose: CameraPose): string {
  const { target, azimuth, polar, distance } = pose;
  return [target.x, target.y, target.z, azimuth, polar, distance].map(String).join(',');
}

/** Coordinates come from the committed transform; the UI only rounds their text. */
function cameraText({ cameraPose: pose, cameraPosition: position }: CameraCoordinates): string {
  const xyz = (point: { readonly x: number; readonly y: number; readonly z: number }): string =>
    [point.x, point.y, point.z].map((value) => value.toFixed(3)).join(', ');
  return (
    `position: ${xyz(position)}\n` +
    `target:   ${xyz(pose.target)}\n` +
    `azimuth: ${pose.azimuth.toFixed(3)} rad · polar: ${pose.polar.toFixed(3)} rad\n` +
    `distance: ${pose.distance.toFixed(3)} world units`
  );
}
const container = useTemplateRef<HTMLElement>('container');
const canvas = useTemplateRef<HTMLCanvasElement>('canvas');
const partsPanel = useTemplateRef<HTMLElement>('partsPanel');
const cameraPanel = useTemplateRef<HTMLElement>('cameraPanel');
const modePanel = useTemplateRef<HTMLElement>('modePanel');
const annotationSettings = new AnnotationSettings();
const workspace = shallowRef<WorkspaceState>({
  mode: 'free',
  freeDisplay: 'all',
  phase: 'loading',
  scene: null,
});
const cameraView = shallowRef<CameraCoordinates | null>(null);
const cameraStatus = shallowRef<CameraStatus | null>(null);
const cameraLinkStatus = computed(() => cameraStatus.value?.message ?? '');
const subscriptions: UnsubscribeFn[] = [];
let viewer: CanvasViewer<K> | null = null;
let stopLoading: WatchStopHandle | undefined;
let copyGeneration = 0;
let previewTimer: ReturnType<typeof setTimeout> | undefined;
let stopAnnotations: UnsubscribeFn | undefined;

const scene = computed(() => workspace.value.scene);
const mode = computed(() => workspace.value.mode);
const freeDisplay = computed(() => workspace.value.freeDisplay);
const annotationsEnabled = computed(() => mode.value === 'parts' || freeDisplay.value !== 'clean');
const inputMode = computed<CanvasInputMode>(() =>
  mode.value === 'parts'
    ? 'focus-orbit'
    : annotationsEnabled.value
      ? 'free-picking'
      : 'free-camera',
);
const interactiveParts = computed(() => scene.value?.parts ?? EMPTY_PARTS);
const snapshot = computed(() => scene.value?.annotations ?? EMPTY_ANNOTATION_SNAPSHOT);
const focusedPart = computed(() => scene.value?.focusedPart ?? null);
const hovered = computed(() =>
  inputMode.value === 'free-picking' && scene.value ? hoveredPart(scene.value.hover) : null,
);
const previewPart = computed(() => scene.value?.preview ?? null);
const highlights = computed<HighlightState<K>>(() => ({
  hovered: hovered.value,
  selected: annotationsEnabled.value ? focusedPart.value : null,
}));
const allowedParts = computed<readonly K[] | null>((previous) => {
  const partsMode = mode.value === 'parts';
  if (!partsMode && freeDisplay.value === 'all') {
    return null;
  }
  const { hovered, selected } = highlights.value;
  const candidates = partsMode ? [selected] : [hovered, previewPart.value, selected];
  const keys = [...new Set(candidates.filter((key): key is K => key !== null))];
  if (keys.length === 0) {
    return EMPTY_PARTS;
  }
  // Leaving a label can move the same key from hover to preview. Only membership matters.
  return previous?.length === keys.length && keys.every((key) => previous.includes(key))
    ? previous
    : keys;
});
const loadError = computed(() => workspace.value.phase === 'error');
const cameraReady = computed(() => scene.value !== null);
const cameraDisplay = computed(() => {
  const camera = cameraView.value;
  return camera
    ? cameraText(camera)
    : loadError.value
      ? 'Camera unavailable: model loading failed.'
      : 'Loading camera…';
});
const viewport = useHudViewport(
  () => container.value,
  () => [partsPanel.value, cameraPanel.value, modePanel.value],
);

function hoveredPart(hover: SceneView['hover']): K | null {
  return hover.annotation ?? hover.scene;
}

function publishHighlights(): void {
  viewer?.view.setHighlightedParts(highlights.value);
}

function cancelPreviewTimer(): void {
  clearTimeout(previewTimer);
  previewTimer = undefined;
}

function clearPreview(): void {
  cancelPreviewTimer();
  const current = scene.value;
  if (current && current.preview !== null) {
    updateScene({ ...current, preview: null });
  }
}

/** Keep one subscription across views that show pins. */
function syncAnnotationSubscription(): void {
  if (!annotationsEnabled.value) {
    stopAnnotations?.();
    stopAnnotations = undefined;
  } else if (viewer && !stopAnnotations) {
    stopAnnotations = viewer.view.onAnnotations((value) => {
      const current = scene.value;
      if (
        annotationsEnabled.value &&
        current &&
        current.annotations !== value &&
        (value.sourceId === null || value.sourceId === current.sourceId)
      ) {
        updateScene({ ...current, annotations: value });
      }
    });
  }
}

function setDisplay(nextMode: ViewMode, nextFreeDisplay: FreeDisplay): void {
  const state = workspace.value;
  const modeChanged = nextMode !== state.mode;
  if (!modeChanged && nextFreeDisplay === state.freeDisplay) {
    return;
  }
  cancelPreviewTimer();
  const current = state.scene;
  const clean = nextMode === 'free' && nextFreeDisplay === 'clean';
  let focusedPart = current?.focusedPart ?? null;
  if (current && viewer) {
    if (clean || (modeChanged && nextMode === 'free')) {
      focusedPart = viewer.view.focusPart(null);
    } else if (modeChanged && focusedPart === null && current.parts[0]) {
      focusedPart = viewer.view.focusPart(current.parts[0].key);
    }
  }
  const display = { mode: nextMode, freeDisplay: nextFreeDisplay };
  workspace.value = current
    ? {
        ...state,
        ...display,
        scene: {
          ...current,
          focusedPart,
          annotations: clean ? EMPTY_ANNOTATION_SNAPSHOT : current.annotations,
          hover: modeChanged || clean ? NO_HOVER : current.hover,
          preview: null,
        },
      }
    : { ...state, ...display };
  // Disabling picking can emit a final hover event. The new view must already own it.
  viewer?.setInputMode(inputMode.value);
  syncAnnotationSubscription();
  publishHighlights();
}

function updateScene(next: SceneView): void {
  workspace.value = { ...workspace.value, scene: next };
}

watch(
  () => props.labels,
  (labels) => {
    const current = scene.value;
    if (!current || current.manifest !== props.manifest) {
      return;
    }
    const parts = current.parts.map(({ key }) => Object.freeze({ key, label: labels[key] }));
    if (parts.some((part, index) => part.label !== current.parts[index]!.label)) {
      updateScene({ ...current, parts: Object.freeze(parts) });
    }
  },
  { deep: true },
);

function setHover(source: keyof SceneView['hover'], key: K | null): void {
  const current = scene.value;
  if (
    !current ||
    inputMode.value !== 'free-picking' ||
    current.hover[source] === key ||
    (key !== null && !current.parts.some((part) => part.key === key))
  ) {
    return;
  }
  const hover = { ...current.hover, [source]: key };
  cancelPreviewTimer();
  // The overlay can clear its hover after our visibility handler has already run.
  const preview =
    !document.hidden && freeDisplay.value === 'contextual' && hoveredPart(hover) === null
      ? hoveredPart(current.hover)
      : null;
  if (preview !== null) {
    previewTimer = setTimeout(clearPreview, 200);
  }
  updateScene({ ...current, hover, preview });
  publishHighlights();
}

function activateFreePart(key: K | null): void {
  const current = scene.value;
  if (
    inputMode.value !== 'free-picking' ||
    !current ||
    (key !== null && !current.parts.some((part) => part.key === key))
  ) {
    return;
  }
  focusPart(current, key);
}

function activateListPart(key: K, event: MouseEvent): void {
  const current = scene.value;
  if (
    mode.value !== 'parts' ||
    !current ||
    !(event.currentTarget instanceof HTMLButtonElement) ||
    event.currentTarget.dataset.source !== current.sourceId ||
    key === current.focusedPart ||
    !current.parts.some((part) => part.key === key)
  ) {
    return;
  }
  focusPart(current, key);
}

function focusPart(current: SceneView, key: K | null): void {
  if (!viewer) {
    return;
  }
  cancelPreviewTimer();
  const focusedPart = viewer.view.focusPart(key);
  updateScene({ ...current, focusedPart, preview: null });
  // Canvas clicks run before draw, so the accepted focus and mask reach the same frame.
  publishHighlights();
}

function clearCameraLink(): void {
  cameraStatus.value = null;
  copyGeneration++;
}

async function saveCameraLink(): Promise<void> {
  const instance = viewer;
  if (!instance || !scene.value) {
    return;
  }
  const pose = instance.view.getCameraPose();
  const generation = ++copyGeneration;
  cameraStatus.value = { pose, message: '' };
  const url = new URL(window.location.href);
  url.searchParams.set('cam', formatCameraPose(pose));
  try {
    window.history.replaceState(window.history.state, '', url);
  } catch {
    cameraStatus.value = { pose, message: 'Could not save the link.' };
    return;
  }
  let message: string;
  try {
    await navigator.clipboard.writeText(url.href);
    message = 'Link copied.';
  } catch {
    message = 'Link saved in address bar; copy it there.';
  }
  // An older completion must not claim that a newer scene or view was copied.
  if (
    viewer === instance &&
    copyGeneration === generation &&
    sameCameraPose(pose, instance.view.getCameraPose())
  ) {
    cameraStatus.value = { pose, message };
  }
}

onMounted(() => {
  if (!canvas.value) {
    return;
  }
  let instance: CanvasViewer<K>;
  try {
    instance = new CanvasViewer<K>({
      canvas: canvas.value,
      navigationLimits: props.navigationLimits,
      onPartPointerEvent: (event) => {
        if (event.type === 'hover') {
          setHover('scene', event.partKey);
        } else {
          activateFreePart(event.partKey);
        }
      },
    });
  } catch (error: unknown) {
    workspace.value = { ...workspace.value, phase: 'error' };
    console.error(error);
    return;
  }
  viewer = instance;
  instance.setInputMode(inputMode.value);
  syncAnnotationSubscription();
  const hidePreview = () => {
    if (document.hidden) {
      clearPreview();
    }
  };
  document.addEventListener('visibilitychange', hidePreview);
  subscriptions.push(() => document.removeEventListener('visibilitychange', hidePreview));
  const params = new URL(window.location.href).searchParams.getAll('cam');
  let initialPose = params.length === 1 ? parseCameraPose(params[0]!) : undefined;
  let invalidLink = params.length > 0 && !initialPose;
  subscriptions.push(bindSettingsInspector(instance.view.outlines, annotationSettings));
  subscriptions.push(
    instance.view.onFrame((frame) => {
      const current = scene.value;
      if (!current) {
        return;
      }
      const previousCamera = cameraView.value;
      cameraView.value = frame;
      const focusChanged = frame.focusedPart !== current.focusedPart;
      const dropPreview =
        current.preview !== null &&
        previousCamera !== null &&
        !sameCameraPose(previousCamera.cameraPose, frame.cameraPose);
      if (dropPreview) {
        cancelPreviewTimer();
      }
      if (focusChanged || dropPreview) {
        updateScene({
          ...current,
          focusedPart: frame.focusedPart,
          preview: dropPreview ? null : current.preview,
        });
      }
      if (focusChanged) {
        publishHighlights();
      }
      if (cameraStatus.value && !sameCameraPose(cameraStatus.value.pose, frame.cameraPose)) {
        clearCameraLink();
      }
    }),
  );
  stopLoading = watch(
    () => props.manifest,
    async (manifest, _previous, onCleanup) => {
      const lifetime = new AbortController();
      onCleanup(() => lifetime.abort());
      const keys = manifest.parts.filter((part) => part.interactive).map((part) => part.key);
      workspace.value = { ...workspace.value, phase: 'loading' };
      try {
        const loaded = await instance.view.loadAssembly(manifest, initialPose);
        if (lifetime.signal.aborted) {
          return;
        }
        // Catalog, labels and selection switch only when this exact load has committed.
        cancelPreviewTimer();
        const first = keys[0];
        const focusedPart =
          mode.value === 'parts' && first !== undefined
            ? instance.view.focusPart(first)
            : loaded.focusedPart;
        cameraView.value = loaded;
        workspace.value = {
          ...workspace.value,
          phase: 'ready',
          scene: {
            sourceId: loaded.sourceId,
            manifest,
            // Labels may change while I/O is pending; use the latest labels for this request.
            parts: Object.freeze(
              keys.map((key) => Object.freeze({ key, label: props.labels[key] })),
            ),
            annotations: EMPTY_ANNOTATION_SNAPSHOT,
            focusedPart,
            preview: null,
            hover: NO_HOVER,
          },
        };
        publishHighlights();
        clearCameraLink();
        if (invalidLink || loaded.cameraRestore === 'invalid-pose') {
          cameraStatus.value = {
            pose: loaded.cameraPose,
            message: 'Invalid camera link; showing overview.',
          };
        }
        initialPose = undefined;
        invalidLink = false;
      } catch (error: unknown) {
        if (lifetime.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return;
        }
        workspace.value = { ...workspace.value, phase: 'error' };
        console.error(error);
      }
    },
    { immediate: true },
  );
});

onBeforeUnmount(() => {
  const instance = viewer;
  viewer = null;
  try {
    stopLoading?.();
    cancelPreviewTimer();
    stopAnnotations?.();
    clearCameraLink();
    for (const unsubscribe of subscriptions) {
      unsubscribe();
    }
  } finally {
    void instance?.dispose().catch(console.error);
  }
});
</script>

<template>
  <main
    class="workspace"
    :data-view-mode="mode"
    :data-display-mode="mode === 'free' ? freeDisplay : null"
  >
    <div
      ref="container"
      class="viewer"
      :style="{ cursor: highlights.hovered ? 'pointer' : 'grab' }"
      :data-hovered-part="highlights.hovered"
      :data-selected-part="highlights.selected"
    >
      <canvas ref="canvas" class="viewer-canvas"></canvas>
      <p v-if="loadError" class="viewer-error" role="alert">
        {{
          scene
            ? 'Could not load replacement; showing previous model.'
            : 'Could not load the model.'
        }}
      </p>
      <AnnotationsOverlay
        v-if="annotationsEnabled"
        :snapshot="snapshot"
        :settings="annotationSettings"
        :viewport="viewport"
        :parts="interactiveParts"
        :hovered="highlights.hovered"
        :selected="highlights.selected"
        :allowed-parts="allowedParts"
        :blur-enabled="mode === 'free' && freeDisplay === 'all'"
        :interactive="mode === 'free'"
        @activate="activateFreePart"
        @hover-change="setHover('annotation', $event)"
      />
      <section
        v-show="annotationsEnabled"
        ref="cameraPanel"
        class="camera-hud"
        aria-label="Camera pose"
      >
        <output aria-label="Camera coordinates" aria-live="off">{{ cameraDisplay }}</output>
        <button type="button" :disabled="!cameraReady" @click="saveCameraLink">
          Save camera link
        </button>
        <span role="status">{{ cameraLinkStatus }}</span>
      </section>
    </div>
    <section ref="modePanel" class="display-modes">
      <div class="view-modes" role="group" aria-label="View mode">
        <button
          v-for="item in viewModes"
          :key="item.value"
          type="button"
          :data-mode="item.value"
          :aria-pressed="mode === item.value"
          @click="setDisplay(item.value, freeDisplay)"
        >
          {{ item.label }}
        </button>
      </div>
      <div v-if="mode === 'free'" class="free-modes" role="group" aria-label="Annotation display">
        <button
          v-for="item in displayModes"
          :key="item.value"
          type="button"
          :data-mode="item.value"
          :aria-pressed="freeDisplay === item.value"
          @click="setDisplay('free', item.value)"
        >
          {{ item.label }}
        </button>
      </div>
    </section>
    <nav
      v-show="mode === 'parts' && interactiveParts.length > 0"
      ref="partsPanel"
      class="parts"
      aria-label="Motorcycle parts"
    >
      <button
        v-for="part in interactiveParts"
        :key="`${scene?.sourceId}:${part.key}`"
        type="button"
        :data-part="part.key"
        :data-source="scene?.sourceId"
        :aria-pressed="highlights.selected === part.key"
        @click="activateListPart(part.key, $event)"
      >
        {{ part.label }}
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

.display-modes {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 3;
  display: grid;
  gap: 8px;
  max-width: calc(50% - 18px);
}

.view-modes,
.free-modes {
  display: grid;
  gap: 4px;
}

.view-modes {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.parts button,
.display-modes button {
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--bg);
  color: var(--text-h);
  font: 12px/1.4 var(--mono);
  text-align: left;
  cursor: pointer;
}

.parts button[aria-pressed='true'],
.display-modes button[aria-pressed='true'] {
  border-color: var(--accent);
  color: var(--accent);
}

.parts button:focus-visible,
.display-modes button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

@media (max-width: 600px) {
  .parts {
    max-width: calc(50% - 18px);
    max-height: calc(50% - 18px);
  }
}

.viewer {
  position: relative;
  flex: 1;
  min-height: 0;
  width: 100%;
}
.viewer-canvas {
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

.camera-hud {
  box-sizing: border-box;
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 3;
  display: grid;
  gap: 6px;
  max-width: calc(100% - 24px);
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--bg);
  color: var(--text-h);
  font: 11px/1.5 var(--mono);
  text-align: left;
  user-select: text;
}

.camera-hud output {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.camera-hud button {
  justify-self: start;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--bg);
  color: var(--text-h);
  font: inherit;
  cursor: pointer;
}

.camera-hud button:disabled {
  cursor: default;
  opacity: 0.5;
}
.camera-hud button:focus-visible {
  outline: 2px solid var(--accent);
}
.camera-hud span:empty {
  display: none;
}
</style>
