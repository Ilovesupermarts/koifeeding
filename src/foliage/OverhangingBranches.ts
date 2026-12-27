import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import type { AtmosphereState, PondBounds, PondSeason } from '../types/pond';
import { OVERHEAD_LIGHT_GLSL, glslFloat as f, lampColorInto, type OverheadLightUniforms } from '../utils/overheadLightGlsl';
import {
  pondFrustumCenterZAtY,
  pondHalfWidthAtZ,
  pondViewScaleAtY,
  pondZFromNorm,
} from '../utils/pondFrustum';
import { CANOPY_ORDER, lensBlurAt } from '../utils/lens';
import { wander } from '../utils/wander';
import { LEAF_CURL, LEAF_PLANE_SIZE } from './FallingLeaves';
import {
  AUTUMN_CANOPY_TINT,
  BOKEH_BLUR_UNIT,
  BOKEH_LEAF_INSET,
  CANOPY_LIGHT_GLSL,
  LEAF_UNDERSIDE_GLSL,
  createBokehLeafTexture,
  createCanopyShadowClusterTexture,
  type CanopyLightUniforms,
} from './leafTexture';
import { WET_LEAF_GLSL, type WetLeafUniforms } from './leafWetness';
import { BACKING_SAKURA, LOOSE_PETAL_VARIANTS, SAKURA_SPURS } from './sakuraTexture';
import { LEAF_SCALES, looseSize, SEASON_LEAVES, type LeafKind } from './seasonLeaves';

const CFG = POND_CONFIG.foliage.branches;
const SAKURA = POND_CONFIG.foliage.sakuraBranches;
const SHEDDING = POND_CONFIG.foliage.sakuraShedding;
const BOUNCE = SAKURA.bounce;
const KICK = new THREE.Vector3();

/** What hangs on the boughs: single leaves in autumn, whole clusters of blossoms in spring. */
export type CanopyKind = 'ginkgo' | 'momiji' | 'sakura';
/** The active season's paintings (nothing for what does not grow in it). */
export type CanopyCanvases = Readonly<Record<CanopyKind, readonly HTMLCanvasElement[]>>;

/** A leaf letting go of its twig, exactly as it hung there. Reused: read it at once. */
export interface BranchLeafDetachment {
  kind: LeafKind;
  /** Index of the painted texture variant within its kind. */
  variant: number;
  scale: number;
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  branchZone: 'upper' | 'lower';
  /** Share of the daylight reaching it between the leaves above (0..1). */
  shade: number;
  /** One petal of a cluster that stays: it comes out from under its neighbours. */
  emerges: boolean;
}

interface BoughSpec {
  readonly zone: 'upper' | 'lower';
  /** Corner sprig close to the lens: nothing on it may reach past `tipReach`. */
  readonly foreground?: boolean;
  readonly rootV: number;
  readonly rootY: number;
  readonly tipV: number;
  readonly tipY: number;
  /** Tip's distance from the left edge: share of the reach left for wood (corner sprig: of the whole reach). */
  readonly tipReach: number;
  /** Stretch of the bank (normalized) its twigs keep to; neighbours may overlap a little. */
  readonly band: readonly [number, number];
  /** Sideways bow of the bough (normalized screen height; negative = toward the far edge). */
  readonly bow: number;
  readonly radius: number;
  readonly twigs: number;
  readonly leaves: number;
  /** Grows short spurs instead of long twigs, so small foliage sits close together. */
  readonly spurred?: boolean;
  /** Chance of each `[kind, variant]`. */
  readonly foliage: ReadonlyArray<readonly [CanopyKind, number, number]>;
}

/** Off-screen start of every bough (normalized; -1 is the left screen edge). */
const ROOT_U = -1.08;

/**
 * Two flat layers, so every spray has one focus of its own and sharp and soft leaves never mix:
 * five sweeping boughs low over the water (gently soft), and two short sprigs close to the lens
 * in the left corners (creamy). The two upper maples grow into one cascade and the three lower
 * sprays nestle against each other; the gap between them is a window for the mid-left boulders.
 */
const BOUGHS_AUTUMN: readonly BoughSpec[] = [
  {
    // Arches across the top-left corner, behind the location badge.
    zone: 'upper',
    rootV: -0.94,
    rootY: 4.35,
    tipV: -0.74,
    tipY: 4.05,
    tipReach: 0.96,
    band: [-1.02, -0.56],
    bow: -0.04,
    radius: 0.022,
    twigs: 7,
    leaves: 46,
    foliage: [['momiji', 0, 0.4], ['momiji', 1, 0.18], ['momiji', 2, 0.28], ['momiji', 3, 0.14]],
  },
  {
    // Carries the cascade on, down and out over the open water, airy at its end.
    zone: 'upper',
    rootV: -0.7,
    rootY: 4.15,
    tipV: -0.42,
    tipY: 3.85,
    tipReach: 0.94,
    band: [-0.74, -0.32],
    bow: -0.06,
    radius: 0.024,
    twigs: 7,
    leaves: 46,
    foliage: [['momiji', 0, 0.4], ['momiji', 1, 0.18], ['momiji', 2, 0.28], ['momiji', 3, 0.14]],
  },
  {
    zone: 'lower',
    rootV: 0.4,
    rootY: 4.1,
    tipV: 0.26,
    tipY: 3.85,
    tipReach: 0.76,
    band: [0.23, 0.5],
    bow: 0.02,
    radius: 0.018,
    twigs: 6,
    leaves: 40,
    spurred: true,
    foliage: [['ginkgo', 0, 0.4], ['ginkgo', 2, 0.34], ['ginkgo', 1, 0.26]],
  },
  {
    zone: 'lower',
    rootV: 0.68,
    rootY: 4.25,
    tipV: 0.54,
    tipY: 3.95,
    tipReach: 0.94,
    band: [0.44, 0.82],
    bow: 0.05,
    radius: 0.022,
    twigs: 6,
    leaves: 36,
    foliage: [['momiji', 0, 0.4], ['momiji', 1, 0.18], ['momiji', 2, 0.28], ['momiji', 3, 0.14]],
  },
  {
    zone: 'lower',
    rootV: 0.96,
    rootY: 4.35,
    tipV: 0.88,
    tipY: 4.1,
    tipReach: 0.86,
    band: [0.76, 1.02],
    bow: 0.02,
    radius: 0.018,
    twigs: 5,
    leaves: 24,
    spurred: true,
    foliage: [['ginkgo', 0, 0.42], ['ginkgo', 1, 0.3], ['ginkgo', 2, 0.28]],
  },
  {
    // Close to the lens: soft maple in the top-left corner.
    zone: 'upper',
    foreground: true,
    rootV: -0.98,
    rootY: 6.85,
    tipV: -0.76,
    tipY: 6.6,
    tipReach: 0.34,
    band: [-1.02, -0.78],
    bow: 0,
    radius: 0.014,
    twigs: 2,
    leaves: 11,
    foliage: [['momiji', 0, 0.55], ['momiji', 1, 0.3], ['momiji', 2, 0.15]],
  },
  {
    // Close to the lens: soft ginkgo with a little maple in the bottom-left corner.
    zone: 'lower',
    foreground: true,
    rootV: 0.96,
    rootY: 6.85,
    tipV: 0.76,
    tipY: 6.6,
    tipReach: 0.38,
    band: [0.78, 1.02],
    bow: 0,
    radius: 0.014,
    twigs: 2,
    leaves: 11,
    spurred: true,
    foliage: [['ginkgo', 0, 0.4], ['ginkgo', 1, 0.3], ['momiji', 2, 0.3]],
  },
];

/**
 * The same seven boughs in the same two layers (so framing, reach and the window for the mid-left
 * boulders stay as they are), as old cherry trees in full bloom. Variants: 0 hero, 1 bouquet,
 * 2 airy tip, 3 shaded backing, 4 with young leaves, 5 near white, 6 buds.
 */
const BOUGHS_SAKURA: readonly BoughSpec[] = [
  {
    ...BOUGHS_AUTUMN[0],
    radius: 0.032,
    leaves: 47,
    foliage: [['sakura', 0, 0.27], ['sakura', 1, 0.22], ['sakura', 5, 0.17], ['sakura', 2, 0.08], ['sakura', 3, 0.18], ['sakura', 6, 0.04], ['sakura', 4, 0.04]],
  },
  {
    ...BOUGHS_AUTUMN[1],
    radius: 0.034,
    leaves: 47,
    foliage: [['sakura', 0, 0.24], ['sakura', 1, 0.2], ['sakura', 5, 0.18], ['sakura', 2, 0.12], ['sakura', 3, 0.18], ['sakura', 6, 0.04], ['sakura', 4, 0.04]],
  },
  {
    ...BOUGHS_AUTUMN[2],
    radius: 0.026,
    leaves: 34,
    foliage: [['sakura', 0, 0.22], ['sakura', 1, 0.16], ['sakura', 2, 0.14], ['sakura', 5, 0.1], ['sakura', 6, 0.08], ['sakura', 3, 0.16], ['sakura', 4, 0.14]],
  },
  {
    ...BOUGHS_AUTUMN[3],
    radius: 0.032,
    leaves: 41,
    foliage: [['sakura', 0, 0.22], ['sakura', 1, 0.18], ['sakura', 2, 0.12], ['sakura', 5, 0.12], ['sakura', 6, 0.05], ['sakura', 3, 0.17], ['sakura', 4, 0.14]],
  },
  {
    ...BOUGHS_AUTUMN[4],
    radius: 0.026,
    leaves: 26,
    foliage: [['sakura', 1, 0.22], ['sakura', 0, 0.2], ['sakura', 2, 0.1], ['sakura', 5, 0.08], ['sakura', 6, 0.1], ['sakura', 3, 0.16], ['sakura', 4, 0.14]],
  },
  {
    // Close to the lens: the rosier clusters, so the creamy blur keeps its colour.
    ...BOUGHS_AUTUMN[5],
    foliage: [['sakura', 1, 0.5], ['sakura', 6, 0.3], ['sakura', 0, 0.2]],
  },
  {
    ...BOUGHS_AUTUMN[6],
    spurred: false,
    foliage: [['sakura', 1, 0.48], ['sakura', 6, 0.32], ['sakura', 0, 0.2]],
  },
];

/** How thick the wood is. */
interface WoodLook {
  /** Limbs (× `BoughSpec.radius`). */
  readonly limb: number;
  /** A twig at its foot (share of its limb there, and at most), and every tip. */
  readonly twig: number;
  readonly twigMax: number;
  readonly tip: number;
  /** How soon a twig thins out on its way to the tip (1: evenly). */
  readonly taper: number;
  /** All of it on wide screens (portrait = 1). */
  readonly landscape: number;
}

/** Everything in which the canopies of the seasons differ. */
interface CanopyLook {
  readonly boughs: readonly BoughSpec[];
  /** Birds fly between its boughs and the corner sprigs: the sprigs are drawn on their own, over the birds. */
  readonly sprigsApart: boolean;
  /** Leaves (or clusters) on all boughs together. */
  readonly count: number;
  /** Size range of the common foliage; the largest sets how far it hangs past the wood. */
  readonly scale: readonly [number, number];
  readonly foregroundScale: number;
  readonly landscapeScale: number;
  readonly gnarl: number;
  /** Share of the `SHINGLE_ROOM_*` its foliage keeps: less lets it bunch up and leave gaps between. */
  readonly room: number;
  /** How much the foliage keeps clear of its limbs, so that they show (0: grows over them). */
  readonly limbsShow: number;
  /** The darkest variant: it hangs a little behind the others and gives the foliage its depth. */
  readonly backing: number;
  /** How strongly that variant is kept to the bank side of its bough (0: grows anywhere). */
  readonly backingInside: number;
  /** Which paintings shade the pond floor. */
  readonly shadowKind: CanopyKind;
  readonly shadowOpacity: number;
  readonly shadeMax: number;
  readonly shadeTint: readonly [number, number, number];
  readonly backlight: number;
  readonly backlightTint: readonly [number, number, number];
  /** Glow of the lit-up foliage at night. */
  readonly leafGlow: number;
  readonly wood: WoodLook;
  readonly barkDark: readonly [number, number, number];
  readonly barkLight: readonly [number, number, number];
  readonly lenticelTint: readonly [number, number, number];
  readonly lenticelStrength: number;
}

const LOOKS: Readonly<Record<PondSeason, CanopyLook>> = {
  autumn: {
    boughs: BOUGHS_AUTUMN,
    sprigsApart: false,
    count: CFG.leafCountTarget,
    scale: [CFG.momijiScaleMin, CFG.momijiScaleMax],
    foregroundScale: CFG.foregroundLeafScale,
    landscapeScale: CFG.landscapeLeafScale,
    gnarl: 0.018,
    room: 1,
    limbsShow: 0,
    backing: 3,
    backingInside: 0,
    shadowKind: 'momiji',
    shadowOpacity: CFG.shadowOpacityMax,
    shadeMax: CFG.canopyShadeMax,
    shadeTint: [0, 0, 0],
    backlight: CFG.backlitTranslucency,
    backlightTint: AUTUMN_CANOPY_TINT,
    leafGlow: POND_CONFIG.overheadLight.leafGlow,
    wood: {
      limb: 1,
      twig: CFG.twigThickness,
      twigMax: CFG.twigRadiusMax,
      tip: CFG.twigTipRadius,
      taper: 0.7,
      landscape: 1,
    },
    barkDark: [0.03, 0.019, 0.014],
    barkLight: [0.112, 0.076, 0.054],
    lenticelTint: [0, 0, 0],
    lenticelStrength: 0,
  },
  sakura: {
    boughs: BOUGHS_SAKURA,
    sprigsApart: true,
    count: SAKURA.clusterCountTarget,
    scale: [SAKURA.clusterScaleMin, SAKURA.clusterScaleMax],
    foregroundScale: SAKURA.foregroundScale,
    landscapeScale: SAKURA.landscapeScale,
    gnarl: SAKURA.gnarl,
    room: SAKURA.clusterRoom,
    limbsShow: SAKURA.limbsShow,
    backing: BACKING_SAKURA,
    backingInside: SAKURA.backingInside,
    shadowKind: 'sakura',
    shadowOpacity: SAKURA.shadowOpacityMax,
    shadeMax: SAKURA.canopyShadeMax,
    shadeTint: SAKURA.shadeTint,
    backlight: SAKURA.backlitTranslucency,
    backlightTint: SAKURA.backlightTint,
    leafGlow: POND_CONFIG.overheadLight.sakura.leafGlow,
    wood: SAKURA.wood,
    barkDark: SAKURA.barkDark,
    barkLight: SAKURA.barkLight,
    lenticelTint: SAKURA.lenticelTint,
    lenticelStrength: SAKURA.lenticelStrength,
  },
};

/** Size range of one painting. */
function scaleRange(look: CanopyLook, kind: CanopyKind, variant: number): readonly [number, number] {
  if (kind === 'ginkgo') return [CFG.ginkgoScaleMin, CFG.ginkgoScaleMax];
  if (kind === 'sakura' && SAKURA_SPURS.includes(variant)) return [SAKURA.spurScaleMin, SAKURA.spurScaleMax];
  return look.scale;
}

const BOUGH_NODES = 13;
const TWIG_NODES = 8;
/** A limb is drawn in one piece: its bough, then the leader that carries it on (they share a node). */
const LIMB_NODES = BOUGH_NODES + TWIG_NODES - 1;
/** Ways a twig may grow, tried when the canopy is laid out: forks and lengths as shares of its own, bends in radians. */
const FORK_TRIES = [1, 0.75, 1.25] as const;
const LENGTH_TRIES = [1, 0.8, 0.62] as const;
const CURL_TRIES = [-0.7, -0.3, 0, 0.4, -1.1, 0.8, 1.2] as const;
/** Where the stem meets the twig: painted stem end, in leaf planes from the leaf's centre. */
const STEM_END = 0.44;
/** From the leaf's centre to its outermost painted tip, in leaf planes. */
const BLADE_HALF = 0.42;
/** Places tried for each leaf when the canopy is laid out. */
const LEAF_PLACE_TRIES = 24;
/**
 * Ginkgo fans grow in up to three whorls of four along the twig. They fill side by side, the one
 * at the twig's end ahead of the others, so even a twig with few fans is clothed to its base.
 */
const WHORL_NODES = [0.96, 0.62, 0.28] as const;
const WHORL_ORDER = [0, 0, 1, 0, 2, 1, 0, 1, 2, 1, 2, 2] as const;
/**
 * Least distance between two leaves, as a share of their sizes added up: along the bank, at the
 * canopy's outer edge, for a backing leaf, and between the fans of one ginkgo whorl.
 */
const SHINGLE_ROOM_BANK = 0.21;
const SHINGLE_ROOM_TIP = 0.3;
const BACKING_ROOM = 0.15;
const WHORL_ROOM = 0.2;
/** How close to its limb a cluster's middle may lie before the limb stops showing (share of its size). */
const LIMB_ROOM = 0.5;
/** Length of ginkgo twigs as a share of maple ones. */
const SPUR_LENGTH = 0.62;
/** How far below its twig a backing leaf hangs (world units). */
const BACKING_HANG = 0.07;
/** Least a resting leaf faces the viewer (cosine of the angle). */
const MIN_FACING = 0.62;
/** Room for all gusts that can be under way at once: a wide garden takes a slow one 20 s to cross. */
const MAX_GUSTS = 8;
/** How far outside the view the wind is still asked for (lily pads floating back in). */
const GUST_MARGIN = 1.5;

interface Bough extends Springy {
  readonly spec: BoughSpec;
  /** Resting and live node positions (xyz). */
  readonly rest: Float32Array;
  readonly live: Float32Array;
  /** Nodes of the whole limb, leader included: resting, and live as it is drawn. */
  readonly limbRest: Float32Array;
  readonly limb: Float32Array;
  readonly omega: number;
  readonly phase: number;
  length: number;
  /** Length of the whole limb, leader included. */
  limbLength: number;
  swayX: number;
  swayZ: number;
  velX: number;
  velZ: number;
  /** Wind felt this frame (≈ 0 still .. 2 storm gust). */
  force: number;
}

/** What birds do to a bough or twig: it gives under their weight and springs, on top of its sway in the wind. */
interface Springy {
  readonly omega: number;
  /** How far its tip is off its place because of them (`y`: down), and how fast that changes. */
  readonly give: THREE.Vector3;
  readonly giveVel: THREE.Vector3;
  /** Weight on it since the last frame, less the nearer its foot it sits. */
  load: number;
}

interface Twig extends Springy {
  readonly bough: Bough;
  /** Position along the bough (0..1). */
  readonly s: number;
  /** Carries the bough on from its end (`s` = 1), as one limb. */
  readonly leader: boolean;
  readonly rest: Float32Array;
  readonly live: Float32Array;
  readonly omega: number;
  readonly phase: number;
  readonly radius: number;
  /** Has its place in the current layout. */
  grown: boolean;
  length: number;
  swayX: number;
  swayZ: number;
  velX: number;
  velZ: number;
  yaw: number;
  /** How steeply its bough goes down under it because of birds: rise over run along +X and +Z. */
  tiltX: number;
  tiltZ: number;
}

/** One leaf, or one cluster of blossoms: it hangs, shades and moves the same. */
interface CanopyLeaf {
  readonly twig: Twig;
  readonly kind: CanopyKind;
  readonly variant: number;
  /** Size in portrait, and in the current view. */
  readonly baseScale: number;
  scale: number;
  /** Position along the twig (0..1). */
  t: number;
  /** Ginkgo: position of the whorl it belongs to. */
  readonly whorl: number;
  /** Dark leaf hanging behind the others. */
  readonly backing: boolean;
  /** Turn away from the twig's direction, droop and roll (radians). */
  turn: number;
  readonly droop: number;
  readonly roll: number;
  /** Small leaves tremble faster than large ones, no two alike. */
  readonly flutterRate: number;
  /** Small offset in the wind, so neighbours move alike but never in step. */
  readonly phase: number;
  /** Resting direction of the blade seen from above (unit vector, shorter when it hangs down). */
  vaneX: number;
  vaneZ: number;
  readonly restQuat: THREE.Quaternion;
  readonly quat: THREE.Quaternion;
  readonly pos: THREE.Vector3;
  readonly prev: THREE.Vector3;
  /** On a corner sprig that is drawn apart from the boughs. */
  readonly apart: boolean;
  /** Draw position in its sheet: lower leaves first. */
  slot: number;
  shade: number;
  /** How much foliage it covers: it would drop out of sight behind it at once. */
  covers: number;
  /** Seconds since it was shed, or since its last petal went (negative = full-grown). */
  bareFor: number;
  /** Blossom clusters: petals still to give, and the size they leave it (1 = full). */
  petalsLeft: number;
  fullness: number;
}

/** Foliage drawn in one go. */
interface LeafSheet {
  readonly mesh: THREE.InstancedMesh;
  readonly attribute: THREE.InstancedBufferAttribute;
}

interface Gust {
  start: number;
  duration: number;
  strength: number;
  /** Its front has reached the boughs. */
  arrived: boolean;
}

const LEAF_VERTEX = /* glsl */ `
  attribute vec3 aLeaf; // painted leaf, share of light, blur tier (0 = sharpest, fractional)
  varying vec2 vUv;
  varying vec2 vLeafPlane;
  varying vec3 vAxisX;
  varying vec3 vAxisY;
  varying vec3 vAxisZ;
  varying vec3 vViewDir;
  varying float vShade;
  flat varying float vLayer;
  flat varying float vBlurTier;
  flat varying float vBlur;

  // Lens blur (leaf widths) baked into each tier.
  const float TIER_BLUR[${CFG.blurRadiusPx.length}] = float[](${CFG.blurRadiusPx
    .map((px) => f(px / (BOKEH_BLUR_UNIT * BOKEH_LEAF_INSET)))
    .join(', ')});

  void main() {
    vUv = uv;
    vLeafPlane = position.xz / ${f(BOKEH_LEAF_INSET)};
    vAxisX = normalize(instanceMatrix[0].xyz);
    vAxisY = normalize(instanceMatrix[1].xyz);
    vAxisZ = normalize(instanceMatrix[2].xyz);
    vLayer = aLeaf.x;
    vShade = aLeaf.y;
    vBlurTier = aLeaf.z;
    vBlur = mix(TIER_BLUR[int(floor(aLeaf.z))], TIER_BLUR[int(ceil(aLeaf.z))], fract(aLeaf.z));
    vec4 world = instanceMatrix * vec4(position, 1.0);
    vViewDir = cameraPosition - world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const LEAF_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2DArray uLeaves;
  uniform float uLeafCount;
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform vec3 uSunDir;
  uniform float uLightningFlash;
  varying vec2 vUv;
  varying vec2 vLeafPlane;
  varying vec3 vAxisX;
  varying vec3 vAxisY;
  varying vec3 vAxisZ;
  varying vec3 vViewDir;
  varying float vShade;
  flat varying float vLayer;
  flat varying float vBlurTier;
  flat varying float vBlur;
  ${OVERHEAD_LIGHT_GLSL}
  ${CANOPY_LIGHT_GLSL}
  ${LEAF_UNDERSIDE_GLSL}
  ${WET_LEAF_GLSL}

  // Soft sheen, under sun and overhead light, of the airborne leaves' standard material (roughness 0.62, F0 0.04).
  float leafSheen(vec3 n, vec3 v, vec3 l) {
    const float a2 = 0.14776;
    vec3 h = normalize(v + l);
    float nl = max(dot(n, l), 0.0);
    float nv = max(dot(n, v), 0.0);
    float nh = max(dot(n, h), 0.0);
    float d = nh * nh * (a2 - 1.0) + 1.0;
    float smith = nl * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl * nl);
    float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(v, h), 0.0), 5.0);
    return nl * fresnel * (0.5 / max(smith, 1e-4)) * a2 * 0.31831 / (d * d);
  }

  void main() {
    // Blur between the two nearest baked ones, mixed with premultiplied alpha (no halo).
    float tier = floor(vBlurTier);
    vec4 sharper = texture(uLeaves, vec3(vUv, vLayer + tier * uLeafCount));
    vec4 softer = texture(uLeaves, vec3(vUv, vLayer + ceil(vBlurTier) * uLeafCount));
    vec4 leaf = mix(
      vec4(sharper.rgb * sharper.a, sharper.a), vec4(softer.rgb * softer.a, softer.a), vBlurTier - tier);
    if (leaf.a < 0.01) discard;
    leaf.rgb /= leaf.a;
    // Same curled surface and light as the airborne leaf that takes over when this one is shed.
    vec2 bend = vLeafPlane * min(1.0, 0.5 / max(length(vLeafPlane), 1e-4));
    vec3 n = normalize(
      vAxisY - ${f(2 * LEAF_CURL * LEAF_PLANE_SIZE)} * (vAxisX * bend.x + vAxisZ * bend.y));
    vec3 albedo = leaf.rgb;
    if (dot(vAxisY, vViewDir) < 0.0) {
      n = -n;
      albedo = leafUnderside(albedo);
    }
    vec3 light = (uAmbient + uSun * max(dot(n, uSunDir), 0.0)) * 0.31831;
    light += uLampColor * (uLampLevel * LAMP_SURFACE * max(dot(n, LAMP_DIR), 0.0));
    light += vec3(0.10, 0.13, 0.19) * uLightningFlash * (1.0 - 0.6 * abs(n.y));
    vec3 v = normalize(vViewDir);
    vec3 sheen = uSun * leafSheen(n, v, uSunDir)
      + uLampColor * (uLampLevel * LAMP_SURFACE * 3.14159) * leafSheen(n, v, LAMP_DIR);
    vec3 glow = canopyBacklight(albedo, vLeafPlane, n, vShade);
    vec3 color = (albedo * light + glow + sheen) * canopyShade(vShade);
    // Third fetch, only in the rain.
    if (uWetness > 0.0) {
      color = wetLeaf(color, vec2(vLeafPlane.x, -vLeafPlane.y) + 0.5, vLayer, vAxisX, vAxisZ, vBlur, vShade);
    }
    gl_FragColor = vec4(color, leaf.a);
  }
`;

const WOOD_VERTEX = /* glsl */ `
  attribute vec3 aSide;
  attribute vec4 aStrand; // across (-1..1), distance along, wood radius, lens blur radius
  attribute float aTipDistance;
  varying vec3 vSide;
  varying vec3 vViewDir;
  varying vec4 vStrand;
  varying float vTipDistance;

  void main() {
    vSide = aSide;
    vStrand = aStrand;
    vTipDistance = aTipDistance;
    vViewDir = cameraPosition - position;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;

const WOOD_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uNoiseTex;
  uniform vec3 uBarkDark;
  uniform vec3 uBarkLight;
  uniform vec3 uLenticelTint;
  uniform float uLenticelStrength;
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform vec3 uSunDir;
  uniform float uLightningFlash;
  varying vec3 vSide;
  varying vec3 vViewDir;
  varying vec4 vStrand;
  varying float vTipDistance;
  ${OVERHEAD_LIGHT_GLSL}

  // Share of a unit disc lying left of x: integrating a hard edge over the lens' blur disc.
  float discShare(float x) {
    x = clamp(x, -1.0, 1.0);
    return 0.5 + (x * sqrt(1.0 - x * x) + asin(x)) * 0.31831;
  }

  void main() {
    float radius = vStrand.z;
    float blur = vStrand.w;
    float d = vStrand.x * (radius + blur);
    // Exact lens blur of a straight limb: thin twigs turn wide and faint, limbs get soft edges.
    float alpha = discShare((radius - d) / blur) - discShare((-radius - d) / blur);
    alpha *= discShare(vTipDistance / blur - 1.0);
    if (alpha < 0.01) discard;

    float around = clamp(d / (radius + blur * 0.6), -0.96, 0.96);
    vec3 n = normalize(normalize(vSide) * around + normalize(vViewDir) * sqrt(1.0 - around * around));
    vec2 barkUv = vec2(vStrand.y * 0.9, vStrand.x * 0.05 + vStrand.z * 7.0);
    float grain = texture2D(uNoiseTex, barkUv).r * 0.6 + texture2D(uNoiseTex, barkUv * 3.0).g * 0.4;
    vec3 bark = mix(uBarkDark, uBarkLight, grain);
    // Cherry bark: short pale lenticels ring the thicker limbs; the lens blur melts them away.
    if (uLenticelStrength > 0.0) {
      float dash = texture2D(uNoiseTex, vec2(vStrand.y * 2.6, around * 0.09 + vStrand.y * 0.21)).b;
      float lenticel = smoothstep(0.56, 0.7, dash) * smoothstep(0.010, 0.018, radius);
      bark = mix(bark, uLenticelTint, lenticel * uLenticelStrength / (1.0 + blur / max(radius, 0.005)));
    }

    vec3 light = (uAmbient + uSun * max(dot(n, uSunDir), 0.0)) * 0.31831;
    light += uLampColor * (uLampLevel * LAMP_SURFACE * max(dot(n, LAMP_DIR), 0.0));
    light += vec3(0.16, 0.20, 0.28) * uLightningFlash * abs(around);
    gl_FragColor = vec4(bark * light, alpha);
  }
`;

/**
 * Living boughs overhanging the pond's left edge, high above the water and out of focus.
 *
 * The wind is an irregular, travelling flow (`windAt()`, `wander()`), and all motion scales with
 * its strength. Each bough bends with it and eases back without bouncing, each twig follows on
 * its bough, and each leaf hangs from its stem: carried downwind, turning like a vane, fluttering
 * only in stronger gusts. Gusts and eddies travel across the garden, so the boughs never
 * move as one. `tryDetachLeaf()` hands a leaf, with its true pose and momentum, to `FallingLeaves`.
 *
 * Three draw calls: wood ribbons and leaves (`surfaceGroup`, surface scene) and dappled shade on
 * the pond floor (`shadowGroup`, underwater scene). In the season of the birds, wood and leaves of
 * the corner sprigs are two more, drawn over the birds (`sprigsApart`). The lens blur (`lensBlurAt()`, the same for
 * everything at one place) is baked into the leaf textures and computed exactly for the wood, so a
 * twig is as soft as the leaves on it, large or small.
 */
export class OverhangingBranches {
  public readonly surfaceGroup = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();
  /** Backlight through the leaves, shared with `FallingLeaves` so a shed leaf keeps its light. */
  public readonly lightUniforms: CanopyLightUniforms;

  private look: CanopyLook;
  private readonly boughs: Bough[] = [];
  private readonly twigs: Twig[] = [];
  private readonly leaves: CanopyLeaf[] = [];
  private readonly gusts: Gust[] = Array.from({ length: MAX_GUSTS }, () => ({
    start: -100,
    duration: 1,
    strength: 0,
    arrived: true,
  }));
  private nextGustIn = 1.5;
  /** `windDelay()` where the wind enters and leaves the garden. */
  private windEnters = 0;
  private windLeaves = 0;
  /** Strength of a gust that has just reached the boughs (`takeGust()`), and the middle of them. */
  private gustArrived = 0;
  private heartX = 0;
  private heartZ = 0;
  private time = 0;
  /** Goes up whenever the boughs are laid out anew: everything that sits on them must look again. */
  public version = 0;
  /** Clock of the turbulence: runs faster the harder it blows. */
  private eddyTime = 0;
  private lastDt = 1 / 60;

  /** The materials outlive a change of season (their shaders stay compiled); the rest is rebuilt. */
  private readonly leafMaterial: THREE.ShaderMaterial;
  private readonly woodMaterial: THREE.ShaderMaterial;
  private readonly shadowMaterial: THREE.MeshBasicMaterial;

  private leafTexture!: THREE.DataArrayTexture;
  /** Foliage of the boughs, and of the corner sprigs if they are drawn apart (else the same sheet). */
  private boughSheet!: LeafSheet;
  private sprigSheet!: LeafSheet;
  private variantBase!: Readonly<Record<CanopyKind, number>>;

  /** One for all of the wood, or one each for the boughs and the corner sprigs, on the same vertices. */
  private readonly woodGeometries: THREE.BufferGeometry[] = [];
  private woodPosition!: THREE.BufferAttribute;
  private woodSide!: THREE.BufferAttribute;
  private woodStrand!: THREE.BufferAttribute;
  private woodTip!: THREE.BufferAttribute;

  private shadowTexture!: THREE.DataTexture;
  private shadowGeometry!: THREE.PlaneGeometry;
  private shadowMesh!: THREE.InstancedMesh;

  private bounds: PondBounds;
  private windStrength = 0.16;
  /** The same as foliage answers to it: light airs stir leaves a little more than in proportion. */
  private breeze = 0.21;
  private windDirX = 0.7;
  private windDirZ = 0.7;
  private shadowOffsetX = 0;
  private shadowOffsetZ = 0;
  private sunIntensity = 1;
  private readonly sunColor = new THREE.Color();
  private readonly tmpColor = new THREE.Color();
  private flash = 0;

  private readonly detachment: BranchLeafDetachment = {
    kind: 'momiji',
    variant: 0,
    scale: 1,
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    branchZone: 'upper',
    shade: 1,
    emerges: false,
  };
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly tmpNodes = new Float32Array(TWIG_NODES * 3);
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpTurn = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpScale = new THREE.Vector3();

  constructor(
    bounds: PondBounds,
    season: PondSeason,
    canvases: CanopyCanvases,
    atm: AtmosphereState,
    overheadLight: OverheadLightUniforms,
    noiseTexture: THREE.Texture,
    wet: WetLeafUniforms,
  ) {
    this.bounds = bounds;
    this.look = LOOKS[season];
    this.lightUniforms = {
      uCanopySun: { value: new THREE.Color(0, 0, 0) },
      uCanopyTint: { value: new THREE.Vector3() },
      uShadeTint: { value: new THREE.Vector3() },
    };
    const lighting = {
      ...this.lightUniforms,
      ...overheadLight,
      uAmbient: { value: new THREE.Color() },
      uSun: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uLightningFlash: { value: 0 },
    };
    this.leafMaterial = new THREE.ShaderMaterial({
      vertexShader: LEAF_VERTEX,
      fragmentShader: LEAF_FRAGMENT,
      uniforms: {
        ...lighting,
        ...wet,
        uLeaves: { value: null },
        uLeafCount: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.woodMaterial = new THREE.ShaderMaterial({
      vertexShader: WOOD_VERTEX,
      fragmentShader: WOOD_FRAGMENT,
      uniforms: {
        ...lighting,
        uNoiseTex: { value: noiseTexture },
        uBarkDark: { value: new THREE.Vector3() },
        uBarkLight: { value: new THREE.Vector3() },
        uLenticelTint: { value: new THREE.Vector3() },
        uLenticelStrength: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.shadowMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.build(canvases);
    this.applyMood(atm);
    this.resize(bounds);
  }

  /** Lets the other season's trees grow in place of these, in the same wind and weather. */
  public setSeason(season: PondSeason, canvases: CanopyCanvases, atm: AtmosphereState): void {
    this.disposeBuilt();
    this.surfaceGroup.clear();
    this.shadowGroup.clear();
    this.look = LOOKS[season];
    this.build(canvases);
    this.applyMood(atm);
    this.resize(this.bounds);
  }

  /** Grows the season's boughs and creates everything drawn from them. */
  private build(canvases: CanopyCanvases): void {
    const { look } = this;
    this.grow();

    const painted = [...canvases.ginkgo, ...canvases.momiji, ...canvases.sakura];
    this.variantBase = {
      ginkgo: 0,
      momiji: canvases.ginkgo.length,
      sakura: canvases.ginkgo.length + canvases.momiji.length,
    };
    this.leafTexture = createBokehLeafTexture(painted, CFG.blurRadiusPx);
    const leafUniforms = this.leafMaterial.uniforms;
    leafUniforms.uLeaves.value = this.leafTexture;
    leafUniforms.uLeafCount.value = painted.length;
    this.lightUniforms.uShadeTint.value.set(...look.shadeTint);
    this.lightUniforms.uCanopyTint.value.set(...look.backlightTint);

    const sprigLeaves = this.leaves.filter((leaf) => leaf.apart).length;
    this.boughSheet = this.createSheet(this.leaves.length - sprigLeaves, CANOPY_ORDER.leaves);
    this.sprigSheet = sprigLeaves > 0 ? this.createSheet(sprigLeaves, CANOPY_ORDER.sprigLeaves) : this.boughSheet;

    // Wood: one camera-facing ribbon per limb and side twig, two vertices per node.
    const strands = [
      ...this.boughs.map((bough) => ({ count: LIMB_NODES, apart: this.isApart(bough) })),
      ...this.twigs.filter((twig) => !twig.leader).map(({ bough }) => ({ count: TWIG_NODES, apart: this.isApart(bough) })),
    ];
    const nodes = strands.reduce((sum, { count }) => sum + count, 0);
    const dynamic = (size: number): THREE.BufferAttribute =>
      new THREE.BufferAttribute(new Float32Array(nodes * 2 * size), size).setUsage(
        THREE.DynamicDrawUsage,
      );
    this.woodPosition = dynamic(3);
    this.woodSide = dynamic(3);
    this.woodStrand = new THREE.BufferAttribute(new Float32Array(nodes * 2 * 4), 4);
    this.woodTip = new THREE.BufferAttribute(new Float32Array(nodes * 2), 1);
    const boughIndex: number[] = [];
    const sprigIndex: number[] = [];
    let node = 0;
    for (const { count, apart } of strands) {
      const index = apart ? sprigIndex : boughIndex;
      for (let i = 0; i < count - 1; i++) {
        const a = (node + i) * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      node += count;
    }
    this.addWood(boughIndex, CANOPY_ORDER.wood);
    if (sprigIndex.length > 0) this.addWood(sprigIndex, CANOPY_ORDER.sprigWood);
    const bark = this.woodMaterial.uniforms;
    bark.uBarkDark.value.set(...look.barkDark);
    bark.uBarkLight.value.set(...look.barkLight);
    bark.uLenticelTint.value.set(...look.lenticelTint);
    bark.uLenticelStrength.value = look.lenticelStrength;

    this.shadowTexture = createCanopyShadowClusterTexture(
      canvases[look.shadowKind],
      CFG.shadowBlurPx,
    );
    this.shadowMaterial.map = this.shadowTexture;
    this.shadowGeometry = new THREE.PlaneGeometry(1, 1);
    this.shadowGeometry.rotateX(-Math.PI / 2);
    this.shadowMesh = new THREE.InstancedMesh(
      this.shadowGeometry,
      this.shadowMaterial,
      this.twigs.length,
    );
    this.shadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.renderOrder = 2;
    this.shadowGroup.add(this.shadowMesh);
  }

  private isApart(bough: Bough): boolean {
    return this.look.sprigsApart && bough.spec.foreground === true;
  }

  private createSheet(count: number, renderOrder: number): LeafSheet {
    const geometry = new THREE.PlaneGeometry(1, 1);
    geometry.rotateX(-Math.PI / 2);
    const attribute = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aLeaf', attribute);
    const mesh = new THREE.InstancedMesh(geometry, this.leafMaterial, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = renderOrder;
    this.surfaceGroup.add(mesh);
    return { mesh, attribute };
  }

  private addWood(index: number[], renderOrder: number): void {
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(index);
    geometry.setAttribute('position', this.woodPosition);
    geometry.setAttribute('aSide', this.woodSide);
    geometry.setAttribute('aStrand', this.woodStrand);
    geometry.setAttribute('aTipDistance', this.woodTip);
    this.woodGeometries.push(geometry);
    const wood = new THREE.Mesh(geometry, this.woodMaterial);
    wood.frustumCulled = false;
    wood.renderOrder = renderOrder;
    this.surfaceGroup.add(wood);
  }

  /** Frees what `build()` made. */
  private disposeBuilt(): void {
    for (const { mesh } of new Set([this.boughSheet, this.sprigSheet])) {
      mesh.dispose();
      mesh.geometry.dispose();
    }
    this.leafTexture.dispose();
    for (const geometry of this.woodGeometries) geometry.dispose();
    this.woodGeometries.length = 0;
    this.shadowMesh.dispose();
    this.shadowGeometry.dispose();
    this.shadowTexture.dispose();
  }

  /** Re-anchors every bough to the new left edge. Counts stay the same, so no GPU buffer is rebuilt. */
  public resize(bounds: PondBounds): void {
    this.bounds = bounds;
    this.version++;
    this.layOut();
    this.writeStrandAttributes();
    this.pose();
    for (const leaf of this.leaves) leaf.prev.copy(leaf.pos);
    this.sortLeaves();
    this.writeInstances();
  }

  public setWind(strength: number, dirX: number, dirZ: number): void {
    this.windStrength = strength;
    this.breeze = strength ** CFG.breezeExponent;
    this.windDirX = dirX;
    this.windDirZ = dirZ;
  }

  public applyMood(atm: AtmosphereState): void {
    [this.shadowOffsetX, this.shadowOffsetZ] = atm.shadowOffset;

    const u = this.leafMaterial.uniforms;
    (u.uAmbient.value as THREE.Color)
      .setHex(atm.ambientLightColor)
      .multiplyScalar(atm.ambientLightIntensity);
    this.sunColor.setHex(atm.sunColor);
    this.sunIntensity = atm.sunLightIntensity;
    (u.uSunDir.value as THREE.Vector3).set(...atm.sunDirection).normalize();
    this.syncSun();

    // Direct sun is what glows through leaves: it goes with clouds and dusk.
    const sunny =
      THREE.MathUtils.clamp(atm.directLightStrength, 0, 1) *
      (1 - atm.cloudCover * 0.72) *
      (1 - atm.nightFactor);
    this.lightUniforms.uCanopySun.value
      .setHex(atm.sunColor)
      .multiplyScalar(sunny * this.look.backlight);
    // At night the lit-up foliage glows with the overhead light instead (pale petals need less of it).
    lampColorInto(this.tmpColor, atm);
    this.lightUniforms.uCanopySun.value.add(
      this.tmpColor.multiplyScalar(atm.lampLevel * atm.lampWarmth * this.look.leafGlow),
    );
    this.shadowMaterial.opacity = this.look.shadowOpacity * atm.shadowStrength;
    this.shadowMesh.visible = this.shadowMaterial.opacity > 0.004;
  }

  public setLightningFlash(flash: number): void {
    if (flash === this.flash) return;
    this.flash = flash;
    this.leafMaterial.uniforms.uLightningFlash.value = flash;
    this.syncSun();
  }

  public update(dt: number, elapsedTime: number, bounds: PondBounds): void {
    if (dt <= 0) return;
    this.bounds = bounds;
    this.time = elapsedTime;
    this.lastDt = dt;
    this.eddyTime += dt * (CFG.eddyRateCalm + CFG.eddyRateWind * this.windStrength);
    this.updateGusts(dt);
    for (const bough of this.boughs) {
      this.swingBough(bough, dt);
      spring(bough, BOUNCE.boughPace, BOUNCE.boughGive, dt);
    }
    for (const twig of this.twigs) {
      this.swingTwig(twig, dt);
      spring(twig, BOUNCE.twigPace, BOUNCE.twigGive, dt);
    }
    for (const leaf of this.leaves) {
      leaf.prev.copy(leaf.pos);
      if (leaf.bareFor >= 0) {
        leaf.bareFor += dt;
        if (leaf.bareFor >= CFG.detachCooldownSec + CFG.regrowDurationSec) {
          leaf.bareFor = -1;
          leaf.petalsLeft = SHEDDING.petalsPerCluster;
        }
      }
      if (leaf.kind === 'sakura') thinOut(leaf, dt);
    }
    this.pose();
    this.writeInstances();
  }

  /** Strength of a gust whose front has reached the boughs since the last call (0: none has). */
  public takeGust(): number {
    const strength = this.gustArrived;
    this.gustArrived = 0;
    return strength;
  }

  /**
   * Sheds one full-grown leaf that is in view: hides it, kicks its twig and returns its exact
   * pose, momentum and light. Returns `null` when nothing suitable is left on the branches.
   * Blossom clusters never fall as a whole: they give petal after petal.
   */
  public tryDetachLeaf(preferredKind?: LeafKind): Readonly<BranchLeafDetachment> | null {
    if (this.look === LOOKS.sakura) return this.shedPetal();
    let chosen: CanopyLeaf | null = null;
    let weights = 0;
    let chosenPreferred = false;
    for (const leaf of this.leaves) {
      if (leaf.bareFor >= 0 || !this.isInView(leaf.pos)) continue;
      const preferred = preferredKind === undefined || leaf.kind === preferredKind;
      if (chosenPreferred && !preferred) continue;
      if (preferred && !chosenPreferred) {
        chosenPreferred = true;
        weights = 0;
      }
      // Leaves with nothing under them fall free; others would vanish behind their neighbours.
      const weight = 1 / (1 + 8 * leaf.covers);
      weights += weight;
      if (Math.random() * weights < weight) chosen = leaf;
    }
    if (!chosen || chosen.kind === 'sakura') return null;

    const out = this.detachment;
    out.kind = chosen.kind;
    out.variant = chosen.variant;
    out.scale = chosen.scale;
    out.position.copy(chosen.pos);
    out.velocity.subVectors(chosen.pos, chosen.prev).divideScalar(this.lastDt);
    out.quaternion.copy(chosen.quat);
    out.branchZone = chosen.twig.bough.spec.zone;
    out.shade = chosen.shade;
    out.emerges = false;

    chosen.bareFor = 0;
    this.tmpMatrix.makeScale(0, 0, 0);
    const { mesh } = chosen.apart ? this.sprigSheet : this.boughSheet;
    mesh.setMatrixAt(chosen.slot, this.tmpMatrix);
    mesh.instanceMatrix.needsUpdate = true;
    // Relieved of the pull, the twig springs back against the wind.
    chosen.twig.velX -= this.windDirX * CFG.gustRecoilKick;
    chosen.twig.velZ -= this.windDirZ * CFG.gustRecoilKick;
    return out;
  }

  /** The wind tears a petal off a cluster in view, likeliest where the bough is blown about most. */
  private shedPetal(): Readonly<BranchLeafDetachment> | null {
    let chosen: CanopyLeaf | null = null;
    let weights = 0;
    for (const leaf of this.leaves) {
      if (leaf.bareFor >= 0 || !this.isInView(leaf.pos)) continue;
      const weight = Math.max(leaf.twig.bough.force, 0.01) / (1 + 6 * leaf.covers);
      weights += weight;
      if (Math.random() * weights < weight) chosen = leaf;
    }
    return chosen && this.shedPetalOf(chosen);
  }

  /**
   * One petal (rarely a whole blossom) off one of a cluster's outer flowers. The cluster stays, a
   * little thinner; once it has given all its petals it rests and blooms anew.
   */
  private shedPetalOf(chosen: CanopyLeaf): Readonly<BranchLeafDetachment> {
    const out = this.detachment;
    const { bough } = chosen.twig;
    const whole = Math.random() < POND_CONFIG.foliage.sakuraFalling.blossomFallShare;
    out.kind = whole ? 'sakuraBlossom' : 'sakuraPetal';
    out.variant = whole ? 0 : Math.floor(Math.random() * LOOSE_PETAL_VARIANTS);
    const [smallest, spread] = LEAF_SCALES[out.kind];
    out.scale = (smallest + Math.random() * spread) * looseSize(SEASON_LEAVES.sakura, this.bounds);
    // On an outer flower, in the cluster's own plane.
    const [near, far] = SHEDDING.petalFrom;
    const from = THREE.MathUtils.lerp(near, far, Math.random()) * LEAF_PLANE_SIZE * chosen.scale * chosen.fullness;
    const around = Math.random() * Math.PI * 2;
    out.position
      .set(Math.cos(around) * from, 0, Math.sin(around) * from)
      .applyQuaternion(chosen.quat)
      .add(chosen.pos);
    out.quaternion
      .copy(chosen.quat)
      .multiply(this.tmpTurn.setFromAxisAngle(this.tmpA.set(0, 1, 0), Math.random() * Math.PI * 2));
    const puff = SHEDDING.puff * Math.min(bough.force, 1.5);
    out.velocity.subVectors(chosen.pos, chosen.prev).divideScalar(this.lastDt);
    out.velocity.x += this.windDirX * puff;
    out.velocity.z += this.windDirZ * puff;
    out.branchZone = bough.spec.zone;
    out.shade = chosen.shade;
    out.emerges = true;

    chosen.petalsLeft--;
    if (chosen.petalsLeft <= 0) chosen.bareFor = 0;
    chosen.twig.velX -= this.windDirX * SHEDDING.recoil;
    chosen.twig.velZ -= this.windDirZ * SHEDDING.recoil;
    return out;
  }

  // --------------------------------------------------------------------------------------------
  // Birds among the blossoms (`BlossomHost`)
  // --------------------------------------------------------------------------------------------

  /** Blossom clusters on the boughs; none in autumn. */
  public get clusterCount(): number {
    return this.look === LOOKS.sakura ? this.leaves.length : 0;
  }

  /** On a corner sprig close to the lens: too near the viewer for anyone to sit there. */
  public isSprig(cluster: number): boolean {
    return this.leaves[cluster].twig.bough.spec.foreground === true;
  }

  /** Spot on the wood `along` (units, toward the twig's tip) from where a cluster grows, and the wood's direction. */
  public woodAt(cluster: number, along: number, out: THREE.Vector3, direction?: THREE.Vector3): THREE.Vector3 {
    const { twig, t } = this.leaves[cluster];
    const at = THREE.MathUtils.clamp(t + along / twig.length, 0, 1);
    if (direction) this.nodeTangent(twig.live, TWIG_NODES, at, direction);
    return this.sampleNodes(twig.live, TWIG_NODES, at, out);
  }

  /** `along` for `woodAt()`, but no farther out than the share `farthest` of the twig: its tip is too thin to sit on. */
  public footing(cluster: number, along: number, farthest: number): number {
    const { twig, t } = this.leaves[cluster];
    return (THREE.MathUtils.clamp(t + along / twig.length, 0.06, farthest) - t) * twig.length;
  }

  /** Spot on a cluster's flowers, `x` and `z` from its middle (shares of its size). */
  public flowerAt(cluster: number, x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const leaf = this.leaves[cluster];
    const size = LEAF_PLANE_SIZE * leaf.scale * growth(leaf);
    return out.set(x * size, 0, z * size).applyQuaternion(leaf.quat).add(leaf.pos);
  }

  /**
   * How much a corner sprig lies between the viewer and something of radius `r` (as seen on the
   * water, like `x` and `z`): 0 not at all .. 1.
   */
  public sprigCover(x: number, z: number, r: number): number {
    let cover = 0;
    for (const leaf of this.leaves) {
      if (!leaf.twig.bough.spec.foreground) continue;
      const view = pondViewScaleAtY(this.bounds, leaf.pos.y);
      const dist = Math.hypot(leaf.pos.x / view - x, (leaf.pos.z - pondFrustumCenterZAtY(this.bounds, leaf.pos.y)) / view - z);
      const reach = r + (LEAF_PLANE_SIZE * leaf.scale * BLADE_HALF) / view;
      cover = Math.max(cover, THREE.MathUtils.smoothstep(reach - dist, 0, 0.25));
    }
    return cover;
  }

  /** Something lands on a twig or pushes off it: a kick (units/s) for the twig, `share` of it for its bough. */
  public shakeTwig(cluster: number, x: number, down: number, z: number, share: number): void {
    const { twig } = this.leaves[cluster];
    KICK.set(x, down, z);
    twig.giveVel.add(KICK);
    twig.bough.giveVel.addScaledVector(KICK, share);
  }

  /** Something sits on a twig; asked for again every frame it does. */
  public bearWeight(cluster: number, along: number, weight: number): void {
    const { twig, t } = this.leaves[cluster];
    twig.load += weight * Math.sqrt(sag(THREE.MathUtils.clamp(t + along / twig.length, 0, 1)));
    twig.bough.load += weight * Math.sqrt(sag(twig.s));
  }

  /** Radius of the wood there. */
  public girthAt(cluster: number, along: number): number {
    const { twig, t } = this.leaves[cluster];
    return this.twigRadius(twig, THREE.MathUtils.clamp(t + along / twig.length, 0, 1));
  }

  /** Something knocks a petal off this cluster; `null` while it has none to give. */
  public knockPetal(cluster: number): Readonly<BranchLeafDetachment> | null {
    const leaf = this.leaves[cluster];
    return this.look === LOOKS.sakura && leaf.bareFor < 0 ? this.shedPetalOf(leaf) : null;
  }

  public dispose(): void {
    this.disposeBuilt();
    this.leafMaterial.dispose();
    this.woodMaterial.dispose();
    this.shadowMaterial.dispose();
  }

  // --------------------------------------------------------------------------------------------
  // Structure
  // --------------------------------------------------------------------------------------------

  /** Decides what grows where (seeded, so a season's trees look the same every time). */
  private grow(): void {
    this.boughs.length = 0;
    this.twigs.length = 0;
    this.leaves.length = 0;
    const { boughs, count: total, backing } = this.look;
    const rng = createRng(7741);
    const between = (a: number, b: number): number => a + (b - a) * rng();
    const specLeaves = boughs.reduce((n, b) => n + b.leaves, 0);
    for (const spec of boughs) {
      const bough: Bough = {
        spec,
        rest: new Float32Array(BOUGH_NODES * 3),
        live: new Float32Array(BOUGH_NODES * 3),
        limbRest: new Float32Array(LIMB_NODES * 3),
        limb: new Float32Array(LIMB_NODES * 3),
        omega: Math.PI * 2 * between(CFG.boughFreqMin, CFG.boughFreqMax),
        phase: between(0, 40),
        length: 1,
        limbLength: 1,
        swayX: 0,
        swayZ: 0,
        velX: 0,
        velZ: 0,
        force: 0,
        give: new THREE.Vector3(),
        giveVel: new THREE.Vector3(),
        load: 0,
      };
      this.boughs.push(bough);

      const first = this.twigs.length;
      for (let i = 0; i <= spec.twigs; i++) {
        const leader = i === spec.twigs;
        const omega = Math.PI * 2 * between(CFG.twigFreqMin, CFG.twigFreqMax);
        const phase = between(0, 40);
        // Not evenly spaced, or the twigs hang from the limb like the teeth of a comb.
        const apart = 0.74 / (spec.twigs - 1);
        const stray = Math.min(0.28 * apart, 0.06) * Math.sin(phase * 5);
        this.twigs.push({
          bough,
          s: leader ? 1 : 0.14 + apart * i + stray,
          leader,
          rest: new Float32Array(TWIG_NODES * 3),
          live: new Float32Array(TWIG_NODES * 3),
          omega,
          phase,
          radius: between(0.005, 0.0075),
          grown: false,
          length: 1,
          swayX: 0,
          swayZ: 0,
          velX: 0,
          velZ: 0,
          yaw: 0,
          tiltX: 0,
          tiltZ: 0,
          give: new THREE.Vector3(),
          giveVel: new THREE.Vector3(),
          load: 0,
        });
      }

      const onBough = this.twigs.length - first;
      const count = Math.round((spec.leaves * total) / specLeaves);
      for (let i = 0; i < count; i++) {
        const twig = this.twigs[first + (i % onBough)];
        const k = Math.floor(i / onBough);
        const perTwig = Math.ceil(count / onBough);
        // One leaf ends the twig, the others sit in loose pairs left and right of it.
        const terminal = k === 0;
        const side = k % 2 === 0 ? 1 : -1;
        let pick = rng();
        let leafType = spec.foliage[0];
        for (const type of spec.foliage) {
          leafType = type;
          pick -= type[2];
          if (pick <= 0) break;
        }
        const [kind, variant] = leafType;
        this.leaves.push({
          twig,
          kind,
          variant,
          scale: 1,
          baseScale: between(...scaleRange(this.look, kind, variant)),
          t: terminal ? 1 : THREE.MathUtils.clamp(1.02 - (k / perTwig) * 0.95 + between(-0.06, 0.06), 0.06, 1),
          whorl: WHORL_NODES[WHORL_ORDER[k % WHORL_ORDER.length]],
          backing: kind !== 'ginkgo' && variant === backing,
          turn: terminal ? between(-0.3, 0.3) : side * between(0.65, 1.45),
          droop: between(0.08, 0.78),
          roll: between(-0.58, 0.58),
          flutterRate: between(0.8, 1.25),
          phase: between(0, 40),
          vaneX: 0,
          vaneZ: 0,
          restQuat: new THREE.Quaternion(),
          quat: new THREE.Quaternion(),
          pos: new THREE.Vector3(),
          prev: new THREE.Vector3(),
          apart: this.isApart(twig.bough),
          slot: 0,
          shade: 1,
          covers: 0,
          bareFor: -1,
          petalsLeft: SHEDDING.petalsPerCluster,
          fullness: 1,
        });
      }
    }
  }

  /** Screen position (normalized) and height -> world, following the tilted view exactly. */
  private toWorld(u: number, v: number, y: number, out: THREE.Vector3): THREE.Vector3 {
    const z0 = pondZFromNorm(this.bounds, v);
    const scale = pondViewScaleAtY(this.bounds, y);
    return out.set(
      u * pondHalfWidthAtZ(this.bounds, z0) * scale,
      y,
      pondFrustumCenterZAtY(this.bounds, y) + z0 * scale,
    );
  }

  /** World X of the left screen edge at a height and depth. */
  private leftEdge(y: number, z: number): number {
    const scale = pondViewScaleAtY(this.bounds, y);
    const z0 = (z - pondFrustumCenterZAtY(this.bounds, y)) / scale;
    return -pondHalfWidthAtZ(this.bounds, z0) * scale;
  }

  /** How far from that edge foliage may reach at rest. */
  private reachAt(edgeX: number): number {
    const frac = this.isPortrait() ? CFG.portraitReachFrac : CFG.landscapeReachFrac;
    return Math.min(-2 * edgeX * frac, CFG.maxReachWorldAtY) - this.swayRoom();
  }

  /** The same for one bough: corner sprigs stay within their own, much shorter reach. */
  private boughReach(spec: BoughSpec, edgeX: number): number {
    return this.reachAt(edgeX) * (spec.foreground ? spec.tipReach : 1);
  }

  /** World Z at height `y` seen at normalized screen height `v`. */
  private seenZ(v: number, y: number): number {
    return (
      pondFrustumCenterZAtY(this.bounds, y) +
      pondZFromNorm(this.bounds, v) * pondViewScaleAtY(this.bounds, y)
    );
  }

  private isPortrait(): boolean {
    return this.bounds.halfWidth < this.bounds.halfHeight;
  }

  private swayRoom(): number {
    return this.isPortrait() ? CFG.portraitSwayRoom : CFG.landscapeSwayRoom;
  }

  /** Leaf size for the current view (portrait = 1). */
  private leafScale(): number {
    return this.isPortrait() ? 1 : this.look.landscapeScale;
  }

  /** Places the resting skeleton for the current view. */
  private layOut(): void {
    const rng = createRng(3307);
    const between = (a: number, b: number): number => a + (b - a) * rng();
    // Leaves hang about this far past the wood they grow on.
    const { foregroundScale, gnarl: bend, scale } = this.look;
    const leafLength = LEAF_PLANE_SIZE * scale[1] * this.leafScale() * (STEM_END + BLADE_HALF);
    const lengthOf = (spec: BoughSpec): number =>
      leafLength * (spec.foreground ? foregroundScale : 1);
    for (const leaf of this.leaves) {
      leaf.scale = leaf.baseScale * this.leafScale();
      if (leaf.twig.bough.spec.foreground) leaf.scale *= foregroundScale;
    }
    const { tmpA: a, tmpB: b, tmpC: c } = this;
    for (const twig of this.twigs) twig.grown = false;

    for (const bough of this.boughs) {
      const { spec, rest } = bough;
      this.toWorld(ROOT_U, spec.rootV, spec.rootY, a);
      this.toWorld(-1, spec.tipV, spec.tipY, b);
      const woodReach = Math.max(this.boughReach(spec, b.x) - lengthOf(spec), 0.06);
      b.x += woodReach * (spec.foreground ? 1 : spec.tipReach);
      this.toWorld(ROOT_U, spec.rootV * 0.45 + spec.tipV * 0.55 + spec.bow, spec.rootY, c);
      c.x = THREE.MathUtils.lerp(a.x, b.x, 0.55);
      c.y = THREE.MathUtils.lerp(spec.rootY, spec.tipY, 0.55);
      // The bough stops short of its goal: the rest of the way, and on along the bank, is its leader's.
      const path = pathLength(a, c, b);
      const share = 1 - Math.min((CFG.leaderRoom * this.leaderLength(bough)) / path, CFG.leaderShareMax);
      let length = 0;
      for (let i = 0; i < BOUGH_NODES; i++) {
        const s = (i / (BOUGH_NODES - 1)) * share;
        const w0 = (1 - s) * (1 - s);
        const w1 = 2 * s * (1 - s);
        const w2 = s * s;
        // A little gnarl so no limb is a perfect arc; less on a short one, or it turns into a zigzag.
        const gnarl = bend * Math.min(path, 1) * Math.sin(s * 9.5 + bough.phase) * Math.sin(s * Math.PI);
        rest[i * 3] = a.x * w0 + c.x * w1 + b.x * w2 + gnarl;
        rest[i * 3 + 1] = a.y * w0 + c.y * w1 + b.y * w2;
        rest[i * 3 + 2] = a.z * w0 + c.z * w1 + b.z * w2 - gnarl;
        if (i > 0) {
          length += Math.hypot(
            rest[i * 3] - rest[i * 3 - 3],
            rest[i * 3 + 1] - rest[i * 3 - 2],
            rest[i * 3 + 2] - rest[i * 3 - 1],
          );
        }
      }
      bough.length = length;
    }
    const middle = Math.floor(BOUGH_NODES / 2) * 3;
    this.heartX = this.boughs.reduce((sum, { rest }) => sum + rest[middle], 0) / this.boughs.length;
    this.heartZ = this.boughs.reduce((sum, { rest }) => sum + rest[middle + 2], 0) / this.boughs.length;

    let side = 1;
    // Leaders first: they are the ends of the limbs, the side twigs fill the room that is left.
    for (const twig of this.twigs) if (twig.leader) this.growTwig(twig, 0, lengthOf(twig.bough.spec), between);
    for (const twig of this.twigs) {
      if (twig.leader) continue;
      this.growTwig(twig, side, lengthOf(twig.bough.spec), between);
      side = -side;
    }

    this.spaceLeaves(rng);
    for (const leaf of this.leaves) {
      this.nodeTangent(leaf.twig.rest, TWIG_NODES, leaf.t, a);
      const heading = Math.atan2(a.z, a.x) + leaf.turn;
      // `pos` still holds where the leaf is seen on the water: the line of sight to it.
      const { x: seenX, z: seenZ } = leaf.pos;
      // Hangs more level when its droop and roll would turn it edge-on to the viewer (a sliver).
      for (let lean = 1; lean > 0.2; lean *= 0.75) {
        const droop = leaf.droop * lean;
        // Leaf axes: blade points along -z (away from the twig, drooping), face up along +y.
        b.set(
          -Math.cos(heading) * Math.cos(droop),
          Math.sin(droop),
          -Math.sin(heading) * Math.cos(droop),
        );
        c.set(0, 1, 0).addScaledVector(b, -b.y).normalize();
        a.crossVectors(c, b).normalize();
        this.tmpMatrix.makeBasis(a, c, b);
        leaf.restQuat.setFromRotationMatrix(this.tmpMatrix);
        this.tmpQuat.setFromAxisAngle(a.set(0, 0, 1), leaf.roll * lean);
        leaf.restQuat.multiply(this.tmpQuat);
        a.set(-seenX, this.bounds.cameraY, this.bounds.cameraZ - seenZ).normalize();
        if (b.set(0, 1, 0).applyQuaternion(leaf.restQuat).dot(a) >= MIN_FACING) break;
      }
      b.set(0, 0, -1).applyQuaternion(leaf.restQuat);
      leaf.vaneX = b.x;
      leaf.vaneZ = b.z;
    }
  }

  /** How long the end of a limb is that its leader makes up. */
  private leaderLength({ spec, phase }: Bough): number {
    const [shortest, longest] = CFG.leaderLength;
    return (
      (THREE.MathUtils.lerp(shortest, longest, 0.5 + 0.5 * Math.sin(phase * 3)) *
        (spec.foreground ? CFG.foregroundLeaderShare : 1) *
        pondViewScaleAtY(this.bounds, spec.tipY)) /
      pondViewScaleAtY(this.bounds, CFG.heightMin)
    );
  }

  /**
   * Grows a twig out of its resting bough: it forks off toward the bough's tip and bends evenly along
   * its way, a leader (`side` 0) without any fork. Of all the ways it could grow it takes the one with
   * the most room: inside the reach (`hang`: how far leaves hang past the wood) and the bough's band,
   * and clear of the twigs that are there already. Never move its end afterwards: that folds it.
   */
  private growTwig(
    twig: Twig,
    side: number,
    hang: number,
    between: (a: number, b: number) => number,
  ): void {
    const { tmpA: a, tmpB: b, bounds } = this;
    const { bough, leader, rest } = twig;
    const { spec } = bough;
    this.sampleNodes(bough.rest, BOUGH_NODES, twig.s, a);
    this.nodeTangent(bough.rest, BOUGH_NODES, twig.s, b);
    const heading = Math.atan2(b.z, b.x);
    const slope = b.y / Math.max(Math.hypot(b.x, b.z), 1e-3);
    // Scaled with the view, so a twig close to the lens looks no longer than one low down.
    const length = leader
      ? this.leaderLength(bough)
      : (between(...CFG.twigLength) *
          (spec.spurred ? SPUR_LENGTH : 1) *
          pondViewScaleAtY(bounds, a.y)) /
        pondViewScaleAtY(bounds, CFG.heightMin);
    const fork = between(...CFG.forkAngle);
    // A side twig sinks a little under its foliage; a leader leaves the bough at the bough's own slope.
    const drop = between(0.01, 0.09);
    const lift = leader ? slope * length : 0;

    // Crooked in its own way, no two alike; it leaves the limb without a kink.
    const crooked = leader ? 0.5 * CFG.twigCrook : CFG.twigCrook;
    const wiggle = (t: number): number =>
      crooked * (Math.sin(t * 5.2 + twig.phase) - Math.sin(twig.phase));

    const step = 1 / (TWIG_NODES - 1);
    let best = -Infinity;
    const grown = this.tmpNodes;
    for (const forkShare of leader ? FORK_TRIES.slice(0, 1) : FORK_TRIES) {
      for (const lengthShare of LENGTH_TRIES) {
        for (const curl of CURL_TRIES) {
          for (const way of leader ? [1] : [side, -side]) {
            const off = leader ? 0 : way * fork * forkShare;
            const bend = way * curl;
            const reach = length * lengthShare;
            let score = -0.3 * (1 - lengthShare) - 0.1 * Math.abs(1 - forkShare) - 0.06 * Math.abs(curl);
            // Sides alternate unless there is clearly more room on the other one.
            if (way !== side && !leader) score -= 0.1;
            let x = 0;
            let z = 0;
            // Everything from here on only costs: a way that has fallen behind cannot win any more.
            for (let i = 1; i < TWIG_NODES && score > best; i++) {
              const t = i * step;
              const angle = heading + off + bend * (t - step / 2) + wiggle(t - step / 2);
              x += Math.cos(angle) * reach * step;
              z += Math.sin(angle) * reach * step;
              const y = lift * lengthShare * t - drop * t * t;
              grown[i * 3] = x;
              grown[i * 3 + 1] = y;
              grown[i * 3 + 2] = z;
              score -= this.lackOfRoom(spec, a.x + x, a.y + y, a.z + z, hang);
            }
            if (score > best) score -= this.crowding(twig, a, grown);
            if (score <= best) continue;
            best = score;
            rest.set(grown);
          }
        }
      }
    }
    const last = (TWIG_NODES - 1) * 3;
    twig.length = Math.max(Math.hypot(rest[last], rest[last + 1], rest[last + 2]), 0.1);
    twig.grown = true;
    if (!leader) return;
    bough.limbLength = bough.length + twig.length;
    bough.limbRest.set(bough.rest);
    for (let i = 1; i < TWIG_NODES; i++) {
      a.set(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]);
      this.sampleNodes(bough.rest, BOUGH_NODES, 1, b).add(a).toArray(bough.limbRest, (BOUGH_NODES - 1 + i) * 3);
    }
  }

  /** How far a spot lies outside the reach, the band or the view a bough's wood keeps to. */
  private lackOfRoom(spec: BoughSpec, x: number, y: number, z: number, hang: number): number {
    const edge = this.leftEdge(y, z);
    const limit = edge + Math.max(this.boughReach(spec, edge) - hang, 0.06);
    const top = this.seenZ(spec.band[0], y);
    const bottom = this.seenZ(spec.band[1], y);
    return 6 * (Math.max(x - limit, 0) + Math.max(top - z, z - bottom, 0)) + 0.6 * Math.max(edge - x, 0);
  }

  /** How close a twig growing from `base` comes to its limb and to other twigs, as they are seen. */
  private crowding(twig: Twig, base: THREE.Vector3, grown: Float32Array): number {
    const { tmpC: p, bounds } = this;
    const seen = (x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 => {
      const view = pondViewScaleAtY(bounds, y);
      return out.set(x / view, 0, (z - pondFrustumCenterZAtY(bounds, y)) / view);
    };
    let crowded = 0;
    for (const i of [TWIG_NODES >> 1, TWIG_NODES - 1]) {
      seen(base.x + grown[i * 3], base.y + grown[i * 3 + 1], base.z + grown[i * 3 + 2], p);
      const { x, z } = p;
      if (!twig.leader) crowded += Math.max(CFG.twigRoom - this.limbDistance(twig.bough, x, z), 0);
      for (const other of this.twigs) {
        if (!other.grown || other === twig) continue;
        // Twigs in front of or behind each other may cross; those of one layer keep apart.
        if (Math.abs(other.bough.spec.rootY - twig.bough.spec.rootY) > 1) continue;
        this.sampleNodes(other.bough.rest, BOUGH_NODES, other.s, p);
        const { x: ox, y: oy, z: oz } = p;
        const k = i * 3;
        seen(ox + other.rest[k], oy + other.rest[k + 1], oz + other.rest[k + 2], p);
        crowded += 0.6 * Math.max(CFG.twigRoom - Math.hypot(p.x - x, p.z - z), 0);
      }
    }
    return crowded;
  }

  /**
   * Picks each leaf's place on its twig (position and turn) so the blades fan out side by side
   * all along it (ginkgo fans in whorls), shingled over each other, and stay in view, in their
   * band and in reach.
   * Gaps are measured where the leaves appear on the water: they hang at very different heights.
   */
  private spaceLeaves(rng: () => number): void {
    const { tmpA: a, tmpB: b, leaves } = this;
    const { backingInside, limbsShow, room: roomShare } = this.look;
    leaves.forEach((leaf, i) => {
      const { twig } = leaf;
      const { spec } = twig.bough;
      const bandTop = pondZFromNorm(this.bounds, spec.band[0]);
      const bandBottom = pondZFromNorm(this.bounds, spec.band[1]);
      const ginkgo = leaf.kind === 'ginkgo';
      const terminal = !ginkgo && leaf.t >= 1;
      const blade = LEAF_PLANE_SIZE * leaf.scale;
      let best = -Infinity;
      let bestX = 0;
      let bestZ = 0;
      let bestBlade = 0;
      let bestT = leaf.t;
      let bestTurn = leaf.turn;
      for (let k = 0; k < LEAF_PLACE_TRIES; k++) {
        let t = 1;
        let turn = (rng() - 0.5) * 0.9;
        if (ginkgo) {
          t = Math.min(leaf.whorl + 0.32 * (rng() - 0.5), 1);
          turn = (rng() - 0.5) * 2.7;
        } else if (!terminal) {
          t = 0.08 + 0.92 * rng();
          turn = (rng() < 0.5 ? -1 : 1) * (0.45 + 1.05 * rng());
        }
        this.nodeTangent(twig.rest, TWIG_NODES, t, a);
        const heading = Math.atan2(a.z, a.x) + turn;
        this.sampleNodes(twig.rest, TWIG_NODES, t, b);
        this.sampleNodes(twig.bough.rest, BOUGH_NODES, twig.s, a);
        const x = a.x + b.x + Math.cos(heading) * blade * STEM_END;
        const z = a.z + b.z + Math.sin(heading) * blade * STEM_END;
        const edge = this.leftEdge(a.y + b.y, z);
        // Off-screen leaves are wasted, leaves past the reach would cover the open water.
        let score = -3 * Math.max(x + blade * BLADE_HALF - edge - this.boughReach(spec, edge), 0);
        const y = a.y + b.y;
        const view = pondViewScaleAtY(this.bounds, y);
        const seenX = x / view;
        const seenZ = (z - pondFrustumCenterZAtY(this.bounds, y)) / view;
        const seenBlade = blade / view;
        // Blades may cover each other by this much for free: they shingle instead of keeping apart.
        let gap = 0;
        // Thick near the bank, airier toward the tips so the water shows between them.
        const outward = THREE.MathUtils.clamp((x - edge) / this.boughReach(spec, edge), 0, 1);
        const shingle = roomShare * THREE.MathUtils.lerp(SHINGLE_ROOM_BANK, SHINGLE_ROOM_TIP, outward);
        for (let j = 0; j < i; j++) {
          const other = leaves[j];
          // `pos` holds the seen place and size of the leaves placed so far.
          const { x: ox, y: oBlade, z: oz } = other.pos;
          // Backing leaves lie well under the others; the fans of one whorl overlap a little more.
          let room = shingle;
          if (leaf.backing || other.backing) room = BACKING_ROOM;
          else if (ginkgo && other.twig === twig && other.whorl === leaf.whorl) room = WHORL_ROOM;
          gap = Math.min(gap, Math.hypot(ox - seenX, oz - seenZ) - room * (seenBlade + oBlade));
        }
        score -= 2 * Math.max((edge - x) / view, this.bounds.topZ - seenZ, seenZ - this.bounds.bottomZ, 0);
        score -= 2 * Math.max(bandTop - seenZ, seenZ - bandBottom, 0);
        score += gap + 0.05 * t;
        if (leaf.backing) {
          // Blossoms in the shade belong inside the cloud, not on its sunny edge.
          score -= backingInside * outward;
        } else if (limbsShow > 0) {
          const limb = this.limbDistance(twig.bough, seenX, seenZ);
          score -= limbsShow * Math.max(LIMB_ROOM * seenBlade - limb, 0);
        }
        if (score <= best) continue;
        best = score;
        bestX = seenX;
        bestZ = seenZ;
        bestBlade = seenBlade;
        bestT = t;
        bestTurn = turn;
      }
      leaf.t = bestT;
      leaf.turn = bestTurn;
      leaf.pos.set(bestX, bestBlade, bestZ);
    });
  }

  /** Distance on the water, as it is seen, between a point there and a resting limb. */
  private limbDistance({ limbRest: rest }: Bough, seenX: number, seenZ: number): number {
    let nearest = Infinity;
    for (let i = 0; i < LIMB_NODES; i++) {
      const y = rest[i * 3 + 1];
      const view = pondViewScaleAtY(this.bounds, y);
      const x = rest[i * 3] / view;
      const z = (rest[i * 3 + 2] - pondFrustumCenterZAtY(this.bounds, y)) / view;
      nearest = Math.min(nearest, Math.hypot(x - seenX, z - seenZ));
    }
    return nearest;
  }

  /** Lower leaves draw first; leaves below others get less light. */
  private sortLeaves(): void {
    const order = [...this.leaves].sort((p, q) => p.pos.y - q.pos.y);
    // Where each leaf appears on the water, and how large.
    const seen = order.map(({ pos, scale }) => {
      const view = pondViewScaleAtY(this.bounds, pos.y);
      return {
        x: pos.x / view,
        z: (pos.z - pondFrustumCenterZAtY(this.bounds, pos.y)) / view,
        reach: (LEAF_PLANE_SIZE * scale * 0.3) / view,
      };
    });
    const { boughSheet, sprigSheet } = this;
    let onBoughs = 0;
    let onSprigs = 0;
    order.forEach((leaf, place) => {
      leaf.slot = leaf.apart ? onSprigs++ : onBoughs++;
      let above = 0;
      let below = 0;
      for (let i = 0; i < order.length; i++) {
        if (i === place) continue;
        const other = order[i].pos;
        const reach = LEAF_PLANE_SIZE * (leaf.scale + order[i].scale) * 0.3;
        if (i > place) {
          const d = Math.hypot(other.x - leaf.pos.x, other.z - leaf.pos.z);
          above += Math.max(1 - d / reach, 0);
        } else {
          const d = Math.hypot(seen[i].x - seen[place].x, seen[i].z - seen[place].z);
          below += Math.max(1 - d / (seen[i].reach + seen[place].reach), 0);
        }
      }
      leaf.covers = below;
      leaf.shade = 1 - this.look.shadeMax * (1 - Math.exp(-0.75 * above));
      (leaf.apart ? sprigSheet : boughSheet).attribute.setXY(leaf.slot, this.variantBase[leaf.kind] + leaf.variant, leaf.shade);
    });
  }

  // --------------------------------------------------------------------------------------------
  // Wind
  // --------------------------------------------------------------------------------------------

  private updateGusts(dt: number): void {
    this.measureCrossing();
    for (const gust of this.gusts) {
      if (gust.arrived || this.gustAge(gust, this.windDelay(this.heartX, this.heartZ)) < SHEDDING.gustFront) continue;
      gust.arrived = true;
      this.gustArrived = Math.max(this.gustArrived, gust.strength);
    }
    this.nextGustIn -= dt;
    if (this.nextGustIn > 0) return;
    // Only a gust that has left the garden may start anew: one still blowing would break off.
    let free: Gust | null = null;
    for (const gust of this.gusts) {
      if (this.gustAge(gust, this.windLeaves) >= 1) {
        free = gust;
        break;
      }
    }
    if (!free) return;
    const windy = THREE.MathUtils.clamp((this.windStrength - 0.1) / 0.8, 0, 1);
    this.nextGustIn =
      THREE.MathUtils.lerp(CFG.gustIntervalMin, CFG.gustIntervalMax, Math.random()) *
      (1 - 0.5 * windy);
    free.start = this.time;
    free.arrived = false;
    free.duration = THREE.MathUtils.lerp(CFG.gustDurationMin, CFG.gustDurationMax, Math.random());
    free.strength = this.windStrength * CFG.gustStrengthWindGain * (0.55 + 0.45 * Math.random());
  }

  /** When the wind enters the garden at its most upwind corner and leaves it at the opposite one. */
  private measureCrossing(): void {
    const { topZ, bottomZ, topHalfWidth, bottomHalfWidth } = this.bounds;
    const side = Math.max(topHalfWidth, bottomHalfWidth) + GUST_MARGIN;
    const far = topZ - GUST_MARGIN;
    const near = bottomZ + GUST_MARGIN;
    const { windDirX: x, windDirZ: z } = this;
    this.windEnters = this.windDelay(x > 0 ? -side : side, z > 0 ? far : near);
    this.windLeaves = this.windDelay(x > 0 ? side : -side, z > 0 ? near : far);
  }

  /** How long ago the air now at a point crossed the middle of the garden (seconds). */
  private windDelay(x: number, z: number): number {
    const speed = CFG.gustTravelCalm + CFG.gustTravelWind * this.windStrength;
    return (x * this.windDirX + z * this.windDirZ) / speed;
  }

  /**
   * How far through a gust is (0 its front .. 1 gone) where the air arrives after `delay`. A gust
   * starts where the wind enters the garden, so it is still ahead of every place in it: started
   * anywhere else, it would be half over at once in the places upwind, and the boughs there jerk.
   */
  private gustAge(gust: Gust, delay: number): number {
    return (this.time - gust.start - (delay - this.windEnters)) / gust.duration;
  }

  /**
   * Wind at a point: irregular swells, lulls and gust fronts, all travelling downwind. Also drives
   * the lily pads, so a gust that shakes the boughs pushes them along.
   */
  public windAt(x: number, z: number): number {
    const delay = this.windDelay(x, z);
    const t = this.eddyTime - delay;
    const swell = 1 + 0.55 * wander(t * 0.55, 0) + 0.3 * wander(t * 1.3, 1);
    let wind = this.breeze * 0.8 * Math.max(swell, 0.1);
    for (const gust of this.gusts) {
      const age = this.gustAge(gust, delay);
      if (age <= 0 || age >= 1) continue;
      // Gusts build up quickly and die away slowly.
      const rise = THREE.MathUtils.smootherstep(age, 0, 0.32);
      wind += gust.strength * rise * (1 - THREE.MathUtils.smootherstep(age, 0.32, 1));
    }
    return wind;
  }

  private swingBough(bough: Bough, dt: number): void {
    const last = (BOUGH_NODES - 1) * 3;
    const x = bough.live[last];
    const z = bough.live[last + 2];
    // Eddies of its own on top of the shared wind: no two boughs move in step.
    bough.force = this.windAt(x, z) * (1 + 0.3 * wander(this.eddyTime * 0.7 + bough.phase, 2));
    const push = (bough.force - CFG.steadyWindShare * this.breeze) * CFG.boughBendGain;
    const side = bough.force * 0.45 * CFG.boughBendGain * wander(this.eddyTime * 0.45 + bough.phase, 3);
    follow(bough, bough.length, this.windDirX * push - this.windDirZ * side,
      this.windDirZ * push + this.windDirX * side, CFG.boughDamping, CFG.boughBendMax, dt);
  }

  private swingTwig(twig: Twig, dt: number): void {
    // Lighter than its bough: it answers sooner, and to smaller eddies.
    const t = this.eddyTime + twig.phase;
    const force = twig.bough.force * (1 + 0.4 * wander(t * 0.9, 4));
    const push = (force - CFG.steadyWindShare * this.breeze) * CFG.twigBendGain;
    const side = force * 0.6 * CFG.twigBendGain * wander(t * 0.7, 5);
    follow(twig, twig.length, this.windDirX * push - this.windDirZ * side,
      this.windDirZ * push + this.windDirX * side, CFG.twigDamping, CFG.twigBendMax, dt);
  }

  // --------------------------------------------------------------------------------------------
  // Pose
  // --------------------------------------------------------------------------------------------

  /** Bends the skeleton by the current sway, then hangs every leaf on it. */
  private pose(): void {
    const { tmpA: a, tmpB: b } = this;
    const room = this.swayRoom();
    for (const bough of this.boughs) {
      const { give } = bough;
      const swayX = bough.swayX + give.x;
      const swayZ = bough.swayZ + give.z;
      const dip = (0.5 * (swayX ** 2 + swayZ ** 2)) / bough.length;
      for (let i = 0; i < BOUGH_NODES; i++) {
        const s = i / (BOUGH_NODES - 1);
        const bend = s * s;
        bough.live[i * 3] = bough.rest[i * 3] + easeInward(swayX * bend, room);
        bough.live[i * 3 + 1] = bough.rest[i * 3 + 1] - dip * bend - give.y * sag(s);
        bough.live[i * 3 + 2] = bough.rest[i * 3 + 2] + swayZ * bend;
      }
    }
    for (const twig of this.twigs) {
      const { bough, give } = twig;
      const swayX = bough.swayX + bough.give.x;
      const swayZ = bough.swayZ + bough.give.z;
      this.sampleNodes(bough.live, BOUGH_NODES, twig.s, a);
      const restX = this.sampleNodes(bough.rest, BOUGH_NODES, twig.s, b).x;
      const carried = swayX * twig.s * twig.s;
      // The bough's bend turns everything growing on it.
      this.nodeTangent(bough.rest, BOUGH_NODES, twig.s, b);
      const slope = (2 * twig.s) / bough.length;
      const turn = b.x * swayZ * slope - b.z * swayX * slope;
      twig.yaw = THREE.MathUtils.clamp(turn, -0.3, 0.3);
      // Where the bough goes down under a bird, all that grows on it tilts along.
      const steep = (bough.give.y * sagSlope(twig.s)) / bough.length;
      twig.tiltX = b.x * steep;
      twig.tiltZ = b.z * steep;
      // The wind across the twig bends it, ever more toward its tip; wind along it does nothing. It
      // keeps its length: wood shifted instead of bent is squashed until it folds.
      const { rest, live } = twig;
      const tip = (TWIG_NODES - 1) * 3;
      const chord = Math.max(Math.hypot(rest[tip], rest[tip + 2]), 1e-3);
      const across = (rest[tip] * (twig.swayZ + give.z) - rest[tip + 2] * (twig.swayX + give.x)) / chord;
      const curl = (2 * across) / twig.length;
      let x = 0;
      let z = 0;
      for (let i = 0; i < TWIG_NODES; i++) {
        const at = i * 3;
        const t = i / (TWIG_NODES - 1);
        if (i > 0) {
          const angle = twig.yaw + (curl * (i - 0.5)) / (TWIG_NODES - 1);
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          // Seen from above, a twig bent down gets shorter.
          const steepness = (give.y * sagSlope(t - 0.5 / (TWIG_NODES - 1))) / twig.length;
          const level = 1 / Math.sqrt(1 + steepness * steepness);
          const dx = (rest[at] - rest[at - 3]) * level;
          const dz = (rest[at + 2] - rest[at - 1]) * level;
          x += dx * cos - dz * sin;
          z += dx * sin + dz * cos;
        }
        // Offset from rest, bough included, so the reach limit holds for the whole branch.
        live[at] = restX + rest[at] + easeInward(carried + x - rest[at], room);
        live[at + 1] = a.y + rest[at + 1] - give.y * sag(t) - rest[at] * twig.tiltX - rest[at + 2] * twig.tiltZ;
        live[at + 2] = a.z + z;
      }
      if (!twig.leader) continue;
      bough.limb.set(bough.live);
      bough.limb.set(twig.live, (BOUGH_NODES - 1) * 3);
    }

    const { windDirX, windDirZ } = this;
    const steady = CFG.steadyWindShare * this.breeze;
    for (const leaf of this.leaves) {
      const { twig } = leaf;
      this.sampleNodes(twig.live, TWIG_NODES, leaf.t, a);
      // Eddies drift over the canopy, so ripples of movement run through the leaves downwind.
      const t = this.eddyTime - this.windDelay(a.x, a.z) + leaf.phase * 0.03;
      const wind = twig.bough.force * Math.max(1 + 0.6 * wander(t * 1.15, 6), 0);
      const swing = THREE.MathUtils.clamp((wind - steady) * CFG.leafSwingGain, -0.2, CFG.leafSwingMax);
      // Like a weather vane, the blade turns toward where the wind blows.
      const across = leaf.vaneZ * windDirX - leaf.vaneX * windDirZ;
      const turn =
        (wind - steady) * CFG.leafTurnGain * across +
        wind * CFG.leafSwayGain * wander(t * 0.9 + leaf.phase, 7);
      const flutter =
        CFG.leafFlutterAmp * THREE.MathUtils.smoothstep(wind, CFG.leafFlutterFrom, CFG.leafFlutterFull);
      // Hangs from its stem: the wind carries the blade along, and gusts make it tremble.
      leaf.quat.setFromAxisAngle(a.set(-windDirZ, 0, windDirX), swing);
      this.tmpTurn.setFromAxisAngle(a.set(0, 1, 0), turn - twig.yaw);
      this.tmpEuler.set(
        flutter * 0.4 * wander(this.time * 4.3 * leaf.flutterRate + leaf.phase, 8),
        0,
        wind * CFG.leafSwayGain * 0.45 * wander(t * 1.1 + leaf.phase * 1.7, 9) +
          flutter * wander(this.time * 6.1 * leaf.flutterRate + leaf.phase * 2.3, 10),
      );
      leaf.quat
        .multiply(this.tmpTurn)
        .multiply(leaf.restQuat)
        .multiply(this.tmpQuat.setFromEuler(this.tmpEuler));
      if (twig.give.y !== 0 || twig.bough.give.y !== 0) this.tipOver(leaf);
      const { pos } = leaf;
      this.sampleNodes(twig.live, TWIG_NODES, leaf.t, pos);
      if (leaf.backing) {
        // Straight away from the viewer, or its stem would be seen beside the twig.
        const { cameraY, cameraZ } = this.bounds;
        const share = BACKING_HANG / (cameraY - pos.y);
        pos.set(pos.x * (1 + share), pos.y - BACKING_HANG, pos.z + (pos.z - cameraZ) * share);
      }
      a.set(0, 0, -STEM_END * LEAF_PLANE_SIZE * leaf.scale * growth(leaf)).applyQuaternion(leaf.quat);
      pos.add(a);
    }
  }

  /** Under birds, blossoms go over with the wood they grow on; on their long stalks they lag a little behind it. */
  private tipOver({ twig, t, quat }: CanopyLeaf): void {
    const { rest, give, giveVel } = twig;
    const tip = (TWIG_NODES - 1) * 3;
    const chord = Math.max(Math.hypot(rest[tip], rest[tip + 2]), 1e-3);
    const down = (give.y * sagSlope(t)) / twig.length - BOUNCE.stalkLag * giveVel.y * sag(t);
    const x = (rest[tip] / chord) * down + twig.tiltX;
    const z = (rest[tip + 2] / chord) * down + twig.tiltZ;
    const steep = Math.hypot(x, z);
    if (steep < 1e-5) return;
    quat.premultiply(this.tmpQuat.setFromAxisAngle(this.tmpA.set(z / steep, 0, -x / steep), Math.atan(steep)));
  }

  private writeInstances(): void {
    const { boughSheet, sprigSheet, tmpA: a, tmpMatrix: m, tmpScale: size } = this;
    for (const leaf of this.leaves) {
      const { mesh, attribute } = leaf.apart ? sprigSheet : boughSheet;
      const g = growth(leaf);
      size.setScalar((LEAF_PLANE_SIZE * leaf.scale * g) / BOKEH_LEAF_INSET);
      m.compose(leaf.pos, leaf.quat, size);
      mesh.setMatrixAt(leaf.slot, m);
      // The lens' blur at its place, in pixels of the leaf's own painting.
      const blur = lensBlurAt(this.bounds, leaf.pos.y, leaf.pos.z);
      attribute.setZ(leaf.slot, blurTier((blur * BOKEH_BLUR_UNIT) / Math.max(size.x, 1e-4)));
    }
    boughSheet.mesh.instanceMatrix.needsUpdate = sprigSheet.mesh.instanceMatrix.needsUpdate = true;
    boughSheet.attribute.needsUpdate = sprigSheet.attribute.needsUpdate = true;

    let vertex = 0;
    for (const bough of this.boughs) vertex = this.writeRibbon(bough.limb, LIMB_NODES, vertex);
    for (const twig of this.twigs) {
      if (!twig.leader) vertex = this.writeRibbon(twig.live, TWIG_NODES, vertex);
    }
    this.woodPosition.needsUpdate = true;
    this.woodSide.needsUpdate = true;

    if (!this.shadowMesh.visible) return;
    const { bedDepth: bed, cameraY, cameraZ } = this.bounds;
    const [slantX, slantZ] = POND_CONFIG.koi.shadowSlant;
    for (let i = 0; i < this.twigs.length; i++) {
      const twig = this.twigs[i];
      this.sampleNodes(twig.live, TWIG_NODES, 0.7, a);
      const reach = (bed + a.y) * CFG.shadowSunReachScale;
      const last = (TWIG_NODES - 1) * 3;
      const heading = Math.atan2(twig.live[0] - twig.live[last], twig.live[2] - twig.live[last + 2]);
      this.tmpQuat.setFromAxisAngle(size.set(0, 1, 0), heading);
      // Laid out along the viewer's line of sight, like the koi shadows: the boughs hang so high
      // that a straight projection would drop their shade in the middle of the pond.
      const follow = (cameraY + bed) / (cameraY - a.y);
      a.set(
        a.x * follow + (this.shadowOffsetX + slantX) * reach,
        -bed + 0.11,
        cameraZ + (a.z - cameraZ) * follow + (this.shadowOffsetZ + slantZ) * reach,
      );
      size.setScalar(CFG.shadowClusterSize * (0.8 + 0.5 * twig.length));
      m.compose(a, this.tmpQuat, size);
      this.shadowMesh.setMatrixAt(i, m);
    }
    this.shadowMesh.instanceMatrix.needsUpdate = true;
  }

  /** Lays a strand's two edges out sideways to the line of sight, wide enough for its blur. */
  private writeRibbon(live: Float32Array, count: number, vertex: number): number {
    const { tmpA: tangent, tmpB: side } = this;
    const { cameraY, cameraZ } = this.bounds;
    const position = this.woodPosition.array;
    const sides = this.woodSide.array;
    const strand = this.woodStrand.array;
    for (let i = 0; i < count; i++) {
      const p = Math.max(i - 1, 0) * 3;
      const q = Math.min(i + 1, count - 1) * 3;
      const x = live[i * 3];
      const y = live[i * 3 + 1];
      const z = live[i * 3 + 2];
      tangent.set(live[q] - live[p], live[q + 1] - live[p + 1], live[q + 2] - live[p + 2]);
      side.set(-x, cameraY - y, cameraZ - z).cross(tangent).normalize();
      for (let edge = -1; edge <= 1; edge += 2) {
        const half = (strand[vertex * 4 + 2] + strand[vertex * 4 + 3]) * edge;
        position[vertex * 3] = x + side.x * half;
        position[vertex * 3 + 1] = y + side.y * half;
        position[vertex * 3 + 2] = z + side.z * half;
        sides[vertex * 3] = side.x;
        sides[vertex * 3 + 1] = side.y;
        sides[vertex * 3 + 2] = side.z;
        vertex++;
      }
    }
    return vertex;
  }

  /** Per-node thickness, lens blur and lengths; they only change with the layout. */
  private writeStrandAttributes(): void {
    const { tmpA: base } = this;
    let vertex = 0;
    const write = (along: number, length: number, radius: number, y: number, z: number): void => {
      const blur = lensBlurAt(this.bounds, y, z);
      for (let edge = -1; edge <= 1; edge += 2) {
        this.woodStrand.setXYZW(vertex, edge, along, radius, blur);
        this.woodTip.setX(vertex, length - along);
        vertex++;
      }
    };
    for (const bough of this.boughs) {
      const { limbRest, length, limbLength } = bough;
      for (let i = 0; i < LIMB_NODES; i++) {
        const onLeader = (i + 1 - BOUGH_NODES) / (TWIG_NODES - 1);
        const along = onLeader > 0
          ? THREE.MathUtils.lerp(length, limbLength, onLeader)
          : (i / (BOUGH_NODES - 1)) * length;
        write(along, limbLength, this.woodScale() * limbRadius(bough, along, this.look.wood), limbRest[i * 3 + 1], limbRest[i * 3 + 2]);
      }
    }
    for (const twig of this.twigs) {
      const { bough, rest, length } = twig;
      if (twig.leader) continue;
      this.sampleNodes(bough.rest, BOUGH_NODES, twig.s, base);
      for (let i = 0; i < TWIG_NODES; i++) {
        const t = i / (TWIG_NODES - 1);
        write(t * length, length, this.twigRadius(twig, t), base.y + rest[i * 3 + 1], base.z + rest[i * 3 + 2]);
      }
    }
    this.woodStrand.needsUpdate = true;
    this.woodTip.needsUpdate = true;
  }

  /** Radius of a twig at `t` (0 its foot .. 1 its tip). */
  private twigRadius({ leader, bough, s, length, radius }: Twig, t: number): number {
    const { wood } = this.look;
    const scale = this.woodScale();
    if (leader) return scale * limbRadius(bough, bough.length + t * length, wood);
    // Thicker where it leaves a thick part of the limb, but never as thick as the limb itself.
    const limb = limbRadius(bough, s * bough.length, wood);
    const foot = THREE.MathUtils.clamp(limb * wood.twig, Math.min(radius, limb * 0.8), wood.twigMax);
    return scale * THREE.MathUtils.lerp(foot, wood.tip, t ** wood.taper);
  }

  private woodScale(): number {
    return this.isPortrait() ? 1 : this.look.wood.landscape;
  }

  private syncSun(): void {
    // Matches the surface scene's sun light, which brightens with lightning.
    (this.leafMaterial.uniforms.uSun.value as THREE.Color)
      .copy(this.sunColor)
      .multiplyScalar(this.sunIntensity + this.flash * 1.45);
  }

  private isInView(p: THREE.Vector3): boolean {
    const scale = pondViewScaleAtY(this.bounds, p.y);
    const z0 = (p.z - pondFrustumCenterZAtY(this.bounds, p.y)) / scale;
    return (
      Math.abs(p.x) < pondHalfWidthAtZ(this.bounds, z0) * scale &&
      z0 > this.bounds.topZ &&
      z0 < this.bounds.bottomZ
    );
  }

  private sampleNodes(nodes: Float32Array, count: number, s: number, out: THREE.Vector3): THREE.Vector3 {
    const at = THREE.MathUtils.clamp(s, 0, 1) * (count - 1);
    const i = Math.min(Math.floor(at), count - 2);
    const w = at - i;
    const p = i * 3;
    return out.set(
      nodes[p] + (nodes[p + 3] - nodes[p]) * w,
      nodes[p + 1] + (nodes[p + 4] - nodes[p + 1]) * w,
      nodes[p + 2] + (nodes[p + 5] - nodes[p + 2]) * w,
    );
  }

  private nodeTangent(nodes: Float32Array, count: number, s: number, out: THREE.Vector3): THREE.Vector3 {
    const i = Math.min(Math.floor(THREE.MathUtils.clamp(s, 0, 1) * (count - 1)), count - 2) * 3;
    return out
      .set(nodes[i + 3] - nodes[i], nodes[i + 4] - nodes[i + 1], nodes[i + 5] - nodes[i + 2])
      .normalize();
  }
}

/** Length of a curve from `a` to `b` bent toward `c` (quadratic Bézier). */
function pathLength(a: THREE.Vector3, c: THREE.Vector3, b: THREE.Vector3): number {
  // Mean of its chord and its control polygon: within a few percent for limbs this gently bent.
  return (a.distanceTo(b) + a.distanceTo(c) + c.distanceTo(b)) / 2;
}

/** Radius of a limb this far from its root: it tapers evenly to the tip of its leader. */
function limbRadius(bough: Bough, along: number, wood: WoodLook): number {
  return THREE.MathUtils.lerp(bough.spec.radius * wood.limb, wood.tip, (along / bough.limbLength) ** 0.85);
}

/** Fractional index into `blurRadiusPx` for a blur radius (pixels of a `BOKEH_BLUR_UNIT` texture). */
function blurTier(px: number): number {
  const { blurRadiusPx: tiers } = CFG;
  if (px <= tiers[0]) return 0;
  for (let i = 1; i < tiers.length; i++) {
    if (px < tiers[i]) return i - 1 + (px - tiers[i - 1]) / (tiers[i] - tiers[i - 1]);
  }
  return tiers.length - 1;
}

/** A cluster that has given petals thins out little by little, then blooms anew. */
function thinOut(leaf: CanopyLeaf, dt: number): void {
  const { thinnedScale, petalsPerCluster, thinningRate } = SHEDDING;
  const bloom = leaf.bareFor < 0 ? leaf.petalsLeft / petalsPerCluster : regrowth(leaf.bareFor);
  const goal = THREE.MathUtils.lerp(thinnedScale, 1, bloom);
  leaf.fullness += (goal - leaf.fullness) * (1 - Math.exp(-thinningRate * dt));
}

/** Size of a canopy leaf: 1 on the branch, 0 after being shed, then slowly growing back. */
function growth(leaf: CanopyLeaf): number {
  if (leaf.kind === 'sakura') return leaf.fullness;
  return leaf.bareFor < 0 ? 1 : regrowth(leaf.bareFor);
}

/** Share grown back this many seconds after a twig was bared. */
function regrowth(bareFor: number): number {
  return THREE.MathUtils.smoothstep(
    bareFor,
    CFG.detachCooldownSec,
    CFG.detachCooldownSec + CFG.regrowDurationSec,
  );
}

/**
 * Sway toward the pond (+X) eases off as it uses up the room before the reach limit, so even a
 * storm never pushes the canopy over the open water. Sway along the bank stays free.
 */
function easeInward(sway: number, room: number): number {
  return sway > 0 ? room * (1 - Math.exp(-sway / room)) : sway;
}

/** How far wood goes down at `s` (0 foot .. 1 tip) when its tip goes down by 1, and how steeply. */
const sag = (s: number): number => (s * s * (3 - s)) / 2;
const sagSlope = (s: number): number => s * (3 - 1.5 * s);

/**
 * Wood under a bird: it gives, springs a few times and settles, slower the more weighs on it. The
 * only motion of the boughs that rebounds; what the wind does to them is `follow()`.
 */
function spring(part: Springy, pace: number, perWeight: number, dt: number): void {
  const { give, giveVel, load } = part;
  part.load = 0;
  if (load === 0 && give.lengthSq() < 1e-9 && giveVel.lengthSq() < 1e-7) {
    give.set(0, 0, 0);
    giveVel.set(0, 0, 0);
    return;
  }
  const omega = (part.omega * pace) / Math.sqrt(1 + BOUNCE.slowedBy * load);
  const k = omega * omega * dt;
  const kept = Math.exp(-2 * BOUNCE.damping * omega * dt);
  // Several birds bend it further, but ever less.
  const goal = BOUNCE.giveMax * (1 - Math.exp((-load * perWeight) / BOUNCE.giveMax));
  giveVel.set(
    (giveVel.x - k * give.x) * kept,
    (giveVel.y - k * (give.y - goal)) * kept,
    (giveVel.z - k * give.z) * kept,
  );
  give.addScaledVector(giveVel, dt);
}

/** Bends a limb toward the pose the wind asks for (shares of its length), easing in and out. */
function follow(
  part: Bough | Twig,
  length: number,
  goalX: number,
  goalZ: number,
  damping: number,
  limit: number,
  dt: number,
): void {
  const k = part.omega * part.omega;
  const damp = 2 * damping * part.omega;
  part.velX += (k * (goalX * length - part.swayX) - damp * part.velX) * dt;
  part.velZ += (k * (goalZ * length - part.swayZ) - damp * part.velZ) * dt;
  part.swayX += part.velX * dt;
  part.swayZ += part.velZ * dt;
  limitSway(part, limit * length);
}

/** Wood only bends so far: stops the sway (and its outward speed) at the limit. */
function limitSway(
  part: { swayX: number; swayZ: number; velX: number; velZ: number },
  limit: number,
): void {
  const bend = Math.hypot(part.swayX, part.swayZ);
  if (bend <= limit) return;
  const nx = part.swayX / bend;
  const nz = part.swayZ / bend;
  part.swayX = nx * limit;
  part.swayZ = nz * limit;
  const outward = part.velX * nx + part.velZ * nz;
  if (outward > 0) {
    part.velX -= nx * outward;
    part.velZ -= nz * outward;
  }
}
