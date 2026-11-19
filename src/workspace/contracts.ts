import type {
  CameraNavigationLimits,
  PartPointerEvent,
  UnsubscribeFn,
  ViewerPort,
} from '../engine/index.ts';

/** Browser diagnostics opt-in. Inspector constructors never enter application contracts. */
export interface ViewerDiagnostics {
  readonly renderMode: 'on-demand' | 'continuous';
}

/** Browser placement and fixed camera policy for one mount. */
export interface CanvasViewerOptions {
  readonly container: HTMLElement;
  readonly navigationLimits?: CameraNavigationLimits;
  readonly diagnostics?: ViewerDiagnostics;
  readonly onError?: (error: unknown) => void;
}

/** Free camera with or without picking, or orbit and zoom around a reached part. */
export type CanvasInputMode = 'free-picking' | 'free-camera' | 'focus-orbit';

/** Application view of the browser host. Input and GPU plumbing stay private. */
export interface CanvasViewerPort<K extends string> {
  /** Direct scene capability. Browser listeners and resource lifetime stay with this host. */
  readonly view: ViewerPort<K>;
  /** Applies the browser picking and camera navigation policy together. */
  setInputMode(mode: CanvasInputMode): void;
  onPartPointerEvent(callback: (event: PartPointerEvent<K>) => void): UnsubscribeFn;
  dispose(): Promise<void>;
}

/** Composition-time host factory; fake hosts implement the same interface without WebGPU. */
export interface CanvasViewerFactory {
  <K extends string>(options: CanvasViewerOptions): CanvasViewerPort<K>;
}
