import {
  Matrix4,
  Raycaster,
  type Object3D,
  type PerspectiveCamera,
  type Vector2,
} from 'three/webgpu';
import type { Ray3 } from '../../math/geometry.ts';

/** GaussianSplat rejects centers at or behind this camera-space depth. */
export const MIN_SPLAT_CENTER_DEPTH = 0.01;

/** Shared by ray hits and annotation anchors, independent of the clip-space convention. */
export function isSplatCenterDepthVisible(depth: number, near: number, far: number): boolean {
  return depth > MIN_SPLAT_CENTER_DEPTH && depth >= near && depth <= far;
}

/** One camera-bound query in source coordinates. Clipping applies to splat centers. */
export class CameraSplatPickQuery {
  readonly #camera: PerspectiveCamera;
  readonly #object: Object3D;
  readonly #raycaster = new Raycaster();
  readonly #inverseWorld = new Matrix4();
  readonly #modelView = new Matrix4();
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

  /** Sets the transforms shared by rays at the current camera and object pose. */
  prepare(): void {
    this.#object.updateWorldMatrix(true, false);
    this.#inverseWorld.copy(this.#object.matrixWorld).invert();
    this.#modelView.multiplyMatrices(this.#camera.matrixWorldInverse, this.#object.matrixWorld);
  }

  /** Builds a ray for the pose prepared by the owning assembly. */
  setRay(ndc: Vector2): void {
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
