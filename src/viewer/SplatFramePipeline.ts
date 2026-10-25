import {
  BlendMode,
  HalfFloatType,
  MaterialBlending,
  NoColorSpace,
  RenderPipeline,
  Vector2,
  type Camera,
  type Node,
  type Object3D,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  float,
  fwidth,
  max,
  mix,
  mrt,
  output,
  pass,
  smoothstep,
  textureSize,
  uv,
  vec2,
  vec4,
} from 'three/tsl';

/** Fixed dependencies for the scene pass and hover-outline composite. */
export interface SplatFramePipelineOptions {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly camera: Camera;
  /** Requests a draw when an exclusive preparation has released the renderer. */
  readonly invalidate: () => void;
}

/** Owns one color/mask pass and a fullscreen hover-outline composite. */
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
    const color = this.#scenePass.getTextureNode('output');
    const composite = Fn(() => {
      // A small majority margin rejects faint fringes and weak occlusion leaks.
      const threshold = float(0.55);
      // Flat fields need a positive smoothstep width, not an extra density cutoff.
      const minWidth = float(1e-6);
      // Coverage controls blending toward this opaque cyan endpoint.
      const outlineColor = vec4(0, 1, 1, 1);
      // @types/three omits TextureSizeNode's uvec2 result and TSL extensions.
      const size = textureSize(mask) as unknown as Node<'uvec2'>;
      // One physical mask pixel bounds the exterior band across resize and DPR.
      const texel = vec2(1).div(size).toVar();
      const coords = uv();
      const center = mask.sample(coords).r.toVar();
      const up = mask.sample(coords.add(vec2(0, texel.y))).r;
      const down = mask.sample(coords.sub(vec2(0, texel.y))).r;
      const left = mask.sample(coords.sub(vec2(texel.x, 0))).r;
      const right = mask.sample(coords.add(vec2(texel.x, 0))).r;
      const expanded = max(center, max(max(up, down), max(left, right))).toVar();
      const coverage = (field: Node<'float'>) => {
        // Half on each side estimates a one-fragment transition in mask units.
        const halfWidth = max(fwidth(field), minWidth).mul(0.5);
        return smoothstep(threshold.sub(halfWidth), threshold.add(halfWidth), field);
      };
      // Subtract nested coverages so uniform fields cannot create a false contour.
      const edge = coverage(expanded).sub(coverage(center)).clamp(0, 1);
      return mix(color.sample(coords), outlineColor, edge);
    });
    this.#pipeline = new RenderPipeline(options.renderer, composite());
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

  /** Draws the scene once; PassNode runs it before compositing color and mask. */
  render(): void {
    this.#pipeline.render();
  }

  /** Releases the pass targets and composite material after queued preparations finish. */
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
