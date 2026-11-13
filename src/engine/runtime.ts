import type {
  NavigationCommand,
  RenderViewport,
  EngineFrame,
  ViewChange,
  UnsubscribeFn,
} from './contracts.ts';
import type { ViewerPort } from './ports.ts';
import type { SplatViewerOptions } from './core/SplatViewer.ts';
import { SplatViewer } from './core/SplatViewer.ts';
import { ColorManagement, SRGBColorSpace } from 'three/webgpu';

export type { GraphicsRuntime } from './graphics.ts';
export { SPZGeometrySource } from './splats/AssemblyLoader.ts';

/** Host commands. Browser adapters receive no scene, camera or render method. */
export interface HostEngine<K extends string> extends ViewerPort<K> {
  readonly isInteractive: boolean;
  navigate(command: NavigationCommand): void;
  resize(viewport: RenderViewport): void;
  pick(ndc: { readonly x: number; readonly y: number }): K | null;
  requestFrame(): void;
  onFrame(callback: (frame: EngineFrame) => void): UnsubscribeFn;
  onViewChange(callback: (change: ViewChange) => void): UnsubscribeFn;
}

/** Sets the color policy before construction and exposes only host commands. */
export function createSplatViewer<K extends string>(options: SplatViewerOptions): HostEngine<K> {
  // Configure color before uniforms, including parameter edits made before init().
  ColorManagement.workingColorSpace = SRGBColorSpace;
  return Object.freeze(new SplatViewer<K>(options));
}
