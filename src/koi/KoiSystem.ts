import * as THREE from 'three';
import { DEFAULT_KOI_ROSTER, POND_CONFIG } from '../config/pondConfig';
import type {
  KoiBehaviorState,
  KoiGulpEvent,
  KoiVariety,
  MoodPreset,
  Pellet,
  PondBounds,
} from '../types/pond';
import { createKoiGeometry, createKoiShadowGeometry, KOI_UNIT_LENGTH } from './KoiGeometry';
import { createKoiMaterial, createKoiShadowMaterial } from './KoiMaterial';
import { createKoiScaleNormalMap, generateKoiTexture } from './KoiTextureGenerator';

const SPINE_NODES = POND_CONFIG.koi.spineSegments;

/** Distinct underwater depth tiers so the pond visibly has deep, mid, and shallow layers. */
const DEPTH_TIER_RANGES: readonly [number, number][] = [
  [-1.92, -1.45], // Deep murky tier
  [-1.25, -0.78], // Mid-water tier
  [-0.68, -0.34], // Shallow sunlit tier
];

interface KoiAgent {
  readonly id: number;
  readonly variety: KoiVariety;
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly texture: THREE.CanvasTexture;
  readonly shadowMesh: THREE.Mesh;
  readonly shadowMaterial: THREE.ShaderMaterial;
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
  /** Extra mouth gape that spikes on each gulp and decays while diving away. */
  gulpPulse: number;

  wanderAngle: number;
  wanderTimer: number;
  diveTimer: number;
  wakeCooldown: number;
  tailWakeSign: number;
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
  private readonly sharedGeometry: THREE.BufferGeometry;
  private readonly sharedShadowGeometry: THREE.BufferGeometry;
  private readonly sharedScaleNormalMap: THREE.CanvasTexture;
  private readonly agents: KoiAgent[] = [];
  private activeCount: number;
  private readonly sunOffset = new THREE.Vector2(-0.35, 0.35);

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpPrevDir = new THREE.Vector3();

  constructor(bounds: PondBounds, mood: MoodPreset, initialCount = POND_CONFIG.koi.defaultCount) {
    this.sharedGeometry = createKoiGeometry();
    this.sharedShadowGeometry = createKoiShadowGeometry();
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
      this.group.add(agent.shadowMesh);
      this.group.add(agent.mesh);
    }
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
      this.agents[i].active = visible;
      this.agents[i].mesh.visible = visible;
      this.agents[i].shadowMesh.visible = visible;
    }
  }

  public getActivePositions(): ReadonlyArray<{ x: number; y: number; z: number; speed: number }> {
    const out: Array<{ x: number; y: number; z: number; speed: number }> = [];
    for (const a of this.agents) {
      if (!a.active) continue;
      const body = a.renderSpine[3];
      out.push({ x: body.x, y: body.y, z: body.z, speed: a.speed });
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
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    const cfg = POND_CONFIG.koi;

    const availablePellets = pellets.filter((p) => p.alive && p.landed);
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

      // =====================================================================
      // 1. Calm Meditative Feeding State Machine
      // =====================================================================
      let targetPellet: Pellet | null = null;
      if (koi.targetPelletId !== null) {
        targetPellet = availablePellets.find((p) => p.id === koi.targetPelletId) ?? null;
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

      if (availablePellets.length > 0 && koi.state !== 'dive') {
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
          koi.state = distToPellet < 1.25 ? 'feed' : 'approach';
        }
      }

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
      // Gentle breathing mouth motion while cruising; rhythmic suction gulps when closing on food.
      let mouthTarget = Math.pow(Math.max(0, Math.sin(elapsedTime * 1.25 + koi.id * 2.3)), 6) * 0.16;

      if (isRushing && targetPellet) {
        const dx = targetPellet.position.x - snout.x;
        const dz = targetPellet.position.z - snout.z;
        const dist = Math.hypot(dx, dz) || 0.001;
        desiredDirX = dx / dist;
        desiredDirZ = dz / dist;

        const nearFood = 1.0 - THREE.MathUtils.smoothstep(dist, 0.3, 1.2);
        const surfaceNear = THREE.MathUtils.clamp(1.0 + snout.y / 0.5, 0, 1);
        mouthTarget = Math.max(
          mouthTarget,
          nearFood * surfaceNear * (0.55 + 0.45 * Math.sin(elapsedTime * 10.5 + koi.id)),
        );

        const slowingForGulp = koi.state === 'feed' ? 0.80 : 1.0;
        desiredSpeed =
          koi.baseCruiseSpeed * (1.0 + (cfg.pursuitSpeedMultiplier - 1.0) * slowingForGulp);
        desiredEffort = koi.state === 'feed' ? 1.05 : 1.18;

        // Realistic progressive ascent: as the koi closes within ~2.6 units, its nose climbs steeply
        // toward the water surface so its bright head breaks through the olive murk first!
        const climbProgress = THREE.MathUtils.clamp(1.0 - (dist - 0.35) / 2.6, 0.15, 1.0);
        koi.targetDepth = THREE.MathUtils.lerp(-0.95, cfg.feedDepth, climbProgress);

        // Surface suction pulls floating pellets gently toward the koi's mouth right before gulp.
        if (dist < 0.56 && snout.y > -0.26) {
          targetPellet.velocity.x += ((snout.x - targetPellet.position.x) / dist) * 0.55 * dt;
          targetPellet.velocity.y += ((snout.z - targetPellet.position.z) / dist) * 0.55 * dt;
        }

        if (dist < cfg.gulpDistance * koi.scale && snout.y > -0.26) {
          consumePellet(targetPellet.id);
          onGulp({
            x: targetPellet.position.x,
            z: targetPellet.position.z,
            intensity: 0.92 + koi.scale * 0.38,
          });

          // Lively yet crisp multi-point surface gulp disturbance:
          // 1) Crisp central gulp suction ring right at the pellet
          emitWake(targetPellet.position.x, targetPellet.position.z, 0.024, -0.24 * koi.scale);
          // 2) Tight raised splash crest just ahead of the snout
          const aheadX = targetPellet.position.x + Math.sin(koi.heading) * 0.14;
          const aheadZ = targetPellet.position.z + Math.cos(koi.heading) * 0.14;
          emitWake(aheadX, aheadZ, 0.028, 0.14 * koi.scale);
          // 3) Crisp tail-flick vortex ring as the koi pivots away
          const tailNode = koi.renderSpine[9];
          emitWake(tailNode.x, tailNode.z, 0.024, -0.18 * koi.scale);

          koi.gulpPulse = 1.0;
          koi.targetPelletId = null;
          koi.state = 'dive';
          koi.diveTimer = 1.6 + Math.random() * 1.8;
          koi.targetDepth = this.sampleTierDepth(koi.depthTier);
        }
      } else {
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
          if (!isRushing) {
            vertNudge += (goAbove ? 0.55 : -0.75) * overlap;
          } else if (!goAbove) {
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

      if (neighbors > 0 && koi.state === 'cruise') {
        desiredDirX += (cohX / neighbors) * 0.14;
        desiredDirZ += (cohZ / neighbors) * 0.14;
      }
      desiredDirX += sepX;
      desiredDirZ += sepZ;

      const marginX = Math.max(1.05, bounds.halfWidth * 0.80);
      const marginZ = Math.max(1.45, bounds.halfHeight * 0.80);
      if (Math.abs(snout.x) > marginX) {
        const overflow = (Math.abs(snout.x) - marginX) * 1.75;
        desiredDirX -= Math.sign(snout.x) * (1.1 + overflow);
      }
      if (Math.abs(snout.z) > marginZ) {
        const overflow = (Math.abs(snout.z) - marginZ) * 1.75;
        desiredDirZ -= Math.sign(snout.z) * (1.1 + overflow);
      }

      // =====================================================================
      // 3. Heading Inertia, Progressive Rising Ascent & 12-Joint Spine Chain
      // =====================================================================
      const targetHeading = Math.atan2(desiredDirX, desiredDirZ);
      let angleDiff = targetHeading - koi.heading;
      while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
      while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

      const maxTurnRate =
        koi.turnAgility * (isRushing ? 1.95 : 1.15);
      const desiredAngVel = THREE.MathUtils.clamp(angleDiff * 2.7, -maxTurnRate, maxTurnRate);
      koi.angularVelocity = THREE.MathUtils.lerp(
        koi.angularVelocity,
        desiredAngVel,
        Math.min(1, dt * 5.2),
      );
      koi.heading += koi.angularVelocity * dt;

      const turnEffortBoost = Math.min(0.45, Math.abs(koi.angularVelocity) * 0.35);
      koi.swimEffort = THREE.MathUtils.lerp(
        koi.swimEffort,
        Math.min(1.35, desiredEffort + turnEffortBoost),
        Math.min(1, dt * 3.2),
      );
      koi.speed = THREE.MathUtils.lerp(koi.speed, desiredSpeed, Math.min(1, dt * 2.4));

      // Compute effective depth target including 3D vertical passing separation.
      const effectiveTargetY = THREE.MathUtils.clamp(
        koi.targetDepth + vertNudge * 0.45,
        -bounds.bedDepth + 0.38,
        cfg.feedDepth,
      );

      // Head rises decisively when rushing for food, creating an unmistakable nose-first
      // emergence out of the murky dark-olive water!
      const depthLerp = isRushing ? 2.6 : koi.state === 'dive' ? 1.15 : 0.72;
      snout.x += Math.sin(koi.heading) * koi.speed * dt;
      snout.z += Math.cos(koi.heading) * koi.speed * dt;
      snout.y = THREE.MathUtils.lerp(snout.y, effectiveTargetY, Math.min(1, dt * depthLerp));

      const hardX = bounds.halfWidth + 1.5;
      const hardZ = bounds.halfHeight + 1.5;
      snout.x = THREE.MathUtils.clamp(snout.x, -hardX, hardX);
      snout.z = THREE.MathUtils.clamp(snout.z, -hardZ, hardZ);

      this.solveFlexibleSpineChain(koi, dt, isRushing);

      // =====================================================================
      // 4. Subcarangiform Swimming Wave, Dynamic Fin Folding & Depth Sorting
      // =====================================================================
      const tailFreq = 2.1 + koi.speed * 3.2 + koi.swimEffort * 1.5;
      koi.swimPhase += tailFreq * dt;
      koi.finRowPhase += (1.9 + (1.2 - Math.min(koi.speed, 1.2)) * 1.1) * dt;

      const speedNorm = THREE.MathUtils.clamp((koi.speed - 0.45) / 0.95, 0, 1);
      const targetFold = THREE.MathUtils.clamp(
        speedNorm * 0.95 - Math.abs(koi.angularVelocity) * 0.25,
        -0.12,
        1.0,
      );
      koi.finFold = THREE.MathUtils.lerp(koi.finFold, targetFold, Math.min(1, dt * 3.8));

      this.applySwimmingUndulation(koi);

      // Dynamic back-to-front depth renderOrder so shallower koi ALWAYS layer cleanly over deeper koi!
      const avgY = (koi.renderSpine[1].y + koi.renderSpine[4].y + koi.renderSpine[7].y) / 3;
      koi.mesh.renderOrder = 20 + Math.round((avgY + 3.0) * 100);

      const u = koi.material.uniforms;
      u.uTime.value = elapsedTime;
      u.uFinFold.value = koi.finFold;
      u.uFinRowPhase.value = koi.finRowPhase;
      u.uTailFlutterPhase.value = koi.swimPhase;

      koi.gulpPulse = Math.max(0, koi.gulpPulse - dt * 2.2);
      mouthTarget = Math.max(mouthTarget, koi.gulpPulse);
      const mouthRate = mouthTarget > koi.mouthOpen ? 14 : 6;
      koi.mouthOpen = THREE.MathUtils.lerp(koi.mouthOpen, mouthTarget, Math.min(1, dt * mouthRate));
      u.uMouthOpen.value = koi.mouthOpen;

      // =====================================================================
      // 5. Crisp, Lively Water Surface Disturbance When Rushing & Feeding
      // =====================================================================
      koi.wakeCooldown -= dt;
      if (koi.wakeCooldown <= 0) {
        const crown = koi.renderSpine[1];
        const tail = koi.renderSpine[9];

        if (snout.y > -0.38) {
          // Near or breaking the surface: crisp thin V-wake bow wave + alternating tail ripples.
          const proximity = THREE.MathUtils.clamp(1.0 - Math.abs(snout.y) / 0.38, 0.15, 1.0);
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
        } else if (isRushing && snout.y > -0.85) {
          // Gentle subsurface upwelling rings as a rushing koi climbs out of the depths.
          const subProx = 1.0 - (Math.abs(snout.y) - 0.38) / 0.47;
          emitWake(crown.x, crown.z, 0.028, 0.036 * subProx * koi.swimEffort);
          emitWake(tail.x, tail.z, 0.030, -0.032 * subProx * koi.swimEffort);
          koi.wakeCooldown = 0.095;
        } else {
          koi.wakeCooldown = 0.15;
        }
      }
    }
  }

  public applyMood(mood: MoodPreset, lerpFactor = 1): void {
    this.updateSunShadowOffset(mood);
    const sunColor = new THREE.Color(mood.sunColor);
    const sunDir = new THREE.Vector3(...mood.sunDirection).normalize();
    const deepColor = new THREE.Color(mood.waterDeepColor);
    const shallowColor = new THREE.Color(mood.waterShallowColor);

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

      (koi.shadowMaterial.uniforms.uSunOffset.value as THREE.Vector2).lerp(
        this.sunOffset,
        lerpFactor,
      );
    }
  }

  public dispose(): void {
    this.sharedGeometry.dispose();
    this.sharedShadowGeometry.dispose();
    this.sharedScaleNormalMap.dispose();
    for (const koi of this.agents) {
      koi.texture.dispose();
      koi.material.dispose();
      koi.shadowMaterial.dispose();
    }
  }

  /**
   * Solves the distance-constrained follow-the-leader spine chain (`baseSpine[1..11]`).
   * Vertical Y trails gradually behind the head so rising koi visually pitch nose-up
   * with their bright forehead emerging first while their tail trails down into deep olive murk!
   */
  private solveFlexibleSpineChain(koi: KoiAgent, dt: number, isRushing: boolean): void {
    const nodes = koi.baseSpine;
    const segLen = koi.segLength;

    const headBackX = -Math.sin(koi.heading);
    const headBackZ = -Math.cos(koi.heading);

    for (let i = 1; i < SPINE_NODES; i++) {
      const prev = nodes[i - 1];
      const curr = nodes[i];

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

      if (Math.abs(delta) > maxBendRad) {
        const clampedAngle = prevAngle + Math.sign(delta) * maxBendRad;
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
      const clampedY = THREE.MathUtils.clamp(trailedY, prev.y - segLen * 0.45, prev.y + segLen * 0.35);

      curr.set(
        prev.x + this.tmpDir.x * segLen,
        THREE.MathUtils.clamp(clampedY, -POND_CONFIG.bedDepth + 0.25, -0.04),
        prev.z + this.tmpDir.z * segLen,
      );
    }
  }

  private applySwimmingUndulation(koi: KoiAgent): void {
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
    }
  }

  private sampleTierDepth(tier: number): number {
    const [minY, maxY] = DEPTH_TIER_RANGES[tier % DEPTH_TIER_RANGES.length];
    return THREE.MathUtils.lerp(minY, maxY, Math.random());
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

    // Assign balanced depth tiers across the school: shallow sunlit (2), mid cruisers (1), deep lurkers (0).
    const depthTier = id % 3 === 0 ? 2 : id % 3 === 1 ? 1 : 0;
    const [tierMin, tierMax] = DEPTH_TIER_RANGES[depthTier];
    const startY = THREE.MathUtils.lerp(tierMin, tierMax, ((id * 29) % 100) / 100);

    const angle = (id / POND_CONFIG.koi.maxCount) * Math.PI * 2 + 0.45;
    const radiusFrac = 0.22 + ((id * 53) % 100) / 100 * 0.48;
    const startX = Math.cos(angle) * bounds.halfWidth * radiusFrac;
    const startZ = Math.sin(angle) * bounds.halfHeight * radiusFrac;
    const heading = angle + Math.PI * 0.55;

    const baseSpine: THREE.Vector3[] = [];
    const renderSpine: THREE.Vector3[] = [];
    const curveSign = id % 2 === 0 ? 1 : -1;
    let curX = startX;
    let curZ = startZ;
    let curHeading = heading;
    for (let i = 0; i < SPINE_NODES; i++) {
      baseSpine.push(new THREE.Vector3(curX, startY, curZ));
      renderSpine.push(new THREE.Vector3(curX, startY, curZ));
      curHeading += curveSign * 0.055;
      curX -= Math.sin(curHeading) * segLength;
      curZ -= Math.cos(curHeading) * segLength;
    }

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
    );
    const mesh = new THREE.Mesh(this.sharedGeometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 20 + Math.round((startY + 3.0) * 100);
    mesh.visible = active;

    const shadowMaterial = createKoiShadowMaterial(
      renderSpine,
      scale,
      -bounds.bedDepth,
      this.sunOffset,
    );
    const shadowMesh = new THREE.Mesh(this.sharedShadowGeometry, shadowMaterial);
    shadowMesh.frustumCulled = false;
    shadowMesh.renderOrder = 2;
    shadowMesh.visible = active;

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
      shadowMesh,
      shadowMaterial,
      scale,
      segLength,
      baseCruiseSpeed,
      turnAgility: 1.35 + (1.14 - scale) * 0.8,
      boldness: 0.3 + ((id * 71) % 100) / 100 * 0.7,
      depthTier,
      baseSpine,
      renderSpine,
      heading,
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
      gulpPulse: 0,
      wanderAngle: 0,
      wanderTimer: 1.0 + id * 0.5,
      diveTimer: 0,
      wakeCooldown: 0,
      tailWakeSign: id % 2 === 0 ? 1 : -1,
      active,
    };
  }

  private updateSunShadowOffset(mood: MoodPreset): void {
    const [sx, sy, sz] = mood.sunDirection;
    const invY = 1 / Math.max(Math.abs(sy), 0.25);
    this.sunOffset.set(-sx * invY, -sz * invY);
  }
}
