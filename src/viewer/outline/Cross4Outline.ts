import { Fn, int, max, uniform } from 'three/tsl';
import type { ConfigurableOutlineFilter, OutlineGraph, OutlineSource } from './contracts.ts';
import { createChangeSignal } from './changeSignal.ts';
import { exteriorCoverage, validateThreshold } from './coverage.ts';
import { maskSampler } from './maskSampling.ts';

/** Threshold applied to the continuous mask before forming the exterior band. */
export interface Cross4Parameters {
  readonly threshold: number;
}

/** One-pixel cross expansion, applied independently to hover and selection. */
export class Cross4Outline implements ConfigurableOutlineFilter<'cross4', Cross4Parameters> {
  readonly kind = 'cross4';
  #threshold = uniform(0.55);
  #changes = createChangeSignal();
  readonly onChange = this.#changes.subscribe;

  constructor(parameters: Cross4Parameters = { threshold: 0.55 }) {
    this.configure(parameters);
  }

  get parameters(): Cross4Parameters {
    return { threshold: this.#threshold.value };
  }

  configure({ threshold }: Cross4Parameters): void {
    validateThreshold(threshold);
    if (threshold === this.#threshold.value) {
      return;
    }
    this.#threshold.value = threshold;
    this.#changes.emit();
  }

  build({ mask, uv }: OutlineSource): OutlineGraph {
    const coverage = Fn(() => {
      const sample = maskSampler(mask, uv);
      const center = sample.center().toVar();
      const up = sample.vertical(int(1));
      const down = sample.vertical(int(-1));
      const left = sample.horizontal(int(-1));
      const right = sample.horizontal(int(1));
      const expanded = max(center, max(max(up, down), max(left, right))).toVar();
      return exteriorCoverage(center, expanded, this.#threshold);
    })();
    return { coverage, resize() {}, dispose() {} };
  }
}
