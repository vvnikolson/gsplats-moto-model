import type { Point2, Rectangle } from '@/math/polygon';

export const PIN_CORNER_RADIUS = 2;
const MARGIN = 12;
const GAP = 8;
const MIN_STEM_LENGTH = 8;
const EPSILON = 1e-6;

/** Layout bounds and obstacles in the same units as pin geometry. */
export interface SpatialPinViewport {
  readonly width: number;
  readonly height: number;
  readonly obstacles: readonly Rectangle[];
}

/** Fixed placement policy for one pass; lengths use the viewport units. */
export interface PinSolverParameters {
  /** Preferred visible leader length. */
  readonly stemLength: number;
  /** Hard limit to the scaled label edge. */
  readonly maxStemLength: number;
  /** Soft coverage expansion. */
  readonly coveragePadding: number;
  /** Relative improvement required to displace a valid slot, in [0, 0.9]. */
  readonly stickiness: number;
  /** Weight of the outward direction preference, in [0, 1]. */
  readonly radialBias: number;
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
  readonly edges: Float64Array;
  readonly count: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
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

/** Borrows fixed inputs for one pass. Reservations and search buffers belong to this instance. */
export class SpatialPinLayout {
  readonly #parameters: Readonly<PinSolverParameters>;
  readonly #viewport: SpatialPinViewport;
  readonly #polygons: readonly (readonly Point2[])[];
  readonly #coverage: readonly CoverageEdges[];
  #occupied: number[] = [];
  #leaders: number[] = [];
  // 14 directions × 3 radii, plus 22 nearest boundary points; two coordinates each.
  #candidates = new Float64Array(128);
  #boundaryDistances = new Float64Array(22);
  #boundaryCount = 0;
  #radialCount = 0;

  /**
   * Prepares coverage once; all methods are ready on return.
   * Polygons are counterclockwise and normalized to the viewport; callers must keep inputs unchanged.
   */
  constructor(
    viewport: SpatialPinViewport,
    polygons: readonly (readonly Point2[])[],
    parameters: Readonly<PinSolverParameters>,
  ) {
    this.#viewport = viewport;
    this.#polygons = polygons;
    this.#parameters = parameters;
    this.#coverage = polygons.map((polygon) => {
      const shape = {
        edges: new Float64Array(polygon.length * 3),
        count: 0,
        left: Infinity,
        right: -Infinity,
        top: Infinity,
        bottom: -Infinity,
      };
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
      return shape;
    });
  }

  /** Finds a local offset. A retained offset only changes after a material improvement. */
  find(pin: SpatialPinGeometry, center: Point2 | null, retained: Point2 | null): Point2 | null {
    const p = this.#parameters;
    let outX = pin.anchorX - (center?.x ?? 0.5) * this.#viewport.width;
    let outY = pin.anchorY - (center?.y ?? 0.5) * this.#viewport.height;
    let outLength = Math.hypot(outX, outY);
    // Near the center, tiny projection changes must not flip the preferred direction.
    if (outLength < 1) {
      outX = retained?.x ?? 0;
      outY = retained?.y ?? -1;
      outLength = Math.hypot(outX, outY);
    }
    if (outLength < EPSILON) {
      outX = 0;
      outY = -1;
      outLength = 1;
    }
    outX /= outLength;
    outY /= outLength;
    // Search buffers are reused for each pin; only reserve() changes occupied space.
    this.#radialCount = 0;
    this.#boundaryCount = 0;
    this.#boundaryDistances.fill(Infinity);
    const outward = Math.atan2(outY, outX);
    for (let direction = 0; direction < 14; direction++) {
      const angle =
        direction === 0 && retained && Math.hypot(retained.x, retained.y) > EPSILON
          ? Math.atan2(retained.y, retained.x)
          : direction < 2
            ? outward
            : outward + ((direction - 2) * Math.PI) / 6;
      const dx = Math.cos(angle),
        dy = Math.sin(angle);
      const radius = this.#buttonRadius(pin, dx, dy);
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
      pin,
      MARGIN + pin.width / 2,
      this.#viewport.width - MARGIN - pin.width / 2,
      MARGIN + pin.height / 2,
      this.#viewport.height - MARGIN - pin.height / 2,
    );
    for (const obstacle of this.#viewport.obstacles) {
      this.#boundaryBox(
        pin,
        obstacle.left - pin.width / 2 - GAP,
        obstacle.right + pin.width / 2 + GAP,
        obstacle.top - pin.height / 2 - GAP,
        obstacle.bottom + pin.height / 2 + GAP,
      );
    }
    for (let index = 0; index < this.#occupied.length; index += 4) {
      this.#boundaryBox(
        pin,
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
          pin,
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
      retained && this.#valid(pin, pin.anchorX + retained.x, pin.anchorY + retained.y)
        ? this.#cost(pin, pin.anchorX + retained.x, pin.anchorY + retained.y, outX, outY)
        : Infinity;
    for (let index = 0; index < this.#radialCount + this.#boundaryCount; index++) {
      const x = this.#candidates[index * 2]!,
        y = this.#candidates[index * 2 + 1]!;
      if (!this.#valid(pin, x, y)) {
        continue;
      }
      const cost = this.#cost(pin, x, y, outX, outY);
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
    const distance = Math.hypot(offset.x, offset.y);
    if (distance < EPSILON) {
      return this.isValid(pin, offset) ? offset : null;
    }
    const radius = this.#buttonRadius(pin, offset.x / distance, offset.y / distance);
    const reach = Math.min(distance, radius + this.#parameters.maxStemLength);
    const next = { x: (offset.x * reach) / distance, y: (offset.y * reach) / distance };
    return this.canMove(pin, offset, next) ? next : null;
  }

  /** Checks slot bounds, reserved space and visible leader length. */
  isValid(pin: SpatialPinGeometry, offset: Point2): boolean {
    return this.#valid(pin, pin.anchorX + offset.x, pin.anchorY + offset.y);
  }

  /** Endpoints alone are insufficient: a straight transition may cut through a panel. */
  canMove(pin: SpatialPinGeometry, from: Point2, to: Point2): boolean {
    if (
      !this.#hardFree(pin, pin.anchorX + from.x, pin.anchorY + from.y) ||
      !this.#valid(pin, pin.anchorX + to.x, pin.anchorY + to.y)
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

  /** Relative endpoint at the rounded button edge, including its optical scale. */
  leader(pin: SpatialPinGeometry, offset: Point2): Point2 {
    const distance = Math.hypot(offset.x, offset.y);
    if (distance <= EPSILON) {
      return { x: 0, y: 0 };
    }
    const t = Math.max(
      0,
      1 - this.#buttonRadius(pin, offset.x / distance, offset.y / distance) / distance,
    );
    return { x: offset.x * t, y: offset.y * t };
  }

  #buttonRadius(pin: SpatialPinGeometry, dx: number, dy: number): number {
    const halfWidth = (pin.width * pin.scale) / 2;
    const halfHeight = (pin.height * pin.scale) / 2;
    const x = Math.abs(dx),
      y = Math.abs(dy);
    const boxRadius = Math.min(
      x < EPSILON ? Infinity : halfWidth / x,
      y < EPSILON ? Infinity : halfHeight / y,
    );
    const corner = Math.min(PIN_CORNER_RADIUS * pin.scale, halfWidth, halfHeight);
    const cx = halfWidth - corner,
      cy = halfHeight - corner;
    if (x * boxRadius <= cx || y * boxRadius <= cy) {
      return boxRadius;
    }
    // The ray exits a rounded corner, not the rectangle's empty corner pixel.
    const dot = x * cx + y * cy;
    return dot + Math.sqrt(Math.max(0, dot * dot - cx * cx - cy * cy + corner * corner));
  }

  #hardFree(pin: SpatialPinGeometry, x: number, y: number): boolean {
    const { width, height } = pin;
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

  #valid(pin: SpatialPinGeometry, x: number, y: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !this.#hardFree(pin, x, y)) {
      return false;
    }
    const dx = x - pin.anchorX,
      dy = y - pin.anchorY,
      distance = Math.hypot(dx, dy);
    if (distance < EPSILON) {
      return false;
    }
    const length = distance - this.#buttonRadius(pin, dx / distance, dy / distance);
    return (
      length >= MIN_STEM_LENGTH - EPSILON && length <= this.#parameters.maxStemLength + EPSILON
    );
  }

  #boundaryBox(
    pin: SpatialPinGeometry,
    left: number,
    right: number,
    top: number,
    bottom: number,
  ): void {
    this.#boundarySegment(pin, left, top, right, top);
    this.#boundarySegment(pin, right, top, right, bottom);
    this.#boundarySegment(pin, right, bottom, left, bottom);
    this.#boundarySegment(pin, left, bottom, left, top);
  }

  #boundarySegment(pin: SpatialPinGeometry, ax: number, ay: number, bx: number, by: number): void {
    const dx = bx - ax,
      dy = by - ay,
      length = dx * dx + dy * dy;
    const t =
      length > 0
        ? Math.max(0, Math.min(1, ((pin.anchorX - ax) * dx + (pin.anchorY - ay) * dy) / length))
        : 0;
    const x = ax + t * dx,
      y = ay + t * dy;
    if (!this.#valid(pin, x, y)) {
      return;
    }
    const distance = (x - pin.anchorX) ** 2 + (y - pin.anchorY) ** 2;
    // Keep only the nearest boundary points within the fixed search budget.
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

  #cost(pin: SpatialPinGeometry, x: number, y: number, outX: number, outY: number): number {
    const p = this.#parameters;
    const dx = x - pin.anchorX,
      dy = y - pin.anchorY,
      distance = Math.hypot(dx, dy);
    const length =
      distance > EPSILON
        ? Math.max(0, distance - this.#buttonRadius(pin, dx / distance, dy / distance))
        : 0;
    let coverage = 0;
    // Sample a 3×3 grid. Model coverage is a soft cost, unlike reserved slots and obstacles.
    for (let row = -1; row <= 1; row++) {
      for (let column = -1; column <= 1; column++) {
        const px = x + (column * pin.width) / 2,
          py = y + (row * pin.height) / 2;
        let covered = 0;
        for (let i = 0; i < this.#coverage.length; i++) {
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
        ? Math.max(0, 1 - this.#buttonRadius(pin, dx / distance, dy / distance) / distance)
        : 0;
    const ex = pin.anchorX + dx * reach,
      ey = pin.anchorY + dy * reach;
    for (let i = 0; i < this.#leaders.length; i += 4) {
      const ax = this.#leaders[i]!,
        ay = this.#leaders[i + 1]!,
        bx = this.#leaders[i + 2]!,
        by = this.#leaders[i + 3]!;
      const a = (ex - pin.anchorX) * (ay - pin.anchorY) - (ey - pin.anchorY) * (ax - pin.anchorX);
      const b = (ex - pin.anchorX) * (by - pin.anchorY) - (ey - pin.anchorY) * (bx - pin.anchorX);
      const c = (bx - ax) * (pin.anchorY - ay) - (by - ay) * (pin.anchorX - ax);
      const d = (bx - ax) * (ey - ay) - (by - ay) * (ex - ax);
      if (a * b < -EPSILON && c * d < -EPSILON) {
        crossings++;
      }
    }
    const angular = distance > EPSILON ? (1 - (dx * outX + dy * outY) / distance) / 2 : 0.5;
    return (
      ((length - p.stemLength) / p.maxStemLength) ** 2 +
      p.radialBias * angular +
      coverage / 9 +
      0.1 * crossings
    );
  }
}
