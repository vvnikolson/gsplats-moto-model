import type { Node, TextureNode } from 'three/webgpu';
import type { UnsubscribeFn } from '../contracts.ts';
import type { OutlineControl, OutlineKind } from './public.ts';

/** Borrowed fields from one scene draw. RG always means [hover, selection]. */
export interface OutlineSource {
  /** Part opacity accumulated without attenuation by other parts. Defines the contour. */
  readonly fullMask: TextureNode;
  /** Part contribution remaining after other splats blend over it. Defines visibility. */
  readonly visibleMask: TextureNode;
  /** Shared coordinates; both fields have the same physical size and linear color space. */
  readonly uv: Node<'vec2'>;
}

/** A built TSL graph. GPU compilation happens on its first render. */
export interface OutlineGraph {
  /** Independent [hover, selection] coverage in [0, 1]. Only the compositor combines them. */
  readonly coverage: Node<'vec2'>;
  /** Visibility at the contour, in [0, 1], carried from the filter's interior support. */
  readonly visibility: Node<'vec2'>;
  /** Sets owned target sizes from positive physical pixels before drawing. No rendering or recompilation. */
  resize(width: number, height: number): void;
  /** Releases owned intermediate nodes once; never releases the borrowed masks. */
  dispose(): void;
}

/** Filter parameters may be shared; each build owns a separate GPU graph. */
export interface OutlineFilter {
  /** Borrows the source and transfers ownership of the returned graph to the caller. */
  build(source: OutlineSource): OutlineGraph;
  /** Runs after a complete parameter change. Unsubscribing twice is safe. */
  onChange(listener: () => void): UnsubscribeFn;
}

/** Optional settings contract. Graph structure is fixed at construction; configure only updates uniforms. */
export interface ConfigurableOutlineFilter<K extends OutlineKind, P extends object>
  extends OutlineFilter, OutlineControl<K, P> {}

/** Applies the shared appearance without exposing its uniforms to the frame pipeline. */
export interface OutlineComposition {
  /** Builds a root for a new graph. Parameter edits and target resizes reuse that root. */
  compose(color: Node<'vec4'>, graph: OutlineGraph): Node<'vec4'>;
  /** Requests a draw after appearance uniforms change; never requests a graph rebuild. */
  onChange(listener: () => void): UnsubscribeFn;
}
