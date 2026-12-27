import { POND_CONFIG } from '../config/pondConfig';

const WATER = POND_CONFIG.glass.water;

/** Cross-section (mm²) of a trail = SECTION × (half its width)², and its height over half its width. */
const ANGLE = (WATER.trailAngle * Math.PI) / 180;
const SECTION = (ANGLE - Math.sin(ANGLE) * Math.cos(ANGLE)) / Math.sin(ANGLE) ** 2;
export const TRAIL_HEIGHT = Math.tan(ANGLE / 2);
/**
 * Speed (mm/s) at which the water in an upright trail runs down = DRAIN × cross-section (mm²): a
 * film of height h under its own weight, weight × h² / 3 viscosity, half of that across the trail.
 */
const DRAIN = (0.5 * WATER.weight * TRAIL_HEIGHT ** 2) / (3 * WATER.viscosity * SECTION);

/** Points on all trails, and trails, at most. */
const MAX_POINTS = 2800;
export const MAX_TRAIL_PIECES = MAX_POINTS;
const MAX_TRAILS = 240;
/** Points from one neck to the next: neck, side, belly, side. */
const QUARTERS = 4;
/** Shortest piece of trail (mm): nothing is divided by less. */
const SHORTEST = 0.05;
/** Seconds in which the last bit of a trail is drawn into its drop once that has stopped. */
const DRAWN_IN = 0.2;
/** Less water than this (mm³) is nothing. */
const NOTHING = 0.004;

/** The drops of the pane, as the trails see them. */
export interface TrailHost {
  readonly x: Float32Array;
  readonly y: Float32Array;
  isRunning(i: number): boolean;
  /** The trail drains into a drop. */
  give(i: number, water: number): void;
  /** Water gathers in a new drop, drawn out along (dirX, dirY). Returns its slot, or -1 if the pane is full. */
  gather(x: number, y: number, dirX: number, dirY: number, water: number): number;
  isInside(x: number, y: number): boolean;
}

/** Where a piece of trail goes in the buffers of the picture: see `TRAIL_VERTEX`. */
export interface TrailPicture {
  readonly from: Float32Array;
  readonly to: Float32Array;
  readonly girth: Float32Array;
  readonly phase: Float32Array;
}

/**
 * The water that runs after a drop down the pane.
 *
 * Surface tension keeps only so much water together in a drop, so a running drop is hardly wider
 * than those that sit still; what is more follows it as a rivulet, along the very way it took. The
 * rivulet drains after it under its own weight, thick parts fast and thin ones slowly, and so gets
 * thinner toward its far end by itself. When it is old and thin it necks and breaks up into beads,
 * from the far end on (Plateau-Rayleigh).
 *
 * A trail is a chain of points from the oldest to the newest; each holds the water between the
 * point before it and itself. All water stays accounted for. Allocates nothing after construction.
 */
export class Rivulets {
  private readonly px = new Float32Array(MAX_POINTS);
  private readonly py = new Float32Array(MAX_POINTS);
  /** Cross-section (mm²), and length of the piece that leads here from the point before (mm). */
  private readonly area = new Float32Array(MAX_POINTS);
  private readonly length = new Float32Array(MAX_POINTS);
  /** When the piece breaks off (Infinity: it is not complete yet). */
  private readonly breaksAt = new Float64Array(MAX_POINTS);
  /** 0: a neck, 2: a belly. */
  private readonly quarter = new Uint8Array(MAX_POINTS);
  private readonly newer = new Int16Array(MAX_POINTS);
  private readonly free = new Int16Array(MAX_POINTS);
  private freeCount = MAX_POINTS;

  /** First and last point of each trail (-1: unused), and the drop it drains into (-1: none). */
  private readonly oldest = new Int16Array(MAX_TRAILS).fill(-1);
  private readonly newest = new Int16Array(MAX_TRAILS).fill(-1);
  private readonly into = new Int16Array(MAX_TRAILS).fill(-1);
  /** Way between two points (mm), new for each belly. */
  private readonly spacing = new Float32Array(MAX_TRAILS);
  /** The trail behind each drop (-1: none). */
  private readonly behind: Int16Array;
  private used = 0;
  private time = 0;

  constructor(
    private readonly host: TrailHost,
    maxDrops: number,
  ) {
    this.behind = new Int16Array(maxDrops).fill(-1);
    for (let k = 0; k < MAX_POINTS; k++) this.free[k] = MAX_POINTS - 1 - k;
  }

  public get isEmpty(): boolean {
    return this.freeCount === MAX_POINTS;
  }

  /** All water in the trails (mm³). */
  public get water(): number {
    let sum = 0;
    for (let t = 0; t < this.used; t++) {
      for (let n = this.oldest[t]; n >= 0; n = this.newer[n]) sum += this.area[n] * this.length[n];
    }
    return sum;
  }

  /** Cross-section (mm²) of a trail this wide (half, mm). */
  public static areaOf(halfWidth: number): number {
    return SECTION * halfWidth * halfWidth;
  }

  // ---- A drop runs ---------------------------------------------------------------------------

  /** The drop has come far enough for the next point of its trail: how far that is (mm). */
  public isDue(drop: number): boolean {
    const t = this.behind[drop];
    if (t < 0) return true;
    const n = this.newest[t];
    return Math.hypot(this.host.x[drop] - this.px[n], this.host.y[drop] - this.py[n]) >= this.spacing[t];
  }

  /**
   * Lays the trail of a drop of radius `r` on to where it is now. Returns how much of the water is
   * still the drop's (all of it where a trail begins), or -1 if there is no room for another point.
   */
  public lay(drop: number, water: number, r: number): number {
    const x = this.host.x[drop];
    const y = this.host.y[drop];
    let t = this.behind[drop];
    if (t < 0) {
      t = this.unusedTrail();
      if (t < 0) return -1;
      const first = this.point(x, y);
      if (first < 0) return -1;
      this.behind[drop] = t;
      this.into[t] = drop;
      this.oldest[t] = this.newest[t] = first;
      this.used = Math.max(this.used, t + 1);
      this.vary(t, r);
      return water;
    }
    const n = this.point(x, y);
    if (n < 0) return -1;
    const last = this.newest[t];
    this.length[n] = Math.max(Math.hypot(x - this.px[last], y - this.py[last]), SHORTEST);
    this.area[n] = water / this.length[n];
    this.quarter[n] = (this.quarter[last] + 1) % QUARTERS;
    this.newer[last] = n;
    this.newest[t] = n;
    if (this.quarter[n] === 0) {
      this.complete(t);
      this.vary(t, r);
    }
    return 0;
  }

  /** The stretch from the last neck to the new one is complete: from now on it ages. */
  private complete(t: number): void {
    const [min, max] = WATER.trailSec;
    let at = this.time + min + Math.random() * (max - min);
    for (let n = this.newer[this.oldest[t]]; n >= 0; n = this.newer[n]) {
      // It breaks up from its far end.
      if (this.breaksAt[n] < Infinity) at = Math.max(at, this.breaksAt[n] + 0.02);
      else this.breaksAt[n] = at;
    }
  }

  private vary(t: number, r: number): void {
    this.spacing[t] = Math.max(r, 0.5) * (0.75 + Math.random() * 0.45);
  }

  /** Drop `from` has flowed into drop `to`: so does its trail, and it goes on from there. */
  public follow(from: number, to: number): void {
    const t = this.behind[from];
    this.behind[from] = -1;
    if (t >= 0 && this.behind[to] < 0) this.behind[to] = t;
    for (let k = 0; k < this.used; k++) if (this.into[k] === from) this.into[k] = to;
  }

  /** The drop is gone, or has been pushed off its way. */
  public letGo(drop: number): void {
    this.behind[drop] = -1;
    for (let k = 0; k < this.used; k++) if (this.into[k] === drop) this.into[k] = -1;
  }

  /** A drop of radius `r` runs from (x0, y0) to where it is now: takes in the trails of others on its way. */
  public takeUnder(drop: number, x0: number, y0: number, r: number): number {
    let water = 0;
    for (let t = 0; t < this.used; t++) {
      if (this.oldest[t] < 0 || t === this.behind[drop] || this.into[t] === drop) continue;
      water += this.takeFrom(t, x0, y0, this.host.x[drop], this.host.y[drop], r, false);
    }
    return water;
  }

  /** Something solid of radius `r` slides over the glass: the water under it gathers in drops, for it to push. */
  public wipe(x0: number, y0: number, x1: number, y1: number, r: number): void {
    for (let t = 0; t < this.used; t++) if (this.oldest[t] >= 0) this.takeFrom(t, x0, y0, x1, y1, r, true);
  }

  private takeFrom(t: number, x0: number, y0: number, x1: number, y1: number, r: number, gather: boolean): number {
    const wx = x1 - x0;
    const wy = y1 - y0;
    const way2 = wx * wx + wy * wy;
    let water = 0;
    for (let n = this.oldest[t]; n >= 0; n = this.newer[n]) {
      if (this.area[n] === 0) continue;
      const dx = this.px[n] - x0;
      const dy = this.py[n] - y0;
      const at = way2 > 0 ? Math.min(Math.max((dx * wx + dy * wy) / way2, 0), 1) : 0;
      if ((dx - wx * at) ** 2 + (dy - wy * at) ** 2 > r * r) continue;
      const here = this.area[n] * this.length[n];
      if (gather && (here < NOTHING || this.host.gather(this.px[n], this.py[n], 0, 1, here) < 0)) continue;
      water += here;
      this.area[n] = 0;
    }
    return water;
  }

  // ---- The trails by themselves --------------------------------------------------------------

  public step(dt: number): void {
    this.time += dt;
    for (let t = 0; t < this.used; t++) {
      if (this.oldest[t] < 0) continue;
      this.drain(t, dt);
      this.breakUp(t, dt);
    }
    while (this.used > 0 && this.oldest[this.used - 1] < 0) this.used--;
  }

  /** Runs down along the trail and into its drop. Implicit: stable however fast it runs. */
  private drain(t: number, dt: number): void {
    const { px, py, area, length, newer } = this;
    const drop = this.into[t];
    let flow = 0;
    for (let n = this.oldest[t]; n >= 0; n = newer[n]) {
      const next = newer[n];
      let down = 1;
      if (next >= 0) down = Math.min(Math.max((py[next] - py[n]) / length[next], 0.15), 1);
      else if (drop < 0) down = 0;
      const run = DRAIN * area[n] * down * dt;
      area[n] = (area[n] * length[n] + flow) / (length[n] + run);
      flow = run * area[n];
    }
    if (flow > 0 && drop >= 0) this.host.give(drop, flow);

    // Nothing takes the water up at its end: there it gathers in a drop of its own.
    const last = this.newest[t];
    if (drop < 0 && area[last] * length[last] > 0.35 && this.host.isInside(px[last], py[last])) {
      const own = this.host.gather(px[last], py[last], 0, 1, area[last] * length[last]);
      if (own < 0) return;
      area[last] = 0;
      this.into[t] = own;
      this.behind[own] = t;
    }
  }

  private breakUp(t: number, dt: number): void {
    const { area, length, newer, host } = this;
    const first = newer[this.oldest[t]];
    const drop = this.into[t];
    if (first >= 0 && this.breaksAt[first] < Infinity) {
      if (this.time < this.breaksAt[first]) return;
      // From neck to neck it draws together round its belly.
      const belly = newer[first];
      const side = newer[belly];
      const neck = newer[side];
      const old = this.oldest[t];
      const water = area[old] * length[old] + area[first] * length[first] + area[belly] * length[belly]
        + area[side] * length[side] + area[neck] * length[neck];
      const dx = this.px[side] - this.px[first];
      const dy = this.py[side] - this.py[first];
      const far = Math.hypot(dx, dy);
      let kept = 0;
      if (water >= NOTHING && host.isInside(this.px[belly], this.py[belly])) {
        const bead = host.gather(this.px[belly], this.py[belly], far > 0 ? dx / far : 0, far > 0 ? dy / far : 1, water);
        if (bead < 0) kept = water;
      }
      this.release(old);
      this.release(first);
      this.release(belly);
      this.release(side);
      this.oldest[t] = neck;
      length[neck] = SHORTEST;
      area[neck] = 0;
      if (kept === 0) return;
      // No room for another drop: the water stays in the trail.
      const on = newer[neck] >= 0 ? newer[neck] : neck;
      area[on] += kept / length[on];
      return;
    }

    // Only the bit next to its drop is left. While that runs on, it grows again.
    if (drop >= 0 && this.behind[drop] === t && host.isRunning(drop)) return;
    let water = 0;
    const share = 1 - Math.exp(-dt / DRAWN_IN);
    for (let n = this.oldest[t]; n >= 0; n = newer[n]) water += area[n] * length[n];
    if (drop >= 0 && water > NOTHING) {
      for (let n = this.oldest[t]; n >= 0; n = newer[n]) area[n] -= area[n] * share;
      host.give(drop, water * share);
      return;
    }
    const last = this.newest[t];
    if (drop >= 0) host.give(drop, water);
    else if (water >= NOTHING && host.isInside(this.px[last], this.py[last])) {
      if (host.gather(this.px[last], this.py[last], 0, 1, water) < 0) return;
    }
    if (drop >= 0 && this.behind[drop] === t) this.behind[drop] = -1;
    for (let n = this.oldest[t]; n >= 0; ) {
      const next = newer[n];
      this.release(n);
      n = next;
    }
    this.oldest[t] = this.newest[t] = this.into[t] = -1;
  }

  /** The pane changes its size: the trails keep their place on it, and their water. */
  public resize(kx: number, ky: number): void {
    for (let t = 0; t < this.used; t++) {
      let before = -1;
      for (let n = this.oldest[t]; n >= 0; n = this.newer[n]) {
        const water = this.area[n] * this.length[n];
        this.px[n] *= kx;
        this.py[n] *= ky;
        if (before >= 0) {
          this.length[n] = Math.max(Math.hypot(this.px[n] - this.px[before], this.py[n] - this.py[before]), SHORTEST);
        }
        this.area[n] = water / this.length[n];
        before = n;
      }
    }
  }

  // ---- Picture -------------------------------------------------------------------------------

  /** Writes all pieces of all trails for `TRAIL_VERTEX`; returns how many. */
  public draw(out: TrailPicture): number {
    let count = 0;
    for (let t = 0; t < this.used && count < MAX_TRAIL_PIECES; t++) {
      let a = this.oldest[t];
      if (a < 0) continue;
      const drop = this.into[t];
      const toDrop = drop >= 0 && this.behind[drop] === t;
      const endX = toDrop ? this.host.x[drop] : 0;
      const endY = toDrop ? this.host.y[drop] : 0;
      let ax = this.px[a];
      let ay = this.py[a];
      // Across the trail at the start of the next piece.
      let nx = 1;
      let ny = 0;
      let begun = false;
      while (count < MAX_TRAIL_PIECES) {
        const b = this.newer[a];
        if (b < 0 && !toDrop) break;
        const bx = b < 0 ? endX : this.px[b];
        const by = b < 0 ? endY : this.py[b];
        const far = Math.hypot(bx - ax, by - ay);
        if (far > 1e-3) {
          const ux = (by - ay) / -far;
          const uy = (bx - ax) / far;
          if (!begun) {
            nx = ux;
            ny = uy;
            begun = true;
          }
          // At its end the piece meets the next one halfway between their directions.
          const c = b < 0 ? -1 : this.newer[b];
          const cx = c >= 0 ? this.px[c] : toDrop ? endX : bx;
          const cy = c >= 0 ? this.py[c] : toDrop ? endY : by;
          const on = Math.hypot(cx - bx, cy - by);
          let mx = ux;
          let my = uy;
          if (b >= 0 && on > 1e-3) {
            mx -= (cy - by) / on;
            my += (cx - bx) / on;
            const m = Math.hypot(mx, my);
            if (m > 0.2) {
              mx /= m;
              my /= m;
            } else {
              mx = ux;
              my = uy;
            }
          }
          const i4 = count * 4;
          const i2 = count * 2;
          out.from[i4] = ax;
          out.from[i4 + 1] = ay;
          out.from[i4 + 2] = nx;
          out.from[i4 + 3] = ny;
          out.to[i4] = bx;
          out.to[i4 + 1] = by;
          out.to[i4 + 2] = mx;
          out.to[i4 + 3] = my;
          out.girth[i4] = this.halfWidth(a);
          out.girth[i4 + 1] = this.halfWidth(b < 0 ? a : b);
          out.girth[i4 + 2] = this.necking(a);
          out.girth[i4 + 3] = b < 0 ? 0 : this.necking(b);
          out.phase[i2] = this.quarter[a];
          out.phase[i2 + 1] = this.quarter[a] + (b < 0 ? Math.min(far / this.spacing[t], 1) : 1);
          count++;
          nx = mx;
          ny = my;
        }
        if (b < 0) break;
        a = b;
        ax = bx;
        ay = by;
      }
    }
    return count;
  }

  private halfWidth(n: number): number {
    return Math.sqrt(this.area[n] / SECTION);
  }

  /** How far it has necked (0: an even strand, 1: about to break into beads). */
  private necking(n: number): number {
    const s = Math.min(Math.max(1 - (this.breaksAt[n] - this.time) / WATER.neckSec, 0), 1);
    return s * s * (3 - 2 * s);
  }

  // ---- Bookkeeping ---------------------------------------------------------------------------

  private unusedTrail(): number {
    for (let t = 0; t < MAX_TRAILS; t++) if (this.oldest[t] < 0) return t;
    return -1;
  }

  private point(x: number, y: number): number {
    if (this.freeCount === 0) return -1;
    const n = this.free[--this.freeCount];
    this.px[n] = x;
    this.py[n] = y;
    this.area[n] = 0;
    this.length[n] = SHORTEST;
    this.breaksAt[n] = Infinity;
    this.quarter[n] = 0;
    this.newer[n] = -1;
    return n;
  }

  private release(n: number): void {
    this.free[this.freeCount++] = n;
  }
}
