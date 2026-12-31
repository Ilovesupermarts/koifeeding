import * as THREE from 'three';
import type { Finger } from './WipingHand';

/** A hand that lies on the glass (mm on the pane). */
export interface HandPrint {
  /** How firmly its skin touches the glass at a point (0 not at all .. 1). */
  contact(x: number, y: number): number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Lower ends of the firmest spots, where water gathers. */
  readonly drips: readonly { x: number; y: number }[];
}

/** A finger that lies on the glass, from its tip to its root. */
interface Lying {
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  length: number;
  scale: number;
  flesh: typeof FINGER | typeof THUMB;
  joints: typeof JOINTS | typeof THUMB_JOINTS;
}

/** Half a length and half a width, somewhere on the palm: a cushion of flesh. */
interface Cushion {
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  long: number;
  wide: number;
  /** 2: an ellipse, more: ever more like a box with round corners. */
  power: number;
  press: number;
}

/*
 * The right hand of a grown-up, as it lies on the glass: millimetres from the middle of the palm,
 * u across (the thumb at -u), v toward the wrist.
 */
/** Where index, middle, ring and little finger begin. */
const ROOTS = [
  [-30, -44],
  [-9, -49],
  [12, -47],
  [31, -38],
] as const;
/**
 * Along a finger from its tip on (share of its length): half width and firmness of the flesh that lies
 * on the glass. Pressed flat, a finger leaves one long print, a little slimmer at its joints.
 */
const FINGER = [
  [-0.1, 8.2, 1],
  [0.1, 8.7, 1],
  [0.31, 7.5, 0.78],
  [0.46, 8.2, 0.86],
  [0.63, 7.6, 0.72],
  [0.8, 9, 0.88],
  [1.02, 8.2, 0.5],
] as const;
/** Its joints: hair-thin folds that do not touch the glass; two beside each other at the middle one. */
const JOINTS = [0.315, 0.615, 0.65] as const;
const THUMB_ROOT = [-37, 0] as const;
const THUMB = [
  [-0.14, 10, 1],
  [0.14, 10.8, 1],
  [0.44, 9, 0.8],
  [0.74, 10.2, 0.88],
  [1.04, 9.4, 0.7],
] as const;
const THUMB_JOINTS = [0.44] as const;
/** The palm: ball under the fingers, ball of the thumb, edge of the hand, heel. */
const PALM = [
  { u: 1, v: -29, turn: 1.68, long: 43, wide: 16.5, power: 3.2, press: 0.9 },
  { u: -21, v: 19, turn: -0.4, long: 38, wide: 20, power: 2.4, press: 0.97 },
  { u: 25, v: 13, turn: 0.1, long: 43, wide: 18, power: 2.6, press: 0.95 },
  { u: 3, v: 47, turn: 1.57, long: 33, wide: 12, power: 2.8, press: 0.86 },
  { u: 3, v: 6, turn: 0, long: 44, wide: 30, power: 2.6, press: 0 },
] as const;
/** The hollow of the palm hardly touches (firmness); so far a cushion reaches out into it (mm). */
const HOLLOW = 0.34;
const EASES = 8;
/** Its lines, where the skin folds away from the glass: around the thumb, and two across. */
const LINES = [
  [[-38, -20], [-16, -14], [-5, 6], [-6, 30], [-14, 48]],
  [[-37, -19], [-12, -14], [10, -4], [30, 12]],
  [[42, -14], [20, -13], [-4, -21], [-16, -36]],
] as const;
/** From the tip of the middle finger to the middle of the palm, and from one fingertip to the next. */
const REACH = 122;
const APART = 25;

/**
 * Works out how a hand lies on the glass from what the screen feels of it: at least its
 * fingertips, or its palm.
 */
export function layHand(fingers: readonly Finger[], mmPerPx: number, palmPx: number): HandPrint {
  const tips = fingers
    .filter((f) => f.id >= 0 && f.width < palmPx)
    .map((f) => ({ x: f.toX * mmPerPx, y: f.toY * mmPerPx }))
    .sort((a, b) => a.x - b.x);
  const heel = fingers.find((f) => f.id >= 0 && f.width >= palmPx);
  const last = tips.length - 1;

  // The hand comes from below, square to the row of its fingertips.
  let downX = 0;
  let downY = 1;
  if (tips.length >= 3) {
    const ax = tips[last].x - tips[0].x;
    const ay = tips[last].y - tips[0].y;
    const length = Math.hypot(ax, ay) || 1;
    // Of that row only half counts: a thumb or a little finger lies lower than the others.
    const tilt = Math.max(Math.min(Math.asin(ay / length) * 0.5, 0.5), -0.5);
    downX = -Math.sin(tilt);
    downY = Math.cos(tilt);
  }
  const low = (tip: { x: number; y: number }): number => tip.x * downX + tip.y * downY;

  // The thumb lies at one end of the row, nearer to the palm than all others.
  let thumb = -1;
  if (tips.length >= 4) {
    const end = low(tips[0]) > low(tips[last]) ? 0 : last;
    if (tips.length === 5 || low(tips[end]) - low(tips[end === 0 ? 1 : last - 1]) > 16) thumb = end;
  }
  const others = tips.filter((_, k) => k !== thumb);
  const row = others.length - 1;
  // On a small screen fingers stand closer together, like those of a smaller hand.
  const spread = row > 0 ? Math.hypot(others[row].x - others[0].x, others[row].y - others[0].y) / row : APART;
  const size = Math.min(Math.max(spread / APART, 0.62), 1.1);
  // A right hand has its thumb on the left. Without a thumb: which end reaches higher, the index finger's?
  const side = thumb >= 0 ? (thumb === 0 ? 1 : -1) : row > 0 && low(others[0]) > low(others[row]) + 4 ? -1 : 1;

  let palmX = heel ? heel.toX * mmPerPx : 0;
  let palmY = heel ? heel.toY * mmPerPx : 0;
  if (!heel) {
    let highest = Infinity;
    for (const tip of others) {
      palmX += tip.x / others.length;
      highest = Math.min(highest, low(tip));
      palmY += tip.y / others.length;
    }
    // Straight down from the middle of the row, as far as the longest finger allows.
    const far = highest + REACH * size - low({ x: palmX, y: palmY });
    palmX += downX * far;
    palmY += downY * far;
  }
  /** From the hand to the pane. */
  const at = (u: number, v: number): { x: number; y: number } => ({
    x: palmX + (downY * u * side + downX * v) * size,
    y: palmY + (-downX * u * side + downY * v) * size,
  });

  const cushions: Cushion[] = [];
  const drips: { x: number; y: number }[] = [];
  const lying: Lying[] = [];
  const finger = (tip: { x: number; y: number }, root: { x: number; y: number }, flesh: Lying['flesh'], joints: Lying['joints'], slim = 1): void => {
    const length = Math.hypot(root.x - tip.x, root.y - tip.y) || 1;
    const dirX = (root.x - tip.x) / length;
    const dirY = (root.y - tip.y) / length;
    lying.push({ x: tip.x, y: tip.y, dirX, dirY, length, scale: size * slim, flesh, joints });
    drips.push({ x: tip.x + dirX * length * 0.3, y: tip.y + dirY * length * 0.3 });
  };
  others.forEach((tip, k) => {
    const place = Math.min(side > 0 ? k : row - k, 3);
    finger(tip, at(ROOTS[place][0], ROOTS[place][1]), FINGER, JOINTS, place === 3 ? 0.86 : 1);
  });
  if (thumb >= 0) finger(tips[thumb], at(THUMB_ROOT[0], THUMB_ROOT[1]), THUMB, THUMB_JOINTS);
  for (const { u, v, turn, long, wide, power, press } of PALM) {
    const { x, y } = at(u, v);
    const t = turn * side;
    const dirX = downX * Math.cos(t) + downY * Math.sin(t);
    const dirY = downY * Math.cos(t) - downX * Math.sin(t);
    cushions.push({ x, y, dirX, dirY, long: long * size, wide: wide * size, power, press });
  }
  drips.push(at(-20, 52), at(24, 54), at(-14, -18), at(18, -18));
  const lines = LINES.map((line) =>
    new THREE.SplineCurve(line.map(([u, v]) => new THREE.Vector2(at(u, v).x, at(u, v).y))).getPoints(9),
  );

  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  const cover = (x: number, y: number, reach: number): void => {
    left = Math.min(left, x - reach);
    top = Math.min(top, y - reach);
    right = Math.max(right, x + reach);
    bottom = Math.max(bottom, y + reach);
  };
  for (const { x, y, long, wide } of cushions) cover(x, y, Math.max(long, wide) * 1.1);
  for (const { x, y, dirX, dirY, length } of lying) {
    cover(x, y, length * 0.14 + 14 * size);
    cover(x + dirX * length, y + dirY * length, 14 * size);
  }
  const contact = (x: number, y: number): number => {
    let most = 0;
    for (const f of lying) most = Math.max(most, touchOf(f, x, y));
    let palm = 0;
    let loose = 1;
    for (const c of cushions) {
      const dx = x - c.x;
      const dy = y - c.y;
      const u = Math.abs(dx * c.dirX + dy * c.dirY) / c.long;
      const v = Math.abs(dx * c.dirY - dy * c.dirX) / c.wide;
      if (u >= 1.7 || v >= 1.7) continue;
      const inside = (1 - Math.pow(Math.pow(u, c.power) + Math.pow(v, c.power), 1 / c.power)) * c.wide;
      // Flesh is round: it lies flat only a little way in from the rim. One cushion goes over into the next without an edge.
      palm = Math.max(palm, flatAt(inside));
      const firm = Math.min(Math.max((inside / size + EASES) / (2 * EASES), 0), 1);
      loose *= 1 - c.press * firm * firm * (3 - 2 * firm);
    }
    most = Math.max(most, palm * (1 - (1 - HOLLOW) * loose));
    if (most <= 0) return 0;
    // The lines are deepest in their middle and run out at both ends.
    let crease = Infinity;
    for (const line of lines) {
      for (let k = 1; k < line.length; k++) {
        const deep = 0.2 + 0.52 * Math.sin((Math.PI * (k - 0.5)) / (line.length - 1));
        crease = Math.min(crease, distanceTo(x, y, line[k - 1], line[k]) / (deep * size));
      }
    }
    return Math.min(most, 1) * (1 - 0.72 * Math.exp(-crease * crease));
  };
  return { contact, left, top, right, bottom, drips };
}

/** How flat skin lies this far (mm) inside the outline of its print. */
function flatAt(inside: number): number {
  return Math.min(Math.max(inside / 0.9 + 0.12, 0), 1);
}

function touchOf(finger: Lying, x: number, y: number): number {
  const { flesh, joints, length, scale } = finger;
  const dx = x - finger.x;
  const dy = y - finger.y;
  const along = (dx * finger.dirX + dy * finger.dirY) / length;
  const across = Math.abs(dx * finger.dirY - dy * finger.dirX);
  if (across > 13 * scale) return 0;
  const first = flesh[0][0];
  const last = flesh[flesh.length - 1][0];
  const at = Math.min(Math.max(along, first), last);
  let k = 1;
  while (k < flesh.length - 1 && flesh[k][0] < at) k++;
  const t = (at - flesh[k - 1][0]) / (flesh[k][0] - flesh[k - 1][0]);
  const s = t * t * (3 - 2 * t);
  const wide = (flesh[k - 1][1] + (flesh[k][1] - flesh[k - 1][1]) * s) * scale;
  const press = flesh[k - 1][2] + (flesh[k][2] - flesh[k - 1][2]) * s;
  // Round at both ends: at the tip, and where it meets the palm.
  const round = wide * 1.15;
  const past = Math.max((first * length + round - along * length) / round, (along * length - last * length + round) / round, 0);
  if (past >= 1) return 0;
  const inside = wide * Math.sqrt(1 - past * past) - across;
  if (inside <= -0.2) return 0;
  // The folds of the joints bend a little, and are deepest in the middle of the finger.
  let fold = 0;
  for (const joint of joints) {
    const off = ((along - joint) * length + (0.05 * across * across) / wide) / (0.62 * scale);
    fold = Math.max(fold, Math.exp(-off * off) * (1 - 0.55 * Math.min(across / wide, 1)));
  }
  return flatAt(inside) * press * (1 - 0.85 * fold);
}

function distanceTo(x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const wayX = b.x - a.x;
  const wayY = b.y - a.y;
  const t = Math.min(Math.max(((x - a.x) * wayX + (y - a.y) * wayY) / (wayX * wayX + wayY * wayY), 0), 1);
  return Math.hypot(x - a.x - wayX * t, y - a.y - wayY * t);
}
