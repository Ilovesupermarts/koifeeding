import type { KoiVariety, MoodId, MoodPreset, TimePresetId, WeatherCondition } from '../types/pond';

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
       * enough for a thunderstorm's ~150 drops/s). The solver loop stops at the live count,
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
    /** Head-up pitch (radians) of each front spine segment (1..6) at full "looking up" to feed. */
    eatPitch: [1.0, 0.86, 0.62, 0.38, 0.18, 0.06],
    /** Soft personal space radius for natural jostling without hard clipping. */
    separationRadius: 0.96,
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
  },

  /**
   * Natural pond habitat on the floor (`PondHabitat`, `PondRocks`, `WaterPlants`, `PondBed`).
   * Positions are normalized to the visible pond (fraction of halfWidth / halfHeight) so the
   * layout fits portrait and landscape screens; sizes are world units.
   */
  habitat: {
    /**
     * Feature stones: [x, z, radius, height, mossiness 0..1, seed]. Three loose clusters (upper
     * left, lower right, bottom left) plus a low stone near the middle; the open centre stays
     * clear for feeding. The tallest stones reach above the deepest koi, which swim around them.
     */
    rocks: [
      [-0.62, -0.3, 0.52, 1.05, 0.85, 11],
      [-0.3, -0.42, 0.34, 0.56, 0.7, 12],
      [-0.72, -0.04, 0.28, 0.42, 0.9, 13],
      [-0.44, -0.12, 0.15, 0.2, 0.4, 14],
      [0.62, 0.38, 0.6, 0.66, 0.9, 21],
      [0.82, 0.14, 0.3, 0.95, 0.75, 22],
      [0.36, 0.52, 0.21, 0.28, 0.5, 23],
      [0.72, 0.64, 0.17, 0.22, 0.6, 24],
      [-0.52, 0.78, 0.42, 0.62, 0.85, 31],
      [-0.2, 0.86, 0.25, 0.38, 0.6, 32],
      [-0.8, 0.6, 0.2, 0.28, 0.7, 33],
      [0.12, 0.1, 0.3, 0.3, 0.95, 41],
    ] as readonly (readonly [number, number, number, number, number, number])[],
    /** Small half-buried cobbles scattered across the floor (random, fixed seed). */
    cobbleCount: 14,
    cobbleRadiusMin: 0.07,
    cobbleRadiusMax: 0.17,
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
     * Keep beds out from under the overhanging branches (`foliage.branches.limbs`): seen from
     * above, green leaves behind a limb look as if they grew on it.
     */
    plants: [
      [0.3, -0.3, 0, 0.38, 1.25],
      [0.3, 0.74, 0, 0.38, 1.25],
      [-0.84, 0.26, 0, 0.32, 1.15],
      [-0.32, -0.04, 1, 0.36, 0.28],
      [-0.18, 0.62, 1, 0.32, 0.24],
      [0.42, 0.1, 1, 0.28, 0.22],
      [0.86, -0.06, 2, 0.34, 0.92],
      [-0.3, -0.94, 2, 0.3, 0.8],
      [0.06, 0.94, 2, 0.3, 0.72],
    ] as readonly (readonly [number, number, number, number, number])[],
    /** Share of the water's own colour laid over the plants, so they read as deep down (0..1). */
    plantVeil: 0.34,
    /** Plant blade counts per bed (eelgrass ribbons, rosette leaves, hornwort stems). */
    eelgrassBlades: 26,
    rosetteLeaves: 12,
    hornwortStems: 9,
    /** Slow underwater current sway: amplitude (world units at the tip) and the extra in wind. */
    swayAmplitude: 0.1,
    swayWind: 0.08,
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
    lilyPadCount: 8,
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
     * The breeze moving through the garden (`BreezeField`): gusts that travel across the pond with
     * the wind, shared by the overhanging branches and the falling leaves.
     */
    breeze: {
      /** Air speed that is always there, added to the weather's wind strength. */
      calmSpeed: 0.1,
      /** Size of a gust (world units) and how fast it crosses the pond (+ per unit of wind). */
      gustLength: 5.5,
      gustTravelBase: 1.1,
      gustTravelWind: 3.4,
      /** Breezy and quiet spells alternate over about this long (seconds). */
      spellPeriod: 13,
      /** Gusts swing round by up to this much from the mean wind direction (radians). */
      directionSwing: 0.6,
    },

    /**
     * Branches of the garden trees reaching in over the pond from the sides of the screen
     * (`OverhangingBranches`, grown by `branchGrowth`).
     */
    branches: {
      /**
       * Limbs: species, screen side ('left' | 'right'), position along that side (-1 top .. 1
       * bottom), heading tilt from straight inward (radians, + = toward the bottom of the screen),
       * reach into view (× the common reach), height above the water at the edge, seed.
       */
      limbs: [
        { kind: 'momiji', side: 'left', along: -0.36, tilt: 0.3, reach: 1.0, height: 2.0, seed: 5 },
        { kind: 'ginkgo', side: 'right', along: 0.36, tilt: -0.34, reach: 0.86, height: 1.8, seed: 9 },
        { kind: 'momiji', side: 'left', along: 0.8, tilt: -0.42, reach: 0.6, height: 1.55, seed: 21 },
      ] as readonly {
        kind: 'ginkgo' | 'momiji';
        side: 'left' | 'right';
        along: number;
        tilt: number;
        reach: number;
        height: number;
        seed: number;
      }[],
      /**
       * Sparse on purpose: side shoots on a limb of reach 1 (fewer on shorter ones), chance that a maple fork is an opposite pair or
       * that a joint carries a twig, and chance of leaves at a joint (every tip has some).
       */
      sideShoots: 4,
      pairChance: 0.15,
      twigChance: 0.12,
      leafDensity: 0.22,
      /** Reach into view: this share of the pond's visible half width, clamped (world units). */
      reachShare: 0.62,
      reachMin: 0.9,
      reachMax: 2.3,
      /** The branches keep their length until the fitted reach differs by more than this share. */
      regrowThreshold: 0.16,
      /** Length of each limb hidden beyond the edge of the screen (it sways there too). */
      hiddenLength: 0.75,
      /** Limb radius where it leaves the tree. */
      limbRadius: 0.042,

      /**
       * Sway: every limb, shoot and twig is a springy rod that bends about its base and carries
       * everything growing from it. Natural frequency (Hz) of a limb of length 2, rising for
       * shorter shoots by (2 / length)^frequencyExponent up to a maximum.
       */
      limbFrequency: 0.42,
      frequencyExponent: 0.72,
      frequencyMax: 2.6,
      /** Damping ratio in still air, and extra per unit of wind speed (drag on the leaves). */
      damping: 0.09,
      dampingWind: 0.16,
      /** Bend (radians) in a wind of speed 1 square on to a limb / side shoot / twig. */
      bend: [0.12, 0.17, 0.24] as readonly [number, number, number],
      /** Bend grows as speed^this: below 2, because leaves fold and streamline in a strong wind. */
      bendExponent: 1.35,
      /** Share of the push that lifts and drops the branches (up/down draughts). */
      liftShare: 0.55,
      /** How strongly a swinging shoot shakes the shoots it carries. */
      whip: 0.55,

      /** Leaves on their stalks: natural frequency (Hz, random per leaf) and damping ratio. */
      leafFrequencyMin: 1.5,
      leafFrequencyMax: 2.8,
      leafDamping: 0.2,
      /** Turn toward downwind and tip-up lift (radians per unit of speed^bendExponent). */
      leafYawGain: 0.55,
      leafPitchGain: 0.45,
      /** Fluttering twist about the stalk: largest amplitude (radians) and rate (Hz, + per speed). */
      leafFlutterMax: 0.62,
      leafFlutterRate: 1.5,
      leafFlutterRateWind: 2.6,

      /**
       * Shedding: mean seconds between leaves let go in still air; gusts multiply the rate by
       * (1 + shedGustGain · speed²), so leaves come down in flurries when it blows.
       */
      shedInterval: 45,
      shedGustGain: 3,
      /** Never strip a branch: at most this share of its leaf stalks may be bare at once. */
      maxBareShare: 0.16,
      /** Seconds before a new leaf starts to grow on a bare stalk, and the time it takes. */
      regrowDelayMin: 25,
      regrowDelayMax: 70,
      regrowTime: 30,

      /** Dappled shade on the pond floor: opacity of one leaf's and the wood's shadow. */
      leafShadow: 0.2,
      woodShadow: 0.2,
    },

    /**
     * Leaves in the air. Those shed by the trees above fall past the viewer (blurred by a real lens blur
     * while close to the screen), flutter down, land, float, and finally get waterlogged & sink.
     */
    falling: {
      /** Leaves in the air at the same time (each one has its own blur material). */
      maxAirborne: 7,
      /** Seconds before the first leaf after the app opens. */
      firstDelay: 2.5,
      /** Random pause between falls: exponential around the mean, clamped (shorter in wind). */
      intervalMean: 15,
      intervalMin: 2.5,
      intervalMax: 32,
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
      /** Start height ranges (the camera is at `cameraHeight`). */
      nearStartYMin: 9.1,
      nearStartYMax: 9.7,
      sideStartYMin: 5.2,
      sideStartYMax: 8.0,

      /** Lens blur: radius of the blur disc at the camera (world units), shrinking to 0 at the water. */
      lensAperture: 0.062,
      /** Height above the water below which a leaf is fully sharp. */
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
      /** Breeze on a falling leaf (world units/s) per unit of `BreezeField` speed, and random swirl. */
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
      /** Landing ring: a dry leaf weighs almost nothing, one faint short ring. */
      splashSize: 0.46,
      splashStrength: 0.016,
      splashDurationScale: 0.5,

      /**
       * Beyond this many floating leaves the longest-floating one gets waterlogged and sinks
       * (new falls pause at `maxFloating + maxAirborne`).
       */
      maxFloating: 18,
      maxSinking: 4,
      /** Seconds for a waterlogged leaf to slip under, its sinking speed, and fade depths. */
      submergeTime: 2.2,
      sinkSpeed: 0.2,
      sinkFadeStart: 0.7,
      sinkFadeEnd: 2.0,
    },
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
    /** Ripple from a falling spray droplet: a tiny, short single ring. */
    dropletSplashSize: 0.44,
    dropletSplashStrength: 0.012,
    dropletSplashDurationScale: 0.45,
  },

  /**
   * Designed evening/night koi-show lighting (replaces the old three warm uplight pools).
   * Like a professionally lit koi pond: a broad neutral-white "moonlight" key from garden
   * fixtures high above renders the koi's true colours from wherever they swim, and recessed
   * perimeter fixtures in the pond walls wash inward across the water, grazing the stones near
   * the walls and catching koi flanks and fins as aqua-white rim light. The pond bed stays a
   * deep, dark backdrop so the lit koi glow like jewels against it.
   */
  nightLighting: {
    /**
     * Recessed wall fixtures: normalized XZ on the pond rim (fraction of halfWidth / halfHeight),
     * each aimed horizontally at the pond centre. Staggered so no two face each other head-on.
     * The first sits beside the corner fountain and also uplights its stream.
     */
    fixtureAnchors: [
      [0.80, -0.90],  // Beside the top-right bamboo fountain footing
      [-0.97, -0.46], // Left wall, upper
      [-0.97, 0.44],  // Left wall, lower
      [0.97, 0.06],   // Right wall, middle
      [0.36, 0.97],   // Bottom wall
      [-0.30, -0.97], // Top wall
    ] as readonly (readonly [number, number])[],
    /** Fixture depth below the surface (world units): mid-water so beams cross the koi's level. */
    fixtureDepth: 0.95,
    /** Lamp colour at dusk (≈ 3500 K warm white) gliding to deep night (≈ 4300 K neutral white). */
    colorDusk: 0xffe6c8,
    colorNight: 0xfff4e8,
    /** Cool aqua-white tint the perimeter beams pick up as rim light (warm koi against cool edges). */
    rimTint: [0.78, 0.94, 1.0] as readonly [number, number, number],
    /** Beam shape: horizontal flood width (lobe = smoothstep(beamEdge, beamCore, cos angle to aim)). */
    beamEdge: -0.35,
    beamCore: 0.6,
    /** Beam inverse-square falloff (1 / (1 + d² · falloff)) and per-channel water absorption per unit. */
    beamFalloff: 0.6,
    beamAbsorb: [0.16, 0.055, 0.045] as readonly [number, number, number],
    /** Direction toward the overhead garden key light (normalized in the shader). */
    keyDirection: [-0.32, 1.0, 0.42] as readonly [number, number, number],
    /** Koi: key light gain, how much of the daylight base shading remains at full night, rim, sheen, fin glow. */
    koiKeyGain: 0.82,
    koiNightBase: 0.32,
    koiRimGain: 1.5,
    koiSheenGain: 0.55,
    koiFinGlow: 0.32,
    /** Night colour vibrance boost (restores the saturation dim light loses: kohaku reds, yamabuki gold). */
    koiVibrance: 0.28,
    /** Fraction of the night water veil removed from lit koi (their colours stay clear down to mid-depth). */
    koiVeilClear: 0.5,
    /** Key light absorption with koi depth (surface koi brightest; deep koi still clearly coloured). */
    koiKeyDepthAbsorb: 0.32,
    /** Pond bed: perimeter wash gain and the faint key fill that keeps stones readable but dark. */
    bedWashGain: 2.4,
    bedKeyFill: 0.05,
    /** Stones & water plants: fixture wash on the faces turned to a fixture and the key fill. */
    rockWashGain: 1.6,
    rockKeyFill: 0.08,
    plantWashGain: 1.3,
    plantKeyFill: 0.1,
    /** Water surface: luminous in-scatter haze along the lit walls and beam glints on ripple crests. */
    waterScatterGain: 0.02,
    waterGlintGain: 0.12,
  },

  /** Weather effects (3D falling raindrops, splash crowns, mist, wind, lightning). */
  weather: {
    /** Refresh interval (ms) for live location & weather polling when in Live mode. */
    refreshIntervalMs: 15 * 60 * 1000,
    /** Network timeout (ms) for geolocation/weather fetches before graceful fallback. */
    fetchTimeoutMs: 5500,
    /** Maximum simultaneous 3D falling raindrop streaks (InstancedMesh capacity). */
    maxRaindrops: 260,
    /** Maximum simultaneous water-surface raindrop splash crowns (InstancedMesh capacity). */
    maxSplashCrowns: 96,
    /** Height above water where raindrops spawn before falling toward y = 0. */
    rainSpawnHeight: 6.4,
    /**
     * Rain density. Drops landing per second = `rainDropsPerSecondMax × rainStrength^rainDropRateExponent`,
     * so each weather level looks clearly different: drizzle (0.28) ≈ 12/s, rain (0.62) ≈ 58/s,
     * heavy rain (0.86) ≈ 111/s, thunderstorm (1.0) = 150/s.
     */
    rainDropsPerSecondMax: 150,
    rainDropRateExponent: 2.0,
    /** Spawn cap per rendered frame (keeps a dropped frame from releasing a burst of drops). */
    rainMaxSpawnPerFrame: 10,
    /** Raindrop downward speed range (world units / s): slow fine drizzle to fast heavy storm drops. */
    rainFallSpeedMin: 7.0,
    rainFallSpeedMax: 19.5,
    /** Sideways drift per unit of wind strength (storms slant visibly, drizzle falls almost straight). */
    rainWindSlant: 3.6,
    /**
     * Streak shape from drizzle to storm (blended by rain strength and the drop's size): length
     * in world units (motion-blur streak), width multiplier and opacity multiplier. Seen from
     * straight above, streaks are foreshortened, so storms need long, wide, opaque streaks to read.
     */
    rainStreakLengthMin: 0.16,
    rainStreakLengthMax: 1.35,
    rainStreakWidthMin: 0.55,
    rainStreakWidthMax: 1.9,
    rainStreakOpacityMin: 0.34,
    rainStreakOpacityMax: 1.0,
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
    /** Splash crown (bounce ring on the meniscus) radius, opacity and lifetime from drizzle to storm. */
    rainCrownRadiusMin: 0.04,
    rainCrownRadiusMax: 0.21,
    rainCrownIntensityMin: 0.28,
    rainCrownIntensityMax: 1.0,
    rainCrownLifeMin: 0.12,
    rainCrownLifeMax: 0.3,
    /**
     * Grey rain-curtain haze over the whole pond at full rain strength (scaled by rainStrength²):
     * a downpour veils the koi and pond bed, a drizzle barely at all.
     */
    rainHazeMax: 0.17,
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
      /** Web Audio parameter smoothing time constant matching visual rain/breeze transitions. */
      audioTimeConstantSec: 0.65,
    },
  },
} as const;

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
