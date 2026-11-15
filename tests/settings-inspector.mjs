import { AnnotationSettings } from '../src/ui/annotations/AnnotationSettings.ts';
import { bindSettingsInspector } from '../src/ui/workspace/settingsInspectorActivation.ts';
import { fakeHost } from './fake-host.ts';

export function mountInspector() {
  const { outlines } = fakeHost().createViewer().view;
  const annotations = new AnnotationSettings();
  let writes = 0;
  const configure = annotations.configure.bind(annotations);
  annotations.configure = (value) => {
    writes++;
    configure(value);
  };
  const dispose = bindSettingsInspector(outlines, annotations);
  const button = document.createElement('button');
  button.textContent = 'Dispose inspector';
  button.addEventListener('click', dispose);
  document.querySelector('#app').append(button);
  return {
    outlines,
    annotations,
    dispose,
    get writes() {
      return writes;
    },
  };
}

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function toggle() {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { code: 'KeyD', ctrlKey: true, shiftKey: true }),
  );
}

export async function runSettingsInspectorChecks() {
  const fixture = mountInspector();
  const { outlines, annotations, dispose } = fixture;
  try {
    toggle();
    const deadline = performance.now() + 5000;
    let panel;
    while (!(panel = document.querySelector('[data-settings-inspector]'))) {
      check(performance.now() < deadline, 'Inspector did not mount.');
      await new Promise(requestAnimationFrame);
    }
    const row = (label) =>
      [...panel.querySelectorAll('.tp-lblv_l')]
        .find((element) => element.textContent === label)
        ?.closest('.tp-lblv');
    const input = (label) => row(label).querySelector('input');
    function edit(element, value) {
      element.value = value;
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }

    const threshold = input('Threshold');
    edit(threshold, '0.4275');
    check(outlines.cross4.parameters.threshold === 0.4275, 'Outline value was rounded.');
    outlines.cross4.configure({ threshold: 2.375 });
    check(threshold.value === '2.375', 'Disjoint range clamped the owner value.');
    edit(threshold, '2.45');
    check(outlines.cross4.parameters.threshold === 2.45, 'Disjoint range was not applied.');
    outlines.cross4.configure({ threshold: 0.4275 });
    check(threshold.value === '0.4275', 'Moving the range down clamped the owner value.');
    const filter = row('Filter').querySelector('select');
    filter.selectedIndex = 1;
    filter.dispatchEvent(new Event('change', { bubbles: true }));
    check(outlines.selected === 'dilation' && input('Radius (px)'), 'Filter did not switch.');
    edit(input('Radius (px)'), '4.2');
    check(Number.isInteger(outlines.dilation.parameters.radius), 'Radius lost its discrete step.');
    outlines.select('cross4');
    check(input('Threshold').value === '0.4275', 'Filter settings were lost after switching.');

    const near = input('Distance start (radii)');
    const far = input('Distance end (radii)');
    annotations.configure({
      ...annotations.parameters,
      distanceNear: 0.5,
      distanceFar: 0.5000000000000001,
    });
    check(
      near.disabled && near.value === '0.5',
      'A locked range must keep the same disabled field.',
    );
    check(far.value === '0.5000000000000001', 'Programmatic fractions were rounded.');
    check(fixture.writes === 1, 'Projection wrote back to settings.');
    annotations.configure({ ...annotations.parameters, distanceNear: 10, distanceFar: 15 });
    check(!near.disabled && near.value === '10' && far.value === '15', 'Range did not reopen.');
    check(near === input('Distance start (radii)'), 'Range change replaced the field.');
    check(fixture.writes === 2, 'Range update wrote back to settings.');
    edit(near, '10.125');
    check(
      fixture.writes === 3 && annotations.parameters.distanceNear === 10.125,
      'Edit must configure once.',
    );

    // Tweakpane listens on document for the remainder of a drag after mousedown.
    const track = row('Threshold').querySelector('.tp-sldv_t');
    track.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 20 }));
    const beforeHide = outlines.cross4.parameters.threshold;
    toggle();
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 50 }));
    document.dispatchEvent(new MouseEvent('mouseup', { clientX: 50 }));
    check(outlines.cross4.parameters.threshold === beforeHide, 'A hidden drag changed the filter.');
    toggle();
    check(
      panel === document.querySelector('[data-settings-inspector]'),
      'Show remounted the panel.',
    );
    check(Number(input('Threshold').value) === beforeHide, 'Show restored a stale value.');

    const quorum = row('Visibility quorum').querySelector('select');
    quorum.selectedIndex = 2;
    quorum.dispatchEvent(new Event('change', { bubbles: true }));
    check(annotations.parameters.quorumThreshold === 0.75, 'Quorum did not configure settings.');
    [...panel.querySelectorAll('button')]
      .find((button) => button.textContent === 'Reset annotations')
      .click();
    check(near.value === '2' && quorum.selectedIndex === 1, 'Reset left stale controls.');
  } finally {
    dispose();
  }
}
