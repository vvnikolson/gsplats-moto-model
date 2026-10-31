import { BufferAttribute, Matrix3, Vector3, type BufferGeometry, type Ray } from 'three/webgpu';
import { isPickableSplat } from './splatEligibility.ts';

const LEAF_SIZE = 32;
const KERNEL_RADIUS = 2;
const COVARIANCE_FLOOR = 1e-4;

/** A local ray and the center eligibility of the view that owns it. */
export interface SplatPickQuery {
  readonly ray: Ray;
  containsCenter(point: Vector3): boolean;
}

/**
 * Immutable local-space BVH over the assembly's source splats, including the body.
 * Only the index permutation is partitioned; render attributes and part IDs never move.
 */
export class SplatPickIndex {
  #positions: BufferAttribute;
  #covariances: BufferAttribute;
  #indices: Uint32Array;
  // Rounding bounds to Float32 can drop grazing hits at a node's boundary.
  #bounds: Float64Array;
  // Leaves store [first, count]; branches store [rightChild, 0], with leftChild = node + 1.
  #ranges: Uint32Array;
  #stack: Uint32Array;
  #nextNode = 0;
  #center = new Vector3();
  #offset = new Vector3();
  #metricDirection = new Vector3();
  #metricOffset = new Vector3();
  #metric = new Matrix3();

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
    this.#positions = positions;
    this.#covariances = covariances;
    const indices = new Uint32Array(positions.count);
    let count = 0;
    for (let index = 0; index < positions.count; index++) {
      if (isPickableSplat(colors, covariances, index)) {
        indices[count++] = index;
      }
    }
    this.#indices = indices.subarray(0, count);
    const leaves = 2 ** Math.ceil(Math.log2(Math.max(1, count / LEAF_SIZE)));
    this.#bounds = new Float64Array((2 * leaves - 1) * 6);
    this.#ranges = new Uint32Array((2 * leaves - 1) * 2);
    this.#stack = new Uint32Array(Math.log2(leaves) + 1);
    if (count > 0) {
      this.#build(0, count);
    }
  }

  /** Returns the nearest eligible ellipsoid; camera clipping never clips its surface. */
  firstHit(query: SplatPickQuery): number | null {
    if (this.#indices.length === 0) {
      return null;
    }
    let closest = Infinity;
    let hit: number | null = null;
    let pending = 1;
    this.#stack[0] = 0;
    while (pending > 0) {
      const node = this.#stack[--pending]!;
      if (this.#entryDistance(node, query.ray, closest) === Infinity) {
        continue;
      }
      const first = this.#ranges[node * 2]!;
      const count = this.#ranges[node * 2 + 1]!;
      if (count > 0) {
        for (let offset = first; offset < first + count; offset++) {
          const index = this.#indices[offset]!;
          const distance = this.#intersectSplat(index, query);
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
        const leftDistance = this.#entryDistance(left, query.ray, closest);
        const rightDistance = this.#entryDistance(right, query.ray, closest);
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
      this.#covariances.getComponent(index, 0),
      this.#covariances.getComponent(index, 3),
      this.#covariances.getComponent(index, 5),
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
      const radius = KERNEL_RADIUS * Math.sqrt(this.#maxVariance(index) * (1 + COVARIANCE_FLOOR));
      for (let axis = 0; axis < 3; axis++) {
        const center = this.#positions.getComponent(index, axis);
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
      const pivot = this.#positions.getComponent(this.#indices[(start + end) >>> 1]!, axis);
      let left = start;
      let right = end;
      while (left <= right) {
        while (this.#positions.getComponent(this.#indices[left]!, axis) < pivot) {
          left++;
        }
        while (this.#positions.getComponent(this.#indices[right]!, axis) > pivot) {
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

  #entryDistance(node: number, ray: Ray, far: number): number {
    let entry = 0;
    let exit = far;
    for (let axis = 0; axis < 3; axis++) {
      const origin = ray.origin.getComponent(axis);
      const direction = ray.direction.getComponent(axis);
      const min = this.#bounds[node * 6 + axis]!;
      const max = this.#bounds[node * 6 + axis + 3]!;
      // Division by zero on a slab boundary produces NaN, so handle parallel rays explicitly.
      if (direction === 0) {
        if (origin < min || origin > max) {
          return Infinity;
        }
      } else {
        const a = (min - origin) / direction;
        const b = (max - origin) / direction;
        entry = Math.max(entry, Math.min(a, b));
        exit = Math.min(exit, Math.max(a, b));
      }
      // Slab subtraction and the ellipsoid root can round in opposite directions.
      // Keep boundary candidates so equal-distance hits still resolve by source index.
      const rounding = 16 * Number.EPSILON * Math.max(1, Math.abs(entry), Math.abs(exit));
      if (entry - exit > rounding) {
        return Infinity;
      }
    }
    return entry;
  }

  #intersectSplat(index: number, query: SplatPickQuery): number {
    this.#center.fromBufferAttribute(this.#positions, index);
    if (!query.containsCenter(this.#center)) {
      return Infinity;
    }
    const covariance = this.#covariances;
    const c00 = covariance.getComponent(index, 0);
    const c11 = covariance.getComponent(index, 3);
    const c22 = covariance.getComponent(index, 5);
    const maxVariance = Math.max(c00, c11, c22);
    const radius = KERNEL_RADIUS * Math.sqrt(maxVariance);
    const ray = query.ray;
    if (ray.distanceSqToPoint(this.#center) > radius * radius) {
      return Infinity;
    }

    const c01 = covariance.getComponent(index, 1);
    const c02 = covariance.getComponent(index, 2);
    const c12 = covariance.getComponent(index, 4);
    const floor = maxVariance * COVARIANCE_FLOOR;
    this.#metric.set(c00 + floor, c01, c02, c01, c11 + floor, c12, c02, c12, c22 + floor);
    if (this.#metric.determinant() <= 0) {
      return Infinity;
    }
    this.#metric.invert();
    this.#metricDirection.copy(ray.direction).applyMatrix3(this.#metric);
    const a = ray.direction.dot(this.#metricDirection);
    if (a <= 0) {
      return Infinity;
    }
    this.#offset.copy(ray.origin).sub(this.#center);
    this.#metricOffset.copy(this.#offset).applyMatrix3(this.#metric);
    const b = 2 * this.#offset.dot(this.#metricDirection);
    const c = this.#offset.dot(this.#metricOffset) - KERNEL_RADIUS * KERNEL_RADIUS;
    const discriminant = b * b - 4 * a * c;
    if (discriminant < 0) {
      return Infinity;
    }
    const root = Math.sqrt(discriminant);
    let distance = (-b - root) / (2 * a);
    if (distance < 0) {
      distance = (-b + root) / (2 * a);
    }
    return distance >= 0 ? distance : Infinity;
  }
}
