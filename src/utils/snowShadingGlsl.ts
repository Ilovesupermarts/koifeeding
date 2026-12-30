import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from './overheadLightGlsl';

const SNOW = POND_CONFIG.winter.snow;
const LANTERN = POND_CONFIG.overheadLight.winter;
const v3 = (c: readonly [number, number, number]): string => `vec3(${c.map(f).join(', ')})`;

/** `snowLight()`'s `glow` for snow on stones, bamboo and ice, and along the boughs. */
export const SNOW_GLOW = f(LANTERN.snowGlow);
export const BOUGH_SNOW_GLOW = f(LANTERN.boughGlow);

/**
 * Shared GLSL for snow, so that it answers to light alike wherever it lies: on boulders and bamboo
 * (`SnowCaps`) and along the bare boughs (`OverhangingBranches`). Needs `OVERHEAD_LIGHT_GLSL` and
 * `CELL_HASH_GLSL`.
 */
export const SNOW_GLSL = /* glsl */ `
  // The sun as snow sees it: a little lower than it is, or a high noon sun leaves no shaded side.
  vec3 slantedSun(vec3 sunDir) {
    return normalize(sunDir + vec3(${f(-POND_CONFIG.koi.shadowSlant[0] * 1.6)}, 0.0, ${f(-POND_CONFIG.koi.shadowSlant[1] * 1.6)}) * smoothstep(0.4, 0.8, sunDir.y));
  }

  // Sunlight reaches round a drift (0 its shaded side .. 1 straight into the sun).
  float snowWrap(vec3 n, vec3 sunDir) {
    return clamp((dot(n, sunDir) + ${f(SNOW.wrap)}) / ${f(1 + SNOW.wrap)}, 0.0, 1.0);
  }

  // Light coming back from snow facing n: cream white in the sun, ice blue in its own shade (light
  // that has been through it), never grey. 'open': share of the sky it sees. 'glow': how much of the
  // night's lantern light wanders through it and comes out on every side.
  vec3 snowLight(vec3 n, float wrap, vec3 sky, vec3 sun, float open, float glow) {
    vec3 shade = mix(${v3(SNOW.shade)}, ${v3(SNOW.shadeNight)}, uNight);
    vec3 body = mix(shade * ${f(SNOW.shadeGain)}, ${v3(SNOW.crown)}, wrap);
    vec3 day = sky * (${f(SNOW.sky)} * (0.62 + 0.38 * n.y) * open) + sun * (${f(SNOW.sun)} * wrap * mix(0.7, 1.0, open));
    vec3 lamp = lampLight(n) * (LAMP_SURFACE * ${f(SNOW.lamp)} * open);
    // (Snow swallows red first: what comes out again is a little cooler.)
    vec3 through = uLampColor * vec3(0.86, 0.95, 1.1) * (uLampLevel * uLampWarmth * LAMP_SURFACE * glow);
    return body * day * 0.31831 + mix(shade, ${v3(SNOW.crown)}, clamp(n.y, 0.0, 1.0)) * lamp
      + through * ${v3(SNOW.crown)} * (0.6 + 0.4 * open);
  }

  // Now and then an ice crystal lies just right and flashes. 'at': place on the snow (world units).
  float snowSparkle(vec2 at, vec3 n, vec3 v, vec3 l) {
    vec2 cell = floor(at * ${f(SNOW.sparkleCells)});
    vec2 dice = hash22(cell);
    float has = smoothstep(${f(SNOW.sparkleFrom)}, ${f(SNOW.sparkleFull)}, dice.x);
    if (has <= 0.0) return 0.0;
    vec2 lie = hash22(cell + 41.0) - 0.5;
    vec3 facet = normalize(n + vec3(lie.x, 0.0, lie.y) * 0.9);
    vec2 off = at * ${f(SNOW.sparkleCells)} - cell - 0.5 - lie * 0.4;
    float speck = 1.0 - smoothstep(0.02, 0.12, dot(off, off));
    float lit = dot(facet, normalize(l + v));
    return lit > 0.0 ? ${f(SNOW.sparkle)} * has * speck * pow(max(lit, 1e-5), ${f(SNOW.sparkleSharpness)}) : 0.0;
  }
`;
