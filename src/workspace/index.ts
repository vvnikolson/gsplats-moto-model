import { CanvasViewer } from './CanvasViewer.ts';
import type { CanvasViewerFactory, CanvasViewerOptions, CanvasViewerPort } from './contracts.ts';

export type {
  CanvasInputMode,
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
  return new CanvasViewer<K>(options);
};
