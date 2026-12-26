import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';
import { standHeight, type BirdKind } from './birdModel';
import { viewInset, type FaunaWorld } from './faunaWorld';
import { Perches, underBadge, underBoughs, type Boulder } from './perches';
import type { StoneSurface } from './StoneSurface';

/** A place at the water's edge of a boulder where a bird can drink. */
export interface ShoreSpot {
  readonly kind: BirdKind;
  readonly surface: StoneSurface;
  /** Set if other animals sit on this boulder too. */
  readonly boulder: Boulder | null;
  /** A level place up on the dry stone, and where its feet stand while it drinks. */
  readonly up: THREE.Vector3;
  readonly stand: THREE.Vector3;
  /** Where it comes down: up on the stone, or right at the edge if somebody is in the way there. */
  readonly alight: THREE.Vector3;
  /** Heading (atan2(x, z)) from there straight to the water, and where its bill goes in. */
  readonly outward: number;
  readonly water: THREE.Vector3;
  /** There is room in front of it to bathe. */
  bath: boolean;
  /** The bird that sits here or is on its way. */
  taken: object | null;
}

/** Highest its feet can stand to reach the water, and how far ahead of them the bill goes in (× its length). */
const FEET_MAX = { whiteEye: 0.25, bulbul: 0.21 } as const;
const AHEAD = { whiteEye: 0.42, bulbul: 0.44 } as const;
/** Highest the stone behind it may rise over its feet (× its length): its tail has to clear it. */
const TAIL_ROOM = 0.33;
const GRID = 71;
/** So many of one kind find room round one boulder. */
const PER_STONE = { whiteEye: 4, bulbul: 2 } as const;

/** No boughs hang over it, nor within `room` along the bank. */
const inTheOpen = (bounds: PondBounds, x: number, z: number, room: number): boolean =>
  !underBoughs(bounds, x, z - room) && !underBoughs(bounds, x, z + room);

/** Water where a bird of `size` can bathe: in view, in the open, clear of stones and the fountain. */
export const isBathWater = (world: FaunaWorld, x: number, z: number, size: number): boolean =>
  viewInset(world.bounds, x, z) > 0.6 * size && inTheOpen(world.bounds, x, z, 0.6 * size) && Perches.isOpen(world, x, z, 0.45 * size);

/** Where birds come down to the water, on every boulder of the shoreline that has room for them. */
export class ShoreSpots {
  public readonly spots: ShoreSpot[] = [];
  private readonly normal = new THREE.Vector3();

  /** Looks for the spots anew, after the stones were laid out. */
  public find(world: FaunaWorld, perches: Perches, sizes: Readonly<Record<BirdKind, number>>): void {
    this.spots.length = 0;
    for (const surface of perches.surfaces) {
      const boulder = perches.boulders.find((other) => other.surface === surface) ?? null;
      for (const kind of ['whiteEye', 'bulbul'] as const) this.search(world, surface, boulder, kind, sizes[kind]);
    }
  }

  /** Nobody is there or on the way, neither a bird nor what else sits on boulders. */
  public isFree(spot: ShoreSpot, bird: object, size: number): boolean {
    if (spot.taken && spot.taken !== bird) return false;
    if (spot.boulder?.sitter && spot.boulder.sitter !== this) return false;
    for (const other of this.spots) {
      if (other === spot || !other.taken || other.taken === bird) continue;
      const room = other.kind === spot.kind ? size * 0.5 : 0.75;
      if (Math.hypot(other.stand.x - spot.stand.x, other.stand.z - spot.stand.z) < room) return false;
      if (other.alight.distanceTo(spot.stand) < room * 0.8) return false;
    }
    return true;
  }

  /** Keeps a spot for a bird, and frogs and terrapins off its boulder. */
  public take(spot: ShoreSpot, bird: object, size: number): void {
    spot.taken = bird;
    const { up, stand, alight } = spot;
    const crowded = this.spots.some(
      (other) => other !== spot && other.taken && Math.min(other.alight.distanceTo(up), other.stand.distanceTo(up)) < size * 0.5,
    );
    alight.copy(crowded ? stand : up);
    if (spot.boulder) spot.boulder.sitter = this;
  }

  public leave(spot: ShoreSpot): void {
    spot.taken = null;
    const { boulder } = spot;
    if (boulder?.sitter === this && !this.spots.some((other) => other.boulder === boulder && other.taken)) boulder.sitter = null;
  }

  private search(world: FaunaWorld, surface: StoneSurface, boulder: Boulder | null, kind: BirdKind, size: number): void {
    const { rock } = surface.stone;
    const { bounds } = world;
    const { normal } = this;
    const found: Array<{ score: number; spot: ShoreSpot }> = [];
    const foot = 0.06 * size;
    for (let i = 0; i < GRID; i++) {
      for (let j = 0; j < GRID; j++) {
        const x = rock.x + ((i * 2) / (GRID - 1) - 1) * rock.radius * 1.15;
        const z = rock.z + ((j * 2) / (GRID - 1) - 1) * rock.radius * 1.15;
        const y = surface.heightAt(x, z);
        if (y < 0.012 || y > FEET_MAX[kind] * size) continue;
        if (viewInset(bounds, x, z) < 0.42 * size || !inTheOpen(bounds, x, z, 0.5 * size) || underBadge(bounds, x, y, z, 0.5 * size)) continue;
        // The slope of the stone round its feet leads to the water.
        surface.restOn(x, z, foot * 2.2, normal, -0.12);
        const slope = Math.hypot(normal.x, normal.z);
        if (slope < 0.05 || normal.y < 0.42) continue;
        const dx = normal.x / slope;
        const dz = normal.z / slope;
        const ahead = AHEAD[kind] * size;
        const wx = x + dx * ahead;
        const wz = z + dz * ahead;
        if (surface.heightAt(wx, wz) > -0.03 || surface.heightAt(x + dx * ahead * 0.7, z + dz * ahead * 0.7) > 0.02) continue;
        if (viewInset(bounds, wx, wz) < 0.3 * size) continue;
        if (!Perches.isOpen(world, wx + dx * 0.4 * size, wz + dz * 0.4 * size, 0.2 * size, rock.id)) continue;
        // Room for its tail behind it.
        let behind = -Infinity;
        for (const back of [0.3, 0.38, 0.46]) behind = Math.max(behind, surface.heightAt(x - dx * back * size, z - dz * back * size) - y);
        if (behind > TAIL_ROOM * size) continue;
        const up = this.wayUp(world, surface, x, y, z, dx, dz, size, kind);
        if (!up) continue;
        found.push({
          score: normal.y * 1.2 - y / size - Math.max(0, behind / size - 0.1) * 1.5 + Math.min(viewInset(bounds, x, z), size * 1.5) * 0.6,
          spot: {
            kind,
            surface,
            boulder,
            up,
            stand: new THREE.Vector3(x, y, z),
            alight: up.clone(),
            outward: Math.atan2(dx, dz),
            water: new THREE.Vector3(wx, 0, wz),
            bath: false,
            taken: null,
          },
        });
      }
    }
    found.sort((a, b) => b.score - a.score);
    let kept = 0;
    for (const { spot } of found) {
      if (kept >= PER_STONE[kind]) break;
      if (this.spots.some((other) => other.kind === kind && other.stand.distanceTo(spot.stand) < 0.52 * size)) continue;
      spot.bath = kind === 'bulbul' && this.hasBath(world, spot, size);
      this.spots.push(spot);
      kept++;
    }
  }

  /** At least a third of the water it can reach from there is fit to bathe in. */
  private hasBath(world: FaunaWorld, { stand, outward }: ShoreSpot, size: number): boolean {
    const [near, far] = POND_CONFIG.fauna.birds.water.bathReach;
    let fit = 0;
    for (let i = 0; i < 15; i++) {
      const a = outward + ((i % 5) / 4 - 0.5) * 1.5;
      const reach = near + ((far - near) * Math.floor(i / 5)) / 2;
      if (isBathWater(world, stand.x + Math.sin(a) * reach, stand.z + Math.cos(a) * reach, size)) fit++;
    }
    return fit >= 5;
  }

  /** The most level place on the dry stone behind a spot, a few hops up from the water. */
  private wayUp(
    world: FaunaWorld,
    surface: StoneSurface,
    x: number,
    y: number,
    z: number,
    dx: number,
    dz: number,
    size: number,
    kind: BirdKind,
  ): THREE.Vector3 | null {
    let best = 0.55;
    let at: THREE.Vector3 | null = null;
    for (let step = 1; step <= 6; step++) {
      const back = (0.18 + step * 0.11) * size;
      for (const side of [0, -0.45, 0.45]) {
        const ux = x - dx * back + dz * side * back;
        const uz = z - dz * back - dx * side * back;
        const top = surface.heightAt(ux, uz);
        // Neither under water nor a climb.
        if (top < y || top > y + back * 1.4 + 0.03) continue;
        surface.restOn(ux, uz, 0.13 * size, this.normal, -0.12);
        if (viewInset(world.bounds, ux, uz) < standHeight(kind) * size + 0.22 * size) continue;
        const score = this.normal.y - 0.03 * step;
        if (score <= best) continue;
        best = score;
        at = (at ?? new THREE.Vector3()).set(ux, top, uz);
      }
    }
    return at;
  }
}
