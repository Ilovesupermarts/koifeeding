import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { BlossomHost, FloatingPad, PadHost } from '../fauna/faunaWorld';
import type { PondHabitat } from '../pond/PondHabitat';
import type { IceSpot, ShoreIce } from '../pond/ShoreIce';
import type { UnderwaterCurrent } from '../pond/UnderwaterCurrent';
import type {
  AtmosphereState,
  FountainDisturbance,
  PondBounds,
  PondSeason,
  ShorelineCollider,
} from '../types/pond';
import { createPaintedTexture } from '../utils/paintedTexture';
import { pondHalfWidthAtZ, pondXZFromNorm } from '../utils/pondFrustum';
import type { OverheadLightUniforms } from '../utils/overheadLightGlsl';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import {
  FallingLeaves,
  LEAF_CURL,
  LEAF_PLANE_SIZE,
  type FallingLeafHost,
  type LeafLanding,
  type LeafPaintings,
} from './FallingLeaves';
import { createRng } from '../pond/rockGeometry';
import { LeafDrifts } from './LeafDrifts';
import { LeafLitter, type LitterFountain } from './LeafLitter';
import { FLOATING_SHADOW, LeafShadows } from './LeafShadows';
import {
  createLooseLeafTexture,
  paintGinkgoLeafCanvas,
  paintMomijiLeafCanvas,
  patchFloatingLeaf,
  type LoosePaintings,
} from './leafTexture';
import { noteRib } from './leafRibs';
import { LeafWetness, type WetCanvases } from './leafWetness';
import { LilyPadDrift, type LilyPadBody, type LilyPadHost } from './lilyPadDrift';
import { LilyPadPools } from './lilyPadPools';
import { OverhangingBranches, type BranchLeafDetachment, type CanopyCanvases } from './OverhangingBranches';
import { paintSakuraBloomCanvases, paintSakuraClusterCanvases, paintSakuraLooseCanvases } from './sakuraTexture';
import {
  LEAF_SCALES,
  looseSize,
  MOST_AIRBORNE,
  MOST_FLOATING,
  MOST_SUNKEN,
  SEASON_LEAVES,
  type LeafKind,
  type SeasonLeaves,
} from './seasonLeaves';
import { SinkingLeaves, type LeafPose, type SunkenLeaf } from './SinkingLeaves';
import { surfaceFlowAt, type SurfaceFlow } from './surfaceFlow';

interface LocalCircle {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

interface WorldCircle {
  x: number;
  z: number;
  r: number;
}

/**
 * Unscaled local-space sub-circles fitting strictly inside the painted golden ginkgo fan blade
 * on the 0.46×0.46 plane (canvas top -> -z, canvas bottom -> +z). Prevents invisible-gap repulsion.
 */
const GINKGO_SHAPE: readonly LocalCircle[] = [
  { x: 0.0, z: 0.058, r: 0.022 }, // Fan base near petiole
  { x: 0.0, z: -0.002, r: 0.046 }, // Middle of the fan
  { x: -0.050, z: -0.058, r: 0.038 }, // Left half, up to the rim
  { x: 0.050, z: -0.058, r: 0.038 }, // Right half, up to the rim
  { x: -0.090, z: -0.030, r: 0.029 }, // Left corner
  { x: 0.090, z: -0.030, r: 0.029 }, // Right corner
];

/**
 * Unscaled local-space sub-circles fitting strictly inside the painted 7-lobed Japanese maple (momiji)
 * leaf contour on the 0.46×0.46 plane so leaves only interact when actual lobes make physical contact.
 */
const MOMIJI_SHAPE: readonly LocalCircle[] = [
  { x: 0.0, z: 0.036, r: 0.03 }, // Where the lobes meet
  { x: 0.0, z: -0.044, r: 0.027 }, // Centre lobe belly
  { x: 0.0, z: -0.098, r: 0.020 }, // Centre lobe middle
  { x: 0.0, z: -0.139, r: 0.009 }, // Centre lobe tip
  { x: -0.051, z: -0.019, r: 0.025 }, // Upper lobe belly, left
  { x: 0.051, z: -0.019, r: 0.025 }, // Upper lobe belly, right
  { x: -0.083, z: -0.057, r: 0.019 }, // Upper lobe middle, left
  { x: 0.083, z: -0.057, r: 0.019 }, // Upper lobe middle, right
  { x: -0.065, z: 0.029, r: 0.021 }, // Middle lobe belly, left
  { x: 0.065, z: 0.029, r: 0.021 }, // Middle lobe belly, right
  { x: -0.104, z: 0.019, r: 0.016 }, // Middle lobe middle, left
  { x: 0.104, z: 0.019, r: 0.016 }, // Middle lobe middle, right
  { x: -0.043, z: 0.065, r: 0.014 }, // Lower lobe belly, left
  { x: 0.043, z: 0.065, r: 0.014 }, // Lower lobe belly, right
];

/** The same for one cherry petal: claw at +z, two rounded shoulders at -z. */
const SAKURA_PETAL_SHAPE: readonly LocalCircle[] = [
  { x: 0.0, z: 0.078, r: 0.046 }, // Foot
  { x: 0.0, z: -0.01, r: 0.09 }, // Middle
  { x: -0.037, z: -0.085, r: 0.053 }, // Left shoulder, beside the notch
  { x: 0.037, z: -0.085, r: 0.053 }, // Right shoulder
];

/** The same for a whole cherry blossom, face up. */
const SAKURA_BLOSSOM_SHAPE: readonly LocalCircle[] = [
  { x: 0, z: 0, r: 0.105 }, // Heart
  { x: 0.118, z: 0.061, r: 0.07 }, // Its five petals
  { x: 0.095, z: -0.094, r: 0.07 },
  { x: -0.06, z: -0.119, r: 0.07 },
  { x: -0.132, z: 0.02, r: 0.07 },
  { x: -0.022, z: 0.132, r: 0.07 },
];

function computeShapeBoundRadius(shape: readonly LocalCircle[]): number {
  let maxR = 0;
  for (let i = 0; i < shape.length; i++) {
    const c = shape[i];
    const d = Math.hypot(c.x, c.z) + c.r;
    if (d > maxR) maxR = d;
  }
  return maxR;
}

const LEAF_SHAPES: Readonly<Record<LeafKind, readonly LocalCircle[]>> = {
  ginkgo: GINKGO_SHAPE,
  momiji: MOMIJI_SHAPE,
  sakuraPetal: SAKURA_PETAL_SHAPE,
  sakuraBlossom: SAKURA_BLOSSOM_SHAPE,
};

const BOUND_RADII: Readonly<Record<LeafKind, number>> = {
  ginkgo: computeShapeBoundRadius(GINKGO_SHAPE),
  momiji: computeShapeBoundRadius(MOMIJI_SHAPE),
  sakuraPetal: computeShapeBoundRadius(SAKURA_PETAL_SHAPE),
  sakuraBlossom: computeShapeBoundRadius(SAKURA_BLOSSOM_SHAPE),
};

/** One painting of a lily pad: colours from its middle to its rim, and the seed of its blotches. */
interface PadPainting {
  readonly gradient: readonly [string, string, string, string];
  readonly margin: string;
  readonly mottle: string;
  /** Aged blotches toward the rim. */
  readonly bronze?: string;
  /** Colour of the veins (r, g, b), if not the usual pale green. */
  readonly veins?: string;
  /** Dead brown patches eating in from the rim. */
  readonly decay?: number;
  readonly seed: number;
}

/** The pads that take turns over the pond in each season. */
const PAD_PAINTINGS: Readonly<Record<PondSeason, readonly PadPainting[]>> = {
  autumn: [
    {
      // Beginning to turn: olive, yellow towards the rim.
      gradient: ['#7f9a52', '#7f9544', '#a89a3c', '#9a6a2c'],
      margin: 'rgba(122, 62, 26, 0.5)',
      mottle: 'rgba(206, 178, 70, 0.2)',
      bronze: 'rgba(128, 78, 40, 0.34)',
      veins: '214, 202, 122',
      decay: 2,
      seed: 313,
    },
    {
      // Yellow all over, with brown blotches.
      gradient: ['#b9a748', '#d2ae42', '#cf9a35', '#8f5a28'],
      margin: 'rgba(104, 52, 24, 0.6)',
      mottle: 'rgba(238, 206, 96, 0.22)',
      bronze: 'rgba(134, 72, 30, 0.4)',
      veins: '246, 224, 150',
      decay: 4,
      seed: 771,
    },
    {
      // Still green, a little bronzed.
      gradient: ['#84a35c', '#658745', '#5a7038', '#7c6030'],
      margin: 'rgba(112, 66, 32, 0.46)',
      mottle: 'rgba(146, 184, 92, 0.16)',
      bronze: 'rgba(140, 92, 42, 0.3)',
      seed: 1201,
    },
    {
      // Nearly gone: russet, torn at the rim.
      gradient: ['#8a8040', '#9a7434', '#8a5226', '#5c3620'],
      margin: 'rgba(60, 32, 18, 0.66)',
      mottle: 'rgba(186, 130, 58, 0.2)',
      bronze: 'rgba(92, 48, 24, 0.44)',
      veins: '206, 168, 104',
      decay: 7,
      seed: 2777,
    },
  ],
  sakura: [
    {
      // Fresh spring green.
      gradient: ['#92bc68', '#699648', '#497434', '#507d38'],
      margin: 'rgba(74, 112, 46, 0.30)',
      mottle: 'rgba(158, 204, 98, 0.18)',
      seed: 313,
    },
    {
      // Tender, just unrolled: lighter and yellower.
      gradient: ['#a4ca74', '#7ba751', '#56843a', '#5f8c40'],
      margin: 'rgba(92, 126, 50, 0.30)',
      mottle: 'rgba(186, 220, 116, 0.18)',
      seed: 1187,
    },
  ],
  winter: [
    {
      // Last of the year: leathery, dark olive, russet along the rim.
      gradient: ['#4c5232', '#3f4629', '#3b3b24', '#423420'],
      margin: 'rgba(72, 50, 28, 0.55)',
      mottle: 'rgba(110, 106, 66, 0.16)',
      bronze: 'rgba(60, 52, 30, 0.3)',
      seed: 2029,
    },
    {
      // Further gone: sepia, with brown blotches.
      gradient: ['#474a2f', '#3d4028', '#393622', '#403420'],
      margin: 'rgba(66, 52, 30, 0.5)',
      mottle: 'rgba(108, 96, 62, 0.16)',
      bronze: 'rgba(58, 48, 30, 0.34)',
      seed: 1433,
    },
  ],
};

/** Everything painted for one season. */
interface SeasonArt {
  readonly canopy: CanopyCanvases;
  readonly leaves: Readonly<Record<LeafKind, readonly HTMLCanvasElement[]>>;
  readonly pads: readonly HTMLCanvasElement[];
}

/** Damped rocking of something afloat: a small tilt (rotation vector, world x and z) and its speed. */
interface Rocking {
  x: number;
  z: number;
  velX: number;
  velZ: number;
}

/** Small ring on the water (`POND_CONFIG.foliage`). */
export interface LeafSplash {
  readonly size: number;
  readonly strength: number;
  readonly durationScale: number;
}

/** What the foliage does to the rest of the pond (world positions). */
export interface PondFoliageEvents {
  /** A leaf touches or leaves the water's surface; `wave` rocks pellets floating nearby. */
  onLeafSplash(x: number, z: number, splash: LeafSplash, wave: number): void;
  /** A sunken leaf stirs up the floor. */
  onSilt(x: number, y: number, z: number, strength: number): void;
  /** A travelling gust reaches the overhanging left boughs (normalized strength ~0..1). */
  onCanopyGust?(strength: number): void;
}

/** Inset of a pad that is not there this season: far out of view, so nobody sits on it. */
const NOT_AFLOAT = -10;

/** Stalk to tip (× pad scale). */
const LOTUS_BUD_HEIGHT = 0.315;

interface LilyPadItem extends LilyPadBody {
  readonly mesh: THREE.Mesh;
  readonly pools: LilyPadPools;
  readonly rocking: Rocking;
  /** Its size in this season. */
  scale: number;
  readonly phase: number;
}

interface DriftingLeafItem {
  readonly pose: LeafPose;
  readonly kind: LeafKind;
  /** Its painting's layer among the season's loose leaves. */
  readonly layer: number;
  readonly phase: number;
  readonly spinSpeed: number;
  readonly localCircles: readonly LocalCircle[];
  readonly worldCircles: WorldCircle[];
  boundRadius: number;
  invMass: number;
  invInertia: number;
  readonly courseSpeed: number;
  courseAngle: number;
  angularVelocity: number;
  position: THREE.Vector2;
  velocity: THREE.Vector2;
  rotation: number;
  scale: number;
  /** Lies on its face: it landed underside up. */
  readonly flipped: boolean;
  /** 1 at touchdown -> 0 once the leaf has flopped flat onto the water. */
  landing: number;
  readonly landingQuaternion: THREE.Quaternion;
  readonly landingY: number;
  /** Just landed and possibly lying over a pad or another leaf: it slides off instead of colliding. */
  settling: boolean;
  /** Deepest overlap (world units) found during this frame's contact pass. */
  overlap: number;
  /** Height above its floating position while lying on a pad or another leaf. */
  lift: number;
  /** Touched open water with one edge; the slap of the whole blade is still to come. */
  flopPending: boolean;
  readonly rocking: Rocking;
  /** Seconds afloat, and after how many it starts to go under by itself. */
  afloat: number;
  readonly soaksAfter: number;
  /** Set while it is awash: its part under water, seconds since that began and how long it takes. */
  sunken: SunkenLeaf | null;
  awashAge: number;
  awashTime: number;
  /** Way it leans while awash (angle of the tilt axis, leaf space). */
  awashSide: number;
}

/** Share of the time awash after which the last edge slips under. */
const SLIP_FROM = 0.78;
/** Extra lean while it does. */
const SLIP_LEAN = 0.45;
/** From the middle of a leaf to the end of its stem (world units at scale 1). */
const STEM_REACH = 0.21;

/** Overlap (world units) small enough to hand a settled leaf over to solid contact unseen. */
const SETTLED_OVERLAP = 0.015;
/** Opacity of a lily pad's shadow, and its size (a pad of scale 1, in `LeafShadows` units). */
const PAD_SHADOW = 0.44;
const PAD_SHADOW_SCALE = 2.75;
/** Height a leaf rests at on top of a lily pad or another leaf. */
const RESTING_LIFT = 0.07;
const UP = new THREE.Vector3(0, 1, 0);
const TILT_AXIS = new THREE.Vector3();
const TILT = new THREE.Quaternion();
const STEM_FLIP = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);

/**
 * Creates botanical Japanese garden pond surface foliage:
 * - Lily pads (Suiren), some with a delicate lotus bud, drifting across the pond with wind and current (`LilyPadDrift`)
 * - Drifting autumn ginkgo (Ichō) fan leaves in luminous gold
 * - Drifting autumn Japanese maple (Momiji) 7-lobed leaves in crimson, vermilion, and amber
 * - In the cherry blossom season, drifting cherry petals and blossoms and young green pads instead
 *
 * Floating leaves ride a coherent pond surface current and use exact rotated multi-circle silhouettes
 * with water-damped, near-inelastic 2D rigid-body contact so touching lobes/edges gently pivot,
 * nudge, and glide past one another, lily pad rims, and fountain stonework as real floating leaves do.
 *
 * Surface foliage meshes belong to `surfaceGroup` (rendered crisp on top of water at y > 0),
 * while their depth-offset soft shadows belong to `shadowGroup` (rendered on the pond bed underneath
 * so water ripples organically refract the shadows!).
 *
 * `FallingLeaves` drops new leaves from the trees above; each joins the floating leaves where it
 * lands, with a ripple. After a while the smaller ones get waterlogged (and the longest-floating one
 * when too many float): one side dips under, then the leaf sinks, rests on the floor and is swept
 * out by the undercurrent (`SinkingLeaves`). `OverhangingBranches` frames the left edge with living
 * boughs that shed most of those leaves. In the rain `LeafWetness` beads them all with water, and
 * pools gather on the lily pads (`LilyPadPools`).
 *
 * Only the active season is painted. `setSeason()` repaints everything in place: the lily pads
 * drift on as they were, all loose leaves make way for the new season's.
 */
export class PondFoliage implements FallingLeafHost, LilyPadHost, PadHost, BlossomHost {
  public readonly surfaceGroup = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  private readonly lilyPads: LilyPadItem[] = [];
  /** Those there are in this season: all of them, or the two that are left in winter. */
  private afloat: readonly LilyPadItem[] = [];
  /** The shore ice in winter, which keeps the pads off the frozen banks. */
  public ice: Pick<ShoreIce, 'at'> | null = null;
  private readonly padDrift: LilyPadDrift;
  private readonly padShadows: LeafShadows;
  /** Pads and lotus buds, dimmed together at night. */
  private readonly lilyPadMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly lilyPadColliders: Array<{ x: number; z: number; radius: number }> = [];
  private readonly leaves: DriftingLeafItem[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];

  public shadowOffsetX = 0;
  public shadowOffsetZ = 0;
  public windStrength = 0.16;
  /** Rain over the pond (`AtmosphereState.rainStrength`). */
  public rainStrength = 0;
  public windDirX = 0.7;
  public windDirZ = 0.7;
  public bounds: PondBounds;
  public fountain: Readonly<FountainDisturbance> | null;
  public shorelineColliders: readonly ShorelineCollider[];

  private readonly wetness: LeafWetness;
  private season: SeasonLeaves;
  /** The season's loose leaves, for all that fall and float. */
  private readonly loose: LoosePaintings;
  private paintings: LeafPaintings;
  private padTextures: readonly THREE.Texture[] = [];
  /** What some pads carry: a closed bud in spring, its dry seed head in autumn. */
  private readonly lotusBud = PondFoliage.createLotusBudGeometry();
  private readonly seedHead = PondFoliage.createSeedHeadGeometry();
  /** All floating leaves (one draw call), and the order they are drawn in: whatever lies on top last. */
  private readonly leafMesh: THREE.InstancedMesh;
  private readonly leafLayer: THREE.InstancedBufferAttribute;
  private readonly drawOrder: DriftingLeafItem[] = [];
  private readonly shadows: LeafShadows;
  private readonly fallingLeaves: FallingLeaves;
  private readonly sinkingLeaves: SinkingLeaves;
  private readonly branches: OverhangingBranches;
  /** Autumn: fallen leaves on stones, bamboo and pads. */
  private readonly litter: LeafLitter;
  private readonly drifts: LeafDrifts;
  private litterFountain: LitterFountain | null = null;
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpSpin = new THREE.Vector3();
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpAnchor = { x: 0, z: 0 };
  private readonly tmpFlow: SurfaceFlow = { x: 0, z: 0 };
  /** Clock of the surface current (seconds). */
  private flowTime = 0;

  /** `shading`, `current`: the pond floor's light and undercurrent (owned by `PondBed`). */
  constructor(
    bounds: PondBounds,
    season: PondSeason,
    atm: AtmosphereState,
    private readonly habitat: PondHabitat,
    fountain: Readonly<FountainDisturbance>,
    shading: UnderwaterShadingUniforms,
    overheadLight: OverheadLightUniforms,
    private readonly current: UnderwaterCurrent,
    private readonly events: PondFoliageEvents,
  ) {
    this.bounds = bounds;
    this.fountain = fountain;
    this.shorelineColliders = habitat.getShorelineColliders();

    this.season = SEASON_LEAVES[season];
    const art = PondFoliage.paintSeason(season);
    const looseLeaves = Object.values(art.leaves).flat();
    const wet = PondFoliage.wetCanvases(art);
    this.wetness = new LeafWetness(wet);
    this.buildLilyPads(art.pads, PondFoliage.firstPadLayer(wet));
    this.dressPads(season);
    this.paintPads(PondFoliage.firstPadLayer(wet));
    const padShadowTexture = this.createSoftCircleShadowTexture(0.55);
    this.disposableTextures.push(padShadowTexture);
    this.padShadows = new LeafShadows(padShadowTexture, this.lilyPads.length);
    this.padDrift = new LilyPadDrift(this, this.lilyPads);
    this.layoutLilyPads();

    this.paintings = this.paintingsOf(art);
    this.loose = {
      uLoose: { value: createLooseLeafTexture(looseLeaves) },
      uLooseWet: { value: PondFoliage.firstLooseLayer(wet, looseLeaves) },
    };
    const leafGeometry = this.createLeafGeometry();
    this.leafLayer = new THREE.InstancedBufferAttribute(new Float32Array(MOST_FLOATING), 1);
    this.leafLayer.setUsage(THREE.DynamicDrawUsage);
    leafGeometry.setAttribute('aLayer', this.leafLayer);
    this.leafMesh = new THREE.InstancedMesh(leafGeometry, this.createLeafMaterial(), MOST_FLOATING);
    this.leafMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.leafMesh.frustumCulled = false;
    this.leafMesh.renderOrder = 13;
    this.disposableGeometries.push(leafGeometry);
    const shadowTexture = this.createSoftCircleShadowTexture(0.36);
    this.disposableTextures.push(shadowTexture);
    this.shadows = new LeafShadows(
      shadowTexture,
      MOST_FLOATING + MOST_AIRBORNE + MOST_SUNKEN + POND_CONFIG.autumn.drifts.most,
    );
    this.strewFloatingLeaves(bounds);

    this.branches = new OverhangingBranches(
      bounds,
      season,
      art.canopy,
      atm,
      overheadLight,
      shading.uNoiseTex.value,
      this.wetness.uniforms,
    );
    this.fallingLeaves = new FallingLeaves(
      this,
      this.paintings,
      this.loose,
      this.shadows,
      this.branches.lightUniforms,
      this.wetness.uniforms,
    );
    this.sinkingLeaves = new SinkingLeaves(looseLeaves, season, shading, habitat, current, events.onSilt);
    this.sinkingLeaves.strew(bounds);
    this.litter = new LeafLitter(this.loose, this.wetness.uniforms);
    this.drifts = new LeafDrifts(this.loose, this.wetness.uniforms);
    this.surfaceGroup.add(this.litter.group, this.drifts.mesh, this.leafMesh, this.fallingLeaves.surfaceGroup, this.branches.surfaceGroup);
    this.shadowGroup.add(this.padShadows.mesh, this.shadows.mesh, this.sinkingLeaves.mesh, this.branches.shadowGroup);
    this.applyMood(atm);
  }

  /**
   * Turns the garden to another season: repaints pads, boughs and loose leaves and frees the old
   * paintings. The lily pads float on where they are, the fallen leaves are replaced.
   */
  public setSeason(season: PondSeason, atm: AtmosphereState): void {
    this.season = SEASON_LEAVES[season];
    this.dressPads(season);
    const art = PondFoliage.paintSeason(season);
    const looseLeaves = Object.values(art.leaves).flat();
    const wet = PondFoliage.wetCanvases(art);
    this.wetness.setCanvases(wet);
    this.branches.setSeason(season, art.canopy, atm);

    const old = [...this.padTextures, this.loose.uLoose.value];
    this.padTextures = PondFoliage.createPadTextures(art.pads);
    this.paintPads(PondFoliage.firstPadLayer(wet));

    while (this.leaves.length > 0) this.removeFloatingLeaf(this.leaves.length - 1);
    this.paintings = this.paintingsOf(art);
    this.loose.uLoose.value = createLooseLeafTexture(looseLeaves);
    this.loose.uLooseWet.value = PondFoliage.firstLooseLayer(wet, looseLeaves);
    this.fallingLeaves.setPaintings(this.paintings);
    this.sinkingLeaves.setSeason(season, looseLeaves);
    for (const texture of old) texture.dispose();

    this.strewFloatingLeaves(this.bounds);
    this.sinkingLeaves.strew(this.bounds);
    this.strewLitter();
    this.applyMood(atm);
  }

  /** The corner fountain's stones and bamboo, for the leaves that lie on them. */
  public setLitterFountain(fountain: LitterFountain): void {
    this.litterFountain = fountain;
    this.strewLitter();
  }

  private strewLitter(): void {
    const strewn = this.season === SEASON_LEAVES.autumn ? this.paintings : null;
    this.litter.strew(strewn, this.bounds, this.habitat, this.lilyPads, this.litterFountain, this.fountain);
    this.drifts.gather(strewn, this.bounds, this.shorelineColliders, this.fountain);
  }

  /** The season's loose leaves, for those that stick to the window, and where each kind's are among them. */
  public get loosePaintings(): LoosePaintings {
    return this.loose;
  }

  public readonly leafPaintings = (): LeafPaintings => this.paintings;

  /** A ginkgo lets go of its leaves: it is heard as a soft rustle. */
  public onShower(): void {
    this.events.onCanopyGust?.(0.4);
  }

  public placeOnStone(out: THREE.Vector3): boolean {
    return this.season === SEASON_LEAVES.autumn && this.litter.wanted(out);
  }

  /** A falling leaf comes down on a boulder. */
  public settleOnStone(landing: Readonly<LeafLanding>, bend: Readonly<THREE.Vector3>): boolean {
    return this.litter.settle(landing, bend);
  }

  /** Leaves lying on the pond floor (petals are small: each counts for part of one). */
  public get restingLeafCount(): number {
    return this.sinkingLeaves.restingCount * this.season.sunken.crowding;
  }

  public get floatingLeafCount(): number {
    return this.leaves.length;
  }

  /** True when a leaf of this radius would lie on open water, clear of pads, leaves, fountain & boulders. */
  public isOpenWater(x: number, z: number, radius: number): boolean {
    const f = this.fountain;
    if (f) {
      if (Math.hypot(x - f.stoneCenterX, z - f.stoneCenterZ) < f.stoneRadius + radius + 0.5) {
        return false;
      }
      if (Math.hypot(x - f.impactX, z - f.impactZ) < f.plungeRadius + radius) return false;
    }
    for (const stone of this.shorelineColliders) {
      if (Math.hypot(x - stone.x, z - stone.z) < stone.radius + radius + 0.3) return false;
    }
    for (const pad of this.afloat) {
      if (Math.hypot(x - pad.x, z - pad.z) < pad.radius + radius) return false;
    }
    for (const leaf of this.leaves) {
      if (Math.hypot(x - leaf.position.x, z - leaf.position.y) < leaf.boundRadius + radius) {
        return false;
      }
    }
    return true;
  }

  /** Takes over a falling leaf at the moment it touches the water. */
  public onLeafLanded(landing: Readonly<LeafLanding>): void {
    const { position, velocity, quaternion } = landing;
    // Blown past the edge of the pond: nobody sees it land.
    if (
      Math.abs(position.x) > pondHalfWidthAtZ(this.bounds, position.z) + 0.4 ||
      position.z < this.bounds.topZ - 0.4 ||
      position.z > this.bounds.bottomZ + 0.4
    ) {
      return;
    }
    const stem = this.tmpVec.set(0, 0, 1).applyQuaternion(quaternion);
    const yaw = Math.atan2(stem.x, stem.z);
    const flipped = this.tmpVec.set(0, 1, 0).applyQuaternion(quaternion).y < 0;
    const leaf = this.createFloatingLeaf(
      landing.kind,
      landing.variant,
      landing.scale,
      position.x,
      position.z,
      yaw,
      landing,
      flipped,
    );
    // The water grips it: only part of its glide and spin carries on.
    leaf.velocity.set(
      THREE.MathUtils.clamp(velocity.x * 0.45, -0.4, 0.4),
      THREE.MathUtils.clamp(velocity.z * 0.45, -0.4, 0.4),
    );
    leaf.angularVelocity = THREE.MathUtils.clamp(landing.spin * 0.5, -0.9, 0.9);
    if (leaf.velocity.lengthSq() > 1e-4) {
      leaf.courseAngle = Math.atan2(leaf.velocity.y, leaf.velocity.x);
    }

    for (const pad of this.afloat) {
      if (Math.hypot(position.x - pad.x, position.z - pad.z) < pad.radius) return;
    }
    // Its low edge touches first, the blade slaps down a moment later (`update()`).
    const cfg = this.season.falling;
    const down = this.tmpVec.set(0, flipped ? -1 : 1, 0).applyQuaternion(quaternion);
    const reach = leaf.boundRadius * Math.max(down.y, 0.3);
    const lean = Math.hypot(down.x, down.z) || 1;
    this.events.onLeafSplash(
      position.x + (down.x / lean) * reach,
      position.z + (down.z / lean) * reach,
      cfg.contactSplash,
      0,
    );
    leaf.flopPending = true;
    // Falling flat, it swings past level and rocks a little.
    const swing = cfg.rockKick * (0.4 + 0.6 * Math.min(lean, 1));
    leaf.rocking.velX -= (down.z / lean) * swing;
    leaf.rocking.velZ += (down.x / lean) * swing;
  }

  /** The blade comes down flat: it pushes the water out all round its outline. */
  private flop(leaf: DriftingLeafItem): void {
    leaf.flopPending = false;
    const cfg = this.season.falling;
    const reach = leaf.boundRadius * cfg.flopReach;
    for (let i = 0; i < cfg.flopPoints; i++) {
      const a = leaf.rotation + ((i + 0.5) / cfg.flopPoints) * Math.PI * 2;
      this.events.onLeafSplash(
        leaf.position.x + Math.sin(a) * reach,
        leaf.position.y + Math.cos(a) * reach,
        cfg.flopSplash,
        i === 0 ? cfg.landingSurfaceWave : 0,
      );
    }
  }

  /**
   * A raindrop comes down at (x, z). If it hits a lily pad or a floating leaf, that nods under it
   * and the height it was struck at is returned; `null` over open water. A fine drop (`energy` 0)
   * moves nothing.
   */
  public catchRain(x: number, z: number, energy: number): number | null {
    const { wetness } = POND_CONFIG.foliage;
    const { falling } = this.season;
    for (const leaf of this.leaves) {
      if (Math.hypot(x - leaf.position.x, z - leaf.position.y) > leaf.boundRadius) continue;
      for (const c of leaf.worldCircles) {
        const dx = x - c.x;
        const dz = z - c.z;
        if (dx * dx + dz * dz > c.r * c.r * 1.3) continue;
        if (energy > 0) PondFoliage.strike(leaf.rocking, x - leaf.position.x, z - leaf.position.y, falling.rainKick * energy);
        return leaf.pose.position.y + 0.01;
      }
    }
    for (const pad of this.afloat) {
      const dx = x - pad.x;
      const dz = z - pad.z;
      const { scale, yaw } = pad;
      if (Math.hypot(dx, dz) > pad.radius * 0.94) continue;
      if (energy <= 0) return pad.mesh.position.y + 0.02;
      PondFoliage.strike(pad.rocking, dx, dz, (wetness.padKick * energy) / scale);
      pad.pools.strike(
        (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / scale,
        (dx * Math.sin(yaw) + dz * Math.cos(yaw)) / scale,
        0.35 + 0.4 * energy,
      );
      return pad.mesh.position.y + 0.02;
    }
    return null;
  }

  /** A tap at (dx, dz) from the middle pushes that side down. */
  private static strike(rocking: Rocking, dx: number, dz: number, kick: number): void {
    const dist = Math.hypot(dx, dz) || 1;
    rocking.velX += (dz / dist) * kick;
    rocking.velZ -= (dx / dist) * kick;
  }

  /** Swings back to level. */
  private static rock(rocking: Rocking, hz: number, decay: number, dt: number): void {
    const stiffness = (2 * Math.PI * hz) ** 2;
    rocking.velX += (-stiffness * rocking.x - 2 * decay * rocking.velX) * dt;
    rocking.velZ += (-stiffness * rocking.z - 2 * decay * rocking.velZ) * dt;
    rocking.x += rocking.velX * dt;
    rocking.z += rocking.velZ * dt;
  }

  /** Orientation of something afloat: turned by `yaw`, then tilted (rotation vector, world x and z). */
  private static floatPose(out: THREE.Quaternion, yaw: number, tiltX: number, tiltZ: number): void {
    const tilt = Math.hypot(tiltX, tiltZ);
    out.setFromAxisAngle(UP, yaw);
    if (tilt < 1e-6) return;
    TILT.setFromAxisAngle(TILT_AXIS.set(tiltX / tilt, 0, tiltZ / tilt), tilt);
    out.premultiply(TILT);
  }

  /** Updates the wind that carries floating leaves and lily pads and sways the branches. */
  public setWind(strength: number, dirX: number, dirZ: number): void {
    this.windStrength = strength;
    this.windDirX = dirX;
    this.windDirZ = dirZ;
    this.branches.setWind(strength, dirX, dirZ);
  }

  /** Wind felt at a point, gusts and lulls included: the same that moves the branches. */
  public windAt(x: number, z: number): number {
    return this.branches.windAt(x, z);
  }

  /** Winter: depth of the snow on the boughs, and a random place on them (see `OverhangingBranches`). */
  public setSnowDepth(depth: number): void {
    this.branches.setSnowDepth(depth);
  }

  public snowyWood(dice: number, along: number, out: THREE.Vector3): THREE.Vector3 | null {
    return this.branches.snowyWood(dice, along, out);
  }

  /** Current of the pond's surface at a point. */
  public flowAt(x: number, z: number, out: SurfaceFlow): void {
    surfaceFlowAt(x, z, this.flowTime, this.current, out);
  }

  /** Moves lily pads and branches along when the visible pond changes (rotation, resize). */
  public resize(
    bounds: PondBounds,
    fountain: Readonly<FountainDisturbance>,
    shorelineColliders: readonly ShorelineCollider[],
  ): void {
    // Pads keep their place on the screen.
    for (const pad of this.lilyPads) {
      const u = pad.x / pondHalfWidthAtZ(this.bounds, pad.z);
      const v = pad.z / (pad.z < 0 ? -this.bounds.topZ : this.bounds.bottomZ);
      const p = pondXZFromNorm(bounds, u, v, this.tmpAnchor);
      pad.x = p.x;
      pad.z = p.z;
    }
    const size = looseSize(this.season, bounds) / looseSize(this.season, this.bounds);
    this.bounds = bounds;
    this.fountain = fountain;
    this.shorelineColliders = shorelineColliders;
    this.padDrift.settle(1, 0);
    this.syncPadColliders();
    this.branches.resize(bounds);
    this.sinkingLeaves.resize(bounds, size);
    this.strewLitter();
    if (size === 1) return;
    this.fallingLeaves.rescale(size);
    for (const leaf of this.leaves) {
      this.sizeLeaf(leaf, leaf.scale * size);
      // Where larger petals now overlap they slide apart instead of jumping.
      leaf.settling = true;
    }
  }

  public setLightningFlash(flash: number): void {
    this.wetness.setLightningFlash(flash);
    this.branches.setLightningFlash(flash);
  }

  /** Lets a leaf go from a branch, for `FallingLeaves` to carry on (`null` when none is ready). */
  public tryDetachBranchLeaf(preferredKind?: LeafKind): Readonly<BranchLeafDetachment> | null {
    return this.branches.tryDetachLeaf(preferredKind);
  }

  /** The shore ice at a point (`LilyPadHost`). */
  public iceAt(x: number, z: number): Readonly<IceSpot> | null {
    return this.ice?.at(x, z) ?? null;
  }

  /** Zero-allocation read-only positions and radii of floating lily pads for pellet deflection. */
  public getLilyPadColliders(): ReadonlyArray<{ x: number; z: number; radius: number }> {
    return this.lilyPadColliders;
  }

  /** The lily pads as perches for the pond's animals (`PondFauna`). */
  public get pads(): readonly FloatingPad[] {
    return this.lilyPads;
  }

  /** How far inside the view the middle of a pad is (world units, negative outside). */
  public padInset(index: number): number {
    const pad = this.lilyPads[index];
    return pad.afloat ? this.padDrift.insetOf(pad) : NOT_AFLOAT;
  }

  /** Tip of the lotus bud on a pad in world space; false if it carries none. */
  public budTip(index: number, out: THREE.Vector3): boolean {
    const { mesh } = this.lilyPads[index];
    const bud = mesh.children[0];
    if (!bud?.visible || !mesh.visible) return false;
    out.set(0, LOTUS_BUD_HEIGHT, 0).applyQuaternion(bud.quaternion).add(bud.position);
    out.multiplyScalar(mesh.scale.x).applyQuaternion(mesh.quaternion).add(mesh.position);
    return true;
  }

  /** An animal lands on a pad or pushes off it at a world position: that side dips and swings back. */
  public pressPad(index: number, x: number, z: number, kick: number): void {
    const pad = this.lilyPads[index];
    PondFoliage.strike(pad.rocking, x - pad.x, z - pad.z, kick);
  }

  /** The blossoming boughs, for the birds (`BlossomHost`). */
  public get boughsVersion(): number {
    return this.branches.version;
  }

  public get isBare(): boolean {
    return this.branches.isBare;
  }

  public get inBloom(): boolean {
    return this.branches.inBloom;
  }

  public get clusterCount(): number {
    return this.branches.clusterCount;
  }

  public isSprig(cluster: number): boolean {
    return this.branches.isSprig(cluster);
  }

  public woodAt(cluster: number, along: number, out: THREE.Vector3, direction?: THREE.Vector3): THREE.Vector3 {
    return this.branches.woodAt(cluster, along, out, direction);
  }

  public footing(cluster: number, along: number, farthest: number): number {
    return this.branches.footing(cluster, along, farthest);
  }

  public flowerAt(cluster: number, x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    return this.branches.flowerAt(cluster, x, z, out);
  }

  public sprigCover(x: number, z: number, r: number): number {
    return this.branches.sprigCover(x, z, r);
  }

  public girthAt(cluster: number, along: number): number {
    return this.branches.girthAt(cluster, along);
  }

  public bearWeight(cluster: number, along: number, weight: number): void {
    this.branches.bearWeight(cluster, along, weight);
  }

  public shakeTwig(cluster: number, x: number, down: number, z: number, share: number): void {
    this.branches.shakeTwig(cluster, x, down, z, share);
  }

  /** A bird knocks a petal off a cluster: it falls like one the wind has torn off. */
  public knockPetal(cluster: number): void {
    this.fallingLeaves.drop(() => this.branches.knockPetal(cluster));
  }

  /** Gently pushes nearby floating leaves and lily pads away when water is disturbed. */
  public applyTapImpulse(worldX: number, worldZ: number, intensity = 1): void {
    const courseBlend = Math.min(0.32, 0.18 * intensity);
    for (const leaf of this.leaves) {
      const dx = leaf.position.x - worldX;
      const dz = leaf.position.y - worldZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.05 && dist < 1.8) {
        const strength = (1 - dist / 1.8) * 0.36 * intensity;
        leaf.velocity.x += (dx / dist) * strength;
        leaf.velocity.y += (dz / dist) * strength;
        leaf.angularVelocity = THREE.MathUtils.clamp(
          leaf.angularVelocity + Math.sin(leaf.phase * 3.1) * strength * 0.65,
          -1.6,
          1.6,
        );
        this.redirectCourse(leaf, courseBlend);
      }
    }

    this.padDrift.push(worldX, worldZ, intensity);
    this.drifts.push(worldX, worldZ, intensity);
  }

  /**
   * Animates gentle water bobbing, coherent pond current drift, koi wake nudges, fountain outflow,
   * exact-silhouette water-damped leaf & lily-pad contact, and pond-bed shadow projection.
   */
  public update(
    deltaSeconds: number,
    elapsedTime: number,
    bounds: PondBounds,
    koiPositions: ReadonlyArray<{ x: number; y: number; z: number; speed: number }>,
    fountain?: Readonly<FountainDisturbance>,
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    const bedShadowY = -bounds.bedDepth + 0.09;
    const cfg = POND_CONFIG.foliage;
    this.bounds = bounds;
    this.fountain = fountain ?? null;
    this.flowTime = elapsedTime;
    this.wetness.update(dt);
    this.shadows.begin();

    // 0. Branches first: a leaf shed below continues from this frame's twig position.
    this.branches.update(dt, elapsedTime, bounds);
    const gustStrength = this.branches.takeGust();
    if (gustStrength > 0) {
      this.fallingLeaves.onGust();
      this.stirLitter();
      this.events.onCanopyGust?.(
        Math.min(1, gustStrength / Math.max(0.01, cfg.branches.gustStrengthWindGain)),
      );
    }

    // Leaves in the air (touchdowns join `leaves` below in this same frame).
    this.fallingLeaves.update(dt, elapsedTime);
    this.soakLeaves(dt, bounds);

    // 1. Lily pads drift with wind and current.
    this.padDrift.update(dt, koiPositions);

    // 2. Integrate drifting leaves (or petals) riding a coherent pond surface current.
    if (this.season.rafts) this.gatherRafts(dt);
    const wrapMinZ = bounds.topZ - 0.95;
    const wrapMaxZ = bounds.bottomZ + 0.95;
    const dragAlpha = 1 - Math.exp(-cfg.leafWaterDrag * dt);
    const angularDragAlpha = 1 - Math.exp(-cfg.leafAngularDrag * dt);

    const flow = this.tmpFlow;
    const initialLeafCount = this.season.afloat[0] + this.season.afloat[1];
    const { falling, sunken } = this.season;
    const landingFade = Math.exp((-3 * dt) / falling.settleTime);

    for (let idx = this.leaves.length - 1; idx >= 0; idx--) {
      const leaf = this.leaves[idx];
      leaf.overlap = 0;
      leaf.landing = leaf.landing > 0.002 ? leaf.landing * landingFade : 0;
      if (leaf.flopPending && leaf.landing < falling.flopAt) this.flop(leaf);

      // Very slow natural meander of subtle individual wind-catch / curl drift.
      leaf.courseAngle += Math.sin(elapsedTime * 0.14 + leaf.phase) * 0.08 * dt;

      // Coherent spatially-smooth pond water flow + the breeze so nearby leaves share the water skin organically.
      const leafWindBoost = Math.max(0, this.windStrength - 0.16) * 0.24;
      const gustMod = 0.78 + 0.22 * Math.sin(elapsedTime * 0.9 + leaf.phase);
      this.flowAt(leaf.position.x, leaf.position.y, flow);
      const flowX = flow.x + this.windDirX * leafWindBoost * gustMod;
      const flowZ = flow.z + this.windDirZ * leafWindBoost * gustMod;

      const targetVx = flowX + Math.cos(leaf.courseAngle) * leaf.courseSpeed;
      const targetVz = flowZ + Math.sin(leaf.courseAngle) * leaf.courseSpeed;

      leaf.velocity.x += (targetVx - leaf.velocity.x) * dragAlpha;
      leaf.velocity.y += (targetVz - leaf.velocity.y) * dragAlpha;

      // Surface koi wakes gently push autumn leaves aside and subtly alter their drift.
      for (const koi of koiPositions) {
        if (koi.y < -0.45) continue;
        const dx = leaf.position.x - koi.x;
        const dz = leaf.position.y - koi.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.04 && dist < 0.95) {
          const push = (1 - dist / 0.95) * 0.65 * koi.speed * dt;
          const nx = dx / dist;
          const nz = dz / dist;
          leaf.velocity.x += (nx * 0.78 - nz * 0.22) * push;
          leaf.velocity.y += (nz * 0.78 + nx * 0.22) * push;
          leaf.angularVelocity = THREE.MathUtils.clamp(
            leaf.angularVelocity + push * 0.9 * (leaf.phase > Math.PI ? 1 : -1),
            -1.6,
            1.6,
          );
          this.redirectCourse(leaf, Math.min(0.25, push * 1.1));
        }
      }

      // Fountain outflow carries drifting leaves gracefully away from the splash zone.
      if (fountain) {
        const fdx = leaf.position.x - fountain.impactX;
        const fdz = leaf.position.y - fountain.impactZ;
        const fDist = Math.hypot(fdx, fdz);
        if (fDist < fountain.disturbanceRadius) {
          const falloff = 1 - fDist / fountain.disturbanceRadius;
          const push = falloff * falloff * 1.05 * fountain.flowIntensity * dt;
          const nx = fDist > 0.04 ? fdx / fDist : fountain.flowDirX;
          const nz = fDist > 0.04 ? fdz / fDist : fountain.flowDirZ;
          leaf.velocity.x += (nx * 0.65 + fountain.flowDirX * 0.35) * push;
          leaf.velocity.y += (nz * 0.65 + fountain.flowDirZ * 0.35) * push;
          this.redirectCourse(leaf, Math.min(0.35, falloff * dt * 1.4));
        }
      }

      leaf.position.x += leaf.velocity.x * dt;
      leaf.position.y += leaf.velocity.y * dt;

      // Damped rotational velocity settles naturally back toward calm ambient rotation.
      leaf.angularVelocity += (leaf.spinSpeed - leaf.angularVelocity) * angularDragAlpha;
      leaf.rotation += leaf.angularVelocity * dt;

      // Soft toroidal wrap off-screen so autumn leaves drift endlessly across the pond.
      // (Z first: the visible width depends on it.)
      let wrapped = false;
      if (leaf.position.y > wrapMaxZ) {
        leaf.position.y = wrapMinZ + 0.1;
        wrapped = true;
      } else if (leaf.position.y < wrapMinZ) {
        leaf.position.y = wrapMaxZ - 0.1;
        wrapped = true;
      }
      const viewHalfX = pondHalfWidthAtZ(bounds, leaf.position.y);
      const wrapX = viewHalfX + 0.95;
      if (leaf.position.x > wrapX) {
        leaf.position.x = -wrapX + 0.1;
        wrapped = true;
      } else if (leaf.position.x < -wrapX) {
        leaf.position.x = wrapX - 0.1;
        wrapped = true;
      }
      if (wrapped && (this.leaves.length > initialLeafCount || leaf.sunken)) {
        // Fallen leaves that drift out of view make room for new ones.
        this.removeFloatingLeaf(idx);
        continue;
      }
      if (wrapped) {
        for (let k = 0; k < this.leaves.length; k++) {
          const other = this.leaves[k];
          if (other === leaf) continue;
          const minClear = leaf.boundRadius + other.boundRadius + 0.05;
          if (Math.hypot(leaf.position.x - other.position.x, leaf.position.y - other.position.y) < minClear) {
            if (Math.abs(leaf.position.x) > viewHalfX) {
              leaf.position.y = THREE.MathUtils.clamp(
                leaf.position.y + (leaf.position.y >= 0 ? -minClear : minClear),
                wrapMinZ + 0.2,
                wrapMaxZ - 0.2,
              );
            } else {
              leaf.position.x = THREE.MathUtils.clamp(
                leaf.position.x + (leaf.position.x >= 0 ? -minClear : minClear),
                -wrapX + 0.2,
                wrapX - 0.2,
              );
            }
          }
        }
      }

      this.updateLeafWorldCircles(leaf);
    }

    // 3. Exact rotated-silhouette, water-damped rigid-body contact resolution.
    //    Leaves only interact when their actual painted lobes/wings touch; zero artificial repulsion.
    const leafCount = this.leaves.length;
    const iterations = cfg.leafCollisionIterations;
    // A leaf that came down on a pad or another leaf slides off gently instead of being ejected.
    const slideShare = Math.min(1, (falling.landingSlideRate * dt) / iterations);

    for (let iter = 0; iter < iterations; iter++) {
      // 3a. Pairwise drifting leaf ↔ drifting leaf exact lobe/wing contact.
      for (let i = 0; i < leafCount; i++) {
        const a = this.leaves[i];
        for (let j = i + 1; j < leafCount; j++) {
          const b = this.leaves[j];

          // Fast broadphase reject using tight silhouette bounding radii.
          const bdx = b.position.x - a.position.x;
          const bdz = b.position.y - a.position.y;
          const maxBroad = a.boundRadius + b.boundRadius;
          if (bdx * bdx + bdz * bdz >= maxBroad * maxBroad) continue;

          // Find deepest exact sub-circle contact between rotated leaf silhouettes.
          let bestOverlap = 0;
          let bestNx = 1;
          let bestNz = 0;
          let bestCx = 0;
          let bestCz = 0;

          const circlesA = a.worldCircles;
          const circlesB = b.worldCircles;
          for (let ca = 0; ca < circlesA.length; ca++) {
            const cA = circlesA[ca];
            for (let cb = 0; cb < circlesB.length; cb++) {
              const cB = circlesB[cb];
              const dx = cB.x - cA.x;
              const dz = cB.z - cA.z;
              const sumR = cA.r + cB.r;
              const distSq = dx * dx + dz * dz;
              if (distSq >= sumR * sumR) continue;

              const dist = Math.sqrt(distSq);
              const overlap = sumR - dist;
              if (overlap > bestOverlap) {
                bestOverlap = overlap;
                if (dist > 1e-5) {
                  bestNx = dx / dist;
                  bestNz = dz / dist;
                } else {
                  bestNx = Math.cos(a.phase);
                  bestNz = Math.sin(a.phase);
                }
                const contactOffset = cA.r - overlap * 0.5;
                bestCx = cA.x + bestNx * contactOffset;
                bestCz = cA.z + bestNz * contactOffset;
              }
            }
          }

          if (bestOverlap <= 0) continue;
          a.overlap = Math.max(a.overlap, bestOverlap);
          b.overlap = Math.max(b.overlap, bestOverlap);
          const sliding = a.settling || b.settling;
          if (sliding) bestOverlap *= slideShare;

          const invA = a.invMass;
          const invB = b.invMass;
          const invSum = invA + invB;
          const shiftA = bestOverlap * (invA / invSum);
          const shiftB = bestOverlap * (invB / invSum);

          a.position.x -= bestNx * shiftA;
          a.position.y -= bestNz * shiftA;
          b.position.x += bestNx * shiftB;
          b.position.y += bestNz * shiftB;
          this.shiftLeafWorldCircles(a, -bestNx * shiftA, -bestNz * shiftA);
          this.shiftLeafWorldCircles(b, bestNx * shiftB, bestNz * shiftB);

          if (iter === 0 && !sliding) {
            // True 2D rigid-body contact impulse at the exact touching lobe/wing point.
            const rAx = bestCx - a.position.x;
            const rAz = bestCz - a.position.y;
            const rBx = bestCx - b.position.x;
            const rBz = bestCz - b.position.y;

            // Point velocities in right-handed +Y-up XZ: v_rot = (+ω * rz, -ω * rx).
            const vAx = a.velocity.x + a.angularVelocity * rAz;
            const vAz = a.velocity.y - a.angularVelocity * rAx;
            const vBx = b.velocity.x + b.angularVelocity * rBz;
            const vBz = b.velocity.y - b.angularVelocity * rBx;

            const rvx = vBx - vAx;
            const rvz = vBz - vAz;
            const vn = rvx * bestNx + rvz * bestNz;

            // Only apply impulse when touching edges are actually closing together (never repel!).
            if (vn < 0) {
              const raCrossN = rAz * bestNx - rAx * bestNz;
              const rbCrossN = rBz * bestNx - rBx * bestNz;
              const denomN =
                invSum +
                raCrossN * raCrossN * a.invInertia +
                rbCrossN * rbCrossN * b.invInertia;
              const jn = (-(1 + cfg.leafRestitution) * vn) / denomN;

              const tx = -bestNz;
              const tz = bestNx;
              const vt = rvx * tx + rvz * tz;
              const raCrossT = rAz * tx - rAx * tz;
              const rbCrossT = rBz * tx - rBx * tz;
              const denomT =
                invSum +
                raCrossT * raCrossT * a.invInertia +
                rbCrossT * rbCrossT * b.invInertia;
              const jt = THREE.MathUtils.clamp(
                -vt / denomT,
                -cfg.leafContactFriction * jn,
                cfg.leafContactFriction * jn,
              );

              const jx = jn * bestNx + jt * tx;
              const jz = jn * bestNz + jt * tz;

              a.velocity.x -= jx * invA;
              a.velocity.y -= jz * invA;
              b.velocity.x += jx * invB;
              b.velocity.y += jz * invB;

              // Physical off-center torque τ_y = r_z * J_x - r_x * J_z pivots leaves naturally around contact.
              a.angularVelocity = THREE.MathUtils.clamp(
                a.angularVelocity - (rAz * jx - rAx * jz) * a.invInertia,
                -1.6,
                1.6,
              );
              b.angularVelocity = THREE.MathUtils.clamp(
                b.angularVelocity + (rBz * jx - rBx * jz) * b.invInertia,
                -1.6,
                1.6,
              );

              if (vn < -0.004) {
                this.redirectCourse(a, cfg.leafCourseBlend);
                this.redirectCourse(b, cfg.leafCourseBlend);
              }
            }
          }
        }
      }

      // 3b. Drifting leaf ↔ floating lily pad exact rim contact.
      for (let i = 0; i < leafCount; i++) {
        const leaf = this.leaves[i];
        const circles = leaf.worldCircles;
        for (let pIdx = 0; pIdx < this.afloat.length; pIdx++) {
          const pad = this.afloat[pIdx];
          const bdx = leaf.position.x - pad.x;
          const bdz = leaf.position.y - pad.z;
          const maxBroad = leaf.boundRadius + pad.radius;
          if (bdx * bdx + bdz * bdz >= maxBroad * maxBroad) continue;

          let bestOverlap = 0;
          let bestNx = 1;
          let bestNz = 0;
          let bestCx = 0;
          let bestCz = 0;

          for (let cIdx = 0; cIdx < circles.length; cIdx++) {
            const c = circles[cIdx];
            const dx = c.x - pad.x;
            const dz = c.z - pad.z;
            const sumR = c.r + pad.radius;
            const distSq = dx * dx + dz * dz;
            if (distSq >= sumR * sumR) continue;

            const dist = Math.sqrt(distSq);
            const overlap = sumR - dist;
            if (overlap > bestOverlap) {
              bestOverlap = overlap;
              if (dist > 1e-5) {
                bestNx = dx / dist;
                bestNz = dz / dist;
              } else {
                bestNx = Math.cos(leaf.phase);
                bestNz = Math.sin(leaf.phase);
              }
              const contactOffset = pad.radius - overlap * 0.5;
              bestCx = pad.x + bestNx * contactOffset;
              bestCz = pad.z + bestNz * contactOffset;
            }
          }

          if (bestOverlap <= 0) continue;
          leaf.overlap = Math.max(leaf.overlap, bestOverlap);
          if (leaf.settling) bestOverlap *= slideShare;

          // The far heavier pad hardly gives way.
          const padShiftX = -bestNx * bestOverlap * 0.08;
          const padShiftZ = -bestNz * bestOverlap * 0.08;
          pad.x += padShiftX;
          pad.z += padShiftZ;

          const leafShiftX = bestNx * bestOverlap + padShiftX;
          const leafShiftZ = bestNz * bestOverlap + padShiftZ;
          leaf.position.x += leafShiftX;
          leaf.position.y += leafShiftZ;
          this.shiftLeafWorldCircles(leaf, leafShiftX, leafShiftZ);

          if (iter === 0 && !leaf.settling) {
            const rx = bestCx - leaf.position.x;
            const rz = bestCz - leaf.position.y;
            const vLeafX = leaf.velocity.x + leaf.angularVelocity * rz;
            const vLeafZ = leaf.velocity.y - leaf.angularVelocity * rx;
            const rvx = vLeafX - pad.velX;
            const rvz = vLeafZ - pad.velZ;
            const vn = rvx * bestNx + rvz * bestNz;

            if (vn < 0) {
              const padInvMass = 0.08 / pad.mass;
              const rCrossN = rz * bestNx - rx * bestNz;
              const denomN = leaf.invMass + padInvMass + rCrossN * rCrossN * leaf.invInertia;
              const jn = (-(1 + cfg.leafRestitution) * vn) / denomN;

              const tx = -bestNz;
              const tz = bestNx;
              const vt = rvx * tx + rvz * tz;
              const rCrossT = rz * tx - rx * tz;
              const denomT = leaf.invMass + padInvMass + rCrossT * rCrossT * leaf.invInertia;
              const jt = THREE.MathUtils.clamp(
                -vt / denomT,
                -cfg.leafContactFriction * jn,
                cfg.leafContactFriction * jn,
              );

              const jx = jn * bestNx + jt * tx;
              const jz = jn * bestNz + jt * tz;

              leaf.velocity.x += jx * leaf.invMass;
              leaf.velocity.y += jz * leaf.invMass;
              leaf.angularVelocity = THREE.MathUtils.clamp(
                leaf.angularVelocity + (rz * jx - rx * jz) * leaf.invInertia,
                -1.6,
                1.6,
              );

              // Subtle reciprocal push on the pad.
              pad.velX -= jx * padInvMass;
              pad.velZ -= jz * padInvMass;

              if (vn < -0.004) {
                this.redirectCourse(leaf, cfg.leafCourseBlend);
              }
            }
          }
        }
      }

      // 3c. Drifting leaf ↔ fountain stonework & shoreline boulders.
      for (let i = 0; i < leafCount; i++) {
        const leaf = this.leaves[i];
        if (fountain) {
          this.resolveStoneContact(
            leaf,
            fountain.stoneCenterX,
            fountain.stoneCenterZ,
            fountain.stoneRadius + 0.02,
            slideShare * 2,
            iter === 0,
          );
        }
        for (const stone of this.shorelineColliders) {
          this.resolveStoneContact(leaf, stone.x, stone.z, stone.radius + 0.02, slideShare * 2, iter === 0);
        }
      }
    }

    // 4. Lily pad meshes, colliders and shadows on the pond bed.
    this.poseLilyPads(dt, elapsedTime, bedShadowY);
    this.litter.update(dt, elapsedTime, this.windStrength);
    const sunReach = bounds.bedDepth * 0.36;
    this.drifts.update(
      dt,
      elapsedTime,
      this.windStrength,
      koiPositions,
      this.afloat,
      this.shadows,
      this.shadowOffsetX * sunReach,
      bedShadowY + 0.01,
      this.shadowOffsetZ * sunReach,
    );

    // 5. Sync post-collision drifting autumn leaf meshes and pond-bed shadows.
    const liftEase = 1 - Math.exp(-5 * dt);
    const shadowReach = bounds.bedDepth * 0.36;
    for (let idx = this.leaves.length - 1; idx >= 0; idx--) {
      const leaf = this.leaves[idx];
      const { pose, rocking } = leaf;
      if (leaf.settling && leaf.overlap < SETTLED_OVERLAP && leaf.landing < 0.1) leaf.settling = false;
      const restingLift = leaf.settling && leaf.overlap > 0 ? RESTING_LIFT : 0;
      // At touchdown it is still held up by its lean, so it may rise onto a pad at once.
      leaf.lift += (restingLift - leaf.lift) * (leaf.landing > 0.9 ? 1 : liftEase);
      const bobY = 0.02 + leaf.lift + Math.sin(elapsedTime * 1.8 + leaf.phase) * 0.005;
      pose.position.set(
        leaf.position.x,
        THREE.MathUtils.lerp(bobY, Math.max(bobY, leaf.landingY), leaf.landing),
        leaf.position.y,
      );
      PondFoliage.rock(rocking, falling.rockHz, falling.rockDecay, dt);
      let tiltX =
        Math.sin(elapsedTime * 1.4 + leaf.phase) * 0.04 +
        THREE.MathUtils.clamp(leaf.velocity.y * 0.16, -0.08, 0.08) +
        rocking.x;
      let tiltZ =
        Math.cos(elapsedTime * 1.2 + leaf.phase) * 0.04 -
        THREE.MathUtils.clamp(leaf.velocity.x * 0.16, -0.08, 0.08) +
        rocking.z;

      let slipped = false;
      if (leaf.sunken) {
        // One side soaks through and dips under, then the rest of the leaf slides after it.
        leaf.awashAge += dt;
        const share = Math.min(leaf.awashAge / leaf.awashTime, 1);
        const soaked = THREE.MathUtils.smoothstep(share, 0, 0.4);
        const slip = Math.max(share - SLIP_FROM, 0) / (1 - SLIP_FROM);
        slipped = share >= 1;
        const lean = sunken.awashTilt * (soaked + SLIP_LEAN * slip * slip);
        const side = leaf.awashSide - leaf.rotation;
        tiltX += Math.cos(side) * lean;
        tiltZ += Math.sin(side) * lean;
        pose.position.y =
          pose.position.y * (1 - soaked) - PondFoliage.slipDepth(leaf.scale) * slip * slip;
      }

      PondFoliage.floatPose(pose.quaternion, leaf.rotation, tiltX, tiltZ);
      if (leaf.flipped) pose.quaternion.multiply(STEM_FLIP);
      if (leaf.landing > 0) {
        // Flop from the touchdown pose down onto the water.
        pose.quaternion.slerp(leaf.landingQuaternion, leaf.landing);
      }
      if (leaf.sunken) this.sinkingLeaves.followAwash(leaf.sunken, pose);
      if (slipped) {
        this.letSink(idx);
        continue;
      }

      this.shadows.add(
        leaf.position.x + this.shadowOffsetX * shadowReach,
        bedShadowY + 0.01,
        leaf.position.y + this.shadowOffsetZ * shadowReach,
        leaf.rotation,
        leaf.scale * 1.05,
        FLOATING_SHADOW,
      );
    }

    this.drawFloatingLeaves();

    // 6. Leaves under water.
    this.sinkingLeaves.update(dt, bounds, koiPositions);
    this.sinkingLeaves.addShadows(this.shadows, this.shadowOffsetX, this.shadowOffsetZ);
    this.shadows.end();
  }

  /**
   * *Hanaikada*: the water's skin draws petals that float close to each other together, and they
   * ride on side by side. The pull is so weak that any koi, splash or outflow parts them again.
   */
  private gatherRafts(dt: number): void {
    const { petalGatherReach, petalGatherPull, raftGrip } = POND_CONFIG.foliage.sakuraFalling;
    const reach = petalGatherReach * looseSize(this.season, this.bounds);
    const pull = petalGatherPull * dt;
    const grip = 0.5 * (1 - Math.exp(-raftGrip * dt));
    const { leaves } = this;
    for (let i = 0; i < leaves.length; i++) {
      const a = leaves[i];
      if (!PondFoliage.gathers(a)) continue;
      for (let j = i + 1; j < leaves.length; j++) {
        const b = leaves[j];
        const dx = b.position.x - a.position.x;
        const dz = b.position.y - a.position.y;
        const dist = Math.hypot(dx, dz);
        if (dist >= reach || dist < 1e-3 || !PondFoliage.gathers(b)) continue;
        // Eases in at the edge of its reach.
        const near = Math.min(1, (reach - dist) / (0.25 * reach));
        const x = (dx / dist) * pull * near + (b.velocity.x - a.velocity.x) * grip * near;
        const z = (dz / dist) * pull * near + (b.velocity.y - a.velocity.y) * grip * near;
        a.velocity.x += x;
        a.velocity.y += z;
        b.velocity.x -= x;
        b.velocity.y -= z;
      }
    }
  }

  private static gathers(leaf: DriftingLeafItem): boolean {
    return !leaf.settling && !leaf.sunken && leaf.landing === 0;
  }

  /** Writes the floating leaves into their draw call, the highest last. */
  private drawFloatingLeaves(): void {
    const { drawOrder: order, leafMesh: mesh } = this;
    for (let i = 1; i < order.length; i++) {
      const leaf = order[i];
      let at = i;
      for (; at > 0 && order[at - 1].pose.position.y > leaf.pose.position.y; at--) order[at] = order[at - 1];
      order[at] = leaf;
    }
    const count = Math.min(order.length, MOST_FLOATING);
    for (let i = 0; i < count; i++) {
      const { pose, scale, layer } = order[i];
      this.tmpMatrix.compose(pose.position, pose.quaternion, this.tmpVec.setScalar(scale));
      mesh.setMatrixAt(i, this.tmpMatrix);
      this.leafLayer.setX(i, layer);
    }
    mesh.count = count;
    mesh.visible = count > 0;
    mesh.instanceMatrix.needsUpdate = true;
    this.leafLayer.needsUpdate = true;
  }

  /** Pads bob and rock on the water, the more the rougher the weather makes it. */
  private poseLilyPads(dt: number, time: number, shadowY: number): void {
    const { lilyPadDrift: drift, wetness } = POND_CONFIG.foliage;
    const rough = THREE.MathUtils.smoothstep(this.windStrength, 0.16, 0.95);
    const bobbing = drift.bobCalm + drift.bobStorm * rough;
    const swaying = drift.rockCalm + drift.rockStorm * rough;
    const sunReach = this.bounds.bedDepth * 0.36;
    this.padShadows.begin();
    for (const pad of this.afloat) {
      const { mesh, rocking, phase, yaw } = pad;
      mesh.position.set(pad.x, 0.026 + bobbing * Math.sin(time * 1.3 + phase), pad.z);
      PondFoliage.rock(rocking, wetness.padHz, wetness.padDecay, dt);
      const tiltX = Math.sin(time * 1.1 + phase) * swaying + pad.velZ * 0.14 + rocking.x;
      const tiltZ = Math.cos(time * 0.95 + phase) * swaying - pad.velX * 0.14 + rocking.z;
      PondFoliage.floatPose(mesh.quaternion, yaw, tiltX, tiltZ);
      // Water on it runs to the low side (downhill is (-tiltZ, tiltX), turned into pad space).
      pad.pools.update(
        dt,
        this.wetness.poolLevel,
        -tiltZ * Math.cos(yaw) - tiltX * Math.sin(yaw),
        -tiltZ * Math.sin(yaw) + tiltX * Math.cos(yaw),
      );
      // The floor is seen further out than the surface: the shadow fades before its pad is gone.
      const inView = THREE.MathUtils.smoothstep(this.padDrift.insetOf(pad), -pad.radius, 0.6);
      this.padShadows.add(
        pad.x + this.shadowOffsetX * sunReach,
        shadowY,
        pad.z + this.shadowOffsetZ * sunReach,
        yaw,
        pad.scale * PAD_SHADOW_SCALE,
        PAD_SHADOW * inView,
      );
    }
    this.padShadows.end();
    this.syncPadColliders();
  }

  private syncPadColliders(): void {
    for (let i = 0; i < this.afloat.length; i++) {
      this.lilyPadColliders[i].x = this.afloat[i].x;
      this.lilyPadColliders[i].z = this.afloat[i].z;
    }
  }

  /**
   * Keeps a floating leaf off a round stone standing out of the water, touching with its painted
   * outline and turning around the contact point. Settling leaves only slide by `slideShare`.
   */
  private resolveStoneContact(
    leaf: DriftingLeafItem,
    stoneX: number,
    stoneZ: number,
    stoneR: number,
    slideShare: number,
    applyImpulse: boolean,
  ): void {
    const bdx = leaf.position.x - stoneX;
    const bdz = leaf.position.y - stoneZ;
    const maxBroad = leaf.boundRadius + stoneR;
    if (bdx * bdx + bdz * bdz >= maxBroad * maxBroad) return;

    let bestOverlap = 0;
    let bestNx = 0;
    let bestNz = 0;
    let bestCx = 0;
    let bestCz = 0;
    for (const c of leaf.worldCircles) {
      const dx = c.x - stoneX;
      const dz = c.z - stoneZ;
      const sumR = c.r + stoneR;
      const distSq = dx * dx + dz * dz;
      if (distSq >= sumR * sumR) continue;

      const dist = Math.sqrt(distSq);
      const overlap = sumR - dist;
      if (overlap <= bestOverlap) continue;
      bestOverlap = overlap;
      // Dead centre: leave toward the middle of the pond.
      const toMiddle = Math.hypot(stoneX, stoneZ) || 1;
      bestNx = dist > 1e-5 ? dx / dist : -stoneX / toMiddle;
      bestNz = dist > 1e-5 ? dz / dist : -stoneZ / toMiddle;
      const contactOffset = stoneR - overlap * 0.5;
      bestCx = stoneX + bestNx * contactOffset;
      bestCz = stoneZ + bestNz * contactOffset;
    }

    if (bestOverlap <= 0) return;
    leaf.overlap = Math.max(leaf.overlap, bestOverlap);
    if (leaf.settling) bestOverlap *= slideShare;

    const shiftX = bestNx * bestOverlap;
    const shiftZ = bestNz * bestOverlap;
    leaf.position.x += shiftX;
    leaf.position.y += shiftZ;
    this.shiftLeafWorldCircles(leaf, shiftX, shiftZ);
    if (!applyImpulse || leaf.settling) return;

    const cfg = POND_CONFIG.foliage;
    const rx = bestCx - leaf.position.x;
    const rz = bestCz - leaf.position.y;
    const vLeafX = leaf.velocity.x + leaf.angularVelocity * rz;
    const vLeafZ = leaf.velocity.y - leaf.angularVelocity * rx;
    const vn = vLeafX * bestNx + vLeafZ * bestNz;
    if (vn >= 0) return;

    const rCrossN = rz * bestNx - rx * bestNz;
    const denomN = leaf.invMass + rCrossN * rCrossN * leaf.invInertia;
    const jn = (-(1 + cfg.leafRestitution) * vn) / denomN;

    const tx = -bestNz;
    const tz = bestNx;
    const vt = vLeafX * tx + vLeafZ * tz;
    const rCrossT = rz * tx - rx * tz;
    const denomT = leaf.invMass + rCrossT * rCrossT * leaf.invInertia;
    const jt = THREE.MathUtils.clamp(
      -vt / denomT,
      -cfg.leafContactFriction * jn,
      cfg.leafContactFriction * jn,
    );

    const jx = jn * bestNx + jt * tx;
    const jz = jn * bestNz + jt * tz;
    leaf.velocity.x += jx * leaf.invMass;
    leaf.velocity.y += jz * leaf.invMass;
    leaf.angularVelocity = THREE.MathUtils.clamp(
      leaf.angularVelocity + (rz * jx - rx * jz) * leaf.invInertia,
      -1.6,
      1.6,
    );
    if (vn < -0.004) this.redirectCourse(leaf, cfg.leafCourseBlend);
  }

  /** A gust runs over the stones and may take a leaf or two with it. */
  private stirLitter(): void {
    const { liftWind, liftChance, liftMost } = POND_CONFIG.autumn.litter;
    if (this.season !== SEASON_LEAVES.autumn || this.windStrength < liftWind || Math.random() > liftChance) return;
    const count = 1 + Math.floor(Math.random() * liftMost);
    for (let i = 0; i < count; i++) {
      this.fallingLeaves.blowOff(() => this.litter.lift(this.windDirX, this.windDirZ, this.windStrength));
    }
  }

  public applyMood(atm: AtmosphereState): void {
    this.rainStrength = atm.rainStrength;
    [this.shadowOffsetX, this.shadowOffsetZ] = atm.shadowOffset;
    this.shadows.applyAtmosphere(atm);
    this.padShadows.applyAtmosphere(atm);
    this.branches.applyMood(atm);
    this.litter.applyAtmosphere(atm);
    this.wetness.applyAtmosphere(atm);
    this.sinkingLeaves.applyAtmosphere(atm);
    const light = 1 - POND_CONFIG.foliage.lilyPadNightDim * atm.nightFactor;
    for (const material of this.lilyPadMaterials) material.color.setScalar(light);
  }

  public dispose(): void {
    this.branches.dispose();
    this.fallingLeaves.dispose();
    this.sinkingLeaves.dispose();
    this.litter.dispose();
    this.drifts.dispose();
    this.shadows.dispose();
    this.padShadows.dispose();
    this.wetness.dispose();
    for (const t of this.disposableTextures) t.dispose();
    for (const t of [...this.padTextures, this.loose.uLoose.value]) t.dispose();
    this.leafMesh.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const g of this.disposableGeometries) g.dispose();
  }

  /**
   * Picks leaves that have soaked up enough water to go under: small ones when their time has come,
   * the longest-floating one of any size when the water gets crowded.
   */
  private soakLeaves(dt: number, bounds: PondBounds): void {
    const cfg = this.season;
    let awash = 0;
    for (const leaf of this.leaves) {
      leaf.afloat += dt;
      if (leaf.sunken) awash++;
    }
    const crowded = this.leaves.length > cfg.falling.maxFloating;
    const spare = this.leaves.length - awash - cfg.sunken.minFloating;
    if (awash >= cfg.sunken.maxAwash || (!crowded && spare <= 0)) return;
    const index = this.leaves.findIndex(
      (leaf) => !leaf.sunken && !leaf.settling && leaf.landing === 0 && (crowded || leaf.afloat >= leaf.soaksAfter),
    );
    if (index < 0) return;
    const leaf = this.leaves[index];
    const inView =
      Math.abs(leaf.position.x) < pondHalfWidthAtZ(bounds, leaf.position.y) + leaf.boundRadius &&
      leaf.position.y > bounds.topZ - leaf.boundRadius &&
      leaf.position.y < bounds.bottomZ + leaf.boundRadius;
    if (!inView) {
      // Nobody sees it go; one that is not in the way may drift back in first.
      if (crowded) this.removeFloatingLeaf(index);
      return;
    }
    leaf.sunken = this.sinkingLeaves.startAwash(leaf.layer, leaf.scale);
    leaf.awashAge = 0;
    leaf.awashTime = THREE.MathUtils.lerp(cfg.sunken.awashMin, cfg.sunken.awashMax, Math.random());
  }

  /** How deep a leaf has to go for its last edge to be under water. */
  private static slipDepth(scale: number): number {
    const lean = POND_CONFIG.foliage.sunken.awashTilt * (1 + SLIP_LEAN);
    return (STEM_REACH * Math.sin(lean) + LEAF_CURL * STEM_REACH * STEM_REACH) * scale + 0.012;
  }

  /** The last edge is under: the leaf sinks with the momentum it slipped away with. */
  private letSink(index: number): void {
    const leaf = this.leaves[index];
    const { sunken } = leaf;
    if (!sunken) return;
    const cfg = this.season.sunken;
    const slipTime = leaf.awashTime * (1 - SLIP_FROM);
    const leanRate = (2 * cfg.awashTilt * SLIP_LEAN) / slipTime;
    const side = leaf.awashSide - leaf.rotation;
    this.sinkingLeaves.letSink(
      sunken,
      this.tmpVec.set(leaf.velocity.x, (-2 * PondFoliage.slipDepth(leaf.scale)) / slipTime, leaf.velocity.y),
      this.tmpSpin.set(Math.cos(side) * leanRate, leaf.angularVelocity, Math.sin(side) * leanRate),
    );
    leaf.sunken = null;
    this.events.onLeafSplash(leaf.position.x, leaf.position.y, cfg.slipSplash, 0);
    this.removeFloatingLeaf(index);
  }

  private removeFloatingLeaf(index: number): void {
    const [leaf] = this.leaves.splice(index, 1);
    if (leaf.sunken) this.sinkingLeaves.release(leaf.sunken);
    this.drawOrder.splice(this.drawOrder.indexOf(leaf), 1);
  }

  /** Transforms a leaf's local silhouette sub-circles into world XZ coordinates without allocations. */
  private updateLeafWorldCircles(leaf: DriftingLeafItem): void {
    const cosR = Math.cos(leaf.rotation);
    const sinR = Math.sin(leaf.rotation);
    const px = leaf.position.x;
    const pz = leaf.position.y;
    const s = leaf.scale;
    const locals = leaf.localCircles;
    const worlds = leaf.worldCircles;
    for (let k = 0; k < locals.length; k++) {
      const lc = locals[k];
      const wc = worlds[k];
      const lx = lc.x * s;
      const lz = lc.z * s;
      wc.x = px + lx * cosR + lz * sinR;
      wc.z = pz - lx * sinR + lz * cosR;
      wc.r = lc.r * s;
    }
  }

  /** Translates a leaf's cached world-space sub-circles in place after positional separation. */
  private shiftLeafWorldCircles(leaf: DriftingLeafItem, dx: number, dz: number): void {
    const worlds = leaf.worldCircles;
    for (let k = 0; k < worlds.length; k++) {
      worlds[k].x += dx;
      worlds[k].z += dz;
    }
  }

  /** Gently adapts a leaf's subtle drift heading toward its post-contact or wake-deflected motion. */
  private redirectCourse(leaf: DriftingLeafItem, blend: number): void {
    const speed = Math.hypot(leaf.velocity.x, leaf.velocity.y);
    if (speed < 0.015) return;
    const targetAngle = Math.atan2(leaf.velocity.y, leaf.velocity.x);
    const diff = Math.atan2(
      Math.sin(targetAngle - leaf.courseAngle),
      Math.cos(targetAngle - leaf.courseAngle),
    );
    leaf.courseAngle += diff * blend;
  }

  // =========================================================================
  // Lily Pads (Suiren) Construction
  // =========================================================================
  private static createPadTextures(canvases: readonly HTMLCanvasElement[]): THREE.Texture[] {
    return canvases.map((canvas) => {
      const tex = createPaintedTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return tex;
    });
  }

  /** `firstLayer`: layer of the first pad painting in the drop map. */
  private buildLilyPads(canvases: readonly HTMLCanvasElement[], firstLayer: number): void {
    const padTextures = PondFoliage.createPadTextures(canvases);
    this.padTextures = padTextures;

    const padGeo = new THREE.PlaneGeometry(1.15, 1.15, 6, 6);
    padGeo.rotateX(-Math.PI / 2);
    // Subtle botanical cupped rim lift.
    const pos = padGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const r = Math.hypot(pos.getX(i), pos.getZ(i));
      pos.setY(i, Math.pow(r, 2.2) * 0.065);
    }
    padGeo.computeVertexNormals();

    this.disposableGeometries.push(padGeo);

    const budGeo = this.lotusBud;
    const budMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.6,
      side: THREE.DoubleSide,
    });
    this.disposableGeometries.push(this.lotusBud, this.seedHead);
    this.disposableMaterials.push(budMat);
    this.lilyPadMaterials.push(budMat);

    POND_CONFIG.foliage.lilyPads.forEach(([, , scale, yaw, bud], i) => {
      const painting = i % canvases.length;
      const pools = new LilyPadPools(
        padTextures[painting],
        painting === 0 ? 0.56 : 0.62,
        firstLayer + painting,
        this.wetness.uniforms,
        i,
      );
      this.disposableMaterials.push(pools.material);
      this.lilyPadMaterials.push(pools.material);
      const mesh = new THREE.Mesh(padGeo, pools.material);
      mesh.scale.setScalar(scale);
      mesh.renderOrder = 12;

      // Some carry a small closed lotus bud.
      if (bud) {
        const flower = new THREE.Mesh(budGeo, budMat);
        // Leaning well over from the pad's rim, so its teardrop shape shows from above.
        flower.position.set(0.3, 0.02, -0.26);
        flower.rotation.set(-0.95, i * 1.3, -0.35);
        flower.renderOrder = 13;
        mesh.add(flower);
      }

      this.surfaceGroup.add(mesh);
      this.lilyPads.push({
        mesh,
        pools,
        rocking: { x: 0, z: 0, velX: 0, velZ: 0 },
        scale,
        phase: i * 1.43,
        radius: POND_CONFIG.foliage.lilyPadCollisionRadius * scale,
        mass: scale * scale,
        x: 0,
        z: 0,
        velX: 0,
        velZ: 0,
        yaw,
        spin: 0,
        afloat: true,
      });
    });
  }

  /** The season's paintings alternate over the pads that are there. `firstLayer`: as for `buildLilyPads()`. */
  private paintPads(firstLayer: number): void {
    let next = 0;
    for (const { pools, afloat } of this.lilyPads) {
      // The hidden ones too, or they would go on holding a painting that is about to be disposed.
      const painting = afloat ? next++ % this.padTextures.length : 0;
      pools.setPainting(this.padTextures[painting], firstLayer + painting);
    }
  }

  /**
   * All pads with their buds in the warm seasons. In winter two small, weathered ones without; the
   * others wait out of sight where they are, and nothing on the pond minds them.
   */
  private dressPads(season: PondSeason): void {
    const { indices, scale: share } = POND_CONFIG.winter.pads;
    const winter = season === 'winter';
    const before = this.afloat.length;
    this.lilyPads.forEach((pad, i) => {
      const [, , full, , bud] = POND_CONFIG.foliage.lilyPads[i];
      pad.afloat = !winter || indices.includes(i);
      pad.scale = winter ? full * share : full;
      pad.radius = pad.afloat ? POND_CONFIG.foliage.lilyPadCollisionRadius * pad.scale : 0;
      pad.mass = pad.scale * pad.scale;
      pad.mesh.visible = pad.afloat;
      pad.mesh.scale.setScalar(pad.scale);
      if (bud) {
        const flower = pad.mesh.children[0] as THREE.Mesh;
        flower.visible = !winter;
        flower.geometry = season === 'autumn' ? this.seedHead : this.lotusBud;
      }
    });
    this.afloat = this.lilyPads.filter((pad) => pad.afloat);
    this.lilyPadColliders.length = 0;
    for (const { x, z, scale } of this.afloat) this.lilyPadColliders.push({ x, z, radius: 0.54 * scale });
    // Back in the water, they may lie on one of the two that have drifted on.
    if (before > 0 && before !== this.afloat.length) this.padDrift.settle(1, 0);
  }

  /** Where the pads float when the app opens, clear of each other, the fountain and the boulders. */
  private layoutLilyPads(): void {
    const { bounds } = this;
    // Very narrow screens spread the corner cluster over at least 1.95 x 3.6 half-extents (partly
    // off-screen); the other pads stay where they are.
    const spreadX = Math.max(1, 1.95 / bounds.halfWidth);
    const spreadZ = Math.max(1, 3.6 / bounds.halfHeight);
    POND_CONFIG.foliage.lilyPads.forEach(([u, v], i) => {
      const p = pondXZFromNorm(bounds, u, v, this.tmpAnchor);
      const pad = this.lilyPads[i];
      pad.x = p.x * (Math.abs(u) > 0.4 && Math.abs(v) > 0.4 ? spreadX : 1);
      pad.z = p.z * spreadZ;
    });
    this.padDrift.settle(1.04, POND_CONFIG.foliage.lilyPadDrift.stoneGap);
    this.syncPadColliders();
  }

  /** A slender closed lotus bud on a short stalk: overlapping petals, cream at the foot, blush tips. */
  private static createLotusBudGeometry(): THREE.BufferGeometry {
    const cream = new THREE.Color(0xf3e6cf);
    const blush = new THREE.Color(0xdba394);
    const sepal = new THREE.Color(0x76804a);
    const color = new THREE.Color();
    // [height, radius] from the stalk over the swelling bud to its pointed tip.
    const profile: ReadonlyArray<readonly [number, number]> = [
      [0, 0.012], [0.07, 0.012], [0.085, 0.03], [0.12, 0.052], [0.165, 0.062],
      [0.21, 0.056], [0.255, 0.04], [0.29, 0.02], [LOTUS_BUD_HEIGHT, 0.002],
    ];
    const cols = 20;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    profile.forEach(([y, radius], i) => {
      const s = Math.max(0, (y - 0.085) / 0.23);
      for (let j = 0; j <= cols; j++) {
        const a = (j / cols) * Math.PI * 2;
        // Five petal edges winding up the bud.
        const fold = Math.pow(0.5 + 0.5 * Math.cos(a * 5 + s * 2.4), 6);
        const r = radius * (1 + 0.07 * fold);
        positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
        color.copy(cream).lerp(blush, Math.pow(s, 1.3) * 0.85).multiplyScalar(1 - 0.3 * fold);
        color.lerp(sepal, 1 - THREE.MathUtils.smoothstep(s, 0.02, 0.3));
        colors.push(color.r, color.g, color.b);
        if (i > 0 && j > 0) {
          const k = i * (cols + 1) + j;
          const below = k - cols - 1;
          indices.push(below - 1, k - 1, below, below, k - 1, k);
        }
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  // =========================================================================
  // Drifting Leaves: Autumn Ginkgo (Ichō) & Japanese Maple (Momiji), or Cherry Petals (Hanabira)
  // =========================================================================
  /** Paints everything a season needs, once. */
  private static paintSeason(season: PondSeason): SeasonArt {
    const pads = PAD_PAINTINGS[season].map((painting) => PondFoliage.paintLilyPadCanvas(painting));
    if (season === 'sakura') {
      const { petal, blossom } = paintSakuraLooseCanvases();
      return {
        canopy: { ginkgo: [], momiji: [], sakura: paintSakuraClusterCanvases(), blooms: paintSakuraBloomCanvases() },
        leaves: { ginkgo: [], momiji: [], sakuraPetal: petal, sakuraBlossom: blossom },
        pads,
      };
    }
    if (season === 'winter') {
      return {
        canopy: { ginkgo: [], momiji: [], sakura: [], blooms: [] },
        leaves: { ginkgo: [], momiji: [], sakuraPetal: [], sakuraBlossom: [] },
        pads,
      };
    }
    // The same leaves hang on the boughs, fall, float and sink.
    const { ginkgo, momiji } = PondFoliage.paintLeafCanvases();
    return {
      canopy: { ginkgo, momiji, sakura: [], blooms: [] },
      leaves: { ginkgo, momiji, sakuraPetal: [], sakuraBlossom: [] },
      pads,
    };
  }

  /**
   * What the rain falls on: what hangs on the boughs comes first (the canopy's shader counts from
   * 0), then the loose leaves, unless they are the same paintings.
   */
  private static wetCanvases({ canopy, leaves, pads }: SeasonArt): WetCanvases {
    return {
      blooms: canopy.blooms,
      leaves: [...leaves.ginkgo, ...leaves.momiji],
      petals: [...leaves.sakuraPetal, ...leaves.sakuraBlossom],
      pads,
    };
  }

  private static firstPadLayer({ blooms, leaves, petals }: WetCanvases): number {
    return blooms.length + leaves.length + petals.length;
  }

  /** The loose leaves come right before the pads. */
  private static firstLooseLayer(wet: WetCanvases, loose: readonly HTMLCanvasElement[]): number {
    return PondFoliage.firstPadLayer(wet) - loose.length;
  }

  /** Where each kind's paintings are among all loose leaves of the season. */
  private paintingsOf({ leaves }: SeasonArt): LeafPaintings {
    let next = 0;
    const layers = { ginkgo: 0, momiji: 0, sakuraPetal: 0, sakuraBlossom: 0 };
    const variants = { ...layers };
    for (const kind of Object.keys(leaves) as LeafKind[]) {
      layers[kind] = next;
      variants[kind] = leaves[kind].length;
      next += leaves[kind].length;
    }
    return { season: this.season, layers, variants };
  }

  /** The autumn leaves. */
  private static paintLeafCanvases(): Record<'ginkgo' | 'momiji', HTMLCanvasElement[]> {
    return {
      ginkgo: [
        { light: '#ecc14e', deep: '#bd8529' }, // clear gold
        { light: '#d6a53e', deep: '#9a6e24' }, // old gold
        { light: '#f5d873', deep: '#d09c38' }, // pale yellow, the sun in it
      ].map(paintGinkgoLeafCanvas),
      momiji: [
        { centre: '#db6e5e', mid: '#bd403b', tip: '#7c2226' }, // sunlit coral-scarlet
        { centre: '#b02d30', mid: '#821920', tip: '#4a0d14' }, // deep crimson
        { centre: '#e8a553', mid: '#cd682d', tip: '#8c301b' }, // vermilion-amber
        { centre: '#8c2a28', mid: '#64191c', tip: '#3a0e10' }, // wine-burgundy, in the shade
        { centre: '#f2cd66', mid: '#e39a35', tip: '#b8481f' }, // golden orange, red at the tips
        { centre: '#c3c35c', mid: '#a9a03c', tip: '#c98432' }, // the last green, turning yellow
      ].map(paintMomijiLeafCanvas),
    };
  }

  private createLeafMaterial(): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      transparent: true,
      alphaTest: 0.14,
      roughness: 0.62,
      metalness: 0.02,
      side: THREE.DoubleSide,
      // Drawn in two passes, back faces count as front faces and lose their paler underside.
      forceSinglePass: true,
    });
    patchFloatingLeaf(material, this.loose, this.wetness.uniforms, LEAF_CURL * LEAF_PLANE_SIZE);
    this.disposableMaterials.push(material);
    return material;
  }

  private createLeafGeometry(): THREE.PlaneGeometry {
    const leafGeo = new THREE.PlaneGeometry(LEAF_PLANE_SIZE, LEAF_PLANE_SIZE, 3, 3);
    leafGeo.rotateX(-Math.PI / 2);
    // Gentle organic curl along leaf edges so leaves look lightweight and dry on the water.
    const pos = leafGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, (x * x + z * z) * LEAF_CURL);
    }
    leafGeo.computeVertexNormals();
    return leafGeo;
  }

  /** Adds a floating leaf; with `landing` it starts in its touchdown pose and settles flat. */
  private createFloatingLeaf(
    kind: LeafKind,
    variant: number,
    scale: number,
    x: number,
    z: number,
    rotation: number,
    landing: Readonly<LeafLanding> | null = null,
    flipped = false,
    rand: () => number = Math.random,
  ): DriftingLeafItem {
    const layer = this.paintings.layers[kind] + (variant % this.paintings.variants[kind]);
    const localCircles = LEAF_SHAPES[kind];
    const spinSpeed = (rand() - 0.5) * 0.08;
    const courseAngle = rand() * Math.PI * 2;
    const { falling, sunken } = this.season;
    const courseSpeed = falling.courseSpeed[0] + rand() * falling.courseSpeed[1];
    const soaks = scale <= sunken.smallScaleMax && rand() < sunken.smallSoakChance;
    // The first leaves have been afloat for a while already.
    const afloat = landing ? 0 : rand() * sunken.soakMax * 0.7;
    const landingQuaternion = new THREE.Quaternion();
    if (landing) {
      landingQuaternion.copy(landing.quaternion);
    } else {
      landingQuaternion.setFromAxisAngle(UP, rotation);
    }

    const leaf: DriftingLeafItem = {
      pose: { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() },
      kind,
      layer,
      phase: rand() * Math.PI * 2,
      spinSpeed,
      localCircles,
      worldCircles: localCircles.map(() => ({ x: 0, z: 0, r: 0 })),
      boundRadius: 0,
      invMass: 1,
      invInertia: 1,
      courseSpeed,
      courseAngle,
      angularVelocity: spinSpeed,
      position: new THREE.Vector2(x, z),
      velocity: new THREE.Vector2(
        Math.cos(courseAngle) * courseSpeed,
        Math.sin(courseAngle) * courseSpeed,
      ),
      rotation,
      scale,
      flipped,
      landing: landing ? 1 : 0,
      landingQuaternion,
      landingY: landing ? landing.position.y : 0,
      settling: landing !== null,
      overlap: 0,
      lift: 0,
      flopPending: false,
      rocking: { x: 0, z: 0, velX: 0, velZ: 0 },
      afloat,
      soaksAfter: soaks ? THREE.MathUtils.lerp(sunken.soakMin, sunken.soakMax, rand()) : Infinity,
      sunken: null,
      awashAge: 0,
      awashTime: 1,
      awashSide: rand() * Math.PI * 2,
    };
    this.sizeLeaf(leaf, scale);
    this.leaves.push(leaf);
    this.drawOrder.push(leaf);
    return leaf;
  }

  /** Gives a floating leaf its size, and with it its outline and weight. */
  private sizeLeaf(leaf: DriftingLeafItem, scale: number): void {
    leaf.scale = scale;
    leaf.localCircles.forEach(({ r }, i) => (leaf.worldCircles[i].r = r * scale));
    leaf.boundRadius = BOUND_RADII[leaf.kind] * scale;
    const mass = scale * scale;
    // Flat floating leaf rotational inertia (gyration radius 0.105*scale incl. added water inertia).
    const gyration = 0.105 * scale;
    leaf.invMass = 1 / mass;
    leaf.invInertia = 1 / (mass * gyration * gyration);
    this.updateLeafWorldCircles(leaf);
  }

  /** The leaves already afloat when the season begins. */
  private strewFloatingLeaves(bounds: PondBounds): void {
    let seed = 8821;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const approxFountainX = bounds.topHalfWidth - 0.55;
    const approxFountainZ = bounds.topZ + 0.55;
    const approxFountainR = POND_CONFIG.fountain.stoneObstacleRadius + 0.35;

    const isClearSpawn = (cx: number, cz: number, boundRadius: number, margin: number): boolean => {
      if (Math.hypot(cx - approxFountainX, cz - approxFountainZ) < approxFountainR + boundRadius + margin) {
        return false;
      }
      for (const stone of this.shorelineColliders) {
        if (Math.hypot(cx - stone.x, cz - stone.z) < stone.radius + boundRadius + margin) return false;
      }
      for (const pad of this.afloat) {
        if (Math.hypot(cx - pad.x, cz - pad.z) < pad.radius + boundRadius + margin) {
          return false;
        }
      }
      for (const other of this.leaves) {
        if (
          Math.hypot(cx - other.position.x, cz - other.position.y) <
          other.boundRadius + boundRadius + margin
        ) {
          return false;
        }
      }
      return true;
    };

    const spawnLeaf = (kind: LeafKind, index: number) => {
      const [smallest, spread] = LEAF_SCALES[kind];
      const scale = (smallest + rand() * spread) * looseSize(this.season, bounds);
      const boundRadius = BOUND_RADII[kind] * scale;

      const pos = { x: 0, z: 0 };
      const samplePos = () => {
        const u = (rand() * 2 - 1) * 0.92;
        return pondXZFromNorm(bounds, u, (rand() * 2 - 1) * 0.92, pos);
      };
      // Some petals already lie in a raft: right beside one that floats.
      const { rafts } = this.season;
      const { raftShare } = POND_CONFIG.foliage.sakuraFalling;
      const mate = rafts && this.leaves.length > 0 && rand() < raftShare
        ? this.leaves[Math.floor(rand() * this.leaves.length)]
        : null;
      const besideMate = (other: DriftingLeafItem) => {
        const angle = rand() * Math.PI * 2;
        const apart = other.boundRadius + boundRadius;
        pos.x = other.position.x + Math.cos(angle) * apart;
        pos.z = other.position.y + Math.sin(angle) * apart;
        return pos;
      };
      let { x, z } = samplePos();
      for (let attempt = 0; attempt < 48; attempt++) {
        const joining = mate !== null && attempt < 16;
        const { x: candX, z: candZ } = joining ? besideMate(mate) : samplePos();
        if (isClearSpawn(candX, candZ, boundRadius, joining ? -0.01 : attempt < 28 ? 0.14 : 0.03)) {
          x = candX;
          z = candZ;
          break;
        }
      }

      const rotation = rand() * Math.PI * 2;
      this.createFloatingLeaf(kind, index, scale, x, z, rotation, null, false, rand);
    };

    this.season.kinds.forEach((kind, k) => {
      for (let i = 0; i < this.season.afloat[k]; i++) spawnLeaf(kind, i);
    });
  }

  // =========================================================================
  // Procedural Naturalistic Botanical Canvas Textures
  // =========================================================================
  private static paintLilyPadCanvas(painting: PadPainting): HTMLCanvasElement {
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
    [0.0, 0.5, 0.86, 1.0].forEach((stop, i) => grad.addColorStop(stop, painting.gradient[i]));
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.clip();
    // Subtle upturned suiren outer margin along the pad perimeter (reddish bronze in autumn).
    ctx.strokeStyle = painting.margin;
    ctx.lineWidth = 5.0;
    ctx.stroke();

    // Natural organic chlorophyll mottling & subtle aged bronze blotches.
    let s = painting.seed;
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
      const { bronze, mottle } = painting;
      mg.addColorStop(0, bronze && d > baseR * 0.55 && rnd() > 0.45 ? bronze : mottle);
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

      ctx.strokeStyle = `rgba(${painting.veins ?? '182, 214, 134'}, 0.38)`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(mx, my, ex, ey);
      ctx.stroke();

      noteRib(ctx, [[cx + (mx - cx) * 0.4, cy + (my - cy) * 0.4], [mx, my], [ex, ey]], 0);

      // Forked secondary venation near outer margin.
      ctx.strokeStyle = `rgba(${painting.veins ?? '182, 214, 134'}, 0.24)`;
      ctx.lineWidth = 1.0;
      for (const side of [-1, 1]) {
        const fa = a + bend * 0.6 + side * 0.14;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(cx + Math.cos(fa) * baseR * 0.93, cy + Math.sin(fa) * baseR * 0.93);
        ctx.stroke();
      }
    }

    if (painting.decay) PondFoliage.paintDecay(ctx, painting, baseR);

    // Center petiole dimple shadow.
    const dimple = ctx.createRadialGradient(cx, cy, 1, cx, cy, 10);
    dimple.addColorStop(0, 'rgba(14, 24, 12, 0.6)');
    dimple.addColorStop(1, 'rgba(14, 24, 12, 0)');
    ctx.fillStyle = dimple;
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return canvas;
  }

  /** Dead brown patches eating inward from the rim, and a few small holes. */
  private static paintDecay(ctx: CanvasRenderingContext2D, painting: PadPainting, baseR: number): void {
    const rng = createRng(painting.seed * 31);
    const c = ctx.canvas.width * 0.5;
    const blot = (x: number, y: number, r: number): void => {
      ctx.beginPath();
      const turn = rng() * 6.28;
      for (let i = 0; i <= 18; i++) {
        const a = (i / 18) * Math.PI * 2;
        const ragged = r * (0.78 + 0.2 * Math.sin(a * 3 + turn) + 0.13 * Math.sin(a * 7 + turn * 2));
        ctx.lineTo(x + Math.cos(a) * ragged, y + Math.sin(a) * ragged);
      }
      ctx.closePath();
    };
    for (let i = 0; i < painting.decay!; i++) {
      const a = 0.4 + rng() * (Math.PI * 2 - 0.8);
      const r = baseR * (0.1 + 0.15 * rng());
      const d = baseR * (0.82 + 0.16 * rng());
      const [x, y] = [c + Math.cos(a) * d, c + Math.sin(a) * d];
      blot(x, y, r * 1.25);
      ctx.fillStyle = 'rgba(214, 168, 72, 0.4)'; // yellow halo round it
      ctx.fill();
      blot(x, y, r);
      ctx.fillStyle = 'rgba(92, 54, 26, 0.86)';
      ctx.fill();
      blot(x + Math.cos(a) * r * 0.3, y + Math.sin(a) * r * 0.3, r * 0.6);
      ctx.fillStyle = 'rgba(56, 34, 20, 0.7)';
      ctx.fill();
      if (rng() < 0.55) {
        // Torn out at the rim.
        ctx.globalCompositeOperation = 'destination-out';
        blot(c + Math.cos(a) * baseR * 1.02, c + Math.sin(a) * baseR * 1.02, r * 0.55);
        ctx.fillStyle = '#000';
        ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
      }
    }
    for (let i = 0; i < painting.decay! * 2; i++) {
      const a = 0.4 + rng() * (Math.PI * 2 - 0.8);
      const d = baseR * (0.25 + 0.6 * rng());
      blot(c + Math.cos(a) * d, c + Math.sin(a) * d, 2 + rng() * 3.4);
      ctx.fillStyle = 'rgba(78, 46, 24, 0.7)';
      ctx.fill();
    }
  }

  /** A lotus' dry seed head on its stalk, where the bud was: a flat-topped cup with its seeds in holes. */
  private static createSeedHeadGeometry(): THREE.BufferGeometry {
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const color = new THREE.Color();
    const stalk = new THREE.Color(0x6a5a34);
    const cup = new THREE.Color(0x8a6636);
    const face = new THREE.Color(0xa8854c);
    const top = LOTUS_BUD_HEIGHT;
    const profile: ReadonlyArray<readonly [number, number, THREE.Color]> = [
      [0, 0.013, stalk], [top - 0.12, 0.013, stalk], [top - 0.1, 0.03, cup], [top - 0.05, 0.064, cup],
      [top - 0.008, 0.088, cup], [top, 0.084, face], [top - 0.002, 0.05, face], [top - 0.004, 0.0005, face],
    ];
    const cols = 20;
    const vertex = (x: number, y: number, z: number): number => {
      positions.push(x, y, z);
      colors.push(color.r, color.g, color.b);
      return positions.length / 3 - 1;
    };
    profile.forEach(([y, radius, paint], i) => {
      for (let j = 0; j <= cols; j++) {
        const a = (j / cols) * Math.PI * 2;
        const rib = i > 1 && i < 5 ? 1 + 0.05 * Math.cos(a * 10) : 1;
        color.copy(paint).multiplyScalar(0.86 + 0.14 * Math.cos(a * 10) * (i > 1 && i < 6 ? 1 : 0));
        const k = vertex(Math.cos(a) * radius * rib, y, Math.sin(a) * radius * rib);
        if (i > 0 && j > 0) {
          const below = k - cols - 1;
          indices.push(below - 1, k - 1, below, below, k - 1, k);
        }
      }
    });
    // The holes, each with the dark seed in it.
    const seeds = [[0, 0], ...[0, 1, 2, 3, 4].map((i) => [0.033, i * 1.257]), ...[...Array(10).keys()].map((i) => [0.063, i * 0.628 + 0.3])];
    for (const [out, a] of seeds) {
      const [x, z] = [Math.cos(a) * out, Math.sin(a) * out];
      color.set(0x3a2818);
      const middle = vertex(x, top + 0.0035, z);
      color.set(0x1c120a);
      for (let j = 0; j <= 7; j++) {
        const turn = (j / 7) * Math.PI * 2;
        const k = vertex(x + Math.cos(turn) * 0.0105, top + 0.002, z + Math.sin(turn) * 0.0105);
        if (j > 0) indices.push(middle, k, k - 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createSoftCircleShadowTexture(alpha: number): THREE.Texture {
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

    return createPaintedTexture(canvas);
  }
}
