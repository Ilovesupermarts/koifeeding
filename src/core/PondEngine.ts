import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { PondAudio } from '../audio/PondAudio';
import { MOOD_PRESETS, POND_CONFIG } from '../config/pondConfig';
import { BubbleSystem } from '../effects/BubbleSystem';
import { PondFoliage } from '../foliage/PondFoliage';
import { PelletSystem } from '../food/PelletSystem';
import { JapaneseFountain } from '../fountain/JapaneseFountain';
import { KoiSystem } from '../koi/KoiSystem';
import { PondBed } from '../pond/PondBed';
import type { MoodId, MoodPreset, PondBounds } from '../types/pond';
import { RippleSimulation } from '../water/RippleSimulation';
import { WaterSurface } from '../water/WaterSurface';

export interface PondEngineCallbacks {
  onFirstInteract?: () => void;
}

/**
 * Top-level Three.js orchestrator for the meditative top-down koi pond PWA.
 *
 * Rendering pipeline (Linear HDR 2-pass + selective glitter bloom):
 * 1. `underwaterScene` -> offscreen HDR `underwaterTarget`
 *    (PondBed + live ripple caustics + submerged boulders + fountain footings/shadows + foliage shadows + koi + koi shadows)
 * 2. `surfaceScene` -> HDR `EffectComposer` (`RenderPass` -> `UnrealBloomPass` -> `OutputPass`)
 *    (WaterSurface refracting `underwaterTarget` with `RippleSimulation` + HDR diamond glitter +
 *     floating Pellets + Lily Pads & Autumn Leaves + Japanese bamboo fountain + surface Bubbles, tone-mapped via ACES Filmic)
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

  private readonly ripples: RippleSimulation;
  private readonly pondBed: PondBed;
  private readonly koiSystem: KoiSystem;
  private readonly waterSurface: WaterSurface;
  private readonly pellets: PelletSystem;
  private readonly foliage: PondFoliage;
  private readonly fountain: JapaneseFountain;
  private readonly bubbles: BubbleSystem;
  private readonly audio: PondAudio;

  private readonly raycaster = new THREE.Raycaster();
  private readonly waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly pointerNdc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();

  private bounds: PondBounds;
  private waterSpanX: number;
  private waterSpanZ: number;
  private activeMoodId: MoodId = 'morning';
  private targetMood: MoodPreset = MOOD_PRESETS.morning;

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
    this.renderer.toneMappingExposure = this.targetMood.exposure;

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
    this.underwaterAmbient = new THREE.AmbientLight(0xb2dcd8, 0.88);
    this.underwaterSun = new THREE.DirectionalLight(this.targetMood.sunColor, 1.15);
    this.underwaterSun.position.set(...this.targetMood.sunDirection).multiplyScalar(10);
    this.underwaterScene.add(this.underwaterAmbient, this.underwaterSun);
    this.underwaterScene.background = new THREE.Color(this.targetMood.backgroundColor);

    this.surfaceAmbient = new THREE.AmbientLight(0xd6ecec, 0.96);
    this.surfaceSun = new THREE.DirectionalLight(this.targetMood.sunColor, 1.38);
    this.surfaceSun.position.set(...this.targetMood.sunDirection).multiplyScalar(10);
    this.surfaceScene.add(this.surfaceAmbient, this.surfaceSun);

    // Subsystems
    this.pondBed = new PondBed(
      this.bounds.halfWidth,
      this.bounds.halfHeight,
      this.waterSpanX,
      this.waterSpanZ,
      this.ripples.texture,
      this.ripples.texelSize,
      this.ripples.isEncoded,
      this.targetMood,
    );
    this.koiSystem = new KoiSystem(this.bounds, this.targetMood, POND_CONFIG.koi.defaultCount);
    this.foliage = new PondFoliage(this.bounds, this.targetMood);
    this.fountain = new JapaneseFountain(this.bounds, this.targetMood);
    this.pellets = new PelletSystem(this.targetMood);
    this.bubbles = new BubbleSystem();
    this.audio = new PondAudio();

    this.waterSurface = new WaterSurface(
      this.waterSpanX,
      this.waterSpanZ,
      this.underwaterTarget.texture,
      this.ripples.texture,
      this.ripples.texelSize,
      this.ripples.isEncoded,
      this.targetMood,
    );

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

    // Post-processing pipeline: linear HDR render -> selective diamond-glitter bloom -> ACES Filmic sRGB output.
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
      0.38 * this.targetMood.glitterStrength,
      0.50,
      supportsHalfFloat ? 1.06 : 0.90,
    );
    this.outputPass = new OutputPass();

    this.composer.addPass(renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    this.bindEvents();
    this.startLoop();
  }

  public get mood(): MoodId {
    return this.activeMoodId;
  }

  public get koiCount(): number {
    return this.koiSystem.count;
  }

  public get isMuted(): boolean {
    return this.audio.isMuted;
  }

  /** Smoothly transitions the pond atmosphere to a new lighting mood preset. */
  public setMood(moodId: MoodId): void {
    this.activeMoodId = moodId;
    this.targetMood = MOOD_PRESETS[moodId];
    this.foliage.applyMood(this.targetMood);
    this.pellets.applyMood(this.targetMood);

    // Sync browser / PWA status bar theme color.
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute(
        'content',
        `#${this.targetMood.backgroundColor.toString(16).padStart(6, '0')}`,
      );
    }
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
    this.ripples.dispose();
    this.pondBed.dispose();
    this.koiSystem.dispose();
    this.waterSurface.dispose();
    this.pellets.dispose();
    this.foliage.dispose();
    this.fountain.dispose();
    this.bubbles.dispose();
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
  private injectWorldSplash(worldX: number, worldZ: number, size: number, strength: number): void {
    const { u, v } = this.worldToRippleUv(worldX, worldZ);
    this.ripples.addSplash(u, v, size, strength);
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
    this.ripples.resize(this.renderer, this.waterSpanX, this.waterSpanZ);
    this.waterSurface.resize(this.waterSpanX, this.waterSpanZ);
    this.waterSurface.setUnderwaterTexture(this.underwaterTarget.texture);
    this.pondBed.resize(this.bounds.halfWidth, this.bounds.halfHeight, this.waterSpanX, this.waterSpanZ);
    this.fountain.resize(this.bounds);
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
    // 1. Smoothly interpolate mood uniforms, tone-mapping exposure, bloom, and lights.
    const moodLerp = Math.min(1, dt * 2.4);
    this.pondBed.applyMood(this.targetMood, moodLerp);
    this.koiSystem.applyMood(this.targetMood, moodLerp);
    this.waterSurface.applyMood(this.targetMood, moodLerp);
    this.fountain.applyMood(this.targetMood, moodLerp);

    const targetBg = new THREE.Color(this.targetMood.backgroundColor);
    if (this.underwaterScene.background instanceof THREE.Color) {
      this.underwaterScene.background.lerp(targetBg, moodLerp);
    }
    const targetSunCol = new THREE.Color(this.targetMood.sunColor);
    this.underwaterSun.color.lerp(targetSunCol, moodLerp);
    this.surfaceSun.color.lerp(targetSunCol, moodLerp);
    this.surfaceSun.intensity = THREE.MathUtils.lerp(
      this.surfaceSun.intensity,
      1.38 * this.targetMood.exposure,
      moodLerp,
    );
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(
      this.renderer.toneMappingExposure,
      this.targetMood.exposure,
      moodLerp,
    );
    this.bloomPass.strength = THREE.MathUtils.lerp(
      this.bloomPass.strength,
      0.38 * this.targetMood.glitterStrength,
      moodLerp,
    );

    // 2. Step corner Japanese fountain (pouring stream, droplets, continuous splash ripples & bubbles).
    const koiPositions = this.koiSystem.getActivePositions();
    // Match the 9-point isotropic Laplacian wave speed (sqrt(0.3 * waveC2) texels per fixed step).
    const waveSpeed =
      (Math.sqrt(0.3 * POND_CONFIG.ripple.waveC2) * this.ripples.texelWorldSize) /
      POND_CONFIG.ripple.fixedStep;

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

    // 5. Step botanical surface foliage, bubbles, GPU ripple solver, live bed caustics, and water surface.
    this.foliage.update(dt, this.elapsedTime, this.bounds, koiPositions, fountainState);
    this.bubbles.update(dt);
    this.ripples.update(this.renderer, dt);
    this.pondBed.update(this.elapsedTime, this.ripples.texture);
    this.waterSurface.update(this.elapsedTime, this.ripples.texture);
  }

  private renderFrame(): void {
    // Pass 1: Render linear HDR underwater pond bed, live ripple caustics, shadows, and koi.
    this.renderer.setRenderTarget(this.underwaterTarget);
    this.renderer.render(this.underwaterScene, this.camera);

    // Pass 2: Render surface scene -> selective HDR diamond-glitter bloom -> ACES Filmic sRGB output.
    this.composer.render();
  }
}
