import type { UnsubscribeFn } from '../contracts.ts';

/** Numeric limits and the initial value. Step guides sliders; it does not quantize configure(). */
export interface ParameterDescriptor {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly default: number;
}

/** One readonly descriptor for each parameter. */
export type ParameterDescriptors<P extends object> = {
  readonly [K in keyof P]: ParameterDescriptor;
};

/** Threshold applied to the continuous mask before forming the exterior band. */
export interface Cross4Parameters {
  readonly threshold: number;
}

/** Square dilation of a continuous mask; radius is 1–8 physical pixels. */
export interface DilationParameters {
  /** Full opacity cutoff in [0, 1], applied after both max passes. */
  readonly threshold: number;
  /** Square half-width in physical drawing-buffer pixels, integer 1–8. */
  readonly radius: number;
}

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

/** Built-in outline identities. They carry no renderer or Vue dependency. */
export type OutlineKind = 'cross4' | 'dilation' | 'pyramid-dog';

/** Configuration capability. GPU construction is deliberately absent. */
export interface OutlineControl<K extends OutlineKind, P extends object> {
  readonly kind: K;
  readonly parameters: Readonly<P>;
  /** Current slider limits, derived from parameters. Reread after onChange; never cache the snapshot. */
  readonly parameterDescriptors: ParameterDescriptors<NoInfer<P>>;
  /** Validates the whole snapshot before changing uniforms and notifying once. */
  configure(parameters: Readonly<P>): void;
  onChange(listener: () => void): UnsubscribeFn;
}

/** Shared appearance expressed as values, never shader nodes. */
export interface OutlineAppearance {
  readonly color: string;
  readonly hiddenOpacity: number;
  setColor(color: string): void;
  setHiddenOpacity(opacity: number): void;
  onChange(listener: () => void): UnsubscribeFn;
}

/** One owner of filter selection and the settings retained across switches. */
export interface OutlineControls {
  readonly selected: OutlineKind;
  readonly cross4: OutlineControl<'cross4', Cross4Parameters>;
  readonly dilation: OutlineControl<'dilation', DilationParameters>;
  readonly pyramid: OutlineControl<'pyramid-dog', PyramidDoGParameters>;
  readonly appearance: OutlineAppearance;
  select(kind: OutlineKind): void;
  /** Runs only after a different filter has been installed successfully. */
  onSelectionChange(listener: () => void): UnsubscribeFn;
}
