import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset } from '../types/pond';
import { NIGHT_LIGHTING_GLSL } from './nightLightingGlsl';

/**
 * Uniforms shared (by reference) by every pond-floor material: the natural pond bed, the
 * submerged rocks and the water plants. `PondBed` owns them and updates them once per frame /
 * atmosphere change; `PondRocks` and `WaterPlants` reuse the same uniform objects, so the whole
 * underwater habitat is lit, caustic-patterned and water-veiled identically.
 */
export interface UnderwaterShadingUniforms {
  [name: string]: THREE.IUniform;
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
  uRippleTexel: THREE.IUniform<THREE.Vector2>;
  uRippleEncoded: THREE.IUniform<number>;
  uWaterSpan: THREE.IUniform<THREE.Vector2>;
  uCloudShadowStrength: THREE.IUniform<number>;
  uCloudOffset: THREE.IUniform<THREE.Vector2>;
  uLightningFlash: THREE.IUniform<number>;
  uUnderwaterLightIntensity: THREE.IUniform<number>;
  uUnderwaterLightColor: THREE.IUniform<THREE.Color>;
  uUnderwaterLightPos: THREE.IUniform<readonly THREE.Vector3[]>;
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
  underwaterLightPositions: readonly THREE.Vector3[],
  noiseTexture: THREE.Texture,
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
    // Shared by reference with RippleSimulation, which updates it in place on resize.
    uRippleTexel: { value: rippleTexel },
    uRippleEncoded: { value: rippleEncoded ? 1.0 : 0.0 },
    uWaterSpan: { value: new THREE.Vector2(waterSpanX, waterSpanZ) },
    uCloudShadowStrength: { value: 0.15 },
    // Shared by reference with PondEngine so water & floor cloud shadows stay in sync.
    uCloudOffset: { value: sharedCloudOffset },
    uLightningFlash: { value: 0.0 },
    uUnderwaterLightIntensity: { value: 0.0 },
    uUnderwaterLightColor: { value: new THREE.Color(POND_CONFIG.nightLighting.colorDusk) },
    uUnderwaterLightPos: { value: underwaterLightPositions },
  };
}

/**
 * Shared GLSL for everything lying on or growing from the pond floor. Declares the uniforms of
 * `UnderwaterShadingUniforms` (including the night-lighting chunk) and provides:
 * - `hash22()`: bit-exact power-of-2 integer-polynomial `mod256` cell hash (no sin/fract hashes).
 * - `texFbm()`: hardware-filtered periodic FBM from the shared `uNoiseTex`.
 * - `cloudSunMaskAt()`: drifting cloud shadows synced with `WaterSurface`.
 * - `ambientCaustic()`: soft domain-warped Voronoi sun caustics.
 * - `liveRippleCaustic()`: caustics focused by the live GPU ripple field, sampled where the
 *   viewer's line of sight crosses the surface (so floor rings sit under the surface rings).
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
  uniform vec2 uRippleTexel;
  uniform float uRippleEncoded;
  uniform vec2 uWaterSpan;
  uniform float uCloudShadowStrength;
  uniform vec2 uCloudOffset;
  uniform float uLightningFlash;
  ${NIGHT_LIGHTING_GLSL}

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

  // Hardware-filtered C2-smooth periodic FBM from shared uNoiseTex (zero grid-cutoff artifacts).
  float texFbm(vec2 p) {
    vec4 s1 = texture2D(uNoiseTex, p * 0.075);
    vec4 s2 = texture2D(uNoiseTex, p * 0.15 + vec2(0.41, 0.27));
    return s1.r * 0.40 + s1.g * 0.30 + s2.g * 0.20 + s2.b * 0.10;
  }

  float sampleRipple(vec2 uv) {
    float raw = texture2D(uRippleMap, clamp(uv, 0.002, 0.998)).r;
    return mix(raw, (raw - 0.5) * 2.0, uRippleEncoded);
  }

  // Isotropic 9-point curvature (same weights as the solver) so thin rings focus into round lines.
  float rippleCausticSample(vec2 uv) {
    vec2 tx = vec2(uRippleTexel.x * 1.2, 0.0);
    vec2 ty = vec2(0.0, uRippleTexel.y * 1.2);
    float c = sampleRipple(uv);
    float axial = sampleRipple(uv - tx) + sampleRipple(uv + tx) +
                  sampleRipple(uv - ty) + sampleRipple(uv + ty);
    float diag = sampleRipple(uv - tx - ty) + sampleRipple(uv + tx - ty) +
                 sampleRipple(uv - tx + ty) + sampleRipple(uv + tx + ty);
    return c - (0.20 * axial + 0.05 * diag);
  }

  // Drifting overhead cloud shadow (1 = full sun), synced with WaterSurface's uCloudOffset.
  float cloudSunMaskAt(vec2 xz) {
    vec4 cc1 = texture2D(uNoiseTex, xz * 0.022 - uCloudOffset);
    vec4 cc2 = texture2D(uNoiseTex, xz * 0.044 - uCloudOffset * 2.0 + vec2(0.31, -0.17));
    float cloudPatch = cc1.r * 0.48 + cc1.a * 0.24 + cc2.g * 0.20 + cc2.b * 0.08;
    return mix(1.0, 0.42 + 0.58 * smoothstep(0.32, 0.74, cloudPatch), uCloudShadowStrength);
  }

  // Organic fluid Voronoi sunlight caustics with liquid domain warping.
  float voronoiCaustic(vec2 p, float t) {
    vec2 warp = vec2(
      sin(p.y * 1.65 + t * 0.62) + cos((p.x + p.y) * 0.95 - t * 0.44),
      cos(p.x * 1.55 - t * 0.56) + sin((p.x - p.y) * 0.90 + t * 0.50)
    ) * 0.34;
    p += warp;
    vec2 n = floor(p);
    vec2 f = fract(p);
    float d1 = 8.0;
    float d2 = 8.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        o = 0.5 + 0.44 * sin(t * 0.84 + 6.2831 * o);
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
    return pow(clamp(1.0 - ridge * 3.7, 0.0, 1.0), 2.8);
  }

  // Soft dappled sun caustics (single sample: cheap enough for rocks & plants).
  // Sun reaching the floor in broad drifting patches between calm shaded pockets (0..1), damped
  // under the boughs along the left edge.
  float sunPatchAt(vec2 xz) {
    float broad = texFbm(xz * 0.21 + vec2(uTime * 0.006, 3.7 - uTime * 0.005));
    float patches = smoothstep(0.46, 0.66, broad + (texFbm(xz * 0.62 + vec2(4.1, uTime * 0.01)) - 0.5) * 0.3);
    float open = smoothstep(-0.95, -0.35, xz.x / max(uHalfSize.x, 0.1));
    return patches * mix(0.25, 1.0, open);
  }

  float ambientCaustic(vec3 p) {
    float c = voronoiCaustic(p.xz * 0.9 + vec2(uTime * 0.047, uTime * 0.04), uTime);
    return c * sunPatchAt(p.xz);
  }

  // Caustics focused by the live ripple field above point p. liveDim (<= 1) darkens the
  // defocused gaps between bright lines.
  vec3 liveRippleCaustic(vec3 p, out float liveDim) {
    vec2 sunProj = normalize(uSunDir).xz;
    float depth = max(0.2, -p.y);
    float viewCross = cameraPosition.y / max(cameraPosition.y - p.y, 0.001);
    vec2 viewXZ = cameraPosition.xz + (p.xz - cameraPosition.xz) * viewCross;
    vec2 surfaceXZ = viewXZ + (uSunDir.xz / max(uSunDir.y, 0.35)) * depth * uCausticSunShift;
    vec2 rUv = vec2(
      surfaceXZ.x / max(uWaterSpan.x, 0.1) + 0.5,
      0.5 - surfaceXZ.y / max(uWaterSpan.y, 0.1)
    );
    // Ripple UV v runs toward world -Z, so flip the sun's Z when offsetting in ripple UV.
    vec2 rDisp = vec2(sunProj.x, -sunProj.y) * uRippleTexel * 0.35;
    float lensR = rippleCausticSample(rUv + rDisp);
    float lensG = rippleCausticSample(rUv);
    float lensB = rippleCausticSample(rUv - rDisp);
    vec3 focusGain = 1.0 / max(1.0 - vec3(lensR, lensG, lensB) * uCausticFocus, vec3(0.12)) - 1.0;
    liveDim = 1.0 - clamp(-focusGain.g, 0.0, 1.0) * uCausticDim;
    return clamp(focusGain, 0.0, 3.0) * uCausticGain;
  }

  // Edge-of-pond shade (0 open middle .. 1 deep under the banks).
  float bankShadeAt(vec2 xz) {
    vec2 normPos = xz / max(uHalfSize, vec2(0.1));
    return smoothstep(0.55, 1.40, length(normPos));
  }

  // Daylight reaching a floor surface through the water: albedo lit by water-filtered sunlight
  // (wrap-diffuse on slopes, ambient occlusion in crevices), blended with the water's own tint
  // by depth so deep surfaces sink into the jade water while raised rocks and plants read clearer.
  vec3 floorDayLight(vec3 albedo, vec3 p, vec3 N, float ao, float tintVar, float nightOn) {
    float depth = max(0.0, -p.y);
    vec3 waterTint = mix(uDeepColor, uShallowColor, 0.42 + 0.34 * tintVar);
    float ndl = clamp(dot(N, normalize(uSunDir)) * 0.55 + 0.45, 0.0, 1.0);
    float slopeLight = mix(0.5, 1.08, ndl) * mix(1.0, 0.62, clamp(-N.y, 0.0, 1.0));
    vec3 light = (0.8 * mix(1.0, 0.342, nightOn) + waterTint * 1.55) * slopeLight * ao;
    float clarity = mix(0.84, 0.64, smoothstep(0.4, 2.6, depth));
    // Spring water keeps the green of daylight best.
    vec3 filtered = albedo * light * mix(vec3(0.88, 1.0, 0.86), vec3(1.0), nightOn);
    return mix(waterTint * (0.62 + 0.2 * ao), filtered, clarity);
  }
`;
