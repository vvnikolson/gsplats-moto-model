import {
  Matrix4,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
  type Object3D,
  type PerspectiveCamera,
} from 'three/webgpu';
import { BoxCoverageProjector } from '@/math/box-projection';
import type { Point2 } from '@/math/polygon';
import type { UnsubscribeFn } from '@/engine/contracts';
import {
  MIN_SPLAT_CENTER_DEPTH,
  isSplatCenterDepthVisible,
} from '@/engine/splats/CameraSplatPickQuery';
import type { CompiledAnnotations } from '@/engine/splats/CompiledSplatAssembly';
import {
  EMPTY_ANNOTATION_SNAPSHOT,
  type AnnotationPart,
  type AnnotationSnapshot,
  type RegionAnnotation,
} from '@/engine/annotations/index';

const SAMPLE_INTERVAL_MS = 50;
const SAMPLE_BUDGET_MS = 1;
const PARTS_PER_TICK = 2;

/** Data and picking must describe the same live scene object. */
interface AnnotationTarget<K extends string> {
  readonly data: CompiledAnnotations<K>;
  readonly object: Object3D;
  /** Prepares a picker that is valid only for the current synchronous observation. */
  readonly preparePick: () => (ndc: Vector2) => K | null;
}

/** One part is the unit of sampling, cooldown and score updates. */
interface PartMeasurement<K extends string> {
  readonly partKey: K;
  readonly regions: readonly Float64Array[];
  readonly scores: Float64Array;
  measuredRevision: number;
  lastAttemptAt: number;
}

/** Owns projection, visibility sampling and publication for one viewer. */
export class AnnotationSystem<K extends string> {
  readonly #camera: PerspectiveCamera;
  readonly #onError: (error: unknown) => void;
  readonly #listeners = new Set<(snapshot: AnnotationSnapshot<K>) => void>();
  #target: AnnotationTarget<K> | null = null;
  #parts: PartMeasurement<K>[] = [];
  #disposed = false;
  #epoch = 0;
  #revision = 0;
  #cursor = 0;
  #pickRetryAt = -Infinity;
  #snapshot: AnnotationSnapshot<K> = EMPTY_ANNOTATION_SNAPSHOT;
  #nextUpdateAt: number | null = null;

  readonly #view = {
    cameraWorld: new Matrix4(),
    projection: new Matrix4(),
    objectWorld: new Matrix4(),
    coordinateSystem: 0,
    reversedDepth: false,
    near: 0,
    far: 0,
  };
  readonly #modelView = new Matrix4();
  readonly #coverageProjector = new BoxCoverageProjector();
  readonly #bounds = new Sphere();
  readonly #point = new Vector3();
  readonly #clip = new Vector4();
  readonly #ndc = new Vector2();
  readonly #sampledScores: number[] = [];

  constructor(camera: PerspectiveCamera, onError: (error: unknown) => void) {
    this.#camera = camera;
    this.#onError = onError;
  }

  get nextUpdateAt(): number | null {
    return this.#nextUpdateAt;
  }

  /** Retires the old snapshot as soon as the new scene is committed. */
  setTarget(target: AnnotationTarget<K> | null): void {
    if (
      this.#disposed ||
      (target?.data === this.#target?.data &&
        target?.object === this.#target?.object &&
        target?.preparePick === this.#target?.preparePick)
    ) {
      return;
    }
    this.#target = target;
    this.#parts =
      target?.data.parts.map(({ partKey, regions }) => ({
        partKey,
        regions,
        scores: new Float64Array(regions.length),
        measuredRevision: -1,
        lastAttemptAt: -Infinity,
      })) ?? [];
    this.reset();
  }

  /** A hidden viewport or the last unsubscribe clears scores and cooldowns. */
  reset(): void {
    if (this.#disposed) {
      return;
    }
    this.#epoch++;
    this.#revision = 0;
    this.#cursor = 0;
    this.#pickRetryAt = -Infinity;
    for (const part of this.#parts) {
      part.scores.fill(0);
      part.measuredRevision = -1;
      part.lastAttemptAt = -Infinity;
    }
    this.#commit(EMPTY_ANNOTATION_SNAPSHOT, this.#target && this.#listeners.size ? 0 : null);
  }

  onAnnotations(callback: (snapshot: AnnotationSnapshot<K>) => void): UnsubscribeFn {
    if (this.#disposed) {
      throw new Error('Viewer is disposed.');
    }
    if (this.#listeners.size === 0 && this.#target) {
      this.#nextUpdateAt = 0;
    }
    this.#listeners.add(callback);
    this.#notify(callback, this.#snapshot);
    return () => {
      if (this.#listeners.delete(callback) && this.#listeners.size === 0) {
        this.reset();
      }
    };
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#epoch++;
    this.#target = null;
    this.#parts = [];
    this.#listeners.clear();
    this.#snapshot = EMPTY_ANNOTATION_SNAPSHOT;
    this.#nextUpdateAt = null;
  }

  /** Uses the committed pose. The CPU budget is separate from the frame timestamp. */
  observe(timeMs: number, now: () => number): void {
    const target = this.#target;
    if (!target || this.#listeners.size === 0) {
      return;
    }
    const epoch = ++this.#epoch;
    target.object.updateWorldMatrix(true, false);
    let changed = this.#captureView(target.object);
    const started = now();
    let attempts = 0;
    let pick: ((ndc: Vector2) => K | null) | undefined;
    let errors: unknown[] | undefined;
    // Camera updates call observe before the deadline. Only sampling waits after a failed prepare.
    const maxAttempts = timeMs < this.#pickRetryAt ? 0 : PARTS_PER_TICK;
    for (let visited = 0; visited < this.#parts.length && attempts < maxAttempts; visited++) {
      // Finish the first part even if it overruns the soft budget.
      if (attempts > 0 && now() - started >= SAMPLE_BUDGET_MS) {
        break;
      }
      const part = this.#parts[this.#cursor]!;
      this.#cursor = (this.#cursor + 1) % this.#parts.length;
      if (
        part.measuredRevision === this.#revision ||
        timeMs < part.lastAttemptAt + SAMPLE_INTERVAL_MS
      ) {
        continue;
      }
      attempts++;
      part.lastAttemptAt = timeMs;
      try {
        for (let regionId = 0; regionId < part.regions.length; regionId++) {
          const points = part.regions[regionId]!;
          let open = 0;
          for (let offset = 3; offset < points.length; offset += 3) {
            if (this.#projectPoint(points, offset)) {
              pick ??= target.preparePick();
              if (pick(this.#ndc) === part.partKey) {
                open++;
              }
            }
          }
          // Clipped probes still count in the denominator.
          const probeCount = points.length / 3 - 1;
          this.#sampledScores[regionId] = probeCount > 0 ? open / probeCount : 0;
        }
      } catch (error: unknown) {
        (errors ??= []).push(error);
        if (!pick) {
          this.#pickRetryAt = timeMs + SAMPLE_INTERVAL_MS;
          break;
        }
        continue;
      }
      // A failed ray leaves the entire part's previous measurement intact.
      for (let regionId = 0; regionId < part.scores.length; regionId++) {
        const score = this.#sampledScores[regionId]!;
        changed ||= score !== part.scores[regionId];
        part.scores[regionId] = score;
      }
      part.measuredRevision = this.#revision;
    }

    let next = Infinity;
    for (const part of this.#parts) {
      if (part.measuredRevision !== this.#revision) {
        next = Math.min(next, Math.max(timeMs, part.lastAttemptAt + SAMPLE_INTERVAL_MS));
      }
    }
    const snapshot = changed ? this.#projectAnnotations(target) : this.#snapshot;
    // An error handler may pick, hide the viewport or replace the target. Run it after the batch.
    if (errors) {
      for (const error of errors) {
        this.#reportError(error);
      }
    }
    if (epoch === this.#epoch) {
      this.#commit(snapshot, next === Infinity ? null : Math.max(next, this.#pickRetryAt));
    }
  }

  /** Commits the complete state before calling listeners that may reset or dispose it. */
  #commit(snapshot: AnnotationSnapshot<K>, nextUpdateAt: number | null): void {
    const changed = snapshot !== this.#snapshot;
    const epoch = this.#epoch;
    this.#snapshot = snapshot;
    this.#nextUpdateAt = nextUpdateAt;
    if (changed) {
      for (const callback of this.#listeners) {
        if (epoch !== this.#epoch) {
          break;
        }
        this.#notify(callback, snapshot);
      }
    }
  }

  #notify(
    callback: (snapshot: AnnotationSnapshot<K>) => void,
    snapshot: AnnotationSnapshot<K>,
  ): void {
    try {
      callback(snapshot);
    } catch (error: unknown) {
      this.#reportError(error);
    }
  }

  #reportError(error: unknown): void {
    try {
      this.#onError(error);
    } catch (handlerError: unknown) {
      console.error('Annotation error handler failed.', handlerError);
    }
  }

  #captureView(object: Object3D): boolean {
    const camera = this.#camera;
    const view = this.#view;
    if (
      this.#revision !== 0 &&
      view.cameraWorld.equals(camera.matrixWorld) &&
      view.projection.equals(camera.projectionMatrix) &&
      view.objectWorld.equals(object.matrixWorld) &&
      view.coordinateSystem === camera.coordinateSystem &&
      view.reversedDepth === camera.reversedDepth &&
      view.near === camera.near &&
      view.far === camera.far
    ) {
      return false;
    }
    view.cameraWorld.copy(camera.matrixWorld);
    view.projection.copy(camera.projectionMatrix);
    view.objectWorld.copy(object.matrixWorld);
    view.coordinateSystem = camera.coordinateSystem;
    view.reversedDepth = camera.reversedDepth;
    view.near = camera.near;
    view.far = camera.far;
    this.#modelView.multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld);
    this.#revision++;
    return true;
  }

  /** Leaves the point in camera space for depth and distance, and writes NDC on success. */
  #projectPoint(points: Float64Array, offset: number): boolean {
    const camera = this.#camera;
    const point = this.#point.set(points[offset]!, points[offset + 1]!, points[offset + 2]!);
    point.applyMatrix4(this.#modelView);
    if (!isSplatCenterDepthVisible(-point.z, camera.near, camera.far)) {
      return false;
    }
    this.#clip.set(point.x, point.y, point.z, 1).applyMatrix4(camera.projectionMatrix);
    if (this.#clip.w <= 0) {
      return false;
    }
    this.#ndc.set(this.#clip.x / this.#clip.w, this.#clip.y / this.#clip.w);
    return Math.abs(this.#ndc.x) <= 1 && Math.abs(this.#ndc.y) <= 1;
  }

  #projectAnnotations({ data, object }: AnnotationTarget<K>): AnnotationSnapshot<K> {
    const camera = this.#camera;
    const [x, y, z, localRadius] = data.localBounds;
    this.#bounds.set(this.#point.set(x, y, z), localRadius).applyMatrix4(object.matrixWorld);
    const { center, radius } = this.#bounds;
    center.applyMatrix4(camera.matrixWorldInverse);
    const centerDepth = -center.z;
    this.#clip.set(center.x, center.y, center.z, 1).applyMatrix4(camera.projectionMatrix);
    const centerX = this.#clip.x / this.#clip.w;
    const centerY = this.#clip.y / this.#clip.w;
    const modelCenter =
      this.#clip.w > 0 && Number.isFinite(centerX) && Number.isFinite(centerY)
        ? Object.freeze({ x: (centerX + 1) / 2, y: (1 - centerY) / 2 })
        : null;
    const parts: AnnotationPart<K>[] = [];
    for (const part of this.#parts) {
      const regions: RegionAnnotation[] = [];
      for (let regionId = 0; regionId < part.regions.length; regionId++) {
        if (!this.#projectPoint(part.regions[regionId]!, 0)) {
          continue;
        }
        regions.push(
          Object.freeze({
            regionId,
            u: (this.#ndc.x + 1) / 2,
            v: (1 - this.#ndc.y) / 2,
            depth:
              radius > 0
                ? Math.max(0, Math.min(1, (-this.#point.z - centerDepth + radius) / (2 * radius)))
                : 0.5,
            cameraDistance: radius > 0 ? this.#point.length() / radius : 0,
            visibility: part.scores[regionId]!,
          }),
        );
      }
      if (regions.length > 0) {
        parts.push(Object.freeze({ partKey: part.partKey, regions: Object.freeze(regions) }));
      }
    }
    return Object.freeze({
      sourceId: data.sourceId,
      parts: Object.freeze(parts),
      coverage: parts.length
        ? this.#projectCoverage(data.coverage)
        : EMPTY_ANNOTATION_SNAPSHOT.coverage,
      modelCenter,
    });
  }

  /** Uses the same view as the anchors and freezes the fresh hulls in place. */
  #projectCoverage(boxes: CompiledAnnotations<K>['coverage']): readonly (readonly Point2[])[] {
    const { projectionMatrix, near, far } = this.#camera;
    const polygons: (readonly Point2[])[] = [];
    for (const box of boxes) {
      const polygon = this.#coverageProjector.project(
        box,
        this.#modelView.elements,
        projectionMatrix.elements,
        Math.max(MIN_SPLAT_CENTER_DEPTH, near),
        far,
      );
      if (polygon.length >= 3) {
        for (const point of polygon) {
          Object.freeze(point);
        }
        polygons.push(Object.freeze(polygon));
      }
    }
    return Object.freeze(polygons);
  }
}
