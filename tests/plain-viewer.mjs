import { createCanvasViewer } from '../src/workspace/index.ts';
import { motoAssembly } from '../src/assemblies/moto.ts';

export async function runPlainViewerChecks() {
  const container = document.createElement('div');
  container.style.cssText = 'width:800px;height:600px';
  document.querySelector('#app').append(container);
  const viewer = createCanvasViewer({ container });
  const observations = [];
  viewer.view.onAnnotations((snapshot) => {
    observations.push(snapshot);
  });
  try {
    viewer.view.outlines.select('pyramid-dog');
    await viewer.view.loadAssembly(motoAssembly);
    if (viewer.view.outlines.selected !== 'pyramid-dog') {
      throw new Error('Pre-init outline selection was lost.');
    }
    viewer.view.outlines.select('dilation');
    viewer.view.outlines.dilation.configure({ threshold: 0.55, radius: 3 });
    viewer.view.focusPart('case');
    const deadline = performance.now() + 10000;
    while (!observations.at(-1).sourceId) {
      if (performance.now() > deadline) {
        throw new Error('No committed annotation observation.');
      }
      await new Promise(requestAnimationFrame);
    }
    // Vite may inject Vue DevTools; this fixture itself mounts no Vue application.
    if (container.hasAttribute('data-v-app')) {
      throw new Error('Plain viewer mounted a Vue application.');
    }
    if (!Object.isFrozen(observations.at(-1))) {
      throw new Error('Observation must be immutable.');
    }
    if (!Object.isFrozen(observations.at(-1).parts)) {
      throw new Error('Published annotation parts must be immutable.');
    }
    await viewer.dispose();
    if (container.querySelector('canvas')) {
      throw new Error('Disposed canvas remains mounted.');
    }
    return { noVueApplication: true, observations: observations.length };
  } finally {
    await viewer.dispose();
    container.remove();
  }
}

/** Verify URL restoration against the real camera and GPU frame boundary. */
export async function runCameraUrlChecks() {
  const { SplatViewer } = await import('../src/engine/core/SplatViewer.ts');
  const pose = {
    target: { x: 0.01234567890123456, y: 0.45, z: -0.12 },
    azimuth: 0.1234567890123456,
    polar: 1.4,
    distance: 2.123456789012345,
  };
  const raw = [
    pose.target.x,
    pose.target.y,
    pose.target.z,
    pose.azimuth,
    pose.polar,
    pose.distance,
  ].join(',');
  const url = new URL(location.href);
  url.searchParams.set('cam', raw);
  history.replaceState(null, '', url);
  const original = Object.getOwnPropertyDescriptor(SplatViewer.prototype, 'loadAssembly').value;
  const frames = [];
  let engine,
    loaded = false;
  SplatViewer.prototype.loadAssembly = function (...args) {
    engine = this;
    this.onFrame((event) => {
      if (loaded) {
        frames.push(event);
      }
    });
    return Reflect.apply(original, this, args).then((result) => {
      loaded = true;
      return result;
    });
  };
  try {
    await import('../src/main.ts');
    const deadline = performance.now() + 30000;
    while (frames.length === 0) {
      if (performance.now() > deadline) {
        throw new Error('No restored camera frame.');
      }
      await new Promise(requestAnimationFrame);
    }
    if (JSON.stringify(frames[0].cameraPose) !== JSON.stringify(pose)) {
      throw new Error('First loaded frame drew the overview instead of the URL pose.');
    }
    engine.navigate({ type: 'orbit', x: 0.05, y: 0 });
    while (!engine.isInteractive) {
      if (performance.now() > deadline) {
        throw new Error('Camera did not settle.');
      }
      await new Promise(requestAnimationFrame);
    }
    if (new URL(location.href).searchParams.get('cam') !== raw) {
      throw new Error('Navigation rewrote the saved URL.');
    }
    document.querySelector('.camera-hud button').click();
    const moved = engine.getCameraPose();
    const saved = new URL(location.href).searchParams.get('cam').split(',').map(Number);
    if (
      JSON.stringify(saved) !==
      JSON.stringify([
        moved.target.x,
        moved.target.y,
        moved.target.z,
        moved.azimuth,
        moved.polar,
        moved.distance,
      ])
    ) {
      throw new Error('Saving lost camera precision.');
    }
    const count = frames.length;
    for (let i = 0; i < 4; i++) {
      await new Promise(requestAnimationFrame);
    }
    if (frames.length !== count) {
      throw new Error('Settled camera kept publishing frames.');
    }
    return { firstLoadedFrameRestored: true, savedFullPrecision: true };
  } finally {
    SplatViewer.prototype.loadAssembly = original;
  }
}
