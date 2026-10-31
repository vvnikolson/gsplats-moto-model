import {
  Matrix4,
  Raycaster,
  type Ray,
  type Object3D,
  type PerspectiveCamera,
  type Vector2,
  type Vector3,
} from 'three/webgpu';
import type { SplatPickQuery } from './SplatPickIndex.ts';

/** One camera-bound query in source coordinates. Clipping applies to splat centers. */
export class CameraSplatPickQuery implements SplatPickQuery {
  readonly #camera: PerspectiveCamera;
  readonly #object: Object3D;
  #raycaster = new Raycaster();
  #inverseWorld = new Matrix4();
  #modelView = new Matrix4();

  constructor(camera: PerspectiveCamera, object: Object3D) {
    this.#camera = camera;
    this.#object = object;
  }

  get ray(): Ray {
    return this.#raycaster.ray;
  }

  /** Uses the committed camera matrices and current assembly/ancestor transforms. */
  setFromCamera(ndc: Vector2): void {
    this.#object.updateWorldMatrix(true, false);
    this.#inverseWorld.copy(this.#object.matrixWorld).invert();
    this.#modelView.multiplyMatrices(this.#camera.matrixWorldInverse, this.#object.matrixWorld);
    this.#raycaster.setFromCamera(ndc, this.#camera);
    this.ray.applyMatrix4(this.#inverseWorld);
  }

  containsCenter(point: Vector3): boolean {
    const m = this.#modelView.elements;
    const depth = -(m[2]! * point.x + m[6]! * point.y + m[10]! * point.z + m[14]!);
    // GaussianSplat draws a screen-facing footprint at its center's depth and
    // rejects centers at depth <= 0.01, regardless of the ellipsoid's surface.
    return depth > 0.01 && depth >= this.#camera.near && depth <= this.#camera.far;
  }
}
