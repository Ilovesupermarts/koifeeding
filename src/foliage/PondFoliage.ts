import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { FountainDisturbance, MoodPreset, PondBounds } from '../types/pond';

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
  readonly kind: 'ginkgo' | 'momiji';
  readonly phase: number;
  readonly spinSpeed: number;
  readonly radius: number;
  readonly mass: number;
  readonly courseSpeed: number;
  courseAngle: number;
  angularVelocity: number;
  position: THREE.Vector2;
  velocity: THREE.Vector2;
  rotation: number;
  scale: number;
}

/**
 * Creates botanical Japanese garden pond surface foliage:
 * - Floating lily pads (Suiren) clustered gracefully near the pond edges with occasional delicate lotus buds
 * - Drifting autumn ginkgo (Ichō) fan leaves in luminous gold
 * - Drifting autumn Japanese maple (Momiji) 7-lobed leaves in crimson, vermilion, and amber
 *
 * Floating leaves collide elastically with water-cushioned deflection, grazing spin, and persistent
 * course changes against one another, lily pad rims, and the corner fountain stonework.
 *
 * Surface foliage meshes belong to `surfaceGroup` (rendered crisp on top of water at y > 0),
 * while their depth-offset soft shadows belong to `shadowGroup` (rendered on the pond bed underneath
 * so water ripples organically refract the shadows!).
 */
export class PondFoliage {
  public readonly surfaceGroup = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  private readonly lilyPads: LilyPadItem[] = [];
  private readonly lilyPadColliders: Array<{ x: number; z: number; radius: number }> = [];
  private readonly leaves: DriftingLeafItem[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];

  private sunOffsetX = -0.35;
  private sunOffsetZ = 0.35;

  constructor(bounds: PondBounds, mood: MoodPreset) {
    this.updateSunOffset(mood);
    this.buildLilyPads(bounds);
    this.buildAutumnLeaves(bounds);
  }

  /** Zero-allocation read-only positions and radii of floating lily pads for pellet deflection. */
  public getLilyPadColliders(): ReadonlyArray<{ x: number; z: number; radius: number }> {
    return this.lilyPadColliders;
  }

  /** Gently nudges nearby drifting leaves and rocks lily pads when water is disturbed. */
  public applyTapImpulse(worldX: number, worldZ: number, intensity = 1): void {
    const courseBlend = Math.min(0.42, 0.24 * intensity);
    for (const leaf of this.leaves) {
      const dx = leaf.position.x - worldX;
      const dz = leaf.position.y - worldZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.05 && dist < 1.8) {
        const strength = (1 - dist / 1.8) * 0.42 * intensity;
        leaf.velocity.x += (dx / dist) * strength;
        leaf.velocity.y += (dz / dist) * strength;
        leaf.angularVelocity = THREE.MathUtils.clamp(
          leaf.angularVelocity + Math.sin(leaf.phase * 3.1) * strength * 0.85,
          -2.2,
          2.2,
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
   * Animates gentle water bobbing, current drift, koi wake nudges, fountain outflow,
   * floating leaf & lily-pad collisions with course deflection, and pond-bed shadow projection.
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

      // Soft stem tether spring + water drag.
      pad.velX += (-pad.offsetX * 1.4 - pad.velX * 2.4) * dt;
      pad.velZ += (-pad.offsetZ * 1.4 - pad.velZ * 2.4) * dt;
      pad.offsetX = THREE.MathUtils.clamp(pad.offsetX + pad.velX * dt, -0.35, 0.35);
      pad.offsetZ = THREE.MathUtils.clamp(pad.offsetZ + pad.velZ * dt, -0.35, 0.35);

      pad.worldX = pad.anchorX + pad.offsetX + Math.sin(elapsedTime * 0.45 + pad.phase) * 0.025;
      pad.worldZ = pad.anchorZ + pad.offsetZ + Math.cos(elapsedTime * 0.38 + pad.phase) * 0.025;
    }

    // 1b. Resolve soft lily-pad-to-lily-pad rim contacts so cluster pads bump instead of clipping.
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
              const jn = (-(1 + 0.35) * relVn) / invSum;
              a.velX -= nx * jn * invA;
              a.velZ -= nz * jn * invA;
              b.velX += nx * jn * invB;
              b.velZ += nz * jn * invB;
            }
          }
        }
      }
    }

    // 2. Integrate freely drifting autumn ginkgo & momiji leaves along currents & persistent courses.
    const wrapX = bounds.halfWidth + 0.95;
    const wrapZ = bounds.halfHeight + 0.95;
    const dragAlpha = 1 - Math.exp(-cfg.leafWaterDrag * dt);
    const angularDragAlpha = 1 - Math.exp(-cfg.leafAngularDrag * dt);

    for (const leaf of this.leaves) {
      // Gentle slow meander on each leaf's individual drift heading.
      leaf.courseAngle += Math.sin(elapsedTime * 0.18 + leaf.phase) * 0.12 * dt;

      // Ambient pond swirl + leaf's persistent course vector (which turns on collisions).
      const eddyX = -leaf.position.y * 0.014;
      const eddyZ = leaf.position.x * 0.012;
      const targetVx = eddyX + Math.cos(leaf.courseAngle) * leaf.courseSpeed;
      const targetVz = eddyZ + Math.sin(leaf.courseAngle) * leaf.courseSpeed;

      leaf.velocity.x += (targetVx - leaf.velocity.x) * dragAlpha;
      leaf.velocity.y += (targetVz - leaf.velocity.y) * dragAlpha;

      // Surface koi wakes gently push autumn leaves aside and subtly alter their course.
      for (const koi of koiPositions) {
        if (koi.y < -0.45) continue;
        const dx = leaf.position.x - koi.x;
        const dz = leaf.position.y - koi.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.04 && dist < 0.95) {
          const push = (1 - dist / 0.95) * 0.7 * koi.speed * dt;
          const nx = dx / dist;
          const nz = dz / dist;
          leaf.velocity.x += (nx * 0.78 - nz * 0.22) * push;
          leaf.velocity.y += (nz * 0.78 + nx * 0.22) * push;
          leaf.angularVelocity = THREE.MathUtils.clamp(
            leaf.angularVelocity + push * 1.15 * (leaf.phase > Math.PI ? 1 : -1),
            -2.2,
            2.2,
          );
          this.redirectCourse(leaf, Math.min(0.35, push * 1.4));
        }
      }

      // Fountain outflow pushes drifting autumn leaves gracefully away from the splash zone.
      if (fountain) {
        const fdx = leaf.position.x - fountain.impactX;
        const fdz = leaf.position.y - fountain.impactZ;
        const fDist = Math.hypot(fdx, fdz);
        if (fDist < fountain.disturbanceRadius) {
          const falloff = 1 - fDist / fountain.disturbanceRadius;
          const push = falloff * falloff * 1.15 * fountain.flowIntensity * dt;
          const nx = fDist > 0.04 ? fdx / fDist : fountain.flowDirX;
          const nz = fDist > 0.04 ? fdz / fDist : fountain.flowDirZ;
          leaf.velocity.x += (nx * 0.65 + fountain.flowDirX * 0.35) * push;
          leaf.velocity.y += (nz * 0.65 + fountain.flowDirZ * 0.35) * push;
          this.redirectCourse(leaf, Math.min(0.45, falloff * dt * 1.8));
        }
      }

      leaf.position.x += leaf.velocity.x * dt;
      leaf.position.y += leaf.velocity.y * dt;

      // Damped rotational spin settles organically back toward ambient drift rotation.
      leaf.angularVelocity += (leaf.spinSpeed - leaf.angularVelocity) * angularDragAlpha;
      leaf.rotation += (leaf.angularVelocity + (leaf.velocity.x - leaf.velocity.y) * 0.14) * dt;

      // Soft toroidal wrap off-screen so autumn leaves drift endlessly across the pond.
      if (leaf.position.x > wrapX) leaf.position.x = -wrapX + 0.1;
      if (leaf.position.x < -wrapX) leaf.position.x = wrapX - 0.1;
      if (leaf.position.y > wrapZ) leaf.position.y = -wrapZ + 0.1;
      if (leaf.position.y < -wrapZ) leaf.position.y = wrapZ - 0.1;
    }

    // 3. Resolve floating leaf-to-leaf, leaf-to-lily-pad, and leaf-to-fountain-stone collisions.
    //    Impulses, grazing spin, and course changes apply on pass 0; remaining passes guarantee zero overlap.
    const leafCount = this.leaves.length;
    const iterations = cfg.leafCollisionIterations;

    for (let iter = 0; iter < iterations; iter++) {
      // 3a. Pairwise drifting leaf ↔ drifting leaf collisions.
      for (let i = 0; i < leafCount; i++) {
        const a = this.leaves[i];
        for (let j = i + 1; j < leafCount; j++) {
          const b = this.leaves[j];
          const dx = b.position.x - a.position.x;
          const dz = b.position.y - a.position.y;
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

          a.position.x -= nx * overlap * (invA / invSum);
          a.position.y -= nz * overlap * (invA / invSum);
          b.position.x += nx * overlap * (invB / invSum);
          b.position.y += nz * overlap * (invB / invSum);

          if (iter === 0) {
            const tx = -nz;
            const tz = nx;
            const rvx = b.velocity.x - a.velocity.x;
            const rvz = b.velocity.y - a.velocity.y;
            const vn = rvx * nx + rvz * nz;
            const vt = rvx * tx + rvz * tz;

            if (vn < 0.025) {
              const sepSpeed = Math.max(-(1 + cfg.leafRestitution) * vn, cfg.leafDeflectionImpulse);
              const jn = sepSpeed / invSum;
              a.velocity.x -= nx * jn * invA;
              a.velocity.y -= nz * jn * invA;
              b.velocity.x += nx * jn * invB;
              b.velocity.y += nz * jn * invB;

              // Glancing side-slip ensures even head-on drifting leaves swing smoothly past each other.
              const glanceSign =
                Math.abs(vt) > 0.008 ? Math.sign(vt) : a.phase >= b.phase ? 1 : -1;
              const jt = (cfg.leafDeflectionImpulse * 0.55 * glanceSign) / invSum;
              a.velocity.x -= tx * jt * invA;
              a.velocity.y -= tz * jt * invA;
              b.velocity.x += tx * jt * invB;
              b.velocity.y += tz * jt * invB;

              // Right-handed Y-axis torque: grazing contact spins both leaves naturally as they brush past.
              const spinKick =
                -(vt * 0.95 + glanceSign * cfg.leafDeflectionImpulse * 0.55) *
                cfg.leafSpinFromCollision;
              a.angularVelocity = THREE.MathUtils.clamp(
                a.angularVelocity + spinKick * (invA / invSum),
                -2.2,
                2.2,
              );
              b.angularVelocity = THREE.MathUtils.clamp(
                b.angularVelocity + spinKick * (invB / invSum),
                -2.2,
                2.2,
              );

              this.redirectCourse(a, cfg.leafCourseBlend);
              this.redirectCourse(b, cfg.leafCourseBlend);
            }
          }
        }
      }

      // 3b. Drifting leaf ↔ floating lily pad rim collisions.
      for (let i = 0; i < leafCount; i++) {
        const leaf = this.leaves[i];
        for (let pIdx = 0; pIdx < padCount; pIdx++) {
          const pad = this.lilyPads[pIdx];
          const dx = leaf.position.x - pad.worldX;
          const dz = leaf.position.y - pad.worldZ;
          const minDist = leaf.radius + pad.radius;
          const distSq = dx * dx + dz * dz;
          if (distSq >= minDist * minDist) continue;

          const dist = Math.sqrt(distSq);
          let nx: number;
          let nz: number;
          if (dist > 1e-5) {
            nx = dx / dist;
            nz = dz / dist;
          } else {
            nx = Math.cos(leaf.phase);
            nz = Math.sin(leaf.phase);
          }

          const overlap = minDist - dist;
          const nextPadOffsetX = THREE.MathUtils.clamp(pad.offsetX - nx * overlap * 0.08, -0.35, 0.35);
          const nextPadOffsetZ = THREE.MathUtils.clamp(pad.offsetZ - nz * overlap * 0.08, -0.35, 0.35);
          const padShiftX = nextPadOffsetX - pad.offsetX;
          const padShiftZ = nextPadOffsetZ - pad.offsetZ;
          pad.worldX += padShiftX;
          pad.worldZ += padShiftZ;
          pad.offsetX = nextPadOffsetX;
          pad.offsetZ = nextPadOffsetZ;

          leaf.position.x += nx * overlap + padShiftX;
          leaf.position.y += nz * overlap + padShiftZ;

          if (iter === 0) {
            const tx = -nz;
            const tz = nx;
            const rvx = leaf.velocity.x - pad.velX;
            const rvz = leaf.velocity.y - pad.velZ;
            const vn = rvx * nx + rvz * nz;
            const vt = rvx * tx + rvz * tz;

            if (vn < 0.025) {
              const bounce = Math.max(
                -(1 + cfg.leafRestitution * 0.88) * vn,
                cfg.leafDeflectionImpulse * 0.9,
              );
              const glanceSign =
                Math.abs(vt) > 0.008 ? Math.sign(vt) : leaf.phase >= pad.phase ? 1 : -1;
              const slide = cfg.leafDeflectionImpulse * 0.65 * glanceSign;

              leaf.velocity.x += nx * bounce + tx * slide;
              leaf.velocity.y += nz * bounce + tz * slide;

              // Gently sway the tethered lily pad on leaf contact.
              pad.velX -= nx * bounce * 0.12;
              pad.velZ -= nz * bounce * 0.12;

              // Grazing rim spin on the drifting leaf.
              const spinKick =
                -(vt * 0.85 + glanceSign * cfg.leafDeflectionImpulse * 0.45) *
                cfg.leafSpinFromCollision *
                0.85;
              leaf.angularVelocity = THREE.MathUtils.clamp(leaf.angularVelocity + spinKick, -2.2, 2.2);

              this.redirectCourse(leaf, cfg.leafCourseBlend);
            }
          }
        }
      }

      // 3c. Drifting leaf ↔ corner fountain stone collisions.
      if (fountain) {
        for (let i = 0; i < leafCount; i++) {
          const leaf = this.leaves[i];
          const sdx = leaf.position.x - fountain.stoneCenterX;
          const sdz = leaf.position.y - fountain.stoneCenterZ;
          const minR = fountain.stoneRadius + leaf.radius + 0.04;
          const sDistSq = sdx * sdx + sdz * sdz;
          if (sDistSq >= minR * minR) continue;

          const sDist = Math.sqrt(sDistSq);
          const nx = sDist > 1e-5 ? sdx / sDist : fountain.flowDirX;
          const nz = sDist > 1e-5 ? sdz / sDist : fountain.flowDirZ;
          leaf.position.x = fountain.stoneCenterX + nx * minR;
          leaf.position.y = fountain.stoneCenterZ + nz * minR;

          if (iter === 0) {
            const tx = -nz;
            const tz = nx;
            const vn = leaf.velocity.x * nx + leaf.velocity.y * nz;
            const vt = leaf.velocity.x * tx + leaf.velocity.y * tz;
            if (vn < 0.025) {
              const bounce = Math.max(-(1 + 0.4) * vn, cfg.leafDeflectionImpulse);
              const glanceSign = Math.abs(vt) > 0.008 ? Math.sign(vt) : 1;
              leaf.velocity.x += nx * bounce + tx * (cfg.leafDeflectionImpulse * 0.55 * glanceSign);
              leaf.velocity.y += nz * bounce + tz * (cfg.leafDeflectionImpulse * 0.55 * glanceSign);
              leaf.angularVelocity = THREE.MathUtils.clamp(
                leaf.angularVelocity - vt * cfg.leafSpinFromCollision * 0.75,
                -2.2,
                2.2,
              );
              this.redirectCourse(leaf, cfg.leafCourseBlend);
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
    for (const leaf of this.leaves) {
      const bobY = 0.02 + Math.sin(elapsedTime * 1.8 + leaf.phase) * 0.005;
      leaf.mesh.position.set(leaf.position.x, bobY, leaf.position.y);
      leaf.mesh.rotation.y = leaf.rotation;
      leaf.mesh.rotation.x =
        Math.sin(elapsedTime * 1.4 + leaf.phase) * 0.04 +
        THREE.MathUtils.clamp(leaf.velocity.y * 0.18, -0.09, 0.09);
      leaf.mesh.rotation.z =
        Math.cos(elapsedTime * 1.2 + leaf.phase) * 0.04 -
        THREE.MathUtils.clamp(leaf.velocity.x * 0.18, -0.09, 0.09);

      leaf.shadowMesh.position.set(
        leaf.position.x + this.sunOffsetX * bounds.bedDepth * 0.36,
        bedShadowY + 0.01,
        leaf.position.y + this.sunOffsetZ * bounds.bedDepth * 0.36,
      );
      leaf.shadowMesh.rotation.y = leaf.rotation;
    }
  }

  public applyMood(mood: MoodPreset): void {
    this.updateSunOffset(mood);
  }

  public dispose(): void {
    for (const t of this.disposableTextures) t.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const g of this.disposableGeometries) g.dispose();
  }

  /** Smoothly turns a leaf's persistent drift heading toward its current post-collision velocity. */
  private redirectCourse(leaf: DriftingLeafItem, blend: number): void {
    const speed = Math.hypot(leaf.velocity.x, leaf.velocity.y);
    if (speed < 0.012) return;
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
  private buildAutumnLeaves(bounds: PondBounds): void {
    const ginkgoTex1 = this.createGinkgoLeafTexture('#e8bc38', '#c88c1e');
    const ginkgoTex2 = this.createGinkgoLeafTexture('#f3cf52', '#d49d27');
    const momijiTex1 = this.createMomijiLeafTexture('#c8281c', '#7f1210');
    const momijiTex2 = this.createMomijiLeafTexture('#df4b1f', '#a62214');
    const momijiTex3 = this.createMomijiLeafTexture('#d97822', '#9e2e16');
    const leafShadowTex = this.createSoftCircleShadowTexture(0.36);

    this.disposableTextures.push(
      ginkgoTex1,
      ginkgoTex2,
      momijiTex1,
      momijiTex2,
      momijiTex3,
      leafShadowTex,
    );

    const leafGeo = new THREE.PlaneGeometry(0.46, 0.46, 3, 3);
    leafGeo.rotateX(-Math.PI / 2);
    // Gentle organic curl along leaf edges so leaves look lightweight and dry on the water.
    const pos = leafGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, (x * x + z * z) * 0.24);
    }
    leafGeo.computeVertexNormals();

    const shadowGeo = new THREE.PlaneGeometry(0.48, 0.48);
    shadowGeo.rotateX(-Math.PI / 2);
    this.disposableGeometries.push(leafGeo, shadowGeo);

    const makeLeafMat = (map: THREE.Texture) => {
      const m = new THREE.MeshStandardMaterial({
        map,
        transparent: true,
        alphaTest: 0.14,
        roughness: 0.62,
        metalness: 0.02,
        side: THREE.DoubleSide,
      });
      this.disposableMaterials.push(m);
      return m;
    };

    const ginkgoMats = [makeLeafMat(ginkgoTex1), makeLeafMat(ginkgoTex2)];
    const momijiMats = [makeLeafMat(momijiTex1), makeLeafMat(momijiTex2), makeLeafMat(momijiTex3)];
    const shadowMat = new THREE.MeshBasicMaterial({
      map: leafShadowTex,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });
    this.disposableMaterials.push(shadowMat);

    let seed = 8821;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const cfg = POND_CONFIG.foliage;
    const approxFountainX = bounds.halfWidth - 0.55;
    const approxFountainZ = -bounds.halfHeight + 0.55;
    const approxFountainR = POND_CONFIG.fountain.stoneObstacleRadius + 0.35;

    const isClearSpawn = (cx: number, cz: number, radius: number, margin: number): boolean => {
      if (Math.hypot(cx - approxFountainX, cz - approxFountainZ) < approxFountainR + radius + margin) {
        return false;
      }
      for (const pad of this.lilyPads) {
        if (Math.hypot(cx - pad.anchorX, cz - pad.anchorZ) < pad.radius + radius + margin) {
          return false;
        }
      }
      for (const other of this.leaves) {
        if (Math.hypot(cx - other.position.x, cz - other.position.y) < other.radius + radius + margin) {
          return false;
        }
      }
      return true;
    };

    const spawnLeaf = (kind: 'ginkgo' | 'momiji', index: number) => {
      const mat =
        kind === 'ginkgo'
          ? ginkgoMats[index % ginkgoMats.length]
          : momijiMats[index % momijiMats.length];
      const scale = kind === 'ginkgo' ? 0.78 + rand() * 0.34 : 0.85 + rand() * 0.38;
      const radius =
        (kind === 'ginkgo' ? cfg.ginkgoCollisionRadius : cfg.momijiCollisionRadius) * scale;

      const mesh = new THREE.Mesh(leafGeo, mat);
      mesh.scale.setScalar(scale);
      mesh.renderOrder = 13;

      const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
      shadowMesh.scale.setScalar(scale * 1.05);
      shadowMesh.renderOrder = 2;

      this.surfaceGroup.add(mesh);
      this.shadowGroup.add(shadowMesh);

      let x = (rand() * 2 - 1) * bounds.halfWidth * 0.92;
      let z = (rand() * 2 - 1) * bounds.halfHeight * 0.92;
      for (let attempt = 0; attempt < 48; attempt++) {
        const candX = (rand() * 2 - 1) * bounds.halfWidth * 0.92;
        const candZ = (rand() * 2 - 1) * bounds.halfHeight * 0.92;
        if (isClearSpawn(candX, candZ, radius, attempt < 28 ? 0.14 : 0.03)) {
          x = candX;
          z = candZ;
          break;
        }
      }

      const spinSpeed = (rand() - 0.5) * 0.12;
      const courseAngle = rand() * Math.PI * 2;
      const courseSpeed = 0.056 + rand() * 0.026;

      this.leaves.push({
        mesh,
        shadowMesh,
        kind,
        phase: rand() * Math.PI * 2,
        spinSpeed,
        radius,
        mass: scale * scale,
        courseSpeed,
        courseAngle,
        angularVelocity: spinSpeed,
        position: new THREE.Vector2(x, z),
        velocity: new THREE.Vector2(
          Math.cos(courseAngle) * courseSpeed,
          Math.sin(courseAngle) * courseSpeed,
        ),
        rotation: rand() * Math.PI * 2,
        scale,
      });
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
  private createGinkgoLeafTexture(lightGold: string, deepGold: string): THREE.CanvasTexture {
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

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  /** Paints an authentic finely serrated 7-lobed Japanese maple (Momiji / Acer palmatum) leaf. */
  private createMomijiLeafTexture(brightRed: string, deepRed: string): THREE.CanvasTexture {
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

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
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

  private updateSunOffset(mood: MoodPreset): void {
    const [sx, sy, sz] = mood.sunDirection;
    const invY = 1 / Math.max(Math.abs(sy), 0.25);
    this.sunOffsetX = -sx * invY;
    this.sunOffsetZ = -sz * invY;
  }
}
