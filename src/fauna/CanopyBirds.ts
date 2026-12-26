import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, PondBounds } from '../types/pond';
import { hourCurve } from '../utils/hourCurve';
import { pondFrustumCenterZAtY, pondHalfWidthAtZ, pondViewScaleAtY, pondXZFromNorm } from '../utils/pondFrustum';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';
import { beatWings, billReach, headLength, leanReach, NECK_STRETCH, neckBase, standHeight, type BirdKind } from './birdModel';
import { BirdView, type BirdFigure } from './BirdView';
import type { FaunaLight } from './faunaShading';
import type { FaunaShadows } from './FaunaShadows';
import { approach, bringInside, canopyEdge, randomIn, turnBetween, viewInsetAtHeight, type FaunaWorld } from './faunaWorld';
import { Perches, underBadge } from './perches';
import { isBathWater, ShoreSpots, type ShoreSpot } from './shoreSpots';
import { WaterSpray } from './WaterSpray';

const CFG = POND_CONFIG.fauna.birds;
const WATER = CFG.water;
const { clamp, lerp, smoothstep } = THREE.MathUtils;

type State = 'away' | 'fly' | 'perch' | 'wash';
/** What it does on its twig; at the water it also hops, drinks and shakes its feathers dry. */
type Act = 'look' | 'sip' | 'rest' | 'hop' | 'gulp' | 'shake';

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
  /** Seconds until some of them are thirsty. */
  thirst: number;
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
  /** Points it passes on its way (`legs` of them), the one it heads for now, where it lands after them, and its pace. */
  readonly route: readonly THREE.Vector3[];
  legs: number;
  leg: number;
  readonly goal: THREE.Vector3;
  pace: number;
  /** Seconds since it took off. */
  air: number;

  /** Seconds until it goes down to drink (< 0: not thirsty), the place it has picked, and the one it is at or flies to. */
  thirst: number;
  wish: ShoreSpot | null;
  spot: ShoreSpot | null;
  /** Its way leads down to the water; `low` follows once it is clear of the boughs. */
  down: boolean;
  low: boolean;
  atEdge: boolean;
  gulps: number;
  baths: number;
  /** How often it still waits for open water to bathe in. */
  waits: number;
  /** On its way into the water, and wet from it. */
  bathing: boolean;
  wet: boolean;
  /** One hop on the stone. */
  readonly hopFrom: THREE.Vector3;
  readonly hopTo: THREE.Vector3;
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
/** Points of a way that lie lower than this (× scale) are passed level, over the water. */
const SKIMMING = 1;
/** Drops fly over the stones and what sits on them, and in front of a bird on the water. */
const SPRAY_ORDER = 22.5;
/** Where in the beat the wings open from closed: on their way up (radians). */
const WINGS_RISING = 0;

/**
 * Birds in the cherry boughs. A flock of white-eyes comes over the pond, works through the blossoms
 * bough by bough (flitting and hopping from twig to twig, hanging sideways to put its bills into
 * the flowers, now and then two resting side by side) and moves on. Bulbuls come alone or in
 * twos in bounding flight, drink from the larger sprays, hop on along the branches and drive the
 * small birds away. Twigs dip under them, petals come loose, and pollen gathers on their faces.
 * Now and then some come down to a boulder at the bank, low over the water, to drink; bulbuls also
 * bathe, dropping onto the water and straight up again.
 * They are out by day in the cherry season, in dry weather without a strong wind.
 */
export class CanopyBirds {
  public readonly view: BirdView;
  public readonly spray: WaterSpray;
  private readonly shore = new ShoreSpots();
  private shoreKnown = false;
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

  constructor(
    private readonly perches: Perches,
    shading: UnderwaterShadingUniforms,
    light: FaunaLight,
    hdr: boolean,
    samples: number,
  ) {
    this.flocks = (['whiteEye', 'bulbul'] as const).map((kind) => {
      const flock: Flock = {
        kind,
        cfg: CFG[kind],
        birds: [],
        here: false,
        barred: true,
        left: 0,
        shift: 0,
        thirst: 0,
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
    this.spray = new WaterSpray(shading, light);
    this.spray.mesh.renderOrder = SPRAY_ORDER;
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

  /** The stones were laid out anew: those down at the water are gone, and soon back. */
  public settle(): void {
    this.shoreKnown = false;
    for (const bird of this.birds) {
      this.leaveShore(bird);
      if (bird.state !== 'away' && (bird.low || bird.down)) this.dropOut(bird);
    }
    this.spray.clear();
  }

  /** A koi gulps at the surface: whoever drinks right there flies up. */
  public onKoiGulp(x: number, z: number): void {
    for (const bird of this.birds) {
      if (!bird.spot || bird.state !== 'perch' || bird.delay >= 0) continue;
      if (Math.hypot(bird.pos.x - x, bird.pos.z - z) < WATER.koiReach * this.scale) bird.delay = 0.05 + Math.random() * 0.15;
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
      else if ((bird.state as State) === 'wash') this.wash(dt, world, bird);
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
    this.spray.update(dt, world.events);
  }

  public dispose(): void {
    this.view.dispose();
    this.spray.dispose();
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
      if (bird.state !== 'perch' || bird.nth >= this.strength(bird.flock) || !bird.flock.perches.includes(bird.cluster)) {
        this.dropOut(bird);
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

  /** Its length at height `y`: in the boughs it is drawn as much larger as they are, at the water in its true size. */
  private sizeOf(bird: Bird, y = Infinity): number {
    const [small, large] = bird.flock.cfg.size;
    return lerp(small, large, bird.build) * lerp(1, this.scale, smoothstep(y, CFG.growBetween[0], CFG.growBetween[1]));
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
      flock.thirst = randomIn(WATER.thirstFirst[kind]);
      this.moveOn(world, flock);
      for (const bird of birds) bird.delay = bird.nth < this.strength(flock) ? bird.nth * randomIn(cfg.follow) : -1;
      this.chooseWay();
      return;
    }

    flock.left -= dt;
    flock.shift -= dt;
    flock.thirst -= dt;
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
    } else if (flock.thirst <= 0) {
      flock.thirst = this.callToWater(world, flock) ? randomIn(WATER.thirstAgain[kind]) : 2 + Math.random() * 3;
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
    // A bulbul may come in low over the water and swing up into the boughs.
    bird.low = bird.kind === 'bulbul' && Math.random() < WATER.lowPassChance;
    if (!this.setOff(world, bird)) return false;
    bird.size = this.sizeOf(bird, bird.pos.y);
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
    bird.legs = 0;
    if (bird.low) this.planUp(world.bounds, bird);
    bird.down = false;
    this.launch(bird, far > 0 ? 1.25 : 1);
    return true;
  }

  /** Off and away, out of the view. */
  private flyAway(world: FaunaWorld, bird: Bird): void {
    this.leavePerch(world, bird);
    bird.leaving = true;
    bird.cluster = -1;
    bird.bathing = false;
    bird.legs = 0;
    bird.down = bird.low || (bird.state === 'perch' && bird.kind === 'bulbul' && Math.random() < WATER.lowPassChance);
    if (bird.down) this.planLowExit(world.bounds, bird);
    else this.beyondView(world.bounds, bird, bird.to);
    this.launch(bird, 1);
  }

  private launch(bird: Bird, haste: number): void {
    const { cfg } = bird.flock;
    const { from, fromVel, to, toVel, pos, route, goal } = bird;
    from.copy(pos);
    bird.asideX = bird.asideZ = 0;
    bird.air = bird.leg = 0;
    goal.copy(to);
    const direct = bird.legs === 0;
    if (!direct) to.copy(route[0]);
    D.subVectors(to, from);
    const dist = Math.max(D.length(), 1e-3);
    D.divideScalar(dist);
    const travel = direct ? smoothstep(dist / this.scale, 0.7, 2.2) : 1;
    const pace = lerp(cfg.flitSpeed, cfg.travelSpeed, travel) * this.scale * haste * (0.9 + Math.random() * 0.2);
    bird.pace = pace;
    bird.until = 0.12 + dist / pace;
    // Up from the twig, and up to the next one from a little below.
    if (bird.state === 'away') fromVel.copy(D).multiplyScalar(pace);
    else if (bird.state === 'fly') fromVel.copy(bird.vel);
    else fromVel.copy(D).multiplyScalar(pace * 0.55).setY(D.y * pace * 0.55 + (bird.state === 'wash' ? 1.5 : 0.6) * this.scale);
    if (!direct) this.passBy(bird);
    else if (bird.bathing) toVel.copy(D).multiplyScalar(pace * 0.75).setY(-0.9);
    else if (bird.leaving) toVel.copy(D).multiplyScalar(pace);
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

  /** Velocity at the end of this leg: along the way from the point before to the one after, level over the water. */
  private passBy(bird: Bird): void {
    const { route, legs, leg, from, to, goal, toVel, pace } = bird;
    toVel.subVectors(leg + 1 < legs ? route[leg + 1] : goal, from);
    if (to.y < SKIMMING * this.scale) toVel.y = 0;
    toVel.setLength(Math.max(pace * 0.9, 1e-3));
  }

  /** Past one point of its way and on to the next. */
  private nextLeg(bird: Bird): void {
    const { route, legs, from, fromVel, to, toVel, goal, pace } = bird;
    from.copy(to);
    fromVel.copy(toVel);
    bird.leg++;
    const last = bird.leg >= legs;
    to.copy(last ? goal : route[bird.leg]);
    const dist = Math.max(from.distanceTo(to), 1e-3);
    if (last) toVel.subVectors(to, from).multiplyScalar((bird.leaving ? 1 : 0.35) * (pace / dist));
    else this.passBy(bird);
    // The rest of this frame already belongs to the new leg.
    bird.age -= bird.until;
    bird.until = (last ? 0.12 : 0) + dist / pace;
  }

  /** Pushes off: the twig springs back. */
  private leavePerch(world: FaunaWorld, bird: Bird): void {
    if (bird.mate) {
      bird.mate.mate = null;
      bird.mate.until = Math.min(bird.mate.until, bird.mate.age + 0.4 + Math.random() * 1.6);
      bird.mate = null;
    }
    bird.delay = -1;
    this.leaveShore(bird);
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

  /** Gone as the picture changes. Unless there is no more room for so many, it is soon back. */
  private dropOut(bird: Bird): void {
    this.vanish(bird);
    if (bird.flock.here && bird.nth < this.strength(bird.flock)) bird.delay = 0.5 + Math.random() * 3;
  }

  private vanish(bird: Bird): void {
    this.leaveShore(bird);
    bird.state = 'away';
    bird.delay = -1;
    bird.cluster = -1;
    bird.mate = null;
    bird.legs = 0;
    bird.low = bird.down = bird.bathing = bird.wet = false;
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
      else if (!bird.spot && bird.leg >= bird.legs) this.seatOf(world, bird, to);
    }
    bird.air += dt;
    if (bird.leg < bird.legs && bird.age >= bird.until) this.nextLeg(bird);
    const direct = bird.legs === 0;
    const landing = !bird.leaving && !bird.bathing && bird.leg >= bird.legs;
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
    if (direct) N.y += 4 * s * (1 - s) * Math.min(0.05 + dist * 0.14, 0.24) * this.scale;

    this.makeRoom(dt, bird);
    // Counted in seconds: on the shortest hops there is no time to swerve.
    const free = smoothstep(bird.age, 0, 0.3) * (bird.leaving ? 1 : smoothstep(T - bird.age, 0, 0.3));
    N.x += bird.asideX * free;
    N.z += bird.asideZ * free;

    // Long flights go in bounds: a burst of wing beats, then a glide with closed wings.
    const bounding = !bird.leaving || bird.age > 0.35 ? smoothstep(bird.until, 0.55, 0.9) : 0;
    const beat = (bird.air / cfg.bound + bird.lane * 0.37) % 1;
    const closed = bounding > 0.5 && beat > 1 - cfg.boundClosed && (s > 0.14 || bird.leg > 0) && (!landing || s < 0.76) && !bird.bathing ? 1 : 0;
    N.y += bounding * (direct ? middle : middle * middle) * 0.06 * this.scale * Math.sin((beat + cfg.boundClosed * 0.5) * Math.PI * 2);

    if (dt > 0) {
      vel.subVectors(N, pos).divideScalar(dt);
      pos.copy(N);
      bird.size = this.sizeOf(bird, pos.y);
      // It faces where it is going, and its perch as it comes in.
      const flat = Math.hypot(vel.x, vel.z);
      if (flat > 0.15 * this.scale) bird.yawGoal = Math.atan2(vel.x, vel.z);
      if (landing && !bird.spot && s > 0.72) bird.yawGoal = this.facing(bird);
      const turn = clamp(turnBetween(bird.yaw, bird.yawGoal) * Math.min(1, dt * 13), -18 * dt, 18 * dt);
      bird.yaw += turn;
      const settling = landing ? smoothstep(s, 0.72, 1) : 0;
      // Breast and feet first into the water.
      const reaching = bird.bathing ? smoothstep(s, 0.55, 1) : settling;
      const climb = Math.atan2(vel.y, Math.max(flat, 0.5));
      bird.pitch = approach(bird.pitch, lerp(clamp(0.08 + climb * 0.6, -0.35, 0.6), 0.62, settling), 11, dt);
      bird.roll = approach(bird.roll, clamp((-turn / dt) * 0.1, -0.75, 0.75) * (1 - settling), 9, dt);

      // Wings: strongest at the start and while it brakes. The beat itself is never smoothed, or it goes flat.
      const { cruise, exposure } = CFG.stroke;
      bird.vigour = approach(bird.vigour, lerp(cruise, 1, Math.max(settling, 1 - smoothstep(bird.leg > 0 ? 1 : s, 0, 0.35))), 12, dt);
      bird.flare = approach(bird.flare, settling, 24, dt);
      bird.furl = approach(bird.furl, closed ? 0.95 : 0, closed ? 24 : 32, dt);
      const pace = closed ? 0 : cfg.beat * Math.PI * 2 * (1 + 0.12 * settling);
      bird.phase = closed && bird.furl > 0.85 ? WINGS_RISING : (bird.phase + dt * pace) % (Math.PI * 2);
      bird.swing = pace * exposure;
      beatWings(bird, bird);
      bird.tailFan = approach(bird.tailFan, 0.12 + 0.88 * settling, 16, dt);
      bird.tailPitch = approach(bird.tailPitch, -0.35 * settling - 0.05, 12, dt);
      bird.stand = approach(bird.stand, smoothstep(reaching, 0.2, 0.8), 18, dt);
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
    // Under or over the boughs: that changes only where they do not reach.
    if (bird.low !== bird.down && ((!bird.down && landing) || this.besideBoughs(world.bounds, bird))) bird.low = bird.down;

    // White-eyes get out of a bulbul's way before it is there.
    if (bird.kind === 'bulbul' && landing && s > 0.5) this.bully(bird);
    if (s < 1) return;
    if (bird.leg < bird.legs) return;
    if (bird.bathing) this.splashDown(world, bird);
    else if (bird.leaving) this.vanish(bird);
    else if (bird.spot) this.landAtWater(bird);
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
    if (bird.wish && (bird.thirst -= dt) <= 0) return this.goDown(world, bird);
    if (bird.age > bird.until) this.next(world, bird);
    if (bird.state !== 'perch') return;
    if (bird.spot) return this.stayAtWater(dt, world, bird, bird.spot);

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
    this.hold(dt, bird, bird.unrest * (0.35 + 0.3 * wander(world.time * 6, bird.lane + 4)));
    this.cover(dt, world, bird, bird.hidden && bird.age > 0.25 ? 0 : 1);
  }

  /** Tail, wings, legs and feathers of a bird on its feet; `flutter`: how far the wings are open. */
  private hold(dt: number, bird: Bird, flutter: number): void {
    const { kind } = bird;
    bird.tailClock += dt;
    bird.tailSwing *= Math.exp(-dt * 3.6);
    if (bird.tailSwing < 0.04 && Math.random() < dt * (kind === 'bulbul' ? 0.35 : 0.2)) {
      bird.tailSwing = 0.3;
      bird.tailClock = 0;
    }
    const swing = bird.tailSwing * Math.sin(bird.tailClock * (kind === 'bulbul' ? 13 : 20));
    bird.tailPitch = approach(bird.tailPitch, swing - 0.08 - 0.25 * bird.unrest, 26, dt);
    bird.tailFan = approach(bird.tailFan, 0.1 + 0.4 * bird.unrest + Math.abs(swing) * 0.5, 9, dt);
    bird.swing = 0;
    bird.fold = approach(bird.fold, 1 - clamp(flutter, 0, 0.55), 15, dt);
    bird.lift = approach(bird.lift, 0.35, 12, dt);
    bird.twist = approach(bird.twist, 0, 12, dt);
    bird.wrist = approach(bird.wrist, 0, 12, dt);
    bird.stand = approach(bird.stand, 1, 22, dt);
    bird.seated = approach(bird.seated, 1, 9, dt);
    bird.crest = approach(bird.crest, 0.22, 1.1, dt);
    bird.fluff = approach(bird.fluff, bird.act === 'rest' ? 1.07 : 1, 2.5, dt);
  }

  /** The next thing: a flower, a look round, or on to another twig. */
  private next(world: FaunaWorld, bird: Bird): void {
    if (!bird.flock.here) return this.flyAway(world, bird);
    if (bird.spot) return this.nextAtWater(world, bird, bird.spot);
    if (bird.act === 'look' && bird.flowers > 0 && this.findFlower(world, bird)) {
      bird.flowers--;
      bird.act = 'sip';
      bird.sipped = false;
      bird.age = 0;
      bird.until = 0.22 + randomIn(bird.flock.cfg.sipTime);
      return;
    }
    if (bird.wish || (bird.act === 'sip' && bird.flowers > 0)) return this.lookAbout(bird);
    if (bird.kind === 'whiteEye' && bird.act !== 'rest' && Math.random() < CFG.huddleChance && this.huddle(world, bird)) return;
    if (!this.setOff(world, bird)) this.lookAbout(bird);
  }

  private lookAbout(bird: Bird): void {
    bird.act = 'look';
    bird.age = 0;
    bird.until = randomIn(bird.flock.cfg.lookTime);
    bird.glance = 0;
    if (!bird.spot) bird.yawGoal = this.facing(bird);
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
    this.aim(bird, F);
    const t = bird.age;
    const inside = smoothstep(t, 0.16, 0.26) * (1 - smoothstep(t, bird.until - 0.08, bird.until));
    const dip = inside * (0.5 + 0.5 * Math.sin(t * 17 + bird.lane));
    bird.reach = approach(bird.reach, AIM.reach * inside - dip * 0.55 - 0.35 * (1 - inside), 24, dt);
    bird.gazeYaw = approach(bird.gazeYaw, AIM.yaw, 20, dt);
    bird.gazePitch = approach(bird.gazePitch, AIM.pitch + (1 - inside) * 0.25, 20, dt);
    bird.gazeRoll = approach(bird.gazeRoll, 0.35 * wander(t * 2.3, bird.lane + 6), 10, dt);
    if (bird.sipped || t < 0.3) return;
    bird.sipped = true;
    bird.pollen = Math.min(1, bird.pollen + (1 - bird.pollen) * 0.22);
    const { sipPetals } = bird.flock.cfg;
    this.kickTwig(world, bird, 0.12, 0.12);
    if (Math.random() < sipPetals) world.foliage.knockPetal(bird.cluster);
  }

  /** How it has to hold head and neck for its bill to reach `at`: written to `AIM`. */
  private aim(bird: Bird, at: Readonly<THREE.Vector3>): void {
    const { size, kind } = bird;
    POSE.set(-bird.pitch, bird.yaw, bird.roll);
    TURN.setFromEuler(POSE);
    const [x, y, z] = neckBase(kind);
    N.set(x, y, z).applyQuaternion(TURN).multiplyScalar(size).add(bird.pos);
    D.subVectors(at, N);
    AIM.reach = clamp((D.length() / size - headLength(kind)) / NECK_STRETCH, -0.8, 1);
    D.applyQuaternion(TURN.invert());
    AIM.yaw = clamp(Math.atan2(D.x, Math.max(D.z, 0.01)), -1.5, 1.5);
    AIM.pitch = clamp(Math.atan2(D.y, Math.hypot(D.x, D.z)), -1.2, 0.9) + bird.pitch;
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
  // Down at the water
  // ----------------------------------------------------------------------------------------------

  /** Some of a flock are thirsty: each picks a place, close to the others. False if there is none now. */
  private callToWater(world: FaunaWorld, flock: Flock): boolean {
    if (world.rain > WATER.rainMax) return false;
    const { shore } = this;
    if (!this.shoreKnown) {
      this.shoreKnown = true;
      shore.find(world, this.perches, { whiteEye: CFG.whiteEye.size[1], bulbul: CFG.bulbul.size[1] });
    }
    const { kind } = flock;
    let left = Math.round(randomIn(WATER.party[kind]));
    let wait = 0;
    let first: ShoreSpot | null = null;
    for (const bird of flock.birds) {
      if (left === 0) break;
      if (bird.state === 'away' || bird.leaving || bird.spot || bird.wish || bird.mate || bird.delay >= 0) continue;
      bird.baths = kind === 'bulbul' && Math.random() < WATER.bathChance ? Math.round(randomIn(WATER.baths)) : 0;
      let best = Infinity;
      let pick: ShoreSpot | null = null;
      for (const spot of shore.spots) {
        if (spot.kind !== kind || (bird.baths > 0 && !spot.bath) || !shore.isFree(spot, bird, CFG[kind].size[1])) continue;
        if (first && spot.stand.distanceTo(first.stand) > WATER.partyReach) continue;
        // Near ones more often than far ones, and for a party best where there is room for all.
        let room = 1;
        for (const other of shore.spots) {
          if (left > 1 && other !== spot && other.kind === kind && !other.taken && other.stand.distanceTo(spot.stand) < WATER.partyReach) room++;
        }
        const cost = ((1.2 + spot.stand.distanceTo(bird.pos) / this.scale) * (0.3 + Math.random())) / Math.min(room, left);
        if (cost >= best) continue;
        best = cost;
        pick = spot;
      }
      if (!pick) break;
      shore.take(pick, bird, CFG[kind].size[1]);
      first ??= pick;
      bird.wish = pick;
      bird.thirst = wait;
      wait += randomIn(WATER.follow);
      left--;
    }
    return first !== null;
  }

  /** Gives up its place at the water, or the one it had in mind. */
  private leaveShore(bird: Bird): void {
    if (bird.wish) this.shore.leave(bird.wish);
    if (bird.spot) this.shore.leave(bird.spot);
    bird.wish = bird.spot = null;
    bird.thirst = -1;
  }

  /** Down beside the boughs, low over the water, and up to the stone from the open side. */
  private goDown(world: FaunaWorld, bird: Bird): void {
    const { bounds } = world;
    const { wish: spot, to, kind } = bird;
    if (!spot) return;
    const size = this.sizeOf(bird, 0);
    const k = this.scale;
    bird.wish = null;
    this.leavePerch(world, bird);
    bird.spot = spot;
    bird.cluster = -1;
    bird.down = true;
    bird.atEdge = bird.wet = false;
    bird.gulps = Math.round(randomIn(WATER.gulps[kind]));
    bird.waits = WATER.bathWaits;
    to.copy(spot.alight);
    to.y += standHeight(kind) * size;

    bird.legs = 0;
    const seenZ = (bird.pos.z - pondFrustumCenterZAtY(bounds, bird.pos.y)) / pondViewScaleAtY(bounds, bird.pos.y);
    this.passBoughs(bounds, bird, WATER.passDown, lerp(seenZ, to.z, 0.4));
    const from = bird.route[0];
    const skim = WATER.skim[kind] * k;
    const turn = spot.outward + (Math.random() - 0.5) * 0.7;
    const run = (1.1 + Math.random() * 0.5) * k;
    SPOT.x = to.x + Math.sin(turn) * run;
    SPOT.z = to.z + Math.cos(turn) * run;
    bringInside(bounds, SPOT, 0.5 * size);
    this.skimAcross(bounds, bird, from, SPOT.x, SPOT.z, skim);
    bird.route[bird.legs++].set(SPOT.x, skim, SPOT.z);
    this.launch(bird, 1);
  }

  /** On a long way it goes low halfway, too, a little off the straight line. */
  private skimAcross(bounds: PondBounds, bird: Bird, from: Readonly<THREE.Vector3>, x: number, z: number, y: number): void {
    if (Math.hypot(from.x - x, from.z - z) < 4.2 * this.scale) return;
    const bend = (Math.random() - 0.5) * 0.24;
    const share = 0.45;
    AWAY.x = lerp(from.x, x, share) + (from.z - z) * bend;
    AWAY.z = lerp(from.z, z, share) - (from.x - x) * bend;
    bringInside(bounds, AWAY, 0.7 * bird.size);
    bird.route[bird.legs++].set(AWAY.x, y * 1.15, AWAY.z);
  }

  /** The next point of its way: beside the boughs at height `y`, at about `seenZ` on the water as seen. */
  private passBoughs(bounds: PondBounds, bird: Bird, y: number, seenZ: number): void {
    const z = clamp(seenZ, bounds.topZ * 0.36, bounds.bottomZ * 0.6);
    const reach = pondHalfWidthAtZ(bounds, z);
    const x = Math.min(reach * canopyEdge(bounds) + WATER.besideBoughs * this.scale, reach - 0.35 * bird.size);
    const view = pondViewScaleAtY(bounds, y);
    bird.route[bird.legs++].set(x * view, y, pondFrustumCenterZAtY(bounds, y) + z * view);
  }

  /** Whether nothing of a bird is over the boughs, as seen from above. */
  private besideBoughs(bounds: PondBounds, bird: Bird): boolean {
    const { pos, size } = bird;
    const view = pondViewScaleAtY(bounds, pos.y);
    const seenZ = (pos.z - pondFrustumCenterZAtY(bounds, pos.y)) / view;
    return (pos.x - 0.42 * size) / view > pondHalfWidthAtZ(bounds, seenZ) * canopyEdge(bounds);
  }

  /** From the water up into the boughs, to the seat in `bird.to`; one that has yet to come starts low out of view. */
  private planUp(bounds: PondBounds, bird: Bird): void {
    const { pos, to, kind } = bird;
    const k = this.scale;
    const view = pondViewScaleAtY(bounds, to.y);
    const seenZ = (to.z - pondFrustumCenterZAtY(bounds, to.y)) / view;
    if (bird.state === 'away') {
      this.lowEdge(bounds, bird, seenZ > 0 ? -1 : 1, pos);
      // Well over the pond before it climbs.
      this.passBoughs(bounds, bird, WATER.passUp, seenZ);
      const gate = bird.route[--bird.legs];
      SPOT.x = lerp(pos.x, gate.x, this.wide ? 0.55 : 0.5);
      SPOT.z = lerp(pos.z, gate.z, 0.5);
      bringInside(bounds, SPOT, 0.6 * bird.size);
      bird.route[bird.legs++].set(SPOT.x, WATER.skim[kind] * k, SPOT.z);
      this.passBoughs(bounds, bird, WATER.passUp, seenZ);
      return;
    }
    // Off the stone the way it faces, out over the water.
    this.runOut(bounds, bird);
    const out = bird.route[0];
    this.passBoughs(bounds, bird, WATER.passUp, seenZ);
    const gate = bird.route[--bird.legs];
    this.skimAcross(bounds, bird, out, gate.x, gate.z, out.y);
    this.passBoughs(bounds, bird, WATER.passUp, seenZ);
  }

  /** The first point after a stone: ahead of it, low over open water. */
  private runOut(bounds: PondBounds, bird: Bird): void {
    const ahead = 1.15 * this.scale;
    SPOT.x = bird.pos.x + Math.sin(bird.yaw) * ahead;
    SPOT.z = bird.pos.z + Math.cos(bird.yaw) * ahead;
    bringInside(bounds, SPOT, 0.6 * bird.size);
    bird.route[bird.legs++].set(SPOT.x, bird.pos.y + 0.3 * this.scale, SPOT.z);
  }

  /** Out of the view low over the water, on the side where no boughs are. */
  private planLowExit(bounds: PondBounds, bird: Bird): void {
    const { pos, to } = bird;
    const skim = WATER.skim[bird.kind] * this.scale;
    if (bird.low) {
      this.lowEdge(bounds, bird, Math.cos(bird.yaw) < 0 ? -1 : 1, to);
      if (bird.state === 'perch') this.runOut(bounds, bird);
      return;
    }
    const seenZ = (pos.z - pondFrustumCenterZAtY(bounds, pos.y)) / pondViewScaleAtY(bounds, pos.y);
    const end = seenZ > 0 ? -1 : 1;
    this.lowEdge(bounds, bird, end, to);
    this.passBoughs(bounds, bird, WATER.passDown, seenZ);
    const gate = bird.route[0];
    SPOT.x = lerp(gate.x, to.x, 0.5);
    SPOT.z = lerp(gate.z, to.z, 0.5);
    bringInside(bounds, SPOT, 0.6 * bird.size);
    bird.route[bird.legs++].set(SPOT.x, skim, SPOT.z);
  }

  /** Just out of view, low over the water: across the pond from the boughs, or upright at its far (-1) or near (1) `end`. */
  private lowEdge(bounds: PondBounds, bird: Bird, end: number, out: THREE.Vector3): void {
    const y = randomIn([0.7, 1.2]) * this.scale;
    const view = pondViewScaleAtY(bounds, y);
    const beyond = (0.75 + bird.nth * 0.1) * bird.size;
    if (this.wide) pondXZFromNorm(bounds, 1, 0.05 + Math.random() * 0.55, SPOT);
    else pondXZFromNorm(bounds, end < 0 ? 0.14 + Math.random() * 0.12 : 0.25 + Math.random() * 0.35, end, SPOT);
    out.set(
      SPOT.x * view + (this.wide ? beyond : 0),
      y,
      pondFrustumCenterZAtY(bounds, y) + SPOT.z * view + (this.wide ? 0 : end * beyond),
    );
  }

  private landAtWater(bird: Bird): void {
    bird.state = 'perch';
    bird.age = 0;
    bird.act = 'look';
    bird.tailSwing = bird.kind === 'bulbul' ? 0.5 : 0.3;
    bird.tailClock = 0;
    bird.hang = 0;
    bird.unrest = 0;
    bird.hidden = bird.atEdge = false;
    bird.glance = 0;
    bird.yawGoal = bird.yaw;
    bird.until = bird.wet ? 0.12 : randomIn(WATER.waryTime);
    bird.lastFoot.copy(bird.spot!.alight);
  }

  /** The next thing on its stone: on to the water's edge, a gulp, a look round, a bath, dry its feathers, back to the boughs. */
  private nextAtWater(world: FaunaWorld, bird: Bird, spot: ShoreSpot): void {
    const { act, kind } = bird;
    if (bird.wet) {
      bird.wet = false;
      bird.act = 'shake';
      bird.age = 0;
      // Back round to the water.
      bird.yawGoal = spot.outward + (Math.random() - 0.5) * 1.2;
      bird.until = randomIn(WATER.shakeTime);
      return;
    }
    if (act === 'shake' && bird.baths === 0) return this.rest(bird, randomIn(WATER.preenTime));
    if (bird.gulps > 0) {
      if (!bird.atEdge) return this.hopOn(bird, spot);
      if (act === 'gulp' && Math.random() < 0.45) {
        bird.act = 'look';
        bird.age = bird.glance = 0;
        bird.until = randomIn(WATER.lookTime);
        return;
      }
      bird.gulps--;
      bird.act = 'gulp';
      bird.age = 0;
      bird.until = randomIn(WATER.gulpTime[kind]);
      return;
    }
    if (bird.baths > 0) {
      if (this.bathe(world, bird, spot)) return;
      // Not now: something is in the way.
      if (bird.waits-- > 0) return this.lookAbout(bird);
      bird.baths = 0;
    }
    if (!this.setOff(world, bird)) this.lookAbout(bird);
  }

  /** One hop down the stone to the water's edge, turning to face it. */
  private hopOn(bird: Bird, spot: ShoreSpot): void {
    const { lastFoot, hopFrom, hopTo, size } = bird;
    const { stand, surface } = spot;
    bird.yawGoal = spot.outward;
    bird.age = 0;
    const left = Math.ceil(Math.hypot(stand.x - lastFoot.x, stand.z - lastFoot.z) / (WATER.hop.reach * size));
    bird.atEdge = left <= 1;
    bird.act = 'hop';
    bird.until = WATER.hop.time * (0.9 + Math.random() * 0.2);
    hopFrom.copy(lastFoot);
    if (bird.atEdge) hopTo.copy(stand);
    else {
      hopTo.lerpVectors(lastFoot, stand, 1 / left);
      hopTo.y = Math.max(surface.heightAt(hopTo.x, hopTo.z), stand.y);
    }
  }

  private stayAtWater(dt: number, world: FaunaWorld, bird: Bird, spot: ShoreSpot): void {
    const { size, kind, lastFoot, act, age } = bird;
    let height = standHeight(kind) * size;
    let flutter = 0;
    let shiver = 0;
    if (act === 'hop') {
      const s = Math.min(1, age / bird.until);
      lastFoot.lerpVectors(bird.hopFrom, bird.hopTo, s);
      height += 4 * s * (1 - s) * WATER.hop.height * size;
      flutter = 0.2 * Math.sin(Math.PI * s);
    }
    if (act === 'gulp') this.gulp(dt, world, bird, spot);
    else this.lookRound(dt, bird);
    if (act === 'shake') {
      // Feathers on end, it whirls the water off.
      shiver = Math.sin(Math.PI * Math.min(1, age / bird.until));
      flutter = shiver * (0.4 + 0.15 * Math.sin(age * 70));
      bird.fluff = approach(bird.fluff, 1.16, 14, dt);
      bird.crest = approach(bird.crest, 1, 12, dt);
      this.shed(bird, WATER.shakeDrops * shiver * dt, 0.9, 1);
    }
    bird.roll = approach(bird.roll, 0.3 * shiver * Math.sin(age * 78), 60, dt);
    bird.yaw += clamp(turnBetween(bird.yaw, bird.yawGoal) * Math.min(1, dt * 14), -13 * dt, 13 * dt);
    N.copy(lastFoot);
    N.x += Math.sin(bird.yaw) * bird.lean * size;
    N.y += height;
    N.z += Math.cos(bird.yaw) * bird.lean * size;
    bird.pos.lerp(N, 1 - Math.exp(-dt * lerp(26, 60, act === 'hop' ? 1 : smoothstep(age, 0, 0.3))));
    bird.vel.set(0, 0, 0);
    this.hold(dt, bird, flutter);
    this.cover(dt, world, bird, 1);
  }

  /** Bends down, dips its bill in, then lifts its head high to let the water run down. */
  private gulp(dt: number, world: FaunaWorld, bird: Bird, spot: ShoreSpot): void {
    const { kind, age: t, until, size } = bird;
    const full = until * 0.46;
    const down = smoothstep(t, 0, 0.26) * (1 - smoothstep(t, full, full + 0.24));
    const inside = smoothstep(t, 0.16, 0.32) * (1 - smoothstep(t, full, full + 0.14));
    const up = smoothstep(t, full + 0.14, full + 0.4) * (1 - smoothstep(t, until - 0.2, until));
    // The higher it stands above the water, the deeper it bows.
    const bow = 0.36 + 0.3 * clamp(spot.stand.y / (0.2 * size), 0, 1);
    bird.pitch = approach(bird.pitch, lerp(POSTURE[kind] * 0.8, -bow, down) + 0.2 * up, 15, dt);
    bird.lean = approach(bird.lean, leanReach(kind) * down, 13, dt);
    F.copy(spot.water).setY(-0.06 * size);
    this.aim(bird, F);
    bird.reach = approach(bird.reach, lerp(0.35 * up - 0.1, AIM.reach, inside), 22, dt);
    bird.gazeYaw = approach(bird.gazeYaw, AIM.yaw * down, 18, dt);
    bird.gazePitch = approach(bird.gazePitch, lerp(0.95 * up, AIM.pitch, down), 18, dt);
    bird.gazeRoll = approach(bird.gazeRoll, 0, 10, dt);
    if (t >= 0.3 && t - dt < 0.3) world.events.onSplash(F.x, F.z, WATER.sipSplash[kind], 0, true);
    // A drop falls off its bill.
    if (t >= full + 0.16 && t - dt < full + 0.16 && Math.random() < 0.7) {
      F.y = 0.12 * size;
      this.spray.throwUp(F, 0.01, 0.05, 0.05, 0, 0, 0.7);
    }
  }

  /** Off the stone and down onto open water; false if there is none in reach now. */
  private bathe(world: FaunaWorld, bird: Bird, spot: ShoreSpot): boolean {
    const { size, to } = bird;
    // Where koi are farthest. Only after waiting a while does it put up with one deep down.
    const deepest = bird.waits > WATER.bathWaits / 2 ? -Infinity : WATER.koiDepth;
    let best = 0.4 * size;
    let found = false;
    for (let i = 0; i < 24; i++) {
      const a = spot.outward + (Math.random() - 0.5) * 1.5;
      const far = randomIn(WATER.bathReach);
      const x = spot.stand.x + Math.sin(a) * far;
      const z = spot.stand.z + Math.cos(a) * far;
      if (!isBathWater(world, x, z, size) || !Perches.isOpenWater(world, x, z, 0.45 * size)) continue;
      const room = this.roomFromKoi(world, x, z, deepest);
      if (room < best) continue;
      best = room;
      found = true;
      to.set(x, 0.07 * size, z);
    }
    if (!found) return false;
    bird.legs = 0;
    bird.bathing = true;
    this.launch(bird, 1);
    return true;
  }

  /** How far (x, z) is from every koi above `deepest`, tail to where its head will be while the bird is in the water. */
  private roomFromKoi({ koi, koiSpeed }: FaunaWorld, x: number, z: number, deepest: number): number {
    let room = Infinity;
    for (let i = 0; i < koiSpeed.length; i++) {
      const head = koi[i * 2];
      const body = koi[i * 2 + 1];
      if (head.w <= 0 || Math.max(head.y, body.y) < deepest) continue;
      const dx = head.x - body.x;
      const dz = head.z - body.z;
      const half = Math.hypot(dx, dz) || 1;
      const ahead = 1 + (koiSpeed[i] * WATER.koiAhead) / half;
      // From the body (0) to the head (1), on along its way, and back to the tail.
      const t = THREE.MathUtils.clamp(((x - body.x) * dx + (z - body.z) * dz) / (half * half), -2.3, ahead);
      room = Math.min(room, Math.hypot(x - body.x - dx * t, z - body.z - dz * t) - body.w);
    }
    return room;
  }

  /** Into the water, breast and feet first. */
  private splashDown(world: FaunaWorld, bird: Bird): void {
    const { pos, vel, size } = bird;
    const { events } = world;
    bird.state = 'wash';
    bird.age = 0;
    bird.until = randomIn(WATER.washTime);
    bird.bathing = false;
    bird.wet = true;
    bird.baths--;
    vel.y *= 0.4;
    events.onSplash(pos.x, pos.z, WATER.bathSplash, 0.3, false);
    events.onBubbles(pos.x, pos.z, 1.2);
    events.onPlop(pos.x, pos.z, 0.5);
    for (let i = 0; i < WATER.bathDrops; i++) {
      this.spray.throwUp(pos, 0.2 * size, 1.1, 2.3, vel.x * 0.35, vel.z * 0.35);
    }
  }

  /** Half under, it slides on a little, beats the water with its wings and is out again. */
  private wash(dt: number, world: FaunaWorld, bird: Bird): void {
    const { pos, vel, size, age } = bird;
    if (dt > 0) {
      vel.multiplyScalar(Math.exp(-dt * WATER.washDrag));
      pos.x += vel.x * dt;
      pos.z += vel.z * dt;
      pos.y = approach(pos.y + vel.y * dt, 0.015 * size, 16, dt);
      bird.pitch = approach(bird.pitch, 0.16, 12, dt);
      bird.roll = approach(bird.roll, 0.3 * Math.sin(age * 34), 24, dt);
      const pace = bird.flock.cfg.beat * 1.35 * Math.PI * 2;
      bird.vigour = approach(bird.vigour, 0.62, 14, dt);
      bird.flare = approach(bird.flare, 1, 18, dt);
      bird.furl = approach(bird.furl, 0.22, 18, dt);
      bird.phase = (bird.phase + dt * pace) % (Math.PI * 2);
      bird.swing = pace * CFG.stroke.exposure;
      beatWings(bird, bird);
      bird.tailFan = approach(bird.tailFan, 0.8, 14, dt);
      bird.tailPitch = approach(bird.tailPitch, 0.1, 12, dt);
      bird.gazePitch = approach(bird.gazePitch, 0.3, 14, dt);
      bird.gazeYaw = approach(bird.gazeYaw, 0, 12, dt);
      bird.gazeRoll = approach(bird.gazeRoll, 0, 12, dt);
      bird.crest = approach(bird.crest, 0.8, 9, dt);
      bird.fluff = approach(bird.fluff, 1.08, 10, dt);
      bird.stand = approach(bird.stand, 0.6, 12, dt);
      this.shed(bird, WATER.washDrops * dt, 1.3, 2);
      if (Math.floor(age / 0.15) !== Math.floor((age - dt) / 0.15) && age < bird.until - 0.05) {
        world.events.onSplash(pos.x + (Math.random() - 0.5) * 0.3 * size, pos.z + (Math.random() - 0.5) * 0.3 * size, WATER.washSplash, 0, false);
      }
    }
    if (age < bird.until) return;
    if (!bird.flock.here || !bird.spot) return this.flyAway(world, bird);
    bird.to.copy(bird.spot.alight);
    bird.to.y += standHeight(bird.kind) * size;
    bird.legs = 0;
    this.launch(bird, 0.95);
  }

  /** Drops flung off its feathers: on average `count`. */
  private shed(bird: Bird, count: number, out: number, up: number): void {
    const whole = Math.floor(count + Math.random());
    for (let i = 0; i < whole; i++) this.spray.throwUp(bird.pos, 0.3 * bird.size, out, up, 0, 0, 0.85);
  }

  // ----------------------------------------------------------------------------------------------
  // Where to go
  // ----------------------------------------------------------------------------------------------

  /** Nobody else sits at or flies to a place within `room` of `at`. */
  private isFree(at: THREE.Vector3, bird: Bird, except: Bird | null, room: number): boolean {
    for (const other of this.birds) {
      if (other === bird || other === except || other.state === 'away' || other.leaving) continue;
      const place = other.state !== 'fly' ? other.pos : other.leg < other.legs ? other.goal : other.to;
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
    if (bird.spot && bird.state === 'perch') {
      const { lastFoot } = bird;
      bird.spot.surface.restOn(lastFoot.x, lastFoot.z, 0.12 * size, N, -0.12);
      const lifted = Math.max(0, pos.y - lastFoot.y - standHeight(bird.kind) * size);
      shadows.addContact(lastFoot, N, bird.yaw, size * 0.72, size * 0.42, 0.03 + lifted, 0.7 * bird.seated);
    }
    const near = 1 - smoothstep(pos.y, 0.3, 3.2);
    const strength = lerp(CFG.floorShadow, CFG.lowShadow, near) * (1 - bird.seated);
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
    route: [vector(), vector(), vector(), vector()],
    legs: 0,
    leg: 0,
    goal: vector(),
    pace: 0,
    air: 0,
    thirst: -1,
    wish: null,
    spot: null,
    down: false,
    low: false,
    atEdge: false,
    gulps: 0,
    baths: 0,
    waits: 0,
    bathing: false,
    wet: false,
    hopFrom: vector(),
    hopTo: vector(),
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
const AWAY = { x: 0, z: 0 };
const U = new THREE.Vector3();
const F = new THREE.Vector3();
const TURN = new THREE.Quaternion();
const POSE = new THREE.Euler(0, 0, 0, 'YZX');
const SPOT = { x: 0, z: 0 };
const AIM = { yaw: 0, pitch: 0, reach: 0 };
