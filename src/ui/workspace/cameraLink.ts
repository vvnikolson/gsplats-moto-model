import type { CameraPose, CameraView } from '../../engine/contracts.ts';

/** The committed orbit and actual position shown in the HUD. */
export type CameraCoordinates = Pick<CameraView, 'cameraPose' | 'cameraPosition'>;

export function sameCameraPose(a: CameraPose, b: CameraPose): boolean {
  return (
    a.target.x === b.target.x &&
    a.target.y === b.target.y &&
    a.target.z === b.target.z &&
    a.azimuth === b.azimuth &&
    a.polar === b.polar &&
    a.distance === b.distance
  );
}

/** Decode six underscore-separated fields. The camera owner validates the pose. */
export function parseCameraPose(raw: string | null): CameraPose | undefined {
  if (raw === null) {
    return undefined;
  }
  const fields = raw.split('_');
  const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  if (fields.length !== 6 || !fields.every((field) => decimal.test(field))) {
    return undefined;
  }
  const [x, y, z, azimuth, polar, distance] = fields.map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return { target: { x, y, z }, azimuth, polar, distance };
}

/** Encode the orbit to three decimals using a URL-safe separator. */
export function formatCameraPose(pose: CameraPose): string {
  const { target, azimuth, polar, distance } = pose;
  // Keep the rounded polar angle below PI and the rounded distance above zero.
  const fields = [
    target.x,
    target.y,
    target.z,
    azimuth,
    Math.min(polar, 3.141),
    Math.max(distance, 0.001),
  ];
  return fields.map((value) => Number(value.toFixed(3))).join('_');
}

/** Coordinates come from the committed transform; the UI only rounds their text. */
export function cameraText(
  { cameraPose: pose, cameraPosition: position }: CameraCoordinates,
  distanceUnit: 'm' | 'world units',
): string {
  const xyz = (point: { readonly x: number; readonly y: number; readonly z: number }): string =>
    [point.x, point.y, point.z].map((value) => value.toFixed(3)).join(', ');
  return (
    `position: ${xyz(position)}\n` +
    `target:   ${xyz(pose.target)}\n` +
    `azimuth: ${pose.azimuth.toFixed(3)} rad · polar: ${pose.polar.toFixed(3)} rad\n` +
    `distance: ${pose.distance.toFixed(3)} ${distanceUnit}`
  );
}
