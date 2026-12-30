import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, FountainDisturbance, PondBounds, PondSeason } from '../types/pond';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import { pondHalfWidthAtZ, pondNormFromXZ } from '../utils/pondFrustum';
import { SNOW_GLOW, SNOW_GLSL } from '../utils/snowShadingGlsl';
import { UNDERWATER_SHADING_GLSL, type UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { createIceTexture } from './iceTexture';
import { fbm3, createRng } from './rockGeometry';
import type { PondHabitat, RockInstance } from './PondHabitat';
import type { SnowUniforms } from './SnowCaps';

const CFG = POND_CONFIG.winter.shoreIce;
const NOISE_SEED = 1511;
const v3 = (c: readonly [number, number, number]): string => `vec3(${c.map(f).join(', ')})`;
/** Directions in which a boulder's outline on the water is known. */
const RAYS = 72;
/** Narrower than this no shelf holds on to a stone. */
const LEAST_WIDTH = 0.09;
const LEAST_BANK = 0.1;
/** The mesh reaches a little beyond the ice, whose edge the shader draws. */
const SKIRT = -0.3;
/** Length of a way that leads nowhere: through a stone, or without an end. */
const CLOSED = 1000;

const ICE_VERTEX = /* glsl */ `
  attribute float aEdge;
  attribute float aBank;
  attribute vec2 aAway;
  varying vec3 vWorldPos;
  varying vec4 vClipPos;
  varying float vEdge;
  varying float vBank;
  varying vec2 vAway;
  varying vec2 vPerUnit;

  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    vEdge = aEdge;
    vBank = aBank;
    vAway = aAway;
    vClipPos = projectionMatrix * viewMatrix * world;
    // Screen (uv) per world unit there, to the right and into the picture.
    vPerUnit = 0.5 * vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
    gl_Position = vClipPos;
  }
`;

const ICE_FRAGMENT = /* glsl */ `
  precision highp float;
  ${UNDERWATER_SHADING_GLSL}
  ${SNOW_GLSL}

  uniform sampler2D uUnderwaterMap;
  uniform sampler2D uIce; // frost, cracks, bubbles
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform float uIceFrost; // 0 thawing .. 1 hard frost

  varying vec3 vWorldPos;
  varying vec4 vClipPos;
  varying float vEdge; // 0 at the melted edge .. 1 frozen to the stone or the bank
  varying float vBank; // 1 on the shelves along the banks .. 0 round a stone
  varying vec2 vAway; // towards the open water
  varying vec2 vPerUnit;

  void main() {
    vec2 p = vWorldPos.xz;
    // Looked up off the axes: value noise and painting repeat in rows that would show.
    vec2 q = vec2(0.809 * p.x - 0.588 * p.y, 0.588 * p.x + 0.809 * p.y);
    vec4 broad = texture2D(uNoiseTex, q * 0.21 + 0.13);
    vec4 fine = texture2D(uNoiseTex, vec2(0.96 * p.y + 0.28 * p.x, 0.28 * p.y - 0.96 * p.x) * 0.57 + 0.57);
    vec3 ice = texture2D(uIce, q * ${f(1 / CFG.paintingSpan)}).rgb;
    // The same frost five times as fine: the sugary grain of ice full of tiny bubbles.
    float sugar = texture2D(uIce, q.yx * ${f(5 / CFG.paintingSpan)}).r;

    // The melted edge: lobes from the mesh, nibbled at by the water.
    float cut = vEdge + (broad.b - 0.5) * 0.3 + (fine.g - 0.5) * 0.2 + (fine.b - 0.5) * 0.08;
    float pixel = max(fwidth(cut), 1e-4);
    float cover = smoothstep(-0.5 * pixel, pixel, cut);
    if (cover < 0.004) discard;
    float thick = smoothstep(0.0, 0.6, cut);

    // It froze outwards night by night: faint white lines where the edge once was.
    float grown = cut * ${f(CFG.nights)} + (broad.r - 0.5) * 2.2;
    float line = abs(fract(grown) - 0.5) * 2.0;
    float once = smoothstep(0.72, 1.0, line) * smoothstep(0.3, 0.7, fine.a) * smoothstep(0.12, 0.3, cut);

    // Never quite level: soft swells, crystals, and a round rim down to the water.
    vec2 away = vAway / max(length(vAway), 1e-3);
    float rim = 1.0 - smoothstep(0.02, ${f(CFG.rim)}, cut);
    vec2 tilt = (broad.ga - 0.5) * 0.5 + (fine.ra - 0.5) * 0.45 + (ice.r - 0.3) * 0.5 * (fine.ba - 0.5);
    vec3 n = normalize(vec3(tilt.x + away.x * rim * 0.8, 1.0, tilt.y + away.y * rim * 0.8));
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 slanted = slantedSun(normalize(uSunDir));

    // The live pond underneath, bent and scattered by the frost: whoever swims there shows through.
    vec2 screen = vClipPos.xy / vClipPos.w * 0.5 + 0.5;
    vec2 perUnit = vPerUnit / vClipPos.w;
    vec2 at = screen + vec2(-n.x, n.z) * perUnit * ${f(CFG.bend)};
    float grain = (fine.b + ice.r * 0.7) * 6.2832;
    vec2 spread = vec2(cos(grain), sin(grain)) * mix(${f(CFG.blur[0])}, ${f(CFG.blur[1])}, thick * (0.4 + 0.6 * ice.r) * uIceFrost);
    vec2 a = spread * perUnit;
    vec2 b = vec2(-spread.y, spread.x) * perUnit;
    vec4 below = texture2D(uUnderwaterMap, clamp(at, 0.001, 0.999)) * 0.32
      + (texture2D(uUnderwaterMap, clamp(at + a, 0.001, 0.999)) + texture2D(uUnderwaterMap, clamp(at - a, 0.001, 0.999))
      + texture2D(uUnderwaterMap, clamp(at + b, 0.001, 0.999)) + texture2D(uUnderwaterMap, clamp(at - b, 0.001, 0.999))) * 0.17;
    float koi = clamp(1.0 - below.a, 0.0, 1.0);
    // Clear as a pane; by night sleek and dark, with the lanterns only on its edges.
    vec3 col = below.rgb * mix(vec3(1.0), mix(${v3(CFG.tint)}, ${v3(CFG.tintNight)}, uNight), thick * (1.0 - 0.6 * koi));
    float awake = 1.0 - ${f(CFG.nightCalm)} * uNight;

    // White where it holds air or frost: a feathered lip along the edge, here broad, there thin as
    // a hair, then the older edges, frost ferns, bubbles, hairline cracks, and grains of blown snow
    // where it is frozen on.
    float lipWidth = mix(${f(CFG.lipWidth[0])}, ${f(CFG.lipWidth[1])}, smoothstep(0.3, 0.75, 0.6 * broad.a + 0.4 * fine.r));
    float lip = 1.0 - smoothstep(0.0, lipWidth, cut);
    lip *= (0.4 + 0.6 * lip) * smoothstep(0.3, 0.75, 0.55 * lip + 0.4 * fine.a + 0.65 * sugar);
    float crust = smoothstep(0.72, 1.0, vEdge + (broad.g - 0.5) * 0.3 + (fine.r - 0.5) * 0.2);
    crust *= smoothstep(0.1, 0.75, crust + 0.9 * ice.r + 0.5 * (fine.g - 0.5));
    // Snow was blown onto the banks; round a stone the water keeps it off, or it wears a white collar.
    crust *= vBank * mix(1.0, 0.7, uNight);
    float white = ${f(CFG.milk)} * thick * (0.25 + 0.9 * broad.a + 1.3 * sugar * smoothstep(0.35, 0.7, fine.g))
      + ${f(CFG.ferns)} * smoothstep(0.2, 0.85, ice.r) * smoothstep(0.35, 0.65, broad.r) * smoothstep(0.05, 0.25, cut)
      + ${f(CFG.cracks)} * smoothstep(0.18, 0.6, ice.g) * thick
      + ${f(CFG.bubbles)} * ice.b * thick
      + ${f(CFG.olderEdges)} * once;
    white *= mix(0.6, 1.0, uIceFrost) * (1.0 - ${f(CFG.koiClear)} * koi) * awake;
    white = max(white, lip * mix(${f(CFG.lip[0])}, ${f(CFG.lip[1])}, uIceFrost) * mix(1.0, ${f(CFG.lipNight)}, uNight));
    white = clamp(max(white, crust * ${f(CFG.crust)}), 0.0, 0.96);

    vec3 sun = uSun * mix(1.0, cloudSunMaskAt(p), 0.6);
    vec3 frosted = snowLight(n, snowWrap(n, slanted), uAmbient, sun, mix(0.75, 1.0, crust), ${SNOW_GLOW} * crust) * mix(vec3(0.86, 0.95, 1.0), vec3(1.0), crust);
    col = mix(col, frosted, white);

    // Its smooth skin mirrors the sky a little; edges, cracks and crystals flash in the sun.
    float facing = clamp(dot(n, V), 0.0, 0.999);
    float mirror = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
    // Soft panes of sky on it, where it froze level: what tells clear ice from open water.
    float pane = smoothstep(0.5, 0.66, 0.62 * broad.g + 0.38 * fine.b) * thick * (1.0 - 0.75 * koi);
    col += uAmbient * ((mirror * ${f(CFG.sheen)} + pane * ${f(CFG.pane)}) * (1.0 - crust) * awake);
    vec3 toLight = normalize(slanted + V);
    float glint = clamp(dot(normalize(n + vec3(fine.r - 0.5, 0.0, fine.a - 0.5) * 0.7), toLight), 0.001, 1.0);
    col += sun * (pow(glint, 60.0) * (0.1 + ice.g + 0.7 * lip) * ${f(CFG.glint)});
    // At night a thread of lantern light runs along the lip.
    float thread = smoothstep(0.0, 0.05, cut) * (1.0 - smoothstep(0.05, 0.16, cut)) * smoothstep(0.45, 0.7, 0.5 * broad.a + 0.5 * fine.g);
    col += uLampColor * (uLampLevel * uLampWarmth * LAMP_SURFACE * thread * ${f(CFG.thread)});
    float grains = max(lip * 0.6, crust);
    col += snowSparkle(p + 1.9, n, V, slanted) * sun * (0.31831 * grains);
    col += snowSparkle(p + 5.3, n, V, LAMP_DIR) * uLampColor * (uLampLevel * LAMP_SURFACE * ${f(POND_CONFIG.winter.snow.sparkleLamp)} * grains);

    // Right at the edge it is thin as a film.
    gl_FragColor = vec4(col, cover * mix(0.6, 1.0, smoothstep(0.0, 0.14, cut)));
  }
`;

/** What a thing on the water needs to know of the ice there. */
export interface IceSpot {
  /** Distance to its edge: positive on the ice, negative on open water (world units, at most `reach` of them). */
  depth: number;
  /** Unit way out onto open water. */
  outX: number;
  outZ: number;
}

/**
 * Thin shore ice (*usu-gōri*) in winter: shelves frozen to the boulders and to the quiet banks,
 * scalloped by the water, clear enough to see koi swim beneath. None near the falling water, and
 * most of the pond stays open.
 *
 * Its extent is a field on a grid (0 the melted edge .. 1 frozen on), from which come the mesh and,
 * for things afloat, how far it is to the edge and which way (`at()`).
 */
export class ShoreIce {
  public readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private season: PondSeason = 'autumn';
  private version = -1;
  private readonly spot: IceSpot = { depth: 0, outX: 0, outZ: 0 };
  private readonly norm = { u: 0, v: 0 };

  private x0 = 0;
  private z0 = 0;
  private columns = 0;
  private rows = 0;
  /** Share of a place's ice that is frozen to the banks, not to a stone. */
  private banked = new Float32Array(0);
  private depth = new Float32Array(0);
  /** On the ice: length of the way out onto open water in view, round the stones. */
  private way = new Float32Array(0);
  /** Stones on which something can land, and the best side to slide off them. */
  private readonly stones: { x: number; z: number; radius: number; outX: number; outZ: number }[] = [];
  /** Share of the visible pond without ice or stone (for tests). */
  private open = 1;

  constructor(
    private readonly habitat: PondHabitat,
    shared: UnderwaterShadingUniforms,
    snow: SnowUniforms,
    underwaterTexture: THREE.Texture,
  ) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: ICE_VERTEX,
      fragmentShader: ICE_FRAGMENT,
      uniforms: {
        ...shared,
        uAmbient: snow.uAmbient,
        uSun: snow.uSun,
        uUnderwaterMap: { value: underwaterTexture },
        uIce: { value: null },
        uIceFrost: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    // On the water, under everything that floats on it or stands out of it.
    this.mesh.renderOrder = 11;
    this.mesh.visible = false;
  }

  public get openShare(): number {
    return this.open;
  }

  public setUnderwaterTexture(texture: THREE.Texture): void {
    this.material.uniforms.uUnderwaterMap.value = texture;
  }

  /** There is ice in winter only: for the rest of the year neither mesh nor painting exists. */
  public setSeason(season: PondSeason, bounds: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    this.season = season;
    this.sync(bounds, fountain);
  }

  /** Freezes the shore anew after the habitat was re-laid. */
  public sync(bounds: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    const { uIce } = this.material.uniforms;
    const winter = this.season === 'winter';
    const version = winter ? this.habitat.version : -1;
    if (this.version === version) return;
    this.version = version;
    this.mesh.geometry.dispose();
    this.mesh.visible = winter;
    if (!winter) {
      (uIce.value as THREE.Texture | null)?.dispose();
      uIce.value = null;
      this.mesh.geometry = new THREE.BufferGeometry();
      this.depth = this.way = new Float32Array(0);
      this.open = 1;
      return;
    }
    uIce.value ??= createIceTexture();
    this.mesh.geometry = this.freeze(bounds, fountain);
  }

  /** Clearer in a warm noon sun, hard and white in the cold: at dawn, at night, in snow. */
  public applyMood(atm: AtmosphereState): void {
    const warm = THREE.MathUtils.smoothstep(atm.sunElevation, 0.5, 0.95) * (1 - atm.cloudCover) * (1 - atm.nightFactor);
    this.material.uniforms.uIceFrost.value = 1 - CFG.thaw * warm;
  }

  /** The ice at a place on the water, `null` where there is none anywhere (`out` is reused). */
  public at(x: number, z: number): Readonly<IceSpot> | null {
    const { depth, columns, rows, spot } = this;
    if (depth.length === 0) return null;
    const gx = THREE.MathUtils.clamp((x - this.x0) / CFG.cell, 1, columns - 2.001);
    const gz = THREE.MathUtils.clamp((z - this.z0) / CFG.cell, 1, rows - 2.001);
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const tx = gx - ix;
    const tz = gz - iz;
    const k = iz * columns + ix;
    const [a, b, c, d] = [depth[k], depth[k + 1], depth[k + columns], depth[k + columns + 1]];
    spot.depth = (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
    // Downhill, over a stretch wide enough to look past single cells. Stones are uphill.
    const field = spot.depth > 0 ? this.way : depth;
    const here = field[k];
    if (this.way[k] === Infinity) {
      // On a stone: down the side from which the way is shortest.
      let nearest = Infinity;
      for (const stone of this.stones) {
        const off = Math.hypot(x - stone.x, z - stone.z) - stone.radius;
        if (off >= nearest) continue;
        nearest = off;
        spot.outX = stone.outX;
        spot.outZ = stone.outZ;
      }
      return spot;
    }
    const wide = 2;
    const read = (col: number, row: number): number => {
      const value = field[THREE.MathUtils.clamp(row, 0, rows - 1) * columns + THREE.MathUtils.clamp(col, 0, columns - 1)];
      return value < CLOSED ? value : here + wide * CFG.cell;
    };
    const dx = read(ix - wide, iz) + read(ix - wide, iz + 1) - read(ix + 1 + wide, iz) - read(ix + 1 + wide, iz + 1);
    const dz = read(ix, iz - wide) + read(ix + 1, iz - wide) - read(ix, iz + 1 + wide) - read(ix + 1, iz + 1 + wide);
    const length = Math.hypot(dx, dz);
    if (length > 1e-5) {
      spot.outX = dx / length;
      spot.outZ = dz / length;
    } else {
      // On a watershed: toward the middle of the pond.
      const away = Math.hypot(x, z) || 1;
      spot.outX = -x / away;
      spot.outZ = -z / away;
    }
    return spot;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.material.uniforms.uIce.value as THREE.Texture | null)?.dispose();
    this.material.dispose();
  }

  private freeze(bounds: PondBounds, fountain: Readonly<FountainDisturbance>): THREE.BufferGeometry {
    const cell = CFG.cell;
    const border = 3 * cell;
    const half = Math.max(bounds.topHalfWidth, bounds.bottomHalfWidth) + border;
    this.x0 = -half;
    this.z0 = bounds.topZ - border;
    const columns = (this.columns = Math.ceil((2 * half) / cell) + 1);
    const rows = (this.rows = Math.ceil((bounds.bottomZ - bounds.topZ + 2 * border) / cell) + 1);
    const ice = this.lay(bounds, fountain);

    // The mesh: every cell that has some of it, a little beyond the edge.
    const position: number[] = [];
    const edge: number[] = [];
    const banked: number[] = [];
    const away: number[] = [];
    const index: number[] = [];
    const number = new Int32Array(columns * rows).fill(-1);
    const vertex = (col: number, row: number): number => {
      const k = row * columns + col;
      if (number[k] < 0) {
        number[k] = edge.length;
        position.push(this.x0 + col * cell, CFG.height, this.z0 + row * cell);
        edge.push(ice[k]);
        banked.push(this.banked[k]);
        const left = ice[row * columns + Math.max(col - 1, 0)];
        const right = ice[row * columns + Math.min(col + 1, columns - 1)];
        const far = ice[Math.max(row - 1, 0) * columns + col];
        const near = ice[Math.min(row + 1, rows - 1) * columns + col];
        away.push(left - right, far - near);
      }
      return number[k];
    };
    for (let row = 0; row < rows - 1; row++) {
      for (let col = 0; col < columns - 1; col++) {
        const k = row * columns + col;
        if (Math.max(ice[k], ice[k + 1], ice[k + columns], ice[k + columns + 1]) <= SKIRT) continue;
        const [a, b, c, d] = [vertex(col, row), vertex(col + 1, row), vertex(col, row + 1), vertex(col + 1, row + 1)];
        index.push(a, c, b, b, c, d);
      }
    }
    this.measure(ice, bounds, fountain);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geo.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 1));
    geo.setAttribute('aBank', new THREE.Float32BufferAttribute(banked, 1));
    geo.setAttribute('aAway', new THREE.Float32BufferAttribute(away, 2));
    geo.setIndex(index);
    return geo;
  }

  /** How frozen the water is over the grid: above 0 ice, 1 where it holds on to stone or bank. */
  private lay(bounds: PondBounds, fountain: Readonly<FountainDisturbance>): Float32Array {
    const { columns, rows } = this;
    const { collar, exposed, bank, blend, scallop, scallopSize, fountainClear, fountainBlend } = CFG;
    const ice = new Float32Array(columns * rows).fill(-1);
    this.banked = new Float32Array(columns * rows);
    const stones = this.habitat.rocks
      .filter(({ rock }) => rock.kind === 'shoreline')
      .map((inst) => ({ inst, outline: waterline(inst) }));
    const cells = new Map<number, readonly [number, number]>();
    const plunge = fountain.plungeRadius * fountainClear;

    for (let row = 0; row < rows; row++) {
      const z = this.z0 + row * CFG.cell;
      const side = pondHalfWidthAtZ(bounds, z);
      for (let col = 0; col < columns; col++) {
        const x = this.x0 + col * CFG.cell;
        const toPlunge = Math.hypot(x - fountain.impactX, z - fountain.impactZ);
        if (toPlunge < plunge) continue;

        let sum = 0;
        let highest = -1;
        const add = (gap: number, width: number): void => {
          const s = Math.max(-1, 1 - gap / width);
          if (s <= -1) return;
          // Where two shelves meet they have grown together.
          sum += Math.exp(s / blend);
          highest = Math.max(highest, s);
        };
        for (const { inst, outline } of stones) {
          const dx = x - inst.rock.x;
          const dz = z - inst.rock.z;
          const dist = Math.hypot(dx, dz);
          if (dist > inst.rock.radius * 1.6 + collar[1] * 2) continue;
          const angle = (Math.atan2(dz, dx) / (Math.PI * 2) + 1) * RAYS;
          const from = Math.floor(angle);
          const rim = THREE.MathUtils.lerp(outline[from % RAYS], outline[(from + 1) % RAYS], angle - from);
          if (rim <= 0) continue;
          const [ux, uz] = dist > 1e-4 ? [dx / dist, dz / dist] : [1, 0];
          // Toward the open pond the water wears it back, in places down to the bare stone.
          const middle = Math.hypot(inst.rock.x, inst.rock.z) || 1;
          const open = -(ux * inst.rock.x + uz * inst.rock.z) / middle;
          const width =
            widthAt(inst.rock.x + ux * rim, inst.rock.z + uz * rim, collar) *
            THREE.MathUtils.lerp(1.15, exposed, THREE.MathUtils.smoothstep(open + 0.5 * fbm3(ux * 1.3 + inst.rock.x, 2.5, uz * 1.3 + inst.rock.z, NOISE_SEED, 2), -0.35, 0.6));
          // It thins out before it ends, or a straight cut would show.
          if (width > LEAST_WIDTH) add(dist - rim + LEAST_WIDTH * (1 - THREE.MathUtils.smoothstep(width, LEAST_WIDTH, 2 * LEAST_WIDTH)), width);
        }
        const roundStones = sum;
        for (const [gap, widths, along] of [
          [side + x, bank.left, z],
          [z - bounds.topZ, bank.top, x],
          [bounds.bottomZ - z, bank.bottom, x + 31],
        ] as const) {
          if (gap > widths[1] * 2) continue;
          const width = widthAt(along, widths === bank.left ? 7.3 : 19.1, widths);
          // Out of sight it goes on: at the edge of the picture it is ice still, without a crust.
          if (width > LEAST_BANK) add(gap + 0.24 * width + 1.5 * LEAST_BANK * (1 - THREE.MathUtils.smoothstep(width, LEAST_BANK, 3 * LEAST_BANK)), width);
        }
        if (highest <= -1) continue;
        const joined = Math.min(blend * Math.log(sum), highest + blend);
        // Lobes, one round each seed of ice, with notches between them.
        const lobes = scallop * (0.45 - nearestSeed(x / scallopSize, z / scallopSize, cells));
        // The nearer to the falling water, the less of it.
        const calm = THREE.MathUtils.smoothstep(toPlunge, plunge, plunge + fountainBlend);
        this.banked[row * columns + col] = 1 - roundStones / sum;
        ice[row * columns + col] = joined + lobes * (1 - THREE.MathUtils.smoothstep(joined, 0.5, 1)) - 1.6 * (1 - calm);
      }
    }
    this.dropCrumbs(ice);
    return ice;
  }

  /** Bits too small to be a piece of ice, left over between the lobes, melt. */
  private dropCrumbs(ice: Float32Array): void {
    const { columns } = this;
    const seen = new Uint8Array(ice.length);
    for (let first = 0; first < ice.length; first++) {
      if (seen[first] || ice[first] <= SKIRT) continue;
      const piece = [first];
      seen[first] = 1;
      let frozen = 0;
      for (let i = 0; i < piece.length; i++) {
        const k = piece[i];
        if (ice[k] > 0) frozen++;
        for (const next of [k - 1, k + 1, k - columns, k + columns]) {
          if (next < 0 || next >= ice.length || seen[next] || ice[next] <= SKIRT) continue;
          seen[next] = 1;
          piece.push(next);
        }
      }
      if (frozen * CFG.cell ** 2 < CFG.crumb) for (const k of piece) ice[k] = -1;
    }
  }

  /** Works out for every cell how far it is to the edge of the ice, and how much water is open. */
  private measure(ice: Float32Array, bounds: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    const { columns, rows } = this;
    // Open is what can be reached from the middle of the pond: a hole in a shelf is not.
    const open = new Uint8Array(columns * rows);
    const middle = this.findOpen(ice);
    const queue = middle >= 0 ? [middle] : [];
    if (middle >= 0) open[middle] = 1;
    while (queue.length > 0) {
      const k = queue.pop()!;
      const col = k % columns;
      for (const next of [col > 0 ? k - 1 : -1, col < columns - 1 ? k + 1 : -1, k - columns, k + columns]) {
        if (next < 0 || next >= open.length || open[next] || ice[next] > 0) continue;
        open[next] = 1;
        queue.push(next);
      }
    }

    const onIce = new Float32Array(columns * rows);
    const onWater = new Float32Array(columns * rows);
    const way = (this.way = new Float32Array(columns * rows).fill(CLOSED - 1));
    let water = 0;
    let all = 0;
    for (let k = 0; k < open.length; k++) {
      onIce[k] = open[k] ? 0 : CFG.reach;
      onWater[k] = open[k] ? CFG.reach : 0;
      const x = this.x0 + (k % columns) * CFG.cell;
      const z = this.z0 + Math.floor(k / columns) * CFG.cell;
      if (z < bounds.topZ || z > bounds.bottomZ || Math.abs(x) > pondHalfWidthAtZ(bounds, z)) continue;
      const { u, v } = pondNormFromXZ(bounds, x, z, this.norm);
      if (open[k] && Math.max(Math.abs(u), Math.abs(v)) < CFG.outWithin) way[k] = 0;
      all++;
      water += open[k];
    }
    this.open = water / Math.max(all, 1);
    // No way leads through a stone.
    const { stoneCenterX, stoneCenterZ, stoneRadius } = fountain;
    this.stones.length = 0;
    for (const { x, z, radius } of [...this.habitat.getShorelineColliders(), { x: stoneCenterX, z: stoneCenterZ, radius: stoneRadius }]) {
      this.stones.push({ x, z, radius, outX: 0, outZ: 0 });
      const reach = radius + 0.06;
      for (let row = Math.max(0, Math.ceil((z - reach - this.z0) / CFG.cell)); row < rows && this.z0 + row * CFG.cell < z + reach; row++) {
        for (let col = Math.max(0, Math.ceil((x - reach - this.x0) / CFG.cell)); col < columns && this.x0 + col * CFG.cell < x + reach; col++) {
          if (Math.hypot(this.x0 + col * CFG.cell - x, this.z0 + row * CFG.cell - z) < reach) way[row * columns + col] = Infinity;
        }
      }
    }
    // Round corners it takes more than one sweep.
    for (let i = 0; i < 4; i++) spreadDistance(way, columns, rows);
    for (const stone of this.stones) {
      let shortest = Infinity;
      for (let i = 0; i < 48; i++) {
        const [outX, outZ] = [Math.cos((i * Math.PI) / 24), Math.sin((i * Math.PI) / 24)];
        const col = Math.round((stone.x + outX * (stone.radius + 0.12) - this.x0) / CFG.cell);
        const row = Math.round((stone.z + outZ * (stone.radius + 0.12) - this.z0) / CFG.cell);
        if (col < 0 || row < 0 || col >= columns || row >= rows || way[row * columns + col] >= shortest) continue;
        shortest = way[row * columns + col];
        stone.outX = outX;
        stone.outZ = outZ;
      }
    }
    spreadDistance(onIce, columns, rows);
    spreadDistance(onWater, columns, rows);
    this.depth = new Float32Array(columns * rows);
    for (let k = 0; k < open.length; k++) this.depth[k] = onIce[k] - onWater[k];
  }

  /** An open cell as near to the middle of the pond as can be. */
  private findOpen(ice: Float32Array): number {
    let best = Infinity;
    let found = -1;
    for (let k = 0; k < ice.length; k++) {
      if (ice[k] > 0) continue;
      const x = this.x0 + (k % this.columns) * CFG.cell;
      const z = this.z0 + Math.floor(k / this.columns) * CFG.cell;
      const away = x * x + z * z;
      if (away >= best) continue;
      best = away;
      found = k;
    }
    return found;
  }
}

/** How far a boulder reaches from its middle in each direction, right where the water meets it (0: not at all). */
function waterline({ rock, geometry }: RockInstance): Float32Array {
  const out = new Float32Array(RAYS);
  const pos = geometry.attributes.position as THREE.BufferAttribute;
  const index = geometry.index!;
  const cross: number[] = [];
  for (let t = 0; t < index.count; t += 3) {
    cross.length = 0;
    for (let e = 0; e < 3; e++) {
      const a = index.getX(t + e);
      const b = index.getX(t + ((e + 1) % 3));
      const ya = pos.getY(a) + rock.baseY;
      const yb = pos.getY(b) + rock.baseY;
      if (ya > 0 === yb > 0) continue;
      const s = ya / (ya - yb);
      cross.push(THREE.MathUtils.lerp(pos.getX(a), pos.getX(b), s), THREE.MathUtils.lerp(pos.getZ(a), pos.getZ(b), s));
    }
    if (cross.length < 4) continue;
    for (let i = 0; i <= 6; i++) {
      const x = THREE.MathUtils.lerp(cross[0], cross[2], i / 6);
      const z = THREE.MathUtils.lerp(cross[1], cross[3], i / 6);
      const ray = Math.round((Math.atan2(z, x) / (Math.PI * 2) + 1) * RAYS) % RAYS;
      out[ray] = Math.max(out[ray], Math.hypot(x, z));
    }
  }
  // A direction no triangle fell into lies between its neighbours.
  for (let i = 0; i < RAYS; i++) {
    if (out[i] === 0) out[i] = 0.5 * (out[(i + RAYS - 1) % RAYS] + out[(i + 1) % RAYS]);
  }
  return out;
}

/** Width of the shelf at a place on the rim it is frozen to, wandering between `narrow` and `wide`. */
function widthAt(x: number, z: number, [narrow, wide]: readonly [number, number]): number {
  const share = 0.5 + 0.9 * fbm3(x * CFG.widthScale, 0.5, z * CFG.widthScale, NOISE_SEED, 2);
  return THREE.MathUtils.lerp(narrow, wide, THREE.MathUtils.clamp(share, 0, 1));
}

/** Distance to the nearest of the seeds strewn one per cell (cells). */
function nearestSeed(x: number, z: number, seeds: Map<number, readonly [number, number]>): number {
  const col = Math.floor(x);
  const row = Math.floor(z);
  let best = 9;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      const key = (col + i + 512) * 1024 + row + j + 512;
      let seed = seeds.get(key);
      if (!seed) {
        const rng = createRng(key * 7 + NOISE_SEED);
        rng();
        seed = [col + i + 0.15 + 0.7 * rng(), row + j + 0.15 + 0.7 * rng()];
        seeds.set(key, seed);
      }
      best = Math.min(best, Math.hypot(x - seed[0], z - seed[1]));
    }
  }
  return best;
}

/** Turns "0 here, far elsewhere" into the distance to the nearest 0 (world units), never through an `Infinity`. */
function spreadDistance(field: Float32Array, columns: number, rows: number): void {
  const straight = CFG.cell;
  const across = CFG.cell * Math.SQRT2;
  const relax = (k: number, col: number, row: number, dc: number, dr: number, step: number): void => {
    const c = col + dc;
    const r = row + dr;
    if (c < 0 || r < 0 || c >= columns || r >= rows) return;
    const past = field[r * columns + c] + step;
    if (past < field[k] && field[k] !== Infinity) field[k] = past;
  };
  for (const way of [1, -1]) {
    const last = field.length - 1;
    for (let n = 0; n <= last; n++) {
      const k = way > 0 ? n : last - n;
      const col = k % columns;
      const row = (k - col) / columns;
      relax(k, col, row, -way, 0, straight);
      relax(k, col, row, 0, -way, straight);
      relax(k, col, row, -way, -way, across);
      relax(k, col, row, way, -way, across);
    }
  }
}
