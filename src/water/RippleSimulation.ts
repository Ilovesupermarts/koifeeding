import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { RippleImpulse } from '../types/pond';

const MAX_IMPULSES = POND_CONFIG.ripple.maxImpulsesPerStep;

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
  uniform float uDamping;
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

  void main() {
    vec2 center = decodeState(texture2D(uHeightMap, vUv).rg);
    float current = center.r;
    float previous = center.g;

    float left  = decodeState(texture2D(uHeightMap, vUv + vec2(-uTexelSize.x, 0.0)).rg).r;
    float right = decodeState(texture2D(uHeightMap, vUv + vec2( uTexelSize.x, 0.0)).rg).r;
    float up    = decodeState(texture2D(uHeightMap, vUv + vec2(0.0,  uTexelSize.y)).rg).r;
    float down  = decodeState(texture2D(uHeightMap, vUv + vec2(0.0, -uTexelSize.y)).rg).r;

    // 2D discrete wave equation: h_next = 2*avg(neighbors) - h_prev
    float average = (left + right + up + down) * 0.25;
    float next = (average * 2.0 - previous) * uDamping;

    // Inject queued point impulses (pellet splashes, koi wakes, surface gulps).
    for (int i = 0; i < ${MAX_IMPULSES}; i++) {
      if (i >= uImpulseCount) break;
      vec4 imp = uImpulses[i];
      float d = distance(vUv, imp.xy);
      if (d < imp.z) {
        float falloff = 0.5 + 0.5 * cos(3.14159265 * d / max(imp.z, 0.0001));
        next += imp.w * falloff;
      }
    }

    // Soft absorbing edges so waves die gently against the mossy pond rim.
    float edgeFade = smoothstep(0.0, 0.045, vUv.x)
                   * smoothstep(1.0, 0.955, vUv.x)
                   * smoothstep(0.0, 0.045, vUv.y)
                   * smoothstep(1.0, 0.955, vUv.y);
    next *= mix(0.86, 1.0, edgeFade);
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
 * GPU ping-pong 2D wave-equation solver producing a live ripple heightfield texture.
 *
 * Texture channels:
 * - R: current wave height
 * - G: previous wave height
 *
 * Automatically probes HalfFloat FBO renderability and falls back to biased UnsignedByte
 * encoding so the simulation works consistently across iOS Safari, Android Chrome, and software WebGL.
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
  private accumulator = 0;

  constructor(renderer: THREE.WebGLRenderer, resolution = POND_CONFIG.ripple.resolution) {
    this.encodedMode = !this.canRenderToHalfFloat(renderer);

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
      new THREE.WebGLRenderTarget(resolution, resolution, targetOptions),
      new THREE.WebGLRenderTarget(resolution, resolution, targetOptions),
    ];

    this.impulseUniforms = Array.from({ length: MAX_IMPULSES }, () => new THREE.Vector4());

    this.simCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.simScene = new THREE.Scene();

    const quadGeo = new THREE.PlaneGeometry(2, 2);
    this.updateMaterial = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: WAVE_UPDATE_FRAGMENT,
      uniforms: {
        uHeightMap: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / resolution, 1 / resolution) },
        uDamping: { value: POND_CONFIG.ripple.damping },
        uEncoded: { value: this.encodedMode ? 1.0 : 0.0 },
        uImpulseCount: { value: 0 },
        uImpulses: { value: this.impulseUniforms },
      },
      depthTest: false,
      depthWrite: false,
    });

    const quadMesh = new THREE.Mesh(quadGeo, this.updateMaterial);
    this.simScene.add(quadMesh);

    this.clear(renderer);
  }

  /** True if the GPU heightfield uses [0..1] biased UnsignedByte encoding instead of HalfFloat. */
  public get isEncoded(): boolean {
    return this.encodedMode;
  }

  /** Latest ripple heightfield texture (R = current wave height). */
  public get texture(): THREE.Texture {
    return this.targets[this.readIndex].texture;
  }

  /** Queue a ripple impulse in water-plane UV space [0..1]. */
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
  }

  public dispose(): void {
    this.targets[0].dispose();
    this.targets[1].dispose();
    this.updateMaterial.dispose();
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

    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(writeTarget);
    renderer.render(this.simScene, this.simCamera);
    renderer.setRenderTarget(prevTarget);

    this.readIndex = writeIndex;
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
