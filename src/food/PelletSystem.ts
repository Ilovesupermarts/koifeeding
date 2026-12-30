import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type {
  AtmosphereState,
  FountainDisturbance,
  Pellet,
  PelletSplashEvent,
  PondBounds,
  ShorelineCollider,
} from '../types/pond';
import type { ShoreIce } from '../pond/ShoreIce';
import { pondHalfWidthAtZ } from '../utils/pondFrustum';

interface SurfaceWaveRing {
  x: number;
  z: number;
  startTime: number;
  strength: number;
  speed: number;
  active: boolean;
}

const SHADOW_VERTEX = /* glsl */ `
  attribute float aShadowAlpha;
  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    vUv = uv;
    vAlpha = aShadowAlpha;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const SHADOW_FRAGMENT = /* glsl */ `
  precision mediump float;
  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r2 = dot(p, p);
    float alpha = exp(-r2 * 4.4) * smoothstep(1.0, 0.22, r2) * vAlpha;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(0.02, 0.05, 0.03, alpha);
  }
`;

const MAX_WAVE_RINGS = 24;
/** Height at which a pellet lies on the shore ice, and how far from its edge a floating one is kept. */
const ICE_TOP = 0.022;
const ICE_ROOM = 0.05;

/**
 * Manages koi food pellets with real-world 3D airborne and floating water-surface physics:
 * - True 3D ballistic arcs with gravity, aerodynamic drag, tumbling, and drop shadows offset by the light
 * - Flick throws that scale throw distance, arc height, and scatter fan by flick length
 * - Occasional shallow-angle water skips on brisk flicks, plus lily-pad rim ricochets
 * - Plunge-and-bob damped buoyancy spring on water entry, surface skid with quadratic drag
 * - Passing surface-wave coupling (synced to GPU ripple rings + capillary breeze waves),
 *   koi wake swirl, soft pellet collisions, and subtle meniscus clustering
 */
export class PelletSystem {
  public readonly mesh: THREE.InstancedMesh;
  public readonly shadowMesh: THREE.InstancedMesh;

  private readonly material: THREE.MeshStandardMaterial;
  private readonly shadowMaterial: THREE.ShaderMaterial;
  private readonly shadowAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly shadowAlphas: Float32Array;

  private readonly pellets: Pellet[] = [];
  private readonly waveRings: SurfaceWaveRing[] = [];
  private nextWaveSlot = 0;
  private nextId = 1;

  private readonly dummy = new THREE.Object3D();
  private readonly shadowDummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  private shadowOffsetX = 0;
  private shadowOffsetZ = 0;
  private lastElapsedTime = 0;
  private lastWaveSpeed = 1.05;

  constructor(atm: AtmosphereState) {
    const maxActive = POND_CONFIG.pellets.maxActive;

    const geometry = new THREE.SphereGeometry(0.044, 10, 8);
    // Slightly oblate natural floating koi-esa pellet shape.
    geometry.scale(1.0, 0.74, 1.0);

    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.76,
      metalness: 0.04,
    });

    this.mesh = new THREE.InstancedMesh(geometry, this.material, maxActive);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.renderOrder = 14;
    // Instances move every frame; the lazily cached bounding sphere (computed while empty) would
    // otherwise cull them whenever the pond centre nears a frustum plane.
    this.mesh.frustumCulled = false;

    // Soft surface shadow underneath airborne and floating pellets so 3D arcs read clearly from above.
    const shadowGeo = new THREE.PlaneGeometry(0.18, 0.18);
    shadowGeo.rotateX(-Math.PI / 2);
    this.shadowAlphas = new Float32Array(maxActive);
    this.shadowAlphaAttr = new THREE.InstancedBufferAttribute(this.shadowAlphas, 1);
    this.shadowAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    shadowGeo.setAttribute('aShadowAlpha', this.shadowAlphaAttr);

    this.shadowMaterial = new THREE.ShaderMaterial({
      vertexShader: SHADOW_VERTEX,
      fragmentShader: SHADOW_FRAGMENT,
      transparent: true,
      depthWrite: false,
    });

    this.shadowMesh = new THREE.InstancedMesh(shadowGeo, this.shadowMaterial, maxActive);
    this.shadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shadowMesh.count = 0;
    this.shadowMesh.renderOrder = 11;
    this.shadowMesh.frustumCulled = false;

    for (let i = 0; i < MAX_WAVE_RINGS; i++) {
      this.waveRings.push({
        x: 0,
        z: 0,
        startTime: -10,
        strength: 0,
        speed: 1,
        active: false,
      });
    }

    this.applyMood(atm);
  }

  /** Read-only view of all active pellets for the Koi AI. */
  public get activePellets(): readonly Pellet[] {
    return this.pellets;
  }

  /** Airborne pellets' shadows fall away from the light that holds now. */
  public applyMood(atm: AtmosphereState): void {
    [this.shadowOffsetX, this.shadowOffsetZ] = atm.shadowOffset;
  }

  private windStrength = 0.18;
  private windDirX = 0.7;
  private windDirZ = 0.7;

  /** Updates live weather breeze pushing floating pellets gently across the surface. */
  public setWind(strength: number, dirX: number, dirZ: number): void {
    this.windStrength = strength;
    this.windDirX = dirX;
    this.windDirZ = dirZ;
  }

  /**
   * Registers an expanding surface wave ring (from pellet splashes, koi gulps, or finger wakes)
   * so nearby floating pellets physically lift, rock, and drift outward as the ripple passes.
   */
  public addSurfaceWave(worldX: number, worldZ: number, strength: number, speed?: number): void {
    const ring = this.waveRings[this.nextWaveSlot];
    this.nextWaveSlot = (this.nextWaveSlot + 1) % MAX_WAVE_RINGS;
    ring.x = worldX;
    ring.z = worldZ;
    ring.startTime = this.lastElapsedTime;
    ring.strength = strength;
    ring.speed = speed ?? this.lastWaveSpeed;
    ring.active = true;
  }

  /**
   * Scatters a small cluster of food pellets around a world tap point with a natural
   * short hand-tossed airborne arc (or a gentle single drop during slow finger drag).
   */
  public scatter(worldX: number, worldZ: number, count?: number): void {
    const cfg = POND_CONFIG.pellets;
    const isSingleDrop = count === 1;
    const spawnCount =
      count ??
      cfg.tapScatterMin + Math.floor(Math.random() * (cfg.tapScatterMax - cfg.tapScatterMin + 1));

    const g = cfg.gravity;
    const k = cfg.airDrag;

    for (let i = 0; i < spawnCount; i++) {
      if (!this.ensureCapacity()) break;

      const angle = (i / Math.max(1, spawnCount)) * Math.PI * 2 + (Math.random() - 0.5) * 1.15;
      const dist =
        Math.sqrt(0.18 + Math.random() * 0.82) * cfg.tapSpreadRadius * (isSingleDrop ? 0.28 : 1.0);
      const targetX = worldX + Math.cos(angle) * dist;
      const targetZ = worldZ + Math.sin(angle) * dist;

      // Pellets leave a tight pinch slightly above the tap point and arc outward naturally.
      const startJitter = isSingleDrop ? 0.03 : 0.08;
      const sx = worldX + (Math.random() - 0.5) * startJitter;
      const sz = worldZ + (Math.random() - 0.5) * startJitter;
      const y0 = isSingleDrop
        ? 0.18 + Math.random() * 0.1
        : 0.34 + i * 0.05 + Math.random() * 0.22;

      const flightTime = isSingleDrop
        ? 0.16 + Math.random() * 0.07
        : 0.24 + i * 0.032 + Math.random() * 0.11;

      const dragDenom = k > 0.001 ? (1 - Math.exp(-k * flightTime)) / k : flightTime;
      const vx = (targetX - sx) / dragDenom;
      const vz = (targetZ - sz) / dragDenom;
      const vy = (0.5 * g * flightTime * flightTime - y0) / flightTime;

      this.pellets.push(this.createPellet(sx, y0, sz, vx, vy, vz, 1.0));
    }
  }

  /**
   * Throws a handful of feed pellets along a user's flick vector.
   * Longer flicks launch pellets further across the pond with a higher ballistic arc,
   * wider natural hand-toss fan, faster tumble, and occasional shallow water skips.
   */
  public flick(
    startX: number,
    startZ: number,
    releaseX: number,
    releaseZ: number,
    releaseSpeedWorld: number,
    bounds: PondBounds,
    count?: number,
  ): void {
    const cfg = POND_CONFIG.pellets;
    const dx = releaseX - startX;
    const dz = releaseZ - startZ;
    const flickLen = Math.hypot(dx, dz);

    if (flickLen < 0.05) {
      this.scatter(releaseX, releaseZ, count);
      return;
    }

    const dirX = dx / flickLen;
    const dirZ = dz / flickLen;
    const perpX = -dirZ;
    const perpZ = dirX;

    const inset = 0.87;

    // Launch near the fingertip release point so pellets visibly fly away from the gesture.
    let originZ = PelletSystem.clampZ(bounds, releaseZ, inset);
    let originX = PelletSystem.clampX(bounds, releaseX, originZ, inset);

    let maxSafeDist = this.distanceToBounds(originX, originZ, dirX, dirZ, bounds, inset);
    // If the swipe already ended right against the far pond rim, step launch slightly back along
    // the flick path so the user still sees a clean ballistic arc land in front of the bank.
    if (maxSafeDist < 0.85) {
      const pullBack = Math.min(flickLen * 0.45, 1.35);
      originZ = PelletSystem.clampZ(bounds, originZ - dirZ * pullBack, inset);
      originX = PelletSystem.clampX(bounds, originX - dirX * pullBack, originZ, inset);
      maxSafeDist = this.distanceToBounds(originX, originZ, dirX, dirZ, bounds, inset);
    }

    // Primary determinant is flick length; brisk release speed adds subtle tactile responsiveness.
    const speedBonus = THREE.MathUtils.clamp((releaseSpeedWorld - 1.8) * 0.13, 0, 1.1);
    const desiredThrow = cfg.flickBaseThrow + flickLen * cfg.flickLengthGain + speedBonus;
    const centerThrow = Math.min(desiredThrow, Math.max(0.55, maxSafeDist));

    const lengthFraction = THREE.MathUtils.clamp(flickLen / 2.6, 0, 1);
    const rawCount = Math.round(
      THREE.MathUtils.lerp(cfg.flickCountMin, cfg.flickCountMax, lengthFraction) +
        (Math.random() - 0.5) * 1.2,
    );
    const spawnCount =
      count ?? THREE.MathUtils.clamp(rawCount, cfg.flickCountMin, cfg.flickCountMax);

    const g = cfg.gravity;
    const k = cfg.airDrag;

    for (let i = 0; i < spawnCount; i++) {
      if (!this.ensureCapacity()) break;

      // Hand-thrown pellets naturally fan out in both distance and lateral spread.
      const frac = spawnCount > 1 ? i / (spawnCount - 1) : 0.5;
      const distMult = 0.74 + frac * 0.48 + (Math.random() - 0.5) * 0.16;
      const forwardDist = Math.max(0.35, centerThrow * distMult);
      const lateralSpread = (Math.random() - 0.5) * (0.42 + centerThrow * 0.25);

      const targetZ = PelletSystem.clampZ(
        bounds,
        originZ + dirZ * forwardDist + perpZ * lateralSpread,
        0.91,
      );
      const targetX = PelletSystem.clampX(
        bounds,
        originX + dirX * forwardDist + perpX * lateralSpread,
        targetZ,
        0.91,
      );

      const sx = originX + perpX * (Math.random() - 0.5) * 0.16 + dirX * (Math.random() - 0.5) * 0.1;
      const sz = originZ + perpZ * (Math.random() - 0.5) * 0.16 + dirZ * (Math.random() - 0.5) * 0.1;
      const y0 = 0.34 + Math.random() * 0.24;

      const travelDist = Math.hypot(targetX - sx, targetZ - sz);
      // Give a subset of fast-flicked pellets a flatter trajectory so they can skip once on impact.
      const flatThrow = centerThrow > 1.8 && Math.random() < 0.32;
      const baseFlight = THREE.MathUtils.clamp(0.28 + Math.sqrt(travelDist) * 0.23, 0.26, 0.92);
      const flightTime = baseFlight * (flatThrow ? 0.76 : 0.92 + Math.random() * 0.18);

      const dragDenom = k > 0.001 ? (1 - Math.exp(-k * flightTime)) / k : flightTime;
      const vx = (targetX - sx) / dragDenom;
      const vz = (targetZ - sz) / dragDenom;
      const vy = (0.5 * g * flightTime * flightTime - y0) / flightTime;

      const tumbleScale = 1.4 + lengthFraction * 1.4;
      this.pellets.push(this.createPellet(sx, y0, sz, vx, vy, vz, tumbleScale));
    }
  }

  /** Removes a pellet once a koi has swallowed it (call when it is fully inside the mouth). */
  public consume(pelletId: number): void {
    const idx = this.pellets.findIndex((p) => p.id === pelletId);
    if (idx !== -1) {
      this.pellets[idx].alive = false;
      this.pellets.splice(idx, 1);
    }
  }

  /**
   * Steps 3D airborne trajectories, water entry & skipping, buoyancy springs, surface wave
   * coupling, koi wake swirl, pellet interactions, and updates both GPU instance buffers.
   */
  public update(
    deltaSeconds: number,
    elapsedTime: number,
    bounds: PondBounds,
    waveSpeed: number,
    koiPositions: ReadonlyArray<{ x: number; y: number; z: number; speed: number }>,
    lilyPads: ReadonlyArray<{ x: number; z: number; radius: number }>,
    onSplash: (event: PelletSplashEvent) => void,
    fountain: Readonly<FountainDisturbance> | undefined,
    boulders: readonly ShorelineCollider[],
    ice: Pick<ShoreIce, 'at'>,
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    this.lastElapsedTime = elapsedTime;
    this.lastWaveSpeed = waveSpeed;

    const cfg = POND_CONFIG.pellets;
    const maxAge = cfg.maxAgeSeconds;
    const inset = 0.94;
    const minZ = bounds.topZ * inset;
    const maxZ = bounds.bottomZ * inset;

    // Retire expired expanding wave rings.
    for (const ring of this.waveRings) {
      if (ring.active && elapsedTime - ring.startTime > 2.65) {
        ring.active = false;
      }
    }

    // 1. Per-pellet airborne & floating kinematics.
    for (let i = this.pellets.length - 1; i >= 0; i--) {
      const p = this.pellets[i];
      if (!p.alive) {
        this.pellets.splice(i, 1);
        continue;
      }

      if (!p.landed) {
        // True 3D ballistic motion with horizontal aerodynamic drag & gravity.
        const airDecay = Math.exp(-cfg.airDrag * dt);
        p.velocity.x *= airDecay;
        p.velocity.y *= airDecay;
        p.position.x += p.velocity.x * dt;
        p.position.z += p.velocity.y * dt;

        // Soft ricochet off visible pond banks if an energetic flick reaches the rim in mid-air.
        if (p.position.z < minZ || p.position.z > maxZ) {
          p.position.z = PelletSystem.clampZ(bounds, p.position.z, inset);
          p.velocity.y *= -0.45;
        }
        const limX = pondHalfWidthAtZ(bounds, p.position.z) * inset;
        if (Math.abs(p.position.x) > limX) {
          p.position.x = Math.sign(p.position.x) * limX;
          p.velocity.x *= -0.45;
        }

        p.airVelocity -= cfg.gravity * dt;
        p.airHeight += p.airVelocity * dt;

        // Natural 3D tumbling while flying through the air.
        p.rotation.x += p.angularVelocity.x * dt;
        p.rotation.y += p.angularVelocity.y * dt;
        p.rotation.z += p.angularVelocity.z * dt;

        // Bounce off corner fountain stonework so pellets roll naturally into the open pond.
        if (fountain && p.airHeight <= 0.34 && p.airVelocity < 0) {
          const sdx = p.position.x - fountain.stoneCenterX;
          const sdz = p.position.z - fountain.stoneCenterZ;
          const sDist = Math.hypot(sdx, sdz);
          const rockR = fountain.stoneRadius * 0.92;
          if (sDist < rockR) {
            const nx = sDist > 0.001 ? sdx / sDist : fountain.flowDirX;
            const nz = sDist > 0.001 ? sdz / sDist : fountain.flowDirZ;
            p.position.x = fountain.stoneCenterX + nx * rockR;
            p.position.z = fountain.stoneCenterZ + nz * rockR;
            p.airHeight = Math.max(p.airHeight, 0.22);
            p.airVelocity = Math.max(0.95, Math.abs(p.airVelocity) * 0.38);
            p.velocity.x = p.velocity.x * 0.35 + nx * 1.35;
            p.velocity.y = p.velocity.y * 0.35 + nz * 1.35;
          }
        }

        // Bounce off the domed tops of the shoreline boulders, always toward the open water.
        if (p.airVelocity < 0) {
          for (const stone of boulders) {
            const dx = p.position.x - stone.x;
            const dz = p.position.z - stone.z;
            const dist = Math.hypot(dx, dz);
            if (dist >= stone.radius) continue;
            const q = dist / stone.radius;
            const surface = stone.height * Math.sqrt(1 - q * q);
            if (p.airHeight > surface + 0.02) continue;
            // In winter the shore ice knows the way out; with ice behind the stone it just slides off it.
            const shelf = ice.at(p.position.x, p.position.z);
            const frozen = shelf !== null && shelf.depth > 0;
            // Behind two stones that stand close, each would throw it to the other forever: every
            // further bounce leads more straight to the middle of the pond, over them.
            const inward = (0.7 + cfg.boulderInward * p.bounces++) / (Math.hypot(stone.x, stone.z) || 1);
            let nx = (dist > 0.001 ? dx / dist : 0) + (shelf ? shelf.outX * 0.9 : -stone.x * inward);
            let nz = (dist > 0.001 ? dz / dist : 0) + (shelf ? shelf.outZ * 0.9 : -stone.z * inward);
            const nLen = Math.hypot(nx, nz) || 1;
            nx /= nLen;
            nz /= nLen;
            p.airHeight = surface + 0.03;
            p.airVelocity = Math.max(frozen ? 0 : 0.85, Math.abs(p.airVelocity) * 0.34);
            p.velocity.x = p.velocity.x * 0.35 + nx * 1.2;
            p.velocity.y = p.velocity.y * 0.35 + nz * 1.2;
            p.angularVelocity.set(
              (Math.random() - 0.5) * 14,
              (Math.random() - 0.5) * 12,
              (Math.random() - 0.5) * 14,
            );
            break;
          }
        }

        // Bounce off floating lily pads so pellets roll naturally into the open water beside them.
        if (p.airHeight <= 0.04 && p.airVelocity < 0) {
          for (const pad of lilyPads) {
            const dx = p.position.x - pad.x;
            const dz = p.position.z - pad.z;
            const dist = Math.hypot(dx, dz);
            if (dist < pad.radius * 0.88) {
              const nx = dist > 0.001 ? dx / dist : 1;
              const nz = dist > 0.001 ? dz / dist : 0;
              p.airHeight = 0.042;
              p.airVelocity = Math.max(0.85, Math.abs(p.airVelocity) * 0.34);
              p.velocity.x = p.velocity.x * 0.45 + nx * 1.15;
              p.velocity.y = p.velocity.y * 0.45 + nz * 1.15;
              p.angularVelocity.set(
                (Math.random() - 0.5) * 14,
                (Math.random() - 0.5) * 12,
                (Math.random() - 0.5) * 14,
              );
              break;
            }
          }
        }

        // On the shore ice it knocks once or twice, then slides out onto open water, where it can be eaten.
        const shelf = p.airHeight <= ICE_TOP && p.airVelocity < 0 ? ice.at(p.position.x, p.position.z) : null;
        if (shelf && shelf.depth > 0) {
          p.airHeight = ICE_TOP;
          if (p.airVelocity < -0.7) {
            p.airVelocity *= -0.3;
            p.velocity.multiplyScalar(0.6);
          } else {
            const { slideSpeed, slideGrip } = POND_CONFIG.winter.shoreIce;
            const grip = 1 - Math.exp(-slideGrip * dt);
            p.airVelocity = 0;
            p.velocity.x += (shelf.outX * slideSpeed - p.velocity.x) * grip;
            p.velocity.y += (shelf.outZ * slideSpeed - p.velocity.y) * grip;
            p.angularVelocity.multiplyScalar(Math.exp(-6 * dt));
          }
          p.position.y = ICE_TOP;
        } else if (p.airHeight <= 0) {
          const impactSpeed = Math.abs(p.airVelocity);
          const horizSpeed = Math.hypot(p.velocity.x, p.velocity.y);
          // Shallow fast flicked pellets can skip once across the water surface.
          const shouldSkip =
            p.skips === 0 &&
            horizSpeed >= cfg.skipMinHorizontalSpeed &&
            impactSpeed < horizSpeed * 1.18 &&
            Math.random() < cfg.skipChance;

          if (shouldSkip) {
            p.skips++;
            p.airHeight = 0.015;
            p.airVelocity = Math.min(Math.max(1.15, impactSpeed * 0.4), 2.1);
            p.velocity.multiplyScalar(0.58);
            p.angularVelocity.multiplyScalar(1.15);
            p.position.y = p.airHeight;
            onSplash({
              x: p.position.x,
              z: p.position.z,
              impactSpeed: impactSpeed * 0.65,
              horizontalSpeed: horizSpeed,
              isSkip: true,
            });
          } else {
            p.landed = true;
            p.airHeight = 0;
            p.airVelocity = 0;
            // Water entry plunge: downward momentum kicks the buoyancy spring underneath the meniscus.
            p.bobOffset = 0;
            p.bobVelocity = -Math.min(impactSpeed * 0.24, 1.05);
            // Residual forward skid across the meniscus before hydrodynamic drag slows it.
            p.velocity.multiplyScalar(cfg.entrySkidRetention);
            const skidSpeed = Math.hypot(p.velocity.x, p.velocity.y);
            if (skidSpeed > cfg.entrySkidMaxSpeed) {
              p.velocity.multiplyScalar(cfg.entrySkidMaxSpeed / skidSpeed);
            }
            // Dampen tumbling to gentle water-surface spin.
            p.angularVelocity.multiplyScalar(0.28);
            p.position.y = 0.012;
            onSplash({
              x: p.position.x,
              z: p.position.z,
              impactSpeed,
              horizontalSpeed: horizSpeed,
              isSkip: false,
            });
          }
        } else {
          p.position.y = Math.max(0.012, p.airHeight);
        }
      } else if (p.capturedBy !== null) {
        // Held in a koi's suction: KoiSystem drives its position into the mouth; no drift or aging.
        continue;
      } else {
        p.age += dt;
        if (p.age >= maxAge) {
          this.pellets.splice(i, 1);
          continue;
        }

        const px = p.position.x;
        const pz = p.position.z;

        // A. Organic pond micro-current (gentle circular eddy + slow shifting breeze drift + weather wind).
        const windBoost = Math.max(0, this.windStrength - 0.16) * 0.14;
        let swirlX =
          -pz * 0.022 +
          Math.sin(pz * 0.75 + elapsedTime * 0.28) * 0.032 +
          Math.sin(elapsedTime * 0.42 + p.bobPhase) * 0.016 +
          this.windDirX * windBoost;
        let swirlZ =
          px * 0.02 +
          Math.cos(px * 0.72 - elapsedTime * 0.24) * 0.03 +
          Math.cos(elapsedTime * 0.36 + p.bobPhase) * 0.016 +
          this.windDirZ * windBoost;

        // B. Capillary breeze waves (matched to WaterSurface.ts microWaveNormal frequencies).
        const w1 = px * 1.7 + pz * 1.1 + elapsedTime * 0.65;
        const w2 = -px * 1.4 + pz * 2.2 - elapsedTime * 0.52;
        const w3 = px * 3.1 - pz * 1.9 + elapsedTime * 0.88;
        const ambientWaveH =
          Math.sin(w1) * 0.0055 + Math.sin(w2) * 0.0044 + Math.sin(w3) * 0.0026;
        let slopeX = Math.cos(w1) * 0.009 + Math.cos(w2) * -0.006 + Math.cos(w3) * 0.008;
        let slopeZ = Math.cos(w1) * 0.006 + Math.cos(w2) * 0.009 + Math.cos(w3) * -0.005;

        // C. Expanding surface wave rings (pellet splashes, koi gulps, finger wakes, fountain pulses).
        let ringWaveH = 0;
        let wavePushX = 0;
        let wavePushZ = 0;

        for (const ring of this.waveRings) {
          if (!ring.active) continue;
          const age = elapsedTime - ring.startTime;
          if (age < 0) continue;
          const frontR = age * ring.speed;
          const dx = px - ring.x;
          const dz = pz - ring.z;
          const dist = Math.hypot(dx, dz);
          const dr = dist - frontR;
          if (Math.abs(dr) > 0.85) continue;

          const env =
            (Math.exp(-dr * dr * 11.5) * Math.exp(-age * 1.12)) / (1 + frontR * 0.72);
          if (env < 0.003) continue;

          const waveCos = Math.cos(dr * 14.5);
          const waveSin = Math.sin(dr * 14.5);
          ringWaveH += env * waveCos * ring.strength * 0.042;

          if (dist > 0.03) {
            const invD = 1 / dist;
            const nx = dx * invD;
            const nz = dz * invD;
            // Outward radial Stokes drift as the wave crest rolls past the pellet.
            const radialPush = env * ring.strength * 1.15;
            wavePushX += nx * radialPush;
            wavePushZ += nz * radialPush;

            const radialSlope = -env * waveSin * ring.strength * 0.45;
            slopeX += nx * radialSlope;
            slopeZ += nz * radialSlope;

            // Gentle vertical kick into the buoyancy spring on strong passing crests.
            p.bobVelocity += env * waveCos * ring.strength * 1.6 * dt;
          }
        }

        // C2. Corner fountain outflow current & plunge-zone boiling turbulence.
        if (fountain) {
          const fdx = px - fountain.impactX;
          const fdz = pz - fountain.impactZ;
          const fDist = Math.hypot(fdx, fdz);
          if (fDist < fountain.disturbanceRadius) {
            const falloff = 1 - fDist / fountain.disturbanceRadius;
            const smooth = falloff * falloff;
            const nx = fDist > 0.03 ? fdx / fDist : fountain.flowDirX;
            const nz = fDist > 0.03 ? fdz / fDist : fountain.flowDirZ;
            const flowMag = POND_CONFIG.fountain.outflowSpeed * smooth * fountain.flowIntensity;
            // Blend radial outflow from impact with the spout's forward momentum.
            swirlX += (nx * 0.68 + fountain.flowDirX * 0.32) * flowMag;
            swirlZ += (nz * 0.68 + fountain.flowDirZ * 0.32) * flowMag;

            if (fDist < fountain.plungeRadius) {
              const boil = 1 - fDist / fountain.plungeRadius;
              p.bobVelocity +=
                Math.sin(elapsedTime * 15.5 + p.bobPhase) * boil * 2.1 * fountain.flowIntensity * dt;
              p.angularVelocity.y += boil * 3.2 * dt;
            }
          }
        }

        // D. Shallow koi surface wake swirl (gently rocks & swirls pellets near passing koi flanks).
        for (const koi of koiPositions) {
          if (koi.y < -0.45) continue;
          const dx = px - koi.x;
          const dz = pz - koi.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.14 && dist < 0.82) {
            const depthWeight = THREE.MathUtils.clamp((koi.y + 0.45) / 0.42, 0, 1);
            const falloff = 1 - dist / 0.82;
            const wake = falloff * falloff * depthWeight * koi.speed * 0.65;
            const nx = dx / dist;
            const nz = dz / dist;
            // Mix subtle outward displacement with tangential vortex swirl.
            wavePushX += (nx * 0.55 - nz * 0.45) * wake;
            wavePushZ += (nz * 0.55 + nx * 0.45) * wake;
            p.angularVelocity.y += wake * 1.4 * dt;
            p.bobVelocity += (Math.sin(elapsedTime * 9 + p.bobPhase) * 0.35 - 0.1) * wake * dt;
          }
        }

        // E. Hydrodynamic drag (linear + quadratic) relative to pond surface current.
        const relVx = p.velocity.x - swirlX;
        const relVz = p.velocity.y - swirlZ;
        const relSpeed = Math.hypot(relVx, relVz);
        const drag = cfg.waterLinearDrag + cfg.waterQuadraticDrag * relSpeed;
        const dragDecay = Math.exp(-drag * dt);

        p.velocity.x = swirlX + relVx * dragDecay + wavePushX * dt;
        p.velocity.y = swirlZ + relVz * dragDecay + wavePushZ * dt;

        p.position.x += p.velocity.x * dt;
        p.position.z += p.velocity.y * dt;

        // F. Softly guide floating pellets around lily pad edges & fountain stones so they stay edible.
        for (const pad of lilyPads) {
          const dx = p.position.x - pad.x;
          const dz = p.position.z - pad.z;
          const dist = Math.hypot(dx, dz);
          const minR = pad.radius * 0.92;
          if (dist < minR && dist > 0.001) {
            const nx = dx / dist;
            const nz = dz / dist;
            const overlap = minR - dist;
            p.position.x += nx * overlap * 0.55;
            p.position.z += nz * overlap * 0.55;
            const vn = p.velocity.x * nx + p.velocity.y * nz;
            if (vn < 0) {
              p.velocity.x -= nx * vn * 1.35;
              p.velocity.y -= nz * vn * 1.35;
            }
          }
        }

        if (fountain) {
          const sdx = p.position.x - fountain.stoneCenterX;
          const sdz = p.position.z - fountain.stoneCenterZ;
          const sDist = Math.hypot(sdx, sdz);
          const minR = fountain.stoneRadius + 0.08;
          if (sDist < minR && sDist > 0.001) {
            const nx = sdx / sDist;
            const nz = sdz / sDist;
            p.position.x = fountain.stoneCenterX + nx * minR;
            p.position.z = fountain.stoneCenterZ + nz * minR;
            const vn = p.velocity.x * nx + p.velocity.y * nz;
            if (vn < 0) {
              p.velocity.x -= nx * vn * 1.25;
              p.velocity.y -= nz * vn * 1.25;
            }
          }
        }

        // Keep floating pellets smoothly cushioned inside visible pond banks.
        if (p.position.z < minZ || p.position.z > maxZ) {
          p.position.z = PelletSystem.clampZ(bounds, p.position.z, inset);
          p.velocity.y *= -0.42;
        }
        const limX = pondHalfWidthAtZ(bounds, p.position.z) * inset;
        if (Math.abs(p.position.x) > limX) {
          p.position.x = Math.sign(p.position.x) * limX;
          p.velocity.x *= -0.42;
        }

        // Slide round the shoreline boulders (after the banks, so a pellet never ends up in one).
        for (const stone of boulders) {
          const dx = p.position.x - stone.x;
          const dz = p.position.z - stone.z;
          const dist = Math.hypot(dx, dz);
          const minR = stone.radius + cfg.boulderClearance;
          if (dist >= minR || dist < 0.001) continue;
          const nx = dx / dist;
          const nz = dz / dist;
          p.position.x = stone.x + nx * minR;
          p.position.z = stone.z + nz * minR;
          const vn = p.velocity.x * nx + p.velocity.y * nz;
          if (vn < 0) {
            p.velocity.x -= nx * vn * 1.25;
            p.velocity.y -= nz * vn * 1.25;
          }
        }

        // It does not drift under the shore ice either.
        const shelf = ice.at(p.position.x, p.position.z);
        if (shelf && shelf.depth > -ICE_ROOM) {
          const outward = p.velocity.x * shelf.outX + p.velocity.y * shelf.outZ;
          const wanted = POND_CONFIG.winter.shoreIce.keepOffSpeed * Math.min(1, (shelf.depth + ICE_ROOM) / ICE_ROOM);
          if (outward < wanted) {
            const push = (wanted - outward) * (1 - Math.exp(-8 * dt));
            p.velocity.x += shelf.outX * push;
            p.velocity.y += shelf.outZ * push;
          }
        }

        // G. Damped spring buoyancy + wave surface height + end-of-life gentle sinking.
        const sinkFrac = THREE.MathUtils.smoothstep(p.age, maxAge - 3, maxAge);
        const buoyancyAcc = -cfg.buoyancyStiffness * p.bobOffset - cfg.buoyancyDamping * p.bobVelocity;
        p.bobVelocity += buoyancyAcc * dt;
        p.bobOffset = THREE.MathUtils.clamp(p.bobOffset + p.bobVelocity * dt, -0.14, 0.14);

        p.position.y = 0.012 + ambientWaveH + ringWaveH + p.bobOffset - sinkFrac * 0.14;

        // H. Wave-driven surface rocking & damped yaw spin.
        const targetPitch = THREE.MathUtils.clamp(-slopeZ * 2.6 - p.velocity.y * 0.32, -0.55, 0.55);
        const targetRoll = THREE.MathUtils.clamp(slopeX * 2.6 + p.velocity.x * 0.32, -0.55, 0.55);
        p.rotation.x = THREE.MathUtils.lerp(p.rotation.x, targetPitch, Math.min(1, dt * 8.5));
        p.rotation.z = THREE.MathUtils.lerp(p.rotation.z, targetRoll, Math.min(1, dt * 8.5));
        p.angularVelocity.y *= Math.exp(-2.2 * dt);
        p.rotation.y += (p.angularVelocity.y + (relVx - relVz) * 0.6) * dt;
      }
    }

    // 2. Pairwise pellet-to-pellet physics: soft collisions + delicate meniscus clustering.
    const count = this.pellets.length;
    for (let i = 0; i < count; i++) {
      const a = this.pellets[i];
      if (!a.landed || a.capturedBy !== null) continue;
      for (let j = i + 1; j < count; j++) {
        const b = this.pellets[j];
        if (!b.landed || b.capturedBy !== null) continue;

        const dx = b.position.x - a.position.x;
        const dz = b.position.z - a.position.z;
        const distSq = dx * dx + dz * dz;
        if (distSq > 0.0784 || distSq < 1e-8) continue; // > 0.28^2

        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const nz = dz / dist;
        const minDist = (a.radius + b.radius) * 0.048;

        if (dist < minDist) {
          // Soft elastic separation so floating pellets never overlap.
          const overlap = (minDist - dist) * 0.5;
          a.position.x -= nx * overlap;
          a.position.z -= nz * overlap;
          b.position.x += nx * overlap;
          b.position.z += nz * overlap;

          const relVn = (b.velocity.x - a.velocity.x) * nx + (b.velocity.y - a.velocity.y) * nz;
          if (relVn < 0) {
            const impulse = -relVn * 0.45;
            a.velocity.x -= nx * impulse;
            a.velocity.y -= nz * impulse;
            b.velocity.x += nx * impulse;
            b.velocity.y += nz * impulse;
          }
        } else if (dist < 0.28) {
          // Subtle Cheerios-effect capillary meniscus attraction on calm water.
          const pull = (1 - dist / 0.28) * 0.042 * dt;
          a.velocity.x += nx * pull;
          a.velocity.y += nz * pull;
          b.velocity.x -= nx * pull;
          b.velocity.y -= nz * pull;
        }
      }
    }

    // 3. Write active pellets & their water-surface shadows to GPU InstancedMeshes.
    this.mesh.count = this.pellets.length;
    this.shadowMesh.count = this.pellets.length;

    for (let i = 0; i < this.pellets.length; i++) {
      const p = this.pellets[i];
      // Pellets swell slightly as they absorb water.
      const soakScale = p.landed ? 1 + Math.min(p.age * 0.015, 0.22) : 0.92;
      // Drawn into the mouth: shrinks as it disappears past the lips.
      const suckScale = 1 - p.swallow * p.swallow * 0.6;
      const s = p.radius * soakScale * suckScale;

      this.dummy.position.copy(p.position);
      this.dummy.rotation.set(p.rotation.x, p.rotation.y, p.rotation.z);
      this.dummy.scale.setScalar(s);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);

      // Natural earthy toasted-brown koi feed tones (koi-esa) floating on dark olive water.
      const tint = 0.86 + ((p.id * 19) % 10) * 0.025;
      this.color.setRGB(0.64 * tint, 0.44 * tint, 0.25 * tint);
      this.mesh.setColorAt(i, this.color);

      // Matching surface shadow (offset by the light's angle when airborne for crisp 3D height perception).
      const h = p.landed ? Math.max(0, p.position.y - 0.012) : Math.max(0, p.airHeight);
      const shadowScale = s * (p.landed ? 1.12 : 1.0 + h * 0.62);
      this.shadowDummy.position.set(
        p.position.x + this.shadowOffsetX * (p.landed ? 0.018 : h * 0.36),
        0.006,
        p.position.z + this.shadowOffsetZ * (p.landed ? 0.018 : h * 0.36),
      );
      this.shadowDummy.rotation.set(0, 0, 0);
      this.shadowDummy.scale.setScalar(shadowScale);
      this.shadowDummy.updateMatrix();
      this.shadowMesh.setMatrixAt(i, this.shadowDummy.matrix);

      const sinkFade = p.landed ? 1 - THREE.MathUtils.smoothstep(p.age, maxAge - 3, maxAge) : 1;
      const swallowFade = 1 - p.swallow;
      const baseAlpha = p.landed ? 0.22 : 0.38 / (1 + h * 0.68);
      this.shadowAlphas[i] = baseAlpha * sinkFade * swallowFade;
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
    this.shadowMesh.instanceMatrix.needsUpdate = true;
    this.shadowAlphaAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.shadowMesh.geometry.dispose();
    this.shadowMaterial.dispose();
  }

  private ensureCapacity(): boolean {
    const cfg = POND_CONFIG.pellets;
    if (this.pellets.length < cfg.maxActive) return true;
    // Recycle the oldest free-floating pellet if the cap is reached (never one a koi is eating).
    const oldest = this.pellets.findIndex((p) => p.capturedBy === null);
    if (oldest === -1) return false;
    this.pellets[oldest].alive = false;
    this.pellets.splice(oldest, 1);
    return true;
  }

  private createPellet(
    x: number,
    y0: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    tumbleScale: number,
  ): Pellet {
    return {
      id: this.nextId++,
      position: new THREE.Vector3(x, y0, z),
      velocity: new THREE.Vector2(vx, vz),
      airHeight: y0,
      airVelocity: vy,
      bobOffset: 0,
      bobVelocity: 0,
      skips: 0,
      bounces: 0,
      rotation: new THREE.Vector3(
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2,
      ),
      angularVelocity: new THREE.Vector3(
        (Math.random() - 0.5) * 10 * tumbleScale,
        (Math.random() - 0.5) * 8 * tumbleScale,
        (Math.random() - 0.5) * 10 * tumbleScale,
      ),
      landed: false,
      age: 0,
      radius: 0.85 + Math.random() * 0.32,
      alive: true,
      bobPhase: Math.random() * Math.PI * 2,
      capturedBy: null,
      swallow: 0,
    };
  }

  /** Distance from (ox, oz) along unit (dx, dz) to the visible trapezoid scaled by `inset`. */
  private distanceToBounds(
    ox: number,
    oz: number,
    dx: number,
    dz: number,
    bounds: PondBounds,
    inset: number,
  ): number {
    let tz = Infinity;
    if (dz > 1e-4) tz = (bounds.bottomZ * inset - oz) / dz;
    else if (dz < -1e-4) tz = (bounds.topZ * inset - oz) / dz;

    // The side edges slant: the half-width changes by `slope` per unit of z along the way.
    const slope =
      ((bounds.bottomHalfWidth - bounds.topHalfWidth) / (bounds.bottomZ - bounds.topZ)) * inset;
    const limX = pondHalfWidthAtZ(bounds, oz) * inset;
    const closingRight = dx - slope * dz;
    const closingLeft = -dx - slope * dz;
    const right = closingRight > 1e-4 ? (limX - ox) / closingRight : Infinity;
    const left = closingLeft > 1e-4 ? (limX + ox) / closingLeft : Infinity;

    return Math.max(0, Math.min(tz, right, left));
  }

  /** Clamps world z between the visible far and near water edges, scaled by `inset`. */
  private static clampZ(bounds: PondBounds, z: number, inset: number): number {
    return THREE.MathUtils.clamp(z, bounds.topZ * inset, bounds.bottomZ * inset);
  }

  /** Clamps world x between the visible side edges at world `z`, scaled by `inset`. */
  private static clampX(bounds: PondBounds, x: number, z: number, inset: number): number {
    const limX = pondHalfWidthAtZ(bounds, z) * inset;
    return THREE.MathUtils.clamp(x, -limX, limX);
  }
}
