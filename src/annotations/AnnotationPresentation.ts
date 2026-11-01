import type { AnnotationPart, AnnotationSnapshot, RegionAnnotation } from '../viewer/contracts.ts';
import type { Point2 } from '../math/polygon.ts';
import { AnnotationSettings, type AnnotationParameters } from './AnnotationSettings.ts';
import {
  SpatialPinLayout,
  type SpatialPinGeometry,
  type SpatialPinViewport,
} from '../math/pin-solver.ts';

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
  readonly pins: readonly PresentedAnnotation<K>[];
  readonly animating: boolean;
}

/** Region and motion history share one lifecycle per part, never a second desired-region store. */
interface PinState {
  regionId: number | null;
  offset: Point2 | null;
  presence: number;
  visibility: number;
  updatedAt: number;
  phase: 'hidden' | 'entering' | 'visible' | 'region-out' | 'relocate-out';
}

function smoothstep(min: number, max: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return t * t * (3 - 2 * t);
}

/** Chooses regions, retains local positions and owns every visible transition. */
export class AnnotationPresentation<K extends string> {
  readonly #options: AnnotationPresentationOptions<K>;
  #states = new Map<K, PinState>();
  #sourceId: symbol | null = null;
  #parameters: Readonly<AnnotationParameters> | null = null;

  constructor(options: AnnotationPresentationOptions<K>) {
    this.#options = options;
  }

  /** Clears motion when the source or viewport lifetime ends, without resetting settings. */
  reset(): void {
    this.#states.clear();
    this.#sourceId = null;
    this.#parameters = null;
  }

  /** Repeated timestamps apply fresh projections but never integrate motion twice. */
  advance(timeMs: number): AnnotationPresentationResult<K> {
    const snapshot = this.#options.snapshot(),
      viewport = this.#options.viewport();
    if (snapshot.sourceId !== this.#sourceId) {
      this.reset();
      this.#sourceId = snapshot.sourceId;
    }
    if (viewport.width <= 0 || viewport.height <= 0 || snapshot.sourceId === null) {
      this.reset();
      return { pins: [], animating: false };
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
    const layout = new SpatialPinLayout(viewport, snapshot.coverage, p);
    const selected = this.#options.selected();
    const sizes = this.#options.sizes();
    const parts = new Map(snapshot.parts.map((part) => [part.partKey, part]));
    for (const key of this.#states.keys()) {
      if (!parts.has(key) || !sizes.some((size) => size.partKey === key)) {
        this.#states.delete(key);
      }
    }
    const ordered = [...sizes].sort(
      (a, b) => Number(b.partKey === selected) - Number(a.partKey === selected),
    );
    const pins: (PresentedAnnotation<K> & { depth: number })[] = [];
    let animating = false;
    for (const size of ordered) {
      const part = parts.get(size.partKey);
      if (!part) {
        continue;
      }
      let state = this.#states.get(size.partKey);
      if (!state) {
        state = {
          regionId: null,
          offset: null,
          presence: 0,
          visibility: 0,
          updatedAt: timeMs,
          phase: 'hidden',
        };
        this.#states.set(size.partKey, state);
      }
      const region = this.#region(state, part, timeMs, duration, p.quorumThreshold);
      if (!region) {
        state.updatedAt = timeMs;
        continue;
      }
      let dt = Math.max(0, timeMs - state.updatedAt);
      state.updatedAt = timeMs;
      const amount = duration === 0 ? 1 : 1 - Math.exp(-dt / (duration / 3));
      state.visibility += (region.visibility - state.visibility) * amount;
      if (Math.abs(region.visibility - state.visibility) < 0.001) {
        state.visibility = region.visibility;
      }
      const effect = Math.max(
        region.depth,
        smoothstep(p.distanceNear, p.distanceFar, region.cameraDistance),
      );
      const scale = (1 - p.depthScaleStrength * effect) * (0.9 + 0.1 * state.visibility);
      const geometry: SpatialPinGeometry = {
        anchorX: region.u * viewport.width,
        anchorY: region.v * viewport.height,
        width: size.width,
        height: size.height,
        scale,
      };
      const eligible = region.visibility >= p.quorumThreshold;
      let target = eligible
        ? layout.find(geometry, snapshot.modelCenter, geometryChanged ? null : state.offset)
        : state.offset;
      if (state.offset && !layout.isValid(geometry, state.offset)) {
        // A shorter cap is applied immediately, not by repeatedly fading a live slider drag.
        const shortened = layout.shorten(geometry, state.offset);
        if (shortened) {
          state.offset = shortened;
        } else if (target && layout.canMove(geometry, state.offset, target)) {
          state.offset = target;
        } else {
          state.presence = 0;
          state.offset = null;
          state.phase = eligible ? 'entering' : 'hidden';
        }
      }
      if (!eligible) {
        target = state.offset;
      }
      if (!target) {
        state.presence = 0;
        state.offset = null;
        state.phase = 'hidden';
        continue;
      }
      if (!state.offset) {
        state.offset = target;
        state.presence = 0;
        state.phase = 'entering';
        // This slot did not exist during the elapsed interval; start at zero presence.
        dt = 0;
      }
      const distance = Math.hypot(target.x - state.offset.x, target.y - state.offset.y);
      if (eligible && state.phase !== 'region-out') {
        if (layout.canMove(geometry, state.offset, target)) {
          if (state.phase === 'relocate-out' || state.phase === 'hidden') {
            state.phase = 'entering';
          }
          state.offset =
            distance <= 0.1
              ? target
              : {
                  x: state.offset.x + (target.x - state.offset.x) * amount,
                  y: state.offset.y + (target.y - state.offset.y) * amount,
                };
          animating ||= amount < 1 && distance > 0.1;
        } else {
          state.phase = 'relocate-out';
        }
      }
      const fadeStep = duration === 0 ? 1 : (2 * dt) / duration;
      if (duration === 0) {
        state.offset = target;
        state.presence = 1;
        state.phase = 'visible';
      } else if (state.phase === 'relocate-out') {
        state.presence = Math.max(0, state.presence - fadeStep);
        if (state.presence === 0) {
          state.offset = target;
          state.phase = 'entering';
        }
      } else if (state.phase === 'entering') {
        state.presence = Math.min(1, state.presence + fadeStep);
        if (state.presence === 1) {
          state.phase = 'visible';
        }
      }
      if (!layout.isValid(geometry, state.offset)) {
        state.presence = 0;
        state.offset = null;
        state.phase = 'hidden';
        continue;
      }
      const leader = layout.leader(geometry, state.offset);
      layout.reserve(geometry, state.offset);
      const active = size.partKey === selected;
      pins.push({
        ...geometry,
        partKey: size.partKey,
        regionId: region.regionId,
        offsetX: state.offset.x,
        offsetY: state.offset.y,
        leaderX: leader.x,
        leaderY: leader.y,
        opacity:
          state.presence * (active ? 1 : (1 - (1 - p.minOpacity) * effect) * state.visibility),
        blur: active
          ? 0
          : Math.max(p.depthBlur * effect ** 2, p.occlusionBlur * (1 - state.visibility) ** 2),
        zIndex: 0,
        depth: region.depth,
        interactive:
          eligible &&
          state.presence > 0.01 &&
          state.phase !== 'relocate-out' &&
          state.phase !== 'region-out',
      });
      animating ||= state.phase !== 'visible' || state.visibility !== region.visibility;
    }
    const ranks = new Map(
      [...pins].sort((a, b) => b.depth - a.depth).map((pin, index) => [pin.partKey, index + 1]),
    );
    const order = new Map(sizes.map((size, index) => [size.partKey, index]));
    return {
      pins: pins
        .sort((a, b) => order.get(a.partKey)! - order.get(b.partKey)!)
        .map((pin) => Object.freeze({ ...pin, zIndex: ranks.get(pin.partKey)! })),
      animating,
    };
  }

  #region(
    state: PinState,
    part: AnnotationPart<K>,
    timeMs: number,
    duration: number,
    quorum: number,
  ): RegionAnnotation | null {
    const current = part.regions.find((region) => region.regionId === state.regionId);
    if (current && current.visibility >= quorum) {
      // Better neighbouring scores are irrelevant while this anchor remains eligible.
      if (state.phase === 'region-out') {
        state.phase = 'entering';
      }
      return current;
    }
    if (current && state.presence > 0) {
      state.phase = 'region-out';
      const dt = Math.max(0, timeMs - state.updatedAt);
      state.presence = Math.max(0, state.presence - (duration === 0 ? 1 : (2 * dt) / duration));
      if (state.presence > 0) {
        return current;
      }
    }
    let best: RegionAnnotation | null = null;
    for (const region of part.regions) {
      if (
        region.visibility >= quorum &&
        (!best ||
          region.visibility > best.visibility ||
          (region.visibility === best.visibility &&
            (region.depth < best.depth ||
              (region.depth === best.depth && region.regionId < best.regionId))))
      ) {
        best = region;
      }
    }
    // Resolve the latest candidate only at zero presence; no stale pending-region queue.
    state.regionId = best?.regionId ?? null;
    state.offset = null;
    state.presence = 0;
    state.visibility = best?.visibility ?? 0;
    state.updatedAt = timeMs;
    state.phase = best ? 'entering' : 'hidden';
    return best;
  }
}
