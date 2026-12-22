import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import type { LeafKind } from './FallingLeaves';

/** Where a limb comes into view and how it is built (world units, y up). */
export interface LimbSpec {
  readonly kind: LeafKind;
  /** Root of the limb, out of view. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Horizontal heading of the limb (radians, from +X toward +Z). */
  readonly heading: number;
  readonly length: number;
  /** Length along the limb that stays out of view: bare, no side shoots. */
  readonly bareLength: number;
  readonly radius: number;
  /** Side shoots along the visible part. */
  readonly sideShoots: number;
  readonly seed: number;
}

/** One point along a shoot; `parent` is the node it grows from (always a lower index). */
export interface BranchNode {
  readonly parent: number;
  readonly shoot: number;
  /** Rest offset from the parent node. */
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  /** Rest position. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Position along its shoot (0 base .. 1 tip). */
  readonly t: number;
  readonly radius: number;
}

/** A limb, side shoot or twig: bends as one flexible rod about its base. */
export interface BranchShoot {
  readonly parentNode: number;
  /** Shoot this one grows from (-1 for a limb). */
  readonly parentShoot: number;
  readonly limb: number;
  /** 0 limb, 1 side shoot, 2 twig. */
  readonly order: number;
  readonly length: number;
  /** Radius at its base. */
  readonly baseRadius: number;
  /** Nodes from base (`parentNode`) to tip. */
  readonly nodes: number[];
}

/** A leaf held by its stalk at `node`. */
export interface BranchLeaf {
  readonly node: number;
  readonly kind: LeafKind;
  /** Horizontal heading of the leaf tip, tip-up pitch and sideways roll at rest (radians). */
  readonly heading: number;
  readonly pitch: number;
  readonly roll: number;
  readonly scale: number;
}

export interface BranchSkeleton {
  readonly nodes: BranchNode[];
  readonly shoots: BranchShoot[];
  readonly leaves: BranchLeaf[];
}

/** Direction-dependent growth habit of a species. */
interface GrowthHabit {
  /** Node spacing along a shoot. */
  readonly spacing: number;
  /** Zigzag per node and slow wander of the heading (radians). */
  readonly zigzag: number;
  readonly wander: number;
  /** Angle between a side shoot and its parent (radians). */
  readonly forkAngle: number;
  /** Side shoots come in opposite pairs (maple) or one at a time on alternating sides (ginkgo). */
  readonly opposite: boolean;
}

const HABITS: Readonly<Record<LeafKind, GrowthHabit>> = {
  // Japanese maple: fine zigzag shoots in opposite pairs, spreading in flat, layered sprays.
  momiji: { spacing: 0.17, zigzag: 0.15, wander: 0.1, forkAngle: 0.82, opposite: true },
  // Ginkgo: straighter, stiffer alternate shoots set with short spurs that carry leaf clusters.
  ginkgo: { spacing: 0.18, zigzag: 0.05, wander: 0.08, forkAngle: 0.92, opposite: false },
};

/** Grows the limbs into one skeleton. The same specs always give the same branches. */
export function growBranches(specs: readonly LimbSpec[]): BranchSkeleton {
  const skeleton: BranchSkeleton = { nodes: [], shoots: [], leaves: [] };
  specs.forEach((spec, limb) => growLimb(skeleton, spec, limb));
  return skeleton;
}

function growLimb(out: BranchSkeleton, spec: LimbSpec, limb: number): void {
  const rand = createRng(spec.seed);
  const spread = (amount: number) => (rand() * 2 - 1) * amount;
  const habit = HABITS[spec.kind];
  const { pairChance, twigChance, leafDensity } = POND_CONFIG.foliage.branches;

  const root: BranchNode = {
    parent: -1,
    shoot: out.shoots.length,
    dx: 0,
    dy: 0,
    dz: 0,
    x: spec.x,
    y: spec.y,
    z: spec.z,
    t: 0,
    radius: spec.radius,
  };
  out.nodes.push(root);

  /** Grows a shoot from a node; returns its index. */
  const addShoot = (
    parentNode: number,
    parentShoot: number,
    order: number,
    heading: number,
    pitchStart: number,
    pitchEnd: number,
    length: number,
    radius: number,
    tipRadius: number,
  ): number => {
    const index = out.shoots.length;
    const nodes: number[] = [parentNode];
    const count = Math.max(2, Math.round(length / habit.spacing));
    const step = length / count;
    let a = heading;
    let drift = spread(habit.wander);
    let zig = rand() < 0.5 ? 1 : -1;
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const from = out.nodes[nodes[nodes.length - 1]];
      const dir = a + zig * habit.zigzag * (0.6 + rand() * 0.8);
      zig = -zig;
      a += drift * 0.5;
      drift += spread(habit.wander * 0.5);
      const pitch = pitchStart + (pitchEnd - pitchStart) * t;
      const dx = Math.cos(dir) * Math.cos(pitch) * step;
      const dy = Math.sin(pitch) * step;
      const dz = Math.sin(dir) * Math.cos(pitch) * step;
      nodes.push(out.nodes.length);
      out.nodes.push({
        parent: nodes[nodes.length - 2],
        shoot: index,
        dx,
        dy,
        dz,
        x: from.x + dx,
        y: from.y + dy,
        z: from.z + dz,
        t,
        radius: radius + (tipRadius - radius) * Math.pow(t, 0.8),
      });
    }
    out.shoots.push({ parentNode, parentShoot, limb, order, length, baseRadius: radius, nodes });
    return index;
  };

  const headingAt = (shoot: BranchShoot, i: number): number => {
    const n = out.nodes[shoot.nodes[Math.max(1, i)]];
    return Math.atan2(n.dz, n.dx);
  };

  const addLeaf = (node: number, heading: number, pitch: number): void => {
    out.leaves.push({
      node,
      kind: spec.kind,
      heading: heading + spread(0.2),
      pitch: pitch + spread(0.14),
      roll: spread(0.24),
      scale: spec.kind === 'momiji' ? 0.52 + rand() * 0.28 : 0.46 + rand() * 0.26,
    });
  };

  /** Hangs leaves along a shoot from node `first` on, and a terminal cluster at its tip. */
  const dressShoot = (index: number, first: number, density: number): void => {
    const shoot = out.shoots[index];
    const last = shoot.nodes.length - 1;
    for (let i = Math.max(1, first); i <= last; i++) {
      const node = shoot.nodes[i];
      const h = headingAt(shoot, i);
      if (spec.kind === 'momiji') {
        if (i === last) {
          addLeaf(node, h + 0.12, -0.3);
          addLeaf(node, h + (rand() < 0.5 ? 0.95 : -0.95), -0.22);
        } else if (rand() < density) {
          addLeaf(node, h + (rand() < 0.5 ? 1.1 : -1.1), -0.24);
        }
      } else if (i === last || rand() < density) {
        // A spur: a small cluster of two or three fans.
        const fans = 2 + Math.floor(rand() * 2);
        const middle = i === last ? h : h + (rand() < 0.5 ? 1.2 : -1.2);
        for (let k = 0; k < fans; k++) {
          addLeaf(node, middle + (k - (fans - 1) / 2) * 1.05, -0.2 - rand() * 0.25);
        }
      }
    }
  };

  // The limb rises slightly from the tree, then arches over under its own weight.
  const limbShoot = addShoot(
    out.nodes.length - 1, -1, 0, spec.heading, 0.12, -0.3, spec.length, spec.radius, 0.0085,
  );
  const limbNodes = out.shoots[limbShoot].nodes;
  const lastLimbNode = limbNodes.length - 1;
  const firstFork = Math.ceil((spec.bareLength / spec.length) * lastLimbNode);
  let side = rand() < 0.5 ? 1 : -1;

  // A few side shoots spread along the visible part, with open water between them.
  const forks = Math.min(spec.sideShoots, lastLimbNode - firstFork);
  for (let f = 0; f < forks; f++) {
    const along = (f + 0.25 + rand() * 0.5) / forks;
    const i = Math.min(
      lastLimbNode - 1,
      firstFork + Math.floor(along * (lastLimbNode - firstFork)),
    );
    const limbHeading = headingAt(out.shoots[limbShoot], i);
    // Longest side shoots a third of the way out, short ones toward the tip.
    const envelope = 0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, 0.25 + along * 0.85));
    const pair = habit.opposite && rand() < pairChance;
    for (let k = 0; k < (pair ? 2 : 1); k++) {
      const length = spec.length * (0.35 - 0.17 * along) * envelope * (0.65 + rand() * 0.6);
      const heading = limbHeading + side * (habit.forkAngle + spread(0.16)) * (1 - 0.25 * along);
      side = -side;
      const base = out.nodes[limbNodes[i]].radius;
      const shoot = addShoot(
        limbNodes[i], limbShoot, 1, heading, 0.1 + spread(0.16), -0.36 + spread(0.1),
        length, base * 0.62, 0.0065,
      );
      const nodes = out.shoots[shoot].nodes;
      const last = nodes.length - 1;

      // Twigs on the longer side shoots.
      let twigSide = rand() < 0.5 ? 1 : -1;
      for (let j = 1; j < last; j++) {
        if (length < 0.42 || rand() > twigChance) continue;
        const twigLength = Math.max(0.2, (length - (j / last) * length) * (0.5 + rand() * 0.25));
        const twig = addShoot(
          nodes[j], shoot, 2,
          headingAt(out.shoots[shoot], j) + twigSide * (habit.forkAngle + spread(0.2)),
          spread(0.15), -0.35 + spread(0.12),
          twigLength, out.nodes[nodes[j]].radius * 0.7, 0.0055,
        );
        twigSide = -twigSide;
        dressShoot(twig, 1, leafDensity);
      }
      dressShoot(shoot, 2, leafDensity);
    }
  }
  dressShoot(limbShoot, firstFork + 1, leafDensity * 0.6);
}
