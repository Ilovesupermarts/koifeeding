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
 * Winter's snow on the corner stones and along the bamboo, in the fountain's own axes (one mesh,
 * attributes of `buildSnowCapGeometry()`).
 */
export function buildFountainSnow(parts: WinterDressParts): THREE.BufferGeometry {
  const lip = new THREE.Vector3(0, 0, parts.spout.frontZ).applyMatrix4(parts.spout.matrix);
  const stones = buildSnowCapGeometry(
    parts.stones.map(({ geometry, ...stone }) => ({
      ...stone,
      position: geometry.attributes.position as THREE.BufferAttribute,
      normal: geometry.attributes.normal as THREE.BufferAttribute,
      index: geometry.index!,
      frost: geometry.attributes.aFrost as THREE.BufferAttribute,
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
  return snow;
}

/**
 * Snow drifted along the top of the culm: of uneven depth, its crest now on this side and now on
 * that, with torn edges, and thawed off aslant well behind the wet mouth.
 */
function snowOnBamboo(spout: SpoutShape): THREE.BufferGeometry {
  const ROWS = 150;
  const COLUMNS = 24;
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
  const add = (z: number, angle: number, load: number, depth: number): void => {
    radial.set(Math.sin(angle), Math.cos(angle), 0);
    const height = load > 0 ? depth * Math.pow(load, CAPS.lip) : -CAPS.tuck;
    rise.copy(radial).lerp(up, BAMBOO.upright).normalize().multiplyScalar(height);
    const at = [radial.x * spout.radius, radial.y * spout.radius, z];
    position.push(...at);
    lift.push(rise.x, rise.y, rise.z);
    top.push(at[0] + rise.x, at[1] + rise.y, at[2] + rise.z);
    edge.push(Math.max(load, 0));
    occ.push(1);
  };
  for (let i = 0; i < ROWS; i++) {
    const z = THREE.MathUtils.lerp(from, to, i / ROWS);
    // Its end: narrower and lower, drawn out to one side.
    const near = 1 - Math.min((to - z) / BAMBOO.tongue, 1);
    const round = Math.sqrt(1 - near * near);
    const aside = near * near * BAMBOO.tongueAside * half;
    let dip = 0;
    for (const share of spout.nodes) {
      const off = (z - (spout.frontZ - share * spout.length)) / BAMBOO.nodeWidth;
      dip = Math.max(dip, Math.exp(-off * off));
    }
    const drift = (1 + BAMBOO.drift * fbm3(z * 2.7, 0.7, 0.2, NOISE_SEED, 3)) * (1 - BAMBOO.nodeDip * dip);
    const crest = BAMBOO.crest * fbm3(z * 2.1, 5.3, 0.4, NOISE_SEED + 11, 2);
    for (let j = 0; j <= COLUMNS; j++) {
      const u = (j / COLUMNS) * 2 - 1;
      const ragged = 1 + BAMBOO.ragged * fbm3(z * 6.5, Math.sign(u) * 4, 1.9, NOISE_SEED + 7, 4);
      const angle = aside + u * half * ragged * round;
      // Steeper on the side its crest lies on.
      const off = (u - crest) / (1 - crest * Math.sign(u - crest));
      const lumps = 1 + BAMBOO.lumps * fbm3(z * 9, angle * spout.radius * 9, 3.3, NOISE_SEED + 3, 3);
      add(z, angle, j === 0 || j === COLUMNS ? 0 : (1 - off * off) * round, BAMBOO.depth * drift * lumps);
      if (i === 0 || j === 0) continue;
      const d = i * (COLUMNS + 1) + j;
      const b = d - COLUMNS - 1;
      index.push(b - 1, d - 1, b, b, d - 1, d);
    }
  }
  // One point at its very end: a row of them there would make triangles without a normal.
  add(to, BAMBOO.tongueAside * half, 0, 0);
  const end = edge.length - 1;
  for (let j = 1; j <= COLUMNS; j++) index.push(end - COLUMNS - 2 + j, end, end - COLUMNS - 1 + j);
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

/**
 * Winter's icicles under the spout and the corner boulder's ledge (one mesh, for `ICICLE_VERTEX`).
 * They hang plumb, however the thing they hang from slopes.
 */
export function buildIcicles({ stones, spout }: WinterDressParts, isPortrait: boolean): THREE.BufferGeometry {
  const pieces: THREE.BufferGeometry[] = [];
  const root = new THREE.Vector3();
  ICE.spout[isPortrait ? 'portrait' : 'landscape'].forEach(([degrees, behind, length, radius], i) => {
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

/** One icicle: a slim needle, faintly fluted, ringed where drop after drop has frozen, never quite straight. */
function icicle(root: THREE.Vector3, length: number, radius: number, seed: number): THREE.BufferGeometry {
  // Enough of both that every ring gets six rows or more, and every flute five corners.
  const ROWS = 40;
  const SIDES = ICE.flutes * 5;
  const position: number[] = [];
  const ice: number[] = [];
  const index: number[] = [];
  const turn = seed * 2.1;
  const hue = (seed * 0.137) % 1;
  const top = root.y + radius * 0.6;
  const full = length + radius * 0.6;
  // Closed at both ends by a single point, so that no triangle is without a normal.
  position.push(root.x, top, root.z);
  ice.push(0, hue, 0);
  for (let i = 1; i < ROWS; i++) {
    const t = Math.pow(i / ROWS, 1.25);
    // Rounded where it holds on, a little stouter there, then a slender body that ends in a needle.
    const shoulder = 1 - Math.min((t * full) / radius, 1);
    const taper = Math.sqrt(1 - shoulder * shoulder) * Math.pow(1 - t, 0.72) * (1 + ICE.rootFlare * Math.exp(-t * 14));
    const rings = 1 + ICE.ringDepth * Math.sin(t * length * ICE.ringsPerUnit * Math.PI * 2 + fbm3(t * 3, seed, 0, NOISE_SEED, 2) * 1.5);
    const sway = length * 0.04 * t;
    const cx = root.x + Math.sin(t * 3.1 + turn) * sway;
    const cz = root.z + Math.cos(t * 2.6 + turn) * sway;
    for (let j = 0; j < SIDES; j++) {
      const a = (j / SIDES) * Math.PI * 2;
      const flute = 1 + ICE.fluteDepth * Math.cos(a * ICE.flutes + turn + t * 1.4) * (1 - t * 0.5);
      const r = radius * taper * rings * flute;
      position.push(cx + Math.cos(a) * r, top - t * full, cz + Math.sin(a) * r);
      ice.push(t, hue, r);
      const next = (j + 1) % SIDES;
      const row = 1 + (i - 1) * SIDES;
      if (i === 1) index.push(0, row + next, row + j);
      else index.push(row - SIDES + j, row - SIDES + next, row + j, row - SIDES + next, row + next, row + j);
    }
  }
  const tip = position.length / 3;
  position.push(root.x + Math.sin(3.1 + turn) * length * 0.04, top - full, root.z + Math.cos(2.6 + turn) * length * 0.04);
  ice.push(1, hue, 0);
  for (let j = 0; j < SIDES; j++) index.push(tip - SIDES + j, tip - SIDES + ((j + 1) % SIDES), tip);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geo.setAttribute('aIce', new THREE.Float32BufferAttribute(ice, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}
