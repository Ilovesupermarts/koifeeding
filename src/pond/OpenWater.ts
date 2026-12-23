import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';
import { pondHalfWidthAtZ } from '../utils/pondFrustum';

/** Something that stands in a koi's way, as a circle. */
export interface Obstacle {
  x: number;
  z: number;
  radius: number;
}

const DIAGONAL = Math.SQRT2;

/**
 * Knows the way back to open water from anywhere in the pond: round the stones that stand out of
 * the water, never through them. Without it a koi behind a boulder steers straight for the middle
 * of the pond and stays wedged between the stones.
 *
 * Open water is inside the koi's steering margins and `openWater.gap` clear of every stone. A grid
 * holds the length of the shortest way there from each cell; the way itself is its downhill slope.
 */
export class OpenWater {
  private distances = new Float32Array(0);
  private columns = 0;
  private rows = 0;
  private left = 0;
  private top = 0;

  public rebuild(bounds: PondBounds, obstacles: readonly Obstacle[]): void {
    const { cell, gap, passGap, stoneCost } = POND_CONFIG.koi.openWater;
    const reachX = Math.max(bounds.topHalfWidth, bounds.bottomHalfWidth) + 1.6;
    this.left = -reachX;
    this.top = bounds.topZ - 1.6;
    this.columns = Math.ceil((2 * reachX) / cell) + 1;
    this.rows = Math.ceil((bounds.bottomZ + 1.6 - this.top) / cell) + 1;
    const { columns, rows } = this;
    const d = (this.distances = new Float32Array(columns * rows));
    const cost = new Float32Array(columns * rows);
    // The same margins as `KoiSystem.update()`.
    const minZ = Math.min(-1.45, bounds.topZ * 0.8);
    const maxZ = Math.max(1.45, bounds.bottomZ * 0.8);
    for (let r = 0; r < rows; r++) {
      const z = this.top + r * cell;
      const marginX = Math.max(1.05, pondHalfWidthAtZ(bounds, z) * 0.8);
      for (let c = 0; c < columns; c++) {
        const x = this.left + c * cell;
        let room = Infinity;
        for (const o of obstacles) room = Math.min(room, Math.hypot(x - o.x, z - o.z) - o.radius);
        const open = room >= gap && Math.abs(x) <= marginX && z >= minZ && z <= maxZ;
        d[r * columns + c] = open ? 0 : 1e6;
        cost[r * columns + c] = room >= passGap ? cell : cell * stoneCost;
      }
    }
    // Sweep back and forth until no way gets shorter.
    for (let sweep = 0, changed = true; sweep < 40 && changed; sweep++) {
      changed = false;
      const forward = sweep % 2 === 0;
      for (let n = 0; n < d.length; n++) {
        const i = forward ? n : d.length - 1 - n;
        const c = i % columns;
        const r = (i - c) / columns;
        let best = d[i];
        for (let dr = -1; dr <= 1; dr++) {
          if (r + dr < 0 || r + dr >= rows) continue;
          for (let dc = -1; dc <= 1; dc++) {
            if ((dr === 0 && dc === 0) || c + dc < 0 || c + dc >= columns) continue;
            best = Math.min(best, d[i + dr * columns + dc] + cost[i] * (dr !== 0 && dc !== 0 ? DIAGONAL : 1));
          }
        }
        if (best < d[i] - 1e-5) {
          d[i] = best;
          changed = true;
        }
      }
    }
  }

  /** Length of the way from (x, z) to open water: 0 where the koi is in it already. */
  public distanceAt(x: number, z: number): number {
    const { cell } = POND_CONFIG.koi.openWater;
    const u = THREE.MathUtils.clamp((x - this.left) / cell, 0, this.columns - 1.001);
    const v = THREE.MathUtils.clamp((z - this.top) / cell, 0, this.rows - 1.001);
    const c = Math.floor(u);
    const r = Math.floor(v);
    const i = r * this.columns + c;
    const d = this.distances;
    return THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(d[i], d[i + 1], u - c),
      THREE.MathUtils.lerp(d[i + this.columns], d[i + this.columns + 1], u - c),
      v - r,
    );
  }

  /** Writes the direction (x, z) of the way to open water; zero where there is nowhere to go. */
  public wayFrom(x: number, z: number, out: THREE.Vector2): THREE.Vector2 {
    const { cell } = POND_CONFIG.koi.openWater;
    out.set(
      this.distanceAt(x - cell, z) - this.distanceAt(x + cell, z),
      this.distanceAt(x, z - cell) - this.distanceAt(x, z + cell),
    );
    const length = out.length();
    return length > 1e-4 ? out.divideScalar(length) : out.set(0, 0);
  }
}
