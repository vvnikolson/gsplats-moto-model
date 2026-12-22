import type { PartDescriptor, PartViewPreset } from '@/engine/contracts';

/** Identity and optional view data share the lifetime of the loaded assembly. */
interface PartEntry {
  readonly id: number;
  readonly viewPreset: PartViewPreset | undefined;
}

/** Assembly-local byte IDs: 1–255 for interactive parts, zero for noninteractive parts. */
export class PartRegistry<K extends string> {
  #entries = new Map<K, PartEntry>();
  #idToKey: (K | null)[] = [null];

  constructor(parts: readonly PartDescriptor<K>[]) {
    if (parts.length === 0) {
      throw new Error('An assembly must contain at least one part.');
    }

    for (const part of parts) {
      if (this.#entries.has(part.key)) {
        throw new Error(`Duplicate part key: ${part.key}`);
      }

      if (!part.url.trim()) {
        throw new Error(`Missing SPZ URL for ${part.key}`);
      }

      const id = part.interactive ? this.#idToKey.length : 0;
      if (id > 255) {
        throw new Error('An assembly supports at most 255 interactive parts.');
      }

      const preset = part.viewPreset;
      if (
        preset &&
        (preset.direction.length !== 3 ||
          !preset.direction.every(Number.isFinite) ||
          Math.hypot(...preset.direction) === 0 ||
          !Number.isFinite(Math.hypot(...preset.direction)) ||
          !Number.isFinite(preset.distanceFactor ?? 1) ||
          (preset.distanceFactor ?? 1) < 1)
      ) {
        throw new Error(`Invalid view preset for ${part.key}`);
      }
      this.#entries.set(part.key, {
        id,
        viewPreset: preset
          ? Object.freeze({
              direction: Object.freeze([...preset.direction]) as readonly [number, number, number],
              distanceFactor: preset.distanceFactor ?? 1,
            })
          : undefined,
      });
      if (part.interactive) {
        this.#idToKey.push(part.key);
      }
    }
  }

  /** Returns zero for an absent, noninteractive, or cleared part. */
  numericIdFor(key: K | null): number {
    return key === null ? 0 : (this.#entries.get(key)?.id ?? 0);
  }

  /** Returns the immutable tuning snapshot; missing presets use automatic framing. */
  viewPresetFor(key: K): PartViewPreset | undefined {
    return this.#entries.get(key)?.viewPreset;
  }

  /** Iterates keys and byte IDs in manifest order without exposing the mutable map. */
  *[Symbol.iterator](): Generator<[K, number]> {
    for (const [key, entry] of this.#entries) {
      yield [key, entry.id];
    }
  }

  /** Resolves only interactive IDs; zero and unknown IDs yield null. */
  keyForId(id: number): K | null {
    return this.#idToKey[id] ?? null;
  }
}
