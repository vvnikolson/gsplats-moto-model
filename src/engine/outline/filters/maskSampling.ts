import type { Node, TextureNode } from 'three/webgpu';
import { clamp, int, ivec2, textureLoad, textureSize, vec2 } from 'three/tsl';
import type { OutlineSource } from '../contracts.ts';

// Three supports integer clamp, but @types/three currently declares only float overloads.
const clampInteger = clamp as unknown as (
  value: Node<'int'>,
  low: Node<'int'>,
  high: Node<'int'>,
) => Node<'int'>;

/** Build inside Fn, before loops. Returned reads preserve the texture's producer node. */
export function maskSampler({ fullMask, uv }: OutlineSource) {
  // @types/three also omits TextureSizeNode's uvec2 result and TSL extensions.
  const size = ivec2(textureSize(fullMask) as unknown as Node<'uvec2'>).toVar();
  const limit = size.sub(ivec2(1)).toVar();
  const pixel = ivec2(uv.mul(vec2(size)).floor()).toVar();
  const zero = int(0);
  const x = clampInteger(pixel.x, zero, limit.x).toVar();
  const y = clampInteger(pixel.y, zero, limit.y).toVar();
  const fromReader = (read: (position: Node<'ivec2'>) => Node<'vec4'>) => {
    return {
      center: () => read(ivec2(x, y)),
      // Keep the raw shifted axis: helper fragments can sit outside an odd-sized image.
      // clamp(pixel + offset) differs from clamp(clamp(pixel) + offset) there.
      horizontal: (offset: Node<'int'>) =>
        read(ivec2(clampInteger(pixel.x.add(offset), zero, limit.x), y).toVar()),
      vertical: (offset: Node<'int'>) =>
        read(ivec2(x, clampInteger(pixel.y.add(offset), zero, limit.y)).toVar()),
    };
  };
  /** Reuses this grid. The caller keeps the other texture at the same physical size. */
  const fromTexture = (source: TextureNode) =>
    fromReader((position) => textureLoad(source, position, 0));
  return { fromTexture };
}
