import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { dirtOn } from './PaneWater';
import { join, packedCrust, shapeOf, type SnowShape } from './windowSnowShape';

const SNOW = POND_CONFIG.glass.winter.snow;
const { brush: BRUSH, fresh: FRESH, crust: CRUST } = SNOW;

/** Deepest that is kept, inside the snow and outside it (mm). */
const DEEP = 30;
/** How far beside a lane its torn edge is still kept (mm). */
const REACH = 11;
/** Seconds between two rounds in which snow sinks together, freezes to the glass and melts off it. */
const ROUND = 0.25;
/** In each of them stirred snow that stands too steep gives way so many times: it slides within a moment. */
const GIVES_WAY = 6;
/** What `broken` is for loose snow; torn edges of packed snow are 1. */
const LOOSE = 0.5;
/** And for loose snow that has been pushed together, or has run out into a mound: its crest is rough, but it has no holes. */
const HEAPED = 0.22;
/** How far into a torn edge (mm) the snow that has come to rest against it closes its cracks. */
const PRESSED = 2;
/** How firm snow is: lumps that have just come to rest, flakes that have fallen there (and lumps that have frozen together since), what the wind has packed. */
const LOOSE_SNOW = 0;
const LAIN_SNOW = 1;
export const PACKED_SNOW = 2;
/** Holes in a heap up to this wide do not end the drift (cells): they close by themselves. */
const HOLE = 8;
/** Nor do gaps between its columns up to this wide on each side (cells). */
const SLIT = 4;
/** How fast they close (mm/s). */
const CLOSES = 2.4;
/** How fast distances deep inside follow the edge (mm/s). */
const EASES = 9;
/** Seconds that stirred snow is left to slump before it slides from one column to the next. */
const SLUMPS_SEC = 1.2;
/** Half the width over which a flake raises the drift (mm). */
const SPREAD = 1.5;
/** Seconds for which snow that has been stirred up goes on sinking together. */
const AWAKE = 600;
/** From here on (mm) it no longer matters how far outside the snow a place is: the picture sets out from there. */
const FAR = 4;
/** And from here on it only comes nearer where there is snow beside it. */
const NEARS = -2.5;
/** A lane through the drift opens upward: by so much for each mm, up to so far above the fingertip (mm). */
const FUNNEL = 0.42;
const FUNNEL_REACH = 5;
/** Of snow that has nothing under it, so much crumbles from below at each look (cells). */
const CRUMBLES = 2;

const { clamp, lerp } = THREE.MathUtils;
const half = THREE.DataUtils.toHalfFloat;

/** Distance from an edge that grows into `DEEP` where it is no longer kept: no step is seen there. */
const easeOut = (d: number): number => (d > 4 ? Math.min(d + (d - 4) ** 2 * 0.4, DEEP) : d);

/**
 * All the snow on the window. A grid keeps how deep (mm) each of its cells lies in the snow, below 0
 * how far outside: drift, crust, heaps and lanes are one mass, drawn as it is kept.
 *
 * - The drift on the sill rises where flakes come down (`raise()`), and only there. Bumps even out,
 *   what stands too steep slides down (`even()`): snow only moves, none of it goes away.
 * - What sticks to the frame's sides and under its upper edge is a thin crust that the wind packs on
 *   while it snows (`pack()`).
 * - Fingers take snow off (`brush()`), and what falls is added where it comes to rest (`pile()`).
 * - Snow has weight: what nothing holds up any more comes down (`weigh()`), from below, bit by bit.
 *
 * What is drawn follows in its own time (`glide()`): snow gathers, sinks together and closes gaps before
 * one's eyes, however large the steps are in which that is worked out. Only what is taken away is gone at once.
 *
 * Millimetres on a phone, from the top left corner. Allocates nothing except in `resize()`.
 */
export class SnowField {
  /** r: depth, g: how broken it is, b: snow smeared over the glass (0..1), a: depth before a piece came off here. Its first row is the top. */
  public readonly texture = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);

  public cols = 1;
  public rows = 1;
  public width = 1;
  public height = 1;
  public readonly cell: number = BRUSH.cell;
  /** mm the wind has packed onto the crust since winter began. */
  public packedOn = 0;

  private shape: SnowShape = shapeOf(1, 2, 0);
  private depth = new Float32Array(1);
  /** 0 smooth .. `LOOSE` lumps that have just come to rest .. 1 the torn edge of packed snow, and glass a finger has cleared. */
  private broken = new Float32Array(1);
  private film = new Float32Array(1);
  private was = new Float32Array(1);
  /** `LOOSE_SNOW`, `LAIN_SNOW` or `PACKED_SNOW`: how firm it is. */
  private firm = new Uint8Array(1);
  /** 1: a finger has cleared it, or a piece has come off. */
  private cleared = new Uint8Array(1);
  private hold = new Float32Array(1);
  private queue = new Int32Array(1);
  private pixels = new Uint16Array(4);
  /** What is drawn of `depth` and `broken`. */
  private seen = new Float32Array(1);
  private seenBroken = new Float32Array(1);
  private gliding = false;
  /** Seconds since it last followed, and the first and last cell to look at. */
  private glided = 0;
  private glideFrom = Infinity;
  private glideTo = -1;
  /** Height of the drift on the sill in each column (mm), and how much each will change. */
  private level = new Float32Array(1);
  private change = new Float32Array(1);
  /** How high it stood before it was stirred up. */
  private stood = new Float32Array(1);
  /** How far the crust reaches in from the left and the right, and down (mm). */
  private left = new Float32Array(1);
  private right = new Float32Array(1);
  private lintel = new Float32Array(1);
  private levelled = false;
  private changed = false;
  private awake = 0;
  private round = 0;
  private warned = false;

  constructor() {
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
  }

  /** A new pane. `keeps`: the snow stays as it was, stretched to the new size. */
  public resize(width: number, height: number, lee: number, keeps: boolean): void {
    const old = keeps ? { level: this.levels(), shape: this.shape, width: this.width, height: this.height } : null;
    // How much less than the crust was there on the left, on the right and under the upper frame.
    const samples = 200;
    const lost = [new Float32Array(samples), new Float32Array(samples), new Float32Array(samples)];
    if (old) {
      for (let k = 0; k < samples; k++) {
        const x = ((k + 0.5) / samples) * old.width;
        const y = ((k + 0.5) / samples) * old.height;
        lost[0][k] = Math.min(this.depthAt(0.8, y) - packedCrust(old.shape.left(y), this.packedOn) + 0.8, 0);
        lost[1][k] = Math.min(this.depthAt(old.width - 0.8, y) - packedCrust(old.shape.right(y), this.packedOn) + 0.8, 0);
        lost[2][k] = Math.min(this.depthAt(x, 0.6) - packedCrust(old.shape.lintel(x), this.packedOn) + 0.6, 0);
      }
    }

    this.width = width;
    this.height = height;
    this.shape = shapeOf(width, height, lee);
    const cols = (this.cols = Math.ceil(width / this.cell));
    const rows = (this.rows = Math.ceil(height / this.cell));
    const count = cols * rows;
    this.depth = new Float32Array(count);
    this.broken = new Float32Array(count);
    this.film = new Float32Array(count);
    this.was = new Float32Array(count);
    this.firm = new Uint8Array(count);
    this.cleared = new Uint8Array(count);
    this.hold = new Float32Array(count);
    this.queue = new Int32Array(count);
    this.pixels = new Uint16Array(count * 4);
    this.level = new Float32Array(cols);
    this.change = new Float32Array(cols);
    this.stood = new Float32Array(cols);
    this.seen = new Float32Array(count);
    this.seenBroken = new Float32Array(count);
    this.left = Float32Array.from({ length: rows }, (_, row) => this.shape.left((row + 0.5) * this.cell));
    this.right = Float32Array.from({ length: rows }, (_, row) => this.shape.right((row + 0.5) * this.cell));
    this.lintel = Float32Array.from({ length: cols }, (_, col) => this.shape.lintel((col + 0.5) * this.cell));
    this.texture.dispose();
    this.texture.image = { data: this.pixels, width: cols, height: rows };

    if (!old) {
      this.begin();
      return;
    }
    const grown = this.shape.sill / old.shape.sill;
    const last = old.level.length - 1;
    this.lay(
      // (`lay()` also asks for places just outside the pane.)
      (x) => Math.min(old.level[clamp(Math.floor((x / width) * old.level.length), 0, last)] * grown, height * 0.7),
      (which, at) => lost[which][Math.min(Math.floor(at * samples), samples - 1)],
    );
  }

  /** Winter begins: snow lies as the wind has left it. */
  public begin(): void {
    this.packedOn = 0;
    this.lay(
      (x) => this.shape.sill * this.shape.drift(x),
      () => 0,
    );
  }

  /** `height`: of the drift; `lost`: what is missing of the crust (mm; 0 left, 1 right, 2 above, and how far along: 0..1). */
  private lay(height: (x: number) => number, lost: (which: number, at: number) => number): void {
    const { cols, rows, cell, width } = this;
    this.broken.fill(0);
    this.film.fill(0);
    this.was.fill(-DEEP);
    this.firm.fill(PACKED_SNOW);
    this.cleared.fill(0);
    for (let col = 0; col < cols; col++) {
      const x = (col + 0.5) * cell;
      const drift = Math.max(height(x), 0);
      this.level[col] = drift;
      const steep = (height(x + 1) - height(x - 1)) / 2;
      const flat = 1 / Math.sqrt(1 + steep * steep);
      const above = packedCrust(this.lintel[col], this.packedOn) + lost(2, x / width);
      for (let row = 0; row < rows; row++) {
        const y = (row + 0.5) * cell;
        const at = y / this.height;
        const sides = Math.max(packedCrust(this.left[row], this.packedOn) + lost(0, at) - x, packedCrust(this.right[row], this.packedOn) + lost(1, at) - (width - x));
        // Bare glass stays bare: only snow fills its corners up.
        const sill = (drift - (this.height - y)) * flat;
        this.depth[row * cols + col] = clamp(join(drift > 0.3 ? sill : Math.min(sill, -0.3), join(sides, above - y)), -DEEP, DEEP);
      }
    }
    for (let i = 0; i < this.depth.length; i++) {
      this.send(i);
      this.show(i, this.depth[i], this.broken[i]);
    }
    this.stood.set(this.level);
    this.gliding = false;
    this.glideFrom = Infinity;
    this.glideTo = -1;
    this.levelled = true;
    this.awake = 0;
  }

  /** A cell has changed: the picture follows (`glide()`). */
  private send(i: number): void {
    if (Number.isNaN(this.depth[i])) this.clearLost(i);
    this.pixels[i * 4 + 2] = half(this.film[i]);
    this.pixels[i * 4 + 3] = half(this.was[i]);
    this.changed = this.gliding = true;
    if (i < this.glideFrom) this.glideFrom = i;
    if (i > this.glideTo) this.glideTo = i;
  }

  private show(i: number, depth: number, broken: number): void {
    this.seen[i] = depth;
    this.seenBroken[i] = broken;
    this.pixels[i * 4] = half(clamp(depth, -DEEP, DEEP));
    this.pixels[i * 4 + 1] = half(broken);
  }

  /** Snow has been taken away here: that is seen at once. */
  private cut(i: number): void {
    this.send(i);
    this.show(i, Math.min(this.seen[i], this.depth[i]), Math.max(this.seenBroken[i], this.broken[i]));
  }

  /**
   * The picture follows what has come to lie, sunk in or closed. All cells change at the same speed, so
   * that the edge of the snow moves on as it is. (By shares of the way it would get flatter as it goes,
   * and its bumps would show as crumbs that hover in the air before the snow arrives.)
   * And snow grows out of snow: a cell of a heap comes no nearer to being snow than the ones beside it
   * have, or the heap would appear as hooks and scraps that meet later.
   */
  private glide(dt: number): void {
    if (!this.gliding) return;
    // In quiet snowfall it creeps: a few looks a second are enough.
    this.glided += dt;
    if (this.awake <= 0 && this.glided < 0.07) return;
    dt = Math.min(this.glided, 0.1);
    this.glided = 0;
    this.gliding = false;
    const { glideFrom, glideTo } = this;
    this.glideFrom = Infinity;
    this.glideTo = -1;
    const { cols, depth, broken, seen, seenBroken } = this;
    const step = BRUSH.grows * dt;
    const smooths = 1 - Math.exp(-dt / BRUSH.smoothsSec);
    // On bare glass nobody sees it.
    const melts = 1 - Math.exp(-dt / 0.05);
    const lands = 1 - Math.exp(-dt * 9);
    for (let i = glideFrom; i <= glideTo; i++) {
      const more = depth[i] - seen[i];
      const rougher = broken[i] - seenBroken[i];
      if (more === 0 && rougher === 0) continue;
      // Far outside there is nothing to see.
      const from = Math.max(seen[i], Math.min(depth[i], -FAR));
      const left = depth[i] - from;
      const goes = Math.sign(left) * Math.min(step, Math.abs(left) * lands + 0.004);
      let next = Math.abs(left) < 0.01 ? depth[i] : from + goes;
      if (goes > 0 && next > NEARS && next < 0.6 && broken[i] === HEAPED) {
        const col = i % cols;
        let most = Math.max(seen[i - cols] ?? -9, seen[i + cols] ?? 9);
        if (col > 0) most = Math.max(most, seen[i - 1], seen[i - 1 + cols] ?? 9);
        if (col < cols - 1) most = Math.max(most, seen[i + 1], seen[i + 1 + cols] ?? 9);
        next = Math.min(next, Math.max(most - this.cell * 0.6, from, NEARS));
      }
      const smoother = Math.abs(rougher) < 0.004 ? broken[i] : seenBroken[i] + rougher * (seen[i] < 0 ? melts : smooths);
      // (One that waits for its neighbours is looked at again as long as any of them moves.)
      this.glideFrom = Math.min(this.glideFrom, i);
      this.glideTo = i;
      if (next === seen[i] && smoother === seenBroken[i]) continue;
      this.show(i, next, smoother);
      this.changed = this.gliding = true;
    }
  }

  /**
   * Only the safety net: a depth that is no number would spread from cell to cell and turn the window
   * black. If this warns in the console, find the cause.
   */
  private clearLost(i: number): void {
    if (!this.warned) console.warn('Snow on the window: a depth is not a number. Its cell is bare glass now.');
    this.warned = true;
    this.depth[i] = -DEEP;
  }

  // ---- What lies where -------------------------------------------------------------------------

  /** How deep a point lies in the snow (mm; below 0 outside it). */
  public depthAt(x: number, y: number): number {
    const { cols, depth } = this;
    const u = clamp(x / this.cell - 0.5, 0, cols - 1.001);
    const v = clamp(y / this.cell - 0.5, 0, this.rows - 1.001);
    const col = Math.floor(u);
    const row = Math.floor(v);
    const i = row * cols + col;
    const fu = u - col;
    return lerp(lerp(depth[i], depth[i + 1], fu), lerp(depth[i + cols], depth[i + cols + 1], fu), v - row);
  }

  private indexAt(x: number, y: number): number {
    const col = clamp(Math.floor(x / this.cell), 0, this.cols - 1);
    const row = clamp(Math.floor(y / this.cell), 0, this.rows - 1);
    return row * this.cols + col;
  }

  /** The cell a point lies in: a quick look whether there can be snow near it. */
  public near(x: number, y: number): number {
    return this.depth[this.indexAt(x, y)];
  }

  /** Has a finger cleared this point, or a piece come off here? */
  public isBare(x: number, y: number): boolean {
    return this.cleared[this.indexAt(x, y)] === 1;
  }

  /** Is there crushed snow on the glass at this point? */
  public isSmeared(x: number, y: number): boolean {
    return this.film[this.indexAt(x, y)] > 0;
  }

  /** How high the drift on the sill stands in each column. */
  private levels(): Float32Array {
    const { cols, level } = this;
    if (this.levelled) return level;
    this.levelled = true;
    for (let col = 0; col < cols; col++) level[col] = this.measure(col, level[col]);
    this.bridge();
    return level;
  }

  /** Slits between lumps, `SLIT` cells wide at most, are no valleys: the drift goes on over them. (Otherwise each is an edge down to the sill.) */
  private bridge(): void {
    const { cols, level, change: high } = this;
    for (let col = 0; col < cols; col++) {
      let left = level[col];
      let right = level[col];
      for (let k = 1; k <= SLIT; k++) {
        left = Math.max(left, level[Math.max(col - k, 0)]);
        right = Math.max(right, level[Math.min(col + k, cols - 1)]);
      }
      high[col] = Math.min(left, right);
    }
    level.set(high);
  }

  /** After fingers and falling snow: up to where the snow stands without a gap. What is stuck to the frame above the drift is no part of it. */
  private measure(col: number, before: number): number {
    const { cols, rows, cell, depth, firm, height } = this;
    const lowest = (rows - 1) * cols + col;
    let i = -1;
    let row = rows;
    let holes = 0;
    for (let up = rows - 1; up >= 0 && holes <= HOLE; up--) {
      const at = up * cols + col;
      if (depth[at] <= 0) {
        holes++;
        continue;
      }
      if (firm[at] === PACKED_SNOW && height - (up + 0.5) * cell > before + 0.6) {
        if (holes === 0) return before;
        break;
      }
      holes = 0;
      i = at;
      row = up;
    }
    if (i < 0) return clamp(height - (rows - 0.5) * cell + depth[lowest], 0, height);
    const step = row > 0 ? Math.max(depth[i] - depth[i - cols], 1e-3) : 1;
    return Math.min(height - (row + 0.5) * cell + (depth[i] / step) * cell, height);
  }

  /** Height of the drift on the sill (mm). */
  public driftAt(x: number): number {
    const level = this.levels();
    const u = clamp(x / this.cell - 0.5, 0, this.cols - 1.001);
    const col = Math.floor(u);
    return lerp(level[col], level[col + 1], u - col);
  }

  /** Mean height of the drift (mm). */
  public get mean(): number {
    const level = this.levels();
    let sum = 0;
    for (let col = 0; col < level.length; col++) sum += level[col];
    return sum / level.length;
  }

  // ---- Snow that falls -------------------------------------------------------------------------

  /**
   * Where the wind carries a flake to: anywhere, but rather into a hollow than onto a crest, and
   * rather to where the drift climbs in this wind. Waves and slope get higher with the drift, but
   * ever more slowly.
   */
  public placeOf(dice: () => number): number {
    const { shape, width } = this;
    const mean = this.mean;
    const shaped = shape.sill * (1 + FRESH.shapes * (1 - Math.exp(-Math.max(mean - shape.sill, 0) / FRESH.shapesOver)));
    let x = 0;
    for (let k = 0; k < 6; k++) {
      x = dice() * width;
      const lacks = mean + (shape.drift(x) - 1) * shaped - this.driftAt(x);
      if (dice() < clamp(FRESH.lands + lacks * FRESH.fills, 0.3, 1)) break;
    }
    return x;
  }

  /** A flake comes down here: on steep ground it rolls on into the next hollow. Returns where it comes to rest. */
  public restingPlace(x: number): number {
    const step = 1.5;
    let at = clamp(x, 0.3, this.width - 0.3);
    for (let k = 0; k < 14; k++) {
      const here = this.driftAt(at);
      const toLeft = at > step ? here - this.driftAt(at - step) : 0;
      const toRight = at < this.width - step ? here - this.driftAt(at + step) : 0;
      if (Math.max(toLeft, toRight) < FRESH.rolls * step) break;
      at += toLeft > toRight ? -step : step;
    }
    return at;
  }

  /** Snow (mm²) comes to rest on the drift, spread over `spread` mm to each side. */
  public raise(x: number, area: number, spread = SPREAD): void {
    const { cols, cell } = this;
    const from = Math.max(Math.ceil((x - spread) / cell - 0.5), 0);
    const to = Math.min(Math.floor((x + spread) / cell - 0.5), cols - 1);
    const weight = (col: number): number => Math.max(1 - (((col + 0.5) * cell - x) / spread) ** 2, 0) ** 2;
    let sum = 0;
    for (let col = from; col <= to; col++) sum += weight(col);
    if (sum <= 0) return;
    for (let col = from; col <= to; col++) this.lift(col, (area * weight(col)) / (sum * cell));
  }

  /**
   * Snow (mm²) that a finger pushes along bulges up in front of it: a low mound that begins beside it (`x`)
   * and runs out over `wide` mm to the side it is pushed to (`toward`: -1 left, 1 right). Returns whether there is room.
   */
  public heap(x: number, toward: number, area: number, wide: number): boolean {
    const { cols, cell } = this;
    const near = x / cell - 0.5;
    const far = near + (toward * wide) / cell;
    const from = Math.max(Math.ceil(Math.min(near, far)), 0);
    const to = Math.min(Math.floor(Math.max(near, far)), cols - 1);
    if (to - from < 2) return false;
    const weight = (col: number): number => {
      const u = Math.abs((col - near) / (far - near));
      return (0.06 + u) * Math.max(1 - u, 0) ** 1.7;
    };
    let sum = 0;
    for (let col = from; col <= to; col++) sum += weight(col);
    if (sum <= 0) return false;
    for (let col = from; col <= to; col++) {
      this.lift(col, (area * weight(col)) / (sum * cell), true);
      // It covers the cracks of the brim.
      const row = Math.floor((this.height - this.level[col]) / cell);
      for (let k = 0; k < 6; k++) this.heal((row + k) * cols + col, 0.5, HEAPED);
    }
    this.awake = Math.max(this.awake, AWAKE - SLUMPS_SEC);
    return true;
  }

  /** Loose snow (mm²) comes to rest on the drift, and spreads `spread` mm to each side. */
  public strew(x: number, area: number, spread: number): void {
    const { cols, cell } = this;
    const from = Math.max(Math.ceil((x - spread) / cell - 0.5), 0);
    const to = Math.min(Math.floor((x + spread) / cell - 0.5), cols - 1);
    const weight = (col: number): number => Math.max(1 - (((col + 0.5) * cell - x) / spread) ** 2, 0);
    let sum = 0;
    for (let col = from; col <= to; col++) sum += weight(col);
    if (sum <= 0) return;
    for (let col = from; col <= to; col++) this.lift(col, (area * weight(col)) / (sum * cell), true);
    this.awake = Math.max(this.awake, AWAKE - SLUMPS_SEC);
  }

  /** Did this point belong to the drift on the sill before it was stirred up? */
  public wasDrift(x: number, y: number): boolean {
    return this.height - y <= this.stood[clamp(Math.floor(x / this.cell), 0, this.cols - 1)] + 0.3;
  }

  /** The drift gets higher (or lower) by this much in one column (mm). `isBroken`: by snow that has been stirred up. */
  private lift(col: number, by: number, isBroken = false): void {
    const { cols, rows, cell, depth, broken, film, firm, cleared, height } = this;
    const level = this.levels();
    const before = level[col];
    const after = clamp(before + by, 0, height);
    if (after === before) return;
    level[col] = after;
    const surface = height - Math.max(before, after);
    const first = clamp(Math.floor(surface / cell) - 3, 0, rows - 1);
    const last = clamp(Math.ceil((height - Math.min(before, after)) / cell) + 3, 0, rows - 1);
    const under = clamp(Math.floor((height - before) / cell + 0.5), 1, rows - 1) * cols + col;
    const isLoose = isBroken || firm[under] === LOOSE_SNOW;
    for (let row = first; row <= last; row++) {
      const i = row * cols + col;
      const was = depth[i];
      const above = (row + 0.5) * cell - (height - after);
      const now = by > 0 ? Math.max(was, above) : Math.min(was, above);
      if (now === was) continue;
      depth[i] = now;
      if (was <= 0 && now > 0) {
        // It is as rough and as loose as the snow it comes to lie on, or a little less.
        firm[i] = isLoose ? LOOSE_SNOW : LAIN_SNOW;
        cleared[i] = 0;
        film[i] = 0;
        broken[i] = isBroken ? HEAPED : Math.min(broken[under], LOOSE) * 0.9;
      } else if (isBroken && now > NEARS && broken[i] > HEAPED) {
        // The glass a finger has brushed is as torn as the edges round it: a heap that grows over it is not.
        broken[i] = HEAPED;
      }
      this.send(i);
    }
  }

  /** Bumps sink in, and what stands too steep slides down: from one column to the next, so that nothing is lost. */
  private even(time: number, onlyLoose: boolean): void {
    const { cols, cell, change, firm, height, rows } = this;
    const level = this.levels();
    // What has just been stirred also rounds off: no needle of loose snow stays up.
    const flows = onlyLoose ? 0.05 : Math.min((FRESH.evens * time) / (cell * cell), 0.24);
    change.fill(0);
    for (let col = 0; col < cols - 1; col++) {
      const step = level[col] - level[col + 1];
      const high = Math.max(level[col], level[col + 1]);
      if (high < 0.05) continue;
      const row = clamp(Math.floor((height - high + 1) / cell), 0, rows - 1);
      const firmness = firm[row * cols + col + (step > 0 ? 0 : 1)];
      if (onlyLoose && firmness !== LOOSE_SNOW) continue;
      const stands = FRESH.stands[firmness] * cell;
      const slides = Math.max(Math.abs(step) - stands, 0) * 0.2;
      const moves = Math.sign(step) * Math.min(Math.abs(step) * flows + slides, Math.abs(step) * 0.24, high);
      change[col] -= moves;
      change[col + 1] += moves;
    }
    for (let col = 0; col < cols; col++) if (Math.abs(change[col]) > 2e-4) this.lift(col, change[col]);
  }

  /** Below its crest the drift is one solid mass: what is left of holes and slits in it closes, `by` mm at most. */
  private close(by: number): void {
    const { cols, rows, cell, depth, firm, film, broken, cleared, height } = this;
    const level = this.levels();
    for (let row = this.crestRow(0); row < rows; row++) {
      const h = height - (row + 0.5) * cell;
      for (let col = 0; col < cols; col++) {
        const i = row * cols + col;
        const was = depth[i];
        if (was > 0 || level[col] <= h) continue;
        depth[i] = Math.min(Math.max(was, -1) + by, level[col] - h);
        if (depth[i] > 0) {
          firm[i] = LOOSE_SNOW;
          cleared[i] = 0;
          film[i] = 0;
          broken[i] = LOOSE;
        }
        this.send(i);
      }
    }
  }

  /** The row `above` mm over the highest crest. */
  private crestRow(above: number): number {
    const level = this.levels();
    let highest = 0;
    for (let col = 0; col < level.length; col++) highest = Math.max(highest, level[col]);
    return clamp(Math.floor((this.height - highest - above) / this.cell), 0, this.rows - 1);
  }

  /**
   * Edges have moved: how far each spot of the drift and of the air above it lies from the nearest one
   * is worked out anew (fast sweeping), or its shading would show each column by itself. Deep inside
   * that changes `by` mm at most, so that no light jumps.
   */
  private measureOut(by: number): void {
    const { cols, rows, cell, depth, broken, hold: far } = this;
    const top = this.crestRow(6);
    for (let row = top; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = row * cols + col;
        const here = depth[i];
        const across = Math.min(col > 0 ? this.edgeTo(here, depth[i - 1]) : 99, col < cols - 1 ? this.edgeTo(here, depth[i + 1]) : 99);
        const down = Math.min(row > 0 ? this.edgeTo(here, depth[i - cols]) : 99, row < rows - 1 ? this.edgeTo(here, depth[i + cols]) : 99);
        far[i] = Math.min(across, down) === 99 ? 99 : (across * down) / Math.max(Math.hypot(across, down), 1e-6);
      }
    }
    for (let sweep = 0; sweep < 4; sweep++) {
      const right = sweep === 0 || sweep === 3 ? 1 : -1;
      const below = sweep < 2 ? 1 : -1;
      for (let n = 0; n < rows - top; n++) {
        const row = below > 0 ? top + n : rows - 1 - n;
        for (let k = 0; k < cols; k++) {
          const col = right > 0 ? k : cols - 1 - k;
          const i = row * cols + col;
          const a = Math.min(col > 0 ? far[i - 1] : 99, col < cols - 1 ? far[i + 1] : 99);
          const b = Math.min(row > top ? far[i - cols] : 99, row < rows - 1 ? far[i + cols] : 99);
          const apart = Math.abs(a - b);
          const found = apart >= cell ? Math.min(a, b) + cell : (a + b + Math.sqrt(2 * cell * cell - apart * apart)) / 2;
          if (found < far[i]) far[i] = found;
        }
      }
    }
    for (let i = top * cols; i < depth.length; i++) {
      if (far[i] >= 99) continue;
      const here = depth[i];
      const goal = here > 0 ? Math.max(Math.min(far[i], DEEP), 1e-3) : -Math.min(far[i], DEEP);
      const more = goal - here;
      // Nothing is torn in the middle of the drift.
      if (here > 2 && broken[i] > LOOSE) broken[i] = LOOSE;
      if (Math.abs(more) < 0.01) continue;
      depth[i] = far[i] < cell * 1.5 ? goal : here + clamp(more, -by, by);
      this.send(i);
    }
  }

  /** How far the edge of the snow lies from here (mm), if it runs between these two cells. */
  private edgeTo(here: number, there: number): number {
    if (here > 0 === there > 0) return 99;
    return (this.cell * Math.abs(here)) / Math.max(Math.abs(here) + Math.abs(there), 1e-6);
  }

  /** The wind packs more snow onto the crust, `by` mm at most. */
  public pack(by: number): void {
    const { cols, rows, cell, left, right, lintel, width } = this;
    this.packedOn += by;
    const reach = Math.min(Math.ceil((CRUST.foot * 2 + CRUST.most + 2) / cell), cols >> 1);
    const down = Math.ceil((CRUST.lintel + CRUST.lintelPads + CRUST.most + 1) / cell);
    for (let row = 0; row < rows; row++) {
      for (let k = 0; k < reach; k++) {
        const inward = (k + 0.5) * cell;
        this.freeze(row * cols + k, packedCrust(left[row], this.packedOn) - inward, by);
        this.freeze(row * cols + cols - 1 - k, packedCrust(right[row], this.packedOn) - (width - (cols - 0.5 - k) * cell), by);
      }
    }
    for (let row = 0; row < down; row++) {
      for (let col = 0; col < cols; col++) this.freeze(row * cols + col, packedCrust(lintel[col], this.packedOn) - (row + 0.5) * cell, by);
    }
  }

  private freeze(i: number, goal: number, by: number): void {
    const { depth } = this;
    if (depth[i] >= goal) return;
    const was = depth[i];
    // Over glass that has been cleared it closes from the frame inward.
    depth[i] = Math.min(Math.max(was, goal - 4) + by * 1.5, goal);
    if (was <= 0 && depth[i] > 0) {
      this.cleared[i] = 0;
      this.firm[i] = PACKED_SNOW;
      this.film[i] = 0;
    }
    this.send(i);
  }

  // ---- Fingers, and what falls -------------------------------------------------------------------

  /** Cells within `reach` of a box; sets `box`. */
  private readonly box = { fromCol: 0, toCol: 0, fromRow: 0, toRow: 0 };
  private around(x0: number, y0: number, x1: number, y1: number, reach: number): void {
    const { cell, box } = this;
    box.fromCol = Math.max(Math.floor((Math.min(x0, x1) - reach) / cell), 0);
    box.toCol = Math.min(Math.floor((Math.max(x0, x1) + reach) / cell), this.cols - 1);
    box.fromRow = Math.max(Math.floor((Math.min(y0, y1) - reach) / cell), 0);
    box.toRow = Math.min(Math.floor((Math.max(y0, y1) + reach) / cell), this.rows - 1);
  }

  private stir(): void {
    this.levelled = false;
    this.awake = AWAKE;
  }

  /** The edge of what has come off lies `d` mm away. */
  private part(i: number, d: number): void {
    this.depth[i] = Math.min(this.depth[i], d);
    this.broken[i] = Math.max(this.broken[i], clamp(1.5 - d / 3, 0, 1));
    if (d < 0) this.cleared[i] = 1;
  }

  /**
   * A fingertip has slid from one point to the other, `gone` mm after it came down. `taken` hears of
   * each cell it has cleared, how much of it was covered, and how firm the snow there was (index of `brush.bulk`).
   * Out of the drift it takes along what lies just above it as well: the lane opens upward like a funnel, or its
   * brim would hang over it in rags. (Where much more lies above it, that caves in: `weigh()`.)
   */
  public brush(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    gone: number,
    radius: number,
    taken: (x: number, y: number, area: number, firm: number) => void,
  ): void {
    if (this.levelled) for (let col = 0; col < this.cols; col++) this.stood[col] = Math.max(this.stood[col], this.level[col]);
    const { cell, cols, box, depth, film } = this;
    const wayX = x1 - x0;
    const wayY = y1 - y0;
    const way2 = wayX * wayX + wayY * wayY;
    const far = Math.sqrt(way2);
    this.around(x0, y0, x1, y1, radius + REACH);
    for (let row = box.fromRow; row <= box.toRow; row++) {
      const y = (row + 0.5) * cell;
      for (let col = box.fromCol; col <= box.toCol; col++) {
        const i = row * cols + col;
        const x = (col + 0.5) * cell;
        const along = way2 > 0 ? clamp(((x - x0) * wayX + (y - y0) * wayY) / way2, 0, 1) : 0;
        const toX = x - x0 - wayX * along;
        const toY = y - y0 - wayY * along;
        let away = Math.hypot(toX, toY) - radius;
        if (toY < 0 && y >= y0 + wayY * along - radius - FUNNEL_REACH && this.height - y <= this.stood[col] + 2 && this.stood[col] < this.height - y0 - wayY * along + radius + FUNNEL_REACH) {
          away = Math.min(away, Math.max((Math.abs(toX) - radius + toY * FUNNEL) * 0.9, -radius - FUNNEL_REACH - toY));
        }
        const d = easeOut(away);
        const before = depth[i];
        const deeper = d < before;
        if (!deeper && (d >= 0 || film[i] === 0)) continue;
        this.part(i, d);
        if (d < 0 && (before > 0 || film[i] > 0)) {
          if (before > 0) taken(x, y, cell * cell * Math.min(0.45 + before * 0.25, 1), this.firm[i]);
          // Skin does not wipe clean: some of it goes under the finger and is drawn out into streaks, less each time it comes by.
          const across = far > 0.05 ? ((x - x0) * wayY - (y - y0) * wayX) / far : 0;
          const behind = far > 0.05 ? ((x - x0) * wayX + (y - y0) * wayY) / far : 0;
          const left = clamp(BRUSH.smear * (0.4 + 1.5 * dirtOn(across * 3.1 + 40, (gone + behind) * 0.22)), 0.02, 1) * Math.min(-d / 1.2, 1);
          film[i] = before > 0 || deeper ? Math.max(left, 0.02) : Math.min(film[i], left + film[i] * 0.8);
        }
        this.cut(i);
      }
    }
    this.stir();
  }

  /** A clod comes to rest and is one with the snow it lies on. */
  public pile(x: number, y: number, radius: number): void {
    const { cell, cols, depth, broken, box } = this;
    const reach = radius * 1.12;
    this.around(x, y, x, y, reach + 3);
    for (let row = box.fromRow; row <= box.toRow; row++) {
      for (let col = box.fromCol; col <= box.toCol; col++) {
        const i = row * cols + col;
        const inside = reach - Math.hypot((col + 0.5) * cell - x, (row + 0.5) * cell - y);
        if (inside < -3) continue;
        const was = depth[i];
        // What meets fills its corner up.
        if (inside > -PRESSED) this.heal(i, 0.25);
        const near = Math.max(1.5 - Math.abs(inside - was), 0);
        const now = Math.max(inside, was) + (near * near) / 6;
        if (now <= was + 0.004) continue;
        depth[i] = now;
        broken[i] = was <= 0 ? LOOSE : Math.max(broken[i], LOOSE);
        if (now > 0 && was <= 0) {
          this.firm[i] = LOOSE_SNOW;
          this.cleared[i] = 0;
          this.film[i] = 0;
        }
        this.send(i);
      }
    }
    this.stir();
  }

  /** Snow has come to rest against it: a torn edge is none any more. */
  private heal(i: number, by: number, to = LOOSE): void {
    const { broken } = this;
    if (i < 0 || i >= broken.length || broken[i] <= to || this.depth[i] <= 0) return;
    broken[i] = Math.max(broken[i] - by, to);
    this.send(i);
  }

  /** A piece between two heights comes off one side, `wide` mm at most. `edge`: how ragged its upper end is (mm). */
  public tearOff(side: number, top: number, bottom: number, wide: number, edge: (x: number) => number): void {
    const { cell, cols, depth, width } = this;
    this.around(side === 0 ? 0 : width - wide, top, side === 0 ? wide : width, bottom, REACH);
    const { box } = this;
    for (let row = box.fromRow; row <= box.toRow; row++) {
      const y = (row + 0.5) * cell;
      for (let col = box.fromCol; col <= box.toCol; col++) {
        const x = (col + 0.5) * cell;
        const inward = side === 0 ? x : width - x;
        const d = easeOut(Math.max(top + edge(x) - y, y - bottom, inward - wide));
        const i = row * cols + col;
        this.was[i] = depth[i];
        if (d < depth[i]) this.part(i, d);
        this.cut(i);
      }
    }
    this.stir();
  }

  // ---- Weight ------------------------------------------------------------------------------------

  /**
   * Snow stands on snow, down to the sill, and sticks to the frame; from there it reaches only so far
   * out over nothing. What is further from its support, or hangs by a thread, comes down, from below,
   * a little at each look: `falls` hears of each cell of it, and of how firm it was. Returns whether more will follow.
   */
  public weigh(falls: (x: number, y: number, area: number, firm: number) => void): boolean {
    const { cols, rows, cell, depth, hold, queue, broken, firm } = this;
    const last = (rows - 1) * cols;
    for (let i = 0; i < hold.length; i++) hold[i] = 99;
    for (let round = 0; round < 2; round++) {
      // From the sill up: what stands on something is held as well as that.
      for (let start = last; start >= 0; start -= cols) {
        for (let col = 0; col < cols; col++) {
          const i = start + col;
          if (depth[i] <= 0) continue;
          if (start === last) hold[i] = 0;
          else hold[i] = Math.min(hold[i], hold[i + cols]);
        }
        this.reachOut(start);
      }
      // And what hangs from it, down again.
      for (let start = 0; start <= last; start += cols) {
        for (let col = 0; col < cols; col++) {
          const i = start + col;
          if (depth[i] <= 0) continue;
          hold[i] = Math.min(hold[i], start === 0 ? -BRUSH.sticksToFrame * 0.5 : hold[i - cols] + cell * 1.2);
        }
        this.reachOut(start);
      }
    }
    let found = 0;
    let more = false;
    for (let i = 0; i < depth.length; i++) {
      if (depth[i] <= 0) continue;
      const row = Math.floor(i / cols);
      const col = i % cols;
      const x = (col + 0.5) * cell;
      const y = (row + 0.5) * cell;
      const reaches = BRUSH.overhang[firm[i]] * (0.8 + 0.45 * dirtOn(x * 1.3 + 11, y * 1.3 + 50));
      if (hold[i] <= reaches) {
        if (!this.isThread(i, row, col)) continue;
      } else if (!this.isOpenBelow(i)) {
        more = true;
        continue;
      }
      queue[found++] = i;
    }
    if (found === 0) return false;
    let fromCol = cols;
    let toCol = 0;
    let fromRow = rows;
    let toRow = 0;
    for (let k = 0; k < found; k++) {
      const i = queue[k];
      const col = i % cols;
      const row = (i - col) / cols;
      falls((col + 0.5) * cell, (row + 0.5) * cell, cell * cell, firm[i]);
      depth[i] = -DEEP;
      broken[i] = 1;
      this.cleared[i] = 1;
      this.cut(i);
      fromCol = Math.min(fromCol, col);
      toCol = Math.max(toCol, col);
      fromRow = Math.min(fromRow, row);
      toRow = Math.max(toRow, row);
    }
    this.mend(fromCol, toCol, fromRow, toRow);
    this.stir();
    return more;
  }

  /** Is there nothing just under it? */
  private isOpenBelow(i: number): boolean {
    for (let k = 1; k <= CRUMBLES; k++) {
      const under = i + k * this.cols;
      if (under < this.depth.length && this.depth[under] <= 0) return true;
    }
    return false;
  }

  /** Along one row: a cell reaches out from its neighbour, and the frame holds what sticks to it. */
  private reachOut(start: number): void {
    const { cols, cell, depth, hold } = this;
    let held: number = -BRUSH.sticksToFrame;
    for (let i = start; i < start + cols; i++) {
      held = depth[i] > 0 ? Math.min(hold[i], held + cell) : 99;
      if (depth[i] > 0) hold[i] = held;
    }
    held = -BRUSH.sticksToFrame;
    for (let i = start + cols - 1; i >= start; i--) {
      held = depth[i] > 0 ? Math.min(hold[i], held + cell) : 99;
      if (depth[i] > 0) hold[i] = held;
    }
  }

  /** What two strokes have left between them, thinner than it can be. */
  private isThread(i: number, row: number, col: number): boolean {
    const { cols, rows, depth, broken } = this;
    if (depth[i] > BRUSH.thread || broken[i] < 0.6) return false;
    for (let down = -2; down <= 2; down++) {
      if (row + down < 0 || row + down >= rows) continue;
      for (let right = -2; right <= 2; right++) {
        if (col + right < 0 || col + right >= cols) continue;
        if (depth[i + down * cols + right] > BRUSH.thread) return false;
      }
    }
    return true;
  }

  /** Cells have gone (`depth` -DEEP) between these columns and rows: from what is left, distances are right again. */
  private mend(fromCol: number, toCol: number, fromRow: number, toRow: number): void {
    const { cols, rows, cell, depth, broken } = this;
    const reach = Math.round(5 / cell);
    fromCol = Math.max(fromCol - reach, 1);
    toCol = Math.min(toCol + reach, cols - 2);
    fromRow = Math.max(fromRow - reach, 1);
    toRow = Math.min(toRow + reach, rows - 2);
    const slant = cell * Math.SQRT2;
    const edge = cell * 0.5;
    for (let pass = 0; pass < 2; pass++) {
      const way = pass === 0 ? 1 : -1;
      for (let row = pass === 0 ? fromRow : toRow; row >= fromRow && row <= toRow; row += way) {
        for (let col = pass === 0 ? fromCol : toCol; col >= fromCol && col <= toCol; col += way) {
          const i = row * cols + col;
          const a = depth[i - way];
          const b = depth[i - way * cols];
          const c = depth[i - way * cols - way];
          const d = depth[i - way * cols + way];
          const here = depth[i];
          let now = here;
          if (here <= 0) {
            // Outside: as far as from the nearest snow.
            now = Math.max(here, Math.min(a, edge) - cell, Math.min(b, edge) - cell, Math.min(c, edge) - slant, Math.min(d, edge) - slant);
            now = Math.min(now, -edge * 0.5);
          } else {
            now = Math.min(here, Math.max(a, -edge) + cell, Math.max(b, -edge) + cell, Math.max(c, -edge) + slant, Math.max(d, -edge) + slant);
          }
          if (now === here) continue;
          depth[i] = now;
          if (here > 0) {
            broken[i] = Math.max(broken[i], clamp(1.5 - now / 3, 0, 1));
            this.cut(i);
          } else {
            this.send(i);
            this.show(i, now, broken[i]);
          }
        }
      }
    }
  }

  /** Broken snow is loose: it slumps into the gaps under it, and its lumps sink into each other. */
  public slump(): void {
    const { cols, rows, depth, broken, firm, film, queue, cell } = this;
    const reach = Math.round(BRUSH.slumps / cell);
    const pressed = Math.round(PRESSED / cell);
    let found = 0;
    for (let row = 1; row < rows - 1; row++) {
      for (let col = 1; col < cols - 1; col++) {
        const i = row * cols + col;
        if (broken[i] < 0.12 || depth[i] > 4 || depth[i] < -BRUSH.slumps || (depth[i] > 0 && firm[i] !== LOOSE_SNOW)) continue;
        queue[found++] = i;
      }
    }
    if (found === 0) return;
    for (let k = 0; k < found; k++) {
      const i = queue[k];
      const before = depth[i];
      if (before > 0 && firm[i] === LOOSE_SNOW) {
        const col = i % cols;
        for (let k = 1; k <= pressed; k++) {
          if (col >= k) this.heal(i - k, 0.12);
          if (col + k < cols) this.heal(i + k, 0.12);
          this.heal(i - k * cols, 0.12);
          this.heal(i + k * cols, 0.12);
        }
      }
      let sum = 0;
      let loose = 0;
      for (let way = 0; way < 4; way++) {
        const next = way === 0 ? i - 1 : way === 1 ? i + 1 : way === 2 ? i - cols : i + cols;
        sum += depth[next];
        if (depth[next] > 0 && firm[next] === LOOSE_SNOW) loose++;
      }
      // Glass beside packed snow stays bare: only loose snow slumps.
      if (before <= 0 && loose === 0 && !this.isLooseWithin(i, reach)) continue;
      // Hollows fill up faster than lumps sink.
      const more = sum / 4 - before;
      let after = before + more * (more > 0 ? BRUSH.sinksIn : BRUSH.sinksIn * 0.2);
      if (after < 1.7) {
        // Snow above it and almost all round: there is nothing to keep this gap open.
        const col = i % cols;
        const row = (i - col) / cols;
        const west = Math.min(reach, col);
        const east = Math.min(reach, cols - 1 - col);
        const north = Math.min(reach, row);
        const south = Math.min(reach, rows - 1 - row);
        let sides = 0;
        if (this.isSnowWithin(i, -cols - 1, Math.min(north, west, reach - 1))) sides++;
        if (this.isSnowWithin(i, -cols, north)) sides++;
        if (this.isSnowWithin(i, -cols + 1, Math.min(north, east, reach - 1))) sides++;
        if (sides > 0) {
          if (this.isSnowWithin(i, -1, west)) sides++;
          if (this.isSnowWithin(i, 1, east)) sides++;
          if (this.isSnowWithin(i, cols - 1, Math.min(south, west, reach - 1))) sides++;
          if (this.isSnowWithin(i, cols, south)) sides++;
          if (this.isSnowWithin(i, cols + 1, Math.min(south, east, reach - 1))) sides++;
        }
        if (sides >= 6) after = Math.min(Math.max(before + 0.8, after, -0.6), 1.7);
      }
      if (Math.abs(after - before) < 0.01) continue;
      depth[i] = after;
      if (after > 0) film[i] = 0;
      if (before <= 0 && after > 0) {
        firm[i] = LOOSE_SNOW;
        this.cleared[i] = 0;
        broken[i] = Math.min(broken[i], LOOSE);
      }
      this.send(i);
    }
    this.levelled = false;
  }

  private isSnowWithin(i: number, way: number, cells: number): boolean {
    for (let k = 1; k <= cells; k++) if (this.depth[i + way * k] > 0.2) return true;
    return false;
  }

  private isLooseWithin(i: number, reach: number): boolean {
    const { cols, depth, firm } = this;
    for (let k = 2; k <= reach; k++) {
      for (let way = 0; way < 4; way++) {
        const next = i + (way === 0 ? -k : way === 1 ? k : way === 2 ? -k * cols : k * cols);
        if (next >= 0 && next < depth.length && depth[next] > 0 && firm[next] === LOOSE_SNOW) return true;
      }
    }
    return false;
  }

  // ---- Time --------------------------------------------------------------------------------------

  /** Time goes by. `meltSec`: of smears on the glass; `melted` hears of the water they leave. */
  public step(dt: number, snows: boolean, meltSec: number, dice: () => number, melted: (x: number, y: number, amount: number) => void): void {
    this.glide(dt);
    if (this.awake <= 0 && !snows) return;
    this.round += dt;
    if (this.round < ROUND) return;
    const time = this.round;
    this.round = 0;
    if (this.awake < AWAKE - SLUMPS_SEC) {
      // While heaps still settle, their height is not what the last flake has left.
      if (this.awake > AWAKE - 12) this.levelled = false;
      this.even(time, false);
      this.close(CLOSES * time);
      this.measureOut(EASES * time);
      this.stood.set(this.levels());
    } else for (let k = 0; k < GIVES_WAY; k++) this.even(time, true);
    if (this.awake <= 0) return;
    this.awake -= time;
    const { broken, film, firm, cols, cell } = this;
    const knits = Math.exp(-time / BRUSH.knits);
    const fade = Math.exp(-time / meltSec);
    const over = this.awake <= 0;
    for (let i = 0; i < film.length; i++) {
      if (broken[i] === 0 && film[i] === 0) continue;
      broken[i] *= knits;
      if (over || broken[i] < 0.02) broken[i] = 0;
      if (broken[i] < 0.2 && firm[i] === LOOSE_SNOW) firm[i] = LAIN_SNOW;
      if (film[i] > 0) {
        const before = film[i];
        film[i] = before * fade - 0.004;
        if (film[i] < 0.03) film[i] = 0;
        if (dice() < (before - film[i]) * 0.11) melted(((i % cols) + dice()) * cell, (Math.floor(i / cols) + dice()) * cell, before);
      }
      this.send(i);
    }
  }

  /**
   * Sends the grid to the GPU if it has changed. `tiles` hears, for each tile of `size` cells, whether
   * there is anything to draw in it or within `margin` mm of it.
   */
  public write(size: number, margin: number, tiles: (col: number, row: number) => void): boolean {
    if (!this.changed) return false;
    this.changed = false;
    this.texture.needsUpdate = true;
    const { cols, rows, depth, seen, film } = this;
    for (let top = 0; top < rows; top += size) {
      const bottom = Math.min(top + size, rows);
      for (let left = 0; left < cols; left += size) {
        const right = Math.min(left + size, cols);
        let any = false;
        for (let row = top; row < bottom && !any; row++) {
          for (let i = row * cols + left; i < row * cols + right; i++) {
            if (depth[i] <= -margin && seen[i] <= -margin && film[i] === 0) continue;
            any = true;
            break;
          }
        }
        if (any) tiles(left / size, top / size);
      }
    }
    return true;
  }

  public dispose(): void {
    this.texture.dispose();
  }
}
