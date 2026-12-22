import type { Ray3 } from '@/math/geometry';
import {
  GAUSSIAN_KERNEL_RADIUS,
  GAUSSIAN_COVARIANCE_FLOOR,
  rayBoxEntry,
  raySplatDistance,
} from '@/math/ray';

const LEAF_SIZE = 32;

/**
 * Immutable local-space BVH over the assembly's source splats, including the body.
 * Only the index permutation is partitioned; render attributes and part IDs never move.
 */
export class SplatBVH {
  #positions: ArrayLike<number>;
  #covariances: ArrayLike<number>;
  #indices: Uint32Array;
  // Rounding bounds to Float32 can drop grazing hits at a node's boundary.
  #bounds: Float64Array;
  // Leaves store [first, count]; branches store [rightChild, 0], with leftChild = node + 1.
  #ranges: Uint32Array;
  #stack: Uint32Array;
  #nextNode = 0;
  /** Borrows immutable packed source arrays and takes ownership of the index permutation. */
  constructor(positions: ArrayLike<number>, covariances: ArrayLike<number>, indices: Uint32Array) {
    this.#positions = positions;
    this.#covariances = covariances;
    this.#indices = indices;
    const count = indices.length;
    const leaves = 2 ** Math.ceil(Math.log2(Math.max(1, count / LEAF_SIZE)));
    this.#bounds = new Float64Array((2 * leaves - 1) * 6);
    this.#ranges = new Uint32Array((2 * leaves - 1) * 2);
    this.#stack = new Uint32Array(Math.log2(leaves) + 1);
    if (count > 0) {
      this.#build(0, count);
    }
  }

  /** Returns the nearest eligible ellipsoid; camera clipping never clips its surface. */
  firstHit(ray: Ray3, containsCenter: (x: number, y: number, z: number) => boolean): number | null {
    if (this.#indices.length === 0) {
      return null;
    }
    let closest = Infinity;
    let hit: number | null = null;
    let pending = 1;
    this.#stack[0] = 0;
    while (pending > 0) {
      const node = this.#stack[--pending]!;
      if (rayBoxEntry(ray, this.#bounds, node * 6, closest) === Infinity) {
        continue;
      }
      const first = this.#ranges[node * 2]!;
      const count = this.#ranges[node * 2 + 1]!;
      if (count > 0) {
        for (let offset = first; offset < first + count; offset++) {
          const index = this.#indices[offset]!;
          if (
            !containsCenter(
              this.#positions[index * 3]!,
              this.#positions[index * 3 + 1]!,
              this.#positions[index * 3 + 2]!,
            )
          ) {
            continue;
          }
          const distance = raySplatDistance(ray, this.#positions, this.#covariances, index);
          // Stable ties retain the original source order, just like the previous raycast.
          if (
            distance !== Infinity &&
            distance <= closest &&
            (distance < closest || hit === null || index < hit)
          ) {
            closest = distance;
            hit = index;
          }
        }
      } else {
        const left = node + 1;
        const right = first;
        const leftDistance = rayBoxEntry(ray, this.#bounds, left * 6, closest);
        const rightDistance = rayBoxEntry(ray, this.#bounds, right * 6, closest);
        // Visit the near child first so its hit can prune the far child's entire subtree.
        const near = leftDistance <= rightDistance ? left : right;
        const far = near === left ? right : left;
        if (Math.max(leftDistance, rightDistance) !== Infinity) {
          this.#stack[pending++] = far;
        }
        if (Math.min(leftDistance, rightDistance) !== Infinity) {
          this.#stack[pending++] = near;
        }
      }
    }
    return hit;
  }

  /** Releases the assembly-local acceleration data. Queries then return no hit. */
  dispose(): void {
    this.#indices = new Uint32Array(0);
    this.#bounds = new Float64Array(0);
    this.#ranges = new Uint32Array(0);
    this.#stack = new Uint32Array(0);
  }

  #maxVariance(index: number): number {
    return Math.max(
      this.#covariances[index * 6]!,
      this.#covariances[index * 6 + 3]!,
      this.#covariances[index * 6 + 5]!,
    );
  }

  #build(start: number, end: number): number {
    const node = this.#nextNode++;
    const bounds = node * 6;
    this.#bounds.fill(Infinity, bounds, bounds + 3);
    this.#bounds.fill(-Infinity, bounds + 3, bounds + 6);
    for (let offset = start; offset < end; offset++) {
      const index = this.#indices[offset]!;
      // Include regularization in node bounds; otherwise grazing rays could be culled early.
      const radius =
        GAUSSIAN_KERNEL_RADIUS *
        Math.sqrt(this.#maxVariance(index) * (1 + GAUSSIAN_COVARIANCE_FLOOR));
      for (let axis = 0; axis < 3; axis++) {
        const center = this.#positions[index * 3 + axis]!;
        this.#bounds[bounds + axis] = Math.min(this.#bounds[bounds + axis]!, center - radius);
        this.#bounds[bounds + axis + 3] = Math.max(
          this.#bounds[bounds + axis + 3]!,
          center + radius,
        );
      }
    }
    if (end - start <= LEAF_SIZE) {
      this.#ranges[node * 2] = start;
      this.#ranges[node * 2 + 1] = end - start;
    } else {
      let axis = 0;
      for (let candidate = 1; candidate < 3; candidate++) {
        if (
          this.#bounds[bounds + candidate + 3]! - this.#bounds[bounds + candidate]! >
          this.#bounds[bounds + axis + 3]! - this.#bounds[bounds + axis]!
        ) {
          axis = candidate;
        }
      }
      const middle = (start + end) >>> 1;
      this.#partition(start, end - 1, middle, axis);
      this.#build(start, middle);
      this.#ranges[node * 2] = this.#build(middle, end);
    }
    return node;
  }

  #partition(start: number, end: number, middle: number, axis: number): void {
    while (start < end) {
      const pivot = this.#positions[this.#indices[(start + end) >>> 1]! * 3 + axis]!;
      let left = start;
      let right = end;
      while (left <= right) {
        while (this.#positions[this.#indices[left]! * 3 + axis]! < pivot) {
          left++;
        }
        while (this.#positions[this.#indices[right]! * 3 + axis]! > pivot) {
          right--;
        }
        if (left <= right) {
          const saved = this.#indices[left]!;
          this.#indices[left++] = this.#indices[right]!;
          this.#indices[right--] = saved;
        }
      }
      if (middle <= right) {
        end = right;
      } else if (middle >= left) {
        start = left;
      } else {
        return;
      }
    }
  }
}
