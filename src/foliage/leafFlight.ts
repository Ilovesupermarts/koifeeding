import * as THREE from 'three';
import type { FlightProfile } from './seasonLeaves';

/** Longest physics step (s); frames are split into steps no longer than this. */
const MAX_STEP = 1 / 120;

/** The weather breeze at the leaf (world units/s, horizontal). */
export interface LeafBreeze {
  x: number;
  z: number;
}

/**
 * Flight of one falling leaf: a light flat plate in air (3D rigid body).
 *
 * Air pushes hard against the leaf's face and barely along it, and the push acts ahead of the
 * leaf's middle in the direction it slides. Nothing scripts the path: a tilted leaf slides
 * sideways, its leading edge lifts, it slows and stalls, tips back and slides the other way
 * (flutter); a spinning one winds down in a spiral. A petal does the same with less weight to
 * it (`FlightProfile`). Leaf axes: x across the blade, y the face normal, z along the stem.
 */
export class LeafFlight {
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public readonly quaternion = new THREE.Quaternion();
  public readonly angularVelocity = new THREE.Vector3();
  public readonly normal = new THREE.Vector3(0, 1, 0);
  /** Where the leaf is headed on the water (world x, z). */
  public readonly target = new THREE.Vector2();

  private profile!: FlightProfile;
  private tiltDamping = 2;
  private spinRate = 0;
  private phase = 0;
  private age = 0;

  private readonly relVel = new THREE.Vector3();
  private readonly slide = new THREE.Vector3();
  private readonly torque = new THREE.Vector3();
  private readonly spinVec = new THREE.Quaternion();

  /**
   * Starts a fall with a random build (damping, twist), pose and small starting motion. A leaf
   * shed by a branch passes the pose and momentum it had there and peels off without a jump.
   */
  public launch(
    profile: FlightProfile,
    x: number,
    y: number,
    z: number,
    targetX: number,
    targetZ: number,
    initialVelocity?: Readonly<THREE.Vector3>,
    initialQuaternion?: Readonly<THREE.Quaternion>,
  ): void {
    const cfg = profile;
    this.profile = profile;
    this.position.set(x, y, z);
    this.target.set(targetX, targetZ);
    this.age = 0;
    this.phase = Math.random() * 100;
    this.tiltDamping = THREE.MathUtils.lerp(cfg.tiltDampingMin, cfg.tiltDampingMax, Math.random());
    // Most leaves turn lazily; a few are twisted enough to spiral.
    this.spinRate =
      (Math.random() < 0.5 ? -1 : 1) * cfg.spinRateMax * (0.12 + 0.88 * Math.random() ** 2);

    if (initialVelocity && initialQuaternion) {
      this.quaternion.copy(initialQuaternion);
      this.velocity.copy(initialVelocity);
      this.velocity.y -= cfg.releaseSpeed;
      this.angularVelocity.set(
        (Math.random() - 0.5) * 0.8,
        this.spinRate * 0.2,
        (Math.random() - 0.5) * 0.8,
      );
      this.normal.set(0, 1, 0).applyQuaternion(this.quaternion);
      return;
    }

    const tiltDir = Math.random() * Math.PI * 2;
    const tilt = 0.25 + Math.random() * 0.7;
    this.torque.set(Math.cos(tiltDir), 0, Math.sin(tiltDir));
    this.quaternion.setFromAxisAngle(this.torque, tilt);
    this.torque.set(0, 1, 0);
    this.spinVec.setFromAxisAngle(this.torque, Math.random() * Math.PI * 2);
    this.quaternion.multiply(this.spinVec);

    this.velocity.set(
      (Math.random() - 0.5) * 0.5,
      -cfg.flatFallSpeed * (0.6 + Math.random() * 0.4),
      (Math.random() - 0.5) * 0.5,
    );
    this.angularVelocity.set(
      (Math.random() - 0.5) * 2.4,
      this.spinRate * 0.5,
      (Math.random() - 0.5) * 2.4,
    );
    this.normal.set(0, 1, 0).applyQuaternion(this.quaternion);
  }

  public step(deltaSeconds: number, breeze: Readonly<LeafBreeze>): void {
    const steps = Math.max(1, Math.ceil(deltaSeconds / MAX_STEP));
    const h = deltaSeconds / steps;
    for (let i = 0; i < steps; i++) this.integrate(h, breeze);
  }

  private integrate(h: number, breeze: Readonly<LeafBreeze>): void {
    const cfg = this.profile;
    const { position: p, velocity: v, angularVelocity: w, normal: n, relVel, slide, torque } = this;
    this.age += h;

    // Air motion: weather breeze, slow random swirl, and a light draught toward the landing spot.
    // All of it dies down in the still air just above the water.
    const cushion = THREE.MathUtils.clamp(1 - p.y / cfg.cushionHeight, 0, 1);
    const still = 1 - 0.75 * cushion;
    const timeLeft = Math.max(p.y / cfg.flatFallSpeed, 0.9);
    let guideX = (this.target.x - p.x) / timeLeft;
    let guideZ = (this.target.y - p.z) / timeLeft;
    const guide = Math.hypot(guideX, guideZ);
    if (guide > cfg.guideSpeedMax) {
      guideX *= cfg.guideSpeedMax / guide;
      guideZ *= cfg.guideSpeedMax / guide;
    }
    const t = this.age;
    const swirlX = Math.sin(t * 0.83 + this.phase) + 0.6 * Math.sin(t * 1.94 + this.phase * 2.3);
    const swirlZ = Math.cos(t * 0.71 + this.phase * 1.7) + 0.6 * Math.sin(t * 2.21 + this.phase);
    // The weather breeze is felt up among the trees and fades toward the sheltered water.
    const exposure = Math.min(1, p.y / 6);
    const airX = (guideX + breeze.x * exposure + swirlX * cfg.gustSwirl * 0.6) * still;
    const airZ = (guideZ + breeze.z * exposure + swirlZ * cfg.gustSwirl * 0.6) * still;

    // Split the airflow into across-the-face and along-the-face parts.
    relVel.set(v.x - airX, v.y, v.z - airZ);
    const speed = relVel.length();
    const across = relVel.dot(n);
    slide.copy(relVel).addScaledVector(n, -across);

    const drag = cfg.gravity / (cfg.flatFallSpeed * cfg.flatFallSpeed);
    const faceForce = -drag * speed * across;
    v.y -= cfg.gravity * h;
    v.addScaledVector(n, faceForce * h);
    v.addScaledVector(slide, -drag * cfg.edgeDragRatio * speed * h);

    // The face force acts ahead of the middle, on the leading side: torque = lead × force.
    if (speed > 1e-4) {
      torque.crossVectors(slide, n).multiplyScalar((cfg.pressureLead * faceForce) / speed);
      w.addScaledVector(torque, h / cfg.gyrationSq);
    }

    // Damp tilting strongly (more so in the air cushion), and ease the spin toward the leaf's own.
    const spin = w.dot(n);
    const tiltKeep = Math.exp(-(this.tiltDamping + 5 * cushion) * h);
    const spinTarget = this.spinRate * (n.y >= 0 ? 1 : -1) * (1 - cushion);
    const newSpin = spinTarget + (spin - spinTarget) * Math.exp(-1.6 * h);
    w.addScaledVector(n, -spin).multiplyScalar(tiltKeep);
    // The cushion levels the leaf, whichever face is up.
    if (cushion > 0) {
      const level = (n.y >= 0 ? 1 : -1) * cfg.cushionLeveling * cushion * h;
      w.x -= n.z * level;
      w.z += n.x * level;
    }
    w.addScaledVector(n, newSpin);

    p.addScaledVector(v, h);
    const q = this.quaternion;
    this.spinVec.set(w.x * h * 0.5, w.y * h * 0.5, w.z * h * 0.5, 0).multiply(q);
    q.set(
      q.x + this.spinVec.x,
      q.y + this.spinVec.y,
      q.z + this.spinVec.z,
      q.w + this.spinVec.w,
    ).normalize();
    n.set(0, 1, 0).applyQuaternion(q);
  }
}
