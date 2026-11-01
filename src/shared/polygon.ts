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

function cross(a: Point2, b: Point2, c: Point2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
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
function rectanglePolygon(rect: Rectangle): Point2[] {
  return [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom },
    { x: rect.left, y: rect.bottom },
  ];
}

/** Clips a convex polygon; keeps its winding and separate coverage identity. */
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

function interpolate(a: Point2, b: Point2, t: number): Point2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}
