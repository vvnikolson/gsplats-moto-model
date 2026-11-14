import { WebGPURenderer, type InspectorBase } from 'three/webgpu';
import type { GraphicsRuntime } from '../engine/runtime.ts';
import type { ViewerDiagnostics } from './contracts.ts';

/** Constructs an inspector only after GPU initialization and module loading both succeed. */
export type InspectorFactory = () => InspectorBase;

/** Fixed browser diagnostics dependencies, injectable independently of the engine. */
export interface ViewerDiagnosticsOptions {
  readonly renderMode: 'on-demand' | 'continuous';
  readonly loadInspector: () => Promise<InspectorFactory>;
}

/** Loads code without attaching inspector UI. */
export async function loadInspector(): Promise<InspectorFactory> {
  const { Inspector } = await import('three/addons/inspector/Inspector.js');
  return () => new Inspector();
}

/** The only production creation site for Three's browser renderer. */
export function createBrowserGraphicsRuntime(
  canvas: HTMLCanvasElement,
  diagnostics?: ViewerDiagnostics,
): GraphicsRuntime {
  return new BrowserGraphicsRuntime(
    new WebGPURenderer({ canvas, antialias: false }),
    diagnostics && { renderMode: diagnostics.renderMode, loadInspector },
  );
}

/** Owns renderer initialization and its attached inspector. The viewer owns this runtime. */
export class BrowserGraphicsRuntime implements GraphicsRuntime {
  readonly renderer: WebGPURenderer;
  readonly renderMode: 'on-demand' | 'continuous';
  readonly now = () => performance.now();
  readonly #diagnostics: ViewerDiagnosticsOptions | undefined;
  #initPromise: Promise<void> | null = null;
  #disposePromise: Promise<void> | null = null;
  #state: 'new' | 'initializing' | 'ready' | 'disposed' = 'new';

  constructor(renderer: WebGPURenderer, diagnostics?: ViewerDiagnosticsOptions) {
    this.renderer = renderer;
    this.renderMode = diagnostics?.renderMode ?? 'on-demand';
    this.#diagnostics = diagnostics && Object.freeze({ ...diagnostics });
  }

  init(signal: AbortSignal): Promise<void> {
    if (this.#state === 'disposed') {
      return Promise.reject(new Error('Graphics runtime is disposed.'));
    }
    return (this.#initPromise ??= this.#initialize(signal));
  }

  dispose(): Promise<void> {
    if (this.#disposePromise) {
      return this.#disposePromise;
    }
    this.#state = 'disposed';
    return (this.#disposePromise = this.#release());
  }

  async #initialize(signal: AbortSignal): Promise<void> {
    this.#state = 'initializing';
    // Neither operation may outlive cleanup, even if its sibling rejects first.
    const [gpu, inspector] = await Promise.allSettled([
      this.renderer.init(),
      Promise.resolve().then(() => this.#diagnostics?.loadInspector()),
    ]);
    if (gpu.status === 'rejected') {
      throw gpu.reason;
    }
    if (inspector.status === 'rejected') {
      throw inspector.reason;
    }
    if (this.#disposed || signal.aborted) {
      return;
    }
    if (inspector.value) {
      this.renderer.inspector = inspector.value();
    }
    this.#state = 'ready';
  }

  async #release(): Promise<void> {
    if (this.#initPromise) {
      await Promise.allSettled([this.#initPromise]);
    }
    // Skip failed initialization: Three's dispose() would await its rejected init promise again.
    if (this.renderer.hasInitialized()) {
      await this.renderer.dispose();
    }
  }

  get #disposed(): boolean {
    return this.#state === 'disposed';
  }
}
