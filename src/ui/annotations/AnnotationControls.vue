<script setup vapor lang="ts">
import { customRef, onScopeDispose } from 'vue';
import {
  ANNOTATION_CONTROLS,
  AnnotationSettings,
  type AnnotationParameters,
  type AnnotationParameterControl,
} from '@/ui/annotations/AnnotationSettings';

/** Controls call the same atomic settings API as programmatic configuration. */
const props = defineProps<{ settings: AnnotationSettings }>();
const parameters = customRef<Readonly<AnnotationParameters>>((track, trigger) => {
  onScopeDispose(props.settings.onChange(trigger));
  return {
    get() {
      track();
      return props.settings.parameters;
    },
    set(value) {
      props.settings.configure(value);
    },
  };
});
const groups = ['Placement', 'Stability', 'Optics'].map((name) => ({
  name,
  controls: ANNOTATION_CONTROLS.filter((control) => control.group === name),
}));

function minimum(control: AnnotationParameterControl): number {
  if (control.key === 'maxStemLength') {
    return Math.max(control.min, parameters.value.stemLength);
  }
  if (control.key === 'distanceFar') {
    return Math.max(control.min, Math.round((parameters.value.distanceNear + 0.1) * 10) / 10);
  }
  return control.min;
}
function maximum(control: AnnotationParameterControl): number {
  if (control.key === 'stemLength') {
    return Math.min(control.max, parameters.value.maxStemLength);
  }
  if (control.key === 'distanceNear') {
    return Math.min(control.max, Math.round((parameters.value.distanceFar - 0.1) * 10) / 10);
  }
  return control.max;
}
function configure(key: keyof AnnotationParameters, value: number): void {
  parameters.value = { ...parameters.value, [key]: value };
}
</script>

<template>
  <details class="annotation-controls">
    <summary>Annotations</summary>
    <div class="settings-body">
      <details v-for="group in groups" :key="group.name" :open="group.name === 'Placement'">
        <summary>{{ group.name }}</summary>
        <div class="parameter-group">
          <label
            v-for="control in group.controls"
            :key="control.key"
            :for="`annotation-${control.key}`"
          >
            <span
              >{{ control.label }}
              <output>{{ parameters[control.key].toFixed(control.step < 1 ? 2 : 0) }}</output></span
            >
            <input
              :id="`annotation-${control.key}`"
              type="range"
              :min="minimum(control)"
              :max="maximum(control)"
              :step="control.step"
              :value="parameters[control.key]"
              @input="configure(control.key, ($event.target as HTMLInputElement).valueAsNumber)"
            />
          </label>
        </div>
      </details>
      <label for="annotation-quorum" class="quorum"
        >Visibility quorum
        <select
          id="annotation-quorum"
          :value="parameters.quorumThreshold"
          @change="configure('quorumThreshold', Number(($event.target as HTMLSelectElement).value))"
        >
          <option :value="0.25">25%</option>
          <option :value="0.5">50%</option>
          <option :value="0.75">75%</option>
        </select>
      </label>
      <button type="button" class="reset" @click="settings.reset()">Reset annotations</button>
    </div>
  </details>
</template>

<style scoped>
.annotation-controls {
  box-sizing: border-box;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--bg);
  color: var(--text-h);
  font: 12px/1.4 var(--mono);
}
summary {
  cursor: pointer;
  font: 600 13px/1.4 var(--sans);
}
.settings-body,
.parameter-group {
  display: grid;
  gap: 12px;
  margin-top: 12px;
}
label {
  display: grid;
  gap: 4px;
}
label span,
.quorum {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
output {
  color: var(--text);
}
input {
  width: 100%;
  margin: 0;
  accent-color: var(--accent);
}
select,
button {
  padding: 5px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--bg);
  color: inherit;
  font: inherit;
}
button {
  cursor: pointer;
}
:is(input, select, button, summary):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
