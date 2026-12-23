import * as THREE from 'three';
import type { RockInstance } from '../pond/PondHabitat';

const CELLS = 56;

/**
 * Exact height field of one stone as seen from above (world space), for animals sitting on it and
 * crawling over it. `PondHabitat.floorHeightAt()` is too coarse for that and leaves boulders out.
 */
export class StoneSurface {
  private readonly heights = new Float32Array(CELLS * CELLS).fill(-Infinity);
  private readonly reach: number;

  /** Only what lies above `minY` is mapped. */
  constructor(public readonly stone: RockInstance, minY = -Infinity) {
    const { rock, geometry } = stone;
    this.reach = rock.radius * 1.5;
    const pos = geometry.attributes.position as THREE.BufferAttribute;
    const index = geometry.index;
    if (!index) return;
    const toCell = (CELLS - 1) / (2 * this.reach);
    for (let t = 0; t < index.count; t += 3) {
      const [a, b, c] = [index.getX(t), index.getX(t + 1), index.getX(t + 2)];
      const [ya, yb, yc] = [pos.getY(a) + rock.baseY, pos.getY(b) + rock.baseY, pos.getY(c) + rock.baseY];
      if (Math.max(ya, yb, yc) < minY) continue;
      const ax = (pos.getX(a) + this.reach) * toCell;
      const az = (pos.getZ(a) + this.reach) * toCell;
      const bx = (pos.getX(b) + this.reach) * toCell;
      const bz = (pos.getZ(b) + this.reach) * toCell;
      const cx = (pos.getX(c) + this.reach) * toCell;
      const cz = (pos.getZ(c) + this.reach) * toCell;
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      if (Math.abs(area) < 1e-9) continue;
      const x1 = Math.min(CELLS - 1, Math.floor(Math.max(ax, bx, cx)));
      const z1 = Math.min(CELLS - 1, Math.floor(Math.max(az, bz, cz)));
      for (let gz = Math.max(0, Math.ceil(Math.min(az, bz, cz))); gz <= z1; gz++) {
        for (let gx = Math.max(0, Math.ceil(Math.min(ax, bx, cx))); gx <= x1; gx++) {
          const u = ((gx - ax) * (cz - az) - (cx - ax) * (gz - az)) / area;
          const v = ((bx - ax) * (gz - az) - (gx - ax) * (bz - az)) / area;
          if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) continue;
          const y = ya + (yb - ya) * u + (yc - ya) * v;
          const k = gz * CELLS + gx;
          if (y > this.heights[k]) this.heights[k] = y;
        }
      }
    }
  }

  /** Height of the stone at (x, z), -Infinity beside it. */
  public heightAt(x: number, z: number): number {
    const { rock } = this.stone;
    const gx = ((x - rock.x) / this.reach + 1) * 0.5 * (CELLS - 1);
    const gz = ((z - rock.z) / this.reach + 1) * 0.5 * (CELLS - 1);
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    if (ix < 0 || iz < 0 || ix >= CELLS - 1 || iz >= CELLS - 1) return -Infinity;
    const tx = gx - ix;
    const tz = gz - iz;
    const k = iz * CELLS + ix;
    const h = this.heights;
    const top = h[k] * (1 - tx) + h[k + 1] * tx;
    const bottom = h[k + CELLS] * (1 - tx) + h[k + CELLS + 1] * tx;
    const y = top * (1 - tz) + bottom * tz;
    return Number.isFinite(y) ? y : -Infinity;
  }

  /**
   * Plane an animal with a footprint of radius `r` lies on: writes its normal and returns its
   * height at the middle (-Infinity where too little of the stone is underneath). `fallback` stands
   * in for the height beside the stone.
   */
  public restOn(x: number, z: number, r: number, normal: THREE.Vector3, fallback = -Infinity): number {
    let sum = 0;
    let slopeX = 0;
    let slopeZ = 0;
    let highest = -Infinity;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const dx = Math.cos(a) * r;
      const dz = Math.sin(a) * r;
      const y = Math.max(this.heightAt(x + dx, z + dz), fallback);
      if (y === -Infinity) return -Infinity;
      sum += y;
      slopeX += y * dx;
      slopeZ += y * dz;
      highest = Math.max(highest, y);
    }
    const middle = Math.max(this.heightAt(x, z), fallback);
    if (middle === -Infinity) return -Infinity;
    normal.set(-slopeX / (4 * r * r), 1, -slopeZ / (4 * r * r)).normalize();
    // It lies on the bumps, not in them.
    return Math.max(middle, (sum / 8) * 0.6 + highest * 0.4 - 0.02);
  }
}
