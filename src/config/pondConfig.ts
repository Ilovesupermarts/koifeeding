import type { KoiVariety, MoodId, MoodPreset, PondSeason, TimePresetId, WeatherCondition } from '../types/pond';

/**
 * Central configuration for the koi pond simulation.
 * All spatial units are in arbitrary Three.js world meters:
 * - Water surface lies at y = 0.
 * - Pond bed lies around y = -2.65 (`bedDepth`, with gentle natural depth variation).
 * - Camera stands at the near (+Z) edge, `cameraHeight` (10.4) above the water, looking at
 *   (0, 0, 0) tilted `cameraTiltDeg` (20°) forward from straight down. -Z is the top of the
 *   screen; the visible water is a trapezoid (see `PondBounds` & `src/utils/pondFrustum.ts`).
 */
export const POND_CONFIG = {
  /** Camera vertical height above the water surface (world units). */
  cameraHeight: 10.4,
  /**
   * Forward tilt from straight-down vertical (degrees; 0 = pure top-down).
   * Someone standing at the near (+Z) edge, looking down at (0, 0, 0): stones show their sides, the
   * bamboo spout stands clear of the water and ripple rings foreshorten into ovals.
   */
  cameraTiltDeg: 20,
  /** Camera vertical field-of-view in degrees (natural standing eye perspective over a real garden pond). */
  cameraFov: 42,
  /** Average depth of the dark-olive pond bed below y = 0. */
  bedDepth: 2.65,
  /** Maximum device pixel ratio to protect mobile battery and thermals. */
  maxPixelRatio: 2.0,

  /** Frame pacing, adaptive resolution and anti-aliasing (see PondEngine). */
  performance: {
    /**
     * Render at most this many frames per second. 120/144 Hz phones otherwise render twice
     * the frames for the same calm motion (all motion is dt-based, so it looks identical).
     */
    maxFrameRate: 60,
    /**
     * Adaptive resolution: only when frames are measurably slow (average below
     * `slowFrameRatio × target` over `slowWindowsToDrop` consecutive windows) is the pixel
     * ratio lowered by `pixelRatioStep`, never below `minPixelRatioFraction × maxPixelRatio`.
     * A drop that doesn't speed frames up (e.g. a browser 30 fps power-saving cap) is undone.
     */
    adaptiveResolution: true,
    statsWindowSec: 2,
    warmupSec: 4,
    slowFrameRatio: 1.2,
    slowWindowsToDrop: 2,
    fastFrameRatio: 1.08,
    fastWindowsToRaise: 5,
    pixelRatioStep: 0.25,
    minPixelRatioFraction: 0.75,
    /** After a drop that helped, wait this long before trying the higher resolution again. */
    raiseHoldSec: 30,
    /** After a drop that didn't help, stop adapting for this long. */
    ineffectiveHoldSec: 90,
    /**
     * MSAA samples for the two offscreen HDR passes (WebGL2, where the GPU supports multisampled
     * HalfFloat targets). Only used below `msaaMaxPixelRatio`: on denser screens pixels are
     * already too small for jagged edges to show, and the memory is better saved.
     */
    msaaSamples: 4,
    msaaMaxPixelRatio: 1.75,
  },

  /** Water GPU ripple solver settings. */
  /**
   * Sun & moon glare on the water. Calm swells stay transparent so koi, stones and caustics are
   * always readable; ripple slope (fountain rings, wakes, rain, splashes) brings out the sparkle.
   */
  waterGlare: {
    /** Glare left on calm water (ripple slope adds up to 1.6). */
    calmSpecFloor: 0.03,
    /** GGX ribbon and soft sheen gains. */
    ribbonGain: 0.011,
    sheenGain: 0.006,
    /** Broad-glare cap at high sun, below the bloom pass threshold (1.04). */
    highSunSpecCap: 0.95,
    /** Sun height (normalized direction y) over which the cap closes in. */
    highSunStart: 0.55,
    highSunFull: 0.75,
    /** Mirror share of calm water under a clear high sun (≈ 0.084 otherwise): lets the floor read. */
    highSunCalmSheen: 0.02,
    /** Glitter left on calm water, and added by gentle swells. */
    calmGlitterFloor: 0.04,
    swellGlitterGain: 0.2,
    /** Pinpoint sparkle: needle gain, crest exponent (higher = finer points), gain and HDR cap. */
    needleGain: 0.0035,
    pinpointExponent: 520,
    pinpointGain: 2,
    glitterCap: 2.2,
  },

  /**
   * The breeze's ripples (`WaterWaves`): many of them, of every length between `longest` and
   * `shortest` (world units), each running at its own natural speed.
   */
  waterWaves: {
    count: 36,
    longest: 3.6,
    shortest: 0.3,
    /** Scale of the pond (a koi is about 60 cm long), and how much slower than nature it runs. */
    metresPerUnit: 0.42,
    pace: 0.55,
    /** Steepness of the water (root mean square of its tilt) in still air, and what the wind adds. */
    calmSlope: 0.013,
    windSlope: 0.036,
    /** Short ripples in glassy and in ruffled patches; patches per world unit, and their speed. */
    glassy: 0.25,
    ruffled: 1.3,
    gustScale: 0.045,
    gustSpeed: [0.12, 0.7] as readonly [number, number],
    /**
     * The finest facets, drawn only for the sun's sparkle. They shape every glint, so they run near
     * the diagonals: crossing along the screen's axes, they cut the glints into small upright boxes.
     */
    facets: {
      count: 16,
      /** Lengths (world units; shorter ones chop the glints into dashes) and steepness. */
      length: [0.8, 0.3] as readonly [number, number],
      calmSlope: 0.115,
      windSlope: 0.05,
      /** How far they stray from the diagonals (radians, both sides together). */
      stray: 0.6,
      /** Their crests are bent: how far (world units), how tightly (radians per unit), and how fast that wanders (radians / s). */
      bend: 0.16,
      bendScale: 2.4,
      bendPace: [0.31, 0.23] as readonly [number, number],
    },
    /** Grid of the picture they are drawn into. */
    texelsPerUnit: 90,
    maxTexels: 420000,
  },

  /**
   * What the water mirrors under a closed sky and at night (`gardenAboveTexture.ts`): the crowns
   * round the pond with the sky, or the light, shining through the gaps between them.
   */
  waterMirror: {
    /** Height of the crowns over the water, width of one painted tile, and its softness (mips on 512x512). */
    height: 4.2,
    tile: 9,
    blur: 0.0,
    /** Extra softness in wind: ripples too fine to draw ruffle the water. */
    ruffledBlur: 0.85,
    /** Brightness behind the trees (painted) at which the sky begins to show, and shows fully. */
    open: [0.1, 0.32] as readonly [number, number],
    /** Brightness of the sky and of the light in those gaps by day. */
    sky: 6.5,
    lamp: 9,
    /** At night: the light behind the trees, how brightly it shines through a leaf, and leaves lit from below. */
    glow: 34,
    backlit: 0.7,
    leaves: 5.5,
    /** Mirrored light at which it hides most of the floor below it at night (never of a koi). */
    cover: 0.08,
    /** Over a koi: extra softness (mips on 512x512), and at night extra light from the leaves, to show on pale skin. */
    koiSoft: 1.4,
    koiGlint: 1.2,
  },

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
      /**
       * Simultaneous splash sources (12 reserved for pellets/koi/fountain + up to 52 for rain,
       * enough for a thunderstorm's ~160–220 rings/s). The solver loop stops at the live count,
       * so dry weather pays nothing for the larger pool.
       */
      maxSources: 64,
      /** Number of splash source slots reserved for non-rain interactive/fountain splashes. */
      reservedInteractiveSlots: 12,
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
     * Pellet landing splash. A koi pellet weighs a fraction of a gram: it leaves one or two
     * faint, fine rings that fade within a second, not a ring train. `energy` (0.25–1.4)
     * grows with impact speed. Koi gulps use their own, stronger values from KoiSystem.
     */
    pelletSplash: {
      size: 0.46,
      sizePerEnergy: 0.06,
      strength: 0.02,
      strengthPerEnergy: 0.014,
      /** Shorter pulse than a full splash (fewer rings). */
      durationScale: 0.55,
      /** Analytical wave ring that rocks nearby floating pellets. */
      surfaceWave: 0.07,
      surfaceWavePerEnergy: 0.07,
    },
    /** A rare shallow pellet skip (`pellets.skipChance`, 0 by default): a slightly firmer tap. */
    pelletSkipSplash: {
      size: 0.5,
      strength: 0.04,
      durationScale: 0.55,
      surfaceWave: 0.12,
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
    /** Extra slant of the koi shadows [x, z], so they show beside the fish under a high noon sun. */
    shadowSlant: [0.38, 0.34] as readonly [number, number],
    /**
     * Koi shadows, as soft as the frogs' and terrapins' (`FaunaShadows`): darkness in the middle,
     * and the width over which the outline fades (world units, + per unit of height over the floor).
     */
    shadow: { opacity: 0.8, blur: 0.12, blurPerHeight: 0.05 },
    /** Head-up pitch (radians) of each front spine segment (1..6) at full "looking up" to feed. */
    eatPitch: [1.0, 0.86, 0.62, 0.38, 0.18, 0.06],
    /** Soft personal space radius for natural jostling without hard clipping. */
    separationRadius: 0.96,
    /**
     * In the cold water of winter koi save their strength: calm cruising is slower, rests come more
     * often and last longer, and they keep a little deeper (world units). Food wakes them as ever.
     */
    winter: { cruiseSpeed: 0.72, effort: 0.86, restDuration: 1.35, restChance: 1.25, depth: -0.18 },
    /** Free water a koi keeps from a swimming terrapin (beyond its shell). */
    companionRoom: 0.55,
    /**
     * Resting / hovering (`rest` state). Real koi don't swim nonstop: they regularly coast to a
     * stop and hang almost motionless in mid-water or just above the bottom, holding station with
     * slow pectoral sculling and an occasional lazy tail stroke. Most daytime pauses last from a
     * few seconds to about half a minute, some a minute or two; at night (and after dusk) koi rest
     * more often, for longer, and lower in the water. Food wakes a resting koi at once.
     */
    rest: {
      /** Seconds of swimming (after a rest or a feeding rush) before a koi may rest again. */
      cooldownMin: 18,
      cooldownMax: 55,
      /** Seconds of feeding excitement after chasing food before a koi settles again. */
      postFeedCooldownMin: 25,
      postFeedCooldownMax: 45,
      /** Chance per second that a gliding koi settles into a rest once its cooldown is over. */
      chancePerSecondDay: 0.035,
      chancePerSecondNight: 0.09,
      /** Koi rest together: the chance is multiplied by this when a resting koi is within `socialRadius`. */
      socialBoost: 3.0,
      socialRadius: 2.6,
      /** Short pause duration range (seconds). */
      shortMin: 5,
      shortMax: 22,
      /** Chance that a rest is a long one (day / night), and its duration range (seconds). */
      longChanceDay: 0.22,
      longChanceNight: 0.6,
      longMin: 40,
      longMax: 110,
      /** Extra duration multiplier at full night. */
      nightDurationScale: 1.5,
      /** Residual forward drift (world units / s, ≈ 0.5 cm/s) while hovering. */
      driftSpeed: 0.016,
      /** Rate (1/s) at which a settling koi coasts to a stop (normal speed changes use 2.4). */
      settleRate: 0.7,
      /** Depth (world units) a resting koi sinks below where it stopped (daytime). */
      sinkMin: 0.06,
      sinkMax: 0.3,
      /** Depth resting koi settle toward at full night (just above the pond bed). */
      nightRestDepth: -1.88,
      /** Rate (1/s) of the slow sink into the resting depth. */
      depthRate: 0.32,
      /** Mean seconds between slow corrective tail strokes, and each stroke's length. */
      tailStrokeInterval: 4.5,
      tailStrokeDuration: 1.3,
      /** Swim effort while hovering (tail barely sways) and added at the peak of a tail stroke. */
      idleEffort: 0.04,
      strokeEffort: 0.2,
      /** A koi only starts resting within this fraction of the steering margins (not at the edge). */
      interiorFraction: 0.72,
    },
    /**
     * Foraging (`forage` state). Between meals real koi spend much of the day grazing: they tip
     * head-down to graze the algae and moss on stones, nibble and tug at water-plant leaves,
     * and sift the soft bottom silt, blowing out little clouds of sediment.
     */
    forage: {
      /** Chance per second that a gliding koi goes foraging once its cooldown is over. */
      chancePerSecondDay: 0.035,
      chancePerSecondNight: 0.012,
      /** Seconds of swimming between foraging bouts. */
      cooldownMin: 14,
      cooldownMax: 40,
      /** A koi only picks a spot within this distance (world units) of its snout. */
      searchRadius: 5.2,
      /** Gives up if it hasn't reached the spot after this long (seconds). */
      approachTimeout: 14,
      /** Cruise speed fraction while swimming to a spot. */
      approachSpeed: 0.78,
      /** Nibbling time at one spot (seconds), and the chance of moving on to a nearby spot. */
      nibbleMin: 4,
      nibbleMax: 13,
      moveOnChance: 0.4,
      moveOnRadius: 1.6,
      /** Seconds between pecks (each peck opens the mouth, dips the snout and tugs / puffs). */
      peckIntervalMin: 0.32,
      peckIntervalMax: 0.75,
      peckDuration: 0.26,
      /** Snout dip (world units) at the bottom of a peck. */
      peckDip: 0.045,
      /** Snout height above the grazed surface (world units). */
      mouthClearance: 0.05,
      /**
       * Head-down pitch (radians) of each front spine segment (1..6) when grazing the floor or a
       * stone: the head tips down and the tail rides up (cf. `eatPitch` for feeding at the surface).
       */
      grazePitch: [0.62, 0.5, 0.36, 0.22, 0.1, 0.03],
    },
    /**
     * Hiding (`shelter` state): instead of resting in open water, a koi often swims to a quiet spot
     * beside a large stone or in a water-plant bed and hovers there, low and partly hidden.
     */
    shelter: {
      /** Chance that a koi about to rest seeks shelter instead (day / night). */
      chanceDay: 0.5,
      chanceNight: 0.8,
      searchRadius: 6.5,
      approachTimeout: 16,
      approachSpeed: 0.62,
      /** Station-keeping spring (1/s) that holds a sheltering koi beside its stone. */
      holdRate: 0.35,
    },
    /**
     * Stones on the floor: clearance (world units) koi keep from a stone they are not grazing,
     * and how far ahead of the snout they look for one.
     */
    rockClearance: 0.32,
    rockLookAhead: 0.7,
    /** Minimum height of spine joints above the floor or a stone (snout / body). */
    floorClearanceSnout: 0.05,
    floorClearanceBody: 0.13,
    /** Sideways distance (× scale) of the snout and body spine from boulders in the shoreline. */
    boulderClearanceSnout: 0.12,
    boulderClearanceBody: 0.16,
    /**
     * The way back to open water (`OpenWater`): inside the steering margins and `gap` clear of every
     * stone standing out of the water (measured at height `depth`). `cell`: grid spacing. `passGap`:
     * narrowest room a koi swims through; anything tighter counts `stoneCost` times as far. A koi
     * between `pullFrom` and `pullFull` (world units) away from open water turns back to it,
     * `pull` strong, and slows to `turnBackSpeed` of its pace while it faces the other way. Without
     * room to turn it backs out at `backOutSpeed` (units/s). Food or a spot beside a stone draws it
     * that much further in, `goalAwayMax` at most.
     */
    openWater: {
      cell: 0.15,
      gap: 0.42,
      depth: -1.2,
      passGap: 0.1,
      stoneCost: 10,
      pullFrom: 0.1,
      pullFull: 0.7,
      pull: 1.7,
      turnBackSpeed: 0.45,
      backOutSpeed: 0.4,
      goalAwayMax: 1.2,
    },
    /**
     * Smooth motion: nothing about a koi may change from one frame to the next.
     * `liftRate`: fastest a joint is lifted over a stone rim (units/s). `depthSpeedMax`: fastest
     * climb or dive when not feeding (units/s). `hoverTurnShare`: turn rate of a koi hanging still,
     * as a share of a swimming one's, reached at `hoverTurnFullSpeed`. `settleEase`: how quickly
     * (1/s) station-keeping, shoves and currents take hold. `spineStretchMax`: longest a body
     * segment may get while the body slides round a boulder. `headSpeedSlack`: how much faster
     * (units/s) than the koi swims its head may be pushed aside by a stone. `stoneCushion`: share
     * (1/s) of its distance to a boulder a koi may close, so it brakes softly against the stone.
     * The head turns away from the body freely up to `neckBendFree` and never beyond `neckBendMax`
     * (radians). `bendRecoverHead` / `bendRecoverBody`: how quickly (1/s) a joint bent beyond its limit
     * straightens out. `hurryRise` / `hurryFall`: how quickly (1/s) a koi switches between calm and hurried motion
     * (food, a fright), which have different limits below.
     */
    motion: {
      liftRate: 1.6,
      depthSpeedMax: 0.34,
      depthEase: 3.2,
      hoverTurnShare: 0.24,
      hoverTurnFullSpeed: 0.42,
      settleEase: 2.2,
      cruiseSpeedRate: 1.3,
      spineStretchMax: 1.25,
      headSpeedSlack: 0.3,
      stoneCushion: 9,
      neckBendFree: 0.4,
      neckBendMax: 0.8,
      bendRecoverHead: 20,
      bendRecoverBody: 8,
      hurryRise: 7,
      hurryFall: 3,
      /** Fastest any part of the body moves (units/s): hovering, and extra per unit of swimming speed. */
      jointSpeedMin: 0.6,
      jointSpeedSwim: 4,
      /** Fastest turn of a koi that is not feeding or startled (radians/s). */
      calmTurnMax: 1.8,
      /** Drawn body: fastest change of speed (units/s²; hovering, extra per unit of
       * swimming speed, feeding) and catch-up rate (1/s; calm, feeding). */
      jointAccelCalm: 6,
      jointAccelSwim: 22,
      jointAccelRush: 40,
      jointCatchUpCalm: 7,
      jointCatchUpRush: 20,
      /** How much harder it catches up per unit it has fallen behind. */
      jointGapGain: 5,
    },
  },

  /**
   * Natural pond habitat on the floor (`PondHabitat`, `PondRocks`, `WaterPlants`, `PondBed`).
   * Positions are normalized to the visible pond trapezoid (`pondXZFromNorm()`) so the
   * layout fits portrait and landscape screens; sizes are world units.
   */
  habitat: {
    /**
     * Feature stones: [x, z, radius, height, mossiness 0..1, seed, orientation?]. On wide screens
     * three loose clusters (upper left, lower right, bottom left). On tall screens they line the
     * two sides, so the floor in the middle stays calm and the koi's shadows read unbroken. The
     * tallest stones reach above the deepest koi, which swim around them.
     */
    rocks: [
      [-0.62, -0.3, 0.52, 1.05, 0.85, 11, 'landscape'],
      [-0.3, -0.42, 0.34, 0.56, 0.7, 12, 'landscape'],
      [-0.72, -0.04, 0.28, 0.42, 0.9, 13, 'landscape'],
      [-0.44, -0.12, 0.15, 0.2, 0.4, 14, 'landscape'],
      [0.62, 0.38, 0.6, 0.66, 0.9, 21, 'landscape'],
      [0.82, 0.14, 0.3, 0.95, 0.75, 22, 'landscape'],
      [0.36, 0.52, 0.21, 0.28, 0.5, 23, 'landscape'],
      [0.72, 0.64, 0.17, 0.22, 0.6, 24, 'landscape'],
      [-0.52, 0.78, 0.42, 0.62, 0.85, 31, 'landscape'],
      [-0.2, 0.86, 0.25, 0.38, 0.6, 32, 'landscape'],
      [-0.8, 0.6, 0.2, 0.28, 0.7, 33, 'landscape'],
      [0.7, 0.0, 0.3, 0.3, 0.95, 41, 'landscape'],
      // Low, rounded olive-brown stones scattered over the right-hand floor.
      [0.68, -0.13, 0.25, 0.2, 0.3, 51, 'landscape'],
      [0.9, -0.02, 0.17, 0.15, 0.2, 52, 'landscape'],
      [0.5, 0.02, 0.15, 0.12, 0.15, 53, 'landscape'],
      [0.88, 0.54, 0.22, 0.17, 0.3, 54, 'landscape'],
      // Tall screens: under the boughs on the left, along the bank on the right.
      [-0.856, -0.536, 0.46, 1, 0.85, 11, 'portrait'],
      [-0.61, -0.683, 0.3, 0.54, 0.7, 12, 'portrait'],
      [-0.812, -0.378, 0.24, 0.4, 0.9, 13, 'portrait'],
      [0.838, -0.218, 0.15, 0.2, 0.4, 14, 'portrait'],
      [0.693, 0.483, 0.48, 0.62, 0.9, 21, 'portrait'],
      [0.778, -0.044, 0.28, 0.9, 0.75, 22, 'portrait'],
      [0.685, 0.693, 0.2, 0.28, 0.5, 23, 'portrait'],
      [0.809, 0.766, 0.17, 0.22, 0.6, 24, 'portrait'],
      [-0.604, 0.53, 0.42, 0.62, 0.85, 31, 'portrait'],
      [-0.12, 0.841, 0.24, 0.38, 0.6, 32, 'portrait'],
      [-0.905, 0.417, 0.2, 0.28, 0.7, 33, 'portrait'],
      [0.657, -0.151, 0.28, 0.3, 0.95, 41, 'portrait'],
      [0.607, -0.255, 0.21, 0.18, 0.3, 51, 'portrait'],
      [0.926, -0.124, 0.17, 0.15, 0.2, 52, 'portrait'],
      [0.729, 0.049, 0.14, 0.12, 0.15, 53, 'portrait'],
      [0.945, 0.641, 0.2, 0.17, 0.3, 54, 'portrait'],
    ] as readonly (readonly [
      number,
      number,
      number,
      number,
      number,
      number,
      ('portrait' | 'landscape')?,
    ])[],
    /** Mossy boulders standing out of the water along the pond's edge. */
    shoreline: {
      /**
       * [u, v, waterline radius, height above the water, mossiness 0..1, seed, orientation?].
       * They hug the edge (further in on wide screens, whose sides are seen at a slant), leaving
       * the middle, the top left and the bottom right (lily pads, buttons) open.
       */
      boulders: [
        // Top bank, leading into the corner fountain.
        [-0.05, -0.84, 0.66, 0.36, 0.45, 71, 'portrait'],
        [0.38, -0.86, 0.62, 0.42, 0.5, 62, 'portrait'],
        [0.5, -0.92, 0.76, 0.42, 0.9, 62, 'landscape'],
        [0.585, -0.84, 0.46, 0.22, 0.7, 71, 'landscape'],
        [0.74, -0.96, 0.66, 0.34, 0.75, 63, 'landscape'],
        [0.99, -0.94, 0.62, 0.36, 0.9, 72, 'landscape'],
        // Shoulder stone below the fountain.
        [0.94, -0.44, 0.56, 0.36, 0.5, 74, 'portrait'],
        [0.965, -0.4, 0.5, 0.3, 0.8, 74, 'landscape'],
        // Mid-left pair in the gap between the maple and ginkgo boughs: round, water-worn granite.
        [-0.9, 0.13, 0.66, 0.4, 0.65, 79, 'portrait'],
        [-0.92, -0.16, 0.6, 0.38, 0.6, 218, 'portrait'],
        [-0.95, 0.06, 0.62, 0.36, 0.85, 65, 'landscape'],
        [-0.965, -0.2, 0.46, 0.22, 0.75, 66, 'landscape'],
        // Lower left, under the ginkgo; right shoulder; bottom edge.
        [-0.82, 0.88, 0.64, 0.38, 0.65, 67, 'portrait'],
        [-0.95, 0.95, 0.5, 0.28, 0.8, 67, 'landscape'],
        [1.0, 0.19, 0.4, 0.18, 0.7, 68, 'portrait'],
        [0.975, 0.22, 0.44, 0.2, 0.7, 68, 'landscape'],
        [0.12, 1.0, 0.36, 0.14, 0.7, 69],
      ] as readonly (readonly [
        number,
        number,
        number,
        number,
        number,
        number,
        ('portrait' | 'landscape')?,
      ])[],
      /**
       * How much wider a boulder is at its foot than on the waterline (share of its radius): the
       * slanting view shows a broad stone running out into the floor, not a pillar.
       */
      footFlare: 0.42,
      /** Icosphere subdivision: these outlines are seen close up, unlike the floor stones. */
      detail: 9,
      /** Wet band above the water (world units) and how dark soaked stone gets. */
      wetLine: 0.095,
      wetDarken: 0.58,
      /** Free water between a boulder's foot and grazing or hiding spots (world units). */
      spotClearance: 0.35,
      /** Distance of a plant bed from a boulder's foot (share of the bed's radius). */
      plantClearance: 0.5,
    },
    /** Small half-buried cobbles scattered across the floor (random, fixed seed). */
    cobbleCount: 14,
    cobbleRadiusMin: 0.07,
    cobbleRadiusMax: 0.17,
    /** Tall screens: calm floor kept free of cobbles, an oval at [u, v] with half-axes [u, v]. */
    calmFloorPortrait: [0.08, 0.12, 0.62, 0.72] as const,
    /** Bank stones lining the pond walls (just outside the surface view, seen on the bed). */
    bankStoneNormOffset: 1.16,
    bankStoneSpacing: 0.95,
    bankStoneRadiusMin: 0.3,
    bankStoneRadiusMax: 0.58,
    bankStoneMax: 44,
    /** Keep stones this far (world units) from the fountain's corner stonework. */
    fountainClearance: 1.5,
    /**
     * Water-plant beds: [x, z, kind, radius, height]. kind 0 = eelgrass (Vallisneria) ribbons
     * that lean over in the current, 1 = arrowhead rosette (Sagittaria) low on the floor,
     * 2 = hornwort (Ceratophyllum) bushy stems with feathery whorls.
     */
    plants: [
      [-0.84, -0.54, 0, 0.42, 1.45],
      [0.46, 0.7, 0, 0.42, 1.35],
      [-0.66, 0.25, 0, 0.38, 1.3],
      // Short sedge tufts at the feet of the edge boulders, and one small rosette by a stone.
      [-0.84, -0.06, 0, 0.24, 0.8],
      [-0.72, 0.92, 0, 0.26, 0.85],
      [0.86, 0.28, 0, 0.24, 0.8],
      [0.24, 0.62, 1, 0.22, 0.18],
      [0.84, 0.42, 2, 0.34, 0.92],
      [-0.5, -0.64, 2, 0.3, 0.8],
      [0.06, 0.94, 2, 0.3, 0.72],
    ] as readonly (readonly [number, number, number, number, number])[],
    /** Plant blade counts per bed (eelgrass ribbons, rosette leaves, hornwort stems). */
    eelgrassBlades: 40,
    rosetteLeaves: 12,
    hornwortStems: 9,
    /** Slow underwater current sway: amplitude (world units at the tip) and the extra in wind. */
    swayAmplitude: 0.1,
    swayWind: 0.08,
    /**
     * Undercurrent: now and then a surge of water runs along the floor. Its front crosses the pond,
     * lays the plants over and sweeps the sunken leaves out of view.
     */
    undercurrent: {
      /** Mean direction (world x, z; the way the plants lean) and random turn of a surge (radians). */
      direction: [0.55, 0.83] as readonly [number, number],
      turnMax: 0.4,
      /** Seconds before the first surge, and between the end of one and the start of the next. */
      firstDelay: 26,
      pauseMin: 34,
      pauseMax: 62,
      /** A surge waits for this many resting leaves, and comes at once when there are this many. */
      minLeaves: 3,
      crowdedLeaves: 11,
      /** Speed of the advancing front and of the water behind it at its strongest (units/s). */
      frontSpeed: 1.7,
      flowSpeed: 1.35,
      /** Distance over which the current builds up behind the front (world units). */
      riseLength: 2.2,
      /** Seconds the current runs at full strength once the front has crossed, then dies down. */
      holdTime: 6,
      fallTime: 4.5,
      /** The floor holds the water back by this share, less and less over this height: the shear. */
      floorSlowing: 0.55,
      boundaryHeight: 0.3,
      /** How far the surge lays the plants over (world units at the tip). */
      plantLean: 0.34,
    },
    /** How far koi bodies push leaves aside (world units) and the body radius (× koi scale). */
    koiPushGain: 0.9,
    koiPushRadius: 0.32,
    /** Decay rate (1/s) of the tug from a nibbling koi. */
    nibbleDecay: 3.2,
    /** Sediment / algae puffs from foraging (DebrisPuffSystem). */
    puffParticles: 96,
    puffLife: 2.6,
  },

  /** Food pellet scatter, ballistic flight, flick throw, and floating physics settings. */
  pellets: {
    maxActive: 90,
    tapScatterMin: 3,
    tapScatterMax: 6,
    tapSpreadRadius: 0.56,
    /** Lifetime in seconds before an uneaten pellet gently softens and sinks. */
    maxAgeSeconds: 42,
    /** Gap between a floating pellet's centre and a shoreline boulder's rim (a koi's lips fit in). */
    boulderClearance: 0.12,
    /** How much more each further bounce off a boulder aims at the middle of the pond (first bounce: 0.7). */
    boulderInward: 0.5,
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

  /** Botanical surface elements (lily pads, ginkgo, momiji) and realistic water-damped leaf physics. */
  foliage: {
    /** Light the pads lose at full night (under the overhead light they would outshine the koi). */
    lilyPadNightDim: 0.4,
    /**
     * Lily pads: [u, v, scale, rotation, lotus bud?]. Where they float when the app opens (two
     * clusters: at the top, just left of the middle, and in the bottom-right corner).
     */
    lilyPads: [
      [0.04, -0.7, 0.5, 0.6, true],
      [-0.1, -0.62, 0.42, 2.1],
      [0.2, -0.74, 0.4, -1.1],
      [-0.1, -0.75, 0.36, 2.6],
      [0.58, 0.73, 0.56, 3.4, true],
      [0.6, 0.9, 0.5, 1.4],
      [0.88, 0.62, 0.5, -2.4],
      [0.88, 0.87, 0.46, 0.2],
    ] as readonly (readonly [number, number, number, number, boolean?])[],
    /** Free drift of the lily pads (`LilyPadDrift`): speeds in world units/s, rates in 1/s. */
    lilyPadDrift: {
      /** Speed the wind gives a pad per unit of wind felt (≈ 0.17 on a clear day .. 1.4 storm gust). */
      leeway: 0.21,
      /** The wind veers by up to this (radians), this quickly. */
      veerMax: 0.55,
      veerRate: 0.035,
      /** Little eddies of its own that wander every pad about, and how quickly they change. */
      eddySpeed: 0.042,
      eddyChange: 0.09,
      /** How quickly a pad takes on the speed of the water, and its limit. */
      waterGrip: 0.65,
      maxSpeed: 0.55,
      /** Turning: strongest rate (rad/s per unit of wind), how often it changes, how quickly it is taken on. */
      turnRate: 0.13,
      turnChange: 0.06,
      turnGrip: 0.5,
      /** Current away from where the fountain's water strikes, and the water it keeps clear of pads. */
      outflowSpeed: 0.42,
      plungeRadius: 0.62,
      /** Koi swimming above `koiDepth` push pads aside within this distance. */
      koiDepth: -0.55,
      koiReach: 1.0,
      koiPush: 0.3,
      /** The same for a landing pellet or a gulp (units/s at intensity 1). */
      splashReach: 1.6,
      splashPush: 0.05,
      /** Distance from a stone's rim at which the water begins to lead a pad round it. */
      steerReach: 0.6,
      /** Braking (1/s) by the water squeezed out between a pad and whatever it is about to touch. */
      cushion: 7,
      /** A pad that got no further than `heldRadius` in `heldMax` seconds is led out by an eddy. */
      heldRadius: 0.2,
      heldMax: 9,
      detourTime: 8,
      detourSpeed: 0.07,
      /** Free water (world units) round a pad at the start and where it floats back in. */
      stoneGap: 0.12,
      /** Pads closer than this draw each other in, this strongly (units/s²). */
      gatherReach: 0.26,
      gatherPull: 0.035,
      restitution: 0.08,
      rimFriction: 0.3,
      /** Distance beyond the edge (× radius) at which a pad is out of view. */
      exitMargin: 1.35,
      /** Bobbing (world units) and rocking (radians) on calm water, and added in a full storm. */
      bobCalm: 0.006,
      bobStorm: 0.008,
      rockCalm: 0.025,
      rockStorm: 0.04,
    },
    /** Share of the undercurrent (`habitat.undercurrent`) felt by leaves and pads at the surface. */
    undercurrentSurfaceShare: 0.05,
    ginkgoLeafCount: 5,
    momijiLeafCount: 6,
    /** Contact radius (× baseScale) matching the painted rim of a floating lily pad. */
    lilyPadCollisionRadius: 0.505,
    /** Near-inelastic water-cushioned restitution for wet leaf contact (real leaves do not bounce). */
    leafRestitution: 0.08,
    /** Light wet-surface tangential friction so touching leaves gently pivot and glide past each other. */
    leafContactFriction: 0.22,
    /** Gentle drift-heading adaptation after a physical edge contact or wake nudge (0..1). */
    leafCourseBlend: 0.45,
    /** Hydrodynamic linear drag rate (1/s) relaxing floating leaves toward the pond surface current. */
    leafWaterDrag: 1.35,
    /** Hydrodynamic yaw damping rate (1/s) settling post-contact leaf rotation smoothly on water. */
    leafAngularDrag: 2.6,
    /** Positional relaxation iterations per frame for exact multi-lobe non-overlapping contact. */
    leafCollisionIterations: 4,

    /**
     * Maple & ginkgo boughs reaching over the left edge of the pond, high above the water and
     * so out of focus (same lens as the falling leaves). They sway in the weather wind, shade
     * the pond floor and shed most of the falling leaves.
     */
    branches: {
      /** Canopy height range: sweeping boughs near the bottom, corner sprigs near the top of it. */
      heightMin: 3.8,
      heightMax: 7.0,
      /**
       * Blurs baked into the leaf textures (pixels of a 128 px leaf). Each leaf mixes the two nearest
       * to what the lens (`lensBlurAt()`) does at its place, given its size. They cover the largest
       * leaves low on wide screens (≈ 1) to the smallest ones close to the lens (≈ 14.5).
       */
      blurRadiusPx: [1.0, 2.2, 4.4, 8.4, 14.8] as readonly number[],
      /** Share of a baked texture's side taken by the leaf: the widest blur stays inside the rest. */
      blurLeafShare: 0.72,
      /** Furthest reach from the left edge: share of the visible width, and a world-unit cap. */
      portraitReachFrac: 0.5,
      landscapeReachFrac: 0.24,
      maxReachWorldAtY: 2.9,
      /** Part of that reach (world units) kept free at rest: room to sway toward the pond. */
      portraitSwayRoom: 0.12,
      landscapeSwayRoom: 0.18,

      /**
       * How the wood grows. A limb is its bough and the leader that carries it on, one tapering strand.
       * Side twigs fork off toward its tip (radians) and get thinner with it. Lengths are world units low
       * over the water; `twigRoom` is what twigs keep between them, as seen on the water. A bough stops
       * `leaderRoom` of its leader's length before the edge of its reach: there the leader bends along
       * the bank.
       */
      leaderLength: [0.42, 0.58] as readonly [number, number],
      foregroundLeaderShare: 0.6,
      leaderRoom: 0.6,
      leaderShareMax: 0.4,
      twigLength: [0.26, 0.46] as readonly [number, number],
      forkAngle: [0.6, 1.05] as readonly [number, number],
      /** How crooked twigs grow (radians). */
      twigCrook: 0.32,
      twigRoom: 0.24,
      /** Radius of a twig at its foot (share of its limb there, and at most) and at every tip. */
      twigThickness: 0.42,
      twigRadiusMax: 0.011,
      twigTipRadius: 0.0028,

      /** Leaves on all boughs together, and their size (× `LEAF_PLANE_SIZE`). */
      leafCountTarget: 250,
      momijiScaleMin: 0.62,
      momijiScaleMax: 0.98,
      ginkgoScaleMin: 0.54,
      ginkgoScaleMax: 0.74,
      /**
       * Autumn's foliage lies in sprays: pairs of leaves along each twig (how many, and from which share
       * of its length on), the room they keep (x the usual) and how clear the limbs stay. Where others
       * lie over a leaf it is darker on that side (`shadeSide`), deep red instead of black. `turning`:
       * how far a maple leaf has turned by its way out from the bank, along its twig, and by chance;
       * its painting from `steps` on.
       */
      sprays: {
        /** Wood at least this thick (radius) carries a bird. */
        perchRadius: 0.0042,
        pairs: 5,
        from: 0.2,
        room: 1.24,
        limbsShow: 1.1,
        shadeMax: 0.66,
        shadeSide: 1.5,
        shadeTint: [0.16, 0.05, 0.03] as readonly [number, number, number],
        turning: {
          outward: 0.85,
          along: 0.16,
          eager: 0.26,
          steps: [0.13, 0.28, 0.44, 0.72] as readonly number[],
          paintings: [5, 4, 2, 0, 1] as readonly number[],
        },
      },
      /** Size of the corner sprigs' leaves: so close to the lens they still look the largest. */
      foregroundLeafScale: 0.76,
      /** Extra leaf size on wide screens, which show more of the pond and so every leaf smaller. */
      landscapeLeafScale: 1.48,

      /**
       * Everything below moves with the wind felt on the spot (≈ 0 still .. 1.6 storm gust), so
       * the sway grows with the wind's strength and dies away in still air.
       *
       * Boughs and twigs: how quickly they follow the wind (Hz), damping ratio (near 1: they
       * bend and ease back without ever bouncing), bend per unit of wind and its limit (shares
       * of their length).
       */
      boughFreqMin: 0.36,
      boughFreqMax: 0.54,
      boughDamping: 0.92,
      boughBendGain: 0.16,
      boughBendMax: 0.2,
      twigFreqMin: 0.8,
      twigFreqMax: 1.2,
      twigDamping: 0.88,
      twigBendGain: 0.3,
      twigBendMax: 0.36,
      /** Wind strength (0..1) to the power of this is the wind the foliage feels. */
      breezeExponent: 0.85,
      /** Share of the average wind that is part of the resting pose: only gusts and lulls move it. */
      steadyWindShare: 0.5,
      /** Leaves swing downwind on their stems, turn with the wind and sway sideways (radians per unit of wind). */
      leafSwingGain: 0.36,
      leafTurnGain: 0.34,
      leafSwayGain: 0.46,
      leafSwingMax: 0.38,
      /** Quick flutter (radians): only where a gust is stronger than `from`, full at `full`. */
      leafFlutterAmp: 0.24,
      leafFlutterFrom: 0.45,
      leafFlutterFull: 1.2,
      /** Turbulence: how fast it changes in still air, and how much faster per unit of wind. */
      eddyRateCalm: 0.85,
      eddyRateWind: 1.5,
      /** Gusts crossing the garden (seconds; pauses shrink and strength grows with wind). */
      gustIntervalMin: 4.5,
      gustIntervalMax: 11.5,
      gustDurationMin: 2.6,
      gustDurationMax: 5.5,
      gustStrengthWindGain: 0.75,
      /** Speed of gusts and eddies over the canopy (units/s): in still air, and added per unit of wind. */
      gustTravelCalm: 0.9,
      gustTravelWind: 2.4,

      /** Share of falling leaves that let go of a branch (the rest blow in or fall from above). */
      branchDetachShare: 0.75,
      /** The same in landscape, where shed leaves cannot drift as far as the right-hand side. */
      branchDetachShareLandscape: 0.53,
      /** Seconds before a bare spot buds again, and for the new leaf to reach full size. */
      detachCooldownSec: 18,
      regrowDurationSec: 28,
      /** Kick (world units/s) a twig gets as a leaf snaps free. */
      gustRecoilKick: 0.09,
      /** Height by which a shed leaf has lost the canopy's backlight (floating leaves have none). */
      canopyGlowFadeY: 1.2,

      /** Dappled shade on the pond floor, one soft cluster per twig. */
      shadowOpacityMax: 0.5,
      /** Autumn's low sun would throw their shade across the whole pond: it stays nearer the bank. */
      shadowThrow: 0.3,
      shadowSunReachScale: 0.1,
      shadowClusterSize: 1.75,
      shadowBlurPx: 3.5,
      /**
       * Leaves are bent, not flat: how far a blade droops or curls along its stem and across it, and
       * how far it is twisted (its height over a place, per leaf width²; least and most).
       */
      bendAlong: [-0.72, -0.12] as readonly [number, number],
      bendAcross: [-0.62, 0.3] as readonly [number, number],
      bendTwist: [-0.5, 0.5] as readonly [number, number],
      /** The wind never turns a leaf's edge to the viewer: from this cosine on it yields ever less. */
      softFacing: 0.62,
      /**
       * Skylight comes in over the pond, the trees shut it out behind the boughs: which side it is on,
       * and how much more of it a blade gets that turns there.
       */
      skySide: [0.42, 0.86, -0.28] as readonly [number, number, number],
      skyForm: 0.5,
      /** Wood: how far knots and burrs stand out from it (× its radius), and brightness of the side turned to the sky. */
      woodKnots: 0.9,
      woodSkyGain: 1.15,
      /** Sunlight glowing through the leaves. */
      backlitTranslucency: 0.44,
      /** Light lost by leaves deep under others (0..1): gives the foliage its depth. */
      canopyShadeMax: 0.52,
    },

    /**
     * Overhanging Somei-Yoshino cherry blossom canopy overrides (shares the height range, the
     * baked blurs, the reach limits and the wind of `branches`).
     */
    sakuraBranches: {
      /** Blossom clusters on all boughs together. */
      clusterCountTarget: 190,
      /** Cluster scale (× `LEAF_PLANE_SIZE`): full flower sprays, and the smaller bud clusters. */
      clusterScaleMin: 0.84,
      clusterScaleMax: 1.14,
      spurScaleMin: 0.62,
      spurScaleMax: 0.84,
      foregroundScale: 0.78,
      landscapeScale: 1.46,
      /**
       * Every blossom, bud and young leaf of a cluster grows on a stalk of its own (`blossomUmbels.ts`).
       * They are smaller than whole leaves, so the same lens blurs them more: `blurRadiusPx` and
       * `blurLeafShare` as in `branches`, for them.
       */
      blooms: {
        blurRadiusPx: [1.5, 3, 5.5, 10, 20] as readonly number[],
        blurLeafShare: 0.74,
        /** Size of a blossom against its place in the cluster, and by how much that varies. */
        size: 1.08,
        sizeSpread: 0.1,
        /** Height of the last (topmost) and the first blossom over the cluster's middle (cluster widths). */
        depth: [-0.1, 0.17] as readonly [number, number],
        /** Cup of a corolla (its rim above its throat, in radii), hollow of its petals, and their unevenness. */
        cup: [0.28, 0.5] as readonly [number, number],
        hollow: [0.1, 0.2] as readonly [number, number],
        uneven: 0.07,
        /** Share of the light on one face of a petal that comes out of the other. */
        thin: 0.36,
        /** The pale petals of a cup light each other up. */
        gain: 1.27,
        /** Least a blossom faces the viewer at rest (cosine). */
        minFacing: 0.64,
        /** Radius of a stalk (blossom radii), and of the woody spur they all grow from (world units), and its length. */
        stalkRadius: 0.034,
        spurRadius: 0.0085,
        spurLength: 0.032,
        /** Sap green stalks, flushed with crimson toward the blossom. */
        stalkFoot: [0.13, 0.15, 0.045] as readonly [number, number, number],
        stalkTip: [0.2, 0.045, 0.05] as readonly [number, number, number],
        /** Shade of the blossoms lying over another: how dark, and how much more on the side they lie on. */
        shade: 0.6,
        shadeSide: 1.3,
        /**
         * Each sways on its own stalk (radians per unit of wind): pushed downwind, wandering, trembling
         * in strong gusts, at most `leanMax`; the head nods by `headShare` more than its stalk bends.
         */
        lean: 0.3,
        roam: 0.2,
        tremble: 0.07,
        leanMax: 0.34,
        headShare: 0.6,
        /** How much of the wind turns the cluster as a whole. */
        together: 0.3,
        /**
         * Raindrops make single blossoms nod: hits per second on all of them in a storm, the push
         * (radians/s), and the spring of a stalk (rad/s, damping ratio).
         */
        hitsPerSecond: 34,
        hitKick: 1.1,
        nodPace: 11,
        nodDamping: 0.42,
      },
      /** Meander of the limbs (share of their length; the autumn boughs have 0.018). */
      gnarl: 0.026,
      /** Clusters keep this share of the leaves' distance from each other: they bunch into clouds. */
      clusterRoom: 0.15,
      /** How much the clusters keep clear of the limbs, so the dark wood shows between them. */
      limbsShow: 2.4,
      /** How strongly the shaded clusters keep to the inside of the blossom clouds. */
      backingInside: 1.2,
      /**
       * Lower than the leaves' 0.3: pale petals reflect about three times as much light as crimson
       * maples, and more would wash them out to flat white.
       */
      backlitTranslucency: 0.19,
      /** Sunlight through a petal: keeps blossoms clear of orange and yellow. */
      backlightTint: [1.08, 0.94, 0.99] as readonly [number, number, number],
      /** Depth of the shade inside the blossom clouds, and the rose-lavender it falls into. */
      canopyShadeMax: 0.44,
      shadeTint: [0.64, 0.46, 0.56] as readonly [number, number, number],
      /** Translucent blossoms cast a slightly airier shade than dense maple leaves. */
      shadowOpacityMax: 0.42,
      /** Purplish-mahogany cherry bark, and its pale lenticels (short bands across the limb). */
      barkDark: [0.026, 0.015, 0.018] as readonly [number, number, number],
      barkLight: [0.098, 0.06, 0.066] as readonly [number, number, number],
      lenticelTint: [0.19, 0.13, 0.135] as readonly [number, number, number],
      lenticelStrength: 0.26,
      /**
       * Wood stout enough to carry birds (User request 2026-12-26). `limb`: × `BoughSpec.radius`;
       * `twig`: radius at its foot (share of its limb there, at most `twigMax`); `tip`: at every
       * tip; `taper`: 1 thins out evenly, less sooner; `landscape`: all of it on wide screens,
       * where blossoms and birds are drawn larger too.
       */
      wood: { limb: 2.1, twig: 0.52, twigMax: 0.028, tip: 0.0075, taper: 1, landscape: 1.35 },
      /**
       * How boughs and twigs spring under birds (the wind never makes them rebound). `*Pace`:
       * × how quickly they follow the wind (`boughFreq*`, `twigFreq*`); `slowedBy`: per unit of
       * weight; `damping`: ratio (0.13: some three swings to be seen); `*Give`: how far a tip goes
       * down per unit of weight on it, `giveMax` at most; `stalkLag`: how far the blossoms stay
       * behind on their stalks (radians per unit/s).
       */
      bounce: {
        boughPace: 4.2,
        twigPace: 3,
        slowedBy: 0.1,
        damping: 0.13,
        boughGive: 0.018,
        twigGive: 0.036,
        giveMax: 0.3,
        stalkLag: 0.12,
      },
    },

    /** How the blossom clusters shed their petals (`OverhangingBranches.tryDetachLeaf()`). */
    sakuraShedding: {
      /** Petals a cluster gives before it rests and blooms anew. */
      petalsPerCluster: 6,
      /** Size of a cluster that has given them all: it only thins out, no hole opens in the canopy. */
      thinnedScale: 0.88,
      /** How quickly it thins out (1/s). */
      thinningRate: 0.35,
      /** Where on a blossom they sit (share of its radius) and how steeply they rise (radians), and their puff downwind (units/s). */
      petalFrom: 0.58,
      petalRise: 0.38,
      puff: 0.25,
      /** Seconds in which a petal comes out from under the flowers around it. */
      emergeTime: 0.22,
      /** Kick (units/s) the twig gets, a fraction of what a whole leaf gives it. */
      recoil: 0.02,
      /** A gust this far into its rise over the canopy sets off a flurry (share of its duration). */
      gustFront: 0.14,
    },

    /**
     * The same trees asleep in winter: no leaf hides the wood, so it grows one generation further
     * (limb, twig, fine sprig) and carries the snow. Places, reach and wind are those of `branches`.
     */
    winterBranches: {
      /** Gnarl of the limbs (world units), and length of the twigs against leafy ones. */
      gnarl: 0.03,
      leaderStretch: 1.35,
      twigStretch: 1.5,
      /**
       * Bare wood sweeps further out over the water than foliage, which would hide the koi: share of the
       * visible width in portrait and in landscape, and a world-unit cap.
       */
      reach: [0.66, 0.32, 3.6] as readonly [number, number, number],
      /** Limbs meander (share of their length, and at most of their band's breadth), and all wood turns at its nodes (radians). */
      meander: 0.055,
      meanderShare: 0.12,
      kinks: 0.26,
      /** Side twigs that are nearly limbs themselves: which on each bough, their length against the others, thickness (share of the limb there). */
      stoutTwigs: [1, 4] as readonly number[],
      stoutStretch: 1.7,
      stoutThickness: 0.62,
      sprigsPerStout: 6,
      /** Side twigs and sprigs leave their wood at a sharper angle than under foliage (radians). */
      twigFork: [0.42, 0.78] as readonly [number, number],
      /** Room kept past the twigs for the sprigs growing out of them (world units). */
      sprigReach: 0.1,
      /** Third generation: how many grow on a twig, and on the leader at the end of a limb. */
      sprigsPerTwig: [2, 4] as readonly [number, number],
      sprigsPerLeader: 4,
      /** The first grows this far up its twig (0 foot .. 1 tip), the last this far. */
      sprigFrom: 0.26,
      sprigTo: 0.9,
      /** Length (world units low over the water), fork angle and crook (radians), room between them. */
      sprigLength: [0.18, 0.34] as readonly [number, number],
      sprigFork: [0.4, 0.74] as readonly [number, number],
      sprigCrook: 0.34,
      /** How far twigs, sprigs and the short shoots close to the lens bend to find room (1: as under foliage). */
      twigSupple: 0.75,
      sprigSupple: 0.55,
      foregroundSupple: 0.3,
      sprigRoom: 0.075,
      /** Radius at its foot, as a share of the twig there. */
      sprigThickness: 0.55,
      /** Its own trembling in the wind, on top of its twig's sway (radians per unit of wind). */
      sprigFlex: 0.1,
      wood: { limb: 1, twig: 0.5, twigMax: 0.0115, tip: 0.002, taper: 0.62, landscape: 1.08 },
      /** Damp charcoal bark, and the silvery lichen on it. */
      barkDark: [0.022, 0.02, 0.022] as readonly [number, number, number],
      barkLight: [0.095, 0.088, 0.084] as readonly [number, number, number],
      /** Young shoots against old bark. */
      shootTint: [2.8, 2.25, 1.95] as readonly [number, number, number],
      /** Dormant buds: a crimson-umber swelling at the end of every shoot (radius × the tip's, length in units). */
      budTint: [0.2, 0.034, 0.03] as readonly [number, number, number],
      budSwell: 1.9,
      budLength: 0.017,
      /**
       * Snow lying along the wood: how high it is piled (world units, plus a share of the wood's
       * radius), and how much more of it lies in a fork.
       */
      snowBase: 0.0045,
      snowPerRadius: 0.82,
      snowInForks: 0.55,
      /** Radius of wood too thin to hold any, and from which it holds all it can: fine shoots stay bare. */
      snowHolds: [0.0042, 0.0085] as readonly [number, number],
      /**
       * It was blown there: how far it leans off the top of the wood (x and z per unit of height). Less far
       * back where the eye looks from the side and sees the bark anyway (z: per unit of its slant).
       */
      snowLean: [-0.32, -1.15, 0.9] as readonly [number, number, number],
      /** Slope (rise over length) from which it begins to slide off, and at which none stays. */
      snowSlope: [0.45, 0.95] as readonly [number, number],
      /** How closed the cover is on a limb and at the tip of a twig (1 never broken .. 0 only tufts). */
      snowCover: [0.95, 0.08] as readonly [number, number],
      /** Room beside a strand for its snow (× the snow's height). */
      snowRoom: 1.35,
      /** Perches: only on wood at least this thick (radius in units), and this far apart. */
      perchRadius: 0.0055,
      perchApart: 0.16,
      /** Lacy shade of bare twigs on the pond floor. */
      shadowOpacity: 0.34,
      shadowBlurPx: 1.5,
    },

    /**
     * Autumn: now and then, in still air, a ginkgo lets go: golden fans come down everywhere at once
     * (`ShowerTuning`).
     */
    ginkgoShower: {
      first: [80, 150] as readonly [number, number],
      again: [260, 520] as readonly [number, number],
      lasts: 16,
      leaves: [38, 52] as readonly [number, number],
      airborne: 24,
      afloat: 52,
      branchShare: 0.3,
      windMost: 0.5,
      rainMost: 0.05,
    },
    /**
     * Cherry petals and whole blossoms on their way down and afloat. Whatever is not named here is as
     * for the autumn leaves (`falling`).
     */
    sakuraFalling: {
      /** Sizes (× `LEAF_PLANE_SIZE`). */
      petalScaleMin: 0.38,
      petalScaleMax: 0.52,
      blossomScaleMin: 0.48,
      blossomScaleMax: 0.6,
      /** Larger on wide screens, where the pond is drawn small: the notch in a petal still shows. */
      landscapeSize: 1.3,
      /** Share of falling pieces that are whole blossoms. */
      blossomFallShare: 0.05,
      /** Afloat when the season begins, and at most. */
      initialPetalCount: 24,
      initialBlossomCount: 2,
      maxFloating: 44,

      maxAirborne: 14,
      firstDelay: 1.2,
      /** Single petals in between, now and then in calm air. */
      intervalMean: 2.4,
      intervalMin: 0.5,
      intervalMax: 7,
      windRateGain: 0.8,
      gustChance: 0,
      gustChanceWind: 0,
      /** *Hanafubuki*: from this wind on, each gust over the boughs shakes a flurry loose. */
      flurryWind: 0.45,
      flurryPetals: [3, 7] as readonly [number, number],
      flurryStagger: [0.12, 0.52] as readonly [number, number],
      /** Share of petals that come off the boughs in view (portrait, landscape); the rest blows in. */
      branchShare: [0.72, 0.58] as readonly [number, number],
      /** None starts in front of the lens: so close, a pale petal is only a grey veil. */
      nearLensShare: 0,
      nearLensShareLandscape: 0,
      sideStartYMin: 5.2,
      sideStartYMax: 8.2,
      landscapeTargetMin: -0.55,
      landscapeGlide: 3.8,

      /** Flight of a petal: hardly any weight, so it dances, slips far sideways and goes with the wind. */
      petalFlight: {
        gravity: 1.9,
        flatFallSpeed: 0.62,
        releaseSpeed: 0.04,
        edgeDragRatio: 0.05,
        pressureLead: 0.013,
        gyrationSq: 0.0034,
        tiltDampingMin: 1.6,
        tiltDampingMax: 3.6,
        spinRateMax: 3.6,
        windGain: 1.85,
        gustSwirl: 0.42,
        guideSpeedMax: 0.95,
        cushionHeight: 0.8,
        cushionLeveling: 60,
      },
      /** A whole blossom drops calyx first and turns like a pinwheel. */
      blossomFlight: {
        gravity: 2.6,
        flatFallSpeed: 1.0,
        releaseSpeed: 0.08,
        edgeDragRatio: 0.16,
        pressureLead: 0.006,
        gyrationSq: 0.0046,
        tiltDampingMin: 3.4,
        tiltDampingMax: 4.8,
        spinRateMax: 5.2,
        windGain: 1.35,
        gustSwirl: 0.32,
        guideSpeedMax: 1.0,
        cushionHeight: 1.0,
        cushionLeveling: 50,
      },

      /** A petal weighs almost nothing: the faintest ring where its edge touches, barely one as it lies down. */
      contactSplash: { size: 0.42, strength: 0.008, durationScale: 0.38 },
      flopSplash: { size: 0.42, strength: 0.0035, durationScale: 0.38 },
      flopPoints: 3,
      landingSurfaceWave: 0.015,
      rockKick: 0.5,
      rainKick: 0.6,

      /**
       * *Hanaikada* (flower rafts): the water's skin draws petals whose middles are closer than
       * `petalGatherReach` together (units/s²), and they ride along with each other (`raftGrip`, 1/s).
       * Any koi, tap or outflow is far stronger and scatters them. `raftShare` of the first petals
       * already lie in such rafts.
       */
      petalGatherReach: 0.22,
      petalGatherPull: 0.022,
      raftGrip: 1.6,
      raftShare: 0.6,
      /** Speed of its own a petal has on the water: least, and how much more. */
      courseSpeed: [0.004, 0.006] as readonly [number, number],
    },

    /** Soaked petals under water. Whatever is not named here is as for the autumn leaves (`sunken`). */
    sakuraSunken: {
      maxLeaves: 36,
      restingAtStart: 10,
      /** A petal counts for this many leaves when the undercurrent decides whether to come. */
      crowding: 0.5,
      minFloating: 18,
      soakMin: 22,
      soakMax: 75,
      maxAwash: 6,
      awashMin: 4,
      awashMax: 8,
      slipSplash: { size: 0.42, strength: 0.004, durationScale: 0.36 },
      /** Lighter than a leaf: it hangs in the water, and the current takes it sooner. */
      gravity: 0.2,
      flatFallSpeed: 0.17,
      pressureLead: 0.014,
      gyrationSq: 0.0016,
      stillTurn: 1.6,
      liftOffMin: 0.25,
      liftOffMax: 0.65,
    },

    /**
     * Leaves shed by the trees above: they fall past the viewer (blurred by a real lens blur
     * while close to the screen), flutter down, land, float, and finally get waterlogged & sink.
     */
    falling: {
      /** Speed (world units / s) of a leaf sliding off a shoreline boulder it came down on. */
      stoneSlideSpeed: 0.55,
      /** Leaves in the air at the same time. */
      maxAirborne: 9,
      /** A gust (from this wind on) shakes a handful loose at once: how many, and seconds between them. */
      flurryWind: 0.3,
      flurryLeaves: [2, 5] as readonly [number, number],
      flurryStagger: [0.14, 0.6] as readonly [number, number],
      /** Seconds before the first leaf after the app opens. */
      firstDelay: 2.5,
      /** Random pause between falls: exponential around the mean, clamped (shorter in wind). */
      intervalMean: 8,
      intervalMin: 1.6,
      intervalMax: 17,
      /** Extra fall rate per unit of weather wind strength above calm. */
      windRateGain: 1.5,
      /** Chance (+ per unit of wind) that a gust shakes several leaves loose at once. */
      gustChance: 0.24,
      gustChanceWind: 0.35,
      gustLeavesMax: 4,
      /** Seconds between the leaves of one gust. */
      gustStaggerMin: 0.25,
      gustStaggerMax: 1.5,
      /** Share of leaves that start right in front of the viewer (the rest blow in from the side). */
      nearLensShare: 0.62,
      /** The same on wide screens, whose sides a leaf starting at the lens cannot reach. */
      nearLensShareLandscape: 0.25,
      /** Wide screens: leftmost landing spot (normalized) and how far across a leaf may glide. */
      landscapeTargetMin: -0.4,
      landscapeGlide: 2.4,
      /** Start height ranges (the camera is at `cameraHeight`). */
      nearStartYMin: 8.9,
      nearStartYMax: 9.5,
      sideStartYMin: 5.2,
      sideStartYMax: 8.0,

      /**
       * The viewer's lens, shared by boughs, falling leaves and dragonflies (`lensBlurAt()`): radius
       * of the blur disc at the camera (world units), shrinking to 0 at the water.
       */
      lensAperture: 0.04,
      /** Distance before the nearest water at which the lens is still sharp. */
      focusDepth: 0.35,
      /** Distances from the camera between which a leaf fades in (right against the lens). */
      nearFadeStart: 0.75,
      nearFadeEnd: 1.7,

      /**
       * Flight: a light plate with strong drag across its face, little along it, and a centre of
       * pressure ahead of its middle. Swaying, stalling, gliding and spiralling come out of that.
       */
      gravity: 3.2,
      /** Steady falling speed lying flat (world units/s; edge-on dives are faster). */
      flatFallSpeed: 1.25,
      /** Speed of its own a leaf has on the water: least, and how much more (world units/s). */
      courseSpeed: [0.02, 0.016] as readonly [number, number],
      /** Gentle downward start of a leaf letting go of a branch (world units/s). */
      releaseSpeed: 0.12,
      /** Drag along the leaf's face, as a fraction of the drag across it. */
      edgeDragRatio: 0.04,
      /** Centre-of-pressure lead (world units): larger = quicker, tighter sway. */
      pressureLead: 0.025,
      /** Squared gyration radius (world units²) of the leaf about an axis in its face. */
      gyrationSq: 0.012,
      /** Tilt damping (1/s): below ≈ 3 the leaf flutters; random per leaf. */
      tiltDampingMin: 1.8,
      tiltDampingMax: 3.4,
      /** Peak spiralling spin (rad/s) from a leaf's own twist, random per leaf and direction. */
      spinRateMax: 2.4,
      /** Breeze up in the air (world units/s) per unit of weather wind strength, and random gust swirl. */
      windGain: 1.1,
      gustSwirl: 0.35,
      /** Strongest breeze (world units/s) guiding a leaf toward its landing spot. */
      guideSpeedMax: 1.1,
      /** Height over which the air cushion above the water levels a landing leaf. */
      cushionHeight: 1.3,
      cushionLeveling: 50,

      /** Seconds for a landed leaf to flop flat onto the water. */
      settleTime: 0.45,
      /** Share per second of an overlap worked off when a leaf lands on a pad or another leaf. */
      landingSlideRate: 1.4,
      /**
       * Landing ripple. The lower edge touches first (one small ring); then the blade flops flat
       * and pushes the water out all round its outline: `flopPoints` small sources at `flopReach`
       * of its radius, whose rings join into one soft ring that starts where the leaf ends. A
       * single source under the middle dies away before it clears the leaf.
       */
      contactSplash: { size: 0.5, strength: 0.034, durationScale: 0.5 },
      flopSplash: { size: 0.62, strength: 0.028, durationScale: 0.6 },
      flopPoints: 5,
      flopReach: 0.72,
      /** Share of the landing pose left when the blade slaps down. */
      flopAt: 0.42,
      /** Analytical wave that rocks floating pellets nearby. */
      landingSurfaceWave: 0.07,
      /** Rocking of a floating leaf after a landing or a raindrop: kick (rad/s), rate (Hz), decay (1/s). */
      rockKick: 0.75,
      rockHz: 1.35,
      rockDecay: 2.1,
      /** Kick a raindrop gives a floating leaf (rad/s). */
      rainKick: 0.42,

      /**
       * Beyond this many floating leaves the longest-floating one gets waterlogged, whatever its
       * size (new falls pause at `maxFloating + maxAirborne`).
       */
      maxFloating: 18,
    },

    /**
     * Waterlogged leaves. After a while some of the smaller floating leaves soak through: one side
     * dips under (`awash`), the rest follows, and the leaf flutters down and comes to rest on the
     * pond floor until a surge of the undercurrent (`habitat.undercurrent`) sweeps it out of view.
     */
    sunken: {
      /** Leaves under water at the same time, awash, sinking, resting and swept (one draw call). */
      maxLeaves: 22,
      /** Leaves already lying on the floor when the app opens. */
      restingAtStart: 5,
      /** How much one of them counts when the undercurrent decides whether to come. */
      crowding: 1,
      /** Leaves up to this size get waterlogged by themselves, with this chance. */
      smallScaleMax: 1.0,
      smallSoakChance: 0.8,
      /** Seconds afloat before a small leaf starts to go under. */
      soakMin: 16,
      soakMax: 60,
      /** Never fewer than this many left afloat. */
      minFloating: 7,
      /** Leaves awash at the same time, and how long one lies half under before it slips away (s). */
      maxAwash: 4,
      awashMin: 8,
      awashMax: 13,
      /** Lean of an awash leaf (radians): its low side lies under water, its high side stays dry. */
      awashTilt: 0.34,
      /** Tiny ring as the last edge slips under. */
      slipSplash: { size: 0.5, strength: 0.012, durationScale: 0.45 },

      /**
       * Movement in water, the same plate forces as in the air (`falling.gravity` ...) but slow
       * and heavily damped: weight in water, falling speed lying flat, drag along the face.
       */
      gravity: 0.32,
      flatFallSpeed: 0.27,
      edgeDragRatio: 0.07,
      /** Slow-speed drag (1/s): a leaf left alone comes to a stop. */
      creepDrag: 0.35,
      pressureLead: 0.03,
      gyrationSq: 0.005,
      /** How quickly turning dies away in still water, and is taken on from a full current (1/s). */
      stillDamping: 0.8,
      turnRate: 2.6,
      /**
       * Tumbling in the shear over the floor (Jeffery's equations for a thin disc): it glides
       * lying flat, then flips over quickly. `discRatio` thickness over width, `shearGain` how
       * much the eddies rolling along the floor add to the mean shear.
       */
      discRatio: 0.34,
      shearGain: 3.6,
      /** Random turning (rad/s) in still water and in the current's eddies; their up-and-down flow. */
      stillTurn: 1.3,
      eddyTurn: 1.5,
      eddyLift: 0.42,
      /** Part of the current (0..1) that lifts a leaf off the floor, random per leaf. */
      liftOffMin: 0.35,
      liftOffMax: 0.85,
      /** Height of a resting leaf over the floor. */
      restHeight: 0.022,
      /** Pull that tips a leaf standing on its edge over (1/s²), and speed at which stones lift it. */
      tipOver: 9,
      floorLift: 1.4,
      /** Steepest the current climbs over a stone ahead (rise per unit of way). */
      riseMax: 0.7,
      /** Fastest a shoreline boulder eases it aside (units/s). */
      boulderShove: 0.5,
      /** A koi this close to a resting leaf (world units) stirs it up. */
      koiStirRadius: 0.34,
    },

    /**
     * Rain on leaves and lily pads. Beads appear one by one, swell and run off; on the pads the
     * water gathers in small pools. Levels are 0..1 and follow the rain with a delay.
     */
    wetness: {
      /** Wetness reached at rain strength r: `r ^ exponent` (drizzle ≈ 0.6, storm 1). */
      rainExponent: 0.4,
      /** Seconds (time constant) to get wet in a storm; lighter rain takes `1 / strength` longer. */
      wetTime: 4.5,
      dryTime: 26,
      /** The same for the pools on the pads. */
      poolFillTime: 11,
      poolDryTime: 55,
      /** Beads per painted leaf and pad, and their radius (leaf widths), largest and smallest. */
      dropsPerLeaf: 26,
      dropsPerPad: 40,
      dropRadiusMax: 0.04,
      dropRadiusMin: 0.009,
      /** Share of the beads that lie along ribs, folds and hollows, where water gathers. */
      dropsOnRibs: 0.55,
      /** Size of the pads' beads relative to the leaves' (a pad is painted 2.5 times as large). */
      padDropScale: 0.85,
      /** Petals are small: they carry fewer beads, larger in proportion. */
      dropsPerPetal: 6,
      petalDropScale: 2,
      /** The same for each blossom on the boughs. */
      dropsPerBloom: 9,
      bloomDropScale: 1.75,
      /** Beads swell and run off this often per second in a storm. */
      runOffRate: 0.03,
      /** Light lost by a soaked blade, and brightness of the glints. */
      soakedDim: 0.2,
      glintGain: 1.0,
      /** How much more light than that a glint out of focus keeps while the blur spreads it. */
      softGlintGain: 2.6,
      /** How far a pool runs toward the low side of a tilted pad (world units per radian). */
      poolSlosh: 1.1,
      /** Tilt a raindrop gives a pad (rad/s at the rim), the pad's rocking rate (Hz) and decay (1/s). */
      padKick: 0.22,
      padHz: 0.9,
      padDecay: 2.4,
    },
  },

  /**
   * The pond's other animals (`PondFauna`). One world unit is about 33 cm (a koi is ≈ 60 cm long), so
   * all sizes are true to life. Counts are [portrait, landscape]: the wide pond holds more.
   */
  fauna: {
    /** Small fish living in shoals between the koi (`FishShoals`). */
    shoals: {
      /**
       * Per shoal: fish [portrait, landscape], length range, depth range it cruises in, back and
       * flank colour. Golden rice fish (himedaka) keep near the surface; gudgeon (tamoroko) and
       * bitterling (tanago) work the floor.
       */
      schools: [
        { count: [9, 10], size: [0.15, 0.19], depth: [-0.5, -0.24], back: 0xd9924a, flank: 0xf6cf96 },
        { count: [11, 12], size: [0.23, 0.31], depth: [-2.0, -1.2], back: 0x8b8458, flank: 0xdfe0cb },
        { count: [0, 9], size: [0.2, 0.25], depth: [-1.7, -0.8], back: 0x5d716e, flank: 0xe3d9dc },
      ],
      /** Speeds (units/s): dawdling at night, cruising, and fleeing. */
      restSpeed: 0.05,
      cruiseSpeed: 0.36,
      fleeSpeed: 1.9,
      /** Fastest change of speed (units/s²), calm and fleeing. */
      calmAccel: 1.5,
      fleeAccel: 11,
      /** Distance kept from the next fish and radius of the shoal (× body length). */
      spacing: 1.15,
      spread: 2.6,
      /** Free water kept round a koi (beyond its body), and how fast one must swim to scare them. */
      koiRoom: 0.34,
      koiScareSpeed: 1.0,
      /** Seconds spent roaming, picking at a stone, plant or the silt, and hiding after a fright. */
      roamTime: [9, 24],
      grazeTime: [9, 26],
      hideTime: [4, 10],
      /** Chance that a shoal comes to pick through the silt a grazing koi stirs up, within reach. */
      followChance: 0.05,
      followReach: 4.2,
      followTime: [6, 13],
      /** In the cold: share of their pace as they cruise, and how often a shoal hangs beside cover instead of roaming. Frightened they dart as ever. */
      winter: { cruise: 0.58, shelter: 0.55 },
    },

    /** Pond frogs on the lily pads and boulders (`Frogs`). */
    frogs: {
      count: [3, 4],
      /** Body length without legs (≈ 7–8 cm). */
      size: [0.225, 0.26],
      /** Smallest pad (radius) that carries one. */
      minPadRadius: 0.2,
      /** Seconds between moves, at full activity (evening, rain) and by day. */
      sitTimeActive: [9, 30],
      sitTimeCalm: [16, 60],
      /** Leaps: furthest from perch to perch, arch height share, and gravity (units/s²). */
      leapReach: 1.55,
      leapArch: 0.34,
      gravity: 7.5,
      /** Share of moves that end in the water even with a perch in reach. */
      plungeChance: 0.24,
      /** Startled by a splash or a koi at the surface this close. */
      startleReach: 0.62,
      swimSpeed: 0.95,
      swimDepth: -0.3,
      /** Seconds it hangs at the surface with only its eyes out before it climbs out. */
      floatTime: [4, 16],
      splash: { size: 0.85, strength: 0.075, durationScale: 0.8 },
      /** Mean seconds between calls of one frog: at night or in rain, and by day. */
      callEvery: [16, 110],
      /** On mild, dry spring evenings: this much more often, but in shorter calls. */
      springEvening: 0.35,
    },

    /** Japanese pond terrapins (ishigame): basking, swimming, coming up for air (`Terrapins`). */
    terrapins: {
      count: [2, 2],
      /** Length of the shell (≈ 17 and 13 cm). */
      sizes: [0.52, 0.4],
      /** Seconds on a stone in the sun, and of swimming before it hauls out again. */
      baskTime: [70, 190],
      swimTime: [35, 80],
      /** Seconds between breaths, and with the head out of the water. */
      breathEvery: [26, 55],
      breathTime: [5, 12],
      /** Needs this much sun (elevation) and at most this much cloud, rain and wind to bask. */
      baskMinSun: 0.2,
      baskMaxCloud: 0.8,
      baskMaxRain: 0.08,
      baskMaxWind: 0.7,
      swimSpeed: 0.3,
      walkSpeed: 0.11,
      /** On its stone it looks about, stretches out in the sun or naps with its head drawn in (seconds). */
      lookTime: [7, 16],
      stretchTime: [12, 32],
      napTime: [14, 42],
      /** How far in the head is during a nap: snout and eyes at the shell's rim .. out of sight. */
      napDrawn: [0.55, 0.95],
      /** Taking fright (`ShellReflex`): the head snaps into the shell. */
      fright: {
        /** A splash, a dive or your finger beside it frightens it this far off, a falling leaf or a gulp less. */
        reach: 1.35,
        smallReach: 0.95,
        /** A finger sweeping over the water faster than this frightens it too (units/s); a slow one does not. */
        handSpeed: 3,
        /** Seconds the head stays in after a light and after a bad fright; then it peeks out this long. */
        hideTime: [1.2, 8],
        peekTime: [0.9, 2.8],
        /** Out again, and in for a nap: share of the way per second (scared: a tenth of a second). */
        outSpeed: 0.3,
        napSpeed: 0.2,
        /** Frights (0..1 each) that add up to this send it into the water, after a frozen moment. */
        nerve: [0.9, 1.9],
        freezeTime: 0.55,
        /** Seconds in which most of its unease wears off. */
        forgetTime: 18,
        /** A koi startles it by dashing past its head this fast (units/s); then it is used to them (seconds). */
        koiDash: 1.1,
        usedToKoi: [7, 18],
      },
      splash: { size: 1.0, strength: 0.09, durationScale: 0.9 },
      /** Seconds until a wet shell has dried in the sun. */
      dryTime: 45,
    },

    /** Dragonflies (akatombo and shiokara-tonbo): only on dry, light, fairly calm days (`Dragonflies`). */
    dragonflies: {
      count: [2, 3],
      /** Body length. */
      size: [0.2, 0.235],
      /** Sun elevation at which the first come and all are out; wind and rain that keep them away. */
      sunFrom: 0.14,
      sunFull: 0.42,
      windMax: 0.62,
      rainMax: 0.04,
      /** Heights above the water it lives at: skimming, mid-air, and among the tops of the boughs, never above `ceiling`. */
      low: [0.45, 1.5],
      mid: [1.9, 3.1],
      near: [4.4, 5.2],
      ceiling: 5.4,
      /** Chance that it next climbs all the way up (one at a time) or to mid-air; seconds it stays there. */
      nearChance: 0.34,
      midChance: 0.25,
      nearTime: [2, 7],
      levelTime: [3, 10],
      /** Fastest climb or descent (units / s): some 4 s from the water to the top. */
      climb: 1.3,
      /** Share of the lens blur (`lensBlurAt()`) it gets: 1, the same as everything else up there. */
      lensShare: 1,
      dartSpeed: 2.9,
      cruiseSpeed: 1.25,
      accel: 9,
      /** Never straight: steady wandering turn (rad / s), and sudden turns (every s, by rad, rad / s). */
      wanderTurn: 2.4,
      veerEvery: [0.5, 2.4],
      veerBy: [0.5, 2.3],
      veerSpeed: 7,
      /** Seconds between stops, and of a stop in the air or on a perch. */
      flyTime: [1.4, 5.5],
      hoverTime: [0.8, 4],
      perchTime: [4, 16],
      perchChance: 0.24,
      /** Seconds between two chases of the same dragonfly. */
      chaseEvery: [9, 28],
      /** Seconds one stays away after it has flown off. */
      awayTime: [6, 30],
      /** A female dips her tail to lay eggs: chance per hover, and the tiny ring it leaves. */
      dipChance: 0.2,
      dipSplash: { size: 0.44, strength: 0.012, durationScale: 0.4 },
      /** Their colours: red darters and a powder-blue skimmer in autumn, azure and emerald in spring. */
      colors: { autumn: [0xb8341a, 0x6f8fa6, 0xc24a1e], sakura: [0x7fb0c8, 0x3f8f6a, 0x8fb4d6] },
    },

    /**
     * Birds in the boughs and at the water (`CanopyBirds`). In the cherry season a small flock of
     * Japanese white-eyes (mejiro) and brown-eared bulbuls (hiyodori) that come for the nectar, in
     * winter a flock of long-tailed tits (enaga) and one kingfisher (kawasemi).
     * Lengths are world units up in the boughs, some 3.5 cm of real blossom to 0.14.
     */
    birds: {
      whiteEye: {
        count: [4, 5],
        /** Tip of the bill to tip of the tail (11.5 cm). */
        size: [0.39, 0.42],
        /** Seconds a flock works through the blossoms, and is gone in between (at the busiest hour). */
        stay: [50, 110],
        away: [12, 34],
        rainMax: 0.12,
        windMax: 0.62,
        /** Speeds (units/s): from twig to twig, and coming or going. */
        flitSpeed: 1.75,
        travelSpeed: 2.45,
        /** Share of its speed left as its feet touch the wood. */
        touchdown: 0.35,
        /**
         * How it flies: how hard it can gather speed and brake (units/s²), and lean on the air in a turn
         * (v²/r, units/s²); how much faster it drops and slower it climbs (share of its speed on the
         * steepest way); how far it strays from its way (units); seconds it swoops on half-closed wings
         * on its way down (0: never), and then glides on open ones.
         */
        flight: { thrust: 20, brake: 15, grip: 26, fall: 0.3, stray: 0.28, swoop: 0, glide: 0 },
        /** Seconds between one bird and the next when they arrive. */
        follow: [0.18, 0.58],
        /** Usual way from perch to perch. */
        hop: [0.25, 0.8],
        /** Flowers it drinks from at one perch, seconds at each, and of looking about in between. */
        flowers: [1, 3],
        sipTime: [0.45, 1.1],
        lookTime: [0.15, 0.6],
        /** Farthest out on a twig it sits (0 fork .. 1 tip), and room it needs to the edge of the view. */
        foothold: 0.74,
        margin: 0.2,
        /** Chance that it hangs out to one side of its twig, and how far over (radians); never past `backToViewer`. */
        hangChance: 0.45,
        hang: [0.4, 1],
        /** Wing beats per second; in longer flights it closes its wings for this share of every bound (s). */
        beat: 12.5,
        bound: 0.42,
        boundClosed: 0.28,
        /** Weight on its twig (a white-eye is 1), how hard it lands on it (units/s: along its way, and down), and its bough's share of that. */
        weight: 1,
        twigKick: 0.3,
        twigPress: 0.3,
        boughShare: 0.08,
        /** Petals shaken loose. */
        landingPetals: 0.08,
        sipPetals: 0.03,
      },
      bulbul: {
        count: [1, 2],
        /** 27.5 cm. */
        size: [0.82, 0.88],
        stay: [30, 75],
        away: [26, 80],
        /** Drizzle does not trouble it. */
        rainMax: 0.36,
        windMax: 0.75,
        flitSpeed: 2.1,
        travelSpeed: 3.3,
        touchdown: 0.3,
        flight: { thrust: 11, brake: 9, grip: 17, fall: 0.35, stray: 0.16, swoop: 0.5, glide: 0.24 },
        follow: [1.1, 2.4],
        hop: [0.5, 1.5],
        flowers: [1, 4],
        sipTime: [0.6, 1.3],
        lookTime: [0.5, 1.7],
        /** So heavy a bird keeps to the thicker wood. */
        foothold: 0.42,
        margin: 0.3,
        hangChance: 0.12,
        hang: [0.45, 0.85],
        beat: 8.8,
        bound: 0.62,
        boundClosed: 0.34,
        /** Seven times as heavy in life: the wood gives ever less the more it is bent. */
        weight: 3.2,
        twigKick: 0.8,
        twigPress: 0.7,
        boughShare: 0.3,
        landingPetals: 0.55,
        sipPetals: 0.12,
      },
      /** The northern long-tailed tit with its white face (shima-enaga), "snow fairy". */
      enaga: {
        /** How many come at most, and at least. */
        count: [4, 5],
        /** 14 cm, more than half of it tail. */
        size: [0.48, 0.51],
        stay: [55, 115],
        away: [12, 30],
        rainMax: 0.1,
        windMax: 0.45,
        flitSpeed: 1.65,
        travelSpeed: 2.25,
        touchdown: 0.35,
        flight: { thrust: 18, brake: 14, grip: 24, fall: 0.3, stray: 0.32, swoop: 0, glide: 0 },
        follow: [0.2, 0.65],
        hop: [0.25, 0.85],
        /** In winter: buds and bark it picks at. */
        flowers: [1, 3],
        sipTime: [0.35, 0.9],
        lookTime: [0.2, 0.8],
        foothold: 0.82,
        margin: 0.24,
        hangChance: 0.4,
        hang: [0.35, 0.9],
        beat: 13,
        bound: 0.5,
        boundClosed: 0.34,
        weight: 0.95,
        twigKick: 0.34,
        twigPress: 0.36,
        boughShare: 0.09,
        landingPetals: 0,
        sipPetals: 0,
      },
      /** The kingfisher: always alone. */
      kawasemi: {
        count: [1, 1],
        /** 17 cm, almost a quarter of it bill. */
        size: [0.62, 0.62],
        stay: [90, 170],
        away: [30, 65],
        rainMax: 0.1,
        windMax: 0.45,
        /** Fast and straight, on whirring wings. */
        flitSpeed: 2.7,
        travelSpeed: 4,
        touchdown: 0.3,
        flight: { thrust: 15, brake: 12, grip: 24, fall: 0.5, stray: 0.05, swoop: 0, glide: 0 },
        follow: [0.1, 0.2],
        hop: [0.7, 1.8],
        /** How often it looks round before it changes its perch, and for how long each time. */
        flowers: [4, 8],
        sipTime: [0, 0],
        lookTime: [1.8, 3.6],
        foothold: 0.6,
        margin: 0.34,
        hangChance: 0,
        hang: [0, 0],
        beat: 12,
        bound: 1.5,
        boundClosed: 0.1,
        weight: 1.6,
        twigKick: 0.5,
        twigPress: 0.5,
        boughShare: 0.16,
        landingPetals: 0,
        sipPetals: 0,
      },
      /** Autumn's Daurian redstart: always alone, upright, and never still for long. */
      jobitaki: {
        count: [1, 1],
        /** 15 cm. */
        size: [0.54, 0.54],
        stay: [80, 160],
        away: [25, 60],
        rainMax: 0.1,
        windMax: 0.55,
        flitSpeed: 2,
        travelSpeed: 2.9,
        touchdown: 0.33,
        flight: { thrust: 16, brake: 13, grip: 22, fall: 0.35, stray: 0.2, swoop: 0, glide: 0 },
        follow: [0.1, 0.2],
        hop: [0.5, 1.5],
        /** How often it looks round before it changes its perch, and for how long each time. */
        flowers: [2, 5],
        sipTime: [0, 0],
        lookTime: [0.9, 2.2],
        foothold: 0.66,
        margin: 0.28,
        hangChance: 0,
        hang: [0, 0],
        beat: 11.5,
        bound: 0.5,
        boundClosed: 0.3,
        weight: 1.3,
        twigKick: 0.4,
        twigPress: 0.42,
        boughShare: 0.11,
        landingPetals: 0,
        sipPetals: 0,
      },
      /** When it is out; what it picks up between the leaves on the stones (times at each, seconds each takes); and how deep it bows as its tail shivers (radians). */
      autumn: {
        activity: [
          [6.4, 0],
          [7.1, 1],
          [11, 1],
          [13, 0.75],
          [15.5, 1],
          [17.3, 0],
        ],
        nightMax: 0.25,
        pecks: [2, 5],
        peckTime: [0.5, 0.8],
        bow: 0.34,
      },
      /** When the birds of winter are out: calm, light days without more than a flurry of snow. */
      winter: {
        activity: [
          [7, 0],
          [7.6, 1],
          [11, 1],
          [13, 0.7],
          [15, 0.95],
          [16.5, 0],
        ],
        nightMax: 0.15,
        snowMax: 0.35,
        /** Chance that one of the long-tailed tits is missing from the flock. */
        oneMissing: 0.5,
        /** Pieces of snow that come loose as one lands on a twig, leaves it and picks at it: for a white-eye's weight, where the wood is this thick (radius) and snowy. */
        shake: { land: [12, 22], leave: [7, 13], pick: [1, 4] },
        shakeFrom: [0.0035, 0.009],
      },
      /**
       * A wing beat (radians): the wings swing `sweep` up and down from `middle`, are drawn in (`flex`,
       * 0..1) and droop at the wrist on their way up, and `twist` leading edge down on their way down.
       * `cruise`: strength of the beats between take-off and landing. `exposure`: seconds one picture
       * takes in, over which the wings are smeared, as the eye sees them.
       */
      stroke: { middle: 0.22, sweep: 0.98, flex: 0.44, droop: 0.55, twist: 0.26, cruise: 0.8, exposure: 0.013 },
      /** Sizes, distances and speeds on wide screens, where the blossoms are drawn larger too. */
      landscapeScale: 1.35,
      /** Down at the water nothing is drawn larger: between these heights a bird takes on its size in the boughs. */
      growBetween: [0.8, 3.4],
      /** How busy they are over the day: [solar hour, 0..1]; nobody is out before or after. */
      activity: [
        [5.8, 0],
        [6.6, 1],
        [10, 1],
        [12.5, 0.5],
        [14.5, 0.6],
        [16, 0.85],
        [17.6, 0],
      ],
      nightMax: 0.3,
      /** Seconds until the first of a kind comes after the start or when the weather clears. */
      firstAfter: { whiteEye: [3, 6], bulbul: [14, 28], enaga: [2, 5], kawasemi: [9, 18], jobitaki: [4, 9] },
      /**
       * How far a sitting bird may turn over to either side, measured from where its back squarely faces
       * the viewer (radians). Farther over it shows them its belly, and looks as if it lay on its back.
       */
      backToViewer: { whiteEye: 0.75, bulbul: 0.75, enaga: 0.34, kawasemi: 0.34, jobitaki: 0.45 },
      /** White bellies show sooner: a winter bird leans out less, the further its bill or its tail already points at the viewer (radians, from .. to). */
      tippedToViewer: [0.6, 1.15],
      /** Room between the places of two birds in the boughs (× their mean length): so that each can turn and lean without touching the other, and at the least. */
      seatRoom: { wanted: 1, least: 0.8 },
      /** Seconds until one that was frightened off comes back to its flock. */
      backAfter: [2, 6],
      /** Seconds until one that found its way in barred tries again. */
      joinAgain: [0.25, 0.5],
      /**
       * Room a bird leaves others when it plans its way (× length): two on the wing (`air`); past one
       * that sits, its own `wings` and the other's `body`, which reaches `half` its length to bill and
       * tail. It goes round them as little as it can, by one of `reach`, never above `ceiling`: the
       * `price` of a detour stands against the time it would be too near to someone (`care`), and it goes no
       * farther aside than `swerve` × the square of the seconds it has for that.
       */
      flightRoom: { air: 0.85, wings: 0.6, body: 0.16, half: 0.34, reach: [0.3, 0.55, 0.85, 1.2], ceiling: 5.4, price: 0.16, care: 14, swerve: 4.2 },
      /** Height over the water at which they come and go. */
      travelHeight: [4.5, 5],
      /** Seconds after which the flock moves on to another bough. */
      shiftEvery: [9, 20],
      /**
       * Small birds resting side by side on one twig (mejiro-oshi; enaga-dango, also in threes): chance
       * per move, seconds, distance (× length), and how far from the other the one that joins it comes
       * down before it shuffles up to it: at least, and where the twig is long enough for open wings.
       */
      huddleChance: { whiteEye: 0.2, bulbul: 0, enaga: 0.42, kawasemi: 0, jobitaki: 0 },
      huddleTime: { whiteEye: [6, 12], bulbul: [6, 12], enaga: [11, 20], kawasemi: [6, 12], jobitaki: [6, 12] },
      huddleGap: { whiteEye: 0.3, bulbul: 0.3, enaga: 0.31, kawasemi: 0.3, jobitaki: 0.3 },
      huddleLanding: [0.48, 0.85],
      /** A bulbul drives white-eyes off this near its perch, and often picks theirs. */
      bullyReach: 0.75,
      bullyChance: 0.22,
      /** A tap or splash this close (as seen on the water) puts them up. */
      startleReach: 0.6,
      /** Side of the picture each is drawn into (pixels). */
      pictureSize: { whiteEye: 256, bulbul: 512, enaga: 256, kawasemi: 512, jobitaki: 512 },
      /** Their brightness beside the blossoms, and the light the canopy takes from one that sits in it. */
      lightGain: 1.25,
      canopyShade: 0.1,
      /** Shade of a sitting bird on the blossoms under it: strength, and softness (× length). */
      shadeOnBlossoms: 0.55,
      shadeSoftness: 0.05,
      /** Shadow of a flying bird on the pond floor, and of one that skims the water. */
      floorShadow: 0.16,
      lowShadow: 0.7,
      /**
       * Down at the water: white-eyes come two or three together to a boulder at the bank, bulbuls
       * alone. They fly low over the water, come down on the stone, look round, hop to the edge and
       * drink: bill in, head up, swallow. Bulbuls also bathe: from the stone onto the water, breast
       * and feet first, and straight up again.
       */
      water: {
        /** Seconds until one of a flock is thirsty: after it came, and after the last time. */
        thirstFirst: { whiteEye: [9, 20], bulbul: [8, 17], enaga: [12, 24], kawasemi: [1e6, 1e6], jobitaki: [6, 12] },
        thirstAgain: { whiteEye: [32, 60], bulbul: [24, 44], enaga: [28, 52], kawasemi: [1e6, 1e6], jobitaki: [16, 30] },
        /** They keep to the trees in heavier rain than this. */
        rainMax: 0.14,
        /** How many go down together, and seconds from one to the next. */
        party: { whiteEye: [2, 3], bulbul: [1, 1], enaga: [2, 3], kawasemi: [1, 1], jobitaki: [1, 1] },
        follow: [0.25, 0.9],
        /** They drink within this of each other, at one stone or the next. */
        partyReach: 1.7,
        /** Heights: skimming the water, and where they pass the edge of the boughs, down and up. */
        skim: { whiteEye: 0.32, bulbul: 0.36, enaga: 0.34, kawasemi: 0.3, jobitaki: 0.34 },
        passDown: 2.3,
        passUp: 3.3,
        /** Clear way they keep beside the boughs. */
        besideBoughs: 0.8,
        /** Seconds of looking round on the stone before they trust the place, and between two gulps. */
        waryTime: [0.6, 1.5],
        lookTime: [0.25, 0.9],
        /** Gulps, and seconds each takes: bending down, bill in the water, head up to swallow. */
        gulps: { whiteEye: [3, 5], bulbul: [2, 4], enaga: [3, 5], kawasemi: [0, 0], jobitaki: [1, 3] },
        gulpTime: { whiteEye: [1.15, 1.5], bulbul: [1.5, 2], enaga: [1.1, 1.5], kawasemi: [1, 1], jobitaki: [1.2, 1.6] },
        /** Hops on the stone (× length): how far, how high, and seconds each takes. */
        hop: { reach: 0.38, height: 0.13, time: 0.17 },
        /**
         * Share of the visits at which they bathe, and so many times over. A bulbul flies out onto the
         * water, this far from the stone; white-eyes hop in from the rim of one boulder, two or three
         * side by side, and straight out again.
         */
        bathChance: { whiteEye: 0.5, bulbul: 0.6, enaga: 0, kawasemi: 0, jobitaki: 0 },
        baths: { whiteEye: [3, 5], bulbul: [2, 3], enaga: [0, 0], kawasemi: [0, 0], jobitaki: [0, 0] },
        bathReach: [0.8, 1.6],
        /**
         * It keeps clear of koi, and of where they will be so many seconds on. It waits for them to pass,
         * looking round so many times at most; from half of that on it minds only those above this depth.
         */
        koiAhead: 0.7,
        koiDepth: -0.4,
        bathWaits: 6,
        /** Looks round at most, while the others of its party are not there yet. */
        partyWaits: 9,
        /** Seconds it is in the water, and how fast the water slows it (1/s). */
        washTime: { whiteEye: [0.6, 1.15], bulbul: [0.32, 0.5], enaga: [0.6, 1.15], kawasemi: [0.32, 0.5], jobitaki: [0.6, 1.15] },
        washDrag: { whiteEye: 9, bulbul: 6.5, enaga: 9, kawasemi: 6.5, jobitaki: 9 },
        /** Ducks of a white-eye's head and breast per second: under, and up again, water over its back. */
        ducks: 2.7,
        /** Seconds of shaking its feathers dry after the last bath, and between two, and of preening after the last. */
        shakeTime: [0.6, 1],
        shakeBetween: [0.24, 0.45],
        preenTime: [2.5, 5.5],
        /** Chance that one comes or goes low over the water. */
        lowPassChance: { whiteEye: 0, bulbul: 0.45, enaga: 0, kawasemi: 1, jobitaki: 0 },
        /** Rings: a bill dipping in, a bird dropping into the water and beating it, a drop falling back. */
        sipSplash: {
          whiteEye: { size: 0.44, strength: 0.03, durationScale: 0.45 },
          bulbul: { size: 0.52, strength: 0.052, durationScale: 0.55 },
          enaga: { size: 0.44, strength: 0.03, durationScale: 0.45 },
          kawasemi: { size: 0.44, strength: 0.03, durationScale: 0.45 },
          jobitaki: { size: 0.44, strength: 0.03, durationScale: 0.45 },
        },
        bathSplash: {
          whiteEye: { size: 0.62, strength: 0.095, durationScale: 0.65 },
          bulbul: { size: 1, strength: 0.19, durationScale: 1 },
          enaga: { size: 0.62, strength: 0.095, durationScale: 0.65 },
          kawasemi: { size: 0.86, strength: 0.21, durationScale: 1 },
          jobitaki: { size: 0.62, strength: 0.095, durationScale: 0.65 },
        },
        washSplash: {
          whiteEye: { size: 0.5, strength: 0.05, durationScale: 0.48 },
          bulbul: { size: 0.62, strength: 0.08, durationScale: 0.6 },
          enaga: { size: 0.5, strength: 0.05, durationScale: 0.48 },
          kawasemi: { size: 0.7, strength: 0.11, durationScale: 0.7 },
          jobitaki: { size: 0.5, strength: 0.05, durationScale: 0.48 },
        },
        dropSplash: { size: 0.42, strength: 0.006, durationScale: 0.3 },
        /** Drops thrown up: radius, how many as it goes in, per second in the water and while it shakes, share that ring. */
        dropRadius: [0.006, 0.019],
        bathDrops: { whiteEye: 11, bulbul: 26, enaga: 11, kawasemi: 30, jobitaki: 11 },
        washDrops: { whiteEye: 52, bulbul: 70, enaga: 52, kawasemi: 70, jobitaki: 52 },
        shakeDrops: { whiteEye: 16, bulbul: 42, enaga: 16, kawasemi: 48, jobitaki: 16 },
        dropRings: 0.4,
        /**
         * Now and then (share of its trips down) a bulbul hovers beside the fountain's falling water and
         * sips from it on the wing: how often it dips its bill in, and seconds from one dip to the next.
         */
        pourChance: 0.22,
        pourSips: [2, 3],
        pourSipTime: 0.56,
        /** Drops its bill knocks out of the falling water, per second. */
        pourDrops: 46,
        /** A koi at the surface or gulping this close puts them up. */
        koiReach: 0.7,
      },
      /** A bulbul flies out after mayflies: seconds from its coming, and from one to the next, and how far off it sees them. */
      hunt: {
        first: [5, 12],
        again: [13, 28],
        reach: 4.6,
        /** Seconds it watches its prey first. */
        watch: [0.55, 1.1],
        /** Its pace as it takes one (× its way there). */
        snatch: 0.5,
      },
      /**
       * The kingfisher's dive after small fish: up from its stone or twig, over, and head first into
       * open water; a moment later it is out again and back on its perch.
       */
      dive: {
        /** Seconds until the first after it came, from one to the next, and until it tries again if no water is clear. */
        first: [11, 20],
        again: [35, 70],
        retry: [2, 5],
        /** How far off (as seen on the water) it goes for a fish, and how high it rises for that. */
        reach: [0.9, 5.4],
        rise: 1.45,
        /** Its pace in the dive (× its flight), and how long and deep it is under. */
        pace: 1.35,
        under: 0.45,
        depth: 0.34,
        /**
         * Room it wants: to ice (`ShoreIce.at()`), to the falling water, and to every koi above this depth. It looks
         * at the koi again as it turns over, on its way down and as it strikes, and breaks off if one is nearer by then.
         * To set out it wants so much more, since koi turn meanwhile.
         */
        iceRoom: 0.25,
        pourRoom: 0.8,
        koiRoom: 0.62,
        koiSpare: 0.3,
        koiDepth: -1.6,
        /** Small fish this near bolt. */
        fright: 1.9,
        /** Chance that it takes its next perch on a stone rather than in the boughs. */
        stoneChance: 0.68,
      },
    },

    /**
     * Mayflies (kagero) that rise from the pond on mild spring days and dance in a small swarm over
     * open water, fluttering up and sinking down again (`Mayflies`). Bulbuls take them in flight.
     */
    mayflies: {
      count: 7,
      /** Length of the body and of a wing, and of the tail threads. */
      body: 0.05,
      wing: 0.05,
      tail: 0.06,
      /** Middle of the swarm over the water, how far they stray from it, and how far one dances up and down. */
      height: [0.95, 1.3],
      stray: 0.34,
      dance: 0.15,
      /** Dances up and down per second, and share of each that goes up. */
      beat: [0.6, 0.95],
      rising: 0.36,
      /** Seconds from one to the next as they rise, for the way up, that the swarm stays, and until the next one. */
      follow: [0.4, 1.8],
      riseTime: [3, 5],
      stay: [70, 150],
      away: [9, 24],
      /** Between these hours of the sun, below this much wind and rain. */
      hours: [7.5, 17.4],
      windMax: 0.5,
      rainMax: 0.04,
    },

    /** Pond skaters (amenbo) on calm open water; rain drives them under the banks (`WaterStriders`). */
    striders: {
      count: [6, 9],
      /** Span of the legs. */
      size: [0.15, 0.2],
      strokeEvery: [0.7, 3.4],
      strokeSpeed: 0.85,
      drag: 3.6,
      rainMax: 0.12,
      strokeSplash: { size: 0.42, strength: 0.0042, durationScale: 0.3 },
    },

    /** Pond snails (kawanina) grazing over the mossy stones at a snail's pace (`PondSnails`). */
    snails: { count: 9, size: [0.075, 0.11], speed: 0.009, winterPace: 0.45 },

    /** Overhead light on animals under water (the koi's is `overheadLight.koiGain`). */
    lampGain: 0.4,
    /** Bell crickets in the garden on dry autumn nights (0 = off). None sing in the cherry season. */
    cricketVolume: 0.0065,
  },

  /**
   * Sound stage & recorded garden sounds (`PondAudio`, files in `src/audio/samples`). Hours are
   * solar hours (`AtmosphereState.solarHour`: 6 = sunrise, 12 = midday, 18 = sunset, wherever the
   * user is), so what is heard always fits the light on the pond.
   */
  sound: {
    /** The bamboo spout pours day and night, so it is always heard; softer at night & in heavy rain. */
    fountain: {
      level: 0.25,
      trickleShare: 0.22,
      nightShare: 0.6,
      stormShare: 0.62,
      fadeIn: 2.5,
      pan: 0.56,
    },
    /** Gentle shoreline lapping bed (`water-lap.mp3`), breathing with breeze and hushed by downpours. */
    waterLap: {
      baseLevel: 0.032,
      windGain: 0.068,
      fadeIn: 1.8,
    },
    /** Far-field acoustic low-pass: open in clear air, hushed & softened in fog/mist and rain curtains. */
    atmosphere: {
      clearCutoffHz: 14000,
      mistCutoffHz: 3500,
      rainCutoffHz: 4400,
      /** Fresh snow swallows sound: what comes from afar is muffled while it falls, and under winter's fog. */
      snowCutoffHz: 1900,
      winterFogCutoffHz: 2900,
    },
    /** Three-tier rain soundstage (`rain-drizzle.mp3`, `rain-leaves.mp3`, `rain-heavy.mp3` when present). */
    rain: {
      drizzleLevel: 0.22,
      leavesLevel: 0.24,
      heavyLevel: 0.30,
      fadeIn: 1.4,
      /** Crisp individual water taps when visible raindrops hit lily pads & leaves (`catchRain`). */
      padDropLevel: 0.042,
      padDropMinIntervalSec: 0.16,
    },
    /** Garden breeze (`wind-trees.mp3` when present) and left-margin canopy gust swells (`leaf-rustle.mp3`). */
    wind: {
      bedLevel: 0.19,
      fadeIn: 1.6,
      /** Left-panned rustle triggered as a travelling gust bends the overhanging boughs (`takeGust`). */
      gustPan: -0.55,
      gustLevel: 0.14,
      gustMinStrength: 0.12,
      gustCooldownSec: 1.4,
      /** Duration range (s) of one synthesized or sampled leaf-rustle swell. */
      gustDuration: [1.9, 3.2] as readonly [number, number],
      /**
       * Winter: no leaf is left to rustle. A gust sighs through bare boughs (a soft band of noise that
       * rises and sinks with it, Hz), with a faint whistle on thin twigs over it. The breeze itself is
       * mostly that sigh too: share of the recorded trees that is left, and level of the noise.
       */
      bare: {
        sigh: [330, 780] as readonly [number, number],
        sighQ: 1.7,
        whistle: [980, 1520] as readonly [number, number],
        whistleQ: 15,
        whistleShare: 0.34,
        level: 0.17,
        duration: [2.8, 4.8] as readonly [number, number],
        bedShare: 0.3,
        synthBed: 0.1,
      },
    },
    /** Winter: what is heard at the window itself, right before the listener's ears (all synthesized). */
    window: {
      /** How far to the side it is heard at the edge of the pane. */
      pan: 0.6,
      /** Hard grains ticking against the glass: level, ring of the pane (Hz), least time between two. */
      tick: { level: 0.085, ring: [2100, 3900] as readonly [number, number], minIntervalSec: 0.03 },
      /** An icicle snaps: level, and how its ice rings (Hz; a long one lower). */
      crack: { level: 0.13, ring: [2500, 4600] as readonly [number, number] },
      slide: { level: 0.12 },
      /** A finger ploughs through the snow on the frame: soft rush, creak of packed snow (Hz), and speed (mm/s) at which it is full. */
      brush: { level: 0.15, creak: 0.05, pitch: [340, 620] as readonly [number, number], fullSpeed: 240, minIntervalSec: 0.055 },
      thump: { level: 0.15 },
      /** Fingers on wet glass: rush of the water, squeak of clean glass (Hz), and speed (mm/s) at which both are full. */
      rub: { level: 0.1, squeak: 0.045, pitch: [620, 1750] as readonly [number, number], fullSpeed: 260, restSec: 5 },
      breath: { level: 0.1, durationSec: 1.35 },
    },
    /** Rolling distant thunder (`thunder-rolls.mp3` when present, else dual-band harmonic synthesis). */
    thunder: {
      level: 0.34,
      panMax: 0.55,
      sliceSeconds: [4.5, 7.0] as readonly [number, number],
    },
    /** Tactile close-field water impacts (`water-drop.mp3`, `water-plop.mp3`) & finger drag swish. */
    tactile: {
      pelletDropLevel: 0.082,
      padDropSampleLevel: 0.055,
      plopSampleLevel: 0.13,
      gulpPlopLevel: 0.068,
    },
    /** Tactile slow finger-drag water swish panned under the user's finger. */
    dragSwish: {
      level: 0.048,
      minIntervalSec: 0.14,
      durationSec: 0.24,
    },
    /** Dry autumn night crickets (`crickets-night.mp3` layered with delicate suzumushi trills). */
    crickets: {
      bedLevel: 0.095,
      suzumushiShareWithBed: 0.55,
      fadeIn: 2.0,
    },
    /** Sampled pond frog calls (`frog-call.mp3`, 3 isolated croak slots synced to frog throat pulses). */
    frogs: {
      sampleLevel: 0.105,
      slotSeconds: 0.5,
      slotCount: 3,
    },
    /** A temple bell far off: single strokes around sunrise and around sunset, silent otherwise. */
    bell: {
      hours: [
        [4.7, 7.0],
        [16.6, 19.1],
      ],
      level: 0.11,
      /** Seconds from the start of its time to the first stroke, and between two strokes. */
      firstAfter: [8, 20],
      every: [150, 300],
      pan: -0.35,
      /** Gentle lower-mid warmth so the bronze overtones carry on small phone speakers (Hz, Q, dB). */
      warmth: { frequency: 310, q: 1.1, gainDb: 3.0 },
      /** Its echo off the hills: delay (s), share kept by each repeat, loudness, top (Hz). */
      echo: { delay: 0.52, feedback: 0.5, wet: 0.4, tone: 520 },
    },
    /** Small birds from first light until shortly before sunset, never in rain or a strong wind. */
    birds: {
      /** How much they sing over the day: [solar hour, 0..1]. */
      chorus: [
        [5.4, 0],
        [6.1, 1],
        [8.5, 1],
        [12, 0.35],
        [15, 0.4],
        [16.4, 0.6],
        [17.4, 0],
      ],
      level: 0.29,
      rainMax: 0.06,
      windMax: 0.62,
      /** Mist hushes birds slightly so fog feels quieter and more spacious. */
      mistQuietShare: 0.62,
      /** Chance to pick the solo spring songbird (`birds-spring.mp3`) during the Sakura season. */
      sakuraSpringShare: 0.38,
      /**
       * Winter: a wren or a few garden birds now and then, about a third as often as in autumn, and a
       * little softer; never a dawn chorus, and nobody sings while the fog lies thick (from .. to).
       */
      winter: { rate: 0.35, level: 0.8, fogHush: [0.3, 0.62] as readonly [number, number] },
      firstAfter: [2, 6],
      /** Seconds one piece of the recording lasts, and the pause after it at chorus 1 and 0. */
      piece: [6, 10],
      pauseBusy: 7,
      pauseQuiet: 50,
      fade: 1.5,
      panMax: 0.6,
    },
    /** Seconds between the end of a bell stroke and the next birds. */
    pauseAfterBell: 4,
    /** Seconds a sound takes to fade when its time is suddenly over (time or weather changed). */
    leaveFade: 1.5,
  },

  /** Corner Japanese bamboo fountain (kakehi) water stream, splash disturbance & koi reaction settings. */
  fountain: {
    /** Mean interval (seconds) between primary stream-plunge ripple pulses. */
    pulseIntervalMin: 0.16,
    pulseIntervalMax: 0.26,
    /**
     * The pour: radius of the jet at the lip (world units), how much of the thinning of falling
     * water shows (1 = all of it), and how many times per second its streaks run the length of
     * the stream (2.1 = true falling speed).
     */
    streamRadius: 0.092,
    streamThinning: 0.45,
    streamRunsPerSecond: 2.1,
    /** Density of the foam where the jet strikes. */
    foamStrength: 1.25,
    /** Share of their light the pour, foam and splash lose at night. */
    nightDim: 0.45,
    /** Splash source size & amplitude for the primary pouring stream impact (net-zero chirped rings). */
    splashSizeMin: 0.5,
    splashSizeMax: 0.8,
    splashStrengthMin: 0.034,
    splashStrengthMax: 0.062,
    /** How far from the jet's centre the pulses strike: scattered, their rings never add up to bold bands. */
    pulseScatter: 0.17,
    /** Analytical surface wave ring strength for rocking nearby floating pellets. */
    surfaceWaveStrength: 0.24,
    /** Outward surface current peak speed (world units / s) radiating from the plunge zone. */
    outflowSpeed: 0.92,
    /** Radius (world units) over which the fountain's surface current and ripples affect koi, pellets & leaves. */
    disturbanceRadius: 2.35,
    /** Inner turbulent plunge core radius (world units) that shallow koi instinctively veer or duck around. */
    plungeRadius: 0.88,
    /** Radius (world units) of the corner stone cluster that koi, pellets, and leaves steer clear of. */
    stoneObstacleRadius: 1.0,
    /**
     * Bank greenery among the corner stones, in the fountain's own axes (+z = the way the water
     * flows): [x, y, z, size, seed, kind]. kind 0 = mondo grass tuft, 1 = fern.
     */
    greenery: [
      [-0.66, 0.2, 0.02, 0.44, 5, 0],
      [0.3, 0.62, -0.28, 0.5, 6, 1],
      [0.62, 0.3, 0.12, 0.44, 7, 0],
      [-0.3, 0.72, -0.5, 0.52, 8, 1],
      [0.36, 0.5, -0.62, 0.56, 9, 1],
      [-0.78, 0.3, -0.42, 0.54, 10, 1],
      [0.86, 0.3, 0.02, 0.5, 11, 1],
      [0.26, 0.6, -0.06, 0.38, 12, 0],
      [-0.62, 0.5, -0.86, 0.56, 13, 0],
      [0.02, 0.7, -0.86, 0.6, 14, 1],
    ] as readonly (readonly [number, number, number, number, number, number])[],
    /** Sway of the greenery tips (share of their length): in still air, and extra per unit of wind. */
    greenerySwayCalm: 0.03,
    greenerySwayWind: 0.16,
    /** Distance of the fountain from the top-right corner of the view [x, z]. */
    insetPortrait: [0.5, 1.36] as readonly [number, number],
    insetLandscape: [1.95, 1.62] as readonly [number, number],
    /**
     * Water thrown up where the jet strikes: sheets round the jet at once, then drops, scraps of
     * torn water and wisps of mist in the air, and the speeds they are thrown up with (units/s;
     * 3.1 rises about 0.49).
     */
    gushCount: 11,
    gushUpMin: 1.5,
    gushUpMax: 2.9,
    dropletCount: 130,
    tongueCount: 22,
    mistCount: 12,
    splashUpMin: 0.8,
    splashUpMax: 3.1,
    tongueUpMax: 2.2,
    /** Ripple from a falling spray droplet: a tiny, short single ring. */
    dropletSplashSize: 0.44,
    dropletSplashStrength: 0.012,
    dropletSplashDurationScale: 0.45,
  },

  /**
   * Overhead light: one broad, soft source high above the whole pond, like a large diffuser. It
   * lights every part of the pond alike (no spotlights, no beams, no pools) and gives everything in
   * and on the water a soft, even shadow on the floor. A daylight sensor dims it up as the natural
   * light fails: under heavy cloud, in mist and rain, at dusk and through the night.
   */
  overheadLight: {
    /**
     * Output follows how dark it is (`AtmosphereState.darkness`: 0 clear day .. 1 night, by clouds
     * and dusk together): off up to `darknessOff`, then rising to full at night. A curve above 1
     * lets it start gently.
     */
    darknessOff: 0.08,
    darknessCurve: 1.15,
    /** Daylight left under the darkest sky (1 = a clear day), so dark days look dark. */
    skyLightMin: 0.22,
    /**
     * Direct sunlight (0 none .. 1 clear day) below which shadows and shade are entirely those of
     * the overhead light, and above which they are entirely the sun's.
     */
    daylightFull: 0.15,
    daylightOff: 0.85,
    /** By day: neutral white (≈ 4300 K), so colours look as they do in good daylight. */
    color: 0xfff4e8,
    /**
     * After dusk the garden is lit up as at an autumn night illumination (momiji raito-appu):
     * lantern amber on everything near and above the water, indigo by the time it reaches the floor.
     */
    nightColor: 0xffc27a,
    nightDeepColor: 0x6379d2,
    /** Colour of what is left of the sky's light under water while the garden is lit up. */
    nightSkyTint: [0.45, 0.54, 0.92] as readonly [number, number, number],
    /** Night factor over which white turns to amber and indigo (sunset .. half an hour later). */
    nightColorFrom: 0.12,
    nightColorFull: 0.42,
    /** Trace of the night's colours on dark days: at most this much, over this range of darkness. */
    dayWarmth: 0.5,
    dayWarmthFrom: 0.22,
    dayWarmthFull: 0.75,
    /** Depth at which most of the amber has turned to indigo. */
    nightColorDepth: 0.9,
    /** Share of the amber that tints the koi: their whites stay white, their reds red. */
    koiWarmth: 0.12,
    /** How fast the water over a koi turns that light to indigo, per unit of depth. */
    koiIndigo: 0.8,
    /** Glow of the lit-up maples and ginkgo over the bank (sunlight through them by day: ≈ 0.3). */
    leafGlow: 0.55,
    /** Direction toward the light: almost straight up, so shadows fall just beside what casts them. */
    direction: [-0.2, 1, -0.16] as readonly [number, number, number],
    /** Darkness of the shadows it casts (1 = those of the midday sun). */
    shadowStrength: 0.95,
    /** Extra darkness of the shadows of lily pads and leaves at full output. */
    leafShadowGain: 3,
    /** What the water takes from it per unit of depth (r, g, b). */
    waterAbsorb: [0.17, 0.04, 0.055] as readonly [number, number, number],
    /** Strength above the water, on the scale of the sun (≈ 1.4 by day). */
    surfaceIntensity: 1.15,
    /** More of it above the water at night: leaves, bamboo and stones stand out against the dark. */
    nightSurfaceGain: 1.35,
    /** Strength on the pond floor, its stones, and its plants and sunken leaves. */
    floorGain: 0.62,
    rockGain: 0.6,
    plantGain: 0.6,
    /** Shade of the banks and of drifting sun patches that the overhead light fills in (0..1). */
    evenness: 0.9,
    /** Koi: light on the body, wet sheen, and glow through the fins. */
    koiGain: 0.62,
    koiSheenGain: 0.2,
    koiFinGlow: 0.34,
    /** Light lost on the way down to a koi, per unit of depth (surface koi brightest, deep koi dim). */
    koiDepthAbsorb: 0.5,
    /** Koi at night: share of the daylight shading that is left, and extra colour against dim light. */
    koiNightBase: 0.32,
    koiVibrance: 0.28,
    /** Share of the night's water veil taken off the koi (more of it, and they seem to lie on the water). */
    koiVeilClear: 0.1,
    /** Light caught by the crests of rings and wakes. */
    waterCrestGain: 0.05,
    /**
     * *Yozakura* in the cherry season instead (blended by `AtmosphereState.sakuraMix`): moonlit ivory
     * with a breath of pink above the water, sapphire on the floor. White blossoms throw back far
     * more light than crimson leaves, so they need less of a glow.
     */
    sakura: {
      nightColor: 0xffe4dc,
      nightDeepColor: 0x627ad6,
      leafGlow: 0.4,
      /** What differs in the mirror image on the water (`waterMirror`). */
      waterMirror: {
        glow: 48,
        backlit: 0.4,
        leaves: 6.5,
        /** Light of the sky that comes through the blossoms on dark days (share of an open gap's). */
        dayBlossom: 0.3,
        /** Pearly sheen of the cherry boughs mirrored along the left bank by day. */
        sheen: 0.05,
      },
    },
    /**
     * *Yukimi* in winter instead (blended by `AtmosphereState.winterMix`): the ivory gold of snow
     * lanterns above the water, midnight blue under it. By day the light is as cool as the snow
     * clouds, without the trace of amber that autumn's dark days have.
     */
    winter: {
      color: 0xe2ebfb,
      deepColor: 0xb8c8f4,
      dayWarmth: 0,
      nightColor: 0xffe0b8,
      nightDeepColor: 0x4c68b8,
      /** Lantern light that has wandered through the snow: it glows a little on every side, wherever it lies. */
      snowGlow: 0.32,
      /** The same for the snow along the boughs, which is mostly seen on its shaded flank. */
      boughGlow: 0.62,
      waterMirror: {
        glow: 40,
        backlit: 0.3,
        leaves: 5,
        /** At night the near water lies velvety dark, and the lanterns shine in the far part of it: what is left of them near the viewer, and where (share of the screen, from its lower edge) that ends. */
        velvet: [0.2, 0.16, 0.66] as readonly [number, number, number],
        /** Snow on the mirrored boughs by day (share of the sky's light in an open gap). */
        daySnow: 0.55,
        /** Silvery sheen of the snowy boughs mirrored along the left bank by day, and how much of the pond they hide. */
        sheen: 0.012,
        hides: 0.4,
      },
    },
  },

  /** Winter garden: snow and ice on stones and bamboo, and what sleeps under the water (its trees: `foliage.winterBranches`). */
  /** What late November does to the garden (`AtmosphereState.autumnMix`); the boughs are in `foliage.branches`. */
  autumn: {
    /**
     * Course of the low sun (direction towards it): its way across from right to left and how far it
     * stands to one side at noon, its height at sunrise and at noon, and how far it stands over the
     * far bank at sunrise and at sunset.
     */
    sun: {
      across: 0.66,
      aside: -0.16,
      height: [0.36, 0.7] as readonly [number, number],
      behind: [-0.5, -0.2] as readonly [number, number],
      /** Depth of its shadows, and its strength on all that is above the water (x the other seasons'). */
      shade: 0.72,
      strength: 1.6,
    },
    /**
     * Daylight under clear, cold autumn water: its colour, the honey of the sun's patches on the floor
     * and the teal of the shade between them, and how clear the water is (x the usual veil).
     */
    water: {
      filter: [0.74, 1.0, 0.95] as readonly [number, number, number],
      sunlit: [1.62, 1.4, 1.02] as readonly [number, number, number],
      shaded: [0.66, 0.92, 1.0] as readonly [number, number, number],
      /** The patches of the last hour before sunset (and the first after sunrise). */
      golden: [3.1, 1.62, 0.62] as readonly [number, number, number],
      veil: 0.9,
      /** Light the ripples gather on the floor, x what it is in the other seasons. */
      caustics: 1.7,
      /** Height of the sun (y of its direction) over which calm water loses its sheen. */
      clearFrom: 0.3,
      clearFull: 0.5,
    },
    /** The floor: how much is left of the algae, and the share of spots with an old leaf in the silt. */
    floor: { algae: 0.4, leafShare: 0.55, leafAlpha: 0.8 },
    /** Moss gone olive and gold, above the water and below it. */
    moss: [1.42, 1.02, 0.62] as readonly [number, number, number],
    sunkenMoss: [1.16, 0.96, 0.8] as readonly [number, number, number],
    /** Water plants: their green, and the straw that the older ones have turned to. */
    plants: {
      tint: [1.02, 0.92, 0.72] as readonly [number, number, number],
      straw: [0.25, 0.165, 0.05] as readonly [number, number, number],
      turned: 0.62,
    },
    /** The bank round the fountain: tawny tips on grass and ferns, and what flowers and fruits there. */
    bank: {
      tips: [0.44, 0.255, 0.07] as readonly [number, number, number],
      tawny: 0.82,
      /** [x, y, z, size, seed] in the fountain's own axes. */
      tsuwabuki: [
        [-0.74, 0.34, -0.3, 0.46, 3],
        [0.98, 0.16, 0.2, 0.44, 8],
      ] as readonly (readonly [number, number, number, number, number])[],
      nanten: [[0.34, 0.6, -0.52, 0.5, 5]] as readonly (readonly [number, number, number, number, number])[],
    },
    /** Fallen leaves on boulders, fountain, bamboo and lily pads (`LeafLitter`). */
    litter: {
      seed: 4219,
      /** Room for this many, and how many may gather beyond those strewn at the start. */
      most: 180,
      gathers: 16,
      /** A gust leaves at least this share of them lying. */
      keeps: 0.72,
      /** Dry leaves per squared radius of a stone, and soaked ones at its waterline per radius. */
      perArea: 17,
      soakedPerRadius: 3.2,
      fountainRadius: 1.2,
      /** Places tried for each leaf: the most level, in a hollow, beside others. */
      tries: 26,
      /** Size (x `LEAF_SCALES`), and how much smaller the smallest are. */
      size: [0.84, 0.66] as readonly [number, number],
      /** Level (y of the normal) at which a leaf keeps its hold, and the height up to which the rock is wet. */
      holdsFrom: 0.66,
      wetBelow: 0.1,
      /** Share lying on their face. */
      flipped: 0.34,
      /** Where the ginkgo stands: [u, v, reach] over the view; elsewhere, its share of the leaves. */
      ginkgoPlaces: [
        [-1, 0.22, 0.42],
        [-0.8, 1, 0.45],
      ] as readonly (readonly [number, number, number])[],
      ginkgoShare: 0.24,
      /** Share of pads that carry one. */
      onPads: 0.62,
      /** Distances behind the bamboo's mouth at which one is draped over it. */
      onBamboo: [0.62] as readonly number[],
      /** What lying does to the colour, and the water at the rock's foot. */
      brown: [1.5, 0.98, 0.56] as readonly [number, number, number],
      browning: 0.62,
      soakedTint: [0.5, 0.42, 0.42] as readonly [number, number, number],
      soakedRoughness: 0.24,
      /** Shadow on the ground: strength, and how far it slides from under the leaf (x the light's slant). */
      shadow: 0.66,
      shadowCast: 0.05,
      /** Seconds from touching the stone to lying on it, and how far the wind lifts its rim. */
      settleTime: 0.55,
      stir: 0.34,
      /** Gusts that lift leaves off the stones: weakest wind, chance of each, and most at once. */
      liftWind: 0.3,
      liftChance: 0.55,
      liftMost: 3,
      /** Share of falling leaves that head for a stone while some are missing there, and otherwise. */
      refills: 0.4,
      strays: 0.06,
    },
    /** *Fukiyose*: leaves blown together on the sheltered water (`LeafDrifts`). */
    drifts: {
      seed: 977,
      most: 190,
      /** Rafts, and leaves in each (fewest and most). */
      portrait: [6, [11, 25]] as readonly [number, readonly [number, number]],
      landscape: [9, [12, 26]] as readonly [number, readonly [number, number]],
      /** Places looked at; how far round each stones and bank count as shelter, and the least of it a raft needs. */
      tries: 1400,
      shelterReach: 0.85,
      shelterFrom: 0.34,
      /** Distance between rafts, how far one spreads, and the share of its leaves that lie further out. */
      apart: 1.25,
      spread: 0.33,
      strays: 0.14,
      /** Kept clear of the falling water (x its plunge). */
      fountainRoom: 2.6,
      size: [0.62, 0.98] as readonly [number, number],
      flipped: 0.36,
      soaked: 0.5,
      /** Shade on the leaves below, and shadow on the floor. */
      shade: 0.5,
      shadow: 0.17,
      /** How the water takes them back to their place, and how it holds them (1/s², 1/s); the way a raft rides to and fro. */
      pull: 0.2,
      drag: 1.5,
      sway: 0.07,
      /** Koi part them: from this depth on, fully at that one; how far and how hard. */
      koiDepth: [-0.95, -0.35] as readonly [number, number],
      koiReach: 0.72,
      koiPush: 2.6,
      splashReach: 1.3,
      splashPush: 0.5,
      /** How fast they slide off pads and stones (1/s). */
      giveWay: 4,
    },
    /** Golden morning mist: `[solar hour, strength]`; at least `mist` of it in misty weather. */
    mist: {
      hours: [
        [0, 0],
        [4.6, 0.05],
        [5.8, 0.4],
        [7.4, 0.46],
        [8.5, 0.28],
        [9.6, 0.08],
        [10.4, 0],
        [24, 0],
      ] as ReadonlyArray<readonly [number, number]>,
      mist: 0.5,
      /** Light in it, and how far (0..1) the orange of the low sun pales in it to this gold: a veil of light, never brown dust. */
      light: 2.3,
      pale: 0.8,
      gold: [1.3, 1.02, 0.56] as readonly [number, number, number],
    },
    /**
     * What the water mirrors: lit maples by grey daylight (x the light of an open gap), and at night
     * softer gold, with more maples standing in the openings further off.
     */
    mirror: {
      dayLeaves: 2.1,
      /** Share of that over a koi: no leaves printed on its skin. */
      onKoi: 0.3,
      daySky: 0.7,
      nightSoft: 1.2,
      nightGlow: 0.5,
      farScale: 2.1,
      farBlur: 0.9,
      farHides: 0.9,
      farLeaves: 0.55,
      farNight: 0.1,
    },
  },
  winter: {
    /** How snow answers to light, wherever it lies (linear colours). */
    snow: {
      /** Settled snow in dry weather: depth of the caps, and cover of the boughs (1: fresh and deep). */
      settled: 0.76,
      onBoughs: 0.85,
      /** Lit by the sun, and what is left in its own shade by day and at night: ice blue, never grey. */
      crown: [0.95, 0.97, 1.0] as readonly [number, number, number],
      shade: [0.52, 0.66, 0.88] as readonly [number, number, number],
      shadeNight: [0.2, 0.3, 0.56] as readonly [number, number, number],
      shadeGain: 0.86,
      /** How far sunlight reaches round a drift. */
      wrap: 0.12,
      /** Strength of the sky, the sun and the overhead light on it: short of flat white. */
      sky: 1.3,
      sun: 1.5,
      lamp: 0.8,
      /** Ice crystals: cells per world unit, strength in the sun and what is left of it under the overhead light, tightness of a glint, share of cells that have one. */
      sparkleCells: 68,
      sparkle: 5,
      sparkleLamp: 0.4,
      sparkleSharpness: 36,
      sparkleFrom: 0.86,
      sparkleFull: 0.99,
    },
    /** Daylight under cold, clear water: its colour, and how far (0..1) what it lights fades to a mineral teal. */
    water: {
      filter: [0.72, 1.0, 1.14] as readonly [number, number, number],
      grey: [0.78, 1.08, 1.16] as readonly [number, number, number],
      fade: 0.18,
    },
    /** Snow cushions on the boulders (world units). */
    caps: {
      /** Height of the melt line above the wet band, and over which height snow gets full. */
      aboveWet: 0.045,
      meltBand: 0.14,
      /** On low stones the melt line lies at this share of their height. */
      lowStone: 0.45,
      /** Slope (y of the normal) from which snow stays, and where it lies in full. */
      slopeFrom: 0.32,
      slopeFull: 0.72,
      /** How softly these limits run into each other, and how often the outline is smoothed over the stone's edges. */
      blend: 0.35,
      outlineSmooth: 8,
      /** Its bays and tongues: depth (less on stones lower than `raggedFrom`) and number per world unit. */
      outlineRagged: 0.62,
      outlineScale: 3.6,
      raggedFrom: 0.3,
      /** Depth of a drift on a small and on a broad boulder, and the waterline radius of each. */
      thickness: [0.105, 0.165] as readonly [number, number],
      radius: [0.36, 0.7] as readonly [number, number],
      /** Steepness of the pillow's lip (exponent of the load), and how far it leans over (0 along the stone .. 1 straight up). */
      lip: 0.62,
      upright: 0.74,
      /** Width of the round lip (x depth), and how often its surface is smoothed over the stone's bumps. */
      lipWidth: 1.6,
      pillowSmooth: 5,
      driftScale: 2.4,
      driftOctaves: 4,
      driftLeast: 0.65,
      /** How far beyond its rim powder lies on the stone (in units of the field that draws the rim). */
      powderReach: 0.45,
      /** The rim is tucked this far into the stone. */
      tuck: 0.006,
      /**
       * Splashes keep the snow off round the fountain's plunge, and drops off its lip the rock below
       * (dark stone, against which the icicles show): radii (world units), from .. to shares of them.
       */
      plungeRadius: 1.1,
      dripRadius: 0.62,
      plungeFrom: 0.75,
      plungeTo: 1.35,
      /** Blown relief of its surface, and how much darker the crease at the stone is. */
      relief: 0.42,
      reliefScale: 0.85,
      grain: 0.17,
      grainScale: 2.3,
      /** Light lost in the pits between the grains (red, green, blue). */
      pits: [0.24, 0.2, 0.14] as readonly [number, number, number],
      crease: 0.76,
      creaseWidth: 0.22,
    },
    /** What winter does to the granite and its moss (`ShorelineBoulders`). */
    stone: {
      mossTint: [0.62, 0.78, 0.86] as readonly [number, number, number],
      rime: 0.42,
      rimeColor: [0.62, 0.72, 0.8] as readonly [number, number, number],
      /** Dark collar of melt water under the snow: its height above the wet band, and what it leaves of the light. */
      collar: 0.16,
      collarDarken: 0.46,
      collarSheen: 0.6,
      /** Powder snow on the granite just outside the caps: cover, colour, scale of its grain and how close to the rim it closes. */
      powder: 0.8,
      powderColor: [0.74, 0.81, 0.9] as readonly [number, number, number],
      powderScale: 2.3,
      powderFrom: 0.66,
    },
    /**
     * Snow on the bamboo spout: half its angle round the culm (degrees), depth, length left bare
     * behind the lip, how it sinks in at the knuckles and how far it leans from the culm's own upward
     * direction to the true one.
     */
    bamboo: {
      halfAngle: 54,
      depth: 0.085,
      behindLip: 0.14,
      nodeDip: 0.4,
      nodeWidth: 0.07,
      upright: 0.45,
      /** How uneven it is: its sides, its depth along the culm, lumps on it, and its crest to either side. */
      ragged: 0.42,
      drift: 0.55,
      lumps: 0.5,
      crest: 0.6,
      /** Length of the thawed end, and how far to the side it is drawn out (share of `halfAngle`). */
      tongue: 0.3,
      tongueAside: 0.5,
    },
    /** Icicles (*tsurara*), hanging straight down. */
    icicles: {
      /**
       * Round the spout: [degrees from its lowest line, distance behind the lip, length, radius].
       * Always on the side where they are seen clear of the pour and in front of dark wet stone: on
       * an upright screen that is right of it, on a wide one, where they lie along the pour, left.
       */
      spout: {
        portrait: [
          [45, 0, 0.3, 0.016],
          [63, 0.01, 0.2, 0.013],
          [80, 0.05, 0.28, 0.015],
          [90, 0.12, 0.19, 0.012],
        ],
        landscape: [
          [-52, 0, 0.3, 0.016],
          [-68, 0.02, 0.21, 0.014],
          [-84, 0.07, 0.3, 0.016],
          [-92, 0.16, 0.22, 0.014],
        ],
      } as Readonly<Record<'portrait' | 'landscape', readonly (readonly [number, number, number, number])[]>>,
      /** Under the corner boulder's ledge: [degrees from the way the water flows, length, radius], and where the ledge is. */
      ledge: [[78, 0.18, 0.013]] as readonly (readonly [number, number, number])[],
      ledgeHeight: [0.09, 0.24] as readonly [number, number],
      /** Rings left by freezing drops: depth (share of the radius) and number per unit of length. */
      ringDepth: 0.07,
      ringsPerUnit: 13,
      /** Swelling at its root. */
      rootFlare: 0.28,
      /** Flutes along it: number and depth. */
      flutes: 3,
      fluteDepth: 0.06,
      /** Refraction of what lies behind it, and how solid its clear body and its edges look. */
      bend: 0.05,
      body: 0.17,
      edge: 0.85,
      /** Brightness and narrowness of its edges; brightness and width (share of its radius) of the line of light down it. */
      rim: 0.8,
      rimSharpness: 2.8,
      line: 0.45,
      lineWidth: 0.14,
      /** Milky ice at its root, and the share of its length that has it. */
      milk: 0.45,
      collar: 0.18,
    },
    /** Hoarfrost on the bank's grass and ferns. */
    greenery: {
      tint: [0.26, 0.42, 0.42] as readonly [number, number, number],
      rime: 0.62,
      rimeFrom: 0.74,
      rimeColor: [0.7, 0.8, 0.88] as readonly [number, number, number],
    },
    /** The sleeping floor: algae left, cooler silt, and a few black old leaves. */
    floor: {
      algae: 0.4,
      siltTint: [0.86, 0.94, 1.02] as readonly [number, number, number],
      siltMix: 0.35,
      leafColor: [0.09, 0.08, 0.065] as readonly [number, number, number],
      leafAlpha: 0.28,
    },
    /** Water plants die back: height, sway and colour left. */
    plants: {
      height: 0.74,
      sway: 0.75,
      tint: [0.62, 0.86, 0.72] as readonly [number, number, number],
      tintMix: 0.7,
    },
    /** Thin ice along the shore, clear enough to see koi beneath it (`ShoreIce`; world units). */
    shoreIce: {
      height: 0.004,
      /** Grid on which it is laid out. */
      cell: 0.05,
      /** Width of the shelves round the boulders, and along the quiet banks (below 0: none in places). */
      collar: [0.16, 0.44] as readonly [number, number],
      /** What is left of it on the side of a boulder that faces the open pond. */
      exposed: 0.12,
      bank: {
        left: [0.1, 0.86] as readonly [number, number],
        top: [-0.35, 0.5] as readonly [number, number],
        bottom: [-0.3, 0.55] as readonly [number, number],
      },
      widthScale: 0.85,
      /** How readily neighbouring shelves grow together. */
      blend: 0.22,
      /** Lobes of its edge: depth (share of the width) and size. */
      scallop: 0.62,
      scallopSize: 0.27,
      /** Pieces smaller than this (square units) are not there. */
      crumb: 0.07,
      /** None within this many plunge radii of the falling water; over this stretch it sets in. */
      fountainClear: 2.2,
      fountainBlend: 0.7,
      /** How far from its edge things afloat take notice of it. */
      reach: 1.2,
      /** Pellets slide out onto water at most this far from the middle of the view (1: its edge). */
      outWithin: 0.9,
      /** World units one tile of the painted frost, cracks and bubbles covers. */
      paintingSpan: 2.3,
      /** What it lets through, how far it bends that, and how wide the frost scatters it. */
      tint: [0.86, 0.96, 1.0] as readonly [number, number, number],
      tintNight: [0.6, 0.66, 0.8] as readonly [number, number, number],
      bend: 0.045,
      blur: [0.002, 0.011] as readonly [number, number],
      /** Whiteness: of the ice itself, frost ferns, cracks, bubbles, the lip (thawing, in hard frost) and the snow it is frozen on by. */
      milk: 0.09,
      ferns: 0.1,
      cracks: 0.42,
      bubbles: 0.36,
      lip: [0.62, 0.9] as readonly [number, number],
      /** At night: how much of its frost and shine goes, what is left of the lip, and the lantern light along it. */
      nightCalm: 0.55,
      lipNight: 0.2,
      thread: 0.22,
      /** Soft reflections of the sky on its level places. */
      pane: 0.055,
      crust: 0.7,
      /** Width of the lip (share of the shelf's): here a hair, there broad. */
      lipWidth: [0.14, 0.4] as readonly [number, number],
      /** Older edges still seen in it: how many, how white. */
      nights: 2.2,
      olderEdges: 0.06,
      /** Round rim down to the water (share of the width). */
      rim: 0.16,
      /** How much of the white gives way over a koi, so its colours stay bright. */
      koiClear: 0.6,
      sheen: 1.6,
      glint: 0.5,
      /** How much of its frost a warm noon sun takes. */
      thaw: 0.6,
      /** Speed and grip with which pellets slide off it onto open water, and how fast drifting ones and pads are kept off. */
      slideSpeed: 0.55,
      slideGrip: 2.6,
      keepOffSpeed: 0.3,
    },
    /** Falling snow and the powder gusts shake from the boughs (`SnowSystem`; world units, seconds). */
    snowfall: {
      /** Flakes in view by `snowStrength`: Flurries, Snow, Heavy Snow, Blizzard. */
      count: [[0, 0], [0.28, 40], [0.62, 105], [0.86, 190], [1, 284]] as readonly (readonly [number, number])[],
      /** They come into view below this height, right under the lens. */
      top: 8.6,
      /** Flakes higher than this are in front of the boughs (whose snow lies up to 4.5). */
      boughTop: 4.5,
      size: [0.018, 0.036] as readonly [number, number],
      clumpShare: 0.52,
      clumpSize: [0.034, 0.072] as readonly [number, number],
      /** The pond is smaller on the screen in landscape: flakes are this much larger there. */
      landscapeSize: 1.3,
      fallSpeed: [0.55, 1.35] as readonly [number, number],
      /** Seconds one takes to come down (the wind may carry it off sooner), and how much faster than they leave new ones may come in. */
      fallSec: 3.6,
      refill: 3.2,
      /** Speed of the air at wind 1. */
      windSpeed: 1.7,
      /** From this strength on the air gets faster and more flakes are clumps, up to this in a full blizzard. */
      blizzard: { from: 0.86, windSpeed: 2.2, clumpShare: 0.68 },
      /** How readily a flake follows it, and how far and fast it swings. */
      airGrip: 3.2,
      flutter: 0.55,
      flutterRate: 0.75,
      /** Out of focus: up to this blur (in flake sizes) as opaque as in focus, then ever paler. */
      bokehFull: 0.95,
      bokehFade: 0.95,
      /** Light it takes from sky, sun and the overhead light, and how a crystal flashes. */
      sky: 0.62,
      sun: 0.34,
      lamp: 0.55,
      flash: 1.1,
      /** Time it takes to melt on the water and on the ice. */
      meltSec: [0.25, 0.45] as readonly [number, number],
      onIceSec: [1.2, 2.6] as readonly [number, number],
      /** Only the largest clumps dent the water, and not all of them. */
      dimpleFrom: 0.72,
      dimpleShare: 0.5,
      dimple: { size: 0.05, strength: 0.004, durationScale: 0.28 },
      /** Snow lies fully deep from this strength on; share of the depth gained or lost per minute. */
      deepFrom: 0.8,
      growPerMinute: 0.36,
      settlePerMinute: 0.12,
      /** Powder and crumbs off the boughs. */
      shed: {
        max: 640,
        /** Stretches of wood a full gust loosens snow from while it passes, and pieces per stretch. */
        gustSec: 1.3,
        places: 11,
        pieces: [70, 120] as readonly [number, number],
        scatter: 0.3,
        /** How much of it is dust and crumbs; the rest is single grains. Then their sizes. */
        share: { veil: 0.07, crumb: 0.05 },
        grain: [0.004, 0.011] as readonly [number, number],
        crumb: [0.01, 0.018] as readonly [number, number],
        veil: [0.035, 0.065] as readonly [number, number],
        /** The dust: how faint, and how much wider it grows. */
        veilAlpha: [0.04, 0.08] as readonly [number, number],
        veilSpread: [1.3, 1.8] as readonly [number, number],
        /** How brightly a tumbling grain catches the light. */
        glitter: 1.8,
        /** How much it pales out of focus. */
        fine: 1.4,
        life: [1.3, 2.8] as readonly [number, number],
        throwSpeed: 0.9,
        windSpeed: 1.5,
      },
    },
    /** Haze and steam over the cold water (`AtmosphereState.winterFogStrength`, `WinterFog`). */
    fog: {
      /** How strongly it scatters light onward (0 evenly .. 1), and what it takes of sky, sun and the overhead light. */
      forward: 0.46,
      sky: 0.5,
      sun: 0.95,
      lamp: 0.3,
      /** What a low sun makes of it, below the second height of the sun more and more, fully below the first. */
      gold: [1.1, 0.99, 0.78] as readonly [number, number, number],
      goldUnder: [0.3, 0.75] as readonly [number, number],
      /** Over a koi haze and steam thin out: fully up to the first distance from it, no more beyond the second. */
      koiRoom: [0.55, 1.6] as readonly [number, number],
      /** At night: how far it is pearl instead of the light's own colour. */
      pearl: 0.6,
      /** Low banks: heights of the three layers, drift (noise tiles per second at wind 1). */
      haze: {
        heights: [0.08, 0.34, 0.72] as readonly number[],
        drift: 0.012,
        /** Below the first there is open water, above the second the bank is closed. */
        open: [0.48, 0.84] as readonly [number, number],
        curl: 0.11,
        landscapeGrain: 0.6,
        /** How thick a bank is, and the most any one layer may cover. */
        opacity: 0.34,
        most: 0.35,
        /** Over a koi it is this much thinner. */
        koiClear: 0.75,
      },
      /** Steam rising off the water. */
      steam: {
        count: 32,
        from: 0.02,
        height: [0.95, 1.33] as readonly [number, number],
        width: [0.42, 0.74] as readonly [number, number],
        /** The pond is smaller on the screen in landscape: plumes are this much wider and lean over this much further there. */
        landscapeSize: 1.9,
        /** At most this wide (half) for its height as seen. */
        slim: 0.52,
        /** How far its top leans downwind at wind 1, at most in a direction of its own, and always away from the viewer. */
        lean: 0.95,
        stray: 0.45,
        leanAway: 0.75,
        curl: [0.12, 0.34] as readonly [number, number],
        /** Its billows: noise tiles per world unit, how they fold over, how ragged they leave its outline. */
        billow: 0.34,
        fold: 0.17,
        ragged: 0.9,
        /** Speed at which they climb (half noise tiles per second), seconds the plume lasts. */
        rise: [0.026, 0.045] as readonly [number, number],
        life: [6, 11] as readonly [number, number],
        footDrift: 0.16,
        opacity: 0.45,
        /** Over a koi it is this much thinner. */
        koiClear: 0.6,
        /** How many leave the water churned by the fountain. */
        plungeShare: 0.11,
      },
      /** On a clear day: `[solar hour, strength]`. */
      hours: [
        [0, 0.26],
        [3.8, 0.28],
        [4.5, 0.4],
        [5.9, 0.85],
        [7.7, 0.85],
        [8.5, 0.58],
        [9.4, 0.24],
        [10.6, 0.09],
        [11.6, 0.06],
        [14.6, 0.06],
        [16.6, 0.13],
        [18.4, 0.26],
        [24, 0.26],
      ] as ReadonlyArray<readonly [number, number]>,
      /** At least this much under a closed sky, and in mist. */
      overcast: 0.2,
      mist: 0.95,
      /** Share that a storm tears off, and the wind from which it begins to. */
      windTears: 0.8,
      windFrom: 0.62,
    },
    /** The only two lily pads left (indices of `foliage.lilyPads`), without buds, and their size. */
    pads: { indices: [2, 6] as readonly number[], scale: 0.72 },
  },

  /** Weather effects (3D falling raindrops, splash crowns, mist, wind, lightning). */
  weather: {
    /** Clock time of sunrise and sunset over the pond, and where its wind comes from (degrees, 0 = north). */
    sunriseHour: 6.25,
    sunsetHour: 18.75,
    windFromDeg: 225,
    /**
     * Falling rain (`FallingRain`), after real rain: many thin, see-through drops of every size, each
     * as fast as a drop of its size falls, blurred along its way by the exposure of the picture.
     * Millimetres and metres per second; `waterWaves.metresPerUnit` turns them into world units.
     */
    rain: {
      /**
       * Drops landing in view per second = `landings × rainStrength^landingsExponent`:
       * drizzle (0.28) ≈ 300, rain (0.62) ≈ 1610, heavy rain (0.86) ≈ 3210, thunderstorm 4400.
       */
      landings: 4400,
      landingsExponent: 2.1,
      /**
       * The largest of them leave a ring on the water: `rings × rainStrength^ringsExponent` per
       * second: drizzle ≈ 12, rain ≈ 58, heavy rain ≈ 111, thunderstorm 150.
       */
      rings: 150,
      ringsExponent: 2.0,
      /**
       * Nearly every drop you can see leaves a small ring of a few thin crests, finer than the ripple
       * grid can hold (`RainRings`): `perSecond × rainStrength^exponent` (drizzle ≈ 100, storm 1000).
       */
      fineRings: {
        perSecond: 1000,
        exponent: 1.8,
        max: 700,
        /** From one crest to the next at the front (world units), and how much longer the waves behind it get. */
        crest: 0.05,
        stretch: 0.09,
        /** How soon the crests behind the front die away. */
        trail: 0.55,
        /** Speed of the front (world units / s), life (s) and steepness for the smallest and the largest drop. */
        speed: 0.5,
        life: [0.34, 0.62] as readonly [number, number],
        slope: [0.3, 0.75] as readonly [number, number],
        /** Sheen of the sky on the walls of any ring in rain: those facing away from the open sky, and towards it. */
        sheen: [0.1, 1.05] as readonly [number, number],
        /** Fineness of the picture they are drawn into. */
        texelsPerUnit: 90,
      },
      /** Room for drops in the air and for splashes. */
      maxDrops: 2600,
      maxSplashes: 1300,
      /** Smallest and largest drop (diameter, mm). How many of each there are follows the rain rate. */
      diameter: [0.8, 5] as readonly [number, number],
      /**
       * On a wide screen the pond is seen from further off, and drops would be too fine and too few to
       * tell that it rains: how many more there are, how much larger and how much longer smeared.
       */
      wide: { landings: 1.35, size: 1.45, exposure: 1.3 },
      /** Height at which drops come into being unless they come into view further down. */
      top: 9.3,
      /** Speed of the air (m/s) per unit of wind. Small drops fall slowly, so it slants them the most. */
      windSpeed: 4.4,
      /** Exposure of the picture (s): how long a stretch of its way a drop is smeared over. */
      exposure: 1 / 42,
      /** How much of what lies behind it a drop of its own width hides, and at most. */
      opacity: 0.175,
      opacityMax: 0.5,
      /** How fast a drop pales as the lens spreads it (1: as much as real light does). */
      pale: 0.8,
      /** Thinnest streak (device pixels, half width); thinner drops are drawn paler instead. */
      thinnest: 0.7,
      /**
       * Drops tremble as they fall, so a streak is brighter here and darker there: how much (0..1) under
       * an open sky and in the light of lanterns. Measured streaks (Columbia's rain streak database) vary
       * by 4–20 % under a sky, and by nearly 100 % lit from one point: more by day makes them dashed.
       */
      tremble: [0.22, 0.5] as readonly [number, number],
      /** What a drop shows of the sky (how much of its colour is lost), of the sun behind the clouds, and of the light at night. */
      sky: 1.7,
      grey: 0.45,
      /** Brightest sky it is lit by in the faintest and in the heaviest rain (just above what each kind of rain has at noon). */
      skyMost: [0.62, 0.27] as readonly [number, number],
      sun: 0.1,
      lamp: 0.55,
      /**
       * Splash of a drop of 1 mm (world units), its life (s) for the smallest and the largest drop. In
       * footage of heavy rain on a puddle the bright flash has lost 84 % after 33 ms and is gone after
       * 67 ms, the dark dent after some 130 ms: longer, and splashes read as white petals on the water.
       */
      splashSize: 0.0145,
      splashLife: [0.09, 0.17] as readonly [number, number],
      splashOpacity: 0.85,
      /** Its light against that of a falling drop, and the share of its life it is smeared over. */
      splashLight: 1.35,
      splashSmear: 0.13,
    },
    /**
     * Raindrop splash ripple duration multiplier relative to normal splashes: one crisp ring,
     * maybe a faint second. Heavy storm drops ring for a shorter time so the larger number of
     * drops fits the splash-source pool (`ripple.splash.maxSources`).
     */
    rainSplashDurationScale: 0.45,
    rainSplashDurationScaleHeavy: 0.34,
    /**
     * Raindrop ripple size & strength, from a light drizzle drop to a heavy storm drop
     * (blended by rain strength 70 % and the drop's own energy 30 %). Real raindrops leave a
     * single small, quickly fading ring; the many drops together make the rainy texture.
     * Sizes stay ≥ 0.46: smaller sources ring at a wavelength the grid smooths away at once.
     */
    rainSplashSizeMin: 0.46,
    rainSplashSizeMax: 0.95,
    rainSplashStrengthMin: 0.012,
    rainSplashStrengthMax: 0.075,
    /**
     * Grey rain-curtain haze over the whole pond at full rain strength (scaled by rainStrength²):
     * a downpour veils the koi and pond bed, a drizzle barely at all.
     */
    rainHazeMax: 0.125,
    /** Thunderstorm lightning flash interval bounds (seconds). */
    lightningIntervalMin: 8.5,
    lightningIntervalMax: 18.0,
    /** Critically damped spring smooth times (seconds) for meditative time & weather transitions. */
    transition: {
      /** Serene glide smooth time when switching time presets or Live sync (~2.5 s to settle). */
      timePresetSmoothSec: 0.72,
      /** Nimble smooth time while scrubbing the 24-hour time slider (silky without lag). */
      timeScrubSmoothSec: 0.14,
      /** Sky, glare, cloud cover, wind & palette smooth time when changing weather (~2.3 s to settle). */
      weatherSmoothSec: 0.68,
      /** Slightly gentler precipitation & mist smooth time so clouds gather ahead of rainfall. */
      precipSmoothSec: 0.82,
      /** The light turning from one season's colours to the other's (~2 s to settle). */
      seasonSmoothSec: 0.55,
      /** Web Audio parameter smoothing time constant matching visual rain/breeze transitions. */
      audioTimeConstantSec: 0.65,
    },
  },
  /**
   * Rain on the window pane between the viewer and the pond: the screen itself (`src/glass/`).
   * Simulated in real units (millimetres, seconds, micronewtons), so what a drop does follows from
   * its size: it sticks while surface tension holds it and runs once its weight and the wind win.
   */
  glass: {
    /** Drops on the pane at most; once full, only a drop that lands on another one is added. */
    maxDrops: 1500,
    /**
     * Size of the pane: its short side is this many millimetres on a phone (`phonePx` CSS px wide),
     * and grows with the root of a larger screen, so that drops stay drops on a tablet or monitor.
     */
    shortSideMm: 74,
    phonePx: 390,
    shortSideMaxMm: 128,
    /** The window goes on past the screen: water also lands and runs this far outside it (mm). */
    marginMm: 9,
    /** Rain arriving on the pane. Drop sizes follow the rain rate (Marshall-Palmer). */
    rain: {
      /** Rain rate (mm/h) in a thunderstorm, and how steeply it falls off with `rainStrength`. */
      rateMax: 60,
      rateExponent: 2.9,
      /** Share of the falling rain that meets the upright pane: in still air, and per unit of wind. */
      catchCalm: 0.1,
      catchWind: 0.08,
      /** Drops smaller than this (diameter, mm) are left out: nobody sees them. */
      diameterMin: 0.22,
      diameterMax: 5.2,
      /** Drops running in over the top edge from the glass above, per second and 100 mm of width, and how large (mm³). */
      fromAbove: 2,
      fromAboveMm3: [3, 6],
      /** From this diameter on (mm) a drop throws tiny ones around as it hits. */
      splashFrom: 1.1,
      splashDrops: 9,
      /** Longest streak a raindrop leaves as it hits at a flat angle (logarithm of length over width). */
      streak: 1.1,
    },
    /** Water on glass. */
    water: {
      /** Surface tension (µN/mm), weight (µN/mm³), viscosity (µN·s/mm²). */
      surfaceTension: 72,
      weight: 9.81,
      viscosity: 0.001,
      /** Contact angle (degrees): how steeply a drop meets the glass. */
      contactAngle: 46,
      /**
       * Contact-angle hysteresis (cos receding - cos advancing): how firmly glass that is not quite
       * clean holds a drop. A drop at rest breaks loose at about 1.7 mm radius; once moving it is
       * held by `slidingShare` of it, and on glass still wet from another drop by `wetShare`.
       */
      hysteresis: 0.14,
      slidingShare: 0.74,
      wetShare: 0.5,
      /** Dirt on the glass: how much the hold differs from place to place (share of the mean). */
      dirt: 0.6,
      /** How strongly a running drop is drawn to the side where the glass holds less: it winds its way down. */
      steer: 1.5,
      /** Friction of the moving contact line (times viscosity, width and speed). */
      lineFriction: 420,
      /** Thickness of the film a running drop leaves behind (times that on clean, dry glass: Landau-Levich). */
      filmGain: 2.4,
      /** Seconds a track stays wet. */
      wetSec: 7,
      /**
       * Radius (mm, lying round) of the most water a running drop keeps together: the rest runs
       * after it in its trail (`Rivulets`). So the head is hardly wider than the drops that sit still.
       */
      headMax: 1.38,
      /**
       * Shape of the head: how far its tail is drawn out at most (times its half length), and how much
       * longer than wide it gets (logarithm) while it holds too much. Kept short: a drop is drawn in
       * one straight piece, and a long one looks like a glass needle. What is long is its trail.
       */
      tailMax: 0.8,
      headStretch: 0.75,
      /** How long a drop at rest may stay (logarithm of length over width): dirt holds its rim. Less, the more it holds. */
      keepsStretch: 0.85,
      /** Width of the band a running drop leaves behind, times its own. */
      trailWidth: 0.76,
      /** Thickest film in it (mm): what more a drop holds than it can keep together. */
      trailFilm: 0.07,
      /** The rims draw in this fast (s), until dirt catches them at this share of the width (clean and dirty glass). */
      trailDrawInSec: 0.8,
      trailCatches: [0.32, 0.78],
      /** Height of the rims over half the width of the band: nearly drained, and full. */
      trailRise: [0.3, 0.5],
      /** Seconds until a piece of trail breaks up into a bead (at least, at most), and how long it necks before. */
      trailSec: [7, 14],
      /** Raindrops knock it apart: how much faster it ages per mm/h of rain. */
      trailKnocks: 0.045,
      neckSec: 1.2,
      /** A bead that forms from a trail or a smear starts as a thread this long (logarithm of length over width). */
      threadStretch: 1.05,
    },
    /** Wind along the pane. */
    wind: {
      /** Metres per second per unit of wind felt in the garden (storm gusts reach about 1.2). */
      metresPerSecond: 14.5,
      /** The faster it blows, the more of it is lost in the slow air close to the glass: never faster than this (m/s). */
      limit: 13.5,
      /**
       * Share of its pressure felt by a drop of `gripFrom` mm radius or more. Smaller drops are lower
       * and lie deeper in the slow air: they feel less, in proportion, so they slant like large ones
       * instead of shooting sideways.
       */
      grip: 0.38,
      gripFrom: 2,
      /**
       * Share of the wind that blows up or down the pane. Low: on a window water runs down and to the
       * side; more than this drives small drops upward, as on the windscreen of a car.
       */
      upDownShare: 0.12,
      /** Eddies along the window: sideways puffs as a share of the wind, and how fast they change (1/s). */
      eddies: 0.55,
      eddyPace: 0.45,
    },
    /**
     * Seconds in which a drop of 1 mm radius dries up (one of half the size in a quarter of that) once
     * the rain is over, in a drizzle, and in rain. In a drizzle hardly a drop runs off: they would
     * pile up until the pane is as full as in a storm if they did not dry sooner.
     */
    drySec: 24,
    drySecInDrizzle: 90,
    drySecInRain: 420,
    /** Two fingers sliding over the screen wipe the pane (`WipingHand`, `PaneWater.wipe()`). */
    wipe: {
      /** Radius of a fingertip pressed to the glass (CSS px; about 6 mm on a phone). */
      fingerPx: 32,
      /** Both fingers must have slid this far (CSS px) before they count as a hand on the glass. */
      swipePx: 8,
      /**
       * Share of its way on which a finger drags the water in front of it along; the rest of the
       * way that water slips aside. More: a thicker pile in front, less along the edges.
       */
      carry: 0.6,
      /** The pile in front lies along the fingertip: logarithm of its length over its width. */
      ridge: 0.6,
      /** Water a finger smears over the glass behind it (mm³ per mm), in streaks about this far apart (mm). */
      smear: 0.012,
      streakEvery: 1.5,
      /** The largest drop (radius, mm) two fingers side by side hold between them: more seeps through the gap. */
      gapHolds: 2.4,
      /** A touch reaches the pond's animals this much later (ms): it may still turn out to be a wipe. */
      handDelayMs: 120,
    },
    /** Autumn: wet leaves that the rain blows against the window (`WindowLeaves`). */
    leaves: {
      /** Only in rain from this strength on, when the glass is plainly wet (not in drizzle); at most so many at once: in rain, and in heavy rain. */
      rainFrom: 0.45,
      heavyFrom: 0.72,
      most: [1, 2],
      /** Seconds of rain (at half strength) until the first, and from one to the next. */
      first: [8, 16],
      every: [26, 52],
      ginkgoShare: 0.2,
      /** Side of its painting (mm; the blade fills about two thirds of it), and where it lands: across (clear of the boughs at the left), and down. */
      size: [21, 26],
      across: [0.5, 0.78],
      down: [0.14, 0.46],
      /** Its way in: seconds, and how far off it comes from (mm). */
      fliesSec: 0.3,
      fliesMm: [34, 60],
      strikeDrops: 9,
      strikeDropRadius: [0.25, 0.7],
      /**
       * It slides where its weight (1) and the wind (per m/s) are more than what holds it: on hardly any
       * water, and nearly afloat. Dirt changes that from place to place, and while it slides it is less.
       */
      gripDry: 1.9,
      gripWet: 0.62,
      gripDirt: 0.5,
      gripSliding: 0.84,
      windPull: 0.045,
      /** mm/s for each weight that it is pulled more than held. */
      speed: 9,
      /** Water under it: per mm³ that runs into it, per second of rain, in so many seconds it drains, and is dry after the rain; what it leaves per mm it slides. */
      filmPerMm3: 0.004,
      filmInRain: 0.06,
      drainSec: 16,
      drySec: 34,
      filmPerMm: 0.008,
      filmUnderFinger: 0.8,
      /** What holds it is so far beside its middle at most (share of its size), for so many mm on average. */
      pinAside: 0.24,
      pinEveryMm: 22,
      swing: 7,
      /** Resistance to turning (radius of gyration, share of its size), and seconds it glides on after a finger. */
      gyration: 0.22,
      glidesOn: 0.5,
      /** It gathers so much water (mm³) before that runs off its tip, in a drop that begins so far below it (mm). */
      runsOffMm3: 9,
      tipDropBelow: 0.9,
      /** mm/s, once it has dried and let go. */
      fallSpeed: 620,
      /** What it has been through before it got here, each one differently (`WornLeaf`). Lengths are shares of its painting; [least, most]. */
      wear: {
        /** Rows of its picture painted per step, while it is still on its way (256 in all). */
        rowsPerStep: 1,
        /** Lobes bent aside at most (radians), and how crooked its whole shape is. */
        bend: 0.16,
        warp: 0.035,
        /** Tips folded over: how many, from which share of a lobe on, how far askew (radians), and how often to the front. */
        folds: [1, 3],
        foldAt: [0.5, 0.72],
        foldAskew: [0.25, 0.8],
        foldFront: 0.75,
        /** Lobes broken off, and where; tips rolled up. */
        broken: [0, 2],
        brokenAt: [0.5, 0.82],
        curled: [0, 2],
        /** Tears: how many, how far they run across the half of a lobe and beyond its midrib, and how far they gape at the rim. */
        tears: [1, 3],
        tearDeep: [0.8, 1.35],
        gape: [0.01, 0.026],
        holes: [0, 3],
        holeSize: [0.007, 0.026],
        bites: [4, 10],
        biteSize: [0.007, 0.018],
        deadSpots: [3, 9],
        /** How often a tip has died back, how readily the rim does, and how wide that rim is. */
        deadTips: 0.55,
        deadRim: 0.62,
        rimWide: 0.03,
        fades: 0.45,
        creases: [2, 4],
      },
      look: {
        /** How far the film reaches beyond its rim (share of its painting), and how thick it is there (mm). */
        filmReach: 0.014,
        filmHeight: 0.42,
        /** Light that comes through it: how much of it is sky, how much gets through, how deep its colour. */
        skyShare: 0.38,
        through: 1.85,
        saturation: 1.1,
        /** Pockets of air between it and the glass: their size (mm), and how they look. */
        pocketMm: 46,
        pocketPale: 1.12,
        pocketHaze: 0.05,
        pocketRim: 0.05,
      },
    },
    /** How the drops look. */
    look: {
      /** Texels of the drop map per CSS pixel (never more than the screen has). */
      mapScale: 1.5,
      /** Height (px) of the small picture of the pond that every drop shows upside down. */
      viewHeight: 256,
      /** Refractive index of water. */
      refraction: 1.333,
      /** How ragged dirt makes a drop's outline. */
      ragged: 0.42,
      /** Dirt also pulls water out of shape: how far (mm), and the size of the piece of glass on which that repeats (mm). */
      warp: 0.66,
      warpTile: 40,
      /**
       * Brightness of the sky (seen in a drop's lower rim) and of the near bank (in its upper rim),
       * and from which bend of the light on each shows, and fully. The brighter part of the sky lies
       * a little to one side: that lights one rim of an upright trail and leaves the other dark.
       */
      sky: 6.2,
      bank: 0.04,
      skyFrom: 0.09,
      skyFull: 0.34,
      bankFrom: 0.03,
      bankFull: 0.24,
      skyAside: -0.55,
      /** How much softer than the pixels allow the little picture in a drop is (mip levels). */
      soften: 1.8,
      /** Share of what lies right behind a drop in what it shows, large and tiny, and how blurred (mip level). */
      behindLarge: 0.1,
      behindTiny: 0.74,
      behindBlur: 1.6,
      /**
       * Curvature (1/mm; 0.85 over the radius in mm) from which a drop starts to count as tiny, and
       * from which it fully does; and how much of the dark in its upper rim is left in a tiny one.
       * `clearOnDark`: share of all this in front of dark water, where drops need not be so clear.
       */
      tinyFrom: 0.2,
      tinyFull: 0.95,
      darkTiny: 0.12,
      clearOnDark: 0.2,
    },
    /**
     * The window in winter: it fogs up on the inside, snow piles up round its edges outside, and
     * icicles hang from its upper frame. Millimetres on a phone; snow and icicles grow with the
     * pane on larger screens.
     */
    winter: {
      /** Condensation (`WindowFog`). */
      fog: {
        /** Size of its grid (mm), and most cells of it on a large screen. */
        cell: 0.4,
        maxCells: 90000,
        /** Water on fogged-up glass (mm³ per mm²): what a finger or a running drop picks up. */
        film: 0.014,
        /**
         * How thick it gets (1: only light and dark are seen through it): in the middle, at the sill
         * and the sides, and at the top, where the warm air of the room keeps the glass clearer.
         */
        middle: 0.62,
        rim: 0.95,
        top: 0.3,
        /** How far it reaches in from the sides and from the sill, and down to where the top ends (share of the height). */
        sideReach: 9,
        sillReach: 17,
        topReach: 0.34,
        /** The glass is not equally cold everywhere: how much thinner or thicker, and over what distance. Condensation has no clouds: keep it broad and faint. */
        patches: 0.05,
        patchSize: 42,
        /** Fog by how cold it is (0: sunny noon, 1: blizzard or night): share of the above. */
        level: [0.72, 1] as readonly [number, number],
        /**
         * Speed at which it comes back (1/s; mild and cold), and how much it starts from on clear
         * glass. It grows on what is there: a wiped place stays clear for about half a minute, then
         * fogs up within a minute, first in the streaks the fingers have left.
         */
        pace: [0.055, 0.085] as readonly [number, number],
        seed: 0.003,
        /** Share of the full fog there is when winter begins or the app opens. */
        start: 0.62,
        /** Streaks of water a finger leaves in it: at most this thick. */
        streaks: 0.035,
        /**
         * The track of a drop that runs down it: half its width (share of the drop's) and how uneven.
         * Condensed water leaves little behind: share of what rain leaves, how narrow a thread it
         * is (share of the band that rain leaves), and how much sooner it breaks up into beads.
         */
        track: [0.8, 0.34] as readonly [number, number],
        leaves: 0.4,
        thread: 0.55,
        threadBreaks: 3.2,
        /** How much sharper the edges of wiped lanes are drawn than the grid holds them. */
        crisp: 2.8,
        /**
         * How fast it hides the sharp picture behind it (per unit of thickness): nothing sharp shows
         * through full fog, or it looks like paint on the glass. What it shows instead: the picture
         * blurred by a millimetre or two (mip level, thin and thick fog), and this much of it from
         * far around.
         */
        hides: 7,
        blur: [1, 2] as readonly [number, number],
        blurFar: 4,
        far: 0.34,
        /**
         * Light it catches: of the winter sky by day (its own colour, and how much of the sky's), and
         * of the lanterns at night; share of the picture that gives way to it.
         */
        sky: 0.7,
        pearl: [0.86, 1.02, 1.12] as readonly [number, number, number],
        skyTint: 0.3,
        lantern: 0.035,
        lanternTint: [0.6, 0.8, 1.15] as readonly [number, number, number],
        veil: 0.42,
        /**
         * The droplets it is made of (`paintCondensation()`): one seamless tile (mm, pixels),
         * how steeply they meet the glass (sine) and how uneven their rims are. Then one generation
         * after the other: radius (mm), how many are tried for per mm², and how thick the fog has to
         * be for the first and the last of them.
         */
        droplets: {
          tile: 26,
          pixels: 512,
          contact: 0.86,
          lobes: 0.1,
          sizes: [
            { radius: [0.32, 0.55], count: 0.12, needs: [0.42, 1] },
            { radius: [0.17, 0.32], count: 0.9, needs: [0.32, 1] },
            { radius: [0.09, 0.17], count: 5, needs: [0.2, 0.95] },
            { radius: [0.05, 0.09], count: 26, needs: [0.06, 0.5] },
          ] as readonly {
            readonly radius: readonly [number, number];
            readonly count: number;
            readonly needs: readonly [number, number];
          }[],
          /** What each shows: the garden this far aside (share of the picture's height), and light from above in its lower half, shade in its upper one. */
          bend: 0.05,
          shade: 0.46,
          gleam: 0.42,
        },
        /** Beads that grow in it: seconds between two, how large (radius, mm), and how many there may be. */
        beadEvery: 0.55,
        beadRadius: [0.2, 0.62] as readonly [number, number],
        beads: 190,
        /** One of them at a time swells (mm³/s) until it runs; seconds until the next begins. */
        swell: 1.1,
        swellEvery: [7, 24] as readonly [number, number],
        /** Water a finger gathers before it stands as a drop at its rim (mm³). */
        gather: 0.11,
        /** Seconds in which a drop of 1 mm radius dries up on the damp glass. */
        drySec: 150,
      },
      /** What fingers do on the fogged-up glass, besides wiping it (`WipingHand`, `WindowFog`). */
      touch: {
        /** A finger that keeps still this long (s) breathes on the glass; when it then slides, it draws. */
        holdSec: 0.62,
        /** Radius of a fingertip that draws (CSS px): less than one that wipes. */
        drawPx: 14,
        /** The next stroke of a drawing may follow this much later (s) without breathing again. */
        strokeGapSec: 2.6,
        /** Breath: how wide it gets (mm), how fast it spreads (s) and settles on the glass (1/s), and how thick. */
        breathRadius: 19,
        breathSpreads: 0.9,
        breathRate: 1.9,
        breathMost: 1,
        /**
         * Skin leaves a trace of oil on which less water condenses: a drawing or a print shows again
         * when the window has fogged up over it. How much thinner the fog stays there, how much of
         * the trace a wiping hand leaves, and how long it lasts (s).
         */
        oil: 0.62,
        oilWiped: 0.16,
        oilLasts: 260,
        /** A hand: this many fingers that keep still for `printSec`, or one contact this wide (CSS px). */
        printFingers: 4,
        printSec: 0.22,
        palmPx: 78,
        /** Share of the fog that sticks to the skin where it presses firmly. */
        printTakes: 0.97,
      },
      /** Frost flowers on the inside of the glass on the coldest nights (`WindowFrost`). */
      frost: {
        /** Size of the cells of its picture (mm), and most of them on a large screen. */
        cell: 0.11,
        maxCells: 1000000,
        /** Seconds in which it creeps in as far as it can, and melts back; share of that there is when the app opens at night. */
        growSec: 260,
        thawSec: 55,
        start: 0.72,
        /** Light it catches: of the moon, and of the lanterns. */
        moon: [0.085, 0.115, 0.16] as readonly [number, number, number],
        lantern: 0.03,
        /** How much brighter thick crystals are than the thin ice between them; and how much of the frost can be seen before the snow on the frame. */
        bright: 2.9,
        onSnow: 0.4,
        /** How much of the garden the finest ice hides near the frame. */
        veil: 0.86,
        /** When the app opens at night it is not there at once: seconds in which it then comes into view. */
        appearSec: 3,
        /** Under clouds the night stays milder: share of the frost they keep away. */
        clouds: 0.5,
        /**
         * How far it reaches from each side of the frame once it is full grown (mm): left and right
         * (at the top, at the sill), from the sill, from the upper frame; how ragged its edge is, and
         * over which length; and its size on a wide pane.
         */
        side: [8, 14] as readonly [number, number],
        sill: 20,
        lintel: 7,
        ragged: 1.25,
        raggedLength: 17,
        onWide: 0.68,
        /**
         * Small crystals that lie every way, one over the other. In each of two layers (a faint one
         * on the glass, a bright one over it): the distance between places where one can begin (mm),
         * how large they get (mm), how thick they are, and up to where they are crowded and how
         * many there still are at the edge (share).
         */
        layers: [
          { apart: 1.1, size: [2.5, 9] as readonly [number, number], thick: [0.26, 0.5] as readonly [number, number], crowded: 0.76, last: 0.25 },
          { apart: 1.5, size: [2, 12] as readonly [number, number], thick: [0.45, 1] as readonly [number, number], crowded: 0.68, last: 0.12 },
        ],
        /**
         * Share of them that are bundles of needles, and splinters; the others are sprays with side
         * needles. Sprays grow only where they are crowded (up to `sprays` of the way): alone on the
         * glass, one with needles on both sides looks like the leaf of a fern.
         */
        bundles: 0.42,
        splinters: 0.16,
        sprays: 0.7,
        /** Side needles: how far apart (mm), how uneven their lengths (1: evenly, more: most of them short, a few long), half their width, and the thin ice that joins them (half its width, how thick it is). */
        needles: { apart: 0.21, uneven: 2.1, wide: 0.065, web: [0.27, 0.46] as readonly [number, number] },
        /** Fuzz on the needles of a bundle: at most this share of the room there is. */
        fuzz: 0.62,
        /** Finest grains between them, close to the frame: how thick, up to where, and over which part of the way they thin out. */
        grains: { thick: 0.27, reach: 0.88, thins: 0.27 },
        /** How far a crystal takes the light from those it lies over (mm), and how much of it. */
        shade: 0.6,
        shaded: 0.8,
        /** Seconds until thawed frost has grown back in the cold. */
        healSec: 150,
        /** A finger thaws it: share per second where it lies still, and per radius of its way where it rubs. */
        warmth: 0.55,
        rubbed: 0.24,
      },
      /** Snow on the frame (`WindowSnow`). */
      snow: {
        /**
         * The drift on the sill (mm): its mean height when winter begins, and its share on a wide pane.
         * Its shape is the wind's: it climbs in one sweep toward the corner the wind blows to (share
         * there, and how late it climbs), leans a little against the other one (share, mm), with a few
         * long waves along it (share, mm).
         */
        sill: 7.4,
        wide: 0.8,
        drift: {
          lee: 1.15,
          climbs: 2.4,
          corner: 0.4,
          cornerReach: 5,
          waves: 0.24,
          waveLength: 21,
        },
        /** Snow that falls past the window onto that drift, flake by flake (`FreshSnow`). */
        fresh: {
          /** How fast the drift rises by `snowStrength` (Flurries, Snow, Heavy Snow, Blizzard; mm per minute): 0.4, 1.8, 4.8 and 11 cm an hour. */
          perMinute: [[0, 0], [0.28, 0.06], [0.62, 0.3], [0.86, 0.8], [1, 1.8]] as readonly (readonly [number, number])[],
          /** The higher it stands, the more its own weight packs it and the wind takes off its crest: at this share of the pane's height it rises half as fast. */
          packsAt: 0.24,
          /** How sharply: so that the koi stay in view for hours. */
          packsBy: 4,
          /** What one flake adds (mm² of the picture), radius it is drawn with (mm). */
          flake: [0.2, 0.55] as readonly [number, number],
          radius: [0.26, 0.5] as readonly [number, number],
          /** How fast it comes down in front of the glass (mm/s), share of the wind it feels there, and how the air stirs it (mm/s). */
          falls: [150, 270] as readonly [number, number],
          drifts: 0.1,
          stirred: 52,
          /**
           * Where it lands: chance on level ground, and how much more for each mm the drift lacks there of
           * the shape the wind gives it. Slope and waves of that shape get up to so much higher, over so many mm.
           */
          lands: 0.62,
          fills: 0.13,
          shapes: 1.7,
          shapesOver: 22,
          /** Where the ground falls off steeper than this, it rolls on into the next hollow. */
          rolls: 1.15,
          /** Steepest slope that stands: loose snow, snow that has lain for a while, snow the wind has packed. */
          stands: [1.5, 4, 6] as readonly [number, number, number],
          /** Flakes sink into each other: how fast bumps even out (mm²/s). */
          evens: 0.0032,
          /** From this wind on (m/s) powder smokes off the crest, grains per second in a full storm. */
          smokesFrom: 0.4,
          smokes: 16,
          /** It lies on the crest for a while before it has sunk in (s). */
          liesSec: [5, 12] as readonly [number, number],
        },
        /**
         * What sticks to the upright glass and under the upper frame is a thin, broken crust (mm): thick at
         * the foot of the sides, over which height that thins out, pads above it and how long they are, bare
         * glass between; the line under the upper frame; share more on the side the wind blows to.
         */
        crust: {
          foot: 5.4,
          footReach: 19,
          pads: 3.1,
          padLength: 12,
          /** Share of bare glass between the pads: just above the drift, at the top; how steeply they end (mm); and how much thinner they are up there. */
          bare: [0.38, 0.62] as readonly [number, number],
          gaps: 15,
          thins: 0.45,
          lintel: 0.8,
          lintelPads: 1.7,
          lee: 0.5,
          /** The wind packs more onto it while it snows: by how much at most (mm), and how fast (mm per minute), both in a blizzard. */
          most: 1.8,
          perMinute: 0.12,
        },
        /** How round the corners fill up. */
        fillet: 5,
        /** Lumps and crumbs of its outline (mm). */
        lumps: 2.4,
        crumbs: 1.1,
        /** How much smoother its crest is on the sill, where flakes come to rest on it (share). */
        softCrest: 0.7,
        /** Light on that crest and how far it reaches into the snow (mm); shade of the body below, and over which depth it sets in (mm). */
        crest: 0.34,
        crestReach: 3.2,
        shade: [0.52, 0.6, 0.72] as readonly [number, number, number],
        shadeReach: 15,
        /** Its round lip (mm), and how high it stands over its depth. */
        lip: 3.4,
        lipRise: 0.8,
        /** Rolls and grain of its surface, and depth of the hollows between the flakes at the glass. */
        relief: 0.5,
        grain: 0.1,
        pits: 0.75,
        /** Flakes stuck to the glass beyond its rim: how far they reach (mm), and size of a cell that may hold one. */
        stuckReach: 7,
        stuckCell: 1.1,
        /**
         * Its face is turned to the viewer, away from the sky: how far the light finds round its crest
         * all the same, how much of the sun comes through it, and what more through its thin rim.
         */
        lift: 0.62,
        through: 0.46,
        rim: 0.2,
        /** Behind it the glass is warmer: share of the fog there; and share of that which veils the snow, for it touches the glass. */
        fog: 0.7,
        veiled: 0.1,
        /** How much is seen of a drop on the glass in front of it. */
        dropsOn: 0.16,
        /** A piece of it comes off the side and slides down: in the sun, or when so much has stuck there that its weight wins. */
        slide: {
          /** Seconds until the first and between two (in full sun; by its weight, in a blizzard), and from which share of `crust.most` on it is too heavy. */
          firstSec: 16,
          nextSec: 62,
          heavyShare: 0.45,
          heavyPace: 0.16,
          /** Share of a piece that breaks up as it lands and tumbles on over the outer edge of the sill. */
          overSill: 0.74,
          /** Length and greatest width of a piece, and how deep the snow has to lie (mm). */
          length: [30, 52] as readonly [number, number],
          wide: 15,
          leastDepth: 1.3,
          /** It creeps this long (s) and this far (mm) before it lets go (then: `brush.pull`, `brush.pieceDrag`). */
          creepSec: 3.2,
          creep: 2.6,
        },
        /** A finger that drags across it brushes it off (`SnowField`, `LooseSnow`). */
        brush: {
          /** Radius of the fingertip (CSS px), and how close to the snow (mm) its middle has to slide to brush it. */
          fingerPx: 28,
          beside: 3.6,
          /** Size of the cells that know where it has been (mm). */
          cell: 0.5,
          /** How many times as much room it takes up once it is broken: loose snow, snow that has only fallen, snow the wind has packed. */
          bulk: [1, 1, 2.2] as readonly [number, number, number],
          /**
           * A fingertip digs itself in: over so much of its way (share of its radius) or within so many
           * seconds it gets from this share of its radius to the whole of it. How fast (mm/s) it pushes
           * clods out of its way, on top of its own speed.
           */
          digsIn: [1.1, 0.3, 0.5] as readonly [number, number, number],
          pushes: 150,
          /** Share of what is pushed out of the drift that tumbles over the outer edge of the sill: it falls out of view in front of the drift. */
          overSill: 0.58,
          /** And of snow above it that caves in by itself: most of that stays on the sill. */
          cavesOver: 0.2,
          /** Share of it that lies on a finger moving straight up, until it slips off. */
          carries: 0.6,
          /** The rest bulges up in front of the finger, over so many mm. */
          bulge: 15,
          /** Share of the clods from higher up that bounce off the drift and over that edge as they land. */
          tumbles: 0.3,
          /** A clod that has come to rest sinks in within so many seconds; the room it still takes up then (share), and how far it spreads (its radius). */
          sinksSec: 0.8,
          settles: 0.62,
          spreads: 2.2,
          /** The picture follows as snow gathers, sinks together and closes gaps: how fast its edge moves at most (mm/s), and seconds in which breaks smooth out. */
          grows: 9,
          smoothsSec: 0.5,
          /** How far the rough edge of moved snow reaches beyond where it lies (mm): of a heap, of a torn edge; and how deep it cuts into a heap. */
          ragged: [1, 0.45, 1.7] as readonly [number, number, number],
          /** How far snow reaches out over nothing (mm): the same three, and how much more where it sticks to the frame itself. What hangs further from its support comes down. */
          overhang: [1.3, 3.8, 5] as readonly [number, number, number],
          sticksToFrame: 4,
          /** Threads of snow thinner than this do not hold together (mm). */
          thread: 0.5,
          /** Radius of a clod (mm; most of them small), and of the largest that fingers press together. */
          clod: [0.42, 1.75] as readonly [number, number],
          pressed: 2.3,
          /** What pulls it down (mm/s²: it drags along the glass), and what holds it back (1/s; a clod of 1 mm, a whole piece). */
          pull: 2300,
          drag: 6.4,
          pieceDrag: 10.5,
          /** How firmly clods cling to each other, and to the finger that pushes them (share of the difference in speed per 1/120 s). */
          cling: 0.2,
          grip: 0.34,
          /** Share of the crumbs that stick to the bare glass, for how long (s), and radius up to which they can (mm). */
          sticks: 0.4,
          sticksSec: [0.5, 7] as readonly [number, number],
          sticksTo: 0.72,
          /** Smeared over the glass behind the finger: how much of it, how well it covers, and seconds in which it melts (mild, cold). */
          smear: 0.55,
          smearCover: 0.44,
          smearSec: [8, 17] as readonly [number, number],
          /**
           * Snow on the side that has lost its hold below: length (mm) of the piece that lets go, from
           * how much of a gap on, seconds until then, how likely (cold, mild), and share of that for
           * each further piece above it.
           */
          piece: [11, 27] as readonly [number, number],
          gap: 4,
          holds: [0.22, 0.85] as readonly [number, number],
          letsGo: [0.4, 0.8] as readonly [number, number],
          next: 0.5,
          /** The bond between its clods tears when it is stretched or crushed by this share. */
          tears: 0.23,
          /**
           * Powder: grains per mm² brushed off, how fast it sinks (mm/s), and how much of the wind it
           * feels. A falling clod of 1 mm sheds so many grains per second, and an edge that has just
           * been torn trickles on for a while (grains per second and mm of it, at first; s).
           */
          powder: 4.2,
          sheds: 46,
          trickles: 15,
          tricklesSec: 0.42,
          sinks: [55, 210] as readonly [number, number],
          drifts: 0.05,
          /** Between powder and clods: crumbs, share of the grains, radius (mm), how fast they fall (mm/s). */
          crumbs: { share: 0.15, radius: [0.15, 0.4] as readonly [number, number], falls: [230, 400] as readonly [number, number] },
          /** Some of it is dust too fine to see grain by grain: share, radius of a breath of it (mm), and how much it covers. */
          dust: { share: 0.1, radius: [2.2, 4.6] as readonly [number, number], alpha: 0.13 },
          /** Broken snow freezes together and smooths out (s). */
          knits: 150,
          /** Loose snow slumps: gaps up to this wide (mm) under or between lumps close, and lumps sink together (share per look, 0.32 s). */
          slumps: 2.6,
          sinksIn: 0.3,
          /** Cracks go right through a torn edge only this far in (mm); behind that they are grooves, shaded by this much. */
          behind: 0.7,
          groove: 0.6,
          /** Loose snow packs close against snow that still lies there from this distance on (mm). */
          joins: 1.4,
          /** Where clods meet, the grain they bring along is stretched and squeezed: from this share on it gives way to that of the place, up to where none of it is left. */
          strained: [0.3, 1] as readonly [number, number],
        },
      },
      /** Snowflakes that land on the glass and melt, and hard grains thrown against it (`GlassFlakes`). */
      flakes: {
        /** Flakes per second in the heaviest snow, and how it falls off with `snowStrength`. */
        perSecond: 5.2,
        rateExponent: 1.4,
        /** Half their width (mm), and how often two cling together. */
        size: [1.15, 2.3] as readonly [number, number],
        together: 0.42,
        /** How many of their arms are broken, and how far they stand off the glass (least width seen, share). */
        broken: 0.32,
        tilt: 0.55,
        /** Seconds they stay as they are (mild, cold), then melt, then are gone behind their drop. */
        stays: [1.2, 5.5] as readonly [number, number],
        meltSec: 1.9,
        fadeSec: 0.35,
        /** Radius of the drop it draws together to (share of its half width), and water in the largest (mm³). */
        drop: 0.34,
        water: 0.5,
        /** Grains (*arare*): from this `snowStrength` on, most per second, radius (mm). */
        hail: { from: 0.86, perSecond: 6, size: 0.45 },
        /** Crumbs of snow and splinters of ice: radius (mm); share of gravity (air and glass hold them up). */
        crumb: 0.75,
        fall: 0.42,
      },
      /** Icicles under the upper frame (`WindowIcicles`). */
      icicles: {
        /** Room between two (mm; most, least), length of the longest on an upright and on a wide pane, and of the shortest. */
        spacing: [8.4, 3.6] as readonly [number, number],
        longest: [29, 15] as readonly [number, number],
        shortest: 4,
        /** Half their width at the root and at the tip (mm). */
        root: [1.05, 2.1] as readonly [number, number],
        tip: 0.46,
        /** The sheet of ice they hang from (mm; less on a wide pane: `sheetOnWide`), and how uneven it is. */
        sheet: 2,
        sheetOnWide: 0.55,
        sheetWaves: 1,
        /** Rings left by freezing drops: depth (share of the width) and length (mm). */
        rings: 0.055,
        ringLength: 2.6,
        /** Share of its full length an icicle has when winter begins. */
        start: [0.4, 0.72] as readonly [number, number],
        /** Length in a mild sun, share of that in the cold. */
        thaw: 0.8,
        /** From this length on (mm) one can be snapped off, and how near a fingertip has to be. */
        snaps: 6,
        touch: 1.9,
        /** The piece: seconds until it lets go, share of gravity (it slides along the glass), how deep it sticks in the snow (mm), and how it sinks in (mm/s). */
        cracks: 0.09,
        slides: 0.26,
        sticks: 4.5,
        sinks: 0.35,
        /** Seconds between two beads of water that run down one icicle (cold, mild), and how fast they run (mm/s). */
        beadEvery: [13, 5] as readonly [number, number],
        beadSpeed: 11,
        bead: [0.42, 0.62] as readonly [number, number],
        /** Water in one (mm³), counting the film that runs with it. */
        beadWater: 1.3,
        /** Radius at which the drop at the tip falls (mm), and how fast the cold freezes it (mm³/s). */
        drop: 0.86,
        freeze: 0.2,
        /** Length a frozen mm³ adds to the tip (mm). */
        growth: 1.5,
        /** Refractive index of ice; how strongly the picture in it is shifted. */
        refraction: 1.31,
        shift: 0.55,
        /** Milky ice at the root, air streaks in the core, brightness of the edges and of the line of light down it. */
        milk: 0.6,
        streaks: 0.34,
        rim: 0.62,
        rimSharpness: 2.6,
        line: 0.85,
      },
    },
  },
} as const;

/** Garden seasons offered in the settings panel. */
export const SEASON_OPTIONS: ReadonlyArray<{
  readonly id: PondSeason;
  readonly label: string;
  readonly jpLabel: string;
}> = [
  { id: 'autumn', label: 'Autumn', jpLabel: '紅葉' },
  { id: 'sakura', label: 'Sakura', jpLabel: '桜' },
  { id: 'winter', label: 'Winter', jpLabel: '冬' },
];

export interface WeatherOptionMeta {
  readonly id: WeatherCondition;
  readonly label: string;
  readonly shortLabel: string;
  readonly jpLabel: string;
}

export const WEATHER_OPTIONS: readonly WeatherOptionMeta[] = [
  { id: 'clear', label: 'Clear', shortLabel: 'Clear', jpLabel: '快晴' },
  { id: 'partlyCloudy', label: 'Partly Cloudy', shortLabel: 'Cloudy', jpLabel: '薄曇り' },
  { id: 'overcast', label: 'Overcast', shortLabel: 'Overcast', jpLabel: '曇天' },
  { id: 'mist', label: 'Mist', shortLabel: 'Mist', jpLabel: '霧' },
  { id: 'windy', label: 'Windy', shortLabel: 'Windy', jpLabel: '風' },
  { id: 'drizzle', label: 'Drizzle', shortLabel: 'Drizzle', jpLabel: '小雨' },
  { id: 'rain', label: 'Rain', shortLabel: 'Rain', jpLabel: '雨' },
  { id: 'heavyRain', label: 'Heavy Rain', shortLabel: 'Downpour', jpLabel: '大雨' },
  { id: 'thunderstorm', label: 'Thunderstorm', shortLabel: 'Storm', jpLabel: '雷雨' },
];

/** In winter what falls is snow: names of the four wet kinds of weather in that season. */
export const WINTER_WEATHER_LABELS: Readonly<
  Partial<Record<WeatherCondition, Pick<WeatherOptionMeta, 'label' | 'shortLabel' | 'jpLabel'>>>
> = {
  drizzle: { label: 'Flurries', shortLabel: 'Flurries', jpLabel: '小雪' },
  rain: { label: 'Snow', shortLabel: 'Snow', jpLabel: '雪' },
  heavyRain: { label: 'Heavy Snow', shortLabel: 'Heavy Snow', jpLabel: '大雪' },
  thunderstorm: { label: 'Blizzard', shortLabel: 'Blizzard', jpLabel: '吹雪' },
};

export interface TimePresetMeta {
  readonly id: TimePresetId;
  readonly label: string;
  readonly jpLabel: string;
  readonly hours: number;
}

export const TIME_PRESETS: readonly TimePresetMeta[] = [
  { id: 'dawn', label: 'Dawn', jpLabel: '黎明', hours: 5.75 },
  { id: 'morning', label: 'Morning', jpLabel: '朝', hours: 9.0 },
  { id: 'noon', label: 'Noon', jpLabel: '正午', hours: 12.75 },
  { id: 'sunset', label: 'Sunset', jpLabel: '夕暮れ', hours: 17.75 },
  { id: 'evening', label: 'Evening', jpLabel: '宵', hours: 19.75 },
  { id: 'night', label: 'Night', jpLabel: '夜', hours: 22.5 },
];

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
