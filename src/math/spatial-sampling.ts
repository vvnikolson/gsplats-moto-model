import { partitionSplatIndices } from '@/math/spatial-partition';

/** One spatial region with a fixed source anchor included among its probes. */
export interface SpatialRegion {
  readonly anchor: number;
  readonly probes: readonly number[];
}

/** Selects bounded spatial representatives from owned source indices and packed XYZ coordinates. */
export function sampleSpatialRegions(
  positions: ArrayLike<number>,
  indices: number[],
  sourceOffset: number,
): readonly SpatialRegion[] | null {
  if (indices.length === 0) {
    return null;
  }
  const squaredDistance = (index: number, point: readonly number[]): number => {
    let result = 0;
    for (let axis = 0; axis < 3; axis++) {
      result += (positions[index * 3 + axis]! - point[axis]!) ** 2;
    }
    return result;
  };
  const nearestToMean = (group: readonly number[]): number => {
    const mean = [0, 0, 0];
    for (const index of group) {
      for (let axis = 0; axis < 3; axis++) {
        mean[axis]! += positions[index * 3 + axis]!;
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
      const ordered = group.map((index) => positions[index * 3 + axis]!).sort((a, b) => a - b);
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
