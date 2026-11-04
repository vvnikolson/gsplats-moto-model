<script setup vapor lang="ts">
import type { OutlineControl, Cross4Parameters } from '@/engine/index.ts';
import { useOutlineParameters } from '@/ui/outline/useOutlineParameters';
import OutlineRange from './OutlineRange.vue';

/** Concrete editor: its settings never enter the generic panel or renderer. */
const props = defineProps<{ filter: OutlineControl<'cross4', Cross4Parameters> }>();
const { parameters, parameterDescriptors } = useOutlineParameters(() => props.filter);
</script>

<template>
  <OutlineRange
    id="outline-threshold"
    label="Threshold"
    :value="parameters.threshold"
    :descriptor="parameterDescriptors.threshold"
    :display="parameters.threshold.toFixed(2)"
    @change="parameters = { threshold: $event }"
  />
</template>
