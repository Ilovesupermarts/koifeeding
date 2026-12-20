import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { Pellet, PondBounds } from '../types/pond';

/**
 * Manages tap-scattered koi food pellets:
 * - Airborne toss arc (staggered 80–220 ms landing for natural hand-tossed feel)
 * - Floating bobbing, gentle surface current drift, and slight softening expansion
 * - Rendered via a single InstancedMesh for near-zero mobile GPU overhead
 */
export class PelletSystem {
  public readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly pellets: Pellet[] = [];
  private nextId = 1;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  constructor() {
    const geometry = new THREE.SphereGeometry(0.044, 10, 8);
    // Slightly oblate natural floating koi-esa pellet shape.
    geometry.scale(1.0, 0.72, 1.0);

    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.04,
    });

    this.mesh = new THREE.InstancedMesh(geometry, this.material, POND_CONFIG.pellets.maxActive);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.renderOrder = 14;
    // Instances move every frame; the lazily cached bounding sphere (computed while empty) would
    // otherwise cull them whenever the pond centre nears a frustum plane.
    this.mesh.frustumCulled = false;
  }

  /** Read-only view of all active pellets for the Koi AI. */
  public get activePellets(): readonly Pellet[] {
    return this.pellets;
  }

  /**
   * Scatters a small cluster of food pellets around a world tap point.
   *
   * @param worldX World X coordinate on the water surface
   * @param worldZ World Z coordinate on the water surface
   * @param count Number of pellets to scatter (defaults to 3–6)
   */
  public scatter(worldX: number, worldZ: number, count?: number): void {
    const cfg = POND_CONFIG.pellets;
    const spawnCount =
      count ??
      cfg.tapScatterMin + Math.floor(Math.random() * (cfg.tapScatterMax - cfg.tapScatterMin + 1));

    for (let i = 0; i < spawnCount; i++) {
      // Recycle the oldest free-floating pellet if the cap is reached (never one a koi is eating).
      if (this.pellets.length >= cfg.maxActive) {
        const oldest = this.pellets.findIndex((p) => p.capturedBy === null);
        if (oldest === -1) break;
        this.pellets[oldest].alive = false;
        this.pellets.splice(oldest, 1);
      }

      const angle = Math.random() * Math.PI * 2;
      const dist = Math.sqrt(Math.random()) * cfg.tapSpreadRadius * (count === 1 ? 0.32 : 1.0);
      const px = worldX + Math.cos(angle) * dist;
      const pz = worldZ + Math.sin(angle) * dist;

      // Stagger airborne height so pellets splash down naturally over ~70–210 ms.
      const airHeight = 0.22 + i * 0.14 + Math.random() * 0.25;
      const pellet: Pellet = {
        id: this.nextId++,
        position: new THREE.Vector3(px, airHeight, pz),
        velocity: new THREE.Vector2((Math.random() - 0.5) * 0.12, (Math.random() - 0.5) * 0.12),
        airHeight,
        airVelocity: -1.8 - Math.random() * 0.7,
        landed: false,
        age: 0,
        radius: 0.85 + Math.random() * 0.32,
        alive: true,
        bobPhase: Math.random() * Math.PI * 2,
        capturedBy: null,
        swallow: 0,
      };
      this.pellets.push(pellet);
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
   * Steps airborne drops, splash detection, gentle drift, and updates the GPU instance buffer.
   */
  public update(
    deltaSeconds: number,
    elapsedTime: number,
    bounds: PondBounds,
    onSplash: (worldX: number, worldZ: number) => void,
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    const maxAge = POND_CONFIG.pellets.maxAgeSeconds;

    for (let i = this.pellets.length - 1; i >= 0; i--) {
      const p = this.pellets[i];
      if (!p.alive) {
        this.pellets.splice(i, 1);
        continue;
      }

      if (!p.landed) {
        p.airVelocity -= 9.5 * dt;
        p.airHeight += p.airVelocity * dt;
        p.position.y = Math.max(0.012, p.airHeight);

        if (p.airHeight <= 0) {
          p.landed = true;
          p.airHeight = 0;
          p.position.y = 0.012;
          onSplash(p.position.x, p.position.z);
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

        // Gentle circular pond micro-current + damping.
        const currentX = -p.position.z * 0.012 + Math.sin(elapsedTime * 0.35 + p.bobPhase) * 0.014;
        const currentZ = p.position.x * 0.012 + Math.cos(elapsedTime * 0.28 + p.bobPhase) * 0.014;
        p.velocity.x = THREE.MathUtils.lerp(p.velocity.x, currentX, dt * 1.4);
        p.velocity.y = THREE.MathUtils.lerp(p.velocity.y, currentZ, dt * 1.4);

        p.position.x += p.velocity.x * dt;
        p.position.z += p.velocity.y * dt;

        // Keep floating pellets gently inside visible water bounds.
        const limX = bounds.halfWidth * 0.94;
        const limZ = bounds.halfHeight * 0.94;
        if (Math.abs(p.position.x) > limX) {
          p.position.x = Math.sign(p.position.x) * limX;
          p.velocity.x *= -0.5;
        }
        if (Math.abs(p.position.z) > limZ) {
          p.position.z = Math.sign(p.position.z) * limZ;
          p.velocity.y *= -0.5;
        }

        // Subtle surface bobbing & gradual sinking at end of lifetime.
        const sinkFrac = THREE.MathUtils.smoothstep(p.age, maxAge - 3, maxAge);
        p.position.y = 0.012 + Math.sin(elapsedTime * 3.1 + p.bobPhase) * 0.008 - sinkFrac * 0.14;
      }
    }

    // Write active pellets to InstancedMesh.
    this.mesh.count = this.pellets.length;
    for (let i = 0; i < this.pellets.length; i++) {
      const p = this.pellets[i];
      // Pellets swell slightly as they absorb water.
      const soakScale = p.landed ? 1 + Math.min(p.age * 0.015, 0.22) : 0.92;
      // Drawn into the mouth: shrinks as it disappears past the lips.
      const suckScale = 1 - p.swallow * p.swallow * 0.6;
      const s = p.radius * soakScale * suckScale;

      this.dummy.position.copy(p.position);
      this.dummy.rotation.set(p.bobPhase * 0.2, p.bobPhase + p.age * 0.3, 0);
      this.dummy.scale.setScalar(s);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);

      // Natural earthy toasted-brown koi feed tones (koi-esa) floating on dark olive water.
      const tint = 0.86 + ((p.id * 19) % 10) * 0.025;
      this.color.setRGB(0.64 * tint, 0.44 * tint, 0.25 * tint);
      this.mesh.setColorAt(i, this.color);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
