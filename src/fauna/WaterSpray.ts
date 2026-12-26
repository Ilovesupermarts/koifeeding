import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';
import type { PondFaunaEvents } from './faunaWorld';

const CFG = POND_CONFIG.fauna.birds.water;
const CAPACITY = 90;
const GRAVITY = 9.8;

/** A drop faces the viewer and is drawn out along its way over the picture's exposure. */
const VERTEX = /* glsl */ `
  attribute vec4 aDrop; // middle, radius
  attribute vec3 aWay;  // how far it flies while the picture is taken
  varying vec3 vWorldPos;
  varying vec2 vAt;
  varying float vThin;
  void main() {
    vec3 sight = normalize(aDrop.xyz - cameraPosition);
    vec3 way = aWay - sight * dot(aWay, sight);
    float run = length(way);
    vec3 along = run > 1e-5 ? way / run : normalize(cross(sight, vec3(1.0, 0.0, 0.0)));
    vec3 across = cross(sight, along);
    vAt = position.xy;
    vThin = aDrop.w / (aDrop.w + run * 0.5);
    vWorldPos = aDrop.xyz + along * position.y * (aDrop.w + run * 0.5) + across * position.x * aDrop.w;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  ${FAUNA_LIGHT_GLSL}
  varying vec3 vWorldPos;
  varying vec2 vAt;
  varying float vThin;
  void main() {
    float r = length(vAt);
    float body = 1.0 - smoothstep(0.72, 1.0, r);
    if (body < 0.01 || vWorldPos.y < 0.0) discard;
    // Clear water: the rim mirrors the bright sky, the middle lets the pond through, a glint on top.
    vec3 sky = dryLight(vec3(0.86, 0.92, 0.95), vWorldPos, vec3(0.0, 1.0, 0.0), 1.0, 0.0);
    float rim = smoothstep(0.25, 0.85, r);
    float glint = 1.0 - smoothstep(0.1, 0.34, length(vAt - vec2(-0.25, 0.3)));
    gl_FragColor = vec4(sky * (0.8 + 0.7 * glint), body * (0.3 + 0.4 * rim + 0.6 * glint * (1.0 - rim)) * mix(0.6, 1.0, vThin));
  }
`;

interface Drop {
  alive: boolean;
  readonly pos: THREE.Vector3;
  readonly vel: THREE.Vector3;
  radius: number;
}

/** Drops thrown up by bathing birds: they fly on, fall back and ring on the water (1 draw call, hidden without any). */
export class WaterSpray {
  public readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly drops: Drop[] = [];
  private readonly drop: THREE.InstancedBufferAttribute;
  private readonly way: THREE.InstancedBufferAttribute;
  private shown = false;
  private flying = 0;

  constructor(shading: UnderwaterShadingUniforms, light: FaunaLight) {
    for (let i = 0; i < CAPACITY; i++) this.drops.push({ alive: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), radius: 0 });
    this.drop = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.way = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    quad.setIndex([0, 1, 2, 2, 1, 3]);
    quad.setAttribute('aDrop', this.drop);
    quad.setAttribute('aWay', this.way);
    quad.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: faunaUniforms(shading, light),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(quad, material);
    this.mesh.frustumCulled = false;
  }

  /** Throws a drop up from `at` (give or take `spread`): `out` to all sides, `up`, and along with (vx, vz). Units/s. */
  public throwUp(at: Readonly<THREE.Vector3>, spread: number, out: number, up: number, vx: number, vz: number, size = 1): void {
    if (this.flying >= CAPACITY) return;
    const drop = this.drops.find((other) => !other.alive);
    if (!drop) return;
    this.flying++;
    const a = Math.random() * Math.PI * 2;
    const [sin, cos] = [Math.sin(a), Math.cos(a)];
    const r = spread * Math.sqrt(Math.random());
    const speed = out * (0.35 + 0.65 * Math.random());
    drop.alive = true;
    drop.pos.set(at.x + cos * r, Math.max(at.y, 0.01), at.z + sin * r);
    drop.vel.set(cos * speed + vx, up * (0.35 + 0.65 * Math.random()), sin * speed + vz);
    // Many small ones, few large ones.
    drop.radius = size * THREE.MathUtils.lerp(CFG.dropRadius[0], CFG.dropRadius[1], Math.random() ** 2.2);
  }

  public update(dt: number, events: PondFaunaEvents): void {
    const { drops, drop: spots, way, mesh } = this;
    let count = 0;
    if (this.flying > 0) {
      const { exposure } = POND_CONFIG.fauna.birds.stroke;
      for (const drop of drops) {
        if (!drop.alive) continue;
        const { pos, vel } = drop;
        vel.y -= GRAVITY * dt;
        pos.addScaledVector(vel, dt);
        if (pos.y <= 0) {
          drop.alive = false;
          this.flying--;
          if (Math.random() < CFG.dropRings) events.onSplash(pos.x, pos.z, CFG.dropSplash, 0, true);
          continue;
        }
        spots.setXYZW(count, pos.x, pos.y, pos.z, drop.radius);
        way.setXYZ(count, vel.x * exposure, vel.y * exposure, vel.z * exposure);
        count++;
      }
      spots.needsUpdate = way.needsUpdate = true;
    }
    mesh.geometry.instanceCount = count;
    // The first frame draws it even empty, so that its shader compiles at start-up.
    mesh.visible = count > 0 || !this.shown;
    this.shown = true;
  }

  public clear(): void {
    for (const drop of this.drops) drop.alive = false;
    this.flying = 0;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
