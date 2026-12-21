import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/nightLightingGlsl';
import { UNDERWATER_SHADING_GLSL, type UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import type { PondHabitat } from './PondHabitat';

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

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vOcc;
  varying vec4 vStone;
  varying float vBaseY;

  void main() {
    vec3 p = vWorldPos;
    vec3 N = normalize(vNormal);
    float above = p.y - vBaseY;

    // Weathered stone: grain blended over three projections, fine mineral flecks, darker crevices.
    vec3 an = abs(N);
    an /= (an.x + an.y + an.z);
    float grain = texFbm(p.xz * 7.0) * an.y + texFbm(p.zy * 7.0 + 3.1) * an.x + texFbm(p.xy * 7.0 - 1.7) * an.z;
    vec4 fl = texture2D(uNoiseTex, p.xz * 1.9 + vec2(p.y * 0.7, -p.y * 0.5));
    vec3 stone = vStone.rgb * (0.68 + 0.64 * grain) * 1.45;
    stone = mix(stone, stone * 1.32, smoothstep(0.74, 0.92, fl.a) * 0.6);
    stone = mix(stone, stone * 0.62, smoothstep(0.78, 0.95, fl.b) * 0.5);

    // Moss & algae on the lit upper faces, patchy, never right at the silted foot.
    float mossNoise = texFbm(p.xz * 3.4 + vec2(p.y * 2.1, 5.3));
    float moss = smoothstep(0.42, 0.85, N.y * 0.85 + (mossNoise - 0.5) * 1.3 + vStone.a * 0.25) * vStone.a;
    moss *= smoothstep(0.03, 0.16, above);
    float mossTone = texFbm(p.xz * 11.0 + 2.7);
    vec3 mossColor = mix(vec3(0.07, 0.12, 0.035), vec3(0.2, 0.27, 0.08), smoothstep(0.3, 0.75, mossTone));
    // Brown filamentous algae fringe where moss thins out.
    vec3 algae = vec3(0.16, 0.14, 0.07);
    float fringe = moss * (1.0 - moss) * 2.2;
    vec3 albedo = mix(stone, mossColor, moss * 0.94);
    albedo = mix(albedo, algae, fringe * 0.35);

    // Fine silt dusting the flat tops and banked up around the foot of the stone.
    float footSilt = 1.0 - smoothstep(0.0, 0.16, above);
    float topDust = smoothstep(0.75, 0.98, N.y) * 0.25 * (1.0 - moss);
    albedo = mix(albedo, vec3(0.2, 0.17, 0.12), clamp(footSilt * 0.65 + topDust, 0.0, 1.0));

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
    vec3 caustic = (vec3(ambientCaustic(p)) * 0.2 + live * 0.85)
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
           * (wash * ${f(NL.rockWashGain)} + key * (0.6 + 0.4 * liveDim));
    }

    col += vec3(0.45, 0.62, 0.82) * uLightningFlash * 0.14 * facing;
    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * Water-worn natural stones on the pond floor (feature stones, cobbles and bank stones from
 * `PondHabitat`), merged into one static world-space mesh: weathered grain and mineral flecks,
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
        positions[v * 3 + 1] = pos.getY(k) + r.baseY;
        positions[v * 3 + 2] = pos.getZ(k) + r.z;
        normals[v * 3] = nrm.getX(k);
        normals[v * 3 + 1] = nrm.getY(k);
        normals[v * 3 + 2] = nrm.getZ(k);
        occ[v] = inst.occlusion[k];
        stone[v * 4] = inst.color.r;
        stone[v * 4 + 1] = inst.color.g;
        stone[v * 4 + 2] = inst.color.b;
        stone[v * 4 + 3] = r.mossiness;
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
