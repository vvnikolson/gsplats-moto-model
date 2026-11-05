<script setup vapor lang="ts">
import { useAnnotationParameters } from './useAnnotationParameters.ts';
import {
  ANNOTATION_CONTROLS,
  AnnotationSettings,
  type AnnotationNumericParameter,
  type AnnotationParameters,
} from '@/ui/annotations/AnnotationSettings';

/** Controls call the same atomic settings API as programmatic configuration. */
const props = defineProps<{ settings: AnnotationSettings }>();
const { parameters, parameterDescriptors } = useAnnotationParameters(() => props.settings);
const groups = ['Placement', 'Stability', 'Optics'].map((name) => ({
  name,
  controls: ANNOTATION_CONTROLS.filter((control) => control.group === name),
}));

function configure(key: keyof AnnotationParameters, value: number): void {
  parameters.value = { ...parameters.value, [key]: value };
}

/** Native ranges can round a value below their own min at machine precision. */
function configureParameter(key: AnnotationNumericParameter, event: Event): void {
  const input = event.target as HTMLInputElement;
  if (input.validity.valid) {
    configure(key, input.valueAsNumber);
  }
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
              >{{ control.label }} <output>{{ parameters[control.key] }}</output></span
            >
            <input
              :id="`annotation-${control.key}`"
              type="range"
              :min="parameterDescriptors[control.key].min"
              :max="parameterDescriptors[control.key].max"
              :step="parameterDescriptors[control.key].step"
              :value="parameters[control.key]"
              @input="configureParameter(control.key, $event)"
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
