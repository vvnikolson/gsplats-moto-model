import type { Point3 } from '@/math/geometry';

/** Orbit height limits, in radians measured down from the up axis. */
export interface PolarLimits {
  readonly minPolarAngle: number;
  readonly maxPolarAngle: number;
}

/** Radius and two spherical angles in radians. */
export interface OrbitCoordinates {
  radius: number;
  phi: number;
  theta: number;
}

/** Camera offset around a look-at point. Angles are in radians. */
export interface FlightPose {
  readonly target: Point3;
  readonly orbit: OrbitCoordinates;
}

/** Caller-owned output. Sampling updates these values without replacing its vectors. */
export interface FlightSample extends FlightPose {
  /** Look-at speed in world units per second. */
  readonly targetVelocity: Point3;
  /** World units per second. */
  radialVelocity: number;
  /** Radians per second. */
  polarVelocity: number;
  /** Radians per second. */
  azimuthVelocity: number;
}

/** Allocates a sample once; each camera keeps its own output buffer. */
export function createFlightSample(): FlightSample {
  return {
    target: { x: 0, y: 0, z: 0 },
    orbit: { radius: 1, phi: 0, theta: 0 },
    targetVelocity: { x: 0, y: 0, z: 0 },
    radialVelocity: 0,
    polarVelocity: 0,
    azimuthVelocity: 0,
  };
}

/** Fixed inputs for one transition; the constructor snapshots all coordinates. */
export interface CameraFlightOptions {
  readonly from: FlightSample;
  readonly to: FlightPose;
  readonly durationMs: number;
  readonly arcHeight: number;
  readonly limits: PolarLimits;
}

/** One cubic with the supplied starting speed and a resting endpoint. */
interface Track {
  readonly from: number;
  readonly to: number;
  readonly velocity: number;
  readonly duration: number;
}

/** Pure trajectory math. It has no clock, camera, DOM, or mutable playback state. */
export class CameraFlight {
  readonly durationMs: number;
  #targetTracks: readonly [Track, Track, Track];
  #radiusTrack: Track;
  #polarTrack: Track;
  #azimuthTrack: Track;
  #arcHeight: number;

  constructor(options: CameraFlightOptions) {
    this.durationMs = options.durationMs;
    this.#arcHeight = options.arcHeight;
    const { from, to, limits } = options;
    const duration = options.durationMs / 1000;
    // Unwrap once. Mixing wrapped angles during playback can add a full turn.
    const delta =
      (((to.orbit.theta - from.orbit.theta) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const theta = from.orbit.theta + (delta > Math.PI ? delta - 2 * Math.PI : delta);
    this.#targetTracks = [
      track(from.target.x, to.target.x, from.targetVelocity.x, duration),
      track(from.target.y, to.target.y, from.targetVelocity.y, duration),
      track(from.target.z, to.target.z, from.targetVelocity.z, duration),
    ];
    this.#radiusTrack = track(
      from.orbit.radius,
      to.orbit.radius,
      from.radialVelocity,
      duration,
      1e-6,
    );
    this.#polarTrack = track(
      from.orbit.phi,
      to.orbit.phi,
      from.polarVelocity,
      duration,
      limits.minPolarAngle,
      limits.maxPolarAngle,
    );
    this.#azimuthTrack = track(from.orbit.theta, theta, from.azimuthVelocity, duration);
  }

  /** Writes into caller-owned output. Elapsed time makes playback independent of frame rate. */
  sample<T extends FlightSample>(elapsedMs: number, output: T): T {
    const seconds = Math.max(0, elapsedMs) / 1000;
    const u = Math.min(1, Math.max(0, elapsedMs / this.durationMs));
    // This bump and its speed are zero at both ends, including after retargeting.
    const bump = 16 * u * u * (1 - u) * (1 - u);
    const bumpSpeed = (32 * u * (1 - u) * (1 - 2 * u)) / (this.durationMs / 1000);
    output.target.x = positionAt(this.#targetTracks[0], seconds);
    output.target.y = positionAt(this.#targetTracks[1], seconds);
    output.target.z = positionAt(this.#targetTracks[2], seconds);
    output.targetVelocity.x = speedAt(this.#targetTracks[0], seconds);
    output.targetVelocity.y = speedAt(this.#targetTracks[1], seconds);
    output.targetVelocity.z = speedAt(this.#targetTracks[2], seconds);
    output.orbit.radius = positionAt(this.#radiusTrack, seconds) + this.#arcHeight * bump;
    output.orbit.phi = positionAt(this.#polarTrack, seconds);
    output.orbit.theta = positionAt(this.#azimuthTrack, seconds);
    output.radialVelocity = speedAt(this.#radiusTrack, seconds) + this.#arcHeight * bumpSpeed;
    output.polarVelocity = speedAt(this.#polarTrack, seconds);
    output.azimuthVelocity = speedAt(this.#azimuthTrack, seconds);
    return output;
  }
}

function track(
  from: number,
  to: number,
  velocity: number,
  duration: number,
  lower = -Infinity,
  upper = Infinity,
): Track {
  // A cubic stays inside its four control points. Shorten this axis's travel
  // until its starting tangent fits too; keep the speed instead of clamping it.
  const room = velocity > 0 ? upper - from : from - lower;
  const boundedDuration =
    velocity === 0 ? duration : Math.min(duration, (2.97 * room) / Math.abs(velocity));
  return { from, to, velocity, duration: boundedDuration };
}

function positionAt(value: Track, seconds: number): number {
  const { from, to, velocity, duration } = value;
  if (seconds >= duration) {
    return to;
  }
  const u = seconds / duration;
  return from + (to - from) * u * u * (3 - 2 * u) + velocity * duration * u * (1 - u) * (1 - u);
}

function speedAt(value: Track, seconds: number): number {
  const { from, to, velocity, duration } = value;
  if (seconds >= duration) {
    return 0;
  }
  const u = seconds / duration;
  return ((to - from) * 6 * u * (1 - u)) / duration + velocity * (1 - u) * (1 - 3 * u);
}
