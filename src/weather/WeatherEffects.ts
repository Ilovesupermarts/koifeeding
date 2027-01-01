import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, PondBounds } from '../types/pond';
import { OVERHEAD_LIGHT_GLSL, type OverheadLightUniforms } from '../utils/overheadLightGlsl';
import { FallingRain, type RainWorld } from './FallingRain';
import type { RainRings } from './RainRings';

export interface WeatherEffectCallbacks extends RainWorld {
  /** Fired when a thunderstorm lightning flash schedules a delayed distant thunder roll. */
  onThunder?: (intensity: number, delaySeconds: number) => void;
}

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
  ${OVERHEAD_LIGHT_GLSL}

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

    // White by day, dim indigo while the garden is lit up for the night.
    vec3 whiteness = mix(vec3(uSkyLight), vec3(0.16, 0.18, 0.34), uNight);
    vec3 mistColor = mix(uSkyColor * 0.88, vec3(0.84, 0.90, 0.92) * whiteness, 0.34);
    mistColor = mix(mistColor, mix(uSkyColor, vec3(0.72, 0.76, 0.80) * whiteness, 0.5), hazeAlpha / max(alpha, 0.001) * 0.6);
    mistColor += uSunColor * 0.08;

    // The overhead light glows softly in night mist, thin enough to leave the pond clear.
    mistColor += uLampColor * (uLampLevel * uNight * 0.12);

    mistColor += vec3(0.68, 0.82, 1.05) * uLightningFlash * 0.55;

    gl_FragColor = vec4(mistColor, clamp(alpha, 0.0, 0.5));
  }
`;

/**
 * Surface-layer atmospheric weather effects (Pass 2 `surfaceScene`):
 * - Falling rain, its splashes and the rings it calls for (`FallingRain`)
 * - Drifting low-lying garden mist / fog wisps (lit softly from above at night)
 * - Thunderstorm sheet-lightning flash envelope & delayed distant thunder trigger
 *
 * Snow and the haze of the winter garden have systems of their own (`SnowSystem`, `WinterFog`).
 */
export class WeatherEffects {
  public readonly group = new THREE.Group();

  private readonly rain: FallingRain;

  private readonly mistMesh: THREE.Mesh;
  private readonly mistMaterial: THREE.ShaderMaterial;

  private readonly tmpColor = new THREE.Color();

  private rainStrength = 0;
  private mistStrength = 0;
  private windStrength = 0.2;
  private windDirX = 0.7;
  private windDirZ = 0.7;
  private thunderStrength = 0;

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
    overheadLight: OverheadLightUniforms,
    noiseTexture: THREE.Texture,
    rainRings: RainRings,
  ) {
    this.rain = new FallingRain(atmosphere, overheadLight, rainRings);
    this.group.add(this.rain.group);

    // Soft drifting low-lying mist / fog layer skimming over the pond surface.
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
        ...overheadLight,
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

  /** How much larger rain is drawn on a wide screen. */
  public get rainSize(): number {
    return this.rain.size;
  }

  public resize(waterSpanX: number, waterSpanZ: number): void {
    this.mistMesh.geometry.dispose();
    const nextGeo = new THREE.PlaneGeometry(waterSpanX, waterSpanZ, 1, 1);
    nextGeo.rotateX(-Math.PI / 2);
    this.mistMesh.geometry = nextGeo;
  }

  public applyAtmosphere(atmosphere: AtmosphereState, lerpFactor = 1): void {
    this.rain.applyAtmosphere(atmosphere);
    this.rainStrength = THREE.MathUtils.lerp(this.rainStrength, atmosphere.rainStrength, lerpFactor);
    // In winter the mist is made of banks and rising steam (`WinterFog`), not of this veil.
    const veil = atmosphere.mistStrength * (1 - atmosphere.winterMix);
    this.mistStrength = THREE.MathUtils.lerp(this.mistStrength, veil, lerpFactor);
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
    (this.mistMaterial.uniforms.uSkyColor.value as THREE.Color).lerp(skyCol, lerpFactor);

    const sunCol = this.tmpColor.setHex(atmosphere.sunColor);
    (this.mistMaterial.uniforms.uSunColor.value as THREE.Color).lerp(sunCol, lerpFactor);

    const rainHaze = POND_CONFIG.weather.rainHazeMax * this.rainStrength * this.rainStrength;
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
    this.rain.lightning = this.currentLightningFlash;

    // 2. Falling rain and its splashes.
    this.rain.update(dt, bounds, callbacks);
  }

  public dispose(): void {
    this.rain.dispose();
    this.mistMesh.geometry.dispose();
    this.mistMaterial.dispose();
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
