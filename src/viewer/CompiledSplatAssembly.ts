import {
  BufferAttribute,
  DataTexture,
  NearestFilter,
  RedIntegerFormat,
  UnsignedByteType,
  type BufferGeometry,
} from 'three/webgpu';
import type { AssemblyTransform } from './contracts.ts';
import type { PartRegistry } from './PartRegistry.ts';
import { SplatPickIndex } from './SplatPickIndex.ts';

/**
 * Owns merged source geometry and its ID texture. Consumers must not mutate either.
 * Source indices stay stable; the renderer sorts a separate permutation of them.
 */
export class CompiledSplatAssembly<K extends string> {
  readonly mergedGeometry: BufferGeometry;
  readonly partIdLookup: DataTexture;
  readonly rootTransform: AssemblyTransform;
  readonly parts: PartRegistry<K>;
  readonly splatCount: number;
  readonly pickIndex: SplatPickIndex;
  #disposed = false;

  constructor(geometry: BufferGeometry, parts: PartRegistry<K>, transform: AssemblyTransform) {
    this.mergedGeometry = geometry;
    this.parts = parts;
    this.rootTransform = transform;
    this.splatCount = geometry.getAttribute('position').count;
    this.pickIndex = new SplatPickIndex(geometry);

    // A one-row texture would exceed the GPU's maximum width for this model.
    const width = Math.ceil(Math.sqrt(this.splatCount));
    const height = Math.ceil(this.splatCount / width);
    const texels = new Uint8Array(width * height);
    texels.set(geometry.getAttribute('partId').array);

    // CPU picking and the future shader share the same bytes, including texture padding.
    geometry.setAttribute('partId', new BufferAttribute(texels.subarray(0, this.splatCount), 1));

    this.partIdLookup = new DataTexture(texels, width, height, RedIntegerFormat, UnsignedByteType);
    this.partIdLookup.name = 'splatPartIds';
    this.partIdLookup.minFilter = NearestFilter;
    this.partIdLookup.magFilter = NearestFilter;
    this.partIdLookup.generateMipmaps = false;
    this.partIdLookup.needsUpdate = true;
  }

  /** Resolves an original splat index, never a sorted draw-instance index. */
  partKeyAt(splatIndex: number): K | null {
    if (!Number.isInteger(splatIndex) || splatIndex < 0 || splatIndex >= this.splatCount) {
      return null;
    }

    return this.parts.keyForId(this.mergedGeometry.getAttribute('partId').getX(splatIndex));
  }

  /** Releases the owned source geometry and texture exactly once. */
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
