import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { FountainDisturbance, PondBounds, ShorelineCollider } from '../types/pond';
import type { IceSpot } from '../pond/ShoreIce';
import { pondHalfWidthAtZ, pondXZFromNorm } from '../utils/pondFrustum';
import { wander } from '../utils/wander';
import type { SurfaceFlow } from './surfaceFlow';

const CFG = POND_CONFIG.foliage.lilyPadDrift;
const ICE = POND_CONFIG.winter.shoreIce;

/** Streams of `wander()`: shared veering of the wind, and the first of one per pad. */
const VEER_LANE = 30;
const SPIN_LANE = 32;
const EDDY_LANE = 48;
/** Places tried per frame for a pad waiting to float back in. */
const ENTRY_TRIES = 10;

/** What moves the pads (implemented by `PondFoliage`). */
export interface LilyPadHost {
  readonly bounds: PondBounds;
  readonly fountain: Readonly<FountainDisturbance> | null;
  readonly shorelineColliders: readonly ShorelineCollider[];
  /** Direction the weather's wind blows in. */
  readonly windDirX: number;
  readonly windDirZ: number;
  /** Wind felt at a point, gusts and lulls included (≈ 0 still .. 1.6 storm gust). */
  windAt(x: number, z: number): number;
  /** The shore ice at a point (`null`: there is none). */
  iceAt(x: number, z: number): Readonly<IceSpot> | null;
  /** Current of the pond's surface at a point. */
  flowAt(x: number, z: number, out: SurfaceFlow): void;
}

/** One pad as a round raft: position, velocity (units/s) and turn on the water. */
export interface LilyPadBody {
  /** Both change with the season, like whether it is there at all (else nothing moves it, nor it anything). */
  radius: number;
  mass: number;
  afloat: boolean;
  x: number;
  z: number;
  velX: number;
  velZ: number;
  yaw: number;
  spin: number;
}

/** Something round standing in the water. */
interface Obstacle {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

/** How a pad finds its way. */
interface Course {
  /** Way round an obstacle: +1 or -1. */
  side: number;
  /** Where it was when it last got anywhere, and seconds since. */
  fromX: number;
  fromZ: number;
  heldFor: number;
  /** Seconds left of the eddy carrying it out of a pocket. */
  detour: number;
}

/**
 * Free drift of the lily pads. Each is carried by the pond's surface current, by the fountain's
 * outflow and, more the harder it blows, by the wind; koi and splashes push it aside. It turns
 * slowly, goes round boulders and the fountain, nudges other pads and gathers with them into loose
 * rafts. One caught between stones is carried back out by an eddy. A pad that has floated out of
 * view comes back in where wind and current enter the pond.
 */
export class LilyPadDrift {
  private readonly obstacles: Obstacle[] = [];
  private readonly courses: readonly Course[];
  private readonly flow: SurfaceFlow = { x: 0, z: 0 };
  private readonly spot = { x: 0, z: 0 };
  private time = 0;

  constructor(
    private readonly host: LilyPadHost,
    private readonly pads: readonly LilyPadBody[],
  ) {
    this.courses = pads.map((_, i) => ({
      side: i % 2 === 0 ? 1 : -1,
      fromX: 0,
      fromZ: 0,
      heldFor: 0,
      detour: 0,
    }));
    this.syncObstacles();
  }

  /**
   * After pads, fountain or boulders were laid out anew: moves pads off each other (`spacing` ×
   * their radii apart) and out of the stones (`gap` from them).
   */
  public settle(spacing: number, gap: number): void {
    this.syncObstacles();
    for (let pass = 0; pass < 60; pass++) this.separate(spacing, gap);
  }

  /** A splash or gulp at a point pushes the pads around it away. */
  public push(x: number, z: number, intensity: number): void {
    for (const pad of this.pads) {
      if (!pad.afloat) continue;
      const dx = pad.x - x;
      const dz = pad.z - z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.05 || dist > CFG.splashReach) continue;
      const kick = (1 - dist / CFG.splashReach) * CFG.splashPush * intensity;
      pad.velX += (dx / dist) * kick;
      pad.velZ += (dz / dist) * kick;
    }
  }

  public update(dt: number, koi: ReadonlyArray<{ x: number; y: number; z: number; speed: number }>): void {
    this.time += dt;
    const grip = 1 - Math.exp(-CFG.waterGrip * dt);
    const turnGrip = 1 - Math.exp(-CFG.turnGrip * dt);
    const { flow, pads } = this;

    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (!pad.afloat) continue;
      const wind = this.host.windAt(pad.x, pad.z);
      this.driftAt(pad.x, pad.z, flow);
      // Small eddies of its own: no two pads keep step, and none stands still in calm weather.
      const eddy = CFG.eddySpeed * (0.7 + wind);
      const swirl = this.time * CFG.eddyChange;
      flow.x += eddy * wander(swirl, EDDY_LANE + 2 * i);
      flow.z += eddy * wander(swirl, EDDY_LANE + 2 * i + 1);
      this.leavePocket(i, dt, flow);
      this.steerRound(i, dt, flow);
      pad.velX += (flow.x - pad.velX) * grip;
      pad.velZ += (flow.z - pad.velZ) * grip;

      for (const fish of koi) {
        if (fish.y < CFG.koiDepth) continue;
        const dx = pad.x - fish.x;
        const dz = pad.z - fish.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.05 || dist > CFG.koiReach) continue;
        const push = (1 - dist / CFG.koiReach) * CFG.koiPush * fish.speed * dt;
        pad.velX += (dx / dist) * push;
        pad.velZ += (dz / dist) * push;
      }

      this.keepOffIce(pad, dt);

      const turn = CFG.turnRate * (0.4 + wind) * wander(this.time * CFG.turnChange, SPIN_LANE + i);
      pad.spin += (turn - pad.spin) * turnGrip;

      const speed = Math.hypot(pad.velX, pad.velZ);
      if (speed > CFG.maxSpeed) {
        pad.velX *= CFG.maxSpeed / speed;
        pad.velZ *= CFG.maxSpeed / speed;
      }
      pad.x += pad.velX * dt;
      pad.z += pad.velZ * dt;
      pad.yaw += pad.spin * dt;

      if (this.isOutOfView(pad)) this.floatBackIn(i);
    }

    this.gather(dt);
    this.bump();
    this.separate(1, 0);
    this.separate(1, 0);
  }

  /** How far inside the view a pad's middle is (world units, negative outside). */
  public insetOf(pad: LilyPadBody): number {
    const { bounds } = this.host;
    return Math.min(
      pondHalfWidthAtZ(bounds, pad.z) - Math.abs(pad.x),
      pad.z - bounds.topZ,
      bounds.bottomZ - pad.z,
    );
  }

  private isOutOfView(pad: LilyPadBody): boolean {
    return this.insetOf(pad) < -pad.radius * CFG.exitMargin;
  }

  /** Where water and wind carry a pad from here (units/s), as if nothing were in the way. */
  private driftAt(x: number, z: number, out: SurfaceFlow): void {
    const { host } = this;
    host.flowAt(x, z, out);
    // The wind keeps veering a little, so pads never march along one line.
    const veer = CFG.veerMax * wander(this.time * CFG.veerRate, VEER_LANE);
    const leeway = CFG.leeway * host.windAt(x, z);
    const c = Math.cos(veer) * leeway;
    const s = Math.sin(veer) * leeway;
    out.x += host.windDirX * c - host.windDirZ * s;
    out.z += host.windDirX * s + host.windDirZ * c;

    const { fountain } = host;
    if (!fountain) return;
    const dx = x - fountain.impactX;
    const dz = z - fountain.impactZ;
    const dist = Math.hypot(dx, dz);
    if (dist >= fountain.disturbanceRadius) return;
    const falloff = 1 - dist / fountain.disturbanceRadius;
    const speed = CFG.outflowSpeed * falloff * falloff * fountain.flowIntensity;
    const away = dist > 0.04 ? 0.65 / dist : 0;
    out.x += (dx * away + fountain.flowDirX * 0.35) * speed;
    out.z += (dz * away + fountain.flowDirZ * 0.35) * speed;
  }

  /** Held up too long (wind pressing it between stones): an eddy takes it aside and back a little. */
  private leavePocket(index: number, dt: number, flow: SurfaceFlow): void {
    const pad = this.pads[index];
    const course = this.courses[index];
    if (Math.hypot(pad.x - course.fromX, pad.z - course.fromZ) > CFG.heldRadius) {
      course.fromX = pad.x;
      course.fromZ = pad.z;
      course.heldFor = 0;
    } else {
      course.heldFor += dt;
    }
    if (course.heldFor > CFG.heldMax && course.detour <= 0) {
      const side = Math.random() < 0.5 ? 1 : -1;
      // The pads lying against it have to go along, or they keep it in.
      this.pads.forEach((other, i) => {
        const room = Math.hypot(other.x - pad.x, other.z - pad.z) - other.radius - pad.radius;
        if (i !== index && (!other.afloat || room > CFG.gatherReach)) return;
        this.courses[i].heldFor = 0;
        this.courses[i].detour = CFG.detourTime;
        this.courses[i].side = side;
      });
    }
    if (course.detour <= 0) return;
    course.detour -= dt;
    const free = Math.hypot(flow.x, flow.z) || 1e-5;
    const pace = Math.max(free, CFG.detourSpeed) / free;
    const { x, z } = flow;
    flow.x = (-0.5 * x - 0.87 * course.side * z) * pace;
    flow.z = (-0.5 * z + 0.87 * course.side * x) * pace;
  }

  /** The edge of the shore ice stops a pad softly, and one that is on it slides off. */
  private keepOffIce(pad: LilyPadBody, dt: number): void {
    const ice = this.host.iceAt(pad.x, pad.z);
    if (!ice) return;
    const room = -ice.depth - pad.radius;
    if (room > CFG.steerReach) return;
    const near = 1 - THREE.MathUtils.smoothstep(room, 0, CFG.steerReach);
    const outward = pad.velX * ice.outX + pad.velZ * ice.outZ;
    const wanted = ICE.keepOffSpeed * THREE.MathUtils.clamp(-room / pad.radius, 0, 1);
    if (outward >= wanted) return;
    const push = (wanted - outward) * (1 - Math.exp(-CFG.cushion * near * dt));
    pad.velX += ice.outX * push;
    pad.velZ += ice.outZ * push;
  }

  /** Water flows round a stone: turns the part of `flow` heading into one off to its side. */
  private steerRound(index: number, dt: number, flow: SurfaceFlow): void {
    const pad = this.pads[index];
    const course = this.courses[index];
    for (const stone of this.obstacles) {
      const dx = pad.x - stone.x;
      const dz = pad.z - stone.z;
      const dist = Math.hypot(dx, dz) || 1e-5;
      const room = dist - stone.radius - pad.radius;
      if (room > CFG.steerReach) continue;
      const nx = dx / dist;
      const nz = dz / dist;
      const near = 1 - THREE.MathUtils.smoothstep(room, 0, CFG.steerReach);
      // The water squeezed out in between brakes a pad drifting at a stone.
      const closing = Math.min(pad.velX * nx + pad.velZ * nz, 0) * (1 - Math.exp(-CFG.cushion * near * dt));
      pad.velX -= nx * closing;
      pad.velZ -= nz * closing;
      const inward = -(flow.x * nx + flow.z * nz);
      if (inward <= 0) continue;
      const along = flow.x * -nz + flow.z * nx;
      // Keeps going round the side it chose until the flow clearly leads the other way.
      if (Math.abs(along) > 0.35 * inward) course.side = Math.sign(along);
      const turned = inward * near;
      flow.x += (nx - nz * course.side) * turned;
      flow.z += (nz + nx * course.side) * turned;
    }
  }

  /**
   * Pads floating close together draw each other in, as anything small afloat does, while the
   * water between them brakes them before they touch.
   */
  private gather(dt: number): void {
    const { pads } = this;
    for (let i = 0; i < pads.length; i++) {
      for (let j = i + 1; j < pads.length; j++) {
        const a = pads[i];
        const b = pads[j];
        if (!a.afloat || !b.afloat) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const dist = Math.hypot(dx, dz) || 1e-5;
        const room = dist - a.radius - b.radius;
        if (room >= CFG.gatherReach) continue;
        const nx = dx / dist;
        const nz = dz / dist;
        const near = 1 - Math.max(room, 0) / CFG.gatherReach;
        const closing = Math.min((b.velX - a.velX) * nx + (b.velZ - a.velZ) * nz, 0);
        const brake = closing * (1 - Math.exp(-CFG.cushion * near * dt));
        const change = (room > 0 ? CFG.gatherPull * near * dt : 0) + brake;
        const shareA = b.mass / (a.mass + b.mass);
        a.velX += nx * change * shareA;
        a.velZ += nz * change * shareA;
        b.velX -= nx * change * (1 - shareA);
        b.velZ -= nz * change * (1 - shareA);
      }
    }
  }

  /** Touching pads and stones stop each other softly; rubbing along the rim turns them. */
  private bump(): void {
    const { pads } = this;
    for (let i = 0; i < pads.length; i++) {
      const a = pads[i];
      if (!a.afloat) continue;
      for (let j = i + 1; j < pads.length; j++) {
        const b = pads[j];
        if (!b.afloat) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const reach = a.radius + b.radius;
        const distSq = dx * dx + dz * dz;
        if (distSq >= reach * reach) continue;
        const dist = Math.sqrt(distSq) || 1e-5;
        this.rub(a, b, dx / dist, dz / dist);
      }
      for (const stone of this.obstacles) {
        const dx = stone.x - a.x;
        const dz = stone.z - a.z;
        const reach = stone.radius + a.radius;
        const distSq = dx * dx + dz * dz;
        if (distSq >= reach * reach) continue;
        const dist = Math.sqrt(distSq) || 1e-5;
        this.rub(a, null, dx / dist, dz / dist);
      }
    }
  }

  /** Contact of `a` with a pad `b` or a stone (`null`) lying toward (nx, nz). */
  private rub(a: LilyPadBody, b: LilyPadBody | null, nx: number, nz: number): void {
    const invA = 1 / a.mass;
    const invB = b ? 1 / b.mass : 0;
    // Speed of the touching rims against each other (a spinning rim moves by (spin * z, -spin * x)).
    const rimA = a.spin * a.radius;
    const rimB = b ? b.spin * b.radius : 0;
    const relX = (b ? b.velX : 0) - a.velX - (rimA + rimB) * nz;
    const relZ = (b ? b.velZ : 0) - a.velZ + (rimA + rimB) * nx;
    const closing = relX * nx + relZ * nz;
    if (closing < 0) {
      const j = (-(1 + CFG.restitution) * closing) / (invA + invB);
      a.velX -= nx * j * invA;
      a.velZ -= nz * j * invA;
      if (b) {
        b.velX += nx * j * invB;
        b.velZ += nz * j * invB;
      }
    }
    const slip = relX * -nz + relZ * nx;
    // A disc turned by its rim: its inertia is half its mass, so the rim is a third as heavy.
    const j = (CFG.rimFriction * slip) / (3 * (invA + invB));
    const tx = -nz * j;
    const tz = nx * j;
    a.velX += tx * invA;
    a.velZ += tz * invA;
    a.spin -= (2 * j * invA) / a.radius;
    if (b) {
      b.velX -= tx * invB;
      b.velZ -= tz * invB;
      b.spin -= (2 * j * invB) / b.radius;
    }
  }

  /** Moves pads apart and out of the stones; `spacing` × their radii, `gap` from stones. */
  private separate(spacing: number, gap: number): void {
    const { pads } = this;
    for (let i = 0; i < pads.length; i++) {
      const a = pads[i];
      if (!a.afloat) continue;
      for (let j = i + 1; j < pads.length; j++) {
        const b = pads[j];
        if (!b.afloat) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const reach = (a.radius + b.radius) * spacing;
        const distSq = dx * dx + dz * dz;
        if (distSq >= reach * reach) continue;
        const dist = Math.sqrt(distSq);
        const nx = dist > 1e-5 ? dx / dist : 1;
        const nz = dist > 1e-5 ? dz / dist : 0;
        const shareA = ((reach - dist) * b.mass) / (a.mass + b.mass);
        const shareB = reach - dist - shareA;
        a.x -= nx * shareA;
        a.z -= nz * shareA;
        b.x += nx * shareB;
        b.z += nz * shareB;
      }
    }
    for (const pad of pads) {
      if (!pad.afloat) continue;
      for (const stone of this.obstacles) {
        const dx = pad.x - stone.x;
        const dz = pad.z - stone.z;
        const dist = Math.hypot(dx, dz) || 1e-5;
        const reach = stone.radius + pad.radius + gap;
        if (dist >= reach) continue;
        pad.x = stone.x + (dx / dist) * reach;
        pad.z = stone.z + (dz / dist) * reach;
      }
    }
  }

  /**
   * Nobody sees a pad beyond the edge: it goes on at another spot just outside the view where the
   * drift leads in. Finding none that is free, it waits and tries again.
   */
  private floatBackIn(index: number): void {
    const pad = this.pads[index];
    const { bounds } = this.host;
    const { spot, flow } = this;
    const margin = pad.radius * (CFG.exitMargin - 0.05);
    let best = 0.004;
    let bestX = 0;
    let bestZ = 0;
    for (let n = 0; n < ENTRY_TRIES; n++) {
      const across = Math.random() * 1.9 - 0.95;
      const width = bounds.topHalfWidth + bounds.bottomHalfWidth;
      const height = bounds.bottomZ - bounds.topZ;
      let inX = 0;
      let inZ = 0;
      if (Math.random() * (width + height) < width) {
        // Over the top or bottom edge.
        inZ = Math.random() < 0.5 ? 1 : -1;
        pondXZFromNorm(bounds, across, -inZ, spot);
        spot.z -= inZ * margin;
      } else {
        inX = Math.random() < 0.5 ? 1 : -1;
        pondXZFromNorm(bounds, -inX, across, spot);
        spot.x -= inX * margin;
      }
      this.driftAt(spot.x, spot.z, flow);
      // The stronger the drift leads in over an edge, the more pads arrive there.
      const inward = (flow.x * inX + flow.z * inZ) * (0.3 + 0.7 * Math.random());
      if (inward <= best || !this.isFree(index, spot.x, spot.z)) continue;
      best = inward;
      bestX = spot.x;
      bestZ = spot.z;
    }
    if (best <= 0.004) {
      pad.velX = pad.velZ = 0;
      return;
    }
    pad.x = bestX;
    pad.z = bestZ;
    this.driftAt(bestX, bestZ, flow);
    pad.velX = flow.x;
    pad.velZ = flow.z;
    const course = this.courses[index];
    course.fromX = bestX;
    course.fromZ = bestZ;
    course.heldFor = course.detour = 0;
  }

  private isFree(index: number, x: number, z: number): boolean {
    const { radius } = this.pads[index];
    // Not where the bank is frozen.
    const ice = this.host.iceAt(x, z);
    if (ice && ice.depth > -radius) return false;
    for (const stone of this.obstacles) {
      if (Math.hypot(x - stone.x, z - stone.z) < stone.radius + radius + CFG.stoneGap) return false;
    }
    return this.pads.every(
      (pad, i) => i === index || !pad.afloat || Math.hypot(x - pad.x, z - pad.z) > pad.radius + radius + CFG.stoneGap,
    );
  }

  private syncObstacles(): void {
    const { fountain, shorelineColliders } = this.host;
    this.obstacles.length = 0;
    this.obstacles.push(...shorelineColliders);
    if (!fountain) return;
    this.obstacles.push(
      { x: fountain.stoneCenterX, z: fountain.stoneCenterZ, radius: fountain.stoneRadius },
      { x: fountain.impactX, z: fountain.impactZ, radius: CFG.plungeRadius },
    );
  }
}
