import * as THREE from 'three';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';

/** One elliptical cross-section of a body or limb running along +z. */
export interface Ring {
  z: number;
  /** Half-width, and height above and below the centre line at (`x`, `y`). */
  w: number;
  top: number;
  bottom?: number;
  y?: number;
  x?: number;
}

export interface PartLook {
  readonly bone: number;
  /** Texture coordinates for a vertex at (x, y, z), `around` 0 (top) .. 1 (underside). */
  uv(x: number, y: number, z: number, around: number): readonly [number, number];
  readonly tint?: THREE.Color;
  /** Tint of the underside, blended in below the widest line. */
  readonly belly?: THREE.Color;
  readonly gloss?: number;
  /** Leave the texture where it is for every colour variant (eyes). */
  readonly fixedUv?: boolean;
}

/** Geometry of one animal in the rest space of its bones (rigid parts, joints hidden by overlap). */
export interface CreatureModel {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  /** rgb tint and gloss. */
  readonly tints: Float32Array;
  readonly bones: Uint8Array;
  readonly fixedUv: Uint8Array;
  readonly indices: readonly number[];
}

/** Collects the parts of a `CreatureModel`. */
export class CreatureBuilder {
  private readonly positions: number[] = [];
  private readonly uvs: number[] = [];
  private readonly tints: number[] = [];
  private readonly bones: number[] = [];
  private readonly fixedUv: number[] = [];
  private readonly indices: number[] = [];
  private readonly color = new THREE.Color();

  /** A skin stretched over cross-sections, closed at both ends. */
  public loft(rings: readonly Ring[], segments: number, look: PartLook): this {
    const first = this.bones.length;
    for (const ring of rings) {
      const { w, top } = ring;
      const bottom = ring.bottom ?? top;
      for (let j = 0; j < segments; j++) {
        const a = (j / segments) * Math.PI * 2;
        const s = Math.sin(a);
        this.vertex((ring.x ?? 0) + Math.cos(a) * w, (ring.y ?? 0) + s * (s > 0 ? top : bottom), ring.z, 0.5 - 0.5 * s, look);
      }
    }
    for (let i = 0; i + 1 < rings.length; i++) {
      for (let j = 0; j < segments; j++) {
        const a = first + i * segments + j;
        const b = first + i * segments + ((j + 1) % segments);
        this.indices.push(a, b, a + segments, b, b + segments, a + segments);
      }
    }
    const last = first + (rings.length - 1) * segments;
    for (const [ring, from, flip] of [[rings[0], first, true], [rings[rings.length - 1], last, false]] as const) {
      const tip = this.vertex(ring.x ?? 0, ring.y ?? 0, ring.z, 0.5, look);
      for (let j = 0; j < segments; j++) {
        const a = from + j;
        const b = from + ((j + 1) % segments);
        if (flip) this.indices.push(tip, b, a);
        else this.indices.push(tip, a, b);
      }
    }
    return this;
  }

  /** An ellipsoid. */
  public ball(x: number, y: number, z: number, rx: number, ry: number, rz: number, segments: number, look: PartLook): this {
    const rings: Ring[] = [];
    const steps = Math.max(4, Math.round(segments * 0.7));
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI;
      const r = Math.max(Math.sin(a), 0.02);
      rings.push({ x, y, z: z - Math.cos(a) * rz, w: rx * r, top: ry * r });
    }
    return this.loft(rings, segments, look);
  }

  /** A flat fan of triangles round `points[0]` (webbed feet), seen from both sides. */
  public fan(points: ReadonlyArray<readonly [number, number, number]>, look: PartLook): this {
    const first = this.bones.length;
    for (const [x, y, z] of points) this.vertex(x, y, z, 0.2, look);
    for (let i = 1; i + 1 < points.length; i++) this.indices.push(first, first + i, first + i + 1);
    return this;
  }

  /** Free-form grid of `rows × cols` vertices (shells); `closed` joins the last column to the first. */
  public grid(
    rows: number,
    cols: number,
    closed: boolean,
    at: (row: number, col: number) => readonly [number, number, number],
    look: PartLook,
  ): this {
    const first = this.bones.length;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const [x, y, z] = at(r, c);
        this.vertex(x, y, z, 0, look);
      }
    }
    for (let r = 0; r + 1 < rows; r++) {
      for (let c = 0; c < (closed ? cols : cols - 1); c++) {
        const a = first + r * cols + c;
        const b = first + r * cols + ((c + 1) % cols);
        this.indices.push(a, b, a + cols, b, b + cols, a + cols);
      }
    }
    return this;
  }

  public build(): CreatureModel {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setIndex(this.indices);
    geo.computeVertexNormals();
    const model: CreatureModel = {
      positions: Float32Array.from(this.positions),
      normals: Float32Array.from(geo.attributes.normal.array),
      uvs: Float32Array.from(this.uvs),
      tints: Float32Array.from(this.tints),
      bones: Uint8Array.from(this.bones),
      fixedUv: Uint8Array.from(this.fixedUv),
      indices: this.indices,
    };
    geo.dispose();
    return model;
  }

  private vertex(x: number, y: number, z: number, around: number, look: PartLook): number {
    this.positions.push(x, y, z);
    const [u, v] = look.uv(x, y, z, around);
    this.uvs.push(u, v);
    const c = this.color.set(look.tint ?? 0xffffff);
    if (look.belly) c.lerp(look.belly, THREE.MathUtils.smoothstep(around, 0.5, 0.75));
    this.tints.push(c.r, c.g, c.b, look.gloss ?? 0.5);
    this.bones.push(look.bone);
    this.fixedUv.push(look.fixedUv ? 1 : 0);
    return this.bones.length - 1;
  }
}

const VERTEX = /* glsl */ `
  attribute vec4 aTint;
  attribute float aWho;
  uniform float uWet[CREATURES];
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying vec4 vTint;
  varying float vWet;
  void main() {
    vWorldPos = position;
    vNormal = normal;
    vUv = uv;
    vTint = aTint;
    vWet = uWet[int(aWho + 0.5)];
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;

/** Both passes cut at the waterline: the water plane writes no depth. */
const FRAGMENT = /* glsl */ `
  precision highp float;
  ${FAUNA_LIGHT_GLSL}
  uniform sampler2D uMap;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying vec4 vTint;
  varying float vWet;
  void main() {
    vec3 p = vWorldPos;
    #ifdef SUNKEN
      if (p.y > 0.0) discard;
    #else
      if (p.y < 0.0) discard;
    #endif
    vec3 N = normalize(vNormal);
    if (!gl_FrontFacing) N = -N;
    vec3 albedo = texture2D(uMap, vUv).rgb * vTint.rgb;
    float ao = clamp(N.y * 0.35 + 0.72, 0.34, 1.0);
    #ifdef SUNKEN
      // Wet skin is darker, as above the waterline.
      vec3 col = sunkenLight(albedo * 0.62, p, N, ao, vTint.a * 0.55);
    #else
      float soaked = max(vWet, 1.0 - smoothstep(0.0, 0.05, p.y));
      vec3 col = dryLight(albedo * mix(1.0, 0.66, soaked), p, N, ao, vTint.a * mix(0.25, 0.62, soaked));
    #endif
    gl_FragColor = vec4(col, 1.0);
  }
`;

/** Toes this little under the waterline lie hidden below their pad: not worth a draw call. */
const SUNK = -0.02;

/**
 * All animals of one species in a single world-space mesh, posed on the CPU (rigid bones), so any
 * number of joints costs one draw call. The same geometry is drawn twice: what is above the water
 * in the surface scene, what is below it in the underwater scene (`surfaceMesh`, `sunkenMesh`).
 */
export class CreatureSkin {
  public readonly surfaceMesh: THREE.Mesh;
  public readonly sunkenMesh: THREE.Mesh;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly position: THREE.BufferAttribute;
  private readonly normal: THREE.BufferAttribute;
  private readonly wet: number[];
  /** Lowest and highest point of each animal (Infinity while hidden). */
  private readonly low: Float32Array;
  private readonly high: Float32Array;
  private drawn = false;

  /** `variants`: per animal, shift of its texture (u) and tint. */
  constructor(
    private readonly model: CreatureModel,
    variants: ReadonlyArray<{ readonly shiftU: number; readonly tint: THREE.Color }>,
    private readonly map: THREE.Texture,
    shading: UnderwaterShadingUniforms,
    light: FaunaLight,
  ) {
    const count = variants.length;
    const n = model.bones.length;
    const uv = new Float32Array(count * n * 2);
    const tint = new Float32Array(count * n * 4);
    const who = new Float32Array(count * n);
    const indices: number[] = [];
    variants.forEach((variant, k) => {
      for (let i = 0; i < n; i++) {
        const at = k * n + i;
        uv[at * 2] = model.uvs[i * 2] + (model.fixedUv[i] ? 0 : variant.shiftU);
        uv[at * 2 + 1] = model.uvs[i * 2 + 1];
        const shade = model.fixedUv[i] ? 1 : 0;
        tint[at * 4] = model.tints[i * 4] * (shade || variant.tint.r);
        tint[at * 4 + 1] = model.tints[i * 4 + 1] * (shade || variant.tint.g);
        tint[at * 4 + 2] = model.tints[i * 4 + 2] * (shade || variant.tint.b);
        tint[at * 4 + 3] = model.tints[i * 4 + 3];
        who[at] = k;
      }
      for (const i of model.indices) indices.push(k * n + i);
    });
    this.position = new THREE.BufferAttribute(new Float32Array(count * n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.normal = new THREE.BufferAttribute(new Float32Array(count * n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('normal', this.normal);
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geometry.setAttribute('aTint', new THREE.BufferAttribute(tint, 4));
    this.geometry.setAttribute('aWho', new THREE.BufferAttribute(who, 1));
    this.geometry.setIndex(indices);

    this.wet = new Array<number>(count).fill(0);
    this.low = new Float32Array(count).fill(Infinity);
    this.high = new Float32Array(count).fill(-Infinity);
    const make = (sunken: boolean): THREE.Mesh => {
      const material = new THREE.ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        defines: sunken ? { SUNKEN: 1, CREATURES: count } : { CREATURES: count },
        uniforms: faunaUniforms(shading, light, { uMap: { value: map }, uWet: { value: this.wet } }),
        // Sorted with the koi and leaves by `renderOrder`, although it is opaque.
        transparent: true,
        depthWrite: true,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(this.geometry, material);
      mesh.frustumCulled = false;
      // Under water: over all shadows, before the koi. Above it: on pads, boulders and their shade.
      mesh.renderOrder = sunken ? 18 : 15.5;
      return mesh;
    };
    this.surfaceMesh = make(false);
    this.sunkenMesh = make(true);
  }

  public setWet(who: number, wet: number): void {
    this.wet[who] = wet;
  }

  /** Puts one animal where its bones are. */
  public pose(who: number, bones: readonly THREE.Matrix4[]): void {
    const first = who * this.model.bones.length;
    poseCreature(this.model, bones, this.position.array as Float32Array, this.normal.array as Float32Array, first, SPAN);
    this.low[who] = SPAN[0];
    this.high[who] = SPAN[1];
  }

  public hide(who: number): void {
    if (this.low[who] === Infinity) return;
    const n = this.model.bones.length * 3;
    (this.position.array as Float32Array).fill(0, who * n, (who + 1) * n);
    this.low[who] = Infinity;
    this.high[who] = -Infinity;
  }

  /** Sends this frame's poses to the GPU. */
  public commit(): void {
    this.position.needsUpdate = true;
    this.normal.needsUpdate = true;
    // Both are drawn in the first frame, so their shaders compile at startup.
    this.surfaceMesh.visible = !this.drawn || this.high.some((y) => y > 0);
    this.sunkenMesh.visible = !this.drawn || this.low.some((y) => y < SUNK);
    this.drawn = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.map.dispose();
    (this.surfaceMesh.material as THREE.Material).dispose();
    (this.sunkenMesh.material as THREE.Material).dispose();
  }
}

/** Lowest and highest point of the animal posed last. */
const SPAN: [number, number] = [0, 0];

/** Writes a model's vertices as its bones hold them, from vertex `first` on, and its height span. */
export function poseCreature(
  model: CreatureModel,
  bones: readonly THREE.Matrix4[],
  outP: Float32Array,
  outN: Float32Array,
  first: number,
  span?: [number, number],
): void {
  const { positions, normals, bones: boneOf } = model;
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < boneOf.length; i++) {
    const m = bones[boneOf[i]].elements;
    const at = (first + i) * 3;
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
    outP[at] = m[0] * x + m[4] * y + m[8] * z + m[12];
    outP[at + 1] = wy;
    outP[at + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    if (wy < low) low = wy;
    if (wy > high) high = wy;
    const nx = normals[i * 3];
    const ny = normals[i * 3 + 1];
    const nz = normals[i * 3 + 2];
    // Bones are only ever scaled evenly (the shader normalizes).
    outN[at] = m[0] * nx + m[4] * ny + m[8] * nz;
    outN[at + 1] = m[1] * nx + m[5] * ny + m[9] * nz;
    outN[at + 2] = m[2] * nx + m[6] * ny + m[10] * nz;
  }
  if (!span) return;
  span[0] = low;
  span[1] = high;
}

const AXIS_X = new THREE.Vector3();
const AXIS_Y = new THREE.Vector3();
const AXIS_Z = new THREE.Vector3();

/**
 * Bone starting at `origin` and pointing along (dx, dy, dz), its back turned up. Returns the
 * point `length` further along in `origin`, where the next bone starts.
 */
export function placeBone(
  out: THREE.Matrix4,
  frame: THREE.Matrix4,
  origin: THREE.Vector3,
  dx: number,
  dy: number,
  dz: number,
  length: number,
): void {
  AXIS_Z.set(dx, dy, dz).normalize();
  AXIS_X.set(0, 1, 0).cross(AXIS_Z);
  if (AXIS_X.lengthSq() < 1e-6) AXIS_X.set(1, 0, 0);
  AXIS_X.normalize();
  AXIS_Y.crossVectors(AXIS_Z, AXIS_X);
  out.makeBasis(AXIS_X, AXIS_Y, AXIS_Z).setPosition(origin).premultiply(frame);
  origin.addScaledVector(AXIS_Z, length);
}
