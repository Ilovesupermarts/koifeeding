import * as THREE from 'three';
import { createRng } from '../pond/rockGeometry';
import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import { noteRib } from './leafRibs';
import { WET_LEAF_GLSL, type WetLeafUniforms } from './leafWetness';

const [SKY_X, SKY_Y, SKY_Z] = new THREE.Vector3(...POND_CONFIG.foliage.branches.skySide).normalize().toArray();

/** Paler, slightly washed-out underside, shared by floating and falling leaves (they must match). */
export const LEAF_UNDERSIDE_GLSL = /* glsl */ `
  vec3 leafUnderside(vec3 c) {
    float l = dot(c, vec3(0.30, 0.55, 0.15));
    return mix(c, vec3(l), 0.22) * 1.12 + 0.012;
  }
`;

/** Side of every painted leaf canvas (pixels). */
export const LEAF_CANVAS_SIZE = 256;

export type Point = readonly [number, number];

/** Autumn colours of a painted maple leaf, from where the lobes meet out to their tips. */
export interface MomijiPalette {
  readonly centre: string;
  readonly mid: string;
  readonly tip: string;
}

/** Colours of a painted ginkgo leaf: sunlit pleats, and the valleys between them. */
export interface GinkgoPalette {
  readonly light: string;
  readonly deep: string;
}

export function createLeafCanvas(): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = LEAF_CANVAS_SIZE;
  canvas.height = LEAF_CANVAS_SIZE;
  const ctx = canvas.getContext('2d')!;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  return ctx;
}

export function tracePolygon(ctx: CanvasRenderingContext2D, points: readonly Point[]): void {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

/** A line along `points` that thins from `from` to `to` pixels: petioles, midribs and veins. */
export function strokeTapered(
  ctx: CanvasRenderingContext2D,
  points: readonly Point[],
  from: number,
  to: number,
): void {
  for (let i = 1; i < points.length; i++) {
    ctx.lineWidth = from + ((to - from) * (i - 1)) / Math.max(points.length - 2, 1);
    ctx.beginPath();
    ctx.moveTo(...points[i - 1]);
    ctx.lineTo(...points[i]);
    ctx.stroke();
  }
}

/** Points along a quadratic curve. */
export function curvePoints(a: Point, control: Point, b: Point, steps: number): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const u = 1 - t;
    return [
      u * u * a[0] + 2 * u * t * control[0] + t * t * b[0],
      u * u * a[1] + 2 * u * t * control[1] + t * t * b[1],
    ] as const;
  });
}

/** Uneven autumn pigment: soft blotches, painted inside the current clip. */
function paintMottling(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  tints: readonly string[],
  count: number,
  strength: number,
): void {
  const size = LEAF_CANVAS_SIZE;
  for (let i = 0; i < count; i++) {
    const x = size * (0.12 + 0.76 * rng());
    const y = size * (0.1 + 0.74 * rng());
    const radius = size * (0.03 + 0.09 * rng());
    const tint = tints[Math.floor(rng() * tints.length)];
    const blotch = ctx.createRadialGradient(x, y, 0, x, y, radius);
    blotch.addColorStop(0, `rgba(${tint}, ${strength * (0.4 + 0.6 * rng())})`);
    blotch.addColorStop(1, `rgba(${tint}, 0)`);
    ctx.fillStyle = blotch;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
}

/**
 * Paints a delicate pleated ginkgo (Ichō) fan: concave sides sweeping out of a slender petiole,
 * a ruffled rim with a soft central cleft, and light and shadow alternating over its folds.
 * `variant` seeds the small irregularities that keep neighbours from looking stamped.
 */
export function paintGinkgoLeafCanvas(palette: GinkgoPalette, variant: number): HTMLCanvasElement {
  const ctx = createLeafCanvas();
  const size = LEAF_CANVAS_SIZE;
  const rng = createRng(5209 + variant * 97);
  const between = (a: number, b: number): number => a + (b - a) * rng();

  const cx = size * 0.5;
  const baseY = size * 0.74;
  const radius = size * 0.52;
  const halfAngle = between(0.8, 0.86);
  const lean = between(-0.05, 0.05);
  const cleftAt = 0.5 + between(-0.04, 0.04);
  const cleftDepth = between(0.13, 0.24);
  const lopsided = between(-0.035, 0.035);
  // Broad enough to still read through the canopy's soft focus.
  const pleats = 11;
  // Uneven folds: borders between pleats, as shares of the spread (0..1).
  const folds = Array.from({ length: pleats + 1 }, (_, i) =>
    i === 0 || i === pleats ? i / pleats : (i + between(-0.22, 0.22)) / pleats,
  );
  const wavePhase = between(0, 6);

  const angleAt = (t: number): number => -Math.PI * 0.5 + lean + (t * 2 - 1) * halfAngle;
  const rimAt = (t: number): number => {
    const across = t * 2 - 1;
    const cleft = cleftDepth * Math.exp(-(((t - cleftAt) / 0.045) ** 2));
    const ruffle = 0.016 * Math.sin(t * Math.PI * 7 + wavePhase) + 0.009 * Math.sin(t * Math.PI * 19 + wavePhase * 2);
    // Outer corners round off; one side is a little fuller than the other.
    const corner = 0.2 * Math.abs(across) ** 5;
    return radius * (0.96 - cleft + ruffle - corner + lopsided * across);
  };
  const place = (t: number, r: number): Point => {
    const a = angleAt(t);
    return [cx + Math.cos(a) * r, baseY + Math.sin(a) * r];
  };

  // Slender petiole, sage where it leaves the twig and gold where it opens into the blade.
  ctx.strokeStyle = '#8d7434';
  strokeTapered(
    ctx,
    curvePoints([cx - 3, size * 0.945], [cx - 6 + between(-2, 6), size * 0.84], [cx, baseY - 2], 10),
    2.4,
    3.4,
  );

  const rim: Point[] = [];
  const rimSteps = 90;
  for (let i = 0; i <= rimSteps; i++) rim.push(place(i / rimSteps, rimAt(i / rimSteps)));
  // Side margins: hugging the petiole first, then curving out to the corners.
  const side = (corner: Point, sign: number): Point[] =>
    curvePoints([cx + sign * 1.6, baseY + 1], [cx + sign * radius * 0.24, baseY - radius * 0.34], corner, 40);
  let outline = [...side(rim[0], -1), ...rim.slice(1, -1), ...side(rim[rimSteps], 1).reverse()];
  // Soften the corners and the cleft: living margins have no sharp turns.
  for (let pass = 0; pass < 12; pass++) {
    outline = outline.map(([x, y], i): Point => {
      if (i === 0 || i === outline.length - 1) return [x, y];
      const [px, py] = outline[i - 1];
      const [qx, qy] = outline[i + 1];
      return [(px + 2 * x + qx) / 4, (py + 2 * y + qy) / 4];
    });
  }

  ctx.save();
  tracePolygon(ctx, outline);
  const blade = ctx.createRadialGradient(cx, baseY, radius * 0.04, cx, baseY, radius);
  blade.addColorStop(0, '#7f7434');
  blade.addColorStop(0.3, palette.deep);
  blade.addColorStop(0.66, palette.light);
  blade.addColorStop(0.86, palette.light);
  blade.addColorStop(1, palette.deep);
  ctx.fillStyle = blade;
  ctx.fill();
  ctx.clip();

  // Accordion pleats: each fold has a sunlit ridge falling off into a warm shaded valley.
  for (let i = 0; i < pleats; i++) {
    const from = folds[i];
    const to = folds[i + 1];
    const far = radius * 1.05;
    const a = place(from, far);
    const b = place(to, far);
    const depth = between(0.75, 1.15);
    const relief = ctx.createLinearGradient(...place(from, far * 0.62), ...place(to, far * 0.62));
    relief.addColorStop(0, `rgba(255, 236, 182, ${0.36 * depth})`);
    relief.addColorStop(0.42, 'rgba(255, 232, 170, 0.04)');
    relief.addColorStop(0.6, 'rgba(112, 72, 18, 0.05)');
    relief.addColorStop(1, `rgba(96, 58, 14, ${0.42 * depth})`);
    ctx.fillStyle = relief;
    tracePolygon(ctx, [[cx, baseY], a, b]);
    ctx.fill();
    if (i > 0) noteRib(ctx, [place(from, radius * 0.3), place(from, rimAt(from) * 0.94)], -0.2);
  }

  paintMottling(ctx, rng, ['118, 82, 24', '255, 226, 150', '140, 120, 48'], 16, 0.2);

  // Fine veins forking in two on their way to the rim, as only ginkgo veins do.
  for (let i = 0; i < 15; i++) {
    const t = (i + 0.5 + between(-0.2, 0.2)) / 15;
    const fork = between(0.38, 0.6);
    ctx.strokeStyle = 'rgba(112, 74, 22, 0.3)';
    strokeTapered(ctx, [place(t, radius * 0.08), place(t, radius * fork)], 1, 1);
    for (const turn of [-0.014, 0.014]) {
      strokeTapered(ctx, [place(t, radius * fork), place(t + turn, rimAt(t))], 0.8, 0.8);
    }
  }

  // Toasted margin.
  tracePolygon(ctx, outline);
  ctx.strokeStyle = 'rgba(132, 82, 26, 0.42)';
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(112, 66, 20, 0.4)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
  return ctx.canvas;
}

/** Lobes of a maple leaf from its left base round to its right: turn from the tip lobe, length, half width. */
const MOMIJI_LOBES: ReadonlyArray<readonly [number, number, number]> = [
  [-1.98, 0.225, 0.037],
  [-1.3, 0.365, 0.056],
  [-0.66, 0.45, 0.067],
  [0, 0.49, 0.072],
  [0.66, 0.45, 0.067],
  [1.3, 0.365, 0.056],
  [1.98, 0.225, 0.037],
];

/**
 * Paints a slender Japanese maple (Momiji / Acer palmatum) leaf: seven deeply divided lobes
 * drawn out to fine tips, each folded along a pale midrib with one half catching the light.
 * The blade is one closed outline split into lobe halves, so no seams show where lobes meet.
 * `variant` seeds the bends and pigment that keep neighbours from looking stamped.
 */
export function paintMomijiLeafCanvas(palette: MomijiPalette, variant: number): HTMLCanvasElement {
  const ctx = createLeafCanvas();
  const size = LEAF_CANVAS_SIZE;
  const rng = createRng(3121 + variant * 131);
  const between = (a: number, b: number): number => a + (b - a) * rng();
  const cx = size * 0.5;
  const cy = size * 0.6;
  const steps = 26;

  const lobes = MOMIJI_LOBES.map(([turn, len, width]) => ({
    angle: -Math.PI * 0.5 + turn + between(-0.055, 0.055),
    len: size * len * between(0.94, 1.03),
    width: size * width * between(0.92, 1.08),
    bend: between(-0.13, 0.13) + Math.sign(turn) * 0.05,
  }));
  type Lobe = (typeof lobes)[number];
  /** Point `s` (0..1) along a lobe's midrib and `off` pixels to its side. */
  const along = (lobe: Lobe, s: number, off: number): Point => {
    const a = lobe.angle + lobe.bend * s * s;
    const r = lobe.len * s;
    return [cx + Math.cos(a) * r - Math.sin(a) * off, cy + Math.sin(a) * r + Math.cos(a) * off];
  };
  /** Half width at `s`: broadest low on the lobe, then drawn out into a fine tip; small forward teeth. */
  const halfWidth = (lobe: Lobe, s: number): number => {
    const broadest = 0.37;
    const belly =
      s < broadest
        ? Math.sin((Math.PI / 2) * (s / broadest)) ** 0.8
        : Math.cos((Math.PI / 2) * Math.min((s - broadest) / (1 - broadest), 1)) ** 1.25;
    const tooth = ((s * steps * 0.5) % 1) - 0.5;
    return lobe.width * belly * (1 + 0.11 * tooth * Math.min(1, (1 - s) * 4));
  };

  // Petiole: slender, olive-crimson, thickest at the twig.
  ctx.strokeStyle = '#6d3a24';
  strokeTapered(
    ctx,
    curvePoints([cx + 2, size * 0.945], [cx + between(1, 9), size * 0.79], [cx, cy], 12),
    3,
    2,
  );

  // A lobe's edge starts where it comes clear of its neighbour, half way round to it.
  const edge = (lobe: Lobe, side: 1 | -1, neighbour: Lobe | undefined): Point[] => {
    const border = neighbour ? Math.abs(neighbour.angle - lobe.angle) / 2 : Math.PI;
    const points: Point[] = [];
    for (let i = 0; i <= steps * 2; i++) {
      const s = 0.12 + 0.88 * (i / (steps * 2));
      const off = halfWidth(lobe, s);
      const turn = Math.atan2(off, lobe.len * s) + side * lobe.bend * s * s;
      if (points.length > 0 || turn < border - 0.02) points.push(along(lobe, s, side * off));
    }
    return points;
  };
  const base: Point = [cx, cy + size * 0.02];
  const rims = lobes.map((lobe, i) => [edge(lobe, -1, lobes[i - 1]), edge(lobe, 1, lobes[i + 1])] as const);
  // Bays between neighbouring lobes, close to the centre.
  const bays = lobes.slice(1).map((lobe, i): Point => {
    const reach = ([x, y]: Point): number => Math.hypot(x - cx, y - cy);
    const r = 0.94 * Math.min(reach(rims[i][1][0]), reach(rims[i + 1][0][0]));
    const a = (lobes[i].angle + lobe.angle) / 2;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  });
  // Each half: centre, bay, outer edge up to the tip, and back down the midrib.
  const halves = lobes.flatMap((lobe, i) =>
    ([-1, 1] as const).map((side) => ({
      lobe,
      side,
      bay: (side < 0 ? bays[i - 1] : bays[i]) ?? base,
      rim: rims[i][side < 0 ? 0 : 1],
    })),
  );
  const outline: Point[] = [base];
  for (const { side, bay, rim } of halves) {
    if (side < 0) outline.push(bay, ...rim);
    else outline.push(...rim.slice(0, -1).reverse());
  }

  ctx.save();
  tracePolygon(ctx, outline);
  ctx.fillStyle = palette.mid;
  ctx.fill();
  ctx.clip();

  for (const { lobe, side, bay, rim } of halves) {
    const rib = Array.from({ length: 9 }, (_, i) => along(lobe, 1 - i / 8, 0));
    tracePolygon(ctx, [[cx, cy], bay, ...rim, ...rib]);
    const [tipX, tipY] = along(lobe, 1, 0);
    const pigment = ctx.createLinearGradient(cx, cy, tipX, tipY);
    pigment.addColorStop(0, palette.centre);
    pigment.addColorStop(0.16, palette.centre);
    pigment.addColorStop(0.55, palette.mid);
    pigment.addColorStop(1, palette.tip);
    ctx.fillStyle = pigment;
    ctx.fill();
    // Fold relief: the half turned to the light glows toward its edge, the other falls into shade.
    const a = lobe.angle + lobe.bend * 0.3;
    const lit = (-Math.sin(a) * -0.62 + Math.cos(a) * -0.78) * side;
    const from = along(lobe, 0.5, 0);
    const to = along(lobe, 0.5, side * lobe.width * 1.15);
    const relief = ctx.createLinearGradient(...from, ...to);
    if (lit > 0) {
      relief.addColorStop(0, `rgba(255, 206, 164, ${0.02 + 0.06 * lit})`);
      relief.addColorStop(1, `rgba(255, 196, 146, ${0.08 + 0.17 * lit})`);
    } else {
      relief.addColorStop(0, `rgba(44, 2, 14, ${0.2 - 0.18 * lit})`);
      relief.addColorStop(1, `rgba(44, 2, 14, ${0.05 - 0.06 * lit})`);
    }
    ctx.fillStyle = relief;
    ctx.fill();
  }

  paintMottling(ctx, rng, ['64, 6, 18', '255, 176, 96', '150, 24, 26'], 18, 0.2);

  for (const lobe of lobes) {
    // Feather veins: a dark crease with a pale line beside it.
    const pairs = Math.round(3 + (lobe.len / size) * 7);
    for (let k = 0; k < pairs; k++) {
      const s = 0.26 + (0.56 * (k + between(0, 0.4))) / pairs;
      for (const side of [-1, 1] as const) {
        const reach = halfWidth(lobe, s + 0.1) * 0.86;
        const vein = curvePoints(along(lobe, s, 0), along(lobe, s + 0.05, side * reach * 0.62), along(lobe, s + 0.13, side * reach), 4);
        ctx.strokeStyle = 'rgba(52, 4, 14, 0.15)';
        strokeTapered(ctx, vein, 1.3, 0.6);
        ctx.strokeStyle = 'rgba(255, 196, 150, 0.16)';
        strokeTapered(ctx, vein.map(([x, y]) => [x - 0.7, y - 0.7] as const), 0.8, 0.4);
      }
    }
    noteRib(ctx, Array.from({ length: 7 }, (_, i) => along(lobe, 0.08 + 0.13 * i, 0)), 0.34);
    // Luminous midrib, fading toward the tip.
    const rib = Array.from({ length: 13 }, (_, i) => along(lobe, (i / 12) * 0.9, 0));
    ctx.strokeStyle = 'rgba(48, 2, 12, 0.24)';
    strokeTapered(ctx, rib.map(([x, y]) => [x + 0.9, y + 0.9] as const), 2.2, 0.8);
    for (let i = 1; i < rib.length; i++) {
      const fade = 1 - i / rib.length;
      ctx.strokeStyle = `rgba(255, 200, 152, ${0.12 + 0.3 * fade})`;
      strokeTapered(ctx, [rib[i - 1], rib[i]], 0.8 + 1.1 * fade, 0.8);
    }
  }

  // Olive-crimson junction where the petiole fans out into the midribs, and a darker margin.
  const junction = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.05);
  junction.addColorStop(0, 'rgba(104, 74, 34, 0.62)');
  junction.addColorStop(1, 'rgba(104, 60, 34, 0)');
  ctx.fillStyle = junction;
  ctx.fillRect(0, 0, size, size);
  tracePolygon(ctx, outline);
  ctx.strokeStyle = 'rgba(58, 6, 14, 0.3)';
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.restore();
  return ctx.canvas;
}

/** Uniforms of `CANOPY_LIGHT_GLSL`, owned by `OverhangingBranches`. */
export interface CanopyLightUniforms {
  [name: string]: THREE.IUniform;
  /** Sunlight passing through leaves: sun colour × strength (0 under cloud and at night). */
  uCanopySun: { value: THREE.Color };
  /** What the blade does to light passing through it (`AUTUMN_CANOPY_TINT`, or the blossoms' own). */
  uCanopyTint: { value: THREE.Vector3 };
  /** 1 in autumn: light through yellow and green leaves stays clear instead of turning orange. */
  uCanopyGold: { value: number };
  /** Colour of the deepest shade: black among maples, rose-lavender inside the blossom clouds. */
  uShadeTint: { value: THREE.Vector3 };
}

/** Light through yellow and green ones. */
const GOLD_TINT = [1.12, 1.02, 0.5] as const;
/** Light through red and orange leaves comes out warmer. */
export const AUTUMN_CANOPY_TINT = [1.22, 0.86, 0.56] as const;

/**
 * Extra light on leaves up in the canopy, shared by the branches and the leaves they shed so
 * nothing changes when one lets go. `canopyBacklight()` is sunlight coming through the blade: it
 * takes on the leaf's own colour, tinted (`uCanopyTint`), and is strongest in the thin outer blade and on leaves
 * no others shade (`plane`: position on the painted leaf, ±0.5; `shade`: its share of the light).
 */
export const CANOPY_LIGHT_GLSL = /* glsl */ `
  uniform vec3 uCanopySun;
  uniform vec3 uCanopyTint;
  uniform float uCanopyGold;
  uniform vec3 uShadeTint;

  // What is left of the light on a leaf whose neighbours let through this share of it.
  vec3 canopyShade(float shade) {
    return mix(uShadeTint, vec3(1.0), shade);
  }

  // The sky is open over the pond and shut by the trees behind the boughs: even without a sun a
  // blade that turns that way is brighter than one turned from it (1 for a level one).
  float canopyForm(vec3 n) {
    return 1.0 + ${f(POND_CONFIG.foliage.branches.skyForm)} * (dot(n, vec3(${f(SKY_X)}, ${f(SKY_Y)}, ${f(SKY_Z)})) - ${f(SKY_Y)});
  }

  vec3 canopyBacklight(vec3 albedo, vec2 plane, vec3 n, float shade) {
    vec3 tint = uCanopyTint;
    if (uCanopyGold > 0.0) tint = mix(tint, vec3(${GOLD_TINT.map(f).join(', ')}), smoothstep(0.3, 0.75, albedo.g / max(albedo.r, 0.02)));
    vec3 through = pow(max(albedo, vec3(0.001)), vec3(0.75)) * tint;
    float thin = 0.65 + 0.55 * min(length(plane), 0.6);
    return uCanopySun * through * (thin * shade * (0.55 + 0.45 * (0.5 + 0.5 * n.y)));
  }
`;

/**
 * A painted leaf's pixels (v = 0 at the bottom). Transparent texels carry the leaf's mean colour
 * (a canvas stores them as black), so mip levels and the falling leaves' lens blur never pick up
 * a dark fringe.
 */
function bledLeafPixels(canvas: HTMLCanvasElement): Uint8Array {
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

  // Flip rows here: v = 0 is the bottom of the canvas, as with painted textures.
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
  return out;
}

/** The season's loose leaves in one texture (a layer each), for everything that falls and floats. */
export interface LoosePaintings {
  [name: string]: THREE.IUniform;
  uLoose: { value: THREE.DataArrayTexture };
  /** Layer of the first of them in the drop map (`LeafWetness`). */
  uLooseWet: { value: number };
}

/** A leaf touching the water: soaked and dark where the water licks at it, cut off below. */
export const WATERLINE_GLSL = /* glsl */ `
  float waterlineShade(float height) {
    return mix(0.6, 1.0, smoothstep(-0.002, 0.01, height));
  }
  float waterlineCut(float height) {
    return smoothstep(-0.002, 0.002, height);
  }
`;

/**
 * Shades the floating leaves' double-sided standard material, all of them in one `InstancedMesh`
 * (`aLayer`: which painting): a paler underside, rain, and a waterline where part of a waterlogged
 * leaf lies under water: the surface pass draws only what is dry, `SinkingLeaves` the rest. `curl`: height
 * of the blade over the square of the way from its middle (leaf widths).
 */
export function patchFloatingLeaf(
  material: THREE.MeshStandardMaterial,
  paintings: LoosePaintings,
  wet: WetLeafUniforms,
  curl: number,
): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wet, paintings);
    const varyings = /* glsl */ `
      varying vec2 vLeafUv;
      flat varying float vLayer;
      flat varying vec3 vLeafX;
      flat varying vec3 vLeafZ;
      varying float vLeafHeight;
    `;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float aLayer;\n${varyings}`)
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        vLeafUv = uv;
        vLayer = aLayer;
        vLeafX = normalize(instanceMatrix[0].xyz);
        vLeafZ = normalize(instanceMatrix[2].xyz);
        vLeafHeight = (instanceMatrix * vec4(transformed, 1.0)).y;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\n${varyings}\nuniform sampler2DArray uLoose;\nuniform float uLooseWet;\nconst float LEAF_DISH = ${f(curl)};\n${LEAF_UNDERSIDE_GLSL}\n${WATERLINE_GLSL}\n${WET_LEAF_GLSL}`,
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        // Rain: through a bead another spot of the blade is seen.
        Bead bead = noBead();
        if (uWetness > 0.0) {
          vec2 plane = vec2(vLeafUv.x - 0.5, 0.5 - vLeafUv.y);
          vec3 up = cross(vLeafZ, vLeafX);
          bead = beadOn(plane, uLooseWet + vLayer, vLeafX + 2.0 * LEAF_DISH * plane.x * up,
            vLeafZ + 2.0 * LEAF_DISH * plane.y * up, normalize(vViewPosition * mat3(viewMatrix)), 0.0);
        }
        diffuseColor *= texture(uLoose, vec3(vLeafUv + vec2(bead.shift.x, -bead.shift.y), vLayer));
        if (vLeafHeight < -0.002) discard;
        if (!gl_FrontFacing) diffuseColor.rgb = leafUnderside(diffuseColor.rgb);`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        if (uWetness > 0.0) outgoingLight = wetLeaf(outgoingLight, bead, 1.0);
        outgoingLight *= waterlineShade(vLeafHeight);
        diffuseColor.a *= waterlineCut(vLeafHeight);
        #include <opaque_fragment>`,
      );
  };
  material.customProgramCacheKey = () => 'floating-leaf';
}

/** Blur radii are measured in pixels of a leaf texture this wide. */
export const BOKEH_BLUR_UNIT = 128;
/** Side of the bokeh leaves (texels): the lowest leaves are only gently blurred. */
const BOKEH_SIZE = 256;
/** Side of a leaf under water (texels): it is seen from further away, through moving water. */
const SUNKEN_LEAF_SIZE = 128;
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
 * discs leave nothing finer than a few texels: they are summed at every second or fourth texel only.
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
  const step = radius >= 16 ? 4 : radius >= 8 ? 2 : 1;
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

function createScratchCanvas(size: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

function finishLeafTexture(tex: THREE.DataTexture | THREE.DataArrayTexture): void {
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
}

/** Every loose leaf at full size as one layer of a single texture, for those in the air and afloat. */
export function createLooseLeafTexture(leaves: readonly HTMLCanvasElement[]): THREE.DataArrayTexture {
  const layerBytes = LEAF_CANVAS_SIZE * LEAF_CANVAS_SIZE * 4;
  if (leaves.length === 0) return noLeafTexture();
  const data = new Uint8Array(layerBytes * leaves.length);
  leaves.forEach((leaf, i) => data.set(bledLeafPixels(leaf), i * layerBytes));
  const tex = new THREE.DataArrayTexture(data, LEAF_CANVAS_SIZE, LEAF_CANVAS_SIZE, leaves.length);
  finishLeafTexture(tex);
  tex.anisotropy = 4;
  return tex;
}

/** Stands in where a season has no loose leaves at all: one clear pixel (a texture needs a layer). */
function noLeafTexture(): THREE.DataArrayTexture {
  const tex = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1);
  tex.needsUpdate = true;
  return tex;
}

/** The same, smaller, for all leaves under water. */
export function createLeafArrayTexture(leaves: readonly HTMLCanvasElement[]): THREE.DataArrayTexture {
  if (leaves.length === 0) return noLeafTexture();
  const size = SUNKEN_LEAF_SIZE;
  const data = new Uint8Array(size * size * 4 * leaves.length);
  const ctx = createScratchCanvas(size);
  leaves.forEach((leaf, i) => {
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(leaf, 0, 0, size, size);
    data.set(bledLeafPixels(ctx.canvas), i * size * size * 4);
  });
  const tex = new THREE.DataArrayTexture(data, size, size, leaves.length);
  finishLeafTexture(tex);
  return tex;
}

/**
 * Pre-blurred leaves for the canopy: one texture layer per blur radius and leaf, ordered
 * `radius index × leaf count + leaf index`, so all canopy leaves share a single draw call and
 * each pixel costs two fetches (the nearest two blurs) however strong its blur is. `leafShare`: how
 * much of a layer's side the painting takes; the rest is room for its widest blur.
 */
export function createBokehLeafTexture(
  leaves: readonly HTMLCanvasElement[],
  blurRadiiPx: readonly number[],
  leafShare: number,
): THREE.DataArrayTexture {
  const layerBytes = BOKEH_SIZE * BOKEH_SIZE * 4;
  const data = new Uint8Array(layerBytes * leaves.length * blurRadiiPx.length);
  const ctx = createScratchCanvas(BOKEH_SIZE);
  const side = BOKEH_SIZE * leafShare;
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
  finishLeafTexture(tex);
  return tex;
}

/**
 * Shade of one bare twig on the pond floor: a lace of forking lines, thinner with every fork, instead
 * of a cluster of leaves. Laid out like `createCanopyShadowClusterTexture()`: foot below, tip above.
 */
export function createBareTwigShadowTexture(blurRadiusPx: number): THREE.DataTexture {
  const S = CLUSTER_SIZE;
  const ctx = createScratchCanvas(S);
  ctx.strokeStyle = '#000';
  ctx.lineCap = 'round';
  const shoot = (x: number, y: number, heading: number, length: number, width: number, bend: number, forks: number): void => {
    const steps = 9;
    const first = bend > 0 ? 1 : -1;
    for (let i = 0; i < steps; i++) {
      const angle = heading + bend * Math.sin((i / steps) * 4.4);
      const nx = x + (Math.sin(angle) * length) / steps;
      const ny = y - (Math.cos(angle) * length) / steps;
      ctx.lineWidth = width * (1 - (0.62 * i) / steps);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      x = nx;
      y = ny;
      if (forks > 0 && i > 0 && i % 2 === 1) {
        const side = first * (i % 4 === 1 ? 1 : -1);
        const share = 1 - i / (steps + 3);
        shoot(x, y, angle + side * (0.62 + 0.1 * (i % 3)), length * 0.46 * share, width * 0.6, -0.24 * side, forks - 1);
      }
    }
  };
  shoot(S * 0.47, S * 0.95, 0.05, S * 0.84, 3.4, 0.16, 2);
  shoot(S * 0.5, S * 0.74, -0.72, S * 0.4, 2.2, 0.2, 1);
  const data = discBlur(ctx.canvas, blurRadiusPx);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 3;
    data[i + 1] = 6;
    data[i + 2] = 7;
  }
  const tex = new THREE.DataTexture(data, S, S);
  finishLeafTexture(tex);
  return tex;
}

/** Soft sun shadow of a twig with a handful of leaves (twig along the texture's vertical). */
export function createCanopyShadowClusterTexture(
  leaves: readonly HTMLCanvasElement[],
  blurRadiusPx: number,
): THREE.DataTexture {
  const ctx = createScratchCanvas(CLUSTER_SIZE);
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
  finishLeafTexture(tex);
  return tex;
}
