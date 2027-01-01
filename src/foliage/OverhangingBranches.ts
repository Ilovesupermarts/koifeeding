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
import { BOUGH_SNOW_GLOW, SNOW_GLSL } from '../utils/snowShadingGlsl';
import { CELL_HASH_GLSL } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';
import { growUmbel, hitBloom, springBloom, swayUmbel, type Bloom, type Umbel, type UmbelWind } from './blossomUmbels';
import {
  DISC_SHARE_GLSL,
  FOLIAGE_FRAGMENT,
  FOLIAGE_KIND,
  FOLIAGE_VERTEX,
  FoliageSheet,
  keepFacing,
  type FoliageBlur,
  type FoliagePiece,
} from './canopyFoliage';
import { LEAF_CURL, LEAF_PLANE_SIZE } from './FallingLeaves';
import {
  AUTUMN_CANOPY_TINT,
  BOKEH_BLUR_UNIT,
  CANOPY_LIGHT_GLSL,
  createBareTwigShadowTexture,
  createBokehLeafTexture,
  createCanopyShadowClusterTexture,
  type CanopyLightUniforms,
} from './leafTexture';
import type { WetLeafUniforms } from './leafWetness';
import { BACKING_SAKURA, BLOOM_LAYER, BLOOM_RADIUS, LOOSE_PETAL_VARIANTS, SAKURA_SPURS } from './sakuraTexture';
import { LEAF_SCALES, looseSize, SEASON_LEAVES, type LeafKind } from './seasonLeaves';

const CFG = POND_CONFIG.foliage.branches;
const SAKURA = POND_CONFIG.foliage.sakuraBranches;
const SHEDDING = POND_CONFIG.foliage.sakuraShedding;
const WINTER = POND_CONFIG.foliage.winterBranches;
const SNOW = POND_CONFIG.winter.snow;
const BLOOMS = SAKURA.blooms;
const BOUNCE = SAKURA.bounce;
const KICK = new THREE.Vector3();

/** What hangs on the boughs: single leaves in autumn, whole clusters of blossoms in spring. */
export type CanopyKind = 'ginkgo' | 'momiji' | 'sakura';
/** The active season's paintings (nothing for what does not grow in it). */
export type CanopyCanvases = Readonly<Record<CanopyKind, readonly HTMLCanvasElement[]>> & {
  /** What the clusters are made of (`paintSakuraBloomCanvases()`); the painted ones only shade the floor. */
  readonly blooms: readonly HTMLCanvasElement[];
};

/** A leaf letting go of its twig, exactly as it hung there. Reused: read it at once. */
export interface BranchLeafDetachment {
  kind: LeafKind;
  /** Index of the painted texture variant within its kind. */
  variant: number;
  scale: number;
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  /** How its blade is bent (`LEAF_BEND_GLSL`). */
  readonly bend: THREE.Vector3;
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
    // Arches across the top-left corner.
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
 * Autumn's trees on those seven boughs: more, slimmer twigs, whose foliage lies in flat sprays one over the
 * other, with air and wood to be seen between them. What colour a maple leaf has turned depends on
 * where it grows (`colourByPlace()`), not on these chances.
 */
const SPRAYS_AUTUMN: readonly BoughSpec[] = ([
  { twigs: 9, leaves: 52, radius: 0.025 },
  { twigs: 9, leaves: 52, radius: 0.027 },
  { twigs: 7, leaves: 40, radius: 0.021 },
  { twigs: 8, leaves: 42, radius: 0.025 },
  { twigs: 5, leaves: 22, radius: 0.02 },
  { leaves: 12 },
  { leaves: 11 },
] as readonly Partial<BoughSpec>[]).map((changes, i) => ({ ...BOUGHS_AUTUMN[i], ...changes }));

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

/**
 * The same seven boughs asleep: old maples without a leaf, so the wood itself carries the picture. They
 * sweep further out over the water, the upper ones down across it, the lower ones rising to meet them,
 * and some of their twigs are limbs of their own (`Twig.stout`) that fork once more (`Sprig`).
 */
const BOUGHS_WINTER: readonly BoughSpec[] = ([
  { rootV: -0.98, tipV: -0.6, tipReach: 0.94, band: [-1.02, -0.5], bow: -0.02, radius: 0.028 },
  { rootV: -0.68, tipV: -0.3, tipReach: 1, band: [-0.72, -0.24], bow: -0.07, radius: 0.03 },
  { rootV: 0.44, tipV: 0.2, tipReach: 0.94, band: [0.15, 0.5], bow: 0.05, radius: 0.024 },
  { rootV: 0.78, tipV: 0.46, tipReach: 1, band: [0.38, 0.82], bow: 0.07, radius: 0.029 },
  { rootV: 1.04, tipV: 0.76, tipReach: 0.94, band: [0.68, 1.04], bow: 0.04, radius: 0.025 },
  { tipReach: 0.46, radius: 0.02, twigs: 3 },
  { tipReach: 0.48, radius: 0.02, twigs: 3 },
] as readonly Partial<BoughSpec>[]).map((changes, i) => ({
  ...BOUGHS_AUTUMN[i],
  ...changes,
  leaves: 0,
  spurred: false,
  foliage: [],
}));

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
  /** Winter: no foliage at all, but a third generation of fine sprigs, and snow along the wood. */
  readonly bare: boolean;
  /** Autumn: leaves in pairs along the twigs, coloured by their place, shaded where another lies over them. */
  readonly sprays: boolean;
  /** Length of its leaders and side twigs (1: as under foliage). */
  readonly leaderStretch: number;
  readonly twigStretch: number;
  /** Furthest it reaches from the left edge: share of the visible width in portrait and landscape, and a world-unit cap. */
  readonly reach: readonly [number, number, number];
  /** Angle at which they leave their limb (radians, least and most). */
  readonly fork: readonly [number, number];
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
  /** How far the sun throws the boughs' shade to the side (1: all the way). */
  readonly shadowThrow: number;
  readonly shadeMax: number;
  readonly shadeTint: readonly [number, number, number];
  readonly backlight: number;
  readonly backlightTint: readonly [number, number, number];
  /** Glow of the lit-up foliage at night. */
  readonly leafGlow: number;
  readonly blur: FoliageBlur;
  readonly wood: WoodLook;
  readonly barkDark: readonly [number, number, number];
  readonly barkLight: readonly [number, number, number];
  readonly lenticelTint: readonly [number, number, number];
  readonly lenticelStrength: number;
}

const LEAFY_REACH = [CFG.portraitReachFrac, CFG.landscapeReachFrac, CFG.maxReachWorldAtY] as const;

const LEAFY: Readonly<Record<Exclude<PondSeason, 'winter'>, CanopyLook>> = {
  autumn: {
    boughs: SPRAYS_AUTUMN,
    bare: false,
    sprays: true,
    leaderStretch: 1,
    twigStretch: 1,
    reach: LEAFY_REACH,
    fork: CFG.forkAngle,
    sprigsApart: true,
    count: CFG.leafCountTarget,
    scale: [CFG.momijiScaleMin, CFG.momijiScaleMax],
    foregroundScale: CFG.foregroundLeafScale,
    landscapeScale: CFG.landscapeLeafScale,
    gnarl: 0.026,
    room: CFG.sprays.room,
    limbsShow: CFG.sprays.limbsShow,
    backing: 3,
    backingInside: 0,
    shadowKind: 'momiji',
    shadowOpacity: CFG.shadowOpacityMax,
    shadowThrow: CFG.shadowThrow,
    shadeMax: CFG.sprays.shadeMax,
    shadeTint: CFG.sprays.shadeTint,
    backlight: CFG.backlitTranslucency,
    backlightTint: AUTUMN_CANOPY_TINT,
    leafGlow: POND_CONFIG.overheadLight.leafGlow,
    blur: { tiers: CFG.blurRadiusPx, inset: CFG.blurLeafShare },
    wood: {
      limb: 1,
      twig: CFG.twigThickness,
      twigMax: CFG.twigRadiusMax,
      tip: CFG.twigTipRadius,
      taper: 0.7,
      landscape: 1,
    },
    barkDark: [0.04, 0.029, 0.023],
    barkLight: [0.17, 0.128, 0.098],
    lenticelTint: [0, 0, 0],
    lenticelStrength: 0,
  },
  sakura: {
    boughs: BOUGHS_SAKURA,
    bare: false,
    sprays: false,
    leaderStretch: 1,
    twigStretch: 1,
    reach: LEAFY_REACH,
    fork: CFG.forkAngle,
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
    shadowThrow: 1,
    shadeMax: SAKURA.canopyShadeMax,
    shadeTint: SAKURA.shadeTint,
    backlight: SAKURA.backlitTranslucency,
    backlightTint: SAKURA.backlightTint,
    leafGlow: POND_CONFIG.overheadLight.sakura.leafGlow,
    blur: { tiers: BLOOMS.blurRadiusPx, inset: BLOOMS.blurLeafShare },
    wood: SAKURA.wood,
    barkDark: SAKURA.barkDark,
    barkLight: SAKURA.barkLight,
    lenticelTint: SAKURA.lenticelTint,
    lenticelStrength: SAKURA.lenticelStrength,
  },
};

/** Winter has autumn's trees; whatever is about leaves is never asked for. */
const LOOKS: Readonly<Record<PondSeason, CanopyLook>> = {
  ...LEAFY,
  winter: {
    ...LEAFY.autumn,
    boughs: BOUGHS_WINTER,
    bare: true,
    sprays: false,
    leaderStretch: WINTER.leaderStretch,
    twigStretch: WINTER.twigStretch,
    reach: WINTER.reach,
    fork: WINTER.twigFork,
    sprigsApart: true,
    count: 0,
    gnarl: WINTER.gnarl,
    shadowOpacity: WINTER.shadowOpacity,
    shadowThrow: 1,
    wood: WINTER.wood,
    barkDark: WINTER.barkDark,
    barkLight: WINTER.barkLight,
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
/** A sprig on a bare twig: short, so fewer do. */
const SPRIG_NODES = 5;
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
  /** Bare trees: nearly a limb itself, long and thick. */
  readonly stout: boolean;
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
  /** How far the wind bends it from its foot to its tip (radians). */
  curl: number;
  /** How steeply its bough goes down under it because of birds: rise over run along +X and +Z. */
  tiltX: number;
  tiltZ: number;
}

/** Third generation of the bare trees: a fine shoot that goes wherever its twig does. */
interface Sprig {
  readonly twig: Twig;
  /** Position along the twig (0..1), and which side of it it would rather grow on. */
  readonly t: number;
  readonly side: number;
  /** Node positions (xyz): resting, from its foot; and live. */
  readonly rest: Float32Array;
  readonly live: Float32Array;
  readonly phase: number;
  length: number;
}

/** What is known of a shoot before it has looked for room to grow. */
interface Shoot {
  readonly nodes: number;
  /** Side it forks off to (1 or -1; 0: it carries the wood it grows from straight on). */
  readonly side: number;
  /** Direction of the wood it grows from, seen from above, and its angle away from it (radians). */
  readonly heading: number;
  readonly fork: number;
  readonly length: number;
  /** How far its tip rises and sinks (world units). */
  readonly lift: number;
  readonly drop: number;
  readonly crooked: number;
  /** How far it turns this way and that at every node (radians): bare wood shows where its buds once stood. */
  readonly kinks: number;
  /** How far it bends to find room (1: as twigs under foliage do). */
  readonly supple: number;
  readonly phase: number;
}

/** A place on the living wood where a bird can hold on. */
interface Perch {
  readonly twig: Twig | Bough;
  readonly t: number;
}
/** How far along the bare wood a bird looks for a bud (units for a whole cluster's width). */
const BUD_REACH = 0.7;
const NO_SEATS: readonly Perch[] = [];

/** One leaf, or one cluster of blossoms: it hangs, shades and moves the same. */
interface CanopyLeaf {
  readonly twig: Twig;
  readonly kind: CanopyKind;
  /** Which painting (of autumn's maples by where it hangs in the layout: `colourByPlace()`). */
  variant: number;
  /** Size in portrait, and in the current view. */
  readonly baseScale: number;
  scale: number;
  /** Position along the twig (0..1). */
  t: number;
  /** Ginkgo: position of the whorl it belongs to. */
  readonly whorl: number;
  /** Dark leaf hanging behind the others. */
  readonly backing: boolean;
  /** Autumn: how early it turns, compared with its neighbours (-1 .. 1). */
  readonly eager: number;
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
  /** The single leaf; `null` for a cluster. */
  readonly blade: FoliagePiece | null;
  /** The blossoms of a cluster (grown with the layout); `null` for a leaf. */
  umbel: Umbel | null;
  /** All that is drawn of it. */
  pieces: readonly FoliagePiece[];
  /** How much foliage it covers: it would drop out of sight behind it at once. */
  covers: number;
  /** Seconds since it was shed, or since its last petal went (negative = full-grown). */
  bareFor: number;
  /** Blossom clusters: petals still to give, and the size they leave it (1 = full). */
  petalsLeft: number;
  fullness: number;
}

interface Gust {
  start: number;
  duration: number;
  strength: number;
  /** Its front has reached the boughs. */
  arrived: boolean;
}

/** Room beside a strand for its knots and burrs (share of its radius). */
const WOOD_ROUGH = 1.2;

/** Buds: middle and half length (shares of `budLength`), as way to the tip. */
const BUD_AT = 0.5;
const BUD_HALF = 0.42;

const WOOD_VERTEX = /* glsl */ `
  attribute vec3 aSide;
  attribute vec4 aStrand; // across (-1..1), distance along, wood radius, lens blur radius
  attribute vec3 aEnds; // way to its tip, how far it has come out of the limb it grows from (0..1), its own place on the bark
  attribute vec2 aSnow; // height of the snow that can lie here, and how closed it is (winter only, else 0)
  varying vec3 vSide;
  varying vec3 vViewDir;
  varying vec4 vStrand;
  varying vec3 vEnds;
  varying vec2 vSnow;

  void main() {
    vSnow = aSnow;
    vSide = aSide;
    vStrand = aStrand;
    vEnds = aEnds;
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
  uniform float uBranchSnow; // snow on the wood (0 none: autumn and spring .. 1 fresh and deep)
  varying vec3 vSide;
  varying vec3 vViewDir;
  varying vec4 vStrand;
  varying vec3 vEnds;
  varying vec2 vSnow;
  ${OVERHEAD_LIGHT_GLSL}
  ${CANOPY_LIGHT_GLSL}
  ${DISC_SHARE_GLSL}
  ${CELL_HASH_GLSL}
  ${SNOW_GLSL}

  // Way along a limb from one lenticel to the next.
  const float LENTICEL = 0.026;

  void main() {
    float blur = vStrand.w;
    float sharp = 1.0 / (1.0 + blur / 0.012);
    float d = vStrand.x * (vStrand.z * ${f(WOOD_ROUGH)} + blur);
    float along = vStrand.y + vEnds.z;
    // Never a smooth pipe: each side swells and shrinks in its own way, over knots and old scars.
    vec2 knots = vec2(
      texture2D(uNoiseTex, vec2(along * 0.83, 0.13 + vEnds.z)).r,
      texture2D(uNoiseTex, vec2(along * 0.83, 0.61 + vEnds.z)).g);
    vec2 edges = vStrand.z * (1.0 + clamp((knots - 0.5) * ${f(CFG.woodKnots)}, ${f(1 - WOOD_ROUGH)}, ${f(WOOD_ROUGH - 1)}));
    // Exact lens blur of a straight limb: thin twigs turn wide and faint, limbs get soft edges.
    float alpha = discShare((edges.y - d) / blur) - discShare((-edges.x - d) / blur);

    // Winter: a ridge of snow along the wood. Bark and snow are two rods, one resting on the other;
    // across the line of sight, each is seen where it lies nearer to the viewer.
    float bud = 0.0;
    float snowShare = 0.0;
    float snowOver = 0.0;
    if (uBranchSnow > 0.0) {
      // The ribbon is wider here, to have room for it.
      d = vStrand.x * (vStrand.z * ${f(WOOD_ROUGH)} + blur + vSnow.x * ${f(WINTER.snowRoom)});
      // Every shoot ends in a bud.
      bud = (vEnds.x - ${f(WINTER.budLength * BUD_AT)}) / ${f(WINTER.budLength * BUD_HALF)};
      bud = exp(-bud * bud) * (1.0 - smoothstep(0.006, 0.012, vStrand.z));
      edges *= 1.0 + ${f(WINTER.budSwell - 1)} * bud;
      float r = 0.5 * (edges.x + edges.y);
      float mid = 0.5 * (edges.y - edges.x);

      // Closed on thick limbs, broken into tufts on thin twigs, never of one height.
      vec4 drift = texture2D(uNoiseTex, vec2(along * 1.27, 0.37 + vEnds.z));
      vec4 lumps = texture2D(uNoiseTex, vec2(along * 1.9, 0.79 + vEnds.z));
      vec4 crumbs = texture2D(uNoiseTex, vec2(along * 3.4, 0.21 + vEnds.z));
      float open = 0.6 * (1.0 - vSnow.y);
      float load = smoothstep(open, open + 0.36, 0.55 * drift.a + 0.45 * lumps.g + 0.16 * vSnow.y);
      // Close to the lens drifts and gaps run together.
      float parts = 1.0 - smoothstep(0.012, 0.03, blur);
      load = mix(0.8, load, parts);
      float pile = mix(1.0, 0.3 + 1.4 * mix(lumps.b, drift.g, 0.55), parts);
      float h = vSnow.x * uBranchSnow * load * pile;
      float ridge = max((0.6 * r + 0.32 * vSnow.x * uBranchSnow * (0.4 + 0.6 * pile)) * (load > 0.0 ? pow(max(load, 1e-5), 0.6) : 0.0), 1e-5);
      float up = r + h - ridge; // from the middle of the bark to that of the ridge

      // Where the snow lies on it: how far to its side, and toward the viewer.
      // The wind has packed it on the far side, so that dark bark shows on the near one from any angle.
      vec3 toEye = normalize(vViewDir);
      vec3 lies = vec3(${f(WINTER.snowLean[0])}, 1.0, ${f(WINTER.snowLean[1])} + ${f(WINTER.snowLean[2])} * toEye.z);
      vec2 sky = normalize(vec2(dot(normalize(vSide), lies), max(dot(toEye, lies), 0.05)));
      float a = (r * r - ridge * ridge + up * up) / (2.0 * max(up, 1e-5));
      float reach = sqrt(max(r * r - a * a, 0.0)) * (0.72 + 0.56 * mix(0.5, crumbs.b, sharp));
      // Its outline on the side of the sky, the line where it lies on the bark on the other.
      float skyward = smoothstep(-0.2, 0.2, sky.x);
      vec2 cap = mid + vec2(
        mix(up * sky.x - ridge, a * sky.x - reach * sky.y, skyward),
        mix(a * sky.x + reach * sky.y, up * sky.x + ridge, skyward));
      snowOver = (d - mid - up * sky.x) / (ridge + blur * 0.6);

      alpha = discShare((max(edges.y, cap.y) - d) / blur) - discShare((min(-edges.x, cap.x) - d) / blur);
      snowShare = discShare((cap.y - d) / blur) - discShare((cap.x - d) / blur);
      snowShare = clamp(snowShare / max(alpha, 1e-3), 0.0, 1.0) * smoothstep(0.0, 0.08, load);
      // Its foot is inside the wood it grows from, as soft as everything there.
      alpha *= discShare(vStrand.y / blur - 0.3);
    }

    alpha *= discShare(vEnds.x / blur - 1.0) * smoothstep(0.0, 1.0, vEnds.y);
    if (alpha < 0.01) discard;

    float radius = 0.5 * (edges.x + edges.y);
    float around = clamp((d - 0.5 * (edges.y - edges.x)) / (radius + blur * 0.6), -0.96, 0.96);
    vec3 n = normalize(normalize(vSide) * around + normalize(vViewDir) * sqrt(1.0 - around * around));
    // Place on the bark: along the limb and round it (radians, and as long as it is).
    float turn = asin(around);
    float round = turn * vStrand.z;
    float fissures = texture2D(uNoiseTex, vec2(along * 0.35, round * 3.1 + vEnds.z)).r;
    float bands = texture2D(uNoiseTex, vec2(along * 2.3, round * 0.5 + vEnds.z)).g;
    float mottle = texture2D(uNoiseTex, vec2(along * 0.31, vEnds.z + 0.4)).b;
    // Cherry bark is smooth, with fine rings; that of the others is furrowed along the limb.
    float grain = mix(mix(fissures, 0.7 * bands + 0.3 * fissures, step(0.001, uLenticelStrength)), 0.5, 1.0 - sharp);
    vec3 bark = mix(uBarkDark, uBarkLight, clamp(0.5 + 1.5 * (grain - 0.5) + 0.35 * (mottle - 0.5), 0.0, 1.0));
    if (uLenticelStrength > 0.0) {
      // Lenticels: pale, slim lenses lying across the limb, one here and one there.
      float cell = floor(along / LENTICEL);
      vec4 dice = texture2D(uNoiseTex, (mod(vec2(cell * 37.0, cell * 101.0), 256.0) + 0.5) / 256.0);
      vec2 o = vec2((fract(along / LENTICEL) - 0.3 - 0.4 * dice.r) * LENTICEL / 0.0046, (turn - 5.0 * (dice.g - 0.5)) / (0.25 + 0.7 * dice.b));
      float lens = (1.0 - smoothstep(0.45, 1.0, dot(o, o))) * smoothstep(0.010, 0.02, vStrand.z);
      bark = mix(bark, uLenticelTint, lens * uLenticelStrength / (1.0 + 120.0 * blur));
    }

    vec3 light = (uAmbient + uSun * max(dot(n, uSunDir), 0.0)) * 0.31831;
    light += uLampColor * (uLampLevel * LAMP_SURFACE * max(dot(n, LAMP_DIR), 0.0));
    light += vec3(0.16, 0.20, 0.28) * uLightningFlash * abs(around);
    float form = canopyForm(n);
    vec3 col = bark * light * (form * form * ${f(CFG.woodSkyGain)});
    if (uBranchSnow > 0.0) {
      float lichen = smoothstep(0.56, 0.78, 0.6 * mottle + 0.4 * fissures) * smoothstep(0.007, 0.02, vStrand.z);
      col = mix(col, col * vec3(2.3, 2.5, 2.1), lichen * 0.55 * sharp);
      // Young shoots are smooth and warm brown, and stand out from the dark water.
      col *= mix(vec3(${WINTER.shootTint.map(f).join(', ')}), vec3(1.0), smoothstep(0.0035, 0.0105, vStrand.z));
      col = mix(col, ${`vec3(${WINTER.budTint.map(f).join(', ')})`} * light * (form * form), min(bud * 1.3, 1.0));

      float over = clamp(snowOver, -0.96, 0.96);
      vec3 view = normalize(vViewDir);
      // Loose and crumbly on top, not a smooth sausage.
      vec2 crumb = (texture2D(uNoiseTex, vec2(along, d) * 2.3 + vEnds.z).bg - 0.5) * (sharp * sharp);
      vec3 nSnow = normalize(normalize(vSide) * (over + crumb.x * 1.1) + view * sqrt(1.0 - over * over)
        + cross(normalize(vSide), view) * crumb.y);
      vec3 sunDir = slantedSun(uSunDir);
      float wrap = snowWrap(nSnow, sunDir);
      // It sees less of the sky where it bends down to the bark.
      float facing = 0.5 + 0.5 * nSnow.y;
      vec3 snow = snowLight(nSnow, wrap, uAmbient, uSun, mix(0.5, 1.0, facing * facing) * canopyForm(nSnow), ${BOUGH_SNOW_GLOW});
      if (blur < 0.015) {
        vec3 energy = (uSun * wrap) * 0.31831 + uLampColor * (uLampLevel * LAMP_SURFACE);
        snow += energy * snowSparkle(vec2(along, round) + vEnds.z, nSnow, view, uSunDir);
      }
      snow += vec3(0.32, 0.40, 0.56) * uLightningFlash * facing;
      col = mix(col, snow, snowShare);
    }
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Living boughs overhanging the pond's left edge, high above the water and out of focus.
 *
 * The wind is an irregular, travelling flow (`windAt()`, `wander()`), and all motion scales with
 * its strength. Each bough bends with it and eases back without bouncing, each twig follows on
 * its bough, and each leaf hangs from its stem: carried downwind, turning like a vane, fluttering
 * only in stronger gusts. A cherry cluster is several blossoms, each on a stalk of its own
 * (`blossomUmbels.ts`); leaves and blossoms alike are bent, lit surfaces (`canopyFoliage.ts`).
 * Gusts and eddies travel across the garden, so the boughs never move as one. `tryDetachLeaf()` hands a leaf, with its true pose and momentum, to `FallingLeaves`.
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
  /** Winter only: the finest shoots, and the places on the bare wood where a bird can sit. */
  private readonly sprigs: Sprig[] = [];
  private readonly perches: Perch[] = [];
  private bare = false;
  private snowDepth: number = SNOW.settled;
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

  /** Foliage of the boughs, and of the corner sprigs if they are drawn apart (else the same sheet); none in winter. */
  private leafTexture: THREE.DataArrayTexture | null = null;
  private boughSheet: FoliageSheet | null = null;
  private sprigSheet: FoliageSheet | null = null;

  /** One for all of the wood, or one each for the boughs and the corner sprigs, on the same vertices. */
  private readonly woodGeometries: THREE.BufferGeometry[] = [];
  private woodPosition!: THREE.BufferAttribute;
  private woodSide!: THREE.BufferAttribute;
  private woodStrand!: THREE.BufferAttribute;
  private woodEnds!: THREE.BufferAttribute;
  /** Snow along the wood; the other seasons do without. */
  private woodSnow: THREE.BufferAttribute | null = null;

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
    bend: new THREE.Vector3(),
    branchZone: 'upper',
    shade: 1,
    emerges: false,
  };
  private readonly umbelWind: UmbelWind = {
    force: 0, steady: 0, dirX: 0, dirZ: 0, eddies: 0, time: 0, gusty: 0,
  };
  /** Rain that hits the blossoms, and all of them it can hit. */
  private rain = 0;
  private readonly blossoms: Bloom[] = [];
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
      uCanopyGold: { value: 0 },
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
      vertexShader: FOLIAGE_VERTEX,
      fragmentShader: FOLIAGE_FRAGMENT,
      uniforms: {
        ...lighting,
        ...wet,
        uLeaves: { value: null },
        uLeafCount: { value: 1 },
        uInset: { value: 1 },
        uStamens: { value: BLOOM_LAYER.stamens },
        uTierBlur: { value: CFG.blurRadiusPx.map(() => 0) },
        uStalkFoot: { value: new THREE.Vector3(...BLOOMS.stalkFoot) },
        uStalkTip: { value: new THREE.Vector3(...BLOOMS.stalkTip) },
        uBarkLight: { value: new THREE.Vector3() },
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
        uBranchSnow: { value: 0 },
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
    this.lightUniforms.uShadeTint.value.set(...look.shadeTint);
    this.lightUniforms.uCanopyTint.value.set(...look.backlightTint);
    this.lightUniforms.uCanopyGold.value = look.sprays ? 1 : 0;
    if (look.bare) this.layOut();
    else this.buildFoliage(canvases);

    // Wood: one camera-facing ribbon per limb, side twig and sprig, two vertices per node.
    const strands = [
      ...this.boughs.map((bough) => ({ count: LIMB_NODES, apart: this.isApart(bough) })),
      ...this.twigs.filter((twig) => !twig.leader).map(({ bough }) => ({ count: TWIG_NODES, apart: this.isApart(bough) })),
      ...this.sprigs.map(({ twig }) => ({ count: SPRIG_NODES, apart: this.isApart(twig.bough) })),
    ];
    const nodes = strands.reduce((sum, { count }) => sum + count, 0);
    const dynamic = (size: number): THREE.BufferAttribute =>
      new THREE.BufferAttribute(new Float32Array(nodes * 2 * size), size).setUsage(
        THREE.DynamicDrawUsage,
      );
    this.woodPosition = dynamic(3);
    this.woodSide = dynamic(3);
    this.woodStrand = new THREE.BufferAttribute(new Float32Array(nodes * 2 * 4), 4);
    this.woodEnds = new THREE.BufferAttribute(new Float32Array(nodes * 2 * 3), 3);
    this.woodSnow = look.bare ? new THREE.BufferAttribute(new Float32Array(nodes * 2 * 2), 2) : null;
    const boughIndex: number[] = [];
    const sprigIndex: number[] = [];
    let node = 0;
    const ribbons = strands.map(({ count, apart }) => {
      const first = node;
      node += count;
      return { first, count, apart };
    });
    // The snow of a limb runs on over the feet of its twigs, so thick wood is drawn over thin.
    if (look.bare) ribbons.reverse();
    for (const { first, count, apart } of ribbons) {
      const index = apart ? sprigIndex : boughIndex;
      for (let i = 0; i < count - 1; i++) {
        const a = (first + i) * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    this.addWood(boughIndex, CANOPY_ORDER.wood);
    if (sprigIndex.length > 0) this.addWood(sprigIndex, CANOPY_ORDER.sprigWood);
    const bark = this.woodMaterial.uniforms;
    bark.uBarkDark.value.set(...look.barkDark);
    bark.uBarkLight.value.set(...look.barkLight);
    bark.uLenticelTint.value.set(...look.lenticelTint);
    bark.uLenticelStrength.value = look.lenticelStrength;
    this.bare = look.bare;
    this.setSnowDepth(this.snowDepth);

    this.shadowTexture = look.bare
      ? createBareTwigShadowTexture(WINTER.shadowBlurPx)
      : createCanopyShadowClusterTexture(canvases[look.shadowKind], CFG.shadowBlurPx);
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

  /** Bakes the season's paintings and hangs its foliage on the boughs. */
  private buildFoliage(canvases: CanopyCanvases): void {
    const { look } = this;
    const painted = [...canvases.blooms, ...canvases.ginkgo, ...canvases.momiji];
    const { tiers, inset } = look.blur;
    this.leafTexture = createBokehLeafTexture(painted, tiers, inset);
    const leafUniforms = this.leafMaterial.uniforms;
    leafUniforms.uLeaves.value = this.leafTexture;
    leafUniforms.uLeafCount.value = painted.length;
    leafUniforms.uInset.value = inset;
    // Lens blur (leaf widths) baked into each tier.
    leafUniforms.uTierBlur.value = tiers.map((px) => px / (BOKEH_BLUR_UNIT * inset));
    leafUniforms.uBarkLight.value.set(...look.barkLight);
    for (const { blade, kind, variant } of this.leaves) {
      if (blade) blade.layer = variant + (kind === 'momiji' ? canvases.ginkgo.length : 0);
    }

    // Clusters have as many pieces in any layout, but only grow with it.
    this.layOut();
    const countPieces = (apart: boolean): number =>
      this.leaves.reduce((sum, leaf) => sum + (leaf.apart === apart ? leaf.pieces.length : 0), 0);
    this.boughSheet = this.createSheet(countPieces(false), CANOPY_ORDER.leaves);
    this.sprigSheet = countPieces(true) > 0
      ? this.createSheet(countPieces(true), CANOPY_ORDER.sprigLeaves)
      : this.boughSheet;
  }

  private isApart(bough: Bough): boolean {
    return this.look.sprigsApart && bough.spec.foreground === true;
  }

  private createSheet(count: number, renderOrder: number): FoliageSheet {
    const sheet = new FoliageSheet(this.leafMaterial, count, renderOrder, this.look.blur);
    this.surfaceGroup.add(sheet.mesh);
    return sheet;
  }

  private addWood(index: number[], renderOrder: number): void {
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(index);
    geometry.setAttribute('position', this.woodPosition);
    geometry.setAttribute('aSide', this.woodSide);
    geometry.setAttribute('aStrand', this.woodStrand);
    geometry.setAttribute('aEnds', this.woodEnds);
    if (this.woodSnow) geometry.setAttribute('aSnow', this.woodSnow);
    this.woodGeometries.push(geometry);
    const wood = new THREE.Mesh(geometry, this.woodMaterial);
    wood.frustumCulled = false;
    wood.renderOrder = renderOrder;
    this.surfaceGroup.add(wood);
  }

  /** Frees what `build()` made. */
  private disposeBuilt(): void {
    for (const sheet of new Set([this.boughSheet, this.sprigSheet])) sheet?.dispose();
    this.leafTexture?.dispose();
    this.leafMaterial.uniforms.uLeaves.value = null;
    this.boughSheet = this.sprigSheet = this.leafTexture = null;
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
    this.rain = atm.rainStrength;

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
      if (leaf.umbel) thinOut(leaf, dt);
    }
    if (this.blossoms.length > 0) this.rainOnBlossoms(dt);
    this.pose();
    this.writeInstances();
  }

  /** Now and then a raindrop hits a blossom, which nods on its stalk. */
  private rainOnBlossoms(dt: number): void {
    const { blossoms } = this;
    const hits = BLOOMS.hitsPerSecond * this.rain * this.rain * dt;
    for (let left = hits; left > 0; left--) {
      if (Math.random() < left) hitBloom(blossoms[Math.floor(Math.random() * blossoms.length)]);
    }
    for (const bloom of blossoms) springBloom(bloom, dt);
  }

  /** How deep the snow lies in the garden (`winter.snow.settled` .. 1): on bare wood only. */
  public setSnowDepth(depth: number): void {
    this.snowDepth = depth;
    const more = (depth - SNOW.settled) / (1 - SNOW.settled);
    this.woodMaterial.uniforms.uBranchSnow.value = this.bare ? THREE.MathUtils.lerp(SNOW.onBoughs, 1, more) : 0;
  }

  /**
   * A place on the snowy wood of the bare boughs (`null` where there is none): a random number `dice`
   * in 0..1 picks the twig and a spot on it, `along` moves it by up to half the twig's length.
   */
  public snowyWood(dice: number, along: number, out: THREE.Vector3): THREE.Vector3 | null {
    if (!this.bare || this.twigs.length === 0) return null;
    const at = dice * this.twigs.length;
    const twig = this.twigs[Math.min(Math.floor(at), this.twigs.length - 1)];
    // Not off the corner sprigs: so close to the lens it would be a heap of white discs.
    if (boughOf(twig).spec.foreground) return null;
    return this.sampleNodes(twig.live, twig.live.length / 3, THREE.MathUtils.clamp(0.1 + 0.8 * (at % 1) + along, 0.03, 1), out);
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
    if (!chosen?.blade || chosen.kind === 'sakura') return null;

    const out = this.detachment;
    out.kind = chosen.kind;
    out.variant = chosen.variant;
    out.scale = chosen.scale;
    out.position.copy(chosen.pos);
    out.velocity.subVectors(chosen.pos, chosen.prev).divideScalar(this.lastDt);
    out.quaternion.copy(chosen.quat);
    out.bend.copy(chosen.blade.shape);
    out.branchZone = chosen.twig.bough.spec.zone;
    out.shade = chosen.blade.shade;
    out.emerges = false;

    chosen.bareFor = 0;
    this.sheetOf(chosen).hide(chosen.blade);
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
   * One petal (rarely a whole blossom) off one of a cluster's flowers. The cluster stays, a little
   * thinner; once it has given all its petals it rests and blooms anew.
   */
  private shedPetalOf(chosen: CanopyLeaf): Readonly<BranchLeafDetachment> {
    const out = this.detachment;
    const { bough } = chosen.twig;
    const whole = Math.random() < POND_CONFIG.foliage.sakuraFalling.blossomFallShare;
    out.kind = whole ? 'sakuraBlossom' : 'sakuraPetal';
    out.variant = whole ? 0 : Math.floor(Math.random() * LOOSE_PETAL_VARIANTS);
    const [smallest, spread] = LEAF_SCALES[out.kind];
    out.scale = (smallest + Math.random() * spread) * looseSize(SEASON_LEAVES.sakura, this.bounds);
    // From its place in the corolla, tip outward and rising with the cup; a whole blossom as it sat there.
    const flower = this.pickFlower(chosen);
    const from = whole ? 0 : BLOOM_RADIUS * SHEDDING.petalFrom * flower.size * chosen.fullness;
    const around = Math.random() * Math.PI * 2;
    out.position
      .set(Math.cos(around) * from, 0.4 * from, Math.sin(around) * from)
      .applyQuaternion(flower.quat)
      .add(flower.pos);
    out.quaternion
      .copy(flower.quat)
      .multiply(this.tmpTurn.setFromAxisAngle(this.tmpA.set(0, 1, 0), Math.atan2(-Math.cos(around), -Math.sin(around))));
    if (!whole) out.quaternion.multiply(this.tmpTurn.setFromAxisAngle(this.tmpA.set(1, 0, 0), SHEDDING.petalRise));
    out.bend.setScalar(LEAF_CURL * LEAF_PLANE_SIZE * (1 + 0.8 * Math.random())).setZ(0);
    const puff = SHEDDING.puff * Math.min(bough.force, 1.5);
    out.velocity.subVectors(chosen.pos, chosen.prev).divideScalar(this.lastDt);
    out.velocity.x += this.windDirX * puff;
    out.velocity.z += this.windDirZ * puff;
    out.branchZone = bough.spec.zone;
    out.shade = flower.shade;
    out.emerges = true;

    chosen.petalsLeft--;
    if (chosen.petalsLeft <= 0) chosen.bareFor = 0;
    chosen.twig.velX -= this.windDirX * SHEDDING.recoil;
    chosen.twig.velZ -= this.windDirZ * SHEDDING.recoil;
    return out;
  }

  private pickFlower({ umbel }: CanopyLeaf): Bloom {
    let picked = umbel!.blooms[0];
    let open = 0;
    for (const bloom of umbel!.blooms) if (bloom.flower && Math.random() * ++open < 1) picked = bloom;
    return picked;
  }

  // --------------------------------------------------------------------------------------------
  // Birds among the blossoms (`BlossomHost`)
  // --------------------------------------------------------------------------------------------

  /** Whether the boughs are in blossom. */
  public get inBloom(): boolean {
    return this.look === LOOKS.sakura;
  }

  /** Whether they have lost their leaves. */
  public get isBare(): boolean {
    return this.look.bare;
  }

  /** Places to sit: blossom clusters in spring, spots on the wood in autumn and winter. */
  public get clusterCount(): number {
    return this.seats.length;
  }

  private get seats(): readonly Perch[] {
    if (this.look === LOOKS.sakura) return this.leaves;
    return this.look.bare || this.look.sprays ? this.perches : NO_SEATS;
  }

  /** On a corner sprig close to the lens: too near the viewer for anyone to sit there. */
  public isSprig(cluster: number): boolean {
    return boughOf(this.seats[cluster].twig).spec.foreground === true;
  }

  /** Spot on the wood `along` (units, toward the twig's tip) from where a cluster grows, and the wood's direction. */
  public woodAt(cluster: number, along: number, out: THREE.Vector3, direction?: THREE.Vector3): THREE.Vector3 {
    const { twig, t } = this.seats[cluster];
    const nodes = twig.live.length / 3;
    const at = THREE.MathUtils.clamp(t + along / twig.length, 0, 1);
    if (direction) this.nodeTangent(twig.live, nodes, at, direction);
    return this.sampleNodes(twig.live, nodes, at, out);
  }

  /** `along` for `woodAt()`, but no farther out than the share `farthest` of the twig: its tip is too thin to sit on. */
  public footing(cluster: number, along: number, farthest: number): number {
    const { twig, t } = this.seats[cluster];
    return (THREE.MathUtils.clamp(t + along / twig.length, 0.06, farthest) - t) * twig.length;
  }

  /**
   * Throat of the flower that grows nearest to a place on a cluster, `x` and `z` from its middle
   * (shares of its size): the same flower for the same place, however it sways. Without blossoms,
   * the bare wood there, where a bud sits.
   */
  public flowerAt(cluster: number, x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    if (!this.inBloom) return this.woodAt(cluster, x * BUD_REACH, out);
    const { umbel, scale, restQuat, pos } = this.leaves[cluster];
    out.set(x, 0, z - STEM_END).multiplyScalar(LEAF_PLANE_SIZE * scale).applyQuaternion(restQuat);
    let throat = pos;
    let nearest = Infinity;
    for (const { flower, offset, pos: live } of umbel!.blooms) {
      const off = flower ? offset.distanceToSquared(out) : Infinity;
      if (off >= nearest) continue;
      nearest = off;
      throat = live;
    }
    return out.copy(throat);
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
    for (const { twig, live } of this.sprigs) {
      if (!twig.bough.spec.foreground) continue;
      const [ax, ay, az] = live;
      const view = pondViewScaleAtY(this.bounds, ay);
      const dist = Math.hypot(ax / view - x, (az - pondFrustumCenterZAtY(this.bounds, ay)) / view - z);
      cover = Math.max(cover, THREE.MathUtils.smoothstep(r + WINTER.sprigLength[1] / view - dist, 0, 0.25));
    }
    return cover;
  }

  /** Something lands on a twig or pushes off it: a kick (units/s) for the twig, `share` of it for its bough. */
  public shakeTwig(cluster: number, x: number, down: number, z: number, share: number): void {
    const { twig } = this.seats[cluster];
    KICK.set(x, down, z);
    twig.giveVel.add(KICK);
    if ('bough' in twig) twig.bough.giveVel.addScaledVector(KICK, share);
  }

  /** Something sits on a twig; asked for again every frame it does. */
  public bearWeight(cluster: number, along: number, weight: number): void {
    const { twig, t } = this.seats[cluster];
    twig.load += weight * Math.sqrt(sag(THREE.MathUtils.clamp(t + along / twig.length, 0, 1)));
    if ('bough' in twig) twig.bough.load += weight * Math.sqrt(sag(twig.s));
  }

  /** Radius of the wood there. */
  public girthAt(cluster: number, along: number): number {
    const { twig, t } = this.seats[cluster];
    return this.woodRadius(twig, THREE.MathUtils.clamp(t + along / twig.length, 0, 1));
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
    this.sprigs.length = 0;
    this.leaves.length = 0;
    this.perches.length = 0;
    const { boughs, count: total, backing } = this.look;
    const rng = createRng(7741);
    const bent = createRng(4409);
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
          stout: this.look.bare && !spec.foreground && WINTER.stoutTwigs.includes(i),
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
          curl: 0,
          tiltX: 0,
          tiltZ: 0,
          give: new THREE.Vector3(),
          giveVel: new THREE.Vector3(),
          load: 0,
        });
      }

      if (this.look.bare) {
        for (const twig of this.twigs.slice(first)) this.budSprigs(twig, between);
        continue;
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
        const quat = new THREE.Quaternion();
        const pos = new THREE.Vector3();
        const blade = kind === 'sakura' ? null : createBlade(pos, quat, bent);
        this.leaves.push({
          twig,
          kind,
          variant,
          scale: 1,
          baseScale: between(...scaleRange(this.look, kind, variant)),
          t: terminal ? 1 : THREE.MathUtils.clamp(1.02 - (k / perTwig) * 0.95 + between(-0.06, 0.06), 0.06, 1),
          whorl: WHORL_NODES[WHORL_ORDER[k % WHORL_ORDER.length]],
          backing: kind !== 'ginkgo' && variant === backing,
          eager: Math.sin(bough.phase * 31 + i * 12.9898) * 0.6 + 0.4 * Math.sin(twig.phase * 17),
          turn: terminal ? between(-0.3, 0.3) : side * between(0.65, 1.45),
          droop: between(0.08, 0.78),
          roll: between(-0.58, 0.58),
          flutterRate: between(0.8, 1.25),
          phase: between(0, 40),
          vaneX: 0,
          vaneZ: 0,
          restQuat: new THREE.Quaternion(),
          quat,
          pos,
          prev: new THREE.Vector3(),
          apart: this.isApart(twig.bough),
          blade,
          umbel: null,
          pieces: blade ? [blade] : [],
          covers: 0,
          bareFor: -1,
          petalsLeft: SHEDDING.petalsPerCluster,
          fullness: 1,
        });
      }
    }
  }

  /** Decides where on a bare twig its sprigs grow: left and right of it in turn, closer toward its tip. */
  private budSprigs(twig: Twig, between: (a: number, b: number) => number): void {
    const [fewest, most] = WINTER.sprigsPerTwig;
    const count = twig.leader ? WINTER.sprigsPerLeader : twig.stout ? WINTER.sprigsPerStout : Math.round(between(fewest - 0.49, most + 0.49));
    const first = between(0, 1) < 0.5 ? 1 : -1;
    for (let i = 0; i < count; i++) {
      const at = (i + 0.5 + between(-0.3, 0.3)) / count;
      this.sprigs.push({
        twig,
        t: THREE.MathUtils.lerp(WINTER.sprigFrom, WINTER.sprigTo, at ** 0.85),
        side: i % 2 === 0 ? first : -first,
        rest: new Float32Array(SPRIG_NODES * 3),
        live: new Float32Array(SPRIG_NODES * 3),
        phase: between(0, 40),
        length: 0.1,
      });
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
    const [portrait, landscape, most] = this.look.reach;
    return Math.min(-2 * edgeX * (this.isPortrait() ? portrait : landscape), most) - this.swayRoom();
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
    const { foregroundScale, gnarl: bend, scale, bare } = this.look;
    const leafLength = bare
      ? WINTER.sprigReach
      : LEAF_PLANE_SIZE * scale[1] * this.leafScale() * (STEM_END + BLADE_HALF);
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
      const roomAcross = this.seenZ(spec.band[1], spec.tipY) - this.seenZ(spec.band[0], spec.tipY);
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
        if (bare) {
          // Bare limbs meander, and turn a little wherever a twig has left them.
          const alongX = (1 - s) * (c.x - a.x) + s * (b.x - c.x);
          const alongZ = (1 - s) * (c.z - a.z) + s * (b.z - c.z);
          const off =
            (Math.min(WINTER.meander * path, WINTER.meanderShare * roomAcross) * Math.sin(s * 7.4 + bough.phase * 2) * Math.sin(s * Math.PI) +
              (WINTER.kinks * 0.24 * path * kink(i, bough.phase)) / (BOUGH_NODES - 1)) /
            Math.max(Math.hypot(alongX, alongZ), 1e-3);
          rest[i * 3] -= alongZ * off;
          rest[i * 3 + 2] += alongX * off;
        }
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
    for (const stout of bare ? [true, false] : [false]) {
      for (const twig of this.twigs) {
        if (twig.leader || twig.stout !== stout) continue;
        this.growTwig(twig, side, lengthOf(twig.bough.spec), between);
        side = -side;
      }
    }
    if (bare) {
      this.growSprigs(between);
      this.findPerches();
      return;
    }

    if (this.look.sprays) this.findPerches();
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
    this.blossoms.length = 0;
    const petals = createRng(6833);
    for (const leaf of this.leaves) {
      const width = LEAF_PLANE_SIZE * leaf.scale;
      if (leaf.blade) {
        leaf.blade.size = width;
        continue;
      }
      a.set(-leaf.pos.x, this.bounds.cameraY, this.bounds.cameraZ - leaf.pos.z).normalize();
      const umbel = growUmbel(leaf.variant, width, leaf.restQuat, a, leaf.backing ? BACKING_HANG : 0, petals);
      leaf.umbel = umbel;
      leaf.pieces = umbel.blooms;
      for (const bloom of umbel.blooms) if (bloom.kind === FOLIAGE_KIND.blossom) this.blossoms.push(bloom);
    }
  }

  /** How long the end of a limb is that its leader makes up. */
  private leaderLength({ spec, phase }: Bough): number {
    const [shortest, longest] = CFG.leaderLength;
    return (
      (THREE.MathUtils.lerp(shortest, longest, 0.5 + 0.5 * Math.sin(phase * 3)) *
        (spec.foreground ? CFG.foregroundLeaderShare : 1) *
        this.look.leaderStretch *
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
          this.look.twigStretch *
          (spec.spurred ? SPUR_LENGTH : twig.stout ? WINTER.stoutStretch : 1) *
          pondViewScaleAtY(bounds, a.y)) /
        pondViewScaleAtY(bounds, CFG.heightMin);
    const fork = between(...this.look.fork);
    // A side twig sinks a little under its foliage; a leader leaves the bough at the bough's own slope.
    const drop = between(0.01, 0.09);
    const lift = leader ? slope * length : 0;

    this.findRoom(
      {
        nodes: TWIG_NODES,
        side: leader ? 0 : side,
        heading,
        fork,
        length,
        lift,
        drop,
        crooked: leader ? 0.5 * CFG.twigCrook : CFG.twigCrook,
        kinks: this.look.bare ? WINTER.kinks : 0,
        supple: !this.look.bare ? 1 : spec.foreground ? WINTER.foregroundSupple : WINTER.twigSupple,
        phase: twig.phase,
      },
      spec,
      a,
      hang,
      rest,
      (grown) => this.crowding(twig, a, grown),
    );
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

  /**
   * Tries the ways a shoot could grow from its foot at `a` and writes the one with the most room to
   * `rest`. It is crooked in its own way, no two alike, and leaves its wood without a kink.
   */
  private findRoom(
    { nodes, side, heading, fork, length, lift, drop, crooked, kinks, supple, phase }: Shoot,
    spec: BoughSpec,
    a: THREE.Vector3,
    hang: number,
    rest: Float32Array,
    crowding: (grown: Float32Array) => number,
  ): void {
    const leader = side === 0;
    const wiggle = (t: number): number =>
      crooked * (Math.sin(t * 5.2 + phase) - Math.sin(phase));

    const step = 1 / (nodes - 1);
    let best = -Infinity;
    const grown = this.tmpNodes.subarray(0, nodes * 3);
    for (const forkShare of leader ? FORK_TRIES.slice(0, 1) : FORK_TRIES) {
      for (const lengthShare of LENGTH_TRIES) {
        for (const curl of CURL_TRIES) {
          for (const way of leader ? [1] : [side, -side]) {
            const off = leader ? 0 : way * fork * forkShare;
            const bend = way * curl * supple;
            const reach = length * lengthShare;
            let score = -0.3 * (1 - lengthShare) - 0.1 * Math.abs(1 - forkShare) - 0.06 * Math.abs(curl);
            // Sides alternate unless there is clearly more room on the other one.
            if (way !== side && !leader) score -= 0.1;
            let x = 0;
            let z = 0;
            // Everything from here on only costs: a way that has fallen behind cannot win any more.
            for (let i = 1; i < nodes && score > best; i++) {
              const t = i * step;
              const angle = heading + off + bend * (t - step / 2) + wiggle(t - step / 2) + kinks * kink(i, phase);
              x += Math.cos(angle) * reach * step;
              z += Math.sin(angle) * reach * step;
              const y = lift * lengthShare * t - drop * t * t;
              grown[i * 3] = x;
              grown[i * 3 + 1] = y;
              grown[i * 3 + 2] = z;
              score -= this.lackOfRoom(spec, a.x + x, a.y + y, a.z + z, hang);
            }
            if (score > best) score -= crowding(grown);
            if (score <= best) continue;
            best = score;
            rest.set(grown);
          }
        }
      }
    }
  }

  /**
   * The finest shoots of the bare trees grow like the twigs before them: out of resting wood, the way
   * that has the most room within the reach, clear of the wood that is there already.
   */
  private growSprigs(between: (a: number, b: number) => number): void {
    const { tmpA: foot, tmpB: b, tmpC: p, bounds } = this;
    // Where wood of each layer (over the water, close to the lens) is seen on the water: x and z.
    const taken: readonly [number[], number[]] = [[], []];
    const layerOf = (twig: Twig): number[] => taken[twig.bough.spec.foreground ? 1 : 0];
    const seen = (x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 => {
      const view = pondViewScaleAtY(bounds, y);
      return out.set(x / view, 0, (z - pondFrustumCenterZAtY(bounds, y)) / view);
    };
    for (const twig of this.twigs) {
      this.sampleNodes(twig.bough.rest, BOUGH_NODES, twig.s, foot);
      for (let i = 2; i < TWIG_NODES; i += 1) {
        seen(foot.x + twig.rest[i * 3], foot.y + twig.rest[i * 3 + 1], foot.z + twig.rest[i * 3 + 2], p);
        layerOf(twig).push(p.x, p.z);
      }
    }
    for (const sprig of this.sprigs) {
      const { twig, t, rest } = sprig;
      const { spec } = twig.bough;
      const others = layerOf(twig);
      this.nodeTangent(twig.rest, TWIG_NODES, t, b);
      const heading = Math.atan2(b.z, b.x);
      this.sampleNodes(twig.bough.rest, BOUGH_NODES, twig.s, foot).add(this.sampleNodes(twig.rest, TWIG_NODES, t, b));
      // Shorter toward the tip of the twig, like the twig itself. No longer to look at close to the lens.
      const length = (between(...WINTER.sprigLength) * (1.15 - 0.4 * t) * pondViewScaleAtY(bounds, foot.y)) /
        pondViewScaleAtY(bounds, CFG.heightMin);
      this.findRoom(
        {
          nodes: SPRIG_NODES,
          side: sprig.side,
          heading,
          fork: between(...WINTER.sprigFork),
          length,
          // Reaches for the light, then bows a little under its own weight.
          lift: between(0, 0.3) * length,
          drop: between(0.05, 0.3) * length,
          crooked: WINTER.sprigCrook,
          kinks: WINTER.kinks,
          supple: spec.foreground ? WINTER.foregroundSupple : WINTER.sprigSupple,
          phase: sprig.phase,
        },
        spec,
        foot,
        0,
        rest,
        (grown) => {
          let crowded = 0;
          for (let i = 2; i < SPRIG_NODES; i++) {
            seen(foot.x + grown[i * 3], foot.y + grown[i * 3 + 1], foot.z + grown[i * 3 + 2], p);
            for (let k = 0; k < others.length; k += 2) {
              const near = WINTER.sprigRoom - Math.hypot(others[k] - p.x, others[k + 1] - p.z);
              if (near > 0) crowded += near;
            }
          }
          return crowded;
        },
      );
      for (let i = 1; i < SPRIG_NODES; i++) {
        seen(foot.x + rest[i * 3], foot.y + rest[i * 3 + 1], foot.z + rest[i * 3 + 2], p);
        others.push(p.x, p.z);
      }
      const last = (SPRIG_NODES - 1) * 3;
      sprig.length = Math.max(Math.hypot(rest[last], rest[last + 1], rest[last + 2]), 0.02);
    }
  }

  /** Marks where a bird can hold on to the bare boughs: firm wood, evenly spaced, none close to the lens. */
  private findPerches(): void {
    this.perches.length = 0;
    const woods: readonly (Twig | Bough)[] = [...this.boughs, ...this.twigs];
    for (const twig of woods) {
      if (boughOf(twig).spec.foreground) continue;
      const count = Math.floor(twig.length / WINTER.perchApart);
      for (let i = 1; i <= count; i++) {
        const t = i / (count + 1);
        if (this.woodRadius(twig, t) >= (this.look.bare ? WINTER.perchRadius : CFG.sprays.perchRadius)) this.perches.push({ twig, t });
      }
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
    const { backingInside, limbsShow, sprays, room: roomShare } = this.look;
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
          // Maple leaves stand in pairs, opposite each other, from a little way up the twig on.
          if (sprays) {
            const pairs = CFG.sprays.pairs;
            t = CFG.sprays.from + (1 - CFG.sprays.from) * ((Math.floor(t * pairs) + 0.5 + 0.3 * (rng() - 0.5)) / pairs);
          }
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
      if (sprays) this.colourByPlace(leaf);
    });
  }

  /**
   * Maples redden from the outside in: crimson where the sun reaches the leaf, then orange and gold, and
   * a last green deep inside by the bank.
   */
  private colourByPlace(leaf: CanopyLeaf): void {
    if (leaf.kind !== 'momiji' || leaf.backing || !leaf.blade) return;
    const { spec } = leaf.twig.bough;
    const edge = this.leftEdge(0, leaf.pos.z);
    const out = THREE.MathUtils.clamp((leaf.pos.x - edge) / this.boughReach(spec, edge), 0, 1);
    const { outward, along, eager, steps, paintings } = CFG.sprays.turning;
    const red = outward * out + along * leaf.t + eager * leaf.eager;
    let k = 0;
    while (k < steps.length && red > steps[k]) k++;
    const layer = leaf.blade.layer - leaf.variant;
    leaf.variant = paintings[k];
    leaf.blade.layer = layer + leaf.variant;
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

  /** What lies farther from the viewer draws first; what lies below others gets less light. */
  private sortLeaves(): void {
    const { bounds, look } = this;
    const { cameraY, cameraZ } = bounds;
    // Where each leaf or cluster appears on the water, and how large.
    const seen = this.leaves.map(({ pos, scale }) => {
      const view = pondViewScaleAtY(bounds, pos.y);
      return {
        x: pos.x / view,
        y: pos.y,
        z: (pos.z - pondFrustumCenterZAtY(bounds, pos.y)) / view,
        reach: (LEAF_PLANE_SIZE * scale * 0.3) / view,
      };
    });
    this.leaves.forEach((leaf, i) => {
      const own = seen[i];
      leaf.covers = 0;
      for (const { x, y, z, reach } of seen) {
        if (y < own.y) leaf.covers += Math.max(1 - Math.hypot(x - own.x, z - own.z) / (reach + own.reach), 0);
      }
    });

    const order = this.leaves
      .flatMap((leaf) => leaf.pieces.map((piece) => ({
        leaf,
        piece,
        // Spurs belong to the wood, and all wood is drawn before the foliage.
        away: piece.kind === FOLIAGE_KIND.spur
          ? 1e3
          : Math.hypot(piece.pos.x, piece.pos.y - cameraY, piece.pos.z - cameraZ),
        // How far it throws its shade: a leaf's painting is mostly gaps, a blossom is round and full.
        reach: piece.size * (leaf.umbel ? BLOOM_RADIUS * 1.15 : 0.3),
      })))
      .sort((p, q) => q.away - p.away);
    const deepest = look.shadeMax;
    let onBoughs = 0;
    let onSprigs = 0;
    for (const { leaf, piece, reach } of order) {
      piece.slot = leaf.apart ? onSprigs++ : onBoughs++;
      const { x, y, z } = piece.pos;
      let above = 0;
      let sideX = 0;
      let sideZ = 0;
      for (const { piece: other, reach: far } of order) {
        if (other.pos.y <= y || other === piece || other.size === 0) continue;
        const dx = other.pos.x - x;
        const dz = other.pos.z - z;
        const lies = 1 - Math.hypot(dx, dz) / (reach + far);
        if (lies <= 0) continue;
        above += lies;
        sideX += lies * dx;
        sideZ += lies * dz;
      }
      if (leaf.umbel) {
        // Blossoms are darker where another lies over them, not all over.
        above *= BLOOMS.shade;
        const dark = deepest * (1 - Math.exp(-0.75 * above));
        const side = this.tmpA.set(sideX, 0, sideZ);
        if (side.lengthSq() > 0) side.setLength(dark * BLOOMS.shadeSide).applyQuaternion(this.tmpQuat.copy(piece.quat).invert());
        piece.underX = side.x;
        piece.underZ = side.z;
        piece.shade = 1 - dark;
      } else {
        const dark = deepest * (1 - Math.exp(-0.75 * above));
        piece.shade = 1 - dark;
        if (look.sprays) {
          // It loses that light on the side where others lie over it.
          const side = this.tmpA.set(sideX, 0, sideZ);
          if (side.lengthSq() > 0) side.setLength(dark * CFG.sprays.shadeSide).applyQuaternion(this.tmpQuat.copy(piece.quat).invert());
          piece.underX = side.x;
          piece.underZ = side.z;
        }
      }
      this.sheetOf(leaf).setLook(piece);
    }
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
      twig.curl = curl;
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
    for (const sprig of this.sprigs) this.poseSprig(sprig, room);

    const { bounds, umbelWind, windDirX, windDirZ } = this;
    const steady = CFG.steadyWindShare * this.breeze;
    umbelWind.steady = steady;
    umbelWind.dirX = windDirX;
    umbelWind.dirZ = windDirZ;
    umbelWind.time = this.time;
    for (const leaf of this.leaves) {
      const { twig, umbel, pos, quat } = leaf;
      this.sampleNodes(twig.live, TWIG_NODES, leaf.t, pos);
      // Eddies drift over the canopy, so ripples of movement run through the leaves downwind.
      const t = this.eddyTime - this.windDelay(pos.x, pos.z) + leaf.phase * 0.03;
      const wind = twig.bough.force * Math.max(1 + 0.6 * wander(t * 1.15, 6), 0);
      const gusty = THREE.MathUtils.smoothstep(wind, CFG.leafFlutterFrom, CFG.leafFlutterFull);
      // A cluster goes with the wind only a little: its blossoms do, each on its own stalk.
      const share = umbel ? BLOOMS.together : 1;
      const swing = THREE.MathUtils.clamp((wind - steady) * CFG.leafSwingGain * share, -0.2, CFG.leafSwingMax);
      // Like a weather vane, the blade turns toward where the wind blows.
      const across = leaf.vaneZ * windDirX - leaf.vaneX * windDirZ;
      const turn = share * (
        (wind - steady) * CFG.leafTurnGain * across +
        wind * CFG.leafSwayGain * wander(t * 0.9 + leaf.phase, 7)
      );
      // Hangs from its stem: the wind carries the blade along, and gusts make it tremble.
      quat
        .setFromAxisAngle(a.set(-windDirZ, 0, windDirX), swing)
        .multiply(this.tmpTurn.setFromAxisAngle(a.set(0, 1, 0), turn - twig.yaw));
      if (twig.give.y !== 0 || twig.bough.give.y !== 0) this.tipOver(leaf);
      if (umbel) {
        umbelWind.force = wind;
        umbelWind.eddies = t;
        umbelWind.gusty = gusty;
        swayUmbel(umbel, pos, quat, leaf.fullness, umbelWind, bounds);
        quat.multiply(leaf.restQuat);
      } else {
        const flutter = CFG.leafFlutterAmp * gusty;
        this.tmpEuler.set(
          flutter * 0.4 * wander(this.time * 4.3 * leaf.flutterRate + leaf.phase, 8),
          0,
          wind * CFG.leafSwayGain * 0.45 * wander(t * 1.1 + leaf.phase * 1.7, 9) +
            flutter * wander(this.time * 6.1 * leaf.flutterRate + leaf.phase * 2.3, 10),
        );
        quat.multiply(leaf.restQuat).multiply(this.tmpQuat.setFromEuler(this.tmpEuler));
        keepFacing(quat, pos, bounds, CFG.softFacing);
      }
      if (leaf.backing) {
        // Straight away from the viewer, or its stem would be seen beside the twig.
        const { cameraY, cameraZ } = bounds;
        const way = BACKING_HANG / (cameraY - pos.y);
        pos.set(pos.x * (1 + way), pos.y - BACKING_HANG, pos.z + (pos.z - cameraZ) * way);
      }
      a.set(0, 0, -STEM_END * LEAF_PLANE_SIZE * leaf.scale * growth(leaf)).applyQuaternion(quat);
      pos.add(a);
    }
  }

  /** A sprig goes along with its twig (bent by the wind, tilted under a bird) and trembles a little by itself. */
  private poseSprig({ twig, t, rest, live, phase }: Sprig, room: number): void {
    const { tmpA: foot, tmpB: b } = this;
    const { bough, give } = twig;
    this.sampleNodes(twig.live, TWIG_NODES, t, foot);
    const restX = this.sampleNodes(bough.rest, BOUGH_NODES, twig.s, b).x + this.sampleNodes(twig.rest, TWIG_NODES, t, b).x;
    // What is left of the room before the reach limit: the twig has used up some of it.
    const left = Math.max(room - (foot.x - restX), 0);
    const tip = (TWIG_NODES - 1) * 3;
    const chord = Math.max(Math.hypot(twig.rest[tip], twig.rest[tip + 2]), 1e-3);
    const steep = (give.y * sagSlope(t)) / twig.length;
    const tiltX = (twig.rest[tip] / chord) * steep + twig.tiltX;
    const tiltZ = (twig.rest[tip + 2] / chord) * steep + twig.tiltZ;
    const turned = twig.yaw + twig.curl * t;
    const flex = WINTER.sprigFlex * bough.force * wander(this.eddyTime * 1.7 + phase, 11);
    for (let i = 0; i < SPRIG_NODES; i++) {
      const at = i * 3;
      const angle = turned + (flex * i) / (SPRIG_NODES - 1);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const x = rest[at] * cos - rest[at + 2] * sin - rest[at];
      live[at] = foot.x + rest[at] + (x > 0 ? easeInward(x, left) : x);
      live[at + 1] = foot.y + rest[at + 1] - rest[at] * tiltX - rest[at + 2] * tiltZ;
      live[at + 2] = foot.z + rest[at] * sin + rest[at + 2] * cos;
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

  private sheetOf({ apart }: CanopyLeaf): FoliageSheet {
    return (apart ? this.sprigSheet : this.boughSheet)!;
  }

  private writeInstances(): void {
    const { boughSheet, sprigSheet, tmpA: a, tmpMatrix: m, tmpScale: size } = this;
    for (const leaf of this.leaves) {
      const sheet = this.sheetOf(leaf);
      const grown = growth(leaf);
      for (const piece of leaf.pieces) sheet.setPose(piece, grown, this.bounds);
    }
    boughSheet?.flush();
    if (sprigSheet !== boughSheet) sprigSheet?.flush();

    let vertex = 0;
    for (const bough of this.boughs) vertex = this.writeRibbon(bough.limb, LIMB_NODES, vertex);
    for (const twig of this.twigs) {
      if (!twig.leader) vertex = this.writeRibbon(twig.live, TWIG_NODES, vertex);
    }
    for (const sprig of this.sprigs) vertex = this.writeRibbon(sprig.live, SPRIG_NODES, vertex);
    this.woodPosition.needsUpdate = true;
    this.woodSide.needsUpdate = true;

    if (!this.shadowMesh.visible) return;
    const { bedDepth: bed, cameraY, cameraZ } = this.bounds;
    const [slantX, slantZ] = POND_CONFIG.koi.shadowSlant;
    const { shadowThrow } = this.look;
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
        a.x * follow + (this.shadowOffsetX * shadowThrow + slantX) * reach,
        -bed + 0.11,
        cameraZ + (a.z - cameraZ) * follow + (this.shadowOffsetZ * shadowThrow + slantZ) * reach,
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
    const snow = this.woodSnow?.array;
    for (let i = 0; i < count; i++) {
      const p = Math.max(i - 1, 0) * 3;
      const q = Math.min(i + 1, count - 1) * 3;
      const x = live[i * 3];
      const y = live[i * 3 + 1];
      const z = live[i * 3 + 2];
      tangent.set(live[q] - live[p], live[q + 1] - live[p + 1], live[q + 2] - live[p + 2]);
      side.set(-x, cameraY - y, cameraZ - z).cross(tangent).normalize();
      const drift = snow ? snow[vertex * 2] * WINTER.snowRoom : 0;
      for (let edge = -1; edge <= 1; edge += 2) {
        const half = (strand[vertex * 4 + 2] * WOOD_ROUGH + strand[vertex * 4 + 3] + drift) * edge;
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
    const { wood, bare } = this.look;
    const thick = this.woodScale();
    // Under snow the limb is drawn over the feet of its twigs: they need not fade in beside it.
    const hidden = bare ? 0.5 : -0.35;
    let vertex = 0;
    let own = 0;
    const write = (along: number, length: number, out: number, radius: number, y: number, z: number): void => {
      const blur = lensBlurAt(this.bounds, y, z);
      for (let edge = -1; edge <= 1; edge += 2) {
        this.woodStrand.setXYZW(vertex, edge, along, radius, blur);
        this.woodEnds.setXYZ(vertex, length - along, out, own);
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
        write(along, limbLength, 1, thick * limbRadius(bough, along, wood), limbRest[i * 3 + 1], limbRest[i * 3 + 2]);
      }
      own += 1.37;
    }
    for (const twig of this.twigs) {
      const { bough, rest, length } = twig;
      if (twig.leader) continue;
      this.sampleNodes(bough.rest, BOUGH_NODES, twig.s, base);
      const limb = thick * limbRadius(bough, twig.s * bough.length, wood);
      for (let i = 0; i < TWIG_NODES; i++) {
        const t = i / (TWIG_NODES - 1);
        // It comes out of the limb's side in a collar, and is not to be seen inside the limb.
        const out = (t * length) / limb + hidden;
        const collar = 1 + 0.45 * Math.exp(-((t * length) / (1.6 * limb)));
        write(t * length, length, out, collar * this.twigRadius(twig, t), base.y + rest[i * 3 + 1], base.z + rest[i * 3 + 2]);
      }
      own += 0.73;
    }
    for (const { twig, t, rest, length } of this.sprigs) {
      this.sampleNodes(twig.bough.rest, BOUGH_NODES, twig.s, base).add(this.sampleNodes(twig.rest, TWIG_NODES, t, this.tmpB));
      const parent = this.twigRadius(twig, t);
      const foot = Math.max(parent * WINTER.sprigThickness, thick * wood.tip);
      for (let i = 0; i < SPRIG_NODES; i++) {
        const s = i / (SPRIG_NODES - 1);
        write(s * length, length, (s * length) / parent + hidden, THREE.MathUtils.lerp(foot, thick * wood.tip, s ** 0.8), base.y + rest[i * 3 + 1], base.z + rest[i * 3 + 2]);
      }
      own += 0.31;
    }
    this.woodStrand.needsUpdate = true;
    this.woodEnds.needsUpdate = true;
    if (bare) this.writeSnow();
  }

  /**
   * How much snow the wood carries: more on thick limbs and in forks, ever more broken toward the thin
   * tips, and none where it goes down steeply. Same order as `writeStrandAttributes()`.
   */
  private writeSnow(): void {
    const snow = this.woodSnow!;
    const [holds, slides] = WINTER.snowSlope;
    const [closed, broken] = WINTER.snowCover;
    let vertex = 0;
    const cover = (rest: Float32Array, count: number, forks: (i: number) => number): void => {
      for (let i = 0; i < count; i++) {
        const p = Math.max(i - 1, 0) * 3;
        const q = Math.min(i + 1, count - 1) * 3;
        const run = Math.max(Math.hypot(rest[q] - rest[p], rest[q + 2] - rest[p + 2]), 1e-4);
        const flat = 1 - THREE.MathUtils.smoothstep(Math.abs(rest[q + 1] - rest[p + 1]) / run, holds, slides);
        const radius = this.woodStrand.getZ(vertex);
        // The bud at the tip stays bare.
        const height = i === count - 1
          ? 0
          : (WINTER.snowBase + WINTER.snowPerRadius * radius) * flat * (1 + WINTER.snowInForks * Math.min(forks(i), 1)) *
            THREE.MathUtils.smoothstep(radius, ...WINTER.snowHolds);
        const whole = THREE.MathUtils.lerp(broken, closed, THREE.MathUtils.smoothstep(radius, 0.003, 0.016));
        for (let edge = 0; edge < 2; edge++) snow.setXY(vertex++, height, whole);
      }
    };
    const near = (distance: number): number => Math.exp(-((distance / 0.05) ** 2));
    for (const bough of this.boughs) {
      const forks = this.twigs.filter((twig) => twig.bough === bough && !twig.leader).map(({ s }) => s * (BOUGH_NODES - 1));
      const step = bough.length / (BOUGH_NODES - 1);
      cover(bough.limbRest, LIMB_NODES, (i) => forks.reduce((sum, at) => sum + near((i - at) * step), 0));
    }
    for (const twig of this.twigs) {
      if (!twig.leader) cover(twig.rest, TWIG_NODES, (i) => near((i * twig.length) / (TWIG_NODES - 1)));
    }
    for (const { rest, length } of this.sprigs) cover(rest, SPRIG_NODES, (i) => near((i * length) / (SPRIG_NODES - 1)));
    snow.needsUpdate = true;
  }

  private woodRadius(twig: Twig | Bough, t: number): number {
    return 'bough' in twig ? this.twigRadius(twig, t) : this.woodScale() * limbRadius(twig, t * twig.length, this.look.wood);
  }

  /** Radius of a twig at `t` (0 its foot .. 1 its tip). */
  private twigRadius({ leader, stout, bough, s, length, radius }: Twig, t: number): number {
    const { wood } = this.look;
    const scale = this.woodScale();
    if (leader) return scale * limbRadius(bough, bough.length + t * length, wood);
    // Thicker where it leaves a thick part of the limb, but never as thick as the limb itself.
    const limb = limbRadius(bough, s * bough.length, wood);
    const foot = stout
      ? limb * WINTER.stoutThickness
      : THREE.MathUtils.clamp(limb * wood.twig, Math.min(radius, limb * 0.8), wood.twigMax);
    return scale * THREE.MathUtils.lerp(foot, wood.tip, t ** wood.taper) * pointed(t);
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

/** Which way bare wood turns at a node, and how much of its most (-1 .. 1): there and back, never evenly. */
const kink = (node: number, phase: number): number =>
  (node % 2 === 0 ? 1 : -1) * (0.3 + 0.7 * Math.abs(Math.sin(phase * 7.1 + node * 2.3)));

const boughOf = (twig: Twig | Bough): Bough => ('bough' in twig ? twig.bough : twig);

/** Length of a curve from `a` to `b` bent toward `c` (quadratic Bézier). */
function pathLength(a: THREE.Vector3, c: THREE.Vector3, b: THREE.Vector3): number {
  // Mean of its chord and its control polygon: within a few percent for limbs this gently bent.
  return (a.distanceTo(b) + a.distanceTo(c) + c.distanceTo(b)) / 2;
}

/** Radius of a limb this far from its root: it tapers evenly to the tip of its leader. */
function limbRadius(bough: Bough, along: number, wood: WoodLook): number {
  const t = along / bough.limbLength;
  return THREE.MathUtils.lerp(bough.spec.radius * wood.limb, wood.tip, t ** 0.85) * pointed(t);
}

/** Wood thins out once more just before its tip. */
function pointed(t: number): number {
  return 1 - 0.45 * THREE.MathUtils.smoothstep(t, 0.84, 1);
}

/** An autumn leaf: it moves with the canopy leaf that owns `pos` and `quat`, and its stem is painted. */
function createBlade(pos: THREE.Vector3, quat: THREE.Quaternion, rng: () => number): FoliagePiece {
  const between = ([least, most]: readonly [number, number]): number => least + (most - least) * rng();
  return {
    kind: FOLIAGE_KIND.sheet,
    layer: 0,
    size: 1,
    shape: new THREE.Vector4(between(CFG.bendAcross), between(CFG.bendAlong), between(CFG.bendTwist), 0.5),
    neckY: 0,
    neckZ: 0,
    stalk: 0,
    pos,
    quat,
    foot: pos,
    bent: pos,
    slot: 0,
    shade: 1,
    underX: 0,
    underZ: 0,
  };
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
