import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import { WET_LEAF_GLSL, type WetLeafUniforms } from './leafWetness';

/** Pools per pad: one large beside the stem, smaller ones further out. */
const POOL_COUNT = 3;
/** Rings from raindrops striking a pool: speed (pad units/s) and decay (1/s). */
const RING_SPEED = 0.34;
const RING_DECAY = 4.2;
const VIEWER_Z = Math.tan(THREE.MathUtils.degToRad(POND_CONFIG.cameraTiltDeg));

const PAD_VERTEX_PARS = /* glsl */ `
  varying vec2 vPadPos;
  varying vec3 vPadX;
  varying vec3 vPadZ;
`;

const PAD_FRAGMENT_PARS = /* glsl */ `
  #define POOL_COUNT ${POOL_COUNT}
  uniform vec4 uPools[POOL_COUNT]; // centre (pad units), radius, fullness
  uniform vec4 uPoolHit;           // last raindrop: centre, ring radius, strength
  uniform float uWetLayer;
  varying vec2 vPadPos;
  varying vec3 vPadX;
  varying vec3 vPadZ;
  ${WET_LEAF_GLSL}

  // Signed distance (pad units) to the shore of the pools, positive on the water, and the way
  // in. Pools are rounded drops that melt together where they touch.
  float poolAt(vec2 p, out vec2 inward) {
    p += 0.024 * sin(p.yx * vec2(13.0, 17.0) + uPools[0].xy * 40.0) + 0.009 * sin(p.yx * 31.0);
    float field = 0.0;
    vec2 slope = vec2(0.0);
    for (int i = 0; i < POOL_COUNT; i++) {
      vec2 d = p - uPools[i].xy;
      float r2 = uPools[i].z * uPools[i].z;
      float e = uPools[i].w * exp(-dot(d, d) / r2);
      field += e;
      slope -= 2.0 * d * e / r2;
    }
    float steep = max(length(slope), 1.2);
    inward = slope / steep;
    return (field - 0.5) / steep;
  }
`;

/** The pad seen through its pools: their rounded rims bend the picture of the veins. */
const PAD_MAP_FRAGMENT = /* glsl */ `
  float poolMask = 0.0;
  float poolRim = 0.0;
  float poolShore = -1.0;
  vec2 poolInward = vec2(0.0);
  vec2 poolSlope = vec2(0.0);
  // Rain: through a bead another spot of the pad is seen.
  Bead bead = noBead();
  if (uWetness > 0.0) {
    bead = beadOn(vec2(vMapUv.x - 0.5, 0.5 - vMapUv.y), uWetLayer, vPadX, vPadZ,
      normalize(vViewPosition * mat3(viewMatrix)), 0.0);
  }
  vec4 sampledDiffuseColor = texture2D(map, vMapUv + vec2(bead.shift.x, -bead.shift.y));
  if (uPools[0].w > 0.01) {
    float sd = poolAt(vPadPos, poolInward);
    float aa = max(fwidth(vPadPos.x) + fwidth(vPadPos.y), 1e-4) * 0.6;
    poolMask = smoothstep(-aa, aa, sd);
    poolShore = sd;
    poolRim = exp(-max(sd, 0.0) * 55.0);
    // The water stands proud of the leaf and rounds off at its shore.
    poolSlope = -poolInward * poolRim * 0.75;
    vec2 d = vPadPos - uPoolHit.xy;
    float r = length(d);
    float w = (r - uPoolHit.z) * 30.0;
    poolSlope += d / max(r, 1e-3) * (cos(w * 1.7) * exp(-w * w * 0.5) * uPoolHit.w);
    if (poolMask > 0.0) {
      vec2 bend = poolSlope * 0.022;
      sampledDiffuseColor.rgb = mix(
        sampledDiffuseColor.rgb, texture2D(map, vMapUv + vec2(bend.x, -bend.y)).rgb, poolMask);
    }
  }
  diffuseColor *= sampledDiffuseColor;
`;

const PAD_LIGHT_FRAGMENT = /* glsl */ `
  // Subtle natural waxy cuticle sheen on the cupped suiren rim even when dry.
  {
    vec3 padN = normalize(cross(vPadZ, vPadX));
    float rimCurve = smoothstep(0.16, 0.52, length(vPadPos));
    float waxyGrazing = pow(max(1.0 - max(dot(padN, normalize(vec3(0.0, 1.0, ${f(VIEWER_Z)}))), 0.0), 1e-5), 2.2);
    outgoingLight += uDropSky * (0.018 + 0.055 * rimCurve) * (0.35 + 0.65 * waxyGrazing);
  }
  if (uWetness > 0.0) {
    vec3 onLeaf = wetLeaf(outgoingLight, bead, 1.0);
    onLeaf *= 1.0 - 0.3 * exp(min(poolShore, 0.0) * 55.0) * step(0.01, uPools[0].w);

    vec3 poolN = normalize(cross(vPadZ, vPadX) + vPadX * poolSlope.x + vPadZ * poolSlope.y);
    vec2 toLight = vec2(dot(uDropHalf, vPadX), dot(uDropHalf, vPadZ));
    toLight /= max(length(toLight), 0.05);
    float away = dot(poolInward, toLight);
    // Darker under water, with the light gathered along the far shore.
    vec3 pool = outgoingLight * vec3(0.62, 0.74, 0.64);
    pool *= 1.0 + poolRim * (1.6 * max(away, 0.0) - 0.4 * max(-away, 0.0));
    // The sky in its surface: brightest where it leans toward the open sky beyond the viewer.
    float grazing = 1.0 - max(dot(poolN, normalize(vec3(0.0, 1.0, ${f(VIEWER_Z)}))), 0.0);
    float openSky = 0.5 + 0.5 * clamp(-poolN.z * 2.2 - poolN.x * 0.8 + 0.2, -1.0, 1.0);
    pool += uDropSky * (0.05 + 0.2 * openSky * openSky + 0.55 * grazing);
    pool += uDropGlint * pow(max(dot(poolN, uDropHalf), 1e-5), 420.0) * 0.65;
    outgoingLight = mix(onLeaf, pool, poolMask);
  }
  #include <opaque_fragment>
`;

/** Water gathering on one lily pad: its material, the pools' place and fullness, and rain rings. */
export class LilyPadPools {
  public readonly material: THREE.MeshStandardMaterial;
  private readonly wetLayer = { value: 0 };
  private readonly pools: THREE.Vector4[] = [];
  private readonly hit = new THREE.Vector4(0, 0, 10, 0);
  /** Resting place (x, z), full radius and the level at which each pool starts to gather. */
  private readonly basins: ReadonlyArray<{ x: number; z: number; radius: number; from: number }>;

  /** `wetLayer`: this pad's painting in the drop map. */
  constructor(map: THREE.Texture, roughness: number, wetLayer: number, wet: WetLeafUniforms, seed: number) {
    const rng = createRng(4243 + seed * 173);
    const between = (a: number, b: number): number => a + (b - a) * rng();
    // The pad's cleft opens toward +x: pools lie round the other sides of the stem.
    const first = Math.PI + between(-0.7, 0.7);
    const turn = rng() < 0.5 ? -1 : 1;
    const places = [
      [first, between(0.15, 0.18), between(0.175, 0.2), 0],
      [first + turn * between(1.7, 2), between(0.29, 0.32), between(0.1, 0.125), 0.08],
      [first - turn * between(1.45, 1.75), between(0.31, 0.35), between(0.07, 0.095), 0.2],
    ] as const;
    this.basins = places.map(([angle, out, radius, from]) => ({
      x: Math.cos(angle) * out,
      z: Math.sin(angle) * out,
      radius,
      from,
    }));
    for (const { x, z, radius } of this.basins) this.pools.push(new THREE.Vector4(x, z, radius, 0));

    this.wetLayer.value = wetLayer;
    this.material = new THREE.MeshStandardMaterial({
      map,
      transparent: true,
      alphaTest: 0.15,
      roughness,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, wet, {
        uWetLayer: this.wetLayer,
        uPools: { value: this.pools },
        uPoolHit: { value: this.hit },
      });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${PAD_VERTEX_PARS}`)
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `#include <begin_vertex>
          vPadPos = position.xz;
          vPadX = normalize(modelMatrix[0].xyz);
          vPadZ = normalize(modelMatrix[2].xyz);`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <map_pars_fragment>', `#include <map_pars_fragment>\n${PAD_FRAGMENT_PARS}`)
        .replace('#include <map_fragment>', PAD_MAP_FRAGMENT)
        .replace('#include <opaque_fragment>', PAD_LIGHT_FRAGMENT);
    };
    this.material.customProgramCacheKey = () => 'lily-pad';
  }

  /** Repaints the pad; its water stays where it is. */
  public setPainting(map: THREE.Texture, wetLayer: number): void {
    this.material.map = map;
    this.wetLayer.value = wetLayer;
  }

  /** A raindrop strikes the pad at (x, z) in pad units. */
  public strike(x: number, z: number, strength: number): void {
    // One ring at a time: let a fresh one run.
    if (this.hit.w > 0.35) return;
    this.hit.set(x, z, 0.01, strength);
  }

  /** `level`: water standing on the pads (0..1); `lowX`, `lowZ`: how far the pad leans, downhill. */
  public update(dt: number, level: number, lowX: number, lowZ: number): void {
    const { hit } = this;
    hit.z += RING_SPEED * dt;
    hit.w *= Math.exp(-RING_DECAY * dt);
    const slosh = POND_CONFIG.foliage.wetness.poolSlosh;
    this.basins.forEach((basin, i) => {
      const fill = THREE.MathUtils.clamp((level - basin.from) / (1 - basin.from), 0, 1);
      this.pools[i].set(
        basin.x + lowX * slosh,
        basin.z + lowZ * slosh,
        basin.radius * (0.55 + 0.45 * fill),
        Math.min(1, fill * 3),
      );
    });
  }
}
