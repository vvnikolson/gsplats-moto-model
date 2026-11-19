import { createVaporApp, nextTick, reactive, shallowRef } from 'vue';
import { WorkspaceCanvas } from '../src/ui/workspace/index.ts';
import { fakeHost } from './fake-host.ts';
import { check, frame, waitFor } from './annotation-browser-checks.mjs';

const pose = {
  target: { x: 0.01234567890123456, y: -0.45, z: 1e-7 },
  azimuth: 0.1234567890123456,
  polar: 1.4,
  distance: 2.123456789012345,
};
const overview = { target: { x: 0, y: 0, z: 0 }, azimuth: 0, polar: Math.PI / 2, distance: 3 };
const encoded = (value) =>
  [value.target.x, value.target.y, value.target.z, value.azimuth, value.polar, value.distance].join(
    ',',
  );
const samePose = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function setUrl(raw) {
  const url = new URL(location.href);
  url.search = '?keep=hello';
  if (raw !== null) {
    url.searchParams.set('cam', raw);
  }
  url.hash = '#kept';
  history.replaceState({ preserved: 7 }, '', url);
}

/** Real workspace lifecycle with controllable I/O; camera arithmetic is tested in Node. */
function mount(manual = false) {
  const fake = fakeHost();
  const manifest = shallowRef({
    parts: [{ key: 'part', url: 'unused', interactive: true }],
    rootTransform: { rotation: [0, 0, 0] },
  });
  const labels = shallowRef(reactive({ part: 'Part' }));
  const loads = [];
  let generation = 0;
  let viewer;
  let latestAnnotations;
  let emitAnnotations = () => {};
  const app = createVaporApp(WorkspaceCanvas, {
    manifest: () => manifest.value,
    labels: () => labels.value,
    createViewer: () => (options) => {
      viewer = fake.createViewer(options);
      return {
        ...viewer,
        async dispose() {
          generation++;
          await viewer.dispose();
        },
        view: {
          ...viewer.view,
          onAnnotations(callback) {
            emitAnnotations = callback;
            return viewer.view.onAnnotations((value) => {
              latestAnnotations = value;
              callback(value);
            });
          },
          async loadAssembly(value, initialPose) {
            const current = ++generation;
            if (manual) {
              await new Promise((resolve, reject) => {
                loads.push({ resolve, reject });
              });
            }
            if (current !== generation) {
              throw Object.assign(new Error('superseded'), { name: 'AbortError' });
            }
            return await viewer.view.loadAssembly(value, initialPose);
          },
        },
      };
    },
  });
  app.mount('#app');
  return {
    fake,
    app,
    loads,
    rename(key, label) {
      labels.value[key] = label;
    },
    replaceLabels(value) {
      labels.value = reactive(value);
    },
    get loadCount() {
      return generation;
    },
    get viewer() {
      return viewer;
    },
    get annotations() {
      return latestAnnotations;
    },
    observe(value) {
      emitAnnotations(value);
    },
    get output() {
      return document.querySelector('.camera-hud output');
    },
    get button() {
      return document.querySelector('.camera-hud button');
    },
    reload(key = 'part', label = 'Part', interactive = true) {
      labels.value = reactive({ [key]: label });
      manifest.value = { ...manifest.value, parts: [{ key, url: 'unused', interactive }] };
    },
  };
}

export async function checkCameraRoundTrip() {
  setUrl(encoded(pose));
  let fixture = mount(true);
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const replace = history.replaceState.bind(history);
  const copied = [];
  let writes = 0;
  history.replaceState = function (...args) {
    writes++;
    return replace.apply(this, args);
  };
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (value) => {
        copied.push(value);
      },
    },
  });
  try {
    check(fixture.button.disabled, 'Saving was enabled before model loading.');
    check(fixture.fake.poses.length === 0, 'URL pose applied before load.');
    await frame();
    fixture.loads[0].resolve();
    await waitFor(() => !fixture.button.disabled, 'Camera was not restored after loading.');
    check(samePose(fixture.viewer.view.getCameraPose(), pose), 'URL lost numeric precision.');
    check(fixture.output.textContent.includes('0.123 rad'), 'HUD did not display restored angles.');
    const moved = { ...pose, azimuth: -0.4567890123456789, distance: 4.987654321098765 };
    fixture.fake.frame(moved, { x: 10, y: 20, z: 30 });
    await nextTick();
    check(fixture.output.textContent.includes('-0.457 rad'), 'HUD missed a committed frame.');
    check(
      fixture.output.textContent.includes('10.000, 20.000, 30.000'),
      'UI reconstructed position instead of observing it.',
    );
    check(writes === 0, 'Camera frames wrote browser history.');
    fixture.button.click();
    await waitFor(
      () => document.querySelector('.camera-hud [role=status]').textContent === 'Link copied.',
      'Copy status missing.',
    );
    check(writes === 1 && copied.length === 1, 'Saving must write and copy exactly once.');
    const saved = new URL(copied[0]);
    check(saved.searchParams.get('cam') === encoded(moved), 'Saving used rounded HUD text.');
    check(
      saved.searchParams.get('keep') === 'hello' && saved.hash === '#kept',
      'Saving erased URL fields.',
    );
    check(history.state.preserved === 7, 'Saving erased history.state.');
    check(
      document.querySelector('.camera-hud [role=status]').textContent === 'Link copied.',
      'Copy status missing.',
    );
    fixture.app.unmount();
    fixture = mount();
    await waitFor(() => !fixture.button.disabled, 'Opening saved link did not load.');
    check(
      samePose(fixture.viewer.view.getCameraPose(), moved),
      'Saved link did not restore its camera.',
    );
    await frame();
    const panel = document.querySelector('.camera-hud').getBoundingClientRect();
    const host = document.querySelector('.viewer').getBoundingClientRect();
    check(
      panel.right <= host.right && panel.bottom <= host.bottom && panel.left >= host.left,
      'Camera panel overflows the mobile viewport.',
    );
    for (const label of document.querySelectorAll('.spatial-pin button:not(:disabled)')) {
      const rect = label.getBoundingClientRect();
      check(
        rect.right <= panel.left ||
          rect.left >= panel.right ||
          rect.bottom <= panel.top ||
          rect.top >= panel.bottom,
        'Annotation overlaps camera controls.',
      );
    }
  } finally {
    fixture.app.unmount();
    history.replaceState = replace;
    if (clipboardDescriptor) {
      Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
    } else {
      delete navigator.clipboard;
    }
  }
}

export async function checkInvalidCameraUrls() {
  const invalid = [
    null,
    '',
    '0,,0,1,1,2',
    '0,0,0,1,1',
    '0,0,0,1,1,2,3',
    '0,0,0,NaN,1,2',
    '0,0,0,Infinity,1,2',
    '0,0,0,1,-1,2',
    '0,0,0,1,1,0',
    '0x1,0,0,1,1,2',
    '0,0,0,1,1,1e999',
  ];
  for (const raw of invalid) {
    setUrl(raw);
    const fixture = mount();
    try {
      await waitFor(() => !fixture.button.disabled, 'Bad URL blocked loading.');
      check(fixture.fake.poses.length === 0, `Invalid URL was accepted: ${raw}`);
      check(
        samePose(fixture.viewer.view.getCameraPose(), overview),
        'Bad URL changed the overview.',
      );
      check(!document.querySelector('.viewer-error'), 'Bad URL became a model error.');
    } finally {
      fixture.app.unmount();
    }
  }
  setUrl(encoded(pose));
  const duplicate = new URL(location.href);
  duplicate.searchParams.append('cam', encoded(pose));
  history.replaceState(null, '', duplicate);
  const fixture = mount();
  try {
    await waitFor(() => !fixture.button.disabled, 'Duplicate URL blocked loading.');
    check(fixture.fake.poses.length === 0, 'Duplicate camera parameters were ambiguous.');
  } finally {
    fixture.app.unmount();
  }
}

export async function checkCameraLoadLifetime(mode) {
  setUrl(encoded(pose));
  const fixture = mount(true);
  let mounted = true;
  try {
    if (mode === 'unmount') {
      fixture.app.unmount();
      mounted = false;
      fixture.loads[0].resolve();
      await frame();
      check(fixture.fake.poses.length === 0, 'A retired load restored camera after unmount.');
      return;
    }
    if (mode === 'failure') {
      fixture.loads[0].reject(new Error('expected load failure'));
      await nextTick();
      await frame();
      check(fixture.button.disabled, 'Failed first load enabled saving.');
      check(
        fixture.output.textContent.includes('unavailable'),
        'Failed load kept the camera in Loading state.',
      );
    }
    fixture.reload();
    await nextTick();
    fixture.loads[1].resolve();
    await waitFor(() => !fixture.button.disabled, 'Latest load did not restore camera.');
    check(fixture.fake.poses.length === 1, 'Initial pose must be applied exactly once.');
    check(samePose(fixture.viewer.view.getCameraPose(), pose), 'Latest load lost URL pose.');
    if (mode === 'superseded') {
      fixture.loads[0].resolve();
      await frame();
      check(fixture.fake.poses.length === 1, 'Retired load consumed initial pose again.');
    }
    fixture.reload();
    await nextTick();
    fixture.loads[2].resolve();
    await frame();
    check(fixture.fake.poses.length === 1, 'Replacement reapplied initial URL pose.');
    check(
      samePose(fixture.viewer.view.getCameraPose(), overview),
      'Replacement must start at its overview.',
    );
  } finally {
    if (mounted) {
      fixture.app.unmount();
    }
  }
}

export async function checkCameraClipboardFailure() {
  setUrl(null);
  const fixture = mount();
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async () => {
        throw new Error('denied');
      },
    },
  });
  try {
    await waitFor(() => !fixture.button.disabled, 'Model did not load.');
    fixture.button.click();
    await waitFor(
      () => document.querySelector('.camera-hud [role=status]').textContent.includes('address bar'),
      'Clipboard failure has no useful status.',
    );
    check(
      new URL(location.href).searchParams.has('cam'),
      'Clipboard failure discarded the saved URL.',
    );
    check(
      document.querySelector('.camera-hud [role=status]').textContent.includes('address bar'),
      'Clipboard failure has no useful status.',
    );
  } finally {
    fixture.app.unmount();
    if (descriptor) {
      Object.defineProperty(navigator, 'clipboard', descriptor);
    } else {
      delete navigator.clipboard;
    }
  }
}

export async function checkSceneReplacement() {
  setUrl(null);
  const fixture = mount(true);
  const list = () =>
    [...document.querySelectorAll('.parts button')]
      .map((button) => button.textContent.trim())
      .join(',');
  try {
    document.querySelector('[data-mode="parts"]').click();
    await nextTick();
    check(
      getComputedStyle(document.querySelector('.parts')).display === 'none',
      'Loading showed an empty list.',
    );
    fixture.loads[0].resolve();
    await waitFor(() => list() === 'Part', 'Initial catalog did not commit.');
    await waitFor(
      () => document.querySelector('.spatial-pin button[data-part=part]'),
      'Initial labels did not appear.',
    );
    const previousAnnotations = fixture.annotations;
    check(
      document.querySelector('.viewer').dataset.selectedPart === 'part',
      'Late initial load did not adopt Parts.',
    );
    fixture.reload('other', 'Other');
    await nextTick();
    check(list() === 'Part', 'Pending manifest replaced the visible scene catalog.');
    fixture.loads[1].reject(new Error('expected replacement failure'));
    await waitFor(
      () => document.querySelector('.viewer-error'),
      'Replacement failure was not shown.',
    );
    check(
      list() === 'Part' && !fixture.button.disabled,
      'Failed replacement destroyed the working scene.',
    );
    check(
      document.querySelector('.viewer-error').textContent.includes('previous model'),
      'Error did not identify retained scene.',
    );
    fixture.reload('new', 'New part');
    await nextTick();
    check(list() === 'Part', 'Retry changed the catalog before its commit.');
    fixture.loads[2].resolve();
    await waitFor(() => list() === 'New part', 'New scene catalog did not commit.');
    check(!document.querySelector('.viewer-error'), 'Success retained the replacement error.');
    check(
      document.querySelector('.viewer').dataset.selectedPart === 'new',
      'Parts did not choose the new assembly’s first part.',
    );
    await waitFor(
      () => document.querySelector('.spatial-pin button[data-part=new]'),
      'Annotations did not follow the new scene.',
    );
    check(
      !document.querySelector('.spatial-pin button[data-part=part]'),
      'Old labels survived scene commit.',
    );
    fixture.observe(previousAnnotations);
    await nextTick();
    check(
      document.querySelector('.spatial-pin button[data-part=new]'),
      'Late old-source observation retired the current labels.',
    );
    fixture.reload('body', 'Body', false);
    await nextTick();
    fixture.loads[3].resolve();
    await waitFor(() => list() === '', 'Empty catalog kept list items.');
    check(
      getComputedStyle(document.querySelector('.parts')).display === 'none',
      'Empty catalog showed a panel.',
    );
    check(
      !document.querySelector('.viewer').dataset.selectedPart,
      'Empty catalog retained selection.',
    );
  } finally {
    fixture.app.unmount();
  }
}

export async function checkCameraClipboardLifetime() {
  setUrl(null);
  const fixture = mount();
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  let finish;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
  });
  try {
    await waitFor(() => !fixture.button.disabled, 'Model did not load.');
    fixture.button.click();
    fixture.fake.frame(pose);
    finish();
    await frame();
    check(
      document.querySelector('.camera-hud [role=status]').textContent === '',
      'Old clipboard completion claimed that the changed view was saved.',
    );
    fixture.button.click();
    finish();
    await waitFor(
      () => document.querySelector('.camera-hud [role=status]').textContent === 'Link copied.',
      'New view was not copied.',
    );
    fixture.fake.frame({ ...pose, distance: 9 });
    await nextTick();
    check(
      document.querySelector('.camera-hud [role=status]').textContent === '',
      'Moving camera retained old copy status.',
    );
  } finally {
    fixture.app.unmount();
    if (descriptor) {
      Object.defineProperty(navigator, 'clipboard', descriptor);
    } else {
      delete navigator.clipboard;
    }
  }
}

export async function checkTemporaryCameraStatus(mode) {
  setUrl(mode === 'syntax' ? 'broken' : mode === 'semantic' ? '0,0,0,0,1,0' : null);
  const fixture = mount();
  const replace = history.replaceState.bind(history);
  const status = () => document.querySelector('.camera-hud [role=status]').textContent;
  try {
    await waitFor(() => !fixture.button.disabled, 'Model did not load.');
    if (mode === 'history') {
      history.replaceState = () => {
        throw new DOMException('denied', 'SecurityError');
      };
      fixture.button.click();
      await waitFor(() => status().includes('Could not save'), 'History failure has no status.');
      check(
        !new URL(location.href).searchParams.has('cam'),
        'Failed history write changed the URL.',
      );
    } else {
      check(status().includes('Invalid camera link'), 'Invalid link has no restore status.');
    }
    const message = status();
    fixture.fake.frame(fixture.viewer.view.getCameraPose());
    await nextTick();
    check(status() === message, 'An unchanged pose retired its status.');
    fixture.fake.frame(pose);
    await nextTick();
    check(status() === '', 'A temporary status survived a different camera view.');
  } finally {
    history.replaceState = replace;
    fixture.app.unmount();
  }
}

export async function checkReactiveSceneLabels() {
  setUrl(null);
  const fixture = mount(true);
  const list = () => document.querySelector('.parts button')?.textContent.trim();
  const annotation = () =>
    document.querySelector('.spatial-pin button[data-part=part]')?.textContent;
  try {
    document.querySelector('[data-mode="parts"]').click();
    fixture.loads[0].resolve();
    await waitFor(() => annotation()?.includes('Part'), 'Initial annotation did not appear.');
    fixture.rename('part', 'Renamed A');
    await waitFor(
      () => list() === 'Renamed A' && annotation()?.includes('Renamed A'),
      'In-place label edit was ignored.',
    );
    fixture.replaceLabels({ part: 'Translated A' });
    await waitFor(
      () => list() === 'Translated A' && annotation()?.includes('Translated A'),
      'Replacing labels was ignored.',
    );
    check(fixture.loadCount === 1, 'Labels triggered a geometry load.');
    fixture.reload('part', 'Model B');
    await nextTick();
    check(list() === 'Translated A', 'Pending model labels leaked through shared part keys.');
    fixture.rename('part', 'Pending B');
    await nextTick();
    check(
      list() === 'Translated A' && annotation()?.includes('Translated A'),
      'Pending label edits relabeled the old scene.',
    );
    fixture.loads[1].reject(new Error('expected translated replacement failure'));
    await waitFor(
      () => document.querySelector('.viewer-error'),
      'Replacement failure was not shown.',
    );
    fixture.rename('part', 'Failed B');
    await nextTick();
    check(list() === 'Translated A', 'Failed model labels replaced the retained catalog.');
    fixture.reload('part', 'Retry B');
    await nextTick();
    fixture.rename('part', 'Latest B');
    await nextTick();
    fixture.loads[2].resolve();
    await waitFor(
      () => list() === 'Latest B' && annotation()?.includes('Latest B'),
      'Commit used labels captured before I/O.',
    );
    fixture.rename('part', 'Translated B');
    await waitFor(
      () => list() === 'Translated B' && annotation()?.includes('Translated B'),
      'Committed replacement lost label reactivity.',
    );
    check(fixture.loadCount === 3, 'Translation caused a fourth geometry load.');
  } finally {
    fixture.app.unmount();
  }
}
