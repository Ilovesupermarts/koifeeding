import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';

const WV = POND_CONFIG.waterWaves;
/** Waves are packed four to a vector: first the ripples, then the finer facets. */
const RIPPLES = Math.ceil(WV.count / 4);
const GROUPS = RIPPLES + Math.ceil(WV.facets.count / 4);

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec4 uKx[${GROUPS}];
  uniform vec4 uKz[${GROUPS}];
  uniform vec4 uPhase[${GROUPS}];
  uniform vec4 uTiltX[${GROUPS}];
  uniform vec4 uTiltZ[${GROUPS}];
  uniform vec4 uRuffled[${GROUPS}];
  uniform vec2 uSpan;
  uniform vec2 uGustOffset;
  uniform vec2 uBend;
  uniform float uEncoded;
  uniform sampler2D uNoiseTex;
  varying vec2 vUv;

  void main() {
    // The water plane's v runs toward world -Z, as in the ripple grid.
    vec2 p = vec2(vUv.x - 0.5, 0.5 - vUv.y) * uSpan;
    // Cat's paws: a breath of wind roughens the water in patches and leaves it glassy between them.
    float paw = texture2D(uNoiseTex, p * ${WV.gustScale.toFixed(5)} - uGustOffset).r * 0.65
              + texture2D(uNoiseTex, p.yx * ${(WV.gustScale * 2).toFixed(5)} - uGustOffset.yx * 2.0 + 0.31).a * 0.35;
    float gust = mix(${WV.glassy.toFixed(3)}, ${WV.ruffled.toFixed(3)}, smoothstep(0.32, 0.68, paw));
    vec2 tilt = vec2(0.0);
    for (int i = 0; i < ${RIPPLES}; i++) {
      vec4 s = sin(uKx[i] * p.x + uKz[i] * p.y + uPhase[i]) * mix(vec4(1.0), vec4(gust), uRuffled[i]);
      tilt += vec2(dot(s, uTiltX[i]), dot(s, uTiltZ[i]));
    }
    // Straight crests crossing each other would cut the sun's glints into boxes: these are bent.
    vec2 q = p + ${WV.facets.bend.toFixed(3)} * vec2(
      sin(dot(p, vec2(0.80, -0.60)) * ${WV.facets.bendScale.toFixed(3)} + uBend.x),
      cos(dot(p, vec2(0.58, 0.81)) * ${WV.facets.bendScale.toFixed(3)} + uBend.y));
    vec2 facets = vec2(0.0);
    for (int i = ${RIPPLES}; i < ${GROUPS}; i++) {
      vec4 s = sin(uKx[i] * q.x + uKz[i] * q.y + uPhase[i]);
      facets += vec2(dot(s, uTiltX[i]), dot(s, uTiltZ[i]));
    }
    facets *= 0.55 + 0.45 * gust;
    gl_FragColor = vec4(mix(tilt, tilt * 2.0 + 0.5, uEncoded), mix(facets, facets + 0.5, uEncoded));
  }
`;

interface Wave {
  /** Unit direction, and angular speed (radians / s). */
  readonly dirX: number;
  readonly dirZ: number;
  readonly omega: number;
  /** Size of its tilt among its kind, and how much the wind adds. */
  readonly weight: number;
  readonly windShare: number;
  phase: number;
}

/**
 * The breeze's ripples on the pond, as a picture of the water's tilt that every part of the water
 * shader reads, so mirror image, sparkle and the bent view of the floor all move as one surface.
 *
 * A sum of many ripples of different length and direction. Each travels at the speed water gives
 * it (gravity for the long ones, surface tension for the short ones), so they run through each
 * other and never repeat. Drawn once per frame on a grid of its own, far coarser than the screen.
 *
 * Texture: R, G = tilt of the normal along world X and Z; B, A = the tilt of the finest facets,
 * which only the sun's sparkle sees.
 */
export class WaterWaves {
  public readonly target: THREE.WebGLRenderTarget;
  /** Current RMS slope of macro ripples and fine facets (used to normalize wave-driven caustics). */
  public rippleSlope: number = WV.calmSlope;
  public facetSlope: number = WV.facets.calmSlope;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly waves: Wave[] = [];
  private readonly gustOffset = new THREE.Vector2();
  private readonly bend = new THREE.Vector2();
  private readonly phase = WaterWaves.vectors();
  private readonly tiltX = WaterWaves.vectors();
  private readonly tiltZ = WaterWaves.vectors();
  private readonly rippleNorm: number;
  private readonly facetNorm: number;

  constructor(spanX: number, spanZ: number, encoded: boolean, noiseTexture: THREE.Texture) {
    const [w, h] = WaterWaves.gridFor(spanX, spanZ);
    this.target = new THREE.WebGLRenderTarget(w, h, {
      type: encoded ? THREE.UnsignedByteType : THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const rng = createRng(7207);
    const kx = WaterWaves.vectors();
    const kz = WaterWaves.vectors();
    const ruffled = WaterWaves.vectors();
    for (let i = 0; i < GROUPS * 4; i++) {
      const fine = i >= RIPPLES * 4;
      const [longest, shortest] = fine ? WV.facets.length : [WV.longest, WV.shortest];
      const n = (fine ? GROUPS - RIPPLES : RIPPLES) * 4;
      // Lengths from long to short, evenly over the octaves.
      const t = ((fine ? i - RIPPLES * 4 : i) + rng() * 0.9) / n;
      // Ripples run all round the compass, the longest turned off the screen's axes: along both they
      // would bend the mirror image into boxes. Facets keep near the diagonals (see the config).
      const stray = rng() - 0.5;
      const angle = fine ? (i + 0.5) * (Math.PI / 2) + stray * WV.facets.stray : 0.62 + i * 2.39996 + stray * 1.3;
      const k = (Math.PI * 2) / (longest * (shortest / longest) ** t);
      const kMetres = k / WV.metresPerUnit;
      this.waves.push({
        dirX: Math.cos(angle),
        dirZ: Math.sin(angle),
        omega: Math.sqrt(9.81 * kMetres + 7.3e-5 * kMetres ** 3) * WV.pace,
        weight: fine ? 1 : 1 - 0.72 * t,
        windShare: fine ? 1 : THREE.MathUtils.lerp(0.55, 1.35, t),
        phase: rng() * Math.PI * 2,
      });
      const g = i >> 2;
      kx[g].setComponent(i & 3, Math.cos(angle) * k);
      kz[g].setComponent(i & 3, Math.sin(angle) * k);
      ruffled[g].setComponent(i & 3, THREE.MathUtils.smoothstep(t, 0.15, 0.6));
    }
    // So that the tilts of each kind add up to 1 (root mean square).
    const norm = (from: number, to: number): number =>
      1 / Math.sqrt(this.waves.slice(from, to).reduce((sum, w) => sum + w.weight * w.weight * 0.5, 0));
    this.rippleNorm = norm(0, RIPPLES * 4);
    this.facetNorm = norm(RIPPLES * 4, GROUPS * 4);

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        uKx: { value: kx },
        uKz: { value: kz },
        uPhase: { value: this.phase },
        uTiltX: { value: this.tiltX },
        uTiltZ: { value: this.tiltZ },
        uRuffled: { value: ruffled },
        uSpan: { value: new THREE.Vector2(spanX, spanZ) },
        uGustOffset: { value: this.gustOffset },
        uBend: { value: this.bend },
        uEncoded: { value: encoded ? 1 : 0 },
        uNoiseTex: { value: noiseTexture },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  public resize(spanX: number, spanZ: number): void {
    const [w, h] = WaterWaves.gridFor(spanX, spanZ);
    this.target.setSize(w, h);
    (this.material.uniforms.uSpan.value as THREE.Vector2).set(spanX, spanZ);
  }

  /** Lets the ripples run on. They grow with the wind and run mostly with it. */
  public update(dt: number, windStrength: number, windDirX: number, windDirZ: number): void {
    this.rippleSlope = WV.calmSlope + WV.windSlope * windStrength;
    this.facetSlope = WV.facets.calmSlope + WV.facets.windSlope * windStrength;
    const ripples = this.rippleSlope * this.rippleNorm;
    const facets = this.facetSlope * this.facetNorm;
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i];
      w.phase = (w.phase - w.omega * dt) % (Math.PI * 2);
      const along = w.dirX * windDirX + w.dirZ * windDirZ;
      const spread = 0.62 + 0.38 * along;
      const size = (i < RIPPLES * 4 ? ripples : facets) * w.weight * spread * THREE.MathUtils.lerp(1, w.windShare, windStrength) * 1.45;
      const g = i >> 2;
      this.phase[g].setComponent(i & 3, w.phase);
      this.tiltX[g].setComponent(i & 3, w.dirX * size);
      this.tiltZ[g].setComponent(i & 3, w.dirZ * size);
    }
    this.bend.x = (this.bend.x + WV.facets.bendPace[0] * dt) % (Math.PI * 2);
    this.bend.y = (this.bend.y + WV.facets.bendPace[1] * dt) % (Math.PI * 2);
    const drift = (WV.gustSpeed[0] + (WV.gustSpeed[1] - WV.gustSpeed[0]) * windStrength) * WV.gustScale * dt;
    this.gustOffset.x = (((this.gustOffset.x + windDirX * drift) % 1) + 1) % 1;
    this.gustOffset.y = (((this.gustOffset.y + windDirZ * drift) % 1) + 1) % 1;
  }

  public render(renderer: THREE.WebGLRenderer): void {
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(null);
  }

  public dispose(): void {
    this.target.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
  }

  private static vectors(): THREE.Vector4[] {
    return Array.from({ length: GROUPS }, () => new THREE.Vector4());
  }

  /** Square texels, fine enough for the shortest ripple, within a fixed number of them. */
  private static gridFor(spanX: number, spanZ: number): [number, number] {
    const perUnit = Math.min(WV.texelsPerUnit, Math.sqrt(WV.maxTexels / (spanX * spanZ)));
    return [Math.max(8, Math.round(spanX * perUnit)), Math.max(8, Math.round(spanZ * perUnit))];
  }
}
