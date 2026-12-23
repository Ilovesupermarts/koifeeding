import type { PondBounds } from '../types/pond';

/**
 * Pure helpers mapping the tilted camera's view onto the pond.
 *
 * The camera sits at `(0, cameraY, cameraZ)` looking at the origin, so the screen sees a trapezoid
 * of the water plane (`y = 0`): wider and further from the centre along the far (top, `-Z`) edge
 * than along the near (bottom, `+Z`) one. With `cameraTiltDeg = 0` every helper reduces to the
 * straight-down rectangle `±halfWidth × ±halfHeight`.
 */

/** World Z on `y = 0` for normalized `v` (`-1` = top screen edge, `0` = centre, `+1` = bottom edge). */
export function pondZFromNorm(bounds: PondBounds, v: number): number {
  return v < 0 ? -v * bounds.topZ : v * bounds.bottomZ;
}

/** Visible half-width on `y = 0` at world `z` (exactly linear in `z`; kept positive far outside the view). */
export function pondHalfWidthAtZ(bounds: PondBounds, z: number): number {
  const spanZ = Math.max(bounds.bottomZ - bounds.topZ, 1e-4);
  const t = (z - bounds.topZ) / spanZ;
  return Math.max(
    bounds.bottomHalfWidth * 0.5,
    bounds.topHalfWidth + (bounds.bottomHalfWidth - bounds.topHalfWidth) * t,
  );
}

/** Maps normalized `u, v ∈ [-1, 1]` onto the visible trapezoid on `y = 0`. Pass `out` in hot paths. */
export function pondXZFromNorm(
  bounds: PondBounds,
  u: number,
  v: number,
  out: { x: number; z: number } = { x: 0, z: 0 },
): { x: number; z: number } {
  const z = pondZFromNorm(bounds, v);
  out.x = u * pondHalfWidthAtZ(bounds, z);
  out.z = z;
  return out;
}

/** The inverse of `pondXZFromNorm()`: where world `x, z` on `y = 0` lies on the screen's trapezoid. */
export function pondNormFromXZ(
  bounds: PondBounds,
  x: number,
  z: number,
  out: { u: number; v: number } = { u: 0, v: 0 },
): { u: number; v: number } {
  out.u = x / pondHalfWidthAtZ(bounds, z);
  out.v = z < 0 ? -z / bounds.topZ : z / bounds.bottomZ;
  return out;
}

/** World Z where the camera's centre ray crosses the horizontal plane at height `y`. */
export function pondFrustumCenterZAtY(bounds: PondBounds, y: number): number {
  return bounds.cameraZ * (y / Math.max(bounds.cameraY, 1e-4));
}

/**
 * Linear scale of the view's cross-section at height `y` relative to `y = 0`. The screen point
 * showing `(x0, 0, z0)` sees `(x0 · scale, y, centerZ + z0 · scale)` at height `y`.
 */
export function pondViewScaleAtY(bounds: PondBounds, y: number): number {
  return Math.max(0.02, 1 - y / Math.max(bounds.cameraY, 1e-4));
}
