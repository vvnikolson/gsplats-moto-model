import type { Ray3 } from '@/math/geometry';

export const GAUSSIAN_KERNEL_RADIUS = 2;
export const GAUSSIAN_COVARIANCE_FLOOR = 1e-4;

/** Bounds are packed [minX, minY, minZ, maxX, maxY, maxZ]. Infinity means no entry. */
export function rayBoxEntry(
  ray: Ray3,
  bounds: ArrayLike<number>,
  offset: number,
  far: number,
): number {
  let entry = 0;
  let exit = far;
  for (let axis = 0; axis < 3; axis++) {
    const origin = axis === 0 ? ray.origin.x : axis === 1 ? ray.origin.y : ray.origin.z;
    const direction = axis === 0 ? ray.direction.x : axis === 1 ? ray.direction.y : ray.direction.z;
    const min = bounds[offset + axis]!;
    const max = bounds[offset + axis + 3]!;
    // Parallel rays on a slab boundary must not produce NaN from division by zero.
    if (direction === 0) {
      if (origin < min || origin > max) {
        return Infinity;
      }
    } else {
      const a = (min - origin) / direction;
      const b = (max - origin) / direction;
      entry = Math.max(entry, Math.min(a, b));
      exit = Math.min(exit, Math.max(a, b));
    }
    // Keep grazing candidates when slab and ellipsoid arithmetic round in opposite directions.
    const rounding = 16 * Number.EPSILON * Math.max(1, Math.abs(entry), Math.abs(exit));
    if (entry - exit > rounding) {
      return Infinity;
    }
  }
  return entry;
}

/** Two-sigma ellipsoid hit; covariance is packed [xx, xy, xz, yy, yz, zz]. */
export function raySplatDistance(
  ray: Ray3,
  positions: ArrayLike<number>,
  covariances: ArrayLike<number>,
  index: number,
): number {
  const px = positions[index * 3]!;
  const py = positions[index * 3 + 1]!;
  const pz = positions[index * 3 + 2]!;
  const dx = ray.direction.x,
    dy = ray.direction.y,
    dz = ray.direction.z;
  const c00 = covariances[index * 6]!;
  const c11 = covariances[index * 6 + 3]!;
  const c22 = covariances[index * 6 + 5]!;
  const maxVariance = Math.max(c00, c11, c22);
  const radius = GAUSSIAN_KERNEL_RADIUS * Math.sqrt(maxVariance);
  const along = (px - ray.origin.x) * dx + (py - ray.origin.y) * dy + (pz - ray.origin.z) * dz;
  const t = Math.max(0, along);
  if (
    (ray.origin.x + dx * t - px) ** 2 +
      (ray.origin.y + dy * t - py) ** 2 +
      (ray.origin.z + dz * t - pz) ** 2 >
    radius * radius
  ) {
    return Infinity;
  }

  const floor = maxVariance * GAUSSIAN_COVARIANCE_FLOOR;
  const xx = c00 + floor,
    yy = c11 + floor,
    zz = c22 + floor;
  const xy = covariances[index * 6 + 1]!;
  const xz = covariances[index * 6 + 2]!;
  const yz = covariances[index * 6 + 4]!;
  // Keep the sign check and cofactor inverse separate to preserve the source kernel's roundoff.
  const determinant =
    xx * yy * zz - xx * yz * yz - xy * xy * zz + xy * yz * xz + xz * xy * yz - xz * yy * xz;
  if (determinant <= 0) {
    return Infinity;
  }
  const t11 = zz * yy - yz * yz;
  const t12 = yz * xz - zz * xy;
  const t13 = yz * xy - yy * xz;
  const det = xx * t11 + xy * t12 + xz * t13;
  if (det === 0) {
    return Infinity;
  }
  const inv = 1 / det;
  const m00 = t11 * inv,
    m01 = t12 * inv,
    m02 = t13 * inv;
  const m11 = (zz * xx - xz * xz) * inv;
  const m12 = (xz * xy - yz * xx) * inv;
  const m22 = (yy * xx - xy * xy) * inv;
  const mdx = m00 * dx + m01 * dy + m02 * dz;
  const mdy = m01 * dx + m11 * dy + m12 * dz;
  const mdz = m02 * dx + m12 * dy + m22 * dz;
  const a = dx * mdx + dy * mdy + dz * mdz;
  if (a <= 0) {
    return Infinity;
  }
  const ox = ray.origin.x - px,
    oy = ray.origin.y - py,
    oz = ray.origin.z - pz;
  const b = 2 * (ox * mdx + oy * mdy + oz * mdz);
  const c =
    ox * (m00 * ox + m01 * oy + m02 * oz) +
    oy * (m01 * ox + m11 * oy + m12 * oz) +
    oz * (m02 * ox + m12 * oy + m22 * oz) -
    GAUSSIAN_KERNEL_RADIUS ** 2;
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) {
    return Infinity;
  }
  const root = Math.sqrt(discriminant);
  let distance = (-b - root) / (2 * a);
  if (distance < 0) {
    distance = (-b + root) / (2 * a);
  }
  return distance >= 0 ? distance : Infinity;
}
