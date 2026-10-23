import { Matrix3, Matrix4, Raycaster, Sphere, Vector3 } from 'three/webgpu';
import { uniform } from 'three/tsl';
import { GaussianSplat } from 'three/addons/objects/GaussianSplat.js';
import type { HighlightState, PartKey } from './contracts.ts';
import type { CompiledSplatAssembly } from './CompiledSplatAssembly.ts';

/** One scene object and the resources belonging to its assembly. */
export class SplatAssembly {
  readonly object: GaussianSplat;
  /** Reserved shader inputs. The MRT bridge will consume these exact nodes. */
  readonly highlightUniforms = Object.freeze({
    hovered: uniform(0, 'uint'),
    selected: uniform(0, 'uint'),
  });
  #compiled: CompiledSplatAssembly;
  #disposed = false;
  #localRaycaster = new Raycaster();
  #inverseWorld = new Matrix4();
  #worldLinear = new Matrix3();
  #worldDirection = new Vector3();

  /** Takes ownership of compiled data only if construction succeeds. */
  constructor(compiled: CompiledSplatAssembly) {
    this.#compiled = compiled;
    this.object = new GaussianSplat(compiled.mergedGeometry);
    const transform = compiled.rootTransform;
    this.object.rotation.set(...transform.rotation);
    this.object.position.set(...(transform.position ?? [0, 0, 0]));
    this.object.scale.setScalar(transform.scale ?? 1);
    this.object.updateMatrixWorld(true);
  }

  /** Updates two numeric uniforms without rewriting geometry, IDs, or materials. */
  setHighlightedParts(state: HighlightState): void {
    const hovered = this.#compiled.parts.numericIdFor(state.hovered);
    const selected = this.#compiled.parts.numericIdFor(state.selected);
    this.highlightUniforms.hovered.value = hovered;
    this.highlightUniforms.selected.value = selected;
  }

  /** Indexed nearest-ellipsoid query, including noninteractive splats as blockers. */
  pick(raycaster: Raycaster): PartKey | null {
    if (this.#disposed) {
      return null;
    }

    this.object.updateWorldMatrix(true, false);
    this.#inverseWorld.copy(this.object.matrixWorld).invert();
    this.#localRaycaster.ray.copy(raycaster.ray).applyMatrix4(this.#inverseWorld);
    // Ray.applyMatrix4 normalizes direction. Convert distance limits to the new ray's units.
    this.#worldLinear.setFromMatrix4(this.object.matrixWorld);
    const worldUnits = this.#worldDirection
      .copy(this.#localRaycaster.ray.direction)
      .applyMatrix3(this.#worldLinear)
      .length();
    this.#localRaycaster.near = raycaster.near / worldUnits;
    this.#localRaycaster.far = raycaster.far / worldUnits;
    const hit = this.#compiled.pickIndex.firstHit(this.#localRaycaster);
    // Do not filter out body hits: that would expose parts on the far side.
    return hit === null ? null : this.#compiled.partKeyAt(hit);
  }

  /** Returns bounds in world space without exposing the loader's mutable geometry. */
  getWorldBounds(target = new Sphere()): Sphere {
    const bounds = this.object.splatGeometry.boundingSphere!;
    return target.copy(bounds).applyMatrix4(this.object.matrixWorld);
  }

  /** Releases all publicly owned scene, geometry, material, and lookup resources. */
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.object.removeFromParent();
    this.object.geometry.dispose();
    this.object.material.dispose();
    this.#compiled.dispose();
  }
}
