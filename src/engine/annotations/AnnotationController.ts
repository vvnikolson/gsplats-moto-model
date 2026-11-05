import type { UnsubscribeFn } from '../contracts.ts';
import { EMPTY_ANNOTATION_SNAPSHOT, type AnnotationFrame } from './public.ts';
import type { AnnotationObservation, AnnotationProjector } from './contracts.ts';

/** One committed publication. Snapshot and deadline always change together. */
interface AnnotationPublication<K extends string> {
  readonly frame: AnnotationFrame<K>;
  readonly nextUpdateAt: number | null;
}

/** Publishes assembly observations without owning the projector or scheduling GPU work. */
export class AnnotationController<K extends string> {
  #source: AnnotationProjector<K> | null = null;
  #disposed = false;
  #publication: AnnotationPublication<K> = Object.freeze({
    frame: Object.freeze({ timeMs: 0, snapshot: EMPTY_ANNOTATION_SNAPSHOT }),
    nextUpdateAt: null,
  });
  readonly #listeners = new Set<(frame: AnnotationFrame<K>) => void>();
  readonly #onError: (error: unknown) => void;

  constructor(onError: (error: unknown) => void) {
    this.#onError = onError;
  }

  get nextUpdateAt(): number | null {
    return this.#publication.nextUpdateAt;
  }

  /** A successful asset commit retires old labels before the next rendered observation. */
  setSource(source: AnnotationProjector<K> | null): void {
    if (this.#disposed || source === this.#source) {
      return;
    }
    this.#source = source;
    this.#commit({ snapshot: EMPTY_ANNOTATION_SNAPSHOT, nextUpdateAt: null });
  }

  observe(timeMs: number): void {
    if (this.#disposed || !this.#source) {
      return;
    }
    this.#commit(this.#source.project(timeMs), timeMs);
  }

  reset(): void {
    if (this.#disposed) {
      return;
    }
    this.#source?.reset();
    this.#commit({ snapshot: EMPTY_ANNOTATION_SNAPSHOT, nextUpdateAt: null });
  }

  onAnnotations(callback: (frame: AnnotationFrame<K>) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    this.#listeners.add(callback);
    this.#notify(callback, this.#publication.frame);
    return () => {
      this.#listeners.delete(callback);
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

  #commit(observation: AnnotationObservation<K>, timeMs = this.#publication.frame.timeMs): void {
    const changed = observation.snapshot !== this.#publication.frame.snapshot;
    const frame = changed
      ? Object.freeze({ timeMs, snapshot: observation.snapshot })
      : this.#publication.frame;
    this.#publication = Object.freeze({ frame, nextUpdateAt: observation.nextUpdateAt });
    if (changed) {
      for (const callback of this.#listeners) {
        // A subscriber may hide the viewport or replace the source during publication.
        if (this.#publication.frame !== frame) {
          break;
        }
        this.#notify(callback, frame);
      }
    }
  }

  #notify(callback: (frame: AnnotationFrame<K>) => void, frame: AnnotationFrame<K>): void {
    try {
      callback(frame);
    } catch (error: unknown) {
      this.#onError(error);
    }
  }
}
