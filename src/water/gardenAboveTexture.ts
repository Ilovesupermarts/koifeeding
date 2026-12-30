import * as THREE from 'three';
import { paintGinkgoLeafCanvas, paintMomijiLeafCanvas } from '../foliage/leafTexture';
import { BACKING_SAKURA, paintSakuraClusterCanvases, SAKURA_SPURS } from '../foliage/sakuraTexture';
import { createRng } from '../pond/rockGeometry';
import type { PondSeason } from '../types/pond';

const SIZE = 512;
const S = SIZE / 1024;

/** The trees over the pond in one season. Lengths are for a tile of 1024 pixels. */
interface Crowns {
  /** Sprays that hang on the twigs, and which of them each bough bears (in turn). */
  paint(): HTMLCanvasElement[];
  readonly boughKinds: readonly number[];
  /** Kinds that grow anywhere among the others (`mixed` of them), and the one that keeps to itself. */
  readonly mixedKinds: number;
  readonly mixed: number;
  readonly aloneKind: number;
  readonly wood: string;
  /** How much a limb winds, and how thick it may be and still bear sprays. */
  readonly winding: number;
  readonly bearing: number;
  /** Chance of a spray at every step along a twig, how far off it hangs, and its size. */
  readonly density: number;
  readonly scatter: number;
  readonly side: readonly [number, number];
  /** Colour of the shade inside the crowns (`r, g, b`), and its depth. */
  readonly shade: string;
  readonly shadeDepth: number;
  /** Cover round a place that makes it an opening (none too bare, none closed). */
  readonly gapCover: readonly [number, number];
  /** Openings on a tile at most, how far apart, and the radius and scatter of the glows in each. */
  readonly gaps: {
    readonly count: number;
    readonly apart: number;
    readonly glow: readonly [number, number];
    readonly scatter: number;
    /** How much larger or smaller one opening is than another (0 all alike). */
    readonly uneven: number;
  };
  /** How much the trees further off darken the openings. */
  readonly farther: number;
  /** Bare trees only: how the wood grows, and the snow on it. */
  readonly bare?: BareWood;
}

/** Bare, gnarled trees: limbs that fork again and again, down to twigs as fine as hair. */
interface BareWood {
  readonly limbs: number;
  readonly length: readonly [number, number];
  readonly width: readonly [number, number];
  /** Chance that a side shoot leaves the limb at each step, and how wide it forks (radians). */
  readonly shoots: number;
  readonly fork: readonly [number, number];
  /** Thinnest twig that is still drawn, and how far one step bends (more in thin wood). */
  readonly thinnest: number;
  readonly gnarl: number;
  /** Snow: its colour, depth (share of the wood's width, and at least so much), and how often it has slid off. */
  readonly snow: string;
  readonly depth: number;
  readonly least: number;
  readonly fallen: number;
}

const CROWNS: Readonly<Record<PondSeason, Crowns>> = {
  // Crimson leads, with vermilion and gold among it, as on a hillside of maples.
  autumn: {
    paint: () => [
      paintMomijiLeafCanvas({ centre: '#ff8f3c', mid: '#ee3c1c', tip: '#b01a10' }, 0),
      paintMomijiLeafCanvas({ centre: '#ee5426', mid: '#c62414', tip: '#7c100a' }, 1),
      paintMomijiLeafCanvas({ centre: '#ffc766', mid: '#f27a26', tip: '#c23a16' }, 2),
      paintGinkgoLeafCanvas({ light: '#ffc958', deep: '#c98526' }, 0),
    ],
    boughKinds: [0, 1, 2, 0, 3],
    mixedKinds: 3,
    mixed: 0.8,
    aloneKind: 3,
    wood: '#120a07',
    winding: 0.24,
    bearing: 3.2,
    density: 0.62,
    scatter: 24,
    side: [44, 66],
    shade: '10, 2, 4',
    shadeDepth: 0.6,
    gapCover: [0.36, 0.68],
    gaps: { count: 13, apart: 215, glow: [115, 215], scatter: 150, uneven: 0 },
    farther: 0.8,
  },
  // Old cherry trees in full bloom: clouds of blossom round dark, gnarled boughs.
  sakura: {
    paint: () => paintSakuraClusterCanvases().filter((_, i) => i !== BACKING_SAKURA && !SAKURA_SPURS.includes(i)),
    boughKinds: [0, 1, 2, 3, 4],
    mixedKinds: 5,
    mixed: 0.4,
    aloneKind: -1,
    wood: '#1a0e10',
    winding: 0.3,
    bearing: 4.2,
    density: 0.25,
    scatter: 20,
    side: [70, 104],
    shade: '74, 38, 46',
    shadeDepth: 0.7,
    gapCover: [0.36, 0.68],
    gaps: { count: 13, apart: 215, glow: [115, 215], scatter: 150, uneven: 0 },
    farther: 0.8,
  },
  // Bare, gnarled boughs crested with snow, and wide open sky between them.
  winter: {
    paint: () => [],
    boughKinds: [0],
    mixedKinds: 1,
    mixed: 1,
    aloneKind: -1,
    wood: '#0c0a0c',
    winding: 0,
    bearing: 0,
    density: 0,
    scatter: 0,
    side: [0, 0],
    shade: '0, 0, 0',
    shadeDepth: 0,
    gapCover: [0.16, 0.5],
    gaps: { count: 9, apart: 250, glow: [85, 195], scatter: 135, uneven: 0.55 },
    farther: 0.9,
    bare: {
      limbs: 9,
      length: [380, 600],
      width: [17, 28],
      shoots: 0.4,
      fork: [0.45, 1.0],
      thinnest: 2.1,
      gnarl: 0.2,
      snow: '#f4f8ff',
      depth: 0.62,
      least: 2.4,
      fallen: 0.2,
    },
  },
};

/** Blue of the leaves as shares of their red and green (the painting has no channel left for it). */
export const CROWN_BLUE: Readonly<Record<PondSeason, readonly [number, number]>> = {
  autumn: [0, 0.2],
  sakura: [0.45, 0.55],
  winter: [0.52, 0.54],
};

/**
 * What the pond looks up at: the crowns of maples and ginkgo, sprays of leaves on dark twigs (or
 * cherry boughs in bloom, or bare boughs under snow), and how bright it is behind them.
 *
 * R, G = red and green of the leaves (or the snow) when lit up, already multiplied by their cover and stored as
 * square roots (blue follows from both: `CROWN_BLUE`); B = brightness behind the trees (0 dark .. 1 the middle
 * of a gap); A = cover (0 open .. 1 leaf or wood). Tiles without a seam (`RepeatWrapping`).
 */
export function createGardenAboveTexture(season: PondSeason): THREE.Texture {
  const crowns = CROWNS[season];
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  const kinds = crowns.paint();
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
        x.fillStyle = `rgba(${crowns.shade}, ${(i / (SHADES - 1)) * crowns.shadeDepth})`;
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
  ctx.strokeStyle = crowns.wood;
  ctx.lineCap = 'round';
  const limb = (x: number, y: number, angle: number, length: number, width: number, kind: number): void => {
    const steps = Math.max(3, Math.round(length / (16 * S)));
    let a = angle;
    for (let i = 0; i < steps; i++) {
      const step = length / steps;
      a += between(-crowns.winding, crowns.winding);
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
      if (width <= crowns.bearing * S) {
        // Airy: from below, light finds its way between the leaves of every spray.
        const off = crowns.scatter * S;
        if (rng() < crowns.density) leaves.push({ x: x + between(-off, off), y: y + between(-off, off), kind });
      }
    }
  };
  if (crowns.bare) growBareTrees(ctx, crowns.bare, crowns.wood, rng, tiled);
  const boughs = crowns.bare ? 0 : 13;
  for (let i = 0; i < boughs; i++) {
    // Spread over the tile, or they leave it half empty.
    const x = ((i * 0.618034) % 1) * SIZE;
    const y = ((i + 0.5) / boughs) * SIZE;
    limb(x, y, rng() * Math.PI * 2, between(280 * S, 440 * S), between(7 * S, 10 * S), crowns.boughKinds[i % 5]);
  }

  for (const leaf of leaves) {
    const side = between(crowns.side[0] * S, crowns.side[1] * S);
    const own = rng() < crowns.mixed || leaf.kind === crowns.aloneKind;
    const kind = own ? leaf.kind : Math.floor(rng() * crowns.mixedKinds);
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
  const glows = crowns.gaps.glow;
  const scatter = crowns.gaps.scatter * S;
  for (let tries = 0; tries < 900 && gaps.length < crowns.gaps.count; tries++) {
    const x = rng() * SIZE;
    const y = rng() * SIZE;
    const cover = coverAround(x, y);
    if (cover < crowns.gapCover[0] || cover > crowns.gapCover[1]) continue;
    const apart = (a: number, b: number): number => Math.min(Math.abs(a - b), SIZE - Math.abs(a - b));
    if (gaps.some((g) => Math.hypot(apart(g.x, x), apart(g.y, y)) < crowns.gaps.apart * S)) continue;
    gaps.push({ x, y });
    const wide = crowns.gaps.uneven > 0 ? between(1 - crowns.gaps.uneven, 1 + crowns.gaps.uneven) : 1;
    // Several overlapping bells: an uneven opening, no disc and no rim.
    for (let i = 0; i < 12; i++) {
      const r = between(glows[0] * S, glows[1] * S) * (0.5 + 0.5 * wide);
      tiled(x + between(-scatter, scatter) * wide, y + between(-scatter, scatter) * wide, r, () => {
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
  glow.globalAlpha = crowns.farther;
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

/** One straight piece of a bare limb: start, way, width of the wood and of the snow on it (0: none). */
interface WoodPiece {
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly width: number;
  readonly snow: number;
}

/**
 * Paints bare trees with snow along their boughs, thin wood behind and thick wood in front. The
 * snow shows along the side of a bough that lies lower in the picture: a mirror image is upside down.
 */
function growBareTrees(
  ctx: CanvasRenderingContext2D,
  cfg: BareWood,
  wood: string,
  rng: () => number,
  tiled: (x: number, y: number, reach: number, draw: () => void) => void,
): void {
  const between = (a: number, b: number): number => a + (b - a) * rng();
  const limbs: { width: number; pieces: WoodPiece[] }[] = [];
  const grow = (x: number, y: number, angle: number, length: number, width: number): void => {
    const pieces: WoodPiece[] = [];
    const steps = Math.max(4, Math.round(length / (13 * S)));
    const step = length / steps;
    let a = angle;
    let bend = 0;
    // Snow lies in drifts: here deep, there thin, slid off in places, most of all on thin twigs.
    let load = between(0.6, 1);
    limbs.push({ width, pieces });
    for (let i = 0; i < steps; i++) {
      const w = width * (1 - (0.8 * i) / steps);
      const thin = 1 - Math.min(w / (10 * S), 1);
      // It grows on in one sweep, with a sharp knee now and then.
      bend = bend * 0.55 + between(-cfg.gnarl, cfg.gnarl) * (0.7 + 0.5 * thin);
      a += bend + (rng() < 0.12 ? between(-0.5, 0.5) : 0);
      const dx = Math.cos(a) * step;
      const dy = Math.sin(a) * step;
      load += (between(0.35, 1.15) - load) * 0.4;
      const bare = rng() < cfg.fallen * (0.5 + thin);
      // Nothing stays on a steep bough.
      const level = Math.abs(Math.cos(a));
      const deep = bare ? 0 : load * (0.35 + 0.65 * level);
      pieces.push({ x, y, dx, dy, width: Math.max(w, 1), snow: deep > 0.3 ? deep * Math.max(w * cfg.depth, cfg.least * S) : 0 });
      x += dx;
      y += dy;
      const next = w * between(0.42, 0.62);
      if (i > 0 && next > cfg.thinnest * S && rng() < cfg.shoots) {
        const side = rng() < 0.5 ? -1 : 1;
        grow(x, y, a + side * between(cfg.fork[0], cfg.fork[1]), length * between(0.34, 0.56) * (1 - (0.35 * i) / steps), next);
      }
    }
  };
  for (let i = 0; i < cfg.limbs; i++) {
    const x = ((i * 0.618034) % 1) * SIZE;
    const y = ((i + 0.5) / cfg.limbs) * SIZE;
    // A bough passes overhead: thickest in the middle, running out in twigs both ways.
    const angle = rng() * Math.PI * 2;
    const width = between(cfg.width[0] * S, cfg.width[1] * S);
    for (const way of [0, Math.PI + between(-0.35, 0.35)]) grow(x, y, angle + way, between(cfg.length[0] * S, cfg.length[1] * S), width);
  }
  limbs.sort((a, b) => a.width - b.width);
  const line = (p: WoodPiece, width: number, down: number, colour: string): void => {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(0, down);
    ctx.lineTo(p.dx, p.dy + down);
    ctx.stroke();
  };
  for (const { pieces } of limbs) {
    for (const p of pieces) tiled(p.x, p.y, 48 * S, () => line(p, p.width, 0, wood));
    for (const p of pieces) {
      if (p.snow > 0) tiled(p.x, p.y, 48 * S, () => line(p, p.snow, 0.5 * p.width - 0.12 * p.snow, cfg.snow));
    }
  }
}

/** A few darker copies of each leaf, for those that hang in the shade of others. */
const SHADES = 4;
