import type { Node } from 'three/webgpu';
import { fwidth, max, smoothstep, vec2, vec4 } from 'three/tsl';

/** Reject invalid snapshots before any uniform changes. */
export function validateThreshold(threshold: number): void {
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError('Outline threshold must be between 0 and 1.');
  }
}

/** Normalize positive support; an epsilon floor would dim valid faint halo tails. */
export function supportVisibility(visible: Node<'vec2'>, full: Node<'vec2'>): Node<'vec2'> {
  // TSL select has a scalar condition. A vector condition would couple hover and selection.
  // Guard the denominator, not the quotient: both select operands may be evaluated.
  const denominator = vec2(
    full.x.greaterThan(0).select(full.x, 1),
    full.y.greaterThan(0).select(full.y, 1),
  );
  return visible.div(denominator).clamp(0, 1);
}

/** Packed [full hover/selection, visible hover/selection]; ties keep the earlier source. */
export function strongestSupport(current: Node<'vec4'>, candidate: Node<'vec4'>): Node<'vec4'> {
  // Rank only full opacity. Each channel carries visibility from the same texel.
  const hoverWins = candidate.x.greaterThan(current.x);
  const selectedWins = candidate.y.greaterThan(current.y);
  // Select [full, visible] pairs, then restore the packed [full RG, visible BA] layout.
  return vec4(
    hoverWins.select(candidate.xz, current.xz),
    selectedWins.select(candidate.yw, current.yw),
  ).xzyw;
}

/** Forms an exterior band. Derivatives affect coverage only, never the source's visibility. */
export function exteriorCoverage(
  center: Node<'vec2'>,
  expanded: Node<'vec2'>,
  threshold: Node<'float'>,
): Node<'vec2'> {
  const coverage = (field: Node<'vec2'>, derivative: Node<'vec2'>) => {
    const halfWidth = max(derivative, 1e-6).mul(0.5);
    return smoothstep(threshold.sub(halfWidth), threshold.add(halfWidth), field);
  };
  return coverage(expanded, fwidth(expanded))
    .sub(coverage(center, fwidth(center)))
    .clamp(0, 1);
}
