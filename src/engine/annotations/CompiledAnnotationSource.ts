import type { BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three/webgpu';
import {
  includeSplatBounds,
  partitionSplatIndices,
  type Bounds3,
  type SpatialRegion,
} from '../../math/index.ts';
import { numericAttribute } from '../geometry/numericAttribute.ts';
import { compileAnnotationProbes } from './annotationProbes.ts';
import type { AnnotationSourceData, AnnotationSourcePart } from './contracts.ts';

/** Owns compact annotation data; borrows positions and bounds from the compiled assembly. */
class CompiledAnnotationSource<K extends string> implements AnnotationSourceData<K> {
  readonly sourceId = crypto.randomUUID();
  readonly #regions: ReadonlyMap<K, readonly SpatialRegion[]>;
  readonly #coverage: readonly Bounds3[];
  readonly #positions: BufferAttribute;
  readonly #bounds: Sphere;

  constructor(parts: Iterable<AnnotationSourcePart<K>>, geometry: BufferGeometry, bounds: Sphere) {
    const regions = new Map<K, readonly SpatialRegion[]>();
    let offset = 0;
    for (const part of parts) {
      if (part.interactive) {
        const sampled = compileAnnotationProbes(part.geometry, offset);
        if (sampled) {
          regions.set(part.partKey, sampled);
        }
      }
      offset += part.geometry.getAttribute('position').count;
    }
    this.#regions = regions;
    this.#positions = geometry.getAttribute('position') as BufferAttribute;
    this.#bounds = bounds;
    const positions = numericAttribute(this.#positions);
    const covariances = numericAttribute(geometry.getAttribute('covariance') as BufferAttribute);
    // Coverage includes body and faint splats, unlike anchors and the pick index.
    this.#coverage = partitionSplatIndices(
      positions,
      Array.from({ length: this.#positions.count }, (_, index) => index),
      4,
    ).map((indices) => {
      const box: Bounds3 = {
        min: { x: Infinity, y: Infinity, z: Infinity },
        max: { x: -Infinity, y: -Infinity, z: -Infinity },
      };
      for (const index of indices) {
        includeSplatBounds(positions, covariances, index, box);
      }
      return box;
    });
  }

  get coverageCount(): number {
    return this.#coverage.length;
  }

  forEachPart(visit: (partKey: K, regionCount: number) => void): void {
    for (const [key, regions] of this.#regions) {
      visit(key, regions.length);
    }
  }

  copyAnchor(key: K, regionId: number, target: Vector3): Vector3 | null {
    const region = this.#regions.get(key)?.[regionId];
    return region ? target.fromBufferAttribute(this.#positions, region.anchor) : null;
  }

  forEachProbe(key: K, regionId: number, visit: (x: number, y: number, z: number) => void): void {
    const region = this.#regions.get(key)?.[regionId];
    if (!region) {
      return;
    }
    // Pass only numbers. Array callbacks must never expose owned arrays or indices.
    for (const index of region.probes) {
      visit(this.#positions.getX(index), this.#positions.getY(index), this.#positions.getZ(index));
    }
  }

  copyCoverageBox<T extends Bounds3>(index: number, target: T): T | null {
    const box = this.#coverage[index];
    if (!box) {
      return null;
    }
    Object.assign(target.min, box.min);
    Object.assign(target.max, box.max);
    return target;
  }

  copyLocalBounds(target: Sphere): Sphere {
    return target.copy(this.#bounds);
  }
}

/** Compiles once after merging; the caller retains ownership of all borrowed geometry. */
export function compileAnnotationSource<K extends string>(
  parts: Iterable<AnnotationSourcePart<K>>,
  geometry: BufferGeometry,
  bounds: Sphere,
): AnnotationSourceData<K> {
  return new CompiledAnnotationSource(parts, geometry, bounds);
}
