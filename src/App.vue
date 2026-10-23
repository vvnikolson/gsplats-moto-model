<template>
  <WorkspaceCanvas
    :manifest="motoAssembly"
    :highlights="getHighlights"
    @part-pointer-event="onPartPointerEvent"
  />
</template>

<script vapor setup lang="ts">
import { shallowRef } from 'vue';
import { motoAssembly, type MotoPartKey } from './assemblies/moto';
import WorkspaceCanvas from './components/WorkspaceCanvas.vue';
import type { HighlightState, PartPointerEvent } from './viewer/contracts';

const highlights = shallowRef<HighlightState<MotoPartKey>>({ hovered: null, selected: null });

function getHighlights(): HighlightState<MotoPartKey> {
  return highlights.value;
}

function onPartPointerEvent(event: PartPointerEvent<MotoPartKey>): void {
  highlights.value =
    event.type === 'hover'
      ? { ...highlights.value, hovered: event.partKey }
      : { ...highlights.value, selected: event.partKey };
}
</script>
