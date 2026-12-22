import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, FountainDisturbance, MoodPreset, PondBounds } from '../types/pond';
import { BreezeField } from './breezeField';
import {
  FallingLeaves,
  LEAF_CURL,
  LEAF_PLANE_SIZE,
  type FallingLeafHost,
  type LeafKind,
  type LeafLanding,
  type LeafRelease,
} from './FallingLeaves';
import {
  addLeafUnderside,
  createLeafTextureArray,
  createLeafTextureFromCanvas,
} from './leafTexture';
import { OverhangingBranches, type BranchHost } from './OverhangingBranches';
import { SinkingLeaves } from './SinkingLeaves';

interface LocalCircle {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

interface WorldCircle {
  x: number;
  z: number;
  r: number;
}

/**
 * Unscaled local-space sub-circles fitting strictly inside the painted golden ginkgo fan blade
 * on the 0.46×0.46 plane (canvas top -> -z, canvas bottom -> +z). Prevents invisible-gap repulsion.
 */
const GINKGO_SHAPE: readonly LocalCircle[] = [
  { x: 0.0, z: 0.068, r: 0.032 }, // Fan base near petiole
  { x: -0.062, z: -0.024, r: 0.054 }, // Left inner fan lobe
  { x: 0.062, z: -0.024, r: 0.054 }, // Right inner fan lobe
  { x: -0.126, z: -0.028, r: 0.038 }, // Left upper-outer fan lobe
  { x: 0.126, z: -0.028, r: 0.038 }, // Right upper-outer fan lobe
  { x: -0.158, z: -0.004, r: 0.026 }, // Left outer wing corner
  { x: 0.158, z: -0.004, r: 0.026 }, // Right outer wing corner
];

/**
 * Unscaled local-space sub-circles fitting strictly inside the painted 7-lobed Japanese maple (momiji)
 * leaf contour on the 0.46×0.46 plane so leaves only interact when actual lobes make physical contact.
 */
const MOMIJI_SHAPE: readonly LocalCircle[] = [
  { x: 0.0, z: 0.026, r: 0.042 }, // Central palm hub
  { x: 0.0, z: -0.049, r: 0.032 }, // Center lobe belly
  { x: 0.0, z: -0.112, r: 0.022 }, // Center lobe mid
  { x: 0.0, z: -0.155, r: 0.011 }, // Center lobe tip
  { x: -0.047, z: -0.032, r: 0.029 }, // Upper-left lobe belly
  { x: 0.047, z: -0.032, r: 0.029 }, // Upper-right lobe belly
  { x: -0.081, z: -0.089, r: 0.017 }, // Upper-left lobe tip
  { x: 0.081, z: -0.089, r: 0.017 }, // Upper-right lobe tip
  { x: -0.070, z: 0.012, r: 0.024 }, // Mid-left lobe belly
  { x: 0.070, z: 0.012, r: 0.024 }, // Mid-right lobe belly
  { x: -0.116, z: -0.010, r: 0.014 }, // Mid-left lobe tip
  { x: 0.116, z: -0.010, r: 0.014 }, // Mid-right lobe tip
  { x: -0.058, z: 0.057, r: 0.017 }, // Lower-left lobe
  { x: 0.058, z: 0.057, r: 0.017 }, // Lower-right lobe
];

function computeShapeBoundRadius(shape: readonly LocalCircle[]): number {
  let maxR = 0;
  for (let i = 0; i < shape.length; i++) {
    const c = shape[i];
    const d = Math.hypot(c.x, c.z) + c.r;
    if (d > maxR) maxR = d;
  }
  return maxR;
}

const GINKGO_BOUND_RADIUS = computeShapeBoundRadius(GINKGO_SHAPE);
const MOMIJI_BOUND_RADIUS = computeShapeBoundRadius(MOMIJI_SHAPE);

interface LilyPadItem {
  readonly mesh: THREE.Mesh;
  readonly shadowMesh: THREE.Mesh;
  readonly anchorX: number;
  readonly anchorZ: number;
  readonly baseScale: number;
  readonly baseRotation: number;
  readonly phase: number;
  readonly radius: number;
  readonly mass: number;
  offsetX: number;
  offsetZ: number;
  velX: number;
  velZ: number;
  worldX: number;
  worldZ: number;
}

interface DriftingLeafItem {
  readonly mesh: THREE.Mesh;
  readonly shadowMesh: THREE.Mesh;
  readonly kind: LeafKind;
  readonly phase: number;
  readonly spinSpeed: number;
  readonly localCircles: readonly LocalCircle[];
  readonly worldCircles: WorldCircle[];
  readonly boundRadius: number;
  readonly invMass: number;
  readonly invInertia: number;
  readonly courseSpeed: number;
  courseAngle: number;
  angularVelocity: number;
  position: THREE.Vector2;
  velocity: THREE.Vector2;
  rotation: number;
  scale: number;
  /** Lies on its face: it landed underside up. */
  readonly flipped: boolean;
  /** 1 at touchdown -> 0 once the leaf has flopped flat onto the water. */
  landing: number;
  readonly landingQuaternion: THREE.Quaternion;
  readonly landingY: number;
  /** Just landed and possibly lying over a pad or another leaf: it slides off instead of colliding. */
  settling: boolean;
  /** Deepest overlap (world units) found during this frame's contact pass. */
  overlap: number;
  /** Height above its floating position while lying on a pad or another leaf. */
  lift: number;
}

/** Overlap (world units) small enough to hand a settled leaf over to solid contact unseen. */
const SETTLED_OVERLAP = 0.015;
/** Height a leaf rests at on top of a lily pad or another leaf. */
const RESTING_LIFT = 0.07;
const UP = new THREE.Vector3(0, 1, 0);
const STEM_FLIP = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);

/**
 * Creates botanical Japanese garden pond surface foliage:
 * - Floating lily pads (Suiren) clustered gracefully near the pond edges with occasional delicate lotus buds
 * - Drifting autumn ginkgo (Ichō) fan leaves in luminous gold
 * - Drifting autumn Japanese maple (Momiji) 7-lobed leaves in crimson, vermilion, and amber
 *
 * Floating leaves ride a coherent pond surface current and use exact rotated multi-circle silhouettes
 * with water-damped, near-inelastic 2D rigid-body contact so touching lobes/edges gently pivot,
 * nudge, and glide past one another, lily pad rims, and fountain stonework as real floating leaves do.
 *
 * Surface foliage meshes belong to `surfaceGroup` (rendered crisp on top of water at y > 0),
 * while their depth-offset soft shadows belong to `shadowGroup` (rendered on the pond bed underneath
 * so water ripples organically refract the shadows!).
 *
 * `OverhangingBranches` sway above the pond's sides and shed leaves in gusts; `FallingLeaves` flies
 * those, and others from the trees above the viewer, down to the water, where each joins the floating leaves where it
 * lands. When too many float, the longest-floating one gets waterlogged (`SinkingLeaves`).
 */
export class PondFoliage implements FallingLeafHost, BranchHost {
  public readonly surfaceGroup = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  private readonly lilyPads: LilyPadItem[] = [];
  private readonly lilyPadColliders: Array<{ x: number; z: number; radius: number }> = [];
  private readonly leaves: DriftingLeafItem[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];

  public sunOffsetX = -0.35;
  public sunOffsetZ = 0.35;
  public windStrength = 0.16;
  public windDirX = 0.7;
  public windDirZ = 0.7;
  public bounds: PondBounds;
  public fountain: Readonly<FountainDisturbance> | null = null;

  private readonly leafMaterials: Record<LeafKind, THREE.MeshStandardMaterial[]> = {
    ginkgo: [],
    momiji: [],
  };
  private readonly leafGeometry: THREE.PlaneGeometry;
  private readonly leafShadowGeometry: THREE.PlaneGeometry;
  private readonly leafShadowMaterial: THREE.MeshBasicMaterial;
  /** Gusts shared by the branches and every leaf in the air. */
  public readonly breeze = new BreezeField();
  private readonly branches: OverhangingBranches;
  private readonly fallingLeaves: FallingLeaves;
  private readonly sinkingLeaves: SinkingLeaves;
  private readonly tmpVec = new THREE.Vector3();

  /** `onLeafTouchdown` fires when a falling leaf lands on open water (world x, z). */
  constructor(
    bounds: PondBounds,
    mood: AtmosphereState,
    private readonly onLeafTouchdown: (x: number, z: number) => void,
  ) {
    this.bounds = bounds;
    this.updateSunOffset(mood);
    this.buildLilyPads(bounds);

    const leafTextures = this.createLeafTextures();
    this.leafGeometry = this.createLeafGeometry();
    this.leafShadowGeometry = new THREE.PlaneGeometry(0.48, 0.48);
    this.leafShadowGeometry.rotateX(-Math.PI / 2);
    this.disposableGeometries.push(this.leafGeometry, this.leafShadowGeometry);
    const shadowTexture = this.createSoftCircleShadowTexture(0.36);
    this.disposableTextures.push(shadowTexture);
    this.leafShadowMaterial = new THREE.MeshBasicMaterial({
      map: shadowTexture,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });
    this.disposableMaterials.push(this.leafShadowMaterial);
    this.buildAutumnLeaves(bounds);

    this.fallingLeaves = new FallingLeaves(
      this,
      leafTextures,
      this.leafShadowGeometry,
      this.leafShadowMaterial,
    );
    this.sinkingLeaves = new SinkingLeaves(this.leafGeometry, this.leafMaterials.ginkgo[0]);
    const branchTextures = createLeafTextureArray([...leafTextures.ginkgo, ...leafTextures.momiji]);
    this.disposableTextures.push(branchTextures);
    this.branches = new OverhangingBranches(
      this,
      bounds,
      this.leafGeometry,
      branchTextures,
      { ginkgo: leafTextures.ginkgo.length, momiji: leafTextures.momiji.length },
      { ginkgo: 0, momiji: leafTextures.ginkgo.length },
    );
    this.branches.applyMood(mood);
    this.surfaceGroup.add(
      this.branches.surfaceGroup,
      this.fallingLeaves.surfaceGroup,
      this.sinkingLeaves.surfaceGroup,
    );
    this.shadowGroup.add(
      this.branches.shadowGroup,
      this.fallingLeaves.shadowGroup,
      this.sinkingLeaves.deepGroup,
    );
  }

  public get floatingLeafCount(): number {
    return this.leaves.length;
  }

  /** True when a leaf of this radius would lie on open water, clear of pads, leaves & fountain. */
  public isOpenWater(x: number, z: number, radius: number): boolean {
    const f = this.fountain;
    if (f) {
      if (Math.hypot(x - f.stoneCenterX, z - f.stoneCenterZ) < f.stoneRadius + radius + 0.5) {
        return false;
      }
      if (Math.hypot(x - f.impactX, z - f.impactZ) < f.plungeRadius + radius) return false;
    }
    for (const pad of this.lilyPads) {
      if (Math.hypot(x - pad.worldX, z - pad.worldZ) < pad.radius + radius) return false;
    }
    for (const leaf of this.leaves) {
      if (Math.hypot(x - leaf.position.x, z - leaf.position.y) < leaf.boundRadius + radius) {
        return false;
      }
    }
    return true;
  }

  public isUnderBranches(x: number, z: number): boolean {
    return this.branches.covers(x, z);
  }

  /** A leaf comes off an overhanging branch: it flies on from exactly where it hung. */
  public onLeafShed(release: Readonly<LeafRelease>): boolean {
    return this.fallingLeaves.release(release);
  }

  /** Takes over a falling leaf at the moment it touches the water. */
  public onLeafLanded(landing: Readonly<LeafLanding>): void {
    const { position, velocity, quaternion } = landing;
    // Blown past the edge of the pond: nobody sees it land.
    if (
      Math.abs(position.x) > this.bounds.halfWidth + 0.4 ||
      Math.abs(position.z) > this.bounds.halfHeight + 0.4
    ) {
      return;
    }
    const stem = this.tmpVec.set(0, 0, 1).applyQuaternion(quaternion);
    const yaw = Math.atan2(stem.x, stem.z);
    const flipped = this.tmpVec.set(0, 1, 0).applyQuaternion(quaternion).y < 0;
    const leaf = this.createFloatingLeaf(
      landing.kind,
      landing.variant,
      landing.scale,
      position.x,
      position.z,
      yaw,
      landing,
      flipped,
    );
    // The water grips it: only part of its glide and spin carries on.
    leaf.velocity.set(
      THREE.MathUtils.clamp(velocity.x * 0.45, -0.4, 0.4),
      THREE.MathUtils.clamp(velocity.z * 0.45, -0.4, 0.4),
    );
    leaf.angularVelocity = THREE.MathUtils.clamp(landing.spin * 0.5, -0.9, 0.9);
    if (leaf.velocity.lengthSq() > 1e-4) {
      leaf.courseAngle = Math.atan2(leaf.velocity.y, leaf.velocity.x);
    }

    for (const pad of this.lilyPads) {
      if (Math.hypot(position.x - pad.worldX, position.z - pad.worldZ) < pad.radius) return;
    }
    this.onLeafTouchdown(position.x, position.z);
  }

  /** Updates live weather breeze driving autumn leaf surface drift and gentle lily pad sway. */
  public setWind(strength: number, dirX: number, dirZ: number): void {
    this.windStrength = strength;
    this.windDirX = dirX;
    this.windDirZ = dirZ;
    this.breeze.setWind(strength, dirX, dirZ);
  }

  /** Fits the overhanging branches to the new pond bounds. */
  public resize(bounds: PondBounds): void {
    this.bounds = bounds;
    this.branches.resize(bounds);
  }

  /** Zero-allocation read-only positions and radii of floating lily pads for pellet deflection. */
  public getLilyPadColliders(): ReadonlyArray<{ x: number; z: number; radius: number }> {
    return this.lilyPadColliders;
  }

  /** Gently nudges nearby drifting leaves and rocks lily pads when water is disturbed. */
  public applyTapImpulse(worldX: number, worldZ: number, intensity = 1): void {
    const courseBlend = Math.min(0.32, 0.18 * intensity);
    for (const leaf of this.leaves) {
      const dx = leaf.position.x - worldX;
      const dz = leaf.position.y - worldZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.05 && dist < 1.8) {
        const strength = (1 - dist / 1.8) * 0.36 * intensity;
        leaf.velocity.x += (dx / dist) * strength;
        leaf.velocity.y += (dz / dist) * strength;
        leaf.angularVelocity = THREE.MathUtils.clamp(
          leaf.angularVelocity + Math.sin(leaf.phase * 3.1) * strength * 0.65,
          -1.6,
          1.6,
        );
        this.redirectCourse(leaf, courseBlend);
      }
    }

    for (const pad of this.lilyPads) {
      const px = pad.anchorX + pad.offsetX;
      const pz = pad.anchorZ + pad.offsetZ;
      const dx = px - worldX;
      const dz = pz - worldZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.05 && dist < 1.6) {
        const push = (1 - dist / 1.6) * 0.16 * intensity;
        pad.velX += (dx / dist) * push;
        pad.velZ += (dz / dist) * push;
      }
    }
  }

  /**
   * Animates gentle water bobbing, coherent pond current drift, koi wake nudges, fountain outflow,
   * exact-silhouette water-damped leaf & lily-pad contact, and pond-bed shadow projection.
   */
  public update(
    deltaSeconds: number,
    elapsedTime: number,
    bounds: PondBounds,
    koiPositions: ReadonlyArray<{ x: number; y: number; z: number; speed: number }>,
    fountain?: Readonly<FountainDisturbance>,
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    const bedShadowY = -bounds.bedDepth + 0.09;
    const cfg = POND_CONFIG.foliage;
    this.bounds = bounds;
    this.fountain = fountain ?? null;

    // 0. Leaves in the air (touchdowns join `leaves` below in this same frame) and under water.
    this.breeze.update(dt);
    this.branches.update(dt);
    this.fallingLeaves.update(dt, elapsedTime);
    if (this.leaves.length > cfg.falling.maxFloating && this.sinkingLeaves.hasRoom) {
      this.sinkOldestLeaf(bounds);
    }
    this.sinkingLeaves.update(dt);

    // 1. Integrate tethered floating lily pads (spring back gently to their submerged stem anchor).
    for (let idx = 0; idx < this.lilyPads.length; idx++) {
      const pad = this.lilyPads[idx];
      for (const koi of koiPositions) {
        if (koi.y < -0.55) continue;
        const px = pad.anchorX + pad.offsetX;
        const pz = pad.anchorZ + pad.offsetZ;
        const dx = px - koi.x;
        const dz = pz - koi.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.05 && dist < 1.0) {
          const nudge = (1 - dist) * 0.25 * dt;
          pad.velX += (dx / dist) * nudge;
          pad.velZ += (dz / dist) * nudge;
        }
      }

      if (fountain) {
        const px = pad.anchorX + pad.offsetX;
        const pz = pad.anchorZ + pad.offsetZ;
        const dx = px - fountain.impactX;
        const dz = pz - fountain.impactZ;
        const dist = Math.hypot(dx, dz);
        const reach = fountain.disturbanceRadius * 1.15;
        if (dist > 0.05 && dist < reach) {
          const sway =
            (1 - dist / reach) *
            0.14 *
            fountain.flowIntensity *
            (0.65 + 0.35 * Math.sin(elapsedTime * 3.8 + pad.phase)) *
            dt;
          pad.velX += (dx / dist) * sway;
          pad.velZ += (dz / dist) * sway;
        }
      }

      // Soft stem tether spring + gentle weather wind gusts + water drag.
      const padGust =
        Math.max(0, this.windStrength - 0.18) *
        (0.55 + 0.45 * Math.sin(elapsedTime * 1.45 + pad.phase));
      pad.velX += (this.windDirX * padGust * 0.18 - pad.offsetX * 1.4 - pad.velX * 2.4) * dt;
      pad.velZ += (this.windDirZ * padGust * 0.18 - pad.offsetZ * 1.4 - pad.velZ * 2.4) * dt;
      pad.offsetX = THREE.MathUtils.clamp(pad.offsetX + pad.velX * dt, -0.35, 0.35);
      pad.offsetZ = THREE.MathUtils.clamp(pad.offsetZ + pad.velZ * dt, -0.35, 0.35);

      pad.worldX = pad.anchorX + pad.offsetX + Math.sin(elapsedTime * 0.45 + pad.phase) * 0.025;
      pad.worldZ = pad.anchorZ + pad.offsetZ + Math.cos(elapsedTime * 0.38 + pad.phase) * 0.025;
    }

    // 1b. Resolve soft lily-pad-to-lily-pad rim contacts so cluster pads cushion against each other.
    const padCount = this.lilyPads.length;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < padCount; i++) {
        const a = this.lilyPads[i];
        for (let j = i + 1; j < padCount; j++) {
          const b = this.lilyPads[j];
          const dx = b.worldX - a.worldX;
          const dz = b.worldZ - a.worldZ;
          const minDist = a.radius + b.radius;
          const distSq = dx * dx + dz * dz;
          if (distSq >= minDist * minDist) continue;

          const dist = Math.sqrt(distSq);
          let nx: number;
          let nz: number;
          if (dist > 1e-5) {
            nx = dx / dist;
            nz = dz / dist;
          } else {
            nx = Math.cos(a.phase);
            nz = Math.sin(a.phase);
          }

          const overlap = minDist - dist;
          const invA = 1 / a.mass;
          const invB = 1 / b.mass;
          const invSum = invA + invB;
          const shareA = invA / invSum;
          const shareB = invB / invSum;

          const nextOffsetAX = THREE.MathUtils.clamp(a.offsetX - nx * overlap * shareA, -0.35, 0.35);
          const nextOffsetAZ = THREE.MathUtils.clamp(a.offsetZ - nz * overlap * shareA, -0.35, 0.35);
          const nextOffsetBX = THREE.MathUtils.clamp(b.offsetX + nx * overlap * shareB, -0.35, 0.35);
          const nextOffsetBZ = THREE.MathUtils.clamp(b.offsetZ + nz * overlap * shareB, -0.35, 0.35);

          a.worldX += nextOffsetAX - a.offsetX;
          a.worldZ += nextOffsetAZ - a.offsetZ;
          b.worldX += nextOffsetBX - b.offsetX;
          b.worldZ += nextOffsetBZ - b.offsetZ;
          a.offsetX = nextOffsetAX;
          a.offsetZ = nextOffsetAZ;
          b.offsetX = nextOffsetBX;
          b.offsetZ = nextOffsetBZ;

          if (pass === 0) {
            const relVn = (b.velX - a.velX) * nx + (b.velZ - a.velZ) * nz;
            if (relVn < 0) {
              const jn = (-(1 + 0.12) * relVn) / invSum;
              a.velX -= nx * jn * invA;
              a.velZ -= nz * jn * invA;
              b.velX += nx * jn * invB;
              b.velZ += nz * jn * invB;
            }
          }
        }
      }
    }

    // 2. Integrate drifting autumn ginkgo & momiji leaves riding a coherent pond surface current.
    const wrapX = bounds.halfWidth + 0.95;
    const wrapZ = bounds.halfHeight + 0.95;
    const dragAlpha = 1 - Math.exp(-cfg.leafWaterDrag * dt);
    const angularDragAlpha = 1 - Math.exp(-cfg.leafAngularDrag * dt);

    const initialLeafCount = cfg.ginkgoLeafCount + cfg.momijiLeafCount;
    const landingFade = Math.exp((-3 * dt) / cfg.falling.settleTime);

    for (let idx = this.leaves.length - 1; idx >= 0; idx--) {
      const leaf = this.leaves[idx];
      leaf.overlap = 0;
      leaf.landing = leaf.landing > 0.002 ? leaf.landing * landingFade : 0;

      // Very slow natural meander of subtle individual wind-catch / curl drift.
      leaf.courseAngle += Math.sin(elapsedTime * 0.14 + leaf.phase) * 0.08 * dt;

      // Coherent spatially-smooth pond water flow + live weather breeze so nearby leaves share the water skin organically.
      const lx = leaf.position.x;
      const lz = leaf.position.y;
      const leafWindBoost = Math.max(0, this.windStrength - 0.16) * 0.24;
      const gustMod = 0.78 + 0.22 * Math.sin(elapsedTime * 0.9 + leaf.phase);
      const flowX =
        -lz * 0.015 +
        Math.sin(lz * 0.55 + elapsedTime * 0.14) * 0.028 +
        Math.cos(lx * 0.42 - elapsedTime * 0.11) * 0.014 +
        this.windDirX * leafWindBoost * gustMod;
      const flowZ =
        lx * 0.013 +
        Math.cos(lx * 0.52 - elapsedTime * 0.13) * 0.026 +
        Math.sin(lz * 0.46 + elapsedTime * 0.10) * 0.014 +
        this.windDirZ * leafWindBoost * gustMod;

      const targetVx = flowX + Math.cos(leaf.courseAngle) * leaf.courseSpeed;
      const targetVz = flowZ + Math.sin(leaf.courseAngle) * leaf.courseSpeed;

      leaf.velocity.x += (targetVx - leaf.velocity.x) * dragAlpha;
      leaf.velocity.y += (targetVz - leaf.velocity.y) * dragAlpha;

      // Surface koi wakes gently push autumn leaves aside and subtly alter their drift.
      for (const koi of koiPositions) {
        if (koi.y < -0.45) continue;
        const dx = leaf.position.x - koi.x;
        const dz = leaf.position.y - koi.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.04 && dist < 0.95) {
          const push = (1 - dist / 0.95) * 0.65 * koi.speed * dt;
          const nx = dx / dist;
          const nz = dz / dist;
          leaf.velocity.x += (nx * 0.78 - nz * 0.22) * push;
          leaf.velocity.y += (nz * 0.78 + nx * 0.22) * push;
          leaf.angularVelocity = THREE.MathUtils.clamp(
            leaf.angularVelocity + push * 0.9 * (leaf.phase > Math.PI ? 1 : -1),
            -1.6,
            1.6,
          );
          this.redirectCourse(leaf, Math.min(0.25, push * 1.1));
        }
      }

      // Fountain outflow carries drifting leaves gracefully away from the splash zone.
      if (fountain) {
        const fdx = leaf.position.x - fountain.impactX;
        const fdz = leaf.position.y - fountain.impactZ;
        const fDist = Math.hypot(fdx, fdz);
        if (fDist < fountain.disturbanceRadius) {
          const falloff = 1 - fDist / fountain.disturbanceRadius;
          const push = falloff * falloff * 1.05 * fountain.flowIntensity * dt;
          const nx = fDist > 0.04 ? fdx / fDist : fountain.flowDirX;
          const nz = fDist > 0.04 ? fdz / fDist : fountain.flowDirZ;
          leaf.velocity.x += (nx * 0.65 + fountain.flowDirX * 0.35) * push;
          leaf.velocity.y += (nz * 0.65 + fountain.flowDirZ * 0.35) * push;
          this.redirectCourse(leaf, Math.min(0.35, falloff * dt * 1.4));
        }
      }

      leaf.position.x += leaf.velocity.x * dt;
      leaf.position.y += leaf.velocity.y * dt;

      // Damped rotational velocity settles naturally back toward calm ambient rotation.
      leaf.angularVelocity += (leaf.spinSpeed - leaf.angularVelocity) * angularDragAlpha;
      leaf.rotation += leaf.angularVelocity * dt;

      // Soft toroidal wrap off-screen so autumn leaves drift endlessly across the pond.
      let wrapped = false;
      if (leaf.position.x > wrapX) {
        leaf.position.x = -wrapX + 0.1;
        wrapped = true;
      } else if (leaf.position.x < -wrapX) {
        leaf.position.x = wrapX - 0.1;
        wrapped = true;
      }
      if (leaf.position.y > wrapZ) {
        leaf.position.y = -wrapZ + 0.1;
        wrapped = true;
      } else if (leaf.position.y < -wrapZ) {
        leaf.position.y = wrapZ - 0.1;
        wrapped = true;
      }
      if (wrapped && this.leaves.length > initialLeafCount) {
        // Fallen leaves that drift out of view make room for new ones.
        this.removeFloatingLeaf(idx);
        continue;
      }
      if (wrapped) {
        for (let k = 0; k < this.leaves.length; k++) {
          const other = this.leaves[k];
          if (other === leaf) continue;
          const minClear = leaf.boundRadius + other.boundRadius + 0.05;
          if (Math.hypot(leaf.position.x - other.position.x, leaf.position.y - other.position.y) < minClear) {
            if (Math.abs(leaf.position.x) > bounds.halfWidth) {
              leaf.position.y = THREE.MathUtils.clamp(
                leaf.position.y + (leaf.position.y >= 0 ? -minClear : minClear),
                -wrapZ + 0.2,
                wrapZ - 0.2,
              );
            } else {
              leaf.position.x = THREE.MathUtils.clamp(
                leaf.position.x + (leaf.position.x >= 0 ? -minClear : minClear),
                -wrapX + 0.2,
                wrapX - 0.2,
              );
            }
          }
        }
      }

      this.updateLeafWorldCircles(leaf);
    }

    // 3. Exact rotated-silhouette, water-damped rigid-body contact resolution.
    //    Leaves only interact when their actual painted lobes/wings touch; zero artificial repulsion.
    const leafCount = this.leaves.length;
    const iterations = cfg.leafCollisionIterations;
    // A leaf that came down on a pad or another leaf slides off gently instead of being ejected.
    const slideShare = Math.min(1, (cfg.falling.landingSlideRate * dt) / iterations);

    for (let iter = 0; iter < iterations; iter++) {
      // 3a. Pairwise drifting leaf ↔ drifting leaf exact lobe/wing contact.
      for (let i = 0; i < leafCount; i++) {
        const a = this.leaves[i];
        for (let j = i + 1; j < leafCount; j++) {
          const b = this.leaves[j];

          // Fast broadphase reject using tight silhouette bounding radii.
          const bdx = b.position.x - a.position.x;
          const bdz = b.position.y - a.position.y;
          const maxBroad = a.boundRadius + b.boundRadius;
          if (bdx * bdx + bdz * bdz >= maxBroad * maxBroad) continue;

          // Find deepest exact sub-circle contact between rotated leaf silhouettes.
          let bestOverlap = 0;
          let bestNx = 1;
          let bestNz = 0;
          let bestCx = 0;
          let bestCz = 0;

          const circlesA = a.worldCircles;
          const circlesB = b.worldCircles;
          for (let ca = 0; ca < circlesA.length; ca++) {
            const cA = circlesA[ca];
            for (let cb = 0; cb < circlesB.length; cb++) {
              const cB = circlesB[cb];
              const dx = cB.x - cA.x;
              const dz = cB.z - cA.z;
              const sumR = cA.r + cB.r;
              const distSq = dx * dx + dz * dz;
              if (distSq >= sumR * sumR) continue;

              const dist = Math.sqrt(distSq);
              const overlap = sumR - dist;
              if (overlap > bestOverlap) {
                bestOverlap = overlap;
                if (dist > 1e-5) {
                  bestNx = dx / dist;
                  bestNz = dz / dist;
                } else {
                  bestNx = Math.cos(a.phase);
                  bestNz = Math.sin(a.phase);
                }
                const contactOffset = cA.r - overlap * 0.5;
                bestCx = cA.x + bestNx * contactOffset;
                bestCz = cA.z + bestNz * contactOffset;
              }
            }
          }

          if (bestOverlap <= 0) continue;
          a.overlap = Math.max(a.overlap, bestOverlap);
          b.overlap = Math.max(b.overlap, bestOverlap);
          const sliding = a.settling || b.settling;
          if (sliding) bestOverlap *= slideShare;

          const invA = a.invMass;
          const invB = b.invMass;
          const invSum = invA + invB;
          const shiftA = bestOverlap * (invA / invSum);
          const shiftB = bestOverlap * (invB / invSum);

          a.position.x -= bestNx * shiftA;
          a.position.y -= bestNz * shiftA;
          b.position.x += bestNx * shiftB;
          b.position.y += bestNz * shiftB;
          this.shiftLeafWorldCircles(a, -bestNx * shiftA, -bestNz * shiftA);
          this.shiftLeafWorldCircles(b, bestNx * shiftB, bestNz * shiftB);

          if (iter === 0 && !sliding) {
            // True 2D rigid-body contact impulse at the exact touching lobe/wing point.
            const rAx = bestCx - a.position.x;
            const rAz = bestCz - a.position.y;
            const rBx = bestCx - b.position.x;
            const rBz = bestCz - b.position.y;

            // Point velocities in right-handed +Y-up XZ: v_rot = (+ω * rz, -ω * rx).
            const vAx = a.velocity.x + a.angularVelocity * rAz;
            const vAz = a.velocity.y - a.angularVelocity * rAx;
            const vBx = b.velocity.x + b.angularVelocity * rBz;
            const vBz = b.velocity.y - b.angularVelocity * rBx;

            const rvx = vBx - vAx;
            const rvz = vBz - vAz;
            const vn = rvx * bestNx + rvz * bestNz;

            // Only apply impulse when touching edges are actually closing together (never repel!).
            if (vn < 0) {
              const raCrossN = rAz * bestNx - rAx * bestNz;
              const rbCrossN = rBz * bestNx - rBx * bestNz;
              const denomN =
                invSum +
                raCrossN * raCrossN * a.invInertia +
                rbCrossN * rbCrossN * b.invInertia;
              const jn = (-(1 + cfg.leafRestitution) * vn) / denomN;

              const tx = -bestNz;
              const tz = bestNx;
              const vt = rvx * tx + rvz * tz;
              const raCrossT = rAz * tx - rAx * tz;
              const rbCrossT = rBz * tx - rBx * tz;
              const denomT =
                invSum +
                raCrossT * raCrossT * a.invInertia +
                rbCrossT * rbCrossT * b.invInertia;
              const jt = THREE.MathUtils.clamp(
                -vt / denomT,
                -cfg.leafContactFriction * jn,
                cfg.leafContactFriction * jn,
              );

              const jx = jn * bestNx + jt * tx;
              const jz = jn * bestNz + jt * tz;

              a.velocity.x -= jx * invA;
              a.velocity.y -= jz * invA;
              b.velocity.x += jx * invB;
              b.velocity.y += jz * invB;

              // Physical off-center torque τ_y = r_z * J_x - r_x * J_z pivots leaves naturally around contact.
              a.angularVelocity = THREE.MathUtils.clamp(
                a.angularVelocity - (rAz * jx - rAx * jz) * a.invInertia,
                -1.6,
                1.6,
              );
              b.angularVelocity = THREE.MathUtils.clamp(
                b.angularVelocity + (rBz * jx - rBx * jz) * b.invInertia,
                -1.6,
                1.6,
              );

              if (vn < -0.004) {
                this.redirectCourse(a, cfg.leafCourseBlend);
                this.redirectCourse(b, cfg.leafCourseBlend);
              }
            }
          }
        }
      }

      // 3b. Drifting leaf ↔ floating lily pad exact rim contact.
      for (let i = 0; i < leafCount; i++) {
        const leaf = this.leaves[i];
        const circles = leaf.worldCircles;
        for (let pIdx = 0; pIdx < padCount; pIdx++) {
          const pad = this.lilyPads[pIdx];
          const bdx = leaf.position.x - pad.worldX;
          const bdz = leaf.position.y - pad.worldZ;
          const maxBroad = leaf.boundRadius + pad.radius;
          if (bdx * bdx + bdz * bdz >= maxBroad * maxBroad) continue;

          let bestOverlap = 0;
          let bestNx = 1;
          let bestNz = 0;
          let bestCx = 0;
          let bestCz = 0;

          for (let cIdx = 0; cIdx < circles.length; cIdx++) {
            const c = circles[cIdx];
            const dx = c.x - pad.worldX;
            const dz = c.z - pad.worldZ;
            const sumR = c.r + pad.radius;
            const distSq = dx * dx + dz * dz;
            if (distSq >= sumR * sumR) continue;

            const dist = Math.sqrt(distSq);
            const overlap = sumR - dist;
            if (overlap > bestOverlap) {
              bestOverlap = overlap;
              if (dist > 1e-5) {
                bestNx = dx / dist;
                bestNz = dz / dist;
              } else {
                bestNx = Math.cos(leaf.phase);
                bestNz = Math.sin(leaf.phase);
              }
              const contactOffset = pad.radius - overlap * 0.5;
              bestCx = pad.worldX + bestNx * contactOffset;
              bestCz = pad.worldZ + bestNz * contactOffset;
            }
          }

          if (bestOverlap <= 0) continue;
          leaf.overlap = Math.max(leaf.overlap, bestOverlap);
          if (leaf.settling) bestOverlap *= slideShare;

          const nextPadOffsetX = THREE.MathUtils.clamp(
            pad.offsetX - bestNx * bestOverlap * 0.08,
            -0.35,
            0.35,
          );
          const nextPadOffsetZ = THREE.MathUtils.clamp(
            pad.offsetZ - bestNz * bestOverlap * 0.08,
            -0.35,
            0.35,
          );
          const padShiftX = nextPadOffsetX - pad.offsetX;
          const padShiftZ = nextPadOffsetZ - pad.offsetZ;
          pad.worldX += padShiftX;
          pad.worldZ += padShiftZ;
          pad.offsetX = nextPadOffsetX;
          pad.offsetZ = nextPadOffsetZ;

          const leafShiftX = bestNx * bestOverlap + padShiftX;
          const leafShiftZ = bestNz * bestOverlap + padShiftZ;
          leaf.position.x += leafShiftX;
          leaf.position.y += leafShiftZ;
          this.shiftLeafWorldCircles(leaf, leafShiftX, leafShiftZ);

          if (iter === 0 && !leaf.settling) {
            const rx = bestCx - leaf.position.x;
            const rz = bestCz - leaf.position.y;
            const vLeafX = leaf.velocity.x + leaf.angularVelocity * rz;
            const vLeafZ = leaf.velocity.y - leaf.angularVelocity * rx;
            const rvx = vLeafX - pad.velX;
            const rvz = vLeafZ - pad.velZ;
            const vn = rvx * bestNx + rvz * bestNz;

            if (vn < 0) {
              const padInvMass = 0.08 / pad.mass;
              const rCrossN = rz * bestNx - rx * bestNz;
              const denomN = leaf.invMass + padInvMass + rCrossN * rCrossN * leaf.invInertia;
              const jn = (-(1 + cfg.leafRestitution) * vn) / denomN;

              const tx = -bestNz;
              const tz = bestNx;
              const vt = rvx * tx + rvz * tz;
              const rCrossT = rz * tx - rx * tz;
              const denomT = leaf.invMass + padInvMass + rCrossT * rCrossT * leaf.invInertia;
              const jt = THREE.MathUtils.clamp(
                -vt / denomT,
                -cfg.leafContactFriction * jn,
                cfg.leafContactFriction * jn,
              );

              const jx = jn * bestNx + jt * tx;
              const jz = jn * bestNz + jt * tz;

              leaf.velocity.x += jx * leaf.invMass;
              leaf.velocity.y += jz * leaf.invMass;
              leaf.angularVelocity = THREE.MathUtils.clamp(
                leaf.angularVelocity + (rz * jx - rx * jz) * leaf.invInertia,
                -1.6,
                1.6,
              );

              // Subtle reciprocal sway on the tethered lily pad.
              pad.velX -= jx * padInvMass;
              pad.velZ -= jz * padInvMass;

              if (vn < -0.004) {
                this.redirectCourse(leaf, cfg.leafCourseBlend);
              }
            }
          }
        }
      }

      // 3c. Drifting leaf ↔ corner fountain stone exact rim contact.
      if (fountain) {
        const stoneR = fountain.stoneRadius + 0.02;
        for (let i = 0; i < leafCount; i++) {
          const leaf = this.leaves[i];
          const bdx = leaf.position.x - fountain.stoneCenterX;
          const bdz = leaf.position.y - fountain.stoneCenterZ;
          const maxBroad = leaf.boundRadius + stoneR;
          if (bdx * bdx + bdz * bdz >= maxBroad * maxBroad) continue;

          let bestOverlap = 0;
          let bestNx = fountain.flowDirX;
          let bestNz = fountain.flowDirZ;
          let bestCx = 0;
          let bestCz = 0;

          const circles = leaf.worldCircles;
          for (let cIdx = 0; cIdx < circles.length; cIdx++) {
            const c = circles[cIdx];
            const dx = c.x - fountain.stoneCenterX;
            const dz = c.z - fountain.stoneCenterZ;
            const sumR = c.r + stoneR;
            const distSq = dx * dx + dz * dz;
            if (distSq >= sumR * sumR) continue;

            const dist = Math.sqrt(distSq);
            const overlap = sumR - dist;
            if (overlap > bestOverlap) {
              bestOverlap = overlap;
              if (dist > 1e-5) {
                bestNx = dx / dist;
                bestNz = dz / dist;
              } else {
                bestNx = fountain.flowDirX;
                bestNz = fountain.flowDirZ;
              }
              const contactOffset = stoneR - overlap * 0.5;
              bestCx = fountain.stoneCenterX + bestNx * contactOffset;
              bestCz = fountain.stoneCenterZ + bestNz * contactOffset;
            }
          }

          if (bestOverlap <= 0) continue;
          leaf.overlap = Math.max(leaf.overlap, bestOverlap);
          if (leaf.settling) bestOverlap *= slideShare * 2;

          const shiftX = bestNx * bestOverlap;
          const shiftZ = bestNz * bestOverlap;
          leaf.position.x += shiftX;
          leaf.position.y += shiftZ;
          this.shiftLeafWorldCircles(leaf, shiftX, shiftZ);

          if (iter === 0 && !leaf.settling) {
            const rx = bestCx - leaf.position.x;
            const rz = bestCz - leaf.position.y;
            const vLeafX = leaf.velocity.x + leaf.angularVelocity * rz;
            const vLeafZ = leaf.velocity.y - leaf.angularVelocity * rx;
            const vn = vLeafX * bestNx + vLeafZ * bestNz;

            if (vn < 0) {
              const rCrossN = rz * bestNx - rx * bestNz;
              const denomN = leaf.invMass + rCrossN * rCrossN * leaf.invInertia;
              const jn = (-(1 + cfg.leafRestitution) * vn) / denomN;

              const tx = -bestNz;
              const tz = bestNx;
              const vt = vLeafX * tx + vLeafZ * tz;
              const rCrossT = rz * tx - rx * tz;
              const denomT = leaf.invMass + rCrossT * rCrossT * leaf.invInertia;
              const jt = THREE.MathUtils.clamp(
                -vt / denomT,
                -cfg.leafContactFriction * jn,
                cfg.leafContactFriction * jn,
              );

              const jx = jn * bestNx + jt * tx;
              const jz = jn * bestNz + jt * tz;

              leaf.velocity.x += jx * leaf.invMass;
              leaf.velocity.y += jz * leaf.invMass;
              leaf.angularVelocity = THREE.MathUtils.clamp(
                leaf.angularVelocity + (rz * jx - rx * jz) * leaf.invInertia,
                -1.6,
                1.6,
              );

              if (vn < -0.004) {
                this.redirectCourse(leaf, cfg.leafCourseBlend);
              }
            }
          }
        }
      }
    }

    // 4. Sync post-collision lily pad meshes, colliders, and pond-bed shadows.
    for (let idx = 0; idx < padCount; idx++) {
      const pad = this.lilyPads[idx];
      const bob = Math.sin(elapsedTime * 1.3 + pad.phase) * 0.006;

      pad.mesh.position.set(pad.worldX, 0.026 + bob, pad.worldZ);
      pad.mesh.rotation.y = pad.baseRotation + Math.sin(elapsedTime * 0.32 + pad.phase) * 0.05;
      pad.mesh.rotation.x = Math.sin(elapsedTime * 1.1 + pad.phase) * 0.025 + pad.velZ * 0.14;
      pad.mesh.rotation.z = Math.cos(elapsedTime * 0.95 + pad.phase) * 0.025 - pad.velX * 0.14;

      if (this.lilyPadColliders[idx]) {
        this.lilyPadColliders[idx].x = pad.worldX;
        this.lilyPadColliders[idx].z = pad.worldZ;
      }

      pad.shadowMesh.position.set(
        pad.worldX + this.sunOffsetX * bounds.bedDepth * 0.36,
        bedShadowY,
        pad.worldZ + this.sunOffsetZ * bounds.bedDepth * 0.36,
      );
      pad.shadowMesh.rotation.y = pad.mesh.rotation.y;
    }

    // 5. Sync post-collision drifting autumn leaf meshes and pond-bed shadows.
    const liftEase = 1 - Math.exp(-5 * dt);
    for (const leaf of this.leaves) {
      if (leaf.settling && leaf.overlap < SETTLED_OVERLAP && leaf.landing < 0.1) leaf.settling = false;
      const restingLift = leaf.settling && leaf.overlap > 0 ? RESTING_LIFT : 0;
      // At touchdown it is still held up by its lean, so it may rise onto a pad at once.
      leaf.lift += (restingLift - leaf.lift) * (leaf.landing > 0.9 ? 1 : liftEase);
      const bobY = 0.02 + leaf.lift + Math.sin(elapsedTime * 1.8 + leaf.phase) * 0.005;
      leaf.mesh.position.set(
        leaf.position.x,
        THREE.MathUtils.lerp(bobY, Math.max(bobY, leaf.landingY), leaf.landing),
        leaf.position.y,
      );
      leaf.mesh.rotation.y = leaf.rotation;
      leaf.mesh.rotation.x =
        Math.sin(elapsedTime * 1.4 + leaf.phase) * 0.04 +
        THREE.MathUtils.clamp(leaf.velocity.y * 0.16, -0.08, 0.08);
      leaf.mesh.rotation.z =
        Math.cos(elapsedTime * 1.2 + leaf.phase) * 0.04 -
        THREE.MathUtils.clamp(leaf.velocity.x * 0.16, -0.08, 0.08);
      if (leaf.flipped) leaf.mesh.quaternion.multiply(STEM_FLIP);
      if (leaf.landing > 0) {
        // Flop from the touchdown pose down onto the water.
        leaf.mesh.quaternion.slerp(leaf.landingQuaternion, leaf.landing);
      }

      leaf.shadowMesh.position.set(
        leaf.position.x + this.sunOffsetX * bounds.bedDepth * 0.36,
        bedShadowY + 0.01,
        leaf.position.y + this.sunOffsetZ * bounds.bedDepth * 0.36,
      );
      leaf.shadowMesh.rotation.y = leaf.rotation;
    }
  }

  public applyMood(mood: AtmosphereState, lerpFactor = 1): void {
    this.updateSunOffset(mood, lerpFactor);
    this.branches.applyMood(mood);
  }

  public dispose(): void {
    this.branches.dispose();
    this.fallingLeaves.dispose();
    this.sinkingLeaves.dispose();
    for (const t of this.disposableTextures) t.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const g of this.disposableGeometries) g.dispose();
  }

  /** The longest-floating leaf gets waterlogged and sinks (or just goes, if it is out of view). */
  private sinkOldestLeaf(bounds: PondBounds): void {
    const index = this.leaves.findIndex((leaf) => !leaf.settling);
    if (index < 0) return;
    const leaf = this.leaves[index];
    const inView =
      Math.abs(leaf.position.x) < bounds.halfWidth + leaf.boundRadius &&
      Math.abs(leaf.position.y) < bounds.halfHeight + leaf.boundRadius;
    if (inView) this.sinkingLeaves.sink(leaf.mesh, leaf.rotation, leaf.phase);
    this.removeFloatingLeaf(index);
  }

  private removeFloatingLeaf(index: number): void {
    const [leaf] = this.leaves.splice(index, 1);
    // Geometry and materials are shared: nothing to dispose per leaf.
    this.surfaceGroup.remove(leaf.mesh);
    this.shadowGroup.remove(leaf.shadowMesh);
  }

  /** Transforms a leaf's local silhouette sub-circles into world XZ coordinates without allocations. */
  private updateLeafWorldCircles(leaf: DriftingLeafItem): void {
    const cosR = Math.cos(leaf.rotation);
    const sinR = Math.sin(leaf.rotation);
    const px = leaf.position.x;
    const pz = leaf.position.y;
    const s = leaf.scale;
    const locals = leaf.localCircles;
    const worlds = leaf.worldCircles;
    for (let k = 0; k < locals.length; k++) {
      const lc = locals[k];
      const wc = worlds[k];
      const lx = lc.x * s;
      const lz = lc.z * s;
      wc.x = px + lx * cosR + lz * sinR;
      wc.z = pz - lx * sinR + lz * cosR;
      wc.r = lc.r * s;
    }
  }

  /** Translates a leaf's cached world-space sub-circles in place after positional separation. */
  private shiftLeafWorldCircles(leaf: DriftingLeafItem, dx: number, dz: number): void {
    const worlds = leaf.worldCircles;
    for (let k = 0; k < worlds.length; k++) {
      worlds[k].x += dx;
      worlds[k].z += dz;
    }
  }

  /** Gently adapts a leaf's subtle drift heading toward its post-contact or wake-deflected motion. */
  private redirectCourse(leaf: DriftingLeafItem, blend: number): void {
    const speed = Math.hypot(leaf.velocity.x, leaf.velocity.y);
    if (speed < 0.015) return;
    const targetAngle = Math.atan2(leaf.velocity.y, leaf.velocity.x);
    const diff = Math.atan2(
      Math.sin(targetAngle - leaf.courseAngle),
      Math.cos(targetAngle - leaf.courseAngle),
    );
    leaf.courseAngle += diff * blend;
  }

  // =========================================================================
  // Lily Pads (Suiren) Construction
  // =========================================================================
  private buildLilyPads(bounds: PondBounds): void {
    const padTexA = this.createLilyPadTexture(false);
    const padTexB = this.createLilyPadTexture(true);
    const padShadowTex = this.createSoftCircleShadowTexture(0.55);
    this.disposableTextures.push(padTexA, padTexB, padShadowTex);

    const padGeo = new THREE.PlaneGeometry(1.15, 1.15, 6, 6);
    padGeo.rotateX(-Math.PI / 2);
    // Subtle botanical cupped rim lift.
    const pos = padGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const r = Math.hypot(pos.getX(i), pos.getZ(i));
      pos.setY(i, Math.pow(r, 2.2) * 0.065);
    }
    padGeo.computeVertexNormals();

    const shadowGeo = new THREE.PlaneGeometry(1.22, 1.22);
    shadowGeo.rotateX(-Math.PI / 2);
    this.disposableGeometries.push(padGeo, shadowGeo);

    const matA = new THREE.MeshStandardMaterial({
      map: padTexA,
      transparent: true,
      alphaTest: 0.15,
      roughness: 0.56,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const matB = new THREE.MeshStandardMaterial({
      map: padTexB,
      transparent: true,
      alphaTest: 0.15,
      roughness: 0.62,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const shadowMat = new THREE.MeshBasicMaterial({
      map: padShadowTex,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
    });
    this.disposableMaterials.push(matA, matB, shadowMat);

    // Artfully frame the pond corners/edges so the center stays serene & open for koi feeding.
    const hw = Math.max(bounds.halfWidth, 2.4);
    const hh = Math.max(bounds.halfHeight, 3.6);
    const clusters: Array<{ nx: number; nz: number; scale: number; rot: number; bud?: boolean }> = [
      { nx: -0.78, nz: -0.78, scale: 1.05, rot: 0.6, bud: true },
      { nx: -0.56, nz: -0.88, scale: 0.72, rot: 2.1 },
      { nx: -0.88, nz: -0.54, scale: 0.64, rot: -1.1 },
      { nx: 0.76, nz: 0.76, scale: 1.12, rot: 3.4, bud: true },
      { nx: 0.52, nz: 0.87, scale: 0.76, rot: 1.4 },
      { nx: 0.88, nz: 0.50, scale: 0.68, rot: -2.4 },
      { nx: 0.86, nz: -0.18, scale: 0.80, rot: 2.6 },
      { nx: -0.82, nz: 0.78, scale: 0.82, rot: 0.2 },
    ];

    const count = Math.min(POND_CONFIG.foliage.lilyPadCount, clusters.length);
    const padRadiusBase = POND_CONFIG.foliage.lilyPadCollisionRadius;
    const anchors = clusters.slice(0, count).map((c) => ({
      x: c.nx * hw,
      z: c.nz * hh,
      radius: padRadiusBase * c.scale,
      weight: c.bud ? 0.25 : 1.0,
    }));

    // Gently relax cluster anchors so adjacent pads nestle edge-to-edge without overlapping on narrow screens.
    for (let pass = 0; pass < 14; pass++) {
      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
          const a = anchors[i];
          const b = anchors[j];
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const minDist = (a.radius + b.radius) * 1.04;
          const distSq = dx * dx + dz * dz;
          if (distSq >= minDist * minDist) continue;

          const dist = Math.sqrt(distSq);
          const nx = dist > 1e-5 ? dx / dist : 1;
          const nz = dist > 1e-5 ? dz / dist : 0;
          const overlap = minDist - dist;
          const wSum = a.weight + b.weight;
          a.x -= nx * overlap * (a.weight / wSum);
          a.z -= nz * overlap * (a.weight / wSum);
          b.x += nx * overlap * (b.weight / wSum);
          b.z += nz * overlap * (b.weight / wSum);
        }
      }
    }

    for (let i = 0; i < count; i++) {
      const c = clusters[i];
      const anchorX = anchors[i].x;
      const anchorZ = anchors[i].z;
      const radius = anchors[i].radius;

      const mesh = new THREE.Mesh(padGeo, i % 2 === 0 ? matA : matB);
      mesh.scale.setScalar(c.scale);
      mesh.renderOrder = 12;

      // Add a delicate pale-cream / blush water-lily blossom to two anchor pads.
      if (c.bud) {
        const flower = this.createWaterLilyFlower();
        flower.position.set(0.06, 0.035, -0.04);
        mesh.add(flower);
      }

      const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
      shadowMesh.scale.setScalar(c.scale * 1.08);
      shadowMesh.renderOrder = 1;

      this.surfaceGroup.add(mesh);
      this.shadowGroup.add(shadowMesh);

      this.lilyPads.push({
        mesh,
        shadowMesh,
        anchorX,
        anchorZ,
        baseScale: c.scale,
        baseRotation: c.rot,
        phase: i * 1.43,
        radius,
        mass: c.scale * c.scale,
        offsetX: 0,
        offsetZ: 0,
        velX: 0,
        velZ: 0,
        worldX: anchorX,
        worldZ: anchorZ,
      });
      this.lilyPadColliders.push({
        x: anchorX,
        z: anchorZ,
        radius: 0.54 * c.scale,
      });
    }
  }

  /** Creates a delicate multi-petal ivory/blush water lily flower. */
  private createWaterLilyFlower(): THREE.Group {
    const flower = new THREE.Group();
    const petalGeo = new THREE.ConeGeometry(0.058, 0.19, 5);
    petalGeo.scale(1.0, 1.0, 0.38);
    petalGeo.translate(0, 0.085, 0);
    const centerGeo = new THREE.SphereGeometry(0.048, 8, 6);
    this.disposableGeometries.push(petalGeo, centerGeo);

    const outerMat = new THREE.MeshStandardMaterial({
      color: 0xf7e7e4,
      roughness: 0.55,
      emissive: 0x261717,
      emissiveIntensity: 0.2,
    });
    const innerMat = new THREE.MeshStandardMaterial({
      color: 0xfff8f2,
      roughness: 0.5,
      emissive: 0x2b241d,
      emissiveIntensity: 0.25,
    });
    const stamenMat = new THREE.MeshStandardMaterial({
      color: 0xe8b948,
      roughness: 0.65,
    });
    this.disposableMaterials.push(outerMat, innerMat, stamenMat);

    // Outer ring (8 open petals)
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Mesh(petalGeo, outerMat);
      const a = (i / 8) * Math.PI * 2;
      p.rotation.order = 'YXZ';
      p.rotation.y = a;
      p.rotation.x = 1.08;
      flower.add(p);
    }
    // Inner ring (6 cupped petals)
    for (let i = 0; i < 6; i++) {
      const p = new THREE.Mesh(petalGeo, innerMat);
      const a = (i / 6) * Math.PI * 2 + 0.3;
      p.scale.setScalar(0.76);
      p.rotation.order = 'YXZ';
      p.rotation.y = a;
      p.rotation.x = 0.68;
      flower.add(p);
    }
    const core = new THREE.Mesh(centerGeo, stamenMat);
    core.position.y = 0.035;
    flower.add(core);

    return flower;
  }

  // =========================================================================
  // Drifting Autumn Ginkgo (Ichō) & Japanese Maple (Momiji) Leaves
  // =========================================================================
  private createLeafTextures(): Record<LeafKind, THREE.DataTexture[]> {
    const textures: Record<LeafKind, THREE.DataTexture[]> = {
      ginkgo: [
        this.createGinkgoLeafTexture('#e8bc38', '#c88c1e'),
        this.createGinkgoLeafTexture('#f3cf52', '#d49d27'),
      ],
      momiji: [
        this.createMomijiLeafTexture('#c8281c', '#7f1210'),
        this.createMomijiLeafTexture('#df4b1f', '#a62214'),
        this.createMomijiLeafTexture('#d97822', '#9e2e16'),
      ],
    };
    for (const kind of ['ginkgo', 'momiji'] as const) {
      for (const map of textures[kind]) {
        const material = new THREE.MeshStandardMaterial({
          map,
          transparent: true,
          alphaTest: 0.14,
          roughness: 0.62,
          metalness: 0.02,
          side: THREE.DoubleSide,
        });
        addLeafUnderside(material);
        this.leafMaterials[kind].push(material);
        this.disposableMaterials.push(material);
        this.disposableTextures.push(map);
      }
    }
    return textures;
  }

  private createLeafGeometry(): THREE.PlaneGeometry {
    const leafGeo = new THREE.PlaneGeometry(LEAF_PLANE_SIZE, LEAF_PLANE_SIZE, 3, 3);
    leafGeo.rotateX(-Math.PI / 2);
    // Gentle organic curl along leaf edges so leaves look lightweight and dry on the water.
    const pos = leafGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, (x * x + z * z) * LEAF_CURL);
    }
    leafGeo.computeVertexNormals();
    return leafGeo;
  }

  /** Adds a floating leaf; with `landing` it starts in its touchdown pose and settles flat. */
  private createFloatingLeaf(
    kind: LeafKind,
    variant: number,
    scale: number,
    x: number,
    z: number,
    rotation: number,
    landing: Readonly<LeafLanding> | null = null,
    flipped = false,
    rand: () => number = Math.random,
  ): DriftingLeafItem {
    const materials = this.leafMaterials[kind];
    const localCircles = kind === 'ginkgo' ? GINKGO_SHAPE : MOMIJI_SHAPE;
    const boundRadius = (kind === 'ginkgo' ? GINKGO_BOUND_RADIUS : MOMIJI_BOUND_RADIUS) * scale;

    const mesh = new THREE.Mesh(this.leafGeometry, materials[variant % materials.length]);
    mesh.scale.setScalar(scale);
    mesh.renderOrder = 13;

    const shadowMesh = new THREE.Mesh(this.leafShadowGeometry, this.leafShadowMaterial);
    shadowMesh.scale.setScalar(scale * 1.05);
    shadowMesh.renderOrder = 2;

    this.surfaceGroup.add(mesh);
    this.shadowGroup.add(shadowMesh);

    const spinSpeed = (rand() - 0.5) * 0.08;
    const courseAngle = rand() * Math.PI * 2;
    const courseSpeed = 0.02 + rand() * 0.016;
    const mass = scale * scale;
    // Flat floating leaf rotational inertia (gyration radius 0.105*scale incl. added water inertia).
    const gyration = 0.105 * scale;
    const inertia = mass * gyration * gyration;
    const landingQuaternion = new THREE.Quaternion();
    if (landing) {
      landingQuaternion.copy(landing.quaternion);
    } else {
      landingQuaternion.setFromAxisAngle(UP, rotation);
    }

    const leaf: DriftingLeafItem = {
      mesh,
      shadowMesh,
      kind,
      phase: rand() * Math.PI * 2,
      spinSpeed,
      localCircles,
      worldCircles: localCircles.map((c) => ({ x: 0, z: 0, r: c.r * scale })),
      boundRadius,
      invMass: 1 / mass,
      invInertia: 1 / inertia,
      courseSpeed,
      courseAngle,
      angularVelocity: spinSpeed,
      position: new THREE.Vector2(x, z),
      velocity: new THREE.Vector2(
        Math.cos(courseAngle) * courseSpeed,
        Math.sin(courseAngle) * courseSpeed,
      ),
      rotation,
      scale,
      flipped,
      landing: landing ? 1 : 0,
      landingQuaternion,
      landingY: landing ? landing.position.y : 0,
      settling: landing !== null,
      overlap: 0,
      lift: 0,
    };
    this.updateLeafWorldCircles(leaf);
    this.leaves.push(leaf);
    return leaf;
  }

  private buildAutumnLeaves(bounds: PondBounds): void {
    let seed = 8821;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const cfg = POND_CONFIG.foliage;
    const approxFountainX = bounds.halfWidth - 0.55;
    const approxFountainZ = -bounds.halfHeight + 0.55;
    const approxFountainR = POND_CONFIG.fountain.stoneObstacleRadius + 0.35;

    const isClearSpawn = (cx: number, cz: number, boundRadius: number, margin: number): boolean => {
      if (Math.hypot(cx - approxFountainX, cz - approxFountainZ) < approxFountainR + boundRadius + margin) {
        return false;
      }
      for (const pad of this.lilyPads) {
        if (Math.hypot(cx - pad.anchorX, cz - pad.anchorZ) < pad.radius + boundRadius + margin) {
          return false;
        }
      }
      for (const other of this.leaves) {
        if (
          Math.hypot(cx - other.position.x, cz - other.position.y) <
          other.boundRadius + boundRadius + margin
        ) {
          return false;
        }
      }
      return true;
    };

    const spawnLeaf = (kind: LeafKind, index: number) => {
      const scale = kind === 'ginkgo' ? 0.78 + rand() * 0.34 : 0.85 + rand() * 0.38;
      const boundRadius = (kind === 'ginkgo' ? GINKGO_BOUND_RADIUS : MOMIJI_BOUND_RADIUS) * scale;

      let x = (rand() * 2 - 1) * bounds.halfWidth * 0.92;
      let z = (rand() * 2 - 1) * bounds.halfHeight * 0.92;
      for (let attempt = 0; attempt < 48; attempt++) {
        const candX = (rand() * 2 - 1) * bounds.halfWidth * 0.92;
        const candZ = (rand() * 2 - 1) * bounds.halfHeight * 0.92;
        if (isClearSpawn(candX, candZ, boundRadius, attempt < 28 ? 0.14 : 0.03)) {
          x = candX;
          z = candZ;
          break;
        }
      }

      const rotation = rand() * Math.PI * 2;
      this.createFloatingLeaf(kind, index, scale, x, z, rotation, null, false, rand);
    };

    for (let i = 0; i < cfg.ginkgoLeafCount; i++) {
      spawnLeaf('ginkgo', i);
    }
    for (let i = 0; i < cfg.momijiLeafCount; i++) {
      spawnLeaf('momiji', i);
    }
  }

  // =========================================================================
  // Procedural Naturalistic Botanical Canvas Textures
  // =========================================================================
  private createLilyPadTexture(autumnBronzeHint: boolean): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    const cx = size * 0.5;
    const cy = size * 0.5;
    const baseR = size * 0.44;
    const notchHalf = 0.21;

    ctx.clearRect(0, 0, size, size);

    // Organic, gently wavy circular lily pad perimeter with natural V-cleft.
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    const steps = 64;
    const startA = notchHalf;
    const endA = Math.PI * 2 - notchHalf;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const a = startA + t * (endA - startA);
      // Slight organic botanical edge waviness + softened cleft shoulders.
      const shoulderSoft = Math.sin(Math.min(t * 10, (1 - t) * 10, 1) * Math.PI * 0.5);
      const wave = 1.0 + Math.sin(a * 5 + 0.7) * 0.024 + Math.cos(a * 9 - 0.4) * 0.014;
      const r = baseR * wave * (0.92 + 0.08 * shoulderSoft);
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    ctx.closePath();

    const grad = ctx.createRadialGradient(cx, cy, baseR * 0.06, cx, cy, baseR);
    grad.addColorStop(0.0, '#3e5e2e');
    grad.addColorStop(0.45, '#2b4924');
    grad.addColorStop(0.82, autumnBronzeHint ? '#434522' : '#213a1c');
    grad.addColorStop(1.0, autumnBronzeHint ? '#56391f' : '#2a3b20');
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.clip();

    // Natural organic chlorophyll mottling & subtle aged bronze blotches.
    let s = autumnBronzeHint ? 771 : 313;
    const rnd = () => {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
    for (let m = 0; m < 26; m++) {
      const a = rnd() * Math.PI * 2;
      const d = rnd() * baseR * 0.92;
      const mx = cx + Math.cos(a) * d;
      const my = cy + Math.sin(a) * d;
      const mr = 14 + rnd() * 28;
      const mg = ctx.createRadialGradient(mx, my, 2, mx, my, mr);
      const isBronze = autumnBronzeHint && d > baseR * 0.55 && rnd() > 0.45;
      mg.addColorStop(0, isBronze ? 'rgba(105, 58, 28, 0.36)' : 'rgba(84, 122, 56, 0.16)');
      mg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = mg;
      ctx.fillRect(0, 0, size, size);
    }

    // Organic curved & bifurcating botanical leaf veins (never rigid straight spokes).
    const veins = 15;
    for (let i = 0; i < veins; i++) {
      const a = startA + 0.15 + (i / (veins - 1)) * (endA - startA - 0.3);
      const bend = (rnd() - 0.5) * 0.14;
      const midR = baseR * 0.56;
      const mx = cx + Math.cos(a + bend) * midR;
      const my = cy + Math.sin(a + bend) * midR;
      const ex = cx + Math.cos(a + bend * 0.5) * baseR * 0.96;
      const ey = cy + Math.sin(a + bend * 0.5) * baseR * 0.96;

      ctx.strokeStyle = 'rgba(138, 176, 98, 0.22)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(mx, my, ex, ey);
      ctx.stroke();

      // Forked secondary venation near outer margin.
      ctx.strokeStyle = 'rgba(128, 165, 92, 0.14)';
      ctx.lineWidth = 1.0;
      for (const side of [-1, 1]) {
        const fa = a + bend * 0.6 + side * 0.14;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(cx + Math.cos(fa) * baseR * 0.93, cy + Math.sin(fa) * baseR * 0.93);
        ctx.stroke();
      }
    }

    // Subtle waxy beaded water droplets glistening on the leaf surface.
    for (let d = 0; d < 4; d++) {
      const a = startA + 0.4 + rnd() * (endA - startA - 0.8);
      const dist = baseR * (0.25 + rnd() * 0.52);
      const dx = cx + Math.cos(a) * dist;
      const dy = cy + Math.sin(a) * dist;
      const dr = 2.2 + rnd() * 2.4;
      ctx.fillStyle = 'rgba(20, 32, 18, 0.35)';
      ctx.beginPath();
      ctx.arc(dx + 1, dy + 1, dr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(220, 238, 224, 0.52)';
      ctx.beginPath();
      ctx.arc(dx, dy, dr * 0.85, 0, Math.PI * 2);
      ctx.fill();
    }

    // Center petiole dimple shadow.
    const dimple = ctx.createRadialGradient(cx, cy, 1, cx, cy, 10);
    dimple.addColorStop(0, 'rgba(14, 24, 12, 0.6)');
    dimple.addColorStop(1, 'rgba(14, 24, 12, 0)');
    ctx.fillStyle = dimple;
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  /** Paints an authentic wide pleated fan-shaped golden Japanese ginkgo (Ichō) leaf. */
  private createGinkgoLeafTexture(lightGold: string, deepGold: string): THREE.DataTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size, size);

    const cx = size * 0.5;
    const baseY = size * 0.74;

    // Slender golden-brown stem (petiole)
    ctx.strokeStyle = '#9c6e1b';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - 2, size * 0.94);
    ctx.quadraticCurveTo(cx - 5, size * 0.83, cx, baseY);
    ctx.stroke();

    // True broad wedge-fan ginkgo blade (~135° fan arc with gentle wavy scalloped edge & subtle cleft).
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx, baseY);

    const fanRadius = size * 0.49;
    const leftAngle = -Math.PI * 0.5 - 1.08;
    const rightAngle = -Math.PI * 0.5 + 1.08;
    const arcSteps = 44;

    for (let i = 0; i <= arcSteps; i++) {
      const t = i / arcSteps;
      const a = leftAngle + t * (rightAngle - leftAngle);
      // Natural scalloped margin + shallow authentic central cleft around t = 0.5.
      const cleft = Math.exp(-Math.pow((t - 0.5) / 0.055, 2)) * 0.24;
      const scallop = Math.sin(t * Math.PI * 11) * 0.018 + Math.sin(t * Math.PI * 5) * 0.016;
      const r = fanRadius * (1.0 - cleft + scallop);
      const px = cx + Math.cos(a) * r;
      const py = baseY + Math.sin(a) * r;
      ctx.lineTo(px, py);
    }
    ctx.closePath();

    const grad = ctx.createRadialGradient(cx, baseY, 10, cx, baseY - fanRadius * 0.55, fanRadius);
    grad.addColorStop(0.0, '#9e7d22'); // Hints of olive-amber near stem base
    grad.addColorStop(0.28, deepGold);
    grad.addColorStop(0.75, lightGold);
    grad.addColorStop(1.0, '#d89b24'); // Slightly browned crispy autumn outer rim
    ctx.fillStyle = grad;
    ctx.fill();

    // Fine parallel dichotomous veins radiating across the pleated fan.
    ctx.clip();
    ctx.strokeStyle = 'rgba(130, 82, 14, 0.28)';
    ctx.lineWidth = 1.1;
    for (let i = -14; i <= 14; i++) {
      const a = -Math.PI * 0.5 + i * 0.078;
      ctx.beginPath();
      ctx.moveTo(cx, baseY);
      ctx.lineTo(cx + Math.cos(a) * fanRadius * 1.1, baseY + Math.sin(a) * fanRadius * 1.1);
      ctx.stroke();
    }

    // Subtle organic amber-brown autumn spots near outer rim.
    ctx.fillStyle = 'rgba(130, 68, 16, 0.24)';
    ctx.beginPath();
    ctx.arc(cx - 42, baseY - 82, 10, 0, Math.PI * 2);
    ctx.arc(cx + 50, baseY - 76, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    return createLeafTextureFromCanvas(canvas);
  }

  /** Paints an authentic finely serrated 7-lobed Japanese maple (Momiji / Acer palmatum) leaf. */
  private createMomijiLeafTexture(brightRed: string, deepRed: string): THREE.DataTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size, size);

    const cx = size * 0.5;
    const cy = size * 0.60;

    // Slender woody maple petiole
    ctx.strokeStyle = '#6b1812';
    ctx.lineWidth = 3.0;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + 2, size * 0.94);
    ctx.quadraticCurveTo(cx + 5, size * 0.78, cx, cy);
    ctx.stroke();

    const lobes = [
      { angle: -Math.PI * 0.5, len: 0.49, width: 0.074 },
      { angle: -Math.PI * 0.5 - 0.54, len: 0.44, width: 0.068 },
      { angle: -Math.PI * 0.5 + 0.54, len: 0.44, width: 0.068 },
      { angle: -Math.PI * 0.5 - 1.12, len: 0.35, width: 0.058 },
      { angle: -Math.PI * 0.5 + 1.12, len: 0.35, width: 0.058 },
      { angle: -Math.PI * 0.5 - 1.76, len: 0.22, width: 0.044 },
      { angle: -Math.PI * 0.5 + 1.76, len: 0.22, width: 0.044 },
    ];

    const grad = ctx.createRadialGradient(cx, cy, 8, cx, cy - 22, size * 0.49);
    grad.addColorStop(0.0, deepRed);
    grad.addColorStop(0.55, brightRed);
    grad.addColorStop(0.92, '#d84f22');
    grad.addColorStop(1.0, '#852012');

    ctx.fillStyle = grad;
    for (const lobe of lobes) {
      const cosA = Math.cos(lobe.angle);
      const sinA = Math.sin(lobe.angle);
      const perpX = -sinA;
      const perpY = cosA;

      // Finely serrated tapering maple lobe contour.
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      const steps = 14;
      for (let i = 1; i <= steps; i++) {
        const s = i / steps;
        const env = Math.sin(Math.pow(s, 0.72) * Math.PI);
        const tooth = i < steps ? (i % 2 === 0 ? 1.18 : 0.84) : 0;
        const w = size * lobe.width * env * tooth;
        const dist = size * lobe.len * s;
        ctx.lineTo(cx + cosA * dist + perpX * w, cy + sinA * dist + perpY * w);
      }
      for (let i = steps - 1; i >= 1; i--) {
        const s = i / steps;
        const env = Math.sin(Math.pow(s, 0.72) * Math.PI);
        const tooth = i % 2 === 0 ? 1.18 : 0.84;
        const w = size * lobe.width * env * tooth;
        const dist = size * lobe.len * s;
        ctx.lineTo(cx + cosA * dist - perpX * w, cy + sinA * dist - perpY * w);
      }
      ctx.closePath();
      ctx.fill();
    }

    // Delicate dark crimson veins along each lobe.
    ctx.strokeStyle = 'rgba(58, 10, 8, 0.42)';
    ctx.lineWidth = 1.25;
    for (const lobe of lobes) {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(
        cx + Math.cos(lobe.angle) * size * lobe.len * 0.86,
        cy + Math.sin(lobe.angle) * size * lobe.len * 0.86,
      );
      ctx.stroke();
    }

    return createLeafTextureFromCanvas(canvas);
  }

  private createSoftCircleShadowTexture(alpha: number): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size * 0.46);
    grad.addColorStop(0, `rgba(2, 7, 4, ${alpha})`);
    grad.addColorStop(0.65, `rgba(2, 7, 4, ${alpha * 0.65})`);
    grad.addColorStop(1, 'rgba(2, 7, 4, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    return new THREE.CanvasTexture(canvas);
  }

  private updateSunOffset(mood: MoodPreset, lerpFactor = 1): void {
    const [sx, sy, sz] = mood.sunDirection;
    const invY = 1 / Math.max(Math.abs(sy), 0.25);
    this.sunOffsetX = THREE.MathUtils.lerp(this.sunOffsetX, -sx * invY, lerpFactor);
    this.sunOffsetZ = THREE.MathUtils.lerp(this.sunOffsetZ, -sz * invY, lerpFactor);
  }
}
