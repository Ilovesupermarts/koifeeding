import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { FountainDisturbance, PondBounds } from '../types/pond';
import type { BreezeField, BreezeSample } from './breezeField';
import { LeafFlight, type LeafBreeze } from './leafFlight';
import { LEAF_UNDERSIDE_GLSL } from './leafTexture';

export type LeafKind = 'ginkgo' | 'momiji';

/** Side of the square every leaf is painted on (world units at scale 1). */
export const LEAF_PLANE_SIZE = 0.46;
/** Upward curl of a floating leaf: height = LEAF_CURL · r² (unscaled leaf space). */
export const LEAF_CURL = 0.24;

/** A leaf as it touches the water, handed over to the floating leaves. */
export interface LeafLanding {
  kind: LeafKind;
  /** Index of the painted texture variant within its kind. */
  variant: number;
  scale: number;
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  /** Yaw rate (rad/s) at touchdown. */
  spin: number;
}

/** A leaf on an overhanging branch at the moment its stalk lets go. */
export interface LeafRelease {
  kind: LeafKind;
  variant: number;
  scale: number;
  /** Colour multiplier it had on the branch (shade and tint). */
  readonly tint: THREE.Color;
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly velocity: THREE.Vector3;
  readonly angularVelocity: THREE.Vector3;
}

/** What the falling leaves need to know about the pond (implemented by `PondFoliage`). */
export interface FallingLeafHost {
  readonly bounds: PondBounds;
  readonly sunOffsetX: number;
  readonly sunOffsetZ: number;
  readonly windStrength: number;
  readonly windDirX: number;
  readonly windDirZ: number;
  readonly breeze: BreezeField;
  readonly fountain: Readonly<FountainDisturbance> | null;
  readonly floatingLeafCount: number;
  /** True when a leaf of this radius would land on open water. */
  isOpenWater(x: number, z: number, radius: number): boolean;
  /** True when a leaf falling straight down to this spot would come through a branch. */
  isUnderBranches(x: number, z: number): boolean;
  onLeafLanded(landing: Readonly<LeafLanding>): void;
}

interface FallingLeaf {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: LeafUniforms;
  readonly shadow: THREE.Mesh;
  readonly shadowMaterial: THREE.MeshBasicMaterial;
  readonly flight: LeafFlight;
  active: boolean;
  kind: LeafKind;
  variant: number;
  scale: number;
  curl: number;
  curlPhase: number;
  /** Seconds since the fall began. */
  age: number;
  /** Came off a branch in view: eases from its look on the branch into free flight. */
  released: boolean;
  readonly tint: THREE.Color;
}

interface LeafUniforms {
  /** Horizontal offset (x, z) seen by the camera per unit along each leaf axis. */
  uAxisX: { value: THREE.Vector2 };
  uAxisY: { value: THREE.Vector2 };
  uAxisZ: { value: THREE.Vector2 };
  /** World-space leaf axes, for lighting. */
  uWorldX: { value: THREE.Vector3 };
  uWorldY: { value: THREE.Vector3 };
  uWorldZ: { value: THREE.Vector3 };
  /** +1 when the camera sees the upper face, -1 for the underside. */
  uFace: { value: number };
  uLeafSize: { value: number };
  uCurl: { value: number };
  /** Lens blur disc radius (world units). */
  uBlur: { value: number };
}

const BLUR_TAPS = 24;
/** Seconds for a leaf off a branch to lose the shade and tint it had there. */
const RELEASE_EASE = 0.9;
const WHITE = new THREE.Color(1, 1, 1);

const VERTEX_PARS = /* glsl */ `
  varying vec2 vLeafPlane;
`;

const FRAGMENT_PARS = /* glsl */ `
  varying vec2 vLeafPlane;
  uniform vec2 uAxisX;
  uniform vec2 uAxisY;
  uniform vec2 uAxisZ;
  uniform vec3 uWorldX;
  uniform vec3 uWorldY;
  uniform vec3 uWorldZ;
  uniform float uFace;
  uniform float uLeafSize;
  uniform float uCurl;
  uniform float uBlur;
  ${LEAF_UNDERSIDE_GLSL}

  // Leaf-space point (x across, z along the stem) seen at a horizontal offset from the leaf's
  // centre: invert the projected axes, then correct once for the curled-up rim.
  vec2 leafPoint(vec2 p) {
    float det = uAxisX.x * uAxisZ.y - uAxisZ.x * uAxisX.y;
    vec2 rowX = vec2(uAxisZ.y, -uAxisZ.x) / det;
    vec2 rowZ = vec2(-uAxisX.y, uAxisX.x) / det;
    vec2 q = vec2(dot(rowX, p), dot(rowZ, p));
    float r2 = min(dot(q, q), 0.25 * uLeafSize * uLeafSize);
    vec2 pc = p - uAxisY * (uCurl * r2);
    return vec2(dot(rowX, pc), dot(rowZ, pc));
  }

  // Leaf colour (alpha-weighted) and coverage at a leaf-space point.
  vec4 leafTap(vec2 q, float lod) {
    vec2 uv = vec2(q.x, -q.y) / uLeafSize + 0.5;
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    vec4 c = textureLod(map, uv, lod);
    c.a *= inside.x * inside.y;
    return vec4(c.rgb * c.a, c.a);
  }
`;

/**
 * Samples the leaf over the lens' blur disc: every pixel gathers the light an open aperture
 * would, so a leaf near the camera is a soft translucent blob and sharpens as it falls away.
 */
const MAP_FRAGMENT = /* glsl */ `
  vec2 leafQ = leafPoint(vLeafPlane);
  {
    float texels = float(textureSize(map, 0).x) / uLeafSize;
    vec2 gx = dFdx(leafQ) * texels;
    vec2 gy = dFdy(leafQ) * texels;
    float pixelLod = 0.5 * log2(max(max(dot(gx, gx), dot(gy, gy)), 1.0));
    vec4 sum = vec4(0.0);
    if (uBlur < 0.0015) {
      sum = leafTap(leafQ, pixelLod);
    } else {
      // Each tap covers its share of the disc through a matching mip level.
      float stretch = 1.0 / sqrt(max(abs(uAxisX.x * uAxisZ.y - uAxisZ.x * uAxisX.y), 0.05));
      float tapLod = log2(max(uBlur * 0.5 * stretch * texels, 1.0));
      float lod = max(pixelLod, tapLod);
      for (int i = 0; i < ${BLUR_TAPS}; i++) {
        float r = sqrt((float(i) + 0.5) / float(${BLUR_TAPS})) * uBlur;
        float a = float(i) * 2.39996323;
        sum += leafTap(leafPoint(vLeafPlane + r * vec2(cos(a), sin(a))), lod);
      }
      sum /= float(${BLUR_TAPS});
    }
    if (sum.a < 0.004) discard;
    vec3 leafColor = sum.rgb / sum.a;
    if (uFace < 0.0) leafColor = leafUnderside(leafColor);
    diffuseColor *= vec4(leafColor, sum.a);
  }
`;

/** Lights the leaf by its own curled surface instead of the camera-facing quad it is drawn on. */
const NORMAL_FRAGMENT = /* glsl */ `
  float faceDirection = 1.0;
  vec2 bend = leafQ * min(1.0, 0.5 * uLeafSize / max(length(leafQ), 1e-4));
  vec3 leafNormal = uWorldY - 2.0 * uCurl * (uWorldX * bend.x + uWorldZ * bend.y);
  vec3 normal = normalize((viewMatrix * vec4(leafNormal * uFace, 0.0)).xyz);
  vec3 nonPerturbedNormal = normal;
`;

/** Radius of the lens blur disc (world units) at height `y`; the camera is focused on the water. */
export function lensBlurAt(y: number): number {
  const { lensAperture, focusDepth } = POND_CONFIG.foliage.falling;
  return (
    lensAperture * THREE.MathUtils.clamp((y - focusDepth) / (POND_CONFIG.cameraHeight - focusDepth), 0, 1)
  );
}

/**
 * Autumn leaves in the air. Some are shed from the trees above the viewer: they appear blurred right in front of the
 * screen (or blow in from the side), flutter down on `LeafFlight` physics while coming into
 * focus, and touch the water sharp, where `FallingLeafHost.onLeafLanded` takes them over.
 * Others come off the overhanging branches in view (`release()`, called by `OverhangingBranches`).
 *
 * Each airborne leaf is drawn on a horizontal quad large enough for its blur disc; the fragment
 * shader projects the tilted, curled leaf onto it. `surfaceGroup` belongs in the surface scene,
 * `shadowGroup` (pond-bed shadows) in the underwater scene.
 */
export class FallingLeaves {
  public readonly surfaceGroup = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  private readonly slots: FallingLeaf[] = [];
  private readonly quadGeometry: THREE.PlaneGeometry;
  private readonly breeze: LeafBreeze = { x: 0, z: 0 };
  private readonly air: BreezeSample = { dirX: 1, dirZ: 0, speed: 0, lift: 0 };
  private readonly landing: LeafLanding = {
    kind: 'ginkgo',
    variant: 0,
    scale: 1,
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    spin: 0,
  };
  private nextFallIn: number = POND_CONFIG.foliage.falling.firstDelay;
  private warmedUp = false;
  /** Leaves of the current gust still to be shaken loose. */
  private gustLeft = 0;

  private readonly tmpX = new THREE.Vector3();
  private readonly tmpY = new THREE.Vector3();
  private readonly tmpZ = new THREE.Vector3();
  private readonly tmpView = new THREE.Vector3();
  private readonly tmpTilted = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor(
    private readonly host: FallingLeafHost,
    private readonly textures: Readonly<Record<LeafKind, readonly THREE.Texture[]>>,
    shadowGeometry: THREE.BufferGeometry,
    shadowMaterial: THREE.MeshBasicMaterial,
  ) {
    this.quadGeometry = new THREE.PlaneGeometry(2, 2);
    this.quadGeometry.rotateX(-Math.PI / 2);

    for (let i = 0; i < POND_CONFIG.foliage.falling.maxAirborne; i++) {
      const uniforms: LeafUniforms = {
        uAxisX: { value: new THREE.Vector2(1, 0) },
        uAxisY: { value: new THREE.Vector2() },
        uAxisZ: { value: new THREE.Vector2(0, 1) },
        uWorldX: { value: new THREE.Vector3(1, 0, 0) },
        uWorldY: { value: new THREE.Vector3(0, 1, 0) },
        uWorldZ: { value: new THREE.Vector3(0, 0, 1) },
        uFace: { value: 1 },
        uLeafSize: { value: LEAF_PLANE_SIZE },
        uCurl: { value: LEAF_CURL },
        uBlur: { value: 0 },
      };
      const material = this.createMaterial(uniforms);
      // Drawn fully transparent in the first frame, so the shader compiles at startup and the
      // first falling leaf causes no hitch.
      material.opacity = 0;
      const mesh = new THREE.Mesh(this.quadGeometry, material);
      mesh.scale.setScalar(0.01);
      mesh.frustumCulled = false;

      const leafShadowMaterial = shadowMaterial.clone();
      const shadow = new THREE.Mesh(shadowGeometry, leafShadowMaterial);
      shadow.renderOrder = 2;
      shadow.visible = false;

      this.surfaceGroup.add(mesh);
      this.shadowGroup.add(shadow);
      this.slots.push({
        mesh,
        material,
        uniforms,
        shadow,
        shadowMaterial: leafShadowMaterial,
        flight: new LeafFlight(),
        active: false,
        kind: 'ginkgo',
        variant: 0,
        scale: 1,
        curl: LEAF_CURL,
        curlPhase: 0,
        age: 0,
        released: false,
        tint: new THREE.Color(1, 1, 1),
      });
    }
  }

  public update(dt: number, elapsedTime: number): void {
    const cfg = POND_CONFIG.foliage.falling;
    const host = this.host;

    this.nextFallIn -= dt;
    if (this.nextFallIn <= 0) this.scheduleFall();

    const fountain = host.fountain;

    for (const leaf of this.slots) {
      if (!leaf.active) {
        if (this.warmedUp) leaf.mesh.visible = false;
        continue;
      }
      const { position, normal } = leaf.flight;
      leaf.age += dt;
      // The same gusts that swing the branches carry the leaves.
      host.breeze.sample(position.x, position.z, this.air);
      this.breeze.x = this.air.dirX * this.air.speed * cfg.windGain;
      this.breeze.z = this.air.dirZ * this.air.speed * cfg.windGain;
      if (fountain) {
        // Air slips round the bamboo and stonework: keeps leaves from falling through them.
        const dx = position.x - fountain.stoneCenterX;
        const dz = position.z - fountain.stoneCenterZ;
        const dist = Math.hypot(dx, dz);
        const reach = fountain.stoneRadius + 1.1;
        if (dist > 1e-3 && dist < reach && position.y < 5) {
          const push = (2.4 * (1 - dist / reach)) / Math.min(1, Math.max(position.y, 1) / 6);
          this.breeze.x += (dx / dist) * push;
          this.breeze.z += (dz / dist) * push;
        }
      }
      leaf.flight.step(dt, this.breeze);

      // A tilted leaf touches the water with its lower edge first.
      const lean = Math.sqrt(Math.max(0, 1 - normal.y * normal.y));
      if (position.y <= 0.02 + 0.3 * LEAF_PLANE_SIZE * leaf.scale * lean) {
        this.land(leaf);
        continue;
      }
      this.syncLeaf(leaf, elapsedTime);
    }
    this.warmedUp = true;
  }

  /** True when another leaf may start to fall: a free slot, and room for it on the water. */
  public get hasRoom(): boolean {
    const cfg = POND_CONFIG.foliage.falling;
    return (
      this.host.floatingLeafCount < cfg.maxFloating + cfg.maxAirborne &&
      this.slots.some((leaf) => !leaf.active)
    );
  }

  /** Takes over a leaf the instant it comes off a branch. Returns false when there is no room. */
  public release(from: Readonly<LeafRelease>): boolean {
    if (!this.hasRoom) return false;
    const leaf = this.slots.find((l) => !l.active)!;
    const cfg = POND_CONFIG.foliage.falling;
    const { bounds, breeze } = this.host;
    const { position } = from;

    // It comes down roughly below, carried downwind, on open water if there is any.
    breeze.sample(position.x, position.z, this.air);
    const fallTime = position.y / cfg.flatFallSpeed;
    const carry = Math.min(this.air.speed * cfg.windGain * fallTime * 0.6, 2);
    const radius = 0.24 * from.scale;
    let targetX = position.x;
    let targetZ = position.z;
    for (let attempt = 0; attempt < 16; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const reach = Math.sqrt(Math.random()) * (0.7 + attempt * 0.05);
      targetX = position.x + this.air.dirX * carry + Math.cos(angle) * reach;
      targetZ = position.z + this.air.dirZ * carry + Math.sin(angle) * reach;
      targetX = THREE.MathUtils.clamp(targetX, -bounds.halfWidth * 0.92, bounds.halfWidth * 0.92);
      targetZ = THREE.MathUtils.clamp(targetZ, -bounds.halfHeight * 0.92, bounds.halfHeight * 0.92);
      if (this.host.isOpenWater(targetX, targetZ, radius + 0.05)) break;
    }

    this.begin(leaf, from.kind, from.variant, from.scale);
    leaf.released = true;
    leaf.tint.copy(from.tint);
    leaf.flight.release(
      position,
      from.quaternion,
      from.velocity,
      from.angularVelocity,
      targetX,
      targetZ,
    );
    this.syncLeaf(leaf, 0);
    return true;
  }

  public dispose(): void {
    this.quadGeometry.dispose();
    for (const leaf of this.slots) {
      leaf.material.dispose();
      leaf.shadowMaterial.dispose();
    }
  }

  private scheduleFall(): void {
    const cfg = POND_CONFIG.foliage.falling;
    const windy = Math.max(0, this.host.windStrength - 0.16);

    this.spawn();

    if (this.gustLeft > 0) {
      this.gustLeft--;
    } else if (Math.random() < cfg.gustChance + cfg.gustChanceWind * windy) {
      this.gustLeft = 1 + Math.floor(Math.random() * (cfg.gustLeavesMax - 1));
    }
    if (this.gustLeft > 0) {
      this.nextFallIn = THREE.MathUtils.lerp(
        cfg.gustStaggerMin,
        cfg.gustStaggerMax,
        Math.random(),
      );
      return;
    }
    const mean = cfg.intervalMean / (1 + cfg.windRateGain * windy);
    this.nextFallIn = THREE.MathUtils.clamp(
      -Math.log(1 - Math.random()) * mean,
      cfg.intervalMin,
      cfg.intervalMax,
    );
  }

  private spawn(): void {
    const cfg = POND_CONFIG.foliage.falling;
    // Hold back while older leaves are still sinking to make room.
    if (!this.hasRoom) return;
    const leaf = this.slots.find((l) => !l.active)!;
    const { bounds, windDirX, windDirZ, windStrength } = this.host;

    const kind: LeafKind = Math.random() < 0.45 ? 'ginkgo' : 'momiji';
    this.begin(
      leaf,
      kind,
      Math.floor(Math.random() * this.textures[kind].length),
      kind === 'ginkgo' ? 0.78 + Math.random() * 0.34 : 0.85 + Math.random() * 0.38,
    );
    leaf.released = false;
    leaf.tint.setScalar(1);

    // Aim for a patch of open water that no branch hangs over.
    const radius = 0.24 * leaf.scale;
    let targetX = 0;
    let targetZ = 0;
    for (let attempt = 0; attempt < 24; attempt++) {
      targetX = (Math.random() * 2 - 1) * bounds.halfWidth * 0.84;
      targetZ = (Math.random() * 2 - 1) * bounds.halfHeight * 0.84;
      if (
        this.host.isOpenWater(targetX, targetZ, radius + 0.15) &&
        !this.host.isUnderBranches(targetX, targetZ)
      ) {
        break;
      }
    }

    // Visible half-size of the pond view at height y (0 at the camera, full size at the water).
    const cameraY = POND_CONFIG.cameraHeight;
    let x: number;
    let y: number;
    let z: number;
    if (Math.random() < cfg.nearLensShare) {
      // Shed right in front of the viewer: starts within the narrow view near the lens.
      y = THREE.MathUtils.lerp(cfg.nearStartYMin, cfg.nearStartYMax, Math.random());
      const view = 1 - y / cameraY;
      x = (Math.random() * 2 - 1) * bounds.halfWidth * view * 1.1;
      z = (Math.random() * 2 - 1) * bounds.halfHeight * view * 1.1;
    } else {
      // Blows in from just outside the frame, mostly from upwind.
      y = THREE.MathUtils.lerp(cfg.sideStartYMin, cfg.sideStartYMax, Math.random());
      const view = 1 - y / cameraY;
      const lean = 0.35 + windStrength;
      const angle = Math.random() * Math.PI * 2;
      const dirX = Math.cos(angle) - windDirX * lean;
      const dirZ = Math.sin(angle) - windDirZ * lean;
      const edgeX = bounds.halfWidth * view + 0.55;
      const edgeZ = bounds.halfHeight * view + 0.55;
      const toEdge = Math.min(
        edgeX / Math.max(Math.abs(dirX), 1e-3),
        edgeZ / Math.max(Math.abs(dirZ), 1e-3),
      );
      x = dirX * toEdge;
      z = dirZ * toEdge;
    }

    leaf.flight.launch(x, y, z, targetX, targetZ);
  }

  /** Puts a slot into use with the given leaf. */
  private begin(leaf: FallingLeaf, kind: LeafKind, variant: number, scale: number): void {
    leaf.kind = kind;
    leaf.variant = variant;
    leaf.scale = scale;
    leaf.curl = LEAF_CURL * (1 + Math.random() * 2.2);
    leaf.curlPhase = Math.random() * Math.PI * 2;
    leaf.material.map = this.textures[kind][variant];
    leaf.age = 0;
    leaf.active = true;
    leaf.mesh.visible = true;
    leaf.shadow.visible = true;
  }

  private land(leaf: FallingLeaf): void {
    leaf.active = false;
    leaf.mesh.visible = false;
    leaf.shadow.visible = false;
    const { flight } = leaf;
    const out = this.landing;
    out.kind = leaf.kind;
    out.variant = leaf.variant;
    out.scale = leaf.scale;
    out.position.copy(flight.position);
    out.velocity.copy(flight.velocity);
    out.quaternion.copy(flight.quaternion);
    out.spin = flight.angularVelocity.y;
    this.host.onLeafLanded(out);
  }

  /** Projects the leaf's pose toward the camera and sizes its quad, blur, fade and shadow. */
  private syncLeaf(leaf: FallingLeaf, elapsedTime: number): void {
    const cfg = POND_CONFIG.foliage.falling;
    const cameraY = POND_CONFIG.cameraHeight;
    const { flight, uniforms, mesh, shadow } = leaf;
    const p = flight.position;

    const ax = this.tmpX.set(1, 0, 0).applyQuaternion(flight.quaternion);
    const ay = this.tmpY.copy(flight.normal);
    const az = this.tmpZ.set(0, 0, 1).applyQuaternion(flight.quaternion);
    const view = this.tmpView.set(p.x, p.y - cameraY, p.z).normalize();

    // A real leaf is never a perfect plane: seen edge-on it keeps a thin sliver.
    const facing = ay.dot(view);
    const minFacing = 0.13;
    if (Math.abs(facing) < minFacing) {
      const side = facing > 0 ? 1 : -1;
      const flat = Math.sqrt((1 - minFacing * minFacing) / Math.max(1 - facing * facing, 1e-4));
      const nx = (ay.x - view.x * facing) * flat + view.x * minFacing * side;
      const ny = (ay.y - view.y * facing) * flat + view.y * minFacing * side;
      const nz = (ay.z - view.z * facing) * flat + view.z * minFacing * side;
      const tilted = this.tmpTilted.set(nx, ny, nz).normalize();
      this.tmpQuat.setFromUnitVectors(ay, tilted);
      ax.applyQuaternion(this.tmpQuat);
      ay.applyQuaternion(this.tmpQuat);
      az.applyQuaternion(this.tmpQuat);
    }

    // Slide each axis along the line of sight onto the horizontal plane through the leaf.
    const sx = view.x / view.y;
    const sz = view.z / view.y;
    uniforms.uAxisX.value.set(ax.x - ax.y * sx, ax.z - ax.y * sz);
    uniforms.uAxisY.value.set(ay.x - ay.y * sx, ay.z - ay.y * sz);
    uniforms.uAxisZ.value.set(az.x - az.y * sx, az.z - az.y * sz);
    uniforms.uWorldX.value.copy(ax);
    uniforms.uWorldY.value.copy(ay);
    uniforms.uWorldZ.value.copy(az);
    uniforms.uFace.value = ay.dot(view) < 0 ? 1 : -1;

    // Dry leaves flex a little in the air; the curl eases to the floating leaf's at the water.
    // One off a branch starts with the curl, shade and tint it had there.
    const freed = leaf.released ? THREE.MathUtils.smoothstep(leaf.age, 0, RELEASE_EASE) : 1;
    leaf.material.color.copy(leaf.tint).lerp(WHITE, freed);
    const airborne = THREE.MathUtils.smoothstep(p.y, 0, 1.2) * freed;
    const flex = leaf.curl * (1 + 0.25 * Math.sin(elapsedTime * 5.1 + leaf.curlPhase));
    uniforms.uCurl.value = THREE.MathUtils.lerp(LEAF_CURL, flex, airborne) / leaf.scale;
    uniforms.uLeafSize.value = LEAF_PLANE_SIZE * leaf.scale;

    // Focused on the water: the blur disc grows linearly with distance from it, up to the full
    // lens aperture at the camera (thin-lens blur measured at the leaf's own depth).
    const blur = lensBlurAt(p.y);
    uniforms.uBlur.value = blur;

    // The quad must hold the whole projected leaf (corner radius, stretched off-axis) + its blur.
    const stretch = Math.hypot(1, sx, sz);
    const extent = LEAF_PLANE_SIZE * leaf.scale * 0.62 * stretch + blur;
    mesh.position.copy(p);
    mesh.scale.set(extent, 1, extent);
    // Draw nearer leaves over farther ones; below the mist veil draw with the floating leaves.
    mesh.renderOrder = p.y > 0.28 ? 21 + p.y : 13;
    leaf.material.opacity = THREE.MathUtils.smoothstep(
      cameraY - p.y,
      cfg.nearFadeStart,
      cfg.nearFadeEnd,
    );

    // Shadow on the pond floor: far, wide and faint while high, joining the floating leaf's.
    const bedDepth = this.host.bounds.bedDepth;
    const reach = (bedDepth + p.y) * 0.36;
    shadow.position.set(
      p.x + this.host.sunOffsetX * reach,
      -bedDepth + 0.1,
      p.z + this.host.sunOffsetZ * reach,
    );
    shadow.rotation.y = Math.atan2(az.x, az.z);
    shadow.scale.setScalar(leaf.scale * (1.05 + 0.3 * p.y));
    leaf.shadowMaterial.opacity = 0.32 * Math.pow(Math.max(0, 1 - p.y / 4), 2);
  }

  private createMaterial(uniforms: LeafUniforms): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      map: this.textures.ginkgo[0],
      transparent: true,
      depthWrite: false,
      roughness: 0.62,
      metalness: 0.02,
    });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `#include <begin_vertex>
          vLeafPlane = vec2(modelMatrix[0].x * position.x, modelMatrix[2].z * position.z);`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <map_pars_fragment>', `#include <map_pars_fragment>\n${FRAGMENT_PARS}`)
        .replace('#include <map_fragment>', MAP_FRAGMENT)
        .replace('#include <normal_fragment_begin>', NORMAL_FRAGMENT);
    };
    material.customProgramCacheKey = () => 'falling-leaf';
    return material;
  }
}
