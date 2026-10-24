import type { Node } from 'three/webgpu';
import 'three/addons/objects/GaussianSplat.js';

declare module 'three/addons/objects/GaussianSplat.js' {
  /** Vertex-stage extension supplied by the pinned Three.js patch. */
  interface GaussianSplat {
    /** Original source index, read through the native sorting permutation. */
    readonly sourceIndexNode: Node<'uint'>;
  }
}
