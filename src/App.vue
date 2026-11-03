<script setup vapor lang="ts">
import { motoAssembly, motoNavigationLimits, motoPartLabels } from './assemblies/moto.ts';
import type { CanvasViewerFactory, ViewerDiagnostics } from './workspace/index.ts';
import { WorkspaceCanvas } from './ui/workspace/index.ts';

defineProps<{ createViewer: CanvasViewerFactory; diagnostics?: ViewerDiagnostics }>();
</script>

<template>
  <WorkspaceCanvas
    :manifest="motoAssembly"
    :labels="motoPartLabels"
    :navigation-limits="motoNavigationLimits"
    :create-viewer="createViewer"
    :diagnostics="diagnostics"
  />
</template>
