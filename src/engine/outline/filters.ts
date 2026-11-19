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
import {
  Fn,
  clamp,
  fwidth,
  int,
  ivec2,
  max,
  mix,
  rtt,
  smoothstep,
  textureLoad,
  textureSize,
  vec2,
  vec4,
} from 'three/tsl';
import { pyramidLevelSize } from '../../math/geometry.ts';
import type { PyramidDoGParameters } from '../contracts.ts';

/** Borrowed MRT masks on the same physical pixel grid. RG is [hover, selection]. */
export interface OutlineSource {
  /** Full part silhouettes, including occluded pixels. */
  readonly fullMask: TextureNode;
  /** Part contribution after blending the other splats. */
  readonly visibleMask: TextureNode;
  readonly uv: Node<'vec2'>;
}

/** Two-channel coverage and visibility, with ownership of any intermediate targets. */
export interface OutlineGraph {
  /** Independent [hover, selection] contour coverage. */
  readonly coverage: Node<'vec2'>;
  /** Visibility carried from the mask pixels that form the contour. */
  readonly visibility: Node<'vec2'>;
  /** Takes physical drawing-buffer dimensions. */
  resize(width: number, height: number): void;
  /** Releases the graph's targets. The scene pass owns both input masks. */
  dispose(): void;
}

/** Builds a graph for the caller to size and release. */
export type OutlineBuilder = (source: OutlineSource) => OutlineGraph;

function supportVisibility(visible: Node<'vec2'>, full: Node<'vec2'>): Node<'vec2'> {
  // Guard each denominator independently, keeping faint positive support intact.
  const denominator = vec2(
    full.x.greaterThan(0).select(full.x, 1),
    full.y.greaterThan(0).select(full.y, 1),
  );
  return visible.div(denominator).clamp(0, 1);
}

// Three supports integer clamp, but @types/three declares only float overloads.
const clampInteger = clamp as unknown as (
  value: Node<'int'>,
  low: Node<'int'>,
  high: Node<'int'>,
) => Node<'int'>;

/** Builds a one-pixel exterior band directly from the scene masks. */
export function buildCross4(
  { fullMask, visibleMask, uv }: OutlineSource,
  threshold: Node<'float'>,
): OutlineGraph {
  const fields = Fn(() => {
    const size = ivec2(textureSize(fullMask) as unknown as Node<'uvec2'>).toVar();
    const limit = size.sub(ivec2(1)).toVar();
    const pixel = ivec2(uv.mul(vec2(size)).floor()).toVar();
    const zero = int(0);
    const x = clampInteger(pixel.x, zero, limit.x).toVar();
    const y = clampInteger(pixel.y, zero, limit.y).toVar();
    // Pass a shader variable to both loads so they share the coordinate calculation.
    const readPair = (position: Node<'ivec2'>) =>
      vec4(textureLoad(fullMask, position, 0).rg, textureLoad(visibleMask, position, 0).rg);
    const center = readPair(ivec2(x, y).toVar()).toVar();
    const expanded = center.toVar();
    // Use the raw shifted axis: derivative helper fragments can lie outside an odd-sized image.
    const neighbors = [
      ivec2(x, clampInteger(pixel.y.add(int(1)), zero, limit.y)).toVar(),
      ivec2(x, clampInteger(pixel.y.sub(int(1)), zero, limit.y)).toVar(),
      ivec2(clampInteger(pixel.x.sub(int(1)), zero, limit.x), y).toVar(),
      ivec2(clampInteger(pixel.x.add(int(1)), zero, limit.x), y).toVar(),
    ];
    for (const position of neighbors) {
      const candidate = readPair(position).toVar();
      // Keep the first winning texel per channel, including its matching visibility.
      const hoverWins = candidate.x.greaterThan(expanded.x);
      const selectionWins = candidate.y.greaterThan(expanded.y);
      expanded.assign(
        vec4(
          hoverWins.select(candidate.xz, expanded.xz),
          selectionWins.select(candidate.yw, expanded.yw),
        ).xzyw,
      );
    }
    const coverage = (field: Node<'vec2'>) => {
      const halfWidth = max(fwidth(field), 1e-6).mul(0.5);
      return smoothstep(threshold.sub(halfWidth), threshold.add(halfWidth), field);
    };
    return vec4(
      coverage(expanded.rg).sub(coverage(center.rg)).clamp(0, 1),
      supportVisibility(expanded.ba, expanded.rg),
    );
  })();
  return { coverage: fields.rg, visibility: fields.ba, resize() {}, dispose() {} };
}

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

/** Builds the DoG pyramid using shared uniforms and graph-owned render targets. */
export function buildPyramidDoG(
  { fullMask, visibleMask, uv }: OutlineSource,
  uniforms: Readonly<Record<keyof PyramidDoGParameters, Node<'float'>>>,
): OutlineGraph {
  const {
    maskSmoothing,
    thresholdLow,
    thresholdHigh,
    coreRadius,
    coreGain,
    nearWeight,
    farWeight,
  } = uniforms;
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
        const smoothed = mix(center, blurred.div(9), maskSmoothing).toVar();
        const full = smoothstep(thresholdLow, thresholdHigh, smoothed.rg).toVar();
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
      const step = texelSize(conditionedMask).mul(coreRadius).toVar();
      const ring = conditioned(uv.add(vec2(step.x, 0)))
        .add(conditioned(uv.sub(vec2(step.x, 0))))
        .add(conditioned(uv.add(vec2(0, step.y))))
        .add(conditioned(uv.sub(vec2(0, step.y))))
        .mul(0.25)
        .toVar();
      const nearSupport = nearFields.sample(uv).toVar();
      const farSupport = farFields.sample(uv).toVar();
      const core = max(ring.rg.sub(center.rg), 0).mul(coreGain).toVar();
      const near = max(nearSupport.rg.sub(center.rg), 0).mul(nearWeight).toVar();
      // Both fields use the same half-size grid. Subtract after interpolation,
      // then rectify; clamping either stored field's residual would change the halo.
      const far = max(farSupport.rg.sub(half.sample(uv).rg), 0)
        .mul(farWeight)
        .toVar();
      const total = core.add(near).add(far).toVar();
      // Each term needs its own support: Down1 can be empty while the far halo is still visible.
      const visible = core
        .mul(supportVisibility(ring.ba, ring.rg))
        .add(near.mul(supportVisibility(nearSupport.ba, nearSupport.rg)))
        .add(far.mul(supportVisibility(farSupport.ba, farSupport.rg)));
      return vec4(total.mul(vec2(1).sub(center.rg)).clamp(0, 1), supportVisibility(visible, total));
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
