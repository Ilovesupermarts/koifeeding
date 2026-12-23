import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { POND_CONFIG } from '../config/pondConfig';
import type { FountainDisturbance, MoodPreset, PondBounds } from '../types/pond';
import { SHORELINE_STONE_COLORS } from '../pond/PondHabitat';
import { createRockShape, type RockShape } from '../pond/rockGeometry';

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
  seed: number;
  /** A tongue of torn white water rather than a drop. */
  readonly tongue: boolean;
  rippleEligible: boolean;
}

const STREAM_VERTEX = /* glsl */ `
  uniform sampler2D uNoiseTex;
  uniform float uFlow;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vUv = uv;
    vec3 pos = position;

    // Fine swells carried down with the water. The jet itself never sways or changes length.
    float fallMask = smoothstep(0.2, 0.45, uv.y);
    float swell = texture2D(uNoiseTex, vec2(uv.x, uv.y * 0.5 - uFlow)).r - 0.5;
    pos += normal * swell * 0.016 * fallMask;

    vec4 worldPos = modelMatrix * vec4(pos, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const STREAM_FRAGMENT = /* glsl */ `
  precision highp float;
  #define NIGHT_DIM ${POND_CONFIG.fountain.nightDim.toFixed(2)} // the koi stay the brightest thing in the pond

  uniform sampler2D uNoiseTex;
  // Distance the water has run (0..1, wraps): grows steadily, so the pour only ever runs down.
  uniform float uFlow;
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

    // Streaks stretched along the stream, running down it at one steady speed. Offsets are whole
    // multiples of uFlow, so its wrap is invisible.
    float streak1 = texture2D(uNoiseTex, vec2(vUv.x * 2.0, vUv.y * 0.5 - uFlow)).g;
    float streak2 = texture2D(uNoiseTex, vec2(vUv.x * 3.0 + 0.23, vUv.y * 0.5 - uFlow + 0.37)).b;
    float broad = texture2D(uNoiseTex, vec2(vUv.x + 0.61, vUv.y * 0.5 - uFlow + 0.71)).r;
    float filaments = smoothstep(0.4, 0.68, streak1 * 0.42 + streak2 * 0.28 + broad * 0.3);

    float dFlow = (streak2 - 0.5) * 0.5 + (streak1 - 0.5) * 0.3;
    vec3 microN = normalize(N + vec3(dFlow * 0.35, dFlow * 0.25, -dFlow * 0.35));

    float ndotv = clamp(dot(microN, V), 0.0, 1.0);
    // Physical water Schlick Fresnel (IOR = 1.333 -> F0 = 0.0204).
    float fresnel = 0.0204 + 0.9796 * pow(1.0 - ndotv, 4.2);

    // Crystal-clear translucent spring water core: let the pond show softly through the middle
    // while Fresnel grazing rims, animated liquid filaments, and the plunging tip gleam brightly.
    float impactFoam = smoothstep(0.7, 1.0, vUv.y);
    vec3 waterCore = mix(uWaterDeepColor, uWaterShallowColor, 0.72) * 0.95;
    vec3 skyGlass = mix(uSkyReflectColor, vec3(0.95, 0.99, 1.0), 0.22) * 0.85;
    vec3 aeratedTint = mix(uSkyReflectColor, uSunColor, 0.35) * 0.96;

    // Fresnel glass edges + delicate internal rushing streaks (never a flat opaque white bar).
    float glassRim = pow(1.0 - ndotv, 2.35);
    float streakRibbon = filaments * (0.28 + glassRim * 0.42 + impactFoam * 0.45);
    vec3 baseColor = mix(waterCore, skyGlass, clamp(0.08 + fresnel * 0.6, 0.0, 0.6));
    baseColor = mix(baseColor, aeratedTint, clamp(0.14 + filaments * 0.8 + impactFoam * 0.4, 0.0, 0.95));

    // Evening/night: the fountain-side wall fixture lights the plunging water column.
    float lowerGlow = smoothstep(0.20, 1.0, vUv.y);
    vec3 upLampGlow = uUnderwaterLightColor * uUnderwaterLightIntensity * (0.05 + lowerGlow * 0.13 + filaments * 0.08);

    // Matching GGX liquid specular + delicate HDR sunlight glints along the curved water column.
    vec3 H = normalize(L + V);
    float ndoth = max(dot(microN, H), 0.0);
    float ribbonSpec = ggx(ndoth, 0.070) * 0.055;
    float glintSpike = ggx(ndoth, 0.024) * 0.022 * (0.35 + filaments * 0.95) * uGlitterStrength;
    vec3 specular = mix(uSunColor, vec3(1.0, 0.99, 0.96), 0.32) * min(2.4, ribbonSpec + glintSpike);
    specular += vec3(0.76, 0.86, 1.05) * uLightningFlash * (0.35 + glassRim * 0.65);

    // A full, unbroken body of water: glassy between the streaks, whiter along them and at the plunge.
    float entryAlpha = smoothstep(0.0, 0.14, vUv.y);
    float specAlpha = clamp((ribbonSpec + glintSpike) * 0.55, 0.0, 0.45);
    float bodyAlpha = 0.4 + glassRim * 0.16 + filaments * 0.36 + impactFoam * 0.2 + specAlpha;
    float alpha = clamp(entryAlpha * bodyAlpha, 0.0, 0.92);

    gl_FragColor = vec4((baseColor + upLampGlow + specular) * (1.0 - NIGHT_DIM * clamp(uUnderwaterLightIntensity, 0.0, 1.0)), alpha);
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
  #define NIGHT_DIM ${POND_CONFIG.fountain.nightDim.toFixed(2)} // the koi stay the brightest thing in the pond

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
    vec2 p = vUv * 2.0 - 1.0;
    p.y -= 0.06;
    float r = length(p);
    if (r > 0.98) discard;

    // White water churned up by the jet, breaking into drifting clumps of bubbles further out.
    // Two copies of the noise swell outward in turn, each unseen while it starts over, so the foam
    // always spreads from the jet without any ring or seam.
    vec2 age = fract(vec2(uTime * 0.8, uTime * 0.8 + 0.5));
    vec2 weight = 1.0 - abs(age * 2.0 - 1.0);
    vec2 q1 = p * (0.62 - 0.3 * age.x) + vec2(0.13, 0.71);
    vec2 q2 = p * (0.62 - 0.3 * age.y) + vec2(0.57, 0.29);
    vec4 n1 = texture2D(uNoiseTex, q1);
    vec4 n2 = texture2D(uNoiseTex, q2);
    float clump = n1.r * weight.x + n2.r * weight.y;
    float fine = texture2D(uNoiseTex, q1 * 3.0).b * weight.x + texture2D(uNoiseTex, q2 * 3.0).b * weight.y;
    float lumps = clump * 0.6 + fine * 0.4;
    float reach = exp(-r * r * 7.5) * uFlowIntensity;
    float core = exp(-r * r * 60.0);
    float edge = 0.86 - 0.62 * min(reach, 1.0);
    float foamMask = clamp(core * 0.8 + smoothstep(edge, edge + 0.2, lumps) * smoothstep(0.02, 0.3, reach), 0.0, 1.0);
    float alpha = foamMask * (0.3 + 0.24 * core) * smoothstep(0.98, 0.6, r);
    if (alpha < 0.01) discard;

    // Luminous sunlit foam harmonizing with the active mood's sky & water tint,
    // plus back-illumination from the fountain-side night fixture at evening/night.
    vec3 jadeFoam = mix(uWaterShallowColor * 1.55, uSkyReflectColor, 0.62);
    vec3 brightFoam = mix(jadeFoam, mix(uSunColor, vec3(1.0, 0.99, 0.97), 0.50), 0.55);
    float crownSparkle = pow(fine, 5.0) * foamMask * 1.1 * uGlitterStrength;
    vec3 upGlow = uUnderwaterLightColor * uUnderwaterLightIntensity * (0.12 + core * 0.12);
    vec3 flash = vec3(0.72, 0.84, 1.05) * uLightningFlash * 0.45;
    vec3 color = mix(jadeFoam, brightFoam, clamp(core + lumps * 0.6, 0.0, 1.0)) + uSunColor * crownSparkle + upGlow + flash;

    gl_FragColor = vec4(color * (1.0 - NIGHT_DIM * clamp(uUnderwaterLightIntensity, 0.0, 1.0)), alpha);
  }
`;

/**
 * Water thrown up where the jet strikes: camera-facing sprites stretched along their flight, so
 * they stay soft and round at any size. `aKind` 0 = drop, 1 = tongue of torn white water.
 */
const SPLASH_VERTEX = /* glsl */ `
  attribute vec4 aPlace; // position in the fountain's own axes, radius
  attribute vec4 aFlight; // velocity, kind
  attribute vec2 aAge; // 0 = thrown up .. 1 = fallen back, seed
  varying vec2 vP;
  varying vec3 vSide;
  varying vec3 vAlong;
  varying vec3 vView;
  varying float vKind;
  varying vec2 vAge;

  void main() {
    vec3 centre = (modelMatrix * vec4(aPlace.xyz, 1.0)).xyz;
    vec3 velocity = mat3(modelMatrix) * aFlight.xyz;
    vec3 view = normalize(cameraPosition - centre);
    vec3 along = velocity - view * dot(velocity, view);
    float speed = length(along);
    along = speed > 1e-3 ? along / speed : vec3(0.0, 0.0, -1.0);
    vec3 side = cross(along, view);

    float size = aPlace.w;
    // Drops smear by the distance flown while the eye takes them in; tongues are drawn out.
    vec2 halfSize = mix(
      vec2(size, size + speed * 0.011),
      vec2(size * (0.75 + 0.7 * aAge.x), size * (1.3 + speed * 0.75)),
      aFlight.w);
    vP = position.xy * 2.0;
    vSide = side;
    vAlong = along;
    vView = view;
    vKind = aFlight.w;
    vAge = aAge;
    vec3 world = centre + side * vP.x * halfSize.x + along * vP.y * halfSize.y;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const SPLASH_FRAGMENT = /* glsl */ `
  precision highp float;
  #define NIGHT_DIM ${POND_CONFIG.fountain.nightDim.toFixed(2)} // the koi stay the brightest thing in the pond

  uniform sampler2D uNoiseTex;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uSkyReflectColor;
  uniform vec3 uWaterShallowColor;
  uniform float uGlitterStrength;
  uniform float uUnderwaterLightIntensity;
  uniform vec3 uUnderwaterLightColor;
  uniform float uLightningFlash;

  varying vec2 vP;
  varying vec3 vSide;
  varying vec3 vAlong;
  varying vec3 vView;
  varying float vKind;
  varying vec2 vAge;

  void main() {
    float r2 = dot(vP, vP);
    if (r2 > 1.0) discard;
    vec3 n = normalize(vSide * vP.x + vAlong * vP.y + vView * sqrt(1.0 - r2));
    vec3 h = normalize(normalize(uSunDir) + vView);
    float spec = pow(max(dot(n, h), 0.0), 60.0) * (1.1 + 0.9 * uGlitterStrength);
    float rim = r2 * r2;

    vec3 white = mix(uSkyReflectColor, mix(uSunColor, vec3(1.0, 0.99, 0.97), 0.55), 0.55);
    vec3 glass = mix(uWaterShallowColor * 1.4, uSkyReflectColor, 0.55);
    vec3 color;
    float alpha;
    if (vKind < 0.5) {
      // A drop: clear in the middle, bright at the rim and where it mirrors the sun.
      color = mix(glass, white, 0.35 + 0.55 * rim) + uSunColor * spec;
      alpha = clamp(0.4 + 0.4 * rim + spec, 0.0, 0.95) * smoothstep(1.0, 0.72, r2);
    } else {
      // A tongue of water: widest at its foot, torn into threads and holes as it rises and falls.
      float taper = mix(1.0, 0.42, vP.y * 0.5 + 0.5);
      float across = vP.x / taper;
      float body = smoothstep(1.0, 0.35, across * across) * smoothstep(1.0, 0.55, vP.y * vP.y);
      vec2 tuv = vec2(vP.x * 0.16, vP.y * 0.09 - vAge.x * 0.1) + vec2(vAge.y, vAge.y * 7.31);
      float torn = texture2D(uNoiseTex, tuv).r * 0.6 + texture2D(uNoiseTex, tuv * 3.0).g * 0.4;
      float hole = 0.22 + 0.5 * vAge.x;
      float water = body * smoothstep(hole, hole + 0.2, torn);
      color = mix(glass, white, 0.35 + 0.6 * torn) + uSunColor * spec * 0.35;
      alpha = water * 0.54 * smoothstep(0.0, 0.12, vAge.x) * smoothstep(1.0, 0.55, vAge.x);
    }
    if (alpha < 0.01) discard;
    color += uUnderwaterLightColor * uUnderwaterLightIntensity * (0.1 + 0.12 * rim);
    color += vec3(0.75, 0.86, 1.08) * uLightningFlash * 0.5;
    gl_FragColor = vec4(color * (1.0 - NIGHT_DIM * clamp(uUnderwaterLightIntensity, 0.0, 1.0)), alpha);
  }
`;

const GRAVITY = 9.8;
/** Downward slope of the spout toward the water (radians). */
const SPOUT_SLOPE = 0.33;
/** Culm nodes along the spout, as shares of its length from the open mouth. */
const BAMBOO_NODES = [0.24, 0.45, 0.66, 0.87];

/** Merges transformed stones into one mesh with the attributes the granite shader reads. */
class StoneMerger {
  private readonly positions: number[] = [];
  private readonly occ: number[] = [];
  private readonly stone: number[] = [];
  private readonly indices: number[] = [];

  public add(shape: RockShape, matrix: THREE.Matrix4, color: THREE.Color): void {
    const pos = shape.geometry.attributes.position as THREE.BufferAttribute;
    const index = shape.geometry.index!;
    const first = this.occ.length;
    const p = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      this.positions.push(p.x, p.y, p.z);
      this.occ.push(shape.occlusion[i]);
      this.stone.push(color.r, color.g, color.b, 0.55);
    }
    for (let i = 0; i < index.count; i++) this.indices.push(first + index.getX(i));
  }

  public build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('aOcc', new THREE.Float32BufferAttribute(this.occ, 1));
    geo.setAttribute('aStone', new THREE.Float32BufferAttribute(this.stone, 4));
    geo.setIndex(this.indices);
    geo.computeVertexNormals();
    return geo;
  }
}

/**
 * Traditional Japanese garden bamboo fountain (*kakehi* spout nestled in mossy river stones).
 *
 * Placed in the top-right corner (`+X, -Z`), balancing the lotus-blossom lily pad clusters and
 * staying completely clear of the bottom-right HUD and primary mobile feeding touch area.
 *
 * Rendering split (preserves PondEngine 2-pass HDR pipeline):
 * - `underwaterGroup` -> Pass 1 (`underwaterScene`): submerged wet stone footings and
 *   sun-offset pond-bed shadows (naturally refracted by the fountain's own outgoing ripples).
 * - `surfaceGroup` -> Pass 2 (`surfaceScene`): mossy river boulders, a long bamboo
 *   *kakehi* culm with a slant-cut mouth, parabolic Linear HDR pouring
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
  private readonly splashPlace: THREE.InstancedBufferAttribute;
  private readonly splashFlight: THREE.InstancedBufferAttribute;
  private readonly splashAge: THREE.InstancedBufferAttribute;
  private readonly droplets: SplashDroplet[] = [];

  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpSunCol = new THREE.Color();
  private readonly tmpSkyCol = new THREE.Color();
  private readonly tmpShallowCol = new THREE.Color();
  private readonly tmpDeepCol = new THREE.Color();
  private readonly tmpUnderCol = new THREE.Color();
  private readonly tmpSubStoneCol = new THREE.Color();
  private readonly tmpSunDir = new THREE.Vector3();
  private static readonly SUB_STONE_TINT = new THREE.Color(0x7c8072);

  /** Local +Z distance from the corner anchor to the exact plunge impact point on y = 0. */
  private readonly localImpactZ = 1.37;
  private readonly localSpoutTipZ = 0.85;
  /** Height of the water's centre line where it leaves the spout's mouth. */
  private readonly localLipY = 0.77;
  private stoneMesh!: THREE.Mesh;

  private anchorX = 0;
  private anchorZ = 0;
  private yaw = -0.78;
  private bedDepth: number = POND_CONFIG.bedDepth;
  private sunOffsetX = -0.35;
  private sunOffsetZ = 0.35;

  private pulseTimer = 0.08;
  private bubbleTimer = 0.14;
  /** How far the water has run down the stream (0..1, wraps). */
  private flowDistance = 0;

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
      color: new THREE.Color(mood.waterDeepColor).lerp(new THREE.Color(0x7c8072), 0.35),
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
        uFlow: { value: 0 },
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
        uFlowIntensity: { value: POND_CONFIG.fountain.foamStrength },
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
      vertexShader: SPLASH_VERTEX,
      fragmentShader: SPLASH_FRAGMENT,
      uniforms: {
        uNoiseTex: { value: noiseTexture },
        uWaterShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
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
    const pieces = POND_CONFIG.fountain.dropletCount + POND_CONFIG.fountain.tongueCount;
    const dynamic = (size: number): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(new Float32Array(pieces * size), size).setUsage(
        THREE.DynamicDrawUsage,
      );
    this.splashPlace = dynamic(4);
    this.splashFlight = dynamic(4);
    this.splashAge = dynamic(2);
    this.buildSplash(pieces);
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
    // the raised culm while the stones still run off both screen edges.
    const [insetX, insetZ] = isPortrait
      ? POND_CONFIG.fountain.insetPortrait
      : POND_CONFIG.fountain.insetLandscape;
    this.anchorX = bounds.topHalfWidth - insetX;
    this.anchorZ = bounds.topZ + insetZ;
    this.yaw = isPortrait ? -0.76 : -0.78;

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

    // One steady pour: the distance run is added up (never time × a varying speed, which made the
    // water run backwards) and wrapped.
    this.flowDistance = (this.flowDistance + dt * cfg.streamRunsPerSecond * 0.5) % 1;

    const cosYaw = Math.cos(this.yaw);
    const sinYaw = Math.sin(this.yaw);
    this.greeneryUniforms.uTime.value = elapsedTime;
    this.greeneryUniforms.uWind.value
      .set(this.windDirX * cosYaw - this.windDirZ * sinYaw, this.windDirX * sinYaw + this.windDirZ * cosYaw)
      .multiplyScalar(this.windStrength);

    this.streamMaterial.uniforms.uFlow.value = this.flowDistance;
    this.foamMaterial.uniforms.uTime.value = elapsedTime;

    const dirX = this.disturbanceState.flowDirX;
    const dirZ = this.disturbanceState.flowDirZ;
    const perpX = -dirZ;
    const perpZ = dirX;

    // 1. Periodic organic splash pulses feeding net-zero chirped ring trains into RippleSimulation.
    this.pulseTimer -= dt;
    if (this.pulseTimer <= 0) {
      this.pulseTimer = THREE.MathUtils.lerp(cfg.pulseIntervalMin, cfg.pulseIntervalMax, Math.random());

      // Tiny jitter around the plunge core creates realistic overlapping multi-center ring textures.
      const jitterAlong = (Math.random() - 0.5) * 2 * cfg.pulseScatter;
      const jitterSide = (Math.random() - 0.5) * 2 * cfg.pulseScatter;
      const px = this.disturbanceState.impactX + dirX * jitterAlong + perpX * jitterSide;
      const pz = this.disturbanceState.impactZ + dirZ * jitterAlong + perpZ * jitterSide;

      const size = THREE.MathUtils.lerp(cfg.splashSizeMin, cfg.splashSizeMax, Math.random());
      const strength =
        THREE.MathUtils.lerp(cfg.splashStrengthMin, cfg.splashStrengthMax, Math.random());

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
      callbacks.onBubbleSpawn(bx, bz, dirX, dirZ, 1);
    }

    // 3. Step 3D ballistic airborne splash droplets around the impact crown.
    for (let i = 0; i < this.droplets.length; i++) {
      const d = this.droplets[i];
      d.life += dt;
      d.vy -= GRAVITY * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;

      if (d.y <= 0.004 || d.life >= d.maxLife) {
        // Occasional larger satellite droplet landing outside the core sparks a tiny crisp ring.
        if (d.rippleEligible && d.y <= 0.004) {
          const distFromCore = Math.hypot(d.x, d.z - this.localImpactZ);
          if (distFromCore > 0.18 && Math.random() < 0.1) {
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

      this.splashPlace.setXYZW(i, d.x, d.y, d.z, d.scale);
      this.splashFlight.setXYZW(i, d.vx, d.vy, d.vz, d.tongue ? 1 : 0);
      this.splashAge.setXY(i, Math.min(d.life / d.maxLife, 1), d.seed);
    }
    this.splashPlace.needsUpdate = true;
    this.splashFlight.needsUpdate = true;
    this.splashAge.needsUpdate = true;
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
    (du.uWaterShallowColor.value as THREE.Color).lerp(shallowCol, lerpFactor);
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
    // Rugged boulders framing the corner bank and cradling the bamboo post:
    // [x, z, radius x, radius z, height above the water, yaw, seed].
    const boulders: readonly (readonly [number, number, number, number, number, number, number])[] = [
      [0.13, 0.2, 0.78, 0.7, 0.76, 0.4, 11], // the great corner boulder the spout lies on
      [-0.34, -0.62, 0.6, 0.52, 0.86, 1.7, 23], // behind it on the top bank
      [0.72, -0.4, 0.5, 0.46, 0.6, 2.9, 37], // behind it on the right bank
    ];

    const crowns = new StoneMerger();
    const footings = new StoneMerger();
    const place = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    boulders.forEach(([x, z, rx, rz, height, yaw, seed], i) => {
      const stone = createRockShape(seed, 1, 1, 8);
      const color = this.tmpSubStoneCol.setHex(SHORELINE_STONE_COLORS[i % SHORELINE_STONE_COLORS.length]);
      quat.setFromAxisAngle(up, yaw);
      const lift = -0.03;
      place.compose(
        new THREE.Vector3(x, lift, z),
        quat,
        new THREE.Vector3(rx / stone.footprint, (height - lift) / stone.top, rz / stone.footprint),
      );
      crowns.add(stone, place, color);
      // Matching submerged footing in Pass 1, so the ripples refract the stone's foot.
      place.compose(
        new THREE.Vector3(x * 1.08, -0.5, z * 1.08),
        quat,
        new THREE.Vector3((rx * 1.24) / stone.footprint, 0.58 / stone.top, (rz * 1.24) / stone.footprint),
      );
      footings.add(stone, place, color);
      stone.geometry.dispose();
    });

    const crownGeo = crowns.build();
    const footingGeo = footings.build();
    this.disposableGeometries.push(crownGeo, footingGeo);

    this.stoneMesh = new THREE.Mesh(crownGeo);
    this.stoneMesh.renderOrder = 14;
    this.stoneMesh.visible = false; // until it gets its material
    this.surfaceRoot.add(this.stoneMesh);

    const footingMesh = new THREE.Mesh(footingGeo, this.underwaterStoneMaterial);
    footingMesh.renderOrder = 5;
    this.underwaterRoot.add(footingMesh);
  }

  /** The corner stones wear the shoreline boulders' granite (owned by `ShorelineBoulders`). */
  public attachStoneMaterial(material: THREE.Material): void {
    this.stoneMesh.material = material;
    this.stoneMesh.visible = true;
  }

  // =========================================================================
  // Traditional Japanese Bamboo *Kakehi* Culm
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
    this.disposableMaterials.push(bambooMat, innerMat);

    // A long stout culm lying over the corner boulder: it comes out of the greenery beyond the
    // edge of the view and ends in a slant-cut mouth over the water.
    const spoutGroup = new THREE.Group();
    spoutGroup.position.set(0, 1.13, 0.08);
    // Runs down toward the water (local +Z) at about 19 degrees.
    spoutGroup.rotation.x = SPOUT_SLOPE;
    this.surfaceRoot.add(spoutGroup);

    const spoutLen = 2.2;
    const spoutFrontZ = 0.84;
    const spoutOuterR = 0.145;
    const spoutInnerR = 0.118;

    const spoutOuterGeo = this.createBeveledBambooTubeGeometry(spoutOuterR, spoutLen, 32, 20, false);
    const spoutInnerGeo = this.createBeveledBambooTubeGeometry(spoutInnerR, spoutLen, 32, 20, true, spoutOuterR);
    this.disposableGeometries.push(spoutOuterGeo, spoutInnerGeo);

    const spoutOuter = new THREE.Mesh(spoutOuterGeo, bambooMat);
    spoutOuter.position.z = spoutFrontZ - spoutLen / 2;
    spoutOuter.renderOrder = 14;
    spoutGroup.add(spoutOuter);

    const spoutInner = new THREE.Mesh(spoutInnerGeo, innerMat);
    spoutInner.position.z = spoutFrontZ - spoutLen / 2;
    spoutInner.renderOrder = 14;
    spoutGroup.add(spoutInner);

    // Sculpted bamboo culm knuckles (*fushi*) along the spout length.
    const rings = BAMBOO_NODES.map((share) =>
      new THREE.TorusGeometry(spoutOuterR + 0.001, 0.013, 8, 36).translate(0, 0, spoutFrontZ - share * spoutLen),
    );
    const nodesGeo = mergeGeometries(rings);
    for (const ring of rings) ring.dispose();
    this.disposableGeometries.push(nodesGeo);
    const nodes = new THREE.Mesh(nodesGeo, bambooMat);
    nodes.renderOrder = 14;
    spoutGroup.add(nodes);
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
    const foamGeo = new THREE.PlaneGeometry(1.16, 1.22);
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
    const lipY = this.localLipY;
    const vy0 = -0.3;
    // Solve lipY + vy0*t - 0.5*g*t^2 = -0.025 (plunge slightly below y=0 for seamless entry).
    const disc = vy0 * vy0 + 2 * g * (lipY + 0.025);
    const tImpact = (vy0 + Math.sqrt(disc)) / g;
    const vz = (this.localImpactZ - lipZ) / tImpact;

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const v0Mag = Math.hypot(vz, vy0);
    const baseRadius = POND_CONFIG.fountain.streamRadius;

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
        const back = 0.24 * (1 - u);
        cz = lipZ - back * Math.cos(SPOUT_SLOPE);
        cy = lipY + back * Math.sin(SPOUT_SLOPE);
        tz = Math.cos(SPOUT_SLOPE);
        ty = -Math.sin(SPOUT_SLOPE);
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
        const continuity = Math.sqrt(v0Mag / vMag) ** POND_CONFIG.fountain.streamThinning;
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
  private buildSplash(pieces: number): void {
    const quad = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setIndex(quad.index);
    geo.setAttribute('position', quad.attributes.position);
    geo.setAttribute('aPlace', this.splashPlace);
    geo.setAttribute('aFlight', this.splashFlight);
    geo.setAttribute('aAge', this.splashAge);
    geo.instanceCount = pieces;
    this.disposableGeometries.push(geo);

    const mesh = new THREE.Mesh(geo, this.dropletMaterial);
    mesh.renderOrder = 17;
    mesh.frustumCulled = false;
    this.surfaceRoot.add(mesh);

    for (let i = 0; i < pieces; i++) {
      const d: SplashDroplet = {
        x: 0, y: 0, z: 0, vx: 0, vy: 1, vz: 0, scale: 1, life: 0, maxLife: 1, seed: 0,
        // Tongues first: the drops are drawn over them.
        tongue: i < POND_CONFIG.fountain.tongueCount,
        rippleEligible: false,
      };
      this.respawnDroplet(d);
      // Already in full flow on the first frame.
      const t = Math.random() * d.maxLife * 0.9;
      d.life = t;
      d.x += d.vx * t;
      d.z += d.vz * t;
      d.y = Math.max(0.008, d.y + d.vy * t - 0.5 * GRAVITY * t * t);
      d.vy -= GRAVITY * t;
      this.droplets.push(d);
    }
  }

  /** Throws a piece of water up from the rim of the plunging jet, a little onward with its flow. */
  private respawnDroplet(d: SplashDroplet): void {
    const cfg = POND_CONFIG.fountain;
    const angle = Math.random() * Math.PI * 2;
    const rim = cfg.streamRadius * (0.7 + Math.random() * 0.7);
    d.x = Math.cos(angle) * rim;
    d.z = this.localImpactZ + Math.sin(angle) * rim;
    d.y = 0.01;
    // Most of it stays low; now and then a drop flies high.
    const lively = Math.random() ** 1.7;
    d.vy = THREE.MathUtils.lerp(cfg.splashUpMin, d.tongue ? cfg.tongueUpMax : cfg.splashUpMax, lively);
    const outward = (d.tongue ? 0.16 : 0.2) + Math.random() * (d.tongue ? 0.26 : 0.55);
    d.vx = Math.cos(angle) * outward;
    d.vz = Math.sin(angle) * outward + 0.12;
    d.scale = d.tongue ? 0.03 + Math.random() * 0.028 : 0.0055 + Math.random() ** 2 * 0.0125;
    d.life = 0;
    d.maxLife = (d.vy * 2) / GRAVITY + 0.02;
    d.seed = Math.random();
    d.rippleEligible = !d.tongue && d.scale > 0.012;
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
    const spoutShadowGeo = new THREE.PlaneGeometry(0.42, 1.38);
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
    /** Outer radius of the cut face closing the wall at the open lip (inner tube only). */
    rimRadius = 0,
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

      // Diagonal bevel slice at the +Z tip: the upper rim ends 0.42 units before the bottom lip.
      const maxZ = halfLen - (sinT * 0.5 + 0.5) * 0.42;
      const minZ = -halfLen;

      for (let i = 0; i <= lengthSegs; i++) {
        const v = i / lengthSegs;
        const z = THREE.MathUtils.lerp(minZ, maxZ, v);
        positions.push(cosT * radius, sinT * radius, z);
        const sign = flipNormals ? -1 : 1;
        normals.push(cosT * sign, sinT * sign, 0);
        // The hollow is shaded by its depth behind the slanted cut, not along the culm.
        uvs.push(u, flipNormals ? 1 - (maxZ - z) / length : (z + halfLen) / length);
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

    // The pale cut face of the bamboo wall round the slanted opening.
    if (rimRadius > 0) {
      const first = positions.length / 3;
      for (let j = 0; j <= radialSegs; j++) {
        const theta = (j / radialSegs) * Math.PI * 2;
        const sinT = Math.sin(theta);
        const z = halfLen - (sinT * 0.5 + 0.5) * 0.42 + 0.005;
        for (const r of [radius - 0.004, rimRadius + 0.003]) {
          positions.push(Math.cos(theta) * r, sinT * r, z);
          normals.push(0, 0.88, 0.47);
          uvs.push(j / radialSegs, 0.97);
        }
        if (j > 0) {
          const k = first + j * 2;
          indices.push(k - 2, k - 1, k, k - 1, k + 1, k);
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

    // Sun-warmed olive bamboo (the canvas top is the spout's lip: a little darker where it is wet).
    const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
    baseGrad.addColorStop(0.0, '#647c34');
    baseGrad.addColorStop(0.3, '#7d9646');
    baseGrad.addColorStop(0.66, '#869c4c');
    baseGrad.addColorStop(0.88, '#738b3e');
    baseGrad.addColorStop(1.0, '#647c34');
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
        ? `rgba(206, 214, 142, ${0.07 + rand() * 0.1})`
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
    for (const ny of BAMBOO_NODES) {
      const y = ny * h;
      ctx.fillStyle = 'rgba(224, 222, 172, 0.55)';
      ctx.fillRect(0, y - 6, w, 5);
      ctx.fillStyle = 'rgba(38, 42, 18, 0.72)';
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
    // Pale where the cut catches the sun, sinking into brown shade inside the culm.
    grad.addColorStop(0.0, '#dccb9c');
    grad.addColorStop(0.035, '#c4ab76');
    grad.addColorStop(0.09, '#86693c');
    grad.addColorStop(0.18, '#33240f');
    grad.addColorStop(1.0, '#1d1408');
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
