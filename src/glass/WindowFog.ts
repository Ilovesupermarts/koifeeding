import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { dirtOn, type Condensate } from './PaneWater';

const FOG = POND_CONFIG.glass.winter.fog;
const UNDER_SNOW = POND_CONFIG.glass.winter.snow.fog;

/** A share of the rows is worked out in each frame, all of them in this many. */
const SLICES = 8;
/** What is thinner than this does not count as fog (for beads). */
const THIN = 0.12;

/**
 * The fogged-up window: water that has condensed on the cold glass in drops too small to see, so
 * that the pond behind them is a blur. It is water like any other: a finger or a running drop picks
 * up what lies on its way (`sweep()`), and it comes back slowly, on the thin film they leave sooner
 * than on clear glass, sooner in the cold than in the sun.
 *
 * A fine grid of thicknesses (0 clear .. 1), kept in memory and sent to the GPU as `texture`.
 * Millimetres from the top left corner of the pane. Allocates nothing except in `resize()`.
 */
export class WindowFog implements Condensate {
  /** Thickness in 8 bits; its first row is the top of the pane. */
  public readonly texture = new THREE.DataTexture(new Uint8Array(1), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);

  private width = 1;
  private height = 1;
  private cell: number = FOG.cell;
  private cols = 1;
  private rows = 1;
  private pixels = new Uint8Array(1);
  private amount = new Float32Array(1);
  /** How thick it gets here when it is as cold as can be, and how fast compared with other places. */
  private goal = new Float32Array(1);
  private pace = new Float32Array(1);
  private frame = 0;

  constructor() {
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
  }

  /** `insulated`: how thick the snow lies on the other side of the glass (0..1), which keeps it warmer. */
  public resize(width: number, height: number, insulated: (x: number, y: number) => number): void {
    const { cols, rows, amount } = this;
    this.width = width;
    this.height = height;
    this.cell = Math.max(FOG.cell, Math.sqrt((width * height) / FOG.maxCells));
    this.cols = Math.ceil(width / this.cell);
    this.rows = Math.ceil(height / this.cell);
    const count = this.cols * this.rows;
    this.amount = new Float32Array(count);
    this.goal = new Float32Array(count);
    this.pace = new Float32Array(count);
    this.pixels = new Uint8Array(count);
    for (let row = 0, i = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++, i++) {
        const x = (col + 0.5) * this.cell;
        const y = (row + 0.5) * this.cell;
        this.goal[i] = this.goalAt(x, y) * (1 - (1 - UNDER_SNOW) * insulated(x, y));
        this.pace[i] = 1 + 0.45 * dirtOn(x * 0.4 + 90, y * 0.4);
        // It keeps its place on the screen.
        const from = Math.floor((row / this.rows) * rows) * cols + Math.floor((col / this.cols) * cols);
        this.amount[i] = amount[from];
        this.pixels[i] = Math.round(amount[from] * 255);
      }
    }
    // Its size on the GPU cannot change: the old picture goes, the new one is sent.
    this.texture.dispose();
    this.texture.image = { data: this.pixels, width: this.cols, height: this.rows };
    this.texture.needsUpdate = true;
  }

  private goalAt(x: number, y: number): number {
    const sides = Math.exp(-x / FOG.sideReach) + Math.exp(-(this.width - x) / FOG.sideReach);
    const sill = Math.exp(-(this.height - y) / FOG.sillReach);
    const near = Math.min(sides + sill, 1);
    const down = Math.min(y / (this.height * FOG.topReach), 1);
    const warm = FOG.top + (1 - FOG.top) * down * down * (3 - 2 * down);
    const patchy = 1 + FOG.patches * dirtOn((x * 8) / FOG.patchSize, (y * 8) / FOG.patchSize);
    return Math.min((FOG.middle + (FOG.rim - FOG.middle) * near) * warm * patchy, 1);
  }

  /** Fog as it is a while after the window has begun to cool down. */
  public begin(level: number): void {
    for (let i = 0; i < this.amount.length; i++) {
      this.amount[i] = this.goal[i] * level * FOG.start;
      this.pixels[i] = Math.round(this.amount[i] * 255);
    }
    this.texture.needsUpdate = true;
  }

  /** `level`: how thick it gets now (share); `pace`: how fast it grows (1/s). */
  public step(dt: number, level: number, pace: number): void {
    const { cols, amount, goal, pixels } = this;
    const slice = this.frame++ % SLICES;
    const h = dt * SLICES;
    const grow = pace * h;
    const clear = 1 - Math.exp(-0.12 * h);
    for (let row = slice; row < this.rows; row += SLICES) {
      for (let i = row * cols, end = i + cols; i < end; i++) {
        const most = goal[i] * level;
        const a = amount[i];
        // Vapour settles on the drops that are there: slow on clear glass, then ever faster, until
        // there is no more to come.
        if (a < most) amount[i] = Math.min(a + (a + FOG.seed) * (1 - a / most) * grow * this.pace[i], most);
        else amount[i] = a - (a - most) * clear;
        pixels[i] = Math.round(amount[i] * 255);
      }
    }
    this.texture.needsUpdate = true;
  }

  public amountAt(x: number, y: number): number {
    const col = Math.floor(x / this.cell);
    const row = Math.floor(y / this.cell);
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return 0;
    const a = this.amount[row * this.cols + col];
    return a > THIN ? a : 0;
  }

  public sweep(x0: number, y0: number, x1: number, y1: number, radius: number, finger: boolean): number {
    const { cell, cols, amount, pixels } = this;
    const wayX = x1 - x0;
    const wayY = y1 - y0;
    const way2 = wayX * wayX + wayY * wayY;
    const far = Math.sqrt(way2);
    // One cell's width at least is soft: a drop smaller than that thins the fog out.
    const inner = Math.max(radius - (finger ? radius * 0.14 : 0) - cell * 0.5, 0);
    const outer = Math.max(radius + cell * 0.5, cell * 0.8);
    const ridge = finger ? FOG.ridge : 0;
    const reach = outer + ridge;
    const fromCol = Math.max(Math.floor((Math.min(x0, x1) - reach) / cell), 0);
    const toCol = Math.min(Math.floor((Math.max(x0, x1) + reach) / cell), cols - 1);
    const fromRow = Math.max(Math.floor((Math.min(y0, y1) - reach) / cell), 0);
    const toRow = Math.min(Math.floor((Math.max(y0, y1) + reach) / cell), this.rows - 1);
    let taken = 0;
    for (let row = fromRow; row <= toRow; row++) {
      const dy = (row + 0.5) * cell - y0;
      for (let col = fromCol; col <= toCol; col++) {
        const i = row * cols + col;
        const a = amount[i];
        if (a <= 0) continue;
        const dx = (col + 0.5) * cell - x0;
        const at = way2 > 0 ? Math.min(Math.max((dx * wayX + dy * wayY) / way2, 0), 1) : 0;
        const d = Math.hypot(dx - wayX * at, dy - wayY * at);
        if (d >= outer) {
          // Beside its way the water stands a little higher: finest drops, pushed together there.
          const goal = this.goal[i];
          if (d >= reach || a < goal * 0.4) continue;
          const uneven = 0.32 + 0.5 * dirtOn((col + 0.5) * cell * 0.9 + 20, (row + 0.5) * cell * 0.9);
          const heaped = goal + (1 - goal) * (1 - (d - outer) / ridge) * uneven;
          if (heaped <= a) continue;
          taken -= heaped - a;
          amount[i] = heaped;
          pixels[i] = Math.round(heaped * 255);
          continue;
        }
        const cover = d <= inner ? 1 : (outer - d) / (outer - inner);
        let left = a * (1 - cover);
        if (finger && far > 0) {
          // The skin is not smooth: it leaves fine streaks along its way.
          const across = (dx * wayY - dy * wayX) / far;
          const streak = dirtOn(across * 2.6 + 50, (dx * wayX + dy * wayY) / (far * 14));
          left += Math.min(a, FOG.streaks * Math.max(streak, 0)) * cover;
        }
        if (left >= a) continue;
        taken += a - left;
        amount[i] = left;
        pixels[i] = Math.round(left * 255);
      }
    }
    return Math.max(taken, 0) * cell * cell * FOG.film;
  }

  /** Takes the picture off the GPU (sent again when it is next drawn). */
  public dispose(): void {
    this.texture.dispose();
  }
}
