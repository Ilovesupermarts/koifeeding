import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';
import { KOI_BODY_SPINE_END, koiBodyHalfWidth } from './KoiGeometry';

const NODES = POND_CONFIG.koi.spineSegments;
const MOST = POND_CONFIG.koi.maxCount;
const CFG = POND_CONFIG.koi.shadow;

/** The koi whose shadow it is: its drawn joints and size. */
interface ShadowCaster {
  readonly renderSpine: readonly THREE.Vector3[];
  readonly scale: number;
}

const VERTEX = /* glsl */ `
  attribute vec4 aBox;  // middle (x, z) and direction of the patch
  attribute vec2 aHalf; // half its length and width
  uniform float uBedY;
  varying vec2 vAt;
  flat varying int vFirst;
  void main() {
    vec2 at = aBox.xy + aBox.zw * (position.x * aHalf.x) + vec2(-aBox.w, aBox.z) * (position.y * aHalf.y);
    // Lie on the gently rolling floor (same as bedUndulation() in PondHabitat.ts), never under it.
    float bedY = uBedY + 0.085
      + sin(at.x * 0.48) * cos(at.y * 0.42) * 0.14 + sin(at.x * 1.1 + at.y * 0.9) * 0.04;
    vAt = at;
    vFirst = gl_InstanceID * ${NODES};
    gl_Position = projectionMatrix * viewMatrix * vec4(at.x, bedY, at.y, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec4 uJoints[${NODES * MOST}]; // on the floor (x, z), half width, penumbra
  uniform float uShadowStrength;         // direct sun left by clouds and dusk (0..1)
  varying vec2 vAt;
  flat varying int vFirst;

  // Share of the penumbra's disc on the near side of an edge at distance t (-1..1).
  float share(float t) { return smoothstep(-1.0, 1.0, t); }

  void main() {
    float dark = 0.0;
    vec4 a = uJoints[vFirst];
    for (int i = 1; i < ${NODES}; i++) {
      vec4 b = uJoints[vFirst + i];
      vec2 along = b.xy - a.xy;
      float t = clamp(dot(vAt - a.xy, along) / max(dot(along, along), 1e-6), 0.0, 1.0);
      float d = distance(vAt, a.xy + along * t);
      vec2 body = mix(a.zw, b.zw, t);
      dark = max(dark, share((d + body.x) / body.y) - share((d - body.x) / body.y));
      a = b;
    }
    float alpha = dark * ${CFG.opacity.toFixed(3)} * uShadowStrength;
    if (alpha < 0.004) discard;
    // Near black in linear light: the old slate tone was as bright as the floor it should darken.
    gl_FragColor = vec4(0.0006, 0.0020, 0.0022, alpha);
  }
`;

/**
 * Shadows of all koi on the pond floor, in one draw call and as soft as the other animals'
 * (`FaunaShadows`). Each is worked out per pixel from the distance to the koi's body line, blurred
 * by a penumbra that widens with its height over the floor: no outline, and no folds in a bend.
 */
export class KoiShadows {
  public readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  /** Half width of the outline at each joint (koi of scale 1). */
  private readonly widths = Float32Array.from({ length: NODES }, (_, i) => outlineAt(i / (NODES - 1)));
  private readonly joints = new Float32Array(NODES * MOST * 4);
  private readonly box: THREE.InstancedBufferAttribute;
  private readonly half: THREE.InstancedBufferAttribute;

  /** `sunOffset`: direction and length of the shadows, read live. */
  constructor(private readonly sunOffset: THREE.Vector2) {
    const geo = new THREE.InstancedBufferGeometry();
    const patch = new THREE.PlaneGeometry(2, 2, 6, 3);
    geo.setIndex(patch.index);
    geo.setAttribute('position', patch.attributes.position);
    patch.dispose();
    this.box = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.half = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 2), 2).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aBox', this.box);
    geo.setAttribute('aHalf', this.half);
    geo.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        uJoints: { value: this.joints },
        uBedY: { value: -POND_CONFIG.bedDepth },
        uShadowStrength: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
      // Falls over stones and plants as well as the floor (the koi themselves are drawn later).
      depthTest: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }

  /** Direct sun left by clouds and dusk (0..1). */
  public setStrength(target: number, lerpFactor: number): void {
    const { uShadowStrength } = this.mesh.material.uniforms;
    uShadowStrength.value = THREE.MathUtils.lerp(uShadowStrength.value as number, target, lerpFactor);
  }

  /** After the koi have moved: the first `count` of them cast a shadow. */
  public update(koi: readonly ShadowCaster[], count: number, bounds: PondBounds): void {
    const { joints, widths, sunOffset } = this;
    const bedY = -bounds.bedDepth;
    for (let k = 0; k < count; k++) {
      const { renderSpine, scale } = koi[k];
      const first = k * NODES * 4;
      for (let i = 0; i < NODES; i++) {
        const p = renderSpine[i];
        const height = Math.max(0.08, p.y - bedY);
        // The floor lies further from the viewer than the fish, which would pull shadows toward the
        // middle of the view and hide them behind fish near the edges. Following the line of sight
        // most of the way keeps every shadow on the side away from the sun.
        const sightline = (bounds.cameraY - bedY) / Math.max(bounds.cameraY - p.y, 0.1);
        const follow = 1 + (sightline - 1) * 0.85;
        const at = first + i * 4;
        joints[at] = p.x * follow + sunOffset.x * height * 0.46;
        joints[at + 1] = bounds.cameraZ + (p.z - bounds.cameraZ) * follow + sunOffset.y * height * 0.46;
        joints[at + 2] = widths[i] * scale * follow;
        joints[at + 3] = CFG.blur + height * CFG.blurPerHeight;
      }
      this.frame(k, first);
    }
    this.mesh.geometry.instanceCount = count;
    this.box.needsUpdate = true;
    this.half.needsUpdate = true;
  }

  /** Fits the patch round one shadow, along the line from snout to tail. */
  private frame(k: number, first: number): void {
    const { joints } = this;
    const last = first + (NODES - 1) * 4;
    let dx = joints[last] - joints[first];
    let dz = joints[last + 1] - joints[first + 1];
    const length = Math.hypot(dx, dz);
    dx = length > 1e-4 ? dx / length : 1;
    dz = length > 1e-4 ? dz / length : 0;
    let a0 = Infinity;
    let a1 = -Infinity;
    let c0 = Infinity;
    let c1 = -Infinity;
    for (let at = first; at <= last; at += 4) {
      const reach = joints[at + 2] + joints[at + 3];
      const along = joints[at] * dx + joints[at + 1] * dz;
      const across = joints[at + 1] * dx - joints[at] * dz;
      a0 = Math.min(a0, along - reach);
      a1 = Math.max(a1, along + reach);
      c0 = Math.min(c0, across - reach);
      c1 = Math.max(c1, across + reach);
    }
    const a = (a0 + a1) / 2;
    const c = (c0 + c1) / 2;
    this.box.setXYZW(k, a * dx - c * dz, a * dz + c * dx, dx, dz);
    this.half.setXY(k, (a1 - a0) / 2, (c1 - c0) / 2);
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** Half width of body and fins at `s` (0 snout .. 1 tail tip), evened out over a joint's length. */
function outlineAt(s: number): number {
  const half = 0.5 / (NODES - 1);
  let sum = 0;
  for (let i = -3; i <= 3; i++) sum += halfWidth(THREE.MathUtils.clamp(s + (i / 3) * half, 0, 1));
  return sum / 7;
}

function halfWidth(s: number): number {
  const body =
    s <= KOI_BODY_SPINE_END
      ? koiBodyHalfWidth(s / KOI_BODY_SPINE_END)
      : // The tail fin fans out, but lets more and more light through toward its tips.
        THREE.MathUtils.lerp(0.055, 0.07, (s - KOI_BODY_SPINE_END) / (1 - KOI_BODY_SPINE_END));
  const pectoral = Math.exp(-(((s - 0.25) / 0.055) ** 2)) * 0.15;
  const pelvic = Math.exp(-(((s - 0.41) / 0.04) ** 2)) * 0.05;
  return Math.max(0.02, body + pectoral + pelvic);
}
