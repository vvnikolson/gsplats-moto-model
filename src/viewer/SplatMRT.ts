import { MRTNode, type NodeBuilder } from 'three/webgpu';

/** Keeps shader alpha available for blending even when a mask stores only RG. */
export class SplatMRT extends MRTNode {
  override merge(material: MRTNode): SplatMRT {
    const merged = super.merge(material);
    const result = new SplatMRT(merged.outputNodes);
    result.blendModes = merged.blendModes;
    result.clearColors = merged.clearColors;
    return result;
  }

  override setup(builder: NodeBuilder): null {
    const target = builder.renderer.getRenderTarget();
    if (!target) {
      throw new Error('Splat MRT requires a render target.');
    }
    // The stock MRTNode converts outputs to the attachment's component count.
    // RG storage still needs vec4 output when SrcAlpha reads the fragment's A.
    this.members = target.textures.map((texture) => {
      const value = this.outputNodes[texture.name];
      if (!value) {
        throw new Error(`Missing splat output: ${texture.name}.`);
      }
      return value;
    });
    return null;
  }
}
