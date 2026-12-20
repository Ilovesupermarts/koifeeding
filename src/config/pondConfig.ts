import type { KoiVariety, MoodId, MoodPreset } from '../types/pond';

/**
 * Central configuration for the koi pond simulation.
 * All spatial units are in arbitrary Three.js world meters:
 * - Water surface lies at y = 0.
 * - Pond bed lies around y = -2.2 (with gentle natural depth variation).
 * - Camera looks straight down from y = +13.5 along -Y.
 */
export const POND_CONFIG = {
  /** Camera vertical height above the water surface (closer natural standing perspective for true depth scale cues). */
  cameraHeight: 10.6,
  /** Camera vertical field-of-view in degrees (natural standing eye perspective over a real garden pond). */
  cameraFov: 42,
  /** Average depth of the dark-olive pond bed below y = 0. */
  bedDepth: 2.65,
  /** Maximum device pixel ratio to protect mobile battery and thermals. */
  maxPixelRatio: 2.0,

  /** Water GPU ripple solver settings. */
  ripple: {
    /** High-definition square ping-pong FBO texture for crisp concentric capillary ripples. */
    resolution: 384,
    /** Wave propagation damping per simulation step (closer to 1 = longer lasting silky rings). */
    damping: 0.988,
    /** Fixed simulation step in seconds (60 Hz) for framerate-independent ripples. */
    fixedStep: 1 / 60,
    /** Maximum ripple impulses processed per simulation step (supports energetic multi-koi feeding churn). */
    maxImpulsesPerStep: 28,
    /** Physically-grounded refraction UV offset on the water surface. */
    refractionStrength: 0.022,
  },

  /** Calm, meditative koi school settings. */
  koi: {
    defaultCount: 10,
    minCount: 6,
    maxCount: 10,
    /** Number of spine joints along each koi's flexible follow-the-leader body chain. */
    spineSegments: 12,
    /** Depth range for relaxed cruising across distinct underwater layers (deep lurkers to shallow cruisers). */
    cruiseDepthMin: -1.95,
    cruiseDepthMax: -0.35,
    /** Target Y when a koi rises to gulp a floating pellet right at the meniscus. */
    feedDepth: -0.045,
    /** Relaxed cruising speed range (world units / sec). */
    cruiseSpeedMin: 0.48,
    cruiseSpeedMax: 0.78,
    /** Feeding pursuit speed multiplier. */
    pursuitSpeedMultiplier: 2.05,
    /** Sensory distance at which a koi notices floating pellets. */
    senseRadius: 5.4,
    /** Horizontal mouth-to-pellet distance (× koi scale) at which suction grabs a floating pellet. */
    captureDistance: 0.2,
    /** Seconds the suction takes to draw a captured pellet into the open mouth. */
    suckDuration: 0.42,
    /** Seconds the koi keeps its head up, mouth closing, after swallowing before diving away. */
    swallowHold: 0.32,
    /** Highest snout Y while feeding: the lips just touch the meniscus. */
    eatSnoutY: -0.012,
    /** Head-up pitch (radians) of each front spine segment (1..6) at full "looking up" to feed. */
    eatPitch: [1.0, 0.86, 0.62, 0.38, 0.18, 0.06],
    /** Soft personal space radius for natural jostling without hard clipping. */
    separationRadius: 0.96,
  },

  /** Food pellet scatter, ballistic flight, flick throw, and floating physics settings. */
  pellets: {
    maxActive: 90,
    tapScatterMin: 3,
    tapScatterMax: 6,
    tapSpreadRadius: 0.56,
    /** Lifetime in seconds before an uneaten pellet gently softens and sinks. */
    maxAgeSeconds: 42,
    /** Minimum time (ms) between drag-scatter spawns while finger slides slowly in water. */
    dragSpawnIntervalMs: 155,
    /** Downward gravitational acceleration (world units / s^2) for airborne arcs. */
    gravity: 12.6,
    /** Linear aerodynamic drag coefficient (1/s) slowing light dry pellets in mid-air. */
    airDrag: 0.38,
    /** Fraction of horizontal velocity retained as a brief surface skid on water entry. */
    entrySkidRetention: 0.34,
    /** Buoyancy spring stiffness (1/s^2) driving plunge-and-bob oscillation after landing. */
    buoyancyStiffness: 58.0,
    /** Buoyancy spring damping (1/s) settling the splash bob smoothly. */
    buoyancyDamping: 5.4,
    /** Linear hydrodynamic drag coefficient (1/s) on floating pellets. */
    waterLinearDrag: 1.55,
    /** Quadratic hydrodynamic drag coefficient slowing fast skidding pellets rapidly. */
    waterQuadraticDrag: 2.6,
    /** Minimum horizontal speed (world units / s) required for a fast flicked pellet to skip once. */
    skipMinHorizontalSpeed: 3.8,
    /** Minimum pointer travel in CSS pixels to classify a release as a flick instead of a tap. */
    flickMinDistancePx: 20,
    /** Hold duration (ms) at low speed before a press transitions into slow finger-in-water drag. */
    slowDragHoldMs: 580,
    /** Speed threshold (CSS px/s) below which a long hold enters slow finger-in-water drag. */
    slowDragMaxSpeedPx: 240,
    /** Base extra throw distance (world units) added beyond the flick release point. */
    flickBaseThrow: 0.48,
    /** Multiplier converting world-space flick length into additional throw distance. */
    flickLengthGain: 1.4,
    /** Minimum and maximum pellet count launched in a single flick (scales with flick length). */
    flickCountMin: 4,
    flickCountMax: 8,
  },

  /** Botanical surface elements (lily pads, ginkgo, momiji). */
  foliage: {
    lilyPadCount: 8,
    ginkgoLeafCount: 5,
    momijiLeafCount: 6,
  },
} as const;

/** Curated 10 classic Nishikigoi varieties matching the reference collection. */
export const DEFAULT_KOI_ROSTER: readonly KoiVariety[] = [
  'kohaku',
  'showa',
  'sanke',
  'tancho',
  'shiroUtsuri',
  'shiroBekko',
  'yamabuki',
  'platinum',
  'asagi',
  'goshiki',
];

/** Curated lighting moods tuned for a deeper dark-olive Japanese garden pond. */
export const MOOD_PRESETS: Record<MoodId, MoodPreset> = {
  overcast: {
    id: 'overcast',
    label: 'Zen Overcast',
    jpLabel: '静寂の曇り',
    waterDeepColor: 0x132419,
    waterShallowColor: 0x26402b,
    skyReflectColor: 0xa0b3a6,
    canopyReflectColor: 0x1c2f20,
    sunColor: 0xeaf2e8,
    sunDirection: [0.32, 0.88, -0.35],
    causticStrength: 0.26,
    reflectionStrength: 0.22,
    exposure: 1.04,
    backgroundColor: 0x101f15,
  },
  morning: {
    id: 'morning',
    label: 'Morning Sun',
    jpLabel: '朝陽',
    waterDeepColor: 0x15291c,
    waterShallowColor: 0x2c4b31,
    skyReflectColor: 0xc5dcd3,
    canopyReflectColor: 0x213824,
    sunColor: 0xfff5dc,
    sunDirection: [0.45, 0.82, -0.35],
    causticStrength: 0.44,
    reflectionStrength: 0.25,
    exposure: 1.12,
    backgroundColor: 0x122318,
  },
  autumn: {
    id: 'autumn',
    label: 'Autumn Gold',
    jpLabel: '秋陽',
    waterDeepColor: 0x182519,
    waterShallowColor: 0x314226,
    skyReflectColor: 0xdcc49a,
    canopyReflectColor: 0x3d2a1b,
    sunColor: 0xffd7a3,
    sunDirection: [0.58, 0.68, -0.44],
    causticStrength: 0.36,
    reflectionStrength: 0.25,
    exposure: 1.08,
    backgroundColor: 0x142015,
  },
  lantern: {
    id: 'lantern',
    label: 'Evening Lantern',
    jpLabel: '宵灯り',
    waterDeepColor: 0x0b1610,
    waterShallowColor: 0x192d20,
    skyReflectColor: 0x354b4d,
    canopyReflectColor: 0x0f1c16,
    sunColor: 0xffbc75,
    sunDirection: [-0.38, 0.78, 0.48],
    causticStrength: 0.18,
    reflectionStrength: 0.24,
    exposure: 0.92,
    backgroundColor: 0x09130e,
  },
};

export const MOOD_ORDER: readonly MoodId[] = ['overcast', 'morning', 'autumn', 'lantern'];
