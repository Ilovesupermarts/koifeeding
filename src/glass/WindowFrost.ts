import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';

const FROST = POND_CONFIG.glass.winter.frost;

/** Milliseconds per frame that may go into growing the picture of the ferns. */
const BUDGET = 3;
const { stem: STEM, barbs: BARBS } = FROST;
/** How far the ice creeps in one moment of its growth, and cells in which it leaves its mark, so that others stop there (mm). */
const STEP = 0.3;
const GROUND = 0.26;
/** `level` of the barbs of a plume (the plumes themselves: 0, 1, 2). */
const BARB = 9;

const { clamp, lerp } = THREE.MathUtils;

/** A growing end of the ice (mm). */
interface Tip {
  x: number;
  y: number;
  angle: number;
  /** 1/mm. */
  bend: number;
  /** How long it may get. */
  length: number;
  wide: number;
  thick: number;
  level: number;
  name: number;
  parent: number;
  /** In steps. */
  age: number;
  owed: number;
  /** Way until its next side branch. */
  next: number;
  /** Moment at which it begins. */
  from: number;
}

/**
 * Frost flowers (*Eisblumen*): on the coldest nights the damp on the inside of the window freezes
 * into plumes that creep in from its corners and edges. It is grown as ice grows: many tips creep
 * on at once, the stems fastest; barbs leave them on both sides, some stems fork, all of them curl,
 * and each stops where it meets another. So the plumes find their shape and their borders alone.
 *
 * It is worked out once, a little in every frame, as a map of when the ice arrives at each
 * point; `grown` then tells how far it has come. It creeps on in the cold and melts back from its
 * tips in the morning.
 */
export class WindowFrost {
  /** r: when the ice gets there (0 first .. 1 last or never), g: how thick it is, b, a: which way it leans (0.5: level). */
  public readonly texture = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  /** How far the ferns have come (0..1). */
  public grown = 0;

  private goal = 0;
  private work: Generator<void, void, void> | null = null;
  private ready = false;

  constructor() {
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = true;
  }

  public resize(width: number, height: number): void {
    this.ready = false;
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
    if (!this.work || (chill === 0 && this.grown === 0)) return;
    const until = performance.now() + BUDGET;
    do {
      if (this.work.next().done) {
        this.work = null;
        this.ready = true;
      }
    } while (this.work && performance.now() < until);
  }

  /** How far they have come, for the shader: nothing before their picture is finished. */
  public get shown(): number {
    return this.ready ? this.grown : 0;
  }

  /** Lets the whole picture grow, a few moments of it at a time. */
  private *grow(width: number, height: number): Generator<void, void, void> {
    const cell = Math.max(FROST.cell, Math.sqrt((width * height) / FROST.maxCells));
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const data = new Uint8Array(cols * rows * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 255;
      data[i + 2] = data[i + 3] = 128;
    }
    const groundCols = Math.ceil(width / GROUND);
    const groundRows = Math.ceil(height / GROUND);
    const ground = new Uint16Array(groundCols * groundRows);
    const rng = createRng(width > height ? 7717 : 7703);
    yield;

    /** A bit of ice from one point to the next: a ridge of this half width, there from `t` on. */
    const ridge = (x0: number, y0: number, x1: number, y1: number, half: number, thick: number, t: number): void => {
      const wayX = x1 - x0;
      const wayY = y1 - y0;
      const way2 = wayX * wayX + wayY * wayY;
      // What is finer than a cell is drawn a cell wide, and thinner.
      const wide = Math.max(half, cell * 0.9);
      const most = 255 * thick * Math.min(half / wide, 1) ** 0.6;
      const when = Math.min(Math.round(254 * t), 254);
      const fromCol = Math.max(Math.floor((Math.min(x0, x1) - wide) / cell), 0);
      const toCol = Math.min(Math.floor((Math.max(x0, x1) + wide) / cell), cols - 1);
      const fromRow = Math.max(Math.floor((Math.min(y0, y1) - wide) / cell), 0);
      const toRow = Math.min(Math.floor((Math.max(y0, y1) + wide) / cell), rows - 1);
      for (let row = fromRow; row <= toRow; row++) {
        for (let col = fromCol; col <= toCol; col++) {
          const dx = (col + 0.5) * cell - x0;
          const dy = (row + 0.5) * cell - y0;
          const along = clamp((dx * wayX + dy * wayY) / way2, 0, 1);
          const offX = dx - wayX * along;
          const offY = dy - wayY * along;
          const d = Math.hypot(offX, offY) / wide;
          if (d >= 1) continue;
          const i = (row * cols + col) * 4;
          const high = Math.round(most * (1 - d * d));
          if (high <= data[i + 1]) continue;
          data[i] = Math.min(data[i], when);
          data[i + 1] = high;
          const lean = 114 / wide;
          data[i + 2] = Math.round(128 + offX * lean);
          data[i + 3] = Math.round(128 + offY * lean);
        }
      }
    };

    const tips = this.seeds(width, height, rng);
    let named = tips.length;
    const ticks = Math.ceil((FROST.stem.length[1] * 1.25) / STEP);
    for (let tick = 0; tick < ticks && tips.length > 0; tick++) {
      const t = tick / ticks;
      for (let n = tips.length - 1; n >= 0; n--) {
        const tip = tips[n];
        if (tick < tip.from) continue;
        const pace = tip.level === BARB ? BARBS.pace : 1;
        tip.owed += pace;
        if (tip.owed < 1) continue;
        tip.owed -= 1;
        const nx = tip.x + Math.cos(tip.angle) * STEP;
        const ny = tip.y + Math.sin(tip.angle) * STEP;
        const col = Math.floor(nx / GROUND);
        const row = Math.floor(ny / GROUND);
        const inside = col >= 0 && row >= 0 && col < groundCols && row < groundRows;
        const owner = inside ? ground[row * groundCols + col] : 0;
        const meets = owner !== 0 && owner !== tip.name && !(tip.age < 5 && (owner === tip.parent || tip.age < 2));
        if (meets || tip.age * STEP > tip.length || nx < -4 || ny < -4 || nx > width + 4 || ny > height + 4) {
          tips[n] = tips[tips.length - 1];
          tips.pop();
          continue;
        }
        const share = (tip.age * STEP) / tip.length;
        // A row of small crystals, not a drawn line.
        const grain = tip.level === BARB ? 1 - BARBS.grain * rng() : 1;
        ridge(tip.x, tip.y, nx, ny, tip.wide * (1 - 0.7 * share) * (0.6 + 0.4 * grain), tip.thick * (1 - 0.45 * share) * grain, t);
        if (inside) ground[row * groundCols + col] = tip.name;
        tip.x = nx;
        tip.y = ny;
        tip.age++;
        tip.angle += tip.bend * STEP;
        if (tip.level === BARB) {
          // Fuzz: the finest needles, too short to get in anybody's way.
          if (rng() < BARBS.fuzz) {
            const to = tip.angle + (rng() < 0.5 ? -1 : 1) * 1.05;
            const reach = 0.25 + 0.5 * rng();
            ridge(nx, ny, nx + Math.cos(to) * reach, ny + Math.sin(to) * reach, 0.05, tip.thick * 0.7, t + 0.01);
          }
          continue;
        }
        // It curls up more and more, as frost flowers do.
        tip.bend *= 1 + STEM.curl * STEP;
        tip.next -= STEP;
        if (tip.next > 0) continue;
        tip.next = BARBS.apart * (0.65 + 0.7 * rng());
        const left = tip.length - tip.age * STEP;
        const forks = tip.level < 2 && tip.age * STEP > 3 && left > 7 && rng() < STEM.forks;
        const turned = rng() < 0.5 ? -1 : 1;
        const broad = Math.min(tip.length / 26, 1);
        for (const side of [-1, 1]) {
          const child = forks && side === turned;
          tips.push({
            x: nx,
            y: ny,
            angle: tip.angle + side * (child ? 0.55 + 0.35 * rng() : BARBS.angle * (0.93 + 0.14 * rng())),
            // Barbs lean forward along the plume; a plume that leaves another curls away from it.
            bend: child ? side * STEM.bend * (0.8 + 1.4 * rng()) : -side * BARBS.bend * (0.6 + 0.8 * rng()) + tip.bend * 0.5,
            // Together they make the outline of a blade: broadest in its lower third, running out to a point.
            length: child ? left * (0.55 + 0.4 * rng()) : (0.5 + BARBS.length * broad * Math.sin(Math.PI * Math.sqrt(0.06 + 0.94 * share))) * (1 - BARBS.ragged * rng() ** 2),
            wide: child ? tip.wide * 0.85 : BARBS.wide,
            thick: child ? tip.thick * (0.75 + 0.3 * rng()) : tip.thick * (0.5 + 0.45 * rng()),
            level: child ? tip.level + 1 : BARB,
            // Barbs of one plume grow side by side and close up to one blade; other plumes stop them.
            name: child ? (named = (named % 65000) + 1) : tip.name,
            parent: tip.name,
            age: 0,
            owed: 0,
            next: 0.6,
            from: 0,
          });
        }
      }
      yield;
    }

    this.texture.dispose();
    this.texture.image = { data, width: cols, height: rows };
    this.texture.needsUpdate = true;
  }

  /** Where the ice begins: crowded in the lower corners, less in the upper ones, and here and there along the edges. */
  private seeds(width: number, height: number, rng: () => number): Tip[] {
    const { bend, wide } = STEM;
    const length = STEM.length.map((mm) => mm * (width > height ? STEM.onWide : 1));
    const tips: Tip[] = [];
    const add = (x: number, y: number, angle: number, share: number, from: number): void => {
      tips.push({
        x,
        y,
        angle,
        length: lerp(length[0], length[1], clamp(share, 0, 1)),
        bend: (rng() < 0.5 ? -1 : 1) * bend * (0.4 + 1.2 * rng()),
        wide: wide * (0.7 + 0.5 * rng()),
        // Each lies its own way, and catches more of the light or less.
        thick: 0.42 + 0.58 * rng(),
        level: 0,
        name: tips.length + 1,
        parent: 0,
        age: 0,
        owed: 0,
        next: 0.4,
        from: Math.round(from / STEP),
      });
    };
    for (const [cx, cy, share, count] of [
      [0, height, 1, 7],
      [width, height, 0.86, 6],
      [0, 0, 0.42, 4],
      [width, 0, 0.5, 4],
    ] as const) {
      const right = cx === 0 ? 1 : -1;
      const down = cy === 0 ? 1 : -1;
      for (let k = 0; k < count; k++) {
        // From points along both edges that meet here, fanning out into the pane.
        const fan = count > 1 ? (k + 0.7 * rng()) / count : 0.5;
        const reach = 17 * share;
        const x = cx + right * Math.max(1 - 2 * fan, 0) * reach;
        const y = cy + down * Math.max(2 * fan - 1, 0) * reach;
        const steep = (Math.PI / 2) * (1 - fan) * 0.8 + 0.15;
        const size = share * (1 - 0.75 * Math.abs(fan - 0.45)) + 0.25 * (rng() - 0.5);
        add(x, y, Math.atan2(down * Math.sin(steep), right * Math.cos(steep)) + (rng() - 0.5) * 0.35, size, 7 * rng());
      }
    }
    // Between the corners it grows all along the frame, short blades crowded side by side, here and there a longer one.
    const patch = (x: number, y: number, toward: number, share: number): void => {
      const count = 1 + Math.floor(rng() * 3.4);
      for (let k = 0; k < count; k++) {
        const aside = (k - count / 2) * (1.5 + 2.5 * rng());
        const along = Math.abs(Math.cos(toward)) > 0.5 ? 0 : 1;
        add(x + aside * along, y + aside * (1 - along), toward + (rng() - 0.5) * 1.9, share * (0.15 + 1.9 * rng() ** 2.2), 2 + 16 * rng());
      }
    };
    const { every } = STEM;
    for (let x = width * 0.18; x < width * 0.86; x += every * (0.25 + 1.5 * rng())) patch(x, height, -Math.PI / 2, 0.34);
    for (let y = height * 0.2; y < height * 0.9; y += every * 1.25 * (0.25 + 1.5 * rng())) {
      patch(0, y, -0.35, 0.1 + (0.26 * y) / height);
      patch(width, y + every * (rng() - 0.3), Math.PI + 0.35, 0.08 + (0.26 * y) / height);
    }
    return tips;
  }

  /** Takes the picture off the GPU and out of memory. */
  public dispose(): void {
    this.texture.dispose();
    this.texture.image = { data: new Uint8Array(4), width: 1, height: 1 };
    this.work = null;
    this.ready = false;
  }
}
