import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { PondHabitat } from '../pond/PondHabitat';
import type { ShoreIce } from '../pond/ShoreIce';
import type { FountainDisturbance, PondBounds } from '../types/pond';
import { pondHalfWidthAtZ } from '../utils/pondFrustum';

/** Small ring on the water. */
export interface FaunaSplash {
  readonly size: number;
  readonly strength: number;
  readonly durationScale: number;
}

/** What the animals do to the rest of the pond (world positions). */
export interface PondFaunaEvents {
  /** Something touches the water. `wave` rocks floating pellets; `ambient` rings may be skipped in rain. */
  onSplash(x: number, z: number, splash: FaunaSplash, wave: number, ambient: boolean): void;
  /** Air carried under by something diving in. */
  onBubbles(x: number, z: number, intensity: number): void;
  /** A frog or terrapin drops into the water. */
  onPlop(x: number, z: number, intensity: number): void;
  /** A frog calls: `croaks` in a row, `voice` 0..1 is its own pitch. */
  onFrogCall(x: number, z: number, voice: number, croaks: number): void;
  /** Feet or a snout stir up the floor. */
  onSilt(x: number, y: number, z: number, strength: number): void;
  /** Winter: a bird shakes `count` pieces of snow off a bough at `at`; they start out with `push` (units/s). */
  onBranchSnow(at: Readonly<THREE.Vector3>, push: Readonly<THREE.Vector3>, count: number): void;
}

/** A lily pad an animal can sit on (moves and rocks with the water). */
export interface FloatingPad {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly radius: number;
  readonly mesh: THREE.Object3D;
}

/** The foliage as the animals see it. */
export interface PadHost {
  readonly pads: readonly FloatingPad[];
  /** How far inside the view a pad's middle is (negative outside). */
  padInset(index: number): number;
  /** Tip of the lotus bud a pad carries (written to `out`); false if it has none. */
  budTip(index: number, out: THREE.Vector3): boolean;
  /** Something lands on or pushes off a pad at a world position. */
  pressPad(index: number, x: number, z: number, kick: number): void;
}

/** The boughs as the birds see them; all places are where the wind holds them now. */
export interface BlossomHost {
  /** Goes up whenever the boughs are laid out anew. */
  readonly boughsVersion: number;
  /** Whether there is blossom on the boughs. */
  readonly inBloom: boolean;
  /** Whether they are bare (winter). */
  readonly isBare: boolean;
  /** Places to sit: blossom clusters in spring, spots on the wood in autumn and winter. */
  readonly clusterCount: number;
  /** On a corner sprig close to the lens, where nobody can sit. */
  isSprig(cluster: number): boolean;
  /** Spot on the wood `along` (units) from where a cluster grows, and the wood's direction. */
  woodAt(cluster: number, along: number, out: THREE.Vector3, direction?: THREE.Vector3): THREE.Vector3;
  /** The place nearest to `along` that is no farther out than this share of the twig, where the wood is firm. */
  footing(cluster: number, along: number, farthest: number): number;
  /** Spot on a cluster's flowers, off its middle by shares of its size. */
  flowerAt(cluster: number, x: number, z: number, out: THREE.Vector3): THREE.Vector3;
  /** How much a corner sprig hides something of radius `r` seen at (x, z) on the water (0..1). */
  sprigCover(x: number, z: number, r: number): number;
  /** Radius of the wood there. */
  girthAt(cluster: number, along: number): number;
  /** Weight resting there: to be told again every frame. */
  bearWeight(cluster: number, along: number, weight: number): void;
  /** A kick (units/s) for the twig, `share` of it for its bough. */
  shakeTwig(cluster: number, x: number, down: number, z: number, share: number): void;
  /** Knocks a petal off a cluster. */
  knockPetal(cluster: number): void;
}

/** Everything around the animals, refreshed by `PondFauna` once a frame. */
export interface FaunaWorld {
  bounds: PondBounds;
  readonly habitat: PondHabitat;
  readonly foliage: PadHost & BlossomHost;
  readonly events: PondFaunaEvents;
  fountain: Readonly<FountainDisturbance> | null;
  /** Koi heads and bodies: xyz and radius (0 = unused), two per koi, and how fast each koi swims. */
  koi: readonly THREE.Vector4[];
  readonly koiSpeed: Float32Array;
  /** Terrapins in the water (xyz, radius 0: on land): koi and small fish make room for them. */
  readonly swimmers: THREE.Vector4[];
  time: number;
  /** Hour of the day by the local sun (6 = sunrise, 18 = sunset). */
  solarHour: number;
  sunElevation: number;
  night: number;
  rain: number;
  /** How hard it snows, 0..1. */
  snow: number;
  /** Thin ice along the banks (nowhere but in winter). */
  readonly ice: Pick<ShoreIce, 'at'>;
  wind: number;
  windDirX: number;
  windDirZ: number;
  cloud: number;
  /** 0 autumn .. 1 cherry season. */
  spring: number;
  /** 0 .. 1 as the garden turns to winter: from 0.5 on the animals of the warm seasons sleep out of sight. */
  winter: number;
}

/** A turning wish on the water plane, not normalized. */
export interface Steer {
  x: number;
  z: number;
}

export const randomIn = (range: readonly [number, number]): number =>
  range[0] + Math.random() * (range[1] - range[0]);

/** A value that also has a speed, so that it starts and stops softly. */
export interface Gliding {
  at: number;
  speed: number;
}

/** Glides toward `goal` without overshooting; `rate`: how briskly (1/s). */
export function glide(value: Gliding, goal: number, rate: number, dt: number): number {
  const off = value.at - goal;
  const pull = (value.speed + rate * off) * dt;
  const left = Math.exp(-rate * dt);
  value.speed = (value.speed - rate * pull) * left;
  value.at = goal + (off + pull) * left;
  return value.at;
}

export const approach = (from: number, to: number, rate: number, dt: number): number =>
  from + (to - from) * (1 - Math.exp(-rate * dt));

/** Shortest turn from one heading to another. */
export const turnBetween = (from: number, to: number): number =>
  Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** How far inside the visible water a point is (world units, negative outside). */
export function viewInset(bounds: PondBounds, x: number, z: number): number {
  return Math.min(pondHalfWidthAtZ(bounds, z) - Math.abs(x), z - bounds.topZ, bounds.bottomZ - z);
}

/** Left of this (±1 at the edges) the overhanging boughs may be in the way. In winter they are longer (`bare`). */
export function canopyEdge(bounds: PondBounds, bare = false): number {
  const { branches, winterBranches } = POND_CONFIG.foliage;
  const [portrait, landscape] = bare ? winterBranches.reach : [branches.portraitReachFrac, branches.landscapeReachFrac];
  return (bounds.halfWidth > bounds.halfHeight ? landscape : portrait) * 2 - 1;
}

/** Moves a point on the water plane at least `room` inside the view. */
export function bringInside(bounds: PondBounds, p: { x: number; z: number }, room: number): void {
  p.z = THREE.MathUtils.clamp(p.z, bounds.topZ + room, bounds.bottomZ - room);
  const reach = Math.max(0, pondHalfWidthAtZ(bounds, p.z) - room);
  p.x = THREE.MathUtils.clamp(p.x, -reach, reach);
}

/** `viewInset()` for a point at height `y`, where it appears on the screen. */
export function viewInsetAtHeight(bounds: PondBounds, x: number, y: number, z: number): number {
  const scale = 1 - y / bounds.cameraY;
  return viewInset(bounds, x / scale, (z - (bounds.cameraZ * y) / bounds.cameraY) / scale);
}

/** Seconds from one croak to the next (sound and swelling throat keep step). */
export const croakEvery = (voice: number): number => 0.2 + voice * 0.05;

/** Makes a swimmer give way to koi closer than `room` to its body. */
export function giveWayToKoi(world: FaunaWorld, x: number, y: number, z: number, room: number, out: Steer): void {
  for (const koi of world.koi) {
    if (koi.w <= 0) continue;
    const dx = x - koi.x;
    const dz = z - koi.z;
    const reach = koi.w + room;
    const dist = Math.hypot(dx, (y - koi.y) * 1.4, dz);
    if (dist >= reach) continue;
    const flat = Math.hypot(dx, dz) || 1e-3;
    const push = (1 - dist / reach) * 3;
    out.x += (dx / flat) * push;
    out.z += (dz / flat) * push;
  }
}

/** Orientation of an animal lying on a slope: its back along `normal`, heading `yaw`, nose up by `pitch`. */
export function layOn(
  out: THREE.Quaternion,
  normal: Readonly<THREE.Vector3>,
  yaw: number,
  pitch: number,
): THREE.Quaternion {
  LEAN.setFromUnitVectors(UP, normal);
  TURN.setFromEuler(POSE.set(-pitch, yaw, 0));
  return out.multiplyQuaternions(LEAN, TURN);
}

const UP = new THREE.Vector3(0, 1, 0);
const LEAN = new THREE.Quaternion();
const TURN = new THREE.Quaternion();
const POSE = new THREE.Euler(0, 0, 0, 'YXZ');

/**
 * Bends a swimmer's course round stones reaching up to its depth, off the pond's edges and out of
 * the fountain's churned water. (`fx`, `fz`): the way it is heading; `room`: free water it wants.
 */
export function steerClear(
  world: FaunaWorld,
  x: number,
  y: number,
  z: number,
  fx: number,
  fz: number,
  room: number,
  out: Steer,
  ignoreRock = -1,
): void {
  const { bounds, habitat, fountain } = world;
  for (const inst of habitat.rocks) {
    const { rock } = inst;
    if (rock.id === ignoreRock || rock.topY < y - room * 0.5) continue;
    const dx = x - rock.x;
    const dz = z - rock.z;
    const reach = PondHabitat.radiusAt(inst, y) + room;
    const distSq = dx * dx + dz * dz;
    if (distSq >= reach * reach || distSq < 1e-6) continue;
    const dist = Math.sqrt(distSq);
    const nx = dx / dist;
    const nz = dz / dist;
    const push = (1 - dist / reach) * 3;
    const side = -nz * fx + nx * fz >= 0 ? 1 : -1;
    out.x += (nx - nz * side * 0.8) * push;
    out.z += (nz + nx * side * 0.8) * push;
  }
  const halfWidth = pondHalfWidthAtZ(bounds, z) - 0.25;
  if (Math.abs(x) > halfWidth) out.x -= Math.sign(x) * (0.8 + (Math.abs(x) - halfWidth) * 3);
  if (z < bounds.topZ + 0.35) out.z += 0.8 + (bounds.topZ + 0.35 - z) * 3;
  if (z > bounds.bottomZ - 0.35) out.z -= 0.8 + (z - bounds.bottomZ + 0.35) * 3;
  if (!fountain) return;
  const stoneX = x - fountain.stoneCenterX;
  const stoneZ = z - fountain.stoneCenterZ;
  const stoneDist = Math.hypot(stoneX, stoneZ) || 1e-3;
  const stoneReach = fountain.stoneRadius + room + 0.2;
  if (stoneDist < stoneReach) {
    const push = (1 - stoneDist / stoneReach) * 5;
    out.x += (stoneX / stoneDist) * push;
    out.z += (stoneZ / stoneDist) * push;
  }
  const churnX = x - fountain.impactX;
  const churnZ = z - fountain.impactZ;
  const churn = Math.hypot(churnX, churnZ) || 1e-3;
  const churnReach = fountain.plungeRadius + room;
  if (churn < churnReach) {
    const push = (1 - churn / churnReach) * 3 * Math.max(0.2, 1 + y / 1.6);
    out.x += (churnX / churn) * push;
    out.z += (churnZ / churn) * push;
  }
}

/**
 * Slides a swimmer round the shoreline boulders, `room` from their outlines. One that has just come
 * off a boulder is still over its foot: it is eased clear at a gentle pace, never shoved.
 */
export function keepOffBoulders(
  habitat: PondHabitat,
  from: Readonly<THREE.Vector3>,
  p: THREE.Vector3,
  room: number,
  dt: number,
): void {
  const gap = habitat.shorelineGap(from.x, p.y, from.z);
  habitat.slideAlongShoreline(from, p, Math.min(room, gap + dt * 0.25));
}
