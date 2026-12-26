import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';
import { lensBlurAt } from '../utils/lens';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { BIRD_BONES, createBirdModel, dustMask, paintPlumage, PLUMAGE_SHIFT, poseBird, type BirdKind, type BirdPose } from './birdModel';
import { poseCreature, type CreatureModel } from './creatureMesh';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';
import { LensPictures, type LensLayer } from './lensPictures';

const CFG = POND_CONFIG.fauna.birds;
/** Half the width of a bird's picture (body lengths): spread wings and a clear rim for the blur. */
const REACH = 0.82;
/** From its tail to its bill: this share of the picture, to both sides of its middle. */
const TUCKED = 0.8;
/** Between the limbs (28) and the blossoms (29) of the boughs, and over the blossoms. */
const AMONG_BLOSSOMS = 28.5;
const OVER_BLOSSOMS = 30;

/** The model, drawn into its square of the sheet as the camera sees it on the level plane through its middle. */
const VERTEX = /* glsl */ `
  attribute vec3 aPart; // which bird, gloss, how much pollen sticks here
  uniform vec4 uShot[BIRDS];   // middle, half the picture's width
  uniform vec4 uSquare[BIRDS]; // its square in clip space: middle and half its size
  uniform vec2 uLook[BIRDS];   // pollen, shade of the canopy
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying vec2 vAt;
  varying vec3 vPart;
  void main() {
    int who = int(aPart.x + 0.5);
    vec4 shot = uShot[who];
    vec4 square = uSquare[who];
    vWorldPos = position;
    vNormal = normal;
    vUv = uv;
    vPart = vec3(aPart.y, aPart.z * uLook[who].x, uLook[who].y);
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
  void main() {
    if (max(abs(vAt.x), abs(vAt.y)) > 1.0) discard;
    vec3 N = normalize(vNormal);
    // Feathers are thin: they show either face.
    if (dot(N, cameraPosition - vWorldPos) < 0.0) N = -N;
    vec3 albedo = texture2D(uMap, vUv).rgb;
    albedo = mix(albedo, vec3(0.80, 0.52, 0.05), vPart.y * 0.8);
    float ao = clamp(N.y * 0.35 + 0.72, 0.34, 1.0);
    vec3 col = dryLight(albedo, vWorldPos, N, ao, vPart.x) * (1.0 - vPart.z);
    gl_FragColor = vec4(col * ${f(CFG.lightGain)}, 1.0);
  }
`;

/** A bird as it is held and seen for a frame. */
export interface BirdFigure extends BirdPose {
  readonly kind: BirdKind;
  readonly pos: THREE.Vector3;
  /** Length, tip of the bill to tip of the tail. */
  readonly size: number;
  /** Heading, and lean to the side (it hangs from its twig at 90° and more). */
  readonly yaw: number;
  readonly roll: number;
  /** Pollen on its face, 0..1. */
  readonly pollen: number;
  /** 0 behind the blossoms, on the wood .. 1 in front of them; it goes in and comes out (`emerging`) head first. */
  readonly over: number;
  readonly emerging: boolean;
  /** How firmly it sits (its shade falls on the blossoms right below), 0..1. */
  readonly seated: number;
}

/**
 * Draws the birds of the cherry boughs through the lens everything above the water is seen through
 * (`LensPictures`): the models, posed on the CPU, go onto an off-screen sheet, one square each;
 * two layers of quads show those pictures, one between the limbs and the blossoms, one over the
 * blossoms, so that a bird can slip in among the flowers.
 */
export class BirdView {
  public readonly group = new THREE.Group();
  private readonly studio = new THREE.Scene();
  private readonly models: Readonly<Record<BirdKind, CreatureModel>>;
  private readonly firstVertex: number[] = [];
  private readonly geometry = new THREE.BufferGeometry();
  private readonly position: THREE.BufferAttribute;
  private readonly normal: THREE.BufferAttribute;
  private readonly material: THREE.ShaderMaterial;
  private readonly plumage = paintPlumage();
  private readonly pictures: LensPictures;
  private readonly among: LensLayer;
  private readonly above: LensLayer;
  private readonly shots: THREE.Vector4[];
  private readonly looks: THREE.Vector2[];
  /** Birds whose vertices are in place. */
  private readonly shown: boolean[];
  private readonly posed: boolean[];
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
    shading: UnderwaterShadingUniforms,
    light: FaunaLight,
    hdr: boolean,
    samples: number,
  ) {
    this.models = { whiteEye: createBirdModel('whiteEye'), bulbul: createBirdModel('bulbul') };
    const dust = { whiteEye: dustMask('whiteEye', this.models.whiteEye), bulbul: dustMask('bulbul', this.models.bulbul) };
    const uvs: number[] = [];
    const parts: number[] = [];
    const indices: number[] = [];
    kinds.forEach((kind, who) => {
      const { bones, uvs: uv, tints, indices: faces } = this.models[kind];
      const first = parts.length / 3;
      this.firstVertex.push(first);
      for (let i = 0; i < bones.length; i++) {
        uvs.push(uv[i * 2] * 0.5 + PLUMAGE_SHIFT[kind], uv[i * 2 + 1]);
        parts.push(who, tints[i * 4 + 3], dust[kind][i]);
      }
      for (const i of faces) indices.push(first + i);
    });
    const vertices = parts.length / 3;
    this.position = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.normal = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('normal', this.normal);
    this.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    this.geometry.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 3));
    this.geometry.setIndex(indices);

    // Two rows of small squares beside the large ones.
    const small = CFG.pictureSize.whiteEye;
    const large = CFG.pictureSize.bulbul;
    let x = 0;
    let row = 0;
    const squares = [...kinds.keys()]
      .sort((a, b) => Number(kinds[a] === 'whiteEye') - Number(kinds[b] === 'whiteEye'))
      .map((who) => {
        const side = kinds[who] === 'whiteEye' ? small : large;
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
    this.among = this.pictures.addLayer(kinds.length);
    this.above = this.pictures.addLayer(kinds.length * 2);
    this.among.mesh.renderOrder = AMONG_BLOSSOMS;
    this.above.mesh.renderOrder = OVER_BLOSSOMS;
    this.group.add(this.among.mesh, this.above.mesh);

    this.shots = kinds.map(() => new THREE.Vector4(0, 0, 0, 1));
    this.looks = kinds.map(() => new THREE.Vector2());
    this.shown = kinds.map(() => false);
    this.posed = kinds.map(() => false);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      defines: { BIRDS: kinds.length },
      uniforms: faunaUniforms(shading, light, {
        uMap: { value: this.plumage },
        uShot: { value: this.shots },
        uSquare: { value: kinds.map((_, who) => this.pictures.clipSquare(who)) },
        uLook: { value: this.looks },
      }),
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.studio.add(mesh);
  }

  /** Before the first `add()` of a frame. */
  public begin(): void {
    this.out = 0;
    this.posed.fill(false);
    this.among.begin();
    this.above.begin();
  }

  /** Farthest from the viewer first. (`shadeX`, `shadeZ`): where its shade falls on the blossoms. */
  public add(bounds: PondBounds, who: number, bird: BirdFigure, shadeX: number, shadeZ: number): void {
    this.out++;
    this.posed[who] = this.shown[who] = true;
    const { kind, pos, size, over } = bird;
    this.quaternion.setFromEuler(this.euler.set(-bird.pitch, bird.yaw, bird.roll));
    this.frame.compose(pos, this.quaternion, this.scale.setScalar(size));
    poseBird(kind, this.bones, this.frame, bird);
    poseCreature(this.models[kind], this.bones, this.position.array as Float32Array, this.normal.array as Float32Array, this.firstVertex[who]);
    const half = REACH * size;
    this.shots[who].set(pos.x, pos.y, pos.z, half);
    this.looks[who].set(bird.pollen, CFG.canopyShade * bird.seated * (1 - 0.6 * over));

    const blur = lensBlurAt(bounds, pos.y, pos.z);
    // Seen through a gap it is behind the blossoms, all of it or in part.
    if (over < 0.99) this.among.add(bounds, who, pos.x, pos.y, pos.z, half, blur);
    if (over > 0.01) {
      const shade = CFG.shadeOnBlossoms * bird.seated * over;
      if (shade > 0.01) {
        const spread = blur + CFG.shadeSoftness * size;
        this.above.add(bounds, who, pos.x + shadeX * size, pos.y, pos.z + shadeZ * size, half, spread, shade, 1);
      }
      const way = bird.emerging ? -1 : 1;
      const edge = over < 0.99 ? THREE.MathUtils.lerp(-TUCKED, TUCKED, over) : 1;
      this.above.add(bounds, who, pos.x, pos.y, pos.z, half, blur, 1, 0, way * Math.sin(bird.yaw), way * Math.cos(bird.yaw), edge);
    }
  }

  /** After the last `add()` of a frame. */
  public end(): void {
    this.among.end();
    this.above.end();
    const { shown, posed, position } = this;
    for (let who = 0; who < shown.length; who++) {
      if (!shown[who] || posed[who]) continue;
      // Gone: nothing of it may stay on the sheet.
      shown[who] = false;
      const first = this.firstVertex[who] * 3;
      (position.array as Float32Array).fill(0, first, first + this.models[this.kinds[who]].bones.length * 3);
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
    this.material.dispose();
    this.plumage.dispose();
    this.pictures.dispose();
  }
}
