import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { POND_CONFIG } from '../config/pondConfig';
import { fbm3 } from '../pond/rockGeometry';
import { buildSnowCapGeometry } from '../pond/SnowCaps';

const { bamboo: BAMBOO, caps: CAPS, icicles: ICE } = POND_CONFIG.winter;
const NOISE_SEED = 431;

/** One of the corner stones: its triangles in the merged mesh, and its place and size. */
export interface StonePart {
  readonly geometry: THREE.BufferGeometry;
  readonly occlusion: ArrayLike<number>;
  readonly from: number;
  readonly count: number;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly height: number;
}

/** The bamboo culm in its own axes (+z runs out of its mouth), and its place on the fountain. */
export interface SpoutShape {
  readonly length: number;
  readonly frontZ: number;
  readonly radius: number;
  readonly bevel: number;
  /** Knuckles, as shares of its length from the mouth. */
  readonly nodes: readonly number[];
  readonly matrix: THREE.Matrix4;
}

export interface WinterDressParts {
  /** The first is the great corner boulder. */
  readonly stones: readonly StonePart[];
  readonly spout: SpoutShape;
  /** Where the water strikes the pond, on the fountain's own +z axis. */
  readonly plungeZ: number;
}

/**
 * What winter puts on the fountain, in the fountain's own axes: snow on the corner stones and along
 * the bamboo (one mesh, attributes of `buildSnowCapGeometry()`), and the icicles (one mesh).
 */
export function buildWinterDress(parts: WinterDressParts): {
  snow: THREE.BufferGeometry;
  icicles: THREE.BufferGeometry;
} {
  const lip = new THREE.Vector3(0, 0, parts.spout.frontZ).applyMatrix4(parts.spout.matrix);
  const stones = buildSnowCapGeometry(
    parts.stones.map(({ geometry, ...stone }) => ({
      ...stone,
      position: geometry.attributes.position as THREE.BufferAttribute,
      normal: geometry.attributes.normal as THREE.BufferAttribute,
      index: geometry.index!,
      // They are in place already.
      x: 0,
      z: 0,
    })),
    {
      wetLine: POND_CONFIG.habitat.shoreline.wetLine,
      wetted: [
        { x: 0, z: parts.plungeZ, radius: CAPS.plungeRadius },
        { x: lip.x, z: lip.z, radius: CAPS.dripRadius },
      ],
    },
  );
  const ridge = snowOnBamboo(parts.spout);
  const snow = mergeGeometries([stones, ridge]);
  stones.dispose();
  ridge.dispose();
  return { snow, icicles: hangIcicles(parts) };
}

/** A loaf of snow along the top of the culm, ending in a round tongue well behind the wet mouth. */
function snowOnBamboo(spout: SpoutShape): THREE.BufferGeometry {
  const ROWS = 120;
  const COLUMNS = 18;
  const from = spout.frontZ - spout.length;
  const to = spout.frontZ - spout.bevel - BAMBOO.behindLip;
  const half = THREE.MathUtils.degToRad(BAMBOO.halfAngle);
  const up = new THREE.Vector3(0, 1, 0).transformDirection(spout.matrix.clone().invert());
  const position: number[] = [];
  const lift: number[] = [];
  const top: number[] = [];
  const edge: number[] = [];
  const occ: number[] = [];
  const index: number[] = [];
  const radial = new THREE.Vector3();
  const rise = new THREE.Vector3();
  for (let i = 0; i <= ROWS; i++) {
    const z = THREE.MathUtils.lerp(from, to, i / ROWS);
    // The tongue: rounded off in plan and in height.
    const near = 1 - Math.min((to - z) / BAMBOO.tongue, 1);
    const round = Math.sqrt(Math.max(1 - near * near, 0));
    let dip = 0;
    for (const share of spout.nodes) {
      const off = (z - (spout.frontZ - share * spout.length)) / BAMBOO.nodeWidth;
      dip = Math.max(dip, Math.exp(-off * off));
    }
    const drift = 0.82 + 0.34 * fbm3(z * 3.1, 0.7, 0.2, NOISE_SEED, 2);
    for (let j = 0; j <= COLUMNS; j++) {
      const u = (j / COLUMNS) * 2 - 1;
      const ragged = 1 + BAMBOO.ragged * fbm3(z * 5.3, Math.sign(u) * 4, 1.9, NOISE_SEED + 7, 3);
      const angle = u * half * ragged * round;
      radial.set(Math.sin(angle), Math.cos(angle), 0);
      const load = (1 - u * u) * round;
      const height = load > 0 ? BAMBOO.depth * drift * (1 - BAMBOO.nodeDip * dip) * Math.pow(load, CAPS.lip) : -CAPS.tuck;
      rise.copy(radial).lerp(up, BAMBOO.upright).normalize().multiplyScalar(height);
      const at = [radial.x * spout.radius, radial.y * spout.radius, z];
      position.push(...at);
      lift.push(rise.x, rise.y, rise.z);
      top.push(at[0] + rise.x, at[1] + rise.y, at[2] + rise.z);
      edge.push(load);
      occ.push(1);
      if (i === 0 || j === 0) continue;
      const d = i * (COLUMNS + 1) + j;
      const b = d - COLUMNS - 1;
      index.push(b - 1, d - 1, b, b, d - 1, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(top, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geo.setAttribute('aLift', new THREE.Float32BufferAttribute(lift, 3));
  geo.setAttribute('aSnowEdge', new THREE.Float32BufferAttribute(edge, 1));
  geo.setAttribute('aOcc', new THREE.Float32BufferAttribute(occ, 1));
  geo.attributes.aLift.applyMatrix4(new THREE.Matrix4().extractRotation(spout.matrix));
  return geo.applyMatrix4(spout.matrix);
}

/** Icicles hang plumb, however the thing they hang from slopes. */
function hangIcicles({ stones, spout }: WinterDressParts): THREE.BufferGeometry {
  const pieces: THREE.BufferGeometry[] = [];
  const root = new THREE.Vector3();
  ICE.spout.forEach(([degrees, behind, length, radius], i) => {
    const a = THREE.MathUtils.degToRad(degrees);
    // On the culm's outer skin; at the mouth, just behind the slanted cut.
    const r = spout.radius + radius * 0.5;
    root.set(Math.sin(a) * r, -Math.cos(a) * r, spout.frontZ - (0.5 - 0.5 * Math.cos(a)) * spout.bevel - radius - behind);
    pieces.push(icicle(root.applyMatrix4(spout.matrix), length, radius, i));
  });
  const boulder = stones[0];
  ICE.ledge.forEach(([degrees, length, radius], i) => {
    ledgeAt(boulder, THREE.MathUtils.degToRad(degrees), root);
    pieces.push(icicle(root, length, radius, 10 + i));
  });
  const merged = mergeGeometries(pieces);
  for (const piece of pieces) piece.dispose();
  return merged;
}

/** Where the boulder juts out furthest over the water in this direction. */
function ledgeAt(stone: StonePart, direction: number, out: THREE.Vector3): void {
  const position = stone.geometry.attributes.position;
  const index = stone.geometry.index!;
  const [low, high] = ICE.ledgeHeight;
  let furthest = 0;
  for (let k = stone.from; k < stone.from + stone.count; k++) {
    const i = index.getX(k);
    const y = position.getY(i);
    if (y < low || y > high) continue;
    const dx = position.getX(i) - stone.x;
    const dz = position.getZ(i) - stone.z;
    const reach = dx * Math.sin(direction) + dz * Math.cos(direction);
    if (reach <= furthest) continue;
    furthest = reach;
    out.set(position.getX(i), y, position.getZ(i));
  }
}

/** One icicle: a slim cone with flutes, ringed where drop after drop has frozen, never quite straight. */
function icicle(root: THREE.Vector3, length: number, radius: number, seed: number): THREE.BufferGeometry {
  const RINGS = 34;
  const SIDES = 14;
  const position: number[] = [];
  const ice: number[] = [];
  const index: number[] = [];
  const turn = seed * 2.1;
  for (let i = 0; i <= RINGS; i++) {
    const t = i / RINGS;
    // Wide where it holds on, then a slender body that ends in a needle.
    const taper = Math.pow(1 - t, 0.72) * (1 + ICE.rootFlare * Math.exp(-t * 14));
    const rings = 1 + ICE.ringDepth * Math.sin(t * length * ICE.ringsPerUnit * Math.PI * 2 + fbm3(t * 5, seed, 0, NOISE_SEED, 2) * 4);
    const sway = length * 0.04 * t;
    const cx = root.x + Math.sin(t * 3.1 + turn) * sway;
    const cz = root.z + Math.cos(t * 2.6 + turn) * sway;
    const y = root.y + radius * 0.6 - t * (length + radius * 0.6);
    for (let j = 0; j <= SIDES; j++) {
      const a = (j / SIDES) * Math.PI * 2;
      const flute = 1 + ICE.fluteDepth * Math.cos(a * ICE.flutes + turn + t * 1.4) * (1 - t * 0.5);
      const r = radius * taper * rings * flute;
      position.push(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r);
      ice.push(t, (seed * 0.137) % 1);
      if (i === 0 || j === 0) continue;
      const d = i * (SIDES + 1) + j;
      const b = d - SIDES - 1;
      index.push(b - 1, b, d - 1, b, d, d - 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geo.setAttribute('aIce', new THREE.Float32BufferAttribute(ice, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}
