import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';
import { CreatureSkin } from './creatureMesh';
import type { FaunaLight } from './faunaShading';
import type { FaunaShadows } from './FaunaShadows';
import {
  approach,
  croakEvery,
  giveWayToKoi,
  keepOffBoulders,
  layOn,
  randomIn,
  steerClear,
  turnBetween,
  viewInset,
  type FaunaWorld,
  type Steer,
} from './faunaWorld';
import {
  createFrogModel,
  FROG_BONES,
  FROG_VARIANTS,
  FROG_VARIANT_SHIFT,
  paintFrogTexture,
  poseFrog,
  type FrogPose,
} from './frogModel';
import { Perches, type Boulder } from './perches';

const CFG = POND_CONFIG.fauna.frogs;

/** How a frog sits: nose up (radians), and its middle above the ground (× body length). */
const SIT_PITCH = 0.22;
const SIT_HEIGHT = 0.16;
/** Afloat with only eyes and nostrils out. */
const FLOAT_PITCH = 0.5;
const FLOAT_HEIGHT = -0.232;
/** Closer to the edge than this, a frog leaves a pad that is drifting out of view. */
const LEAVE_INSET = 0.16;

/**
 * sit: on a pad or boulder. ready: turning to where it will leap and crouching. leap: in the air.
 * swim: under water. float: hanging at the surface.
 */
type FrogState = 'sit' | 'ready' | 'leap' | 'swim' | 'float';

/** A lily pad (index) or a boulder; both unset: open water at (x, z). */
interface Goal {
  pad: number;
  boulder: Boulder | null;
  x: number;
  z: number;
}

interface Frog {
  readonly who: number;
  readonly size: number;
  readonly voice: number;
  readonly lane: number;
  readonly pos: THREE.Vector3;
  readonly vel: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly pose: FrogPose;
  state: FrogState;
  /** Seconds in this state, and when it makes its next move. */
  age: number;
  until: number;
  yaw: number;
  yawGoal: number;
  /** Where it sits, or where it is going. */
  readonly goal: Goal;
  readonly next: Goal;
  /** Its place on a pad (pad space, × scale). */
  padX: number;
  padZ: number;
  /** Heading on a pad, relative to the pad. */
  padYaw: number;
  readonly from: THREE.Vector3;
  leapTime: number;
  leapSpeed: number;
  /** Legs give way on landing. */
  dip: number;
  dipSpeed: number;
  /** Seconds since its last kick under water. */
  kick: number;
  depth: number;
  wet: number;
  callIn: number;
  /** Croaks left in this call, counted down in time. */
  calling: number;
  /** Seconds until it reacts to a fright (-1: calm). */
  fright: number;
}

const clearGoal = (goal: Goal): void => {
  goal.pad = -1;
  goal.boulder = null;
};

/**
 * Pond frogs. They sit on lily pads and boulders, now and then turn, call, leap to the next perch
 * or plunge in, swim with strong kicks, hang at the surface with only their eyes out and hop up on
 * a perch again. Splashes and koi at the surface chase them into the water. They are livelier and
 * call more in the evening, at night and in rain.
 */
export class Frogs {
  public readonly skin: CreatureSkin;
  private readonly frogs: Frog[] = [];
  private readonly bones: THREE.Matrix4[] = [];
  private readonly frame = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly normal = new THREE.Vector3(0, 1, 0);
  private readonly landing = new THREE.Vector3();
  private readonly before = new THREE.Vector3();
  private readonly target = new THREE.Quaternion();
  private readonly steer: Steer = { x: 0, z: 0 };
  private readonly options: Goal[] = [];
  private active = 0;

  constructor(
    private readonly perches: Perches,
    shading: UnderwaterShadingUniforms,
    light: FaunaLight,
  ) {
    const count = Math.max(...CFG.count);
    const variants = Array.from({ length: count }, (_, i) => ({
      shiftU: (i % FROG_VARIANTS) * FROG_VARIANT_SHIFT,
      tint: new THREE.Color().setScalar(0.92 + (i % 3) * 0.08),
    }));
    this.skin = new CreatureSkin(createFrogModel(), variants, paintFrogTexture(), shading, light);
    for (let i = 0; i < FROG_BONES; i++) this.bones.push(new THREE.Matrix4());
    for (let i = 0; i < count; i++) {
      this.frogs.push({
        who: i,
        size: THREE.MathUtils.lerp(CFG.size[0], CFG.size[1], ((i * 0.618) % 1)),
        voice: (i * 0.37 + 0.2) % 1,
        lane: 300 + i * 5,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        quaternion: new THREE.Quaternion(),
        pose: { stretch: 0, step: [0, 0], reach: 0, sprawl: 0, sacs: 0 },
        state: 'sit',
        age: 0,
        until: 0,
        yaw: 0,
        yawGoal: 0,
        goal: { pad: -1, boulder: null, x: 0, z: 0 },
        next: { pad: -1, boulder: null, x: 0, z: 0 },
        padX: 0,
        padZ: 0,
        padYaw: 0,
        from: new THREE.Vector3(),
        leapTime: 1,
        leapSpeed: 0,
        dip: 0,
        dipSpeed: 0,
        kick: 0,
        depth: 0,
        wet: 0.4,
        callIn: 10 + Math.random() * 60,
        calling: 0,
        fright: -1,
      });
    }
  }

  /** Seats every frog anew: at the start and after the pond has changed its shape. */
  public settle(world: FaunaWorld): void {
    const wide = world.bounds.halfWidth > world.bounds.halfHeight ? 1 : 0;
    this.active = CFG.count[wide];
    for (const frog of this.frogs) {
      clearGoal(frog.goal);
      clearGoal(frog.next);
      if (frog.who >= this.active) {
        this.skin.hide(frog.who);
        continue;
      }
      this.listPerches(world, 0, 0, Infinity);
      // Alternately on pads and stones, so both are inhabited from the start.
      const wantPad = frog.who % 2 === 0;
      const fitting = this.options.filter((o) => (o.pad >= 0) === wantPad);
      const pick = fitting.length > 0 ? fitting : this.options;
      if (pick.length === 0) {
        frog.pos.set((Math.random() - 0.5) * world.bounds.halfWidth, -0.4, (Math.random() - 0.5) * 2);
        frog.vel.set(0, 0, 0);
        this.enter(frog, 'swim', 3 + Math.random() * 5);
        continue;
      }
      this.claim(frog, pick[Math.floor(Math.random() * pick.length)]);
      frog.yaw = Math.random() * Math.PI * 2;
      this.sitDown(world, frog);
      this.seatOf(world, frog, frog.goal);
      layOn(frog.quaternion, this.normal, frog.yaw, SIT_PITCH);
      frog.pos.copy(this.point).addScaledVector(this.normal, SIT_HEIGHT * frog.size);
      frog.until = randomIn(CFG.sitTimeCalm) * (0.3 + Math.random() * 0.7);
    }
  }

  /** Winter: they sleep in the mud, out of sight, and give up their places. `settle()` wakes them. */
  public sleep(): void {
    for (const frog of this.frogs) {
      this.release(frog.goal, frog);
      this.release(frog.next, frog);
      frog.calling = 0;
      frog.fright = -1;
    }
    this.active = 0;
  }

  /** Something splashed at the surface. */
  public startle(x: number, z: number, reach: number): void {
    for (const frog of this.frogs) {
      if (frog.who >= this.active || frog.state === 'leap' || frog.state === 'swim' || frog.fright >= 0) continue;
      if (Math.hypot(frog.pos.x - x, frog.pos.z - z) < Math.max(reach, CFG.startleReach)) {
        frog.fright = 0.07 + Math.random() * 0.25;
      }
    }
  }

  public update(dt: number, world: FaunaWorld, shadows: FaunaShadows): void {
    const lively = Math.min(1, Math.max(world.night * 0.9, world.rain * 1.3, 0.12));
    for (let i = 0; i < this.active; i++) {
      const frog = this.frogs[i];
      frog.age += dt;
      switch (frog.state) {
        case 'sit':
          this.sit(dt, world, frog, lively);
          break;
        case 'ready':
          this.ready(dt, world, frog);
          break;
        case 'leap':
          this.leap(dt, world, frog);
          break;
        case 'swim':
          this.swim(dt, world, frog);
          break;
        case 'float':
          this.float(dt, world, frog, lively);
          break;
      }
      this.call(dt, world, frog, lively);
      this.draw(world, frog, shadows);
    }
    this.skin.commit();
  }

  public dispose(): void {
    this.skin.dispose();
  }

  private enter(frog: Frog, state: FrogState, until = 0): void {
    frog.state = state;
    frog.age = 0;
    frog.until = until;
  }

  // --- On a perch -------------------------------------------------------------------------

  private sit(dt: number, world: FaunaWorld, frog: Frog, lively: number): void {
    const { goal } = frog;
    this.seatOf(world, frog, goal);
    if (goal.pad >= 0) frog.yaw = world.foliage.pads[goal.pad].yaw + frog.padYaw;

    // Now and then it shuffles round on the spot, a few steps at a time.
    if (Math.random() < dt * (0.03 + lively * 0.05)) frog.yawGoal = frog.yaw + (Math.random() - 0.5) * 1.9;
    this.shuffle(dt, world, frog, 1.6);
    this.settleOn(dt, frog, SIT_PITCH + frog.pose.sacs * 0.06);
    this.relax(dt, frog, 0, 0, 0, 9);
    frog.wet = approach(frog.wet, 0.3 + world.rain * 0.7, 0.05, dt);

    // A koi mouthing at the surface right beside it, or something falling in.
    if (frog.fright < 0) {
      for (let i = 0; i < world.koi.length; i += 2) {
        const koi = world.koi[i];
        if (koi.w <= 0 || koi.y < -0.3) continue;
        if (Math.hypot(koi.x - frog.pos.x, koi.z - frog.pos.z) < 0.34 && Math.random() < dt * 0.22) frog.fright = 0.05;
      }
    } else {
      frog.fright -= dt;
      if (frog.fright < 0) this.setOff(world, frog, true);
      return;
    }
    const drifting = goal.pad >= 0 && world.foliage.padInset(goal.pad) < LEAVE_INSET;
    if (frog.age > frog.until || (drifting && viewInset(world.bounds, frog.pos.x, frog.pos.z) > 0)) {
      this.setOff(world, frog, false);
    }
  }

  /** Chooses where to go and gets ready to leap. */
  private setOff(world: FaunaWorld, frog: Frog, frightened: boolean): void {
    const { next } = frog;
    clearGoal(next);
    if (!frightened && Math.random() > CFG.plungeChance) {
      this.listPerches(world, frog.pos.x, frog.pos.z, CFG.leapReach);
      if (this.options.length > 0) {
        const pick = this.options[Math.floor(Math.random() * this.options.length)];
        next.pad = pick.pad;
        next.boulder = pick.boulder;
      }
    }
    if (next.pad < 0 && !next.boulder && !this.findWater(world, frog)) {
      frog.until = frog.age + 3;
      frog.fright = -1;
      return;
    }
    if (next.pad >= 0) this.perches.padSitters[next.pad] = frog;
    if (next.boulder) next.boulder.sitter = frog;
    frog.fright = -1;
    this.enter(frog, 'ready', frightened ? 0.09 : 0.2);
  }

  /** Somewhere open to splash down, towards the middle of the pond rather than out of view. */
  private findWater(world: FaunaWorld, frog: Frog): boolean {
    const { x, z } = frog.pos;
    const inward = Math.atan2(-x, -z);
    let best = Infinity;
    for (let i = 0; i < 20; i++) {
      const spread = (i / 20) * Math.PI;
      const yaw = inward + (i % 2 === 0 ? spread : -spread) + (Math.random() - 0.5) * 0.4;
      const reach = 0.55 + Math.random() * 0.7;
      const wx = x + Math.sin(yaw) * reach;
      const wz = z + Math.cos(yaw) * reach;
      if (!Perches.isOpenWater(world, wx, wz, 0.16)) continue;
      // It would rather not turn far, nor land on a koi's back.
      let score = Math.abs(turnBetween(frog.yaw, yaw)) + spread * 0.5;
      for (const koi of world.koi) {
        if (koi.w > 0 && koi.y > -0.7 && Math.hypot(koi.x - wx, koi.z - wz) < 0.6) score += 2;
      }
      if (score >= best) continue;
      best = score;
      frog.next.x = wx;
      frog.next.z = wz;
    }
    return best < Infinity;
  }

  private ready(dt: number, world: FaunaWorld, frog: Frog): void {
    const { goal, next } = frog;
    this.seatOf(world, frog, goal);
    if (goal.pad >= 0) frog.yaw = world.foliage.pads[goal.pad].yaw + frog.padYaw;
    const tx = this.goalX(world, next);
    const tz = this.goalZ(world, next);
    frog.yawGoal = Math.atan2(tx - frog.pos.x, tz - frog.pos.z);
    const off = Math.abs(turnBetween(frog.yaw, frog.yawGoal));
    this.shuffle(dt, world, frog, frog.until < 0.15 ? 11 : 5);
    // Facing the right way it crouches, then lets go.
    if (off > 0.12) frog.age = Math.min(frog.age, frog.until * 0.3);
    const crouch = THREE.MathUtils.clamp(frog.age / frog.until, 0, 1);
    frog.dip = approach(frog.dip, crouch * 0.035, 20, dt);
    frog.dipSpeed = 0;
    this.settleOn(dt, frog, SIT_PITCH + crouch * 0.1, false);
    this.relax(dt, frog, 0, 0, 0, 12);
    if (frog.age >= frog.until) this.takeOff(world, frog);
  }

  private takeOff(world: FaunaWorld, frog: Frog): void {
    const { goal, next, from } = frog;
    if (goal.pad >= 0) {
      world.foliage.pressPad(goal.pad, frog.pos.x - Math.sin(frog.yaw) * 0.1, frog.pos.z - Math.cos(frog.yaw) * 0.1, 0.9);
      const pad = world.foliage.pads[goal.pad];
      world.events.onSplash(pad.x, pad.z, { size: 0.7, strength: 0.022, durationScale: 0.45 }, 0, false);
      this.perches.padSitters[goal.pad] = null;
    }
    if (goal.boulder) goal.boulder.sitter = null;
    from.copy(frog.pos);
    this.landingOf(world, frog);
    const reach = Math.hypot(this.landing.x - from.x, this.landing.z - from.z);
    const top = Math.max(from.y, this.landing.y) + 0.05 + reach * CFG.leapArch * (next.pad < 0 && !next.boulder ? 0.55 : 1);
    frog.leapSpeed = Math.sqrt(2 * CFG.gravity * (top - from.y));
    frog.leapTime = frog.leapSpeed / CFG.gravity + Math.sqrt((2 * (top - this.landing.y)) / CFG.gravity);
    clearGoal(goal);
    this.enter(frog, 'leap');
  }

  /** Where the middle of the frog ends up (`landing`), on a slope with `normal`. */
  private landingOf(world: FaunaWorld, frog: Frog): void {
    const { next } = frog;
    if (next.pad < 0 && !next.boulder) {
      this.normal.set(0, 1, 0);
      this.landing.set(next.x, -0.03, next.z);
      return;
    }
    this.seatOf(world, frog, next);
    this.landing.copy(this.point).addScaledVector(this.normal, SIT_HEIGHT * frog.size);
  }

  private leap(dt: number, world: FaunaWorld, frog: Frog): void {
    const { from, pos, vel, next, pose } = frog;
    const toWater = next.pad < 0 && !next.boulder;
    const t = Math.min(frog.age, frog.leapTime);
    const share = t / frog.leapTime;
    this.landingOf(world, frog);
    const { landing } = this;
    vel.x = (landing.x - from.x) / frog.leapTime;
    vel.z = (landing.z - from.z) / frog.leapTime;
    vel.y = frog.leapSpeed - CFG.gravity * t;
    const fall = from.y + frog.leapSpeed * t - 0.5 * CFG.gravity * t * t;
    const end = from.y + frog.leapSpeed * frog.leapTime - 0.5 * CFG.gravity * frog.leapTime ** 2;
    pos.set(from.x + vel.x * t, fall + (landing.y - end) * share, from.z + vel.z * t);

    // Shoots off stretched out, then draws up its legs and reaches for the landing.
    const flat = Math.hypot(vel.x, vel.z);
    const nose = Math.atan2(vel.y, flat) * 0.75;
    const settle = toWater ? 0 : THREE.MathUtils.smoothstep(share, 0.68, 1);
    const heading = Math.atan2(vel.x, vel.z);
    frog.yaw += turnBetween(frog.yaw, heading) * Math.min(1, dt * 10);
    this.normal.lerp(UP, 1 - settle).normalize();
    layOn(this.target, this.normal, frog.yaw, THREE.MathUtils.lerp(nose, SIT_PITCH, settle));
    frog.quaternion.slerp(this.target, 1 - Math.exp(-dt * (10 + settle * 20)));
    const legs = toWater ? 1 - 0.25 * share : 1 - THREE.MathUtils.smoothstep(share, 0.42, 0.95);
    const arms = toWater
      ? -1 + THREE.MathUtils.smoothstep(share, 0.55, 1) * 1.6
      : -1 + 2 * THREE.MathUtils.smoothstep(share, 0.38, 0.75) - THREE.MathUtils.smoothstep(share, 0.9, 1);
    pose.stretch = approach(pose.stretch, legs, share < 0.3 ? 38 : 24, dt);
    pose.reach = approach(pose.reach, arms, 20, dt);
    pose.sprawl = approach(pose.sprawl, 0, 20, dt);
    pose.step[0] = approach(pose.step[0], 0, 20, dt);
    pose.step[1] = approach(pose.step[1], 0, 20, dt);
    frog.dip = approach(frog.dip, 0, 20, dt);

    if (toWater && pos.y < 0.03 && vel.y < 0) this.splashIn(world, frog);
    else if (t >= frog.leapTime) this.land(world, frog);
  }

  private land(world: FaunaWorld, frog: Frog): void {
    this.claim(frog, frog.next);
    clearGoal(frog.next);
    this.sitDown(world, frog);
    const { pad } = frog.goal;
    if (pad >= 0) {
      world.foliage.pressPad(pad, frog.pos.x + Math.sin(frog.yaw) * 0.07, frog.pos.z + Math.cos(frog.yaw) * 0.07, 1.5);
      const { x, z } = world.foliage.pads[pad];
      world.events.onSplash(x, z, { size: 0.8, strength: 0.034, durationScale: 0.5 }, 0.05, false);
    }
    frog.dipSpeed = 0.9;
  }

  private splashIn(world: FaunaWorld, frog: Frog): void {
    const { pos, vel } = frog;
    world.events.onSplash(pos.x, pos.z, CFG.splash, 0.22, false);
    world.events.onBubbles(pos.x, pos.z, 0.9);
    world.events.onPlop(pos.x, pos.z, 0.85);
    vel.multiplyScalar(0.62);
    frog.wet = 1;
    frog.kick = 0.35;
    frog.depth = Math.max(CFG.swimDepth * (1 + Math.random() * 1.3), world.habitat.floorHeightAt(pos.x, pos.z) + 0.2);
    this.chooseExit(world, frog);
    this.enter(frog, 'swim', 3 + Math.random() * 6);
  }

  // --- In the water -----------------------------------------------------------------------

  /** The perch it will climb next, not too close to where it dived in. */
  private chooseExit(world: FaunaWorld, frog: Frog): void {
    clearGoal(frog.next);
    this.listPerches(world, frog.pos.x, frog.pos.z, Infinity);
    const { options } = this;
    if (options.length === 0) return;
    let best = Infinity;
    let pick = options[0];
    for (const option of options) {
      const away = Math.hypot(this.goalX(world, option) - frog.pos.x, this.goalZ(world, option) - frog.pos.z);
      const score = Math.abs(away - 1.6) * (0.5 + Math.random());
      if (score < best) {
        best = score;
        pick = option;
      }
    }
    frog.next.pad = pick.pad;
    frog.next.boulder = pick.boulder;
    if (pick.pad >= 0) this.perches.padSitters[pick.pad] = frog;
    if (pick.boulder) pick.boulder.sitter = frog;
  }

  /** Where it waits in the water before it hops up on its next perch (written to `next.x`, `next.z`). */
  private waitingPlace(world: FaunaWorld, frog: Frog): void {
    const { next, pos } = frog;
    if (next.boulder?.frog) {
      const perch = next.boulder.frog;
      next.x = perch.waterX + Math.sin(perch.outward) * 0.32;
      next.z = perch.waterZ + Math.cos(perch.outward) * 0.32;
    } else if (next.pad >= 0) {
      const pad = world.foliage.pads[next.pad];
      const dx = pos.x - pad.x;
      const dz = pos.z - pad.z;
      const dist = Math.hypot(dx, dz) || 1;
      next.x = pad.x + (dx / dist) * (pad.radius + 0.26);
      next.z = pad.z + (dz / dist) * (pad.radius + 0.26);
    }
  }

  private swim(dt: number, world: FaunaWorld, frog: Frog): void {
    const { pos, vel, next, pose, size } = frog;
    const { habitat, foliage } = world;
    const padGone = next.pad >= 0 && foliage.padInset(next.pad) < 0.25;
    if (padGone || (next.pad < 0 && !next.boulder)) {
      if (next.pad >= 0) this.perches.padSitters[next.pad] = null;
      this.chooseExit(world, frog);
    }
    this.waitingPlace(world, frog);
    const out = this.steer;
    const dx = next.x - pos.x;
    const dz = next.z - pos.z;
    const away = Math.hypot(dx, dz) || 1e-3;
    out.x = dx / away;
    out.z = dz / away;
    steerClear(world, pos.x, pos.y, pos.z, Math.sin(frog.yaw), Math.cos(frog.yaw), 0.24, out);
    giveWayToKoi(world, pos.x, pos.y, pos.z, 0.3, out);

    // Kick, glide stretched out, draw the legs up again.
    const near = away < 0.3;
    frog.kick += dt;
    const every = near ? 2.6 : 1.05;
    if (frog.kick > every) frog.kick = 0;
    const thrust = frog.kick < 0.2 ? 1 : 0;
    const stretch = frog.kick < 0.55 * every ? THREE.MathUtils.smoothstep(frog.kick, 0, 0.17) : 1 - THREE.MathUtils.smoothstep(frog.kick, 0.55 * every, every);
    pose.stretch = approach(pose.stretch, stretch, 30, dt);
    pose.reach = approach(pose.reach, -0.9, 6, dt);
    pose.sprawl = approach(pose.sprawl, near ? 0.35 : 0, 4, dt);
    pose.step[0] = approach(pose.step[0], 0, 8, dt);
    pose.step[1] = approach(pose.step[1], 0, 8, dt);

    const wishYaw = Math.atan2(out.x, out.z);
    frog.yaw += THREE.MathUtils.clamp(turnBetween(frog.yaw, wishYaw) * Math.min(1, dt * 4), -3.2 * dt, 3.2 * dt);
    const push = thrust * CFG.swimSpeed * 5.5 * dt * Math.min(1, 0.25 + away * 0.8);
    vel.x += Math.sin(frog.yaw) * push;
    vel.z += Math.cos(frog.yaw) * push;
    const drag = Math.exp(-dt * 1.35);
    vel.x *= drag;
    vel.z *= drag;
    // Stones it brushes against stop it.
    const wall = Math.hypot(out.x, out.z);
    if (wall > 1.6) {
      const ox = out.x / wall;
      const oz = out.z / wall;
      const into = -(vel.x * ox + vel.z * oz);
      if (into > -0.12) {
        vel.x += ox * (into + 0.12) * Math.min(1, dt * 8);
        vel.z += oz * (into + 0.12) * Math.min(1, dt * 8);
      }
    }
    const rising = frog.age > frog.until && near;
    const floor = habitat.floorHeightAt(pos.x, pos.z) + size * 0.4;
    // Boulders slope outwards under water: up along them, not into them.
    const depth = frog.next.boulder ? Math.max(frog.depth, -0.14 - away * 0.35) : frog.depth;
    const wishY = rising ? FLOAT_HEIGHT * size : Math.min(Math.max(depth, floor), -0.14);
    vel.y = approach(vel.y, THREE.MathUtils.clamp((wishY - pos.y) * 2.4, -0.9, 0.42), 4, dt);
    this.before.copy(pos);
    pos.addScaledVector(vel, dt);
    keepOffBoulders(habitat, this.before, pos, 0.07, dt);

    const going = Math.hypot(vel.x, vel.z);
    const nose = THREE.MathUtils.clamp(Math.atan2(vel.y, going + 0.25), -0.7, 0.6);
    layOn(this.target, UP, frog.yaw, nose);
    frog.quaternion.slerp(this.target, 1 - Math.exp(-dt * 6));
    frog.wet = 1;
    if (rising && Math.abs(pos.y - wishY) < 0.02) {
      // The eyes break the surface without a sound: one faint ring.
      world.events.onSplash(pos.x, pos.z, { size: 0.5, strength: 0.012, durationScale: 0.5 }, 0, true);
      this.enter(frog, 'float', randomIn(CFG.floatTime));
    }
    // Pondering too long: any other perch will do.
    if (frog.age > 40) {
      this.release(frog.next, frog);
      this.enter(frog, 'swim', 1);
    }
  }

  private float(dt: number, world: FaunaWorld, frog: Frog, lively: number): void {
    const { pos, vel, next, size } = frog;
    this.waitingPlace(world, frog);
    const drag = Math.exp(-dt * 1.6);
    const out = this.steer;
    out.x = THREE.MathUtils.clamp(next.x - pos.x, -0.3, 0.3) * 0.25;
    out.z = THREE.MathUtils.clamp(next.z - pos.z, -0.3, 0.3) * 0.25;
    giveWayToKoi(world, pos.x, pos.y, pos.z, 0.25, out);
    vel.x = vel.x * drag + out.x * dt * 0.6;
    vel.z = vel.z * drag + out.z * dt * 0.6;
    const bob = FLOAT_HEIGHT * size + 0.006 * wander(world.time * 0.5, frog.lane);
    vel.y = 0;
    pos.x += vel.x * dt;
    pos.z += vel.z * dt;
    pos.y = approach(pos.y, bob, 3, dt);
    const facing = Math.atan2(this.goalX(world, next) - pos.x, this.goalZ(world, next) - pos.z);
    const wait = frog.until * (1 - 0.35 * lively);
    // It turns to its perch just before it hops.
    if (frog.age > wait - 1.4) frog.yaw += turnBetween(frog.yaw, facing) * Math.min(1, dt * 3);
    layOn(this.target, UP, frog.yaw + 0.08 * wander(world.time * 0.3, frog.lane + 1), FLOAT_PITCH);
    frog.quaternion.slerp(this.target, 1 - Math.exp(-dt * 4));
    this.relax(dt, frog, 0.25 + 0.12 * wander(world.time * 0.4, frog.lane + 2), 0, 0.85, 4);

    if (frog.fright >= 0) {
      frog.fright -= dt;
      if (frog.fright >= 0) return;
      // Ducks under with one kick.
      frog.kick = 0;
      frog.depth = CFG.swimDepth * (1.6 + Math.random());
      vel.y = -0.35;
      frog.yaw += (Math.random() - 0.5) * 0.8;
      this.release(next, frog);
      world.events.onSplash(pos.x, pos.z, { size: 0.6, strength: 0.03, durationScale: 0.6 }, 0.05, false);
      this.enter(frog, 'swim', 5 + Math.random() * 6);
      return;
    }
    if (frog.age < wait) return;
    const lost = next.pad >= 0 && world.foliage.padInset(next.pad) < 0.25;
    const reach = Math.hypot(this.goalX(world, next) - pos.x, this.goalZ(world, next) - pos.z);
    if (lost || (next.pad < 0 && !next.boulder) || reach > CFG.leapReach) {
      this.release(next, frog);
      this.enter(frog, 'swim', 1);
      return;
    }
    // Hops out of the water with a kick.
    frog.from.copy(pos);
    this.landingOf(world, frog);
    const top = this.landing.y + 0.1 + reach * 0.24;
    frog.leapSpeed = Math.sqrt(2 * CFG.gravity * (top - pos.y));
    frog.leapTime = frog.leapSpeed / CFG.gravity + Math.sqrt((2 * (top - this.landing.y)) / CFG.gravity);
    world.events.onSplash(pos.x, pos.z, { size: 0.7, strength: 0.045, durationScale: 0.7 }, 0.08, false);
    world.events.onPlop(pos.x, pos.z, 0.4);
    this.enter(frog, 'leap');
  }

  // --- Perches ----------------------------------------------------------------------------

  /** Fills `options` with the free perches within `reach` of (x, z). */
  private listPerches(world: FaunaWorld, x: number, z: number, reach: number): void {
    const { options, perches } = this;
    const { pads } = world.foliage;
    options.length = 0;
    pads.forEach((pad, i) => {
      if (perches.padSitters[i] || pad.radius < CFG.minPadRadius || world.foliage.padInset(i) < 0.3) return;
      const dist = Math.hypot(pad.x - x, pad.z - z);
      if (dist < reach && dist > 0.3) options.push({ pad: i, boulder: null, x: 0, z: 0 });
    });
    for (const boulder of perches.boulders) {
      if (boulder.sitter || !boulder.frog) continue;
      const { position } = boulder.frog;
      const dist = Math.hypot(position.x - x, position.z - z);
      if (dist < reach && dist > 0.3) options.push({ pad: -1, boulder, x: 0, z: 0 });
    }
  }

  private claim(frog: Frog, goal: Readonly<Goal>): void {
    frog.goal.pad = goal.pad;
    frog.goal.boulder = goal.boulder;
    if (goal.pad >= 0) this.perches.padSitters[goal.pad] = frog;
    if (goal.boulder) goal.boulder.sitter = frog;
  }

  private release(goal: Goal, frog: Frog): void {
    if (goal.pad >= 0 && this.perches.padSitters[goal.pad] === frog) this.perches.padSitters[goal.pad] = null;
    if (goal.boulder?.sitter === frog) goal.boulder.sitter = null;
    clearGoal(goal);
  }

  private sitDown(world: FaunaWorld, frog: Frog): void {
    if (frog.goal.pad >= 0) frog.padYaw = frog.yaw - world.foliage.pads[frog.goal.pad].yaw;
    frog.yawGoal = frog.yaw;
    const lively = Math.min(1, Math.max(world.night * 0.9, world.rain * 1.3));
    const calm = randomIn(CFG.sitTimeCalm);
    this.enter(frog, 'sit', calm + (randomIn(CFG.sitTimeActive) - calm) * lively);
  }

  private goalX(world: FaunaWorld, goal: Readonly<Goal>): number {
    if (goal.boulder?.frog) return goal.boulder.frog.position.x;
    return goal.pad >= 0 ? world.foliage.pads[goal.pad].x : goal.x;
  }

  private goalZ(world: FaunaWorld, goal: Readonly<Goal>): number {
    if (goal.boulder?.frog) return goal.boulder.frog.position.z;
    return goal.pad >= 0 ? world.foliage.pads[goal.pad].z : goal.z;
  }

  /** The spot the frog sits on: writes `point` and `normal`. */
  private seatOf(world: FaunaWorld, frog: Frog, goal: Readonly<Goal>): void {
    if (goal.boulder?.frog) {
      this.point.copy(goal.boulder.frog.position);
      this.normal.copy(goal.boulder.frog.normal);
      return;
    }
    const { mesh } = world.foliage.pads[goal.pad];
    // Off the middle, away from the pad's notch and its bud (both towards +x).
    const lx = -0.13;
    const lz = 0.05 * Math.sin(frog.lane * 7);
    this.point.set(lx, 0.004, lz).applyQuaternion(mesh.quaternion).multiplyScalar(mesh.scale.x).add(mesh.position);
    this.normal.copy(UP).applyQuaternion(mesh.quaternion);
  }

  /** Turns on the spot in small steps, legs working in turn. */
  private shuffle(dt: number, world: FaunaWorld, frog: Frog, rate: number): void {
    const off = turnBetween(frog.yaw, frog.yawGoal);
    const { step } = frog.pose;
    if (Math.abs(off) < 0.03) {
      step[0] = approach(step[0], 0, 10, dt);
      step[1] = approach(step[1], 0, 10, dt);
      return;
    }
    // Steps, not a turntable.
    const beat = Math.sin(world.time * (6 + rate * 1.6) + frog.lane);
    const turn = Math.sign(off) * Math.min(Math.abs(off), rate * dt * (0.35 + 0.9 * Math.max(0, beat)));
    frog.yaw += turn;
    if (frog.goal.pad >= 0) frog.padYaw += turn;
    step[0] = approach(step[0], 0.16 * Math.max(0, beat), 16, dt);
    step[1] = approach(step[1], 0.16 * Math.max(0, -beat), 16, dt);
  }

  /** Holds the body on `point`, sprung on its legs. */
  private settleOn(dt: number, frog: Frog, pitch: number, springy = true): void {
    if (springy) {
      frog.dipSpeed += (-frog.dip * 420 - frog.dipSpeed * 26) * dt;
      frog.dip = THREE.MathUtils.clamp(frog.dip + frog.dipSpeed * dt, -0.02, 0.06);
    }
    layOn(this.target, this.normal, frog.yaw, pitch);
    frog.quaternion.slerp(this.target, 1 - Math.exp(-dt * 16));
    this.landing.copy(this.point).addScaledVector(this.normal, (SIT_HEIGHT - frog.dip) * frog.size);
    // Straight after a landing it is already there: this only takes out rounding.
    frog.pos.lerp(this.landing, 1 - Math.exp(-dt * 30));
  }

  private relax(dt: number, frog: Frog, stretch: number, reach: number, sprawl: number, rate: number): void {
    const { pose } = frog;
    pose.stretch = approach(pose.stretch, stretch, rate, dt);
    pose.reach = approach(pose.reach, reach, rate, dt);
    pose.sprawl = approach(pose.sprawl, sprawl, rate, dt);
  }

  // --- Voice and drawing ------------------------------------------------------------------

  private call(dt: number, world: FaunaWorld, frog: Frog, lively: number): void {
    const { pose } = frog;
    if (frog.calling > 0) {
      frog.calling -= dt / croakEvery(frog.voice);
      const pulse = 0.55 + 0.45 * Math.sin(Math.max(frog.calling, 0) * Math.PI * 2);
      pose.sacs = approach(pose.sacs, frog.calling > 0 ? pulse : 0, 26, dt);
      return;
    }
    pose.sacs = approach(pose.sacs, 0, 5, dt);
    if (frog.state !== 'sit' && frog.state !== 'float') return;
    frog.callIn -= dt;
    if (frog.callIn > 0) return;
    const mild = mildEvening(world);
    const croaks = 2 + Math.floor(Math.random() * (4 - mild));
    frog.calling = croaks;
    frog.callIn = this.nextCall(lively) / (1 + CFG.springEvening * mild);
    world.events.onFrogCall(frog.pos.x, frog.pos.z, frog.voice, croaks);
    // Another may answer.
    for (const other of this.frogs) {
      if (other !== frog && other.who < this.active && Math.random() < 0.35) {
        other.callIn = Math.min(other.callIn, 1.4 + Math.random() * 3);
      }
    }
  }

  private nextCall(lively: number): number {
    const mean = THREE.MathUtils.lerp(CFG.callEvery[1], CFG.callEvery[0], lively);
    return mean * (0.45 + Math.random() * 1.1);
  }

  private draw(world: FaunaWorld, frog: Frog, shadows: FaunaShadows): void {
    const { pos, size, yaw, state } = frog;
    this.frame.compose(pos, frog.quaternion, this.scale.setScalar(size));
    poseFrog(this.bones, this.frame, frog.pose);
    this.skin.pose(frog.who, this.bones);
    this.skin.setWet(frog.who, frog.wet);
    const length = size * (0.95 + frog.pose.stretch * 0.5);
    if (state === 'sit' || state === 'ready') {
      this.seatOf(world, frog, frog.goal);
      shadows.addContact(this.point, this.normal, yaw, size * 1.5, size * 1.5, 0.03, 0.75);
      return;
    }
    if (state === 'leap') {
      const share = frog.age / frog.leapTime;
      if (share > 0.7 && (frog.next.pad >= 0 || frog.next.boulder)) {
        this.seatOf(world, frog, frog.next);
        const height = Math.max(0, pos.y - this.point.y - SIT_HEIGHT * size);
        shadows.addContact(this.point, this.normal, yaw, length * 1.3, size * 1.3, height + 0.03, 0.75 * THREE.MathUtils.smoothstep(share, 0.7, 0.96));
      }
    }
    shadows.addFloor(world, pos.x, pos.y, pos.z, yaw, length * 1.1, size * 0.7, 0.5);
  }
}

/** How far it is a dry spring evening or night (0..1): the frogs' own season. */
function mildEvening(world: FaunaWorld): number {
  return world.spring * THREE.MathUtils.smoothstep(world.night, 0.1, 0.5) * Math.max(0, 1 - world.rain * 4);
}

const UP = new THREE.Vector3(0, 1, 0);
