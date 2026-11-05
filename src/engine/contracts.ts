import type { PolarLimits } from '../math/index.ts';

/** Logical canvas size and device scale, supplied by the host. Zero size suspends drawing. */
export interface RenderViewport {
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
}

/** A committed camera frame, published before the GPU draw. */
export interface EngineFrame {
  readonly timeMs: number;
  readonly interactive: boolean;
}

/** Invalidates host-side pointer projections without exposing the camera or scene. */
export interface ViewChange {
  readonly reason: 'navigation' | 'resize' | 'assembly';
}

/** Optional view tuning in the same local coordinates as the SPZ files. */
export interface PartViewPreset {
  /** Points from the part toward the camera. Must be finite and nonzero. */
  readonly direction: readonly [number, number, number];
  /** Multiplies the fitted distance; defaults to one and cannot be smaller. */
  readonly distanceFactor?: number;
}

/** Allowed orbit height, in radians measured down from the world's up axis. */
export type CameraNavigationLimits = PolarLimits;

/** Semantic camera input. Orbit and pan deltas use fractions of viewport height. */
export type NavigationCommand =
  | { readonly type: 'start' | 'end' }
  | { readonly type: 'orbit' | 'pan'; readonly x: number; readonly y: number }
  | { readonly type: 'dolly'; readonly scale: number };

/** One SPZ file in shared local coordinates. K comes from the application. */
export interface PartDescriptor<K extends string> {
  readonly key: K;
  readonly url: string;
  /** Noninteractive splats still block pointer hits on parts behind them. */
  readonly interactive: boolean;
  readonly viewPreset?: PartViewPreset;
}

/** Transform of the complete assembly. Rotation uses XYZ Euler angles in radians. */
export interface AssemblyTransform {
  readonly rotation: readonly [number, number, number];
  readonly position?: readonly [number, number, number];
  /** Uniform positive scale; individual parts never receive separate transforms. */
  readonly scale?: number;
}

/** Nonempty assembly and its shared transform, snapshotted before downloads. */
export interface AssemblyManifest<K extends string> {
  readonly parts: readonly [PartDescriptor<K>, ...PartDescriptor<K>[]];
  readonly rootTransform: AssemblyTransform;
}

/** Current hover and selection. Both update together; null clears a field. */
export interface HighlightState<K extends string> {
  readonly hovered: K | null;
  readonly selected: K | null;
}

/** Click or hover result. Misses and noninteractive parts return null. */
export interface PartPointerEvent<K extends string> {
  readonly type: 'hover' | 'click';
  readonly partKey: K | null;
}

/** Removes an event subscription. Calling it again has no effect. */
export type UnsubscribeFn = () => void;
