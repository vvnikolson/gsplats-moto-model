import type { PartKey, PartPointerEvent } from './contracts.ts';

/** Browser coordinates. Normalization happens at picking time, after any resize. */
interface PointerPosition {
  readonly clientX: number;
  readonly clientY: number;
}

/** Dependencies are fixed when the viewer connects pointer input to the scene. */
export interface InteractionOptions {
  readonly element: HTMLElement;
  readonly pick: (position: PointerPosition) => PartKey | null;
  readonly invalidate: () => void;
  readonly emit: (event: PartPointerEvent) => void;
}

/** Adapts DOM events into semantic hits. It never changes the scene or selection. */
export class InteractionController {
  #options: InteractionOptions;
  #listeners = new AbortController();
  #pointer: PointerPosition | null = null;
  #pressed: { pointerId: number; origin: PointerPosition; maxDistanceSquared: number } | null =
    null;
  #clicks: PointerPosition[] = [];
  #hovered: PartKey | null = null;
  #hoverPending = false;

  constructor(options: InteractionOptions) {
    this.#options = options;
    const listenerOptions = { signal: this.#listeners.signal };
    options.element.addEventListener('pointermove', this.#onMove, listenerOptions);
    options.element.addEventListener('pointerdown', this.#onDown, listenerOptions);
    options.element.addEventListener('pointerup', this.#onUp, listenerOptions);
    options.element.addEventListener('pointerleave', this.#onLeave, listenerOptions);
    options.element.addEventListener('pointercancel', this.#onCancel, listenerOptions);
  }

  /** Called once per requested frame, after the camera's world matrix is current. */
  update(): void {
    if (this.#listeners.signal.aborted) {
      return;
    }

    const pointer = this.#pointer;
    if (this.#hoverPending) {
      this.#hoverPending = false;
      this.#setHovered(pointer ? this.#options.pick(pointer) : null);
    }

    const clicks = this.#clicks.splice(0);
    for (const position of clicks) {
      // A click at the hover position shares the same hit and avoids another full raycast.
      const partKey =
        position.clientX === pointer?.clientX && position.clientY === pointer?.clientY
          ? this.#hovered
          : this.#options.pick(position);

      this.#options.emit({ type: 'click', partKey });
    }
  }

  /** Camera, viewport, or assembly changed. Highlight-only renders do not call this. */
  invalidateView(): void {
    if (this.#listeners.signal.aborted) {
      return;
    }

    this.#hoverPending = true;
    this.#options.invalidate();
  }

  /** Discards input queued for the previous assembly and rechecks the current pointer. */
  reset(): void {
    if (this.#listeners.signal.aborted) {
      return;
    }

    this.#clicks.length = 0;
    this.#pressed = null;
    this.#setHovered(null);
    this.invalidateView();
  }

  /** Disconnects all DOM listeners; no callbacks are sent during destruction. */
  dispose(): void {
    this.#listeners.abort();
    this.#pointer = null;
    this.#pressed = null;
    this.#clicks.length = 0;
    this.#hoverPending = false;
  }

  #setHovered(partKey: PartKey | null): void {
    if (partKey === this.#hovered) {
      return;
    }

    this.#hovered = partKey;
    this.#options.emit({ type: 'hover', partKey });
  }

  #recordMovement(event: PointerEvent): void {
    if (this.#pressed?.pointerId !== event.pointerId) {
      return;
    }

    const dx = event.clientX - this.#pressed.origin.clientX;
    const dy = event.clientY - this.#pressed.origin.clientY;
    this.#pressed.maxDistanceSquared = Math.max(
      this.#pressed.maxDistanceSquared,
      dx * dx + dy * dy,
    );
  }

  #onMove = (event: PointerEvent): void => {
    if (!event.isPrimary) {
      return;
    }

    this.#pointer = { clientX: event.clientX, clientY: event.clientY };
    this.#recordMovement(event);
    this.invalidateView();
  };

  #onDown = (event: PointerEvent): void => {
    this.#pressed =
      event.isPrimary && event.button === 0
        ? {
            pointerId: event.pointerId,
            origin: { clientX: event.clientX, clientY: event.clientY },
            maxDistanceSquared: 0,
          }
        : null;
  };

  #onUp = (event: PointerEvent): void => {
    if (this.#pressed?.pointerId !== event.pointerId) {
      return;
    }
    this.#recordMovement(event);
    // A drag that returns to its starting point is still a drag, not a click.
    if (this.#pressed.maxDistanceSquared <= 25) {
      this.#clicks.push({ clientX: event.clientX, clientY: event.clientY });
      this.#options.invalidate();
    }
    this.#pressed = null;
  };

  #onLeave = (): void => {
    this.#pointer = null;
    this.invalidateView();
  };

  #onCancel = (): void => {
    this.#pressed = null;
    this.#onLeave();
  };
}
