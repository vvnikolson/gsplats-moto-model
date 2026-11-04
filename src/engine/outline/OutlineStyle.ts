import { Color, type Node } from 'three/webgpu';
import { max, mix, uniform, vec4 } from 'three/tsl';
import { createChangeSignal } from '../../shared/changeSignal.ts';
import type { OutlineComposition, OutlineGraph } from './contracts.ts';
import type { OutlineAppearance } from './public.ts';

/** Shared appearance. Changing the filter never changes or duplicates this color. */
export class OutlineStyle implements OutlineAppearance, OutlineComposition {
  #color = uniform(new Color(0x00ffff));
  #hiddenOpacity = uniform(0.35);
  #changes = createChangeSignal(console.error);
  readonly onChange = this.#changes.subscribe;
  readonly colorNode: Node<'vec4'> = vec4(this.#color, 1);
  /** Stable uniform shared by every filter's composite. */
  readonly hiddenOpacityNode: Node<'float'> = this.#hiddenOpacity;

  constructor(color = '#00ffff') {
    this.setColor(color);
  }

  get color(): string {
    return `#${this.#color.value.getHexString()}`;
  }

  get hiddenOpacity(): number {
    return this.#hiddenOpacity.value;
  }

  /** Called for a new graph only. All roots share these stable appearance uniforms. */
  compose(color: Node<'vec4'>, graph: OutlineGraph): Node<'vec4'> {
    const channels = graph.coverage.mul(mix(this.#hiddenOpacity, 1, graph.visibility)).toVar();
    // Combine coverage after filtering so overlapping channels never double brightness.
    return mix(color, this.colorNode, max(channels.x, channels.y));
  }

  /** Sets hidden contour intensity in [0, 1] without rebuilding the graph. */
  setHiddenOpacity(value: number): void {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError('Hidden outline opacity must be between 0 and 1.');
    }
    if (value === this.#hiddenOpacity.value) {
      return;
    }
    this.#hiddenOpacity.value = value;
    this.#changes.emit();
  }

  /** Accepts the sRGB hex format produced by an HTML color input. */
  setColor(color: string): void {
    if (!/^#[\da-f]{6}$/i.test(color)) {
      throw new TypeError('Outline color must use #RRGGBB.');
    }
    // Three converts sRGB input to its working color space exactly once.
    const next = new Color(color);
    if (next.equals(this.#color.value)) {
      return;
    }
    this.#color.value.copy(next);
    this.#changes.emit();
  }
}
