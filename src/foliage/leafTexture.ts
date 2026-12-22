import * as THREE from 'three';

/** Paler, slightly washed-out underside, shared by floating and falling leaves (they must match). */
export const LEAF_UNDERSIDE_GLSL = /* glsl */ `
  vec3 leafUnderside(vec3 c) {
    float l = dot(c, vec3(0.30, 0.55, 0.15));
    return mix(c, vec3(l), 0.22) * 1.12 + 0.012;
  }
`;

/**
 * Turns a painted leaf canvas into a mipmapped texture whose transparent texels carry the leaf's
 * mean colour (a canvas stores them as black), so mip levels and the falling leaves' lens blur
 * never pick up a dark fringe.
 */
export function createLeafTextureFromCanvas(canvas: HTMLCanvasElement): THREE.DataTexture {
  const { width, height } = canvas;
  const src = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;

  let r = 0;
  let g = 0;
  let b = 0;
  let sum = 0;
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    r += src[i] * a;
    g += src[i + 1] * a;
    b += src[i + 2] * a;
    sum += a;
  }
  const inv = 1 / Math.max(sum, 1);
  r *= inv;
  g *= inv;
  b *= inv;

  // Flip rows here: v = 0 is the bottom of the canvas, as with CanvasTexture.
  const out = new Uint8Array(src.length);
  for (let y = 0; y < height; y++) {
    const from = (height - 1 - y) * width * 4;
    const to = y * width * 4;
    for (let x = 0; x < width * 4; x += 4) {
      const a = src[from + x + 3];
      const bleed = a < 16;
      out[to + x] = bleed ? r : src[from + x];
      out[to + x + 1] = bleed ? g : src[from + x + 1];
      out[to + x + 2] = bleed ? b : src[from + x + 2];
      out[to + x + 3] = a;
    }
  }

  const tex = new THREE.DataTexture(out, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Stacks equally sized leaf textures into one array texture (one draw call for mixed leaves). */
export function createLeafTextureArray(textures: readonly THREE.DataTexture[]): THREE.DataArrayTexture {
  const { width, height } = textures[0].image;
  const layerBytes = width * height * 4;
  const data = new Uint8Array(layerBytes * textures.length);
  textures.forEach((texture, i) => data.set(texture.image.data as Uint8Array, i * layerBytes));

  const array = new THREE.DataArrayTexture(data, width, height, textures.length);
  array.format = THREE.RGBAFormat;
  array.type = THREE.UnsignedByteType;
  array.colorSpace = THREE.SRGBColorSpace;
  array.minFilter = THREE.LinearMipmapLinearFilter;
  array.magFilter = THREE.LinearFilter;
  array.generateMipmaps = true;
  array.anisotropy = 4;
  array.needsUpdate = true;
  return array;
}

/** Makes the underside of a floating leaf's double-sided material paler, as on a real leaf. */
export function addLeafUnderside(material: THREE.MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${LEAF_UNDERSIDE_GLSL}`)
      .replace(
        '#include <map_fragment>',
        /* glsl */ `#include <map_fragment>
        if (!gl_FrontFacing) diffuseColor.rgb = leafUnderside(diffuseColor.rgb);`,
      );
  };
  material.customProgramCacheKey = () => 'floating-leaf';
}
