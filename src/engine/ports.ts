import type { AnnotationFrame } from './annotations/index.ts';
import type { AssemblyManifest, HighlightState, UnsubscribeFn } from './contracts.ts';
import type { OutlineControls } from './outline/index.ts';

/** Application commands and observations. Scene and GPU resources stay private. */
export interface ViewerPort<K extends string> {
  readonly outlines: OutlineControls;
  init(): Promise<void>;
  loadAssembly(manifest: AssemblyManifest<K>): Promise<void>;
  setHighlightedParts(state: HighlightState<K>): void;
  focusPart(key: K): void;
  onAnnotations(callback: (frame: AnnotationFrame<K>) => void): UnsubscribeFn;
  dispose(): Promise<void>;
}
