<script setup vapor lang="ts">
import type { Cross4Parameters } from '@/viewer/outline/Cross4Outline';
import type { DilationParameters } from '@/viewer/outline/SeparableDilationOutline';

/** Read-only controls. The parent applies every change through the domain API. */
defineProps<{
  kind: 'cross4' | 'dilation';
  parameters: Cross4Parameters | DilationParameters;
  color: string;
}>();
const emit = defineEmits<{
  filterChange: [kind: 'cross4' | 'dilation'];
  thresholdChange: [threshold: number];
  radiusChange: [radius: number];
  colorChange: [color: string];
}>();

function selectFilter(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (value === 'cross4' || value === 'dilation') {
    emit('filterChange', value);
  }
}
</script>

<template>
  <section class="outline-controls" aria-label="Outline settings">
    <h2>Hover outline</h2>
    <label for="outline-filter">
      Filter
      <select id="outline-filter" :value="kind" @change="selectFilter">
        <option value="cross4">Cross · 1 px</option>
        <option value="dilation">Square dilation</option>
      </select>
    </label>
    <label for="outline-color">
      Color
      <input
        type="color"
        id="outline-color"
        :value="color"
        @input="emit('colorChange', ($event.target as HTMLInputElement).value)"
      />
    </label>
    <label for="outline-threshold" class="slider">
      <span
        >Threshold <output>{{ parameters.threshold.toFixed(2) }}</output></span
      >
      <input
        id="outline-threshold"
        type="range"
        min="0"
        max="1"
        step="0.01"
        :value="parameters.threshold"
        @input="emit('thresholdChange', ($event.target as HTMLInputElement).valueAsNumber)"
      />
    </label>
    <label v-if="'radius' in parameters" for="outline-radius" class="slider">
      <span
        >Radius <output>{{ parameters.radius }} px</output></span
      >
      <input
        id="outline-radius"
        type="range"
        min="1"
        max="8"
        step="1"
        :value="parameters.radius"
        @input="emit('radiusChange', ($event.target as HTMLInputElement).valueAsNumber)"
      />
    </label>
  </section>
</template>

<style scoped>
.outline-controls {
  position: absolute;
  top: 12px;
  right: 12px;
  display: grid;
  gap: 12px;
  box-sizing: border-box;
  width: 224px;
  max-height: calc(100% - 24px);
  overflow: auto;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--bg);
  color: var(--text-h);
  font: 12px/1.4 var(--mono);
}

h2 {
  margin: 0;
  font: 600 13px/1.4 var(--sans);
}

label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

select {
  min-width: 0;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--bg);
  color: inherit;
  font: inherit;
}

input[type='color'] {
  box-sizing: border-box;
  width: 36px;
  height: 24px;
  padding: 2px;
  border: 1px solid var(--border);
  background: var(--bg);
}

.slider {
  display: grid;
  gap: 4px;
}

.slider span {
  display: flex;
  justify-content: space-between;
}

output {
  color: var(--text);
}

input[type='range'] {
  width: 100%;
  margin: 0;
  accent-color: var(--accent);
}

input:focus-visible,
select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (max-width: 600px) {
  .outline-controls {
    top: auto;
    bottom: 12px;
    width: min(224px, calc(100% - 24px));
    max-height: calc(50% - 18px);
  }
}
</style>
