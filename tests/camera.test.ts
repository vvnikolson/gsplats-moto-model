import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { MathUtils, Sphere, Spherical, Vector3 } from 'three/webgpu';
import { CameraRig, type CameraRigOptions } from '../src/engine/core/CameraRig.ts';
import type { PartFocusTarget } from '../src/engine/core/CameraRig.ts';
import { CanvasNavigation } from '../src/workspace/CanvasNavigation.ts';
import type { CameraPose } from '../src/engine/index.ts';

/** Browser surface only; camera motion runs through the real numeric navigation commands. */
class Surface extends EventTarget {
  readonly ownerDocument = new EventTarget();
  readonly style = { touchAction: '', cursor: '' };
  readonly clientWidth = 800;
  readonly clientHeight = 600;
  getRootNode() {
    return this.ownerDocument;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 800, height: 600 };
  }
  setPointerCapture() {}
  hasPointerCapture() {
    return false;
  }
  releasePointerCapture() {}
}

function createRig({
  element,
  ...options
}: CameraRigOptions & { element: HTMLElement }): CameraRig {
  const rig = new CameraRig(options);
  const input = new CanvasNavigation(element as HTMLCanvasElement, (command) =>
    rig.navigate(command),
  );
  const fit = rig.fitToSphere.bind(rig),
    dispose = rig.dispose.bind(rig);
  rig.fitToSphere = (bounds, initialPose) => {
    input.reset();
    return fit(bounds, initialPose);
  };
  rig.dispose = () => {
    input.dispose();
    dispose();
  };
  return rig;
}

function pointer(
  target: EventTarget,
  type: string,
  x: number,
  button = 0,
  pointerId = 1,
  pointerType = 'mouse',
) {
  const event = new Event(type);
  Object.assign(event, {
    clientX: x,
    clientY: 100,
    pageX: x,
    pageY: 100,
    pointerId,
    pointerType,
    button,
  });
  target.dispatchEvent(event);
}

function wheel(surface: Surface, deltaY: number): void {
  const event = new Event('wheel', { cancelable: true });
  Object.assign(event, { deltaY, deltaMode: 0, clientX: 100, clientY: 100 });
  surface.dispatchEvent(event);
}

for (const aspect of [0.25, 4 / 3, 4]) {
  void test(`framing contains the full sphere at aspect ${aspect}`, (t) => {
    const surface = new Surface();
    const rig = createRig({
      element: surface as unknown as HTMLElement,
      invalidate: () => {},
    });
    t.after(() => rig.dispose());
    rig.resize(aspect * 1000, 1000);
    const sphere = new Sphere(new Vector3(10, -3, 2), 2);
    rig.fitToSphere(sphere);
    rig.update(0);
    const camera = rig.camera;
    const distance = camera.position.distanceTo(sphere.center);
    const vertical = MathUtils.degToRad(camera.fov / 2);
    const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
    assert.ok(distance * Math.sin(Math.min(vertical, horizontal)) >= sphere.radius);
    assert.ok(camera.near < distance - sphere.radius);
    assert.ok(camera.far > distance + sphere.radius);
    assert.ok(
      camera
        .getWorldDirection(new Vector3())
        .distanceTo(sphere.center.clone().sub(camera.position).normalize()) < 1e-12,
    );
    assert.equal(rig.isInteractive, true);
    const position = camera.position.clone();
    for (let frame = 0; frame < 10; frame++) {
      assert.equal(rig.update(0), false);
    }
    assert.deepEqual(camera.position, position);
  });
}

for (const button of [0, 1, 2]) {
  void test(`framing cancels active input and residual inertia for mouse button ${button}`, (t) => {
    const surface = new Surface();
    let changes = 0;
    const rig = createRig({
      element: surface as unknown as HTMLElement,
      invalidate: () => changes++,
    });
    const freshSurface = new Surface();
    const fresh = createRig({
      element: freshSurface as unknown as HTMLElement,
      invalidate: () => {},
    });
    t.after(() => {
      rig.dispose();
      fresh.dispose();
    });
    rig.resize(800, 600);
    fresh.resize(800, 600);
    rig.fitToSphere(new Sphere(new Vector3(), 1));
    pointer(surface, 'pointerdown', 100, button);
    pointer(surface.ownerDocument, 'pointermove', 180, button);
    // Dolly responds to vertical movement.
    if (button === 1) {
      const event = new Event('pointermove');
      Object.assign(event, { clientX: 180, clientY: 180, pointerId: 1, pointerType: 'mouse' });
      surface.ownerDocument.dispatchEvent(event);
    }
    assert.equal(rig.isInteractive, false);

    const bounds = new Sphere(new Vector3(3, 1, -2), 2);
    rig.fitToSphere(bounds);
    fresh.fitToSphere(bounds);
    assert.equal(rig.isInteractive, true);
    assert.ok(rig.camera.position.distanceTo(fresh.camera.position) < 1e-12);
    const fittedChanges = changes;
    pointer(surface.ownerDocument, 'pointermove', 300, button);
    pointer(surface.ownerDocument, 'pointerup', 300, button);
    assert.equal(changes, fittedChanges, 'previous input listeners must be disconnected');

    // A reused pointer must start normally, without residual rotation or pan.
    for (const element of [surface, freshSurface]) {
      pointer(element, 'pointerdown', 100);
      pointer(element.ownerDocument, 'pointermove', 110);
      pointer(element.ownerDocument, 'pointerup', 110);
    }
    for (let frame = 0; frame < 400; frame++) {
      rig.update(0);
      fresh.update(0);
    }
    assert.equal(rig.isInteractive, true);
    assert.ok(rig.camera.position.distanceTo(fresh.camera.position) < 1e-12);
    const position = rig.camera.position.clone();
    rig.dispose();
    const disposedChanges = changes;
    pointer(surface, 'pointerdown', 100);
    pointer(surface.ownerDocument, 'pointermove', 300);
    assert.equal(changes, disposedChanges);
    assert.equal(rig.update(0), false);
    assert.deepEqual(rig.camera.position, position);
  });
}

void test('drag redraws are separate from interactivity changes', (t) => {
  const surface = new Surface();
  let invalidations = 0;
  const rig = createRig({
    element: surface as unknown as HTMLElement,
    invalidate: () => invalidations++,
  });
  t.after(() => rig.dispose());
  rig.resize(800, 600);
  rig.fitToSphere(new Sphere(new Vector3(), 1));
  invalidations = 0;
  pointer(surface, 'pointerdown', 100);
  assert.equal(invalidations, 0, 'a stationary press needs no redraw');
  assert.equal(rig.isInteractive, true);
  for (const x of [110, 120, 130]) {
    pointer(surface.ownerDocument, 'pointermove', x);
  }
  assert.equal(invalidations, 3);
  assert.equal(rig.isInteractive, false, 'movement suspends hover once');
  pointer(surface.ownerDocument, 'pointerup', 130);
  assert.equal(rig.isInteractive, false, 'input ending does not end inertia');
  for (let frame = 0; frame < 400; frame++) {
    rig.update(0);
  }
  assert.equal(rig.isInteractive, true);
});

void test('framing publishes one redraw after the final camera pose is ready', (t) => {
  const surface = new Surface();
  const freshSurface = new Surface();
  const fresh = createRig({
    element: freshSurface as unknown as HTMLElement,
    invalidate: () => {},
  });
  fresh.resize(800, 600);
  const bounds = new Sphere(new Vector3(4, -1, 2), 3);
  fresh.fitToSphere(bounds);
  const redraws: { position: Vector3; world: Vector3; interactive: boolean }[] = [];
  const rig = createRig({
    element: surface as unknown as HTMLElement,
    invalidate: () =>
      redraws.push({
        position: rig.camera.position.clone(),
        world: rig.camera.getWorldPosition(new Vector3()),
        interactive: rig.isInteractive,
      }),
  });
  t.after(() => {
    rig.dispose();
    fresh.dispose();
  });
  rig.resize(800, 600);
  rig.fitToSphere(bounds);
  assert.equal(redraws.length, 1);
  assert.equal(rig.isInteractive, true, 'fitting a still view must not suspend hover');
  assert.ok(redraws[0]!.position.distanceTo(fresh.camera.position) < 1e-12);

  pointer(surface, 'pointerdown', 100);
  pointer(surface.ownerDocument, 'pointermove', 180);
  redraws.length = 0;
  rig.fitToSphere(bounds);
  assert.equal(redraws.length, 1, 'internal update/reset events must stay inside the rig');
  assert.equal(rig.isInteractive, true, 'fitting a moving view restores hover once');
  assert.equal(redraws[0]!.interactive, true);
  assert.ok(redraws[0]!.position.distanceTo(fresh.camera.position) < 1e-12);
  assert.ok(redraws[0]!.world.distanceTo(fresh.camera.position) < 1e-12);
});

const sideLimits = { minPolarAngle: Math.PI / 3, maxPolarAngle: (2 * Math.PI) / 3 };

function focusTarget(
  center = new Vector3(1, 0, 0),
  direction: Vector3 | null = new Vector3(-1, 0.1, 0),
): PartFocusTarget {
  return { bounds: new Sphere(center, 0.2), direction, distanceFactor: 1 };
}

function flightSetup(t: TestContext) {
  const surface = new Surface();
  const rig = createRig({
    element: surface as unknown as HTMLElement,
    limits: sideLimits,
    invalidate: () => {},
  });
  t.after(() => rig.dispose());
  rig.resize(800, 600);
  rig.fitToSphere(new Sphere(new Vector3(), 2));
  return { rig, surface };
}

void test('focused navigation preserves flight, then resumes a held pinch and orbit', (t) => {
  const { rig, surface } = flightSetup(t);
  const { rig: control } = flightSetup(t);
  rig.setNavigationMode('focus-orbit');
  wheel(surface, 100);
  assert.equal(rig.needsUpdate, false, 'a focused view with no part ignores zoom');
  const first = focusTarget();
  const second = focusTarget(new Vector3(0, 0, 1));
  const third = focusTarget(new Vector3(-1, 0, 0));
  rig.focus(first);
  control.focus(first);
  rig.update(0);
  control.update(0);
  pointer(surface, 'pointerdown', 100, 0, 1, 'touch');
  for (const [time, goal] of [
    [300, second],
    [600, third],
  ] as const) {
    wheel(surface, 80);
    pointer(surface.ownerDocument, 'pointermove', 110 + time / 10, 0, 1, 'touch');
    rig.navigate({ type: 'pan', x: 0.05, y: 0 });
    rig.update(time);
    control.update(time);
    assert.deepEqual(rig.getPose(), control.getPose());
    assert.throws(() => rig.setPose(rig.getPose()), /focus-orbit/u);
    rig.focus(goal);
    control.focus(goal);
  }
  rig.update(616);
  control.update(616);
  rig.update(1816);
  control.update(1816);
  const arrived = rig.getPose();
  assert.deepEqual(arrived, control.getPose());
  assert.deepEqual(arrived.target, { x: -1, y: 0, z: 0 });
  pointer(surface, 'pointerdown', 250, 0, 2, 'touch');
  pointer(surface.ownerDocument, 'pointermove', 300, 0, 2, 'touch');
  rig.update(1832);
  const pinched = rig.getPose();
  assert.ok(pinched.distance < arrived.distance);
  assert.equal(pinched.azimuth, arrived.azimuth, 'the original touch still belongs to the pinch');
  assert.deepEqual(pinched.target, arrived.target);
  pointer(surface.ownerDocument, 'pointerup', 300, 0, 2, 'touch');
  pointer(surface.ownerDocument, 'pointermove', 200, 0, 1, 'touch');
  rig.update(1848);
  assert.notEqual(rig.getPose().azimuth, arrived.azimuth);
  for (let time = 1864; time < 10000 && rig.needsUpdate; time += 16) {
    rig.update(time);
  }
  assert.equal(rig.isInteractive, false, 'the original touch remains held after damping');
  assert.deepEqual(rig.getPose().target, arrived.target);
  pointer(surface.ownerDocument, 'pointerup', 200, 0, 1, 'touch');
  rig.update(10016);
  assert.equal(rig.isInteractive, true);
});

void test('mode changes discard pending motion and preserve an already reached part', (t) => {
  const { rig } = flightSetup(t);
  rig.focus(focusTarget());
  rig.update(0);
  rig.update(1200);
  rig.navigate({ type: 'orbit', x: 0.05, y: 0 });
  rig.update(1216);
  const before = rig.getPose();
  rig.navigate({ type: 'pan', x: 0.1, y: 0 });
  rig.setNavigationMode('focus-orbit');
  rig.navigate({ type: 'pan', x: 0.1, y: 0 });
  rig.update(1232);
  assert.deepEqual(rig.getPose(), before);
  assert.equal(rig.isFocused, true);
  rig.navigate({ type: 'orbit', x: 0.1, y: 0 });
  rig.clearFocus();
  rig.update(1248);
  assert.deepEqual(rig.getPose(), before, 'clearing the part discards queued focused orbit');
  rig.focus(focusTarget());
  rig.update(1264);
  rig.update(2464);
  rig.setNavigationMode('free');
  rig.navigate({ type: 'pan', x: 0.1, y: 0 });
  rig.update(2480);
  assert.equal(rig.isFocused, false);
});

void test('clamped input cannot leave a delta that interrupts the flight later', (t) => {
  const { rig } = flightSetup(t);
  const pose = { ...rig.getPose(), polar: sideLimits.minPolarAngle };
  rig.setPose(pose);
  rig.focus(focusTarget());
  rig.update(0);
  rig.navigate({ type: 'orbit', x: 0, y: 0.1 });
  rig.update(16);
  assert.equal(rig.isFocused, true);
  rig.update(1200);
  assert.equal(rig.isFocused, true);
  assert.equal(rig.isInteractive, true);
  assert.equal(rig.needsUpdate, false);
});

void test('a clamped wheel settles during flight and a held press survives flight completion', (t) => {
  const { rig } = flightSetup(t);
  rig.focus(focusTarget());
  rig.update(0);
  rig.navigate({ type: 'dolly', scale: 1e100 });
  rig.update(16);
  assert.equal(rig.isFocused, false, 'zoom interrupted an approach before reaching its target');
  rig.focus(focusTarget());
  rig.update(32);
  // The displayed distance is now the maximum, so another retreat is fully clamped.
  rig.navigate({ type: 'dolly', scale: 2 });
  rig.update(48);
  assert.equal(rig.isFocused, true);
  rig.navigate({ type: 'start' });
  rig.update(1232);
  assert.equal(rig.isInteractive, true, 'settling must not turn a fresh press into moving');
  assert.equal(rig.needsUpdate, false);
  rig.navigate({ type: 'orbit', x: 0.01, y: 0 });
  for (let time = 1248; time < 10000 && rig.needsUpdate; time += 16) {
    rig.update(time);
  }
  assert.equal(rig.isInteractive, false, 'a held drag stays moving after damping stops');
  rig.navigate({ type: 'end' });
  rig.update(10016);
  assert.equal(rig.isInteractive, true);
});

void test('focus survives orbit and zoom; even a small pan releases it', (t) => {
  const { rig } = flightSetup(t);
  const goal = focusTarget();
  rig.focus(goal);
  rig.update(0);
  rig.update(1200);
  rig.focus(goal);
  assert.equal(rig.isFocused, true);
  assert.equal(rig.needsUpdate, false);
  rig.navigate({ type: 'orbit', x: 0, y: 0 });
  rig.navigate({ type: 'dolly', scale: 1 });
  rig.navigate({ type: 'start' });
  rig.navigate({ type: 'end' });
  assert.equal(rig.isFocused, true);
  rig.navigate({ type: 'orbit', x: 1e-10, y: 0 });
  rig.update(1216);
  assert.equal(rig.isFocused, true);
  rig.navigate({ type: 'dolly', scale: 1.1 });
  rig.update(1232);
  assert.equal(rig.isFocused, true);
  rig.navigate({ type: 'pan', x: 1e-10, y: 0 });
  rig.update(1248);
  assert.equal(rig.isFocused, false);
  rig.focus(goal);
  const pose = rig.getPose();
  rig.clearFocus();
  assert.deepEqual(rig.getPose(), pose);
  assert.equal(rig.isFocused, false);
  assert.equal(rig.needsUpdate, false);
});

void test('orbit during an unfinished approach stops its trajectory and releases the destination', (t) => {
  const { rig } = flightSetup(t);
  rig.focus(focusTarget());
  rig.update(0);
  rig.update(400);
  const target = rig.getPose().target;
  rig.navigate({ type: 'orbit', x: 0.05, y: 0 });
  rig.update(416);
  assert.equal(rig.isFocused, false);
  assert.deepEqual(rig.getPose().target, target);
  for (let time = 432; time < 4000 && rig.needsUpdate; time += 16) {
    rig.update(time);
  }
  assert.deepEqual(rig.getPose().target, target, 'the old flight must not resume');
  assert.equal(rig.isFocused, false);
});

for (const action of ['orbit', 'dolly', 'pan', 'pose'] as const) {
  void test(`${action} cannot retain B when interrupting the flight from A before arrival`, (t) => {
    const { rig } = flightSetup(t);
    rig.focus(focusTarget(new Vector3(1, 0, 0)));
    rig.update(0);
    rig.update(1200);
    const destination = focusTarget(new Vector3(-1, 0, 0));
    rig.focus(destination);
    rig.update(1300);
    rig.update(1350);
    const displayed = rig.getPose();
    assert.ok(new Vector3().copy(displayed.target).distanceTo(destination.bounds.center) > 1);
    if (action === 'pose') {
      rig.setPose(displayed);
    } else {
      rig.navigate(
        action === 'dolly' ? { type: 'dolly', scale: 1.1 } : { type: action, x: 0.01, y: 0 },
      );
      rig.update(1366);
    }
    assert.equal(rig.isFocused, false);
    for (let time = 1382; time < 6000 && rig.needsUpdate; time += 16) {
      rig.update(time);
    }
    assert.equal(rig.isFocused, false);
    assert.equal(rig.needsUpdate, false);
    if (action !== 'pan') {
      assert.deepEqual(rig.getPose().target, displayed.target);
    }
  });
}

void test('interrupting a nearly arrived target preserves focus within the existing position tolerance', (t) => {
  const { rig } = flightSetup(t);
  const goal = focusTarget();
  rig.focus(goal);
  rig.update(0);
  rig.update(1199.99);
  assert.equal(rig.isInteractive, false);
  rig.navigate({ type: 'orbit', x: 0.01, y: 0 });
  rig.update(1200);
  assert.equal(rig.isFocused, true);
  const target = rig.getPose().target;
  for (let time = 1216; time < 6000 && rig.needsUpdate; time += 16) {
    rig.update(time);
  }
  assert.equal(rig.isFocused, true);
  assert.deepEqual(rig.getPose().target, target);
});

void test('focus at a restored destination updates zoom limits without starting a flight', (t) => {
  const { rig } = flightSetup(t);
  const goal = focusTarget();
  rig.focus(goal);
  rig.update(0);
  rig.update(1200);
  const pose = rig.getPose();
  assert.equal(rig.fitToSphere(new Sphere(new Vector3(), 2), pose), true);
  rig.focus(goal);
  assert.equal(rig.isFocused, true);
  assert.equal(rig.needsUpdate, false);
  rig.navigate({ type: 'dolly', scale: 0.1 });
  rig.update(1216);
  assert.ok(Math.abs(rig.getPose().distance - goal.bounds.radius * 1.5) < 1e-12);
  assert.equal(rig.isFocused, true);
});

void test('pose changes release focus when the look-at moves at a fixed camera position', (t) => {
  const { rig } = flightSetup(t);
  rig.focus(focusTarget());
  rig.update(0);
  rig.update(1200);
  rig.setPose({ ...rig.getPose(), azimuth: 0, polar: Math.PI / 2, distance: 4 });
  assert.equal(rig.isFocused, true);
  const position = rig.camera.position.clone();
  // Halving the same offset keeps the world position exact, including the polar roundoff.
  rig.setPose({
    target: { x: position.x, y: position.y / 2, z: position.z / 2 },
    azimuth: 0,
    polar: Math.PI / 2,
    distance: 2,
  });
  assert.deepEqual(rig.camera.position.toArray(), position.toArray());
  assert.equal(rig.isFocused, false, 'changing the look-at releases the part');
});

for (const radius of [0.02, 0.5]) {
  for (const elapsed of [400, 1200]) {
    void test(`manual zoom keeps the assembly inside the depth range after focus radius ${radius} at ${elapsed}ms`, (t) => {
      const { rig, surface } = flightSetup(t);
      const goal = focusTarget();
      goal.bounds.radius = radius;
      rig.focus(goal);
      rig.update(0);
      rig.update(elapsed);
      const start = rig.camera.position.clone();

      for (let frame = 0; frame < 160; frame++) {
        wheel(surface, 100);
        rig.update(elapsed + (frame + 1) * 16);

        const direction = rig.camera.getWorldDirection(new Vector3());
        const farthest = direction.multiplyScalar(2).project(rig.camera);
        assert.ok(farthest.z >= -1 && farthest.z <= 1, 'assembly far side must remain visible');
      }
      assert.ok(rig.camera.position.distanceTo(start) > 1, 'manual zoom must actually retreat');
    });
  }
}

for (const aspect of [0.25, 4 / 3]) {
  for (const focusTime of [null, 400, 1200]) {
    void test(`zoom stops at visible bounds at aspect ${aspect} after focus ${focusTime}`, (t) => {
      const { rig, surface } = flightSetup(t);
      rig.resize(aspect * 600, 600);
      const overview = new Sphere(new Vector3(), 2);
      rig.fitToSphere(overview);
      const overviewDistance = rig.camera.position.distanceTo(overview.center);
      const goal = focusTarget();
      if (focusTime !== null) {
        rig.focus(goal);
        rig.update(0);
        rig.update(focusTime);
      }
      // Interrupt first so subsequent wheel input only changes the orbit distance.
      wheel(surface, 0);
      const direction = rig.camera.getWorldDirection(new Vector3());
      for (let frame = 0; frame < 160; frame++) {
        wheel(surface, -100);
        rig.update(2000 + frame * 16);
      }
      const closest = rig.camera.position.clone();
      wheel(surface, -1000);
      rig.update(5000);
      assert.ok(rig.camera.position.distanceTo(closest) < 1e-10, 'zoom-in must stop');
      if (focusTime !== 400) {
        const subject = focusTime === null ? overview : goal.bounds;
        const distance = rig.camera.position.distanceTo(subject.center);
        assert.ok(Math.abs(distance / subject.radius - 1.5) < 1e-10);
        const front = subject.center.clone().addScaledVector(direction, -subject.radius);
        const depth = front.project(rig.camera).z;
        assert.ok(depth >= -1 && depth <= 1, 'nearest subject surface must not be clipped');
      }
      for (let frame = 0; frame < 160; frame++) {
        wheel(surface, 100);
        rig.update(6000 + frame * 16);
        const farthest = direction.clone().multiplyScalar(overview.radius).project(rig.camera);
        assert.ok(farthest.z >= -1 && farthest.z <= 1, 'assembly far side must not be clipped');
      }
      const farthest = rig.camera.position.clone();
      wheel(surface, 1000);
      rig.update(9000);
      assert.ok(rig.camera.position.distanceTo(farthest) < 1e-10, 'zoom-out must stop');
      const minimumDistance = (focusTime === null ? overview.radius : goal.bounds.radius) * 1.5;
      assert.ok(
        Math.abs(farthest.distanceTo(closest) - (2 * overviewDistance - minimumDistance)) < 1e-9,
        'maximum retreat must use overview framing, including portrait viewports',
      );
    });
  }
}

void test('framing commits clipping to the projection before the first update', (t) => {
  const { rig } = flightSetup(t);
  const bounds = new Sphere(new Vector3(10, -3, 2), 200);
  rig.fitToSphere(bounds);
  const direction = rig.camera.getWorldDirection(new Vector3());
  for (const depth of [-bounds.radius, bounds.radius]) {
    const point = bounds.center.clone().addScaledVector(direction, depth).project(rig.camera);
    assert.ok(point.z >= -1 && point.z <= 1, 'fitted bounds must be inside the depth range');
  }
});

void test('focus is deferred to update, fits a small part, and stops without damping drift', (t) => {
  const { rig } = flightSetup(t);
  const before = rig.camera.position.clone();
  const goal = focusTarget();
  rig.focus(goal);
  assert.deepEqual(rig.camera.position, before);
  assert.equal(rig.isInteractive, false);
  assert.equal(rig.update(0), true);
  assert.ok(rig.camera.position.distanceTo(before) < 1e-12);
  for (let time = 100; time < 1200; time += 100) {
    assert.equal(rig.update(time), true);
    const elevation = Math.asin(-rig.camera.getWorldDirection(new Vector3()).y);
    assert.ok(Math.abs(elevation) <= Math.PI / 6 + 1e-12);
  }
  assert.equal(rig.update(1200), false);
  assert.equal(rig.isInteractive, true);
  assert.equal(rig.isInteractive, true);
  const distance = rig.camera.position.distanceTo(goal.bounds.center);
  assert.ok(distance < 1, 'assembly minDistance must not block a close-up');
  assert.ok(
    rig.camera
      .getWorldDirection(new Vector3())
      .distanceTo(goal.direction!.clone().normalize().negate()) < 1e-12,
  );
  assert.ok(rig.camera.near < distance - goal.bounds.radius);
  assert.ok(rig.camera.far > rig.camera.position.length() + 2);
  const end = rig.camera.position.clone();
  for (let time = 1300; time < 2000; time += 100) {
    assert.equal(rig.update(time), false);
    assert.deepEqual(rig.camera.position, end);
  }
  rig.focus(goal);
  assert.equal(rig.isInteractive, true, 'repeating an attained view needs no excursion');
});

void test('resize continues the flight to a fitted portrait view without extending its deadline', (t) => {
  const { rig } = flightSetup(t);
  const goal = focusTarget();
  rig.focus(goal);
  rig.update(0);
  rig.update(400);
  const displayed = rig.camera.position.clone();
  for (const width of [700, 500, 300, 150]) {
    rig.resize(width, 600);
    assert.equal(rig.isInteractive, false);
    assert.deepEqual(rig.camera.position, displayed);
  }
  rig.update(800);
  assert.equal(rig.update(1200), false);
  const horizontal = Math.atan(
    Math.tan(MathUtils.degToRad(rig.camera.fov / 2)) * rig.camera.aspect,
  );
  assert.ok(
    rig.camera.position.distanceTo(goal.bounds.center) * Math.sin(horizontal) >= goal.bounds.radius,
  );
  assert.equal(rig.isInteractive, true);
});

void test('a hidden viewport pauses elapsed time rather than jumping to the endpoint', (t) => {
  const { rig } = flightSetup(t);
  rig.focus(focusTarget());
  rig.update(0);
  rig.update(400);
  const displayed = rig.camera.position.clone();
  rig.pause();
  rig.update(10000);
  assert.ok(rig.camera.position.distanceTo(displayed) < 1e-12);
  assert.equal(rig.update(10799), true);
  assert.equal(rig.update(10800), false);
});

for (const input of ['mouse', 'touch', 'wheel']) {
  void test(`${input} without movement preserves the flight and its focus`, (t) => {
    const { rig, surface } = flightSetup(t);
    rig.focus(focusTarget());
    rig.update(0);
    rig.update(400);
    const displayed = rig.camera.position.clone();
    if (input === 'wheel') {
      const wheel = new Event('wheel', { cancelable: true });
      Object.assign(wheel, { deltaY: 0, deltaMode: 0, clientX: 100, clientY: 100 });
      surface.dispatchEvent(wheel);
    } else if (input === 'touch') {
      const down = new Event('pointerdown');
      Object.assign(down, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 100,
        clientY: 100,
        pageX: 100,
        pageY: 100,
      });
      surface.dispatchEvent(down);
      pointer(surface.ownerDocument, 'pointerup', 100);
    } else {
      pointer(surface, 'pointerdown', 100);
      pointer(surface.ownerDocument, 'pointerup', 100);
    }
    assert.ok(rig.camera.position.distanceTo(displayed) < 1e-12);
    for (let time = 500; time <= 2500; time += 100) {
      rig.update(time);
    }
    assert.ok(rig.camera.position.distanceTo(displayed) > 0.01);
    assert.equal(rig.isFocused, true);
    assert.equal(rig.isInteractive, true);
    pointer(surface, 'pointerdown', 100);
    pointer(surface.ownerDocument, 'pointermove', 120);
    pointer(surface.ownerDocument, 'pointerup', 120);
    rig.update(2600);
    assert.ok(rig.camera.position.distanceTo(displayed) > 0.001, 'manual controls must still work');
  });
}

void test('an interrupted flight preserves speed on its next frame instead of freezing for a tick', (t) => {
  const { rig } = flightSetup(t);
  rig.focus(focusTarget());
  rig.update(0);
  rig.update(399.99);
  const before = rig.camera.position.clone();
  rig.update(400);
  const displayed = rig.camera.position.clone();
  const incoming = displayed.clone().sub(before).multiplyScalar(100000);
  rig.focus(focusTarget(new Vector3(-1, 0.1, 1), new Vector3(1, -0.2, 1)));
  assert.deepEqual(rig.camera.position, displayed);
  rig.update(400.01);
  const outgoing = rig.camera.position.clone().sub(displayed).multiplyScalar(100000);
  assert.ok(incoming.distanceTo(outgoing) < 0.01);
});

void test('reframing and disposal cancel active flights; central fallback remains finite', (t) => {
  const { rig } = flightSetup(t);
  rig.focus(focusTarget(new Vector3(), null));
  rig.update(0);
  rig.update(1200);
  assert.ok(rig.camera.position.toArray().every(Number.isFinite));
  rig.focus(focusTarget());
  rig.update(1300);
  rig.fitToSphere(new Sphere(new Vector3(2, 1, 0), 3));
  const fitted = rig.camera.position.clone();
  assert.equal(rig.update(2000), false);
  assert.deepEqual(rig.camera.position, fitted);
  rig.focus(focusTarget());
  rig.update(2100);
  rig.dispose();
  const disposed = rig.camera.position.clone();
  assert.equal(rig.update(5000), false);
  rig.focus(focusTarget());
  assert.deepEqual(rig.camera.position, disposed);
});

for (const scale of [1e-4, 15, 1e8]) {
  void test(`repeated focus stays idle at scale ${scale} without hiding an actual view change`, (t) => {
    const { rig } = flightSetup(t);
    rig.fitToSphere(new Sphere(new Vector3(), scale));
    let seed = 12345;
    const random = () => {
      seed = (1664525 * seed + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    for (let index = 0; index < 128; index++) {
      const goal = {
        bounds: new Sphere(
          new Vector3((random() - 0.5) * scale, (random() - 0.5) * scale, (random() - 0.5) * scale),
          scale * (0.02 + random() * 0.2),
        ),
        direction: new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize(),
        distanceFactor: 1,
      };
      rig.focus(goal);
      rig.update(index * 2000);
      rig.update(index * 2000 + 1200);
      rig.focus(goal);
      assert.equal(rig.isInteractive, true, `repeat ${index} must not start a phantom flight`);
    }
    const goal = focusTarget(new Vector3(scale * 0.25, 0, 0));
    goal.bounds.radius = scale * 0.1;
    rig.focus(goal);
    assert.equal(rig.isInteractive, false, 'a meaningful view change must still start a flight');
  });
}

void test('repeated focus tolerates rounding of a small model far from the world origin', (t) => {
  const { rig } = flightSetup(t);
  const center = new Vector3(1e12, -1e12, 1e12);
  rig.fitToSphere(new Sphere(center, 1));
  const goal = focusTarget(center.clone().add(new Vector3(0.1, 0.2, 0.3)));
  rig.focus(goal);
  rig.update(0);
  rig.update(1200);
  const end = rig.camera.position.clone();
  rig.focus(goal);
  assert.equal(rig.isInteractive, true);
  assert.deepEqual(rig.camera.position, end);
});

for (const scale of [1e-4, 1, 1e8]) {
  void test(`linear speed is judged against view size at scale ${scale}`, (t) => {
    const { rig } = flightSetup(t);
    rig.fitToSphere(new Sphere(new Vector3(), scale));
    rig.focus({
      bounds: new Sphere(new Vector3(scale, 0, 0), scale),
      direction: new Vector3(1, 0.35, 1),
      distanceFactor: 1,
    });
    rig.update(0);
    rig.update(1199.99);
    rig.focus({
      bounds: new Sphere(new Vector3(scale, 0, 0), scale),
      direction: new Vector3(1, 0.35, 1),
      distanceFactor: 1,
    });
    rig.update(1200);
    assert.equal(
      rig.isInteractive,
      false,
      'remaining linear speed must be carried into the new flight',
    );
  });

  void test(`angular rest tolerance does not change with model scale ${scale}`, (t) => {
    const { rig } = flightSetup(t);
    rig.fitToSphere(new Sphere(new Vector3(), scale));
    const orbit = new Spherical().setFromVector3(rig.camera.position);
    orbit.theta += 0.001;
    const goal = {
      bounds: new Sphere(new Vector3(), scale),
      direction: new Vector3().setFromSpherical(orbit),
      distanceFactor: 1,
    };
    rig.focus(goal);
    rig.update(0);
    rig.update(1199.99);
    rig.focus(goal);
    rig.update(1200);
    assert.equal(
      rig.isInteractive,
      true,
      'a nearly resting turn should finish on its original deadline',
    );
  });
}

void test('numeric navigation never moves the camera between frame updates', () => {
  const rig = new CameraRig({ invalidate() {} });
  rig.resize(800, 600);
  rig.fitToSphere(new Sphere(new Vector3(), 1));
  const before = rig.camera.position.clone();
  rig.navigate({ type: 'start' });
  rig.navigate({ type: 'orbit', x: 0.1, y: 0.05 });
  rig.navigate({ type: 'end' });
  assert.deepEqual(rig.camera.position, before);
  assert.equal(rig.update(0), true);
  assert.ok(rig.camera.position.distanceTo(before) > 0.01);
  for (let frame = 1; frame < 500; frame++) {
    rig.update(frame * 16);
  }
  assert.equal(rig.isInteractive, true);
  const settled = rig.camera.position.clone();
  assert.equal(rig.update(9000), false);
  assert.deepEqual(rig.camera.position, settled);
  rig.dispose();
});

/** Compare against the public orbit formula, not the rig's internal scratch objects. */
function assertPose(rig: CameraRig): void {
  const { target, azimuth, polar, distance } = rig.getPose();
  const offset = new Vector3(
    distance * Math.sin(polar) * Math.sin(azimuth),
    distance * Math.cos(polar),
    distance * Math.sin(polar) * Math.cos(azimuth),
  );
  assert.ok(rig.camera.position.distanceTo(new Vector3().copy(target).add(offset)) < 1e-12);
  assert.ok(
    rig.camera.getWorldDirection(new Vector3()).distanceTo(offset.normalize().negate()) < 1e-12,
  );
  assert.ok(rig.camera.getWorldPosition(new Vector3()).distanceTo(rig.camera.position) < 1e-12);
  assert.ok(rig.camera.projectionMatrix.elements.every(Number.isFinite));
  assert.ok(azimuth >= -Math.PI && azimuth < Math.PI);
}

void test('orbit snapshots match every committed navigation mode and never alias input', (t) => {
  const { rig } = flightSetup(t);
  const input = { target: { x: 2, y: -1, z: 0.1 }, azimuth: Math.PI * 5, polar: 0, distance: 0.02 };
  rig.setPose(input);
  const saved = rig.getPose();
  assert.equal(saved.azimuth, -Math.PI);
  assert.equal(saved.polar, sideLimits.minPolarAngle);
  assert.ok(Object.isFrozen(saved) && Object.isFrozen(saved.target));
  input.target.x = 100;
  input.distance = 8;
  assert.equal(rig.getPose().target.x, 2);
  assert.equal(rig.getPose().distance, 0.02);
  assertPose(rig);
  for (const command of [
    { type: 'orbit', x: 1.1, y: -0.3 },
    { type: 'pan', x: 0.03, y: 0.02 },
    { type: 'dolly', scale: 2 },
  ] as const) {
    rig.navigate(command);
    rig.update(0);
    assertPose(rig);
  }
  rig.focus(focusTarget());
  rig.update(0);
  rig.update(500);
  assertPose(rig);
  rig.update(1200);
  assertPose(rig);
  assert.equal(saved.distance, 0.02, 'later motion cannot rewrite a published snapshot');
});

for (const mode of ['flight', 'inertia'] as const) {
  void test(`restoring a pose cancels ${mode} and leaves the next gesture clean`, (t) => {
    const { rig } = flightSetup(t);
    if (mode === 'flight') {
      rig.focus(focusTarget());
      rig.update(0);
      rig.update(400);
    } else {
      rig.navigate({ type: 'orbit', x: 0.1, y: 0.1 });
      rig.navigate({ type: 'pan', x: 0.1, y: -0.1 });
      rig.update(0);
    }
    const pose: CameraPose = {
      target: { x: 0.1, y: 0.2, z: -0.3 },
      azimuth: 0.1234567890123456,
      polar: 1.4,
      distance: 4.123456789012345,
    };
    rig.setPose(pose);
    assert.equal(rig.isInteractive, true);
    assert.deepEqual(rig.getPose(), pose);
    const before = rig.camera.position.clone();
    for (let time = 500; time <= 2000; time += 100) {
      assert.equal(rig.update(time), false);
    }
    assert.deepEqual(rig.camera.position, before);
    rig.navigate({ type: 'orbit', x: 0, y: 0 });
    rig.update(2100);
    assert.deepEqual(rig.camera.position, before);
    assertPose(rig);
  });
}

void test('invalid pose cannot cancel a flight or partially change its view', (t) => {
  const { rig } = flightSetup(t);
  rig.focus(focusTarget());
  rig.update(0);
  rig.update(400);
  const before = rig.getPose();
  const invalid: unknown[] = [
    undefined,
    null,
    3,
    [],
    'pose',
    { target: null },
    { target: 0 },
    { target: {} },
    { ...before, distance: 0 },
    { ...before, distance: -1 },
    { ...before, distance: Infinity },
    { ...before, azimuth: NaN },
    { ...before, polar: -0.1 },
    { ...before, polar: Math.PI + 0.1 },
    { ...before, target: { x: 1e308, y: 0, z: 0 } },
    { ...before, target: { x: 1e100, y: 1e100, z: 1e100 }, distance: 1 },
  ];
  for (const pose of invalid) {
    assert.throws(() => rig.setPose(pose as CameraPose), RangeError);
    assert.deepEqual(rig.getPose(), before);
    assert.equal(rig.isInteractive, false);
  }
  rig.update(600);
  assert.notDeepEqual(rig.getPose(), before);
});

void test('canonical angles avoid poles and preserve exact in-range URL numbers', (t) => {
  const rig = new CameraRig({ invalidate() {} });
  t.after(() => rig.dispose());
  rig.fitToSphere(new Sphere(new Vector3(), 1));
  for (const azimuth of [-0, -Math.PI, Math.PI, -Math.PI * 7, 1e100]) {
    rig.setPose({ target: { x: 0, y: 0, z: 0 }, azimuth, polar: Math.PI, distance: 1 });
    assertPose(rig);
    assert.equal(Object.is(rig.getPose().azimuth, -0), false);
    assert.equal(rig.getPose().polar, Math.PI - 1e-6);
  }
  assert.throws(
    () =>
      new CameraRig({
        invalidate() {},
        limits: { minPolarAngle: 0, maxPolarAngle: 0 },
      }),
    RangeError,
  );
  rig.fitToSphere(new Sphere(new Vector3(), 1));
  rig.setPose({
    target: { x: 0, y: 0, z: 0 },
    azimuth: 0.1234567890123456,
    polar: 1,
    distance: 1e-8,
  });
  assert.ok(rig.camera.near > 0 && rig.camera.near < rig.getPose().distance);
  assertPose(rig);
  const before = rig.getPose();
  rig.dispose();
  rig.setPose({ ...before, distance: 3 });
  assert.equal(rig.update(0), false);
  assert.deepEqual(rig.getPose(), before);
});
