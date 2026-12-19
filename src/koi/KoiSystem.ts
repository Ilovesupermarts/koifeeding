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

  /** Pure follow-the-leader physical spine nodes in world space (0 = snout -> 11 = tail tip). */
  readonly baseSpine: THREE.Vector3[];
  /** Deformed spine nodes (baseSpine + perpendicular subcarangiform wave) shared with GPU uniforms. */
  readonly renderSpine: THREE.Vector3[];

  heading: number; // Radians in XZ plane (0 = +Z, PI/2 = +X)
  angularVelocity: number;
  speed: number;
  targetDepth: number;
  state: KoiBehaviorState;
  targetPelletId: number | null;

  /** Swimming phase & natural burst-and-glide propulsion envelope. */
  swimPhase: number;
  finRowPhase: number;
  burstTimer: number;
  burstActive: boolean;
  swimEffort: number;
  finFold: number;

  wanderAngle: number;
  wanderTimer: number;
  diveTimer: number;
  wakeCooldown: number;
  active: boolean;
}

/**
 * Manages the serene school of 6–10 Japanese Nishikigoi with genuine 12-joint
 * follow-the-leader flexible spine kinematics, burst-and-glide swimming propulsion,
 * dynamic pectoral fin braking/folding, realistic surface feeding, and curved shadows.
 */
export class KoiSystem {
  public readonly group = new THREE.Group();
  private readonly sharedGeometry: THREE.BufferGeometry;
  private readonly sharedShadowGeometry: THREE.BufferGeometry;
  private readonly sharedScaleNormalMap: THREE.CanvasTexture;
  private readonly agents: KoiAgent[] = [];
  private activeCount: number;
  private readonly sunOffset = new THREE.Vector2(-0.35, 0.35);

  // Reusable scratch vectors to avoid per-frame GC churn on mobile.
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

  /** Adjust visible koi population smoothly between 6 and 10. */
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

  /** Returns active koi shoulder positions (spine node 3) for foliage wakes & interactions. */
  public getActivePositions(): ReadonlyArray<{ x: number; y: number; z: number; speed: number }> {
    const out: Array<{ x: number; y: number; z: number; speed: number }> = [];
    for (const a of this.agents) {
      if (!a.active) continue;
      const body = a.renderSpine[3];
      out.push({ x: body.x, y: body.y, z: body.z, speed: a.speed });
    }
    return out;
  }

  /**
   * Advances all koi AI, 12-joint flexible spine kinematics, burst-and-glide tail waves,
   * wakes, pellet suction, and curved shadows.
   */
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
          const score = dist + claims * 0.55 - (p.age < 1.2 ? 0.65 : 0);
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
          koi.state = distToPellet < 1.1 ? 'feed' : 'approach';
        }
      }

      // =====================================================================
      // 2. Natural Burst-and-Glide Rhythm & Desired Steering Vector
      // =====================================================================
      koi.burstTimer -= dt;
      if (koi.burstTimer <= 0) {
        koi.burstActive = !koi.burstActive;
        // Real koi alternate 1.2–2.2s gentle tail-sweep bursts with 1.8–3.8s serene coasts!
        koi.burstTimer = koi.burstActive
          ? 1.1 + Math.random() * 1.2
          : 1.6 + Math.random() * 2.4;
      }

      let desiredDirX = Math.sin(koi.heading);
      let desiredDirZ = Math.cos(koi.heading);
      let desiredSpeed = koi.baseCruiseSpeed * (koi.burstActive ? 1.18 : 0.72);
      let desiredEffort = koi.burstActive ? 0.82 : 0.34;

      if ((koi.state === 'approach' || koi.state === 'feed') && targetPellet) {
        const dx = targetPellet.position.x - snout.x;
        const dz = targetPellet.position.z - snout.z;
        const dist = Math.hypot(dx, dz) || 0.001;
        desiredDirX = dx / dist;
        desiredDirZ = dz / dist;

        const slowingForGulp = koi.state === 'feed' ? 0.76 : 1.0;
        desiredSpeed =
          koi.baseCruiseSpeed * (1.0 + (cfg.pursuitSpeedMultiplier - 1.0) * slowingForGulp);
        desiredEffort = koi.state === 'feed' ? 0.92 : 1.08;
        koi.targetDepth = cfg.feedDepth;

        // Subtle surface water suction pulling the pellet gently toward the koi's mouth right before gulp.
        if (dist < 0.52 && snout.y > -0.26) {
          targetPellet.velocity.x += ((snout.x - targetPellet.position.x) / dist) * 0.45 * dt;
          targetPellet.velocity.y += ((snout.z - targetPellet.position.z) / dist) * 0.45 * dt;
        }

        if (dist < cfg.gulpDistance * koi.scale && snout.y > -0.28) {
          consumePellet(targetPellet.id);
          onGulp({
            x: targetPellet.position.x,
            z: targetPellet.position.z,
            intensity: 0.78 + koi.scale * 0.32,
          });
          // Crisp localized concentric splash + subtle secondary ring.
          emitWake(targetPellet.position.x, targetPellet.position.z, 0.036, -0.28 * koi.scale);

          koi.targetPelletId = null;
          koi.state = 'dive';
          koi.diveTimer = 1.4 + Math.random() * 1.5;
          koi.targetDepth = THREE.MathUtils.lerp(
            cfg.cruiseDepthMin,
            cfg.cruiseDepthMax,
            Math.random(),
          );
        }
      } else {
        // Serene, unhurried wandering arcs.
        koi.wanderTimer -= dt;
        if (koi.wanderTimer <= 0) {
          koi.wanderTimer = 2.4 + Math.random() * 4.0;
          koi.wanderAngle = (Math.random() - 0.5) * 1.35;
          if (koi.state === 'cruise') {
            koi.targetDepth = THREE.MathUtils.lerp(
              cfg.cruiseDepthMin,
              cfg.cruiseDepthMax,
              Math.random(),
            );
          }
        }
        const gentleAngle = koi.heading + koi.wanderAngle * 0.52;
        desiredDirX = Math.sin(gentleAngle);
        desiredDirZ = Math.cos(gentleAngle);
      }

      // Soft inter-koi separation + mild graceful schooling alignment.
      let sepX = 0;
      let sepZ = 0;
      let cohX = 0;
      let cohZ = 0;
      let neighbors = 0;

      for (const other of this.agents) {
        if (!other.active || other.id === koi.id) continue;
        const otherBody = other.baseSpine[3];
        const dx = shoulder.x - otherBody.x;
        const dz = shoulder.z - otherBody.z;
        const dist = Math.hypot(dx, dz);
        const minSpace = cfg.separationRadius * (koi.state === 'feed' ? 0.58 : 1.0);

        if (dist > 0.001 && dist < minSpace) {
          const push = (minSpace - dist) / minSpace;
          sepX += (dx / dist) * push * 1.5;
          sepZ += (dz / dist) * push * 1.5;
        } else if (dist < 3.1 && koi.state === 'cruise') {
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

      // Smooth organic pond-bank boundary turn-back so koi curve gracefully back inward.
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
      // 3. Smooth Heading Inertia, Speed & 12-Joint Follow-the-Leader Spine!
      // =====================================================================
      const targetHeading = Math.atan2(desiredDirX, desiredDirZ);
      let angleDiff = targetHeading - koi.heading;
      while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
      while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

      const maxTurnRate =
        koi.turnAgility * (koi.state === 'approach' || koi.state === 'feed' ? 1.85 : 1.15);
      const desiredAngVel = THREE.MathUtils.clamp(angleDiff * 2.6, -maxTurnRate, maxTurnRate);
      // Smooth angular acceleration avoids any robotic snappy head jerks.
      koi.angularVelocity = THREE.MathUtils.lerp(koi.angularVelocity, desiredAngVel, Math.min(1, dt * 5.2));
      koi.heading += koi.angularVelocity * dt;

      // Active turns subtly boost tail propulsion effort so the tail pushes the turn realistically!
      const turnEffortBoost = Math.min(0.45, Math.abs(koi.angularVelocity) * 0.35);
      koi.swimEffort = THREE.MathUtils.lerp(
        koi.swimEffort,
        Math.min(1.25, desiredEffort + turnEffortBoost),
        Math.min(1, dt * 3.0),
      );
      koi.speed = THREE.MathUtils.lerp(koi.speed, desiredSpeed, Math.min(1, dt * 2.2));

      // Advance snout (node 0) smoothly through water.
      const depthLerp = koi.state === 'feed' || koi.state === 'approach' ? 1.9 : 0.75;
      snout.x += Math.sin(koi.heading) * koi.speed * dt;
      snout.z += Math.cos(koi.heading) * koi.speed * dt;
      snout.y = THREE.MathUtils.lerp(snout.y, koi.targetDepth, Math.min(1, dt * depthLerp));

      // Keep snout inside generous safety margin after abrupt viewport resizes.
      const hardX = bounds.halfWidth + 1.5;
      const hardZ = bounds.halfHeight + 1.5;
      snout.x = THREE.MathUtils.clamp(snout.x, -hardX, hardX);
      snout.z = THREE.MathUtils.clamp(snout.z, -hardZ, hardZ);

      // Propagate follow-the-leader distance constraints down all 11 trailing spine joints!
      this.solveFlexibleSpineChain(koi, dt);

      // =====================================================================
      // 4. Layer Subcarangiform Traveling Muscle Wave Perpendicular to Spine
      // =====================================================================
      const tailFreq = 2.1 + koi.speed * 3.0 + koi.swimEffort * 1.4;
      koi.swimPhase += tailFreq * dt;
      koi.finRowPhase += (1.9 + (1.2 - Math.min(koi.speed, 1.2)) * 1.1) * dt;

      // Pectoral fins sweep sleekly back at high speed and flare gently open while gliding/turning!
      const speedNorm = THREE.MathUtils.clamp((koi.speed - 0.45) / 0.95, 0, 1);
      const targetFold = THREE.MathUtils.clamp(
        speedNorm * 0.95 - Math.abs(koi.angularVelocity) * 0.25,
        -0.12,
        1.0,
      );
      koi.finFold = THREE.MathUtils.lerp(koi.finFold, targetFold, Math.min(1, dt * 3.8));

      this.applySwimmingUndulation(koi);

      // =====================================================================
      // 5. Update GPU Uniforms & Surface Tail/Back Wakes
      // =====================================================================
      const u = koi.material.uniforms;
      u.uTime.value = elapsedTime;
      u.uFinFold.value = koi.finFold;
      u.uFinRowPhase.value = koi.finRowPhase;
      u.uTailFlutterPhase.value = koi.swimPhase;

      // Delicate continuous surface ripples when a koi glides right beneath the water mirror.
      koi.wakeCooldown -= dt;
      if (snout.y > -0.30 && koi.wakeCooldown <= 0) {
        const proximity = 1 - Math.abs(snout.y) / 0.30;
        // Subtle bow-wave ahead of crown + trailing tail flicker ripple.
        const crown = koi.renderSpine[2];
        const tail = koi.renderSpine[9];
        emitWake(crown.x, crown.z, 0.024, 0.045 * proximity * Math.min(koi.speed, 1.3));
        emitWake(tail.x, tail.z, 0.022, -0.052 * proximity * Math.min(koi.speed, 1.3));
        koi.wakeCooldown = 0.085;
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
   * Solves the distance-constrained follow-the-leader spine chain (`baseSpine[1..11]`)
   * with anatomically graded vertebral stiffness and angular bend limits so koi curve
   * effortlessly into natural living C-curves and S-curves on every turn.
   */
  private solveFlexibleSpineChain(koi: KoiAgent, dt: number): void {
    const nodes = koi.baseSpine;
    const segLen = koi.segLength;

    // Head forward unit vector in XZ.
    const headBackX = -Math.sin(koi.heading);
    const headBackZ = -Math.cos(koi.heading);

    for (let i = 1; i < SPINE_NODES; i++) {
      const prev = nodes[i - 1];
      const curr = nodes[i];

      // Raw vector trailing from previous joint to current joint.
      this.tmpDir.subVectors(curr, prev);
      const dist = this.tmpDir.length();
      if (dist < 0.0001) {
        this.tmpDir.set(headBackX, 0, headBackZ);
      } else {
        this.tmpDir.divideScalar(dist);
      }

      // Reference straight-back tangent from parent segment.
      if (i === 1) {
        this.tmpPrevDir.set(headBackX, 0, headBackZ);
      } else {
        this.tmpPrevDir.subVectors(prev, nodes[i - 2]);
        const pLen = this.tmpPrevDir.length();
        if (pLen > 0.0001) this.tmpPrevDir.divideScalar(pLen);
        else this.tmpPrevDir.set(headBackX, 0, headBackZ);
      }

      // Anatomically graded stiffness:
      // - Skull (i=1..2): firm & solid
      // - Muscular torso (i=3..7): supple & bends smoothly around turn arcs
      // - Caudal peduncle & tail fin (i=8..11): ultra-flexible trailing silk
      const stiffRate = i === 1 ? 8.5 : i === 2 ? 3.8 : i <= 6 ? 1.45 : 0.75;
      const relax = Math.min(0.65, dt * stiffRate);
      this.tmpDir.lerp(this.tmpPrevDir, relax).normalize();

      // Enforce biologically plausible max bend angle per vertebra (~12° at skull, ~25° at tail)
      // so sharp U-turns form a graceful round C-arc instead of a sharp kink.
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

      // Vertical depth trails smoothly behind the head for natural pitch while rising/diving.
      const targetY = THREE.MathUtils.lerp(curr.y, prev.y, Math.min(1, dt * 6.5));
      curr.set(
        prev.x + this.tmpDir.x * segLen,
        THREE.MathUtils.clamp(targetY, -POND_CONFIG.bedDepth + 0.22, -0.055),
        prev.z + this.tmpDir.z * segLen,
      );
    }
  }

  /**
   * Computes `renderSpine[0..11]` by layering a subcarangiform traveling muscle wave
   * perpendicular to each joint's local spine tangent.
   */
  private applySwimmingUndulation(koi: KoiAgent): void {
    const base = koi.baseSpine;
    const render = koi.renderSpine;

    for (let i = 0; i < SPINE_NODES; i++) {
      const s = i / (SPINE_NODES - 1);

      // Local trailing tangent along the curved spine.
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
      // Lateral perpendicular unit vector in XZ.
      const rightX = tz / tLen;
      const rightZ = -tx / tLen;

      // Authentic carp/koi subcarangiform envelope: minimal head recoil, smooth muscular sweep to tail!
      const env = 0.008 + Math.pow(s, 1.55) * 0.135;
      const wave = Math.sin(koi.swimPhase - s * 5.0);
      const offset = wave * env * koi.scale * koi.swimEffort;

      render[i].set(base[i].x + rightX * offset, base[i].y, base[i].z + rightZ * offset);
    }
  }

  private createAgent(
    id: number,
    variety: KoiVariety,
    bounds: PondBounds,
    mood: MoodPreset,
    active: boolean,
  ): KoiAgent {
    const scale = 0.82 + ((id * 37) % 100) / 100 * 0.34;
    const segLength = (KOI_UNIT_LENGTH * scale) / (SPINE_NODES - 1);

    const angle = (id / POND_CONFIG.koi.maxCount) * Math.PI * 2 + 0.45;
    const radiusFrac = 0.22 + ((id * 53) % 100) / 100 * 0.48;
    const startX = Math.cos(angle) * bounds.halfWidth * radiusFrac;
    const startZ = Math.sin(angle) * bounds.halfHeight * radiusFrac;
    const startY = THREE.MathUtils.lerp(
      POND_CONFIG.koi.cruiseDepthMin,
      POND_CONFIG.koi.cruiseDepthMax,
      ((id * 29) % 100) / 100,
    );
    const heading = angle + Math.PI * 0.55;

    // Initialize 12-node spine along a gentle organic initial curve so koi look alive on frame 1!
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
    const metallic = variety === 'yamabuki' || variety === 'platinum' ? 0.85 : 0.16;
    const material = createKoiMaterial(
      texture,
      this.sharedScaleNormalMap,
      renderSpine,
      scale,
      mood,
      metallic,
    );
    const mesh = new THREE.Mesh(this.sharedGeometry, material);
    // Vertices are skinned directly into world space by uSpinePos[12].
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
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
      1 - (scale - 0.82) / 0.34,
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
      turnAgility: 1.35 + (1.16 - scale) * 0.8,
      boldness: 0.3 + ((id * 71) % 100) / 100 * 0.7,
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
      wanderAngle: 0,
      wanderTimer: 1.0 + id * 0.5,
      diveTimer: 0,
      wakeCooldown: 0,
      active,
    };
  }

  private updateSunShadowOffset(mood: MoodPreset): void {
    const [sx, sy, sz] = mood.sunDirection;
    const invY = 1 / Math.max(Math.abs(sy), 0.25);
    this.sunOffset.set(-sx * invY, -sz * invY);
  }
}
