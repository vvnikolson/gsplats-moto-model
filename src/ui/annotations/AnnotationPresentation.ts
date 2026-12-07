import type {
  AnnotationPart,
  AnnotationSnapshot,
  RegionAnnotation,
} from '../../engine/annotations/index.ts';
import {
  SpatialPinLayout,
  type SpatialPinGeometry,
  type SpatialPinViewport,
} from '../../math/pin-solver.ts';
import type { Point2 } from '../../math/polygon.ts';
import type { AnnotationParameters } from './AnnotationSettings.ts';

/** Natural label dimensions, supplied in catalog order by the UI. */
export interface SpatialPinSize<K extends string> {
  readonly partKey: K;
  readonly width: number;
  readonly height: number;
}

/** All data needed to lay out one frame. */
export interface AnnotationFrameInput<K extends string> {
  readonly parameters: Readonly<AnnotationParameters>;
  readonly snapshot: AnnotationSnapshot<K>;
  readonly viewport: SpatialPinViewport;
  readonly sizes: readonly SpatialPinSize<K>[];
  readonly selected: K | null;
  readonly hovered: K | null;
  /** Null admits all parts. Any other pin can keep its slot only while fading out. */
  readonly allowedParts: readonly K[] | null;
  readonly reducedMotion: boolean;
}

/** Fully resolved display geometry. The DOM must not animate these values independently. */
export interface PresentedAnnotation<K extends string> extends SpatialPinGeometry {
  readonly partKey: K;
  readonly regionId: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly leaderX: number;
  readonly leaderY: number;
  readonly leaderOpacity: number;
  readonly labelOpacity: number;
  readonly zIndex: number;
  readonly interactive: boolean;
}

/** The pins for this source and whether they need another animation frame. */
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

/** A candidate to publish after checking its final slot. */
interface PinPlacement {
  readonly state: PlacedPinState;
  readonly geometry: SpatialPinGeometry;
  readonly target: Point2;
  readonly depthEffect: number;
  readonly eligible: boolean;
}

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
  #states = new Map<K, PinState>();
  #sourceId: string | null = null;
  #parameters: Readonly<AnnotationParameters> | null = null;
  #timeMs: number | null = null;

  /** Clears motion when the source or viewport lifetime ends, without resetting settings. */
  reset(): void {
    this.#states.clear();
    this.#sourceId = null;
    this.#parameters = null;
    this.#timeMs = null;
  }

  /** Idle time is not animation time. Repeated timestamps still apply fresh projections. */
  advance(timeMs: number, input: AnnotationFrameInput<K>): AnnotationPresentationResult<K> {
    const { snapshot, viewport, parameters: p, selected, hovered, allowedParts } = input;
    if (snapshot.sourceId !== this.#sourceId) {
      this.reset();
      this.#sourceId = snapshot.sourceId;
    }
    if (viewport.width <= 0 || viewport.height <= 0 || snapshot.sourceId === null) {
      this.reset();
      return EMPTY_ANNOTATION_PRESENTATION;
    }
    const previous = this.#parameters;
    const geometryChanged =
      previous === null ||
      previous.stemLength !== p.stemLength ||
      previous.maxStemLength !== p.maxStemLength ||
      previous.coveragePadding !== p.coveragePadding ||
      previous.radialBias !== p.radialBias;
    this.#parameters = p;
    const duration = input.reducedMotion ? 0 : p.transitionDuration;
    const now = this.#timeMs === null ? timeMs : Math.max(timeMs, this.#timeMs);
    const dt = this.#timeMs === null ? 0 : now - this.#timeMs;
    const amount = duration === 0 ? 1 : 1 - Math.exp(-dt / (duration / 3));
    const fadeStep = duration === 0 ? 1 : (2 * dt) / duration;
    const layout = new SpatialPinLayout(viewport, snapshot.coverage, p);
    const allowed = allowedParts === null ? null : new Set(allowedParts);
    const sizes = input.sizes;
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

    const stepPlaced = (
      state: PlacedPinState,
      geometry: SpatialPinGeometry,
      target: Point2,
      eligible: boolean,
      visibility: number,
    ): PlacedPinState => {
      if (duration === 0) {
        return { ...state, phase: 'visible', offset: target, presence: 1, visibility };
      }
      if (!eligible) {
        const presence = Math.max(0, state.presence - fadeStep);
        return { ...state, phase: 'region-out', presence, visibility };
      }
      if (!layout.canMove(geometry, state.offset, target)) {
        const presence = Math.max(0, state.presence - fadeStep);
        // Cross an obstacle only after the label has disappeared.
        return {
          ...state,
          phase: presence === 0 ? 'entering' : 'relocate-out',
          offset: presence === 0 ? target : state.offset,
          presence,
          visibility,
        };
      }
      const dx = target.x - state.offset.x;
      const dy = target.y - state.offset.y;
      const offset =
        Math.hypot(dx, dy) <= 0.1
          ? target
          : { x: state.offset.x + dx * amount, y: state.offset.y + dy * amount };
      const presence = state.phase === 'visible' ? 1 : Math.min(1, state.presence + fadeStep);
      return {
        ...state,
        phase: presence === 1 ? 'visible' : 'entering',
        offset,
        presence,
        visibility,
      };
    };

    const placeRegion = (
      size: SpatialPinSize<K>,
      region: RegionAnnotation,
      state: PlacedPinState | null,
      admitted: boolean,
    ): PinPlacement | 'retire' | null => {
      let visibility = state
        ? state.visibility + (region.visibility - state.visibility) * amount
        : region.visibility;
      if (Math.abs(region.visibility - visibility) < 0.001) {
        visibility = region.visibility;
      }
      const depthEffect = Math.max(
        region.depth,
        smoothstep(p.distanceNear, p.distanceFar, region.cameraDistance),
      );
      const prominence = (1 - depthEffect) * visibility;
      const geometry: SpatialPinGeometry = {
        anchorX: region.u * viewport.width,
        anchorY: region.v * viewport.height,
        width: size.width,
        height: size.height,
        scale: 1 - p.depthScaleStrength * (1 - prominence),
      };
      const eligible = admitted && region.visibility >= p.quorumThreshold;
      const destination = eligible
        ? layout.find(
            geometry,
            snapshot.modelCenter,
            geometryChanged ? null : (state?.offset ?? null),
          )
        : null;
      if (state && !layout.isValid(geometry, state.offset)) {
        // Prefer shortening a safe slot after a live cap edit, without restarting its fade.
        const offset =
          layout.shorten(geometry, state.offset) ??
          (destination && layout.canMove(geometry, state.offset, destination) ? destination : null);
        state = offset ? { ...state, offset } : null;
      }
      const target = eligible ? destination : (state?.offset ?? null);
      if (!target) {
        return eligible ? null : 'retire';
      }
      const placed: PlacedPinState = state
        ? stepPlaced(state, geometry, target, eligible, visibility)
        : {
            phase: duration === 0 ? 'visible' : 'entering',
            regionId: region.regionId,
            offset: target,
            // A fresh slot starts after the interval that just elapsed.
            presence: duration === 0 ? 1 : 0,
            visibility,
          };
      if (placed.phase === 'region-out' && placed.presence === 0) {
        return 'retire';
      }
      return { state: placed, geometry, target, depthEffect, eligible };
    };

    // Reserve room for the selection and its preview before any outgoing pins.
    const place = (index: number): void => {
      const size = sizes[index]!;
      const part = parts.get(size.partKey);
      if (!part) {
        return;
      }
      const previous = this.#states.get(size.partKey);
      const held = previous?.phase !== 'hidden' ? previous : undefined;
      const admitted = allowed === null || allowed.has(size.partKey);
      const current = held && part.regions.find((region) => region.regionId === held.regionId);
      if (!admitted && (!current || duration === 0)) {
        this.#states.delete(size.partKey);
        return;
      }
      let region =
        (duration > 0 ? current : null) ??
        chooseRegion(part, previous?.regionId ?? null, p.quorumThreshold);
      let placement = region
        ? placeRegion(size, region, held?.regionId === region.regionId ? held : null, admitted)
        : null;
      if (admitted && placement === 'retire') {
        // Only an outgoing region releases its claim. An eligible region can wait for room.
        region = chooseRegion(part, null, p.quorumThreshold);
        placement = region ? placeRegion(size, region, null, true) : null;
      }
      if (
        !region ||
        !placement ||
        placement === 'retire' ||
        !layout.isValid(placement.geometry, placement.state.offset)
      ) {
        if (admitted) {
          this.#states.set(size.partKey, { phase: 'hidden', regionId: region?.regionId ?? null });
        } else {
          this.#states.delete(size.partKey);
        }
        return;
      }

      const { state, geometry, target, depthEffect, eligible } = placement;
      const { visibility } = state;
      const leader = layout.leader(geometry, state.offset);
      layout.reserve(geometry, state.offset);
      const active = size.partKey === selected || size.partKey === hovered;
      // Apply the minimum before the fade so admission and occlusion still reach zero.
      const labelOpacity =
        state.presence * (eligible ? (active ? 1 : Math.max(0.45, visibility)) : visibility);
      const depthOpacity = p.minOpacity + (1 - p.minOpacity) * (1 - depthEffect);
      drafts[index] = {
        ...geometry,
        partKey: size.partKey,
        regionId: region.regionId,
        offsetX: state.offset.x,
        offsetY: state.offset.y,
        leaderX: leader.x,
        leaderY: leader.y,
        leaderOpacity: labelOpacity * (active ? 1 : depthOpacity),
        labelOpacity,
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
      this.#states.set(size.partKey, state);
    };

    const selectedIndex = sizes.findIndex((size) => size.partKey === selected);
    if (selectedIndex !== -1) {
      place(selectedIndex);
    }
    const previewIndex =
      selected !== null && hovered !== selected
        ? sizes.findIndex((size) => size.partKey === hovered)
        : -1;
    if (previewIndex !== -1) {
      place(previewIndex);
    }
    for (let index = 0; index < sizes.length; index++) {
      if (index !== selectedIndex && index !== previewIndex) {
        place(index);
      }
    }
    // The stable depth tie-break follows placement order.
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
