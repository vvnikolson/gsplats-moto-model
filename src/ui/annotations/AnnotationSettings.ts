import type { PinSolverParameters } from '../../math/index.ts';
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

/** Labels and grouping do not own numeric constraints. */
export interface AnnotationParameterControl {
  readonly key: AnnotationNumericParameter;
  readonly label: string;
  readonly group: 'Placement' | 'Stability' | 'Optics';
}

/** Native range limits. "any" avoids step rounding; the browser still limits numeric precision. */
export interface AnnotationParameterDescriptor {
  readonly min: number;
  readonly max: number;
  readonly step: number | 'any';
}

/** Current limits for every numeric parameter, derived from one settings snapshot. */
export type AnnotationParameterDescriptors = Readonly<
  Record<AnnotationNumericParameter, AnnotationParameterDescriptor>
>;

const baseDescriptors = Object.freeze({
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

export const ANNOTATION_CONTROLS: readonly AnnotationParameterControl[] = Object.freeze([
  { key: 'stemLength', label: 'Preferred line', group: 'Placement' },
  { key: 'maxStemLength', label: 'Maximum line', group: 'Placement' },
  { key: 'coveragePadding', label: 'Model clearance', group: 'Placement' },
  { key: 'stickiness', label: 'Position hold', group: 'Stability' },
  { key: 'radialBias', label: 'Outward bias', group: 'Stability' },
  { key: 'transitionDuration', label: 'Transition (ms)', group: 'Stability' },
  { key: 'depthBlur', label: 'Depth blur', group: 'Optics' },
  { key: 'occlusionBlur', label: 'Occlusion blur', group: 'Optics' },
  { key: 'minOpacity', label: 'Far opacity', group: 'Optics' },
  { key: 'depthScaleStrength', label: 'Depth shrink', group: 'Optics' },
  { key: 'distanceNear', label: 'Distance start (radii)', group: 'Optics' },
  { key: 'distanceFar', label: 'Distance end (radii)', group: 'Optics' },
]);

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

  /** Limits include every accepted current value, even when the gap is below one slider step. */
  get parameterDescriptors(): AnnotationParameterDescriptors {
    const p = this.#parameters;
    const descriptors = {
      ...baseDescriptors,
      stemLength: {
        ...baseDescriptors.stemLength,
        max: Math.min(baseDescriptors.stemLength.max, p.maxStemLength),
      },
      maxStemLength: {
        ...baseDescriptors.maxStemLength,
        min: Math.max(baseDescriptors.maxStemLength.min, p.stemLength),
      },
      distanceNear: {
        ...baseDescriptors.distanceNear,
        max: Math.min(
          baseDescriptors.distanceNear.max,
          Math.max(p.distanceNear, p.distanceFar - baseDescriptors.distanceNear.step),
        ),
      },
      distanceFar: {
        ...baseDescriptors.distanceFar,
        min: Math.max(
          baseDescriptors.distanceFar.min,
          Math.min(p.distanceFar, p.distanceNear + baseDescriptors.distanceFar.step),
        ),
      },
    };
    return Object.freeze(
      Object.fromEntries(
        Object.entries(descriptors).map(([key, descriptor]) => {
          // A valid min/max is not enough: native ranges otherwise round off-grid values on assignment.
          const steps = (p[key as AnnotationNumericParameter] - descriptor.min) / descriptor.step;
          const onGrid =
            Math.abs(steps - Math.round(steps)) <=
            Number.EPSILON * Math.max(1, Math.abs(steps)) * 4;
          return [key, Object.freeze({ ...descriptor, step: onGrid ? descriptor.step : 'any' })];
        }),
      ),
    ) as AnnotationParameterDescriptors;
  }

  configure(parameters: Readonly<AnnotationParameters>): void {
    for (const [key, { min, max }] of Object.entries(baseDescriptors)) {
      const value = parameters[key as AnnotationNumericParameter];
      if (!Number.isFinite(value) || value < min || value > max) {
        throw new RangeError(`Invalid annotation parameter: ${key}`);
      }
    }
    if (
      ![0.25, 0.5, 0.75].includes(parameters.quorumThreshold) ||
      parameters.stemLength > parameters.maxStemLength ||
      parameters.distanceNear >= parameters.distanceFar
    ) {
      throw new RangeError('Annotation ranges must be ordered and quorum must be 25%, 50% or 75%.');
    }
    if (
      Object.keys(DEFAULT_ANNOTATION_PARAMETERS).every(
        (key) =>
          parameters[key as keyof AnnotationParameters] ===
          this.#parameters[key as keyof AnnotationParameters],
      )
    ) {
      return;
    }
    this.#parameters = Object.freeze({ ...parameters });
    this.#changes.emit();
  }

  reset(): void {
    this.configure(DEFAULT_ANNOTATION_PARAMETERS);
  }
}
