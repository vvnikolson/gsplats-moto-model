import type { Box3, BufferAttribute } from 'three/webgpu';

/** Includes one source Gaussian out to two standard deviations, as in GaussianSplat. */
export function includeSplatBounds(
  positions: BufferAttribute,
  covariances: BufferAttribute,
  index: number,
  target: Box3,
): void {
  for (let axis = 0; axis < 3; axis++) {
    const center = positions.getComponent(index, axis);
    const variance = covariances.getComponent(index, axis === 0 ? 0 : axis === 1 ? 3 : 5);
    const radius = 2 * Math.sqrt(variance);
    target.min.setComponent(axis, Math.min(target.min.getComponent(axis), center - radius));
    target.max.setComponent(axis, Math.max(target.max.getComponent(axis), center + radius));
  }
}
