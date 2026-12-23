import { createRng } from '../pond/rockGeometry';

/** Random values behind `wander()`. */
const WANDER = ((): Float32Array => {
  const rng = createRng(9127);
  return Float32Array.from({ length: 256 }, () => (rng() * 2 - 1) * 1.7);
})();

/**
 * Aimless smooth motion around 0 (mostly within ±1): it has no beat and no
 * sudden turns, unlike a sine. Each `lane` is an independent stream.
 */
export function wander(x: number, lane: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const at = i + lane * 23;
  const g = 1 - f;
  // Uniform cubic B-spline: velocity and acceleration stay continuous.
  return (
    (WANDER[at & 255] * g * g * g +
      WANDER[(at + 1) & 255] * (3 * f * f * f - 6 * f * f + 4) +
      WANDER[(at + 2) & 255] * (3 * g * g * g - 6 * g * g + 4) +
      WANDER[(at + 3) & 255] * f * f * f) /
    6
  );
}
