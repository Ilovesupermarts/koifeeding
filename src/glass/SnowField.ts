import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { dirtOn } from './PaneWater';

const { brush: BRUSH, slide: SLIDE } = POND_CONFIG.glass.winter.snow;

/** Nothing has been taken off here, and nothing has piled up (mm). */
const WHOLE = 30;
const NOTHING = -30;
/** How far beside a lane its edge is still kept (mm). */
const REACH = 11;
/** Seconds between two rounds in which snow gathers again. */
const ROUND = 0.4;
/** Where nothing holds it up yet, a lane stays this deep (mm); once something does, it fills so many times faster. */
const UNHELD = -0.9;
const CATCHES_UP = 3;
/** Down to here snow can hang from the upper frame (mm). */
const LINTEL = 14;

const { clamp, lerp } = THREE.MathUtils;
const half = THREE.DataUtils.toHalfFloat;

/** Distance from an edge that grows into `WHOLE` where it is no longer kept: no step is seen there. */
const easeOut = (d: number): number => (d > 4 ? Math.min(d + (d - 4) ** 2 * 0.4, WHOLE) : d);

/**
 * What fingers have done to the snow on the frame. `WindowSnow` knows how deep each point of the
 * pane lies inside the outline the wind has given it; here a grid keeps how far it lies from the
 * edge of what has been brushed off (`cut`: below 0 the glass is bare), and how deep it lies in what
 * has fallen and piled up since (`heap`). A lane has two clean sides that way, however often a
 * finger comes by, and fills up again from its edges.
 *
 * Millimetres on a phone, from the top left corner. Allocates nothing except in `resize()`.
 */
export class SnowField {
  /** r: `cut`, g: `heap`, b: snow smeared over the glass (0..1), a: the outline of the wind. Its first row is the top. */
  public readonly texture = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  /** False: the snow lies as the wind has left it. */
  public touched = false;
  /** mm that the snow lies back from the outline. */
  public back = 0;
  /** Where a piece has slid off in the sun, left and right: top, bottom (mm), how far it has healed (0..1). */
  public gaps: readonly THREE.Vector4[] = [];

  public cols = 1;
  public rows = 1;
  public readonly cell: number = BRUSH.cell;
  private lay = new Float32Array(1);
  private cut = new Float32Array(1);
  private heap = new Float32Array(1);
  private film = new Float32Array(1);
  private held = new Uint8Array(1);
  private queue = new Int32Array(1);
  private pixels = new Uint16Array(4);
  private changed = false;
  private rest = 0;
  private round = 0;

  constructor() {
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
  }

  public resize(width: number, height: number, outline: (x: number, y: number) => number): void {
    this.cols = Math.ceil(width / this.cell);
    this.rows = Math.ceil(height / this.cell);
    const count = this.cols * this.rows;
    this.lay = new Float32Array(count);
    this.cut = new Float32Array(count);
    this.heap = new Float32Array(count);
    this.film = new Float32Array(count);
    this.held = new Uint8Array(count);
    this.queue = new Int32Array(count);
    this.pixels = new Uint16Array(count * 4);
    for (let i = 0; i < count; i++) {
      this.lay[i] = outline(((i % this.cols) + 0.5) * this.cell, (Math.floor(i / this.cols) + 0.5) * this.cell);
    }
    this.texture.dispose();
    this.texture.image = { data: this.pixels, width: this.cols, height: this.rows };
    this.clear();
  }

  /** All as the wind has left it. */
  public clear(): void {
    this.cut.fill(WHOLE);
    this.heap.fill(NOTHING);
    this.film.fill(0);
    for (let i = 0; i < this.lay.length; i++) this.send(i);
    this.touched = false;
    this.changed = true;
  }

  private send(i: number): void {
    this.pixels[i * 4] = half(clamp(this.cut[i], -WHOLE, WHOLE));
    this.pixels[i * 4 + 1] = half(clamp(this.heap[i], NOTHING, WHOLE));
    this.pixels[i * 4 + 2] = half(this.film[i]);
    this.pixels[i * 4 + 3] = half(clamp(this.lay[i], -WHOLE, WHOLE));
    this.changed = true;
  }

  private at(i: number): number {
    return Math.max(this.driftAt(i), this.heap[i]);
  }

  /** How deep a cell lies in the snow that has never come loose. */
  private driftAt(i: number): number {
    let deep = Math.min(this.lay[i] - this.back, this.cut[i]);
    for (let side = 0; side < this.gaps.length; side++) {
      const gap = this.gaps[side];
      if (gap.z >= 1 || deep <= 0) continue;
      const y = (Math.floor(i / this.cols) + 0.5) * this.cell;
      if (y < gap.x || y > gap.y) continue;
      const x = ((i % this.cols) + 0.5) * this.cell;
      const inward = side === 0 ? x : this.cols * this.cell - x;
      deep = Math.min(deep, gap.z * SLIDE.wide - Math.min(y - gap.x, gap.y - y, SLIDE.wide - inward));
    }
    return deep;
  }

  /** How deep a point lies in the snow (mm; below 0 outside it). */
  public depthAt(x: number, y: number): number {
    const { cols } = this;
    const u = clamp(x / this.cell - 0.5, 0, cols - 1.001);
    const v = clamp(y / this.cell - 0.5, 0, this.rows - 1.001);
    const col = Math.floor(u);
    const row = Math.floor(v);
    const i = row * cols + col;
    const fu = u - col;
    const fv = v - row;
    return lerp(lerp(this.at(i), this.at(i + 1), fu), lerp(this.at(i + cols), this.at(i + cols + 1), fu), fv);
  }

  /** The cell a point lies in: a quick look whether there can be snow near it. */
  public near(x: number, y: number): number {
    const col = clamp(Math.floor(x / this.cell), 0, this.cols - 1);
    const row = clamp(Math.floor(y / this.cell), 0, this.rows - 1);
    return this.at(row * this.cols + col);
  }

  /** Has a finger cleared this point? */
  public isBare(x: number, y: number): boolean {
    const col = clamp(Math.floor(x / this.cell), 0, this.cols - 1);
    const row = clamp(Math.floor(y / this.cell), 0, this.rows - 1);
    return this.cut[row * this.cols + col] < 0;
  }

  /** Cells within `reach` of a box; sets `box`. */
  private readonly box = { fromCol: 0, toCol: 0, fromRow: 0, toRow: 0 };
  private around(x0: number, y0: number, x1: number, y1: number, reach: number): void {
    const { cell, box } = this;
    box.fromCol = Math.max(Math.floor((Math.min(x0, x1) - reach) / cell), 0);
    box.toCol = Math.min(Math.floor((Math.max(x0, x1) + reach) / cell), this.cols - 1);
    box.fromRow = Math.max(Math.floor((Math.min(y0, y1) - reach) / cell), 0);
    box.toRow = Math.min(Math.floor((Math.max(y0, y1) + reach) / cell), this.rows - 1);
  }

  /**
   * A fingertip has slid from one point to the other, `gone` mm after it came down. `taken` hears of
   * each cell it has cleared, and how much of it was covered.
   */
  public brush(x0: number, y0: number, x1: number, y1: number, gone: number, radius: number, taken: (x: number, y: number, area: number) => void): void {
    const { cell, cols, box } = this;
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
        const d = easeOut(Math.hypot(x - x0 - wayX * along, y - y0 - wayY * along) - radius);
        const before = this.at(i);
        const { cut, heap, film } = this;
        const deeper = d < cut[i];
        if (!deeper && d >= heap[i] && (d >= 0 || film[i] === 0)) continue;
        cut[i] = Math.min(cut[i], d);
        heap[i] = Math.min(heap[i], d);
        if (d < 0 && (before > 0 || film[i] > 0)) {
          if (before > 0) taken(x, y, cell * cell * Math.min(0.45 + before * 0.25, 1));
          // Skin does not wipe clean: some of it goes under the finger and is drawn out into streaks, less each time it comes by.
          const across = far > 0.05 ? ((x - x0) * wayY - (y - y0) * wayX) / far : 0;
          const behind = far > 0.05 ? ((x - x0) * wayX + (y - y0) * wayY) / far : 0;
          const left = clamp(BRUSH.smear * (0.4 + 1.5 * dirtOn(across * 3.1 + 40, (gone + behind) * 0.22)), 0.02, 1) * Math.min(-d / 1.2, 1);
          film[i] = before > 0 || deeper ? Math.max(left, 0.02) : Math.min(film[i], left + film[i] * 0.8);
        }
        this.send(i);
      }
    }
    this.touched = true;
    this.rest = BRUSH.clearSec;
  }

  /** A clod comes to rest and is one with the snow it lies on. */
  public pile(x: number, y: number, radius: number): void {
    const { cell, cols, heap, box } = this;
    const reach = radius * 1.12;
    this.around(x, y, x, y, reach + 3);
    for (let row = box.fromRow; row <= box.toRow; row++) {
      for (let col = box.fromCol; col <= box.toCol; col++) {
        const i = row * cols + col;
        const inside = reach - Math.hypot((col + 0.5) * cell - x, (row + 0.5) * cell - y);
        // What meets fills its corner up.
        const near = Math.max(1.5 - Math.abs(inside - heap[i]), 0);
        const deep = Math.max(inside, heap[i]) + (near * near) / 6;
        if (deep <= heap[i] + 0.004) continue;
        heap[i] = deep;
        if (deep > 0) this.film[i] = 0;
        this.send(i);
      }
    }
    this.touched = true;
  }

  /** A piece between two heights comes off one side, `wide` mm at most. `edge`: how ragged its upper end is (mm). */
  public tearOff(side: number, top: number, bottom: number, wide: number, edge: (x: number) => number): void {
    const { cell, cols, cut, heap } = this;
    const width = cols * cell;
    this.around(side === 0 ? 0 : width - wide, top, side === 0 ? wide : width, bottom, REACH);
    const { box } = this;
    for (let row = box.fromRow; row <= box.toRow; row++) {
      const y = (row + 0.5) * cell;
      for (let col = box.fromCol; col <= box.toCol; col++) {
        const x = (col + 0.5) * cell;
        const inward = side === 0 ? x : width - x;
        const d = easeOut(Math.max(top + edge(x) - y, y - bottom - 3, inward - wide));
        const i = row * cols + col;
        if (d >= cut[i] && d >= heap[i]) continue;
        cut[i] = Math.min(cut[i], d);
        heap[i] = Math.min(heap[i], d);
        this.send(i);
      }
    }
    this.touched = true;
    this.rest = BRUSH.clearSec;
  }

  /** Snow gathers only on snow, or on the frame: is there any below this cell, or beside it toward the frame? */
  private isHeldUp(i: number): boolean {
    const { cols, rows } = this;
    const col = i % cols;
    const row = Math.floor(i / cols);
    if (row === 0 || row === rows - 1 || col === 0 || col === cols - 1) return true;
    if (this.isFull(i + cols) || this.isFull(col * 2 < cols ? i - 1 : i + 1)) return true;
    return row * this.cell < LINTEL && this.isFull(i - cols);
  }

  private isFull(i: number): boolean {
    return this.cut[i] >= 0 || this.heap[i] > 0;
  }

  /**
   * Snow that hangs together with nothing at the frame any more comes off as well. `falls` hears of
   * each cell of it.
   */
  public dropIsles(falls: ((x: number, y: number, area: number) => void) | null): void {
    const { cols, rows, held, queue, cut, heap } = this;
    held.fill(0);
    let end = 0;
    const count = cols * rows;
    for (let i = 0; i < count; i++) {
      const col = i % cols;
      if (i >= cols && i < count - cols && col > 0 && col < cols - 1) {
        // On to the last column of this row.
        i += cols - 2 - col;
        continue;
      }
      if (this.at(i) <= 0) continue;
      held[i] = 1;
      queue[end++] = i;
    }
    for (let k = 0; k < end; k++) {
      const i = queue[k];
      const col = i % cols;
      for (let way = 0; way < 4; way++) {
        const next = way === 0 ? i - 1 : way === 1 ? i + 1 : way === 2 ? i - cols : i + cols;
        if (next < 0 || next >= count || (way === 0 && col === 0) || (way === 1 && col === cols - 1)) continue;
        if (held[next] || this.at(next) <= 0) continue;
        held[next] = 1;
        queue[end++] = next;
      }
    }
    for (let i = 0; i < count; i++) {
      if (held[i] || this.at(i) <= 0) continue;
      falls?.(((i % cols) + 0.5) * this.cell, (Math.floor(i / cols) + 0.5) * this.cell, this.cell * this.cell);
      cut[i] = Math.min(cut[i], UNHELD);
      heap[i] = NOTHING;
      this.send(i);
    }
  }

  /** Broken snow is loose: it slumps into the gaps under it, and its lumps sink into each other. */
  public slump(): void {
    const { cols, rows, cut, heap, queue, cell } = this;
    const reach = Math.round(BRUSH.slumps / cell);
    let found = 0;
    for (let row = 1; row < rows - 1; row++) {
      for (let col = 1; col < cols - 1; col++) {
        const i = row * cols + col;
        const near = heap[i];
        if (near > 4 || (near < -BRUSH.slumps && cut[i] >= 0)) continue;
        queue[found++] = i;
      }
    }
    const { film } = this;
    for (let k = 0; k < found; k++) {
      const i = queue[k];
      const before = heap[i];
      let sum = 0;
      for (let way = 0; way < 4; way++) {
        const other = heap[way === 0 ? i - 1 : way === 1 ? i + 1 : way === 2 ? i - cols : i + cols];
        sum += other > -BRUSH.slumps * 1.5 ? other : before;
      }
      // Hollows fill up faster than lumps sink.
      const level = sum / 4 - before;
      let after = before + level * (level > 0 ? BRUSH.sinksIn : BRUSH.sinksIn * 0.2);
      // Into snow that has never moved a heap tapers off: ending there with a jump, it would be seen as a dark step.
      const fills = 1.7 - Math.max(this.driftAt(i), 0) * 1.4;
      if (after < fills) {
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
        if (sides >= 6) after = Math.min(Math.max(before + 0.8, after, -0.6), fills);
      }
      if (Math.abs(after - before) < 0.01) continue;
      heap[i] = after;
      if (after > 0) film[i] = 0;
      this.send(i);
    }
  }

  private isSnowWithin(i: number, way: number, cells: number): boolean {
    for (let k = 1; k <= cells; k++) if (this.at(i + way * k) > 0.2) return true;
    return false;
  }

  /** Time goes by: smears melt, snow gathers again (mm/s), heaps settle. `melted` hears of water left on the glass. */
  public step(dt: number, gathers: number, meltSec: number, dice: () => number, melted: (x: number, y: number, amount: number) => void): void {
    if (!this.touched) return;
    this.rest -= dt;
    this.round += dt;
    if (this.round < ROUND) return;
    const time = this.round;
    this.round = 0;
    const { lay, cut, heap, film, cols } = this;
    const grow = this.rest > 0 ? 0 : gathers * time;
    const sink = BRUSH.settles * time;
    const fade = Math.exp(-time / meltSec);
    let busy = false;
    for (let i = 0; i < cut.length; i++) {
      const isCut = cut[i] < WHOLE;
      const isHeap = heap[i] > NOTHING;
      if (!isCut && !isHeap) continue;
      if (isCut) {
        if (cut[i] >= 0 || lay[i] - this.back < -1.5) cut[i] += grow;
        else if (this.isHeldUp(i)) cut[i] += grow * CATCHES_UP;
        else cut[i] = Math.max(cut[i], Math.min(cut[i] + grow, UNHELD));
        // Nothing of the cut is left once it lies outside all the snow there can be.
        if (cut[i] > Math.max(lay[i], 0) + 6 && this.rest <= 0) cut[i] = WHOLE;
        else busy = true;
      }
      if (isHeap) {
        heap[i] -= sink;
        if (heap[i] < -6 || heap[i] < Math.min(lay[i] - this.back, cut[i]) - 6) heap[i] = NOTHING;
        else busy = true;
      }
      if (film[i] > 0) {
        const before = film[i];
        film[i] = before * fade - 0.004;
        if (film[i] < 0.03) film[i] = 0;
        if (dice() < (before - film[i]) * 0.11) melted(((i % cols) + dice()) * this.cell, (Math.floor(i / cols) + dice()) * this.cell, before);
      }
      this.send(i);
    }
    this.touched = busy;
    // A deeper drift must not come up beyond a lane that is still bare.
    if (busy && this.rest <= 0) this.dropIsles(null);
  }

  /** Sends the grid to the GPU if it has changed. */
  public write(): void {
    if (!this.changed) return;
    this.changed = false;
    this.texture.needsUpdate = true;
  }

  public dispose(): void {
    this.texture.dispose();
  }
}
