import * as THREE from 'three';
import { createRng } from '../pond/rockGeometry';
import { createPaintedTexture } from '../utils/paintedTexture';
import { CreatureBuilder, placeBone, type CreatureModel, type PartLook } from './creatureMesh';

/** Bones of a terrapin (shell length 1 along +z, the middle of its shell's rim at the origin). */
export const TERRAPIN_BONES = 13;
const SHELL = 0;
const NECK = 1;
const NAPE = 2;
const HEAD = 3;
const TAIL = 4;
/** Upper arm and paddle of each leg: front left, front right, hind left, hind right (+x is left). */
const LEGS = [5, 7, 9, 11] as const;

const NECK_PART = 0.13;
const UPPER = 0.15;

const HALF_WIDTH = 0.375;

/** The shell's outline and height at angle `a` (0 ahead) and `r` 0 (top) .. 1 (rim). */
function shellPoint(a: number, r: number): [number, number, number] {
  const s = Math.sin(a);
  const c = Math.cos(a);
  // Broader behind, a little blunt ahead, with a saw-toothed rear rim.
  const saw = r > 0.95 && c < -0.35 ? 0.022 * Math.abs(((((a / Math.PI) * 12) % 1) + 1) % 1 - 0.5) * 2 : 0;
  const x = s * HALF_WIDTH * r * (1 - 0.09 * c) * (1 + saw);
  const z = c * 0.5 * r * (1 - 0.035 * Math.max(c, 0) ** 6) * (1 + saw);
  const dome = 0.285 * Math.pow(Math.max(0, 1 - Math.pow(r, 2.3)), 0.82);
  const keel = 0.02 * Math.exp(-((x / 0.028) ** 2)) * (1 - r ** 4) * Math.min(1, r * 4 + 0.4);
  return [x, dome + keel + 0.012, z];
}

export function createTerrapinModel(): CreatureModel {
  const b = new CreatureBuilder();
  const shellUv = (x: number, _y: number, z: number): readonly [number, number] => [
    (x / 0.86 + 0.5) * 0.5,
    z / 1.08 + 0.5,
  ];
  const carapace: PartLook = { bone: SHELL, uv: shellUv, gloss: 0.75 };
  const under: PartLook = { bone: SHELL, uv: shellUv, gloss: 0.2, tint: new THREE.Color(0.5, 0.42, 0.28) };
  const cols = 40;
  const rows = [1, 0.95, 0.86, 0.72, 0.55, 0.36, 0.16, 0.001];
  b.grid(rows.length, cols, true, (r, c) => shellPoint((c / cols) * Math.PI * 2, rows[r]), carapace);
  // Round the rim to the belly shield.
  b.grid(3, cols, true, (r, c) => {
    const [x, , z] = shellPoint((c / cols) * Math.PI * 2, 1);
    const inset = [1, 0.93, 0.001][2 - r];
    return [x * inset, [0.012, -0.045, -0.06][2 - r], z * inset];
  }, under);

  const skin = (bone: number, from: number, length: number, tint = 0xffffff): PartLook => ({
    bone,
    uv: (_x, _y, z, around) => [0.52 + around * 0.2, 0.98 - (from + (z / length) * 0.3) * 0.98],
    tint: new THREE.Color(tint),
    gloss: 0.6,
  });
  b.loft(
    [
      { z: -0.05, w: 0.066, top: 0.055 },
      { z: 0.03, w: 0.062, top: 0.052 },
      { z: NECK_PART + 0.015, w: 0.052, top: 0.046 },
    ],
    10,
    skin(NECK, 0, NECK_PART),
  );
  b.loft(
    [
      { z: -0.015, w: 0.052, top: 0.046 },
      { z: 0.06, w: 0.048, top: 0.043 },
      { z: NECK_PART + 0.02, w: 0.052, top: 0.044 },
    ],
    10,
    skin(NAPE, 0.32, NECK_PART),
  );
  const head = skin(HEAD, 0.66, 0.2);
  b.loft(
    [
      { z: -0.015, w: 0.05, top: 0.042 },
      { z: 0.03, w: 0.068, top: 0.055, bottom: 0.045 },
      { z: 0.08, w: 0.071, top: 0.058, bottom: 0.045 },
      { z: 0.125, w: 0.057, top: 0.05, bottom: 0.04 },
      { z: 0.165, w: 0.034, top: 0.035, bottom: 0.03 },
      { z: 0.185, w: 0.013, top: 0.018, bottom: 0.018, y: 0.006 },
    ],
    12,
    head,
  );
  for (const side of [-1, 1]) {
    b.ball(side * 0.054, 0.026, 0.118, 0.017, 0.019, 0.021, 8, {
      bone: HEAD,
      uv: (_x, y, z) => [0.9 + (z - 0.118) * 0.95, 0.9 + (y - 0.026) * 2],
      gloss: 1,
    });
  }
  b.loft(
    [
      { z: -0.05, w: 0.034, top: 0.028 },
      { z: 0.05, w: 0.022, top: 0.019 },
      { z: 0.13, w: 0.01, top: 0.009 },
      { z: 0.19, w: 0.003, top: 0.003 },
    ],
    7,
    skin(TAIL, 0.1, 0.2),
  );

  LEGS.forEach((bone, i) => {
    const hind = i > 1;
    const limb = (part: number, length: number): PartLook => ({
      bone: bone + part,
      uv: (_x, _y, z, around) => [0.76 + around * 0.22, 0.78 - part * 0.36 - (z / length) * 0.3],
      gloss: 0.5,
    });
    b.loft(
      [
        { z: -0.06, w: 0.06, top: 0.05 },
        { z: 0.03, w: 0.07, top: 0.056 },
        { z: 0.1, w: 0.056, top: 0.044 },
        { z: UPPER + 0.02, w: 0.046, top: 0.036 },
      ],
      9,
      limb(0, UPPER),
    );
    // A broad webbed paddle ending in claws.
    const long = hind ? 0.185 : 0.165;
    b.loft(
      [
        { z: -0.02, w: 0.044, top: 0.035 },
        { z: 0.04, w: 0.05, top: 0.03 },
        { z: 0.1, w: hind ? 0.07 : 0.062, top: 0.02 },
        { z: long - 0.015, w: hind ? 0.072 : 0.06, top: 0.011 },
        { z: long, w: 0.05, top: 0.006 },
      ],
      9,
      limb(1, long),
    );
    for (let k = 0; k < 4; k++) {
      const x = (k - 1.5) * 0.031;
      const from = long - 0.012;
      b.fan([[x - 0.007, 0.006, from], [x * 1.15, 0.0, from + 0.034 - Math.abs(k - 1.5) * 0.006], [x + 0.007, 0.006, from]], {
        bone: bone + 1,
        uv: () => [0.97, 0.03],
        tint: new THREE.Color(0.16, 0.13, 0.09),
        gloss: 0.8,
      });
    }
  });
  return b.build();
}

/** How a terrapin holds itself. All values glide. */
export interface TerrapinPose {
  /** Neck at ease: 0 short, 1 stretched out. */
  neck: number;
  /**
   * Head and neck drawn straight back into the shell, whatever the neck was doing: 0 not at all,
   * about 0.6 only snout and eyes at the rim, 1 gone from sight.
   */
  drawn: number;
  /** Legs folded away under the shell's rim, the forelegs in front of the snout (0..1). */
  fold: number;
  /** Turn and lift of the head (radians, + left and up). */
  headYaw: number;
  headPitch: number;
  /** Per leg: direction (degrees from straight ahead, outward) and lift (+ up). */
  readonly swing: [number, number, number, number];
  readonly lift: [number, number, number, number];
  /** Legs drawn in (0..1). */
  tuck: number;
  tail: number;
}

const ORIGIN = new THREE.Vector3();
const HIPS = [
  [0.235, -0.01, 0.285],
  [-0.235, -0.01, 0.285],
  [0.225, -0.012, -0.315],
  [-0.225, -0.012, -0.315],
] as const;

/** Legs folded away: direction of arm and paddle (degrees from straight ahead), front and hind. */
const FOLDED = [
  [24, -42],
  [52, 178],
] as const;

/** Sets the bones of a terrapin whose shell frame (scaled to its length) is `frame`. */
export function poseTerrapin(bones: readonly THREE.Matrix4[], frame: THREE.Matrix4, pose: Readonly<TerrapinPose>): void {
  const { lerp, degToRad } = THREE.MathUtils;
  bones[SHELL].copy(frame);
  // The neck comes out from below the rim and curves up; drawn in, all of it lies inside the shell.
  const out = 1 - pose.drawn;
  ORIGIN.set(0, lerp(-0.012, -0.045, out), lerp(0.005, lerp(0.21, 0.42, pose.neck), out));
  const bend = (bone: number, share: number, rise: number, length: number): void => {
    const yaw = pose.headYaw * share * out;
    placeBone(bones[bone], frame, ORIGIN, Math.sin(yaw), Math.tan((pose.headPitch * share + rise) * out), Math.cos(yaw), length);
  };
  // The neck curves before the head does.
  bend(NECK, 0.35, 0.24, NECK_PART);
  bend(NAPE, 0.75, 0.16, NECK_PART);
  bend(HEAD, 1, 0, 0);
  LEGS.forEach((bone, i) => {
    const [x, y, z] = HIPS[i];
    const side = Math.sign(x);
    const hind = i > 1;
    const inward = 1 - 0.32 * Math.max(pose.tuck, pose.fold);
    ORIGIN.set(x * inward, y, z * inward);
    const [arm, paddle] = FOLDED[hind ? 1 : 0];
    const swing = degToRad(pose.swing[i]);
    const a = lerp(swing, degToRad(arm), pose.fold);
    // The paddle trails the arm: bent forward in front, back behind.
    const b = lerp(swing + (hind ? 0.42 : -0.5) * (1 - pose.tuck * 0.3), degToRad(paddle), pose.fold);
    const lift = pose.lift[i] * (1 - 0.8 * pose.fold);
    placeBone(bones[bone], frame, ORIGIN, side * Math.sin(a), lift, Math.cos(a), UPPER);
    placeBone(bones[bone + 1], frame, ORIGIN, side * Math.sin(b), lift * 0.6 - 0.05, Math.cos(b), 0);
  });
  ORIGIN.set(0, -0.005, -0.46);
  // The tail is laid sideways under the rim.
  const tail = lerp(pose.tail, 1.25, pose.fold);
  placeBone(bones[TAIL], frame, ORIGIN, Math.sin(tail), -0.12, -Math.cos(tail), 0);
}

/** Left half: the shell seen from above. Right half: striped neck and head, scaly legs, eyes. */
export function paintTerrapinTexture(): THREE.Texture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size * 2;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = createRng(2207);

  // --- Shell. Canvas x runs with +x of the shell, up is its front.
  const px = (x: number): number => (x / 0.86 + 0.5) * size;
  const py = (z: number): number => (0.5 - z / 1.08) * size;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, size, size);
  ctx.clip();
  ctx.fillStyle = '#3a2c18';
  ctx.fillRect(0, 0, size, size);
  type Point = readonly [number, number];
  /** One horny plate: ochre in the middle, growth rings, dark towards its seams. */
  const scute = (points: readonly Point[], light: string, dark: string): void => {
    let cx = 0;
    let cy = 0;
    for (const [x, z] of points) {
      cx += px(x) / points.length;
      cy += py(z) / points.length;
    }
    const reach = Math.max(...points.map(([x, z]) => Math.hypot(px(x) - cx, py(z) - cy)));
    const trace = (scale: number): void => {
      ctx.beginPath();
      points.forEach(([x, z], i) => {
        const qx = cx + (px(x) - cx) * scale;
        const qy = cy + (py(z) - cy) * scale;
        if (i === 0) ctx.moveTo(qx, qy);
        else ctx.lineTo(qx, qy);
      });
      ctx.closePath();
    };
    const g = ctx.createRadialGradient(cx + 3, cy - 4, reach * 0.08, cx, cy, reach);
    g.addColorStop(0, light);
    g.addColorStop(0.55, light);
    g.addColorStop(1, dark);
    trace(1);
    ctx.fillStyle = g;
    ctx.fill();
    for (let ring = 0.86; ring > 0.25; ring -= 0.13) {
      trace(ring + (rng() - 0.5) * 0.02);
      ctx.strokeStyle = ring > 0.6 ? 'rgba(26,17,6,0.34)' : 'rgba(26,17,6,0.2)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    // Radiating flecks.
    for (let i = 0; i < 16; i++) {
      const a = rng() * Math.PI * 2;
      ctx.strokeStyle = rng() < 0.5 ? 'rgba(28,18,8,0.28)' : 'rgba(214,176,104,0.2)';
      ctx.lineWidth = 1 + rng() * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * reach * 0.2, cy + Math.sin(a) * reach * 0.2);
      ctx.lineTo(cx + Math.cos(a) * reach * (0.4 + rng() * 0.3), cy + Math.sin(a) * reach * (0.4 + rng() * 0.3));
      ctx.stroke();
    }
    trace(1);
    ctx.strokeStyle = '#1b1208';
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.stroke();
  };
  const rim = (a: number, r: number): Point => {
    const [x, , z] = shellPoint(a, r);
    return [x * 1.02, z * 1.02];
  };
  const pick = (): [string, string] => {
    const warm = rng();
    const l = 37 + rng() * 6;
    return [`hsl(${32 + warm * 8},${29 + warm * 8}%,${l}%)`, `hsl(${28 + warm * 6},34%,${l * 0.52}%)`];
  };
  const INNER = 0.8;
  // Twelve plates along each side of the rim.
  for (let i = 0; i < 24; i++) {
    const from = (i / 24) * Math.PI * 2;
    const to = ((i + 1) / 24) * Math.PI * 2;
    const mid = (from + to) / 2;
    scute([rim(from, 1.06), rim(mid, 1.06), rim(to, 1.06), rim(to, INNER), rim(mid, INNER), rim(from, INNER)], ...pick());
  }
  // Five plates along the keel, and four large ones down each flank fitted between them.
  const spine = [0.41, 0.265, 0.09, -0.125, -0.32, -0.42] as const;
  const wide = [0.1, 0.13, 0.135, 0.125, 0.1] as const;
  const middle = wide.map((_, i) => (spine[i] + spine[i + 1]) / 2);
  const outerAt = [0.16, 0.98, 1.55, 2.12, 2.98] as const;
  for (const side of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const plate: Point[] = [];
      if (i === 0) plate.push([side * 0.07, spine[0]]);
      plate.push([side * wide[i], middle[i]], [side * 0.07, spine[i + 1]], [side * wide[i + 1], middle[i + 1]]);
      if (i === 3) plate.push([side * 0.07, spine[5]]);
      for (const t of [1, 0.66, 0.33, 0]) {
        plate.push(rim(side * THREE.MathUtils.lerp(outerAt[i], outerAt[i + 1], t), INNER));
      }
      scute(plate, ...pick());
    }
  }
  for (let i = 0; i < 5; i++) {
    scute(
      [[-0.07, spine[i]], [0.07, spine[i]], [wide[i], middle[i]], [0.07, spine[i + 1]], [-0.07, spine[i + 1]], [-wide[i], middle[i]]],
      ...pick(),
    );
  }
  // The keel is worn pale; algae settle on the rear plates.
  const keel = ctx.createLinearGradient(px(-0.03), 0, px(0.03), 0);
  keel.addColorStop(0, 'rgba(206,164,92,0)');
  keel.addColorStop(0.5, 'rgba(206,164,92,0.42)');
  keel.addColorStop(1, 'rgba(206,164,92,0)');
  ctx.fillStyle = keel;
  ctx.fillRect(px(-0.03), py(0.4), px(0.03) - px(-0.03), py(-0.42) - py(0.4));
  for (let i = 0; i < 46; i++) {
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * 0.95;
    const [x, , z] = shellPoint(a, r);
    const rr = 8 + rng() * 24;
    const g = ctx.createRadialGradient(px(x), py(z), 0, px(x), py(z), rr);
    const strength = 0.05 + 0.14 * rng() * (z < 0 ? 1.4 : 0.6);
    g.addColorStop(0, `rgba(58,78,30,${strength * 1.6})`);
    g.addColorStop(1, 'rgba(58,78,30,0)');
    ctx.fillStyle = g;
    ctx.fillRect(px(x) - rr, py(z) - rr, rr * 2, rr * 2);
  }
  ctx.restore();

  // --- Skin.
  ctx.save();
  ctx.translate(size, 0);
  ctx.fillStyle = '#6d6848';
  ctx.fillRect(0, 0, size, size);
  // Neck and head: pale stripes running along (around 0.5: the sides).
  const across = (around: number): number => (0.04 + around * 0.4) * size;
  for (const [around, width, color] of [
    [0.2, 7, 'rgba(26,24,14,0.75)'],
    [0.3, 7, 'rgba(214,194,118,0.8)'],
    [0.4, 7, 'rgba(24,22,12,0.8)'],
    [0.52, 9, 'rgba(222,190,108,0.85)'],
    [0.64, 7, 'rgba(24,22,12,0.7)'],
    [0.85, 46, 'rgba(178,160,112,0.7)'],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(across(around), 0);
    ctx.lineTo(across(around), size);
    ctx.stroke();
  }
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = rng() < 0.6 ? 'rgba(18,16,8,0.28)' : 'rgba(190,180,120,0.16)';
    ctx.fillRect(rng() * size * 0.46, rng() * size, 2 + rng() * 3, 2 + rng() * 3);
  }
  // Legs: overlapping scales, an ochre band along the leading edge.
  const legs = size * 0.5;
  const band = ctx.createLinearGradient(legs, 0, size, 0);
  band.addColorStop(0, 'rgba(74,68,44,1)');
  band.addColorStop(0.34, 'rgba(116,104,66,1)');
  band.addColorStop(0.52, 'rgba(196,144,70,1)');
  band.addColorStop(0.7, 'rgba(138,118,72,1)');
  band.addColorStop(1, 'rgba(112,102,68,1)');
  ctx.fillStyle = band;
  ctx.fillRect(legs, size * 0.18, size - legs, size * 0.82);
  for (let y = size * 0.18; y < size; y += 11) {
    for (let x = legs; x < size; x += 13) {
      ctx.strokeStyle = 'rgba(16,13,6,0.45)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x + ((y / 11) % 2) * 6.5, y, 6.5, 0.1 * Math.PI, 0.9 * Math.PI);
      ctx.stroke();
    }
  }
  // Eye: yellow ring round a dark pupil.
  const ex = size * 0.8;
  const ey = size * 0.1;
  ctx.fillStyle = '#17130a';
  ctx.fillRect(size * 0.68, 0, size * 0.32, size * 0.175);
  ctx.fillStyle = '#b8902f';
  ctx.beginPath();
  ctx.arc(ex, ey, 19, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0a0804';
  ctx.beginPath();
  ctx.arc(ex, ey, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(size * 0.93, size * 0.95, size * 0.07, size * 0.05);
  ctx.restore();

  const texture = createPaintedTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
