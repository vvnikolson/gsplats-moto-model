/** Numeric coordinates; no vector methods or renderer ownership. */
export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** Axis-aligned box; both corners use the same coordinate system. */
export interface Bounds3 {
  readonly min: Point3;
  readonly max: Point3;
}

/** Direction is normalized; distances are in the same units as the origin. */
export interface Ray3 {
  readonly origin: Readonly<Point3>;
  readonly direction: Readonly<Point3>;
}

/** Physical size at a nonnegative integer pyramid level. Small levels stop at 1×1. */
export function pyramidLevelSize(
  width: number,
  height: number,
  level: number,
): readonly [number, number] {
  const divisor = 2 ** level;
  return [Math.max(1, Math.floor(width / divisor)), Math.max(1, Math.floor(height / divisor))];
}
