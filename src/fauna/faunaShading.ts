import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/nightLightingGlsl';
import { UNDERWATER_SHADING_GLSL, type UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';

const CFG = POND_CONFIG.fauna;
const SHORE = POND_CONFIG.habitat.shoreline;

/** Light of the surface scene (shared with `ShorelineBoulders`) and the exposure the koi are lit with. */
export interface FaunaLight {
  readonly uAmbient: THREE.IUniform<THREE.Color>;
  readonly uSun: THREE.IUniform<THREE.Color>;
  readonly uExposure: THREE.IUniform<number>;
}

/**
 * Light on the animals: `dryLight()` above the water, the same as on the boulders' crowns, and
 * `sunkenLight()` under it, the same water as the koi's. Both take the night fixtures into account.
 */
export const FAUNA_LIGHT_GLSL = /* glsl */ `
  ${UNDERWATER_SHADING_GLSL}
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform float uExposure;

  vec3 dryLight(vec3 albedo, vec3 p, vec3 N, float ao, float gloss) {
    vec3 V = normalize(cameraPosition - p);
    vec3 L = normalize(uSunDir);
    vec3 slanted = normalize(L + vec3(-0.45, 0.0, -0.4) * smoothstep(0.4, 0.8, L.y));
    vec3 sun = uSun * mix(1.0, cloudSunMaskAt(p.xz), 0.6);
    vec3 light = uAmbient * (0.66 + 0.3 * N.y) * ao + sun * max(dot(N, slanted), 0.0) * mix(0.7, 1.0, ao) * 1.1;
    vec3 col = albedo * light * 0.31831;
    float ndh = max(dot(N, normalize(slanted + V)), 0.0);
    float rim = pow(1.0 - max(dot(N, V), 0.0), 4.0);
    col += (sun * (pow(ndh, 70.0) * 0.4 + pow(ndh, 14.0) * 0.035) + uAmbient * (0.02 + 0.16 * rim) * 0.31831) * gloss;
    if (uUnderwaterLightIntensity > 0.005) {
      vec3 low = vec3(p.x, p.y * 0.3, p.z);
      vec3 wash = vec3(0.0);
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec3 toLamp;
        vec3 beam = nightFixtureBeam(low, uUnderwaterLightPos[i], toLamp);
        wash += beam * (dot(N, normalize(vec3(toLamp.x, 0.25, toLamp.z))) * 0.5 + 0.5);
      }
      col += (albedo + 0.03 * gloss) * ao * uUnderwaterLightColor * uUnderwaterLightIntensity
           * (wash * ${f(SHORE.nightWashGain * 1.2)} + ${f(SHORE.nightKeyFill * 2)} * (N.y * 0.5 + 0.5));
    }
    return col;
  }

  vec3 sunkenLight(vec3 albedo, vec3 p, vec3 N, float ao, float gloss) {
    float depth = max(0.0, -p.y);
    float nightOn = clamp(uUnderwaterLightIntensity, 0.0, 1.0);
    vec3 V = normalize(cameraPosition - p);
    vec3 L = normalize(uSunDir);
    float cloud = cloudSunMaskAt(p.xz);
    float volume = pow(clamp(N.y * 0.58 + 0.42, 0.18, 1.0), 0.85);
    vec3 lit = albedo * (0.38 + 0.68 * (dot(N, L) * 0.5 + 0.5)) * volume * ao * mix(1.0, cloud, 0.35)
             * mix(1.0, ${f(POND_CONFIG.nightLighting.koiNightBase)}, nightOn);
    lit += uSunColor * pow(max(dot(N, normalize(L + V)), 0.0), 40.0) * gloss * 0.34 * exp(-depth * 1.2) * (1.0 - nightOn);
    lit += uSunColor * ambientCaustic(p) * uCausticStrength * cloud * max(N.y, 0.0)
         * (albedo * 0.5 + 0.12) * smoothstep(0.08, 0.4, depth);
    lit *= uExposure;
    if (uUnderwaterLightIntensity > 0.005) {
      vec3 wash = vec3(0.0);
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec3 toLamp;
        vec3 beam = nightFixtureBeam(p, uUnderwaterLightPos[i], toLamp);
        wash += beam * (dot(N, toLamp) * 0.4 + 0.6);
      }
      float key = clamp(dot(N, normalize(NIGHT_KEY_DIR)) * 0.6 + 0.4, 0.0, 1.0) * exp(-depth * 0.32);
      lit += (albedo + 0.05 * gloss) * ao * uUnderwaterLightColor * uUnderwaterLightIntensity
           * (key * ${f(CFG.nightKeyGain)} + wash * ${f(CFG.nightWashGain)});
    }
    lit += albedo * vec3(0.45, 0.62, 0.82) * uLightningFlash * 0.25;
    vec3 veil = mix(uShallowColor * 0.94, uDeepColor * 0.9, clamp(depth * 0.58, 0.0, 1.0));
    float murk = clamp(1.0 - exp(-depth * 0.36), 0.0, 0.44) * (1.0 - nightOn * 0.3);
    return mix(lit * mix(vec3(1.0), exp(-depth * vec3(0.42, 0.20, 0.16)), 0.62), veil, murk);
  }
`;

/** Uniforms every animal shader needs: the pond's shared ones by reference, and the light. */
export function faunaUniforms(
  shading: UnderwaterShadingUniforms,
  light: FaunaLight,
  extra: Record<string, THREE.IUniform> = {},
): Record<string, THREE.IUniform> {
  return { ...shading, ...light, ...extra };
}
