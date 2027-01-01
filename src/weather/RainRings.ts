import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';
import { glslFloat as f } from '../utils/overheadLightGlsl';

const CFG = POND_CONFIG.weather.rain.fineRings;
/** Numbers kept per ring: place (2), age and life (s), strength. */
const RING = 5;

const VERTEX = /* glsl */ `
  attribute vec4 aRing; // place on the water (x, z), radius of its front, strength
  uniform float uCrest;
  varying vec2 vP;
  varying float vFront;
  varying float vStrength;

  void main() {
    vFront = aRing.z;
    vStrength = aRing.w;
    vP = position.xz * (vFront + 0.1 * uCrest);
    gl_Position = projectionMatrix * viewMatrix * vec4(aRing.x + vP.x, 0.0, aRing.y + vP.y, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  uniform float uCrest; // from one crest to the next (world units)
  varying vec2 vP;
  varying float vFront;
  varying float vStrength;

  void main() {
    float r = length(vP);
    // How many crests behind the front. The shortest waves run ahead, longer ones follow.
    float q = (vFront - r) / uCrest;
    if (q <= 0.0) discard;
    float wave = sin(6.2832 * q / (1.0 + ${f(CFG.stretch)} * q));
    float train = smoothstep(0.0, 0.5, q) * exp(-q * ${f(CFG.trail)});
    // The same water spread over an ever longer ring.
    float thin = inversesqrt(1.0 + r / uCrest);
    float slope = vStrength * wave * train * thin * smoothstep(0.0, 0.5 * uCrest, r);
    // Tilt of the water's normal along world X and Z, as in the ripple grid.
    gl_FragColor = vec4(vP / max(r, 1e-4) * slope, 0.0, 0.0);
  }
`;

/** What the water shader reads: the tilt of the rings (R, G) as the camera sees them, and 0 (dry) .. 1 while there are any. */
export interface RainRingUniforms {
  uRainRings: THREE.IUniform<THREE.Texture>;
  uRainRingsOn: THREE.IUniform<number>;
}

/**
 * The many small rings that rain draws on a pond, finer than the ripple grid can hold: a few thin
 * crests that spread for half a second and are gone. Only the largest drops leave rings that run on
 * (`RippleSimulation`).
 *
 * Drawn through the pond's camera into a small picture of the water's tilt, which `WaterSurface`
 * adds to that of the ripple grid: mirror image, refraction and glare all move as one surface.
 * Without rain nothing is drawn, read or kept on the GPU. Needs half-float targets.
 */
export class RainRings {
  public readonly uniforms: RainRingUniforms;

  private readonly target: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly attribute: THREE.InstancedBufferAttribute;
  private readonly rings = new Float32Array(CFG.max * RING);
  private ringCount = 0;
  private fresh = true;

  constructor(private readonly supported: boolean) {
    this.target = new THREE.WebGLRenderTarget(4, 4, {
      type: supported ? THREE.HalfFloatType : THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.uniforms = { uRainRings: { value: this.target.texture }, uRainRingsOn: { value: 0 } };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uCrest: { value: CFG.crest } },
      // Rings run through each other: their tilts add up.
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const geometry = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    this.attribute = new THREE.InstancedBufferAttribute(new Float32Array(CFG.max * 4), 4);
    this.attribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aRing', this.attribute);
    this.mesh = new THREE.InstancedMesh(geometry, this.material, CFG.max);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.scene.add(this.mesh);
  }

  /** Rings on the water (for tests). */
  public get count(): number {
    return this.ringCount;
  }

  /** A drop has struck open water. `heft` is 0 for the smallest that leaves a ring .. 1. */
  public add(x: number, z: number, heft: number): void {
    if (!this.supported || this.ringCount >= CFG.max) return;
    const { rings } = this;
    const k = this.ringCount++ * RING;
    rings[k] = x;
    rings[k + 1] = z;
    rings[k + 2] = 0;
    rings[k + 3] = THREE.MathUtils.lerp(CFG.life[0], CFG.life[1], heft);
    rings[k + 4] = THREE.MathUtils.lerp(CFG.slope[0], CFG.slope[1], heft);
  }

  /** `size` is how much larger rain is drawn on a wide screen, which shows the pond from further off. */
  public update(dt: number, size: number): void {
    const { rings } = this;
    const at = this.attribute.array;
    this.material.uniforms.uCrest.value = CFG.crest * size;
    for (let i = 0; i < this.ringCount; i++) {
      const k = i * RING;
      const age = (rings[k + 2] += dt);
      const life = rings[k + 3];
      if (age >= life) {
        this.ringCount--;
        if (i < this.ringCount) rings.copyWithin(k, this.ringCount * RING, (this.ringCount + 1) * RING);
        i--;
        continue;
      }
      const left = 1 - age / life;
      const n = i * 4;
      at[n] = rings[k];
      at[n + 1] = rings[k + 1];
      at[n + 2] = (CFG.crest * 0.4 + CFG.speed * age) * size;
      at[n + 3] = rings[k + 4] * left * Math.sqrt(left);
    }
    // (It glides: the sheen on every ring in the pond follows it.)
    const on = this.uniforms.uRainRingsOn;
    on.value = THREE.MathUtils.damp(on.value, this.ringCount > 0 ? 1 : 0, 2.5, dt);
    if (this.ringCount === 0 && on.value < 0.004) on.value = 0;
    this.mesh.count = this.ringCount;
    if (this.ringCount === 0) return;
    this.attribute.clearUpdateRanges();
    this.attribute.addUpdateRange(0, this.ringCount * 4);
    this.attribute.needsUpdate = true;
  }

  /** Draws the rings as `camera` sees them, for a picture of `width` × `height` device pixels. */
  public render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, bounds: PondBounds, width: number, height: number, size: number): void {
    if (!this.supported) return;
    if (this.ringCount === 0 && !this.fresh && this.uniforms.uRainRingsOn.value === 0) {
      // Its memory is given back until it rains again.
      if (this.target.width > 4) this.target.setSize(4, 4);
      return;
    }
    if (this.ringCount > 0) {
      const perUnit = height / (bounds.halfHeight * 2);
      const scale = Math.min(1, CFG.texelsPerUnit / size / perUnit);
      this.target.setSize(Math.max(4, Math.round(width * scale)), Math.max(4, Math.round(height * scale)));
    }
    // (The first frame draws nothing, so that the shader is ready before the first drop falls.)
    this.fresh = false;
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(CLEAR);
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, camera);
    renderer.setRenderTarget(null);
    renderer.setClearColor(CLEAR, alpha);
  }

  public dispose(): void {
    this.target.dispose();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
    this.material.dispose();
  }
}

const CLEAR = new THREE.Color();
