import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset } from '../types/pond';

const BED_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormal;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const BED_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uSunColor;
  uniform float uCausticStrength;
  uniform vec2 uHalfSize;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormal;

  vec2 hash22(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p) * 43758.5453);
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 41.3);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 2.03 + vec2(7.3, 4.1);
      a *= 0.5;
    }
    return v;
  }

  // Smooth river-bed pebble mosaic (Voronoi F1/F2 stone cells + mossy sediment crevices).
  // Returns vec3(stoneHeight, stoneIdHash, creviceMask).
  vec3 riverPebbles(vec2 p) {
    vec2 n = floor(p);
    vec2 f = fract(p);

    float md1 = 8.0;
    float md2 = 8.0;
    float cellHash = 0.0;

    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        vec2 r = g + o * 0.78 - f;
        float d = dot(r, r);
        if (d < md1) {
          md2 = md1;
          md1 = d;
          cellHash = hash21(n + g);
        } else if (d < md2) {
          md2 = d;
        }
      }
    }

    float edgeDist = sqrt(md2) - sqrt(md1);
    float stoneMask = smoothstep(0.02, 0.24, edgeDist);
    float dome = clamp(1.0 - sqrt(md1) * 1.15, 0.0, 1.0) * stoneMask;
    return vec3(dome, cellHash, stoneMask);
  }

  // Authentic liquid cellular sunlight caustics with organic domain warping (zero straight polygon lines).
  float voronoiCaustic(vec2 p, float t) {
    // Organic wave warp bends straight Voronoi bisectors into fluid liquid light filaments.
    vec2 warp = vec2(
      sin(p.y * 1.55 + t * 0.65) + cos((p.x + p.y) * 0.9 - t * 0.42),
      cos(p.x * 1.45 - t * 0.58) + sin((p.x - p.y) * 0.85 + t * 0.48)
    ) * 0.24;
    p += warp;

    vec2 n = floor(p);
    vec2 f = fract(p);
    float d1 = 8.0;
    float d2 = 8.0;

    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        o = 0.5 + 0.44 * sin(t * 0.82 + 6.2831 * o);
        vec2 r = g + o - f;
        float d = dot(r, r);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    float ridge = clamp(sqrt(d2) - sqrt(d1), 0.0, 1.0);
    return pow(clamp(1.0 - ridge * 3.1, 0.0, 1.0), 5.0);
  }

  void main() {
    // 1. Multi-scale natural Japanese riverbed stones partially buried in dark mossy silt.
    vec2 stoneWarp = vec2(fbm(vWorldPos.xz * 1.1) - 0.5, fbm(vWorldPos.xz * 1.1 + vec2(5.2, 1.7)) - 0.5) * 0.35;
    vec3 bigStones = riverPebbles(vWorldPos.xz * 1.15 + stoneWarp);
    vec3 smallStones = riverPebbles(vWorldPos.xz * 2.85 + stoneWarp * 0.7 + vec2(4.2, -3.1));
    float siltCover = fbm(vWorldPos.xz * 0.65);
    float mossPatch = smoothstep(0.42, 0.78, fbm(vWorldPos.xz * 0.95 + vec2(12.4, 3.7)));

    // Subtle organic mineral variation per stone (muted river basalt, olive slate, damp sandstone).
    vec3 baseFloor = mix(uDeepColor * 0.78, uShallowColor * 0.84, siltCover);
    vec3 stoneTint = mix(
      uDeepColor * (0.95 + bigStones.y * 0.32),
      uShallowColor * (0.85 + smallStones.y * 0.28),
      0.45
    );
    // Crevices between stones are darker wet silt.
    float pebbleBlend = mix(bigStones.z, smallStones.z, 0.42) * (0.32 + 0.50 * (1.0 - siltCover));
    vec3 floorColor = mix(baseFloor * 0.80, stoneTint * (0.84 + 0.28 * bigStones.x), pebbleBlend);

    // Subtle olive-moss patina draped organically over stones.
    vec3 mossColor = mix(uDeepColor, uShallowColor, 0.72) * vec3(0.88, 1.08, 0.74);
    floorColor = mix(floorColor, mossColor * 0.82, mossPatch * 0.38);

    // Gentle radial depth shading toward shadowed pond banks.
    vec2 normPos = vWorldPos.xz / max(uHalfSize, vec2(0.1));
    float bankShade = smoothstep(0.58, 1.35, length(normPos));
    floorColor *= mix(1.0, 0.56, bankShade);

    // 2. Delicate dual-layer liquid Voronoi sunlight caustics (subdued in murky dark-olive depth).
    float c1 = voronoiCaustic(vWorldPos.xz * 0.88 + vec2(uTime * 0.06, uTime * 0.04), uTime);
    float c2 = voronoiCaustic(vWorldPos.xz * 1.28 - vec2(uTime * 0.05, -uTime * 0.06), uTime * 1.15);
    float causticNet = (c1 * 0.58 + c2 * 0.48) * (1.0 - bankShade * 0.65);
    vec3 causticLight = uSunColor * causticNet * uCausticStrength * 0.20;

    gl_FragColor = vec4(floorColor + causticLight, 1.0);
  }
`;

/**
 * Deep dark-olive natural Japanese garden pond bed.
 * Uses a continuous multi-scale procedural river-stone & mossy silt floor shader with
 * delicate cellular Voronoi caustics, plus softly depth-blended mossy perimeter boulders.
 */
export class PondBed {
  public readonly group = new THREE.Group();
  private readonly floorMesh: THREE.Mesh;
  private readonly floorMaterial: THREE.ShaderMaterial;
  private readonly bouldersMesh: THREE.InstancedMesh;
  private readonly bouldersMaterial: THREE.MeshStandardMaterial;

  constructor(halfWidth: number, halfHeight: number, mood: MoodPreset) {
    const bedY = -POND_CONFIG.bedDepth;

    // 1. Gently undulating natural dark-olive riverbed floor.
    const floorGeo = new THREE.PlaneGeometry(halfWidth * 2.9, halfHeight * 2.9, 28, 28);
    floorGeo.rotateX(-Math.PI / 2);
    const pos = floorGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const undulation =
        Math.sin(x * 0.48) * Math.cos(z * 0.42) * 0.14 + Math.sin(x * 1.1 + z * 0.9) * 0.04;
      pos.setY(i, undulation);
    }
    floorGeo.computeVertexNormals();

    this.floorMaterial = new THREE.ShaderMaterial({
      vertexShader: BED_VERTEX,
      fragmentShader: BED_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uDeepColor: { value: new THREE.Color(mood.waterDeepColor) },
        uShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
        uSunColor: { value: new THREE.Color(mood.sunColor) },
        uCausticStrength: { value: mood.causticStrength },
        uHalfSize: { value: new THREE.Vector2(halfWidth, halfHeight) },
      },
    });

    this.floorMesh = new THREE.Mesh(floorGeo, this.floorMaterial);
    this.floorMesh.position.y = bedY;
    this.group.add(this.floorMesh);

    // 2. Soft mossy submerged perimeter garden boulders (depth-harmonized olive tones).
    const boulderCount = 16;
    const boulderGeo = new THREE.DodecahedronGeometry(0.62, 2);
    // Slightly flatten boulders into natural water-worn river rocks.
    boulderGeo.scale(1.15, 0.48, 0.95);
    this.bouldersMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      transparent: true,
      opacity: 0.72,
    });
    this.bouldersMesh = new THREE.InstancedMesh(boulderGeo, this.bouldersMaterial, boulderCount);
    this.populateBoulders(halfWidth, halfHeight, bedY, boulderCount);
    this.group.add(this.bouldersMesh);
  }

  public update(elapsedTime: number): void {
    this.floorMaterial.uniforms.uTime.value = elapsedTime;
  }

  public resize(halfWidth: number, halfHeight: number): void {
    (this.floorMaterial.uniforms.uHalfSize.value as THREE.Vector2).set(halfWidth, halfHeight);
  }

  public applyMood(mood: MoodPreset, lerpFactor = 1): void {
    const u = this.floorMaterial.uniforms;
    (u.uDeepColor.value as THREE.Color).lerp(new THREE.Color(mood.waterDeepColor), lerpFactor);
    (u.uShallowColor.value as THREE.Color).lerp(new THREE.Color(mood.waterShallowColor), lerpFactor);
    (u.uSunColor.value as THREE.Color).lerp(new THREE.Color(mood.sunColor), lerpFactor);
    u.uCausticStrength.value = THREE.MathUtils.lerp(
      u.uCausticStrength.value as number,
      mood.causticStrength,
      lerpFactor,
    );
  }

  public dispose(): void {
    this.floorMesh.geometry.dispose();
    this.floorMaterial.dispose();
    this.bouldersMesh.geometry.dispose();
    this.bouldersMaterial.dispose();
  }

  private populateBoulders(
    halfWidth: number,
    halfHeight: number,
    bedY: number,
    count: number,
  ): void {
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const spanX = Math.max(halfWidth * 1.06, 3.6);
    const spanZ = Math.max(halfHeight * 1.06, 5.2);

    let seed = 4201;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.35;
      const radiusScale = 0.92 + rand() * 0.28;
      const x = Math.cos(angle) * spanX * radiusScale;
      const z = Math.sin(angle) * spanZ * radiusScale;

      const sx = 0.95 + rand() * 1.35;
      const sy = 0.75 + rand() * 0.55;
      const sz = 0.85 + rand() * 1.3;

      dummy.position.set(x, bedY + 0.08, z);
      dummy.rotation.set(rand() * 0.2, rand() * Math.PI * 2, rand() * 0.2);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      this.bouldersMesh.setMatrixAt(i, dummy.matrix);

      // Rich muted dark-olive mossy rock tones matching the riverbed depth.
      color.setHex(i % 2 === 0 ? 0x1d2d1e : 0x243422).multiplyScalar(0.85 + rand() * 0.25);
      this.bouldersMesh.setColorAt(i, color);
    }

    this.bouldersMesh.instanceMatrix.needsUpdate = true;
    if (this.bouldersMesh.instanceColor) {
      this.bouldersMesh.instanceColor.needsUpdate = true;
    }
  }
}
