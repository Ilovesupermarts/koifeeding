import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';

const CFG = POND_CONFIG.autumn.bank;

/** Collects coloured triangles with the attributes the bank's greenery is drawn with. */
class Posy {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly sway: number[] = [];
  private readonly indices: number[] = [];

  /** `bend`: how far it gives in the wind (world units). */
  public vertex(p: Readonly<THREE.Vector3>, n: Readonly<THREE.Vector3>, color: Readonly<THREE.Color>, bend: number, phase: number): number {
    this.positions.push(p.x, p.y, p.z);
    this.normals.push(n.x, n.y, n.z);
    this.colors.push(color.r, color.g, color.b);
    this.sway.push(bend, phase);
    return this.positions.length / 3 - 1;
  }

  public triangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  public build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(this.sway, 2));
    // (Only the grass turns tawny towards its tips.)
    geo.setAttribute('aTip', new THREE.Float32BufferAttribute(new Float32Array(this.positions.length / 3), 1));
    geo.setIndex(this.indices);
    return geo;
  }
}

const UP = new THREE.Vector3(0, 1, 0);

/**
 * What the bank among the corner stones carries in autumn besides its grass and ferns, in the
 * fountain's own axes (one mesh, attributes of the greenery): *tsuwabuki*, yellow daisies over round
 * glossy leaves, and *nanten*, red berries over feathery leaves that have turned crimson.
 */
export function buildAutumnBank(): THREE.BufferGeometry {
  const posy = new Posy();
  for (const [x, y, z, size, seed] of CFG.tsuwabuki) growTsuwabuki(posy, new THREE.Vector3(x, y, z), size, createRng(seed * 911));
  for (const [x, y, z, size, seed] of CFG.nanten) growNanten(posy, new THREE.Vector3(x, y, z), size, createRng(seed * 577));
  return posy.build();
}

/** A thin strip from `from` over `over` to `to`. */
function stalk(
  posy: Posy, from: THREE.Vector3, over: THREE.Vector3, to: THREE.Vector3, width: number, color: THREE.Color, bend: number, phase: number,
): void {
  const p = new THREE.Vector3();
  const side = new THREE.Vector3().subVectors(to, from).setY(0);
  side.set(-side.z, 0, side.x).normalize();
  if (side.lengthSq() < 0.5) side.set(1, 0, 0);
  let before = -1;
  for (let i = 0; i <= 5; i++) {
    const t = i / 5;
    p.copy(from).multiplyScalar((1 - t) ** 2).addScaledVector(over, 2 * t * (1 - t)).addScaledVector(to, t * t);
    const a = posy.vertex(p.clone().addScaledVector(side, -width), UP, color, bend * t * t, phase);
    posy.vertex(p.addScaledVector(side, width), UP, color, bend * t * t, phase);
    if (before >= 0) {
      posy.triangle(before, before + 1, a);
      posy.triangle(before + 1, a + 1, a);
    }
    before = a;
  }
}

function growTsuwabuki(posy: Posy, at: THREE.Vector3, size: number, rng: () => number): void {
  const color = new THREE.Color();
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const stem = new THREE.Color(0x3c4a1e);
  const leaves = 8;
  for (let k = 0; k < leaves; k++) {
    const yaw = ((k + rng() * 0.7) / leaves) * Math.PI * 2;
    const reach = size * (0.28 + 0.5 * rng());
    const r = size * (0.2 + 0.11 * rng());
    const top = at.clone().add(p.set(Math.cos(yaw) * reach, size * (0.3 + 0.28 * rng()), Math.sin(yaw) * reach));
    const phase = rng() * 6.28;
    stalk(posy, at, at.clone().lerp(top, 0.4).setY(top.y), top, 0.008, stem, 0.25 * size, phase);
    // Round like a kidney, notched where the stalk joins, its rim dipping in shallow waves.
    const lean = new THREE.Vector3(Math.cos(yaw) * 0.35, 1, Math.sin(yaw) * 0.35).normalize();
    const turn = new THREE.Quaternion().setFromUnitVectors(UP, lean);
    const light = 0.8 + 0.45 * rng();
    const shade = color.setRGB(0.028 * light, 0.085 * light, 0.018 * light).clone();
    const middle = posy.vertex(top, lean, shade.clone().multiplyScalar(1.7), 0.25 * size, phase);
    const rims = 22;
    let inner = -1;
    let outer = -1;
    for (let i = 0; i <= rims; i++) {
      const a = (i / rims) * Math.PI * 2;
      const notch = 1 - 0.62 * Math.exp(-(((a > Math.PI ? a - Math.PI * 2 : a) / 0.32) ** 2));
      const wave = 1 + 0.045 * Math.cos(a * 9 + phase);
      const dir = yaw + Math.PI + a;
      const place = (share: number, drop: number): THREE.Vector3 =>
        p.set(Math.cos(dir) * r * notch * wave * share, drop * r, Math.sin(dir) * r * notch * wave * share).applyQuaternion(turn).add(top);
      n.set(Math.cos(dir) * 0.35, 1, Math.sin(dir) * 0.35).normalize().applyQuaternion(turn);
      // Paler veins run out to the rim.
      const vein = i % 3 === 0 ? 1.5 : 1;
      const mid = posy.vertex(place(0.62, 0.05), n, color.copy(shade).multiplyScalar(1.12 * vein), 0.25 * size, phase);
      const rim = posy.vertex(place(1, -0.06 + 0.05 * Math.cos(a * 5)), n, color.copy(shade).multiplyScalar(0.8), 0.25 * size, phase);
      if (i > 0) {
        posy.triangle(middle, inner, mid);
        posy.triangle(inner, outer, mid);
        posy.triangle(outer, rim, mid);
      }
      inner = mid;
      outer = rim;
    }
  }
  // Loose heads of yellow daisies on tall stalks above them.
  for (let k = 0; k < 3; k++) {
    const yaw = rng() * 6.28;
    const top = at.clone().add(p.set(Math.cos(yaw) * size * 0.24, size * (1 + 0.25 * rng()), Math.sin(yaw) * size * 0.24));
    const phase = rng() * 6.28;
    stalk(posy, at, at.clone().setY(top.y * 0.6 + at.y * 0.4), top, 0.009, stem, 0.55 * size, phase);
    const heads = 5 + Math.floor(rng() * 3);
    for (let h = 0; h < heads; h++) {
      const a = (h / heads) * 6.28 + rng() * 0.6;
      const out = h === 0 ? 0 : size * (0.16 + 0.1 * rng());
      const head = top.clone().add(p.set(Math.cos(a) * out, size * (0.1 - 0.14 * rng()), Math.sin(a) * out));
      stalk(posy, top, top.clone().lerp(head, 0.5), head, 0.006, stem, 0.55 * size, phase);
      const tilt = new THREE.Quaternion().setFromUnitVectors(
        UP, n.set(Math.cos(a) * 0.5 * Math.min(1, out * 9) + (rng() - 0.5) * 0.3, 1, Math.sin(a) * 0.5 * Math.min(1, out * 9)).normalize(),
      );
      daisy(posy, head, tilt, size * (0.1 + 0.025 * rng()), rng, 0.55 * size, phase);
    }
  }
}

function daisy(posy: Posy, at: THREE.Vector3, tilt: THREE.Quaternion, r: number, rng: () => number, bend: number, phase: number): void {
  const color = new THREE.Color();
  const p = new THREE.Vector3();
  const up = UP.clone().applyQuaternion(tilt);
  const petals = 11;
  const place = (a: number, out: number, y: number): THREE.Vector3 =>
    p.set(Math.cos(a) * out * r, y * r, Math.sin(a) * out * r).applyQuaternion(tilt).add(at);
  for (let i = 0; i < petals; i++) {
    const a = ((i + (rng() - 0.5) * 0.35) / petals) * Math.PI * 2;
    const long = 0.86 + 0.22 * rng();
    const droop = -0.02 - 0.24 * rng();
    const lit = 0.86 + 0.24 * rng();
    const foot = color.setRGB(0.62 * lit, 0.3 * lit, 0.008);
    const a0 = posy.vertex(place(a, 0.16, 0.02), up, foot, bend, phase);
    const tipColor = color.setRGB(0.9 * lit, 0.52 * lit, 0.02);
    const b0 = posy.vertex(place(a - 0.2, 0.6 * long, 0.05), up, tipColor, bend, phase);
    const b1 = posy.vertex(place(a + 0.2, 0.6 * long, 0.05), up, tipColor, bend, phase);
    const c0 = posy.vertex(place(a, long, droop), up, tipColor, bend, phase);
    posy.triangle(a0, b1, b0);
    posy.triangle(b0, b1, c0);
  }
  // The raised middle, full of stamens.
  const top = posy.vertex(place(0, 0, 0.2), up, color.setRGB(0.5, 0.24, 0.02), bend, phase);
  let before = -1;
  for (let i = 0; i <= 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const rim = posy.vertex(place(a, 0.27, 0.08), up, color.setRGB(0.3, 0.13, 0.012), bend, phase);
    if (i > 0) posy.triangle(top, rim, before);
    before = rim;
  }
}

function growNanten(posy: Posy, at: THREE.Vector3, size: number, rng: () => number): void {
  const color = new THREE.Color();
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const cane = new THREE.Color(0x4a2c1c);
  // Feathery leaves: leaflets in pairs along thin ribs.
  for (let k = 0; k < 9; k++) {
    const yaw = ((k + rng() * 0.8) / 9) * Math.PI * 2;
    const length = size * (0.6 + 0.4 * rng());
    const phase = rng() * 6.28;
    const tip = at.clone().add(p.set(Math.cos(yaw) * length, size * (0.28 + 0.3 * rng()), Math.sin(yaw) * length));
    const over = at.clone().lerp(tip, 0.45).setY(at.y + size * 0.62);
    stalk(posy, at, over, tip, 0.006, cane, 0.4 * size, phase);
    const turned = rng();
    for (let i = 2; i <= 9; i++) {
      const t = i / 9;
      const foot = at.clone().multiplyScalar((1 - t) ** 2).addScaledVector(over, 2 * t * (1 - t)).addScaledVector(tip, t * t);
      for (const side of i === 9 ? [0] : [-1, 1]) {
        const a = yaw + side * (1.05 - 0.35 * t) + (rng() - 0.5) * 0.3;
        const long = size * (0.2 + 0.09 * rng()) * (1 - 0.35 * t);
        const wide = long * 0.17;
        const lit = 0.75 + 0.5 * rng();
        // Crimson outside, still green at the heart.
        const red = THREE.MathUtils.clamp(turned * 1.2 + t * 0.6 - 0.25 + (rng() - 0.5) * 0.4, 0, 1);
        color.setRGB(0.05, 0.09, 0.022).lerp(new THREE.Color(0.34, 0.022, 0.016), red).multiplyScalar(lit);
        const dx = Math.cos(a);
        const dz = Math.sin(a);
        n.set(dx * 0.25, 1, dz * 0.25).normalize();
        const bend = 0.4 * size * t;
        const a0 = posy.vertex(foot, n, color, bend, phase);
        const mid = foot.clone().add(p.set(dx * long * 0.48, 0.012, dz * long * 0.48));
        const b0 = posy.vertex(mid.clone().add(p.set(-dz * wide, 0, dx * wide)), n, color, bend, phase);
        const b1 = posy.vertex(mid.clone().add(p.set(dz * wide, 0, -dx * wide)), n, color, bend, phase);
        const c0 = posy.vertex(foot.clone().add(p.set(dx * long, -0.03 * size, dz * long)), n, color.multiplyScalar(0.8), bend, phase);
        posy.triangle(a0, b0, b1);
        posy.triangle(b0, c0, b1);
      }
    }
  }
  // Panicles of berries, standing over them.
  const ball = new THREE.IcosahedronGeometry(1, 1);
  const corner = ball.attributes.position as THREE.BufferAttribute;
  for (let k = 0; k < 2; k++) {
    const yaw = rng() * 6.28;
    const top = at.clone().add(p.set(Math.cos(yaw) * size * 0.22, size * 0.86, Math.sin(yaw) * size * 0.22));
    const phase = rng() * 6.28;
    stalk(posy, at, at.clone().setY(top.y), top, 0.007, cane, 0.4 * size, phase);
    for (let i = 0; i < 17; i++) {
      const a = i * 2.4;
      const down = i / 17;
      const out = size * (0.05 + 0.17 * Math.sqrt(down)) * (0.75 + 0.5 * rng());
      const middle = top.clone().add(p.set(Math.cos(a) * out, size * (0.1 - 0.26 * down), Math.sin(a) * out));
      const r = size * (0.036 + 0.008 * rng());
      const lit = 0.75 + 0.5 * rng();
      let first = -1;
      for (let v = 0; v < corner.count; v++) {
        n.fromBufferAttribute(corner, v);
        // A small bright spot where the sky is mirrored in its skin.
        const gleam = Math.max(0, n.x * -0.35 + n.y * 0.85 + n.z * -0.35) ** 14;
        color.setRGB(0.5 * lit + 0.5 * gleam, 0.018 + 0.4 * gleam, 0.012 + 0.36 * gleam).multiplyScalar(0.55 + 0.45 * (n.y * 0.5 + 0.5));
        const index = posy.vertex(p.copy(n).multiplyScalar(r).add(middle), n, color, 0.4 * size, phase);
        if (v === 0) first = index;
      }
      for (let v = 0; v < corner.count; v += 3) posy.triangle(first + v, first + v + 1, first + v + 2);
    }
  }
  ball.dispose();
}
