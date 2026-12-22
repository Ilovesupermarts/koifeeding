import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat } from '../utils/nightLightingGlsl';

/** Paler, slightly washed-out underside, shared by floating and falling leaves (they must match). */
export const LEAF_UNDERSIDE_GLSL = /* glsl */ `
  vec3 leafUnderside(vec3 c) {
    float l = dot(c, vec3(0.30, 0.55, 0.15));
    return mix(c, vec3(l), 0.22) * 1.12 + 0.012;
  }
`;

/** Paints an authentic wide pleated fan-shaped golden Japanese ginkgo (Ichō) leaf. */
export function paintGinkgoLeafCanvas(lightGold: string, deepGold: string): HTMLCanvasElement {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5;
  const baseY = size * 0.74;

  // Slender golden-brown stem (petiole)
  ctx.strokeStyle = '#9c6e1b';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 2, size * 0.94);
  ctx.quadraticCurveTo(cx - 5, size * 0.83, cx, baseY);
  ctx.stroke();

  // Fan-shaped blade: concave sides sweeping out of the stem, a wavy margin and a central cleft.
  ctx.save();
  const fanRadius = size * 0.5;
  const halfAngle = 1.06;
  const rim = (t: number): readonly [number, number] => {
    const a = -Math.PI * 0.5 + (t * 2 - 1) * halfAngle;
    const cleft = Math.exp(-(((t - 0.5) / 0.035) ** 2)) * 0.34;
    const wave = Math.sin(t * Math.PI * 9 + 0.6) * 0.022 + Math.sin(t * Math.PI * 21) * 0.012;
    // The outer corners are rounded off.
    const corner = 0.13 * Math.pow(Math.abs(t * 2 - 1), 5);
    const r = fanRadius * (0.98 - cleft + wave - corner);
    return [cx + Math.cos(a) * r, baseY + Math.sin(a) * r];
  };
  const left = rim(0);
  ctx.beginPath();
  ctx.moveTo(cx, baseY);
  ctx.quadraticCurveTo(cx - fanRadius * 0.3, baseY - fanRadius * 0.38, left[0], left[1]);
  for (let i = 1; i <= 60; i++) ctx.lineTo(...rim(i / 60));
  ctx.quadraticCurveTo(cx + fanRadius * 0.3, baseY - fanRadius * 0.38, cx, baseY);
  ctx.closePath();

  const grad = ctx.createRadialGradient(cx, baseY, 10, cx, baseY - fanRadius * 0.55, fanRadius);
  grad.addColorStop(0.0, '#94792e'); // Hints of olive-amber near stem base
  grad.addColorStop(0.28, deepGold);
  grad.addColorStop(0.75, lightGold);
  grad.addColorStop(1.0, '#c39038'); // Slightly browned crispy autumn outer rim
  ctx.fillStyle = grad;
  ctx.fill();

  // Fine parallel dichotomous veins radiating across the pleated fan.
  ctx.clip();
  ctx.strokeStyle = 'rgba(120, 74, 20, 0.34)';
  ctx.lineWidth = 1.2;
  for (let i = -14; i <= 14; i++) {
    const a = -Math.PI * 0.5 + i * 0.078;
    ctx.beginPath();
    ctx.moveTo(cx, baseY);
    ctx.lineTo(cx + Math.cos(a) * fanRadius * 1.1, baseY + Math.sin(a) * fanRadius * 1.1);
    ctx.stroke();
  }
  ctx.restore();

  return canvas;
}

/** Paints an authentic finely serrated 7-lobed Japanese maple (Momiji / Acer palmatum) leaf. */
export function paintMomijiLeafCanvas(brightRed: string, deepRed: string): HTMLCanvasElement {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.60;

  // Slender woody maple petiole
  ctx.strokeStyle = '#6b1812';
  ctx.lineWidth = 3.0;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx + 2, size * 0.94);
  ctx.quadraticCurveTo(cx + 5, size * 0.78, cx, cy);
  ctx.stroke();

  const lobes = [
    { angle: -Math.PI * 0.5, len: 0.49, width: 0.074 },
    { angle: -Math.PI * 0.5 - 0.54, len: 0.44, width: 0.068 },
    { angle: -Math.PI * 0.5 + 0.54, len: 0.44, width: 0.068 },
    { angle: -Math.PI * 0.5 - 1.12, len: 0.35, width: 0.058 },
    { angle: -Math.PI * 0.5 + 1.12, len: 0.35, width: 0.058 },
    { angle: -Math.PI * 0.5 - 1.76, len: 0.22, width: 0.044 },
    { angle: -Math.PI * 0.5 + 1.76, len: 0.22, width: 0.044 },
  ];

  const grad = ctx.createRadialGradient(cx, cy, 8, cx, cy - 22, size * 0.49);
  grad.addColorStop(0.0, deepRed);
  grad.addColorStop(0.55, brightRed);
  grad.addColorStop(0.92, '#c4532e');
  grad.addColorStop(1.0, '#7c2418');

  ctx.fillStyle = grad;
  for (const lobe of lobes) {
    const cosA = Math.cos(lobe.angle);
    const sinA = Math.sin(lobe.angle);
    const perpX = -sinA;
    const perpY = cosA;

    // Finely serrated tapering maple lobe contour.
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    const steps = 14;
    for (let i = 1; i <= steps; i++) {
      const s = i / steps;
      const env = Math.sin(Math.pow(s, 0.72) * Math.PI);
      const tooth = i < steps ? (i % 2 === 0 ? 1.18 : 0.84) : 0;
      const w = size * lobe.width * env * tooth;
      const dist = size * lobe.len * s;
      ctx.lineTo(cx + cosA * dist + perpX * w, cy + sinA * dist + perpY * w);
    }
    for (let i = steps - 1; i >= 1; i--) {
      const s = i / steps;
      const env = Math.sin(Math.pow(s, 0.72) * Math.PI);
      const tooth = i % 2 === 0 ? 1.18 : 0.84;
      const w = size * lobe.width * env * tooth;
      const dist = size * lobe.len * s;
      ctx.lineTo(cx + cosA * dist - perpX * w, cy + sinA * dist - perpY * w);
    }
    ctx.closePath();
    ctx.fill();
  }

  // Delicate dark crimson veins along each lobe.
  ctx.strokeStyle = 'rgba(58, 10, 8, 0.42)';
  ctx.lineWidth = 1.25;
  for (const lobe of lobes) {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(
      cx + Math.cos(lobe.angle) * size * lobe.len * 0.86,
      cy + Math.sin(lobe.angle) * size * lobe.len * 0.86,
    );
    ctx.stroke();
  }

  return canvas;
}

/** Uniforms of `CANOPY_LIGHT_GLSL`, owned by `OverhangingBranches`. */
export interface CanopyLightUniforms {
  [name: string]: THREE.IUniform;
  /** Sunlight passing through leaves: sun colour × strength (0 under cloud and at night). */
  uCanopySun: { value: THREE.Color };
  uUnderwaterLightIntensity: { value: number };
  uUnderwaterLightColor: { value: THREE.Color };
  uUnderwaterLightPos: { value: readonly THREE.Vector3[] };
}

/**
 * Extra light on leaves up in the canopy (multiplied by the leaf's colour), shared by the
 * branches and the leaves they shed so nothing changes when one lets go: sunlight glowing
 * through the blade, and at night a faint cool underglow from the pond's wall fixtures.
 * Needs `NIGHT_LIGHTING_GLSL` before it.
 */
export const CANOPY_LIGHT_GLSL = /* glsl */ `
  uniform vec3 uCanopySun;

  vec3 canopyBacklight(vec3 n) {
    return uCanopySun * (0.55 + 0.45 * (0.5 + 0.5 * n.y));
  }

  vec3 canopyNightRim(vec3 p) {
    vec3 glow = vec3(0.0);
    if (uUnderwaterLightIntensity > 0.005) {
      // The beams spread upward: the lit water below reaches further than a bare lamp would.
      vec3 low = vec3(p.x, p.y * 0.3, p.z);
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec3 toLamp;
        glow += nightFixtureBeam(low, uUnderwaterLightPos[i], toLamp);
      }
      glow *= NIGHT_RIM_TINT * uUnderwaterLightColor
            * (uUnderwaterLightIntensity * ${glslFloat(POND_CONFIG.foliage.branches.nightRimGain)});
    }
    return glow;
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

/** Share of a bokeh texture's side taken by the leaf; the rest is room for its blur. */
export const BOKEH_LEAF_INSET = 0.72;
/** Blur radii are measured in pixels of a leaf texture this wide. */
export const BOKEH_BLUR_UNIT = 128;
/** Side of the bokeh leaves (texels): nearly sharp leaves are seen close up. */
const BOKEH_SIZE = 256;
/** Side of the canopy-shadow cluster texture (texels). */
const CLUSTER_SIZE = 128;

const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const LINEAR_STEPS = 8191;
const LINEAR_TO_SRGB = new Uint8Array(LINEAR_STEPS + 1);
for (let i = 0; i <= LINEAR_STEPS; i++) {
  const c = i / LINEAR_STEPS;
  LINEAR_TO_SRGB[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
}
const linearToSrgbByte = (c: number): number =>
  LINEAR_TO_SRGB[Math.round(Math.min(Math.max(c, 0), 1) * LINEAR_STEPS)];

/**
 * Out-of-focus copy of a canvas as an open lens sees it: every pixel is spread over a uniform
 * disc, in linear light with premultiplied alpha (no dark fringes), like the live lens blur of
 * the falling leaves. Pure JS: `ctx.filter` is missing on older iOS. Each output pixel sums the
 * disc's rows from running totals, so the cost grows with the radius, not the disc's area. Wide
 * discs leave nothing finer than a few texels: they are summed at every other texel only.
 * Returns straight-alpha sRGB bytes with v = 0 at the bottom of the canvas.
 */
function discBlur(canvas: HTMLCanvasElement, radius: number): Uint8Array {
  const { width: w, height: h } = canvas;
  const src = canvas.getContext('2d')!.getImageData(0, 0, w, h).data;
  // Running row totals of premultiplied linear RGBA.
  const row = (w + 1) * 4;
  const totals = new Float32Array(row * h);
  let meanR = 0;
  let meanG = 0;
  let meanB = 0;
  let sum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const t = y * row + x * 4;
      const a = src[i + 3] / 255;
      const r = SRGB_TO_LINEAR[src[i]] * a;
      const g = SRGB_TO_LINEAR[src[i + 1]] * a;
      const b = SRGB_TO_LINEAR[src[i + 2]] * a;
      totals[t + 4] = totals[t] + r;
      totals[t + 5] = totals[t + 1] + g;
      totals[t + 6] = totals[t + 2] + b;
      totals[t + 7] = totals[t + 3] + a;
      meanR += r;
      meanG += g;
      meanB += b;
      sum += a;
    }
  }
  const inv = 1 / Math.max(sum, 1e-4);
  const fillR = linearToSrgbByte(meanR * inv);
  const fillG = linearToSrgbByte(meanG * inv);
  const fillB = linearToSrgbByte(meanB * inv);

  const reach = Math.floor(radius);
  const spans = new Int32Array(reach * 2 + 1);
  let area = 0;
  for (let dy = -reach; dy <= reach; dy++) {
    const span = Math.round(Math.sqrt(Math.max(radius * radius - dy * dy, 0)));
    spans[dy + reach] = span;
    area += span * 2 + 1;
  }

  // Premultiplied linear means on a grid of every `step`-th texel (edges included).
  const step = radius >= 8 ? 2 : 1;
  const gw = Math.floor((w - 1) / step) + 2;
  const gh = Math.floor((h - 1) / step) + 2;
  const grid = new Float32Array(gw * gh * 4);
  for (let gy = 0; gy < gh; gy++) {
    const y = gy * step;
    const y0 = Math.max(0, y - reach);
    const y1 = Math.min(h - 1, y + reach);
    for (let gx = 0; gx < gw; gx++) {
      const x = gx * step;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const span = spans[yy - y + reach];
        const from = yy * row + Math.max(0, x - span) * 4;
        const upTo = yy * row + Math.min(w, x + span + 1) * 4;
        r += totals[upTo] - totals[from];
        g += totals[upTo + 1] - totals[from + 1];
        b += totals[upTo + 2] - totals[from + 2];
        a += totals[upTo + 3] - totals[from + 3];
      }
      const o = (gy * gw + gx) * 4;
      grid[o] = Math.max(r, 0) / area;
      grid[o + 1] = Math.max(g, 0) / area;
      grid[o + 2] = Math.max(b, 0) / area;
      grid[o + 3] = Math.max(a, 0) / area;
    }
  }

  const out = new Uint8Array(w * h * 4);
  const mean = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    const to = (h - 1 - y) * w * 4;
    const gy = Math.floor(y / step);
    const ty = y / step - gy;
    for (let x = 0; x < w; x++) {
      const gx = Math.floor(x / step);
      const tx = x / step - gx;
      const p = (gy * gw + gx) * 4;
      const q = p + gw * 4;
      for (let c = 0; c < 4; c++) {
        const top = grid[p + c] + (grid[p + 4 + c] - grid[p + c]) * tx;
        const bottom = grid[q + c] + (grid[q + 4 + c] - grid[q + c]) * tx;
        mean[c] = top + (bottom - top) * ty;
      }
      const o = to + x * 4;
      const alpha = Math.round(255 * Math.min(mean[3], 1));
      // Nearly clear texels carry the leaf's mean colour, so mip levels have no fringe either.
      const bleed = alpha < 8;
      out[o] = bleed ? fillR : linearToSrgbByte(mean[0] / mean[3]);
      out[o + 1] = bleed ? fillG : linearToSrgbByte(mean[1] / mean[3]);
      out[o + 2] = bleed ? fillB : linearToSrgbByte(mean[2] / mean[3]);
      out[o + 3] = alpha;
    }
  }
  return out;
}

function createBokehCanvas(size: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

function finishBokehTexture(tex: THREE.DataTexture | THREE.DataArrayTexture): void {
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
}

/**
 * Pre-blurred leaves for the canopy: one texture layer per blur radius and leaf, ordered
 * `radius index × leaf count + leaf index`, so all canopy leaves share a single draw call and
 * each pixel costs two fetches (the nearest two blurs) however strong its blur is.
 */
export function createBokehLeafTexture(
  leaves: readonly HTMLCanvasElement[],
  blurRadiiPx: readonly number[],
): THREE.DataArrayTexture {
  const layerBytes = BOKEH_SIZE * BOKEH_SIZE * 4;
  const data = new Uint8Array(layerBytes * leaves.length * blurRadiiPx.length);
  const ctx = createBokehCanvas(BOKEH_SIZE);
  const side = BOKEH_SIZE * BOKEH_LEAF_INSET;
  const inset = (BOKEH_SIZE - side) / 2;
  leaves.forEach((leaf, i) => {
    ctx.clearRect(0, 0, BOKEH_SIZE, BOKEH_SIZE);
    ctx.drawImage(leaf, inset, inset, side, side);
    blurRadiiPx.forEach((radius, tier) => {
      data.set(discBlur(ctx.canvas, (radius * BOKEH_SIZE) / BOKEH_BLUR_UNIT), (tier * leaves.length + i) * layerBytes);
    });
  });
  const tex = new THREE.DataArrayTexture(
    data,
    BOKEH_SIZE,
    BOKEH_SIZE,
    leaves.length * blurRadiiPx.length,
  );
  finishBokehTexture(tex);
  return tex;
}

/** Soft sun shadow of a twig with a handful of leaves (twig along the texture's vertical). */
export function createCanopyShadowClusterTexture(
  leaves: readonly HTMLCanvasElement[],
  blurRadiusPx: number,
): THREE.DataTexture {
  const ctx = createBokehCanvas(CLUSTER_SIZE);
  const S = CLUSTER_SIZE;
  // Leaf stems meet the twig; each entry: position along & beside the twig, turn, size.
  const stamps = [
    [0.3, -0.13, -1.0, 0.36],
    [0.36, 0.14, 0.9, 0.34],
    [0.52, -0.12, -0.7, 0.38],
    [0.6, 0.13, 0.75, 0.35],
    [0.74, 0.0, 0.1, 0.38],
  ] as const;
  ctx.strokeStyle = '#000';
  ctx.lineCap = 'round';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(S * 0.5, S * 0.86);
  ctx.quadraticCurveTo(S * 0.47, S * 0.55, S * 0.5, S * 0.28);
  ctx.stroke();
  stamps.forEach(([along, beside, turn, size], i) => {
    ctx.save();
    ctx.translate(S * (0.5 + beside), S * (0.98 - along));
    ctx.rotate(turn);
    ctx.drawImage(leaves[i % leaves.length], -S * size * 0.5, -S * size * 0.5, S * size, S * size);
    ctx.restore();
  });
  const data = discBlur(ctx.canvas, blurRadiusPx);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 2;
    data[i + 1] = 7;
    data[i + 2] = 4;
  }
  const tex = new THREE.DataTexture(data, S, S);
  finishBokehTexture(tex);
  return tex;
}
