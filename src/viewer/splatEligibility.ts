import type { BufferAttribute, InterleavedBufferAttribute } from 'three/webgpu';

/** Shared dense-ellipsoid policy for pointer hits and annotation probes. */
export function isPickableSplat(
  colors: BufferAttribute | InterleavedBufferAttribute,
  covariances: BufferAttribute,
  index: number,
): boolean {
  return (
    colors.getW(index) >= 0.2 &&
    Math.max(
      covariances.getComponent(index, 0),
      covariances.getComponent(index, 3),
      covariances.getComponent(index, 5),
    ) > 0
  );
}
