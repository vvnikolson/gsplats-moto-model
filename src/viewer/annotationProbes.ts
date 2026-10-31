import { BufferAttribute, type BufferGeometry } from 'three/webgpu';
import { isPickableSplat } from './splatEligibility.ts';

/** Fixed source indices for one part. Sampling can never replace the anchor. */
export interface AnnotationGeometry {
  readonly anchor: number;
  readonly probes: readonly number[];
}

/** Compiles a robust anchor and up to sixteen independent visibility samples. */
export function compileAnnotationProbes(
  geometry: BufferGeometry,
  sourceOffset: number,
): AnnotationGeometry | null {
  const positions = geometry.getAttribute('position');
  const covariances = geometry.getAttribute('covariance');
  const colors = geometry.getAttribute('color');
  if (
    !(positions instanceof BufferAttribute) ||
    !(covariances instanceof BufferAttribute) ||
    !colors
  ) {
    throw new Error('Annotation probes require SPZ position, covariance, and color attributes.');
  }
  const indices: number[] = [];
  for (let index = 0; index < positions.count; index++) {
    if (isPickableSplat(colors, covariances, index)) {
      indices.push(index);
    }
  }
  if (indices.length === 0) {
    return null;
  }

  const squaredDistance = (index: number, point: readonly number[]): number => {
    let result = 0;
    for (let axis = 0; axis < 3; axis++) {
      result += (positions.getComponent(index, axis) - point[axis]!) ** 2;
    }
    return result;
  };
  const nearestToMean = (group: readonly number[]): number => {
    const mean = [0, 0, 0];
    for (const index of group) {
      for (let axis = 0; axis < 3; axis++) {
        mean[axis]! += positions.getComponent(index, axis);
      }
    }
    for (let axis = 0; axis < 3; axis++) {
      mean[axis]! /= group.length;
    }
    let nearest = group[0]!;
    let best = Infinity;
    for (const index of group) {
      const distance = squaredDistance(index, mean);
      if (distance < best || (distance === best && index < nearest)) {
        nearest = index;
        best = distance;
      }
    }
    return nearest;
  };
  const median = [0, 1, 2].map((axis) => {
    const ordered = indices
      .map((index) => positions.getComponent(index, axis))
      .sort((a, b) => a - b);
    return (
      (ordered[Math.floor((ordered.length - 1) / 2)]! + ordered[Math.floor(ordered.length / 2)]!) /
      2
    );
  });
  // Trim distant outliers only for the anchor. Probes still cover the whole part.
  const core = [...indices]
    .sort((a, b) => squaredDistance(a, median) - squaredDistance(b, median) || a - b)
    .slice(0, Math.ceil(indices.length * 0.8));
  const anchor = nearestToMean(core) + sourceOffset;
  const split = (group: number[], levels: number): number[] => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const index of group) {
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
    if (levels === 0 || group.length < 2 || max[axis] === min[axis]) {
      return [nearestToMean(group) + sourceOffset];
    }
    group.sort(
      (a, b) => positions.getComponent(a, axis) - positions.getComponent(b, axis) || a - b,
    );
    const middle = Math.floor(group.length / 2);
    return [
      ...split(group.slice(0, middle), levels - 1),
      ...split(group.slice(middle), levels - 1),
    ];
  };
  return Object.freeze({ anchor, probes: Object.freeze(split(indices, 4)) });
}
