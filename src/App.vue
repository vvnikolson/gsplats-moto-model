<script setup vapor lang="ts">
import { ConfigProvider } from 'vael-ui/vapor';
import { motoAssembly, motoNavigationLimits, motoPartLabels } from './assemblies/moto.ts';
import WorkspaceCanvas from './ui/workspace/WorkspaceCanvas.vue';
</script>

<template>
  <ConfigProvider size="sm" :motion="false">
    <WorkspaceCanvas
      :manifest="motoAssembly"
      :labels="motoPartLabels"
      :navigation-limits="motoNavigationLimits"
    />
  </ConfigProvider>
</template>
