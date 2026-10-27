import type { Node, TextureNode } from 'three/webgpu';
import { clamp, int, ivec2, textureLoad, textureSize, vec2 } from 'three/tsl';

// Three supports integer clamp, but @types/three currently declares only float overloads.
const clampInteger = clamp as unknown as (
  value: Node<'int'>,
  low: Node<'int'>,
  high: Node<'int'>,
) => Node<'int'>;

/** Build inside Fn, before loops. Returned reads preserve the texture's producer node. */
export function maskSampler(texture: TextureNode, uv: Node<'vec2'>) {
  // @types/three also omits TextureSizeNode's uvec2 result and TSL extensions.
  const size = ivec2(textureSize(texture) as unknown as Node<'uvec2'>).toVar();
  const limit = size.sub(ivec2(1)).toVar();
  const pixel = ivec2(uv.mul(vec2(size)).floor()).toVar();
  const zero = int(0);
  const x = clampInteger(pixel.x, zero, limit.x).toVar();
  const y = clampInteger(pixel.y, zero, limit.y).toVar();
  /** Reuses this grid. The caller must keep the other texture at the same physical size. */
  const fromTexture = (source: TextureNode) => {
    const read = (position: Node<'ivec2'>) => textureLoad(source, position, 0).rg;
    return {
      center: () => read(ivec2(x, y)),
      // Keep the raw shifted axis: helper fragments can sit outside an odd-sized image.
      // clamp(pixel + offset) differs from clamp(clamp(pixel) + offset) there.
      horizontal: (offset: Node<'int'>) =>
        read(ivec2(clampInteger(pixel.x.add(offset), zero, limit.x), y)),
      vertical: (offset: Node<'int'>) =>
        read(ivec2(x, clampInteger(pixel.y.add(offset), zero, limit.y))),
    };
  };
  return { ...fromTexture(texture), fromTexture };
}
