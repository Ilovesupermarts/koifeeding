import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset } from '../types/pond';

const WATER_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec2 vScreenUv;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vec4 clipPos = projectionMatrix * viewMatrix * worldPosition;
    vScreenUv = clipPos.xy / clipPos.w * 0.5 + 0.5;
    gl_Position = clipPos;
  }
`;

const WATER_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform sampler2D uUnderwaterMap;
  uniform sampler2D uRippleMap;
  uniform sampler2D uEnvReflectMap;
  uniform vec2 uRippleTexel;
  uniform float uRippleEncoded;
  uniform float uTime;
  uniform float uRefractionStrength;
  uniform float uReflectionStrength;
  uniform vec3 uSkyReflectColor;
  uniform vec3 uCanopyReflectColor;
  uniform vec3 uWaterShallowColor;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;

  varying vec2 vUv;
  varying vec2 vScreenUv;
  varying vec3 vWorldPos;

  float sampleRipple(vec2 uv) {
    float raw = texture2D(uRippleMap, clamp(uv, 0.002, 0.998)).r;
    return mix(raw, (raw - 0.5) * 2.0, uRippleEncoded);
  }

  // Multi-directional organic capillary breeze waves (subtle, living pond surface motion).
  vec2 microWaveNormal(vec2 p, float t) {
    vec2 g = vec2(0.0);
    // 4 subtle directional wave trains at non-harmonic frequencies.
    float w1 = dot(p, vec2(1.7, 1.1)) + t * 0.65;
    float w2 = dot(p, vec2(-1.4, 2.2)) - t * 0.52;
    float w3 = dot(p, vec2(3.1, -1.9)) + t * 0.88;
    float w4 = dot(p, vec2(-2.6, -2.8)) + t * 0.74;

    g += vec2(1.7, 1.1) * cos(w1) * 0.0042;
    g += vec2(-1.4, 2.2) * cos(w2) * 0.0034;
    g += vec2(3.1, -1.9) * cos(w3) * 0.0022;
    g += vec2(-2.6, -2.8) * cos(w4) * 0.0018;
    return g;
  }

  void main() {
    // 1. Sample 3x3 smoothed heightfield gradient from the 384x384 GPU wave solver
    //    for silky, artifact-free water surface normals.
    vec2 tx = vec2(uRippleTexel.x, 0.0);
    vec2 ty = vec2(0.0, uRippleTexel.y);

    float hL = sampleRipple(vUv - tx);
    float hR = sampleRipple(vUv + tx);
    float hD = sampleRipple(vUv - ty);
    float hU = sampleRipple(vUv + ty);

    float hTL = sampleRipple(vUv - tx + ty);
    float hTR = sampleRipple(vUv + tx + ty);
    float hBL = sampleRipple(vUv - tx - ty);
    float hBR = sampleRipple(vUv + tx - ty);

    // Sobel-style smooth gradient eliminates blocky texel stair-stepping on ripples.
    float gx = (hTL + 2.0 * hL + hBL) - (hTR + 2.0 * hR + hBR);
    float gy = (hBL + 2.0 * hD + hBR) - (hTL + 2.0 * hU + hTR);

    vec2 rippleGrad = clamp(vec2(gx, gy) * 0.62, vec2(-0.48), vec2(0.48));
    vec2 breezeGrad = microWaveNormal(vWorldPos.xz, uTime);
    vec2 totalGrad = rippleGrad + breezeGrad;

    vec3 normal = normalize(vec3(totalGrad.x, 1.0, totalGrad.y));
    float rippleSlope = length(rippleGrad);

    // 2. Optical refraction of the underwater pond scene (koi, shadows, river stones).
    vec2 refractedUv = clamp(vScreenUv + normal.xz * uRefractionStrength, 0.001, 0.999);
    vec3 underwater = texture2D(uUnderwaterMap, refractedUv).rgb;

    // Subtle light-bending brightness modulation on wave slopes (real ripple caustics on surface).
    float waveCurvature = (hL + hR + hD + hU) * 0.25 - sampleRipple(vUv);
    underwater *= 1.0 + clamp(waveCurvature * 1.15, -0.10, 0.14);

    // 3. Realistic dark-water mirror reflection of overhanging Japanese garden canopy & sky gaps.
    vec3 viewDir = normalize(vec3(-vWorldPos.x * 0.075, 1.0, -vWorldPos.z * 0.075));
    float ndotv = clamp(dot(normal, viewDir), 0.0, 1.0);
    // Physical water Schlick Fresnel (F0 = 0.02 at normal incidence, stronger on tilted wave slopes).
    float fresnel = 0.025 + 0.975 * pow(1.0 - ndotv, 4.5);

    // Sample procedural sky + overhanging maple/pine silhouette reflection map distorted by wave normals.
    vec2 envUv = vScreenUv * 0.85 + vec2(0.075) + normal.xz * 0.42 + vec2(uTime * 0.003, -uTime * 0.002);
    vec4 envSample = texture2D(uEnvReflectMap, fract(envUv));
    // envSample.r = sky openness (1 = bright sky gap, 0 = dark overhanging tree canopy)
    // envSample.g = warm autumn leaf glint inside canopy
    vec3 skyTint = uSkyReflectColor * (0.78 + 0.36 * envSample.b);
    vec3 canopyTint = mix(uCanopyReflectColor, uSunColor * 0.45, envSample.g * 0.42);
    vec3 envColor = mix(canopyTint, skyTint, envSample.r);

    // Real dark-olive garden ponds show a delicate glassy reflection veil across the surface,
    // which shimmers and breaks cleanly whenever ripples tilt the surface normals!
    float baseMirror = 0.11 + fresnel * 1.4 + smoothstep(0.012, 0.22, rippleSlope) * 0.36;
    float reflFactor = clamp(baseMirror * uReflectionStrength, 0.0, 0.46);

    // 4. Crisp sparkling specular highlights strictly along wave facets facing the sun/sky.
    vec3 sunDir = normalize(uSunDir);
    vec3 halfVec = normalize(sunDir + viewDir);
    float specBroad = pow(max(dot(normal, halfVec), 0.0), 48.0) * 0.10;
    float specGlint = pow(max(dot(normal, halfVec), 0.0), 260.0) * 0.72;
    // Glints appear strongest where sky gap shines through the overhanging canopy!
    float canopyLightMask = 0.35 + 0.65 * envSample.r;
    vec3 specular = uSunColor * min(0.65, (specBroad + specGlint) * canopyLightMask * (0.25 + rippleSlope * 2.2));

    // 5. Composite: refracted underwater pond + mirror sky/canopy reflection + crisp liquid glints.
    vec3 color = mix(underwater, envColor, reflFactor);
    color += specular;

    // Subtle dark-olive surface tint integration so water feels cohesive and deep.
    color = mix(color, uWaterShallowColor * 0.75, 0.035);

    gl_FragColor = vec4(color, 1.0);
  }
`;

/**
 * Photorealistic interactive water surface mesh at y = 0.
 * Combines Sobel-smoothed normals from `RippleSimulation`, organic capillary breeze waves,
 * underwater refraction, and a procedural Japanese garden sky/canopy mirror reflection map.
 */
export class WaterSurface {
  public readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly envReflectTexture: THREE.CanvasTexture;

  constructor(
    width: number,
    height: number,
    underwaterTexture: THREE.Texture,
    rippleTexture: THREE.Texture,
    rippleEncoded: boolean,
    mood: MoodPreset,
  ) {
    const geometry = new THREE.PlaneGeometry(width, height, 1, 1);
    geometry.rotateX(-Math.PI / 2);

    this.envReflectTexture = this.createGardenCanopyReflectionMap();

    this.material = new THREE.ShaderMaterial({
      vertexShader: WATER_VERTEX,
      fragmentShader: WATER_FRAGMENT,
      uniforms: {
        uUnderwaterMap: { value: underwaterTexture },
        uRippleMap: { value: rippleTexture },
        uEnvReflectMap: { value: this.envReflectTexture },
        uRippleTexel: {
          value: new THREE.Vector2(
            1 / POND_CONFIG.ripple.resolution,
            1 / POND_CONFIG.ripple.resolution,
          ),
        },
        uRippleEncoded: { value: rippleEncoded ? 1.0 : 0.0 },
        uTime: { value: 0 },
        uRefractionStrength: { value: POND_CONFIG.ripple.refractionStrength },
        uReflectionStrength: { value: mood.reflectionStrength },
        uSkyReflectColor: { value: new THREE.Color(mood.skyReflectColor) },
        uCanopyReflectColor: { value: new THREE.Color(mood.canopyReflectColor) },
        uWaterShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
        uSunColor: { value: new THREE.Color(mood.sunColor) },
        uSunDir: { value: new THREE.Vector3(...mood.sunDirection).normalize() },
      },
      depthWrite: false,
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.position.y = 0;
    this.mesh.renderOrder = 10;
  }

  public resize(width: number, height: number): void {
    this.mesh.geometry.dispose();
    const nextGeo = new THREE.PlaneGeometry(width, height, 1, 1);
    nextGeo.rotateX(-Math.PI / 2);
    this.mesh.geometry = nextGeo;
  }

  public setUnderwaterTexture(texture: THREE.Texture): void {
    this.material.uniforms.uUnderwaterMap.value = texture;
  }

  public update(elapsedTime: number, rippleTexture: THREE.Texture): void {
    this.material.uniforms.uTime.value = elapsedTime;
    this.material.uniforms.uRippleMap.value = rippleTexture;
  }

  public applyMood(mood: MoodPreset, lerpFactor = 1): void {
    const u = this.material.uniforms;
    (u.uSkyReflectColor.value as THREE.Color).lerp(new THREE.Color(mood.skyReflectColor), lerpFactor);
    (u.uCanopyReflectColor.value as THREE.Color).lerp(new THREE.Color(mood.canopyReflectColor), lerpFactor);
    (u.uWaterShallowColor.value as THREE.Color).lerp(new THREE.Color(mood.waterShallowColor), lerpFactor);
    (u.uSunColor.value as THREE.Color).lerp(new THREE.Color(mood.sunColor), lerpFactor);
    (u.uSunDir.value as THREE.Vector3)
      .lerp(new THREE.Vector3(...mood.sunDirection).normalize(), lerpFactor)
      .normalize();
    u.uReflectionStrength.value = THREE.MathUtils.lerp(
      u.uReflectionStrength.value as number,
      mood.reflectionStrength,
      lerpFactor,
    );
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.envReflectTexture.dispose();
  }

  /**
   * Generates a soft, natural out-of-focus reflection map of bright sky gaps peeking through
   * overhanging Japanese maple/pine branches.
   * Channels:
   * - R: sky openness (1 = open sky patch, 0 = shadowed tree canopy)
   * - G: subtle warm sunlit leaf canopy accents
   * - B: soft cloud luminance variation
   */
  private createGardenCanopyReflectionMap(): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    // Soft bright overcast/sunlit sky base with gentle cloud patches.
    ctx.fillStyle = 'rgb(225, 20, 195)';
    ctx.fillRect(0, 0, size, size);

    let seed = 9021;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    // Soft bright cloud luminance puffs (encoded in R + B).
    for (let i = 0; i < 24; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const r = 65 + rand() * 115;
      const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
      g.addColorStop(0, 'rgba(255, 18, 255, 0.35)');
      g.addColorStop(1, 'rgba(255, 18, 255, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }

    // Overhanging Japanese garden tree canopy clusters around the perimeter & reaching gently inward.
    ctx.filter = 'blur(9px)';
    for (let i = 0; i < 65; i++) {
      const edgeBias = rand() < 0.72;
      let cx = rand() * size;
      let cy = rand() * size;
      if (edgeBias) {
        const angle = rand() * Math.PI * 2;
        const dist = size * (0.34 + rand() * 0.24);
        cx = size * 0.5 + Math.cos(angle) * dist;
        cy = size * 0.5 + Math.sin(angle) * dist;
      }
      const rx = 24 + rand() * 52;
      const ry = 18 + rand() * 44;
      const warmAccent = rand() < 0.35 ? 165 : 22;

      ctx.fillStyle = `rgba(16, ${warmAccent}, 38, ${0.42 + rand() * 0.42})`;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }

    // Fine silhouetted garden boughs/twigs softly reflected along edges.
    ctx.filter = 'blur(5px)';
    ctx.strokeStyle = 'rgba(10, 12, 20, 0.65)';
    for (let b = 0; b < 10; b++) {
      const startEdge = b % 4;
      const sx = startEdge === 0 ? 0 : startEdge === 1 ? size : rand() * size;
      const sy = startEdge === 2 ? 0 : startEdge === 3 ? size : rand() * size;
      const ex = size * (0.2 + rand() * 0.6);
      const ey = size * (0.2 + rand() * 0.6);
      ctx.lineWidth = 4 + rand() * 7;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo((sx + ex) * 0.5 + (rand() - 0.5) * 90, (sy + ey) * 0.5, ex, ey);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }
}
