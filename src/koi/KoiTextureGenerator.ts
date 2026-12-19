import * as THREE from 'three';
import type { KoiVariety } from '../types/pond';

const TEX_SIZE = 1024;
const BODY_END_V = 0.745;
const SCALE_START_V = 0.212;
const SCALE_STEP_X = 36;
const SCALE_STEP_Y = 25;

/** Fin band sub-regions matching `KoiGeometry.ts` (all inside v in [0.765, 0.985]). */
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
export function createKoiScaleNormalMap(): THREE.CanvasTexture {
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

  // Overlapping convex carp scale domes behind the gill plate (v > 0.212).
  for (let row = 0; scaleStartY + row * SCALE_STEP_Y < bodyEndY; row++) {
    const cy = scaleStartY + row * SCALE_STEP_Y;
    const offsetX = (row % 2) * (SCALE_STEP_X * 0.5);
    for (let x = -SCALE_STEP_X; x < size + SCALE_STEP_X; x += SCALE_STEP_X) {
      const cx = x + offsetX;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1.0, SCALE_STEP_Y / SCALE_STEP_X);
      const r = SCALE_STEP_X * 0.58;
      const grad = ctx.createRadialGradient(0, -3, 2, 0, 0, r);
      grad.addColorStop(0.0, 'rgba(128, 158, 255, 0.78)');
      grad.addColorStop(0.62, 'rgba(138, 118, 242, 0.52)');
      grad.addColorStop(1.0, 'rgba(112, 92, 218, 0.0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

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

  drawRayNormals(FIN_BAND.pectoral.u0, FIN_BAND.pectoral.u1, 18);
  drawRayNormals(FIN_BAND.caudal.u0, FIN_BAND.caudal.u1, 22);
  drawRayNormals(FIN_BAND.pelvic.u0, FIN_BAND.pelvic.u1, 10);
  drawRayNormals(FIN_BAND.dorsal.u0, FIN_BAND.dorsal.u1, 12);

  const tex = new THREE.CanvasTexture(canvas);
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
export function generateKoiTexture(variety: KoiVariety, seed: number): THREE.CanvasTexture {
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

        // Crisp pale reticulated net border along rear crescent of each scale.
        ctx.strokeStyle = netLineColor;
        ctx.lineWidth = 3.2;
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
  // 3. Crisp Imbricated Carp Scales ("Fukurin") Over Body Torso (v >= 0.212)
  // =========================================================================
  // Note: Asagi already has its crisp custom netted blue blanket; still add subtle scales on its red flanks.
  ctx.save();
  for (let row = 0; scaleStartY + row * SCALE_STEP_Y < bodyEndY; row++) {
    const y = scaleStartY + row * SCALE_STEP_Y;
    const offsetX = (row % 2) * (SCALE_STEP_X * 0.5);
    for (let x = -SCALE_STEP_X; x < size + SCALE_STEP_X; x += SCALE_STEP_X) {
      const cx = x + offsetX;
      if (variety === 'asagi' && cx > size * 0.36 && cx < size * 0.64) {
        continue;
      }

      const rx = SCALE_STEP_X * 0.51;
      const ry = SCALE_STEP_Y * 0.60;

      // Scale rear-pocket border line tuned per variety for reference-grade crispness.
      if (variety === 'yamabuki') {
        ctx.strokeStyle = 'rgba(164, 98, 8, 0.56)';
        ctx.lineWidth = 2.4;
      } else if (variety === 'platinum') {
        ctx.strokeStyle = 'rgba(132, 148, 162, 0.52)';
        ctx.lineWidth = 2.1;
      } else if (variety === 'showa' || variety === 'shiroUtsuri' || variety === 'kiUtsuri') {
        ctx.strokeStyle = 'rgba(195, 208, 220, 0.22)';
        ctx.lineWidth = 1.6;
      } else if (variety === 'goshiki') {
        ctx.strokeStyle = 'rgba(20, 26, 34, 0.34)';
        ctx.lineWidth = 1.8;
      } else if (variety === 'tancho' || variety === 'shiroBekko') {
        ctx.strokeStyle = 'rgba(140, 152, 164, 0.36)';
        ctx.lineWidth = 1.6;
      } else {
        // Kohaku, Sanke, Asagi red flanks
        ctx.strokeStyle = 'rgba(62, 46, 40, 0.22)';
        ctx.lineWidth = 1.5;
      }

      ctx.beginPath();
      ctx.ellipse(cx, y, rx, ry, 0, 0.12 * Math.PI, 0.88 * Math.PI);
      ctx.stroke();

      // Luminous inner scale highlight crest (stronger on metallic Ogon varieties).
      ctx.strokeStyle =
        variety === 'yamabuki'
          ? 'rgba(255, 246, 178, 0.52)'
          : variety === 'platinum'
            ? 'rgba(255, 255, 255, 0.65)'
            : 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = variety === 'yamabuki' || variety === 'platinum' ? 1.8 : 1.1;
      ctx.beginPath();
      ctx.ellipse(cx, y - 2.5, rx * 0.78, ry * 0.74, 0, 0.20 * Math.PI, 0.80 * Math.PI);
      ctx.stroke();
    }
  }
  ctx.restore();

  // =========================================================================
  // 4. Clean Carp Head Details: Snout Lip, Nostrils, Gill Covers & Side Eyes
  // =========================================================================
  const isDarkHead = variety === 'showa' || variety === 'shiroUtsuri' || variety === 'goshiki' || variety === 'kiUtsuri';

  ctx.save();
  // Subtle curved carp gill-cover (operculum) lines separating smooth head from scaled body.
  ctx.strokeStyle = isDarkHead ? 'rgba(220, 228, 236, 0.24)' : 'rgba(55, 62, 70, 0.24)';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  // Left gill curve
  ctx.beginPath();
  ctx.moveTo(size * 0.27, size * 0.145);
  ctx.quadraticCurveTo(size * 0.30, size * 0.205, size * 0.375, size * 0.222);
  ctx.stroke();
  // Right gill curve
  ctx.beginPath();
  ctx.moveTo(size * 0.73, size * 0.145);
  ctx.quadraticCurveTo(size * 0.70, size * 0.205, size * 0.625, size * 0.222);
  ctx.stroke();

  // Delicate snout lip crease at the very front.
  ctx.strokeStyle = isDarkHead ? 'rgba(235, 240, 246, 0.28)' : 'rgba(72, 68, 64, 0.24)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(size * 0.50, size * 0.052, size * 0.088, 1.22 * Math.PI, 1.78 * Math.PI);
  ctx.stroke();

  // Tiny subtle carp nostrils (nares) ahead of the eyes.
  ctx.fillStyle = isDarkHead ? 'rgba(210, 220, 230, 0.35)' : 'rgba(64, 60, 58, 0.38)';
  ctx.beginPath();
  ctx.ellipse(size * 0.435, size * 0.068, 4.2, 2.8, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(size * 0.565, size * 0.068, 4.2, 2.8, 0.35, 0, Math.PI * 2);
  ctx.fill();

  // Crisp bead-like side-set carp eyes tucked cleanly along the cheek contour (u ≈ 0.28 & 0.72).
  const drawEye = (u: number, v: number) => {
    const ex = u * size;
    const ey = v * size;
    // Outer socket / silvery iris ring
    ctx.fillStyle = isDarkHead ? 'rgba(205, 214, 224, 0.85)' : 'rgba(182, 188, 194, 0.85)';
    ctx.beginPath();
    ctx.ellipse(ex, ey, 11.5, 13.5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Dark glossy pupil
    ctx.fillStyle = '#0b0d10';
    ctx.beginPath();
    ctx.ellipse(ex, ey, 8.2, 9.8, 0, 0, Math.PI * 2);
    ctx.fill();

    // Tiny crisp specular eye catchlight
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.beginPath();
    ctx.arc(ex - 2.2, ey - 3.0, 2.6, 0, Math.PI * 2);
    ctx.fill();
  };
  drawEye(0.312, 0.108);
  drawEye(0.688, 0.108);
  ctx.restore();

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
      ctx.lineWidth = isCaudal ? 2.2 : 2.0;
      ctx.beginPath();
      ctx.moveTo(rx, finStartY);
      ctx.lineTo(rx + (frac - 0.5) * w * 0.04, size - 4);
      ctx.stroke();
    }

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

    // Clean subtle outer fin rim highlight/border.
    const rimGrad = ctx.createLinearGradient(0, size - 22, 0, size);
    rimGrad.addColorStop(0.0, 'rgba(0,0,0,0)');
    rimGrad.addColorStop(0.65, style.rimColor);
    rimGrad.addColorStop(1.0, style.rimColor);
    ctx.fillStyle = rimGrad;
    ctx.fillRect(x0, size - 22, w, 22);

    ctx.restore();
  };

  const fs = finStyles[variety];
  paintFinRegion(FIN_BAND.pectoral.u0, FIN_BAND.pectoral.u1, fs.pectoral, 14, false);
  paintFinRegion(FIN_BAND.caudal.u0, FIN_BAND.caudal.u1, fs.caudal, 18, true);
  paintFinRegion(FIN_BAND.pelvic.u0, FIN_BAND.pelvic.u1, fs.pelvic, 8, false);
  paintFinRegion(FIN_BAND.dorsal.u0, FIN_BAND.dorsal.u1, fs.dorsal, 10, false);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.flipY = false;
  texture.needsUpdate = true;

  return texture;
}
