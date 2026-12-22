import type { AssemblyManifest, CameraNavigationLimits } from '@/engine/contracts';
import damage from '@/assemblies/moto-damage.json' with { type: 'json' };

const modelBaseUrl = (
  import.meta.env.VITE_MODEL_BASE_URL?.trim() || `${import.meta.env.BASE_URL}models/moto`
).replace(/\/+$/, '');

function modelUrl(filename: string): string {
  return `${modelBaseUrl}/${filename}`;
}

/** The photo set covers the sides, so keep both manual and animated views near the horizon. */
export const motoNavigationLimits: CameraNavigationLimits = {
  minPolarAngle: Math.PI / 3,
  maxPolarAngle: (2 * Math.PI) / 3,
};

/** All parts share the SPZ axes and the studio calibration. */
export const motoAssembly = {
  parts: [
    { key: 'body', url: modelUrl('body.spz'), interactive: false },
    {
      key: 'crash_bars',
      url: modelUrl('Crash_bars.spz'),
      interactive: true,
      viewPreset: { direction: [-1, -0.12, -0.35] },
    },
    {
      key: 'case',
      url: modelUrl('Case.spz'),
      interactive: true,
      viewPreset: { direction: [-0.6, -0.18, 1] },
    },
    {
      key: 'exhaust_pipe',
      url: modelUrl('Exhaust_pipe.spz'),
      interactive: true,
      viewPreset: { direction: [-1, -0.08, 0.25] },
    },
    {
      key: 'rear_brake_pedal',
      url: modelUrl('Rear_brake_pedal.spz'),
      interactive: true,
      viewPreset: { direction: [-1, -0.18, -0.2], distanceFactor: 1.35 },
    },
    {
      key: 'right_footpeg',
      url: modelUrl('Right_footpeg.spz'),
      interactive: true,
      viewPreset: { direction: [-1, -0.12, -0.1], distanceFactor: 1.6 },
    },
    {
      key: 'right_mirror',
      url: modelUrl('Right_mirror.spz'),
      interactive: true,
      viewPreset: { direction: [-1, -0.1, -0.15], distanceFactor: 1.2 },
    },
    {
      key: 'right_pass_footpeg',
      url: modelUrl('Right_pass_footpeg.spz'),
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
