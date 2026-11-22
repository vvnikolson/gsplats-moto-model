import { Pane, type FolderApi } from 'tweakpane';
import type { OutlineControls, OutlineKind } from '@/engine/contracts.ts';
import {
  ANNOTATION_PARAMETER_DESCRIPTORS,
  type AnnotationNumericParameter,
  type AnnotationSettings,
} from '../../annotations/AnnotationSettings.ts';
import type { MountedSettingsInspector } from '../settingsInspectorActivation.ts';
import { bindNumbers, bindValue, type NumericSettings } from './bindings.ts';

const filters = {
  'DoG · contour + glow': 'pyramid-dog',
  'Cross · 1 px': 'cross4',
} satisfies Record<string, OutlineKind>;

const annotationGroups: Readonly<
  Record<string, readonly (readonly [AnnotationNumericParameter, string])[]>
> = {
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

function bindOutlineFilter<K extends string>(
  folder: FolderApi,
  container: HTMLElement,
  settings: NumericSettings<K>,
  labels: Readonly<Record<K, string>>,
  write: (key: K, value: number) => void,
): () => void {
  const fields = (Object.keys(labels) as K[]).map((key) => ({
    folder,
    key,
    label: labels[key],
  }));
  return bindNumbers(container, settings, fields, write);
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
    pane.dispose();
    container.remove();
  }

  try {
    const outline = pane.addFolder({ title: 'Outline' });
    const filter = bindValue(
      outline,
      container,
      () => outlines.snapshot.selected,
      (value) => outlines.select(value),
      { label: 'Filter', options: filters },
    );
    const color = bindValue(
      outline,
      container,
      () => outlines.snapshot.color,
      (value) => outlines.configure({ color: value }),
      { label: 'Color' },
    );

    let filterFolder: FolderApi | undefined;
    function showFilter(kind: OutlineKind): () => void {
      filterFolder?.dispose();
      const folder = outline.addFolder({ title: 'Parameters' });
      filterFolder = folder;
      if (kind === 'cross4') {
        return bindOutlineFilter(
          folder,
          container,
          {
            get parameters() {
              return outlines.snapshot.cross4;
            },
            parameterDescriptors: outlines.parameterDescriptors.cross4,
          },
          { threshold: 'Threshold' },
          (key, value) => outlines.configure({ cross4: { [key]: value } }),
        );
      }
      const descriptors = outlines.parameterDescriptors.pyramid;
      return bindOutlineFilter(
        folder,
        container,
        {
          get parameters() {
            return outlines.snapshot.pyramid;
          },
          get parameterDescriptors() {
            const { thresholdLow, thresholdHigh } = outlines.snapshot.pyramid;
            const low = descriptors.thresholdLow;
            const high = descriptors.thresholdHigh;
            // Keep API values reachable even when the gap is smaller than the slider step.
            return {
              ...descriptors,
              thresholdLow: { ...low, max: Math.max(thresholdLow, thresholdHigh - low.step) },
              thresholdHigh: { ...high, min: Math.min(thresholdHigh, thresholdLow + high.step) },
            };
          },
        },
        {
          maskSmoothing: 'Mask smoothing',
          thresholdLow: 'Low threshold',
          thresholdHigh: 'High threshold',
          coreRadius: 'Core radius (px)',
          coreGain: 'Core gain',
          nearWeight: 'Near glow',
          farWeight: 'Far glow',
        },
        (key, value) => outlines.configure({ pyramid: { [key]: value } }),
      );
    }

    let shown = outlines.snapshot;
    let projectFilter = showFilter(shown.selected);
    subscriptions.push(
      outlines.onChange(() => {
        const next = outlines.snapshot;
        const previous = shown;
        shown = next;
        if (next.selected !== previous.selected) {
          filter.project(next.selected);
          projectFilter = showFilter(next.selected);
        } else if (
          next.selected === 'cross4'
            ? next.cross4 !== previous.cross4
            : next.pyramid !== previous.pyramid
        ) {
          projectFilter();
        }
        if (next.color !== previous.color) {
          color.project(next.color);
        }
      }),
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
      (value) => annotations.configure({ quorumThreshold: value }),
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
    const projectNumbers = bindNumbers(
      container,
      {
        get parameters() {
          return annotations.parameters;
        },
        get parameterDescriptors() {
          const base = ANNOTATION_PARAMETER_DESCRIPTORS;
          const { stemLength, maxStemLength, distanceNear, distanceFar } = annotations.parameters;
          const near = base.distanceNear;
          const far = base.distanceFar;
          // Keep current values reachable even when the gap is smaller than one slider step.
          return {
            ...base,
            stemLength: { ...base.stemLength, max: Math.min(base.stemLength.max, maxStemLength) },
            maxStemLength: {
              ...base.maxStemLength,
              min: Math.max(base.maxStemLength.min, stemLength),
            },
            distanceNear: {
              ...near,
              max: Math.min(near.max, Math.max(distanceNear, distanceFar - near.step)),
            },
            distanceFar: {
              ...far,
              min: Math.max(far.min, Math.min(distanceFar, distanceNear + far.step)),
            },
          };
        },
      },
      fields,
      (key, value) => annotations.configure({ [key]: value }),
    );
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
