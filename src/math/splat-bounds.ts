import type { Bounds3 } from '@/math/geometry';

/** Includes one source Gaussian out to two standard deviations, as in GaussianSplat. */
export function includeSplatBounds(
  positions: ArrayLike<number>,
  covariances: ArrayLike<number>,
  index: number,
  target: Bounds3,
): void {
  const x = positions[index * 3]!;
  const y = positions[index * 3 + 1]!;
  const z = positions[index * 3 + 2]!;
  const rx = 2 * Math.sqrt(covariances[index * 6]!);
  const ry = 2 * Math.sqrt(covariances[index * 6 + 3]!);
  const rz = 2 * Math.sqrt(covariances[index * 6 + 5]!);
  target.min.x = Math.min(target.min.x, x - rx);
  target.min.y = Math.min(target.min.y, y - ry);
  target.min.z = Math.min(target.min.z, z - rz);
  target.max.x = Math.max(target.max.x, x + rx);
  target.max.y = Math.max(target.max.y, y + ry);
  target.max.z = Math.max(target.max.z, z + rz);
}
