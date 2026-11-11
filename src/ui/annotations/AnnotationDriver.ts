import {
  EMPTY_ANNOTATION_PRESENTATION,
  type AnnotationPresentation,
  type AnnotationPresentationResult,
} from './AnnotationPresentation.ts';

/** Browser clock capabilities, injectable so callback order and cleanup can be tested. */
export interface AnnotationClock {
  /** A monotonic document-frame time shared by immediate updates and queued callbacks. */
  readonly now: () => number;
  /** Queues a callback; it must not run synchronously inside request(). */
  readonly request: (callback: () => void) => number;
  readonly cancel: (id: number) => void;
}

/** Local UI scheduling. The viewer publishes data and never receives animation deadlines. */
export class AnnotationDriver<K extends string> {
  readonly #presentation: AnnotationPresentation<K>;
  readonly #clock: AnnotationClock;
  readonly #publish: (result: AnnotationPresentationResult<K>) => void;
  #requestId: number | null = null;
  #state: 'ready' | 'suspended' | 'disposed' = 'ready';

  constructor(
    presentation: AnnotationPresentation<K>,
    clock: AnnotationClock,
    publish: (result: AnnotationPresentationResult<K>) => void,
  ) {
    this.#presentation = presentation;
    this.#clock = clock;
    this.#publish = publish;
  }

  /** Fresh observations are applied now, not deferred to a newly requested next-frame callback. */
  update(): void {
    if (this.#state === 'ready') {
      this.#advance();
    }
  }

  suspend(): void {
    if (this.#state !== 'ready') {
      return;
    }
    this.#state = 'suspended';
    this.#cancel();
    this.#presentation.reset();
    this.#publish(EMPTY_ANNOTATION_PRESENTATION);
  }

  resume(): void {
    if (this.#state !== 'suspended') {
      return;
    }
    this.#state = 'ready';
    this.update();
  }

  dispose(): void {
    if (this.#state === 'disposed') {
      return;
    }
    this.#state = 'disposed';
    this.#cancel();
    this.#presentation.reset();
  }

  #advance(): void {
    const result = this.#presentation.advance(this.#clock.now());
    // Commit scheduling before calling subscribers. A nested update or disposal owns the last word.
    if (result.animating) {
      if (this.#requestId === null) {
        this.#requestId = this.#clock.request(this.#tick);
      }
    } else {
      this.#cancel();
    }
    this.#publish(result);
  }

  #tick = (): void => {
    this.#requestId = null;
    if (this.#state === 'ready') {
      this.#advance();
    }
  };

  #cancel(): void {
    if (this.#requestId !== null) {
      this.#clock.cancel(this.#requestId);
    }
    this.#requestId = null;
  }
}
