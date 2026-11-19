import type { NavigationCommand } from '../engine/index.ts';

/** Browser gesture state. The engine receives numeric camera commands only. */
interface Contact {
  readonly x: number;
  readonly y: number;
  readonly type: string;
  readonly button: number;
}

/** Converts mouse, wheel and touch gestures without changing camera transforms. */
export class CanvasNavigation {
  readonly #canvas: HTMLCanvasElement;
  readonly #send: (command: NavigationCommand) => void;
  readonly #listeners = new AbortController();
  readonly #contacts = new Map<number, Contact>();

  constructor(canvas: HTMLCanvasElement, send: (command: NavigationCommand) => void) {
    this.#canvas = canvas;
    this.#send = send;
    const options = { signal: this.#listeners.signal };
    canvas.addEventListener('pointerdown', this.#down, options);
    canvas.ownerDocument.addEventListener('pointermove', this.#move, options);
    canvas.ownerDocument.addEventListener('pointerup', this.#up, options);
    canvas.addEventListener('pointercancel', this.#up, options);
    canvas.addEventListener('wheel', this.#wheel, { ...options, passive: false });
    canvas.addEventListener('contextmenu', this.#contextMenu, options);
  }

  reset(): void {
    for (const pointerId of this.#contacts.keys()) {
      if (this.#canvas.hasPointerCapture(pointerId)) {
        this.#canvas.releasePointerCapture(pointerId);
      }
    }
    this.#contacts.clear();
  }
  dispose(): void {
    this.#listeners.abort();
    this.reset();
  }

  #down = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch' && ![0, 1, 2].includes(event.button)) {
      return;
    }
    if (this.#contacts.size === 0) {
      this.#send({ type: 'start' });
    }
    this.#contacts.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      type: event.pointerType,
      button: event.button,
    });
    this.#canvas.setPointerCapture(event.pointerId);
  };

  #move = (event: PointerEvent): void => {
    const previous = this.#contacts.get(event.pointerId);
    if (!previous) {
      return;
    }
    const height = this.#canvas.getBoundingClientRect().height;
    if (height <= 0) {
      return;
    }
    const other = [...this.#contacts].find(([id]) => id !== event.pointerId)?.[1];
    this.#contacts.set(event.pointerId, { ...previous, x: event.clientX, y: event.clientY });
    const dx = (event.clientX - previous.x) / height;
    const dy = (event.clientY - previous.y) / height;
    if (previous.type === 'touch' && other) {
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
      if (before > 0 && after > 0) {
        this.#send({ type: 'dolly', scale: before / after });
      }
      this.#send({ type: 'pan', x: dx / 2, y: dy / 2 });
    } else if (previous.button === 1) {
      this.#send({ type: 'dolly', scale: Math.exp(dy * 3) });
    } else {
      const type =
        previous.button === 2 || event.ctrlKey || event.metaKey || event.shiftKey ? 'pan' : 'orbit';
      this.#send({ type, x: dx, y: dy });
    }
  };

  #up = (event: PointerEvent): void => {
    if (!this.#contacts.delete(event.pointerId)) {
      return;
    }
    if (this.#canvas.hasPointerCapture?.(event.pointerId)) {
      this.#canvas.releasePointerCapture(event.pointerId);
    }
    if (this.#contacts.size === 0) {
      this.#send({ type: 'end' });
    }
  };

  #wheel = (event: WheelEvent): void => {
    event.preventDefault();
    const units =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.#canvas.clientHeight : 1;
    this.#send({ type: 'dolly', scale: 0.95 ** ((-event.deltaY * units) / 100) });
  };

  #contextMenu = (event: Event): void => {
    event.preventDefault();
  };
}
