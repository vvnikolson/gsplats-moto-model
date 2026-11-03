<script setup vapor lang="ts">
import type { OutlineControl, DilationParameters } from '@/engine/index.ts';
import { useOutlineParameters } from '@/ui/outline/useOutlineParameters';
import OutlineRange from './OutlineRange.vue';

/** Uniform-only settings. Future topology controls replace the selected filter instead. */
const props = defineProps<{ filter: OutlineControl<'dilation', DilationParameters> }>();
const parameters = useOutlineParameters(() => props.filter);
</script>

<template>
  <div class="fields">
    <OutlineRange
      id="outline-threshold"
      label="Threshold"
      :value="parameters.threshold"
      :min="0"
      :max="1"
      :step="0.01"
      :display="parameters.threshold.toFixed(2)"
      @change="parameters = { ...parameters, threshold: $event }"
    />
    <OutlineRange
      id="outline-radius"
      label="Radius"
      :value="parameters.radius"
      :min="1"
      :max="8"
      :step="1"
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
