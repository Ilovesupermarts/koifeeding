import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';
import { airborneOrder, CANOPY_ORDER, lensBlurAt } from '../utils/lens';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import {
  beatWings,
  BIRD_BONES,
  createBirdModel,
  dustMask,
  FIRST_WING_BONE,
  isTailBone,
  paintPlumage,
  PLUMAGE_SHIFT,
  poseBird,
  poseWings,
  type BirdKind,
  type BirdPose,
  type WingBeat,
  type WingPose,
} from './birdModel';
import { poseCreature, type CreatureModel } from './creatureMesh';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';
import { LensPictures, type LensLayer } from './lensPictures';

const CFG = POND_CONFIG.fauna.birds;
/** Half the width of a bird's picture (body lengths): spread wings and a clear rim for the blur. */
const REACH = 0.82;
/** Behind the fountain's falling water (16) and over its stones. */
const BEHIND_POUR = 15.9;
/**
 * Beating wings are drawn at this many moments of the picture's exposure, each on its own share of
 * the pixels in a fine weave that the lens dissolves: a true smear, whatever lies over what.
 */
const MOMENTS = 3;
/** Radius over which the weave evens out (pixels of the picture). */
const WEAVE_DISC = 2.1;

/** The model, drawn into its square of the sheet as the camera sees it on the level plane through its middle. */
const VERTEX = /* glsl */ `
  attribute vec4 aPart; // which bird, gloss, how much pollen sticks here, moment of a wing (0: the body, -1: the tail)
  uniform vec4 uShot[BIRDS];   // middle, half the picture's width
  uniform vec4 uSquare[BIRDS]; // its square in clip space: middle and half its size
  uniform vec4 uLook[BIRDS];   // pollen, shade of the canopy, whether the wings beat, how far they are spread
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying vec2 vAt;
  varying vec3 vPart;
  varying float vMoment;
  varying float vThin;
  void main() {
    int who = int(aPart.x + 0.5);
    vec4 shot = uShot[who];
    vec4 square = uSquare[who];
    vWorldPos = position;
    vNormal = normal;
    vUv = uv;
    vPart = vec3(aPart.y, aPart.z * uLook[who].x, uLook[who].y);
    vMoment = aPart.w * uLook[who].z;
    vThin = aPart.w > 0.5 ? uLook[who].w : aPart.w < -0.5 ? 0.7 : 0.0;
    vec3 ray = position - cameraPosition;
    float reach = (shot.y - cameraPosition.y) / ray.y;
    vAt = (cameraPosition.xz + ray.xz * reach - shot.xz) / shot.w;
    // Nearer to the viewer wins.
    gl_Position = vec4(square.xy + vec2(vAt.x, -vAt.y) * square.zw, clamp((1.0 - reach) * 3.0, -0.99, 0.99), 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  ${FAUNA_LIGHT_GLSL}
  uniform sampler2D uMap;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying vec2 vAt;
  varying vec3 vPart;
  varying float vMoment;
  varying float vThin;
  void main() {
    if (vMoment > 0.5 && abs(mod(floor(gl_FragCoord.x) + 2.0 * floor(gl_FragCoord.y), ${f(MOMENTS)}) + 1.0 - vMoment) > 0.5) discard;
    if (max(abs(vAt.x), abs(vAt.y)) > 1.0) discard;
    vec3 N = normalize(vNormal);
    // Feathers are thin: they show either face.
    if (dot(N, cameraPosition - vWorldPos) < 0.0) N = -N;
    // Flight feathers let light through: a wing or tail turned from the sun glows instead of going black.
    N = normalize(N + vec3(0.0, 0.9 * vThin, 0.0));
    vec3 albedo = texture2D(uMap, vUv).rgb;
    albedo = mix(albedo, vec3(0.80, 0.52, 0.05), vPart.y * 0.8);
    float ao = clamp(N.y * 0.35 + 0.72, 0.34, 1.0);
    vec3 col = dryLight(albedo, vWorldPos, N, ao, vPart.x) * (1.0 - vPart.z);
    // What a drinking or bathing bird dips into the pond shows through the water, ever fainter (premultiplied).
    float under = max(-vWorldPos.y, 0.0);
    float seen = under > 0.0 ? 0.62 * exp(-under * 9.0) : 1.0;
    col = mix(uShallowColor * 0.5, col, under > 0.0 ? 0.62 : 1.0);
    gl_FragColor = vec4(col * ${f(CFG.lightGain)}, 1.0) * seen;
  }
`;

/**
 * The one material all birds are drawn with. It outlives the birds of a season, so that others may
 * come without a shader being compiled; `BirdView.enter()` gives it what it draws.
 */
export function createBirdMaterial(shading: UnderwaterShadingUniforms, light: FaunaLight, most: number): THREE.ShaderMaterial {
  const none = Array.from({ length: most }, () => new THREE.Vector4(0, 0, 0, 1));
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines: { BIRDS: most },
    uniforms: faunaUniforms(shading, light, {
      uMap: { value: null },
      uShot: { value: none },
      uSquare: { value: none },
      uLook: { value: none },
    }),
    side: THREE.DoubleSide,
  });
}

/** Has the shader of the birds compiled at start-up, also in a season without any. */
export function compileBirds(renderer: THREE.WebGLRenderer, camera: THREE.Camera, material: THREE.ShaderMaterial): void {
  const geometry = new THREE.BufferGeometry();
  const nothing = (size: number): THREE.BufferAttribute => new THREE.BufferAttribute(new Float32Array(3 * size), size);
  geometry.setAttribute('position', nothing(3));
  geometry.setAttribute('normal', nothing(3));
  geometry.setAttribute('uv', nothing(2));
  geometry.setAttribute('aPart', nothing(4));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const target = new THREE.WebGLRenderTarget(4, 4);
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(before);
  target.dispose();
  geometry.dispose();
}

/** A bird as it is held and seen for a frame. */
export interface BirdFigure extends BirdPose, WingBeat {
  readonly kind: BirdKind;
  readonly pos: THREE.Vector3;
  /** Length, tip of the bill to tip of the tail. */
  readonly size: number;
  /** Heading, and lean to the side. */
  readonly yaw: number;
  readonly roll: number;
  /** How far the beat runs on while the picture is taken (radians; 0: the wings are still). */
  readonly swing: number;
  /** Pollen on its face, 0..1. */
  readonly pollen: number;
  /** How firmly it sits (its shade falls on the blossoms right below), 0..1. */
  readonly seated: number;
  /** Down over the water or on a stone: under all of the boughs. */
  readonly low: boolean;
  /** Beside the fountain: its falling water runs over the bill. */
  readonly pouring: boolean;
}

/**
 * Draws the birds of one season (`kinds`: bird by bird) through the lens everything above the water is seen through
 * (`LensPictures`): the models, posed on the CPU, go onto an off-screen sheet, one square each;
 * two layers of quads show those pictures: one over the blossoms of the boughs and under the corner
 * sprigs, where every bird up there really is, and one under the boughs for those that are down at
 * the water.
 */
export class BirdView {
  public readonly group = new THREE.Group();
  private readonly studio = new THREE.Scene();
  private readonly models: Partial<Record<BirdKind, CreatureModel>> = {};
  private readonly wings: Partial<Record<BirdKind, CreatureModel>> = {};
  private readonly firstVertex: number[] = [];
  private readonly geometry = new THREE.BufferGeometry();
  private readonly position: THREE.BufferAttribute;
  private readonly normal: THREE.BufferAttribute;
  private readonly plumage: THREE.Texture;
  private readonly pictures: LensPictures;
  private readonly above: LensLayer;
  private readonly below: LensLayer;
  private readonly shots: THREE.Vector4[];
  private readonly looks: THREE.Vector4[];
  private readonly squares: THREE.Vector4[];
  /** Birds whose vertices are in place. */
  private readonly shown: boolean[];
  private readonly posed: boolean[];
  /** Birds whose wings are drawn at several moments. */
  private readonly smeared: boolean[];
  private readonly wing: WingPose = { fold: 0, lift: 0, twist: 0, wrist: 0 };
  private readonly bones = Array.from({ length: BIRD_BONES }, () => new THREE.Matrix4());
  private readonly frame = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YZX');
  private readonly scale = new THREE.Vector3();
  private out = 0;
  private compiled = false;
  /** Whether the sheet holds memory on the GPU. */
  private sheetInUse = false;

  constructor(
    private readonly kinds: readonly BirdKind[],
    private readonly material: THREE.ShaderMaterial,
    /** Whether they sit among blossoms, which shade them and take their shade. */
    private readonly amongBlossoms: boolean,
    hdr: boolean,
    samples: number,
  ) {
    const seen = [...new Set(kinds)];
    const dust: Partial<Record<BirdKind, Float32Array>> = {};
    for (const kind of seen) {
      const model = createBirdModel(kind);
      this.models[kind] = model;
      this.wings[kind] = wingsOf(model);
      dust[kind] = dustMask(kind, model);
    }
    this.plumage = paintPlumage(seen);
    const uvs: number[] = [];
    const parts: number[] = [];
    const indices: number[] = [];
    kinds.forEach((kind, who) => {
      this.firstVertex.push(parts.length / 4);
      for (let moment = 1; moment <= MOMENTS; moment++) {
        const { bones, uvs: uv, tints, indices: faces } = (moment === 1 ? this.models : this.wings)[kind]!;
        const first = parts.length / 4;
        for (let i = 0; i < bones.length; i++) {
          uvs.push(uv[i * 2] * 0.5 + PLUMAGE_SHIFT[kind], uv[i * 2 + 1]);
          const onWing = bones[i] >= FIRST_WING_BONE;
          parts.push(who, tints[i * 4 + 3], onWing ? 0 : dust[kind]![i], onWing ? moment : isTailBone(bones[i]) ? -1 : 0);
        }
        for (const i of faces) indices.push(first + i);
      }
    });
    const vertices = parts.length / 4;
    this.position = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.normal = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('normal', this.normal);
    this.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    this.geometry.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 4));
    this.geometry.setIndex(indices);

    // Two rows of small squares beside the large ones.
    const sides = kinds.map((kind) => CFG.pictureSize[kind]);
    const small = Math.min(...sides);
    const large = Math.max(...sides);
    let x = 0;
    let row = 0;
    const squares = [...kinds.keys()]
      .sort((a, b) => sides[b] - sides[a])
      .map((who) => {
        const side = sides[who];
        const square = [x, row * small, side] as const;
        if (side === small && (row + 2) * small <= large) row++;
        else {
          row = 0;
          x += side;
        }
        return { who, square };
      })
      .sort((a, b) => a.who - b.who)
      .map(({ square }) => square);
    const width = Math.max(...squares.map(([left, , side]) => left + side));
    this.pictures = new LensPictures(width, large, squares, hdr, samples, true);
    this.above = this.pictures.addLayer(kinds.length * 2);
    this.below = this.pictures.addLayer(kinds.length);
    this.above.mesh.renderOrder = CANOPY_ORDER.birds;
    this.group.add(this.below.mesh, this.above.mesh);

    // As many as the shader has room for.
    const room = Array.from({ length: material.defines!.BIRDS as number });
    this.shots = room.map(() => new THREE.Vector4(0, 0, 0, 1));
    this.looks = room.map(() => new THREE.Vector4());
    this.squares = room.map((_, who) => (who < kinds.length ? this.pictures.clipSquare(who) : new THREE.Vector4()));
    this.shown = kinds.map(() => false);
    this.posed = kinds.map(() => false);
    this.smeared = kinds.map(() => false);
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.studio.add(mesh);
  }

  /** From now on the shared material draws these birds. */
  public enter(): void {
    const { uMap, uShot, uSquare, uLook } = this.material.uniforms;
    uMap.value = this.plumage;
    uShot.value = this.shots;
    uSquare.value = this.squares;
    uLook.value = this.looks;
  }

  /** Before the first `add()` of a frame. */
  public begin(): void {
    this.out = 0;
    this.posed.fill(false);
    this.above.begin();
    this.below.begin();
  }

  /** Farthest from the viewer first. (`shadeX`, `shadeZ`): where its shade falls on the blossoms. */
  public add(bounds: PondBounds, who: number, bird: BirdFigure, shadeX: number, shadeZ: number): void {
    this.out++;
    this.posed[who] = this.shown[who] = true;
    const { kind, pos, size } = bird;
    this.quaternion.setFromEuler(this.euler.set(-bird.pitch, bird.yaw, bird.roll));
    this.frame.compose(pos, this.quaternion, this.scale.setScalar(size));
    poseBird(kind, this.bones, this.frame, bird);
    poseCreature(this.models[kind]!, this.bones, this.position.array as Float32Array, this.normal.array as Float32Array, this.firstVertex[who]);
    this.smearWings(who, bird);
    const half = REACH * size;
    this.shots[who].set(pos.x, pos.y, pos.z, half);
    this.looks[who].set(bird.pollen, bird.low || !this.amongBlossoms ? 0 : CFG.canopyShade * bird.seated, this.smeared[who] ? 1 : 0, 1 - bird.fold);

    // Nearly in focus nothing would dissolve the weave of beating wings: a disc as wide as the weave does.
    const weave = this.smeared[who] ? (WEAVE_DISC * half * 2) / CFG.pictureSize[kind] : 0;
    const blur = Math.max(lensBlurAt(bounds, pos.y, pos.z), weave);
    if (bird.low) {
      // They come lowest first.
      if (bird.pouring) this.below.mesh.renderOrder = BEHIND_POUR;
      else if (this.below.count === 0) this.below.mesh.renderOrder = airborneOrder(Math.max(pos.y, 0));
      this.below.add(bounds, who, pos.x, pos.y, pos.z, half, blur);
      return;
    }
    const shade = this.amongBlossoms ? CFG.shadeOnBlossoms * bird.seated : 0;
    if (shade > 0.01) {
      const spread = blur + CFG.shadeSoftness * size;
      this.above.add(bounds, who, pos.x + shadeX * size, pos.y, pos.z + shadeZ * size, half, spread, shade, 1);
    }
    this.above.add(bounds, who, pos.x, pos.y, pos.z, half, blur);
  }

  /** The other moments of beating wings: the same beat a little earlier and later. */
  private smearWings(who: number, bird: BirdFigure): void {
    const { kind } = bird;
    const { wing, bones, frame } = this;
    const wings = this.wings[kind]!;
    const count = wings.bones.length;
    const first = this.firstVertex[who] + this.models[kind]!.bones.length;
    const positions = this.position.array as Float32Array;
    const smear = bird.swing > 0.05 && bird.furl < 0.8;
    if (!smear && this.smeared[who]) positions.fill(0, first * 3, (first + count * (MOMENTS - 1)) * 3);
    this.smeared[who] = smear;
    if (!smear) return;
    for (let i = 0; i < MOMENTS - 1; i++) {
      const at = i % 2 === 0 ? -(i / 2 + 1) : (i + 1) / 2;
      beatWings(wing, bird, (at / MOMENTS) * bird.swing);
      poseWings(kind, bones, frame, wing);
      poseCreature(wings, bones, positions, this.normal.array as Float32Array, first + i * count);
    }
  }

  private verticesOf(kind: BirdKind): number {
    return this.models[kind]!.bones.length + this.wings[kind]!.bones.length * (MOMENTS - 1);
  }

  /** After the last `add()` of a frame. */
  public end(): void {
    this.above.end();
    this.below.end();
    const { shown, posed, position } = this;
    for (let who = 0; who < shown.length; who++) {
      if (!shown[who] || posed[who]) continue;
      // Gone: nothing of it may stay on the sheet.
      shown[who] = this.smeared[who] = false;
      const first = this.firstVertex[who] * 3;
      (position.array as Float32Array).fill(0, first, first + this.verticesOf(this.kinds[who]) * 3);
    }
    position.needsUpdate = this.normal.needsUpdate = this.out > 0;
  }

  /** Takes the pictures; once a frame, before the surface pass. `expected`: birds may come in this season. */
  public render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, expected: boolean): void {
    // The first frame takes them even of nobody, so that the shader is compiled at start-up.
    if (this.out === 0 && this.compiled) {
      if (this.sheetInUse && !expected) this.pictures.release();
      this.sheetInUse &&= expected;
      return;
    }
    this.compiled = this.sheetInUse = true;
    this.pictures.render(renderer, camera, this.studio);
  }

  public dispose(): void {
    this.geometry.dispose();
    this.plumage.dispose();
    this.pictures.dispose();
  }
}

/** The wings of a bird's model alone; its vertices and faces come last in the whole one. */
function wingsOf(model: CreatureModel): CreatureModel {
  const from = model.bones.findIndex((bone) => bone >= FIRST_WING_BONE);
  return {
    positions: model.positions.slice(from * 3),
    normals: model.normals.slice(from * 3),
    uvs: model.uvs.slice(from * 2),
    tints: model.tints.slice(from * 4),
    bones: model.bones.slice(from),
    fixedUv: model.fixedUv.slice(from),
    indices: model.indices.filter((i) => i >= from).map((i) => i - from),
  };
}
