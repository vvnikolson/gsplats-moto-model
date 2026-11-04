import type { ParameterDescriptors, PyramidDoGParameters } from '../public.ts';
import { validateParameter } from '../parameters.ts';
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  RGBAFormat,
  type Node,
  type RTTNode,
  type TextureNode,
} from 'three/webgpu';
import { Fn, max, mix, rtt, smoothstep, textureSize, uniform, vec2, vec4 } from 'three/tsl';
import type { ConfigurableOutlineFilter, OutlineGraph, OutlineSource } from '../contracts.ts';
import { createChangeSignal } from '../../../shared/changeSignal.ts';
import { supportVisibility } from './coverage.ts';
import { pyramidLevelSize } from '../../../math/index.ts';

const descriptors: ParameterDescriptors<PyramidDoGParameters> = Object.freeze({
  maskSmoothing: Object.freeze({ min: 0, max: 1, step: 0.05, default: 1 }),
  thresholdLow: Object.freeze({ min: 0, max: 1, step: 0.01, default: 0.35 }),
  thresholdHigh: Object.freeze({ min: 0, max: 1, step: 0.01, default: 0.6 }),
  coreRadius: Object.freeze({ min: 0.5, max: 1.5, step: 0.05, default: 1.2 }),
  coreGain: Object.freeze({ min: 0, max: 8, step: 0.1, default: 4 }),
  nearWeight: Object.freeze({ min: 0, max: 4, step: 0.05, default: 1 }),
  farWeight: Object.freeze({ min: 0, max: 4, step: 0.05, default: 0.5 }),
});

/** Samples packed [full hover/selection, visible hover/selection] fields. */
type FieldSampler = (position: Node<'vec2'>) => Node<'vec4'>;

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
  let sum: Node<'vec4'> = vec4(0);
  for (let y = -1; y <= 1; y++) {
    for (let x = -1; x <= 1; x++) {
      const weight = (x === 0 ? 2 : 1) * (y === 0 ? 2 : 1);
      sum = sum.add(source.sample(center.add(step.mul(vec2(x, y)))).mul(weight / 16));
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
  #smoothing = uniform(descriptors.maskSmoothing.default);
  #low = uniform(descriptors.thresholdLow.default);
  #high = uniform(descriptors.thresholdHigh.default);
  #radius = uniform(descriptors.coreRadius.default);
  #gain = uniform(descriptors.coreGain.default);
  #near = uniform(descriptors.nearWeight.default);
  #far = uniform(descriptors.farWeight.default);
  #changes = createChangeSignal(console.error);
  readonly onChange = this.#changes.subscribe;

  constructor(parameters?: PyramidDoGParameters) {
    if (parameters) {
      this.configure(parameters);
    }
  }

  get parameterDescriptors(): ParameterDescriptors<PyramidDoGParameters> {
    // A valid API snapshot can have a gap smaller than the slider step. Keep it reachable.
    return Object.freeze({
      ...descriptors,
      thresholdLow: Object.freeze({
        ...descriptors.thresholdLow,
        max: Math.max(this.#low.value, this.#high.value - descriptors.thresholdLow.step),
      }),
      thresholdHigh: Object.freeze({
        ...descriptors.thresholdHigh,
        min: Math.min(this.#high.value, this.#low.value + descriptors.thresholdHigh.step),
      }),
    });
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
    // Validate against base limits, not slider limits derived from the previous snapshot.
    for (const key of Object.keys(descriptors) as (keyof PyramidDoGParameters)[]) {
      validateParameter(parameters[key], descriptors[key]);
    }
    if (thresholdLow >= thresholdHigh) {
      throw new RangeError('Low threshold must be less than high threshold.');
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

  build({ fullMask, visibleMask, uv }: OutlineSource): OutlineGraph {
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
      format: RGBAFormat,
    };
    try {
      const conditionedMask = rtt(
        Fn(() => {
          const step = texelSize(fullMask).toVar();
          const read: FieldSampler = (position) =>
            vec4(fullMask.sample(position).rg, visibleMask.sample(position).rg);
          const center = read(uv).toVar();
          let blurred: Node<'vec4'> = center;
          // [1,1,2,1,1]/6 on each axis. Half-texel pairs cover the complete 5×5
          // neighborhood in nine reads. An isolated one-pixel line falls below 0.35.
          for (const x of [-1.5, 0, 1.5]) {
            for (const y of [-1.5, 0, 1.5]) {
              if (x !== 0 || y !== 0) {
                blurred = blurred.add(read(uv.add(step.mul(vec2(x, y)))));
              }
            }
          }
          // Smooth before thresholding: a thin high-opacity splat must earn spatial support.
          const smoothed = mix(center, blurred.div(9), this.#smoothing).toVar();
          const full = smoothstep(this.#low, this.#high, smoothed.rg).toVar();
          // Threshold only full opacity. Thresholding visible opacity would cut holes under glass.
          return vec4(full, full.mul(supportVisibility(smoothed.ba, smoothed.rg)));
        })(),
        1,
        1,
        options,
      );
      targets.push([conditionedMask, 0]);
      conditionedMask.name = 'OutlineDoGMask';
      // This stored field is the only input to the core and both pyramid levels.
      // Thresholding raw M0 again in the composite would bring the noisy fringe back.
      const conditioned: FieldSampler = (position) => conditionedMask.sample(position);
      const half = rtt(
        Fn(() => downsample13(conditioned, uv, texelSize(conditionedMask).toVar()))(),
        1,
        1,
        options,
      );
      targets.push([half, 1]);
      // textureSize builds the original node as a uniform: its name must be a WGSL identifier.
      half.name = 'OutlineDoGDown1';
      const quarter = rtt(
        Fn(() => downsample13((position) => half.sample(position), uv, texelSize(half).toVar()))(),
        1,
        1,
        options,
      );
      targets.push([quarter, 2]);
      quarter.name = 'OutlineDoGDown2';
      const nearFields = rtt(
        Fn(() => {
          const offset = texelSize(half).mul(0.5).toVar();
          // Near and Down1 share a grid. Four half-texel samples give the discrete 3×3 tent.
          // Moving this operation after upsampling would break that equivalence.
          return half
            .sample(uv.add(offset.mul(vec2(-1, -1))))
            .add(half.sample(uv.add(offset.mul(vec2(1, -1)))))
            .add(half.sample(uv.add(offset.mul(vec2(-1, 1)))))
            .add(half.sample(uv.add(offset)))
            .mul(0.25);
        })(),
        1,
        1,
        options,
      );
      targets.push([nearFields, 1]);
      nearFields.name = 'OutlineDoGNear';
      const farFields = rtt(Fn(() => reconstructedTent(quarter, uv))(), 1, 1, options);
      targets.push([farFields, 1]);
      farFields.name = 'OutlineDoGFar';
      const fields = Fn(() => {
        const center = conditioned(uv).toVar();
        const step = texelSize(conditionedMask).mul(this.#radius).toVar();
        const ring = conditioned(uv.add(vec2(step.x, 0)))
          .add(conditioned(uv.sub(vec2(step.x, 0))))
          .add(conditioned(uv.add(vec2(0, step.y))))
          .add(conditioned(uv.sub(vec2(0, step.y))))
          .mul(0.25)
          .toVar();
        const nearSupport = nearFields.sample(uv).toVar();
        const farSupport = farFields.sample(uv).toVar();
        const core = max(ring.rg.sub(center.rg), 0).mul(this.#gain).toVar();
        const near = max(nearSupport.rg.sub(center.rg), 0).mul(this.#near).toVar();
        // Both fields use the same half-size grid. Subtract after interpolation,
        // then rectify; clamping either stored field's residual would change the halo.
        const far = max(farSupport.rg.sub(half.sample(uv).rg), 0)
          .mul(this.#far)
          .toVar();
        const total = core.add(near).add(far).toVar();
        // Each term needs its own support: Down1 can be empty while the far halo is still visible.
        const visible = core
          .mul(supportVisibility(ring.ba, ring.rg))
          .add(near.mul(supportVisibility(nearSupport.ba, nearSupport.rg)))
          .add(far.mul(supportVisibility(farSupport.ba, farSupport.rg)));
        return vec4(
          total.mul(vec2(1).sub(center.rg)).clamp(0, 1),
          supportVisibility(visible, total),
        );
      })();
      return {
        coverage: fields.rg,
        visibility: fields.ba,
        resize(width, height) {
          for (const [node, level] of targets) {
            node.setSize(...pyramidLevelSize(width, height, level));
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
