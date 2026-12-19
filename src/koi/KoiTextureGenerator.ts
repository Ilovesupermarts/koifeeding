import * as THREE from 'three';
import type { KoiVariety } from '../types/pond';

/**
 * Generates a shared 512x512 procedural micro-scale normal map for Nishikigoi skin.
 * Encodes overlapping imbricated carp scales behind the gill plate (v > 0.18),
 * smooth translucent skin over the head (v <= 0.18), and fine longitudinal fin rays (v > 0.75).
 */
export function createKoiScaleNormalMap(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Neutral tangent-space normal (128, 128, 255).
  ctx.fillStyle = 'rgb(128, 128, 255)';
  ctx.fillRect(0, 0, size, size);

  const bodyEndY = Math.floor(size * 0.74);
  const scaleStartY = Math.floor(size * 0.18);
  const stepX = 16;
  const stepY = 14;

  // Overlapping convex fish scales encoded as subtle radial normal domes.
  for (let row = 0; scaleStartY + row * stepY < bodyEndY; row++) {
    const cy = scaleStartY + row * stepY;
    const offsetX = (row % 2) * (stepX * 0.5);
    for (let x = -stepX; x < size + stepX; x += stepX) {
      const cx = x + offsetX;
      const grad = ctx.createRadialGradient(cx, cy - 2, 1, cx, cy, stepX * 0.58);
      grad.addColorStop(0.0, 'rgba(128, 152, 255, 0.7)');
      grad.addColorStop(0.65, 'rgba(138, 120, 240, 0.5)');
      grad.addColorStop(1.0, 'rgba(116, 98, 220, 0.0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, stepX * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Fine longitudinal fin-ray ridges in the fin band (v = 0.75..1.0).
  const rayCount = 36;
  for (let i = 0; i < rayCount; i++) {
    const rx = (i / rayCount) * size;
    ctx.strokeStyle = 'rgba(165, 130, 245, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(rx, bodyEndY);
    ctx.lineTo(rx, size);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(92, 126, 245, 0.45)';
    ctx.beginPath();
    ctx.moveTo(rx + 2, bodyEndY);
    ctx.lineTo(rx + 2, size);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedurally paints photographic, organic 512x512 Japanese Nishikigoi textures.
 * Unlike crisp vector ovals, markings feature organic scale-stepped edges, warm natural
 * skin undertones, delicate flank shading, and gossamer translucent fin rays.
 */
export function generateKoiTexture(variety: KoiVariety, seed: number): THREE.CanvasTexture {
  const size = 512;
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

  const bodyEndY = Math.floor(size * 0.745);

  const palettes: Record<
    KoiVariety,
    { base: string; flank: string; belly: string; finRoot: string; finMid: string; finTip: string }
  > = {
    kohaku: {
      base: '#f2eee4',
      flank: '#d7d1c3',
      belly: '#aba69a',
      finRoot: 'rgba(242,237,226,0.78)',
      finMid: 'rgba(244,240,232,0.34)',
      finTip: 'rgba(248,246,240,0.03)',
    },
    sanke: {
      base: '#f1ede3',
      flank: '#d5cfc2',
      belly: '#a8a296',
      finRoot: 'rgba(238,233,222,0.76)',
      finMid: 'rgba(240,236,228,0.32)',
      finTip: 'rgba(245,243,236,0.03)',
    },
    showa: {
      base: '#191b1e',
      flank: '#222528',
      belly: '#2f3235',
      finRoot: 'rgba(28,30,33,0.82)',
      finMid: 'rgba(220,216,208,0.30)',
      finTip: 'rgba(235,232,226,0.04)',
    },
    tancho: {
      base: '#f6f3eb',
      flank: '#dcd7ca',
      belly: '#b2ada1',
      finRoot: 'rgba(246,243,235,0.78)',
      finMid: 'rgba(248,245,239,0.34)',
      finTip: 'rgba(252,250,246,0.03)',
    },
    yamabuki: {
      base: '#e8b63a',
      flank: '#c79324',
      belly: '#9e721b',
      finRoot: 'rgba(236,192,76,0.78)',
      finMid: 'rgba(246,214,120,0.34)',
      finTip: 'rgba(252,234,170,0.04)',
    },
    platinum: {
      base: '#e5ebec',
      flank: '#c3cccf',
      belly: '#99a3a6',
      finRoot: 'rgba(232,240,242,0.76)',
      finMid: 'rgba(236,243,246,0.32)',
      finTip: 'rgba(242,248,252,0.03)',
    },
    kiUtsuri: {
      base: '#1a1b1e',
      flank: '#252629',
      belly: '#323234',
      finRoot: 'rgba(32,30,26,0.82)',
      finMid: 'rgba(235,192,72,0.34)',
      finTip: 'rgba(245,216,120,0.04)',
    },
    asagi: {
      base: '#758b99',
      flank: '#cf6436',
      belly: '#a84f2b',
      finRoot: 'rgba(220,126,74,0.74)',
      finMid: 'rgba(238,224,210,0.30)',
      finTip: 'rgba(245,240,234,0.03)',
    },
  };

  const pal = palettes[variety];

  // =========================================================================
  // 1. Base Coat with Natural Flank & Belly Gradient
  // =========================================================================
  const baseGrad = ctx.createLinearGradient(0, 0, size, 0);
  baseGrad.addColorStop(0.0, pal.belly);
  baseGrad.addColorStop(0.18, pal.flank);
  baseGrad.addColorStop(0.38, pal.base);
  baseGrad.addColorStop(0.5, pal.base);
  baseGrad.addColorStop(0.62, pal.base);
  baseGrad.addColorStop(0.82, pal.flank);
  baseGrad.addColorStop(1.0, pal.belly);
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, size, bodyEndY);

  // Subtle translucent peach-ivory warmth on the smooth snout/crown of light koi.
  if (variety === 'kohaku' || variety === 'tancho' || variety === 'sanke' || variety === 'platinum') {
    const snoutWarmth = ctx.createRadialGradient(
      size * 0.5,
      size * 0.08,
      6,
      size * 0.5,
      size * 0.09,
      size * 0.18,
    );
    snoutWarmth.addColorStop(0, 'rgba(240, 214, 192, 0.42)');
    snoutWarmth.addColorStop(1, 'rgba(240, 214, 192, 0)');
    ctx.fillStyle = snoutWarmth;
    ctx.fillRect(0, 0, size, size * 0.28);
  }

  /**
   * Paints an organic multi-layered koi pigment patch with soft sashi (under-scale edge feathering)
   * and irregular natural contour rather than hard vector ellipses.
   */
  const paintOrganicMarking = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    innerColor: string,
    edgeColor: string,
    lobes = 5,
  ) => {
    const phases = Array.from({ length: lobes }, () => rand() * Math.PI * 2);
    const traceBlob = (scaleR: number) => {
      ctx.beginPath();
      const steps = 40;
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        let mod = 1.0;
        for (let l = 0; l < lobes; l++) {
          mod += Math.sin(a * (l + 2) + phases[l]) * (0.16 / (l + 1));
        }
        // Slight asymmetric ripple for biological realism.
        mod += Math.cos(a * 7 + phases[0]) * 0.04;
        const px = cx + Math.cos(a) * rx * scaleR * mod;
        const py = cy + Math.sin(a) * ry * scaleR * mod;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    // Soft under-scale translucent halo ("sashi")
    ctx.save();
    ctx.filter = 'blur(3.5px)';
    ctx.fillStyle = edgeColor;
    ctx.globalAlpha = 0.55;
    traceBlob(1.06);
    ctx.fill();
    ctx.restore();

    // Rich main pigment body
    ctx.save();
    ctx.filter = 'blur(1px)';
    const grad = ctx.createRadialGradient(cx, cy - ry * 0.15, rx * 0.1, cx, cy, Math.max(rx, ry) * 1.15);
    grad.addColorStop(0, innerColor);
    grad.addColorStop(0.85, edgeColor);
    grad.addColorStop(1, edgeColor);
    ctx.fillStyle = grad;
    traceBlob(1.0);
    ctx.fill();
    ctx.restore();
  };

  // =========================================================================
  // 2. Authentic Nishikigoi Markings
  // =========================================================================
  const beniBright = '#d93718';
  const beniDeep = '#b52410';
  const sumiInk = '#16171a';
  const sumiEdge = '#2d3036';
  const goldBright = '#ebb52d';
  const goldDeep = '#c78c18';

  if (variety === 'kohaku') {
    const saddles = 2 + Math.floor(rand() * 2);
    for (let p = 0; p < saddles; p++) {
      const cy = size * (0.11 + (p / saddles) * 0.48 + (rand() - 0.5) * 0.045);
      const cx = size * (0.5 + (rand() - 0.5) * 0.13);
      const rx = size * (0.15 + rand() * 0.10);
      const ry = size * (0.075 + rand() * 0.045);
      paintOrganicMarking(cx, cy, rx, ry, beniBright, beniDeep, 5);
    }
  } else if (variety === 'tancho') {
    const crownY = size * (0.098 + (rand() - 0.5) * 0.012);
    const crownR = size * (0.048 + rand() * 0.01);
    paintOrganicMarking(size * 0.5, crownY, crownR * 1.1, crownR * 0.9, beniBright, beniDeep, 3);
  } else if (variety === 'sanke') {
    for (let p = 0; p < 3; p++) {
      const cy = size * (0.12 + p * 0.175 + (rand() - 0.5) * 0.04);
      const cx = size * (0.5 + (rand() - 0.5) * 0.15);
      paintOrganicMarking(cx, cy, size * (0.135 + rand() * 0.085), size * (0.062 + rand() * 0.04), beniBright, beniDeep, 5);
    }
    const spots = 4 + Math.floor(rand() * 4);
    for (let s = 0; s < spots; s++) {
      const cx = size * (0.31 + rand() * 0.38);
      const cy = size * (0.17 + rand() * 0.46);
      paintOrganicMarking(cx, cy, size * (0.026 + rand() * 0.03), size * (0.022 + rand() * 0.028), sumiInk, sumiEdge, 4);
    }
  } else if (variety === 'showa') {
    for (let w = 0; w < 3; w++) {
      const cy = size * (0.10 + w * 0.21 + (rand() - 0.5) * 0.04);
      const cx = size * (0.5 + (rand() - 0.5) * 0.16);
      paintOrganicMarking(cx, cy, size * (0.19 + rand() * 0.08), size * (0.075 + rand() * 0.04), '#f0ece2', '#cfc9bc', 5);
    }
    for (let r = 0; r < 2; r++) {
      const cy = size * (0.15 + r * 0.24 + (rand() - 0.5) * 0.04);
      const cx = size * (0.5 + (rand() - 0.5) * 0.14);
      paintOrganicMarking(cx, cy, size * (0.135 + rand() * 0.08), size * (0.065 + rand() * 0.038), beniBright, beniDeep, 5);
    }
    paintOrganicMarking(size * (0.49 + (rand() - 0.5) * 0.1), size * 0.26, size * 0.16, size * 0.052, sumiInk, sumiEdge, 4);
  } else if (variety === 'kiUtsuri') {
    for (let g = 0; g < 3; g++) {
      const cy = size * (0.11 + g * 0.195 + (rand() - 0.5) * 0.035);
      const cx = size * (0.5 + (rand() - 0.5) * 0.15);
      paintOrganicMarking(cx, cy, size * (0.18 + rand() * 0.08), size * (0.072 + rand() * 0.04), goldBright, goldDeep, 5);
    }
  } else if (variety === 'yamabuki') {
    const sheen = ctx.createRadialGradient(size * 0.5, size * 0.26, 8, size * 0.5, size * 0.34, size * 0.36);
    sheen.addColorStop(0, 'rgba(255, 240, 175, 0.5)');
    sheen.addColorStop(1, 'rgba(232, 182, 58, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, size, bodyEndY);
  } else if (variety === 'platinum') {
    const pearl = ctx.createRadialGradient(size * 0.5, size * 0.24, 8, size * 0.5, size * 0.34, size * 0.36);
    pearl.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
    pearl.addColorStop(1, 'rgba(195, 208, 212, 0)');
    ctx.fillStyle = pearl;
    ctx.fillRect(0, 0, size, bodyEndY);
  } else if (variety === 'asagi') {
    const flankL = ctx.createLinearGradient(0, 0, size * 0.3, 0);
    flankL.addColorStop(0, '#cf5125');
    flankL.addColorStop(1, 'rgba(207, 81, 37, 0)');
    ctx.fillStyle = flankL;
    ctx.fillRect(0, size * 0.12, size * 0.3, bodyEndY);

    const flankR = ctx.createLinearGradient(size, 0, size * 0.7, 0);
    flankR.addColorStop(0, '#cf5125');
    flankR.addColorStop(1, 'rgba(207, 81, 37, 0)');
    ctx.fillStyle = flankR;
    ctx.fillRect(size * 0.7, size * 0.12, size * 0.3, bodyEndY);
  }

  // =========================================================================
  // 3. Natural Overlapping Carp Scale Reticulation ("Fukurin" scale borders)
  // =========================================================================
  ctx.save();
  const scaleStartY = Math.floor(size * 0.175);
  const scaleStepX = 16;
  const scaleStepY = 14;

  for (let row = 0; scaleStartY + row * scaleStepY < bodyEndY; row++) {
    const y = scaleStartY + row * scaleStepY;
    const offsetX = (row % 2) * (scaleStepX * 0.5);
    for (let x = -scaleStepX; x < size + scaleStepX; x += scaleStepX) {
      const cx = x + offsetX;
      // Subtle dark rear crescent of each scale pocket.
      ctx.strokeStyle =
        variety === 'showa' || variety === 'kiUtsuri'
          ? 'rgba(255, 255, 255, 0.06)'
          : variety === 'asagi'
            ? 'rgba(28, 48, 66, 0.42)'
            : 'rgba(34, 28, 22, 0.13)';
      ctx.lineWidth = variety === 'asagi' ? 1.4 : 0.9;
      ctx.beginPath();
      ctx.arc(cx, y, scaleStepX * 0.5, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();

      // Subtle glossy highlight along scale crest.
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.arc(cx, y - 1.5, scaleStepX * 0.42, 0.25 * Math.PI, 0.75 * Math.PI);
      ctx.stroke();
    }
  }
  ctx.restore();

  // Subtle operculum (gill edge) shadow & delicate realistic dark cheek eyes.
  ctx.save();
  ctx.strokeStyle = 'rgba(20, 18, 16, 0.16)';
  ctx.lineWidth = 2.6;
  ctx.filter = 'blur(1px)';
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.13, size * 0.155, 0.24 * Math.PI, 0.76 * Math.PI);
  ctx.stroke();

  // Small realistic bead-like eyes tucked naturally along the outer cheek ridges.
  ctx.filter = 'none';
  const drawEye = (x: number, y: number) => {
    ctx.fillStyle = 'rgba(180, 174, 158, 0.55)';
    ctx.beginPath();
    ctx.ellipse(x, y, 5.2, 7.0, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#090b0d';
    ctx.beginPath();
    ctx.ellipse(x, y, 3.6, 5.0, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
    ctx.beginPath();
    ctx.arc(x - 1, y - 1.5, 1.2, 0, Math.PI * 2);
    ctx.fill();
  };
  drawEye(size * 0.26, size * 0.105);
  drawEye(size * 0.74, size * 0.105);
  ctx.restore();

  // =========================================================================
  // 4. Gossamer Translucent Fin Membrane (v = 0.75..1.0)
  // =========================================================================
  const finStartY = bodyEndY;
  const finHeight = size - finStartY;
  ctx.clearRect(0, finStartY, size, finHeight);

  const finGrad = ctx.createLinearGradient(0, finStartY, 0, size);
  finGrad.addColorStop(0.0, pal.finRoot);
  finGrad.addColorStop(0.35, pal.finMid);
  finGrad.addColorStop(0.82, pal.finTip);
  finGrad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = finGrad;
  ctx.fillRect(0, finStartY, size, finHeight);

  // Subtle dark motoguro shoulder patch on Showa / Ki Utsuri fin base.
  if (variety === 'showa' || variety === 'kiUtsuri') {
    const motoGrad = ctx.createLinearGradient(0, finStartY, 0, finStartY + finHeight * 0.42);
    motoGrad.addColorStop(0, 'rgba(16, 17, 20, 0.85)');
    motoGrad.addColorStop(1, 'rgba(16, 17, 20, 0)');
    ctx.fillStyle = motoGrad;
    ctx.fillRect(size * 0.14, finStartY, size * 0.72, finHeight * 0.42);
  }

  // Slightly thicker ivory leading fin ray (u ≈ 0.08) + gossamer fanning rays.
  ctx.save();
  const leadGrad = ctx.createLinearGradient(0, finStartY, 0, size);
  leadGrad.addColorStop(0, 'rgba(250, 246, 236, 0.58)');
  leadGrad.addColorStop(0.75, 'rgba(250, 246, 236, 0.16)');
  leadGrad.addColorStop(1, 'rgba(250, 246, 236, 0.0)');
  ctx.strokeStyle = leadGrad;
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.moveTo(size * 0.08, finStartY);
  ctx.lineTo(size * 0.09, size * 0.96);
  ctx.stroke();

  const rayCount = 34;
  for (let i = 1; i <= rayCount; i++) {
    const u = i / rayCount;
    const x = u * size;
    const rayGrad = ctx.createLinearGradient(0, finStartY, 0, size);
    rayGrad.addColorStop(0, variety === 'yamabuki' ? 'rgba(255, 242, 185, 0.42)' : 'rgba(255, 254, 248, 0.36)');
    rayGrad.addColorStop(0.72, variety === 'yamabuki' ? 'rgba(255, 242, 185, 0.12)' : 'rgba(255, 254, 248, 0.10)');
    rayGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.strokeStyle = rayGrad;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(x, finStartY);
    ctx.lineTo(x + (x - size * 0.5) * 0.06, size * 0.98);
    ctx.stroke();
  }
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.flipY = false;
  texture.needsUpdate = true;

  return texture;
}
