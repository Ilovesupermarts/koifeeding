import * as THREE from 'three';
import type { RockInstance } from '../pond/PondHabitat';
import type { ShoreIce } from '../pond/ShoreIce';

const CELLS = 56;
/** Top of the ice over the water, and how deep in it (from its edge) it carries a small bird. */
const ICE_TOP = 0.004;
const ICE_HOLDS = 0.03;

/** Snow on the stones: the mesh drawn (`buildSnowCapGeometry()`) and how deep it lies. */
export interface SnowCover {
  readonly geometry: THREE.BufferGeometry;
  readonly depth: Readonly<THREE.IUniform<number>>;
}

/** What a stone's height is read from: its mesh, laid out round (x, z), and how far that reaches. */
export interface MappedStone {
  readonly rock: Pick<RockInstance['rock'], 'x' | 'z' | 'baseY' | 'radius'>;
  readonly geometry: THREE.BufferGeometry;
}

/**
 * Exact height field of one stone as seen from above (world space), for animals sitting on it and
 * crawling over it. `PondHabitat.floorHeightAt()` is too coarse for that and leaves boulders out.
 */
export class StoneSurface<Stone extends MappedStone = RockInstance> {
  private readonly heights = new Float32Array(CELLS * CELLS).fill(-Infinity);
  /** Half the side of the square that is mapped. */
  public readonly reach: number;
  /** Winter: how much higher the ground is where snow lies at its full depth, and the ice round it. */
  private snow: Float32Array | null = null;
  private snowDepth: SnowCover['depth'] | null = null;
  private ice: Pick<ShoreIce, 'at'> | null = null;

  /** Only what lies above `minY` is mapped. */
  constructor(public readonly stone: Stone, minY = -Infinity) {
    const { rock, geometry } = stone;
    this.reach = rock.radius * 1.5;
    const pos = geometry.attributes.position as THREE.BufferAttribute;
    const index = geometry.index;
    if (!index) return;
    this.map(this.heights, index, minY, (i, out) => out.set(pos.getX(i), pos.getY(i) + rock.baseY, pos.getZ(i)));
  }

  /** Winter: snow and ice become the ground here (`null`: gone again). */
  public dress(snow: SnowCover | null, ice: Pick<ShoreIce, 'at'> | null): void {
    this.ice = ice;
    this.snow = null;
    this.snowDepth = snow?.depth ?? null;
    if (!snow?.geometry.index) return;
    const { rock } = this.stone;
    const { position, aLift } = snow.geometry.attributes;
    const top = new Float32Array(CELLS * CELLS).fill(-Infinity);
    this.map(top, snow.geometry.index, -Infinity, (i, out) =>
      out.set(position.getX(i) + aLift.getX(i) - rock.x, position.getY(i) + aLift.getY(i), position.getZ(i) + aLift.getZ(i) - rock.z),
    );
    this.snow = top.map((y, i) => (this.heights[i] > -Infinity && y > this.heights[i] ? y - this.heights[i] : 0));
  }

  /** Writes the highest of the triangles over every cell; `at` gives a corner from the middle of the stone. */
  private map(into: Float32Array, index: THREE.BufferAttribute, minY: number, at: (i: number, out: THREE.Vector3) => THREE.Vector3): void {
    const toCell = (CELLS - 1) / (2 * this.reach);
    for (let t = 0; t < index.count; t += 3) {
      at(index.getX(t), A);
      at(index.getX(t + 1), B);
      at(index.getX(t + 2), C);
      const [ya, yb, yc] = [A.y, B.y, C.y];
      if (Math.max(ya, yb, yc) < minY) continue;
      const ax = (A.x + this.reach) * toCell;
      const az = (A.z + this.reach) * toCell;
      const bx = (B.x + this.reach) * toCell;
      const bz = (B.z + this.reach) * toCell;
      const cx = (C.x + this.reach) * toCell;
      const cz = (C.z + this.reach) * toCell;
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
          if (y > into[k]) into[k] = y;
        }
      }
    }
  }

  /** Height of the stone at (x, z), with the snow on it in winter, -Infinity beside it (in winter: beside the ice round it). */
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
    let y = top * (1 - tz) + bottom * tz;
    if (!Number.isFinite(y)) y = -Infinity;
    const { snow } = this;
    if (snow && this.snowDepth) {
      y += this.snowDepth.value * ((snow[k] * (1 - tx) + snow[k + 1] * tx) * (1 - tz) + (snow[k + CELLS] * (1 - tx) + snow[k + CELLS + 1] * tx) * tz);
    }
    if (this.ice && y < ICE_TOP && (this.ice.at(x, z)?.depth ?? -1) > ICE_HOLDS) return ICE_TOP;
    return y;
  }

  /** How deep snow lies at (x, z). */
  public snowAt(x: number, z: number): number {
    const { rock } = this.stone;
    const ix = Math.round(((x - rock.x) / this.reach + 1) * 0.5 * (CELLS - 1));
    const iz = Math.round(((z - rock.z) / this.reach + 1) * 0.5 * (CELLS - 1));
    if (!this.snow || !this.snowDepth || ix < 0 || iz < 0 || ix >= CELLS || iz >= CELLS) return 0;
    return this.snow[iz * CELLS + ix] * this.snowDepth.value;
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

const A = new THREE.Vector3();
const B = new THREE.Vector3();
const C = new THREE.Vector3();
