import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondHabitat } from '../pond/PondHabitat';
import type { UnderwaterCurrent, WaterFlow } from '../pond/UnderwaterCurrent';
import { wander } from '../utils/wander';
import type { SunkenTuning } from './seasonLeaves';

const { discRatio } = POND_CONFIG.foliage.sunken;
/** Longest physics step (s); frames are split into steps no longer than this. */
const MAX_STEP = 1 / 60;
/** Reach of the blade from its middle (world units at scale 1): what a leaning leaf stands on. */
const BLADE_RADIUS = 0.15;
/** Jeffery's shape factor of a disc: -1 for a sheet, 0 for a ball. */
const SHAPE = (discRatio ** 2 - 1) / (discRatio ** 2 + 1);

/**
 * Movement of one waterlogged leaf: a thin disc in water (3D rigid body, leaf axes as in
 * `LeafFlight`). In still water it sinks rocking from side to side, touches down on an edge and
 * lies flat. In the undercurrent the shear over the floor rolls it: it glides lying in the
 * stream, then flips over in one quick turn, again and again, while eddies turn and lift it.
 */
export class SunkenLeafMotion {
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public readonly quaternion = new THREE.Quaternion();
  public readonly angularVelocity = new THREE.Vector3();
  public readonly normal = new THREE.Vector3(0, 1, 0);
  /** Slope of the floor under the leaf (unit normal), as of the last step on it. */
  public readonly floorNormal = new THREE.Vector3(0, 1, 0);
  /** Standing or lying on the floor. */
  public grounded = false;
  /** How a leaf of this season moves (a petal hangs in the water longer than a leaf). */
  public tuning: SunkenTuning = POND_CONFIG.foliage.sunken;

  private time = 0;
  private readonly flow: WaterFlow = { velocity: new THREE.Vector3(), shear: 0 };
  private readonly rel = new THREE.Vector3();
  private readonly slide = new THREE.Vector3();
  private readonly turn = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly before = new THREE.Vector3();
  private readonly spinQuat = new THREE.Quaternion();

  constructor(
    private readonly habitat: PondHabitat,
    private readonly current: UnderwaterCurrent,
  ) {}

  /** Call after setting the pose: takes over the momentum it comes with. */
  public launch(velocity: Readonly<THREE.Vector3>, angularVelocity: Readonly<THREE.Vector3>): void {
    this.velocity.copy(velocity);
    this.angularVelocity.copy(angularVelocity);
    this.normal.set(0, 1, 0).applyQuaternion(this.quaternion);
    this.grounded = false;
    this.time = Math.random() * 200;
  }

  /** True when the leaf lies flat and still, with no current to move it. */
  public get atRest(): boolean {
    return (
      this.grounded &&
      Math.abs(this.normal.dot(this.floorNormal)) > 0.992 &&
      this.velocity.lengthSq() < 0.0016 &&
      this.current.strengthAt(this.position.x, this.position.z) < 0.05
    );
  }

  public step(deltaSeconds: number, scale: number): void {
    const steps = Math.max(1, Math.ceil(deltaSeconds / MAX_STEP));
    for (let i = 0; i < steps; i++) this.integrate(deltaSeconds / steps, scale);
  }

  /** Floor normal at a spot, over about the width of a leaf. */
  public readFloorNormal(x: number, z: number): THREE.Vector3 {
    const e = 0.09;
    const { habitat } = this;
    return this.floorNormal
      .set(
        habitat.floorHeightAt(x - e, z) - habitat.floorHeightAt(x + e, z),
        2 * e,
        habitat.floorHeightAt(x, z - e) - habitat.floorHeightAt(x, z + e),
      )
      .normalize();
  }

  private integrate(h: number, scale: number): void {
    const { position: p, velocity: v, angularVelocity: w, normal: n, rel, slide, turn, tmp, flow } = this;
    const { habitat, current, tuning: cfg } = this;
    this.time += h;
    const t = this.time;
    this.before.copy(p);

    // The water here: the current over the floor, lifted where the floor rises ahead, with eddies.
    const floor = habitat.floorHeightAt(p.x, p.z);
    current.sample(p.x, p.z, p.y - floor, flow);
    const water = flow.velocity;
    const strength = current.strengthAt(p.x, p.z);
    const speed = Math.hypot(water.x, water.z);
    const downX = speed > 1e-4 ? water.x / speed : 0;
    const downZ = speed > 1e-4 ? water.z / speed : 0;
    if (strength > 0) {
      const rise = (habitat.floorHeightAt(p.x + downX * 0.3, p.z + downZ * 0.3) - floor) / 0.3;
      const eddy = strength * cfg.eddyLift;
      water.y += speed * THREE.MathUtils.clamp(rise, 0, cfg.riseMax) + eddy * (0.35 + wander(t * 0.8, 0));
      water.x += eddy * wander(t * 0.7, 1);
      water.z += eddy * wander(t * 0.7, 2);
    }

    // Drag: hard across the face, light along it.
    rel.subVectors(v, water);
    const relSpeed = rel.length();
    const across = rel.dot(n);
    slide.copy(rel).addScaledVector(n, -across);
    const drag = cfg.gravity / (cfg.flatFallSpeed * cfg.flatFallSpeed);
    const faceForce = -drag * relSpeed * across;
    v.y -= cfg.gravity * h;
    v.addScaledVector(n, faceForce * h);
    v.addScaledVector(slide, -(drag * cfg.edgeDragRatio * relSpeed + cfg.creepDrag) * h);

    // The face force acts ahead of the middle, on the leading side: it rocks from side to side.
    if (relSpeed > 1e-4) {
      tmp.crossVectors(slide, n).multiplyScalar((cfg.pressureLead * faceForce) / relSpeed);
      w.addScaledVector(tmp, h / cfg.gyrationSq);
    }

    // The water's own turning as a thin disc takes it on (Jeffery): half the shear's vorticity,
    // plus the strain, which holds the disc flat in the stream and then whips it over.
    const shear = flow.shear * cfg.shearGain;
    turn.set(downZ * shear * 0.5, 0, -downX * shear * 0.5);
    if (shear > 0) {
      const along = n.x * downX + n.z * downZ;
      tmp.set(downX * n.y, along, downZ * n.y).multiplyScalar(0.5 * shear * SHAPE);
      turn.add(tmp.crossVectors(n, tmp));
    }
    // Eddies; in still water the leaf's own warp keeps it rocking and slowly turning.
    const stir = this.grounded
      ? strength * cfg.eddyTurn
      : THREE.MathUtils.lerp(cfg.stillTurn, cfg.eddyTurn, strength);
    turn.x += stir * wander(t * 0.9, 3);
    turn.y += stir * wander(t * 0.6, 4);
    turn.z += stir * wander(t * 0.9, 5);
    const rate = THREE.MathUtils.lerp(cfg.stillDamping, cfg.turnRate, strength);
    const keep = Math.exp(-rate * h);
    w.sub(turn).multiplyScalar(keep).add(turn);

    // On the floor: it stands on its lower edge, tips flat, and grips once the water is still.
    const support = floor + cfg.restHeight + BLADE_RADIUS * scale * Math.sqrt(Math.max(0, 1 - n.y * n.y));
    this.grounded = p.y <= support + 0.012;
    if (this.grounded) {
      const calm = 1 - strength;
      const m = this.readFloorNormal(p.x, p.z);
      const face = n.dot(m) >= 0 ? 1 : -1;
      tmp.crossVectors(n, m).multiplyScalar(face * cfg.tipOver * calm * h);
      w.add(tmp).multiplyScalar(Math.exp(-4 * calm * h));
      const grip = Math.exp(-(0.3 + 5 * calm) * h);
      v.x *= grip;
      v.z *= grip;
      if (v.y < 0) v.y *= Math.exp(-12 * h);
    }

    p.addScaledVector(v, h);
    if (p.y < support) {
      // Eased up, so the edge of a stone lifts it instead of snapping it.
      p.y = Math.min(support, p.y + cfg.floorLift * h);
      if (v.y < 0) v.y = 0;
    }
    // A boulder is wider the deeper the leaf gets: it is eased aside, never thrown clear at once.
    const room = Math.hypot(p.x - this.before.x, p.z - this.before.z) + cfg.boulderShove * h;
    habitat.slideAlongShoreline(this.before, p, BLADE_RADIUS * scale * 0.7);
    const shoveX = p.x - this.before.x;
    const shoveZ = p.z - this.before.z;
    const share = Math.min(1, room / Math.max(Math.hypot(shoveX, shoveZ), 1e-6));
    p.x = this.before.x + shoveX * share;
    p.z = this.before.z + shoveZ * share;

    const q = this.quaternion;
    this.spinQuat.set(w.x * h * 0.5, w.y * h * 0.5, w.z * h * 0.5, 0).multiply(q);
    q.set(
      q.x + this.spinQuat.x,
      q.y + this.spinQuat.y,
      q.z + this.spinQuat.z,
      q.w + this.spinQuat.w,
    ).normalize();
    n.set(0, 1, 0).applyQuaternion(q);
  }
}
