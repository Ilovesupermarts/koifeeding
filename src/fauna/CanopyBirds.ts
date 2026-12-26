import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, PondBounds } from '../types/pond';
import { hourCurve } from '../utils/hourCurve';
import { pondFrustumCenterZAtY, pondViewScaleAtY, pondXZFromNorm } from '../utils/pondFrustum';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';
import { beatWings, billReach, headLength, leanReach, NECK_STRETCH, neckBase, standHeight, type BirdKind } from './birdModel';
import { BirdView, type BirdFigure } from './BirdView';
import type { FaunaLight } from './faunaShading';
import type { FaunaShadows } from './FaunaShadows';
import { approach, randomIn, turnBetween, viewInsetAtHeight, type FaunaWorld } from './faunaWorld';
import { underBadge } from './perches';

const CFG = POND_CONFIG.fauna.birds;
const { clamp, lerp, smoothstep } = THREE.MathUtils;

type State = 'away' | 'fly' | 'perch';
type Act = 'look' | 'sip' | 'rest';

/** The birds of one kind that come and go together. */
interface Flock {
  readonly kind: BirdKind;
  readonly cfg: (typeof CFG)[BirdKind];
  readonly birds: Bird[];
  here: boolean;
  /** Kept away by the season, the hour or the weather. */
  barred: boolean;
  /** Seconds until it comes or goes, and until it moves on to another bough. */
  left: number;
  shift: number;
  /** The place in the boughs it is busy at. */
  readonly focus: THREE.Vector3;
  /** Blossom clusters one of them can sit at, for the boughs as they were laid out last. */
  readonly perches: number[];
}

interface Bird extends BirdFigure {
  readonly who: number;
  /** Its place in the flock. */
  readonly nth: number;
  readonly flock: Flock;
  /** Its own stream of `wander()` and its size within its kind (0..1). */
  readonly lane: number;
  readonly build: number;
  state: State;
  age: number;
  /** How long this flight takes, or the time on the perch at which it does the next thing. */
  until: number;
  /** Seconds before it sets off after its flock or takes fright (< 0: nothing of the kind). */
  delay: number;
  leaving: boolean;

  /** Blossom cluster it sits at or flies to, and how far along the twig from it. */
  cluster: number;
  along: number;
  readonly visited: number[];
  act: Act;
  flowers: number;
  /** The flower it drinks from (shares of the cluster), and whether its bill has been in it. */
  flowerX: number;
  flowerZ: number;
  sipped: boolean;
  /** Lean it hangs at, and whether it has slipped in behind the blossoms. */
  hang: number;
  hidden: boolean;
  /** Which bird it rests beside, or flies to for that. */
  mate: Bird | null;
  /** Direction of its twig, and where its feet were last. */
  readonly twig: THREE.Vector3;
  readonly lastFoot: THREE.Vector3;
  /** Radius of the wood under its feet. */
  girth: number;

  readonly from: THREE.Vector3;
  readonly fromVel: THREE.Vector3;
  readonly to: THREE.Vector3;
  readonly toVel: THREE.Vector3;
  readonly vel: THREE.Vector3;
  /** How far it has moved over for others in the air. */
  asideX: number;
  asideZ: number;
  phase: number;
  vigour: number;
  flare: number;
  furl: number;
  swing: number;
  /** Heading it turns to, and what its head is up to. */
  yawGoal: number;
  glance: number;
  glanceYaw: number;
  glancePitch: number;
  glanceRoll: number;
  /** Swing of its tail after landing or a flick, and unrest of the twig under it. */
  tailSwing: number;
  tailClock: number;
  unrest: number;
  lean: number;

  size: number;
  yaw: number;
  roll: number;
  pollen: number;
  over: number;
  emerging: boolean;
  seated: number;
  fold: number;
  lift: number;
  twist: number;
  wrist: number;
  pitch: number;
  gazeYaw: number;
  gazePitch: number;
  gazeRoll: number;
  reach: number;
  tailPitch: number;
  tailFan: number;
  crest: number;
  stand: number;
  fluff: number;
}

/** How each kind holds its body on a perch (radians, nose up). */
const POSTURE: Readonly<Record<BirdKind, number>> = { whiteEye: 0.24, bulbul: 0.4 };
const REMEMBERED = 5;
/** Where in the beat the wings open from closed: on their way up (radians). */
const WINGS_RISING = 0;

/**
 * Birds in the cherry boughs. A flock of white-eyes comes over the pond, works through the blossoms
 * bough by bough (flitting and hopping from twig to twig, hanging sideways to put its bills into
 * the flowers, now and then two resting side by side) and moves on. Bulbuls come alone or in
 * twos in bounding flight, drink from the larger sprays, hop on along the branches and drive the
 * small birds away. Twigs dip under them, petals come loose, and pollen gathers on their faces.
 * They are out by day in the cherry season, in dry weather without a strong wind.
 */
export class CanopyBirds {
  public readonly view: BirdView;
  private readonly flocks: readonly Flock[];
  private readonly birds: Bird[] = [];
  /** The ones in view, lowest first. */
  private readonly out: Bird[] = [];
  private boughs = -1;
  private wide = false;
  /** Where a bird's shade falls on the blossoms under it (× its length). */
  private shadeX = 0;
  private shadeZ = 0;
  /** Edge of the view a flock comes from or goes to (±1 sides, ±2 far and near end), and where on it. */
  private readonly way = { side: 0, at: 0 };

  constructor(shading: UnderwaterShadingUniforms, light: FaunaLight, hdr: boolean, samples: number) {
    this.flocks = (['whiteEye', 'bulbul'] as const).map((kind) => {
      const flock: Flock = {
        kind,
        cfg: CFG[kind],
        birds: [],
        here: false,
        barred: true,
        left: 0,
        shift: 0,
        focus: new THREE.Vector3(),
        perches: [],
      };
      for (let nth = 0; nth < Math.max(...flock.cfg.count); nth++) {
        const bird = createBird(this.birds.length, nth, flock);
        flock.birds.push(bird);
        this.birds.push(bird);
      }
      return flock;
    });
    this.view = new BirdView(this.birds.map((bird) => bird.kind), shading, light, hdr, samples);
  }

  public applyMood(atm: AtmosphereState): void {
    this.shadeX = atm.shadowOffset[0] * 0.3;
    this.shadeZ = atm.shadowOffset[1] * 0.3;
  }

  /** A splash or your finger at (x, z) on the water, or on the boughs seen there: those near it fly up. */
  public startle(world: FaunaWorld, x: number, z: number, reach: number): void {
    for (const bird of this.birds) {
      if (bird.state !== 'perch' || bird.delay >= 0) continue;
      const view = pondViewScaleAtY(world.bounds, bird.pos.y);
      const seenX = bird.pos.x / view;
      const seenZ = (bird.pos.z - pondFrustumCenterZAtY(world.bounds, bird.pos.y)) / view;
      const dist = Math.hypot(seenX - x, seenZ - z);
      if (dist > reach) continue;
      bird.delay = 0.04 + Math.random() * 0.16;
      // Right beside it: they have had enough and leave.
      if (dist < reach * 0.55) bird.flock.left = Math.min(bird.flock.left, 0.3);
    }
  }

  public update(dt: number, world: FaunaWorld, shadows: FaunaShadows): void {
    this.lookAtBoughs(world);
    const { out, view } = this;
    for (const flock of this.flocks) this.lead(dt, world, flock);
    out.length = 0;
    for (const bird of this.birds) {
      if (bird.state === 'away' && !this.join(dt, world, bird)) continue;
      bird.age += dt;
      if (bird.state === 'perch') this.sit(dt, world, bird);
      if ((bird.state as State) === 'fly') this.fly(dt, world, bird);
      if ((bird.state as State) === 'away') continue;
      let at = out.length;
      while (at > 0 && out[at - 1].pos.y > bird.pos.y) at--;
      out.splice(at, 0, bird);
    }
    view.begin();
    for (const bird of out) {
      view.add(world.bounds, bird.who, bird, this.shadeX, this.shadeZ);
      this.castShadow(world, bird, shadows);
    }
    view.end();
  }

  public dispose(): void {
    this.view.dispose();
  }

  // ----------------------------------------------------------------------------------------------
  // The flock
  // ----------------------------------------------------------------------------------------------

  /** The season's boughs, laid out anew: which clusters can be sat at. */
  private lookAtBoughs(world: FaunaWorld): void {
    const { foliage, bounds } = world;
    if (this.boughs === foliage.boughsVersion) return;
    this.boughs = foliage.boughsVersion;
    this.wide = bounds.halfWidth > bounds.halfHeight;
    for (const { perches, cfg } of this.flocks) {
      perches.length = 0;
      const room = cfg.margin * this.scale;
      for (let i = 0; i < foliage.clusterCount; i++) {
        if (foliage.isSprig(i)) continue;
        const { x, y, z } = foliage.woodAt(i, foliage.footing(i, 0, cfg.foothold), P);
        const view = pondViewScaleAtY(bounds, y);
        const seenX = x / view;
        const seenZ = (z - pondFrustumCenterZAtY(bounds, y)) / view;
        if (viewInsetAtHeight(bounds, x, y, z) * view < room || underBadge(bounds, x, y, z, room)) continue;
        if (foliage.sprigCover(seenX, seenZ, (0.14 * this.scale) / view) === 0) perches.push(i);
      }
    }
    for (const bird of this.birds) {
      bird.size = this.sizeOf(bird);
      if (bird.state === 'away' || foliage.clusterCount === 0) continue;
      // The phone was turned: those whose twig is still in view stay on it, the others are gone.
      if (bird.state === 'fly' || bird.nth >= this.strength(bird.flock) || !bird.flock.perches.includes(bird.cluster)) {
        this.vanish(bird);
        // Unless there is no more room for so many, it is soon back.
        if (bird.flock.here && bird.nth < this.strength(bird.flock)) bird.delay = 0.5 + Math.random() * 3;
      } else {
        bird.along = foliage.footing(bird.cluster, bird.along, bird.flock.cfg.foothold);
        this.seatOf(world, bird, bird.pos);
        foliage.woodAt(bird.cluster, bird.along, bird.lastFoot);
      }
    }
  }

  private get scale(): number {
    return this.wide ? CFG.landscapeScale : 1;
  }

  private sizeOf(bird: Bird): number {
    const [small, large] = bird.flock.cfg.size;
    return lerp(small, large, bird.build) * this.scale;
  }

  private strength(flock: Flock): number {
    return flock.cfg.count[this.wide ? 1 : 0];
  }

  /** Whether they are out in this season, weather and light, and how busily (0..1). */
  private activity(world: FaunaWorld, { cfg, perches }: Flock): number {
    if (world.spring < 0.5 || perches.length === 0 || world.night > CFG.nightMax) return 0;
    if (world.rain > cfg.rainMax || world.wind > cfg.windMax) return 0;
    return hourCurve(CFG.activity, world.solarHour);
  }

  /** When the flock comes, moves on to another bough, and leaves. */
  private lead(dt: number, world: FaunaWorld, flock: Flock): void {
    const { cfg, birds, kind } = flock;
    const busy = this.activity(world, flock);
    if (!flock.here) {
      if (busy > 0 && flock.barred) flock.left = Math.max(flock.left, randomIn(CFG.firstAfter[kind]));
      flock.barred = busy <= 0;
      if (flock.barred) return;
      flock.left -= dt * lerp(0.4, 1, busy);
      if (flock.left > 0 || birds.some((bird) => bird.state !== 'away')) return;
      flock.here = true;
      flock.left = randomIn(cfg.stay);
      this.moveOn(world, flock);
      for (const bird of birds) bird.delay = bird.nth < this.strength(flock) ? bird.nth * randomIn(cfg.follow) : -1;
      this.chooseWay();
      return;
    }

    flock.left -= dt;
    flock.shift -= dt;
    if (busy <= 0 || flock.left <= 0) {
      flock.here = false;
      flock.left = randomIn(cfg.away);
      this.chooseWay();
      // One goes and the others follow.
      for (const bird of birds) {
        bird.delay = bird.state === 'perch' ? Math.random() * (kind === 'whiteEye' ? 1.1 : 3) : -1;
      }
    } else if (flock.shift <= 0) {
      this.moveOn(world, flock);
      for (const bird of birds) {
        if (bird.state === 'perch' && !bird.mate) bird.flowers = 0;
      }
    }
  }

  /** Picks another part of the boughs. */
  private moveOn(world: FaunaWorld, flock: Flock): void {
    const { perches } = flock;
    flock.shift = randomIn(CFG.shiftEvery);
    let farthest = -1;
    for (let i = 0; i < 4; i++) {
      world.foliage.woodAt(perches[Math.floor(Math.random() * perches.length)], 0, P);
      const dist = P.distanceTo(flock.focus) * (0.4 + Math.random());
      if (dist <= farthest) continue;
      farthest = dist;
      Q.copy(P);
    }
    flock.focus.copy(Q);
  }

  /** Where a flock comes from or goes to: mostly across the pond, else the trees behind the boughs, or along the bank. */
  private chooseWay(): void {
    const dice = Math.random();
    const { way } = this;
    way.side = dice < 0.55 ? 1 : dice < 0.75 ? -1 : dice < 0.88 ? 2 : -2;
    way.at = Math.random() * 2 - 1;
    way.at = Math.abs(way.side) === 1 ? way.at * 0.65 : way.at * 0.5 - 0.4;
  }

  /** A place just out of view on the flock's way. */
  private beyondView(bounds: PondBounds, bird: Bird, out: THREE.Vector3): THREE.Vector3 {
    const { side, at } = this.way;
    const y = randomIn(CFG.travelHeight);
    const view = pondViewScaleAtY(bounds, y);
    const spread = at + (Math.random() - 0.5) * 0.3;
    const across = Math.abs(side) === 1;
    pondXZFromNorm(bounds, across ? side : spread, across ? spread : side / 2, SPOT);
    const beyond = (0.75 + bird.nth * 0.1) * bird.size;
    const x = SPOT.x * view + (across ? side * beyond : 0);
    return out.set(x, y, pondFrustumCenterZAtY(bounds, y) + SPOT.z * view + (across ? 0 : Math.sign(side) * beyond));
  }

  // ----------------------------------------------------------------------------------------------
  // Flying
  // ----------------------------------------------------------------------------------------------

  /** One that is away sets off after its flock. True once it is on its way. */
  private join(dt: number, world: FaunaWorld, bird: Bird): boolean {
    if (!bird.flock.here || bird.delay < 0) return false;
    bird.delay -= dt;
    if (bird.delay > 0) return false;
    bird.size = this.sizeOf(bird);
    this.beyondView(world.bounds, bird, bird.pos);
    bird.leaving = false;
    bird.pollen = 0;
    bird.over = 1;
    bird.seated = 0;
    bird.stand = 0;
    bird.fold = bird.furl = bird.flare = 0;
    bird.roll = 0;
    bird.vel.set(0, 0, 0);
    bird.cluster = -1;
    if (!this.setOff(world, bird)) return false;
    bird.yaw = bird.yawGoal = Math.atan2(bird.to.x - bird.pos.x, bird.to.z - bird.pos.z);
    return true;
  }

  /** Flies to the next perch, if there is one. */
  private setOff(world: FaunaWorld, bird: Bird, far = 0): boolean {
    const cluster = this.choosePerch(world, bird, far);
    if (cluster < 0) return false;
    this.leavePerch(world, bird);
    bird.cluster = cluster;
    const along = (Math.random() < 0.5 ? -1 : 1) * (0.06 + Math.random() * 0.1) * this.scale;
    bird.along = world.foliage.footing(cluster, along, bird.flock.cfg.foothold * (0.75 + Math.random() * 0.25));
    bird.visited.push(cluster);
    if (bird.visited.length > REMEMBERED) bird.visited.shift();
    this.seatOf(world, bird, bird.to);
    this.launch(bird, far > 0 ? 1.25 : 1);
    return true;
  }

  /** Off and away, out of the view. */
  private flyAway(world: FaunaWorld, bird: Bird): void {
    this.leavePerch(world, bird);
    bird.leaving = true;
    bird.cluster = -1;
    this.beyondView(world.bounds, bird, bird.to);
    this.launch(bird, 1);
  }

  private launch(bird: Bird, haste: number): void {
    const { cfg } = bird.flock;
    const { from, fromVel, to, toVel, pos } = bird;
    from.copy(pos);
    bird.asideX = bird.asideZ = 0;
    D.subVectors(to, from);
    const dist = Math.max(D.length(), 1e-3);
    D.divideScalar(dist);
    const travel = smoothstep(dist / this.scale, 0.7, 2.2);
    const pace = lerp(cfg.flitSpeed, cfg.travelSpeed, travel) * this.scale * haste * (0.9 + Math.random() * 0.2);
    bird.until = 0.12 + dist / pace;
    // Up from the twig, and up to the next one from a little below.
    if (bird.state === 'away') fromVel.copy(D).multiplyScalar(pace);
    else if (bird.state === 'fly') fromVel.copy(bird.vel);
    else fromVel.copy(D).multiplyScalar(pace * 0.55).setY(D.y * pace * 0.55 + 0.6 * this.scale);
    if (bird.leaving) toVel.copy(D).multiplyScalar(pace);
    else toVel.copy(D).multiplyScalar(pace * 0.35);
    if (bird.state === 'perch') {
      // The wings open upward for the first strong beat.
      bird.phase = WINGS_RISING;
      bird.furl = bird.fold;
      bird.flare = 0;
      bird.vigour = 1;
    }
    bird.state = 'fly';
    bird.age = 0;
    bird.mate = null;
    bird.act = 'look';
  }

  /** Pushes off: the twig springs back. */
  private leavePerch(world: FaunaWorld, bird: Bird): void {
    if (bird.mate) {
      bird.mate.mate = null;
      bird.mate.until = Math.min(bird.mate.until, bird.mate.age + 0.4 + Math.random() * 1.6);
      bird.mate = null;
    }
    bird.delay = -1;
    if (bird.state !== 'perch' || bird.cluster < 0 || world.foliage.clusterCount === 0) return;
    this.kickTwig(world, bird, -0.6, 0.5);
  }

  /** Feet on the twig: along its heading (against it as it pushes off), and down. */
  private kickTwig(world: FaunaWorld, bird: Bird, ahead: number, down: number): void {
    const { twigKick, twigPress, boughShare } = bird.flock.cfg;
    const push = ahead * twigKick * this.scale;
    const press = down * twigPress * this.scale;
    world.foliage.shakeTwig(bird.cluster, Math.sin(bird.yaw) * push, press, Math.cos(bird.yaw) * push, boughShare);
  }

  private vanish(bird: Bird): void {
    bird.state = 'away';
    bird.delay = -1;
    bird.cluster = -1;
    bird.mate = null;
    if (bird.flock.birds.every((other) => other.state === 'away') && bird.flock.here) {
      bird.flock.here = false;
      bird.flock.left = randomIn(CFG.firstAfter[bird.kind]);
    }
  }

  private fly(dt: number, world: FaunaWorld, bird: Bird): void {
    const { pos, vel, from, fromVel, to, toVel, flock } = bird;
    const { cfg } = flock;
    if (!bird.leaving) {
      if (!flock.here || world.foliage.clusterCount === 0) this.flyAway(world, bird);
      // The twig is moving too.
      else this.seatOf(world, bird, to);
    }
    const s = Math.min(1, bird.age / bird.until);
    const T = bird.until;
    const s2 = s * s;
    const s3 = s2 * s;
    const dist = from.distanceTo(to);
    N.copy(from).multiplyScalar(2 * s3 - 3 * s2 + 1);
    N.addScaledVector(fromVel, (s3 - 2 * s2 + s) * T);
    N.addScaledVector(to, 3 * s2 - 2 * s3);
    N.addScaledVector(toVel, (s3 - s2) * T);
    // Never quite straight, and over the flowers in between.
    const middle = Math.sin(Math.PI * s);
    const stray = middle * middle * Math.min(dist * 0.16, 0.28 * this.scale);
    N.x += stray * wander(world.time * 1.7, bird.lane);
    N.z += stray * wander(world.time * 1.7, bird.lane + 1);
    N.y += 4 * s * (1 - s) * Math.min(0.05 + dist * 0.14, 0.24) * this.scale;

    this.makeRoom(dt, bird);
    // Counted in seconds: on the shortest hops there is no time to swerve.
    const free = smoothstep(bird.age, 0, 0.3) * (bird.leaving ? 1 : smoothstep(T - bird.age, 0, 0.3));
    N.x += bird.asideX * free;
    N.z += bird.asideZ * free;

    // Long flights go in bounds: a burst of wing beats, then a glide with closed wings.
    const bounding = !bird.leaving || bird.age > 0.35 ? smoothstep(bird.until, 0.55, 0.9) : 0;
    const beat = (bird.age / cfg.bound + bird.lane * 0.37) % 1;
    const closed = bounding > 0.5 && beat > 1 - cfg.boundClosed && s > 0.14 && (bird.leaving || s < 0.76) ? 1 : 0;
    N.y += bounding * middle * 0.06 * this.scale * Math.sin((beat + cfg.boundClosed * 0.5) * Math.PI * 2);

    if (dt > 0) {
      vel.subVectors(N, pos).divideScalar(dt);
      pos.copy(N);
      // It faces where it is going, and its perch as it comes in.
      const flat = Math.hypot(vel.x, vel.z);
      if (flat > 0.15 * this.scale) bird.yawGoal = Math.atan2(vel.x, vel.z);
      if (!bird.leaving && s > 0.72) bird.yawGoal = this.facing(bird);
      const turn = clamp(turnBetween(bird.yaw, bird.yawGoal) * Math.min(1, dt * 13), -18 * dt, 18 * dt);
      bird.yaw += turn;
      const settling = bird.leaving ? 0 : smoothstep(s, 0.72, 1);
      const climb = Math.atan2(vel.y, Math.max(flat, 0.5));
      bird.pitch = approach(bird.pitch, lerp(clamp(0.08 + climb * 0.6, -0.35, 0.6), 0.62, settling), 11, dt);
      bird.roll = approach(bird.roll, clamp((-turn / dt) * 0.1, -0.75, 0.75) * (1 - settling), 9, dt);

      // Wings: strongest at the start and while it brakes. The beat itself is never smoothed, or it goes flat.
      const { cruise, exposure } = CFG.stroke;
      bird.vigour = approach(bird.vigour, lerp(cruise, 1, Math.max(settling, 1 - smoothstep(s, 0, 0.35))), 12, dt);
      bird.flare = approach(bird.flare, settling, 24, dt);
      bird.furl = approach(bird.furl, closed ? 0.95 : 0, closed ? 24 : 32, dt);
      const pace = closed ? 0 : cfg.beat * Math.PI * 2 * (1 + 0.12 * settling);
      bird.phase = closed && bird.furl > 0.85 ? WINGS_RISING : (bird.phase + dt * pace) % (Math.PI * 2);
      bird.swing = pace * exposure;
      beatWings(bird, bird);
      bird.tailFan = approach(bird.tailFan, 0.12 + 0.88 * settling, 16, dt);
      bird.tailPitch = approach(bird.tailPitch, -0.35 * settling - 0.05, 12, dt);
      bird.stand = approach(bird.stand, smoothstep(settling, 0.2, 0.8), 18, dt);
      bird.gazeYaw = approach(bird.gazeYaw, clamp(turnBetween(bird.yaw, bird.yawGoal), -0.6, 0.6), 12, dt);
      bird.gazePitch = approach(bird.gazePitch, 0.04, 12, dt);
      bird.gazeRoll = approach(bird.gazeRoll, -bird.roll * 0.6, 14, dt);
    }
    bird.reach = approach(bird.reach, 0.2, 10, dt);
    bird.lean = approach(bird.lean, 0, 10, dt);
    bird.crest = approach(bird.crest, 0, 5, dt);
    bird.fluff = approach(bird.fluff, 1, 8, dt);
    bird.seated = approach(bird.seated, 0, 16, dt);
    this.cover(dt, world, bird, 1);

    // White-eyes get out of a bulbul's way before it is there.
    if (bird.kind === 'bulbul' && !bird.leaving && s > 0.5) this.bully(bird);
    if (s < 1) return;
    if (bird.leaving) this.vanish(bird);
    else this.land(world, bird);
  }

  /** Birds in the air ease apart before they fly through each other, as seen from above. */
  private makeRoom(dt: number, bird: Bird): void {
    const { apart, briskness, speed, most } = CFG.flightRoom;
    let x = 0;
    let z = 0;
    for (const other of this.birds) {
      if (other === bird || other.state !== 'fly') continue;
      const dx = bird.pos.x - other.pos.x;
      const dz = bird.pos.z - other.pos.z;
      const want = apart * 0.5 * (bird.size + other.size);
      const dist = Math.hypot(dx, dz);
      if (dist >= want) continue;
      const push = (want - dist) / Math.max(dist, 0.02);
      x += dx * push;
      z += dz * push;
    }
    const fade = Math.exp(-dt * 0.9);
    const step = dt * Math.min(briskness, (speed * this.scale) / Math.max(Math.hypot(x, z), 1e-3));
    bird.asideX = bird.asideX * fade + x * step;
    bird.asideZ = bird.asideZ * fade + z * step;
    const limit = (most * bird.size) / Math.max(Math.hypot(bird.asideX, bird.asideZ), most * bird.size);
    bird.asideX *= limit;
    bird.asideZ *= limit;
  }

  private land(world: FaunaWorld, bird: Bird): void {
    const { cfg } = bird.flock;
    const { foliage } = world;
    bird.state = 'perch';
    bird.age = 0;
    bird.tailSwing = bird.kind === 'bulbul' ? 0.55 : 0.3;
    bird.tailClock = 0;
    if (bird.kind === 'bulbul') bird.crest = Math.max(bird.crest, 0.9);
    this.kickTwig(world, bird, 1, 1);
    if (Math.random() < cfg.landingPetals) {
      foliage.knockPetal(bird.cluster);
      if (bird.kind === 'bulbul' && Math.random() < 0.35) foliage.knockPetal(bird.cluster);
    }
    foliage.woodAt(bird.cluster, bird.along, bird.lastFoot);
    if (bird.mate) return this.rest(bird, bird.mate.until - bird.mate.age);
    bird.hidden = Math.random() < cfg.hideChance;
    bird.hang = Math.random() < cfg.hangChance ? randomIn(cfg.hang) * (Math.random() < 0.5 ? -1 : 1) : 0;
    bird.flowers = Math.round(randomIn(cfg.flowers));
    this.lookAbout(bird);
  }

  // ----------------------------------------------------------------------------------------------
  // On the twig
  // ----------------------------------------------------------------------------------------------

  /** Middle of the body of a bird standing upright at its place on the twig. */
  private seatOf(world: FaunaWorld, bird: Bird, out: THREE.Vector3): THREE.Vector3 {
    world.foliage.woodAt(bird.cluster, bird.along, out, bird.twig);
    bird.girth = world.foliage.girthAt(bird.cluster, bird.along);
    out.y += standHeight(bird.kind) * bird.size + bird.girth;
    return out;
  }

  /** Heading across its twig, the way round that takes the smaller turn; like its mate's, if it joins one. */
  private facing(bird: Bird): number {
    if (bird.mate && bird.state === 'fly') return bird.mate.yawGoal;
    const across = Math.atan2(-bird.twig.z, bird.twig.x);
    return Math.abs(turnBetween(bird.yaw, across)) < Math.PI / 2 ? across : across + Math.PI;
  }

  private sit(dt: number, world: FaunaWorld, bird: Bird): void {
    const { foliage } = world;
    if (bird.delay >= 0 && (bird.delay -= dt) <= 0) {
      bird.delay = -1;
      if (!bird.flock.here || foliage.clusterCount === 0) return this.flyAway(world, bird);
      if (this.setOff(world, bird, 0.9)) return;
      return this.flyAway(world, bird);
    }
    if (foliage.clusterCount === 0) {
      // Its bough is gone: up and away from where it was.
      bird.delay = Math.min(bird.delay < 0 ? 0.03 : bird.delay, 0.03);
      return;
    }
    if (bird.age > bird.until) this.next(world, bird);
    if (bird.state !== 'perch') return;

    foliage.bearWeight(bird.cluster, bird.along, bird.flock.cfg.weight * this.scale);
    foliage.woodAt(bird.cluster, bird.along, P, bird.twig);
    // A twig that jerks unsettles it: it balances with wings and tail.
    const jerk = dt > 0 ? P.distanceTo(bird.lastFoot) / dt : 0;
    // It rides on the twig.
    bird.pos.add(P).sub(bird.lastFoot);
    bird.lastFoot.copy(P);
    bird.unrest = approach(bird.unrest, clamp((jerk - 0.14) * 1.4, 0, 1), jerk > 0.14 ? 9 : 2.5, dt);

    const { size, kind } = bird;
    const height = standHeight(kind) * size + bird.girth;
    const hanging = bird.act === 'rest' ? 0 : bird.hang;
    bird.roll = approach(bird.roll, hanging, 9, dt);

    if (bird.act === 'sip') this.drink(dt, world, bird);
    else this.lookRound(dt, bird);
    const turn = turnBetween(bird.yaw, bird.yawGoal);
    bird.yaw += clamp(turn * Math.min(1, dt * 12), -11 * dt, 11 * dt);

    // Its feet hold the twig, the body stands or hangs off it.
    U.set(-Math.sin(bird.roll) * Math.cos(bird.yaw), Math.cos(bird.roll), Math.sin(bird.roll) * Math.sin(bird.yaw));
    N.copy(P).addScaledVector(U, height);
    N.x += Math.sin(bird.yaw) * bird.lean * size;
    N.z += Math.cos(bird.yaw) * bird.lean * size;
    // The last bit of the flight, then with the twig.
    bird.pos.lerp(N, 1 - Math.exp(-dt * lerp(26, 60, smoothstep(bird.age, 0, 0.3))));
    bird.vel.set(0, 0, 0);

    bird.tailClock += dt;
    bird.tailSwing *= Math.exp(-dt * 3.6);
    if (bird.tailSwing < 0.04 && Math.random() < dt * (kind === 'bulbul' ? 0.35 : 0.2)) {
      bird.tailSwing = 0.3;
      bird.tailClock = 0;
    }
    const swing = bird.tailSwing * Math.sin(bird.tailClock * (kind === 'bulbul' ? 13 : 20));
    bird.tailPitch = approach(bird.tailPitch, swing - 0.08 - 0.25 * bird.unrest, 26, dt);
    bird.tailFan = approach(bird.tailFan, 0.1 + 0.4 * bird.unrest + Math.abs(swing) * 0.5, 9, dt);
    const flutter = bird.unrest * (0.35 + 0.3 * wander(world.time * 6, bird.lane + 4));
    bird.swing = 0;
    bird.fold = approach(bird.fold, 1 - clamp(flutter, 0, 0.55), 15, dt);
    bird.lift = approach(bird.lift, 0.35, 12, dt);
    bird.twist = approach(bird.twist, 0, 12, dt);
    bird.wrist = approach(bird.wrist, 0, 12, dt);
    bird.stand = approach(bird.stand, 1, 22, dt);
    bird.seated = approach(bird.seated, 1, 9, dt);
    bird.crest = approach(bird.crest, 0.22, 1.1, dt);
    bird.fluff = approach(bird.fluff, bird.act === 'rest' ? 1.07 : 1, 2.5, dt);
    this.cover(dt, world, bird, bird.hidden && bird.age > 0.25 ? 0 : 1);
  }

  /** The next thing: a flower, a look round, or on to another twig. */
  private next(world: FaunaWorld, bird: Bird): void {
    if (!bird.flock.here) return this.flyAway(world, bird);
    if (bird.act === 'look' && bird.flowers > 0 && this.findFlower(world, bird)) {
      bird.flowers--;
      bird.act = 'sip';
      bird.sipped = false;
      bird.age = 0;
      bird.until = 0.22 + randomIn(bird.flock.cfg.sipTime);
      return;
    }
    if (bird.act === 'sip' && bird.flowers > 0) return this.lookAbout(bird);
    if (bird.kind === 'whiteEye' && bird.act !== 'rest' && Math.random() < CFG.huddleChance && this.huddle(world, bird)) return;
    if (!this.setOff(world, bird)) this.lookAbout(bird);
  }

  private lookAbout(bird: Bird): void {
    bird.act = 'look';
    bird.age = 0;
    bird.until = randomIn(bird.flock.cfg.lookTime);
    bird.glance = 0;
    bird.yawGoal = this.facing(bird);
  }

  /** Settles down beside another one; the time is up for both together. */
  private rest(bird: Bird, seconds: number): void {
    bird.act = 'rest';
    bird.age = 0;
    bird.until = seconds;
    bird.hang = 0;
    bird.hidden = false;
    bird.glance = 0;
    bird.flowers = 0;
  }

  /** Mejiro-oshi: calls the nearest one of its flock to its side. */
  private huddle(world: FaunaWorld, bird: Bird): boolean {
    let mate: Bird | null = null;
    let nearest = 1.5 * this.scale;
    for (const other of bird.flock.birds) {
      if (other === bird || other.state !== 'perch' || other.mate || other.delay >= 0) continue;
      const dist = other.pos.distanceTo(bird.pos);
      if (dist < nearest) {
        nearest = dist;
        mate = other;
      }
    }
    if (!mate) return false;
    const gap = CFG.huddleGap * bird.size;
    // There must be room on the twig, and the twig must be fairly level.
    const { foliage } = world;
    for (const side of [gap, -gap]) {
      foliage.woodAt(bird.cluster, bird.along, P);
      const beside = foliage.footing(bird.cluster, bird.along + side, 0.88);
      foliage.woodAt(bird.cluster, beside, Q);
      if (P.distanceTo(Q) < gap * 0.9 || Math.abs(P.y - Q.y) > gap * 0.5) continue;
      if (!this.isFree(Q, mate, bird, 0.2 * this.scale)) continue;
      const seconds = randomIn(CFG.huddleTime);
      this.leavePerch(world, mate);
      mate.cluster = bird.cluster;
      mate.along = beside;
      this.rest(bird, seconds);
      bird.yawGoal = this.facing(bird);
      this.seatOf(world, mate, mate.to);
      this.launch(mate, 1);
      mate.mate = bird;
      bird.mate = mate;
      return true;
    }
    return false;
  }

  /** A flower of its cluster that its bill can reach from here: written to the bird. */
  private findFlower(world: FaunaWorld, bird: Bird): boolean {
    const { foliage } = world;
    const { size, kind } = bird;
    foliage.woodAt(bird.cluster, bird.along, P);
    P.y += standHeight(kind) * size * Math.cos(bird.hang);
    const want = billReach(kind) * size;
    let best = want * 0.55;
    for (let i = 0; i < 9; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.36 * Math.sqrt(Math.random());
      foliage.flowerAt(bird.cluster, Math.cos(a) * r, Math.sin(a) * r, Q);
      const off = Math.abs(Q.distanceTo(P) - want);
      // Not over its shoulder.
      const turn = Math.abs(turnBetween(bird.yaw, Math.atan2(Q.x - P.x, Q.z - P.z)));
      const cost = off + turn * 0.05 * size;
      if (cost >= best) continue;
      best = cost;
      bird.flowerX = Math.cos(a) * r;
      bird.flowerZ = Math.sin(a) * r;
    }
    return best < want * 0.55;
  }

  /** Turns to its flower, puts its bill in and drinks in small dips. */
  private drink(dt: number, world: FaunaWorld, bird: Bird): void {
    const { size, kind, pos } = bird;
    world.foliage.flowerAt(bird.cluster, bird.flowerX, bird.flowerZ, F);
    D.subVectors(F, pos);
    const flat = Math.hypot(D.x, D.z);
    bird.yawGoal = Math.atan2(D.x, D.z);
    const down = Math.atan2(D.y, Math.max(flat, 0.02));
    bird.pitch = approach(bird.pitch, clamp(down * 0.7, -0.7, 0.35), 9, dt);
    bird.lean = approach(bird.lean, clamp(D.length() / size - billReach(kind) + 0.02, -leanReach(kind), leanReach(kind)), 9, dt);

    // The head finds the flower however the body stands or hangs.
    POSE.set(-bird.pitch, bird.yaw, bird.roll);
    TURN.setFromEuler(POSE);
    const [nx, ny, nz] = neckBase(kind);
    N.set(nx, ny, nz).applyQuaternion(TURN).multiplyScalar(size).add(pos);
    D.subVectors(F, N);
    const need = D.length() / size - headLength(kind);
    D.applyQuaternion(TURN.invert());
    const t = bird.age;
    const inside = smoothstep(t, 0.16, 0.26) * (1 - smoothstep(t, bird.until - 0.08, bird.until));
    const dip = inside * (0.5 + 0.5 * Math.sin(t * 17 + bird.lane));
    bird.reach = approach(bird.reach, clamp(need / NECK_STRETCH, -0.8, 1) * inside - dip * 0.55 - 0.35 * (1 - inside), 24, dt);
    bird.gazeYaw = approach(bird.gazeYaw, clamp(Math.atan2(D.x, Math.max(D.z, 0.01)), -1.5, 1.5), 20, dt);
    const tilt = Math.atan2(D.y, Math.hypot(D.x, D.z));
    bird.gazePitch = approach(bird.gazePitch, clamp(tilt, -1.2, 0.9) + bird.pitch + (1 - inside) * 0.25, 20, dt);
    bird.gazeRoll = approach(bird.gazeRoll, 0.35 * wander(t * 2.3, bird.lane + 6), 10, dt);
    if (bird.sipped || t < 0.3) return;
    bird.sipped = true;
    bird.pollen = Math.min(1, bird.pollen + (1 - bird.pollen) * 0.22);
    const { sipPetals } = bird.flock.cfg;
    this.kickTwig(world, bird, 0.12, 0.12);
    if (Math.random() < sipPetals) world.foliage.knockPetal(bird.cluster);
  }

  /** Quick turns of the head, first this eye, then the other; resting, it also preens. */
  private lookRound(dt: number, bird: Bird): void {
    const { act, kind } = bird;
    bird.glance -= dt;
    if (bird.glance <= 0) {
      const dice = Math.random();
      if (act === 'rest' && dice < 0.4) {
        // Over its shoulder into the feathers of its back, or its neighbour's neck.
        bird.glanceYaw = (Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 0.8);
        bird.glancePitch = -0.45;
        bird.glanceRoll = 0;
        bird.glance = 0.9 + Math.random() * 1.6;
      } else {
        bird.glanceYaw = (Math.random() * 2 - 1) * 1.15;
        bird.glancePitch = Math.random() * 0.5 - 0.15;
        bird.glanceRoll = (Math.random() * 2 - 1) * 0.6;
        bird.glance = act === 'rest' ? 0.5 + Math.random() * 1.8 : 0.14 + Math.random() * (kind === 'bulbul' ? 0.7 : 0.4);
      }
    }
    const preening = Math.abs(bird.glanceYaw) > 1.4;
    const nibble = preening ? 0.1 * Math.sin(bird.age * 24) : 0;
    bird.gazeYaw = approach(bird.gazeYaw, bird.glanceYaw, 20, dt);
    bird.gazePitch = approach(bird.gazePitch, bird.glancePitch + nibble, 20, dt);
    // Hanging, it keeps its head level.
    bird.gazeRoll = approach(bird.gazeRoll, bird.glanceRoll - clamp(bird.roll * 0.6, -0.9, 0.9), 20, dt);
    bird.reach = approach(bird.reach, act === 'rest' ? -0.75 : -0.1 + 0.35 * Math.abs(bird.glancePitch), 9, dt);
    bird.pitch = approach(bird.pitch, POSTURE[kind] * (act === 'rest' ? 0.5 : 1), 8, dt);
    bird.lean = approach(bird.lean, 0, 7, dt);
  }

  // ----------------------------------------------------------------------------------------------
  // Where to go
  // ----------------------------------------------------------------------------------------------

  /** Nobody else sits at or flies to a place within `room` of `at`. */
  private isFree(at: THREE.Vector3, bird: Bird, except: Bird | null, room: number): boolean {
    for (const other of this.birds) {
      if (other === bird || other === except || other.state === 'away' || other.leaving) continue;
      const place = other.state === 'fly' ? other.to : other.pos;
      const apart = other.kind === bird.kind ? room : Math.max(room, bird.kind === 'bulbul' ? 0.16 * this.scale : 0.5 * this.scale);
      if (Math.hypot(place.x - at.x, place.z - at.z) < apart) return false;
    }
    return true;
  }

  /** The cluster to go to next: an easy flight away, where the flock is, not one just emptied. */
  private choosePerch(world: FaunaWorld, bird: Bird, far: number): number {
    const { flock } = bird;
    const { cfg, focus } = flock;
    const { foliage } = world;
    const k = this.scale;
    const arriving = bird.cluster < 0;
    const hop = randomIn(cfg.hop) * k;
    // A bulbul fancies the very flowers a white-eye is at.
    let prey: Bird | null = null;
    if (bird.kind === 'bulbul' && Math.random() < CFG.bullyChance) {
      prey = this.birds.find((other) => other.kind === 'whiteEye' && other.state === 'perch') ?? null;
    }
    let best = Infinity;
    let chosen = -1;
    for (const i of flock.perches) {
      if (i === bird.cluster) continue;
      foliage.woodAt(i, foliage.footing(i, 0, cfg.foothold), P);
      const dist = Math.hypot(P.x - bird.pos.x, P.z - bird.pos.z);
      if (!arriving && dist < (far > 0 ? far : 0.12) * k) continue;
      const goal = prey ? prey.pos : focus;
      let cost = Math.hypot(P.x - goal.x, P.z - goal.z) * (prey ? 3 : 0.8) + Math.random() * 0.7 * k;
      if (!arriving) cost += Math.abs(dist - Math.max(hop, far * k * 1.2)) * 0.9;
      if (bird.visited.includes(i)) cost += 0.8 * k;
      if (cost < best && this.isFree(P, bird, null, cfg.room * k)) {
        best = cost;
        chosen = i;
      }
    }
    return chosen;
  }

  /** White-eyes near the perch a bulbul comes to make way. */
  private bully(bird: Bird): void {
    for (const other of this.birds) {
      if (other.kind !== 'whiteEye' || other.state !== 'perch' || other.delay >= 0) continue;
      if (Math.hypot(other.pos.x - bird.to.x, other.pos.z - bird.to.z) > CFG.bullyReach * this.scale) continue;
      other.delay = 0.02 + Math.random() * 0.2;
      bird.crest = 1;
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Seen from above
  // ----------------------------------------------------------------------------------------------

  /** In front of the blossoms or among them, and always behind the sprigs right under the lens. */
  private cover(dt: number, world: FaunaWorld, bird: Bird, over: number): void {
    const { bounds, foliage } = world;
    const { pos } = bird;
    let goal = over;
    if (goal > 0 && foliage.clusterCount > 0) {
      const view = pondViewScaleAtY(bounds, pos.y);
      const seenZ = (pos.z - pondFrustumCenterZAtY(bounds, pos.y)) / view;
      goal *= 1 - foliage.sprigCover(pos.x / view, seenZ, (0.3 * bird.size) / view);
    }
    if (bird.over >= 1) bird.emerging = false;
    else if (bird.over <= 0) bird.emerging = true;
    bird.over += clamp(goal - bird.over, -5 * dt, 5 * dt);
  }

  private castShadow(world: FaunaWorld, bird: Bird, shadows: FaunaShadows): void {
    const { pos, size } = bird;
    const strength = CFG.floorShadow * (1 - bird.seated);
    if (strength < 0.01 || viewInsetAtHeight(world.bounds, pos.x, pos.y, pos.z) < -size) return;
    const span = lerp(1.25, 0.4, bird.fold);
    shadows.addFloor(world, pos.x, pos.y, pos.z, bird.yaw, size * 0.8, size * span, strength);
  }
}

function createBird(who: number, nth: number, flock: Flock): Bird {
  const vector = (): THREE.Vector3 => new THREE.Vector3();
  const build = (nth * 0.618 + 0.4) % 1;
  return {
    who,
    nth,
    flock,
    kind: flock.kind,
    lane: 700 + who * 13,
    build,
    state: 'away',
    age: 0,
    until: 0,
    delay: -1,
    leaving: false,
    cluster: -1,
    along: 0,
    visited: [],
    act: 'look',
    flowers: 0,
    flowerX: 0,
    flowerZ: 0,
    sipped: false,
    hang: 0,
    hidden: false,
    mate: null,
    pos: vector(),
    twig: vector(),
    lastFoot: vector(),
    girth: 0,
    from: vector(),
    fromVel: vector(),
    to: vector(),
    toVel: vector(),
    vel: vector(),
    asideX: 0,
    asideZ: 0,
    phase: who,
    vigour: 1,
    flare: 0,
    furl: 0,
    swing: 0,
    yawGoal: 0,
    glance: 0,
    glanceYaw: 0,
    glancePitch: 0,
    glanceRoll: 0,
    tailSwing: 0,
    tailClock: 0,
    unrest: 0,
    lean: 0,
    size: flock.cfg.size[0],
    yaw: 0,
    roll: 0,
    pollen: 0,
    over: 1,
    emerging: false,
    seated: 0,
    fold: 0,
    lift: 0,
    twist: 0,
    wrist: 0,
    pitch: 0,
    gazeYaw: 0,
    gazePitch: 0,
    gazeRoll: 0,
    reach: 0,
    tailPitch: 0,
    tailFan: 0,
    crest: 0,
    stand: 0,
    fluff: 1,
  };
}

const P = new THREE.Vector3();
const Q = new THREE.Vector3();
const D = new THREE.Vector3();
const N = new THREE.Vector3();
const U = new THREE.Vector3();
const F = new THREE.Vector3();
const TURN = new THREE.Quaternion();
const POSE = new THREE.Euler(0, 0, 0, 'YZX');
const SPOT = { x: 0, z: 0 };
