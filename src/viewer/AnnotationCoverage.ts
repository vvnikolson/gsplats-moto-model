import {
  Box3,
  Matrix4,
  Vector3,
  Vector4,
  type Object3D,
  type PerspectiveCamera,
} from 'three/webgpu';
import { clipPolygon, convexHull, type Point2 } from '../shared/polygon.ts';
import type { CompiledSplatAssembly } from './CompiledSplatAssembly.ts';

/** Projects immutable coverage blocks for one assembly and its camera. No picking or GPU work. */
export class AnnotationCoverage<K extends string> {
  readonly #compiled: CompiledSplatAssembly<K>;
  readonly #object: Object3D;
  readonly #camera: PerspectiveCamera;
  #box = new Box3();
  #modelView = new Matrix4();
  #corners = Array.from({ length: 8 }, () => new Vector3());
  #point = new Vector3();
  #clip = new Vector4();

  constructor(compiled: CompiledSplatAssembly<K>, object: Object3D, camera: PerspectiveCamera) {
    this.#compiled = compiled;
    this.#object = object;
    this.#camera = camera;
  }

  /** Uses committed world matrices and returns separate canvas-normalized coverage polygons. */
  project(): readonly (readonly Point2[])[] {
    const camera = this.#camera;
    const near = Math.max(0.01, camera.near);
    const polygons: (readonly Point2[])[] = [];
    this.#modelView.multiplyMatrices(camera.matrixWorldInverse, this.#object.matrixWorld);
    for (let index = 0; index < this.#compiled.annotationCoverageCount; index++) {
      this.#compiled.copyAnnotationCoverageBox(index, this.#box);
      const projected: Point2[] = [];
      for (let corner = 0; corner < 8; corner++) {
        const point = this.#corners[corner]!;
        point
          .set(
            corner & 1 ? this.#box.max.x : this.#box.min.x,
            corner & 2 ? this.#box.max.y : this.#box.min.y,
            corner & 4 ? this.#box.max.z : this.#box.min.z,
          )
          .applyMatrix4(this.#modelView);
        if (-point.z >= near && -point.z <= camera.far) {
          this.#project(point, projected);
        }
      }
      // Clipping corners alone loses boxes crossing near/far. Include edge-plane intersections.
      for (let corner = 0; corner < 8; corner++) {
        for (const bit of [1, 2, 4]) {
          if (corner & bit) {
            continue;
          }
          const a = this.#corners[corner]!;
          const b = this.#corners[corner | bit]!;
          for (const plane of [near, camera.far]) {
            if ((-a.z < plane && -b.z > plane) || (-a.z > plane && -b.z < plane)) {
              this.#point.copy(a).lerp(b, (-plane - a.z) / (b.z - a.z));
              this.#project(this.#point, projected);
            }
          }
        }
      }
      const polygon = clipPolygon(convexHull(projected), { left: 0, top: 0, right: 1, bottom: 1 });
      if (polygon.length >= 3) {
        polygons.push(Object.freeze(polygon.map((point) => Object.freeze(point))));
      }
    }
    return Object.freeze(polygons);
  }

  #project(point: Vector3, target: Point2[]): void {
    this.#clip.set(point.x, point.y, point.z, 1).applyMatrix4(this.#camera.projectionMatrix);
    if (this.#clip.w > 0) {
      const x = (this.#clip.x / this.#clip.w + 1) / 2;
      const y = (1 - this.#clip.y / this.#clip.w) / 2;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        target.push({ x, y });
      }
    }
  }
}
