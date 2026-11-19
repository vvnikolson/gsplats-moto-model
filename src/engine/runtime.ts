import type {
  NavigationCommand,
  RenderViewport,
  ViewChange,
  UnsubscribeFn,
  ViewerPort,
} from './contracts.ts';
import type { SplatViewerOptions } from './core/SplatViewer.ts';
import { SplatViewer } from './core/SplatViewer.ts';
import type { CameraNavigationMode } from './core/CameraRig.ts';
import { ColorManagement, SRGBColorSpace } from 'three/webgpu';

export type { GraphicsRuntime } from './graphics.ts';
export { SPZGeometrySource } from './splats/AssemblyLoader.ts';

/** Host commands. Browser adapters receive no scene, camera or render method. */
export interface HostEngine<K extends string> {
  readonly view: ViewerPort<K>;
  init(): Promise<void>;
  dispose(): Promise<void>;
  readonly isInteractive: boolean;
  /** Changes manual input policy and clears accumulated motion on a real mode change. */
  setNavigationMode(mode: CameraNavigationMode): void;
  navigate(command: NavigationCommand): void;
  resize(viewport: RenderViewport): void;
  pick(ndc: { readonly x: number; readonly y: number }): K | null;
  requestFrame(): void;
  /** Runs host picking after camera movement and before the public frame snapshot is built. */
  onBeforeFrame(callback: () => void): UnsubscribeFn;
  onViewChange(callback: (change: ViewChange) => void): UnsubscribeFn;
}

/** Sets the color policy before construction and exposes only host commands. */
export function createSplatViewer<K extends string>(options: SplatViewerOptions): HostEngine<K> {
  // Configure color before uniforms, including parameter edits made before init().
  ColorManagement.workingColorSpace = SRGBColorSpace;
  return new SplatViewer<K>(options);
}
