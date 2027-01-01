import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';

const CFG = POND_CONFIG.glass.leaves.wear;
const TAU = Math.PI * 2;
/** Directions in which a painting is measured. */
const RAYS = 360;
/** Cells of the noise that no two leaves share. */
const CELLS = 32;

const { clamp, lerp, smoothstep } = THREE.MathUtils;

/** Where a kind of leaf has its middle, from which its lobes or pleats run out (shares of the painting, y up). */
const MIDDLE = { momiji: [0.5, 0.4], ginkgo: [0.5, 0.26] } as const;
export type WornKind = keyof typeof MIDDLE;

/** Dead blade: dry tan, and dark where it has soaked (sRGB, 0..255). */
const TAN = [148, 98, 56] as const;
const SOAKED = [66, 36, 24] as const;
/** What is left of the colour in the oldest parts of a blade. */
const FADED = [188, 128, 58] as const;

/** One lobe of a maple leaf, or one half of a ginkgo fan, and what has become of it. */
interface Lobe {
  /** Its direction, how far it reaches, and the directions between which a spot belongs to it. */
  angle: number;
  reach: number;
  from: number;
  to: number;
  /** Bent aside by this at its tip (radians). */
  bend: number;
  /** From this share of its reach on it is broken off (2: whole), slanting. */
  broken: number;
  slant: number;
  /** How strongly its tip is rolled up. */
  curl: number;
  /** How far its tip has died back (0..1). */
  dead: number;
}

/** A lobe or corner folded over along a line that is not quite straight. */
interface Fold {
  lobe: number;
  x: number;
  y: number;
  /** Toward the part that is folded over. */
  nx: number;
  ny: number;
  bow: number;
  /** In front of the blade, showing its other side; or behind it, showing through as a darker shape. */
  front: boolean;
}

/** From the rim inward, its two sides drawn apart. */
interface Tear {
  lobe: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  length: number;
  gape: number;
  lane: number;
}

/** A hole eaten into the blade, a bite out of its rim, or a dead spot (not open). */
interface Spot {
  x: number;
  y: number;
  r: number;
  open: boolean;
}

interface Crease {
  x: number;
  y: number;
  nx: number;
  ny: number;
  length: number;
  depth: number;
}

/**
 * Makes one weathered leaf out of a clean painting, no two alike: bent and rolled lobes, tips folded
 * over, others broken off, tears that gape, holes and bites, dead margins, spots and creases. What is
 * folded is folded for good: the blade is gone where it was, and lies double where it is now.
 *
 * A few rows at a time (`work()`), so that it never costs a frame.
 */
export class WornLeaf {
  /** The finished painting (RGBA, sRGB, first row at the bottom). */
  public readonly pixels: Uint8Array;
  private readonly lobes: Lobe[] = [];
  private readonly folds: Fold[] = [];
  private readonly tears: Tear[] = [];
  private readonly spots: Spot[] = [];
  private readonly creases: Crease[] = [];
  private readonly noise: Float32Array;
  private readonly bends = new Float32Array(RAYS);
  private readonly middle: readonly [number, number];
  /** How much blade lies round each spot of the painting: 1 deep inside, 0.5 at a straight rim. */
  private readonly depth: Float32Array;
  private readonly mean: number[];
  private readonly px: number;
  private row = 0;
  private readonly out = new Float32Array(4);
  private readonly under = new Float32Array(4);

  /** `source`: one painting of the season's loose leaves, `size` pixels wide. */
  constructor(
    private readonly source: Uint8Array,
    private readonly size: number,
    private readonly kind: WornKind,
    seed: number,
  ) {
    const rng = createRng(seed);
    this.px = 1 / size;
    this.pixels = new Uint8Array(size * size * 4);
    this.middle = MIDDLE[kind];
    this.noise = Float32Array.from({ length: CELLS * CELLS }, () => rng());
    this.depth = this.measureDepth();
    this.mean = this.meanColour();
    this.age(rng);
  }

  /** Paints this many more rows; true once the leaf is finished. */
  public work(rows: number): boolean {
    const { size, pixels, out, mean } = this;
    for (const end = Math.min(this.row + rows, size); this.row < end; this.row++) {
      for (let col = 0; col < size; col++) {
        this.paint((col + 0.5) * this.px, (this.row + 0.5) * this.px);
        const at = (this.row * size + col) * 4;
        // Clear pixels keep the leaf's mean colour, or its rim gets a dark fringe.
        const clear = out[3] < 0.06;
        for (let i = 0; i < 3; i++) pixels[at + i] = clear ? mean[i] : clamp(out[i], 0, 255);
        pixels[at + 3] = clamp(out[3], 0, 1) * 255;
      }
    }
    if (this.row < size) return false;
    this.dropPieces();
    return true;
  }

  /** What no longer hangs together with the rest has gone long ago. */
  private dropPieces(): void {
    const { size, pixels, mean } = this;
    const held = new Uint8Array(size * size);
    const way: number[] = [];
    const reach = (at: number): void => {
      if (held[at] !== 0 || pixels[at * 4 + 3] < 90) return;
      held[at] = 1;
      way.push(at);
    };
    const [mx, my] = this.middle;
    const from = Math.round(size * 0.06);
    for (let k = -from; k <= from; k++) reach((Math.floor(my * size) + from) * size + Math.floor(mx * size) + k);
    while (way.length > 0) {
      const at = way.pop()!;
      const col = at % size;
      if (col > 0) reach(at - 1);
      if (col < size - 1) reach(at + 1);
      if (at >= size) reach(at - size);
      if (at < size * (size - 1)) reach(at + size);
    }
    for (let at = 0; at < held.length; at++) {
      if (held[at] !== 0 || pixels[at * 4 + 3] === 0) continue;
      // Soft pixels at the rim of what is held stay.
      const col = at % size;
      const beside = (col > 0 && held[at - 1]) || (col < size - 1 && held[at + 1]) || held[at - size] || held[at + size];
      if (beside) continue;
      pixels.set(mean, at * 4);
      pixels[at * 4 + 3] = 0;
    }
  }

  /** Decides what has happened to it. */
  private age(rng: () => number): void {
    const between = ([min, max]: readonly [number, number]): number => lerp(min, max, rng());
    // Some have hardly begun to go, others are in tatters.
    const wear = rng();
    const some = ([min, max]: readonly [number, number]): number => Math.round(lerp(min, max, clamp(wear + (rng() - 0.5) * 0.7, 0, 1)));
    const maple = this.kind === 'momiji';
    const [mx, my] = this.middle;
    this.findLobes(rng);
    const { lobes } = this;

    // The stalk is the last of them. Every other has its own fate; no two fold, break or roll up at once.
    const blade = lobes.length - 1;
    const order = Array.from({ length: blade }, (_, i) => i);
    for (let i = blade - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const lobe of lobes) {
      lobe.bend = (rng() - 0.5) * 2 * CFG.bend;
      lobe.dead = rng() < CFG.deadTips * (0.6 + 0.8 * wear) ? 0.35 + 0.65 * rng() : 0;
    }
    lobes[blade].bend *= 2.4;
    lobes[blade].dead = 0;
    this.layBends();
    let next = 0;
    const folded = maple ? some(CFG.folds) : 1 + Math.floor(rng() * 1.6);
    for (let i = 0; i < folded && next < blade; i++) this.foldOver(order[next++], rng);
    if (maple) {
      for (let i = some(CFG.broken); i > 0 && next < blade; i--) {
        const lobe = lobes[order[next++]];
        lobe.broken = between(CFG.brokenAt);
        lobe.slant = (rng() - 0.5) * 1.8;
      }
      for (let i = some(CFG.curled); i > 0 && next < blade; i--) lobes[order[next++]].curl = 0.5 + 0.5 * rng();
    }

    // Tears: into the side of a lobe, slanting in between its veins, or down between two pleats.
    for (let i = some(CFG.tears); i > 0; i--) {
      const at = Math.floor(rng() * blade);
      const lobe = lobes[at];
      const gape = between(CFG.gape);
      if (!maple) {
        // Pleats run together at the stalk: two splits side by side would cut out all between them.
        const angle = lerp(lobe.angle - 0.3, lobe.angle + 0.3, rng());
        if (this.tears.some((t) => Math.abs(wrap(Math.atan2(t.y - my, t.x - mx) - angle)) < 0.22)) continue;
        const reach = this.reachAt(angle) + 0.01;
        this.tears.push({
          lobe: at,
          x: mx + Math.cos(angle) * reach,
          y: my + Math.sin(angle) * reach,
          ...direction(angle + Math.PI + (rng() - 0.5) * 0.16),
          length: reach * (0.18 + 0.36 * rng()),
          gape: gape * 1.2,
          lane: rng() * CELLS,
        });
        continue;
      }
      for (let tries = 0; tries < 6; tries++) {
        const share = 0.32 + 0.4 * rng();
        const side = rng() < 0.5 ? -1 : 1;
        const ax = mx + Math.cos(lobe.angle) * lobe.reach * share;
        const ay = my + Math.sin(lobe.angle) * lobe.reach * share;
        const way = lobe.angle + side * (0.8 + 0.5 * rng());
        // Out from the midrib until the blade ends; further in the lobes are still one.
        let out = 0;
        while (out < 0.12 && this.sourceAlpha(ax + Math.cos(way) * out, ay + Math.sin(way) * out) > 0.1) out += this.px;
        if (out >= 0.12) continue;
        out += 0.01;
        this.tears.push({
          lobe: at,
          x: ax + Math.cos(way) * out,
          y: ay + Math.sin(way) * out,
          ...direction(way + Math.PI + side * 0.2),
          length: out * between(CFG.tearDeep),
          gape,
          lane: rng() * CELLS,
        });
        break;
      }
    }

    // Holes, bites out of the rim, dead spots.
    for (let i = some(CFG.holes); i > 0; i--) this.spotOn(lerp(CFG.holeSize[0], CFG.holeSize[1], rng() ** 2), true, rng);
    for (let i = some(CFG.deadSpots); i > 0; i--) this.spotOn(between(CFG.holeSize) * (0.35 + 0.5 * rng()), false, rng);
    for (let i = some(CFG.bites); i > 0; i--) {
      const angle = rng() * TAU;
      const reach = this.reachAt(angle);
      if (reach < 0.1 || Math.abs(wrap(angle + Math.PI / 2)) < 0.3) continue;
      const r = between(CFG.biteSize);
      const at = reach - r * 0.3;
      this.spots.push({ x: mx + Math.cos(angle) * at, y: my + Math.sin(angle) * at, r, open: true });
    }
    for (let i = some(CFG.creases); i > 0; i--) {
      const angle = rng() * TAU;
      const at = rng() * 0.2;
      const way = rng() * TAU;
      this.creases.push({
        x: mx + Math.cos(angle) * at,
        y: my + Math.sin(angle) * at + (maple ? 0 : 0.2),
        nx: Math.cos(way),
        ny: Math.sin(way),
        length: 0.1 + 0.16 * rng(),
        depth: 0.5 + 0.5 * rng(),
      });
    }
  }

  private spotOn(r: number, open: boolean, rng: () => number): void {
    for (let tries = 0; tries < 12; tries++) {
      const x = 0.15 + 0.7 * rng();
      const y = 0.15 + 0.75 * rng();
      if (this.depthAt(x, y) < 0.85) continue;
      this.spots.push({ x, y, r, open });
      return;
    }
  }

  /** Folds over the tip of a lobe, or a corner of the fan, mostly a little askew, so that it lies beside where it was. */
  private foldOver(index: number, rng: () => number): void {
    const lobe = this.lobes[index];
    const [mx, my] = this.middle;
    const maple = this.kind === 'momiji';
    const share = lerp(CFG.foldAt[0], CFG.foldAt[1], rng());
    let angle = lobe.angle + lobe.bend * share * share;
    let x = mx + Math.cos(angle) * lobe.reach * share;
    let y = my + Math.sin(angle) * lobe.reach * share;
    let turn = (rng() < 0.5 ? -1 : 1) * lerp(CFG.foldAskew[0], CFG.foldAskew[1], rng());
    if (!maple) {
      // The outer corner of the fan, or a piece of its rim beside it.
      const outer = Math.sign(wrap(lobe.angle - Math.PI / 2));
      angle = Math.PI / 2 + outer * (0.5 + 0.28 * rng());
      const reach = this.reachAt(angle) * (0.74 + 0.12 * rng());
      x = mx + Math.cos(angle) * reach;
      y = my + Math.sin(angle) * reach;
      turn = outer * (0.1 + 0.5 * rng());
    }
    this.folds.push({
      lobe: index,
      x,
      y,
      nx: Math.cos(angle + turn),
      ny: Math.sin(angle + turn),
      bow: (rng() - 0.5) * 2.4,
      front: rng() < CFG.foldFront,
    });
  }

  /** One point of the finished leaf, into `out`. */
  private paint(x: number, y: number): void {
    const { out, under, px } = this;
    out.fill(0);
    if (Math.hypot(x - 0.5, y - 0.5) > 0.56) return;
    let left = 1;
    for (const fold of this.folds) {
      const d = this.beyond(fold, x, y);
      if (d > -px && this.lobeAt(x, y) === fold.lobe) left = Math.min(left, 1 - smoothstep(d, -0.7 * px, 0.7 * px));
    }
    if (left > 0) this.blade(x, y, out);
    out[3] *= left;

    for (const fold of this.folds) {
      const d = this.beyond(fold, x, y);
      if (d > px || d < -0.3) continue;
      const fx = x - 2 * d * fold.nx;
      const fy = y - 2 * d * fold.ny;
      // What lies on the blade throws a soft shade on it, over and beside itself.
      const mine = this.lobeAt(fx, fy) === fold.lobe;
      under.fill(0);
      if (mine) this.blade(fx, fy, under);
      const over = under[3] * smoothstep(-d, -0.7 * px, 0.7 * px);
      const edge = 1 - smoothstep(-d, 0, 3.2 * px);
      if (fold.front) {
        const shade = Math.max(this.flapAt(fold, x + 2.2 * px, y + 2.6 * px), this.flapAt(fold, x - 1.6 * px, y + 1.6 * px) * 0.7) * (1 - over);
        const dim = 1 - 0.42 * shade;
        for (let i = 0; i < 3; i++) out[i] *= dim;
        // The other side of the blade: paler and duller; where it lies double less light comes through.
        const grey = under[0] * 0.3 + under[1] * 0.55 + under[2] * 0.15;
        const double = lerp(1.16, 0.9, out[3]) * (1 + 0.28 * edge);
        for (let i = 0; i < 3; i++) out[i] = lerp(out[i], (lerp(under[i], grey, 0.26) * 1.14 + 12) * double, over);
      } else {
        const double = (1 - 0.4 * over * out[3]) * (1 - 0.3 * edge * out[3]);
        for (let i = 0; i < 3; i++) out[i] = out[i] * double * out[3] + under[i] * 0.86 * over * (1 - out[3]);
        const cover = out[3] + over * (1 - out[3]);
        if (cover > 0) for (let i = 0; i < 3; i++) out[i] /= cover;
      }
      out[3] = Math.max(out[3], over);
    }
  }

  private flapAt(fold: Fold, x: number, y: number): number {
    const d = this.beyond(fold, x, y);
    if (d > 0) return 0;
    const fx = x - 2 * d * fold.nx;
    const fy = y - 2 * d * fold.ny;
    return this.lobeAt(fx, fy) === fold.lobe ? this.sourceAlpha(...this.straight(fx, fy)) : 0;
  }

  /** How far a point lies beyond a fold (under 0: on the side that has stayed). */
  private beyond(fold: Fold, x: number, y: number): number {
    const dx = x - fold.x;
    const dy = y - fold.y;
    const t = dx * fold.ny - dy * fold.nx;
    return dx * fold.nx + dy * fold.ny - fold.bow * t * t + (this.noiseAt(t * 24 + 3.7, fold.lobe * 5.3) - 0.5) * 0.008;
  }

  /** The flat, worn blade before anything of it was folded. */
  private blade(x: number, y: number, into: Float32Array): void {
    const { px } = this;
    let [sx, sy] = this.straight(x, y);
    const [mx, my] = this.middle;
    const index = this.lobeOf(sx, sy);
    const lobe = this.lobes[index];
    const stalk = index === this.lobes.length - 1;
    let shade = 1;
    let cover = 1;
    let dead = 0;
    let torn = 0;

    // Both sides of a tear are drawn apart: nothing of the blade is missing there.
    for (const t of this.tears) {
      if (t.lobe !== index && this.kind === 'momiji') continue;
      const rx = sx - t.x;
      const ry = sy - t.y;
      const s = (rx * t.dx + ry * t.dy) / t.length;
      if (s > 1 || s < -0.6) continue;
      const wide = t.gape * (1 - Math.max(s, 0));
      // It follows the veins, steps aside to the next one now and then, and frays on either side by itself.
      const wob = (this.noiseAt(s * 3.1 + t.lane, t.lane) - 0.5) * 0.3 * t.length * smoothstep(1 - s, 0, 0.5);
      const side = Math.sign(rx * -t.dy + ry * t.dx - wob);
      const fray = (this.noiseAt(s * t.length * 90 + t.lane, 9.1 + side * 4) - 0.35) * 0.007;
      const c = rx * -t.dy + ry * t.dx - wob;
      const off = Math.abs(c);
      if (off > 0.16) continue;
      const open = s > 0 ? Math.max(wide + fray * Math.min(wide / 0.006, 1), 0) : 0;
      if (off < open) cover *= smoothstep(off, open - px * 1.4, open);
      else torn = Math.max(torn, (1 - smoothstep(off - open, 0.5 * px, 3 * px)) * smoothstep(1.02 - s, 0, 0.1) * (s > 0 ? 1 : 0));
      const aside = Math.sign(c) * Math.min(wide, off) * Math.exp(-((off / 0.07) ** 2)) * (s > 0 ? 1 : 1 + s / 0.6);
      sx += t.dy * aside;
      sy -= t.dx * aside;
    }

    const ax = Math.cos(lobe.angle);
    const ay = Math.sin(lobe.angle);
    let along = ((sx - mx) * ax + (sy - my) * ay) / lobe.reach;
    const across = (sx - mx) * -ay + (sy - my) * ax;
    if (lobe.curl > 0 && along > 0.5) {
      // Rolled up at the tip: foreshortened, and darker the further it turns away.
      const over = along - 0.5;
      const went = over * over * 2.6 * lobe.curl;
      sx += ax * went * lobe.reach;
      sy += ay * went * lobe.reach;
      along += went;
      shade *= 1 - 0.62 * lobe.curl * smoothstep(over, 0.04, 0.42) + 0.14 * lobe.curl * smoothstep(over, 0, 0.06) * (1 - smoothstep(over, 0.06, 0.14));
    }
    if (lobe.broken < 1) {
      const ragged = (this.noiseAt(across * 60 + 11, index) - 0.5) * 0.1 + (this.noiseAt(across * 170, index + 7) - 0.5) * 0.05;
      const end = (lobe.broken + ragged - along) * lobe.reach + across * lobe.slant;
      cover *= smoothstep(end, -0.5 * px, 0.8 * px);
      torn = Math.max(torn, 1 - smoothstep(end, 1 * px, 4 * px));
      dead = Math.max(dead, 0.8 * (1 - smoothstep(end, 0, 0.05)));
    }
    if (cover <= 0) {
      into.fill(0);
      return;
    }
    this.sample(sx, sy, into);
    if (into[3] <= 0) return;

    const broad = this.noiseAt(sx * 5.3 + 2, sy * 5.3);
    const mid = this.grain(sx + 0.3, sy, 15);
    const fine = this.grain(sx, sy + 0.2, 46);
    const lum = (into[0] * 0.3 + into[1] * 0.55 + into[2] * 0.15) / 90;
    // Colour goes out of it unevenly.
    const faded = CFG.fades * smoothstep(broad * 0.75 + mid * 0.25, 0.48, 0.78);
    for (let i = 0; i < 3; i++) into[i] = lerp(into[i], FADED[i] * lerp(0.75, 1.15, lum * 0.5), faded) * lerp(0.84, 1.1, mid);

    // It dies back from the rim and the tips; the front is crooked, with a dark seam.
    const rim = stalk ? 0 : 1 - this.depthAt(sx, sy);
    dead = Math.max(dead, lobe.dead * smoothstep(along, 0.48, 0.98));
    const die = rim * CFG.deadRim + dead * 0.85 + (broad - 0.5) * 0.75 + (mid - 0.5) * 0.45 + (fine - 0.5) * 0.14;
    const brown = smoothstep(die, 0.56, 0.62);
    const seam = smoothstep(die, 0.46, 0.56) * (1 - brown);
    this.wither(into, brown * 0.92, lum, fine);
    for (let i = 0; i < 3; i++) into[i] = lerp(into[i], SOAKED[i], seam * 0.5);
    // Specks of mould in swarms.
    const mould = smoothstep(this.grain(sx, sy, 62), 0.66, 0.78) * smoothstep(this.noiseAt(sx * 6 + 9, sy * 6 + 4), 0.52, 0.72);
    for (let i = 0; i < 3; i++) into[i] = lerp(into[i], SOAKED[i], mould * 0.6);

    for (const spot of this.spots) {
      const dx = sx - spot.x;
      const dy = sy - spot.y;
      const near = Math.hypot(dx, dy) / spot.r;
      if (near > 3.4) continue;
      // Angular, for it stops at the veins; each side of it has died back by a width of its own.
      const d = near / (0.35 + 0.8 * this.grain(sx + spot.y, sy + spot.x, 0.55 / spot.r) + 0.5 * this.grain(sy - spot.x, sx + spot.y, 1.5 / spot.r));
      const soft = px / spot.r;
      const uneven = this.grain(sx - spot.y, sy, 0.5 / spot.r);
      if (spot.open) {
        cover *= smoothstep(d, 1 - soft, 1 + soft * 0.4);
        this.wither(into, (1 - smoothstep(d, 1, 1.15 + 0.9 * uneven)) * 0.8, 0.5, fine);
      } else {
        const dark = (1 - smoothstep(d, 0.55, 1.15)) * (0.55 + 0.35 * uneven);
        for (let i = 0; i < 3; i++) into[i] = lerp(into[i], SOAKED[i], dark);
      }
      const halo = (1 - smoothstep(d, 1, 2.6)) * 0.28 * uneven;
      for (let i = 0; i < 3; i++) into[i] = lerp(into[i], FADED[i] * 0.8, halo);
    }

    for (const crease of this.creases) {
      const rx = sx - crease.x;
      const ry = sy - crease.y;
      const t = rx * crease.ny - ry * crease.nx;
      const ends = 1 - smoothstep(Math.abs(t), crease.length * 0.4, crease.length);
      if (ends <= 0) continue;
      const d = (rx * crease.nx + ry * crease.ny + (this.noiseAt(t * 9 + crease.x * 50, 2.5) - 0.5) * 0.06) / px;
      if (Math.abs(d) < 9) shade *= 1 + crease.depth * ends * (0.24 * Math.exp(-((d - 1.6) ** 2) / 3) - 0.34 * Math.exp(-((d + 1.2) ** 2) / 5));
    }

    for (let i = 0; i < 3; i++) into[i] = lerp(into[i], SOAKED[i] * 1.15, torn * 0.7) * shade;
    into[3] *= cover;
  }

  private wither(into: Float32Array, share: number, lum: number, fine: number): void {
    if (share <= 0) return;
    for (let i = 0; i < 3; i++) into[i] = lerp(into[i], lerp(SOAKED[i], TAN[i], clamp(0.25 + 0.45 * lum + 0.5 * (fine - 0.5), 0, 1)), share);
  }

  /** Where a spot of the bent blade was on the clean painting. */
  private straight(x: number, y: number): [number, number] {
    const [mx, my] = this.middle;
    const dx = x + (this.noiseAt(x * 6 + 7, y * 6) - 0.5) * CFG.warp - mx;
    const dy = y + (this.noiseAt(x * 6, y * 6 + 13) - 0.5) * CFG.warp - my;
    const r = Math.hypot(dx, dy);
    const turn = -this.bendAt(Math.atan2(dy, dx)) * (r / 0.4) ** 2;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    AT[0] = mx + dx * c - dy * s;
    AT[1] = my + dx * s + dy * c;
    return AT;
  }

  /** How far the blade is bent aside in this direction. */
  private bendAt(angle: number): number {
    const at = (wrapUp(angle) / TAU) * RAYS;
    const i = Math.floor(at);
    return lerp(this.bends[i % RAYS], this.bends[(i + 1) % RAYS], at - i);
  }

  /** From lobe to lobe without a step. */
  private layBends(): void {
    for (let i = 0; i < RAYS; i++) {
      let sum = 0;
      let weight = 0;
      for (const lobe of this.lobes) {
        const off = wrap((i / RAYS) * TAU - lobe.angle) / 0.34;
        const w = Math.exp(-off * off) + 1e-6;
        sum += lobe.bend * w;
        weight += w;
      }
      this.bends[i] = sum / weight;
    }
  }

  private lobeAt(x: number, y: number): number {
    const [sx, sy] = this.straight(x, y);
    return this.lobeOf(sx, sy);
  }

  private lobeOf(sx: number, sy: number): number {
    const [mx, my] = this.middle;
    const angle = Math.atan2(sy - my, sx - mx);
    const { lobes } = this;
    for (let i = 0; i < lobes.length; i++) if (wrap(angle - lobes[i].from) >= 0 && wrap(angle - lobes[i].to) < 0 && Math.abs(wrap(angle - lobes[i].angle)) < 1.3) return i;
    return lobes.length - 1;
  }

  /** Finds lobes by how far the painting reaches in every direction; the stalk, which hangs down, comes last. */
  private findLobes(rng: () => number): void {
    const plain = { bend: 0, broken: 2, slant: 0, curl: 0, dead: 0 };
    const down = -Math.PI / 2;
    const reach = Array.from({ length: RAYS }, (_, i) => this.reachAt((i / RAYS) * TAU));
    const found: number[] = [];
    if (this.kind === 'momiji') {
      for (let i = 0; i < RAYS; i++) {
        if (Math.abs(wrap((i / RAYS) * TAU - down)) < 0.45 || reach[i] < 0.1) continue;
        let top = true;
        for (let k = -14; k <= 14 && top; k++) {
          const other = reach[(i + k + RAYS) % RAYS];
          top = other < reach[i] || (other === reach[i] && k >= 0);
        }
        if (top) found.push((i / RAYS) * TAU);
      }
      // From the stalk round, so that neighbours follow each other.
      found.sort((a, b) => wrapUp(a - down) - wrapUp(b - down));
    } else {
      found.push(Math.PI / 2 - 0.45, Math.PI / 2 + 0.45);
    }
    const ends = this.kind === 'momiji' ? 0.3 : 0.6;
    found.forEach((angle, i) => {
      const before = i > 0 ? this.bayBetween(reach, found[i - 1], angle) : down + ends;
      const after = i < found.length - 1 ? this.bayBetween(reach, angle, found[i + 1]) : down + TAU - ends;
      this.lobes.push({ ...plain, angle, reach: Math.max(reach[Math.round((wrapUp(angle) / TAU) * RAYS) % RAYS], 0.1), from: before, to: after });
    });
    this.lobes.push({ ...plain, angle: down, reach: 0.36, from: down - ends, to: down + ends });
    // The stalk has lost some of its length as well.
    if (rng() < 0.6) this.lobes[this.lobes.length - 1].broken = 0.45 + 0.4 * rng();
  }

  /** The direction between two lobes in which the blade reaches least. */
  private bayBetween(reach: readonly number[], a: number, b: number): number {
    if (this.kind === 'ginkgo') return (a + b) / 2;
    const way = wrapUp(b - a);
    let best = a + way / 2;
    let least = Infinity;
    for (let t = 0.2; t <= 0.8; t += 0.02) {
      const r = reach[Math.floor((wrapUp(a + way * t) / TAU) * RAYS) % RAYS];
      if (r >= least) continue;
      least = r;
      best = a + way * t;
    }
    return best;
  }

  private reachAt(angle: number): number {
    const [mx, my] = this.middle;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let r = 0.6; r > 0; r -= this.px) if (this.sourceAlpha(mx + c * r, my + s * r) > 0.5) return r;
    return 0;
  }

  private sourceAlpha(x: number, y: number): number {
    const col = Math.floor(x * this.size);
    const row = Math.floor(y * this.size);
    if (col < 0 || row < 0 || col >= this.size || row >= this.size) return 0;
    return this.source[(row * this.size + col) * 4 + 3] / 255;
  }

  private sample(x: number, y: number, into: Float32Array): void {
    const { size, source } = this;
    const u = clamp(x * size - 0.5, 0, size - 1.001);
    const v = clamp(y * size - 0.5, 0, size - 1.001);
    const col = Math.floor(u);
    const row = Math.floor(v);
    const fu = u - col;
    const fv = v - row;
    const at = (row * size + col) * 4;
    const up = size * 4;
    for (let i = 0; i < 4; i++) {
      into[i] = lerp(lerp(source[at + i], source[at + 4 + i], fu), lerp(source[at + up + i], source[at + up + 4 + i], fu), fv);
    }
    into[3] /= 255;
  }

  private depthAt(x: number, y: number): number {
    const half = this.size / 2;
    const u = clamp(x * half - 0.5, 0, half - 1.001);
    const v = clamp(y * half - 0.5, 0, half - 1.001);
    const col = Math.floor(u);
    const at = Math.floor(v) * half + col;
    const { depth } = this;
    const fu = u - col;
    return lerp(lerp(depth[at], depth[at + 1], fu), lerp(depth[at + half], depth[at + half + 1], fu), v - Math.floor(v));
  }

  /** At half size: the share of blade within `rimWide` of every spot, in a square, one axis after the other. */
  private measureDepth(): Float32Array {
    const half = this.size / 2;
    const reach = Math.max(Math.round(CFG.rimWide * half), 1);
    const wide = new Float32Array(half * half);
    const both = new Float32Array(half * half);
    for (let row = 0; row < half; row++) {
      for (let col = 0; col < half; col++) {
        let sum = 0;
        for (let k = -reach; k <= reach; k++) {
          const at = col + k;
          if (at >= 0 && at < half) sum += this.source[(row * 2 * this.size + at * 2) * 4 + 3];
        }
        wide[row * half + col] = sum / (255 * (2 * reach + 1));
      }
    }
    for (let row = 0; row < half; row++) {
      for (let col = 0; col < half; col++) {
        let sum = 0;
        for (let k = -reach; k <= reach; k++) {
          const at = row + k;
          if (at >= 0 && at < half) sum += wide[at * half + col];
        }
        both[row * half + col] = sum / (2 * reach + 1);
      }
    }
    return both;
  }

  private meanColour(): number[] {
    const sum = [0, 0, 0, 1];
    for (let at = 0; at < this.source.length; at += 16) {
      const a = this.source[at + 3];
      for (let i = 0; i < 3; i++) sum[i] += this.source[at + i] * a;
      sum[3] += a;
    }
    return [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]];
  }

  /** Noise with so many grains across the leaf that shows no grid: two layers, each turned its own way. */
  private grain(x: number, y: number, scale: number): number {
    const a = this.noiseAt((x * 0.8 - y * 0.6) * scale + 4.2, (x * 0.6 + y * 0.8) * scale);
    const b = this.noiseAt((x * 0.385 + y * 0.923) * scale * 1.37, (y * 0.385 - x * 0.923) * scale * 1.37 + 8.6);
    return (a + b) * 0.5;
  }

  /** This leaf's own noise (0..1), smooth, one cell wide per unit. */
  private noiseAt(x: number, y: number): number {
    const col = Math.floor(x);
    const row = Math.floor(y);
    const fx = x - col;
    const fy = y - row;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const a = col & (CELLS - 1);
    const b = (col + 1) & (CELLS - 1);
    const c = (row & (CELLS - 1)) * CELLS;
    const d = ((row + 1) & (CELLS - 1)) * CELLS;
    const { noise } = this;
    return lerp(lerp(noise[c + a], noise[c + b], u), lerp(noise[d + a], noise[d + b], u), v);
  }
}

const AT: [number, number] = [0, 0];

const wrapUp = (angle: number): number => ((angle % TAU) + TAU) % TAU;
/** The same direction, as -π..π. */
const wrap = (angle: number): number => wrapUp(angle + Math.PI) - Math.PI;

const direction = (way: number): { dx: number; dy: number } => ({ dx: Math.cos(way), dy: Math.sin(way) });
