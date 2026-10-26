/** Physical size at a nonnegative integer pyramid level. Small levels stop at 1×1. */
export function outlineLevelSize(
  width: number,
  height: number,
  level: number,
): readonly [number, number] {
  const divisor = 2 ** level;
  return [Math.max(1, Math.floor(width / divisor)), Math.max(1, Math.floor(height / divisor))];
}
