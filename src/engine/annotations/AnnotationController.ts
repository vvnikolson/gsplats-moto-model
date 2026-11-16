import type { UnsubscribeFn } from '../contracts.ts';
import { EMPTY_ANNOTATION_SNAPSHOT, type AnnotationSnapshot } from './index.ts';
import type { AnnotationObservation, AnnotationProjector } from './contracts.ts';

/** One committed publication. Snapshot and deadline always change together. */
interface AnnotationPublication<K extends string> {
  readonly snapshot: AnnotationSnapshot<K>;
  readonly nextUpdateAt: number | null;
}

/** Publishes assembly observations without owning the projector or scheduling GPU work. */
export class AnnotationController<K extends string> {
  #source: AnnotationProjector<K> | null = null;
  #disposed = false;
  #publication: AnnotationPublication<K> = Object.freeze({
    snapshot: EMPTY_ANNOTATION_SNAPSHOT,
    nextUpdateAt: null,
  });
  readonly #listeners = new Set<(snapshot: AnnotationSnapshot<K>) => void>();
  readonly #onError: (error: unknown) => void;

  constructor(onError: (error: unknown) => void) {
    this.#onError = onError;
  }

  get nextUpdateAt(): number | null {
    return this.#source && this.#listeners.size > 0 ? this.#publication.nextUpdateAt : null;
  }

  /** A successful asset commit retires old labels before the next rendered observation. */
  setSource(source: AnnotationProjector<K> | null): void {
    if (this.#disposed || source === this.#source) {
      return;
    }
    this.#source = source;
    this.#commit({
      snapshot: EMPTY_ANNOTATION_SNAPSHOT,
      nextUpdateAt: this.#listeners.size ? 0 : null,
    });
  }

  observe(timeMs: number): void {
    if (this.#disposed || !this.#source || this.#listeners.size === 0) {
      return;
    }
    this.#commit(this.#source.project(timeMs));
  }

  reset(): void {
    if (this.#disposed) {
      return;
    }
    this.#source?.reset();
    this.#commit({
      snapshot: EMPTY_ANNOTATION_SNAPSHOT,
      nextUpdateAt: this.#listeners.size ? 0 : null,
    });
  }

  onAnnotations(callback: (snapshot: AnnotationSnapshot<K>) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    if (this.#listeners.size === 0) {
      // The engine already polls deadlines. Resume sampling without waking the GPU or camera.
      this.#publication = Object.freeze({ snapshot: EMPTY_ANNOTATION_SNAPSHOT, nextUpdateAt: 0 });
    }
    this.#listeners.add(callback);
    this.#notify(callback, this.#publication.snapshot);
    return () => {
      if (this.#listeners.delete(callback) && this.#listeners.size === 0) {
        this.reset();
      }
    };
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#source = null;
    this.#listeners.clear();
    this.#commit({ snapshot: EMPTY_ANNOTATION_SNAPSHOT, nextUpdateAt: null });
  }

  #commit(observation: AnnotationObservation<K>): void {
    const { snapshot, nextUpdateAt } = observation;
    const changed = snapshot !== this.#publication.snapshot;
    this.#publication = Object.freeze({ snapshot, nextUpdateAt });
    if (changed) {
      for (const callback of this.#listeners) {
        // A subscriber may hide the viewport or replace the source during publication.
        if (this.#publication.snapshot !== snapshot) {
          break;
        }
        this.#notify(callback, snapshot);
      }
    }
  }

  #notify(
    callback: (snapshot: AnnotationSnapshot<K>) => void,
    snapshot: AnnotationSnapshot<K>,
  ): void {
    try {
      callback(snapshot);
    } catch (error: unknown) {
      this.#onError(error);
    }
  }
}
