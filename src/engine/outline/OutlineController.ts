import type { OutlineControl, OutlineControls, OutlineKind } from './public.ts';
import { createChangeSignal } from '../../shared/changeSignal.ts';
import { Cross4Outline } from './filters/Cross4Outline.ts';
import { SeparableDilationOutline } from './filters/SeparableDilationOutline.ts';
import { PyramidDoGOutline } from './filters/PyramidDoGOutline.ts';
import { OutlineStyle } from './OutlineStyle.ts';
import type { ConfigurableOutlineFilter, OutlineComposition, OutlineFilter } from './contracts.ts';

/** Exposes configuration without handing out the filter's build() capability. */
function control<K extends OutlineKind, P extends object>(
  filter: ConfigurableOutlineFilter<K, P>,
): OutlineControl<K, P> {
  return Object.freeze({
    kind: filter.kind,
    get parameters() {
      return Object.freeze(filter.parameters);
    },
    get parameterDescriptors() {
      return filter.parameterDescriptors;
    },
    configure: (parameters: Readonly<P>) => filter.configure(parameters),
    onChange: (listener: () => void) => filter.onChange(listener),
  });
}

/** Retains uniforms across switches; the pipeline owns only built GPU graphs. */
export class OutlineController {
  readonly #cross4 = new Cross4Outline();
  readonly #dilation = new SeparableDilationOutline();
  readonly #pyramid = new PyramidDoGOutline();
  readonly #style = new OutlineStyle();
  readonly #changes = createChangeSignal(console.error);
  #selected: OutlineKind = 'cross4';
  readonly controls: OutlineControls;
  readonly composition: OutlineComposition;

  constructor(replace: (filter: OutlineFilter) => void) {
    const selected = () => this.#selected;
    const select = (kind: OutlineKind): void => {
      if (kind === this.#selected) {
        return;
      }
      // A rejected graph must not publish a selection that was never installed.
      replace(this.#filter(kind));
      this.#selected = kind;
      this.#changes.emit();
    };
    const style = this.#style;
    this.composition = Object.freeze({
      compose: (color, graph) => style.compose(color, graph),
      onChange: (listener) => style.onChange(listener),
    } satisfies OutlineComposition);
    this.controls = Object.freeze({
      get selected() {
        return selected();
      },
      cross4: control(this.#cross4),
      dilation: control(this.#dilation),
      pyramid: control(this.#pyramid),
      appearance: Object.freeze({
        get color() {
          return style.color;
        },
        get hiddenOpacity() {
          return style.hiddenOpacity;
        },
        setColor: (color: string) => style.setColor(color),
        setHiddenOpacity: (opacity: number) => style.setHiddenOpacity(opacity),
        onChange: (listener: () => void) => style.onChange(listener),
      }),
      select,
      onSelectionChange: this.#changes.subscribe,
    });
  }

  get filter(): OutlineFilter {
    return this.#filter(this.#selected);
  }

  #filter(kind: OutlineKind): OutlineFilter {
    switch (kind) {
      case 'cross4':
        return this.#cross4;
      case 'dilation':
        return this.#dilation;
      case 'pyramid-dog':
        return this.#pyramid;
      default:
        throw new RangeError('Unknown outline filter.');
    }
  }
}
