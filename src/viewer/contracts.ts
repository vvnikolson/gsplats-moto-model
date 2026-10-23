/** Stable names used by the application. Numeric GPU IDs stay inside the viewer. */
export type PartKey =
  | 'body'
  | 'case'
  | 'crash_bars'
  | 'exhaust_pipe'
  | 'rear_brake_pedal'
  | 'right_footpeg'
  | 'right_mirror'
  | 'right_pass_footpeg';

/** One SPZ file in the assembly's shared local coordinate system. */
export interface PartDescriptor {
  readonly key: PartKey;
  readonly url: string;
  /** Noninteractive splats still block pointer hits on parts behind them. */
  readonly interactive: boolean;
}

/** Transform of the complete assembly. Rotation uses XYZ Euler angles in radians. */
export interface AssemblyTransform {
  readonly rotation: readonly [number, number, number];
  readonly position?: readonly [number, number, number];
  /** Uniform positive scale; individual parts never receive separate transforms. */
  readonly scale?: number;
}

/** Complete load request. The loader snapshots it before starting any downloads. */
export interface AssemblyManifest {
  readonly parts: readonly [PartDescriptor, ...PartDescriptor[]];
  readonly rootTransform: AssemblyTransform;
}

/** Full highlight snapshot. Both fields change together; null clears one channel. */
export interface HighlightState {
  readonly hovered: PartKey | null;
  readonly selected: PartKey | null;
}

/** Semantic hit result. A miss or a hit on the noninteractive body yields null. */
export interface PartPointerEvent {
  readonly type: 'hover' | 'click';
  readonly partKey: PartKey | null;
}

/** Removes an event subscription. Calling it again has no effect. */
export type UnsubscribeFn = () => void;
