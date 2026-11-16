<script setup vapor lang="ts" generic="K extends string">
import {
  computed,
  onMounted,
  onScopeDispose,
  shallowRef,
  useTemplateRef,
  watch,
  type WatchStopHandle,
} from 'vue';
import { EMPTY_ANNOTATION_SNAPSHOT } from '@/engine/index.ts';
import type {
  AnnotationSnapshot,
  AssemblyManifest,
  CameraNavigationLimits,
  CameraPose,
  CameraView,
  HighlightState,
  UnsubscribeFn,
} from '@/engine/index.ts';
import type {
  CanvasViewerFactory,
  CanvasViewerPort,
  ViewerDiagnostics,
} from '@/workspace/index.ts';
import { AnnotationsOverlay, AnnotationSettings } from '../annotations/index.ts';
import { bindSettingsInspector } from './settingsInspectorActivation.ts';
import { useHudViewport } from './useHudViewport.ts';

const props = defineProps<{
  manifest: AssemblyManifest<K>;
  /** Labels belong to this manifest; a pending replacement cannot relabel the displayed scene. */
  labels: Readonly<Record<K, string>>;
  createViewer: CanvasViewerFactory;
  navigationLimits?: CameraNavigationLimits;
  diagnostics?: ViewerDiagnostics;
}>();

/** One committed scene's presentation. Requested manifests stay inputs until loading succeeds. */
interface SceneView {
  readonly sourceId: string;
  /** Request identity keeps replacement labels away from the scene still on screen. */
  readonly manifest: AssemblyManifest<K>;
  readonly parts: readonly { readonly key: K; readonly label: string }[];
  readonly annotations: AnnotationSnapshot<K>;
  readonly camera: CameraView<K>;
  readonly selected: K | null;
  readonly hover: Readonly<Record<'scene' | 'list' | 'annotation', K | null>>;
  /** Only the label survives this deadline; hover outlines and the cursor never use it. */
  readonly preview: { readonly partKey: K; readonly expiresAt: number } | null;
}

type DisplayMode = 'clean' | 'contextual' | 'all';
const displayModes = [
  { value: 'clean', label: 'Only model' },
  { value: 'contextual', label: 'On hover' },
  { value: 'all', label: 'All annotations' },
] as const;

/** Loading and failure may retain a working scene; a ready state always has one. */
type WorkspaceState = { readonly mode: DisplayMode } & (
  | { readonly phase: 'loading'; readonly scene: SceneView | null }
  | { readonly phase: 'ready'; readonly scene: SceneView }
  | { readonly phase: 'error'; readonly scene: SceneView | null }
);

/** A temporary result belongs to the view on which its operation was performed. */
interface CameraStatus {
  readonly pose: CameraPose;
  readonly message: string;
}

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
function cameraText({ cameraPose: pose, cameraPosition: position }: CameraView): string {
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
const partsPanel = useTemplateRef<HTMLElement>('partsPanel');
const cameraPanel = useTemplateRef<HTMLElement>('cameraPanel');
const modePanel = useTemplateRef<HTMLElement>('modePanel');
const annotationSettings = new AnnotationSettings();
const workspace = shallowRef<WorkspaceState>({ mode: 'all', phase: 'loading', scene: null });
const cameraStatus = shallowRef<CameraStatus | null>(null);
const cameraLinkStatus = computed(() => cameraStatus.value?.message ?? '');
const subscriptions: UnsubscribeFn[] = [];
let viewer: CanvasViewerPort<K> | null = null;
let stopLoading: WatchStopHandle | undefined;
let copyGeneration = 0;
let previewTimer: ReturnType<typeof setTimeout> | undefined;
let stopAnnotations: UnsubscribeFn | undefined;

const scene = computed(() => workspace.value.scene);
const mode = computed(() => workspace.value.mode);
const interactiveParts = computed(() => scene.value?.parts ?? []);
const snapshot = computed(() => scene.value?.annotations ?? EMPTY_ANNOTATION_SNAPSHOT);
const highlights = computed<HighlightState<K>>(() => ({
  hovered: mode.value === 'clean' || !scene.value ? null : hoveredPart(scene.value.hover),
  selected: mode.value === 'clean' ? null : (scene.value?.selected ?? null),
}));
const allowedParts = computed(() =>
  mode.value === 'all'
    ? null
    : [
        ...new Set(
          [highlights.value.hovered, scene.value?.preview?.partKey, scene.value?.selected].filter(
            (key): key is K => key !== null && key !== undefined,
          ),
        ),
      ],
);
const loadError = computed(() => workspace.value.phase === 'error');
const cameraReady = computed(() => scene.value !== null);
const cameraDisplay = computed(() =>
  cameraReady.value
    ? cameraText(scene.value!.camera)
    : loadError.value
      ? 'Camera unavailable: model loading failed.'
      : 'Loading camera…',
);
const viewport = useHudViewport(
  () => container.value,
  () => [partsPanel.value, cameraPanel.value, modePanel.value],
);

function hoveredPart(hover: SceneView['hover']): K | null {
  return hover.annotation ?? hover.list ?? hover.scene;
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
  if (current?.preview) {
    updateScene({ ...current, preview: null });
  }
}

/** Keep a warm sensor in both annotation modes; hover only changes presentation admission. */
function syncAnnotationSubscription(): void {
  if (mode.value === 'clean') {
    stopAnnotations?.();
    stopAnnotations = undefined;
  } else if (viewer && !stopAnnotations) {
    stopAnnotations = viewer.view.onAnnotations((value) => {
      const current = scene.value;
      if (
        mode.value !== 'clean' &&
        current &&
        current.annotations !== value &&
        (value.sourceId === null || value.sourceId === current.sourceId)
      ) {
        updateScene({ ...current, annotations: value });
      }
    });
  }
}

function setMode(next: DisplayMode): void {
  if (next === mode.value) {
    return;
  }
  cancelPreviewTimer();
  const state = workspace.value;
  if (state.scene) {
    const current = state.scene;
    workspace.value = {
      ...state,
      mode: next,
      scene: {
        ...current,
        preview: null,
        ...(next === 'clean'
          ? {
              annotations: EMPTY_ANNOTATION_SNAPSHOT,
              selected: null,
              hover: { scene: null, list: null, annotation: null },
              camera: { ...current.camera, focusedPart: null },
            }
          : {}),
      },
    };
  } else {
    workspace.value = { ...state, mode: next };
  }
  syncAnnotationSubscription();
  viewer?.setPartInteractionEnabled(next !== 'clean');
  if (next === 'clean') {
    viewer?.view.focusPart(null);
  }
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
    mode.value === 'clean' ||
    current.hover[source] === key ||
    (key !== null && !current.parts.some((part) => part.key === key))
  ) {
    return;
  }
  const hover = { ...current.hover, [source]: key };
  const previous = hoveredPart(current.hover);
  let preview = current.preview;
  if (hoveredPart(hover) !== null) {
    cancelPreviewTimer();
    preview = null;
  } else if (mode.value === 'contextual' && source !== 'list' && previous !== null) {
    cancelPreviewTimer();
    const retained = { partKey: previous, expiresAt: performance.now() + 200 };
    preview = retained;
    previewTimer = setTimeout(
      () => {
        if (scene.value?.preview === retained) {
          clearPreview();
        }
      },
      Math.max(0, retained.expiresAt - performance.now()),
    );
  }
  updateScene({ ...current, hover, preview });
  publishHighlights();
}

function activatePart(key: K | null): void {
  const current = scene.value;
  if (
    mode.value === 'clean' ||
    !current ||
    (key !== null && !current.parts.some((part) => part.key === key))
  ) {
    return;
  }
  cancelPreviewTimer();
  updateScene({ ...current, selected: key, preview: null });
  // Click callbacks run before drawing; selection and focus must reach the engine synchronously.
  publishHighlights();
  viewer?.view.focusPart(key);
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
  if (!container.value) {
    return;
  }
  const instance = props.createViewer<K>({
    container: container.value,
    navigationLimits: props.navigationLimits,
    diagnostics: props.diagnostics,
  });
  viewer = instance;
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
      const moved = !sameCameraPose(current.camera.cameraPose, frame.cameraPose);
      const lostSelection = current.selected !== null && frame.focusedPart !== current.selected;
      if (moved) {
        cancelPreviewTimer();
      }
      // Selection owns the pinned label. Retire both when the camera leaves that focus.
      updateScene({
        ...current,
        camera: frame,
        preview: moved ? null : current.preview,
        selected: lostSelection ? null : current.selected,
      });
      if (lostSelection) {
        publishHighlights();
      }
      if (cameraStatus.value && !sameCameraPose(cameraStatus.value.pose, frame.cameraPose)) {
        clearCameraLink();
      }
    }),
  );
  subscriptions.push(
    instance.onPartPointerEvent((event) => {
      if (event.type === 'hover') {
        setHover('scene', event.partKey);
      } else {
        activatePart(event.partKey);
      }
    }),
  );
  stopLoading = watch(
    () => props.manifest,
    async (manifest, _previous, onCleanup) => {
      const lifetime = new AbortController();
      onCleanup(() => lifetime.abort());
      const keys = manifest.parts.filter((part) => part.interactive).map((part) => part.key);
      workspace.value = { mode: mode.value, phase: 'loading', scene: scene.value };
      try {
        const loaded = await instance.view.loadAssembly(manifest, initialPose);
        if (lifetime.signal.aborted) {
          return;
        }
        // Catalog, labels and selection switch only when this exact load has committed.
        cancelPreviewTimer();
        workspace.value = {
          mode: mode.value,
          phase: 'ready',
          scene: {
            sourceId: loaded.sourceId,
            manifest,
            // Labels may change while I/O is pending; use the latest labels for this request.
            parts: Object.freeze(
              keys.map((key) => Object.freeze({ key, label: props.labels[key] })),
            ),
            annotations: EMPTY_ANNOTATION_SNAPSHOT,
            camera: loaded,
            preview: null,
            selected: null,
            hover: { scene: null, list: null, annotation: null },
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
        workspace.value = {
          mode: mode.value,
          phase: 'error',
          scene: scene.value,
        };
        console.error(error);
      }
    },
    { immediate: true },
  );
});

onScopeDispose(() => {
  stopLoading?.();
  cancelPreviewTimer();
  stopAnnotations?.();
  clearCameraLink();
  for (const unsubscribe of subscriptions) {
    unsubscribe();
  }
  void viewer?.dispose().catch(console.error);
  viewer = null;
});
</script>

<template>
  <main class="workspace" :data-display-mode="mode">
    <div
      ref="container"
      class="viewer"
      :style="{ cursor: highlights.hovered ? 'pointer' : 'grab' }"
      :data-hovered-part="highlights.hovered"
      :data-selected-part="highlights.selected"
    >
      <p v-if="loadError" class="viewer-error" role="alert">
        {{
          scene
            ? 'Could not load replacement; showing previous model.'
            : 'Could not load the model.'
        }}
      </p>
      <AnnotationsOverlay
        v-if="mode !== 'clean'"
        :snapshot="snapshot"
        :settings="annotationSettings"
        :viewport="viewport"
        :parts="interactiveParts"
        :hovered="highlights.hovered"
        :selected="highlights.selected"
        :allowed-parts="allowedParts"
        :blur-enabled="mode === 'all'"
        @activate="activatePart"
        @hover-change="setHover('annotation', $event)"
      />
      <section
        v-show="mode !== 'clean'"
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
    <section ref="modePanel" class="display-modes" role="group" aria-label="Display mode">
      <button
        v-for="item in displayModes"
        :key="item.value"
        type="button"
        :data-mode="item.value"
        :aria-pressed="mode === item.value"
        @click="setMode(item.value)"
      >
        {{ item.label }}
      </button>
    </section>
    <nav v-show="mode !== 'clean'" ref="partsPanel" class="parts" aria-label="Motorcycle parts">
      <button
        v-for="part in interactiveParts"
        :key="part.key"
        type="button"
        :data-part="part.key"
        :aria-pressed="highlights.selected === part.key"
        @pointerenter="setHover('list', part.key)"
        @pointerleave="setHover('list', null)"
        @click="activatePart(part.key)"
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
  gap: 4px;
  max-width: calc(50% - 18px);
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
.viewer :deep(canvas) {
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
