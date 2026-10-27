import { HalfFloatType, NearestFilter, NoColorSpace, RGFormat } from 'three/webgpu';
import { Fn, Loop, max, rtt, uniform, vec2, vec4 } from 'three/tsl';
import type { ConfigurableOutlineFilter, OutlineGraph, OutlineSource } from './contracts.ts';
import { createChangeSignal } from './changeSignal.ts';
import { exteriorCoverage, validateThreshold } from './coverage.ts';
import { maskSampler } from './maskSampling.ts';
import { outlineLevelSize } from './levelSize.ts';

/** Square dilation of a continuous mask; radius is 1–8 physical pixels. */
export interface DilationParameters {
  readonly threshold: number;
  readonly radius: number;
}

/** Independent channel dilation: horizontal max in RG16F, vertical max in the composite. */
export class SeparableDilationOutline implements ConfigurableOutlineFilter<
  'dilation',
  DilationParameters
> {
  readonly kind = 'dilation';
  #threshold = uniform(0.55);
  #radius = uniform(3, 'int');
  #changes = createChangeSignal();
  readonly onChange = this.#changes.subscribe;

  constructor(parameters: DilationParameters = { threshold: 0.55, radius: 3 }) {
    this.configure(parameters);
  }

  get parameters(): DilationParameters {
    return { threshold: this.#threshold.value, radius: this.#radius.value };
  }

  configure({ threshold, radius }: DilationParameters): void {
    validateThreshold(threshold);
    if (!Number.isInteger(radius) || radius < 1 || radius > 8) {
      throw new RangeError('Outline radius must be an integer from 1 to 8.');
    }
    if (threshold === this.#threshold.value && radius === this.#radius.value) {
      return;
    }
    this.#threshold.value = threshold;
    this.#radius.value = radius;
    this.#changes.emit();
  }

  build({ mask, uv }: OutlineSource): OutlineGraph {
    const horizontal = rtt(
      Fn(() => {
        const sample = maskSampler(mask, uv);
        const expanded = vec2(0).toVar();
        Loop({ start: this.#radius.negate(), end: this.#radius, condition: '<=' }, ({ i }) => {
          expanded.assign(max(expanded, sample.horizontal(i)));
        });
        // Keep the continuous mask; thresholding here would change the filter.
        return vec4(expanded, 0, 1);
      })(),
      // Explicit dimensions disable RTTNode auto-resize. The graph owns sizing.
      1,
      1,
      {
        format: RGFormat,
        type: HalfFloatType,
        colorSpace: NoColorSpace,
        minFilter: NearestFilter,
        magFilter: NearestFilter,
        generateMipmaps: false,
        depthBuffer: false,
        samples: 0,
      },
    );
    horizontal.name = 'Outline dilation horizontal';
    try {
      const coverage = Fn(() => {
        const source = maskSampler(mask, uv);
        // Both fields are level 0 and resize together, so one grid addresses both.
        const sample = source.fromTexture(horizontal);
        const center = source.center().toVar();
        const expanded = vec2(0).toVar();
        Loop({ start: this.#radius.negate(), end: this.#radius, condition: '<=' }, ({ i }) => {
          expanded.assign(max(expanded, sample.vertical(i)));
        });
        // Derivatives run outside the loop, unconditionally for every fragment.
        return exteriorCoverage(center, expanded, this.#threshold);
      })();
      let owned: typeof horizontal | null = horizontal;
      return {
        coverage,
        resize(width, height) {
          owned?.setSize(...outlineLevelSize(width, height, 0));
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
