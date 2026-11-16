import type { AnnotationPart, AnnotationSnapshot, RegionAnnotation } from '../../engine/index.ts';
import type { Point2 } from '../../math/index.ts';
import type { AnnotationSettings, AnnotationParameters } from './AnnotationSettings.ts';
import {
  SpatialPinLayout,
  type SpatialPinGeometry,
  type SpatialPinViewport,
} from '../../math/index.ts';

/** Natural label dimensions, supplied in manifest order by the UI. */
export interface SpatialPinSize<K extends string> {
  readonly partKey: K;
  readonly width: number;
  readonly height: number;
}

/** Fixed input capabilities. The presenter has no Vue, DOM, camera or renderer dependency. */
export interface AnnotationPresentationOptions<K extends string> {
  readonly settings: AnnotationSettings;
  readonly snapshot: () => AnnotationSnapshot<K>;
  readonly viewport: () => SpatialPinViewport;
  readonly sizes: () => readonly SpatialPinSize<K>[];
  readonly selected: () => K | null;
  /** Null admits all parts; an empty list admits none. Applied before reserving layout slots. */
  readonly allowedParts?: () => readonly K[] | null;
  /** Defaults to true. Disabling blur keeps placement, visibility and optical scale unchanged. */
  readonly blurEnabled?: () => boolean;
  readonly reducedMotion: () => boolean;
}

/** Fully resolved display geometry. The DOM must not animate these values independently. */
export interface PresentedAnnotation<K extends string> extends SpatialPinGeometry {
  readonly partKey: K;
  readonly regionId: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly leaderX: number;
  readonly leaderY: number;
  readonly opacity: number;
  readonly blur: number;
  readonly zIndex: number;
  readonly interactive: boolean;
}

/** A display update and whether the local driver needs another animation frame. */
export interface AnnotationPresentationResult<K extends string> {
  readonly sourceId: string | null;
  readonly pins: readonly PresentedAnnotation<K>[];
  readonly animating: boolean;
}

/** A held region may have no room for a label. Hidden pins have no slot or fade history. */
interface HiddenPinState {
  readonly phase: 'hidden';
  readonly regionId: number | null;
}

/** Placed phases always have a region and slot; visible presence is exactly one. */
interface PlacedPinState {
  readonly phase: 'entering' | 'visible' | 'region-out' | 'relocate-out';
  readonly regionId: number;
  readonly offset: Point2;
  readonly presence: number;
  readonly visibility: number;
}

type PinState = HiddenPinState | PlacedPinState;

/** Writable only while building this pass; never retained after publication. */
type PinDraft<K extends string> = {
  -readonly [P in keyof PresentedAnnotation<K>]: PresentedAnnotation<K>[P];
};

export const EMPTY_ANNOTATION_PRESENTATION: AnnotationPresentationResult<never> = Object.freeze({
  sourceId: null,
  pins: Object.freeze([]),
  animating: false,
});

function smoothstep(min: number, max: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return t * t * (3 - 2 * t);
}

/** Keep an eligible anchor. Only choose a replacement once the caller has retired the old one. */
function chooseRegion<K extends string>(
  part: AnnotationPart<K>,
  heldRegionId: number | null,
  quorum: number,
): RegionAnnotation | null {
  let best: RegionAnnotation | null = null;
  for (const region of part.regions) {
    if (region.visibility < quorum) {
      continue;
    }
    if (region.regionId === heldRegionId) {
      return region;
    }
    if (
      !best ||
      region.visibility > best.visibility ||
      (region.visibility === best.visibility &&
        (region.depth < best.depth ||
          (region.depth === best.depth && region.regionId < best.regionId)))
    ) {
      best = region;
    }
  }
  return best;
}

/** Chooses regions, retains local positions and owns every visible transition. */
export class AnnotationPresentation<K extends string> {
  readonly #options: AnnotationPresentationOptions<K>;
  #states = new Map<K, PinState>();
  #sourceId: string | null = null;
  #parameters: Readonly<AnnotationParameters> | null = null;
  #timeMs: number | null = null;

  constructor(options: AnnotationPresentationOptions<K>) {
    this.#options = options;
  }

  /** Clears motion when the source or viewport lifetime ends, without resetting settings. */
  reset(): void {
    this.#states.clear();
    this.#sourceId = null;
    this.#parameters = null;
    this.#timeMs = null;
  }

  /** Idle time is not animation time. Repeated timestamps still apply fresh projections. */
  advance(timeMs: number): AnnotationPresentationResult<K> {
    const snapshot = this.#options.snapshot();
    const viewport = this.#options.viewport();
    if (snapshot.sourceId !== this.#sourceId) {
      this.reset();
      this.#sourceId = snapshot.sourceId;
    }
    if (viewport.width <= 0 || viewport.height <= 0 || snapshot.sourceId === null) {
      this.reset();
      return EMPTY_ANNOTATION_PRESENTATION;
    }
    const p = this.#options.settings.parameters;
    const previous = this.#parameters;
    const geometryChanged =
      previous === null ||
      previous.stemLength !== p.stemLength ||
      previous.maxStemLength !== p.maxStemLength ||
      previous.coveragePadding !== p.coveragePadding ||
      previous.radialBias !== p.radialBias;
    this.#parameters = p;
    const duration = this.#options.reducedMotion() ? 0 : p.transitionDuration;
    const now = this.#timeMs === null ? timeMs : Math.max(timeMs, this.#timeMs);
    const dt = this.#timeMs === null ? 0 : now - this.#timeMs;
    const amount = duration === 0 ? 1 : 1 - Math.exp(-dt / (duration / 3));
    const fadeStep = duration === 0 ? 1 : (2 * dt) / duration;
    const layout = new SpatialPinLayout(viewport, snapshot.coverage, p);
    const selected = this.#options.selected();
    const allowedParts = this.#options.allowedParts?.() ?? null;
    const allowed = allowedParts === null ? null : new Set(allowedParts);
    const sizes = this.#options
      .sizes()
      .filter((size) => allowed === null || allowed.has(size.partKey));
    const parts = new Map(snapshot.parts.map((part) => [part.partKey, part]));
    const admittedKeys = new Set(sizes.map((size) => size.partKey));
    for (const key of this.#states.keys()) {
      if (!parts.has(key) || !admittedKeys.has(key)) {
        this.#states.delete(key);
      }
    }
    const drafts: (PinDraft<K> | undefined)[] = [];
    const depths: number[] = [];
    const depthOrder: number[] = [];
    let animating = false;

    // Selected priority changes traversal, not the placement path or output order.
    const place = (index: number): void => {
      const size = sizes[index]!;
      const part = parts.get(size.partKey);
      if (!part) {
        return;
      }
      let state: PinState = this.#states.get(size.partKey) ?? {
        phase: 'hidden',
        regionId: null,
      };
      const current = part.regions.find((region) => region.regionId === state.regionId);
      let region =
        current && state.phase !== 'hidden' && duration > 0
          ? current
          : chooseRegion(part, state.regionId, p.quorumThreshold);
      if (!region || region.regionId !== state.regionId) {
        state = { phase: 'hidden', regionId: region?.regionId ?? null };
      }

      // A region-out completion may re-enter here once, with a fresh unplaced region.
      // Admission below consumes that step: the outgoing interval never fades the new slot in.
      while (region) {
        let visibility =
          state.phase === 'hidden'
            ? region.visibility
            : state.visibility + (region.visibility - state.visibility) * amount;
        if (Math.abs(region.visibility - visibility) < 0.001) {
          visibility = region.visibility;
        }
        const effect = Math.max(
          region.depth,
          smoothstep(p.distanceNear, p.distanceFar, region.cameraDistance),
        );
        const geometry: SpatialPinGeometry = {
          anchorX: region.u * viewport.width,
          anchorY: region.v * viewport.height,
          width: size.width,
          height: size.height,
          scale: (1 - p.depthScaleStrength * effect) * (0.9 + 0.1 * visibility),
        };
        const eligible = region.visibility >= p.quorumThreshold;
        let target = eligible
          ? layout.find(
              geometry,
              snapshot.modelCenter,
              geometryChanged || state.phase === 'hidden' ? null : state.offset,
            )
          : state.phase === 'hidden'
            ? null
            : state.offset;

        if (state.phase !== 'hidden' && !layout.isValid(geometry, state.offset)) {
          // Live cap edits shorten a safe slot immediately instead of repeatedly fading it out.
          const shortened = layout.shorten(geometry, state.offset);
          if (shortened) {
            state = { ...state, offset: shortened };
          } else if (target && layout.canMove(geometry, state.offset, target)) {
            state = { ...state, offset: target };
          } else {
            state = { phase: 'hidden', regionId: region.regionId };
          }
        }
        if (!eligible) {
          target = state.phase === 'hidden' ? null : state.offset;
        }
        if (!target) {
          state = { phase: 'hidden', regionId: region.regionId };
          if (!eligible) {
            region = chooseRegion(part, null, p.quorumThreshold);
            state = { phase: 'hidden', regionId: region?.regionId ?? null };
            continue;
          }
          break;
        }

        if (state.phase === 'hidden') {
          // This slot did not exist during dt, even if other pins were already animating.
          state = {
            phase: duration === 0 ? 'visible' : 'entering',
            regionId: region.regionId,
            offset: target,
            presence: duration === 0 ? 1 : 0,
            visibility,
          };
        } else {
          let phase: PlacedPinState['phase'] = eligible
            ? state.phase === 'region-out'
              ? 'entering'
              : state.phase
            : 'region-out';
          let offset = state.offset;
          let presence = state.presence;
          if (eligible) {
            if (layout.canMove(geometry, offset, target)) {
              if (phase === 'relocate-out') {
                phase = 'entering';
              }
              const distance = Math.hypot(target.x - offset.x, target.y - offset.y);
              offset =
                distance <= 0.1
                  ? target
                  : {
                      x: offset.x + (target.x - offset.x) * amount,
                      y: offset.y + (target.y - offset.y) * amount,
                    };
            } else {
              phase = 'relocate-out';
            }
          }
          if (duration === 0) {
            phase = 'visible';
            presence = 1;
            offset = target;
          } else {
            switch (phase) {
              case 'region-out':
                presence = Math.max(0, presence - fadeStep);
                break;
              case 'relocate-out':
                presence = Math.max(0, presence - fadeStep);
                if (presence === 0) {
                  offset = target;
                  phase = 'entering';
                }
                break;
              case 'entering':
                presence = Math.min(1, presence + fadeStep);
                if (presence === 1) {
                  phase = 'visible';
                }
                break;
              case 'visible':
                presence = 1;
                break;
              default:
                phase satisfies never;
            }
          }
          if (phase === 'region-out' && presence === 0) {
            region = chooseRegion(part, null, p.quorumThreshold);
            state = { phase: 'hidden', regionId: region?.regionId ?? null };
            continue;
          }
          state = { phase, regionId: region.regionId, offset, presence, visibility };
        }
        if (!layout.isValid(geometry, state.offset)) {
          state = { phase: 'hidden', regionId: region.regionId };
          break;
        }
        const leader = layout.leader(geometry, state.offset);
        layout.reserve(geometry, state.offset);
        const active = size.partKey === selected;
        drafts[index] = {
          ...geometry,
          partKey: size.partKey,
          regionId: region.regionId,
          offsetX: state.offset.x,
          offsetY: state.offset.y,
          leaderX: leader.x,
          leaderY: leader.y,
          opacity: state.presence * (active ? 1 : (1 - (1 - p.minOpacity) * effect) * visibility),
          blur:
            active || this.#options.blurEnabled?.() === false
              ? 0
              : Math.max(p.depthBlur * effect ** 2, p.occlusionBlur * (1 - visibility) ** 2),
          zIndex: 0,
          interactive:
            eligible &&
            state.presence > 0.01 &&
            state.phase !== 'relocate-out' &&
            state.phase !== 'region-out',
        };
        depths[index] = region.depth;
        depthOrder.push(index);
        animating ||=
          state.phase !== 'visible' ||
          visibility !== region.visibility ||
          (eligible && Math.hypot(target.x - state.offset.x, target.y - state.offset.y) > 0.1);
        break;
      }
      this.#states.set(size.partKey, state);
    };

    const selectedIndex = sizes.findIndex((size) => size.partKey === selected);
    if (selectedIndex !== -1) {
      place(selectedIndex);
    }
    for (let index = 0; index < sizes.length; index++) {
      if (index !== selectedIndex) {
        place(index);
      }
    }
    // The stable depth tie-break is the placement order: selected first, then manifest order.
    depthOrder.sort((a, b) => depths[b]! - depths[a]!);
    for (let rank = 0; rank < depthOrder.length; rank++) {
      const pin = drafts[depthOrder[rank]!]!;
      pin.zIndex = rank + 1;
      Object.freeze(pin);
    }
    const pins = Object.freeze(drafts.filter((pin) => pin !== undefined));
    // Ending the interval drops the idle gap without keeping a second animating flag.
    this.#timeMs = animating ? now : null;
    return Object.freeze({ sourceId: snapshot.sourceId, pins, animating });
  }
}
