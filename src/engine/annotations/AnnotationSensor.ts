import {
  Matrix4,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
  type Object3D,
  type PerspectiveCamera,
} from 'three/webgpu';
import type {
  AnnotationObservation,
  AnnotationProjector,
  AnnotationSourceData,
  OwnedAnnotationProjector,
} from './contracts.ts';
import { MIN_SPLAT_CENTER_DEPTH, isSplatCenterDepthVisible } from '../geometry/splatEligibility.ts';
import { BoxCoverageProjector } from '../../math/index.ts';
import type { Point2 } from '../../math/index.ts';
import {
  EMPTY_ANNOTATION_SNAPSHOT,
  type AnnotationSnapshot,
  type AnnotationPart,
  type RegionAnnotation,
} from './public.ts';

const SAMPLE_INTERVAL_MS = 50;
const SAMPLE_BUDGET_MS = 1;
const PARTS_PER_TICK = 2;

/** Fixed capabilities for one assembly; pointer and visibility queries share pick. */
export interface AnnotationSensorOptions<K extends string> {
  readonly source: AnnotationSourceData<K>;
  readonly object: Object3D;
  readonly camera: PerspectiveCamera;
  readonly pick: (ndc: Vector2) => K | null;
  /** Measures CPU cost, independently of the animation timestamp supplied to observe. */
  readonly now: () => number;
  readonly onError: (error: unknown) => void;
}

/** One part is the atomic unit of visibility sampling. */
interface VisibilityMeasurement<K extends string> {
  readonly partKey: K;
  readonly scores: readonly number[];
  readonly measuredRevision: number;
  readonly lastAttemptAt: number;
}

/** Dependencies of projection and picking; the viewer does not keep another view cache. */
interface AnnotationView {
  readonly cameraWorld: Matrix4;
  readonly projection: Matrix4;
  readonly objectWorld: Matrix4;
  readonly coordinateSystem: number;
  readonly reversedDepth: boolean;
  readonly near: number;
  readonly far: number;
}

/** Projects fixed anchors and spreads complete part measurements across ticks. */
export class AnnotationSensor<K extends string> implements AnnotationProjector<K> {
  #state: 'active' | 'disposed' = 'active';
  readonly #options: AnnotationSensorOptions<K>;
  readonly #coverageProjector = new BoxCoverageProjector();
  readonly #coverageBox = {
    min: { x: 0, y: 0, z: 0 },
    max: { x: 0, y: 0, z: 0 },
  };
  #parts: VisibilityMeasurement<K>[];
  #view: AnnotationView | null = null;
  #revision = 0;
  #cursor = 0;
  #snapshot: AnnotationSnapshot<K> = EMPTY_ANNOTATION_SNAPSHOT;
  #modelView = new Matrix4();
  #bounds = new Sphere();
  #point = new Vector3();
  #clip = new Vector4();
  #ndc = new Vector2();

  constructor(options: AnnotationSensorOptions<K>) {
    this.#options = options;
    this.#parts = [];
    options.source.forEachPart((partKey, regionCount) => {
      this.#parts.push({
        partKey,
        scores: Object.freeze(Array<number>(regionCount).fill(0)),
        measuredRevision: -1,
        lastAttemptAt: -Infinity,
      });
    });
  }

  get sourceId(): string {
    return this.#options.source.sourceId;
  }

  /** A hidden viewport ends the epoch; restoration starts without an old cooldown. */
  reset(): void {
    this.#view = null;
    this.#revision = 0;
    this.#cursor = 0;
    this.#snapshot = EMPTY_ANNOTATION_SNAPSHOT;
    this.#parts = this.#parts.map(({ partKey, scores }) => ({
      partKey,
      scores: Object.freeze(scores.map(() => 0)),
      measuredRevision: -1,
      lastAttemptAt: -Infinity,
    }));
  }

  /** Ends access to assembly resources; late observations return the empty snapshot. */
  dispose(): void {
    this.reset();
    this.#state = 'disposed';
  }

  /** Uses the rendered pose. A sampling deadline never requests a GPU draw. */
  project(timeMs: number): AnnotationObservation<K> {
    if (this.#state === 'disposed') {
      return { snapshot: EMPTY_ANNOTATION_SNAPSHOT, nextUpdateAt: null };
    }
    const { object, camera, now, onError } = this.#options;
    object.updateWorldMatrix(true, false);
    let changed = this.#captureView();
    this.#modelView.multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld);
    const started = now();
    let attempts = 0;
    for (let visited = 0; visited < this.#parts.length && attempts < PARTS_PER_TICK; visited++) {
      // Finish one part even if it overruns. Never mix probes from different poses.
      if (attempts > 0 && now() - started >= SAMPLE_BUDGET_MS) {
        break;
      }
      const index = this.#cursor;
      this.#cursor = (index + 1) % this.#parts.length;
      const previous = this.#parts[index]!;
      if (
        previous.measuredRevision === this.#revision ||
        timeMs < previous.lastAttemptAt + SAMPLE_INTERVAL_MS
      ) {
        continue;
      }
      attempts++;
      try {
        const scores = this.#sampleScores(previous);
        this.#parts[index] = {
          partKey: previous.partKey,
          scores,
          measuredRevision: this.#revision,
          lastAttemptAt: timeMs,
        };
        for (let region = 0; region < scores.length; region++) {
          changed ||= scores[region] !== previous.scores[region];
        }
      } catch (error: unknown) {
        this.#parts[index] = { ...previous, lastAttemptAt: timeMs };
        onError(error);
      }
    }
    if (changed) {
      this.#snapshot = this.#projectAnnotations();
    }
    let next = Infinity;
    for (const part of this.#parts) {
      if (part.measuredRevision !== this.#revision) {
        next = Math.min(next, Math.max(timeMs, part.lastAttemptAt + SAMPLE_INTERVAL_MS));
      }
    }
    return Object.freeze({
      snapshot: this.#snapshot,
      nextUpdateAt: next === Infinity ? null : next,
    });
  }

  /** Coverage and anchors use the same committed model-view matrix. */
  #projectCoverage(): readonly (readonly Point2[])[] {
    const { source, camera } = this.#options;
    const polygons: (readonly Point2[])[] = [];
    for (let index = 0; index < source.coverageCount; index++) {
      source.copyCoverageBox(index, this.#coverageBox);
      const polygon = this.#coverageProjector.project(
        this.#coverageBox,
        this.#modelView.elements,
        camera.projectionMatrix.elements,
        Math.max(MIN_SPLAT_CENTER_DEPTH, camera.near),
        camera.far,
      );
      if (polygon.length >= 3) {
        polygons.push(Object.freeze(polygon.map((point) => Object.freeze(point))));
      }
    }
    return Object.freeze(polygons);
  }

  #captureView(): boolean {
    const { camera, object } = this.#options;
    const previous = this.#view;
    if (
      previous &&
      previous.cameraWorld.equals(camera.matrixWorld) &&
      previous.projection.equals(camera.projectionMatrix) &&
      previous.objectWorld.equals(object.matrixWorld) &&
      previous.coordinateSystem === camera.coordinateSystem &&
      previous.reversedDepth === camera.reversedDepth &&
      previous.near === camera.near &&
      previous.far === camera.far
    ) {
      return false;
    }
    this.#view = {
      cameraWorld: (previous?.cameraWorld ?? new Matrix4()).copy(camera.matrixWorld),
      projection: (previous?.projection ?? new Matrix4()).copy(camera.projectionMatrix),
      objectWorld: (previous?.objectWorld ?? new Matrix4()).copy(object.matrixWorld),
      coordinateSystem: camera.coordinateSystem,
      reversedDepth: camera.reversedDepth,
      near: camera.near,
      far: camera.far,
    };
    this.#revision++;
    return true;
  }

  /** Retains camera-axis depth in point.z while projecting the local point into NDC. */
  #projectPoint(): boolean {
    const { camera } = this.#options;
    this.#point.applyMatrix4(this.#modelView);
    const depth = -this.#point.z;
    // Same center clipping as CameraSplatPickQuery, including GaussianSplat's 0.01 floor.
    if (!isSplatCenterDepthVisible(depth, camera.near, camera.far)) {
      return false;
    }
    this.#clip
      .set(this.#point.x, this.#point.y, this.#point.z, 1)
      .applyMatrix4(camera.projectionMatrix);
    if (this.#clip.w <= 0) {
      return false;
    }
    this.#ndc.set(this.#clip.x / this.#clip.w, this.#clip.y / this.#clip.w);
    return (
      Number.isFinite(this.#ndc.x) &&
      Number.isFinite(this.#ndc.y) &&
      Math.abs(this.#ndc.x) <= 1 &&
      Math.abs(this.#ndc.y) <= 1
    );
  }

  #sampleScores({ partKey, scores: previousScores }: VisibilityMeasurement<K>): readonly number[] {
    const { source, pick } = this.#options;
    const scores: number[] = [];
    for (let region = 0; region < previousScores.length; region++) {
      let total = 0;
      let open = 0;
      source.forEachProbe(partKey, region, (x, y, z) => {
        total++;
        this.#point.set(x, y, z);
        if (this.#projectPoint() && pick(this.#ndc) === partKey) {
          open++;
        }
      });
      scores.push(total > 0 ? open / total : 0);
    }
    return Object.freeze(scores);
  }

  #projectAnnotations(): AnnotationSnapshot<K> {
    const { source, object, camera } = this.#options;
    source.copyLocalBounds(this.#bounds).applyMatrix4(object.matrixWorld);
    const radius = this.#bounds.radius;
    this.#bounds.center.applyMatrix4(camera.matrixWorldInverse);
    const centerDepth = -this.#bounds.center.z;
    this.#clip
      .set(this.#bounds.center.x, this.#bounds.center.y, this.#bounds.center.z, 1)
      .applyMatrix4(camera.projectionMatrix);
    const modelCenter =
      this.#clip.w > 0 &&
      Number.isFinite(this.#clip.x / this.#clip.w) &&
      Number.isFinite(this.#clip.y / this.#clip.w)
        ? Object.freeze({
            x: (this.#clip.x / this.#clip.w + 1) / 2,
            y: (1 - this.#clip.y / this.#clip.w) / 2,
          })
        : null;
    const parts: AnnotationPart<K>[] = [];
    for (const { partKey, scores } of this.#parts) {
      const regions: RegionAnnotation[] = [];
      for (let regionId = 0; regionId < scores.length; regionId++) {
        source.copyAnchor(partKey, regionId, this.#point);
        if (!this.#projectPoint()) {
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
            visibility: scores[regionId]!,
          }),
        );
      }
      if (regions.length > 0) {
        parts.push(Object.freeze({ partKey, regions: Object.freeze(regions) }));
      }
    }
    return Object.freeze({
      sourceId: this.sourceId,
      parts: Object.freeze(parts),
      coverage: parts.length > 0 ? this.#projectCoverage() : Object.freeze([]),
      modelCenter,
    });
  }
}

/** Creates an assembly-owned projector through the engine composition entry. */
export function createAnnotationProjector<K extends string>(
  options: AnnotationSensorOptions<K>,
): OwnedAnnotationProjector<K> {
  return new AnnotationSensor(options);
}
