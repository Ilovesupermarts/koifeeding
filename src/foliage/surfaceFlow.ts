import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterCurrent } from '../pond/UnderwaterCurrent';

/** Movement of the water's surface at one point (world units/s). */
export interface SurfaceFlow {
  x: number;
  z: number;
}

/**
 * The slow, winding current at the surface that carries everything adrift, leaves and lily pads
 * alike: a lazy turn round the pond, broad meanders, and a little of the undercurrent while one
 * runs along the floor. `time` in seconds.
 */
export function surfaceFlowAt(
  x: number,
  z: number,
  time: number,
  current: UnderwaterCurrent,
  out: SurfaceFlow,
): void {
  const surge = current.uniforms.uSurge.value;
  const pull =
    POND_CONFIG.foliage.undercurrentSurfaceShare *
    POND_CONFIG.habitat.undercurrent.flowSpeed *
    current.strengthAt(x, z);
  out.x =
    -z * 0.015 +
    Math.sin(z * 0.55 + time * 0.14) * 0.028 +
    Math.cos(x * 0.42 - time * 0.11) * 0.014 +
    surge.x * pull;
  out.z =
    x * 0.013 +
    Math.cos(x * 0.52 - time * 0.13) * 0.026 +
    Math.sin(z * 0.46 + time * 0.1) * 0.014 +
    surge.y * pull;
}
