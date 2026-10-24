import { Spherical, Vector3 } from 'three/webgpu';
import type { CameraNavigationLimits } from './contracts.ts';

/** Camera offset around a look-at point. Angles are in radians. */
export interface FlightPose {
  readonly target: Vector3;
  readonly orbit: Spherical;
}

/** A pose and its speed, in world units or radians per second. */
export interface FlightSample extends FlightPose {
  readonly targetVelocity: Vector3;
  readonly radialVelocity: number;
  readonly polarVelocity: number;
  readonly azimuthVelocity: number;
}

/** Fixed inputs for one transition; the constructor snapshots all coordinates. */
export interface CameraFlightOptions {
  readonly from: FlightSample;
  readonly to: FlightPose;
  readonly durationMs: number;
  readonly arcHeight: number;
  readonly limits: CameraNavigationLimits;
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

  /** Evaluates from absolute elapsed time, so the result does not depend on frame rate. */
  sample(elapsedMs: number): FlightSample {
    const seconds = Math.max(0, elapsedMs) / 1000;
    const x = evaluate(this.#targetTracks[0], seconds);
    const y = evaluate(this.#targetTracks[1], seconds);
    const z = evaluate(this.#targetTracks[2], seconds);
    const [radius, radialVelocity] = evaluate(this.#radiusTrack, seconds);
    const [phi, polarVelocity] = evaluate(this.#polarTrack, seconds);
    const [theta, azimuthVelocity] = evaluate(this.#azimuthTrack, seconds);
    const u = Math.min(1, Math.max(0, elapsedMs / this.durationMs));
    // This bump and its speed are zero at both ends, including after retargeting.
    const bump = 16 * u * u * (1 - u) * (1 - u);
    const bumpSpeed = (32 * u * (1 - u) * (1 - 2 * u)) / (this.durationMs / 1000);
    return {
      target: new Vector3(x[0], y[0], z[0]),
      targetVelocity: new Vector3(x[1], y[1], z[1]),
      orbit: new Spherical(radius + this.#arcHeight * bump, phi, theta),
      radialVelocity: radialVelocity + this.#arcHeight * bumpSpeed,
      polarVelocity,
      azimuthVelocity,
    };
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

function evaluate(value: Track, seconds: number): readonly [number, number] {
  const { from, to, velocity, duration } = value;
  if (seconds >= duration) {
    return [to, 0];
  }
  const u = seconds / duration;
  const delta = to - from;
  return [
    from + delta * u * u * (3 - 2 * u) + velocity * duration * u * (1 - u) * (1 - u),
    (delta * 6 * u * (1 - u)) / duration + velocity * (1 - u) * (1 - 3 * u),
  ];
}
