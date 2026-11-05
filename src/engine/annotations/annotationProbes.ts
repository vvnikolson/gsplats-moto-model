import { BufferAttribute, type BufferGeometry } from 'three/webgpu';
import { isPickableSplat } from '../geometry/splatEligibility.ts';
import { numericAttribute } from '../geometry/numericAttribute.ts';
import { sampleSpatialRegions, type SpatialRegion } from '../../math/index.ts';

/** Compiles up to four regions, each with at most four unique source probes. */
export function compileAnnotationProbes(
  geometry: BufferGeometry,
  sourceOffset: number,
): readonly SpatialRegion[] | null {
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
  return sampleSpatialRegions(numericAttribute(positions), indices, sourceOffset);
}
