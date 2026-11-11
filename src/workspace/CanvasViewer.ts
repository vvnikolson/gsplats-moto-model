import { createSplatViewer, SPZGeometrySource, type HostEngine } from '../engine/runtime.ts';
import { createBrowserGraphicsRuntime } from './BrowserGraphicsRuntime.ts';
import type {
  AnnotationSnapshot,
  AssemblyManifest,
  HighlightState,
  OutlineControls,
  PartPointerEvent,
  RenderViewport,
  UnsubscribeFn,
} from '../engine/index.ts';
import type { CanvasViewerOptions, CanvasViewerPort } from './contracts.ts';
import { CanvasNavigation } from './CanvasNavigation.ts';
import { InteractionController } from './InteractionController.ts';

/** Composition-time dependency for host tests and alternative graphics hosts. */
export type HostEngineFactory<K extends string> = (
  canvas: HTMLCanvasElement,
  viewport: RenderViewport,
) => HostEngine<K>;

/** Owns browser bindings and connects them to the engine's commands and DTO events. */
export class CanvasViewer<K extends string> implements CanvasViewerPort<K> {
  readonly #canvas: HTMLCanvasElement;
  readonly #container: HTMLElement;
  readonly #engine: HostEngine<K>;
  #navigation: CanvasNavigation | null = null;
  #interaction: InteractionController<K> | null = null;
  #observer: ResizeObserver | null = null;
  readonly #subscriptions: UnsubscribeFn[] = [];
  readonly #partListeners = new Set<(event: PartPointerEvent<K>) => void>();
  readonly #onError: (error: unknown) => void;
  #disposePromise: Promise<void> | null = null;

  constructor(
    { container, ...options }: CanvasViewerOptions,
    createEngine: HostEngineFactory<K> = (canvas, viewport) => {
      const diagnostics = options.diagnostics && Object.freeze({ ...options.diagnostics });
      return createSplatViewer<K>({
        createRuntime: () => createBrowserGraphicsRuntime(canvas, diagnostics),
        geometrySource: new SPZGeometrySource(),
        viewport,
        navigationLimits: options.navigationLimits,
        onError: options.onError,
      });
    },
  ) {
    this.#container = container;
    this.#onError = options.onError ?? console.error;
    this.#canvas = document.createElement('canvas');
    container.appendChild(this.#canvas);
    try {
      this.#engine = createEngine(this.#canvas, this.#viewport());
    } catch (error: unknown) {
      this.#canvas.remove();
      throw error;
    }
    try {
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
      this.#subscriptions.push(this.#engine.onFrame(() => this.#interaction?.update()));
      this.#subscriptions.push(
        this.#engine.onViewChange(({ reason }) => {
          if (reason === 'assembly') {
            this.#navigation?.reset();
            this.#interaction?.reset();
          } else {
            this.#interaction?.invalidateView();
          }
        }),
      );
      this.#observer = new ResizeObserver(() => this.#engine.resize(this.#viewport()));
      this.#observer.observe(container);
    } catch (error: unknown) {
      // Roll back bindings through the same teardown used after a normal mount.
      void this.dispose().catch(this.#onError);
      throw error;
    }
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
  get outlines(): OutlineControls {
    return this.#engine.outlines;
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
    const errors: unknown[] = [];
    const disconnect = [
      () => this.#observer?.disconnect(),
      () => this.#navigation?.dispose(),
      () => this.#interaction?.dispose(),
      ...this.#subscriptions,
    ];
    for (const release of disconnect) {
      try {
        release();
      } catch (error: unknown) {
        errors.push(error);
      }
    }
    this.#partListeners.clear();
    return (this.#disposePromise = (async () => {
      try {
        await this.#engine.dispose();
      } catch (error: unknown) {
        errors.push(error);
      }
      try {
        this.#canvas.remove();
      } catch (error: unknown) {
        errors.push(error);
      }
      if (errors.length) {
        throw new AggregateError(errors, 'Canvas viewer cleanup failed.');
      }
    })());
  }

  #viewport() {
    return {
      width: this.#container.clientWidth,
      height: this.#container.clientHeight,
      pixelRatio: window.devicePixelRatio,
    };
  }
}
