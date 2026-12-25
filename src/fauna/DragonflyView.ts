import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';
import { airborneOrder, LENS_DISC_GLSL, lensBlurAt, lensFadeAt } from '../utils/lens';
import { createPaintedTexture } from '../utils/paintedTexture';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { CreatureBuilder } from './creatureMesh';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';

const CFG = POND_CONFIG.fauna.dragonflies;
const COUNT = Math.max(...CFG.count);
/** Wings beat far faster than the screen refreshes: each is drawn this many times, spread over a beat. */
const GHOSTS = 3;
const COLORS = CFG.colors.autumn.map((hex, i) => [new THREE.Color(hex), new THREE.Color(CFG.colors.sakura[i])] as const);
/** Half the width of its picture (body lengths): wings, tail and a clear rim for the blur. */
const REACH = 0.95;
/** Pixels across that picture. */
const PICTURE = 256;
const BLUR_TAPS = 20;

/** The model, drawn into its square of the strip instead of onto the screen. */
const VERTEX = /* glsl */ `
  attribute vec4 aPart;   // x: side of a wing (0: body), y: hind wing, z: ghost, w: shade of the body
  attribute vec4 aFlight; // beat phase, beat amplitude, perched, tail curl
  attribute vec3 aColor;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec2 vUv;
  varying vec3 vPart;
  void main() {
    vec3 p = position;
    vec3 n = normal;
    if (aPart.x != 0.0) {
      float beat = aFlight.x + aPart.y * 2.1 + aPart.z * 2.0944;
      // Beating, or held out flat and a little forward while it sits.
      float angle = sin(beat) * aFlight.y - aFlight.z * 0.16;
      float twist = cos(beat) * aFlight.y * 0.5;
      float span = abs(p.x);
      float sweep = aFlight.z * 0.22 * (1.0 - aPart.y * 0.6);
      float c = cos(angle);
      float s = sin(angle);
      p = vec3(aPart.x * span * c, p.y + span * s + p.z * twist * 0.4, p.z + span * sweep + 0.27 - aPart.y * 0.075);
      n = normalize(vec3(-aPart.x * s, c, -twist * 0.6));
    } else {
      // The slim abdomen curls down to dip its tip.
      float tail = max(0.0, 0.18 - p.z);
      p.y -= aFlight.w * tail * tail * 1.3;
    }
    vec4 world = instanceMatrix * vec4(p, 1.0);
    vWorldPos = world.xyz;
    vNormal = mat3(instanceMatrix) * n;
    vColor = aColor * aPart.w;
    vUv = uv;
    // Ghosts merge into a single wing when it holds still.
    vPart = vec3(abs(aPart.x), aPart.z, mix(${(1 / GHOSTS).toFixed(4)}, step(aPart.z, 0.5), 1.0 - smoothstep(0.0, 0.25, aFlight.y)));
    // Its picture: as the camera sees it, on the level plane through its middle.
    vec3 middle = instanceMatrix[3].xyz;
    vec3 ray = world.xyz - cameraPosition;
    vec2 at = cameraPosition.xz + ray.xz * ((middle.y - cameraPosition.y) / ray.y) - middle.xz;
    at /= ${REACH.toFixed(3)} * length(instanceMatrix[0].xyz);
    gl_Position = vec4((2.0 * float(gl_InstanceID) + 1.0 + at.x) / ${COUNT.toFixed(1)} - 1.0, -at.y, 0.0, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  ${FAUNA_LIGHT_GLSL}
  uniform sampler2D uWing;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec2 vUv;
  varying vec3 vPart;
  void main() {
    vec3 N = normalize(vNormal);
    if (!gl_FrontFacing) N = -N;
    if (vPart.x < 0.5) {
      // Rings along the abdomen.
      float ring = smoothstep(0.35, 0.5, abs(fract(vUv.y * 9.0) - 0.5)) * vUv.x;
      gl_FragColor = vec4(dryLight(vColor * (1.0 - 0.45 * ring), vWorldPos, N, 1.0, 0.8), 1.0);
      return;
    }
    vec4 wing = texture2D(uWing, vUv);
    float alpha = wing.a * vPart.z;
    if (alpha < 0.004) discard;
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(normalize(uSunDir) + V);
    // Clear membrane: a glint of sun and a breath of sky.
    float glint = pow(max(dot(N, H), 0.0), 48.0);
    vec3 col = wing.rgb * (uAmbient * 0.4 + uSun * 0.2) + uSun * glint * 0.1 * vec3(1.0, 0.97, 0.9);
    gl_FragColor = vec4(col, min(1.0, alpha * (1.0 + glint * 0.7)));
  }
`;

/** Draws the pictures over the pond, each on a level quad with room for its blur. */
const SPRITE_VERTEX = /* glsl */ `
  attribute vec4 aSpot; // middle, blur disc radius
  attribute vec3 aShot; // which picture, half its width (world units), opacity
  varying vec2 vAt;
  varying vec3 vShot;
  flat varying float vBlur;
  flat varying vec4 vDisc;
  ${LENS_DISC_GLSL}
  void main() {
    vBlur = aSpot.w;
    vDisc = lensDisc(normalize(aSpot.xyz - cameraPosition), vBlur);
    vAt = position.xz * (aShot.y + lensReach(vDisc));
    vShot = aShot;
    gl_Position = projectionMatrix * viewMatrix * vec4(aSpot.xyz + vec3(vAt.x, 0.0, vAt.y), 1.0);
  }
`;

/** Gathers the picture over the lens' blur disc, like the falling leaves' shader. */
const SPRITE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uPictures; // premultiplied
  varying vec2 vAt;
  varying vec3 vShot;
  flat varying float vBlur;
  flat varying vec4 vDisc;

  vec4 tap(vec2 at, float lod) {
    vec2 uv = vec2(at.x, -at.y) / vShot.y * 0.5 + 0.5;
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    return textureLod(uPictures, vec2((floor(vShot.x + 0.5) + uv.x) / ${COUNT.toFixed(1)}, uv.y), lod) * inside.x * inside.y;
  }

  void main() {
    float texels = ${(PICTURE / 2).toFixed(1)} / vShot.y;
    vec2 gx = dFdx(vAt) * texels;
    vec2 gy = dFdy(vAt) * texels;
    // A little on the sharp side: the picture is already smooth.
    float pixelLod = max(0.5 * log2(max(max(dot(gx, gx), dot(gy, gy)), 1.0)) - 0.6, 0.0);
    vec4 sum = vec4(0.0);
    if (vBlur < 0.0008) {
      sum = tap(vAt, pixelLod);
    } else {
      // Each tap covers its share of the disc through a matching mip level.
      float lod = max(pixelLod, log2(max(vBlur * 0.5 * texels, 1.0)));
      for (int i = 0; i < ${BLUR_TAPS}; i++) {
        float r = sqrt((float(i) + 0.5) / float(${BLUR_TAPS}));
        float a = float(i) * 2.39996323;
        sum += tap(vAt + r * (cos(a) * vDisc.xy + sin(a) * vDisc.zw), lod);
      }
      sum /= float(${BLUR_TAPS});
    }
    sum *= vShot.z;
    if (sum.a < 0.003) discard;
    gl_FragColor = sum;
  }
`;

/** How one dragonfly is held and where, for a frame. */
export interface DragonflyPose {
  readonly pos: THREE.Vector3;
  readonly size: number;
  /** Heading, nose up, lean (radians). */
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
  /** Wing beat: phase and amplitude; share of sitting still; curl of the tail. */
  readonly phase: number;
  readonly beat: number;
  readonly still: number;
  readonly curl: number;
}

/** The one draw call of quads. */
interface Layer {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  readonly spot: THREE.InstancedBufferAttribute;
  readonly shot: THREE.InstancedBufferAttribute;
}

/**
 * Draws the dragonflies through the same lens as the falling leaves. The lens needs a flat picture
 * to blur, so `render()` first draws the models (body and beating wings, lit where they fly) into a
 * small off-screen strip, one square each. The quads in `group` then show those pictures, sharp at
 * the water and softer the closer they come to the camera.
 */
export class DragonflyView {
  public readonly group = new THREE.Group();
  private readonly studio = new THREE.Scene();
  private readonly models: THREE.InstancedMesh;
  private readonly modelMaterial: THREE.ShaderMaterial;
  private readonly spriteMaterial: THREE.ShaderMaterial;
  private readonly wing = paintWing();
  private readonly pictures: THREE.WebGLRenderTarget;
  private readonly held: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly layer: Layer;
  private readonly colors = COLORS.map(([autumn]) => autumn.clone());
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly scale = new THREE.Vector3();
  private readonly clear = new THREE.Color();
  private compiled = false;

  constructor(shading: UnderwaterShadingUniforms, light: FaunaLight, hdr: boolean, samples: number) {
    const dynamic = (size: number): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(new Float32Array(COUNT * size), size).setUsage(THREE.DynamicDrawUsage);
    const geo = createGeometry();
    this.held = dynamic(4);
    this.tint = dynamic(3);
    geo.setAttribute('aFlight', this.held);
    geo.setAttribute('aColor', this.tint);
    this.modelMaterial = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: faunaUniforms(shading, light, { uWing: { value: this.wing } }),
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.models = new THREE.InstancedMesh(geo, this.modelMaterial, COUNT);
    this.models.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.models.frustumCulled = false;
    this.studio.add(this.models);

    this.pictures = new THREE.WebGLRenderTarget(PICTURE * COUNT, PICTURE, {
      type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: true,
      depthBuffer: false,
      samples,
    });
    this.spriteMaterial = new THREE.ShaderMaterial({
      vertexShader: SPRITE_VERTEX,
      fragmentShader: SPRITE_FRAGMENT,
      uniforms: { uPictures: { value: this.pictures.texture } },
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0, 1], 3));
    quad.setIndex([0, 1, 2, 2, 1, 3]);
    const spot = dynamic(4);
    const shot = dynamic(3);
    quad.setAttribute('aSpot', spot);
    quad.setAttribute('aShot', shot);
    quad.instanceCount = 0;
    const mesh = new THREE.Mesh(quad, this.spriteMaterial);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.layer = { mesh, spot, shot };
  }

  /** Colours for the season (`spring`: 0 red autumn darters .. 1 azure and emerald). */
  public dress(spring: number): void {
    this.colors.forEach((color, i) => color.copy(COLORS[i][0]).lerp(COLORS[i][1], spring));
  }

  /** Before the first `add()` of a frame. */
  public begin(): void {
    this.models.count = 0;
    this.layer.mesh.geometry.instanceCount = 0;
  }

  /** Lowest first: later ones are drawn over earlier ones. `who` picks the colour. */
  public add(bounds: PondBounds, who: number, fly: DragonflyPose): void {
    const at = this.models.count++;
    const { pos, size } = fly;
    this.quaternion.setFromEuler(this.euler.set(-fly.pitch, fly.yaw, fly.roll));
    this.models.setMatrixAt(at, this.matrix.compose(pos, this.quaternion, this.scale.setScalar(size)));
    this.held.setXYZW(at, fly.phase, fly.beat, fly.still, fly.curl);
    const color = this.colors[who % this.colors.length];
    this.tint.setXYZ(at, color.r, color.g, color.b);

    const { mesh, spot, shot } = this.layer;
    mesh.geometry.instanceCount++;
    spot.setXYZW(at, pos.x, pos.y, pos.z, lensBlurAt(bounds, pos.y, pos.z) * CFG.lensShare);
    shot.setXYZ(at, at, REACH * size, lensFadeAt(bounds, pos.x, pos.y, pos.z));
    mesh.renderOrder = airborneOrder(pos.y);
  }

  /** After the last `add()` of a frame. */
  public end(): void {
    // The first frame draws everything once, so that the shaders are compiled at start-up.
    const { mesh, spot, shot } = this.layer;
    mesh.visible = mesh.geometry.instanceCount > 0 || !this.compiled;
    spot.needsUpdate = shot.needsUpdate = mesh.visible;
    if (this.models.count > 0) this.models.instanceMatrix.needsUpdate = this.held.needsUpdate = this.tint.needsUpdate = true;
  }

  /** Takes the pictures; once a frame, before the surface pass. */
  public render(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    if (this.models.count === 0 && this.compiled) return;
    this.compiled = true;
    const target = renderer.getRenderTarget();
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clear);
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.pictures);
    renderer.render(this.studio, camera);
    renderer.setRenderTarget(target);
    renderer.setClearColor(this.clear, alpha);
  }

  public dispose(): void {
    this.models.dispose();
    this.models.geometry.dispose();
    this.layer.mesh.geometry.dispose();
    this.modelMaterial.dispose();
    this.spriteMaterial.dispose();
    this.pictures.dispose();
    this.wing.dispose();
  }
}

/** Body of length 1 along +z, and four wings (each drawn `GHOSTS` times). */
function createGeometry(): THREE.BufferGeometry {
  const plain = (_x: number, _y: number, z: number): readonly [number, number] => [z < 0.16 ? 1 : 0, z];
  const shade = (v: number): THREE.Color => new THREE.Color(v, v, v);
  const body = new CreatureBuilder()
    // Abdomen, thorax, and the head with its two huge eyes.
    .loft(
      [
        { z: -0.5, w: 0.016, top: 0.012 },
        { z: -0.46, w: 0.03, top: 0.022 },
        { z: -0.24, w: 0.037, top: 0.027 },
        { z: 0.04, w: 0.029, top: 0.025 },
        { z: 0.13, w: 0.042, top: 0.038 },
        { z: 0.18, w: 0.038, top: 0.036 },
      ],
      8,
      { bone: 0, uv: plain, tint: shade(1) },
    )
    .ball(0, 0.004, 0.27, 0.068, 0.066, 0.125, 9, { bone: 0, uv: plain, tint: shade(0.62) })
    .ball(-0.034, 0.006, 0.42, 0.044, 0.04, 0.047, 8, { bone: 0, uv: plain, tint: shade(0.42) })
    .ball(0.034, 0.006, 0.42, 0.044, 0.04, 0.047, 8, { bone: 0, uv: plain, tint: shade(0.42) })
    .build();
  const positions = Array.from(body.positions);
  const normals = Array.from(body.normals);
  const uvs = Array.from(body.uvs);
  const parts: number[] = [];
  for (let i = 0; i < body.bones.length; i++) parts.push(0, 0, 0, body.tints[i * 4]);
  const indices = body.indices.slice();
  for (let ghost = 0; ghost < GHOSTS; ghost++) {
    for (const hind of [0, 1]) {
      for (const side of [-1, 1]) {
        const first = positions.length / 3;
        const span = hind ? 0.63 : 0.67;
        const chord = hind ? 0.225 : 0.175;
        for (let i = 0; i <= 3; i++) {
          const s = i / 3;
          for (const edge of [0, 1]) {
            positions.push(side * (0.03 + s * span), 0.045, (0.34 - edge) * chord);
            normals.push(0, 1, 0);
            uvs.push(s, 1 - hind * 0.5 - edge * 0.5);
            parts.push(side, hind, ghost, 1);
          }
        }
        for (let i = 0; i < 3; i++) {
          const a = first + i * 2;
          indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 4));
  geo.setIndex(indices);
  return geo;
}

/** Fore wing (upper half) and hind wing: a clear membrane, dark veins and a wing spot. */
function paintWing(): THREE.Texture {
  const w = 256;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h * 2;
  const ctx = canvas.getContext('2d')!;
  for (const hind of [0, 1]) {
    const top = hind * h;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(2, top + 18);
    ctx.bezierCurveTo(70, top + 3, 190, top + 2, 244, top + 14);
    ctx.bezierCurveTo(256, top + 22, 250, top + 40, 226, top + 48);
    if (hind) ctx.bezierCurveTo(150, top + 62, 50, top + 66, 6, top + 34);
    else ctx.bezierCurveTo(150, top + 60, 60, top + 50, 4, top + 28);
    ctx.closePath();
    ctx.fillStyle = 'rgba(226,234,236,0.42)';
    ctx.fill();
    ctx.clip();
    // Amber at the root.
    const root = ctx.createLinearGradient(0, 0, 60, 0);
    root.addColorStop(0, 'rgba(190,120,40,0.55)');
    root.addColorStop(1, 'rgba(190,120,40,0)');
    ctx.fillStyle = root;
    ctx.fillRect(0, top, 60, h);
    ctx.strokeStyle = 'rgba(38,30,22,0.62)';
    for (let i = 0; i < 6; i++) {
      ctx.lineWidth = i === 0 ? 3.4 : 1.5;
      ctx.beginPath();
      ctx.moveTo(2, top + 20 + i * 2);
      ctx.bezierCurveTo(80, top + 6 + i * 9, 180, top + 6 + i * 9, 250, top + 16 + i * 7);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(38,30,22,0.34)';
    ctx.lineWidth = 1;
    for (let x = 12; x < 250; x += 9) {
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x + 7, top + h);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(70,34,18,0.95)';
    ctx.fillRect(196, top + 6, 22, 7);
    ctx.restore();
  }
  const texture = createPaintedTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 2;
  return texture;
}
