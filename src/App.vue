<script setup vapor lang="ts">
import { motoAssembly, motoNavigationLimits, motoPartLabels } from './assemblies/moto.ts';
import WorkspaceCanvas from './ui/workspace/WorkspaceCanvas.vue';
</script>

<template>
  <WorkspaceCanvas
    :manifest="motoAssembly"
    :labels="motoPartLabels"
    :navigation-limits="motoNavigationLimits"
  />
</template>
