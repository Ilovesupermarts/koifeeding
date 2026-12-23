import * as THREE from 'three';
import { createPaintedTexture } from '../utils/paintedTexture';

interface BubbleParticle {
  x: number;
  z: number;
  vx: number;
  vz: number;
  age: number;
  lifetime: number;
  baseScale: number;
  alive: boolean;
}

/**
 * Lightweight pooled translucent surface bubbles & foam rings spawned when a koi
 * gulps floating food at the water surface.
 */
export class BubbleSystem {
  public readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly texture: THREE.Texture;
  private readonly pool: BubbleParticle[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly maxCount = 144;

  constructor() {
    this.texture = this.createBubbleRingTexture();
    const geometry = new THREE.PlaneGeometry(0.11, 0.11);
    geometry.rotateX(-Math.PI / 2);

    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      opacity: 0.54,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    this.mesh = new THREE.InstancedMesh(geometry, this.material, this.maxCount);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.renderOrder = 15;
    // Instances move every frame; the lazily cached bounding sphere (computed while empty) would
    // otherwise cull them whenever the pond centre nears a frustum plane.
    this.mesh.frustumCulled = false;

    for (let i = 0; i < this.maxCount; i++) {
      this.pool.push({
        x: 0,
        z: 0,
        vx: 0,
        vz: 0,
        age: 0,
        lifetime: 1,
        baseScale: 1,
        alive: false,
      });
    }
  }

  /** Spawns a lively cluster of 5–9 varied surface bubbles when a koi gulps food at the meniscus. */
  public spawnGulpBurst(worldX: number, worldZ: number, intensity = 1): void {
    const count = 5 + Math.floor(Math.random() * 5);
    let spawned = 0;

    for (const b of this.pool) {
      if (b.alive) continue;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 0.18;
      b.x = worldX + Math.cos(a) * r;
      b.z = worldZ + Math.sin(a) * r;
      b.vx = Math.cos(a) * (0.12 + Math.random() * 0.24) * intensity;
      b.vz = Math.sin(a) * (0.12 + Math.random() * 0.24) * intensity;
      b.age = 0;
      b.lifetime = 0.75 + Math.random() * 1.35;
      b.baseScale = (0.38 + Math.random() * 0.82) * intensity;
      b.alive = true;
      spawned++;
      if (spawned >= count) break;
    }
  }

  /** Spawns 1–2 tiny fleeting meniscus bubbles when a fast flicked pellet plunges into the water. */
  public spawnSplashMicro(worldX: number, worldZ: number, intensity = 1): void {
    const count = intensity > 1.0 ? 2 : 1;
    let spawned = 0;

    for (const b of this.pool) {
      if (b.alive) continue;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 0.06;
      b.x = worldX + Math.cos(a) * r;
      b.z = worldZ + Math.sin(a) * r;
      b.vx = Math.cos(a) * (0.08 + Math.random() * 0.14) * intensity;
      b.vz = Math.sin(a) * (0.08 + Math.random() * 0.14) * intensity;
      b.age = 0;
      b.lifetime = 0.45 + Math.random() * 0.55;
      b.baseScale = (0.24 + Math.random() * 0.28) * Math.min(intensity, 1.25);
      b.alive = true;
      spawned++;
      if (spawned >= count) break;
    }
  }

  /** Spawns 1–2 fine aerated micro-bubbles drifting away from the fountain splash collar. */
  public spawnFountainBubble(
    worldX: number,
    worldZ: number,
    dirX: number,
    dirZ: number,
    intensity = 1,
  ): void {
    const count = Math.random() < 0.45 ? 2 : 1;
    let spawned = 0;

    for (const b of this.pool) {
      if (b.alive) continue;
      const a = Math.random() * Math.PI * 2;
      const speed = (0.14 + Math.random() * 0.24) * intensity;
      b.x = worldX;
      b.z = worldZ;
      // Blend outward radial dispersion with forward fountain outflow direction.
      b.vx = (Math.cos(a) * 0.55 + dirX * 0.65) * speed;
      b.vz = (Math.sin(a) * 0.55 + dirZ * 0.65) * speed;
      b.age = 0;
      b.lifetime = 0.65 + Math.random() * 1.15;
      b.baseScale = (0.26 + Math.random() * 0.48) * Math.min(intensity, 1.2);
      b.alive = true;
      spawned++;
      if (spawned >= count) break;
    }
  }

  public update(deltaSeconds: number): void {
    const dt = Math.min(deltaSeconds, 0.05);
    let visibleCount = 0;

    for (const b of this.pool) {
      if (!b.alive) continue;
      b.age += dt;
      if (b.age >= b.lifetime) {
        b.alive = false;
        continue;
      }

      b.vx *= 1 - dt * 2.4;
      b.vz *= 1 - dt * 2.4;
      b.x += b.vx * dt;
      b.z += b.vz * dt;

      const t = b.age / b.lifetime;
      // Smoothly swell then shrink/pop at the end.
      const envelope = Math.sin(Math.min(t * 5, 1) * Math.PI * 0.5) * (1 - Math.pow(t, 2.2));
      const scale = Math.max(0.001, b.baseScale * (0.7 + t * 0.55) * envelope);

      this.dummy.position.set(b.x, 0.022, b.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(visibleCount, this.dummy.matrix);
      visibleCount++;
    }

    this.mesh.count = visibleCount;
    if (visibleCount > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }

  private createBubbleRingTexture(): THREE.Texture {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    ctx.clearRect(0, 0, size, size);
    const c = size / 2;

    // Soft glass-like translucent water bubble dome + delicate rim & tiny sky glint.
    const fillGrad = ctx.createRadialGradient(c, c, size * 0.1, c, c, size * 0.38);
    fillGrad.addColorStop(0.0, 'rgba(220, 236, 226, 0.05)');
    fillGrad.addColorStop(0.75, 'rgba(225, 240, 232, 0.22)');
    fillGrad.addColorStop(0.95, 'rgba(240, 248, 244, 0.55)');
    fillGrad.addColorStop(1.0, 'rgba(240, 248, 244, 0.0)');
    ctx.fillStyle = fillGrad;
    ctx.beginPath();
    ctx.arc(c, c, size * 0.38, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.beginPath();
    ctx.arc(c - size * 0.11, c - size * 0.11, size * 0.065, 0, Math.PI * 2);
    ctx.fill();

    return createPaintedTexture(canvas);
  }
}
