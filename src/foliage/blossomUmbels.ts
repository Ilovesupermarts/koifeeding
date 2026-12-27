import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { wander } from '../utils/wander';
import type { PondBounds } from '../types/pond';
import { FOLIAGE_KIND, keepFacing, type FoliagePiece } from './canopyFoliage';
import { LEAF_CANVAS_SIZE } from './leafTexture';
import {
  BLOOM_LAYER,
  BLOOM_RADIUS,
  bloomLayerOf,
  BUD_FOOT,
  BUD_LENGTH,
  SAKURA_CLUSTERS,
  SPUR_X,
  SPUR_Y,
  YOUNG_LEAF_LENGTH,
  type ClusterBud,
  type ClusterFlower,
} from './sakuraTexture';

const CFG = POND_CONFIG.foliage.sakuraBranches.blooms;

/** Where the calyx tube of a blossom ends below its throat (radii). */
const CALYX_TUBE = 0.3;
/** Shapes of the pieces that are only sheets: a bud is round, a young leaf folded along its midrib. */
const BUD_SHAPE = new THREE.Vector4(-1.9, -0.3, 0, 0.26);
const OPENING_SHAPE = new THREE.Vector4(-1.3, -0.3, 0, 0.34);
const YOUNG_LEAF_SHAPE = new THREE.Vector4(2.2, -0.35, 0, 0.45);
/** Neighbouring petals are this far apart: a blossom may be turned by up to half of it either way. */
const PETAL = (Math.PI * 2) / 5;

/**
 * One blossom, bud or young leaf of a cluster (*hana-busa*, an umbel) on its own stalk, or the woody
 * spur all of them grow from. Everything `rest*` and `*Offset` is measured from the foot of the stalk
 * in world axes, as the cluster hangs in still air.
 */
export interface Bloom extends FoliagePiece {
  /** An open or opening flower: birds drink from it, and petals come off it. */
  readonly flower: boolean;
  readonly offset: THREE.Vector3;
  readonly elbow: THREE.Vector3;
  readonly rest: THREE.Quaternion;
  readonly phase: number;
  /** Nodding under raindrops: rotation (radians, world x and z) and its speed. */
  nodX: number;
  nodZ: number;
  nodVelX: number;
  nodVelZ: number;
}

/** One cluster: everything on it grows from the tip of its spur, `spur` away from the twig. */
export interface Umbel {
  readonly spur: THREE.Vector3;
  readonly blooms: Bloom[];
}

/** What the wind does to a cluster in this frame. */
export interface UmbelWind {
  /** Felt there (≈ 0 still .. 2 storm gust), and the part of it that is in the resting pose. */
  force: number;
  steady: number;
  dirX: number;
  dirZ: number;
  /** Clocks of the eddies there, and of the quick trembling. */
  eddies: number;
  time: number;
  /** 0 .. 1: how much blossoms tremble. */
  gusty: number;
}

const X = new THREE.Vector3();
const Y = new THREE.Vector3();
const Z = new THREE.Vector3();
const V = new THREE.Vector3();
const AWAY = new THREE.Vector3();
const M = new THREE.Matrix4();
const Q = new THREE.Quaternion();

const mix = THREE.MathUtils.lerp;

/**
 * Grows the cluster of a painting (`SAKURA_CLUSTERS`) in space: `width` wide, in the plane `hang`
 * turns to (blade along -z, away from the twig), each blossom at its own height, turned its own way
 * and still facing the viewer (`toViewer`, unit vector). `sunk`: how far behind its twig it hangs.
 */
export function growUmbel(
  variant: number,
  width: number,
  hang: THREE.Quaternion,
  toViewer: THREE.Vector3,
  sunk: number,
  rng: () => number,
): Umbel {
  const { flowers, buds = [], leaves = [] } = SAKURA_CLUSTERS[variant];
  const between = (a: number, b: number): number => a + (b - a) * rng();
  // Some are the mirror image of their painting.
  const hand = rng() < 0.5 ? -1 : 1;
  /** Cluster canvas -> world, from the tip of the spur. */
  const place = (x: number, y: number, height: number, out: THREE.Vector3): THREE.Vector3 =>
    out
      .set(((x - SPUR_X) / LEAF_CANVAS_SIZE) * hand, height, (y - SPUR_Y) / LEAF_CANVAS_SIZE)
      .multiplyScalar(width)
      .applyQuaternion(hang)
      .addScaledVector(toViewer, -sunk);
  const direction = (angle: number, height: number, out: THREE.Vector3): THREE.Vector3 =>
    out.set(Math.cos(angle) * hand, height, Math.sin(angle)).applyQuaternion(hang).normalize();

  const spur = new THREE.Vector3(between(-0.4, 0.4), between(0.1, 0.5), -1)
    .applyQuaternion(hang)
    .setLength(CFG.spurLength * between(0.75, 1.2) * (width / 0.46));
  const spurRadius = CFG.spurRadius * (width / 0.46);

  const grow = (
    kind: number,
    layer: number,
    flower: boolean,
    size: number,
    shape: THREE.Vector4,
    neckY: number,
    neckZ: number,
    stalk: number,
    offset: THREE.Vector3,
    rest: THREE.Quaternion,
  ): Bloom => {
    // Leaves the spur its own way and comes to its blossom from behind.
    const neck = new THREE.Vector3(0, neckY, neckZ).multiplyScalar(size).applyQuaternion(rest).add(offset);
    const length = neck.length();
    const behind = kind === FOLIAGE_KIND.blossom ? Y.set(0, -1, 0) : Y.set(0, 0, 1);
    const elbow = behind
      .clone()
      .applyQuaternion(rest)
      .multiplyScalar(0.5 * length)
      .add(neck)
      .addScaledVector(spur, (0.95 * length) / spur.length())
      .multiplyScalar(0.5);
    return {
      kind,
      layer,
      flower,
      size,
      shape,
      neckY,
      neckZ,
      stalk,
      offset,
      elbow,
      rest,
      phase: between(0, 40),
      nodX: 0,
      nodZ: 0,
      nodVelX: 0,
      nodVelZ: 0,
      pos: new THREE.Vector3(),
      quat: new THREE.Quaternion(),
      foot: new THREE.Vector3(),
      bent: new THREE.Vector3(),
      slot: 0,
      shade: 1,
      underX: 0,
      underZ: 0,
    };
  };

  const blossom = ({ at, radius, tilt, lean, palette }: ClusterFlower, i: number): Bloom => {
    const top = flowers.length > 1 ? i / (flowers.length - 1) : 1;
    const height = mix(CFG.depth[0], CFG.depth[1], top) + between(-0.035, 0.035);
    const offset = place(at[0], at[1], height, new THREE.Vector3());
    // Leans the way it is painted, more or less, but never turns its back on the viewer.
    const facing = Math.min(tilt, 0.98) * between(0.86, 1);
    const away = Math.sqrt(1 - facing * facing);
    const around = lean + between(-0.5, 0.5);
    Y.set(Math.sin(around) * away * hand, facing, -Math.cos(around) * away).applyQuaternion(hang).normalize();
    turnTo(Y, toViewer, CFG.minFacing);
    // Its first petal points where it leans to: the order in which a cup covers itself.
    const seen = Y.dot(toViewer);
    AWAY.copy(Y).multiplyScalar(seen).sub(toViewer);
    if (AWAY.lengthSq() < 1e-4) AWAY.set(1, 0, 0).addScaledVector(Y, -Y.x);
    X.copy(AWAY).normalize().applyAxisAngle(Y, between(-0.5, 0.5) * PETAL);
    Z.crossVectors(X, Y);
    const rest = new THREE.Quaternion().setFromRotationMatrix(M.makeBasis(X, Y, Z));
    const size =
      ((radius / LEAF_CANVAS_SIZE) * width * CFG.size * (1 + CFG.sizeSpread * between(-1, 1))) / BLOOM_RADIUS;
    const shape = new THREE.Vector4(
      between(...CFG.cup),
      between(...CFG.hollow),
      CFG.uneven * between(0.4, 1.4),
      between(0, Math.PI * 2),
    );
    const stalk = CFG.stalkRadius * BLOOM_RADIUS * size;
    return grow(FOLIAGE_KIND.blossom, bloomLayerOf(palette), true, size, shape, -CALYX_TUBE * BLOOM_RADIUS, 0, stalk, offset, rest);
  };

  /** A sheet that points along `Z` (its painting's top is -z) and turns its face to the viewer. */
  const facingSheet = (pointing: THREE.Vector3): THREE.Quaternion => {
    Z.copy(pointing).negate();
    Y.copy(toViewer).addScaledVector(Z, -Z.dot(toViewer)).normalize();
    X.crossVectors(Y, Z);
    return new THREE.Quaternion().setFromRotationMatrix(M.makeBasis(X, Y, Z));
  };

  const bud = ({ at, angle, size: length, opening }: ClusterBud): Bloom => {
    const offset = place(at[0], at[1], between(-0.06, 0.1), new THREE.Vector3());
    const pointing = direction(angle, between(-0.3, 0.5), V).clone();
    const size = ((length / LEAF_CANVAS_SIZE) * width * between(0.92, 1.08)) / (BUD_LENGTH * (opening ? 1.2 : 1));
    const rest = facingSheet(pointing);
    offset.addScaledVector(pointing, size * (BUD_FOOT - BUD_LENGTH * 0.42));
    return grow(
      FOLIAGE_KIND.sheet,
      opening ? BLOOM_LAYER.opening : BLOOM_LAYER.bud,
      opening !== undefined,
      size,
      opening ? OPENING_SHAPE : BUD_SHAPE,
      0,
      BUD_FOOT,
      (CFG.stalkRadius * 44 * width) / LEAF_CANVAS_SIZE,
      offset,
      rest,
    );
  };

  const youngLeaf = ([foot, angle, length]: readonly [readonly [number, number], number, number]): Bloom => {
    const offset = place(foot[0], foot[1], 0, new THREE.Vector3());
    const pointing = direction(angle, between(-0.1, 0.35), V).clone();
    const size = ((length / LEAF_CANVAS_SIZE) * width) / YOUNG_LEAF_LENGTH;
    const rest = facingSheet(pointing);
    offset.addScaledVector(pointing, size * YOUNG_LEAF_LENGTH * 0.5);
    return grow(
      FOLIAGE_KIND.sheet,
      BLOOM_LAYER.youngLeaf,
      false,
      size,
      YOUNG_LEAF_SHAPE,
      0,
      YOUNG_LEAF_LENGTH / 2,
      (CFG.stalkRadius * 48 * width) / LEAF_CANVAS_SIZE,
      offset,
      rest,
    );
  };

  // The spur itself reaches back from its tip to the twig.
  const wood = grow(
    FOLIAGE_KIND.spur, 0, false, 0, new THREE.Vector4(), 0, 0, spurRadius, new THREE.Vector3(), new THREE.Quaternion(),
  );
  return {
    spur,
    blooms: [wood, ...leaves.map(youngLeaf), ...buds.map(bud), ...flowers.map(blossom)],
  };
}

/** Turns a direction toward `goal` until the cosine between them is at least `least`. */
function turnTo(direction: THREE.Vector3, goal: THREE.Vector3, least: number): void {
  const facing = direction.dot(goal);
  if (facing >= least) return;
  const aside = Math.sqrt(Math.max(1 - facing * facing, 1e-6));
  direction
    .addScaledVector(goal, -facing)
    .multiplyScalar(Math.sqrt(1 - least * least) / aside)
    .addScaledVector(goal, least);
}

/**
 * Hangs a cluster on its twig at `at`, turned by `turned` from its rest. The wind bends each stalk by
 * itself: no two blossoms move alike, and they pass in front of each other.
 */
export function swayUmbel(
  { spur, blooms }: Umbel,
  at: THREE.Vector3,
  turned: THREE.Quaternion,
  fullness: number,
  wind: UmbelWind,
  bounds: PondBounds,
): void {
  const { force, steady, dirX, dirZ, eddies, time, gusty } = wind;
  V.copy(spur).multiplyScalar(fullness).applyQuaternion(turned).add(at);
  for (const bloom of blooms) {
    if (bloom.kind === FOLIAGE_KIND.spur) {
      bloom.foot.copy(at);
      bloom.pos.copy(V);
      bloom.bent.copy(at).add(V).multiplyScalar(0.5);
      bloom.quat.copy(turned);
      continue;
    }
    const { offset, phase } = bloom;
    // Pushed downwind, as far as its stalk lies across the wind.
    const felt = force * Math.max(1 + 0.7 * wander(eddies * 1.25 + phase, 11), 0);
    const lean = (CFG.lean * (felt - steady)) / Math.max(offset.length(), 1e-4);
    const roam = CFG.roam * force;
    const tremble = CFG.tremble * gusty;
    let x = lean * offset.y * dirZ + roam * wander(eddies * 0.95 + phase * 1.7, 12);
    let y = lean * (offset.z * dirX - offset.x * dirZ) + 0.6 * roam * wander(eddies * 0.8 + phase * 2.3, 13);
    let z = -lean * offset.y * dirX + roam * wander(eddies * 1.05 + phase * 2.9, 14);
    if (tremble > 0) {
      x += tremble * wander(time * 4.6 + phase, 15);
      z += tremble * wander(time * 5.2 + phase * 1.3, 16);
    }
    const most = Math.sqrt(x * x + y * y + z * z) / CFG.leanMax;
    // Bends ever less the further it is bent.
    const yields = 1 / Math.sqrt(1 + most * most);
    x = x * yields + bloom.nodX;
    y *= yields;
    z = z * yields + bloom.nodZ;

    turnBy(Q, x, y, z).multiply(turned);
    // It comes out of the spur, not off its end.
    bloom.foot.lerpVectors(at, V, 0.5);
    bloom.bent.copy(bloom.elbow).multiplyScalar(fullness).applyQuaternion(Q).add(V);
    bloom.pos.copy(offset).multiplyScalar(fullness).applyQuaternion(Q).add(V);
    const head = CFG.headShare;
    bloom.quat.copy(turnBy(TURN, x * head, y * head, z * head)).multiply(Q).multiply(bloom.rest);
    keepFacing(bloom.quat, bloom.pos, bounds, CFG.minFacing);
  }
}

const TURN = new THREE.Quaternion();

/** Rotation by a small rotation vector (radians). */
function turnBy(out: THREE.Quaternion, x: number, y: number, z: number): THREE.Quaternion {
  return out.set(x / 2, y / 2, z / 2, 1).normalize();
}

/** A raindrop hits a blossom off its middle: it nods and rises again. */
export function hitBloom(bloom: Bloom): void {
  const around = Math.random() * Math.PI * 2;
  const kick = CFG.hitKick * (0.5 + Math.random());
  bloom.nodVelX += Math.cos(around) * kick;
  bloom.nodVelZ += Math.sin(around) * kick;
}

export function springBloom(bloom: Bloom, dt: number): void {
  const { nodX, nodZ, nodVelX, nodVelZ } = bloom;
  if (nodX === 0 && nodZ === 0 && nodVelX === 0 && nodVelZ === 0) return;
  if (Math.abs(nodX) + Math.abs(nodZ) < 1e-4 && Math.abs(nodVelX) + Math.abs(nodVelZ) < 1e-3) {
    bloom.nodX = bloom.nodZ = bloom.nodVelX = bloom.nodVelZ = 0;
    return;
  }
  const pace = CFG.nodPace;
  const kept = Math.exp(-2 * CFG.nodDamping * pace * dt);
  bloom.nodVelX = (nodVelX - pace * pace * nodX * dt) * kept;
  bloom.nodVelZ = (nodVelZ - pace * pace * nodZ * dt) * kept;
  bloom.nodX += bloom.nodVelX * dt;
  bloom.nodZ += bloom.nodVelZ * dt;
}
