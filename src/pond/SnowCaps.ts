import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import { SNOW_GLOW, SNOW_GLSL } from '../utils/snowShadingGlsl';
import { UNDERWATER_SHADING_GLSL, type UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { fbm3 } from './rockGeometry';

const { caps: CFG, snow: SNOW } = POND_CONFIG.winter;
const NOISE_SEED = 907;

/** What snow needs to know of the light, beside the pond floor's uniforms: one set for all snow. */
export interface SnowUniforms {
  [name: string]: THREE.IUniform;
  /** Skylight and sunlight of the surface scene (colour × intensity). */
  uAmbient: THREE.IUniform<THREE.Color>;
  uSun: THREE.IUniform<THREE.Color>;
  /** Depth of the snow (share of `winter.caps.thickness`). */
  uSnowAccum: THREE.IUniform<number>;
}

const SNOW_VERTEX = /* glsl */ `
  attribute vec3 aLift; // from the stone to the top of the snow at full depth
  attribute float aSnowEdge;
  attribute float aOcc;

  uniform float uSnowAccum;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vSnowEdge;
  varying float vOcc;

  void main() {
    vec4 world = modelMatrix * vec4(position + aLift * uSnowAccum, 1.0);
    vWorldPos = world.xyz;
    vNormal = mat3(modelMatrix) * normal;
    vSnowEdge = aSnowEdge;
    vOcc = aOcc;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const SNOW_FRAGMENT = /* glsl */ `
  precision highp float;
  ${UNDERWATER_SHADING_GLSL}
  ${SNOW_GLSL}

  uniform vec3 uAmbient;
  uniform vec3 uSun;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vSnowEdge;
  varying float vOcc;

  // How the snow's surface leans here and there.
  vec3 looseness(vec3 q, vec3 w) {
    return texture2D(uNoiseTex, q.xz).gba * w.y + texture2D(uNoiseTex, q.zy + 0.41).bag * w.x
      + texture2D(uNoiseTex, q.xy + 0.73).agb * w.z - 0.5;
  }

  void main() {
    vec3 p = vWorldPos;
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - p);
    vec3 L = normalize(uSunDir);

    // Soft drifts, and the grain of the snow itself: seen from three sides, or it smears into
    // streaks down the steep flanks.
    vec3 w = N * N;
    w *= w;
    w /= w.x + w.y + w.z;
    vec3 lumps = looseness(p * ${f(CFG.reliefScale)}, w);
    vec3 grain = looseness(p * ${f(CFG.grainScale)} + 0.37, w);
    vec3 n = normalize(N + lumps * ${f(CFG.relief)} + grain * ${f(CFG.grain)});

    vec3 slanted = slantedSun(L);
    vec3 sun = uSun * mix(1.0, cloudSunMaskAt(p.xz), 0.6);
    // Its rim lies in the crease against the dark stone, its hollows see less of the sky.
    float open = mix(${f(CFG.crease)}, 1.0, smoothstep(0.0, ${f(CFG.creaseWidth)}, vSnowEdge)) * mix(0.82, 1.0, vOcc);
    vec3 col = snowLight(n, snowWrap(n, slanted), uAmbient, sun, open, ${SNOW_GLOW});
    // Between the grains it is a little darker and bluer, in full sun too.
    float pit = 1.0 - smoothstep(-0.32, 0.2, 0.4 * lumps.y + 0.6 * grain.x);
    col *= 1.0 - pit * (1.0 - 0.5 * uNight) * vec3(${CFG.pits.map(f).join(', ')});
    col += snowSparkle(p.xz, n, V, slanted) * sun * 0.31831;
    col += snowSparkle(p.xz + 3.7, n, V, LAMP_DIR) * uLampColor * (uLampLevel * LAMP_SURFACE * ${f(SNOW.sparkleLamp)});

    gl_FragColor = vec4(col, 1.0);
  }
`;

/** Snow lying on stones and on the bamboo: `buildSnowCapGeometry()` and any mesh with the same attributes. */
export function createSnowCapMaterial(shared: UnderwaterShadingUniforms, snow: SnowUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SNOW_VERTEX,
    fragmentShader: SNOW_FRAGMENT,
    uniforms: { ...shared, ...snow },
  });
}

/** One stone that snow can lie on: part of a mesh. Water is at y = 0. */
export interface SnowGround {
  readonly position: THREE.BufferAttribute;
  readonly normal: THREE.BufferAttribute;
  readonly occlusion: ArrayLike<number>;
  /** Gets, per point of the mesh, how near its snow is: 1 at the rim and under it .. 0 far away. */
  readonly frost: THREE.BufferAttribute;
  readonly index: THREE.BufferAttribute;
  /** Its triangles: first index and number of indices. */
  readonly from: number;
  readonly count: number;
  /** Its radius on the waterline and height above the water. */
  readonly radius: number;
  readonly height: number;
}

export interface SnowCapOptions {
  /** Height of the wet band above the water. */
  readonly wetLine: number;
  /** Where falling water strikes the pond: its splashes keep the stones round it bare. */
  readonly wetted?: readonly { readonly x: number; readonly z: number; readonly radius: number }[];
}

/**
 * Snow as a real body lying on the stones: a cushion with a round lip, thicker in the hollows, its
 * rim tucked into the rock. One merged mesh (`position` on the stone, `aLift` up to the snow).
 *
 * The outline is the zero line of a field (too steep, too close to the water or to the fountain's
 * splashes: no snow), cut exactly through the stone's triangles; the height grows with the
 * distance from that line, so every cushion has the same soft lip however the stone is shaped.
 */
export function buildSnowCapGeometry(grounds: readonly SnowGround[], options: SnowCapOptions): THREE.BufferGeometry {
  const merged = { position: [] as number[], lift: [] as number[], normal: [] as number[], edge: [] as number[], occ: [] as number[], index: [] as number[] };
  for (const ground of grounds) {
    const patch = new SnowPatch(ground, options);
    const first = merged.edge.length;
    merged.position.push(...patch.position);
    merged.lift.push(...patch.lift);
    merged.normal.push(...patch.normal);
    merged.edge.push(...patch.edge);
    merged.occ.push(...patch.occ);
    for (const i of patch.index) merged.index.push(first + i);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(merged.position, 3));
  geo.setAttribute('aLift', new THREE.Float32BufferAttribute(merged.lift, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(merged.normal, 3));
  geo.setAttribute('aSnowEdge', new THREE.Float32BufferAttribute(merged.edge, 1));
  geo.setAttribute('aOcc', new THREE.Float32BufferAttribute(merged.occ, 1));
  geo.setIndex(merged.index);
  return geo;
}

/** The snow on one stone. */
class SnowPatch {
  public readonly position: number[] = [];
  public readonly lift: number[] = [];
  public normal: number[] = [];
  /** 0 at its rim .. 1 where it is full. */
  public readonly edge: number[] = [];
  public readonly occ: number[] = [];
  public readonly index: number[] = [];

  /** The stone's own normals, and the field whose zero line is the rim. */
  private readonly stoneNormal: number[] = [];
  private field: number[] = [];
  /** Which of the mesh's points went into this patch, and as which. */
  private readonly taken = new Map<number, number>();

  constructor(ground: SnowGround, options: SnowCapOptions) {
    const triangles = this.takeStone(ground, options);
    const fine = this.subdivide(triangles);
    this.smoothField(fine, CFG.outlineSmooth);
    this.tearOutline(ground);
    this.dustStone(ground, options);
    this.cutAtRim(fine);
    this.pileUp(ground);
    this.dropLoose();
  }

  /** Copies the stone's upper part and works out where snow can stay. */
  private takeStone(ground: SnowGround, options: SnowCapOptions): number[] {
    const { position, normal, occlusion, index, from, count } = ground;
    // Low stones hardly rise out of the wet band: there it reaches further down.
    const melt = Math.min(options.wetLine + CFG.aboveWet, ground.height * CFG.lowStone);
    const take = (k: number): number => {
      const known = this.taken.get(k);
      if (known !== undefined) return known;
      const id = this.occ.length;
      const px = position.getX(k);
      const py = position.getY(k);
      const pz = position.getZ(k);
      const n = [normal.getX(k), normal.getY(k), normal.getZ(k)];
      this.position.push(px, py, pz);
      this.stoneNormal.push(...n);
      this.occ.push(occlusion[k]);
      const slope = (n[1] - CFG.slopeFrom) / (CFG.slopeFull - CFG.slopeFrom);
      let field = softMin(slope, (py - melt) / CFG.meltBand);
      for (const spot of options.wetted ?? []) {
        const away = Math.hypot(px - spot.x, pz - spot.z) / spot.radius;
        field = softMin(field, (away - CFG.plungeFrom) / (CFG.plungeTo - CFG.plungeFrom));
      }
      this.field.push(field);
      this.taken.set(k, id);
      return id;
    };
    const triangles: number[] = [];
    for (let t = from; t < from + count; t += 3) {
      const a = index.getX(t);
      const b = index.getX(t + 1);
      const c = index.getX(t + 2);
      if (Math.max(position.getY(a), position.getY(b), position.getY(c)) < 0) continue;
      triangles.push(take(a), take(b), take(c));
    }
    return triangles;
  }

  /** A new point on the edge a–b. */
  private between(a: number, b: number, t: number): number {
    const id = this.occ.length;
    const mix = (list: number[], size: number): void => {
      for (let k = 0; k < size; k++) list.push(list[a * size + k] * (1 - t) + list[b * size + k] * t);
    };
    mix(this.position, 3);
    mix(this.stoneNormal, 3);
    mix(this.occ, 1);
    mix(this.field, 1);
    return id;
  }

  /** Every triangle in four, so that the lip is round. */
  private subdivide(triangles: readonly number[]): number[] {
    const middles = new Map<number, number>();
    const middle = (a: number, b: number): number => {
      const key = edgeKey(a, b);
      let id = middles.get(key);
      if (id === undefined) {
        id = this.between(a, b, 0.5);
        middles.set(key, id);
      }
      return id;
    };
    const out: number[] = [];
    for (let t = 0; t < triangles.length; t += 3) {
      const a = triangles[t];
      const b = triangles[t + 1];
      const c = triangles[t + 2];
      if (Math.max(this.field[a], this.field[b], this.field[c]) < -1) continue;
      const ab = middle(a, b);
      const bc = middle(b, c);
      const ca = middle(c, a);
      out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    return out;
  }

  private smoothField(triangles: readonly number[], passes: number): void {
    const around = neighbours(this.occ.length, triangles);
    for (let pass = 0; pass < passes; pass++) {
      this.field = this.field.map((own, i) => {
        if (around[i].length === 0) return own;
        let sum = 0;
        for (const j of around[i]) sum += this.field[j];
        return 0.4 * own + (0.6 * sum) / around[i].length;
      });
    }
  }

  /** Bays and tongues along the rim, or it would follow the flat faces the stone is cut from. */
  private tearOutline(ground: SnowGround): void {
    const amount = CFG.outlineRagged * Math.min(1, ground.height / CFG.raggedFrom);
    const scale = CFG.outlineScale;
    this.field = this.field.map((own, i) => {
      const [px, py, pz] = [this.position[i * 3], this.position[i * 3 + 1], this.position[i * 3 + 2]];
      return own + amount * fbm3(px * scale, py * scale * 0.7, pz * scale, NOISE_SEED, 3);
    });
  }

  /** Tells the stone where powder lies on it: round the snow, but not where water drips. */
  private dustStone({ frost, position }: SnowGround, { wetted = [] }: SnowCapOptions): void {
    this.taken.forEach((id, k) => {
      let powder = THREE.MathUtils.clamp(1 + this.field[id] / CFG.powderReach, 0, 1);
      for (const { x, z, radius } of wetted) {
        powder *= THREE.MathUtils.smoothstep(Math.hypot(position.getX(k) - x, position.getZ(k) - z) / radius, CFG.plungeFrom, 1.1);
      }
      frost.setX(k, powder);
    });
    frost.needsUpdate = true;
  }

  /** Keeps what lies inside the zero line of the field. */
  private cutAtRim(triangles: readonly number[]): void {
    const cuts = new Map<number, number>();
    const cut = (a: number, b: number): number => {
      const key = edgeKey(a, b);
      let id = cuts.get(key);
      if (id === undefined) {
        id = this.between(a, b, this.field[a] / (this.field[a] - this.field[b]));
        this.field[id] = 0;
        cuts.set(key, id);
      }
      return id;
    };
    for (let t = 0; t < triangles.length; t += 3) {
      const corners = [triangles[t], triangles[t + 1], triangles[t + 2]];
      const ring: number[] = [];
      for (let k = 0; k < 3; k++) {
        const a = corners[k];
        const b = corners[(k + 1) % 3];
        const inside = this.field[a] > 0;
        if (inside) ring.push(a);
        if (inside !== this.field[b] > 0) ring.push(cut(a, b));
      }
      for (let k = 2; k < ring.length; k++) this.index.push(ring[0], ring[k - 1], ring[k]);
    }
  }

  /** Raises the snow: a round lip along the rim, drifts and hollows on top. */
  private pileUp(ground: SnowGround): void {
    const { position, stoneNormal, lift, edge, occ } = this;
    const count = occ.length;
    const around = neighbours(count, this.index);
    const lerp = THREE.MathUtils.lerp;
    const broad = THREE.MathUtils.smoothstep(ground.radius, CFG.radius[0], CFG.radius[1]);
    const thickness = lerp(CFG.thickness[0], CFG.thickness[1], broad);
    const lipWidth = thickness * CFG.lipWidth;

    // How far it is from here to the rim, along the stone.
    const away = new Float32Array(count).fill(lipWidth);
    for (let i = 0; i < count; i++) if (this.field[i] <= 0) away[i] = 0;
    for (let changed = true, pass = 0; changed && pass < 32; pass++) {
      changed = false;
      for (let i = 0; i < count; i++) {
        for (const j of around[i]) {
          const step = Math.hypot(
            position[i * 3] - position[j * 3],
            position[i * 3 + 1] - position[j * 3 + 1],
            position[i * 3 + 2] - position[j * 3 + 2],
          );
          if (away[j] + step < away[i] - 1e-6) {
            away[i] = away[j] + step;
            changed = true;
          }
        }
      }
    }

    let top = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const [px, py, pz] = [position[i * 3], position[i * 3 + 1], position[i * 3 + 2]];
      const drift = lerp(
        CFG.driftLeast,
        1,
        THREE.MathUtils.clamp(0.5 + 0.9 * fbm3(px * CFG.driftScale, py * CFG.driftScale, pz * CFG.driftScale, NOISE_SEED + 5, CFG.driftOctaves), 0, 1),
      );
      const near = 1 - away[i] / lipWidth;
      const load = 1 - near * near;
      edge.push(load);
      const height = away[i] > 0 ? thickness * drift * Math.pow(load, CFG.lip) : -CFG.tuck;
      const nx = stoneNormal[i * 3] * (1 - CFG.upright);
      const ny = stoneNormal[i * 3 + 1] * (1 - CFG.upright) + CFG.upright;
      const nz = stoneNormal[i * 3 + 2] * (1 - CFG.upright);
      const l = height / Math.max(Math.hypot(nx, ny, nz), 1e-4);
      top[i * 3] = px + nx * l;
      top[i * 3 + 1] = py + ny * l;
      top[i * 3 + 2] = pz + nz * l;
    }
    // Snow lies softer than the stone under it: hollows are filled, edges rounded off.
    for (let pass = 0; pass < CFG.pillowSmooth; pass++) {
      const next = top.slice();
      for (let i = 0; i < count; i++) {
        if (away[i] === 0 || around[i].length === 0) continue;
        for (let k = 0; k < 3; k++) {
          let sum = 0;
          for (const j of around[i]) sum += top[j * 3 + k];
          next[i * 3 + k] = lerp(top[i * 3 + k], sum / around[i].length, 0.5);
        }
        // Never into the stone.
        const least = position[i * 3 + 1] + thickness * CFG.driftLeast * 0.5 * Math.pow(edge[i], CFG.lip);
        next[i * 3 + 1] = Math.max(next[i * 3 + 1], least);
      }
      top = next;
    }
    for (let i = 0; i < count * 3; i++) lift.push(top[i] - position[i]);
    this.normal = smoothNormals(top, this.index);
  }

  /** Forgets the points that no triangle uses. */
  private dropLoose(): void {
    const kept = new Int32Array(this.occ.length).fill(-1);
    let count = 0;
    for (let k = 0; k < this.index.length; k++) {
      const i = this.index[k];
      if (kept[i] < 0) kept[i] = count++;
      this.index[k] = kept[i];
    }
    const keep = (list: number[], size: number): void => {
      const old = list.slice();
      list.length = count * size;
      kept.forEach((to, i) => {
        if (to >= 0) for (let k = 0; k < size; k++) list[to * size + k] = old[i * size + k];
      });
    };
    keep(this.position, 3);
    keep(this.lift, 3);
    keep(this.normal, 3);
    keep(this.edge, 1);
    keep(this.occ, 1);
  }
}

const softMin = (a: number, b: number): number => {
  const h = THREE.MathUtils.clamp(0.5 + (0.5 * (b - a)) / CFG.blend, 0, 1);
  return b * (1 - h) + a * h - CFG.blend * h * (1 - h);
};

/** One number for the edge between two points, whichever way round. */
const edgeKey = (a: number, b: number): number => Math.min(a, b) * 65536 + Math.max(a, b);

function neighbours(count: number, triangles: readonly number[]): number[][] {
  const around: number[][] = Array.from({ length: count }, () => []);
  const link = (a: number, b: number): void => {
    if (!around[a].includes(b)) around[a].push(b);
    if (!around[b].includes(a)) around[b].push(a);
  };
  for (let t = 0; t < triangles.length; t += 3) {
    link(triangles[t], triangles[t + 1]);
    link(triangles[t + 1], triangles[t + 2]);
    link(triangles[t + 2], triangles[t]);
  }
  return around;
}

function smoothNormals(points: Float32Array, index: readonly number[]): number[] {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(points, 3));
  geo.setIndex(index as number[]);
  geo.computeVertexNormals();
  return Array.from(geo.attributes.normal.array);
}
