import type { PolarLimits } from '../math/index.ts';
import type { AnnotationSnapshot } from './annotations/index.ts';
import type { OutlineControls } from './outline/index.ts';

/** Logical canvas size and device scale, supplied by the host. Zero size suspends drawing. */
export interface RenderViewport {
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
}

/** A committed camera frame, published before the GPU draw. */
export interface EngineFrame<K extends string = string> extends CameraView<K> {
  readonly timeMs: number;
  readonly interactive: boolean;
}

/** One observed camera view. Position is derived by the engine, never supplied by a caller. */
export interface CameraView<K extends string = string> {
  readonly cameraPose: CameraPose;
  readonly cameraPosition: { readonly x: number; readonly y: number; readonly z: number };
  /** Accepted focus target. After arrival, orbit and zoom retain it while the look-at stays fixed. */
  readonly focusedPart: K | null;
}

/** Successful scene commit, including the camera applied before any assembly notification. */
export interface AssemblyLoadResult<K extends string = string> extends CameraView<K> {
  readonly sourceId: string;
  readonly cameraRestore: 'overview' | 'restored' | 'invalid-pose';
}

/** World-space orbit with +Y up and no roll. Angles are radians; distance uses world units. */
export interface CameraPose {
  readonly target: { readonly x: number; readonly y: number; readonly z: number };
  /** Angle around +Y in [-PI, PI): zero is +Z; positive turns toward +X. */
  readonly azimuth: number;
  /** Angle down from +Y, inside the configured band and away from both poles. */
  readonly polar: number;
  /** Positive distance from the look-at point to the camera, in world units. */
  readonly distance: number;
}

/** Invalidates host-side pointer projections without exposing the camera or scene. */
export interface ViewChange {
  readonly reason: 'navigation' | 'resize' | 'assembly' | 'pose';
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

/** Scene commands and observations. Resource lifetime belongs to the hosting viewer. */
export interface ViewerPort<K extends string> {
  readonly outlines: OutlineControls;
  /**
   * Commits a replacement and its optional initial pose together. Invalid poses use the overview.
   * A replacement clears the previous assembly's highlights. The first load applies any staged highlights.
   * Source replacement retires old annotations with an empty snapshot; new-source observations
   * start on a later frame, after this promise settles.
   */
  loadAssembly(
    manifest: AssemblyManifest<K>,
    initialPose?: CameraPose,
  ): Promise<AssemblyLoadResult<K>>;
  setHighlightedParts(state: HighlightState<K>): void;
  /**
   * Returns the accepted focus. An unknown or noninteractive key keeps the current focus.
   * Null cancels the flight and clears focus at the displayed pose.
   */
  focusPart(key: K | null): K | null;
  /** Returns an independent, deeply frozen snapshot of the displayed orbit. */
  getCameraPose(): CameraPose;
  /**
   * Replaces a loaded scene's view, cancelling flight and inertia. Wraps azimuth and clamps polar.
   * Moving the look-at clears part focus, even when the world position is unchanged.
   * Throws Error if the host has restricted navigation to the focused part.
   * Throws RangeError for malformed data, invalid numbers or an unrepresentable pose.
   * Requires a loaded assembly.
   */
  setCameraPose(pose: CameraPose): void;
  /** Observes one atomic camera frame before drawing; idle draws publish nothing. */
  onFrame(callback: (frame: EngineFrame<K>) => void): UnsubscribeFn;
  /** Replays the current snapshot. Observations pause while there are no subscribers. */
  onAnnotations(callback: (snapshot: AnnotationSnapshot<K>) => void): UnsubscribeFn;
}
