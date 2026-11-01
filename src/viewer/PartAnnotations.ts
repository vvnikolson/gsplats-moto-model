import {
  Matrix4,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
  type Object3D,
  type PerspectiveCamera,
} from 'three/webgpu';
import type { CompiledSplatAssembly } from './CompiledSplatAssembly.ts';
import { AnnotationEnvelope } from './AnnotationEnvelope.ts';
import {
  EMPTY_ANNOTATION_SNAPSHOT,
  type AnnotationObservation,
  type AnnotationSnapshot,
  type PartAnnotation,
} from './contracts.ts';

const SAMPLE_INTERVAL_MS = 50;
const SAMPLE_BUDGET_MS = 1;
const PARTS_PER_TICK = 2;

/** Fixed capabilities for one assembly; pointer and visibility queries share pick. */
export interface PartAnnotationsOptions<K extends string> {
  readonly compiled: CompiledSplatAssembly<K>;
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
  readonly region: number | null;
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
export class PartAnnotations<K extends string> {
  readonly #options: PartAnnotationsOptions<K>;
  readonly #envelope: AnnotationEnvelope<K>;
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

  constructor(options: PartAnnotationsOptions<K>) {
    this.#options = options;
    this.#envelope = new AnnotationEnvelope(options.compiled, options.object, options.camera);
    this.#parts = [];
    for (const [partKey] of options.compiled.parts) {
      if (options.compiled.getPartAnnotationRegionCount(partKey) > 0) {
        this.#parts.push({
          partKey,
          region: null,
          measuredRevision: -1,
          lastAttemptAt: -Infinity,
        });
      }
    }
  }

  /** A hidden viewport ends the epoch; restoration starts without an old cooldown. */
  reset(): void {
    this.#view = null;
    this.#revision = 0;
    this.#cursor = 0;
    this.#snapshot = EMPTY_ANNOTATION_SNAPSHOT;
    this.#parts = this.#parts.map(({ partKey }) => ({
      partKey,
      region: null,
      measuredRevision: -1,
      lastAttemptAt: -Infinity,
    }));
  }

  /** Uses the rendered pose. A sampling deadline never requests a GPU draw. */
  observe(timeMs: number): AnnotationObservation<K> {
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
        const region = this.#sampleRegion(previous);
        this.#parts[index] = {
          partKey: previous.partKey,
          region,
          measuredRevision: this.#revision,
          lastAttemptAt: timeMs,
        };
        changed ||= region !== previous.region;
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
    if (!(depth > 0.01 && depth >= camera.near && depth <= camera.far)) {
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

  #sampleRegion(previous: VisibilityMeasurement<K>): number | null {
    const { compiled, pick } = this.#options;
    const { partKey } = previous;
    const scores: number[] = [];
    let best: number | null = null;
    let bestDepth = Infinity;
    for (let region = 0; region < compiled.getPartAnnotationRegionCount(partKey); region++) {
      let total = 0;
      let open = 0;
      compiled.forEachPartAnnotationProbe(partKey, region, (sourceIndex) => {
        total++;
        compiled.copySplatLocalPosition(sourceIndex, this.#point);
        if (this.#projectPoint() && pick(this.#ndc) === partKey) {
          open++;
        }
      });
      compiled.copyPartAnnotationAnchor(partKey, region, this.#point);
      const score = this.#projectPoint() && total > 0 ? open / total : 0;
      scores.push(score);
      const depth = -this.#point.z;
      if (
        score >= 0.5 &&
        (best === null || score > scores[best]! || (score === scores[best] && depth < bestDepth))
      ) {
        best = region;
        bestDepth = depth;
      }
    }
    // A thin blocker at the anchor cannot veto an otherwise open region.
    // Keep its fixed point; sampling may select a region, never a replacement probe.
    const current = previous.region;
    if (
      current !== null &&
      scores[current]! >= 0.5 &&
      (best === null || scores[best]! < scores[current]! + 0.25)
    ) {
      return current;
    }
    return best;
  }

  #projectAnnotations(): AnnotationSnapshot<K> {
    const { compiled, object, camera } = this.#options;
    compiled.getLocalBounds(this.#bounds).applyMatrix4(object.matrixWorld);
    const radius = this.#bounds.radius;
    const centerDepth = -this.#bounds.center.applyMatrix4(camera.matrixWorldInverse).z;
    const annotations: PartAnnotation<K>[] = [];
    for (const { partKey, region } of this.#parts) {
      if (region === null) {
        continue;
      }
      compiled.copyPartAnnotationAnchor(partKey, region, this.#point);
      if (!this.#projectPoint()) {
        continue;
      }
      const depth =
        radius > 0
          ? Math.max(0, Math.min(1, (-this.#point.z - centerDepth + radius) / (2 * radius)))
          : 0.5;
      annotations.push(
        Object.freeze({
          partKey,
          u: (this.#ndc.x + 1) / 2,
          v: (1 - this.#ndc.y) / 2,
          depth,
        }),
      );
    }
    // No labels means no consumer for the envelope. Do not project it or churn UI identity.
    return annotations.length === 0
      ? EMPTY_ANNOTATION_SNAPSHOT
      : Object.freeze({
          annotations: Object.freeze(annotations),
          envelope: this.#envelope.project(),
        });
  }
}
