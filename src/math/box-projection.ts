import type { Bounds3 } from '@/math/geometry';
import { clipPolygon, convexHull, type Point2 } from '@/math/polygon';

/** Reuses numeric scratch storage while projecting independent boxes through column-major matrices. */
export class BoxCoverageProjector {
  readonly #corners = new Float64Array(24);

  /** Clips the projected hull to the unit viewport, including near/far plane intersections. */
  project(
    box: Bounds3,
    modelView: ArrayLike<number>,
    projection: ArrayLike<number>,
    near: number,
    far: number,
  ): Point2[] {
    const corners = this.#corners;
    const projected: Point2[] = [];
    const project = (x: number, y: number, z: number): void => {
      const w = projection[3]! * x + projection[7]! * y + projection[11]! * z + projection[15]!;
      if (w <= 0) {
        return;
      }
      const u =
        ((projection[0]! * x + projection[4]! * y + projection[8]! * z + projection[12]!) / w + 1) /
        2;
      const v =
        (1 - (projection[1]! * x + projection[5]! * y + projection[9]! * z + projection[13]!) / w) /
        2;
      if (Number.isFinite(u) && Number.isFinite(v)) {
        projected.push({ x: u, y: v });
      }
    };
    for (let corner = 0; corner < 8; corner++) {
      const x = corner & 1 ? box.max.x : box.min.x;
      const y = corner & 2 ? box.max.y : box.min.y;
      const z = corner & 4 ? box.max.z : box.min.z;
      const w = 1 / (modelView[3]! * x + modelView[7]! * y + modelView[11]! * z + modelView[15]!);
      const vx = (modelView[0]! * x + modelView[4]! * y + modelView[8]! * z + modelView[12]!) * w;
      const vy = (modelView[1]! * x + modelView[5]! * y + modelView[9]! * z + modelView[13]!) * w;
      const vz = (modelView[2]! * x + modelView[6]! * y + modelView[10]! * z + modelView[14]!) * w;
      corners[corner * 3] = vx;
      corners[corner * 3 + 1] = vy;
      corners[corner * 3 + 2] = vz;
      if (-vz >= near && -vz <= far) {
        project(vx, vy, vz);
      }
    }
    // Corners alone lose boxes crossing near/far. Include every edge-plane intersection.
    for (let corner = 0; corner < 8; corner++) {
      for (const bit of [1, 2, 4]) {
        if (corner & bit) {
          continue;
        }
        const a = corner * 3,
          b = (corner | bit) * 3;
        const ax = corners[a]!,
          ay = corners[a + 1]!,
          az = corners[a + 2]!;
        const bx = corners[b]!,
          by = corners[b + 1]!,
          bz = corners[b + 2]!;
        for (const plane of [near, far]) {
          if ((-az < plane && -bz > plane) || (-az > plane && -bz < plane)) {
            const t = (-plane - az) / (bz - az);
            project(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t);
          }
        }
      }
    }
    return clipPolygon(convexHull(projected), { left: 0, top: 0, right: 1, bottom: 1 });
  }
}
