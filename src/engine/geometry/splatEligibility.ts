import type { BufferAttribute, InterleavedBufferAttribute } from 'three/webgpu';

/** GaussianSplat rejects centers at or behind this camera-space depth. */
export const MIN_SPLAT_CENTER_DEPTH = 0.01;

/** Center clipping is independent of WebGL/WebGPU and reversed-depth projection. */
export function isSplatCenterDepthVisible(depth: number, near: number, far: number): boolean {
  return depth > MIN_SPLAT_CENTER_DEPTH && depth >= near && depth <= far;
}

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
