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
  private readonly drops: { x: number; y: number; speed: number; radius: number }[] = Array.from(
    { length: MAX_FALLING },
    () => ({ x: 0, y: 0, speed: 0, radius: 0 }),
  );
  private readonly shafts = new THREE.InstancedBufferGeometry();
  private readonly root = instanced(MAX_ICICLES, 4);
  private readonly grown = instanced(MAX_ICICLES, 3);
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
      });
      x += least + (most - least) * (old ? 0.35 + 0.65 * rng() : rng());
    }
    this.layOutSheet(width, size);
  }

  /** The sheet hangs lower where water ran together: at the icicles, and here and there between them. */
  private layOutSheet(width: number, size: number): void {
    const step = SHEET_STEP * size;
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
      let deep = ICE.sheet * (1 + ICE.sheetWaves * uneven);
      for (const icicle of this.icicles) {
        const off = (x / size - icicle.x) / (1.6 + icicle.root);
        deep += icicle.root * 1.1 * Math.exp(-off * off);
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
    }
    for (const drop of this.drops) drop.radius = 0;
  }

  /** `cold`: 0 a mild, sunny noon .. 1 a blizzard or a frosty night. */
  public step(dt: number, cold: number): void {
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
      } else {
        icicle.length = Math.max(icicle.length - 0.03 * dt, goal);
      }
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
    const out = presence * presence * (3 - 2 * presence);
    let count = 0;
    this.beads.instanceCount = 0;
    for (const icicle of this.icicles) {
      const share = clamp(icicle.length / icicle.full, 0, 1);
      // It gets thicker as it grows.
      const half = icicle.root * (0.55 + 0.45 * share);
      root[count * 4] = icicle.x * size;
      root[count * 4 + 1] = Math.max(icicle.length * out, 0.2) * size;
      root[count * 4 + 2] = half * size;
      root[count * 4 + 3] = ICE.tip * size;
      grown[count * 3] = icicle.lean;
      grown[count * 3 + 1] = icicle.mark;
      grown[count * 3 + 2] = size;
      count++;
      if (out < 0.99) continue;
      if (icicle.bead > 1) {
        const at = icicle.bead / icicle.length;
        const wide = lerp(half, ICE.tip, at ** 0.8);
        const r = icicle.beadRadius;
        this.writeDrop(this.tipX(icicle, at), icicle.bead, wide * 0.72 + r * 0.42, r * 1.2, r * 2.2, 1.05);
      }
      if (icicle.drop > 0.02) {
        const r = Math.cbrt(icicle.drop / SPHERE);
        // The heavier it is, the lower it hangs, on a neck of water.
        this.writeDrop(this.tipX(icicle, 1), icicle.length + r * 0.55, r * 0.96, r, r * 1.7 + ICE.tip, 0.82);
      }
    }
    this.shafts.instanceCount = count;
    this.root.needsUpdate = this.grown.needsUpdate = true;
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
