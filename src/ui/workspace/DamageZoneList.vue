<script lang="ts">
/** Display data for one zone in the committed catalog. */
export interface DamageZone<K extends string> {
  readonly key: K;
  readonly label: string;
  readonly status: string | null;
  readonly description: string | null;
}
</script>

<script setup vapor lang="ts" generic="K extends string">
import { Button } from 'vael-ui/vapor';
import { useTemplateRef } from 'vue';

defineProps<{
  zones: readonly DamageZone<K>[];
  selected: K | null;
  hovered: K | null;
  sourceId: string | null;
}>();

const emit = defineEmits<{
  select: [key: K];
  hover: [key: K | null];
}>();

const el = useTemplateRef<HTMLElement>('el');
// The workspace measures this obstacle and owns keyboard navigation between rows.
defineExpose({ el });
</script>

<template>
  <nav
    id="damage-zones"
    ref="el"
    class="zone-list"
    aria-label="Damage zones"
    :data-source="sourceId"
  >
    <ol>
      <li v-for="(zone, index) in zones" :key="sourceId + ':' + zone.key">
        <Button
          variant="text"
          class="zone-row"
          :ui="{ content: 'w-full', label: 'w-full' }"
          :data-zone="zone.key"
          :data-hovered="hovered === zone.key || undefined"
          :pressed="selected === zone.key"
          :aria-label="
            [String(index + 1).padStart(2, '0'), zone.label, zone.status].filter(Boolean).join(' ')
          "
          :aria-describedby="selected === zone.key ? 'damage-note-' + zone.key : undefined"
          @pointerenter="emit('hover', zone.key)"
          @pointerleave="emit('hover', null)"
          @click="emit('select', zone.key)"
        >
          <span class="zone-cells">
            <span class="zone-number">{{ String(index + 1).padStart(2, '0') }}</span>
            <span>{{ zone.label }}</span>
            <span class="zone-status">{{ zone.status || '—' }}</span>
          </span>
        </Button>
        <p v-if="selected === zone.key" :id="'damage-note-' + zone.key" class="damage-note">
          {{ zone.description || 'Damage description pending.' }}
        </p>
      </li>
    </ol>
  </nav>
</template>

<style scoped>
.zone-row:focus-visible {
  outline: 1px solid var(--ui-primary);
  outline-offset: -2px;
}
.zone-list {
  pointer-events: auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
}
.zone-list ol {
  margin: 0;
  padding: 0;
  list-style: none;
}
.zone-list li {
  border-top: 1px solid #5a606b55;
}
.zone-list li:last-child {
  border-bottom: 1px solid #5a606b55;
}
.zone-row {
  width: 100%;
  min-height: 36px;
  padding-inline: 6px;
  border-radius: 0;
  color: #e5e5e0;
  font: 600 11px/1.3 var(--hud-mono);
  text-align: left;
  text-transform: uppercase;
  text-shadow: 0 1px 3px #0c0d0f;
  --ui-button-bg: transparent;
  --ui-button-border: transparent;
}
.zone-row :deep(.ui-button-inner) {
  width: 100%;
}
.zone-cells {
  display: grid;
  grid-template-columns: 2ch minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 8px;
  overflow: visible;
  white-space: normal;
}
.zone-number,
.zone-status {
  color: #c2c7d0;
  font-weight: 400;
}
.zone-status {
  overflow-wrap: anywhere;
}
.zone-row[data-hovered],
.zone-row[aria-pressed='true'] {
  color: #fff;
  --ui-button-bg: #252930d9;
}
.zone-row[data-hovered] .zone-number,
.zone-row[aria-pressed='true'] .zone-number {
  color: var(--ui-primary);
}
.zone-row[aria-pressed='true'] {
  box-shadow: inset 2px 0 var(--ui-primary);
}
.damage-note {
  margin: 0;
  padding: 3px 6px 9px 28px;
  color: #c2c7d0;
  font:
    11px/1.4 system-ui,
    sans-serif;
  overflow-wrap: anywhere;
  text-shadow: 0 1px 4px #0c0d0f;
}
@media (width < 640px) {
  .zone-list {
    max-height: 40dvh;
    background: #0c0d0feb;
  }
  .zone-row {
    min-height: 44px;
  }
}
</style>
