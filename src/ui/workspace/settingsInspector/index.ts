import { Pane, type FolderApi } from 'tweakpane';
import type { OutlineControl, OutlineControls, OutlineKind } from '@/engine/index.ts';
import type { AnnotationParameters, AnnotationSettings } from '../../annotations/index.ts';
import type { MountedSettingsInspector } from '../settingsInspectorActivation.ts';
import { bindNumbers, bindValue, type NumericField } from './bindings.ts';

const filters = {
  'Cross · 1 px': 'cross4',
  'Square dilation': 'dilation',
  'DoG · contour + glow': 'pyramid-dog',
} satisfies Record<string, OutlineKind>;

type AnnotationKey = Exclude<keyof AnnotationParameters, 'quorumThreshold'>;

const annotationGroups: Readonly<Record<string, readonly (readonly [AnnotationKey, string])[]>> = {
  Placement: [
    ['stemLength', 'Preferred line'],
    ['maxStemLength', 'Maximum line'],
    ['coveragePadding', 'Model clearance'],
  ],
  Stability: [
    ['stickiness', 'Position hold'],
    ['radialBias', 'Outward bias'],
    ['transitionDuration', 'Transition (ms)'],
  ],
  Optics: [
    ['depthBlur', 'Depth blur'],
    ['occlusionBlur', 'Occlusion blur'],
    ['minOpacity', 'Far opacity'],
    ['depthScaleStrength', 'Depth shrink'],
    ['distanceNear', 'Distance start (radii)'],
    ['distanceFar', 'Distance end (radii)'],
  ],
};

function bindOutlineFilter<K extends string, P extends Record<K, number>>(
  folder: FolderApi,
  container: HTMLElement,
  filter: OutlineControl<OutlineKind, P>,
  labels: Readonly<Record<K, string>>,
  integer?: NoInfer<K>,
): () => void {
  const fields = (Object.keys(labels) as K[]).map((key): NumericField<K> => ({
    folder,
    key,
    label: labels[key],
    ...(key === integer ? { integer: true } : {}),
  }));
  return filter.onChange(bindNumbers(container, filter, fields));
}

/** Mounts the two settings editors using only the viewer's configuration capabilities. */
export function mountSettingsInspector(
  outlines: OutlineControls,
  annotations: AnnotationSettings,
): MountedSettingsInspector {
  const container = document.createElement('aside');
  container.dataset.settingsInspector = '';
  container.setAttribute('aria-label', 'Settings inspector');
  Object.assign(container.style, {
    position: 'fixed',
    right: '12px',
    bottom: '12px',
    width: 'min(320px, calc(100% - 24px))',
    maxHeight: 'min(85dvh, calc(100% - 24px))',
    overflowY: 'auto',
    zIndex: '10',
  });

  const pane = new Pane({ container, title: 'Viewer settings' });
  const subscriptions: (() => void)[] = [];
  let stopFilter: (() => void) | undefined;
  let filterFolder: FolderApi | undefined;

  function setVisible(visible: boolean): void {
    // Keep the scroll layout and folder state while the viewer is being inspected.
    container.inert = !visible;
    container.style.opacity = visible ? '' : '0';
  }

  function dispose(): void {
    setVisible(false);
    for (const unsubscribe of subscriptions) {
      unsubscribe();
    }
    stopFilter?.();
    pane.dispose();
    container.remove();
  }

  try {
    const outline = pane.addFolder({ title: 'Outline' });
    const filter = bindValue(
      outline,
      container,
      () => outlines.selected,
      (value) => outlines.select(value),
      { label: 'Filter', options: filters },
    );
    const color = bindValue(
      outline,
      container,
      () => outlines.appearance.color,
      (value) => outlines.appearance.setColor(value),
      { label: 'Color' },
    );

    function showFilter(): void {
      filter.project();
      stopFilter?.();
      filterFolder?.dispose();
      const folder = outline.addFolder({ title: 'Parameters' });
      filterFolder = folder;
      switch (outlines.selected) {
        case 'cross4':
          stopFilter = bindOutlineFilter(folder, container, outlines.cross4, {
            threshold: 'Threshold',
          });
          break;
        case 'dilation':
          stopFilter = bindOutlineFilter(
            folder,
            container,
            outlines.dilation,
            { threshold: 'Threshold', radius: 'Radius (px)' },
            'radius',
          );
          break;
        case 'pyramid-dog':
          stopFilter = bindOutlineFilter(folder, container, outlines.pyramid, {
            maskSmoothing: 'Mask smoothing',
            thresholdLow: 'Low threshold',
            thresholdHigh: 'High threshold',
            coreRadius: 'Core radius (px)',
            coreGain: 'Core gain',
            nearWeight: 'Near glow',
            farWeight: 'Far glow',
          });
          break;
      }
    }

    showFilter();
    subscriptions.push(
      outlines.onSelectionChange(showFilter),
      outlines.appearance.onChange(() => color.project()),
    );

    const annotationFolder = pane.addFolder({ title: 'Annotations', expanded: false });
    const fields = Object.entries(annotationGroups).flatMap(([title, entries]) => {
      const folder = annotationFolder.addFolder({ title, expanded: title === 'Placement' });
      return entries.map(([key, label]) => ({ folder, key, label }));
    });
    const quorum = bindValue(
      annotationFolder,
      container,
      () => annotations.parameters.quorumThreshold,
      (value) => annotations.configure({ ...annotations.parameters, quorumThreshold: value }),
      {
        label: 'Visibility quorum',
        options: { '25%': 0.25, '50%': 0.5, '75%': 0.75 },
      },
    );
    annotationFolder.addButton({ title: 'Reset annotations' }).on('click', () => {
      if (!container.inert) {
        annotations.reset();
      }
    });
    const projectNumbers = bindNumbers(container, annotations, fields);
    subscriptions.push(
      annotations.onChange(() => {
        projectNumbers();
        quorum.project();
      }),
    );

    document.body.appendChild(container);
    return { setVisible, dispose };
  } catch (error: unknown) {
    dispose();
    throw error;
  }
}
