import type { Point } from './leafTexture';

/**
 * A line on a painted leaf along which water gathers: the midrib of a lobe, the valley between two
 * pleats, the hollow of a petal, a vein of a lily pad.
 */
export interface LeafRib {
  /** From the foot of the leaf outward (canvas pixels). */
  readonly points: readonly Point[];
  /** How steeply the blade falls away to both sides of it (negative: rises, as in a petal's hollow). */
  readonly flank: number;
}

const ribs = new WeakMap<HTMLCanvasElement, LeafRib[]>();

/** Notes a rib that has just been painted, given in the context's present coordinates. */
export function noteRib(ctx: CanvasRenderingContext2D, points: readonly Point[], flank: number): void {
  const { a, b, c, d, e, f } = ctx.getTransform();
  const rib = { points: points.map(([x, y]): Point => [a * x + c * y + e, b * x + d * y + f]), flank };
  const known = ribs.get(ctx.canvas);
  if (known) known.push(rib);
  else ribs.set(ctx.canvas, [rib]);
}

/** The ribs of a painted leaf (none: it has no folds water could follow). */
export function ribsOf(canvas: HTMLCanvasElement): readonly LeafRib[] {
  return ribs.get(canvas) ?? [];
}
