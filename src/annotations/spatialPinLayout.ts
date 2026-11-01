import type { Point2, Rectangle } from '../shared/polygon.ts';
import type { AnnotationParameters, AnnotationSettings } from './AnnotationSettings.ts';

export const PIN_HEIGHT = 32;
export const PIN_MAX_WIDTH = 160;
export const PIN_CORNER_RADIUS = 6;
const MARGIN = 12;
const GAP = 8;
const MIN_STEM_LENGTH = 8;
const EPSILON = 1e-6;

/** Viewport and panels measured by the composition, in canvas CSS pixels. */
export interface SpatialPinViewport {
  readonly width: number;
  readonly height: number;
  readonly obstacles: readonly Rectangle[];
}

/** Natural label dimensions, supplied in manifest order. */
export interface SpatialPinSize<K extends string> {
  readonly partKey: K;
  readonly width: number;
  readonly height: number;
}

/** Current pin geometry. Slot bounds stay unscaled; the line meets the actual scaled button. */
export interface SpatialPinGeometry {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

/** Prepared coverage edges. Buffers are scratch space, never retained presentation truth. */
interface CoverageEdges {
  edges: Float64Array;
  count: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Tests a segment against an open rectangle. Contact at the requested gap is allowed. */
function crossesBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
): boolean {
  let start = 0,
    end = 1;
  for (let axis = 0; axis < 2; axis++) {
    const a = axis === 0 ? ax : ay;
    const delta = axis === 0 ? bx - ax : by - ay;
    const min = (axis === 0 ? left : top) + EPSILON;
    const max = (axis === 0 ? right : bottom) - EPSILON;
    if (Math.abs(delta) < EPSILON) {
      if (a <= min || a >= max) {
        return false;
      }
    } else {
      const t1 = (min - a) / delta,
        t2 = (max - a) / delta;
      start = Math.max(start, Math.min(t1, t2));
      end = Math.min(end, Math.max(t1, t2));
      if (start >= end) {
        return false;
      }
    }
  }
  return start < end;
}

/** Bounded local search. Candidate scoring uses only scalar math and reusable buffers. */
export class SpatialPinLayout {
  readonly #settings: AnnotationSettings;
  #viewport: SpatialPinViewport = { width: 0, height: 0, obstacles: [] };
  #coverage: CoverageEdges[] = [];
  #coverageCount = 0;
  #polygons: readonly (readonly Point2[])[] = [];
  #occupied: number[] = [];
  #leaders: number[] = [];
  #candidates = new Float64Array(128);
  #boundaryDistances = new Float64Array(22);
  #boundaryCount = 0;
  #radialCount = 0;
  #outX = 0;
  #outY = -1;
  #pin!: SpatialPinGeometry;

  constructor(settings: AnnotationSettings) {
    this.#settings = settings;
  }

  /** Prepares the current view once; clipping never runs inside candidate evaluation. */
  begin(viewport: SpatialPinViewport, polygons: readonly (readonly Point2[])[]): void {
    this.#viewport = viewport;
    this.#polygons = polygons;
    this.#occupied.length = 0;
    this.#leaders.length = 0;
    this.#coverageCount = polygons.length;
    for (let index = 0; index < polygons.length; index++) {
      const polygon = polygons[index]!;
      let shape = this.#coverage[index];
      if (!shape) {
        shape = {
          edges: new Float64Array(polygon.length * 3),
          count: 0,
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
        };
        this.#coverage[index] = shape;
      }
      if (shape.edges.length < polygon.length * 3) {
        shape.edges = new Float64Array(polygon.length * 3);
      }
      shape.count = 0;
      shape.left = shape.top = Infinity;
      shape.right = shape.bottom = -Infinity;
      for (let edge = 0; edge < polygon.length; edge++) {
        const a = polygon[edge]!,
          b = polygon[(edge + 1) % polygon.length]!;
        const x = a.x * viewport.width,
          y = a.y * viewport.height;
        const dx = (b.x - a.x) * viewport.width,
          dy = (b.y - a.y) * viewport.height;
        const length = Math.hypot(dx, dy);
        shape.left = Math.min(shape.left, x);
        shape.right = Math.max(shape.right, x);
        shape.top = Math.min(shape.top, y);
        shape.bottom = Math.max(shape.bottom, y);
        if (length <= EPSILON) {
          continue;
        }
        const offset = shape.count++ * 3;
        shape.edges[offset] = -dy / length;
        shape.edges[offset + 1] = dx / length;
        shape.edges[offset + 2] = (dy * x - dx * y) / length;
      }
    }
  }

  /** Finds a local offset. A retained offset only changes after a material improvement. */
  find(pin: SpatialPinGeometry, center: Point2 | null, retained: Point2 | null): Point2 | null {
    this.#pin = pin;
    const p = this.#settings.parameters;
    this.#outX = pin.anchorX - (center?.x ?? 0.5) * this.#viewport.width;
    this.#outY = pin.anchorY - (center?.y ?? 0.5) * this.#viewport.height;
    let outLength = Math.hypot(this.#outX, this.#outY);
    if (outLength < 1) {
      this.#outX = retained?.x ?? 0;
      this.#outY = retained?.y ?? -1;
      outLength = Math.hypot(this.#outX, this.#outY);
    }
    if (outLength < EPSILON) {
      this.#outX = 0;
      this.#outY = -1;
      outLength = 1;
    }
    this.#outX /= outLength;
    this.#outY /= outLength;
    this.#radialCount = 0;
    this.#boundaryCount = 0;
    this.#boundaryDistances.fill(Infinity);
    const outward = Math.atan2(this.#outY, this.#outX);
    for (let direction = 0; direction < 14; direction++) {
      const angle =
        direction === 0 && retained && Math.hypot(retained.x, retained.y) > EPSILON
          ? Math.atan2(retained.y, retained.x)
          : direction < 2
            ? outward
            : outward + ((direction - 2) * Math.PI) / 6;
      const dx = Math.cos(angle),
        dy = Math.sin(angle);
      const radius = this.#buttonRadius(dx, dy);
      for (let ring = 0; ring < 3; ring++) {
        const length =
          ring === 0
            ? p.stemLength
            : ring === 1
              ? (p.stemLength + p.maxStemLength) / 2
              : p.maxStemLength;
        const index = this.#radialCount++ * 2;
        this.#candidates[index] = pin.anchorX + dx * (length + radius);
        this.#candidates[index + 1] = pin.anchorY + dy * (length + radius);
      }
    }
    this.#boundaryBox(
      MARGIN + pin.width / 2,
      this.#viewport.width - MARGIN - pin.width / 2,
      MARGIN + pin.height / 2,
      this.#viewport.height - MARGIN - pin.height / 2,
    );
    for (const obstacle of this.#viewport.obstacles) {
      this.#boundaryBox(
        obstacle.left - pin.width / 2 - GAP,
        obstacle.right + pin.width / 2 + GAP,
        obstacle.top - pin.height / 2 - GAP,
        obstacle.bottom + pin.height / 2 + GAP,
      );
    }
    for (let index = 0; index < this.#occupied.length; index += 4) {
      this.#boundaryBox(
        this.#occupied[index]! - pin.width / 2 - GAP,
        this.#occupied[index + 1]! + pin.width / 2 + GAP,
        this.#occupied[index + 2]! - pin.height / 2 - GAP,
        this.#occupied[index + 3]! + pin.height / 2 + GAP,
      );
    }
    for (const polygon of this.#polygons) {
      for (let edge = 0; edge < polygon.length; edge++) {
        const a = polygon[edge]!,
          b = polygon[(edge + 1) % polygon.length]!;
        this.#boundarySegment(
          a.x * this.#viewport.width,
          a.y * this.#viewport.height,
          b.x * this.#viewport.width,
          b.y * this.#viewport.height,
        );
      }
    }
    let bestX = 0,
      bestY = 0,
      bestCost = Infinity;
    const heldCost =
      retained && this.#valid(pin.anchorX + retained.x, pin.anchorY + retained.y)
        ? this.#cost(pin.anchorX + retained.x, pin.anchorY + retained.y, p)
        : Infinity;
    for (let index = 0; index < this.#radialCount + this.#boundaryCount; index++) {
      const x = this.#candidates[index * 2]!,
        y = this.#candidates[index * 2 + 1]!;
      if (!this.#valid(x, y)) {
        continue;
      }
      const cost = this.#cost(x, y, p);
      if (cost < bestCost - EPSILON) {
        bestX = x;
        bestY = y;
        bestCost = cost;
      }
    }
    if (
      retained &&
      Number.isFinite(heldCost) &&
      !(bestCost < heldCost * (1 - p.stickiness) - EPSILON)
    ) {
      return retained;
    }
    return bestCost === Infinity ? null : { x: bestX - pin.anchorX, y: bestY - pin.anchorY };
  }

  /** Shortens an overlong line immediately, only when the swept slot is safe. */
  shorten(pin: SpatialPinGeometry, offset: Point2): Point2 | null {
    this.#pin = pin;
    const distance = Math.hypot(offset.x, offset.y);
    if (distance < EPSILON) {
      return this.isValid(pin, offset) ? offset : null;
    }
    const radius = this.#buttonRadius(offset.x / distance, offset.y / distance);
    const reach = Math.min(distance, radius + this.#settings.parameters.maxStemLength);
    const next = { x: (offset.x * reach) / distance, y: (offset.y * reach) / distance };
    return this.canMove(pin, offset, next) ? next : null;
  }

  isValid(pin: SpatialPinGeometry, offset: Point2): boolean {
    this.#pin = pin;
    return this.#valid(pin.anchorX + offset.x, pin.anchorY + offset.y);
  }

  /** Endpoints alone are insufficient: a straight transition may cut through a panel. */
  canMove(pin: SpatialPinGeometry, from: Point2, to: Point2): boolean {
    this.#pin = pin;
    if (
      !this.#hardFree(pin.anchorX + from.x, pin.anchorY + from.y) ||
      !this.#valid(pin.anchorX + to.x, pin.anchorY + to.y)
    ) {
      return false;
    }
    const ax = pin.anchorX + from.x,
      ay = pin.anchorY + from.y,
      bx = pin.anchorX + to.x,
      by = pin.anchorY + to.y;
    for (const rect of this.#viewport.obstacles) {
      if (
        crossesBox(
          ax,
          ay,
          bx,
          by,
          rect.left - pin.width / 2 - GAP,
          rect.right + pin.width / 2 + GAP,
          rect.top - pin.height / 2 - GAP,
          rect.bottom + pin.height / 2 + GAP,
        )
      ) {
        return false;
      }
    }
    for (let i = 0; i < this.#occupied.length; i += 4) {
      if (
        crossesBox(
          ax,
          ay,
          bx,
          by,
          this.#occupied[i]! - pin.width / 2 - GAP,
          this.#occupied[i + 1]! + pin.width / 2 + GAP,
          this.#occupied[i + 2]! - pin.height / 2 - GAP,
          this.#occupied[i + 3]! + pin.height / 2 + GAP,
        )
      ) {
        return false;
      }
    }
    return true;
  }

  /** Reserves the full slot, even while its visible capsule is smaller or fading. */
  reserve(pin: SpatialPinGeometry, offset: Point2): void {
    const x = pin.anchorX + offset.x,
      y = pin.anchorY + offset.y;
    this.#occupied.push(
      x - pin.width / 2,
      x + pin.width / 2,
      y - pin.height / 2,
      y + pin.height / 2,
    );
    const end = this.leader(pin, offset);
    this.#leaders.push(pin.anchorX, pin.anchorY, pin.anchorX + end.x, pin.anchorY + end.y);
  }

  /** Relative endpoint at the actual capsule edge, including its optical scale. */
  leader(pin: SpatialPinGeometry, offset: Point2): Point2 {
    const distance = Math.hypot(offset.x, offset.y);
    if (distance <= EPSILON) {
      return { x: 0, y: 0 };
    }
    this.#pin = pin;
    const t = Math.max(
      0,
      1 - this.#buttonRadius(offset.x / distance, offset.y / distance) / distance,
    );
    return { x: offset.x * t, y: offset.y * t };
  }

  #buttonRadius(dx: number, dy: number): number {
    const halfWidth = (this.#pin.width * this.#pin.scale) / 2;
    const halfHeight = (this.#pin.height * this.#pin.scale) / 2;
    const x = Math.abs(dx),
      y = Math.abs(dy);
    const boxRadius = Math.min(
      x < EPSILON ? Infinity : halfWidth / x,
      y < EPSILON ? Infinity : halfHeight / y,
    );
    const corner = Math.min(PIN_CORNER_RADIUS * this.#pin.scale, halfWidth, halfHeight);
    const cx = halfWidth - corner,
      cy = halfHeight - corner;
    if (x * boxRadius <= cx || y * boxRadius <= cy) {
      return boxRadius;
    }
    // The ray exits a rounded corner, not the rectangle's empty corner pixel.
    const dot = x * cx + y * cy;
    return dot + Math.sqrt(Math.max(0, dot * dot - cx * cx - cy * cy + corner * corner));
  }

  #hardFree(x: number, y: number): boolean {
    const { width, height } = this.#pin;
    if (
      x < MARGIN + width / 2 - EPSILON ||
      x > this.#viewport.width - MARGIN - width / 2 + EPSILON ||
      y < MARGIN + height / 2 - EPSILON ||
      y > this.#viewport.height - MARGIN - height / 2 + EPSILON
    ) {
      return false;
    }
    for (const rect of this.#viewport.obstacles) {
      if (
        x > rect.left - width / 2 - GAP + EPSILON &&
        x < rect.right + width / 2 + GAP - EPSILON &&
        y > rect.top - height / 2 - GAP + EPSILON &&
        y < rect.bottom + height / 2 + GAP - EPSILON
      ) {
        return false;
      }
    }
    for (let i = 0; i < this.#occupied.length; i += 4) {
      if (
        x > this.#occupied[i]! - width / 2 - GAP + EPSILON &&
        x < this.#occupied[i + 1]! + width / 2 + GAP - EPSILON &&
        y > this.#occupied[i + 2]! - height / 2 - GAP + EPSILON &&
        y < this.#occupied[i + 3]! + height / 2 + GAP - EPSILON
      ) {
        return false;
      }
    }
    return true;
  }

  #valid(x: number, y: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !this.#hardFree(x, y)) {
      return false;
    }
    const dx = x - this.#pin.anchorX,
      dy = y - this.#pin.anchorY,
      distance = Math.hypot(dx, dy);
    if (distance < EPSILON) {
      return false;
    }
    const length = distance - this.#buttonRadius(dx / distance, dy / distance);
    return (
      length >= MIN_STEM_LENGTH - EPSILON &&
      length <= this.#settings.parameters.maxStemLength + EPSILON
    );
  }

  #boundaryBox(left: number, right: number, top: number, bottom: number): void {
    this.#boundarySegment(left, top, right, top);
    this.#boundarySegment(right, top, right, bottom);
    this.#boundarySegment(right, bottom, left, bottom);
    this.#boundarySegment(left, bottom, left, top);
  }

  #boundarySegment(ax: number, ay: number, bx: number, by: number): void {
    const dx = bx - ax,
      dy = by - ay,
      length = dx * dx + dy * dy;
    const t =
      length > 0
        ? Math.max(
            0,
            Math.min(1, ((this.#pin.anchorX - ax) * dx + (this.#pin.anchorY - ay) * dy) / length),
          )
        : 0;
    const x = ax + t * dx,
      y = ay + t * dy;
    if (!this.#valid(x, y)) {
      return;
    }
    const distance = (x - this.#pin.anchorX) ** 2 + (y - this.#pin.anchorY) ** 2;
    let slot = 0;
    while (slot < this.#boundaryCount && this.#boundaryDistances[slot]! <= distance) {
      slot++;
    }
    if (slot >= 22) {
      return;
    }
    for (let i = Math.min(this.#boundaryCount, 21); i > slot; i--) {
      this.#boundaryDistances[i] = this.#boundaryDistances[i - 1]!;
      this.#candidates[(this.#radialCount + i) * 2] =
        this.#candidates[(this.#radialCount + i - 1) * 2]!;
      this.#candidates[(this.#radialCount + i) * 2 + 1] =
        this.#candidates[(this.#radialCount + i - 1) * 2 + 1]!;
    }
    this.#boundaryDistances[slot] = distance;
    this.#candidates[(this.#radialCount + slot) * 2] = x;
    this.#candidates[(this.#radialCount + slot) * 2 + 1] = y;
    this.#boundaryCount = Math.min(22, this.#boundaryCount + 1);
  }

  #cost(x: number, y: number, p: Readonly<AnnotationParameters>): number {
    const dx = x - this.#pin.anchorX,
      dy = y - this.#pin.anchorY,
      distance = Math.hypot(dx, dy);
    const length =
      distance > EPSILON
        ? Math.max(0, distance - this.#buttonRadius(dx / distance, dy / distance))
        : 0;
    let coverage = 0;
    for (let row = -1; row <= 1; row++) {
      for (let column = -1; column <= 1; column++) {
        const px = x + (column * this.#pin.width) / 2,
          py = y + (row * this.#pin.height) / 2;
        let covered = 0;
        for (let i = 0; i < this.#coverageCount; i++) {
          const shape = this.#coverage[i]!;
          if (
            shape.count === 0 ||
            px < shape.left - p.coveragePadding - 4 ||
            px > shape.right + p.coveragePadding + 4 ||
            py < shape.top - p.coveragePadding - 4 ||
            py > shape.bottom + p.coveragePadding + 4
          ) {
            continue;
          }
          let nearest = Infinity;
          for (let edge = 0; edge < shape.count * 3; edge += 3) {
            nearest = Math.min(
              nearest,
              shape.edges[edge]! * px + shape.edges[edge + 1]! * py + shape.edges[edge + 2]!,
            );
          }
          const t = Math.max(0, Math.min(1, (nearest + p.coveragePadding + 4) / 8));
          covered = Math.max(covered, t * t * (3 - 2 * t));
          if (covered === 1) {
            break;
          }
        }
        coverage += covered;
      }
    }
    // Crossings are a small cost, never an instruction to choose an arbitrarily long line.
    let crossings = 0;
    const reach =
      distance > EPSILON
        ? Math.max(0, 1 - this.#buttonRadius(dx / distance, dy / distance) / distance)
        : 0;
    const ex = this.#pin.anchorX + dx * reach,
      ey = this.#pin.anchorY + dy * reach;
    for (let i = 0; i < this.#leaders.length; i += 4) {
      const ax = this.#leaders[i]!,
        ay = this.#leaders[i + 1]!,
        bx = this.#leaders[i + 2]!,
        by = this.#leaders[i + 3]!;
      const a =
        (ex - this.#pin.anchorX) * (ay - this.#pin.anchorY) -
        (ey - this.#pin.anchorY) * (ax - this.#pin.anchorX);
      const b =
        (ex - this.#pin.anchorX) * (by - this.#pin.anchorY) -
        (ey - this.#pin.anchorY) * (bx - this.#pin.anchorX);
      const c = (bx - ax) * (this.#pin.anchorY - ay) - (by - ay) * (this.#pin.anchorX - ax);
      const d = (bx - ax) * (ey - ay) - (by - ay) * (ex - ax);
      if (a * b < -EPSILON && c * d < -EPSILON) {
        crossings++;
      }
    }
    const angular =
      distance > EPSILON ? (1 - (dx * this.#outX + dy * this.#outY) / distance) / 2 : 0.5;
    return (
      ((length - p.stemLength) / p.maxStemLength) ** 2 +
      p.radialBias * angular +
      coverage / 9 +
      0.1 * crossings
    );
  }
}
