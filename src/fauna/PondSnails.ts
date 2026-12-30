import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';
import { CreatureBuilder, type Ring } from './creatureMesh';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';
import { layOn, viewInset, type FaunaWorld } from './faunaWorld';
import { StoneSurface } from './StoneSurface';

const CFG = POND_CONFIG.fauna.snails;

const VERTEX = /* glsl */ `
  attribute vec4 aLook; // rgb, gloss
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vLocal;
  varying vec4 vLook;
  void main() {
    vec4 world = instanceMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    vNormal = mat3(instanceMatrix) * normal;
    vLocal = position;
    vLook = aLook;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  ${FAUNA_LIGHT_GLSL}
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vLocal;
  varying vec4 vLook;
  void main() {
    if (vWorldPos.y > 0.0) discard;
    vec3 N = normalize(vNormal);
    // Mud and algae on the shell.
    float film = texture2D(uNoiseTex, vLocal.xz * 0.6 + vWorldPos.xz * 0.05).r;
    vec3 albedo = mix(vLook.rgb, vec3(0.10, 0.14, 0.055), film * 0.45);
    gl_FragColor = vec4(sunkenLight(albedo, vWorldPos, N, 0.9, vLook.a), 1.0);
  }
`;

interface Snail {
  readonly size: number;
  readonly lane: number;
  readonly pos: THREE.Vector3;
  readonly normal: THREE.Vector3;
  surface: StoneSurface | null;
  yaw: number;
  /** Seconds it still has to turn away from an edge. */
  turning: number;
}

/** Pond snails (kawanina) that graze over the mossy feature stones, almost too slowly to see. */
export class PondSnails {
  public readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly snails: Snail[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private version = -1;

  constructor(shading: UnderwaterShadingUniforms, light: FaunaLight) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: faunaUniforms(shading, light),
    });
    this.mesh = new THREE.InstancedMesh(PondSnails.createGeometry(), this.material, CFG.count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    // With the stones and plants, before the floor.
    this.mesh.renderOrder = 4.5;
    for (let i = 0; i < CFG.count; i++) {
      this.snails.push({
        size: THREE.MathUtils.lerp(CFG.size[0], CFG.size[1], (i * 0.618) % 1),
        lane: 600 + i * 3,
        pos: new THREE.Vector3(),
        normal: new THREE.Vector3(0, 1, 0),
        surface: null,
        yaw: Math.random() * Math.PI * 2,
        turning: 0,
      });
    }
  }

  private settle(world: FaunaWorld): void {
    this.version = world.habitat.version;
    const stones = world.habitat.rocks
      .filter(({ rock }) => rock.kind !== 'shoreline' && rock.radius > 0.2 && rock.topY < -0.4 && viewInset(world.bounds, rock.x, rock.z) > 0.3)
      .sort((a, b) => b.rock.mossiness * b.rock.radius - a.rock.mossiness * a.rock.radius)
      .slice(0, 5)
      .map((stone) => new StoneSurface(stone));
    this.snails.forEach((snail, i) => {
      snail.surface = null;
      if (stones.length === 0) return;
      // Two or three together on the mossiest stones.
      const surface = stones[(i * i + i) % Math.min(stones.length, 5)];
      const { rock } = surface.stone;
      for (let tries = 0; tries < 30; tries++) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * rock.radius * 0.8;
        const x = rock.x + Math.cos(a) * r;
        const z = rock.z + Math.sin(a) * r;
        const y = surface.restOn(x, z, snail.size * 0.4, this.normal);
        if (y === -Infinity || this.normal.y < 0.5) continue;
        if (this.snails.some((other) => other !== snail && other.surface === surface && Math.hypot(other.pos.x - x, other.pos.z - z) < 0.14)) continue;
        snail.surface = surface;
        snail.pos.set(x, y, z);
        snail.normal.copy(this.normal);
        break;
      }
    });
  }

  public update(dt: number, world: FaunaWorld): void {
    if (this.version !== world.habitat.version) this.settle(world);
    let at = 0;
    for (const snail of this.snails) {
      const { surface, pos, normal, size } = snail;
      if (!surface) continue;
      const pace = CFG.speed * (world.winter > 0.5 ? CFG.winterPace : 1) * (0.55 + 0.6 * wander(world.time * 0.04, snail.lane));
      if (snail.turning > 0) {
        snail.turning -= dt;
        snail.yaw += dt * 0.5;
      } else {
        snail.yaw += wander(world.time * 0.03, snail.lane + 1) * 0.05 * dt;
        if (pace > 0) {
          const x = pos.x + Math.sin(snail.yaw) * pace * dt;
          const z = pos.z + Math.cos(snail.yaw) * pace * dt;
          const y = surface.restOn(x, z, size * 0.4, this.normal);
          if (y > -Infinity && this.normal.y > 0.45) {
            const ease = 1 - Math.exp(-dt * 3);
            pos.x = x;
            pos.z = z;
            pos.y += (y - pos.y) * ease;
            normal.lerp(this.normal, ease).normalize();
          } else snail.turning = 1.5 + Math.random() * 3;
        }
      }
      layOn(this.quaternion, normal, snail.yaw, 0);
      this.mesh.setMatrixAt(at++, this.matrix.compose(pos, this.quaternion, this.scale.setScalar(size)));
    }
    this.mesh.count = at;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }

  /** Length 1 with the foot out: a tall whorled shell dragged behind a dark head with two feelers. */
  private static createGeometry(): THREE.BufferGeometry {
    const flat = (): readonly [number, number] => [0, 0];
    const shell = new THREE.Color(0x8a7048);
    const foot = new THREE.Color(0x4a4636);
    const whorls: Ring[] = [];
    const turns = 5;
    for (let i = 0; i <= turns * 4; i++) {
      const s = i / (turns * 4);
      const radius = 0.2 * Math.pow(1 - s, 0.85) + 0.012;
      // Seams between the whorls.
      const groove = 1 - 0.17 * Math.pow(Math.abs(Math.cos(s * turns * Math.PI)), 6);
      whorls.push({ z: 0.24 - s * 0.72, w: radius * groove, top: radius * groove, y: 0.1 + radius * 0.45 - s * 0.06 });
    }
    const builder = new CreatureBuilder()
      .loft([{ z: 0.02, w: 0.04, top: 0.02, y: 0.02 }, { z: 0.2, w: 0.13, top: 0.05, y: 0.02 }, { z: 0.36, w: 0.1, top: 0.05, y: 0.03 }, { z: 0.48, w: 0.04, top: 0.03, y: 0.03 }], 8, { bone: 0, uv: flat, tint: foot, gloss: 0.7 })
      .loft(whorls, 10, { bone: 0, uv: flat, tint: shell, gloss: 0.6 });
    for (const side of [-1, 1]) {
      builder.fan([[side * 0.04, 0.05, 0.42], [side * 0.16, 0.05, 0.56], [side * 0.07, 0.05, 0.4]], { bone: 0, uv: flat, tint: foot });
    }
    const model = builder.build();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(model.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(model.normals, 3));
    geo.setAttribute('aLook', new THREE.BufferAttribute(model.tints, 4));
    geo.setIndex(model.indices.slice());
    return geo;
  }
}
