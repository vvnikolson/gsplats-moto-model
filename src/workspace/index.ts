import { CanvasViewer } from './CanvasViewer.ts';
import type { CanvasViewerFactory, CanvasViewerOptions, CanvasViewerPort } from './contracts.ts';

export type {
  CanvasViewerFactory,
  CanvasViewerOptions,
  CanvasViewerPort,
  ViewerDiagnostics,
} from './contracts.ts';
export { resolveViewerDiagnostics } from './threeInspector.ts';

/** Browser composition entry. The returned host exposes only application capabilities. */
export const createCanvasViewer: CanvasViewerFactory = <K extends string>(
  options: CanvasViewerOptions,
): CanvasViewerPort<K> => {
  const viewer = new CanvasViewer<K>(options);
  return Object.freeze({
    outlines: viewer.outlines,
    init: () => viewer.init(),
    loadAssembly: (manifest) => viewer.loadAssembly(manifest),
    setHighlightedParts: (state) => viewer.setHighlightedParts(state),
    focusPart: (key) => viewer.focusPart(key),
    onAnnotations: (callback) => viewer.onAnnotations(callback),
    onPartPointerEvent: (callback) => viewer.onPartPointerEvent(callback),
    dispose: () => viewer.dispose(),
  } satisfies CanvasViewerPort<K>);
};
