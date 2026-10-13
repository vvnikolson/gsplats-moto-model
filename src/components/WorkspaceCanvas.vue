<template>
  <div ref="containerRef" class="viewer"></div>
</template>

<script setup vapor lang="ts">
import { onMounted, useTemplateRef, onUnmounted } from 'vue';
import { Euler } from 'three/webgpu';

import LION_SPZ_MODEL_URL from '/models/lion.v3.spz?url';
import { SplatViewer } from '@/viewer/SplatViewer';

// lion model is stored Y-down
// so we need to half turn it on X before the camera frames it
const LION_ROTATION = new Euler(Math.PI, 0, 0);

const containerRef = useTemplateRef<HTMLDivElement | null>('containerRef');

let viewer: SplatViewer | null = null;

onMounted(async () => {
  if (!containerRef.value) return;

  viewer = new SplatViewer({
    container: containerRef.value,
  });

  await viewer.init();
  await viewer.loadModel(LION_SPZ_MODEL_URL, LION_ROTATION);
});

onUnmounted(() => {
  viewer?.dispose();
  viewer = null;
});
</script>

<style scoped>
.viewer {
  flex: 1;
  min-height: 0;
  width: 100%;
}
</style>
