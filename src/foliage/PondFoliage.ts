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
  offsetX: number;
  offsetZ: number;
  velX: number;
  velZ: number;
}

interface DriftingLeafItem {
  readonly mesh: THREE.Mesh;
  readonly shadowMesh: THREE.Mesh;
  readonly kind: 'ginkgo' | 'momiji';
  readonly phase: number;
  readonly spinSpeed: number;
  readonly driftBias: number;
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
    for (const leaf of this.leaves) {
      const dx = leaf.position.x - worldX;
      const dz = leaf.position.y - worldZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.05 && dist < 1.8) {
        const strength = (1 - dist / 1.8) * 0.42 * intensity;
        leaf.velocity.x += (dx / dist) * strength;
        leaf.velocity.y += (dz / dist) * strength;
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

  /** Animates gentle water bobbing, current drift, koi wake nudges, fountain outflow, and pond-bed shadow projection. */
  public update(
    deltaSeconds: number,
    elapsedTime: number,
    bounds: PondBounds,
    koiPositions: ReadonlyArray<{ x: number; y: number; z: number; speed: number }>,
    fountain?: Readonly<FountainDisturbance>,
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    const bedShadowY = -bounds.bedDepth + 0.09;

    // 1. Update tethered floating lily pads (spring back gently to their submerged stem anchor).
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

      const x = pad.anchorX + pad.offsetX + Math.sin(elapsedTime * 0.45 + pad.phase) * 0.025;
      const z = pad.anchorZ + pad.offsetZ + Math.cos(elapsedTime * 0.38 + pad.phase) * 0.025;
      const bob = Math.sin(elapsedTime * 1.3 + pad.phase) * 0.006;

      pad.mesh.position.set(x, 0.026 + bob, z);
      pad.mesh.rotation.y = pad.baseRotation + Math.sin(elapsedTime * 0.32 + pad.phase) * 0.05;
      pad.mesh.rotation.x = Math.sin(elapsedTime * 1.1 + pad.phase) * 0.025 + pad.velZ * 0.14;
      pad.mesh.rotation.z = Math.cos(elapsedTime * 0.95 + pad.phase) * 0.025 - pad.velX * 0.14;

      if (this.lilyPadColliders[idx]) {
        this.lilyPadColliders[idx].x = x;
        this.lilyPadColliders[idx].z = z;
      }

      pad.shadowMesh.position.set(
        x + this.sunOffsetX * bounds.bedDepth * 0.36,
        bedShadowY,
        z + this.sunOffsetZ * bounds.bedDepth * 0.36,
      );
      pad.shadowMesh.rotation.y = pad.mesh.rotation.y;
    }

    // 2. Update freely drifting autumn ginkgo & momiji leaves.
    const wrapX = bounds.halfWidth + 0.95;
    const wrapZ = bounds.halfHeight + 0.95;

    for (const leaf of this.leaves) {
      // Gentle swirling garden breeze + slow pond eddy current.
      const eddyX = -leaf.position.y * 0.02 + Math.sin(elapsedTime * 0.22 + leaf.phase) * 0.045 + 0.018 * leaf.driftBias;
      const eddyZ = leaf.position.x * 0.016 + Math.cos(elapsedTime * 0.19 + leaf.phase) * 0.042 + 0.012;

      leaf.velocity.x = THREE.MathUtils.lerp(leaf.velocity.x, eddyX, dt * 1.1);
      leaf.velocity.y = THREE.MathUtils.lerp(leaf.velocity.y, eddyZ, dt * 1.1);

      // Surface koi wakes gently push autumn leaves aside.
      for (const koi of koiPositions) {
        if (koi.y < -0.45) continue;
        const dx = leaf.position.x - koi.x;
        const dz = leaf.position.y - koi.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.04 && dist < 0.95) {
          const push = (1 - dist / 0.95) * 0.7 * koi.speed * dt;
          leaf.velocity.x += (dx / dist) * push;
          leaf.velocity.y += (dz / dist) * push;
        }
      }

      // Fountain outflow pushes drifting autumn leaves gracefully away from the splash & corner stones.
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
        }

        const sdx = leaf.position.x - fountain.stoneCenterX;
        const sdz = leaf.position.y - fountain.stoneCenterZ;
        const sDist = Math.hypot(sdx, sdz);
        const minR = fountain.stoneRadius + 0.18;
        if (sDist < minR && sDist > 0.001) {
          const nx = sdx / sDist;
          const nz = sdz / sDist;
          leaf.position.x = fountain.stoneCenterX + nx * minR;
          leaf.position.y = fountain.stoneCenterZ + nz * minR;
          leaf.velocity.x += nx * 0.18 * dt;
          leaf.velocity.y += nz * 0.18 * dt;
        }
      }

      leaf.position.x += leaf.velocity.x * dt;
      leaf.position.y += leaf.velocity.y * dt;
      leaf.rotation += (leaf.spinSpeed + (leaf.velocity.x - leaf.velocity.y) * 0.18) * dt;

      // Soft toroidal wrap off-screen so autumn leaves drift endlessly across the pond.
      if (leaf.position.x > wrapX) leaf.position.x = -wrapX + 0.1;
      if (leaf.position.x < -wrapX) leaf.position.x = wrapX - 0.1;
      if (leaf.position.y > wrapZ) leaf.position.y = -wrapZ + 0.1;
      if (leaf.position.y < -wrapZ) leaf.position.y = wrapZ - 0.1;

      const bobY = 0.02 + Math.sin(elapsedTime * 1.8 + leaf.phase) * 0.005;
      leaf.mesh.position.set(leaf.position.x, bobY, leaf.position.y);
      leaf.mesh.rotation.y = leaf.rotation;
      leaf.mesh.rotation.x = Math.sin(elapsedTime * 1.4 + leaf.phase) * 0.04;
      leaf.mesh.rotation.z = Math.cos(elapsedTime * 1.2 + leaf.phase) * 0.04;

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
    for (let i = 0; i < count; i++) {
      const c = clusters[i];
      const anchorX = c.nx * hw;
      const anchorZ = c.nz * hh;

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
        offsetX: 0,
        offsetZ: 0,
        velX: 0,
        velZ: 0,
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

    const spawnLeaf = (kind: 'ginkgo' | 'momiji', index: number) => {
      const mat =
        kind === 'ginkgo'
          ? ginkgoMats[index % ginkgoMats.length]
          : momijiMats[index % momijiMats.length];
      const scale = kind === 'ginkgo' ? 0.78 + rand() * 0.34 : 0.85 + rand() * 0.38;

      const mesh = new THREE.Mesh(leafGeo, mat);
      mesh.scale.setScalar(scale);
      mesh.renderOrder = 13;

      const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
      shadowMesh.scale.setScalar(scale * 1.05);
      shadowMesh.renderOrder = 2;

      this.surfaceGroup.add(mesh);
      this.shadowGroup.add(shadowMesh);

      const x = (rand() * 2 - 1) * bounds.halfWidth * 0.92;
      const z = (rand() * 2 - 1) * bounds.halfHeight * 0.92;

      this.leaves.push({
        mesh,
        shadowMesh,
        kind,
        phase: rand() * Math.PI * 2,
        spinSpeed: (rand() - 0.5) * 0.12,
        driftBias: rand() > 0.5 ? 1 : -0.6,
        position: new THREE.Vector2(x, z),
        velocity: new THREE.Vector2(0, 0),
        rotation: rand() * Math.PI * 2,
        scale,
      });
    };

    for (let i = 0; i < POND_CONFIG.foliage.ginkgoLeafCount; i++) {
      spawnLeaf('ginkgo', i);
    }
    for (let i = 0; i < POND_CONFIG.foliage.momijiLeafCount; i++) {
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
