import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { lensBlurAt } from '../utils/lens';
import type { PondBounds } from '../types/pond';
import { OVERHEAD_LIGHT_GLSL, glslFloat as f } from '../utils/overheadLightGlsl';
import { BOKEH_BLUR_UNIT, CANOPY_LIGHT_GLSL, LEAF_UNDERSIDE_GLSL } from './leafTexture';
import { WET_LEAF_GLSL } from './leafWetness';
import { BLOOM_RADIUS } from './sakuraTexture';

const BLOOMS = POND_CONFIG.foliage.sakuraBranches.blooms;
const TIERS = POND_CONFIG.foliage.branches.blurRadiusPx.length;

/** What an instance is (`aLeaf.w`). */
export const FOLIAGE_KIND = {
  /** One painted sheet: a leaf, a bud. */
  sheet: 0,
  /** An open blossom: cupped petals, and stamens standing up out of them. */
  blossom: 1,
  /** Only the woody spur a cluster of blossoms grows from. */
  spur: 2,
} as const;

/** What a vertex belongs to (`position.y`). */
const PART = { sheet: 0, stamens: 1, stalk: 2 } as const;

/** Spokes of the sheet, four to a petal, and its rings (share of the painting's width). */
const SPOKES = 20;
const RINGS = [0.13, 0.29, 0.5] as const;
/** The stamens' own little cone: spokes and radius. */
const STAMEN_SPOKES = 10;
const STAMEN_RADIUS = 0.22;
/** Pieces of a stalk along its bend; one more is the calyx tube under a blossom. */
const STALK_PIECES = 5;

/**
 * One piece of foliage: its stalk, a round sheet for its painting, and the stamens. `position` is
 * (x, part, z): the place on the painting, or along (0..1) and across (±1) the stalk. Drawn in this
 * order, and the sheet from its +X side round to the other: a cup leaning toward +X covers itself the
 * right way round, as nothing writes depth.
 */
export function createFoliageGeometry(): THREE.BufferGeometry {
  const position: number[] = [];
  const index: number[] = [];

  for (let i = 0; i <= STALK_PIECES + 1; i++) {
    for (const side of [-1, 1]) position.push(i / STALK_PIECES, PART.stalk, side);
    if (i === 0) continue;
    const a = (i - 1) * 2;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }

  const disc = (part: number, spokes: number, rings: readonly number[]): void => {
    const first = position.length / 3;
    position.push(0, part, 0);
    for (const ring of rings) {
      for (let k = 0; k < spokes; k++) {
        const a = (k / spokes) * Math.PI * 2;
        position.push(Math.cos(a) * ring, part, Math.sin(a) * ring);
      }
    }
    const at = (ring: number, k: number): number => first + 1 + ring * spokes + (k % spokes);
    for (let n = 0; n < spokes; n++) {
      // Sectors 0, -1, 1, -2, 2 ..: from +X round both sides.
      const k = n % 2 === 0 ? n / 2 : spokes - (n + 1) / 2;
      index.push(first, at(0, k + 1), at(0, k));
      for (let ring = 0; ring < rings.length - 1; ring++) {
        const [a, b, c, d] = [at(ring, k), at(ring, k + 1), at(ring + 1, k), at(ring + 1, k + 1)];
        index.push(a, b, c, b, d, c);
      }
    }
  };
  disc(PART.sheet, SPOKES, RINGS);
  disc(PART.stamens, STAMEN_SPOKES, [STAMEN_RADIUS]);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

/**
 * Shape of a leaf blade, the same on the boughs and in the air. `bend`: how far it rises over a place
 * (x across, z along the stem) for x², z² and x·z. It bends on as far as the blade reaches (`reach`).
 */
export const LEAF_BEND_GLSL = /* glsl */ `
  vec2 onBlade(vec2 p, float reach) {
    return p * min(1.0, reach / max(length(p), 1e-5));
  }
  float bladeHeight(vec2 q, vec3 bend) {
    return dot(bend, vec3(q * q, q.x * q.y));
  }
  // How steeply it rises along x and z.
  vec2 bladeSlope(vec2 q, vec3 bend) {
    return 2.0 * bend.xy * q + bend.z * q.yx;
  }
`;

/** Lens blur of straight strands (stalks, twigs, limbs), worked out exactly. */
export const DISC_SHARE_GLSL = /* glsl */ `
  // Share of a unit disc lying left of x: integrating a hard edge over the lens' blur disc.
  float discShare(float x) {
    x = clamp(x, -1.0, 1.0);
    return 0.5 + (x * sqrt(1.0 - x * x) + asin(x)) * 0.31831;
  }
`;

/**
 * Light on foliage up over the pond (leaves, blossoms, bamboo). Needs `OVERHEAD_LIGHT_GLSL` and the
 * uniforms `uAmbient`, `uSun`, `uSunDir`, `uLightningFlash`.
 */
export const LEAF_LIGHT_GLSL = /* glsl */ `
  // Soft sheen, under sun and overhead light, of the airborne leaves' standard material (roughness 0.62, F0 0.04).
  float leafSheen(vec3 n, vec3 v, vec3 l) {
    const float a2 = 0.14776;
    vec3 h = normalize(v + l);
    float nl = max(dot(n, l), 0.0);
    float nv = max(dot(n, v), 0.0);
    float nh = max(dot(n, h), 0.0);
    float d = nh * nh * (a2 - 1.0) + 1.0;
    float smith = nl * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl * nl);
    float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(v, h), 0.0), 5.0);
    return nl * fresnel * (0.5 / max(smith, 1e-4)) * a2 * 0.31831 / (d * d);
  }

  vec3 lightOn(vec3 n) {
    vec3 light = (uAmbient + uSun * max(dot(n, uSunDir), 0.0)) * 0.31831;
    light += uLampColor * (uLampLevel * LAMP_SURFACE * max(dot(n, LAMP_DIR), 0.0));
    return light + vec3(0.10, 0.13, 0.19) * uLightningFlash * (1.0 - 0.6 * abs(n.y));
  }
`;

export const FOLIAGE_VERTEX = /* glsl */ `
  attribute vec4 aLeaf; // painting, share of light, blur tier (0 = sharpest, fractional), kind
  attribute vec4 aShape; // leaf: bend (x², z², xz) and reach; blossom: cup, hollow of its petals, unevenness and its phase
  attribute vec2 aUnder; // which side of it others lie over: light lost per unit along x and z
  attribute vec4 aFoot; // where its stalk starts, and the lens blur there
  attribute vec4 aElbow; // where the stalk bends, and its radius
  attribute vec2 aNeck; // where the stalk ends on the piece (y, z)
  uniform float uInset;
  uniform float uStamens;
  uniform float uTierBlur[${TIERS}];
  varying vec2 vUv;
  varying vec2 vLeafPlane;
  varying vec2 vSlope;
  varying vec3 vAxisX;
  varying vec3 vAxisY;
  varying vec3 vAxisZ;
  varying vec3 vViewDir;
  varying float vShade;
  varying vec4 vStalk; // across (-1..1), radius, lens blur, way along it
  varying vec3 vSide;
  varying vec2 vEnds; // way to both ends of the stalk, as it is seen
  flat varying float vPart;
  flat varying float vKind;
  flat varying float vLayer;
  flat varying float vBlurTier;
  flat varying float vBlur;
  ${LEAF_BEND_GLSL}

  const float R = ${f(BLOOM_RADIUS)};

  // A cherry blossom: petals rising steeply out of the cup and opening out flat, each hollow like a
  // boat, no two quite level. Height over q, and how steeply it rises along x and z.
  vec3 corolla(vec2 q, vec4 s) {
    float r = length(q) / R;
    vec2 outward = r > 1e-4 ? q / (R * r) : vec2(1.0, 0.0);
    float rr = min(r, 1.1);
    float inside = step(r, 1.1);
    float open = 0.35 + rr * rr;
    float a = atan(outward.y, outward.x);
    float five = 0.5 - 0.5 * cos(5.0 * a);
    float two = 2.0 * a + s.w;
    float three = 3.0 * a + 2.3 * s.w;
    float uneven = s.z * (cos(two) + 0.7 * cos(three));
    float height = 1.35 * s.x * rr * rr / open + rr * rr * (s.y * five + uneven);
    float along = inside * (0.945 * s.x * rr / (open * open) + 2.0 * rr * (s.y * five + uneven));
    float sideways = rr * rr / max(r, 1e-4)
      * (2.5 * s.y * sin(5.0 * a) - s.z * (2.0 * sin(two) + 2.1 * sin(three)));
    return vec3(R * height, along * outward + sideways * vec2(-outward.y, outward.x));
  }

  void main() {
    vPart = position.y;
    vKind = aLeaf.w;
    vLayer = aLeaf.x;
    vBlurTier = aLeaf.z;
    vBlur = mix(uTierBlur[int(floor(aLeaf.z))], uTierBlur[int(ceil(aLeaf.z))], fract(aLeaf.z));
    vShade = aLeaf.y;
    vUv = vec2(0.0);
    vLeafPlane = vec2(0.0);
    vSlope = vec2(0.0);
    vStalk = vec4(0.0);
    vSide = vec3(0.0);
    vEnds = vec2(0.0);
    vAxisX = normalize(instanceMatrix[0].xyz);
    vAxisY = normalize(instanceMatrix[1].xyz);
    vAxisZ = normalize(instanceMatrix[2].xyz);
    vec3 world;

    if (vPart > 1.5) {
      vec3 neck = (instanceMatrix * vec4(0.0, aNeck, 1.0)).xyz;
      float t = min(position.x, 1.0);
      world = mix(mix(aFoot.xyz, aElbow.xyz, t), mix(aElbow.xyz, neck, t), t);
      vec3 along = mix(aElbow.xyz - aFoot.xyz, neck - aElbow.xyz, t);
      float radius = aElbow.w;
      if (vKind > 1.5) {
        // Spur: a stout little shoot, a bit thicker again where the stalks leave it.
        radius *= 1.1 - 0.75 * t + 0.6 * t * t;
      } else if (vKind > 0.5) {
        // A blossom's calyx tube, swelling up to its petals.
        radius *= mix(mix(1.25, 1.0, min(t * 4.0, 1.0)), 1.7, smoothstep(0.75, 1.0, t));
        if (position.x > 1.0) {
          world = instanceMatrix[3].xyz;
          along = world - neck;
          radius = aElbow.w * 3.1;
        }
      }
      vec3 toViewer = normalize(cameraPosition - world);
      vec3 lower = aElbow.xyz - aFoot.xyz;
      vec3 upper = neck - aElbow.xyz;
      vec3 calyx = (vKind > 0.5 && vKind < 1.5) ? instanceMatrix[3].xyz - neck : vec3(0.0);
      float lowerWay = length(lower - toViewer * dot(lower, toViewer));
      float upperWay = length(upper - toViewer * dot(upper, toViewer));
      float calyxWay = length(calyx - toViewer * dot(calyx, toViewer));
      vEnds.x = t * (lowerWay * (2.0 - t) + upperWay * t);
      float total = lowerWay + upperWay;
      vEnds.y = total - vEnds.x + calyxWay;
      if (position.x > 1.0) vEnds = vec2(total + calyxWay, 0.0);
      // Seen end-on it has no side of its own.
      vec3 side = cross(toViewer, along);
      side = normalize(side + 0.02 * length(along) * vAxisX + vec3(1e-6, 0.0, 0.0));
      float blur = max(aFoot.w, 1e-4);
      world += side * (position.z * (radius + blur));
      // Leaves carry theirs in the painting; no such stalk is drawn at all.
      if (aElbow.w <= 0.0) world = aFoot.xyz;
      vStalk = vec4(position.z, radius, blur, position.x);
      vSide = side;
    } else {
      vec2 p = position.xz;
      // A blossom's disc ends where its blur does: there is nothing but air to draw beyond.
      if (vKind > 0.5 && vPart < 0.5) p *= min(1.0, 2.0 * uInset * (R * 1.06 + vBlur));
      vLeafPlane = p / uInset;
      vUv = vec2(p.x, -p.y) + 0.5;
      vec3 shape = vec3(0.0);
      // The lens melts petals into each other: close to it a blossom has no folds left to be seen.
      float crisp = 1.0 - 0.7 * smoothstep(0.07, 0.14, vBlur);
      if (vPart > 0.5) {
        // Stamens stand up and outward in a cone; the painting lies on it.
        float r = length(vLeafPlane) / R;
        shape.x = crisp * R * (0.05 + 0.62 * min(r, 0.5));
        vLayer = uStamens;
      } else if (vKind > 0.5) {
        shape = crisp * corolla(vLeafPlane, aShape);
      } else {
        vec2 q = onBlade(vLeafPlane, aShape.w);
        shape = vec3(bladeHeight(q, aShape.xyz), bladeSlope(q, aShape.xyz));
      }
      vSlope = shape.yz;
      vShade = clamp(vShade - dot(aUnder, vLeafPlane), 0.0, 1.0);
      world = (instanceMatrix * vec4(vLeafPlane.x, shape.x, vLeafPlane.y, 1.0)).xyz;
      // Only blossoms have stamens, and a spur is nothing but wood.
      if (vKind > 1.5 || (vPart > 0.5 && vKind < 0.5)) world = instanceMatrix[3].xyz;
    }
    vViewDir = cameraPosition - world;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

export const FOLIAGE_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2DArray uLeaves;
  uniform float uLeafCount;
  uniform float uInset;
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform vec3 uSunDir;
  uniform float uLightningFlash;
  uniform vec3 uStalkFoot;
  uniform vec3 uStalkTip;
  uniform vec3 uBarkLight;
  varying vec2 vUv;
  varying vec2 vLeafPlane;
  varying vec2 vSlope;
  varying vec3 vAxisX;
  varying vec3 vAxisY;
  varying vec3 vAxisZ;
  varying vec3 vViewDir;
  varying float vShade;
  varying vec4 vStalk;
  varying vec3 vSide;
  varying vec2 vEnds; // way to both ends of the stalk, as it is seen
  flat varying float vPart;
  flat varying float vKind;
  flat varying float vLayer;
  flat varying float vBlurTier;
  flat varying float vBlur;
  ${OVERHEAD_LIGHT_GLSL}
  ${CANOPY_LIGHT_GLSL}
  ${LEAF_UNDERSIDE_GLSL}
  ${WET_LEAF_GLSL}
  ${DISC_SHARE_GLSL}
  ${LEAF_LIGHT_GLSL}

  void stalk() {
    float radius = vStalk.y;
    float blur = vStalk.z;
    float d = vStalk.x * (radius + blur);
    // Exact lens blur of a round stalk.
    float alpha = discShare((radius - d) / blur) - discShare((-radius - d) / blur);
    // Its ends are as soft as its sides, and a stalk grows out of its spur without an edge.
    float rooted = 0.5 * blur + (vKind > 1.5 ? 0.0 : 2.0 * radius);
    alpha *= discShare(vEnds.x / rooted - 1.0) * discShare(2.0 * vEnds.y / blur - 1.0);
    if (alpha < 0.01) discard;
    float around = clamp(d / (radius + blur * 0.6), -0.96, 0.96);
    vec3 n = normalize(normalize(vSide) * around + normalize(vViewDir) * sqrt(1.0 - around * around));
    // Sap green flushed with crimson toward the calyx, or bark with a tuft of brown scales at its end.
    vec3 skin = vKind > 1.5
      ? mix(uBarkLight, uStalkFoot, 0.5 * smoothstep(0.6, 1.0, vStalk.w))
      : mix(uStalkFoot, uStalkTip, smoothstep(0.35, 0.95, vStalk.w));
    gl_FragColor = vec4(skin * lightOn(n) * canopyForm(n) * canopyShade(vShade), alpha);
  }

  void main() {
    if (vPart > 1.5) {
      stalk();
      return;
    }
    vec3 v = normalize(vViewDir);
    vec2 uv = vUv;
    // Rain: through a bead another spot of the blade is seen. (Third fetch, and two more on a bead.)
    Bead bead = noBead();
    if (uWetness > 0.0 && vPart < 0.5) {
      bead = beadOn(vLeafPlane, vLayer, vAxisX + vSlope.x * vAxisY, vAxisZ + vSlope.y * vAxisY, v, vBlur);
      uv += vec2(bead.shift.x, -bead.shift.y) * uInset;
    }
    // Blur between the two nearest baked ones, mixed with premultiplied alpha (no halo).
    float tier = floor(vBlurTier);
    vec4 sharper = texture(uLeaves, vec3(uv, vLayer + tier * uLeafCount));
    vec4 softer = texture(uLeaves, vec3(uv, vLayer + ceil(vBlurTier) * uLeafCount));
    vec4 leaf = mix(
      vec4(sharper.rgb * sharper.a, sharper.a), vec4(softer.rgb * softer.a, softer.a), vBlurTier - tier);
    // Nothing of the blurred stamens ends at the rim of their cone.
    if (vPart > 0.5) leaf *= 1.0 - smoothstep(${f(STAMEN_RADIUS * 0.8)}, ${f(STAMEN_RADIUS * 0.95)}, length(vUv - 0.5));
    if (leaf.a < 0.01) discard;
    leaf.rgb /= leaf.a;
    vec3 n = normalize(vAxisY - vSlope.x * vAxisX - vSlope.y * vAxisZ);
    vec3 albedo = leaf.rgb;
    vec3 light;
    float shade = vShade;
    float form;
    float facing = dot(n, v);
    // Where a blade is seen on its edge it has no width left to be seen, blurred as it is.
    leaf.a *= smoothstep(0.0, 0.3, abs(facing));
    if (vKind > 0.5) {
      // Of a cup the near side shows its outside, the far one its inside. Petals are thin: light
      // that falls on one face comes out of the other, so nothing breaks where one turns over.
      if (facing < 0.0) n = -n;
      light = mix(lightOn(n), lightOn(-n), ${f(BLOOMS.thin)}) * ${f(BLOOMS.gain)};
      form = mix(canopyForm(n), canopyForm(-n), ${f(BLOOMS.thin)});
      // Petals take on colour in the shade, not grey: light has come through others on its way.
      float dark = max(1.0 - form, 0.0);
      shade = max(shade - 0.5 * dark, 0.0);
      light *= mix(vec3(1.0), vec3(1.0, 0.86, 0.92), min(2.0 * dark + 0.8 * (1.0 - vShade), 1.0));
      form = max(form, 1.0);
    } else {
      // A leaf turns over as a whole (as the airborne leaf does that takes over when this one is shed).
      if (dot(vAxisY, v) < 0.0) {
        n = -n;
        albedo = leafUnderside(albedo);
      }
      light = lightOn(n);
      form = canopyForm(n);
    }
    vec3 sheen = uSun * leafSheen(n, v, uSunDir);
    if (uLampLevel > 0.0) sheen += uLampColor * (uLampLevel * LAMP_SURFACE * 3.14159) * leafSheen(n, v, LAMP_DIR);
    vec3 glow = canopyBacklight(albedo, vLeafPlane, n, shade);
    vec3 color = (albedo * light + glow + sheen) * (form * canopyShade(shade));
    if (uWetness > 0.0 && vPart < 0.5) color = wetLeaf(color, bead, shade);
    gl_FragColor = vec4(color, leaf.a);
  }
`;

/** One leaf, blossom, bud or spur of the canopy as it is drawn. */
export interface FoliagePiece {
  /** `FOLIAGE_KIND`. */
  readonly kind: number;
  /** Its painting, among those of the season. */
  layer: number;
  /** Width of its painting (world units, full-grown). */
  size: number;
  /** `aShape` of the shader: how its blade is bent, or how its petals open. */
  readonly shape: THREE.Vector4;
  /** Where its stalk ends on it (y, z: shares of its width), and the stalk's radius (0: painted, or none). */
  readonly neckY: number;
  readonly neckZ: number;
  readonly stalk: number;
  /** Live: its middle, how it is turned, and where its stalk starts and bends (world). */
  readonly pos: THREE.Vector3;
  readonly quat: THREE.Quaternion;
  readonly foot: THREE.Vector3;
  readonly bent: THREE.Vector3;
  /** Draw position in its sheet: what lies farther from the viewer comes first. */
  slot: number;
  /** Share of the light that reaches it, and how much of it is lost along its own x and z. */
  shade: number;
  underX: number;
  underZ: number;
}

/** How the paintings are blurred for the lens: `blurRadiusPx` and `blurLeafShare` of the season. */
export interface FoliageBlur {
  readonly tiers: readonly number[];
  readonly inset: number;
}

const MATRIX = new THREE.Matrix4();
const SCALE = new THREE.Vector3();
const NORMAL = new THREE.Vector3();
const SIGHT = new THREE.Vector3();
const AXIS = new THREE.Vector3();
const TURN = new THREE.Quaternion();

/** Foliage drawn in one go. */
export class FoliageSheet {
  public readonly mesh: THREE.InstancedMesh;
  private readonly leaf: THREE.InstancedBufferAttribute;
  private readonly shape: THREE.InstancedBufferAttribute;
  private readonly under: THREE.InstancedBufferAttribute;
  private readonly foot: THREE.InstancedBufferAttribute;
  private readonly elbow: THREE.InstancedBufferAttribute;
  private readonly neck: THREE.InstancedBufferAttribute;

  constructor(material: THREE.Material, count: number, renderOrder: number, private readonly blur: FoliageBlur) {
    const geometry = createFoliageGeometry();
    const attribute = (name: string, size: number): THREE.InstancedBufferAttribute => {
      const values = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size);
      geometry.setAttribute(name, values);
      return values;
    };
    this.leaf = attribute('aLeaf', 4).setUsage(THREE.DynamicDrawUsage);
    this.shape = attribute('aShape', 4);
    this.under = attribute('aUnder', 2);
    this.foot = attribute('aFoot', 4).setUsage(THREE.DynamicDrawUsage);
    this.elbow = attribute('aElbow', 4).setUsage(THREE.DynamicDrawUsage);
    this.neck = attribute('aNeck', 2);
    this.mesh = new THREE.InstancedMesh(geometry, material, count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
  }

  /** What stays as it is until the canopy is laid out anew. */
  public setLook(piece: FoliagePiece): void {
    const { slot, layer, shade, kind, shape, underX, underZ, neckY, neckZ } = piece;
    this.leaf.setXYZW(slot, layer, shade, 0, kind);
    this.shape.setXYZW(slot, shape.x, shape.y, shape.z, shape.w);
    this.under.setXY(slot, underX, underZ);
    this.neck.setXY(slot, neckY, neckZ);
    this.shape.needsUpdate = this.under.needsUpdate = this.neck.needsUpdate = true;
  }

  /** `grown`: its share of its full size. */
  public setPose(piece: FoliagePiece, grown: number, bounds: PondBounds): void {
    const { slot, pos, foot, bent, stalk } = piece;
    // Wood alone still needs a matrix with axes.
    const size = Math.max(piece.size, 1e-3) * grown;
    this.mesh.setMatrixAt(slot, MATRIX.compose(pos, piece.quat, SCALE.setScalar(size)));
    // The lens' blur at its place, in pixels of its own painting.
    const { tiers, inset } = this.blur;
    const px = (lensBlurAt(bounds, pos.y, pos.z) * BOKEH_BLUR_UNIT * inset) / Math.max(size, 1e-4);
    this.leaf.setZ(slot, blurTier(px, tiers));
    this.foot.setXYZW(slot, foot.x, foot.y, foot.z, stalk > 0 ? lensBlurAt(bounds, foot.y, foot.z) : 0);
    this.elbow.setXYZW(slot, bent.x, bent.y, bent.z, stalk * grown);
  }

  public hide({ slot }: FoliagePiece): void {
    this.mesh.setMatrixAt(slot, MATRIX.makeScale(0, 0, 0));
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Sends the poses to the GPU. */
  public flush(): void {
    this.mesh.instanceMatrix.needsUpdate = true;
    this.leaf.needsUpdate = this.foot.needsUpdate = this.elbow.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
  }
}

/** Fractional index into the baked blurs for a blur radius (pixels of a `BOKEH_BLUR_UNIT` texture). */
function blurTier(px: number, tiers: readonly number[]): number {
  if (px <= tiers[0]) return 0;
  for (let i = 1; i < tiers.length; i++) {
    if (px < tiers[i]) return i - 1 + (px - tiers[i - 1]) / (tiers[i] - tiers[i - 1]);
  }
  return tiers.length - 1;
}

/**
 * However the wind turns a blade or blossom, it never shows the viewer its edge: from the cosine
 * `soft` between its face and the line of sight on it yields ever less, and stops well short.
 */
export function keepFacing(quat: THREE.Quaternion, at: THREE.Vector3, bounds: PondBounds, soft: number): void {
  SIGHT.set(-at.x, bounds.cameraY - at.y, bounds.cameraZ - at.z).normalize();
  NORMAL.set(0, 1, 0).applyQuaternion(quat);
  const facing = NORMAL.dot(SIGHT);
  if (facing >= soft) return;
  AXIS.crossVectors(NORMAL, SIGHT);
  const sine = AXIS.length();
  if (sine < 1e-4) return;
  const past = soft - facing;
  const kept = soft - past / (1 + 2.2 * past);
  quat.premultiply(TURN.setFromAxisAngle(AXIS.divideScalar(sine), Math.atan2(sine, facing) - Math.acos(kept)));
}
