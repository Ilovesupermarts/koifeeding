import { createRng } from '../pond/rockGeometry';
import {
  createLeafCanvas,
  curvePoints,
  LEAF_CANVAS_SIZE,
  strokeTapered,
  tracePolygon,
  type Point,
} from './leafTexture';
import { noteRib } from './leafRibs';

/** Way to the light on every painting (canvas axes): from the upper left, as on the maple leaves. */
const LIGHT: Point = [-0.62, -0.78];
const TAU = Math.PI * 2;

/** Colours of a cherry petal from its narrow foot (claw) to its rim, and of the flower's throat. */
export interface SakuraPalette {
  readonly claw: string;
  readonly mid: string;
  readonly rim: string;
  /** Deep crimson bottom of the floral cup, and where it opens into the petals. */
  readonly throat?: string;
  readonly throatRim?: string;
  /** Extra shade over the whole flower (0..1): blossoms behind others. */
  readonly shaded?: number;
}

const PORCELAIN_BLUSH: SakuraPalette = { claw: '#eb94b0', mid: '#fce2eb', rim: '#fff8fa' };
const SAKURA_PINK: SakuraPalette = { claw: '#df7b9d', mid: '#f8d0df', rim: '#fff2f6' };
const SUN_KISSED: SakuraPalette = { claw: '#f2b0c4', mid: '#fff0f5', rim: '#ffffff' };
/** Blossoms in the shade of others: dusky rose and orchid, never grey. */
const DUSKY_ROSE: SakuraPalette = {
  claw: '#9e4d6c',
  mid: '#cfa0b3',
  rim: '#e6c6d4',
  throat: '#662038',
  throatRim: '#9a4562',
};

/** Pedicels, and the bark of the short spur a cluster grows from. */
const PEDICEL = '#74343c';
const PEDICEL_LIGHT = 'rgba(176, 132, 92, 0.5)';
const SPUR = '#3b2226';

/** Where every cluster's pedicels meet its spur (canvas pixels; `STEM_END` of the canopy). */
export const SPUR_X = LEAF_CANVAS_SIZE * 0.5;
export const SPUR_Y = LEAF_CANVAS_SIZE * 0.9;

type Ctx = CanvasRenderingContext2D;
type Rng = () => number;

const between = (rng: Rng, a: number, b: number): number => a + (b - a) * rng();

/** Rounds off a closed outline: living margins have no sharp turns. */
function soften(outline: Point[], passes: number): Point[] {
  let points = outline;
  for (let pass = 0; pass < passes; pass++) {
    const n = points.length;
    points = points.map(([x, y], i): Point => {
      const [px, py] = points[(i + n - 1) % n];
      const [qx, qy] = points[(i + 1) % n];
      return [(px + 2 * x + qx) / 4, (py + 2 * y + qy) / 4];
    });
  }
  return points;
}

function cubic(a: Point, b: Point, c: Point, d: Point, steps: number): Point[] {
  return Array.from({ length: steps }, (_, i) => {
    const t = i / steps;
    const u = 1 - t;
    const [wa, wb, wc, wd] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [
      wa * a[0] + wb * b[0] + wc * c[0] + wd * d[0],
      wa * a[1] + wb * b[1] + wc * c[1] + wd * d[1],
    ] as const;
  });
}

/**
 * Outline of one obovate petal, foot at the origin, pointing along +x: a narrow claw swelling to
 * rounded shoulders, and two lobes with the cherry's V-notch (sakura-kire) between them. No two
 * halves are quite alike.
 */
function petalOutline(length: number, width: number, notch: number, rng: Rng): Point[] {
  const half = (side: 1 | -1): Point[] => {
    const w = side * width * 0.5 * between(rng, 0.94, 1.05);
    const l = length * between(rng, 0.975, 1.02);
    const fullest = between(rng, 0.62, 0.7);
    return [
      ...cubic([0, w * 0.13], [l * 0.16, w * 0.3], [l * 0.32, w], [l * fullest, w], 14),
      ...cubic([l * fullest, w], [l * 0.88, w], [l * 1.03, w * 0.66], [l, w * 0.32], 12),
      ...cubic([l, w * 0.32], [l * 0.99, w * 0.2], [l * (1 - notch * 0.55), w * 0.08], [l * (1 - notch), 0], 8),
    ];
  };
  return soften([...half(1), ...half(-1).reverse()], 3);
}

/** Soft shade a petal or flower throws on whatever is already painted under it (nothing else). */
function shadeBelow(ctx: Ctx, outline: readonly Point[], reach: number, strength: number): void {
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.strokeStyle = `rgba(112, 40, 72, ${strength})`;
  for (const share of [1, 0.66, 0.36]) {
    tracePolygon(ctx, outline);
    ctx.lineWidth = reach * 2 * share;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Paints one Somei-Yoshino petal growing from (cx, cy) along `angle`: rose at its claw, clearing
 * to a porcelain rim, hollowed like a shallow boat, with fine veins fanning out to the rim.
 * `cupLight` (-1..1): how far its hollow is turned to the light; `null` paints no light at all, for
 * petals that have a shape of their own and are lit by it.
 */
export function paintSakuraPetal(
  ctx: Ctx,
  cx: number,
  cy: number,
  angle: number,
  length: number,
  width: number,
  palette: SakuraPalette,
  cupLight: number | null,
  rng: Rng,
  notch = 0.13,
): void {
  const outline = petalOutline(length, width, notch, rng);
  const half = width * 0.5;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  shadeBelow(ctx, outline, length * 0.14, 0.1);

  tracePolygon(ctx, outline);
  const pigment = ctx.createLinearGradient(0, 0, length, 0);
  pigment.addColorStop(0, palette.claw);
  pigment.addColorStop(0.08, palette.claw);
  pigment.addColorStop(0.32, palette.mid);
  pigment.addColorStop(0.64, palette.rim);
  pigment.addColorStop(1, palette.rim);
  ctx.fillStyle = pigment;
  ctx.fill();
  ctx.clip();

  // Hollow of the petal: the flank turned to the light, and the one that falls into cool rose shade.
  const litSide = Math.sign(-Math.sin(angle) * LIGHT[0] + Math.cos(angle) * LIGHT[1]) || 1;
  if (cupLight !== null) {
    const relief = ctx.createLinearGradient(0, -half * litSide, 0, half * litSide);
    relief.addColorStop(0, `rgba(168, 92, 122, ${0.17 - 0.09 * cupLight})`);
    relief.addColorStop(0.36, 'rgba(168, 92, 122, 0.02)');
    relief.addColorStop(0.62, 'rgba(255, 250, 252, 0.05)');
    relief.addColorStop(1, `rgba(255, 250, 252, ${0.34 + 0.14 * cupLight})`);
    ctx.fillStyle = relief;
    ctx.fillRect(0, -width, length * 1.1, width * 2);
  }
  // Deepest just outside the throat, whose rim keeps the light from it.
  const bowl = ctx.createRadialGradient(length * 0.22, 0, 0, length * 0.24, 0, length * 0.38);
  bowl.addColorStop(0, `rgba(176, 84, 122, ${0.19 - 0.12 * (cupLight ?? 0)})`);
  bowl.addColorStop(1, 'rgba(176, 84, 122, 0)');
  ctx.fillStyle = bowl;
  ctx.fillRect(0, -width, length * 1.1, width * 2);
  if (cupLight !== null && cupLight < 0) {
    ctx.fillStyle = `rgba(150, 92, 134, ${-0.17 * cupLight})`;
    ctx.fillRect(0, -width, length * 1.1, width * 2);
  }

  // Seven veins fan out of the claw: a rose line with a pale one beside it.
  const fine = Math.max(length / 60, 0.8);
  for (let i = 0; i < 7; i++) {
    const across = (i - 3) / 3 + between(rng, -0.06, 0.06);
    const end: Point = [length * (0.93 - 0.13 * across * across - (i === 3 ? notch : 0)), half * across * 0.82];
    const vein = curvePoints([length * 0.08, half * across * 0.06], [length * 0.46, half * across * 0.72], end, 8);
    ctx.strokeStyle = 'rgba(210, 124, 152, 0.17)';
    strokeTapered(ctx, vein, 1.3 * fine, 0.5 * fine);
    ctx.strokeStyle = 'rgba(255, 250, 252, 0.22)';
    strokeTapered(ctx, vein.map(([x, y]): Point => [x, y - litSide * fine]), 0.9 * fine, 0.4 * fine);
  }

  // Petals with a shape of their own lean by that.
  noteRib(ctx, [[length * 0.34, 0], [length * 0.62, 0], [length * 0.84, 0]], cupLight === null ? 0 : -0.3);

  // Blushing margin: keeps pale petals apart from each other, even out of focus.
  tracePolygon(ctx, outline);
  ctx.strokeStyle = 'rgba(206, 112, 146, 0.16)';
  ctx.lineWidth = 4.4 * fine;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(184, 84, 122, 0.34)';
  ctx.lineWidth = 2 * fine;
  ctx.stroke();
  if (palette.shaded) {
    ctx.fillStyle = `rgba(92, 44, 78, ${palette.shaded})`;
    ctx.fillRect(0, -width, length * 1.1, width * 2);
  }
  ctx.restore();
}

/** Five pointed burgundy sepals, seen between the petals and from behind. */
function paintCalyx(ctx: Ctx, x: number, y: number, radius: number, turn: number): void {
  ctx.fillStyle = '#5c2230';
  for (let i = 0; i < 5; i++) {
    const a = turn + (i / 5) * TAU;
    const side = radius * 0.24;
    tracePolygon(ctx, [
      [x - Math.sin(a) * side, y + Math.cos(a) * side],
      [x + Math.cos(a) * radius * 0.62 - Math.sin(a) * side * 0.7, y + Math.sin(a) * radius * 0.62 + Math.cos(a) * side * 0.7],
      [x + Math.cos(a) * radius, y + Math.sin(a) * radius],
      [x + Math.cos(a) * radius * 0.62 + Math.sin(a) * side * 0.7, y + Math.sin(a) * radius * 0.62 - Math.cos(a) * side * 0.7],
      [x + Math.sin(a) * side, y - Math.cos(a) * side],
    ]);
    ctx.fill();
  }
}

/**
 * The floral centre (shibe): a deep crimson cup, hair-thin filaments standing round it, each
 * tipped with a golden anther, and the pale pistil. It is what keeps a pale blossom readable
 * through the canopy's soft focus.
 */
function paintFloralCentre(ctx: Ctx, radius: number, palette: SakuraPalette, rng: Rng): void {
  paintThroat(ctx, radius, palette, rng);
  paintStamens(ctx, radius, rng);
}

/** The crimson bottom of the cup. */
function paintThroat(ctx: Ctx, radius: number, palette: SakuraPalette, rng: Rng): void {
  const reach = radius * 0.31;
  const cup = ctx.createRadialGradient(0, 0, 0, 0, 0, reach);
  const deep = palette.throat ?? '#882644';
  const rim = palette.throatRim ?? '#c95a7e';
  cup.addColorStop(0, deep);
  cup.addColorStop(0.46, deep);
  cup.addColorStop(0.66, `${rim}d0`);
  cup.addColorStop(0.84, `${rim}48`);
  cup.addColorStop(1, `${rim}00`);
  ctx.fillStyle = cup;
  ctx.beginPath();
  ctx.arc(0, 0, reach, 0, TAU);
  ctx.fill();
  // The crimson runs a little way out along each filament's foot, so the cup has no round edge.
  ctx.strokeStyle = `${deep}90`;
  for (let i = 0; i < 10; i++) {
    const a = ((i + between(rng, -0.35, 0.35)) / 10) * TAU;
    const out = radius * between(rng, 0.24, 0.34);
    strokeTapered(ctx, [[0, 0], [Math.cos(a) * out, Math.sin(a) * out]], radius * 0.075, radius * 0.012);
  }
}

function paintStamens(ctx: Ctx, radius: number, rng: Rng): void {
  const count = 16;
  const dot = radius * 0.036;
  const stamens = Array.from({ length: count }, (_, i) => {
    const a = ((i + between(rng, -0.3, 0.3)) / count) * TAU;
    const length = radius * (i % 2 === 0 ? between(rng, 0.36, 0.46) : between(rng, 0.24, 0.34));
    return { a, bend: between(rng, -0.16, 0.16), length };
  });
  for (const { a, bend, length } of stamens) {
    ctx.strokeStyle = 'rgba(255, 224, 232, 0.72)';
    strokeTapered(
      ctx,
      curvePoints(
        [Math.cos(a) * radius * 0.07, Math.sin(a) * radius * 0.07],
        [Math.cos(a) * length * 0.6, Math.sin(a) * length * 0.6],
        [Math.cos(a + bend) * length, Math.sin(a + bend) * length],
        4,
      ),
      radius * 0.026,
      radius * 0.018,
    );
  }
  for (const { a, bend, length } of stamens) {
    const x = Math.cos(a + bend) * length;
    const y = Math.sin(a + bend) * length;
    ctx.fillStyle = 'rgba(104, 34, 44, 0.45)';
    ctx.beginPath();
    ctx.arc(x + dot * 0.45, y + dot * 0.6, dot * 1.1, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#e8b854';
    ctx.beginPath();
    ctx.arc(x, y, dot, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = '#dfe0a8';
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.036, 0, TAU);
  ctx.fill();
}

/**
 * Paints an open five-petaled blossom. `tiltScaleY` (1 = face on) foreshortens it across
 * `tiltAngle`, the axis it leans round. `showCalyx` adds the sepals and the top of the pedicel
 * that show behind a leaning flower.
 */
export function paintSakuraFlower(
  ctx: Ctx,
  cx: number,
  cy: number,
  radius: number,
  tiltScaleY: number,
  tiltAngle: number,
  palette: SakuraPalette,
  rng: Rng,
  showCalyx: boolean,
): void {
  const turn = rng() * TAU;
  if (showCalyx) {
    // Seen from the side it leans away from.
    const lean = (1 - tiltScaleY) * radius * 0.5;
    paintCalyx(ctx, cx - Math.sin(tiltAngle) * lean, cy + Math.cos(tiltAngle) * lean, radius * 0.6, turn + TAU / 10);
  }
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(tiltAngle);
  ctx.scale(1, tiltScaleY);
  for (let i = 0; i < 5; i++) {
    const a = turn + (i / 5) * TAU + between(rng, -0.075, 0.075);
    const length = radius * between(rng, 1, 1.1);
    // The hollow of a petal on the far side of the cup faces the light, on the near side it hides from it.
    const canvasAngle = a + tiltAngle;
    const cupLight = -(Math.cos(canvasAngle) * LIGHT[0] + Math.sin(canvasAngle) * LIGHT[1]);
    // Petals leaning toward the viewer look a little shorter than those behind the cup.
    const near = 1 - (1 - tiltScaleY) * 0.3 * Math.max(Math.sin(a), 0);
    paintSakuraPetal(
      ctx,
      Math.cos(a) * radius * 0.04,
      Math.sin(a) * radius * 0.04,
      a,
      length * near,
      radius * between(rng, 0.72, 0.8),
      palette,
      cupLight,
      rng,
      0.17,
    );
  }
  // The stamens stand up out of a leaning flower, toward the side it looks to.
  ctx.translate(0, -(1 - tiltScaleY) * radius * 0.16);
  paintFloralCentre(ctx, radius, palette, rng);
  ctx.restore();
}

/** A flower still opening, seen from the side: petals cupped round each other above the calyx. */
function paintHalfOpenFlower(
  ctx: Ctx,
  cx: number,
  cy: number,
  angle: number,
  size: number,
  palette: SakuraPalette,
  rng: Rng,
): void {
  // Two petals behind, then the sides, then the front one.
  for (const [turn, length, width, light] of [
    [-0.42, 0.98, 0.7, -0.75],
    [0.4, 1.0, 0.7, -0.6],
    [-0.74, 0.84, 0.62, 0.15],
    [0.76, 0.86, 0.62, -0.1],
    [0.04, 0.88, 0.86, 0.6],
  ] as const) {
    paintSakuraPetal(ctx, cx, cy, angle + turn, size * length, size * width, palette, light, rng, 0.1);
  }
  paintBudCalyx(ctx, cx, cy, angle, size * 0.42);
}

/** Tube and pointed sepals clasping the foot of a bud (at (cx, cy), opening along `angle`). */
function paintBudCalyx(ctx: Ctx, cx: number, cy: number, angle: number, size: number): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const cloth = ctx.createLinearGradient(-size * 0.6, 0, size, 0);
  cloth.addColorStop(0, '#6e3c36');
  cloth.addColorStop(0.45, '#5a2630');
  cloth.addColorStop(1, '#6b2a38');
  ctx.fillStyle = cloth;
  // Slender tube down to the pedicel.
  tracePolygon(ctx, soften([
    [-size * 0.85, size * 0.12], [-size * 0.3, size * 0.24], [size * 0.12, size * 0.4],
    [size * 0.12, -size * 0.4], [-size * 0.3, -size * 0.24], [-size * 0.85, -size * 0.12],
  ], 1));
  ctx.fill();
  for (const across of [-1, 1, 0]) {
    const y = across * size * 0.3;
    tracePolygon(ctx, [
      [-size * 0.08, y - size * 0.17],
      [size * 0.4, y * 1.25 - size * 0.13],
      [size * (across === 0 ? 0.92 : 0.8), y * 1.5],
      [size * 0.4, y * 1.25 + size * 0.13],
      [-size * 0.08, y + size * 0.17],
    ]);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(206, 132, 128, 0.35)';
  ctx.lineWidth = size * 0.07;
  ctx.beginPath();
  ctx.moveTo(-size * 0.7, -size * 0.06);
  ctx.lineTo(size * 0.2, -size * 0.18);
  ctx.stroke();
  ctx.restore();
}

/**
 * Paints a plump unopened bud (tsubomi) at (cx, cy), pointing along `angle`, in its calyx; both flanks
 * alike if it is `lit` by its own shape.
 */
export function paintSakuraBud(
  ctx: Ctx,
  cx: number,
  cy: number,
  angle: number,
  size: number,
  rng: Rng,
  lit = false,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const plump = size * between(rng, 0.36, 0.41);
  const outline = soften([
    ...cubic([0, plump * 0.4], [size * 0.18, plump * 1.25], [size * 0.66, plump * 1.15], [size, plump * 0.08], 16),
    ...cubic([size, -plump * 0.08], [size * 0.66, -plump * 1.15], [size * 0.18, -plump * 1.25], [0, -plump * 0.4], 16),
  ], 2);
  shadeBelow(ctx, outline, size * 0.14, 0.09);
  tracePolygon(ctx, outline);
  const pigment = ctx.createLinearGradient(0, 0, size, 0);
  pigment.addColorStop(0, '#c24a72');
  pigment.addColorStop(0.4, '#d45d82');
  pigment.addColorStop(1, '#f2a8c0');
  ctx.fillStyle = pigment;
  ctx.fill();
  ctx.save();
  ctx.clip();
  const litSide = Math.sign(-Math.sin(angle) * LIGHT[0] + Math.cos(angle) * LIGHT[1]) || 1;
  const round = ctx.createLinearGradient(0, -plump * litSide, 0, plump * litSide);
  round.addColorStop(0, lit ? 'rgba(112, 24, 62, 0.3)' : 'rgba(112, 24, 62, 0.42)');
  round.addColorStop(0.5, lit ? 'rgba(255, 214, 226, 0.2)' : 'rgba(160, 50, 90, 0.04)');
  round.addColorStop(0.8, lit ? 'rgba(160, 50, 90, 0.04)' : 'rgba(255, 226, 234, 0.5)');
  round.addColorStop(1, lit ? 'rgba(112, 24, 62, 0.3)' : 'rgba(255, 226, 234, 0.16)');
  ctx.fillStyle = round;
  ctx.fillRect(0, -plump * 1.5, size, plump * 3);
  // Edges of the petals wrapped round each other.
  ctx.strokeStyle = 'rgba(150, 42, 82, 0.4)';
  strokeTapered(ctx, curvePoints([size * 0.1, plump * 0.55], [size * 0.62, plump * 0.7], [size * 0.96, -plump * 0.1], 8), 1.6, 0.8);
  strokeTapered(ctx, curvePoints([size * 0.2, -plump * 0.85], [size * 0.55, -plump * 0.2], [size * 0.94, plump * 0.06], 8), 1.2, 0.7);
  ctx.restore();
  ctx.restore();
  paintBudCalyx(ctx, cx, cy, angle, size * 0.5);
}

/** Paints a folded, serrated young leaf (wakaba), copper at its tip and fresh olive at its foot. */
export function paintYoungSakuraLeaf(ctx: Ctx, cx: number, cy: number, angle: number, length: number, rng: Rng): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const bend = between(rng, -0.12, 0.12) * length;
  const rib = (s: number): Point => [length * s, bend * Math.sin(s * Math.PI * 0.8)];
  const steps = 26;
  const flank = (side: 1 | -1): Point[] =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const s = i / steps;
      const [x, y] = rib(s);
      // Elliptic, drawn out into a fine tip, with small forward teeth.
      const belly = Math.sin(Math.PI * s ** 0.82) ** 0.85 * (1 - 0.25 * s);
      const tooth = 1 + 0.1 * (((s * 13) % 1) - 0.5) * Math.sin(Math.PI * s);
      return [x, y + side * length * 0.21 * belly * tooth] as const;
    });
  const outline = [...flank(1), ...flank(-1).reverse()];
  shadeBelow(ctx, outline, length * 0.1, 0.08);
  const pigment = ctx.createLinearGradient(0, 0, length, 0);
  pigment.addColorStop(0, '#7a8d46');
  pigment.addColorStop(0.45, '#8a8444');
  pigment.addColorStop(1, '#9a5c44');
  for (const side of [1, -1] as const) {
    // Folded along the midrib: one half in the light, the other in shade.
    const lit = -Math.sin(angle) * LIGHT[0] * side + Math.cos(angle) * LIGHT[1] * side > 0;
    tracePolygon(ctx, [...flank(side), ...Array.from({ length: 9 }, (_, i) => rib(1 - i / 8))]);
    ctx.fillStyle = pigment;
    ctx.fill();
    ctx.fillStyle = lit ? 'rgba(232, 226, 150, 0.24)' : 'rgba(58, 34, 26, 0.3)';
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(62, 58, 26, 0.24)';
  for (let i = 1; i < 7; i++) {
    const s = 0.1 + i * 0.11;
    for (const side of [1, -1]) {
      const [x, y] = rib(s);
      strokeTapered(ctx, [[x, y], [x + length * 0.12, y + side * length * 0.13 * (1 - 0.6 * s)]], 1, 0.6);
    }
  }
  noteRib(ctx, Array.from({ length: 6 }, (_, i) => rib(0.15 + i * 0.14)), -0.3);
  ctx.strokeStyle = 'rgba(232, 222, 170, 0.72)';
  strokeTapered(ctx, Array.from({ length: 10 }, (_, i) => rib((i / 9) * 0.94)), 2.2, 0.8);
  ctx.restore();
}

/** One blossom of a cluster: place, radius, foreshortening and the axis it leans round. */
export interface ClusterFlower {
  readonly at: Point;
  readonly radius: number;
  readonly tilt: number;
  readonly lean: number;
  readonly palette: SakuraPalette;
}

/** One bud (or half-open flower): foot of its calyx, the way it points and its length. */
export interface ClusterBud {
  readonly at: Point;
  readonly angle: number;
  readonly size: number;
  /** Half open instead of closed, in these colours. */
  readonly opening?: SakuraPalette;
}

/** An umbel (hana-busa): everything on it hangs on its own pedicel from one short spur. */
export interface ClusterSpec {
  /** Back to front. */
  readonly flowers: readonly ClusterFlower[];
  readonly buds?: readonly ClusterBud[];
  /** Young leaves at the spur: foot, direction, length. */
  readonly leaves?: ReadonlyArray<readonly [Point, number, number]>;
}

/** Index of the shaded cluster that hangs behind the others and gives the clouds their depth. */
export const BACKING_SAKURA = 3;
/** Clusters of buds and spurs, smaller than the full sprays. */
export const SAKURA_SPURS: readonly number[] = [6];

/** What grows on each cluster (pixels of a `LEAF_CANVAS_SIZE` canvas, its spur at `SPUR_X`, `SPUR_Y`). */
export const SAKURA_CLUSTERS: readonly ClusterSpec[] = [
  {
    // 0: hero, three open blossoms in the sun.
    flowers: [
      { at: [60, 126], radius: 41, tilt: 0.56, lean: -0.7, palette: { ...PORCELAIN_BLUSH, shaded: 0.2 } },
      { at: [196, 118], radius: 40, tilt: 0.62, lean: 0.85, palette: { ...PORCELAIN_BLUSH, shaded: 0.1 } },
      { at: [128, 76], radius: 49, tilt: 0.97, lean: 0.2, palette: PORCELAIN_BLUSH },
    ],
  },
  {
    // 1: full-bloom bouquet with a bud pushing out of it.
    flowers: [
      { at: [180, 66], radius: 40, tilt: 0.55, lean: 0.6, palette: { ...SAKURA_PINK, shaded: 0.28 } },
      { at: [76, 84], radius: 43, tilt: 0.74, lean: -0.5, palette: { ...SAKURA_PINK, shaded: 0.14 } },
      { at: [148, 138], radius: 46, tilt: 0.94, lean: 0.3, palette: SAKURA_PINK },
    ],
    buds: [{ at: [60, 156], angle: -2.65, size: 32 }],
  },
  {
    // 2: airy spray for the tips of the boughs.
    flowers: [
      { at: [78, 112], radius: 42, tilt: 0.52, lean: -0.75, palette: { ...PORCELAIN_BLUSH, shaded: 0.1 } },
      { at: [160, 78], radius: 44, tilt: 0.74, lean: 0.5, palette: SAKURA_PINK },
    ],
    buds: [
      { at: [98, 48], angle: -1.9, size: 31 },
      { at: [201, 142], angle: -0.35, size: 33 },
    ],
  },
  {
    // 3: backing cluster in the shade.
    flowers: [
      { at: [80, 80], radius: 43, tilt: 0.84, lean: -0.5, palette: { ...DUSKY_ROSE, shaded: 0.34 } },
      { at: [178, 78], radius: 43, tilt: 0.78, lean: 0.6, palette: { ...DUSKY_ROSE, shaded: 0.26 } },
      { at: [70, 156], radius: 41, tilt: 0.74, lean: -0.9, palette: { ...DUSKY_ROSE, shaded: 0.28 } },
      { at: [156, 142], radius: 48, tilt: 0.84, lean: 0.3, palette: { ...DUSKY_ROSE, shaded: 0.12 } },
    ],
  },
  {
    // 4: twin blossoms beside the first young leaves.
    flowers: [
      { at: [84, 92], radius: 44, tilt: 0.62, lean: -0.6, palette: { ...SAKURA_PINK, shaded: 0.14 } },
      { at: [160, 122], radius: 46, tilt: 0.92, lean: 0.4, palette: PORCELAIN_BLUSH },
    ],
    leaves: [
      [[134, 190], -1.24, 138],
      [[122, 200], -2.62, 84],
    ],
  },
  {
    // 5: near-white twins, the brightest on the sunny side.
    flowers: [
      { at: [82, 122], radius: 45, tilt: 0.66, lean: -0.7, palette: { ...SUN_KISSED, shaded: 0.08 } },
      { at: [158, 82], radius: 50, tilt: 0.95, lean: 0.3, palette: SUN_KISSED },
    ],
    buds: [{ at: [188, 156], angle: -0.3, size: 28 }],
  },
  {
    // 6: rosy spur, buds round a flower just opening.
    flowers: [],
    buds: [
      { at: [76, 122], angle: -2.3, size: 46 },
      { at: [188, 124], angle: -0.8, size: 48 },
      { at: [102, 72], angle: -1.85, size: 40 },
      { at: [140, 142], angle: -1.42, size: 80, opening: SAKURA_PINK },
    ],
  },
];

/**
 * The seven clusters as flat pictures, each growing out of a spur at the bottom of its canvas: for the
 * mirror image in the water and the shade on the floor. (The boughs themselves carry real, single
 * flowers: `paintSakuraBloomCanvases()`.) Their order is fixed: `BACKING_SAKURA` and `SAKURA_SPURS`
 * point into it.
 */
export function paintSakuraClusterCanvases(): HTMLCanvasElement[] {
  return SAKURA_CLUSTERS.map(({ flowers, buds = [], leaves = [] }, variant) => {
    const ctx = createLeafCanvas();
    const rng = createRng(6143 + variant * 109);

    // Spur: gnarled little shoot with the brown scales the buds broke out of.
    ctx.strokeStyle = SPUR;
    strokeTapered(ctx, [[SPUR_X, SPUR_Y + 14], [SPUR_X + 1, SPUR_Y + 4], [SPUR_X, SPUR_Y - 5]], 9, 7);
    ctx.fillStyle = '#6b4030';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(SPUR_X + side * 4.5, SPUR_Y - 5, 3.2, 7.5, side * 0.45, 0, TAU);
      ctx.fill();
    }

    const pedicel = ([x, y]: Point, width: number): void => {
      // Rises steeply out of the spur, then arches over to its flower.
      const path = curvePoints(
        [SPUR_X, SPUR_Y - 4],
        [SPUR_X + (x - SPUR_X) * between(rng, 0.2, 0.4), SPUR_Y - (SPUR_Y - y) * between(rng, 0.55, 0.72)],
        [x, y],
        14,
      );
      ctx.strokeStyle = PEDICEL;
      strokeTapered(ctx, path, width * 1.15, width);
      ctx.strokeStyle = PEDICEL_LIGHT;
      strokeTapered(ctx, path.map(([px, py]): Point => [px - width * 0.25, py - width * 0.15]), width * 0.4, width * 0.3);
    };
    for (const { at, radius, tilt, lean } of flowers) {
      const back = (1 - tilt) * radius * 0.6;
      pedicel([at[0] - Math.sin(lean) * back, at[1] + Math.cos(lean) * back], 3.6);
    }
    for (const { at, angle, size, opening } of buds) {
      const tube = size * (opening ? 0.32 : 0.4);
      pedicel([at[0] - Math.cos(angle) * tube, at[1] - Math.sin(angle) * tube], 3.2);
    }
    for (const [foot, angle, length] of leaves) paintYoungSakuraLeaf(ctx, foot[0], foot[1], angle, length, rng);
    for (const { at, angle, size, opening } of buds) {
      if (opening) paintHalfOpenFlower(ctx, at[0], at[1], angle, size, opening, rng);
      else paintSakuraBud(ctx, at[0], at[1], angle, size, rng);
    }
    for (const { at, radius, tilt, lean, palette } of flowers) {
      paintSakuraFlower(ctx, at[0], at[1], radius, tilt, lean, palette, rng, true);
    }
    return ctx.canvas;
  });
}

/** Radius of the blossoms `paintSakuraBloomCanvases()` paints (share of the canvas). */
export const BLOOM_RADIUS = 0.4;
/** Length of its buds, half-open flowers and young leaves, and where their stalks end below the middle. */
export const BUD_LENGTH = 0.46;
export const BUD_FOOT = 0.36;
export const YOUNG_LEAF_LENGTH = 0.84;

/** Which canvas of `paintSakuraBloomCanvases()` shows what. */
export const BLOOM_LAYER = {
  porcelain: 0,
  pink: 1,
  sunKissed: 2,
  dusky: 3,
  stamens: 4,
  bud: 5,
  opening: 6,
  youngLeaf: 7,
} as const;

/** The painting whose colours these are (`ClusterFlower.palette`, `shaded` or not). */
export function bloomLayerOf(palette: SakuraPalette): number {
  if (palette.rim === SUN_KISSED.rim) return BLOOM_LAYER.sunKissed;
  if (palette.rim === SAKURA_PINK.rim) return BLOOM_LAYER.pink;
  return palette.rim === DUSKY_ROSE.rim ? BLOOM_LAYER.dusky : BLOOM_LAYER.porcelain;
}

/**
 * Everything that grows on the boughs, one by one, for the canopy to shape, turn and light: open
 * blossoms seen face on (first petal to the right), the stamens that stand up out of them, a bud, a
 * half-open flower and a young leaf (pointing up). Pigment and creases only: no light is painted in.
 */
export function paintSakuraBloomCanvases(): HTMLCanvasElement[] {
  const size = LEAF_CANVAS_SIZE;
  const middle = size * 0.5;
  const radius = size * BLOOM_RADIUS;
  const blossoms = [PORCELAIN_BLUSH, SAKURA_PINK, SUN_KISSED, DUSKY_ROSE].map((palette, i) => {
    const ctx = createLeafCanvas();
    const rng = createRng(4027 + i * 173);
    ctx.translate(middle, middle);
    // Each petal lies over one neighbour and under the other, as they are folded in the bud.
    for (const petal of [0, 2, 4, 1, 3]) {
      paintSakuraPetal(
        ctx,
        0,
        0,
        (petal / 5) * TAU + between(rng, -0.05, 0.05),
        radius * between(rng, 0.97, 1.06),
        radius * between(rng, 0.74, 0.83),
        palette,
        null,
        rng,
        between(rng, 0.13, 0.18),
      );
    }
    // Deep in the cup it is seen foreshortened: painted larger, it looks as large as it is.
    paintThroat(ctx, radius * 1.24, palette, rng);
    return ctx.canvas;
  });
  const paint = (draw: (ctx: Ctx, rng: Rng) => void, seed: number): HTMLCanvasElement => {
    const ctx = createLeafCanvas();
    draw(ctx, createRng(seed));
    return ctx.canvas;
  };
  const up = -Math.PI / 2;
  const foot = size * (0.5 + BUD_FOOT);
  const length = size * BUD_LENGTH;
  return [
    ...blossoms,
    paint((ctx, rng) => {
      ctx.translate(middle, middle);
      paintStamens(ctx, radius, rng);
    }, 4817),
    // Their calyx tubes reach down to the foot.
    paint((ctx, rng) => paintSakuraBud(ctx, middle, foot - length * 0.42, up, length, rng, true), 4931),
    paint((ctx, rng) => paintHalfOpenFlower(ctx, middle, foot - length * 0.36, up, length * 1.2, SAKURA_PINK, rng), 5039),
    paint((ctx, rng) => paintYoungSakuraLeaf(ctx, middle, size * (0.5 + YOUNG_LEAF_LENGTH / 2), up, size * YOUNG_LEAF_LENGTH, rng), 5147),
  ];
}

/** Single petals (hanabira): claw, middle, rim, and how broad and how deeply notched each is. */
const LOOSE_PETALS: ReadonlyArray<{ palette: SakuraPalette; width: number; notch: number; bend: number }> = [
  { palette: { claw: '#e892ae', mid: '#fde2ec', rim: '#fff7fa' }, width: 0.7, notch: 0.095, bend: 0.05 },
  { palette: { claw: '#dc7b9c', mid: '#f6c2d4', rim: '#fce8f0' }, width: 0.64, notch: 0.11, bend: -0.07 },
  { palette: { claw: '#ebb0be', mid: '#fae3ea', rim: '#fffaf8' }, width: 0.73, notch: 0.085, bend: 0.03 },
  { palette: { claw: '#cc6586', mid: '#ec9db8', rim: '#f7cedc' }, width: 0.61, notch: 0.1, bend: -0.04 },
];

/** How many different single petals `paintSakuraLooseCanvases()` paints. */
export const LOOSE_PETAL_VARIANTS = LOOSE_PETALS.length;

/** What drifts loose over the pond: four single petals (claw at the bottom), one whole blossom. */
export function paintSakuraLooseCanvases(): { petal: HTMLCanvasElement[]; blossom: HTMLCanvasElement[] } {
  const size = LEAF_CANVAS_SIZE;
  const petal = LOOSE_PETALS.map(({ palette, width, notch, bend }, variant) => {
    const ctx = createLeafCanvas();
    const rng = createRng(8117 + variant * 149);
    const length = size * 0.62;
    paintSakuraPetal(
      ctx,
      size * 0.5 - Math.sin(bend) * length * 0.5,
      size * 0.5 + Math.cos(bend) * length * 0.5,
      bend - Math.PI / 2,
      length,
      length * width,
      palette,
      variant % 2 === 0 ? 0.35 : -0.25,
      rng,
      notch,
    );
    return ctx.canvas;
  });

  const ctx = createLeafCanvas();
  paintSakuraFlower(ctx, size * 0.5, size * 0.5, size * 0.4, 1, 0, PORCELAIN_BLUSH, createRng(9311), true);
  return { petal, blossom: [ctx.canvas] };
}
