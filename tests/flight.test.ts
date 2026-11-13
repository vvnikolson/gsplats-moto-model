import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Point3 } from '../src/math/geometry.ts';
import {
  CameraFlight,
  createFlightSample,
  type FlightPose,
  type FlightSample,
} from '../src/math/camera-flight.ts';

const limits = { minPolarAngle: Math.PI / 3, maxPolarAngle: (2 * Math.PI) / 3 };

function still(theta = 0): FlightSample {
  return {
    target: point(),
    orbit: orbitCoordinates(3, Math.PI / 2, theta),
    targetVelocity: point(),
    radialVelocity: 0,
    polarVelocity: 0,
    azimuthVelocity: 0,
  };
}

function point(x = 0, y = 0, z = 0): Point3 {
  return { x, y, z };
}

function orbitCoordinates(radius: number, phi: number, theta: number) {
  return { radius, phi, theta };
}

function position(pose: FlightPose): Point3 {
  const { radius, phi, theta } = pose.orbit;
  return point(
    pose.target.x + radius * Math.sin(phi) * Math.sin(theta),
    pose.target.y + radius * Math.cos(phi),
    pose.target.z + radius * Math.sin(phi) * Math.cos(theta),
  );
}

function subtract(a: Point3, b: Point3): Point3 {
  return point(a.x - b.x, a.y - b.y, a.z - b.z);
}

function length(a: Point3): number {
  return Math.hypot(a.x, a.y, a.z);
}

function distance(a: Point3, b: Point3): number {
  return length(subtract(a, b));
}

function close(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
}

void test('one flight reaches the same exact resting pose at every playback rate', () => {
  const to = { target: point(1, 0.2, -1), orbit: orbitCoordinates(0.5, 1.2, 2) };
  const flight = new CameraFlight({ from: still(), to, durationMs: 1200, arcHeight: 1, limits });
  for (const fps of [30, 60, 144]) {
    for (let elapsed = 0; elapsed < 1200; elapsed += 1000 / fps) {
      const sample = flight.sample(elapsed, createFlightSample());
      assert.ok(sample.orbit.radius > 0);
      assert.ok(
        sample.orbit.phi >= limits.minPolarAngle && sample.orbit.phi <= limits.maxPolarAngle,
      );
    }
    const end = flight.sample(1200, createFlightSample());
    assert.ok(distance(position(end), position(to)) < 1e-12);
    assert.deepEqual([end.radialVelocity, end.polarVelocity, end.azimuthVelocity], [0, 0, 0]);
    assert.equal(length(end.targetVelocity), 0);
  }
});

void test('retargeting preserves look-at speed and camera speed, including the radial arc', () => {
  const first = new CameraFlight({
    from: still(),
    to: { target: point(1, 0, 2), orbit: orbitCoordinates(0.3, 1.1, 2.8) },
    durationMs: 1200,
    arcHeight: 1.5,
    limits,
  });
  for (const elapsed of [200, 600, 1000, 1199]) {
    const from = first.sample(elapsed, createFlightSample());
    const second = new CameraFlight({
      from,
      to: { target: point(-1, 0.3, 0), orbit: orbitCoordinates(0.2, 2, -2) },
      durationMs: 1200,
      arcHeight: 0.8,
      limits,
    });
    const start = second.sample(0, createFlightSample());
    assert.ok(distance(position(from), position(start)) < 1e-12);
    assert.ok(distance(start.targetVelocity, from.targetVelocity) < 1e-12);
    close(start.radialVelocity, from.radialVelocity);
    close(start.polarVelocity, from.polarVelocity);
    close(start.azimuthVelocity, from.azimuthVelocity);
    const dtMs = 0.001;
    const incoming = subtract(
      position(first.sample(elapsed, createFlightSample())),
      position(first.sample(elapsed - dtMs, createFlightSample())),
    );
    const outgoing = subtract(position(second.sample(dtMs, createFlightSample())), position(start));
    assert.ok(distance(incoming, outgoing) / (dtMs / 1000) < 0.001);
  }
});

void test('large incoming speeds remain inside the polar band with a positive radius', () => {
  for (const sign of [-1, 1]) {
    const from = { ...still(), polarVelocity: sign * 100, radialVelocity: -100 };
    const flight = new CameraFlight({
      from,
      to: { target: point(), orbit: orbitCoordinates(0.01, sign > 0 ? 1.1 : 2, 0) },
      durationMs: 1200,
      arcHeight: 0,
      limits,
    });
    close(flight.sample(0, createFlightSample()).polarVelocity, sign * 100);
    for (let elapsed = 0; elapsed <= 1200; elapsed += 0.5) {
      const sample = flight.sample(elapsed, createFlightSample());
      assert.ok(sample.orbit.radius > 0);
      assert.ok(
        sample.orbit.phi >= limits.minPolarAngle && sample.orbit.phi <= limits.maxPolarAngle,
      );
    }
  }
});

void test('azimuth crosses the wrap by the short route and chooses positive at a half turn', () => {
  const from = still((179 * Math.PI) / 180);
  const flight = new CameraFlight({
    from,
    to: { target: point(), orbit: orbitCoordinates(3, Math.PI / 2, (-179 * Math.PI) / 180) },
    durationMs: 1200,
    arcHeight: 0,
    limits,
  });
  close(flight.sample(600, createFlightSample()).orbit.theta, Math.PI);
  const opposite = new CameraFlight({
    from: still(),
    to: { target: point(), orbit: orbitCoordinates(3, Math.PI / 2, -Math.PI) },
    durationMs: 1200,
    arcHeight: 1,
    limits,
  });
  close(opposite.sample(600, createFlightSample()).orbit.theta, Math.PI / 2);
});

void test('sampling reuses caller-owned vectors and leaves other output buffers untouched', () => {
  const from = still();
  const flight = new CameraFlight({
    from,
    to: { target: point(1, 0.2, -1), orbit: orbitCoordinates(0.5, 1.2, 2) },
    durationMs: 1200,
    arcHeight: 1,
    limits,
  });
  const output = createFlightSample();
  const { target, orbit, targetVelocity } = output;
  const saved = flight.sample(400, createFlightSample());
  const expected = structuredClone(saved);
  for (let elapsed = 0; elapsed <= 1200; elapsed += 10) {
    assert.equal(flight.sample(elapsed, output), output);
    assert.equal(output.target, target);
    assert.equal(output.orbit, orbit);
    assert.equal(output.targetVelocity, targetVelocity);
  }
  assert.deepEqual(structuredClone(saved), expected);

  // Construction snapshots the input, so the same buffer can later be used for output.
  flight.sample(600, from);
  const start = flight.sample(0, output);
  assert.equal(length(start.target) ** 2, 0);
  close(start.orbit.radius, 3);
  close(start.orbit.theta, 0);
});
