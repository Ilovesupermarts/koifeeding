import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondHabitat } from '../pond/PondHabitat';
import type { UnderwaterCurrent } from '../pond/UnderwaterCurrent';
import type { AtmosphereState, PondBounds, PondSeason } from '../types/pond';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import { pondFrustumCenterZAtY, pondHalfWidthAtZ, pondViewScaleAtY, pondXZFromNorm } from '../utils/pondFrustum';
import { UNDERWATER_SHADING_GLSL, type UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';
import { LEAF_CURL, LEAF_PLANE_SIZE } from './FallingLeaves';
import type { LeafShadows } from './LeafShadows';
import { createLeafArrayTexture, LEAF_UNDERSIDE_GLSL } from './leafTexture';
import { looseSize, MOST_SUNKEN, SEASON_LEAVES, SUNKEN_SCALES, type SeasonLeaves } from './seasonLeaves';
import { SunkenLeafMotion } from './sunkenLeafMotion';

const OL = POND_CONFIG.overheadLight;
/** A leaf this far outside the view (world units) is gone. */
const OUT_OF_VIEW = 0.35;

const VERTEX = /* glsl */ `
  attribute vec4 aLeaf; // painting, curl, how long soaked (0..1), awash (1: still breaks the surface)
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  flat varying vec3 vLeaf;

  void main() {
    vUv = uv;
    vLeaf = aLeaf.xzw;
    vec3 p = vec3(position.x, dot(position.xz, position.xz) * aLeaf.y, position.z);
    mat3 turn = mat3(instanceMatrix);
    vNormal = turn * vec3(-2.0 * aLeaf.y * position.x, 1.0, -2.0 * aLeaf.y * position.z);
    vec4 world = instanceMatrix * vec4(p, 1.0);
    vWorldPos = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2DArray uLeaves;
  uniform float uSurfaceLight;
  uniform float uPetals; // 1 in the cherry season
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  flat varying vec3 vLeaf;
  ${UNDERWATER_SHADING_GLSL}
  ${LEAF_UNDERSIDE_GLSL}

  void main() {
    vec4 leaf = texture(uLeaves, vec3(vUv, vLeaf.x));
    if (leaf.a < 0.12) discard;
    // The dry part of a leaf awash belongs to the surface pass.
    if (vLeaf.z > 0.5 && vWorldPos.y > 0.002) discard;
    vec3 albedo = leaf.rgb;
    vec3 N = normalize(vNormal);
    if (!gl_FrontFacing) {
      N = -N;
      albedo = leafUnderside(albedo);
    }
    float soak = vLeaf.y;
    if (uPetals > 0.5) {
      // A soaked petal turns glassy: pale blush, later ivory, and the floor shows through it.
      albedo = mix(albedo * vec3(0.94, 0.88, 0.88), mix(albedo, vec3(0.74, 0.6, 0.48), 0.4) * 0.78, soak);
      leaf.a *= mix(0.94, 0.74, soak);
    } else {
      // Soaked through: darker at once, then slowly browner on the floor.
      float grey = dot(albedo, vec3(0.35, 0.5, 0.15));
      albedo = mix(albedo * 0.86, mix(albedo, vec3(grey) * vec3(1.25, 0.95, 0.62), 0.45) * 0.62, soak);
    }

    vec3 p = vWorldPos;
    // Right under the surface it is lit like its dry half.
    albedo *= mix(uSurfaceLight, 1.0, smoothstep(0.0, 1.0, -p.y));
    vec3 col = floorDayLight(albedo, p, N, 1.0, 0.5) * mix(1.0, 0.6, uNight);
    float cloud = cloudSunMaskAt(p.xz);
    col *= mix(1.0, cloud, 0.45);
    col *= mix(1.04, 0.7, bankShadeAt(p.xz));

    // Sunlight through the thin blade, and dancing caustics on it.
    float liveDim;
    vec3 live = liveRippleCaustic(p, liveDim);
    float sunUp = clamp(normalize(uSunDir).y, 0.0, 1.0);
    vec3 glow = albedo * uSunColor * (0.16 * sunUp * cloud * (0.2 + uCausticStrength) * (1.0 - 0.6 * soak));
    vec3 caustic = (vec3(ambientCaustic(p)) * 0.2 + live * 0.7) * uSunColor * uCausticStrength * cloud * 0.8;
    col = col * mix(1.0, liveDim, 0.5) + glow + caustic * albedo * 2.2;

    col += albedo * lampLightBelow(N, -p.y) * ${f(OL.plantGain)};
    col += vec3(0.45, 0.62, 0.82) * uLightningFlash * 0.05;
    gl_FragColor = vec4(col, leaf.a);
  }
`;

/** Where something afloat is, and how it lies. */
export interface LeafPose {
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
}

/** One leaf under water; `PondFoliage` keeps hold of it while the leaf is awash. */
export interface SunkenLeaf {
  state: 'free' | 'awash' | 'drifting' | 'resting';
  readonly motion: SunkenLeafMotion;
  /** Painting (layer) and size. */
  layer: number;
  scale: number;
  curl: number;
  soak: number;
  readonly phase: number;
  /** Strength of the current that lifts it off the floor. */
  liftOff: number;
  /** Pose it eases into, or lies in, on the floor. */
  readonly restQuaternion: THREE.Quaternion;
  restY: number;
}

/**
 * Waterlogged leaves, from the moment one side dips under until a surge of the undercurrent has
 * swept them out of view. While a leaf is `awash`, `PondFoliage` still floats it and this class
 * draws the part below the waterline. `letSink()` sets it free: it flutters down
 * (`SunkenLeafMotion`), comes to rest on the floor or a stone, slowly browns (a petal turns glassy), quivers when the
 * next surge arrives, lifts off in a puff of silt and tumbles away.
 *
 * One draw call; `mesh` belongs in the underwater scene.
 */
export class SinkingLeaves {
  public readonly mesh: THREE.InstancedMesh;
  private readonly slots: SunkenLeaf[] = [];
  /** Slots from the lowest leaf up: the order they are drawn in. */
  private readonly order: SunkenLeaf[];
  private texture: THREE.DataArrayTexture;
  private readonly material: THREE.ShaderMaterial;
  /** Light on a leaf on the water as a share of the light this shader would give it. */
  private readonly surfaceLight = { value: 0.6 };
  private readonly leafAttribute: THREE.InstancedBufferAttribute;
  /** Set when a buffer has to be rewritten: leaves at rest cost nothing. */
  private dirty = true;
  private time = 0;

  private readonly matrix = new THREE.Matrix4();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpAxis = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpPose = new THREE.Quaternion();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpPoint = { x: 0, z: 0 };

  /** `onSilt` fires where a leaf stirs up the floor (world position, strength 0..1). */
  constructor(
    leafCanvases: readonly HTMLCanvasElement[],
    private season: PondSeason,
    shading: UnderwaterShadingUniforms,
    private readonly habitat: PondHabitat,
    private readonly current: UnderwaterCurrent,
    private readonly onSilt: (x: number, y: number, z: number, strength: number) => void,
  ) {
    for (let i = 0; i < MOST_SUNKEN; i++) {
      this.slots.push({
        state: 'free',
        motion: new SunkenLeafMotion(habitat, current),
        layer: 0,
        scale: 1,
        curl: LEAF_CURL,
        soak: 0,
        phase: i * 3.7,
        liftOff: 0.5,
        restQuaternion: new THREE.Quaternion(),
        restY: 0,
      });
    }
    this.order = [...this.slots];

    this.texture = createLeafArrayTexture(leafCanvases);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        ...shading,
        uLeaves: { value: this.texture },
        uSurfaceLight: this.surfaceLight,
        uPetals: { value: 0 },
      },
      transparent: true,
      depthWrite: true,
      side: THREE.DoubleSide,
    });
    const geometry = new THREE.PlaneGeometry(LEAF_PLANE_SIZE, LEAF_PLANE_SIZE, 5, 5);
    geometry.rotateX(-Math.PI / 2);
    this.leafAttribute = new THREE.InstancedBufferAttribute(new Float32Array(MOST_SUNKEN * 4), 4);
    this.leafAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aLeaf', this.leafAttribute);
    this.mesh = new THREE.InstancedMesh(geometry, this.material, MOST_SUNKEN);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    // Over the floor and the leaves' own shadows (1.2), under koi shadows (2) and koi (20 and up).
    this.mesh.renderOrder = 1.5;
    this.dress();
  }

  public applyAtmosphere(atm: Readonly<AtmosphereState>): void {
    const { tmpColor } = this;
    const up = Math.max(atm.sunDirection[1], 0);
    const sky = tmpColor.setHex(atm.ambientLightColor).g * atm.ambientLightIntensity;
    const sun = tmpColor.setHex(atm.sunColor).g * atm.sunLightIntensity * up;
    const under = THREE.MathUtils.lerp(0.95, 0.22, atm.nightFactor);
    this.surfaceLight.value = THREE.MathUtils.clamp(((sky + sun) / Math.PI) / under, 0.25, 1);
  }

  /** Leaves lying on the floor. */
  public get restingCount(): number {
    let n = 0;
    for (const leaf of this.slots) if (leaf.state === 'resting') n++;
    return n;
  }

  /** Clears the water and the floor for the leaves of another season. */
  public setSeason(season: PondSeason, leafCanvases: readonly HTMLCanvasElement[]): void {
    this.season = season;
    this.texture.dispose();
    this.texture = createLeafArrayTexture(leafCanvases);
    this.material.uniforms.uLeaves.value = this.texture;
    for (const leaf of this.slots) this.release(leaf);
    this.dress();
  }

  /** How the season's leaves behave under water. */
  private get cfg(): SeasonLeaves['sunken'] {
    return SEASON_LEAVES[this.season].sunken;
  }

  private dress(): void {
    this.material.uniforms.uPetals.value = this.season === 'sakura' ? 1 : 0;
    for (const { motion } of this.slots) motion.tuning = this.cfg;
  }

  /** Strews a few leaves over the floor that sank before anyone was looking. */
  public strew(bounds: PondBounds): void {
    const layers = this.texture.image.depth;
    const size = looseSize(SEASON_LEAVES[this.season], bounds);
    const [smallest, spread] = SUNKEN_SCALES[this.season];
    for (let i = 0; i < this.cfg.restingAtStart; i++) {
      const leaf = this.take(Math.floor(Math.random() * layers), (smallest + Math.random() * spread) * size);
      if (!leaf) return;
      const p = leaf.motion.position;
      for (let attempt = 0; attempt < 20; attempt++) {
        pondXZFromNorm(bounds, (Math.random() * 2 - 1) * 0.9, (Math.random() * 2 - 1) * 0.9, this.tmpPoint);
        this.seeAtFloor(bounds, this.tmpPoint);
        p.set(this.tmpPoint.x, this.habitat.floorHeightAt(this.tmpPoint.x, this.tmpPoint.z), this.tmpPoint.z);
        if (this.isClear(leaf)) break;
      }
      leaf.soak = 0.45 + Math.random() * 0.55;
      leaf.curl = LEAF_CURL * (0.4 + Math.random() * 1.4);
      leaf.motion.quaternion.setFromAxisAngle(this.tmpAxis.set(0, 1, 0), Math.random() * Math.PI * 2);
      this.settle(leaf);
      leaf.motion.quaternion.copy(leaf.restQuaternion);
      p.y = leaf.restY;
    }
  }

  /** A floating leaf starts to go under: its wet part is drawn here from now on (`null`: no room). */
  public startAwash(layer: number, scale: number): SunkenLeaf | null {
    const leaf = this.take(layer, scale);
    if (!leaf) return null;
    leaf.state = 'awash';
    leaf.soak = 0;
    leaf.curl = LEAF_CURL;
    return leaf;
  }

  /** Follows the floating leaf's pose while it is awash. */
  public followAwash(leaf: SunkenLeaf, floating: Readonly<LeafPose>): void {
    leaf.motion.position.copy(floating.position);
    leaf.motion.quaternion.copy(floating.quaternion);
    this.dirty = true;
  }

  /** The last edge has slipped under: the leaf sinks on its own from here. */
  public letSink(
    leaf: SunkenLeaf,
    velocity: Readonly<THREE.Vector3>,
    angularVelocity: Readonly<THREE.Vector3>,
  ): void {
    leaf.state = 'drifting';
    leaf.motion.launch(velocity, angularVelocity);
  }

  public release(leaf: SunkenLeaf): void {
    leaf.state = 'free';
    this.dirty = true;
  }

  public update(
    dt: number,
    bounds: PondBounds,
    koiPositions: ReadonlyArray<{ x: number; y: number; z: number; speed: number }>,
  ): void {
    this.time += dt;
    for (const leaf of this.slots) {
      if (leaf.state === 'drifting') this.drift(leaf, dt, bounds);
      else if (leaf.state === 'resting') this.rest(leaf, dt, koiPositions);
    }
    if (this.dirty) this.writeInstances();
  }

  /**
   * The floor was laid out anew: leaves on it settle where they are, or go if that is out of view.
   * `size`: how much larger they are in the new view.
   */
  public resize(bounds: PondBounds, size: number): void {
    if (size !== 1) this.dirty = true;
    for (const leaf of this.slots) {
      leaf.scale *= size;
      if (leaf.state !== 'resting' && leaf.state !== 'drifting') continue;
      if (this.isOutOfView(leaf, bounds) || !this.isClear(leaf)) {
        this.release(leaf);
      } else if (leaf.state === 'resting') {
        this.settle(leaf);
      }
    }
  }

  /** Shadows of the leaves under water: right below them on the floor, thrown further the higher. */
  public addShadows(shadows: LeafShadows, offsetX: number, offsetZ: number): void {
    for (const leaf of this.slots) {
      // An awash leaf still has its floating shadow.
      if (leaf.state !== 'drifting' && leaf.state !== 'resting') continue;
      const { position: p, quaternion, normal } = leaf.motion;
      const floor = this.habitat.floorHeightAt(p.x, p.z);
      const height = Math.max(p.y - floor, 0);
      const reach = 0.03 + height * 0.36;
      const stem = this.tmpVec.set(0, 0, 1).applyQuaternion(quaternion);
      // Seen by the light edge-on, a tumbling leaf casts less.
      const face = 0.45 + 0.55 * Math.abs(normal.y);
      shadows.add(
        p.x + offsetX * reach,
        floor + 0.02,
        p.z + offsetZ * reach,
        Math.atan2(stem.x, stem.z),
        leaf.scale * (0.92 + 0.05 * height),
        (0.9 - 0.2 * Math.min(height, 2.5)) * face * 0.8,
      );
    }
  }

  public dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }

  private take(layer: number, scale: number): SunkenLeaf | null {
    const index = this.slots.findIndex((s) => s.state === 'free');
    if (index < 0 || index >= this.cfg.maxLeaves) return null;
    const leaf = this.slots[index];
    leaf.layer = layer;
    leaf.scale = scale;
    leaf.liftOff = THREE.MathUtils.lerp(this.cfg.liftOffMin, this.cfg.liftOffMax, Math.random());
    this.dirty = true;
    return leaf;
  }

  private drift(leaf: SunkenLeaf, dt: number, bounds: PondBounds): void {
    const { motion } = leaf;
    motion.step(dt, leaf.scale);
    leaf.soak = Math.min(1, leaf.soak + dt * 0.012);
    // A soaked blade is limp: moving water bends it to and fro.
    const strength = this.current.strengthAt(motion.position.x, motion.position.z);
    const limp = LEAF_CURL * (1 + (0.8 + 2.2 * strength) * wander(this.time * (0.5 + strength) + leaf.phase, 6));
    leaf.curl += (limp - leaf.curl) * (1 - Math.exp(-2 * dt));
    this.dirty = true;

    if (motion.atRest) this.settle(leaf);
    else if (this.isOutOfView(leaf, bounds)) this.release(leaf);
  }

  private rest(
    leaf: SunkenLeaf,
    dt: number,
    koiPositions: ReadonlyArray<{ x: number; y: number; z: number; speed: number }>,
  ): void {
    const { motion } = leaf;
    const p = motion.position;
    const strength = this.current.strengthAt(p.x, p.z);
    leaf.soak = Math.min(1, leaf.soak + dt * 0.012);

    // A koi rummaging past sweeps it up; it settles again a little further on.
    for (const koi of koiPositions) {
      if (koi.speed < 0.25 || Math.abs(koi.y - p.y) > 0.4) continue;
      const dx = p.x - koi.x;
      const dz = p.z - koi.z;
      const dist = Math.hypot(dx, dz);
      if (dist > this.cfg.koiStirRadius || dist < 1e-3) continue;
      const push = 0.35 * Math.min(koi.speed, 1.2);
      this.liftOff(
        leaf,
        this.tmpVec.set((dx / dist) * push, 0.16, (dz / dist) * push),
        this.tmpAxis.set((dz / dist) * 1.6, wander(this.time + leaf.phase, 7), (-dx / dist) * 1.6),
        0.3,
      );
      return;
    }

    if (strength <= 0.02) {
      // Ease the last bit into its resting pose.
      const gap = 1 - Math.abs(motion.quaternion.dot(leaf.restQuaternion));
      if (gap > 1e-6 || Math.abs(p.y - leaf.restY) > 1e-4) {
        const ease = 1 - Math.exp(-3 * dt);
        motion.quaternion.slerp(leaf.restQuaternion, ease);
        p.y += (leaf.restY - p.y) * ease;
        this.dirty = true;
      }
      return;
    }

    // The surge reaches it: its upstream edge lifts and quivers, more and more, until it lets go.
    const { x: dirX, y: dirZ } = this.current.uniforms.uSurge.value;
    const pull = Math.min(strength / leaf.liftOff, 1);
    const lift = pull * pull * (0.2 + 0.1 * Math.sin(this.time * 17 + leaf.phase) * pull);
    this.tmpQuat.setFromAxisAngle(this.tmpAxis.set(dirZ, 0, -dirX), lift);
    this.tmpPose.multiplyQuaternions(this.tmpQuat, leaf.restQuaternion);
    motion.quaternion.slerp(this.tmpPose, 1 - Math.exp(-14 * dt));
    p.y = leaf.restY + 0.15 * leaf.scale * Math.sin(lift);
    this.dirty = true;
    if (strength >= leaf.liftOff) {
      this.liftOff(
        leaf,
        this.tmpVec.set(dirX * 0.1, 0.12, dirZ * 0.1),
        this.tmpAxis.set(dirZ * 1.2, 0, -dirX * 1.2),
        0.45,
      );
    }
  }

  private liftOff(leaf: SunkenLeaf, velocity: THREE.Vector3, spin: THREE.Vector3, silt: number): void {
    const p = leaf.motion.position;
    // Only the floor is silty, not the stones on it.
    if (leaf.restY < this.habitat.bedHeightAt(p.x, p.z) + 0.08) this.onSilt(p.x, p.y, p.z, silt);
    leaf.state = 'drifting';
    leaf.motion.launch(velocity, spin);
  }

  /** Puts a leaf down where it is, level with the floor or stone under it, as it happens to lie. */
  private settle(leaf: SunkenLeaf): void {
    const { motion } = leaf;
    const { position: p, quaternion } = motion;
    leaf.state = 'resting';
    leaf.restY = this.habitat.floorHeightAt(p.x, p.z) + this.cfg.restHeight;
    const floor = motion.readFloorNormal(p.x, p.z);
    const face = motion.normal.set(0, 1, 0).applyQuaternion(quaternion);
    this.tmpVec.copy(floor).multiplyScalar(face.dot(floor) >= 0 ? 1 : -1);
    this.tmpQuat.setFromUnitVectors(face, this.tmpVec);
    leaf.restQuaternion.multiplyQuaternions(this.tmpQuat, quaternion);
    face.copy(this.tmpVec);
    this.dirty = true;
  }

  /** Moves a point seen on the water to where the same line of sight meets the floor. */
  private seeAtFloor(bounds: PondBounds, point: { x: number; z: number }): void {
    const y = -bounds.bedDepth;
    const scale = pondViewScaleAtY(bounds, y);
    point.x *= scale;
    point.z = pondFrustumCenterZAtY(bounds, y) + point.z * scale;
  }

  private isOutOfView(leaf: SunkenLeaf, bounds: PondBounds): boolean {
    const p = leaf.motion.position;
    const scale = pondViewScaleAtY(bounds, p.y);
    const seenZ = (p.z - pondFrustumCenterZAtY(bounds, p.y)) / scale;
    return (
      seenZ < bounds.topZ - OUT_OF_VIEW ||
      seenZ > bounds.bottomZ + OUT_OF_VIEW ||
      Math.abs(p.x) / scale > pondHalfWidthAtZ(bounds, seenZ) + OUT_OF_VIEW
    );
  }

  /** False inside a shoreline boulder. */
  private isClear(leaf: SunkenLeaf): boolean {
    const p = leaf.motion.position;
    this.tmpVec.copy(p);
    this.habitat.pushOutOfShoreline(this.tmpVec, 0.12 * leaf.scale);
    return Math.hypot(this.tmpVec.x - p.x, this.tmpVec.z - p.z) < 1e-4;
  }

  private writeInstances(): void {
    const { order } = this;
    // Nearly sorted from frame to frame: an insertion sort is a single pass.
    for (let i = 1; i < order.length; i++) {
      const leaf = order[i];
      let j = i - 1;
      while (j >= 0 && order[j].motion.position.y > leaf.motion.position.y) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = leaf;
    }
    let n = 0;
    for (const leaf of order) {
      if (leaf.state === 'free') continue;
      const { position, quaternion } = leaf.motion;
      this.matrix.compose(position, quaternion, this.tmpScale.setScalar(leaf.scale));
      this.mesh.setMatrixAt(n, this.matrix);
      this.leafAttribute.setXYZW(n, leaf.layer, leaf.curl, leaf.soak, leaf.state === 'awash' ? 1 : 0);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.leafAttribute.needsUpdate = true;
    this.dirty = false;
  }
}
