import * as THREE from 'three';
import { DEFAULT_KOI_ROSTER, POND_CONFIG } from '../config/pondConfig';
import { PondHabitat } from '../pond/PondHabitat';
import type {
  ForageNibbleEvent,
  ForageSpot,
  FountainDisturbance,
  KoiBehaviorState,
  KoiGulpEvent,
  KoiVariety,
  MoodPreset,
  Pellet,
  PondBounds,
  ShelterSpot,
} from '../types/pond';
import { pondHalfWidthAtZ, pondNormFromXZ, pondXZFromNorm } from '../utils/pondFrustum';
import {
  createKoiGeometry,
  KOI_MOUTH_CENTER,
  KOI_UNIT_LENGTH,
} from './KoiGeometry';
import { createKoiMaterial } from './KoiMaterial';
import { KoiShadows } from './KoiShadows';
import { createKoiScaleNormalMap, generateKoiTexture } from './KoiTextureGenerator';

const SPINE_NODES = POND_CONFIG.koi.spineSegments;
const EAT_PITCH = POND_CONFIG.koi.eatPitch;
const GRAZE_PITCH = POND_CONFIG.koi.forage.grazePitch;
const WORLD_UP = new THREE.Vector3(0, 1, 0);

/** Distinct underwater depth tiers so the pond visibly has deep, mid, and shallow layers. */
const DEPTH_TIER_RANGES: readonly [number, number][] = [
  [-1.92, -1.45], // Deep murky tier
  [-1.25, -0.78], // Mid-water tier
  [-0.68, -0.34], // Shallow sunlit tier
];

/** Balanced depth tiers across the school: shallow sunlit (2), mid cruisers (1), deep lurkers (0). */
const startTier = (id: number): number => 2 - (id % 3);

interface KoiAgent {
  readonly id: number;
  readonly variety: KoiVariety;
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly texture: THREE.Texture;
  readonly scale: number;
  readonly segLength: number;
  readonly baseCruiseSpeed: number;
  readonly turnAgility: number;
  readonly boldness: number;
  /** Preferred depth tier index (0 = deep, 1 = mid, 2 = shallow) to keep layers distinct. */
  readonly depthTier: number;

  /** Pure follow-the-leader physical spine nodes in world space (0 = snout -> 11 = tail tip). */
  readonly baseSpine: THREE.Vector3[];
  /** Deformed spine nodes (baseSpine + perpendicular subcarangiform wave) shared with GPU uniforms. */
  readonly renderSpine: THREE.Vector3[];

  heading: number;
  /** Climb or dive speed, and drift from shoves & currents (world units/s), eased in and out. */
  climb: number;
  driftX: number;
  driftZ: number;
  /** Current pull toward the spot it holds station over (1/s). */
  hold: number;
  /** How hurried the koi moves: 0 calm .. 1 after food or frightened. Never switches, only eases. */
  hurry: number;
  /** 0 .. 1: how far the head is turned to its limit against a body that cannot follow. */
  neckStrain: number;
  /** How far each drawn joint is lifted clear of a stone under the swaying body. */
  readonly lift: Float32Array;
  /** Side each joint bends to (±1), so a joint folded right back unfolds one way only. */
  readonly bendSide: Float32Array;
  /** Drawn joints of the last frame (xyz) and their velocity: the body has inertia. */
  readonly shown: Float32Array;
  readonly shownVel: Float32Array;
  readonly aimed: Float32Array;
  angularVelocity: number;
  speed: number;
  targetDepth: number;
  state: KoiBehaviorState;
  targetPelletId: number | null;

  swimPhase: number;
  finRowPhase: number;
  burstTimer: number;
  burstActive: boolean;
  swimEffort: number;
  finFold: number;
  /** Smoothed mouth opening (0 closed .. 1 wide gulp) driving `uMouthOpen`. */
  mouthOpen: number;
  /** Smoothed head-up pitch (0 level .. 1 fully "looking up" with the mouth at the surface). */
  headPitch: number;
  /** Pellet held in this koi's suction during the `eat` state. */
  eatPellet: Pellet | null;
  /** Where the pellet floated when suction grabbed it (start of its path into the mouth). */
  readonly eatStart: THREE.Vector3;
  /** Seconds since the pellet was grabbed. */
  eatTimer: number;
  /** True once the pellet is inside the mouth and the koi is closing its mouth to swallow. */
  eatSwallowed: boolean;

  wanderAngle: number;
  wanderTimer: number;
  diveTimer: number;
  wakeCooldown: number;
  tailWakeSign: number;
  /** Remaining seconds of evasive startle dart after brushing the turbulent fountain plunge core. */
  fountainStartleTimer: number;
  /** Remaining seconds of curious cruising along the oxygen-rich fountain ripple fringe. */
  fountainInspectTimer: number;
  /** Cooldown before this koi chooses to investigate the fountain edge again. */
  fountainInspectCooldown: number;
  /** Tangential orbit direction (+1 / -1) when gliding along the fountain edge. */
  fountainInspectSign: number;
  /** Seconds left in the current rest (`rest` state). */
  restTimer: number;
  /** Seconds of swimming left before this koi may rest again. */
  restCooldown: number;
  /** Seconds until the next slow corrective tail stroke while hovering. */
  restStrokeTimer: number;
  /** Current tail-stroke pulse (1 at its start, fading to 0) while hovering. */
  restStroke: number;
  /** Smoothed head-down grazing pitch (0 level .. 1 fully tipped down). */
  headDip: number;
  /** Spot being grazed (`forage`), null otherwise. */
  forageSpot: ForageSpot | null;
  /** Seconds since setting off for the current spot. */
  forageTimer: number;
  /** True once the mouth is at the spot and the koi is grazing. */
  forageNibbling: boolean;
  /** Seconds of grazing left at this spot. */
  forageNibbleTimer: number;
  /** Seconds until the next peck, and the current peck pulse (1 at its start, fading to 0). */
  peckTimer: number;
  peck: number;
  /** Seconds of swimming left before this koi may forage again. */
  forageCooldown: number;
  /** Hiding spot the koi swims to (`shelter`) and then rests at (`rest`), null otherwise. */
  shelterSpot: ShelterSpot | null;
  shelterTimer: number;
  active: boolean;
}

/**
 * Manages the serene school of 6–10 streamlined Japanese Nishikigoi with:
 * - 12-joint follow-the-leader flexible spine kinematics (C-curves / S-curves on turns)
 * - Distinct 3D depth tiers, vertical collision avoidance, and dynamic depth-sorted renderOrder
 * - Realistic nose-first rising emergence out of deep murky olive water
 * - Energetic rushing wakes, oscillating tail vortex splashes, and multi-ring gulp disturbances
 */
export class KoiSystem {
  public readonly group = new THREE.Group();
  /** Other large swimmers (`PondFauna.swimmers`: xyz, radius 0 while on land) koi make room for. */
  public companions: readonly THREE.Vector4[] = [];
  private readonly sharedGeometry: THREE.BufferGeometry;
  private readonly shadows: KoiShadows;
  private readonly sharedScaleNormalMap: THREE.Texture;
  private readonly agents: KoiAgent[] = [];
  private readonly activePositions: Array<{ x: number; y: number; z: number; speed: number }> = [];
  private readonly positionPool: Array<{ x: number; y: number; z: number; speed: number }> = [];
  private readonly availablePellets: Pellet[] = [];
  private activeCount: number;
  private readonly sunOffset = new THREE.Vector2(-0.35, 0.35);

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpFrom = new THREE.Vector3();
  private readonly tmpWay = new THREE.Vector2();
  private readonly tmpPrevDir = new THREE.Vector3();
  private readonly tmpMouth = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly underwaterLightPositions: readonly THREE.Vector3[];
  private weatherDepthBias = 0;
  /** 0 (day) .. 1 (full night): koi rest more often, longer and deeper at night. */
  private nightFactor = 0;
  private readonly habitat: PondHabitat | null;
  private habitatVersion = -1;
  /** Reused nibble event (zero per-frame allocation). */
  private readonly nibbleEvent: ForageNibbleEvent = {
    kind: 'silt',
    x: 0,
    y: 0,
    z: 0,
    plantIndex: -1,
    strength: 0,
  };

  constructor(
    bounds: PondBounds,
    mood: MoodPreset,
    initialCount: number = POND_CONFIG.koi.defaultCount,
    underwaterLightPositions: readonly THREE.Vector3[] = [
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
    ],
    habitat: PondHabitat | null = null,
  ) {
    this.underwaterLightPositions = underwaterLightPositions;
    this.habitat = habitat;
    this.habitatVersion = habitat ? habitat.version : -1;
    this.sharedGeometry = createKoiGeometry();
    this.sharedScaleNormalMap = createKoiScaleNormalMap();

    this.activeCount = THREE.MathUtils.clamp(
      initialCount,
      POND_CONFIG.koi.minCount,
      POND_CONFIG.koi.maxCount,
    );

    this.updateSunShadowOffset(mood);

    for (let i = 0; i < POND_CONFIG.koi.maxCount; i++) {
      const variety = DEFAULT_KOI_ROSTER[i % DEFAULT_KOI_ROSTER.length];
      const agent = this.createAgent(i, variety, bounds, mood, i < this.activeCount);
      this.agents.push(agent);
      this.group.add(agent.mesh);
    }

    this.shadows = new KoiShadows(this.sunOffset);
    this.group.add(this.shadows.mesh);
  }

  public get count(): number {
    return this.activeCount;
  }

  public setCount(count: number): void {
    this.activeCount = THREE.MathUtils.clamp(
      Math.round(count),
      POND_CONFIG.koi.minCount,
      POND_CONFIG.koi.maxCount,
    );
    for (let i = 0; i < this.agents.length; i++) {
      const visible = i < this.activeCount;
      if (!visible && this.agents[i].active) {
        // Hidden mid-bite: drop the bite; update() frees the pellet it was holding.
        this.agents[i].state = 'cruise';
        this.agents[i].targetPelletId = null;
        this.agents[i].eatPellet = null;
        this.agents[i].headPitch = 0;
        this.leaveHabitatSpot(this.agents[i]);
      }
      this.agents[i].active = visible;
      this.agents[i].mesh.visible = visible;
    }
  }

  /**
   * The pond changed its size or shape (phone turned, bars shown or hidden): every koi keeps its
   * place on the screen, or turning the phone would leave the pond empty until they swam back.
   * Call after `PondHabitat.resize()`.
   */
  public resize(from: PondBounds, to: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    for (const koi of this.agents) {
      const middle = koi.baseSpine[4];
      const { u, v } = pondNormFromXZ(from, middle.x, middle.z);
      const place = pondXZFromNorm(to, u, v);
      this.moveBody(koi, place.x - middle.x, place.z - middle.z);
      if (this.touchesStone(koi, 0, 0, fountain)) this.moveClearOfStones(koi, to, fountain);
    }
  }

  /** The stones lie elsewhere after a resize: to the nearest place in view where the whole body fits. */
  private moveClearOfStones(koi: KoiAgent, bounds: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    const middle = koi.baseSpine[4];
    const step = POND_CONFIG.koi.openWater.cell;
    const directions = 16;
    for (let ring = 1; ring <= 30; ring++) {
      for (let d = 0; d < directions; d++) {
        const angle = (d / directions) * Math.PI * 2;
        const dx = Math.cos(angle) * ring * step;
        const dz = Math.sin(angle) * ring * step;
        const { u, v } = pondNormFromXZ(bounds, middle.x + dx, middle.z + dz);
        if (Math.abs(u) > 0.9 || Math.abs(v) > 0.9 || this.touchesStone(koi, dx, dz, fountain)) continue;
        this.moveBody(koi, dx, dz);
        return;
      }
    }
  }

  /** Shifts a koi with everything that remembers where its body was, so nothing swings after it. */
  private moveBody(koi: KoiAgent, dx: number, dz: number): void {
    for (let i = 0; i < SPINE_NODES; i++) {
      koi.baseSpine[i].x += dx;
      koi.baseSpine[i].z += dz;
      koi.renderSpine[i].x += dx;
      koi.renderSpine[i].z += dz;
      koi.shown[i * 3] += dx;
      koi.shown[i * 3 + 2] += dz;
      koi.aimed[i * 3] += dx;
      koi.aimed[i * 3 + 2] += dz;
    }
  }

  /** Whether any part of the body, moved by `dx, dz`, would lie in a boulder or the fountain's stones. */
  private touchesStone(koi: KoiAgent, dx: number, dz: number, fountain: Readonly<FountainDisturbance>): boolean {
    if (!this.habitat) return false;
    for (const p of koi.baseSpine) {
      const x = p.x + dx;
      const z = p.z + dz;
      if (this.habitat.shorelineGap(x, p.y, z) < 0) return true;
      if (Math.hypot(x - fountain.stoneCenterX, z - fountain.stoneCenterZ) < fountain.stoneRadius) return true;
    }
    return false;
  }

  /**
   * Safety net: a koi whose place or motion is no longer a number would be invisible for good, so
   * it is put back into the pond. Nothing should ever cause this; if it warns, look for the cause.
   */
  private reviveIfLost(koi: KoiAgent, bounds: PondBounds): void {
    const { baseSpine } = koi;
    let sum =
      koi.heading + koi.angularVelocity + koi.speed + koi.climb + koi.driftX + koi.driftZ + koi.hold + koi.hurry +
      koi.neckStrain + koi.swimPhase + koi.finRowPhase + koi.swimEffort + koi.finFold + koi.targetDepth +
      koi.headPitch + koi.headDip + koi.mouthOpen;
    for (let i = 0; i < SPINE_NODES; i++) {
      const drawn = koi.renderSpine[i];
      sum += baseSpine[i].x + baseSpine[i].y + baseSpine[i].z + drawn.x + drawn.y + drawn.z + koi.lift[i];
    }
    if (Number.isFinite(sum)) return;
    console.warn(`Koi ${koi.id} lost its place (${koi.state}): put back.`);
    this.leaveHabitatSpot(koi);
    koi.state = 'cruise';
    koi.targetPelletId = null;
    koi.eatPellet = null;
    koi.heading = this.layOutBody(koi.id, koi.segLength, bounds, baseSpine);
    for (let i = 0; i < SPINE_NODES; i++) koi.renderSpine[i].copy(baseSpine[i]);
    koi.shown.fill(NaN);
    koi.shownVel.fill(0);
    koi.lift.fill(0);
    koi.angularVelocity = koi.climb = koi.driftX = koi.driftZ = koi.hold = koi.hurry = koi.neckStrain = 0;
    koi.swimPhase = koi.finRowPhase = koi.finFold = koi.headPitch = koi.headDip = koi.mouthOpen = 0;
    koi.speed = koi.baseCruiseSpeed;
    koi.swimEffort = 0.5;
    koi.targetDepth = baseSpine[0].y;
  }

  /** Lays a koi's body out at its starting place, slightly curved; returns its heading. */
  private layOutBody(id: number, segLength: number, bounds: PondBounds, spine: readonly THREE.Vector3[]): number {
    const [tierMin, tierMax] = DEPTH_TIER_RANGES[startTier(id)];
    const y = THREE.MathUtils.lerp(tierMin, tierMax, ((id * 29) % 100) / 100);
    const angle = (id / POND_CONFIG.koi.maxCount) * Math.PI * 2 + 0.45;
    const radiusFrac = 0.22 + ((id * 53) % 100) / 100 * 0.48;
    const place = pondXZFromNorm(bounds, Math.cos(angle) * radiusFrac, Math.sin(angle) * radiusFrac);
    const heading = angle + Math.PI * 0.55;
    const curveSign = id % 2 === 0 ? 1 : -1;
    let bend = heading;
    for (const joint of spine) {
      joint.set(place.x, y, place.z);
      bend += curveSign * 0.055;
      place.x -= Math.sin(bend) * segLength;
      place.z -= Math.cos(bend) * segLength;
    }
    return heading;
  }

  /**
   * Active koi body positions for this frame. The returned array and its entries are reused
   * every call (zero per-frame allocation): read them during the frame, don't keep them.
   */
  public getActivePositions(): ReadonlyArray<{ x: number; y: number; z: number; speed: number }> {
    const out = this.activePositions;
    out.length = 0;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (!a.active) continue;
      const body = a.renderSpine[3];
      const slot = this.positionPool[i] ?? (this.positionPool[i] = { x: 0, y: 0, z: 0, speed: 0 });
      slot.x = body.x;
      slot.y = body.y;
      slot.z = body.z;
      slot.speed = a.speed;
      out.push(slot);
    }
    return out;
  }

  public update(
    deltaSeconds: number,
    elapsedTime: number,
    bounds: PondBounds,
    pellets: readonly Pellet[],
    consumePellet: (pelletId: number) => void,
    emitWake: (worldX: number, worldZ: number, radius: number, strength: number) => void,
    onGulp: (event: KoiGulpEvent) => void,
    fountain?: Readonly<FountainDisturbance>,
    onNibble?: (event: ForageNibbleEvent) => void,
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    const cfg = POND_CONFIG.koi;
    const habitat = this.habitat;

    // The habitat was re-laid (resize): spots were rebuilt, so koi using old ones swim on.
    if (habitat && habitat.version !== this.habitatVersion) {
      this.habitatVersion = habitat.version;
      for (const koi of this.agents) {
        if (koi.state === 'forage' || koi.state === 'shelter') koi.state = 'cruise';
        koi.forageSpot = null;
        koi.shelterSpot = null;
      }
    }

    // Release any pellet held by a koi that is no longer eating it (e.g. hidden by setCount).
    for (const p of pellets) {
      if (p.capturedBy === null) continue;
      const holder = this.agents[p.capturedBy];
      if (!holder || !holder.active || holder.eatPellet !== p) {
        p.capturedBy = null;
        p.swallow = 0;
      }
    }

    // Reused scratch list (zero per-frame allocation).
    const availablePellets = this.availablePellets;
    availablePellets.length = 0;
    for (let i = 0; i < pellets.length; i++) {
      const p = pellets[i];
      if (p.alive && p.landed && p.capturedBy === null) availablePellets.push(p);
    }
    const pelletClaimCount = new Map<number, number>();
    for (const a of this.agents) {
      if (a.active && a.targetPelletId !== null) {
        pelletClaimCount.set(a.targetPelletId, (pelletClaimCount.get(a.targetPelletId) ?? 0) + 1);
      }
    }

    for (const koi of this.agents) {
      if (!koi.active) continue;

      const snout = koi.baseSpine[0];
      const shoulder = koi.baseSpine[3];
      // Steering margins inside the visible trapezoid (PondHabitat.buildSpots() uses the same).
      const minZ = Math.min(-1.45, bounds.topZ * 0.80);
      const maxZ = Math.max(1.45, bounds.bottomZ * 0.80);
      const marginX = Math.max(1.05, pondHalfWidthAtZ(bounds, snout.z) * 0.80);
      if (koi.restCooldown > 0) koi.restCooldown = Math.max(0, koi.restCooldown - dt);
      if (koi.forageCooldown > 0) koi.forageCooldown = Math.max(0, koi.forageCooldown - dt);

      // =====================================================================
      // 1. Calm Meditative Feeding State Machine
      // =====================================================================
      let targetPellet: Pellet | null = null;
      if (koi.targetPelletId !== null) {
        targetPellet =
          availablePellets.find((p) => p.id === koi.targetPelletId && p.capturedBy === null) ?? null;
        if (!targetPellet) {
          koi.targetPelletId = null;
          if (koi.state === 'approach' || koi.state === 'feed') {
            koi.state = 'cruise';
          }
        }
      }

      if (koi.state === 'dive') {
        koi.diveTimer -= dt;
        if (koi.diveTimer <= 0) {
          koi.state = 'cruise';
        }
      }

      if (availablePellets.length > 0 && koi.state !== 'dive' && koi.state !== 'eat') {
        let bestPellet: Pellet | null = targetPellet;
        let bestScore = Infinity;

        if (bestPellet) {
          bestScore = Math.hypot(
            bestPellet.position.x - snout.x,
            bestPellet.position.z - snout.z,
          );
        }

        const senseRadius = cfg.senseRadius * (0.9 + koi.boldness * 0.35);
        for (const p of availablePellets) {
          if (p.capturedBy !== null) continue; // grabbed by another koi earlier this frame
          const dist = Math.hypot(p.position.x - snout.x, p.position.z - snout.z);
          if (dist > senseRadius) continue;
          const claims = pelletClaimCount.get(p.id) ?? 0;
          const score = dist + claims * 0.50 - (p.age < 1.2 ? 0.72 : 0);
          if (score < bestScore - 0.14) {
            bestScore = score;
            bestPellet = p;
          }
        }

        if (bestPellet) {
          if (koi.targetPelletId !== bestPellet.id) {
            if (koi.targetPelletId !== null) {
              pelletClaimCount.set(
                koi.targetPelletId,
                Math.max(0, (pelletClaimCount.get(koi.targetPelletId) ?? 1) - 1),
              );
            }
            koi.targetPelletId = bestPellet.id;
            pelletClaimCount.set(bestPellet.id, (pelletClaimCount.get(bestPellet.id) ?? 0) + 1);
          }
          targetPellet = bestPellet;
          const distToPellet = Math.hypot(
            targetPellet.position.x - snout.x,
            targetPellet.position.z - snout.z,
          );
          // Food beats grazing and hiding: leave the spot at once.
          if (koi.forageSpot || koi.shelterSpot) this.leaveHabitatSpot(koi);
          koi.state = distToPellet < 1.25 ? 'feed' : 'approach';
          // Feeding excitement: the koi keeps swimming a while before it settles again.
          koi.restCooldown = Math.max(
            koi.restCooldown,
            THREE.MathUtils.lerp(cfg.rest.postFeedCooldownMin, cfg.rest.postFeedCooldownMax, Math.random()),
          );
          koi.forageCooldown = Math.max(koi.forageCooldown, 6 + Math.random() * 8);
        }
      }

      // Rest ends when its time is up, near the pond edge, or in the fountain's disturbed water.
      if (koi.state === 'rest') {
        koi.restTimer -= dt;
        const nearEdge = Math.abs(snout.x) > marginX || snout.z < minZ || snout.z > maxZ;
        const inFountain =
          fountain !== undefined &&
          (koi.fountainStartleTimer > 0 ||
            Math.hypot(snout.x - fountain.impactX, snout.z - fountain.impactZ) <
              fountain.disturbanceRadius);
        // A koi hiding beside a stone may lie close to the pond wall.
        if (koi.restTimer <= 0 || (nearEdge && !koi.shelterSpot) || inFountain) this.endRest(koi);
      }
      const isResting = koi.state === 'rest';
      const sheltered = isResting ? koi.shelterSpot : null;
      const isGrazing = koi.state === 'forage' && koi.forageNibbling;
      const holdsStation = isResting || isGrazing;
      // Head-down grazing pitch, the stone being grazed or hidden beside (not steered around),
      // and the clearance the snout keeps above the floor.
      let dipTarget = 0;
      let ignoreRockId = -1;
      let snoutClearance: number = cfg.floorClearanceBody;
      // Station-keeping target for the snout (grazing / hiding), applied after the move.
      let holdX = 0;
      let holdZ = 0;
      let holdRate = 0;

      // =====================================================================
      // 2. Burst-and-Glide Rhythm, 3D Vertical Layering & Steering
      // =====================================================================
      koi.burstTimer -= dt;
      if (koi.burstTimer <= 0) {
        koi.burstActive = !koi.burstActive;
        koi.burstTimer = koi.burstActive
          ? 1.1 + Math.random() * 1.2
          : 1.6 + Math.random() * 2.4;
      }

      let desiredDirX = Math.sin(koi.heading);
      let desiredDirZ = Math.cos(koi.heading);
      let desiredSpeed = koi.baseCruiseSpeed * (koi.burstActive ? 1.18 : 0.72);
      let desiredEffort = koi.burstActive ? 0.82 : 0.34;
      const isRushing = (koi.state === 'approach' || koi.state === 'feed') && targetPellet !== null;
      const isEating = koi.state === 'eat';
      // Head-up "looking up" amount and how close to the meniscus the lips may rise.
      let pitchTarget = 0;
      let snoutCeiling: number = cfg.feedDepth;
      // Closing in on its own pellet: this koi has right of way to the surface (no ducking under).
      let closingOnFood = false;
      // Gentle breathing mouth motion while cruising; rhythmic suction gulps when closing on food.
      let mouthTarget = Math.pow(Math.max(0, Math.sin(elapsedTime * 1.25 + koi.id * 2.3)), 6) * 0.16;

      if (isEating) {
        // ---- Eating: hover at the surface, head tilted up, and suck the pellet into the open mouth.
        koi.eatTimer += dt;
        desiredSpeed = koi.baseCruiseSpeed * 0.16;
        desiredEffort = 0.3;
        pitchTarget = 1;
        snoutCeiling = cfg.eatSnoutY;
        koi.targetDepth = cfg.eatSnoutY;

        if (!koi.eatSwallowed) {
          mouthTarget = 1.0; // wide-open "O" facing up out of the water
          const t = Math.min(1, koi.eatTimer / cfg.suckDuration);
          const pellet = koi.eatPellet;
          this.computeMouthPosition(koi, this.tmpMouth);
          if (pellet && pellet.alive) {
            // Drawn steadily into the mouth, dipping past the lips as it disappears inside.
            const k = t * t * (3 - 2 * t);
            pellet.swallow = t;
            pellet.position.x = THREE.MathUtils.lerp(koi.eatStart.x, this.tmpMouth.x, k);
            pellet.position.z = THREE.MathUtils.lerp(koi.eatStart.z, this.tmpMouth.z, k);
            pellet.position.y = THREE.MathUtils.lerp(
              koi.eatStart.y,
              Math.min(this.tmpMouth.y, 0) - 0.03,
              t * t,
            );
          }

          if (t >= 1) {
            // Swallow: the pellet is inside; the mouth snaps shut with a gulp of air and water.
            if (pellet) consumePellet(pellet.id);
            koi.eatPellet = null;
            koi.eatSwallowed = true;
            const mx = this.tmpMouth.x;
            const mz = this.tmpMouth.z;
            onGulp({ x: mx, z: mz, intensity: 0.92 + koi.scale * 0.38 });

            // 1) Gulp suction ring right at the mouth
            emitWake(mx, mz, 0.024, -0.22 * koi.scale);
            // 2) Small raised collar just ahead of the lips
            emitWake(
              mx + Math.sin(koi.heading) * 0.1,
              mz + Math.cos(koi.heading) * 0.1,
              0.026,
              0.12 * koi.scale,
            );
            // 3) Tail flick as the koi readies to pivot away
            const tailNode = koi.renderSpine[9];
            emitWake(tailNode.x, tailNode.z, 0.024, -0.14 * koi.scale);
          }
        } else {
          // Mouth closing after the swallow, with a couple of soft chewing pulses.
          const since = koi.eatTimer - cfg.suckDuration;
          mouthTarget = Math.max(0, Math.sin(since * 22)) * 0.18 * (1 - since / cfg.swallowHold);
          if (since >= cfg.swallowHold) {
            koi.state = 'dive';
            koi.diveTimer = 1.6 + Math.random() * 1.8;
            koi.targetDepth = this.sampleTierDepth(koi.depthTier);
            koi.burstActive = true;
            koi.burstTimer = 1.0 + Math.random() * 0.6;
          }
        }
      } else if (isRushing && targetPellet) {
        const dx = targetPellet.position.x - snout.x;
        const dz = targetPellet.position.z - snout.z;
        const dist = Math.hypot(dx, dz) || 0.001;
        desiredDirX = dx / dist;
        desiredDirZ = dz / dist;

        closingOnFood = dist < 0.75;
        const nearFood = 1.0 - THREE.MathUtils.smoothstep(dist, 0.3, 1.2);
        const surfaceNear = THREE.MathUtils.clamp(1.0 + snout.y / 0.5, 0, 1);
        mouthTarget = Math.max(
          mouthTarget,
          nearFood * surfaceNear * (0.55 + 0.45 * Math.sin(elapsedTime * 10.5 + koi.id)),
        );
        // Mouth opens wide in the last moments before the bite.
        const finalReach = 1.0 - THREE.MathUtils.smoothstep(dist, 0.16, 0.45);
        mouthTarget = Math.max(mouthTarget, finalReach * surfaceNear * 0.95);
        // The head tilts up toward the pellet as the koi closes in under it.
        pitchTarget = nearFood * surfaceNear * 0.75;
        snoutCeiling = THREE.MathUtils.lerp(cfg.feedDepth, cfg.eatSnoutY, pitchTarget);

        // Rush in from afar, then slow down to line the mouth up under the pellet.
        const closeIn = THREE.MathUtils.smoothstep(dist, 0.3, 1.25);
        desiredSpeed =
          koi.baseCruiseSpeed *
          (koi.state === 'feed'
            ? THREE.MathUtils.lerp(0.5, cfg.pursuitSpeedMultiplier, closeIn)
            : cfg.pursuitSpeedMultiplier);
        desiredEffort = koi.state === 'feed' ? THREE.MathUtils.lerp(0.55, 1.05, closeIn) : 1.18;

        // Realistic progressive ascent: as the koi closes within ~2.6 units, its nose climbs steeply
        // toward the water surface so its bright head breaks through the olive murk first!
        const climbProgress = THREE.MathUtils.clamp(1.0 - (dist - 0.35) / 2.6, 0.15, 1.0);
        koi.targetDepth = THREE.MathUtils.lerp(-0.95, cfg.feedDepth, climbProgress);

        // Surface suction pulls floating pellets gently toward the koi's mouth right before the bite.
        if (dist < 0.56 && snout.y > -0.26) {
          targetPellet.velocity.x += ((snout.x - targetPellet.position.x) / dist) * 0.55 * dt;
          targetPellet.velocity.y += ((snout.z - targetPellet.position.z) / dist) * 0.55 * dt;
        }

        if (dist < cfg.captureDistance * koi.scale && snout.y > -0.11) {
          // Grab: suction takes hold of the pellet; it is drawn into the mouth over `suckDuration`.
          targetPellet.capturedBy = koi.id;
          targetPellet.swallow = 0;
          targetPellet.velocity.set(0, 0);
          koi.eatPellet = targetPellet;
          koi.eatStart.copy(targetPellet.position);
          koi.eatTimer = 0;
          koi.eatSwallowed = false;
          koi.targetPelletId = null;
          koi.state = 'eat';
          // Soft suction dimple around the pellet.
          emitWake(targetPellet.position.x, targetPellet.position.z, 0.022, -0.09 * koi.scale);
        }
      } else if (koi.state === 'forage' && koi.forageSpot) {
        // ---- Foraging: swim to the spot, tip head-down and graze with quick pecks.
        const fc = cfg.forage;
        const spot = koi.forageSpot;
        const sp = spot.position;
        koi.forageTimer += dt;
        const dx = sp.x - snout.x;
        const dz = sp.z - snout.z;
        const dist = Math.hypot(dx, dz) || 0.001;
        if (spot.kind === 'moss') ignoreRockId = spot.ownerId;
        snoutClearance = cfg.floorClearanceSnout;
        const near = 1 - THREE.MathUtils.smoothstep(dist, 0.25, 1.6);

        if (!koi.forageNibbling) {
          desiredDirX = dx / dist;
          desiredDirZ = dz / dist;
          const slow = THREE.MathUtils.smoothstep(dist, 0.12, 1.4);
          desiredSpeed = koi.baseCruiseSpeed * THREE.MathUtils.lerp(0.12, fc.approachSpeed, slow);
          desiredEffort = THREE.MathUtils.lerp(0.14, 0.5, slow);
          koi.targetDepth = THREE.MathUtils.lerp(sp.y + 0.32, sp.y, near);
          dipTarget = spot.headDip * near;
          if (dist < 0.4) {
            holdX = sp.x;
            holdZ = sp.z;
            holdRate = 1.2 * (1 - dist / 0.4);
          }
          if (dist < 0.16 && Math.abs(snout.y - sp.y) < 0.14) {
            koi.forageNibbling = true;
            koi.forageNibbleTimer = THREE.MathUtils.lerp(fc.nibbleMin, fc.nibbleMax, Math.random());
            koi.peckTimer = 0.15 + Math.random() * 0.3;
          } else if (koi.forageTimer > fc.approachTimeout) {
            this.endForage(koi);
          }
        } else {
          // Grazing: mouth held on the spot, quick pecks that dip the snout and open the mouth.
          koi.peck = Math.max(0, koi.peck - dt / fc.peckDuration);
          koi.peckTimer -= dt;
          if (koi.peckTimer <= 0) {
            koi.peck = 1;
            koi.peckTimer = THREE.MathUtils.lerp(fc.peckIntervalMin, fc.peckIntervalMax, Math.random());
            if (onNibble) {
              this.computeMouthPosition(koi, this.tmpMouth);
              const ev = this.nibbleEvent;
              ev.kind = spot.kind;
              ev.x = this.tmpMouth.x;
              ev.y = spot.kind === 'plant' ? this.tmpMouth.y : sp.y - fc.mouthClearance;
              ev.z = this.tmpMouth.z;
              ev.plantIndex = spot.kind === 'plant' ? spot.ownerId : -1;
              ev.strength = 0.6 + Math.random() * 0.4;
              onNibble(ev);
            }
          }
          const pk = Math.sin(Math.PI * koi.peck);
          desiredSpeed = 0.02;
          desiredEffort = cfg.rest.idleEffort + 0.12 + pk * 0.18;
          // It keeps facing the way it came: over the spot, "toward the spot" has no direction.
          koi.targetDepth = sp.y - pk * fc.peckDip;
          dipTarget = spot.headDip;
          mouthTarget = 0.22 + 0.62 * pk;
          holdX = sp.x;
          holdZ = sp.z;
          holdRate = 1.6;
          koi.forageNibbleTimer -= dt;
          if (koi.forageNibbleTimer <= 0) {
            const nextSpot = Math.random() < fc.moveOnChance ? this.pickForageSpot(koi, sp, fc.moveOnRadius, spot) : null;
            if (nextSpot) {
              this.claimForageSpot(koi, nextSpot);
            } else {
              this.endForage(koi);
            }
          }
        }
      } else if (koi.state === 'shelter' && koi.shelterSpot) {
        // ---- Heading for a hiding spot beside a stone or among the eelgrass.
        const sc = cfg.shelter;
        const spot = koi.shelterSpot;
        const sp = spot.position;
        koi.shelterTimer += dt;
        ignoreRockId = spot.rockId;
        const dx = sp.x - snout.x;
        const dz = sp.z - snout.z;
        const dist = Math.hypot(dx, dz) || 0.001;
        desiredDirX = dx / dist;
        desiredDirZ = dz / dist;
        const slow = THREE.MathUtils.smoothstep(dist, 0.2, 1.6);
        desiredSpeed = koi.baseCruiseSpeed * THREE.MathUtils.lerp(0.15, sc.approachSpeed, slow);
        desiredEffort = THREE.MathUtils.lerp(0.12, 0.45, slow);
        const near = 1 - THREE.MathUtils.smoothstep(dist, 0.3, 2.6);
        koi.targetDepth = THREE.MathUtils.lerp(koi.targetDepth, sp.y, Math.min(1, dt * (0.4 + near * 1.6)));
        if (dist < 0.28) {
          this.startRest(koi, snout.y);
          koi.targetDepth = sp.y;
        } else if (koi.shelterTimer > sc.approachTimeout) {
          this.leaveHabitatSpot(koi);
          koi.state = 'cruise';
        }
      } else if (isResting) {
        // ---- Resting: coast to a near stop and hover, holding station with sculling pectorals
        // and an occasional slow corrective tail stroke.
        const rc = cfg.rest;
        koi.restStroke = Math.max(0, koi.restStroke - dt / rc.tailStrokeDuration);
        koi.restStrokeTimer -= dt;
        if (koi.restStrokeTimer <= 0) {
          koi.restStroke = 1;
          koi.restStrokeTimer = rc.tailStrokeInterval * (0.5 + Math.random());
        }
        const stroke = Math.sin(Math.PI * koi.restStroke);
        desiredSpeed = rc.driftSpeed * (1 + stroke * 1.5);
        desiredEffort = rc.idleEffort + rc.strokeEffort * stroke;
        if (sheltered) {
          // Hiding: lie along the stone (or in the weeds), held gently in place.
          ignoreRockId = sheltered.rockId;
          desiredSpeed *= 0.4;
          holdX = sheltered.position.x;
          holdZ = sheltered.position.z;
          holdRate = cfg.shelter.holdRate;
          koi.targetDepth = sheltered.position.y;
        }
      } else {
        const settle =
          koi.state === 'cruise' &&
          !koi.burstActive &&
          koi.restCooldown <= 0 &&
          koi.fountainStartleTimer <= 0 &&
          koi.fountainInspectTimer <= 0
            ? this.canStartRest(koi, snout, marginX, minZ, maxZ, dt, fountain)
            : 'none';
        if (settle !== 'none') {
          // Often a koi goes to hide beside a stone or among the weeds rather than hover in the
          // open; near the edge it can only settle that way.
          const shelterChance = THREE.MathUtils.lerp(cfg.shelter.chanceDay, cfg.shelter.chanceNight, this.nightFactor);
          const spot =
            habitat && (settle === 'shelterOnly' || Math.random() < shelterChance)
              ? this.pickShelterSpot(koi, snout)
              : null;
          if (spot) {
            koi.state = 'shelter';
            koi.shelterSpot = spot;
            koi.shelterTimer = 0;
            spot.occupant = koi.id;
          } else if (settle === 'open') {
            this.startRest(koi, snout.y);
          }
        } else if (
          habitat &&
          koi.state === 'cruise' &&
          koi.forageCooldown <= 0 &&
          koi.fountainStartleTimer <= 0 &&
          koi.fountainInspectTimer <= 0 &&
          Math.random() <
            THREE.MathUtils.lerp(cfg.forage.chancePerSecondDay, cfg.forage.chancePerSecondNight, this.nightFactor) * dt
        ) {
          const spot = this.pickForageSpot(koi, snout, cfg.forage.searchRadius, null);
          if (spot) {
            koi.state = 'forage';
            this.claimForageSpot(koi, spot);
          } else {
            koi.forageCooldown = 4 + Math.random() * 4;
          }
        }
        koi.wanderTimer -= dt;
        if (koi.wanderTimer <= 0) {
          koi.wanderTimer = 2.6 + Math.random() * 4.2;
          koi.wanderAngle = (Math.random() - 0.5) * 1.35;
          if (koi.state === 'cruise') {
            koi.targetDepth = this.sampleTierDepth(koi.depthTier);
          }
        }
        const gentleAngle = koi.heading + koi.wanderAngle * 0.52;
        desiredDirX = Math.sin(gentleAngle);
        desiredDirZ = Math.cos(gentleAngle);
      }

      // 3D Inter-Koi Separation (both horizontal XZ avoidance AND vertical Y passing clearance!)
      // Prevents koi from ever looking like they swim flatly "through" each other.
      let sepX = 0;
      let sepZ = 0;
      let vertNudge = 0;
      let cohX = 0;
      let cohZ = 0;
      let neighbors = 0;
      let restShoveX = 0;
      let restShoveZ = 0;

      for (const other of this.agents) {
        if (!other.active || other.id === koi.id) continue;
        const otherBody = other.baseSpine[3];
        const dx = shoulder.x - otherBody.x;
        const dz = shoulder.z - otherBody.z;
        const distXZ = Math.hypot(dx, dz);
        const dy = shoulder.y - otherBody.y;
        const absDy = Math.abs(dy);

        // If two koi cross paths in XZ at similar depths, separate them both sideways AND vertically!
        if (distXZ < 1.25 && absDy < 0.46) {
          const overlap = (1.25 - distXZ) / 1.25;
          // Deterministic vertical tie-breaker (shallower or lower-tier fish yields smoothly below).
          const goAbove = dy > 0.02 || (absDy <= 0.02 && koi.depthTier > other.depthTier);
          if (isEating) {
            // Holding position at the surface while eating: others pass around it.
          } else if (holdsStation) {
            // A hovering or grazing koi barely shifts; passing koi do most of the avoiding.
            vertNudge += (goAbove ? 0.2 : -0.28) * overlap;
          } else if (!isRushing) {
            vertNudge += (goAbove ? 0.55 : -0.75) * overlap;
          } else if (!goAbove && !closingOnFood) {
            // Even while rushing, slightly duck under a higher fish if overlapping right on top.
            vertNudge -= 0.35 * overlap;
          }
        }

        // Only apply strong horizontal push when fish are close in BOTH XZ and depth (Y)!
        const minSpace = cfg.separationRadius * (koi.state === 'feed' ? 0.62 : 1.0);
        if (distXZ > 0.001 && distXZ < minSpace && absDy < 0.55) {
          const depthFactor = 1.0 - absDy / 0.55;
          const push = ((minSpace - distXZ) / minSpace) * (0.45 + 0.85 * depthFactor);
          sepX += (dx / distXZ) * push * 1.65;
          sepZ += (dz / distXZ) * push * 1.65;
        } else if (distXZ < 3.1 && absDy < 0.7 && koi.state === 'cruise') {
          cohX += Math.sin(other.heading);
          cohZ += Math.cos(other.heading);
          neighbors++;
        }
      }

      // Swimming terrapins: a gentle berth, sideways and in depth.
      for (const other of this.companions) {
        if (other.w <= 0) continue;
        const dx = shoulder.x - other.x;
        const dz = shoulder.z - other.z;
        const dist = Math.hypot(dx, dz);
        const dy = shoulder.y - other.y;
        const reach = other.w + POND_CONFIG.koi.companionRoom;
        if (!(dist > 1e-3 && dist < reach && Math.abs(dy) < 0.6)) continue;
        const near = (1 - dist / reach) * (1 - Math.abs(dy) / 0.6);
        sepX += (dx / dist) * near * 1.4;
        sepZ += (dz / dist) * near * 1.4;
        if (!isEating && !holdsStation) vertNudge += (dy > 0 ? 0.4 : -0.5) * near;
      }

      if (neighbors > 0 && koi.state === 'cruise') {
        desiredDirX += (cohX / neighbors) * 0.14;
        desiredDirZ += (cohZ / neighbors) * 0.14;
      }
      if (holdsStation) {
        // Nudged aside bodily by close neighbours rather than turning away.
        restShoveX = sepX * 0.12;
        restShoveZ = sepZ * 0.12;
      } else {
        desiredDirX += sepX;
        desiredDirZ += sepZ;
      }

      // =====================================================================
      // 2b. Corner Fountain Disturbance Reactions (Avoidance, Current, Startle & Curiosity)
      // =====================================================================
      let fountainDriftX = 0;
      let fountainDriftZ = 0;
      let fountainAgilityBoost = 1.0;

      if (koi.fountainStartleTimer > 0) koi.fountainStartleTimer = Math.max(0, koi.fountainStartleTimer - dt);
      if (koi.fountainInspectTimer > 0) koi.fountainInspectTimer = Math.max(0, koi.fountainInspectTimer - dt);
      if (koi.fountainInspectCooldown > 0) {
        koi.fountainInspectCooldown = Math.max(0, koi.fountainInspectCooldown - dt);
      }
      if (isRushing || isEating) {
        koi.fountainInspectTimer = 0;
      }

      if (fountain) {
        // 1) Keep clear of the corner stone bank at all depths (no rock clipping).
        const sdx = snout.x - fountain.stoneCenterX;
        const sdz = snout.z - fountain.stoneCenterZ;
        const sDist = Math.hypot(sdx, sdz);
        const stoneClearR = fountain.stoneRadius + 0.58;
        if (sDist < stoneClearR) {
          const nx = sDist > 0.001 ? sdx / sDist : fountain.flowDirX;
          const nz = sDist > 0.001 ? sdz / sDist : fountain.flowDirZ;
          const push = (1 - sDist / stoneClearR) * 3.4;
          desiredDirX += nx * push;
          desiredDirZ += nz * push;
          fountainAgilityBoost = Math.max(fountainAgilityBoost, 1.45);
        }

        // 2) Hydrodynamic outflow current, turbulence & behavioral reaction around the plunge zone.
        const fdx = snout.x - fountain.impactX;
        const fdz = snout.z - fountain.impactZ;
        const fDist = Math.hypot(fdx, fdz);
        const fNx = fDist > 0.01 ? fdx / fDist : fountain.flowDirX;
        const fNz = fDist > 0.01 ? fdz / fDist : fountain.flowDirZ;
        // Surface splash energy is strongest near y = 0 and softens gently with depth.
        const surfaceWeight = THREE.MathUtils.clamp(1.0 + snout.y / 1.55, 0.14, 1.0);

        if (fDist < fountain.disturbanceRadius) {
          const falloff = 1 - fDist / fountain.disturbanceRadius;
          const smooth = falloff * falloff;

          // Physical outward push from the plunging inflow current.
          const driftMag = 0.36 * smooth * surfaceWeight * fountain.flowIntensity;
          fountainDriftX = (fNx * 0.65 + fountain.flowDirX * 0.35) * driftMag;
          fountainDriftZ = (fNz * 0.65 + fountain.flowDirZ * 0.35) * driftMag;

          // Livelier tail bracing & gentle heading shimmer in disturbed water.
          desiredEffort += 0.34 * falloff * surfaceWeight;
          const buffet =
            Math.sin(elapsedTime * 6.8 + koi.id * 2.1) * 0.22 * falloff * surfaceWeight;
          desiredDirX += -fNz * buffet;
          desiredDirZ += fNx * buffet;
        }

        // 3) Shallow koi brushing the turbulent plunge core startle, duck deeper, and veer away.
        const coreShallow = THREE.MathUtils.smoothstep(snout.y, -1.0, -0.72);
        if (fDist < fountain.plungeRadius && coreShallow > 0 && !isEating) {
          const coreDepth = 1 - fDist / fountain.plungeRadius;
          if (!isRushing && koi.fountainStartleTimer <= 0 && coreDepth > 0.12 && snout.y > -0.86) {
            koi.fountainStartleTimer = 1.05 + Math.random() * 0.55;
            koi.fountainInspectTimer = 0;
            koi.fountainInspectCooldown = 6.0 + Math.random() * 5.0;
          }
          // Repel smoothly out of the crashing jet and duck beneath the aeration.
          // It grows from nothing at the rim: a koi hovering there must not be pushed on and off.
          const core = THREE.MathUtils.smoothstep(coreDepth, 0, 0.25) * coreShallow * surfaceWeight;
          const avoidGain = (isRushing ? 0.85 : 2.35) * (0.35 + coreDepth) * core;
          desiredDirX += (fNx * 0.72 + fountain.flowDirX * 0.28) * avoidGain;
          desiredDirZ += (fNz * 0.72 + fountain.flowDirZ * 0.28) * avoidGain;
          vertNudge -= (isRushing ? 0.35 : 0.95) * (0.4 + coreDepth) * core;
          fountainAgilityBoost = Math.max(fountainAgilityBoost, 1.55);
        }

        if (koi.fountainStartleTimer > 0 && !isRushing && !isEating) {
          // Brisk evasive tail burst away from the splash while dipping slightly deeper.
          const startleFrac = Math.min(1, koi.fountainStartleTimer / 1.1);
          desiredDirX += (fNx * 0.65 + fountain.flowDirX * 0.35) * 1.45 * startleFrac;
          desiredDirZ += (fNz * 0.65 + fountain.flowDirZ * 0.35) * 1.45 * startleFrac;
          desiredSpeed = Math.max(desiredSpeed, koi.baseCruiseSpeed * (1.15 + 0.52 * startleFrac));
          desiredEffort = Math.max(desiredEffort, 1.12);
          vertNudge -= 0.55 * startleFrac;
          fountainAgilityBoost = Math.max(fountainAgilityBoost, 1.65);
        } else if (koi.state === 'cruise' && !isRushing && !isEating) {
          // 4) Bold cruising koi occasionally glide to the oxygenated outer edge of the ripples
          //    to feel the aerated current before meandering serenely back into the pond.
          if (
            koi.fountainInspectTimer <= 0 &&
            koi.fountainInspectCooldown <= 0 &&
            koi.boldness > 0.52 &&
            fDist > fountain.plungeRadius + 0.25 &&
            fDist < 3.6 &&
            Math.random() < dt * 0.22
          ) {
            koi.fountainInspectTimer = 3.2 + Math.random() * 2.2;
            koi.fountainInspectCooldown = 10.5 + Math.random() * 9.0;
            koi.fountainInspectSign = Math.random() < 0.5 ? 1 : -1;
          }

          if (koi.fountainInspectTimer > 0) {
            const preferredR = fountain.plungeRadius + 0.62;
            const radialErr = fDist - preferredR;
            // Tangential glide along the sunlit aerated ring while staying respectfully outside the plunge.
            const tanX = -fNz * koi.fountainInspectSign;
            const tanZ = fNx * koi.fountainInspectSign;
            desiredDirX = tanX * 0.85 - fNx * THREE.MathUtils.clamp(radialErr * 0.9, -0.75, 0.85);
            desiredDirZ = tanZ * 0.85 - fNz * THREE.MathUtils.clamp(radialErr * 0.9, -0.75, 0.85);
            desiredSpeed = koi.baseCruiseSpeed * 0.92;
            desiredEffort = Math.max(desiredEffort, 0.62);
            // Gently rise toward mid-shallow sunlit depth to inspect the bubbles.
            koi.targetDepth = THREE.MathUtils.lerp(koi.targetDepth, -0.62 - (1 - koi.boldness) * 0.35, dt * 1.4);
          }
        }
      }

      // =====================================================================
      // 2c. Stones on the floor: steer around any stone reaching up to this koi's depth
      //     (or rise over a low one); the stone being grazed or hidden beside is exempt.
      // =====================================================================
      if (habitat && !holdsStation && !isEating) {
        const look = cfg.rockLookAhead * koi.scale;
        const aheadX = snout.x + Math.sin(koi.heading) * look;
        const aheadZ = snout.z + Math.cos(koi.heading) * look;
        const fwdX = Math.sin(koi.heading);
        const fwdZ = Math.cos(koi.heading);
        for (const inst of habitat.rocks) {
          const rock = inst.rock;
          if (rock.id === ignoreRockId || rock.kind === 'cobble') continue;
          if (rock.topY < snout.y - 0.18) continue;
          // Boulders standing out of the water: a feeding koi may nose right up to the rim.
          const emergent = rock.kind === 'shoreline';
          const clear =
            PondHabitat.radiusAt(inst, snout.y) +
            cfg.rockClearance * koi.scale * (emergent && isRushing ? 0.3 : 1);
          for (let k = 0; k < 2; k++) {
            const px = k === 0 ? snout.x : aheadX;
            const pz = k === 0 ? snout.z : aheadZ;
            const rdx = px - rock.x;
            const rdz = pz - rock.z;
            const d = Math.hypot(rdx, rdz);
            if (d >= clear || d < 0.001) continue;
            const nx = rdx / d;
            const nz = rdz / d;
            const push = (1 - d / clear) * (k === 0 ? 2.6 : 1.6);
            // Slide round the side the koi is already heading for.
            const side = -nz * fwdX + nx * fwdZ >= 0 ? 1 : -1;
            desiredDirX += (nx + -nz * side * 0.8) * push;
            desiredDirZ += (nz + nx * side * 0.8) * push;
            // A stone only a little higher than the koi: lift over it instead.
            if (!emergent && rock.topY - snout.y < 0.35) vertNudge += 0.7 * (1 - d / clear);
            fountainAgilityBoost = Math.max(fountainAgilityBoost, 1.35);
          }
        }
      }

      // Back to open water by the way round the stones: straight for the middle of the pond, a koi
      // behind a boulder would stay wedged there. One that is after something beside a stone may go
      // as far in as that lies.
      let wayBack = 0;
      let backOutX = 0;
      let backOutZ = 0;
      if (habitat && !holdsStation && !isEating) {
        const goal = targetPellet?.position ?? koi.forageSpot?.position ?? koi.shelterSpot?.position;
        const { openWater } = habitat;
        const ow = cfg.openWater;
        const goalAway = goal ? Math.min(openWater.distanceAt(goal.x, goal.z), ow.goalAwayMax) : 0;
        const away = openWater.distanceAt(snout.x, snout.z) - goalAway;
        wayBack = THREE.MathUtils.smoothstep(away, ow.pullFrom, ow.pullFull);
        if (wayBack > 0) {
          const way = openWater.wayFrom(snout.x, snout.z, this.tmpWay);
          const pull = wayBack * (ow.pull + away);
          desiredDirX += way.x * pull;
          desiredDirZ += way.y * pull;
          // Swimming the wrong way it brakes to turn, instead of pressing on into the stones.
          const facing = Math.sin(koi.heading) * way.x + Math.cos(koi.heading) * way.y;
          const wrongWay = wayBack * THREE.MathUtils.smoothstep(-facing, -0.2, 0.6);
          desiredSpeed *= THREE.MathUtils.lerp(1, ow.turnBackSpeed, wrongWay);
          // No room to turn round: it stops and rows itself out backwards.
          const backOut = wrongWay * koi.neckStrain;
          desiredSpeed *= 1 - backOut;
          backOutX = way.x * ow.backOutSpeed * backOut;
          backOutZ = way.y * ow.backOutSpeed * backOut;
        }
      }
      if (!holdsStation && Math.abs(snout.x) > marginX) {
        const overflow = (Math.abs(snout.x) - marginX) * 1.75;
        desiredDirX -= Math.sign(snout.x) * (1.1 + overflow) * (1 - wayBack);
      }
      if (!holdsStation && (snout.z < minZ || snout.z > maxZ)) {
        const overflow = (snout.z < minZ ? minZ - snout.z : snout.z - maxZ) * 1.75;
        desiredDirZ -= Math.sign(snout.z) * (1.1 + overflow) * (1 - wayBack);
      }

      if (sheltered) {
        // Hiding: settle along the stone / weeds.
        desiredDirX = Math.sin(sheltered.heading);
        desiredDirZ = Math.cos(sheltered.heading);
      } else if (isEating || isResting) {
        // Hold the heading steady while the pellet is drawn in (no darting or circling mid-bite),
        // or while hovering at rest.
        desiredDirX = Math.sin(koi.heading);
        desiredDirZ = Math.cos(koi.heading);
      }

      // =====================================================================
      // 3. Heading Inertia, Progressive Rising Ascent & 12-Joint Spine Chain
      // =====================================================================
      const targetHeading = Math.atan2(desiredDirX, desiredDirZ);
      let angleDiff = targetHeading - koi.heading;
      while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
      while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

      const mc = cfg.motion;
      const hurryGoal = isRushing || isEating ? 1 : Math.min(1, koi.fountainStartleTimer / 1.1);
      koi.hurry += (hurryGoal - koi.hurry) * Math.min(1, dt * (hurryGoal > koi.hurry ? mc.hurryRise : mc.hurryFall));
      const { hurry } = koi;
      // Turning takes swimming: a koi hanging still can only swing round slowly.
      const steerage = THREE.MathUtils.lerp(
        mc.hoverTurnShare,
        1,
        THREE.MathUtils.smoothstep(koi.speed, 0, mc.hoverTurnFullSpeed),
      );
      const fullTurnRate = koi.turnAgility * (isRushing ? 1.95 : 1.15) * fountainAgilityBoost;
      const maxTurnRate = THREE.MathUtils.lerp(Math.min(fullTurnRate * steerage, mc.calmTurnMax), fullTurnRate, hurry);
      const desiredAngVel = THREE.MathUtils.clamp(angleDiff * 2.7, -maxTurnRate, maxTurnRate);
      koi.angularVelocity = THREE.MathUtils.lerp(
        koi.angularVelocity,
        desiredAngVel,
        Math.min(1, dt * 5.2),
      );
      // The neck only bends so far: with its body held by a stone, a koi cannot turn its head on.
      const neck = koi.baseSpine[1];
      let neckBend = koi.heading - Math.atan2(snout.x - neck.x, snout.z - neck.z);
      neckBend = Math.atan2(Math.sin(neckBend), Math.cos(neckBend));
      const strain = THREE.MathUtils.smoothstep(Math.abs(neckBend), mc.neckBendFree, mc.neckBendMax);
      if (neckBend * koi.angularVelocity > 0) koi.angularVelocity *= 1 - strain;
      koi.neckStrain += (strain - koi.neckStrain) * Math.min(1, dt * 3);
      koi.heading += koi.angularVelocity * dt;

      const turnEffortBoost = Math.min(0.45, Math.abs(koi.angularVelocity) * 0.35);
      koi.swimEffort = THREE.MathUtils.lerp(
        koi.swimEffort,
        Math.min(1.35, desiredEffort + turnEffortBoost),
        Math.min(1, dt * 3.2),
      );
      // A settling koi coasts gently to a stop instead of braking.
      const speedRate = isResting
        ? cfg.rest.settleRate
        : koi.state === 'cruise'
          ? THREE.MathUtils.lerp(mc.cruiseSpeedRate, 2.4, hurry)
          : 2.4;
      koi.speed = THREE.MathUtils.lerp(koi.speed, desiredSpeed, Math.min(1, dt * speedRate));

      // Compute effective depth target including 3D vertical passing separation. Koi keep
      // clear of the floor and of stones beneath them; grazing koi bring their lips right down.
      const floorUnder = habitat ? habitat.floorHeightAt(snout.x, snout.z) : -bounds.bedDepth;
      const isForaging = koi.state === 'forage' || sheltered !== null || koi.state === 'shelter';
      const floorLimit = isForaging
        ? floorUnder + snoutClearance
        : Math.max(-bounds.bedDepth + 0.38, floorUnder + 0.3);
      const effectiveTargetY = THREE.MathUtils.clamp(
        koi.targetDepth + vertNudge * 0.45,
        Math.min(floorLimit, snoutCeiling),
        snoutCeiling,
      );

      // Head rises decisively when rushing for food, creating an unmistakable nose-first
      // emergence out of the murky dark-olive water!
      const depthLerp =
        isEating
          ? 3.2
          : isRushing
            ? 2.6
            : koi.fountainStartleTimer > 0
              ? 2.1
              : koi.state === 'forage'
                ? 2.2
                : koi.state === 'shelter'
                  ? 1.0
                  : koi.state === 'dive'
                ? 1.15
                : isResting
                  ? cfg.rest.depthRate
                  : 0.72;
      koi.headPitch = THREE.MathUtils.lerp(
        koi.headPitch,
        pitchTarget,
        Math.min(1, dt * (pitchTarget > koi.headPitch ? 5.0 : 2.2)),
      );
      this.tmpFrom.copy(snout);
      const ease = Math.min(1, dt * mc.settleEase);
      koi.driftX += (fountainDriftX + restShoveX + backOutX - koi.driftX) * ease;
      koi.driftZ += (fountainDriftZ + restShoveZ + backOutZ - koi.driftZ) * ease;
      snout.x += (Math.sin(koi.heading) * koi.speed + koi.driftX) * dt;
      snout.z += (Math.cos(koi.heading) * koi.speed + koi.driftZ) * dt;
      // Climbs and dives build up and level off; only food makes a koi hurry.
      const wantedClimb = (effectiveTargetY - snout.y) * depthLerp;
      const climb = THREE.MathUtils.lerp(
        THREE.MathUtils.clamp(wantedClimb, -mc.depthSpeedMax, mc.depthSpeedMax),
        wantedClimb,
        hurry,
      );
      koi.climb += (climb - koi.climb) * Math.min(1, dt * THREE.MathUtils.lerp(mc.depthEase, 14, hurry));
      snout.y = Math.min(snout.y + koi.climb * dt, Math.max(snoutCeiling, snout.y));
      koi.headDip = THREE.MathUtils.lerp(koi.headDip, dipTarget, Math.min(1, dt * (dipTarget > koi.headDip ? 2.6 : 2.0)));

      // Grazing / hiding koi hold station over their spot.
      koi.hold = holdRate > 0 ? koi.hold + (holdRate - koi.hold) * ease : 0;
      if (holdRate > 0) {
        const k = Math.min(1, dt * koi.hold);
        snout.x += (holdX - snout.x) * k;
        snout.z += (holdZ - snout.z) * k;
      }
      // Never inside a stone or the floor.
      if (habitat) {
        const minY = habitat.floorHeightAt(snout.x, snout.z) + snoutClearance;
        if (snout.y < minY) {
          snout.y = Math.min(minY, snout.y + mc.liftRate * dt);
          koi.climb = Math.max(koi.climb, 0);
        }
      }

      snout.z = THREE.MathUtils.clamp(snout.z, bounds.topZ - 1.5, bounds.bottomZ + 1.5);
      const hardX = pondHalfWidthAtZ(bounds, snout.z) + 1.5;
      snout.x = THREE.MathUtils.clamp(snout.x, -hardX, hardX);
      if (habitat) {
        // It never pokes into a boulder or the fountain's stones: it brakes and slides along them.
        const cushion = 1 - Math.exp(-dt * mc.stoneCushion);
        const clearance = cfg.boulderClearanceSnout * koi.scale;
        habitat.slideAlongShoreline(this.tmpFrom, snout, clearance, cushion, clearance);
        // Pushed aside by a stone, the head gives way at a swimming pace (climbs are not limited).
        const asideX = snout.x - this.tmpFrom.x;
        const asideZ = snout.z - this.tmpFrom.z;
        const pace = mc.headSpeedSlack + koi.speed * 1.35 + hurry * 1.8;
        const haste = Math.hypot(asideX, asideZ) / (pace * dt);
        if (haste > 1) {
          snout.x = this.tmpFrom.x + asideX / haste;
          snout.z = this.tmpFrom.z + asideZ / haste;
        }
      }

      this.solveFlexibleSpineChain(koi, dt, isRushing);

      // =====================================================================
      // 4. Subcarangiform Swimming Wave, Dynamic Fin Folding & Depth Sorting
      // =====================================================================
      const tailFreq = 2.1 + koi.speed * 3.2 + koi.swimEffort * 1.5;
      koi.swimPhase += tailFreq * dt;
      koi.finRowPhase += (1.9 + (1.2 - Math.min(koi.speed, 1.2)) * 1.1) * dt;

      const speedNorm = THREE.MathUtils.clamp((koi.speed - 0.45) / 0.95, 0, 1);
      // Pectorals flare out as brakes while the koi hangs at the surface to eat.
      // Pectorals flare out and scull to hold station while hovering at rest.
      const targetFold = isEating
        ? -0.12
        : isResting
          ? -0.08
          : THREE.MathUtils.clamp(
            speedNorm * 0.95 - Math.abs(koi.angularVelocity) * 0.25,
            -0.12,
            1.0,
          );
      koi.finFold = THREE.MathUtils.lerp(koi.finFold, targetFold, Math.min(1, dt * 3.8));

      this.applySwimmingUndulation(koi, dt);
      this.applyBodyInertia(koi, dt);
      // Before anything else reads this koi: lily pads, fish and terrapins would be lost with it.
      this.reviveIfLost(koi, bounds);

      // Dynamic back-to-front depth renderOrder so shallower koi ALWAYS layer cleanly over deeper koi!
      const avgY = (koi.renderSpine[1].y + koi.renderSpine[4].y + koi.renderSpine[7].y) / 3;
      koi.mesh.renderOrder = 20 + Math.round((avgY + 3.0) * 100);

      const u = koi.material.uniforms;
      u.uTime.value = elapsedTime;
      u.uFinFold.value = koi.finFold;
      u.uFinRowPhase.value = koi.finRowPhase;
      u.uTailFlutterPhase.value = koi.swimPhase;

      const mouthRate = mouthTarget > koi.mouthOpen ? 14 : isEating ? 18 : 6;
      koi.mouthOpen = THREE.MathUtils.lerp(koi.mouthOpen, mouthTarget, Math.min(1, dt * mouthRate));
      u.uMouthOpen.value = koi.mouthOpen;

      // =====================================================================
      // 5. Crisp, Lively Water Surface Disturbance When Rushing & Feeding
      // =====================================================================
      koi.wakeCooldown -= dt;
      if (koi.wakeCooldown <= 0) {
        const crown = koi.renderSpine[1];
        const tail = koi.renderSpine[9];

        const wakeDepth = cfg.surfaceWakeDepth;
        if (snout.y > -wakeDepth) {
          // Back at or breaking the surface: crisp thin V-wake bow wave + alternating tail ripples.
          // Deeper koi leave the surface still (no ripples without a visible cause).
          const proximity = THREE.MathUtils.clamp(1.0 - Math.abs(snout.y) / wakeDepth, 0.15, 1.0);
          const rushBoost = isRushing ? 1.55 : 0.72;
          const speedFactor = Math.min(koi.speed, 1.45);

          emitWake(
            crown.x,
            crown.z,
            isRushing ? 0.020 : 0.018,
            0.046 * proximity * rushBoost * speedFactor,
          );
          koi.tailWakeSign *= -1;
          emitWake(
            tail.x,
            tail.z,
            isRushing ? 0.022 : 0.018,
            koi.tailWakeSign * 0.054 * proximity * rushBoost * koi.swimEffort,
          );

          koi.wakeCooldown = isRushing ? 0.068 : 0.11;
        } else {
          koi.wakeCooldown = 0.15;
        }
      }
    }
    // Active koi always come first.
    this.shadows.update(this.agents, this.activeCount, bounds);
  }

  public setLightningFlash(flash: number): void {
    for (const koi of this.agents) {
      koi.material.uniforms.uLightningFlash.value = flash;
    }
  }

  private static readonly TMP_SUN_COLOR = new THREE.Color();
  private static readonly TMP_DEEP_COLOR = new THREE.Color();
  private static readonly TMP_SHALLOW_COLOR = new THREE.Color();
  private static readonly TMP_UNDER_COLOR = new THREE.Color();
  private static readonly TMP_SUN_DIR = new THREE.Vector3();

  public applyMood(mood: MoodPreset, lerpFactor = 1): void {
    this.updateSunShadowOffset(mood, lerpFactor);
    const sunColor = KoiSystem.TMP_SUN_COLOR.setHex(mood.sunColor);
    const sunDir = KoiSystem.TMP_SUN_DIR.set(...mood.sunDirection).normalize();
    const deepColor = KoiSystem.TMP_DEEP_COLOR.setHex(mood.waterDeepColor);
    const shallowColor = KoiSystem.TMP_SHALLOW_COLOR.setHex(mood.waterShallowColor);
    const hasAtm = 'underwaterLightIntensity' in mood;
    const atm = hasAtm ? (mood as import('../types/pond').AtmosphereState) : null;
    const underColor = atm ? KoiSystem.TMP_UNDER_COLOR.setHex(atm.underwaterLightColor) : null;

    if (atm) {
      this.weatherDepthBias = THREE.MathUtils.lerp(
        this.weatherDepthBias,
        atm.koiDepthBias,
        lerpFactor,
      );
      this.nightFactor = THREE.MathUtils.lerp(this.nightFactor, atm.nightFactor, lerpFactor);
    }
    // Dark shadows under a bright sun, fading with cloud and nightfall.
    const shadowStrength = atm
      ? THREE.MathUtils.clamp(atm.directLightStrength, 0.15, 1) *
        (1 - atm.cloudCover * 0.55) *
        (1 - atm.nightFactor * 0.65)
      : 1;

    for (const koi of this.agents) {
      const u = koi.material.uniforms;
      (u.uSunColor.value as THREE.Color).lerp(sunColor, lerpFactor);
      (u.uSunDir.value as THREE.Vector3).lerp(sunDir, lerpFactor).normalize();
      (u.uWaterDeepColor.value as THREE.Color).lerp(deepColor, lerpFactor);
      (u.uWaterShallowColor.value as THREE.Color).lerp(shallowColor, lerpFactor);
      u.uCausticStrength.value = THREE.MathUtils.lerp(
        u.uCausticStrength.value as number,
        mood.causticStrength,
        lerpFactor,
      );
      u.uExposure.value = THREE.MathUtils.lerp(
        u.uExposure.value as number,
        mood.exposure,
        lerpFactor,
      );

      if (atm && underColor) {
        u.uUnderwaterLightIntensity.value = THREE.MathUtils.lerp(
          u.uUnderwaterLightIntensity.value as number,
          atm.underwaterLightIntensity,
          lerpFactor,
        );
        (u.uUnderwaterLightColor.value as THREE.Color).lerp(underColor, lerpFactor);
      }
    }
    this.shadows.setStrength(shadowStrength, lerpFactor);
  }

  public dispose(): void {
    this.sharedGeometry.dispose();
    this.shadows.dispose();
    this.sharedScaleNormalMap.dispose();
    for (const koi of this.agents) {
      koi.texture.dispose();
      koi.material.dispose();
    }
  }

  /**
   * Solves the distance-constrained follow-the-leader spine chain (`baseSpine[1..11]`).
   * Vertical Y trails gradually behind the head so rising koi visually pitch nose-up
   * with their bright forehead emerging first while their tail trails down into deep olive murk!
   * While feeding, `koi.headPitch` bends the front segments steeply up (`eatPitch`) so the koi
   * "looks up" with its open mouth facing out of the water. Segments keep their 3D length, so a
   * pitched head is foreshortened from above.
   */
  private solveFlexibleSpineChain(koi: KoiAgent, dt: number, isRushing: boolean): void {
    const nodes = koi.baseSpine;
    const segLen = koi.segLength;

    const headBackX = -Math.sin(koi.heading);
    const headBackZ = -Math.cos(koi.heading);
    const motion = POND_CONFIG.koi.motion;
    const maxLift = motion.liftRate * dt;
    const cushion = 1 - Math.exp(-dt * motion.stoneCushion);
    const maxMove = (motion.jointSpeedMin + koi.speed * motion.jointSpeedSwim + koi.hurry * 1.8) * dt;

    for (let i = 1; i < SPINE_NODES; i++) {
      const prev = nodes[i - 1];
      const curr = nodes[i];

      this.tmpFrom.copy(curr);
      this.tmpDir.subVectors(curr, prev);
      const dist = this.tmpDir.length();
      if (dist < 0.0001) {
        this.tmpDir.set(headBackX, 0, headBackZ);
      } else {
        this.tmpDir.divideScalar(dist);
      }

      if (i === 1) {
        this.tmpPrevDir.set(headBackX, 0, headBackZ);
      } else {
        this.tmpPrevDir.subVectors(prev, nodes[i - 2]);
        const pLen = this.tmpPrevDir.length();
        if (pLen > 0.0001) this.tmpPrevDir.divideScalar(pLen);
        else this.tmpPrevDir.set(headBackX, 0, headBackZ);
      }

      const stiffRate = i === 1 ? 8.5 : i === 2 ? 3.8 : i <= 6 ? 1.45 : 0.75;
      const relax = Math.min(0.65, dt * stiffRate);
      this.tmpDir.lerp(this.tmpPrevDir, relax).normalize();

      const maxBendRad = i === 1 ? 0.16 : i === 2 ? 0.24 : i <= 7 ? 0.34 : 0.42;
      const prevAngle = Math.atan2(this.tmpPrevDir.x, this.tmpPrevDir.z);
      const currAngle = Math.atan2(this.tmpDir.x, this.tmpDir.z);
      let delta = currAngle - prevAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      if (Math.abs(delta) < 2) koi.bendSide[i] = Math.sign(delta) || 1;

      if (Math.abs(delta) > maxBendRad) {
        // Bent too far (a tight turn, or the tail held back by a boulder): it straightens like a
        // muscle, not at once, or a tail let go of by a stone would whip round.
        const fold = koi.bendSide[i] * delta;
        const bend = fold < 0 ? fold + Math.PI * 2 : fold;
        const straighten = Math.exp(-dt * (i <= 2 ? motion.bendRecoverHead : motion.bendRecoverBody));
        const clampedAngle = prevAngle + koi.bendSide[i] * (maxBendRad + (bend - maxBendRad) * straighten);
        const horizLen = Math.hypot(this.tmpDir.x, this.tmpDir.z) || 1;
        this.tmpDir.x = Math.sin(clampedAngle) * horizLen;
        this.tmpDir.z = Math.cos(clampedAngle) * horizLen;
        this.tmpDir.normalize();
      }

      // Gradual vertical trail along spine: nose leads climbs and dives cleanly,
      // making the rising transition from murky depth to bright surface visually unmistakable!
      const yFollowRate = isRushing ? 3.2 : 2.3;
      const trailedY = THREE.MathUtils.lerp(curr.y, prev.y, Math.min(1, dt * yFollowRate));
      // Keep consecutive joint vertical drop anatomically natural (~max 28° climb angle).
      let newY = THREE.MathUtils.clamp(trailedY, prev.y - segLen * 0.45, prev.y + segLen * 0.35);
      if (koi.headPitch > 0.001 && i - 1 < EAT_PITCH.length) {
        const pitchedY = prev.y - Math.sin(EAT_PITCH[i - 1]) * segLen;
        newY = THREE.MathUtils.lerp(newY, pitchedY, koi.headPitch);
      }
      // Grazing: head tipped down, the body and tail riding up behind it.
      if (koi.headDip > 0.001 && i - 1 < GRAZE_PITCH.length) {
        const dippedY = prev.y + Math.sin(GRAZE_PITCH[i - 1]) * segLen;
        newY = THREE.MathUtils.lerp(newY, dippedY, koi.headDip);
      }
      const flat = Math.hypot(this.tmpDir.x, this.tmpDir.z) || 1;
      // Keep every joint above the floor and any stone beneath it.
      let floorY = -POND_CONFIG.bedDepth + 0.25;
      if (this.habitat) {
        const fx = prev.x + (this.tmpDir.x / flat) * segLen;
        const fz = prev.z + (this.tmpDir.z / flat) * segLen;
        floorY =
          this.habitat.floorHeightAt(fx, fz) +
          (i <= 2 ? POND_CONFIG.koi.floorClearanceSnout + 0.03 : POND_CONFIG.koi.floorClearanceBody) * koi.scale;
        // Stone rims are steps: the body is lifted over them, not snapped.
        floorY = Math.min(floorY, Math.max(curr.y + maxLift, newY));
      }
      newY = THREE.MathUtils.clamp(newY, floorY, -0.04);

      const dy = newY - prev.y;
      const horiz = Math.sqrt(Math.max(segLen * segLen - dy * dy, segLen * segLen * 0.09));

      curr.set(
        prev.x + (this.tmpDir.x / flat) * horiz,
        newY,
        prev.z + (this.tmpDir.z / flat) * horiz,
      );
      // Re-check at the joint's final spot (a steep joint lands short of the estimate).
      if (this.habitat) {
        const clear = (i <= 2 ? POND_CONFIG.koi.floorClearanceSnout + 0.03 : POND_CONFIG.koi.floorClearanceBody) * koi.scale;
        const minY = this.habitat.floorHeightAt(curr.x, curr.z) + clear;
        if (curr.y < minY) curr.y = Math.min(minY, Math.max(curr.y, this.tmpFrom.y + maxLift));
        this.habitat.slideAlongShoreline(this.tmpFrom, curr, POND_CONFIG.koi.boulderClearanceBody * koi.scale, cushion);
        // Held back behind a boulder: rather brush past it than stretch.
        this.tmpDir.subVectors(curr, prev);
        const stretch = this.tmpDir.length() / (segLen * motion.spineStretchMax);
        if (stretch > 1) curr.copy(prev).addScaledVector(this.tmpDir, 1 / stretch);
      }
      // A part of the body let go by a boulder swings back; it does not snap back.
      this.tmpDir.subVectors(curr, this.tmpFrom);
      const haste = this.tmpDir.length() / maxMove;
      if (haste > 1) curr.copy(this.tmpFrom).addScaledVector(this.tmpDir, 1 / haste);
    }
  }

  private applySwimmingUndulation(koi: KoiAgent, dt: number): void {
    const base = koi.baseSpine;
    const render = koi.renderSpine;

    for (let i = 0; i < SPINE_NODES; i++) {
      const s = i / (SPINE_NODES - 1);

      let tx: number;
      let tz: number;
      if (i === 0) {
        tx = base[1].x - base[0].x;
        tz = base[1].z - base[0].z;
      } else if (i === SPINE_NODES - 1) {
        tx = base[i].x - base[i - 1].x;
        tz = base[i].z - base[i - 1].z;
      } else {
        tx = base[i + 1].x - base[i - 1].x;
        tz = base[i + 1].z - base[i - 1].z;
      }
      const tLen = Math.hypot(tx, tz) || 1;
      const rightX = tz / tLen;
      const rightZ = -tx / tLen;

      const env = 0.008 + Math.pow(s, 1.55) * 0.138;
      const wave = Math.sin(koi.swimPhase - s * 5.1);
      const offset = wave * env * koi.scale * koi.swimEffort;

      render[i].set(base[i].x + rightX * offset, base[i].y, base[i].z + rightZ * offset);
      // The swaying tail can swing over a stone the spine cleared: keep it above.
      if (this.habitat && i >= 6) {
        const minY = this.habitat.floorHeightAt(render[i].x, render[i].z) + 0.04;
        const step = POND_CONFIG.koi.motion.liftRate * dt;
        const need = Math.max(0, minY - render[i].y);
        koi.lift[i] += THREE.MathUtils.clamp(need - koi.lift[i], -step, step);
        render[i].y += koi.lift[i];
      }
    }
  }

  /**
   * Gives the drawn body inertia: every joint follows its solved place, but its velocity can only
   * change at a natural rate. Ordinary swimming passes through untouched; a sudden correction
   * (a stone let go of, a contact made) becomes a short, soft movement.
   */
  private applyBodyInertia(koi: KoiAgent, dt: number): void {
    const mc = POND_CONFIG.koi.motion;
    // A beating tail needs more of it the faster the koi swims.
    const accel = THREE.MathUtils.lerp(mc.jointAccelCalm + mc.jointAccelSwim * koi.speed, mc.jointAccelRush, koi.hurry);
    const catchUp = THREE.MathUtils.lerp(mc.jointCatchUpCalm, mc.jointCatchUpRush, koi.hurry);
    const { shown, shownVel, aimed } = koi;
    for (let i = 0; i < SPINE_NODES; i++) {
      const joint = koi.renderSpine[i];
      const k = i * 3;
      const gap = Math.hypot(joint.x - shown[k], joint.y - shown[k + 1], joint.z - shown[k + 2]);
      if (!(gap < 1)) {
        // First frame, or placed somewhere new.
        joint.toArray(shown, k);
        joint.toArray(aimed, k);
        shownVel.fill(0, k, k + 3);
        continue;
      }
      const offX = aimed[k] - shown[k];
      const offY = aimed[k + 1] - shown[k + 1];
      const offZ = aimed[k + 2] - shown[k + 2];
      // Never closes a gap faster than it can brake from, or it would swing past.
      const off = Math.max(Math.hypot(offX, offY, offZ), 1e-6);
      const pull = Math.min(catchUp, Math.sqrt(accel / off) * 0.7);
      const dvx = (joint.x - aimed[k]) / dt + offX * pull - shownVel[k];
      const dvy = (joint.y - aimed[k + 1]) / dt + offY * pull - shownVel[k + 1];
      const dvz = (joint.z - aimed[k + 2]) / dt + offZ * pull - shownVel[k + 2];
      // A joint left far behind catches up harder.
      const maxDv = accel * (1 + off * mc.jointGapGain) * dt;
      const ease = Math.min(1, maxDv / Math.max(Math.hypot(dvx, dvy, dvz), 1e-6));
      joint.toArray(aimed, k);
      shownVel[k] += dvx * ease;
      shownVel[k + 1] += dvy * ease;
      shownVel[k + 2] += dvz * ease;
      shown[k] += shownVel[k] * dt;
      shown[k + 1] += shownVel[k + 1] * dt;
      shown[k + 2] += shownVel[k + 2] * dt;
      joint.fromArray(shown, k);
    }
  }

  /**
   * Whether a gliding koi settles into a rest this frame: a per-second chance (higher at night and
   * next to an already resting koi), away from the fountain's disturbed water. Returns 'open' (may
   * hover where it is, in the pond interior), 'shelterOnly' (near the edge: it may only settle by
   * hiding beside a stone or in the weeds) or 'none'.
   */
  private canStartRest(
    koi: KoiAgent,
    snout: THREE.Vector3,
    marginX: number,
    minZ: number,
    maxZ: number,
    dt: number,
    fountain?: Readonly<FountainDisturbance>,
  ): 'none' | 'open' | 'shelterOnly' {
    const rc = POND_CONFIG.koi.rest;
    const interior =
      Math.abs(snout.x) <= marginX * rc.interiorFraction &&
      snout.z >= minZ * rc.interiorFraction &&
      snout.z <= maxZ * rc.interiorFraction;
    if (!interior && !this.habitat) return 'none';
    if (
      fountain &&
      Math.hypot(snout.x - fountain.impactX, snout.z - fountain.impactZ) <
        fountain.disturbanceRadius + 0.6
    ) {
      return 'none';
    }
    let chance = THREE.MathUtils.lerp(rc.chancePerSecondDay, rc.chancePerSecondNight, this.nightFactor);
    for (const other of this.agents) {
      if (!other.active || other.id === koi.id || other.state !== 'rest') continue;
      const body = other.baseSpine[3];
      if (Math.hypot(body.x - snout.x, body.z - snout.z) < rc.socialRadius) {
        chance *= rc.socialBoost;
        break;
      }
    }
    if (Math.random() >= chance * dt) return 'none';
    return interior ? 'open' : 'shelterOnly';
  }

  /** Enters `rest`: picks a short or long hover and a slightly deeper resting depth. */
  private startRest(koi: KoiAgent, currentY: number): void {
    const rc = POND_CONFIG.koi.rest;
    const night = this.nightFactor;
    const isLong = Math.random() < THREE.MathUtils.lerp(rc.longChanceDay, rc.longChanceNight, night);
    const duration = isLong
      ? THREE.MathUtils.lerp(rc.longMin, rc.longMax, Math.random())
      : THREE.MathUtils.lerp(rc.shortMin, rc.shortMax, Math.random());
    koi.state = 'rest';
    koi.restTimer = duration * THREE.MathUtils.lerp(1, rc.nightDurationScale, night);
    koi.restStroke = 0;
    koi.restStrokeTimer = rc.tailStrokeInterval * (0.4 + Math.random() * 0.8);
    const dayDepth = currentY - THREE.MathUtils.lerp(rc.sinkMin, rc.sinkMax, Math.random());
    koi.targetDepth = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(dayDepth, rc.nightRestDepth, night),
      POND_CONFIG.koi.cruiseDepthMin,
      POND_CONFIG.koi.cruiseDepthMax,
    );
  }

  /** Leaves `rest` with a couple of brisk tail beats in a fresh direction. */
  private endRest(koi: KoiAgent): void {
    const rc = POND_CONFIG.koi.rest;
    this.leaveHabitatSpot(koi);
    koi.state = 'cruise';
    koi.restTimer = 0;
    koi.restStroke = 0;
    koi.restCooldown = THREE.MathUtils.lerp(rc.cooldownMin, rc.cooldownMax, Math.random());
    koi.burstActive = true;
    koi.burstTimer = 0.9 + Math.random() * 0.6;
    koi.wanderTimer = 2.6 + Math.random() * 4.2;
    koi.wanderAngle = (Math.random() - 0.5) * 1.6;
    koi.targetDepth = this.sampleTierDepth(koi.depthTier);
  }

  /** Nearest free grazing spot (with a little randomness), within `radius` of `from`. */
  private pickForageSpot(
    koi: KoiAgent,
    from: THREE.Vector3,
    radius: number,
    exclude: ForageSpot | null,
  ): ForageSpot | null {
    if (!this.habitat) return null;
    let best: ForageSpot | null = null;
    let bestScore = Infinity;
    for (const spot of this.habitat.forageSpots) {
      if (spot === exclude || (spot.occupant !== -1 && spot.occupant !== koi.id)) continue;
      const d = Math.hypot(spot.position.x - from.x, spot.position.z - from.z);
      if (d > radius) continue;
      // Grazing koi like company but not a crowd: a little noise spreads them over the spots.
      const score = d + Math.random() * 1.6;
      if (score < bestScore) {
        bestScore = score;
        best = spot;
      }
    }
    return best;
  }

  /** Free hiding spot near this koi (beside a tall stone or in an eelgrass bed). */
  private pickShelterSpot(koi: KoiAgent, from: THREE.Vector3): ShelterSpot | null {
    if (!this.habitat) return null;
    let best: ShelterSpot | null = null;
    let bestScore = Infinity;
    for (const spot of this.habitat.shelterSpots) {
      if (spot.occupant !== -1 && spot.occupant !== koi.id) continue;
      const d = Math.hypot(spot.position.x - from.x, spot.position.z - from.z);
      if (d > POND_CONFIG.koi.shelter.searchRadius) continue;
      const score = d + Math.random() * 2.0;
      if (score < bestScore) {
        bestScore = score;
        best = spot;
      }
    }
    return best;
  }

  private claimForageSpot(koi: KoiAgent, spot: ForageSpot): void {
    if (koi.forageSpot) koi.forageSpot.occupant = -1;
    koi.forageSpot = spot;
    spot.occupant = koi.id;
    koi.forageTimer = 0;
    koi.forageNibbling = false;
    koi.forageNibbleTimer = 0;
    koi.peck = 0;
  }

  /** Releases any grazing / hiding spot this koi holds. */
  private leaveHabitatSpot(koi: KoiAgent): void {
    if (koi.forageSpot && koi.forageSpot.occupant === koi.id) koi.forageSpot.occupant = -1;
    if (koi.shelterSpot && koi.shelterSpot.occupant === koi.id) koi.shelterSpot.occupant = -1;
    koi.forageSpot = null;
    koi.shelterSpot = null;
    koi.forageNibbling = false;
    koi.peck = 0;
  }

  /** Finishes grazing: lifts off the spot and swims on. */
  private endForage(koi: KoiAgent): void {
    const fc = POND_CONFIG.koi.forage;
    this.leaveHabitatSpot(koi);
    koi.state = 'cruise';
    koi.forageCooldown = THREE.MathUtils.lerp(fc.cooldownMin, fc.cooldownMax, Math.random());
    koi.burstActive = false;
    koi.burstTimer = 0.8 + Math.random() * 0.8;
    koi.wanderTimer = 2.0 + Math.random() * 3.0;
    koi.wanderAngle = (Math.random() - 0.5) * 1.8;
    koi.targetDepth = this.sampleTierDepth(koi.depthTier);
  }

  /**
   * Leaf-parting body spheres for `WaterPlants`: two per koi (head and mid-body), radius 0 when
   * the koi is hidden.
   */
  public writePlantSpheres(slots: THREE.Vector4[]): void {
    const r = POND_CONFIG.habitat.koiPushRadius;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      const s0 = slots[i * 2];
      const s1 = slots[i * 2 + 1];
      if (!s0 || !s1) continue;
      if (!a.active) {
        s0.w = 0;
        s1.w = 0;
        continue;
      }
      const head = a.renderSpine[1];
      const mid = a.renderSpine[4];
      s0.set(head.x, head.y, head.z, r * a.scale);
      s1.set(mid.x, mid.y, mid.z, r * 1.15 * a.scale);
    }
  }

  /** World position of the mouth opening (matches the shader's spine frame at `aSpine = 0`). */
  private computeMouthPosition(koi: KoiAgent, out: THREE.Vector3): THREE.Vector3 {
    const n0 = koi.renderSpine[0];
    const n1 = koi.renderSpine[1];
    this.tmpFwd.subVectors(n0, n1);
    if (this.tmpFwd.lengthSq() < 1e-8) this.tmpFwd.set(Math.sin(koi.heading), 0, Math.cos(koi.heading));
    this.tmpFwd.normalize();
    this.tmpRight.crossVectors(WORLD_UP, this.tmpFwd).normalize();
    this.tmpUp.crossVectors(this.tmpFwd, this.tmpRight).normalize();
    return out
      .copy(n0)
      .addScaledVector(this.tmpUp, KOI_MOUTH_CENTER.y * koi.scale)
      .addScaledVector(this.tmpFwd, (KOI_MOUTH_CENTER.z + koi.mouthOpen * 0.014) * koi.scale);
  }

  private sampleTierDepth(tier: number): number {
    const [minY, maxY] = DEPTH_TIER_RANGES[tier % DEPTH_TIER_RANGES.length];
    return THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(minY, maxY, Math.random()) + this.weatherDepthBias,
      POND_CONFIG.koi.cruiseDepthMin,
      POND_CONFIG.koi.cruiseDepthMax,
    );
  }

  private createAgent(
    id: number,
    variety: KoiVariety,
    bounds: PondBounds,
    mood: MoodPreset,
    active: boolean,
  ): KoiAgent {
    const scale = 0.80 + ((id * 37) % 100) / 100 * 0.34;
    const segLength = (KOI_UNIT_LENGTH * scale) / (SPINE_NODES - 1);

    const depthTier = startTier(id);
    const baseSpine = Array.from({ length: SPINE_NODES }, () => new THREE.Vector3());
    const heading = this.layOutBody(id, segLength, bounds, baseSpine);
    const renderSpine = baseSpine.map((joint) => joint.clone());
    const startY = baseSpine[0].y;

    const texture = generateKoiTexture(variety, id + 1.37);
    const metallic =
      variety === 'yamabuki' || variety === 'platinum'
        ? 0.86
        : variety === 'asagi' || variety === 'goshiki'
          ? 0.36
          : 0.18;
    const material = createKoiMaterial(
      texture,
      this.sharedScaleNormalMap,
      renderSpine,
      scale,
      mood,
      metallic,
      this.underwaterLightPositions,
    );
    const mesh = new THREE.Mesh(this.sharedGeometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 20 + Math.round((startY + 3.0) * 100);
    mesh.visible = active;

    const cfg = POND_CONFIG.koi;
    const baseCruiseSpeed = THREE.MathUtils.lerp(
      cfg.cruiseSpeedMin,
      cfg.cruiseSpeedMax,
      1 - (scale - 0.80) / 0.34,
    );

    return {
      id,
      variety,
      mesh,
      material,
      texture,
      scale,
      segLength,
      baseCruiseSpeed,
      turnAgility: 1.35 + (1.14 - scale) * 0.8,
      boldness: 0.3 + ((id * 71) % 100) / 100 * 0.7,
      depthTier,
      baseSpine,
      renderSpine,
      heading,
      climb: 0,
      driftX: 0,
      driftZ: 0,
      hold: 0,
      lift: new Float32Array(SPINE_NODES),
      bendSide: new Float32Array(SPINE_NODES).fill(1),
      shown: new Float32Array(SPINE_NODES * 3).fill(NaN),
      shownVel: new Float32Array(SPINE_NODES * 3),
      aimed: new Float32Array(SPINE_NODES * 3),
      angularVelocity: 0,
      speed: baseCruiseSpeed,
      targetDepth: startY,
      state: 'cruise',
      targetPelletId: null,
      swimPhase: id * 1.7,
      finRowPhase: id * 1.1,
      burstTimer: 0.6 + (id % 4) * 0.55,
      burstActive: id % 2 === 0,
      swimEffort: 0.65,
      finFold: 0.2,
      mouthOpen: 0,
      headPitch: 0,
      eatPellet: null,
      eatStart: new THREE.Vector3(),
      eatTimer: 0,
      eatSwallowed: false,
      wanderAngle: 0,
      wanderTimer: 1.0 + id * 0.5,
      diveTimer: 0,
      wakeCooldown: 0,
      tailWakeSign: id % 2 === 0 ? 1 : -1,
      fountainStartleTimer: 0,
      hurry: 0,
      neckStrain: 0,
      fountainInspectTimer: 0,
      fountainInspectCooldown: 2.5 + (id % 5) * 1.8,
      fountainInspectSign: id % 2 === 0 ? 1 : -1,
      restTimer: 0,
      // Staggered so the first koi settle within the first minute, not all at once.
      restCooldown: 6 + id * 4.5,
      restStrokeTimer: 0,
      restStroke: 0,
      headDip: 0,
      forageSpot: null,
      forageTimer: 0,
      forageNibbling: false,
      forageNibbleTimer: 0,
      peckTimer: 0,
      peck: 0,
      // Staggered so koi drift off to graze one by one.
      forageCooldown: 4 + id * 2.5,
      shelterSpot: null,
      shelterTimer: 0,
      active,
    };
  }

  private updateSunShadowOffset(mood: MoodPreset, lerpFactor = 1): void {
    const [slantX, slantZ] = POND_CONFIG.koi.shadowSlant;
    const [sx, sy, sz] = mood.sunDirection;
    const invY = 1 / Math.max(Math.abs(sy), 0.25);
    this.sunOffset.x = THREE.MathUtils.lerp(this.sunOffset.x, -sx * invY + slantX, lerpFactor);
    this.sunOffset.y = THREE.MathUtils.lerp(this.sunOffset.y, -sz * invY + slantZ, lerpFactor);
  }
}
