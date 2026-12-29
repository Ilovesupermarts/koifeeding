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

/** A unit stone before it is stretched to size: vertices around the origin, radius ≈ 1. */
interface CarvedStone {
  readonly geometry: THREE.BufferGeometry;
  readonly occlusion: Float32Array;
  readonly sx: number;
  readonly sz: number;
  readonly bury: number;
  readonly cosY: number;
  readonly sinY: number;
}

/** Uncut spheres and carved stones, kept in memory: every resize lays out the same stones again. */
const SPHERES = new Map<number, THREE.BufferGeometry>();
const CARVED = new Map<string, CarvedStone>();

function unitSphere(detail: number): THREE.BufferGeometry {
  let sphere = SPHERES.get(detail);
  if (!sphere) {
    sphere = new THREE.IcosahedronGeometry(1, detail);
    sphere.deleteAttribute('normal');
    sphere.deleteAttribute('uv');
    sphere = mergeVertices(sphere);
    SPHERES.set(detail, sphere);
  }
  return sphere.clone();
}

/** A stone of its own to stretch and place (`carve()` does the work once). */
function carveStone(seed: number, detail: number): CarvedStone {
  const key = `${seed}/${detail}`;
  let stone = CARVED.get(key);
  if (!stone) {
    stone = carve(seed, detail);
    CARVED.set(key, stone);
  }
  return { ...stone, geometry: stone.geometry.clone(), occlusion: stone.occlusion.slice() };
}

/** A sphere warped by 3D FBM (lumps and hollows) and cut by a few random planes. */
function carve(seed: number, detail: number): CarvedStone {
  const rng = createRng(seed * 7919 + 13);
  const geo = unitSphere(detail);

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
  const yaw = rng() * Math.PI * 2;
  const noiseSeed = seed * 31 + 7;

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const occlusion = new Float32Array(pos.count);
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.set(pos.getX(i), pos.getY(i), pos.getZ(i)).normalize();
    const big = fbm3(p.x * 1.5 + 3.1, p.y * 1.5 - 1.7, p.z * 1.5 + 0.4, noiseSeed, 3);
    const small = fbm3(p.x * 5.2, p.y * 5.2, p.z * 5.2, noiseSeed + 101, 2);
    p.multiplyScalar(1 + big * 0.3 + small * 0.06);
    for (const cut of cuts) {
      const d = p.dot(cut.n) - cut.c;
      if (d > 0) p.addScaledVector(cut.n, -d * 0.85);
    }
    // Crevices (inward dents) collect shade and silt; lumps catch the light.
    occlusion[i] = THREE.MathUtils.clamp(0.62 + big * 1.4 + small * 0.6, 0.25, 1.0);
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  return { geometry: geo, occlusion, sx, sz, bury, cosY: Math.cos(yaw), sinY: Math.sin(yaw) };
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
  const { geometry, occlusion, sx, sz, bury, cosY, sinY } = carveStone(seed, detail);
  const semiY = height / (1 - bury);
  const pos = geometry.attributes.position as THREE.BufferAttribute;
  let top = 0;
  let footprint = 0;
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i) * radius * sx;
    const lz = pos.getZ(i) * radius * sz;
    const y = (pos.getY(i) - bury) * semiY;
    const x = lx * cosY - lz * sinY;
    const z = lx * sinY + lz * cosY;
    pos.setXYZ(i, x, y, z);
    top = Math.max(top, y);
    if (y > -0.02) footprint = Math.max(footprint, Math.hypot(x, z));
  }
  pos.needsUpdate = true;
  geometry.computeVertexNormals();
  return { geometry, occlusion, top, footprint };
}

/** Depth steps of `ShorelineShape.radiusProfile`, from the waterline down to the floor. */
export const SHORELINE_PROFILE_STEPS = 8;

export interface ShorelineShape extends RockShape {
  /**
   * Furthest horizontal extent of the boulder at or above each depth step (step 0 = waterline,
   * last = floor), never shrinking downward: a safe collision radius for a given depth.
   */
  readonly radiusProfile: Float32Array;
}

/**
 * A boulder standing out of the water: the same carved stone, with a low rounded crown above the
 * waterline and flanks that widen toward the floor, so it reads as the tip of a big rock rather
 * than a pillar. `radius` is its furthest extent on the waterline, `waterDepth` the floor depth
 * under it (local y = 0 is the floor, y = waterDepth the water surface).
 */
export function createShorelineRockShape(
  seed: number,
  radius: number,
  emergentHeight: number,
  waterDepth: number,
  footFlare: number,
  detail: number,
): ShorelineShape {
  const { geometry, occlusion, sx, sz, cosY, sinY } = carveStone(seed, detail);
  const pos = geometry.attributes.position as THREE.BufferAttribute;
  const flankSeed = seed * 53 + 11;
  /** Unit-stone heights that end up on the waterline and on the floor. */
  const waterAt = 0.1;
  const floorAt = -0.5;
  let unitTop = 0;
  for (let i = 0; i < pos.count; i++) unitTop = Math.max(unitTop, pos.getY(i));

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    let y: number;
    let spread = 1;
    if (py >= waterAt) {
      y = waterDepth + (emergentHeight * (py - waterAt)) / (unitTop - waterAt);
    } else {
      const down = (waterAt - py) / (waterAt - floorAt);
      y = waterDepth * (1 - down);
      // Undo the sphere's narrowing below its equator, then widen toward the floor.
      const sin = py / Math.max(Math.hypot(px, py, pz), 1e-4);
      spread = (1 + footFlare * Math.pow(Math.min(down, 1), 0.8)) / Math.max(Math.sqrt(1 - sin * sin), 0.6);
    }
    // Rounder than the floor stones, so a circle follows its waterline closely.
    let lx = px * (0.5 + 0.5 * sx) * spread;
    let lz = pz * (0.5 + 0.5 * sz) * spread;
    if (y < waterDepth) {
      // The flank is the unit stone stretched to full depth: carve lumps and ledges of natural
      // proportions into it, or it hangs in long folds like cloth.
      const deep = THREE.MathUtils.smoothstep(waterDepth - y, 0, 0.45);
      const smooth = Math.min(waterDepth - y, waterDepth) / waterDepth;
      const round = (0.88 * (1 + footFlare * Math.pow(smooth, 0.8))) / Math.max(Math.hypot(lx, lz), 0.2);
      const even = THREE.MathUtils.lerp(1, round, deep * 0.8);
      lx *= even;
      lz *= even;
      const h = y;
      const wx = lx * radius;
      const wz = lz * radius;
      const lump = fbm3(wx * 1.6 + 7.3, h * 1.9, wz * 1.6 - 2.9, flankSeed, 3);
      const ledge = fbm3(wx * 0.6, h * 3.2 + 4.1, wz * 0.6, flankSeed + 37, 2);
      const carve = 1 + deep * (lump * 0.5 + ledge * 0.26);
      lx *= carve;
      lz *= carve;
      occlusion[i] = THREE.MathUtils.lerp(
        occlusion[i],
        THREE.MathUtils.clamp(0.66 + lump * 1.1 + ledge * 0.5, 0.25, 1),
        deep,
      );
    }
    const x = lx * cosY - lz * sinY;
    const z = lx * sinY + lz * cosY;
    pos.setXYZ(i, x, y, z);
    if (Math.abs(y - waterDepth) < 0.15) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  }

  // Centre the waterline outline on the origin and scale it to the requested radius.
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  let extent = 1e-4;
  for (let i = 0; i < pos.count; i++) {
    if (Math.abs(pos.getY(i) - waterDepth) < 0.15) {
      extent = Math.max(extent, Math.hypot(pos.getX(i) - cx, pos.getZ(i) - cz));
    }
  }
  const scale = radius / extent;
  const last = SHORELINE_PROFILE_STEPS - 1;
  const radiusProfile = new Float32Array(SHORELINE_PROFILE_STEPS).fill(radius);
  let footprint = radius;
  for (let i = 0; i < pos.count; i++) {
    const x = (pos.getX(i) - cx) * scale;
    const z = (pos.getZ(i) - cz) * scale;
    const y = pos.getY(i);
    pos.setX(i, x);
    pos.setZ(i, z);
    if (y < -0.02) continue;
    const r = Math.hypot(x, z);
    footprint = Math.max(footprint, r);
    // Counted from the step above it, so faces reaching up from this vertex are covered too.
    const step = Math.max(0, Math.floor((1 - y / waterDepth) * last) - 1);
    for (let k = step; k <= last; k++) radiusProfile[k] = Math.max(radiusProfile[k], r);
  }
  pos.needsUpdate = true;
  geometry.computeVertexNormals();
  return { geometry, occlusion, top: waterDepth + emergentHeight, footprint, radiusProfile };
}
