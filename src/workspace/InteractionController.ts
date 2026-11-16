import type { PartPointerEvent } from '../engine/index.ts';

/** Browser coordinates. Normalization happens at picking time, after any resize. */
interface PointerPosition {
  readonly clientX: number;
  readonly clientY: number;
}

/** Dependencies are fixed when the viewer connects pointer input to the scene. */
export interface InteractionOptions<K extends string> {
  readonly element: HTMLElement;
  readonly pick: (position: PointerPosition) => K | null;
  /** The displayed view permits hover, including input that has not moved it. */
  readonly canHover: () => boolean;
  readonly invalidate: () => void;
  readonly emit: (event: PartPointerEvent<K>) => void;
}

/** Adapts DOM events into semantic hits. It never changes the scene or selection. */
export class InteractionController<K extends string> {
  #options: InteractionOptions<K>;
  #listeners = new AbortController();
  #pointer: PointerPosition | null = null;
  #pressed: { pointerId: number; origin: PointerPosition; maxDistanceSquared: number } | null =
    null;
  #clicks: PointerPosition[] = [];
  #hovered: K | null = null;
  #hoverPending = false;
  #enabled = true;

  constructor(options: InteractionOptions<K>) {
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
    if (this.#listeners.signal.aborted || !this.#enabled) {
      return;
    }

    const pointer = this.#pointer;
    let hoverHit: K | null | undefined;
    if (!this.#options.canHover()) {
      // Keep the pending query until navigation, including damping, has settled.
      this.#setHovered(null);
    } else if (this.#hoverPending) {
      this.#hoverPending = false;
      hoverHit = pointer ? this.#options.pick(pointer) : null;
      this.#setHovered(hoverHit);
    }

    const clicks = this.#clicks.splice(0);
    for (const position of clicks) {
      if (this.#listeners.signal.aborted || !this.#enabled) {
        return;
      }
      // Only a hit computed in this frame can be shared with a click.
      const partKey =
        hoverHit !== undefined &&
        position.clientX === pointer?.clientX &&
        position.clientY === pointer?.clientY
          ? hoverHit
          : this.#options.pick(position);
      this.#options.emit({ type: 'click', partKey });
    }
  }

  /** Marks host-side view changes stale. The engine already owns their current or queued frame. */
  invalidateView(): void {
    if (this.#listeners.signal.aborted) {
      return;
    }

    this.#hoverPending = true;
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

  /** Retains pointer location while disabled, but retires clicks and the previous hover. */
  setEnabled(enabled: boolean): void {
    if (this.#listeners.signal.aborted || enabled === this.#enabled) {
      return;
    }
    this.#enabled = enabled;
    this.reset();
    if (enabled && this.#options.canHover()) {
      this.#options.invalidate();
    }
  }

  /** Disconnects all DOM listeners; no callbacks are sent during destruction. */
  dispose(): void {
    this.#listeners.abort();
    this.#pointer = null;
    this.#pressed = null;
    this.#clicks.length = 0;
    this.#hoverPending = false;
  }

  #setHovered(partKey: K | null): void {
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
    if (!this.#enabled) {
      return;
    }
    this.#recordMovement(event);
    this.invalidateView();
    if (this.#options.canHover()) {
      this.#options.invalidate();
    }
  };

  #onDown = (event: PointerEvent): void => {
    this.#pressed =
      this.#enabled && event.isPrimary && event.button === 0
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
    this.#setHovered(null);
    this.invalidateView();
  };

  #onCancel = (): void => {
    this.#pressed = null;
    this.#onLeave();
  };
}
