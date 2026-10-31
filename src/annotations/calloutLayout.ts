import type { PartAnnotation } from '../viewer/contracts.ts';

export const CALLOUT_HEIGHT = 32;
export const CALLOUT_GAP = 8;
export const CALLOUT_MARGIN = 12;

/** One continuous vertical area for complete label rectangles, in CSS pixels. */
export interface CalloutColumnBounds {
  readonly top: number;
  readonly bottom: number;
}

/** UI-owned layout area. It uses the same origin as the canvas. */
export interface CalloutLayoutViewport {
  readonly width: number;
  readonly height: number;
  readonly leftColumn: CalloutColumnBounds;
  readonly rightColumn: CalloutColumnBounds;
}

/** An occupied UI rectangle, measured by the composition that owns the panel. */
export interface CalloutObstacle {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** One label rectangle and its confirmed scene point, in CSS pixels. */
export interface CalloutPlacement<K extends string> {
  readonly partKey: K;
  readonly side: 'left' | 'right';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly anchorX: number;
  readonly anchorY: number;
}

/** Leaves a gap between columns even in a narrow viewport. */
export function calloutColumnWidth(width: number): number {
  return Math.min(160, Math.max(0, (width - 3 * CALLOUT_MARGIN) / 2));
}

/** Selects the largest free interval on each side. Equal intervals prefer the upper one. */
export function createCalloutViewport(
  width: number,
  height: number,
  obstacles: readonly CalloutObstacle[],
): CalloutLayoutViewport {
  const columnWidth = calloutColumnWidth(width);
  const freeInterval = (left: number): CalloutColumnBounds => {
    const top = Math.min(CALLOUT_MARGIN, height);
    const bottom = Math.max(top, height - CALLOUT_MARGIN);
    let intervals = [{ top, bottom }];
    for (const obstacle of obstacles) {
      if (obstacle.right <= left || obstacle.left >= left + columnWidth) {
        continue;
      }
      const blockedTop = obstacle.top - CALLOUT_GAP;
      const blockedBottom = obstacle.bottom + CALLOUT_GAP;
      intervals = intervals.flatMap((interval) => {
        if (blockedBottom <= interval.top || blockedTop >= interval.bottom) {
          return [interval];
        }
        const remaining: CalloutColumnBounds[] = [];
        if (blockedTop > interval.top) {
          remaining.push({ top: interval.top, bottom: blockedTop });
        }
        if (blockedBottom < interval.bottom) {
          remaining.push({ top: blockedBottom, bottom: interval.bottom });
        }
        return remaining;
      });
    }
    return intervals.reduce(
      (best, interval) =>
        interval.bottom - interval.top > best.bottom - best.top ? interval : best,
      { top, bottom: top },
    );
  };
  return {
    width,
    height,
    leftColumn: freeInterval(CALLOUT_MARGIN),
    rightColumn: freeInterval(width - CALLOUT_MARGIN - columnWidth),
  };
}

/** Retains only side hysteresis; placements are derived together on each update. */
export class CalloutLayout<K extends string> {
  #partKeys: () => readonly K[];
  #sides = new Map<K, 'left' | 'right'>();

  constructor(partKeys: () => readonly K[]) {
    this.#partKeys = partKeys;
  }

  /** Hover and selection are deliberately absent: they cannot move a label. */
  update(
    annotations: readonly PartAnnotation<K>[],
    viewport: CalloutLayoutViewport,
  ): readonly CalloutPlacement<K>[] {
    const width = calloutColumnWidth(viewport.width);
    const points = new Map(annotations.map((point) => [point.partKey, point]));
    const nextSides = new Map<K, 'left' | 'right'>();
    const columns: Record<'left' | 'right', PartAnnotation<K>[]> = { left: [], right: [] };
    for (const partKey of this.#partKeys()) {
      const previous = this.#sides.get(partKey);
      const point = points.get(partKey);
      if (!point) {
        if (previous) {
          nextSides.set(partKey, previous);
        }
        continue;
      }
      let side = previous ?? (point.u < 0.5 ? 'left' : 'right');
      if (point.u < 0.45) {
        side = 'left';
      }
      if (point.u > 0.55) {
        side = 'right';
      }
      nextSides.set(partKey, side);
      columns[side].push(point);
    }
    this.#sides = nextSides;
    if (width === 0) {
      return [];
    }
    const result: CalloutPlacement<K>[] = [];
    for (const side of ['left', 'right'] as const) {
      const bounds = side === 'left' ? viewport.leftColumn : viewport.rightColumn;
      const capacity = Math.max(
        0,
        Math.floor((bounds.bottom - bounds.top + CALLOUT_GAP) / (CALLOUT_HEIGHT + CALLOUT_GAP)),
      );
      // Admit in manifest order; stable sort also retains it when vertical positions tie.
      const admitted = columns[side].slice(0, capacity).sort((a, b) => a.v - b.v);
      const positions = admitted.map((point) => {
        const anchorY = point.v * viewport.height;
        const desired = anchorY + (point.v < 0.5 ? -24 : 24) - CALLOUT_HEIGHT;
        return Math.max(bounds.top, Math.min(bounds.bottom - CALLOUT_HEIGHT, desired));
      });
      for (let index = 1; index < positions.length; index++) {
        positions[index] = Math.max(
          positions[index]!,
          positions[index - 1]! + CALLOUT_HEIGHT + CALLOUT_GAP,
        );
      }
      if (positions.length > 0) {
        const last = positions.length - 1;
        positions[last] = Math.min(positions[last]!, bounds.bottom - CALLOUT_HEIGHT);
        for (let index = last - 1; index >= 0; index--) {
          positions[index] = Math.min(
            positions[index]!,
            positions[index + 1]! - CALLOUT_HEIGHT - CALLOUT_GAP,
          );
        }
      }
      admitted.forEach((point, index) =>
        result.push({
          partKey: point.partKey,
          side,
          x: side === 'left' ? CALLOUT_MARGIN : viewport.width - CALLOUT_MARGIN - width,
          y: positions[index]!,
          width,
          anchorX: point.u * viewport.width,
          anchorY: point.v * viewport.height,
        }),
      );
    }
    return result;
  }
}

/** Anchor → inner shelf corner → outer shelf end; both UI layers use the same rectangle. */
export function calloutLeaderPoints<K extends string>(placement: CalloutPlacement<K>): string {
  const shelfY = placement.y + CALLOUT_HEIGHT;
  const innerX = placement.side === 'left' ? placement.x + placement.width : placement.x;
  const outerX = placement.side === 'left' ? placement.x : placement.x + placement.width;
  return `${placement.anchorX},${placement.anchorY} ${innerX},${shelfY} ${outerX},${shelfY}`;
}
