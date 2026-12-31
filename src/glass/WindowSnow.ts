import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { SNOW_FRAGMENT, SNOW_VERTEX } from './winterPaneShaders';

const SNOW = POND_CONFIG.glass.winter.snow;

/** Cells of the mesh (mm on a phone). */
const CELL = 1.7;
/** mm beyond the outline that the mesh still covers: flakes stuck to the glass, and lumps of the outline. */
const MARGIN = SNOW.stuckReach + (SNOW.lumps + SNOW.crumbs) * 0.8;

const { lerp, clamp, smoothstep } = THREE.MathUtils;

/**
 * Snow that the wind has packed against the window from outside: a drift on the sill, deepest in the
 * corners, thinner up the sides, and a lintel under the upper frame, from which the icicles hang.
 *
 * Each point of the mesh knows how deep (mm) it lies inside the outline the snow has when it is as
 * deep as can be; the outline draws back by `uRetreat` where there is less. So snow piles up and
 * settles without a new mesh.
 */
export class WindowSnow {
  public readonly mesh: THREE.Mesh;
  /** 0 none .. 1 after a while of heavy snow, a little more in a blizzard. */
  public depth: number = SNOW.start;

  private outline: (x: number, y: number) => number = () => -Infinity;
  private size = 1;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;

  constructor(shared: Record<string, THREE.IUniform>) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: SNOW_VERTEX,
      fragmentShader: SNOW_FRAGMENT,
      uniforms: { ...shared, uRetreat: { value: 0 } },
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
  }

  /** `size`: how much larger than a phone the pane is; `lee`: the side the wind blows to (-1 left, 1 right). */
  public resize(width: number, height: number, size: number, lee: number): void {
    const w = width / size;
    const h = height / size;
    const depthAt = (this.outline = outlineOf(w, h, lee));
    this.size = size;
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

  /** Winter begins. */
  public begin(): void {
    this.depth = SNOW.start;
  }

  public step(dt: number, snowStrength: number): void {
    const { settled, blizzard, start, gatherSec, growPerMinute, settlePerMinute } = SNOW;
    const goal = lerp(settled, 1, smoothstep(snowStrength, 0, 0.7)) + (blizzard - 1) * smoothstep(snowStrength, 0.86, 1);
    if (this.depth < settled) this.depth += ((settled - start) / gatherSec) * dt;
    const step = (goal > this.depth ? growPerMinute * (0.4 + 0.6 * snowStrength) : settlePerMinute) * (dt / 60);
    this.depth += clamp(goal - this.depth, -step, step);
  }

  /** `presence`: 0 (no winter) .. 1. */
  public write(presence: number): void {
    this.material.uniforms.uRetreat.value = (1 - this.depth) * SNOW.retreat + (1 - presence) * 30;
  }

  public release(): void {
    this.geometry.dispose();
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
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
