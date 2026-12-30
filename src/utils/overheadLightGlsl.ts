import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState } from '../types/pond';

const OL = POND_CONFIG.overheadLight;

/** Formats a config number as a GLSL float literal. */
export const glslFloat = (v: number): string => v.toFixed(5);
const f = glslFloat;
const v3 = (x: number, y: number, z: number): string => `vec3(${f(x)}, ${f(y)}, ${f(z)})`;

/** Unit direction toward the overhead light. */
export const LAMP_DIRECTION: Readonly<THREE.Vector3> = new THREE.Vector3(...OL.direction).normalize();

const DAY_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.color);
const NIGHT_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.nightColor);
const NIGHT_DEEP_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.nightDeepColor);
const SAKURA_NIGHT_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.sakura.nightColor);
const SAKURA_NIGHT_DEEP_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.sakura.nightDeepColor);
const WINTER_DAY_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.winter.color);
const WINTER_DAY_DEEP_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.winter.deepColor);
const WINTER_NIGHT_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.winter.nightColor);
const WINTER_NIGHT_DEEP_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.winter.nightDeepColor);
const tmpNight = new THREE.Color();

/** Neutral white on dark days, turning into the season's colour for the night. */
function lampTintInto(
  out: THREE.Color,
  atm: Readonly<AtmosphereState>,
  autumn: Readonly<THREE.Color>,
  sakura: Readonly<THREE.Color>,
  winter: Readonly<THREE.Color>,
  winterDay: Readonly<THREE.Color>,
): THREE.Color {
  tmpNight.copy(autumn).lerp(sakura, atm.sakuraMix);
  out.copy(DAY_COLOR);
  if (atm.winterMix > 0) {
    tmpNight.lerp(winter, atm.winterMix);
    out.lerp(winterDay, atm.winterMix);
  }
  return out.lerp(tmpNight, atm.lampWarmth);
}

/** Colour of the overhead light now: white, lantern amber on autumn nights, moonlit ivory in spring, ivory gold in winter. */
export function lampColorInto(out: THREE.Color, atm: Readonly<AtmosphereState>): THREE.Color {
  return lampTintInto(out, atm, NIGHT_COLOR, SAKURA_NIGHT_COLOR, WINTER_NIGHT_COLOR, WINTER_DAY_COLOR);
}

/**
 * Uniforms of `OVERHEAD_LIGHT_GLSL`. One set, owned and updated by `PondEngine` and shared by
 * reference with every material, so the whole pond brightens and dims together.
 */
export interface OverheadLightUniforms {
  [name: string]: THREE.IUniform;
  /** Output of the overhead light (0 off .. 1 full). */
  uLampLevel: THREE.IUniform<number>;
  /** How far shadows and shade are its own and no longer the sun's (0..1). */
  uLampShare: THREE.IUniform<number>;
  /** Strength of the daylight under this weather (1 clear sky). Scales the daylight part of a shader. */
  uSkyLight: THREE.IUniform<number>;
  /** Its colour above and just under the water, and what is left of it down on the floor. */
  uLampColor: THREE.IUniform<THREE.Color>;
  uLampDeepColor: THREE.IUniform<THREE.Color>;
  /** How far the garden is lit up for the night (0 white light .. 1 the season's night colours). */
  uLampWarmth: THREE.IUniform<number>;
  /** How far daylight is gone (0 day .. 1 night). */
  uNight: THREE.IUniform<number>;
  /** Unit direction toward the light that casts the shadows: the sun, or the overhead light. */
  uShadowDir: THREE.IUniform<THREE.Vector3>;
}

export function createOverheadLightUniforms(atm: AtmosphereState): OverheadLightUniforms {
  const uniforms: OverheadLightUniforms = {
    uLampLevel: { value: 0 },
    uLampShare: { value: 0 },
    uSkyLight: { value: 1 },
    uLampColor: { value: new THREE.Color() },
    uLampDeepColor: { value: new THREE.Color() },
    uLampWarmth: { value: 0 },
    uNight: { value: 0 },
    uShadowDir: { value: new THREE.Vector3(0, 1, 0) },
  };
  updateOverheadLight(uniforms, atm);
  return uniforms;
}

export function updateOverheadLight(uniforms: OverheadLightUniforms, atm: AtmosphereState): void {
  uniforms.uLampLevel.value = atm.lampLevel;
  uniforms.uLampShare.value = atm.lampShare;
  uniforms.uSkyLight.value = atm.skyLight;
  lampColorInto(uniforms.uLampColor.value, atm);
  lampTintInto(
    uniforms.uLampDeepColor.value,
    atm,
    NIGHT_DEEP_COLOR,
    SAKURA_NIGHT_DEEP_COLOR,
    WINTER_NIGHT_DEEP_COLOR,
    WINTER_DAY_DEEP_COLOR,
  );
  uniforms.uLampWarmth.value = atm.lampWarmth;
  uniforms.uNight.value = atm.nightFactor;
  uniforms.uShadowDir.value.set(...atm.shadowDirection);
}

/**
 * Shared GLSL for the overhead light (`POND_CONFIG.overheadLight`): one wide, soft source high
 * above the whole pond. What a surface receives depends only on the way it faces and on the water
 * above it, never on where in the pond it is: no pools of light, no beams, no dark corners.
 */
export const OVERHEAD_LIGHT_GLSL = /* glsl */ `
  uniform float uLampLevel;
  uniform float uLampShare;
  uniform float uSkyLight;
  uniform vec3 uLampColor;
  uniform vec3 uLampDeepColor;
  uniform float uLampWarmth;
  uniform float uNight;
  uniform vec3 uShadowDir;

  const vec3 LAMP_DIR = ${v3(LAMP_DIRECTION.x, LAMP_DIRECTION.y, LAMP_DIRECTION.z)};
  // Same strength as the surface scene's directional light, which lights the standard materials.
  #define LAMP_SURFACE (${f(OL.surfaceIntensity / Math.PI)} * mix(1.0, ${f(OL.nightSurfaceGain)}, uLampWarmth))

  // Overhead light falling on a surface facing n (soft: it reaches a little round the edges).
  vec3 lampLight(vec3 n) {
    return uLampColor * (uLampLevel * clamp(dot(n, LAMP_DIR) * 0.6 + 0.4, 0.0, 1.0));
  }

  // The same light after it has passed through 'depth' of water, which takes the red first: at
  // night amber or ivory turns to indigo on the way down.
  vec3 lampLightBelow(vec3 n, float depth) {
    depth = max(depth, 0.0);
    vec3 color = mix(uLampDeepColor, uLampColor, exp(-depth * ${f(1 / OL.nightColorDepth)}));
    return color * (uLampLevel * clamp(dot(n, LAMP_DIR) * 0.6 + 0.4, 0.0, 1.0))
      * exp(-depth * ${v3(...OL.waterAbsorb)});
  }
`;
