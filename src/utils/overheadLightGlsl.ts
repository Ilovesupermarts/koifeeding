import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState } from '../types/pond';

const OL = POND_CONFIG.overheadLight;

/** Formats a config number as a GLSL float literal. */
export const glslFloat = (v: number): string => v.toFixed(5);
const f = glslFloat;
const v3 = (x: number, y: number, z: number): string => `vec3(${f(x)}, ${f(y)}, ${f(z)})`;

/** Unit direction toward the overhead light, and its colour. */
export const LAMP_DIRECTION: Readonly<THREE.Vector3> = new THREE.Vector3(...OL.direction).normalize();
export const LAMP_COLOR: Readonly<THREE.Color> = new THREE.Color(OL.color);

/**
 * Uniforms of `OVERHEAD_LIGHT_GLSL`. One set, owned and updated by `PondEngine` and shared by
 * reference with every material, so the whole pond brightens and dims together.
 */
export interface OverheadLightUniforms {
  [name: string]: THREE.IUniform;
  /** Output of the overhead light (0 off .. 1 full). */
  uLampLevel: THREE.IUniform<number>;
  /** How far daylight is gone (0 day .. 1 night). */
  uNight: THREE.IUniform<number>;
  /** Unit direction toward the light that casts the shadows: the sun, or the overhead light. */
  uShadowDir: THREE.IUniform<THREE.Vector3>;
}

export function createOverheadLightUniforms(atm: AtmosphereState): OverheadLightUniforms {
  const uniforms: OverheadLightUniforms = {
    uLampLevel: { value: 0 },
    uNight: { value: 0 },
    uShadowDir: { value: new THREE.Vector3(0, 1, 0) },
  };
  updateOverheadLight(uniforms, atm);
  return uniforms;
}

export function updateOverheadLight(uniforms: OverheadLightUniforms, atm: AtmosphereState): void {
  uniforms.uLampLevel.value = atm.lampLevel;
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
  uniform float uNight;
  uniform vec3 uShadowDir;

  const vec3 LAMP_DIR = ${v3(LAMP_DIRECTION.x, LAMP_DIRECTION.y, LAMP_DIRECTION.z)};
  const vec3 LAMP_COLOR = ${v3(LAMP_COLOR.r, LAMP_COLOR.g, LAMP_COLOR.b)};
  // Same strength as the surface scene's directional light, which lights the standard materials.
  const float LAMP_SURFACE = ${f(OL.surfaceIntensity / Math.PI)};

  // How far it leads over what is left of the daylight (0 off .. 1): its soft light then fills in
  // the shade of the banks and the sun's patches and caustics.
  float lampShare() {
    return min(uLampLevel * ${f(1 / OL.dayOutput)}, 1.0);
  }

  // Overhead light falling on a surface facing n (soft: it reaches a little round the edges).
  vec3 lampLight(vec3 n) {
    return LAMP_COLOR * (uLampLevel * clamp(dot(n, LAMP_DIR) * 0.6 + 0.4, 0.0, 1.0));
  }

  // The same light after it has passed through 'depth' of water, which takes the red first.
  vec3 lampLightBelow(vec3 n, float depth) {
    return lampLight(n) * exp(-max(depth, 0.0) * ${v3(...OL.waterAbsorb)});
  }
`;
