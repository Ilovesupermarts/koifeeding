import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset } from '../types/pond';
import { OVERHEAD_LIGHT_GLSL, glslFloat as f, type OverheadLightUniforms } from './overheadLightGlsl';
import { RIPPLE_STATE_GLSL } from './rippleStateGlsl';

const COLD = POND_CONFIG.winter.water;
const FALL = POND_CONFIG.autumn.water;
const v3 = (c: readonly number[]): string => `vec3(${c.map(f).join(', ')})`;

/**
 * Uniforms shared (by reference) by every pond-floor material: the natural pond bed, the
 * submerged rocks and the water plants. `PondBed` owns them and updates them once per frame /
 * atmosphere change; `PondRocks` and `WaterPlants` reuse the same uniform objects, so the whole
 * underwater habitat is lit, caustic-patterned and water-veiled identically.
 */
export interface UnderwaterShadingUniforms extends OverheadLightUniforms {
  uTime: THREE.IUniform<number>;
  uDeepColor: THREE.IUniform<THREE.Color>;
  uShallowColor: THREE.IUniform<THREE.Color>;
  uSunColor: THREE.IUniform<THREE.Color>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uCausticStrength: THREE.IUniform<number>;
  uCausticFocus: THREE.IUniform<number>;
  uCausticGain: THREE.IUniform<number>;
  uCausticDim: THREE.IUniform<number>;
  uCausticSunShift: THREE.IUniform<number>;
  uHalfSize: THREE.IUniform<THREE.Vector2>;
  uNoiseTex: THREE.IUniform<THREE.Texture>;
  uRippleMap: THREE.IUniform<THREE.Texture>;
  uRippleDeriv: THREE.IUniform<THREE.Texture | null>;
  uRippleTexel: THREE.IUniform<THREE.Vector2>;
  uRippleEncoded: THREE.IUniform<number>;
  uWaterSpan: THREE.IUniform<THREE.Vector2>;
  uWaves: THREE.IUniform<THREE.Texture>;
  uWaveSlope: THREE.IUniform<THREE.Vector2>;
  uCloudShadowStrength: THREE.IUniform<number>;
  uCloudOffset: THREE.IUniform<THREE.Vector2>;
  uLightningFlash: THREE.IUniform<number>;
  /** 0 .. 1 as the garden turns to winter (`AtmosphereState.winterMix`); declared only by shaders that use it. */
  uWinterMix: THREE.IUniform<number>;
  /** `AtmosphereState.autumnMix`, likewise. */
  uAutumnMix: THREE.IUniform<number>;
}

export function createUnderwaterShadingUniforms(
  halfWidth: number,
  halfHeight: number,
  waterSpanX: number,
  waterSpanZ: number,
  rippleTexture: THREE.Texture,
  rippleTexel: THREE.Vector2,
  rippleEncoded: boolean,
  mood: MoodPreset,
  overheadLight: OverheadLightUniforms,
  noiseTexture: THREE.Texture,
  wavesTexture: THREE.Texture,
  sharedCloudOffset: THREE.Vector2,
): UnderwaterShadingUniforms {
  return {
    uTime: { value: 0 },
    uDeepColor: { value: new THREE.Color(mood.waterDeepColor) },
    uShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
    uSunColor: { value: new THREE.Color(mood.sunColor) },
    uSunDir: { value: new THREE.Vector3(...mood.sunDirection).normalize() },
    uCausticStrength: { value: mood.causticStrength },
    uCausticFocus: { value: POND_CONFIG.ripple.causticFocus },
    uCausticGain: { value: POND_CONFIG.ripple.causticGain },
    uCausticDim: { value: POND_CONFIG.ripple.causticDim },
    uCausticSunShift: { value: POND_CONFIG.ripple.causticSunShift },
    uHalfSize: { value: new THREE.Vector2(halfWidth, halfHeight) },
    uNoiseTex: { value: noiseTexture },
    uRippleMap: { value: rippleTexture },
    uRippleDeriv: { value: null },
    // Shared by reference with RippleSimulation, which updates it in place on resize.
    uRippleTexel: { value: rippleTexel },
    uRippleEncoded: { value: rippleEncoded ? 1.0 : 0.0 },
    uWaterSpan: { value: new THREE.Vector2(waterSpanX, waterSpanZ) },
    uWaves: { value: wavesTexture },
    uWaveSlope: { value: new THREE.Vector2(POND_CONFIG.waterWaves.calmSlope, POND_CONFIG.waterWaves.facets.calmSlope) },
    uCloudShadowStrength: { value: 0.15 },
    // Shared by reference with PondEngine so water & floor cloud shadows stay in sync.
    uCloudOffset: { value: sharedCloudOffset },
    uLightningFlash: { value: 0.0 },
    uWinterMix: { value: 0 },
    uAutumnMix: { value: 0 },
    ...overheadLight,
  };
}

/** Bit-exact cell hash `hash22()` (no sin/fract hashes: they leave seams on phones). */
export const CELL_HASH_GLSL = /* glsl */ `
  // Exact power-of-2 integer-polynomial hash (0.00390625 = 2^-8 is bit-exact in binary float,
  // all intermediates stay exact integers << 2^24 -> zero FMA/precision cell-boundary seams).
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
`;

/**
 * Shared GLSL for everything lying on or growing from the pond floor. Declares the uniforms of
 * `UnderwaterShadingUniforms` (including the overhead light's) and provides:
 * - `hash22()`: bit-exact power-of-2 integer-polynomial `mod256` cell hash (no sin/fract hashes).
 * - `texFbm()`: hardware-filtered periodic FBM from the shared `uNoiseTex`.
 * - `cloudSunMaskAt()`: drifting cloud shadows synced with `WaterSurface`.
 * - `ambientCaustic()`: optical sunlight caustics focused by the live `WaterWaves` surface tilt.
 * - `liveRippleCaustic()`: caustics focused by the live GPU ripple field (via 1-tap `uRippleDeriv`
 *   in HalfFloat mode, or 9-tap fallback in UnsignedByte mode).
 * - `floorDayLight()`: the shared sun/water-tint lighting and depth veil for pond-floor albedo.
 */
export const UNDERWATER_SHADING_GLSL = /* glsl */ `
  uniform float uTime;
  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform float uCausticStrength;
  uniform float uCausticFocus;
  uniform float uCausticGain;
  uniform float uCausticDim;
  uniform float uCausticSunShift;
  uniform vec2 uHalfSize;
  uniform sampler2D uNoiseTex;
  uniform sampler2D uRippleMap;
  #ifdef RIPPLE_DERIV
    uniform sampler2D uRippleDeriv;
  #endif
  uniform vec2 uRippleTexel;
  uniform float uRippleEncoded;
  uniform vec2 uWaterSpan;
  uniform sampler2D uWaves;
  uniform vec2 uWaveSlope;
  uniform float uCloudShadowStrength;
  uniform vec2 uCloudOffset;
  uniform float uLightningFlash;
  uniform float uWinterMix; // 0 .. 1 winter
  uniform float uAutumnMix; // 0 .. 1 autumn
  ${OVERHEAD_LIGHT_GLSL}
  ${CELL_HASH_GLSL}

  // Hardware-filtered C2-smooth periodic FBM from shared uNoiseTex (zero grid-cutoff artifacts).
  float texFbm(vec2 p) {
    vec4 s1 = texture2D(uNoiseTex, p * 0.075);
    vec4 s2 = texture2D(uNoiseTex, p * 0.15 + vec2(0.41, 0.27));
    return s1.r * 0.40 + s1.g * 0.30 + s2.g * 0.20 + s2.b * 0.10;
  }

  ${RIPPLE_STATE_GLSL}

  float sampleRipple(vec2 uv) {
    return unpackState(texture2D(uRippleMap, clamp(uv, 0.002, 0.998)), uRippleEncoded).r;
  }

  // Isotropic 9-point curvature so thin rings focus into round caustic lines.
  // HalfFloat mode reads precomputed curvature from uRippleDeriv.a (1 fetch instead of 9).
  float rippleCausticSample(vec2 uv) {
  #ifdef RIPPLE_DERIV
    return -texture2D(uRippleDeriv, clamp(uv, 0.002, 0.998)).a * 1.08;
  #else
    vec2 tx = vec2(uRippleTexel.x * 1.2, 0.0);
    vec2 ty = vec2(0.0, uRippleTexel.y * 1.2);
    float c = sampleRipple(uv);
    float axial = sampleRipple(uv - tx) + sampleRipple(uv + tx) +
                  sampleRipple(uv - ty) + sampleRipple(uv + ty);
    float diag = sampleRipple(uv - tx - ty) + sampleRipple(uv + tx - ty) +
                 sampleRipple(uv - tx + ty) + sampleRipple(uv + tx + ty);
    return c - (0.20 * axial + 0.05 * diag);
  #endif
  }

  // Drifting overhead cloud shadow (1 = full sun), synced with WaterSurface's uCloudOffset.
  float cloudSunMaskAt(vec2 xz) {
    vec4 cc1 = texture2D(uNoiseTex, xz * 0.022 - uCloudOffset);
    vec4 cc2 = texture2D(uNoiseTex, xz * 0.044 - uCloudOffset * 2.0 + vec2(0.31, -0.17));
    float cloudPatch = cc1.r * 0.48 + cc1.a * 0.24 + cc2.g * 0.20 + cc2.b * 0.08;
    return mix(1.0, 0.42 + 0.58 * smoothstep(0.32, 0.74, cloudPatch), uCloudShadowStrength);
  }

  // Sun reaching the floor in broad drifting patches between calm shaded pockets (0..1), damped
  // under the boughs along the left edge.
  float sunPatchAt(vec2 xz) {
    float broad = texFbm(xz * 0.21 + vec2(uTime * 0.006, 3.7 - uTime * 0.005));
    float patches = smoothstep(0.42, 0.66, broad + (texFbm(xz * 0.62 + vec2(4.1, uTime * 0.01)) - 0.5) * 0.3);
    float open = smoothstep(-0.95, -0.35, xz.x / max(uHalfSize.x, 0.1));
    return patches * mix(0.25, 1.0, open);
  }

  // Projects an underwater point p to the ripple/wave UV where the camera sightline meets y = 0,
  // shifted gently along the sunlight direction.
  vec2 surfaceWaveUv(vec3 p) {
    float depth = max(0.2, -p.y);
    float viewCross = cameraPosition.y / max(cameraPosition.y - p.y, 0.001);
    vec2 viewXZ = cameraPosition.xz + (p.xz - cameraPosition.xz) * viewCross;
    vec2 surfaceXZ = viewXZ + (uSunDir.xz / max(uSunDir.y, 0.35)) * depth * uCausticSunShift;
    return vec2(
      surfaceXZ.x / max(uWaterSpan.x, 0.1) + 0.5,
      0.5 - surfaceXZ.y / max(uWaterSpan.y, 0.1)
    );
  }

  // Physical wave-driven optical caustics from WaterWaves.target: negative divergence of the
  // 36-wave surface tilt + 16 fine facets focuses sunlight into organic, curving bright ribbons
  // synchronized with the live water surface (no Voronoi polygonal cells).
  float waveCausticAtUv(vec2 uv) {
    vec2 stepUv = vec2(0.085) / max(uWaterSpan, vec2(0.1));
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
    float focus = cMacro * 0.42 + cFine * 0.16;
    float focused = 1.0 / max(1.0 - focus * 0.54, 0.24) - 1.0;
    return pow(clamp(focused * 0.54, 1e-5, 1.55), 1.45);
  }

  // Chromatic wave caustics for the pond floor in 4 taps (warm-gold crest cores, cool-aqua flanks).
  vec3 waveCausticRGB(vec3 p) {
    vec2 uv = surfaceWaveUv(p);
    vec2 stepUv = vec2(0.085) / max(uWaterSpan, vec2(0.1));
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
    float focus = cMacro * 0.42 + cFine * 0.16;
    // Slight directional prism split between red and blue across refracting slopes.
    vec2 sunProj = normalize(uSunDir).xz;
    float slant = dot(tR + tL + tD + tU, sunProj) * 0.25 / max(uWaveSlope.x, 0.008);
    vec3 fRGB = vec3(focus + slant * 0.055, focus, focus - slant * 0.055);
    vec3 focused = 1.0 / max(vec3(1.0) - fRGB * 0.54, vec3(0.24)) - 1.0;
    return pow(clamp(focused * 0.54, vec3(1e-5), vec3(1.55)), vec3(1.45));
  }

  float ambientCaustic(vec3 p) {
    if (uCausticStrength < 0.01) return 0.0;
    return waveCausticAtUv(surfaceWaveUv(p)) * sunPatchAt(p.xz);
  }

  // Caustics focused by the live ripple field above point p. liveDim (<= 1) darkens the
  // defocused gaps between bright lines.
  vec3 liveRippleCaustic(vec3 p, out float liveDim) {
    if (uCausticStrength < 0.005 && uLampLevel < 0.005 && uLightningFlash < 0.005) {
      liveDim = 1.0;
      return vec3(0.0);
    }
    vec2 sunProj = normalize(uSunDir).xz;
    vec2 rUv = surfaceWaveUv(p);
    // Ripple UV v runs toward world -Z, so flip the sun's Z when offsetting in ripple UV.
    vec2 rDisp = vec2(sunProj.x, -sunProj.y) * uRippleTexel * 0.35;
    float lensR = rippleCausticSample(rUv + rDisp);
    float lensG = rippleCausticSample(rUv);
    float lensB = rippleCausticSample(rUv - rDisp);
    vec3 focusGain = 1.0 / max(1.0 - vec3(lensR, lensG, lensB) * uCausticFocus, vec3(0.12)) - 1.0;
    liveDim = 1.0 - clamp(-focusGain.g, 0.0, 1.0) * uCausticDim;
    return clamp(focusGain, 0.0, 3.0) * uCausticGain;
  }

  // Edge-of-pond shade (0 open middle .. 1 deep under the banks), filled in by the overhead light.
  float bankShadeAt(vec2 xz) {
    vec2 normPos = xz / max(uHalfSize, vec2(0.1));
    return smoothstep(0.55, 1.40, length(normPos)) * (1.0 - ${f(POND_CONFIG.overheadLight.evenness)} * uLampShare);
  }

  // Daylight reaching a floor surface through the water: albedo lit by water-filtered sunlight
  // (wrap-diffuse on slopes, ambient occlusion in crevices), blended with the water's own tint
  // by depth so deep surfaces sink into the jade water while raised rocks and plants read clearer.
  vec3 floorDayLight(vec3 albedo, vec3 p, vec3 N, float ao, float tintVar) {
    float depth = max(0.0, -p.y);
    vec3 waterTint = mix(uDeepColor, uShallowColor, 0.42 + 0.34 * tintVar);
    float ndl = clamp(dot(N, normalize(uSunDir)) * 0.55 + 0.45, 0.0, 1.0);
    float slopeLight = mix(0.5, 1.08, ndl) * mix(1.0, 0.62, clamp(-N.y, 0.0, 1.0));
    vec3 light = (0.8 * mix(1.0, 0.342, uNight) + waterTint * 1.55) * slopeLight * ao;
    float clarity = mix(0.84, 0.64, smoothstep(0.4, 2.6, depth));
    // Spring water keeps the green of daylight best.
    vec3 filtered = albedo * light * mix(vec3(0.88, 1.0, 0.86), vec3(1.0), uNight);
    if (uWinterMix > 0.0) {
      // Cold, clear water: less green, and paler for what sleeps on the floor.
      vec3 cold = albedo * light * vec3(${COLD.filter.map(f).join(', ')});
      cold = mix(cold, dot(cold, vec3(0.3, 0.55, 0.15)) * vec3(${COLD.grey.map(f).join(', ')}), ${f(COLD.fade)});
      filtered = mix(filtered, cold, uWinterMix * (1.0 - uNight));
    }
    if (uAutumnMix > 0.0) {
      filtered = mix(filtered, albedo * light * ${v3(FALL.filter)}, uAutumnMix * (1.0 - uNight));
      clarity = mix(clarity, 1.0 - (1.0 - clarity) * ${f(FALL.veil)}, uAutumnMix * (1.0 - uNight));
    }
    filtered *= mix(vec3(1.0), vec3(${POND_CONFIG.overheadLight.nightSkyTint.map(f).join(', ')}), uLampWarmth);
    return mix(waterTint * (0.62 + 0.2 * ao), filtered, clarity) * uSkyLight;
  }
`;
