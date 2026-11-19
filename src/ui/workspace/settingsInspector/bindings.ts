import { SliderInputBindingApi, type BindingParams, type FolderApi } from 'tweakpane';

/** Limits owned by the settings model. Step guides editing. */
interface NumericDescriptor {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/** Values and current slider bounds read by the numeric editors. */
export interface NumericSettings<K extends string> {
  readonly parameters: Readonly<Record<K, number>>;
  readonly parameterDescriptors: Readonly<Record<K, NumericDescriptor>>;
}

/** A field's location and label inside the panel. */
export interface NumericField<K> {
  readonly folder: FolderApi;
  readonly key: K;
  readonly label: string;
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
    // Bounds and refresh can emit change. Keep the projected value out of the write path.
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
export function bindNumbers<K extends string>(
  container: HTMLElement,
  settings: NumericSettings<K>,
  fields: readonly NumericField<K>[],
  write: (key: K, value: number) => void,
): () => void {
  const initial = settings.parameterDescriptors;
  const projectors = fields.map(({ folder, key, label }) => {
    const descriptor = initial[key];
    const { binding, project } = bindValue(
      folder,
      container,
      () => settings.parameters[key],
      (value) => write(key, value),
      {
        ...displayRange(descriptor),
        label,
        disabled: descriptor.min === descriptor.max,
        keyScale: descriptor.step,
        format: String,
      },
    );
    if (!(binding instanceof SliderInputBindingApi)) {
      throw new Error('Expected a numeric slider.');
    }
    return (value: number, next: NumericDescriptor): void => {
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
    const { parameters, parameterDescriptors } = settings;
    fields.forEach(({ key }, index) =>
      projectors[index]!(parameters[key], parameterDescriptors[key]),
    );
  };
}
