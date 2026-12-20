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
    /**
     * Ripple grid density: the grid holds about `resolution²` texels, shaped to the water
     * plane's aspect ratio so texels stay square in world space (round rings on any screen).
     */
    resolution: 512,
    /** Upper limit for either side of the ripple grid (very tall/wide screens). */
    maxGridSize: 1024,
    /**
     * Scales every single-step drop's radius (wakes, finger drag). Drops use a smooth dimple
     * profile: sharp ringed profiles seed grid-scale noise that shows as squarish centres.
     */
    impulseRadiusScale: 0.62,
    /**
     * Splash sources (pellet landings, skips, koi gulps). Like a real drop, the water around
     * the impact keeps oscillating briefly: a small source pulses with a falling wavelength,
     * so each splash sends out a train of 4–5 rings, wide-spaced outside and tighter inside,
     * strongest near the middle, leaving a calm centre once it settles.
     */
    splash: {
      /** Simultaneous splash sources (extra splashes fall back to a single drop). */
      maxSources: 24,
      /** Source lifetime in fixed steps for a size-1 splash. */
      durationSteps: 72,
      /** Emitted wave frequency (cycles per fixed step) at the start and end of the splash. */
      startFrequency: 0.038,
      endFrequency: 0.105,
      /** Gaussian source radius in grid texels. */
      sourceRadiusTexels: 2.6,
      /** Fraction of the lifetime over which the oscillation swells to full strength. */
      attack: 0.3,
      /** Depth of the initial impact dimple (relative to the oscillation) and its duration (fraction of life). */
      impactDip: 1.4,
      impactTime: 0.08,
      /** Converts splash strength into source displacement. */
      gain: 0.6,
    },
    /**
     * Pellet landing splash (a light pellet: a few faint, fine rings). `energy` (0.25–1.4)
     * grows with impact speed. Koi gulps use their own, stronger values from KoiSystem.
     */
    pelletSplash: {
      size: 0.6,
      sizePerEnergy: 0.12,
      strength: 0.085,
      strengthPerEnergy: 0.06,
      /** Analytical wave ring that rocks nearby floating pellets. */
      surfaceWave: 0.16,
      surfaceWavePerEnergy: 0.18,
    },
    /** Converts the ripple height gradient into surface tilt (lower = flatter, subtler rings). */
    normalStrength: 0.21,
    /**
     * Floor caustics from ripples. Each ring crest is a small lens: brightness on the pond
     * floor goes as 1 / (1 - focus · curvature), giving crisp bright lines over crests and
     * wide, slightly dimmer gaps between them (as seen looking down into a sunlit pool).
     */
    causticFocus: 45,
    /** Brightness of focused ripple caustic lines. */
    causticGain: 0.45,
    /** How much the defocused gaps between caustic lines darken the floor. */
    causticDim: 0.35,
    /**
     * Sky glare on ring walls: the side of each ring tilted toward the bright sky reflects a
     * thin light band, the far side reflects darker canopy, so rings read as rounded ridges.
     */
    ringGlare: 0.18,
    /**
     * Floor caustics are sampled where the viewer's line of sight crosses the surface, so the
     * bright floor rings sit under the surface rings (and the pellet) on screen. This adds a
     * small physical shift along the sunlight (fraction of depth × sun slope); the full slanted
     * projection put the rings ~0.85 units beside the pellet that made them.
     */
    causticSunShift: 0.03,
    /** Wave propagation damping per simulation step (closer to 1 = longer lasting silky rings). */
    damping: 0.991,
    /** Wave speed squared factor for the 9-point isotropic Laplacian (stable < 2.5). */
    waveC2: 1.65,
    /** Fixed simulation step in seconds (60 Hz) for framerate-independent ripples. */
    fixedStep: 1 / 60,
    /** Maximum ripple impulses processed per simulation step (supports energetic multi-koi feeding churn). */
    maxImpulsesPerStep: 28,
    /** Refraction UV offset on the water surface (measured along the screen's shorter side). */
    refractionStrength: 0.028,
    /** Chromatic (rainbow) refraction split on calm water and extra split on steep ripple walls. */
    dispersionBase: 0.015,
    dispersionRipple: 0.025,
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
    /**
     * A koi only disturbs the surface (bow wave + tail ripples) when its snout is shallower than
     * this. Deeper koi, even rushing ones, leave the surface still, so no ripples appear
     * without something visibly touching the water.
     */
    surfaceWakeDepth: 0.14,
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
    /**
     * Fraction of horizontal velocity kept as a brief surface skid on water entry. Real pellets
     * stop almost at once; a big skid slides the pellet away from the centre of its own ripple.
     */
    entrySkidRetention: 0.04,
    /** Cap on that skid speed (world units / s): at most ~0.15 units of slide. */
    entrySkidMaxSpeed: 0.3,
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
    /**
     * Chance that a fast, shallow flicked pellet skips once. Off: light, porous koi pellets
     * don't skip like stones, and a skip leaves a ring where the pellet no longer is.
     */
    skipChance: 0,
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

  /** Botanical surface elements (lily pads, ginkgo, momiji) and floating collision physics. */
  foliage: {
    lilyPadCount: 8,
    ginkgoLeafCount: 5,
    momijiLeafCount: 6,
    /** Contact radius (× scale) matching the visual golden fan extent of a ginkgo leaf. */
    ginkgoCollisionRadius: 0.205,
    /** Contact radius (× scale) matching the visual 7-lobe envelope of a momiji leaf. */
    momijiCollisionRadius: 0.195,
    /** Contact radius (× baseScale) matching the physical rim of a floating lily pad. */
    lilyPadCollisionRadius: 0.52,
    /** Soft water-cushioned restitution coefficient for leaf-to-leaf collisions. */
    leafRestitution: 0.48,
    /** Minimum glancing separation impulse (world units / s) so slow leaves clearly part ways. */
    leafDeflectionImpulse: 0.055,
    /** How strongly a collision redirects a leaf's persistent drift heading (0..1). */
    leafCourseBlend: 0.85,
    /** Rotational yaw torque gain imparted by off-center grazing leaf collisions. */
    leafSpinFromCollision: 1.65,
    /** Hydrodynamic velocity relaxation rate (1/s) toward ambient pond current + leaf course. */
    leafWaterDrag: 0.85,
    /** Hydrodynamic yaw damping rate (1/s) settling post-collision leaf spin back to calm drift. */
    leafAngularDrag: 1.6,
    /** Positional relaxation iterations per frame to guarantee zero overlap in multi-leaf contacts. */
    leafCollisionIterations: 3,
  },

  /** Corner Japanese bamboo fountain (kakehi) water stream, splash disturbance & koi reaction settings. */
  fountain: {
    /** Mean interval (seconds) between primary stream-plunge ripple pulses. */
    pulseIntervalMin: 0.32,
    pulseIntervalMax: 0.48,
    /** Splash source size & amplitude for the primary pouring stream impact (net-zero chirped rings). */
    splashSizeMin: 0.68,
    splashSizeMax: 0.90,
    splashStrengthMin: 0.080,
    splashStrengthMax: 0.122,
    /** Analytical surface wave ring strength for rocking nearby floating pellets. */
    surfaceWaveStrength: 0.24,
    /** Outward surface current peak speed (world units / s) radiating from the plunge zone. */
    outflowSpeed: 0.92,
    /** Radius (world units) over which the fountain's surface current and ripples affect koi, pellets & leaves. */
    disturbanceRadius: 2.35,
    /** Inner turbulent plunge core radius (world units) that shallow koi instinctively veer or duck around. */
    plungeRadius: 0.88,
    /** Radius (world units) of the corner stone cluster that koi, pellets, and leaves steer clear of. */
    stoneObstacleRadius: 0.92,
    /** Number of pooled 3D airborne splash droplets ejecting around the impact crown. */
    dropletCount: 40,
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

/** Curated lighting moods tuned for a calm, inviting, crystal-clear Japanese spring garden pond. */
export const MOOD_PRESETS: Record<MoodId, MoodPreset> = {
  morning: {
    id: 'morning',
    label: 'Morning Sun',
    jpLabel: '朝陽',
    waterDeepColor: 0x113d42,
    waterShallowColor: 0x266f6c,
    skyReflectColor: 0xcceafa,
    canopyReflectColor: 0x2a5a42,
    sunColor: 0xfff5dc,
    sunDirection: [0.44, 0.78, -0.44],
    causticStrength: 0.62,
    reflectionStrength: 0.36,
    glitterStrength: 1.05,
    exposure: 1.05,
    backgroundColor: 0x0f3338,
  },
  overcast: {
    id: 'overcast',
    label: 'Misty Jade',
    jpLabel: '静寂の翡翠',
    waterDeepColor: 0x153c3b,
    waterShallowColor: 0x2d6660,
    skyReflectColor: 0xd8e8ec,
    canopyReflectColor: 0x294d42,
    sunColor: 0xf2f9fb,
    sunDirection: [0.30, 0.86, -0.38],
    causticStrength: 0.34,
    reflectionStrength: 0.34,
    glitterStrength: 0.48,
    exposure: 1.02,
    backgroundColor: 0x123232,
  },
  autumn: {
    id: 'autumn',
    label: 'Autumn Gold',
    jpLabel: '秋陽',
    waterDeepColor: 0x14393b,
    waterShallowColor: 0x2d6358,
    skyReflectColor: 0xf4d6a8,
    canopyReflectColor: 0x6b3e24,
    sunColor: 0xffd592,
    sunDirection: [0.55, 0.66, -0.50],
    causticStrength: 0.58,
    reflectionStrength: 0.38,
    glitterStrength: 1.18,
    exposure: 1.04,
    backgroundColor: 0x123133,
  },
  lantern: {
    id: 'lantern',
    label: 'Evening Lantern',
    jpLabel: '宵灯り',
    waterDeepColor: 0x0b222e,
    waterShallowColor: 0x18414e,
    skyReflectColor: 0x567d96,
    canopyReflectColor: 0x162f36,
    sunColor: 0xffc06e,
    sunDirection: [-0.38, 0.70, 0.58],
    causticStrength: 0.32,
    reflectionStrength: 0.36,
    glitterStrength: 0.92,
    exposure: 0.96,
    backgroundColor: 0x091c26,
  },
};

export const MOOD_ORDER: readonly MoodId[] = ['morning', 'overcast', 'autumn', 'lantern'];
