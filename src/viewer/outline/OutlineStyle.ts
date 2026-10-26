import { Color, type Node } from 'three/webgpu';
import { uniform, vec4 } from 'three/tsl';
import { createChangeSignal } from './changeSignal.ts';

/** Shared appearance. Changing the filter never changes or duplicates this color. */
export class OutlineStyle {
  #color = uniform(new Color(0x00ffff));
  #changes = createChangeSignal();
  readonly onChange = this.#changes.subscribe;
  readonly colorNode: Node<'vec4'> = vec4(this.#color, 1);

  constructor(color = '#00ffff') {
    this.setColor(color);
  }

  get color(): string {
    return `#${this.#color.value.getHexString()}`;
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
