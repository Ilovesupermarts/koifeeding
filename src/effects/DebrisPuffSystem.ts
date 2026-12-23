import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterCurrent, WaterFlow } from '../pond/UnderwaterCurrent';
import type { AtmosphereState, ForageKind, MoodPreset } from '../types/pond';

const PUFF_VERTEX = /* glsl */ `
  attribute vec4 aPuff; // alpha, kind (0 silt cloud, 1 algae bit), seed, unused
  varying vec2 vUv;
  varying vec4 vPuff;
  varying float vDepth;
  void main() {
    vUv = uv * 2.0 - 1.0;
    vPuff = aPuff;
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vDepth = max(0.0, -worldPos.y);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const PUFF_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec3 uLight;
  uniform vec3 uVeil;
  uniform sampler2D uNoiseTex;
  varying vec2 vUv;
  varying vec4 vPuff;
  varying float vDepth;
  void main() {
    float r = length(vUv);
    if (r > 1.0) discard;
    float isBit = step(0.5, vPuff.y);
    vec4 n = texture2D(uNoiseTex, vUv * 0.18 + vPuff.z * 3.7);
    // Silt: a soft billowing cloud; algae: a ragged little fleck.
    float cloud = (1.0 - smoothstep(0.25, 1.0, r + (n.r - 0.5) * 0.6)) * (0.55 + 0.45 * n.g);
    float fleck = 1.0 - smoothstep(0.45, 0.8, r + (n.b - 0.5) * 0.7);
    float a = mix(cloud, fleck, isBit) * vPuff.x;
    if (a < 0.01) discard;
    vec3 albedo = mix(vec3(0.36, 0.32, 0.24), vec3(0.13, 0.19, 0.06), isBit);
    vec3 col = mix(albedo * uLight, uVeil, clamp(vDepth * 0.2, 0.0, 0.45));
    gl_FragColor = vec4(col, a);
  }
`;

interface Puff {
  active: boolean;
  kind: number;
  age: number;
  life: number;
  size: number;
  grow: number;
  alpha: number;
  seed: number;
  readonly pos: THREE.Vector3;
  readonly vel: THREE.Vector3;
}

/**
 * Pooled clouds of stirred-up silt and torn algae flecks from foraging koi (`InstancedMesh` of
 * flat soft sprites facing the overhead camera, underwater pass). Silt billows out, spreads and
 * slowly settles; algae bits drift and sink.
 */
export class DebrisPuffSystem {
  public readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly puffs: Puff[] = [];
  private readonly puffAttr: THREE.InstancedBufferAttribute;
  private readonly dummy = new THREE.Object3D();
  private next = 0;
  private readonly tmpColor = new THREE.Color();
  private readonly flow: WaterFlow = { velocity: new THREE.Vector3(), shear: 0 };

  constructor(noiseTexture: THREE.Texture) {
    const count = POND_CONFIG.habitat.puffParticles;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    this.puffAttr = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    this.puffAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPuff', this.puffAttr);
    this.material = new THREE.ShaderMaterial({
      vertexShader: PUFF_VERTEX,
      fragmentShader: PUFF_FRAGMENT,
      uniforms: {
        uLight: { value: new THREE.Vector3(1, 1, 1) },
        uVeil: { value: new THREE.Color(0x1d4a48) },
        uNoiseTex: { value: noiseTexture },
      },
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.material, count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 15;
    this.mesh.count = 0;
    for (let i = 0; i < count; i++) {
      this.puffs.push({
        active: false,
        kind: 0,
        age: 0,
        life: 1,
        size: 0.1,
        grow: 0,
        alpha: 0,
        seed: Math.random(),
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
      });
    }
  }

  /** A foraging koi stirs the bottom (silt cloud) or tears at moss / plants (algae flecks). */
  public spawn(kind: ForageKind, x: number, y: number, z: number, strength: number): void {
    const life = POND_CONFIG.habitat.puffLife;
    if (kind === 'silt') {
      const n = 3 + Math.round(strength * 2);
      for (let i = 0; i < n; i++) {
        const p = this.take();
        const a = Math.random() * Math.PI * 2;
        const s = 0.06 + Math.random() * 0.1;
        p.kind = 0;
        p.pos.set(x + Math.cos(a) * 0.04, y + Math.random() * 0.04, z + Math.sin(a) * 0.04);
        p.vel.set(Math.cos(a) * s, 0.05 + Math.random() * 0.06, Math.sin(a) * s);
        p.life = life * (0.8 + Math.random() * 0.6);
        p.size = 0.09 + Math.random() * 0.06;
        p.grow = 0.22 + Math.random() * 0.16;
        p.alpha = (0.42 + Math.random() * 0.2) * Math.min(1, strength);
      }
    } else {
      const n = kind === 'moss' ? 3 : 2;
      for (let i = 0; i < n; i++) {
        const p = this.take();
        const a = Math.random() * Math.PI * 2;
        const s = 0.03 + Math.random() * 0.06;
        p.kind = 1;
        p.pos.set(x, y + 0.02, z);
        p.vel.set(Math.cos(a) * s, 0.02 + Math.random() * 0.05, Math.sin(a) * s);
        p.life = life * (0.6 + Math.random() * 0.5);
        p.size = 0.018 + Math.random() * 0.018;
        p.grow = 0;
        p.alpha = 0.85;
      }
    }
  }

  public applyMood(mood: MoodPreset): void {
    const atm = 'nightFactor' in mood ? (mood as AtmosphereState) : null;
    const night = atm ? atm.nightFactor : 0;
    const lamp = atm ? Math.min(1, atm.underwaterLightIntensity) * 0.25 : 0;
    const tint = this.tmpColor.setHex(mood.waterShallowColor);
    const day = (1 - night * 0.85) * 0.75;
    (this.material.uniforms.uLight.value as THREE.Vector3).set(
      day + tint.r * 1.5 + lamp,
      day + tint.g * 1.5 + lamp,
      day + tint.b * 1.5 + lamp,
    );
    (this.material.uniforms.uVeil.value as THREE.Color).setHex(mood.waterDeepColor);
  }

  /** `current` carries the clouds along. */
  public update(dt: number, current: UnderwaterCurrent): void {
    let visible = 0;
    for (const p of this.puffs) {
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }
      const drag = Math.exp(-(p.kind === 0 ? 1.6 : 2.4) * dt);
      p.vel.multiplyScalar(drag);
      p.vel.y -= (p.kind === 0 ? 0.012 : 0.03) * dt;
      p.pos.addScaledVector(p.vel, dt);
      if (current.isRunning) {
        current.sample(p.pos.x, p.pos.z, 0.15, this.flow);
        p.pos.addScaledVector(this.flow.velocity, 0.7 * dt);
      }
      const t = p.age / p.life;
      const size = p.size + p.grow * Math.sqrt(t);
      const alpha = p.alpha * Math.min(1, t * 6) * (1 - t) * (1 - t);
      this.dummy.position.copy(p.pos);
      this.dummy.rotation.set(0, p.seed * 6.28 + t * 0.6, 0);
      this.dummy.scale.set(size, 1, size);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(visible, this.dummy.matrix);
      this.puffAttr.setXYZW(visible, alpha, p.kind, p.seed, 0);
      visible++;
    }
    this.mesh.count = visible;
    if (visible > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.puffAttr.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }

  private take(): Puff {
    let p = this.puffs[this.next];
    // Prefer a free slot; otherwise recycle the oldest in ring order.
    for (let i = 0; i < this.puffs.length; i++) {
      const c = this.puffs[(this.next + i) % this.puffs.length];
      if (!c.active) {
        p = c;
        this.next = (this.next + i + 1) % this.puffs.length;
        break;
      }
      if (i === this.puffs.length - 1) this.next = (this.next + 1) % this.puffs.length;
    }
    p.active = true;
    p.age = 0;
    p.seed = Math.random();
    return p;
  }
}
