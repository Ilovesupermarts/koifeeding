import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds, PondSeason } from '../types/pond';

export type LeafKind = 'ginkgo' | 'momiji' | 'sakuraPetal' | 'sakuraBlossom';

/** The same settings with plain numbers in them, so that a season can have its own. */
type Tuning<T> = T extends number ? number : { readonly [K in keyof T]: Tuning<T[K]> };

const { falling, sunken, branches, sakuraFalling, sakuraSunken, ginkgoLeafCount, momijiLeafCount } =
  POND_CONFIG.foliage;

/** How things fall and float (`POND_CONFIG.foliage.falling`). */
export type FallingTuning = Tuning<typeof falling>;
/** How they soak, sink and lie on the floor (`POND_CONFIG.foliage.sunken`). */
export type SunkenTuning = Tuning<typeof sunken>;
/** How something light flies: the part of `falling` that is physics. */
export type FlightProfile = Tuning<typeof sakuraFalling.petalFlight>;

/** Gusts that shake several petals loose at once. */
export interface FlurryTuning {
  /** Weakest wind (0..1) that does. */
  readonly wind: number;
  readonly petals: readonly [number, number];
  /** Seconds between them. */
  readonly stagger: readonly [number, number];
}

/** One tree lets go of its leaves, nearly all at once. */
export interface ShowerTuning {
  /** Seconds until the first one and between them, and how long one lasts. */
  readonly first: readonly [number, number];
  readonly again: readonly [number, number];
  readonly lasts: number;
  readonly leaves: readonly [number, number];
  /** Most in the air and afloat meanwhile, share that comes off the boughs in view, and the strongest wind and rain it still comes in. */
  readonly airborne: number;
  readonly afloat: number;
  readonly branchShare: number;
  readonly windMost: number;
  readonly rainMost: number;
}

/** What falls and floats in a season, and how it moves. */
export interface SeasonLeaves {
  readonly kinds: readonly [LeafKind, LeafKind];
  /** Share of falling leaves that are of the first kind. */
  readonly firstShare: number;
  /** Size of everything loose on tall and on wide screens (× `LEAF_SCALES`). */
  readonly size: readonly [number, number];
  /** How many of each kind float when the season begins. */
  readonly afloat: readonly [number, number];
  readonly falling: FallingTuning;
  readonly sunken: SunkenTuning;
  /** Share shed by the boughs in view (portrait, landscape). */
  readonly branchShare: readonly [number, number];
  readonly flurry: FlurryTuning | null;
  readonly shower: ShowerTuning | null;
  /** The water's skin draws the small ones together into rafts. */
  readonly rafts: boolean;
}

export const SEASON_LEAVES: Readonly<Record<PondSeason, SeasonLeaves>> = {
  autumn: {
    kinds: ['ginkgo', 'momiji'],
    firstShare: 0.45,
    size: [1, 1],
    afloat: [ginkgoLeafCount, momijiLeafCount],
    falling,
    sunken,
    branchShare: [branches.branchDetachShare, branches.branchDetachShareLandscape],
    flurry: {
      wind: falling.flurryWind,
      petals: falling.flurryLeaves,
      stagger: falling.flurryStagger,
    },
    shower: POND_CONFIG.foliage.ginkgoShower,
    rafts: false,
  },
  sakura: {
    kinds: ['sakuraBlossom', 'sakuraPetal'],
    firstShare: sakuraFalling.blossomFallShare,
    size: [1, sakuraFalling.landscapeSize],
    afloat: [sakuraFalling.initialBlossomCount, sakuraFalling.initialPetalCount],
    falling: { ...falling, ...sakuraFalling },
    sunken: { ...sunken, ...sakuraSunken },
    branchShare: sakuraFalling.branchShare,
    flurry: {
      wind: sakuraFalling.flurryWind,
      petals: sakuraFalling.flurryPetals,
      stagger: sakuraFalling.flurryStagger,
    },
    shower: null,
    rafts: true,
  },
  // Asleep under the snow: nothing falls, floats or sinks.
  winter: {
    kinds: ['ginkgo', 'momiji'],
    firstShare: 0.5,
    size: [1, 1],
    afloat: [0, 0],
    falling: { ...falling, maxAirborne: 0, maxFloating: 0 },
    sunken: { ...sunken, maxLeaves: 0, restingAtStart: 0 },
    branchShare: [0, 0],
    flurry: null,
    shower: null,
    rafts: false,
  },
};

/** How large a season's loose leaves are in this view: in the air, afloat and under water alike. */
export function looseSize(season: SeasonLeaves, bounds: PondBounds): number {
  return season.size[bounds.halfWidth < bounds.halfHeight ? 0 : 1];
}

/** Room for the most that any season has in the air, afloat or under water. */
const most = (count: (season: SeasonLeaves) => number): number =>
  Math.max(...Object.values(SEASON_LEAVES).map(count));
export const MOST_AIRBORNE = most((s) => Math.max(s.falling.maxAirborne, s.shower?.airborne ?? 0));
/** New falls pause at this many afloat. */
export const MOST_FLOATING = most((s) => Math.max(s.falling.maxFloating + s.falling.maxAirborne, s.shower?.afloat ?? 0));
export const MOST_SUNKEN = most((s) => s.sunken.maxLeaves);

/** How each kind flies. */
export const FLIGHT_PROFILES: Readonly<Record<LeafKind, FlightProfile>> = {
  ginkgo: falling,
  momiji: falling,
  sakuraPetal: sakuraFalling.petalFlight,
  sakuraBlossom: sakuraFalling.blossomFlight,
};

/** Smallest size of each kind (× `LEAF_PLANE_SIZE`), and how much larger it may be. */
export const LEAF_SCALES: Readonly<Record<LeafKind, readonly [number, number]>> = {
  ginkgo: [0.78, 0.34],
  momiji: [0.85, 0.38],
  sakuraPetal: [sakuraFalling.petalScaleMin, sakuraFalling.petalScaleMax - sakuraFalling.petalScaleMin],
  sakuraBlossom: [sakuraFalling.blossomScaleMin, sakuraFalling.blossomScaleMax - sakuraFalling.blossomScaleMin],
};

/** Sizes of what already lies on the floor when a season begins (smallest, and how much larger). */
export const SUNKEN_SCALES: Readonly<Record<PondSeason, readonly [number, number]>> = {
  autumn: [0.7, 0.35],
  sakura: LEAF_SCALES.sakuraPetal,
  winter: [0.7, 0.35],
};
