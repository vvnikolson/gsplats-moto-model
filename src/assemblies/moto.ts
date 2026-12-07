import BODY_URL from '/models/moto/body.spz?url';
import CASE_URL from '/models/moto/Case.spz?url';
import CRASH_BARS_URL from '/models/moto/Crash_bars.spz?url';
import EXHAUST_PIPE_URL from '/models/moto/Exhaust_pipe.spz?url';
import REAR_BRAKE_PEDAL_URL from '/models/moto/Rear_brake_pedal.spz?url';
import RIGHT_FOOTPEG_URL from '/models/moto/Right_footpeg.spz?url';
import RIGHT_MIRROR_URL from '/models/moto/Right_mirror.spz?url';
import RIGHT_PASS_FOOTPEG_URL from '/models/moto/Right_pass_footpeg.spz?url';
import type { AssemblyManifest, CameraNavigationLimits } from '../engine/contracts.ts';
import damage from './moto-damage.json' with { type: 'json' };

/** The photo set covers the sides, so keep both manual and animated views near the horizon. */
export const motoNavigationLimits: CameraNavigationLimits = {
  minPolarAngle: Math.PI / 3,
  maxPolarAngle: (2 * Math.PI) / 3,
};

/** All parts share the SPZ axes and the studio calibration. */
export const motoAssembly = {
  parts: [
    { key: 'body', url: BODY_URL, interactive: false },
    {
      key: 'crash_bars',
      url: CRASH_BARS_URL,
      interactive: true,
      viewPreset: { direction: [-1, -0.12, -0.35] },
    },
    {
      key: 'case',
      url: CASE_URL,
      interactive: true,
      viewPreset: { direction: [-0.6, -0.18, 1] },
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
  // The shared rotation flips Y down, then levels the three contacts. Scale uses a 1.55 m wheelbase.
  rootTransform: {
    rotation: [-3.10502127, 0.00120707, 0.06598027],
    position: [0.27667503, -0.0490954, 0.0585035],
    scale: 0.09716229,
  },
  studioContacts: {
    frontWheel: [-7.5599, -0.21645, -5.71554],
    rearWheel: [1.81201, -0.37174, 6.94905],
    sideStand: [0.68935, -0.60004, -1.30164],
  },
} as const satisfies AssemblyManifest<string>;

/** Domain names come from the manifest; numeric GPU IDs remain inside the viewer. */
export type MotoPartKey = (typeof motoAssembly.parts)[number]['key'];

/** Report text can be filled independently of the scan and its camera presets. */
interface DamageReport {
  readonly status: string | null;
  readonly description: string | null;
}

const reports: Readonly<Record<Exclude<MotoPartKey, 'body'>, DamageReport>> = damage;

/** When the same zone appears in two places, both use this inspection order and label. */
const zoneLabels = [
  ['crash_bars', 'Crash bars'],
  ['right_mirror', 'Right mirror'],
  ['case', 'Case'],
  ['exhaust_pipe', 'Exhaust pipe'],
  ['rear_brake_pedal', 'Rear brake pedal'],
  ['right_footpeg', 'Right footpeg'],
  ['right_pass_footpeg', 'Passenger footpeg'],
] as const satisfies readonly (readonly [keyof typeof reports, string])[];

export const motoZones = zoneLabels.map(([key, label]) => ({ key, label, ...reports[key] }));
