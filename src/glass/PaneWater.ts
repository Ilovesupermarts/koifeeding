import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { Rivulets } from './Rivulets';

const CFG = POND_CONFIG.glass;
const WATER = CFG.water;
const RAIN = CFG.rain;
const WIPE = CFG.wipe;
const FOG = CFG.winter.fog;

/** Volume of a resting drop = VOLUME × radius³ (spherical cap with the contact angle of water). */
const CAP = Math.tan((WATER.contactAngle * Math.PI) / 360);
const VOLUME = ((Math.PI * CAP) / 6) * (3 + CAP * CAP);
/** Height of a drop over its half width. */
export const DROP_HEIGHT = CAP;

/** Mass (µN·s²/mm) of a mm³ of water. */
const DENSITY = 0.001;
/** Pressure of the wind on a drop (µN/mm²) = PRESSURE × (m/s)². */
const PRESSURE = 0.6 * CFG.wind.grip;
/** Longest step of a running drop (s), and share of its radius it may travel before it looks for others. */
const STEP_MAX = 1 / 90;
const TRAVEL_MAX = 0.45;
/** Slowest speed (mm/s) that still counts as running. */
const CREEP = 1.5;
/** Seconds in which a drop flows into the one it has touched. */
const POUR = 0.045;
/** Drops below this volume (mm³) are gone. */
const TRACE = 0.0012;

/** A slot emptied in this step stays out of use until the next: it may still be in a cell's chain. */
const FREE = 0;
const ALIVE = 1;
const EMPTIED = 2;

/** Every drop at rest clears the fog round it once in this many frames. */
const CLEAR_EVERY = 12;
/** Half width (mm) from which it does. */
const CLEARS_FROM = 0.75;

/** Grid for finding neighbours, and for wet tracks. */
const CELL = 4;
const TRACK_CELL = 1.6;

const DIRT_SIZE = 64;
/** Random hold of the glass (-1..1), smooth between its points; repeats every DIRT_SIZE points. */
const DIRT = ((): Float32Array => {
  const rng = createRng(4217);
  return Float32Array.from({ length: DIRT_SIZE * DIRT_SIZE }, () => rng() * 2 - 1);
})();

function dirtAt(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx *= fx * (3 - 2 * fx);
  fy *= fy * (3 - 2 * fy);
  const x0 = ix & 63;
  const x1 = (ix + 1) & 63;
  const y0 = (iy & 63) * DIRT_SIZE;
  const y1 = ((iy + 1) & 63) * DIRT_SIZE;
  const a = DIRT[y0 + x0] + (DIRT[y0 + x1] - DIRT[y0 + x0]) * fx;
  const b = DIRT[y1 + x0] + (DIRT[y1 + x1] - DIRT[y1 + x0]) * fx;
  return a + (b - a) * fy;
}

/** A fingertip pressed to the glass. */
export interface Fingertip {
  /** It touches the glass. */
  down: boolean;
  /** Its way since the last time (mm). */
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** Water smeared but not yet laid down (mm³), and mm until the next streak of it. */
  smear: number;
  streakIn: number;
  /** Fog it has wiped up that does not stand as a drop at its rim yet (mm³). */
  gathered: number;
}

/** Fine water that has condensed on the pane (`WindowFog`): what slides over the glass takes it along. */
export interface Condensate {
  /**
   * Something of this radius (mm) has slid from (x0, y0) to (x1, y1). Returns the water that lay on
   * its way (mm³). `skin`: 0 for a drop; a finger leaves streaks and this much oil (0..1).
   */
  sweep(x0: number, y0: number, x1: number, y1: number, radius: number, skin: number): number;
  /** How thick it is at a point (0 clear .. 1). */
  amountAt(x: number, y: number): number;
}

/** Weather on the pane. */
export interface PaneWeather {
  /** Rain rate (mm/h), and the share of it that meets the pane. */
  rainRate: number;
  catchShare: number;
  /** Seconds in which a drop of 1 mm radius dries up. */
  drySec: number;
  /** Wind along the pane (m/s; right and down) at a point, written to `out`. */
  windAt(x: number, y: number, out: { x: number; y: number }): void;
}

/**
 * Water on an upright pane of glass. All of it is drops: rain that has just hit, beads that stick,
 * drops that run, and the thread of water a running drop leaves behind, which breaks up into beads.
 *
 * A drop sticks as long as surface tension along its rim can hold it (Furmidge: ∝ its width) against
 * its weight (∝ its volume) and the wind pressing on it (∝ its face). So small beads stay, a drop of
 * about 4 mm runs, and in a gust smaller ones go too, sideways. A running drop swallows what it
 * meets, loses water to its track (more, the faster it runs), and stops when it has become too light.
 *
 * Millimetres from the top left corner of the screen (x right, y down), seconds, micronewtons.
 * Allocates nothing after construction.
 */
export class PaneWater {
  public width = 1;
  public height = 1;

  /** All drops are in slots below `used`; `isDrop()` tells which of those hold one. */
  public used = 0;
  public readonly x: Float32Array;
  public readonly y: Float32Array;
  public readonly volume: Float32Array;
  /** Volume drawn: follows `volume` as water flows in or out. */
  public readonly shown: Float32Array;
  /** Unit vector along the drop, toward its head. */
  public readonly dirX: Float32Array;
  public readonly dirY: Float32Array;
  /** Length over width (natural logarithm), and how far its tail is drawn out. */
  public readonly stretch: Float32Array;
  public readonly tail: Float32Array;
  /** Spreading (+) and drawing together (-) after a hit: share of the radius. */
  public readonly wobble: Float32Array;
  /** Which way the water bulges: force along the glass over what holds the drop (≈ 0..1). */
  public readonly leanX: Float32Array;
  public readonly leanY: Float32Array;

  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly wobbleSpeed: Float32Array;
  /** Way still to go to the common middle after two drops have joined. */
  private readonly shiftX: Float32Array;
  private readonly shiftY: Float32Array;
  /** Water it leaves behind that is not yet part of its trail. */
  private readonly owed: Float32Array;
  /** Seconds a thread of water holds before it draws together into a bead. */
  private readonly thread: Float32Array;
  private readonly state: Uint8Array;
  private readonly running: Uint8Array;
  /** Has moved or grown: may touch a neighbour. */
  private readonly restless: Uint8Array;
  /** Drop it is flowing into (-1: none), and which one that was: the slot may have been used anew. */
  private readonly into: Int16Array;
  private readonly intoSerial: Int32Array;
  private readonly serial: Int32Array;

  private cols = 1;
  private rows = 1;
  private cells = new Int16Array(1);
  private readonly next: Int16Array;
  private trackCols = 1;
  private trackRows = 1;
  /** When a drop last ran here. */
  private trackTime = new Float32Array(1);

  private time = 0;
  private arrivals = 0;
  private fromAbove = 0;
  private alive = 0;
  private lowestFree = 0;
  /** What runs after the running drops. */
  public readonly rivulets: Rivulets;
  private readonly wind = { x: 0, y: 0 };
  private readonly force = { x: 0, y: 0 };
  /** Drops within reach of the fingers, and those one of them is pushing. */
  private readonly near: Int16Array;
  private readonly pushed: Int16Array;
  /** In winter the window is fogged up: this is the fog on it (null: none). */
  public fog: Condensate | null = null;
  private readonly fogDice = createRng(8191);
  /** Oil that the fingers now on the glass leave on it. */
  private skin = 1;
  private beadIn = 0;
  private swellIn: number = FOG.swellEvery[0];
  /** The bead that is about to run (-1: none), and which one that was. */
  private swelling = -1;
  private swellingSerial = 0;
  private clearing = 0;

  constructor(private readonly capacity: number = CFG.maxDrops) {
    const floats = (): Float32Array => new Float32Array(capacity);
    this.x = floats();
    this.y = floats();
    this.volume = floats();
    this.shown = floats();
    this.dirX = floats();
    this.dirY = floats();
    this.stretch = floats();
    this.tail = floats();
    this.wobble = floats();
    this.leanX = floats();
    this.leanY = floats();
    this.vx = floats();
    this.vy = floats();
    this.wobbleSpeed = floats();
    this.shiftX = floats();
    this.shiftY = floats();
    this.owed = floats();
    this.thread = floats();
    this.state = new Uint8Array(capacity);
    this.running = new Uint8Array(capacity);
    this.restless = new Uint8Array(capacity);
    this.into = new Int16Array(capacity);
    this.intoSerial = new Int32Array(capacity);
    this.serial = new Int32Array(capacity);
    this.next = new Int16Array(capacity);
    this.near = new Int16Array(capacity);
    this.pushed = new Int16Array(capacity);
    this.rivulets = new Rivulets(
      {
        x: this.x,
        y: this.y,
        isRunning: (i) => this.running[i] === 1,
        halfWidth: (i) => this.halfWidth(i, this.shown[i]),
        give: (i, water) => {
          this.volume[i] += water;
          this.restless[i] = 1;
        },
        gather: (x, y, dirX, dirY, water) => this.gather(x, y, dirX, dirY, water),
        isInside: (x, y) => !this.isBeyond(x, y),
      },
      capacity,
    );
  }

  /** Drops on the pane now. */
  public get count(): number {
    return this.alive;
  }

  public get isDry(): boolean {
    return this.alive === 0 && this.rivulets.isEmpty;
  }

  public isDrop(i: number): boolean {
    return this.state[i] === ALIVE;
  }

  /** Radius (mm) of the round spot a volume covers. */
  public static radiusOf(volume: number): number {
    return Math.cbrt(volume / VOLUME);
  }

  /** New size of the pane (mm). Drops keep their place on the screen; those left far outside it go. */
  public resize(width: number, height: number): void {
    const kx = width / this.width;
    const ky = height / this.height;
    for (let i = 0; i < this.used; i++) {
      this.x[i] *= kx;
      this.y[i] *= ky;
      this.restless[i] = 1;
    }
    this.rivulets.resize(kx, ky);
    this.width = width;
    this.height = height;
    for (let i = 0; i < this.used; i++) if (this.isOutside(i)) this.remove(i);
    const w = width + CFG.marginMm * 2;
    const h = height + CFG.marginMm * 2;
    this.cols = Math.ceil(w / CELL);
    this.rows = Math.ceil(h / CELL);
    this.cells = new Int16Array(this.cols * this.rows);
    this.trackCols = Math.ceil(w / TRACK_CELL);
    this.trackRows = Math.ceil(h / TRACK_CELL);
    this.trackTime = new Float32Array(this.trackCols * this.trackRows).fill(-1e6);
  }

  public step(dt: number, weather: PaneWeather): void {
    this.time += dt;
    this.sortIntoCells();
    this.rainOn(dt, weather);
    if (this.fog) this.condense(dt, this.fog);

    const drying = ((1.5 * VOLUME) / weather.drySec) * dt;
    const pour = 1 - Math.exp(-dt / POUR);
    // Beads and splashes added on the way have their first step in the next frame.
    const end = this.used;
    for (let i = 0; i < end; i++) {
      if (this.state[i] !== ALIVE) continue;
      if (this.into[i] >= 0) {
        this.pourOver(i, pour);
        continue;
      }
      // Dries mostly along its rim, so the square of its radius shrinks evenly.
      this.volume[i] -= drying * PaneWater.radiusOf(this.volume[i]);
      if (this.volume[i] > TRACE) this.stepDrop(i, dt, pour, weather);
      else this.remove(i);
    }
    this.rivulets.step(dt, this.fog ? FOG.threadBreaks : 1 + WATER.trailKnocks * weather.rainRate);
    while (this.used > 0 && this.state[this.used - 1] !== ALIVE) this.used--;
  }

  // ---- A hand on the glass -------------------------------------------------------------------

  /**
   * Fingertips of this radius (mm) slide over the glass. They are solid: water cannot stay under
   * them. It piles up in front, slips off along both sides, and what is too heavy runs down as ever,
   * round the finger or away from it. Behind them stays a thin smear that draws together into tiny
   * beads. Call it before `step()`, also for fingers that lie still: water runs round those too.
   * `skin`: how much oil they leave on the glass (0..1).
   */
  public wipe(tips: readonly Fingertip[], radius: number, skin: number): void {
    this.skin = skin;
    let farthest = 0;
    let near = 0;
    for (const tip of tips) {
      if (!tip.down) continue;
      farthest = Math.max(farthest, Math.hypot(tip.toX - tip.fromX, tip.toY - tip.fromY));
      this.rivulets.wipe(tip.fromX, tip.fromY, tip.toX, tip.toY, radius);
    }
    for (let i = 0; i < this.used; i++) {
      if (this.state[i] !== ALIVE) continue;
      const reach = radius * 1.5 + PaneWater.radiusOf(this.volume[i]);
      for (const tip of tips) {
        if (!tip.down || distanceToWay(tip, this.x[i], this.y[i]) > reach) continue;
        this.near[near++] = i;
        break;
      }
    }
    // All fingers move on together, in steps much shorter than a fingertip.
    const steps = Math.max(Math.ceil(farthest / (radius * 0.18)), 1);
    for (let step = 1; step <= steps; step++) {
      for (const tip of tips) if (tip.down) near = this.slide(tip, step / steps, 1 / steps, radius, near);
    }
    for (let a = 0; a < tips.length; a++) {
      for (let b = a + 1; b < tips.length; b++) {
        if (tips[a].down && tips[b].down) this.seep(tips[a], tips[b], radius, near);
      }
    }
  }

  /** What is more than two fingers can hold between them comes out on the other side of the gap. */
  private seep(a: Fingertip, b: Fingertip, radius: number, near: number): void {
    const apart = Math.hypot(b.toX - a.toX, b.toY - a.toY);
    const most = VOLUME * WIPE.gapHolds ** 3;
    if (apart < 1e-3) return;
    const midX = (a.toX + b.toX) / 2;
    const midY = (a.toY + b.toY) / 2;
    // Across the line between the fingers.
    const nx = -(b.toY - a.toY) / apart;
    const ny = (b.toX - a.toX) / apart;
    for (let n = 0; n < near; n++) {
      const i = this.near[n];
      if (this.state[i] !== ALIVE || this.into[i] >= 0 || this.volume[i] < most * 1.2) continue;
      const reach = radius + PaneWater.radiusOf(this.volume[i]);
      if (Math.hypot(this.x[i] - a.toX, this.y[i] - a.toY) > reach) continue;
      if (Math.hypot(this.x[i] - b.toX, this.y[i] - b.toY) > reach) continue;
      const water = Math.min(this.volume[i] - most, most / 2);
      const clear = radius + PaneWater.radiusOf(water) * 0.7;
      const out = Math.sqrt(Math.max(clear * clear - (apart * apart) / 4, 0));
      const side = (this.x[i] - midX) * nx + (this.y[i] - midY) * ny > 0 ? -1 : 1;
      if (this.add(midX + nx * out * side, midY + ny * out * side, water) < 0) return;
      const left = 1 - water / this.volume[i];
      this.volume[i] *= left;
      this.shown[i] *= left;
    }
  }

  /** One step of one finger, `share` of its way long, up to `at` (0..1). Returns how many drops are `near` now. */
  private slide(tip: Fingertip, at: number, share: number, radius: number, near: number): number {
    const { x, y, volume } = this;
    const stepX = (tip.toX - tip.fromX) * share;
    const stepY = (tip.toY - tip.fromY) * share;
    const step = Math.hypot(stepX, stepY);
    const cx = tip.fromX + (tip.toX - tip.fromX) * at;
    const cy = tip.fromY + (tip.toY - tip.fromY) * at;
    if (this.fog) near = this.wipeUp(this.fog, tip, cx, cy, stepX, stepY, radius, near);
    let pushed = 0;
    for (let n = 0; n < near; n++) {
      const i = this.near[n];
      if (this.state[i] !== ALIVE) continue;
      const reach = radius + PaneWater.radiusOf(volume[i]) * 0.7;
      let dx = x[i] - cx;
      let dy = y[i] - cy;
      if (dx * dx + dy * dy >= reach * reach) continue;
      if (this.into[i] >= 0) {
        // The last of a drop that has already joined another one: its water is counted there.
        this.remove(i);
        continue;
      }
      // Dragged along a little, and pushed out from under the finger by the shortest way.
      dx += stepX * WIPE.carry;
      dy += stepY * WIPE.carry;
      let d = Math.hypot(dx, dy);
      if (d < 1e-3) {
        dx = step > 0 ? stepX : 0;
        dy = step > 0 ? stepY : 1;
        d = Math.hypot(dx, dy);
      }
      x[i] = cx + (dx / d) * reach;
      y[i] = cy + (dy / d) * reach;
      this.hold(i, dx / d, dy / d, step);
      if (this.isOutside(i)) this.remove(i);
      else this.pushed[pushed++] = i;
    }
    this.heap(pushed);
    this.smear(tip, cx, cy, stepX, stepY, radius, pushed);
    this.wetUnder(cx, cy, radius);
    return near;
  }

  /** The finger wipes the fog up: its water gathers in drops along the front of the fingertip. */
  private wipeUp(
    fog: Condensate,
    tip: Fingertip,
    cx: number,
    cy: number,
    stepX: number,
    stepY: number,
    radius: number,
    near: number,
  ): number {
    tip.gathered += fog.sweep(cx - stepX, cy - stepY, cx, cy, radius, this.skin);
    if (tip.gathered < FOG.gather || near >= this.capacity) return near;
    // It is squeezed out all round the front, most of it to the sides.
    const ahead = stepX * stepX + stepY * stepY > 1e-6 ? Math.atan2(stepY, stepX) : Math.PI / 2;
    const side = this.fogDice() < 0.5 ? -1 : 1;
    const angle = ahead + side * (0.35 + 1.15 * Math.sqrt(this.fogDice()));
    const clear = radius + PaneWater.radiusOf(tip.gathered) * 0.7;
    const i = this.add(cx + Math.cos(angle) * clear, cy + Math.sin(angle) * clear, tip.gathered);
    if (i < 0) return near;
    this.shown[i] = tip.gathered;
    tip.gathered = 0;
    this.near[near] = i;
    return near + 1;
  }

  /** A drop pressed against a finger, which lies in direction (-nx, -ny) from it: it can only run round it. */
  private hold(i: number, nx: number, ny: number, step: number): void {
    this.restless[i] = 1;
    this.thread[i] = 0;
    if (step > 0) this.rivulets.letGo(i);
    const inward = Math.min(this.vx[i] * nx + this.vy[i] * ny, 0);
    this.vx[i] -= inward * nx;
    this.vy[i] -= inward * ny;
    this.shiftX[i] = 0;
    this.shiftY[i] = 0;
    // It is pressed flat along the fingertip.
    const turn = Math.min(step / 2, 1);
    const sign = this.dirY[i] * nx - this.dirX[i] * ny < 0 ? -1 : 1;
    this.point(i, this.dirX[i] + (-ny * sign - this.dirX[i]) * turn, this.dirY[i] + (nx * sign - this.dirY[i]) * turn);
    this.stretch[i] += (WIPE.ridge - this.stretch[i]) * turn;
    this.tail[i] -= this.tail[i] * turn;
  }

  /** Drops pushed into each other become one at once: they are pressed together, not just touching. */
  private heap(pushed: number): void {
    const { x, y, volume } = this;
    for (let p = 0; p < pushed; p++) {
      for (let q = p + 1; q < pushed; q++) {
        let a = this.pushed[p];
        let b = this.pushed[q];
        if (this.state[a] !== ALIVE) break;
        if (this.state[b] !== ALIVE) continue;
        const room = PaneWater.radiusOf(volume[a]) + PaneWater.radiusOf(volume[b]);
        if ((x[a] - x[b]) ** 2 + (y[a] - y[b]) ** 2 > room * room * 0.8) continue;
        if (volume[b] > volume[a]) [a, b] = [b, a];
        const share = volume[b] / (volume[a] + volume[b]);
        x[a] += (x[b] - x[a]) * share;
        y[a] += (y[b] - y[a]) * share;
        volume[a] += volume[b];
        this.shown[a] += this.shown[b];
        this.owed[a] += this.owed[b];
        this.owed[b] = 0;
        // What was still flowing into the smaller one finds its way to the larger one.
        this.into[b] = a;
        this.intoSerial[b] = this.serial[a];
        this.rivulets.follow(b, a);
        this.remove(b);
      }
    }
  }

  /** The film a finger leaves behind it, taken from the water it pushes, in streaks along its way. */
  private smear(
    tip: Fingertip,
    cx: number,
    cy: number,
    stepX: number,
    stepY: number,
    radius: number,
    pushed: number,
  ): void {
    const step = Math.hypot(stepX, stepY);
    if (step < 1e-4) return;
    let film = WIPE.smear * step;
    for (let p = 0; p < pushed && film > 0; p++) {
      const i = this.pushed[p];
      if (this.state[i] !== ALIVE) continue;
      const share = Math.min(film / this.volume[i], 0.1);
      film -= this.volume[i] * share;
      tip.smear += this.volume[i] * share;
      this.volume[i] -= this.volume[i] * share;
      this.shown[i] -= this.shown[i] * share;
    }
    tip.streakIn -= step;
    if (tip.streakIn > 0 || tip.smear < TRACE * 3) return;
    const aside = (Math.random() * 2 - 1) * 0.92 * radius;
    const back = Math.sqrt(radius * radius - aside * aside) + 0.4;
    const ux = stepX / step;
    const uy = stepY / step;
    const streak = this.add(cx - ux * back - uy * aside, cy - uy * back + ux * aside, tip.smear);
    if (streak < 0) return;
    this.shown[streak] = tip.smear;
    this.dirX[streak] = ux;
    this.dirY[streak] = uy;
    this.stretch[streak] = WATER.threadStretch;
    this.thread[streak] = 0.08 + Math.random() * 0.3;
    tip.smear = 0;
    tip.streakIn = WIPE.streakEvery * (0.4 + Math.random() * 1.2);
  }

  /** The glass is wet where a finger has wiped: water runs there more easily for a while. */
  private wetUnder(cx: number, cy: number, radius: number): void {
    for (let dy = -radius; dy <= radius; dy += TRACK_CELL) {
      const half = Math.sqrt(radius * radius - dy * dy);
      for (let dx = -half; dx <= half; dx += TRACK_CELL) this.markTrack(cx + dx, cy + dy);
    }
  }

  /** Something flat lies on the glass and takes up the water under it, within `reach` of (x, y): how much that is (mm³). */
  public soakUp(x: number, y: number, reach: number, covers: (x: number, y: number) => boolean): number {
    let water = this.rivulets.takeAt(x, y, reach, covers);
    for (let i = 0; i < this.used; i++) {
      if (this.state[i] !== ALIVE || Math.abs(this.x[i] - x) > reach || Math.abs(this.y[i] - y) > reach) continue;
      if (!covers(this.x[i], this.y[i])) continue;
      // (The water of one that has already joined another is counted there.)
      if (this.into[i] < 0) water += this.volume[i] + this.owed[i];
      this.remove(i);
    }
    return water;
  }

  // ---- Fog -----------------------------------------------------------------------------------

  /** Something has left water (mm³) at a point of the glass: it stands there as a drop. */
  public drip(x: number, y: number, water: number): void {
    if (water > TRACE && this.alive < this.capacity * 0.9) this.add(x, y, water);
  }

  /**
   * On the fogged-up pane fine drops flow together into beads, each in a small clear spot. Now and
   * then one of them has grown so heavy that it runs down and draws a clear track through the fog.
   */
  private condense(dt: number, fog: Condensate): void {
    const dice = this.fogDice;
    this.beadIn -= dt;
    if (this.beadIn <= 0) {
      this.beadIn = FOG.beadEvery * (0.4 + 1.2 * dice());
      const x = dice() * this.width;
      const y = dice() * this.height;
      if (this.alive < FOG.beads && dice() < fog.amountAt(x, y) && this.dropAt(x, y) < 0) {
        const [min, max] = FOG.beadRadius;
        this.add(x, y, VOLUME * (min + (max - min) * dice() ** 2) ** 3);
      }
    }

    const i = this.swelling;
    if (i >= 0) {
      if (this.state[i] !== ALIVE || this.serial[i] !== this.swellingSerial || this.running[i] || this.into[i] >= 0) {
        this.swelling = -1;
      } else {
        this.volume[i] += FOG.swell * dt;
        this.restless[i] = 1;
      }
    } else {
      this.swellIn -= dt;
      if (this.swellIn <= 0) {
        const [min, max] = FOG.swellEvery;
        this.swellIn = min + (max - min) * dice();
        const x = this.width * (0.06 + 0.88 * dice());
        const y = this.height * (0.12 + 0.5 * dice() ** 1.4);
        const bead = fog.amountAt(x, y) > 0 ? this.add(x, y, VOLUME * 0.5 ** 3) : -1;
        if (bead >= 0) {
          this.swelling = bead;
          this.swellingSerial = this.serial[bead];
        }
      }
    }

    // A large drop has drawn in the fog it lies on. (Small ones sit among the droplets: a clear spot
    // round each looks like a speck of dirt.) A few drops in each frame are enough, running ones
    // clear their way themselves.
    for (let k = this.clearing++ % CLEAR_EVERY; k < this.used; k += CLEAR_EVERY) {
      if (this.state[k] !== ALIVE || this.into[k] >= 0) continue;
      const half = this.halfWidth(k, this.shown[k]);
      if (half < CLEARS_FROM) continue;
      const far = half * (Math.exp(this.stretch[k]) - 1);
      const dx = this.dirX[k] * far;
      const dy = this.dirY[k] * far;
      this.volume[k] += fog.sweep(this.x[k] - dx, this.y[k] - dy, this.x[k] + dx, this.y[k] + dy, half * 0.92, 0);
    }
  }

  // ---- Rain ----------------------------------------------------------------------------------

  private rainOn(dt: number, weather: PaneWeather): void {
    const { rainRate } = weather;
    if (rainRate < 0.01) {
      this.arrivals = 0;
      return;
    }
    const m = CFG.marginMm;
    const w = this.width + m * 2;
    const h = this.height + m * 2;
    // Marshall-Palmer: 8000 exp(-slope · diameter) drops per m³ and mm of diameter, each kind
    // arriving at its own falling speed. The harder it rains, the larger the drops.
    const slope = 4.1 * Math.pow(rainRate, -0.21);
    const { diameterMin, diameterMax } = RAIN;
    const perArea = (0.008 / slope) * Math.exp(-slope * diameterMin) * TERMINAL_SPEED;
    this.arrivals += perArea * w * h * weather.catchShare * dt;
    let tries = Math.min(Math.floor(this.arrivals), 60);
    this.arrivals = Math.min(this.arrivals - tries, 1);
    while (tries-- > 0) {
      const diameter = diameterMin - Math.log(1 - Math.random()) / slope;
      if (diameter > diameterMax) continue;
      // The slower a drop falls, the fewer of its kind arrive.
      if (Math.random() * TERMINAL_SPEED > fallSpeed(diameter)) continue;
      this.hit(Math.random() * w - m, Math.random() * h - m, diameter, weather);
    }

    // Rivulets from the glass above.
    this.fromAbove += RAIN.fromAbove * (w / 100) * (rainRate / RAIN.rateMax) * dt;
    if (this.fromAbove >= 1) {
      this.fromAbove -= 1 + Math.random() * 0.6 - 0.3;
      const i = this.add(Math.random() * w - m, -m * 0.6, RAIN.fromAboveMm3[0] + Math.random() * (RAIN.fromAboveMm3[1] - RAIN.fromAboveMm3[0]));
      if (i >= 0) {
        this.running[i] = 1;
        this.vy[i] = 40;
      }
    }
  }

  /**
   * A raindrop hits the pane, spreads, and draws together again. It comes in at a flat angle, so it
   * lies in a streak along the way it fell, and dirt on the glass holds much of that shape.
   */
  private hit(x: number, y: number, diameter: number, weather: PaneWeather): void {
    const volume = (Math.PI / 6) * diameter ** 3;
    const on = this.dropAt(x, y);
    if (on >= 0) {
      // It lands in water: the drop there grows and quivers.
      this.volume[on] += volume;
      this.restless[on] = 1;
      this.quiver(on, 0.03 + 0.25 * (volume / this.volume[on]));
    } else {
      const i = this.add(x, y, volume);
      if (i < 0) return;
      this.shown[i] = volume;
      this.wobble[i] = Math.min(0.12 + diameter * 0.07, 0.34);
      weather.windAt(x, y, this.wind);
      this.point(i, this.wind.x + (Math.random() - 0.5) * 2, Math.max(fallSpeed(diameter), 2));
      this.stretch[i] = RAIN.streak * Math.random() ** 1.5;
    }
    if (diameter < RAIN.splashFrom) return;
    const r = PaneWater.radiusOf(volume);
    const drops = Math.floor(Math.random() * (RAIN.splashDrops + 1));
    for (let k = 0; k < drops; k++) {
      const a = Math.random() * Math.PI * 2;
      const far = r * (1.7 + Math.random() * 1.9);
      const px = x + Math.cos(a) * far;
      const py = y + Math.sin(a) * far;
      if (this.dropAt(px, py) >= 0) continue;
      const tiny = this.add(px, py, 0.006 + Math.random() ** 2 * 0.05);
      if (tiny < 0) return;
      // Thrown outward, so it lies in a streak at first.
      this.dirX[tiny] = Math.cos(a);
      this.dirY[tiny] = Math.sin(a);
      this.stretch[tiny] = 0.6;
    }
  }

  // ---- One drop ------------------------------------------------------------------------------

  private stepDrop(i: number, dt: number, pour: number, weather: PaneWeather): void {
    const { x, y, shown, volume } = this;
    shown[i] += (volume[i] - shown[i]) * pour;
    const r = PaneWater.radiusOf(volume[i]);

    // Two drops that have joined draw together round their common middle.
    if (this.shiftX[i] !== 0 || this.shiftY[i] !== 0) {
      const share = 1 - Math.exp(-dt / 0.07);
      const sx = this.shiftX[i] * share;
      const sy = this.shiftY[i] * share;
      x[i] += sx;
      y[i] += sy;
      this.shiftX[i] -= sx;
      this.shiftY[i] -= sy;
      if (Math.abs(this.shiftX[i]) + Math.abs(this.shiftY[i]) < 0.02) {
        this.shiftX[i] = 0;
        this.shiftY[i] = 0;
      }
      this.restless[i] = 1;
    }
    this.stepWobble(i, r, dt);

    weather.windAt(x[i], y[i], this.wind);
    this.pull(volume[i], r);
    const forceX = this.force.x;
    const forceY = this.force.y;
    const force = Math.hypot(forceX, forceY);
    const holds = this.holdAt(x[i], y[i]) * r;

    const lean = 1 - Math.exp(-dt / 0.09);
    const share = Math.min(force / holds, 1.2) / Math.max(force, 1e-6);
    this.leanX[i] += (forceX * share - this.leanX[i]) * lean;
    this.leanY[i] += (forceY * share - this.leanY[i]) * lean;

    if (this.thread[i] > 0) {
      this.thread[i] -= dt;
    } else if (!this.running[i]) {
      if (force > holds) this.running[i] = 1;
    }
    if (this.running[i]) this.run(i, dt);
    else this.settle(i, dt);

    const whole = this.state[i] === ALIVE && this.into[i] < 0;
    if (whole && this.restless[i] && this.thread[i] <= 0) this.touch(i);
  }

  /** Weight and wind (`wind`) on a drop, both along the glass, written to `force` (µN). */
  private pull(volume: number, r: number): void {
    const { wind, force } = this;
    const felt = PRESSURE * Math.min(r / CFG.wind.gripFrom, 1);
    const face = felt * Math.hypot(wind.x, wind.y) * r * r * 1.33 * DROP_HEIGHT;
    force.x = face * wind.x;
    force.y = face * wind.y + WATER.weight * volume;
  }

  /** What holds a drop of 1 mm radius here (µN): surface tension × width × hysteresis × dirt. */
  private holdAt(x: number, y: number): number {
    const dirt = 1 + WATER.dirt * dirtOn(x, y);
    const wet = 1 - (1 - WATER.wetShare) * this.wetnessAt(x, y);
    return WATER.surfaceTension * 2 * WATER.hysteresis * dirt * wet;
  }

  private run(i: number, dt: number): void {
    const { x, y, vx, vy, volume, dirX, dirY, force } = this;
    const fromX = x[i];
    const fromY = y[i];
    let left = dt;
    while (left > 1e-6) {
      const r = PaneWater.radiusOf(volume[i]);
      let v = Math.hypot(vx[i], vy[i]);
      const h = Math.min(left, STEP_MAX, (TRAVEL_MAX * r) / Math.max(v, 1));
      left -= h;

      const ux = v > CREEP ? vx[i] / v : dirX[i];
      const uy = v > CREEP ? vy[i] / v : dirY[i];
      // The rim holds unevenly: a drop is drawn to the side where the glass is cleaner or still wet.
      const hold = this.holdAt(x[i] + ux * r * 0.5, y[i] + uy * r * 0.5);
      const holdLeft = this.holdAt(x[i] + (uy + ux * 0.6) * r, y[i] + (uy * 0.6 - ux) * r);
      const holdRight = this.holdAt(x[i] + (ux * 0.6 - uy) * r, y[i] + (uy * 0.6 + ux) * r);
      const side = (holdLeft - holdRight) * r * WATER.steer;
      this.pull(volume[i], r);
      const pushX = force.x - uy * side;
      const pushY = force.y + ux * side;

      // Implicit in both kinds of friction: stable however light the drop is, and it really stops.
      const kick = h / (DENSITY * volume[i]);
      const drag = WATER.lineFriction * WATER.viscosity * 2 * r;
      vx[i] += pushX * kick;
      vy[i] += pushY * kick;
      const free = Math.hypot(vx[i], vy[i]);
      v = Math.max(free - hold * r * WATER.slidingShare * kick, 0) / (1 + drag * kick);
      const slowed = v / Math.max(free, 1e-6);
      vx[i] *= slowed;
      vy[i] *= slowed;
      if (v < CREEP) {
        vx[i] = 0;
        vy[i] = 0;
        this.running[i] = 0;
        // What it had not yet left behind stays in it.
        volume[i] += this.owed[i];
        this.owed[i] = 0;
        break;
      }

      const step = v * h;
      x[i] += vx[i] * h;
      y[i] += vy[i] * h;
      this.restless[i] = 1;
      const turn = 1 - Math.exp(-step / (r * 1.1));
      this.point(i, dirX[i] + (vx[i] / v - dirX[i]) * turn, dirY[i] + (vy[i] / v - dirY[i]) * turn);
      this.leaveTrack(i, r, v, step);
      if (this.fog) {
        // Its rim catches on the glass, here more, there less: no two stretches of its track are equally wide.
        const wide = this.halfWidth(i, volume[i]) * (FOG.track[0] + FOG.track[1] * dirtOn(x[i] * 0.9 + 60, y[i] * 0.9));
        volume[i] += this.fog.sweep(x[i] - vx[i] * h, y[i] - vy[i] * h, x[i], y[i], wide, 0);
      }

      if (this.isOutside(i)) {
        this.remove(i);
        return;
      }
      // Takes in what lies on its way, however far it runs in one frame, or is taken in itself.
      this.touch(i);
      if (this.into[i] >= 0) return;
    }
    const r = PaneWater.radiusOf(volume[i]);
    volume[i] += this.rivulets.takeUnder(i, fromX, fromY, r * 0.8);
    // The faster it runs, the longer the tail it draws.
    const v = Math.hypot(vx[i], vy[i]);
    const wanted = Math.min(v / 45, WATER.tailMax);
    this.tail[i] += (wanted - this.tail[i]) * (1 - Math.exp(-dt / 0.12));
    // Until its trail has taken over what is too much for it, it gets longer rather than wider.
    const longer = Math.min(0.1 + 3 * Math.log(Math.max(r / WATER.headMax, 1)), WATER.headStretch);
    this.stretch[i] += (longer - this.stretch[i]) * (1 - Math.exp(-dt / 0.08));
  }

  /**
   * Water left behind in a band nearly as wide as the drop: a film as thick as the drop is fast
   * (Landau-Levich), and thicker while the drop holds more than surface tension can keep together.
   */
  private leaveTrack(i: number, r: number, v: number, step: number): void {
    const wet = this.markTrack(this.x[i], this.y[i]);
    const capillary = (WATER.viscosity * v) / WATER.surfaceTension;
    const half = this.halfWidth(i, this.volume[i]) * WATER.trailWidth * (this.fog ? FOG.thread : 1);
    const film = 1.34 * r * Math.pow(capillary, 2 / 3) * WATER.filmGain * (1 - 0.6 * wet);
    const tooMuch = Math.max(this.volume[i] - VOLUME * WATER.headMax ** 3, 0);
    let water = Math.min(film * 2 * half * step + Math.min(tooMuch, WATER.trailFilm * 2 * half * step), this.volume[i] * 0.3);
    if (this.fog) water *= FOG.leaves;
    this.owed[i] += water;
    this.volume[i] -= water;
    if (!this.rivulets.isDue(i)) return;
    // Its rims catch sooner where the glass is dirty.
    const [clean, dirty] = WATER.trailCatches;
    const grip = clean + (dirty - clean) * Math.min(Math.max(0.5 + dirtOn(this.x[i] + 31, this.y[i]), 0), 1);
    const left = this.rivulets.lay(i, this.owed[i], half, grip);
    // No room for a longer trail: the water stays where it was.
    if (left < 0) this.volume[i] += this.owed[i];
    this.owed[i] = Math.max(left, 0);
  }

  /** A bead that has drawn together from a trail: a short thread along it at first. -1 if the pane is full. */
  private gather(x: number, y: number, dirX: number, dirY: number, water: number): number {
    const bead = this.add(x, y, water);
    if (bead < 0) return -1;
    this.shown[bead] = water;
    this.dirX[bead] = dirX;
    this.dirY[bead] = dirY;
    this.stretch[bead] = WATER.threadStretch;
    this.thread[bead] = 0.03 + Math.random() * 0.05;
    return bead;
  }

  private settle(i: number, dt: number): void {
    // A drop at rest keeps some of the shape it stopped in: its rim is stuck. Large ones pull rounder.
    const calm = this.thread[i] > 0 ? 0 : 1 - Math.exp(-dt / 0.16);
    const stretch = this.stretch[i];
    const keeps = WATER.keepsStretch / (1 + this.volume[i]);
    if (stretch > keeps) this.stretch[i] += (keeps - stretch) * calm;
    if (this.tail[i] > 0.3) this.tail[i] += (0.3 - this.tail[i]) * calm;
  }

  /** Quivers like a spring: small drops fast, large ones slowly. */
  private stepWobble(i: number, r: number, dt: number): void {
    if (this.wobble[i] === 0 && this.wobbleSpeed[i] === 0) return;
    const pace = springPace(r);
    const steps = Math.ceil(dt * 90);
    const h = dt / steps;
    for (let k = 0; k < steps; k++) {
      this.wobbleSpeed[i] -= (pace * pace * this.wobble[i] + 0.7 * pace * this.wobbleSpeed[i]) * h;
      this.wobble[i] += this.wobbleSpeed[i] * h;
    }
    this.wobble[i] = Math.min(Math.max(this.wobble[i], -0.2), 0.34);
    if (Math.abs(this.wobble[i]) < 0.002 && Math.abs(this.wobbleSpeed[i]) < 0.05) {
      this.wobble[i] = 0;
      this.wobbleSpeed[i] = 0;
    }
  }

  /** A knock that swells the drop by up to `share` of its radius. */
  private quiver(i: number, share: number): void {
    const pace = springPace(PaneWater.radiusOf(this.volume[i]));
    const speed = this.wobbleSpeed[i] + share * pace;
    this.wobbleSpeed[i] = Math.min(Math.max(speed, -0.2 * pace), 0.2 * pace);
  }

  private point(i: number, x: number, y: number): void {
    const length = Math.hypot(x, y);
    if (length < 1e-4) return;
    this.dirX[i] = x / length;
    this.dirY[i] = y / length;
  }

  // ---- Drops that meet -----------------------------------------------------------------------

  /** Joins drop `i` with every drop it touches. */
  private touch(i: number): void {
    this.restless[i] = 0;
    let me = i;
    const reach = PaneWater.radiusOf(this.volume[me]) * (1 + this.stretch[me]);
    const x = this.x[me];
    const y = this.y[me];
    const span = Math.min(Math.ceil((reach * 1.6) / CELL), 3);
    const col = this.colOf(x);
    const row = this.rowOf(y);
    for (let cy = Math.max(row - span, 0); cy <= Math.min(row + span, this.rows - 1); cy++) {
      for (let cx = Math.max(col - span, 0); cx <= Math.min(col + span, this.cols - 1); cx++) {
        for (let j = this.cells[cy * this.cols + cx]; j >= 0; j = this.next[j]) {
          if (j === me || this.state[j] !== ALIVE || this.into[j] >= 0 || this.thread[j] > 0) continue;
          const dx = this.x[j] - this.x[me];
          const dy = this.y[j] - this.y[me];
          const d = Math.hypot(dx, dy);
          if (d > (this.rimAt(me, dx, dy, d) + this.rimAt(j, dx, dy, d)) * 0.98) continue;
          me = this.join(me, j, dx, dy);
        }
      }
    }
  }

  /** Distance (mm) from the middle of a drop to its rim in a direction (dx, dy; length d). */
  private rimAt(i: number, dx: number, dy: number, d: number): number {
    const longer = Math.exp(this.stretch[i]);
    const half = PaneWater.radiusOf(this.volume[i]) / Math.cbrt(longer);
    if (d < 1e-4) return half;
    const along = (dx * this.dirX[i] + dy * this.dirY[i]) / d;
    return half / Math.sqrt(1 - along * along * (1 - 1 / (longer * longer)));
  }

  /** Two drops become one: water, middle and momentum are kept. Returns the one that stays. */
  private join(a: number, b: number, dx: number, dy: number): number {
    if (this.volume[b] > this.volume[a]) return this.join(b, a, -dx, -dy);
    const va = this.volume[a];
    const vb = this.volume[b];
    const sum = va + vb;
    const share = vb / sum;
    this.shiftX[a] += dx * share;
    this.shiftY[a] += dy * share;
    this.vx[a] += (this.vx[b] - this.vx[a]) * share;
    this.vy[a] += (this.vy[b] - this.vy[a]) * share;
    if (this.running[b]) this.running[a] = 1;
    this.owed[a] += this.owed[b];
    this.owed[b] = 0;
    this.volume[a] = sum;
    this.quiver(a, -0.3 * share);
    this.restless[a] = 1;

    // Drawn out along the line between them until it has settled: turns as doubled angles, since
    // a drop drawn out to the left is drawn out to the right.
    const d = Math.hypot(dx, dy);
    if (d > 1e-3 && !this.running[a]) {
      const pull = 1.5 * share;
      const s = this.stretch[a];
      const ax = this.dirX[a];
      const ay = this.dirY[a];
      const c2 = (ax * ax - ay * ay) * s + ((dx * dx - dy * dy) / (d * d)) * pull;
      const s2 = 2 * ax * ay * s + ((2 * dx * dy) / (d * d)) * pull;
      const angle = 0.5 * Math.atan2(s2, c2);
      const sign = Math.cos(angle) * ax + Math.sin(angle) * ay < 0 ? -1 : 1;
      this.dirX[a] = sign * Math.cos(angle);
      this.dirY[a] = sign * Math.sin(angle);
      this.stretch[a] = Math.min(Math.hypot(c2, s2), 0.8);
    }
    this.into[b] = a;
    this.intoSerial[b] = this.serial[a];
    this.running[b] = 0;
    this.rivulets.follow(b, a);
    return a;
  }

  /** The smaller of two joined drops flows into the larger one. */
  private pourOver(i: number, pour: number): void {
    let to = this.into[i];
    // That one may have been swallowed in its turn, and so on; a slot that has been emptied since
    // still knows where its water went, until it is used anew.
    for (let hops = 0; hops < 64 && this.serial[to] === this.intoSerial[i] && this.into[to] >= 0; hops++) {
      this.intoSerial[i] = this.intoSerial[to];
      to = this.into[to];
      this.into[i] = to;
    }
    if (this.state[to] !== ALIVE || this.serial[to] !== this.intoSerial[i]) {
      this.remove(i);
      return;
    }
    this.x[i] += (this.x[to] - this.x[i]) * pour;
    this.y[i] += (this.y[to] - this.y[i]) * pour;
    this.shown[i] -= this.shown[i] * pour;
    this.tail[i] -= this.tail[i] * pour;
    if (this.shown[i] < TRACE * 2 || this.shown[i] < this.shown[to] * 0.004) this.remove(i);
  }

  /** Half the width (mm) a drop is drawn with when it holds this much. */
  public halfWidth(i: number, volume: number): number {
    // Same water, whatever its shape: length × width² × height over width.
    return PaneWater.radiusOf(volume) / Math.cbrt(Math.exp(this.stretch[i]) * (1 + this.tail[i] * 0.3));
  }

  // ---- Bookkeeping ---------------------------------------------------------------------------

  /** A new drop at rest, or -1 if the pane is full. It swells to its volume from nothing. */
  private add(x: number, y: number, volume: number): number {
    let i = this.lowestFree;
    while (i < this.capacity && this.state[i] !== FREE) i++;
    this.lowestFree = i;
    if (i >= this.capacity) return -1;
    this.lowestFree = i + 1;
    this.used = Math.max(this.used, i + 1);
    this.alive++;
    this.state[i] = ALIVE;
    this.serial[i]++;
    this.x[i] = x;
    this.y[i] = y;
    this.volume[i] = volume;
    this.shown[i] = volume * 0.3;
    this.dirX[i] = 0;
    this.dirY[i] = 1;
    this.stretch[i] = 0;
    this.tail[i] = 0;
    this.wobble[i] = 0;
    this.wobbleSpeed[i] = 0;
    this.leanX[i] = 0;
    this.leanY[i] = 0;
    this.vx[i] = 0;
    this.vy[i] = 0;
    this.shiftX[i] = 0;
    this.shiftY[i] = 0;
    this.owed[i] = 0;
    this.thread[i] = 0;
    this.running[i] = 0;
    this.restless[i] = 1;
    this.into[i] = -1;
    // Known to its neighbours at once; the grid is rebuilt every frame.
    const cell = this.rowOf(y) * this.cols + this.colOf(x);
    this.next[i] = this.cells[cell];
    this.cells[cell] = i;
    return i;
  }

  private remove(i: number): void {
    if (this.state[i] !== ALIVE) return;
    this.state[i] = EMPTIED;
    this.alive--;
    this.volume[i] = 0;
    this.shown[i] = 0;
    this.running[i] = 0;
    this.rivulets.letGo(i);
  }

  /** Has left the window, margin included. */
  private isOutside(i: number): boolean {
    return this.isBeyond(this.x[i], this.y[i]);
  }

  private isBeyond(x: number, y: number): boolean {
    const m = CFG.marginMm;
    return x < -m || x > this.width + m || y < -m * 1.5 || y > this.height + m;
  }

  private sortIntoCells(): void {
    this.cells.fill(-1);
    this.lowestFree = 0;
    for (let i = 0; i < this.capacity; i++) {
      if (this.state[i] === EMPTIED) this.state[i] = FREE;
      if (this.state[i] !== ALIVE) continue;
      const cell = this.rowOf(this.y[i]) * this.cols + this.colOf(this.x[i]);
      this.next[i] = this.cells[cell];
      this.cells[cell] = i;
    }
  }

  private colOf(x: number): number {
    return Math.min(Math.max(Math.floor((x + CFG.marginMm) / CELL), 0), this.cols - 1);
  }

  private rowOf(y: number): number {
    return Math.min(Math.max(Math.floor((y + CFG.marginMm) / CELL), 0), this.rows - 1);
  }

  private dropAt(x: number, y: number): number {
    const col = this.colOf(x);
    const row = this.rowOf(y);
    for (let cy = Math.max(row - 1, 0); cy <= Math.min(row + 1, this.rows - 1); cy++) {
      for (let cx = Math.max(col - 1, 0); cx <= Math.min(col + 1, this.cols - 1); cx++) {
        for (let j = this.cells[cy * this.cols + cx]; j >= 0; j = this.next[j]) {
          if (this.state[j] !== ALIVE || this.into[j] >= 0) continue;
          const r = PaneWater.radiusOf(this.volume[j]);
          if ((this.x[j] - x) ** 2 + (this.y[j] - y) ** 2 < r * r) return j;
        }
      }
    }
    return -1;
  }

  private trackIndex(x: number, y: number): number {
    const col = Math.floor((x + CFG.marginMm) / TRACK_CELL);
    const row = Math.floor((y + CFG.marginMm) / TRACK_CELL);
    if (col < 0 || row < 0 || col >= this.trackCols || row >= this.trackRows) return -1;
    return row * this.trackCols + col;
  }

  /** How wet the glass still is where a drop has run (0..1). */
  private wetnessAt(x: number, y: number): number {
    const at = this.trackIndex(x, y);
    return at < 0 ? 0 : Math.max(0, 1 - (this.time - this.trackTime[at]) / WATER.wetSec);
  }

  /** Wets the glass under a running drop; returns how wet it was. */
  private markTrack(x: number, y: number): number {
    const at = this.trackIndex(x, y);
    if (at < 0) return 0;
    const wet = this.wetnessAt(x, y);
    this.trackTime[at] = this.time;
    return wet;
  }
}

/** Dirt on the glass at a point (mm): about -1 (clean) to 1, in small patches and large ones. */
export function dirtOn(x: number, y: number): number {
  return 0.62 * dirtAt(x / 2.9, y / 2.9) + 0.6 * dirtAt(x / 11 + 7, y / 13 + 3);
}

/** Distance (mm) from a point to the way of a fingertip. */
function distanceToWay(tip: Fingertip, x: number, y: number): number {
  const wx = tip.toX - tip.fromX;
  const wy = tip.toY - tip.fromY;
  const length2 = wx * wx + wy * wy;
  const at = length2 > 0 ? ((x - tip.fromX) * wx + (y - tip.fromY) * wy) / length2 : 0;
  const near = Math.min(Math.max(at, 0), 1);
  return Math.hypot(x - tip.fromX - wx * near, y - tip.fromY - wy * near);
}

/** How fast a drop of this radius (mm) quivers (rad/s): the smaller, the stiffer. */
function springPace(radius: number): number {
  return 62 / (0.5 + radius);
}

/** Fastest a raindrop falls (m/s), and how fast one of this diameter (mm) does (Atlas). */
const TERMINAL_SPEED = 9.65;
function fallSpeed(diameter: number): number {
  return Math.max(TERMINAL_SPEED - 10.3 * Math.exp(-0.6 * diameter), 0);
}
