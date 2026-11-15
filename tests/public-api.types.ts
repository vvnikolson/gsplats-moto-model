import type {
  Cross4Parameters,
  OutlineAppearance,
  OutlineControl,
  OutlineControls,
  ParameterDescriptors,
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
  Assert<Absent<ViewerPort<string>, 'dispose'>>,
  Assert<Absent<ViewerPort<string>, 'init'>>,
  Assert<Absent<CanvasViewerPort<string>, 'pick'>>,
  Assert<Absent<CanvasViewerPort<string>, 'requestFrame'>>,
  Assert<Absent<OutlineControl<'cross4', Cross4Parameters>, 'build'>>,
  Assert<Absent<OutlineAppearance, 'colorNode'>>,
  Assert<Absent<OutlineAppearance, 'hiddenOpacityNode'>>,
  Assert<Absent<OutlineAppearance, 'compose'>>,
  Assert<Absent<OutlineControls, 'onChange'>>,
  Assert<
    OutlineControl<
      'cross4',
      Cross4Parameters
    >['parameterDescriptors'] extends ParameterDescriptors<Cross4Parameters>
      ? true
      : false
  >,
];
