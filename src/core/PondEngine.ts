import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { PondAudio } from '../audio/PondAudio';
import { POND_CONFIG } from '../config/pondConfig';
import { BubbleSystem } from '../effects/BubbleSystem';
import { PondFoliage } from '../foliage/PondFoliage';
import { PelletSystem } from '../food/PelletSystem';
import { JapaneseFountain } from '../fountain/JapaneseFountain';
import { KoiSystem } from '../koi/KoiSystem';
import { PondBed } from '../pond/PondBed';
import type {
  AtmosphereState,
  EnvironmentSettings,
  LiveLocationWeather,
  MoodId,
  PondBounds,
  WeatherCondition,
} from '../types/pond';
import { createSeamlessNoiseTexture } from '../utils/noiseTexture';
import { RippleSimulation } from '../water/RippleSimulation';
import { WaterSurface } from '../water/WaterSurface';
import {
  AtmosphereBlender,
  evaluateAtmosphere,
  moodIdToEnvironment,
  type AtmosphereInputs,
  type TimeTransitionMode,
} from '../weather/PondAtmosphere';
import { WeatherEffects } from '../weather/WeatherEffects';
import { getLocalDecimalHours, WeatherService } from '../weather/WeatherService';

const ENV_STORAGE_KEY = 'koi-pond:environment-v1';

export interface PondEnvironmentSnapshot {
  readonly settings: EnvironmentSettings;
  readonly live: LiveLocationWeather;
  readonly atmosphere: AtmosphereState;
}

export interface PondEngineCallbacks {
  onFirstInteract?: () => void;
}

/**
 * Top-level Three.js orchestrator for the meditative top-down koi pond PWA.
 *
 * Rendering pipeline (Linear HDR 2-pass + selective glitter & underwater-lamp bloom):
 * 1. `underwaterScene` -> offscreen HDR `underwaterTarget`
 *    (PondBed + live ripple caustics + submerged evening/night pond uplights + submerged boulders +
 *     fountain footings/shadows + foliage shadows + koi + koi shadows)
 * 2. `surfaceScene` -> HDR `EffectComposer` (`RenderPass` -> `UnrealBloomPass` -> `OutputPass`)
 *    (WaterSurface refracting `underwaterTarget` with `RippleSimulation` + time/weather glare +
 *     underwater lamp up-glow + floating Pellets + Lily Pads & Autumn Leaves + Japanese bamboo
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

  private readonly underwaterAmbient: THREE.AmbientLight;
  private readonly underwaterSun: THREE.DirectionalLight;
  private readonly surfaceAmbient: THREE.AmbientLight;
  private readonly surfaceSun: THREE.DirectionalLight;
  /** Shared world-space coordinates for the 3 submerged evening/night pond uplights. */
  private readonly underwaterLightPositions: THREE.Vector3[];
  /** Warm upward-bounce point lights illuminating above-water foliage, stones, and bamboo at night. */
  private readonly surfaceUpLights: THREE.PointLight[] = [];
  /** Warm submerged point lights illuminating underwater perimeter boulders & stone footings. */
  private readonly underwaterPointLights: THREE.PointLight[] = [];

  private readonly ripples: RippleSimulation;
  private readonly noiseTexture: THREE.DataTexture;
  private readonly pondBed: PondBed;
  private readonly koiSystem: KoiSystem;
  private readonly waterSurface: WaterSurface;
  private readonly pellets: PelletSystem;
  private readonly foliage: PondFoliage;
  private readonly fountain: JapaneseFountain;
  private readonly bubbles: BubbleSystem;
  private readonly weatherEffects: WeatherEffects;
  private readonly weatherService: WeatherService;
  private readonly unsubscribeWeather: () => void;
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
  private readonly waveAdvectOffset = new THREE.Vector2();
  private wavePhase = 0;

  private bounds: PondBounds;
  private waterSpanX: number;
  private waterSpanZ: number;
  private envSettings: EnvironmentSettings;
  private liveWeather: LiveLocationWeather;
  private targetAtmosphereInputs: AtmosphereInputs;
  private targetAtmosphere: AtmosphereState;
  private readonly atmosphereBlender: AtmosphereBlender;
  private timeTransitionMode: TimeTransitionMode = 'preset';
  private lastLiveClockCheck = 0;
  private lastAudioSyncTime = -1;
  private lastAudioRain = -1;
  private lastAudioWind = -1;
  private lastThemeSyncTime = -1;
  private lastThemeHex = -1;
  private readonly envListeners = new Set<(snapshot: PondEnvironmentSnapshot) => void>();

  private rafId = 0;
  private lastTimestamp = 0;
  private elapsedTime = 0;
  private paused = false;
  private hasInteracted = false;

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
  private readonly callbacks: PondEngineCallbacks;

  constructor(container: HTMLElement, callbacks: PondEngineCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.weatherService = new WeatherService();
    this.liveWeather = this.weatherService.current;
    this.envSettings = this.loadEnvironmentSettings();
    this.targetAtmosphereInputs = this.buildAtmosphereInputs();
    this.targetAtmosphere = evaluateAtmosphere(this.targetAtmosphereInputs);
    this.atmosphereBlender = new AtmosphereBlender(this.targetAtmosphereInputs);

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, POND_CONFIG.maxPixelRatio));
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this.targetAtmosphere.exposure;

    const canvas = this.renderer.domElement;
    canvas.className = 'pond-canvas';
    container.appendChild(canvas);

    // Top-down camera with subtle natural FOV for organic depth parallax.
    this.camera = new THREE.PerspectiveCamera(
      POND_CONFIG.cameraFov,
      width / height,
      0.5,
      40,
    );
    this.camera.position.set(0, POND_CONFIG.cameraHeight, 0);
    this.camera.lookAt(0, 0, 0);

    this.bounds = this.computePondBounds(width / height);
    // Slight overscan on the water plane so refraction UV shifts never reveal border edges.
    this.waterSpanX = this.bounds.halfWidth * 2.15;
    this.waterSpanZ = this.bounds.halfHeight * 2.15;

    // Shared 3 submerged evening/night pond uplight coordinates.
    this.underwaterLightPositions = POND_CONFIG.weather.underwaterLightAnchors.map(
      () => new THREE.Vector3(),
    );
    this.syncUnderwaterLightPositions();

    // Initialize ripple solver first so we know whether HalfFloat FBOs are supported on this GPU.
    this.ripples = new RippleSimulation(this.renderer, this.waterSpanX, this.waterSpanZ);
    const supportsHalfFloat = !this.ripples.isEncoded;
    const hdrType = supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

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
    });

    // Lighting for underwater boulders & surface botanical props.
    this.underwaterAmbient = new THREE.AmbientLight(
      this.targetAtmosphere.ambientLightColor,
      this.targetAtmosphere.ambientLightIntensity * 0.92,
    );
    this.underwaterSun = new THREE.DirectionalLight(
      this.targetAtmosphere.sunColor,
      this.targetAtmosphere.sunLightIntensity * 0.84,
    );
    this.underwaterSun.position.set(...this.targetAtmosphere.sunDirection).multiplyScalar(10);
    this.underwaterScene.add(this.underwaterAmbient, this.underwaterSun);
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

    // Evening/night warm upward illumination lights from under the water onto foliage, stones & bamboo.
    for (let i = 0; i < this.underwaterLightPositions.length; i++) {
      const pos = this.underwaterLightPositions[i];
      const upLight = new THREE.PointLight(
        this.targetAtmosphere.underwaterLightColor,
        this.targetAtmosphere.underwaterLightIntensity * 2.1,
        8.5,
        1.4,
      );
      upLight.position.set(pos.x, 0.55, pos.z);
      this.surfaceScene.add(upLight);
      this.surfaceUpLights.push(upLight);

      const subLight = new THREE.PointLight(
        this.targetAtmosphere.underwaterLightColor,
        this.targetAtmosphere.underwaterLightIntensity * 2.8,
        7.5,
        1.5,
      );
      subLight.position.set(pos.x, -POND_CONFIG.bedDepth + 0.5, pos.z);
      this.underwaterScene.add(subLight);
      this.underwaterPointLights.push(subLight);
    }

    // Shared 256x256 seamless periodic noise texture (eliminates mobile GPU GLSL hash FMA cutoff seams).
    this.noiseTexture = createSeamlessNoiseTexture();

    // Subsystems
    this.pondBed = new PondBed(
      this.bounds.halfWidth,
      this.bounds.halfHeight,
      this.waterSpanX,
      this.waterSpanZ,
      this.ripples.texture,
      this.ripples.texelSize,
      this.ripples.isEncoded,
      this.targetAtmosphere,
      this.underwaterLightPositions,
      this.noiseTexture,
      this.cloudDriftOffset,
    );
    this.koiSystem = new KoiSystem(
      this.bounds,
      this.targetAtmosphere,
      POND_CONFIG.koi.defaultCount,
      this.underwaterLightPositions,
    );
    this.foliage = new PondFoliage(this.bounds, this.targetAtmosphere);
    this.fountain = new JapaneseFountain(this.bounds, this.targetAtmosphere, this.noiseTexture);
    this.pellets = new PelletSystem(this.targetAtmosphere);
    this.bubbles = new BubbleSystem();
    this.weatherEffects = new WeatherEffects(
      this.waterSpanX,
      this.waterSpanZ,
      this.targetAtmosphere,
      this.underwaterLightPositions,
      this.noiseTexture,
    );
    this.audio = new PondAudio();

    this.waterSurface = new WaterSurface(
      this.waterSpanX,
      this.waterSpanZ,
      this.underwaterTarget.texture,
      this.ripples.texture,
      this.ripples.texelSize,
      this.ripples.isEncoded,
      this.targetAtmosphere,
      this.underwaterLightPositions,
      this.noiseTexture,
      this.cloudDriftOffset,
      this.envDriftOffset,
      this.waveAdvectOffset,
    );

    // Apply initial continuous atmosphere immediately (zero startup flash).
    this.pondBed.applyMood(this.targetAtmosphere, 1);
    this.koiSystem.applyMood(this.targetAtmosphere, 1);
    this.waterSurface.applyMood(this.targetAtmosphere, 1);
    this.fountain.applyMood(this.targetAtmosphere, 1);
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
    this.audio.setWeather(this.targetAtmosphere.rainStrength, this.targetAtmosphere.windStrength);
    this.syncThemeColor(this.targetAtmosphere.backgroundColor);

    // Compose Underwater Scene (Pass 1)
    this.underwaterScene.add(this.pondBed.group);
    this.underwaterScene.add(this.fountain.underwaterGroup);
    this.underwaterScene.add(this.foliage.shadowGroup);
    this.underwaterScene.add(this.koiSystem.group);

    // Compose Surface Scene (Pass 2)
    this.surfaceScene.add(this.waterSurface.mesh);
    this.surfaceScene.add(this.pellets.shadowMesh);
    this.surfaceScene.add(this.foliage.surfaceGroup);
    this.surfaceScene.add(this.fountain.surfaceGroup);
    this.surfaceScene.add(this.pellets.mesh);
    this.surfaceScene.add(this.bubbles.mesh);
    this.surfaceScene.add(this.weatherEffects.group);

    // Post-processing pipeline: linear HDR render -> selective diamond-glitter & lamp-glow bloom -> ACES Filmic sRGB output.
    const composerTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
      type: hdrType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
    });
    this.composer = new EffectComposer(this.renderer, composerTarget);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);

    const renderPass = new RenderPass(this.surfaceScene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      this.targetAtmosphere.bloomStrength,
      0.52,
      supportsHalfFloat ? 1.04 : 0.88,
    );
    this.outputPass = new OutputPass();

    this.composer.addPass(renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    this.unsubscribeWeather = this.weatherService.subscribe((live) => {
      this.liveWeather = live;
      this.timeTransitionMode = 'preset';
      this.refreshAtmosphere(true);
    });
    this.weatherService.start();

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

  /** Returns the current live location/weather, user settings, and evaluated pond atmosphere. */
  public getEnvironmentState(): PondEnvironmentSnapshot {
    return {
      settings: this.envSettings,
      live: this.liveWeather,
      atmosphere: this.targetAtmosphere,
    };
  }

  /** Subscribes to live location/weather or user time/weather setting changes. */
  public onEnvironmentChange(listener: (snapshot: PondEnvironmentSnapshot) => void): () => void {
    this.envListeners.add(listener);
    listener(this.getEnvironmentState());
    return () => {
      this.envListeners.delete(listener);
    };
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

  /** Switches weather between live local weather and custom condition. */
  public setWeatherMode(mode: 'live' | 'custom'): void {
    this.envSettings = {
      ...this.envSettings,
      weatherMode: mode,
      customWeather:
        mode === 'custom' && this.envSettings.weatherMode === 'live'
          ? this.liveWeather.weather
          : this.envSettings.customWeather,
    };
    this.saveEnvironmentSettings();
    this.refreshAtmosphere(true);
  }

  /** Sets a custom weather condition and switches weather to custom mode. */
  public setCustomWeather(weather: WeatherCondition): void {
    this.envSettings = {
      ...this.envSettings,
      weatherMode: 'custom',
      customWeather: weather,
    };
    this.saveEnvironmentSettings();
    this.refreshAtmosphere(true);
  }

  /** Resets both timing and weather to track the user's live local time & weather. */
  public resetToLive(): void {
    this.timeTransitionMode = 'preset';
    this.envSettings = {
      ...this.envSettings,
      timeMode: 'live',
      weatherMode: 'live',
    };
    this.saveEnvironmentSettings();
    this.refreshAtmosphere(true);
    void this.weatherService.refresh(true);
  }

  /** Requests a fresh geolocation & live weather lookup. */
  public refreshLocation(): Promise<LiveLocationWeather> {
    return this.weatherService.refresh(true);
  }

  /** Legacy helper: smoothly transitions the pond to a curated lighting mood preset. */
  public setMood(moodId: MoodId): void {
    const mapped = moodIdToEnvironment(moodId);
    this.timeTransitionMode = 'preset';
    this.envSettings = {
      timeMode: 'custom',
      customTimeHours: mapped.timeHours,
      weatherMode: 'custom',
      customWeather: mapped.weather,
    };
    this.saveEnvironmentSettings();
    this.refreshAtmosphere(true);
  }

  /** Adjusts active koi count (clamped to calm meditative 6–10 range). */
  public setKoiCount(count: number): void {
    this.koiSystem.setCount(count);
  }

  /** Toggles soundscape mute state and returns the new muted status. */
  public toggleMute(): boolean {
    return this.audio.toggleMute();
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
    this.unsubscribeWeather();
    this.weatherService.dispose();
    this.envListeners.clear();
    this.ripples.dispose();
    this.noiseTexture.dispose();
    this.pondBed.dispose();
    this.koiSystem.dispose();
    this.waterSurface.dispose();
    this.pellets.dispose();
    this.foliage.dispose();
    this.fountain.dispose();
    this.bubbles.dispose();
    this.weatherEffects.dispose();
    this.audio.dispose();
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.composer.dispose();
    this.underwaterTarget.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // =========================================================================
  // Coordinate & Event Handling
  // =========================================================================
  private computePondBounds(aspect: number): PondBounds {
    const vFovRad = THREE.MathUtils.degToRad(POND_CONFIG.cameraFov);
    const halfHeight = Math.tan(vFovRad * 0.5) * POND_CONFIG.cameraHeight;
    const halfWidth = halfHeight * aspect;
    return {
      halfWidth,
      halfHeight,
      bedDepth: POND_CONFIG.bedDepth,
    };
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

    this.pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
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
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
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

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;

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

  private readonly onResize = (): void => {
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    const dpr = Math.min(window.devicePixelRatio || 1, POND_CONFIG.maxPixelRatio);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);

    this.underwaterTarget.setSize(
      Math.max(1, Math.floor(width * dpr)),
      Math.max(1, Math.floor(height * dpr)),
    );
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);

    this.bounds = this.computePondBounds(width / height);
    this.waterSpanX = this.bounds.halfWidth * 2.15;
    this.waterSpanZ = this.bounds.halfHeight * 2.15;
    this.syncUnderwaterLightPositions();
    this.ripples.resize(this.renderer, this.waterSpanX, this.waterSpanZ);
    this.waterSurface.resize(this.waterSpanX, this.waterSpanZ);
    this.waterSurface.setUnderwaterTexture(this.underwaterTarget.texture);
    this.pondBed.resize(this.bounds.halfWidth, this.bounds.halfHeight, this.waterSpanX, this.waterSpanZ);
    this.fountain.resize(this.bounds);
    this.weatherEffects.resize(this.waterSpanX, this.waterSpanZ);
  };

  private readonly onVisibilityChange = (): void => {
    this.paused = document.hidden;
    if (!this.paused) {
      this.lastTimestamp = performance.now();
    }
  };

  private bindEvents(): void {
    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onPointerDown, { passive: true });
    window.addEventListener('pointermove', this.onPointerMove, { passive: true });
    window.addEventListener('pointerup', this.onPointerUp, { passive: true });
    window.addEventListener('pointercancel', this.onPointerUp, { passive: true });
    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  private unbindEvents(): void {
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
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
    this.lastTimestamp = performance.now();
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);
      if (this.paused) return;

      const dt = Math.min((now - this.lastTimestamp) / 1000, 0.05);
      this.lastTimestamp = now;
      this.elapsedTime += dt;

      this.stepSimulation(dt);
      this.renderFrame();
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stepSimulation(dt: number): void {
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
    this.pondBed.applyMood(atm, 1);
    this.koiSystem.applyMood(atm, 1);
    this.waterSurface.applyMood(atm, 1);
    this.fountain.applyMood(atm, 1);
    this.foliage.applyMood(atm);
    this.foliage.setWind(atm.windStrength, atm.windDirX, atm.windDirZ);
    this.pellets.applyMood(atm);
    this.pellets.setWind(atm.windStrength, atm.windDirX, atm.windDirZ);
    this.weatherEffects.applyAtmosphere(atm, 1);

    if (this.underwaterScene.background instanceof THREE.Color) {
      this.underwaterScene.background.setHex(atm.backgroundColor);
    }
    this.tmpColor.setHex(atm.ambientLightColor);
    this.underwaterAmbient.color.copy(this.tmpColor);
    this.surfaceAmbient.color.copy(this.tmpColor);
    this.underwaterAmbient.intensity = atm.ambientLightIntensity * 0.92;
    this.surfaceAmbient.intensity = atm.ambientLightIntensity;

    this.tmpColor.setHex(atm.sunColor);
    this.underwaterSun.color.copy(this.tmpColor);
    this.surfaceSun.color.copy(this.tmpColor);
    this.tmpSunPos.set(...atm.sunDirection).normalize().multiplyScalar(10);
    this.underwaterSun.position.copy(this.tmpSunPos);
    this.surfaceSun.position.copy(this.tmpSunPos);

    // 1b. Update weather effects (3D falling raindrops, splash crowns, drifting mist, storm lightning).
    // Match the 9-point isotropic Laplacian wave speed (sqrt(0.3 * waveC2) texels per fixed step).
    const waveSpeed =
      (Math.sqrt(0.3 * POND_CONFIG.ripple.waveC2) * this.ripples.texelWorldSize) /
      POND_CONFIG.ripple.fixedStep;

    this.weatherEffects.update(dt, this.elapsedTime, this.bounds, {
      onRainImpact: (wx, wz, size, strength, isHeavy) => {
        this.injectWorldSplash(wx, wz, size, strength, {
          isAmbient: true,
          durationScale: POND_CONFIG.weather.rainSplashDurationScale,
        });
        if (isHeavy) {
          this.pellets.addSurfaceWave(wx, wz, strength * 1.15, waveSpeed);
          if (Math.random() < 0.22) {
            this.bubbles.spawnSplashMicro(wx, wz, 0.55);
          }
          if (Math.random() < 0.28) {
            this.foliage.applyTapImpulse(wx, wz, 0.14);
          }
        }
      },
      onThunder: (intensity, delaySeconds) => {
        this.audio.playThunder(intensity, delaySeconds);
      },
    });

    const flash = this.weatherEffects.lightningFlash;
    this.underwaterSun.intensity = atm.sunLightIntensity * 0.84;
    this.surfaceSun.intensity = atm.sunLightIntensity + flash * 1.45;
    this.renderer.toneMappingExposure = atm.exposure;
    this.bloomPass.strength = atm.bloomStrength;

    // Warm upward underwater pond lamps gently illuminate above-water foliage & stones at evening/night!
    this.tmpColor.setHex(atm.underwaterLightColor);
    const targetUpIntensity = atm.underwaterLightIntensity * 2.35;
    const targetSubIntensity = atm.underwaterLightIntensity * 3.0;
    for (let i = 0; i < this.surfaceUpLights.length; i++) {
      // Gentle living shimmer from ripples above each submerged lamp.
      const shimmer = 0.92 + 0.08 * Math.sin(this.elapsedTime * 2.1 + i * 2.4);
      const up = this.surfaceUpLights[i];
      up.color.copy(this.tmpColor);
      up.intensity = targetUpIntensity * shimmer;

      const sub = this.underwaterPointLights[i];
      sub.color.copy(this.tmpColor);
      sub.intensity = targetSubIntensity * shimmer;
    }

    // Keep rain & breeze Web Audio layers smoothly synchronized with the visual transition.
    if (
      this.elapsedTime - this.lastAudioSyncTime >= 0.1 &&
      (Math.abs(atm.rainStrength - this.lastAudioRain) > 0.004 ||
        Math.abs(atm.windStrength - this.lastAudioWind) > 0.004)
    ) {
      this.lastAudioSyncTime = this.elapsedTime;
      this.lastAudioRain = atm.rainStrength;
      this.lastAudioWind = atm.windStrength;
      this.audio.setWeather(atm.rainStrength, atm.windStrength, 0.22);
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

    this.fountain.update(dt, this.elapsedTime, {
      onSplashPulse: (wx, wz, size, strength, isDroplet) => {
        this.injectWorldSplash(wx, wz, size, strength);
        if (!isDroplet) {
          this.pellets.addSurfaceWave(
            wx,
            wz,
            POND_CONFIG.fountain.surfaceWaveStrength * (strength / 0.12),
            waveSpeed,
          );
        }
      },
      onBubbleSpawn: (wx, wz, dirX, dirZ, intensity) => {
        this.bubbles.spawnFountainBubble(wx, wz, dirX, dirZ, intensity);
      },
    });
    const fountainState = this.fountain.getState();

    // 3. Step pellets (3D ballistic arcs, impact-scaled ripples, wave coupling, fountain outflow & koi wake swirl).
    this.pellets.update(
      dt,
      this.elapsedTime,
      this.bounds,
      waveSpeed,
      koiPositions,
      this.foliage.getLilyPadColliders(),
      (splash) => {
        const energy = THREE.MathUtils.clamp((splash.impactSpeed - 1.8) / 4.2, 0.25, 1.4);
        const pan = THREE.MathUtils.clamp(
          splash.x / Math.max(this.bounds.halfWidth, 1),
          -0.85,
          0.85,
        );

        if (splash.isSkip) {
          this.injectWorldSplash(splash.x, splash.z, 0.7, 0.17);
          this.pellets.addSurfaceWave(splash.x, splash.z, 0.28, waveSpeed);
          this.audio.playPelletSplash(pan, 0.58);
        } else {
          const ps = POND_CONFIG.ripple.pelletSplash;
          this.injectWorldSplash(
            splash.x,
            splash.z,
            ps.size + energy * ps.sizePerEnergy,
            ps.strength + energy * ps.strengthPerEnergy,
          );
          this.pellets.addSurfaceWave(
            splash.x,
            splash.z,
            ps.surfaceWave + energy * ps.surfaceWavePerEnergy,
            waveSpeed,
          );
          this.foliage.applyTapImpulse(splash.x, splash.z, 0.25 + energy * 0.35);
          if (energy > 0.62) {
            this.bubbles.spawnSplashMicro(splash.x, splash.z, energy);
          }
          this.audio.playPelletSplash(pan, 0.72 + energy * 0.52);
        }
      },
      fountainState,
    );

    // 4. Step koi school AI, steering, fountain reactions, wakes, and surface gulps.
    this.koiSystem.setLightningFlash(flash);
    this.koiSystem.update(
      dt,
      this.elapsedTime,
      this.bounds,
      this.pellets.activePellets,
      (pelletId) => this.pellets.consume(pelletId),
      (wx, wz, radius, strength) => {
        if (Math.abs(strength) >= 0.12) {
          // Gulps and tail flicks: a real splash with its own ring train.
          this.injectWorldSplash(wx, wz, radius / 0.02, Math.abs(strength));
          this.pellets.addSurfaceWave(wx, wz, Math.min(Math.abs(strength) * 2.1, 0.55), waveSpeed);
        } else {
          this.injectWorldRipple(wx, wz, radius, strength);
        }
      },
      (gulp) => {
        this.bubbles.spawnGulpBurst(gulp.x, gulp.z, gulp.intensity);
        this.foliage.applyTapImpulse(gulp.x, gulp.z);
        this.pellets.addSurfaceWave(gulp.x, gulp.z, 0.68 * gulp.intensity, waveSpeed);
        const pan = THREE.MathUtils.clamp(gulp.x / Math.max(this.bounds.halfWidth, 1), -0.85, 0.85);
        this.audio.playKoiGulp(pan, gulp.intensity);
      },
      fountainState,
    );

    // 5. Step botanical surface foliage, bubbles, continuous wind/sky drift, GPU ripples, bed & water surface.
    const envSpeed = 0.0045 + atm.windStrength * 0.0085;
    this.envDriftOffset.x = (((this.envDriftOffset.x + atm.windDirX * envSpeed * dt) % 1) + 1) % 1;
    this.envDriftOffset.y = (((this.envDriftOffset.y + atm.windDirZ * envSpeed * dt) % 1) + 1) % 1;

    const cloudSpeed = (0.14 + atm.windStrength * 0.22) * 0.125;
    this.cloudDriftOffset.x =
      (((this.cloudDriftOffset.x + atm.windDirX * cloudSpeed * dt) % 1) + 1) % 1;
    this.cloudDriftOffset.y =
      (((this.cloudDriftOffset.y + atm.windDirZ * cloudSpeed * dt) % 1) + 1) % 1;

    const waveAdvectSpeed = 0.18 + atm.windStrength * 0.45;
    this.waveAdvectOffset.x += atm.windDirX * waveAdvectSpeed * dt;
    this.waveAdvectOffset.y += atm.windDirZ * waveAdvectSpeed * dt;
    this.wavePhase += (0.85 + atm.windStrength * 0.95) * dt;

    this.fountain.setLightningFlash(flash);
    this.foliage.update(dt, this.elapsedTime, this.bounds, koiPositions, fountainState);
    this.bubbles.update(dt);
    this.ripples.update(this.renderer, dt);
    this.pondBed.update(this.elapsedTime, this.ripples.texture, flash);
    this.waterSurface.update(this.elapsedTime, this.ripples.texture, flash, this.wavePhase);
  }

  private renderFrame(): void {
    // Pass 1: Render linear HDR underwater pond bed, live ripple caustics, submerged lights, shadows, and koi.
    this.renderer.setRenderTarget(this.underwaterTarget);
    this.renderer.render(this.underwaterScene, this.camera);

    // Pass 2: Render surface scene -> selective HDR diamond-glitter & lamp-glow bloom -> ACES Filmic sRGB output.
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
    const weather =
      this.envSettings.weatherMode === 'live'
        ? this.liveWeather.weather
        : this.envSettings.customWeather;

    return {
      timeHours,
      weather,
      sunriseHour: this.liveWeather.sunriseHour,
      sunsetHour: this.liveWeather.sunsetHour,
      liveWindSpeedKmh:
        this.envSettings.weatherMode === 'live' ? this.liveWeather.windSpeedKmh : undefined,
      windDirectionDeg: this.liveWeather.windDirectionDeg,
    };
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

  private syncUnderwaterLightPositions(): void {
    const anchors = POND_CONFIG.weather.underwaterLightAnchors;
    const lampY = -this.bounds.bedDepth + 0.35;
    for (let i = 0; i < anchors.length; i++) {
      const [ax, az] = anchors[i];
      const wx = ax * this.bounds.halfWidth;
      const wz = az * this.bounds.halfHeight;
      this.underwaterLightPositions[i].set(wx, lampY, wz);
      if (this.surfaceUpLights[i]) {
        this.surfaceUpLights[i].position.set(wx, 0.55, wz);
      }
      if (this.underwaterPointLights[i]) {
        this.underwaterPointLights[i].position.set(wx, -this.bounds.bedDepth + 0.5, wz);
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
      weatherMode: 'live',
      customWeather: 'clear',
    };
    try {
      const raw = localStorage.getItem(ENV_STORAGE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw) as Partial<EnvironmentSettings>;
      return {
        timeMode: parsed.timeMode === 'custom' ? 'custom' : 'live',
        customTimeHours:
          typeof parsed.customTimeHours === 'number' && Number.isFinite(parsed.customTimeHours)
            ? ((parsed.customTimeHours % 24) + 24) % 24
            : defaults.customTimeHours,
        weatherMode: parsed.weatherMode === 'custom' ? 'custom' : 'live',
        customWeather: parsed.customWeather ?? defaults.customWeather,
      };
    } catch {
      return defaults;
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
