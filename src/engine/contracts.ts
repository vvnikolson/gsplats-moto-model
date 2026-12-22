import type { PolarLimits } from '@/math/camera-flight';
import type { AnnotationSnapshot } from '@/engine/annotations/index';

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

/** Three support points in SPZ coordinates. The root transform places them on the studio floor. */
export interface StudioContacts {
  readonly frontWheel: readonly [number, number, number];
  readonly rearWheel: readonly [number, number, number];
  readonly sideStand: readonly [number, number, number];
}

/** Nonempty assembly and its shared transform, snapshotted before downloads. */
export interface AssemblyManifest<K extends string> {
  readonly parts: readonly [PartDescriptor<K>, ...PartDescriptor<K>[]];
  readonly rootTransform: AssemblyTransform;
  /** Opts into a studio floor. The transformed contacts must lie on y = 0 in meters. */
  readonly studioContacts?: StudioContacts;
}

/** Current hover and selection. Both update together; null clears a field. */
export interface HighlightState<K extends string> {
  readonly hovered: K | null;
  readonly selected: K | null;
}

/** Removes an event subscription. Calling it again has no effect. */
export type UnsubscribeFn = () => void;

/** Outline algorithm; Cross4 is the one-pixel option. */
export type OutlineKind = 'pyramid-dog' | 'cross4';

/** Mask cutoff for the exterior band. */
export interface Cross4Parameters {
  readonly threshold: number;
}

/** Mask conditioning and the three contributions to the DoG outline. */
export interface PyramidDoGParameters {
  readonly maskSmoothing: number;
  /** The low cutoff must stay below the high cutoff. */
  readonly thresholdLow: number;
  readonly thresholdHigh: number;
  /** Radius in drawing-buffer pixels. */
  readonly coreRadius: number;
  readonly coreGain: number;
  readonly nearWeight: number;
  readonly farWeight: number;
}

/** Fixed numeric limits and initial value. Step guides editing. */
export interface OutlineParameterDescriptor {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly default: number;
}

/** Settings to update together. Omitted fields keep their current values. */
export interface OutlinePatch {
  readonly cross4?: Partial<Cross4Parameters>;
  readonly pyramid?: Partial<PyramidDoGParameters>;
  readonly color?: string;
  readonly hiddenOpacity?: number;
}

/** The installed selection and the retained settings of both algorithms. */
export interface OutlineSnapshot {
  readonly selected: OutlineKind;
  readonly cross4: Cross4Parameters;
  readonly pyramid: PyramidDoGParameters;
  /** sRGB color in #RRGGBB format. */
  readonly color: string;
  readonly hiddenOpacity: number;
}

/** Viewer-facing outline settings. After disposal, the last snapshot stays readable and methods throw. */
export interface OutlineControls {
  readonly snapshot: OutlineSnapshot;
  readonly parameterDescriptors: {
    readonly cross4: Readonly<Record<keyof Cross4Parameters, OutlineParameterDescriptor>>;
    readonly pyramid: Readonly<Record<keyof PyramidDoGParameters, OutlineParameterDescriptor>>;
  };
  /** Validates the entire patch before changing any settings. */
  configure(patch: OutlinePatch): void;
  /** Selects a filter synchronously and retains both filters' settings. */
  select(kind: OutlineKind): void;
  /** Fires once after a changed snapshot is committed. */
  onChange(listener: () => void): UnsubscribeFn;
}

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
   * Null clears part focus and its flight at the displayed pose.
   */
  focusPart(key: K | null): K | null;
  /** Clears part focus and flies to a pose or to the fitted overview when omitted. */
  flyToCameraPose(pose?: CameraPose): void;
  /** Returns an independent, deeply frozen snapshot of the displayed orbit. */
  getCameraPose(): CameraPose;
  /**
   * Replaces a loaded scene's view, cancelling flight and inertia. Wraps azimuth and clamps polar.
   * Moving the look-at clears part focus, even when the world position is unchanged.
   * Throws RangeError for malformed data, invalid numbers or an unrepresentable pose.
   * Requires a loaded assembly.
   */
  setCameraPose(pose: CameraPose): void;
  /** Observes one atomic camera frame before drawing; idle draws publish nothing. */
  onFrame(callback: (frame: EngineFrame<K>) => void): UnsubscribeFn;
  /** Replays the current snapshot. Observations pause while there are no subscribers. */
  onAnnotations(callback: (snapshot: AnnotationSnapshot<K>) => void): UnsubscribeFn;
}
