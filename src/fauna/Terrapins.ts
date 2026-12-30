import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { pondXZFromNorm } from '../utils/pondFrustum';
import { wander } from '../utils/wander';
import { CreatureSkin } from './creatureMesh';
import type { FaunaLight } from './faunaShading';
import type { FaunaShadows } from './FaunaShadows';
import {
  approach,
  giveWayToKoi,
  keepOffBoulders,
  layOn,
  randomIn,
  steerClear,
  turnBetween,
  type FaunaWorld,
  type Steer,
} from './faunaWorld';
import { ShellReflex } from './ShellReflex';
import { createTerrapinModel, paintTerrapinTexture, poseTerrapin, TERRAPIN_BONES, type TerrapinPose } from './terrapinModel';
import type { Boulder, Perches, StonePerch } from './perches';

const CFG = POND_CONFIG.fauna.terrapins;
const UP = new THREE.Vector3(0, 1, 0);

/** Middle of the shell above the stone it lies on, and above the floor (× shell length). */
const BELLY = 0.075;
/** At the surface: body slanted, only the head out (radians, × shell length). */
const BREATH_PITCH = 0.62;
const BREATH_HEIGHT = -0.34;
/** Height of its middle when it hangs at the waterline before climbing out (world units). */
const WATERLINE = -0.085;

/**
 * bask: on its stone in the sun. leave: turning and sliding back in. swim: roaming, foraging along
 * the floor, resting there at night. breathe: head out at the surface. haul: climbing out.
 */
type TerrapinState = 'bask' | 'leave' | 'swim' | 'breathe' | 'haul';

/** On its stone: looking about with its neck up, stretched out in the sun, or napping, head drawn in. */
type BaskMood = 'look' | 'stretch' | 'nap';

interface Terrapin {
  readonly who: number;
  readonly size: number;
  readonly lane: number;
  readonly pos: THREE.Vector3;
  readonly vel: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly normal: THREE.Vector3;
  readonly pose: TerrapinPose;
  readonly reflex: ShellReflex;
  state: TerrapinState;
  age: number;
  until: number;
  yaw: number;
  pitch: number;
  boulder: Boulder | null;
  /** Along its way up the stone: 0 out in the water .. 1 on its place. */
  climb: number;
  /** Speed along that way (units/s, negative: down). */
  pace: number;
  /** Phase of its steps or strokes, added up from the distance covered. */
  gait: number;
  /** Where it swims to under water. */
  readonly goal: THREE.Vector3;
  /** On the floor: it noses about there for a while. */
  dwell: number;
  breathIn: number;
  /** Seconds it still wants to swim before it basks again. */
  swimFor: number;
  wet: number;
  hurried: boolean;
  mood: BaskMood;
  moodFor: number;
  /** How far in it naps this time. */
  napDrawn: number;
  /** Seconds until a dashing koi can startle it again. */
  usedToKoi: number;
  /** Resting on the floor at night. */
  asleep: boolean;
}

/**
 * Pond terrapins (ishigame). On fair days they climb onto a boulder and bask: they look about,
 * stretch out neck and hind legs, nap with the head drawn in. When something gives them a jolt the
 * head snaps into the shell (`ShellReflex`); after a while they peek out again, or, frightened once
 * too often, make for the water. Warm and dry they slide back in by themselves. In the water they paddle about, nose along the floor, and every now and then
 * hang at the surface with only their head out to breathe. At night they rest on the floor.
 */
export class Terrapins {
  public readonly skin: CreatureSkin;
  private readonly terrapins: Terrapin[] = [];
  private readonly bones: THREE.Matrix4[] = [];
  private readonly frame = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();
  private readonly target = new THREE.Quaternion();
  private readonly slope = new THREE.Vector3();
  private readonly seat = new THREE.Vector3();
  private readonly before = new THREE.Vector3();
  private readonly steer: Steer = { x: 0, z: 0 };
  private readonly spot = { x: 0, z: 0 };
  private active = 0;
  /** The one whose own splash is just being made. */
  private diver: Terrapin | null = null;

  /** `swimmers`: where each one is while in the water, for the koi and fish to steer round. */
  constructor(
    private readonly perches: Perches,
    private readonly swimmers: readonly THREE.Vector4[],
    shading: UnderwaterShadingUniforms,
    light: FaunaLight,
  ) {
    const count = CFG.sizes.length;
    const variants = Array.from({ length: count }, (_, i) => ({
      shiftU: 0,
      tint: new THREE.Color(...([[1, 0.97, 0.9], [0.86, 0.9, 0.82]] as const)[i % 2]),
    }));
    this.skin = new CreatureSkin(createTerrapinModel(), variants, paintTerrapinTexture(), shading, light);
    for (let i = 0; i < TERRAPIN_BONES; i++) this.bones.push(new THREE.Matrix4());
    for (let i = 0; i < count; i++) {
      this.terrapins.push({
        who: i,
        size: CFG.sizes[i],
        lane: 400 + i * 9,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        quaternion: new THREE.Quaternion(),
        normal: new THREE.Vector3(0, 1, 0),
        pose: { neck: 0.8, headYaw: 0, headPitch: 0, swing: [60, 60, 130, 130], lift: [0, 0, 0, 0], tuck: 0, tail: 0, drawn: 0, fold: 0 },
        reflex: new ShellReflex(),
        state: 'swim',
        age: 0,
        until: 0,
        yaw: 0,
        pitch: 0,
        boulder: null,
        climb: 0,
        pace: 0,
        gait: 0,
        goal: new THREE.Vector3(),
        dwell: 0,
        breathIn: 0,
        swimFor: 0,
        wet: 1,
        hurried: false,
        mood: 'look',
        moodFor: 0,
        napDrawn: 0,
        usedToKoi: 0,
        asleep: false,
      });
    }
  }

  private static canBask(world: FaunaWorld): boolean {
    return (
      world.sunElevation > CFG.baskMinSun &&
      world.cloud < CFG.baskMaxCloud &&
      world.rain < CFG.baskMaxRain &&
      world.wind < CFG.baskMaxWind
    );
  }

  /** Finds everyone a place anew: at the start and after the pond has changed its shape. */
  public settle(world: FaunaWorld): void {
    this.active = Math.min(CFG.sizes.length, CFG.count[world.bounds.halfWidth > world.bounds.halfHeight ? 1 : 0]);
    for (const t of this.terrapins) {
      t.boulder = null;
      t.hurried = false;
      t.vel.set(0, 0, 0);
      this.swimmers[t.who].w = 0;
      if (t.who >= this.active) {
        this.skin.hide(t.who);
        continue;
      }
      // On a fine day one is basking when the app opens, the other swims.
      if (t.who === 0 && Terrapins.canBask(world) && this.findStone(t)) {
        const perch = t.boulder!.bask!;
        t.climb = 1;
        t.wet = 0.1;
        t.yaw = perch.outward + Math.PI;
        this.enter(t, 'bask', randomIn(CFG.baskTime) * 0.7);
        t.reflex.settle();
        this.setMood(t, 'stretch');
        t.normal.copy(perch.normal);
        this.placeOnWay(t, perch, 1);
        t.pos.copy(this.seat);
        layOn(t.quaternion, t.normal, t.yaw, 0);
        continue;
      }
      let depth = -1.4;
      for (let tries = 0; tries < 12; tries++) {
        pondXZFromNorm(world.bounds, (Math.random() * 2 - 1) * 0.6, (Math.random() * 2 - 1) * 0.6, this.spot);
        depth = world.habitat.floorHeightAt(this.spot.x, this.spot.z) + 0.5;
        if (depth < -1.2) break;
      }
      t.pos.set(this.spot.x, depth, this.spot.z);
      t.yaw = Math.random() * Math.PI * 2;
      this.plunge(world, t);
      t.breathIn = 6 + Math.random() * 14;
    }
  }

  /** Winter: they sleep on the floor, out of sight, and give up their stones. `settle()` wakes them. */
  public sleep(): void {
    for (const t of this.terrapins) {
      if (t.boulder?.sitter === t) t.boulder.sitter = null;
      t.boulder = null;
      this.swimmers[t.who].w = 0;
    }
    this.active = 0;
  }

  /**
   * Something sudden at a spot on the water, up to `reach` away: heads go in. `force` 0..1 is how
   * frightening it is right beside them. `threat`: in the end they flee from it.
   */
  public jolt(x: number, z: number, force: number, reach: number, threat: boolean): void {
    for (const t of this.terrapins) {
      if (t.who >= this.active || t === this.diver || (t.state === 'leave' && t.hurried)) continue;
      const near = 1 - THREE.MathUtils.smoothstep(Math.hypot(t.pos.x - x, t.pos.z - z), 0.4, reach);
      // Down in the water the surface is far away.
      const felt = force * near * (t.state === 'swim' ? THREE.MathUtils.clamp(1 + t.pos.y * 0.7, 0, 1) : 1);
      const inWater = t.state === 'swim' || t.state === 'breathe';
      t.reflex.jolt(felt, threat, inWater ? 0.22 : 1);
      if (t.state === 'breathe' && felt > 0.3) this.dive(t, true);
    }
  }

  public update(dt: number, world: FaunaWorld, shadows: FaunaShadows): void {
    for (let i = 0; i < this.active; i++) {
      const t = this.terrapins[i];
      t.age += dt;
      this.noticeKoi(dt, world, t);
      switch (t.state) {
        case 'bask':
          this.bask(dt, world, t);
          break;
        case 'leave':
          this.leave(dt, world, t);
          break;
        case 'haul':
          this.haul(dt, world, t);
          break;
        case 'breathe':
          this.breathe(dt, world, t);
          break;
        case 'swim':
          this.swim(dt, world, t);
          break;
      }
      const { reflex, pose } = t;
      reflex.update(dt, this.headAtRest(world, t), t.hurried || (t.state === 'swim' && Math.hypot(t.vel.x, t.vel.z) > 0.08));
      pose.drawn = reflex.drawn;
      pose.fold = reflex.fold;
      this.draw(world, t, shadows);
    }
    this.skin.commit();
  }

  public dispose(): void {
    this.skin.dispose();
  }

  /** How far in it carries its head when nothing troubles it: napping in the sun, asleep on the floor. */
  private headAtRest(world: FaunaWorld, t: Terrapin): number {
    if (t.state === 'bask') return t.mood === 'nap' ? t.napDrawn : 0;
    return t.state === 'swim' && t.asleep ? 0.66 * world.night : 0;
  }

  /** A koi dashing past its nose makes it flinch; for a while it then takes no more notice of them. */
  private noticeKoi(dt: number, world: FaunaWorld, t: Terrapin): void {
    t.usedToKoi -= dt;
    if (t.usedToKoi > 0) return;
    const ahead = t.size * 0.6;
    const x = t.pos.x + Math.sin(t.yaw) * ahead;
    const z = t.pos.z + Math.cos(t.yaw) * ahead;
    for (let i = 0; i < world.koiSpeed.length; i++) {
      if (world.koiSpeed[i] < CFG.fright.koiDash) continue;
      const koi = world.koi[i * 2];
      if (koi.w <= 0 || Math.hypot(koi.x - x, koi.y - t.pos.y, koi.z - z) > koi.w + 0.35) continue;
      t.usedToKoi = randomIn(CFG.fright.usedToKoi);
      t.reflex.jolt(0.4, false, t.state === 'bask' ? 1 : 0.3);
      return;
    }
  }

  private enter(t: Terrapin, state: TerrapinState, until = 0): void {
    t.state = state;
    t.age = 0;
    t.until = until;
  }

  // --- On its stone -----------------------------------------------------------------------

  private findStone(t: Terrapin): boolean {
    let best = Infinity;
    for (const boulder of this.perches.boulders) {
      if (boulder.sitter || !boulder.bask) continue;
      const { position, normal } = boulder.bask;
      // A broad, level stone it need not swim far to.
      const away = Math.hypot(position.x - t.pos.x, position.z - t.pos.z);
      const score = away * 0.25 + (1 - normal.y) * 6 + Math.random() - boulder.stone.rock.radius * 5;
      if (score >= best) continue;
      best = score;
      t.boulder = boulder;
    }
    if (!t.boulder) return false;
    t.boulder.sitter = t;
    return true;
  }

  /** Length of the way from the open water (0.34 off the stone) up to the basking place. */
  private static wayLength(perch: StonePerch): number {
    return Math.hypot(perch.waterX - perch.position.x, perch.waterZ - perch.position.z) + 0.34;
  }

  /** Its place and slope at `climb` along the way: written to `seat` and `slope`. */
  private placeOnWay(t: Terrapin, perch: StonePerch, climb: number): void {
    const out = (1 - climb) * Terrapins.wayLength(perch);
    const x = perch.position.x + Math.sin(perch.outward) * out;
    const z = perch.position.z + Math.cos(perch.outward) * out;
    const belly = BELLY * t.size;
    const y = perch.surface.restOn(x, z, t.size * 0.3, this.slope, WATERLINE - belly);
    this.seat.set(x, y, z).addScaledVector(this.slope, belly);
  }

  /**
   * Follows its way over the stone, sprung so that the bumps are smoothed and it neither starts nor
   * lets go with a jerk (`rate` 1/s: how closely; `rear`: head and forelegs lifted, radians).
   */
  private crawl(dt: number, t: Terrapin, perch: StonePerch, rate: number, rear = 0): void {
    const { pos, vel } = t;
    this.placeOnWay(t, perch, t.climb);
    const grip = 1 - Math.exp(-dt * 18);
    vel.x += ((this.seat.x - pos.x) * rate - vel.x) * grip;
    vel.y += ((this.seat.y - pos.y) * rate * 0.8 - vel.y) * grip;
    vel.z += ((this.seat.z - pos.z) * rate - vel.z) * grip;
    pos.addScaledVector(vel, dt);
    t.normal.lerp(this.slope, 1 - Math.exp(-dt * rate * 0.6)).normalize();
    layOn(this.target, t.normal, t.yaw, rear);
    t.quaternion.slerp(this.target, 1 - Math.exp(-dt * rate));
  }

  private bask(dt: number, world: FaunaWorld, t: Terrapin): void {
    const perch = t.boulder?.bask;
    if (!perch) return this.plunge(world, t);
    t.climb = approach(t.climb, 1, 2, dt);
    this.crawl(dt, t, perch, 8);
    t.wet = Math.max(0, t.wet - (dt / CFG.dryTime) * (0.4 + world.sunElevation));

    const { pose, reflex } = t;
    if (reflex.hadEnough) {
      t.hurried = true;
      return this.enter(t, 'leave');
    }
    // Frightened it comes out wary; at ease it takes turns looking about, sunning itself and napping.
    if (reflex.hiding) this.setMood(t, 'look');
    else if ((t.moodFor -= dt) < 0) {
      const chance = Math.random();
      this.setMood(t, t.mood !== 'nap' && chance < 0.55 ? 'nap' : chance < 0.8 || t.mood === 'look' ? 'stretch' : 'look');
    }
    const alert = t.mood === 'look';
    const ease = THREE.MathUtils.smoothstep(t.age, 3, 12);
    const look = wander(world.time * (alert ? 0.16 : 0.07), t.lane);
    const neck = alert ? 0.78 : t.mood === 'stretch' ? 0.95 : 0.35;
    pose.neck = approach(pose.neck, neck + 0.08 * wander(world.time * 0.05, t.lane + 1), 1.2, dt);
    pose.headYaw = approach(pose.headYaw, look * (alert ? 0.85 : 0.5), 1.6, dt);
    // Neck up to look about, the chin on the stone to rest.
    const lift = alert ? 0.4 : t.mood === 'stretch' ? 0.14 : 0;
    pose.headPitch = approach(pose.headPitch, lift + 0.14 * wander(world.time * 0.07, t.lane + 2), 1.4, dt);
    pose.tuck = approach(pose.tuck, 0, 2, dt);
    const stretch = (leg: number): number => ease * (0.75 + 0.35 * wander(world.time * 0.03, t.lane + 3 + leg));
    for (let leg = 0; leg < 4; leg++) {
      const hind = leg > 1;
      const s = stretch(leg);
      pose.swing[leg] = approach(pose.swing[leg], hind ? 118 + 46 * s : 62 - 18 * s, 1.2, dt);
      pose.lift[leg] = approach(pose.lift[leg], hind ? -0.24 + 0.2 * s : -0.34, 1.2, dt);
    }
    pose.tail = approach(pose.tail, 0.2 * wander(world.time * 0.1, t.lane + 7), 2, dt);
    if (t.age > t.until || (!Terrapins.canBask(world) && t.age > 4)) {
      // First the head comes out.
      if (t.mood === 'nap') this.setMood(t, 'look');
      if (reflex.hiding || reflex.drawn > 0.2) return;
      t.hurried = false;
      this.enter(t, 'leave');
    }
  }

  private setMood(t: Terrapin, mood: BaskMood): void {
    t.mood = mood;
    t.moodFor = randomIn(mood === 'look' ? CFG.lookTime : mood === 'stretch' ? CFG.stretchTime : CFG.napTime);
    if (mood === 'nap') t.napDrawn = randomIn(CFG.napDrawn);
  }

  /** Legs stepping in turn over the stone. `effort` 0..1. */
  private step(dt: number, t: Terrapin, effort: number): void {
    const { pose } = t;
    for (let leg = 0; leg < 4; leg++) {
      const hind = leg > 1;
      // Diagonal pairs move together.
      const beat = t.gait + (leg === 0 || leg === 3 ? 0 : Math.PI);
      const reach = Math.cos(beat) * 26 * effort;
      pose.swing[leg] = approach(pose.swing[leg], (hind ? 122 : 58) - reach, 10, dt);
      pose.lift[leg] = approach(pose.lift[leg], -0.3 + 0.32 * Math.max(0, Math.sin(beat)) * effort, 10, dt);
    }
    pose.tuck = approach(pose.tuck, 0, 4, dt);
    pose.neck = approach(pose.neck, 0.72, 2, dt);
    pose.headYaw = approach(pose.headYaw, 0.1 * Math.sin(t.gait * 0.5), 3, dt);
    pose.headPitch = approach(pose.headPitch, 0.1, 2, dt);
    pose.tail = approach(pose.tail, 0.25 * Math.sin(t.gait), 5, dt);
  }

  private leave(dt: number, world: FaunaWorld, t: Terrapin): void {
    const perch = t.boulder?.bask;
    if (!perch) return this.plunge(world, t);
    const way = Terrapins.wayLength(perch);
    // Turning back while still half in the water it simply lets go.
    if (t.pace >= 0 && t.climb * way < 0.3 && t.pos.y < 0.05) return this.plunge(world, t);
    // Startled on its way it stops short; startled badly it runs.
    if (t.reflex.hadEnough) t.hurried = true;
    const go = t.hurried ? 1 : 1 - THREE.MathUtils.smoothstep(t.reflex.drawn, 0.1, 0.35);
    const off = turnBetween(t.yaw, perch.outward);
    const turnRate = t.hurried ? 3.4 : 0.55;
    const turn = THREE.MathUtils.clamp(off, -turnRate * dt, turnRate * dt) * (t.hurried ? 1 : (0.55 + 0.45 * Math.sin(t.gait) ** 2) * go);
    t.yaw += turn;
    const facing = Math.abs(off) < 0.5;
    // Down the slope it stops walking and slides.
    const steep = 1 - t.normal.y;
    const wish = facing ? -(t.hurried ? 0.75 : CFG.walkSpeed + steep * 1.2) * go : 0;
    t.pace = approach(t.pace, wish, facing ? 3 : 6, dt);
    t.climb = Math.max(0, t.climb + (t.pace * dt) / way);
    t.gait += Math.abs(turn) * 6 + Math.abs(t.pace) * 24 * dt;
    const sliding = THREE.MathUtils.smoothstep(-t.pace, 0.25, 0.6);
    this.step(dt, t, 1 - sliding);
    t.pose.tuck = approach(t.pose.tuck, sliding * 0.8, 5, dt);
    t.pose.neck = approach(t.pose.neck, sliding > 0.5 ? 0.25 : 0.75, 4, dt);
    this.crawl(dt, t, perch, 10);
    if (this.seat.y > WATERLINE + 0.04 && t.climb > 0.02) return;

    // In it goes.
    const force = THREE.MathUtils.clamp(-t.pace / 0.5, 0.35, 1.15);
    const { size, strength, durationScale } = CFG.splash;
    world.events.onSplash(t.pos.x, t.pos.z, { size, strength: strength * force, durationScale }, 0.24 * force, false);
    if (force > 0.6) world.events.onBubbles(t.pos.x, t.pos.z, 0.8 * force);
    this.diver = t;
    world.events.onPlop(t.pos.x, t.pos.z, 1.2 * force);
    this.diver = null;
    this.plunge(world, t);
  }

  private haul(dt: number, world: FaunaWorld, t: Terrapin): void {
    const perch = t.boulder?.bask;
    if (!perch || !Terrapins.canBask(world) || t.reflex.hadEnough) {
      t.hurried = t.reflex.hadEnough;
      return perch ? this.enter(t, 'leave') : this.plunge(world, t);
    }
    const way = Terrapins.wayLength(perch);
    t.yaw += turnBetween(t.yaw, perch.outward + Math.PI) * Math.min(1, dt * 2.5);
    // It heaves itself up step by step, and rests now and then.
    const rest = wander(world.time * 0.35, t.lane + 5) < -0.55 ? 0.15 : 1;
    const heave = 0.45 + 0.75 * Math.max(0, Math.sin(t.gait));
    // Startled, it holds on where it is.
    const go = 1 - THREE.MathUtils.smoothstep(t.reflex.drawn, 0.1, 0.35);
    t.pace = approach(t.pace, CFG.walkSpeed * heave * rest * go, go < 1 ? 12 : 4, dt);
    t.climb = Math.min(1, t.climb + (t.pace * dt) / way);
    t.gait += dt * (0.8 + t.pace * 30) * rest * go;
    this.step(dt, t, 1);
    // From floating free to following the stone without a jolt.
    const reach = 1 - THREE.MathUtils.smoothstep(t.climb * way, 0.16, 0.42);
    this.crawl(dt, t, perch, 1 + 6 * THREE.MathUtils.smoothstep(t.age, 0, 2), 0.42 * reach);
    // Head up and forelegs onto the stone first.
    t.pose.headPitch = approach(t.pose.headPitch, 0.3 * reach, 3, dt);
    this.swimmers[t.who].w = 0;
    if (t.climb >= 0.995) {
      t.pace = 0;
      this.enter(t, 'bask', randomIn(CFG.baskTime));
      t.reflex.settle();
      this.setMood(t, 'look');
    }
  }

  // --- In the water -----------------------------------------------------------------------

  /** Under water, wherever it is now. */
  private plunge(world: FaunaWorld, t: Terrapin): void {
    if (t.boulder?.sitter === t) t.boulder.sitter = null;
    t.boulder = null;
    t.wet = 1;
    t.pace = 0;
    // Nose down as steep as it came off the stone.
    t.pitch = Math.asin(THREE.MathUtils.clamp(this.slope.copy(AHEAD).applyQuaternion(t.quaternion).y, -1, 1));
    t.swimFor = randomIn(CFG.swimTime);
    t.breathIn = randomIn(CFG.breathEvery) * 0.7;
    this.pickGoal(world, t);
    this.enter(t, 'swim');
  }

  private dive(t: Terrapin, hurried: boolean): void {
    t.breathIn = randomIn(CFG.breathEvery);
    t.hurried = hurried;
    this.enter(t, 'swim');
  }

  private pickGoal(world: FaunaWorld, t: Terrapin): void {
    const { bounds, habitat } = world;
    t.dwell = 0;
    for (let tries = 0; tries < 14; tries++) {
      pondXZFromNorm(bounds, (Math.random() * 2 - 1) * 0.72, (Math.random() * 2 - 1) * 0.76, this.spot);
      const { x, z } = this.spot;
      const floor = habitat.floorHeightAt(x, z);
      if (floor > -bounds.bedDepth + 0.45 || Math.hypot(x - t.pos.x, z - t.pos.z) < 1.1) continue;
      let clear = true;
      for (const inst of habitat.rocks) {
        const { rock } = inst;
        if (rock.radius > 0.25 && Math.hypot(x - rock.x, z - rock.z) < rock.radius + 0.35) clear = false;
      }
      if (!clear) continue;
      // Mostly down to the floor, to nose about; sometimes just across the pond.
      const down = world.night > 0.5 || Math.random() < 0.6;
      t.goal.set(x, down ? floor + BELLY * t.size + 0.03 : THREE.MathUtils.lerp(-0.5, floor, 0.2 + Math.random() * 0.5), z);
      t.dwell = down ? (world.night > 0.5 ? 40 + Math.random() * 50 : 7 + Math.random() * 14) : 0.1;
      return;
    }
    t.goal.set(0, -1.6, 0);
    t.dwell = 0.1;
  }

  private swim(dt: number, world: FaunaWorld, t: Terrapin): void {
    const { pos, vel, goal, size, pose } = t;
    const { habitat } = world;
    if (t.age > 4) t.hurried = false;
    t.swimFor -= dt;
    t.breathIn -= dt;
    const wantsAir = t.breathIn < 0;
    if (!wantsAir && t.swimFor < 0 && !t.boulder && Terrapins.canBask(world) && !this.findStone(t)) t.swimFor = 10;
    if (t.boulder && !Terrapins.canBask(world)) {
      t.boulder.sitter = null;
      t.boulder = null;
      t.swimFor = randomIn(CFG.swimTime);
    }
    const perch = t.boulder?.bask ?? null;

    // Where to: up for air, to its stone, or about its business.
    let gx = goal.x;
    let gy = goal.y;
    let gz = goal.z;
    if (perch) {
      const out = Terrapins.wayLength(perch);
      gx = perch.position.x + Math.sin(perch.outward) * out;
      gz = perch.position.z + Math.cos(perch.outward) * out;
      const away = Math.hypot(gx - pos.x, gz - pos.z);
      gy = away < 0.9 ? WATERLINE : -0.55;
      if (away < 0.12 && pos.y > WATERLINE - 0.07) {
        t.climb = 0;
        t.pace = 0;
        t.normal.set(0, 1, 0);
        world.events.onSplash(pos.x, pos.z, { size: 0.7, strength: 0.02, durationScale: 0.6 }, 0.05, true);
        this.swimmers[t.who].w = 0;
        this.enter(t, 'haul');
        return;
      }
    }
    const dx = gx - pos.x;
    const dz = gz - pos.z;
    const away = Math.hypot(dx, dz) || 1e-3;
    const there = !perch && away < 0.22;
    if (there && !wantsAir) {
      t.dwell -= dt;
      if (t.dwell < 0) this.pickGoal(world, t);
    }

    const out = this.steer;
    out.x = dx / away;
    out.z = dz / away;
    const fx = Math.sin(t.yaw);
    const fz = Math.cos(t.yaw);
    steerClear(world, pos.x, pos.y, pos.z, fx, fz, size * 0.62, out, perch && away < 0.6 ? perch.surface.stone.rock.id : -1);
    giveWayToKoi(world, pos.x, pos.y, pos.z, size * 0.4, out);
    const wall = Math.hypot(out.x, out.z);
    const pushed = Math.max(0, Math.min(1, (wall - 1.3) * 0.6));

    const lazy = 1 - world.night * 0.45;
    let speed = CFG.swimSpeed * lazy * (t.hurried ? 2.1 : 1) * Math.min(1, away / 0.5 + 0.05);
    if (there) speed = 0.02;
    speed = Math.max(speed, pushed * CFG.swimSpeed * 0.8);
    const wishYaw = Math.atan2(out.x, out.z);
    const turnRate = t.hurried ? 2 : 0.95;
    if (!there || pushed > 0) {
      t.yaw += THREE.MathUtils.clamp(turnBetween(t.yaw, wishYaw) * Math.min(1, dt * 2.2), -turnRate * dt, turnRate * dt);
    } else {
      // Nosing about on the spot.
      t.yaw += 0.16 * wander(world.time * 0.12, t.lane) * dt * lazy;
    }

    // Each stroke gives a push, then it glides.
    const going = Math.hypot(vel.x, vel.z);
    t.gait += dt * (there ? 0.5 * lazy : 2.6 + going * 7);
    const surge = 0.7 + 0.5 * Math.max(0, Math.sin(t.gait * 2));
    const grip = 1 - Math.exp(-dt * 1.7);
    // Slower while it still has to turn: it cannot swim sideways.
    const aligned = 0.25 + 0.75 * Math.max(0, Math.cos(turnBetween(t.yaw, wishYaw)));
    const heading = speed * surge * (there ? 1 : aligned);
    vel.x += (Math.sin(t.yaw) * heading + (pushed * out.x * 0.12) / Math.max(wall, 1) - vel.x) * grip;
    vel.z += (Math.cos(t.yaw) * heading + (pushed * out.z * 0.12) / Math.max(wall, 1) - vel.z) * grip;

    const floor = habitat.floorHeightAt(pos.x, pos.z) + BELLY * size + 0.02;
    const ahead = habitat.floorHeightAt(pos.x + fx * size * 0.6, pos.z + fz * size * 0.6) + BELLY * size + 0.02;
    let wishY = Math.max(gy, floor, ahead);
    // On its way it swims well over the floor.
    if (!perch && away > 0.8) wishY = Math.max(wishY, Math.max(floor, ahead) + 0.35);
    if (wantsAir) wishY = BREATH_HEIGHT * size;
    vel.y = approach(vel.y, THREE.MathUtils.clamp((wishY - pos.y) * 1.3, -0.3, 0.34), 2.2, dt);
    this.before.copy(pos);
    pos.addScaledVector(vel, dt);
    if (!perch || away > 0.6) keepOffBoulders(habitat, this.before, pos, size * 0.3, dt);

    if (wantsAir && pos.y > BREATH_HEIGHT * size - 0.05) {
      if (this.isClearAbove(world, pos)) {
        world.events.onSplash(pos.x + fx * size * 0.5, pos.z + fz * size * 0.5, { size: 0.6, strength: 0.016, durationScale: 0.6 }, 0.03, true);
        this.enter(t, 'breathe', randomIn(CFG.breathTime));
      }
    }

    // Resting on the floor it draws in its legs a little; swimming, it paddles.
    const rest = there ? THREE.MathUtils.clamp(1 - Math.abs(pos.y - wishY) * 4, 0, 1) : 0;
    t.asleep = rest > 0.6 && world.night > 0.5 && !wantsAir;
    this.paddle(dt, t, 1 - rest * 0.85, rest * world.night * 0.6);
    pose.neck = approach(pose.neck, there ? 0.75 - world.night * 0.6 : 0.85, 1.5, dt);
    // Nosing in the silt.
    const dig = there ? (0.5 + 0.5 * Math.sin(world.time * 0.9 + t.lane)) * (1 - world.night) : 0;
    pose.headPitch = approach(pose.headPitch, there ? -0.42 * dig : -t.pitch * 0.4, 3, dt);
    pose.headYaw = approach(pose.headYaw, there ? 0.55 * wander(world.time * 0.22, t.lane + 2) * (1 - world.night * 0.8) : THREE.MathUtils.clamp(turnBetween(t.yaw, wishYaw) * 0.5, -0.6, 0.6), 2.5, dt);
    if (there && dig > 0.9 && Math.random() < dt * 0.7) {
      world.events.onSilt(pos.x + fx * size * 0.8, pos.y, pos.z + fz * size * 0.8, 0.45);
    }

    const pitch = THREE.MathUtils.clamp(Math.atan2(vel.y, going + 0.22), -0.5, 0.55) * (1 - rest);
    t.pitch = approach(t.pitch, pitch, 2.4, dt);
    this.level(dt, t, 0.05 * Math.sin(t.gait) * (1 - rest));
    this.swimmers[t.who].set(pos.x, pos.y, pos.z, size * 0.5);
  }

  /** No pad or leaf-laden water plant over its head. */
  private isClearAbove(world: FaunaWorld, pos: THREE.Vector3): boolean {
    for (const pad of world.foliage.pads) {
      if (Math.hypot(pad.x - pos.x, pad.z - pos.z) < pad.radius + 0.3) return false;
    }
    return true;
  }

  private breathe(dt: number, world: FaunaWorld, t: Terrapin): void {
    const { pos, vel, size, pose } = t;
    const out = this.steer;
    out.x = 0;
    out.z = 0;
    steerClear(world, pos.x, pos.y, pos.z, Math.sin(t.yaw), Math.cos(t.yaw), size * 0.6, out);
    giveWayToKoi(world, pos.x, pos.y, pos.z, size * 0.3, out);
    const grip = 1 - Math.exp(-dt * 1.2);
    vel.x += (Math.sin(t.yaw) * 0.025 + out.x * 0.1 - vel.x) * grip;
    vel.z += (Math.cos(t.yaw) * 0.025 + out.z * 0.1 - vel.z) * grip;
    const leaving = t.age > t.until;
    // Before it dives it draws one last breath and sinks tail first.
    const wishY = BREATH_HEIGHT * size + (leaving ? -0.22 : 0.008 * wander(world.time * 0.4, t.lane));
    vel.y = approach(vel.y, THREE.MathUtils.clamp((wishY - pos.y) * 2, -0.16, 0.16), 3, dt);
    pos.addScaledVector(vel, dt);
    t.yaw += 0.12 * wander(world.time * 0.15, t.lane + 4) * dt;
    t.gait += dt * 1.5;
    t.pitch = approach(t.pitch, BREATH_PITCH, 1.8, dt);
    this.level(dt, t, 0);
    this.paddle(dt, t, 0.35, 0);
    pose.neck = approach(pose.neck, leaving ? 0.5 : 1, 2, dt);
    pose.headPitch = approach(pose.headPitch, -0.12, 2, dt);
    pose.headYaw = approach(pose.headYaw, 0.6 * wander(world.time * 0.2, t.lane + 2), 1.6, dt);
    this.swimmers[t.who].set(pos.x, pos.y, pos.z, size * 0.5);
    if (t.age > t.until + 0.9) this.dive(t, false);
  }

  private level(dt: number, t: Terrapin, roll: number): void {
    layOn(this.target, UP, t.yaw, t.pitch);
    if (roll !== 0) this.target.multiply(ROLL.setFromAxisAngle(AHEAD, roll));
    t.quaternion.slerp(this.target, 1 - Math.exp(-dt * 4));
  }

  /** Swimming strokes: opposite legs push back together, broad side on, and feather forward again. */
  private paddle(dt: number, t: Terrapin, effort: number, tuck: number): void {
    const { pose } = t;
    for (let leg = 0; leg < 4; leg++) {
      const hind = leg > 1;
      const beat = t.gait + (leg === 0 || leg === 3 ? 0 : Math.PI);
      const swing = Math.cos(beat) * (hind ? 34 : 38) * effort;
      pose.swing[leg] = approach(pose.swing[leg], (hind ? 132 : 76) - swing, 8, dt);
      pose.lift[leg] = approach(pose.lift[leg], -0.1 + 0.22 * Math.sin(beat) * effort, 8, dt);
    }
    pose.tuck = approach(pose.tuck, tuck, 1.5, dt);
    pose.tail = approach(pose.tail, 0.3 * Math.sin(t.gait * 0.5) * effort, 4, dt);
  }

  private draw(world: FaunaWorld, t: Terrapin, shadows: FaunaShadows): void {
    const { pos, size, yaw, state } = t;
    this.frame.compose(pos, t.quaternion, this.scale.setScalar(size));
    poseTerrapin(this.bones, this.frame, t.pose);
    this.skin.pose(t.who, this.bones);
    this.skin.setWet(t.who, t.wet);
    const onStone = t.boulder && state !== 'swim' ? THREE.MathUtils.smoothstep(pos.y, 0, 0.12) : 0;
    if (onStone > 0) {
      this.seat.copy(pos).addScaledVector(t.normal, -BELLY * size);
      shadows.addContact(this.seat, t.normal, yaw, size * 1.75, size * 1.45, 0.1, 0.85 * onStone);
    }
    if (onStone < 1) shadows.addFloor(world, pos.x, pos.y, pos.z, yaw, size * 1.2, size * 0.95, 0.72 * (1 - onStone));
  }
}

const AHEAD = new THREE.Vector3(0, 0, 1);
const ROLL = new THREE.Quaternion();
