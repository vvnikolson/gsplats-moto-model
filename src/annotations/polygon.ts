/** A point in one shared coordinate system; callers choose normalized units or CSS pixels. */
export interface Point2 {
  readonly x: number;
  readonly y: number;
}

/** Axis-aligned bounds in the same units as their points. */
export interface Rectangle {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** A finite closed segment, including both endpoints. */
export interface Segment {
  readonly a: Point2;
  readonly b: Point2;
}

const EPSILON = 1e-7;

function cross(a: Point2, b: Point2, c: Point2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function distanceToEdge(a: Point2, b: Point2, point: Point2): number {
  return cross(a, b, point) / Math.hypot(b.x - a.x, b.y - a.y);
}

function strictlyInside(point: Point2, polygon: readonly Point2[]): boolean {
  return polygon.every(
    (p, i) => distanceToEdge(p, polygon[(i + 1) % polygon.length]!, point) > EPSILON,
  );
}

/** Returns a counterclockwise hull without repeated or collinear vertices. */
export function convexHull(points: readonly Point2[]): Point2[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const unique = sorted.filter(
    (point, index) =>
      index === 0 || point.x !== sorted[index - 1]!.x || point.y !== sorted[index - 1]!.y,
  );
  if (unique.length < 3) {
    return unique;
  }
  const lower: Point2[] = [];
  const upper: Point2[] = [];
  for (const point of unique) {
    while (lower.length > 1 && cross(lower.at(-2)!, lower.at(-1)!, point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  for (let index = unique.length - 1; index >= 0; index--) {
    const point = unique[index]!;
    while (upper.length > 1 && cross(upper.at(-2)!, upper.at(-1)!, point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Rectangle vertices use the same winding as convexHull. */
export function rectanglePolygon(rect: Rectangle): Point2[] {
  return [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom },
    { x: rect.left, y: rect.bottom },
  ];
}

/** Clips a convex polygon; screen clipping never makes its interior available to labels. */
export function clipPolygon(polygon: readonly Point2[], rect: Rectangle): Point2[] {
  let output = [...polygon];
  const boundary = rectanglePolygon(rect);
  for (let edge = 0; edge < boundary.length && output.length; edge++) {
    const a = boundary[edge]!;
    const b = boundary[(edge + 1) % boundary.length]!;
    const input = output;
    output = [];
    let previous = input.at(-1)!;
    let previousDistance = cross(a, b, previous);
    for (const point of input) {
      const distance = cross(a, b, point);
      const inside = distance >= 0;
      const previousInside = previousDistance >= 0;
      if (inside !== previousInside) {
        const t = previousDistance / (previousDistance - distance);
        output.push(interpolate(previous, point, t));
      }
      if (inside) {
        output.push(point);
      }
      previous = point;
      previousDistance = distance;
    }
  }
  return output;
}

/** Exact sum with an axis-aligned rectangle, including the polygon's sharp corners. */
export function expandPolygon(polygon: readonly Point2[], x: number, y: number): Point2[] {
  return convexHull(
    polygon.flatMap((point) => [
      { x: point.x - x, y: point.y - y },
      { x: point.x + x, y: point.y - y },
      { x: point.x + x, y: point.y + y },
      { x: point.x - x, y: point.y + y },
    ]),
  );
}

/** Parameter interval where a segment lies inside a counterclockwise convex polygon. */
function insideInterval(a: Point2, b: Point2, polygon: readonly Point2[]): [number, number] | null {
  let start = 0;
  let end = 1;
  for (let index = 0; index < polygon.length; index++) {
    const p = polygon[index]!;
    const q = polygon[(index + 1) % polygon.length]!;
    if (p.x === q.x && p.y === q.y) {
      continue;
    }
    const from = distanceToEdge(p, q, a);
    const delta = distanceToEdge(p, q, b) - from;
    if (Math.abs(delta) < EPSILON) {
      if (from < -EPSILON) {
        return null;
      }
    } else if (delta > 0) {
      start = Math.max(start, -from / delta);
    } else {
      end = Math.min(end, -from / delta);
    }
    if (start > end + EPSILON) {
      return null;
    }
  }
  return [Math.max(0, Math.min(1, start)), Math.max(0, Math.min(1, end))];
}

/** Searches all free-region boundaries, including panel edges and the viewport frame. */
export function freeBoundarySegments(
  room: Rectangle,
  obstacles: readonly (readonly Point2[])[],
): Segment[] {
  const boundary = rectanglePolygon(room);
  const result: Segment[] = [];
  for (const polygon of [boundary, ...obstacles]) {
    for (let index = 0; index < polygon.length; index++) {
      const a = polygon[index]!;
      const b = polygon[(index + 1) % polygon.length]!;
      const clipped = insideInterval(a, b, boundary);
      if (!clipped) {
        continue;
      }
      let free = [clipped];
      for (const obstacle of obstacles) {
        const blocked = insideInterval(a, b, obstacle);
        if (!blocked) {
          continue;
        }
        const middle = interpolate(a, b, (blocked[0] + blocked[1]) / 2);
        // Contact is allowed: the requested clearance is already in each obstacle.
        // In particular, an obstacle must not subtract its own boundary.
        if (!strictlyInside(middle, obstacle)) {
          continue;
        }
        free = free.flatMap(([start, end]): [number, number][] => {
          if (blocked[1] < start || blocked[0] > end) {
            return [[start, end]];
          }
          const remaining: [number, number][] = [];
          // A clamped interval endpoint may still lie inside the obstacle.
          // Keep boundary contacts, never an interior endpoint of the original segment.
          if (blocked[0] >= start && !strictlyInside(interpolate(a, b, blocked[0]), obstacle)) {
            remaining.push([start, blocked[0]]);
          }
          if (blocked[1] <= end && !strictlyInside(interpolate(a, b, blocked[1]), obstacle)) {
            remaining.push([blocked[1], end]);
          }
          return remaining;
        });
      }
      for (const [start, end] of free) {
        result.push({ a: interpolate(a, b, start), b: interpolate(a, b, end) });
      }
    }
  }
  return result;
}

/** Nearest point, with endpoints retained for zero-length segments. */
export function nearestOnSegment(point: Point2, { a, b }: Segment): Point2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : ((point.x - a.x) * dx + (point.y - a.y) * dy) / length;
  return interpolate(a, b, Math.max(0, Math.min(1, t)));
}

/** Counts only proper crossings; shared endpoints and touching lines are not crossings. */
export function segmentsCross(first: Segment, second: Segment): boolean {
  const opposite = (a: number, b: number): boolean =>
    (a > EPSILON && b < -EPSILON) || (a < -EPSILON && b > EPSILON);
  return (
    opposite(cross(first.a, first.b, second.a), cross(first.a, first.b, second.b)) &&
    opposite(cross(second.a, second.b, first.a), cross(second.a, second.b, first.b))
  );
}

function interpolate(a: Point2, b: Point2, t: number): Point2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}
