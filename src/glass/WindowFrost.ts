import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { dirtOn } from './PaneWater';

const FROST = POND_CONFIG.glass.winter.frost;

/** Milliseconds per frame that may go into growing the picture of the frost. */
const BUDGET = 4;
const { needles: NEEDLES } = FROST;
/** A needle is laid down in pieces of this length (mm). */
const STEP = 0.32;
/** How much sooner than in the middle of a side the frost begins in the corners and in the coldest spots (share of its way). */
const AHEAD = 0.7;
/** Share of the whole growth that one crystal takes for its own. */
const CRYSTAL_TIME = 0.05;

const { clamp, lerp } = THREE.MathUtils;

/** A place where a crystal begins (mm), and when (0..1). */
interface Nucleus {
  x: number;
  y: number;
  t: number;
  /** Room for it: 0 the smallest of its layer .. 1 the largest. */
  size: number;
}

/**
 * Frost flowers (*Eisblumen*): on the coldest nights the damp on the inside of the window freezes.
 * Seen from close by it is no leaf and no feather but a crust of hundreds of small crystals: sprays
 * and bundles of needles and splinters that began each at a speck of its own and lie every way, some
 * tilted, one over the other. They are packed close along the frame; toward the middle, where the
 * glass is warmer, fewer and smaller ones stand alone.
 *
 * It is worked out once, a little in every frame, as a map of when the ice arrives at each
 * point; `grown` then tells how far it has come. It creeps on in the cold, crystal by crystal, and
 * melts back from its inner edge in the morning.
 */
export class WindowFrost {
  /** r: when the ice gets there (0 first .. 1 last or never), g: how thick it is, b, a: which way it leans (0.5: level). */
  public readonly texture = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  /** How far the frost has come (0..1). */
  public grown = 0;

  private goal = 0;
  private work: Generator<void, void, void> | null = null;
  private ready = false;
  /** Share of it that is shown while it first comes into view. */
  private inView = 0;

  constructor() {
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = true;
  }

  public resize(width: number, height: number): void {
    this.ready = false;
    this.inView = 0;
    this.work = this.grow(width, height);
  }

  /** Winter begins, perhaps in the middle of a cold night. */
  public begin(chill: number): void {
    this.goal = this.grown = chill * FROST.start;
  }

  /** `chill`: 0 no frost on the window .. 1 the coldest, clearest night. */
  public step(dt: number, chill: number): void {
    this.goal = chill;
    const way = this.goal - this.grown;
    this.grown += clamp(way, -dt / FROST.thawSec, dt / FROST.growSec);
    if (this.ready) this.inView = Math.min(this.inView + dt / FROST.appearSec, 1);
    if (!this.work || (chill === 0 && this.grown === 0)) return;
    const until = performance.now() + BUDGET;
    do {
      if (this.work.next().done) {
        this.work = null;
        this.ready = true;
      }
    } while (this.work && performance.now() < until);
  }

  /** How far it has come, for the shader: nothing before its picture is finished. */
  public get shown(): number {
    return this.ready ? this.grown * this.inView * (2 - this.inView) : 0;
  }

  /** Lets the whole picture grow, a few crystals at a time. */
  private *grow(width: number, height: number): Generator<void, void, void> {
    const cell = Math.max(FROST.cell, Math.sqrt((width * height) / FROST.maxCells));
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const data = new Uint8Array(cols * rows * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 255;
      data[i + 2] = data[i + 3] = 128;
    }
    /** Which crystal lies there. */
    const owner = new Uint16Array(cols * rows);
    const rng = createRng(width > height ? 7717 : 7703);
    yield;

    let name = 0;
    /** How the crystal that is growing is tilted: its flat sides catch the light, or do not. */
    let tiltX = 0;
    let tiltY = 0;
    /** A bit of ice from one point to the next: a ridge of this half width, there from `t` on. */
    const ridge = (x0: number, y0: number, x1: number, y1: number, half: number, thick: number, t: number, flat = false): void => {
      const wayX = x1 - x0;
      const wayY = y1 - y0;
      const way2 = wayX * wayX + wayY * wayY || 1e-6;
      // What is finer than a cell is drawn a cell wide, and thinner.
      const wide = Math.max(half, cell * 0.85);
      const most = 255 * thick * Math.min(half / wide, 1) ** 0.6;
      const when = Math.min(Math.round(254 * t), 254);
      const fromCol = Math.max(Math.floor((Math.min(x0, x1) - wide) / cell), 0);
      const toCol = Math.min(Math.floor((Math.max(x0, x1) + wide) / cell), cols - 1);
      const fromRow = Math.max(Math.floor((Math.min(y0, y1) - wide) / cell), 0);
      const toRow = Math.min(Math.floor((Math.max(y0, y1) + wide) / cell), rows - 1);
      for (let row = fromRow; row <= toRow; row++) {
        for (let col = fromCol; col <= toCol; col++) {
          const at = row * cols + col;
          const i = at * 4;
          if (most <= data[i + 1]) continue;
          const dx = (col + 0.5) * cell - x0;
          const dy = (row + 0.5) * cell - y0;
          const along = Math.min(Math.max((dx * wayX + dy * wayY) / way2, 0), 1);
          const offX = dx - wayX * along;
          const offY = dy - wayY * along;
          const d2 = (offX * offX + offY * offY) / (wide * wide);
          if (d2 >= 1) continue;
          const high = Math.round(most * (flat ? Math.min(1.6 * (1 - d2), 1) * (0.75 + 0.25 * rng()) : 1 - d2));
          if (high <= data[i + 1]) continue;
          data[i] = Math.min(data[i], when);
          data[i + 1] = high;
          const lean = (flat ? 12 : 76) / wide;
          data[i + 2] = Math.round(128 + offX * lean + tiltX);
          data[i + 3] = Math.round(128 + offY * lean + tiltY);
          owner[at] = name;
        }
      }
    };
    /** It lies over others and takes the light from them. */
    const shade = (x: number, y: number, reach: number): void => {
      const fromCol = Math.max(Math.floor((x - reach) / cell), 0);
      const toCol = Math.min(Math.floor((x + reach) / cell), cols - 1);
      const fromRow = Math.max(Math.floor((y - reach) / cell), 0);
      const toRow = Math.min(Math.floor((y + reach) / cell), rows - 1);
      for (let row = fromRow; row <= toRow; row++) {
        for (let col = fromCol; col <= toCol; col++) {
          const at = row * cols + col;
          if (owner[at] === 0 || owner[at] === name) continue;
          const d = Math.hypot((col + 0.5) * cell - x, (row + 0.5) * cell - y) / reach;
          if (d < 1) data[at * 4 + 1] *= 1 - FROST.shaded * (1 - d) * 0.5;
        }
      }
    };

    // The crystal's own frame: it is seen from the side, so its angles are never quite those of a star.
    let squash = 1;
    let axisX = 1;
    let axisY = 0;
    /** At which angle side needles leave theirs. */
    let fork = 1;
    const turned = (angle: number): readonly [number, number] => {
      const x = Math.cos(angle);
      const y = Math.sin(angle);
      const off = (x * axisX + y * axisY) * (1 - squash);
      return [x - axisX * off, y - axisY * off];
    };
    /** One needle; `left`, `right`: how much grows from it on either side (0: nothing). */
    const needle = (
      x: number, y: number, angle: number, bend: number, length: number, wide: number, thick: number, t: number, level: number, left: number, right: number,
    ): void => {
      let next = NEEDLES.apart * (0.4 + rng());
      const piece = level > 1 ? STEP * 2.2 : STEP;
      for (let along = 0; along < length; along += piece) {
        const [dirX, dirY] = turned(angle);
        const step = Math.min(piece, length - along);
        const nx = x + dirX * step;
        const ny = y + dirY * step;
        if (nx < -2 || ny < -2 || nx > width + 2 || ny > height + 2) return;
        const share = along / length;
        // Where another one stands as high, it stops.
        const col = Math.floor(nx / cell);
        const row = Math.floor(ny / cell);
        if (col >= 0 && row >= 0 && col < cols && row < rows) {
          const at = row * cols + col;
          if (owner[at] !== 0 && owner[at] !== name && data[at * 4 + 1] > 255 * thick * 0.72 && along > 0.4) return;
        }
        if (level === 0 && thick > 0.4) shade(nx, ny, FROST.shade * (1.2 - 0.6 * share));
        const grain = 0.7 + 0.3 * rng();
        const now = t + CRYSTAL_TIME * share;
        if (level > 0) ridge(x, y, nx, ny, NEEDLES.web[0] * (1 - 0.5 * share), thick * NEEDLES.web[1] * grain, now, true);
        ridge(x, y, nx, ny, wide * (1 - 0.6 * share), thick * (1 - 0.3 * share) * grain, now);
        x = nx;
        y = ny;
        angle += bend * step;
        if (level > 1) continue;
        next -= step;
        while (next <= 0) {
          next += NEEDLES.apart * (level === 0 ? 0.45 + 1.1 * rng() : 0.8 + 1.4 * rng());
          // They fill the room up to the next arm, and run out toward the tip.
          const room = Math.min(0.75 * (length - along), 0.75 * along + 0.3);
          for (const [way, much] of [[-1, left], [1, right]] as const) {
            const reach = room * much * (0.12 + 0.88 * rng() ** NEEDLES.uneven);
            if (reach < 0.16) continue;
            const long = level === 0 && reach > 1.1 && rng() < 0.3;
            needle(x, y, angle + way * (fork + 0.3 * (rng() - 0.5)), bend * 0.5, reach, NEEDLES.wide * (long ? 1.3 : 1), thick * (0.5 + 0.5 * rng()),
              t + CRYSTAL_TIME * share, long ? 1 : 2, long ? 0.7 * rng() : 0, long ? 0.7 * rng() : 0);
          }
        }
      }
    };

    // The finest of it: a crust of grains along the frame. (Its edge is worked out at every eighth cell.)
    const coarse = 8;
    const wide = Math.ceil(cols / coarse) + 2;
    let above = new Float32Array(wide);
    let below = new Float32Array(wide);
    const arrivals = (into: Float32Array, row: number): void => {
      for (let k = 0; k < wide; k++) into[k] = this.arrival(k * coarse * cell, row * cell, width, height);
    };
    arrivals(below, 0);
    for (let row = 0; row < rows; row++) {
      const part = (row % coarse) / coarse;
      if (part === 0) {
        [above, below] = [below, above];
        arrivals(below, row + coarse);
        yield;
      }
      for (let col = 0; col < cols; col++) {
        const k = Math.floor(col / coarse);
        const off = (col % coarse) / coarse;
        const t = lerp(lerp(above[k], above[k + 1], off), lerp(below[k], below[k + 1], off), part);
        if (t >= FROST.grains.reach) continue;
        const i = (row * cols + col) * 4;
        data[i] = Math.max(Math.round(254 * t), 0);
        data[i + 1] = Math.round(255 * FROST.grains.thick * (0.3 + 0.7 * rng()) * Math.min((FROST.grains.reach - t) / FROST.grains.thins, 1));
        data[i + 2] = Math.round(128 + 90 * (rng() - 0.5));
        data[i + 3] = Math.round(128 + 90 * (rng() - 0.5));
      }
    }

    for (const layer of FROST.layers) {
      const nuclei = this.nuclei(width, height, layer, rng);
      for (const [k, seed] of nuclei.entries()) {
        if (k % 2 === 0) yield;
        const col = clamp(Math.floor(seed.x / cell), 0, cols - 1);
        const row = clamp(Math.floor(seed.y / cell), 0, rows - 1);
        const under = row * cols + col;
        const { x, y, t } = seed;
        // Here it has grown thick, there it is thin.
        const thick = lerp(layer.thick[0], layer.thick[1], rng()) * clamp(0.82 + 0.5 * dirtOn(x * 1.1 + 90, y * 1.1 + 20), 0.5, 1);
        // Nothing takes hold on a crystal that is as high.
        if (data[under * 4 + 1] > 255 * thick * 0.6) continue;
        name = (name % 65000) + 1;
        const size = lerp(layer.size[0], layer.size[1], seed.size * rng() ** 1.7);
        const tilt = rng() * Math.PI * 2;
        const steep = 50 * rng(); // (with the slope of a ridge, 76, still within a byte)
        tiltX = Math.cos(tilt) * steep;
        tiltY = Math.sin(tilt) * steep;
        squash = 0.45 + 0.55 * rng();
        const axis = rng() * Math.PI;
        axisX = Math.cos(axis);
        axisY = Math.sin(axis);
        fork = 0.62 + 0.55 * rng();
        const angle = rng() * Math.PI * 2;
        const alone = t > FROST.sprays;
        const kind = rng() * (alone ? FROST.splinters + FROST.bundles : 1);
        if (kind < FROST.splinters) {
          // Splinters: short and stout, alone or in twos and threes.
          for (let n = 1 + Math.floor(rng() * 3); n > 0; n--) {
            needle(x + (rng() - 0.5) * 0.8, y + (rng() - 0.5) * 0.8, rng() * Math.PI * 2, 0, 0.5 + size * 0.3 * rng(), 0.05 + 0.06 * rng(), thick, t, 2, 0, 0);
          }
        } else if (kind < FROST.splinters + FROST.bundles) {
          // A bundle of needles, side by side or fanning out a little.
          const fan = 0.05 + 0.4 * rng() ** 2;
          const count = 4 + Math.floor(rng() * 9);
          const across = size * (0.1 + 0.16 * rng());
          const bend = (rng() - 0.5) * 0.06;
          for (let n = 0; n < count; n++) {
            const off = (n + rng()) / count - 0.5;
            const back = (rng() - 0.5) * size * 0.4;
            needle(
              x - Math.sin(angle) * off * across + Math.cos(angle) * back, y + Math.cos(angle) * off * across + Math.sin(angle) * back,
              angle + off * fan * 2 + (rng() - 0.5) * 0.06, bend, size * (0.35 + 0.65 * rng()), 0.06 + 0.07 * rng(), thick * (0.5 + 0.5 * rng()), t, 1,
              FROST.fuzz * rng(), FROST.fuzz * rng(),
            );
          }
        } else {
          // A spray: some of the six arms of a star, unequal, and barer on one side than on the other.
          let arms = 0;
          for (let arm = 0; arm < 6; arm++) {
            if (rng() > 0.5 && !(arm > 3 && arms < 2)) continue;
            arms++;
            needle(x, y, angle + (arm * Math.PI) / 3, (rng() - 0.5) * 0.1, size * (0.25 + 0.75 * rng()), 0.055 + 0.05 * rng(), thick, t, 0, rng() < 0.25 ? 0 : 0.3 + 0.9 * rng(), rng() < 0.25 ? 0 : 0.3 + 0.9 * rng());
          }
        }
      }
    }

    // Beside the ice the time of its arrival runs on, or thin needles would lose their flanks.
    const spread = (at: number, from: number): void => {
      if (data[at * 4 + 1] === 0 && data[from * 4] < data[at * 4]) data[at * 4] = data[from * 4];
    };
    for (let row = 1; row < rows - 1; row++) {
      for (let col = 1; col < cols; col++) {
        spread(row * cols + col, row * cols + col - 1);
        spread(row * cols + col, (row - 1) * cols + col);
      }
      if (row % 60 === 0) yield;
    }
    for (let row = rows - 2; row > 0; row--) {
      for (let col = cols - 2; col >= 0; col--) {
        spread(row * cols + col, row * cols + col + 1);
        spread(row * cols + col, (row + 1) * cols + col);
      }
      if (row % 60 === 0) yield;
    }

    this.texture.dispose();
    this.texture.image = { data, width: cols, height: rows };
    this.texture.needsUpdate = true;
  }

  /** When the frost gets to a point (0 .. 1 while it grows): how far it lies from the frame, in shares of the way it goes there. */
  private arrival(x: number, y: number, width: number, height: number): number {
    const size = width > height ? FROST.onWide : 1;
    const side = lerp(FROST.side[0], FROST.side[1], y / height) * size;
    // In the corners the cold comes from two sides.
    const cold = Math.exp(-x / side) + Math.exp((x - width) / side) + Math.exp((y - height) / (FROST.sill * size)) + Math.exp(-y / (FROST.lintel * size));
    // Lobes of all shapes: turned and bent, so that the grid of the noise shows in no straight edge.
    const u = (x * 11) / FROST.raggedLength;
    const v = (y * 11) / FROST.raggedLength;
    const bentU = u + 4.5 * dirtOn(u * 0.8 + 130, v * 0.8 + 70);
    const bentV = v + 4.5 * dirtOn(u * 0.8 + 20, v * 0.8 + 210);
    const uneven = dirtOn(0.81 * bentU + 0.59 * bentV + 40, 0.81 * bentV - 0.59 * bentU + 90);
    return (FROST.ragged * uneven - Math.log(cold) + AHEAD) / (1 + AHEAD);
  }

  /** Where crystals begin, the earliest first: crowded along the frame, most of all in the lower corners, ever fewer inward. */
  private nuclei(width: number, height: number, layer: (typeof FROST.layers)[number], rng: () => number): Nucleus[] {
    const found: Nucleus[] = [];
    const { apart } = layer;
    for (let gy = 0; gy < height; gy += apart) {
      for (let gx = 0; gx < width; gx += apart) {
        const x = gx + rng() * apart;
        const y = gy + rng() * apart;
        const chance = rng();
        const room = rng();
        const t = this.arrival(x, y, width, height);
        if (t > 1) continue;
        const crowd = t < layer.crowded ? 1 : lerp(1, layer.last, (t - layer.crowded) / (1 - layer.crowded));
        if (chance > crowd) continue;
        found.push({ x, y, t: clamp(t, 0, 1) * (1 - CRYSTAL_TIME * 2), size: room * (0.35 + 0.65 * crowd) });
      }
    }
    return found.sort((a, b) => a.t - b.t);
  }

  /** Takes the picture off the GPU and out of memory. */
  public dispose(): void {
    this.texture.dispose();
    this.texture.image = { data: new Uint8Array(4), width: 1, height: 1 };
    this.work = null;
    this.ready = false;
  }
}
