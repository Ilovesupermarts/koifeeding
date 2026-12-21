import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Small deterministic PRNG (Park–Miller) so the layout is identical on every launch. */
export function createRng(seed: number): () => number {
  let s = Math.max(1, Math.floor(Math.abs(seed)) % 2147483646);
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(iz, 2147483647) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth 3D value noise in [-1, 1]. */
function valueNoise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const sz = fz * fz * (3 - 2 * fz);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(ix + dx, iy + dy, iz + dz, seed);
  const x00 = lerp(c(0, 0, 0), c(1, 0, 0), sx);
  const x10 = lerp(c(0, 1, 0), c(1, 1, 0), sx);
  const x01 = lerp(c(0, 0, 1), c(1, 0, 1), sx);
  const x11 = lerp(c(0, 1, 1), c(1, 1, 1), sx);
  return lerp(lerp(x00, x10, sy), lerp(x01, x11, sy), sz) * 2 - 1;
}

function fbm3(x: number, y: number, z: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise3(x * freq, y * freq, z * freq, seed + o * 17) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

export interface RockShape {
  /** Indexed geometry in local space: footprint centred on (0, 0), floor at y = 0. */
  readonly geometry: THREE.BufferGeometry;
  /** Per-vertex crevice occlusion (0 deep crevice .. 1 exposed), parallel to positions. */
  readonly occlusion: Float32Array;
  /** Highest point (local y) and largest horizontal extent of the stone. */
  readonly top: number;
  readonly footprint: number;
}

/**
 * A water-worn natural stone: a sphere warped by 3D FBM (lumps and hollows), cut by a few
 * random planes (the flat faces and blunt edges of a weathered boulder), stretched to its
 * footprint and squashed to its height, with about a quarter of it buried in the silt.
 */
export function createRockShape(
  seed: number,
  radius: number,
  height: number,
  detail: number,
): RockShape {
  const rng = createRng(seed * 7919 + 13);
  let geo: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  geo = mergeVertices(geo);

  const cuts: { n: THREE.Vector3; c: number }[] = [];
  const cutCount = 3 + Math.floor(rng() * 3);
  for (let i = 0; i < cutCount; i++) {
    const theta = rng() * Math.PI * 2;
    const elev = (rng() - 0.35) * 1.2;
    cuts.push({
      n: new THREE.Vector3(Math.cos(theta) * Math.cos(elev), Math.sin(elev), Math.sin(theta) * Math.cos(elev)),
      c: 0.55 + rng() * 0.3,
    });
  }
  const sx = 0.82 + rng() * 0.36;
  const sz = 0.82 + rng() * 0.36;
  const bury = 0.22 + rng() * 0.1;
  const semiY = height / (1 - bury);
  const yaw = rng() * Math.PI * 2;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const noiseSeed = seed * 31 + 7;

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const occlusion = new Float32Array(pos.count);
  const p = new THREE.Vector3();
  let top = 0;
  let footprint = 0;
  for (let i = 0; i < pos.count; i++) {
    p.set(pos.getX(i), pos.getY(i), pos.getZ(i)).normalize();
    const big = fbm3(p.x * 1.5 + 3.1, p.y * 1.5 - 1.7, p.z * 1.5 + 0.4, noiseSeed, 3);
    const small = fbm3(p.x * 5.2, p.y * 5.2, p.z * 5.2, noiseSeed + 101, 2);
    const r = 1 + big * 0.3 + small * 0.06;
    p.multiplyScalar(r);
    for (const cut of cuts) {
      const d = p.dot(cut.n) - cut.c;
      if (d > 0) p.addScaledVector(cut.n, -d * 0.85);
    }
    // Crevices (inward dents) collect shade and silt; lumps catch the light.
    occlusion[i] = THREE.MathUtils.clamp(0.62 + big * 1.4 + small * 0.6, 0.25, 1.0);

    const lx = p.x * radius * sx;
    const lz = p.z * radius * sz;
    const y = (p.y - bury) * semiY;
    const x = lx * cosY - lz * sinY;
    const z = lx * sinY + lz * cosY;
    pos.setXYZ(i, x, y, z);
    top = Math.max(top, y);
    if (y > -0.02) footprint = Math.max(footprint, Math.hypot(x, z));
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return { geometry: geo, occlusion, top, footprint };
}
