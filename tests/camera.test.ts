import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MathUtils, Sphere, Vector3 } from 'three/webgpu';
import { CameraRig } from '../src/viewer/CameraRig.ts';

/** Only the DOM is substituted; these tests run the installed OrbitControls. */
class Surface extends EventTarget {
  readonly ownerDocument = new EventTarget();
  readonly style = { touchAction: '', cursor: '' };
  readonly clientWidth = 800;
  readonly clientHeight = 600;
  getRootNode() {
    return this.ownerDocument;
  }
  setPointerCapture() {}
  releasePointerCapture() {}
}

function pointer(target: EventTarget, type: string, x: number, button = 0) {
  const event = new Event(type);
  Object.assign(event, {
    clientX: x,
    clientY: 100,
    pageX: x,
    pageY: 100,
    pointerId: 1,
    pointerType: 'mouse',
    button,
  });
  target.dispatchEvent(event);
}

for (const aspect of [0.25, 4 / 3, 4]) {
  test(`framing contains the full sphere at aspect ${aspect}`, (t) => {
    const surface = new Surface();
    const rig = new CameraRig({
      element: surface as unknown as HTMLElement,
      invalidate: () => {},
      onInteractivityChange: () => {},
    });
    t.after(() => rig.dispose());
    rig.resize(aspect * 1000, 1000);
    const sphere = new Sphere(new Vector3(10, -3, 2), 2);
    rig.fitToSphere(sphere);
    rig.update();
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
      assert.equal(rig.update(), false);
    }
    assert.deepEqual(camera.position, position);
  });
}

for (const button of [0, 1, 2]) {
  test(`framing cancels active input and residual inertia for mouse button ${button}`, (t) => {
    const surface = new Surface();
    let changes = 0;
    const rig = new CameraRig({
      element: surface as unknown as HTMLElement,
      invalidate: () => changes++,
      onInteractivityChange: () => {},
    });
    const freshSurface = new Surface();
    const fresh = new CameraRig({
      element: freshSurface as unknown as HTMLElement,
      invalidate: () => {},
      onInteractivityChange: () => {},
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
      rig.update();
      fresh.update();
    }
    assert.equal(rig.isInteractive, true);
    assert.ok(rig.camera.position.distanceTo(fresh.camera.position) < 1e-12);
    const position = rig.camera.position.clone();
    rig.dispose();
    const disposedChanges = changes;
    pointer(surface, 'pointerdown', 100);
    pointer(surface.ownerDocument, 'pointermove', 300);
    assert.equal(changes, disposedChanges);
    assert.equal(rig.update(), false);
    assert.deepEqual(rig.camera.position, position);
  });
}

test('drag redraws are separate from interactivity changes', (t) => {
  const surface = new Surface();
  let invalidations = 0;
  const interactivity: boolean[] = [];
  const rig = new CameraRig({
    element: surface as unknown as HTMLElement,
    invalidate: () => invalidations++,
    onInteractivityChange: () => interactivity.push(rig.isInteractive),
  });
  t.after(() => rig.dispose());
  rig.resize(800, 600);
  rig.fitToSphere(new Sphere(new Vector3(), 1));
  invalidations = 0;
  pointer(surface, 'pointerdown', 100);
  assert.equal(invalidations, 0, 'a stationary press needs no redraw');
  assert.deepEqual(interactivity, []);
  for (const x of [110, 120, 130]) {
    pointer(surface.ownerDocument, 'pointermove', x);
  }
  assert.equal(invalidations, 3);
  assert.deepEqual(interactivity, [false], 'movement suspends hover once');
  pointer(surface.ownerDocument, 'pointerup', 130);
  assert.deepEqual(interactivity, [false], 'input ending does not end inertia');
  for (let frame = 0; frame < 400; frame++) {
    rig.update();
  }
  assert.deepEqual(interactivity, [false, true]);
});

test('framing publishes one redraw after the final camera pose is ready', (t) => {
  const surface = new Surface();
  const freshSurface = new Surface();
  const fresh = new CameraRig({
    element: freshSurface as unknown as HTMLElement,
    invalidate: () => {},
    onInteractivityChange: () => {},
  });
  fresh.resize(800, 600);
  const bounds = new Sphere(new Vector3(4, -1, 2), 3);
  fresh.fitToSphere(bounds);
  const redraws: { position: Vector3; world: Vector3; interactive: boolean }[] = [];
  const interactivity: boolean[] = [];
  const rig = new CameraRig({
    element: surface as unknown as HTMLElement,
    invalidate: () =>
      redraws.push({
        position: rig.camera.position.clone(),
        world: rig.camera.getWorldPosition(new Vector3()),
        interactive: rig.isInteractive,
      }),
    onInteractivityChange: () => interactivity.push(rig.isInteractive),
  });
  t.after(() => {
    rig.dispose();
    fresh.dispose();
  });
  rig.resize(800, 600);
  rig.fitToSphere(bounds);
  assert.equal(redraws.length, 1);
  assert.deepEqual(interactivity, [], 'fitting a still view must not suspend hover');
  assert.ok(redraws[0]!.position.distanceTo(fresh.camera.position) < 1e-12);

  pointer(surface, 'pointerdown', 100);
  pointer(surface.ownerDocument, 'pointermove', 180);
  redraws.length = 0;
  interactivity.length = 0;
  rig.fitToSphere(bounds);
  assert.equal(redraws.length, 1, 'internal update/reset events must stay inside the rig');
  assert.deepEqual(interactivity, [true], 'fitting a moving view restores hover once');
  assert.equal(redraws[0]!.interactive, true);
  assert.ok(redraws[0]!.position.distanceTo(fresh.camera.position) < 1e-12);
  assert.ok(redraws[0]!.world.distanceTo(fresh.camera.position) < 1e-12);
});
