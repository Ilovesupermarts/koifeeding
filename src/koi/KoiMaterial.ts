import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset } from '../types/pond';
import { OVERHEAD_LIGHT_GLSL, glslFloat as f, type OverheadLightUniforms } from '../utils/overheadLightGlsl';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { KOI_CAUDAL_ROLL, KOI_MOUTH_CENTER } from './KoiGeometry';

const SPINE_NODES = POND_CONFIG.koi.spineSegments;
const OL = POND_CONFIG.overheadLight;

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
  varying float vFinSpan;
  varying float vEye;

  void main() {
    vUv = uv;
    vFinMask = aFinMask;
    vFinSpan = aFinSpan;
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
  uniform sampler2D uNoiseTex;
  uniform sampler2D uWaves;
  uniform vec2 uWaveSlope;
  uniform vec2 uWaterSpan;
  uniform vec2 uHalfSize;
  uniform float uRippleEncoded;
  uniform float uCausticSunShift;
  uniform float uCloudShadowStrength;
  uniform vec2 uCloudOffset;
  uniform float uTime;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uWaterDeepColor;
  uniform vec3 uWaterShallowColor;
  uniform float uCausticStrength;
  uniform float uExposure;
  uniform float uMetallic;
  uniform float uLightningFlash;

  ${OVERHEAD_LIGHT_GLSL}

  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec3 vWorldPos;
  varying float vFinMask;
  varying float vFinSpan;
  varying float vEye;

  // Synced with PondBed & WaterSurface: drifting overhead cloud shadows.
  float koiCloudMask(vec2 xz) {
    vec4 cc1 = texture2D(uNoiseTex, xz * 0.022 - uCloudOffset);
    vec4 cc2 = texture2D(uNoiseTex, xz * 0.044 - uCloudOffset * 2.0 + vec2(0.31, -0.17));
    float patchVal = cc1.r * 0.48 + cc1.a * 0.24 + cc2.g * 0.20 + cc2.b * 0.08;
    return mix(1.0, 0.56 + 0.44 * smoothstep(0.32, 0.74, patchVal), uCloudShadowStrength);
  }

  // Soft dappled shade under the overhanging left-bank maple & ginkgo boughs (fades when lamp leads).
  float koiCanopyMask(vec2 xz) {
    float leftZone = 1.0 - smoothstep(-0.95, -0.25, xz.x / max(uHalfSize.x, 0.1));
    vec4 n = texture2D(uNoiseTex, xz * 0.14 + vec2(uTime * 0.004, -uTime * 0.003));
    float dapple = smoothstep(0.30, 0.72, n.r * 0.65 + n.g * 0.35);
    float shade = mix(1.0, 0.66 + 0.34 * dapple, leftZone * (1.0 - 0.85 * uLampShare));
    return shade;
  }

  // Synced wave-driven optical caustics from WaterWaves.target (matches the floor below).
  float koiWaveCaustic(vec3 p) {
    float depth = max(0.12, -p.y);
    float viewCross = cameraPosition.y / max(cameraPosition.y - p.y, 0.001);
    vec2 viewXZ = cameraPosition.xz + (p.xz - cameraPosition.xz) * viewCross;
    vec2 surfaceXZ = viewXZ + (uSunDir.xz / max(uSunDir.y, 0.35)) * depth * uCausticSunShift;
    vec2 uv = vec2(
      surfaceXZ.x / max(uWaterSpan.x, 0.1) + 0.5,
      0.5 - surfaceXZ.y / max(uWaterSpan.y, 0.1)
    );
    vec2 stepUv = vec2(0.08) / max(uWaterSpan, vec2(0.1));
    vec4 wL = texture2D(uWaves, clamp(uv - vec2(stepUv.x, 0.0), 0.004, 0.996));
    vec4 wR = texture2D(uWaves, clamp(uv + vec2(stepUv.x, 0.0), 0.004, 0.996));
    vec4 wD = texture2D(uWaves, clamp(uv - vec2(0.0, stepUv.y), 0.004, 0.996));
    vec4 wU = texture2D(uWaves, clamp(uv + vec2(0.0, stepUv.y), 0.004, 0.996));
    vec2 tL = mix(wL.rg, (wL.rg - 0.5) * 0.5, uRippleEncoded);
    vec2 tR = mix(wR.rg, (wR.rg - 0.5) * 0.5, uRippleEncoded);
    vec2 tD = mix(wD.rg, (wD.rg - 0.5) * 0.5, uRippleEncoded);
    vec2 tU = mix(wU.rg, (wU.rg - 0.5) * 0.5, uRippleEncoded);
    vec2 fL = mix(wL.ba, wL.ba - 0.5, uRippleEncoded);
    vec2 fR = mix(wR.ba, wR.ba - 0.5, uRippleEncoded);
    vec2 fD = mix(wD.ba, wD.ba - 0.5, uRippleEncoded);
    vec2 fU = mix(wU.ba, wU.ba - 0.5, uRippleEncoded);
    float cMacro = -((tR.x - tL.x) + (tD.y - tU.y)) / max(uWaveSlope.x, 0.008);
    float cFine  = -((fR.x - fL.x) + (fD.y - fU.y)) / max(uWaveSlope.y, 0.04);
    float focus = cMacro * 0.40 + cFine * 0.18;
    float focused = 1.0 / max(1.0 - focus * 0.52, 0.26) - 1.0;
    return pow(clamp(focused * 0.50, 1e-5, 1.4), 1.5);
  }

  // A direction, or another one where there is none: on the edge of a fold two sides of a fin can
  // cancel out. One pixel that is not a number goes black through the bloom, and the screen with it.
  vec3 unitOr(vec3 v, vec3 otherwise) {
    return dot(v, v) > 1e-12 ? normalize(v) : otherwise;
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
    vec3 Nbase = unitOr(gl_FrontFacing ? vNormal : -vNormal, vec3(0.0, 1.0, 0.0));
    vec3 T = unitOr(vTangent - Nbase * dot(vTangent, Nbase), Nbase.zxy);
    vec3 B = unitOr(cross(Nbase, T), Nbase.yzx);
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

    // Real pond daylight modulation: drifting clouds + dappled shade under the left canopy.
    float pondSunMask = koiCloudMask(vWorldPos.xz) * koiCanopyMask(vWorldPos.xz);

    // Smooth plump 3D cylindrical volume shading + delicate sunlit translucency on outer fin edges.
    float ndotl = dot(N, L) * 0.5 + 0.5;
    float domeWrap = pow(clamp(Nbase.y * 0.58 + 0.42, 0.18, 1.0), 0.85);
    float volumeShade = mix(mix(domeWrap, 0.98, finFlat), 0.92, vEye);
    float lightTerm = mix(0.38 + 0.68 * ndotl, 0.52 + 0.52 * ndotl, finFlat);
    vec3 diffuse = skinColor * lightTerm * volumeShade * mix(1.0, pondSunMask, 0.58);
    // Subtle gossamer sunlit scatter along outer fin margins (fades at night).
    float finRim = finFlat * smoothstep(0.25, 0.95, vFinSpan) * (1.0 - uNight * 0.85);
    diffuse += skinColor * uSunColor * finRim * 0.14 * pondSunMask * (1.0 - deepMurk * 0.5);

    // Wet specular highlights fade smoothly with depth and gleam crisply at the surface.
    vec3 H = normalize(L + V);
    float specDepthAtten = exp(-depth * 2.5);
    float shininess = mix(52.0, 92.0, uMetallic);
    float specAmt = mix(0.20, 0.36, uMetallic) * (1.0 - finFlat * 0.75) * specDepthAtten;
    vec3 spec = uSunColor * pow(max(dot(N, H), 1e-5), shininess) * specAmt * pondSunMask;
    // Wet glassy eye bead: tight bright catchlight + soft sheen.
    spec += uSunColor * vEye * (pow(max(dot(N, H), 1e-5), 140.0) * 1.35 + pow(max(dot(N, H), 1e-5), 18.0) * 0.12) * exp(-depth * 1.6);

    // 3. Sunlit wave-driven caustics across submerged koi backs (0.08..1.75m), skipped at night.
    float causticMask = smoothstep(0.05, 0.24, depth) * (1.0 - smoothstep(1.35, 2.15, depth));
    vec3 causticLight = vec3(0.0);
    if (uCausticStrength > 0.01 && causticMask > 0.01) {
      float caust = koiWaveCaustic(vWorldPos);
      causticLight = uSunColor * caust * uCausticStrength * causticMask * pondSunMask * 0.36 * (1.0 - finFlat * 0.45);
    }

    // 3b. The overhead light (POND_CONFIG.overheadLight) shows each koi's true colours wherever it
    //     swims, with a wet sheen across the scales (brighter on metallic ogon/platinum skin) and a
    //     glow through the fins. Dim light desaturates colour, so night skin gets a vibrance lift to
    //     keep kohaku reds and yamabuki golds rich.
    vec3 lampOnKoi = vec3(0.0);
    if (uLampLevel > 0.005) {
      float skinLuma = dot(skinColor, vec3(0.299, 0.587, 0.114));
      vec3 vivid = max(mix(vec3(skinLuma), skinColor, 1.0 + ${f(OL.koiVibrance)} * uNight), 0.0);

      // Only part of the night's amber: whites stay white, reds red.
      vec3 lampTint = mix(vec3(1.0), uLampColor, mix(1.0, ${f(OL.koiWarmth)}, uLampWarmth));
      // The water over a koi turns the light to indigo, as it does for the floor below it.
      lampTint = mix(uLampDeepColor, lampTint, mix(1.0, exp(-depth * ${f(OL.koiIndigo)}), uLampWarmth)) * uLampLevel;
      float facing = clamp(dot(N, LAMP_DIR) * 0.6 + 0.4, 0.0, 1.0);
      vec3 bodyLight = lampTint * mix(facing * volumeShade, 0.82, finFlat * 0.5);

      float ndh = max(dot(N, normalize(LAMP_DIR + V)), 1e-5);
      float sheen = (pow(ndh, mix(16.0, 28.0, uMetallic)) * 0.32 + pow(ndh, 96.0) * 0.85)
                  * mix(0.55, 1.2, uMetallic) * (1.0 - finFlat * 0.75);
      // Metallic skin reflects in its own hue; matte skin gives a clear white wet sheen.
      vec3 sheenTint = mix(vec3(1.0), vivid * 1.4 + 0.25, uMetallic * 0.6);

      lampOnKoi = vivid * bodyLight * ${f(OL.koiGain)}
                + (sheenTint * sheen * ${f(OL.koiSheenGain)} + vivid * finFlat * ${f(OL.koiFinGlow)})
                  * lampTint;
      lampOnKoi *= exp(-depth * ${f(OL.koiDepthAbsorb)});
    }

    vec3 lightningKoi = (skinColor * 0.35 + vec3(0.24, 0.34, 0.46) * specDepthAtten) * uLightningFlash * 0.55;

    // At night the daylight base shading fades to a dim moonlit remainder; the overhead light leads.
    vec3 lit = (diffuse * uSkyLight * mix(1.0, ${f(OL.koiNightBase)}, uNight) + spec + causticLight) * uExposure
             + lampOnKoi + lightningKoi;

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
      lit * mix(vec3(1.0), spectralTransmit, mix(0.62, 0.42, uNight)),
      waterVeil,
      turbidity * (1.0 - uNight * ${f(OL.koiVeilClear)})
    );

    // 5. Crisp wet surface-break sheen & meniscus rim when rising to gulp pellets.
    float wetCrownSpec = pow(max(dot(N, H), 1e-5), 120.0) * emergence * 0.42 * (1.0 - finFlat) * pondSunMask;
    float meniscusRim = pow(1.0 - clamp(dot(Nbase, V), 0.0, 0.99999), 2.8) * emergence * 0.18 * (1.0 - finFlat);
    finalColor += uSunColor * (wetCrownSpec + meniscusRim);

    // Subtle soft body opacity blend in deepest water & luminous translucent fin blades.
    float bodyAlpha = mix(1.0, 0.90, smoothstep(1.25, 2.25, depth));
    float finAlpha = tex.a * mix(0.94, 0.68, turbidity);
    float alpha = mix(bodyAlpha, finAlpha, finFlat);

    gl_FragColor = vec4(finalColor, alpha);
  }
`;

/**
 * Creates a spline-skinned ShaderMaterial for an individual koi with dramatic underwater
 * depth distinction, surface emergence gloss, micro-scale normal lighting, synced wave caustics,
 * and pond cloud/canopy dappled shade.
 */
export function createKoiMaterial(
  texture: THREE.Texture,
  scaleNormalMap: THREE.Texture,
  spineUniformArray: THREE.Vector3[],
  scale: number,
  mood: MoodPreset,
  metallic: number,
  overheadLight: OverheadLightUniforms,
  floorUniforms: UnderwaterShadingUniforms,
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
      uNoiseTex: floorUniforms.uNoiseTex,
      uWaves: floorUniforms.uWaves,
      uWaveSlope: floorUniforms.uWaveSlope,
      uWaterSpan: floorUniforms.uWaterSpan,
      uHalfSize: floorUniforms.uHalfSize,
      uRippleEncoded: floorUniforms.uRippleEncoded,
      uCausticSunShift: floorUniforms.uCausticSunShift,
      uCloudShadowStrength: floorUniforms.uCloudShadowStrength,
      uCloudOffset: floorUniforms.uCloudOffset,
      uTime: { value: 0 },
      uSunColor: { value: new THREE.Color(mood.sunColor) },
      uSunDir: { value: new THREE.Vector3(...mood.sunDirection).normalize() },
      uWaterDeepColor: { value: new THREE.Color(mood.waterDeepColor) },
      uWaterShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
      uCausticStrength: { value: mood.causticStrength },
      uExposure: { value: mood.exposure },
      uMetallic: { value: metallic },
      ...overheadLight,
      uLightningFlash: { value: 0.0 },
    },
    transparent: true,
    depthWrite: true,
    side: THREE.DoubleSide,
    // Colour blends as usual. Alpha is wiped where a koi is (1 everywhere else): the water reads the
    // koi's silhouette from it (`WaterSurface`, 4c).
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
}
