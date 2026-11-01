import type { InspectorBase, Sphere, Vector3 } from 'three/webgpu';
import type { Point2 } from '../annotations/polygon.ts';

/** Draw only after a request, or on every available animation tick. */
export type RenderMode = 'on-demand' | 'continuous';

/** Creates one inspector after the renderer is ready. The renderer owns its cleanup. */
export type InspectorFactory = () => InspectorBase;

/** Fixed diagnostic dependencies for one viewer. Omit them for normal on-demand rendering. */
export interface ViewerDiagnosticsOptions {
  /** Continuous draws do not request extra camera or picking updates. */
  readonly renderMode: RenderMode;
  /** Loads the factory without creating an inspector or attaching UI. */
  readonly loadInspector: () => Promise<InspectorFactory>;
}

/** Optional view tuning in the same local coordinates as the SPZ files. */
export interface PartViewPreset {
  /** Points from the part toward the camera. Must be finite and nonzero. */
  readonly direction: readonly [number, number, number];
  /** Multiplies the fitted distance; defaults to one and cannot be smaller. */
  readonly distanceFactor?: number;
}

/** Allowed orbit height, in radians measured down from the world's up axis. */
export interface CameraNavigationLimits {
  readonly minPolarAngle: number;
  readonly maxPolarAngle: number;
}

/** A resolved view in world coordinates. The camera copies it when accepting a command. */
export interface PartFocusTarget {
  readonly bounds: Sphere;
  /** Null lets the camera choose an outward view from the assembly center. */
  readonly direction: Vector3 | null;
  readonly distanceFactor: number;
}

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

/** Fixed region anchor whose latest local measurement passed the visibility quorum. */
export interface PartAnnotation<K extends string> {
  readonly partKey: K;
  /** Canvas-relative X in [0, 1]; off-screen anchors are omitted, never clamped. */
  readonly u: number;
  /** Canvas-relative Y in [0, 1], with zero at the top; independent of CSS size and DPR. */
  readonly v: number;
  /** Camera-axis depth within the assembly sphere: zero near, one far. */
  readonly depth: number;
}

/** One UI observation. The envelope covers the anchors in normalized canvas coordinates. */
export interface AnnotationSnapshot<K extends string> {
  readonly annotations: readonly PartAnnotation<K>[];
  readonly envelope: readonly Point2[];
}

/** Shared empty observation: no labels need no envelope or new UI identity. */
export const EMPTY_ANNOTATION_SNAPSHOT: AnnotationSnapshot<never> = Object.freeze({
  annotations: Object.freeze([]),
  envelope: Object.freeze([]),
});

/** One observation and its earliest useful next tick on the animation clock. */
export interface AnnotationObservation<K extends string> {
  readonly snapshot: AnnotationSnapshot<K>;
  /** Null means caught up; a future deadline needs no work before that time. */
  readonly nextUpdateAt: number | null;
}

/** Removes an event subscription. Calling it again has no effect. */
export type UnsubscribeFn = () => void;
