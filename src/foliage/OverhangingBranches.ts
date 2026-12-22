import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import type { AtmosphereState, PondBounds } from '../types/pond';
import { growBranches, type BranchSkeleton, type LimbSpec } from './branchGrowth';
import type { BreezeField, BreezeSample } from './breezeField';
import {
  LEAF_CURL,
  LEAF_PLANE_SIZE,
  lensBlurAt,
  type LeafKind,
  type LeafRelease,
} from './FallingLeaves';
import { LEAF_UNDERSIDE_GLSL } from './leafTexture';

/** What the branches need to know about the pond (implemented by `PondFoliage`). */
export interface BranchHost {
  readonly breeze: BreezeField;
  readonly sunOffsetX: number;
  readonly sunOffsetZ: number;
  /** Lets a leaf go into the air. Returns false when there is no room for another one. */
  onLeafShed(release: Readonly<LeafRelease>): boolean;
}

/** One springy rod of the tree: a limb, side shoot or twig. */
interface ShootState {
  readonly parentShoot: number;
  /** Where along its parent it grows (0 base .. 1 tip). */
  readonly attachT: number;
  /** Rest direction, base to tip. */
  readonly dir: THREE.Vector3;
  /** Rest position where the wind on it is measured. */
  readonly midX: number;
  readonly midZ: number;
  /** Natural angular frequency (rad/s). */
  readonly omega0: number;
  readonly bend: number;
  /** Bend at the tip as a rotation vector, its rate and acceleration. */
  readonly angle: THREE.Vector3;
  readonly rate: THREE.Vector3;
  readonly accel: THREE.Vector3;
  readonly air: BreezeSample;
  /** speed^bendExponent of the air at this shoot. */
  push: number;
}

interface LeafState {
  readonly node: number;
  readonly shoot: number;
  readonly kind: LeafKind;
  readonly variant: number;
  readonly scale: number;
  readonly heading: number;
  readonly pitch: number;
  readonly roll: number;
  readonly omega0: number;
  /** How freely this leaf flutters, and how loose its stalk is. */
  readonly liveliness: number;
  readonly tint: THREE.Color;
  /** Turn toward downwind and tip-up lift, with their rates. */
  yaw: number;
  yawRate: number;
  lift: number;
  liftRate: number;
  flutterPhase: number;
  /** 0 bare stalk .. 1 full leaf. */
  grown: number;
  /** Seconds until a new leaf starts to grow on a bare stalk. */
  regrowIn: number;
}

/** Stalk end of the painted leaf in unscaled leaf space (the tip points to -z). */
const STALK_Z = 0.44 * LEAF_PLANE_SIZE;
const STALK_Y = LEAF_CURL * STALK_Z * STALK_Z;
/** Longest physics step (s). */
const MAX_STEP = 1 / 60;
/** Tube sides for a limb, side shoot and twig. */
const TUBE_SIDES = [8, 6, 5] as const;
/** Soft edge of the wood's shadow on the pond floor (world units). */
const SHADOW_PENUMBRA = 0.035;

const BARK: Readonly<Record<LeafKind, readonly [old: number, young: number]>> = {
  momiji: [0x6f6154, 0x7a4334],
  ginkgo: [0x877a68, 0x94774f],
};

const LEAF_VERTEX_PARS = /* glsl */ `
  attribute float aLayer;
  varying vec2 vLeafUv;
  varying float vLeafLayer;
`;
const LEAF_VERTEX = /* glsl */ `
  vLeafUv = uv;
  vLeafLayer = aLayer;
`;
const LEAF_FRAGMENT_PARS = /* glsl */ `
  uniform highp sampler2DArray uLeaves;
  varying vec2 vLeafUv;
  varying float vLeafLayer;
`;

/**
 * Branches of the garden's maple and ginkgo trees reaching in over the water from the sides of the
 * screen. They stand in the air above the pond (`surfaceGroup`, surface scene) and throw dappled
 * shade on the floor (`shadowGroup`, underwater scene).
 *
 * Nothing about the motion is a looped animation: each limb, side shoot and twig is a damped spring
 * bent by the wind at its own place (`BreezeField`) and shaken by the shoot it grows from, so heavy
 * limbs swing slowly while twigs tremble; each leaf turns downwind, lifts and flutters on its
 * stalk. In gusts leaves work loose: `BranchHost.onLeafShed` hands them to `FallingLeaves` in the
 * exact pose they had, and a new leaf grows on the bare stalk later.
 */
export class OverhangingBranches {
  public readonly surfaceGroup = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  private skeleton: BranchSkeleton = { nodes: [], shoots: [], leaves: [] };
  private shoots: ShootState[] = [];
  /** Lowest first: also the draw order, so leaf rims blend over the leaves below them. */
  private leaves: LeafState[] = [];
  /** Current node positions and accumulated bend (rotation vectors), xyz per node. */
  private nodePos = new Float32Array(0);
  private nodeRot = new Float32Array(0);

  private leafMesh: THREE.InstancedMesh | null = null;
  private leafEdgeMesh: THREE.InstancedMesh | null = null;
  private leafShadowMesh: THREE.InstancedMesh | null = null;
  private woodMesh: THREE.Mesh<THREE.BufferGeometry> | null = null;
  private woodShadowMesh: THREE.Mesh<THREE.BufferGeometry> | null = null;
  /** Per wood vertex: its node, and rest offset from it (the normal is the same, unscaled). */
  private woodNodes = new Uint16Array(0);
  private woodOffsets = new Float32Array(0);
  private woodNormals = new Float32Array(0);
  /** Per shadow ribbon vertex: its node, and rest offset. */
  private ribbonNodes = new Uint16Array(0);
  private ribbonOffsets = new Float32Array(0);

  private readonly leafMaterial: THREE.MeshStandardMaterial;
  private readonly leafEdgeMaterial: THREE.MeshStandardMaterial;
  private readonly leafShadowMaterial: THREE.MeshBasicMaterial;
  private readonly woodMaterial: THREE.MeshStandardMaterial;
  private readonly woodShadowMaterial: THREE.MeshBasicMaterial;
  private readonly barkTexture: THREE.DataTexture;

  private layoutWidth = 0;
  private layoutHeight = 0;
  /** Common reach of the limbs into view (world units); tiny until the first layout. */
  private reach = 1e-6;
  private bedDepth: number = POND_CONFIG.bedDepth;
  private shedIn = 0;
  private bareCount = 0;

  private readonly release: LeafRelease = {
    kind: 'ginkgo',
    variant: 0,
    scale: 1,
    tint: new THREE.Color(),
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    velocity: new THREE.Vector3(),
    angularVelocity: new THREE.Vector3(),
  };
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpQuatB = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpVec = new THREE.Vector3();

  constructor(
    private readonly host: BranchHost,
    bounds: PondBounds,
    private readonly leafGeometry: THREE.BufferGeometry,
    leafTextures: THREE.DataArrayTexture,
    private readonly variants: Readonly<Record<LeafKind, number>>,
    /** Layer of each species' first texture in `leafTextures`. */
    private readonly firstLayer: Readonly<Record<LeafKind, number>>,
  ) {
    this.leafMaterial = this.createLeafMaterial(leafTextures, false);
    this.leafEdgeMaterial = this.createLeafMaterial(leafTextures, true);
    this.leafShadowMaterial = this.createLeafShadowMaterial(leafTextures);
    this.barkTexture = createBarkTexture();
    this.woodMaterial = new THREE.MeshStandardMaterial({
      map: this.barkTexture,
      vertexColors: true,
      roughness: 0.86,
      metalness: 0,
    });
    this.woodShadowMaterial = new THREE.MeshBasicMaterial({
      color: 0x020704,
      vertexColors: true,
      transparent: true,
      opacity: POND_CONFIG.foliage.branches.woodShadow,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.scheduleShed();
    this.resize(bounds);
  }

  /** Re-grows the branches when the pond's visible size changed (same trees, new reach). */
  public resize(bounds: PondBounds): void {
    this.bedDepth = bounds.bedDepth;
    if (
      Math.abs(bounds.halfWidth - this.layoutWidth) < 1e-3 &&
      Math.abs(bounds.halfHeight - this.layoutHeight) < 1e-3
    ) {
      return;
    }
    this.layoutWidth = bounds.halfWidth;
    this.layoutHeight = bounds.halfHeight;
    this.clear();
    this.skeleton = growBranches(this.layOutLimbs(bounds));
    const { shoots, leaves } = this;
    this.buildStates();
    this.carryOver(shoots, leaves);
    this.buildWood();
    this.buildWoodShadow();
    this.buildLeaves();
    this.solveNodes();
    this.syncMeshes();
  }

  public applyMood(atmosphere: AtmosphereState): void {
    // Diffuse light under clouds casts only a faint shade.
    const cfg = POND_CONFIG.foliage.branches;
    const sun = 0.4 + 0.6 * THREE.MathUtils.clamp(atmosphere.directLightStrength, 0, 1);
    this.leafShadowMaterial.opacity = cfg.leafShadow * sun;
    this.woodShadowMaterial.opacity = cfg.woodShadow * sun;
  }

  /** True when a branch hangs over this spot on the water. */
  public covers(x: number, z: number): boolean {
    const { nodes } = this.skeleton;
    for (let i = 0; i < nodes.length; i++) {
      if (Math.abs(nodes[i].x - x) < 0.3 && Math.abs(nodes[i].z - z) < 0.3) return true;
    }
    return false;
  }

  public update(dt: number): void {
    if (dt > 0) {
      const steps = Math.max(1, Math.ceil(dt / MAX_STEP - 1e-6));
      this.senseWind();
      for (let i = 0; i < steps; i++) this.swing(dt / steps);
      this.updateLeaves(dt);
    }
    this.solveNodes();
    this.updateShedding(dt);
    this.syncMeshes();
  }

  public dispose(): void {
    this.clear();
    this.leafMaterial.dispose();
    this.leafEdgeMaterial.dispose();
    this.leafShadowMaterial.dispose();
    this.woodMaterial.dispose();
    this.woodShadowMaterial.dispose();
    this.barkTexture.dispose();
  }

  // =========================================================================
  // Motion
  // =========================================================================
  private senseWind(): void {
    const exponent = POND_CONFIG.foliage.branches.bendExponent;
    for (const shoot of this.shoots) {
      this.host.breeze.sample(shoot.midX, shoot.midZ, shoot.air);
      shoot.push = Math.pow(shoot.air.speed, exponent);
    }
  }

  /** One step of every shoot's spring (parents come before the shoots they carry). */
  private swing(h: number): void {
    const cfg = POND_CONFIG.foliage.branches;
    for (const shoot of this.shoots) {
      const { dir, angle, rate, accel, air, omega0 } = shoot;
      // Torque about the base: direction of the shoot × push of the air on its leaves.
      const fx = air.dirX * shoot.push;
      const fy = air.lift * cfg.liftShare * shoot.push;
      const fz = air.dirZ * shoot.push;
      const k = omega0 * omega0;
      const damping = 2 * (cfg.damping + cfg.dampingWind * air.speed) * omega0;
      accel.set(
        k * (shoot.bend * (dir.y * fz - dir.z * fy) - angle.x) - damping * rate.x,
        k * (shoot.bend * (dir.z * fx - dir.x * fz) - angle.y) - damping * rate.y,
        k * (shoot.bend * (dir.x * fy - dir.y * fx) - angle.z) - damping * rate.z,
      );
      if (shoot.parentShoot >= 0) {
        // Its base swings with the parent; the shoot's own inertia lags behind.
        accel.addScaledVector(this.shoots[shoot.parentShoot].accel, -cfg.whip * shoot.attachT);
      }
      rate.addScaledVector(accel, h);
      angle.addScaledVector(rate, h);
    }
  }

  private updateLeaves(dt: number): void {
    const cfg = POND_CONFIG.foliage.branches;
    const h = Math.min(dt, 0.05) / 2;
    for (const leaf of this.leaves) {
      if (leaf.grown < 1) {
        if (leaf.regrowIn > 0) {
          leaf.regrowIn -= dt;
          continue;
        }
        if (leaf.grown === 0) this.bareCount--;
        leaf.grown = Math.min(1, leaf.grown + dt / cfg.regrowTime);
      }
      const { air, push } = this.shoots[leaf.shoot];
      const drag = Math.min(push, 1.6) * leaf.liveliness;
      const heading = leaf.heading + leaf.yaw;
      // heading runs from +X toward +Z; `yaw` adds to it.
      const cos = Math.cos(heading);
      const sin = Math.sin(heading);
      const yawTarget = (air.dirZ * cos - air.dirX * sin) * drag * cfg.leafYawGain;
      // Air meeting the tip gets under it and lifts it; air from behind presses it level.
      const against = -(air.dirX * cos + air.dirZ * sin);
      const liftTarget = (0.35 + 0.65 * against + 0.5 * air.lift) * drag * cfg.leafPitchGain;
      const k = leaf.omega0 * leaf.omega0;
      const damping = 2 * (cfg.leafDamping + 0.15 * air.speed) * leaf.omega0;
      for (let i = 0; i < 2; i++) {
        leaf.yawRate += (k * (yawTarget - leaf.yaw) - damping * leaf.yawRate) * h;
        leaf.yaw += leaf.yawRate * h;
        leaf.liftRate += (k * (liftTarget - leaf.lift) - damping * leaf.liftRate) * h;
        leaf.lift += leaf.liftRate * h;
      }
      leaf.flutterPhase +=
        Math.PI *
        2 *
        (cfg.leafFlutterRate + cfg.leafFlutterRateWind * Math.min(air.speed, 1.5)) *
        (0.75 + 0.5 * leaf.liveliness) *
        dt;
    }
  }

  /** Carries every node along with the bend of all the shoots between it and the tree. */
  private solveNodes(): void {
    const { nodes } = this.skeleton;
    const pos = this.nodePos;
    const rot = this.nodeRot;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const o = i * 3;
      if (node.parent < 0) {
        pos[o] = node.x;
        pos[o + 1] = node.y;
        pos[o + 2] = node.z;
        rot[o] = rot[o + 1] = rot[o + 2] = 0;
        continue;
      }
      const { angle } = this.shoots[node.shoot];
      const base = this.skeleton.shoots[node.shoot].parentNode * 3;
      const rx = rot[base] + angle.x * node.t;
      const ry = rot[base + 1] + angle.y * node.t;
      const rz = rot[base + 2] + angle.z * node.t;
      rot[o] = rx;
      rot[o + 1] = ry;
      rot[o + 2] = rz;
      const v = rotateSmall(this.tmpVec, node.dx, node.dy, node.dz, rx, ry, rz);
      const p = node.parent * 3;
      pos[o] = pos[p] + v.x;
      pos[o + 1] = pos[p + 1] + v.y;
      pos[o + 2] = pos[p + 2] + v.z;
    }
  }

  // =========================================================================
  // Shedding
  // =========================================================================
  private scheduleShed(): void {
    const mean = POND_CONFIG.foliage.branches.shedInterval;
    this.shedIn = Math.min(-Math.log(1 - Math.random()), 2.5) * mean;
  }

  private updateShedding(dt: number): void {
    if (this.leaves.length === 0) return;
    const cfg = POND_CONFIG.foliage.branches;
    let speed = 0;
    for (const shoot of this.shoots) speed = Math.max(speed, shoot.air.speed);
    this.shedIn -= dt * (1 + cfg.shedGustGain * speed * speed);
    if (this.shedIn > 0) return;
    this.scheduleShed();
    if (this.bareCount >= this.leaves.length * cfg.maxBareShare) return;

    // Of a handful of leaves in view, the one tugged hardest on the loosest stalk goes.
    let chosen = -1;
    let hardest = -1;
    for (let i = 0; i < 8; i++) {
      const index = Math.floor(Math.random() * this.leaves.length);
      const leaf = this.leaves[index];
      if (leaf.grown < 1 || !this.isInView(leaf.node)) continue;
      const tug = (0.15 + this.shoots[leaf.shoot].push) * leaf.liveliness;
      if (tug > hardest) {
        hardest = tug;
        chosen = index;
      }
    }
    if (chosen >= 0) this.shed(this.leaves[chosen]);
  }

  private isInView(node: number): boolean {
    const o = node * 3;
    const view = 1 - this.nodePos[o + 1] / POND_CONFIG.cameraHeight;
    return (
      Math.abs(this.nodePos[o]) < this.layoutWidth * view &&
      Math.abs(this.nodePos[o + 2]) < this.layoutHeight * view
    );
  }

  private shed(leaf: LeafState): void {
    const cfg = POND_CONFIG.foliage.branches;
    const out = this.release;
    this.poseLeaf(leaf, out.position, out.quaternion);
    out.kind = leaf.kind;
    out.variant = leaf.variant;
    out.scale = leaf.scale;
    out.tint.copy(leaf.tint);
    // It leaves with the swing of its twig and the breeze already pushing on it.
    const { rate, air } = this.shoots[leaf.shoot];
    const node = leaf.node * 3;
    const base = this.skeleton.shoots[leaf.shoot].parentNode * 3;
    this.tmpVec.set(
      this.nodePos[node] - this.nodePos[base],
      this.nodePos[node + 1] - this.nodePos[base + 1],
      this.nodePos[node + 2] - this.nodePos[base + 2],
    );
    out.velocity.crossVectors(rate, this.tmpVec);
    out.velocity.x += air.dirX * air.speed * 0.25;
    out.velocity.z += air.dirZ * air.speed * 0.25;
    // Leaf's own turning: yaw (heading runs opposite to +Y rotation) and tip lift about its width.
    this.tmpVec.set(1, 0, 0).applyQuaternion(out.quaternion);
    out.angularVelocity.copy(this.tmpVec).multiplyScalar(leaf.liftRate);
    out.angularVelocity.y -= leaf.yawRate;
    if (!this.host.onLeafShed(out)) return;

    leaf.grown = 0;
    leaf.regrowIn = THREE.MathUtils.lerp(cfg.regrowDelayMin, cfg.regrowDelayMax, Math.random());
    this.bareCount++;
  }

  /** World position of a leaf's middle and its orientation, held by the stalk at its node. */
  private poseLeaf(leaf: LeafState, position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    const cfg = POND_CONFIG.foliage.branches;
    const speed = this.shoots[leaf.shoot].air.speed;
    const amplitude = cfg.leafFlutterMax * (1 - Math.exp(-1.1 * speed)) * leaf.liveliness;
    const p = leaf.flutterPhase;
    const waver = 0.6 + 0.4 * Math.sin(p * 0.23 + leaf.heading * 7);
    const twist = Math.sin(p) * waver * amplitude;
    const nod = Math.sin(p * 0.79 + leaf.roll * 20) * waver * amplitude * 0.35;

    const o = leaf.node * 3;
    this.tmpQuatB.set(this.nodeRot[o] * 0.5, this.nodeRot[o + 1] * 0.5, this.nodeRot[o + 2] * 0.5, 1);
    this.tmpQuatB.normalize();
    // The tip is at -z: turn it to the leaf's heading, tip it, then twist it about the stalk.
    this.tmpEuler.set(
      leaf.pitch + leaf.lift + nod,
      -(leaf.heading + leaf.yaw) - Math.PI / 2,
      leaf.roll + twist,
    );
    quaternion.setFromEuler(this.tmpEuler).premultiply(this.tmpQuatB);

    const size = leaf.scale * growthScale(leaf.grown);
    position.set(0, -STALK_Y * size, -STALK_Z * size).applyQuaternion(quaternion);
    position.x += this.nodePos[o];
    position.y += this.nodePos[o + 1];
    position.z += this.nodePos[o + 2];
  }

  // =========================================================================
  // Meshes
  // =========================================================================
  private syncMeshes(): void {
    const { leafMesh, leafShadowMesh, woodMesh, woodShadowMesh } = this;
    if (!leafMesh || !leafShadowMesh || !woodMesh || !woodShadowMesh) return;

    for (let i = 0; i < this.leaves.length; i++) {
      const leaf = this.leaves[i];
      if (leaf.grown <= 0) {
        this.tmpMatrix.makeScale(0, 0, 0);
      } else {
        this.poseLeaf(leaf, this.tmpPos, this.tmpQuat);
        this.tmpScale.setScalar(leaf.scale * growthScale(leaf.grown));
        this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      }
      leafMesh.setMatrixAt(i, this.tmpMatrix);
    }
    leafMesh.instanceMatrix.needsUpdate = true;

    const position = woodMesh.geometry.attributes.position as THREE.BufferAttribute;
    const normal = woodMesh.geometry.attributes.normal as THREE.BufferAttribute;
    this.bendVertices(this.woodNodes, this.woodOffsets, position.array as Float32Array, true);
    this.bendVertices(this.woodNodes, this.woodNormals, normal.array as Float32Array, false);
    position.needsUpdate = true;
    normal.needsUpdate = true;
    const ribbon = woodShadowMesh.geometry.attributes.position as THREE.BufferAttribute;
    this.bendVertices(this.ribbonNodes, this.ribbonOffsets, ribbon.array as Float32Array, true);
    ribbon.needsUpdate = true;

    // Shadows: slide every point down the sunlight onto the pond floor.
    const kx = this.host.sunOffsetX * 0.36;
    const kz = this.host.sunOffsetZ * 0.36;
    const floor = -this.bedDepth + 0.1;
    // prettier-ignore
    leafShadowMesh.matrix.set(
      1, kx, 0, kx * this.bedDepth,
      0, 0, 0, floor,
      0, kz, 1, kz * this.bedDepth,
      0, 0, 0, 1,
    );
    woodShadowMesh.matrix.copy(leafShadowMesh.matrix);
    leafShadowMesh.matrixWorldNeedsUpdate = true;
    woodShadowMesh.matrixWorldNeedsUpdate = true;
  }

  private bendVertices(
    vertexNodes: Uint16Array,
    offsets: Float32Array,
    out: Float32Array,
    addPosition: boolean,
  ): void {
    const pos = this.nodePos;
    const rot = this.nodeRot;
    const v = this.tmpVec;
    for (let i = 0; i < vertexNodes.length; i++) {
      const n = vertexNodes[i] * 3;
      const o = i * 3;
      rotateSmall(v, offsets[o], offsets[o + 1], offsets[o + 2], rot[n], rot[n + 1], rot[n + 2]);
      out[o] = addPosition ? v.x + pos[n] : v.x;
      out[o + 1] = addPosition ? v.y + pos[n + 1] : v.y;
      out[o + 2] = addPosition ? v.z + pos[n + 2] : v.z;
    }
  }

  private layOutLimbs(bounds: PondBounds): LimbSpec[] {
    const cfg = POND_CONFIG.foliage.branches;
    const fitted = THREE.MathUtils.clamp(
      bounds.halfWidth * cfg.reachShare,
      cfg.reachMin,
      cfg.reachMax,
    );
    // Another length grows a different tree, so only a real change of screen shape (rotation)
    // does that; a browser bar coming or going just moves the same branches with the edge.
    if (Math.abs(fitted / this.reach - 1) > cfg.regrowThreshold) this.reach = fitted;
    const { reach } = this;
    return cfg.limbs.map((limb) => {
      // The view narrows with height: this is the screen's edge at the height of the limb.
      const view = 1 - limb.height / POND_CONFIG.cameraHeight;
      const inward = limb.side === 'left' ? 1 : -1;
      const heading = limb.side === 'left' ? limb.tilt : Math.PI - limb.tilt;
      const hidden = cfg.hiddenLength;
      return {
        kind: limb.kind,
        x: -inward * (bounds.halfWidth * view + hidden * Math.cos(limb.tilt)),
        y: limb.height - hidden * 0.1,
        z: limb.along * bounds.halfHeight * view - Math.sin(limb.tilt) * hidden,
        heading,
        length: hidden + reach * limb.reach,
        bareLength: hidden * 0.7,
        radius: cfg.limbRadius * (0.75 + 0.25 * limb.reach),
        sideShoots: Math.round(cfg.sideShoots * limb.reach),
        seed: limb.seed,
      };
    });
  }

  /** After a small resize (a browser bar sliding away) the same branches just keep moving. */
  private carryOver(shoots: readonly ShootState[], leaves: readonly LeafState[]): void {
    if (shoots.length !== this.shoots.length || leaves.length !== this.leaves.length) return;
    this.shoots.forEach((shoot, i) => {
      shoot.angle.copy(shoots[i].angle);
      shoot.rate.copy(shoots[i].rate);
    });
    this.leaves.forEach((leaf, i) => {
      const { yaw, yawRate, lift, liftRate, flutterPhase, grown, regrowIn } = leaves[i];
      Object.assign(leaf, { yaw, yawRate, lift, liftRate, flutterPhase, grown, regrowIn });
      if (grown === 0) this.bareCount++;
    });
  }

  private buildStates(): void {
    const cfg = POND_CONFIG.foliage.branches;
    const { nodes, shoots, leaves } = this.skeleton;
    // Seeded: the same tree looks the same after every resize.
    const rand = createRng(4177);
    this.nodePos = new Float32Array(nodes.length * 3);
    this.nodeRot = new Float32Array(nodes.length * 3);

    this.shoots = shoots.map((shoot) => {
      const base = nodes[shoot.parentNode];
      const tip = nodes[shoot.nodes[shoot.nodes.length - 1]];
      const mid = nodes[shoot.nodes[Math.ceil((shoot.nodes.length - 1) * 0.6)]];
      const hz = Math.min(
        cfg.frequencyMax,
        cfg.limbFrequency * Math.pow(2 / shoot.length, cfg.frequencyExponent),
      );
      return {
        parentShoot: shoot.parentShoot,
        attachT: shoot.parentShoot >= 0 ? base.t : 0,
        dir: new THREE.Vector3(tip.x - base.x, tip.y - base.y, tip.z - base.z).normalize(),
        midX: mid.x,
        midZ: mid.z,
        omega0: hz * Math.PI * 2 * (0.9 + rand() * 0.2),
        bend: cfg.bend[shoot.order],
        angle: new THREE.Vector3(),
        rate: new THREE.Vector3(),
        accel: new THREE.Vector3(),
        air: { dirX: 1, dirZ: 0, speed: 0, lift: 0 },
        push: 0,
      };
    });

    const colour = new THREE.Color();
    this.leaves = leaves.map((leaf) => {
      const node = nodes[leaf.node];
      return {
        node: leaf.node,
        shoot: node.shoot,
        kind: leaf.kind,
        variant: Math.floor(rand() * this.variants[leaf.kind]),
        scale: leaf.scale,
        heading: leaf.heading,
        pitch: leaf.pitch,
        roll: leaf.roll,
        omega0:
          Math.PI * 2 * THREE.MathUtils.lerp(cfg.leafFrequencyMin, cfg.leafFrequencyMax, rand()),
        liveliness: 0.6 + rand() * 0.6,
        tint: colour.setRGB(1, 0.94 + rand() * 0.12, 0.94 + rand() * 0.12).clone(),
        yaw: 0,
        yawRate: 0,
        lift: 0,
        liftRate: 0,
        flutterPhase: rand() * 100,
        grown: 1,
        regrowIn: 0,
      };
    });
    this.bareCount = 0;

    // Leaves under other leaves sit in their shade.
    const middles = this.leaves.map((leaf) => {
      const node = nodes[leaf.node];
      const reach = STALK_Z * leaf.scale;
      return {
        leaf,
        x: node.x + Math.cos(leaf.heading) * reach,
        y: node.y + Math.sin(leaf.pitch) * reach,
        z: node.z + Math.sin(leaf.heading) * reach,
      };
    });
    middles.sort((a, b) => a.y - b.y);
    middles.forEach((m, i) => {
      let covered = 0;
      for (let j = i + 1; j < middles.length; j++) {
        const above = middles[j];
        const d = Math.hypot(above.x - m.x, above.z - m.z);
        if (d < 0.24) covered += (1 - d / 0.24) * Math.min(1, (above.y - m.y) / 0.05);
      }
      m.leaf.tint.multiplyScalar(0.55 + 0.45 * Math.exp(-0.75 * covered));
    });
    this.leaves = middles.map((m) => m.leaf);
  }

  private buildLeaves(): void {
    const count = this.leaves.length;
    // A shallow copy, so the per-leaf layers don't end up on the floating leaves' geometry.
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(this.leafGeometry.index);
    for (const name of ['position', 'normal', 'uv'] as const) {
      geometry.setAttribute(name, this.leafGeometry.getAttribute(name));
    }
    const layers = new Float32Array(count);
    const mesh = new THREE.InstancedMesh(geometry, this.leafMaterial, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.leaves.forEach((leaf, i) => {
      layers[i] = this.firstLayer[leaf.kind] + leaf.variant;
      mesh.setColorAt(i, leaf.tint);
    });
    geometry.setAttribute('aLayer', new THREE.InstancedBufferAttribute(layers, 1));
    mesh.frustumCulled = false;

    // The soft rims are blended in a second draw that writes no depth: in one draw a see-through
    // rim would hide the leaf below it and let the bright water show in between.
    // Above the mist veil (19), under the rain (20) and the leaves in the air (21+).
    const edge = new THREE.InstancedMesh(geometry, this.leafEdgeMaterial, count);
    edge.instanceMatrix = mesh.instanceMatrix;
    edge.instanceColor = mesh.instanceColor;
    edge.renderOrder = 19.5;
    edge.frustumCulled = false;

    const shadow = new THREE.InstancedMesh(geometry, this.leafShadowMaterial, count);
    shadow.instanceMatrix = mesh.instanceMatrix;
    shadow.matrixAutoUpdate = false;
    shadow.renderOrder = 2;
    shadow.frustumCulled = false;

    this.leafMesh = mesh;
    this.leafEdgeMesh = edge;
    this.leafShadowMesh = shadow;
    this.surfaceGroup.add(mesh, edge);
    this.shadowGroup.add(shadow);
  }

  /** Tapered tubes along every shoot; the limb's bark ages from the twigs inward. */
  private buildWood(): void {
    const { nodes, shoots } = this.skeleton;
    const vertexNodes: number[] = [];
    const offsets: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const tangent = new THREE.Vector3();
    const side = new THREE.Vector3();
    const top = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const old = new THREE.Color();
    const young = new THREE.Color();
    const colour = new THREE.Color();
    const { limbs, limbRadius } = POND_CONFIG.foliage.branches;

    for (const shoot of shoots) {
      const sides = TUBE_SIDES[shoot.order];
      const last = shoot.nodes.length - 1;
      const [oldHex, youngHex] = BARK[limbs[shoot.limb].kind];
      old.setHex(oldHex);
      young.setHex(youngHex);
      const start = vertexNodes.length;
      for (let i = 0; i <= last; i++) {
        const before = nodes[shoot.nodes[Math.max(0, i - 1)]];
        const after = nodes[shoot.nodes[Math.min(last, i + 1)]];
        tangent.set(after.x - before.x, after.y - before.y, after.z - before.z).normalize();
        side.set(-tangent.z, 0, tangent.x).normalize();
        top.crossVectors(tangent, side);
        if (top.y < 0) {
          top.negate();
          side.negate();
        }
        const radius = i === 0 ? shoot.baseRadius : nodes[shoot.nodes[i]].radius;
        colour.copy(young).lerp(old, THREE.MathUtils.smoothstep(radius, 0.006, limbRadius * 0.7));
        for (let k = 0; k <= sides; k++) {
          const a = (k / sides) * Math.PI * 2;
          normal
            .set(0, 0, 0)
            .addScaledVector(side, Math.cos(a))
            .addScaledVector(top, Math.sin(a));
          vertexNodes.push(shoot.nodes[i]);
          offsets.push(normal.x * radius, normal.y * radius, normal.z * radius);
          normals.push(normal.x, normal.y, normal.z);
          uvs.push(k / sides, (i / last) * shoot.length * 2.2 + shoot.limb * 0.37);
          colors.push(colour.r, colour.g, colour.b);
        }
      }
      const ring = sides + 1;
      for (let i = 0; i < last; i++) {
        for (let k = 0; k < sides; k++) {
          const a = start + i * ring + k;
          indices.push(a, a + 1, a + ring, a + 1, a + ring + 1, a + ring);
        }
      }
    }
    this.woodNodes = new Uint16Array(vertexNodes);
    this.woodOffsets = new Float32Array(offsets);
    this.woodNormals = new Float32Array(normals);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', dynamicAttribute(vertexNodes.length));
    geometry.setAttribute('normal', dynamicAttribute(vertexNodes.length));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    const mesh = new THREE.Mesh(geometry, this.woodMaterial);
    mesh.frustumCulled = false;
    this.woodMesh = mesh;
    this.surfaceGroup.add(mesh);
  }

  /** Soft-edged ribbons along the shoots, flattened onto the pond floor. */
  private buildWoodShadow(): void {
    const { nodes, shoots } = this.skeleton;
    const vertexNodes: number[] = [];
    const offsets: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    for (const shoot of shoots) {
      const last = shoot.nodes.length - 1;
      const start = vertexNodes.length;
      for (let i = 0; i <= last; i++) {
        const before = nodes[shoot.nodes[Math.max(0, i - 1)]];
        const after = nodes[shoot.nodes[Math.min(last, i + 1)]];
        const dx = after.x - before.x;
        const dz = after.z - before.z;
        const inv = 1 / Math.max(Math.hypot(dx, dz), 1e-5);
        const radius = i === 0 ? shoot.baseRadius : nodes[shoot.nodes[i]].radius;
        const width = radius + SHADOW_PENUMBRA;
        // A thin twig hides only part of the sun's disc from a point so far below it.
        const depth = Math.min(1, radius / SHADOW_PENUMBRA + 0.12);
        for (let k = -1; k <= 1; k++) {
          vertexNodes.push(shoot.nodes[i]);
          offsets.push(-dz * inv * width * k, 0, dx * inv * width * k);
          colors.push(1, 1, 1, k === 0 && i > 0 ? depth : 0);
        }
      }
      for (let i = 0; i < last; i++) {
        for (let k = 0; k < 2; k++) {
          const a = start + i * 3 + k;
          indices.push(a, a + 1, a + 3, a + 1, a + 4, a + 3);
        }
      }
    }
    this.ribbonNodes = new Uint16Array(vertexNodes);
    this.ribbonOffsets = new Float32Array(offsets);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', dynamicAttribute(vertexNodes.length));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
    geometry.setIndex(indices);
    const mesh = new THREE.Mesh(geometry, this.woodShadowMaterial);
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = 2;
    mesh.frustumCulled = false;
    this.woodShadowMesh = mesh;
    this.shadowGroup.add(mesh);
  }

  private clear(): void {
    for (const mesh of [
      this.leafMesh,
      this.leafEdgeMesh,
      this.leafShadowMesh,
      this.woodMesh,
      this.woodShadowMesh,
    ]) {
      if (!mesh) continue;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
    }
    this.leafMesh = null;
    this.leafEdgeMesh = null;
    this.leafShadowMesh = null;
    this.woodMesh = null;
    this.woodShadowMesh = null;
  }

  // =========================================================================
  // Materials
  // =========================================================================
  /**
   * Same surface as the floating and falling leaves, softened by the lens blur at its height.
   * Two halves: the solid blade, and (`rim`) the soft see-through edge around it.
   */
  private createLeafMaterial(
    leaves: THREE.DataArrayTexture,
    rim: boolean,
  ): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      transparent: rim,
      depthWrite: !rim,
      roughness: 0.62,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uLeaves = { value: leaves };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${LEAF_VERTEX_PARS}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${LEAF_VERTEX}`);
      const blurTexels = (lensBlurAt(1.8) * leaves.image.width) / (LEAF_PLANE_SIZE * 0.72);
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\n${LEAF_FRAGMENT_PARS}\n${LEAF_UNDERSIDE_GLSL}`,
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          {
            vec2 texel = vLeafUv * vec2(textureSize(uLeaves, 0).xy);
            vec2 gx = dFdx(texel);
            vec2 gy = dFdy(texel);
            float pixelLod = 0.5 * log2(max(max(dot(gx, gx), dot(gy, gy)), 1.0));
            float lod = max(pixelLod, ${Math.max(0, Math.log2(blurTexels) - 0.6).toFixed(3)});
            vec4 leaf = textureLod(uLeaves, vec3(vLeafUv, floor(vLeafLayer + 0.5)), lod);
            ${rim ? 'if (leaf.a < 0.02 || leaf.a >= 0.5) discard;' : 'if (leaf.a < 0.5) discard;'}
            if (!gl_FrontFacing) leaf.rgb = leafUnderside(leaf.rgb);
            // The rim fades from the solid blade's full opacity, so the two halves join unseen.
            diffuseColor *= vec4(leaf.rgb, ${rim ? 'leaf.a * 2.0' : '1.0'});
          }`,
        );
    };
    material.customProgramCacheKey = () => (rim ? 'branch-leaf-rim' : 'branch-leaf');
    return material;
  }

  /** Blurred dark leaf shapes: the sun's penumbra after the long way down to the floor. */
  private createLeafShadowMaterial(leaves: THREE.DataArrayTexture): THREE.MeshBasicMaterial {
    const material = new THREE.MeshBasicMaterial({
      color: 0x020704,
      transparent: true,
      opacity: POND_CONFIG.foliage.branches.leafShadow,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uLeaves = { value: leaves };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${LEAF_VERTEX_PARS}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${LEAF_VERTEX}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${LEAF_FRAGMENT_PARS}`)
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          diffuseColor.a *= textureLod(uLeaves, vec3(vLeafUv, floor(vLeafLayer + 0.5)), 4.4).a;`,
        );
    };
    material.customProgramCacheKey = () => 'branch-leaf-shadow';
    return material;
  }
}

/** Rotates (x, y, z) by a small rotation vector, exact to second order. */
function rotateSmall(
  out: THREE.Vector3,
  x: number,
  y: number,
  z: number,
  rx: number,
  ry: number,
  rz: number,
): THREE.Vector3 {
  const cx = ry * z - rz * y;
  const cy = rz * x - rx * z;
  const cz = rx * y - ry * x;
  return out.set(
    x + cx + 0.5 * (ry * cz - rz * cy),
    y + cy + 0.5 * (rz * cx - rx * cz),
    z + cz + 0.5 * (rx * cy - ry * cx),
  );
}

/** Size of a leaf that is `grown` (0..1) of the way out. */
function growthScale(grown: number): number {
  return grown >= 1 ? 1 : Math.max(0.02, grown * (2 - grown));
}

function dynamicAttribute(count: number): THREE.BufferAttribute {
  const attribute = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
  attribute.setUsage(THREE.DynamicDrawUsage);
  return attribute;
}

/** Small tiling bark relief (grey-scale, tinted by the vertex colours): fine ridges and lenticels. */
function createBarkTexture(): THREE.DataTexture {
  const width = 32;
  const height = 128;
  const data = new Uint8Array(width * height * 4);
  const tau = Math.PI * 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x / width) * tau;
      const v = (y / height) * tau;
      const ridges = Math.sin(u * 5 + 1.3 * Math.sin(v * 2) + 0.7 * Math.sin(v * 5 + u));
      const mottle = Math.sin(v * 3 + 2 * Math.sin(u)) * Math.sin(v * 7 + u * 2);
      const lenticel = Math.pow(Math.max(0, Math.sin(v * 11 + 3 * Math.sin(u * 2))), 14);
      const value = 0.8 + 0.1 * ridges + 0.1 * mottle + 0.16 * lenticel;
      const o = (y * width + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = Math.round(255 * THREE.MathUtils.clamp(value, 0, 1));
      data[o + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
