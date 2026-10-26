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
import { mix, mrt, output, pass, uv, vec4 } from 'three/tsl';
import type { UnsubscribeFn } from './contracts.ts';
import type { OutlineFilter, OutlineGraph, OutlineSource } from './outline/contracts.ts';
import type { OutlineStyle } from './outline/OutlineStyle.ts';

/** Fixed dependencies for the scene pass and hover-outline composite. */
export interface SplatFramePipelineOptions {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly camera: Camera;
  readonly outline: OutlineFilter;
  readonly outlineStyle: OutlineStyle;
  /** Requests a draw when an exclusive preparation has released the renderer. */
  readonly invalidate: () => void;
}

/** Owns one color/mask pass and a fullscreen hover-outline composite. */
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
    this.#source = { mask, uv: uv() };
    this.#filter = outline;
    let graph: OutlineGraph | null = null;
    let pipeline: RenderPipeline | null = null;
    let unsubscribe: UnsubscribeFn | null = null;
    try {
      graph = outline.build(this.#source);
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
    return mix(color.sample(this.#source.uv), this.#options.outlineStyle.colorNode, graph.coverage);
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
    this.#unsubscribeFilter();
    this.#unsubscribeStyle();
    await this.#queue;
    this.#pipeline.dispose();
    this.#graph.dispose();
    this.#scenePass.dispose();
  }
}
