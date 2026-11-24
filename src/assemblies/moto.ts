import BODY_URL from '/models/moto/body.spz?url';
import CASE_URL from '/models/moto/Case.spz?url';
import CRASH_BARS_URL from '/models/moto/Crash_bars.spz?url';
import EXHAUST_PIPE_URL from '/models/moto/Exhaust_pipe.spz?url';
import REAR_BRAKE_PEDAL_URL from '/models/moto/Rear_brake_pedal.spz?url';
import RIGHT_FOOTPEG_URL from '/models/moto/Right_footpeg.spz?url';
import RIGHT_MIRROR_URL from '/models/moto/Right_mirror.spz?url';
import RIGHT_PASS_FOOTPEG_URL from '/models/moto/Right_pass_footpeg.spz?url';
import type { AssemblyManifest, CameraNavigationLimits } from '../engine/contracts.ts';

/** The photo set covers the sides, so keep both manual and animated views near the horizon. */
export const motoNavigationLimits: CameraNavigationLimits = {
  minPolarAngle: Math.PI / 3,
  maxPolarAngle: (2 * Math.PI) / 3,
};

/** The files are already aligned. Only the shared Y-down root needs correction. */
export const motoAssembly = {
  parts: [
    { key: 'body', url: BODY_URL, interactive: false },
    {
      key: 'case',
      url: CASE_URL,
      interactive: true,
      viewPreset: { direction: [-0.6, -0.18, 1] },
    },
    {
      key: 'crash_bars',
      url: CRASH_BARS_URL,
      interactive: true,
      viewPreset: { direction: [-1, -0.12, -0.35] },
    },
    {
      key: 'exhaust_pipe',
      url: EXHAUST_PIPE_URL,
      interactive: true,
      viewPreset: { direction: [-1, -0.08, 0.25] },
    },
    {
      key: 'rear_brake_pedal',
      url: REAR_BRAKE_PEDAL_URL,
      interactive: true,
      viewPreset: { direction: [-1, -0.18, -0.2], distanceFactor: 1.35 },
    },
    {
      key: 'right_footpeg',
      url: RIGHT_FOOTPEG_URL,
      interactive: true,
      viewPreset: { direction: [-1, -0.12, -0.1], distanceFactor: 1.6 },
    },
    {
      key: 'right_mirror',
      url: RIGHT_MIRROR_URL,
      interactive: true,
      viewPreset: { direction: [-1, -0.1, -0.15], distanceFactor: 1.2 },
    },
    {
      key: 'right_pass_footpeg',
      url: RIGHT_PASS_FOOTPEG_URL,
      interactive: true,
      viewPreset: { direction: [-1, -0.12, 0.2] },
    },
  ],
  rootTransform: { rotation: [Math.PI, 0, 0] },
} as const satisfies AssemblyManifest<string>;

/** Domain names come from the manifest; numeric GPU IDs remain inside the viewer. */
export type MotoPartKey = (typeof motoAssembly.parts)[number]['key'];

export const motoPartLabels: Readonly<Record<MotoPartKey, string>> = {
  body: 'Body',
  case: 'Case',
  crash_bars: 'Crash bars',
  exhaust_pipe: 'Exhaust pipe',
  rear_brake_pedal: 'Rear brake pedal',
  right_footpeg: 'Right footpeg',
  right_mirror: 'Right mirror',
  right_pass_footpeg: 'Passenger footpeg',
};
