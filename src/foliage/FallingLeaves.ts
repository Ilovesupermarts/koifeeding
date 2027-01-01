import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { FountainDisturbance, PondBounds, ShorelineCollider } from '../types/pond';
import {
  pondFrustumCenterZAtY,
  pondHalfWidthAtZ,
  pondViewScaleAtY,
  pondXZFromNorm,
  pondZFromNorm,
} from '../utils/pondFrustum';
import { LENS_DISC_GLSL, lensBlurAt, lensFadeAt } from '../utils/lens';
import { LEAF_BEND_GLSL } from './canopyFoliage';
import { LeafFlight, type LeafBreeze } from './leafFlight';
import {
  CANOPY_LIGHT_GLSL,
  LEAF_UNDERSIDE_GLSL,
  WATERLINE_GLSL,
  type CanopyLightUniforms,
  type LoosePaintings,
} from './leafTexture';
import { FLOATING_SHADOW, type LeafShadows } from './LeafShadows';
import { WET_LEAF_GLSL, type WetLeafUniforms } from './leafWetness';
import type { BranchLeafDetachment } from './OverhangingBranches';
import {
  FLIGHT_PROFILES,
  LEAF_SCALES,
  looseSize,
  MOST_AIRBORNE,
  type FlightProfile,
  type LeafKind,
  type SeasonLeaves,
} from './seasonLeaves';

/** The active season's paintings of each kind (none for kinds of the other season). */
export interface LeafPaintings {
  readonly season: SeasonLeaves;
  /** First layer of each kind among the loose leaves (`LoosePaintings`), and how many there are. */
  readonly layers: Readonly<Record<LeafKind, number>>;
  readonly variants: Readonly<Record<LeafKind, number>>;
}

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

/** What the falling leaves need to know about the pond (implemented by `PondFoliage`). */
export interface FallingLeafHost {
  readonly bounds: PondBounds;
  /** `AtmosphereState.shadowOffset`. */
  readonly shadowOffsetX: number;
  readonly shadowOffsetZ: number;
  readonly windStrength: number;
  readonly windDirX: number;
  readonly windDirZ: number;
  readonly rainStrength: number;
  readonly fountain: Readonly<FountainDisturbance> | null;
  /** Boulders standing out of the water (waterline circles). */
  readonly shorelineColliders: readonly ShorelineCollider[];
  readonly floatingLeafCount: number;
  /** A tree begins to let go of its leaves (`ShowerTuning`). */
  onShower(): void;
  /** True when a leaf of this radius would land on open water. */
  isOpenWater(x: number, z: number, radius: number): boolean;
  onLeafLanded(landing: Readonly<LeafLanding>): void;
  /** A place on a boulder that wants a leaf; false if there is none (then it falls into the pond). */
  placeOnStone(out: THREE.Vector3): boolean;
  /** A leaf has come down on a boulder: true if it stays lying there. */
  settleOnStone(landing: Readonly<LeafLanding>, bend: Readonly<THREE.Vector3>): boolean;
  /** Takes a leaf off an overhanging branch, if one is ready to fall. */
  tryDetachBranchLeaf?(preferredKind?: LeafKind): Readonly<BranchLeafDetachment> | null;
}

interface FallingLeaf {
  readonly flight: LeafFlight;
  profile: FlightProfile;
  active: boolean;
  kind: LeafKind;
  variant: number;
  scale: number;
  /** Shape of its blade in the air (`LEAF_BEND_GLSL`), and when it flexes. */
  readonly bend: THREE.Vector3;
  curlPhase: number;
  /** Daylight share it left its branch with (`BranchLeafDetachment.shade`). */
  shade: number;
  /** Height it was shed at (0 = not from a branch). */
  shedY: number;
  /** Seconds in the air, and how many of them it takes to come out from under its cluster. */
  age: number;
  emergeTime: number;
  /** Blown off a stone: it clears it before anything there can catch it again. */
  blown: boolean;
  /** Headed for a boulder: the air does not carry it round. */
  ontoStone: boolean;
}

/** Leaves drawn together: between the same neighbours in the order of the surface scene. */
interface DepthBucket {
  readonly mesh: THREE.InstancedMesh;
  readonly pose: THREE.InstancedBufferAttribute;
  readonly bend: THREE.InstancedBufferAttribute;
  readonly light: THREE.InstancedBufferAttribute;
  /** Leaves up to this height. */
  readonly below: number;
  count: number;
}

/**
 * `[height, renderOrder]`: with the floating leaves (13) right over the water, under the mist and
 * behind the boughs (wood 28, leaves 29) below their top, in front of them above it.
 */
const BUCKETS: ReadonlyArray<readonly [number, number]> = [
  [0.28, 13],
  [POND_CONFIG.foliage.branches.heightMax, 25],
  [Infinity, 31],
];

/** A real leaf is never a perfect plane: seen edge-on it keeps a thin sliver (cosine to the viewer). */
const MIN_FACING = 0.13;
/** Lens blur (leaf widths) up to which half the taps are enough. */
const FEW_TAPS_BLUR = 0.07;
const BLUR_TAPS = 16;

const VARYINGS = /* glsl */ `
  varying vec2 vLeafPlane;
  // Leaf axes in the world, its size, and +1 when the camera sees its upper face (-1: the underside).
  flat varying vec4 vWorldX;
  flat varying vec4 vWorldY;
  flat varying vec3 vWorldZ;
  // What the camera sees of the axes on the level plane through the leaf: x and z, then y.
  flat varying vec4 vAxes;
  flat varying vec2 vAxisY;
  flat varying vec3 vLeaf; // painting, lens blur, opacity
  flat varying vec3 vBend;
  flat varying vec4 vDisc;
  flat varying vec2 vCanopy;
  flat varying float vHeight;
`;

const VERTEX_PARS = /* glsl */ `
  attribute vec3 aPose; // painting, lens blur disc (world units), opacity
  attribute vec3 aBend; // shape of the blade
  attribute vec2 aLight; // how much of the canopy's light is still on it, and its shade there
  ${VARYINGS}
  ${LENS_DISC_GLSL}
`;

/**
 * Lays a level quad through the leaf that holds all the camera sees of it, blur included, and
 * slides the leaf's axes along the line of sight onto that plane.
 */
const VERTEX_MAIN = /* glsl */ `
  float leafSize = length(instanceMatrix[0].xyz);
  vec3 leafAt = instanceMatrix[3].xyz;
  vec3 leafX = instanceMatrix[0].xyz / leafSize;
  vec3 leafY = instanceMatrix[1].xyz / leafSize;
  vec3 leafZ = instanceMatrix[2].xyz / leafSize;
  vec3 sight = normalize(leafAt - cameraPosition);
  vec2 slant = sight.xz / sight.y;
  vWorldX = vec4(leafX, leafSize);
  vWorldY = vec4(leafY, dot(leafY, sight) < 0.0 ? 1.0 : -1.0);
  vWorldZ = leafZ;
  vAxes = vec4(leafX.xz - leafX.y * slant, leafZ.xz - leafZ.y * slant);
  vAxisY = leafY.xz - leafY.y * slant;
  vLeaf = aPose;
  vBend = aBend / leafSize;
  vDisc = lensDisc(sight, aPose.y);
  vCanopy = aLight;
  vHeight = leafAt.y;
  vec2 extent = leafSize * 0.62 * length(vec3(1.0, slant)) + lensReach(vDisc);
  vLeafPlane = position.xz * extent;
  vec3 transformed = leafAt + vec3(vLeafPlane.x, 0.0, vLeafPlane.y);
`;

const FRAGMENT_PARS = /* glsl */ `
  ${VARYINGS}
  uniform highp sampler2DArray uLoose;
  uniform float uLooseWet;
  ${CANOPY_LIGHT_GLSL}
  ${LEAF_UNDERSIDE_GLSL}
  ${WATERLINE_GLSL}
  ${WET_LEAF_GLSL}
  ${LEAF_BEND_GLSL}

  // Leaf-space point (x across, z along the stem) seen at a horizontal offset from the leaf's
  // centre: invert the projected axes, then correct for the bent blade, each time better.
  vec2 leafPoint(vec2 p) {
    float det = vAxes.x * vAxes.w - vAxes.z * vAxes.y;
    vec2 rowX = vec2(vAxes.w, -vAxes.z) / det;
    vec2 rowZ = vec2(-vAxes.y, vAxes.x) / det;
    vec2 q = vec2(dot(rowX, p), dot(rowZ, p));
    vec2 lift = vec2(dot(rowX, vAxisY), dot(rowZ, vAxisY));
    vec2 flatQ = q;
    for (int i = 0; i < 3; i++) q = flatQ - lift * bladeHeight(onBlade(q, 0.5 * vWorldX.w), vBend);
    return q;
  }

  // Leaf colour (alpha-weighted) and coverage at a leaf-space point.
  vec4 leafTap(vec2 q, float lod) {
    vec2 uv = vec2(q.x, -q.y) / vWorldX.w + 0.5;
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    vec4 c = textureLod(uLoose, vec3(uv, vLeaf.x), lod);
    c.a *= inside.x * inside.y;
    return vec4(c.rgb * c.a, c.a);
  }
`;

/**
 * Samples the leaf over the lens' blur disc: every pixel gathers the light an open aperture
 * would, so a leaf near the camera is a soft translucent blob and sharpens as it falls away.
 */
const MAP_FRAGMENT = /* glsl */ `
  float leafSize = vWorldX.w;
  float leafBlur = vLeaf.y;
  vec2 leafQ = leafPoint(vLeafPlane);
  // Rain: through a bead another spot of the blade is seen.
  Bead bead = noBead();
  vec2 throughBead = vec2(0.0);
  if (uWetness > 0.0) {
    vec2 lies = bladeSlope(onBlade(leafQ, 0.5 * leafSize), vBend);
    bead = beadOn(leafQ / leafSize, uLooseWet + vLeaf.x, vWorldX.xyz + lies.x * vWorldY.xyz,
      vWorldZ + lies.y * vWorldY.xyz, normalize(vViewPosition * mat3(viewMatrix)), leafBlur / leafSize);
    throughBead = bead.shift * leafSize;
  }
  {
    float texels = float(textureSize(uLoose, 0).x) / leafSize;
    vec2 gx = dFdx(leafQ) * texels;
    vec2 gy = dFdy(leafQ) * texels;
    float pixelLod = 0.5 * log2(max(max(dot(gx, gx), dot(gy, gy)), 1.0));
    vec4 sum = vec4(0.0);
    if (leafBlur < 0.0015) {
      sum = leafTap(leafQ + throughBead, pixelLod);
    } else {
      // Each tap covers its share of the disc through a matching mip level.
      float taps = leafBlur < ${FEW_TAPS_BLUR} * leafSize ? ${BLUR_TAPS / 2}.0 : ${BLUR_TAPS}.0;
      float stretch = 1.0 / sqrt(max(abs(vAxes.x * vAxes.w - vAxes.z * vAxes.y), 0.05));
      float tapLod = log2(max(leafBlur * (2.0 / sqrt(taps)) * stretch * texels, 1.0));
      float lod = max(pixelLod, tapLod);
      for (int i = 0; i < ${BLUR_TAPS}; i++) {
        if (float(i) >= taps) break;
        float r = sqrt((float(i) + 0.5) / taps);
        float a = float(i) * 2.39996323;
        sum += leafTap(leafPoint(vLeafPlane + r * (cos(a) * vDisc.xy + sin(a) * vDisc.zw)) + throughBead, lod);
      }
      sum /= taps;
    }
    if (sum.a < 0.004) discard;
    vec3 leafColor = sum.rgb / sum.a;
    if (vWorldY.w < 0.0) leafColor = leafUnderside(leafColor);
    diffuseColor *= vec4(leafColor, sum.a * vLeaf.z);
  }
`;

/** Lights the leaf by its own curled surface instead of the level quad it is drawn on. */
const NORMAL_FRAGMENT = /* glsl */ `
  float faceDirection = 1.0;
  vec2 slope = bladeSlope(onBlade(leafQ, 0.5 * leafSize), vBend);
  vec3 leafNormal = vWorldY.xyz - slope.x * vWorldX.xyz - slope.y * vWorldZ;
  vec3 normal = normalize((viewMatrix * vec4(leafNormal * vWorldY.w, 0.0)).xyz);
  vec3 nonPerturbedNormal = normal;
`;

/** A leaf fresh off its branch keeps the canopy's light, fading as it drops out of it; then rain. */
const CANOPY_LIGHT_FRAGMENT = /* glsl */ `
  if (vCanopy.x > 0.0) {
    vec3 canopyN = normalize(leafNormal * vWorldY.w);
    outgoingLight += vCanopy.x * canopyBacklight(diffuseColor.rgb, leafQ / leafSize, canopyN, vCanopy.y);
    outgoingLight *= mix(vec3(1.0), canopyForm(canopyN) * canopyShade(vCanopy.y), vCanopy.x);
  }
  if (uWetness > 0.0) outgoingLight = wetLeaf(outgoingLight, bead, mix(1.0, vCanopy.y, vCanopy.x));
  // Touching down, it gets wet like the floating leaf it is about to become.
  if (vHeight < 0.2) {
    float leafHeight = vHeight + vWorldX.y * leafQ.x + vWorldZ.y * leafQ.y + vWorldY.y * bladeHeight(leafQ, vBend);
    outgoingLight *= waterlineShade(leafHeight);
    diffuseColor.a *= waterlineCut(leafHeight);
  }
  #include <opaque_fragment>
`;

/**
 * Leaves (in spring, petals) shed from the trees above the viewer: most let go of an overhanging
 * branch (`FallingLeafHost.tryDetachBranchLeaf`), others appear blurred right in front of the
 * screen (or blow in from the side). They flutter down on `LeafFlight` physics while coming into
 * focus, and touch the water sharp, where `FallingLeafHost.onLeafLanded` takes them over. In the
 * cherry season gusts over the boughs (`onGust()`) set whole flurries loose.
 *
 * Each airborne leaf is drawn on a level quad large enough for its blur disc; the fragment shader
 * projects the tilted, curled leaf onto it. All of them share one material and one texture, in at
 * most three draw calls (`BUCKETS`, hidden while empty). `surfaceGroup` belongs in the surface
 * scene; the shadows on the pond floor go into the foliage's `LeafShadows`.
 */
export class FallingLeaves {
  public readonly surfaceGroup = new THREE.Group();

  private readonly slots: FallingLeaf[] = [];
  /** The slots from the lowest leaf up: the order they are drawn in. */
  private readonly order: FallingLeaf[];
  private readonly buckets: readonly DepthBucket[];
  private readonly material: THREE.MeshStandardMaterial;
  private readonly breeze: LeafBreeze = { x: 0, z: 0 };
  private readonly landing: LeafLanding = {
    kind: 'ginkgo',
    variant: 0,
    scale: 1,
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    spin: 0,
  };
  private nextFallIn: number;
  private warmedUp = false;
  /** Leaves of the current gust still to be shaken loose. */
  private gustLeft = 0;
  /** Petals of the current flurry still to come, and seconds until the next one. */
  private flurryLeft = 0;
  private nextFlurryIn = 0;
  /** Leaves of the present shower still to come, how many it has in all, and how long it has lasted. */
  private showerLeft = 0;
  private showerSize = 0;
  private showerAge = 0;
  private nextShowerIn = 0;

  private readonly tmpTarget = { x: 0, z: 0 };
  private readonly tmpPlace = new THREE.Vector3();
  private readonly tmpY = new THREE.Vector3();
  private readonly tmpZ = new THREE.Vector3();
  private readonly tmpView = new THREE.Vector3();
  private readonly tmpTilted = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpMatrix = new THREE.Matrix4();

  constructor(
    private readonly host: FallingLeafHost,
    private paintings: LeafPaintings,
    loose: LoosePaintings,
    private readonly shadows: LeafShadows,
    canopyLight: CanopyLightUniforms,
    wet: WetLeafUniforms,
  ) {
    this.nextFallIn = this.cfg.firstDelay;
    this.awaitShower(true);
    for (let i = 0; i < MOST_AIRBORNE; i++) {
      this.slots.push({
        flight: new LeafFlight(),
        profile: FLIGHT_PROFILES.ginkgo,
        active: false,
        kind: 'ginkgo',
        variant: 0,
        scale: 1,
        bend: new THREE.Vector3(),
        curlPhase: 0,
        shade: 1,
        shedY: 0,
        age: 0,
        emergeTime: 0,
        blown: false,
        ontoStone: false,
      });
    }
    this.order = [...this.slots];
    this.material = FallingLeaves.createMaterial({ ...canopyLight, ...wet, ...loose });
    this.buckets = BUCKETS.map(([below, renderOrder]) => {
      const geometry = new THREE.PlaneGeometry(2, 2);
      geometry.rotateX(-Math.PI / 2);
      const attribute = (size: number): THREE.InstancedBufferAttribute =>
        new THREE.InstancedBufferAttribute(new Float32Array(MOST_AIRBORNE * size), size).setUsage(
          THREE.DynamicDrawUsage,
        );
      const pose = attribute(3);
      const bend = attribute(3);
      const light = attribute(2);
      geometry.setAttribute('aPose', pose);
      geometry.setAttribute('aBend', bend);
      geometry.setAttribute('aLight', light);
      const mesh = new THREE.InstancedMesh(geometry, this.material, MOST_AIRBORNE);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.renderOrder = renderOrder;
      // One fully transparent leaf in the first frame, so the shader compiles at startup and the
      // first falling leaf causes no hitch.
      mesh.setMatrixAt(0, this.tmpMatrix.makeScale(0.01, 0.01, 0.01));
      mesh.count = 1;
      this.surfaceGroup.add(mesh);
      return { mesh, pose, bend, light, below, count: 0 };
    });
  }

  public update(dt: number, elapsedTime: number): void {
    const host = this.host;

    this.nextFallIn -= dt;
    if (this.nextFallIn <= 0) this.scheduleFall();
    this.blowFlurry(dt);
    this.shower(dt);

    const gust = 0.8 + 0.2 * Math.sin(elapsedTime * 0.9);
    const wind = host.windStrength * gust;
    const fountain = host.fountain;

    for (const leaf of this.slots) {
      if (!leaf.active) continue;
      leaf.age += dt;
      const { position, normal } = leaf.flight;
      this.breeze.x = host.windDirX * wind * leaf.profile.windGain;
      this.breeze.z = host.windDirZ * wind * leaf.profile.windGain;
      // Air slips round the bamboo and stonework: keeps leaves from falling through them.
      if (fountain) {
        this.slipRound(position, fountain.stoneCenterX, fountain.stoneCenterZ, fountain.stoneRadius + 1.1, 5);
      }
      if (!leaf.ontoStone) {
        for (const stone of host.shorelineColliders) {
          this.slipRound(position, stone.x, stone.z, stone.radius + 0.6, 2.5);
        }
      }
      leaf.flight.step(dt, this.breeze);
      if (!leaf.blown || leaf.age > 0.7) {
        for (const stone of host.shorelineColliders) {
          if (this.slideOffStone(leaf, stone, dt)) break;
        }
        if (!leaf.active) continue;
      }

      // A tilted leaf touches the water with its lower edge first.
      const lean = Math.sqrt(Math.max(0, 1 - normal.y * normal.y));
      if (position.y <= 0.02 + 0.3 * LEAF_PLANE_SIZE * leaf.scale * lean) this.land(leaf);
      else this.addShadow(leaf);
    }
    this.draw(elapsedTime);
  }

  /** A gust front has reached the boughs: in the cherry season it shakes a flurry of petals loose. */
  public onGust(): void {
    const { flurry } = this.paintings.season;
    if (!flurry || this.host.windStrength < flurry.wind) return;
    const [fewest, most] = flurry.petals;
    this.flurryLeft = Math.max(this.flurryLeft, fewest + Math.floor(Math.random() * (most - fewest + 1)));
  }

  /** Bends the air round an obstacle for a leaf within `reach` of it and below `maxY`. */
  private slipRound(position: THREE.Vector3, x: number, z: number, reach: number, maxY: number): void {
    const dx = position.x - x;
    const dz = position.z - z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 1e-3 || dist >= reach || position.y >= maxY) return;
    const push = (2.4 * (1 - dist / reach)) / Math.min(1, Math.max(position.y, 1) / 6);
    this.breeze.x += (dx / dist) * push;
    this.breeze.z += (dz / dist) * push;
  }

  /**
   * A leaf that still comes down on a boulder's crown stays there, if it finds a hold (true), or
   * slides over it and into the water.
   */
  private slideOffStone(leaf: FallingLeaf, stone: ShorelineCollider, dt: number): boolean {
    const { position, velocity } = leaf.flight;
    const dx = position.x - stone.x;
    const dz = position.z - stone.z;
    const dist = Math.hypot(dx, dz);
    const rim = stone.radius + 0.12;
    if (dist >= rim || dist < 1e-3) return false;
    const q = dist / rim;
    const surface = (stone.height + 0.04) * Math.sqrt(1 - q * q);
    if (position.y > surface) return false;
    if (this.host.settleOnStone(this.landingOf(leaf), leaf.bend)) {
      leaf.active = false;
      return true;
    }
    position.y = surface;
    velocity.multiplyScalar(Math.max(0, 1 - dt * 6));
    const slide = this.cfg.stoneSlideSpeed * (0.4 + 0.6 * q) * dt;
    position.x += (dx / dist) * slide;
    position.z += (dz / dist) * slide;
    return false;
  }

  /** The season turned: whatever is still in the air is gone, and new paintings fall from now on. */
  public setPaintings(paintings: LeafPaintings): void {
    this.paintings = paintings;
    for (const leaf of this.slots) leaf.active = false;
    this.gustLeft = 0;
    this.flurryLeft = 0;
    this.nextFallIn = this.cfg.firstDelay;
    this.awaitShower(true);
  }

  /** The view was turned: everything in the air changes size with it. */
  public rescale(factor: number): void {
    for (const leaf of this.slots) leaf.scale *= factor;
  }

  public dispose(): void {
    for (const { mesh } of this.buckets) {
      mesh.dispose();
      mesh.geometry.dispose();
    }
    this.material.dispose();
  }

  /** How things fall in this season. */
  private get cfg(): SeasonLeaves['falling'] {
    return this.paintings.season.falling;
  }

  private scheduleFall(): void {
    const cfg = this.cfg;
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

  /** One petal after another lets go while the gust passes. */
  private blowFlurry(dt: number): void {
    const { flurry } = this.paintings.season;
    this.nextFlurryIn -= dt;
    if (!flurry || this.flurryLeft <= 0 || this.nextFlurryIn > 0) return;
    this.flurryLeft--;
    this.nextFlurryIn = THREE.MathUtils.lerp(...flurry.stagger, Math.random());
    this.spawn();
  }

  private awaitShower(first: boolean): void {
    const { shower } = this.paintings.season;
    if (shower) this.nextShowerIn = THREE.MathUtils.lerp(...(first ? shower.first : shower.again), Math.random());
  }

  /** A ginkgo lets go of its leaves: hesitant at first, then from everywhere, and the last ones one by one. */
  public startShower(): void {
    const { shower } = this.paintings.season;
    if (!shower) return;
    this.showerSize = this.showerLeft = Math.round(THREE.MathUtils.lerp(...shower.leaves, Math.random()));
    this.showerAge = 0;
    this.host.onShower();
  }

  private shower(dt: number): void {
    const { shower } = this.paintings.season;
    if (!shower) return;
    if (this.showerLeft <= 0) {
      this.nextShowerIn -= dt;
      if (this.nextShowerIn > 0) return;
      this.awaitShower(false);
      if (this.host.windStrength <= shower.windMost && this.host.rainStrength <= shower.rainMost) this.startShower();
      return;
    }
    this.showerAge += dt / shower.lasts;
    const due = this.showerSize * THREE.MathUtils.smootherstep(Math.min(this.showerAge, 1), 0, 1);
    while (this.showerSize - this.showerLeft < due - 0.5) {
      this.showerLeft--;
      this.spawn('ginkgo');
    }
    if (this.showerAge >= 1) this.showerLeft = 0;
  }

  /** A place in the air for one more, while there is room for it on the water too. */
  private freeSlot(): FallingLeaf | null {
    const { shower } = this.paintings.season;
    const showering = this.showerLeft > 0 && shower !== null;
    const maxAirborne = showering ? shower.airborne : this.cfg.maxAirborne;
    // Hold back while older leaves are still going under to make room.
    const room = showering ? shower.afloat : this.cfg.maxFloating + maxAirborne;
    if (this.host.floatingLeafCount >= room) return null;
    let free: FallingLeaf | null = null;
    let airborne = 0;
    for (const slot of this.slots) {
      if (slot.active) airborne++;
      else free ??= slot;
    }
    return airborne < maxAirborne ? free : null;
  }

  /** Something in the canopy knocks a petal off: it falls from there, if there is room in the air. */
  public drop(shed: () => Readonly<BranchLeafDetachment> | null): void {
    const leaf = this.freeSlot();
    const petal = leaf && shed();
    if (leaf && petal) this.launchFromBranch(leaf, petal);
  }

  /** The wind has lifted one off the stones: it flies off low over the pond. */
  public blowOff(shed: () => Readonly<BranchLeafDetachment> | null): void {
    const leaf = this.freeSlot();
    const lifted = leaf && shed();
    if (!leaf || !lifted) return;
    this.launchFromBranch(leaf, lifted);
    leaf.shedY = 0;
    leaf.blown = true;
  }

  /** `only`: what comes down in a shower. */
  private spawn(only?: LeafKind): void {
    const cfg = this.cfg;
    const { season, variants } = this.paintings;
    const leaf = this.freeSlot();
    if (!leaf) return;
    const { bounds, windDirX, windDirZ, windStrength } = this.host;

    const landscape = bounds.halfWidth > bounds.halfHeight;
    if (Math.random() < (only ? season.shower!.branchShare : season.branchShare[landscape ? 1 : 0])) {
      const shed = this.host.tryDetachBranchLeaf?.(only);
      if (shed && (!only || shed.kind === only)) {
        this.launchFromBranch(leaf, shed);
        return;
      }
    }
    leaf.shedY = 0;
    leaf.emergeTime = 0;
    leaf.blown = false;

    leaf.kind = only ?? season.kinds[Math.random() < season.firstShare ? 0 : 1];
    leaf.variant = Math.floor(Math.random() * variants[leaf.kind]);
    const [smallest, spread] = LEAF_SCALES[leaf.kind];
    leaf.scale = (smallest + Math.random() * spread) * looseSize(season, bounds);
    // Curled up like a dish, or more one way than the other.
    const curl = LEAF_CURL * LEAF_PLANE_SIZE * (1 + Math.random() * 2.2);
    leaf.bend.set(curl * (0.6 + 0.8 * Math.random()), curl * (0.6 + 0.8 * Math.random()), (Math.random() - 0.5) * curl);
    leaf.curlPhase = Math.random() * Math.PI * 2;

    // Aim for a patch of open water. On wide screens the branches already strew the left side.
    const radius = 0.24 * leaf.scale;
    const leftmost = landscape ? cfg.landscapeTargetMin : -0.84;
    let targetX = 0;
    let targetZ = 0;
    for (let attempt = 0; attempt < 24; attempt++) {
      targetZ = pondZFromNorm(bounds, (Math.random() * 2 - 1) * 0.84);
      targetX = THREE.MathUtils.lerp(leftmost, 0.84, Math.random()) * pondHalfWidthAtZ(bounds, targetZ);
      if (this.host.isOpenWater(targetX, targetZ, radius + 0.15)) break;
    }
    leaf.ontoStone = this.host.placeOnStone(this.tmpPlace);
    if (leaf.ontoStone) ({ x: targetX, z: targetZ } = this.tmpPlace);

    // At height y the view is the water-level trapezoid scaled by `view` (0 at the camera, full
    // size at the water) around the camera's centre ray at `centerZ`.
    let x: number;
    let y: number;
    let z: number;
    if (Math.random() < (landscape ? cfg.nearLensShareLandscape : cfg.nearLensShare)) {
      // Shed right in front of the viewer: starts within the narrow view near the lens.
      y = Math.min(
        THREE.MathUtils.lerp(cfg.nearStartYMin, cfg.nearStartYMax, Math.random()),
        bounds.cameraY - 0.7,
      );
      const view = pondViewScaleAtY(bounds, y) * 1.1;
      const waterZ = pondZFromNorm(bounds, Math.random() * 2 - 1);
      x = (Math.random() * 2 - 1) * pondHalfWidthAtZ(bounds, waterZ) * view;
      z = pondFrustumCenterZAtY(bounds, y) + waterZ * view;
    } else {
      // Blows in from just outside the frame, mostly from upwind.
      y = THREE.MathUtils.lerp(cfg.sideStartYMin, cfg.sideStartYMax, Math.random());
      const view = pondViewScaleAtY(bounds, y);
      const lean = 0.35 + windStrength;
      const angle = Math.random() * Math.PI * 2;
      const dirX = Math.cos(angle) - windDirX * lean;
      const dirZ = Math.sin(angle) - windDirZ * lean;
      const edgeX = bounds.topHalfWidth * view + 0.55;
      const edgeZ = (dirZ < 0 ? -bounds.topZ : bounds.bottomZ) * view + 0.55;
      const toEdge = Math.min(
        edgeX / Math.max(Math.abs(dirX), 1e-3),
        edgeZ / Math.max(Math.abs(dirZ), 1e-3),
      );
      x = dirX * toEdge;
      z = pondFrustumCenterZAtY(bounds, y) + dirZ * toEdge;
      if (landscape) {
        // A wide view is further across than a leaf can glide: let it in over the far or near edge
        // abreast of its target, or past the side edge where the target lies beyond that.
        const reach = cfg.landscapeGlide;
        x = targetX + THREE.MathUtils.clamp(x - targetX, -reach, reach);
        if (Math.abs(x) < edgeX) {
          z = pondFrustumCenterZAtY(bounds, y) + (dirZ < 0 ? -edgeZ : edgeZ);
        }
      }
    }

    this.takeOff(leaf);
    leaf.flight.launch(leaf.profile, x, y, z, targetX, targetZ);
  }

  private takeOff(leaf: FallingLeaf): void {
    leaf.profile = FLIGHT_PROFILES[leaf.kind];
    leaf.age = 0;
    leaf.active = true;
  }

  /** Carries on from a branch leaf's exact pose, momentum and light, in the same frame. */
  private launchFromBranch(leaf: FallingLeaf, shed: Readonly<BranchLeafDetachment>): void {
    const { bounds } = this.host;
    leaf.kind = shed.kind;
    leaf.variant = shed.variant;
    leaf.scale = shed.scale;
    leaf.bend.copy(shed.bend);
    leaf.curlPhase = Math.random() * Math.PI * 2;
    leaf.shade = shed.shade;
    leaf.shedY = shed.position.y;
    leaf.blown = false;
    leaf.emergeTime = shed.emerges ? POND_CONFIG.foliage.sakuraShedding.emergeTime : 0;

    // Upper boughs feed the far and middle water, lower boughs the middle and near water.
    const upper = shed.branchZone === 'upper';
    const radius = 0.24 * leaf.scale;
    const target = this.tmpTarget;
    for (let attempt = 0; attempt < 24; attempt++) {
      pondXZFromNorm(
        bounds,
        THREE.MathUtils.lerp(-0.45, upper ? 0.78 : 0.75, Math.random()),
        upper
          ? THREE.MathUtils.lerp(-0.76, 0.4, Math.random())
          : THREE.MathUtils.lerp(-0.15, 0.76, Math.random()),
        target,
      );
      if (this.host.isOpenWater(target.x, target.z, radius + 0.15)) break;
    }
    leaf.ontoStone = this.host.placeOnStone(this.tmpPlace);
    if (leaf.ontoStone) ({ x: target.x, z: target.z } = this.tmpPlace);

    const { position: p } = shed;
    this.takeOff(leaf);
    leaf.flight.launch(leaf.profile, p.x, p.y, p.z, target.x, target.z, shed.velocity, shed.quaternion);
  }

  private land(leaf: FallingLeaf): void {
    leaf.active = false;
    this.host.onLeafLanded(this.landingOf(leaf));
  }

  private landingOf(leaf: FallingLeaf): Readonly<LeafLanding> {
    const { flight } = leaf;
    const out = this.landing;
    out.kind = leaf.kind;
    out.variant = leaf.variant;
    out.scale = leaf.scale;
    out.position.copy(flight.position);
    out.velocity.copy(flight.velocity);
    out.quaternion.copy(flight.quaternion);
    out.spin = flight.angularVelocity.y;
    return out;
  }

  /** Writes every leaf in the air into the draw call for its height, nearer ones after farther ones. */
  private draw(elapsedTime: number): void {
    const { order } = this;
    for (let i = 1; i < order.length; i++) {
      const leaf = order[i];
      let at = i;
      for (; at > 0 && order[at - 1].flight.position.y > leaf.flight.position.y; at--) order[at] = order[at - 1];
      order[at] = leaf;
    }
    for (const bucket of this.buckets) bucket.count = 0;
    for (const leaf of order) if (leaf.active) this.drawLeaf(leaf, elapsedTime);
    for (const { mesh, pose, bend, light, count } of this.buckets) {
      // The transparent stand-in of the first frame stays until it has been drawn once.
      mesh.visible = count > 0 || !this.warmedUp;
      if (count === 0) continue;
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      pose.needsUpdate = true;
      bend.needsUpdate = true;
      light.needsUpdate = true;
    }
    this.warmedUp = true;
  }

  private drawLeaf(leaf: FallingLeaf, elapsedTime: number): void {
    const { bounds } = this.host;
    const { flight } = leaf;
    const p = flight.position;
    const view = this.tmpView.set(p.x, p.y - bounds.cameraY, p.z - bounds.cameraZ).normalize();
    const quat = this.tmpQuat.copy(flight.quaternion);
    const n = this.tmpY.copy(flight.normal);
    const facing = n.dot(view);
    if (Math.abs(facing) < MIN_FACING) {
      const side = facing > 0 ? 1 : -1;
      const flat = Math.sqrt((1 - MIN_FACING * MIN_FACING) / Math.max(1 - facing * facing, 1e-4));
      const tilted = this.tmpTilted
        .copy(n)
        .addScaledVector(view, -facing)
        .multiplyScalar(flat)
        .addScaledVector(view, MIN_FACING * side)
        .normalize();
      quat.setFromUnitVectors(n, tilted).multiply(flight.quaternion);
    }

    // Dry leaves flex a little in the air (not at once: they let go in the shape they hung in); their
    // shape eases to the floating leaf's at the water.
    const airborne = THREE.MathUtils.smoothstep(p.y, 0, 1.2);
    const loose = leaf.shedY > 0 ? THREE.MathUtils.smoothstep(leaf.age, 0, 0.8) : 1;
    const flex = airborne * (1 + 0.25 * loose * Math.sin(elapsedTime * 5.1 + leaf.curlPhase));
    const dish = LEAF_CURL * LEAF_PLANE_SIZE * (1 - airborne);
    // Fresh off a branch: the canopy's light eases out.
    const canopyShare =
      leaf.shedY > 0
        ? THREE.MathUtils.smoothstep(p.y, POND_CONFIG.foliage.branches.canopyGlowFadeY, leaf.shedY)
        : 0;
    const emerged = leaf.emergeTime > 0 ? THREE.MathUtils.smoothstep(leaf.age, 0, leaf.emergeTime) : 1;

    let level = 0;
    while (p.y > this.buckets[level].below) level++;
    const bucket = this.buckets[level];
    const slot = bucket.count++;
    const layer = this.paintings.layers[leaf.kind] + leaf.variant;
    this.tmpScale.setScalar(LEAF_PLANE_SIZE * leaf.scale);
    bucket.mesh.setMatrixAt(slot, this.tmpMatrix.compose(p, quat, this.tmpScale));
    bucket.bend.setXYZ(slot, leaf.bend.x * flex + dish, leaf.bend.y * flex + dish, leaf.bend.z * flex);
    bucket.pose.setXYZ(
      slot,
      layer,
      lensBlurAt(bounds, p.y, p.z),
      lensFadeAt(bounds, p.x, p.y, p.z) * emerged,
    );
    bucket.light.setXY(slot, canopyShare, leaf.shade);
  }

  /** Shadow on the pond floor: far, wide and faint while high, joining the floating leaf's. */
  private addShadow(leaf: FallingLeaf): void {
    const { position: p, quaternion } = leaf.flight;
    const { bedDepth } = this.host.bounds;
    const stem = this.tmpZ.set(0, 0, 1).applyQuaternion(quaternion);
    const reach = (bedDepth + p.y) * 0.36;
    this.shadows.add(
      p.x + this.host.shadowOffsetX * reach,
      -bedDepth + 0.1,
      p.z + this.host.shadowOffsetZ * reach,
      Math.atan2(stem.x, stem.z),
      leaf.scale * (1.05 + 0.3 * p.y),
      FLOATING_SHADOW * Math.pow(Math.max(0, 1 - p.y / 4), 2),
    );
  }

  private static createMaterial(uniforms: Record<string, THREE.IUniform>): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      transparent: true,
      depthWrite: false,
      roughness: 0.62,
      metalness: 0.02,
    });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
        .replace('#include <begin_vertex>', VERTEX_MAIN)
        .replace(
          '#include <project_vertex>',
          /* glsl */ `vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
          gl_Position = projectionMatrix * mvPosition;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <map_pars_fragment>', FRAGMENT_PARS)
        .replace('#include <map_fragment>', MAP_FRAGMENT)
        .replace('#include <normal_fragment_begin>', NORMAL_FRAGMENT)
        .replace('#include <opaque_fragment>', CANOPY_LIGHT_FRAGMENT);
    };
    return material;
  }
}
