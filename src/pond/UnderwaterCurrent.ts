import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';

const CFG = POND_CONFIG.habitat.undercurrent;

/** The water's movement at one point (filled by `UnderwaterCurrent.sample()`). */
export interface WaterFlow {
  readonly velocity: THREE.Vector3;
  /** Speed gained per unit of height (1/s): strong just over the floor, none in open water. */
  shear: number;
}

/**
 * Slow surges of water along the pond floor. A front enters over one edge, crosses the pond and
 * draws a steady current after it, which dies down again: the water plants lie over one after
 * another as it passes (`uniforms`, read by `WaterPlants`) and sunken leaves are swept away
 * (`sample()`, read by `SinkingLeaves`). Between surges the water is still.
 */
export class UnderwaterCurrent {
  /** `uSurge`: direction (x, z), how far along it the front has come, strength (0..1). */
  public readonly uniforms = { uSurge: { value: new THREE.Vector4(1, 0, 0, 0) } };

  private readonly surge = this.uniforms.uSurge.value;
  private nextIn: number = CFG.firstDelay;
  private running = false;
  /** Distance from the pond's middle to where a front starts and ends. */
  private reach = 0;
  private heldFor = 0;

  /** True while water is moving along the floor. */
  public get isRunning(): boolean {
    return this.running;
  }

  /** `restingLeaves`: how many leaves lie on the floor; the current waits until it has work. */
  public update(dt: number, bounds: PondBounds, restingLeaves: number): void {
    if (!this.running) {
      this.nextIn -= dt;
      const due = this.nextIn <= 0 && restingLeaves >= CFG.minLeaves;
      if (due || restingLeaves >= CFG.crowdedLeaves) this.start(bounds);
      return;
    }
    const { surge } = this;
    surge.z += CFG.frontSpeed * dt;
    if (surge.z < this.reach) return;
    this.heldFor += dt;
    surge.w = 1 - THREE.MathUtils.smoothstep(this.heldFor, CFG.holdTime, CFG.holdTime + CFG.fallTime);
    if (surge.w > 0) return;
    this.running = false;
    this.nextIn = THREE.MathUtils.lerp(CFG.pauseMin, CFG.pauseMax, Math.random());
  }

  /** Strength of the current at a spot (0 still .. 1 full). */
  public strengthAt(x: number, z: number): number {
    const { surge } = this;
    if (!this.running) return 0;
    const passed = surge.z - (x * surge.x + z * surge.y);
    return surge.w * THREE.MathUtils.smoothstep(passed, 0, CFG.riseLength);
  }

  /** Water movement at a point `height` over the floor. */
  public sample(x: number, z: number, height: number, out: WaterFlow): void {
    const speed = CFG.flowSpeed * this.strengthAt(x, z);
    // Held back by the floor, free above it.
    const slip = Math.exp(-Math.max(height, 0) / CFG.boundaryHeight);
    const along = speed * (1 - CFG.floorSlowing * slip);
    out.velocity.set(this.surge.x * along, 0, this.surge.y * along);
    out.shear = (speed * CFG.floorSlowing * slip) / CFG.boundaryHeight;
  }

  private start(bounds: PondBounds): void {
    const [x, z] = CFG.direction;
    const angle = Math.atan2(z, x) + (Math.random() * 2 - 1) * CFG.turnMax;
    // The floor is seen further out than the water above it.
    this.reach = 1.3 * Math.hypot(bounds.topHalfWidth, Math.max(-bounds.topZ, bounds.bottomZ));
    this.surge.set(Math.cos(angle), Math.sin(angle), -this.reach, 1);
    this.heldFor = 0;
    this.running = true;
  }
}
