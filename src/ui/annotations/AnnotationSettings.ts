import type { PinSolverParameters } from '../../math/pin-solver.ts';
import { createChangeSignal } from '../../shared/changeSignal.ts';

/** Live presentation settings. Sampling budgets and geometry compilation stay independent. */
export interface AnnotationParameters extends PinSolverParameters {
  /** Full outgoing/incoming fade duration, in milliseconds; zero resolves immediately. */
  readonly transitionDuration: number;
  /** Maximum depth/distance blur radius, in CSS pixels. */
  readonly depthBlur: number;
  /** Maximum occlusion blur radius, in CSS pixels. */
  readonly occlusionBlur: number;
  /** Far opacity before visibility and presence are applied. */
  readonly minOpacity: number;
  /** Maximum fractional size reduction from depth/distance. */
  readonly depthScaleStrength: number;
  /** Start of distance attenuation, in world assembly radii. */
  readonly distanceNear: number;
  /** End of distance attenuation, strictly greater than distanceNear. */
  readonly distanceFar: number;
  /** Raw regional visibility required for holding or choosing an anchor. */
  readonly quorumThreshold: 0.25 | 0.5 | 0.75;
}

/** Numeric annotation parameters; quorum remains a discrete select. */
export type AnnotationNumericParameter = Exclude<keyof AnnotationParameters, 'quorumThreshold'>;

/** Base input limits. Step guides keyboard input; configure accepts fractions. */
interface AnnotationParameterDescriptor {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/** Limits shared by validation and the inspector. */
export const ANNOTATION_PARAMETER_DESCRIPTORS: Readonly<
  Record<AnnotationNumericParameter, AnnotationParameterDescriptor>
> = Object.freeze({
  stemLength: { min: 24, max: 160, step: 1 },
  maxStemLength: { min: 60, max: 300, step: 1 },
  coveragePadding: { min: 0, max: 40, step: 1 },
  stickiness: { min: 0, max: 0.9, step: 0.05 },
  radialBias: { min: 0, max: 1, step: 0.05 },
  transitionDuration: { min: 0, max: 250, step: 10 },
  depthBlur: { min: 0, max: 8, step: 0.1 },
  occlusionBlur: { min: 0, max: 8, step: 0.1 },
  minOpacity: { min: 0.1, max: 1, step: 0.05 },
  depthScaleStrength: { min: 0, max: 0.5, step: 0.05 },
  distanceNear: { min: 0.5, max: 20, step: 0.1 },
  distanceFar: { min: 0.5, max: 20, step: 0.1 },
});
for (const descriptor of Object.values(ANNOTATION_PARAMETER_DESCRIPTORS)) {
  Object.freeze(descriptor);
}

export const DEFAULT_ANNOTATION_PARAMETERS: Readonly<AnnotationParameters> = Object.freeze({
  stemLength: 64,
  maxStemLength: 120,
  coveragePadding: 12,
  stickiness: 0.35,
  radialBias: 0.5,
  transitionDuration: 100,
  depthBlur: 3.5,
  occlusionBlur: 3.5,
  minOpacity: 0.4,
  depthScaleStrength: 0.2,
  distanceNear: 2,
  distanceFar: 6,
  quorumThreshold: 0.5,
});

/** One settings owner. Validation completes before state or subscribers can change. */
export class AnnotationSettings {
  #parameters = DEFAULT_ANNOTATION_PARAMETERS;
  #changes = createChangeSignal(console.error);
  readonly onChange = this.#changes.subscribe;

  get parameters(): Readonly<AnnotationParameters> {
    return this.#parameters;
  }

  /** Applies the supplied values together. Undefined fields are skipped. */
  configure(patch: Partial<AnnotationParameters>): void {
    const current = this.#parameters;
    let next: { -readonly [K in keyof AnnotationParameters]: AnnotationParameters[K] } | undefined;
    const descriptors = ANNOTATION_PARAMETER_DESCRIPTORS;
    for (const [field, value] of Object.entries(patch) as [string, unknown][]) {
      const key = field as keyof AnnotationParameters;
      if (value === undefined || value === current[key]) {
        continue;
      }
      if (key === 'quorumThreshold') {
        if (value !== 0.25 && value !== 0.5 && value !== 0.75) {
          throw new RangeError('Annotation quorum must be 25%, 50% or 75%.');
        }
        (next ??= { ...current }).quorumThreshold = value;
        continue;
      }
      if (!Object.hasOwn(descriptors, key)) {
        continue;
      }
      const { min, max } = descriptors[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new RangeError(`Invalid annotation parameter: ${key}`);
      }
      (next ??= { ...current })[key] = value;
    }
    if (!next) {
      return;
    }
    if (next.stemLength > next.maxStemLength || next.distanceNear >= next.distanceFar) {
      throw new RangeError('Annotation ranges must be ordered.');
    }
    this.#parameters = Object.freeze(next);
    this.#changes.emit();
  }

  reset(): void {
    this.configure(DEFAULT_ANNOTATION_PARAMETERS);
  }
}
