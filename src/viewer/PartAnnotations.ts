import {
  Frustum,
  Matrix4,
  Raycaster,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
  type Object3D,
  type PerspectiveCamera,
} from 'three/webgpu';
import type { CompiledSplatAssembly } from './CompiledSplatAssembly.ts';
import type { PartAnnotation } from './contracts.ts';

/** Fixed assembly capabilities; observation never owns the camera or renderer. */
export interface PartAnnotationsOptions<K extends string> {
  readonly compiled: CompiledSplatAssembly<K>;
  readonly object: Object3D;
  readonly pick: (ray: Raycaster) => K | null;
}

/** One projected probe in the current camera, never a retained screen-space anchor. */
interface ProjectedProbe {
  readonly sourceIndex: number;
  readonly group: number;
  readonly x: number;
  readonly y: number;
}

/** Observes approximate part visibility and retains only the last source index per part. */
export class PartAnnotations<K extends string> {
  #options: PartAnnotationsOptions<K>;
  #lastProbe = new Map<K, number>();
  #viewProjection = new Matrix4();
  #frustum = new Frustum();
  #bounds = new Sphere();
  #point = new Vector3();
  #clip = new Vector4();
  #ndc = new Vector2();
  #forward = new Vector3();
  #ray = new Raycaster();

  constructor(options: PartAnnotationsOptions<K>) {
    this.#options = options;
  }

  /** Uses the committed camera pose. Missing entries have no confirmed probe in this view. */
  observe(camera: PerspectiveCamera): readonly PartAnnotation<K>[] {
    const { compiled, object, pick } = this.#options;
    object.updateWorldMatrix(true, false);
    this.#viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.#frustum.setFromProjectionMatrix(
      this.#viewProjection,
      camera.coordinateSystem,
      camera.reversedDepth,
    );
    camera.getWorldDirection(this.#forward);
    const annotations: PartAnnotation<K>[] = [];
    const nextProbes = new Map(this.#lastProbe);
    for (const [partKey, id] of compiled.parts) {
      if (id === 0) {
        continue;
      }
      const bounds = compiled.getPartLocalBounds(partKey, this.#bounds);
      if (!bounds || !this.#frustum.intersectsSphere(bounds.applyMatrix4(object.matrixWorld))) {
        continue;
      }
      const last = this.#lastProbe.get(partKey);
      let reference: ProjectedProbe | null = null;
      const candidates: ProjectedProbe[] = [];
      compiled.forEachPartAnnotationProbe(partKey, (sourceIndex, group) => {
        compiled.copySplatLocalPosition(sourceIndex, this.#point).applyMatrix4(object.matrixWorld);
        this.#clip
          .set(this.#point.x, this.#point.y, this.#point.z, 1)
          .applyMatrix4(this.#viewProjection);
        if (this.#clip.w <= 0) {
          return;
        }
        const x = this.#clip.x / this.#clip.w;
        const y = this.#clip.y / this.#clip.w;
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          return;
        }
        const probe = { sourceIndex, group, x, y };
        if (sourceIndex === last) {
          // Compare replacements in this camera, including a former anchor outside the frame.
          reference = probe;
        }
        if (this.#frustum.containsPoint(this.#point)) {
          candidates.push(probe);
        }
      });
      const previous = reference as ProjectedProbe | null;
      candidates.sort((a, b) => {
        if (a.sourceIndex === b.sourceIndex) {
          return 0;
        }
        if (a.sourceIndex === last) {
          return -1;
        }
        if (b.sourceIndex === last) {
          return 1;
        }
        if (previous) {
          const groupOrder =
            Number(b.group === previous.group) - Number(a.group === previous.group);
          const distance =
            (a.x - previous.x) ** 2 +
            (a.y - previous.y) ** 2 -
            (b.x - previous.x) ** 2 -
            (b.y - previous.y) ** 2;
          return groupOrder || distance || a.sourceIndex - b.sourceIndex;
        }
        // Stable sorting keeps the group's primary probe ahead of its backups.
        return a.group - b.group;
      });
      for (const probe of candidates) {
        this.#ndc.set(probe.x, probe.y);
        this.#ray.setFromCamera(this.#ndc, camera);
        // Ray distances are along the ray; camera clipping distances are along its forward axis.
        const forward = this.#ray.ray.direction.dot(this.#forward);
        this.#ray.near = camera.near / forward;
        this.#ray.far = camera.far / forward;
        if (pick(this.#ray) === partKey) {
          nextProbes.set(partKey, probe.sourceIndex);
          annotations.push(
            Object.freeze({
              partKey,
              u: Math.max(0, Math.min(1, (probe.x + 1) / 2)),
              v: Math.max(0, Math.min(1, (1 - probe.y) / 2)),
            }),
          );
          break;
        }
      }
    }
    // A failed spatial query must not retain half of a new frame's anchor choices.
    this.#lastProbe = nextProbes;
    return Object.freeze(annotations);
  }
}
