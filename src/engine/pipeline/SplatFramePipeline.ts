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
import { max, mix, output, pass, uv, vec4 } from 'three/tsl';
import { SplatMRT } from './SplatMRT.ts';
import type { UnsubscribeFn } from '../contracts.ts';
import type { OutlineFilter, OutlineGraph, OutlineSource } from '../passes/outline/contracts.ts';
import type { OutlineStyle } from '../passes/outline/OutlineStyle.ts';

/** Fixed dependencies for the scene pass and highlight composite. */
export interface SplatFramePipelineOptions {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly camera: Camera;
  readonly outline: OutlineFilter;
  readonly outlineStyle: OutlineStyle;
  /** Requests a draw when an exclusive preparation has released the renderer. */
  readonly invalidate: () => void;
}

/** Owns one color/full/visible scene pass and the shared highlight composite. */
export class SplatFramePipeline {
  #options: Omit<SplatFramePipelineOptions, 'outline'>;
  #scenePass;
  #pipeline: RenderPipeline;
  #source: OutlineSource;
  #filter: OutlineFilter;
  #graph: OutlineGraph;
  #unsubscribeFilter: UnsubscribeFn;
  #unsubscribeStyle: UnsubscribeFn;
  #size = new Vector2();
  #state: 'ready' | 'preparing' | 'disposed' = 'ready';
  #queue: Promise<void> = Promise.resolve();
  #disposePromise: Promise<void> | null = null;

  constructor(options: SplatFramePipelineOptions) {
    const { outline, ...dependencies } = options;
    this.#options = dependencies;
    this.#scenePass = pass(options.scene, options.camera, { type: HalfFloatType, samples: 0 });
    this.#scenePass.name = 'Splats MRT';
    const visibleMask = this.#scenePass.getTextureNode('visibleMask');
    const fullMask = this.#scenePass.getTextureNode('fullMask');
    // PassNode clones the color attachment, so override RG explicitly before GPU allocation.
    for (const { value } of [fullMask, visibleMask]) {
      value.format = RGFormat;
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
      new SplatMRT({ output, visibleMask: vec4(0), fullMask: vec4(0) })
        // Extra MRT outputs default to NoBlending in Three.js.
        .setBlendMode('visibleMask', new BlendMode(MaterialBlending))
        .setBlendMode('fullMask', fullBlending)
        .setClearColor('visibleMask', 0, 0)
        .setClearColor('fullMask', 0, 0),
    );
    this.#source = { fullMask, visibleMask, uv: uv() };
    this.#measureSize();
    this.#scenePass.setSize(this.#size.x, this.#size.y);
    this.#filter = outline;
    let graph: OutlineGraph | null = null;
    let pipeline: RenderPipeline | null = null;
    let unsubscribe: UnsubscribeFn | null = null;
    try {
      graph = outline.build(this.#source);
      graph.resize(this.#size.x, this.#size.y);
      pipeline = new RenderPipeline(options.renderer, this.#composite(graph));
      unsubscribe = outline.onChange(options.invalidate);
      this.#unsubscribeStyle = options.outlineStyle.onChange(options.invalidate);
      this.#graph = graph;
      this.#pipeline = pipeline;
      this.#unsubscribeFilter = unsubscribe;
    } catch (error: unknown) {
      unsubscribe?.();
      pipeline?.dispose();
      graph?.dispose();
      this.#scenePass.dispose();
      throw error;
    }
  }

  /** Installs a graph synchronously; its first render may compile a new shader. */
  setOutline(filter: OutlineFilter): void {
    if (this.#disposed) {
      throw new Error('Frame pipeline is disposed.');
    }
    if (filter === this.#filter) {
      return;
    }
    const graph = filter.build(this.#source);
    let outputNode: Node<'vec4'>;
    let unsubscribe: UnsubscribeFn;
    try {
      // Match the last committed scene size, including while scene preparation owns the renderer.
      graph.resize(this.#size.x, this.#size.y);
      outputNode = this.#composite(graph);
      unsubscribe = filter.onChange(this.#options.invalidate);
    } catch (error: unknown) {
      graph.dispose();
      throw error;
    }
    const previous = this.#graph;
    this.#unsubscribeFilter();
    this.#filter = filter;
    this.#graph = graph;
    this.#unsubscribeFilter = unsubscribe;
    this.#pipeline.outputNode = outputNode;
    this.#pipeline.needsUpdate = true;
    // No draw can interleave this synchronous replacement. Future draws use the new root.
    previous.dispose();
    this.#options.invalidate();
  }

  #composite(graph: OutlineGraph): Node<'vec4'> {
    const color = this.#scenePass.getTextureNode('output');
    // Combining coverage, not masks, keeps selection independent and avoids double brightness.
    const style = this.#options.outlineStyle;
    const channels = graph.coverage.mul(mix(style.hiddenOpacityNode, 1, graph.visibility)).toVar();
    return mix(
      color.sample(this.#source.uv),
      this.#options.outlineStyle.colorNode,
      max(channels.x, channels.y),
    );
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

  /** Draws the scene once; PassNode runs it before compositing color and mask. */
  render(): void {
    if (!this.canRender) {
      return;
    }
    // PassNode also reads drawing-buffer size on render. Keep owned targets in the same frame.
    this.resize();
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
    this.#unsubscribeFilter();
    this.#unsubscribeStyle();
    await this.#queue;
    this.#pipeline.dispose();
    this.#graph.dispose();
    this.#scenePass.dispose();
  }
}
