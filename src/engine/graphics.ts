import type { WebGPURenderer } from 'three/webgpu';

/** Owned graphics lifecycle. Only the technical host bridge may implement this interface. */
export interface GraphicsRuntime {
  readonly renderer: WebGPURenderer;
  readonly renderMode: 'on-demand' | 'continuous';
  readonly now: () => number;
  init(signal: AbortSignal): Promise<void>;
  dispose(): Promise<void>;
}
