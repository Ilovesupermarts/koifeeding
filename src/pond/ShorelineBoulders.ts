import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import { UNDERWATER_SHADING_GLSL, type UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import type { PondSeason } from '../types/pond';
import type { PondHabitat } from './PondHabitat';
import { buildSnowCapGeometry, createSnowCapMaterial, type SnowGround, type SnowUniforms } from './SnowCaps';
import { WEATHERED_STONE_GLSL } from './stoneShadingGlsl';

const CFG = POND_CONFIG.habitat.shoreline;
const WINTER = POND_CONFIG.winter.stone;
const v3 = (c: readonly [number, number, number]): string => `vec3(${c.map(f).join(', ')})`;
/** Kept this far below the water: the shader trims the rest exactly at the waterline. */
const TRIM_Y = -0.015;

const BOULDER_VERTEX = /* glsl */ `
  attribute float aOcc;
  attribute vec4 aStone;
  attribute float aFrost; // winter: 1 at the rim of its snow and under it .. 0 well away from it

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vOcc;
  varying vec4 vStone;
  varying float vFrost;

  void main() {
    // The shoreline boulders are already in world space; the fountain's stones bring a transform.
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    vNormal = mat3(modelMatrix) * normal;
    vOcc = aOcc;
    vStone = aStone;
    vFrost = aFrost;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const BOULDER_FRAGMENT = /* glsl */ `
  precision highp float;
  ${UNDERWATER_SHADING_GLSL}
  ${WEATHERED_STONE_GLSL}

  uniform vec3 uAmbient;
  uniform vec3 uSun;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vOcc;
  varying vec4 vStone;
  varying float vFrost;

  void main() {
    vec3 p = vWorldPos;
    if (p.y < ${f(TRIM_Y)}) discard;
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - p);
    vec3 L = normalize(uSunDir);
    // Slanted a little further than the sun, like the koi shadows: a high noon sun would leave the
    // stones without a shaded side.
    vec3 slanted = normalize(L + vec3(${f(-POND_CONFIG.koi.shadowSlant[0] * 1.6)}, 0.0, ${f(-POND_CONFIG.koi.shadowSlant[1] * 1.6)}) * smoothstep(0.4, 0.8, L.y));

    // Fine relief: slope of the noise field, read at three points.
    vec2 q = p.xz * 13.0 + p.y * 5.0;
    float relief = texFbm(q);
    vec2 slope = vec2(texFbm(q + vec2(0.35, 0.0)), texFbm(q + vec2(0.0, 0.35))) - relief;

    // Wet band the ripples keep lapping at; its upper edge follows the stone's texture.
    float height = p.y - sin(uTime * 1.3 + p.x * 2.6 + p.z * 1.9) * 0.006;
    float ragged = (texFbm(p.xz * 8.0 + 4.1) - 0.5) * 0.07;
    float wet = 1.0 - smoothstep(${f(CFG.wetLine * 0.55)}, ${f(CFG.wetLine)}, height + ragged);
    float meniscus = 1.0 - smoothstep(0.0, 0.028, height);

    // Velvet moss (koke) in patches over the dry crown, thinning out on steep faces: more than
    // half of the pale granite stays bare.
    float patchNoise = texFbm(p.xz * 2.7 + vec2(p.y * 2.1, 5.3));
    float moss = smoothstep(0.52, 0.66, N.y * 0.3 + (patchNoise - 0.5) * 1.9 + vStone.a * 0.3 + (relief - 0.5) * 1.3);
    moss *= smoothstep(0.045, 0.12, height + ragged);
    float mossTone = smoothstep(0.3, 0.72, relief * 0.65 + texFbm(p.xz * 5.0 + 2.7) * 0.35);
    vec3 mossColor = mix(vec3(0.085, 0.13, 0.03), vec3(0.24, 0.3, 0.075), mossTone);
    mossColor *= 0.62 + 0.38 * vOcc;
    if (uAutumnMix > 0.0) mossColor *= mix(vec3(1.0), ${v3(POND_CONFIG.autumn.moss)}, uAutumnMix);
    // Winter: the moss sleeps, dark and blue-green, with rime on its tips; the snow above keeps the
    // stone below it soaked.
    float melt = 0.0;
    float powder = 0.0;
    if (uWinterMix > 0.0) {
      mossColor *= mix(vec3(1.0), ${v3(WINTER.mossTint)}, uWinterMix);
      mossColor = mix(mossColor, ${v3(WINTER.rimeColor)}, uWinterMix * ${f(WINTER.rime)} * smoothstep(0.65, 0.92, N.y) * smoothstep(0.48, 0.7, relief));
      melt = uWinterMix * (1.0 - smoothstep(${f(CFG.wetLine)}, ${f(CFG.wetLine + WINTER.collar)}, height + ragged * 1.6));
      // Powder blown off the snow lies round it: closed at its rim, then only in the pits of the stone.
      if (vFrost > 0.0) {
        vec4 grains = mix(texture2D(uNoiseTex, vec2(p.x + p.z, p.y) * ${f(WINTER.powderScale)}), texture2D(uNoiseTex, p.xz * ${f(WINTER.powderScale)}), N.y * N.y);
        powder = vFrost + (0.5 * grains.g + 0.5 * grains.b - 0.5) * 1.5;
        powder = uWinterMix * ${f(WINTER.powder)} * smoothstep(${f(WINTER.powderFrom)}, ${f(WINTER.powderFrom + 0.5)}, powder) * smoothstep(0.02, 0.4, N.y);
      }
    }

    // Dark lines where the granite is cracked and dented.
    vec3 albedo = weatheredStone(p, N, vStone.rgb);
    float crack = 1.0 - smoothstep(0.0, 0.024, abs(texFbm(p.xz * 1.7 + vec2(p.y * 1.3, 8.9)) - 0.5));
    float crevice = max(1.0 - smoothstep(0.3, 0.64, vOcc), crack * 0.58);
    albedo *= mix(vec3(1.0), vec3(0.25, 0.23, 0.21), crevice);
    // Olive algae stain just above the water, then the darkening of soaked stone and capillary rim.
    float stain = (1.0 - smoothstep(0.03, 0.17, height + ragged)) * 0.48;
    albedo = mix(albedo, vec3(0.08, 0.09, 0.042), stain);
    albedo = mix(albedo, mossColor, moss * 0.95);
    albedo *= mix(1.0, ${f(CFG.wetDarken)}, wet) * mix(1.0, 0.68, meniscus);
    if (melt > 0.0) {
      albedo *= mix(1.0, ${f(WINTER.collarDarken)}, melt * (1.0 - 0.5 * wet));
      wet = max(wet, melt * ${f(WINTER.collarSheen)});
    }
    if (powder > 0.0) {
      powder *= 1.0 - 0.65 * melt;
      albedo = mix(albedo, ${v3(WINTER.powderColor)}, powder);
      wet *= 1.0 - powder;
    }

    vec3 n = normalize(N - vec3(slope.x, 0.0, slope.y) * mix(1.1, 2.2, moss));
    float ao = mix(0.55, 1.0, vOcc) * mix(0.88, 1.0, smoothstep(0.0, 0.16, height));
    vec3 sun = uSun * mix(1.0, cloudSunMaskAt(p.xz), 0.6);
    vec3 light = uAmbient * (0.62 + 0.28 * n.y) * ao + sun * pow(max(dot(n, slanted), 1e-5), 1.2) * mix(0.75, 1.0, ao) * 1.1;
    vec3 col = albedo * light * 0.31831;

    // Wet granite sheen: a tight sun glint and a trace of sky toward grazing angles.
    float facing = max(dot(n, V), 0.0);
    float gloss = wet * (1.0 - moss);
    float glint = pow(max(dot(n, normalize(L + V)), 1e-5), 60.0);
    col += (sun * glint * 0.32 + uAmbient * (0.025 + 0.2 * pow(max(1.0 - facing, 1e-5), 4.0)) * 0.31831) * gloss;

    // The overhead light, with a soft gleam on wet stone.
    float lampGleam = pow(max(dot(n, normalize(LAMP_DIR + V)), 1e-5), 24.0) * gloss * 0.1;
    col += (albedo * ao * lampLight(n) + uLampColor * uLampLevel * lampGleam) * LAMP_SURFACE;

    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * The dry crowns of the shoreline boulders (`PondHabitat` stones of kind 'shoreline'), drawn above
 * the water in the surface pass as one static world-space mesh: weathered granite, a dark wet band
 * at the waterline and velvet moss on top. `PondRocks` draws the same stones' submerged part, cut
 * at the same outline, with the same grain. Shares the pond floor's uniforms (sun, clouds,
 * overhead light) and takes the surface scene's light strengths from `syncLight()`.
 */
export class ShorelineBoulders {
  public readonly mesh: THREE.Mesh;
  /** Also worn by the corner fountain's stones (`JapaneseFountain.attachStoneMaterials()`). */
  public readonly material: THREE.ShaderMaterial;
  /** Snow on the boulders in winter, else empty and hidden. */
  public readonly snowMesh: THREE.Mesh;
  /** Worn by all snow lying on stones and bamboo; its light comes from `syncLight()`. */
  public readonly snowMaterial: THREE.ShaderMaterial;
  /** Its uniforms for the surface scene's light and the depth of the snow, for others that lie in the same light. */
  public readonly snowLight: SnowUniforms;
  private readonly ambient = new THREE.Color();
  private readonly sun = new THREE.Color();
  private builtVersion = -1;
  /** Where each boulder's triangles are in `mesh`. */
  private readonly parts: { from: number; count: number }[] = [];
  private snowVersion = -1;

  constructor(private readonly habitat: PondHabitat, shared: UnderwaterShadingUniforms) {
    const light: SnowUniforms = (this.snowLight = {
      uAmbient: { value: this.ambient },
      uSun: { value: this.sun },
      uSnowAccum: { value: POND_CONFIG.winter.snow.settled },
    });
    this.material = new THREE.ShaderMaterial({
      vertexShader: BOULDER_VERTEX,
      fragmentShader: BOULDER_FRAGMENT,
      uniforms: { ...shared, uAmbient: light.uAmbient, uSun: light.uSun },
    });
    this.snowMaterial = createSnowCapMaterial(shared, light);
    this.snowMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.snowMaterial);
    this.snowMesh.frustumCulled = false;
    this.snowMesh.renderOrder = 14.2;
    this.snowMesh.visible = false;
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 14;
    this.mesh.add(this.snowMesh);
    this.syncGeometry();
  }

  /** Snow lies on the boulders in winter only; for the rest of the year there is no mesh of it. */
  public setSeason(season: PondSeason): void {
    this.snowMesh.visible = season === 'winter';
    this.syncSnow();
  }

  private syncSnow(): void {
    const version = this.snowMesh.visible ? this.habitat.version : -1;
    if (this.snowVersion === version) return;
    this.snowVersion = version;
    this.snowMesh.geometry.dispose();
    this.snowMesh.geometry = this.snowMesh.visible
      ? buildSnowCapGeometry(this.snowGrounds(), { wetLine: CFG.wetLine })
      : new THREE.BufferGeometry();
  }

  /** How deep the snow lies on boulders, fountain and bamboo (`winter.snow.settled` .. 1). */
  public setSnowDepth(depth: number): void {
    this.snowLight.uSnowAccum.value = depth;
  }

  private snowGrounds(): SnowGround[] {
    const { attributes, index } = this.mesh.geometry;
    return this.habitat.getShorelineColliders().map(({ radius, height }, i) => ({
      position: attributes.position as THREE.BufferAttribute,
      normal: attributes.normal as THREE.BufferAttribute,
      occlusion: attributes.aOcc.array,
      frost: attributes.aFrost as THREE.BufferAttribute,
      index: index!,
      ...this.parts[i],
      radius,
      height,
    }));
  }

  /** Same light as the rest of the surface scene (call each frame: lightning is in the sun). */
  public syncLight(ambient: THREE.AmbientLight, sun: THREE.DirectionalLight): void {
    this.ambient.copy(ambient.color).multiplyScalar(ambient.intensity);
    this.sun.copy(sun.color).multiplyScalar(sun.intensity);
  }

  /** Rebuilds the merged mesh after the habitat was re-laid (resize). */
  public syncGeometry(): void {
    if (this.builtVersion === this.habitat.version) return;
    this.builtVersion = this.habitat.version;
    this.parts.length = 0;

    const positions: number[] = [];
    const normals: number[] = [];
    const occ: number[] = [];
    const stone: number[] = [];
    const indices: number[] = [];
    for (const { rock, geometry, occlusion, color } of this.habitat.rocks) {
      if (rock.kind !== 'shoreline' || !geometry.index) continue;
      const pos = geometry.attributes.position as THREE.BufferAttribute;
      const nrm = geometry.attributes.normal as THREE.BufferAttribute;
      const remap = new Int32Array(pos.count).fill(-1);
      const vertex = (k: number): number => {
        if (remap[k] < 0) {
          remap[k] = occ.length;
          positions.push(pos.getX(k) + rock.x, pos.getY(k) + rock.baseY, pos.getZ(k) + rock.z);
          normals.push(nrm.getX(k), nrm.getY(k), nrm.getZ(k));
          occ.push(occlusion[k]);
          stone.push(color.r, color.g, color.b, rock.mossiness);
        }
        return remap[k];
      };
      // Only the triangles reaching above the water.
      const index = geometry.index;
      const from = indices.length;
      for (let t = 0; t < index.count; t += 3) {
        const a = index.getX(t);
        const b = index.getX(t + 1);
        const c = index.getX(t + 2);
        if (Math.max(pos.getY(a), pos.getY(b), pos.getY(c)) + rock.baseY < TRIM_Y) continue;
        indices.push(vertex(a), vertex(b), vertex(c));
      }
      this.parts.push({ from, count: indices.length - from });
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('aOcc', new THREE.Float32BufferAttribute(occ, 1));
    geo.setAttribute('aStone', new THREE.Float32BufferAttribute(stone, 4));
    geo.setAttribute('aFrost', new THREE.Float32BufferAttribute(new Float32Array(occ.length), 1));
    geo.setIndex(indices);
    this.mesh.geometry.dispose();
    this.mesh.geometry = geo;
    this.syncSnow();
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.snowMesh.geometry.dispose();
    this.snowMaterial.dispose();
  }
}
