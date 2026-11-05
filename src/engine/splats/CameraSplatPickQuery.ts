import {
  Matrix4,
  Raycaster,
  type Object3D,
  type PerspectiveCamera,
  type Vector2,
} from 'three/webgpu';
import type { SplatPickQuery } from './SplatPickIndex.ts';
import type { Ray3 } from '../../math/index.ts';
import { isSplatCenterDepthVisible } from '../geometry/splatEligibility.ts';

/** One camera-bound query in source coordinates. Clipping applies to splat centers. */
export class CameraSplatPickQuery implements SplatPickQuery {
  readonly #camera: PerspectiveCamera;
  readonly #object: Object3D;
  #raycaster = new Raycaster();
  #inverseWorld = new Matrix4();
  #modelView = new Matrix4();
  readonly #numericRay = {
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: -1 },
  };

  constructor(camera: PerspectiveCamera, object: Object3D) {
    this.#camera = camera;
    this.#object = object;
  }

  get ray(): Ray3 {
    return this.#numericRay;
  }

  /** Uses the committed camera matrices and current assembly/ancestor transforms. */
  setFromCamera(ndc: Vector2): void {
    this.#object.updateWorldMatrix(true, false);
    this.#inverseWorld.copy(this.#object.matrixWorld).invert();
    this.#modelView.multiplyMatrices(this.#camera.matrixWorldInverse, this.#object.matrixWorld);
    this.#raycaster.setFromCamera(ndc, this.#camera);
    const ray = this.#raycaster.ray.applyMatrix4(this.#inverseWorld);
    // BVH borrows numbers, never a Three.Ray disguised as a structural type.
    this.#numericRay.origin.x = ray.origin.x;
    this.#numericRay.origin.y = ray.origin.y;
    this.#numericRay.origin.z = ray.origin.z;
    this.#numericRay.direction.x = ray.direction.x;
    this.#numericRay.direction.y = ray.direction.y;
    this.#numericRay.direction.z = ray.direction.z;
  }

  readonly containsCenter = (x: number, y: number, z: number): boolean => {
    const m = this.#modelView.elements;
    const depth = -(m[2]! * x + m[6]! * y + m[10]! * z + m[14]!);
    // GaussianSplat draws a screen-facing footprint at its center's depth and
    // rejects centers at depth <= 0.01, regardless of the ellipsoid's surface.
    return isSplatCenterDepthVisible(depth, this.#camera.near, this.#camera.far);
  };
}
