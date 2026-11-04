<script setup vapor lang="ts">
import type { OutlineControl, PyramidDoGParameters } from '@/engine/index.ts';
import { useOutlineParameters } from '@/ui/outline/useOutlineParameters';
import OutlineRange from './OutlineRange.vue';

const props = defineProps<{ filter: OutlineControl<'pyramid-dog', PyramidDoGParameters> }>();
const { parameters, parameterDescriptors } = useOutlineParameters(() => props.filter);
</script>

<template>
  <div class="fields">
    <OutlineRange
      id="outline-mask-smoothing"
      label="Mask smoothing"
      :value="parameters.maskSmoothing"
      :descriptor="parameterDescriptors.maskSmoothing"
      :display="parameters.maskSmoothing.toFixed(2)"
      @change="parameters = { ...parameters, maskSmoothing: $event }"
    />
    <OutlineRange
      id="outline-low"
      label="Low threshold"
      :value="parameters.thresholdLow"
      :descriptor="parameterDescriptors.thresholdLow"
      :display="parameters.thresholdLow.toFixed(2)"
      @change="parameters = { ...parameters, thresholdLow: $event }"
    />
    <OutlineRange
      id="outline-high"
      label="High threshold"
      :value="parameters.thresholdHigh"
      :descriptor="parameterDescriptors.thresholdHigh"
      :display="parameters.thresholdHigh.toFixed(2)"
      @change="parameters = { ...parameters, thresholdHigh: $event }"
    />
    <OutlineRange
      id="outline-core-radius"
      label="Core radius"
      :value="parameters.coreRadius"
      :descriptor="parameterDescriptors.coreRadius"
      :display="`${parameters.coreRadius.toFixed(2)} px`"
      @change="parameters = { ...parameters, coreRadius: $event }"
    />
    <OutlineRange
      id="outline-core-gain"
      label="Core gain"
      :value="parameters.coreGain"
      :descriptor="parameterDescriptors.coreGain"
      :display="parameters.coreGain.toFixed(1)"
      @change="parameters = { ...parameters, coreGain: $event }"
    />
    <OutlineRange
      id="outline-near-weight"
      label="Near glow"
      :value="parameters.nearWeight"
      :descriptor="parameterDescriptors.nearWeight"
      :display="parameters.nearWeight.toFixed(2)"
      @change="parameters = { ...parameters, nearWeight: $event }"
    />
    <OutlineRange
      id="outline-far-weight"
      label="Far glow"
      :value="parameters.farWeight"
      :descriptor="parameterDescriptors.farWeight"
      :display="parameters.farWeight.toFixed(2)"
      @change="parameters = { ...parameters, farWeight: $event }"
    />
  </div>
</template>

<style scoped>
.fields {
  display: grid;
  gap: 12px;
}
</style>
