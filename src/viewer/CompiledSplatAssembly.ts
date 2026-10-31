import {
  BufferAttribute,
  Box3,
  DataTexture,
  NearestFilter,
  RedFormat,
  UnsignedByteType,
  Sphere,
  type Vector3,
  type BufferGeometry,
} from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { AssemblyTransform } from './contracts.ts';
import type { PartRegistry } from './PartRegistry.ts';
import { SplatPickIndex } from './SplatPickIndex.ts';
import { compileAnnotationProbes, type AnnotationGeometry } from './annotationProbes.ts';

// GaussianSplat truncates the source Gaussian at two standard deviations.
const KERNEL_RADIUS = 2;

/** Ready resources transferred to the assembly. Callers must not mutate or release them afterward. */
interface CompiledSplatAssemblyResources<K extends string> {
  readonly mergedGeometry: BufferGeometry;
  readonly partIdLookup: DataTexture;
  readonly rootTransform: AssemblyTransform;
  readonly parts: PartRegistry<K>;
  readonly pickIndex: SplatPickIndex;
  readonly localBounds: Sphere;
  readonly partBounds: ReadonlyMap<K, Sphere>;
  readonly annotationProbes: ReadonlyMap<K, AnnotationGeometry>;
}

/**
 * Owns merged source geometry and its ID texture. Consumers must not mutate either.
 * Source indices stay stable; the renderer sorts a separate permutation of them.
 */
export class CompiledSplatAssembly<K extends string> {
  readonly mergedGeometry: BufferGeometry;
  /** Shared byte lookup in linear R8. SplatAssembly owns its TSL decoding. */
  readonly partIdLookup: DataTexture;
  readonly rootTransform: AssemblyTransform;
  readonly parts: PartRegistry<K>;
  readonly pickIndex: SplatPickIndex;
  readonly #localBounds: Sphere;
  readonly #partBounds: ReadonlyMap<K, Sphere>;
  readonly #annotationProbes: ReadonlyMap<K, AnnotationGeometry>;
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
    this.#annotationProbes = resources.annotationProbes;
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

  /** Copies the fixed local anchor; absent annotation geometry leaves target unchanged. */
  copyPartAnnotationAnchor(key: K, target: Vector3): Vector3 | null {
    const geometry = this.#annotationProbes.get(key);
    return geometry ? this.copySplatLocalPosition(geometry.anchor, target) : null;
  }

  /** Visits visibility probes without exposing owned arrays or anchor selection rules. */
  forEachPartAnnotationProbe(key: K, visit: (sourceIndex: number) => void): void {
    const geometry = this.#annotationProbes.get(key);
    if (!geometry) {
      return;
    }
    // Array.forEach would also pass the owned array as a third callback argument.
    for (const sourceIndex of geometry.probes) {
      visit(sourceIndex);
    }
  }

  /** Copies a source position for a probe supplied by this assembly. */
  copySplatLocalPosition(sourceIndex: number, target: Vector3): Vector3 {
    return target.fromBufferAttribute(this.mergedGeometry.getAttribute('position'), sourceIndex);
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
  const partBounds = new Map<K, Sphere>();
  const annotationProbes = new Map<K, AnnotationGeometry>();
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
    if (id !== 0) {
      const annotation = compileAnnotationProbes(geometry, splatCount);
      if (annotation) {
        annotationProbes.set(key, annotation);
      }
    }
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
  let offset = 0;
  for (const [key, id] of parts) {
    const count = geometries.get(key)!.getAttribute('position').count;
    partIds.fill(id, offset, offset + count);
    offset += count;
  }

  const mergedGeometry = mergeGeometries(orderedGeometries);
  if (!mergedGeometry) {
    throw new Error('Assembly parts have incompatible splat attributes.');
  }
  let pickIndex: SplatPickIndex | undefined;
  let partIdLookup: DataTexture | undefined;
  try {
    pickIndex = new SplatPickIndex(mergedGeometry);
    // CPU picking and the texture share these exact bytes; no geometry attribute is needed.
    // Three's WebGPU backend supports byte RedFormat, not byte RedIntegerFormat.
    partIdLookup = new DataTexture(partIds, width, height, RedFormat, UnsignedByteType);
    partIdLookup.name = 'splatPartIds';
    partIdLookup.minFilter = NearestFilter;
    partIdLookup.magFilter = NearestFilter;
    partIdLookup.generateMipmaps = false;
    partIdLookup.needsUpdate = true;
    return new CompiledSplatAssembly({
      mergedGeometry,
      partIdLookup,
      rootTransform: transform,
      parts,
      pickIndex,
      localBounds,
      partBounds,
      annotationProbes,
    });
  } catch (error) {
    // Until construction succeeds, the factory owns every allocated resource.
    partIdLookup?.dispose();
    pickIndex?.dispose();
    mergedGeometry.dispose();
    throw error;
  }
}

/** Computes one source part's AABB, including Gaussian extents, without per-splat objects or ID lookups. */
function computePartBox(geometry: BufferGeometry, target: Box3): void {
  const positions = geometry.getAttribute('position');
  const covariances = geometry.getAttribute('covariance');
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.count; index++) {
    const x = positions.getX(index);
    const y = positions.getY(index);
    const z = positions.getZ(index);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`Nonfinite splat position at index ${index}.`);
    }
    const varianceX = covariances.getComponent(index, 0);
    const covarianceXY = covariances.getComponent(index, 1);
    const covarianceXZ = covariances.getComponent(index, 2);
    const varianceY = covariances.getComponent(index, 3);
    const covarianceYZ = covariances.getComponent(index, 4);
    const varianceZ = covariances.getComponent(index, 5);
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
    // Diagonal covariance gives each axis extent, including rotated ellipsoids.
    // This is a source-space bound; the renderer owns its screen-space filter.
    const rx = KERNEL_RADIUS * Math.sqrt(varianceX);
    const ry = KERNEL_RADIUS * Math.sqrt(varianceY);
    const rz = KERNEL_RADIUS * Math.sqrt(varianceZ);
    minX = Math.min(minX, x - rx);
    minY = Math.min(minY, y - ry);
    minZ = Math.min(minZ, z - rz);
    maxX = Math.max(maxX, x + rx);
    maxY = Math.max(maxY, y + ry);
    maxZ = Math.max(maxZ, z + rz);
  }
  target.min.set(minX, minY, minZ);
  target.max.set(maxX, maxY, maxZ);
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
