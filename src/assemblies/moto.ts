import BODY_URL from '/models/moto/body.spz?url';
import CASE_URL from '/models/moto/Case.spz?url';
import CRASH_BARS_URL from '/models/moto/Crash_bars.spz?url';
import EXHAUST_PIPE_URL from '/models/moto/Exhaust_pipe.spz?url';
import REAR_BRAKE_PEDAL_URL from '/models/moto/Rear_brake_pedal.spz?url';
import RIGHT_FOOTPEG_URL from '/models/moto/Right_footpeg.spz?url';
import RIGHT_MIRROR_URL from '/models/moto/Right_mirror.spz?url';
import RIGHT_PASS_FOOTPEG_URL from '/models/moto/Right_pass_footpeg.spz?url';
import type { AssemblyManifest } from '../viewer/contracts.ts';

/** The files are already aligned. Only the shared Y-down root needs correction. */
export const motoAssembly = {
  parts: [
    { key: 'body', url: BODY_URL, interactive: false },
    { key: 'case', url: CASE_URL, interactive: true },
    { key: 'crash_bars', url: CRASH_BARS_URL, interactive: true },
    { key: 'exhaust_pipe', url: EXHAUST_PIPE_URL, interactive: true },
    { key: 'rear_brake_pedal', url: REAR_BRAKE_PEDAL_URL, interactive: true },
    { key: 'right_footpeg', url: RIGHT_FOOTPEG_URL, interactive: true },
    { key: 'right_mirror', url: RIGHT_MIRROR_URL, interactive: true },
    { key: 'right_pass_footpeg', url: RIGHT_PASS_FOOTPEG_URL, interactive: true },
  ],
  rootTransform: { rotation: [Math.PI, 0, 0] },
} as const satisfies AssemblyManifest<string>;

/** Domain names come from the manifest; numeric GPU IDs remain inside the viewer. */
export type MotoPartKey = (typeof motoAssembly.parts)[number]['key'];
