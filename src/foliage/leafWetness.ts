import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import type { AtmosphereState } from '../types/pond';
import { glslFloat as f, lampColorInto } from '../utils/overheadLightGlsl';

const CFG = POND_CONFIG.foliage.wetness;
/** Side of the drop map (texels). */
const MAP_SIZE = 256;
/** Everything a bead does to the blade ends this many bead radii from its middle. */
const BEAD_REACH = 1.3;
/** Largest bead the map can hold (leaf widths). */
const BEAD_MAX = 0.125;
/** Opacity of the painted leaf (0..255) a bead needs all round it. */
const SOLID_ALPHA = 200;
const toByte = (v: number): number => Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255);
/** Way from the water to the viewer (straight up, tilted by the camera). */
const TO_VIEWER = new THREE.Vector3(0, 1, Math.tan(THREE.MathUtils.degToRad(POND_CONFIG.cameraTiltDeg))).normalize();

/** Uniforms of `WET_LEAF_GLSL`, one set for all foliage (owned by `LeafWetness`). */
export interface WetLeafUniforms {
  [name: string]: THREE.IUniform;
  /** Nearest bead per texel, one layer per painted leaf and pad (see `writeDrops()`). Read it with `texelFetch()`. */
  uDropMap: { value: THREE.DataArrayTexture };
  /** How wet leaves are (0 dry .. 1 soaked). */
  uWetness: { value: number };
  /** Counts the beads' cycles (wraps at 1; only ever multiplied by whole numbers). */
  uDropClock: { value: number };
  /** Direction (world) a water surface faces when it mirrors the main light to the viewer. */
  uDropHalf: { value: THREE.Vector3 };
  /** Light of a glint, and of the sky mirrored in water. */
  uDropGlint: { value: THREE.Color };
  uDropSky: { value: THREE.Color };
}

/**
 * Rain on a leaf, shared by the canopy, falling and floating leaves (nothing may change as a leaf
 * passes from one to the next) and the lily pads. `wetLeaf()` takes the leaf's finished light and
 * returns it wet: a darker blade carrying beads of water that appear one by one, swell and run
 * off. Each bead shades its lit side, gathers the light on the far side and flashes a glint.
 * `uv`: place on the painted leaf; `ax`, `az`: the leaf's world axes; `blur`: how far out of focus
 * it is (leaf widths); `light`: its share of the open sky. Call it only while `uWetness > 0`.
 */
export const WET_LEAF_GLSL = /* glsl */ `
  uniform highp sampler2DArray uDropMap;
  uniform float uWetness;
  uniform float uDropClock;
  uniform vec3 uDropHalf;
  uniform vec3 uDropGlint;
  uniform vec3 uDropSky;

  vec3 wetLeaf(vec3 c, vec2 uv, float layer, vec3 ax, vec3 az, float blur, float light) {
    vec2 px = fwidth(uv);
    c *= 1.0 - ${f(CFG.soakedDim)} * uWetness;
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    if (inside.x * inside.y < 0.5) return c;

    // The bead this spot belongs to, never a blend of two: where cells met, a filtered texture made
    // up beads of its own there, hairlines that twinkled all over the leaves.
    vec4 drop = texelFetch(uDropMap, ivec3(min(uv * ${f(MAP_SIZE)}, ${f(MAP_SIZE - 1)}), layer + 0.5), 0);
    if (drop.a <= 0.0) return c;
    // Low ranks come first. Every bead swells, runs off and starts again on its own clock.
    float rank = drop.b;
    float born = smoothstep(rank * 0.78, rank * 0.78 + 0.22, uWetness);
    float cycle = fract(rank * 7.31 + uDropClock * (1.0 + floor(rank * 2.99)));
    float size = born * mix(0.62, 1.0, smoothstep(0.0, 0.8, cycle))
      * smoothstep(0.0, 0.06, cycle) * (1.0 - smoothstep(0.96, 1.0, cycle));
    if (size < 0.08) return c;

    // Place on the bead in bead radii.
    float radius = drop.a * ${f(BEAD_MAX)} * size;
    vec2 o = (uv - drop.rg) / radius;
    float d = length(o);
    if (d > ${f(BEAD_REACH)}) return c;
    float soft = max(blur, 0.7 * max(px.x, px.y)) / radius;
    float share = 1.0 / (1.0 + soft * soft);
    float edge = min(0.12 + soft, 0.5);
    float body = (1.0 - smoothstep(1.0 - edge, 1.0 + 0.6 * edge, d)) * share;

    // Where on the bead (map axes: u along ax, v against az) the light flashes back at the viewer.
    vec2 flash = vec2(dot(uDropHalf, ax), -dot(uDropHalf, az));
    vec2 toLight = flash / max(length(flash), 0.05);
    float side = dot(o, toLight);

    float shadow = (1.0 - smoothstep(0.75, 1.4, length(o + toLight * 0.3))) * (1.0 - smoothstep(1.0, ${f(BEAD_REACH)}, d));
    c *= 1.0 - 0.42 * shadow * share;
    float rim = smoothstep(0.5, 1.0, d);
    float focus = smoothstep(-0.15, 0.95, -side) * (1.0 - 0.45 * smoothstep(0.85, 1.05, d));
    vec3 bead = c * (0.72 + 1.2 * focus) * (1.0 - 0.35 * rim * (1.0 - focus))
      + uDropSky * light * (0.03 + 0.12 * rim * smoothstep(-0.2, 0.8, side) + 0.08 * focus);
    c = mix(c, bead, body);

    // Not every bead catches the light as well as the next.
    vec2 g = o - flash * 0.95;
    float spot = 0.04 + 0.45 * soft * soft;
    float catches = 0.25 + 0.75 * fract(rank * 13.7);
    return c + uDropGlint * light
      * (born * catches * exp(-dot(g, g) / spot) * 0.04 / spot * (1.0 - smoothstep(1.0, ${f(BEAD_REACH)}, d)));
  }
`;

/**
 * Lays water beads out on one painted leaf or pad and writes, per texel, which bead is nearest: its
 * middle (RG), its rank (B: the order in which beads appear) and its radius (A, share of `BEAD_MAX`;
 * 0 = no bead near). All of a bead's texels hold the same, so the shader works its shape out exactly
 * at any size. Beads sit where the blade is solid, and none reaches into the next (`BEAD_REACH`).
 */
function writeDrops(
  canvas: HTMLCanvasElement,
  out: Uint8Array,
  count: number,
  radiusScale: number,
  seed: number,
): void {
  const { width, height } = canvas;
  const paint = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
  const solid = (x: number, y: number): boolean => {
    const px = Math.floor(x * width);
    const py = Math.floor(y * height);
    if (px < 0 || py < 0 || px >= width || py >= height) return false;
    return paint[(py * width + px) * 4 + 3] >= SOLID_ALPHA;
  };
  const rng = createRng(seed);
  const drops: Array<{ x: number; y: number; r: number }> = [];
  for (let tries = 0; drops.length < count && tries < count * 60; tries++) {
    // A few big beads first, then ever smaller ones between them.
    const progress = Math.max(drops.length / count, tries / (count * 60));
    const r =
      radiusScale *
      THREE.MathUtils.lerp(CFG.dropRadiusMax, CFG.dropRadiusMin, Math.sqrt(progress)) *
      (0.85 + 0.3 * rng());
    // On places the map can name exactly.
    const x = toByte(rng()) / 255;
    const y = toByte(rng()) / 255;
    let fits = solid(x, y);
    for (let k = 0; fits && k < 10; k++) {
      const a = (k / 10) * Math.PI * 2;
      fits = solid(x + Math.cos(a) * r * 1.1, y + Math.sin(a) * r * 1.1);
    }
    if (fits && drops.every((d) => Math.hypot(d.x - x, d.y - y) > (d.r + r) * BEAD_REACH)) {
      drops.push({ x, y, r });
    }
  }

  // Big and small beads appear in mixed order.
  const ranks = drops.map((_, i) => (i + 0.5) / drops.length);
  for (let i = ranks.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [ranks[i], ranks[j]] = [ranks[j], ranks[i]];
  }
  const nearest = new Float32Array(MAP_SIZE * MAP_SIZE).fill(BEAD_REACH + 0.1);
  drops.forEach(({ x, y, r }, i) => {
    // Rows run from the bottom of the canvas up, like the leaf textures (v = 0 at the bottom).
    const cx = x * MAP_SIZE - 0.5;
    const cy = (1 - y) * MAP_SIZE - 0.5;
    const radius = r * MAP_SIZE;
    // A texel more than it needs, for the pixels of the texels on its edge.
    const reach = Math.ceil(radius * BEAD_REACH) + 1;
    for (let ty = Math.max(0, Math.floor(cy - reach)); ty <= Math.min(MAP_SIZE - 1, cy + reach); ty++) {
      for (let tx = Math.max(0, Math.floor(cx - reach)); tx <= Math.min(MAP_SIZE - 1, cx + reach); tx++) {
        const dist = Math.max(Math.hypot(tx - cx, ty - cy) - 1, 0) / radius;
        const texel = ty * MAP_SIZE + tx;
        if (dist >= nearest[texel]) continue;
        nearest[texel] = dist;
        out[texel * 4] = toByte(x);
        out[texel * 4 + 1] = toByte(1 - y);
        out[texel * 4 + 2] = toByte(ranks[i]);
        out[texel * 4 + 3] = toByte(r / BEAD_MAX);
      }
    }
  });
}

/** Everything the rain falls on, in the order of the drop map's layers. */
export interface WetCanvases {
  /** Single blossoms, buds and stamens on the cherry boughs. */
  readonly blooms: readonly HTMLCanvasElement[];
  /** Leaves. */
  readonly leaves: readonly HTMLCanvasElement[];
  /** Loose petals and blossoms: painted as large as a leaf, but small on the water. */
  readonly petals: readonly HTMLCanvasElement[];
  readonly pads: readonly HTMLCanvasElement[];
}

function createDropMap({ blooms, leaves, petals, pads }: WetCanvases): THREE.DataArrayTexture {
  const bytes = MAP_SIZE * MAP_SIZE * 4;
  const layers = [
    ...blooms.map((canvas) => ({ canvas, count: CFG.dropsPerBloom, scale: CFG.bloomDropScale })),
    ...leaves.map((canvas) => ({ canvas, count: CFG.dropsPerLeaf, scale: 1 })),
    ...petals.map((canvas) => ({ canvas, count: CFG.dropsPerPetal, scale: CFG.petalDropScale })),
    ...pads.map((canvas) => ({ canvas, count: CFG.dropsPerPad, scale: CFG.padDropScale })),
  ];
  const data = new Uint8Array(bytes * layers.length);
  layers.forEach(({ canvas, count, scale }, i) => {
    writeDrops(canvas, data.subarray(i * bytes, (i + 1) * bytes), count, scale, 6151 + i * 211);
  });
  const map = new THREE.DataArrayTexture(data, MAP_SIZE, MAP_SIZE, layers.length);
  map.format = THREE.RGBAFormat;
  map.type = THREE.UnsignedByteType;
  map.minFilter = THREE.NearestFilter;
  map.magFilter = THREE.NearestFilter;
  map.needsUpdate = true;
  return map;
}

/** Eases `value` toward `target` with a time constant (s). */
const approach = (value: number, target: number, dt: number, time: number): number =>
  target + (value - target) * Math.exp(-dt / time);

/**
 * How wet the garden's leaves are. Follows the rain with a delay (`update()`), so beads and pools
 * gather over a while and dry up slowly once it stops.
 */
export class LeafWetness {
  public readonly uniforms: WetLeafUniforms;
  /** Water standing on the lily pads (0 none .. 1 brimming). */
  public poolLevel = 0;

  private rain = 0;
  private started = false;
  private flash = 0;
  private readonly glint = new THREE.Color();
  private readonly sky = new THREE.Color();
  private readonly tmpColor = new THREE.Color();

  constructor(canvases: WetCanvases) {
    this.uniforms = {
      uDropMap: { value: createDropMap(canvases) },
      uWetness: { value: 0 },
      uDropClock: { value: 0 },
      uDropHalf: { value: new THREE.Vector3(0, 1, 0) },
      uDropGlint: { value: new THREE.Color() },
      uDropSky: { value: new THREE.Color() },
    };
  }

  /** Lays the beads out anew for other paintings; how wet everything is stays as it was. */
  public setCanvases(canvases: WetCanvases): void {
    const { uDropMap } = this.uniforms;
    uDropMap.value.dispose();
    uDropMap.value = createDropMap(canvases);
  }

  public applyAtmosphere(atm: Readonly<AtmosphereState>): void {
    this.rain = atm.rainStrength;
    if (!this.started) {
      // Opened in the rain: it has been raining for a while.
      this.started = true;
      this.uniforms.uWetness.value = this.wetTarget();
      this.poolLevel = this.wetTarget();
    }
    const { glint, sky, tmpColor } = this;
    // Skylight, the sun where it gets through, and the overhead light.
    sky.setHex(atm.ambientLightColor).multiplyScalar(atm.ambientLightIntensity * 0.32);
    sky.add(tmpColor.setHex(atm.sunColor).multiplyScalar(atm.sunLightIntensity * 0.06));
    sky.add(lampColorInto(tmpColor, atm).multiplyScalar(atm.lampLevel * 0.05));
    glint.setHex(atm.ambientLightColor).multiplyScalar(atm.ambientLightIntensity * 0.72);
    glint.add(tmpColor.setHex(atm.sunColor).multiplyScalar(atm.sunLightIntensity * 1.1));
    glint.add(lampColorInto(tmpColor, atm).multiplyScalar(atm.lampLevel * 0.2));
    glint.multiplyScalar(CFG.glintGain);
    this.uniforms.uDropHalf.value.set(...atm.shadowDirection).add(TO_VIEWER).normalize();
    this.syncLight();
  }

  public setLightningFlash(flash: number): void {
    if (flash === this.flash) return;
    this.flash = flash;
    this.syncLight();
  }

  public update(dt: number): void {
    const { uWetness, uDropClock } = this.uniforms;
    const target = this.wetTarget();
    const slow = 1 / Math.max(this.rain, 0.15);
    const wetter = target > uWetness.value;
    uWetness.value = approach(uWetness.value, target, dt, wetter ? CFG.wetTime * slow : CFG.dryTime);
    const filling = target > this.poolLevel;
    this.poolLevel = approach(this.poolLevel, target, dt, filling ? CFG.poolFillTime * slow : CFG.poolDryTime);
    if (target === 0) {
      if (uWetness.value < 0.004) uWetness.value = 0;
      if (this.poolLevel < 0.004) this.poolLevel = 0;
    }
    uDropClock.value = (uDropClock.value + CFG.runOffRate * this.rain * dt) % 1;
  }

  public dispose(): void {
    this.uniforms.uDropMap.value.dispose();
  }

  private wetTarget(): number {
    return this.rain > 0.004 ? this.rain ** CFG.rainExponent : 0;
  }

  private syncLight(): void {
    const { uDropGlint, uDropSky } = this.uniforms;
    uDropGlint.value.copy(this.glint).addScalar(this.flash * 0.7);
    uDropSky.value.copy(this.sky).addScalar(this.flash * 0.25);
  }
}
