import { BufferAttribute, type BufferGeometry } from 'three/webgpu';
import { isPickableSplat } from './splatEligibility.ts';
import { partitionSplatIndices } from './spatialPartition.ts';

/** One spatial region with a fixed source anchor included among its probes. */
export interface AnnotationRegion {
  readonly anchor: number;
  readonly probes: readonly number[];
}

/** Compiles up to four regions, each with at most four unique source probes. */
export function compileAnnotationProbes(
  geometry: BufferGeometry,
  sourceOffset: number,
): readonly AnnotationRegion[] | null {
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
  const regions = partitionSplatIndices(positions, indices, 2).map((group) => {
    const median = [0, 1, 2].map((axis) => {
      const ordered = group
        .map((index) => positions.getComponent(index, axis))
        .sort((a, b) => a - b);
      return (
        (ordered[Math.floor((ordered.length - 1) / 2)]! +
          ordered[Math.floor(ordered.length / 2)]!) /
        2
      );
    });
    // Trim only within this region; a distant region cannot pull its anchor inward.
    const core = [...group]
      .sort((a, b) => squaredDistance(a, median) - squaredDistance(b, median) || a - b)
      .slice(0, Math.ceil(group.length * 0.8));
    const anchor = nearestToMean(core);
    const probes = partitionSplatIndices(positions, group, 2).map(
      (cell) => (cell.includes(anchor) ? anchor : nearestToMean(cell)) + sourceOffset,
    );
    return Object.freeze({ anchor: anchor + sourceOffset, probes: Object.freeze(probes) });
  });
  return Object.freeze(regions);
}
