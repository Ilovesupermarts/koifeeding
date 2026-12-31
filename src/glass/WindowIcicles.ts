import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { DROP_FRAGMENT, DROP_VERTEX } from './paneShaders';
import { DROP_HEIGHT } from './PaneWater';
import {
  FALLING_FRAGMENT,
  FALLING_VERTEX,
  ICE_SHEET_FRAGMENT,
  ICE_SHEET_VERTEX,
  ICICLE_FRAGMENT,
  ICICLE_VERTEX,
} from './winterPaneShaders';

const ICE = POND_CONFIG.glass.winter.icicles;

const MAX_ICICLES = 48;
/** A bead on its way down and the drop at the tip. */
const DROPS_PER_ICICLE = 2;
const MAX_FALLING = 8;
/** Icicles that have been snapped off and are on their way, or stick in the snow below. */
const MAX_LOOSE = 3;
/** Columns of the ice sheet are this far apart (mm on a phone). */
const SHEET_STEP = 1.3;
/** mm/s², and seconds for which a picture is exposed. */
const GRAVITY = 9810;
const EXPOSURE = 0.012;
const SPHERE = (4 / 3) * Math.PI;

const { lerp, clamp, smoothstep } = THREE.MathUtils;

/** Sizes in mm on a phone: `size` scales them to the pane. */
interface Icicle {
  readonly x: number;
  /** Its length when it has stopped growing. */
  readonly full: number;
  readonly root: number;
  readonly lean: number;
  readonly mark: number;
  length: number;
  /** Way of the bead that runs down it (-1: none), its radius, and seconds until the next. */
  bead: number;
  beadRadius: number;
  beadIn: number;
  /** Water that hangs from its tip (mm³). */
  drop: number;
  /** Half its width at the root and at the tip: both change slowly. */
  girth: number;
  tip: number;
}

/** A piece that has been snapped off (mm on a phone). */
interface Loose {
  active: boolean;
  /** The icicle it was part of, as it was then. */
  x: number;
  lean: number;
  mark: number;
  length: number;
  girth: number;
  tip: number;
  /** Where it broke, from the root down. */
  from: number;
  shiftX: number;
  shiftY: number;
  turn: number;
  speed: number;
  spin: number;
  age: number;
  /** Seconds since it stuck in the snow (-1: it still falls). */
  stuck: number;
}

/** What an icicle does when it is snapped off. */
export interface IceHost {
  /** Where the snow on the sill begins (mm on a phone, from the top). */
  sillAt(x: number): number;
  /** It has landed in it. */
  landed(x: number, y: number, size: number): void;
}

/**
 * Icicles under the upper frame of the window (*tsurara*). They grow as real ones do: melt water
 * runs down them bead by bead, gathers at the tip, and in the cold freezes there, so the icicle gets
 * a little longer each time; in milder air the drop swells and falls. Ice and water on it are drawn
 * into the drop map, where they flow together like drops do.
 */
export class WindowIcicles {
  /** For the drop map. */
  public readonly ice = new THREE.Group();
  /** Drops on their way down, for the picture outside. */
  public readonly falling: THREE.Mesh;

  private icicles: Icicle[] = [];
  private readonly loose: Loose[] = Array.from({ length: MAX_LOOSE }, () => ({
    active: false,
    x: 0,
    lean: 0,
    mark: 0,
    length: 0,
    girth: 0,
    tip: 0,
    from: 0,
    shiftX: 0,
    shiftY: 0,
    turn: 0,
    speed: 0,
    spin: 0,
    age: 0,
    stuck: -1,
  }));
  /** What the loose pieces cover of the pane (mm; left, top, right, bottom): empty if there are none. */
  public readonly looseBox = new THREE.Vector4();
  private readonly drops: { x: number; y: number; speed: number; radius: number }[] = Array.from(
    { length: MAX_FALLING },
    () => ({ x: 0, y: 0, speed: 0, radius: 0 }),
  );
  private readonly shafts = new THREE.InstancedBufferGeometry();
  private readonly root = instanced(MAX_ICICLES + MAX_LOOSE, 4);
  private readonly grown = instanced(MAX_ICICLES + MAX_LOOSE, 3);
  private readonly cut = instanced(MAX_ICICLES + MAX_LOOSE, 4);
  private readonly beads = new THREE.InstancedBufferGeometry();
  private readonly spot = instanced(MAX_ICICLES * DROPS_PER_ICICLE, 4);
  private readonly shape = instanced(MAX_ICICLES * DROPS_PER_ICICLE, 4);
  private readonly lean = instanced(MAX_ICICLES * DROPS_PER_ICICLE, 2);
  private readonly streaks = new THREE.InstancedBufferGeometry();
  private readonly streak = instanced(MAX_FALLING, 4);
  private readonly sheet = new THREE.BufferGeometry();
  private readonly materials: THREE.ShaderMaterial[];
  private readonly rng = createRng(6067);
  private size = 1;
  private height = 1;

  /** @param shared `uPane`, `uNoiseTex`, `uView` and `uAmbient` of the window. */
  constructor(shared: Record<string, THREE.IUniform>) {
    const corners = new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3);
    for (const geometry of [this.shafts, this.beads, this.streaks]) {
      geometry.setAttribute('position', corners);
      geometry.setIndex([0, 1, 2, 2, 1, 3]);
      geometry.instanceCount = 0;
    }
    this.shafts.setAttribute('aRoot', this.root);
    this.shafts.setAttribute('aGrown', this.grown);
    this.shafts.setAttribute('aCut', this.cut);
    this.beads.setAttribute('aSpot', this.spot);
    this.beads.setAttribute('aShape', this.shape);
    this.beads.setAttribute('aLean', this.lean);
    this.streaks.setAttribute('aDrop', this.streak);

    const adding = (vertexShader: string, fragmentShader: string, defines = {}): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        defines,
        uniforms: shared,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        transparent: true,
      });
    const sheet = adding(ICE_SHEET_VERTEX, ICE_SHEET_FRAGMENT);
    const shafts = adding(ICICLE_VERTEX, ICICLE_FRAGMENT);
    const beads = adding(DROP_VERTEX, DROP_FRAGMENT, { ON_ICE: '' });
    const streaks = new THREE.ShaderMaterial({
      vertexShader: FALLING_VERTEX,
      fragmentShader: FALLING_FRAGMENT,
      uniforms: shared,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.materials = [sheet, shafts, beads, streaks];
    this.ice.add(new THREE.Mesh(this.sheet, sheet), new THREE.Mesh(this.shafts, shafts), new THREE.Mesh(this.beads, beads));
    this.falling = new THREE.Mesh(this.streaks, streaks);
    for (const mesh of [...this.ice.children, this.falling]) mesh.frustumCulled = false;
  }

  /** Lowest point (mm) that ice or water on it can reach. */
  public get reach(): number {
    let most = 0;
    for (const { full } of this.icicles) most = Math.max(most, full);
    return (most + 4) * this.size;
  }

  /** Hangs new icicles from a frame of this size (mm); `size`: how much larger than a phone's it is. */
  public resize(width: number, height: number, size: number): void {
    const share = this.icicles.length > 0 ? this.icicles[0].length / this.icicles[0].full : -1;
    this.size = size;
    this.height = height;
    const rng = createRng(width > height ? 311 : 173);
    const wide = width / size;
    const [most, least] = ICE.spacing;
    const longest = ICE.longest[width > height ? 1 : 0];
    this.icicles = [];
    for (const piece of this.loose) piece.active = false;
    let x = -1 + rng() * 3;
    for (let n = 0; x < wide + 1 && n < MAX_ICICLES; n++) {
      // In every group of three or four one that has been there longest, small ones beside it.
      const old = n % 4 === 1 || rng() < 0.16;
      const grown = old ? 0.72 + 0.28 * rng() : 0.08 + 0.46 * rng() ** 1.3;
      const full = ICE.shortest + (longest - ICE.shortest) * grown;
      const [min, max] = ICE.start;
      this.icicles.push({
        x,
        full,
        root: lerp(ICE.root[0], ICE.root[1], grown * (0.8 + 0.4 * rng())),
        lean: (rng() - 0.5) * 0.035,
        mark: rng(),
        length: full * (share >= 0 ? share : min + (max - min) * rng()),
        bead: -1,
        beadRadius: 0,
        beadIn: rng() * ICE.beadEvery[1] * 1.6,
        drop: 0,
        girth: 0,
        tip: ICE.tip,
      });
      this.settle(this.icicles[n]);
      x += least + (most - least) * (old ? 0.35 + 0.65 * rng() : rng());
    }
    this.layOutSheet(width, size);
  }

  /** How thick it is at its length: the longer, the thicker. */
  private girthOf({ root, length, full }: Icicle): number {
    return root * (0.55 + 0.45 * clamp(length / full, 0, 1));
  }

  private settle(icicle: Icicle): void {
    icicle.girth = this.girthOf(icicle);
    icicle.tip = ICE.tip;
  }

  /**
   * Snaps off the icicle that a fingertip touches (mm on the pane). Tells where it broke, and how long
   * the piece is (0..1 of the longest there can be); null if there is none in reach.
   */
  public breakAt(x: number, y: number): { x: number; y: number; size: number } | null {
    const { size } = this;
    const px = x / size;
    const py = y / size;
    let hit: Icicle | null = null;
    let nearest = Infinity;
    for (const icicle of this.icicles) {
      if (icicle.length < ICE.snaps || py < 1.5 || py > icicle.length + ICE.touch) continue;
      const share = clamp(py / icicle.length, 0, 1);
      const off = Math.abs(px - this.tipX(icicle, share)) - lerp(icicle.girth, icicle.tip, share ** 0.8);
      if (off < ICE.touch && off < nearest) {
        nearest = off;
        hit = icicle;
      }
    }
    const piece = this.loose.find((p) => !p.active) ?? this.loose.find((p) => p.stuck > 0);
    if (!hit || !piece) return null;
    // Ice breaks where it is held: near the root.
    const from = Math.max(hit.length * (0.14 + 0.2 * this.rng()), 2);
    const { length, girth, tip, lean, mark } = hit;
    Object.assign(piece, { active: true, x: hit.x, lean, mark, length, girth, tip, from });
    piece.shiftX = piece.shiftY = piece.turn = piece.speed = piece.age = 0;
    piece.stuck = -1;
    piece.spin = (px < this.tipX(hit, 0.5) ? 1 : -1) * (0.4 + 0.9 * this.rng());
    const at = { x: this.tipX(hit, from / length) * size, y: from * size, size: length / ICE.longest[0] };
    // The stump is as wide as it was there; new ice draws it out to a point again.
    hit.tip = lerp(girth, tip, (from / length) ** 0.8);
    hit.length = from;
    hit.drop = 0;
    hit.bead = -1;
    return at;
  }

  private fall(dt: number, host: IceHost): void {
    const bottom = this.height / this.size;
    for (const piece of this.loose) {
      if (!piece.active) continue;
      piece.age += dt;
      if (piece.stuck >= 0) {
        // The snow gives way under it, little by little.
        piece.stuck += dt;
        piece.shiftY += ICE.sinks * smoothstep(piece.stuck, 2, 6) * dt;
        piece.turn += piece.spin * 0.004 * dt;
        if (piece.shiftY + piece.from > bottom + 1) piece.active = false;
        continue;
      }
      if (piece.age < ICE.cracks) {
        piece.turn = piece.spin * 0.05 * (piece.age / ICE.cracks);
        continue;
      }
      piece.speed += GRAVITY * ICE.slides * dt;
      piece.shiftY += piece.speed * dt;
      piece.shiftX -= piece.spin * 9 * dt;
      piece.turn += piece.spin * dt;
      const tipX = piece.x + piece.shiftX - Math.sin(piece.turn) * (piece.length - piece.from) * 0.5;
      const sill = host.sillAt(tipX) + ICE.sticks;
      const past = piece.shiftY + piece.length - sill;
      if (past < 0) continue;
      piece.shiftY -= past;
      piece.stuck = 0;
      host.landed(tipX * this.size, sill * this.size, piece.length / ICE.longest[0]);
    }
  }

  /** The sheet hangs lower where water ran together: at the icicles, and here and there between them. */
  private layOutSheet(width: number, size: number): void {
    const step = SHEET_STEP * size;
    const thick = ICE.sheet * (width > this.height ? ICE.sheetOnWide : 1);
    const count = Math.ceil((width + 4 * step) / step);
    const place = new Float32Array((count + 1) * 6);
    const depth = new Float32Array((count + 1) * 2);
    const index: number[] = [];
    const rng = createRng(709);
    const lumps = Array.from({ length: 64 }, () => rng());
    const noise = (at: number): number => {
      const i = Math.floor(at);
      const t = at - i;
      const s = t * t * (3 - 2 * t);
      return lerp(lumps[i & 63], lumps[(i + 1) & 63], s);
    };
    for (let k = 0; k <= count; k++) {
      const x = (k - 2) * step;
      const mm = x / size + 100;
      const uneven = (noise(mm / 11) - 0.5) * 1.3 + (noise(mm / 4.1 + 17) - 0.5) * 0.7;
      let deep = thick * (1 + ICE.sheetWaves * uneven);
      for (const icicle of this.icicles) {
        const off = (x / size - icicle.x) / (1.6 + icicle.root);
        deep += icicle.root * 1.1 * Math.exp(-Math.abs(off) * 1.3);
      }
      depth[k * 2] = depth[k * 2 + 1] = deep * size;
      place.set([x, -2 * size, 0, x, deep * size * 1.5, 0], k * 6);
      if (k > 0) index.push(k * 2 - 2, k * 2, k * 2 - 1, k * 2 - 1, k * 2, k * 2 + 1);
    }
    this.sheet.dispose();
    this.sheet.setAttribute('position', new THREE.BufferAttribute(place, 3));
    this.sheet.setAttribute('aDepth', new THREE.BufferAttribute(depth, 1));
    this.sheet.setIndex(index);
  }

  /** Winter begins: they have only just started to grow. */
  public begin(): void {
    const [min, max] = ICE.start;
    for (const icicle of this.icicles) {
      icicle.length = icicle.full * (min + (max - min) * this.rng());
      icicle.bead = -1;
      icicle.drop = 0;
      this.settle(icicle);
    }
    for (const drop of this.drops) drop.radius = 0;
    for (const piece of this.loose) piece.active = false;
  }

  /** `cold`: 0 a mild, sunny noon .. 1 a blizzard or a frosty night. */
  public step(dt: number, cold: number, host: IceHost): void {
    this.fall(dt, host);
    const fallsAt = SPHERE * ICE.drop ** 3;
    for (const icicle of this.icicles) {
      // Water comes down the icicle, bead by bead.
      if (icicle.bead >= 0) {
        // Slower in the rings, and as it gets thinner.
        const ring = 0.75 + 0.45 * Math.sin(icicle.bead * 2.7 + icicle.mark * 40);
        icicle.bead += ICE.beadSpeed * ring * dt;
        if (icicle.bead >= icicle.length) {
          icicle.bead = -1;
          icicle.drop += ICE.beadWater;
        }
      } else {
        icicle.beadIn -= dt;
        if (icicle.beadIn <= 0) {
          icicle.beadIn = lerp(ICE.beadEvery[1], ICE.beadEvery[0], cold) * (0.55 + 0.9 * this.rng());
          icicle.bead = 0;
          icicle.beadRadius = lerp(ICE.bead[0], ICE.bead[1], this.rng());
        }
      }

      const goal = icicle.full * lerp(ICE.thaw, 1, smoothstep(cold, 0.1, 0.5));
      const missing = 1 - icicle.length / goal;
      if (missing > 0) {
        // What hangs there freezes onto the tip. The longer the icicle, the less water gets that far.
        const frozen = Math.min(ICE.freeze * (0.35 + 0.65 * cold) * Math.min(missing * 2.2 + 0.05, 1) * dt, icicle.drop);
        icicle.drop -= frozen;
        icicle.length += frozen * ICE.growth;
        icicle.tip = lerp(ICE.tip, icicle.tip, Math.exp(-frozen * ICE.growth * 0.9));
      } else {
        icicle.length = Math.max(icicle.length - 0.03 * dt, goal);
      }
      icicle.girth += (this.girthOf(icicle) - icicle.girth) * (1 - Math.exp(-dt / 45));
      if (icicle.drop > fallsAt) {
        this.letFall(icicle);
        icicle.drop *= 0.12;
      }
    }
    for (const drop of this.drops) {
      if (drop.radius === 0) continue;
      drop.y += (drop.speed + 0.5 * GRAVITY * dt) * dt;
      drop.speed += GRAVITY * dt;
      if (drop.y > this.height + drop.speed * EXPOSURE) drop.radius = 0;
    }
  }

  private letFall(icicle: Icicle): void {
    const drop = this.drops.find((d) => d.radius === 0);
    if (!drop) return;
    drop.radius = Math.cbrt(icicle.drop / SPHERE) * this.size;
    drop.x = this.tipX(icicle, 1) * this.size;
    drop.y = (icicle.length + ICE.drop) * this.size;
    drop.speed = 0;
  }

  /** Middle of an icicle (mm on a phone) at a share of its length: as `ICICLE_FRAGMENT` bends it. */
  private tipX(icicle: Icicle, share: number): number {
    const down = icicle.length * share;
    const mark = icicle.mark * 40;
    return icicle.x + icicle.lean * down + (Math.sin(down * 0.36 + mark) - Math.sin(mark)) * 0.16 * share;
  }

  /** Writes what is there now; `presence`: 0 (no winter) .. 1. */
  public write(presence: number): void {
    const { size } = this;
    const root = this.root.array as Float32Array;
    const grown = this.grown.array as Float32Array;
    const cut = this.cut.array as Float32Array;
    const out = presence * presence * (3 - 2 * presence);
    let count = 0;
    this.beads.instanceCount = 0;
    for (const icicle of this.icicles) {
      const half = icicle.girth;
      root[count * 4] = icicle.x * size;
      root[count * 4 + 1] = Math.max(icicle.length * out, 0.2) * size;
      root[count * 4 + 2] = half * size;
      root[count * 4 + 3] = icicle.tip * size;
      cut.fill(0, count * 4, count * 4 + 4);
      grown[count * 3] = icicle.lean;
      grown[count * 3 + 1] = icicle.mark;
      grown[count * 3 + 2] = size;
      count++;
      if (out < 0.99) continue;
      if (icicle.bead > 1) {
        const at = icicle.bead / icicle.length;
        const wide = lerp(half, icicle.tip, at ** 0.8);
        const r = icicle.beadRadius;
        this.writeDrop(this.tipX(icicle, at), icicle.bead, wide * 0.72 + r * 0.42, r * 1.2, r * 2.2, 1.05);
      }
      if (icicle.drop > 0.02) {
        const r = Math.cbrt(icicle.drop / SPHERE);
        // It wets the tip and hangs from all of its width: hardly wider than the ice, and longer the heavier it is.
        const wide = lerp(icicle.tip * 1.06, r * 0.9, smoothstep(r, icicle.tip, ICE.drop * 1.25));
        this.writeDrop(this.tipX(icicle, 1), icicle.length + r * 0.35, wide, r * 1.12, r * 3 + ICE.tip, 0.8);
      }
    }
    const box = this.looseBox.set(Infinity, Infinity, -Infinity, -Infinity);
    for (const piece of this.loose) {
      if (!piece.active || out < 0.99) continue;
      const { x, length, girth, from, shiftX, shiftY } = piece;
      root.set([x * size, length * size, girth * size, piece.tip * size], count * 4);
      grown.set([piece.lean, piece.mark, size], count * 3);
      cut.set([from * size, shiftX * size, shiftY * size, piece.turn], count * 4);
      count++;
      const reach = (length - from) / 2 + 2;
      const middle = (length + from) / 2 + shiftY;
      box.x = Math.min(box.x, (x + shiftX - reach) * size);
      box.y = Math.min(box.y, (middle - reach) * size);
      box.z = Math.max(box.z, (x + shiftX + reach) * size);
      box.w = Math.max(box.w, (middle + reach) * size);
    }
    if (box.z < box.x) box.set(0, 0, 0, 0);
    this.shafts.instanceCount = count;
    this.root.needsUpdate = this.grown.needsUpdate = this.cut.needsUpdate = true;
    this.spot.needsUpdate = this.shape.needsUpdate = true;

    const streak = this.streak.array as Float32Array;
    let falling = 0;
    for (const { x, y, speed, radius } of this.drops) {
      if (radius === 0) continue;
      streak[falling * 4] = x;
      streak[falling * 4 + 1] = y;
      streak[falling * 4 + 2] = radius;
      streak[falling * 4 + 3] = (speed * EXPOSURE) / 2;
      falling++;
    }
    this.streaks.instanceCount = falling;
    this.falling.visible = falling > 0;
    if (falling > 0) this.streak.needsUpdate = true;
  }

  /** Water on the ice (mm on a phone): its middle, half its width, how far it reaches down and up, how thick it is. */
  private writeDrop(x: number, y: number, half: number, down: number, up: number, round: number): void {
    const { size } = this;
    const at = this.beads.instanceCount++ * 4;
    const spot = this.spot.array as Float32Array;
    const shape = this.shape.array as Float32Array;
    spot[at] = x * size;
    spot[at + 1] = y * size;
    spot[at + 2] = 0;
    spot[at + 3] = 1;
    shape[at] = down * size;
    shape[at + 1] = up * size;
    shape[at + 2] = half * size;
    // As thick as it is wide, not flat like a drop on glass.
    shape[at + 3] = round / DROP_HEIGHT;
  }

  /** Takes its buffers off the GPU (sent again when next drawn). */
  public release(): void {
    for (const geometry of [this.shafts, this.beads, this.streaks, this.sheet]) geometry.dispose();
  }

  public dispose(): void {
    this.release();
    for (const material of this.materials) material.dispose();
  }
}

function instanced(count: number, size: number): THREE.InstancedBufferAttribute {
  return new THREE.InstancedBufferAttribute(new Float32Array(count * size), size).setUsage(THREE.DynamicDrawUsage);
}
