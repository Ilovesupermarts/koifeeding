import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { RockInstance } from '../pond/PondHabitat';
import type { PondBounds } from '../types/pond';
import { pondFrustumCenterZAtY, pondHalfWidthAtZ, pondNormFromXZ, pondViewScaleAtY } from '../utils/pondFrustum';
import { PondHabitat } from '../pond/PondHabitat';
import { StoneSurface } from './StoneSurface';
import { viewInset, viewInsetAtHeight, type FaunaWorld } from './faunaWorld';

/** A place on a boulder's dry crown where an animal can sit, and its way down to the water. */
export interface StonePerch {
  readonly surface: StoneSurface;
  readonly position: THREE.Vector3;
  readonly normal: THREE.Vector3;
  /** Heading (atan2(x, z)) of the easiest way into open water, and where that meets the waterline. */
  readonly outward: number;
  readonly waterX: number;
  readonly waterZ: number;
}

/** What sits on each boulder and pad (`null`: free). */
export type Sitter = object | null;

export interface Boulder {
  readonly stone: RockInstance;
  readonly surface: StoneSurface;
  /** Where a frog sits, and where a terrapin of up to `BASK_FOOTPRINT` has room to bask. */
  readonly frog: StonePerch | null;
  readonly bask: StonePerch | null;
  sitter: Sitter;
}

const FROG_FOOTPRINT = 0.1;
const BASK_FOOTPRINT = 0.17;
const DIRECTIONS = 24;

const NORM = { u: 0, v: 0 };

/** Overhanging boughs, and the bamboo on wide screens, cover the bank here: an animal below them would hardly be seen. */
export function underBoughs(bounds: PondBounds, x: number, z: number): boolean {
  const portrait = bounds.halfHeight > bounds.halfWidth;
  const u = x / bounds.halfWidth;
  const v = z < 0 ? -z / bounds.topZ : z / bounds.bottomZ;
  if (portrait) return u < -0.35 && (v < -0.22 || v > 0.17);
  if (u < -0.7 && (v < -0.2 || v > 0.14)) return true;
  pondNormFromXZ(bounds, x, z, NORM);
  for (const [uFrom, uTo, vFrom, vTo] of POND_CONFIG.foliage.bamboo.covers) {
    if (NORM.u > uFrom && NORM.u < uTo && NORM.v > vFrom && NORM.v < vTo) return true;
  }
  return false;
}

/** The location badge lies over the top-left of the picture: nobody sits down behind it. */
export function underBadge(bounds: PondBounds, x: number, y: number, z: number, r: number): boolean {
  const scale = pondViewScaleAtY(bounds, y);
  const shown = (z - pondFrustumCenterZAtY(bounds, y)) / scale;
  const portrait = bounds.halfHeight > bounds.halfWidth;
  const right = portrait ? 0.2 : -0.45;
  return x / scale - r < pondHalfWidthAtZ(bounds, shown) * right && shown - bounds.topZ < bounds.halfHeight * BADGE_SHARE[portrait ? 0 : 1] + r * 0.5;
}

/** Height of the badge with the phone's status bar above it (× half the visible height). */
const BADGE_SHARE = [0.18, 0.27] as const;

/** The boulders and lily pads the pond's animals sit on; laid out anew with the habitat. */
export class Perches {
  public readonly boulders: Boulder[] = [];
  /** Every boulder in the shoreline, also those too small or too steep to sit on. */
  public readonly surfaces: StoneSurface[] = [];
  public readonly padSitters: Sitter[] = [];
  private readonly normal = new THREE.Vector3();
  private version = -1;

  /** True if the layout changed: everyone on a boulder must find its place again. */
  public refresh(world: FaunaWorld): boolean {
    while (this.padSitters.length < world.foliage.pads.length) this.padSitters.push(null);
    if (this.version === world.habitat.version) return false;
    this.version = world.habitat.version;
    this.padSitters.fill(null);
    this.boulders.length = 0;
    this.surfaces.length = 0;
    for (const stone of world.habitat.rocks) {
      if (stone.rock.kind !== 'shoreline') continue;
      const surface = new StoneSurface(stone, -0.7);
      this.surfaces.push(surface);
      const frog = this.findSpot(world, surface, FROG_FOOTPRINT, 0.075, 0.14, 0.72);
      const bask = this.findSpot(world, surface, BASK_FOOTPRINT, 0.16, 0.05, 0.8);
      if (frog || bask) this.boulders.push({ stone, surface, frog, bask, sitter: null });
    }
    return true;
  }

  /** The best place for a footprint of radius `r`: dry (`minHeight`), level, well inside the view. */
  private findSpot(
    world: FaunaWorld,
    surface: StoneSurface,
    r: number,
    minHeight: number,
    minInset: number,
    minLevel: number,
  ): StonePerch | null {
    const { rock } = surface.stone;
    const { bounds } = world;
    let best = -Infinity;
    let bx = 0;
    let by = 0;
    let bz = 0;
    for (let i = 0; i < 21; i++) {
      for (let j = 0; j < 21; j++) {
        const x = rock.x + (i / 10 - 1) * rock.radius * 0.85;
        const z = rock.z + (j / 10 - 1) * rock.radius * 0.85;
        const y = surface.restOn(x, z, r, this.normal, 0);
        if (y < minHeight || this.normal.y < minLevel || underBoughs(bounds, x, z)) continue;
        if (underBadge(bounds, x, y, z, r)) continue;
        const inset = viewInsetAtHeight(bounds, x, y, z);
        if (inset < minInset + r) continue;
        const score = this.normal.y * 2 + y * 1.4 + Math.min(inset, 0.6);
        if (score <= best) continue;
        best = score;
        [bx, by, bz] = [x, y, z];
      }
    }
    if (best === -Infinity) return null;
    surface.restOn(bx, bz, r, this.normal, 0);
    const position = new THREE.Vector3(bx, by, bz);
    const normal = this.normal.clone();

    // The gentlest way down that ends in open, visible water.
    let bestWay = Infinity;
    let outward = 0;
    let waterX = 0;
    let waterZ = 0;
    for (let d = 0; d < DIRECTIONS; d++) {
      const yaw = (d / DIRECTIONS) * Math.PI * 2;
      const dx = Math.sin(yaw);
      const dz = Math.cos(yaw);
      let steepest = 0;
      let last = surface.heightAt(bx, bz);
      let at = 0;
      while (at < rock.radius * 2.2) {
        at += 0.04;
        const y = surface.heightAt(bx + dx * at, bz + dz * at);
        if (y < 0) break;
        steepest = Math.max(steepest, (last - y) / 0.04);
        last = y;
      }
      const wx = bx + dx * at;
      const wz = bz + dz * at;
      if (viewInset(bounds, wx + dx * 0.4, wz + dz * 0.4) < 0.25) continue;
      if (!Perches.isOpen(world, wx + dx * 0.35, wz + dz * 0.35, 0.26, rock.id)) continue;
      const way = steepest + at * 0.7;
      if (way < bestWay) {
        bestWay = way;
        outward = yaw;
        waterX = wx;
        waterZ = wz;
      }
    }
    if (bestWay === Infinity) return null;
    return { surface, position, normal, outward, waterX, waterZ };
  }

  /** Free of stones (other than `except`) and of the fountain, for something of radius `r` at the surface. */
  public static isOpen(world: FaunaWorld, x: number, z: number, r: number, except = -1): boolean {
    for (const inst of world.habitat.rocks) {
      const { rock } = inst;
      if (rock.kind !== 'shoreline' || rock.id === except) continue;
      if (Math.hypot(x - rock.x, z - rock.z) < PondHabitat.radiusAt(inst, -0.05) + r) return false;
    }
    const { fountain } = world;
    return (
      !fountain ||
      (Math.hypot(x - fountain.stoneCenterX, z - fountain.stoneCenterZ) > fountain.stoneRadius + r + 0.1 &&
        Math.hypot(x - fountain.impactX, z - fountain.impactZ) > fountain.plungeRadius + r)
    );
  }

  /** Room for a frog to splash down: no pad or stone in the way. */
  public static isOpenWater(world: FaunaWorld, x: number, z: number, r: number): boolean {
    for (const pad of world.foliage.pads) {
      if (Math.hypot(x - pad.x, z - pad.z) < pad.radius + r) return false;
    }
    return viewInset(world.bounds, x, z) > 0.2 && Perches.isOpen(world, x, z, r);
  }
}
