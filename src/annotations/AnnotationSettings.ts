import { createChangeSignal } from '../shared/changeSignal.ts';

/** Live presentation settings. Sampling budgets and geometry compilation stay independent. */
export interface AnnotationParameters {
  /** Preferred visible leader length, in CSS pixels. */
  readonly stemLength: number;
  /** Hard limit to the scaled button edge, in CSS pixels. */
  readonly maxStemLength: number;
  /** Soft coverage expansion, in CSS pixels. */
  readonly coveragePadding: number;
  /** Relative score improvement needed to displace a valid slot, in [0, 0.9]. */
  readonly stickiness: number;
  /** Weight of the outward direction preference, in [0, 1]. */
  readonly radialBias: number;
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

/** Bounds shared by the configuration API and controls. All distances are CSS pixels or radii. */
export interface AnnotationParameterControl {
  readonly key: Exclude<keyof AnnotationParameters, 'quorumThreshold'>;
  readonly label: string;
  readonly group: 'Placement' | 'Stability' | 'Optics';
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export const ANNOTATION_CONTROLS: readonly AnnotationParameterControl[] = Object.freeze([
  { key: 'stemLength', label: 'Preferred line', group: 'Placement', min: 24, max: 160, step: 1 },
  { key: 'maxStemLength', label: 'Maximum line', group: 'Placement', min: 60, max: 300, step: 1 },
  {
    key: 'coveragePadding',
    label: 'Model clearance',
    group: 'Placement',
    min: 0,
    max: 40,
    step: 1,
  },
  { key: 'stickiness', label: 'Position hold', group: 'Stability', min: 0, max: 0.9, step: 0.05 },
  { key: 'radialBias', label: 'Outward bias', group: 'Stability', min: 0, max: 1, step: 0.05 },
  {
    key: 'transitionDuration',
    label: 'Transition (ms)',
    group: 'Stability',
    min: 0,
    max: 250,
    step: 10,
  },
  { key: 'depthBlur', label: 'Depth blur', group: 'Optics', min: 0, max: 8, step: 0.1 },
  { key: 'occlusionBlur', label: 'Occlusion blur', group: 'Optics', min: 0, max: 8, step: 0.1 },
  { key: 'minOpacity', label: 'Far opacity', group: 'Optics', min: 0.1, max: 1, step: 0.05 },
  {
    key: 'depthScaleStrength',
    label: 'Depth shrink',
    group: 'Optics',
    min: 0,
    max: 0.5,
    step: 0.05,
  },
  {
    key: 'distanceNear',
    label: 'Distance start (radii)',
    group: 'Optics',
    min: 0.5,
    max: 20,
    step: 0.1,
  },
  {
    key: 'distanceFar',
    label: 'Distance end (radii)',
    group: 'Optics',
    min: 0.5,
    max: 20,
    step: 0.1,
  },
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
  #changes = createChangeSignal();
  readonly onChange = this.#changes.subscribe;

  get parameters(): Readonly<AnnotationParameters> {
    return this.#parameters;
  }

  configure(parameters: Readonly<AnnotationParameters>): void {
    for (const { key, min, max } of ANNOTATION_CONTROLS) {
      const value = parameters[key];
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
