import {
  BlendMode,
  HalfFloatType,
  MaterialBlending,
  NoColorSpace,
  RenderPipeline,
  Vector2,
  type Camera,
  type Object3D,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { mrt, output, pass, vec4 } from 'three/tsl';

/** Fixed dependencies for the scene pass and its grayscale mask output. */
export interface SplatFramePipelineOptions {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly camera: Camera;
  /** Requests a draw when an exclusive preparation has released the renderer. */
  readonly invalidate: () => void;
}

/** Owns one color/mask pass and a fullscreen hover-mask blit. */
export class SplatFramePipeline {
  #options: SplatFramePipelineOptions;
  #scenePass;
  #pipeline: RenderPipeline;
  #size = new Vector2();
  #state: 'ready' | 'preparing' | 'disposed' = 'ready';
  #queue: Promise<void> = Promise.resolve();
  #disposePromise: Promise<void> | null = null;

  constructor(options: SplatFramePipelineOptions) {
    this.#options = options;
    this.#scenePass = pass(options.scene, options.camera, { type: HalfFloatType, samples: 0 });
    const mask = this.#scenePass.getTextureNode('mask');
    mask.value.type = HalfFloatType;
    mask.value.colorSpace = NoColorSpace;
    mask.value.generateMipmaps = false;
    this.#scenePass.setMRT(
      mrt({ output, mask: vec4(0) })
        // Extra MRT outputs default to NoBlending in Three.js.
        .setBlendMode('mask', new BlendMode(MaterialBlending))
        .setClearColor('mask', 0, 0),
    );
    this.#pipeline = new RenderPipeline(options.renderer, vec4(mask.r, mask.r, mask.r, 1));
  }

  /** A preparation owns renderer state until its asynchronous work has settled. */
  get canRender(): boolean {
    return this.#state === 'ready';
  }

  /** Prepares a candidate in the same MRT context used for its first draw. */
  prepare(object: Object3D, signal: AbortSignal): Promise<void> {
    const task = this.#queue.then(async () => {
      signal.throwIfAborted();
      if (this.#state === 'disposed') {
        throw new DOMException('Frame pipeline is disposed.', 'AbortError');
      }
      const { renderer, scene, camera } = this.#options;
      const target = renderer.getRenderTarget();
      const previousMRT = renderer.getMRT();
      this.#state = 'preparing';
      try {
        renderer.setRenderTarget(this.#scenePass.renderTarget);
        renderer.setMRT(this.#scenePass.getMRT());
        await renderer.compileAsync(object, camera, scene);
        signal.throwIfAborted();
      } finally {
        // The frame loop must not draw while these settings belong to compilation.
        renderer.setRenderTarget(target);
        renderer.setMRT(previousMRT);
        if (!this.#disposed) {
          this.#state = 'ready';
          this.resize();
          this.#options.invalidate();
        }
      }
    });
    this.#queue = task.catch(() => {});
    return task;
  }

  /** Uses drawing-buffer pixels, including the renderer's pixel ratio. */
  resize(): void {
    // A resize during compilation is picked up when preparation finishes.
    if (!this.canRender) {
      return;
    }
    this.#options.renderer.getDrawingBufferSize(this.#size);
    this.#scenePass.setSize(this.#size.x, this.#size.y);
  }

  /** Draws the scene once; PassNode runs it before the mask is sampled. */
  render(): void {
    this.#pipeline.render();
  }

  /** Releases the pass targets and blit material after queued preparations finish. */
  dispose(): Promise<void> {
    return (this.#disposePromise ??= this.#release());
  }

  get #disposed(): boolean {
    return this.#state === 'disposed';
  }

  async #release(): Promise<void> {
    this.#state = 'disposed';
    await this.#queue;
    this.#pipeline.dispose();
    this.#scenePass.dispose();
  }
}
