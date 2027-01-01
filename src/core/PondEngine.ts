import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { PondAudio } from '../audio/PondAudio';
import { POND_CONFIG, SEASON_OPTIONS, WEATHER_OPTIONS } from '../config/pondConfig';
import { BubbleSystem } from '../effects/BubbleSystem';
import { DebrisPuffSystem } from '../effects/DebrisPuffSystem';
import { ShoreIce } from '../pond/ShoreIce';
import { WinterFog } from '../weather/WinterFog';
import { SnowSystem } from '../weather/SnowSystem';
import { ShorelineBoulders } from '../pond/ShorelineBoulders';
import { PondFauna } from '../fauna/PondFauna';
import type { PondFaunaEvents } from '../fauna/faunaWorld';
import { PondFoliage, type PondFoliageEvents } from '../foliage/PondFoliage';
import { PelletSystem } from '../food/PelletSystem';
import { JapaneseFountain } from '../fountain/JapaneseFountain';
import { RainOnGlass } from '../glass/RainOnGlass';
import { WipingHand } from '../glass/WipingHand';
import { KoiSystem } from '../koi/KoiSystem';
import { PondBed } from '../pond/PondBed';
import { PondHabitat } from '../pond/PondHabitat';
import type {
  AtmosphereState,
  EnvironmentSettings,
  ForageNibbleEvent,
  MoodId,
  PondBounds,
  PondSeason,
  WeatherCondition,
} from '../types/pond';
import { getLocalDecimalHours } from '../utils/clock';
import { createSeamlessNoiseTexture } from '../utils/noiseTexture';
import {
  createOverheadLightUniforms,
  LAMP_DIRECTION,
  updateOverheadLight,
  type OverheadLightUniforms,
} from '../utils/overheadLightGlsl';
import { pondHalfWidthAtZ } from '../utils/pondFrustum';
import { RippleSimulation } from '../water/RippleSimulation';
import { WaterSurface } from '../water/WaterSurface';
import { WaterWaves } from '../water/WaterWaves';
import { RainRings } from '../weather/RainRings';
import {
  AtmosphereBlender,
  evaluateAtmosphere,
  moodIdToEnvironment,
  type AtmosphereInputs,
  type TimeTransitionMode,
} from '../weather/PondAtmosphere';
import { WeatherEffects } from '../weather/WeatherEffects';

const ENV_STORAGE_KEY = 'koi-pond:environment-v1';
const PREFS_STORAGE_KEY = 'koi-pond:prefs-v1';

/**
 * What glows (three's `LuminosityHighPassShader`), less every pixel that is not a number: the blur
 * would spread a single one over half the screen, which then goes black for a frame.
 */
const BLOOM_HIGH_PASS = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec3 defaultColor;
  uniform float defaultOpacity;
  uniform float luminosityThreshold;
  uniform float smoothWidth;
  varying vec2 vUv;
  void main() {
    vec4 texel = texture2D(tDiffuse, vUv);
    float v = luminance(texel.xyz);
    vec4 outputColor = vec4(defaultColor.rgb, defaultOpacity);
    float alpha = smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, v);
    gl_FragColor = v >= 0.0 && v < 1.0e6 ? mix(outputColor, texel, alpha) : outputColor;
  }
`;

/** Remembered between visits: sound on/off and koi school size. */
interface PondPrefs {
  muted: boolean;
  koiCount: number;
}

type RippleImpactHandler = (
  wx: number,
  wz: number,
  size: number,
  strength: number,
  isHeavy: boolean,
  durationScale?: number,
) => void;

export interface PondEnvironmentSnapshot {
  readonly settings: EnvironmentSettings;
  readonly atmosphere: AtmosphereState;
}

export interface PondEngineCallbacks {
  onFirstInteract?: () => void;
  /** Two fingers wipe the window (called for as long as they do). */
  onWipe?: () => void;
  /** A finger draws in the fog on the window (called for as long as it does). */
  onDraw?: () => void;
  /**
   * Return true to ignore a tap on the water (no feeding), e.g. while the settings panel is
   * open: that tap only closes the panel.
   */
  shouldIgnorePointer?: () => boolean;
}

/**
 * Top-level Three.js orchestrator for the meditative top-down koi pond PWA.
 *
 * Rendering pipeline (Linear HDR 2-pass + selective glitter bloom):
 * 1. `underwaterScene` -> offscreen HDR `underwaterTarget`
 *    (PondBed + live ripple caustics + even overhead light + submerged boulders +
 *     fountain footings/shadows + foliage shadows + koi + koi shadows)
 * 2. `surfaceScene` -> HDR `EffectComposer` (`RenderPass` -> `UnrealBloomPass` -> `OutputPass`)
 *    (WaterSurface refracting `underwaterTarget` with `RippleSimulation` + time/weather glare +
 *     lamplit ripple crests + floating Pellets + Lily Pads & Autumn Leaves + Japanese bamboo
 *     fountain + surface Bubbles + WeatherEffects rain/crowns/mist, tone-mapped via ACES Filmic)
 */
export class PondEngine {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly underwaterScene = new THREE.Scene();
  private readonly surfaceScene = new THREE.Scene();
  private underwaterTarget: THREE.WebGLRenderTarget;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly outputPass: OutputPass;
  /** Rain on the window (the screen): stands in for `outputPass` while there is water on it. */
  private readonly rainOnGlass: RainOnGlass;

  private readonly surfaceAmbient: THREE.AmbientLight;
  private readonly surfaceSun: THREE.DirectionalLight;
  /** The overhead light (`POND_CONFIG.overheadLight`): uniforms shared with every material … */
  private readonly overheadLight: OverheadLightUniforms;
  /** … and the same light for the standard materials above the water. */
  private readonly surfaceLamp: THREE.DirectionalLight;

  private readonly ripples: RippleSimulation;
  private readonly noiseTexture: THREE.DataTexture;
  private readonly pondBed: PondBed;
  private readonly habitat: PondHabitat;
  private readonly shorelineBoulders: ShorelineBoulders;
  private readonly shoreIce: ShoreIce;
  private readonly snow: SnowSystem;
  private readonly winterFog: WinterFog;
  private readonly debrisPuffs: DebrisPuffSystem;
  private readonly koiSystem: KoiSystem;
  private readonly waterSurface: WaterSurface;
  private readonly waterWaves: WaterWaves;
  private readonly rainRings: RainRings;
  private readonly pellets: PelletSystem;
  private readonly foliage: PondFoliage;
  private readonly fauna: PondFauna;
  private readonly fountain: JapaneseFountain;
  private readonly bubbles: BubbleSystem;
  private readonly weatherEffects: WeatherEffects;
  private readonly audio: PondAudio;

  private readonly raycaster = new THREE.Raycaster();
  private readonly waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly pointerNdc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpSunPos = new THREE.Vector3();
  /** Continuously dt-integrated drift offsets shared with WaterSurface & PondBed (zero weather-transition jumps). */
  private readonly cloudDriftOffset = new THREE.Vector2();
  private readonly envDriftOffset = new THREE.Vector2();

  private bounds: PondBounds;
  private waterSpanX: number;
  private waterSpanZ: number;
  private envSettings: EnvironmentSettings;
  private targetAtmosphereInputs: AtmosphereInputs;
  private targetAtmosphere: AtmosphereState;
  private readonly atmosphereBlender: AtmosphereBlender;
  private timeTransitionMode: TimeTransitionMode = 'preset';
  private lastLiveClockCheck = 0;
  private lastAudioSyncTime = -1;
  private lastAudioRain = -1;
  private lastAudioWind = -1;
  private lastAudioMist = -1;
  /** Winter's part in the sound when it was last passed on: season, snowfall and fog. */
  private lastAudioWinter = -1;
  private lastAudioSnow = -1;
  private lastAudioFog = -1;
  private lastThemeSyncTime = -1;
  private lastThemeHex = -1;
  private readonly envListeners = new Set<(snapshot: PondEnvironmentSnapshot) => void>();

  private rafId = 0;
  private lastTimestamp = 0;
  private elapsedTime = 0;
  private paused = false;
  /** The GPU is gone (usually while the app is in the background) until the browser restores it. */
  private contextLost = false;
  private hasInteracted = false;

  // Frame pacing (POND_CONFIG.performance.maxFrameRate).
  private lastRafTime = 0;
  private rafIntervalEma = 1000 / 60;
  private rafSkipCount = 0;

  // Adaptive resolution.
  private readonly maxPixelRatio: number;
  private readonly minPixelRatio: number;
  private pixelRatio: number;
  private statsWindowStart = 0;
  private statsFrames = 0;
  private slowWindows = 0;
  private fastWindows = 0;
  private adaptHoldUntil = 0;
  private raiseHoldUntil = 0;
  private pendingDropCheck = false;
  private pixelRatioBeforeDrop = 0;
  private avgFrameMsBeforeDrop = 0;

  // Resize coalescing & atmosphere application.
  private resizePending = false;
  private lastResizeKey = '';
  private atmosphereDirty = true;
  /** Wave speed (world units/s) matching the ripple solver; refreshed every frame. */
  private waveSpeed = 0;
  private prefs: PondPrefs;

  private isPointerDown = false;
  private activePointerId: number | null = null;
  private isSlowDragging = false;
  private pointerDownTime = 0;
  private pointerStartClientX = 0;
  private pointerStartClientY = 0;
  private pointerStartWorldX = 0;
  private pointerStartWorldZ = 0;
  private pointerLastClientX = 0;
  private pointerLastClientY = 0;
  private pointerLastWorldX = 0;
  private pointerLastWorldZ = 0;
  private pointerLastMoveTime = 0;
  private pointerRecentSpeedPx = 0;
  private pointerRecentSpeedWorld = 0;
  private lastDragSpawnTime = 0;
  private lastDragWaveTime = 0;
  /** Two fingers sliding over the screen wipe the rain off the window instead of feeding. */
  private readonly hand = new WipingHand();
  /** When the last touch reaches the pond's animals (0: it has), and where. */
  private handDueTime = 0;
  private handWorldX = 0;
  private handWorldZ = 0;
  private readonly callbacks: PondEngineCallbacks;

  constructor(container: HTMLElement, callbacks: PondEngineCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.envSettings = this.loadEnvironmentSettings();
    this.targetAtmosphereInputs = this.buildAtmosphereInputs();
    this.targetAtmosphere = evaluateAtmosphere(this.targetAtmosphereInputs);
    this.atmosphereBlender = new AtmosphereBlender(this.targetAtmosphereInputs);
    this.prefs = this.loadPrefs();

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    // No default-framebuffer MSAA: every frame is drawn into offscreen HDR targets and only a
    // full-screen quad reaches the canvas, so canvas antialiasing smoothed nothing. Edges are
    // anti-aliased with multisampled offscreen targets instead (see msaaSamples below).
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, POND_CONFIG.maxPixelRatio);
    this.minPixelRatio = Math.min(
      this.maxPixelRatio,
      Math.max(1, POND_CONFIG.maxPixelRatio * POND_CONFIG.performance.minPixelRatioFraction),
    );
    this.pixelRatio = this.maxPixelRatio;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this.targetAtmosphere.exposure;

    const canvas = this.renderer.domElement;
    canvas.className = 'pond-canvas';
    container.appendChild(canvas);

    // Standing at the pond's near (+Z) edge, leaning slightly over the water: a gentle forward
    // tilt with a natural FOV. Screen up stays world -Z and screen right stays +X.
    const tiltRad = THREE.MathUtils.degToRad(POND_CONFIG.cameraTiltDeg);
    const cameraY = POND_CONFIG.cameraHeight;
    const cameraZ = Math.tan(tiltRad) * cameraY;
    this.camera = new THREE.PerspectiveCamera(
      POND_CONFIG.cameraFov,
      width / height,
      0.5,
      40,
    );
    if (tiltRad < 1e-4) {
      // Straight down: +Y is the view axis, so world -Z is given as screen up.
      this.camera.up.set(0, 0, -1);
    } else {
      this.camera.up.set(0, 1, 0);
    }
    this.camera.position.set(0, cameraY, cameraZ);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);

    this.bounds = this.computePondBounds(width / height);
    [this.waterSpanX, this.waterSpanZ] = PondEngine.waterSpanFor(this.bounds);

    this.overheadLight = createOverheadLightUniforms(this.targetAtmosphere);

    // Initialize ripple solver first so we know whether HalfFloat FBOs are supported on this GPU.
    this.ripples = new RippleSimulation(this.renderer, this.waterSpanX, this.waterSpanZ);
    const supportsHalfFloat = !this.ripples.isEncoded;
    const hdrType = supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const perf = POND_CONFIG.performance;
    const msaaSamples =
      this.maxPixelRatio < perf.msaaMaxPixelRatio
        ? PondEngine.probeMsaaSamples(this.renderer, hdrType, perf.msaaSamples)
        : 0;

    // Offscreen linear HDR render target for the underwater pass.
    const dpr = this.renderer.getPixelRatio();
    const rtWidth = Math.max(1, Math.floor(width * dpr));
    const rtHeight = Math.max(1, Math.floor(height * dpr));
    this.underwaterTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
      type: hdrType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      samples: msaaSamples,
    });

    // Lights of the surface scene. Under water every material works its light out in its shader.
    this.underwaterScene.background = new THREE.Color(this.targetAtmosphere.backgroundColor);

    this.surfaceAmbient = new THREE.AmbientLight(
      this.targetAtmosphere.ambientLightColor,
      this.targetAtmosphere.ambientLightIntensity,
    );
    this.surfaceSun = new THREE.DirectionalLight(
      this.targetAtmosphere.sunColor,
      this.targetAtmosphere.sunLightIntensity,
    );
    this.surfaceSun.position.set(...this.targetAtmosphere.sunDirection).multiplyScalar(10);
    this.surfaceScene.add(this.surfaceAmbient, this.surfaceSun);

    // One wide source high above the pond: a directional light reaches everything alike.
    this.surfaceLamp = new THREE.DirectionalLight();
    this.surfaceLamp.position.copy(LAMP_DIRECTION).multiplyScalar(10);
    this.surfaceScene.add(this.surfaceLamp);

    // Shared 256x256 seamless periodic noise texture (eliminates mobile GPU GLSL hash FMA cutoff seams).
    this.noiseTexture = createSeamlessNoiseTexture();

    // Subsystems (the fountain first: the floor habitat keeps its stones clear of it).
    this.fountain = new JapaneseFountain(
      this.bounds,
      this.targetAtmosphere,
      this.noiseTexture,
      this.underwaterTarget.texture,
      this.overheadLight,
    );
    this.habitat = new PondHabitat(this.bounds, this.fountain.getState());
    this.waterWaves = new WaterWaves(this.waterSpanX, this.waterSpanZ, this.ripples.isEncoded, this.noiseTexture);
    this.pondBed = new PondBed(
      this.habitat,
      this.bounds.halfWidth,
      this.bounds.halfHeight,
      this.waterSpanX,
      this.waterSpanZ,
      this.ripples.texture,
      this.ripples.texelSize,
      this.ripples.isEncoded,
      this.targetAtmosphere,
      this.overheadLight,
      this.noiseTexture,
      this.waterWaves.target.texture,
      this.cloudDriftOffset,
    );
    this.pondBed.setSeason(this.season);
    this.shorelineBoulders = new ShorelineBoulders(this.habitat, this.pondBed.shared);
    this.shorelineBoulders.setSeason(this.season);
    this.fountain.attachStoneMaterials(
      this.shorelineBoulders.material,
      this.pondBed.rocks.material,
      this.shorelineBoulders.snowMaterial,
    );
    this.fountain.setSeason(this.season);
    this.shoreIce = new ShoreIce(
      this.habitat,
      this.pondBed.shared,
      this.shorelineBoulders.snowLight,
      this.underwaterTarget.texture,
    );
    this.shoreIce.setSeason(this.season, this.bounds, this.fountain.getState());
    this.koiSystem = new KoiSystem(
      this.bounds,
      this.targetAtmosphere,
      this.prefs.koiCount,
      this.overheadLight,
      this.pondBed.shared,
      this.habitat,
    );
    this.debrisPuffs = new DebrisPuffSystem(this.noiseTexture);
    this.foliage = new PondFoliage(
      this.bounds,
      this.season,
      this.targetAtmosphere,
      this.habitat,
      this.fountain.getState(),
      this.pondBed.shared,
      this.overheadLight,
      this.pondBed.current,
      this.foliageEvents,
    );
    this.foliage.ice = this.shoreIce;
    this.foliage.setLitterFountain(this.fountain);
    this.snow = new SnowSystem(this.pondBed.shared, this.shorelineBoulders.snowLight, {
      windAt: this.windAt,
      snowyWood: (dice, along, out) => this.foliage.snowyWood(dice, along, out),
      boulders: this.habitat.getShorelineColliders(),
      ice: this.shoreIce,
      onDimple: this.onSnowDimple,
    });
    this.snow.setSeason(this.season);
    this.winterFog = new WinterFog(
      this.pondBed.shared,
      this.shorelineBoulders.snowLight,
      this.pondBed.plants.koiSphereSlots,
      this.habitat.getShorelineColliders(),
      this.shoreIce,
    );
    this.winterFog.resize(this.bounds);
    this.fauna = new PondFauna(
      this.bounds,
      this.habitat,
      this.foliage,
      this.pondBed.shared,
      this.shorelineBoulders,
      this.shoreIce,
      this.pondBed.plants.koiSphereSlots,
      this.faunaEvents,
      supportsHalfFloat,
      msaaSamples,
    );
    this.koiSystem.companions = this.fauna.swimmers;
    this.pellets = new PelletSystem(this.targetAtmosphere);
    this.bubbles = new BubbleSystem();
    this.rainRings = new RainRings(!this.ripples.isEncoded);
    this.weatherEffects = new WeatherEffects(
      this.waterSpanX,
      this.waterSpanZ,
      this.targetAtmosphere,
      this.overheadLight,
      this.noiseTexture,
      this.rainRings,
    );
    this.audio = new PondAudio();
    this.audio.setMuted(this.prefs.muted);

    this.waterSurface = new WaterSurface(
      this.waterSpanX,
      this.waterSpanZ,
      this.underwaterTarget.texture,
      this.ripples.texture,
      this.ripples.texelSize,
      this.ripples.isEncoded,
      this.targetAtmosphere,
      this.season,
      this.overheadLight,
      this.noiseTexture,
      this.waterWaves.target.texture,
      this.rainRings.uniforms,
      this.cloudDriftOffset,
      this.envDriftOffset,
    );
    // HalfFloat mode: water & floor read grid-resolution ripple slopes/curvature (1/3 fetches instead of 9/27).
    const rippleDeriv = this.ripples.derivativeTexture;
    if (rippleDeriv) {
      this.waterSurface.useRippleDerivatives(rippleDeriv);
      this.pondBed.useRippleDerivatives(rippleDeriv);
    }

    // Apply initial continuous atmosphere immediately (zero startup flash).
    this.pondBed.applyMood(this.targetAtmosphere, 1);
    this.debrisPuffs.applyMood(this.targetAtmosphere);
    this.koiSystem.applyMood(this.targetAtmosphere);
    this.waterSurface.applyMood(this.targetAtmosphere, 1);
    this.fountain.applyMood(this.targetAtmosphere, 1);
    this.fountain.setWind(
      this.targetAtmosphere.windStrength,
      this.targetAtmosphere.windDirX,
      this.targetAtmosphere.windDirZ,
    );
    this.foliage.setWind(
      this.targetAtmosphere.windStrength,
      this.targetAtmosphere.windDirX,
      this.targetAtmosphere.windDirZ,
    );
    this.pellets.setWind(
      this.targetAtmosphere.windStrength,
      this.targetAtmosphere.windDirX,
      this.targetAtmosphere.windDirZ,
    );
    this.audio.setWinter(
      this.targetAtmosphere.winterMix,
      this.targetAtmosphere.snowStrength,
      this.targetAtmosphere.winterFogStrength,
    );
    this.audio.setWeather(
      this.targetAtmosphere.rainStrength,
      this.targetAtmosphere.windStrength,
      this.targetAtmosphere.mistStrength,
    );
    this.syncThemeColor(this.targetAtmosphere.backgroundColor);

    // Compose Underwater Scene (Pass 1)
    this.underwaterScene.add(this.pondBed.group);
    this.underwaterScene.add(this.fountain.underwaterGroup);
    this.underwaterScene.add(this.foliage.shadowGroup);
    this.underwaterScene.add(this.koiSystem.group);
    this.underwaterScene.add(this.debrisPuffs.mesh);
    this.underwaterScene.add(this.fauna.underwaterGroup);

    // Compose Surface Scene (Pass 2)
    this.surfaceScene.add(this.waterSurface.mesh);
    this.surfaceScene.add(this.shoreIce.mesh);
    this.surfaceScene.add(this.pellets.shadowMesh);
    this.surfaceScene.add(this.foliage.surfaceGroup);
    this.surfaceScene.add(this.shorelineBoulders.mesh);
    this.surfaceScene.add(this.fountain.surfaceGroup);
    this.surfaceScene.add(this.pellets.mesh);
    this.surfaceScene.add(this.bubbles.mesh);
    this.surfaceScene.add(this.weatherEffects.group);
    this.surfaceScene.add(this.snow.group);
    this.surfaceScene.add(this.winterFog.group);
    this.surfaceScene.add(this.fauna.surfaceGroup);

    // Post-processing pipeline: linear HDR render -> selective diamond-glitter & lamp-glow bloom -> ACES Filmic sRGB output.
    const composerTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
      type: hdrType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      samples: msaaSamples,
    });
    this.composer = new EffectComposer(this.renderer, composerTarget);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);

    const renderPass = new RenderPass(this.surfaceScene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.round(width)), Math.max(1, Math.round(height))),
      this.targetAtmosphere.bloomStrength,
      0.52,
      supportsHalfFloat ? 1.04 : 0.88,
    );
    this.bloomPass.materialHighPassFilter.fragmentShader = BLOOM_HIGH_PASS;
    this.bloomPass.enabled = supportsHalfFloat && this.targetAtmosphere.bloomStrength > 0.005;
    this.outputPass = new OutputPass();
    // RenderPass and bloom draw in place (needsSwap = false) and OutputPass draws to the canvas,
    // so a swap after it only alternated the composer's two HDR buffers frame to frame. Without
    // it the composer's second (cloned) buffer is never used, so it is never allocated.
    this.outputPass.needsSwap = false;

    this.rainOnGlass = new RainOnGlass(
      this.camera,
      this.overheadLight,
      this.noiseTexture,
      supportsHalfFloat,
      this.shorelineBoulders.snowLight,
      this.foliage.loosePaintings,
      this.foliage.leafPaintings,
    );
    this.rainOnGlass.pixelRatio = dpr;
    this.rainOnGlass.sounds = this.audio;
    this.hand.snowAt = this.rainOnGlass.snowAt;
    this.hand.leafAt = this.rainOnGlass.leafAt;

    this.composer.addPass(renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);
    this.composer.addPass(this.rainOnGlass);

    this.lastResizeKey = this.resizeKey();

    this.bindEvents();
    this.startLoop();
  }

  public get mood(): MoodId {
    return this.targetAtmosphere.id;
  }

  public get koiCount(): number {
    return this.koiSystem.count;
  }

  public get isMuted(): boolean {
    return this.audio.isMuted;
  }

  /** Returns the user's settings and the evaluated pond atmosphere. */
  public getEnvironmentState(): PondEnvironmentSnapshot {
    return {
      settings: this.envSettings,
      atmosphere: this.targetAtmosphere,
    };
  }

  /** Subscribes to changes of the time, weather and season settings. */
  public onEnvironmentChange(listener: (snapshot: PondEnvironmentSnapshot) => void): () => void {
    this.envListeners.add(listener);
    listener(this.getEnvironmentState());
    return () => {
      this.envListeners.delete(listener);
    };
  }

  /** Whether the window can fog up in winter: not where the GPU cannot draw water on it. */
  public get windowFogsUp(): boolean {
    return this.rainOnGlass.supported;
  }

  /** Switches timing between live local clock and custom hour. */
  public setTimeMode(mode: 'live' | 'custom'): void {
    this.timeTransitionMode = 'preset';
    this.envSettings = {
      ...this.envSettings,
      timeMode: mode,
      customTimeHours:
        mode === 'custom' && this.envSettings.timeMode === 'live'
          ? getLocalDecimalHours()
          : this.envSettings.customTimeHours,
    };
    this.saveEnvironmentSettings();
    this.refreshAtmosphere(true);
  }

  /** Sets a custom time of day in decimal hours [0, 24) and switches timing to custom mode. */
  public setCustomTime(hours: number, transitionMode: TimeTransitionMode = 'preset'): void {
    const wrapped = ((hours % 24) + 24) % 24;
    this.timeTransitionMode = transitionMode;
    this.envSettings = {
      ...this.envSettings,
      timeMode: 'custom',
      customTimeHours: wrapped,
    };
    this.saveEnvironmentSettings();
    this.refreshAtmosphere(true);
  }

  /** Sets the weather over the pond. */
  public setWeather(weather: WeatherCondition): void {
    this.envSettings = { ...this.envSettings, weather };
    this.saveEnvironmentSettings();
    this.refreshAtmosphere(true);
  }

  /** Active garden season (kept on this device, independent of time & weather). */
  public get season(): PondSeason {
    return this.envSettings.season;
  }

  /** Turns the garden to another season; koi, lily pads, time and weather carry on. */
  public setSeason(season: PondSeason): void {
    if (season === this.season) return;
    this.envSettings = { ...this.envSettings, season };
    this.saveEnvironmentSettings();
    this.pondBed.setSeason(season);
    this.shorelineBoulders.setSeason(season);
    this.shoreIce.setSeason(season, this.bounds, this.fountain.getState());
    this.snow.setSeason(season);
    this.fountain.setSeason(season);
    this.foliage.setSeason(season, this.targetAtmosphere);
    this.rainOnGlass.dropLeaves();
    this.waterSurface.setSeason(season);
    this.atmosphereDirty = true;
    this.refreshAtmosphere(true);
  }

  /** Legacy helper: smoothly transitions the pond to a curated lighting mood preset. */
  public setMood(moodId: MoodId): void {
    const mapped = moodIdToEnvironment(moodId);
    this.timeTransitionMode = 'preset';
    this.envSettings = {
      ...this.envSettings,
      timeMode: 'custom',
      customTimeHours: mapped.timeHours,
      weather: mapped.weather,
    };
    this.saveEnvironmentSettings();
    this.refreshAtmosphere(true);
  }

  /** Adjusts active koi count (clamped to calm meditative 6–10 range). */
  public setKoiCount(count: number): void {
    this.koiSystem.setCount(count);
    this.atmosphereDirty = true;
    this.prefs.koiCount = this.koiSystem.count;
    this.savePrefs();
  }

  /** Toggles soundscape mute state and returns the new muted status. */
  public toggleMute(): boolean {
    const muted = this.audio.toggleMute();
    this.prefs.muted = muted;
    this.savePrefs();
    return muted;
  }

  /** Programmatically scatters food at a world (x, z) point (useful for demos or testing). */
  public scatterAt(worldX: number, worldZ: number, count?: number): void {
    this.pellets.scatter(worldX, worldZ, count);
  }

  /**
   * Programmatically throws a handful of feed pellets along a flick vector in world space.
   * Longer flicks throw the feed further out across the pond.
   */
  public flickFeed(
    startX: number,
    startZ: number,
    releaseX: number,
    releaseZ: number,
    releaseSpeedWorld = 4.0,
    count?: number,
  ): void {
    this.pellets.flick(startX, startZ, releaseX, releaseZ, releaseSpeedWorld, this.bounds, count);
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.unbindEvents();
    this.envListeners.clear();
    this.ripples.dispose();
    this.noiseTexture.dispose();
    this.pondBed.dispose();
    this.habitat.dispose();
    this.shorelineBoulders.dispose();
    this.shoreIce.dispose();
    this.snow.dispose();
    this.winterFog.dispose();
    this.debrisPuffs.dispose();
    this.koiSystem.dispose();
    this.waterSurface.dispose();
    this.waterWaves.dispose();
    this.rainRings.dispose();
    this.pellets.dispose();
    this.foliage.dispose();
    this.fountain.dispose();
    this.fauna.dispose();
    this.bubbles.dispose();
    this.weatherEffects.dispose();
    this.audio.dispose();
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.rainOnGlass.dispose();
    this.composer.dispose();
    this.underwaterTarget.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // =========================================================================
  // Coordinate & Event Handling
  // =========================================================================
  /**
   * The visible trapezoid of the water plane, from exact ray-plane intersections of the screen's
   * right-hand corners and right edge middle. Call after the camera's projection is up to date.
   */
  private computePondBounds(aspect: number): PondBounds {
    this.camera.updateMatrixWorld(true);
    const { y: cameraY, z: cameraZ } = this.camera.position;
    // Straight-down fallback; a ray can only miss the water with a tilt beyond 90° - fov / 2.
    const flatHalfHeight =
      Math.tan(THREE.MathUtils.degToRad(POND_CONFIG.cameraFov) * 0.5) * cameraY;
    const flatHalfWidth = flatHalfHeight * aspect;

    const top = this.castNdcToWater(1, 1);
    const topHalfWidth = top ? Math.abs(top.x) : flatHalfWidth;
    const topZ = top ? top.z : -flatHalfHeight;
    const bottom = this.castNdcToWater(1, -1);
    const bottomHalfWidth = bottom ? Math.abs(bottom.x) : flatHalfWidth;
    const bottomZ = bottom ? bottom.z : flatHalfHeight;
    const middle = this.castNdcToWater(1, 0);
    const halfWidth = middle ? Math.abs(middle.x) : flatHalfWidth;

    return {
      halfWidth,
      halfHeight: (bottomZ - topZ) * 0.5,
      bedDepth: POND_CONFIG.bedDepth,
      topZ,
      bottomZ,
      topHalfWidth,
      bottomHalfWidth,
      cameraY,
      cameraZ,
    };
  }

  /**
   * World size of the water plane & ripple grid, centred at the origin: the furthest visible edge
   * on each axis plus overscan, so refraction shifts never reveal a border. Both maxima lie on
   * the far edge, where `topHalfWidth / |topZ| = aspect · cos(tilt)`: the span ratio also carries
   * the on-screen foreshortening that `WaterSurface.refractAspect()` needs.
   */
  private static waterSpanFor(b: PondBounds): [number, number] {
    return [
      Math.max(b.topHalfWidth, b.bottomHalfWidth) * 2.25,
      Math.max(Math.abs(b.topZ), Math.abs(b.bottomZ)) * 2.25,
    ];
  }

  /** Stereo position (-0.85..0.85) of a sound on the water, from where it appears on screen. */
  private audioPanAt(x: number, z: number): number {
    return THREE.MathUtils.clamp(x / Math.max(pondHalfWidthAtZ(this.bounds, z), 1), -0.85, 0.85);
  }

  private worldToRippleUv(worldX: number, worldZ: number): { u: number; v: number } {
    const u = worldX / this.waterSpanX + 0.5;
    // PlaneGeometry rotated -PI/2 around X maps v=1 at -Z and v=0 at +Z.
    const v = 0.5 - worldZ / this.waterSpanZ;
    return { u, v };
  }

  private injectWorldRipple(worldX: number, worldZ: number, radius: number, strength: number): void {
    const { u, v } = this.worldToRippleUv(worldX, worldZ);
    this.ripples.addDrop(u, v, radius, strength);
  }

  /** Starts a pulsing splash source that radiates a natural train of rings. */
  private injectWorldSplash(
    worldX: number,
    worldZ: number,
    size: number,
    strength: number,
    options?: { isAmbient?: boolean; durationScale?: number },
  ): void {
    const { u, v } = this.worldToRippleUv(worldX, worldZ);
    this.ripples.addSplash(u, v, size, strength, options);
  }

  private triggerHaptic(ms: number): void {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(ms);
      } catch {
        // Ignore blocked haptics.
      }
    }
  }

  private screenToWaterWorld(clientX: number, clientY: number): THREE.Vector3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    return this.castNdcToWater(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  /** Water point (y = 0) seen at a screen position in NDC. Returns the shared `hitPoint`. */
  private castNdcToWater(ndcX: number, ndcY: number): THREE.Vector3 | null {
    this.pointerNdc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.waterPlane, this.hitPoint);
    return hit ? this.hitPoint : null;
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    // Ignore clicks on HUD controls.
    if ((e.target as HTMLElement | null)?.closest('.hud-root')) return;

    this.audio.unlock();
    if (!this.hasInteracted) {
      this.hasInteracted = true;
      this.callbacks.onFirstInteract?.();
    }
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.hand.down(e.pointerId, e.clientX - rect.left, e.clientY - rect.top, e.isPrimary, e.width);
    if (this.hand.onGlass) return;
    // e.g. the settings panel is open: this tap only closes it.
    if (this.callbacks.shouldIgnorePointer?.()) return;

    const hit = this.screenToWaterWorld(e.clientX, e.clientY);
    if (!hit) return;

    const now = performance.now();
    this.isPointerDown = true;
    this.activePointerId = e.pointerId;
    this.isSlowDragging = false;
    this.pointerDownTime = now;
    this.pointerLastMoveTime = now;
    this.lastDragSpawnTime = now;
    this.lastDragWaveTime = now;

    this.pointerStartClientX = e.clientX;
    this.pointerStartClientY = e.clientY;
    this.pointerLastClientX = e.clientX;
    this.pointerLastClientY = e.clientY;

    this.pointerStartWorldX = hit.x;
    this.pointerStartWorldZ = hit.z;
    this.pointerLastWorldX = hit.x;
    this.pointerLastWorldZ = hit.z;

    this.pointerRecentSpeedPx = 0;
    this.pointerRecentSpeedWorld = 0;
    // On a fogged-up window a finger that keeps still will turn out to lie on the glass. (A tap
    // reaches the animals as soon as it ends.)
    const { wipe, winter } = POND_CONFIG.glass;
    this.handDueTime = now + (this.hand.foggy ? winter.touch.holdSec * 1000 + 60 : wipe.handDelayMs);
    this.handWorldX = hit.x;
    this.handWorldZ = hit.z;
  };

  /** Lets the pond's animals notice a touch, once it is certain that it is meant for the pond. */
  private feelHand(now: number): void {
    if (this.handDueTime === 0 || now < this.handDueTime) return;
    this.handDueTime = 0;
    this.fauna.onHand(this.handWorldX, this.handWorldZ);
  }

  /** The finger in the water turns out to lie on the glass: it neither feeds nor stirs the pond. */
  private takeHandOutOfWater(): void {
    this.isPointerDown = false;
    this.activePointerId = null;
    this.isSlowDragging = false;
    this.handDueTime = 0;
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.hand.holds(e.pointerId)) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.hand.move(e.pointerId, e.clientX - rect.left, e.clientY - rect.top, e.width);
      if (this.hand.onGlass) {
        this.takeHandOutOfWater();
        if (this.hand.wiping) this.callbacks.onWipe?.();
        else if (this.hand.drawing) this.callbacks.onDraw?.();
        return;
      }
    }
    if (!this.isPointerDown || e.pointerId !== this.activePointerId) return;
    const hit = this.screenToWaterWorld(e.clientX, e.clientY);
    if (!hit) return;

    const now = performance.now();
    const dtSec = Math.max((now - this.pointerLastMoveTime) / 1000, 0.004);
    const stepPx = Math.hypot(e.clientX - this.pointerLastClientX, e.clientY - this.pointerLastClientY);
    const stepWorld = Math.hypot(hit.x - this.pointerLastWorldX, hit.z - this.pointerLastWorldZ);

    const instSpeedPx = stepPx / dtSec;
    const instSpeedWorld = stepWorld / dtSec;
    this.pointerRecentSpeedPx = THREE.MathUtils.lerp(this.pointerRecentSpeedPx, instSpeedPx, 0.45);
    this.pointerRecentSpeedWorld = THREE.MathUtils.lerp(
      this.pointerRecentSpeedWorld,
      instSpeedWorld,
      0.45,
    );

    this.pointerLastClientX = e.clientX;
    this.pointerLastClientY = e.clientY;
    this.pointerLastWorldX = hit.x;
    this.pointerLastWorldZ = hit.z;
    this.pointerLastMoveTime = now;

    if (this.handDueTime === 0 && this.pointerRecentSpeedWorld > POND_CONFIG.fauna.terrapins.fright.handSpeed) {
      this.fauna.onHand(hit.x, hit.z);
    }

    const cfg = POND_CONFIG.pellets;
    if (!this.isSlowDragging) {
      const heldMs = now - this.pointerDownTime;
      const movedPx = Math.hypot(
        e.clientX - this.pointerStartClientX,
        e.clientY - this.pointerStartClientY,
      );
      if (
        heldMs >= cfg.slowDragHoldMs &&
        this.pointerRecentSpeedPx < cfg.slowDragMaxSpeedPx &&
        movedPx >= 18
      ) {
        this.isSlowDragging = true;
        this.lastDragSpawnTime = now;
      }
    }

    if (this.isSlowDragging) {
      // Gentle finger wake across the water surface during a slow meditative drag.
      this.injectWorldRipple(hit.x, hit.z, 0.022, -0.09);
      this.audio.playDragSwish(this.audioPanAt(hit.x, hit.z), this.pointerRecentSpeedWorld);
      if (now - this.lastDragWaveTime >= 110) {
        this.lastDragWaveTime = now;
        this.pellets.addSurfaceWave(hit.x, hit.z, 0.24);
      }

      if (now - this.lastDragSpawnTime >= cfg.dragSpawnIntervalMs) {
        this.lastDragSpawnTime = now;
        this.pellets.scatter(hit.x, hit.z, 1);
        this.foliage.applyTapImpulse(hit.x, hit.z, 0.45);
      }
    }
  };

  /** A long touch belongs to the window, not to the browser's menu. */
  private readonly onContextMenu = (e: Event): void => e.preventDefault();

  /** A tap (no flick, no drag) on an icicle at the window snaps it off instead of feeding the koi. */
  private tapsIcicle(e: PointerEvent): boolean {
    if (e.type === 'pointercancel' || this.isSlowDragging) return false;
    const moved = Math.hypot(e.clientX - this.pointerStartClientX, e.clientY - this.pointerStartClientY);
    if (moved >= POND_CONFIG.pellets.flickMinDistancePx) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    return this.rainOnGlass.tap(e.clientX - rect.left, e.clientY - rect.top);
  }

  private readonly onPointerUp = (e: PointerEvent): void => {
    this.hand.up(e.pointerId);
    if (e.pointerId !== this.activePointerId) return;
    if (this.tapsIcicle(e)) {
      this.takeHandOutOfWater();
      this.triggerHaptic(14);
      return;
    }
    this.feelHand(Infinity);

    const wasSlowDragging = this.isSlowDragging;
    this.isPointerDown = false;
    this.activePointerId = null;
    this.isSlowDragging = false;

    if (e.type === 'pointercancel' || wasSlowDragging) return;

    const hit = this.screenToWaterWorld(e.clientX, e.clientY);
    const endX = hit ? hit.x : this.pointerLastWorldX;
    const endZ = hit ? hit.z : this.pointerLastWorldZ;

    const distPx = Math.hypot(
      e.clientX - this.pointerStartClientX,
      e.clientY - this.pointerStartClientY,
    );

    if (distPx >= POND_CONFIG.pellets.flickMinDistancePx) {
      const durationSec = Math.max((performance.now() - this.pointerDownTime) / 1000, 0.035);
      const flickWorldDist = Math.hypot(
        endX - this.pointerStartWorldX,
        endZ - this.pointerStartWorldZ,
      );
      const releaseSpeedWorld = Math.max(
        this.pointerRecentSpeedWorld,
        flickWorldDist / durationSec,
      );

      this.flickFeed(
        this.pointerStartWorldX,
        this.pointerStartWorldZ,
        endX,
        endZ,
        releaseSpeedWorld,
      );
      this.triggerHaptic(12);
    } else {
      this.scatterAt(endX, endZ);
      this.triggerHaptic(8);
    }
  };

  /** Resize events can fire several times per frame (browser bars, rotation): apply once, next frame. */
  private readonly onResize = (): void => {
    this.resizePending = true;
  };

  private resizeKey(): string {
    return `${this.container.clientWidth}x${this.container.clientHeight}@${window.devicePixelRatio || 1}`;
  }

  private applyResize(): void {
    this.resizePending = false;
    const key = this.resizeKey();
    if (key === this.lastResizeKey) return;
    this.lastResizeKey = key;

    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.applyRenderSize(width, height);

    const boundsBefore = this.bounds;
    this.bounds = this.computePondBounds(width / height);
    [this.waterSpanX, this.waterSpanZ] = PondEngine.waterSpanFor(this.bounds);
    this.ripples.resize(this.renderer, this.waterSpanX, this.waterSpanZ);
    this.waterSurface.resize(this.waterSpanX, this.waterSpanZ);
    this.waterWaves.resize(this.waterSpanX, this.waterSpanZ);
    this.waterSurface.setUnderwaterTexture(this.underwaterTarget.texture);
    this.fountain.setUnderwaterTexture(this.underwaterTarget.texture);
    this.shoreIce.setUnderwaterTexture(this.underwaterTarget.texture);
    this.fountain.resize(this.bounds);
    this.habitat.resize(this.bounds, this.fountain.getState());
    this.koiSystem.resize(boundsBefore, this.bounds, this.fountain.getState());
    this.pondBed.resize(this.bounds.halfWidth, this.bounds.halfHeight, this.waterSpanX, this.waterSpanZ);
    this.shorelineBoulders.syncGeometry();
    this.shoreIce.sync(this.bounds, this.fountain.getState());
    this.winterFog.resize(this.bounds);
    this.foliage.resize(this.bounds, this.fountain.getState(), this.habitat.getShorelineColliders());
    this.weatherEffects.resize(this.waterSpanX, this.waterSpanZ);
    this.atmosphereDirty = true;
    this.resetFrameStats(performance.now());
  }

  /**
   * Sizes the canvas and every offscreen target at the current pixel ratio. The composer sizes
   * its passes (bloom included) at device pixels, so bloom looks the same before and after a
   * resize (it used to drop to CSS-pixel resolution after the first resize).
   */
  private applyRenderSize(width: number, height: number): void {
    const dpr = this.pixelRatio;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.underwaterTarget.setSize(
      Math.max(1, Math.floor(width * dpr)),
      Math.max(1, Math.floor(height * dpr)),
    );
    this.rainOnGlass.pixelRatio = dpr;
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);
    // Keep soft bloom halos at CSS resolution (4x fewer blur pixels at DPR 2.0).
    this.bloomPass.setSize(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
  }

  private readonly onVisibilityChange = (): void => {
    this.paused = document.hidden;
    if (this.paused) this.hand.letGo();
    // Silence the pond while the app is in the background (Android keeps Web Audio running).
    this.audio.setBackgrounded(document.hidden);
    if (!this.paused) {
      const now = performance.now();
      this.lastTimestamp = now;
      this.lastRafTime = now;
      this.resetFrameStats(now);
      // Read the clock at once: hours may have passed, and light and sounds must fit the new time.
      this.lastLiveClockCheck = -Infinity;
    }
  };

  private readonly onContextLost = (): void => {
    this.contextLost = true;
  };

  /**
   * Three.js has rebuilt its state and uploads every texture, buffer and shader again when next
   * drawn. That works because all their data is in ordinary memory (`createPaintedTexture()`);
   * what only ever existed on the GPU has to be put back here.
   */
  private readonly onContextRestored = (): void => {
    this.contextLost = false;
    this.ripples.clear(this.renderer);
    this.pondBed.markBakedDirty();
    const now = performance.now();
    this.lastTimestamp = now;
    this.lastRafTime = now;
    // The first frames are slow while everything is uploaded: that says nothing about the phone.
    this.slowWindows = 0;
    this.fastWindows = 0;
    if (this.pendingDropCheck) {
      this.pendingDropCheck = false;
      this.setPixelRatio(this.pixelRatioBeforeDrop);
    }
    this.adaptHoldUntil = Math.max(
      this.adaptHoldUntil,
      now + POND_CONFIG.performance.warmupSec * 1000,
    );
    this.resetFrameStats(now);
  };

  private bindEvents(): void {
    const canvas = this.renderer.domElement;
    // Three.js added its own listeners first, so it is ready again when these run.
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    canvas.addEventListener('pointerdown', this.onPointerDown, { passive: true });
    canvas.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('pointermove', this.onPointerMove, { passive: true });
    window.addEventListener('pointerup', this.onPointerUp, { passive: true });
    window.addEventListener('pointercancel', this.onPointerUp, { passive: true });
    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  private unbindEvents(): void {
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.onContextLost);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  // =========================================================================
  // Main Loop
  // =========================================================================
  private startLoop(): void {
    const start = performance.now();
    this.lastTimestamp = start;
    this.lastRafTime = start;
    this.resetFrameStats(start);
    const minFrameMs = 1000 / POND_CONFIG.performance.maxFrameRate;
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);
      if (this.paused || this.contextLost) return;

      // Frame cap: estimate the display refresh interval and render every Nth callback, with
      // N = floor(target interval / refresh interval + 0.1): 60 & 90 Hz render every frame,
      // 120 Hz -> 60 fps, 144 Hz -> 72 fps, 165 Hz -> 82 fps. A whole-frame divisor keeps
      // pacing even. When frames are already slow, the interval grows and N falls back to 1.
      const rafDelta = now - this.lastRafTime;
      this.lastRafTime = now;
      if (rafDelta > 0 && rafDelta < 50) {
        this.rafIntervalEma += (rafDelta - this.rafIntervalEma) * 0.1;
      }
      const divisor = Math.max(1, Math.floor(minFrameMs / this.rafIntervalEma + 0.1));
      if (++this.rafSkipCount < divisor) return;
      this.rafSkipCount = 0;

      if (this.resizePending) this.applyResize();

      const dt = THREE.MathUtils.clamp((now - this.lastTimestamp) / 1000, 0, 0.05);
      this.lastTimestamp = now;
      this.elapsedTime += dt;

      this.stepSimulation(dt);
      this.renderFrame();
      this.trackFramePacing(now);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private resetFrameStats(now: number): void {
    this.statsWindowStart = now;
    this.statsFrames = 0;
  }

  /**
   * Adaptive resolution. Measures the average rendered-frame interval over short windows; only
   * sustained slow frames lower the pixel ratio (one step at a time, with a floor), and a drop
   * that does not actually speed frames up (a browser power-saving frame cap) is undone.
   */
  private trackFramePacing(now: number): void {
    const perf = POND_CONFIG.performance;
    if (!perf.adaptiveResolution || this.maxPixelRatio <= this.minPixelRatio) return;
    if (this.elapsedTime < perf.warmupSec) {
      this.resetFrameStats(now);
      return;
    }
    this.statsFrames++;
    const windowMs = now - this.statsWindowStart;
    if (windowMs < perf.statsWindowSec * 1000) return;

    const avgMs = windowMs / Math.max(this.statsFrames, 1);
    this.resetFrameStats(now);
    const targetMs = 1000 / perf.maxFrameRate;

    if (this.pendingDropCheck) {
      this.pendingDropCheck = false;
      if (avgMs > this.avgFrameMsBeforeDrop * 0.9) {
        // Lower resolution didn't help: frames are capped elsewhere. Restore full quality.
        this.setPixelRatio(this.pixelRatioBeforeDrop);
        this.adaptHoldUntil = now + perf.ineffectiveHoldSec * 1000;
      } else {
        this.raiseHoldUntil = now + perf.raiseHoldSec * 1000;
      }
      return;
    }
    if (now < this.adaptHoldUntil) return;

    if (avgMs > targetMs * perf.slowFrameRatio) {
      this.fastWindows = 0;
      this.slowWindows++;
      if (this.slowWindows >= perf.slowWindowsToDrop && this.pixelRatio > this.minPixelRatio) {
        this.slowWindows = 0;
        this.pixelRatioBeforeDrop = this.pixelRatio;
        this.avgFrameMsBeforeDrop = avgMs;
        this.pendingDropCheck = true;
        this.setPixelRatio(Math.max(this.minPixelRatio, this.pixelRatio - perf.pixelRatioStep));
      }
    } else if (avgMs < targetMs * perf.fastFrameRatio) {
      this.slowWindows = 0;
      this.fastWindows++;
      if (
        this.fastWindows >= perf.fastWindowsToRaise &&
        this.pixelRatio < this.maxPixelRatio &&
        now >= this.raiseHoldUntil
      ) {
        this.fastWindows = 0;
        this.setPixelRatio(Math.min(this.maxPixelRatio, this.pixelRatio + perf.pixelRatioStep));
      }
    } else {
      this.slowWindows = 0;
      this.fastWindows = 0;
    }
  }

  private setPixelRatio(dpr: number): void {
    if (Math.abs(dpr - this.pixelRatio) < 1e-3) return;
    this.pixelRatio = dpr;
    this.applyRenderSize(
      Math.max(this.container.clientWidth, 1),
      Math.max(this.container.clientHeight, 1),
    );
    this.resetFrameStats(performance.now());
  }

  /** Largest supported MSAA sample count (≤ wanted) for a HalfFloat/UnsignedByte HDR target, or 0. */
  private static probeMsaaSamples(
    renderer: THREE.WebGLRenderer,
    type: THREE.TextureDataType,
    wanted: number,
  ): number {
    if (wanted <= 0 || !renderer.capabilities.isWebGL2) return 0;
    const samples = Math.min(wanted, renderer.capabilities.maxSamples);
    if (samples <= 0) return 0;
    const gl = renderer.getContext();
    const probe = new THREE.WebGLRenderTarget(4, 4, {
      type,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      samples,
    });
    const prev = renderer.getRenderTarget();
    let ok = false;
    try {
      renderer.setRenderTarget(probe);
      ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      while (gl.getError() !== gl.NO_ERROR) ok = false;
    } catch {
      ok = false;
    }
    renderer.setRenderTarget(prev);
    probe.dispose();
    return ok ? samples : 0;
  }

  private stepSimulation(dt: number): void {
    // A frame without time (two frames with one timestamp, or the clock just reset on returning to
    // the app) must not reach the pond: speeds are distances over time, and one 0 / 0 spreads from
    // animal to animal until all koi are gone for good.
    if (!(dt > 0)) return;

    // Periodically refresh real local clock when in Live time mode (every 15 seconds).
    if (this.envSettings.timeMode === 'live' && this.elapsedTime - this.lastLiveClockCheck >= 15) {
      this.lastLiveClockCheck = this.elapsedTime;
      this.refreshAtmosphere(false);
    }

    // 1. Step critically damped time & weather blender so every subsystem glides in lockstep.
    const atm = this.atmosphereBlender.step(
      dt,
      this.targetAtmosphereInputs,
      this.timeTransitionMode,
    );
    // Once a transition has settled the blended atmosphere is constant: skip re-applying it.
    if (this.atmosphereBlender.changed || this.atmosphereDirty) {
      this.atmosphereDirty = false;
      updateOverheadLight(this.overheadLight, atm);
      this.pondBed.applyMood(atm, 1);
      this.debrisPuffs.applyMood(atm);
      this.koiSystem.applyMood(atm);
      this.waterSurface.applyMood(atm, 1);
      this.shoreIce.applyMood(atm);
      this.snow.applyAtmosphere(atm);
      this.winterFog.applyAtmosphere(atm);
      this.fountain.applyMood(atm, 1);
      this.fountain.setWind(atm.windStrength, atm.windDirX, atm.windDirZ);
      this.foliage.applyMood(atm);
      this.foliage.setWind(atm.windStrength, atm.windDirX, atm.windDirZ);
      this.pellets.applyMood(atm);
      this.pellets.setWind(atm.windStrength, atm.windDirX, atm.windDirZ);
      this.weatherEffects.applyAtmosphere(atm, 1);
      this.fauna.applyMood(atm);
      this.rainOnGlass.applyAtmosphere(atm);
    }

    if (this.underwaterScene.background instanceof THREE.Color) {
      this.underwaterScene.background.setHex(atm.backgroundColor);
    }
    this.tmpColor.setHex(atm.ambientLightColor);
    this.surfaceAmbient.color.copy(this.tmpColor);
    this.surfaceAmbient.intensity = atm.ambientLightIntensity;

    this.tmpColor.setHex(atm.sunColor);
    this.surfaceSun.color.copy(this.tmpColor);
    this.tmpSunPos.set(...atm.sunDirection).normalize().multiplyScalar(10);
    this.surfaceSun.position.copy(this.tmpSunPos);

    // 1b. Update weather effects (3D falling raindrops, splash crowns, drifting mist, storm lightning).
    // Match the 9-point isotropic Laplacian wave speed (sqrt(0.3 * waveC2) texels per fixed step).
    this.waveSpeed =
      (Math.sqrt(0.3 * POND_CONFIG.ripple.waveC2) * this.ripples.texelWorldSize) /
      POND_CONFIG.ripple.fixedStep;

    this.weatherEffects.update(dt, this.elapsedTime, this.bounds, this.weatherCallbacks);

    const flash = this.weatherEffects.lightningFlash;
    this.surfaceSun.intensity = atm.sunLightIntensity + flash * 1.45;
    this.shorelineBoulders.syncLight(this.surfaceAmbient, this.surfaceSun);
    this.renderer.toneMappingExposure = atm.exposure;
    this.bloomPass.strength = atm.bloomStrength;
    // (It draws into half floats only.)
    this.bloomPass.enabled = !this.ripples.isEncoded && atm.bloomStrength > 0.005;

    this.surfaceLamp.color.copy(this.overheadLight.uLampColor.value);
    const { surfaceIntensity, nightSurfaceGain } = POND_CONFIG.overheadLight;
    this.surfaceLamp.intensity =
      atm.lampLevel * surfaceIntensity * THREE.MathUtils.lerp(1, nightSurfaceGain, atm.lampWarmth);

    // Bell crickets sing in the garden on dry, still autumn nights, and in no other season.
    this.audio.setNight(
      atm.nightFactor,
      atm.rainStrength + atm.snowStrength,
      atm.windStrength,
      atm.sakuraMix + atm.winterMix,
    );
    // The temple bell around sunrise and sunset, birds on dry days. They follow the time and weather
    // that hold now, not the glide of the light toward them, which can sweep through other hours.
    const target = this.targetAtmosphere;
    this.audio.updateGarden(
      target.solarHour,
      target.rainStrength + target.snowStrength,
      target.windStrength,
      target.mistStrength,
      target.sakuraMix,
      target.winterMix,
      target.winterFogStrength,
    );

    // Keep rain, breeze & mist Web Audio layers smoothly synchronized with the visual transition.
    if (
      this.elapsedTime - this.lastAudioSyncTime >= 0.1 &&
      (Math.abs(atm.rainStrength - this.lastAudioRain) > 0.004 ||
        Math.abs(atm.windStrength - this.lastAudioWind) > 0.004 ||
        Math.abs(atm.mistStrength - this.lastAudioMist) > 0.004 ||
        Math.abs(atm.winterMix - this.lastAudioWinter) > 0.004 ||
        Math.abs(atm.snowStrength - this.lastAudioSnow) > 0.004 ||
        Math.abs(atm.winterFogStrength - this.lastAudioFog) > 0.004)
    ) {
      this.lastAudioSyncTime = this.elapsedTime;
      this.lastAudioRain = atm.rainStrength;
      this.lastAudioWind = atm.windStrength;
      this.lastAudioMist = atm.mistStrength;
      this.lastAudioWinter = atm.winterMix;
      this.lastAudioSnow = atm.snowStrength;
      this.lastAudioFog = atm.winterFogStrength;
      this.audio.setWinter(atm.winterMix, atm.snowStrength, atm.winterFogStrength);
      this.audio.setWeather(atm.rainStrength, atm.windStrength, atm.mistStrength, 0.22);
    }
    if (
      this.elapsedTime - this.lastThemeSyncTime >= 0.2 &&
      atm.backgroundColor !== this.lastThemeHex
    ) {
      this.lastThemeSyncTime = this.elapsedTime;
      this.lastThemeHex = atm.backgroundColor;
      this.syncThemeColor(atm.backgroundColor);
    }

    // 2. Step corner Japanese fountain (pouring stream, droplets, continuous splash ripples & bubbles).
    const koiPositions = this.koiSystem.getActivePositions();

    this.fountain.update(dt, this.elapsedTime, this.fountainCallbacks);
    const fountainState = this.fountain.getState();

    // 3. Step pellets (3D ballistic arcs, impact-scaled ripples, wave coupling, fountain outflow & koi wake swirl).
    this.pellets.update(
      dt,
      this.elapsedTime,
      this.bounds,
      this.waveSpeed,
      koiPositions,
      this.foliage.getLilyPadColliders(),
      this.onPelletSplash,
      fountainState,
      this.habitat.getShorelineColliders(),
      this.shoreIce,
    );

    // 4. Step koi school AI, steering, fountain reactions, wakes, and surface gulps.
    this.koiSystem.setLightningFlash(flash);
    this.koiSystem.update(
      dt,
      this.elapsedTime,
      this.bounds,
      this.pellets.activePellets,
      this.consumePellet,
      this.onKoiRipple,
      this.onKoiGulp,
      fountainState,
      this.onForageNibble,
    );
    this.koiSystem.writePlantSpheres(this.pondBed.plants.koiSphereSlots);

    // 5. Step botanical surface foliage, bubbles, continuous wind/sky drift, GPU ripples, bed & water surface.
    const envSpeed = 0.0045 + atm.windStrength * 0.0085;
    this.envDriftOffset.x = (((this.envDriftOffset.x + atm.windDirX * envSpeed * dt) % 1) + 1) % 1;
    this.envDriftOffset.y = (((this.envDriftOffset.y + atm.windDirZ * envSpeed * dt) % 1) + 1) % 1;

    const cloudSpeed = (0.14 + atm.windStrength * 0.22) * 0.125;
    this.cloudDriftOffset.x =
      (((this.cloudDriftOffset.x + atm.windDirX * cloudSpeed * dt) % 1) + 1) % 1;
    this.cloudDriftOffset.y =
      (((this.cloudDriftOffset.y + atm.windDirZ * cloudSpeed * dt) % 1) + 1) % 1;

    this.waterWaves.update(dt, atm.windStrength, atm.windDirX, atm.windDirZ);

    this.fountain.setLightningFlash(flash);
    this.foliage.setLightningFlash(flash);
    this.pondBed.current.update(dt, this.bounds, this.foliage.restingLeafCount);
    this.foliage.update(dt, this.elapsedTime, this.bounds, koiPositions, fountainState);
    if (this.season === 'winter') {
      this.snow.update(dt, this.bounds);
      this.shorelineBoulders.setSnowDepth(this.snow.depth);
      this.foliage.setSnowDepth(this.snow.depth);
    }
    // Still drifts while it fades away after winter was left.
    this.winterFog.update(dt, this.bounds, fountainState);
    if (this.hand.onGlass) this.takeHandOutOfWater();
    this.feelHand(performance.now());
    this.fauna.update(dt, this.elapsedTime, this.bounds, fountainState);
    this.rainOnGlass.update(dt, this.bounds, atm, this.windAt, this.hand);
    this.bubbles.update(dt);
    this.ripples.update(this.renderer, dt);
    this.debrisPuffs.update(dt, this.pondBed.current);
    this.pondBed.update(
      this.elapsedTime,
      this.ripples.texture,
      this.waterWaves.rippleSlope,
      this.waterWaves.facetSlope,
      flash,
      dt,
    );
    this.waterSurface.update(this.elapsedTime, this.ripples.texture, flash);
  }

  // Simulation callbacks, created once (no per-frame closure allocation).
  private readonly windAt = (x: number, z: number): number => this.foliage.windAt(x, z);

  private readonly onRainImpact: RippleImpactHandler = (
    wx,
    wz,
    size,
    strength,
    isHeavy,
    durationScale = POND_CONFIG.weather.rainSplashDurationScale,
  ) => {
    this.injectWorldSplash(wx, wz, size, strength, { isAmbient: true, durationScale });
    if (isHeavy) {
      this.pellets.addSurfaceWave(wx, wz, strength * 1.15, this.waveSpeed);
      if (Math.random() < 0.22) {
        this.bubbles.spawnSplashMicro(wx, wz, 0.55);
      }
      if (Math.random() < 0.28) {
        this.foliage.applyTapImpulse(wx, wz, 0.14);
      }
    }
  };

  private readonly weatherCallbacks = {
    windAt: this.windAt,
    stoneAt: (x: number, z: number): number => Math.max(this.fauna.stoneAt(x, z), this.fountain.stoneAt(x, z)),
    onRainImpact: this.onRainImpact,
    catchRain: (wx: number, wz: number, energy: number): number | null => {
      const hitY = this.foliage.catchRain(wx, wz, energy);
      if (hitY !== null && energy > 0) {
        this.audio.playPadRaindrop(this.audioPanAt(wx, wz), energy);
      }
      return hitY;
    },
    onThunder: (intensity: number, delaySeconds: number): void => {
      this.audio.playThunder(intensity, delaySeconds);
    },
  };

  private readonly fountainCallbacks = {
    onSplashPulse: (wx: number, wz: number, size: number, strength: number, isDroplet: boolean): void => {
      // Spray droplets are tiny: a short single ring. The plunging stream keeps its full splash.
      this.injectWorldSplash(
        wx,
        wz,
        size,
        strength,
        isDroplet ? { durationScale: POND_CONFIG.fountain.dropletSplashDurationScale } : undefined,
      );
      if (!isDroplet) {
        this.pellets.addSurfaceWave(
          wx,
          wz,
          POND_CONFIG.fountain.surfaceWaveStrength * (strength / 0.12),
          this.waveSpeed,
        );
      }
    },
    onBubbleSpawn: (wx: number, wz: number, dirX: number, dirZ: number, intensity: number): void => {
      this.bubbles.spawnFountainBubble(wx, wz, dirX, dirZ, intensity);
    },
  };

  private readonly foliageEvents: PondFoliageEvents = {
    // A leaf weighs next to nothing: faint, short rings.
    onLeafSplash: (wx, wz, splash, wave) => {
      this.injectWorldSplash(wx, wz, splash.size, splash.strength, {
        durationScale: splash.durationScale,
      });
      if (wave > 0) this.pellets.addSurfaceWave(wx, wz, wave, this.waveSpeed);
      // A petal is too light to startle anyone.
      if (splash.strength >= POND_CONFIG.foliage.sunken.slipSplash.strength) this.fauna.onLeafDown(wx, wz);
    },
    onSilt: (wx, wy, wz, strength) => this.debrisPuffs.spawn('silt', wx, wy, wz, strength),
    onCanopyGust: (strength) => {
      const { sakuraMix, winterMix } = this.atmosphereBlender.current;
      this.audio.playLeafRustle(strength, sakuraMix, winterMix);
      this.snow.onGust(strength);
    },
  };

  /** A thick snowflake on the water: the faintest dent, gone at once. */
  private readonly onSnowDimple = (wx: number, wz: number): void => {
    const { size, strength, durationScale } = POND_CONFIG.winter.snowfall.dimple;
    this.injectWorldSplash(wx, wz, size, strength, { isAmbient: true, durationScale });
  };

  private readonly faunaEvents: PondFaunaEvents = {
    onSplash: (wx, wz, splash, wave, isAmbient) => {
      this.injectWorldSplash(wx, wz, splash.size, splash.strength, {
        isAmbient,
        durationScale: splash.durationScale,
      });
      if (wave > 0) this.pellets.addSurfaceWave(wx, wz, wave, this.waveSpeed);
    },
    onBubbles: (wx, wz, intensity) => this.bubbles.spawnSplashMicro(wx, wz, intensity),
    onPlop: (wx, wz, intensity) => {
      this.foliage.applyTapImpulse(wx, wz, 0.3 * intensity);
      this.audio.playPlop(this.audioPanAt(wx, wz), intensity);
    },
    onFrogCall: (wx, wz, voice, croaks) =>
      this.audio.playFrogCall(this.audioPanAt(wx, wz), voice, croaks),
    onSilt: (wx, wy, wz, strength) => this.debrisPuffs.spawn('silt', wx, wy, wz, strength),
    onBranchSnow: (at, push, count) => this.snow.shedSnowFromBranch(at, push, count),
  };

  private readonly onPelletSplash = (splash: {
    x: number;
    z: number;
    impactSpeed: number;
    isSkip: boolean;
  }): void => {
    const energy = THREE.MathUtils.clamp((splash.impactSpeed - 1.8) / 4.2, 0.25, 1.4);
    const pan = this.audioPanAt(splash.x, splash.z);

    if (splash.isSkip) {
      const sk = POND_CONFIG.ripple.pelletSkipSplash;
      this.injectWorldSplash(splash.x, splash.z, sk.size, sk.strength, {
        durationScale: sk.durationScale,
      });
      this.pellets.addSurfaceWave(splash.x, splash.z, sk.surfaceWave, this.waveSpeed);
      this.audio.playPelletSplash(pan, 0.58);
    } else {
      // A pellet weighs a fraction of a gram: one or two faint, fine, short-lived rings.
      const ps = POND_CONFIG.ripple.pelletSplash;
      this.injectWorldSplash(
        splash.x,
        splash.z,
        ps.size + energy * ps.sizePerEnergy,
        ps.strength + energy * ps.strengthPerEnergy,
        { durationScale: ps.durationScale },
      );
      this.pellets.addSurfaceWave(
        splash.x,
        splash.z,
        ps.surfaceWave + energy * ps.surfaceWavePerEnergy,
        this.waveSpeed,
      );
      this.foliage.applyTapImpulse(splash.x, splash.z, 0.25 + energy * 0.35);
      if (energy > 0.62) {
        this.bubbles.spawnSplashMicro(splash.x, splash.z, energy);
      }
      this.audio.playPelletSplash(pan, 0.72 + energy * 0.52);
      this.fauna.startle(splash.x, splash.z, 0.45 + energy * 0.35);
    }
  };

  private readonly consumePellet = (pelletId: number): void => {
    this.pellets.consume(pelletId);
  };

  /** A grazing koi tugs plant leaves and stirs up silt or algae flecks. */
  private readonly onForageNibble = (e: ForageNibbleEvent): void => {
    if (e.kind === 'plant') this.pondBed.plants.addNibble(e.x, e.y, e.z, e.strength);
    this.debrisPuffs.spawn(e.kind, e.x, e.y, e.z, e.strength);
    this.fauna.onForageNibble(e);
  };

  private readonly onKoiRipple = (wx: number, wz: number, radius: number, strength: number): void => {
    if (Math.abs(strength) >= 0.12) {
      // Gulps and tail flicks: a real splash with its own ring train.
      this.injectWorldSplash(wx, wz, radius / 0.02, Math.abs(strength));
      this.pellets.addSurfaceWave(wx, wz, Math.min(Math.abs(strength) * 2.1, 0.55), this.waveSpeed);
    } else {
      this.injectWorldRipple(wx, wz, radius, strength);
    }
  };

  private readonly onKoiGulp = (gulp: { x: number; z: number; intensity: number }): void => {
    this.bubbles.spawnGulpBurst(gulp.x, gulp.z, gulp.intensity);
    this.fauna.onKoiGulp(gulp.x, gulp.z);
    this.foliage.applyTapImpulse(gulp.x, gulp.z);
    this.pellets.addSurfaceWave(gulp.x, gulp.z, 0.68 * gulp.intensity, this.waveSpeed);
    const pan = this.audioPanAt(gulp.x, gulp.z);
    this.audio.playKoiGulp(pan, gulp.intensity);
  };

  private renderFrame(): void {
    this.fauna.renderPictures(this.renderer, this.camera);
    this.waterWaves.render(this.renderer);
    const { width, height } = this.underwaterTarget;
    this.rainRings.render(this.renderer, this.camera, this.bounds, width, height, this.weatherEffects.rainSize);
    this.pondBed.bakeIfNeeded(this.renderer);
    // Pass 1: Render linear HDR underwater pond bed, live ripple caustics, submerged lights, shadows, and koi.
    this.renderer.setRenderTarget(this.underwaterTarget);
    this.renderer.render(this.underwaterScene, this.camera);

    // Pass 2: Render surface scene -> selective HDR diamond-glitter & lamp-glow bloom -> ACES Filmic sRGB output
    // (through the wet window while it rains and until the glass has dried).
    this.rainOnGlass.enabled = this.rainOnGlass.wet;
    this.outputPass.enabled = !this.rainOnGlass.enabled;
    this.composer.render();
  }

  // =========================================================================
  // Environment, Time & Weather Helpers
  // =========================================================================

  private buildAtmosphereInputs(): AtmosphereInputs {
    const timeHours =
      this.envSettings.timeMode === 'live'
        ? getLocalDecimalHours()
        : this.envSettings.customTimeHours;
    return { timeHours, weather: this.envSettings.weather, season: this.season };
  }

  private refreshAtmosphere(notifyListeners: boolean): void {
    this.targetAtmosphereInputs = this.buildAtmosphereInputs();
    this.targetAtmosphere = evaluateAtmosphere(this.targetAtmosphereInputs);
    if (this.targetAtmosphere.thunderStrength < 0.25) {
      this.audio.cancelPendingThunder();
    }

    if (notifyListeners) {
      const snapshot = this.getEnvironmentState();
      for (const listener of this.envListeners) {
        listener(snapshot);
      }
    }
  }

  private syncThemeColor(backgroundHex: number): void {
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', `#${backgroundHex.toString(16).padStart(6, '0')}`);
    }
  }

  private loadEnvironmentSettings(): EnvironmentSettings {
    const defaults: EnvironmentSettings = {
      timeMode: 'live',
      customTimeHours: getLocalDecimalHours(),
      weather: 'clear',
      season: 'autumn',
    };
    try {
      // Left behind by versions that looked up the weather outside: it holds the user's city.
      localStorage.removeItem('koi-pond:weather-cache-v1');
      const raw = localStorage.getItem(ENV_STORAGE_KEY);
      if (!raw) return defaults;
      // Those versions kept the user's own choice of weather as `customWeather`.
      const parsed = JSON.parse(raw) as Partial<EnvironmentSettings> & {
        weatherMode?: string;
        customWeather?: string;
      };
      const weather =
        parsed.weather ?? (parsed.weatherMode === 'custom' ? parsed.customWeather : undefined);
      return {
        timeMode: parsed.timeMode === 'custom' ? 'custom' : 'live',
        customTimeHours:
          typeof parsed.customTimeHours === 'number' && Number.isFinite(parsed.customTimeHours)
            ? ((parsed.customTimeHours % 24) + 24) % 24
            : defaults.customTimeHours,
        weather: WEATHER_OPTIONS.find(({ id }) => id === weather)?.id ?? defaults.weather,
        // Saved before there were seasons: autumn.
        season: SEASON_OPTIONS.find(({ id }) => id === parsed.season)?.id ?? 'autumn',
      };
    } catch {
      return defaults;
    }
  }

  private loadPrefs(): PondPrefs {
    const { minCount, maxCount, defaultCount } = POND_CONFIG.koi;
    const prefs: PondPrefs = { muted: false, koiCount: defaultCount };
    try {
      const raw = localStorage.getItem(PREFS_STORAGE_KEY);
      if (!raw) return prefs;
      const parsed = JSON.parse(raw) as Partial<PondPrefs>;
      if (typeof parsed.muted === 'boolean') prefs.muted = parsed.muted;
      if (typeof parsed.koiCount === 'number' && Number.isFinite(parsed.koiCount)) {
        prefs.koiCount = Math.round(THREE.MathUtils.clamp(parsed.koiCount, minCount, maxCount));
      }
    } catch {
      // Ignore unreadable storage: defaults.
    }
    return prefs;
  }

  private savePrefs(): void {
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(this.prefs));
    } catch {
      // Ignore private-mode storage errors.
    }
  }

  private saveEnvironmentSettings(): void {
    try {
      localStorage.setItem(ENV_STORAGE_KEY, JSON.stringify(this.envSettings));
    } catch {
      // Ignore private-mode storage errors.
    }
  }
}
