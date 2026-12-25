import * as THREE from 'three';
import { paintGinkgoLeafCanvas, paintMomijiLeafCanvas } from '../foliage/leafTexture';
import { createRng } from '../pond/rockGeometry';

const SIZE = 512;
const S = SIZE / 1024;

/**
 * What the pond looks up at: the crowns of maples and ginkgo, sprays of leaves on dark twigs, and
 * how bright it is behind them.
 *
 * R, G = red and green of the leaves when lit up, already multiplied by their cover and stored as
 * square roots (blue follows from green); B = brightness behind the trees (0 dark .. 1 the middle
 * of a gap); A = cover (0 open .. 1 leaf or wood). Tiles without a seam (`RepeatWrapping`).
 */
export function createGardenAboveTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  // Crimson leads, with vermilion and gold among it, as on a hillside of maples.
  const kinds = [
    paintMomijiLeafCanvas({ centre: '#ff8f3c', mid: '#ee3c1c', tip: '#b01a10' }, 0),
    paintMomijiLeafCanvas({ centre: '#ee5426', mid: '#c62414', tip: '#7c100a' }, 1),
    paintMomijiLeafCanvas({ centre: '#ffc766', mid: '#f27a26', tip: '#c23a16' }, 2),
    paintGinkgoLeafCanvas({ light: '#ffc958', deep: '#c98526' }, 0),
  ];
  const shadedLeaves = new Map<HTMLCanvasElement, HTMLCanvasElement[]>();
  const shaded = (leaf: HTMLCanvasElement, shade: number): HTMLCanvasElement => {
    let set = shadedLeaves.get(leaf);
    if (!set) {
      set = Array.from({ length: SHADES }, (_, i) => {
        const c = document.createElement('canvas');
        c.width = leaf.width;
        c.height = leaf.height;
        const x = c.getContext('2d')!;
        x.drawImage(leaf, 0, 0);
        x.globalCompositeOperation = 'source-atop';
        x.fillStyle = `rgba(10, 2, 4, ${(i / (SHADES - 1)) * 0.6})`;
        x.fillRect(0, 0, c.width, c.height);
        return c;
      });
      shadedLeaves.set(leaf, set);
    }
    return set[Math.min(SHADES - 1, Math.floor((shade / 0.55) * SHADES))];
  };

  const rng = createRng(2417);
  const between = (a: number, b: number): number => a + (b - a) * rng();
  /** Draws at every place where the tile repeats. */
  const tiled = (x: number, y: number, reach: number, draw: () => void, on = ctx): void => {
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const px = (((x % SIZE) + SIZE) % SIZE) + ox * SIZE;
        const py = (((y % SIZE) + SIZE) % SIZE) + oy * SIZE;
        if (px < -reach || px > SIZE + reach || py < -reach || py > SIZE + reach) continue;
        on.save();
        on.translate(px, py);
        draw();
        on.restore();
      }
    }
  };

  // Boughs wander across the tile and fork into twigs; the leaves hang along the twigs.
  const leaves: { x: number; y: number; kind: number }[] = [];
  ctx.strokeStyle = '#120a07';
  ctx.lineCap = 'round';
  const limb = (x: number, y: number, angle: number, length: number, width: number, kind: number): void => {
    const steps = Math.max(3, Math.round(length / (16 * S)));
    let a = angle;
    for (let i = 0; i < steps; i++) {
      const step = length / steps;
      a += between(-0.24, 0.24);
      const nx = x + Math.cos(a) * step;
      const ny = y + Math.sin(a) * step;
      const w = width * (1 - (0.75 * i) / steps);
      const dx = nx - x;
      const dy = ny - y;
      tiled(x, y, 40 * S, () => {
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(dx, dy);
        ctx.stroke();
      });
      x = nx;
      y = ny;
      if (width > 3.2 * S && rng() < 0.62) {
        limb(x, y, a + (rng() < 0.5 ? -1 : 1) * between(0.5, 1.1), length * between(0.3, 0.5), width * 0.45, kind);
      }
      if (width <= 3.2 * S) {
        // Airy: from below, light finds its way between the leaves of every spray.
        if (rng() < 0.62) leaves.push({ x: x + between(-24 * S, 24 * S), y: y + between(-24 * S, 24 * S), kind });
      }
    }
  };
  const boughs = 13;
  for (let i = 0; i < boughs; i++) {
    // Spread over the tile, or they leave it half empty.
    const x = ((i * 0.618034) % 1) * SIZE;
    const y = ((i + 0.5) / boughs) * SIZE;
    limb(x, y, rng() * Math.PI * 2, between(280 * S, 440 * S), between(7 * S, 10 * S), [0, 1, 2, 0, 3][i % 5]);
  }

  for (const leaf of leaves) {
    const side = between(44 * S, 66 * S);
    const kind = rng() < 0.8 || leaf.kind === 3 ? leaf.kind : Math.floor(rng() * 3);
    const turn = rng() * Math.PI * 2;
    const squash = between(0.55, 1);
    const shade = between(0, 0.55);
    tiled(leaf.x, leaf.y, side, () => {
      ctx.rotate(turn);
      ctx.scale(1, squash);
      ctx.drawImage(shaded(kinds[kind], shade), -side / 2, -side / 2, side, side);
    });
  }

  const image = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const behind = document.createElement('canvas');
  behind.width = SIZE;
  behind.height = SIZE;
  const glow = behind.getContext('2d', { willReadFrequently: true })!;
  glow.fillStyle = '#000';
  glow.fillRect(0, 0, SIZE, SIZE);
  glow.globalCompositeOperation = 'lighter';
  /** Share of the sky that leaves cover around a place. */
  const coverAround = (x: number, y: number): number => {
    let sum = 0;
    for (let k = 0; k < 48; k++) {
      const a = k * 2.39996;
      const d = Math.sqrt((k + 0.5) / 48) * 95 * S;
      const px = (Math.round(x + Math.cos(a) * d) + SIZE) % SIZE;
      const py = (Math.round(y + Math.sin(a) * d) + SIZE) % SIZE;
      sum += image[(py * SIZE + px) * 4 + 3];
    }
    return sum / (48 * 255);
  };
  // The brightness behind them: soft glows, evenly spread, each with leaves in front of part of it.
  const gaps: { x: number; y: number }[] = [];
  for (let tries = 0; tries < 900 && gaps.length < 13; tries++) {
    const x = rng() * SIZE;
    const y = rng() * SIZE;
    const cover = coverAround(x, y);
    if (cover < 0.36 || cover > 0.68) continue;
    const apart = (a: number, b: number): number => Math.min(Math.abs(a - b), SIZE - Math.abs(a - b));
    if (gaps.some((g) => Math.hypot(apart(g.x, x), apart(g.y, y)) < 215 * S)) continue;
    gaps.push({ x, y });
    // Several overlapping bells: an uneven opening, no disc and no rim.
    for (let i = 0; i < 12; i++) {
      const r = between(115 * S, 215 * S);
      tiled(x + between(-150 * S, 150 * S), y + between(-150 * S, 150 * S), r, () => {
        const g = glow.createRadialGradient(0, 0, 0, 0, 0, r);
        for (let k = 0; k <= 10; k++) {
          const bell = Math.max(Math.exp(-((k / 10) ** 2) * 4.2) - 0.015, 0);
          g.addColorStop(k / 10, `rgba(255, 255, 255, ${(bell * 0.2).toFixed(4)})`);
        }
        glow.fillStyle = g;
        glow.fillRect(-r, -r, r * 2, r * 2);
      }, glow);
    }
  }
  // Further trees break the openings up: the same crowns, half as large, dark and out of focus.
  const far = document.createElement('canvas');
  far.width = far.height = SIZE / 4;
  const farCtx = far.getContext('2d')!;
  farCtx.imageSmoothingQuality = 'high';
  farCtx.drawImage(canvas, 0, 0, far.width, far.height);
  farCtx.globalCompositeOperation = 'source-in';
  farCtx.fillRect(0, 0, far.width, far.height);
  glow.globalCompositeOperation = 'source-over';
  glow.globalAlpha = 0.8;
  const half = SIZE / 2;
  // Moved along, so that they stand in the gaps of the near ones; four tiles keep it seamless.
  for (let x = -1; x < 2; x++) for (let y = -1; y < 2; y++) glow.drawImage(far, x * half + 190 * S, y * half + 330 * S, half, half);
  const light = glow.getImageData(0, 0, SIZE, SIZE).data;
  const pixels = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    const cover = image[i + 3] / 255;
    pixels[i] = Math.sqrt((image[i] / 255) ** 2.2 * cover) * 255;
    pixels[i + 1] = Math.sqrt((image[i + 1] / 255) ** 2.2 * cover) * 255;
    pixels[i + 2] = light[i];
    pixels[i + 3] = image[i + 3];
  }
  canvas.width = canvas.height = 0;
  behind.width = behind.height = 0;
  far.width = far.height = 0;
  for (const leaf of kinds) leaf.width = leaf.height = 0;
  for (const set of shadedLeaves.values()) for (const c of set) c.width = c.height = 0;

  const tex = new THREE.DataTexture(pixels, SIZE, SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** A few darker copies of each leaf, for those that hang in the shade of others. */
const SHADES = 4;
