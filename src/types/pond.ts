import * as THREE from 'three';

/** Visual lighting and atmosphere preset identifiers. */
export type MoodId = 'morning' | 'overcast' | 'autumn' | 'lantern';

/** Configuration for a lighting & water-color mood preset. */
export interface MoodPreset {
  readonly id: MoodId;
  readonly label: string;
  readonly jpLabel: string;
  /** Deep pond absorption color (serene spring jade / twilight indigo-teal). */
  readonly waterDeepColor: number;
  /** Mid-depth water tint color. */
  readonly waterShallowColor: number;
  /** Ambient reflection tint for sky over the pond. */
  readonly skyReflectColor: number;
  /** Overhanging foliage reflection color. */
  readonly canopyReflectColor: number;
  /** Main directional sunlight / lantern color. */
  readonly sunColor: number;
  /** Sun direction vector (normalized in shader). */
  readonly sunDirection: readonly [number, number, number];
  /** Intensity of animated underwater caustics (0..1). */
  readonly causticStrength: number;
  /** Intensity of Fresnel surface reflection (0..1). */
  readonly reflectionStrength: number;
  /** Intensity of sunlight diamond glitter & HDR sparkle bloom (0..1.5). */
  readonly glitterStrength: number;
  /** Overall light multiplier on koi & foliage. */
  readonly exposure: number;
  /** Background color for clear & PWA theme. */
  readonly backgroundColor: number;
}

/** Supported pond weather conditions (snow intentionally excluded). */
export type WeatherCondition =
  | 'clear'
  | 'partlyCloudy'
  | 'overcast'
  | 'mist'
  | 'windy'
  | 'drizzle'
  | 'rain'
  | 'heavyRain'
  | 'thunderstorm';

/** Quick time-of-day presets for settings customization. */
export type TimePresetId = 'dawn' | 'morning' | 'noon' | 'sunset' | 'evening' | 'night';

/** Snapshot of real-time geolocation & live local weather fetched for the user. */
export interface LiveLocationWeather {
  /** Human-readable city / area label displayed in the HUD corner badge. */
  readonly locationName: string;
  /** How the location was resolved. */
  readonly source: 'gps' | 'ip' | 'timezone';
  /** Current air temperature in °C when live weather was fetched (`null` offline). */
  readonly temperatureC: number | null;
  /** Mapped pond weather condition. */
  readonly weather: WeatherCondition;
  /** The snow falling there now, as weather of the winter garden (absent: none; the other seasons show `weather`). */
  readonly snowfall?: WeatherCondition;
  /** Short weather label (e.g. "Clear", "Light Rain"). */
  readonly weatherLabel: string;
  /** Wind speed in km/h (used to scale breeze chop and leaf drift). */
  readonly windSpeedKmh: number;
  /** Meteorological wind direction in degrees (0 = North). */
  readonly windDirectionDeg: number;
  /** Fractional cloud cover (0..1). */
  readonly cloudCover: number;
  /** Local sunrise hour in decimal hours (e.g. 6.25 = 06:15). */
  readonly sunriseHour: number;
  /** Local sunset hour in decimal hours (e.g. 18.85 = 18:51). */
  readonly sunsetHour: number;
  /** Resolution status for UI feedback. */
  readonly status: 'locating' | 'live' | 'fallback';
  /** Epoch ms when this snapshot was produced. */
  readonly updatedAt: number;
}

/** Active garden season theme: peak-kōyō autumn, Somei-Yoshino cherry blossom spring, or snow-viewing winter. */
export type PondSeason = 'autumn' | 'sakura' | 'winter';

/** User-customizable season, timing and weather settings (time and weather can be live or custom). */
export interface EnvironmentSettings {
  readonly timeMode: 'live' | 'custom';
  /** Custom local time in decimal hours [0, 24). */
  readonly customTimeHours: number;
  readonly weatherMode: 'live' | 'custom';
  readonly customWeather: WeatherCondition;
  /** Active seasonal theme (independent of Live Local Time & Weather sync). */
  readonly season: PondSeason;
}

/**
 * Fully evaluated continuous lighting, glare, underwater illumination, and weather state
 * fed to all pond shaders, physics systems, effects, and audio each frame.
 * Extends `MoodPreset` so existing subsystems stay seamlessly compatible.
 */
export interface AtmosphereState extends MoodPreset {
  readonly timeHours: number;
  /** Clock time laid over the local sun: 6 = sunrise, 12 = midday, 18 = sunset (0..24). */
  readonly solarHour: number;
  readonly weather: WeatherCondition;
  /** The garden's season, and how far its light has turned from autumn (0) to cherry blossom (1). */
  readonly season: PondSeason;
  readonly sakuraMix: number;
  /** How far the garden has turned to winter (0 autumn or cherry blossom .. 1 winter). */
  readonly winterMix: number;
  /** Normalized solar elevation (-1 midnight .. +1 zenith). */
  readonly sunElevation: number;
  /** Smooth 0 (day) -> 1 (full night) factor across twilight. */
  readonly nightFactor: number;
  /** Direct directional sun/moon light intensity for specular glare & shadows (0..1.3). */
  readonly directLightStrength: number;
  /** GGX glare roughness (tight sharp glints on clear day, broad soft sky sheen on overcast/rain). */
  readonly glareRoughness: number;
  /** Fractional sky cloud cover (0..1). */
  readonly cloudCover: number;
  /** Intensity of drifting overhead cloud shadows on water & riverbed (0..1). */
  readonly cloudShadowStrength: number;
  /** Rain strength (0 dry, 0.28 drizzle, 0.62 rain, 0.86 heavy rain, 1.0 storm); drop rate ∝ rainStrength². */
  readonly rainStrength: number;
  /** Snowfall (0 none, 0.28 flurries, 0.62 snow, 0.86 heavy snow, 1.0 blizzard): in winter it takes the place of rain. */
  readonly snowStrength: number;
  /** Haze and steam rising off the winter pond (0 none .. 1): thick at dawn, burnt off by noon; 0 in the other seasons. */
  readonly winterFogStrength: number;
  /** Atmospheric pond-skimming mist/fog veil density (0..1). */
  readonly mistStrength: number;
  /** Normalized surface breeze strength driving wave chop & leaf/pellet drift (0..1). */
  readonly windStrength: number;
  /** Unit XZ wind drift direction across the pond. */
  readonly windDirX: number;
  readonly windDirZ: number;
  /** Thunderstorm lightning & distant thunder factor (0..1). */
  readonly thunderStrength: number;
  /** How dark it is, by weather and hour together (0 clear day .. 1 night). */
  readonly darkness: number;
  /** Strength of the daylight itself under this weather (1 clear sky; the night has its own colours). */
  readonly skyLight: number;
  /** Output of the overhead light: grows with `darkness` (0 in good daylight .. 1 at night). */
  readonly lampLevel: number;
  /** How far shadows and shade are the overhead light's and no longer the sun's (0..1). */
  readonly lampShare: number;
  /** Its colour: 0 neutral white .. 1 that of the night illumination (lantern amber, or moonlit ivory). */
  readonly lampWarmth: number;
  /** Unit direction toward the light that casts the shadows: sun or moon, gliding to the overhead light. */
  readonly shadowDirection: readonly [number, number, number];
  /** How far a shadow falls sideways (x, z) per unit of height: `shadowDirection` laid on the floor. */
  readonly shadowOffset: readonly [number, number];
  /** Darkness of shadows on the pond floor (0 none .. 1 under the midday sun). */
  readonly shadowStrength: number;
  /** Scene ambient fill color & intensity for surface/underwater Three.js lights. */
  readonly ambientLightColor: number;
  readonly ambientLightIntensity: number;
  readonly sunLightIntensity: number;
  /** Target UnrealBloomPass strength. */
  readonly bloomStrength: number;
  /** Subtle calm depth offset for cruising koi during heavy rain / storms (<= 0). */
  readonly koiDepthBias: number;
}

/** Traditional Japanese Nishikigoi pattern varieties supported by the procedural texture generator. */
export type KoiVariety =
  | 'kohaku'
  | 'showa'
  | 'sanke'
  | 'tancho'
  | 'shiroUtsuri'
  | 'shiroBekko'
  | 'yamabuki'
  | 'platinum'
  | 'asagi'
  | 'goshiki'
  | 'kiUtsuri';

/**
 * Koi AI states. `rest` = coasting to a stop and hovering almost motionless (pectorals sculling, an
 * occasional slow tail stroke) for a few seconds to a couple of minutes; `feed` = slowing in under a pellet with the head tilting up; `eat` = the pellet is
 * held in the koi's suction and is being drawn into its open, upturned mouth before the swallow.
 */
export type KoiBehaviorState =
  | 'cruise'
  | 'rest'
  | 'forage'
  | 'shelter'
  | 'approach'
  | 'feed'
  | 'eat'
  | 'dive';

/** Runtime simulation state of a single floating food pellet. */
export interface Pellet {
  readonly id: number;
  position: THREE.Vector3;
  velocity: THREE.Vector2;
  /** Height above water during initial toss arc (> 0 means airborne). */
  airHeight: number;
  /** Vertical speed while airborne. */
  airVelocity: number;
  /** Vertical offset from equilibrium surface height for damped buoyancy bobbing. */
  bobOffset: number;
  /** Vertical velocity for damped spring buoyancy after water entry. */
  bobVelocity: number;
  /** Number of shallow water skips already performed during a fast flick throw. */
  skips: number;
  /** How often it has bounced off a boulder on its way down. */
  bounces: number;
  /** 3D orientation (pitch, yaw, roll) for airborne tumbling and surface wave rocking. */
  rotation: THREE.Vector3;
  /** 3D angular velocity (rad/s) for airborne tumbling and surface spin. */
  angularVelocity: THREE.Vector3;
  /** True once pellet has splashed onto the water surface. */
  landed: boolean;
  /** Seconds elapsed since landing. */
  age: number;
  /** Radius in world units (expands slightly as it softens in water). */
  radius: number;
  /** Whether the pellet is currently active. */
  alive: boolean;
  /** Random bobbing phase. */
  bobPhase: number;
  /** Id of the koi currently sucking this pellet into its mouth (`null` while floating free). */
  capturedBy: number | null;
  /** Suction progress 0 (floating) -> 1 (inside the mouth); the pellet shrinks and dips as it rises. */
  swallow: number;
}

/** Event emitted whenever an airborne pellet strikes or skips on the water surface. */
export interface PelletSplashEvent {
  readonly x: number;
  readonly z: number;
  /** Vertical impact speed (world units / sec). */
  readonly impactSpeed: number;
  /** Horizontal speed at impact (world units / sec). */
  readonly horizontalSpeed: number;
  /** True if the pellet skipped lightly across the meniscus instead of settling immediately. */
  readonly isSkip: boolean;
}

/** Active splash source pulsing in the GPU wave simulation (see `POND_CONFIG.ripple.splash`). */
export interface RippleSplashSource {
  u: number;
  v: number;
  /** Fixed steps elapsed since the splash. */
  age: number;
  /** Lifetime in fixed steps. */
  duration: number;
  /** Peak source amplitude. */
  amplitude: number;
  /** Emitted frequency (cycles per fixed step) at birth and at the end of life. */
  startFrequency: number;
  endFrequency: number;
  /** True for ambient raindrop splashes so they never starve interactive pellet/koi/fountain splashes. */
  isAmbient?: boolean;
}

/** Queued ripple impulse injected into the GPU wave simulation on the next tick. */
export interface RippleImpulse {
  /** Normalized UV X coordinate (0..1) on the pond water plane. */
  u: number;
  /** Normalized UV Y coordinate (0..1) on the pond water plane. */
  v: number;
  /** Normalized UV radius of the impulse. */
  radius: number;
  /** Signed displacement amplitude (positive = upward crest, negative = downward trough). */
  strength: number;
}

/** Callback invoked when a koi gulps food at the surface. */
export interface KoiGulpEvent {
  readonly x: number;
  readonly z: number;
  readonly intensity: number;
}

/** Read-only snapshot of pond dimensions in world space. */
/** A stone on the pond floor (world space), shared by the renderer and koi steering. */
export interface PondRock {
  readonly id: number;
  x: number;
  z: number;
  /** Floor height (y) under the stone's centre. */
  baseY: number;
  /** Footprint radius (world units, conservative) and height above `baseY`. */
  radius: number;
  height: number;
  /** World y of the stone's top. */
  topY: number;
  /** 0 bare .. 1 thickly mossed (feature stones are grazed). */
  mossiness: number;
  /**
   * 'feature' stones in the pond, 'cobble' pebbles, 'bank' stones lining the walls, 'shoreline'
   * boulders standing out of the water along the edge.
   */
  readonly kind: 'feature' | 'cobble' | 'bank' | 'shoreline';
}

/** Waterline outline (a circle on `y = 0`) of a boulder standing out of the water. */
export interface ShorelineCollider {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  /** Height of its dry top above the water. */
  readonly height: number;
}

/** Where koi graze: moss on a stone, a water-plant bed, or the soft silt floor. */
export type ForageKind = 'moss' | 'plant' | 'silt';

/** A spot a koi can graze at (world space). */
export interface ForageSpot {
  readonly kind: ForageKind;
  /** Point the mouth grazes. */
  readonly position: THREE.Vector3;
  /** Rock id (moss), plant bed index (plant) or -1 (silt). */
  readonly ownerId: number;
  /** Head-down pitch amount (0 level .. 1 fully tipped down) used while grazing here. */
  readonly headDip: number;
  /** Koi id grazing here (-1 free). */
  occupant: number;
}

/** A sheltered hover spot beside a large stone or inside a plant bed. */
export interface ShelterSpot {
  readonly position: THREE.Vector3;
  /** Heading (atan2(x, z) convention) the koi lies along while sheltering. */
  readonly heading: number;
  /** Rock id the spot hugs (-1 for a plant bed). */
  readonly rockId: number;
  occupant: number;
}

/** A nibble / graze contact reported by a foraging koi (plants tug, silt and algae puff). */
export interface ForageNibbleEvent {
  kind: ForageKind;
  x: number;
  y: number;
  z: number;
  /** Plant bed index for `plant` nibbles, else -1. */
  plantIndex: number;
  strength: number;
}

/**
 * The visible pond, projected from the tilted camera onto the water plane (y = 0): a trapezoid,
 * wider along the far (top of screen) edge. Use the helpers in `src/utils/pondFrustum.ts`.
 */
export interface PondBounds {
  /** Visible half-width on y = 0 through the screen centre (z = 0). */
  readonly halfWidth: number;
  /** Average visible half-height on y = 0: `(bottomZ - topZ) * 0.5`. */
  readonly halfHeight: number;
  readonly bedDepth: number;
  /** World Z of the far (top of screen, -Z) visible water edge on y = 0. */
  readonly topZ: number;
  /** World Z of the near (bottom of screen, +Z) visible water edge on y = 0. */
  readonly bottomZ: number;
  /** Visible half-width on y = 0 along the far (top) screen edge (`z = topZ`). */
  readonly topHalfWidth: number;
  /** Visible half-width on y = 0 along the near (bottom) screen edge (`z = bottomZ`). */
  readonly bottomHalfWidth: number;
  /** Live camera world Y and Z (camera sits at `(0, cameraY, cameraZ)` looking at `(0, 0, 0)`). */
  readonly cameraY: number;
  readonly cameraZ: number;
}

/**
 * Live world-space geometry and water disturbance state of the corner Japanese bamboo fountain.
 * Shared across KoiSystem, PelletSystem, and PondFoliage with zero per-frame allocations.
 */
export interface FountainDisturbance {
  /** World XZ center of the corner stonework bank (for collision avoidance). */
  stoneCenterX: number;
  stoneCenterZ: number;
  /** Approximate collision radius of the corner stonework cluster. */
  stoneRadius: number;
  /** World XZ point where the pouring water stream plunges into the pond surface (y = 0). */
  impactX: number;
  impactZ: number;
  /** A point in the middle of the falling water, a little above halfway down from the spout. */
  pourX: number;
  pourY: number;
  pourZ: number;
  /** Unit horizontal direction the spout water flows across the pond. */
  flowDirX: number;
  flowDirZ: number;
  /** Radius of noticeable water current & turbulence around the plunge point. */
  disturbanceRadius: number;
  /** Inner turbulent plunge zone where shallow koi veer or duck away. */
  plungeRadius: number;
  /** Instantaneous normalized flow intensity (~0.85..1.15) driven by organic flow pulsing. */
  flowIntensity: number;
}

