import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { LooseSnow, type BrushHost, type Plough } from './LooseSnow';
import { SnowField } from './SnowField';
import { SNOW_FRAGMENT, SNOW_VERTEX } from './winterPaneShaders';

const SNOW = POND_CONFIG.glass.winter.snow;

/** Cells of the mesh (mm on a phone). */
const CELL = 1.7;
/** mm beyond the outline that the mesh still covers: flakes stuck to the glass, and lumps of the outline. */
const MARGIN = SNOW.stuckReach + (SNOW.lumps + SNOW.crumbs) * 0.8;

const { slide: SLIDE, brush: BRUSH } = SNOW;

const { lerp, clamp, smoothstep } = THREE.MathUtils;

/** What a piece of snow does on its way down (mm on the pane). */
export interface SnowHost {
  torn(x: number, top: number, bottom: number): void;
  landed(x: number, y: number, size: number): void;
}

/**
 * Snow that the wind has packed against the window from outside: a drift on the sill, deepest in the
 * corners, thinner up the sides, and a lintel under the upper frame, from which the icicles hang.
 *
 * Each point of the mesh knows how deep (mm) it lies inside the outline the snow has when it is as
 * deep as can be; the outline draws back by `uRetreat` where there is less. So snow piles up and
 * settles without a new mesh.
 *
 * A finger brushes it off: `field` remembers where, and `loose` is the snow on its way down.
 */
export class WindowSnow {
  public readonly mesh: THREE.Mesh;
  /** 0 none .. 1 after a while of heavy snow, a little more in a blizzard. */
  public depth: number = SNOW.start;

  /** The piece that slides down: drawn before the rest, so that it vanishes behind the drift on the sill. */
  public readonly slab: THREE.Mesh;
  /** The same piece once it moves: it touches the glass, so the fog does not blur it (drawn over the finished pane). */
  public readonly over: THREE.Mesh;
  private readonly field = new SnowField();
  public readonly loose: LooseSnow;

  private outline: (x: number, y: number) => number = () => -Infinity;
  private size = 1;
  private width = 1;
  private height = 1;
  private lee = 1;
  /** Where a piece has broken off on the left and on the right (mm on a phone: top, bottom), how far it has healed (0..1), and how far the piece sags. */
  private readonly breaks = [new THREE.Vector4(0, 0, 1, 0), new THREE.Vector4(0, 0, 1, 0)];
  /** The piece itself: top, bottom, side (0, 1; -1: none) and how far it has slid. */
  private readonly piece = new THREE.Vector4(0, 0, -1, 0);
  private pieceSpeed = 0;
  private pieceAge = 0;
  private hasLanded = false;
  private slideIn: number = SLIDE.firstSec;
  private readonly rng = createRng(4409);
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private readonly slabMaterial: THREE.ShaderMaterial;
  private readonly overMaterial: THREE.ShaderMaterial;
  private readonly sill = new THREE.Vector2();
  private readonly uOver = { value: 0 };
  private readonly uBrushed = { value: 0 };
  private readonly wornSize = new THREE.Vector2(1, 1);

  constructor(shared: Record<string, THREE.IUniform>) {
    const uniforms = {
      ...shared,
      uRetreat: { value: 0 },
      uBreaks: { value: this.breaks },
      uPiece: { value: this.piece },
      uSill: { value: this.sill },
      uOver: this.uOver,
      uWorn: { value: this.field.texture },
      uWornSize: { value: this.wornSize },
      uBrushed: this.uBrushed,
    };
    this.field.gaps = this.breaks;
    this.loose = new LooseSnow(uniforms, this.field);
    const material = (defines: Record<string, string>): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({
        vertexShader: SNOW_VERTEX,
        fragmentShader: SNOW_FRAGMENT,
        defines,
        uniforms,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        // In the picture's alpha it leaves a mark where it lies: there the fog has nothing to blur.
        ...('OVER' in defines
          ? {}
          : {
              blending: THREE.CustomBlending,
              blendSrc: THREE.SrcAlphaFactor,
              blendDst: THREE.OneMinusSrcAlphaFactor,
              blendSrcAlpha: THREE.ZeroFactor,
              blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
            }),
      });
    this.material = material({});
    this.slabMaterial = material({ PIECE: '' });
    this.overMaterial = material({ PIECE: '', OVER: '' });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.slab = new THREE.Mesh(this.geometry, this.slabMaterial);
    this.over = new THREE.Mesh(this.geometry, this.overMaterial);
    for (const mesh of [this.mesh, this.slab, this.over]) mesh.frustumCulled = false;
  }

  /** `size`: how much larger than a phone the pane is; `lee`: the side the wind blows to (-1 left, 1 right). */
  public resize(width: number, height: number, size: number, lee: number): void {
    const w = width / size;
    const h = height / size;
    const depthAt = (this.outline = outlineOf(w, h, lee));
    this.size = size;
    this.width = w;
    this.height = h;
    this.lee = lee;
    this.mend();
    this.field.resize(w, h, depthAt);
    this.wornSize.set(this.field.cols, this.field.rows).multiplyScalar(this.field.cell);
    this.loose.resize(w, h);
    const cols = Math.ceil(w / CELL);
    const rows = Math.ceil(h / CELL);
    const at = new Int32Array((cols + 1) * (rows + 1)).fill(-1);
    const deep = Float32Array.from({ length: at.length }, (_, i) =>
      depthAt(((i % (cols + 1)) / cols) * w, (Math.floor(i / (cols + 1)) / rows) * h),
    );
    const place: number[] = [];
    const depth: number[] = [];
    const index: number[] = [];
    const vertex = (col: number, row: number): number => {
      const i = row * (cols + 1) + col;
      if (at[i] < 0) {
        const x = (col / cols) * w;
        const y = (row / rows) * h;
        const e = 0.4;
        at[i] = place.length / 3;
        place.push(x * size, y * size, 0);
        depth.push(
          deep[i] * size,
          (depthAt(x + e, y) - depthAt(x - e, y)) / (2 * e),
          (depthAt(x, y + e) - depthAt(x, y - e)) / (2 * e),
        );
      }
      return at[i];
    };
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = row * (cols + 1) + col;
        if (Math.max(deep[i], deep[i + 1], deep[i + cols + 1], deep[i + cols + 2]) < -MARGIN) continue;
        const a = vertex(col, row);
        const b = vertex(col + 1, row);
        const c = vertex(col, row + 1);
        const d = vertex(col + 1, row + 1);
        index.push(a, b, c, c, b, d);
      }
    }
    this.geometry.dispose();
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(place, 3));
    this.geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(depth, 3));
    this.geometry.setIndex(index);
  }

  /** How much snow lies on the glass at a point (mm) in dry weather: 0 none .. 1 a thick drift. */
  public coverAt(x: number, y: number): number {
    const deep = this.outline(x / this.size, y / this.size) - (1 - SNOW.settled) * SNOW.retreat;
    return smoothstep(deep, -1.5, 3);
  }

  /** The same, as fingers have left it. */
  public liesAt(x: number, y: number): boolean {
    return this.field.touched ? this.field.near(x / this.size, y / this.size) > -1 : this.coverAt(x, y) > 0.15;
  }

  /** Would a finger that comes down here (mm) be in the snow, or right beside it? */
  public isUnder(x: number, y: number, beside: number): boolean {
    const px = x / this.size;
    const py = y / this.size;
    this.field.back = this.back;
    for (let k = 0; k < 8; k++) {
      if (this.field.near(px + Math.cos(k * 0.7854) * beside, py + Math.sin(k * 0.7854) * beside) > 0) return true;
    }
    return this.field.near(px, py) > 0;
  }

  /**
   * Fingers slide over the window (`tips`, in mm on a phone), and what they have brushed off so far
   * goes on falling. `mild`: 0 hard frost .. 1 a sunny noon; `wind`: across the pane (mm/s).
   */
  public brush(dt: number, tips: readonly Plough[], radius: number, snowStrength: number, mild: number, wind: number, host: BrushHost): void {
    const { field } = this;
    field.back = this.back;
    this.loose.step(dt, tips, radius, wind, mild, host);
    const [dry, snowing, blizzard] = BRUSH.gathers;
    const gathers = snowStrength < 0.7 ? lerp(dry, snowing, snowStrength / 0.7) : lerp(snowing, blizzard, (snowStrength - 0.7) / 0.3);
    field.step(dt, gathers, lerp(BRUSH.smearSec[1], BRUSH.smearSec[0], mild), this.rng, (x, y, amount) => host.melted(x, y, 0.02 + 0.1 * amount));
  }

  /** How far the snow lies back from its outline (mm). */
  private get back(): number {
    return (1 - this.depth) * SNOW.retreat;
  }

  /** Winter begins. */
  public begin(): void {
    this.depth = SNOW.start;
    this.field.clear();
    this.loose.clear();
    this.slideIn = SLIDE.firstSec;
    this.mend();
  }

  private mend(): void {
    for (const gap of this.breaks) gap.set(0, 0, 1, 0);
    this.piece.set(0, 0, -1, 0);
  }

  /** Where the drift on the sill begins (mm on a phone, from the top). */
  public sillAt(x: number): number {
    let y = this.height;
    while (y > this.height * 0.5 && this.deepAt(x, y) > 0) y -= 0.5;
    return y;
  }

  /** How deep the snow lies on one side of the frame (mm on a phone). */
  private sideAt(side: number, y: number): number {
    return this.deepAt(side === 0 ? 0 : this.width, y);
  }

  private deepAt(x: number, y: number): number {
    this.field.back = this.back;
    return this.field.touched ? this.field.depthAt(x, y) : this.outline(x, y) - this.back;
  }

  /**
   * In the sun the snow on the sides lets go of the glass, a piece at a time: it creeps, tears off
   * and slides down behind the drift on the sill.
   */
  private slide(dt: number, warm: number, host: SnowHost): void {
    for (const gap of this.breaks) gap.z = Math.min(gap.z + dt / SLIDE.healSec, 1);
    const { piece, rng } = this;
    if (piece.z < 0) {
      this.slideIn -= dt * warm;
      if (this.slideIn > 0) return;
      this.slideIn = SLIDE.nextSec * (0.6 + 0.9 * rng());
      // Mostly from the side where the wind has packed more of it.
      let side = rng() < 0.5 + 0.35 * Math.abs(this.lee) ? (this.lee > 0 ? 1 : 0) : this.lee > 0 ? 0 : 1;
      if (this.breaks[side].z < 0.9) side = 1 - side;
      if (this.breaks[side].z < 0.9) return;
      const [min, max] = SLIDE.length;
      const long = Math.min(min + (max - min) * rng(), this.height * 0.34);
      // Where a lot of it hangs, and high up rather than low; often the whole corner comes along.
      let top = 0;
      let most = 0;
      for (let k = 0; k < 6; k++) {
        const y = k < 2 ? 2.4 : this.height * (0.04 + 0.4 * rng());
        const deep = (this.sideAt(side, y + long * 0.15) + this.sideAt(side, y + long * 0.5) + this.sideAt(side, y + long * 0.8)) / 3;
        const worth = Math.max(deep, 0) * (1.2 - y / this.height) * (0.6 + 0.8 * rng());
        if (deep > SLIDE.leastDepth && worth > most) {
          most = worth;
          top = y;
        }
      }
      if (most === 0) return;
      piece.set(top, top + long, side, 0);
      this.breaks[side].set(top, top + long, 0, 0);
      // At the frame itself the snow on the side goes over into the drift: there it lies higher.
      const sill = this.sillAt(side === 0 ? SLIDE.wide : this.width - SLIDE.wide);
      this.sill.set(sill - SNOW.corner * 0.8, sill);
      this.pieceSpeed = this.pieceAge = 0;
      this.hasLanded = false;
      return;
    }
    const before = this.pieceAge;
    this.pieceAge += dt;
    if (this.pieceAge < SLIDE.creepSec) {
      // It gives by fits and starts, a little more each time.
      const t = this.pieceAge / SLIDE.creepSec;
      this.breaks[piece.z].w = SLIDE.sag * t * t;
      piece.w = SLIDE.creep * t * t * (0.8 + 0.2 * smoothstep(Math.sin(this.pieceAge * 7), -0.2, 0.9));
      return;
    }
    const x = piece.z === 0 ? 0 : this.width;
    if (before < SLIDE.creepSec) host.torn(x * this.size, piece.x * this.size, piece.y * this.size);
    this.pieceSpeed += (9810 * SLIDE.gravity - this.pieceSpeed * SLIDE.drag) * dt;
    piece.w += this.pieceSpeed * dt;
    for (const gap of this.breaks) if (gap.x === piece.x) gap.z = 0;
    if (!this.hasLanded && piece.y + piece.w > this.sill.y) {
      this.hasLanded = true;
      host.landed(x * this.size, this.sill.y * this.size, (piece.y - piece.x) / SLIDE.length[1]);
    }
    if (piece.x + piece.w > this.height) piece.z = -1;
  }

  /** `warm`: how much the sun melts (0..1). */
  public step(dt: number, snowStrength: number, warm: number, host: SnowHost): void {
    this.slide(dt, warm, host);
    const { settled, blizzard, start, gatherSec, growPerMinute, settlePerMinute } = SNOW;
    const goal = lerp(settled, 1, smoothstep(snowStrength, 0, 0.7)) + (blizzard - 1) * smoothstep(snowStrength, 0.86, 1);
    if (this.depth < settled) this.depth += ((settled - start) / gatherSec) * dt;
    const step = (goal > this.depth ? growPerMinute * (0.4 + 0.6 * snowStrength) : settlePerMinute) * (dt / 60);
    this.depth += clamp(goal - this.depth, -step, step);
  }

  /** `presence`: 0 (no winter) .. 1. */
  public write(presence: number): void {
    this.material.uniforms.uRetreat.value = this.back + (1 - presence) * 30;
    this.uBrushed.value = this.field.touched ? 1 : 0;
    this.field.write();
    this.loose.write(presence);
    this.slab.visible = this.piece.z >= 0;
    this.uOver.value = presence * smoothstep(this.pieceAge, SLIDE.creepSec * 0.6, SLIDE.creepSec);
    this.over.visible = this.slab.visible && this.uOver.value > 0;
  }

  public release(): void {
    this.geometry.dispose();
    this.field.dispose();
    this.loose.release();
  }

  public dispose(): void {
    this.release();
    this.loose.dispose();
    this.material.dispose();
    this.slabMaterial.dispose();
    this.overMaterial.dispose();
  }
}

/** How deep a point (mm) lies in the snow on the frame of a pane of w × h mm: below 0 outside it. */
function outlineOf(w: number, h: number, lee: number): (x: number, y: number) => number {
  const rng = createRng(w > h ? 1553 : 1429);
  const values = Array.from({ length: 256 }, () => rng() * 2 - 1);
  const noise = (at: number, lane: number): number => {
    const i = Math.floor(at);
    const t = at - i;
    const s = t * t * t * (t * (t * 6 - 15) + 10);
    return lerp(values[(i + lane * 61) & 255], values[(i + 1 + lane * 61) & 255], s);
  };
  const drift = (at: number, lane: number): number =>
    1 + SNOW.drift * (0.72 * noise(at / SNOW.driftLength + 20, lane) + 0.28 * noise((at * 2.7) / SNOW.driftLength + 20, lane + 1));
  const share = w > h ? SNOW.wide : 1;
  const right = Math.max(lee, 0) * SNOW.lee;
  const left = Math.max(-lee, 0) * SNOW.lee;
  const corner = (d: number): number => Math.exp(-((Math.max(d, 0) / SNOW.cornerReach) ** 1.35));
  /** The deeper of two, with the corner between them filled up. */
  const join = (a: number, b: number): number => {
    const k = SNOW.fillet;
    const near = Math.max(k - Math.abs(a - b), 0);
    return Math.max(a, b) + (near * near) / (4 * k);
  };
  return (x, y) => {
    const down = clamp(y / h, 0, 1) ** 1.8;
    const sill = share * (SNOW.sill * drift(x, 0) + SNOW.corner * (corner(x) * (1 + 0.1 * left) + corner(w - x) * (1 + 0.1 * right))) - (h - y);
    const side = lerp(SNOW.side[0], SNOW.side[1], down);
    const onLeft = share * (side * drift(y, 2) + left) - x;
    const onRight = share * (side * drift(y, 4) + right) - (w - x);
    const lintel = share * SNOW.lintel * drift(x, 6) - y;
    return join(join(sill, lintel), join(onLeft, onRight));
  };
}
