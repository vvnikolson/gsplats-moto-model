<script setup vapor lang="ts" generic="K extends string">
import { Button, Message } from 'vael-ui/vapor';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue';
import { EMPTY_ANNOTATION_SNAPSHOT, type AnnotationSnapshot } from '@/engine/annotations/index.ts';
import type {
  AssemblyManifest,
  CameraNavigationLimits,
  CameraPose,
  CameraView,
  HighlightState,
} from '@/engine/contracts.ts';
import { AnnotationSettings } from '../annotations/AnnotationSettings.ts';
import AnnotationsOverlay from '../annotations/AnnotationsOverlay.vue';
import { CanvasViewer } from './CanvasViewer.ts';
import { bindSettingsInspector } from './settingsInspectorActivation.ts';
import { useHudViewport } from './useHudViewport.ts';

/** One named inspection zone. Its report may be filled after the scan lands. */
interface DamageZone {
  readonly key: K;
  readonly label: string;
  readonly status: string | null;
  readonly description: string | null;
}

const props = defineProps<{
  manifest: AssemblyManifest<K>;
  /** Zones are ordered for the HUD and belong to this manifest. */
  zones: readonly DamageZone[];
  navigationLimits?: CameraNavigationLimits;
}>();

/** One committed view. Pending loads keep the previous catalog, camera and focus usable. */
interface SceneView {
  readonly sourceId: string;
  readonly manifest: AssemblyManifest<K>;
  readonly zones: readonly DamageZone[];
  readonly annotations: AnnotationSnapshot<K>;
  readonly focusedPart: K | null;
  readonly returnPose: CameraPose | null;
}

const NO_HOVER = { scene: null, pin: null, row: null, keyboard: null } as const;
const EMPTY_ZONES: readonly DamageZone[] = Object.freeze([]);
const CAMERA_LINK_VERSION = 'v2';
const COMPACT_QUERY = '(width < 640px)';

/** Clipboard feedback is valid for one displayed pose. */
interface CameraStatus {
  readonly pose: CameraPose;
  readonly message: string;
}

/** The committed orbit and actual position shown in the HUD. */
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

/** Decode studio coordinates. The camera owner validates the resulting pose. */
function parseCameraPose(raw: string | null): CameraPose | undefined {
  if (raw === null) {
    return undefined;
  }
  const [version, ...fields] = raw.split(',');
  const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  if (
    version !== CAMERA_LINK_VERSION ||
    fields.length !== 6 ||
    !fields.every((field) => decimal.test(field))
  ) {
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
  return [CAMERA_LINK_VERSION, target.x, target.y, target.z, azimuth, polar, distance].join(',');
}

/** Coordinates come from the committed transform; the UI only rounds their text. */
function cameraText(
  { cameraPose: pose, cameraPosition: position }: CameraCoordinates,
  distanceUnit: 'm' | 'world units',
): string {
  const xyz = (point: { readonly x: number; readonly y: number; readonly z: number }): string =>
    [point.x, point.y, point.z].map((value) => value.toFixed(3)).join(', ');
  return (
    `position: ${xyz(position)}\n` +
    `target:   ${xyz(pose.target)}\n` +
    `azimuth: ${pose.azimuth.toFixed(3)} rad · polar: ${pose.polar.toFixed(3)} rad\n` +
    `distance: ${pose.distance.toFixed(3)} ${distanceUnit}`
  );
}
const container = useTemplateRef<HTMLElement>('container');
const canvas = useTemplateRef<HTMLCanvasElement>('canvas');
const header = useTemplateRef<HTMLElement>('header');
const partsPanel = useTemplateRef<HTMLElement>('partsPanel');
const cameraPanel = useTemplateRef<HTMLElement>('cameraPanel');
const annotationSettings = new AnnotationSettings();
const scene = shallowRef<SceneView | null>(null);
const loadError = shallowRef(false);
const hudVisible = shallowRef(true);
const compact = shallowRef(false);
const zonesOpen = shallowRef(false);
const hover = shallowRef<Readonly<Record<keyof typeof NO_HOVER, K | null>>>(NO_HOVER);
const cameraView = shallowRef<CameraCoordinates | null>(null);
const cameraStatus = shallowRef<CameraStatus | null>(null);
let viewer: CanvasViewer<K> | null = null;
let inspector: ReturnType<typeof bindSettingsInspector> | undefined;
let stopAnnotations: (() => void) | undefined;
let cleanup: (() => void) | undefined;
let copyGeneration = 0;

const activeZones = computed(() => scene.value?.zones ?? EMPTY_ZONES);
const snapshot = computed(() => scene.value?.annotations ?? EMPTY_ANNOTATION_SNAPSHOT);
const selected = computed(() => scene.value?.focusedPart ?? null);
const selectedZone = computed(() => activeZones.value.find(({ key }) => key === selected.value));
const highlights = computed<HighlightState<K>>(() =>
  hudVisible.value
    ? {
        hovered: hover.value.row ?? hover.value.pin ?? hover.value.scene ?? hover.value.keyboard,
        selected: selected.value,
      }
    : { hovered: null, selected: null },
);
const allowedParts = computed<readonly K[] | null>((previous) => {
  const { hovered, selected } = highlights.value;
  if (selected === null) {
    return null;
  }
  const preview = hovered === selected ? null : hovered;
  if (previous?.[0] === selected && (previous[1] ?? null) === preview) {
    return previous;
  }
  return preview === null ? [selected] : [selected, preview];
});
const cameraDisplay = computed(() => {
  if (cameraView.value) {
    return cameraText(cameraView.value, scene.value?.manifest.studioContacts ? 'm' : 'world units');
  }
  return loadError.value ? 'Camera unavailable.' : 'Loading camera…';
});
const viewport = useHudViewport(
  () => container.value,
  () => [header.value, partsPanel.value, cameraPanel.value],
);

/** Publish immediately so a ray hit and its outline reach the same draw. */
function publishHighlights(): void {
  viewer?.view.setHighlightedParts(highlights.value);
}

function setHover(source: keyof typeof NO_HOVER, key: K | null): void {
  if (!hudVisible.value || hover.value[source] === key) {
    return;
  }
  hover.value = { ...hover.value, [source]: key };
  publishHighlights();
}

function previewRow(event: FocusEvent, key: K): void {
  if (event.currentTarget instanceof HTMLElement && event.currentTarget.matches(':focus-visible')) {
    setHover('keyboard', key);
  }
}

function syncAnnotations(): void {
  if (!hudVisible.value) {
    stopAnnotations?.();
    stopAnnotations = undefined;
  } else if (viewer && !stopAnnotations) {
    stopAnnotations = viewer.view.onAnnotations((annotations) => {
      const current = scene.value;
      if (
        current &&
        current.annotations !== annotations &&
        (annotations.sourceId === null || annotations.sourceId === current.sourceId)
      ) {
        scene.value = { ...current, annotations };
      }
    });
  }
}

function toggleZones(): void {
  zonesOpen.value = !zonesOpen.value;
  if (!zonesOpen.value) {
    setHover('row', null);
    setHover('keyboard', null);
  } else {
    void nextTick(() => {
      partsPanel.value
        ?.querySelector('[aria-pressed="true"]')
        ?.scrollIntoView({ block: 'nearest' });
    });
  }
}

function toggleHud(): void {
  const root = container.value;
  const restoreFocus = document.activeElement?.matches('[data-hud-toggle]:focus-visible');
  hudVisible.value = !hudVisible.value;
  if (!hudVisible.value) {
    hover.value = NO_HOVER;
    if (scene.value) {
      scene.value = { ...scene.value, annotations: EMPTY_ANNOTATION_SNAPSHOT };
    }
  }
  viewer?.setHudVisible(hudVisible.value);
  inspector?.setSuppressed(!hudVisible.value);
  syncAnnotations();
  publishHighlights();
  if (restoreFocus) {
    void nextTick(() => {
      const action = hudVisible.value ? 'hide' : 'show';
      root?.querySelector<HTMLElement>('[data-hud-toggle="' + action + '"]')?.focus();
    });
  }
}

function selectPart(key: K, event?: MouseEvent): void {
  const current = scene.value;
  if (
    !viewer ||
    !current ||
    !hudVisible.value ||
    key === current.focusedPart ||
    (event && (event.currentTarget as HTMLElement).dataset.source !== current.sourceId) ||
    !current.zones.some((zone) => zone.key === key)
  ) {
    return;
  }
  // Snapshot before requesting focus. The first accepted part owns the return pose.
  const returnPose =
    current.focusedPart === null ? viewer.view.getCameraPose() : current.returnPose;
  const focusedPart = viewer.view.focusPart(key);
  if (focusedPart === key) {
    scene.value = { ...current, focusedPart, returnPose };
    publishHighlights();
  }
}

function overview(): void {
  const current = scene.value;
  if (current?.focusedPart != null && current.returnPose) {
    flyFromSelection(current.returnPose);
  }
}

function resetView(): void {
  flyFromSelection();
}

/** Return and reset consume the selection before another part can be chosen. */
function flyFromSelection(pose?: CameraPose): void {
  const current = scene.value;
  if (!viewer || !current) {
    return;
  }
  viewer.view.flyToCameraPose(pose);
  scene.value = { ...current, focusedPart: null, returnPose: null };
  hover.value = { ...hover.value, scene: null, pin: null };
  publishHighlights();
}

function onShortcut(event: KeyboardEvent): void {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    (event.target instanceof HTMLElement &&
      event.target.closest(
        'input, textarea, select, [contenteditable], [data-settings-inspector], [data-viewer-inspector]',
      ))
  ) {
    return;
  }
  if (event.code === 'KeyH') {
    event.preventDefault();
    toggleHud();
  } else if (event.code === 'KeyR' && scene.value) {
    event.preventDefault();
    resetView();
  } else if (event.key === 'Escape' && selected.value !== null) {
    event.preventDefault();
    overview();
  } else if (
    hudVisible.value &&
    selected.value !== null &&
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  ) {
    event.preventDefault();
    const index = activeZones.value.findIndex(({ key }) => key === selected.value);
    const next = index + (event.key === 'ArrowLeft' ? -1 : 1);
    const zone = activeZones.value[next];
    if (zone) {
      selectPart(zone.key);
      if (partsPanel.value?.contains(document.activeElement)) {
        partsPanel.value.querySelectorAll<HTMLButtonElement>('[data-zone]')[next]?.focus();
      }
    }
  }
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
        } else if (event.partKey === undefined) {
          overview();
        } else if (event.partKey !== null) {
          selectPart(event.partKey);
        }
      },
    });
  } catch (error: unknown) {
    loadError.value = true;
    console.error(error);
    return;
  }

  viewer = instance;
  syncAnnotations();
  inspector = bindSettingsInspector(instance.view.outlines, annotationSettings);
  const lifetime = new AbortController();
  const media = window.matchMedia(COMPACT_QUERY);
  const syncCompact = () => {
    compact.value = media.matches;
    if (compact.value && !zonesOpen.value) {
      setHover('row', null);
      setHover('keyboard', null);
    }
  };
  syncCompact();
  media.addEventListener('change', syncCompact, { signal: lifetime.signal });
  document.addEventListener('keydown', onShortcut, { signal: lifetime.signal });
  const params = new URL(window.location.href).searchParams.getAll('cam');
  let initialPose = params.length === 1 ? parseCameraPose(params[0]!) : undefined;
  let invalidLink = params.length > 0 && !initialPose;

  const stopFrame = instance.view.onFrame((frame) => {
    if (!scene.value) {
      return;
    }
    cameraView.value = frame;
    if (frame.focusedPart !== scene.value.focusedPart) {
      scene.value = { ...scene.value, focusedPart: frame.focusedPart, returnPose: null };
      publishHighlights();
    }
    if (cameraStatus.value && !sameCameraPose(cameraStatus.value.pose, frame.cameraPose)) {
      clearCameraLink();
    }
  });
  const stopZones = watch(
    () => props.zones,
    () => {
      if (scene.value?.manifest === props.manifest) {
        scene.value = { ...scene.value, zones: catalogFor(props.manifest) };
      }
    },
    { deep: true },
  );
  const stopLoading = watch(
    () => props.manifest,
    async (manifest, _previous, onCleanup) => {
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      loadError.value = false;
      try {
        const loaded = await instance.view.loadAssembly(manifest, initialPose);
        if (cancelled) {
          return;
        }
        // Keep the new source and its numbered catalog in the same commit.
        cameraView.value = loaded;
        hover.value = NO_HOVER;
        scene.value = {
          sourceId: loaded.sourceId,
          manifest,
          zones: catalogFor(manifest),
          annotations: EMPTY_ANNOTATION_SNAPSHOT,
          focusedPart: loaded.focusedPart,
          returnPose: null,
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
        if (!cancelled && !(error instanceof Error && error.name === 'AbortError')) {
          loadError.value = true;
          console.error(error);
        }
      }
    },
    { immediate: true },
  );
  cleanup = () => {
    lifetime.abort();
    stopLoading();
    stopZones();
    stopFrame();
    inspector?.dispose();
  };
});

/** The loaded manifest determines which catalog entries can interact with this scene. */
function catalogFor(manifest: AssemblyManifest<K>): readonly DamageZone[] {
  const keys = new Set(manifest.parts.filter((part) => part.interactive).map((part) => part.key));
  return props.zones.filter(({ key }) => keys.has(key)).map((zone) => ({ ...zone }));
}

onBeforeUnmount(() => {
  const instance = viewer;
  viewer = null;
  try {
    cleanup?.();
    stopAnnotations?.();
    clearCameraLink();
  } finally {
    void instance?.dispose().catch(console.error);
  }
});
</script>

<template>
  <main
    ref="container"
    class="inspection"
    :data-hovered-part="highlights.hovered"
    :data-selected-part="highlights.selected"
  >
    <canvas
      ref="canvas"
      class="block size-full touch-none"
      :class="highlights.hovered ? 'cursor-pointer' : 'cursor-grab'"
      aria-label="Triumph Tiger 800 XRx 3D scan"
    ></canvas>

    <header v-show="hudVisible" ref="header" class="scan-heading">
      <h1>TRIUMPH TIGER 800 XRx</h1>
      <p>POST-CRASH 3DGS SCAN · 7 DAMAGED ZONES</p>
      <div class="scan-actions">
        <Button v-if="selected !== null" variant="text" class="hud-action" @click="overview">
          ← OVERVIEW
        </Button>
        <Button variant="text" class="hud-action" data-hud-toggle="hide" @click="toggleHud"
          >HIDE UI</Button
        >
      </div>
    </header>

    <AnnotationsOverlay
      v-if="hudVisible && scene"
      :snapshot="snapshot"
      :settings="annotationSettings"
      :viewport="viewport"
      :parts="activeZones"
      :hovered="highlights.hovered"
      :selected="selected"
      :allowed-parts="allowedParts"
      @activate="selectPart"
      @hover-change="setHover('pin', $event)"
    />

    <div v-show="hudVisible" class="right-hud">
      <nav
        v-show="(!compact || zonesOpen) && activeZones.length"
        id="damage-zones"
        ref="partsPanel"
        class="zone-list"
        aria-label="Damage zones"
      >
        <ol>
          <li v-for="(zone, index) in activeZones" :key="scene?.sourceId + ':' + zone.key">
            <Button
              variant="text"
              class="zone-row"
              :ui="{ content: 'w-full', label: 'w-full' }"
              :data-zone="zone.key"
              :data-source="scene?.sourceId"
              :data-hovered="highlights.hovered === zone.key || undefined"
              :pressed="selected === zone.key"
              :aria-label="
                [String(index + 1).padStart(2, '0'), zone.label, zone.status]
                  .filter(Boolean)
                  .join(' ')
              "
              :aria-describedby="selected === zone.key ? 'damage-note-' + zone.key : undefined"
              @pointerenter="setHover('row', zone.key)"
              @pointerleave="setHover('row', null)"
              @focus="previewRow($event, zone.key)"
              @blur="setHover('keyboard', null)"
              @click="selectPart(zone.key, $event)"
            >
              <span class="zone-cells">
                <span class="zone-number">{{ String(index + 1).padStart(2, '0') }}</span>
                <span>{{ zone.label }}</span>
                <span class="zone-status">{{ zone.status || '—' }}</span>
              </span>
            </Button>
            <p v-if="selected === zone.key" :id="'damage-note-' + zone.key" class="damage-note">
              {{ zone.description || 'Damage description pending.' }}
            </p>
          </li>
        </ol>
      </nav>

      <section ref="cameraPanel" class="camera-hud" aria-label="Camera">
        <p v-if="compact && !zonesOpen && selectedZone" class="damage-note compact-note">
          {{ selectedZone.description || 'Damage description pending.' }}
        </p>
        <output
          v-if="!compact"
          class="camera-coordinates"
          aria-label="Camera coordinates"
          aria-live="off"
        >
          {{ cameraDisplay }}
        </output>
        <div class="camera-actions">
          <Button
            v-if="compact && activeZones.length"
            variant="text"
            class="hud-action zones-toggle"
            :aria-expanded="zonesOpen"
            aria-controls="damage-zones"
            @click="toggleZones"
          >
            ZONES ({{ activeZones.length }})
          </Button>
          <Button variant="text" class="hud-action" :disabled="!scene" @click="saveCameraLink">
            {{ compact ? 'COPY LINK' : 'COPY CAMERA LINK' }}
          </Button>
          <Button variant="text" class="hud-action" :disabled="!scene" @click="resetView">
            {{ compact ? 'RESET' : 'RESET VIEW' }}
          </Button>
        </div>
        <p v-if="cameraStatus?.message" class="camera-message" role="status">
          {{ cameraStatus.message }}
        </p>
      </section>
    </div>

    <Button
      v-show="!hudVisible"
      variant="text"
      class="hud-action restore-hud"
      data-hud-toggle="show"
      @click="toggleHud"
      >SHOW UI</Button
    >

    <Message v-if="hudVisible && loadError" variant="error" class="load-error">
      {{
        scene ? 'Could not load replacement; showing previous scan.' : 'Could not load the scan.'
      }}
    </Message>
  </main>
</template>

<style scoped>
.inspection {
  position: relative;
  height: 100dvh;
  overflow: hidden;
  color: var(--ui-text);
  --hud-edge: clamp(12px, 2.2vw, 32px);
  --hud-mono: ui-monospace, 'Cascadia Mono', Consolas, monospace;
}
.scan-heading,
.right-hud,
.restore-hud,
.load-error {
  position: absolute;
  z-index: 3;
}
.scan-heading {
  inset: var(--hud-edge) auto auto var(--hud-edge);
  max-width: min(60%, 34rem);
  pointer-events: none;
  text-shadow: 0 1px 5px #0c0d0f;
}
.scan-heading h1 {
  margin: 0;
  color: #e5e5e0;
  font:
    650 clamp(20px, 2.4vw, 34px)/1.08 system-ui,
    sans-serif;
  letter-spacing: -0.035em;
}
.scan-heading p {
  margin: 7px 0 6px;
  color: #c2c7d0;
  font: 10px/1.5 var(--hud-mono);
  letter-spacing: 0.06em;
}
.scan-actions,
.camera-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 10px;
}
.hud-action {
  pointer-events: auto;
  color: #e5e5e0;
  font: 10px/1.4 var(--hud-mono);
  letter-spacing: 0.035em;
  padding-inline: 5px;
  min-height: 28px;
  --ui-button-bg: transparent;
  --ui-button-border: transparent;
}
.hud-action:hover,
.hud-action:focus-visible {
  color: #fff;
  --ui-button-bg: #1b1e24;
}
.hud-action:focus-visible,
.zone-row:focus-visible {
  outline: 1px solid var(--ui-primary);
  outline-offset: -2px;
}
.right-hud {
  inset: var(--hud-edge) var(--hud-edge) var(--hud-edge) auto;
  display: flex;
  width: min(240px, 38vw);
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
  pointer-events: none;
}
.zone-list {
  pointer-events: auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
}
.zone-list ol {
  margin: 0;
  padding: 0;
  list-style: none;
}
.zone-list li {
  border-top: 1px solid #5a606b55;
}
.zone-list li:last-child {
  border-bottom: 1px solid #5a606b55;
}
.zone-row {
  width: 100%;
  min-height: 36px;
  padding-inline: 6px;
  border-radius: 0;
  color: #e5e5e0;
  font: 600 11px/1.3 var(--hud-mono);
  text-align: left;
  text-transform: uppercase;
  text-shadow: 0 1px 3px #0c0d0f;
  --ui-button-bg: transparent;
  --ui-button-border: transparent;
}
.zone-row :deep(.ui-button-inner) {
  width: 100%;
}
.zone-cells {
  display: grid;
  grid-template-columns: 2ch minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 8px;
  overflow: visible;
  white-space: normal;
}
.zone-number,
.zone-status {
  color: #c2c7d0;
  font-weight: 400;
}
.zone-status {
  overflow-wrap: anywhere;
}
.zone-row[data-hovered],
.zone-row[aria-pressed='true'] {
  color: #fff;
  --ui-button-bg: #252930d9;
}
.zone-row[data-hovered] .zone-number,
.zone-row[aria-pressed='true'] .zone-number {
  color: var(--ui-primary);
}
.zone-row[aria-pressed='true'] {
  box-shadow: inset 2px 0 var(--ui-primary);
}
.damage-note {
  margin: 0;
  padding: 3px 6px 9px 28px;
  color: #c2c7d0;
  font:
    11px/1.4 system-ui,
    sans-serif;
  overflow-wrap: anywhere;
  text-shadow: 0 1px 4px #0c0d0f;
}
.camera-hud {
  pointer-events: auto;
  color: #c2c7d0;
  font: 10px/1.55 var(--hud-mono);
  text-shadow: 0 1px 5px #0c0d0f;
}
.camera-coordinates {
  display: block;
  padding-inline: 5px;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.camera-message {
  margin: 0 5px;
}
.restore-hud {
  inset: auto var(--hud-edge) var(--hud-edge) auto;
  --ui-button-bg: #0c0d0fb8;
}
.restore-hud:hover,
.restore-hud:focus-visible {
  --ui-button-bg: #111317;
}
.load-error {
  inset: auto auto var(--hud-edge) var(--hud-edge);
  max-width: min(360px, calc(100% - 2 * var(--hud-edge)));
}
@media (width < 640px) {
  .scan-heading {
    max-width: calc(100% - 2 * var(--hud-edge));
  }
  .right-hud {
    inset: auto var(--hud-edge) var(--hud-edge);
    width: auto;
    gap: 6px;
  }
  .zone-list {
    max-height: 40dvh;
    background: #0c0d0feb;
  }
  .zone-row,
  .hud-action {
    min-height: 44px;
  }
  .camera-actions {
    justify-content: flex-end;
    column-gap: 8px;
  }
  .camera-hud {
    background: #0c0d0fdb;
  }
  .zones-toggle {
    margin-right: auto;
  }
  .compact-note {
    padding: 6px 8px;
  }
  .camera-message {
    text-align: right;
  }
  .load-error {
    bottom: 64px;
  }
}
</style>
