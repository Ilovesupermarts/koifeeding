import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import type { AtmosphereState } from '../types/pond';
import { glslFloat as f, lampColorInto } from '../utils/overheadLightGlsl';
import { ribsOf } from './leafRibs';

const CFG = POND_CONFIG.foliage.wetness;
/** Side of the drop map (texels). */
const MAP_SIZE = 256;
/** Most beads on one leaf or pad. */
const MOST_BEADS = 48;
/** Everything a bead does to the blade, its bulge seen from the side too, ends this many bead radii from its middle. */
const BEAD_REACH = 1.45;
/** Height of a bead (radii). It is the cap of a sphere: how deep the middle of that lies, and its radius squared. */
const BEAD_HEIGHT = 0.6;
const CAP_DEPTH = (1 - BEAD_HEIGHT * BEAD_HEIGHT) / (2 * BEAD_HEIGHT);
const CAP_RADIUS_SQ = 1 + CAP_DEPTH * CAP_DEPTH;
/** Opacity of the painted leaf (0..255) a bead needs all round it. */
const SOLID_ALPHA = 200;
/** Way from the water to the viewer (straight up, tilted by the camera). */
const TO_VIEWER = new THREE.Vector3(0, 1, Math.tan(THREE.MathUtils.degToRad(POND_CONFIG.cameraTiltDeg))).normalize();

/** Uniforms of `WET_LEAF_GLSL`, one set for all foliage (owned by `LeafWetness`). */
export interface WetLeafUniforms {
  [name: string]: THREE.IUniform;
  /** Number of the nearest bead per texel (0 none), one layer per painted leaf and pad. Read it with `texelFetch()`. */
  uDropMap: { value: THREE.DataArrayTexture };
  /** Where and how each bead lies (see `layBeads()`): two texels per bead, one row per layer. */
  uBeads: { value: THREE.DataTexture };
  /** How wet leaves are (0 dry .. 1 soaked). */
  uWetness: { value: number };
  /** Counts the beads' cycles (wraps at 1; only ever multiplied by whole numbers). */
  uDropClock: { value: number };
  /** Way to the main light (world), and the direction a water surface faces when it mirrors that to the viewer. */
  uDropLight: { value: THREE.Vector3 };
  uDropHalf: { value: THREE.Vector3 };
  /** Light of a glint, and of the sky mirrored in water. */
  uDropGlint: { value: THREE.Color };
  uDropSky: { value: THREE.Color };
}

/**
 * Rain on a leaf, shared by the canopy, falling and floating leaves (nothing may change as a leaf
 * passes from one to the next) and the lily pads. A bead is a dome of water standing on the blade
 * as it is bent right there, not a ring printed over it: every pixel follows its line of sight to
 * the dome, and from there, bent by the water, down to the blade. So it is foreshortened with the
 * leaf, bulges toward the viewer, magnifies the veins under it, and flashes where its own surface
 * faces the light. It is exactly as far out of focus as the leaf it lies on.
 *
 * First `beadOn()`: `plane`: place on the painted leaf (±0.5 across and along the stem), `X`, `Z`: how
 * the blade runs there (world way per leaf width, with its slope), `v`: way to the viewer, `blur`: how
 * far out of focus it is (leaf widths). Look the leaf's colour up at `plane + bead.shift`, light it,
 * and give it to `wetLeaf()` (`light`: its share of the open sky). Only while `uWetness > 0`.
 */
export const WET_LEAF_GLSL = /* glsl */ `
  uniform highp sampler2DArray uDropMap;
  uniform highp sampler2D uBeads;
  uniform float uWetness;
  uniform float uDropClock;
  uniform vec3 uDropLight;
  uniform vec3 uDropHalf;
  uniform vec3 uDropGlint;
  uniform vec3 uDropSky;

  struct Bead {
    float cover; // share of the pixel it fills
    vec2 shift; // from here to the spot of the blade that is seen through it (leaf widths)
    float gain; // light gathered or lost on that spot
    float sky; // sky mirrored in it
    float glint;
    float shadow; // on the blade beside it
    float melt; // how far all this runs into the blade, out of focus
  };

  Bead noBead() {
    return Bead(0.0, vec2(0.0), 1.0, 0.0, 0.0, 0.0, 0.0);
  }

  Bead beadOn(vec2 plane, float layer, vec3 X, vec3 Z, vec3 v, float blur) {
    vec2 px = fwidth(plane);
    Bead bead = noBead();
    vec2 uv = vec2(plane.x, -plane.y) + 0.5;
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    if (inside.x * inside.y < 0.5) return bead;

    // The bead this spot belongs to, never a blend of two.
    int row = int(layer + 0.5);
    int id = int(texelFetch(uDropMap, ivec3(min(uv * ${f(MAP_SIZE)}, ${f(MAP_SIZE - 1)}), row), 0).r * 255.0 + 0.5);
    if (id == 0) return bead;
    vec4 lies = texelFetch(uBeads, ivec2(2 * id - 2, row), 0);
    vec4 seat = texelFetch(uBeads, ivec2(2 * id - 1, row), 0);
    // Low ranks come first. Every bead swells, runs off and starts again on its own clock.
    float rank = lies.w;
    float born = smoothstep(rank * 0.78, rank * 0.78 + 0.22, uWetness);
    float cycle = fract(rank * 7.31 + uDropClock * (1.0 + floor(rank * 2.99)));
    float size = born * mix(0.62, 1.0, smoothstep(0.0, 0.8, cycle))
      * smoothstep(0.0, 0.06, cycle) * (1.0 - smoothstep(0.96, 1.0, cycle));
    if (size < 0.08) return bead;
    float radius = lies.z * size;

    // How the blade lies under it: bent, and falling away from the rib beside it. Seen from below, beads hang there.
    vec3 ex = normalize(X);
    vec3 ez = normalize(Z);
    vec3 n = normalize(cross(ez, ex)) + seat.z * ex + seat.w * ez;
    n = normalize(dot(n, v) < 0.0 ? -n : n);
    // Its long axis (along the rib), and across.
    float stretch = length(seat.xy);
    vec2 axis = seat.xy / stretch;
    vec3 ea = axis.x * ex + axis.y * ez;
    ea = normalize(ea - n * dot(ea, n));
    vec3 eb = axis.x * ez - axis.y * ex;
    eb = normalize(eb - n * dot(eb, n));
    vec3 eye = normalize(vec3(dot(v, ea), dot(v, eb), max(dot(v, n), 0.5)));
    vec3 sun = normalize(vec3(dot(uDropLight, ea), dot(uDropLight, eb), max(dot(uDropLight, n), 0.25)));

    // Place in bead radii, squeezed so that the bead is round. Out of focus it is fainter.
    vec2 squeeze = vec2(1.0 / sqrt(stretch), sqrt(stretch));
    float soft = sqrt(blur * blur + 0.36 * max(px.x, px.y) * max(px.x, px.y)) / radius;
    float share = 1.0 / (1.0 + soft * soft);
    vec2 off = plane - lies.xy;
    vec2 o = vec2(dot(off, axis), axis.x * off.y - axis.y * off.x) * squeeze / radius;
    float fade = 1.0 - smoothstep(${f(BEAD_REACH - 0.2)}, ${f(BEAD_REACH)}, length(o) * size);

    // Follow the line of sight from the blade out through the dome.
    vec3 w = vec3(eye.xy * squeeze, eye.z);
    vec3 from = vec3(o, ${f(CAP_DEPTH)});
    float ww = dot(w, w);
    float fw = dot(from, w);
    float ff = dot(from, from);
    float cross2 = max(fw * fw - ww * (ff - ${f(CAP_RADIUS_SQ)}), 0.0);
    // On the bead's own footprint, or behind its bulge.
    float past = min(fw, 0.0);
    float rim = max(1.0 - length(o), ${f(Math.sqrt(CAP_RADIUS_SQ))} - sqrt(max(ff - past * past / ww, 0.0)));
    // Its soft edge ends where its reach does: cut off there, it would show as a ring.
    float cover = smoothstep(-min(0.05 + soft, 0.4), min(0.05 + soft, 0.9), rim) * fade;

    vec3 hit = from + w * ((sqrt(cross2) - fw) / ww);
    vec3 bn = normalize(vec3(hit.xy * squeeze, hit.z));
    // Down through the water to the blade.
    vec3 down = refract(-eye, bn, 0.75);
    vec2 seen = hit.xy / squeeze + down.xy * (max(hit.z - ${f(CAP_DEPTH)}, 0.0) / max(-down.z, 0.3));
    vec2 way = (seen - o / squeeze) * (radius * cover * share);
    bead.shift = axis * way.x + vec2(-axis.y, axis.x) * way.y;
    bead.cover = cover * share;

    // The dome gathers the light on the side turned from it, and leaves the near side darker.
    vec2 fall = sun.xy / sun.z;
    fall *= 0.5 / max(length(fall), 1.0);
    vec2 g = seen + fall;
    // All that is within a bead melts together as it goes out of focus.
    float melt = 1.0 - 1.0 / (1.0 + 2.0 * soft * soft);
    bead.gain = mix(0.62 + 1.0 * exp(-dot(g, g) * 2.6), 1.04, melt);
    vec3 mirrored = reflect(-eye, bn);
    // (A line of sight that only just misses the dome must not find a mirror there: it would draw a ring.)
    float grazing = 1.0 - max(dot(bn, eye), 0.36);
    float sky = (0.03 + 0.97 * pow(grazing, 5.0)) * (0.3 + 0.7 * smoothstep(-0.2, 0.7, mirrored.z));
    bead.sky = mix(sky, 0.05, melt);

    // The light mirrored in the dome, where that faces half way to it: it lies on the bead's own curve, in focus or
    // not. (Drawn as a lens would, a round disc, it reads as white dots on the screen.) It is brighter than a sharp
    // glint can show, so it stays in sight while the blur spreads it.
    vec2 h = bn.xy - normalize(sun + eye).xy;
    float spot = 0.01 + 0.4 * soft * soft;
    float spread = blur * blur / (radius * radius * soft * soft + 1e-9);
    // Not every bead catches it as well as the next: out of focus only a few do.
    float luck = fract(rank * 13.7);
    bead.glint = born * mix(0.35 + 0.65 * luck, 0.12 + 0.88 * luck * luck, spread) * exp(-dot(h, h) / spot)
      * min(0.022 * mix(1.0, ${f(CFG.softGlintGain)}, spread) / spot, 1.0) * smoothstep(-0.05, 0.2, rim) * fade;
    bead.melt = melt;
    vec2 under = o / squeeze + fall * 0.5;
    bead.shadow = 0.34 * share * fade * (1.0 - smoothstep(max(0.75 - soft, 0.0), 1.15, length(under)));
    return bead;
  }

  /** The leaf's finished light, wet. */
  vec3 wetLeaf(vec3 c, Bead bead, float light) {
    c *= 1.0 - ${f(CFG.soakedDim)} * uWetness;
    // Through water the blade's own colour is deeper, never greyer.
    vec3 hue = c / max(max(c.r, max(c.g, c.b)), 1e-4);
    vec3 deep = c * mix(vec3(1.0), hue, 0.45);
    vec3 water = deep * bead.gain + uDropSky * (light * bead.sky);
    // (Out of focus the glint runs into the light of the blade round it, and takes on some of its colour.)
    vec3 glint = uDropGlint * mix(vec3(1.0), hue, 0.5 * bead.melt) * (light * bead.glint);
    return mix(c * (1.0 - bead.shadow), water, bead.cover) + glint;
  }
`;

interface LaidBead {
  /** Middle (leaf widths from the middle of the painting: across, and down toward the stem). */
  x: number;
  z: number;
  r: number;
  /** Direction of its long axis, and how much longer than wide it is. */
  ax: number;
  az: number;
  stretch: number;
  /** Way the blade leans under it (slope of the painted fold it lies on). */
  leanX: number;
  leanZ: number;
}

/**
 * Lays water beads out on one painted leaf or pad as water lies on a real one: the larger ones, drawn
 * out lengthwise, along its ribs, folds and hollows (`ribsOf()`), and ever smaller, rounder ones on the
 * blade between, leaning with the flank they sit on. Writes, per texel, the number of the nearest bead
 * (`numbers`; 0 = none near) and how each lies (`table`: x, z, radius, rank; long axis × stretch, lean).
 * No bead reaches into the next (`BEAD_REACH`).
 */
function layBeads(
  canvas: HTMLCanvasElement,
  numbers: Uint8Array,
  table: Float32Array,
  count: number,
  radiusScale: number,
  seed: number,
): void {
  const { width, height } = canvas;
  const paint = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
  const solid = (x: number, z: number): boolean => {
    const px = Math.floor((x + 0.5) * width);
    const py = Math.floor((z + 0.5) * height);
    if (px < 0 || py < 0 || px >= width || py >= height) return false;
    return paint[(py * width + px) * 4 + 3] >= SOLID_ALPHA;
  };
  // Pieces of all ribs, in leaf widths.
  const pieces = ribsOf(canvas).flatMap(({ points, flank }) =>
    points.slice(1).map(([bx, by], i) => {
      const [ax, ay] = points[i];
      const length = Math.hypot(bx - ax, by - ay) || 1;
      return {
        x: ax / width - 0.5,
        z: ay / height - 0.5,
        dx: (bx - ax) / length,
        dz: (by - ay) / length,
        length: length / width,
        flank,
      };
    }),
  );
  const allRibs = pieces.reduce((sum, { length }) => sum + length, 0);

  const rng = createRng(seed);
  const beads: LaidBead[] = [];
  const tries = count * 60;
  for (let n = 0; beads.length < count && n < tries; n++) {
    // A few big beads first, then ever smaller ones between them.
    const progress = Math.max(beads.length / count, n / tries);
    const r =
      radiusScale *
      (CFG.dropRadiusMin + (CFG.dropRadiusMax - CFG.dropRadiusMin) * (1 - progress) ** 2.4) *
      (0.85 + 0.3 * rng());
    let bead: LaidBead;
    if (pieces.length > 0 && rng() < CFG.dropsOnRibs) {
      let at = rng() * allRibs;
      const rib = pieces.find(({ length }) => (at -= length) <= 0) ?? pieces[pieces.length - 1];
      const along = rib.length + at;
      const aside = (rng() - 0.5) * r;
      bead = {
        x: rib.x + rib.dx * along - rib.dz * aside,
        z: rib.z + rib.dz * along + rib.dx * aside,
        r,
        ax: rib.dx,
        az: rib.dz,
        // Small ones stay round: their own skin holds them.
        stretch: 1 + (0.15 + 0.45 * rng()) * Math.min(r / (radiusScale * CFG.dropRadiusMax), 1),
        leanX: 0,
        leanZ: 0,
      };
    } else {
      const x = rng() - 0.5;
      const z = rng() - 0.5;
      const turn = rng() * Math.PI;
      bead = { x, z, r, ax: Math.cos(turn), az: Math.sin(turn), stretch: 1 + 0.12 * rng(), leanX: 0, leanZ: 0 };
      let nearest = Infinity;
      for (const { x: rx, z: rz, dx, dz, length, flank } of pieces) {
        const along = THREE.MathUtils.clamp((x - rx) * dx + (z - rz) * dz, 0, length);
        const offX = x - rx - dx * along;
        const offZ = z - rz - dz * along;
        const off = Math.hypot(offX, offZ);
        if (off >= nearest || off === 0) continue;
        nearest = off;
        bead.ax = dx;
        bead.az = dz;
        bead.leanX = (offX / off) * flank;
        bead.leanZ = (offZ / off) * flank;
      }
    }
    const long = bead.r * Math.sqrt(bead.stretch);
    const wide = bead.r / Math.sqrt(bead.stretch);
    let fits = solid(bead.x, bead.z);
    for (let k = 0; fits && k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      const u = Math.cos(a) * long * 1.08;
      const w = Math.sin(a) * wide * 1.08;
      fits = solid(bead.x + bead.ax * u - bead.az * w, bead.z + bead.az * u + bead.ax * w);
    }
    if (fits && beads.every((b) => Math.hypot(b.x - bead.x, b.z - bead.z) > (b.r * Math.sqrt(b.stretch) + long) * 1.2)) {
      beads.push(bead);
    }
  }

  // Big and small beads appear in mixed order.
  const ranks = beads.map((_, i) => (i + 0.5) / beads.length);
  for (let i = ranks.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [ranks[i], ranks[j]] = [ranks[j], ranks[i]];
  }
  const nearest = new Float32Array(MAP_SIZE * MAP_SIZE).fill(BEAD_REACH);
  beads.forEach(({ x, z, r, ax, az, stretch, leanX, leanZ }, i) => {
    table.set([x, z, r, ranks[i], ax * stretch, az * stretch, leanX, leanZ], i * 8);
    // Rows run from the bottom of the canvas up, like the leaf textures (v = 0 at the bottom).
    const cx = (x + 0.5) * MAP_SIZE - 0.5;
    const cy = (0.5 - z) * MAP_SIZE - 0.5;
    const root = Math.sqrt(stretch);
    // A texel more than it needs, for the pixels of the texels on its edge.
    const reach = Math.ceil(r * root * MAP_SIZE * BEAD_REACH) + 1;
    for (let ty = Math.max(0, Math.floor(cy - reach)); ty <= Math.min(MAP_SIZE - 1, cy + reach); ty++) {
      for (let tx = Math.max(0, Math.floor(cx - reach)); tx <= Math.min(MAP_SIZE - 1, cx + reach); tx++) {
        const offX = tx - cx;
        const offZ = cy - ty;
        const along = (offX * ax + offZ * az) / root;
        const across = (offZ * ax - offX * az) * root;
        const dist = Math.max(Math.hypot(along, across) - 1, 0) / (r * MAP_SIZE);
        const texel = ty * MAP_SIZE + tx;
        if (dist >= nearest[texel]) continue;
        nearest[texel] = dist;
        numbers[texel] = i + 1;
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
  /** Slender bamboo leaves. */
  readonly bamboo: readonly HTMLCanvasElement[];
}

interface DropMaps {
  readonly map: THREE.DataArrayTexture;
  readonly beads: THREE.DataTexture;
}

function createDropMaps({ blooms, leaves, petals, pads, bamboo }: WetCanvases): DropMaps {
  const layers = [
    ...blooms.map((canvas) => ({ canvas, count: CFG.dropsPerBloom, scale: CFG.bloomDropScale })),
    ...leaves.map((canvas) => ({ canvas, count: CFG.dropsPerLeaf, scale: 1 })),
    ...petals.map((canvas) => ({ canvas, count: CFG.dropsPerPetal, scale: CFG.petalDropScale })),
    ...pads.map((canvas) => ({ canvas, count: CFG.dropsPerPad, scale: CFG.padDropScale })),
    ...bamboo.map((canvas) => ({ canvas, count: CFG.dropsPerBambooLeaf, scale: CFG.bambooDropScale })),
  ];
  const texels = MAP_SIZE * MAP_SIZE;
  const rowLength = MOST_BEADS * 8;
  const numbers = new Uint8Array(texels * layers.length);
  const table = new Float32Array(rowLength * layers.length);
  layers.forEach(({ canvas, count, scale }, i) => {
    layBeads(
      canvas,
      numbers.subarray(i * texels, (i + 1) * texels),
      table.subarray(i * rowLength, (i + 1) * rowLength),
      Math.min(count, MOST_BEADS),
      scale,
      6151 + i * 211,
    );
  });
  const map = new THREE.DataArrayTexture(numbers, MAP_SIZE, MAP_SIZE, layers.length);
  map.format = THREE.RedFormat;
  map.type = THREE.UnsignedByteType;
  map.needsUpdate = true;
  const beads = new THREE.DataTexture(table, MOST_BEADS * 2, layers.length, THREE.RGBAFormat, THREE.FloatType);
  beads.needsUpdate = true;
  // Both are tables: anything between two entries is nonsense.
  for (const texture of [map, beads]) {
    texture.minFilter = THREE.NearestFilter;
    texture.magFilter = THREE.NearestFilter;
  }
  return { map, beads };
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
    const { map, beads } = createDropMaps(canvases);
    this.uniforms = {
      uDropMap: { value: map },
      uBeads: { value: beads },
      uWetness: { value: 0 },
      uDropClock: { value: 0 },
      uDropLight: { value: new THREE.Vector3(0, 1, 0) },
      uDropHalf: { value: new THREE.Vector3(0, 1, 0) },
      uDropGlint: { value: new THREE.Color() },
      uDropSky: { value: new THREE.Color() },
    };
  }

  /** Lays the beads out anew for other paintings; how wet everything is stays as it was. */
  public setCanvases(canvases: WetCanvases): void {
    const { uDropMap, uBeads } = this.uniforms;
    uDropMap.value.dispose();
    uBeads.value.dispose();
    const { map, beads } = createDropMaps(canvases);
    uDropMap.value = map;
    uBeads.value = beads;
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
    const { uDropLight, uDropHalf } = this.uniforms;
    uDropLight.value.set(...atm.shadowDirection).normalize();
    uDropHalf.value.copy(uDropLight.value).add(TO_VIEWER).normalize();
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
    this.uniforms.uBeads.value.dispose();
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
