import { Color, type Node, type UniformNode } from 'three/webgpu';
import { max, mix, uniform, vec2, vec4 } from 'three/tsl';
import { createChangeSignal } from '@/shared/changeSignal';
import type {
  OutlineControls,
  OutlineKind,
  OutlineParameterDescriptor,
  OutlinePatch,
  OutlineSnapshot,
  UnsubscribeFn,
} from '@/engine/contracts';
import {
  buildCross4,
  buildPyramidDoG,
  type OutlineBuilder,
  type OutlineGraph,
} from '@/engine/outline/filters';

const parameterDescriptors = Object.freeze({
  cross4: Object.freeze({
    threshold: Object.freeze({ min: 0, max: 1, step: 0.01, default: 0.55 }),
  }),
  pyramid: Object.freeze({
    maskSmoothing: Object.freeze({ min: 0, max: 1, step: 0.05, default: 1 }),
    thresholdLow: Object.freeze({ min: 0, max: 1, step: 0.01, default: 0.35 }),
    thresholdHigh: Object.freeze({ min: 0, max: 1, step: 0.01, default: 0.6 }),
    coreRadius: Object.freeze({ min: 0.5, max: 1.5, step: 0.05, default: 1.2 }),
    coreGain: Object.freeze({ min: 0, max: 8, step: 0.1, default: 4 }),
    nearWeight: Object.freeze({ min: 0, max: 4, step: 0.05, default: 1 }),
    farWeight: Object.freeze({ min: 0, max: 4, step: 0.05, default: 0.5 }),
  }),
}) satisfies OutlineControls['parameterDescriptors'];

type NumericParameters<K extends string> = Readonly<Record<K, number>>;

function createUniforms<K extends string>(
  descriptors: Readonly<Record<K, OutlineParameterDescriptor>>,
) {
  const keys = Object.keys(descriptors) as K[];
  const defaults = {} as Record<K, number>;
  const uniforms = {} as Record<K, UniformNode<'float'>>;
  for (const key of keys) {
    defaults[key] = descriptors[key].default;
    uniforms[key] = uniform(defaults[key]);
  }

  return {
    defaults: Object.freeze(defaults),
    uniforms,
    preparePatch(
      current: NumericParameters<K>,
      patch: Partial<NumericParameters<K>> | undefined,
    ): NumericParameters<K> {
      if (!patch) {
        return current;
      }
      let next: Record<K, number> | undefined;
      for (const key of keys) {
        const value = patch[key];
        if (value === undefined || value === current[key]) {
          continue;
        }
        const { min, max } = descriptors[key];
        if (!Number.isFinite(value) || value < min || value > max) {
          throw new RangeError(`Outline parameter ${key} must be between ${min} and ${max}.`);
        }
        (next ??= { ...current })[key] = value;
      }
      return next ? Object.freeze(next) : current;
    },
    update(current: NumericParameters<K>, next: NumericParameters<K>): void {
      if (next === current) {
        return;
      }
      for (const key of keys) {
        if (next[key] !== current[key]) {
          uniforms[key].value = next[key];
        }
      }
    },
  };
}

/** Viewer services available while outline settings are open. */
interface OutlineHost {
  /** Swaps the graph synchronously. The outline system requests the draw after commit. */
  readonly install: (build: OutlineBuilder) => void;
  readonly requestRender: () => void;
  readonly onError: (error: unknown) => void;
}

/** Keeps settings and shader uniforms together across graph replacements. */
export class OutlineSystem implements OutlineControls {
  readonly #cross4 = createUniforms(parameterDescriptors.cross4);
  readonly #pyramid = createUniforms(parameterDescriptors.pyramid);
  #snapshot: OutlineSnapshot = Object.freeze({
    selected: 'pyramid-dog',
    cross4: this.#cross4.defaults,
    pyramid: this.#pyramid.defaults,
    color: '#ff4d00',
    hiddenOpacity: 0.35,
  });
  readonly #color = uniform(new Color(this.#snapshot.color));
  readonly #hiddenOpacity = uniform(this.#snapshot.hiddenOpacity);
  readonly #colorNode = vec4(this.#color, 1);
  #host: OutlineHost | null;
  readonly #changes = createChangeSignal((error) => this.#host?.onError(error));

  readonly parameterDescriptors = parameterDescriptors;
  constructor(host: OutlineHost) {
    this.#host = host;
  }

  get snapshot(): OutlineSnapshot {
    return this.#snapshot;
  }

  onChange(listener: () => void): UnsubscribeFn {
    this.#requireHost();
    return this.#changes.subscribe(listener);
  }

  /** Disconnects the viewer and subscribers. The final snapshot remains readable. */
  dispose(): void {
    this.#host = null;
    this.#changes.clear();
  }

  select(kind: OutlineKind): void {
    const { install, requestRender } = this.#requireHost();
    if (kind === this.#snapshot.selected) {
      return;
    }
    const build = this.#builder(kind);
    const next = Object.freeze({ ...this.#snapshot, selected: kind });
    install(build);
    this.#snapshot = next;
    requestRender();
    this.#changes.emit();
  }

  configure(patch: OutlinePatch): void {
    const { requestRender } = this.#requireHost();
    const current = this.#snapshot;
    const cross4 = this.#cross4.preparePatch(current.cross4, patch.cross4);
    const pyramid = this.#pyramid.preparePatch(current.pyramid, patch.pyramid);
    if (
      (patch.pyramid?.thresholdLow !== undefined || patch.pyramid?.thresholdHigh !== undefined) &&
      pyramid.thresholdLow >= pyramid.thresholdHigh
    ) {
      throw new RangeError('Low threshold must be less than high threshold.');
    }
    let color = current.color;
    if (patch.color !== undefined && patch.color !== color) {
      if (typeof patch.color !== 'string' || !/^#[\da-f]{6}$/i.test(patch.color)) {
        throw new TypeError('Outline color must use #RRGGBB.');
      }
      color = patch.color.toLowerCase();
    }
    const hiddenOpacity =
      patch.hiddenOpacity === undefined ? current.hiddenOpacity : patch.hiddenOpacity;
    if (
      hiddenOpacity !== current.hiddenOpacity &&
      (!Number.isFinite(hiddenOpacity) || hiddenOpacity < 0 || hiddenOpacity > 1)
    ) {
      throw new RangeError('Hidden outline opacity must be between 0 and 1.');
    }

    const styleChanged = color !== current.color || hiddenOpacity !== current.hiddenOpacity;
    if (!styleChanged && cross4 === current.cross4 && pyramid === current.pyramid) {
      return;
    }
    const next = Object.freeze({
      selected: current.selected,
      cross4,
      pyramid,
      color,
      hiddenOpacity,
    });
    this.#cross4.update(current.cross4, cross4);
    this.#pyramid.update(current.pyramid, pyramid);
    if (color !== current.color) {
      this.#color.value.set(color);
    }
    if (hiddenOpacity !== current.hiddenOpacity) {
      this.#hiddenOpacity.value = hiddenOpacity;
    }
    this.#snapshot = next;
    const activeChanged =
      current.selected === 'cross4' ? cross4 !== current.cross4 : pyramid !== current.pyramid;
    if (styleChanged || activeChanged) {
      requestRender();
    }
    this.#changes.emit();
  }

  /** Builds the initial graph for the latest selection. The pipeline owns the result. */
  readonly build: OutlineBuilder = (source) => this.#builder(this.#snapshot.selected)(source);

  /** Boosts visible selection while retaining the shared hidden opacity. */
  readonly compose = (color: Node<'vec4'>, graph: OutlineGraph): Node<'vec4'> => {
    const gains = mix(vec2(this.#hiddenOpacity), vec2(1, 1.25), graph.visibility);
    const channels = graph.coverage.mul(gains).toVar();
    return mix(color, this.#colorNode, max(channels.x, channels.y).min(1));
  };

  #requireHost(): OutlineHost {
    if (!this.#host) {
      throw new Error('Viewer is disposed.');
    }
    return this.#host;
  }

  #builder(kind: OutlineKind): OutlineBuilder {
    switch (kind) {
      case 'cross4':
        return (source) => buildCross4(source, this.#cross4.uniforms.threshold);
      case 'pyramid-dog':
        return (source) => buildPyramidDoG(source, this.#pyramid.uniforms);
      default:
        throw new RangeError('Unknown outline filter.');
    }
  }
}
