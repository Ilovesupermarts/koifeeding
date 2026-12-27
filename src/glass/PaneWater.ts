import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';

const CFG = POND_CONFIG.glass;
const WATER = CFG.water;
const RAIN = CFG.rain;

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
/** Radius (mm) up to which a running drop stays round. */
const ROUND_MAX = 2.1;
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
  /** Water owed to the track, and mm until the next bead of it breaks off. */
  private readonly owed: Float32Array;
  private readonly beadIn: Float32Array;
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
  private readonly wind = { x: 0, y: 0 };
  private readonly force = { x: 0, y: 0 };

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
    this.beadIn = floats();
    this.thread = floats();
    this.state = new Uint8Array(capacity);
    this.running = new Uint8Array(capacity);
    this.restless = new Uint8Array(capacity);
    this.into = new Int16Array(capacity);
    this.intoSerial = new Int32Array(capacity);
    this.serial = new Int32Array(capacity);
    this.next = new Int16Array(capacity);
  }

  /** Drops on the pane now. */
  public get count(): number {
    return this.alive;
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
    while (this.used > 0 && this.state[this.used - 1] !== ALIVE) this.used--;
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
      this.hit(Math.random() * w - m, Math.random() * h - m, diameter);
    }

    // Rivulets from the glass above.
    this.fromAbove += RAIN.fromAbove * (w / 100) * (rainRate / RAIN.rateMax) * dt;
    if (this.fromAbove >= 1) {
      this.fromAbove -= 1 + Math.random() * 0.6 - 0.3;
      const i = this.add(Math.random() * w - m, -m * 0.6, 9 + Math.random() * 12);
      if (i >= 0) {
        this.running[i] = 1;
        this.vy[i] = 40;
      }
    }
  }

  /** A raindrop hits the pane, spreads, and draws together again. */
  private hit(x: number, y: number, diameter: number): void {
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
      if (force > holds) {
        this.running[i] = 1;
        this.beadIn[i] = r * (1 + Math.random());
      }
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
    const dirt = 1 + WATER.dirt * (0.62 * dirtAt(x / 2.9, y / 2.9) + 0.6 * dirtAt(x / 11 + 7, y / 13 + 3));
    const wet = 1 - (1 - WATER.wetShare) * this.wetnessAt(x, y);
    return WATER.surfaceTension * 2 * WATER.hysteresis * dirt * wet;
  }

  private run(i: number, dt: number): void {
    const { x, y, vx, vy, volume, dirX, dirY, force } = this;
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
      const side = (holdLeft - holdRight) * r * 0.5;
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

      if (this.isOutside(i)) {
        this.remove(i);
        return;
      }
      // Takes in what lies on its way, however far it runs in one frame, or is taken in itself.
      this.touch(i);
      if (this.into[i] >= 0) return;
    }
    // The faster it runs, the longer the tail it draws.
    const v = Math.hypot(vx[i], vy[i]);
    const wanted = Math.min(v / 45, WATER.tailMax);
    this.tail[i] += (wanted - this.tail[i]) * (1 - Math.exp(-dt / 0.12));
    // Surface tension cannot hold much water together in the round: it runs in a long tongue.
    const tongue = 0.1 + WATER.tongue * Math.log(Math.max(PaneWater.radiusOf(volume[i]) / ROUND_MAX, 1));
    this.stretch[i] += (tongue - this.stretch[i]) * (1 - Math.exp(-dt / 0.14));
  }

  /** Water left behind: a film as thick as the drop is fast, which gathers in beads. */
  private leaveTrack(i: number, r: number, v: number, step: number): void {
    const wet = this.markTrack(this.x[i], this.y[i]);
    const capillary = (WATER.viscosity * v) / WATER.surfaceTension;
    const film = Math.min(
      1.34 * r * Math.pow(capillary, 2 / 3) * 2 * r * WATER.filmGain * (1 - 0.6 * wet) * step,
      this.volume[i] * 0.3,
    );
    this.owed[i] += film;
    this.volume[i] -= film;
    this.beadIn[i] -= step;
    if (this.beadIn[i] > 0) return;

    const spacing = r * (1.1 + 2.3 * Math.random());
    this.beadIn[i] = spacing;
    const water = this.owed[i];
    if (water < TRACE * 4) return;
    const back = r * (1 + this.tail[i]) * 0.86;
    const px = this.x[i] - this.dirX[i] * back + (Math.random() - 0.5) * r * 0.3;
    const py = this.y[i] - this.dirY[i] * back;
    const bead = this.add(px, py, water);
    this.owed[i] = 0;
    if (bead < 0) {
      // No room for another drop: the water stays where it was.
      this.volume[i] += water;
      return;
    }
    // It starts as a thread along the track and draws together a moment later (Plateau-Rayleigh).
    this.shown[bead] = water;
    this.dirX[bead] = this.dirX[i];
    this.dirY[bead] = this.dirY[i];
    // Its half length, radius × length over width^(2/3), leaves a gap to the next one.
    const longest = (spacing * 0.42) / PaneWater.radiusOf(water);
    this.stretch[bead] = Math.min(1.5 * Math.log(Math.max(longest, 1)), WATER.threadStretch);
    this.thread[bead] = 0.05 + Math.random() * 0.12;
  }

  private settle(i: number, dt: number): void {
    // A drop at rest keeps some of the shape it stopped in: its rim is stuck.
    const calm = this.thread[i] > 0 ? 0 : 1 - Math.exp(-dt / 0.16);
    const stretch = this.stretch[i];
    if (stretch > 0.24) this.stretch[i] += (0.24 - stretch) * calm;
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
    this.beadIn[i] = 0;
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
  }

  /** Has left the window, margin included. */
  private isOutside(i: number): boolean {
    const m = CFG.marginMm;
    const x = this.x[i];
    const y = this.y[i];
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

/** How fast a drop of this radius (mm) quivers (rad/s): the smaller, the stiffer. */
function springPace(radius: number): number {
  return 62 / (0.5 + radius);
}

/** Fastest a raindrop falls (m/s), and how fast one of this diameter (mm) does (Atlas). */
const TERMINAL_SPEED = 9.65;
function fallSpeed(diameter: number): number {
  return Math.max(TERMINAL_SPEED - 10.3 * Math.exp(-0.6 * diameter), 0);
}
