import type { PartAnnotation } from '../viewer/contracts.ts';

export const PIN_HEIGHT = 32;
export const PIN_MAX_WIDTH = 160;
export const PIN_MIN_OCCLUSION_SCALE = 0.9;

/** Overlay dimensions in CSS pixels, with the same origin as the canvas. */
export interface SpatialPinViewport {
  readonly width: number;
  readonly height: number;
}

/** Untransformed label dimensions, supplied in manifest order. */
export interface SpatialPinSize<K extends string> {
  readonly partKey: K;
  readonly width: number;
  readonly height: number;
}

/** Derived geometry only. Visibility and interaction cannot change this placement. */
export interface SpatialPinPlacement<K extends string> {
  readonly partKey: K;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly depthScale: number;
  readonly zIndex: number;
  /** Even the smallest optical label box intersects the viewport. */
  readonly inViewport: boolean;
}

/** Applies a smooth short-range repulsion without iteration, history or axis switches. */
export function layoutSpatialPins<K extends string>(
  annotations: readonly PartAnnotation<K>[],
  sizes: readonly SpatialPinSize<K>[],
  viewport: SpatialPinViewport,
): readonly SpatialPinPlacement<K>[] {
  if (viewport.width <= 0 || viewport.height <= 0) {
    return [];
  }
  const points = new Map(annotations.map((point) => [point.partKey, point]));
  const pins = sizes.flatMap((size) => {
    const point = points.get(size.partKey);
    if (!point) {
      return [];
    }
    const depthScale = 1 - 0.2 * point.depth;
    return [
      {
        ...size,
        depth: point.depth,
        depthScale,
        x: point.u * viewport.width,
        y: point.v * viewport.height,
      },
    ];
  });
  // Stable depth ties retain manifest order. Every pin owns its entire local stack.
  const ranks = new Map(
    [...pins].sort((a, b) => b.depth - a.depth).map((pin, index) => [pin.partKey, index + 1]),
  );
  return pins.map((pin) => {
    let forceX = 0;
    let forceY = 0;
    let weight = 0;
    for (const other of pins) {
      if (pin === other) {
        continue;
      }
      const dx = pin.x - other.x;
      const dy = pin.y - other.y;
      const a =
        Math.SQRT2 * ((pin.width * pin.depthScale + other.width * other.depthScale) / 2 + 6);
      const b =
        Math.SQRT2 * ((pin.height * pin.depthScale + other.height * other.depthScale) / 2 + 6);
      const q = (dx / a) ** 2 + (dy / b) ** 2;
      const influence = Math.max(0, 1 - q) ** 2;
      const strength = (30 * influence) / Math.sqrt(dx * dx + dy * dy + 64);
      forceX += strength * dx;
      forceY += strength * dy;
      weight += influence;
    }
    // Each contribution is shorter than 30px; this weighted mean keeps the same bound.
    const offsetX = forceX / (1 + weight);
    const offsetY = forceY / (1 + weight);
    const x = pin.x + offsetX;
    const y = pin.y + offsetY;
    // Avoid keyboard focus on a sliver that disappears during the optical scale transition.
    const halfWidth = (pin.width * pin.depthScale * PIN_MIN_OCCLUSION_SCALE) / 2;
    const halfHeight = (pin.height * pin.depthScale * PIN_MIN_OCCLUSION_SCALE) / 2;
    return {
      partKey: pin.partKey,
      anchorX: pin.x,
      anchorY: pin.y,
      offsetX,
      offsetY,
      depthScale: pin.depthScale,
      zIndex: ranks.get(pin.partKey)!,
      inViewport:
        x + halfWidth > 0 &&
        x - halfWidth < viewport.width &&
        y + halfHeight > 0 &&
        y - halfHeight < viewport.height,
    };
  });
}
