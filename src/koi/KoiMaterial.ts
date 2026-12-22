import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset } from '../types/pond';
import { NIGHT_LIGHTING_GLSL, glslFloat as f } from '../utils/nightLightingGlsl';
import { KOI_CAUDAL_ROLL, KOI_MOUTH_CENTER } from './KoiGeometry';

const SPINE_NODES = POND_CONFIG.koi.spineSegments;
const NL = POND_CONFIG.nightLighting;

/**
 * Shared GLSL spline evaluator sampling the live 12-node world-space spine chain
 * via smooth Catmull-Rom interpolation.
 */
const GLSL_SPINE_EVAL = /* glsl */ `
  uniform vec3 uSpinePos[${SPINE_NODES}];

  vec3 getNode(int idx) {
    int c = clamp(idx, 0, ${SPINE_NODES - 1});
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

    pos = 0.5 * (
      (2.0 * p1) +
      (-p0 + p2) * t +
      (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
      (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
    );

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
  uniform float uMouthOpen;

  ${GLSL_SPINE_EVAL}

  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec3 vWorldPos;
  varying float vFinMask;
  varying float vEye;

  void main() {
    vUv = uv;
    vFinMask = aFinMask;
    vEye = step(2.5, aFinSide);

    float spineSample = aSpine;
    float lx = position.x;
    float ly = position.y;
    float lz = position.z;

    if (aFinSide > 2.5) {
      // Eyes: rigid beads riding on the head.
    } else if (aFinSide > 1.5) {
      // Mouth disc: collapses to a point when closed, opens into a round "O" when gulping.
      float open = uMouthOpen;
      lx *= open;
      ly = ${KOI_MOUTH_CENTER.y.toFixed(4)} + (ly - ${KOI_MOUTH_CENTER.y.toFixed(4)}) * open;
      lz = ${KOI_MOUTH_CENTER.z.toFixed(4)} + (lz - ${KOI_MOUTH_CENTER.z.toFixed(4)}) * open + open * 0.014;
    } else if (abs(aFinSide) > 0.7) {
      // Pectoral (|1.0|) & pelvic (|0.8|) fans: paddle gently, fold back against the body on fast rushes.
      float isPectoral = step(0.9, abs(aFinSide));
      float side = sign(aFinSide);
      float sweep = uFinFold * aFinSpan;
      lx = side * (abs(lx) - (abs(lx) - 0.09) * sweep * mix(0.22, 0.38, isPectoral));
      spineSample = clamp(spineSample + sweep * mix(0.028, 0.055, isPectoral), 0.04, 0.98);

      float rowAngle = uFinRowPhase + side * 1.15 + (1.0 - isPectoral) * 1.9;
      float rowAmp = mix(0.010, 0.020, isPectoral) * aFinSpan;
      spineSample = clamp(spineSample + sin(rowAngle) * rowAmp, 0.04, 0.98);
      ly += cos(rowAngle) * 0.012 * aFinSpan;
      // Soft trailing-edge ripple across the membrane.
      ly += sin(uFinRowPhase * 1.7 + uv.x * 40.0) * 0.004 * aFinSpan * aFinSpan;
    } else if (abs(aFinSide - 0.5) < 0.1) {
      // Caudal fin: an UPRIGHT fin (ly = signed lobe height). Roll it about the body axis so the
      // fork reads from above as a narrow streamer, twisting with each tail stroke, then add a
      // silky lateral lag that trails the body wave with the lobes rippling independently.
      float r = aFinSpan;
      float h = ly * (1.0 - uFinFold * 0.16 * r);
      float lobe = sign(h) * smoothstep(0.0, 0.06, abs(h));
      float stroke = sin(uTailFlutterPhase - r * 2.6 - 0.7);
      float roll = ${KOI_CAUDAL_ROLL.toFixed(3)} + 0.12 * sin(uTailFlutterPhase - r * 1.8 - 1.2);
      lx = lx + sin(roll) * h;
      ly = cos(roll) * h;
      lx += stroke * 0.060 * r * r;
      lx += sin(uTailFlutterPhase * 1.35 - r * 5.2 + lobe * 1.4) * 0.014 * r * r;
      spineSample = clamp(spineSample - abs(stroke) * 0.012 * r * r, 0.0, 1.0);
    } else if (abs(aFinSide - 0.25) < 0.1) {
      // Delicate lateral ribbon sway along the dorsal crest so it reads gracefully from top-down.
      lx += sin(uTailFlutterPhase - aSpine * 4.4) * 0.020 * aFinSpan;
    } else if (aSpine < 0.035) {
      // Lips & barbels push forward and pout open around the mouth when feeding.
      float lipK = (1.0 - smoothstep(0.0, 0.035, aSpine)) * uMouthOpen;
      lz += lipK * 0.018;
      lx *= 1.0 + lipK * 0.16;
      ly = mix(ly, ${KOI_MOUTH_CENTER.y.toFixed(4)} + (ly - ${KOI_MOUTH_CENTER.y.toFixed(4)}) * 1.16, lipK);
    }

    vec3 spineCenter;
    vec3 forward;
    sampleSpine(spineSample, spineCenter, forward);

    vec3 worldUp = vec3(0.0, 1.0, 0.0);
    vec3 right = normalize(cross(worldUp, forward));
    vec3 up = normalize(cross(forward, right));

    vec3 worldPos = spineCenter
      + right * (lx * uScale)
      + up * (ly * uScale)
      + forward * (lz * uScale);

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
  uniform float uLightningFlash;

  ${NIGHT_LIGHTING_GLSL}

  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec3 vWorldPos;
  varying float vFinMask;
  varying float vEye;

  float mod256(float x) {
    return x - floor(x * 0.00390625) * 256.0;
  }

  vec2 hash22(vec2 p) {
    float px = mod256(p.x);
    float py = mod256(p.y);
    float u = mod256(2.0 * px * px + 37.0 * px + 17.0);
    float v = mod256(2.0 * py * py + 53.0 * py + 29.0);
    float uvSum = u + v;
    float uvDiff = u - v;
    float m1 = mod256(2.0 * uvSum * uvSum + 71.0 * u + 113.0 * v + 41.0);
    float m2 = mod256(2.0 * uvDiff * uvDiff + 97.0 * v + 43.0 * u + 83.0);
    return vec2(m1, m2) * 0.00390625;
  }

  float voronoiCaustic(vec2 p, float t) {
    vec2 warp = vec2(sin(p.y * 1.4 + t * 0.6), cos(p.x * 1.3 - t * 0.5)) * 0.20;
    p += warp;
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
    return pow(clamp(1.0 - ridge * 2.9, 0.0, 1.0), 4.4);
  }

  void main() {
    vec4 tex = texture2D(uMap, vUv);
    if (tex.a < 0.035) discard;

    // Per-fragment water depth (y <= 0). When a koi pitches upward to feed, its snout/crown
    // emerges vividly right at the surface while its rear torso & tail stay veiled in deep olive!
    float depth = max(0.0, -vWorldPos.y);
    float finFlat = step(0.15, vFinMask);

    // Smooth surface-emergence curve (1.0 right at the water meniscus, 0.0 below 0.36m).
    float emergence = 1.0 - smoothstep(0.015, 0.36, depth);
    // Deep murky-water softness curve (0.0 near surface -> 1.0 deep near pond bed).
    float deepMurk = smoothstep(0.25, 1.85, depth);

    // 1. Micro-scale normal perturbation (crisp near surface, softened by murky water at depth).
    vec3 Nbase = normalize(gl_FrontFacing ? vNormal : -vNormal);
    vec3 T = normalize(vTangent - Nbase * dot(vTangent, Nbase));
    vec3 B = normalize(cross(Nbase, T));
    vec3 mapN = texture2D(uScaleNormalMap, vUv).xyz * 2.0 - 1.0;
    // Scales are tiny on screen at normal pond zoom: fade their relief as texels shrink below a pixel
    // so the body reads as smooth wet skin with a soft sheen instead of a crosshatched mesh.
    float texelsPerPixel = max(fwidth(vUv.x), fwidth(vUv.y)) * 1024.0;
    float scaleDetail = 1.0 - smoothstep(1.2, 3.2, texelsPerPixel) * 0.75;
    float bumpStrength = mix(0.2 * scaleDetail, 0.16, finFlat) * (1.0 - deepMurk * 0.60) * (1.0 - vEye);
    vec3 N = normalize(Nbase + (B * mapN.x + T * mapN.y) * bumpStrength);

    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);

    // 2. Underwater color & contrast softening (clear spring water Mie scattering).
    float luma = dot(tex.rgb, vec3(0.299, 0.587, 0.114));
    vec3 mutedAlbedo = mix(tex.rgb, vec3(luma * 0.94), deepMurk * 0.30);
    // Shallow & emerging koi retain crisp, jewel-like Nishikigoi saturation!
    vec3 skinColor = mix(mutedAlbedo, tex.rgb * (1.03 + emergence * 0.08), 1.0 - deepMurk * 0.65);

    // Smooth plump 3D cylindrical volume shading.
    float ndotl = dot(N, L) * 0.5 + 0.5;
    float domeWrap = pow(clamp(Nbase.y * 0.58 + 0.42, 0.18, 1.0), 0.85);
    float volumeShade = mix(mix(domeWrap, 0.98, finFlat), 0.92, vEye);
    float lightTerm = mix(0.38 + 0.68 * ndotl, 0.52 + 0.52 * ndotl, finFlat);
    vec3 diffuse = skinColor * lightTerm * volumeShade;

    // Wet specular highlights fade smoothly with depth and gleam crisply at the surface.
    vec3 H = normalize(L + V);
    float specDepthAtten = exp(-depth * 2.5);
    float shininess = mix(52.0, 92.0, uMetallic);
    float specAmt = mix(0.20, 0.36, uMetallic) * (1.0 - finFlat * 0.75) * specDepthAtten;
    vec3 spec = uSunColor * pow(max(dot(N, H), 0.0), shininess) * specAmt;
    // Wet glassy eye bead: tight bright catchlight + soft sheen.
    spec += uSunColor * vEye * (pow(max(dot(N, H), 0.0), 140.0) * 1.35 + pow(max(dot(N, H), 0.0), 18.0) * 0.12) * exp(-depth * 1.6);

    // 3. Sunlit dancing Voronoi caustics across submerged koi backs (0.08..1.75m).
    float causticMask = smoothstep(0.05, 0.24, depth) * (1.0 - smoothstep(1.35, 2.15, depth));
    float caust = voronoiCaustic(vWorldPos.xz * 1.15 + vec2(uTime * 0.07, uTime * 0.05), uTime);
    vec3 causticLight = uSunColor * caust * uCausticStrength * causticMask * 0.40 * (1.0 - finFlat * 0.45);

    // 3b. Designed evening/night koi-show lighting (POND_CONFIG.nightLighting):
    //     a neutral-white overhead key renders each koi's true colours wherever it swims, with a
    //     wet sheen across the scales (brighter on metallic ogon/platinum skin); the recessed
    //     perimeter wall fixtures add aqua-white rim light along the flank facing them; fins glow
    //     as the light passes through them. Dim light desaturates colour, so night skin gets a
    //     vibrance lift to keep kohaku reds and yamabuki golds rich.
    float nightOn = clamp(uUnderwaterLightIntensity, 0.0, 1.0);
    vec3 showLight = vec3(0.0);
    if (uUnderwaterLightIntensity > 0.005) {
      float skinLuma = dot(skinColor, vec3(0.299, 0.587, 0.114));
      vec3 vivid = max(mix(vec3(skinLuma), skinColor, 1.0 + ${f(NL.koiVibrance)} * nightOn), 0.0);

      vec3 K = normalize(NIGHT_KEY_DIR);
      float keyDepth = exp(-depth * ${f(NL.koiKeyDepthAbsorb)});
      float keyWrap = clamp(dot(N, K) * 0.72 + 0.28, 0.0, 1.0);
      float keyDiffuse = mix(keyWrap * volumeShade, 0.82, finFlat * 0.5);
      vec3 keyLight = vivid * keyDiffuse * ${f(NL.koiKeyGain)};

      vec3 Hk = normalize(K + V);
      float nhk = max(dot(N, Hk), 0.0);
      float sheen = (pow(nhk, mix(16.0, 28.0, uMetallic)) * 0.32 + pow(nhk, 96.0) * 0.85)
                  * mix(0.55, 1.2, uMetallic) * (1.0 - finFlat * 0.75);
      // Metallic skin reflects in its own hue; matte skin gives a clear white wet sheen.
      vec3 sheenTint = mix(vec3(1.0), vivid * 1.4 + 0.25, uMetallic * 0.6);
      vec3 sheenLight = sheenTint * sheen * ${f(NL.koiSheenGain)};

      vec3 rim = vec3(0.0);
      float flankEdge = pow(1.0 - clamp(abs(Nbase.y), 0.0, 1.0), 1.3);
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec3 toLamp;
        vec3 beam = nightFixtureBeam(vWorldPos, uUnderwaterLightPos[i], toLamp);
        float facing = clamp(dot(N, toLamp), 0.0, 1.0);
        float through = abs(dot(Nbase, toLamp));
        rim += beam * mix(facing * (0.3 + flankEdge * 0.95), 0.3 + 0.45 * through, finFlat);
      }
      vec3 rimLight = vivid * NIGHT_RIM_TINT * rim * ${f(NL.koiRimGain)};
      vec3 finGlow = vivid * finFlat * ${f(NL.koiFinGlow)};

      showLight = ((keyLight + sheenLight + finGlow) * keyDepth + rimLight)
                * uUnderwaterLightColor * uUnderwaterLightIntensity;
    }

    vec3 lightningKoi = (skinColor * 0.35 + vec3(0.24, 0.34, 0.46) * specDepthAtten) * uLightningFlash * 0.55;

    // At night the daylight base shading fades to a dim moonlit remainder; the designed light leads.
    vec3 lit = (diffuse * mix(1.0, ${f(NL.koiNightBase)}, nightOn) + spec + causticLight) * uExposure
             + showLight + lightningKoi;

    // 4. Clear spring-water spectral Beer-Lambert attenuation & depth layering:
    //    - Red light absorbs gently faster than jade/cyan with depth, just like crystal-clear water
    //    - Deep koi read as graceful, sunlit-tinted silhouettes while remaining clear and inviting
    //    - Shallow/surface koi burst into rich, jewel-like Nishikigoi patterns!
    vec3 spectralTransmit = exp(-depth * vec3(0.42, 0.20, 0.16));
    float turbidity = clamp(1.0 - exp(-depth * 0.36), 0.0, 0.44);
    vec3 waterVeil = mix(
      uWaterShallowColor * 0.94,
      uWaterDeepColor * 0.90,
      clamp(depth * 0.58, 0.0, 1.0)
    );
    // Lit koi keep their colours clear down to mid-depth at night (less veil, less red loss).
    vec3 finalColor = mix(
      lit * mix(vec3(1.0), spectralTransmit, mix(0.62, 0.42, nightOn)),
      waterVeil,
      turbidity * (1.0 - nightOn * ${f(NL.koiVeilClear)})
    );

    // 5. Crisp wet surface-break sheen & meniscus rim when rising to gulp pellets.
    float wetCrownSpec = pow(max(dot(N, H), 0.0), 120.0) * emergence * 0.42 * (1.0 - finFlat);
    float meniscusRim = pow(1.0 - clamp(dot(Nbase, V), 0.0, 1.0), 2.8) * emergence * 0.18 * (1.0 - finFlat);
    finalColor += uSunColor * (wetCrownSpec + meniscusRim);

    // Subtle soft body opacity blend in deepest water & luminous translucent fin blades.
    float bodyAlpha = mix(1.0, 0.90, smoothstep(1.25, 2.25, depth));
    float finAlpha = tex.a * mix(0.98, 0.72, turbidity);
    float alpha = mix(bodyAlpha, finAlpha, finFlat);

    gl_FragColor = vec4(finalColor, alpha);
  }
`;

const SHADOW_VERTEX = /* glsl */ `
  attribute float aSpine;

  uniform float uScale;
  uniform float uBedY;
  uniform vec2 uSunOffset;
  uniform float uShadowStrength; // direct sun left by clouds and dusk (0..1)

  ${GLSL_SPINE_EVAL}

  varying vec2 vUv;
  varying float vOpacity;
  varying float vSoftness;

  void main() {
    vUv = uv;

    vec3 spineCenter;
    vec3 forward;
    sampleSpine(aSpine, spineCenter, forward);

    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), forward));
    float heightAboveBed = max(0.08, spineCenter.y - uBedY);

    // The floor lies further from the viewer than the fish, which would pull shadows toward the
    // middle of the view and hide them behind fish near the edges. Following the line of sight
    // most of the way keeps every shadow on the side away from the sun.
    float sightline = (cameraPosition.y - uBedY) / max(cameraPosition.y - spineCenter.y, 0.1);
    float follow = mix(1.0, sightline, 0.85);
    float spread = uScale * (0.96 + heightAboveBed * 0.05) * follow;
    vec2 beside = cameraPosition.xz + (spineCenter.xz - cameraPosition.xz) * follow;
    vec3 bedPos = vec3(
      beside.x + uSunOffset.x * heightAboveBed * 0.46,
      uBedY + 0.085,
      beside.y + uSunOffset.y * heightAboveBed * 0.46
    );
    bedPos += right * (position.x * spread);
    // Lie on the gently rolling floor (same as bedUndulation() in PondHabitat.ts), never under it.
    bedPos.y += sin(bedPos.x * 0.48) * cos(bedPos.z * 0.42) * 0.14 + sin(bedPos.x * 1.1 + bedPos.z * 0.9) * 0.04;

    vOpacity = clamp(0.92 - heightAboveBed * 0.05, 0.62, 0.86) * uShadowStrength;
    vSoftness = clamp(0.18 + heightAboveBed * 0.22, 0.18, 0.72);

    gl_Position = projectionMatrix * viewMatrix * vec4(bedPos, 1.0);
  }
`;

const SHADOW_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;
  varying float vOpacity;
  varying float vSoftness;

  void main() {
    float across = abs(vUv.x - 0.5) * 2.0;
    float edgeSoft = 1.0 - smoothstep(max(0.24, 0.92 - vSoftness * 0.3), 1.0, across);
    float tipSoft = smoothstep(0.0, 0.05, vUv.y) * (1.0 - smoothstep(0.86, 1.0, vUv.y));
    float alpha = edgeSoft * tipSoft * vOpacity;
    if (alpha < 0.01) discard;
    // Near black in linear light: the old slate tone was as bright as the floor it should darken.
    gl_FragColor = vec4(0.0006, 0.0020, 0.0022, alpha);
  }
`;

/**
 * Creates a spline-skinned ShaderMaterial for an individual koi with dramatic underwater
 * depth distinction, surface emergence gloss, and micro-scale normal lighting.
 */
export function createKoiMaterial(
  texture: THREE.Texture,
  scaleNormalMap: THREE.Texture,
  spineUniformArray: THREE.Vector3[],
  scale: number,
  mood: MoodPreset,
  metallic: number,
  underwaterLightPositions: readonly THREE.Vector3[],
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
      uMouthOpen: { value: 0 },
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
      uUnderwaterLightIntensity: { value: 0.0 },
      uUnderwaterLightColor: { value: new THREE.Color(NL.colorDusk) },
      uUnderwaterLightPos: { value: underwaterLightPositions },
      uLightningFlash: { value: 0.0 },
    },
    transparent: true,
    depthWrite: true,
    side: THREE.DoubleSide,
  });
}

/**
 * Creates a spline-deformed pond-bed shadow material that curves, offsets, and softens
 * dynamically with each koi's elevation above the riverbed.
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
      uShadowStrength: { value: 1 },
      uSunOffset: { value: sunOffset.clone() },
    },
    transparent: true,
    depthWrite: false,
    // Falls over stones and plants as well as the floor (the koi themselves are drawn later).
    depthTest: false,
    side: THREE.DoubleSide,
  });
}
