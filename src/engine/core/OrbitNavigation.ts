import {
  EventDispatcher,
  MathUtils,
  Spherical,
  Vector3,
  type PerspectiveCamera,
} from 'three/webgpu';
import type { NavigationCommand } from '../contracts.ts';

/** Camera motion only. Input coordinates are fractions of the viewport height. */
export class OrbitNavigation extends EventDispatcher<{ start: {}; change: {}; end: {} }> {
  readonly target = new Vector3();
  enableDamping = true;
  minPolarAngle = 0;
  maxPolarAngle = Math.PI;
  minDistance = 0;
  maxDistance = Infinity;
  readonly #camera: PerspectiveCamera;
  readonly #orbit = new Spherical();
  readonly #offset = new Vector3();
  readonly #pan = new Vector3();
  readonly #axis = new Vector3();
  #theta = 0;
  #phi = 0;
  #scale = 1;

  constructor(camera: PerspectiveCamera) {
    super();
    this.#camera = camera;
  }

  /** Queues motion; camera transforms are committed only by update(). */
  input(command: NavigationCommand): void {
    switch (command.type) {
      case 'start':
        this.dispatchEvent({ type: 'start' });
        return;
      case 'end':
        this.dispatchEvent({ type: 'end' });
        return;
      case 'orbit':
        this.#theta -= command.x * 2 * Math.PI;
        this.#phi -= command.y * 2 * Math.PI;
        break;
      case 'pan': {
        const distance = this.#camera.position.distanceTo(this.target);
        const reach = 2 * distance * Math.tan(MathUtils.degToRad(this.#camera.fov / 2));
        this.#pan.addScaledVector(
          this.#axis.setFromMatrixColumn(this.#camera.matrix, 0),
          -command.x * reach,
        );
        this.#pan.addScaledVector(
          this.#axis.setFromMatrixColumn(this.#camera.matrix, 1),
          command.y * reach,
        );
        break;
      }
      case 'dolly':
        this.#scale *= command.scale;
        break;
    }
    this.dispatchEvent({ type: 'change' });
  }

  /** Applies pending motion and damping in the same frame as camera projection. */
  update(): boolean {
    const position = this.#camera.position;
    const beforeX = position.x,
      beforeY = position.y,
      beforeZ = position.z;
    const beforeTargetX = this.target.x,
      beforeTargetY = this.target.y,
      beforeTargetZ = this.target.z;
    this.#orbit.setFromVector3(this.#offset.subVectors(position, this.target));
    const amount = this.enableDamping ? 0.05 : 1;
    this.#orbit.theta += this.#theta * amount;
    this.#orbit.phi = MathUtils.clamp(
      this.#orbit.phi + this.#phi * amount,
      this.minPolarAngle,
      this.maxPolarAngle,
    );
    this.#orbit.makeSafe();
    this.#orbit.radius = MathUtils.clamp(
      this.#orbit.radius * this.#scale,
      this.minDistance,
      this.maxDistance,
    );
    this.target.addScaledVector(this.#pan, amount);
    position.copy(this.target).add(this.#offset.setFromSpherical(this.#orbit));
    this.#camera.lookAt(this.target);
    this.#theta *= 1 - amount;
    this.#phi *= 1 - amount;
    this.#pan.multiplyScalar(1 - amount);
    this.#scale = 1;
    const movement =
      (position.x - beforeX) ** 2 + (position.y - beforeY) ** 2 + (position.z - beforeZ) ** 2;
    const targetMovement =
      (this.target.x - beforeTargetX) ** 2 +
      (this.target.y - beforeTargetY) ** 2 +
      (this.target.z - beforeTargetZ) ** 2;
    const changed = movement > 1e-12 || targetMovement > 1e-12;
    if (changed) {
      this.dispatchEvent({ type: 'change' });
    }
    return changed;
  }

  /** Ends a gesture and drains inertia without changing the displayed pose. */
  cancel(): void {
    this.#theta = this.#phi = 0;
    this.#scale = 1;
    this.#pan.set(0, 0, 0);
  }

  dispose(): void {
    this.cancel();
  }
}
