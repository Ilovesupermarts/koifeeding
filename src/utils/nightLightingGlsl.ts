import { POND_CONFIG } from '../config/pondConfig';

const NL = POND_CONFIG.nightLighting;

/** Number of recessed perimeter night-lighting fixtures (length of `uUnderwaterLightPos`). */
export const NIGHT_LIGHT_COUNT = NL.fixtureAnchors.length;

/** Formats a config number as a GLSL float literal. */
export const glslFloat = (v: number): string => v.toFixed(5);
const f = glslFloat;
const v3 = (v: readonly [number, number, number]): string => `vec3(${f(v[0])}, ${f(v[1])}, ${f(v[2])})`;

/**
 * Shared GLSL for the designed evening/night pond lighting (`POND_CONFIG.nightLighting`).
 * Declares the `uUnderwaterLight*` uniforms (intensity 0 by day) and `nightFixtureBeam()`,
 * which returns the coloured light a point receives from one recessed wall fixture: a wide
 * horizontal flood aimed at the pond centre, soft inverse-square falloff and per-channel water
 * absorption (far beams turn aqua). Used by `PondBed`, `KoiMaterial`, `WaterSurface` and
 * `WeatherEffects` so every surface agrees on where the light comes from.
 */
export const NIGHT_LIGHTING_GLSL = /* glsl */ `
  #define NIGHT_LIGHT_COUNT ${NIGHT_LIGHT_COUNT}
  uniform float uUnderwaterLightIntensity;
  uniform vec3 uUnderwaterLightColor;
  uniform vec3 uUnderwaterLightPos[NIGHT_LIGHT_COUNT];

  const vec3 NIGHT_RIM_TINT = ${v3(NL.rimTint)};
  const vec3 NIGHT_KEY_DIR = ${v3(NL.keyDirection)};

  // Light from one wall fixture reaching point p; toLamp receives the unit direction to the lamp.
  vec3 nightFixtureBeam(vec3 p, vec3 lamp, out vec3 toLamp) {
    vec3 d = p - lamp;
    float dist = max(length(d), 0.001);
    toLamp = -d / dist;
    // Aim horizontally at the pond centre; flood the half-space in front, nothing behind the wall.
    vec2 aim = -lamp.xz / max(length(lamp.xz), 0.001);
    vec2 horiz = d.xz / max(length(d.xz), 0.001);
    float lobe = smoothstep(${f(NL.beamEdge)}, ${f(NL.beamCore)}, dot(horiz, aim));
    float atten = 1.0 / (1.0 + dist * dist * ${f(NL.beamFalloff)});
    vec3 absorb = exp(-dist * ${v3(NL.beamAbsorb)});
    return lobe * atten * absorb;
  }
`;
