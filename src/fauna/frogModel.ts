import * as THREE from 'three';
import { createRng } from '../pond/rockGeometry';
import { createPaintedTexture } from '../utils/paintedTexture';
import { CreatureBuilder, placeBone, type CreatureModel, type PartLook, type Ring } from './creatureMesh';

/** Bones of a frog (body length 1 along +z, the middle of its body at the origin). */
export const FROG_BONES = 16;
const BODY = 0;
const SAC_L = 1;
const SAC_R = 2;
/** Per hind leg: thigh, shank, foot, toes. Per front leg: upper, lower. */
const HIND = [3, 7] as const;
const FRONT = [11, 13] as const;
const LIDS = 15;

const THIGH = 0.4;
const SHANK = 0.42;
const FOOT = 0.24;
const TOES = 0.27;
const UPPER = 0.2;
const LOWER = 0.23;

/** Coat of each colour variant: ground, pattern, stripe along the back, belly. */
const COATS = [
  { ground: '#5f7f33', dark: '#26301a', stripe: '#b9c46d', leg: '#64803a' },
  { ground: '#7a6b3f', dark: '#2f2718', stripe: '#c9b77e', leg: '#75683f' },
  { ground: '#4d6d3f', dark: '#1d2a1b', stripe: '#93ad66', leg: '#53703f' },
] as const;
/** Texture cell of one coat (u), the last quarter holds the eyes. */
export const FROG_VARIANTS = COATS.length;
export const FROG_VARIANT_SHIFT = 0.25;

export function createFrogModel(): CreatureModel {
  const b = new CreatureBuilder();
  const cream = new THREE.Color(0xcfcaa4);
  const white = new THREE.Color(1, 1, 1);
  // Seen from above: the back's painting lies over the body, the limbs' below it.
  const skin: PartLook = {
    bone: BODY,
    uv: (x, _y, z) => [THREE.MathUtils.clamp(x / 0.62 + 0.5, 0.02, 0.98) * 0.25, THREE.MathUtils.clamp(z * 0.47 + 0.75, 0.52, 0.985)],
    tint: white,
    belly: cream,
    gloss: 0.8,
  };
  const limb = (bone: number, from: number, length: number): PartLook => ({
    bone,
    uv: (_x, _y, z, around) => [(0.06 + around * 0.88) * 0.25, 0.02 + (from + z / length) * 0.115],
    tint: white,
    belly: cream,
    gloss: 0.7,
  });
  const web: PartLook = {
    bone: 0,
    uv: (x, _y, z) => [0.125 + x * 0.3, 0.46 + z * 0.05],
    tint: new THREE.Color(0.56, 0.58, 0.42),
    gloss: 0.12,
  };

  const body: Ring[] = [
    { z: 0.5, w: 0.045, top: 0.022, bottom: 0.03, y: 0.0 },
    { z: 0.475, w: 0.1, top: 0.042, bottom: 0.05, y: 0.004 },
    { z: 0.41, w: 0.158, top: 0.074, bottom: 0.066, y: 0.008 },
    { z: 0.32, w: 0.2, top: 0.104, bottom: 0.08, y: 0.012 },
    { z: 0.22, w: 0.216, top: 0.122, bottom: 0.092, y: 0.012 },
    { z: 0.1, w: 0.232, top: 0.136, bottom: 0.108, y: 0.008 },
    { z: -0.03, w: 0.25, top: 0.15, bottom: 0.122, y: 0.004 },
    { z: -0.15, w: 0.246, top: 0.156, bottom: 0.12, y: 0 },
    { z: -0.27, w: 0.205, top: 0.138, bottom: 0.1, y: -0.006 },
    { z: -0.37, w: 0.144, top: 0.1, bottom: 0.074, y: -0.014 },
    { z: -0.45, w: 0.078, top: 0.055, bottom: 0.045, y: -0.024 },
    { z: -0.49, w: 0.026, top: 0.02, bottom: 0.02, y: -0.03 },
  ];
  b.loft(body, 16, skin);

  for (const side of [-1, 1]) {
    // Domed eyes: a skin-coloured socket, and the gold-ringed eye turned out and up.
    b.ball(side * 0.128, 0.098, 0.262, 0.058, 0.05, 0.072, 9, { ...skin, belly: undefined });
    const eyeX = side * 0.146;
    b.ball(eyeX, 0.112, 0.27, 0.05, 0.046, 0.054, 12, {
      bone: BODY,
      uv: (x, y, z) => {
        // Looked at along its own axis (outward, half up).
        const dx = (x - eyeX) / 0.05;
        const dy = (y - 0.112) / 0.046;
        const dz = (z - 0.27) / 0.054;
        const across = dy * 0.72 - dx * side * 0.69;
        return [0.875 + dz * 0.12, 0.75 + across * 0.24];
      },
      fixedUv: true,
      gloss: 1,
    });
    // Vocal sacs at the corners of the mouth: hardly there until it calls.
    b.ball(0, 0, 0, 1, 1, 1, 10, {
      bone: side < 0 ? SAC_R : SAC_L,
      uv: () => [0.875, 0.2],
      tint: new THREE.Color(0xb9b8a4),
      fixedUv: true,
      gloss: 0.9,
    });
  }
  // Two pale folds running down the back beside the stripe (they catch the light).
  for (const side of [-1, 1]) {
    b.loft(
      [0.24, 0.1, -0.05, -0.2, -0.33].map((z, i) => ({
        x: side * [0.13, 0.142, 0.15, 0.138, 0.1][i],
        y: [0.106, 0.118, 0.126, 0.12, 0.086][i],
        z,
        w: 0.014,
        top: 0.016,
      })),
      5,
      { ...skin, bone: LIDS, tint: new THREE.Color(1.5, 1.42, 1.1), belly: undefined },
    );
  }

  for (const first of HIND) {
    b.loft(
      [
        { z: -0.05, w: 0.05, top: 0.05 },
        { z: 0.03, w: 0.1, top: 0.085 },
        { z: 0.14, w: 0.104, top: 0.088 },
        { z: 0.27, w: 0.074, top: 0.066 },
        { z: 0.37, w: 0.046, top: 0.046 },
        { z: THIGH + 0.03, w: 0.03, top: 0.032 },
      ],
      9,
      limb(first, 0, THIGH),
    );
    b.loft(
      [
        { z: -0.03, w: 0.03, top: 0.032 },
        { z: 0.05, w: 0.056, top: 0.052 },
        { z: 0.15, w: 0.062, top: 0.056 },
        { z: 0.28, w: 0.042, top: 0.04 },
        { z: 0.38, w: 0.026, top: 0.027 },
        { z: SHANK + 0.02, w: 0.024, top: 0.024 },
      ],
      8,
      limb(first + 1, 1, SHANK),
    );
    b.loft(
      [
        { z: -0.02, w: 0.022, top: 0.022 },
        { z: 0.08, w: 0.026, top: 0.022 },
        { z: FOOT + 0.01, w: 0.034, top: 0.016 },
      ],
      6,
      limb(first + 2, 2, FOOT),
    );
    // Long webbed toes.
    const tips = [[-0.115, 0.13], [-0.066, 0.2], [0.004, TOES], [0.066, 0.2], [0.108, 0.12]] as const;
    const fan: [number, number, number][] = [[0, 0.004, -0.02]];
    tips.forEach(([x, z], i) => {
      fan.push([x, 0.004, z]);
      const next = tips[i + 1];
      if (next) fan.push([((x + next[0]) / 2) * 0.86, 0.002, ((z + next[1]) / 2) * 0.72]);
    });
    b.fan(fan, { ...web, bone: first + 3 });
  }

  for (const first of FRONT) {
    b.loft(
      [
        { z: -0.04, w: 0.04, top: 0.04 },
        { z: 0.05, w: 0.05, top: 0.048 },
        { z: 0.14, w: 0.036, top: 0.036 },
        { z: UPPER + 0.02, w: 0.026, top: 0.026 },
      ],
      7,
      limb(first, 0, UPPER),
    );
    b.loft(
      [
        { z: -0.02, w: 0.026, top: 0.026 },
        { z: 0.06, w: 0.034, top: 0.032 },
        { z: 0.14, w: 0.022, top: 0.022 },
        { z: LOWER * 0.8, w: 0.026, top: 0.014 },
      ],
      7,
      limb(first + 1, 1, LOWER),
    );
    // Four slim fingers.
    const fingers = [[-0.07, 0.21], [-0.022, 0.262], [0.03, 0.262], [0.074, 0.205]] as const;
    for (const [x, z] of fingers) {
      b.fan([[x * 0.2 - 0.01, 0.004, 0.16], [x, 0.004, z], [x * 0.2 + 0.012, 0.004, 0.165]], { ...web, bone: first + 1 });
    }
  }
  return b.build();
}

/** How a frog holds itself. All values glide; the legs follow. */
export interface FrogPose {
  /** Hind legs: 0 folded under it, 1 stretched out behind. */
  stretch: number;
  /** The same for each leg when they do not kick together (added to `stretch`). */
  readonly step: [number, number];
  /** Front legs: 0 propped on the ground, -1 swept back along the body, 1 reaching out ahead. */
  reach: number;
  /** 1: legs spread and hanging loosely, floating at the surface. */
  sprawl: number;
  /** Vocal sacs, 0 .. 1. */
  sacs: number;
}

const ORIGIN = new THREE.Vector3();
const lerp = THREE.MathUtils.lerp;

/** Sets the bones of a frog whose body frame (scaled to its length) is `frame`. */
export function poseFrog(bones: readonly THREE.Matrix4[], frame: THREE.Matrix4, pose: Readonly<FrogPose>): void {
  bones[BODY].copy(frame);
  bones[LIDS].copy(frame);
  [SAC_L, SAC_R].forEach((bone, i) => {
    const side = i === 0 ? 1 : -1;
    const r = 0.012 + pose.sacs * 0.088;
    bones[bone].makeScale(r, r, r).setPosition(side * (0.15 + pose.sacs * 0.055), -0.012, 0.33).premultiply(frame);
  });
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? 1 : -1;
    const out = THREE.MathUtils.clamp(pose.stretch + pose.step[i], 0, 1);
    const { sprawl } = pose;
    // Angles in the horizontal plane, from straight ahead (0) round the side (90°) to behind (180°).
    const aim = (bone: number, degrees: number, lift: number, length: number): void => {
      const a = THREE.MathUtils.degToRad(degrees);
      placeBone(bones[bone], frame, ORIGIN, side * Math.sin(a), lift, Math.cos(a), length);
    };
    const hind = HIND[i];
    ORIGIN.set(side * 0.105, -0.028, -0.335);
    aim(hind, lerp(lerp(40, 166, out), 118, sprawl), lerp(lerp(0.2, -0.02, out), -0.16, sprawl), THIGH);
    aim(hind + 1, lerp(lerp(197, 177, out), 172, sprawl), lerp(lerp(-0.2, 0, out), -0.22, sprawl), SHANK);
    aim(hind + 2, lerp(lerp(28, 172, out), 128, sprawl), lerp(lerp(-0.06, 0, out), -0.1, sprawl), FOOT);
    aim(hind + 3, lerp(lerp(42, 176, out), 146, sprawl), 0, TOES);

    const back = Math.max(0, -pose.reach);
    const ahead = Math.max(0, pose.reach);
    const front = FRONT[i];
    ORIGIN.set(side * 0.17, -0.035, 0.15);
    aim(front, lerp(lerp(lerp(108, 156, back), 48, ahead), 84, sprawl), lerp(lerp(lerp(-0.42, -0.08, back), -0.12, ahead), -0.2, sprawl), UPPER);
    aim(front + 1, lerp(lerp(lerp(30, 172, back), 12, ahead), 40, sprawl), lerp(lerp(lerp(-0.4, -0.03, back), -0.26, ahead), -0.24, sprawl), LOWER);
  }
}

/** Atlas: three coats side by side (back above, limbs below) and the eye in the last quarter. */
export function paintFrogTexture(): THREE.Texture {
  const cell = 256;
  const canvas = document.createElement('canvas');
  canvas.width = cell * 4;
  canvas.height = cell * 2;
  const ctx = canvas.getContext('2d')!;
  const rng = createRng(4711);
  const blot = (x: number, y: number, r: number, stretch: number, angle: number): void => {
    ctx.beginPath();
    for (let i = 0; i <= 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const wobble = r * (0.8 + 0.32 * Math.sin(a * 3 + x) * Math.cos(a * 2 + y));
      const px = Math.cos(a) * wobble * stretch;
      const py = Math.sin(a) * wobble;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      if (i === 0) ctx.moveTo(x + px * c - py * s, y + px * s + py * c);
      else ctx.lineTo(x + px * c - py * s, y + px * s + py * c);
    }
    ctx.fill();
  };
  COATS.forEach((coat, k) => {
    ctx.save();
    ctx.translate(k * cell, 0);
    ctx.beginPath();
    ctx.rect(0, 0, cell, cell * 2);
    ctx.clip();
    // The back: snout at the top of the canvas (v = 1), which is flipped on upload.
    ctx.fillStyle = coat.ground;
    ctx.fillRect(0, 0, cell, cell);
    const flank = ctx.createLinearGradient(0, 0, cell, 0);
    flank.addColorStop(0, 'rgba(30,26,14,0.55)');
    flank.addColorStop(0.2, 'rgba(30,26,14,0)');
    flank.addColorStop(0.8, 'rgba(30,26,14,0)');
    flank.addColorStop(1, 'rgba(30,26,14,0.55)');
    ctx.fillStyle = flank;
    ctx.fillRect(0, 0, cell, cell);
    // Paired, not quite even spots down both sides of the back.
    ctx.fillStyle = coat.dark;
    ctx.globalAlpha = 0.86;
    for (let i = 0; i < 7; i++) {
      const y = 66 + i * 26 + rng() * 6;
      for (const side of [-1, 1]) {
        blot(cell / 2 + side * (30 + rng() * 10), y + rng() * 14, 7 + rng() * 6, 1 + rng() * 0.7, rng() * 1.2);
        if (rng() < 0.8) blot(cell / 2 + side * (82 + rng() * 18), y + rng() * 18, 6 + rng() * 6, 1.2, rng() * 2);
      }
    }
    // A dark mask from the nostril through the eye to the shoulder.
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.strokeStyle = coat.dark;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(cell / 2 + side * 22, 14);
      ctx.quadraticCurveTo(cell / 2 + side * 62, 30, cell / 2 + side * 92, 84);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // The pale stripe down the spine.
    const stripe = ctx.createLinearGradient(0, 8, 0, cell);
    stripe.addColorStop(0, coat.stripe);
    stripe.addColorStop(1, coat.stripe);
    ctx.strokeStyle = stripe;
    ctx.lineWidth = 8;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.moveTo(cell / 2, 10);
    ctx.bezierCurveTo(cell / 2 + 3, 80, cell / 2 - 3, 160, cell / 2, cell);
    ctx.stroke();
    // Warts and freckles.
    for (let i = 0; i < 420; i++) {
      ctx.globalAlpha = 0.1 + rng() * 0.16;
      ctx.fillStyle = rng() < 0.55 ? '#10140a' : '#e6e3ac';
      ctx.beginPath();
      ctx.arc(rng() * cell, rng() * cell, 0.8 + rng() * 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // The limbs, barred across.
    ctx.fillStyle = coat.leg;
    ctx.fillRect(0, cell, cell, cell);
    ctx.fillStyle = coat.dark;
    for (let part = 0; part < 4; part++) {
      const bottom = cell * 2 * (1 - 0.02 - part * 0.115);
      for (let i = 0; i < 4; i++) {
        ctx.globalAlpha = 0.78;
        const y = bottom - (0.16 + i * 0.235) * 0.115 * cell * 2;
        ctx.beginPath();
        ctx.ellipse(cell * 0.24 + rng() * 16, y, cell * (0.2 + rng() * 0.12), 4.2 + rng() * 2.4, (rng() - 0.5) * 0.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (let i = 0; i < 260; i++) {
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = rng() < 0.5 ? '#10140a' : '#e6e3ac';
      ctx.fillRect(rng() * cell, cell + rng() * cell, 2.4, 2.4);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  });
  // The eye: black pupil lying level, gold ring, dark rim. Below it plain white (vocal sacs).
  const ex = cell * 3.5;
  const ey = cell / 2;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(cell * 3, cell, cell, cell);
  ctx.fillStyle = '#1a1609';
  ctx.fillRect(cell * 3, 0, cell, cell);
  const iris = ctx.createRadialGradient(ex, ey, 22, ex, ey, 92);
  iris.addColorStop(0, '#8d6a1f');
  iris.addColorStop(0.45, '#d8ab45');
  iris.addColorStop(0.8, '#a67b2a');
  iris.addColorStop(1, '#241a09');
  ctx.fillStyle = iris;
  ctx.beginPath();
  ctx.arc(ex, ey, 92, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#060503';
  ctx.beginPath();
  ctx.ellipse(ex, ey, 52, 37, 0, 0, Math.PI * 2);
  ctx.fill();
  const texture = createPaintedTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
