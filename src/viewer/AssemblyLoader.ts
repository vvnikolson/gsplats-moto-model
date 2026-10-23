import { BufferAttribute, type BufferGeometry } from 'three/webgpu';
import { SPZLoader } from 'three/addons/loaders/SPZLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { AssemblyManifest, AssemblyTransform } from './contracts.ts';
import { CompiledSplatAssembly } from './CompiledSplatAssembly.ts';
import { PartRegistry } from './PartRegistry.ts';

/** I/O boundary. A successful load transfers one geometry to AssemblyLoader. */
export interface SplatGeometrySource {
  load(url: string, signal: AbortSignal): Promise<BufferGeometry>;
}

/** Fetch cancellation belongs to this request; SPZ decoding stays in Three's loader. */
export class SPZGeometrySource implements SplatGeometrySource {
  // reusable loader instance, do not create instances for each load
  static readonly #loader = new SPZLoader();

  async load(url: string, signal: AbortSignal): Promise<BufferGeometry> {
    // FileLoader shares in-flight URLs globally. Cancelling an old assembly can otherwise
    // cancel a newer load of the same URLs, even with separate LoadingManagers.
    const response = await fetch(url, { signal });

    if (!response.ok) {
      throw new Error(`Failed to load ${url}: HTTP ${response.status}`);
    }

    const buffer = await response.arrayBuffer();

    signal.throwIfAborted();

    const geometry = await SPZGeometrySource.#loader.parse(buffer);
    if (!geometry) {
      throw new Error(`SPZ decoding returned no geometry: ${url}`);
    }

    if (signal.aborted) {
      geometry.dispose();
      signal.throwIfAborted();
    }

    return geometry;
  }
}

/** Compiles a complete assembly without touching the currently displayed scene. */
export class AssemblyLoader {
  #source: SplatGeometrySource;

  constructor(source: SplatGeometrySource) {
    this.#source = source;
  }

  /** The caller owns the returned assembly; intermediate geometries never escape. */
  async load<K extends string>(
    manifest: AssemblyManifest<K>,
    signal: AbortSignal,
  ): Promise<CompiledSplatAssembly<K>> {
    signal.throwIfAborted();

    const { parts, rootTransform } = manifest;
    const registry = new PartRegistry(parts);
    const transform = validateTransform(rootTransform);

    // Link external signal with internal for immediate Fast-Fail siblings
    const internalController = new AbortController();
    const abortHandler = () => internalController.abort();
    signal.addEventListener('abort', abortHandler, { once: true });

    const allocatedGeometries = new Set<BufferGeometry>();

    try {
      const loadPart = async (key: K, url: string): Promise<BufferGeometry> => {
        // Abort signal: either from outside, or from sibling
        const effectiveSignal = AbortSignal.any([signal, internalController.signal]);

        const geometry = await this.#source.load(url, effectiveSignal);

        // Race: while the promise was resolving, the pipeline could have failed in the sibling branch
        if (effectiveSignal.aborted) {
          geometry.dispose();
          effectiveSignal.throwIfAborted();
        }

        allocatedGeometries.add(geometry);

        const posAttr = geometry.getAttribute('position');
        if (!posAttr || posAttr.count === 0) {
          throw new Error(`Empty or invalid SPZ part: ${key}`);
        }

        // Choose the appropriate array type based on the maximum interactive ID
        const PartIdArrayType = registry.maxInteractiveId > 255 ? Uint16Array : Uint8Array;

        const numericId = registry.numericIdFor(key);
        const partIds = new PartIdArrayType(posAttr.count).fill(numericId);
        geometry.setAttribute('partId', new BufferAttribute(partIds, 1));

        return geometry;
      };

      // Fast-fail: any reject immediately cancels Promise.all
      const geometries = await Promise.all(parts.map((p) => loadPart(p.key, p.url)));

      const merged = mergeGeometries(geometries);
      if (!merged) {
        throw new Error('Assembly parts have incompatible splat attributes.');
      }

      try {
        return new CompiledSplatAssembly(merged, registry, transform);
      } catch (err) {
        merged.dispose();
        throw err;
      }
    } catch (error) {
      // On first error, cancel all background fetches in the network
      internalController.abort();
      throw error;
    } finally {
      signal.removeEventListener('abort', abortHandler);
      // Clean up intermediate BufferGeometry, they are merged or failed
      for (const geom of allocatedGeometries) {
        geom.dispose();
      }
      allocatedGeometries.clear();
    }
  }
}

function validateTransform(transform: AssemblyTransform): AssemblyTransform {
  const rotation = Object.freeze([...transform.rotation] as [number, number, number]);
  const position = Object.freeze([...(transform.position ?? [0, 0, 0])] as [
    number,
    number,
    number,
  ]);
  const scale = transform.scale ?? 1;

  if (![...rotation, ...position, scale].every(Number.isFinite) || scale <= 0) {
    throw new Error('Assembly transform must be finite with a positive scale.');
  }
  return Object.freeze({ rotation, position, scale });
}
