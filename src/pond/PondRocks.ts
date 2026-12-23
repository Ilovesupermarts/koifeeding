import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/nightLightingGlsl';
import { UNDERWATER_SHADING_GLSL, type UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import type { PondHabitat } from './PondHabitat';
import { WEATHERED_STONE_GLSL } from './stoneShadingGlsl';

const NL = POND_CONFIG.nightLighting;

const ROCK_VERTEX = /* glsl */ `
  attribute float aOcc;
  attribute vec4 aStone;
  attribute float aBaseY;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vOcc;
  varying vec4 vStone;
  varying float vBaseY;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vOcc = aOcc;
    vStone = aStone;
    vBaseY = aBaseY;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const ROCK_FRAGMENT = /* glsl */ `
  precision highp float;
  ${UNDERWATER_SHADING_GLSL}
  ${WEATHERED_STONE_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vOcc;
  varying vec4 vStone;
  varying float vBaseY;

  void main() {
    vec3 p = vWorldPos;
    vec3 N = normalize(vNormal);
    float above = p.y - vBaseY;
    // Silt settles against the wide foot of a shoreline boulder, so it runs out into the floor.
    float bankedSilt = step(1.5, vStone.a)
      * (1.0 - smoothstep(0.05, 0.95, above + (texFbm(p.xz * 1.3 + p.y) - 0.5) * 0.9));
    N = normalize(mix(N, vec3(0.0, 1.0, 0.0), bankedSilt * 0.5));

    // Shoreline boulders (mossiness + 2): pale granite at the waterline, stained olive-brown by
    // algae and silt further down, so the flanks sink into the pond instead of glowing.
    float shoreline = step(1.5, vStone.a);
    float mossiness = vStone.a - 2.0 * shoreline;
    float sunk = shoreline * smoothstep(0.0, 0.5, -p.y);
    vec3 stone = weatheredStone(p, N, mix(vStone.rgb, vStone.rgb * vec3(0.34, 0.33, 0.24), sunk));

    // Moss & algae on the lit upper faces, patchy, never right at the silted foot.
    // Skewed by height, so the pattern does not smear into streaks down the steep flanks.
    vec2 q = vec2(p.x + p.y * 0.9, p.z - p.y * 1.1);
    float mossNoise = texFbm(q * 3.4 + vec2(0.0, 5.3));
    float moss = smoothstep(0.42, 0.85, N.y * 0.85 + (mossNoise - 0.5) * 1.3 + mossiness * 0.25) * mossiness;
    moss *= smoothstep(0.03, 0.16, above);
    float mossTone = texFbm(q * 11.0 + 2.7);
    vec3 mossColor = mix(vec3(0.07, 0.12, 0.035), vec3(0.2, 0.27, 0.08), smoothstep(0.3, 0.75, mossTone));
    // Brown filamentous algae fringe where moss thins out.
    vec3 algae = vec3(0.16, 0.14, 0.07);
    float fringe = moss * (1.0 - moss) * 2.2;
    vec3 albedo = mix(stone, mossColor, moss * 0.94);
    albedo = mix(albedo, algae, fringe * 0.35);
    // Algae mats break up the long flanks of the shoreline boulders.
    float mat = smoothstep(0.44, 0.66, texFbm(q * 1.7 + 6.1));
    albedo = mix(albedo, mix(vec3(0.05, 0.07, 0.028), vec3(0.11, 0.125, 0.045), mossTone), mat * sunk * 0.8);

    // Fine silt dusting the flat tops and banked up around the foot of the stone.
    float footSilt = 1.0 - smoothstep(0.0, 0.16, above);
    float topDust = smoothstep(0.75, 0.98, N.y) * 0.25 * (1.0 - moss);
    albedo = mix(albedo, vec3(0.2, 0.17, 0.12), clamp(footSilt * 0.65 + topDust, 0.0, 1.0));

    albedo = mix(albedo, vec3(0.075, 0.08, 0.048) * (0.7 + 0.6 * mossTone), bankedSilt * 0.8);

    float ao = vOcc * mix(0.5, 1.0, smoothstep(0.0, 0.22, above));
    float nightOn = clamp(uUnderwaterLightIntensity, 0.0, 1.0);
    // Stronger modelling than the flat floor: sunlit faces bright, the far side in shade.
    vec3 sunDir = normalize(uSunDir);
    float form = 0.62 + 0.62 * clamp(dot(N, sunDir), 0.0, 1.0) + 0.16 * N.y;
    vec3 col = floorDayLight(albedo * form, p, N, ao, 0.55, nightOn);

    float cloud = cloudSunMaskAt(p.xz);
    col *= mix(1.0, cloud, 0.45);
    float bank = bankShadeAt(p.xz);
    col *= mix(1.04, 0.7, bank);

    float liveDim;
    vec3 live = liveRippleCaustic(p, liveDim);
    float facing = clamp(N.y * 0.75 + 0.25, 0.0, 1.0);
    vec3 caustic = (vec3(ambientCaustic(p)) * 0.34 + live * 0.6)
                 * uSunColor * uCausticStrength * facing * (1.0 - bank * 0.45) * cloud * ao;
    col = col * mix(1.0, liveDim, facing) + caustic;

    // Night: the wall fixtures graze the stones' flanks; a faint key fill on the tops.
    if (uUnderwaterLightIntensity > 0.005) {
      vec3 wash = vec3(0.0);
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec3 toLamp;
        vec3 beam = nightFixtureBeam(p, uUnderwaterLightPos[i], toLamp);
        wash += beam * beam.g * max(dot(N, toLamp), 0.0);
      }
      float key = ${f(NL.rockKeyFill)} * clamp(dot(N, normalize(NIGHT_KEY_DIR)) * 0.6 + 0.4, 0.0, 1.0);
      col += albedo * ao * uUnderwaterLightColor * uUnderwaterLightIntensity
           * (wash * ${f(NL.rockWashGain)} * (1.0 - 0.55 * shoreline) + key * (0.6 + 0.4 * liveDim));
    }

    col += vec3(0.45, 0.62, 0.82) * uLightningFlash * 0.14 * facing;
    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * Water-worn natural stones on the pond floor (feature stones, cobbles, bank stones and the
 * submerged part of the shoreline boulders from `PondHabitat`), merged into one static world-space mesh: weathered grain and mineral flecks,
 * patchy moss and algae on the lit upper faces, silt banked round the foot, live ripple caustics,
 * cloud shadows and the night wall fixtures. Rendered in the underwater pass.
 */
export class PondRocks {
  public readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private builtVersion = -1;

  constructor(private readonly habitat: PondHabitat, uniforms: UnderwaterShadingUniforms) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: ROCK_VERTEX,
      fragmentShader: ROCK_FRAGMENT,
      uniforms,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.syncGeometry();
  }

  /** Rebuilds the merged mesh after the habitat was re-laid (resize). */
  public syncGeometry(): void {
    if (this.builtVersion === this.habitat.version) return;
    this.builtVersion = this.habitat.version;

    let vertexCount = 0;
    let indexCount = 0;
    for (const inst of this.habitat.rocks) {
      vertexCount += inst.geometry.attributes.position.count;
      indexCount += inst.geometry.index ? inst.geometry.index.count : 0;
    }
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const occ = new Float32Array(vertexCount);
    const stone = new Float32Array(vertexCount * 4);
    const baseY = new Float32Array(vertexCount);
    const indices = new Uint32Array(indexCount);

    let v = 0;
    let ii = 0;
    for (const inst of this.habitat.rocks) {
      const r = inst.rock;
      const pos = inst.geometry.attributes.position as THREE.BufferAttribute;
      const nrm = inst.geometry.attributes.normal as THREE.BufferAttribute;
      const index = inst.geometry.index;
      if (index) {
        for (let k = 0; k < index.count; k++) indices[ii++] = index.getX(k) + v;
      }
      for (let k = 0; k < pos.count; k++, v++) {
        positions[v * 3] = pos.getX(k) + r.x;
        // Shoreline boulders end in a flat lid at the waterline: refraction never looks into them.
        positions[v * 3 + 1] = Math.min(pos.getY(k) + r.baseY, 0);
        positions[v * 3 + 2] = pos.getZ(k) + r.z;
        normals[v * 3] = nrm.getX(k);
        normals[v * 3 + 1] = nrm.getY(k);
        normals[v * 3 + 2] = nrm.getZ(k);
        occ[v] = inst.occlusion[k];
        stone[v * 4] = inst.color.r;
        stone[v * 4 + 1] = inst.color.g;
        stone[v * 4 + 2] = inst.color.b;
        stone[v * 4 + 3] = r.mossiness + (r.kind === 'shoreline' ? 2 : 0);
        baseY[v] = r.baseY;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('aOcc', new THREE.BufferAttribute(occ, 1));
    geo.setAttribute('aStone', new THREE.BufferAttribute(stone, 4));
    geo.setAttribute('aBaseY', new THREE.BufferAttribute(baseY, 1));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    this.mesh.geometry.dispose();
    this.mesh.geometry = geo;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
