import { WebGPURenderer } from 'three/webgpu';
import type {
  CameraNavigationLimits,
  RenderViewport,
  UnsubscribeFn,
  ViewerPort,
} from '@/engine/contracts.ts';
import { SplatViewer } from '@/engine/core/SplatViewer.ts';

/** Hover reports a part or clears it. Click also distinguishes body from background. */
type PartPointerEvent<K extends string> =
  | { readonly type: 'hover'; readonly partKey: K | null }
  | { readonly type: 'click'; readonly partKey: K | null | undefined };

/** Connects a mounted canvas to one scene and its UI interaction handler. */
interface CanvasViewerOptions<K extends string> {
  readonly canvas: HTMLCanvasElement;
  readonly navigationLimits?: CameraNavigationLimits;
  readonly onPartPointerEvent: (event: PartPointerEvent<K>) => void;
}

/** Pointer location in CSS pixels, converted to NDC only when picking. */
interface PointerPosition {
  readonly clientX: number;
  readonly clientY: number;
}

/** Latest position and drag action for a captured contact. */
interface Contact {
  x: number;
  y: number;
  readonly type: string;
  readonly button: number;
}

const CLICK_DISTANCE_SQUARED = 25;

/** Owns browser bindings and input; Vue owns the canvas and SplatViewer owns the renderer. */
export class CanvasViewer<K extends string> {
  readonly view: ViewerPort<K>;
  readonly #canvas: HTMLCanvasElement;
  readonly #engine: SplatViewer<K>;
  readonly #onPartPointerEvent: CanvasViewerOptions<K>['onPartPointerEvent'];
  readonly #listeners = new AbortController();
  readonly #subscriptions: UnsubscribeFn[] = [];
  readonly #contacts = new Map<number, Contact>();
  readonly #clicks: PointerPosition[] = [];
  #observer: ResizeObserver | null = null;
  #disposePromise: Promise<void> | null = null;
  #hudVisible = true;
  #setInspectorVisible?: (visible: boolean) => void;
  #pointer: (PointerPosition & { readonly pointerId: number }) | null = null;
  #pressed: { pointerId: number; origin: PointerPosition; maxDistanceSquared: number } | null =
    null;
  #hovered: K | null = null;
  #hoverPending = false;

  constructor({ canvas, navigationLimits, onPartPointerEvent }: CanvasViewerOptions<K>) {
    this.#canvas = canvas;
    this.#onPartPointerEvent = onPartPointerEvent;
    const document = canvas.ownerDocument;
    const window = document.defaultView;
    const inspector = new URLSearchParams(window?.location.search).get('inspector') === '1';
    this.#engine = new SplatViewer<K>({
      createRenderer: () => new WebGPURenderer({ canvas, antialias: false }),
      loadInspector: inspector
        ? async () => {
            const { Inspector } = await import('three/addons/inspector/Inspector.js');
            return () => {
              const panel = new Inspector();
              panel.domElement.dataset.viewerInspector = '';
              this.#setInspectorVisible = (visible) => panel.setVisible(visible);
              panel.setVisible(this.#hudVisible);
              return panel;
            };
          }
        : undefined,
      viewport: this.#viewport(),
      navigationLimits,
    });
    this.view = this.#engine.view;

    try {
      const options = { signal: this.#listeners.signal };
      const tracking = { ...options, capture: true };
      // Finish contacts even when capture is gone and another element receives the event.
      document.addEventListener('pointermove', this.#onPointerMove, tracking);
      document.addEventListener('pointerup', this.#onPointerUp, tracking);
      document.addEventListener('pointercancel', this.#onPointerAbort, tracking);
      canvas.addEventListener('pointerdown', this.#onPointerDown, options);
      canvas.addEventListener('pointerleave', this.#onPointerLeave, options);
      canvas.addEventListener('lostpointercapture', this.#onPointerAbort, options);
      canvas.addEventListener('wheel', this.#onWheel, { ...options, passive: false });
      canvas.addEventListener('contextmenu', this.#onContextMenu, options);
      window?.addEventListener('blur', this.#onBlur, options);

      this.#subscriptions.push(this.#engine.onBeforeFrame(this.#updatePicking));
      this.#subscriptions.push(
        this.#engine.onViewChange(({ reason }) => {
          if (reason === 'assembly' || reason === 'pose') {
            // The rig already reset. Retire gestures and clicks against the old view.
            this.#releaseContacts();
            this.#resetPicking();
          }
          this.#hoverPending = true;
        }),
      );
      this.#observer = new ResizeObserver(() => {
        if (!this.#listeners.signal.aborted) {
          this.#engine.resize(this.#viewport());
        }
      });
      this.#observer.observe(canvas);
    } catch (error: unknown) {
      void this.dispose().catch(console.error);
      throw error;
    }
  }

  /** Hides browser diagnostics and pauses picking while camera gestures stay active. */
  setHudVisible(visible: boolean): void {
    if (this.#listeners.signal.aborted || this.#hudVisible === visible) {
      return;
    }
    this.#hudVisible = visible;
    this.#setInspectorVisible?.(visible);
    this.#resetPicking();
    if (visible && this.#engine.isInteractive) {
      this.#engine.requestFrame();
    }
  }

  /** Disconnects browser bindings synchronously and shares one GPU cleanup promise. */
  dispose(): Promise<void> {
    if (this.#disposePromise) {
      return this.#disposePromise;
    }
    this.#listeners.abort();
    this.#pointer = null;
    this.#pressed = null;
    this.#clicks.length = 0;
    const errors: unknown[] = [];
    for (const release of [
      () => this.#observer?.disconnect(),
      ...this.#subscriptions,
      () => this.#releaseContacts(),
    ]) {
      try {
        release();
      } catch (error: unknown) {
        errors.push(error);
      }
    }
    return (this.#disposePromise = (async () => {
      try {
        await this.#engine.dispose();
      } catch (error: unknown) {
        errors.push(error);
      }
      if (errors.length > 0) {
        throw new AggregateError(errors, 'Canvas viewer cleanup failed.');
      }
    })());
  }

  #viewport(): RenderViewport {
    return {
      width: this.#canvas.clientWidth,
      height: this.#canvas.clientHeight,
      pixelRatio: this.#canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1,
    };
  }

  #isOverCanvas({ clientX, clientY }: PointerPosition): boolean {
    // Capture can retarget an event from a HUD button or from outside the canvas.
    return this.#canvas.ownerDocument.elementFromPoint(clientX, clientY) === this.#canvas;
  }

  #pick({ clientX, clientY }: PointerPosition): K | null | undefined {
    const rect = this.#canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    return this.#engine.pick({
      x: ((clientX - rect.left) / rect.width) * 2 - 1,
      y: 1 - ((clientY - rect.top) / rect.height) * 2,
    });
  }

  /** Runs after camera motion so selection and highlights can reach the same draw. */
  #updatePicking = (): void => {
    if (this.#listeners.signal.aborted || !this.#hudVisible) {
      return;
    }
    const pointer = this.#pointer;
    let hoverHit: K | null | undefined;
    let sampledHover = false;
    if (!this.#engine.isInteractive) {
      // Keep a pending query until motion and inertia settle.
      this.#setHovered(null);
    } else if (this.#hoverPending) {
      this.#hoverPending = false;
      if (pointer && this.#isOverCanvas(pointer)) {
        hoverHit = this.#pick(pointer);
        sampledHover = true;
      }
      this.#setHovered(hoverHit ?? null);
    }

    try {
      // Match the exact pixel so the same pointer position needs one query per frame.
      for (const position of this.#clicks) {
        const partKey =
          sampledHover &&
          position.clientX === pointer?.clientX &&
          position.clientY === pointer.clientY
            ? hoverHit
            : this.#pick(position);
        this.#emit({ type: 'click', partKey });
      }
    } finally {
      this.#clicks.length = 0;
    }
  };

  #emit(event: PartPointerEvent<K>): void {
    try {
      this.#onPartPointerEvent(Object.freeze(event));
    } catch (error: unknown) {
      console.error(error);
    }
  }

  #setHovered(partKey: K | null): void {
    if (this.#hovered !== partKey) {
      this.#hovered = partKey;
      this.#emit({ type: 'hover', partKey });
    }
  }

  #resetPicking(): void {
    this.#pressed = null;
    this.#clicks.length = 0;
    this.#hoverPending = true;
    this.#setHovered(null);
  }

  #recordMovement(event: PointerEvent): void {
    const pressed = this.#pressed;
    if (pressed?.pointerId === event.pointerId) {
      const dx = event.clientX - pressed.origin.clientX;
      const dy = event.clientY - pressed.origin.clientY;
      pressed.maxDistanceSquared = Math.max(pressed.maxDistanceSquared, dx * dx + dy * dy);
    }
  }

  #onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch' && ![0, 1, 2].includes(event.button)) {
      return;
    }
    this.#pressed =
      this.#hudVisible &&
      this.#contacts.size === 0 &&
      event.isPrimary &&
      event.button === 0 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !event.altKey
        ? {
            pointerId: event.pointerId,
            origin: { clientX: event.clientX, clientY: event.clientY },
            maxDistanceSquared: 0,
          }
        : null;

    this.#canvas.setPointerCapture(event.pointerId);
    if (this.#contacts.size === 0) {
      this.#engine.navigate({ type: 'start' });
    }
    this.#contacts.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      type: event.pointerType,
      button: event.button,
    });
  };

  #onPointerMove = (event: PointerEvent): void => {
    this.#recordMovement(event);
    if (event.isPrimary && event.pointerType !== 'touch' && event.target === this.#canvas) {
      this.#pointer = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
      };
      this.#hoverPending = true;
      if (this.#hudVisible && this.#engine.isInteractive) {
        this.#engine.requestFrame();
      }
    }

    const contact = this.#contacts.get(event.pointerId);
    if (contact) {
      // Hold the first delta until the same threshold that disqualifies a click.
      if (
        this.#pressed?.pointerId === event.pointerId &&
        this.#pressed.maxDistanceSquared <= CLICK_DISTANCE_SQUARED
      ) {
        return;
      }
      this.#moveContact(event, contact);
    }
  };

  #moveContact(event: PointerEvent, contact: Contact): void {
    const height = this.#canvas.getBoundingClientRect().height;
    if (height <= 0) {
      return;
    }
    const previousX = contact.x;
    const previousY = contact.y;
    contact.x = event.clientX;
    contact.y = event.clientY;
    const dx = (contact.x - previousX) / height;
    const dy = (contact.y - previousY) / height;

    if (contact.type === 'touch') {
      for (const other of this.#contacts.values()) {
        if (other === contact) {
          continue;
        }
        const before = Math.hypot(previousX - other.x, previousY - other.y);
        const after = Math.hypot(contact.x - other.x, contact.y - other.y);
        if (before > 0 && after > 0) {
          this.#engine.navigate({ type: 'dolly', scale: before / after });
        }
        this.#engine.navigate({ type: 'pan', x: dx / 2, y: dy / 2 });
        return;
      }
    }
    if (contact.button === 1) {
      this.#engine.navigate({ type: 'dolly', scale: Math.exp(dy * 3) });
    } else {
      const type =
        contact.button === 2 || event.ctrlKey || event.metaKey || event.shiftKey ? 'pan' : 'orbit';
      this.#engine.navigate({ type, x: dx, y: dy });
    }
  }

  #onPointerUp = (event: PointerEvent): void => {
    if (this.#pressed?.pointerId === event.pointerId) {
      this.#recordMovement(event);
      const pressed = this.#pressed;
      this.#pressed = null;
      // A drag can return to its origin, and a capture can end off the canvas.
      if (pressed.maxDistanceSquared <= CLICK_DISTANCE_SQUARED && this.#isOverCanvas(event)) {
        this.#clicks.push({ clientX: event.clientX, clientY: event.clientY });
        this.#engine.requestFrame();
      }
    }
    this.#finishContact(event.pointerId);
  };

  #onPointerLeave = (event: PointerEvent): void => {
    if (this.#pointer?.pointerId === event.pointerId) {
      this.#pointer = null;
      this.#setHovered(null);
    }
  };

  #onPointerAbort = (event: PointerEvent): void => {
    if (this.#pressed?.pointerId === event.pointerId) {
      this.#pressed = null;
    }
    // Normal pointerup already removed the contact. Its late capture event is harmless.
    if (this.#finishContact(event.pointerId) || event.type === 'pointercancel') {
      this.#onPointerLeave(event);
    }
  };

  #finishContact(pointerId: number): boolean {
    if (!this.#contacts.delete(pointerId)) {
      return false;
    }
    this.#releaseCapture(pointerId);
    if (this.#contacts.size === 0) {
      this.#engine.navigate({ type: 'end' });
    }
    return true;
  }

  #releaseContacts(): void {
    for (const pointerId of this.#contacts.keys()) {
      this.#contacts.delete(pointerId);
      this.#releaseCapture(pointerId);
    }
  }

  #releaseCapture(pointerId: number): void {
    if (this.#canvas.hasPointerCapture(pointerId)) {
      this.#canvas.releasePointerCapture(pointerId);
    }
  }

  #onBlur = (): void => {
    const wasNavigating = this.#contacts.size > 0;
    this.#releaseContacts();
    if (wasNavigating) {
      this.#engine.navigate({ type: 'end' });
    }
    this.#pointer = null;
    this.#resetPicking();
  };

  #onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.#pressed = null;
    const units =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.#canvas.clientHeight : 1;
    this.#engine.navigate({ type: 'dolly', scale: 0.95 ** ((-event.deltaY * units) / 100) });
  };

  #onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };
}
