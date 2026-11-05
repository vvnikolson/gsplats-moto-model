import type { Point2 } from '../../math/index.ts';

/** One fixed regional anchor projected in the current camera, with its last measured score. */
export interface RegionAnnotation {
  readonly regionId: number;
  /** Canvas-relative X in [0, 1]; clipped anchors are omitted, never clamped. */
  readonly u: number;
  /** Canvas-relative Y in [0, 1], with zero at the top; independent of DPR. */
  readonly v: number;
  /** Camera-axis depth inside the assembly sphere, from near (0) to far (1). */
  readonly depth: number;
  /** Camera-to-anchor distance in world assembly radii, independent of clipping planes. */
  readonly cameraDistance: number;
  /** Last open / total probe measurement, independent of presentation quorum. */
  readonly visibility: number;
}

/** Raw regions of one part. Eligibility and region selection belong to presentation. */
export interface AnnotationPart<K extends string> {
  readonly partKey: K;
  readonly regions: readonly RegionAnnotation[];
}

/** Immutable sensor output. Coverage polygons remain separate to preserve gaps. */
export interface AnnotationSnapshot<K extends string> {
  /** Opaque assembly identity; a new source must not inherit old presentation state. */
  readonly sourceId: string | null;
  readonly parts: readonly AnnotationPart<K>[];
  /** Separate convex polygons in normalized canvas coordinates. */
  readonly coverage: readonly (readonly Point2[])[];
  /** Unclamped projected sphere center, or null when it cannot be projected. */
  readonly modelCenter: Point2 | null;
}

/** A complete sensor snapshot and the animation timestamp of its committed view. */
export interface AnnotationFrame<K extends string> {
  readonly timeMs: number;
  readonly snapshot: AnnotationSnapshot<K>;
}

/** No active projection: initial state, a hidden viewport, or a source awaiting its first draw. */
export const EMPTY_ANNOTATION_SNAPSHOT: AnnotationSnapshot<never> = Object.freeze({
  sourceId: null,
  parts: Object.freeze([]),
  coverage: Object.freeze([]),
  modelCenter: null,
});
