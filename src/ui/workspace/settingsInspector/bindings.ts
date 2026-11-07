import { SliderInputBindingApi, type BindingParams, type FolderApi } from 'tweakpane';

/** Limits owned by the settings model. Step guides editing. */
interface NumericDescriptor {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/** The minimum capability shared by outline and annotation numeric editors. */
export interface NumericSettings<P, K extends keyof P> {
  readonly parameters: Readonly<P>;
  readonly parameterDescriptors: Readonly<Record<K, NumericDescriptor>>;
  configure(parameters: Readonly<P>): void;
}

/** A field's location and label inside the panel. */
export interface NumericField<K> {
  readonly folder: FolderApi;
  readonly key: K;
  readonly label: string;
  readonly integer?: true;
}

/** Keeps Tweakpane's writable value separate from the settings model. */
export function bindValue<T extends string | number>(
  folder: FolderApi,
  container: HTMLElement,
  read: () => T,
  write: (value: T) => void,
  params: BindingParams,
) {
  const target = { value: read() };
  const binding = folder.addBinding(target, 'value', params);

  function project(value = read(), updateBounds?: () => void): void {
    // refresh() can emit change. Disconnect only this field's write handler.
    binding.off('change', change);
    try {
      updateBounds?.();
      target.value = value;
      binding.refresh();
    } finally {
      binding.on('change', change);
    }
  }

  function change({ value }: { value: T }): void {
    // A drag that started while visible can still deliver events on document.
    if (!binding.element.isConnected) {
      return;
    }
    if (container.inert || binding.disabled) {
      project();
      return;
    }
    if (value === read()) {
      return;
    }
    try {
      write(value);
    } catch (error: unknown) {
      project();
      console.error('Could not apply inspector setting.', error);
    }
  }

  binding.on('change', change);
  return { binding, project };
}

function displayRange({ min, max, step }: NumericDescriptor): { min: number; max: number } {
  // Tweakpane divides by the scale width even when disabled.
  return { min, max: min === max ? min + step : max };
}

/** Builds sliders and returns a projection of one owner's current settings. */
export function bindNumbers<K extends string, P extends Record<K, number>>(
  container: HTMLElement,
  owner: NumericSettings<P, K>,
  fields: readonly NumericField<K>[],
): () => void {
  const initial = owner.parameterDescriptors;
  const projectors = fields.map(({ folder, key, label, integer }) => {
    const descriptor = initial[key];
    const { binding, project } = bindValue(
      folder,
      container,
      () => owner.parameters[key],
      (value) => owner.configure({ ...owner.parameters, [key]: value }),
      {
        ...displayRange(descriptor),
        label,
        disabled: descriptor.min === descriptor.max,
        keyScale: descriptor.step,
        format: String,
        ...(integer ? { step: descriptor.step } : {}),
      },
    );
    if (!(binding instanceof SliderInputBindingApi)) {
      throw new Error('Expected a numeric slider.');
    }
    return (value: P[K], next: NumericDescriptor): void => {
      project(value, () => {
        const { min, max } = displayRange(next);
        // Either setter can redraw immediately, so keep a positive width throughout.
        if (min >= binding.max) {
          binding.max = max;
          binding.min = min;
        } else {
          binding.min = min;
          binding.max = max;
        }
        binding.disabled = next.min === next.max;
      });
    };
  });

  return () => {
    const parameters = owner.parameters;
    const descriptors = owner.parameterDescriptors;
    fields.forEach(({ key }, index) => projectors[index]!(parameters[key], descriptors[key]));
  };
}
