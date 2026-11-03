import type {
  Cross4Parameters,
  OutlineAppearance,
  OutlineControl,
  ViewerPort,
} from '../src/engine/index.ts';
import type { CanvasViewerPort } from '../src/workspace/index.ts';

type Assert<T extends true> = T;
type Absent<T, K extends PropertyKey> = K extends keyof T ? false : true;

/** These assertions compile only while application capabilities stay closed. */
export type ClosedApplicationAPI = [
  Assert<Absent<ViewerPort<string>, 'renderer'>>,
  Assert<Absent<ViewerPort<string>, 'camera'>>,
  Assert<Absent<ViewerPort<string>, 'scene'>>,
  Assert<Absent<ViewerPort<string>, 'render'>>,
  Assert<Absent<CanvasViewerPort<string>, 'pick'>>,
  Assert<Absent<CanvasViewerPort<string>, 'requestFrame'>>,
  Assert<Absent<OutlineControl<'cross4', Cross4Parameters>, 'build'>>,
  Assert<Absent<OutlineAppearance, 'colorNode'>>,
  Assert<Absent<OutlineAppearance, 'hiddenOpacityNode'>>,
];
