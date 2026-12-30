import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';
import { standHeight, type BirdKind } from './birdModel';
import { viewInset, viewInsetAtHeight, type FaunaWorld } from './faunaWorld';
import { Perches, underBadge, underBoughs, type Boulder } from './perches';
import type { StoneSurface } from './StoneSurface';

/** A place at the water's edge of a boulder where a bird can drink, or from whose rim a white-eye hops in to bathe. */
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
  /** There is room in front of it to bathe, and its bill reaches the water from there. */
  bath: boolean;
  readonly drink: boolean;
  /** The bird that sits here or is on its way. */
  taken: object | null;
}

/** Where a bulbul hovers to sip from the fountain's falling water. */
export interface PourSpot {
  /** Middle of its body, its heading, and where its bill goes in. */
  readonly at: THREE.Vector3;
  readonly heading: number;
  readonly bill: THREE.Vector3;
}

/** Highest its feet can stand to reach the water, and how far ahead of them the bill goes in (× its length). */
const FEET_MAX: Readonly<Record<BirdKind, number>> = { whiteEye: 0.25, bulbul: 0.21, enaga: 0.2, kawasemi: 0 };
const AHEAD: Readonly<Record<BirdKind, number>> = { whiteEye: 0.42, bulbul: 0.44, enaga: 0.38, kawasemi: 0 };
/** Where its tail is, behind its feet (× its length). */
const TAIL_AT = [0.3, 0.38, 0.46] as const;
const LONG_TAIL_AT = [0.32, 0.46, 0.6] as const;
/** Highest the stone behind it may rise over its feet (× its length): its tail has to clear it. */
const TAIL_ROOM = 0.33;
/** A long tail is lifted higher over the rock behind it. */
const LONG_TAIL_ROOM = 0.5;
const GRID = 71;
/** Rims to bathe from (× length): highest over the water, farthest from it, how far beyond the edge it goes in, and room side by side. */
const RIM = { grid: 45, high: 0.7, far: 0.4, beyond: 0.58, apart: 0.86, most: 4 } as const;
/**
 * A hovering bulbul's body: how far beside the falling water and how far below where its bill goes in
 * (× length), and how far downstream it keeps from what the viewer sees behind it.
 */
const HOVER = { beside: 0.47, below: 0.1, downstream: 0.7 } as const;
/** From wing tip to wing tip (× length). */
const WING_SPOTS = [-0.62, -0.3, 0, 0.3, 0.62] as const;
/** Room between two birds that stand at the water's edge, bill to tail (× length): round a small boulder their tails meet first. */
const SIDE_BY_SIDE = 0.2;
/** So many of one kind find room round one boulder. */
const PER_STONE: Readonly<Record<BirdKind, number>> = { whiteEye: 4, bulbul: 2, enaga: 4, kawasemi: 1 };
/** Ice reaches so far beyond the stones it grows round, and its edge may be so near under a drinking bill. */
const ICE_REACH = 0.45;
const OPEN_WATER = -0.02;
/**
 * A kingfisher's lookout: how level (1: quite) and how high over the water at least, room to the edge of
 * the view and to the fountain's falling water (× its length), and how far out it watches the water.
 */
const LOOKOUT = { level: 0.8, high: 0.1, inset: 0.52, pour: 1.7, watches: [0.9, 1.5, 2.2] } as const;

/** No boughs hang over it, nor within `room` along the bank. */
const inTheOpen = (bounds: PondBounds, x: number, z: number, room: number): boolean =>
  !underBoughs(bounds, x, z - room) && !underBoughs(bounds, x, z + room);

/** Water where a bird of `size` can bathe: in view, in the open, clear of stones and the fountain. */
export const isBathWater = (world: FaunaWorld, x: number, z: number, size: number): boolean =>
  viewInset(world.bounds, x, z) > 0.6 * size && inTheOpen(world.bounds, x, z, 0.6 * size) && Perches.isOpen(world, x, z, 0.45 * size);

/** Water beside `surface` where a white-eye of `size` that heads `heading` can splash, its wings clear of all stones. */
export function isPool(world: FaunaWorld, surface: StoneSurface, x: number, z: number, heading: number, size: number): boolean {
  if (viewInset(world.bounds, x, z) < 0.45 * size || !inTheOpen(world.bounds, x, z, 0.45 * size)) return false;
  if (!Perches.isOpen(world, x, z, 0.42 * size, surface.stone.rock.id) || surface.heightAt(x, z) > -0.05) return false;
  for (const side of [-0.38, 0.38]) {
    if (surface.heightAt(x + Math.cos(heading) * side * size, z - Math.sin(heading) * side * size) > 0) return false;
  }
  return true;
}

/** No lily pad has drifted within `room` of (x, z). */
export const isClearOfPads = ({ foliage }: FaunaWorld, x: number, z: number, room: number): boolean =>
  foliage.pads.every((pad) => Math.hypot(x - pad.x, z - pad.z) > pad.radius + room);

/** How near two birds of length `size` come to each other as they stand at `a` and `b`, facing the water. */
function between(a: ShoreSpot, b: ShoreSpot, size: number): number {
  let least = Infinity;
  for (let i = -2; i <= 2; i++) {
    const x = a.stand.x + Math.sin(a.outward) * 0.21 * i * size;
    const z = a.stand.z + Math.cos(a.outward) * 0.21 * i * size;
    for (let j = -2; j <= 2; j++) {
      least = Math.min(least, Math.hypot(x - b.stand.x - Math.sin(b.outward) * 0.21 * j * size, z - b.stand.z - Math.cos(b.outward) * 0.21 * j * size));
    }
  }
  return least;
}

/** Where birds come down to the water, on every boulder of the shoreline that has room for them. */
export class ShoreSpots {
  public readonly spots: ShoreSpot[] = [];
  /** Beside the fountain, if there is room for a bird. */
  public pour: PourSpot | null = null;
  private readonly normal = new THREE.Vector3();

  /** Looks for the spots of these birds anew, after the stones were laid out or the season has changed. */
  public find(world: FaunaWorld, perches: Perches, kinds: readonly BirdKind[]): void {
    const size = (kind: BirdKind): number => POND_CONFIG.fauna.birds[kind].size[1];
    this.spots.length = 0;
    for (const surface of perches.surfaces) {
      const boulder = perches.boulders.find((other) => other.surface === surface) ?? null;
      for (const kind of kinds) {
        if (kind === 'kawasemi') this.searchLookout(world, surface, boulder, size(kind));
        else this.search(world, surface, boulder, kind, size(kind));
      }
      if (kinds.includes('whiteEye')) this.searchRim(world, surface, boulder, size('whiteEye'));
    }
    this.pour = kinds.includes('bulbul') ? this.findPour(world, perches, size('bulbul')) : null;
  }

  /** Nobody is there or on the way, neither a bird nor what else sits on boulders. */
  public isFree(spot: ShoreSpot, bird: object, size: number): boolean {
    if (spot.taken && spot.taken !== bird) return false;
    if (spot.boulder?.sitter && spot.boulder.sitter !== this) return false;
    for (const other of this.spots) {
      if (other === spot || !other.taken || other.taken === bird) continue;
      const room = other.kind === spot.kind ? size * 0.5 : 0.75;
      if (Math.hypot(other.stand.x - spot.stand.x, other.stand.z - spot.stand.z) < room) return false;
      if (other.kind === spot.kind && between(other, spot, size) < SIDE_BY_SIDE * size) return false;
      if (other.alight.distanceTo(spot.stand) < room * 1.2) return false;
    }
    return true;
  }

  /** Keeps a spot for a bird, and frogs and terrapins off its boulder. */
  public take(spot: ShoreSpot, bird: object, size: number): void {
    spot.taken = bird;
    const { up, stand, alight } = spot;
    const crowded = this.spots.some(
      (other) => other !== spot && other.taken && Math.min(other.alight.distanceTo(up), other.stand.distanceTo(up)) < size * 0.8,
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
    // In winter it may also stand on the ice, at its edge.
    const icy = world.winter > 0.5;
    const reach = icy ? Math.min(rock.radius * 1.15 + ICE_REACH, surface.reach * 0.98) : rock.radius * 1.15;
    const lowest = icy ? 0.003 : 0.012;
    const tail = kind === 'enaga' ? LONG_TAIL_AT : TAIL_AT;
    for (let i = 0; i < GRID; i++) {
      for (let j = 0; j < GRID; j++) {
        const x = rock.x + ((i * 2) / (GRID - 1) - 1) * reach;
        const z = rock.z + ((j * 2) / (GRID - 1) - 1) * reach;
        const y = surface.heightAt(x, z);
        if (y < lowest || y > FEET_MAX[kind] * size) continue;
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
        if (icy && ((world.ice.at(wx, wz)?.depth ?? -1) > OPEN_WATER || !Perches.isOpen(world, x, z, 0.32 * size, rock.id))) continue;
        if (!Perches.isOpen(world, wx + dx * 0.4 * size, wz + dz * 0.4 * size, 0.2 * size, rock.id)) continue;
        // Room for its tail behind it.
        let behind = -Infinity;
        for (const back of tail) behind = Math.max(behind, surface.heightAt(x - dx * back * size, z - dz * back * size) - y);
        if (behind > (kind === 'enaga' ? LONG_TAIL_ROOM : TAIL_ROOM) * size) continue;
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
            drink: true,
            taken: null,
          },
        });
      }
    }
    found.sort((a, b) => b.score - a.score);
    let kept = 0;
    for (const { spot } of found) {
      if (kept >= PER_STONE[kind]) break;
      if (this.spots.some((other) => other.kind === kind && other.drink && other.stand.distanceTo(spot.stand) < 0.52 * size)) continue;
      spot.bath = kind === 'bulbul' && this.hasBath(world, spot, size);
      this.spots.push(spot);
      kept++;
    }
  }

  /** The kingfisher's place on a boulder: high, level, on top of the snow, with open water before it. */
  private searchLookout(world: FaunaWorld, surface: StoneSurface, boulder: Boulder | null, size: number): void {
    const { rock } = surface.stone;
    const { bounds, fountain } = world;
    const { normal } = this;
    let best = -Infinity;
    let found: ShoreSpot | null = null;
    for (let i = 0; i < 25; i++) {
      for (let j = 0; j < 25; j++) {
        const x = rock.x + (i / 12 - 1) * rock.radius * 0.8;
        const z = rock.z + (j / 12 - 1) * rock.radius * 0.8;
        const y = surface.heightAt(x, z);
        if (y < LOOKOUT.high || viewInsetAtHeight(bounds, x, y, z) < LOOKOUT.inset * size) continue;
        if (!inTheOpen(bounds, x, z, 0.4 * size) || underBadge(bounds, x, y, z, 0.6 * size)) continue;
        if (fountain && Math.hypot(x - fountain.impactX, z - fountain.impactZ) < LOOKOUT.pour * size) continue;
        surface.restOn(x, z, 0.1 * size, normal, 0);
        if (normal.y < LOOKOUT.level) continue;
        const score = y * 1.6 + normal.y;
        if (score <= best) continue;
        // The way it looks: where most of the water is open.
        let most = 0;
        let outward = 0;
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2;
          let open = 0;
          for (const far of LOOKOUT.watches) {
            for (const side of [-0.35, 0, 0.35]) {
              const wx = x + Math.sin(a + side) * far;
              const wz = z + Math.cos(a + side) * far;
              if (viewInset(bounds, wx, wz) > 0.3 && Perches.isOpen(world, wx, wz, 0.2, rock.id) && (world.ice.at(wx, wz)?.depth ?? -1) < 0) open++;
            }
          }
          if (open <= most) continue;
          most = open;
          outward = a;
        }
        if (most < 4) continue;
        best = score;
        const stand = new THREE.Vector3(x, y, z);
        const water = new THREE.Vector3(x + Math.sin(outward), 0, z + Math.cos(outward));
        found = { kind: 'kawasemi', surface, boulder, up: stand, stand, alight: stand.clone(), outward, water, bath: false, drink: false, taken: null };
      }
    }
    if (found) this.spots.push(found);
  }

  /** Places along the rim of a boulder from which white-eyes can hop in side by side; only kept if there are at least two. */
  private searchRim(world: FaunaWorld, surface: StoneSurface, boulder: Boulder | null, size: number): void {
    const { rock } = surface.stone;
    const { bounds } = world;
    const { normal } = this;
    const found: Array<{ score: number; spot: ShoreSpot }> = [];
    for (let i = 0; i < RIM.grid; i++) {
      for (let j = 0; j < RIM.grid; j++) {
        const x = rock.x + ((i * 2) / (RIM.grid - 1) - 1) * rock.radius * 1.15;
        const z = rock.z + ((j * 2) / (RIM.grid - 1) - 1) * rock.radius * 1.15;
        const y = surface.heightAt(x, z);
        if (y < 0.012 || y > RIM.high * size) continue;
        if (viewInset(bounds, x, z) < 0.42 * size || !inTheOpen(bounds, x, z, 0.5 * size) || underBadge(bounds, x, y, z, 0.5 * size)) continue;
        // The shortest way to the water.
        let edge = RIM.far * size;
        let outward = 0;
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2;
          for (let at = 0.02; at < edge; at += 0.02) {
            if (surface.heightAt(x + Math.sin(a) * at, z + Math.cos(a) * at) >= 0) continue;
            edge = at;
            outward = a;
          }
        }
        if (edge === RIM.far * size) continue;
        surface.restOn(x, z, 0.13 * size, normal, -0.12);
        if (normal.y < 0.55) continue;
        const dx = Math.sin(outward);
        const dz = Math.cos(outward);
        let behind = -Infinity;
        for (const back of [0.3, 0.38, 0.46]) behind = Math.max(behind, surface.heightAt(x - dx * back * size, z - dz * back * size) - y);
        if (behind > TAIL_ROOM * size) continue;
        const water = new THREE.Vector3(x + dx * (edge + RIM.beyond * size), 0, z + dz * (edge + RIM.beyond * size));
        if (!isPool(world, surface, water.x, water.z, outward, size)) continue;
        const stand = new THREE.Vector3(x, y, z);
        found.push({
          score: normal.y - (y / size) * 0.6 - edge,
          spot: { kind: 'whiteEye', surface, boulder, up: stand, stand, alight: stand.clone(), outward, water, bath: true, drink: false, taken: null },
        });
      }
    }
    found.sort((a, b) => b.score - a.score);
    // The best place, and others near it.
    const kept: ShoreSpot[] = [];
    for (const { spot } of found) {
      if (kept.length >= RIM.most) break;
      if (kept.length > 0 && kept[0].stand.distanceTo(spot.stand) > 2.6 * size) continue;
      if (kept.some((other) => between(other, spot, size) < SIDE_BY_SIDE * size || other.water.distanceTo(spot.water) < RIM.apart * size)) continue;
      kept.push(spot);
    }
    if (kept.length > 1) this.spots.push(...kept);
  }

  /** Beside the falling water, in the open, with room for its wings; null if there is none. */
  private findPour(world: FaunaWorld, perches: Perches, size: number): PourSpot | null {
    const { fountain, bounds } = world;
    if (!fountain) return null;
    const { pourX, pourY, pourZ, flowDirX, flowDirZ, impactX, impactZ, stoneCenterX, stoneCenterZ, stoneRadius } = fountain;
    const y = pourY - HOVER.below * size;
    // Clear of the boulders, and of so much (`share`) of the fountain's own stones.
    const clear = (x: number, z: number, room: number, share = 1): boolean =>
      viewInsetAtHeight(bounds, x, y, z) > 0.1 &&
      Math.hypot(x - stoneCenterX, z - stoneCenterZ) > stoneRadius * share &&
      perches.surfaces.every((surface) => surface.heightAt(x, z) < y - room);
    // The viewer sees it farther back than it is, over the stones the spout rests on: by so much it rather hangs downstream.
    const behind = ((bounds.cameraZ - pourZ) * flowDirZ - pourX * flowDirX) * (y / (bounds.cameraY - y));
    let best = -Infinity;
    let spot: PourSpot | null = null;
    for (let i = 0; i < 48; i++) {
      const heading = (i / 48) * Math.PI * 2;
      const fx = Math.sin(heading);
      const fz = Math.cos(heading);
      const x = pourX - fx * HOVER.beside * size;
      const z = pourZ - fz * HOVER.beside * size;
      // From the side or a little against the stream: neither behind the spout nor right over the splash.
      const along = fx * flowDirX + fz * flowDirZ;
      if (along > 0.1 || along < -0.62 || Math.hypot(x - impactX, z - impactZ) < 0.36 * size) continue;
      if (viewInsetAtHeight(bounds, x, y, z) < 0.62 * size || underBadge(bounds, x, y, z, 0.6 * size) || underBoughs(bounds, x, z)) continue;
      // Only the tips of its wings may reach over the outer stones, which lie under water.
      if (!WING_SPOTS.every((side) => clear(x + fz * side * size, z - fx * side * size, 0.1, Math.abs(side) > 0.5 ? 0.75 : 1))) continue;
      if (!clear(x - fx * 0.45 * size, z - fz * 0.45 * size, 0.3 * size)) continue;
      // Rather where it can come from over open water, and on the side of the pond's middle: the bank's pale stones lie on the other.
      let open = 0;
      for (const back of [0.6, 1, 1.4]) if (clear(x - fx * back * size, z - fz * back * size, 0.2 * size)) open++;
      const inset = Math.min(viewInsetAtHeight(bounds, x, y, z), size);
      const score = open * 0.5 - Math.abs(along + HOVER.downstream * behind) + 0.3 * inset - 0.3 * Math.abs(x);
      if (score <= best) continue;
      best = score;
      spot = { at: new THREE.Vector3(x, y, z), heading, bill: new THREE.Vector3(pourX, pourY, pourZ) };
    }
    return spot;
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
