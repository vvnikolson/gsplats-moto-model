import type { AnnotationPresentation, PresentedAnnotation } from './AnnotationPresentation.ts';

/** Browser clock capabilities, injectable so callback order and cleanup can be tested. */
export interface AnnotationClock {
  readonly now: () => number;
  readonly request: (callback: (timeMs: number) => void) => number;
  readonly cancel: (id: number) => void;
}

/** Local UI scheduling. The viewer publishes data and never receives animation deadlines. */
export class AnnotationDriver<K extends string> {
  readonly #presentation: AnnotationPresentation<K>;
  readonly #clock: AnnotationClock;
  readonly #publish: (pins: readonly PresentedAnnotation<K>[]) => void;
  #requestId: number | null = null;
  #lastTimeMs = 0;
  #state: 'ready' | 'suspended' | 'disposed' = 'ready';

  constructor(
    presentation: AnnotationPresentation<K>,
    clock: AnnotationClock,
    publish: (pins: readonly PresentedAnnotation<K>[]) => void,
  ) {
    this.#presentation = presentation;
    this.#clock = clock;
    this.#publish = publish;
  }

  /** Fresh observations are applied now, not deferred to a newly requested next-frame callback. */
  update(timeMs = this.#clock.now()): void {
    if (this.#state === 'ready') {
      this.#advance(timeMs);
    }
  }

  suspend(): void {
    if (this.#state === 'disposed') {
      return;
    }
    this.#state = 'suspended';
    this.#cancel();
    this.#presentation.reset();
    this.#publish([]);
  }

  resume(): void {
    if (this.#state === 'disposed') {
      return;
    }
    this.#state = 'ready';
    this.update();
  }

  dispose(): void {
    this.#state = 'disposed';
    this.#cancel();
    this.#presentation.reset();
  }

  #advance(timeMs: number): void {
    // Replayed observations and UI callbacks may arrive in either order. Never rewind time.
    timeMs = Math.max(timeMs, this.#lastTimeMs);
    this.#lastTimeMs = timeMs;
    const result = this.#presentation.advance(timeMs);
    this.#publish(result.pins);
    if (result.animating) {
      if (this.#requestId === null) {
        this.#requestId = this.#clock.request(this.#tick);
      }
    } else {
      this.#cancel();
    }
  }

  #tick = (timeMs: number): void => {
    this.#requestId = null;
    if (this.#state === 'ready') {
      this.#advance(timeMs);
    }
  };

  #cancel(): void {
    if (this.#requestId !== null) {
      this.#clock.cancel(this.#requestId);
    }
    this.#requestId = null;
  }
}
