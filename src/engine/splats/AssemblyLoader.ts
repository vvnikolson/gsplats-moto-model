import type { BufferGeometry } from 'three/webgpu';
import { SPZLoader } from 'three/addons/loaders/SPZLoader.js';
import type { AssemblyManifest, AssemblyTransform } from '@/engine/contracts';
import {
  compileSplatAssembly,
  type CompiledSplatAssembly,
} from '@/engine/splats/CompiledSplatAssembly';
import { PartRegistry } from '@/engine/splats/PartRegistry';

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

/** Loads source parts and delegates their compilation without touching the displayed scene. */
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

    // All parts share cancellation from the caller or a failed sibling.
    const internalController = new AbortController();
    const effectiveSignal = AbortSignal.any([signal, internalController.signal]);

    const allocatedGeometries = new Set<BufferGeometry>();

    try {
      const loadPart = async (key: K, url: string): Promise<readonly [K, BufferGeometry]> => {
        const geometry = await this.#source.load(url, effectiveSignal);

        // A source may finish decoding after cancellation or a sibling's failure.
        if (effectiveSignal.aborted) {
          geometry.dispose();
          effectiveSignal.throwIfAborted();
        }

        allocatedGeometries.add(geometry);

        return [key, geometry];
      };

      const geometries = new Map(await Promise.all(parts.map((p) => loadPart(p.key, p.url))));
      return compileSplatAssembly(geometries, registry, transform);
    } catch (error) {
      // Promise.all rejects immediately; cancel siblings that are still loading.
      internalController.abort();
      throw error;
    } finally {
      // Compilation borrows source geometries; this loader always releases them.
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
