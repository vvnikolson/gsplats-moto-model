import type { Node, TextureNode } from 'three/webgpu';
import type { UnsubscribeFn } from '../contracts.ts';

/** Borrowed scene-mask input. All passes use drawing-buffer pixels. */
export interface OutlineSource {
  /** R contains the continuous visible hover contribution, not a part ID. */
  readonly mask: TextureNode;
  readonly uv: Node<'vec2'>;
}

/** A built TSL graph. GPU compilation happens on its first render. */
export interface OutlineGraph {
  readonly coverage: Node<'float'>;
  /** Releases owned intermediate nodes once; never releases the input mask. */
  dispose(): void;
}

/** Filter parameters may be shared; each build owns a separate GPU graph. */
export interface OutlineFilter {
  build(source: OutlineSource): OutlineGraph;
  /** Runs after a complete parameter change. Unsubscribing twice is safe. */
  onChange(listener: () => void): UnsubscribeFn;
}
