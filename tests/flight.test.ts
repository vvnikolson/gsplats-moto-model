import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Spherical, Vector3 } from 'three/webgpu';
import { CameraFlight, type FlightPose, type FlightSample } from '../src/viewer/CameraFlight.ts';

const limits = { minPolarAngle: Math.PI / 3, maxPolarAngle: (2 * Math.PI) / 3 };

function still(theta = 0): FlightSample {
  return {
    target: new Vector3(),
    orbit: new Spherical(3, Math.PI / 2, theta),
    targetVelocity: new Vector3(),
    radialVelocity: 0,
    polarVelocity: 0,
    azimuthVelocity: 0,
  };
}

function position(pose: FlightPose): Vector3 {
  return new Vector3().setFromSpherical(pose.orbit).add(pose.target);
}

function close(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
}

test('one flight reaches the same exact resting pose at every playback rate', () => {
  const to = { target: new Vector3(1, 0.2, -1), orbit: new Spherical(0.5, 1.2, 2) };
  const flight = new CameraFlight({ from: still(), to, durationMs: 1200, arcHeight: 1, limits });
  for (const fps of [30, 60, 144]) {
    for (let elapsed = 0; elapsed < 1200; elapsed += 1000 / fps) {
      const sample = flight.sample(elapsed);
      assert.ok(sample.orbit.radius > 0);
      assert.ok(
        sample.orbit.phi >= limits.minPolarAngle && sample.orbit.phi <= limits.maxPolarAngle,
      );
    }
    const end = flight.sample(1200);
    assert.ok(position(end).distanceTo(position(to)) < 1e-12);
    assert.deepEqual([end.radialVelocity, end.polarVelocity, end.azimuthVelocity], [0, 0, 0]);
    assert.equal(end.targetVelocity.length(), 0);
  }
});

test('retargeting preserves look-at speed and camera speed, including the radial arc', () => {
  const first = new CameraFlight({
    from: still(),
    to: { target: new Vector3(1, 0, 2), orbit: new Spherical(0.3, 1.1, 2.8) },
    durationMs: 1200,
    arcHeight: 1.5,
    limits,
  });
  for (const elapsed of [200, 600, 1000, 1199]) {
    const from = first.sample(elapsed);
    const second = new CameraFlight({
      from,
      to: { target: new Vector3(-1, 0.3, 0), orbit: new Spherical(0.2, 2, -2) },
      durationMs: 1200,
      arcHeight: 0.8,
      limits,
    });
    const start = second.sample(0);
    assert.ok(position(from).distanceTo(position(start)) < 1e-12);
    assert.ok(start.targetVelocity.distanceTo(from.targetVelocity) < 1e-12);
    close(start.radialVelocity, from.radialVelocity);
    close(start.polarVelocity, from.polarVelocity);
    close(start.azimuthVelocity, from.azimuthVelocity);
    const dtMs = 0.001;
    const incoming = position(first.sample(elapsed)).sub(position(first.sample(elapsed - dtMs)));
    const outgoing = position(second.sample(dtMs)).sub(position(start));
    assert.ok(incoming.sub(outgoing).length() / (dtMs / 1000) < 0.001);
  }
});

test('large incoming speeds remain inside the polar band with a positive radius', () => {
  for (const sign of [-1, 1]) {
    const from = { ...still(), polarVelocity: sign * 100, radialVelocity: -100 };
    const flight = new CameraFlight({
      from,
      to: { target: new Vector3(), orbit: new Spherical(0.01, sign > 0 ? 1.1 : 2, 0) },
      durationMs: 1200,
      arcHeight: 0,
      limits,
    });
    close(flight.sample(0).polarVelocity, sign * 100);
    for (let elapsed = 0; elapsed <= 1200; elapsed += 0.5) {
      const sample = flight.sample(elapsed);
      assert.ok(sample.orbit.radius > 0);
      assert.ok(
        sample.orbit.phi >= limits.minPolarAngle && sample.orbit.phi <= limits.maxPolarAngle,
      );
    }
  }
});

test('azimuth crosses the wrap by the short route and chooses positive at a half turn', () => {
  const from = still((179 * Math.PI) / 180);
  const flight = new CameraFlight({
    from,
    to: { target: new Vector3(), orbit: new Spherical(3, Math.PI / 2, (-179 * Math.PI) / 180) },
    durationMs: 1200,
    arcHeight: 0,
    limits,
  });
  close(flight.sample(600).orbit.theta, Math.PI);
  const opposite = new CameraFlight({
    from: still(),
    to: { target: new Vector3(), orbit: new Spherical(3, Math.PI / 2, -Math.PI) },
    durationMs: 1200,
    arcHeight: 1,
    limits,
  });
  close(opposite.sample(600).orbit.theta, Math.PI / 2);
});
