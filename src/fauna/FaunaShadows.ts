import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState } from '../types/pond';
import { createPaintedTexture } from '../utils/paintedTexture';
import type { FaunaWorld } from './faunaWorld';

/** Shapes in the shadow texture. */
export const SHADOW_SHAPE = { soft: 0, strider: 1 } as const;

const VERTEX = /* glsl */ `
  attribute vec2 aLook; // opacity, shape
  varying vec2 vUv;
  varying float vOpacity;
  void main() {
    vUv = vec2((uv.x + aLook.y) * 0.5, uv.y);
    vOpacity = aLook.x;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uShadow;
  varying vec2 vUv;
  varying float vOpacity;
  void main() {
    float a = texture2D(uShadow, vUv).a * vOpacity;
    if (a < 0.004) discard;
    // Near black in linear light, like the koi's shadows.
    gl_FragColor = vec4(0.0006, 0.0020, 0.0022, a);
  }
`;

/**
 * Soft shadows of the small animals, one draw call per layer: `floor` (underwater scene, laid out
 * like the koi's: away from the sun and along the line of sight) and `contact` (under a frog or
 * terrapin on a pad or stone). Refilled every frame: `begin()`, `add…()`, `end()`.
 */
export class FaunaShadows {
  public readonly floor: THREE.InstancedMesh;
  public readonly contact: THREE.InstancedMesh;
  private readonly texture: THREE.Texture;
  private readonly material: THREE.ShaderMaterial;
  private readonly matrix = new THREE.Matrix4();
  private readonly axisX = new THREE.Vector3();
  private readonly axisY = new THREE.Vector3();
  private readonly axisZ = new THREE.Vector3();
  private sunX = -0.35;
  private sunZ = 0.35;
  /** Strength of direct sun (0..1): sharp shadows on a clear day, hardly any at night. */
  private sun = 1;

  constructor(floorCapacity: number, contactCapacity: number) {
    this.texture = FaunaShadows.paint();
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uShadow: { value: this.texture } },
      transparent: true,
      depthWrite: false,
      // They fall over stones, plants and pads alike.
      depthTest: false,
    });
    this.floor = this.layer(floorCapacity, 2.1);
    this.contact = this.layer(contactCapacity, 15.2);
  }

  public applyAtmosphere(atm: AtmosphereState): void {
    const [slantX, slantZ] = POND_CONFIG.koi.shadowSlant;
    const [sx, sy, sz] = atm.sunDirection;
    const invY = 1 / Math.max(Math.abs(sy), 0.25);
    this.sunX = -sx * invY + slantX;
    this.sunZ = -sz * invY + slantZ;
    this.sun =
      THREE.MathUtils.clamp(atm.directLightStrength, 0.15, 1) * (1 - atm.cloudCover * 0.55) * (1 - atm.nightFactor * 0.65);
  }

  public begin(): void {
    this.floor.count = 0;
    this.contact.count = 0;
  }

  /** Shadow on the pond floor of something at (x, y, z), `length` along its heading by `width`. */
  public addFloor(
    world: FaunaWorld,
    x: number,
    y: number,
    z: number,
    yaw: number,
    length: number,
    width: number,
    opacity: number,
    shape: number = SHADOW_SHAPE.soft,
  ): void {
    const { bounds, habitat } = world;
    const bedY = -bounds.bedDepth;
    const height = Math.max(0.05, y - bedY);
    const follow = THREE.MathUtils.lerp(1, (bounds.cameraY - bedY) / Math.max(bounds.cameraY - y, 0.1), 0.85);
    const sx = x * follow + this.sunX * height * 0.46;
    const sz = bounds.cameraZ + (z - bounds.cameraZ) * follow + this.sunZ * height * 0.46;
    // Larger and paler the higher it swims.
    const blur = height * 0.045;
    this.matrix.makeScale((width + blur) * follow, 1, (length + blur) * follow);
    this.matrix.premultiply(ROTATION.makeRotationY(yaw));
    this.matrix.setPosition(sx, habitat.bedHeightAt(sx, sz) + 0.05, sz);
    this.push(this.floor, opacity * this.sun, shape);
  }

  /** Shade where something sits, or right under it while it is `height` above the surface. */
  public addContact(
    point: Readonly<THREE.Vector3>,
    normal: Readonly<THREE.Vector3>,
    yaw: number,
    length: number,
    width: number,
    height: number,
    opacity: number,
  ): void {
    this.axisY.copy(normal);
    this.axisZ.set(Math.sin(yaw), 0, Math.cos(yaw));
    this.axisX.crossVectors(this.axisY, this.axisZ).normalize();
    this.axisZ.crossVectors(this.axisX, this.axisY);
    this.matrix.makeBasis(this.axisX.multiplyScalar(width), this.axisY, this.axisZ.multiplyScalar(length));
    const lean = 0.035 * Math.min(1, this.sun) + height * 0.5;
    this.matrix.setPosition(point.x + this.sunX * lean, point.y + 0.012, point.z + this.sunZ * lean);
    this.push(this.contact, opacity * (0.55 + 0.45 * this.sun), SHADOW_SHAPE.soft);
  }

  public end(): void {
    for (const mesh of [this.floor, this.contact]) {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.geometry.attributes.aLook.needsUpdate = true;
    }
  }

  public dispose(): void {
    for (const mesh of [this.floor, this.contact]) {
      mesh.dispose();
      mesh.geometry.dispose();
    }
    this.material.dispose();
    this.texture.dispose();
  }

  private push(mesh: THREE.InstancedMesh, opacity: number, shape: number): void {
    const look = mesh.geometry.attributes.aLook as THREE.InstancedBufferAttribute;
    if (mesh.count >= look.count || opacity < 0.01) return;
    mesh.setMatrixAt(mesh.count, this.matrix);
    look.setXY(mesh.count, opacity, shape);
    mesh.count++;
  }

  private layer(capacity: number, renderOrder: number): THREE.InstancedMesh {
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const look = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
    look.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aLook', look);
    const mesh = new THREE.InstancedMesh(geo, this.material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = renderOrder;
    mesh.count = 0;
    return mesh;
  }

  /** Left half: a soft ellipse. Right half: a pond skater's dimpled feet and slim body. */
  private static paint(): THREE.Texture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size * 2;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const blob = (x: number, y: number, rx: number, ry: number, alpha: number, core: number): void => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(rx, ry);
      const g = ctx.createRadialGradient(0, 0, core, 0, 0, 1);
      g.addColorStop(0, `rgba(0,0,0,${alpha})`);
      g.addColorStop(0.5, `rgba(0,0,0,${alpha * 0.55})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    blob(size / 2, size / 2, size * 0.49, size * 0.49, 1, 0.12);
    const cx = size * 1.5;
    blob(cx, size / 2, 9, 24, 0.8, 0);
    for (const side of [-1, 1]) {
      blob(cx + side * 46, size * 0.3, 14, 14, 1, 0.35);
      blob(cx + side * 40, size * 0.79, 14, 14, 1, 0.35);
      blob(cx + side * 13, size * 0.15, 9, 9, 0.8, 0.3);
    }
    const texture = createPaintedTexture(canvas);
    texture.anisotropy = 2;
    return texture;
  }
}

const ROTATION = new THREE.Matrix4();
