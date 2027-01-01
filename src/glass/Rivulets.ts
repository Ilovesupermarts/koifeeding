import { POND_CONFIG } from '../config/pondConfig';

const WATER = POND_CONFIG.glass.water;

/** Speed (mm/s) at which a film runs down upright glass = DRAIN × (its thickness in mm)². */
const DRAIN = WATER.weight / (3 * WATER.viscosity);

/** Points on all trails, and trails, at most. */
const MAX_POINTS = 2800;
export const MAX_TRAIL_PIECES = MAX_POINTS;
const MAX_TRAILS = 240;
/** Points from one neck to the next: neck, side, belly, side. */
const QUARTERS = 4;
/** Shortest piece of trail and narrowest half width (mm): nothing is divided by less. */
const SHORTEST = 0.05;
/** Seconds in which the last bit of a trail is drawn into its drop once that has stopped. */
const DRAWN_IN = 0.5;
/** Less water than this (mm³) is nothing. */
const NOTHING = 0.004;

/** The drops of the pane, as the trails see them. */
export interface TrailHost {
  readonly x: Float32Array;
  readonly y: Float32Array;
  isRunning(i: number): boolean;
  /** Half the width (mm) it is drawn with. */
  halfWidth(i: number): number;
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
 * A running drop leaves a band of water behind, nearly as wide as itself and along the very way it
 * took: a thin flat film between two rims. The film drains after the drop under its own weight,
 * thick parts fast and thin ones slowly. Its rims draw in until they catch on the dirt of the glass,
 * here sooner, there later: that is what makes the edges of an old track uneven. There it stays for
 * seconds, and other drops follow it. At last it necks and breaks up into beads, from the far end on
 * (Plateau-Rayleigh).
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
  /** Half its width (mm), and where its rims will catch as they draw in. */
  private readonly half = new Float32Array(MAX_POINTS);
  private readonly caught = new Float32Array(MAX_POINTS);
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

  // ---- A drop runs ---------------------------------------------------------------------------

  /** The drop has come far enough for the next point of its trail: how far that is (mm). */
  public isDue(drop: number): boolean {
    const t = this.behind[drop];
    if (t < 0) return true;
    const n = this.newest[t];
    return Math.hypot(this.host.x[drop] - this.px[n], this.host.y[drop] - this.py[n]) >= this.spacing[t];
  }

  /**
   * Lays the trail of a drop on to where it is now, `half` its width (mm); its rims will draw in to
   * the share `grip` of that. Returns how much of the water is still the drop's (all of it where a
   * trail begins), or -1 if there is no room for another point.
   */
  public lay(drop: number, water: number, half: number, grip: number): number {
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
      this.vary(t, half);
      return water;
    }
    const n = this.point(x, y);
    if (n < 0) return -1;
    const last = this.newest[t];
    this.length[n] = Math.max(Math.hypot(x - this.px[last], y - this.py[last]), SHORTEST);
    this.area[n] = water / this.length[n];
    this.half[n] = half;
    this.caught[n] = half * grip;
    this.quarter[n] = (this.quarter[last] + 1) % QUARTERS;
    this.newer[last] = n;
    this.newest[t] = n;
    if (this.quarter[n] === 0) {
      this.complete(t);
      this.vary(t, half);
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

  private vary(t: number, half: number): void {
    this.spacing[t] = Math.max(half, 0.6) * (0.95 + Math.random() * 0.6);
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

  /** What lies under something flat, within `reach` of (x, y). */
  public takeAt(x: number, y: number, reach: number, covers: (x: number, y: number) => boolean): number {
    let water = 0;
    for (let t = 0; t < this.used; t++) {
      for (let n = this.oldest[t]; n >= 0; n = this.newer[n]) {
        if (this.area[n] === 0 || Math.abs(this.px[n] - x) > reach || Math.abs(this.py[n] - y) > reach) continue;
        if (!covers(this.px[n], this.py[n])) continue;
        water += this.area[n] * this.length[n];
        this.area[n] = this.half[n] = this.caught[n] = 0;
      }
    }
    return water;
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
      this.area[n] = this.half[n] = this.caught[n] = 0;
    }
    return water;
  }

  // ---- The trails by themselves --------------------------------------------------------------

  /** `ageing`: how much faster than on a calm pane trails break up. */
  public step(dt: number, ageing: number): void {
    this.time += dt * ageing;
    const drawIn = 1 - Math.exp(-dt / WATER.trailDrawInSec);
    for (let t = 0; t < this.used; t++) {
      if (this.oldest[t] < 0) continue;
      for (let n = this.oldest[t]; n >= 0; n = this.newer[n]) this.half[n] += (this.caught[n] - this.half[n]) * drawIn;
      this.drain(t, dt);
      this.breakUp(t, dt);
    }
    while (this.used > 0 && this.oldest[this.used - 1] < 0) this.used--;
  }

  /** Runs down along the trail and into its drop. Implicit: stable however fast it runs. */
  private drain(t: number, dt: number): void {
    const { px, py, area, half, length, newer } = this;
    const drop = this.into[t];
    let flow = 0;
    for (let n = this.oldest[t]; n >= 0; n = newer[n]) {
      const next = newer[n];
      let down = 1;
      if (next >= 0) down = Math.min(Math.max((py[next] - py[n]) / length[next], 0.15), 1);
      else if (drop < 0) down = 0;
      const run = DRAIN * (area[n] / (2 * Math.max(half[n], SHORTEST))) ** 2 * down * dt;
      area[n] = (area[n] * length[n] + flow) / (length[n] + run);
      flow = run * area[n];
    }
    if (flow > 0 && drop >= 0) this.host.give(drop, flow);

    // Nothing takes the water up at its end: there it gathers in a drop of its own.
    const last = this.newest[t];
    if (drop < 0 && area[last] * length[last] > 0.35 && this.host.isInside(px[last], py[last])) {
      const own = this.host.gather(px[last], py[last], 0, 1, area[last] * length[last]);
      if (own < 0) return;
      area[last] = this.half[last] = this.caught[last] = 0;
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
      area[neck] = this.half[neck] = this.caught[neck] = 0;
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
      for (let n = this.oldest[t]; n >= 0; n = newer[n]) {
        area[n] -= area[n] * share;
        this.half[n] -= this.half[n] * share;
        this.caught[n] -= this.caught[n] * share;
      }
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
      const endHalf = toDrop ? this.host.halfWidth(drop) : 0;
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
          out.from[i4] = ax;
          out.from[i4 + 1] = ay;
          out.from[i4 + 2] = nx;
          out.from[i4 + 3] = ny;
          out.to[i4] = bx;
          out.to[i4 + 1] = by;
          out.to[i4 + 2] = mx;
          out.to[i4 + 3] = my;
          const last = b < 0 ? a : b;
          // One that ends beside its drop, or in no drop at all, tapers off.
          const ends = b >= 0 && c < 0 && !toDrop;
          out.girth[i4] = this.half[a];
          out.girth[i4 + 1] = ends ? 0 : this.half[last];
          out.girth[i4 + 2] = this.necking(a);
          out.girth[i4 + 3] = b < 0 ? 0 : this.necking(b);
          out.phase[i4] = this.quarter[a];
          out.phase[i4 + 1] = this.quarter[a] + (b < 0 ? Math.min(far / this.spacing[t], 1) : 1);
          // It passes into its drop without an edge.
          out.phase[i4 + 2] = this.rise(a) * (toDrop ? risesTo(Math.hypot(endX - ax, endY - ay), endHalf) : 1);
          out.phase[i4 + 3] = ends ? 0 : this.rise(last) * (toDrop ? risesTo(Math.hypot(endX - bx, endY - by), endHalf) : 1);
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

  /** Height of its rims over half its width: a full band stands higher than one that has drained. */
  private rise(n: number): number {
    const [low, high] = WATER.trailRise;
    const thick = this.area[n] / (2 * Math.max(this.half[n], SHORTEST));
    return low + (high - low) * Math.min(thick / WATER.trailFilm, 1);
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
    this.half[n] = 0;
    this.caught[n] = 0;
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

/** Share of its height that a trail has at this distance (mm) from the middle of its drop. */
function risesTo(distance: number, dropHalf: number): number {
  const s = Math.min(Math.max((distance / Math.max(dropHalf, SHORTEST) - 0.5) / 1.3, 0), 1);
  return s * s * (3 - 2 * s);
}
