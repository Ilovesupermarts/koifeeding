import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';

interface SinkingLeaf {
  readonly surfaceMesh: THREE.Mesh;
  readonly surfaceMaterial: THREE.MeshStandardMaterial;
  readonly deepMesh: THREE.Mesh;
  readonly deepMaterial: THREE.MeshStandardMaterial;
  active: boolean;
  age: number;
  x: number;
  z: number;
  depth: number;
  yaw: number;
  phase: number;
}

const SURFACE_ALPHA_TEST = 0.14;
/** Colour multiplier of a leaf seen through deep water (white at the surface). */
const DEEP_TINT = new THREE.Color(0.2, 0.36, 0.34);
const WHITE = new THREE.Color(1, 1, 1);

/**
 * Waterlogged leaves: a leaf that has floated long enough slips under the surface (its dry
 * surface-scene mesh cross-fades into a refracted underwater-scene mesh), then rocks slowly
 * down and dissolves into the depths. This keeps the number of floating leaves bounded.
 */
export class SinkingLeaves {
  public readonly surfaceGroup = new THREE.Group();
  /** Belongs in the underwater scene. */
  public readonly deepGroup = new THREE.Group();
  private readonly slots: SinkingLeaf[] = [];
  private warmedUp = false;

  constructor(geometry: THREE.BufferGeometry, surfaceMaterial: THREE.MeshStandardMaterial) {
    for (let i = 0; i < POND_CONFIG.foliage.falling.maxSinking; i++) {
      const topMaterial = surfaceMaterial.clone();
      // Material.clone() drops shader patches: carry the underside shading over.
      topMaterial.onBeforeCompile = surfaceMaterial.onBeforeCompile;
      topMaterial.customProgramCacheKey = surfaceMaterial.customProgramCacheKey;
      topMaterial.depthWrite = false;
      const deepMaterial = topMaterial.clone();
      deepMaterial.onBeforeCompile = surfaceMaterial.onBeforeCompile;
      deepMaterial.customProgramCacheKey = surfaceMaterial.customProgramCacheKey;
      deepMaterial.alphaTest = 0;

      // Drawn fully transparent in the first frame so the shaders compile at startup.
      topMaterial.opacity = 0;
      deepMaterial.opacity = 0;
      const surfaceMesh = new THREE.Mesh(geometry, topMaterial);
      surfaceMesh.renderOrder = 13;
      const deepMesh = new THREE.Mesh(geometry, deepMaterial);
      this.surfaceGroup.add(surfaceMesh);
      this.deepGroup.add(deepMesh);
      this.slots.push({
        surfaceMesh,
        surfaceMaterial: topMaterial,
        deepMesh,
        deepMaterial,
        active: false,
        age: 0,
        x: 0,
        z: 0,
        depth: 0,
        yaw: 0,
        phase: 0,
      });
    }
  }

  public get hasRoom(): boolean {
    return this.slots.some((s) => !s.active);
  }

  /** Takes over a floating leaf's mesh pose; the caller removes the floating leaf. */
  public sink(from: THREE.Mesh, yaw: number, phase: number): void {
    const leaf = this.slots.find((s) => !s.active);
    if (!leaf) return;
    const map = (from.material as THREE.MeshStandardMaterial).map;
    leaf.surfaceMaterial.map = map;
    leaf.deepMaterial.map = map;
    for (const mesh of [leaf.surfaceMesh, leaf.deepMesh]) {
      mesh.position.copy(from.position);
      mesh.quaternion.copy(from.quaternion);
      mesh.scale.copy(from.scale);
      mesh.visible = true;
    }
    leaf.active = true;
    leaf.age = 0;
    leaf.depth = 0;
    leaf.x = from.position.x;
    leaf.z = from.position.z;
    leaf.yaw = yaw;
    leaf.phase = phase;
    this.sync(leaf);
  }

  public update(dt: number): void {
    const cfg = POND_CONFIG.foliage.falling;
    for (const leaf of this.slots) {
      if (!leaf.active) {
        if (this.warmedUp) {
          leaf.surfaceMesh.visible = false;
          leaf.deepMesh.visible = false;
        }
        continue;
      }
      leaf.age += dt;
      // It hangs just under the surface while soaking through, then sinks steadily.
      leaf.depth += cfg.sinkSpeed * THREE.MathUtils.smoothstep(leaf.age, 0, cfg.submergeTime * 1.6) * dt;
      if (leaf.depth >= cfg.sinkFadeEnd) {
        leaf.active = false;
        leaf.surfaceMesh.visible = false;
        leaf.deepMesh.visible = false;
        continue;
      }
      this.sync(leaf);
    }
    this.warmedUp = true;
  }

  public dispose(): void {
    for (const leaf of this.slots) {
      leaf.surfaceMaterial.dispose();
      leaf.deepMaterial.dispose();
    }
  }

  private sync(leaf: SinkingLeaf): void {
    const cfg = POND_CONFIG.foliage.falling;
    const { age, depth, phase, surfaceMesh, deepMesh } = leaf;

    const dry = 1 - THREE.MathUtils.smoothstep(age, 0.15 * cfg.submergeTime, cfg.submergeTime);
    surfaceMesh.visible = dry > 0.003;
    leaf.surfaceMaterial.opacity = dry;
    leaf.surfaceMaterial.alphaTest = Math.max(SURFACE_ALPHA_TEST * dry, 1e-4);

    // Slow rocking from side to side, growing as it leaves the surface.
    const sway = Math.min(1, depth / 0.5);
    const rock = Math.sin(age * 1.15 + phase);
    const dirX = Math.cos(phase * 1.7);
    const dirZ = Math.sin(phase * 1.7);
    const y = -0.015 - depth;
    deepMesh.position.set(leaf.x + dirX * rock * 0.14 * sway, y, leaf.z + dirZ * rock * 0.14 * sway);
    const tilt = Math.cos(age * 1.15 + phase) * 0.42 * sway;
    deepMesh.rotation.set(dirZ * tilt, leaf.yaw + age * 0.06 * sway, -dirX * tilt);
    // Same depth ordering as the koi, so koi above it pass over it.
    deepMesh.renderOrder = 20 + Math.round((y + 3.0) * 100);
    leaf.deepMaterial.opacity =
      THREE.MathUtils.smoothstep(age, 0, 0.3 * cfg.submergeTime) *
      (1 - THREE.MathUtils.smoothstep(depth, cfg.sinkFadeStart, cfg.sinkFadeEnd));
    leaf.deepMaterial.color.lerpColors(WHITE, DEEP_TINT, Math.min(1, 0.15 + depth * 0.7));
  }
}
