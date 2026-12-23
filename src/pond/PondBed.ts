import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, MoodPreset } from '../types/pond';
import { glslFloat as f } from '../utils/nightLightingGlsl';
import {
  createUnderwaterShadingUniforms,
  UNDERWATER_SHADING_GLSL,
  type UnderwaterShadingUniforms,
} from '../utils/underwaterShadingGlsl';
import { bedUndulation, type PondHabitat } from './PondHabitat';
import { PondRocks } from './PondRocks';
import { UnderwaterCurrent } from './UnderwaterCurrent';
import { WaterPlants } from './WaterPlants';

const NL = POND_CONFIG.nightLighting;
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
  #define MAX_BED_ROCKS ${MAX_BED_ROCKS}
  #define MAX_BED_PLANTS ${MAX_BED_PLANTS}
  ${UNDERWATER_SHADING_GLSL}

  uniform vec4 uRocks[MAX_BED_ROCKS];   // x, z, footprint radius, height (radius 0 = unused)
  uniform vec4 uPlants[MAX_BED_PLANTS]; // x, z, radius, kind (radius 0 = unused)

  varying vec3 vWorldPos;
  varying vec3 vNormal;

  // One loose pebble per lattice cell, present with probability 'density'. The pebble stays
  // inside its own cell, so no neighbour search is needed. Returns
  // (coverage, sun-facing shade, colour hash, contact shadow).
  vec4 pebble(vec2 q, float density, vec3 sunDir) {
    vec2 cell = floor(q);
    vec2 fr = q - cell;
    vec2 h = hash22(cell);
    if (h.x > density) return vec4(0.0, 0.5, 0.0, 0.0);
    vec2 h2 = hash22(cell + vec2(37.0, 11.0));
    vec2 c = 0.5 + (h2 - 0.5) * 0.34;
    float rad = 0.15 + 0.15 * h.y;
    float ang = h2.x * 6.2831;
    vec2 d = fr - c;
    vec2 dr = vec2(cos(ang) * d.x - sin(ang) * d.y, sin(ang) * d.x + cos(ang) * d.y);
    dr.x /= 1.0 + 0.55 * h2.y;
    float e = length(dr) / rad;
    float cover = 1.0 - smoothstep(0.78, 1.0, e);
    float dome = sqrt(max(0.0, 1.0 - min(e, 1.0) * min(e, 1.0)));
    vec3 n = normalize(vec3(d.x / rad, dome * 1.3 + 0.2, d.y / rad));
    float shade = clamp(dot(n, sunDir) * 0.6 + 0.4, 0.0, 1.0);
    vec2 ds = dr + sunDir.xz * 0.35;
    float shadow = (1.0 - smoothstep(0.85, 1.35, length(ds) / rad)) * (1.0 - cover);
    return vec4(cover, shade, fract(h2.x * 7.0 + h.y * 3.0), shadow);
  }

  vec3 pebbleColor(float k) {
    vec3 c = mix(vec3(0.21, 0.2, 0.185), vec3(0.26, 0.215, 0.16), smoothstep(0.15, 0.35, k));
    c = mix(c, vec3(0.095, 0.095, 0.09), smoothstep(0.35, 0.5, k) * (1.0 - smoothstep(0.55, 0.6, k)));
    c = mix(c, vec3(0.25, 0.165, 0.11), smoothstep(0.6, 0.7, k) * (1.0 - smoothstep(0.78, 0.82, k)));
    c = mix(c, vec3(0.33, 0.32, 0.29), smoothstep(0.93, 0.98, k));
    return c;
  }

  // A few waterlogged sunken leaves resting on the silt (one per sparse cell).
  vec4 sunkenLeaf(vec2 q) {
    vec2 cell = floor(q);
    vec2 h = hash22(cell + vec2(91.0, 17.0));
    if (h.x > 0.2) return vec4(0.0);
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

  void main() {
    vec3 p = vWorldPos;
    vec2 xz = p.xz;
    vec3 sunDir = normalize(uSunDir);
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
    albedo = mix(albedo, vec3(0.085, 0.12, 0.045), algaeMask * 0.55);
    albedo *= 0.9 + 0.2 * grain;

    // 2. Stones: contact shade where silt banks against them, sun shadows cast across the
    //    floor, and a collar of loose gravel shed around their feet.
    float ao = 1.0;
    float sunShadow = 0.0;
    float scree = 0.0;
    vec2 shadowShift = -sunDir.xz / max(sunDir.y, 0.35);
    for (int i = 0; i < MAX_BED_ROCKS; i++) {
      vec4 r = uRocks[i];
      if (r.z <= 0.0) continue;
      float d = length(xz - r.xy);
      float rim = max(d - r.z * 0.82, 0.0);
      ao *= 1.0 - 0.5 * exp(-rim * 7.0) * min(1.0, r.w * 2.5);
      float sd = length(xz - (r.xy + shadowShift * r.w * 0.55)) / (r.z * 0.95);
      sunShadow = max(sunShadow, (1.0 - smoothstep(0.55, 1.15, sd)) * min(1.0, r.w * 2.0));
      scree = max(scree, 1.0 - smoothstep(r.z, r.z + 0.5 + r.w * 0.3, d));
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
    float gravelMask = smoothstep(0.57, 0.8, texFbm(xz * 0.28 + warp * 0.35 + vec2(2.1, 9.4)));
    gravelMask = max(gravelMask, scree * 0.85) * (1.0 - mulm * 0.7);
    mat2 rotA = mat2(0.8, -0.6, 0.6, 0.8);
    mat2 rotB = mat2(0.28, 0.96, -0.96, 0.28);
    vec4 big = pebble(rotA * xz * 3.0 + warp * 0.6, mix(0.015, 0.5, gravelMask), sunDir);
    vec4 fine = pebble(rotB * xz * 10.0 + warp * 1.5, mix(0.012, 0.72, gravelMask), sunDir);
    vec3 fineCol = mix(pebbleColor(fine.z), albedo, 0.45) * (0.7 + 0.5 * fine.y);
    albedo = mix(albedo * (1.0 - fine.w * 0.3), fineCol, fine.x * 0.5);
    vec3 bigCol = mix(pebbleColor(big.z), albedo, 0.22) * (0.6 + 0.6 * big.y);
    albedo = mix(albedo * (1.0 - big.w * 0.45), bigCol, big.x);

    // Waterlogged sunken leaves (ginkgo gold, maple rust, old brown) half-dusted with silt.
    vec4 leaf = sunkenLeaf(mat2(0.6, 0.8, -0.8, 0.6) * xz * 0.75 + warp * 0.2);
    vec3 leafCol = mix(vec3(0.17, 0.09, 0.035), vec3(0.3, 0.2, 0.06), smoothstep(0.3, 0.7, leaf.z));
    leafCol = mix(leafCol, vec3(0.26, 0.08, 0.04), smoothstep(0.75, 0.9, leaf.z));
    albedo = mix(albedo, leafCol * (1.0 - leaf.y * 0.3), leaf.x * 0.7 * (1.0 - big.x));

    // 4. Shared underwater daylight and water veil, cloud shadows, bank shade.
    float nightOn = clamp(uUnderwaterLightIntensity, 0.0, 1.0);
    vec3 N = normalize(vNormal);
    float floorAo = ao * (1.0 - mulm * 0.25);
    vec3 floorColor = floorDayLight(albedo, p, N, floorAo, siltLarge, nightOn);
    float cloudSunMask = cloudSunMaskAt(xz);
    floorColor *= mix(1.0, cloudSunMask, 0.45);
    float bankShade = bankShadeAt(xz);
    float sunPatch = sunPatchAt(xz);
    floorColor *= mix(1.06, 0.48, bankShade) * mix(0.84, 1.1, sunPatch);
    float sunLit = (1.0 - sunShadow * 0.78) * (1.0 - mulm * 0.35);
    floorColor *= mix(1.0, sunLit, 0.6);

    // 5. Dappled ambient sun caustics + live ripple caustics focused by the surface rings.
    vec2 sunProj = sunDir.xz;
    vec2 cDisp = sunProj * 0.028;
    vec2 cUv1 = xz * 0.72 + vec2(uTime * 0.052, uTime * 0.036);
    vec2 cUv2 = xz * 1.08 - vec2(uTime * 0.042, -uTime * 0.048);
    float c1R = voronoiCaustic(cUv1 + cDisp, uTime);
    float c1G = voronoiCaustic(cUv1, uTime);
    float c1B = voronoiCaustic(cUv1 - cDisp, uTime);
    float c2G = voronoiCaustic(cUv2, uTime * 1.15);
    vec3 ambientC = (vec3(c1R, c1G, c1B) * 0.84 + c2G * 0.16) * sunPatch;
    float liveDim;
    vec3 liveCaustic = liveRippleCaustic(p, liveDim);
    float lightMask = (1.0 - bankShade * 0.7) * cloudSunMask * sunLit;
    vec3 totalCaustic = (ambientC * vec3(0.3, 0.29, 0.21) + liveCaustic * 0.6) * uSunColor * uCausticStrength * lightMask;

    // 6. Designed evening/night lighting (POND_CONFIG.nightLighting): the recessed perimeter
    //    fixtures graze the floor near the walls in soft scallops that fade toward the middle, and
    //    a faint overhead key keeps it readable but dark, so the lit koi stand out against it.
    vec3 nightLight = vec3(0.0);
    if (uUnderwaterLightIntensity > 0.005) {
      vec3 wash = vec3(0.0);
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec3 toLamp;
        vec3 beam = nightFixtureBeam(p, uUnderwaterLightPos[i], toLamp);
        float incidence = max(toLamp.y, 0.0);
        wash += beam * beam.g * incidence * incidence * 2.0;
      }
      float keyFill = ${f(NL.bedKeyFill)} * normalize(NIGHT_KEY_DIR).y * (1.0 + liveCaustic.g * 1.4) * liveDim;
      nightLight = albedo * floorAo * uUnderwaterLightColor
                 * (wash * ${f(NL.bedWashGain)} + keyFill) * uUnderwaterLightIntensity;
    }

    vec3 lightningBed = vec3(0.45, 0.62, 0.82) * uLightningFlash * (0.12 + 0.18 * liveCaustic.g);
    gl_FragColor = vec4(floorColor * liveDim + totalCaustic + nightLight + lightningBed, 1.0);
  }
`;

/**
 * Natural garden-pond floor: soft organic silt with paler sand drifts, algae film, sparse loose
 * pebbles and fine gravel gathered in patches and around stones, a few waterlogged sunken leaves,
 * and dark mulm under the plant beds; contact shade and sun shadows from the stones; dappled and
 * live ripple-focused caustics, drifting cloud shadows and the night wall-fixture wash.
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
    underwaterLightPositions: readonly THREE.Vector3[],
    noiseTexture: THREE.Texture,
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
      underwaterLightPositions,
      noiseTexture,
      sharedCloudOffset,
    );
    for (let i = 0; i < MAX_BED_ROCKS; i++) this.rockSlots.push(new THREE.Vector4());
    for (let i = 0; i < MAX_BED_PLANTS; i++) this.plantSlots.push(new THREE.Vector4());

    // Gently undulating floor (sized generously for refraction overscan).
    this.floorSpanX = waterSpanX * FLOOR_OVERSCAN;
    this.floorSpanZ = waterSpanZ * FLOOR_OVERSCAN;
    this.floorMaterial = new THREE.ShaderMaterial({
      vertexShader: BED_VERTEX,
      fragmentShader: BED_FRAGMENT,
      uniforms: {
        ...this.shared,
        uRocks: { value: this.rockSlots },
        uPlants: { value: this.plantSlots },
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

  public update(elapsedTime: number, rippleTexture: THREE.Texture, lightningFlash = 0, dt = 0): void {
    this.shared.uTime.value = elapsedTime;
    this.shared.uRippleMap.value = rippleTexture;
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
      this.floorMesh.geometry.dispose();
      this.floorMesh.geometry = PondBed.createFloorGeometry(this.floorSpanX, this.floorSpanZ);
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

    if ('underwaterLightIntensity' in mood) {
      const atm = mood as AtmosphereState;
      u.uCloudShadowStrength.value = THREE.MathUtils.lerp(
        u.uCloudShadowStrength.value,
        atm.cloudShadowStrength,
        lerpFactor,
      );
      u.uUnderwaterLightIntensity.value = THREE.MathUtils.lerp(
        u.uUnderwaterLightIntensity.value,
        atm.underwaterLightIntensity,
        lerpFactor,
      );
      u.uUnderwaterLightColor.value.lerp(this.tmpColor.setHex(atm.underwaterLightColor), lerpFactor);
      this.plants.setWind(atm.windStrength);
    }
  }

  public dispose(): void {
    this.floorMesh.geometry.dispose();
    this.floorMaterial.dispose();
    this.rocks.dispose();
    this.plants.dispose();
  }
}
