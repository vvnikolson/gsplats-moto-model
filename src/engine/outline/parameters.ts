import type { ParameterDescriptor } from './public.ts';

/** Cross and square dilation use the same mask cutoff. */
export const coverageThreshold: ParameterDescriptor = Object.freeze({
  min: 0,
  max: 1,
  step: 0.01,
  default: 0.55,
});

/** Check base limits before any uniform changes. Slider step is deliberately not enforced. */
export function validateParameter(value: number, descriptor: ParameterDescriptor): void {
  if (!Number.isFinite(value) || value < descriptor.min || value > descriptor.max) {
    throw new RangeError(
      `Outline parameter must be between ${descriptor.min} and ${descriptor.max}.`,
    );
  }
}
