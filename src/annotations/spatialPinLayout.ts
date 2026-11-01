import type { AnnotationSnapshot } from '../viewer/contracts.ts';
import {
  expandPolygon,
  freeBoundarySegments,
  nearestOnSegment,
  rectanglePolygon,
  segmentsCross,
  type Point2,
  type Rectangle,
  type Segment,
} from './polygon.ts';

export const PIN_HEIGHT = 32;
export const PIN_MAX_WIDTH = 160;
const MARGIN = 12;
const GAP = 8;

/** UI-owned viewport and occupied panels, measured together in canvas CSS pixels. */
export interface SpatialPinViewport {
  readonly width: number;
  readonly height: number;
  readonly obstacles: readonly Rectangle[];
}

/** Untransformed label dimensions, supplied in manifest order. */
export interface SpatialPinSize<K extends string> {
  readonly partKey: K;
  readonly width: number;
  readonly height: number;
}

/** One derived callout; offsets and leader endpoint are relative to its exact scene anchor. */
export interface SpatialPinPlacement<K extends string> extends SpatialPinSize<K> {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly leaderX: number;
  readonly leaderY: number;
  readonly zIndex: number;
}

/** Places selected first, then manifest order. Hover has no role in geometry. */
export function layoutSpatialPins<K extends string>(
  snapshot: AnnotationSnapshot<K>,
  sizes: readonly SpatialPinSize<K>[],
  viewport: SpatialPinViewport,
  selected: K | null,
): readonly SpatialPinPlacement<K>[] {
  if (
    !snapshot.annotations.length ||
    snapshot.envelope.length < 3 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return [];
  }
  const observations = new Map(snapshot.annotations.map((point) => [point.partKey, point]));
  const pins = sizes.flatMap((size) => {
    const point = observations.get(size.partKey);
    return point
      ? [{ ...size, depth: point.depth, x: point.u * viewport.width, y: point.v * viewport.height }]
      : [];
  });
  const ranks = new Map(
    [...pins].sort((a, b) => b.depth - a.depth).map((pin, index) => [pin.partKey, index + 1]),
  );
  const envelope = snapshot.envelope.map((point) => ({
    x: point.x * viewport.width,
    y: point.y * viewport.height,
  }));
  const placed = new Map<K, SpatialPinPlacement<K>>();
  const occupied = [...viewport.obstacles];
  const leaders: Segment[] = [];
  const ordered = [...pins].sort(
    (a, b) => Number(b.partKey === selected) - Number(a.partKey === selected),
  );
  for (const pin of ordered) {
    const halfWidth = pin.width / 2;
    const halfHeight = pin.height / 2;
    const room = {
      left: MARGIN + halfWidth,
      right: viewport.width - MARGIN - halfWidth,
      top: MARGIN + halfHeight,
      bottom: viewport.height - MARGIN - halfHeight,
    };
    if (room.left > room.right || room.top > room.bottom) {
      continue;
    }
    // Expand by the full label half-size so corners cannot cut across sloped edges.
    const obstacles = [
      expandPolygon(envelope, halfWidth + MARGIN, halfHeight + MARGIN),
      ...occupied.map((rect) =>
        rectanglePolygon({
          left: rect.left - halfWidth - GAP,
          right: rect.right + halfWidth + GAP,
          top: rect.top - halfHeight - GAP,
          bottom: rect.bottom + halfHeight + GAP,
        }),
      ),
    ];
    let best: { center: Point2; end: Point2; crossings: number; distance: number } | null = null;
    for (const segment of freeBoundarySegments(room, obstacles)) {
      for (const center of [nearestOnSegment(pin, segment), segment.a, segment.b]) {
        const end = labelEdge(pin, center, halfWidth, halfHeight);
        const line = { a: pin, b: end };
        const crossings = leaders.filter((leader) => segmentsCross(line, leader)).length;
        const distance = (center.x - pin.x) ** 2 + (center.y - pin.y) ** 2;
        if (
          !best ||
          crossings < best.crossings ||
          (crossings === best.crossings && distance < best.distance)
        ) {
          best = { center, end, crossings, distance };
        }
      }
    }
    if (!best) {
      continue;
    }
    const { center, end } = best;
    placed.set(pin.partKey, {
      partKey: pin.partKey,
      width: pin.width,
      height: pin.height,
      anchorX: pin.x,
      anchorY: pin.y,
      offsetX: center.x - pin.x,
      offsetY: center.y - pin.y,
      leaderX: end.x - pin.x,
      leaderY: end.y - pin.y,
      zIndex: ranks.get(pin.partKey)!,
    });
    occupied.push({
      left: center.x - halfWidth,
      right: center.x + halfWidth,
      top: center.y - halfHeight,
      bottom: center.y + halfHeight,
    });
    leaders.push({ a: pin, b: end });
  }
  // Priority changes admission, not keyed DOM order.
  return sizes.flatMap(({ partKey }) => {
    const placement = placed.get(partKey);
    return placement ? [placement] : [];
  });
}

function labelEdge(anchor: Point2, center: Point2, halfWidth: number, halfHeight: number): Point2 {
  const dx = anchor.x - center.x;
  const dy = anchor.y - center.y;
  const t = Math.min(
    dx === 0 ? Infinity : halfWidth / Math.abs(dx),
    dy === 0 ? Infinity : halfHeight / Math.abs(dy),
  );
  return { x: center.x + dx * t, y: center.y + dy * t };
}
