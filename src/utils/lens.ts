import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';

const LENS = POND_CONFIG.foliage.falling;
const CANOPY_TOP = POND_CONFIG.foliage.branches.heightMax;

/**
 * The viewer's eye for everything between the lens and the pond (overhanging boughs, falling
 * leaves and petals, dragonflies, birds): one open lens focused on the water, so that all of them blur,
 * fade and overlap alike.
 */

/**
 * Thin-lens blur: radius (world units, at the thing itself) of the disc a point at height `y` and
 * depth `z` is spread over. What counts is the distance along the camera's tilted axis: 0 for all
 * of the water, growing evenly to the full aperture at the camera. The same for everything at one
 * place, whatever its size.
 */
export function lensBlurAt(bounds: PondBounds, y: number, z: number): number {
  const { cameraY, cameraZ, bottomZ } = bounds;
  const { lensAperture, focusDepth } = LENS;
  const focusDistance = Math.hypot(cameraY, cameraZ);
  const depth = ((cameraY - y) * cameraY + (cameraZ - z) * cameraZ) / focusDistance;
  // Sharp from just before the nearest visible water on.
  const waterNear = (cameraY * cameraY + (cameraZ - bottomZ) * cameraZ) / focusDistance;
  const sharpDepth = Math.max(waterNear - focusDepth, 0.5);
  return lensAperture * THREE.MathUtils.clamp((sharpDepth - depth) / sharpDepth, 0, 1);
}

/**
 * `lensBlurAt()` for thousands of things at once: the blur at (y, z) is `at + perY * y + perZ * z`,
 * no less than 0 and no more than `most`. Writes to `out`.
 */
export function lensBlurLine(
  { cameraY, cameraZ, bottomZ }: PondBounds,
  out: { at: number; perY: number; perZ: number; most: number },
): void {
  const { lensAperture, focusDepth } = LENS;
  const focusDistance = Math.hypot(cameraY, cameraZ);
  const waterNear = (cameraY * cameraY + (cameraZ - bottomZ) * cameraZ) / focusDistance;
  const sharpDepth = Math.max(waterNear - focusDepth, 0.5);
  const perDepth = lensAperture / sharpDepth;
  out.at = lensAperture - perDepth * focusDistance;
  out.perY = (perDepth * cameraY) / focusDistance;
  out.perZ = (perDepth * cameraZ) / focusDistance;
  out.most = lensAperture;
}

/** Opacity: right against the lens a thing fades in or out. */
export function lensFadeAt(bounds: PondBounds, x: number, y: number, z: number): number {
  const distance = Math.hypot(x, bounds.cameraY - y, z - bounds.cameraZ);
  return THREE.MathUtils.smoothstep(distance, LENS.nearFadeStart, LENS.nearFadeEnd);
}

/**
 * Vertex shader: `lensDisc(sight, blur)` for a thing the camera sees along the unit vector `sight`.
 * The lens spreads it over a round disc parallel to the picture; this returns where that disc's
 * two half axes (to the right and up on the screen) meet the level plane through the thing, as x
 * and z each. `lensReach(disc)`: how far the disc reaches along x and z.
 */
export const LENS_DISC_GLSL = /* glsl */ `
  vec4 lensDisc(vec3 sight, float blur) {
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec2 slant = sight.xz / min(sight.y, -0.2);
    return blur * vec4(right.xz - right.y * slant, up.xz - up.y * slant);
  }
  vec2 lensReach(vec4 disc) {
    return vec2(length(disc.xz), length(disc.yw));
  }
`;

/**
 * Draw order of the overhanging boughs and of what is up there with them. Birds are always over the
 * boughs (`y` up to 4.4) and under the corner sprigs right below the lens (6.5 and more), so they
 * never have to change sides of flowers they are seen on.
 */
export const CANOPY_ORDER = {
  /** Falling snow and rain under the boughs and in front of them. */
  snowBelow: 25,
  snowAbove: 31,
  wood: 28,
  leaves: 29,
  birds: 30,
  /** What a bird holds in its bill. */
  held: 30.2,
  sprigWood: 30.6,
  sprigLeaves: 30.8,
} as const;

/**
 * Draw order: nearer over farther, behind the overhanging boughs (wood 28, leaves 29) below their
 * top and in front of them above it.
 */
export function airborneOrder(y: number): number {
  return (y > CANOPY_TOP ? 24 : 21) + y;
}
