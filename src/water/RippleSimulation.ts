import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { RippleImpulse, RippleSplashSource } from '../types/pond';

const MAX_IMPULSES = POND_CONFIG.ripple.maxImpulsesPerStep;
const MAX_SOURCES = POND_CONFIG.ripple.splash.maxSources;
/** Gaussian splash sources are evaluated out to sqrt(20) source radii (exp(-20) ≈ 2e-9). */
const SOURCE_CULL_SIGMA2 = 20;

const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const WAVE_UPDATE_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform sampler2D uHeightMap;
  uniform vec2 uTexelSize;
  uniform vec2 uSpanNorm;
  uniform float uDamping;
  uniform float uImpulseRadiusScale;
  uniform float uSourceRadius;
  uniform int uSourceCount;
  uniform vec4 uSources[${MAX_SOURCES}];
  uniform float uWaveC2;
  uniform float uEncoded;
  uniform int uImpulseCount;
  uniform vec4 uImpulses[${MAX_IMPULSES}];

  varying vec2 vUv;

  vec2 decodeState(vec2 raw) {
    return mix(raw, (raw - 0.5) * 2.0, uEncoded);
  }

  vec2 encodeState(vec2 val) {
    return mix(val, val * 0.5 + 0.5, uEncoded);
  }

  float sampleH(vec2 offset) {
    return decodeState(texture2D(uHeightMap, vUv + offset).rg).r;
  }

  void main() {
    vec2 center = decodeState(texture2D(uHeightMap, vUv).rg);
    float current = center.r;
    float previous = center.g;

    vec2 tx = vec2(uTexelSize.x, 0.0);
    vec2 ty = vec2(0.0, uTexelSize.y);

    // 9-point 4th-order isotropic Laplacian eliminates grid diamond anisotropy
    // so every splash and wake expands in perfectly circular concentric rings.
    float left  = sampleH(-tx);
    float right = sampleH( tx);
    float up    = sampleH( ty);
    float down  = sampleH(-ty);
    float tl    = sampleH(-tx + ty);
    float tr    = sampleH( tx + ty);
    float bl    = sampleH(-tx - ty);
    float br    = sampleH( tx - ty);

    float lap = 0.20 * (left + right + up + down)
              + 0.05 * (tl + tr + bl + br)
              - current;

    float next = (2.0 * current - previous + uWaveC2 * lap) * uDamping;

    // Single-step drops (wakes, finger drag): a smooth dimple. Repeated along a path they
    // build wakes; a smooth profile avoids seeding grid-scale (squarish) noise.
    for (int i = 0; i < ${MAX_IMPULSES}; i++) {
      if (i >= uImpulseCount) break;
      vec4 imp = uImpulses[i];
      float radius = max(imp.z * uImpulseRadiusScale, 0.0001);
      // Measure in aspect-corrected units so drops are round in world space on any screen shape.
      float d = length((vUv - imp.xy) * uSpanNorm);
      if (d < radius) {
        float env = 0.5 + 0.5 * cos(3.14159265 * d / radius);
        next += imp.w * env * env;
      }
    }

    // Splash sources: small Gaussian pistons whose per-step amplitude (w) the CPU modulates
    // with a chirped, zero-sum oscillation, radiating a natural train of concentric rings.
    // Distances are in (square) grid texels.
    for (int i = 0; i < ${MAX_SOURCES}; i++) {
      if (i >= uSourceCount) break;
      vec4 src = uSources[i];
      vec2 dTex = (vUv - src.xy) / uTexelSize;
      float d2 = dot(dTex, dTex);
      float r2 = uSourceRadius * uSourceRadius;
      // Skip the exp() where the Gaussian is < 1e-8 of its peak: identical result, far less
      // work per texel when dozens of rain splashes are live.
      if (d2 < r2 * ${SOURCE_CULL_SIGMA2.toFixed(1)}) {
        next += src.w * exp(-d2 / r2);
      }
    }

    // Soft absorbing banks so waves dissipate gently around the pond perimeter.
    float edgeFade = smoothstep(0.0, 0.048, vUv.x)
                   * smoothstep(1.0, 0.952, vUv.x)
                   * smoothstep(0.0, 0.048, vUv.y)
                   * smoothstep(1.0, 0.952, vUv.y);
    next *= mix(0.84, 1.0, edgeFade);
    next = clamp(next, -0.95, 0.95);

    vec2 encoded = encodeState(vec2(next, current));
    gl_FragColor = vec4(encoded.r, encoded.g, 0.0, 1.0);
  }
`;

const CLEAR_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform float uEncoded;
  void main() {
    float neutral = mix(0.0, 0.5, uEncoded);
    gl_FragColor = vec4(neutral, neutral, 0.0, 1.0);
  }
`;

/**
 * Per-texel surface derivatives, computed once per frame at grid resolution so the
 * full-screen water shader reads one texel instead of nine:
 * R = height, G/B = raw 3x3 Scharr gradient sums (x, v), A = 9-point isotropic curvature.
 * Bilinear sampling of these is identical to evaluating the same linear stencils on
 * bilinearly sampled heights at whole-texel offsets (the old per-pixel path).
 */
const DERIV_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uHeightMap;
  uniform vec2 uTexelSize;
  varying vec2 vUv;

  float h(vec2 uv) {
    return texture2D(uHeightMap, clamp(uv, 0.002, 0.998)).r;
  }

  void main() {
    vec2 tx = vec2(uTexelSize.x, 0.0);
    vec2 ty = vec2(0.0, uTexelSize.y);
    float hC  = h(vUv);
    float hL  = h(vUv - tx);
    float hR  = h(vUv + tx);
    float hD  = h(vUv - ty);
    float hU  = h(vUv + ty);
    float hTL = h(vUv - tx + ty);
    float hTR = h(vUv + tx + ty);
    float hBL = h(vUv - tx - ty);
    float hBR = h(vUv + tx - ty);
    float gx = (3.0 * hTL + 10.0 * hL + 3.0 * hBL) - (3.0 * hTR + 10.0 * hR + 3.0 * hBR);
    float gy = (3.0 * hTL + 10.0 * hU + 3.0 * hTR) - (3.0 * hBL + 10.0 * hD + 3.0 * hBR);
    float curv = (0.20 * (hL + hR + hD + hU) + 0.05 * (hTL + hTR + hBL + hBR)) - hC;
    gl_FragColor = vec4(hC, gx, gy, curv);
  }
`;

/**
 * Carries the wave state across a grid resize (e.g. entering full screen or rotating):
 * each new texel reads the old grid at the same world position; water outside the old
 * span starts calm.
 */
const REMAP_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uHeightMap;
  uniform vec2 uSpanRatio;
  uniform float uEncoded;
  varying vec2 vUv;

  void main() {
    vec2 oldUv = (vUv - 0.5) * uSpanRatio + 0.5;
    float neutral = mix(0.0, 0.5, uEncoded);
    vec4 state = vec4(neutral, neutral, 0.0, 1.0);
    if (oldUv.x >= 0.0 && oldUv.x <= 1.0 && oldUv.y >= 0.0 && oldUv.y <= 1.0) {
      state = vec4(texture2D(uHeightMap, oldUv).rg, 0.0, 1.0);
    }
    gl_FragColor = state;
  }
`;

/**
 * GPU ping-pong 2D wave-equation solver producing a live ripple heightfield texture.
 *
 * Texture channels:
 * - R: current wave height
 * - G: previous wave height
 *
 * Uses a 9-point 4th-order isotropic Laplacian so splashes and wakes expand in circular
 * concentric rings. The grid is sized to the water plane's aspect ratio (about
 * `resolution²` texels in total) so every texel is square in world space; a square grid
 * stretched over a portrait pond would turn every ring into a tall ellipse.
 * Automatically probes HalfFloat FBO renderability and falls back to biased UnsignedByte
 * encoding for wide mobile support.
 */
export class RippleSimulation {
  private readonly encodedMode: boolean;
  private readonly targets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readIndex = 0;

  private readonly simScene: THREE.Scene;
  private readonly simCamera: THREE.OrthographicCamera;
  private readonly updateMaterial: THREE.ShaderMaterial;
  private readonly impulseUniforms: THREE.Vector4[];
  private readonly impulseQueue: RippleImpulse[] = [];
  private readonly sourceUniforms: THREE.Vector4[];
  private readonly sources: RippleSplashSource[] = [];
  private accumulator = 0;
  /** Texel size in UV space (1 / gridWidth, 1 / gridHeight); shared by reference with the water & bed shaders. */
  private readonly texelUv = new THREE.Vector2();
  /** Water span scaled to unit geometric mean: impulse radii are fractions of sqrt(spanX * spanZ). */
  private readonly spanNorm = new THREE.Vector2(1, 1);
  private texelWorld = 0.01;
  private spanX = 1;
  private spanZ = 1;
  /** Grid-resolution surface derivatives (HalfFloat mode only; null when encoded). */
  private readonly derivTarget: THREE.WebGLRenderTarget | null = null;
  private readonly derivMaterial: THREE.ShaderMaterial | null = null;
  private readonly remapMaterial: THREE.ShaderMaterial;
  private readonly quadMesh: THREE.Mesh;
  private derivativesDirty = true;

  constructor(renderer: THREE.WebGLRenderer, waterSpanX: number, waterSpanZ: number) {
    this.encodedMode = !this.canRenderToHalfFloat(renderer);
    const [gridX, gridY] = this.applyWaterSpan(waterSpanX, waterSpanZ);

    const textureType = this.encodedMode ? THREE.UnsignedByteType : THREE.HalfFloatType;
    const targetOptions: THREE.RenderTargetOptions = {
      type: textureType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
    };

    this.targets = [
      new THREE.WebGLRenderTarget(gridX, gridY, targetOptions),
      new THREE.WebGLRenderTarget(gridX, gridY, targetOptions),
    ];

    this.impulseUniforms = Array.from({ length: MAX_IMPULSES }, () => new THREE.Vector4());
    this.sourceUniforms = Array.from({ length: MAX_SOURCES }, () => new THREE.Vector4());

    this.simCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.simScene = new THREE.Scene();

    const quadGeo = new THREE.PlaneGeometry(2, 2);
    this.updateMaterial = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: WAVE_UPDATE_FRAGMENT,
      uniforms: {
        uHeightMap: { value: null },
        uTexelSize: { value: this.texelUv },
        uSpanNorm: { value: this.spanNorm },
        uDamping: { value: POND_CONFIG.ripple.damping },
        uWaveC2: { value: POND_CONFIG.ripple.waveC2 },
        uImpulseRadiusScale: { value: POND_CONFIG.ripple.impulseRadiusScale },
        uSourceRadius: { value: POND_CONFIG.ripple.splash.sourceRadiusTexels },
        uSourceCount: { value: 0 },
        uSources: { value: this.sourceUniforms },
        uEncoded: { value: this.encodedMode ? 1.0 : 0.0 },
        uImpulseCount: { value: 0 },
        uImpulses: { value: this.impulseUniforms },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.quadMesh = new THREE.Mesh(quadGeo, this.updateMaterial);
    this.simScene.add(this.quadMesh);

    this.remapMaterial = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: REMAP_FRAGMENT,
      uniforms: {
        uHeightMap: { value: null },
        uSpanRatio: { value: new THREE.Vector2(1, 1) },
        uEncoded: { value: this.encodedMode ? 1.0 : 0.0 },
      },
      depthTest: false,
      depthWrite: false,
    });

    if (!this.encodedMode) {
      this.derivTarget = new THREE.WebGLRenderTarget(gridX, gridY, targetOptions);
      this.derivMaterial = new THREE.ShaderMaterial({
        vertexShader: FULLSCREEN_VERTEX,
        fragmentShader: DERIV_FRAGMENT,
        uniforms: {
          uHeightMap: { value: null },
          uTexelSize: { value: this.texelUv },
        },
        depthTest: false,
        depthWrite: false,
      });
    }

    this.clear(renderer);
  }

  /**
   * Grid-resolution surface derivatives (R = height, G/B = Scharr gradient, A = curvature) for
   * the water shader, or null in UnsignedByte-encoded mode (shaders then sample heights directly).
   * The texture object stays the same across resizes.
   */
  public get derivativeTexture(): THREE.Texture | null {
    return this.derivTarget ? this.derivTarget.texture : null;
  }


  /** True if the GPU heightfield uses [0..1] biased UnsignedByte encoding instead of HalfFloat. */
  public get isEncoded(): boolean {
    return this.encodedMode;
  }

  /**
   * UV size of one grid texel. The same Vector2 instance is updated in place on resize,
   * so shaders can hold it directly as a uniform value.
   */
  public get texelSize(): THREE.Vector2 {
    return this.texelUv;
  }

  /** World-space size of one (square) grid texel. */
  public get texelWorldSize(): number {
    return this.texelWorld;
  }

  /**
   * Re-fit the grid to a new water plane size (e.g. after rotating the phone).
   * The grid is reallocated and cleared only when its texel dimensions change.
   */
  public resize(renderer: THREE.WebGLRenderer, waterSpanX: number, waterSpanZ: number): void {
    const oldSpanX = this.spanX;
    const oldSpanZ = this.spanZ;
    const [gridX, gridY] = this.applyWaterSpan(waterSpanX, waterSpanZ);
    const ratioX = this.spanX / oldSpanX;
    const ratioZ = this.spanZ / oldSpanZ;
    const current = this.targets[0];
    if (current.width === gridX && current.height === gridY && ratioX === 1 && ratioZ === 1) return;

    // Carry the live wave field over to the new grid at the same world positions, so ripples
    // survive entering full screen, the browser bar hiding, or rotating the phone.
    const readTarget = this.targets[this.readIndex];
    const writeIndex = 1 - this.readIndex;
    const writeTarget = this.targets[writeIndex];
    writeTarget.setSize(gridX, gridY);
    const remapUniforms = this.remapMaterial.uniforms;
    remapUniforms.uHeightMap.value = readTarget.texture;
    (remapUniforms.uSpanRatio.value as THREE.Vector2).set(ratioX, ratioZ);
    this.renderQuad(renderer, this.remapMaterial, writeTarget);
    readTarget.setSize(gridX, gridY);
    this.readIndex = writeIndex;
    this.derivTarget?.setSize(gridX, gridY);
    this.derivativesDirty = true;

    // Keep live splash sources and queued drops on the same world positions.
    const remapU = (u: number) => (u - 0.5) * ratioX + 0.5;
    const remapV = (v: number) => (v - 0.5) * ratioZ + 0.5;
    for (let i = this.sources.length - 1; i >= 0; i--) {
      const src = this.sources[i];
      src.u = remapU(src.u);
      src.v = remapV(src.v);
      if (src.u < 0 || src.u > 1 || src.v < 0 || src.v > 1) this.sources.splice(i, 1);
    }
    for (let i = this.impulseQueue.length - 1; i >= 0; i--) {
      const imp = this.impulseQueue[i];
      imp.u = remapU(imp.u);
      imp.v = remapV(imp.v);
      if (imp.u < 0 || imp.u > 1 || imp.v < 0 || imp.v > 1) this.impulseQueue.splice(i, 1);
    }
  }

  /** Latest ripple heightfield texture (R = current wave height). */
  public get texture(): THREE.Texture {
    return this.targets[this.readIndex].texture;
  }

  /**
   * Start a splash in water-plane UV space [0..1]: the impact point pulses briefly and sends
   * out a natural train of concentric rings. `size` (~0.5–1.6) lengthens the splash and its
   * wavelengths; `strength` sets the amplitude (sign is ignored).
   *
   * Ambient rain splashes (`isAmbient: true`) respect reserved interactive slots so user taps,
   * koi gulps, and fountain pulses always get crisp chirped ring trains even in heavy downpours.
   */
  public addSplash(
    u: number,
    v: number,
    size: number,
    strength: number,
    options?: { isAmbient?: boolean; durationScale?: number },
  ): void {
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    const cfg = POND_CONFIG.ripple.splash;
    const s = THREE.MathUtils.clamp(size, 0.42, 2.0);
    const isAmbient = options?.isAmbient === true;
    const durationScale = options?.durationScale ?? 1.0;

    if (isAmbient) {
      const maxAmbient = MAX_SOURCES - cfg.reservedInteractiveSlots;
      let ambientCount = 0;
      let oldestAmbientIdx = -1;
      let oldestAmbientAge = -1;
      for (let i = 0; i < this.sources.length; i++) {
        if (this.sources[i].isAmbient) {
          ambientCount++;
          if (this.sources[i].age > oldestAmbientAge) {
            oldestAmbientAge = this.sources[i].age;
            oldestAmbientIdx = i;
          }
        }
      }
      if (ambientCount >= maxAmbient || this.sources.length >= MAX_SOURCES) {
        if (oldestAmbientIdx >= 0 && oldestAmbientAge > 8) {
          this.sources.splice(oldestAmbientIdx, 1);
        } else {
          // Drop silently when rain splash pool is saturated rather than leaving a net-water dimple.
          return;
        }
      }
    } else if (this.sources.length >= MAX_SOURCES) {
      // Evict oldest ambient rain source first so interactive/fountain splashes always win.
      let oldestAmbientIdx = -1;
      let oldestAmbientAge = -1;
      for (let i = 0; i < this.sources.length; i++) {
        if (this.sources[i].isAmbient && this.sources[i].age > oldestAmbientAge) {
          oldestAmbientAge = this.sources[i].age;
          oldestAmbientIdx = i;
        }
      }
      if (oldestAmbientIdx >= 0) {
        this.sources.splice(oldestAmbientIdx, 1);
      } else {
        this.addDrop(u, v, 0.02 * s, -Math.abs(strength));
        return;
      }
    }

    this.sources.push({
      u,
      v,
      age: 0,
      duration: Math.max(16, Math.round(cfg.durationSteps * (0.7 + 0.3 * s) * durationScale)),
      amplitude: Math.abs(strength) * cfg.gain,
      startFrequency: cfg.startFrequency / Math.sqrt(s),
      endFrequency: cfg.endFrequency / Math.sqrt(s),
      isAmbient,
    });
  }

  /** Queue a single-step ripple impulse (smooth dimple) in water-plane UV space [0..1]. */
  public addDrop(u: number, v: number, radius: number, strength: number): void {
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    if (this.impulseQueue.length >= MAX_IMPULSES * 2) return;
    this.impulseQueue.push({ u, v, radius, strength });
  }

  /** Advance the wave simulation using fixed-timestep stepping for framerate independence. */
  public update(renderer: THREE.WebGLRenderer, deltaSeconds: number): void {
    const clampedDelta = Math.min(deltaSeconds, 0.05);
    this.accumulator += clampedDelta;
    const step = POND_CONFIG.ripple.fixedStep;
    let stepsRun = 0;

    while (this.accumulator >= step && stepsRun < 3) {
      this.stepOnce(renderer);
      this.accumulator -= step;
      stepsRun++;
    }

    if (stepsRun > 0 || this.derivativesDirty) {
      this.updateDerivatives(renderer);
    }
  }

  /** Recomputes the grid-resolution derivative texture from the latest heights. */
  private updateDerivatives(renderer: THREE.WebGLRenderer): void {
    this.derivativesDirty = false;
    if (!this.derivTarget || !this.derivMaterial) return;
    this.derivMaterial.uniforms.uHeightMap.value = this.targets[this.readIndex].texture;
    this.renderQuad(renderer, this.derivMaterial, this.derivTarget);
  }

  /** Renders the shared full-screen quad with a given material into a target. */
  private renderQuad(
    renderer: THREE.WebGLRenderer,
    material: THREE.ShaderMaterial,
    target: THREE.WebGLRenderTarget,
  ): void {
    const prevMaterial = this.quadMesh.material;
    this.quadMesh.material = material;
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.render(this.simScene, this.simCamera);
    renderer.setRenderTarget(prevTarget);
    this.quadMesh.material = prevMaterial;
  }

  /** Reset both ping-pong buffers to calm flat water. */
  public clear(renderer: THREE.WebGLRenderer): void {
    const clearMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: CLEAR_FRAGMENT,
      uniforms: { uEncoded: { value: this.encodedMode ? 1.0 : 0.0 } },
      depthTest: false,
      depthWrite: false,
    });
    const clearScene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), clearMat);
    clearScene.add(quad);

    const prevTarget = renderer.getRenderTarget();
    for (const target of this.targets) {
      renderer.setRenderTarget(target);
      renderer.render(clearScene, this.simCamera);
    }
    renderer.setRenderTarget(prevTarget);

    quad.geometry.dispose();
    clearMat.dispose();
    this.derivativesDirty = true;
  }

  public dispose(): void {
    this.targets[0].dispose();
    this.targets[1].dispose();
    this.updateMaterial.dispose();
    this.remapMaterial.dispose();
    this.quadMesh.geometry.dispose();
    this.derivTarget?.dispose();
    this.derivMaterial?.dispose();
  }

  /** Picks a grid whose texels are square in world space and updates the shared uniforms. */
  private applyWaterSpan(waterSpanX: number, waterSpanZ: number): [number, number] {
    const spanX = Math.max(waterSpanX, 0.01);
    const spanZ = Math.max(waterSpanZ, 0.01);
    this.spanX = spanX;
    this.spanZ = spanZ;
    const { resolution, maxGridSize } = POND_CONFIG.ripple;
    const aspectRoot = Math.sqrt(spanX / spanZ);
    const gridX = THREE.MathUtils.clamp(Math.round(resolution * aspectRoot), 64, maxGridSize);
    const gridY = THREE.MathUtils.clamp(Math.round(resolution / aspectRoot), 64, maxGridSize);

    this.texelUv.set(1 / gridX, 1 / gridY);
    const meanSpan = Math.sqrt(spanX * spanZ);
    this.spanNorm.set(spanX / meanSpan, spanZ / meanSpan);
    this.texelWorld = Math.sqrt((spanX / gridX) * (spanZ / gridY));
    return [gridX, gridY];
  }

  private stepOnce(renderer: THREE.WebGLRenderer): void {
    const batchCount = Math.min(this.impulseQueue.length, MAX_IMPULSES);
    for (let i = 0; i < batchCount; i++) {
      const imp = this.impulseQueue[i];
      this.impulseUniforms[i].set(imp.u, imp.v, imp.radius, imp.strength);
    }
    if (batchCount > 0) {
      this.impulseQueue.splice(0, batchCount);
    }

    const readTarget = this.targets[this.readIndex];
    const writeIndex = 1 - this.readIndex;
    const writeTarget = this.targets[writeIndex];

    this.updateMaterial.uniforms.uHeightMap.value = readTarget.texture;
    this.updateMaterial.uniforms.uImpulseCount.value = batchCount;
    this.updateMaterial.uniforms.uSourceCount.value = this.advanceSources();

    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(writeTarget);
    renderer.render(this.simScene, this.simCamera);
    renderer.setRenderTarget(prevTarget);

    this.readIndex = writeIndex;
  }

  /**
   * Writes each live splash source's amplitude for this step and retires finished ones.
   *
   * The source displacement follows a smooth curve g(s) that starts and ends at zero: a quick
   * impact dip, then a chirped oscillation (long waves first, shorter ones later, so the
   * outer rings are wide-spaced and the inner ones tight, like real drop ripples). Only the
   * per-step change g(s1) - g(s0) is injected, so a splash adds no net water: otherwise
   * the 2D wave equation leaves a slowly fading mound (a glassy bead) at the centre.
   * Differencing also weights each wave by its frequency, keeping the long outer rings soft.
   */
  private advanceSources(): number {
    let count = 0;
    for (let i = 0; i < this.sources.length; ) {
      const src = this.sources[i];
      if (src.age >= src.duration) {
        this.sources[i] = this.sources[this.sources.length - 1];
        this.sources.pop();
        continue;
      }
      const amp =
        this.splashDisplacement(src, (src.age + 1) / src.duration) -
        this.splashDisplacement(src, src.age / src.duration);
      this.sourceUniforms[count].set(src.u, src.v, 0, amp);
      count++;
      src.age++;
      i++;
    }
    return count;
  }

  /** Source displacement at normalized splash time s in [0, 1]; zero at both ends. */
  private splashDisplacement(src: RippleSplashSource, s: number): number {
    const { attack, impactDip, impactTime } = POND_CONFIG.ripple.splash;
    if (s <= 0 || s >= 1) return 0;
    const phase =
      2 * Math.PI * src.duration *
      (src.startFrequency * s + 0.5 * (src.endFrequency - src.startFrequency) * s * s);
    const env = Math.min(1, s / attack) * Math.pow(1 - s, 1.3) / Math.pow(1 - attack, 1.3);
    // Impact: the pellet punches a dimple that springs back within the first moments.
    const dip = s < impactTime ? Math.sin((Math.PI * s) / impactTime) * impactDip : 0;
    return src.amplitude * (env * Math.sin(phase) - dip);
  }

  /** Safely checks whether HalfFloat FBO rendering is supported by the active WebGL context. */
  private canRenderToHalfFloat(renderer: THREE.WebGLRenderer): boolean {
    const gl = renderer.getContext();
    const isWebGL2 = renderer.capabilities.isWebGL2;
    if (isWebGL2) {
      const ext = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
      if (!ext) return false;
    } else {
      const ext = gl.getExtension('OES_texture_half_float') && gl.getExtension('EXT_color_buffer_half_float');
      if (!ext) return false;
    }

    // Smoke-test framebuffer completeness with a tiny 4x4 target.
    const probe = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      stencilBuffer: false,
    });
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(probe);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    renderer.setRenderTarget(prev);
    probe.dispose();

    return status === gl.FRAMEBUFFER_COMPLETE;
  }
}
