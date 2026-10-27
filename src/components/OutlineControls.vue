<script setup vapor lang="ts">
import type { OutlineSelection } from '@/outline/catalog';

/** Read-only controls. The parent applies every change through the domain API. */
defineProps<{
  selection: OutlineSelection;
  selections: readonly OutlineSelection[];
  color: string;
}>();
const emit = defineEmits<{
  filterChange: [id: string];
  colorChange: [color: string];
}>();

function selectFilter(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  emit('filterChange', value);
}
</script>

<template>
  <section class="outline-controls" aria-label="Outline settings">
    <h2>Highlight outline</h2>
    <label for="outline-filter">
      Filter
      <select id="outline-filter" :value="selection.definition.id" @change="selectFilter">
        <option
          v-for="option in selections"
          :key="option.definition.id"
          :value="option.definition.id"
        >
          {{ option.definition.label }}
        </option>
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
    <component
      :is="selection.definition.editor"
      :key="selection.definition.id"
      :filter="selection.filter"
    />
  </section>
</template>

<style scoped>
.outline-controls {
  position: absolute;
  bottom: 12px;
  right: 12px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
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

input:focus-visible,
select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (max-width: 600px) {
  .outline-controls {
    width: min(224px, calc(100% - 24px));
    max-height: calc(50% - 18px);
  }
}
</style>
