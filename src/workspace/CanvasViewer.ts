import { SplatViewer, type SplatViewerOptions } from '../engine/core/SplatViewer.ts';
import type {
  AssemblyManifest,
  AnnotationSnapshot,
  HighlightState,
  PartPointerEvent,
  UnsubscribeFn,
} from '../engine/contracts.ts';
import type { OutlineFilter } from '../engine/passes/outline/contracts.ts';
import { CanvasNavigation } from './CanvasNavigation.ts';
import { InteractionController } from './InteractionController.ts';

/** Browser composition root. Container placement and measurement never enter the engine. */
export interface CanvasViewerOptions extends Omit<SplatViewerOptions, 'canvas' | 'viewport'> {
  readonly container: HTMLElement;
}

/** Owns browser bindings and connects them to the engine's commands and DTO events. */
export class CanvasViewer<K extends string> {
  readonly #canvas: HTMLCanvasElement;
  readonly #container: HTMLElement;
  readonly #engine: SplatViewer<K>;
  readonly #navigation: CanvasNavigation;
  readonly #interaction: InteractionController<K>;
  readonly #observer: ResizeObserver;
  readonly #subscriptions: readonly UnsubscribeFn[];
  readonly #partListeners = new Set<(event: PartPointerEvent<K>) => void>();
  readonly #onError: (error: unknown) => void;
  #disposePromise: Promise<void> | null = null;

  constructor({ container, ...options }: CanvasViewerOptions) {
    this.#container = container;
    this.#onError = options.onError ?? console.error;
    this.#canvas = document.createElement('canvas');
    container.appendChild(this.#canvas);
    try {
      this.#engine = new SplatViewer({
        ...options,
        canvas: this.#canvas,
        viewport: this.#viewport(),
        onError: this.#onError,
      });
    } catch (error: unknown) {
      this.#canvas.remove();
      throw error;
    }
    this.#navigation = new CanvasNavigation(this.#canvas, (command) =>
      this.#engine.navigate(command),
    );
    this.#interaction = new InteractionController({
      element: this.#canvas,
      canHover: () => this.#engine.isInteractive,
      pick: (position) => {
        const rect = this.#canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return null;
        }
        const x = (position.clientX - rect.left) / rect.width;
        const y = (position.clientY - rect.top) / rect.height;
        return x < 0 || x > 1 || y < 0 || y > 1
          ? null
          : this.#engine.pick({ x: x * 2 - 1, y: 1 - y * 2 });
      },
      invalidate: () => this.#engine.requestFrame(),
      emit: (event) => {
        const snapshot = Object.freeze(event);
        for (const callback of this.#partListeners) {
          try {
            callback(snapshot);
          } catch (error: unknown) {
            this.#onError(error);
          }
        }
      },
    });
    this.#subscriptions = [
      this.#engine.onFrame(() => this.#interaction.update()),
      this.#engine.onViewChange(({ reason }) => {
        if (reason === 'assembly') {
          this.#navigation.reset();
          this.#interaction.reset();
        } else {
          this.#interaction.invalidateView();
        }
      }),
    ];
    this.#observer = new ResizeObserver(() => this.#engine.resize(this.#viewport()));
    this.#observer.observe(container);
  }

  init(): Promise<void> {
    return this.#engine.init();
  }
  loadAssembly(manifest: AssemblyManifest<K>): Promise<void> {
    return this.#engine.loadAssembly(manifest);
  }
  setHighlightedParts(state: HighlightState<K>): void {
    this.#engine.setHighlightedParts(state);
  }
  focusPart(key: K): void {
    this.#engine.focusPart(key);
  }
  setOutline(outline: OutlineFilter): void {
    this.#engine.setOutline(outline);
  }
  onAnnotations(callback: (snapshot: AnnotationSnapshot<K>) => void): UnsubscribeFn {
    return this.#engine.onAnnotations(callback);
  }

  onPartPointerEvent(callback: (event: PartPointerEvent<K>) => void): UnsubscribeFn {
    if (this.#disposePromise) {
      throw new Error('Viewer is disposed.');
    }
    this.#partListeners.add(callback);
    return () => {
      this.#partListeners.delete(callback);
    };
  }

  /** Disconnects browser input first, then waits for GPU and load cleanup. */
  dispose(): Promise<void> {
    if (this.#disposePromise) {
      return this.#disposePromise;
    }
    this.#observer.disconnect();
    this.#navigation.dispose();
    this.#interaction.dispose();
    this.#subscriptions.forEach((unsubscribe) => unsubscribe());
    this.#partListeners.clear();
    return (this.#disposePromise = this.#engine.dispose().finally(() => this.#canvas.remove()));
  }

  #viewport() {
    return {
      width: this.#container.clientWidth,
      height: this.#container.clientHeight,
      pixelRatio: window.devicePixelRatio,
    };
  }
}
