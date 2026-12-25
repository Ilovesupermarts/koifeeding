import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { FountainDisturbance, PondBounds, PondSeason, ShorelineCollider } from '../types/pond';
import {
  pondFrustumCenterZAtY,
  pondHalfWidthAtZ,
  pondViewScaleAtY,
  pondXZFromNorm,
  pondZFromNorm,
} from '../utils/pondFrustum';
import { airborneOrder, lensBlurAt, lensFadeAt } from '../utils/lens';
import { LeafFlight, type LeafBreeze } from './leafFlight';
import {
  BOKEH_LEAF_INSET,
  BOKEH_BLUR_UNIT,
  CANOPY_LIGHT_GLSL,
  LEAF_UNDERSIDE_GLSL,
  type CanopyLightUniforms,
} from './leafTexture';
import { FLOATING_SHADOW, type LeafShadows } from './LeafShadows';
import { WET_LEAF_GLSL, type WetLeafUniforms } from './leafWetness';
import type { BranchLeafDetachment } from './OverhangingBranches';

export type LeafKind = 'ginkgo' | 'momiji' | 'sakuraPetal' | 'sakuraBlossom';

/** Smallest size of each kind (× `LEAF_PLANE_SIZE`), and how much larger it may be. */
export const LEAF_SCALES: Readonly<Record<LeafKind, readonly [number, number]>> = (() => {
  const { petalScaleMin, petalScaleMax, blossomScaleMin, blossomScaleMax } = POND_CONFIG.foliage.sakuraPetals;
  return {
    ginkgo: [0.78, 0.34],
    momiji: [0.85, 0.38],
    sakuraPetal: [petalScaleMin, petalScaleMax - petalScaleMin],
    sakuraBlossom: [blossomScaleMin, blossomScaleMax - blossomScaleMin],
  };
})();

/** What falls and floats in a season. */
export interface SeasonLeaves {
  readonly kinds: readonly [LeafKind, LeafKind];
  /** Share of falling leaves that are of the first kind. */
  readonly firstShare: number;
  /** How many of each kind float when the season begins. */
  readonly afloat: readonly [number, number];
  /** Sizes of what already lies on the floor then (smallest, and how much larger). */
  readonly sunkenScale: readonly [number, number];
}

export const SEASON_LEAVES: Readonly<Record<PondSeason, SeasonLeaves>> = (() => {
  const { ginkgoLeafCount, momijiLeafCount, sakuraPetals: petals } = POND_CONFIG.foliage;
  return {
    autumn: {
      kinds: ['ginkgo', 'momiji'],
      firstShare: 0.45,
      afloat: [ginkgoLeafCount, momijiLeafCount],
      sunkenScale: [0.7, 0.35],
    },
    sakura: {
      kinds: ['sakuraBlossom', 'sakuraPetal'],
      firstShare: petals.blossomFallShare,
      afloat: [petals.blossomCount, petals.petalCount],
      sunkenScale: LEAF_SCALES.sakuraPetal,
    },
  };
})();

/** The active season's paintings of each kind (none for kinds of the other season). */
export interface LeafPaintings {
  readonly season: SeasonLeaves;
  readonly textures: Readonly<Record<LeafKind, readonly THREE.Texture[]>>;
  /** First drop-map layer of each kind of leaf. */
  readonly wetLayers: Readonly<Record<LeafKind, number>>;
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
  readonly fountain: Readonly<FountainDisturbance> | null;
  /** Boulders standing out of the water (waterline circles). */
  readonly shorelineColliders: readonly ShorelineCollider[];
  readonly floatingLeafCount: number;
  /** True when a leaf of this radius would land on open water. */
  isOpenWater(x: number, z: number, radius: number): boolean;
  onLeafLanded(landing: Readonly<LeafLanding>): void;
  /** Takes a leaf off an overhanging branch, if one is ready to fall. */
  tryDetachBranchLeaf?(preferredKind?: LeafKind): Readonly<BranchLeafDetachment> | null;
}

interface FallingLeaf {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: LeafUniforms;
  readonly flight: LeafFlight;
  active: boolean;
  kind: LeafKind;
  variant: number;
  scale: number;
  curl: number;
  curlPhase: number;
  /** Daylight share it left its branch with (`BranchLeafDetachment.shade`). */
  shade: number;
  /** Height it was shed at (0 = not from a branch). */
  shedY: number;
  /** Blur (world units) baked into the branch leaf beyond the lens blur, easing out in flight. */
  blurCarry: number;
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
  /** How much of the canopy's light (backlight, shade) is still on the leaf, and its shade. */
  uCanopyShare: { value: number };
  uCanopyShade: { value: number };
  /** The leaf's layer in the drop map. */
  uWetLayer: { value: number };
}

const BLUR_TAPS = 16;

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
  uniform float uCanopyShare;
  uniform float uCanopyShade;
  uniform float uWetLayer;
  ${CANOPY_LIGHT_GLSL}
  ${LEAF_UNDERSIDE_GLSL}
  ${WET_LEAF_GLSL}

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

/** A leaf fresh off its branch keeps the canopy's light, fading as it drops out of it; then rain. */
const CANOPY_LIGHT_FRAGMENT = /* glsl */ `
  if (uCanopyShare > 0.0) {
    vec3 canopyN = normalize(leafNormal * uFace);
    outgoingLight += uCanopyShare
      * canopyBacklight(diffuseColor.rgb, leafQ / uLeafSize, canopyN, uCanopyShade);
    outgoingLight *= mix(1.0, uCanopyShade, uCanopyShare);
  }
  if (uWetness > 0.0) {
    vec2 wetUv = vec2(leafQ.x, -leafQ.y) / uLeafSize + 0.5;
    outgoingLight = wetLeaf(outgoingLight, wetUv, uWetLayer, uWorldX, uWorldZ,
      uBlur / uLeafSize, mix(1.0, uCanopyShade, uCanopyShare));
  }
  #include <opaque_fragment>
`;

/**
 * Leaves (in spring, petals) shed from the trees above the viewer: most let go of an overhanging branch
 * (`FallingLeafHost.tryDetachBranchLeaf`), others appear blurred right in front of the
 * screen (or blow in from the side). They flutter down on `LeafFlight` physics while coming into
 * focus, and touch the water sharp, where `FallingLeafHost.onLeafLanded` takes them over.
 *
 * Each airborne leaf is drawn on a horizontal quad large enough for its blur disc; the fragment
 * shader projects the tilted, curled leaf onto it. `surfaceGroup` belongs in the surface scene;
 * the shadows on the pond floor go into the foliage's `LeafShadows`.
 */
export class FallingLeaves {
  public readonly surfaceGroup = new THREE.Group();

  private readonly slots: FallingLeaf[] = [];
  private readonly quadGeometry: THREE.PlaneGeometry;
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
  private nextFallIn: number = POND_CONFIG.foliage.falling.firstDelay;
  private warmedUp = false;
  /** Leaves of the current gust still to be shaken loose. */
  private gustLeft = 0;

  private readonly tmpTarget = { x: 0, z: 0 };
  private readonly tmpX = new THREE.Vector3();
  private readonly tmpY = new THREE.Vector3();
  private readonly tmpZ = new THREE.Vector3();
  private readonly tmpView = new THREE.Vector3();
  private readonly tmpTilted = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor(
    private readonly host: FallingLeafHost,
    private paintings: LeafPaintings,
    private readonly shadows: LeafShadows,
    private readonly canopyLight: CanopyLightUniforms,
    private readonly wet: WetLeafUniforms,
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
        uCanopyShare: { value: 0 },
        uCanopyShade: { value: 1 },
        uWetLayer: { value: 0 },
      };
      const material = this.createMaterial(uniforms);
      // Drawn fully transparent in the first frame, so the shader compiles at startup and the
      // first falling leaf causes no hitch.
      material.opacity = 0;
      const mesh = new THREE.Mesh(this.quadGeometry, material);
      mesh.scale.setScalar(0.01);
      mesh.frustumCulled = false;

      this.surfaceGroup.add(mesh);
      this.slots.push({
        mesh,
        material,
        uniforms,
        flight: new LeafFlight(),
        active: false,
        kind: 'ginkgo',
        variant: 0,
        scale: 1,
        curl: LEAF_CURL,
        curlPhase: 0,
        shade: 1,
        shedY: 0,
        blurCarry: 0,
      });
    }
  }

  public update(dt: number, elapsedTime: number): void {
    const cfg = POND_CONFIG.foliage.falling;
    const host = this.host;

    this.nextFallIn -= dt;
    if (this.nextFallIn <= 0) this.scheduleFall(elapsedTime);

    const gust = 0.8 + 0.2 * Math.sin(elapsedTime * 0.9);
    const windX = host.windDirX * host.windStrength * cfg.windGain * gust;
    const windZ = host.windDirZ * host.windStrength * cfg.windGain * gust;
    const fountain = host.fountain;

    for (const leaf of this.slots) {
      if (!leaf.active) {
        if (this.warmedUp) leaf.mesh.visible = false;
        continue;
      }
      const { position, normal } = leaf.flight;
      this.breeze.x = windX;
      this.breeze.z = windZ;
      // Air slips round the bamboo and stonework: keeps leaves from falling through them.
      if (fountain) {
        this.slipRound(position, fountain.stoneCenterX, fountain.stoneCenterZ, fountain.stoneRadius + 1.1, 5);
      }
      for (const stone of host.shorelineColliders) {
        this.slipRound(position, stone.x, stone.z, stone.radius + 0.6, 2.5);
      }
      leaf.flight.step(dt, this.breeze);
      for (const stone of host.shorelineColliders) this.slideOffStone(leaf.flight, stone, dt);

      // A tilted leaf touches the water with its lower edge first.
      const lean = Math.sqrt(Math.max(0, 1 - normal.y * normal.y));
      if (position.y <= 0.02 + 0.3 * LEAF_PLANE_SIZE * leaf.scale * lean) {
        this.land(leaf);
        continue;
      }
      this.syncLeaf(leaf, elapsedTime);
      this.addShadow(leaf);
    }
    this.warmedUp = true;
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

  /** A leaf that still comes down on a boulder's crown slides over it and into the water. */
  private slideOffStone(flight: LeafFlight, stone: ShorelineCollider, dt: number): void {
    const { position, velocity } = flight;
    const dx = position.x - stone.x;
    const dz = position.z - stone.z;
    const dist = Math.hypot(dx, dz);
    const rim = stone.radius + 0.12;
    if (dist >= rim || dist < 1e-3) return;
    const q = dist / rim;
    const surface = (stone.height + 0.04) * Math.sqrt(1 - q * q);
    if (position.y > surface) return;
    position.y = surface;
    velocity.multiplyScalar(Math.max(0, 1 - dt * 6));
    const slide = POND_CONFIG.foliage.falling.stoneSlideSpeed * (0.4 + 0.6 * q) * dt;
    position.x += (dx / dist) * slide;
    position.z += (dz / dist) * slide;
  }

  /** The season turned: whatever is still in the air is gone, and new paintings fall from now on. */
  public setPaintings(paintings: LeafPaintings): void {
    this.paintings = paintings;
    for (const leaf of this.slots) {
      leaf.active = false;
      leaf.material.map = this.firstTexture();
    }
    this.gustLeft = 0;
    this.nextFallIn = POND_CONFIG.foliage.falling.firstDelay;
  }

  public dispose(): void {
    this.quadGeometry.dispose();
    for (const leaf of this.slots) leaf.material.dispose();
  }

  private scheduleFall(elapsedTime: number): void {
    const cfg = POND_CONFIG.foliage.falling;
    const windy = Math.max(0, this.host.windStrength - 0.16);

    this.spawn(elapsedTime);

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

  private spawn(elapsedTime: number): void {
    const cfg = POND_CONFIG.foliage.falling;
    // Hold back while older leaves are still going under to make room.
    if (this.host.floatingLeafCount >= cfg.maxFloating + cfg.maxAirborne) return;
    const leaf = this.slots.find((l) => !l.active);
    if (!leaf) return;
    const { bounds, windDirX, windDirZ, windStrength } = this.host;

    const { branchDetachShare, branchDetachShareLandscape } = POND_CONFIG.foliage.branches;
    const landscape = bounds.halfWidth > bounds.halfHeight;
    if (Math.random() < (landscape ? branchDetachShareLandscape : branchDetachShare)) {
      const shed = this.host.tryDetachBranchLeaf?.();
      if (shed) {
        this.launchFromBranch(leaf, shed, elapsedTime);
        return;
      }
    }
    leaf.shedY = 0;
    leaf.blurCarry = 0;

    const { season, textures } = this.paintings;
    leaf.kind = season.kinds[Math.random() < season.firstShare ? 0 : 1];
    leaf.variant = Math.floor(Math.random() * textures[leaf.kind].length);
    const [smallest, spread] = LEAF_SCALES[leaf.kind];
    leaf.scale = smallest + Math.random() * spread;
    leaf.curl = LEAF_CURL * (1 + Math.random() * 2.2);
    leaf.curlPhase = Math.random() * Math.PI * 2;
    this.dress(leaf);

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

    leaf.flight.launch(x, y, z, targetX, targetZ);
    leaf.active = true;
    leaf.mesh.visible = true;
  }

  /** Puts on the painting (and its water beads) of the leaf's kind and variant. */
  private dress(leaf: FallingLeaf): void {
    const { textures, wetLayers } = this.paintings;
    leaf.material.map = textures[leaf.kind][leaf.variant];
    leaf.uniforms.uWetLayer.value = wetLayers[leaf.kind] + leaf.variant;
  }

  private firstTexture(): THREE.Texture {
    const { season, textures } = this.paintings;
    return textures[season.kinds[0]][0];
  }

  /** Carries on from a branch leaf's exact pose, momentum, blur and light, in the same frame. */
  private launchFromBranch(
    leaf: FallingLeaf,
    shed: Readonly<BranchLeafDetachment>,
    elapsedTime: number,
  ): void {
    const { bounds } = this.host;
    leaf.kind = shed.kind;
    leaf.variant = shed.variant;
    leaf.scale = shed.scale;
    leaf.curl = LEAF_CURL * (1 + Math.random() * 0.8);
    leaf.curlPhase = Math.random() * Math.PI * 2;
    this.dress(leaf);
    leaf.shade = shed.shade;
    leaf.shedY = shed.position.y;
    leaf.blurCarry =
      (shed.blurPx / (BOKEH_BLUR_UNIT * BOKEH_LEAF_INSET)) * LEAF_PLANE_SIZE * leaf.scale -
      lensBlurAt(bounds, shed.position.y);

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

    const { position: p } = shed;
    leaf.flight.launch(p.x, p.y, p.z, target.x, target.z, shed.velocity, shed.quaternion);
    leaf.active = true;
    leaf.mesh.visible = true;
    this.syncLeaf(leaf, elapsedTime);
  }

  private land(leaf: FallingLeaf): void {
    leaf.active = false;
    leaf.mesh.visible = false;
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

  /** Projects the leaf's pose toward the camera and sizes its quad, blur and fade. */
  private syncLeaf(leaf: FallingLeaf, elapsedTime: number): void {
    const { cameraY, cameraZ } = this.host.bounds;
    const { flight, uniforms, mesh } = leaf;
    const p = flight.position;

    const ax = this.tmpX.set(1, 0, 0).applyQuaternion(flight.quaternion);
    const ay = this.tmpY.copy(flight.normal);
    const az = this.tmpZ.set(0, 0, 1).applyQuaternion(flight.quaternion);
    const view = this.tmpView.set(p.x, p.y - cameraY, p.z - cameraZ).normalize();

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
    const airborne = THREE.MathUtils.smoothstep(p.y, 0, 1.2);
    const flex = leaf.curl * (1 + 0.25 * Math.sin(elapsedTime * 5.1 + leaf.curlPhase));
    uniforms.uCurl.value = THREE.MathUtils.lerp(LEAF_CURL, flex, airborne) / leaf.scale;
    uniforms.uLeafSize.value = LEAF_PLANE_SIZE * leaf.scale;

    // Focused on the water: the blur disc grows linearly with distance from it, up to the full
    // lens aperture at the camera (thin-lens blur measured at the leaf's own depth).
    let blur = lensBlurAt(this.host.bounds, p.y);
    if (leaf.shedY > 0) {
      // Fresh off a branch: ease the branch leaf's pre-baked blur and canopy light out.
      const branches = POND_CONFIG.foliage.branches;
      const carry = THREE.MathUtils.smoothstep(p.y, leaf.shedY - 1.5, leaf.shedY);
      blur = Math.max(0, blur + leaf.blurCarry * carry);
      uniforms.uCanopyShare.value = THREE.MathUtils.smoothstep(
        p.y,
        branches.canopyGlowFadeY,
        leaf.shedY,
      );
      uniforms.uCanopyShade.value = leaf.shade;
    } else {
      uniforms.uCanopyShare.value = 0;
    }
    uniforms.uBlur.value = blur;

    // The quad must hold the whole projected leaf (corner radius, stretched off-axis) + its blur.
    const stretch = Math.hypot(1, sx, sz);
    const extent = LEAF_PLANE_SIZE * leaf.scale * 0.62 * stretch + blur;
    mesh.position.copy(p);
    mesh.scale.set(extent, 1, extent);
    // Draw nearer leaves over farther ones; below the mist veil draw with the floating leaves.
    // Above the branches (wood 28, leaves 29) it passes in front of them, lower down behind.
    mesh.renderOrder = p.y > 0.28 ? airborneOrder(p.y) : 13;
    leaf.material.opacity = lensFadeAt(this.host.bounds, p.x, p.y, p.z);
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

  private createMaterial(uniforms: LeafUniforms): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      map: this.firstTexture(),
      transparent: true,
      depthWrite: false,
      roughness: 0.62,
      metalness: 0.02,
    });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms, this.canopyLight, this.wet);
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
        .replace('#include <normal_fragment_begin>', NORMAL_FRAGMENT)
        .replace('#include <opaque_fragment>', CANOPY_LIGHT_FRAGMENT);
    };
    material.customProgramCacheKey = () => 'falling-leaf';
    return material;
  }
}
