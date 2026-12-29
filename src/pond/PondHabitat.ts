import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type {
  FountainDisturbance,
  ForageSpot,
  PondBounds,
  PondRock,
  ShelterSpot,
  ShorelineCollider,
} from '../types/pond';
import { pondHalfWidthAtZ, pondXZFromNorm } from '../utils/pondFrustum';
import { OpenWater } from './OpenWater';
import {
  createRng,
  createRockShape,
  createShorelineRockShape,
  SHORELINE_PROFILE_STEPS,
  type RockShape,
} from './rockGeometry';

/** Gentle natural depth variation of the pond floor (world y offset from `-bedDepth`). */
export function bedUndulation(x: number, z: number): number {
  return Math.sin(x * 0.48) * Math.cos(z * 0.42) * 0.14 + Math.sin(x * 1.1 + z * 0.9) * 0.04;
}

/** Kind of water plant in a bed (see `POND_CONFIG.habitat.plants`). */
export const PLANT_KIND = { eelgrass: 0, rosette: 1, hornwort: 2 } as const;

export interface PlantBed {
  readonly index: number;
  readonly kind: number;
  x: number;
  z: number;
  baseY: number;
  readonly radius: number;
  readonly height: number;
  readonly seed: number;
}

/** A stone with its generated mesh data (local space, floor at y = 0). */
export interface RockInstance {
  readonly rock: PondRock;
  readonly geometry: THREE.BufferGeometry;
  readonly occlusion: Float32Array;
  readonly color: THREE.Color;
  /** Top-surface height grid for feature stones (world y, -Infinity outside the stone). */
  readonly heightGrid: Float32Array | null;
  /** Collision radius by depth for shoreline boulders (`ShorelineShape.radiusProfile`). */
  readonly radiusProfile: Float32Array | null;
}

const GRID = 9;
/** Pale, sun-bleached granite of the shoreline boulders (also the corner fountain's stones). */
export const SHORELINE_STONE_COLORS = [0xb2afa5, 0xa8a397, 0x9b9990, 0xbdb9ae, 0x9e9587];
/** Warm olive-grey and tan stones on the pond floor. */
const STONE_COLORS = [0x7f7a68, 0x877459, 0x686957, 0x70745d, 0x8a7156, 0x968d77, 0x6c6350];

/** Longest sideways step (world units) and most steps per call when sliding round a boulder. */
const SLIDE_STEP = 0.05;
const SLIDE_STEPS = 5;
/** Rounds of pushing clear of every stone per step, and the overlap between two stones let through. */
const SLIDE_PASSES = 6;
const SLIDE_TOLERANCE = 0.002;

/**
 * The natural pond floor habitat: water-worn stones (feature stones in loose clusters, scattered
 * cobbles, bank stones along the walls and shoreline boulders standing out of the water),
 * water-plant beds, and the spots where koi graze (`ForageSpot`) or hide (`ShelterSpot`). Pure layout and queries, rebuilt on resize (positions are
 * normalized to the visible pond); `PondRocks`, `WaterPlants` and `PondBed` render it, and
 * `KoiSystem` steers around the stones, clamps koi above them and uses the spots.
 */
export class PondHabitat {
  public readonly rocks: RockInstance[] = [];
  public readonly plantBeds: PlantBed[] = [];
  public readonly forageSpots: ForageSpot[] = [];
  public readonly shelterSpots: ShelterSpot[] = [];
  /** The way back to open water round the stones, for koi. */
  public readonly openWater = new OpenWater();
  private readonly shoreline: RockInstance[] = [];
  private readonly shorelineColliders: ShorelineCollider[] = [];
  /** Laid out for a wide screen (landscape). */
  public wide = false;
  /** Incremented on every rebuild so renderers know to rebuild their geometry. */
  public version = 0;
  private bedY = -POND_CONFIG.bedDepth;
  private readonly tmpPoint = new THREE.Vector3();
  /** The corner fountain's stones, as one circle. */
  private readonly fountainStone = { x: 0, z: 0, radius: 0 };
  /** Scratch of `slideAlongShoreline()`: circles to stay out of this frame. */
  private readonly limits: { x: number; z: number; min: number }[] = [];

  constructor(bounds: PondBounds, fountain: Readonly<FountainDisturbance>) {
    this.rebuild(bounds, fountain);
  }

  /** Re-lays the habitat for a new pond size (keeps the same stones, seeds and plants). */
  public resize(bounds: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    this.rebuild(bounds, fountain);
  }

  /** Floor height at (x, z) without stones. */
  public bedHeightAt(x: number, z: number): number {
    return this.bedY + bedUndulation(x, z);
  }

  /** Waterline circles of the shoreline boulders (same array for the habitat's whole life). */
  public getShorelineColliders(): readonly ShorelineCollider[] {
    return this.shorelineColliders;
  }

  /** Collision radius of a stone for something at height `y` (boulders widen toward the floor). */
  public static radiusAt(inst: RockInstance, y: number): number {
    const profile = inst.radiusProfile;
    if (!profile) return inst.rock.radius;
    const t = THREE.MathUtils.clamp(y / Math.min(inst.rock.baseY, -0.1), 0, 1) * (SHORELINE_PROFILE_STEPS - 1);
    // Between the steps, or a koi sinking beside a boulder would be shoved out at each of them.
    const step = Math.min(Math.floor(t), SHORELINE_PROFILE_STEPS - 2);
    return THREE.MathUtils.lerp(profile[step], profile[step + 1], t - step);
  }

  /**
   * Moves something at `from` toward `p` round the shoreline boulders and writes where it gets to
   * into `p`. It slides along their outlines in small steps, so unlike a push to the nearest way
   * out it can never jump to a boulder's far side. In a notch too tight to enter it stays outside.
   *
   * `cushion` (0..1] is the share of its distance to an outline it may close in this frame: below 1
   * it comes to rest against a stone softly (and is eased out of one) instead of stopping dead.
   * `fountainClearance`: also keep this far from the corner fountain's stones.
   */
  public slideAlongShoreline(
    from: Readonly<THREE.Vector3>,
    p: THREE.Vector3,
    clearance: number,
    cushion = 1,
    fountainClearance = -1,
  ): void {
    const { limits } = this;
    // Only stones this move can close in on too fast matter.
    const move = Math.hypot(p.x - from.x, p.z - from.z);
    let count = 0;
    for (let i = fountainClearance >= 0 ? -1 : 0; i < this.shoreline.length; i++) {
      const stone = i < 0 ? this.fountainStone : this.shoreline[i].rock;
      const outline =
        i < 0 ? this.fountainStone.radius + fountainClearance : PondHabitat.radiusAt(this.shoreline[i], p.y) + clearance;
      const gap = Math.hypot(from.x - stone.x, from.z - stone.z) - outline;
      if (gap * cushion > move) continue;
      if (count === limits.length) limits.push({ x: 0, z: 0, min: 0 });
      const limit = limits[count++];
      limit.x = stone.x;
      limit.z = stone.z;
      limit.min = outline + gap * (1 - cushion);
    }
    if (count === 0) return;
    let x = from.x;
    let z = from.z;
    for (let step = 0; step < SLIDE_STEPS; step++) {
      const gap = Math.hypot(p.x - x, p.z - z);
      if (gap < 1e-5) break;
      const share = Math.min(1, SLIDE_STEP / gap);
      const startX = x;
      const startZ = z;
      x += (p.x - x) * share;
      z += (p.z - z) * share;
      let overlap = Infinity;
      for (let pass = 0; pass < SLIDE_PASSES && overlap > 1e-4; pass++) {
        overlap = 0;
        for (let i = 0; i < count; i++) {
          const { x: cx, z: cz, min } = limits[i];
          const dx = x - cx;
          const dz = z - cz;
          const dist = Math.hypot(dx, dz);
          if (dist >= min - 1e-4 || dist < 1e-4) continue;
          overlap = Math.max(overlap, min - dist);
          x = cx + (dx / dist) * min;
          z = cz + (dz / dist) * min;
        }
      }
      // Wedged between two stones. A hair's breadth is let through, or it would stop and start.
      if (overlap > SLIDE_TOLERANCE) {
        x = startX;
        z = startZ;
        break;
      }
      if (share === 1) break;
    }
    p.x = x;
    p.z = z;
  }

  /** Distance at (x, y, z) to the nearest shoreline boulder's outline (negative: inside it). */
  public shorelineGap(x: number, y: number, z: number): number {
    let gap = Infinity;
    for (const inst of this.shoreline) {
      gap = Math.min(gap, Math.hypot(x - inst.rock.x, z - inst.rock.z) - PondHabitat.radiusAt(inst, y));
    }
    return gap;
  }

  /** Slides a point under water sideways out of any shoreline boulder, `clearance` from its flank. */
  public pushOutOfShoreline(p: THREE.Vector3, clearance: number): void {
    let last: RockInstance | null = null;
    let lastMin = 0;
    // Boulders may touch, so the way out of one can lead into its neighbour.
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (const inst of this.shoreline) {
        const { x, z } = inst.rock;
        const dx = p.x - x;
        const dz = p.z - z;
        const min = PondHabitat.radiusAt(inst, p.y) + clearance;
        const distSq = dx * dx + dz * dz;
        if (distSq >= min * min - 1e-6) continue;
        const dist = Math.sqrt(distSq);
        if (dist < 1e-4) continue;
        moved = true;
        p.x = x + (dx / dist) * min;
        p.z = z + (dz / dist) * min;
        if (last && last !== inst) {
          // In the notch between two boulders: the near corner where their outlines cross.
          const ax = x - last.rock.x;
          const az = z - last.rock.z;
          const gap = Math.hypot(ax, az);
          if (gap < min + lastMin && gap > Math.abs(min - lastMin)) {
            const along = (gap * gap + lastMin * lastMin - min * min) / (2 * gap);
            const across = Math.sqrt(Math.max(0, lastMin * lastMin - along * along));
            const ux = ax / gap;
            const uz = az / gap;
            const side = (p.x - last.rock.x) * -uz + (p.z - last.rock.z) * ux < 0 ? -1 : 1;
            p.x = last.rock.x + ux * along - uz * across * side;
            p.z = last.rock.z + uz * along + ux * across * side;
          }
        }
        last = inst;
        lastMin = min;
      }
      if (!moved) return;
    }
  }

  /**
   * Highest stone surface at (x, z), or -Infinity where no stone is. Shoreline boulders are left
   * out: nothing swims over them, so they push sideways instead (`slideAlongShoreline()`).
   */
  public rockHeightAt(x: number, z: number): number {
    let best = -Infinity;
    for (let i = 0; i < this.rocks.length; i++) {
      const inst = this.rocks[i];
      const r = inst.rock;
      if (r.kind === 'shoreline') continue;
      const dx = x - r.x;
      const dz = z - r.z;
      if (dx * dx + dz * dz >= r.radius * r.radius) continue;
      const h = PondHabitat.sampleRockHeight(inst, dx, dz);
      if (h > best) best = h;
    }
    return best;
  }

  /** Floor or stone surface height at (x, z). */
  public floorHeightAt(x: number, z: number): number {
    return Math.max(this.bedHeightAt(x, z), this.rockHeightAt(x, z));
  }

  /** Releases every spot held by `koiId` (called when a koi leaves forage / shelter). */
  public releaseSpots(koiId: number): void {
    for (const s of this.forageSpots) if (s.occupant === koiId) s.occupant = -1;
    for (const s of this.shelterSpots) if (s.occupant === koiId) s.occupant = -1;
  }

  public dispose(): void {
    for (const r of this.rocks) r.geometry.dispose();
    this.rocks.length = 0;
    this.shoreline.length = 0;
    this.shorelineColliders.length = 0;
  }

  private static sampleRockHeight(inst: RockInstance, dx: number, dz: number): number {
    const r = inst.rock;
    if (inst.heightGrid) {
      const g = inst.heightGrid;
      const fx = ((dx / r.radius) * 0.5 + 0.5) * (GRID - 1);
      const fz = ((dz / r.radius) * 0.5 + 0.5) * (GRID - 1);
      const ix = Math.min(GRID - 2, Math.max(0, Math.floor(fx)));
      const iz = Math.min(GRID - 2, Math.max(0, Math.floor(fz)));
      const tx = fx - ix;
      const tz = fz - iz;
      let sum = 0;
      let wsum = 0;
      const corners: [number, number, number][] = [
        [ix, iz, (1 - tx) * (1 - tz)],
        [ix + 1, iz, tx * (1 - tz)],
        [ix, iz + 1, (1 - tx) * tz],
        [ix + 1, iz + 1, tx * tz],
      ];
      for (const [cx, cz, w] of corners) {
        const h = g[cz * GRID + cx];
        if (h === -Infinity || w <= 0) continue;
        sum += h * w;
        wsum += w;
      }
      return wsum > 0.05 ? sum / wsum : -Infinity;
    }
    // Cobbles & bank stones: a flattened dome.
    const q = Math.sqrt(dx * dx + dz * dz) / r.radius;
    return r.baseY + r.height * Math.pow(Math.max(0, 1 - Math.pow(q, 2.4)), 1 / 2.4);
  }

  private rebuild(bounds: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    const cfg = POND_CONFIG.habitat;
    this.dispose();
    this.plantBeds.length = 0;
    this.forageSpots.length = 0;
    this.shelterSpots.length = 0;
    this.bedY = -bounds.bedDepth;
    const fx = fountain.stoneCenterX;
    const fz = fountain.stoneCenterZ;
    this.fountainStone.x = fx;
    this.fountainStone.z = fz;
    this.fountainStone.radius = fountain.stoneRadius;
    const nearFountain = (x: number, z: number, r: number) =>
      Math.hypot(x - fx, z - fz) < fountain.stoneRadius + cfg.fountainClearance + r;
    let id = 0;

    this.wide = bounds.halfWidth > bounds.halfHeight;
    const orientation = this.wide ? 'landscape' : 'portrait';

    // 1. Feature stones (fixed layout).
    for (const [u, v, radius, height, moss, seed, only] of cfg.rocks) {
      if (only && only !== orientation) continue;
      const { x, z } = pondXZFromNorm(bounds, u, v);
      if (nearFountain(x, z, radius * 0.5)) continue;
      this.addRock(id++, 'feature', x, z, radius, height, moss, seed, 3);
    }

    // 2. Boulders standing out of the water along the edge. They may touch the fountain's stones.
    const detail = this.wide ? cfg.shoreline.detailLandscape : cfg.shoreline.detail;
    for (const [u, v, radius, emergent, moss, seed, only] of cfg.shoreline.boulders) {
      if (only && only !== orientation) continue;
      const { x, z } = pondXZFromNorm(bounds, u, v);
      this.addShorelineBoulder(id++, x, z, radius, emergent, moss, seed, detail);
    }
    this.openWater.rebuild(bounds, [
      this.fountainStone,
      ...this.shoreline.map((inst) => ({
        x: inst.rock.x,
        z: inst.rock.z,
        radius: PondHabitat.radiusAt(inst, POND_CONFIG.koi.openWater.depth),
      })),
    ]);

    // 3. Scattered half-buried cobbles in the open floor.
    const [calmU, calmV, calmRadiusU, calmRadiusV] = cfg.calmFloorPortrait;
    const rng = createRng(9137);
    const cobbles = this.wide ? cfg.cobbleCountLandscape : cfg.cobbleCount;
    let placed = 0;
    for (let attempt = 0; attempt < cobbles * 8 && placed < cobbles; attempt++) {
      const u = (rng() * 2 - 1) * 1.05;
      const v = (rng() * 2 - 1) * 1.05;
      const { x, z } = pondXZFromNorm(bounds, u, v);
      const radius = THREE.MathUtils.lerp(cfg.cobbleRadiusMin, cfg.cobbleRadiusMax, rng());
      const seed = 500 + attempt;
      if (nearFountain(x, z, radius) || this.overlapsRock(x, z, radius + 0.08)) continue;
      if (orientation === 'portrait' && Math.hypot((u - calmU) / calmRadiusU, (v - calmV) / calmRadiusV) < 1) continue;
      this.addRock(id++, 'cobble', x, z, radius, radius * (0.45 + rng() * 0.3), 0.15 + rng() * 0.4, seed, 1);
      placed++;
    }

    // 4. Bank stones lining the pond walls (seen on the bed beyond the surface view), along the
    //    visible trapezoid's outline grown by `bankStoneNormOffset`: top, right, bottom, left.
    const off = cfg.bankStoneNormOffset;
    const topX = bounds.topHalfWidth * off;
    const botX = bounds.bottomHalfWidth * off;
    const topZ = bounds.topZ * off;
    const botZ = bounds.bottomZ * off;
    const sideLen = Math.hypot(topX - botX, botZ - topZ);
    const perimeter = 2 * (topX + botX + sideLen);
    const count = Math.min(cfg.bankStoneMax, Math.ceil(perimeter / cfg.bankStoneSpacing));
    const bankRng = createRng(4201);
    for (let i = 0; i < count; i++) {
      let t = ((i + 0.5 + (bankRng() - 0.5) * 0.5) / count) * perimeter;
      let x: number;
      let z: number;
      if (t < 2 * topX) {
        x = -topX + t;
        z = topZ;
      } else if ((t -= 2 * topX) < sideLen) {
        x = THREE.MathUtils.lerp(topX, botX, t / sideLen);
        z = THREE.MathUtils.lerp(topZ, botZ, t / sideLen);
      } else if ((t -= sideLen) < 2 * botX) {
        x = botX - t;
        z = botZ;
      } else {
        t -= 2 * botX;
        x = THREE.MathUtils.lerp(-botX, -topX, t / sideLen);
        z = THREE.MathUtils.lerp(botZ, topZ, t / sideLen);
      }
      x += (bankRng() - 0.5) * 0.35;
      z += (bankRng() - 0.5) * 0.35;
      const radius = THREE.MathUtils.lerp(cfg.bankStoneRadiusMin, cfg.bankStoneRadiusMax, bankRng());
      const height = radius * (0.7 + bankRng() * 0.6);
      if (nearFountain(x, z, radius)) continue;
      this.addRock(id++, 'bank', x, z, radius, height, 0.5 + bankRng() * 0.5, 900 + i, 2);
    }

    // 5. Water-plant beds, rooted beside the shoreline boulders, never inside them.
    const root = this.tmpPoint;
    cfg.plants.forEach(([u, v, kind, radius, height], index) => {
      const at = pondXZFromNorm(bounds, u, v);
      root.set(at.x, this.bedY, at.z);
      this.pushOutOfShoreline(root, radius * cfg.shoreline.plantClearance);
      const { x, z } = root;
      this.plantBeds.push({
        index,
        kind,
        x,
        z,
        baseY: this.bedHeightAt(x, z),
        radius,
        height,
        seed: 300 + index * 41,
      });
    });

    this.buildSpots(bounds, fountain);
    this.version++;
  }

  private addShorelineBoulder(
    id: number,
    x: number,
    z: number,
    radius: number,
    emergentHeight: number,
    mossiness: number,
    seed: number,
    detail: number,
  ): void {
    const { footFlare } = POND_CONFIG.habitat.shoreline;
    const depth = -this.bedHeightAt(x, z);
    const shape = createShorelineRockShape(seed, radius, emergentHeight, depth, footFlare, detail);
    this.pushRock(id, 'shoreline', x, z, shape, shape.footprint, mossiness, seed, shape.radiusProfile);
    this.shoreline.push(this.rocks[this.rocks.length - 1]);
    this.shorelineColliders.push({ x, z, radius, height: emergentHeight });
  }

  private overlapsRock(x: number, z: number, r: number): boolean {
    for (const inst of this.rocks) {
      if (Math.hypot(x - inst.rock.x, z - inst.rock.z) < inst.rock.radius + r) return true;
    }
    return false;
  }

  private addRock(
    id: number,
    kind: PondRock['kind'],
    x: number,
    z: number,
    radius: number,
    height: number,
    mossiness: number,
    seed: number,
    detail: number,
  ): void {
    const shape = createRockShape(seed, radius, height, detail);
    this.pushRock(id, kind, x, z, shape, Math.max(shape.footprint, radius * 0.5) * 1.04, mossiness, seed, null);
  }

  private pushRock(
    id: number,
    kind: PondRock['kind'],
    x: number,
    z: number,
    shape: RockShape,
    radius: number,
    mossiness: number,
    seed: number,
    radiusProfile: Float32Array | null,
  ): void {
    const baseY = this.bedHeightAt(x, z);
    const rock: PondRock = {
      id,
      x,
      z,
      baseY,
      radius,
      height: shape.top,
      topY: baseY + shape.top,
      mossiness,
      kind,
    };
    const crng = createRng(seed * 3 + 1);
    const shoreline = kind === 'shoreline';
    const palette = shoreline ? SHORELINE_STONE_COLORS : STONE_COLORS;
    const color = new THREE.Color(palette[Math.floor(crng() * palette.length)]).multiplyScalar(
      shoreline ? 0.93 + crng() * 0.14 : 0.85 + crng() * 0.3,
    );
    const heightGrid = kind === 'feature' ? PondHabitat.buildHeightGrid(shape.geometry, rock) : null;
    this.rocks.push({
      rock,
      geometry: shape.geometry,
      occlusion: shape.occlusion,
      color,
      heightGrid,
      radiusProfile,
    });
  }

  /** Max-of-vertices height field over the stone's footprint (world y), gaps filled from neighbours. */
  private static buildHeightGrid(geo: THREE.BufferGeometry, rock: PondRock): Float32Array {
    const grid = new Float32Array(GRID * GRID).fill(-Infinity);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < 0) continue;
      const gx = Math.round(((pos.getX(i) / rock.radius) * 0.5 + 0.5) * (GRID - 1));
      const gz = Math.round(((pos.getZ(i) / rock.radius) * 0.5 + 0.5) * (GRID - 1));
      if (gx < 0 || gz < 0 || gx >= GRID || gz >= GRID) continue;
      const k = gz * GRID + gx;
      grid[k] = Math.max(grid[k], rock.baseY + y);
    }
    // Fill holes inside the footprint from the mean of finite neighbours.
    for (let pass = 0; pass < 2; pass++) {
      const copy = grid.slice();
      for (let gz = 0; gz < GRID; gz++) {
        for (let gx = 0; gx < GRID; gx++) {
          const k = gz * GRID + gx;
          if (copy[k] !== -Infinity) continue;
          const u = (gx / (GRID - 1)) * 2 - 1;
          const v = (gz / (GRID - 1)) * 2 - 1;
          if (u * u + v * v > 0.8) continue;
          let s = 0;
          let n = 0;
          for (let dz = -1; dz <= 1; dz++) {
            for (let dx = -1; dx <= 1; dx++) {
              const nx = gx + dx;
              const nz = gz + dz;
              if (nx < 0 || nz < 0 || nx >= GRID || nz >= GRID) continue;
              const h = copy[nz * GRID + nx];
              if (h !== -Infinity) {
                s += h;
                n++;
              }
            }
          }
          if (n > 0) grid[k] = s / n;
        }
      }
    }
    return grid;
  }

  /** Grazing and hiding spots inside the koi's swimming area, away from the fountain. */
  private buildSpots(bounds: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    // The koi steering margins (KoiSystem), slightly tightened.
    const minZ = Math.min(-1.45, bounds.topZ * 0.8) * 0.94;
    const maxZ = Math.max(1.45, bounds.bottomZ * 0.8) * 0.94;
    const maxXAt = (z: number) => Math.max(1.05, pondHalfWidthAtZ(bounds, z) * 0.8) * 0.94;
    const inside = (x: number, z: number) =>
      z > minZ &&
      z < maxZ &&
      Math.abs(x) < maxXAt(z) &&
      Math.hypot(x - fountain.impactX, z - fountain.impactZ) > fountain.disturbanceRadius + 0.3 &&
      Math.hypot(x - fountain.stoneCenterX, z - fountain.stoneCenterZ) > fountain.stoneRadius + 0.9 &&
      this.shoreline.every(
        ({ rock }) => Math.hypot(x - rock.x, z - rock.z) > rock.radius + POND_CONFIG.habitat.shoreline.spotClearance,
      );
    const clear = POND_CONFIG.koi.forage.mouthClearance;
    const rng = createRng(7717);

    for (const inst of this.rocks) {
      const r = inst.rock;
      if (r.kind !== 'feature') continue;
      // Moss & algae grazing on the upper faces of mossy stones.
      if (r.mossiness >= 0.5) {
        const n = r.radius > 0.4 ? 3 : 2;
        for (let k = 0; k < n; k++) {
          const a = ((k + rng() * 0.6) / n) * Math.PI * 2;
          const q = 0.18 + rng() * 0.42;
          const x = r.x + Math.cos(a) * r.radius * q;
          const z = r.z + Math.sin(a) * r.radius * q;
          const y = this.rockHeightAt(x, z);
          if (!Number.isFinite(y) || !inside(x, z)) continue;
          this.forageSpots.push({
            kind: 'moss',
            position: new THREE.Vector3(x, y + clear, z),
            ownerId: r.id,
            headDip: 0.75,
            occupant: -1,
          });
        }
      }
      // Silt sifting around the foot of the stone (debris collects there).
      for (let k = 0; k < 2; k++) {
        const a = rng() * Math.PI * 2;
        const d = r.radius + 0.3 + rng() * 0.45;
        const x = r.x + Math.cos(a) * d;
        const z = r.z + Math.sin(a) * d;
        if (!inside(x, z) || this.rockHeightAt(x, z) > -Infinity) continue;
        this.forageSpots.push({
          kind: 'silt',
          position: new THREE.Vector3(x, this.bedHeightAt(x, z) + clear + 0.03, z),
          ownerId: -1,
          headDip: 1,
          occupant: -1,
        });
      }
      // Sheltered hover spots in the lee of tall stones.
      if (r.height >= 0.45) {
        // On the open-water side of the stone (the wall side is outside the koi's range).
        const toCentre = Math.atan2(-r.z, -r.x);
        let made = 0;
        for (let k = 0; k < 6 && made < 2; k++) {
          const a = toCentre + (k % 2 === 0 ? 1 : -1) * (0.35 + rng() * 0.9);
          const d = r.radius + 0.3;
          const x = r.x + Math.cos(a) * d;
          const z = r.z + Math.sin(a) * d;
          if (!inside(x, z) || this.rockHeightAt(x, z) > -Infinity) continue;
          made++;
          // Lie along the stone (tangent to it), low beside it.
          const side = rng() < 0.5 ? 1 : -1;
          const tx = -Math.sin(a) * side;
          const tz = Math.cos(a) * side;
          const y = this.bedHeightAt(x, z) + THREE.MathUtils.clamp(r.height * 0.5, 0.32, 0.55);
          this.shelterSpots.push({
            position: new THREE.Vector3(x, y, z),
            heading: Math.atan2(tx, tz),
            rockId: r.id,
            occupant: -1,
          });
        }
      }
    }

    for (const bed of this.plantBeds) {
      if (!inside(bed.x, bed.z)) continue;
      const n = bed.kind === PLANT_KIND.rosette ? 1 : 2;
      for (let k = 0; k < n; k++) {
        const a = rng() * Math.PI * 2;
        const q = rng() * bed.radius * 0.45;
        const x = bed.x + Math.cos(a) * q;
        const z = bed.z + Math.sin(a) * q;
        const base = this.bedHeightAt(x, z);
        const y =
          bed.kind === PLANT_KIND.eelgrass
            ? base + bed.height * 0.42
            : bed.kind === PLANT_KIND.rosette
              ? base + bed.height * 0.55
              : base + bed.height * 0.8;
        this.forageSpots.push({
          kind: 'plant',
          position: new THREE.Vector3(x, y, z),
          ownerId: bed.index,
          headDip: bed.kind === PLANT_KIND.rosette ? 0.95 : bed.kind === PLANT_KIND.eelgrass ? 0.2 : 0.4,
          occupant: -1,
        });
      }
      // Koi hide among the tall eelgrass ribbons and bushy hornwort.
      if (bed.kind !== PLANT_KIND.rosette) {
        this.shelterSpots.push({
          position: new THREE.Vector3(bed.x, bed.baseY + Math.min(0.55, bed.height * 0.35), bed.z),
          heading: rng() * Math.PI * 2,
          rockId: -1,
          occupant: -1,
        });
      }
    }

    // A few open-floor silt spots so grazing also happens away from the stones.
    for (let k = 0; k < 4; k++) {
      const u = (rng() * 2 - 1) * 0.8;
      const v = (rng() * 2 - 1) * 0.8;
      const z = v < 0 ? -v * minZ : v * maxZ;
      const x = u * maxXAt(z);
      if (!inside(x, z) || this.rockHeightAt(x, z) > -Infinity) continue;
      this.forageSpots.push({
        kind: 'silt',
        position: new THREE.Vector3(x, this.bedHeightAt(x, z) + clear + 0.03, z),
        ownerId: -1,
        headDip: 1,
        occupant: -1,
      });
    }
  }
}
