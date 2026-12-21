import * as THREE from 'three';

const NOISE_TEX_SIZE = 256;

/**
 * Deterministic 2D integer hash returning [0, 1) on a periodic lattice of size `period`.
 * Pure 32-bit integer mixing (no trig or float-fract sensitivity).
 */
function latticeHash(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Evaluates C2-continuous quintic periodic value noise on [0, 1)^2 with integer cell `period`.
 * Guaranteed identical values, 1st derivatives, and 2nd derivatives across all wrap boundaries.
 */
function samplePeriodicQuintic(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;

  // C2 quintic Hermite curve: 6t^5 - 15t^4 + 10t^3
  const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);

  const v00 = latticeHash(ix, iy, period, seed);
  const v10 = latticeHash(ix + 1, iy, period, seed);
  const v01 = latticeHash(ix, iy + 1, period, seed);
  const v11 = latticeHash(ix + 1, iy + 1, period, seed);

  const a = v00 + (v10 - v00) * sx;
  const b = v01 + (v11 - v01) * sx;
  return a + (b - a) * sy;
}

/**
 * Generates a 256x256 RGBA seamless tileable C2-smooth periodic noise DataTexture shared across
 * Mist, WaterSurface, PondBed, and JapaneseFountain shaders.
 *
 * Eliminates mobile GPU GLSL procedural hash FMA/precision discontinuities (rectangular/rotated
 * grid cutoff artifacts on Adreno/Mali GPUs) while cutting per-fragment ALU cost.
 *
 * Channel layout (each strictly periodic on [0, 1]^2 with independent seeds):
 * - R:  8x8  periodic quintic noise (broad organic mist billows & cloud decks, 32 texels/cell)
 * - G: 16x16 periodic quintic noise (medium wisps, canopy edge & riverbed sand/moss, 16 texels/cell)
 * - B: 32x32 periodic quintic noise (fine mist filaments, water streaks & stone grain, 8 texels/cell)
 * - A: 12x12 periodic quintic noise (uncorrelated frequency for liquid domain warping & secondary layers)
 */
export function createSeamlessNoiseTexture(): THREE.DataTexture {
  const size = NOISE_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);

  for (let py = 0; py < size; py++) {
    const v = py / size;
    const rowOffset = py * size * 4;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const idx = rowOffset + px * 4;

      const r = samplePeriodicQuintic(u, v, 8, 101);
      const g = samplePeriodicQuintic(u, v, 16, 211);
      const b = samplePeriodicQuintic(u, v, 32, 307);
      const a = samplePeriodicQuintic(u, v, 12, 409);

      data[idx] = Math.max(0, Math.min(255, Math.round(r * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
    }
  }

  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}
