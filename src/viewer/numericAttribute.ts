import type { BufferAttribute } from 'three/webgpu';

/** Borrows packed values; normalized attributes are decoded once at the numeric boundary. */
export function numericAttribute(attribute: BufferAttribute): ArrayLike<number> {
  if (!attribute.normalized) {
    return attribute.array;
  }
  return Float64Array.from(attribute.array, (_, offset) =>
    attribute.getComponent(Math.floor(offset / attribute.itemSize), offset % attribute.itemSize),
  );
}
