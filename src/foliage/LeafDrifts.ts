import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import type { FountainDisturbance, PondBounds, ShorelineCollider } from '../types/pond';
import { pondHalfWidthAtZ, pondNormFromXZ } from '../utils/pondFrustum';
import { wander } from '../utils/wander';
import { LEAF_CURL, LEAF_PLANE_SIZE, type LeafPaintings } from './FallingLeaves';
import { createLyingLeafMaterial } from './LeafLitter';
import type { LeafShadows } from './LeafShadows';
import type { LoosePaintings } from './leafTexture';
import type { WetLeafUniforms } from './leafWetness';
import { LEAF_SCALES, type LeafKind } from './seasonLeaves';

const CFG = POND_CONFIG.autumn.drifts;
const { ginkgoPlaces, ginkgoShare } = POND_CONFIG.autumn.litter;
const UP = new THREE.Vector3(0, 1, 0);
const RAYS = 16;

/** A round thing that leaves lie against: a lily pad. */
export interface DriftPad {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

interface DriftLeaf {
  layer: number;
  scale: number;
  /** Where it lies when nothing disturbs it, and the raft it belongs to. */
  homeX: number;
  homeZ: number;
  raft: number;
  x: number;
  z: number;
  velX: number;
  velZ: number;
  yaw: number;
  spin: number;
  readonly restYaw: number;
  readonly phase: number;
  readonly lift: number;
}

/**
 * Autumn: *fukiyose*, leaves the wind has blown together. They lie in loose rafts on the sheltered
 * water, in the corners between boulders and bank, and leave the open pond to the koi. Each leaf has
 * its place in the raft, to which the water slowly takes it back: a koi that comes up, a splash or a
 * lily pad parts them, and the gap closes again. So no leaf has to look for its neighbours, and a
 * hundred of them cost next to nothing.
 *
 * One draw call (each leaf brings its own soft shade on those below it); their shadows on the floor
 * go into the foliage's `LeafShadows`. In the other seasons there are none.
 */
export class LeafDrifts {
  public readonly mesh: THREE.InstancedMesh;
  private readonly leaves: DriftLeaf[] = [];
  private readonly bend: THREE.InstancedBufferAttribute;
  private readonly look: THREE.InstancedBufferAttribute;
  private readonly material: THREE.MeshStandardMaterial;
  private bounds!: PondBounds;
  private stones: readonly ShorelineCollider[] = [];

  private readonly uStir = { value: 0 };
  private readonly uTime = { value: 0 };
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpTilt = new THREE.Quaternion();
  private readonly tmpAxis = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();

  constructor(loose: LoosePaintings, wet: WetLeafUniforms) {
    const attribute = (): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(new Float32Array(CFG.most * 4), 4);
    this.bend = attribute();
    this.look = attribute();
    const blade = new THREE.PlaneGeometry(1, 1, 4, 4).rotateX(-Math.PI / 2);
    blade.setAttribute('aBend', this.bend);
    blade.setAttribute('aLook', this.look);
    this.material = createLyingLeafMaterial(loose, wet, this.uStir, this.uTime, true);
    this.mesh = new THREE.InstancedMesh(blade, this.material, CFG.most);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    // Over the lily pads (12), under the leaves that drift by on their own (13).
    this.mesh.renderOrder = 12.6;
  }

  /** Lays the rafts anew (new season or layout), or clears them (`paintings` null). */
  public gather(
    paintings: LeafPaintings | null,
    bounds: PondBounds,
    stones: readonly ShorelineCollider[],
    fountain: Readonly<FountainDisturbance> | null,
  ): void {
    this.bounds = bounds;
    this.stones = stones;
    this.leaves.length = 0;
    if (paintings) this.lay(paintings, fountain);
    const count = this.leaves.length;
    this.mesh.count = count;
    this.mesh.visible = count > 0;
    this.bend.needsUpdate = this.look.needsUpdate = true;
  }

  public get count(): number {
    return this.leaves.length;
  }

  /** Something struck the water: they give way. */
  public push(x: number, z: number, intensity: number): void {
    for (const leaf of this.leaves) {
      const dx = leaf.x - x;
      const dz = leaf.z - z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.03 || dist >= CFG.splashReach) continue;
      const kick = (1 - dist / CFG.splashReach) * CFG.splashPush * intensity;
      leaf.velX += (dx / dist) * kick;
      leaf.velZ += (dz / dist) * kick;
      leaf.spin += kick * 1.6 * Math.sin(leaf.phase * 3);
    }
  }

  public update(
    dt: number,
    time: number,
    windStrength: number,
    koi: ReadonlyArray<{ x: number; y: number; z: number; speed: number }>,
    pads: readonly DriftPad[],
    shadows: LeafShadows,
    shadowX: number,
    shadowY: number,
    shadowZ: number,
  ): void {
    const { leaves, tmpPos: p, tmpQuat: q, tmpAxis: axis } = this;
    if (leaves.length === 0) return;
    this.uTime.value = time % 1000;
    const sway = CFG.sway * (0.5 + windStrength);
    const ease = 1 - Math.exp(-CFG.giveWay * dt);
    leaves.forEach((leaf, i) => {
      // A raft rides to and fro as a whole, its leaves hardly against each other.
      const goalX = leaf.homeX + sway * wander(time * 0.13 + leaf.raft * 9, 21) + 0.012 * wander(time * 0.3 + leaf.phase, 22);
      const goalZ = leaf.homeZ + sway * wander(time * 0.13 + leaf.raft * 9, 23) + 0.012 * wander(time * 0.3 + leaf.phase, 24);
      leaf.velX += ((goalX - leaf.x) * CFG.pull - leaf.velX * CFG.drag) * dt;
      leaf.velZ += ((goalZ - leaf.z) * CFG.pull - leaf.velZ * CFG.drag) * dt;
      for (const fish of koi) {
        // The nearer to the surface, the more water it pushes up before it.
        const up = THREE.MathUtils.smoothstep(fish.y, CFG.koiDepth[0], CFG.koiDepth[1]);
        if (up === 0) continue;
        const dx = leaf.x - fish.x;
        const dz = leaf.z - fish.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.03 || dist >= CFG.koiReach) continue;
        const push = (1 - dist / CFG.koiReach) * CFG.koiPush * up * (0.3 + fish.speed) * dt;
        leaf.velX += (dx / dist) * push;
        leaf.velZ += (dz / dist) * push;
        leaf.spin += push * 1.4 * Math.sin(leaf.phase * 3);
      }
      const r = leaf.scale * LEAF_PLANE_SIZE * 0.3;
      for (const pad of pads) this.keepOff(leaf, pad.x, pad.z, pad.radius + r, ease);
      for (const stone of this.stones) this.keepOff(leaf, stone.x, stone.z, stone.radius + r * 0.6, ease);
      leaf.x += leaf.velX * dt;
      leaf.z += leaf.velZ * dt;
      leaf.spin += ((leaf.restYaw - leaf.yaw) * CFG.pull * 0.5 - leaf.spin * CFG.drag) * dt;
      leaf.yaw += leaf.spin * dt;

      const rock = 0.03 + 0.04 * windStrength;
      axis.set(
        Math.sin(time * 1.3 + leaf.phase) * rock + THREE.MathUtils.clamp(leaf.velZ * 0.3, -0.12, 0.12),
        0,
        Math.cos(time * 1.1 + leaf.phase * 1.7) * rock - THREE.MathUtils.clamp(leaf.velX * 0.3, -0.12, 0.12),
      );
      const tilt = axis.length();
      q.setFromAxisAngle(UP, leaf.yaw);
      if (tilt > 1e-4) q.premultiply(this.tmpTilt.setFromAxisAngle(axis.divideScalar(tilt), tilt));
      p.set(leaf.x, leaf.lift + Math.sin(time * 1.6 + leaf.phase) * 0.003, leaf.z);
      this.mesh.setMatrixAt(i, this.tmpMatrix.compose(p, q, this.tmpScale.setScalar(leaf.scale * LEAF_PLANE_SIZE)));
      shadows.add(leaf.x + shadowX, shadowY, leaf.z + shadowZ, leaf.yaw, leaf.scale * 1.05, CFG.shadow);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }

  // ---------------------------------------------------------------------------------------------

  /** Slid out of something round, a share of the way each frame: never a jump. */
  private keepOff(leaf: DriftLeaf, x: number, z: number, reach: number, ease: number): void {
    const dx = leaf.x - x;
    const dz = leaf.z - z;
    const dist = Math.hypot(dx, dz);
    if (dist >= reach || dist < 1e-3) return;
    const shift = (reach - dist) * ease;
    leaf.x += (dx / dist) * shift;
    leaf.z += (dz / dist) * shift;
    const inward = (leaf.velX * dx + leaf.velZ * dz) / dist;
    if (inward >= 0) return;
    leaf.velX -= (dx / dist) * inward * ease;
    leaf.velZ -= (dz / dist) * inward * ease;
  }

  /**
   * How sheltered a place on the water is (0 open .. 1 shut in): the share of directions in which a
   * stone or the bank is close. Negative where no leaf can lie.
   */
  private shelterAt(x: number, z: number, fountain: Readonly<FountainDisturbance> | null): number {
    const { bounds, stones } = this;
    if (z < bounds.topZ || z > bounds.bottomZ || Math.abs(x) > pondHalfWidthAtZ(bounds, z)) return -1;
    if (stones.some((stone) => Math.hypot(x - stone.x, z - stone.z) < stone.radius + 0.06)) return -1;
    if (fountain) {
      if (Math.hypot(x - fountain.impactX, z - fountain.impactZ) < fountain.plungeRadius * CFG.fountainRoom) return -1;
      if (Math.hypot(x - fountain.stoneCenterX, z - fountain.stoneCenterZ) < fountain.stoneRadius) return -1;
    }
    let near = 0;
    for (let i = 0; i < RAYS; i++) {
      const dirX = Math.cos((i / RAYS) * Math.PI * 2);
      const dirZ = Math.sin((i / RAYS) * Math.PI * 2);
      for (let step = 1; step <= 4; step++) {
        const px = x + (dirX * CFG.shelterReach * step) / 4;
        const pz = z + (dirZ * CFG.shelterReach * step) / 4;
        // The far and the near edge are open water running on out of view: only half a bank.
        const bank = Math.abs(px) > pondHalfWidthAtZ(bounds, pz) ? 1 : pz < bounds.topZ || pz > bounds.bottomZ ? 0.45 : 0;
        const stone = stones.some((s) => Math.hypot(px - s.x, pz - s.z) < s.radius) ? 1 : 0;
        const wall = Math.max(bank, stone);
        if (wall === 0) continue;
        near += wall * (1.15 - 0.2 * step);
        break;
      }
    }
    return near / RAYS;
  }

  private lay(paintings: LeafPaintings, fountain: Readonly<FountainDisturbance> | null): void {
    const { bounds, leaves } = this;
    const rng = createRng(CFG.seed);
    const place = (): { x: number; z: number } => {
      const z = THREE.MathUtils.lerp(bounds.topZ, bounds.bottomZ, rng());
      return { x: (rng() * 2 - 1) * pondHalfWidthAtZ(bounds, z), z };
    };
    const landscape = bounds.halfWidth > bounds.halfHeight;
    const [rafts, perRaft] = landscape ? CFG.landscape : CFG.portrait;

    // The most sheltered corners, apart from each other.
    const spots = Array.from({ length: CFG.tries }, place)
      .map((spot) => ({ ...spot, shelter: this.shelterAt(spot.x, spot.z, fountain) }))
      .filter(({ shelter }) => shelter > CFG.shelterFrom)
      .sort((a, b) => b.shelter - a.shelter);
    const corners: { x: number; z: number }[] = [];
    for (const spot of spots) {
      if (corners.length >= rafts) break;
      if (corners.every((c) => Math.hypot(c.x - spot.x, c.z - spot.z) > CFG.apart)) corners.push(spot);
    }

    corners.forEach((corner, raft) => {
      const first = leaves.length;
      const count = Math.round(THREE.MathUtils.lerp(...perRaft, rng()));
      for (let n = 0; n < count && leaves.length < CFG.most; n++) {
        let best = -Infinity;
        let x = 0;
        let z = 0;
        const size = THREE.MathUtils.lerp(...CFG.size, rng());
        // A few lie by themselves further out, where the raft frays.
        const stray = rng() < CFG.strays ? 2.1 : 1;
        for (let k = 0; k < 22; k++) {
          const angle = rng() * Math.PI * 2;
          const off = CFG.spread * stray * Math.sqrt(-2 * Math.log(1 - 0.98 * rng())) * 0.7;
          const px = corner.x + Math.cos(angle) * off;
          const pz = corner.z + Math.sin(angle) * off;
          const shelter = this.shelterAt(px, pz, fountain);
          if (shelter < 0.04) continue;
          let score = shelter * 1.5 - (off / CFG.spread) * 0.16 + rng() * 0.2;
          for (let j = first; j < leaves.length; j++) {
            const gap = Math.hypot(leaves[j].x - px, leaves[j].z - pz) / (size * LEAF_PLANE_SIZE);
            // They touch and overlap a little, but do not pile up.
            if (gap < 0.5) score -= (0.5 - gap) * 4;
            else if (gap < 0.78) score += 0.2;
          }
          if (score <= best) continue;
          best = score;
          [x, z] = [px, pz];
        }
        if (best === -Infinity) continue;
        const { u, v } = pondNormFromXZ(bounds, x, z);
        const golden = ginkgoPlaces.some(([pu, pv, reach]) => Math.hypot(u - pu, v - pv) < reach);
        const kind: LeafKind = rng() < (golden ? 0.72 : ginkgoShare) ? 'ginkgo' : 'momiji';
        const [smallest, spread] = LEAF_SCALES[kind];
        const yaw = rng() * Math.PI * 2;
        const i = leaves.length;
        leaves.push({
          layer: paintings.layers[kind] + Math.floor(rng() * paintings.variants[kind]),
          scale: (smallest + rng() * spread) * size,
          homeX: x,
          homeZ: z,
          raft,
          x,
          z,
          velX: 0,
          velZ: 0,
          yaw,
          spin: 0,
          restYaw: yaw,
          phase: rng() * 40,
          lift: 0.013 + 0.007 * rng(),
        });
        const curl = LEAF_CURL * LEAF_PLANE_SIZE;
        this.bend.setXYZW(i, curl * (0.2 + 1.5 * rng() ** 2), curl * (0.2 + 1.5 * rng() ** 2), (rng() - 0.5) * curl, 0);
        // Afloat for days, they have browned more than those on the stones, and lie soaked from below.
        this.look.setXYZW(i, leaves[i].layer, CFG.soaked * (0.5 + 0.5 * rng()), rng() ** 1.4, rng() < CFG.flipped ? -1 : 1);
      }
    });
  }
}
