<script setup vapor lang="ts">
import type { Cross4Outline } from '@/engine/passes/outline/Cross4Outline';
import { useOutlineParameters } from '@/outline/useOutlineParameters';
import OutlineRange from './OutlineRange.vue';

/** Concrete editor: its settings never enter the generic panel or renderer. */
const props = defineProps<{ filter: Cross4Outline }>();
const parameters = useOutlineParameters(() => props.filter);
</script>

<template>
  <OutlineRange
    id="outline-threshold"
    label="Threshold"
    :value="parameters.threshold"
    :min="0"
    :max="1"
    :step="0.01"
    :display="parameters.threshold.toFixed(2)"
    @change="parameters = { threshold: $event }"
  />
</template>
