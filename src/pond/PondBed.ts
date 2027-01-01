import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, MoodPreset, PondSeason } from '../types/pond';
import { glslFloat as f, type OverheadLightUniforms } from '../utils/overheadLightGlsl';
import {
  createUnderwaterShadingUniforms,
  UNDERWATER_SHADING_GLSL,
  type UnderwaterShadingUniforms,
} from '../utils/underwaterShadingGlsl';
import { bedUndulation, type PondHabitat } from './PondHabitat';
import { PondRocks } from './PondRocks';
import { UnderwaterCurrent } from './UnderwaterCurrent';
import { WaterPlants } from './WaterPlants';

const OL = POND_CONFIG.overheadLight;
const WINTER = POND_CONFIG.winter.floor;
const AUTUMN = POND_CONFIG.autumn;
const v3 = (c: readonly [number, number, number]): string => `vec3(${c.map(f).join(', ')})`;
/** `uSeason` of the baked floor. */
const FLOOR_SEASON: Readonly<Record<PondSeason, number>> = { autumn: 0, sakura: 1, winter: 2 };
/**
 * Stones whose contact shade & sun shadow the bed shader draws, in habitat order: feature stones,
 * shoreline boulders, then as many cobbles as fit.
 */
const MAX_BED_ROCKS = 28;
const MAX_BED_PLANTS = 12;
/**
 * Floor mesh size relative to the water plane. The tilted view reaches ~1.44x further on the bed
 * than on the surface along the far edge (z ≈ -7.56), plus room for refraction shifts.
 */
const FLOOR_OVERSCAN = 1.7;
const STATIC_FLOOR_SIZE = 1024;
const STATIC_SHADOW_SIZE = 256;

const BAKE_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Baked once on init, resize, and WebGL context restore: procedural silt, sand drifts, algae film,
 * soft riverbed pebbles & gravel collars, sunken silt-leaves, rock contact AO, and plant mulm.
 * RGB = sqrt(albedo) (for extra dark-tone precision in 8-bit), A = floorAo.
 */
const STATIC_FLOOR_FRAGMENT = /* glsl */ `
  precision highp float;
  #define MAX_BED_ROCKS ${MAX_BED_ROCKS}
  #define MAX_BED_PLANTS ${MAX_BED_PLANTS}

  uniform sampler2D uNoiseTex;
  uniform vec2 uFloorSpan;
  uniform vec4 uRocks[MAX_BED_ROCKS];   // x, z, footprint radius, height (radius 0 = unused)
  uniform vec4 uPlants[MAX_BED_PLANTS]; // x, z, radius, kind (radius 0 = unused)
  uniform float uSeason;                // 0 = autumn leaves, 1 = cherry petals on the silt, 2 = winter
  varying vec2 vUv;

  float mod256(float x) {
    return x - floor(x * 0.00390625) * 256.0;
  }

  vec2 hash22(vec2 p) {
    float px = mod256(p.x);
    float py = mod256(p.y);
    float u = mod256(2.0 * px * px + 37.0 * px + 17.0);
    float v = mod256(2.0 * py * py + 53.0 * py + 29.0);
    float uvSum = u + v;
    float uvDiff = u - v;
    float m1 = mod256(2.0 * uvSum * uvSum + 71.0 * u + 113.0 * v + 41.0);
    float m2 = mod256(2.0 * uvDiff * uvDiff + 97.0 * v + 43.0 * u + 83.0);
    return vec2(m1, m2) * 0.00390625;
  }

  float texFbm(vec2 p) {
    vec4 s1 = texture2D(uNoiseTex, p * 0.075);
    vec4 s2 = texture2D(uNoiseTex, p * 0.15 + vec2(0.41, 0.27));
    return s1.r * 0.40 + s1.g * 0.30 + s2.g * 0.20 + s2.b * 0.10;
  }

  // Soft, partially silt-buried riverbed pebbles (clustered organically around stones & gravel patches).
  vec4 pebble(vec2 q, float density, vec3 lightDir) {
    vec2 cell = floor(q);
    vec2 fr = q - cell;
    vec2 h = hash22(cell);
    if (h.x > density) return vec4(0.0, 0.5, 0.0, 0.0);
    vec2 h2 = hash22(cell + vec2(37.0, 11.0));
    vec2 c = 0.5 + (h2 - 0.5) * 0.34;
    float rad = 0.14 + 0.14 * h.y;
    float ang = h2.x * 6.2831;
    vec2 d = fr - c;
    vec2 dr = vec2(cos(ang) * d.x - sin(ang) * d.y, sin(ang) * d.x + cos(ang) * d.y);
    dr.x /= 1.0 + 0.55 * h2.y;
    float e = length(dr) / rad;
    // Softer rim so pebbles sit half-buried in silt rather than reading as crisp dots.
    float cover = (1.0 - smoothstep(0.55, 1.0, e)) * (0.65 + 0.35 * h.y);
    float dome = sqrt(max(0.0, 1.0 - min(e, 1.0) * min(e, 1.0)));
    vec3 n = normalize(vec3(d.x / rad, dome * 1.3 + 0.2, d.y / rad));
    float shade = clamp(dot(n, lightDir) * 0.55 + 0.45, 0.0, 1.0);
    vec2 ds = dr + lightDir.xz * 0.32;
    float shadow = (1.0 - smoothstep(0.75, 1.35, length(ds) / rad)) * (1.0 - cover);
    return vec4(cover, shade, fract(h2.x * 7.0 + h.y * 3.0), shadow);
  }

  vec3 pebbleColor(float k) {
    vec3 c = mix(vec3(0.20, 0.19, 0.175), vec3(0.24, 0.205, 0.155), smoothstep(0.15, 0.35, k));
    c = mix(c, vec3(0.115, 0.115, 0.105), smoothstep(0.35, 0.5, k) * (1.0 - smoothstep(0.55, 0.6, k)));
    c = mix(c, vec3(0.23, 0.165, 0.115), smoothstep(0.6, 0.7, k) * (1.0 - smoothstep(0.78, 0.82, k)));
    c = mix(c, vec3(0.30, 0.29, 0.265), smoothstep(0.93, 0.98, k));
    return c;
  }

  // A few waterlogged sunken leaves resting on the silt (one per sparse cell).
  vec4 sunkenLeaf(vec2 q, float share) {
    vec2 cell = floor(q);
    vec2 h = hash22(cell + vec2(91.0, 17.0));
    if (h.x > share) return vec4(0.0);
    vec2 h2 = hash22(cell + vec2(5.0, 63.0));
    vec2 d = q - cell - (0.5 + (h2 - 0.5) * 0.3);
    float ang = h2.x * 6.2831;
    vec2 dr = vec2(cos(ang) * d.x - sin(ang) * d.y, sin(ang) * d.x + cos(ang) * d.y);
    float L = 0.16 + 0.07 * h.y;
    float x = dr.x / L;
    float w = 0.42 * L * max(0.0, 1.0 - x * x) * (1.0 + 0.25 * x);
    float leaf = (1.0 - smoothstep(w * 0.8, w, abs(dr.y))) * step(abs(x), 1.0);
    float rib = (1.0 - smoothstep(0.0, 0.012, abs(dr.y))) * leaf;
    return vec4(leaf, rib, h2.y, 0.0);
  }

  // A few small fallen cherry petals instead: a soft oval with a notched tip and a rosy foot.
  vec4 sunkenPetal(vec2 q) {
    vec2 cell = floor(q);
    vec2 h = hash22(cell + vec2(47.0, 131.0));
    if (h.x > 0.2) return vec4(0.0);
    vec2 h2 = hash22(cell + vec2(19.0, 83.0));
    vec2 d = q - cell - (0.5 + (h2 - 0.5) * 0.6);
    float ang = h2.x * 6.2831;
    vec2 dr = vec2(cos(ang) * d.x - sin(ang) * d.y, sin(ang) * d.x + cos(ang) * d.y);
    float L = 0.075 + 0.04 * h.y;
    float x = dr.x / L;
    float tip = 1.0 - 0.24 * (1.0 - smoothstep(0.0, 0.24 * L, abs(dr.y)));
    float w = 0.66 * L * sqrt(max(0.0, 1.0 - x * x)) * (1.0 + 0.3 * x);
    float petal = (1.0 - smoothstep(w * 0.7, w, abs(dr.y))) * (1.0 - smoothstep(tip - 0.16, tip, x)) * step(-1.0, x);
    return vec4(petal, smoothstep(0.4, -0.9, x), h2.y, 0.0);
  }

  void main() {
    vec2 xz = (vUv - 0.5) * uFloorSpan;
    vec2 warp = vec2(texFbm(xz * 0.9) - 0.5, texFbm(xz * 0.9 + vec2(5.2, 1.7)) - 0.5);

    // 1. Soft organic silt: broad darker and paler blotches with fine grain.
    float siltLarge = texFbm(xz * 0.32 + warp * 0.5);
    float siltMid = texFbm(xz * 1.5 + vec2(3.3, -1.2));
    float grain = texture2D(uNoiseTex, xz * 0.27).a;
    vec3 albedo = mix(vec3(0.10, 0.09, 0.066), vec3(0.18, 0.16, 0.115), smoothstep(0.28, 0.72, siltLarge));
    albedo *= 0.86 + 0.28 * siltMid;

    // Paler sand drifts with faint ripple marks, and a greenish algae film in places.
    float sandMask = smoothstep(0.52, 0.7, texFbm(xz * 0.21 + warp * 0.45 + vec2(7.7, 2.9)));
    float marks = sin(dot(xz, vec2(0.6, 0.8)) * 10.0 + warp.x * 9.0) * 0.5 + 0.5;
    albedo = mix(albedo, vec3(0.215, 0.195, 0.145) * (0.9 + 0.14 * marks), sandMask * 0.8);
    float algaeMask = smoothstep(0.5, 0.78, texFbm(xz * 0.55 + vec2(11.0, 4.0) + warp * 0.3)) * (1.0 - sandMask * 0.6);
    // Autumn: what the summer grew is dying back.
    if (uSeason < 0.5) algaeMask *= ${f(AUTUMN.floor.algae)};
    // Winter: the algae die back, the clean silt under them shows its cool mineral grey.
    if (uSeason >= 1.5) {
      algaeMask *= ${f(WINTER.algae)};
      albedo = mix(albedo, albedo * ${v3(WINTER.siltTint)}, ${f(WINTER.siltMix)});
    }
    albedo = mix(albedo, vec3(0.085, 0.12, 0.045), algaeMask * 0.55);
    albedo *= 0.9 + 0.2 * grain;

    // 2. Stones: contact shade where silt banks against them and loose gravel collars.
    float ao = 1.0;
    float scree = 0.0;
    for (int i = 0; i < MAX_BED_ROCKS; i++) {
      vec4 r = uRocks[i];
      if (r.z <= 0.0) continue;
      float d = length(xz - r.xy);
      float rim = max(d - r.z * 0.82, 0.0);
      ao *= 1.0 - 0.5 * exp(-rim * 7.0) * min(1.0, r.w * 2.5);
      scree = max(scree, 1.0 - smoothstep(r.z, r.z + 0.52 + r.w * 0.32, d));
    }

    // Plant beds: dark organic mulm and shade under the leaves.
    float mulm = 0.0;
    for (int i = 0; i < MAX_BED_PLANTS; i++) {
      vec4 pl = uPlants[i];
      if (pl.z <= 0.0) continue;
      float d = length(xz - pl.xy);
      mulm = max(mulm, 1.0 - smoothstep(pl.z * 0.3, pl.z * 1.25, d));
    }
    albedo = mix(albedo, vec3(0.06, 0.065, 0.035), mulm * 0.6);

    // 3. Sparse loose pebbles and fine gravel, gathered in patches and around the stones.
    //    Sand drifts partially bury open-floor pebbles for a softer natural bed.
    float gravelMask = smoothstep(0.57, 0.8, texFbm(xz * 0.28 + warp * 0.35 + vec2(2.1, 9.4)));
    gravelMask = max(gravelMask * (1.0 - sandMask * 0.45), scree * 0.88) * (1.0 - mulm * 0.7);
    vec3 pebLight = normalize(vec3(-0.35, 0.88, -0.32));
    mat2 rotA = mat2(0.8, -0.6, 0.6, 0.8);
    mat2 rotB = mat2(0.28, 0.96, -0.96, 0.28);
    vec4 big = pebble(rotA * xz * 3.0 + warp * 0.6, mix(0.012, 0.48, gravelMask), pebLight);
    vec4 fine = pebble(rotB * xz * 10.0 + warp * 1.5, mix(0.010, 0.70, gravelMask), pebLight);
    vec3 fineCol = mix(pebbleColor(fine.z), albedo, 0.52) * (0.76 + 0.42 * fine.y);
    albedo = mix(albedo * (1.0 - fine.w * 0.22), fineCol, fine.x * 0.45);
    vec3 bigCol = mix(pebbleColor(big.z), albedo, 0.34) * (0.68 + 0.50 * big.y);
    albedo = mix(albedo * (1.0 - big.w * 0.28), bigCol, big.x * 0.86);

    if (uSeason < 0.5) {
      // Waterlogged sunken leaves (ginkgo gold, maple rust, old brown) half-dusted with silt.
      vec4 leaf = sunkenLeaf(mat2(0.6, 0.8, -0.8, 0.6) * xz * 0.75 + warp * 0.2, ${f(AUTUMN.floor.leafShare)});
      vec3 leafCol = mix(vec3(0.17, 0.09, 0.035), vec3(0.3, 0.2, 0.06), smoothstep(0.3, 0.7, leaf.z));
      leafCol = mix(leafCol, vec3(0.26, 0.08, 0.04), smoothstep(0.75, 0.9, leaf.z));
      albedo = mix(albedo, leafCol * (1.0 - leaf.y * 0.3), leaf.x * ${f(AUTUMN.floor.leafAlpha)} * (1.0 - big.x));
    } else if (uSeason >= 1.5) {
      // Winter: a few old leaves, black and thin, sunk half into the silt.
      vec4 leaf = sunkenLeaf(mat2(0.6, 0.8, -0.8, 0.6) * xz * 0.75 + warp * 0.2, 0.2);
      albedo = mix(albedo, ${v3(WINTER.leafColor)} * (1.0 - leaf.y * 0.3), leaf.x * ${f(WINTER.leafAlpha)} * (1.0 - big.x));
    } else {
      // Spring: petals gone cream and dusty blush under a film of silt.
      vec4 petal = sunkenPetal(mat2(0.6, 0.8, -0.8, 0.6) * xz * 1.5 + warp * 0.2);
      vec3 petalCol = mix(vec3(0.24, 0.17, 0.18), vec3(0.29, 0.23, 0.22), petal.z);
      albedo = mix(albedo, petalCol * (1.0 - 0.16 * petal.y), petal.x * 0.42 * (1.0 - big.x));
    }

    float floorAo = ao * (1.0 - mulm * 0.25);
    gl_FragColor = vec4(sqrt(max(albedo, vec3(0.0))), clamp(floorAo, 0.0, 1.0));
  }
`;

/**
 * Baked only when habitat or uShadowDir shifts (> 0.015):
 * R = sunLit (rock cast shadows + plant mulm shade), G = siltLarge (for floorDayLight tint variation).
 */
const STATIC_SHADOW_FRAGMENT = /* glsl */ `
  precision highp float;
  #define MAX_BED_ROCKS ${MAX_BED_ROCKS}
  #define MAX_BED_PLANTS ${MAX_BED_PLANTS}

  uniform sampler2D uNoiseTex;
  uniform vec2 uFloorSpan;
  uniform vec3 uShadowDir;
  uniform vec4 uRocks[MAX_BED_ROCKS];
  uniform vec4 uPlants[MAX_BED_PLANTS];
  varying vec2 vUv;

  float texFbm(vec2 p) {
    vec4 s1 = texture2D(uNoiseTex, p * 0.075);
    vec4 s2 = texture2D(uNoiseTex, p * 0.15 + vec2(0.41, 0.27));
    return s1.r * 0.40 + s1.g * 0.30 + s2.g * 0.20 + s2.b * 0.10;
  }

  void main() {
    vec2 xz = (vUv - 0.5) * uFloorSpan;
    float sunShadow = 0.0;
    vec2 shadowShift = -uShadowDir.xz / max(uShadowDir.y, 0.35);
    for (int i = 0; i < MAX_BED_ROCKS; i++) {
      vec4 r = uRocks[i];
      if (r.z <= 0.0) continue;
      float sd = length(xz - (r.xy + shadowShift * r.w * 0.55)) / (r.z * 0.95);
      sunShadow = max(sunShadow, (1.0 - smoothstep(0.55, 1.15, sd)) * min(1.0, r.w * 2.0));
    }
    float mulm = 0.0;
    for (int i = 0; i < MAX_BED_PLANTS; i++) {
      vec4 pl = uPlants[i];
      if (pl.z <= 0.0) continue;
      float d = length(xz - pl.xy);
      mulm = max(mulm, 1.0 - smoothstep(pl.z * 0.3, pl.z * 1.25, d));
    }
    float sunLit = (1.0 - sunShadow * 0.78) * (1.0 - mulm * 0.35);
    vec2 warp = vec2(texFbm(xz * 0.9) - 0.5, texFbm(xz * 0.9 + vec2(5.2, 1.7)) - 0.5);
    float siltLarge = texFbm(xz * 0.32 + warp * 0.5);
    gl_FragColor = vec4(clamp(sunLit, 0.0, 1.0), clamp(siltLarge, 0.0, 1.0), 0.0, 1.0);
  }
`;

const BED_VERTEX = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vNormal;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const BED_FRAGMENT = /* glsl */ `
  precision highp float;
  ${UNDERWATER_SHADING_GLSL}

  uniform sampler2D uStaticFloor;
  uniform sampler2D uStaticShadow;
  uniform vec2 uFloorSpan;

  varying vec3 vWorldPos;
  varying vec3 vNormal;

  void main() {
    vec3 p = vWorldPos;
    vec2 xz = p.xz;
    vec2 floorUv = clamp(xz / max(uFloorSpan, vec2(0.1)) + 0.5, 0.001, 0.999);

    // 1. Sample pre-baked static floor (albedo, AO) and stone cast-shadow map (zero per-frame loops).
    vec4 baked = texture2D(uStaticFloor, floorUv);
    vec3 albedo = baked.rgb * baked.rgb;
    float floorAo = baked.a;
    vec2 sh = texture2D(uStaticShadow, floorUv).rg;
    float sunLit = sh.r;
    float siltLarge = sh.g;

    // 2. Shared underwater daylight and water veil, cloud shadows, bank shade.
    vec3 N = normalize(vNormal);
    vec3 floorColor = floorDayLight(albedo, p, N, floorAo, siltLarge);
    float cloudSunMask = cloudSunMaskAt(xz);
    floorColor *= mix(1.0, cloudSunMask, 0.45);
    float bankShade = bankShadeAt(xz);
    float sunPatch = sunPatchAt(xz);
    floorColor *= mix(1.06, 0.48, bankShade) * mix(mix(0.84, 1.1, sunPatch), 1.0, ${f(OL.evenness)} * uLampShare);
    floorColor *= mix(1.0, sunLit, 0.6);
    if (uAutumnMix > 0.0) {
      // The low sun comes in between the trees: honey-coloured patches, and cool teal shade between them.
      float sunny = sunPatch * cloudSunMask * sunLit * (1.0 - bankShade);
      float golden = smoothstep(0.55, 0.95, uSunColor.r - uSunColor.b);
      vec3 honey = mix(${v3(AUTUMN.water.sunlit)}, ${v3(AUTUMN.water.golden)}, golden);
      floorColor *= mix(vec3(1.0), mix(${v3(AUTUMN.water.shaded)}, honey, sunny), uAutumnMix * (1.0 - uLampShare));
    }

    // 3. Physical wave-driven sun caustics (WaterWaves) + live ripple caustics (3-tap derivative map).
    vec3 ambientC = vec3(0.0);
    if (uCausticStrength > 0.01 && uLampShare < 0.99) {
      ambientC = waveCausticRGB(p) * sunPatch * (1.0 - 0.6 * uLampShare);
    }
    float liveDim;
    vec3 liveCaustic = liveRippleCaustic(p, liveDim);
    float lightMask = (1.0 - bankShade * 0.7) * cloudSunMask * sunLit;
    vec3 totalCaustic = (ambientC * vec3(0.32, 0.30, 0.22) + liveCaustic * 0.6) * uSunColor * uCausticStrength * lightMask;
    if (uAutumnMix > 0.0) totalCaustic *= mix(1.0, ${f(AUTUMN.water.caustics)}, uAutumnMix * (1.0 - uLampShare));

    // 4. The overhead light: the same everywhere on the floor, shaded only by what stands on it.
    vec3 lampFloor = albedo * floorAo * lampLightBelow(N, -p.y) * mix(1.0, sunLit, 0.8)
                   * (1.0 + liveCaustic.g * 0.35) * ${f(OL.floorGain)};

    vec3 lightningBed = vec3(0.45, 0.62, 0.82) * uLightningFlash * (0.12 + 0.18 * liveCaustic.g);
    gl_FragColor = vec4((floorColor + lampFloor) * liveDim + totalCaustic + lightningBed, 1.0);
  }
`;

/**
 * Natural garden-pond floor: soft organic silt with paler sand drifts, algae film, sparse loose
 * pebbles and fine gravel gathered in patches and around stones, a few waterlogged sunken leaves,
 * and dark mulm under the plant beds; contact shade and sun shadows from the stones (baked into
 * offscreen targets on init/resize/sun-shift so normal frames pay zero rock/plant loops); wave-driven
 * optical caustics, live ripple-focused caustics, drifting cloud shadows and the overhead light.
 * Also owns the habitat renderers (`PondRocks`, `WaterPlants`), which share its uniforms.
 */
export class PondBed {
  public readonly group = new THREE.Group();
  public readonly rocks: PondRocks;
  public readonly plants: WaterPlants;
  /** Surges along the floor: they lay the plants over and sweep sunken leaves away. */
  public readonly current = new UnderwaterCurrent();
  private readonly floorMesh: THREE.Mesh;
  private readonly floorMaterial: THREE.ShaderMaterial;
  /** Uniforms shared by everything on the floor (and `ShorelineBoulders`). */
  public readonly shared: UnderwaterShadingUniforms;
  private readonly rockSlots: THREE.Vector4[] = [];
  private readonly plantSlots: THREE.Vector4[] = [];
  private readonly floorSpanUniform = new THREE.Vector2();
  private readonly bakeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly bakeGeo = new THREE.PlaneGeometry(2, 2);
  private readonly staticFloorScene = new THREE.Scene();
  private readonly staticShadowScene = new THREE.Scene();
  private readonly staticFloorMaterial: THREE.ShaderMaterial;
  private readonly staticShadowMaterial: THREE.ShaderMaterial;
  private readonly staticFloorTarget: THREE.WebGLRenderTarget;
  private readonly staticShadowTarget: THREE.WebGLRenderTarget;
  private readonly lastShadowDir = new THREE.Vector3(99, 99, 99);
  private floorBakeDirty = true;
  private shadowBakeDirty = true;
  private readonly tmpColor = new THREE.Color();
  private readonly tmpVec = new THREE.Vector3();
  private floorSpanX: number;
  private floorSpanZ: number;
  private habitatVersion = -1;

  constructor(
    private readonly habitat: PondHabitat,
    halfWidth: number,
    halfHeight: number,
    waterSpanX: number,
    waterSpanZ: number,
    rippleTexture: THREE.Texture,
    rippleTexel: THREE.Vector2,
    rippleEncoded: boolean,
    mood: MoodPreset,
    overheadLight: OverheadLightUniforms,
    noiseTexture: THREE.Texture,
    wavesTexture: THREE.Texture,
    sharedCloudOffset: THREE.Vector2 = new THREE.Vector2(),
  ) {
    const bedY = -POND_CONFIG.bedDepth;
    this.shared = createUnderwaterShadingUniforms(
      halfWidth,
      halfHeight,
      waterSpanX,
      waterSpanZ,
      rippleTexture,
      rippleTexel,
      rippleEncoded,
      mood,
      overheadLight,
      noiseTexture,
      wavesTexture,
      sharedCloudOffset,
    );
    for (let i = 0; i < MAX_BED_ROCKS; i++) this.rockSlots.push(new THREE.Vector4());
    for (let i = 0; i < MAX_BED_PLANTS; i++) this.plantSlots.push(new THREE.Vector4());

    // Gently undulating floor (sized generously for refraction overscan).
    this.floorSpanX = waterSpanX * FLOOR_OVERSCAN;
    this.floorSpanZ = waterSpanZ * FLOOR_OVERSCAN;
    this.floorSpanUniform.set(this.floorSpanX, this.floorSpanZ);

    this.staticFloorTarget = new THREE.WebGLRenderTarget(STATIC_FLOOR_SIZE, STATIC_FLOOR_SIZE, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.staticShadowTarget = new THREE.WebGLRenderTarget(STATIC_SHADOW_SIZE, STATIC_SHADOW_SIZE, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    this.staticFloorMaterial = new THREE.ShaderMaterial({
      vertexShader: BAKE_VERTEX,
      fragmentShader: STATIC_FLOOR_FRAGMENT,
      uniforms: {
        uNoiseTex: { value: noiseTexture },
        uFloorSpan: { value: this.floorSpanUniform },
        uRocks: { value: this.rockSlots },
        uPlants: { value: this.plantSlots },
        uSeason: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
    });
    const floorQuad = new THREE.Mesh(this.bakeGeo, this.staticFloorMaterial);
    floorQuad.frustumCulled = false;
    this.staticFloorScene.add(floorQuad);

    this.staticShadowMaterial = new THREE.ShaderMaterial({
      vertexShader: BAKE_VERTEX,
      fragmentShader: STATIC_SHADOW_FRAGMENT,
      uniforms: {
        uNoiseTex: { value: noiseTexture },
        uFloorSpan: { value: this.floorSpanUniform },
        uShadowDir: overheadLight.uShadowDir,
        uRocks: { value: this.rockSlots },
        uPlants: { value: this.plantSlots },
      },
      depthTest: false,
      depthWrite: false,
    });
    const shadowQuad = new THREE.Mesh(this.bakeGeo, this.staticShadowMaterial);
    shadowQuad.frustumCulled = false;
    this.staticShadowScene.add(shadowQuad);

    this.floorMaterial = new THREE.ShaderMaterial({
      vertexShader: BED_VERTEX,
      fragmentShader: BED_FRAGMENT,
      uniforms: {
        ...this.shared,
        uStaticFloor: { value: this.staticFloorTarget.texture },
        uStaticShadow: { value: this.staticShadowTarget.texture },
        uFloorSpan: { value: this.floorSpanUniform },
      },
    });
    this.floorMesh = new THREE.Mesh(PondBed.createFloorGeometry(this.floorSpanX, this.floorSpanZ), this.floorMaterial);
    this.floorMesh.position.y = bedY;
    // Drawn after the (opaque) stones and plants so floor pixels hidden under them are depth-rejected.
    this.floorMesh.renderOrder = 8;
    this.group.add(this.floorMesh);

    this.rocks = new PondRocks(habitat, this.shared);
    this.plants = new WaterPlants(habitat, this.shared, this.current);
    this.group.add(this.rocks.mesh, this.plants.mesh);
    this.syncHabitat();
  }

  /**
   * HalfFloat mode: floor, stones and plants read grid-resolution ripple curvature from
   * `RippleSimulation.derivativeTexture` (3 fetches per pixel instead of 27).
   */
  public useRippleDerivatives(derivTexture: THREE.Texture): void {
    this.shared.uRippleDeriv.value = derivTexture;
    for (const mat of [this.floorMaterial, this.rocks.material, this.plants.material]) {
      mat.defines = { ...mat.defines, RIPPLE_DERIV: 1 };
      mat.needsUpdate = true;
    }
  }

  /** Marks baked GPU targets dirty (called after WebGL context restore, Contract 13). */
  public markBakedDirty(): void {
    this.floorBakeDirty = true;
    this.shadowBakeDirty = true;
  }

  /** What lies on the silt: autumn leaves, cherry petals or next to nothing (baked again with the next frame). */
  public setSeason(season: PondSeason): void {
    this.staticFloorMaterial.uniforms.uSeason.value = FLOOR_SEASON[season];
    this.floorBakeDirty = true;
  }

  /**
   * Re-bakes the static floor texture (on init/resize/restore) and stone shadow map (when sun/lamp
   * shadow direction shifts). Costs zero GPU passes during steady play.
   */
  public bakeIfNeeded(renderer: THREE.WebGLRenderer): void {
    const dir = this.shared.uShadowDir.value;
    if (this.lastShadowDir.distanceToSquared(dir) > 0.000225) {
      this.shadowBakeDirty = true;
    }
    if (!this.floorBakeDirty && !this.shadowBakeDirty) return;

    const prevTarget = renderer.getRenderTarget();
    if (this.floorBakeDirty) {
      renderer.setRenderTarget(this.staticFloorTarget);
      renderer.render(this.staticFloorScene, this.bakeCamera);
      this.floorBakeDirty = false;
    }
    if (this.shadowBakeDirty) {
      renderer.setRenderTarget(this.staticShadowTarget);
      renderer.render(this.staticShadowScene, this.bakeCamera);
      this.lastShadowDir.copy(dir);
      this.shadowBakeDirty = false;
    }
    renderer.setRenderTarget(prevTarget);
  }

  public update(
    elapsedTime: number,
    rippleTexture: THREE.Texture,
    rippleSlope: number,
    facetSlope: number,
    lightningFlash = 0,
    dt = 0,
  ): void {
    this.shared.uTime.value = elapsedTime;
    this.shared.uRippleMap.value = rippleTexture;
    this.shared.uWaveSlope.value.set(rippleSlope, facetSlope);
    this.shared.uLightningFlash.value = lightningFlash;
    this.plants.update(dt);
  }

  /** Call after `PondHabitat.resize()`. */
  public resize(halfWidth: number, halfHeight: number, waterSpanX: number, waterSpanZ: number): void {
    this.shared.uHalfSize.value.set(halfWidth, halfHeight);
    this.shared.uWaterSpan.value.set(waterSpanX, waterSpanZ);

    // Rebuild floor geometry if device rotation / viewport resize expands beyond the current mesh span.
    const neededX = waterSpanX * FLOOR_OVERSCAN;
    const neededZ = waterSpanZ * FLOOR_OVERSCAN;
    if (neededX > this.floorSpanX * 0.96 || neededZ > this.floorSpanZ * 0.96) {
      this.floorSpanX = Math.max(this.floorSpanX, neededX);
      this.floorSpanZ = Math.max(this.floorSpanZ, neededZ);
      this.floorSpanUniform.set(this.floorSpanX, this.floorSpanZ);
      this.floorMesh.geometry.dispose();
      this.floorMesh.geometry = PondBed.createFloorGeometry(this.floorSpanX, this.floorSpanZ);
      this.floorBakeDirty = true;
      this.shadowBakeDirty = true;
    }
    this.syncHabitat();
  }

  private syncHabitat(): void {
    if (this.habitatVersion === this.habitat.version) return;
    this.habitatVersion = this.habitat.version;
    this.rocks.syncGeometry();
    this.plants.syncGeometry();
    let n = 0;
    for (const inst of this.habitat.rocks) {
      const r = inst.rock;
      if (r.kind === 'bank' || n >= MAX_BED_ROCKS) continue;
      this.rockSlots[n++].set(r.x, r.z, r.radius, r.height);
    }
    for (; n < MAX_BED_ROCKS; n++) this.rockSlots[n].set(0, 0, 0, 0);
    let m = 0;
    for (const bed of this.habitat.plantBeds) {
      if (m >= MAX_BED_PLANTS) break;
      this.plantSlots[m++].set(bed.x, bed.z, bed.radius, bed.kind);
    }
    for (; m < MAX_BED_PLANTS; m++) this.plantSlots[m].set(0, 0, 0, 0);
    this.floorBakeDirty = true;
    this.shadowBakeDirty = true;
  }

  private static createFloorGeometry(spanX: number, spanZ: number): THREE.PlaneGeometry {
    const floorGeo = new THREE.PlaneGeometry(spanX, spanZ, 44, 44);
    floorGeo.rotateX(-Math.PI / 2);
    const pos = floorGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, bedUndulation(pos.getX(i), pos.getZ(i)));
    }
    floorGeo.computeVertexNormals();
    return floorGeo;
  }

  public applyMood(mood: MoodPreset, lerpFactor = 1): void {
    const u = this.shared;
    u.uDeepColor.value.lerp(this.tmpColor.setHex(mood.waterDeepColor), lerpFactor);
    u.uShallowColor.value.lerp(this.tmpColor.setHex(mood.waterShallowColor), lerpFactor);
    u.uSunColor.value.lerp(this.tmpColor.setHex(mood.sunColor), lerpFactor);
    u.uSunDir.value.lerp(this.tmpVec.set(...mood.sunDirection).normalize(), lerpFactor).normalize();
    u.uCausticStrength.value = THREE.MathUtils.lerp(u.uCausticStrength.value, mood.causticStrength, lerpFactor);

    if ('cloudShadowStrength' in mood) {
      const atm = mood as AtmosphereState;
      u.uCloudShadowStrength.value = THREE.MathUtils.lerp(
        u.uCloudShadowStrength.value,
        atm.cloudShadowStrength,
        lerpFactor,
      );
      u.uWinterMix.value = atm.winterMix;
      u.uAutumnMix.value = atm.autumnMix;
      this.plants.setWind(atm.windStrength);
    }
  }

  public dispose(): void {
    this.floorMesh.geometry.dispose();
    this.floorMaterial.dispose();
    this.staticFloorTarget.dispose();
    this.staticShadowTarget.dispose();
    this.staticFloorMaterial.dispose();
    this.staticShadowMaterial.dispose();
    this.bakeGeo.dispose();
    this.rocks.dispose();
    this.plants.dispose();
  }
}
