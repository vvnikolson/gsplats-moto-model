import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkBlockOrder } from '../scripts/lint-vue-block-order.js';

test('accepts optional blocks, both script blocks and multiple styles in order', () => {
  for (const source of [
    '<template><div /></template>',
    '<script setup lang="ts">const value: number = 1;</script>',
    '<template><div /></template><script>export default {};</script><script setup></script><style></style><style scoped></style>',
    '<template><!-- <style></style><script></script> --><div /></template><style></style>',
  ]) {
    assert.deepEqual(checkBlockOrder(source, 'Component.vue'), []);
  }
});

test('rejects misplaced blocks, including empty blocks and trailing styles', () => {
  for (const source of [
    '<script setup lang="ts">const value: number = 1;</script><template><div /></template>',
    '<template><div /></template><style></style><script setup></script>',
    '<template><div /></template><style></style><script setup></script><style scoped></style>',
  ]) {
    assert.match(checkBlockOrder(source, 'Component.vue')[0], /Expected Vue block order/);
  }
});

test('reports malformed components', () => {
  assert.match(checkBlockOrder('<template><div></template>', 'Broken.vue')[0], /Broken.vue:/);
});
