import {
  BufferAttribute,
  Box3,
  DataTexture,
  NearestFilter,
  RedFormat,
  UnsignedByteType,
  Sphere,
  type BufferGeometry,
} from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { AssemblyTransform } from '../contracts.ts';
import type { PartRegistry } from './PartRegistry.ts';
import type { Bounds3 } from '../../math/geometry.ts';
import { includeSplatBounds } from '../../math/splat-bounds.ts';
import { SplatBVH } from '../../math/splat-bvh.ts';
import { partitionSplatIndices } from '../../math/spatial-partition.ts';
import { sampleSpatialRegions } from '../../math/spatial-sampling.ts';

/** Assembly-local projection data. Engine consumers borrow it read-only. */
export interface CompiledAnnotations<K extends string> {
  readonly sourceId: string;
  /** Center and radius of the full assembly in source coordinates. */
  readonly localBounds: readonly [x: number, y: number, z: number, radius: number];
  /** Boxes stay separate so coverage preserves gaps. */
  readonly coverage: readonly Bounds3[];
  readonly parts: readonly {
    readonly partKey: K;
    /** Each region stores the anchor XYZ followed by one or more probe XYZs in sampling order. */
    readonly regions: readonly Float64Array[];
  }[];
}

/** Ready resources transferred to the assembly. Callers must not mutate or release them afterward. */
interface CompiledSplatAssemblyResources<K extends string> {
  readonly mergedGeometry: BufferGeometry;
  readonly partIdLookup: DataTexture;
  readonly rootTransform: AssemblyTransform;
  readonly parts: PartRegistry<K>;
  readonly pickIndex: SplatBVH;
  readonly localBounds: Sphere;
  readonly partBounds: ReadonlyMap<K, Sphere>;
  readonly annotations: CompiledAnnotations<K>;
}

/**
 * Owns merged source geometry, its ID texture and CPU BVH. Consumers borrow them.
 * Source indices stay stable; the renderer sorts a separate permutation of them.
 */
export class CompiledSplatAssembly<K extends string> {
  readonly mergedGeometry: BufferGeometry;
  /** Shared byte lookup in linear R8. SplatAssembly owns its TSL decoding. */
  readonly partIdLookup: DataTexture;
  readonly rootTransform: AssemblyTransform;
  readonly parts: PartRegistry<K>;
  /** Borrows source buffers and must be released before the merged geometry. */
  readonly pickIndex: SplatBVH;
  readonly #localBounds: Sphere;
  readonly #partBounds: ReadonlyMap<K, Sphere>;
  readonly annotations: CompiledAnnotations<K>;
  #disposed = false;

  /** Takes ownership of ready resources without compiling or copying them. */
  constructor(resources: CompiledSplatAssemblyResources<K>) {
    this.mergedGeometry = resources.mergedGeometry;
    this.partIdLookup = resources.partIdLookup;
    this.rootTransform = resources.rootTransform;
    this.parts = resources.parts;
    this.pickIndex = resources.pickIndex;
    this.#localBounds = resources.localBounds;
    this.#partBounds = resources.partBounds;
    this.annotations = resources.annotations;
  }

  /** Source count excludes unused texels at the end of the ID texture. */
  get splatCount(): number {
    return this.mergedGeometry.getAttribute('position').count;
  }

  /** Copies assembly bounds in source coordinates, including noninteractive and faint splats. */
  getLocalBounds(target: Sphere): Sphere {
    return target.copy(this.#localBounds);
  }

  /** Copies local bounds into target; unknown and noninteractive keys return null without changing it. */
  getPartLocalBounds(key: K, target: Sphere): Sphere | null {
    if (this.parts.numericIdFor(key) === 0) {
      return null;
    }
    const bounds = this.#partBounds.get(key);
    return bounds ? target.copy(bounds) : null;
  }

  /** Resolves an original splat index, never a sorted draw-instance index. */
  partKeyAt(splatIndex: number): K | null {
    if (!Number.isInteger(splatIndex) || splatIndex < 0 || splatIndex >= this.splatCount) {
      return null;
    }

    return this.parts.keyForId(this.partIdLookup.image.data![splatIndex]!);
  }

  /** Releases the owned merged geometry, texture, and pick index exactly once. */
  dispose(): void {
    if (this.#disposed) {
      return;
    }

    this.#disposed = true;
    this.pickIndex.dispose();
    this.partIdLookup.dispose();
    this.mergedGeometry.dispose();
  }
}

/** Borrows source parts, validates their bounds, and returns one owned assembly. Sources stay caller-owned. */
export function compileSplatAssembly<K extends string>(
  geometries: ReadonlyMap<K, BufferGeometry>,
  parts: PartRegistry<K>,
  transform: AssemblyTransform,
): CompiledSplatAssembly<K> {
  const orderedGeometries: BufferGeometry[] = [];
  const ranges: { key: K; id: number; start: number; end: number }[] = [];
  const partBounds = new Map<K, Sphere>();
  const wholeBox = new Box3();
  const partBox = new Box3();
  let splatCount = 0;
  // The registry owns ordering and identity, regardless of download or map insertion order.
  for (const [key, id] of parts) {
    const geometry = geometries.get(key);
    if (!geometry) {
      throw new Error(`Missing source geometry for part: ${key}`);
    }
    const count = validateSourceGeometry(geometry);
    computePartBox(geometry, partBox);
    ranges.push({ key, id, start: splatCount, end: splatCount + count });
    splatCount += count;
    partBounds.set(key, sphereFromBox(partBox, new Sphere()));
    wholeBox.union(partBox);
    orderedGeometries.push(geometry);
  }
  if (orderedGeometries.length !== geometries.size) {
    throw new Error('Source geometry keys must match the part registry.');
  }
  const localBounds = sphereFromBox(wholeBox, new Sphere());

  // A one-row texture would exceed the GPU's maximum width for this model.
  const width = Math.ceil(Math.sqrt(splatCount));
  const height = Math.ceil(splatCount / width);
  const partIds = new Uint8Array(width * height);
  const mergedGeometry = mergeGeometries(orderedGeometries);
  if (!mergedGeometry) {
    throw new Error('Assembly parts have incompatible splat attributes.');
  }
  let pickIndex: SplatBVH | undefined;
  let partIdLookup: DataTexture | undefined;
  try {
    const positions = numericAttribute(mergedGeometry.getAttribute('position') as BufferAttribute);
    const covariances = numericAttribute(
      mergedGeometry.getAttribute('covariance') as BufferAttribute,
    );
    const colors = mergedGeometry.getAttribute('color');
    const indices = new Uint32Array(splatCount);
    const annotationParts: CompiledAnnotations<K>['parts'][number][] = [];
    let eligible = 0;
    for (const { key, id, start, end } of ranges) {
      partIds.fill(id, start, end);
      const firstEligible = eligible;
      for (let index = start; index < end; index++) {
        const covariance = index * 6;
        if (
          colors.getW(index) >= 0.2 &&
          Math.max(
            covariances[covariance]!,
            covariances[covariance + 3]!,
            covariances[covariance + 5]!,
          ) > 0
        ) {
          indices[eligible++] = index;
        }
      }
      if (id === 0 || firstEligible === eligible) {
        continue;
      }
      // The sampler sorts its own copy. The BVH later consumes and permutes the original indices.
      const regions = sampleSpatialRegions(
        positions,
        Array.from(indices.subarray(firstEligible, eligible)),
        0,
      )!;
      annotationParts.push({
        partKey: key,
        regions: regions.map(({ anchor, probes }) => {
          const points = new Float64Array((probes.length + 1) * 3);
          let offset = 0;
          for (const index of [anchor, ...probes]) {
            const source = index * 3;
            points[offset++] = positions[source]!;
            points[offset++] = positions[source + 1]!;
            points[offset++] = positions[source + 2]!;
          }
          return points;
        }),
      });
    }
    pickIndex = new SplatBVH(positions, covariances, indices.subarray(0, eligible));
    // CPU picking and the texture share these exact bytes; no geometry attribute is needed.
    // Three's WebGPU backend supports byte RedFormat, not byte RedIntegerFormat.
    partIdLookup = new DataTexture(partIds, width, height, RedFormat, UnsignedByteType);
    partIdLookup.name = 'splatPartIds';
    partIdLookup.minFilter = NearestFilter;
    partIdLookup.magFilter = NearestFilter;
    partIdLookup.generateMipmaps = false;
    partIdLookup.needsUpdate = true;
    // Coverage uses the whole cloud, including splats excluded from picking.
    const coverageIndices = new Uint32Array(splatCount);
    for (let index = 0; index < splatCount; index++) {
      coverageIndices[index] = index;
    }
    const coverage = partitionSplatIndices(positions, coverageIndices, 4).map((block) => {
      const box: Bounds3 = {
        min: { x: Infinity, y: Infinity, z: Infinity },
        max: { x: -Infinity, y: -Infinity, z: -Infinity },
      };
      for (const index of block) {
        includeSplatBounds(positions, covariances, index, box);
      }
      return box;
    });
    const { x, y, z } = localBounds.center;
    return new CompiledSplatAssembly({
      mergedGeometry,
      partIdLookup,
      rootTransform: transform,
      parts,
      pickIndex,
      localBounds,
      partBounds,
      annotations: {
        sourceId: crypto.randomUUID(),
        localBounds: [x, y, z, localBounds.radius],
        parts: annotationParts,
        coverage,
      },
    });
  } catch (error) {
    // Until construction succeeds, the factory owns every allocated resource.
    partIdLookup?.dispose();
    pickIndex?.dispose();
    mergedGeometry.dispose();
    throw error;
  }
}

/** Borrows packed values, decoding normalized integers without rounding to Float32. */
function numericAttribute(attribute: BufferAttribute): ArrayLike<number> {
  if (!attribute.normalized) {
    return attribute.array;
  }
  return Float64Array.from(attribute.array, (_, offset) =>
    attribute.getComponent(Math.floor(offset / attribute.itemSize), offset % attribute.itemSize),
  );
}

/** Computes one source part's AABB, including Gaussian extents, without per-splat objects or ID lookups. */
function computePartBox(geometry: BufferGeometry, target: Box3): void {
  const positions = numericAttribute(geometry.getAttribute('position') as BufferAttribute);
  const covariances = numericAttribute(geometry.getAttribute('covariance') as BufferAttribute);
  target.makeEmpty();
  // Reuse one numerical output for the complete part, then copy it into the scene bounds.
  const bounds = {
    min: { x: target.min.x, y: target.min.y, z: target.min.z },
    max: { x: target.max.x, y: target.max.y, z: target.max.z },
  };
  for (let index = 0; index < positions.length / 3; index++) {
    const x = positions[index * 3]!;
    const y = positions[index * 3 + 1]!;
    const z = positions[index * 3 + 2]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`Nonfinite splat position at index ${index}.`);
    }
    const varianceX = covariances[index * 6]!;
    const covarianceXY = covariances[index * 6 + 1]!;
    const covarianceXZ = covariances[index * 6 + 2]!;
    const varianceY = covariances[index * 6 + 3]!;
    const covarianceYZ = covariances[index * 6 + 4]!;
    const varianceZ = covariances[index * 6 + 5]!;
    if (
      !Number.isFinite(varianceX) ||
      !Number.isFinite(covarianceXY) ||
      !Number.isFinite(covarianceXZ) ||
      !Number.isFinite(varianceY) ||
      !Number.isFinite(covarianceYZ) ||
      !Number.isFinite(varianceZ)
    ) {
      throw new Error(`Nonfinite splat covariance at index ${index}.`);
    }
    if (varianceX < 0 || varianceY < 0 || varianceZ < 0) {
      throw new Error(`Negative splat variance at index ${index}.`);
    }
    includeSplatBounds(positions, covariances, index, bounds);
  }
  target.min.set(bounds.min.x, bounds.min.y, bounds.min.z);
  target.max.set(bounds.max.x, bounds.max.y, bounds.max.z);
}

/** Checks each source before merging, so mismatched part counts cannot cancel each other out. */
function validateSourceGeometry(geometry: BufferGeometry): number {
  const positions = geometry.getAttribute('position');
  const covariances = geometry.getAttribute('covariance');
  const colors = geometry.getAttribute('color');
  if (
    !(positions instanceof BufferAttribute) ||
    positions.itemSize !== 3 ||
    !Number.isInteger(positions.count) ||
    positions.count === 0 ||
    !(covariances instanceof BufferAttribute) ||
    covariances.itemSize !== 6 ||
    covariances.count !== positions.count ||
    !(colors instanceof BufferAttribute) ||
    colors.itemSize !== 4 ||
    colors.count !== positions.count
  ) {
    throw new Error('SPZ parts require matching position, covariance, and color attributes.');
  }
  if (geometry.hasAttribute('partId')) {
    throw new Error('Part IDs belong to assembly compilation, not source geometry.');
  }
  return positions.count;
}

/** Makes a conservative sphere around an AABB and rejects overflowing source data. */
function sphereFromBox(box: Box3, target: Sphere): Sphere {
  const sphere = box.getBoundingSphere(target);
  if (
    !Number.isFinite(sphere.center.x) ||
    !Number.isFinite(sphere.center.y) ||
    !Number.isFinite(sphere.center.z) ||
    !Number.isFinite(sphere.radius)
  ) {
    throw new Error('Splat bounds must be finite.');
  }
  return sphere;
}
