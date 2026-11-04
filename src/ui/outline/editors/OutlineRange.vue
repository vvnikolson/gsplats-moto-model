<script setup vapor lang="ts">
import type { ParameterDescriptor } from '@/engine/index.ts';

/** A labeled numeric input. It owns no filter state. */
defineProps<{
  id: string;
  label: string;
  value: number;
  descriptor: ParameterDescriptor;
  display: string;
}>();
const emit = defineEmits<{ change: [value: number] }>();
</script>

<template>
  <label :for="id" class="slider">
    <span
      >{{ label }} <output>{{ display }}</output></span
    >
    <input
      :id="id"
      type="range"
      :min="descriptor.min"
      :max="descriptor.max"
      :step="descriptor.step"
      :value="value"
      @input="emit('change', ($event.target as HTMLInputElement).valueAsNumber)"
    />
  </label>
</template>

<style scoped>
.slider {
  display: grid;
  gap: 4px;
}
span {
  display: flex;
  justify-content: space-between;
}
output {
  color: var(--text);
}
input {
  width: 100%;
  margin: 0;
  accent-color: var(--accent);
}
input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
