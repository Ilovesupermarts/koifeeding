import * as THREE from 'three';
import { OVERHEAD_LIGHT_GLSL, glslFloat as f } from '../utils/overheadLightGlsl';
import { DISC_SHARE_GLSL, LEAF_LIGHT_GLSL } from './canopyFoliage';
import { noteRib } from './leafRibs';
import { CANOPY_LIGHT_GLSL, createLeafCanvas, LEAF_UNDERSIDE_GLSL, type Point } from './leafTexture';
import { WET_LEAF_GLSL } from './leafWetness';

/** What a piece of bamboo is (`aBegin.w`). */
export const BAMBOO_PART = {
  /** One slender leaf. */
  leaf: 0,
  /** The cane between two nodes. */
  internode: 1,
  /** A branchlet that carries leaves. */
  twig: 2,
} as const;

/** Half the width of a leaf where it is widest (share of its length). */
export const BLADE_SLENDER = 0.076;
/** Share of the painting's height a leaf takes up. */
const PAINTED_LENGTH = 0.94;
/** Least lens blur (world units): about half a pixel, so that edges stay smooth. */
const LEAST_BLUR = 0.0045;
/** Rows of vertices along a piece, close together at both ends (nodes swell, leaves are rounded off). */
const ROWS = [0, 0.03, 0.09, 0.18, 0.3, 0.44, 0.58, 0.72, 0.84, 0.93, 0.98, 1] as const;

/** Outline of a leaf: half its width at `t` (0 its foot .. 1 its tip), 1 where it is widest. */
const bladeWidth = (t: number): number => 1.62 * t ** 0.42 * (1 - t) ** 0.86;

/** A strip along the piece: `position` is (row, along, side ±1). */
export function createBambooGeometry(): THREE.InstancedBufferGeometry {
  const position: number[] = [];
  const index: number[] = [];
  ROWS.forEach((t, row) => {
    position.push(row, t, -1, row, t, 1);
    if (row === 0) return;
    const a = (row - 1) * 2;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  });
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

/** One leaf as it is painted, foot at the bottom: where rain beads lie on it (`LeafWetness`). */
export function paintBambooLeafCanvas(): HTMLCanvasElement {
  const ctx = createLeafCanvas();
  const size = ctx.canvas.width;
  const y = (t: number): number => size * (0.5 + PAINTED_LENGTH * (0.5 - t));
  ctx.fillStyle = '#6f9440';
  traceBlade(ctx, size * 0.5, y(0), 0, size * PAINTED_LENGTH);
  ctx.fill();
  const midrib: Point[] = Array.from({ length: 9 }, (_, i): Point => [size * 0.5, y(0.06 + 0.1 * i)]);
  noteRib(ctx, midrib, 0.16);
  return ctx.canvas;
}

/** Leaves at the end of a branchlet, for the shade they throw on the pond floor. */
export function paintBambooSprayCanvas(): HTMLCanvasElement {
  const ctx = createLeafCanvas();
  const size = ctx.canvas.width;
  ctx.fillStyle = '#6f9440';
  for (const [turn, length] of [[-0.95, 0.62], [-0.38, 0.8], [0.12, 0.88], [0.62, 0.74], [1.15, 0.56]]) {
    traceBlade(ctx, size * 0.5, size * 0.94, turn, size * length);
    ctx.fill();
  }
  return ctx.canvas;
}

function traceBlade(ctx: CanvasRenderingContext2D, x: number, y: number, turn: number, length: number): void {
  const steps = 26;
  ctx.beginPath();
  for (let i = 0; i <= steps * 2; i++) {
    const t = i <= steps ? i / steps : 2 - i / steps;
    const across = (i <= steps ? 1 : -1) * bladeWidth(t) * BLADE_SLENDER * length;
    const along = t * length;
    ctx.lineTo(x + Math.cos(turn) * across + Math.sin(turn) * along, y + Math.sin(turn) * across - Math.cos(turn) * along);
  }
  ctx.closePath();
}

/**
 * Every piece is a smooth curve from `aFrom` to `aTo` that starts along `aBegin` and ends along
 * `aEnd`, drawn as a strip that faces the viewer and is as wide as the piece looks from there, plus
 * the lens' blur. So a leaf seen from the side turns slim, but no edge ever turns hard or vanishes.
 */
export const BAMBOO_VERTEX = /* glsl */ `
  attribute vec4 aFrom; // where it starts, and half its width there (a leaf's: where it is widest)
  attribute vec4 aTo; // where it ends, and half its width there
  attribute vec4 aBegin; // which way it sets out (as long as the piece), and what it is
  attribute vec4 aEnd; // which way it arrives, and a number of its own (0..1)
  attribute vec4 aFace; // which way a leaf faces, and its share of the light
  attribute vec4 aLook; // lens blur at both ends, colour (0 deep green .. 1 straw), radius of the cane a twig grows from
  varying vec4 vStrip; // across, half its width, lens blur, way along it (0..1)
  varying vec2 vEnds; // way to its foot and to its tip
  varying vec3 vSide;
  varying vec3 vBladeX; // across a leaf, on its own right
  varying vec3 vAlong;
  varying vec3 vFace;
  varying vec3 vViewDir;
  flat varying float vPart;
  flat varying float vLength;
  flat varying vec4 vOwn; // its own number, share of the light, colour, radius of the cane it grows from

  float bladeWidth(float t) {
    return 1.62 * pow(t, 0.42) * pow(1.0 - t, 0.86);
  }

  void main() {
    vPart = aBegin.w;
    vOwn = vec4(aEnd.w, aFace.w, aLook.z, aLook.w);
    float len = max(length(aTo.xyz - aFrom.xyz), 1e-4);
    vLength = len;
    float t = position.y;
    // Joints between two internodes must come out the same from both sides: nothing is added there.
    float s = t;
    float s2 = s * s;
    float s3 = s2 * s;
    vec3 p = (2.0 * s3 - 3.0 * s2 + 1.0) * aFrom.xyz + (s3 - 2.0 * s2 + s) * aBegin.xyz
      + (3.0 * s2 - 2.0 * s3) * aTo.xyz + (s3 - s2) * aEnd.xyz;
    vec3 way = 6.0 * (s2 - s) * (aFrom.xyz - aTo.xyz) + (3.0 * s2 - 4.0 * s + 1.0) * aBegin.xyz
      + (3.0 * s2 - 2.0 * s) * aEnd.xyz;
    if (position.x < 0.5) {
      p = aFrom.xyz;
      way = aBegin.xyz;
    } else if (position.x > ${f(ROWS.length - 1.5)}) {
      p = aTo.xyz;
      way = aEnd.xyz;
    }
    vec3 along = normalize(way + vec3(0.0, 1e-6, 0.0));
    float blur = max(mix(aLook.x, aLook.y, t), ${f(LEAST_BLUR)});
    vec3 toViewer = normalize(cameraPosition - p);
    vec3 side = cross(toViewer, along);
    side = normalize(side + vec3(1e-5, 0.0, 0.0));
    float half_;
    vBladeX = side;
    vFace = toViewer;
    if (vPart < 0.5) {
      // A leaf twists a little from its foot to its tip.
      vec3 face = normalize(aFace.xyz - along * dot(aFace.xyz, along) + toViewer * 1e-4);
      vec3 right = cross(along, face);
      float twist = (vOwn.x - 0.5) * 0.9 * t;
      face = face * cos(twist) + right * sin(twist);
      right = cross(along, face);
      vFace = face;
      vBladeX = right;
      half_ = aFrom.w * bladeWidth(t) * max(abs(dot(right, side)), 0.14);
      // Its ends run out as softly as its sides.
      float spread = t < 0.5 ? -1.0 : 1.0;
      float beyond = (position.x < 0.5 || position.x > ${f(ROWS.length - 1.5)}) ? blur : 0.0;
      p += along * (spread * beyond);
      vEnds = vec2(t * len, (1.0 - t) * len) + vec2(spread, -spread) * beyond;
    } else {
      half_ = mix(aFrom.w, aTo.w, t);
      vEnds = vec2(t, 1.0 - t) * len;
      if (vPart < 1.5) {
        // The nodes stand out as a slim ring.
        float ring = min(vEnds.x, vEnds.y) / (0.55 * half_ + 0.004);
        half_ *= 1.0 + 0.17 * exp(-ring * ring);
      } else {
        half_ *= 1.0 + 0.7 * exp(-vEnds.x / 0.03);
      }
    }
    float reach = position.z * (half_ + blur);
    p += side * reach;
    vStrip = vec4(reach, half_, blur, t);
    vSide = side;
    vAlong = along;
    vViewDir = cameraPosition - p;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

export const BAMBOO_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2D uNoiseTex;
  uniform float uDropLayer;
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform vec3 uSunDir;
  uniform float uLightningFlash;
  varying vec4 vStrip;
  varying vec2 vEnds;
  varying vec3 vSide;
  varying vec3 vBladeX;
  varying vec3 vAlong;
  varying vec3 vFace;
  varying vec3 vViewDir;
  flat varying float vPart;
  flat varying float vLength;
  flat varying vec4 vOwn;
  ${OVERHEAD_LIGHT_GLSL}
  ${CANOPY_LIGHT_GLSL}
  ${LEAF_UNDERSIDE_GLSL}
  ${WET_LEAF_GLSL}
  ${DISC_SHARE_GLSL}
  ${LEAF_LIGHT_GLSL}

  // Exact lens blur of a slender strip: its share of the blur disc round this spot.
  float stripShare(float d, float half_, float blur) {
    return discShare((half_ - d) / blur) - discShare((-half_ - d) / blur);
  }

  // Glossy skin of a cane: tight highlights of the sun and of the overhead light.
  vec3 caneGloss(vec3 n, vec3 v) {
    float sun = pow(max(dot(n, normalize(uSunDir + v)), 0.0), 42.0);
    float lamp = pow(max(dot(n, normalize(LAMP_DIR + v)), 0.0), 30.0);
    return uSun * (0.085 * sun) + uLampColor * (uLampLevel * LAMP_SURFACE * 0.22 * lamp);
  }

  void cane(vec3 v) {
    float d = vStrip.x;
    float radius = max(vStrip.y, 1e-4);
    float blur = vStrip.z;
    float alpha = stripShare(d, radius, blur);
    if (vPart > 1.5) {
      // A twig comes out of the side of its cane, and thins out to a point.
      alpha *= smoothstep(0.35 * vOwn.w, vOwn.w + 0.004, vEnds.x) * discShare(vEnds.y / blur - 1.0);
    }
    if (alpha < 0.01) discard;
    float around = clamp(d / (radius + blur * 0.6), -0.96, 0.96);
    vec3 n = normalize(normalize(vSide) * around + v * sqrt(1.0 - around * around));

    float old = smoothstep(0.35, 1.0, vOwn.z);
    vec3 skin = mix(vec3(0.150, 0.262, 0.050), vec3(0.330, 0.315, 0.080), old);
    // Fine fibres run along it, and age has left a few clouds.
    float fibres = texture2D(uNoiseTex, vec2(asin(around) * 0.55 + vOwn.x * 7.0, vEnds.x * 0.12 + vOwn.x)).r;
    float clouds = texture2D(uNoiseTex, vec2(vEnds.x * 0.7 + vOwn.x * 3.0, around * 0.11 + vOwn.x)).g;
    skin *= 0.72 + 0.34 * fibres + 0.26 * clouds;
    if (vPart < 1.5) {
      // Each internode is a little darker toward its upper end; there the node sits, a dark crease between
      // two ridges, and below it a ring of chalky bloom.
      skin *= mix(1.1, 0.86, vStrip.w);
      float soft = 0.004 + blur;
      float near = min(vEnds.x, vEnds.y);
      float chalk = smoothstep(0.052 + soft, 0.012, vEnds.y) * (0.55 + 0.45 * clouds);
      skin = mix(skin, vec3(0.62, 0.66, 0.46), 0.6 * chalk);
      float crease = 1.0 - smoothstep(0.003, 0.007 + soft, near);
      skin = mix(skin, vec3(0.045, 0.05, 0.018), crease * 0.72 * 0.008 / (0.008 + blur));
    } else {
      skin = mix(skin, vec3(0.20, 0.27, 0.06), 0.4);
    }
    float shade = vOwn.y;
    vec3 light = lightOn(n);
    float form = canopyForm(n);
    vec3 color = (skin * light * form + caneGloss(n, v) * (1.0 + 1.2 * uWetness)) * canopyShade(shade);
    gl_FragColor = vec4(color * (1.0 - 0.14 * uWetness), alpha);
  }

  void main() {
    vec3 v = normalize(vViewDir);
    if (vPart > 0.5) {
      cane(v);
      return;
    }
    float d = vStrip.x;
    float half_ = max(vStrip.y, 1e-4);
    float blur = vStrip.z;
    float alpha = stripShare(d, half_, blur) * discShare(vEnds.x / blur) * discShare(vEnds.y / blur);
    if (alpha < 0.01) discard;

    vec3 along = normalize(vAlong);
    vec3 face = normalize(vFace);
    vec3 right = normalize(vBladeX);
    // Place on the blade: -1..1 across it, 0..1 along it.
    float own = dot(right, normalize(vSide)) < 0.0 ? -1.0 : 1.0;
    float a = clamp(d / (half_ + 0.4 * blur), -1.0, 1.0) * own;
    float t = clamp(vStrip.w, 0.0, 1.0);
    vec2 plane = vec2(a * ${f(BLADE_SLENDER)} * 1.62 * pow(max(t, 1e-3), 0.42) * pow(max(1.0 - t, 1e-3), 0.86), 0.5 - t) * ${f(PAINTED_LENGTH)};

    Bead bead = noBead();
    if (uWetness > 0.0) {
      bead = beadOn(plane, uDropLayer, right, -along, v, blur / vLength);
      a = clamp(a + bead.shift.x / ${f(BLADE_SLENDER * PAINTED_LENGTH)}, -1.0, 1.0);
      t = clamp(t - bead.shift.y * ${f(1 / PAINTED_LENGTH)}, 0.0, 1.0);
    }

    // Folded a little along its midrib, its margins curling down.
    float fold = smoothstep(0.0, 0.3, abs(a)) * sign(a);
    vec3 n = normalize(face + right * (0.20 * fold + 0.24 * a * a * a));
    // How much of its drawing is left out of focus.
    float width = half_ + 1e-4;
    float detail = 1.0 / (1.0 + 9.0 * (blur * blur) / (width * width));

    float hue = vOwn.z;
    vec3 green = mix(vec3(0.050, 0.132, 0.034), vec3(0.132, 0.258, 0.040), smoothstep(0.0, 0.42, hue));
    green = mix(green, vec3(0.300, 0.420, 0.062), smoothstep(0.42, 0.8, hue));
    vec3 albedo = mix(green, vec3(0.560, 0.410, 0.120), smoothstep(0.84, 0.98, hue));
    // Paler toward its tip, deep where it leaves the twig; long streaks along the veins.
    albedo *= mix(0.74, 1.16, smoothstep(0.0, 0.75, t));
    float streaks = texture2D(uNoiseTex, vec2(a * 0.42 + vOwn.x * 5.0, t * 0.05 + vOwn.x)).r;
    float blotches = texture2D(uNoiseTex, vec2(t * 0.55 + vOwn.x * 3.0, a * 0.06 + vOwn.x * 2.0)).b;
    albedo *= 1.0 + detail * (0.75 * (streaks - 0.5) + 0.4 * (blotches - 0.5));
    albedo *= 1.0 + 0.10 * detail * sin(a * 24.0);
    // The midrib stands out pale, beside a fine shadow.
    float rib = a * width / (0.075 * width + 0.0012 + 0.5 * blur);
    float ribbed = detail * (1.0 - smoothstep(0.75, 0.97, t));
    albedo = mix(albedo, albedo * 1.35 + vec3(0.075, 0.085, 0.022), ribbed * exp(-rib * rib));
    albedo *= 1.0 - 0.24 * ribbed * exp(-(rib - 2.0) * (rib - 2.0));
    // Some have dried at the very tip.
    float dry = smoothstep(0.62, 0.7, vOwn.x) * smoothstep(0.90 - 0.1 * blotches, 0.99, t);
    albedo = mix(albedo, vec3(0.36, 0.235, 0.09), 0.85 * dry);
    albedo *= 1.0 - 0.2 * detail * smoothstep(0.72, 1.0, abs(a));

    if (dot(n, v) < 0.0) {
      n = -n;
      albedo = leafUnderside(albedo);
    }
    // Under the leaves around it at its foot, out in the light at its tip.
    float shade = vOwn.y * mix(0.8, 1.0, smoothstep(0.0, 0.45, t));
    vec3 light = lightOn(n);
    float form = canopyForm(n);
    vec3 sheen = uSun * leafSheen(n, v, uSunDir);
    if (uLampLevel > 0.0) sheen += uLampColor * (uLampLevel * LAMP_SURFACE * 3.14159) * leafSheen(n, v, LAMP_DIR);
    vec3 glow = canopyBacklight(albedo, vec2(a * 0.3, 0.3), n, shade);
    vec3 color = (albedo * light + glow + sheen) * (form * canopyShade(shade));
    if (uWetness > 0.0) color = wetLeaf(color, bead, shade);
    gl_FragColor = vec4(color, alpha);
  }
`;

/** Attributes of one draw call of bamboo; every piece writes its own slot. */
export class BambooSheet {
  public readonly mesh: THREE.Mesh;
  private readonly geometry = createBambooGeometry();
  public readonly from: Float32Array;
  public readonly to: Float32Array;
  public readonly begin: Float32Array;
  public readonly end: Float32Array;
  public readonly face: Float32Array;
  public readonly look: Float32Array;
  private readonly attributes: THREE.InstancedBufferAttribute[] = [];

  constructor(material: THREE.Material, count: number, renderOrder: number) {
    const attribute = (name: string): Float32Array => {
      const values = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute(name, values);
      this.attributes.push(values);
      return values.array as Float32Array;
    };
    this.from = attribute('aFrom');
    this.to = attribute('aTo');
    this.begin = attribute('aBegin');
    this.end = attribute('aEnd');
    this.face = attribute('aFace');
    this.look = attribute('aLook');
    this.geometry.instanceCount = count;
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
  }

  /** Sends all poses to the GPU. */
  public flush(): void {
    for (const attribute of this.attributes) attribute.needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
  }
}
