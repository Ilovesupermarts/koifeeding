import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';

const LENS = POND_CONFIG.foliage.falling;
const CANOPY_TOP = POND_CONFIG.foliage.branches.heightMax;

/**
 * The viewer's eye for everything that flies between the lens and the pond (falling leaves,
 * dragonflies): focused on the water, so that all of them blur, fade and overlap alike.
 */

/** Thin-lens blur disc radius at a height: 0 near the water, the full aperture at the camera. */
export function lensBlurAt(bounds: PondBounds, y: number): number {
  const { lensAperture, focusDepth } = LENS;
  return lensAperture * THREE.MathUtils.clamp((y - focusDepth) / (bounds.cameraY - focusDepth), 0, 1);
}

/** Opacity: right against the lens a thing fades in or out. */
export function lensFadeAt(bounds: PondBounds, x: number, y: number, z: number): number {
  const distance = Math.hypot(x, bounds.cameraY - y, z - bounds.cameraZ);
  return THREE.MathUtils.smoothstep(distance, LENS.nearFadeStart, LENS.nearFadeEnd);
}

/**
 * Draw order: nearer over farther, behind the overhanging boughs (wood 28, leaves 29) below their
 * top and in front of them above it.
 */
export function airborneOrder(y: number): number {
  return (y > CANOPY_TOP ? 24 : 21) + y;
}
