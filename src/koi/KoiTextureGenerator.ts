import * as THREE from 'three';
import type { KoiVariety } from '../types/pond';
import { createPaintedTexture } from '../utils/paintedTexture';
import { KOI_DETAIL_UV } from './KoiGeometry';

const TEX_SIZE = 1024;
const BODY_END_V = 0.745;
const SCALE_START_V = 0.19;
/**
 * Scale lattice in texture pixels. Texture u wraps the body circumference (~0.83 world units) while v
 * runs the body length (~1.78 world units per v), so a 30 x 17 px cell is a roughly round ~0.026-unit
 * scale in world space, giving ~33 rows nose-to-peduncle, like a real koi.
 */
const SCALE_STEP_X = 30;
const SCALE_STEP_Y = 17;

/** Deterministic per-scale jitter shared by the color texture and the normal map so they stay aligned. */
function scaleCell(row: number, col: number): { cx: number; cy: number; vary: number } {
  const h = (n: number) => {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const seed = row * 197 + col * 61;
  return {
    cx: col * SCALE_STEP_X + (row % 2) * SCALE_STEP_X * 0.5 + (h(seed) - 0.5) * SCALE_STEP_X * 0.1,
    cy: Math.floor(TEX_SIZE * SCALE_START_V) + row * SCALE_STEP_Y + (h(seed + 7) - 0.5) * SCALE_STEP_Y * 0.1,
    vary: h(seed + 13),
  };
}

/** Rows fade in just behind the gill plate so scales never start at a hard line. */
function scaleRowFade(row: number): number {
  return Math.min(1, (row + 1) / 4);
}

/** Fin band sub-regions matching `KoiGeometry.ts` (geometry spans v in [0.768, 0.982]). */
/** Detail patch strip (eye, mouth interior, barbels) between body and fin bands. */
const DETAIL_STRIP = { y0: 739, y1: 777 } as const;

const FIN_BAND = {
  vStart: 0.76,
  vEnd: 1.0,
  pectoral: { u0: 0.012, u1: 0.332 },
  caudal: { u0: 0.352, u1: 0.648 },
  pelvic: { u0: 0.672, u1: 0.838 },
  dorsal: { u0: 0.855, u1: 0.988 },
} as const;

/**
 * Generates a shared 1024x1024 micro-scale & fin-ray tangent-space normal map
 * aligned pixel-for-pixel with the painted scales and dedicated fin UV sub-regions.
 */
export function createKoiScaleNormalMap(): THREE.Texture {
  const size = TEX_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Neutral tangent-space normal (128, 128, 255).
  ctx.fillStyle = 'rgb(128, 128, 255)';
  ctx.fillRect(0, 0, size, size);

  const bodyEndY = Math.floor(size * BODY_END_V);
  const scaleStartY = Math.floor(size * SCALE_START_V);

  // Very gentle overlapping scale relief: each scale rises softly toward its free rear edge,
  // then drops in a faint step onto the next scale. Kept subtle so the koi reads as smooth & glossy.
  for (let row = 0; scaleStartY + row * SCALE_STEP_Y < bodyEndY + SCALE_STEP_Y; row++) {
    const fade = scaleRowFade(row);
    for (let col = -1; col * SCALE_STEP_X < size + SCALE_STEP_X; col++) {
      const { cx, cy } = scaleCell(row, col);
      if (cy > bodyEndY + 4) continue;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1.0, (SCALE_STEP_Y * 0.62) / (SCALE_STEP_X * 0.6));
      const r = SCALE_STEP_X * 0.6;
      const grad = ctx.createRadialGradient(0, -r * 0.35, 1, 0, 0, r);
      grad.addColorStop(0.0, `rgba(128, 128, 255, 0)`);
      grad.addColorStop(0.7, `rgba(128, 144, 252, ${(0.22 * fade).toFixed(3)})`);
      grad.addColorStop(0.92, `rgba(128, 112, 250, ${(0.2 * fade).toFixed(3)})`);
      grad.addColorStop(1.0, 'rgba(128, 128, 255, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0.05 * Math.PI, 0.95 * Math.PI);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  // Neutral normals for the eye / mouth / barbel detail patches.
  ctx.fillStyle = 'rgb(128, 128, 255)';
  ctx.fillRect(0, DETAIL_STRIP.y0, size * 0.25, DETAIL_STRIP.y1 - DETAIL_STRIP.y0);

  // Crisp longitudinal fin-ray normal ridges inside each dedicated fin UV band.
  const finStartY = Math.floor(size * FIN_BAND.vStart);
  const drawRayNormals = (u0: number, u1: number, rayCount: number) => {
    const x0 = u0 * size;
    const w = (u1 - u0) * size;
    for (let i = 0; i <= rayCount; i++) {
      const rx = x0 + (i / rayCount) * w;
      ctx.strokeStyle = 'rgba(168, 132, 245, 0.52)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(rx, finStartY);
      ctx.lineTo(rx, size);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(88, 124, 245, 0.52)';
      ctx.beginPath();
      ctx.moveTo(rx + 2.2, finStartY);
      ctx.lineTo(rx + 2.2, size);
      ctx.stroke();
    }
  };

  drawRayNormals(FIN_BAND.pectoral.u0, FIN_BAND.pectoral.u1, 16);
  drawRayNormals(FIN_BAND.caudal.u0, FIN_BAND.caudal.u1, 26);
  drawRayNormals(FIN_BAND.pelvic.u0, FIN_BAND.pelvic.u1, 10);
  drawRayNormals(FIN_BAND.dorsal.u0, FIN_BAND.dorsal.u1, 12);

  const tex = createPaintedTexture(canvas);
  tex.flipY = false;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

interface FinStyle {
  rootColor: string;
  midColor: string;
  tipColor: string;
  rayColor: string;
  rimColor: string;
  motoguro?: boolean;
  tejima?: boolean;
  asagiRedBase?: boolean;
  blushBase?: string;
}

/**
 * Procedurally paints crisp, high-resolution (1024x1024) Japanese Nishikigoi textures
 * faithful to all 10 classic varieties in the reference collection:
 * Kohaku, Showa, Sanke, Tancho, Shiro Utsuri, Shiro Bekko, Yamabuki Ogon,
 * Platinum Ogon, Asagi, and Kuro Goshiki (plus Ki Utsuri).
 */
export function generateKoiTexture(variety: KoiVariety, seed: number): THREE.Texture {
  const size = TEX_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for koi texture generation.');
  }

  let state = Math.max(1, Math.floor(seed * 99991) % 2147483647);
  const rand = (): number => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
  const jitter = (amt: number): number => (rand() - 0.5) * 2 * amt;

  const bodyEndY = Math.floor(size * BODY_END_V);
  const scaleStartY = Math.floor(size * SCALE_START_V);

  const baseColors: Record<KoiVariety, { center: string; flank: string; belly: string }> = {
    kohaku: { center: '#f7f5ef', flank: '#e2e4e6', belly: '#c2c7cc' },
    showa: { center: '#191c22', flank: '#22262e', belly: '#31363f' },
    sanke: { center: '#f7f5ef', flank: '#e2e4e6', belly: '#c2c7cc' },
    tancho: { center: '#faf9f5', flank: '#e4e8ec', belly: '#c4cbd1' },
    shiroUtsuri: { center: '#181b20', flank: '#21252d', belly: '#2f343d' },
    shiroBekko: { center: '#f8f7f2', flank: '#e3e7ea', belly: '#c2c9cf' },
    yamabuki: { center: '#f8cf40', flank: '#e2a31c', belly: '#b97b0c' },
    platinum: { center: '#f8fafc', flank: '#dce4ea', belly: '#b4c0ca' },
    asagi: { center: '#e5ecef', flank: '#c9d4dc', belly: '#b2bec7' },
    goshiki: { center: '#2a3542', flank: '#212a34', belly: '#1b222a' },
    kiUtsuri: { center: '#181b20', flank: '#23272e', belly: '#30343c' },
  };

  const base = baseColors[variety];

  // =========================================================================
  // 1. Base Coat with Soft Cylindrical Flank Shading
  // =========================================================================
  const baseGrad = ctx.createLinearGradient(0, 0, size, 0);
  baseGrad.addColorStop(0.0, base.belly);
  baseGrad.addColorStop(0.20, base.flank);
  baseGrad.addColorStop(0.36, base.center);
  baseGrad.addColorStop(0.50, base.center);
  baseGrad.addColorStop(0.64, base.center);
  baseGrad.addColorStop(0.80, base.flank);
  baseGrad.addColorStop(1.0, base.belly);
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, size, bodyEndY);

  /**
   * Paints a crisp, authentic Nishikigoi pigment patch ("kiwa" sharp organic edge)
   * with slight natural scale-contour scalloping and rich internal pigment depth.
   */
  const paintCrispPatch = (
    uCenter: number,
    vCenter: number,
    uRadius: number,
    vRadius: number,
    innerColor: string,
    edgeColor: string,
    lobes = 5,
    irregularity = 0.14,
  ) => {
    const cx = uCenter * size;
    const cy = vCenter * size;
    const rx = uRadius * size;
    const ry = vRadius * size;
    const phases = Array.from({ length: lobes }, () => rand() * Math.PI * 2);

    const trace = (scaleR: number) => {
      ctx.beginPath();
      const steps = 48;
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        let mod = 1.0;
        for (let l = 0; l < lobes; l++) {
          mod += Math.sin(a * (l + 2) + phases[l]) * (irregularity / (l + 1));
        }
        mod += Math.cos(a * 9 + phases[0]) * (irregularity * 0.18);
        const px = cx + Math.cos(a) * rx * scaleR * mod;
        const py = cy + Math.sin(a) * ry * scaleR * mod;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    // Very subtle tight sashi edge (clean crisp kiwa, never muddy).
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = edgeColor;
    trace(1.028);
    ctx.fill();
    ctx.restore();

    ctx.save();
    const grad = ctx.createRadialGradient(
      cx,
      cy - ry * 0.18,
      Math.min(rx, ry) * 0.1,
      cx,
      cy,
      Math.max(rx, ry) * 1.15,
    );
    grad.addColorStop(0.0, innerColor);
    grad.addColorStop(0.82, innerColor);
    grad.addColorStop(1.0, edgeColor);
    ctx.fillStyle = grad;
    trace(1.0);
    ctx.fill();
    ctx.restore();
  };

  /**
   * Paints a clean netted diamond scale blanket (used on Asagi & Goshiki backs).
   */
  const paintNettedScaleBlanket = (
    uMin: number,
    uMax: number,
    vMin: number,
    vMax: number,
    centerColor: string,
    innerDark: string,
    netLineColor: string,
  ) => {
    const xMin = uMin * size;
    const xMax = uMax * size;
    const yMin = Math.floor(vMin * size);
    const yMax = Math.floor(vMax * size);

    ctx.save();
    // Clip cleanly to the dorsal blanket with gently rounded front & rear tapers.
    ctx.beginPath();
    ctx.moveTo(size * 0.5, yMin - 10);
    ctx.bezierCurveTo(xMax + 18, yMin + 12, xMax + 10, yMax - 30, size * 0.5 + 34, yMax + 6);
    ctx.lineTo(size * 0.5 - 34, yMax + 6);
    ctx.bezierCurveTo(xMin - 10, yMax - 30, xMin - 18, yMin + 12, size * 0.5, yMin - 10);
    ctx.closePath();
    ctx.clip();

    // Base fill inside netted blanket.
    ctx.fillStyle = centerColor;
    ctx.fillRect(xMin - 24, yMin - 12, xMax - xMin + 48, yMax - yMin + 24);

    // Individual diamond-rounded netted carp scales.
    for (let row = -1; scaleStartY + row * SCALE_STEP_Y < yMax + SCALE_STEP_Y; row++) {
      const cy = scaleStartY + row * SCALE_STEP_Y;
      if (cy < yMin - SCALE_STEP_Y) continue;
      const offsetX = (row % 2) * (SCALE_STEP_X * 0.5);
      for (let x = xMin - SCALE_STEP_X; x <= xMax + SCALE_STEP_X; x += SCALE_STEP_X) {
        const cx = x + offsetX;
        const rx = SCALE_STEP_X * 0.51;
        const ry = SCALE_STEP_Y * 0.62;

        // Scale body gradient (darker pocket toward center/front, crisp bright rim).
        const sg = ctx.createRadialGradient(cx, cy - ry * 0.15, 2, cx, cy, rx * 1.05);
        sg.addColorStop(0.0, innerDark);
        sg.addColorStop(0.72, centerColor);
        sg.addColorStop(1.0, netLineColor);
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();

        // Fine pale reticulated net border along rear crescent of each scale.
        ctx.strokeStyle = netLineColor;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx * 0.96, ry * 0.96, 0, 0.08 * Math.PI, 0.92 * Math.PI);
        ctx.stroke();
      }
    }
    ctx.restore();
  };

  // =========================================================================
  // 2. Authentic Nishikigoi Markings for All 10 Reference Varieties
  // =========================================================================
  const beniBright = '#eb3f1e';
  const beniDeep = '#c82a10';
  const sumiInk = '#16191e';
  const sumiEdge = '#262b33';
  const shiroBright = '#f8f7f2';
  const shiroEdge = '#e0e3e6';
  const goldBright = '#f4c534';
  const goldDeep = '#cf8f14';

  if (variety === 'kohaku') {
    // Row 1 Left: Bold, crisp vermilion-red head cap + shoulder & rear saddles on porcelain white.
    paintCrispPatch(0.50 + jitter(0.012), 0.175, 0.135, 0.095, beniBright, beniDeep, 5, 0.13);
    // Broad organic mid-torso saddle (classic twin-lobe / stepping-stone waist)
    paintCrispPatch(0.415 + jitter(0.015), 0.365, 0.115, 0.072, beniBright, beniDeep, 5, 0.15);
    paintCrispPatch(0.585 + jitter(0.015), 0.385, 0.115, 0.076, beniBright, beniDeep, 5, 0.15);
    // Mid-bridge connecting slightly across spine
    paintCrispPatch(0.48 + jitter(0.02), 0.315, 0.105, 0.055, beniBright, beniDeep, 4, 0.12);
    // Rear torso red saddle + tail peduncle red accent
    paintCrispPatch(0.51 + jitter(0.02), 0.545, 0.125, 0.068, beniBright, beniDeep, 5, 0.15);
    paintCrispPatch(0.47 + jitter(0.02), 0.665, 0.088, 0.042, beniBright, beniDeep, 4, 0.13);
  } else if (variety === 'showa') {
    // Row 1 Right: Deep sumi black base with bold vermilion-red patches & crisp porcelain-white windows.
    // White shoulder & flank windows first so red & sumi interlock cleanly.
    paintCrispPatch(0.32, 0.25, 0.095, 0.060, shiroBright, shiroEdge, 4, 0.14);
    paintCrispPatch(0.68, 0.28, 0.095, 0.064, shiroBright, shiroEdge, 4, 0.14);
    paintCrispPatch(0.42, 0.36, 0.125, 0.065, shiroBright, shiroEdge, 5, 0.14);
    paintCrispPatch(0.61, 0.49, 0.115, 0.065, shiroBright, shiroEdge, 5, 0.14);
    paintCrispPatch(0.40, 0.60, 0.095, 0.048, shiroBright, shiroEdge, 4, 0.14);

    // Bold vermilion-red Showa patches (forehead, mid-body, rear).
    paintCrispPatch(0.51 + jitter(0.012), 0.165, 0.135, 0.078, beniBright, beniDeep, 5, 0.14);
    paintCrispPatch(0.55 + jitter(0.015), 0.285, 0.115, 0.064, beniBright, beniDeep, 5, 0.14);
    paintCrispPatch(0.45 + jitter(0.015), 0.455, 0.125, 0.070, beniBright, beniDeep, 5, 0.15);
    paintCrispPatch(0.56 + jitter(0.015), 0.605, 0.105, 0.058, beniBright, beniDeep, 4, 0.14);

    // Signature wrap-around jet-black sumi bands cutting across crown, shoulder & waist.
    paintCrispPatch(0.47, 0.195, 0.072, 0.036, sumiInk, sumiEdge, 4, 0.16);
    paintCrispPatch(0.52, 0.375, 0.145, 0.048, sumiInk, sumiEdge, 5, 0.16);
    paintCrispPatch(0.46, 0.545, 0.115, 0.046, sumiInk, sumiEdge, 4, 0.15);
    // Crisp thin white lip trim on the black snout.
    paintCrispPatch(0.50, 0.042, 0.085, 0.014, shiroBright, shiroEdge, 3, 0.06);
  } else if (variety === 'sanke') {
    // Row 2 Left: Porcelain-white base with bold red patches + crisp scattered jet-black sumi stepping stones.
    paintCrispPatch(0.50 + jitter(0.01), 0.165, 0.135, 0.082, beniBright, beniDeep, 5, 0.13);
    paintCrispPatch(0.49 + jitter(0.015), 0.305, 0.145, 0.068, beniBright, beniDeep, 5, 0.14);
    paintCrispPatch(0.43 + jitter(0.015), 0.435, 0.110, 0.065, beniBright, beniDeep, 5, 0.14);
    paintCrispPatch(0.56 + jitter(0.015), 0.495, 0.115, 0.068, beniBright, beniDeep, 5, 0.14);
    paintCrispPatch(0.49 + jitter(0.015), 0.635, 0.110, 0.056, beniBright, beniDeep, 4, 0.14);

    // Compact, high-contrast black sumi spots along shoulders and back (leaving snout clean).
    const sankeSpots: readonly [number, number, number, number][] = [
      [0.50, 0.195, 0.036, 0.018],
      [0.37, 0.285, 0.045, 0.026],
      [0.60, 0.320, 0.052, 0.028],
      [0.55, 0.415, 0.042, 0.024],
      [0.38, 0.465, 0.046, 0.028],
      [0.61, 0.545, 0.038, 0.022],
      [0.44, 0.595, 0.035, 0.020],
      [0.54, 0.675, 0.032, 0.018],
    ];
    for (const [su, sv, rx, ry] of sankeSpots) {
      paintCrispPatch(
        su + jitter(0.015),
        sv + jitter(0.01),
        rx * (0.85 + rand() * 0.3),
        ry * (0.85 + rand() * 0.3),
        sumiInk,
        sumiEdge,
        4,
        0.18,
      );
    }
  } else if (variety === 'tancho') {
    // Row 2 Right: Pure snowy-white body with ONE iconic circular crimson-red sun disc on the head crown.
    // Aspect-compensated (rU ≈ 1.48 * rV) so it projects as a crisp top-down circle!
    const crownV = 0.130;
    const rV = 0.045;
    const rU = rV * 1.48;
    ctx.save();
    const cx = size * 0.5;
    const cy = size * crownV;
    const rx = size * rU;
    const ry = size * rV;

    const grad = ctx.createRadialGradient(cx, cy - ry * 0.15, ry * 0.1, cx, cy, rx);
    grad.addColorStop(0.0, '#f0341c');
    grad.addColorStop(0.84, '#e02914');
    grad.addColorStop(1.0, '#c6200e');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else if (variety === 'shiroUtsuri') {
    // Row 3 Left: Dramatic ink-and-snow black & white interlocking checkerboard!
    // Crisp white patches layered over the jet-black sumi coat.
    paintCrispPatch(0.50, 0.075, 0.095, 0.036, shiroBright, shiroEdge, 4, 0.12);
    paintCrispPatch(0.35, 0.165, 0.078, 0.045, shiroBright, shiroEdge, 4, 0.14);
    paintCrispPatch(0.65, 0.195, 0.078, 0.048, shiroBright, shiroEdge, 4, 0.14);
    paintCrispPatch(0.49 + jitter(0.015), 0.280, 0.145, 0.068, shiroBright, shiroEdge, 5, 0.15);
    paintCrispPatch(0.62 + jitter(0.015), 0.405, 0.125, 0.066, shiroBright, shiroEdge, 5, 0.15);
    paintCrispPatch(0.38 + jitter(0.015), 0.480, 0.125, 0.064, shiroBright, shiroEdge, 5, 0.15);
    paintCrispPatch(0.57 + jitter(0.015), 0.585, 0.110, 0.056, shiroBright, shiroEdge, 4, 0.15);
    paintCrispPatch(0.41 + jitter(0.015), 0.655, 0.088, 0.042, shiroBright, shiroEdge, 4, 0.14);

    // Bold diagonal black sumi ink bridges preserving high-contrast checkerboard rhythm.
    paintCrispPatch(0.51, 0.175, 0.105, 0.052, sumiInk, sumiEdge, 5, 0.16);
    paintCrispPatch(0.40, 0.365, 0.120, 0.052, sumiInk, sumiEdge, 5, 0.16);
    paintCrispPatch(0.59, 0.495, 0.115, 0.048, sumiInk, sumiEdge, 4, 0.16);
  } else if (variety === 'shiroBekko') {
    // Row 3 Right: Pure porcelain-white body (spotless white head!) with crisp small black ink flecks.
    const bekkoSpots: readonly [number, number, number, number][] = [
      [0.37, 0.255, 0.046, 0.025],
      [0.62, 0.285, 0.048, 0.026],
      [0.44, 0.365, 0.040, 0.022],
      [0.57, 0.390, 0.036, 0.020],
      [0.36, 0.470, 0.048, 0.026],
      [0.61, 0.490, 0.050, 0.028],
      [0.47, 0.585, 0.038, 0.022],
      [0.59, 0.620, 0.032, 0.018],
      [0.41, 0.675, 0.034, 0.018],
    ];
    for (const [su, sv, rx, ry] of bekkoSpots) {
      paintCrispPatch(
        su + jitter(0.016),
        sv + jitter(0.012),
        rx * (0.82 + rand() * 0.36),
        ry * (0.82 + rand() * 0.36),
        sumiInk,
        sumiEdge,
        4,
        0.20,
      );
    }
  } else if (variety === 'yamabuki') {
    // Row 4 Left: Radiant metallic golden-yellow Ogon with bright sunlit crown & spine sheen.
    const crownGlow = ctx.createRadialGradient(
      size * 0.5,
      size * 0.20,
      16,
      size * 0.5,
      size * 0.30,
      size * 0.34,
    );
    crownGlow.addColorStop(0.0, 'rgba(255, 245, 168, 0.72)');
    crownGlow.addColorStop(0.55, 'rgba(250, 212, 76, 0.32)');
    crownGlow.addColorStop(1.0, 'rgba(240, 185, 36, 0.0)');
    ctx.fillStyle = crownGlow;
    ctx.fillRect(0, 0, size, bodyEndY);
  } else if (variety === 'platinum') {
    // Row 4 Right: Gleaming pearlescent silvery-white Ogon.
    const pearlGlow = ctx.createRadialGradient(
      size * 0.5,
      size * 0.22,
      18,
      size * 0.5,
      size * 0.32,
      size * 0.36,
    );
    pearlGlow.addColorStop(0.0, 'rgba(255, 255, 255, 0.85)');
    pearlGlow.addColorStop(0.6, 'rgba(235, 242, 248, 0.32)');
    pearlGlow.addColorStop(1.0, 'rgba(210, 222, 232, 0.0)');
    ctx.fillStyle = pearlGlow;
    ctx.fillRect(0, 0, size, bodyEndY);
  } else if (variety === 'asagi') {
    // Row 5 Left: Iconic Asagi — pale silver-ivory head with vermilion snout lip & cheek blush,
    // steel-indigo netted dorsal scale blanket, and vivid vermilion-red lateral stripes!

    // 1) Vivid vermilion-red lateral flank bands running cleanly along both sides (visible from top-down!).
    const flankL = ctx.createLinearGradient(size * 0.16, 0, size * 0.385, 0);
    flankL.addColorStop(0.0, '#c73419');
    flankL.addColorStop(0.55, '#e44222');
    flankL.addColorStop(0.84, '#e44222');
    flankL.addColorStop(1.0, 'rgba(228, 66, 34, 0)');
    ctx.fillStyle = flankL;
    ctx.fillRect(0, size * 0.16, size * 0.39, bodyEndY - size * 0.16);

    const flankR = ctx.createLinearGradient(size * 0.84, 0, size * 0.615, 0);
    flankR.addColorStop(0.0, '#c73419');
    flankR.addColorStop(0.55, '#e44222');
    flankR.addColorStop(0.84, '#e44222');
    flankR.addColorStop(1.0, 'rgba(228, 66, 34, 0)');
    ctx.fillStyle = flankR;
    ctx.fillRect(size * 0.61, size * 0.16, size * 0.39, bodyEndY - size * 0.16);

    // 2) Signature vermilion-red snout tip lip & cheek accents.
    paintCrispPatch(0.50, 0.042, 0.165, 0.017, '#e64224', '#c93016', 3, 0.04);
    paintCrispPatch(0.32, 0.165, 0.062, 0.045, '#e44324', '#c93016', 3, 0.08);
    paintCrispPatch(0.68, 0.165, 0.062, 0.045, '#e44324', '#c93016', 3, 0.08);

    // Soft silver-blue crown tint on the smooth head between the eyes.
    const headTint = ctx.createRadialGradient(
      size * 0.5,
      size * 0.145,
      12,
      size * 0.5,
      size * 0.145,
      size * 0.14,
    );
    headTint.addColorStop(0.0, 'rgba(138, 168, 192, 0.52)');
    headTint.addColorStop(1.0, 'rgba(138, 168, 192, 0.0)');
    ctx.fillStyle = headTint;
    ctx.fillRect(size * 0.25, size * 0.05, size * 0.5, size * 0.18);

    // 3) Signature indigo-steel blue netted diamond dorsal scale blanket!
    paintNettedScaleBlanket(0.355, 0.645, 0.205, 0.735, '#537a9a', '#355674', '#e4eef5');
  } else if (variety === 'goshiki') {
    // Row 5 Right: Kuro Goshiki — slate-indigo netted dorsal scale blanket
    // overlaid with bold fiery vermilion-red Kohaku-style patches!

    // 1) Crisp slate-indigo netted scale blanket across entire torso (luminous pewter net lines for pond readability).
    paintNettedScaleBlanket(0.24, 0.76, 0.205, 0.735, '#46586a', '#2b3846', '#bac9d6');

    // Pale-rimmed dark snout tip just like Row 5 Right.
    paintCrispPatch(0.50, 0.044, 0.145, 0.018, '#d4dce2', '#95a3af', 3, 0.05);

    // 2) Fiery vermilion-red head cap & symmetrical dorsal/flank patches!
    paintCrispPatch(0.50, 0.155, 0.155, 0.084, beniBright, beniDeep, 5, 0.10);
    // Broad shoulder red patches
    paintCrispPatch(0.39, 0.305, 0.105, 0.066, beniBright, beniDeep, 5, 0.13);
    paintCrispPatch(0.61, 0.305, 0.105, 0.066, beniBright, beniDeep, 5, 0.13);
    // Mid-torso symmetrical red patches
    paintCrispPatch(0.39, 0.455, 0.105, 0.064, beniBright, beniDeep, 5, 0.13);
    paintCrispPatch(0.61, 0.465, 0.105, 0.064, beniBright, beniDeep, 5, 0.13);
    // Lower torso red accents
    paintCrispPatch(0.41, 0.605, 0.090, 0.052, beniBright, beniDeep, 4, 0.12);
    paintCrispPatch(0.59, 0.615, 0.090, 0.052, beniBright, beniDeep, 4, 0.12);

    // Netted slate backbone weaving cleanly between the red patches.
    ctx.save();
    ctx.globalAlpha = 0.76;
    paintNettedScaleBlanket(0.452, 0.548, 0.25, 0.70, '#3e4f60', '#25313e', '#b4c4d2');
    ctx.restore();
  } else if (variety === 'kiUtsuri') {
    for (let g = 0; g < 3; g++) {
      const cy = 0.16 + g * 0.21 + jitter(0.02);
      const cx = 0.5 + jitter(0.07);
      paintCrispPatch(cx, cy, 0.17, 0.08, goldBright, goldDeep, 5, 0.15);
    }
  }

  // =========================================================================
  // 3. Fine, Soft Overlapping Carp Scales ("Fukurin") Over the Body (v >= SCALE_START_V)
  //    Real koi scales read as a delicate reticulated sheen, not outlined plates: each scale gets a
  //    faint soft shadow along its free rear edge plus a gentle highlight, with slight per-scale variation.
  // =========================================================================
  const scaleLook = (() => {
    switch (variety) {
      case 'yamabuki':
        return { edge: '150, 92, 10', edgeA: 0.2, sheen: '255, 244, 190', sheenA: 0.2 };
      case 'platinum':
        return { edge: '120, 136, 152', edgeA: 0.16, sheen: '255, 255, 255', sheenA: 0.26 };
      case 'showa':
      case 'shiroUtsuri':
      case 'kiUtsuri':
        return { edge: '0, 0, 0', edgeA: 0.16, sheen: '210, 222, 234', sheenA: 0.07 };
      case 'goshiki':
        return { edge: '14, 18, 26', edgeA: 0.2, sheen: '200, 214, 228', sheenA: 0.08 };
      default:
        return { edge: '96, 72, 66', edgeA: 0.085, sheen: '255, 255, 255', sheenA: 0.09 };
    }
  })();

  ctx.save();
  ctx.lineCap = 'round';
  for (let row = 0; scaleStartY + row * SCALE_STEP_Y < bodyEndY + SCALE_STEP_Y; row++) {
    const fade = scaleRowFade(row);
    for (let col = -1; col * SCALE_STEP_X < size + SCALE_STEP_X; col++) {
      const { cx, cy, vary } = scaleCell(row, col);
      if (cy > bodyEndY + 4) continue;
      if (variety === 'asagi' && cx > size * 0.36 && cx < size * 0.64) continue;

      const k = fade * (0.65 + 0.35 * vary);
      const rx = SCALE_STEP_X * 0.6;
      const ry = SCALE_STEP_Y * 0.62;

      // Soft sheen across the exposed rear half of the scale.
      const sg = ctx.createRadialGradient(cx, cy + ry * 0.35, 0.5, cx, cy + ry * 0.2, rx * 0.95);
      sg.addColorStop(0.0, `rgba(${scaleLook.sheen}, ${(scaleLook.sheenA * k).toFixed(3)})`);
      sg.addColorStop(1.0, `rgba(${scaleLook.sheen}, 0)`);
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0.0, Math.PI);
      ctx.fill();

      // Faint diffuse shadow just behind the free edge (wide & light) + a hairline edge.
      ctx.strokeStyle = `rgba(${scaleLook.edge}, ${(scaleLook.edgeA * 0.45 * k).toFixed(3)})`;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.ellipse(cx, cy + 1.2, rx, ry, 0, 0.16 * Math.PI, 0.84 * Math.PI);
      ctx.stroke();
      ctx.strokeStyle = `rgba(${scaleLook.edge}, ${(scaleLook.edgeA * k).toFixed(3)})`;
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0.2 * Math.PI, 0.8 * Math.PI);
      ctx.stroke();
    }
  }
  ctx.restore();

  // =========================================================================
  // 4. Clean Carp Head Details: Snout Lip, Nostrils, Gill Covers & Side Eyes
  // =========================================================================
  const isDarkHead = variety === 'showa' || variety === 'shiroUtsuri' || variety === 'goshiki' || variety === 'kiUtsuri';

  ctx.save();
  ctx.lineCap = 'round';
  // Soft curved carp gill-cover (operculum) arcs separating the smooth head from the scaled body.
  ctx.strokeStyle = isDarkHead ? 'rgba(220, 228, 236, 0.22)' : 'rgba(55, 62, 70, 0.22)';
  ctx.lineWidth = 3.0;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(size * (0.5 + side * 0.25), size * 0.112);
    ctx.quadraticCurveTo(size * (0.5 + side * 0.215), size * 0.168, size * (0.5 + side * 0.105), size * 0.182);
    ctx.stroke();
  }
  // Gentle gill-plate sheen just ahead of each arc.
  for (const side of [-1, 1]) {
    const gx = size * (0.5 + side * 0.2);
    const gy = size * 0.145;
    const gg = ctx.createRadialGradient(gx, gy, 2, gx, gy, size * 0.06);
    gg.addColorStop(0, isDarkHead ? 'rgba(200, 210, 222, 0.10)' : 'rgba(255, 255, 255, 0.16)');
    gg.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gg;
    ctx.fillRect(gx - size * 0.06, gy - size * 0.06, size * 0.12, size * 0.12);
  }

  // Fleshy lips: slightly translucent rosy tint on the protruding lip cap.
  const lipGrad = ctx.createLinearGradient(0, size * 0.03, 0, size * 0.062);
  lipGrad.addColorStop(0.0, isDarkHead ? 'rgba(150, 140, 136, 0.30)' : 'rgba(236, 176, 160, 0.30)');
  lipGrad.addColorStop(1.0, 'rgba(236, 176, 160, 0)');
  ctx.fillStyle = lipGrad;
  ctx.fillRect(0, size * 0.03, size, size * 0.032);

  // Lip crease where the protruding mouth meets the forehead.
  ctx.strokeStyle = isDarkHead ? 'rgba(235, 240, 246, 0.26)' : 'rgba(80, 60, 56, 0.30)';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(size * 0.2, size * 0.066);
  ctx.quadraticCurveTo(size * 0.5, size * 0.05, size * 0.8, size * 0.066);
  ctx.stroke();

  // Paired carp nostrils (nares) between lips and eyes.
  ctx.fillStyle = isDarkHead ? 'rgba(210, 220, 230, 0.34)' : 'rgba(64, 54, 50, 0.42)';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(size * (0.5 + side * 0.075), size * 0.078, 5.0, 3.2, side * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }
  // Dark eye sockets under the protruding eye beads (u ≈ 0.26 / 0.74 at the head's outline).
  ctx.fillStyle = isDarkHead ? 'rgba(10, 12, 14, 0.35)' : 'rgba(70, 70, 72, 0.30)';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(size * (0.5 + side * 0.235), size * 0.098, 16, 12, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // =========================================================================
  // 4b. Detail Patches: Eye Bead, Mouth Interior & Barbel Flesh
  // =========================================================================
  ctx.clearRect(0, DETAIL_STRIP.y0, size * 0.25, DETAIL_STRIP.y1 - DETAIL_STRIP.y0);
  {
    const ex = KOI_DETAIL_UV.eye.u * size;
    const ey = KOI_DETAIL_UV.eye.v * size;
    const er = KOI_DETAIL_UV.eye.r * size;
    // Back of the eyeball / socket rim.
    ctx.fillStyle = '#16181a';
    ctx.fillRect(ex - er - 4, ey - er - 4, er * 2 + 8, er * 2 + 8);
    // Metallic iris ring (gold for warm varieties, silver-blue otherwise).
    const warmIris = variety === 'yamabuki' || variety === 'kiUtsuri' || variety === 'kohaku' || variety === 'sanke';
    const iris = ctx.createRadialGradient(ex, ey, er * 0.45, ex, ey, er * 0.92);
    iris.addColorStop(0.0, warmIris ? '#e8c27a' : '#d4dee6');
    iris.addColorStop(0.6, warmIris ? '#d9b062' : '#b9c6d0');
    iris.addColorStop(0.88, warmIris ? '#8a6630' : '#6d7a85');
    iris.addColorStop(1.0, '#202225');
    ctx.fillStyle = iris;
    ctx.beginPath();
    ctx.arc(ex, ey, er * 0.92, 0, Math.PI * 2);
    ctx.fill();
    // Large glossy black pupil.
    ctx.fillStyle = '#040506';
    ctx.beginPath();
    ctx.arc(ex, ey, er * 0.46, 0, Math.PI * 2);
    ctx.fill();
    // Painted catchlight.
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.beginPath();
    ctx.arc(ex - er * 0.2, ey - er * 0.22, er * 0.14, 0, Math.PI * 2);
    ctx.fill();

    // Mouth interior: dark throat ringed by fleshy lips.
    const mx = KOI_DETAIL_UV.mouth.u * size;
    const my = KOI_DETAIL_UV.mouth.v * size;
    const mr = KOI_DETAIL_UV.mouth.r * size;
    const lipColor = isDarkHead ? '#b9b2ae' : variety === 'yamabuki' ? '#f2c45a' : '#efc3b4';
    ctx.fillStyle = lipColor;
    ctx.fillRect(mx - mr - 4, my - mr - 4, mr * 2 + 8, mr * 2 + 8);
    const throat = ctx.createRadialGradient(mx, my, 1, mx, my, mr);
    throat.addColorStop(0.0, '#0b0405');
    throat.addColorStop(0.5, '#2a0f0e');
    throat.addColorStop(0.72, '#6e3a34');
    throat.addColorStop(0.86, lipColor);
    throat.addColorStop(1.0, lipColor);
    ctx.fillStyle = throat;
    ctx.beginPath();
    ctx.arc(mx, my, mr, 0, Math.PI * 2);
    ctx.fill();

    // Barbel flesh.
    ctx.fillStyle = isDarkHead ? '#8d9298' : variety === 'yamabuki' ? '#f0cf78' : '#eadfd6';
    ctx.fillRect(KOI_DETAIL_UV.barbel.u * size - 12, my - 14, 24, 28);
  }

  // =========================================================================
  // 5. Dedicated Variety-Accurate Fins (Pectoral, Caudal, Pelvic, Dorsal)
  // =========================================================================
  const finStartY = Math.floor(size * FIN_BAND.vStart);
  const finHeight = size - finStartY;
  ctx.clearRect(0, finStartY, size, finHeight);

  const finStyles: Record<
    KoiVariety,
    { pectoral: FinStyle; caudal: FinStyle; pelvic: FinStyle; dorsal: FinStyle }
  > = {
    kohaku: {
      pectoral: {
        rootColor: 'rgba(250, 248, 243, 0.98)',
        midColor: 'rgba(249, 247, 242, 0.94)',
        tipColor: 'rgba(248, 247, 244, 0.84)',
        rayColor: 'rgba(165, 168, 172, 0.42)',
        rimColor: 'rgba(176, 180, 184, 0.44)',
      },
      caudal: {
        rootColor: 'rgba(242, 168, 148, 0.98)',
        midColor: 'rgba(249, 238, 232, 0.94)',
        tipColor: 'rgba(250, 248, 246, 0.84)',
        rayColor: 'rgba(182, 145, 136, 0.40)',
        rimColor: 'rgba(180, 164, 160, 0.44)',
      },
      pelvic: {
        rootColor: 'rgba(250, 248, 243, 0.96)',
        midColor: 'rgba(249, 247, 242, 0.92)',
        tipColor: 'rgba(248, 247, 244, 0.82)',
        rayColor: 'rgba(165, 168, 172, 0.38)',
        rimColor: 'rgba(176, 180, 184, 0.42)',
      },
      dorsal: {
        rootColor: 'rgba(248, 245, 240, 0.92)',
        midColor: 'rgba(250, 248, 245, 0.82)',
        tipColor: 'rgba(252, 250, 248, 0.66)',
        rayColor: 'rgba(170, 166, 164, 0.36)',
        rimColor: 'rgba(180, 184, 188, 0.36)',
      },
    },
    showa: {
      pectoral: {
        rootColor: 'rgba(22, 25, 31, 0.98)',
        midColor: 'rgba(232, 236, 240, 0.95)',
        tipColor: 'rgba(246, 248, 250, 0.86)',
        rayColor: 'rgba(26, 30, 38, 0.70)',
        rimColor: 'rgba(54, 60, 68, 0.56)',
        motoguro: true,
      },
      caudal: {
        rootColor: 'rgba(22, 25, 31, 0.98)',
        midColor: 'rgba(46, 52, 60, 0.95)',
        tipColor: 'rgba(202, 208, 216, 0.84)',
        rayColor: 'rgba(18, 20, 24, 0.72)',
        rimColor: 'rgba(48, 54, 62, 0.58)',
      },
      pelvic: {
        rootColor: 'rgba(24, 28, 34, 0.96)',
        midColor: 'rgba(226, 230, 236, 0.92)',
        tipColor: 'rgba(246, 248, 250, 0.82)',
        rayColor: 'rgba(32, 36, 44, 0.60)',
        rimColor: 'rgba(54, 60, 68, 0.52)',
        motoguro: true,
      },
      dorsal: {
        rootColor: 'rgba(38, 42, 50, 0.92)',
        midColor: 'rgba(196, 202, 210, 0.80)',
        tipColor: 'rgba(234, 238, 242, 0.66)',
        rayColor: 'rgba(28, 32, 38, 0.52)',
        rimColor: 'rgba(64, 70, 78, 0.45)',
      },
    },
    sanke: {
      pectoral: {
        rootColor: 'rgba(248, 244, 239, 0.98)',
        midColor: 'rgba(249, 246, 242, 0.94)',
        tipColor: 'rgba(250, 248, 245, 0.84)',
        rayColor: 'rgba(142, 138, 136, 0.44)',
        rimColor: 'rgba(162, 160, 160, 0.44)',
        tejima: true,
      },
      caudal: {
        rootColor: 'rgba(240, 146, 120, 0.98)',
        midColor: 'rgba(248, 224, 216, 0.94)',
        tipColor: 'rgba(250, 242, 238, 0.84)',
        rayColor: 'rgba(176, 124, 114, 0.42)',
        rimColor: 'rgba(178, 148, 144, 0.44)',
      },
      pelvic: {
        rootColor: 'rgba(249, 246, 242, 0.96)',
        midColor: 'rgba(249, 247, 243, 0.92)',
        tipColor: 'rgba(250, 248, 245, 0.82)',
        rayColor: 'rgba(155, 158, 162, 0.38)',
        rimColor: 'rgba(168, 172, 176, 0.42)',
      },
      dorsal: {
        rootColor: 'rgba(246, 243, 238, 0.90)',
        midColor: 'rgba(250, 248, 244, 0.80)',
        tipColor: 'rgba(252, 250, 248, 0.64)',
        rayColor: 'rgba(160, 156, 154, 0.36)',
        rimColor: 'rgba(174, 174, 178, 0.36)',
      },
    },
    tancho: {
      pectoral: {
        rootColor: 'rgba(252, 251, 248, 0.98)',
        midColor: 'rgba(251, 251, 249, 0.94)',
        tipColor: 'rgba(250, 251, 252, 0.84)',
        rayColor: 'rgba(168, 175, 182, 0.40)',
        rimColor: 'rgba(182, 190, 198, 0.42)',
      },
      caudal: {
        rootColor: 'rgba(252, 251, 248, 0.98)',
        midColor: 'rgba(251, 251, 249, 0.94)',
        tipColor: 'rgba(250, 251, 252, 0.84)',
        rayColor: 'rgba(168, 175, 182, 0.40)',
        rimColor: 'rgba(182, 190, 198, 0.42)',
      },
      pelvic: {
        rootColor: 'rgba(252, 251, 248, 0.96)',
        midColor: 'rgba(251, 251, 249, 0.92)',
        tipColor: 'rgba(250, 251, 252, 0.82)',
        rayColor: 'rgba(168, 175, 182, 0.38)',
        rimColor: 'rgba(182, 190, 198, 0.40)',
      },
      dorsal: {
        rootColor: 'rgba(252, 251, 248, 0.92)',
        midColor: 'rgba(250, 251, 252, 0.82)',
        tipColor: 'rgba(250, 252, 254, 0.66)',
        rayColor: 'rgba(174, 182, 190, 0.34)',
        rimColor: 'rgba(188, 196, 204, 0.34)',
      },
    },
    shiroUtsuri: {
      pectoral: {
        rootColor: 'rgba(22, 25, 31, 0.98)',
        midColor: 'rgba(234, 238, 242, 0.95)',
        tipColor: 'rgba(248, 250, 252, 0.86)',
        rayColor: 'rgba(26, 30, 38, 0.72)',
        rimColor: 'rgba(54, 60, 68, 0.56)',
        motoguro: true,
      },
      caudal: {
        rootColor: 'rgba(22, 25, 31, 0.98)',
        midColor: 'rgba(46, 52, 60, 0.95)',
        tipColor: 'rgba(214, 220, 226, 0.84)',
        rayColor: 'rgba(18, 20, 26, 0.72)',
        rimColor: 'rgba(50, 56, 64, 0.56)',
      },
      pelvic: {
        rootColor: 'rgba(24, 28, 34, 0.96)',
        midColor: 'rgba(232, 236, 240, 0.92)',
        tipColor: 'rgba(248, 250, 252, 0.82)',
        rayColor: 'rgba(34, 38, 46, 0.60)',
        rimColor: 'rgba(56, 62, 70, 0.52)',
        motoguro: true,
      },
      dorsal: {
        rootColor: 'rgba(36, 40, 48, 0.92)',
        midColor: 'rgba(206, 212, 218, 0.82)',
        tipColor: 'rgba(240, 244, 248, 0.68)',
        rayColor: 'rgba(28, 32, 38, 0.52)',
        rimColor: 'rgba(60, 66, 74, 0.45)',
      },
    },
    shiroBekko: {
      pectoral: {
        rootColor: 'rgba(251, 250, 246, 0.98)',
        midColor: 'rgba(250, 250, 248, 0.94)',
        tipColor: 'rgba(249, 250, 252, 0.84)',
        rayColor: 'rgba(164, 170, 178, 0.40)',
        rimColor: 'rgba(178, 184, 192, 0.42)',
      },
      caudal: {
        rootColor: 'rgba(251, 250, 246, 0.98)',
        midColor: 'rgba(250, 250, 248, 0.94)',
        tipColor: 'rgba(249, 250, 252, 0.84)',
        rayColor: 'rgba(164, 170, 178, 0.40)',
        rimColor: 'rgba(178, 184, 192, 0.42)',
      },
      pelvic: {
        rootColor: 'rgba(251, 250, 246, 0.96)',
        midColor: 'rgba(250, 250, 248, 0.92)',
        tipColor: 'rgba(249, 250, 252, 0.82)',
        rayColor: 'rgba(164, 170, 178, 0.38)',
        rimColor: 'rgba(178, 184, 192, 0.40)',
      },
      dorsal: {
        rootColor: 'rgba(251, 250, 246, 0.92)',
        midColor: 'rgba(250, 250, 248, 0.82)',
        tipColor: 'rgba(249, 250, 252, 0.66)',
        rayColor: 'rgba(170, 176, 184, 0.34)',
        rimColor: 'rgba(184, 190, 198, 0.34)',
      },
    },
    yamabuki: {
      pectoral: {
        rootColor: 'rgba(246, 194, 42, 0.98)',
        midColor: 'rgba(252, 218, 84, 0.94)',
        tipColor: 'rgba(255, 236, 136, 0.84)',
        rayColor: 'rgba(184, 122, 18, 0.48)',
        rimColor: 'rgba(186, 126, 22, 0.48)',
      },
      caudal: {
        rootColor: 'rgba(242, 188, 38, 0.98)',
        midColor: 'rgba(250, 214, 78, 0.94)',
        tipColor: 'rgba(255, 232, 128, 0.84)',
        rayColor: 'rgba(184, 122, 18, 0.48)',
        rimColor: 'rgba(186, 126, 22, 0.48)',
      },
      pelvic: {
        rootColor: 'rgba(246, 194, 42, 0.96)',
        midColor: 'rgba(252, 218, 84, 0.92)',
        tipColor: 'rgba(255, 236, 136, 0.82)',
        rayColor: 'rgba(184, 122, 18, 0.44)',
        rimColor: 'rgba(186, 126, 22, 0.46)',
      },
      dorsal: {
        rootColor: 'rgba(246, 196, 46, 0.94)',
        midColor: 'rgba(253, 224, 98, 0.84)',
        tipColor: 'rgba(255, 240, 152, 0.68)',
        rayColor: 'rgba(184, 122, 18, 0.42)',
        rimColor: 'rgba(186, 126, 22, 0.42)',
      },
    },
    platinum: {
      pectoral: {
        rootColor: 'rgba(248, 251, 254, 0.98)',
        midColor: 'rgba(244, 248, 252, 0.94)',
        tipColor: 'rgba(250, 252, 255, 0.84)',
        rayColor: 'rgba(156, 168, 180, 0.44)',
        rimColor: 'rgba(172, 184, 196, 0.44)',
      },
      caudal: {
        rootColor: 'rgba(248, 251, 254, 0.98)',
        midColor: 'rgba(244, 248, 252, 0.94)',
        tipColor: 'rgba(250, 252, 255, 0.84)',
        rayColor: 'rgba(156, 168, 180, 0.44)',
        rimColor: 'rgba(172, 184, 196, 0.44)',
      },
      pelvic: {
        rootColor: 'rgba(248, 251, 254, 0.96)',
        midColor: 'rgba(244, 248, 252, 0.92)',
        tipColor: 'rgba(250, 252, 255, 0.82)',
        rayColor: 'rgba(156, 168, 180, 0.40)',
        rimColor: 'rgba(172, 184, 196, 0.42)',
      },
      dorsal: {
        rootColor: 'rgba(248, 251, 254, 0.92)',
        midColor: 'rgba(244, 248, 252, 0.82)',
        tipColor: 'rgba(250, 252, 255, 0.68)',
        rayColor: 'rgba(164, 176, 188, 0.36)',
        rimColor: 'rgba(178, 190, 202, 0.36)',
      },
    },
    asagi: {
      pectoral: {
        rootColor: 'rgba(228, 68, 38, 0.98)',
        midColor: 'rgba(242, 198, 188, 0.94)',
        tipColor: 'rgba(248, 250, 252, 0.84)',
        rayColor: 'rgba(178, 84, 68, 0.48)',
        rimColor: 'rgba(162, 140, 136, 0.46)',
        asagiRedBase: true,
      },
      caudal: {
        rootColor: 'rgba(228, 70, 40, 0.98)',
        midColor: 'rgba(238, 234, 232, 0.94)',
        tipColor: 'rgba(244, 248, 250, 0.84)',
        rayColor: 'rgba(158, 92, 82, 0.46)',
        rimColor: 'rgba(224, 70, 40, 0.68)',
        blushBase: 'rgba(226, 68, 38, 0.92)',
      },
      pelvic: {
        rootColor: 'rgba(228, 76, 46, 0.96)',
        midColor: 'rgba(246, 222, 216, 0.92)',
        tipColor: 'rgba(250, 250, 252, 0.82)',
        rayColor: 'rgba(170, 96, 86, 0.42)',
        rimColor: 'rgba(166, 134, 130, 0.44)',
      },
      dorsal: {
        rootColor: 'rgba(132, 162, 188, 0.92)',
        midColor: 'rgba(212, 226, 238, 0.82)',
        tipColor: 'rgba(238, 245, 250, 0.68)',
        rayColor: 'rgba(78, 108, 134, 0.48)',
        rimColor: 'rgba(116, 140, 160, 0.44)',
      },
    },
    goshiki: {
      pectoral: {
        rootColor: 'rgba(34, 42, 52, 0.98)',
        midColor: 'rgba(196, 206, 216, 0.95)',
        tipColor: 'rgba(238, 243, 248, 0.86)',
        rayColor: 'rgba(34, 42, 52, 0.70)',
        rimColor: 'rgba(64, 74, 86, 0.56)',
        motoguro: true,
      },
      caudal: {
        rootColor: 'rgba(36, 44, 54, 0.98)',
        midColor: 'rgba(92, 104, 118, 0.94)',
        tipColor: 'rgba(212, 220, 228, 0.84)',
        rayColor: 'rgba(26, 32, 40, 0.70)',
        rimColor: 'rgba(64, 74, 86, 0.58)',
      },
      pelvic: {
        rootColor: 'rgba(38, 46, 56, 0.96)',
        midColor: 'rgba(198, 206, 214, 0.92)',
        tipColor: 'rgba(238, 244, 248, 0.82)',
        rayColor: 'rgba(38, 46, 56, 0.60)',
        rimColor: 'rgba(66, 76, 88, 0.52)',
        motoguro: true,
      },
      dorsal: {
        rootColor: 'rgba(54, 66, 78, 0.92)',
        midColor: 'rgba(168, 180, 192, 0.82)',
        tipColor: 'rgba(224, 232, 238, 0.68)',
        rayColor: 'rgba(36, 44, 54, 0.52)',
        rimColor: 'rgba(74, 86, 98, 0.45)',
      },
    },
    kiUtsuri: {
      pectoral: {
        rootColor: 'rgba(22, 24, 28, 0.98)',
        midColor: 'rgba(246, 208, 76, 0.94)',
        tipColor: 'rgba(254, 232, 134, 0.84)',
        rayColor: 'rgba(28, 28, 30, 0.66)',
        rimColor: 'rgba(64, 58, 44, 0.52)',
        motoguro: true,
      },
      caudal: {
        rootColor: 'rgba(22, 24, 28, 0.98)',
        midColor: 'rgba(72, 66, 46, 0.94)',
        tipColor: 'rgba(244, 210, 96, 0.84)',
        rayColor: 'rgba(24, 24, 26, 0.66)',
        rimColor: 'rgba(64, 58, 44, 0.52)',
      },
      pelvic: {
        rootColor: 'rgba(24, 26, 30, 0.96)',
        midColor: 'rgba(244, 208, 82, 0.92)',
        tipColor: 'rgba(254, 232, 138, 0.82)',
        rayColor: 'rgba(32, 32, 34, 0.58)',
        rimColor: 'rgba(64, 58, 44, 0.48)',
        motoguro: true,
      },
      dorsal: {
        rootColor: 'rgba(34, 34, 36, 0.92)',
        midColor: 'rgba(228, 196, 78, 0.82)',
        tipColor: 'rgba(248, 226, 132, 0.68)',
        rayColor: 'rgba(34, 32, 28, 0.52)',
        rimColor: 'rgba(64, 58, 44, 0.46)',
      },
    },
  };

  const paintFinRegion = (
    u0: number,
    u1: number,
    style: FinStyle,
    rayCount: number,
    isCaudal = false,
  ) => {
    const x0 = Math.floor(u0 * size);
    const w = Math.ceil((u1 - u0) * size);

    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, finStartY, w, finHeight);
    ctx.clip();

    // Base translucent fin membrane gradient.
    const grad = ctx.createLinearGradient(0, finStartY, 0, size);
    grad.addColorStop(0.0, style.rootColor);
    grad.addColorStop(0.45, style.midColor);
    grad.addColorStop(0.90, style.tipColor);
    grad.addColorStop(1.0, style.tipColor);
    ctx.fillStyle = grad;
    ctx.fillRect(x0, finStartY, w, finHeight);

    // Classic motoguro (bold black root extending ~56% out with rounded lobe edge).
    if (style.motoguro) {
      const mgGrad = ctx.createLinearGradient(0, finStartY, 0, finStartY + finHeight * 0.68);
      mgGrad.addColorStop(0.0, 'rgba(18, 21, 26, 0.98)');
      mgGrad.addColorStop(0.66, 'rgba(22, 25, 32, 0.92)');
      mgGrad.addColorStop(0.86, 'rgba(34, 38, 46, 0.35)');
      mgGrad.addColorStop(1.0, 'rgba(34, 38, 46, 0.0)');
      ctx.fillStyle = mgGrad;
      ctx.beginPath();
      ctx.ellipse(x0 + w * 0.48, finStartY + finHeight * 0.06, w * 0.48, finHeight * 0.62, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Asagi vermilion-red inner pectoral blush fading cleanly to pale tips.
    if (style.asagiRedBase) {
      const redGrad = ctx.createLinearGradient(0, finStartY, 0, finStartY + finHeight * 0.64);
      redGrad.addColorStop(0.0, 'rgba(226, 62, 34, 0.98)');
      redGrad.addColorStop(0.58, 'rgba(228, 72, 42, 0.84)');
      redGrad.addColorStop(0.90, 'rgba(232, 108, 86, 0.16)');
      redGrad.addColorStop(1.0, 'rgba(232, 108, 86, 0.0)');
      ctx.fillStyle = redGrad;
      ctx.fillRect(x0, finStartY, w, finHeight * 0.64);
    }

    // Sanke delicate dark tejima ray streaks at root.
    if (style.tejima) {
      ctx.strokeStyle = 'rgba(20, 22, 28, 0.72)';
      for (const frac of [0.22, 0.38, 0.56]) {
        ctx.lineWidth = 5.5;
        ctx.beginPath();
        ctx.moveTo(x0 + w * frac, finStartY);
        ctx.lineTo(x0 + w * (frac + 0.02), finStartY + finHeight * 0.44);
        ctx.stroke();
      }
    }

    // Asagi caudal tail: signature vermilion-red outer lobe borders & peduncle blush!
    if (isCaudal && style.blushBase) {
      const edgeW = w * 0.24;
      const edgeL = ctx.createLinearGradient(x0, 0, x0 + edgeW, 0);
      edgeL.addColorStop(0.0, style.blushBase);
      edgeL.addColorStop(1.0, 'rgba(224, 66, 36, 0)');
      ctx.fillStyle = edgeL;
      ctx.fillRect(x0, finStartY, edgeW, finHeight);

      const edgeR = ctx.createLinearGradient(x0 + w, 0, x0 + w - edgeW, 0);
      edgeR.addColorStop(0.0, style.blushBase);
      edgeR.addColorStop(1.0, 'rgba(224, 66, 36, 0)');
      ctx.fillStyle = edgeR;
      ctx.fillRect(x0 + w - edgeW, finStartY, edgeW, finHeight);
    }

    // Crisp radiating fin rays matching the reference illustrations.
    for (let i = 1; i < rayCount; i++) {
      const frac = i / rayCount;
      const rx = x0 + frac * w;
      const rayGrad = ctx.createLinearGradient(0, finStartY, 0, size);
      rayGrad.addColorStop(0.0, style.rayColor);
      rayGrad.addColorStop(0.82, style.rayColor);
      rayGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.08)');
      ctx.strokeStyle = rayGrad;
      ctx.globalAlpha = 0.62;
      ctx.lineWidth = isCaudal ? 2.0 : 2.0;
      ctx.beginPath();
      ctx.moveTo(rx, finStartY);
      ctx.lineTo(rx + (frac - 0.5) * w * 0.04, size - 4);
      ctx.stroke();
    }
    ctx.globalAlpha = 1.0;

    // Stronger leading fin-ray edge + subtle clean outer rim contour.
    ctx.strokeStyle = style.rimColor;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(x0 + 3, finStartY);
    ctx.lineTo(x0 + 3, size - 4);
    ctx.stroke();

    if (isCaudal) {
      ctx.beginPath();
      ctx.moveTo(x0 + w - 3, finStartY);
      ctx.lineTo(x0 + w - 3, size - 4);
      ctx.stroke();
    }

    // Outer edge (geometry ends at fin-band fraction ~0.925): luminous pale rim.
    const edgeY = finStartY + finHeight * 0.925;
    const rimGrad = ctx.createLinearGradient(0, edgeY - 26, 0, edgeY);
    rimGrad.addColorStop(0.0, 'rgba(255,252,246,0)');
    rimGrad.addColorStop(0.7, 'rgba(255,252,246,0.42)');
    rimGrad.addColorStop(1.0, 'rgba(255,252,246,0.5)');
    ctx.fillStyle = rimGrad;
    ctx.fillRect(x0, edgeY - 26, w, 26);

    // Gossamer translucency: membrane opacity fades from a solid root to sheer outer edges.
    ctx.globalCompositeOperation = 'destination-in';
    const fade = ctx.createLinearGradient(0, finStartY, 0, size);
    fade.addColorStop(0.0, 'rgba(0,0,0,1)');
    fade.addColorStop(0.3, 'rgba(0,0,0,0.98)');
    fade.addColorStop(0.62, 'rgba(0,0,0,0.9)');
    fade.addColorStop(0.86, 'rgba(0,0,0,0.68)');
    fade.addColorStop(0.925, 'rgba(0,0,0,0.3)');
    fade.addColorStop(1.0, 'rgba(0,0,0,0)');
    ctx.fillStyle = fade;
    ctx.fillRect(x0, finStartY, w, finHeight);
    ctx.globalCompositeOperation = 'source-over';

    ctx.restore();
  };

  const fs = finStyles[variety];
  paintFinRegion(FIN_BAND.pectoral.u0, FIN_BAND.pectoral.u1, fs.pectoral, 16, false);
  paintFinRegion(FIN_BAND.caudal.u0, FIN_BAND.caudal.u1, fs.caudal, 26, true);
  paintFinRegion(FIN_BAND.pelvic.u0, FIN_BAND.pelvic.u1, fs.pelvic, 8, false);
  paintFinRegion(FIN_BAND.dorsal.u0, FIN_BAND.dorsal.u1, fs.dorsal, 10, false);
  // Dorsal crest is seen nearly edge-on from above: keep it a faint, sheer ridge.
  ctx.save();
  const dorsalX = Math.floor(FIN_BAND.dorsal.u0 * size);
  const dorsalW = Math.ceil((FIN_BAND.dorsal.u1 - FIN_BAND.dorsal.u0) * size);
  ctx.beginPath();
  ctx.rect(dorsalX, finStartY, dorsalW, finHeight);
  ctx.clip(); // destination-in clears everything outside its source: confine it to the dorsal band
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(dorsalX, finStartY, dorsalW, finHeight);
  ctx.restore();

  const texture = createPaintedTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.flipY = false;
  texture.needsUpdate = true;

  return texture;
}
