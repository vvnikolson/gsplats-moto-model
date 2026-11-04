<script setup vapor lang="ts">
import type { OutlineControl, DilationParameters } from '@/engine/index.ts';
import { useOutlineParameters } from '@/ui/outline/useOutlineParameters';
import OutlineRange from './OutlineRange.vue';

/** Uniform-only settings. Future topology controls replace the selected filter instead. */
const props = defineProps<{ filter: OutlineControl<'dilation', DilationParameters> }>();
const { parameters, parameterDescriptors } = useOutlineParameters(() => props.filter);
</script>

<template>
  <div class="fields">
    <OutlineRange
      id="outline-threshold"
      label="Threshold"
      :value="parameters.threshold"
      :descriptor="parameterDescriptors.threshold"
      :display="parameters.threshold.toFixed(2)"
      @change="parameters = { ...parameters, threshold: $event }"
    />
    <OutlineRange
      id="outline-radius"
      label="Radius"
      :value="parameters.radius"
      :descriptor="parameterDescriptors.radius"
      :display="`${parameters.radius} px`"
      @change="parameters = { ...parameters, radius: $event }"
    />
  </div>
</template>

<style scoped>
.fields {
  display: grid;
  gap: 12px;
}
</style>
