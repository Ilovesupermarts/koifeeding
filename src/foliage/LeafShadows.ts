import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState } from '../types/pond';

/** Opacity of the shadow of a leaf floating on the water. */
export const FLOATING_SHADOW = 0.32;

const VERTEX = /* glsl */ `
  attribute float aOpacity;
  varying vec2 vUv;
  varying float vOpacity;
  void main() {
    vUv = uv;
    vOpacity = aOpacity;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uShadow;
  uniform float uStrength;
  varying vec2 vUv;
  varying float vOpacity;
  void main() {
    vec4 shadow = texture2D(uShadow, vUv);
    gl_FragColor = vec4(shadow.rgb, min(shadow.a * vOpacity * uStrength, 0.8));
  }
`;

/**
 * Soft shadows of all loose leaves (falling, floating, sunken) on the pond floor, in one draw
 * call. Refilled every frame: `begin()`, `add()` for each leaf, `end()`. Belongs in the underwater scene.
 */
export class LeafShadows {
  public readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly opacity: THREE.InstancedBufferAttribute;
  private readonly dummy = new THREE.Object3D();
  private readonly strength = { value: 1 };
  private count = 0;

  constructor(texture: THREE.Texture, private readonly capacity: number) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uShadow: { value: texture }, uStrength: this.strength },
      transparent: true,
      depthWrite: false,
      // The light comes from above: shadows lie on stones and plants as well.
      depthTest: false,
    });
    const geo = new THREE.PlaneGeometry(0.48, 0.48);
    geo.rotateX(-Math.PI / 2);
    this.opacity = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    this.opacity.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aOpacity', this.opacity);
    this.mesh = new THREE.InstancedMesh(geo, this.material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    // Before the sunken leaves (1.5): a leaf never lies in its own shadow.
    this.mesh.renderOrder = 1.2;
    this.mesh.count = 0;
  }

  /** Pale among the sun's bright patches, clear under the even overhead light. */
  public applyAtmosphere(atm: AtmosphereState): void {
    const { leafShadowGain, dayOutput } = POND_CONFIG.overheadLight;
    const lampShare = Math.min(atm.lampLevel / dayOutput, 1);
    this.strength.value = atm.shadowStrength * (1 + (leafShadowGain - 1) * lampShare);
  }

  public begin(): void {
    this.count = 0;
  }

  public add(x: number, y: number, z: number, yaw: number, scale: number, opacity: number): void {
    if (this.count >= this.capacity || opacity < 0.004) return;
    this.dummy.position.set(x, y, z);
    this.dummy.rotation.set(0, yaw, 0);
    this.dummy.scale.setScalar(scale);
    this.dummy.updateMatrix();
    this.mesh.setMatrixAt(this.count, this.dummy.matrix);
    this.opacity.setX(this.count, opacity);
    this.count++;
  }

  public end(): void {
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.opacity.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
