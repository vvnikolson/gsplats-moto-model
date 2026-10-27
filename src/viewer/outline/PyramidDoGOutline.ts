import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  RGBAFormat,
  RGFormat,
  type Node,
  type RTTNode,
  type TextureNode,
} from 'three/webgpu';
import { Fn, max, mix, rtt, smoothstep, textureSize, uniform, vec2, vec4 } from 'three/tsl';
import type { ConfigurableOutlineFilter, OutlineGraph, OutlineSource } from './contracts.ts';
import { createChangeSignal } from './changeSignal.ts';
import { validateThreshold } from './coverage.ts';
import { outlineLevelSize } from './levelSize.ts';

/** Uniform-only settings shared by the independent hover and selection channels. */
export interface PyramidDoGParameters {
  /** Blend from the raw mask to a five-texel spatial smoothing kernel, from 0 to 1. */
  readonly maskSmoothing: number;
  /** Mask contributions below this value are suppressed. Must be less than thresholdHigh. */
  readonly thresholdLow: number;
  /** Contributions at or above this value have full interior coverage. */
  readonly thresholdHigh: number;
  /** Ring distance in physical drawing-buffer pixels, from 0.5 to 1.5. */
  readonly coreRadius: number;
  /** Core response multiplier, from 0 to 8. */
  readonly coreGain: number;
  /** Near response multiplier, from 0 to 4. */
  readonly nearWeight: number;
  /** Far response multiplier, from 0 to 4. */
  readonly farWeight: number;
}

/** Samples one continuous two-channel field without owning its texture. */
type FieldSampler = (position: Node<'vec2'>) => Node<'vec2'>;

function texelSize(source: TextureNode): Node<'vec2'> {
  // @types/three omits TextureSizeNode's uvec2 result.
  return vec2(1).div(vec2(textureSize(source) as unknown as Node<'uvec2'>));
}

/** Static 13-sample kernel; offsets are measured in source texels. Weights sum to one. */
function downsample13(sample: FieldSampler, position: Node<'vec2'>, step: Node<'vec2'>) {
  let sum = sample(position).mul(0.125);
  for (const [x, y, weight] of [
    [-2, 0, 0.0625],
    [2, 0, 0.0625],
    [0, -2, 0.0625],
    [0, 2, 0.0625],
    [-2, -2, 0.03125],
    [2, -2, 0.03125],
    [-2, 2, 0.03125],
    [2, 2, 0.03125],
    [-1, -1, 0.125],
    [1, -1, 0.125],
    [-1, 1, 0.125],
    [1, 1, 0.125],
  ] as const) {
    sum = sum.add(sample(position.add(step.mul(vec2(x, y)))).mul(weight));
  }
  return sum;
}

/** Reconstructs the discrete tent field, including its clamped border, at any UV phase. */
function reconstructedTent(source: TextureNode, position: Node<'vec2'>) {
  const step = texelSize(source).toVar();
  const border = step.mul(0.5);
  // Clamp the center before filtering: this matches interpolation of a prefiltered grid.
  const center = position.clamp(border, vec2(1).sub(border)).toVar();
  let sum: Node<'vec2'> = vec2(0);
  for (let y = -1; y <= 1; y++) {
    for (let x = -1; x <= 1; x++) {
      const weight = (x === 0 ? 2 : 1) * (y === 0 ? 2 : 1);
      sum = sum.add(source.sample(center.add(step.mul(vec2(x, y)))).rg.mul(weight / 16));
    }
  }
  return sum;
}

/** Two-level outline pyramid. All GPU resources belong to the graph returned by build(). */
export class PyramidDoGOutline implements ConfigurableOutlineFilter<
  'pyramid-dog',
  PyramidDoGParameters
> {
  readonly kind = 'pyramid-dog';
  #smoothing = uniform(1);
  #low = uniform(0.35);
  #high = uniform(0.6);
  #radius = uniform(1.2);
  #gain = uniform(4);
  #near = uniform(1);
  #far = uniform(0.5);
  #changes = createChangeSignal();
  readonly onChange = this.#changes.subscribe;

  constructor(parameters?: PyramidDoGParameters) {
    if (parameters) {
      this.configure(parameters);
    }
  }

  get parameters(): PyramidDoGParameters {
    return {
      maskSmoothing: this.#smoothing.value,
      thresholdLow: this.#low.value,
      thresholdHigh: this.#high.value,
      coreRadius: this.#radius.value,
      coreGain: this.#gain.value,
      nearWeight: this.#near.value,
      farWeight: this.#far.value,
    };
  }

  configure(parameters: PyramidDoGParameters): void {
    const {
      maskSmoothing,
      thresholdLow,
      thresholdHigh,
      coreRadius,
      coreGain,
      nearWeight,
      farWeight,
    } = parameters;
    validateThreshold(thresholdLow);
    validateThreshold(thresholdHigh);
    if (thresholdLow >= thresholdHigh) {
      throw new RangeError('Low threshold must be less than high threshold.');
    }
    for (const [value, min, limit, label] of [
      [maskSmoothing, 0, 1, 'Mask smoothing'],
      [coreRadius, 0.5, 1.5, 'Core radius'],
      [coreGain, 0, 8, 'Core gain'],
      [nearWeight, 0, 4, 'Near weight'],
      [farWeight, 0, 4, 'Far weight'],
    ] as const) {
      if (!Number.isFinite(value) || value < min || value > limit) {
        throw new RangeError(`${label} must be between ${min} and ${limit}.`);
      }
    }
    if (
      maskSmoothing === this.#smoothing.value &&
      thresholdLow === this.#low.value &&
      thresholdHigh === this.#high.value &&
      coreRadius === this.#radius.value &&
      coreGain === this.#gain.value &&
      nearWeight === this.#near.value &&
      farWeight === this.#far.value
    ) {
      return;
    }
    this.#smoothing.value = maskSmoothing;
    this.#low.value = thresholdLow;
    this.#high.value = thresholdHigh;
    this.#radius.value = coreRadius;
    this.#gain.value = coreGain;
    this.#near.value = nearWeight;
    this.#far.value = farWeight;
    this.#changes.emit();
  }

  build({ mask, uv }: OutlineSource): OutlineGraph {
    const targets: Array<readonly [RTTNode, number]> = [];
    const release = () => {
      for (const [node] of targets) {
        node.dispose();
      }
      targets.length = 0;
    };
    const options = {
      type: HalfFloatType,
      colorSpace: NoColorSpace,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      generateMipmaps: false,
      depthBuffer: false,
      samples: 0,
    };
    try {
      const conditionedMask = rtt(
        Fn(() => {
          const step = texelSize(mask).toVar();
          const center = mask.sample(uv).rg.toVar();
          let blurred: Node<'vec2'> = center;
          // [1,1,2,1,1]/6 on each axis. Half-texel pairs cover the complete 5×5
          // neighborhood in nine reads. An isolated one-pixel line falls below 0.35.
          for (const x of [-1.5, 0, 1.5]) {
            for (const y of [-1.5, 0, 1.5]) {
              if (x !== 0 || y !== 0) {
                blurred = blurred.add(mask.sample(uv.add(step.mul(vec2(x, y)))).rg);
              }
            }
          }
          // Smooth before thresholding: a thin high-opacity splat must earn spatial support.
          return vec4(
            smoothstep(this.#low, this.#high, mix(center, blurred.div(9), this.#smoothing)),
            0,
            1,
          );
        })(),
        1,
        1,
        { ...options, format: RGFormat },
      );
      targets.push([conditionedMask, 0]);
      conditionedMask.name = 'OutlineDoGMask';
      // This stored field is the only input to the core and both pyramid levels.
      // Thresholding raw M0 again in the composite would bring the noisy fringe back.
      const conditioned: FieldSampler = (position) => conditionedMask.sample(position).rg;
      const half = rtt(
        Fn(() => vec4(downsample13(conditioned, uv, texelSize(conditionedMask).toVar()), 0, 1))(),
        1,
        1,
        { ...options, format: RGFormat },
      );
      targets.push([half, 1]);
      // textureSize builds the original node as a uniform: its name must be a WGSL identifier.
      half.name = 'OutlineDoGDown1';
      const quarter = rtt(
        Fn(() =>
          vec4(
            downsample13((position) => half.sample(position).rg, uv, texelSize(half).toVar()),
            0,
            1,
          ),
        )(),
        1,
        1,
        { ...options, format: RGFormat },
      );
      targets.push([quarter, 2]);
      quarter.name = 'OutlineDoGDown2';
      const auxiliary = rtt(
        Fn(() => {
          const offset = texelSize(half).mul(0.5).toVar();
          // Aux and M1 share a grid. Four half-texel samples give the exact discrete 3×3 tent.
          // Moving this operation after upsampling would break that equivalence.
          const near = half
            .sample(uv.add(offset.mul(vec2(-1, -1))))
            .rg.add(half.sample(uv.add(offset.mul(vec2(1, -1)))).rg)
            .add(half.sample(uv.add(offset.mul(vec2(-1, 1)))).rg)
            .add(half.sample(uv.add(offset)).rg)
            .mul(0.25);
          const residual = reconstructedTent(quarter, uv).sub(half.sample(uv).rg);
          // RG: near fields; BA: signed far residuals. No alpha blending in this RTT.
          return vec4(near, residual);
        })(),
        1,
        1,
        { ...options, format: RGBAFormat },
      );
      targets.push([auxiliary, 1]);
      auxiliary.name = 'OutlineDoGPrepare';
      const coverage = Fn(() => {
        const center = conditioned(uv).toVar();
        const step = texelSize(conditionedMask).mul(this.#radius).toVar();
        const ring = conditioned(uv.add(vec2(step.x, 0)))
          .add(conditioned(uv.sub(vec2(step.x, 0))))
          .add(conditioned(uv.add(vec2(0, step.y))))
          .add(conditioned(uv.sub(vec2(0, step.y))))
          .mul(0.25);
        // One fetch reconstructs both fields. Rectify the far residual only after interpolation.
        const fields = auxiliary.sample(uv).toVar();
        const core = max(ring.sub(center), 0).mul(this.#gain);
        const near = max(fields.rg.sub(center), 0).mul(this.#near);
        const far = max(fields.ba, 0).mul(this.#far);
        return core.add(near).add(far).mul(vec2(1).sub(center)).clamp(0, 1);
      })();
      return {
        coverage,
        resize(width, height) {
          for (const [node, level] of targets) {
            node.setSize(...outlineLevelSize(width, height, level));
          }
        },
        dispose: release,
      };
    } catch (error: unknown) {
      release();
      throw error;
    }
  }
}
