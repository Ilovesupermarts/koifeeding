import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/nightLightingGlsl';
import { UNDERWATER_SHADING_GLSL, type UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import type { PondHabitat } from './PondHabitat';
import { WEATHERED_STONE_GLSL } from './stoneShadingGlsl';

const CFG = POND_CONFIG.habitat.shoreline;
/** Kept this far below the water: the shader trims the rest exactly at the waterline. */
const TRIM_Y = -0.015;

const BOULDER_VERTEX = /* glsl */ `
  attribute float aOcc;
  attribute vec4 aStone;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vOcc;
  varying vec4 vStone;

  void main() {
    // The shoreline boulders are already in world space; the fountain's stones bring a transform.
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    vNormal = mat3(modelMatrix) * normal;
    vOcc = aOcc;
    vStone = aStone;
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

    // Dark lines where the granite is cracked and dented.
    vec3 albedo = weatheredStone(p, N, vStone.rgb);
    float crack = 1.0 - smoothstep(0.0, 0.022, abs(texFbm(p.xz * 1.7 + vec2(p.y * 1.3, 8.9)) - 0.5));
    float crevice = max(1.0 - smoothstep(0.3, 0.62, vOcc), crack * 0.5);
    albedo *= mix(vec3(1.0), vec3(0.3, 0.28, 0.25), crevice);
    // Olive algae stain just above the water, then the darkening of soaked stone.
    float stain = (1.0 - smoothstep(0.03, 0.17, height + ragged)) * 0.45;
    albedo = mix(albedo, vec3(0.085, 0.095, 0.045), stain);
    albedo = mix(albedo, mossColor, moss * 0.95);
    albedo *= mix(1.0, ${f(CFG.wetDarken)}, wet) * mix(1.0, 0.8, meniscus);

    vec3 n = normalize(N - vec3(slope.x, 0.0, slope.y) * mix(1.1, 2.2, moss));
    float ao = mix(0.55, 1.0, vOcc) * mix(0.88, 1.0, smoothstep(0.0, 0.16, height));
    vec3 sun = uSun * mix(1.0, cloudSunMaskAt(p.xz), 0.6);
    vec3 light = uAmbient * (0.62 + 0.28 * n.y) * ao + sun * pow(max(dot(n, slanted), 0.0), 1.2) * mix(0.75, 1.0, ao) * 1.1;
    vec3 col = albedo * light * 0.31831;

    // Wet granite sheen: a tight sun glint and a trace of sky toward grazing angles.
    float facing = max(dot(n, V), 0.0);
    float gloss = wet * (1.0 - moss);
    float glint = pow(max(dot(n, normalize(L + V)), 0.0), 60.0);
    col += (sun * glint * 0.32 + uAmbient * (0.025 + 0.2 * pow(1.0 - facing, 4.0)) * 0.31831) * gloss;

    // Night: light spilling up from the wall fixtures onto the faces turned to them.
    if (uUnderwaterLightIntensity > 0.005) {
      vec3 low = vec3(p.x, p.y * 0.3, p.z);
      vec3 wash = vec3(0.0);
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec3 toLamp;
        vec3 beam = nightFixtureBeam(low, uUnderwaterLightPos[i], toLamp);
        wash += beam * (dot(n, normalize(vec3(toLamp.x, 0.25, toLamp.z))) * 0.5 + 0.5);
      }
      col += (albedo + 0.02 * gloss) * ao * uUnderwaterLightColor * uUnderwaterLightIntensity
           * (wash * ${f(CFG.nightWashGain)} + ${f(CFG.nightKeyFill)} * (n.y * 0.5 + 0.5));
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * The dry crowns of the shoreline boulders (`PondHabitat` stones of kind 'shoreline'), drawn above
 * the water in the surface pass as one static world-space mesh: weathered granite, a dark wet band
 * at the waterline and velvet moss on top. `PondRocks` draws the same stones' submerged part, cut
 * at the same outline, with the same grain. Shares the pond floor's uniforms (sun, clouds, night
 * fixtures) and takes the surface scene's light strengths from `syncLight()`.
 */
export class ShorelineBoulders {
  public readonly mesh: THREE.Mesh;
  /** Also worn by the corner fountain's stones (`JapaneseFountain.attachStoneMaterial()`). */
  public readonly material: THREE.ShaderMaterial;
  private readonly ambient = new THREE.Color();
  private readonly sun = new THREE.Color();
  private builtVersion = -1;

  constructor(private readonly habitat: PondHabitat, shared: UnderwaterShadingUniforms) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: BOULDER_VERTEX,
      fragmentShader: BOULDER_FRAGMENT,
      uniforms: { ...shared, uAmbient: { value: this.ambient }, uSun: { value: this.sun } },
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 14;
    this.syncGeometry();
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
      for (let t = 0; t < index.count; t += 3) {
        const a = index.getX(t);
        const b = index.getX(t + 1);
        const c = index.getX(t + 2);
        if (Math.max(pos.getY(a), pos.getY(b), pos.getY(c)) + rock.baseY < TRIM_Y) continue;
        indices.push(vertex(a), vertex(b), vertex(c));
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('aOcc', new THREE.Float32BufferAttribute(occ, 1));
    geo.setAttribute('aStone', new THREE.Float32BufferAttribute(stone, 4));
    geo.setIndex(indices);
    this.mesh.geometry.dispose();
    this.mesh.geometry = geo;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
