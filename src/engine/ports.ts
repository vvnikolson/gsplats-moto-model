import type { AnnotationSnapshot } from './annotations/index.ts';
import type { AssemblyManifest, HighlightState, UnsubscribeFn } from './contracts.ts';
import type { OutlineControls } from './outline/index.ts';

/** Application commands and observations. Scene and GPU resources stay private. */
export interface ViewerPort<K extends string> {
  readonly outlines: OutlineControls;
  /** Optional eager GPU initialization. Repeated calls share the same result. */
  init(): Promise<void>;
  /** Initializes the GPU as needed while loading the replacement assembly. */
  loadAssembly(manifest: AssemblyManifest<K>): Promise<void>;
  setHighlightedParts(state: HighlightState<K>): void;
  focusPart(key: K): void;
  /** Replays the current snapshot immediately; sampling time stays inside the engine. */
  onAnnotations(callback: (snapshot: AnnotationSnapshot<K>) => void): UnsubscribeFn;
  dispose(): Promise<void>;
}
