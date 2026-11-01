import type { BufferAttribute } from 'three/webgpu';

/** Consumes owned indices; equal coordinates keep source-index order. */
export function partitionSplatIndices(
  positions: BufferAttribute,
  indices: number[],
  levels: number,
): number[][] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const index of indices) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions.getComponent(index, axis);
      min[axis] = Math.min(min[axis]!, value);
      max[axis] = Math.max(max[axis]!, value);
    }
  }
  let axis = 0;
  for (let next = 1; next < 3; next++) {
    if (max[next]! - min[next]! > max[axis]! - min[axis]!) {
      axis = next;
    }
  }
  if (levels === 0 || indices.length < 2 || max[axis] === min[axis]) {
    return [indices];
  }
  indices.sort(
    (a, b) => positions.getComponent(a, axis) - positions.getComponent(b, axis) || a - b,
  );
  const middle = Math.floor(indices.length / 2);
  return [
    ...partitionSplatIndices(positions, indices.slice(0, middle), levels - 1),
    ...partitionSplatIndices(positions, indices.slice(middle), levels - 1),
  ];
}
