import type { Cross4Parameters } from '../public.ts';
import { coverageThreshold, validateParameter } from '../parameters.ts';
import { Fn, int, uniform, vec4 } from 'three/tsl';
import type { ConfigurableOutlineFilter, OutlineGraph, OutlineSource } from '../contracts.ts';
import { createChangeSignal } from '../../../shared/changeSignal.ts';
import { exteriorCoverage, strongestSupport, supportVisibility } from './coverage.ts';
import { maskSampler } from './maskSampling.ts';

const descriptors = Object.freeze({ threshold: coverageThreshold });

/** One-pixel cross expansion, applied independently to hover and selection. */
export class Cross4Outline implements ConfigurableOutlineFilter<'cross4', Cross4Parameters> {
  readonly kind = 'cross4';
  #threshold = uniform(descriptors.threshold.default);
  #changes = createChangeSignal(console.error);
  readonly onChange = this.#changes.subscribe;

  constructor(parameters?: Cross4Parameters) {
    if (parameters) {
      this.configure(parameters);
    }
  }

  get parameterDescriptors() {
    return descriptors;
  }

  get parameters(): Cross4Parameters {
    return { threshold: this.#threshold.value };
  }

  configure({ threshold }: Cross4Parameters): void {
    validateParameter(threshold, descriptors.threshold);
    if (threshold === this.#threshold.value) {
      return;
    }
    this.#threshold.value = threshold;
    this.#changes.emit();
  }

  build(source: OutlineSource): OutlineGraph {
    const fields = Fn(() => {
      const grid = maskSampler(source);
      const full = grid.fromTexture(source.fullMask);
      const visible = grid.fromTexture(source.visibleMask);
      const center = full.center().rg.toVar();
      const expanded = vec4(center, visible.center().rg).toVar();
      // Fixed priority: center, up, down, left, right. Equal opacity never ranks by visibility.
      for (const [axis, offset] of [
        ['vertical', 1],
        ['vertical', -1],
        ['horizontal', -1],
        ['horizontal', 1],
      ] as const) {
        const candidate = vec4(full[axis](int(offset)).rg, visible[axis](int(offset)).rg);
        expanded.assign(strongestSupport(expanded, candidate));
      }
      return vec4(
        exteriorCoverage(center, expanded.rg, this.#threshold),
        supportVisibility(expanded.ba, expanded.rg),
      );
    })();
    return { coverage: fields.rg, visibility: fields.ba, resize() {}, dispose() {} };
  }
}
