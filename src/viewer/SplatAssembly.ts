import { Matrix3, Matrix4, Raycaster, Sphere, Vector3, type Node } from 'three/webgpu';
import { ivec2, mrt, output, textureLoad, uint, uniform, vec2, vec4 } from 'three/tsl';
import { GaussianSplat } from 'three/addons/objects/GaussianSplat.js';
import type { HighlightState, PartAnnotation, PartFocusTarget } from './contracts.ts';
import type { PerspectiveCamera } from 'three/webgpu';
import { PartAnnotations } from './PartAnnotations.ts';
import type { CompiledSplatAssembly } from './CompiledSplatAssembly.ts';

/** One scene object and the resources belonging to its assembly. */
export class SplatAssembly<K extends string> {
  readonly object: GaussianSplat;
  /** Both channels update together without rebuilding the shader. */
  readonly highlightUniforms = Object.freeze({
    hovered: uniform(0, 'uint'),
    selected: uniform(0, 'uint'),
  });
  #compiled: CompiledSplatAssembly<K>;
  #annotations: PartAnnotations<K>;
  #disposed = false;
  #localRaycaster = new Raycaster();
  #inverseWorld = new Matrix4();
  #worldLinear = new Matrix3();
  #worldDirection = new Vector3();

  /** Takes ownership of compiled data only if construction succeeds. */
  constructor(compiled: CompiledSplatAssembly<K>) {
    this.#compiled = compiled;
    this.object = new GaussianSplat(compiled.mergedGeometry);
    const partId = this.partIdNode(this.object.sourceIndexNode);
    const interactive = partId.notEqual(0);
    // Classify in the vertex stage. Every pixel of a splat keeps the same flags.
    const flags = vec2(
      interactive.and(partId.equal(this.highlightUniforms.hovered)).toFloat(),
      interactive.and(partId.equal(this.highlightUniforms.selected)).toFloat(),
    )
      .toVarying()
      .setInterpolation('flat');
    // Use the color fragment's actual footprint and alpha. Body splats attenuate
    // visibleMask, but write zero to fullMask so its silhouette survives occlusion.
    this.object.material.mrtNode = mrt({
      output,
      visibleMask: vec4(flags, 0, output.a),
      fullMask: vec4(flags.mul(output.a), 0, 0),
    });
    const transform = compiled.rootTransform;
    this.object.rotation.set(...transform.rotation);
    this.object.position.set(...(transform.position ?? [0, 0, 0]));
    this.object.scale.setScalar(transform.scale ?? 1);
    this.object.updateMatrixWorld(true);
    this.#annotations = new PartAnnotations({
      compiled,
      object: this.object,
      pick: (ray) => this.pick(ray),
    });
  }

  /** Updates two numeric uniforms without rewriting geometry, IDs, or materials. */
  setHighlightedParts(state: HighlightState<K>): void {
    const hovered = this.#compiled.parts.numericIdFor(state.hovered);
    const selected = this.#compiled.parts.numericIdFor(state.selected);
    this.highlightUniforms.hovered.value = hovered;
    this.highlightUniforms.selected.value = selected;
  }

  /** Builds a uint ID lookup from an original source index, never a sorted instance index. */
  partIdNode(sourceIndex: Node<'uint'>): Node<'uint'> {
    const lookup = this.#compiled.partIdLookup;
    const width = uint(lookup.image.width);
    const uv = ivec2(sourceIndex.mod(width).toInt(), sourceIndex.div(width).toInt());
    // R8 returns normalized floats. An unfiltered load plus rounding recovers the exact byte.
    return textureLoad(lookup, uv).r.mul(255).round().toUint();
  }

  /** Indexed nearest-ellipsoid query, including noninteractive splats as blockers. */
  pick(raycaster: Raycaster): K | null {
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
    // Noninteractive hits still occlude parts on the far side.
    return hit === null ? null : this.#compiled.partKeyAt(hit);
  }

  /** Returns approximate visible anchors through the same hit contract as pointer picking. */
  observeAnnotations(camera: PerspectiveCamera): readonly PartAnnotation<K>[] {
    return this.#disposed ? Object.freeze([]) : this.#annotations.observe(camera);
  }

  /** Copies the complete splat bounds into target in current world coordinates. */
  getWorldBounds(target = new Sphere()): Sphere {
    this.object.updateWorldMatrix(true, false);
    this.#compiled.getLocalBounds(target);
    return target.applyMatrix4(this.object.matrixWorld);
  }

  /** Copies a part's world bounds; unknown and noninteractive keys leave target unchanged and return null. */
  getPartWorldBounds(key: K, target = new Sphere()): Sphere | null {
    if (this.#compiled.getPartLocalBounds(key, target) === null) {
      return null;
    }
    this.object.updateWorldMatrix(true, false);
    return target.applyMatrix4(this.object.matrixWorld);
  }

  /** Resolves view data through the same transform as rendering and part bounds. */
  getPartFocusTarget(key: K): PartFocusTarget | null {
    const bounds = this.getPartWorldBounds(key);
    if (!bounds || this.#disposed) {
      return null;
    }
    const preset = this.#compiled.parts.viewPresetFor(key);
    return {
      bounds,
      direction: preset
        ? new Vector3(...preset.direction).transformDirection(this.object.matrixWorld)
        : null,
      distanceFactor: preset?.distanceFactor ?? 1,
    };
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
