import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { createPaintedTexture } from '../utils/paintedTexture';
import { CreatureBuilder, placeBone, type CreatureModel, type PartLook, type Ring } from './creatureMesh';

/**
 * Autumn's Daurian redstart (jobitaki), the birds of the cherry blossom, Japanese white-eye (mejiro) and brown-eared bulbul (hiyodori), and
 * those of winter: the northern long-tailed tit with its white face (shima-enaga) and the kingfisher
 * (kawasemi).
 */
export type BirdKind = 'whiteEye' | 'bulbul' | 'enaga' | 'kawasemi' | 'jobitaki';

/**
 * Measures of a bird of length 1 (tip of the bill to tip of the tail) along +z, the middle of its
 * body at the origin. In a wing's own plane `out` runs from the shoulder to the wing's tip, `back`
 * toward the tail.
 */
interface BirdShape {
  readonly body: readonly Ring[];
  /** Where the neck leaves the body, middle of the head from there, and its radii. */
  readonly neck: readonly [number, number, number];
  readonly head: readonly [number, number, number];
  readonly headSize: readonly [number, number, number];
  /** The bill: length, thickness, and how far its tip bends down. */
  readonly bill: readonly [number, number, number];
  /** How high and how far forward from the neck the eye lies on the head, its radius, and the ring of white feathers round it (0: none). */
  readonly eye: readonly [number, number];
  readonly eyeSize: number;
  readonly eyeRing: number;
  /** Shaggy feathers on the nape (0: none). */
  readonly crest: number;
  readonly shoulder: readonly [number, number, number];
  /** Arm (shoulder to wrist) and hand; longest primary and secondary, and the width of a feather. */
  readonly arm: number;
  readonly hand: number;
  readonly primary: number;
  readonly secondary: number;
  readonly vane: number;
  /** The tail: root, length, width of a feather. */
  readonly tailRoot: readonly [number, number];
  readonly tail: number;
  readonly tailVane: number;
  /** Lengths of the tail's feathers from the middle one outward (shares; 1: all alike). */
  readonly tailSteps?: readonly number[];
  /** From which pair on (1: next to the middle feather) they wear `tailEdge`. */
  readonly tailEdgeFrom?: number;
  readonly hip: readonly [number, number, number];
  readonly leg: number;
  /** How far folded wings point in over the back (1: they cover it). */
  readonly closeWings?: number;
  /** Where on the body's side the feathers of the arm take their colour from (u of the plumage). */
  readonly coat?: number;
  /** Its neck, next to the usual width (nearly the head's). */
  readonly slimNeck?: number;
  readonly cells?: FeatherCells;
}

/** Which cell of the plumage each kind of feather wears; `tailEdge`: the two outer pairs of the tail. */
interface FeatherCells {
  readonly primary: number;
  readonly secondary: number;
  readonly handCovert: number;
  readonly armCovert: number;
  readonly tail: number;
  readonly tailEdge: number;
}
const CELLS: FeatherCells = { primary: 0, secondary: 1, handCovert: 2, armCovert: 2, tail: 3, tailEdge: 3 };

const SHAPES: Readonly<Record<BirdKind, BirdShape>> = {
  // Round, with hardly any neck, a short square tail and a needle of a bill.
  whiteEye: {
    body: [
      { z: -0.25, w: 0.03, top: 0.024, y: 0.012 },
      { z: -0.18, w: 0.07, top: 0.052, bottom: 0.058, y: 0.004 },
      { z: -0.09, w: 0.112, top: 0.086, bottom: 0.1 },
      { z: 0.0, w: 0.134, top: 0.104, bottom: 0.122 },
      { z: 0.09, w: 0.138, top: 0.106, bottom: 0.124 },
      { z: 0.17, w: 0.122, top: 0.098, bottom: 0.106, y: 0.006 },
      { z: 0.24, w: 0.094, top: 0.08, bottom: 0.08, y: 0.014 },
      { z: 0.29, w: 0.05, top: 0.045, y: 0.02 },
    ],
    neck: [0, 0.02, 0.225],
    head: [0, 0.018, 0.098],
    headSize: [0.084, 0.082, 0.098],
    bill: [0.088, 0.0145, 0.012],
    eye: [0.048, 0.128],
    eyeSize: 0.0175,
    eyeRing: 0.042,
    crest: 0,
    shoulder: [0.082, 0.05, 0.15],
    arm: 0.17,
    hand: 0.07,
    primary: 0.4,
    secondary: 0.285,
    vane: 0.072,
    tailRoot: [0.012, -0.2],
    tail: 0.31,
    tailVane: 0.058,
    hip: [0.045, -0.075, -0.015],
    leg: 0.12,
  },
  // Long and slender, with a long tail, a strong bill and an untidy crown.
  bulbul: {
    body: [
      { z: -0.18, w: 0.026, top: 0.02, y: 0.006 },
      { z: -0.13, w: 0.05, top: 0.038, bottom: 0.042, y: 0.002 },
      { z: -0.06, w: 0.078, top: 0.06, bottom: 0.07 },
      { z: 0.02, w: 0.091, top: 0.072, bottom: 0.086 },
      { z: 0.1, w: 0.092, top: 0.074, bottom: 0.086 },
      { z: 0.17, w: 0.08, top: 0.067, bottom: 0.072, y: 0.004 },
      { z: 0.23, w: 0.061, top: 0.054, bottom: 0.054, y: 0.01 },
      { z: 0.27, w: 0.034, top: 0.032, y: 0.014 },
    ],
    neck: [0, 0.014, 0.23],
    head: [0, 0.012, 0.08],
    headSize: [0.053, 0.052, 0.076],
    bill: [0.092, 0.0135, 0.014],
    eye: [0.026, 0.104],
    eyeSize: 0.0125,
    eyeRing: 0,
    crest: 0.062,
    shoulder: [0.058, 0.034, 0.145],
    arm: 0.15,
    hand: 0.06,
    primary: 0.37,
    secondary: 0.27,
    vane: 0.062,
    tailRoot: [0.006, -0.13],
    tail: 0.42,
    tailVane: 0.05,
    hip: [0.034, -0.052, -0.01],
    leg: 0.085,
  },
  // A ball of down with a stub of a bill and a tail longer than all the rest.
  enaga: {
    body: [
      { z: -0.17, w: 0.036, top: 0.03, y: 0.012 },
      { z: -0.125, w: 0.104, top: 0.074, bottom: 0.078, y: 0.004 },
      { z: -0.055, w: 0.158, top: 0.114, bottom: 0.126 },
      { z: 0.015, w: 0.176, top: 0.13, bottom: 0.142 },
      { z: 0.08, w: 0.171, top: 0.13, bottom: 0.14 },
      { z: 0.13, w: 0.146, top: 0.108, bottom: 0.122 },
      { z: 0.175, w: 0.108, top: 0.076, bottom: 0.096, y: -0.004 },
      { z: 0.21, w: 0.05, top: 0.034, bottom: 0.05, y: -0.008 },
    ],
    neck: [0, 0.052, 0.14],
    head: [0, 0.036, 0.092],
    headSize: [0.11, 0.1, 0.104],
    bill: [0.052, 0.016, 0.008],
    // High on the head: seen from above, a white ball without eyes is no bird.
    eye: [0.09, 0.141],
    eyeSize: 0.0195,
    eyeRing: 0,
    crest: 0,
    shoulder: [0.114, 0.066, 0.1],
    arm: 0.15,
    hand: 0.06,
    primary: 0.35,
    secondary: 0.255,
    vane: 0.066,
    tailRoot: [0.014, -0.125],
    tail: 0.54,
    tailVane: 0.046,
    tailSteps: [0.95, 1, 0.83, 0.62],
    hip: [0.045, -0.085, -0.01],
    leg: 0.11,
    closeWings: 0.75,
    coat: 0.16,
    slimNeck: 0.78,
    // Black flight feathers, white-edged ones next to the body and at the sides of the tail, rosy shoulders.
    cells: { primary: 0, secondary: 1, handCovert: 2, armCovert: 3, tail: 0, tailEdge: 1 },
  },
  // Stocky and short-tailed behind a big head and a dagger of a bill, on tiny feet.
  kawasemi: {
    body: [
      { z: -0.25, w: 0.028, top: 0.022, y: 0.008 },
      { z: -0.18, w: 0.064, top: 0.048, bottom: 0.054, y: 0.003 },
      { z: -0.09, w: 0.1, top: 0.076, bottom: 0.092 },
      { z: -0.01, w: 0.117, top: 0.092, bottom: 0.11 },
      { z: 0.07, w: 0.117, top: 0.093, bottom: 0.108 },
      { z: 0.14, w: 0.103, top: 0.088, bottom: 0.092, y: 0.005 },
      { z: 0.195, w: 0.084, top: 0.074, bottom: 0.072, y: 0.012 },
      { z: 0.235, w: 0.048, top: 0.043, y: 0.016 },
    ],
    neck: [0, 0.018, 0.16],
    head: [0, 0.016, 0.1],
    headSize: [0.083, 0.078, 0.118],
    bill: [0.185, 0.022, 0.002],
    eye: [0.036, 0.148],
    eyeSize: 0.0145,
    eyeRing: 0,
    crest: 0,
    shoulder: [0.078, 0.044, 0.105],
    arm: 0.14,
    hand: 0.055,
    primary: 0.33,
    secondary: 0.23,
    vane: 0.062,
    tailRoot: [0.01, -0.2],
    tail: 0.19,
    tailVane: 0.05,
    hip: [0.036, -0.074, -0.02],
    leg: 0.055,
    // The bright stripe down its back stays in sight between the wings.
    closeWings: 0.25,
    coat: 0.13,
  },
  // Slim and upright, with a round head, long thin legs and a tail it cannot keep still.
  jobitaki: {
    body: [
      { z: -0.24, w: 0.03, top: 0.024, y: 0.01 },
      { z: -0.175, w: 0.062, top: 0.047, bottom: 0.052, y: 0.004 },
      { z: -0.09, w: 0.096, top: 0.074, bottom: 0.088 },
      { z: 0.0, w: 0.115, top: 0.09, bottom: 0.108 },
      { z: 0.085, w: 0.117, top: 0.092, bottom: 0.108 },
      { z: 0.155, w: 0.103, top: 0.085, bottom: 0.092, y: 0.006 },
      { z: 0.215, w: 0.078, top: 0.068, bottom: 0.068, y: 0.014 },
      { z: 0.26, w: 0.044, top: 0.04, y: 0.02 },
    ],
    neck: [0, 0.022, 0.2],
    head: [0, 0.02, 0.09],
    headSize: [0.075, 0.073, 0.088],
    bill: [0.07, 0.0125, 0.006],
    eye: [0.044, 0.118],
    eyeSize: 0.0165,
    eyeRing: 0,
    crest: 0,
    shoulder: [0.072, 0.044, 0.13],
    arm: 0.155,
    hand: 0.064,
    primary: 0.35,
    secondary: 0.26,
    vane: 0.066,
    tailRoot: [0.01, -0.19],
    tail: 0.36,
    tailVane: 0.056,
    tailEdgeFrom: 1,
    hip: [0.038, -0.066, -0.015],
    leg: 0.13,
    slimNeck: 0.82,
    // Folded, they leave the orange of its rump in view.
    closeWings: 0.4,
    coat: 0.1,
    cells: { primary: 0, secondary: 1, handCovert: 2, armCovert: 2, tail: 0, tailEdge: 3 },
  },
};

const STROKE = POND_CONFIG.fauna.birds.stroke;
const PRIMARIES = 7;
const SECONDARIES = 5;
const HAND_COVERTS = 4;
const ARM_COVERTS = 4;
const WING_FEATHERS = PRIMARIES + SECONDARIES + HAND_COVERTS + ARM_COVERTS;
const TAIL_FEATHERS = 7;

const BODY = 0;
const NECK = 1;
const HEAD = 2;
const CREST = 3;
const TAIL = 4;
const LEGS = [TAIL + TAIL_FEATHERS, TAIL + TAIL_FEATHERS + 2] as const;
/** Per wing: arm, hand, then its feathers. The wings' bones come last. */
const WINGS = [LEGS[1] + 2, LEGS[1] + 4 + WING_FEATHERS] as const;
export const FIRST_WING_BONE = WINGS[0];
export const isTailBone = (bone: number): boolean => bone >= TAIL && bone < LEGS[0];
export const BIRD_BONES = WINGS[1] + 2 + WING_FEATHERS;

/** One feather of a wing: where its quill starts and points, spread and folded. */
interface WingFeather {
  readonly length: number;
  readonly width: number;
  /** On the hand, which bends at the wrist; the others are on the arm. */
  readonly onHand: boolean;
  readonly out: readonly [number, number];
  readonly back: readonly [number, number];
  /** Radians from straight out toward the tail. */
  readonly turn: readonly [number, number];
  /** Height in the stack: inner feathers lie over outer ones, coverts over all. */
  readonly over: number;
  readonly cell: number;
}

/** Plain colours (`paintPlumage()`). */
const PLAIN = { bill: 0, leg: 1, eye: 2, ring: 3 } as const;

const { lerp, clamp, degToRad } = THREE.MathUtils;

function wingFeathers(s: BirdShape): readonly WingFeather[] {
  const feathers: WingFeather[] = [];
  const row = (
    count: number,
    onHand: boolean,
    cell: number,
    over: number,
    make: (t: number, i: number) => Pick<WingFeather, 'length' | 'width' | 'out' | 'back' | 'turn'>,
  ): void => {
    for (let i = 0; i < count; i++) feathers.push({ ...make(i / (count - 1), i), onHand, cell, over: over + i * 0.0021 });
  };
  const wrist = s.arm;
  const tip = s.arm + s.hand;
  const cells = s.cells ?? CELLS;
  /** A folded feather, `degrees` from straight out. */
  const shut = (degrees: number): number => degToRad(90 + (degrees - 90) * (s.closeWings ?? 1));
  // From the wing's tip inward: the wingtip is round, its third feather the longest.
  row(PRIMARIES, true, cells.primary, 0, (t, i) => ({
    length: s.primary * [0.84, 0.95, 1, 0.98, 0.92, 0.85, 0.79][i],
    width: s.vane * lerp(1.12, 1.4, t),
    out: [lerp(tip, wrist, t), lerp(0.056, 0.05, t) * (s.arm / 0.17)],
    back: [lerp(-0.014, 0.012, t), lerp(0.03, 0.055, t)],
    turn: [degToRad(lerp(5, 68, t ** 0.92)), shut(lerp(109, 104, t))],
  }));
  row(SECONDARIES, false, cells.secondary, 0.0155, (t, i) => ({
    length: s.secondary * [1, 1, 0.97, 0.88, 0.74][i],
    width: s.vane * 1.3,
    out: [lerp(wrist - 0.012, 0.012, t), lerp(0.046, 0.004, t) * (s.arm / 0.17)],
    back: [lerp(0.014, 0.024, t), lerp(0.055, 0.075, t)],
    turn: [degToRad(lerp(76, 98, t)), shut(lerp(105, 98, t))],
  }));
  row(HAND_COVERTS, true, cells.handCovert, 0.0275, (t) => ({
    length: s.primary * lerp(0.3, 0.36, t),
    width: s.vane * 0.95,
    out: [lerp(tip - 0.006, wrist + 0.006, t), lerp(0.058, 0.05, t) * (s.arm / 0.17)],
    back: [lerp(-0.012, 0.004, t), lerp(0.005, 0.022, t)],
    turn: [degToRad(lerp(16, 70, t)), shut(lerp(105, 102, t))],
  }));
  row(ARM_COVERTS, false, cells.armCovert, 0.0365, (t) => ({
    length: s.secondary * lerp(0.5, 0.56, t),
    width: s.vane * 1.3,
    out: [lerp(wrist - 0.012, 0.022, t), lerp(0.046, 0.008, t) * (s.arm / 0.17)],
    back: [0.002, lerp(0.012, 0.03, t)],
    turn: [degToRad(lerp(76, 96, t)), shut(lerp(103, 97, t))],
  }));
  return feathers;
}

const FEATHERS: Readonly<Record<BirdKind, readonly WingFeather[]>> = {
  whiteEye: wingFeathers(SHAPES.whiteEye),
  bulbul: wingFeathers(SHAPES.bulbul),
  enaga: wingFeathers(SHAPES.enaga),
  kawasemi: wingFeathers(SHAPES.kawasemi),
  jobitaki: wingFeathers(SHAPES.jobitaki),
};

/** A feather lying flat along +z, its vanes sloping a little to both sides of the shaft. `side` -1: its painting mirrored. */
function addFeather(b: CreatureBuilder, bone: number, length: number, width: number, cell: number, pointed: number, side = 1): void {
  const rows = [0, 0.14, 0.42, 0.72, 0.89, 1] as const;
  const wide = [0.4, 0.78, 1, 0.97, 0.76 - pointed * 0.2, 0.26 - pointed * 0.12] as const;
  b.grid(
    rows.length,
    3,
    false,
    (r, c) => [(c - 1) * 0.5 * width * wide[r], c === 1 ? 0.05 * width : 0, rows[r] * length],
    {
      bone,
      uv: (x, _y, z) => [(cell + 0.5 + side * clamp(x / width, -0.5, 0.5) * 0.86) * 0.1875, 0.14 + (z / length) * 0.34],
      gloss: 0.16,
    },
  );
}

const middle = new THREE.Vector3();
const eyeAt = new THREE.Vector3();
const outward = new THREE.Vector3();
const forward = new THREE.Vector3();
const upward = new THREE.Vector3();
const skin = new THREE.Vector3();

/** A round patch laid over the curve of the head where the eye is, `height` above the skin from its middle (0) to its rim (1). */
function addCheekPatch(b: CreatureBuilder, s: BirdShape, side: number, radius: number, height: (t: number) => number, look: PartLook): void {
  const [rx, ry, rz] = s.headSize;
  middle.fromArray(s.head);
  const up = (s.eye[0] - middle.y) / ry;
  const ahead = (s.eye[1] - middle.z) / rz;
  eyeAt.set(side * rx * Math.sqrt(1 - up * up - ahead * ahead), up * ry, ahead * rz);
  outward.set(eyeAt.x / (rx * rx), eyeAt.y / (ry * ry), eyeAt.z / (rz * rz)).normalize();
  forward.set(0, 0, 1).addScaledVector(outward, -outward.z).normalize();
  upward.crossVectors(forward, outward);
  const rows = 5;
  const around = 14;
  b.grid(
    rows,
    around,
    true,
    (r, c) => {
      const t = r / (rows - 1);
      const a = (c / around) * Math.PI * 2;
      skin.copy(eyeAt).addScaledVector(forward, Math.cos(a) * radius * t).addScaledVector(upward, Math.sin(a) * radius * t);
      skin.divideScalar(Math.hypot(skin.x / rx, skin.y / ry, skin.z / rz));
      outward.set(skin.x / (rx * rx), skin.y / (ry * ry), skin.z / (rz * rz)).normalize();
      skin.addScaledVector(outward, height(t)).add(middle);
      return [skin.x, skin.y, skin.z];
    },
    look,
  );
}

export function createBirdModel(kind: BirdKind): CreatureModel {
  const s = SHAPES[kind];
  const b = new CreatureBuilder();
  const plain = (bone: number, swatch: number, gloss: number): PartLook => ({
    bone,
    uv: () => [0.8125 + ((swatch % 2) * 0.5) * 0.1875, 0.4 - Math.floor(swatch / 2) * 0.17],
    gloss,
  });

  const tailEnd = s.body[0].z;
  const chest = s.body[s.body.length - 1].z;
  b.loft(s.body, 16, {
    bone: BODY,
    uv: (_x, _y, z, around) => [0.02 + around * 0.46, 0.52 + ((z - tailEnd) / (chest - tailEnd)) * 0.46],
    gloss: 0.1,
  });

  // The neck: hidden under the feathers until the bird stretches.
  const [hx, hy, hz] = s.head;
  const [rx, ry, rz] = s.headSize;
  const headUv = (_x: number, _y: number, z: number, around: number): readonly [number, number] => [
    0.52 + around * 0.46,
    0.52 + clamp((z - hz + rz) / (2 * rz), 0, 1) * 0.46,
  ];
  const slim = s.slimNeck ?? 1;
  b.ball(0, hy * 0.4, 0.02, rx * 0.97 * slim, ry * 0.95 * slim, rz * 0.95, 12, { bone: NECK, uv: (_x, _y, _z, around) => [0.52 + around * 0.46, 0.55], gloss: 0.1 });
  b.ball(hx, hy, hz, rx, ry, rz, 16, { bone: HEAD, uv: headUv, gloss: 0.12 });

  // Slightly curved, slim to its tip.
  const [billLength, thick, bend] = s.bill;
  const from = hz + rz * 0.84;
  b.loft(
    [0, 0.35, 0.75, 1].map((t) => ({
      z: from + t * (billLength + rz * 0.16),
      y: hy * 0.7 - bend * t * t,
      w: lerp(thick * 1.25, 0.002, t ** 1.25),
      top: lerp(thick * 1.1, 0.002, t ** 1.4),
    })),
    7,
    plain(HEAD, PLAIN.bill, 0.7),
  );
  // Eyes lie in the head: only the curve of the cornea stands out, a quarter of the eye's radius, and the ring is a patch
  // of feathers that follows the cheek. Whole balls would bulge like a frog's, above all seen from here, over the bird.
  for (const side of [-1, 1]) {
    if (s.eyeRing > 0) addCheekPatch(b, s, side, s.eyeRing, (t) => 0.0028 - 0.006 * t ** 4, plain(HEAD, PLAIN.ring, 0.15));
    addCheekPatch(b, s, side, s.eyeSize, (t) => s.eyeSize * (0.25 - 0.32 * t * t) + (s.eyeRing > 0 ? 0.0028 : 0.001), plain(HEAD, PLAIN.eye, 1));
  }
  if (s.crest > 0) {
    // Loose feathers standing off the back of the crown.
    for (let i = 0; i < 5; i++) {
      const a = (i / 4 - 0.5) * 1.7;
      const x = Math.sin(a) * rx * 0.72;
      const width = s.crest * 0.3;
      b.grid(
        3,
        3,
        false,
        (r, c) => {
          const along = r / 2;
          const across = (c - 1) * 0.5 * width * (1 - 0.82 * along);
          return [
            x * (1 + 0.3 * along) + across,
            ry * 0.55 * Math.cos(a) + (0.1 + 0.05 * (i % 2)) * s.crest * along + (c === 1 ? 0.004 : 0),
            -along * s.crest * (i % 2 ? 1 : 0.82),
          ];
        },
        { bone: CREST, uv: (_x, _y, z) => [0.56 + i * 0.02, 0.62 - clamp(-z / s.crest, 0, 1) * 0.06], gloss: 0.1 },
      );
    }
  }

  const cells = s.cells ?? CELLS;
  for (let i = 0; i < TAIL_FEATHERS; i++) {
    const k = i - (TAIL_FEATHERS - 1) / 2;
    const pair = Math.abs(k);
    addFeather(b, TAIL + i, s.tail * (s.tailSteps?.[pair] ?? 1), s.tailVane, pair >= (s.tailEdgeFrom ?? 2) ? cells.tailEdge : cells.tail, 0, k < 0 && s.tailSteps ? -1 : 1);
  }

  LEGS.forEach((bone) => {
    const look = plain(bone, PLAIN.leg, 0.5);
    b.loft([{ z: -0.02, w: 0.02, top: 0.02 }, { z: 0.03, w: 0.009, top: 0.009 }, { z: s.leg, w: 0.0065, top: 0.0065 }], 5, look);
    // Three toes ahead and one behind, closed round the twig.
    const toe = { ...look, bone: bone + 1 };
    for (const [x, z] of [[0, 0.05], [0.021, 0.04], [-0.021, 0.04], [0, -0.034]]) {
      b.loft(
        [0, 0.6, 1].map((t) => ({ x: x * t, y: 0.006 - 0.02 * t * t, z: z * t, w: 0.006 * (1.1 - t * 0.6), top: 0.006 * (1.1 - t * 0.6) })),
        4,
        toe,
      );
    }
  });

  WINGS.forEach((first) => {
    const coat: PartLook = { bone: first, uv: (x, _y, z) => [(s.coat ?? 0.06) + Math.abs(x) * 0.9, 0.84 + z * 0.3], gloss: 0.1 };
    const middle = s.arm * 0.5;
    b.ball(0, 0, middle, s.arm * 0.27, 0.019, s.arm * 0.66, 9, coat);
    b.ball(0, 0, s.hand * 0.5, s.hand * 0.3, 0.012, s.hand * 0.8, 8, { ...coat, bone: first + 1 });
    FEATHERS[kind].forEach((f, i) => addFeather(b, first + 2 + i, f.length, f.width, f.cell, i < PRIMARIES ? 1 : 0));
  });
  return b.build();
}

/** How far the feathers round the bill, and its base, take up pollen: 0..1. */
export function dustMask(kind: BirdKind, model: CreatureModel): Float32Array {
  const { headSize, head, bill } = SHAPES[kind];
  const face = head[2] + headSize[2];
  const { smoothstep } = THREE.MathUtils;
  return Float32Array.from(model.bones, (bone, i) => {
    const z = model.positions[i * 3 + 2];
    return bone === HEAD ? smoothstep(z, face - headSize[2] * 0.8, face - headSize[2] * 0.05) * (1 - 0.85 * smoothstep(z, face, face + bill[0] * 0.5)) : 0;
  });
}

/** Wings: 0 spread .. 1 folded, angle above level, twist (+ leading edge up), bend at the wrist (radians). */
export interface WingPose {
  fold: number;
  lift: number;
  twist: number;
  wrist: number;
}

/** Beating wings: where in the beat they are (radians; a quarter turn: highest), 0 .. 1 how strong, braking, held closed. */
export interface WingBeat {
  readonly phase: number;
  readonly vigour: number;
  readonly flare: number;
  readonly furl: number;
}

/** Holds the wings as they are `ahead` (radians of the beat) of now. */
export function beatWings(out: WingPose, beat: WingBeat, ahead = 0): void {
  const { vigour, flare, furl } = beat;
  const { middle, sweep, flex, droop, twist } = STROKE;
  const rising = Math.cos(beat.phase + ahead);
  const up = Math.max(0, rising);
  out.lift = middle + 0.12 * flare + sweep * vigour * Math.sin(beat.phase + ahead);
  // Spread and pushing on the way down, half drawn in on the way up.
  out.fold = lerp(flex * up * (1 - 0.5 * flare), 1, furl);
  out.wrist = vigour * (0.18 * (up - rising) - droop * up);
  out.twist = twist * vigour * rising + 0.35 * flare;
}

/** How a bird holds itself. Angles in radians; everything glides except what is quick in life too. */
export interface BirdPose extends WingPose {
  /** Nose up; the head keeps its own direction. */
  pitch: number;
  /** Where it looks, from straight ahead: to the side, up, and cocked. */
  gazeYaw: number;
  gazePitch: number;
  gazeRoll: number;
  /** Neck: -1 drawn in .. 1 stretched. */
  reach: number;
  tailPitch: number;
  /** Tail: 0 closed .. 1 fanned out. */
  tailFan: number;
  /** Raised crown feathers, 0 .. 1. */
  crest: number;
  /** Legs: 0 drawn up in flight .. 1 standing; how far the body leans out ahead of the feet (× its length). */
  stand: number;
  lean: number;
  /** Fluffed-up feathers (1 = sleek). */
  fluff: number;
}

const AT = new THREE.Vector3();
const FOOT = new THREE.Vector3();
const OUT = new THREE.Vector3();
const UP = new THREE.Vector3();
const BACK = new THREE.Vector3();
const ALONG = new THREE.Vector3();
const ACROSS = new THREE.Vector3();
const TURN = new THREE.Quaternion();
const HALF = new THREE.Quaternion();
const POSE = new THREE.Euler(0, 0, 0, 'YXZ');
const ONE = new THREE.Vector3(1, 1, 1);
const SIZE = new THREE.Vector3();

/** Middle of the body above its feet while it stands, for a bird of length 1. */
export const standHeight = (kind: BirdKind): number => -SHAPES[kind].hip[1] + SHAPES[kind].leg * 0.72;
/** How far a bird can lean out from its feet (× its length). */
export const leanReach = (kind: BirdKind): number => SHAPES[kind].leg;
/** How far ahead of its body's middle a level bird has the tip of its bill. */
export const billReach = (kind: BirdKind): number => {
  const { neck, head, headSize, bill } = SHAPES[kind];
  return neck[2] + head[2] + headSize[2] + bill[0];
};
/** Where the neck starts, and from there to the tip of the bill. */
export const neckBase = (kind: BirdKind): readonly [number, number, number] => SHAPES[kind].neck;
export const headLength = (kind: BirdKind): number => billReach(kind) - SHAPES[kind].neck[2];
/** How far a fully stretched neck moves the head. */
export const NECK_STRETCH = 0.07;

/** Sets the bones of a bird whose body (scaled to its length, nose up by `pose.pitch`) is `frame`. */
export function poseBird(kind: BirdKind, bones: readonly THREE.Matrix4[], frame: THREE.Matrix4, pose: Readonly<BirdPose>): void {
  const s = SHAPES[kind];
  bones[BODY].copy(frame).scale(SIZE.setScalar(pose.fluff));

  // The head looks where it wants while the body leans.
  POSE.set(-(pose.gazePitch - pose.pitch), pose.gazeYaw, pose.gazeRoll);
  TURN.setFromEuler(POSE);
  HALF.identity().slerp(TURN, 0.5);
  const stretch = pose.reach * NECK_STRETCH;
  AT.set(...s.neck);
  ALONG.set(0, 0, 1).applyQuaternion(HALF);
  bones[NECK].compose(OUT.copy(AT).addScaledVector(ALONG, stretch * 0.5), HALF, ONE).premultiply(frame);
  AT.addScaledVector(ALONG, stretch);
  bones[HEAD].compose(AT, TURN, ONE).premultiply(frame);
  if (s.crest > 0) {
    FOOT.set(0, s.head[1] + s.headSize[1] * 0.42, s.head[2] - s.headSize[2] * 0.25).applyQuaternion(TURN).add(AT);
    HALF.setFromAxisAngle(ACROSS.set(1, 0, 0), 0.12 + pose.crest * 0.75).premultiply(TURN);
    bones[CREST].compose(FOOT, HALF, ONE).premultiply(frame);
  } else bones[CREST].copy(bones[HEAD]);

  const dip = Math.sin(pose.tailPitch);
  const level = Math.cos(pose.tailPitch);
  for (let i = 0; i < TAIL_FEATHERS; i++) {
    const k = i - (TAIL_FEATHERS - 1) / 2;
    const a = k * lerp(0.022, 0.17, pose.tailFan);
    // The middle pair lies on top.
    AT.set(k * 0.007, s.tailRoot[0] - Math.abs(k) * 0.0028, s.tailRoot[1]);
    ALONG.set(Math.sin(a), Math.cos(a) * dip, -Math.cos(a) * level);
    UP.set(0, level, dip);
    basis(bones[TAIL + i], frame, AT);
  }

  // The feet stay on the twig however the body stands or leans.
  const cos = Math.cos(pose.pitch);
  const sin = Math.sin(pose.pitch);
  LEGS.forEach((bone, i) => {
    const side = i === 0 ? 1 : -1;
    AT.set(side * s.hip[0], s.hip[1], s.hip[2]);
    const height = standHeight(kind);
    FOOT.set(side * s.hip[0] * 0.9, -height * cos + pose.lean * sin, -height * sin - pose.lean * cos).sub(AT);
    FOOT.lerp(OUT.set(0, -0.25 * s.leg, -s.leg), 1 - pose.stand);
    // Leaning out, it straightens its legs: more of them comes out of the feathers.
    const length = FOOT.length();
    placeBone(bones[bone], frame, AT, FOOT.x, FOOT.y, FOOT.z, length);
    bones[bone].scale(SIZE.set(1, 1, length / s.leg));
    placeBone(bones[bone + 1], frame, AT, 0, -sin * pose.stand - (1 - pose.stand) * 0.4, cos, 0);
  });

  poseWings(kind, bones, frame, pose);
}

/** Sets the bones of the wings alone. */
export function poseWings(kind: BirdKind, bones: readonly THREE.Matrix4[], frame: THREE.Matrix4, pose: Readonly<WingPose>): void {
  const s = SHAPES[kind];
  const { fold } = pose;
  const twist = pose.twist * (1 - fold);
  for (let w = 0; w < 2; w++) {
    const side = w === 0 ? 1 : -1;
    const first = WINGS[w];
    // Folded, the wing lies on the back and slopes down over the flank.
    const arm = lerp(pose.lift, -0.62, fold);
    const hand = arm + pose.wrist * (1 - fold);
    for (let onHand = 0; onHand < 2; onHand++) {
      plane(side, onHand ? hand : arm, twist);
      const { x, y, z } = AT.set(side * s.shoulder[0], s.shoulder[1], s.shoulder[2]);
      if (onHand) {
        // The hand starts at the wrist, wherever the arm has taken it.
        const reach = s.arm * (1 - fold);
        AT.x += side * Math.cos(arm) * reach;
        AT.y += Math.sin(arm) * reach;
      }
      const { x: ox, y: oy, z: oz } = AT;
      const patch = lerp(onHand ? 0.12 : 0.05, onHand ? 1.62 : 1.5, fold);
      ALONG.copy(OUT).multiplyScalar(Math.cos(patch)).addScaledVector(BACK, Math.sin(patch));
      AT.addScaledVector(UP, 0.03 + (onHand ? -0.012 : 0)).addScaledVector(BACK, lerp(0.006, -0.012, fold)).addScaledVector(OUT, fold * (onHand ? 0.045 : 0.026) * (s.arm / 0.17));
      basis(bones[first + onHand], frame, AT);
      const feathers = FEATHERS[kind];
      for (let i = 0; i < feathers.length; i++) {
        const f = feathers[i];
        if (f.onHand !== (onHand === 1)) continue;
        const out = lerp(f.out[0] - (onHand ? s.arm : 0), f.out[1], fold);
        const back = lerp(f.back[0], f.back[1], fold);
        const turn = lerp(f.turn[0], f.turn[1], fold);
        ALONG.copy(OUT).multiplyScalar(Math.cos(turn)).addScaledVector(BACK, Math.sin(turn));
        AT.set(ox, oy, oz).addScaledVector(OUT, out).addScaledVector(BACK, back).addScaledVector(UP, f.over);
        basis(bones[first + 2 + i], frame, AT);
      }
      AT.set(x, y, z);
    }
  }
}

/** Axes of a wing (or its hand) `angle` above level and twisted about its length. */
function plane(side: number, angle: number, twist: number): void {
  OUT.set(side * Math.cos(angle), Math.sin(angle), 0);
  UP.set(-side * Math.sin(angle), Math.cos(angle), 0);
  const c = Math.cos(twist);
  const s = Math.sin(twist);
  BACK.set(0, 0, -c).addScaledVector(UP, -s);
  UP.multiplyScalar(c).addScaledVector(ALONG.set(0, 0, -1), s);
}

/** Bone at `at` along `ALONG`, its back toward `UP`. */
function basis(out: THREE.Matrix4, frame: THREE.Matrix4, at: THREE.Vector3): void {
  ACROSS.crossVectors(UP, ALONG).normalize();
  out.makeBasis(ACROSS, UP, ALONG).setPosition(at).premultiply(frame);
}

// ------------------------------------------------------------------------------------------------
// Plumage
// ------------------------------------------------------------------------------------------------

interface Plumage {
  /** Along the body's side from back to belly: [share, colour]. */
  readonly body: ReadonlyArray<readonly [number, string]>;
  /** Laid over the breast end of the body, fading toward the tail: [share round, colour], and its strength. */
  readonly bib: ReadonlyArray<readonly [number, string]>;
  readonly head: ReadonlyArray<readonly [number, string]>;
  /** A flight feather: ground, the pale edge of its outer vane, shaft. */
  readonly quill: readonly [string, string, string];
  readonly covert: readonly [string, string, string];
  readonly tail: readonly [string, string, string];
  /** The flight feathers next to the body, if they differ from the others. */
  readonly secondary?: readonly [string, string, string];
  /** Light and dark strokes of single feathers, and how plainly they show. */
  readonly strokes: readonly [string, string, number];
  readonly plain: readonly [string, string, string, string];
}

const PLUMAGES: Readonly<Record<BirdKind, Plumage>> = {
  whiteEye: {
    body: [[0, '#87884a'], [0.34, '#959552'], [0.5, '#b0a47a'], [0.66, '#c9b49c'], [1, '#ebe4d6']],
    bib: [[0, 'rgba(150,146,66,0)'], [0.38, 'rgba(176,168,70,0.5)'], [0.6, '#dccb58'], [1, '#e8d75e']],
    head: [[0, '#98974c'], [0.42, '#a8a34f'], [0.62, '#cdbf54'], [1, '#e8d65c']],
    quill: ['#3f3d30', '#8d8a4c', '#25241c'],
    covert: ['#7b7b46', '#99985f', '#595831'],
    tail: ['#454234', '#86834a', '#25241c'],
    strokes: ['#c9c580', '#5a5527', 0.36],
    plain: ['#26272b', '#5c6670', '#0b0907', '#fbfaf4'],
  },
  bulbul: {
    body: [[0, '#877d78'], [0.36, '#918781'], [0.55, '#9a8d84'], [0.75, '#aba098'], [1, '#ddd7cf']],
    bib: [[0, 'rgba(176,171,169,0.95)'], [0.5, 'rgba(160,155,152,0.95)'], [1, '#aeaaa7']],
    head: [[0, '#b9b6b5'], [0.4, '#aba8a7'], [0.7, '#999593'], [1, '#aeaaa7']],
    quill: ['#62564e', '#97897d', '#362d28'],
    covert: ['#776e68', '#9f958d', '#544c47'],
    tail: ['#62564e', '#83766b', '#362d28'],
    strokes: ['#d2d1cf', '#3a3634', 0.42],
    plain: ['#2b2a2b', '#5a3d36', '#1c0f0a', '#c9c5bf'],
  },
  enaga: {
    body: [[0, '#1d1b1e'], [0.07, '#262225'], [0.14, '#b98786'], [0.27, '#d3a8a4'], [0.37, '#f1e8e3'], [0.75, '#faf6f1'], [1, '#f7f1ea']],
    bib: [[0, 'rgba(250,247,243,0)'], [0.36, 'rgba(250,247,243,0)'], [0.5, '#fbf9f6'], [1, '#fdfbf8']],
    head: [[0, '#fbfaf8'], [0.35, '#fdfcfa'], [0.6, '#fbf6ef'], [1, '#fdfbf7']],
    quill: ['#1c1a1d', '#5d5759', '#0e0d0f'],
    covert: ['#211e21', '#4a4446', '#121013'],
    tail: ['#a87d7e', '#d9b6b2', '#7d585b'],
    secondary: ['#211f22', '#f4f0ec', '#121113'],
    strokes: ['#efe6e2', '#8b8288', 0.1],
    plain: ['#17161a', '#3a2f2e', '#070607', '#ffffff'],
  },
  kawasemi: {
    body: [[0, '#4fe6f2'], [0.09, '#38d4ee'], [0.15, '#1f9fd6'], [0.21, '#14588a'], [0.37, '#175a7c'], [0.44, '#a4501f'], [0.68, '#cf6f28'], [1, '#e08a42']],
    bib: [[0, 'rgba(22,110,134,0)'], [0.44, 'rgba(22,110,134,0)'], [0.56, '#cf6d27'], [1, '#d97c34']],
    head: [[0, '#145c7e'], [0.3, '#196c8c'], [0.36, '#196c8c'], [0.42, '#bf5c1f'], [0.62, '#cc6a28'], [0.72, '#f3ece0'], [1, '#faf6ee']],
    quill: ['#173447', '#1d6f9c', '#0b1c27'],
    covert: ['#12507a', '#1c74a8', '#0c3350'],
    tail: ['#1a57a0', '#2f86cf', '#0f2f63'],
    strokes: ['#8df3fb', '#0f3d4c', 0.22],
    plain: ['#20252b', '#e8593a', '#120806', '#ffffff'],
  },
  // A cock: silver crown, black face and back, a white spot on each wing, the rest orange like embers.
  jobitaki: {
    body: [[0, '#2b2523'], [0.3, '#26211f'], [0.4, '#4a2c1c'], [0.48, '#c2571a'], [0.72, '#d66d24'], [1, '#e59650']],
    bib: [[0, 'rgba(30,26,25,0)'], [0.34, 'rgba(26,22,21,0.9)'], [0.5, '#171413'], [1, '#141110']],
    head: [[0, '#9da3ac'], [0.16, '#959ba5'], [0.26, '#7c828c'], [0.33, '#1f1b1b'], [1, '#151212']],
    quill: ['#221d1b', '#4a3e37', '#0e0c0b'],
    covert: ['#241f1d', '#54473e', '#110e0d'],
    tail: ['#b64c16', '#d67d38', '#702c0d'],
    strokes: ['#6d5c50', '#0f0c0b', 0.3],
    plain: ['#17151a', '#1b1718', '#0a0706', '#ffffff'],
  },
};

/** Side of one bird's half of the plumage texture (pixels). */
const HALF_SHEET = 512;
/** Where each bird's plumage lies on the sheet of its season (shift of the texture's u). */
export const PLUMAGE_SHIFT: Readonly<Record<BirdKind, number>> = { whiteEye: 0, bulbul: 0.5, enaga: 0, kawasemi: 0.5, jobitaki: 0 };

/** The plumages of a season's two birds side by side; the texture coordinates of a model span one half (`u` × 0.5). */
export function paintPlumage(kinds: readonly BirdKind[]): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = HALF_SHEET * 2;
  canvas.height = HALF_SHEET;
  const ctx = canvas.getContext('2d')!;
  const rng = createRng(2207);
  kinds.forEach((kind) => {
    ctx.save();
    ctx.translate(PLUMAGE_SHIFT[kind] * HALF_SHEET * 2, 0);
    paintBird(ctx, kind, rng);
    ctx.restore();
  });
  const texture = createPaintedTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function paintBird(ctx: CanvasRenderingContext2D, kind: BirdKind, rng: () => number): void {
  const p = PLUMAGES[kind];
  const wrap = HALF_SHEET / 2;
  const small = kind === 'whiteEye' || kind === 'enaga' || kind === 'jobitaki';
  // Back at the left of each square, belly at the right; the head's end at the top.
  const across = (stops: ReadonlyArray<readonly [number, string]>): CanvasGradient => {
    const g = ctx.createLinearGradient(0, 0, wrap, 0);
    for (const [at, color] of stops) g.addColorStop(at, color);
    return g;
  };
  const strokes = (x0: number, count: number, size: number, from = 0): void => {
    const [pale, dark, strength] = p.strokes;
    ctx.lineCap = 'round';
    for (let i = 0; i < count; i++) {
      const x = x0 + rng() * wrap;
      const y = from + rng() * (wrap - from);
      ctx.strokeStyle = rng() < 0.5 ? pale : dark;
      ctx.globalAlpha = strength * (0.35 + rng() * 0.65);
      ctx.lineWidth = size * (0.5 + rng() * 0.6);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (rng() - 0.5) * size * 2, y + size * (2.5 + rng() * 3));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, wrap, wrap);
  ctx.clip();
  ctx.fillStyle = across(p.body);
  ctx.fillRect(0, 0, wrap, wrap);
  // Throat and breast fade into the belly.
  for (let y = 0; y < wrap * 0.6; y += 4) {
    ctx.globalAlpha = (1 - y / (wrap * 0.6)) ** (small ? 1.4 : 0.8);
    ctx.fillStyle = across(p.bib);
    ctx.fillRect(0, y, wrap, 4);
  }
  // The feathers under a white-eye's tail are yellow like its throat.
  if (kind === 'whiteEye') {
    for (let y = wrap * 0.72; y < wrap; y += 4) {
      ctx.globalAlpha = 0.85 * ((y - wrap * 0.72) / (wrap * 0.28));
      ctx.fillStyle = across([[0, 'rgba(127,145,50,0)'], [0.55, 'rgba(214,204,84,0)'], [0.75, '#dccf56'], [1, '#e2d65c']]);
      ctx.fillRect(0, y, wrap, 4);
    }
  }
  // A redstart's rump glows like its tail.
  if (kind === 'jobitaki') {
    for (let y = wrap * 0.66; y < wrap; y += 4) {
      ctx.globalAlpha = Math.min(1, ((y - wrap * 0.66) / (wrap * 0.14)) ** 1.5);
      ctx.fillStyle = across([[0, '#bd5219'], [0.5, '#c2571a'], [1, '#dc8540']]);
      ctx.fillRect(0, y, wrap, 4);
    }
  }
  ctx.globalAlpha = 1;
  strokes(0, 620, small ? 2.2 : 3.2);
  if (kind === 'bulbul') {
    // Pale spots on the breast.
    ctx.fillStyle = '#e8e4de';
    for (let i = 0; i < 90; i++) {
      ctx.globalAlpha = 0.25 + rng() * 0.4;
      ctx.beginPath();
      ctx.ellipse(wrap * (0.62 + rng() * 0.36), rng() * wrap * 0.75, 3, 6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.rect(wrap, 0, wrap, wrap);
  ctx.clip();
  ctx.translate(wrap, 0);
  ctx.fillStyle = across(p.head);
  ctx.fillRect(0, 0, wrap, wrap);
  strokes(0, small ? 260 : 420, small ? 2 : 4);
  const patch = (x: number, y: number, rx: number, ry: number, color: string, alpha: number): void => {
    const g = ctx.createRadialGradient(0, 0, 0.35, 0, 0, 1);
    g.addColorStop(0, color);
    g.addColorStop(1, `${color}00`);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(wrap * x, wrap * y);
    ctx.scale(wrap * rx, wrap * ry);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  if (kind === 'whiteEye') {
    // Black lores between bill and eye.
    patch(0.44, 0.16, 0.1, 0.13, '#1f1f14', 0.95);
  } else if (kind === 'enaga') {
    // Soft grey in the down of the nape, a breath of cream on the cheeks of a snow-white face.
    patch(0, 0.78, 0.34, 0.26, '#a9adba', 0.6);
    patch(1, 0.78, 0.34, 0.26, '#a9adba', 0.6);
    patch(0.52, 0.5, 0.2, 0.24, '#f0e0cb', 0.55);
  } else if (kind === 'jobitaki') {
    // The silver ends above a black mask that runs from the bill through the eye.
    patch(0.46, 0.35, 0.13, 0.5, '#151212', 0.95);
    patch(0.2, 0.04, 0.34, 0.14, '#1a1617', 0.95);
    // Darker streaks in the silver, and a paler brow along its edge.
    patch(0.02, 0.6, 0.1, 0.5, '#6f757f', 0.6);
    patch(0.2, 0.42, 0.07, 0.3, '#c3c7cd', 0.55);
  } else if (kind === 'kawasemi') {
    paintKingfisherHead(ctx, wrap, rng, patch);
  } else {
    // The chestnut patch behind the eye that gives it its name, and dark lores.
    patch(0.46, 0.6, 0.23, 0.29, '#8f4522', 1);
    patch(0.44, 0.63, 0.17, 0.23, '#9c5029', 1);
    patch(0.46, 0.18, 0.1, 0.12, '#3b3735', 0.8);
  }
  ctx.restore();

  // Single feathers: the quill's foot at the bottom of its cell, its tip at the top.
  const cell = HALF_SHEET * 0.1875;
  const top = HALF_SHEET * 0.5;
  [p.quill, p.secondary ?? p.quill, p.covert, p.tail].forEach(([ground, edge, shaft], i) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(i * cell, top, cell, HALF_SHEET - top);
    ctx.clip();
    ctx.translate(i * cell, top);
    const height = HALF_SHEET - top;
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, cell, height);
    // Fine barbs slanting off the shaft.
    ctx.lineWidth = 1.2;
    for (let y = -20; y < height + 20; y += 3) {
      ctx.strokeStyle = rng() < 0.5 ? shaft : edge;
      ctx.globalAlpha = 0.1 + rng() * 0.12;
      ctx.beginPath();
      ctx.moveTo(0, y - 14);
      ctx.lineTo(cell / 2, y);
      ctx.lineTo(cell, y - 14);
      ctx.stroke();
    }
    // Pale fringes; the outer vane's is the broad one, and a covert has one round its tip.
    ctx.globalAlpha = 1;
    const fringe = i === 2 ? 0.2 : 0.3;
    const g = ctx.createLinearGradient(0, 0, cell, 0);
    g.addColorStop(0, edge);
    g.addColorStop(0.09 + fringe * 0.3, edge);
    g.addColorStop(0.09 + fringe, `${edge}00`);
    g.addColorStop(0.82, `${edge}00`);
    g.addColorStop(0.95, `${edge}aa`);
    g.addColorStop(1, edge);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, cell, height);
    if (i === 2) {
      const tip = ctx.createLinearGradient(0, 0, 0, height * 0.24);
      tip.addColorStop(0, edge);
      tip.addColorStop(0.35, `${edge}cc`);
      tip.addColorStop(1, `${edge}00`);
      ctx.fillStyle = tip;
      ctx.fillRect(0, 0, cell, height * 0.24);
    }
    if (kind === 'jobitaki' && i === 1) {
      // Together these make the white spot on the wing, below the coverts.
      const spot = ctx.createLinearGradient(0, height * 0.17, 0, height * 0.56);
      spot.addColorStop(0, 'rgba(250,248,244,0)');
      spot.addColorStop(0.2, '#faf8f4');
      spot.addColorStop(1, '#ffffff');
      ctx.fillStyle = spot;
      ctx.fillRect(0, height * 0.17, cell, height * 0.55);
    }
    if (kind === 'kawasemi' && i === 2) {
      // Every covert ends in a drop of turquoise.
      ctx.fillStyle = '#62ecf6';
      ctx.beginPath();
      ctx.ellipse(cell / 2, height * 0.13, cell * 0.2, height * 0.075, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = shaft;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(cell / 2, 0);
    ctx.lineTo(cell / 2, height);
    ctx.stroke();
    ctx.restore();
  });
  p.plain.forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect(HALF_SHEET * 0.75 + (i % 2) * HALF_SHEET * 0.125, top + Math.floor(i / 2) * (HALF_SHEET * 0.25), HALF_SHEET * 0.125, HALF_SHEET * 0.25);
  });
}

/** Crown and moustache barred with cerulean, a chestnut band from the bill through the eye, white behind it. */
function paintKingfisherHead(
  ctx: CanvasRenderingContext2D,
  wrap: number,
  rng: () => number,
  patch: (x: number, y: number, rx: number, ry: number, color: string, alpha: number) => void,
): void {
  const bars = (from: number, to: number): void => {
    ctx.strokeStyle = '#5fe3f2';
    ctx.lineCap = 'round';
    for (let row = 0, y = 0.04; y < 0.82; row++, y += 0.062) {
      for (let x = from + (row % 2) * 0.03; x < to; x += 0.06) {
        ctx.globalAlpha = 0.6 + rng() * 0.4;
        ctx.lineWidth = wrap * (0.014 + rng() * 0.008);
        ctx.beginPath();
        ctx.moveTo(wrap * (x - 0.013), wrap * (y + (rng() - 0.5) * 0.012));
        ctx.lineTo(wrap * (x + 0.013), wrap * (y + (rng() - 0.5) * 0.012));
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  };
  bars(0.01, 0.31);
  // The bright stripe of its back starts at the nape.
  patch(0, 0.95, 0.16, 0.16, '#3fd2ec', 0.95);
  // Dark lores, the moustache, and the white flash on the side of the neck.
  patch(0.4, 0.14, 0.07, 0.12, '#1a1d22', 0.9);
  patch(0.66, 0.62, 0.075, 0.4, '#1b7088', 1);
  patch(0.66, 0.5, 0.05, 0.36, '#2fb4d2', 0.8);
  patch(0.42, 0.84, 0.13, 0.14, '#fffaf0', 1);
  patch(0.42, 0.86, 0.1, 0.11, '#fffdf8', 1);
}
