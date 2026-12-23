import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondHabitat } from '../pond/PondHabitat';
import type { UnderwaterCurrent } from '../pond/UnderwaterCurrent';
import type { AtmosphereState, FountainDisturbance, MoodPreset, PondBounds, ShorelineCollider } from '../types/pond';
import { pondHalfWidthAtZ, pondXZFromNorm } from '../utils/pondFrustum';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import {
  FallingLeaves,
  LEAF_CURL,
  LEAF_PLANE_SIZE,
  type FallingLeafHost,
  type LeafKind,
  type LeafLanding,
} from './FallingLeaves';
import { FLOATING_SHADOW, LeafShadows } from './LeafShadows';
import {
  createLeafTextureFromCanvas,
  paintGinkgoLeafCanvas,
  paintMomijiLeafCanvas,
  patchFloatingLeaf,
} from './leafTexture';
import { LeafWetness } from './leafWetness';
import { LilyPadPools } from './lilyPadPools';
import { OverhangingBranches, type BranchLeafDetachment } from './OverhangingBranches';
import { SinkingLeaves, type SunkenLeaf } from './SinkingLeaves';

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
  { x: 0.0, z: 0.058, r: 0.022 }, // Fan base near petiole
  { x: 0.0, z: -0.002, r: 0.046 }, // Middle of the fan
  { x: -0.050, z: -0.058, r: 0.038 }, // Left half, up to the rim
  { x: 0.050, z: -0.058, r: 0.038 }, // Right half, up to the rim
  { x: -0.090, z: -0.030, r: 0.029 }, // Left corner
  { x: 0.090, z: -0.030, r: 0.029 }, // Right corner
];

/**
 * Unscaled local-space sub-circles fitting strictly inside the painted 7-lobed Japanese maple (momiji)
 * leaf contour on the 0.46×0.46 plane so leaves only interact when actual lobes make physical contact.
 */
const MOMIJI_SHAPE: readonly LocalCircle[] = [
  { x: 0.0, z: 0.036, r: 0.03 }, // Where the lobes meet
  { x: 0.0, z: -0.044, r: 0.027 }, // Centre lobe belly
  { x: 0.0, z: -0.098, r: 0.020 }, // Centre lobe middle
  { x: 0.0, z: -0.139, r: 0.009 }, // Centre lobe tip
  { x: -0.051, z: -0.019, r: 0.025 }, // Upper lobe belly, left
  { x: 0.051, z: -0.019, r: 0.025 }, // Upper lobe belly, right
  { x: -0.083, z: -0.057, r: 0.019 }, // Upper lobe middle, left
  { x: 0.083, z: -0.057, r: 0.019 }, // Upper lobe middle, right
  { x: -0.065, z: 0.029, r: 0.021 }, // Middle lobe belly, left
  { x: 0.065, z: 0.029, r: 0.021 }, // Middle lobe belly, right
  { x: -0.104, z: 0.019, r: 0.016 }, // Middle lobe middle, left
  { x: 0.104, z: 0.019, r: 0.016 }, // Middle lobe middle, right
  { x: -0.043, z: 0.065, r: 0.014 }, // Lower lobe belly, left
  { x: 0.043, z: 0.065, r: 0.014 }, // Lower lobe belly, right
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

/** Damped rocking of something afloat: a small tilt (rotation vector, world x and z) and its speed. */
interface Rocking {
  x: number;
  z: number;
  velX: number;
  velZ: number;
}

/** Small ring on the water (`POND_CONFIG.foliage`). */
export interface LeafSplash {
  readonly size: number;
  readonly strength: number;
  readonly durationScale: number;
}

/** What the foliage does to the rest of the pond (world positions). */
export interface PondFoliageEvents {
  /** A leaf touches or leaves the water's surface; `wave` rocks pellets floating nearby. */
  onLeafSplash(x: number, z: number, splash: LeafSplash, wave: number): void;
  /** A sunken leaf stirs up the floor. */
  onSilt(x: number, y: number, z: number, strength: number): void;
}

interface LilyPadItem {
  readonly mesh: THREE.Mesh;
  readonly shadowMesh: THREE.Mesh;
  readonly pools: LilyPadPools;
  readonly rocking: Rocking;
  /** Pocket position, normalized to the visible pond. */
  readonly u: number;
  readonly v: number;
  /** World position its stem holds it at (`layoutLilyPads()`). */
  anchorX: number;
  anchorZ: number;
  readonly baseRotation: number;
  readonly phase: number;
  readonly radius: number;
  readonly layoutWeight: number;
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
  /** Its painting's layer in the drop map and among the sunken leaves. */
  readonly layer: number;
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
  /** Touched open water with one edge; the slap of the whole blade is still to come. */
  flopPending: boolean;
  readonly rocking: Rocking;
  /** Seconds afloat, and after how many it starts to go under by itself. */
  afloat: number;
  readonly soaksAfter: number;
  /** Set while it is awash: its part under water, seconds since that began and how long it takes. */
  sunken: SunkenLeaf | null;
  awashAge: number;
  awashTime: number;
  /** Way it leans while awash (angle of the tilt axis, leaf space). */
  awashSide: number;
}

/** Share of the time awash after which the last edge slips under. */
const SLIP_FROM = 0.78;
/** Extra lean while it does. */
const SLIP_LEAN = 0.45;
/** From the middle of a leaf to the end of its stem (world units at scale 1). */
const STEM_REACH = 0.21;

/** Overlap (world units) small enough to hand a settled leaf over to solid contact unseen. */
const SETTLED_OVERLAP = 0.015;
/** Height a leaf rests at on top of a lily pad or another leaf. */
const RESTING_LIFT = 0.07;
const UP = new THREE.Vector3(0, 1, 0);
const TILT_AXIS = new THREE.Vector3();
const TILT = new THREE.Quaternion();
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
 * `FallingLeaves` drops new leaves from the trees above; each joins the floating leaves where it
 * lands, with a ripple. After a while the smaller ones get waterlogged (and the longest-floating one
 * when too many float): one side dips under, then the leaf sinks, rests on the floor and is swept
 * out by the undercurrent (`SinkingLeaves`). `OverhangingBranches` frames the left edge with living
 * boughs that shed most of those leaves. In the rain `LeafWetness` beads them all with water, and
 * pools gather on the lily pads (`LilyPadPools`).
 */
export class PondFoliage implements FallingLeafHost {
  public readonly surfaceGroup = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  private readonly lilyPads: LilyPadItem[] = [];
  /** Pads and lotus buds, dimmed together at night. */
  private readonly lilyPadMaterials: THREE.MeshStandardMaterial[] = [];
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
  public fountain: Readonly<FountainDisturbance> | null;
  public shorelineColliders: readonly ShorelineCollider[];

  private readonly wetness: LeafWetness;
  private readonly leafMaterials: Record<LeafKind, THREE.MeshStandardMaterial[]> = {
    ginkgo: [],
    momiji: [],
  };
  /** Layer of the first painting of each kind. */
  private readonly leafLayers: Readonly<Record<LeafKind, number>>;
  private readonly leafGeometry: THREE.PlaneGeometry;
  private readonly shadows: LeafShadows;
  private readonly fallingLeaves: FallingLeaves;
  private readonly sinkingLeaves: SinkingLeaves;
  private readonly branches: OverhangingBranches;
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpSpin = new THREE.Vector3();
  private readonly tmpAnchor = { x: 0, z: 0 };

  /** `shading`, `current`: the pond floor's light and undercurrent (owned by `PondBed`). */
  constructor(
    bounds: PondBounds,
    mood: MoodPreset,
    habitat: PondHabitat,
    fountain: Readonly<FountainDisturbance>,
    shading: UnderwaterShadingUniforms,
    current: UnderwaterCurrent,
    private readonly events: PondFoliageEvents,
  ) {
    this.bounds = bounds;
    this.fountain = fountain;
    this.shorelineColliders = habitat.getShorelineColliders();
    this.updateSunOffset(mood);

    // Layers of every texture array over all foliage: ginkgo leaves, momiji leaves, lily pads.
    const leafCanvases = PondFoliage.paintLeafCanvases();
    const allLeaves = [...leafCanvases.ginkgo, ...leafCanvases.momiji];
    const padCanvases = [PondFoliage.paintLilyPadCanvas(false), PondFoliage.paintLilyPadCanvas(true)];
    this.leafLayers = { ginkgo: 0, momiji: leafCanvases.ginkgo.length };
    this.wetness = new LeafWetness(allLeaves, padCanvases);
    this.buildLilyPads(padCanvases, allLeaves.length);
    this.layoutLilyPads();

    const leafTextures = this.createLeafTextures(leafCanvases);
    this.leafGeometry = this.createLeafGeometry();
    this.disposableGeometries.push(this.leafGeometry);
    const shadowTexture = this.createSoftCircleShadowTexture(0.36);
    this.disposableTextures.push(shadowTexture);
    const { falling, sunken } = POND_CONFIG.foliage;
    this.shadows = new LeafShadows(
      shadowTexture,
      falling.maxFloating + 2 * falling.maxAirborne + sunken.maxLeaves,
    );
    this.buildAutumnLeaves(bounds);

    this.branches = new OverhangingBranches(
      bounds,
      leafCanvases,
      mood,
      shading.uUnderwaterLightPos.value,
      shading.uNoiseTex.value,
      this.wetness.uniforms,
    );
    this.fallingLeaves = new FallingLeaves(
      this,
      leafTextures,
      this.shadows,
      this.branches.lightUniforms,
      this.wetness.uniforms,
      this.leafLayers,
    );
    this.sinkingLeaves = new SinkingLeaves(allLeaves, shading, habitat, current, events.onSilt);
    this.sinkingLeaves.strew(bounds, sunken.restingAtStart, allLeaves.length);
    this.surfaceGroup.add(this.fallingLeaves.surfaceGroup, this.branches.surfaceGroup);
    this.shadowGroup.add(this.shadows.mesh, this.sinkingLeaves.mesh, this.branches.shadowGroup);
    this.applyMood(mood);
  }

  /** Leaves lying on the pond floor. */
  public get restingLeafCount(): number {
    return this.sinkingLeaves.restingCount;
  }

  public get floatingLeafCount(): number {
    return this.leaves.length;
  }

  /** True when a leaf of this radius would lie on open water, clear of pads, leaves, fountain & boulders. */
  public isOpenWater(x: number, z: number, radius: number): boolean {
    const f = this.fountain;
    if (f) {
      if (Math.hypot(x - f.stoneCenterX, z - f.stoneCenterZ) < f.stoneRadius + radius + 0.5) {
        return false;
      }
      if (Math.hypot(x - f.impactX, z - f.impactZ) < f.plungeRadius + radius) return false;
    }
    for (const stone of this.shorelineColliders) {
      if (Math.hypot(x - stone.x, z - stone.z) < stone.radius + radius + 0.3) return false;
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

  /** Takes over a falling leaf at the moment it touches the water. */
  public onLeafLanded(landing: Readonly<LeafLanding>): void {
    const { position, velocity, quaternion } = landing;
    // Blown past the edge of the pond: nobody sees it land.
    if (
      Math.abs(position.x) > pondHalfWidthAtZ(this.bounds, position.z) + 0.4 ||
      position.z < this.bounds.topZ - 0.4 ||
      position.z > this.bounds.bottomZ + 0.4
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
    // Its low edge touches first, the blade slaps down a moment later (`update()`).
    const cfg = POND_CONFIG.foliage.falling;
    const down = this.tmpVec.set(0, flipped ? -1 : 1, 0).applyQuaternion(quaternion);
    const reach = leaf.boundRadius * Math.max(down.y, 0.3);
    const lean = Math.hypot(down.x, down.z) || 1;
    this.events.onLeafSplash(
      position.x + (down.x / lean) * reach,
      position.z + (down.z / lean) * reach,
      cfg.contactSplash,
      0,
    );
    leaf.flopPending = true;
    // Falling flat, it swings past level and rocks a little.
    const swing = cfg.rockKick * (0.4 + 0.6 * Math.min(lean, 1));
    leaf.rocking.velX -= (down.z / lean) * swing;
    leaf.rocking.velZ += (down.x / lean) * swing;
  }

  /** The blade comes down flat: it pushes the water out all round its outline. */
  private flop(leaf: DriftingLeafItem): void {
    leaf.flopPending = false;
    const cfg = POND_CONFIG.foliage.falling;
    const reach = leaf.boundRadius * cfg.flopReach;
    for (let i = 0; i < cfg.flopPoints; i++) {
      const a = leaf.rotation + ((i + 0.5) / cfg.flopPoints) * Math.PI * 2;
      this.events.onLeafSplash(
        leaf.position.x + Math.sin(a) * reach,
        leaf.position.y + Math.cos(a) * reach,
        cfg.flopSplash,
        i === 0 ? cfg.landingSurfaceWave : 0,
      );
    }
  }

  /**
   * A raindrop comes down at (x, z). If it hits a lily pad or a floating leaf, that nods under it
   * and the height it was struck at is returned; `null` over open water.
   */
  public catchRain(x: number, z: number, energy: number): number | null {
    const { wetness, falling } = POND_CONFIG.foliage;
    for (const leaf of this.leaves) {
      if (Math.hypot(x - leaf.position.x, z - leaf.position.y) > leaf.boundRadius) continue;
      for (const c of leaf.worldCircles) {
        const dx = x - c.x;
        const dz = z - c.z;
        if (dx * dx + dz * dz > c.r * c.r * 1.3) continue;
        PondFoliage.strike(leaf.rocking, x - leaf.position.x, z - leaf.position.y, falling.rainKick * energy);
        return leaf.mesh.position.y + 0.01;
      }
    }
    for (const pad of this.lilyPads) {
      const dx = x - pad.worldX;
      const dz = z - pad.worldZ;
      const scale = pad.mesh.scale.x;
      if (Math.hypot(dx, dz) > pad.radius * 0.94) continue;
      PondFoliage.strike(pad.rocking, dx, dz, (wetness.padKick * energy) / scale);
      const yaw = pad.mesh.rotation.y;
      pad.pools.strike(
        (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / scale,
        (dx * Math.sin(yaw) + dz * Math.cos(yaw)) / scale,
        0.35 + 0.4 * energy,
      );
      return pad.mesh.position.y + 0.02;
    }
    return null;
  }

  /** A tap at (dx, dz) from the middle pushes that side down. */
  private static strike(rocking: Rocking, dx: number, dz: number, kick: number): void {
    const dist = Math.hypot(dx, dz) || 1;
    rocking.velX += (dz / dist) * kick;
    rocking.velZ -= (dx / dist) * kick;
  }

  /** Swings back to level. */
  private static rock(rocking: Rocking, hz: number, decay: number, dt: number): void {
    const stiffness = (2 * Math.PI * hz) ** 2;
    rocking.velX += (-stiffness * rocking.x - 2 * decay * rocking.velX) * dt;
    rocking.velZ += (-stiffness * rocking.z - 2 * decay * rocking.velZ) * dt;
    rocking.x += rocking.velX * dt;
    rocking.z += rocking.velZ * dt;
  }

  /** Orientation of something afloat: turned by `yaw`, then tilted (rotation vector, world x and z). */
  private static floatPose(out: THREE.Quaternion, yaw: number, tiltX: number, tiltZ: number): void {
    const tilt = Math.hypot(tiltX, tiltZ);
    out.setFromAxisAngle(UP, yaw);
    if (tilt < 1e-6) return;
    TILT.setFromAxisAngle(TILT_AXIS.set(tiltX / tilt, 0, tiltZ / tilt), tilt);
    out.premultiply(TILT);
  }

  /** Updates live weather breeze driving autumn leaf surface drift and gentle lily pad sway. */
  public setWind(strength: number, dirX: number, dirZ: number): void {
    this.windStrength = strength;
    this.windDirX = dirX;
    this.windDirZ = dirZ;
    this.branches.setWind(strength, dirX, dirZ);
  }

  /** Re-anchors lily pads and overhanging branches after the visible pond changed (rotation, resize). */
  public resize(
    bounds: PondBounds,
    fountain: Readonly<FountainDisturbance>,
    shorelineColliders: readonly ShorelineCollider[],
  ): void {
    this.bounds = bounds;
    this.fountain = fountain;
    this.shorelineColliders = shorelineColliders;
    this.layoutLilyPads();
    this.branches.resize(bounds);
    this.sinkingLeaves.resize(bounds);
  }

  public setLightningFlash(flash: number): void {
    this.wetness.setLightningFlash(flash);
    this.branches.setLightningFlash(flash);
  }

  /** Lets a leaf go from a branch, for `FallingLeaves` to carry on (`null` when none is ready). */
  public tryDetachBranchLeaf(preferredKind?: LeafKind): Readonly<BranchLeafDetachment> | null {
    return this.branches.tryDetachLeaf(preferredKind);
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
    this.wetness.update(dt);
    this.shadows.begin();

    // 0. Branches first: a leaf shed below continues from this frame's twig position.
    this.branches.update(dt, elapsedTime, bounds);

    // Leaves in the air (touchdowns join `leaves` below in this same frame).
    this.fallingLeaves.update(dt, elapsedTime);
    this.soakLeaves(dt, bounds);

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

    // 1c. Pads swinging on their stems stop at the shoreline boulders.
    for (const pad of this.lilyPads) {
      for (const stone of this.shorelineColliders) {
        const dx = pad.worldX - stone.x;
        const dz = pad.worldZ - stone.z;
        const dist = Math.hypot(dx, dz);
        const overlap = stone.radius + pad.radius - dist;
        if (overlap <= 0 || dist < 1e-5) continue;
        const nx = dx / dist;
        const nz = dz / dist;
        pad.worldX += nx * overlap;
        pad.worldZ += nz * overlap;
        pad.offsetX += nx * overlap;
        pad.offsetZ += nz * overlap;
        const vn = pad.velX * nx + pad.velZ * nz;
        if (vn < 0) {
          pad.velX -= nx * vn;
          pad.velZ -= nz * vn;
        }
      }
    }

    // 2. Integrate drifting autumn ginkgo & momiji leaves riding a coherent pond surface current.
    const wrapMinZ = bounds.topZ - 0.95;
    const wrapMaxZ = bounds.bottomZ + 0.95;
    const dragAlpha = 1 - Math.exp(-cfg.leafWaterDrag * dt);
    const angularDragAlpha = 1 - Math.exp(-cfg.leafAngularDrag * dt);

    const initialLeafCount = cfg.ginkgoLeafCount + cfg.momijiLeafCount;
    const landingFade = Math.exp((-3 * dt) / cfg.falling.settleTime);

    for (let idx = this.leaves.length - 1; idx >= 0; idx--) {
      const leaf = this.leaves[idx];
      leaf.overlap = 0;
      leaf.landing = leaf.landing > 0.002 ? leaf.landing * landingFade : 0;
      if (leaf.flopPending && leaf.landing < cfg.falling.flopAt) this.flop(leaf);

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
      // (Z first: the visible width depends on it.)
      let wrapped = false;
      if (leaf.position.y > wrapMaxZ) {
        leaf.position.y = wrapMinZ + 0.1;
        wrapped = true;
      } else if (leaf.position.y < wrapMinZ) {
        leaf.position.y = wrapMaxZ - 0.1;
        wrapped = true;
      }
      const viewHalfX = pondHalfWidthAtZ(bounds, leaf.position.y);
      const wrapX = viewHalfX + 0.95;
      if (leaf.position.x > wrapX) {
        leaf.position.x = -wrapX + 0.1;
        wrapped = true;
      } else if (leaf.position.x < -wrapX) {
        leaf.position.x = wrapX - 0.1;
        wrapped = true;
      }
      if (wrapped && (this.leaves.length > initialLeafCount || leaf.sunken)) {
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
            if (Math.abs(leaf.position.x) > viewHalfX) {
              leaf.position.y = THREE.MathUtils.clamp(
                leaf.position.y + (leaf.position.y >= 0 ? -minClear : minClear),
                wrapMinZ + 0.2,
                wrapMaxZ - 0.2,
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

      // 3c. Drifting leaf ↔ fountain stonework & shoreline boulders.
      for (let i = 0; i < leafCount; i++) {
        const leaf = this.leaves[i];
        if (fountain) {
          this.resolveStoneContact(
            leaf,
            fountain.stoneCenterX,
            fountain.stoneCenterZ,
            fountain.stoneRadius + 0.02,
            slideShare * 2,
            iter === 0,
          );
        }
        for (const stone of this.shorelineColliders) {
          this.resolveStoneContact(leaf, stone.x, stone.z, stone.radius + 0.02, slideShare * 2, iter === 0);
        }
      }
    }

    // 4. Sync post-collision lily pad meshes, colliders, and pond-bed shadows.
    for (let idx = 0; idx < padCount; idx++) {
      const pad = this.lilyPads[idx];
      const bob = Math.sin(elapsedTime * 1.3 + pad.phase) * 0.006;

      pad.mesh.position.set(pad.worldX, 0.026 + bob, pad.worldZ);
      const { rocking } = pad;
      PondFoliage.rock(rocking, cfg.wetness.padHz, cfg.wetness.padDecay, dt);
      const yaw = pad.baseRotation + Math.sin(elapsedTime * 0.32 + pad.phase) * 0.05;
      const tiltX = Math.sin(elapsedTime * 1.1 + pad.phase) * 0.025 + pad.velZ * 0.14 + rocking.x;
      const tiltZ = Math.cos(elapsedTime * 0.95 + pad.phase) * 0.025 - pad.velX * 0.14 + rocking.z;
      pad.mesh.rotation.set(tiltX, yaw, tiltZ);
      // Water on it runs to the low side (downhill is (-tiltZ, tiltX), turned into pad space).
      pad.pools.update(
        dt,
        this.wetness.poolLevel,
        -tiltZ * Math.cos(yaw) - tiltX * Math.sin(yaw),
        -tiltZ * Math.sin(yaw) + tiltX * Math.cos(yaw),
      );

      if (this.lilyPadColliders[idx]) {
        this.lilyPadColliders[idx].x = pad.worldX;
        this.lilyPadColliders[idx].z = pad.worldZ;
      }

      pad.shadowMesh.position.set(
        pad.worldX + this.sunOffsetX * bounds.bedDepth * 0.36,
        bedShadowY,
        pad.worldZ + this.sunOffsetZ * bounds.bedDepth * 0.36,
      );
      pad.shadowMesh.rotation.y = yaw;
    }

    // 5. Sync post-collision drifting autumn leaf meshes and pond-bed shadows.
    const liftEase = 1 - Math.exp(-5 * dt);
    const shadowReach = bounds.bedDepth * 0.36;
    for (let idx = this.leaves.length - 1; idx >= 0; idx--) {
      const leaf = this.leaves[idx];
      const { mesh, rocking } = leaf;
      if (leaf.settling && leaf.overlap < SETTLED_OVERLAP && leaf.landing < 0.1) leaf.settling = false;
      const restingLift = leaf.settling && leaf.overlap > 0 ? RESTING_LIFT : 0;
      // At touchdown it is still held up by its lean, so it may rise onto a pad at once.
      leaf.lift += (restingLift - leaf.lift) * (leaf.landing > 0.9 ? 1 : liftEase);
      const bobY = 0.02 + leaf.lift + Math.sin(elapsedTime * 1.8 + leaf.phase) * 0.005;
      mesh.position.set(
        leaf.position.x,
        THREE.MathUtils.lerp(bobY, Math.max(bobY, leaf.landingY), leaf.landing),
        leaf.position.y,
      );
      PondFoliage.rock(rocking, cfg.falling.rockHz, cfg.falling.rockDecay, dt);
      let tiltX =
        Math.sin(elapsedTime * 1.4 + leaf.phase) * 0.04 +
        THREE.MathUtils.clamp(leaf.velocity.y * 0.16, -0.08, 0.08) +
        rocking.x;
      let tiltZ =
        Math.cos(elapsedTime * 1.2 + leaf.phase) * 0.04 -
        THREE.MathUtils.clamp(leaf.velocity.x * 0.16, -0.08, 0.08) +
        rocking.z;

      let slipped = false;
      if (leaf.sunken) {
        // One side soaks through and dips under, then the rest of the leaf slides after it.
        leaf.awashAge += dt;
        const share = Math.min(leaf.awashAge / leaf.awashTime, 1);
        const soaked = THREE.MathUtils.smoothstep(share, 0, 0.4);
        const slip = Math.max(share - SLIP_FROM, 0) / (1 - SLIP_FROM);
        slipped = share >= 1;
        const lean = cfg.sunken.awashTilt * (soaked + SLIP_LEAN * slip * slip);
        const side = leaf.awashSide - leaf.rotation;
        tiltX += Math.cos(side) * lean;
        tiltZ += Math.sin(side) * lean;
        mesh.position.y =
          mesh.position.y * (1 - soaked) - PondFoliage.slipDepth(leaf.scale) * slip * slip;
      }

      PondFoliage.floatPose(mesh.quaternion, leaf.rotation, tiltX, tiltZ);
      if (leaf.flipped) mesh.quaternion.multiply(STEM_FLIP);
      if (leaf.landing > 0) {
        // Flop from the touchdown pose down onto the water.
        mesh.quaternion.slerp(leaf.landingQuaternion, leaf.landing);
      }
      if (leaf.sunken) this.sinkingLeaves.followAwash(leaf.sunken, mesh);
      if (slipped) {
        this.letSink(idx);
        continue;
      }

      this.shadows.add(
        leaf.position.x + this.sunOffsetX * shadowReach,
        bedShadowY + 0.01,
        leaf.position.y + this.sunOffsetZ * shadowReach,
        leaf.rotation,
        leaf.scale * 1.05,
        FLOATING_SHADOW,
      );
    }

    // 6. Leaves under water.
    this.sinkingLeaves.update(dt, bounds, koiPositions);
    this.sinkingLeaves.addShadows(this.shadows, this.sunOffsetX, this.sunOffsetZ);
    this.shadows.end();
  }

  /**
   * Keeps a floating leaf off a round stone standing out of the water, touching with its painted
   * outline and turning around the contact point. Settling leaves only slide by `slideShare`.
   */
  private resolveStoneContact(
    leaf: DriftingLeafItem,
    stoneX: number,
    stoneZ: number,
    stoneR: number,
    slideShare: number,
    applyImpulse: boolean,
  ): void {
    const bdx = leaf.position.x - stoneX;
    const bdz = leaf.position.y - stoneZ;
    const maxBroad = leaf.boundRadius + stoneR;
    if (bdx * bdx + bdz * bdz >= maxBroad * maxBroad) return;

    let bestOverlap = 0;
    let bestNx = 0;
    let bestNz = 0;
    let bestCx = 0;
    let bestCz = 0;
    for (const c of leaf.worldCircles) {
      const dx = c.x - stoneX;
      const dz = c.z - stoneZ;
      const sumR = c.r + stoneR;
      const distSq = dx * dx + dz * dz;
      if (distSq >= sumR * sumR) continue;

      const dist = Math.sqrt(distSq);
      const overlap = sumR - dist;
      if (overlap <= bestOverlap) continue;
      bestOverlap = overlap;
      // Dead centre: leave toward the middle of the pond.
      const toMiddle = Math.hypot(stoneX, stoneZ) || 1;
      bestNx = dist > 1e-5 ? dx / dist : -stoneX / toMiddle;
      bestNz = dist > 1e-5 ? dz / dist : -stoneZ / toMiddle;
      const contactOffset = stoneR - overlap * 0.5;
      bestCx = stoneX + bestNx * contactOffset;
      bestCz = stoneZ + bestNz * contactOffset;
    }

    if (bestOverlap <= 0) return;
    leaf.overlap = Math.max(leaf.overlap, bestOverlap);
    if (leaf.settling) bestOverlap *= slideShare;

    const shiftX = bestNx * bestOverlap;
    const shiftZ = bestNz * bestOverlap;
    leaf.position.x += shiftX;
    leaf.position.y += shiftZ;
    this.shiftLeafWorldCircles(leaf, shiftX, shiftZ);
    if (!applyImpulse || leaf.settling) return;

    const cfg = POND_CONFIG.foliage;
    const rx = bestCx - leaf.position.x;
    const rz = bestCz - leaf.position.y;
    const vLeafX = leaf.velocity.x + leaf.angularVelocity * rz;
    const vLeafZ = leaf.velocity.y - leaf.angularVelocity * rx;
    const vn = vLeafX * bestNx + vLeafZ * bestNz;
    if (vn >= 0) return;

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
    if (vn < -0.004) this.redirectCourse(leaf, cfg.leafCourseBlend);
  }

  public applyMood(mood: MoodPreset, lerpFactor = 1): void {
    this.updateSunOffset(mood, lerpFactor);
    this.branches.applyMood(mood, lerpFactor);
    if ('nightFactor' in mood) {
      this.wetness.applyAtmosphere(mood as AtmosphereState);
      this.sinkingLeaves.applyAtmosphere(mood as AtmosphereState);
      const night = (mood as AtmosphereState).nightFactor;
      const light = 1 - POND_CONFIG.foliage.lilyPadNightDim * night;
      for (const material of this.lilyPadMaterials) {
        const c = material.color;
        c.setScalar(THREE.MathUtils.lerp(c.r, light, lerpFactor));
      }
    }
  }

  public dispose(): void {
    this.branches.dispose();
    this.fallingLeaves.dispose();
    this.sinkingLeaves.dispose();
    this.shadows.dispose();
    this.wetness.dispose();
    for (const t of this.disposableTextures) t.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const g of this.disposableGeometries) g.dispose();
  }

  /**
   * Picks leaves that have soaked up enough water to go under: small ones when their time has come,
   * the longest-floating one of any size when the water gets crowded.
   */
  private soakLeaves(dt: number, bounds: PondBounds): void {
    const cfg = POND_CONFIG.foliage;
    let awash = 0;
    for (const leaf of this.leaves) {
      leaf.afloat += dt;
      if (leaf.sunken) awash++;
    }
    const crowded = this.leaves.length > cfg.falling.maxFloating;
    const spare = this.leaves.length - awash - cfg.sunken.minFloating;
    if (awash >= cfg.sunken.maxAwash || (!crowded && spare <= 0)) return;
    const index = this.leaves.findIndex(
      (leaf) => !leaf.sunken && !leaf.settling && leaf.landing === 0 && (crowded || leaf.afloat >= leaf.soaksAfter),
    );
    if (index < 0) return;
    const leaf = this.leaves[index];
    const inView =
      Math.abs(leaf.position.x) < pondHalfWidthAtZ(bounds, leaf.position.y) + leaf.boundRadius &&
      leaf.position.y > bounds.topZ - leaf.boundRadius &&
      leaf.position.y < bounds.bottomZ + leaf.boundRadius;
    if (!inView) {
      // Nobody sees it go; one that is not in the way may drift back in first.
      if (crowded) this.removeFloatingLeaf(index);
      return;
    }
    leaf.sunken = this.sinkingLeaves.startAwash(leaf.layer, leaf.scale);
    leaf.awashAge = 0;
    leaf.awashTime = THREE.MathUtils.lerp(cfg.sunken.awashMin, cfg.sunken.awashMax, Math.random());
  }

  /** How deep a leaf has to go for its last edge to be under water. */
  private static slipDepth(scale: number): number {
    const lean = POND_CONFIG.foliage.sunken.awashTilt * (1 + SLIP_LEAN);
    return (STEM_REACH * Math.sin(lean) + LEAF_CURL * STEM_REACH * STEM_REACH) * scale + 0.012;
  }

  /** The last edge is under: the leaf sinks with the momentum it slipped away with. */
  private letSink(index: number): void {
    const leaf = this.leaves[index];
    const { sunken } = leaf;
    if (!sunken) return;
    const cfg = POND_CONFIG.foliage.sunken;
    const slipTime = leaf.awashTime * (1 - SLIP_FROM);
    const leanRate = (2 * cfg.awashTilt * SLIP_LEAN) / slipTime;
    const side = leaf.awashSide - leaf.rotation;
    this.sinkingLeaves.letSink(
      sunken,
      this.tmpVec.set(leaf.velocity.x, (-2 * PondFoliage.slipDepth(leaf.scale)) / slipTime, leaf.velocity.y),
      this.tmpSpin.set(Math.cos(side) * leanRate, leaf.angularVelocity, Math.sin(side) * leanRate),
    );
    leaf.sunken = null;
    this.events.onLeafSplash(leaf.position.x, leaf.position.y, cfg.slipSplash, 0);
    this.removeFloatingLeaf(index);
  }

  private removeFloatingLeaf(index: number): void {
    const [leaf] = this.leaves.splice(index, 1);
    if (leaf.sunken) this.sinkingLeaves.release(leaf.sunken);
    // Geometry and materials are shared: nothing to dispose per leaf.
    this.surfaceGroup.remove(leaf.mesh);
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
  /** `firstLayer`: layer of the first pad painting in the drop map. */
  private buildLilyPads(canvases: readonly HTMLCanvasElement[], firstLayer: number): void {
    const padTextures = canvases.map((canvas) => {
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return tex;
    });
    const padShadowTex = this.createSoftCircleShadowTexture(0.55);
    this.disposableTextures.push(...padTextures, padShadowTex);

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

    const shadowMat = new THREE.MeshBasicMaterial({
      map: padShadowTex,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
    });
    this.disposableMaterials.push(shadowMat);

    const budGeo = PondFoliage.createLotusBudGeometry();
    const budMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.6,
      side: THREE.DoubleSide,
    });
    this.disposableGeometries.push(budGeo);
    this.disposableMaterials.push(budMat);
    this.lilyPadMaterials.push(budMat);

    POND_CONFIG.foliage.lilyPads.forEach(([u, v, scale, rotation, bud], i) => {
      const painting = i % canvases.length;
      const pools = new LilyPadPools(
        padTextures[painting],
        painting === 0 ? 0.56 : 0.62,
        firstLayer + painting,
        this.wetness.uniforms,
        i,
      );
      this.disposableMaterials.push(pools.material);
      this.lilyPadMaterials.push(pools.material);
      const mesh = new THREE.Mesh(padGeo, pools.material);
      mesh.scale.setScalar(scale);
      mesh.renderOrder = 12;

      // A small closed lotus bud rises beside each cluster's anchor pad.
      if (bud) {
        const flower = new THREE.Mesh(budGeo, budMat);
        // Leaning well over from the pad's rim, so its teardrop shape shows from above.
        flower.position.set(0.3, 0.02, -0.26);
        flower.rotation.set(-0.95, i * 1.3, -0.35);
        flower.renderOrder = 13;
        mesh.add(flower);
      }

      const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
      shadowMesh.scale.setScalar(scale * 1.08);
      shadowMesh.renderOrder = 1;

      this.surfaceGroup.add(mesh);
      this.shadowGroup.add(shadowMesh);

      this.lilyPads.push({
        mesh,
        shadowMesh,
        pools,
        rocking: { x: 0, z: 0, velX: 0, velZ: 0 },
        u,
        v,
        anchorX: 0,
        anchorZ: 0,
        baseRotation: rotation,
        phase: i * 1.43,
        radius: POND_CONFIG.foliage.lilyPadCollisionRadius * scale,
        // The pads carrying a blossom hold their place; the others make room.
        layoutWeight: bud ? 0.25 : 1,
        mass: scale * scale,
        offsetX: 0,
        offsetZ: 0,
        velX: 0,
        velZ: 0,
        worldX: 0,
        worldZ: 0,
      });
      this.lilyPadColliders.push({ x: 0, z: 0, radius: 0.54 * scale });
    });
  }

  /**
   * Anchors the lily pads in their pockets for the current view, side by side without overlapping
   * and clear of the fountain and the shoreline boulders. Moves the existing pads (no allocation).
   */
  private layoutLilyPads(): void {
    const { bounds, fountain, lilyPads } = this;
    const cfg = POND_CONFIG.foliage;
    // Very narrow screens spread the corner pocket over at least 1.95 x 3.6 half-extents (partly
    // off-screen); the other pads stay where they are.
    const spreadX = Math.max(1, 1.95 / bounds.halfWidth);
    const spreadZ = Math.max(1, 3.6 / bounds.halfHeight);
    for (const pad of lilyPads) {
      const p = pondXZFromNorm(bounds, pad.u, pad.v, this.tmpAnchor);
      pad.anchorX = p.x * (Math.abs(pad.u) > 0.4 && Math.abs(pad.v) > 0.4 ? spreadX : 1);
      pad.anchorZ = p.z * spreadZ;
    }

    for (let pass = 0; pass < 60; pass++) {
      for (let i = 0; i < lilyPads.length; i++) {
        const a = lilyPads[i];
        for (let j = i + 1; j < lilyPads.length; j++) {
          const b = lilyPads[j];
          const dx = b.anchorX - a.anchorX;
          const dz = b.anchorZ - a.anchorZ;
          const minDist = (a.radius + b.radius) * 1.04;
          const distSq = dx * dx + dz * dz;
          if (distSq >= minDist * minDist) continue;

          const dist = Math.sqrt(distSq);
          const nx = dist > 1e-5 ? dx / dist : 1;
          const nz = dist > 1e-5 ? dz / dist : 0;
          const share = (minDist - dist) / (a.layoutWeight + b.layoutWeight);
          a.anchorX -= nx * share * a.layoutWeight;
          a.anchorZ -= nz * share * a.layoutWeight;
          b.anchorX += nx * share * b.layoutWeight;
          b.anchorZ += nz * share * b.layoutWeight;
        }
      }
      for (const pad of lilyPads) {
        if (fountain) {
          PondFoliage.pushPadAnchor(
            pad,
            fountain.stoneCenterX,
            fountain.stoneCenterZ,
            fountain.stoneRadius + cfg.lilyPadStoneGap,
          );
          PondFoliage.pushPadAnchor(
            pad,
            fountain.impactX,
            fountain.impactZ,
            cfg.lilyPadPlungeGap,
          );
        }
        for (const stone of this.shorelineColliders) {
          PondFoliage.pushPadAnchor(pad, stone.x, stone.z, stone.radius + cfg.lilyPadBoulderGap);
        }
      }
    }

    lilyPads.forEach((pad, i) => {
      pad.offsetX = pad.offsetZ = pad.velX = pad.velZ = 0;
      pad.worldX = pad.anchorX;
      pad.worldZ = pad.anchorZ;
      this.lilyPadColliders[i].x = pad.anchorX;
      this.lilyPadColliders[i].z = pad.anchorZ;
    });
  }

  private static pushPadAnchor(pad: LilyPadItem, x: number, z: number, clearance: number): void {
    const dx = pad.anchorX - x;
    const dz = pad.anchorZ - z;
    const dist = Math.hypot(dx, dz);
    const min = clearance + pad.radius;
    if (dist >= min || dist < 1e-5) return;
    pad.anchorX = x + (dx / dist) * min;
    pad.anchorZ = z + (dz / dist) * min;
  }

  /** A slender closed lotus bud on a short stalk: overlapping petals, cream at the foot, blush tips. */
  private static createLotusBudGeometry(): THREE.BufferGeometry {
    const cream = new THREE.Color(0xf3e6cf);
    const blush = new THREE.Color(0xdba394);
    const sepal = new THREE.Color(0x76804a);
    const color = new THREE.Color();
    // [height, radius] from the stalk over the swelling bud to its pointed tip.
    const profile: ReadonlyArray<readonly [number, number]> = [
      [0, 0.012], [0.07, 0.012], [0.085, 0.03], [0.12, 0.052], [0.165, 0.062],
      [0.21, 0.056], [0.255, 0.04], [0.29, 0.02], [0.315, 0.002],
    ];
    const cols = 20;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    profile.forEach(([y, radius], i) => {
      const s = Math.max(0, (y - 0.085) / 0.23);
      for (let j = 0; j <= cols; j++) {
        const a = (j / cols) * Math.PI * 2;
        // Five petal edges winding up the bud.
        const fold = Math.pow(0.5 + 0.5 * Math.cos(a * 5 + s * 2.4), 6);
        const r = radius * (1 + 0.07 * fold);
        positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
        color.copy(cream).lerp(blush, Math.pow(s, 1.3) * 0.85).multiplyScalar(1 - 0.3 * fold);
        color.lerp(sepal, 1 - THREE.MathUtils.smoothstep(s, 0.02, 0.3));
        colors.push(color.r, color.g, color.b);
        if (i > 0 && j > 0) {
          const k = i * (cols + 1) + j;
          const below = k - cols - 1;
          indices.push(below - 1, k - 1, below, below, k - 1, k);
        }
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  // =========================================================================
  // Drifting Autumn Ginkgo (Ichō) & Japanese Maple (Momiji) Leaves
  // =========================================================================
  /** Paints every leaf variant once; the canvases also feed the branches' blurred leaves. */
  private static paintLeafCanvases(): Record<LeafKind, HTMLCanvasElement[]> {
    return {
      ginkgo: [
        { light: '#d3a152', deep: '#a06f2d' }, // warm honey-gold
        { light: '#bd8b41', deep: '#835c25' }, // antique ochre-olive
        { light: '#dfb164', deep: '#b07c31' }, // sunlit pale amber
      ].map(paintGinkgoLeafCanvas),
      momiji: [
        { centre: '#db6e5e', mid: '#bd403b', tip: '#7c2226' }, // sunlit coral-scarlet
        { centre: '#b02d30', mid: '#821920', tip: '#4a0d14' }, // deep crimson
        { centre: '#e8a553', mid: '#cd682d', tip: '#8c301b' }, // vermilion-amber
        { centre: '#8c2a28', mid: '#64191c', tip: '#3a0e10' }, // wine-burgundy, in the shade
      ].map(paintMomijiLeafCanvas),
    };
  }

  private createLeafTextures(
    canvases: Readonly<Record<LeafKind, readonly HTMLCanvasElement[]>>,
  ): Record<LeafKind, THREE.Texture[]> {
    const textures: Record<LeafKind, THREE.Texture[]> = {
      ginkgo: canvases.ginkgo.map(createLeafTextureFromCanvas),
      momiji: canvases.momiji.map(createLeafTextureFromCanvas),
    };
    for (const kind of ['ginkgo', 'momiji'] as const) {
      for (const [variant, map] of textures[kind].entries()) {
        const material = new THREE.MeshStandardMaterial({
          map,
          transparent: true,
          alphaTest: 0.14,
          roughness: 0.62,
          metalness: 0.02,
          side: THREE.DoubleSide,
        });
        patchFloatingLeaf(material, this.leafLayers[kind] + variant, this.wetness.uniforms);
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

    this.surfaceGroup.add(mesh);

    const spinSpeed = (rand() - 0.5) * 0.08;
    const courseAngle = rand() * Math.PI * 2;
    const courseSpeed = 0.02 + rand() * 0.016;
    const mass = scale * scale;
    // Flat floating leaf rotational inertia (gyration radius 0.105*scale incl. added water inertia).
    const gyration = 0.105 * scale;
    const inertia = mass * gyration * gyration;
    const { sunken } = POND_CONFIG.foliage;
    const soaks = scale <= sunken.smallScaleMax && rand() < sunken.smallSoakChance;
    // The first leaves have been afloat for a while already.
    const afloat = landing ? 0 : rand() * sunken.soakMax * 0.7;
    const landingQuaternion = new THREE.Quaternion();
    if (landing) {
      landingQuaternion.copy(landing.quaternion);
    } else {
      landingQuaternion.setFromAxisAngle(UP, rotation);
    }

    const leaf: DriftingLeafItem = {
      mesh,
      layer: this.leafLayers[kind] + (variant % materials.length),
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
      flopPending: false,
      rocking: { x: 0, z: 0, velX: 0, velZ: 0 },
      afloat,
      soaksAfter: soaks ? THREE.MathUtils.lerp(sunken.soakMin, sunken.soakMax, rand()) : Infinity,
      sunken: null,
      awashAge: 0,
      awashTime: 1,
      awashSide: rand() * Math.PI * 2,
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
    const approxFountainX = bounds.topHalfWidth - 0.55;
    const approxFountainZ = bounds.topZ + 0.55;
    const approxFountainR = POND_CONFIG.fountain.stoneObstacleRadius + 0.35;

    const isClearSpawn = (cx: number, cz: number, boundRadius: number, margin: number): boolean => {
      if (Math.hypot(cx - approxFountainX, cz - approxFountainZ) < approxFountainR + boundRadius + margin) {
        return false;
      }
      for (const stone of this.shorelineColliders) {
        if (Math.hypot(cx - stone.x, cz - stone.z) < stone.radius + boundRadius + margin) return false;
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

      const pos = { x: 0, z: 0 };
      const samplePos = () => {
        const u = (rand() * 2 - 1) * 0.92;
        return pondXZFromNorm(bounds, u, (rand() * 2 - 1) * 0.92, pos);
      };
      let { x, z } = samplePos();
      for (let attempt = 0; attempt < 48; attempt++) {
        const { x: candX, z: candZ } = samplePos();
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
  private static paintLilyPadCanvas(autumnBronzeHint: boolean): HTMLCanvasElement {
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
    grad.addColorStop(0.0, '#8cab68');
    grad.addColorStop(0.5, '#6c8e4c');
    grad.addColorStop(0.86, autumnBronzeHint ? '#6b7434' : '#4f713a');
    grad.addColorStop(1.0, autumnBronzeHint ? '#7a5432' : '#557a38');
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
      mg.addColorStop(0, isBronze ? 'rgba(128, 78, 40, 0.34)' : 'rgba(146, 184, 92, 0.16)');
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

      ctx.strokeStyle = 'rgba(182, 214, 134, 0.38)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(mx, my, ex, ey);
      ctx.stroke();

      // Forked secondary venation near outer margin.
      ctx.strokeStyle = 'rgba(182, 214, 134, 0.24)';
      ctx.lineWidth = 1.0;
      for (const side of [-1, 1]) {
        const fa = a + bend * 0.6 + side * 0.14;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(cx + Math.cos(fa) * baseR * 0.93, cy + Math.sin(fa) * baseR * 0.93);
        ctx.stroke();
      }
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
    return canvas;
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
