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

/** High-level behavioral state of an individual koi. */
/**
 * Koi AI states. `feed` = slowing in under a pellet with the head tilting up; `eat` = the pellet is
 * held in the koi's suction and is being drawn into its open, upturned mouth before the swallow.
 */
export type KoiBehaviorState = 'cruise' | 'approach' | 'feed' | 'eat' | 'dive';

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
export interface PondBounds {
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly bedDepth: number;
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

