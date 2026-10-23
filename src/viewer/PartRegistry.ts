import type { PartDescriptor } from './contracts.ts';

/** Assembly-local ID mapping. Zero always means noninteractive, never a selected part. */
export class PartRegistry<K extends string> {
  #keyToId = new Map<K, number>();
  #idToKey: (K | null)[] = [null];

  constructor(parts: readonly PartDescriptor<K>[]) {
    if (parts.length === 0) {
      throw new Error('An assembly must contain at least one part.');
    }

    for (const part of parts) {
      if (this.#keyToId.has(part.key)) {
        throw new Error(`Duplicate part key: ${part.key}`);
      }

      if (!part.url.trim()) {
        throw new Error(`Missing SPZ URL for ${part.key}`);
      }

      const id = part.interactive ? this.#idToKey.length : 0;

      this.#keyToId.set(part.key, id);
      if (part.interactive) {
        this.#idToKey.push(part.key);
      }
    }
  }

  /** Максимальный назначенный ID (для выбора типа буфера) */
  get maxInteractiveId(): number {
    return this.#idToKey.length - 1;
  }

  /** Returns zero for an absent, noninteractive, or cleared part. */
  numericIdFor(key: K | null): number {
    return key === null ? 0 : (this.#keyToId.get(key) ?? 0);
  }

  /** Resolves only interactive IDs; zero and unknown IDs yield null. */
  keyForId(id: number): K | null {
    return this.#idToKey[id] ?? null;
  }
}
