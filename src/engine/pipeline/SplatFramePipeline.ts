import {
  BlendMode,
  AddEquation,
  CustomBlending,
  HalfFloatType,
  LinearFilter,
  MaterialBlending,
  NoColorSpace,
  OneFactor,
  OneMinusSrcColorFactor,
  RGBAFormat,
  RGFormat,
  RenderPipeline,
  Vector2,
  ZeroFactor,
  type Camera,
  type Node,
  type Object3D,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { mrt, output, pass, uv, vec4 } from 'three/tsl';
import type { OutlineBuilder, OutlineGraph, OutlineSource } from '@/engine/outline/filters';

/** Fixed dependencies for the scene pass and highlight composite. */
export interface SplatFramePipelineOptions {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly camera: Camera;
  readonly buildOutline: OutlineBuilder;
  readonly composeOutline: (color: Node<'vec4'>, graph: OutlineGraph) => Node<'vec4'>;
  /** Requests a draw when an exclusive preparation has released the renderer. */
  readonly invalidate: () => void;
  /** Reports cleanup errors after the new selection has been published. */
  readonly onError: (error: unknown) => void;
}

/** Owns one scene pass shared by the color and outline composites. */
export class SplatFramePipeline {
  #options: Omit<SplatFramePipelineOptions, 'buildOutline'>;
  #scenePass;
  #colorPipeline: RenderPipeline;
  #outlinePipeline: RenderPipeline;
  #sceneColor: Node<'vec4'>;
  #source: OutlineSource;
  #graph: OutlineGraph;
  #size = new Vector2();
  #state: 'ready' | 'preparing' | 'disposed' = 'ready';
  #queue: Promise<void> = Promise.resolve();
  #disposePromise: Promise<void> | null = null;

  constructor(options: SplatFramePipelineOptions) {
    const { buildOutline, ...dependencies } = options;
    this.#options = dependencies;
    this.#scenePass = pass(options.scene, options.camera, { type: HalfFloatType, samples: 0 });
    this.#scenePass.name = 'Splats MRT';
    const visibleMask = this.#scenePass.getTextureNode('visibleMask');
    const fullMask = this.#scenePass.getTextureNode('fullMask');
    // MRTNode derives the shader output width from the texture. SrcAlpha requires vec4.
    visibleMask.value.format = RGBAFormat;
    fullMask.value.format = RGFormat;
    for (const { value } of [fullMask, visibleMask]) {
      value.type = HalfFloatType;
      value.colorSpace = NoColorSpace;
      value.generateMipmaps = false;
      value.minFilter = LinearFilter;
      value.magFilter = LinearFilter;
    }
    const fullBlending = new BlendMode(CustomBlending);
    fullBlending.blendEquation = AddEquation;
    fullBlending.blendSrc = OneFactor;
    // Per-component opacity union: s + (1-s)*dst. Foreign parts have s=0.
    fullBlending.blendDst = OneMinusSrcColorFactor;
    fullBlending.blendEquationAlpha = AddEquation;
    fullBlending.blendSrcAlpha = OneFactor;
    fullBlending.blendDstAlpha = ZeroFactor;
    this.#scenePass.setMRT(
      mrt({ output, visibleMask: vec4(0), fullMask: vec4(0) })
        // Extra MRT outputs default to NoBlending in Three.js.
        .setBlendMode('visibleMask', new BlendMode(MaterialBlending))
        .setBlendMode('fullMask', fullBlending)
        .setClearColor('visibleMask', 0, 0)
        .setClearColor('fullMask', 0, 0),
    );
    this.#source = { fullMask, visibleMask, uv: uv() };
    this.#sceneColor = this.#scenePass.getTextureNode('output').sample(this.#source.uv);
    this.#measureSize();
    this.#scenePass.setSize(this.#size.x, this.#size.y);
    let graph: OutlineGraph | null = null;
    let colorPipeline: RenderPipeline | null = null;
    try {
      graph = buildOutline(this.#source);
      graph.resize(this.#size.x, this.#size.y);
      colorPipeline = new RenderPipeline(options.renderer, this.#sceneColor);
      const outline = options.composeOutline(this.#sceneColor, graph);
      this.#outlinePipeline = new RenderPipeline(options.renderer, outline);
      this.#colorPipeline = colorPipeline;
      this.#graph = graph;
    } catch (error: unknown) {
      colorPipeline?.dispose();
      graph?.dispose();
      this.#scenePass.dispose();
      throw error;
    }
  }

  /** Installs a graph synchronously. The caller commits the selection and requests the draw. */
  setOutline(build: OutlineBuilder): void {
    if (this.#disposed) {
      throw new Error('Frame pipeline is disposed.');
    }
    const graph = build(this.#source);
    let outputNode: Node<'vec4'>;
    try {
      // Match the last committed scene size, including while scene preparation owns the renderer.
      graph.resize(this.#size.x, this.#size.y);
      outputNode = this.#options.composeOutline(this.#sceneColor, graph);
    } catch (error: unknown) {
      graph.dispose();
      throw error;
    }
    const previous = this.#graph;
    this.#graph = graph;
    this.#outlinePipeline.outputNode = outputNode;
    this.#outlinePipeline.needsUpdate = true;
    try {
      previous.dispose();
    } catch (error: unknown) {
      // Give the caller time to publish the selection before the host can reenter.
      queueMicrotask(() => this.#options.onError(error));
    }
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
        throw Object.assign(new Error('Frame pipeline is disposed.'), { name: 'AbortError' });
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
    const { x, y } = this.#size;
    this.#measureSize();
    if (x === this.#size.x && y === this.#size.y) {
      return;
    }
    this.#scenePass.setSize(this.#size.x, this.#size.y);
    this.#graph.resize(this.#size.x, this.#size.y);
  }

  #measureSize(): void {
    this.#options.renderer.getDrawingBufferSize(this.#size);
    this.#size.set(Math.max(1, Math.floor(this.#size.x)), Math.max(1, Math.floor(this.#size.y)));
  }

  /** Draws the scene once using the mask uniforms committed for this frame. */
  render(hasHighlights: boolean): void {
    if (!this.canRender) {
      return;
    }
    // PassNode also reads drawing-buffer size on render. Keep owned targets in the same frame.
    this.resize();
    // Separate roots keep outline RTTs out of empty frames without rebuilding on hover.
    const pipeline = hasHighlights ? this.#outlinePipeline : this.#colorPipeline;
    pipeline.render();
  }

  /** Releases the pass targets and both composites after queued preparations finish. */
  dispose(): Promise<void> {
    return (this.#disposePromise ??= this.#release());
  }

  get #disposed(): boolean {
    return this.#state === 'disposed';
  }

  async #release(): Promise<void> {
    this.#state = 'disposed';
    await this.#queue;
    this.#colorPipeline.dispose();
    this.#outlinePipeline.dispose();
    try {
      this.#graph.dispose();
    } finally {
      this.#scenePass.dispose();
    }
  }
}
