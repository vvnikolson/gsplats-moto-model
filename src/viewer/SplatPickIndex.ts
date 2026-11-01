import { BufferAttribute, Vector3, type BufferGeometry, type Ray } from 'three/webgpu';
import { SplatBVH } from '../math/splat-bvh.ts';
import { numericAttribute } from './numericAttribute.ts';
import { isPickableSplat } from './splatEligibility.ts';

/** A local ray and the center eligibility of the view that owns it. */
export interface SplatPickQuery {
  readonly ray: Ray;
  containsCenter(point: Vector3): boolean;
}

/** Adapts source geometry and camera eligibility to the numeric acceleration structure. */
export class SplatPickIndex {
  readonly #index: SplatBVH;
  #center = new Vector3();

  constructor(geometry: BufferGeometry) {
    const positions = geometry.getAttribute('position');
    const covariances = geometry.getAttribute('covariance');
    const colors = geometry.getAttribute('color');
    if (
      !(positions instanceof BufferAttribute) ||
      !(covariances instanceof BufferAttribute) ||
      !colors
    ) {
      throw new Error('Picking requires SPZ position, covariance, and color attributes.');
    }
    const indices = new Uint32Array(positions.count);
    let count = 0;
    for (let index = 0; index < positions.count; index++) {
      if (isPickableSplat(colors, covariances, index)) {
        indices[count++] = index;
      }
    }
    this.#index = new SplatBVH(
      numericAttribute(positions),
      numericAttribute(covariances),
      indices.subarray(0, count),
    );
  }

  firstHit(query: SplatPickQuery): number | null {
    return this.#index.firstHit(query.ray, (x, y, z) =>
      query.containsCenter(this.#center.set(x, y, z)),
    );
  }

  dispose(): void {
    this.#index.dispose();
  }
}
