import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { pondFrustumCenterZAtY, pondHalfWidthAtZ, pondViewScaleAtY, pondXZFromNorm } from '../utils/pondFrustum';
import { wander } from '../utils/wander';
import { DragonflyView, type DragonflyPose } from './DragonflyView';
import type { FaunaLight } from './faunaShading';
import type { FaunaShadows } from './FaunaShadows';
import { approach, canopyEdge, randomIn, turnBetween, viewInsetAtHeight, type FaunaWorld } from './faunaWorld';
import { Perches } from './perches';

const CFG = POND_CONFIG.fauna.dragonflies;
const BRANCHES = POND_CONFIG.foliage.branches;
const BEATS_PER_SECOND = 31;
/** From here up, among the heights of the overhanging boughs, it keeps clear of them. */
const CANOPY_LOW = BRANCHES.heightMin - 0.5;

type Flight = 'away' | 'fly' | 'hover' | 'perch' | 'dip';

interface Dragonfly extends DragonflyPose {
  readonly who: number;
  readonly lane: number;
  readonly vel: THREE.Vector3;
  /** Where it hovers, dips its tail or sits down (`homing`). */
  readonly goal: THREE.Vector3;
  state: Flight;
  age: number;
  until: number;
  homing: boolean;
  /** Direction it flies in, what is left of a sudden turn, and seconds to the next one. */
  course: number;
  veer: number;
  nextVeer: number;
  /** Speed over the water (slower in world units the closer it is to the lens). */
  pace: number;
  /** Height it is making for, and seconds it will stay around there. */
  level: number;
  levelFor: number;
  /** The one it is after, and for how long. */
  prey: Dragonfly | null;
  chaseFor: number;
  /** Seconds until it minds the others again. */
  calm: number;
  yaw: number;
  yawGoal: number;
  pitch: number;
  roll: number;
  phase: number;
  beat: number;
  still: number;
  curl: number;
  /** Perch it flies to or sits on: pad with a lotus bud, or a boulder. */
  pad: number;
  boulder: number;
  /** Tail dips left before it flies on. */
  dips: number;
  leaving: boolean;
}

/**
 * Dragonflies over the pond on dry, light days without much wind. They never fly straight: a course
 * that keeps wandering, sudden turns, uneven speed and short stops make up the path, which leads
 * from just over the water up towards the viewer, beside the boughs, and gradually down again. On the way they hover,
 * chase each other, dip their tails into the water and rest on the lotus buds and boulders. When
 * the weather turns or the sun gets low they fly off.
 */
export class Dragonflies {
  public readonly view: DragonflyView;
  private readonly flies: Dragonfly[] = [];
  /** The ones in the air or on a perch, lowest first. */
  private readonly out: Dragonfly[] = [];
  private readonly spot = { x: 0, z: 0 };
  private readonly wish = new THREE.Vector3();
  private readonly tip = new THREE.Vector3();
  /** Where a place at some height appears on the screen (±1 at the edges). */
  private readonly seen = { u: 0, v: 0 };

  constructor(
    private readonly perches: Perches,
    shading: UnderwaterShadingUniforms,
    light: FaunaLight,
    hdr: boolean,
    samples: number,
  ) {
    this.view = new DragonflyView(shading, light, hdr, samples);
    for (let i = 0; i < Math.max(...CFG.count); i++) {
      this.flies.push({
        who: i,
        size: THREE.MathUtils.lerp(CFG.size[0], CFG.size[1], (i * 0.618) % 1),
        lane: 500 + i * 11,
        pos: new THREE.Vector3(0, 1, -40),
        vel: new THREE.Vector3(),
        goal: new THREE.Vector3(),
        state: 'away',
        age: 0,
        until: 1 + i * 5 * Math.random(),
        homing: false,
        course: 0,
        veer: 0,
        nextVeer: 1,
        pace: CFG.cruiseSpeed,
        level: 1,
        levelFor: 0,
        prey: null,
        chaseFor: 0,
        calm: 3,
        yaw: 0,
        yawGoal: 0,
        pitch: 0,
        roll: 0,
        phase: Math.random() * 6,
        beat: 1,
        still: 0,
        curl: 0,
        pad: -1,
        boulder: -1,
        dips: 0,
        leaving: false,
      });
    }
  }

  /** How many are out in this weather and light (0 .. all). */
  private static wanted(world: FaunaWorld): number {
    if (world.rain > CFG.rainMax || world.wind > CFG.windMax) return 0;
    const wide = world.bounds.halfWidth > world.bounds.halfHeight ? 1 : 0;
    const light = THREE.MathUtils.smoothstep(world.sunElevation, CFG.sunFrom, CFG.sunFull);
    return light <= 0 ? 0 : Math.ceil(CFG.count[wide] * light * (1 - 0.6 * world.cloud));
  }

  /** The boulders have been laid out anew. */
  public settle(world: FaunaWorld): void {
    for (const fly of this.flies) {
      fly.boulder = -1;
      fly.pad = -1;
      fly.homing = false;
      if (fly.state === 'perch') this.hover(world, fly, 0.5);
    }
  }

  /** Winter: there are none. They fly in again once `update()` goes on. */
  public sleep(): void {
    for (const fly of this.flies) {
      fly.boulder = -1;
      fly.pad = -1;
      fly.homing = false;
      fly.leaving = false;
      fly.prey = null;
      fly.dips = 0;
      this.enter(fly, 'away', 2 + fly.who * 5);
    }
    this.view.begin();
    this.view.end();
  }

  /** A splash close by puts a resting one up. */
  public startle(x: number, z: number, reach: number): void {
    for (const fly of this.flies) {
      if (fly.state === 'perch' && Math.hypot(fly.pos.x - x, fly.pos.z - z) < reach + 0.4) fly.until = fly.age;
    }
  }

  public update(dt: number, world: FaunaWorld, shadows: FaunaShadows): void {
    const wanted = Dragonflies.wanted(world);
    const { out, view } = this;
    out.length = 0;
    for (const fly of this.flies) {
      fly.age += dt;
      if (fly.who >= wanted && !fly.leaving && fly.state !== 'away') this.flyOff(world, fly);
      this.decide(world, fly, wanted);
      if (fly.state === 'away') continue;
      if (fly.state === 'perch') this.sit(dt, fly);
      else this.fly(dt, world, fly);
      let at = out.length;
      while (at > 0 && out[at - 1].pos.y > fly.pos.y) at--;
      out.splice(at, 0, fly);
    }
    view.begin();
    for (const fly of out) {
      view.add(world.bounds, fly.who, fly);
      this.castShadow(world, fly, shadows);
    }
    view.end();
  }

  public dispose(): void {
    this.view.dispose();
  }

  private enter(fly: Dragonfly, state: Flight, until: number): void {
    fly.state = state;
    fly.age = 0;
    fly.until = until;
  }

  /** Stops where its speed carries it. */
  private hover(world: FaunaWorld, fly: Dragonfly, seconds: number): void {
    fly.goal.copy(fly.pos).addScaledVector(fly.vel, 0.12);
    fly.homing = false;
    fly.goal.y = Math.max(fly.goal.y, this.ground(world, fly));
    fly.yawGoal = fly.yaw + (Math.random() - 0.5) * 1.2;
    this.enter(fly, 'hover', seconds);
  }

  private decide(world: FaunaWorld, fly: Dragonfly, wanted: number): void {
    switch (fly.state) {
      case 'away':
        if (fly.who < wanted && fly.age > fly.until) this.flyIn(world, fly);
        return;
      case 'fly': {
        const { pos } = fly;
        if (fly.leaving) {
          if (viewInsetAtHeight(world.bounds, pos.x, pos.y, pos.z) < -0.35 / pondViewScaleAtY(world.bounds, pos.y)) {
            fly.leaving = false;
            this.enter(fly, 'away', randomIn(CFG.awayTime));
          }
          return;
        }
        if (fly.homing) {
          // Its bud has drifted off, or it cannot get there: something else, then.
          if ((fly.pad >= 0 && !this.budOf(world, fly)) || fly.age > 25) return this.next(world, fly);
          const left = pos.distanceTo(fly.goal);
          if (fly.dips > 0) {
            if (left < 0.12) this.enter(fly, 'dip', 0);
          } else if (left < 0.035) {
            fly.yawGoal = fly.yaw;
            this.enter(fly, 'perch', randomIn(CFG.perchTime));
          }
          return;
        }
        this.meet(fly);
        if (fly.age < fly.until || fly.prey) return;
        // Still climbing or sinking: at most a short stop on the way.
        if (Math.abs(fly.level - pos.y) > 0.8) {
          if (Math.random() < 0.4) this.hover(world, fly, 0.3 + Math.random() * 0.9);
          else this.enter(fly, 'fly', randomIn(CFG.flyTime));
        } else if (Math.random() < 0.6) this.hover(world, fly, randomIn(CFG.hoverTime));
        else this.next(world, fly);
        return;
      }
      case 'hover':
        this.meet(fly);
        if (fly.age < fly.until) return;
        if (Math.abs(fly.level - fly.pos.y) > 0.8) this.setOff(fly);
        else this.next(world, fly);
        return;
      case 'perch':
        if (fly.age > fly.until || (fly.pad >= 0 && !this.budOf(world, fly))) this.next(world, fly);
        return;
      case 'dip':
        this.dip(world, fly);
        return;
    }
  }

  /** Another one comes too close: off after it. */
  private meet(fly: Dragonfly): void {
    if (fly.calm > 0 || fly.homing || fly.leaving || fly.pos.y > CANOPY_LOW) return;
    for (const other of this.flies) {
      if (other === fly || other.calm > 0 || other.leaving || (other.state !== 'fly' && other.state !== 'hover')) continue;
      if (fly.pos.distanceTo(other.pos) > 0.75) continue;
      fly.prey = other;
      fly.chaseFor = 1.2 + Math.random() * 2.4;
      fly.calm = fly.chaseFor + randomIn(CFG.chaseEvery);
      other.calm = fly.chaseFor + randomIn(CFG.chaseEvery);
      fly.pace = CFG.dartSpeed;
      this.enter(fly, 'fly', 0);
      if (other.homing) return;
      // It bolts.
      other.pace = CFG.dartSpeed * 1.08;
      other.course = Math.atan2(other.pos.x - fly.pos.x, other.pos.z - fly.pos.z);
      other.chaseFor = fly.chaseFor;
      this.enter(other, 'fly', fly.chaseFor);
      return;
    }
  }

  /** The lotus bud it is heading for or sits on, while that is in view: written to `goal`. */
  private budOf(world: FaunaWorld, fly: Dragonfly): boolean {
    if (!world.foliage.budTip(fly.pad, this.tip) || world.foliage.padInset(fly.pad) < 0.1) return false;
    fly.goal.copy(this.tip);
    fly.goal.y += 0.09 * fly.size;
    return true;
  }

  /** Comes in over an edge of the view, low over the water or high up beside the boughs. */
  private flyIn(world: FaunaWorld, fly: Dragonfly): void {
    const { bounds } = world;
    const { pos } = fly;
    const close = Math.random() < CFG.nearChance && !this.anyNear(fly);
    pos.y = close ? randomIn(CFG.near) : randomIn(CFG.mid);
    const scale = pondViewScaleAtY(bounds, pos.y);
    // Under the boughs or from the right, the far edge or the near one.
    const across = Math.random() < 0.6;
    const side = Math.random() < 0.3 && !(across && close) ? -1 : 1;
    const leftmost = close ? canopyEdge(bounds) + 0.2 : -0.4;
    pondXZFromNorm(bounds, across ? side : THREE.MathUtils.lerp(leftmost, 0.8, Math.random()), across ? Math.random() * 1.4 - 0.7 : side, this.spot);
    const beyond = 0.3 / scale;
    pos.x = (this.spot.x + (across ? side * beyond : 0)) * scale;
    pos.z = (this.spot.z + (across ? 0 : side * beyond)) * scale + pondFrustumCenterZAtY(bounds, pos.y);
    fly.pad = -1;
    fly.boulder = -1;
    fly.dips = 0;
    fly.homing = false;
    fly.prey = null;
    fly.chaseFor = 0;
    fly.level = close ? pos.y : randomIn(CFG.low);
    fly.levelFor = randomIn(CFG.nearTime);
    this.setOff(fly);
    fly.course = Math.atan2(-pos.x, pondFrustumCenterZAtY(bounds, pos.y) - pos.z) + (Math.random() - 0.5) * 0.8;
    fly.yaw = fly.yawGoal = fly.course;
    fly.vel.set(Math.sin(fly.course), 0, Math.cos(fly.course)).multiplyScalar(fly.pace * nearPace(scale));
  }

  private flyOff(world: FaunaWorld, fly: Dragonfly): void {
    fly.leaving = true;
    fly.pad = -1;
    fly.boulder = -1;
    fly.dips = 0;
    fly.homing = false;
    fly.prey = null;
    const { pos } = fly;
    // Over the nearest edge that is not under the boughs.
    this.locate(world, pos);
    const { u, v } = this.seen;
    fly.course = Math.abs(v) > Math.abs(u) ? (v < 0 ? Math.PI : 0) : (u < -0.5 && pos.y < CANOPY_LOW ? -1 : 1) * (Math.PI / 2);
    fly.pace = CFG.dartSpeed * 0.7;
    fly.level = pos.y < CANOPY_LOW ? Math.min(CANOPY_LOW, pos.y + 1) : pos.y;
    this.enter(fly, 'fly', 0);
  }

  /** Flies on: a new direction and speed, towards the height it has in mind. */
  private setOff(fly: Dragonfly): void {
    fly.course = fly.yaw + (Math.random() - 0.5) * 2.6;
    fly.pace = Math.random() < 0.35 ? CFG.dartSpeed : CFG.cruiseSpeed;
    fly.nextVeer = randomIn(CFG.veerEvery);
    this.enter(fly, 'fly', randomIn(CFG.flyTime));
  }

  private anyNear(fly: Dragonfly): boolean {
    return this.flies.some((other) => other !== fly && other.state !== 'away' && Math.max(other.level, other.pos.y) > CANOPY_LOW);
  }

  /** Next: a perch, a place to dip, another height, or more of the same. */
  private next(world: FaunaWorld, fly: Dragonfly): void {
    fly.pad = -1;
    fly.boulder = -1;
    fly.dips = 0;
    fly.homing = false;
    const settled = fly.levelFor > 0;
    if (!settled) {
      // From up there it always comes down; from the water it goes up now and then.
      const high = fly.pos.y > CANOPY_LOW;
      const dice = Math.random();
      if (!high && dice < CFG.nearChance && !this.anyNear(fly)) {
        fly.level = randomIn(CFG.near);
        fly.levelFor = randomIn(CFG.nearTime);
      } else {
        fly.level = randomIn(dice > 1 - CFG.midChance ? CFG.mid : CFG.low);
        fly.levelFor = randomIn(CFG.levelTime);
      }
    }
    this.setOff(fly);
    if (fly.level > CANOPY_LOW || (settled && fly.pos.y > CANOPY_LOW)) return;
    if (Math.random() < CFG.perchChance && this.findPerch(world, fly)) {
      fly.homing = true;
      return;
    }
    if (Math.random() >= CFG.dipChance) return;
    pondXZFromNorm(world.bounds, Math.random() * 1.5 - 0.7, (Math.random() * 2 - 1) * 0.8, this.spot);
    if (!Perches.isOpenWater(world, this.spot.x, this.spot.z, 0.2)) return;
    fly.goal.set(this.spot.x, 0.34, this.spot.z);
    fly.dips = 1 + Math.floor(Math.random() * 3);
    fly.homing = true;
  }

  private findPerch(world: FaunaWorld, fly: Dragonfly): boolean {
    const taken = (pad: number, boulder: number): boolean =>
      this.flies.some((other) => other !== fly && ((pad >= 0 && other.pad === pad) || (boulder >= 0 && other.boulder === boulder)));
    const pads = world.foliage.pads.length;
    const { boulders } = this.perches;
    const from = Math.floor(Math.random() * (pads + boulders.length));
    for (let k = 0; k < pads + boulders.length; k++) {
      const i = (from + k) % (pads + boulders.length);
      if (i < pads) {
        if (this.perches.padSitters[i] || taken(i, -1)) continue;
        fly.pad = i;
        if (this.budOf(world, fly)) return true;
        fly.pad = -1;
      } else {
        const boulder = boulders[i - pads];
        if (boulder.sitter || !boulder.frog || taken(-1, i - pads)) continue;
        fly.boulder = i - pads;
        fly.goal.copy(boulder.frog.position);
        fly.goal.y += 0.13 * fly.size;
        return true;
      }
    }
    return false;
  }

  /** Bobs down and touches the water with the tip of its tail, a few times. */
  private dip(world: FaunaWorld, fly: Dragonfly): void {
    const beat = 0.8;
    const share = (fly.age % beat) / beat;
    const down = Math.sin(Math.PI * Math.min(1, share * 1.25)) ** 2;
    fly.goal.y = 0.34 - down * 0.24;
    const count = Math.floor((fly.age + beat * 0.6) / beat);
    if (count > fly.until && fly.pos.y < 0.18) {
      fly.until = count;
      const back = 0.42 * fly.size;
      world.events.onSplash(fly.pos.x - Math.sin(fly.yaw) * back, fly.pos.z - Math.cos(fly.yaw) * back, CFG.dipSplash, 0, true);
    }
    if (fly.age > fly.dips * beat) this.next(world, fly);
  }

  /** Where `p` appears on the screen, written to `seen`. */
  private locate(world: FaunaWorld, p: THREE.Vector3): void {
    const { bounds } = world;
    const scale = pondViewScaleAtY(bounds, p.y);
    const z = (p.z - pondFrustumCenterZAtY(bounds, p.y)) / scale;
    this.seen.u = p.x / scale / pondHalfWidthAtZ(bounds, z);
    this.seen.v = z < 0 ? -z / bounds.topZ : z / bounds.bottomZ;
  }

  /** Sitting, it rocks with its bud. */
  private sit(dt: number, fly: Dragonfly): void {
    fly.vel.set(0, 0, 0);
    fly.pos.lerp(fly.goal, 1 - Math.exp(-dt * 14));
    fly.beat = approach(fly.beat, 0, 7, dt);
    fly.still = approach(fly.still, 1, 4, dt);
    if (Math.random() < dt * 0.12) fly.yawGoal += (Math.random() - 0.5) * 0.8;
    fly.yaw += turnBetween(fly.yaw, fly.yawGoal) * Math.min(1, dt * 7);
    fly.pitch = approach(fly.pitch, 0.12, 4, dt);
    fly.roll = approach(fly.roll, 0, 5, dt);
    fly.curl = approach(fly.curl, 0, 4, dt);
  }

  private fly(dt: number, world: FaunaWorld, fly: Dragonfly): void {
    const { pos, vel } = fly;
    const { wish } = this;
    fly.beat = approach(fly.beat, 0.62, 12, dt);
    fly.still = approach(fly.still, 0, 9, dt);
    fly.phase = (fly.phase + dt * BEATS_PER_SECOND * Math.PI * 2) % (Math.PI * 2);
    fly.chaseFor = Math.max(0, fly.chaseFor - dt);
    fly.calm = Math.max(0, fly.calm - dt);
    if (Math.abs(fly.level - pos.y) < 0.8) fly.levelFor -= dt;

    const near = nearPace(pondViewScaleAtY(world.bounds, pos.y));
    if (fly.state === 'fly') this.steer(dt, world, fly, near);
    else {
      const t = world.time * 0.7;
      const drift = Math.max(near, 0.35) * 0.05;
      wish.subVectors(fly.goal, pos);
      wish.x += drift * wander(t, fly.lane);
      wish.y += drift * wander(t, fly.lane + 1);
      wish.z += drift * wander(t, fly.lane + 2);
      const left = wish.length();
      if (left > 1e-4) wish.multiplyScalar(Math.min(1.4 * near, left * 4.5) / left);
    }

    wish.sub(vel);
    const change = wish.length();
    const most = CFG.accel * near * dt;
    if (change > most) wish.multiplyScalar(most / change);
    vel.add(wish);
    pos.addScaledVector(vel, dt);

    const flat = Math.hypot(vel.x, vel.z) / near;
    if (flat > 0.25) fly.yawGoal = Math.atan2(vel.x, vel.z);
    else if (fly.state !== 'fly' && Math.random() < dt * 0.5) fly.yawGoal += (Math.random() - 0.5) * 1.8;
    const turn = THREE.MathUtils.clamp(turnBetween(fly.yaw, fly.yawGoal) * Math.min(1, dt * 9), -10 * dt, 10 * dt);
    fly.yaw += turn;
    // It leans into its turns and tips forward to get going.
    const push = dt > 0 ? (wish.x * Math.sin(fly.yaw) + wish.z * Math.cos(fly.yaw)) / (dt * near) : 0;
    fly.pitch = approach(fly.pitch, THREE.MathUtils.clamp(0.1 - push * 0.035 - flat * 0.04, -0.5, 0.45), 8, dt);
    fly.roll = approach(fly.roll, THREE.MathUtils.clamp((-turn / Math.max(dt, 1e-4)) * 0.09, -0.7, 0.7), 8, dt);
    fly.curl = approach(fly.curl, fly.state === 'dip' ? 1 : 0, 5, dt);
  }

  /** The velocity it wants, written to `wish`: a wandering course, and a height that changes gradually. */
  private steer(dt: number, world: FaunaWorld, fly: Dragonfly, near: number): void {
    const { pos, goal } = fly;
    const { bounds } = world;
    const { wish } = this;
    const t = world.time;

    // Always a little off to one side, and every now and then a sudden turn.
    let turn = CFG.wanderTurn * (fly.homing ? 0.6 : 1) * wander(t * 0.8, fly.lane + 3);
    fly.nextVeer -= dt;
    if (fly.nextVeer < 0) {
      fly.nextVeer = randomIn(CFG.veerEvery);
      fly.veer = randomIn(CFG.veerBy) * (Math.random() < 0.5 ? -1 : 1) * (fly.leaving ? 0.3 : 1);
      if (Math.random() < 0.3 && !fly.prey && fly.chaseFor <= 0) {
        fly.pace = Math.random() < 0.4 ? CFG.dartSpeed : CFG.cruiseSpeed;
      }
    }
    const swing = THREE.MathUtils.clamp(fly.veer, -CFG.veerSpeed * dt, CFG.veerSpeed * dt);
    fly.veer -= swing;

    // It never keeps to one height exactly either (but stays on its side of the boughs).
    let level = fly.level + (0.2 + 0.05 * fly.level) * wander(t * 0.3, fly.lane + 7);
    level = Math.min(level, fly.level > CANOPY_LOW ? CFG.ceiling : CANOPY_LOW - 0.1);
    if (fly.prey) {
      const { pos: at, state } = fly.prey;
      if (fly.chaseFor <= 0 || state === 'away' || state === 'perch' || at.y > CANOPY_LOW) {
        fly.prey = null;
        fly.pace = CFG.cruiseSpeed;
      } else {
        turn += 6 * THREE.MathUtils.clamp(turnBetween(fly.course, Math.atan2(at.x - pos.x, at.z - pos.z)), -1, 1);
        level = at.y;
      }
    }

    // Heading for a perch or a place to dip: the more directly the closer it is.
    let homing = 0;
    if (fly.homing) {
      const flat = Math.hypot(goal.x - pos.x, goal.z - pos.z);
      const aim = 1 - THREE.MathUtils.smoothstep(pos.y - goal.y, 1, 3.5);
      turn += 3.4 * aim * THREE.MathUtils.clamp(turnBetween(fly.course, Math.atan2(goal.x - pos.x, goal.z - pos.z)), -1, 1);
      level = goal.y + THREE.MathUtils.clamp((flat - 0.3) * 0.6, 0, 1.2);
      homing = 1 - THREE.MathUtils.smoothstep(pos.distanceTo(goal), 0.45, 1.5);
    }

    let strained = 0;
    if (!fly.leaving) {
      // Turn back well before the edge of the view, which is close by near the lens.
      this.locate(world, pos);
      const { u, v } = this.seen;
      const canopy = THREE.MathUtils.clamp((pos.y - CANOPY_LOW + 0.4) / 0.4, 0, 1);
      const clear = canopyEdge(bounds);
      // Beside the boughs there is less room: it uses all of it.
      let strain = Math.max(Math.abs(u), Math.abs(v)) - (fly.homing ? 0.86 : 0.5 + 0.2 * canopy);
      const crossing = pos.y < CANOPY_LOW && level > CANOPY_LOW;
      if (crossing || canopy > 0) strain = Math.max(strain, (clear + 0.3 - u) * (crossing ? 1 : canopy));
      if (crossing && u < clear + 0.1) level = CANOPY_LOW - 0.1;
      if (strain > 0) {
        // Towards the middle, but not the same spot every time.
        const middle = (crossing || canopy > 0 ? (clear + 1) * 0.5 : 0) + 0.25 * wander(t * 0.23, fly.lane + 8);
        const scale = pondViewScaleAtY(bounds, pos.y);
        const inward = Math.atan2(
          middle * bounds.halfWidth * scale - pos.x,
          pondFrustumCenterZAtY(bounds, pos.y) + 0.5 * wander(t * 0.19, fly.lane + 9) * bounds.halfHeight * scale - pos.z,
        );
        const off = turnBetween(fly.course, inward);
        strained = Math.min(1, strain / 0.35);
        turn += strained * 10 * THREE.MathUtils.clamp(off, -1, 1);
        // It slows down to turn round.
        strained *= Math.min(1, Math.abs(off) / 1.5);
      }
    }
    level = Math.max(level, this.ground(world, fly));
    fly.course += turn * dt + swing;

    const pace = fly.pace * near * Math.exp(0.42 * wander(t * 0.7, fly.lane + 4)) * (1 - 0.55 * strained);
    wish.set(Math.sin(fly.course) * pace, 0, Math.cos(fly.course) * pace);
    // Up and down unevenly, and slower close to the lens, where a small step looks big.
    const climb = Math.min(CFG.climb, (bounds.cameraY - pos.y) * 0.32) * (0.85 + 0.45 * wander(t * 0.45, fly.lane + 5));
    wish.y = THREE.MathUtils.clamp((level - pos.y) * 1.4, -climb, climb) + 0.2 * near * wander(t * 1.3, fly.lane + 6);
    // Climbing, it stays on the viewer's line of sight: the view narrows towards the lens.
    const rise = wish.y / (bounds.cameraY - pos.y);
    wish.x -= pos.x * rise;
    wish.z += (bounds.cameraZ - pos.z) * rise;

    if (homing > 0) {
      const left = pos.distanceTo(goal);
      // Braking hard over the water, and gently down onto a perch.
      const speed = Math.min(fly.pace, left * (fly.dips > 0 ? 4.5 : 2.6) + 0.02) / Math.max(left, 1e-4);
      wish.x += ((goal.x - pos.x) * speed - wish.x) * homing;
      wish.y += ((goal.y - pos.y) * speed - wish.y) * homing;
      wish.z += ((goal.z - pos.z) * speed - wish.z) * homing;
    }
  }

  /** Lowest height at which it clears the boulders and the fountain just ahead. */
  private ground(world: FaunaWorld, fly: Dragonfly): number {
    if (fly.homing) return 0;
    const x = fly.pos.x + fly.vel.x * 0.35;
    const z = fly.pos.z + fly.vel.z * 0.35;
    let top = CFG.low[0] * 0.8;
    for (const stone of world.habitat.getShorelineColliders()) {
      if (Math.hypot(stone.x - x, stone.z - z) < stone.radius + 0.25) top = Math.max(top, stone.height + 0.3);
    }
    const { fountain } = world;
    if (fountain && Math.hypot(fountain.stoneCenterX - x, fountain.stoneCenterZ - z) < fountain.stoneRadius + 0.5) top = Math.max(top, 1.7);
    return top;
  }

  private castShadow(world: FaunaWorld, fly: Dragonfly, shadows: FaunaShadows): void {
    const { pos, size } = fly;
    const seat = fly.boulder >= 0 ? this.perches.boulders[fly.boulder]?.frog : null;
    if (seat && fly.state === 'perch') {
      shadows.addContact(seat.position, seat.normal, fly.yaw, size * 1.1, size * 1.3, 0.05, 0.4 * fly.still);
      return;
    }
    // The higher it flies, the fainter.
    const strength = 0.24 * Math.max(0, 1 - pos.y / 4) ** 2;
    if (strength > 0.01 && viewInsetAtHeight(world.bounds, pos.x, pos.y, pos.z) > -0.3) {
      shadows.addFloor(world, pos.x, pos.y, pos.z, fly.yaw, size * 1.1, size * 0.8, strength);
    }
  }
}

/** Speed and acceleration in world units shrink with the view, so nothing whizzes past the lens. */
const nearPace = (scale: number): number => Math.max(0.2, scale ** 0.75);
