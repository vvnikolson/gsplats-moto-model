<script setup vapor lang="ts">
import { customRef, onScopeDispose } from 'vue';
import type { OutlineControls, OutlineKind } from '@/engine/index.ts';
import { createOutlineSelections } from './catalog.ts';

const props = defineProps<{ controls: OutlineControls }>();
const selections = createOutlineSelections(props.controls);
const selection = customRef((track, trigger) => {
  onScopeDispose(props.controls.onSelectionChange(trigger));
  return {
    get() {
      track();
      return selections.find((entry) => entry.definition.id === props.controls.selected)!;
    },
    set() {
      throw new Error('Select outlines through the controls capability.');
    },
  };
});
const color = customRef<string>((track, trigger) => {
  onScopeDispose(props.controls.appearance.onChange(trigger));
  return {
    get() {
      track();
      return props.controls.appearance.color;
    },
    set(value) {
      props.controls.appearance.setColor(value);
    },
  };
});

function selectFilter(event: Event): void {
  const kind = (event.target as HTMLSelectElement).value;
  if (selections.some((entry) => entry.definition.id === kind)) {
    props.controls.select(kind as OutlineKind);
  }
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
        @input="color = ($event.target as HTMLInputElement).value"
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
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  box-sizing: border-box;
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
</style>
