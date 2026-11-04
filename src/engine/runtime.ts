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
import { OutlineController } from './outline/runtime.ts';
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

/** Runtime dependencies. Outline implementations are composed inside the engine. */
export type HostViewerOptions = Omit<SplatViewerOptions, 'outline' | 'outlineComposition'>;

/** Returns a closed host capability instead of exposing the implementation instance. */
export function createSplatViewer<K extends string>(options: HostViewerOptions): HostEngine<K> {
  // Configure color before uniforms, including parameter edits made before init().
  ColorManagement.workingColorSpace = SRGBColorSpace;
  const outline = new OutlineController((filter) => viewer.replaceOutlineGraph(filter));
  const viewer = new SplatViewer<K>({
    ...options,
    outline: () => outline.filter,
    outlineComposition: outline.composition,
  });
  return Object.freeze({
    outlines: outline.controls,
    get isInteractive() {
      return viewer.isInteractive;
    },
    init: () => viewer.init(),
    loadAssembly: (manifest) => viewer.loadAssembly(manifest),
    setHighlightedParts: (state) => viewer.setHighlightedParts(state),
    focusPart: (key) => viewer.focusPart(key),
    onAnnotations: (callback) => viewer.onAnnotations(callback),
    dispose: () => viewer.dispose(),
    navigate: (command) => viewer.navigate(command),
    resize: (viewport) => viewer.resize(viewport),
    pick: (ndc) => viewer.pick(ndc),
    requestFrame: () => viewer.requestFrame(),
    onFrame: (callback) => viewer.onFrame(callback),
    onViewChange: (callback) => viewer.onViewChange(callback),
  } satisfies HostEngine<K>);
}
