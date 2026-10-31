import { BufferAttribute, type BufferGeometry } from 'three/webgpu';
import { isPickableSplat } from './splatEligibility.ts';

/** Immutable source indices, grouped in initial preference order. */
export type AnnotationProbeGroups = readonly (readonly number[])[];

/** Builds at most four groups of four probes without touching source attributes. */
export function compileAnnotationProbes(
  geometry: BufferGeometry,
  sourceOffset: number,
): AnnotationProbeGroups {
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
    return Object.freeze([]);
  }

  const bounds = (group: readonly number[]) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const index of group) {
      for (let axis = 0; axis < 3; axis++) {
        const value = positions.getComponent(index, axis);
        min[axis] = Math.min(min[axis]!, value);
        max[axis] = Math.max(max[axis]!, value);
      }
    }
    return max.map((value, axis) => value - min[axis]!);
  };
  const split = (group: number[], depth: number): number[][] => {
    if (depth === 0 || group.length < 2) {
      return [group];
    }
    const extents = bounds(group);
    if (extents.every((extent) => extent === 0)) {
      return [group];
    }
    let axis = 0;
    for (let next = 1; next < 3; next++) {
      if (extents[next]! > extents[axis]!) {
        axis = next;
      }
    }
    group.sort(
      (a, b) => positions.getComponent(a, axis) - positions.getComponent(b, axis) || a - b,
    );
    const middle = Math.floor(group.length / 2);
    return [...split(group.slice(0, middle), depth - 1), ...split(group.slice(middle), depth - 1)];
  };
  const distanceSquared = (a: number, b: number): number => {
    let distance = 0;
    for (let axis = 0; axis < 3; axis++) {
      distance += (positions.getComponent(a, axis) - positions.getComponent(b, axis)) ** 2;
    }
    return distance;
  };

  const groups = split(indices, 2);
  // Dense groups get the first chance on initial observation. Ties use source order.
  const firstSource = (group: readonly number[]) =>
    group.reduce((first, index) => Math.min(first, index), Infinity);
  groups.sort((a, b) => b.length - a.length || firstSource(a) - firstSource(b));
  return Object.freeze(
    groups.map((group) => {
      const mean = [0, 0, 0];
      for (const index of group) {
        for (let axis = 0; axis < 3; axis++) {
          mean[axis]! += positions.getComponent(index, axis);
        }
      }
      for (let axis = 0; axis < 3; axis++) {
        mean[axis]! /= group.length;
      }
      let primary = group[0]!;
      let nearest = Infinity;
      for (const index of group) {
        let distance = 0;
        for (let axis = 0; axis < 3; axis++) {
          distance += (positions.getComponent(index, axis) - mean[axis]!) ** 2;
        }
        if (distance < nearest || (distance === nearest && index < primary)) {
          primary = index;
          nearest = distance;
        }
      }
      const diagonalSquared = bounds(group).reduce((sum, extent) => sum + extent ** 2, 0);
      const probes = [primary];
      if (diagonalSquared > 0) {
        const local = group.filter(
          (index) => distanceSquared(index, primary) <= 0.01 * diagonalSquared,
        );
        while (probes.length < 4) {
          let candidate = -1;
          let separation = -1;
          for (const index of local) {
            const distance = Math.min(...probes.map((probe) => distanceSquared(index, probe)));
            if (distance > separation || (distance === separation && index < candidate)) {
              candidate = index;
              separation = distance;
            }
          }
          // Nearby distinct splats can project to the same pixel. Spread the backup probes.
          if (candidate < 0 || separation < 0.0004 * diagonalSquared) {
            break;
          }
          probes.push(candidate);
        }
      }
      return Object.freeze(probes.map((index) => index + sourceOffset));
    }),
  );
}
