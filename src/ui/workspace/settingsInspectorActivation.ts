import type { OutlineControls } from '@/engine/contracts';
import type { AnnotationSettings } from '@/ui/annotations/AnnotationSettings';

/** The mounted panel belongs to one viewer, including while hidden. */
export interface MountedSettingsInspector {
  setVisible(visible: boolean): void;
  dispose(): void;
}

/** Installs the two browser triggers without loading the panel. */
export function bindSettingsInspector(outlines: OutlineControls, annotations: AnnotationSettings) {
  const lifetime = new AbortController();
  let visible = false;
  let suppressed = false;
  let pending: Promise<void> | undefined;
  let panel: MountedSettingsInspector | undefined;

  function syncVisibility(): void {
    const show = visible && !suppressed;
    if (panel) {
      panel.setVisible(show);
    } else if (show && !pending) {
      pending = import('@/ui/workspace/settingsInspector/index')
        .then(({ mountSettingsInspector }) => {
          // Import cannot be cancelled. Use the latest request when it resolves.
          if (visible && !suppressed && !lifetime.signal.aborted) {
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
        visible = !visible;
        syncVisibility();
      }
    },
    { capture: true, signal: lifetime.signal },
  );

  if (new URLSearchParams(window.location.search).has('debug')) {
    visible = true;
    syncVisibility();
  }

  return {
    /** Hiding the HUD preserves the requested panel state and its scroll position. */
    setSuppressed(next: boolean) {
      suppressed = next;
      syncVisibility();
    },
    dispose() {
      lifetime.abort();
      panel?.dispose();
      panel = undefined;
    },
  };
}
