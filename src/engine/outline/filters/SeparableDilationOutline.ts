import type { DilationParameters } from '../public.ts';
import { coverageThreshold, validateParameter } from '../parameters.ts';
import { HalfFloatType, NearestFilter, NoColorSpace, RGBAFormat } from 'three/webgpu';
import { Fn, Loop, rtt, uniform, vec4 } from 'three/tsl';
import type { ConfigurableOutlineFilter, OutlineGraph, OutlineSource } from '../contracts.ts';
import { createChangeSignal } from '../../../shared/changeSignal.ts';
import { exteriorCoverage, strongestSupport, supportVisibility } from './coverage.ts';
import { maskSampler } from './maskSampling.ts';
import { pyramidLevelSize } from '../../../math/index.ts';

const descriptors = Object.freeze({
  threshold: coverageThreshold,
  radius: Object.freeze({ min: 1, max: 8, step: 1, default: 3 }),
});

/** Separable max carries each full-opacity winner's visibility through the existing RTT. */
export class SeparableDilationOutline implements ConfigurableOutlineFilter<
  'dilation',
  DilationParameters
> {
  readonly kind = 'dilation';
  #threshold = uniform(descriptors.threshold.default);
  #radius = uniform(descriptors.radius.default, 'int');
  #changes = createChangeSignal(console.error);
  readonly onChange = this.#changes.subscribe;

  constructor(parameters?: DilationParameters) {
    if (parameters) {
      this.configure(parameters);
    }
  }

  get parameterDescriptors() {
    return descriptors;
  }

  get parameters(): DilationParameters {
    return { threshold: this.#threshold.value, radius: this.#radius.value };
  }

  configure({ threshold, radius }: DilationParameters): void {
    validateParameter(threshold, descriptors.threshold);
    validateParameter(radius, descriptors.radius);
    if (!Number.isInteger(radius)) {
      throw new RangeError('Outline radius must be an integer.');
    }
    if (threshold === this.#threshold.value && radius === this.#radius.value) {
      return;
    }
    this.#threshold.value = threshold;
    this.#radius.value = radius;
    this.#changes.emit();
  }

  build(source: OutlineSource): OutlineGraph {
    const horizontal = rtt(
      Fn(() => {
        const grid = maskSampler(source);
        const full = grid.fromTexture(source.fullMask);
        const visible = grid.fromTexture(source.visibleMask);
        const expanded = vec4(full.center().rg, visible.center().rg).toVar();
        // Equal full opacity keeps the closest column; negative offsets win equal distances.
        Loop({ start: 1, end: this.#radius, condition: '<=' }, ({ i }) => {
          expanded.assign(
            strongestSupport(
              expanded,
              vec4(full.horizontal(i.negate()).rg, visible.horizontal(i.negate()).rg),
            ),
          );
          expanded.assign(
            strongestSupport(expanded, vec4(full.horizontal(i).rg, visible.horizontal(i).rg)),
          );
        });
        // Keep the continuous mask; thresholding here would change the filter.
        return expanded;
      })(),
      // Explicit dimensions disable RTTNode auto-resize. The graph owns sizing.
      1,
      1,
      {
        format: RGBAFormat,
        type: HalfFloatType,
        colorSpace: NoColorSpace,
        minFilter: NearestFilter,
        magFilter: NearestFilter,
        generateMipmaps: false,
        depthBuffer: false,
        samples: 0,
      },
    );
    try {
      horizontal.name = 'Outline dilation horizontal';
      const fields = Fn(() => {
        const grid = maskSampler(source);
        // Both fields are level 0 and resize together, so one grid addresses both.
        const sample = grid.fromTexture(horizontal);
        const center = grid.fromTexture(source.fullMask).center().rg.toVar();
        const expanded = sample.center().toVar();
        // Prefer the closest row, then the closest column chosen by the horizontal pass.
        // This is an axis priority for equal opacity, not a 2D nearest-boundary search.
        Loop({ start: 1, end: this.#radius, condition: '<=' }, ({ i }) => {
          expanded.assign(strongestSupport(expanded, sample.vertical(i.negate())));
          expanded.assign(strongestSupport(expanded, sample.vertical(i)));
        });
        // Derivatives run outside the loop, unconditionally for every fragment.
        return vec4(
          exteriorCoverage(center, expanded.rg, this.#threshold),
          supportVisibility(expanded.ba, expanded.rg),
        );
      })();
      let owned: typeof horizontal | null = horizontal;
      return {
        coverage: fields.rg,
        visibility: fields.ba,
        resize(width, height) {
          owned?.setSize(...pyramidLevelSize(width, height, 0));
        },
        dispose() {
          owned?.dispose();
          owned = null;
        },
      };
    } catch (error: unknown) {
      horizontal.dispose();
      throw error;
    }
  }
}
