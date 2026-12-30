import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { pondXZFromNorm } from '../utils/pondFrustum';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';
import { SHADOW_SHAPE, type FaunaShadows } from './FaunaShadows';
import { approach, randomIn, steerClear, turnBetween, viewInset, type FaunaWorld, type Steer } from './faunaWorld';
import { Perches } from './perches';

const CFG = POND_CONFIG.fauna.striders;
/** Height of the body over the water. */
const HEIGHT = 0.014;

const VERTEX = /* glsl */ `
  attribute vec3 aLeg;    // leg (0 body, 1 rowing, 2 trailing, 3 front), how far out along it, side
  attribute float aStroke;
  varying vec3 vWorldPos;
  varying float vShade;
  void main() {
    vec3 p = position;
    // The long middle legs row: swept back in a stroke, then brought forward again.
    float row = aLeg.x == 1.0 ? aStroke * 0.95 : aLeg.x == 2.0 ? aStroke * 0.16 : 0.0;
    float a = row * aLeg.z;
    vec2 hip = vec2(aLeg.z * 0.035, aLeg.x == 2.0 ? -0.03 : 0.05);
    vec2 d = p.xz - hip;
    p.xz = hip + vec2(d.x * cos(a) + d.y * sin(a), d.y * cos(a) - d.x * sin(a));
    vec4 world = instanceMatrix * vec4(p, 1.0);
    vWorldPos = world.xyz;
    vShade = aLeg.x == 0.0 ? 0.0 : 0.35 + 0.65 * aLeg.y;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  ${FAUNA_LIGHT_GLSL}
  varying vec3 vWorldPos;
  varying float vShade;
  void main() {
    vec3 albedo = mix(vec3(0.045, 0.034, 0.024), vec3(0.020, 0.016, 0.012), vShade);
    gl_FragColor = vec4(dryLight(albedo, vWorldPos, vec3(0.0, 1.0, 0.0), 1.0, 0.0), 1.0 - 0.25 * vShade);
  }
`;

interface Strider {
  readonly size: number;
  readonly pos: THREE.Vector3;
  velX: number;
  velZ: number;
  yaw: number;
  yawGoal: number;
  strokeIn: number;
  /** Seconds since its last stroke. */
  since: number;
  /** Which stretch of water it keeps to. */
  readonly home: number;
}

/**
 * Pond skaters (amenbo): they stand on the water's skin in loose groups, row off in jerks and glide
 * to a halt, each stroke leaving the faintest ring. The dents under their feet throw round shadows
 * on the floor. Rain drives them off to the banks until the water is calm again.
 */
export class WaterStriders {
  public readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly striders: Strider[] = [];
  private readonly stroke: THREE.InstancedBufferAttribute;
  private readonly homes = [new THREE.Vector2(), new THREE.Vector2()];
  private readonly steer: Steer = { x: 0, z: 0 };
  private readonly spot = { x: 0, z: 0 };
  private readonly matrix = new THREE.Matrix4();
  private moveIn = 0;
  private version = -1;

  constructor(shading: UnderwaterShadingUniforms, light: FaunaLight) {
    const count = Math.max(...CFG.count);
    const geo = WaterStriders.createGeometry();
    this.stroke = new THREE.InstancedBufferAttribute(new Float32Array(count), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aStroke', this.stroke);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: faunaUniforms(shading, light),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.material, count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    // On the water, under pads and leaves.
    this.mesh.renderOrder = 11.5;
    for (let i = 0; i < count; i++) {
      this.striders.push({
        size: THREE.MathUtils.lerp(CFG.size[0], CFG.size[1], (i * 0.618) % 1),
        pos: new THREE.Vector3(),
        velX: 0,
        velZ: 0,
        yaw: Math.random() * Math.PI * 2,
        yawGoal: 0,
        strokeIn: Math.random() * 3,
        since: 9,
        home: i % 2,
      });
    }
  }

  /** Winter: there are none. `update()` puts them on the water again. */
  public sleep(): void {
    this.mesh.count = 0;
    this.version = -1;
  }

  private settle(world: FaunaWorld): void {
    this.version = world.habitat.version;
    this.homes.forEach((_, k) => this.moveHome(world, k));
    const dry = world.rain < CFG.rainMax;
    for (const strider of this.striders) {
      const home = this.homes[strider.home];
      strider.velX = strider.velZ = 0;
      strider.pos.set(home.x, HEIGHT, home.y);
      for (let tries = 0; tries < 12 && dry; tries++) {
        const x = home.x + (Math.random() - 0.5) * 1.6;
        const z = home.y + (Math.random() - 0.5) * 1.6;
        if (!Perches.isOpenWater(world, x, z, 0.12)) continue;
        strider.pos.set(x, HEIGHT, z);
        break;
      }
      // In the rain they are already under the banks, out of view.
      if (!dry) strider.pos.x = Math.sign(home.x || 1) * (world.bounds.topHalfWidth + 0.6);
    }
  }

  /** Another calm stretch of open water for a group. */
  private moveHome(world: FaunaWorld, k: number): void {
    for (let tries = 0; tries < 24; tries++) {
      pondXZFromNorm(world.bounds, (Math.random() * 2 - 1) * 0.75, (Math.random() * 2 - 1) * 0.8, this.spot);
      if (!Perches.isOpenWater(world, this.spot.x, this.spot.z, 0.45)) continue;
      const other = this.homes[1 - k];
      if (tries < 16 && Math.hypot(other.x - this.spot.x, other.y - this.spot.z) < 1.8) continue;
      const { fountain } = world;
      if (fountain && Math.hypot(fountain.impactX - this.spot.x, fountain.impactZ - this.spot.z) < 1.5) continue;
      break;
    }
    this.homes[k].set(this.spot.x, this.spot.z);
  }

  /** The water trembles: away from there in a few quick strokes. */
  public startle(x: number, z: number, reach: number): void {
    for (const strider of this.striders) {
      const dx = strider.pos.x - x;
      const dz = strider.pos.z - z;
      if (Math.hypot(dx, dz) > reach + 0.5) continue;
      strider.yawGoal = Math.atan2(dx, dz) + (Math.random() - 0.5) * 0.8;
      strider.strokeIn = Math.random() * 0.12;
    }
  }

  public update(dt: number, world: FaunaWorld, shadows: FaunaShadows): void {
    if (this.version !== world.habitat.version) this.settle(world);
    const wide = world.bounds.halfWidth > world.bounds.halfHeight ? 1 : 0;
    const count = CFG.count[wide];
    this.moveIn -= dt;
    if (this.moveIn < 0) {
      this.moveIn = 18 + Math.random() * 40;
      this.moveHome(world, Math.random() < 0.5 ? 0 : 1);
    }
    const wet = world.rain >= CFG.rainMax;
    let shown = 0;
    for (let i = 0; i < count; i++) {
      const strider = this.striders[i];
      this.move(dt, world, strider, wet);
      const { pos, size, yaw } = strider;
      if (viewInset(world.bounds, pos.x, pos.z) < -0.4) continue;
      this.matrix.makeRotationY(yaw).scale(SCALE.setScalar(size)).setPosition(pos);
      this.mesh.setMatrixAt(shown, this.matrix);
      const t = strider.since;
      // Swept back within a twentieth of a second, forward again at leisure.
      this.stroke.setX(shown, t < 0.06 ? t / 0.06 : Math.exp(-(t - 0.06) * 5));
      shadows.addFloor(world, pos.x, 0, pos.z, yaw, size * 1.5, size * 1.5, 0.62, SHADOW_SHAPE.strider);
      shown++;
    }
    this.mesh.visible = shown > 0 || this.mesh.count > 0;
    this.mesh.count = shown;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.stroke.needsUpdate = true;
  }

  private move(dt: number, world: FaunaWorld, strider: Strider, wet: boolean): void {
    const { pos } = strider;
    const inset = viewInset(world.bounds, pos.x, pos.z);
    const hidden = wet && inset < -0.4;
    strider.since += dt;
    strider.strokeIn -= dt;
    const drag = Math.exp(-CFG.drag * dt);
    strider.velX *= drag;
    strider.velZ *= drag;
    if (hidden) return;
    const out = this.steer;
    out.x = 0;
    out.z = 0;

    // Off pads, stones, koi at the surface and each other.
    for (const pad of world.foliage.pads) {
      const dx = pos.x - pad.x;
      const dz = pos.z - pad.z;
      const reach = pad.radius + strider.size * 0.75;
      const dist = Math.hypot(dx, dz) || 1e-3;
      if (dist > reach) continue;
      const push = (1 - dist / reach) * 6;
      out.x += (dx / dist) * push;
      out.z += (dz / dist) * push;
    }
    for (const koi of world.koi) {
      if (koi.w <= 0 || koi.y < -0.4) continue;
      const dx = pos.x - koi.x;
      const dz = pos.z - koi.z;
      const dist = Math.hypot(dx, dz) || 1e-3;
      if (dist > 0.6) continue;
      out.x += (dx / dist) * 2;
      out.z += (dz / dist) * 2;
    }
    for (const other of this.striders) {
      if (other === strider) continue;
      const dx = pos.x - other.pos.x;
      const dz = pos.z - other.pos.z;
      const dist = Math.hypot(dx, dz) || 1e-3;
      if (dist > 0.3) continue;
      out.x += (dx / dist) * (1 - dist / 0.3) * 1.5;
      out.z += (dz / dist) * (1 - dist / 0.3) * 1.5;
    }
    if (wet) {
      // Out to the nearest side, under the bank.
      out.x += Math.sign(pos.x || 1) * 2.4;
    } else {
      steerClear(world, pos.x, 0, pos.z, Math.sin(strider.yaw), Math.cos(strider.yaw), 0.2, out);
    }
    const urge = Math.hypot(out.x, out.z);
    if (urge > 0.6) {
      strider.yawGoal = Math.atan2(out.x, out.z);
      strider.strokeIn = Math.min(strider.strokeIn, 0.22);
    }
    strider.yaw += turnBetween(strider.yaw, strider.yawGoal) * Math.min(1, dt * 9);
    // Pressed against something it is eased off, stroke or not.
    if (urge > 0.6 && !wet) {
      strider.velX = approach(strider.velX, (out.x / urge) * 0.25, 5, dt);
      strider.velZ = approach(strider.velZ, (out.z / urge) * 0.25, 5, dt);
    }

    if (strider.strokeIn <= 0 && Math.abs(turnBetween(strider.yaw, strider.yawGoal)) < 0.6) {
      const speed = CFG.strokeSpeed * (0.6 + Math.random() * 0.8);
      strider.velX += Math.sin(strider.yaw) * speed;
      strider.velZ += Math.cos(strider.yaw) * speed;
      strider.since = 0;
      strider.strokeIn = randomIn(CFG.strokeEvery) * (1 + world.night * 1.5) * (Math.random() < 0.3 ? 0.35 : 1);
      if (inset > 0) world.events.onSplash(pos.x, pos.z, CFG.strokeSplash, 0, true);
      // Where next: about its own stretch of water, now and then face about.
      const home = this.homes[strider.home];
      const hx = home.x - pos.x;
      const hz = home.y - pos.z;
      const far = Math.hypot(hx, hz);
      strider.yawGoal = far > 0.9 ? Math.atan2(hx, hz) + (Math.random() - 0.5) * 0.9 : strider.yaw + (Math.random() - 0.5) * 2.4;
    }
    pos.x += strider.velX * dt;
    pos.z += strider.velZ * dt;
  }

  public dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }

  /** Slim body and six thread-thin legs, spanning 1. */
  private static createGeometry(): THREE.BufferGeometry {
    const positions: number[] = [];
    const legs: number[] = [];
    const indices: number[] = [];
    const vertex = (x: number, z: number, leg: number, out: number, side: number): number => {
      positions.push(x, 0, z);
      legs.push(leg, out, side);
      return positions.length / 3 - 1;
    };
    const outline = [[0, 0.24], [0.028, 0.2], [0.036, 0.08], [0.036, -0.06], [0.022, -0.2], [0, -0.27]] as const;
    const middle = vertex(0, 0, 0, 0, 1);
    const rim = [...outline, ...outline.slice(1, -1).reverse().map(([x, z]) => [-x, z] as const)].map(([x, z]) => vertex(x, z, 0, 0, 1));
    rim.forEach((v, i) => indices.push(middle, v, rim[(i + 1) % rim.length]));
    // Each leg: joints from the hip out to the foot.
    const joints: ReadonlyArray<readonly [number, ReadonlyArray<readonly [number, number]>]> = [
      [1, [[0.035, 0.05], [0.24, 0.13], [0.47, 0.2]]],
      [2, [[0.035, -0.03], [0.2, -0.2], [0.41, -0.44]]],
      [3, [[0.025, 0.16], [0.09, 0.27], [0.13, 0.36]]],
    ];
    for (const [leg, path] of joints) {
      for (const side of [-1, 1]) {
        let last: [number, number] | null = null;
        path.forEach(([x, z], i) => {
          const [px, pz] = path[Math.max(0, i - 1)];
          const [nx, nz] = path[Math.min(path.length - 1, i + 1)];
          const length = Math.hypot(nx - px, nz - pz);
          const half = 0.017 * (1 - i * 0.22);
          const ox = (-(nz - pz) / length) * half;
          const oz = ((nx - px) / length) * half;
          const out = i / (path.length - 1);
          const a = vertex(side * (x + ox), z + oz, leg, out, side);
          const b = vertex(side * (x - ox), z - oz, leg, out, side);
          if (last) indices.push(last[0], last[1], a, last[1], b, a);
          last = [a, b];
        });
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aLeg', new THREE.Float32BufferAttribute(legs, 3));
    geo.setIndex(indices);
    return geo;
  }
}

const SCALE = new THREE.Vector3();
