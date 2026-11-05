import type { BufferGeometry, Sphere, Vector3 } from 'three/webgpu';
import type { Bounds3 } from '../../math/index.ts';
import type { AnnotationSnapshot } from './public.ts';

/** Source geometry in assembly order. Downloads and GPU resources stay outside annotations. */
export interface AnnotationSourcePart<K extends string> {
  readonly partKey: K;
  readonly interactive: boolean;
  readonly geometry: BufferGeometry;
}

/** Read-only geometry capability borrowed for the lifetime of one assembly. */
export interface AnnotationSourceData<K extends string> {
  readonly sourceId: string;
  readonly coverageCount: number;
  /** Visits only parts with regions, in source order; region counts are derived, never cached. */
  forEachPart(visit: (partKey: K, regionCount: number) => void): void;
  /** Copies local coordinates; missing keys or regions leave target unchanged. */
  copyAnchor(partKey: K, regionId: number, target: Vector3): Vector3 | null;
  /** Visits local coordinates without lending source indices, vectors, or owned arrays. */
  forEachProbe(
    partKey: K,
    regionId: number,
    visit: (x: number, y: number, z: number) => void,
  ): void;
  /** Copies all rendered geometry's coverage, including faint and noninteractive splats. */
  copyCoverageBox<T extends Bounds3>(index: number, target: T): T | null;
  /** Copies the same assembly bounds used by camera fitting. */
  copyLocalBounds(target: Sphere): Sphere;
}

/** One observation and its next useful tick on the animation clock. */
export interface AnnotationObservation<K extends string> {
  readonly snapshot: AnnotationSnapshot<K>;
  /** Null means caught up. A deadline requests CPU sampling, never a GPU draw. */
  readonly nextUpdateAt: number | null;
}

/** Assembly-owned projector. The publisher borrows it and never releases its resources. */
export interface AnnotationProjector<K extends string> {
  readonly sourceId: string;
  project(timeMs: number): AnnotationObservation<K>;
  reset(): void;
}

/** Release capability reserved for the assembly that created the projector. */
export interface OwnedAnnotationProjector<K extends string> extends AnnotationProjector<K> {
  dispose(): void;
}
