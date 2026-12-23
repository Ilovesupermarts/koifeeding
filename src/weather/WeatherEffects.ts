import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, PondBounds } from '../types/pond';
import { NIGHT_LIGHTING_GLSL } from '../utils/nightLightingGlsl';
import { pondHalfWidthAtZ, pondZFromNorm } from '../utils/pondFrustum';

export interface WeatherEffectCallbacks {
  /**
   * Fired at the exact world (x, z) where a visible falling raindrop strikes y = 0.
   * `durationScale` is the splash ripple length for the current rain strength; `isHeavy`
   * marks a large storm drop whose side effects (pellet rocking, bubbles, leaf nudges) are
   * thinned so they stay at a steady rate however dense the rain is.
   */
  onRainImpact: (
    worldX: number,
    worldZ: number,
    size: number,
    strength: number,
    isHeavy: boolean,
    durationScale: number,
  ) => void;
  /**
   * Asked first for every drop: the height it strikes at if a lily pad or leaf catches it (no
   * `onRainImpact` then, the crown appears on the leaf), `null` over open water.
   */
  catchRain: (worldX: number, worldZ: number, energy: number) => number | null;
  /** Fired when a thunderstorm lightning flash schedules a delayed distant thunder roll. */
  onThunder?: (intensity: number, delaySeconds: number) => void;
}

interface Raindrop {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  length: number;
  radius: number;
  /** Normalized drop size energy (0.4..1.25) driving splash ripple size & strength. */
  energy: number;
}

interface SplashCrown {
  active: boolean;
  x: number;
  y: number;
  z: number;
  age: number;
  maxAge: number;
  maxRadius: number;
  rotation: number;
  intensity: number;
}

const RAINDROP_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const RAINDROP_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform vec3 uSkyColor;
  uniform vec3 uSunColor;
  uniform float uLightningFlash;
  ${NIGHT_LIGHTING_GLSL}
  uniform float uStreakOpacity;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    // Tapered raindrop streak: glossy beaded leading tip (vUv.y near 0) fading into a fine motion tail.
    float tipProfile = smoothstep(0.0, 0.16, vUv.y) * smoothstep(1.0, 0.08, vUv.y);
    float bead = exp(-pow((vUv.y - 0.14) * 6.5, 2.0));
    float radial = 1.0 - abs(vUv.x - 0.5) * 2.0;
    float core = smoothstep(0.0, 0.72, radial);

    // Gently fade drops in near the top of camera view so they appear naturally from above.
    float heightFade = smoothstep(6.2, 3.6, vWorldPos.y) * smoothstep(-0.08, 0.04, vWorldPos.y);

    vec3 dropColor = mix(uSkyColor * 0.92, vec3(0.92, 0.97, 1.0), 0.45 + bead * 0.35);
    dropColor += uSunColor * (0.18 + bead * 0.28);

    // Evening & night: falling drops catch the designed pond lighting as they near the lit water.
    if (uUnderwaterLightIntensity > 0.005) {
      float nearWater = smoothstep(2.6, 0.0, vWorldPos.y);
      float lampGlow = 0.0;
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec2 d = vWorldPos.xz - uUnderwaterLightPos[i].xz;
        lampGlow += 1.0 / (0.85 + dot(d, d) * 0.42);
      }
      dropColor += uUnderwaterLightColor * uUnderwaterLightIntensity * nearWater * (0.28 + lampGlow * 0.45 * 3.0 / float(NIGHT_LIGHT_COUNT));
    }

    dropColor += vec3(0.75, 0.86, 1.08) * uLightningFlash * 0.85;

    // Opacity grows with rain strength (uStreakOpacity): faint fine drizzle, bold storm streaks.
    float alpha = (tipProfile * 0.48 + bead * 0.44) * core * heightFade * uStreakOpacity;
    if (alpha < 0.015) discard;

    gl_FragColor = vec4(dropColor, clamp(alpha, 0.0, 0.9));
  }
`;

const CROWN_VERTEX = /* glsl */ `
  attribute float aCrownProgress;
  attribute float aCrownIntensity;

  varying vec2 vUv;
  varying float vProgress;
  varying float vIntensity;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vProgress = aCrownProgress;
    vIntensity = aCrownIntensity;
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const CROWN_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform vec3 uSkyColor;
  uniform vec3 uSunColor;
  uniform float uLightningFlash;
  ${NIGHT_LIGHTING_GLSL}

  varying vec2 vUv;
  varying float vProgress;
  varying float vIntensity;
  varying vec3 vWorldPos;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float angle = atan(p.y, p.x);
    // Tiny beaded liquid splash crown ring expanding swiftly after drop impact + central rebound pip.
    float ringPos = 0.22 + vProgress * 0.68;
    float ringWidth = mix(0.14, 0.055, vProgress);
    float beads = 0.78 + 0.22 * sin(angle * 7.0 + vProgress * 4.0);
    float ring = exp(-pow((r - ringPos) / ringWidth, 2.0)) * beads;
    float centerPip = exp(-r * r * 36.0) * smoothstep(0.55, 0.08, vProgress) * 0.65;

    float fade = smoothstep(0.0, 0.14, vProgress) * (1.0 - smoothstep(0.32, 1.0, vProgress));
    float alpha = (ring + centerPip) * fade * vIntensity * 0.62;
    if (alpha < 0.012) discard;

    vec3 col = mix(uSkyColor * 0.96, vec3(0.94, 0.98, 1.0), 0.50) + uSunColor * 0.16;
    if (uUnderwaterLightIntensity > 0.005) {
      float lamp = 0.0;
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec2 d = vWorldPos.xz - uUnderwaterLightPos[i].xz;
        lamp += 1.0 / (0.9 + dot(d, d) * 0.45);
      }
      col += uUnderwaterLightColor * uUnderwaterLightIntensity * (0.24 + lamp * 0.40 * 3.0 / float(NIGHT_LIGHT_COUNT));
    }
    col += vec3(0.75, 0.86, 1.08) * uLightningFlash * 0.75;

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.76));
  }
`;

const MIST_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const MIST_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform sampler2D uNoiseTex;
  uniform float uMistStrength;
  uniform float uRainHaze;
  uniform vec2 uMistOffset1;
  uniform vec2 uMistOffset2;
  uniform vec3 uSkyColor;
  uniform vec3 uSunColor;
  uniform float uLightningFlash;
  ${NIGHT_LIGHTING_GLSL}

  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    if (uMistStrength < 0.002 && uRainHaze < 0.002) discard;

    // Sample C2-smooth seamless periodic noise texture (hardware RepeatWrapping + LinearFilter)
    // so mist has zero cell-boundary cutoff lines on any mobile GPU (Adreno/Mali/Apple/etc.).
    // uMistOffset1/2 wrap modulo 1.0 with integer (-1.0) multipliers so tile wrapping is invisible.
    vec2 uv1 = vWorldPos.xz * 0.042 - uMistOffset1;
    vec2 uv2 = vWorldPos.xz * 0.068 - uMistOffset2 + vec2(0.37, -0.21);
    vec4 n1 = texture2D(uNoiseTex, uv1);
    vec4 n2 = texture2D(uNoiseTex, uv2);

    // Gentle liquid domain warp breaks up periodicity into natural drifting fog pockets.
    vec2 warp = (vec2(n1.a, n2.a) - 0.5) * 0.12;
    vec4 nw = texture2D(uNoiseTex, vWorldPos.xz * 0.058 - uMistOffset1 + warp + vec2(0.19, 0.63));

    float wisp1 = n1.r * 0.44 + n1.g * 0.30 + nw.g * 0.18 + nw.b * 0.08;
    float wisp2 = n2.r * 0.40 + n2.a * 0.32 + n2.g * 0.20 + n2.b * 0.08;
    float mistDensity = smoothstep(0.32, 0.78, wisp1 * 0.62 + wisp2 * 0.38);

    // Keep the center slightly airier so koi remain serenely visible through drifting fog pockets.
    vec2 centered = (vUv - 0.5) * 2.0;
    float edgeWrap = 0.55 + 0.45 * smoothstep(0.25, 1.15, length(centered));

    float mistAlpha = mistDensity * edgeWrap * uMistStrength * 0.38;

    // Rain curtain: a grey veil of falling rain over the whole pond, in broad sheets that sweep
    // across with the wind (3x the mist drift; integer multiplier keeps the wrap seamless).
    vec4 ns = texture2D(uNoiseTex, vWorldPos.xz * 0.03 - uMistOffset1 * 3.0 + vec2(0.53, 0.11));
    float sheet = smoothstep(0.25, 0.8, ns.r * 0.65 + ns.g * 0.35);
    float hazeAlpha = uRainHaze * (0.62 + 0.76 * sheet);

    float alpha = mistAlpha + hazeAlpha * (1.0 - mistAlpha);
    if (alpha < 0.002) discard;

    vec3 mistColor = mix(uSkyColor * 0.88, vec3(0.84, 0.90, 0.92), 0.34);
    mistColor = mix(mistColor, mix(uSkyColor, vec3(0.72, 0.76, 0.80), 0.5), hazeAlpha / max(alpha, 0.001) * 0.6);
    mistColor += uSunColor * 0.08;

    // The perimeter night lighting softly illuminates low-lying evening/night mist from below.
    if (uUnderwaterLightIntensity > 0.005) {
      float lamp = 0.0;
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec2 d = vWorldPos.xz - uUnderwaterLightPos[i].xz;
        lamp += 1.0 / (1.0 + dot(d, d) * 0.36);
      }
      mistColor += uUnderwaterLightColor * uUnderwaterLightIntensity * (0.18 + lamp * 0.34 * 3.0 / float(NIGHT_LIGHT_COUNT));
    }

    mistColor += vec3(0.68, 0.82, 1.05) * uLightningFlash * 0.55;

    gl_FragColor = vec4(mistColor, clamp(alpha, 0.0, 0.5));
  }
`;

/**
 * Surface-layer atmospheric weather effects (Pass 2 `surfaceScene`):
 * - 3D falling raindrop streaks oriented along gravity + wind, hitting y = 0 to trigger exact ripples
 * - Fleeting impact splash crowns on the water meniscus
 * - Drifting low-lying garden mist / fog wisps (lit from underneath at evening & night!)
 * - Thunderstorm sheet-lightning flash envelope & delayed distant thunder trigger
 *
 * Snow is intentionally excluded. All GPU meshes are pooled (`InstancedMesh`, `frustumCulled = false`)
 * with zero per-frame heap allocations.
 */
export class WeatherEffects {
  public readonly group = new THREE.Group();

  private readonly rainMesh: THREE.InstancedMesh;
  private readonly rainMaterial: THREE.ShaderMaterial;
  private readonly raindrops: Raindrop[] = [];

  private readonly crownMesh: THREE.InstancedMesh;
  private readonly crownMaterial: THREE.ShaderMaterial;
  private readonly crownProgress: Float32Array;
  private readonly crownIntensity: Float32Array;
  private readonly crownProgressAttr: THREE.InstancedBufferAttribute;
  private readonly crownIntensityAttr: THREE.InstancedBufferAttribute;
  private readonly crowns: SplashCrown[] = [];
  private nextCrownSlot = 0;

  private readonly mistMesh: THREE.Mesh;
  private readonly mistMaterial: THREE.ShaderMaterial;

  private readonly dummy = new THREE.Object3D();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpColor = new THREE.Color();

  private rainStrength = 0;
  private mistStrength = 0;
  private windStrength = 0.2;
  private windDirX = 0.7;
  private windDirZ = 0.7;
  private thunderStrength = 0;
  private spawnAccumulator = 0;

  // Thunderstorm double-flicker sheet lightning state.
  private nextLightningTimer = 4.5;
  private lightningPhase = -1;
  private lightningPeak = 0;
  private currentLightningFlash = 0;
  private wasStorming = false;

  constructor(
    waterSpanX: number,
    waterSpanZ: number,
    atmosphere: AtmosphereState,
    underwaterLightPositions: readonly THREE.Vector3[],
    noiseTexture: THREE.Texture,
  ) {
    const cfg = POND_CONFIG.weather;

    // 1. Falling 3D raindrop streaks (slim tapered cylinder viewed from camera down toward y = 0).
    const dropGeo = new THREE.CylinderGeometry(0.0022, 0.0072, 1.0, 5, 1, true);
    this.rainMaterial = new THREE.ShaderMaterial({
      vertexShader: RAINDROP_VERTEX,
      fragmentShader: RAINDROP_FRAGMENT,
      uniforms: {
        uSkyColor: { value: new THREE.Color(atmosphere.skyReflectColor) },
        uSunColor: { value: new THREE.Color(atmosphere.sunColor) },
        uLightningFlash: { value: 0.0 },
        uUnderwaterLightIntensity: { value: atmosphere.underwaterLightIntensity },
        uUnderwaterLightColor: { value: new THREE.Color(atmosphere.underwaterLightColor) },
        uUnderwaterLightPos: { value: underwaterLightPositions },
        uStreakOpacity: { value: cfg.rainStreakOpacityMin },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.rainMesh = new THREE.InstancedMesh(dropGeo, this.rainMaterial, cfg.maxRaindrops);
    this.rainMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rainMesh.count = 0;
    this.rainMesh.renderOrder = 20;
    this.rainMesh.frustumCulled = false;
    this.group.add(this.rainMesh);

    for (let i = 0; i < cfg.maxRaindrops; i++) {
      this.raindrops.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: -14,
        vz: 0,
        length: 0.42,
        radius: 1.0,
        energy: 0.6,
      });
    }

    // 2. Water-surface impact splash crowns right where each raindrop hits y = 0.
    const crownGeo = new THREE.PlaneGeometry(1, 1);
    crownGeo.rotateX(-Math.PI / 2);
    this.crownProgress = new Float32Array(cfg.maxSplashCrowns);
    this.crownIntensity = new Float32Array(cfg.maxSplashCrowns);
    this.crownProgressAttr = new THREE.InstancedBufferAttribute(this.crownProgress, 1);
    this.crownIntensityAttr = new THREE.InstancedBufferAttribute(this.crownIntensity, 1);
    this.crownProgressAttr.setUsage(THREE.DynamicDrawUsage);
    this.crownIntensityAttr.setUsage(THREE.DynamicDrawUsage);
    crownGeo.setAttribute('aCrownProgress', this.crownProgressAttr);
    crownGeo.setAttribute('aCrownIntensity', this.crownIntensityAttr);

    this.crownMaterial = new THREE.ShaderMaterial({
      vertexShader: CROWN_VERTEX,
      fragmentShader: CROWN_FRAGMENT,
      uniforms: {
        uSkyColor: { value: new THREE.Color(atmosphere.skyReflectColor) },
        uSunColor: { value: new THREE.Color(atmosphere.sunColor) },
        uLightningFlash: { value: 0.0 },
        uUnderwaterLightIntensity: { value: atmosphere.underwaterLightIntensity },
        uUnderwaterLightColor: { value: new THREE.Color(atmosphere.underwaterLightColor) },
        uUnderwaterLightPos: { value: underwaterLightPositions },
      },
      transparent: true,
      depthWrite: false,
    });

    this.crownMesh = new THREE.InstancedMesh(crownGeo, this.crownMaterial, cfg.maxSplashCrowns);
    this.crownMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.crownMesh.count = 0;
    this.crownMesh.renderOrder = 16;
    this.crownMesh.frustumCulled = false;
    this.group.add(this.crownMesh);

    for (let i = 0; i < cfg.maxSplashCrowns; i++) {
      this.crowns.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        age: 0,
        maxAge: 0.2,
        maxRadius: 0.12,
        rotation: 0,
        intensity: 0.5,
      });
    }

    // 3. Soft drifting low-lying mist / fog layer skimming over the pond surface.
    const mistGeo = new THREE.PlaneGeometry(waterSpanX, waterSpanZ, 1, 1);
    mistGeo.rotateX(-Math.PI / 2);
    this.mistMaterial = new THREE.ShaderMaterial({
      vertexShader: MIST_VERTEX,
      fragmentShader: MIST_FRAGMENT,
      uniforms: {
        uNoiseTex: { value: noiseTexture },
        uMistStrength: { value: atmosphere.mistStrength },
        uRainHaze: { value: 0.0 },
        uMistOffset1: { value: new THREE.Vector2() },
        uMistOffset2: { value: new THREE.Vector2() },
        uSkyColor: { value: new THREE.Color(atmosphere.skyReflectColor) },
        uSunColor: { value: new THREE.Color(atmosphere.sunColor) },
        uLightningFlash: { value: 0.0 },
        uUnderwaterLightIntensity: { value: atmosphere.underwaterLightIntensity },
        uUnderwaterLightColor: { value: new THREE.Color(atmosphere.underwaterLightColor) },
        uUnderwaterLightPos: { value: underwaterLightPositions },
      },
      transparent: true,
      depthWrite: false,
      // Between everything low over the pond and the camera: boulders and the fountain must not
      // stick out of the layer with a hard edge where they rise through its height.
      depthTest: false,
    });

    this.mistMesh = new THREE.Mesh(mistGeo, this.mistMaterial);
    this.mistMesh.position.y = 0.28;
    this.mistMesh.renderOrder = 19;
    this.mistMesh.visible = false;
    this.group.add(this.mistMesh);

    this.applyAtmosphere(atmosphere, 1);
  }

  /** Current instantaneous thunderstorm sheet-lightning intensity (0..1). */
  public get lightningFlash(): number {
    return this.currentLightningFlash;
  }

  public resize(waterSpanX: number, waterSpanZ: number): void {
    this.mistMesh.geometry.dispose();
    const nextGeo = new THREE.PlaneGeometry(waterSpanX, waterSpanZ, 1, 1);
    nextGeo.rotateX(-Math.PI / 2);
    this.mistMesh.geometry = nextGeo;
  }

  public applyAtmosphere(atmosphere: AtmosphereState, lerpFactor = 1): void {
    this.rainStrength = THREE.MathUtils.lerp(this.rainStrength, atmosphere.rainStrength, lerpFactor);
    this.mistStrength = THREE.MathUtils.lerp(this.mistStrength, atmosphere.mistStrength, lerpFactor);
    this.windStrength = THREE.MathUtils.lerp(this.windStrength, atmosphere.windStrength, lerpFactor);
    this.windDirX = THREE.MathUtils.lerp(this.windDirX, atmosphere.windDirX, lerpFactor);
    this.windDirZ = THREE.MathUtils.lerp(this.windDirZ, atmosphere.windDirZ, lerpFactor);
    const wLen = Math.hypot(this.windDirX, this.windDirZ) || 1;
    this.windDirX /= wLen;
    this.windDirZ /= wLen;
    this.thunderStrength = THREE.MathUtils.lerp(
      this.thunderStrength,
      atmosphere.thunderStrength,
      lerpFactor,
    );

    const skyCol = this.tmpColor.setHex(atmosphere.skyReflectColor);
    (this.rainMaterial.uniforms.uSkyColor.value as THREE.Color).lerp(skyCol, lerpFactor);
    (this.crownMaterial.uniforms.uSkyColor.value as THREE.Color).lerp(skyCol, lerpFactor);
    (this.mistMaterial.uniforms.uSkyColor.value as THREE.Color).lerp(skyCol, lerpFactor);

    const sunCol = this.tmpColor.setHex(atmosphere.sunColor);
    (this.rainMaterial.uniforms.uSunColor.value as THREE.Color).lerp(sunCol, lerpFactor);
    (this.crownMaterial.uniforms.uSunColor.value as THREE.Color).lerp(sunCol, lerpFactor);
    (this.mistMaterial.uniforms.uSunColor.value as THREE.Color).lerp(sunCol, lerpFactor);

    const underCol = this.tmpColor.setHex(atmosphere.underwaterLightColor);
    for (const mat of [this.rainMaterial, this.crownMaterial, this.mistMaterial]) {
      mat.uniforms.uUnderwaterLightIntensity.value = THREE.MathUtils.lerp(
        mat.uniforms.uUnderwaterLightIntensity.value as number,
        atmosphere.underwaterLightIntensity,
        lerpFactor,
      );
      (mat.uniforms.uUnderwaterLightColor.value as THREE.Color).lerp(underCol, lerpFactor);
    }

    const wcfg = POND_CONFIG.weather;
    this.rainMaterial.uniforms.uStreakOpacity.value = THREE.MathUtils.lerp(
      wcfg.rainStreakOpacityMin,
      wcfg.rainStreakOpacityMax,
      this.rainStrength,
    );
    const rainHaze = wcfg.rainHazeMax * this.rainStrength * this.rainStrength;
    this.mistMaterial.uniforms.uMistStrength.value = this.mistStrength;
    this.mistMaterial.uniforms.uRainHaze.value = rainHaze;
    this.mistMesh.visible = this.mistStrength > 0.002 || rainHaze > 0.002;
  }

  public update(
    deltaSeconds: number,
    _elapsedTime: number,
    bounds: PondBounds,
    callbacks: WeatherEffectCallbacks,
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    const cfg = POND_CONFIG.weather;

    // 1. Step thunderstorm sheet lightning envelope & smooth continuous mist drift.
    this.updateLightning(dt, callbacks.onThunder);

    const mistSpeed = (0.09 + this.windStrength * 0.24) * 0.125;
    const dx1 = this.windDirX * mistSpeed * dt;
    const dz1 = this.windDirZ * mistSpeed * dt;
    const off1 = this.mistMaterial.uniforms.uMistOffset1.value as THREE.Vector2;
    const off2 = this.mistMaterial.uniforms.uMistOffset2.value as THREE.Vector2;
    off1.x = (((off1.x + dx1) % 1) + 1) % 1;
    off1.y = (((off1.y + dz1) % 1) + 1) % 1;
    off2.x = (((off2.x + (-this.windDirZ * 0.0056 * dt + dx1 * 0.62)) % 1) + 1) % 1;
    off2.y = (((off2.y + (this.windDirX * 0.0056 * dt + dz1 * 0.62)) % 1) + 1) % 1;

    this.mistMaterial.uniforms.uLightningFlash.value = this.currentLightningFlash;
    this.rainMaterial.uniforms.uLightningFlash.value = this.currentLightningFlash;
    this.crownMaterial.uniforms.uLightningFlash.value = this.currentLightningFlash;

    // 2. Spawn falling 3D raindrops smoothly from 0 -> downpour with zero onset/offset jump.
    // Continuous curve (rainStrength²): drizzle ≈ 12/s -> rain ≈ 58/s -> heavy ≈ 111/s -> storm 150/s.
    const dropsPerSecond =
      cfg.rainDropsPerSecondMax * Math.pow(this.rainStrength, cfg.rainDropRateExponent);
    if (this.rainStrength > 0.004) {
      this.spawnAccumulator += dropsPerSecond * dt;

      let spawnedThisFrame = 0;
      while (this.spawnAccumulator >= 1 && spawnedThisFrame < cfg.rainMaxSpawnPerFrame) {
        this.spawnAccumulator -= 1;
        this.spawnRaindrop(bounds);
        spawnedThisFrame++;
      }
      if (this.spawnAccumulator > cfg.rainMaxSpawnPerFrame) {
        this.spawnAccumulator = cfg.rainMaxSpawnPerFrame;
      }
    } else {
      this.spawnAccumulator = 0;
    }
    // Large-drop side effects (pellet rocking, bubbles, leaf nudges) at a steady ~17/s at most.
    const heavyFxChance = Math.min(1, 40 / Math.max(dropsPerSecond, 1));
    const splashDurationScale = THREE.MathUtils.lerp(
      cfg.rainSplashDurationScale,
      cfg.rainSplashDurationScaleHeavy,
      THREE.MathUtils.smoothstep(this.rainStrength, 0.3, 1.0),
    );

    // 3. Integrate falling raindrops & detect water surface (y = 0) impacts.
    let activeRainCount = 0;
    for (let i = 0; i < this.raindrops.length; i++) {
      const d = this.raindrops[i];
      if (!d.active) continue;

      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;

      if (d.y <= 0) {
        d.active = false;
        // Fire visible splash crown and ripple right where the falling drop strikes the pond!
        if (
          Math.abs(d.x) <= pondHalfWidthAtZ(bounds, d.z) * 1.06 &&
          d.z >= bounds.topZ * 1.06 &&
          d.z <= bounds.bottomZ * 1.06
        ) {
          const rs = this.rainStrength;
          // Drizzle: tiny faint rings; Rain: small crisp rings; Heavy/Storm: larger, firmer rings.
          const splashSize = THREE.MathUtils.lerp(
            cfg.rainSplashSizeMin,
            cfg.rainSplashSizeMax,
            rs * 0.72 + d.energy * 0.28,
          );
          const splashStrength = THREE.MathUtils.lerp(
            cfg.rainSplashStrengthMin,
            cfg.rainSplashStrengthMax,
            rs * 0.70 + d.energy * 0.30,
          );
          const caughtAt = callbacks.catchRain(d.x, d.z, d.energy);
          if (caughtAt !== null) {
            this.spawnCrown(d.x, caughtAt, d.z, rs, d.energy * 0.6);
            continue;
          }
          const isHeavy = rs > 0.55 && d.energy > 0.72 && Math.random() < heavyFxChance;

          this.spawnCrown(d.x, 0.015, d.z, rs, d.energy);
          callbacks.onRainImpact(d.x, d.z, splashSize, splashStrength, isHeavy, splashDurationScale);
        }
        continue;
      }

      // Orient cylinder streak along the drop's 3D velocity vector (vertical fall + wind slant).
      this.tmpVel.set(-d.vx, -d.vy, -d.vz).normalize();
      this.tmpQuat.setFromUnitVectors(this.tmpUp, this.tmpVel);

      this.dummy.position.set(d.x, d.y + d.length * 0.5, d.z);
      this.dummy.quaternion.copy(this.tmpQuat);
      this.dummy.scale.set(d.radius, d.length, d.radius);
      this.dummy.updateMatrix();
      this.rainMesh.setMatrixAt(activeRainCount, this.dummy.matrix);
      activeRainCount++;
    }

    this.rainMesh.count = activeRainCount;
    if (activeRainCount > 0) {
      this.rainMesh.instanceMatrix.needsUpdate = true;
    }

    // 4. Integrate water-surface splash crowns.
    let activeCrownCount = 0;
    for (let i = 0; i < this.crowns.length; i++) {
      const c = this.crowns[i];
      if (!c.active) continue;

      c.age += dt;
      if (c.age >= c.maxAge) {
        c.active = false;
        continue;
      }

      const progress = c.age / c.maxAge;
      const radius = c.maxRadius * (0.45 + 0.55 * progress);

      this.dummy.position.set(c.x, c.y, c.z);
      this.dummy.rotation.set(0, c.rotation, 0);
      this.dummy.scale.set(radius * 2, 1, radius * 2);
      this.dummy.updateMatrix();

      this.crownMesh.setMatrixAt(activeCrownCount, this.dummy.matrix);
      this.crownProgress[activeCrownCount] = progress;
      this.crownIntensity[activeCrownCount] = c.intensity;
      activeCrownCount++;
    }

    this.crownMesh.count = activeCrownCount;
    if (activeCrownCount > 0) {
      this.crownMesh.instanceMatrix.needsUpdate = true;
      this.crownProgressAttr.needsUpdate = true;
      this.crownIntensityAttr.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.rainMesh.geometry.dispose();
    this.rainMaterial.dispose();
    this.crownMesh.geometry.dispose();
    this.crownMaterial.dispose();
    this.mistMesh.geometry.dispose();
    this.mistMaterial.dispose();
  }

  private spawnRaindrop(bounds: PondBounds): void {
    let slot: Raindrop | null = null;
    for (let i = 0; i < this.raindrops.length; i++) {
      if (!this.raindrops[i].active) {
        slot = this.raindrops[i];
        break;
      }
    }
    if (!slot) return;

    const cfg = POND_CONFIG.weather;
    const rs = this.rainStrength;
    const energy = 0.35 + Math.random() * 0.65;

    const fallSpeed =
      THREE.MathUtils.lerp(cfg.rainFallSpeedMin, cfg.rainFallSpeedMax, rs * 0.7 + energy * 0.3);
    const windDrift =
      (0.3 + this.windStrength * cfg.rainWindSlant) * (0.85 + Math.random() * 0.3);
    const vx = this.windDirX * windDrift;
    const vz = this.windDirZ * windDrift;

    // Pick landing target inside the visible pond and backtrack to spawn height so wind-slanted
    // drops still land cleanly across the whole pond!
    const targetZ = pondZFromNorm(bounds, (Math.random() * 2 - 1) * 1.04);
    const targetX = (Math.random() * 2 - 1) * pondHalfWidthAtZ(bounds, targetZ) * 1.04;
    const spawnY = cfg.rainSpawnHeight * (0.82 + Math.random() * 0.34);
    const flightTime = spawnY / fallSpeed;

    slot.active = true;
    slot.x = targetX - vx * flightTime;
    slot.y = spawnY;
    slot.z = targetZ - vz * flightTime;
    slot.vx = vx;
    slot.vy = -fallSpeed;
    slot.vz = vz;
    slot.length = THREE.MathUtils.lerp(
      cfg.rainStreakLengthMin,
      cfg.rainStreakLengthMax,
      rs * 0.75 + energy * 0.25,
    );
    slot.radius = THREE.MathUtils.lerp(
      cfg.rainStreakWidthMin,
      cfg.rainStreakWidthMax,
      rs * 0.65 + energy * 0.35,
    );
    slot.energy = energy;
  }

  private spawnCrown(x: number, y: number, z: number, rainStrength: number, energy: number): void {
    const c = this.crowns[this.nextCrownSlot];
    this.nextCrownSlot = (this.nextCrownSlot + 1) % this.crowns.length;

    c.active = true;
    c.x = x;
    c.y = y;
    c.z = z;
    c.age = 0;
    const cfg = POND_CONFIG.weather;
    const k = rainStrength * 0.65 + energy * 0.35;
    c.maxAge = THREE.MathUtils.lerp(cfg.rainCrownLifeMin, cfg.rainCrownLifeMax, k);
    c.maxRadius = THREE.MathUtils.lerp(cfg.rainCrownRadiusMin, cfg.rainCrownRadiusMax, k);
    c.rotation = Math.random() * Math.PI * 2;
    c.intensity = THREE.MathUtils.lerp(cfg.rainCrownIntensityMin, cfg.rainCrownIntensityMax, k);
  }

  private updateLightning(
    dt: number,
    onThunder?: (intensity: number, delaySeconds: number) => void,
  ): void {
    if (this.thunderStrength < 0.25) {
      this.wasStorming = false;
      this.currentLightningFlash = Math.max(0, this.currentLightningFlash - dt * 5.0);
      this.lightningPhase = -1;
      return;
    }

    if (!this.wasStorming) {
      this.wasStorming = true;
      // Wait for storm clouds and rain to build before the first distant sheet flash.
      this.nextLightningTimer = 2.2 + Math.random() * 2.4;
    }

    if (this.lightningPhase >= 0) {
      this.lightningPhase += dt;
      // Realistic natural double-flicker sheet lightning pulse (~0.42 s total).
      const p = this.lightningPhase;
      const pulse1 = Math.exp(-Math.pow((p - 0.035) / 0.032, 2));
      const pulse2 = 0.78 * Math.exp(-Math.pow((p - 0.16) / 0.055, 2));
      const tail = 0.25 * Math.exp(-Math.max(0, p - 0.16) * 5.2) * (p > 0.16 ? 1 : 0);
      this.currentLightningFlash = Math.min(1.0, (pulse1 + pulse2 + tail) * this.lightningPeak);
      if (p > 0.62) {
        this.lightningPhase = -1;
        this.currentLightningFlash = 0;
      }
      return;
    }

    this.nextLightningTimer -= dt;
    if (this.nextLightningTimer <= 0) {
      const cfg = POND_CONFIG.weather;
      this.lightningPhase = 0;
      this.lightningPeak = (0.62 + Math.random() * 0.42) * this.thunderStrength;
      this.nextLightningTimer = THREE.MathUtils.lerp(
        cfg.lightningIntervalMin,
        cfg.lightningIntervalMax,
        Math.random(),
      );
      onThunder?.(this.lightningPeak, 0.9 + Math.random() * 1.4);
    }
  }
}
