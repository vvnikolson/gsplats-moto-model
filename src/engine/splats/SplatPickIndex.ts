import type { Ray3 } from '../../math/geometry.ts';
import { SplatBVH } from '../../math/splat-bvh.ts';

/** A source-space ray and a numeric center filter for the current view. */
export interface SplatPickQuery {
  readonly ray: Ray3;
  readonly containsCenter: (x: number, y: number, z: number) => boolean;
}

/** Owns the acceleration structure over buffers validated during assembly compilation. */
export class SplatPickIndex {
  readonly #bvh: SplatBVH;

  constructor(positions: ArrayLike<number>, covariances: ArrayLike<number>, indices: Uint32Array) {
    this.#bvh = new SplatBVH(positions, covariances, indices);
  }

  firstHit(query: SplatPickQuery): number | null {
    return this.#bvh.firstHit(query.ray, query.containsCenter);
  }

  dispose(): void {
    this.#bvh.dispose();
  }
}
