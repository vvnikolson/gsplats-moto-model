import type { Node, TextureNode } from 'three/webgpu';
import type { UnsubscribeFn } from '../contracts.ts';

/** Borrowed full-resolution mask. Each graph chooses its intermediate resolutions. */
export interface OutlineSource {
  /** Linear-filtered R contains continuous hover contribution. Discrete kernels use textureLoad. */
  readonly mask: TextureNode;
  readonly uv: Node<'vec2'>;
}

/** A built TSL graph. GPU compilation happens on its first render. */
export interface OutlineGraph {
  readonly coverage: Node<'float'>;
  /** Sets owned target sizes from positive physical pixels before drawing. No rendering or recompilation. */
  resize(width: number, height: number): void;
  /** Releases owned intermediate nodes once; never releases the input mask. */
  dispose(): void;
}

/** Filter parameters may be shared; each build owns a separate GPU graph. */
export interface OutlineFilter {
  build(source: OutlineSource): OutlineGraph;
  /** Runs after a complete parameter change. Unsubscribing twice is safe. */
  onChange(listener: () => void): UnsubscribeFn;
}

/** Optional settings contract. Graph structure is fixed at construction; configure only updates uniforms. */
export interface ConfigurableOutlineFilter<
  K extends string,
  P extends object,
> extends OutlineFilter {
  readonly kind: K;
  /** A derived snapshot, never a second mutable settings store. */
  readonly parameters: P;
  configure(parameters: P): void;
}
