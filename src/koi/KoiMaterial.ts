import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset } from '../types/pond';

const SPINE_NODES = POND_CONFIG.koi.spineSegments;

/**
 * Shared GLSL spline evaluator sampling the live 12-node world-space spine chain
 * via smooth Catmull-Rom interpolation.
 *
 * Returns position `P` and forward tangent `F` (pointing toward head/snout, -ds direction).
 */
const GLSL_SPINE_EVAL = /* glsl */ `
  uniform vec3 uSpinePos[${SPINE_NODES}];

  vec3 getNode(int idx) {
    int c = clamp(idx, 0, ${SPINE_NODES - 1});
    // WebGL1/2 safe constant-bounded lookup.
    for (int i = 0; i < ${SPINE_NODES}; i++) {
      if (i == c) return uSpinePos[i];
    }
    return uSpinePos[0];
  }

  void sampleSpine(float s, out vec3 pos, out vec3 forward) {
    float fIdx = clamp(s, 0.0, 0.9999) * float(${SPINE_NODES - 1});
    int i1 = int(floor(fIdx));
    float t = fract(fIdx);

    vec3 p0 = getNode(i1 - 1);
    vec3 p1 = getNode(i1);
    vec3 p2 = getNode(i1 + 1);
    vec3 p3 = getNode(i1 + 2);

    float t2 = t * t;
    float t3 = t2 * t;

    // Catmull-Rom position
    pos = 0.5 * (
      (2.0 * p1) +
      (-p0 + p2) * t +
      (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
      (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
    );

    // Analytic derivative dp/dt points from snout (0) -> tail (1), so forward = -dp/dt.
    vec3 dp = 0.5 * (
      (-p0 + p2) +
      2.0 * (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t +
      3.0 * (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t2
    );
    float dpLen = length(dp);
    forward = dpLen > 0.0001 ? normalize(-dp) : vec3(0.0, 0.0, 1.0);
  }
`;

const KOI_VERTEX = /* glsl */ `
  attribute float aSpine;
  attribute float aFinMask;
  attribute float aFinSide;
  attribute float aFinSpan;

  uniform float uScale;
  uniform float uFinFold;
  uniform float uFinRowPhase;
  uniform float uTailFlutterPhase;

  ${GLSL_SPINE_EVAL}

  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec3 vWorldPos;
  varying float vFinMask;

  void main() {
    vUv = uv;
    vFinMask = aFinMask;

    // 1. Evaluate smooth world-space curved spine center and local orthonormal frame (R, U, F).
    float spineSample = aSpine;

    // Pectoral fins fold gracefully backward during fast bursts and flare outward when gliding/braking!
    float lx = position.x;
    float ly = position.y;
    float lz = position.z;

    if (abs(aFinSide) > 0.5) {
      float sweep = uFinFold * aFinSpan;
      lx *= (1.0 - sweep * 0.28);
      spineSample = clamp(spineSample + sweep * 0.065, 0.05, 0.98);

      // Gentle alternating pectoral fin feathering/rowing for balance.
      float rowAngle = uFinRowPhase + aFinSide * 1.15;
      spineSample = clamp(spineSample + sin(rowAngle) * 0.024 * aFinSpan, 0.05, 0.98);
      ly += cos(rowAngle) * 0.014 * aFinSpan;
    } else if (aSpine > 0.69 && aFinMask > 0.15) {
      // Silky secondary ribbon flutter on the trailing tips of the forked caudal tail fin.
      lx += sin(uTailFlutterPhase - aFinSpan * 2.2) * 0.042 * aFinSpan * aFinSpan;
    }

    vec3 spineCenter;
    vec3 forward;
    sampleSpine(spineSample, spineCenter, forward);

    // Orthonormal frame aligned to world up so the koi stays upright naturally while curving in XZ & pitching in Y.
    vec3 worldUp = vec3(0.0, 1.0, 0.0);
    vec3 right = normalize(cross(worldUp, forward));
    vec3 up = normalize(cross(forward, right));

    // Place vertex directly in curved world space!
    vec3 worldPos = spineCenter
      + right * (lx * uScale)
      + up * (ly * uScale)
      + forward * (lz * uScale);

    // Transform local normal & forward tangent cleanly into the curved spine frame.
    vec3 worldNormal = normalize(right * normal.x + up * normal.y + forward * normal.z);

    vWorldPos = worldPos;
    vNormal = worldNormal;
    vTangent = forward;

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const KOI_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform sampler2D uMap;
  uniform sampler2D uScaleNormalMap;
  uniform float uTime;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uWaterDeepColor;
  uniform vec3 uWaterShallowColor;
  uniform float uCausticStrength;
  uniform float uExposure;
  uniform float uMetallic;

  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec3 vWorldPos;
  varying float vFinMask;

  vec2 hash22(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p) * 43758.5453);
  }

  // Delicate Voronoi cellular caustics matching PondBed.
  float voronoiCaustic(vec2 p, float t) {
    vec2 n = floor(p);
    vec2 f = fract(p);
    float d1 = 8.0;
    float d2 = 8.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        o = 0.5 + 0.42 * sin(t * 0.9 + 6.2831 * o);
        vec2 r = g + o - f;
        float d = dot(r, r);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    float ridge = clamp(sqrt(d2) - sqrt(d1), 0.0, 1.0);
    return pow(clamp(1.0 - ridge * 2.8, 0.0, 1.0), 4.2);
  }

  void main() {
    vec4 tex = texture2D(uMap, vUv);
    if (tex.a < 0.035) discard;

    // 1. Perturb curved surface normal with micro-scale normal map for realistic wet scale sparkle.
    vec3 Nbase = normalize(gl_FrontFacing ? vNormal : -vNormal);
    vec3 T = normalize(vTangent - Nbase * dot(vTangent, Nbase));
    vec3 B = normalize(cross(Nbase, T));
    vec3 mapN = texture2D(uScaleNormalMap, vUv).xyz * 2.0 - 1.0;
    float bumpStrength = mix(0.42, 0.18, step(0.15, vFinMask));
    vec3 N = normalize(Nbase + (B * mapN.x + T * mapN.y) * bumpStrength);

    vec3 L = normalize(uSunDir);
    vec3 V = normalize(vec3(0.0, 1.0, 0.05));

    // 2. Plump 3D cylindrical volume shading (strong natural limb darkening along rounded flanks).
    float ndotl = dot(N, L) * 0.5 + 0.5;
    float domeWrap = pow(clamp(Nbase.y * 0.58 + 0.42, 0.12, 1.0), 0.85);
    float finFlat = step(0.15, vFinMask);
    float volumeShade = mix(domeWrap, 0.86, finFlat);

    vec3 diffuse = tex.rgb * (0.34 + 0.72 * ndotl) * volumeShade;

    // Subtle organic subsurface warmth on shallow dorsal edges.
    float rim = pow(1.0 - clamp(dot(Nbase, V), 0.0, 1.0), 2.5);
    vec3 sss = tex.rgb * uSunColor * rim * 0.12 * (1.0 - finFlat * 0.5);

    // Wet glossy skin & individual micro-scale specular highlights.
    vec3 H = normalize(L + V);
    float shininess = mix(48.0, 88.0, uMetallic);
    float specAmt = mix(0.24, 0.48, uMetallic) * (1.0 - finFlat * 0.75);
    vec3 spec = uSunColor * pow(max(dot(N, H), 0.0), shininess) * specAmt;

    // 3. Soft dancing underwater Voronoi caustics projected onto the koi's back.
    float depth = max(0.0, -vWorldPos.y);
    float causticMask = smoothstep(0.03, 0.22, depth) * (1.0 - smoothstep(1.15, 2.0, depth));
    float caust = voronoiCaustic(vWorldPos.xz * 1.15 + vec2(uTime * 0.07, uTime * 0.05), uTime);
    vec3 causticLight = uSunColor * caust * uCausticStrength * causticMask * 0.34 * (1.0 - finFlat * 0.5);

    vec3 lit = (diffuse + sss + spec + causticLight) * uExposure;

    // 4. Authentic dark-olive murky pond turbidity falloff (Beer-Lambert depth absorption):
    //    Deep cruising koi recede moodily into the olive depths; rising koi burst vividly into view!
    float turbidity = clamp(1.0 - exp(-depth * 1.08), 0.0, 0.80);
    vec3 waterVeil = mix(uWaterShallowColor * 0.92, uWaterDeepColor * 0.88, clamp(depth * 0.75, 0.0, 1.0));
    vec3 finalColor = mix(lit, waterVeil, turbidity);

    // Glistening wet highlight when a koi's arched back breaks right near the water surface to feed.
    float surfaceProximity = 1.0 - smoothstep(0.0, 0.20, depth);
    finalColor += uSunColor * pow(max(dot(N, H), 0.0), 120.0) * surfaceProximity * 0.42 * (1.0 - finFlat);

    // Gossamer fin translucency softens further in deeper water.
    float finAlpha = tex.a * mix(0.82, 0.48, turbidity);
    float alpha = mix(1.0, finAlpha, finFlat);

    gl_FragColor = vec4(finalColor, alpha);
  }
`;

const SHADOW_VERTEX = /* glsl */ `
  attribute float aSpine;

  uniform float uScale;
  uniform float uBedY;
  uniform vec2 uSunOffset;

  ${GLSL_SPINE_EVAL}

  varying vec2 vUv;
  varying float vOpacity;

  void main() {
    vUv = uv;

    vec3 spineCenter;
    vec3 forward;
    sampleSpine(aSpine, spineCenter, forward);

    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), forward));
    float heightAboveBed = max(0.08, spineCenter.y - uBedY);

    // Project each spine cross-section down onto the pond bed, softening and widening with height.
    float spread = uScale * (0.95 + heightAboveBed * 0.16);
    vec3 bedPos = vec3(
      spineCenter.x + uSunOffset.x * heightAboveBed * 0.38,
      uBedY + 0.055,
      spineCenter.z + uSunOffset.y * heightAboveBed * 0.38
    );
    bedPos += right * (position.x * spread);

    vOpacity = clamp(0.56 - heightAboveBed * 0.13, 0.18, 0.52);

    gl_Position = projectionMatrix * viewMatrix * vec4(bedPos, 1.0);
  }
`;

const SHADOW_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;
  varying float vOpacity;

  void main() {
    // Soft organic feathered silhouette along ribbon width (vUv.x) and ends (vUv.y).
    float across = abs(vUv.x - 0.5) * 2.0;
    float edgeSoft = smoothstep(1.0, 0.12, across);
    float tipSoft = smoothstep(0.0, 0.10, vUv.y) * smoothstep(1.0, 0.82, vUv.y);
    float alpha = edgeSoft * tipSoft * vOpacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(0.015, 0.035, 0.022, alpha);
  }
`;

/**
 * Creates a spline-skinned ShaderMaterial for an individual koi.
 */
export function createKoiMaterial(
  texture: THREE.Texture,
  scaleNormalMap: THREE.Texture,
  spineUniformArray: THREE.Vector3[],
  scale: number,
  mood: MoodPreset,
  metallic: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: KOI_VERTEX,
    fragmentShader: KOI_FRAGMENT,
    uniforms: {
      uSpinePos: { value: spineUniformArray },
      uScale: { value: scale },
      uFinFold: { value: 0.2 },
      uFinRowPhase: { value: 0 },
      uTailFlutterPhase: { value: 0 },
      uMap: { value: texture },
      uScaleNormalMap: { value: scaleNormalMap },
      uTime: { value: 0 },
      uSunColor: { value: new THREE.Color(mood.sunColor) },
      uSunDir: { value: new THREE.Vector3(...mood.sunDirection).normalize() },
      uWaterDeepColor: { value: new THREE.Color(mood.waterDeepColor) },
      uWaterShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
      uCausticStrength: { value: mood.causticStrength },
      uExposure: { value: mood.exposure },
      uMetallic: { value: metallic },
    },
    transparent: true,
    depthWrite: true,
    side: THREE.DoubleSide,
  });
}

/**
 * Creates a spline-deformed pond-bed shadow material that curves in exact synchrony
 * with each koi's flexible 12-joint spine.
 */
export function createKoiShadowMaterial(
  spineUniformArray: THREE.Vector3[],
  scale: number,
  bedY: number,
  sunOffset: THREE.Vector2,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SHADOW_VERTEX,
    fragmentShader: SHADOW_FRAGMENT,
    uniforms: {
      uSpinePos: { value: spineUniformArray },
      uScale: { value: scale },
      uBedY: { value: bedY },
      uSunOffset: { value: sunOffset.clone() },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}
