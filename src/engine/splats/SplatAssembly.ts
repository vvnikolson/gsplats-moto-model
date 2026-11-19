import { Sphere, Vector3, type Vector2, type Node } from 'three/webgpu';
import { ivec2, mrt, output, textureLoad, uint, uniform, vec2, vec4 } from 'three/tsl';
import { GaussianSplat } from 'three/addons/objects/GaussianSplat.js';
import type { HighlightState } from '../contracts.ts';
import type { PartFocusTarget } from '../core/CameraRig.ts';
import type { PerspectiveCamera } from 'three/webgpu';
import { createAnnotationProjector } from '../annotations/AnnotationSensor.ts';
import type { AnnotationProjector, OwnedAnnotationProjector } from '../annotations/contracts.ts';
import { CameraSplatPickQuery } from './CameraSplatPickQuery.ts';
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
  readonly #annotationProjector: OwnedAnnotationProjector<K>;
  #disposed = false;
  #pickQuery: CameraSplatPickQuery;

  /** Takes ownership of compiled data only if construction succeeds. */
  constructor(
    compiled: CompiledSplatAssembly<K>,
    camera: PerspectiveCamera,
    onError: (error: unknown) => void,
    now: () => number,
  ) {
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
    this.#pickQuery = new CameraSplatPickQuery(camera, this.object);
    const annotations = createAnnotationProjector({
      source: compiled.annotations,
      object: this.object,
      camera,
      pick: (ndc) => this.pick(ndc),
      now,
      onError,
    });
    this.#annotationProjector = annotations;
  }

  /** Projection is borrowed; only this assembly may dispose the sensor. */
  get annotations(): AnnotationProjector<K> {
    return this.#annotationProjector;
  }

  /** Uses resolved IDs, so unknown and noninteractive parts leave the outline inactive. */
  get hasHighlights(): boolean {
    const { hovered, selected } = this.highlightUniforms;
    return hovered.value !== 0 || selected.value !== 0;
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

  /** Canonical camera query for pointer hits and annotation visibility, including body blockers. */
  pick(ndc: Vector2): K | null {
    if (this.#disposed) {
      return null;
    }

    this.#pickQuery.setFromCamera(ndc);
    const hit = this.#compiled.pickIndex.firstHit(
      this.#pickQuery.ray,
      this.#pickQuery.containsCenter,
    );
    // Noninteractive hits still occlude parts on the far side.
    return hit === null ? null : this.#compiled.partKeyAt(hit);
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
    this.#annotationProjector.dispose();
    this.object.removeFromParent();
    this.object.geometry.dispose();
    this.object.material.dispose();
    this.#compiled.dispose();
  }
}
