import { POND_CONFIG } from '../config/pondConfig';

/** Integer lattice hash in [0, 1). */
function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth 2D value noise in [0, 1] (C² quintic). */
function noise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  const top = a + (b - a) * sx;
  return top + (c + (d - c) * sx - top) * sy;
}

/** Air motion at one place: horizontal unit direction, speed and up/down draught. */
export interface BreezeSample {
  dirX: number;
  dirZ: number;
  /** 0 still air .. ≈ 1 mean of a full-strength wind .. 3 in its hardest gust. */
  speed: number;
  /** Up/down draught (-1..1, scale by `speed`). */
  lift: number;
}

/**
 * The garden breeze as real wind arrives: gusts of different sizes that travel across the pond with
 * the wind, separated by lulls. Everything that moves in the air samples the same field, so a gust
 * reaches the upwind branch first, then the next one, and carries the leaves it shakes loose.
 */
export class BreezeField {
  private strength = 0.16;
  private dirX = 0.7;
  private dirZ = 0.7;
  /** Distance the gusts have travelled downwind (integrated, so wind changes never jump). */
  private travel = 0;
  private time = 0;

  public setWind(strength: number, dirX: number, dirZ: number): void {
    const len = Math.hypot(dirX, dirZ) || 1;
    this.strength = strength;
    this.dirX = dirX / len;
    this.dirZ = dirZ / len;
  }

  public update(dt: number): void {
    const cfg = POND_CONFIG.foliage.breeze;
    this.time += dt;
    this.travel += (cfg.gustTravelBase + cfg.gustTravelWind * this.strength) * dt;
  }

  /** Gustiness (≈ 0.2 in a lull .. 3 in the hardest gust, mean ≈ 0.9) at a point on the pond. */
  public gustAt(x: number, z: number): number {
    const cfg = POND_CONFIG.foliage.breeze;
    const along = x * this.dirX + z * this.dirZ - this.travel;
    const side = -x * this.dirZ + z * this.dirX;
    const big = noise2(along / cfg.gustLength, side / (cfg.gustLength * 1.6), 11);
    const small = noise2(along / (cfg.gustLength * 0.29), side / (cfg.gustLength * 0.4), 23);
    // Breezy spells come and go over tens of seconds.
    const spell = noise2(this.time / cfg.spellPeriod, 0.5, 37);
    const g = 0.62 * big + 0.38 * small;
    return (0.2 + 0.5 * g + 1.7 * g * g) * (0.65 + 0.7 * spell);
  }

  public sample(x: number, z: number, out: BreezeSample): void {
    const cfg = POND_CONFIG.foliage.breeze;
    const along = x * this.dirX + z * this.dirZ - this.travel;
    const swing = (noise2(along / (cfg.gustLength * 0.6), z * 0.3, 51) - 0.5) * 2 * cfg.directionSwing;
    const c = Math.cos(swing);
    const s = Math.sin(swing);
    out.dirX = this.dirX * c - this.dirZ * s;
    out.dirZ = this.dirX * s + this.dirZ * c;
    out.speed = (cfg.calmSpeed + this.strength) * this.gustAt(x, z);
    out.lift = (noise2(along / (cfg.gustLength * 0.35), x * 0.4 + 9, 71) - 0.5) * 2;
  }
}
