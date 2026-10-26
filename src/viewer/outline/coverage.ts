import type { Node } from 'three/webgpu';
import { fwidth, max, smoothstep } from 'three/tsl';

/** Reject invalid snapshots before any uniform changes. */
export function validateThreshold(threshold: number): void {
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError('Outline threshold must be between 0 and 1.');
  }
}

/** Call inside an unconditional fragment path, after computing both fields. */
export function exteriorCoverage(
  center: Node<'float'>,
  expanded: Node<'float'>,
  threshold: Node<'float'>,
): Node<'float'> {
  const coverage = (field: Node<'float'>) => {
    // Flat fields still need a positive smoothstep width. Each field has its own derivative.
    const halfWidth = max(fwidth(field), 1e-6).mul(0.5);
    return smoothstep(threshold.sub(halfWidth), threshold.add(halfWidth), field);
  };
  return coverage(expanded).sub(coverage(center)).clamp(0, 1);
}
