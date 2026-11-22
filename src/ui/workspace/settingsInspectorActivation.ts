import type { OutlineControls, UnsubscribeFn } from '@/engine/contracts.ts';
import type { AnnotationSettings } from '../annotations/AnnotationSettings.ts';

/** The mounted panel belongs to one viewer, including while hidden. */
export interface MountedSettingsInspector {
  setVisible(visible: boolean): void;
  dispose(): void;
}

/** Installs the two browser triggers without loading the panel. */
export function bindSettingsInspector(
  outlines: OutlineControls,
  annotations: AnnotationSettings,
): UnsubscribeFn {
  const lifetime = new AbortController();
  let visible = false;
  let pending: Promise<void> | undefined;
  let panel: MountedSettingsInspector | undefined;

  function setVisible(next: boolean): void {
    visible = next;
    if (panel) {
      panel.setVisible(next);
    } else if (next && !pending) {
      pending = import('./settingsInspector/index.ts')
        .then(({ mountSettingsInspector }) => {
          // Import cannot be cancelled. Use the latest request when it resolves.
          if (visible && !lifetime.signal.aborted) {
            panel = mountSettingsInspector(outlines, annotations);
          }
        })
        .catch((error: unknown) => {
          visible = false;
          console.error('Could not open settings inspector.', error);
        })
        .finally(() => {
          pending = undefined;
        });
    }
  }

  window.addEventListener(
    'keydown',
    (event) => {
      if (
        event.code !== 'KeyD' ||
        !event.ctrlKey ||
        !event.shiftKey ||
        event.altKey ||
        event.metaKey
      ) {
        return;
      }
      event.preventDefault();
      if (!event.repeat) {
        setVisible(!visible);
      }
    },
    { capture: true, signal: lifetime.signal },
  );

  if (new URLSearchParams(window.location.search).has('debug')) {
    setVisible(true);
  }

  return () => {
    lifetime.abort();
    panel?.dispose();
    panel = undefined;
  };
}
