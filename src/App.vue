<script setup vapor lang="ts">
import { ConfigProvider } from 'vael-ui/vapor';
import { motoAssembly, motoNavigationLimits, motoZones } from './assemblies/moto.ts';
import WorkspaceCanvas from './ui/workspace/WorkspaceCanvas.vue';
</script>

<template>
  <ConfigProvider size="sm" :motion="false">
    <WorkspaceCanvas
      :manifest="motoAssembly"
      :zones="motoZones"
      :navigation-limits="motoNavigationLimits"
    />
  </ConfigProvider>
</template>
