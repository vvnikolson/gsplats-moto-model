import { Box3, Matrix4, type Object3D, type PerspectiveCamera } from 'three/webgpu';
import type { Point2 } from '../math/polygon.ts';
import { BoxCoverageProjector } from '../math/box-projection.ts';
import type { CompiledSplatAssembly } from './CompiledSplatAssembly.ts';

/** Projects immutable coverage blocks for one assembly and its camera. No picking or GPU work. */
export class AnnotationCoverage<K extends string> {
  readonly #compiled: CompiledSplatAssembly<K>;
  readonly #object: Object3D;
  readonly #camera: PerspectiveCamera;
  readonly #projector = new BoxCoverageProjector();
  #box = new Box3();
  #modelView = new Matrix4();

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
      const polygon = this.#projector.project(
        this.#box,
        this.#modelView.elements,
        camera.projectionMatrix.elements,
        near,
        camera.far,
      );
      if (polygon.length >= 3) {
        polygons.push(Object.freeze(polygon.map((point) => Object.freeze(point))));
      }
    }
    return Object.freeze(polygons);
  }
}
