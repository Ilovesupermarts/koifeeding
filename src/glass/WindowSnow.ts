import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { FreshSnow } from './FreshSnow';
import { LooseSnow, type BrushHost, type Plough } from './LooseSnow';
import { SnowField } from './SnowField';
import { SNOW_FRAGMENT, SNOW_VERTEX } from './winterPaneShaders';

const SNOW = POND_CONFIG.glass.winter.snow;
const { slide: SLIDE, brush: BRUSH, crust: CRUST } = SNOW;

/** Cells of the field in one tile of the mesh: only tiles with snow in them are drawn. */
const TILE = 12;
/** mm beyond the edge of the snow that there may still be something to draw: flakes stuck to the glass, and lumps of the outline. */
const MARGIN = SNOW.stuckReach + (SNOW.lumps + SNOW.crumbs) * 0.8;
/** Seconds between two looks how much more the wind has packed onto the crust. */
const PACKS_SEC = 1.5;

const { lerp, smoothstep } = THREE.MathUtils;

/** What a piece of snow does on its way down (mm on the pane). */
export interface SnowHost {
  torn(x: number, top: number, bottom: number): void;
}

/**
 * Snow that lies on the window from outside: a drift on the sill, shaped by the wind, and a thin,
 * broken crust stuck to the glass along the sides and under the upper frame, from which the icicles
 * hang. `field` holds all of it.
 *
 * While it snows, `fresh` lets the drift rise flake by flake at the pace of real snowfall. In dry
 * weather nothing is added, and nothing ever goes away by itself: a finger brushes it off, and
 * `loose` is the snow on its way down. Pieces of the crust that the sun or their own weight has
 * loosened slide down onto the drift.
 */
export class WindowSnow {
  public readonly mesh: THREE.Mesh;
  public readonly loose: LooseSnow;
  public readonly fresh: FreshSnow;

  private readonly field = new SnowField();
  private size = 1;
  private width = 0;
  private height = 0;
  private lee = 1;
  private slideIn: number = SLIDE.firstSec;
  /** The piece that creeps down right now: side, top, bottom, and seconds until it lets go. */
  private readonly piece = { side: 0, top: 0, bottom: 0, letsGoIn: -1 };
  private packsIn = PACKS_SEC;
  private snowStrength = 0;
  private wind = 0;
  private host: BrushHost | null = null;
  private readonly melted = (x: number, y: number, amount: number): void => this.host?.melted(x, y, 0.02 + 0.1 * amount);
  private readonly rng = createRng(4409);
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private readonly wornSize = new THREE.Vector2(1, 1);
  private tilesAcross = 1;
  private index = new Uint16Array(6);
  private drawn = 0;
  private readonly addTile = (col: number, row: number): void => {
    const { index, tilesAcross } = this;
    const a = row * (tilesAcross + 1) + col;
    const c = a + tilesAcross + 1;
    index[this.drawn++] = a;
    index[this.drawn++] = a + 1;
    index[this.drawn++] = c;
    index[this.drawn++] = c;
    index[this.drawn++] = a + 1;
    index[this.drawn++] = c + 1;
  };
  private readonly smoke = (x: number, y: number): void => this.loose.smoke(x, y, this.wind);

  constructor(shared: Record<string, THREE.IUniform>) {
    const uniforms = {
      ...shared,
      uRetreat: { value: 0 },
      uWorn: { value: this.field.texture },
      uWornSize: { value: this.wornSize },
    };
    this.loose = new LooseSnow(uniforms, this.field);
    this.fresh = new FreshSnow(this.loose.powderMaterial, this.field, lumpsOf(shared.uNoiseTex));
    this.material = new THREE.ShaderMaterial({
      vertexShader: SNOW_VERTEX,
      fragmentShader: SNOW_FRAGMENT,
      uniforms,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      // In the picture's alpha it leaves a mark where it lies: there the fog has nothing to blur.
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
  }

  /**
   * `size`: how much larger than a phone the pane is; `lee`: the side the wind blows to (-1 left,
   * 1 right). `keeps`: it is still the same winter, so the snow stays as it was.
   */
  public resize(width: number, height: number, size: number, lee: number, keeps: boolean): void {
    this.size = size;
    this.width = width / size;
    this.height = height / size;
    this.lee = lee;
    this.piece.letsGoIn = -1;
    const { field } = this;
    field.resize(this.width, this.height, lee, keeps);
    this.wornSize.set(field.cols, field.rows).multiplyScalar(field.cell);
    this.loose.resize(this.width, this.height);
    this.fresh.clear();

    const across = (this.tilesAcross = Math.ceil(field.cols / TILE));
    const down = Math.ceil(field.rows / TILE);
    const place = new Float32Array((across + 1) * (down + 1) * 3);
    for (let i = 0; i < place.length / 3; i++) {
      place[i * 3] = Math.min((i % (across + 1)) * TILE, field.cols) * field.cell * size;
      place[i * 3 + 1] = Math.min(Math.floor(i / (across + 1)) * TILE, field.rows) * field.cell * size;
    }
    this.index = new Uint16Array(across * down * 6);
    this.geometry.dispose();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(place, 3));
    this.geometry.setIndex(new THREE.BufferAttribute(this.index, 1).setUsage(THREE.DynamicDrawUsage));
  }

  /** How much snow lies on the glass at a point (mm): 0 none .. 1 a thick drift. */
  public coverAt(x: number, y: number): number {
    return smoothstep(this.field.depthAt(x / this.size, y / this.size), -1.5, 3);
  }

  /** Does snow lie at a point (mm), or right beside it? */
  public liesAt(x: number, y: number): boolean {
    return this.field.near(x / this.size, y / this.size) > -1;
  }

  /** Would a finger that comes down here (mm) be in the snow, or right beside it? */
  public isUnder(x: number, y: number, beside: number): boolean {
    const px = x / this.size;
    const py = y / this.size;
    for (let k = 0; k < 8; k++) {
      if (this.field.near(px + Math.cos(k * 0.7854) * beside, py + Math.sin(k * 0.7854) * beside) > 0) return true;
    }
    return this.field.near(px, py) > 0;
  }

  /**
   * Fingers slide over the window (`tips`, in mm on a phone), and what they have brushed off so far
   * goes on falling. `mild`: 0 hard frost .. 1 a sunny noon; `wind`: across the pane (mm/s).
   */
  public brush(dt: number, tips: readonly Plough[], radius: number, mild: number, wind: number, host: BrushHost): void {
    this.wind = wind;
    this.host = host;
    this.loose.step(dt, tips, radius, wind, mild, host);
    this.fresh.step(dt, this.snowStrength, wind, this.smoke);
    this.field.step(dt, this.snowStrength > 0.02, lerp(BRUSH.smearSec[1], BRUSH.smearSec[0], mild), this.rng, this.melted);
  }

  /** Winter begins. */
  public begin(): void {
    this.field.begin();
    this.loose.clear();
    this.fresh.clear();
    this.slideIn = SLIDE.firstSec;
    this.piece.letsGoIn = -1;
  }

  /** Where the drift on the sill begins (mm on a phone, from the top). */
  public sillAt(x: number): number {
    return this.height - this.field.driftAt(x);
  }

  /**
   * The crust on the sides lets go of the glass, a piece at a time: where the sun melts it (`warm`),
   * and while it snows once so much has stuck there that it is too heavy (`heavy`; both 0..1).
   */
  private slide(dt: number, warm: number, heavy: number, host: SnowHost): void {
    const { piece, rng } = this;
    if (piece.letsGoIn >= 0) {
      piece.letsGoIn -= dt;
      if (piece.letsGoIn < 0) host.torn(piece.side === 0 ? 0 : this.width * this.size, piece.top * this.size, piece.bottom * this.size);
      return;
    }
    this.slideIn -= dt * (warm + heavy * SLIDE.heavyPace);
    if (this.slideIn > 0) return;
    this.slideIn = SLIDE.nextSec * (0.6 + 0.9 * rng());
    // Mostly from the side where the wind has packed more of it.
    const side = rng() < 0.5 + 0.35 * Math.abs(this.lee) === this.lee > 0 ? 1 : 0;
    const [min, max] = SLIDE.length;
    const long = Math.min(min + (max - min) * rng(), this.height * 0.34);
    const foot = this.sillAt(side === 0 ? 2 : this.width - 2);
    // Where a lot of it hangs.
    let top = 0;
    let most = 0;
    for (let k = 0; k < 7; k++) {
      const y = lerp(2.4, Math.max(foot - long, 3), rng());
      let deep = 0;
      for (let n = 0; n < 5; n++) deep += Math.max(this.field.near(side === 0 ? 0.3 : this.width - 0.3, y + (long * (n + 0.5)) / 5), 0) / 5;
      const worth = deep * (0.6 + 0.8 * rng());
      if (deep < SLIDE.leastDepth || worth < most) continue;
      most = worth;
      top = y;
    }
    if (most === 0) return;
    const bottom = Math.min(top + long, foot - 1);
    if (bottom - top < 8 || !this.loose.comeOff(side, top, bottom, SLIDE.creepSec)) return;
    piece.side = side;
    piece.top = top;
    piece.bottom = bottom;
    piece.letsGoIn = SLIDE.creepSec;
  }

  /** `warm`: how much the sun melts (0..1). */
  public step(dt: number, snowStrength: number, warm: number, host: SnowHost): void {
    this.snowStrength = snowStrength;
    const { field } = this;
    this.packsIn -= dt;
    if (this.packsIn <= 0) {
      const most = CRUST.most * snowStrength - field.packedOn;
      if (most > 0) field.pack(Math.min((CRUST.perMinute / 60) * snowStrength ** 2 * (PACKS_SEC - this.packsIn), most));
      this.packsIn = PACKS_SEC;
    }
    this.slide(dt, warm, snowStrength > 0.05 ? smoothstep(field.packedOn / CRUST.most, SLIDE.heavyShare, 1) : 0, host);
  }

  /** `presence`: 0 (no winter) .. 1. */
  public write(presence: number): void {
    this.material.uniforms.uRetreat.value = (1 - presence) * 34;
    this.drawn = 0;
    if (this.field.write(TILE, MARGIN, this.addTile)) {
      const index = this.geometry.getIndex() as THREE.BufferAttribute;
      index.needsUpdate = true;
      this.geometry.setDrawRange(0, this.drawn);
    }
    this.loose.write(presence);
    this.fresh.write(presence);
  }

  public release(): void {
    this.geometry.dispose();
    this.field.dispose();
    this.loose.release();
    this.fresh.release();
  }

  public dispose(): void {
    this.release();
    this.loose.dispose();
    this.material.dispose();
  }
}

/** The lumps of the outline that the shader draws (mm; `lumps().y` in `PACKED_SNOW_GLSL`: change both together). */
function lumpsOf(noise: THREE.IUniform): (x: number, y: number) => number {
  const { lumps, crumbs } = SNOW;
  const at = (u: number, v: number, channel: number): number => {
    const { data, width } = (noise.value as THREE.DataTexture).image as unknown as { data: Uint8Array; width: number };
    const x = u * width - 0.5;
    const y = v * width - 0.5;
    const col = Math.floor(x);
    const row = Math.floor(y);
    const wrap = width - 1;
    const read = (c: number, r: number): number => data[((r & wrap) * width + (c & wrap)) * 4 + channel];
    const fx = x - col;
    return lerp(lerp(read(col, row), read(col + 1, row), fx), lerp(read(col, row + 1), read(col + 1, row + 1), fx), y - row) / 255 - 0.5;
  };
  return (x, y) => {
    const ax = 0.829 * x - 0.559 * y;
    const ay = 0.559 * x + 0.829 * y;
    const bx = 0.454 * x + 0.891 * y;
    const by = -0.891 * x + 0.454 * y;
    const large = at(ax / 57, ay / 57, 1) * lumps + at(bx / 23 + 0.37, by / 23 + 0.11, 1) * lumps * 0.42;
    return (
      large +
      at(bx / 23 + 0.37, by / 23 + 0.11, 2) * crumbs +
      at(ax / 8.5 + 0.13, ay / 8.5 + 0.71, 1) * crumbs * 0.55 +
      at(ax / 8.5 + 0.13, ay / 8.5 + 0.71, 2) * crumbs * 0.4
    );
  };
}
