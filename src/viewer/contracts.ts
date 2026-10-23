/** One SPZ file in shared local coordinates. K comes from the application. */
export interface PartDescriptor<K extends string> {
  readonly key: K;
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
