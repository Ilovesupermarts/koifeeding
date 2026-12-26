import * as THREE from 'three';
import type { PondBounds } from '../types/pond';
import { LENS_DISC_GLSL, lensFadeAt } from '../utils/lens';

const BLUR_TAPS = 20;

/** Shows pictures over the pond, each on a level quad with room for its blur. */
const VERTEX = /* glsl */ `
  attribute vec4 aSpot; // middle, blur disc radius
  attribute vec3 aShot; // half its width (world units), opacity, 1: only the shade it casts
  attribute vec4 aCell; // its square on the sheet: corner and size (uv)
  attribute vec3 aTuck; // the part of it farther along this direction than the edge does not show
  varying vec2 vAt;
  varying vec3 vShot;
  flat varying float vBlur;
  flat varying vec4 vDisc;
  flat varying vec4 vCell;
  varying float vTuck;
  ${LENS_DISC_GLSL}
  void main() {
    vBlur = aSpot.w;
    vDisc = lensDisc(normalize(aSpot.xyz - cameraPosition), vBlur);
    vAt = position.xz * (aShot.x + lensReach(vDisc));
    vShot = aShot;
    vCell = aCell;
    vTuck = dot(vAt, aTuck.xy) / aShot.x - aTuck.z;
    gl_Position = projectionMatrix * viewMatrix * vec4(aSpot.xyz + vec3(vAt.x, 0.0, vAt.y), 1.0);
  }
`;

/** Gathers the picture over the lens' blur disc, like the falling leaves' shader. */
const FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uPictures; // premultiplied
  varying vec2 vAt;
  varying vec3 vShot;
  flat varying float vBlur;
  flat varying vec4 vDisc;
  flat varying vec4 vCell;
  varying float vTuck;

  vec4 tap(vec2 at, float lod) {
    vec2 uv = vec2(at.x, -at.y) / vShot.x * 0.5 + 0.5;
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    return textureLod(uPictures, vCell.xy + uv * vCell.zw, lod) * inside.x * inside.y;
  }

  void main() {
    float texels = float(textureSize(uPictures, 0).x) * vCell.z * 0.5 / vShot.x;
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
    sum *= vShot.y * (1.0 - smoothstep(-0.12, 0.12, vTuck));
    if (sum.a < 0.003) discard;
    // Shade on the blossoms: rosy dark, as in the depth of the canopy.
    gl_FragColor = vec4(mix(sum.rgb, vec3(0.016, 0.006, 0.010) * sum.a, vShot.z), sum.a);
  }
`;

/** One draw call of pictures, in the order they were added. */
export class LensLayer {
  public readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly spot: THREE.InstancedBufferAttribute;
  private readonly shot: THREE.InstancedBufferAttribute;
  private readonly cell: THREE.InstancedBufferAttribute;
  private readonly tuck: THREE.InstancedBufferAttribute;
  private shown = false;

  constructor(
    material: THREE.ShaderMaterial,
    private readonly cells: readonly THREE.Vector4[],
    capacity: number,
  ) {
    const dynamic = (size: number): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
    this.spot = dynamic(4);
    this.shot = dynamic(3);
    this.cell = dynamic(4);
    this.tuck = dynamic(3);
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0, 1], 3));
    quad.setIndex([0, 1, 2, 2, 1, 3]);
    quad.setAttribute('aSpot', this.spot);
    quad.setAttribute('aShot', this.shot);
    quad.setAttribute('aCell', this.cell);
    quad.setAttribute('aTuck', this.tuck);
    quad.instanceCount = 0;
    this.mesh = new THREE.Mesh(quad, material);
    this.mesh.frustumCulled = false;
  }

  /** Before the first `add()` of a frame. */
  public begin(): void {
    this.mesh.geometry.instanceCount = 0;
  }

  /** Pictures added so far this frame. */
  public get count(): number {
    return this.mesh.geometry.instanceCount;
  }

  /**
   * Shows picture `cell`, taken `half` its width round (x, y, z), spread over a disc of radius `blur`
   * (`lensBlurAt()`). `shade`: only its silhouette, as the soft shadow it casts on what lies under it.
   * What lies farther along (`tuckX`, `tuckZ`) than `edge` (× `half`) is left out: it has gone under
   * something.
   */
  public add(
    bounds: PondBounds,
    cell: number,
    x: number,
    y: number,
    z: number,
    half: number,
    blur: number,
    opacity = 1,
    shade = 0,
    tuckX = 0,
    tuckZ = 0,
    edge = 1,
  ): void {
    const at = this.mesh.geometry.instanceCount++;
    this.spot.setXYZW(at, x, y, z, blur);
    this.shot.setXYZ(at, half, lensFadeAt(bounds, x, y, z) * opacity, shade);
    const { x: u, y: v, z: w, w: h } = this.cells[cell];
    this.cell.setXYZW(at, u, v, w, h);
    this.tuck.setXYZ(at, tuckX, tuckZ, edge);
  }

  /** After the last `add()` of a frame. The first frame draws it even empty, so its shader compiles at start-up. */
  public end(): void {
    const { mesh } = this;
    mesh.visible = mesh.geometry.instanceCount > 0 || !this.shown;
    this.shown = true;
    this.spot.needsUpdate = this.shot.needsUpdate = this.cell.needsUpdate = this.tuck.needsUpdate = mesh.visible;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
  }
}

/**
 * Small animals in the air, seen through the same lens as the falling leaves. The lens needs a flat
 * picture to blur, so `render()` first draws the models, lit where they fly, onto an off-screen
 * sheet, one square each. The quads of the layers then show those squares, sharp at the water and
 * softer the closer they come to the camera.
 */
export class LensPictures {
  private readonly sheet: THREE.WebGLRenderTarget;
  private readonly material: THREE.ShaderMaterial;
  private readonly layers: LensLayer[] = [];
  /** Squares as uv corner and size. */
  private readonly cells: readonly THREE.Vector4[];
  private readonly clear = new THREE.Color();

  /** `squares`: left, bottom and side of each (pixels). `depth`: the models hide parts of themselves. */
  constructor(
    width: number,
    height: number,
    squares: ReadonlyArray<readonly [number, number, number]>,
    hdr: boolean,
    samples: number,
    depth: boolean,
  ) {
    this.cells = squares.map(([x, y, side]) => new THREE.Vector4(x / width, y / height, side / width, side / height));
    this.sheet = new THREE.WebGLRenderTarget(width, height, {
      type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: true,
      depthBuffer: depth,
      samples,
    });
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uPictures: { value: this.sheet.texture } },
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }

  public addLayer(capacity: number): LensLayer {
    const layer = new LensLayer(this.material, this.cells, capacity);
    this.layers.push(layer);
    return layer;
  }

  /** The square of a picture in clip space (middle and half its size), for the shader that draws it. */
  public clipSquare(cell: number): THREE.Vector4 {
    const { x, y, z, w } = this.cells[cell];
    return new THREE.Vector4((x + z / 2) * 2 - 1, (y + w / 2) * 2 - 1, z, w);
  }

  /** Takes the pictures of everything in `studio`; before the surface pass. */
  public render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, studio: THREE.Scene): void {
    const target = renderer.getRenderTarget();
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clear);
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.sheet);
    renderer.render(studio, camera);
    renderer.setRenderTarget(target);
    renderer.setClearColor(this.clear, alpha);
  }

  /** Gives the sheet's memory back until the next `render()`. */
  public release(): void {
    this.sheet.dispose();
  }

  public dispose(): void {
    for (const layer of this.layers) layer.dispose();
    this.material.dispose();
    this.sheet.dispose();
  }
}
