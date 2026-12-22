import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { FountainDisturbance, MoodPreset, PondBounds } from '../types/pond';

export interface FountainSplashCallbacks {
  /** Primary stream plunge or satellite droplet splash into RippleSimulation + PelletSystem. */
  onSplashPulse: (
    worldX: number,
    worldZ: number,
    size: number,
    strength: number,
    isDroplet: boolean,
  ) => void;
  /** Spawns a fine aerated micro-bubble drifting away from the plunge zone. */
  onBubbleSpawn: (worldX: number, worldZ: number, dirX: number, dirZ: number, intensity: number) => void;
}

interface SplashDroplet {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  scale: number;
  life: number;
  maxLife: number;
  rippleEligible: boolean;
}

const STREAM_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uFlowIntensity;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vUv = uv;
    vec3 pos = position;

    // Subtle traveling Plateau-Rayleigh surface ripples & natural flow wobble along the falling column.
    float fallMask = smoothstep(0.08, 0.35, uv.y);
    float wave1 = sin(uv.y * 24.0 - uTime * 21.0 + uv.x * 6.28318) * 0.0024;
    float wave2 = sin(uv.y * 41.0 - uTime * 31.0 - uv.x * 12.56636) * 0.0014;
    float radialPulse = (wave1 + wave2) * fallMask * uFlowIntensity;
    pos += normal * radialPulse;

    // Gentle organic sway near the bottom impact as the stream breaks into aerated water.
    float sway = sin(uTime * 11.5 - uv.y * 9.0) * 0.0055 * smoothstep(0.45, 1.0, uv.y);
    pos.x += sway;

    vec4 worldPos = modelMatrix * vec4(pos, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const STREAM_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform sampler2D uNoiseTex;
  uniform float uTime;
  uniform float uFlowIntensity;
  uniform float uGlitterStrength;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uSkyReflectColor;
  uniform vec3 uWaterShallowColor;
  uniform vec3 uWaterDeepColor;
  uniform float uUnderwaterLightIntensity;
  uniform vec3 uUnderwaterLightColor;
  uniform float uLightningFlash;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  const float PI = 3.14159265359;

  float ggx(float ndoth, float roughness) {
    float a = roughness * roughness;
    float a2 = a * a;
    float denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    return a2 / max(PI * denom * denom, 0.0001);
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    // Rapid longitudinal water-streak advection matching falling gravity acceleration.
    float flowCoord = vUv.y * 0.28 - uTime * (0.31 * uFlowIntensity);
    float fastCoord = vUv.y * 0.27 - uTime * (0.245 * uFlowIntensity);

    float streak1 = texture2D(uNoiseTex, vec2(vUv.x * 0.68, flowCoord)).g;
    float streak2 = texture2D(uNoiseTex, vec2(vUv.x * 0.70 + 0.23, fastCoord)).b;
    float filaments = smoothstep(0.42, 0.86, streak1 * 0.58 + streak2 * 0.42);

    // Perturb surface normal with fine downward-racing ripples for shimmering liquid speculars.
    float dFlow = (streak2 - 0.5) * 0.42 + sin(vUv.y * 34.0 - uTime * 26.0 + vUv.x * 12.566) * 0.14;
    vec3 microN = normalize(N + vec3(dFlow * 0.35, dFlow * 0.25, -dFlow * 0.35));

    float ndotv = clamp(dot(microN, V), 0.0, 1.0);
    // Physical water Schlick Fresnel (IOR = 1.333 -> F0 = 0.0204).
    float fresnel = 0.0204 + 0.9796 * pow(1.0 - ndotv, 4.2);

    // Crystal-clear translucent spring water core: let the pond show softly through the middle
    // while Fresnel grazing rims, animated liquid filaments, and the plunging tip gleam brightly.
    float impactFoam = smoothstep(0.76, 1.0, vUv.y);
    vec3 waterCore = mix(uWaterDeepColor, uWaterShallowColor, 0.72) * 0.95;
    vec3 skyGlass = mix(uSkyReflectColor, vec3(0.95, 0.99, 1.0), 0.22) * 0.85;
    vec3 aeratedTint = mix(uSkyReflectColor, uSunColor, 0.35) * 0.96;

    // Fresnel glass edges + delicate internal rushing streaks (never a flat opaque white bar).
    float glassRim = pow(1.0 - ndotv, 2.35);
    float streakRibbon = filaments * (0.28 + glassRim * 0.42 + impactFoam * 0.45);
    vec3 baseColor = mix(waterCore, skyGlass, clamp(0.16 + fresnel * 0.78, 0.0, 0.86));
    baseColor = mix(baseColor, aeratedTint, clamp(streakRibbon + impactFoam * 0.42, 0.0, 0.82));

    // Evening/night: the fountain-side wall fixture lights the plunging water column.
    float lowerGlow = smoothstep(0.20, 1.0, vUv.y);
    vec3 upLampGlow = uUnderwaterLightColor * uUnderwaterLightIntensity * (0.16 + lowerGlow * 0.48 + filaments * 0.22);

    // Matching GGX liquid specular + delicate HDR sunlight glints along the curved water column.
    vec3 H = normalize(L + V);
    float ndoth = max(dot(microN, H), 0.0);
    float ribbonSpec = ggx(ndoth, 0.070) * 0.055;
    float glintSpike = ggx(ndoth, 0.024) * 0.022 * (0.35 + filaments * 0.95) * uGlitterStrength;
    vec3 specular = mix(uSunColor, vec3(1.0, 0.99, 0.96), 0.32) * min(2.4, ribbonSpec + glintSpike);
    specular += vec3(0.76, 0.86, 1.05) * uLightningFlash * (0.35 + glassRim * 0.65);

    // Translucent liquid-glass alpha: clear in the middle, crisper along Fresnel edges, streaks, and plunge.
    float entryAlpha = smoothstep(0.0, 0.14, vUv.y);
    float specAlpha = clamp((ribbonSpec + glintSpike) * 0.55, 0.0, 0.45);
    float bodyAlpha = 0.24 + glassRim * 0.46 + streakRibbon * 0.34 + impactFoam * 0.26 + specAlpha;
    float alpha = clamp(entryAlpha * bodyAlpha, 0.0, 0.88);

    gl_FragColor = vec4(baseColor + upLampGlow + specular, alpha);
  }
`;

const FOAM_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FOAM_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform sampler2D uNoiseTex;
  uniform float uTime;
  uniform float uFlowIntensity;
  uniform float uGlitterStrength;
  uniform vec3 uSunColor;
  uniform vec3 uSkyReflectColor;
  uniform vec3 uWaterShallowColor;
  uniform float uUnderwaterLightIntensity;
  uniform vec3 uUnderwaterLightColor;
  uniform float uLightningFlash;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    // Centered coordinates slightly stretched along the stream's forward splash direction (+v).
    vec2 p = vUv * 2.0 - 1.0;
    p.y = (p.y - 0.08) * 0.88;
    float r = length(p);
    if (r > 1.0) discard;

    float angle = atan(p.y, p.x);
    float angleTile = angle * 0.15915494; // 1 / (2*PI) -> seamless integer wrap across -PI/+PI
    // Outward radial boiling motion from the plunging water column.
    vec2 radialUv = vec2(cos(angle), sin(angle)) * (r * 0.24) - vec2(0.0, uTime * 0.04);
    vec4 b1 = texture2D(uNoiseTex, radialUv + vec2(r * 0.28 - uTime * 0.18, angleTile));
    vec4 b2 = texture2D(uNoiseTex, vec2(angleTile * 2.0 + sin(uTime * 1.9) * 0.03, r * 0.30 - uTime * 0.16));
    float boil1 = b1.g * 0.58 + b1.b * 0.42;
    float boil2 = b2.b;

    // Inner white-water plunge core + broken lacy outer aerated collar.
    float core = exp(-r * r * 14.5) * (0.72 + 0.35 * boil2);
    float collarDist = abs(r - (0.31 + 0.05 * sin(uTime * 4.2 + angle * 3.0)));
    float collar = exp(-collarDist * collarDist * 38.0) * smoothstep(0.28, 0.78, boil1 * 0.7 + boil2 * 0.45);
    float outerLace = smoothstep(0.88, 0.24, r) * smoothstep(0.56, 0.86, boil1 * 0.65 + boil2 * 0.45) * 0.55;

    float foamMask = clamp((core * 0.84 + collar * 0.78 + outerLace) * uFlowIntensity, 0.0, 1.0);
    float edgeFade = smoothstep(1.0, 0.48, r);
    float alpha = foamMask * edgeFade * 0.64;
    if (alpha < 0.01) discard;

    // Luminous sunlit foam crown harmonizing with the active mood's sky & water tint,
    // plus back-illumination from the fountain-side night fixture at evening/night.
    vec3 jadeFoam = mix(uWaterShallowColor * 1.55, uSkyReflectColor, 0.62);
    vec3 brightFoam = mix(jadeFoam, mix(uSunColor, vec3(1.0, 0.99, 0.97), 0.50), 0.55);
    float crownSparkle = pow(max(0.0, boil2 * (core + collar)), 2.8) * 1.15 * uGlitterStrength;
    vec3 upGlow = uUnderwaterLightColor * uUnderwaterLightIntensity * (0.38 + core * 0.55);
    vec3 flash = vec3(0.72, 0.84, 1.05) * uLightningFlash * 0.45;
    vec3 color = mix(jadeFoam, brightFoam, clamp(core + collar * 0.80, 0.0, 1.0)) + uSunColor * crownSparkle + upGlow + flash;

    gl_FragColor = vec4(color, alpha);
  }
`;

const DROPLET_VERTEX = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const DROPLET_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uSkyReflectColor;
  uniform float uGlitterStrength;
  uniform float uUnderwaterLightIntensity;
  uniform vec3 uUnderwaterLightColor;
  uniform float uLightningFlash;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);
    vec3 H = normalize(L + V);

    float ndotv = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = 0.08 + 0.92 * pow(1.0 - ndotv, 3.0);
    float spec = pow(max(dot(N, H), 0.0), 42.0) * (1.2 + 0.9 * uGlitterStrength);

    vec3 body = mix(uSkyReflectColor * 0.95, vec3(1.0, 0.99, 0.97), 0.45);
    vec3 upGlow = uUnderwaterLightColor * uUnderwaterLightIntensity * (0.32 + 0.35 * fresnel);
    vec3 flash = vec3(0.75, 0.86, 1.08) * uLightningFlash * 0.55;
    vec3 color = body * (0.72 + 0.42 * fresnel) + uSunColor * spec + upGlow + flash;
    float alpha = clamp(0.46 + fresnel * 0.44 + spec * 0.25, 0.0, 0.92);

    gl_FragColor = vec4(color, alpha);
  }
`;

/**
 * Traditional Japanese garden bamboo fountain (*kakehi* spout nestled in mossy river stones).
 *
 * Placed in the top-right corner (`+X, -Z`), balancing the lotus-blossom lily pad clusters and
 * staying completely clear of the bottom-right HUD and primary mobile feeding touch area.
 *
 * Rendering split (preserves PondEngine 2-pass HDR pipeline):
 * - `underwaterGroup` -> Pass 1 (`underwaterScene`): submerged wet stone footings and
 *   sun-offset pond-bed shadows (naturally refracted by the fountain's own outgoing ripples).
 * - `surfaceGroup` -> Pass 2 (`surfaceScene`): mossy river boulders, bamboo standpipe &
 *   beveled *kakehi* spout with *shuro-nawa* black palm twine, parabolic Linear HDR pouring
 *   water stream, animated aerated plunge foam crown, and instanced 3D ballistic splash droplets.
 */
export class JapaneseFountain {
  public readonly surfaceGroup = new THREE.Group();
  public readonly underwaterGroup = new THREE.Group();

  private readonly surfaceRoot = new THREE.Group();
  private readonly underwaterRoot = new THREE.Group();
  private readonly shadowGroup = new THREE.Group();

  private readonly streamMaterial: THREE.ShaderMaterial;
  private readonly foamMaterial: THREE.ShaderMaterial;
  private readonly dropletMaterial: THREE.ShaderMaterial;
  private readonly underwaterStoneMaterial: THREE.MeshStandardMaterial;
  private readonly dropletMesh: THREE.InstancedMesh;
  private readonly droplets: SplashDroplet[] = [];

  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];

  private readonly dummy = new THREE.Object3D();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpSunCol = new THREE.Color();
  private readonly tmpSkyCol = new THREE.Color();
  private readonly tmpShallowCol = new THREE.Color();
  private readonly tmpDeepCol = new THREE.Color();
  private readonly tmpUnderCol = new THREE.Color();
  private readonly tmpSubStoneCol = new THREE.Color();
  private readonly tmpSunDir = new THREE.Vector3();
  private static readonly SUB_STONE_TINT = new THREE.Color(0x4a6660);

  /** Local +Z distance from the corner anchor to the exact plunge impact point on y = 0. */
  private readonly localImpactZ = 1.37;
  private readonly localSpoutTipZ = 0.84;

  private anchorX = 0;
  private anchorZ = 0;
  private yaw = -0.78;
  private bedDepth: number = POND_CONFIG.bedDepth;
  private sunOffsetX = -0.35;
  private sunOffsetZ = 0.35;

  private pulseTimer = 0.08;
  private bubbleTimer = 0.14;
  private flowIntensity = 1.0;

  private windStrength = 0.16;
  private windDirX = 0.7;
  private windDirZ = 0.7;
  private readonly greeneryUniforms = {
    uTime: { value: 0 },
    /** Wind in the fountain's own axes (direction x strength). */
    uWind: { value: new THREE.Vector2() },
  };

  private readonly disturbanceState: FountainDisturbance = {
    stoneCenterX: 0,
    stoneCenterZ: 0,
    stoneRadius: POND_CONFIG.fountain.stoneObstacleRadius,
    impactX: 0,
    impactZ: 0,
    flowDirX: -0.707,
    flowDirZ: 0.707,
    disturbanceRadius: POND_CONFIG.fountain.disturbanceRadius,
    plungeRadius: POND_CONFIG.fountain.plungeRadius,
    flowIntensity: 1.0,
  };

  constructor(bounds: PondBounds, mood: MoodPreset, noiseTexture: THREE.Texture) {
    this.surfaceGroup.add(this.surfaceRoot);
    this.underwaterGroup.add(this.underwaterRoot);
    this.underwaterGroup.add(this.shadowGroup);

    this.underwaterStoneMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(mood.waterDeepColor).lerp(new THREE.Color(0x4a6660), 0.35),
      roughness: 0.88,
      metalness: 0.02,
      transparent: true,
      opacity: 0.78,
    });
    this.disposableMaterials.push(this.underwaterStoneMaterial);

    const sunDir = new THREE.Vector3(...mood.sunDirection).normalize();

    this.streamMaterial = new THREE.ShaderMaterial({
      vertexShader: STREAM_VERTEX,
      fragmentShader: STREAM_FRAGMENT,
      uniforms: {
        uNoiseTex: { value: noiseTexture },
        uTime: { value: 0 },
        uFlowIntensity: { value: 1.0 },
        uGlitterStrength: { value: mood.glitterStrength },
        uSunColor: { value: new THREE.Color(mood.sunColor) },
        uSunDir: { value: sunDir.clone() },
        uSkyReflectColor: { value: new THREE.Color(mood.skyReflectColor) },
        uWaterShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
        uWaterDeepColor: { value: new THREE.Color(mood.waterDeepColor) },
        uUnderwaterLightIntensity: { value: 0.0 },
        uUnderwaterLightColor: { value: new THREE.Color(POND_CONFIG.nightLighting.colorDusk) },
        uLightningFlash: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.foamMaterial = new THREE.ShaderMaterial({
      vertexShader: FOAM_VERTEX,
      fragmentShader: FOAM_FRAGMENT,
      uniforms: {
        uNoiseTex: { value: noiseTexture },
        uTime: { value: 0 },
        uFlowIntensity: { value: 1.0 },
        uGlitterStrength: { value: mood.glitterStrength },
        uSunColor: { value: new THREE.Color(mood.sunColor) },
        uSkyReflectColor: { value: new THREE.Color(mood.skyReflectColor) },
        uWaterShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
        uUnderwaterLightIntensity: { value: 0.0 },
        uUnderwaterLightColor: { value: new THREE.Color(POND_CONFIG.nightLighting.colorDusk) },
        uLightningFlash: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
    });

    this.dropletMaterial = new THREE.ShaderMaterial({
      vertexShader: DROPLET_VERTEX,
      fragmentShader: DROPLET_FRAGMENT,
      uniforms: {
        uSunColor: { value: new THREE.Color(mood.sunColor) },
        uSunDir: { value: sunDir.clone() },
        uSkyReflectColor: { value: new THREE.Color(mood.skyReflectColor) },
        uGlitterStrength: { value: mood.glitterStrength },
        uUnderwaterLightIntensity: { value: 0.0 },
        uUnderwaterLightColor: { value: new THREE.Color(POND_CONFIG.nightLighting.colorDusk) },
        uLightningFlash: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
    });

    this.disposableMaterials.push(this.streamMaterial, this.foamMaterial, this.dropletMaterial);

    this.buildStoneBank();
    this.buildBambooKakehi();
    this.buildBankGreenery();
    this.buildWaterStreamAndFoam();
    this.dropletMesh = this.buildSplashDroplets();
    this.buildPondBedShadows();

    this.updateSunOffset(mood);
    this.resize(bounds);
  }

  /** Zero-allocation read-only world disturbance state for KoiSystem, PelletSystem & PondFoliage. */
  public getState(): Readonly<FountainDisturbance> {
    return this.disturbanceState;
  }

  /** Live weather breeze swaying the bank greenery. */
  public setWind(strength: number, dirX: number, dirZ: number): void {
    this.windStrength = strength;
    this.windDirX = dirX;
    this.windDirZ = dirZ;
  }

  /** Repositions the corner fountain cleanly into the top-right corner on init or viewport resize. */
  public resize(bounds: PondBounds): void {
    this.bedDepth = bounds.bedDepth;
    const aspect = bounds.halfWidth / Math.max(bounds.halfHeight, 0.01);
    const isPortrait = aspect < 0.85;

    // Tuck naturally into the top-right (+X, -Z) corner; aim slightly steeper downward on narrow phones
    // so the spout and splash stay cleanly on the right side without crowding the center line.
    // The tilted view shifts tall parts toward the top of the screen: the Z insets leave room for
    // the standpipe while the stones still run off both screen edges.
    const [insetX, insetZ] = isPortrait
      ? POND_CONFIG.fountain.insetPortrait
      : POND_CONFIG.fountain.insetLandscape;
    this.anchorX = bounds.topHalfWidth - insetX;
    this.anchorZ = bounds.topZ + insetZ;
    this.yaw = isPortrait ? -0.60 : -0.78;

    this.surfaceRoot.position.set(this.anchorX, 0, this.anchorZ);
    this.surfaceRoot.rotation.y = this.yaw;

    this.underwaterRoot.position.set(this.anchorX, 0, this.anchorZ);
    this.underwaterRoot.rotation.y = this.yaw;

    const dirX = Math.sin(this.yaw);
    const dirZ = Math.cos(this.yaw);

    this.disturbanceState.stoneCenterX = this.anchorX;
    this.disturbanceState.stoneCenterZ = this.anchorZ;
    this.disturbanceState.flowDirX = dirX;
    this.disturbanceState.flowDirZ = dirZ;
    this.disturbanceState.impactX = this.anchorX + dirX * this.localImpactZ;
    this.disturbanceState.impactZ = this.anchorZ + dirZ * this.localImpactZ;

    this.syncShadowTransform();
  }

  /** Animates pouring stream, foam crown, airborne splash droplets, and emits periodic ripple pulses. */
  public update(
    deltaSeconds: number,
    elapsedTime: number,
    callbacks: FountainSplashCallbacks,
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    const cfg = POND_CONFIG.fountain;

    // Gentle, organic water-pressure breathing (~±8%) so the pouring arc feels genuinely alive.
    this.flowIntensity =
      1.0 +
      Math.sin(elapsedTime * 2.15) * 0.055 +
      Math.sin(elapsedTime * 5.4 + 1.1) * 0.028;
    this.disturbanceState.flowIntensity = this.flowIntensity;

    const cosYaw = Math.cos(this.yaw);
    const sinYaw = Math.sin(this.yaw);
    this.greeneryUniforms.uTime.value = elapsedTime;
    this.greeneryUniforms.uWind.value
      .set(this.windDirX * cosYaw - this.windDirZ * sinYaw, this.windDirX * sinYaw + this.windDirZ * cosYaw)
      .multiplyScalar(this.windStrength);

    this.streamMaterial.uniforms.uTime.value = elapsedTime;
    this.streamMaterial.uniforms.uFlowIntensity.value = this.flowIntensity;
    this.foamMaterial.uniforms.uTime.value = elapsedTime;
    this.foamMaterial.uniforms.uFlowIntensity.value = this.flowIntensity;

    const dirX = this.disturbanceState.flowDirX;
    const dirZ = this.disturbanceState.flowDirZ;
    const perpX = -dirZ;
    const perpZ = dirX;

    // 1. Periodic organic splash pulses feeding net-zero chirped ring trains into RippleSimulation.
    this.pulseTimer -= dt;
    if (this.pulseTimer <= 0) {
      this.pulseTimer = THREE.MathUtils.lerp(cfg.pulseIntervalMin, cfg.pulseIntervalMax, Math.random());

      // Tiny jitter around the plunge core creates realistic overlapping multi-center ring textures.
      const jitterAlong = (Math.random() - 0.5) * 0.09;
      const jitterSide = (Math.random() - 0.5) * 0.09;
      const px = this.disturbanceState.impactX + dirX * jitterAlong + perpX * jitterSide;
      const pz = this.disturbanceState.impactZ + dirZ * jitterAlong + perpZ * jitterSide;

      const size = THREE.MathUtils.lerp(cfg.splashSizeMin, cfg.splashSizeMax, Math.random());
      const strength =
        THREE.MathUtils.lerp(cfg.splashStrengthMin, cfg.splashStrengthMax, Math.random()) *
        this.flowIntensity;

      callbacks.onSplashPulse(px, pz, size, strength, false);
    }

    // 2. Aerated micro-bubbles rising from the plunge collar and drifting outward on the current.
    this.bubbleTimer -= dt;
    if (this.bubbleTimer <= 0) {
      this.bubbleTimer = 0.085 + Math.random() * 0.095;
      const spreadA = Math.random() * Math.PI * 2;
      const r = 0.06 + Math.random() * 0.16;
      const bx = this.disturbanceState.impactX + Math.cos(spreadA) * r;
      const bz = this.disturbanceState.impactZ + Math.sin(spreadA) * r;
      callbacks.onBubbleSpawn(bx, bz, dirX, dirZ, this.flowIntensity);
    }

    // 3. Step 3D ballistic airborne splash droplets around the impact crown.
    const gravity = 9.8;
    for (let i = 0; i < this.droplets.length; i++) {
      const d = this.droplets[i];
      d.life += dt;
      d.vy -= gravity * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;

      if (d.y <= 0.004 || d.life >= d.maxLife) {
        // Occasional larger satellite droplet landing outside the core sparks a tiny crisp ring.
        if (d.rippleEligible && d.y <= 0.004) {
          const distFromCore = Math.hypot(d.x, d.z - this.localImpactZ);
          if (distFromCore > 0.18 && Math.random() < 0.22) {
            const wx = this.anchorX + Math.cos(this.yaw) * d.x + Math.sin(this.yaw) * d.z;
            const wz = this.anchorZ - Math.sin(this.yaw) * d.x + Math.cos(this.yaw) * d.z;
            callbacks.onSplashPulse(
              wx,
              wz,
              POND_CONFIG.fountain.dropletSplashSize,
              POND_CONFIG.fountain.dropletSplashStrength,
              true,
            );
          }
        }
        this.respawnDroplet(d);
      }

      // Elongate droplet subtly along its velocity vector for motion realism.
      const speed = Math.hypot(d.vx, d.vy, d.vz);
      const fade = Math.sin(Math.min(d.life / Math.max(d.maxLife, 0.05), 1) * Math.PI);
      const s = Math.max(0.001, d.scale * (0.45 + 0.55 * fade));

      this.dummy.position.set(d.x, Math.max(0.008, d.y), d.z);
      if (speed > 0.05) {
        this.tmpDir.set(d.vx / speed, d.vy / speed, d.vz / speed);
        this.tmpQuat.setFromUnitVectors(this.tmpUp, this.tmpDir);
        this.dummy.quaternion.copy(this.tmpQuat);
      } else {
        this.dummy.quaternion.identity();
      }
      this.dummy.scale.set(s, s * (1.0 + Math.min(speed * 0.42, 1.35)), s);
      this.dummy.updateMatrix();
      this.dropletMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.dropletMesh.instanceMatrix.needsUpdate = true;
  }

  /** Smoothly synchronizes stream, foam, droplet, and underwater stone lighting with the active mood. */
  public applyMood(mood: MoodPreset, lerpFactor = 1): void {
    const sunCol = this.tmpSunCol.setHex(mood.sunColor);
    const sunDir = this.tmpSunDir.set(...mood.sunDirection).normalize();
    const skyCol = this.tmpSkyCol.setHex(mood.skyReflectColor);
    const shallowCol = this.tmpShallowCol.setHex(mood.waterShallowColor);
    const deepCol = this.tmpDeepCol.setHex(mood.waterDeepColor);

    const su = this.streamMaterial.uniforms;
    (su.uSunColor.value as THREE.Color).lerp(sunCol, lerpFactor);
    (su.uSunDir.value as THREE.Vector3).lerp(sunDir, lerpFactor).normalize();
    (su.uSkyReflectColor.value as THREE.Color).lerp(skyCol, lerpFactor);
    (su.uWaterShallowColor.value as THREE.Color).lerp(shallowCol, lerpFactor);
    (su.uWaterDeepColor.value as THREE.Color).lerp(deepCol, lerpFactor);
    su.uGlitterStrength.value = THREE.MathUtils.lerp(
      su.uGlitterStrength.value as number,
      mood.glitterStrength,
      lerpFactor,
    );

    const fu = this.foamMaterial.uniforms;
    (fu.uSunColor.value as THREE.Color).lerp(sunCol, lerpFactor);
    (fu.uSkyReflectColor.value as THREE.Color).lerp(skyCol, lerpFactor);
    (fu.uWaterShallowColor.value as THREE.Color).lerp(shallowCol, lerpFactor);
    fu.uGlitterStrength.value = THREE.MathUtils.lerp(
      fu.uGlitterStrength.value as number,
      mood.glitterStrength,
      lerpFactor,
    );

    const du = this.dropletMaterial.uniforms;
    (du.uSunColor.value as THREE.Color).lerp(sunCol, lerpFactor);
    (du.uSunDir.value as THREE.Vector3).lerp(sunDir, lerpFactor).normalize();
    (du.uSkyReflectColor.value as THREE.Color).lerp(skyCol, lerpFactor);
    du.uGlitterStrength.value = THREE.MathUtils.lerp(
      du.uGlitterStrength.value as number,
      mood.glitterStrength,
      lerpFactor,
    );

    if ('underwaterLightIntensity' in mood) {
      const atm = mood as import('../types/pond').AtmosphereState;
      const underCol = this.tmpUnderCol.setHex(atm.underwaterLightColor);
      for (const uniforms of [su, fu, du]) {
        uniforms.uUnderwaterLightIntensity.value = THREE.MathUtils.lerp(
          uniforms.uUnderwaterLightIntensity.value as number,
          atm.underwaterLightIntensity,
          lerpFactor,
        );
        (uniforms.uUnderwaterLightColor.value as THREE.Color).lerp(underCol, lerpFactor);
      }
    }

    const subStoneTint = this.tmpSubStoneCol
      .copy(deepCol)
      .lerp(JapaneseFountain.SUB_STONE_TINT, 0.35);
    this.underwaterStoneMaterial.color.lerp(subStoneTint, lerpFactor);

    this.updateSunOffset(mood, lerpFactor);
    this.syncShadowTransform();
  }

  public setLightningFlash(flash: number): void {
    this.streamMaterial.uniforms.uLightningFlash.value = flash;
    this.foamMaterial.uniforms.uLightningFlash.value = flash;
    this.dropletMaterial.uniforms.uLightningFlash.value = flash;
  }

  public dispose(): void {
    for (const g of this.disposableGeometries) g.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const t of this.disposableTextures) t.dispose();
  }

  // =========================================================================
  // Corner River Stone Bank & Velvet Moss (*Ishigumi* / *Koke*)
  // =========================================================================
  private buildStoneBank(): void {
    const stoneTex = this.createMossyGraniteTexture();
    const mossTex = this.createVelvetMossTexture();
    this.disposableTextures.push(stoneTex, mossTex);

    const dryStoneMat = new THREE.MeshStandardMaterial({
      map: stoneTex,
      roughness: 0.78,
      metalness: 0.03,
    });
    const wetStoneMat = new THREE.MeshStandardMaterial({
      map: stoneTex,
      color: 0xb6c0ba,
      roughness: 0.42,
      metalness: 0.05,
    });
    const mossMat = new THREE.MeshStandardMaterial({
      map: mossTex,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.disposableMaterials.push(dryStoneMat, wetStoneMat, mossMat);

    // Sculpted asymmetric river boulders framing the corner bank and cradling the bamboo post.
    const boulders: Array<{
      x: number;
      y: number;
      z: number;
      sx: number;
      sy: number;
      sz: number;
      rotY: number;
      wet?: boolean;
      seed: number;
    }> = [
      // Central anchor stone behind the bamboo standpipe
      { x: 0.02, y: 0.14, z: -0.14, sx: 0.54, sy: 0.34, sz: 0.46, rotY: 0.4, seed: 11 },
      // Broad shoulder boulder along the right/back bank
      { x: -0.44, y: 0.12, z: -0.06, sx: 0.42, sy: 0.28, sz: 0.38, rotY: 1.7, seed: 23 },
      // Broad shoulder boulder along the top/left bank
      { x: 0.44, y: 0.11, z: -0.10, sx: 0.40, sy: 0.26, sz: 0.36, rotY: 2.9, seed: 37 },
      // Low glossy wet river stone right beside the waterline
      { x: -0.26, y: 0.04, z: 0.32, sx: 0.30, sy: 0.16, sz: 0.24, rotY: 0.9, wet: true, seed: 53 },
      // Secondary wet river cobble on the opposite side of the spout base
      { x: 0.30, y: 0.03, z: 0.28, sx: 0.26, sy: 0.15, sz: 0.22, rotY: 2.2, wet: true, seed: 67 },
    ];

    for (const b of boulders) {
      const geo = this.createSculptedBoulderGeometry(b.seed);
      this.disposableGeometries.push(geo);

      const mesh = new THREE.Mesh(geo, b.wet ? wetStoneMat : dryStoneMat);
      mesh.position.set(b.x, b.y, b.z);
      mesh.scale.set(b.sx, b.sy, b.sz);
      mesh.rotation.y = b.rotY;
      mesh.renderOrder = 14;
      this.surfaceRoot.add(mesh);

      // Matching submerged stone footing in Pass 1 so water ripples organically refract the underwater stone base!
      const subMesh = new THREE.Mesh(geo, this.underwaterStoneMaterial);
      subMesh.position.set(b.x * 1.08, -0.34, b.z * 1.08);
      subMesh.scale.set(b.sx * 1.24, b.sy * 1.75, b.sz * 1.24);
      subMesh.rotation.y = b.rotY + 0.15;
      subMesh.renderOrder = 5;
      this.underwaterRoot.add(subMesh);
    }

    // Lush emerald Japanese velvet moss (*koke*) cushions nestled on the sunlit stone shoulders.
    const mossGeo = new THREE.SphereGeometry(0.18, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.56);
    const mPos = mossGeo.attributes.position;
    for (let i = 0; i < mPos.count; i++) {
      const x = mPos.getX(i);
      const y = mPos.getY(i);
      const z = mPos.getZ(i);
      const tuft = 1.0 + 0.14 * Math.sin(x * 18 + z * 14) * Math.cos(z * 16 - x * 12);
      mPos.setXYZ(i, x * tuft, y * 0.46 * tuft, z * tuft);
    }
    mossGeo.computeVertexNormals();
    this.disposableGeometries.push(mossGeo);

    const mossSpots = [
      { x: -0.30, y: 0.25, z: -0.02, sx: 1.15, sz: 0.95, rot: 0.5 },
      { x: 0.26, y: 0.24, z: -0.06, sx: 0.95, sz: 0.85, rot: 1.8 },
      { x: -0.14, y: 0.11, z: 0.26, sx: 0.72, sz: 0.65, rot: 2.6 },
      { x: 0.04, y: 0.30, z: -0.18, sx: 0.92, sz: 0.80, rot: -0.8 },
    ];
    for (const s of mossSpots) {
      const m = new THREE.Mesh(mossGeo, mossMat);
      m.position.set(s.x, s.y, s.z);
      m.scale.set(s.sx, 1.0, s.sz);
      m.rotation.y = s.rot;
      m.renderOrder = 14;
      this.surfaceRoot.add(m);
    }
  }

  // =========================================================================
  // Traditional Japanese Bamboo *Kakehi* Spout, Standpipe & *Shuro-Nawa* Twine
  // =========================================================================
  private buildBambooKakehi(): void {
    const bambooTex = this.createBambooTexture();
    const innerTex = this.createBambooInnerTexture();
    this.disposableTextures.push(bambooTex, innerTex);

    const bambooMat = new THREE.MeshStandardMaterial({
      map: bambooTex,
      roughness: 0.44,
      metalness: 0.03,
    });
    const innerMat = new THREE.MeshStandardMaterial({
      map: innerTex,
      roughness: 0.36,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const twineMat = new THREE.MeshStandardMaterial({
      color: 0x221b15,
      roughness: 0.92,
      metalness: 0.02,
    });
    this.disposableMaterials.push(bambooMat, innerMat, twineMat);

    // 1. Vertical bamboo standpipe (*tsuka*) rising from the corner stones.
    const postGeo = new THREE.CylinderGeometry(0.068, 0.076, 0.66, 20, 4);
    this.disposableGeometries.push(postGeo);
    const post = new THREE.Mesh(postGeo, bambooMat);
    post.position.set(0, 0.34, 0.08);
    post.renderOrder = 14;
    this.surfaceRoot.add(post);

    // Bamboo culm node rings on the vertical standpipe.
    const postNodeGeo = new THREE.TorusGeometry(0.072, 0.011, 8, 22);
    postNodeGeo.rotateX(Math.PI / 2);
    this.disposableGeometries.push(postNodeGeo);
    for (const ny of [0.24, 0.47, 0.655]) {
      const ring = new THREE.Mesh(postNodeGeo, bambooMat);
      ring.position.set(0, ny, 0.08);
      ring.renderOrder = 14;
      this.surfaceRoot.add(ring);
    }

    // Subtle dark-tinted bamboo diaphragm cap on top of the vertical standpipe.
    const capGeo = new THREE.CircleGeometry(0.064, 18);
    capGeo.rotateX(-Math.PI / 2);
    this.disposableGeometries.push(capGeo);
    const cap = new THREE.Mesh(capGeo, innerMat);
    cap.position.set(0, 0.672, 0.08);
    cap.renderOrder = 14;
    this.surfaceRoot.add(cap);

    // 2. Angled bamboo spout (*kakehi*) extending out over the water with authentic beveled cut lip.
    const spoutGroup = new THREE.Group();
    spoutGroup.position.set(0, 0.51, 0.08);
    // Gentle natural downward slope (~7.5 degrees) toward local +Z.
    spoutGroup.rotation.x = 0.132;
    this.surfaceRoot.add(spoutGroup);

    const spoutLen = 1.02; // runs from local z = -0.24 to +0.78 along the angled spout axis
    const spoutOuterR = 0.056;
    const spoutInnerR = 0.044;

    const spoutOuterGeo = this.createBeveledBambooTubeGeometry(spoutOuterR, spoutLen, 24, 20, false);
    const spoutInnerGeo = this.createBeveledBambooTubeGeometry(spoutInnerR, spoutLen, 24, 20, true);
    this.disposableGeometries.push(spoutOuterGeo, spoutInnerGeo);

    const spoutOuter = new THREE.Mesh(spoutOuterGeo, bambooMat);
    spoutOuter.position.z = 0.27;
    spoutOuter.renderOrder = 14;
    spoutGroup.add(spoutOuter);

    const spoutInner = new THREE.Mesh(spoutInnerGeo, innerMat);
    spoutInner.position.z = 0.27;
    spoutInner.renderOrder = 14;
    spoutGroup.add(spoutInner);

    // Sculpted bamboo culm knuckles (*fushi*) along the spout length.
    const spoutNodeGeo = new THREE.TorusGeometry(spoutOuterR + 0.003, 0.009, 8, 22);
    this.disposableGeometries.push(spoutNodeGeo);
    for (const nz of [-0.06, 0.28, 0.56]) {
      const node = new THREE.Mesh(spoutNodeGeo, bambooMat);
      node.position.z = nz;
      node.renderOrder = 14;
      spoutGroup.add(node);
    }

    // Back bamboo end-plug cap.
    const backCapGeo = new THREE.CircleGeometry(spoutOuterR * 0.96, 16);
    backCapGeo.rotateY(Math.PI);
    this.disposableGeometries.push(backCapGeo);
    const backCap = new THREE.Mesh(backCapGeo, innerMat);
    backCap.position.z = -0.24;
    backCap.renderOrder = 14;
    spoutGroup.add(backCap);

    // 3. Authentic dark palm-fiber twine (*shuro-nawa*) cross-lashing binding spout to standpipe.
    const twineGeo = new THREE.TorusGeometry(0.088, 0.0115, 7, 22);
    this.disposableGeometries.push(twineGeo);
    const lashConfigs = [
      { rx: 0.72, ry: 0.58, rz: 0.15, dy: 0.008 },
      { rx: 0.72, ry: -0.58, rz: -0.15, dy: -0.008 },
      { rx: 0.88, ry: 0.52, rz: 0.1, dy: -0.018 },
      { rx: 0.88, ry: -0.52, rz: -0.1, dy: 0.018 },
      { rx: Math.PI / 2, ry: 0, rz: 0, dy: -0.045 },
    ];
    for (const lc of lashConfigs) {
      const coil = new THREE.Mesh(twineGeo, twineMat);
      coil.position.set(0, 0.505 + lc.dy, 0.08);
      coil.rotation.set(lc.rx, lc.ry, lc.rz);
      coil.renderOrder = 14;
      this.surfaceRoot.add(coil);
    }
  }

  // =========================================================================
  // Bank Greenery (Mondo Grass *Ryu-no-hige* & Ferns *Shida*) Among the Stones
  // =========================================================================
  private buildBankGreenery(): void {
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];
    const root = new THREE.Color(0x1c3417);
    const tint = new THREE.Color();
    const p = new THREE.Vector3();
    const side = new THREE.Vector3();
    const n = new THREE.Vector3();

    const vertex = (v: THREE.Vector3, lit: number, tipColor: THREE.Color, bend: number, phase: number): number => {
      positions.push(v.x, v.y, v.z);
      normals.push(n.x, n.y, n.z);
      tint.copy(root).lerp(tipColor, lit);
      colors.push(tint.r, tint.g, tint.b);
      sway.push(bend, phase);
      return positions.length / 3 - 1;
    };

    for (const [cx, cy, cz, size, seed, kind] of POND_CONFIG.fountain.greenery) {
      let s = seed * 7717;
      const rand = () => {
        s = (s * 16807) % 2147483647;
        return (s - 1) / 2147483646;
      };
      const fern = kind === 1;
      const stems = fern ? 9 : 28;
      for (let k = 0; k < stems; k++) {
        // Stems rise from a small crown, fan out all round and arch over under their own weight.
        const yaw = ((k + rand() * 0.8) / stems) * Math.PI * 2 * (fern ? 1 : 5);
        const outX = Math.cos(yaw);
        const outZ = Math.sin(yaw);
        const length = size * (0.62 + rand() * 0.5);
        const rise = 0.5 + rand() * 0.55;
        const width = (fern ? 0.007 : 0.015) * (0.8 + rand() * 0.5);
        const phase = rand() * Math.PI * 2;
        const crown = rand() * 0.05;
        const tip = new THREE.Color().setHSL(0.26 + rand() * 0.05, 0.46 + rand() * 0.14, 0.13 + rand() * 0.08);
        side.set(-outZ, 0, outX);
        const segments = fern ? 10 : 6;
        let prevA = -1;
        let prevB = -1;
        for (let i = 0; i <= segments; i++) {
          const t = i / segments;
          const reach = crown + length * (0.25 * t + 0.55 * t * t);
          const lift = length * rise * (1.25 * t - 0.95 * t * t);
          p.set(cx + outX * reach, cy + lift, cz + outZ * reach);
          // Lit like a soft cushion: mostly upward, leaning outward with the arch.
          n.set(outX * (0.25 + 0.5 * t), 1, outZ * (0.25 + 0.5 * t)).normalize();
          const w = width * (fern ? 1 - 0.7 * t : 1.05 - t * t);
          const lit = 0.12 + 0.88 * t;
          const bend = t * t * length;
          const a = vertex(this.tmpDir.copy(p).addScaledVector(side, -w), lit, tip, bend, phase);
          const b = vertex(this.tmpDir.copy(p).addScaledVector(side, w), lit, tip, bend, phase);
          if (i > 0) indices.push(prevA, prevB, a, prevB, b, a);
          prevA = a;
          prevB = b;
          if (!fern || i === 0) continue;
          // Paired leaflets, longest a third of the way up the frond.
          const leaflet = length * 0.36 * Math.sin(Math.PI * Math.pow(1 - t * 0.94, 1.4));
          const chord = (length / segments) * 0.42;
          for (const dir of [-1, 1]) {
            const base = vertex(p, lit * 0.7, tip, bend, phase);
            this.tmpDir.copy(p).addScaledVector(side, dir * leaflet * 0.5);
            this.tmpDir.x += outX * (leaflet * 0.12 + chord);
            this.tmpDir.z += outZ * (leaflet * 0.12 + chord);
            const front = vertex(this.tmpDir, lit, tip, bend, phase);
            this.tmpDir.x -= outX * chord * 1.7;
            this.tmpDir.z -= outZ * chord * 1.7;
            const back = vertex(this.tmpDir, lit * 0.8, tip, bend, phase);
            this.tmpDir.copy(p).addScaledVector(side, dir * leaflet);
            this.tmpDir.x += outX * leaflet * 0.3;
            this.tmpDir.y -= leaflet * 0.18;
            this.tmpDir.z += outZ * leaflet * 0.3;
            const end = vertex(this.tmpDir, lit, tip, bend, phase);
            indices.push(base, front, back, front, end, back);
          }
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 2));
    geo.setIndex(indices);
    this.disposableGeometries.push(geo);

    const { greenerySwayCalm, greenerySwayWind } = POND_CONFIG.fountain;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.68,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.greeneryUniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute vec2 aSway; // how far this point bends (world units), stem phase
          uniform float uTime;
          uniform vec2 uWind;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float wind = length(uWind);
          vec2 calm = vec2(sin(uTime * 0.9 + aSway.y), cos(uTime * 0.7 + aSway.y * 1.7));
          float gust = 0.6 + 0.4 * sin(uTime * 1.7 + position.x * 2.0) + 0.25 * sin(uTime * 4.3 + aSway.y);
          vec2 push = calm * (${greenerySwayCalm.toFixed(3)} + 0.06 * wind) + uWind * gust * ${(greenerySwayWind * 4).toFixed(3)};
          transformed.xz += push * aSway.x;
          transformed.y -= dot(push, push) * aSway.x * 0.5;`,
        );
      // Thin blades are lit the same from both sides.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\n  normal = normalize(vNormal);',
      );
    };
    this.disposableMaterials.push(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 14;
    this.surfaceRoot.add(mesh);
  }

  // =========================================================================
  // Parabolic Pouring Water Stream & Aerated Splash Plunge Crown
  // =========================================================================
  private buildWaterStreamAndFoam(): void {
    const streamGeo = this.createParabolicStreamGeometry();
    this.disposableGeometries.push(streamGeo);

    const streamMesh = new THREE.Mesh(streamGeo, this.streamMaterial);
    streamMesh.renderOrder = 16;
    this.surfaceRoot.add(streamMesh);

    // Animated plunge foam crown & aerated splash collar at y = 0.016 right where the jet hits water.
    const foamGeo = new THREE.PlaneGeometry(0.72, 0.78);
    foamGeo.rotateX(-Math.PI / 2);
    this.disposableGeometries.push(foamGeo);

    const foamMesh = new THREE.Mesh(foamGeo, this.foamMaterial);
    foamMesh.position.set(0, 0.016, this.localImpactZ + 0.04);
    foamMesh.renderOrder = 15;
    this.surfaceRoot.add(foamMesh);
  }

  /**
   * Builds a smooth tapered water column that starts inside the beveled bamboo trough,
   * accelerates along a true physical gravity parabola `P(t) = P0 + v0*t + 0.5*g*t^2`,
   * thins smoothly by continuity (`r ~ 1/sqrt(v)`), and flares slightly as it plunges into y = 0.
   */
  private createParabolicStreamGeometry(): THREE.BufferGeometry {
    const lengthSegs = 28;
    const radialSegs = 14;
    const g = 9.8;

    // Exit state right at the beveled lip of the bamboo spout.
    const lipZ = this.localSpoutTipZ;
    const lipY = 0.405;
    const vz = 1.96;
    const vy0 = -0.26;
    // Solve lipY + vy0*t - 0.5*g*t^2 = -0.025 (plunge slightly below y=0 for seamless entry).
    const disc = vy0 * vy0 + 2 * g * (lipY + 0.025);
    const tImpact = (vy0 + Math.sqrt(disc)) / g;

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const v0Mag = Math.hypot(vz, vy0);
    const baseRadius = 0.032;

    for (let i = 0; i <= lengthSegs; i++) {
      const s = i / lengthSegs;
      let cy: number;
      let cz: number;
      let tz: number;
      let ty: number;
      let radius: number;

      if (s < 0.22) {
        // Flowing crystal water ribbon cradled inside the beveled open bamboo trough.
        const u = s / 0.22;
        cz = THREE.MathUtils.lerp(lipZ - 0.24, lipZ, u);
        cy = THREE.MathUtils.lerp(lipY + 0.032, lipY, u);
        tz = 0.99;
        ty = -0.13;
        radius = baseRadius * THREE.MathUtils.lerp(0.72, 1.0, u);
      } else {
        // Free-falling parabolic arc under gravity.
        const u = (s - 0.22) / 0.78;
        const t = u * tImpact;
        cz = lipZ + vz * t;
        cy = lipY + vy0 * t - 0.5 * g * t * t;
        const vy = vy0 - g * t;
        const vMag = Math.hypot(vz, vy);
        tz = vz / vMag;
        ty = vy / vMag;
        // Continuity thinning as gravity accelerates the stream + frothy flare right at plunge entry.
        const continuity = Math.sqrt(v0Mag / vMag);
        const plungeFlare = 1.0 + Math.pow(Math.max(0, (u - 0.78) / 0.22), 2.0) * 0.45;
        radius = baseRadius * continuity * plungeFlare;
      }

      // Orthonormal cross-section basis around the tangent (0, ty, tz):
      // right = (1, 0, 0), upPerp = (0, tz, -ty).
      const upY = tz;
      const upZ = -ty;

      // Slightly flatten top inside the trough so water fills the bottom half of the bamboo smoothly.
      const squashY = s < 0.22 ? 0.62 : 0.94;

      for (let j = 0; j <= radialSegs; j++) {
        const theta = (j / radialSegs) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        const nx = cosT;
        const ny = sinT * upY;
        const nz = sinT * upZ;

        const px = nx * radius;
        const py = cy + ny * radius * squashY;
        const pz = cz + nz * radius;

        positions.push(px, py, pz);
        normals.push(nx, ny, nz);
        uvs.push(j / radialSegs, s);
      }
    }

    const row = radialSegs + 1;
    for (let i = 0; i < lengthSegs; i++) {
      for (let j = 0; j < radialSegs; j++) {
        const a = i * row + j;
        const b = a + 1;
        const c = (i + 1) * row + j;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  // =========================================================================
  // Instanced 3D Airborne Splash Droplets
  // =========================================================================
  private buildSplashDroplets(): THREE.InstancedMesh {
    const count = POND_CONFIG.fountain.dropletCount;
    const dropGeo = new THREE.SphereGeometry(0.014, 6, 5);
    this.disposableGeometries.push(dropGeo);

    const mesh = new THREE.InstancedMesh(dropGeo, this.dropletMaterial, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.renderOrder = 17;
    mesh.frustumCulled = false;
    this.surfaceRoot.add(mesh);

    for (let i = 0; i < count; i++) {
      const d: SplashDroplet = {
        x: 0,
        y: 0.02,
        z: this.localImpactZ,
        vx: 0,
        vy: 1,
        vz: 0,
        scale: 1,
        life: 0,
        maxLife: 0.35,
        rippleEligible: false,
      };
      this.respawnDroplet(d);
      // Stagger initial phases so droplets are already arcing cleanly on frame 1.
      const preSim = Math.random() * d.maxLife * 0.85;
      d.life = preSim;
      d.x += d.vx * preSim;
      d.z += d.vz * preSim;
      d.y = Math.max(0.008, d.y + d.vy * preSim - 0.5 * 9.8 * preSim * preSim);
      d.vy -= 9.8 * preSim;
      this.droplets.push(d);
    }

    return mesh;
  }

  private respawnDroplet(d: SplashDroplet): void {
    const angle = Math.random() * Math.PI * 2;
    const startR = 0.02 + Math.random() * 0.075;
    d.x = Math.cos(angle) * startR;
    d.z = this.localImpactZ + Math.sin(angle) * startR;
    d.y = 0.018 + Math.random() * 0.025;

    // Slight forward bias along +Z matching the angled incoming jet momentum.
    const horizSpeed = 0.34 + Math.random() * 0.88;
    d.vx = Math.cos(angle) * horizSpeed;
    d.vz = Math.sin(angle) * horizSpeed + 0.18 + Math.random() * 0.22;
    d.vy = 0.88 + Math.random() * 1.48;
    d.scale = 0.48 + Math.random() * 0.86;
    d.life = 0;
    d.maxLife = (d.vy * 2) / 9.8 + 0.05;
    d.rippleEligible = d.scale > 0.85;
  }

  // =========================================================================
  // Pond-Bed Shadows (Pass 1 — Refracted by Outgoing Ripples!)
  // =========================================================================
  private buildPondBedShadows(): void {
    const shadowTex = this.createSoftShadowTexture();
    this.disposableTextures.push(shadowTex);

    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.disposableMaterials.push(shadowMat);

    // Corner boulder cluster shadow
    const stoneShadowGeo = new THREE.PlaneGeometry(1.75, 1.55);
    stoneShadowGeo.rotateX(-Math.PI / 2);
    const stoneShadow = new THREE.Mesh(stoneShadowGeo, shadowMat);
    stoneShadow.position.set(0, 0, -0.02);
    stoneShadow.renderOrder = 1;

    // Bamboo spout & arching water-stream shadow projected onto the riverbed
    const spoutShadowGeo = new THREE.PlaneGeometry(0.32, 1.38);
    spoutShadowGeo.rotateX(-Math.PI / 2);
    const spoutShadow = new THREE.Mesh(spoutShadowGeo, shadowMat);
    spoutShadow.position.set(0, 0.005, 0.64);
    spoutShadow.renderOrder = 1;

    this.disposableGeometries.push(stoneShadowGeo, spoutShadowGeo);
    this.shadowGroup.add(stoneShadow, spoutShadow);
  }

  private syncShadowTransform(): void {
    const bedShadowY = -this.bedDepth + 0.095;
    this.shadowGroup.position.set(
      this.anchorX + this.sunOffsetX * this.bedDepth * 0.34,
      bedShadowY,
      this.anchorZ + this.sunOffsetZ * this.bedDepth * 0.34,
    );
    this.shadowGroup.rotation.y = this.yaw;
  }

  private updateSunOffset(mood: MoodPreset, lerpFactor = 1): void {
    const [sx, sy, sz] = mood.sunDirection;
    const invY = 1 / Math.max(Math.abs(sy), 0.25);
    this.sunOffsetX = THREE.MathUtils.lerp(this.sunOffsetX, -sx * invY, lerpFactor);
    this.sunOffsetZ = THREE.MathUtils.lerp(this.sunOffsetZ, -sz * invY, lerpFactor);
  }

  // =========================================================================
  // Procedural Geometry & Naturalistic Canvas Textures
  // =========================================================================
  private createSculptedBoulderGeometry(seed: number): THREE.BufferGeometry {
    // Indexed SphereGeometry keeps smooth normals across vertices for water-worn river cobbles.
    const geo = new THREE.SphereGeometry(1.0, 22, 16);
    const pos = geo.attributes.position;
    const p1 = seed * 1.13;
    const p2 = seed * 2.41;

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const contour =
        1.0 +
        0.11 * Math.sin(x * 3.1 + z * 2.5 + p1) +
        0.08 * Math.cos(y * 3.8 - x * 2.9 + p2) +
        0.04 * Math.sin(z * 5.2 - y * 4.1 + p1);
      // Flatten underside and gently cushion the top so boulders sit naturally like garden river stones.
      const flatY = y < 0 ? y * 0.58 : y * 0.86;
      pos.setXYZ(i, x * contour, flatY * contour, z * contour);
    }
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds a hollow cylinder along local Z (`-len/2 .. +len/2`) whose front lip (`+Z`) is sliced
   * diagonally so the top opens into a traditional Japanese bamboo spout trough.
   */
  private createBeveledBambooTubeGeometry(
    radius: number,
    length: number,
    radialSegs: number,
    lengthSegs: number,
    flipNormals: boolean,
  ): THREE.BufferGeometry {
    const halfLen = length * 0.5;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let j = 0; j <= radialSegs; j++) {
      const u = j / radialSegs;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Diagonal bevel slice at the +Z tip: upper rim (+Y -> sinT > 0) ends 0.25 units shorter than bottom lip.
      const maxZ = halfLen - (sinT * 0.5 + 0.5) * 0.26;
      const minZ = -halfLen;

      for (let i = 0; i <= lengthSegs; i++) {
        const v = i / lengthSegs;
        const z = THREE.MathUtils.lerp(minZ, maxZ, v);
        positions.push(cosT * radius, sinT * radius, z);
        const sign = flipNormals ? -1 : 1;
        normals.push(cosT * sign, sinT * sign, 0);
        uvs.push(u, (z + halfLen) / length);
      }
    }

    const col = lengthSegs + 1;
    for (let j = 0; j < radialSegs; j++) {
      for (let i = 0; i < lengthSegs; i++) {
        const a = j * col + i;
        const b = a + 1;
        const c = (j + 1) * col + i;
        const d = c + 1;
        if (flipNormals) {
          indices.push(a, b, c, b, d, c);
        } else {
          indices.push(a, c, b, b, c, d);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  /** Paints aged living Japanese green bamboo (*madake*) with longitudinal fibers and node bands. */
  private createBambooTexture(): THREE.CanvasTexture {
    const w = 256;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    // Rich olive-jade bamboo gradient (slightly sun-warmed golden-green mid, wet darkened tip).
    const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
    baseGrad.addColorStop(0.0, '#465e33');
    baseGrad.addColorStop(0.28, '#5a743b');
    baseGrad.addColorStop(0.62, '#697f42');
    baseGrad.addColorStop(0.86, '#506736');
    baseGrad.addColorStop(1.0, '#364a28'); // dampened spout lip
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, w, h);

    let seed = 4721;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    // Fine vertical vascular bamboo fibers.
    for (let i = 0; i < 180; i++) {
      const x = rand() * w;
      const bright = rand() > 0.48;
      ctx.fillStyle = bright
        ? `rgba(178, 198, 118, ${0.05 + rand() * 0.08})`
        : `rgba(26, 40, 18, ${0.06 + rand() * 0.1})`;
      ctx.fillRect(x, 0, 1 + rand() * 1.6, h);
    }

    // Subtle organic sun-aged mottling & lichen patina.
    for (let i = 0; i < 24; i++) {
      const cx = rand() * w;
      const cy = rand() * h;
      const r = 14 + rand() * 34;
      const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
      g.addColorStop(0, rand() > 0.5 ? 'rgba(164, 152, 84, 0.14)' : 'rgba(34, 48, 22, 0.18)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }

    // Authentic bamboo culm node bands (pale chalky ring + crisp dark crease).
    for (const ny of [0.22, 0.54, 0.80]) {
      const y = ny * h;
      ctx.fillStyle = 'rgba(205, 206, 154, 0.34)';
      ctx.fillRect(0, y - 5, w, 4);
      ctx.fillStyle = 'rgba(28, 34, 16, 0.62)';
      ctx.fillRect(0, y - 1, w, 3.5);
      ctx.fillStyle = 'rgba(182, 188, 132, 0.22)';
      ctx.fillRect(0, y + 3, w, 3);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = 4;
    return tex;
  }

  /** Paints the warm pale creamy-tan inner cavity of cut bamboo (*take* trough). */
  private createBambooInnerTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0.0, '#b5a273');
    grad.addColorStop(0.65, '#c8b583');
    grad.addColorStop(1.0, '#8d7d56'); // darkened wet inner lip
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = 'rgba(92, 74, 42, 0.12)';
    for (let x = 0; x < size; x += 4) {
      ctx.fillRect(x, 0, 1.5, size);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /** Paints weathered Japanese garden river granite with mineral grain and natural moss patches. */
  private createMossyGraniteTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#757b73';
    ctx.fillRect(0, 0, size, size);

    let seed = 9187;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    // Organic stone tonal variation.
    for (let i = 0; i < 65; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const r = 14 + rand() * 38;
      const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
      const tone = rand();
      const col =
        tone < 0.34
          ? 'rgba(72, 78, 74, 0.32)'
          : tone < 0.72
            ? 'rgba(148, 150, 138, 0.28)'
            : 'rgba(76, 112, 54, 0.28)'; // subtle creeping moss stain
      g.addColorStop(0, col);
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }

    // Fine granite quartz & mica mineral speckles.
    for (let i = 0; i < 1200; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 0.7 + rand() * 1.4;
      ctx.fillStyle =
        rand() > 0.45 ? 'rgba(224, 225, 216, 0.20)' : 'rgba(38, 42, 40, 0.22)';
      ctx.fillRect(x, y, r, r);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    return tex;
  }

  /** Paints rich sunlit Japanese garden velvet moss (*koke*). */
  private createVelvetMossTexture(): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#3b5c28';
    ctx.fillRect(0, 0, size, size);

    let seed = 3191;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < 420; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 1.5 + rand() * 4.5;
      ctx.fillStyle =
        rand() > 0.42
          ? `rgba(110, 152, 58, ${0.22 + rand() * 0.26})`
          : `rgba(28, 48, 20, ${0.24 + rand() * 0.24})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createSoftShadowTexture(): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size * 0.48);
    grad.addColorStop(0.0, 'rgba(3, 10, 8, 0.62)');
    grad.addColorStop(0.55, 'rgba(3, 10, 8, 0.36)');
    grad.addColorStop(1.0, 'rgba(3, 10, 8, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    return new THREE.CanvasTexture(canvas);
  }
}
