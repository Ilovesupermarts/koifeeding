import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, FountainDisturbance, PondBounds } from '../types/pond';
import { hourCurve } from '../utils/hourCurve';
import { pondFrustumCenterZAtY, pondHalfWidthAtZ, pondViewScaleAtY, pondXZFromNorm } from '../utils/pondFrustum';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';
import { beatWings, billReach, headLength, leanReach, NECK_STRETCH, neckBase, standHeight, type BirdKind } from './birdModel';
import { BirdView, compileBirds, createBirdMaterial, type BirdFigure } from './BirdView';
import type { FaunaLight } from './faunaShading';
import type { FaunaShadows } from './FaunaShadows';
import type { FishShoals } from './FishShoals';
import { approach, bringInside, canopyEdge, glide, randomIn, type Gliding, turnBetween, viewInset, viewInsetAtHeight, type FaunaWorld } from './faunaWorld';
import { Perches, underBoughs } from './perches';
import type { Mayflies } from './Mayflies';
import type { StoneSurface } from './StoneSurface';
import { isBathWater, isClearOfPads, isPool, ShoreSpots, type ShoreSpot } from './shoreSpots';
import { WaterSpray } from './WaterSpray';

const CFG = POND_CONFIG.fauna.birds;
const WATER = CFG.water;
const DIVE = CFG.dive;
const WINTER = CFG.winter;
const FALL = CFG.autumn;
const { clamp, lerp, smoothstep } = THREE.MathUtils;

type State = 'away' | 'fly' | 'perch' | 'wash' | 'hover';
/** What it does on its twig (`watch`: an insect it is after); at the water it also hops, drinks and shakes its feathers dry. */
type Act = 'look' | 'sip' | 'rest' | 'hop' | 'gulp' | 'shake' | 'watch' | 'peck';
/** Where its flight ends if not on its feet: in the water, in the air beside the fountain, or head first after a fish. */
type Errand = 'bath' | 'pour' | 'dive';
/** The birds of a season. */
type Cast = 'autumn' | 'sakura' | 'winter';
/** What the wings do in the air: beat, held shut between two bursts, half drawn in as it drops, or held out still. */
type WingWork = 'beat' | 'shut' | 'swoop' | 'glide';

const CASTS: Readonly<Record<Cast, readonly BirdKind[]>> = { autumn: ['jobitaki'], sakura: ['whiteEye', 'bulbul'], winter: ['enaga', 'kawasemi'] };
/** Small birds in flocks, that fly side by side, huddle and flit; the others are larger and keep to themselves. */
const SMALL: Readonly<Record<BirdKind, boolean>> = { whiteEye: true, bulbul: false, enaga: true, kawasemi: false, jobitaki: false };

/** The birds of a season, and what draws them. */
interface Troupe {
  readonly cast: Cast;
  readonly flocks: readonly Flock[];
  readonly birds: readonly Bird[];
  readonly view: BirdView;
}

/** The birds of one kind that come and go together. */
interface Flock {
  readonly kind: BirdKind;
  readonly cfg: (typeof CFG)[BirdKind];
  readonly birds: Bird[];
  here: boolean;
  /** How many of them have not come along this time. */
  missing: number;
  /** Kept away by the season, the hour or the weather. */
  barred: boolean;
  /** Seconds until it comes or goes, and until it moves on to another bough. */
  left: number;
  shift: number;
  /** Seconds until some of them are thirsty, and until one goes after an insect (the kingfisher: after a fish). */
  thirst: number;
  hunt: number;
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
  /** How far over to one side it would like to hang; `backUp()` says how far it may. */
  hang: number;
  /** Which bird it rests beside, or flies to for that; the one that comes to the other shuffles along the twig between two places. */
  mate: Bird | null;
  nestleAt: number;
  partAt: number;
  /** How little room for its wings it has as it comes down beside its mate, 0..1. */
  tight: number;
  /** It preens its mate. */
  tends: boolean;
  /** Another one has joined it on its free side. */
  flanked: boolean;
  /** Seconds since its last step along the twig began, and where on the twig that step leads from and to. */
  step: number;
  stepFrom: number;
  stepTo: number;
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
  /** Seconds that shape the curve of this leg, and its speed as it sets out on it and, where it matters, at the end. */
  bow: number;
  startSpeed: number;
  endSpeed: number;
  /** Along this leg, at `WAY_STEPS` + 1 points: how far it is from its beginning, the speed there, and when it is there (`timeWay()`). */
  readonly gone: Float32Array;
  readonly speeds: Float32Array;
  readonly times: Float32Array;
  /** What its wings do, for how long it has done so, and for how long it means to. */
  work: WingWork;
  workFor: number;
  workTime: number;
  /** Rise and fall of its bounds: how far above its way it is, and how fast that changes. */
  bob: number;
  bobSpeed: number;

  /** Seconds until it goes down to drink (< 0: not thirsty), the place it has picked, and the one it is at or flies to. */
  thirst: number;
  wish: ShoreSpot | null;
  spot: ShoreSpot | null;
  /** It has a mind to sip from the fountain. */
  fancy: boolean;
  /** Its way leads down to the water; `low` follows once it is clear of the boughs. */
  down: boolean;
  low: boolean;
  atEdge: boolean;
  gulps: number;
  /** Bites it still means to take off the stone. */
  pecks: number;
  baths: number;
  /** How often it still waits for open water to bathe in. */
  waits: number;
  errand: Errand | null;
  wet: boolean;
  /** Where its feet come down on the stone. */
  readonly foothold: THREE.Vector3;
  /** The mayfly it is after (-1: none), the leg of its way that ends there, and how much of it is still in its throat. */
  prey: number;
  strike: number;
  strikeYaw: number;
  /** Once it comes in to land on a stone: the heading it takes there. */
  comingIn: boolean;
  landYaw: number;
  /** The mayfly in its bill (-1: none). */
  holds: number;
  morsel: number;
  pouring: boolean;
  /** How quickly it turns in the air (1/s): slower as it drops out of a hover. */
  nimble: number;
  /** One hop on the stone. */
  readonly hopFrom: THREE.Vector3;
  readonly hopTo: THREE.Vector3;
  /** How this leg bends round the fountain's water, and how far it is lifted over stones: at most at these shares of it. */
  readonly detour: THREE.Vector3;
  detourAt: number;
  liftAt: number;
  /** How it bends round the other birds, most at this share of it. */
  readonly aside: THREE.Vector3;
  asideAt: number;
  /** How often it has put off its flight because somebody was in the way. */
  waited: number;
  /** A bulbul after the very place of a white-eye, which it drives off. */
  chases: boolean;
  /** Just down (0) .. settled on its feet (1). */
  landed: number;
  /** Turning on its feet with a hop: seconds since it began (< 0: not now), how long it takes, from where and by how much. */
  spin: number;
  spinTime: number;
  spinFrom: number;
  spinBy: number;
  /** How its heading, nose, bank and lean move. */
  readonly turning: Gliding;
  readonly nodding: Gliding;
  readonly banking: Gliding;
  readonly leaning: Gliding;
  /** Raised crown feathers sink again slowly, and its tail clears the stone behind it. */
  crestUp: number;
  tailRise: number;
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
const POSTURE: Readonly<Record<BirdKind, number>> = { whiteEye: 0.24, bulbul: 0.4, enaga: 0.2, kawasemi: 0.34, jobitaki: 0.42 };
/** Nose up as it brakes to land. A white belly would show too much of itself to a viewer in front of it. */
const REARS_UP: Readonly<Record<BirdKind, number>> = { whiteEye: 0.62, bulbul: 0.62, enaga: 0.5, kawasemi: 0.55, jobitaki: 0.52 };
/** Its feathers as it sits, and as it rests (1: sleek). In winter they are puffed up against the cold. */
const PUFFED: Readonly<Record<BirdKind, readonly [number, number]>> = { whiteEye: [1, 1.07], bulbul: [1, 1.07], enaga: [1.03, 1.12], kawasemi: [1, 1.05], jobitaki: [1, 1.06] };
const REMEMBERED = 5;
/** Points of a way that lie lower than this (× scale) are passed level, over the water. */
const SKIMMING = 1;
/** Below this height the fountain and the stones are in the way (its spout ends at 1). */
const OBSTACLES_BELOW = 1.7;
const WAY_STEPS = 16;
/** Seconds between the moments at which a bird checks its way for others, and at most so many of them. */
const LOOK_AHEAD = 0.05;
const MOST_STEPS = 32;
/** Somebody is in its way if it comes nearer to them than this (`crossing()`); it waits for them at most so many times. */
const IN_THE_WAY = 0.1;
const MOST_WAITS = 3;
/** What it puts up with instead when it joins its mate, beside which it comes down. */
const ROUND_ITS_MATE = 0.45;
/** Ends of a sitting bird along its body, and how far its bill comes out as it drinks (× length). */
const TAIL_END: Readonly<Record<BirdKind, number>> = { whiteEye: -0.46, bulbul: -0.46, enaga: -0.6, kawasemi: -0.36, jobitaki: -0.5 };
const BILL_END: Readonly<Record<BirdKind, number>> = { whiteEye: 0.42, bulbul: 0.42, enaga: 0.36, kawasemi: 0.52, jobitaki: 0.4 };
const SIP_REACH = 0.08;
/** Room between two neighbours, from the middle line of the one to that of the other (× length). */
const ELBOW_ROOM = 0.3;
/** Ways to sit on a twig, from the nearest of the two across it (rad). */
const SLANTS = [0, Math.PI, 0.5, -0.5, Math.PI + 0.5, Math.PI - 0.5, 1, -1] as const;
/** So far settled after landing (`landed`) it turns round on its feet. */
const JUST_DOWN = 0.35;
/** Birds of a flock on the same way keep this far apart, across it and in height (× length). */
const ABREAST = { across: 0.62, above: 0.3 } as const;
/** Ways round others: to the right of its way, and up. Never under them: there are the flowers. */
const SIDES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0.75, 0.65],
  [-0.75, 0.65],
] as const;
/** The cheek a bird holds out to its mate: ahead, up and out from the middle of its body (× length). */
const CHEEK = [0.37, 0.07, 0.105] as const;
/** Seconds before a bulbul lands that white-eyes clear out of there. */
const BULLY_AHEAD = 1;
/** On a hop shorter than this (s) there is no time for that: it scares them off before it sets out. */
const SHORT_HOP = 0.65;
/** How fast each leaves the water (units/s, upward), and how often it flicks its tail as it sits (per second). */
const LAUNCH: Readonly<Record<BirdKind, number>> = { whiteEye: 1.25, bulbul: 1.6, enaga: 1.25, kawasemi: 2.1, jobitaki: 1.4 };
const TAIL_FLICKS: Readonly<Record<BirdKind, number>> = { whiteEye: 0.2, bulbul: 0.35, enaga: 0.3, kawasemi: 0.6, jobitaki: 0.55 };
/** Steps along the twig: how far (× length), how high, seconds for one and between two, and how long before it leaves its mate it begins to move off. */
const SHUFFLE = { reach: 0.17, height: 0.035, time: 0.11, pause: 0.05, ahead: 0.95 } as const;
/** Room it keeps to the middle of the falling water, besides half its wings (× length). */
const POUR_ROOM = 0.4;
/** Turning on its feet: from this angle on with a hop, at most so far in one, how high (× length), how far its wings open, and seconds. */
const TURN_HOP = { from: 0.55, most: 2, height: 0.13, wings: 0.42, time: { whiteEye: 0.13, bulbul: 0.17, enaga: 0.13, kawasemi: 0.16, jobitaki: 0.14 } } as const;
/** Wings folded as far as this are shut (`furl`). */
const WINGS_SHUT = 0.96;
/** Tip of the tail behind the middle of the body, and the tail's own length (× length). */
const TAIL_TIP: Readonly<Record<BirdKind, number>> = { whiteEye: 0.46, bulbul: 0.46, enaga: 0.6, kawasemi: 0.36, jobitaki: 0.5 };
const TAIL_LENGTH: Readonly<Record<BirdKind, number>> = { whiteEye: 0.28, bulbul: 0.28, enaga: 0.46, kawasemi: 0.17, jobitaki: 0.33 };
/** Where a redstart picks things up, ahead of its feet (× length). */
const PECK_AHEAD = 0.36;
/** Seconds a redstart's bow takes. */
const BOW_TIME = 0.36;
/** Heights at which the kingfisher's bill strikes the water, and nose down as it drops (radians). */
const DIVE_FROM = 0.2;
const DIVE_PITCH = -1.3;
/** Breaking off a dive it means to level out so high over the water, and never comes lower than this (× size); it wheels round so far on (× scale). */
const LEVEL_AT = 0.3;
const PULL_OUT = 0.15;
const WHEEL = 0.55;
/** How far its shadow falls on the snow (× its length): from about the height of its back. */
const ON_SNOW = 1;
/** The kingfisher sits only on wood at least this thick (radius). */
const STOUT = 0.0075;
/** A pair rests at least so much longer (s) for a third to join it. */
const TIME_TO_JOIN = 5;
/** Most birds of any cast. */
const MOST_BIRDS = Math.max(...Object.values(CASTS).map((kinds) => kinds.reduce((sum, kind) => sum + Math.max(...CFG[kind].count), 0)));
/** How quickly a bird turns in the air (1/s), and one that leaves its hover, at first. */
const NIMBLE = 21;
const WHEELING = 8;
/** Nose up as it takes an insect, and as it hangs in the air beside the fountain (radians). */
const STRIKE_PITCH = 0.3;
const NO_STRIKE = -9;
/** It goes after an insect only if its way there bends no sharper than this (radians per unit of length). */
const CLEAR_RUN = 1.1;
/** Nor if on its way home it had to turn faster than this (rad/s, `sharpestTurn()`). */
const SHARPEST = 13;
/** How steeply it rises as it takes one (up for every 1 ahead). */
const STRIKE_CLIMB = 0.45;
/** Seconds it takes to get an insect down, once it sits. */
const SWALLOW_TIME = 1.2;
const HOVER_PITCH = 0.74;
/** Seconds until a hovering bird hangs steady enough to drink. */
const HOVER_SETTLE = 0.24;
/** Drops fly over the stones and what sits on them, and in front of a bird on the water. */
const SPRAY_ORDER = 22.5;
/** Where in the beat the wings open from closed: on their way up (radians). */
const WINGS_RISING = 0;
/** And where they are level, on their way down. */
const WINGS_LEVEL = Math.PI;
/** How far they are drawn in as it swoops (`furl`). */
const SWOOPING = 0.44;
/** At the end of a long way it comes in to land in a straight line: how much of its last leg that shapes. */
const STRAIGHT_IN = 0.8;
/** How steeply it leans into a turn: the slope is its speed × its turning speed over this. */
const BANKING = 21;
/** Its bounds: how hard it falls with its wings shut (units/s²), and how softly it is held to its way (1/s). */
const BOUND = { fall: 9, pull: 8, damping: 0.25 } as const;

/**
 * Birds in the boughs and at the water: one cast in the cherry season, another in winter, and a lone redstart in autumn.
 *
 * In the cherry boughs a flock of white-eyes comes over the pond, works through the blossoms
 * bough by bough (flitting and hopping from twig to twig, hanging out sideways to put its bills into
 * the flowers, but never belly up, now and then two resting side by side) and moves on. Bulbuls come
 * alone or in twos in bounding flight, drink from the larger sprays, hop on along the branches and drive
 * the small birds away. Twigs dip under them, petals come loose, and pollen gathers on their faces.
 * Now and then some come down to a boulder at the bank, low over the water, to drink or to bathe:
 * white-eyes two or three together, hopping in from the rim and out again, bulbuls by dropping onto
 * the water and straight up. A bulbul also darts out after mayflies over the pond, and once in a
 * while it hovers beside the fountain and sips from the falling water.
 * They are out by day, in dry weather without a strong wind.
 *
 * In winter a flock of long-tailed tits goes from twig to twig of the bare boughs, picks at buds and
 * bark, shakes snow loose and huddles in twos and threes; they drink from the rims of the boulders and
 * the edge of the ice round them. A single kingfisher comes in low and straight, watches the water from
 * a snow-capped boulder or a low twig, and now and then dives after the small fish.
 */
export class CanopyBirds {
  /** Everything of them that is seen. */
  public readonly group = new THREE.Group();
  private readonly spray: WaterSpray;
  private readonly material: THREE.ShaderMaterial;
  private readonly shore = new ShoreSpots();
  private shoreKnown = false;
  /** Those of this season, or, until the last one has gone, of the last one; and those that take over then. */
  private troupe: Troupe | null = null;
  private relief: Troupe | null = null;
  private flocks: readonly Flock[] = [];
  private birds: readonly Bird[] = [];
  /** Whom the boughs call for, and whether that is who is here. */
  private called: Cast | null = null;
  private atHome = false;
  private compiled = false;
  /** The ones in view, lowest first. */
  private readonly out: Bird[] = [];
  /** Those a bird has to fly round, and where each of them will be at every step of its way (`roundOthers()`). */
  private readonly others: Bird[] = [];
  private readonly foreseen = new Float32Array(8 * MOST_STEPS * 3);
  private boughs = -1;
  private wide = false;
  /** Where a bird's shade falls on the blossoms under it (× its length). */
  private shadeX = 0;
  private shadeZ = 0;
  /** Edge of the view a flock comes from or goes to (±1 sides, ±2 far and near end), and where on it. */
  private readonly way = { side: 0, at: 0 };

  constructor(
    private readonly perches: Perches,
    private readonly mayflies: Mayflies,
    private readonly shoals: Pick<FishShoals, 'oneOf' | 'startle'>,
    shading: UnderwaterShadingUniforms,
    light: FaunaLight,
    private readonly hdr: boolean,
    private readonly samples: number,
  ) {
    this.material = createBirdMaterial(shading, light, MOST_BIRDS);
    this.spray = new WaterSpray(shading, light);
    this.spray.mesh.renderOrder = SPRAY_ORDER;
    this.group.add(this.spray.mesh);
  }

  /** The birds of a season, models, plumage and all. */
  private engage(cast: Cast): Troupe {
    const birds: Bird[] = [];
    const flocks = CASTS[cast].map((kind) => {
      const flock: Flock = {
        kind,
        cfg: CFG[kind],
        birds: [],
        here: false,
        missing: 0,
        barred: true,
        left: 0,
        shift: 0,
        thirst: 0,
        hunt: 0,
        focus: new THREE.Vector3(),
        perches: [],
      };
      for (let nth = 0; nth < Math.max(...flock.cfg.count); nth++) {
        const bird = createBird(birds.length, nth, flock);
        flock.birds.push(bird);
        birds.push(bird);
      }
      return flock;
    });
    const view = new BirdView(birds.map((bird) => bird.kind), this.material, cast === 'sakura', this.hdr, this.samples);
    return { cast, flocks, birds, view };
  }

  /** The boughs of another season call for other birds. They are made ready at once, and come once the last of the old ones has flown. */
  private recast({ foliage }: FaunaWorld): void {
    const called = foliage.inBloom ? 'sakura' : foliage.clusterCount === 0 ? null : foliage.isBare ? 'winter' : 'autumn';
    const here = this.troupe?.cast ?? null;
    if (called !== this.called) {
      this.called = called;
      if (this.relief?.cast !== called) {
        this.relief?.view.dispose();
        this.relief = called !== null && called !== here ? this.engage(called) : null;
      }
      this.atHome = called !== null && called === here;
    }
    if (called === here || this.birds.some((bird) => bird.state !== 'away')) return;
    if (this.troupe) {
      this.group.remove(this.troupe.view.group);
      this.troupe.view.dispose();
    }
    this.troupe = this.relief;
    this.relief = null;
    this.flocks = this.troupe?.flocks ?? [];
    this.birds = this.troupe?.birds ?? [];
    this.atHome = called !== null;
    this.shoreKnown = false;
    this.boughs = -1;
    this.spray.clear();
    if (!this.troupe) return;
    this.troupe.view.enter();
    this.group.add(this.troupe.view.group);
  }

  /** Takes the birds' pictures; once a frame, before the surface pass. */
  public renderPictures(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    if (!this.compiled) {
      this.compiled = true;
      if (!this.troupe) compileBirds(renderer, camera, this.material);
    }
    this.troupe?.view.render(renderer, camera, this.atHome);
  }

  public applyMood(atm: AtmosphereState): void {
    this.shadeX = atm.shadowOffset[0] * 0.3;
    this.shadeZ = atm.shadowOffset[1] * 0.3;
  }

  /** A splash or your finger at (x, z) on the water, or on the boughs seen there: those near it fly up. */
  public startle(world: FaunaWorld, x: number, z: number, reach: number): void {
    for (const bird of this.birds) {
      if (bird.state === 'away' || bird.state === 'fly' || bird.delay >= 0) continue;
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

  /** A koi gulps at the surface: whoever drinks, bathes or hovers right there flies up. */
  public onKoiGulp(x: number, z: number): void {
    for (const bird of this.birds) {
      if ((!bird.spot && bird.state !== 'hover') || bird.state === 'fly' || bird.delay >= 0) continue;
      if (Math.hypot(bird.pos.x - x, bird.pos.z - z) < WATER.koiReach * this.scale) bird.delay = 0.05 + Math.random() * 0.15;
    }
  }

  public update(dt: number, world: FaunaWorld, shadows: FaunaShadows): void {
    this.recast(world);
    this.lookAtBoughs(world);
    const { out } = this;
    for (const flock of this.flocks) this.lead(dt, world, flock);
    out.length = 0;
    for (const bird of this.birds) {
      if (bird.state === 'away' && !this.join(dt, world, bird)) continue;
      bird.age += dt;
      if (bird.state === 'perch') this.sit(dt, world, bird);
      if ((bird.state as State) === 'fly') this.fly(dt, world, bird);
      else if ((bird.state as State) === 'wash') this.wash(dt, world, bird);
      else if ((bird.state as State) === 'hover') this.hover(dt, world, bird);
      if (bird.holds >= 0) this.carry(bird);
      if ((bird.state as State) === 'away') continue;
      let at = out.length;
      while (at > 0 && out[at - 1].pos.y > bird.pos.y) at--;
      out.splice(at, 0, bird);
    }
    const view = this.troupe?.view;
    view?.begin();
    for (const bird of out) {
      view?.add(world.bounds, bird.who, bird, this.shadeX, this.shadeZ);
      this.castShadow(world, bird, shadows);
      if (bird.state === 'fly' && world.winter < 0.5) this.mayflies.stir(dt, bird.pos, bird.vel, bird.size * 0.75, bird.prey);
    }
    view?.end();
    this.spray.update(dt, world.events);
  }

  public dispose(): void {
    this.troupe?.view.dispose();
    this.relief?.view.dispose();
    this.material.dispose();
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
    for (const { perches, cfg, kind } of this.flocks) {
      perches.length = 0;
      const room = cfg.margin * this.scale;
      for (let i = 0; this.atHome && i < foliage.clusterCount; i++) {
        if (foliage.isSprig(i)) continue;
        if (kind === 'kawasemi' && foliage.girthAt(i, foliage.footing(i, 0, cfg.foothold)) < STOUT) continue;
        const { x, y, z } = foliage.woodAt(i, foliage.footing(i, 0, cfg.foothold), P);
        const view = pondViewScaleAtY(bounds, y);
        const seenX = x / view;
        const seenZ = (z - pondFrustumCenterZAtY(bounds, y)) / view;
        if (viewInsetAtHeight(bounds, x, y, z) * view < room) continue;
        if (foliage.sprigCover(seenX, seenZ, (0.14 * this.scale) / view) === 0) perches.push(i);
      }
    }
    for (const bird of this.birds) {
      bird.size = this.sizeOf(bird);
      if (bird.state === 'away' || !this.atHome) continue;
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
    return flock.cfg.count[this.wide ? 1 : 0] - flock.missing;
  }

  /** Whether they are out in this season, weather and light, and how busily (0..1). */
  private activity(world: FaunaWorld, { cfg, perches }: Flock): number {
    if (this.troupe?.cast === 'winter') {
      if (world.winter < 0.5 || perches.length === 0 || world.night > WINTER.nightMax || world.snow > WINTER.snowMax || world.wind > cfg.windMax) return 0;
      return hourCurve(WINTER.activity, world.solarHour);
    }
    if (this.troupe?.cast === 'autumn') {
      if (world.spring > 0.5 || world.winter > 0.5 || perches.length === 0 || world.night > FALL.nightMax) return 0;
      return world.rain > cfg.rainMax || world.wind > cfg.windMax ? 0 : hourCurve(FALL.activity, world.solarHour);
    }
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
      flock.hunt = randomIn(kind === 'kawasemi' ? DIVE.first : CFG.hunt.first);
      if (kind === 'enaga') flock.missing = Math.random() < WINTER.oneMissing ? 1 : 0;
      this.moveOn(world, flock);
      let behind = 0;
      for (const bird of birds) {
        bird.delay = bird.nth < this.strength(flock) ? behind : -1;
        behind += randomIn(cfg.follow);
      }
      this.chooseWay();
      return;
    }

    flock.left -= dt;
    flock.shift -= dt;
    flock.thirst -= dt;
    flock.hunt -= dt;
    if (busy <= 0 || flock.left <= 0) {
      flock.here = false;
      flock.left = randomIn(cfg.away);
      this.chooseWay();
      // One goes and the others follow.
      for (const bird of birds) {
        bird.delay = bird.state === 'perch' ? Math.random() * (SMALL[kind] ? 1.1 : 3) : -1;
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

  /** Where along the edge of the view it comes in or goes out (0 .. 1): each of a flock in its own share of it. */
  private ownShare({ nth, flock }: Bird): number {
    return (nth + 0.2 + Math.random() * 0.6) / flock.birds.length;
  }

  /** A place just out of view on the flock's way. */
  private beyondView(bounds: PondBounds, bird: Bird, out: THREE.Vector3): THREE.Vector3 {
    const { side, at } = this.way;
    const y = randomIn(CFG.travelHeight);
    const view = pondViewScaleAtY(bounds, y);
    const spread = at + (this.ownShare(bird) - 0.5) * 0.4;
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
    bird.seated = 0;
    bird.stand = 0;
    bird.fold = bird.furl = bird.flare = 0;
    bird.roll = 0;
    bird.vel.set(0, 0, 0);
    bird.cluster = -1;
    // A bulbul may come in low over the water and swing up into the boughs.
    bird.low = this.passesLow(bird);
    if (!this.comeToStone(world, bird) && !this.setOff(world, bird)) {
      // Somebody is in the way, or every twig is taken: a little later.
      bird.delay = randomIn(CFG.joinAgain);
      return false;
    }
    bird.size = this.sizeOf(bird, bird.pos.y);
    bird.yaw = bird.yawGoal = Math.atan2(bird.to.x - bird.pos.x, bird.to.z - bird.pos.z);
    bird.turning.speed = bird.nodding.speed = bird.banking.speed = bird.leaning.speed = 0;
    bird.crestUp = bird.tailRise = bird.morsel = 0;
    bird.nimble = NIMBLE;
    return true;
  }

  /** Whether it takes the way low over the water as it comes or goes. */
  private passesLow({ kind }: Bird): boolean {
    const chance = WATER.lowPassChance[kind];
    return chance > 0 && Math.random() < chance;
  }

  /** Flies to the next perch, if there is one and its way is clear; on its way it may take an insect (`prey`). */
  private setOff(world: FaunaWorld, bird: Bird, far = 0, prey = -1): boolean {
    const { cluster: here, along } = bird;
    const haste = far > 0 ? 1.25 : 1;
    // Frightened, or tired of waiting, it goes whoever is in the way.
    const hurried = (bird.state !== 'perch' && bird.state !== 'away') || far > 0 || bird.waited >= MOST_WAITS;
    this.forget(bird);
    let hunted = prey;
    let clear = false;
    let least = Infinity;
    let cluster = here;
    let seat = along;
    let chases = false;
    for (let tries = 4; tries > 0 && !clear; tries--) {
      bird.cluster = here;
      const next = this.choosePerch(world, bird, far);
      if (next < 0) break;
      bird.cluster = next;
      bird.along = this.takeSeat(world, bird);
      this.seatOf(world, bird, bird.to);
      bird.legs = 0;
      if (hunted >= 0 && !this.planCatch(world, bird, hunted)) hunted = -1;
      if (hunted < 0 && bird.low) this.planUp(world, bird);
      const crossed = this.layWay(world, bird, haste);
      clear = crossed < IN_THE_WAY && (hurried || !this.shoo(bird));
      if (clear || crossed < least) {
        least = crossed;
        cluster = next;
        seat = bird.along;
        ({ chases } = bird);
      }
      // A long way over the water is planned once.
      if (bird.legs > 0) break;
    }
    if (hurried && !clear && least < Infinity) {
      clear = true;
      if (bird.cluster !== cluster || bird.along !== seat) {
        // The one that takes it least into others.
        bird.cluster = cluster;
        bird.along = seat;
        bird.chases = chases;
        this.seatOf(world, bird, bird.to);
        this.layWay(world, bird, haste);
      }
    }
    const { strike } = bird;
    bird.chases = clear && chases;
    bird.cluster = here;
    bird.along = along;
    if (!clear) {
      if (here >= 0 && !bird.spot) this.seatOf(world, bird, P);
      this.forget(bird);
      bird.waited++;
      return false;
    }
    this.leavePerch(world, bird);
    bird.cluster = cluster;
    bird.along = seat;
    bird.prey = hunted;
    bird.strike = strike;
    bird.visited.push(cluster);
    if (bird.visited.length > REMEMBERED) bird.visited.shift();
    bird.down = hunted >= 0;
    this.takeWing(bird);
    return true;
  }

  /** Lays the way it has planned; true if somebody is in it, and the bird stays on its feet a moment longer. */
  private mustWait(world: FaunaWorld, bird: Bird): boolean {
    if (this.layWay(world, bird, 1) < IN_THE_WAY || bird.state !== 'perch' || bird.waited >= MOST_WAITS) return false;
    bird.waited++;
    // A bulbul does not wait long for white-eyes: it drives them off.
    if (bird.kind === 'bulbul' && !bird.spot && bird.waited === MOST_WAITS - 1) this.bully(bird, bird.pos);
    return true;
  }

  /** A bulbul about to take a perch close by first makes the white-eyes there clear out. True if it has to wait for them. */
  private shoo(bird: Bird): boolean {
    if (!bird.chases || bird.until > SHORT_HOP || !this.birds.some((other) => this.makesWay(other, bird))) return false;
    this.bully(bird, bird.to);
    return true;
  }

  /** Off and away, out of the view. */
  private flyAway(world: FaunaWorld, bird: Bird): void {
    const { down } = bird;
    this.forget(bird);
    bird.leaving = true;
    bird.errand = null;
    bird.legs = 0;
    bird.down = bird.low || (bird.state === 'perch' && this.passesLow(bird));
    if (bird.down) this.planLowExit(world, bird);
    else this.beyondView(world.bounds, bird, bird.to);
    if (this.mustWait(world, bird)) {
      bird.leaving = false;
      bird.down = down;
      bird.delay = 0.08 + Math.random() * 0.12;
      return;
    }
    this.leavePerch(world, bird);
    bird.cluster = -1;
    this.takeWing(bird);
  }

  private launch(world: FaunaWorld, bird: Bird, haste: number): void {
    this.layWay(world, bird, haste);
    this.takeWing(bird);
  }

  /** Those of a flock that take the same way fly side by side, not all through the same points. */
  private keepAbreast({ route, legs, nth, pos, goal, size }: Bird): void {
    const flat = Math.max(Math.hypot(goal.x - pos.x, goal.z - pos.z), 1e-3);
    const side = (((nth + 1) % 3) - 1) * ABREAST.across * size;
    for (let i = 0; i < legs; i++) {
      route[i].x -= ((goal.z - pos.z) / flat) * side;
      route[i].z += ((goal.x - pos.x) / flat) * side;
      route[i].y += (nth % 2) * ABREAST.above * size;
    }
  }

  /** Works out its way from where it is over its `route` to `to`. How much it still comes too near to others on it (0: not at all). */
  private layWay(world: FaunaWorld, bird: Bird, haste: number): number {
    const { cfg } = bird.flock;
    const { from, fromVel, to, toVel, pos, route, goal } = bird;
    from.copy(pos);
    bird.leg = 0;
    goal.copy(to);
    if (SMALL[bird.kind]) this.keepAbreast(bird);
    for (let i = 0; i < bird.legs; i++) this.keepClear(world, route[i], bird.size);
    // A first point right beside it is none.
    if (bird.legs > 0 && Math.hypot(route[0].x - pos.x, route[0].z - pos.z) < 0.6 * bird.size) {
      bird.legs--;
      if (--bird.strike < 0) this.forget(bird);
      for (let i = 0; i < bird.legs; i++) route[i].copy(route[i + 1]);
    }
    const direct = bird.legs === 0;
    if (!direct) to.copy(route[0]);
    D.subVectors(to, from);
    const dist = Math.max(D.length(), 1e-3);
    D.divideScalar(dist);
    const travel = direct ? smoothstep(dist / this.scale, 0.7, 2.2) : 1;
    const pace = lerp(cfg.flitSpeed, cfg.travelSpeed, travel) * this.scale * haste * (0.9 + Math.random() * 0.2);
    bird.pace = pace;
    bird.bow = dist / pace;
    // Up from the twig, and up to the next one from a little below.
    if (bird.state === 'away') fromVel.copy(D).multiplyScalar(pace);
    else if (bird.state === 'fly' || bird.state === 'hover') fromVel.copy(bird.vel);
    else if (bird.state === 'wash') fromVel.copy(bird.vel).addScaledVector(D, pace * 0.2).setY(LAUNCH[bird.kind]);
    else {
      // It leaps the way it faces: with its goal behind it mostly up, and turns in the air.
      const ahead = Math.max(0.15, Math.cos(turnBetween(bird.yaw, Math.atan2(D.x, D.z))));
      fromVel.copy(D).multiplyScalar(cfg.flitSpeed * this.scale * haste * 0.6 * ahead);
      fromVel.y += (0.6 + 0.35 * (1 - ahead)) * this.scale;
      this.pushOff(bird);
    }
    if (!direct) this.passBy(bird);
    else if (bird.errand === 'bath') toVel.copy(D).multiplyScalar(pace * 0.75).setY(-0.9);
    else if (bird.leaving) toVel.copy(D).multiplyScalar(pace);
    else toVel.copy(D).multiplyScalar(pace * cfg.touchdown);
    bird.startSpeed = fromVel.length();
    bird.endSpeed = toVel.length();
    if (bird.kind === 'kawasemi' && bird.state === 'fly') this.pullOut(bird);
    this.clearWay(world, bird);
    this.timeWay(bird);
    return this.roundOthers(world, bird, 0);
  }

  private takeWing(bird: Bird): void {
    if (bird.state === 'perch') {
      // The wings open upward for the first strong beat.
      bird.phase = WINGS_RISING;
      bird.furl = bird.fold;
      bird.flare = 0;
      bird.vigour = 1;
    }
    bird.nimble = bird.state === 'hover' ? WHEELING : NIMBLE;
    bird.comingIn = false;
    bird.air = bird.bob = bird.bobSpeed = 0;
    bird.work = 'beat';
    bird.workFor = 0;
    bird.workTime = bird.flock.cfg.bound * (0.6 + Math.random() * 0.5);
    bird.spin = -1;
    bird.waited = 0;
    bird.pouring = false;
    bird.state = 'fly';
    bird.age = 0;
    bird.mate = null;
    bird.act = 'look';
  }

  /** Where it is after the share `s` of this leg, without the small things that change on the way. */
  private wayAt(bird: Bird, s: number, out: THREE.Vector3): THREE.Vector3 {
    const { from, fromVel, to, toVel, bow: T, detour } = bird;
    const s2 = s * s;
    const s3 = s2 * s;
    out.copy(from).multiplyScalar(2 * s3 - 3 * s2 + 1);
    out.addScaledVector(fromVel, (s3 - 2 * s2 + s) * T);
    out.addScaledVector(to, 3 * s2 - 2 * s3);
    out.addScaledVector(toVel, (s3 - s2) * T);
    // From twig to twig in an arc, over the flowers in between.
    if (bird.legs === 0) out.y += 4 * s * (1 - s) * Math.min(0.05 + from.distanceTo(to) * 0.14, 0.24) * this.scale;
    const round = bump(s, bird.detourAt);
    out.x += detour.x * round;
    out.z += detour.z * round;
    out.y += detour.y * bump(s, bird.liftAt);
    return out.addScaledVector(bird.aside, bump(s, bird.asideAt));
  }

  /**
   * How fast it flies along this leg, and so how long that takes: faster as it drops, slower as it climbs
   * and in tight turns, and it gathers speed and brakes only as hard as its wings can. It passes from one
   * leg to the next without slowing down for it.
   */
  private timeWay(bird: Bird): void {
    const { gone, speeds, times, pace } = bird;
    const { thrust, brake, grip, fall } = bird.flock.cfg.flight;
    const k = this.scale;
    this.wayAt(bird, 0, N);
    this.wayAt(bird, 1 / WAY_STEPS, D);
    D.sub(N);
    N.add(D);
    let before = Math.max(D.length(), 1e-4);
    D.divideScalar(before);
    gone[0] = 0;
    gone[1] = before;
    speeds[0] = bird.startSpeed;
    const settled = bird.leg >= bird.legs || bird.leg === bird.strike;
    const arrives = settled && !bird.leaving && bird.errand !== 'dive';
    let most = pace;
    for (let i = 1; i < WAY_STEPS; i++) {
      // From one step to the next: how much it turns there, and how steep it is.
      this.wayAt(bird, (i + 1) / WAY_STEPS, U);
      P.copy(U).sub(N);
      const step = Math.max(P.length(), 1e-4);
      P.divideScalar(step);
      const both = before + step;
      const bends = P.distanceTo(D) / (0.5 * both);
      const slope = (P.y * step + D.y * before) / both;
      most = Math.min(pace * clamp(1 - fall * slope, 0.82, 1.35), Math.max(Math.sqrt((grip * k) / Math.max(bends, 0.01)), 0.3 * pace));
      // Once it slows down to arrive it does not speed up again.
      const push = arrives && i > 0.55 * WAY_STEPS ? 0 : 2 * thrust * k * before;
      speeds[i] = Math.min(most, Math.sqrt(speeds[i - 1] ** 2 + push));
      gone[i + 1] = gone[i] + step;
      before = step;
      D.copy(P);
      N.copy(U);
    }
    speeds[WAY_STEPS] = Math.min(settled ? bird.endSpeed : most, Math.sqrt(speeds[WAY_STEPS - 1] ** 2 + 2 * thrust * k * before));
    for (let i = WAY_STEPS - 1; i > 0; i--) {
      speeds[i] = Math.min(speeds[i], Math.sqrt(speeds[i + 1] ** 2 + 2 * brake * k * (gone[i + 1] - gone[i])));
    }
    times[0] = 0;
    for (let i = 1; i <= WAY_STEPS; i++) {
      times[i] = times[i - 1] + (2 * (gone[i] - gone[i - 1])) / Math.max(speeds[i - 1] + speeds[i], 0.05);
    }
    bird.until = times[WAY_STEPS];
  }

  /** How far along the curve of this leg it is (`wayAt()`) after `age` seconds. */
  private shareAt({ gone, speeds, times, until }: Bird, age: number): number {
    if (age >= until) return 1;
    if (age <= 0) return 0;
    let i = 0;
    while (i < WAY_STEPS - 1 && times[i + 1] <= age) i++;
    const f = (age - times[i]) / Math.max(times[i + 1] - times[i], 1e-6);
    const both = Math.max(speeds[i] + speeds[i + 1], 1e-4);
    const x = (f * (2 * speeds[i] + (speeds[i + 1] - speeds[i]) * f)) / both;
    // The steps are not equally long: smoothly from one to the next.
    const step = gone[i + 1] - gone[i];
    const last = i > 0 ? gone[i] - gone[i - 1] : 2 * step - (gone[i + 2] - gone[i + 1]);
    const next = i < WAY_STEPS - 1 ? gone[i + 2] - gone[i + 1] : 2 * step - last;
    const a = clamp((2 * step) / Math.max(last + step, 1e-6), 0.3, 2.6);
    const b = clamp((2 * step) / Math.max(next + step, 1e-6), 0.3, 2.6);
    const x2 = x * x;
    const x3 = x2 * x;
    return (i + (x3 - 2 * x2 + x) * a + 3 * x2 - 2 * x3 + (x3 - x2) * b) / WAY_STEPS;
  }

  /** The same with its wandering, never quite straight: where it really is at `time`. */
  private strayAt(bird: Bird, s: number, time: number, out: THREE.Vector3): THREE.Vector3 {
    this.wayAt(bird, s, out);
    const middle = Math.sin(Math.PI * s);
    const stray = middle * middle * Math.min(bird.from.distanceTo(bird.to) * 0.16, bird.flock.cfg.flight.stray * this.scale);
    out.x += stray * wander(time * 1.7, bird.lane);
    out.z += stray * wander(time * 1.7, bird.lane + 1);
    return out;
  }

  /** Where a bird will be `ahead` seconds from now, as far as anyone can tell. */
  private foresee(world: FaunaWorld, bird: Bird, ahead: number, out: THREE.Vector3): THREE.Vector3 {
    if (bird.state !== 'fly') return out.copy(bird.pos);
    const at = bird.age + ahead;
    if (at <= bird.until) return this.strayAt(bird, this.shareAt(bird, at), world.time + ahead, out);
    if (bird.leg >= bird.legs) return bird.leaving ? out.copy(bird.to).addScaledVector(bird.toVel, at - bird.until) : out.copy(bird.to);
    // Past the next point of its way: on toward the one after it, in about the curve it will fly.
    const next = bird.leg + 1 < bird.legs ? bird.route[bird.leg + 1] : bird.goal;
    D.subVectors(next, bird.to);
    const T = Math.max(D.length(), 1e-3) / bird.pace;
    const s = Math.min(1, (at - bird.until) / T);
    out.copy(bird.to).addScaledVector(D, s * s * (3 - 2 * s) + (s * s * s - s * s) * 0.9);
    return out.addScaledVector(bird.toVel, (s * s * s - 2 * s * s + s) * T);
  }

  /**
   * Bends the way of this leg round everybody else: those that sit, and those on the wing, where they
   * will be by then. Whoever sets off later gives way, so two never swerve for each other. `begun`:
   * seconds of the leg already gone. Returns how much it still comes too near to someone.
   */
  private roundOthers(world: FaunaWorld, bird: Bird, begun: number): number {
    const { aside, from, to, until: plain } = bird;
    const { others, foreseen } = this;
    aside.set(0, 0, 0);
    others.length = 0;
    const steps = clamp(Math.ceil(plain / LOOK_AHEAD), 6, MOST_STEPS);
    for (const other of this.birds) {
      if (other === bird || other.state === 'away' || this.makesWay(other, bird)) continue;
      const first = (others.push(other) - 1) * MOST_STEPS;
      for (let j = 0; j < steps; j++) this.foresee(world, other, ((j + 1) / (steps + 1)) * plain - begun, N).toArray(foreseen, (first + j) * 3);
    }
    let left = this.crossing(world, bird, steps, plain, begun, Infinity);
    if (left === 0) return 0;
    let least = left;
    bird.asideAt = clamp(CROSSED.at, 0.25, 0.75);
    const { reach, price, swerve } = CFG.flightRoom;
    const room = 0.5 * (bird.size + CROSSED.size);
    // In a short time it can swerve only so far.
    const sharpest = swerve * this.scale * (plain * Math.min(bird.asideAt, 1 - bird.asideAt)) ** 2;
    const flat = Math.max(Math.hypot(to.x - from.x, to.z - from.z), 1e-3);
    const alongX = (to.x - from.x) / flat;
    const alongZ = (to.z - from.z) / flat;
    const blocked = this.blocked(world, bird);
    let best = -1;
    for (let i = 0; i < reach.length * SIDES.length; i++) {
      this.leanAside(bird, i, room, alongX, alongZ);
      // No farther than it must, least of all on a short hop.
      const far = reach[Math.floor(i / SIDES.length)];
      if (far * room > sharpest) break;
      const effort = price * far * (0.4 + 0.4 / plain) + 8 * Math.max(0, this.blocked(world, bird) - blocked);
      if (effort >= least) continue;
      const crossed = this.crossing(world, bird, steps, plain, begun, least - effort);
      if (effort + crossed >= least) continue;
      least = effort + crossed;
      left = crossed;
      best = i;
    }
    if (best >= 0) this.leanAside(bird, best, room, alongX, alongZ);
    else {
      aside.set(0, 0, 0);
      this.timeWay(bird);
    }
    return left;
  }

  /** The `i`th way round: to a side, over them, or both, and how far (× `room`). It takes that much longer. */
  private leanAside(bird: Bird, i: number, room: number, alongX: number, alongZ: number): void {
    const [side, up] = SIDES[i % SIDES.length];
    const far = CFG.flightRoom.reach[Math.floor(i / SIDES.length)] * room;
    const above = Math.min(up * far, Math.max(0, CFG.flightRoom.ceiling - Math.max(bird.from.y, bird.to.y)));
    bird.aside.set(-alongZ * side * far, above, alongX * side * far);
    this.timeWay(bird);
  }

  /** How long and how much this leg takes it too near to the `others` (0: clear of everybody; it stops counting at `enough`); the worst place goes to `CROSSED`. */
  private crossing(world: FaunaWorld, bird: Bird, steps: number, plain: number, begun: number, enough: number): number {
    const weight = (CFG.flightRoom.care * plain) / (steps + 1);
    let sum = 0;
    let most = 0;
    for (let j = 0; j < steps; j++) {
      const after = ((j + 1) / (steps + 1)) * plain;
      const s = this.shareAt(bird, after);
      this.strayAt(bird, s, world.time + after - begun, N);
      for (let i = 0; i < this.others.length; i++) {
        const lack = tooNear(bird.size, N, this.others[i], P.fromArray(this.foreseen, (i * MOST_STEPS + j) * 3));
        sum += lack * weight;
        if (sum >= enough) return sum;
        if (lack <= most) continue;
        most = lack;
        CROSSED.at = s;
        CROSSED.size = this.others[i].size;
      }
    }
    return sum;
  }

  /** How far the fountain and the stones are in the way of this leg (× its length). */
  private blocked({ fountain }: FaunaWorld, bird: Bird): number {
    if (Math.min(bird.from.y, bird.to.y) > OBSTACLES_BELOW) return 0;
    let most = 0;
    for (let i = 1; i < WAY_STEPS; i++) {
      this.wayAt(bird, i / WAY_STEPS, N);
      if (N.y > OBSTACLES_BELOW) continue;
      if (fountain) most = Math.max(most, pourLack(fountain, N.x, N.z, bird.size));
      most = Math.max(most, this.stoneAt(N.x, N.z) + 0.2 * bird.size - N.y);
    }
    return most / bird.size;
  }

  /** A white-eye beside the perch a chasing bulbul makes for is gone before it is there. */
  private makesWay(other: Bird, bird: Bird): boolean {
    if (!bird.chases || other.kind !== 'whiteEye' || other.state !== 'perch' || other.spot || bird.cluster < 0) return false;
    // They fly up as it comes straight at them, not while it is still on its way over the water.
    if (bird.leg < bird.legs) return false;
    return Math.hypot(other.pos.x - bird.to.x, other.pos.z - bird.to.z) < CFG.bullyReach * this.scale;
  }

  /** It leaps away from whoever sits right beside it. */
  private pushOff(bird: Bird): void {
    for (const other of this.birds) {
      if (other === bird || other.state === 'away') continue;
      const dx = bird.pos.x - other.pos.x;
      const dz = bird.pos.z - other.pos.z;
      const dist = Math.max(Math.hypot(dx, dz), 1e-3);
      const near = 1 - smoothstep(Math.hypot(dist, bird.pos.y - other.pos.y), 0.3 * other.size, 1.1 * other.size);
      bird.fromVel.x += (dx / dist) * near * 1.1 * this.scale;
      bird.fromVel.z += (dz / dist) * near * 1.1 * this.scale;
    }
  }

  /** Low down it flies round the fountain and its falling water, and over stones: bends the way of this leg clear of them. */
  private clearWay(world: FaunaWorld, bird: Bird): void {
    const { detour, from, to, size, pace } = bird;
    detour.set(0, 0, 0);
    // A swerve round somebody on the leg before must not count in this one's timing, or it surges for a moment.
    bird.aside.set(0, 0, 0);
    if (Math.min(from.y, to.y) > OBSTACLES_BELOW) return;
    const { fountain } = world;
    // Where it starts or ends beside the fountain, it is that much nearer.
    const atStart = fountain && from.y < OBSTACLES_BELOW ? pourLack(fountain, from.x, from.z, size) : 0;
    const atEnd = fountain && to.y < OBSTACLES_BELOW ? pourLack(fountain, to.x, to.z, size) : 0;
    for (let pass = 0; pass < 4 && fountain; pass++) {
      let most = 0;
      let at = 0;
      for (let i = 1; i < WAY_STEPS; i++) {
        const s = i / WAY_STEPS;
        this.wayAt(bird, s, N);
        if (N.y > OBSTACLES_BELOW) continue;
        const lack = pourLack(fountain, N.x, N.z, size) - Math.max(atStart * (1 - s * 2), atEnd * (s * 2 - 1), 0);
        if (lack <= most) continue;
        most = lack;
        at = s;
        AWAY.x = OUTWARD.x;
        AWAY.z = OUTWARD.z;
      }
      if (most === 0) break;
      if (pass === 0) bird.detourAt = clamp(at, 0.25, 0.75);
      const by = (most * 1.1 + 0.02) / Math.max(bump(at, bird.detourAt), 0.5);
      detour.x += AWAY.x * by;
      detour.z += AWAY.z * by;
    }
    const round = Math.hypot(detour.x, detour.z);
    if (round > 0) {
      detour.multiplyScalar(Math.min(round, 0.45 * from.distanceTo(to)) / round);
    }
    for (let pass = 0; pass < 3; pass++) {
      let most = 0;
      let at = 0;
      for (let i = 1; i < WAY_STEPS; i++) {
        const s = i / WAY_STEPS;
        this.wayAt(bird, s, N);
        // Where it starts from or lands on a stone, its feet are on it, and it can climb only so fast.
        const room = size * (0.2 + 0.26 * Math.min(1, (Math.min(s, 1 - s) * bird.bow) / 0.4));
        const lack = this.stoneAt(N.x, N.z) + room - N.y;
        if (lack <= most) continue;
        most = lack;
        at = s;
      }
      if (most === 0) break;
      if (pass === 0) bird.liftAt = clamp(at, 0.2, 0.8);
      detour.y += (most * 1.1) / Math.max(bump(at, bird.liftAt), 0.4);
    }
    detour.y = Math.min(detour.y, 0.8, 0.9 * pace * bird.bow * Math.min(bird.liftAt, 1 - bird.liftAt));
  }

  /** Moves a point it passes low over the pond off the fountain and over the stones. */
  private keepClear({ fountain }: FaunaWorld, at: THREE.Vector3, size: number): void {
    if (at.y > OBSTACLES_BELOW) return;
    for (let pass = 0; pass < 3 && fountain; pass++) {
      const lack = pourLack(fountain, at.x, at.z, size);
      if (lack === 0) break;
      at.x += OUTWARD.x * (lack + 0.02);
      at.z += OUTWARD.z * (lack + 0.02);
    }
    at.y = Math.max(at.y, this.stoneAt(at.x, at.z) + 0.46 * size);
  }

  /** Height of the stone at (x, z), -Infinity over open water. */
  private stoneAt(x: number, z: number): number {
    let top = -Infinity;
    for (const surface of this.perches.surfaces) top = Math.max(top, surface.heightAt(x, z));
    return top;
  }

  /** Velocity at the end of this leg: halfway between the way it came and the way it goes on, never straight up or down, and level over the water. */
  private passBy(bird: Bird): void {
    const { route, legs, leg, from, to, goal, toVel, pace } = bird;
    if (leg === bird.strike) {
      // It brakes and takes its prey from a little below.
      toVel.set(Math.sin(bird.strikeYaw), STRIKE_CLIMB, Math.cos(bird.strikeYaw));
      toVel.setLength(Math.max(pace * CFG.hunt.snatch, 1e-3));
      return;
    }
    passing(from, to, leg + 1 < legs ? route[leg + 1] : goal, pace * 0.9, SKIMMING * this.scale, toVel);
  }

  /** Past one point of its way and on to the next. */
  private nextLeg(world: FaunaWorld, bird: Bird): void {
    const { route, legs, from, fromVel, to, toVel, goal, pace } = bird;
    from.copy(to);
    fromVel.copy(toVel);
    bird.startSpeed = bird.speeds[WAY_STEPS];
    if (bird.leg === bird.strike) {
      if (bird.prey >= 0) {
        this.mayflies.take(bird.prey);
        bird.holds = bird.prey;
        bird.morsel = 1;
      }
      bird.prey = -1;
      bird.down = false;
    }
    bird.leg++;
    if (bird.prey >= 0 && bird.leg === bird.strike) this.track(bird);
    const last = bird.leg >= legs;
    to.copy(last ? goal : route[bird.leg]);
    const dist = Math.max(from.distanceTo(to), 1e-3);
    const diving = last && bird.errand === 'dive';
    if (last) toVel.subVectors(to, from).multiplyScalar((bird.leaving ? 1 : diving ? DIVE.pace : STRAIGHT_IN) * (pace / dist));
    else this.passBy(bird);
    bird.endSpeed = last && !bird.leaving && !diving ? bird.flock.cfg.touchdown * pace : toVel.length();
    // The rest of this frame already belongs to the new leg.
    bird.age -= bird.until;
    bird.bow = dist / pace;
    this.clearWay(world, bird);
    this.timeWay(bird);
    // Before it drops, it looks at the water once more: koi turn, and pads drift.
    if (diving && (this.koiBelow(world, bird, bird.until + 0.7 * DIVE.under) || !Perches.isOpenWater(world, to.x, to.z, 0.6 * bird.size))) {
      return this.abortDive(world, bird);
    }
    this.roundOthers(world, bird, bird.age);
  }

  /** Pushes off: the twig springs back. */
  private leavePerch(world: FaunaWorld, bird: Bird): void {
    if (bird.mate) {
      // A third one only leaned on one of a pair.
      if (bird.mate.mate === bird) {
        bird.mate.mate = null;
        bird.mate.until = Math.min(bird.mate.until, bird.mate.age + 0.4 + Math.random() * 1.6);
      } else bird.mate.flanked = false;
      bird.mate = null;
    }
    bird.flanked = false;
    bird.delay = -1;
    bird.errand = null;
    this.forget(bird);
    this.leaveShore(bird);
    if (bird.state !== 'perch' || bird.cluster < 0 || !this.atHome) return;
    this.kickTwig(world, bird, -0.6, 0.5);
    this.shakeSnow(world, bird, WINTER.shake.leave);
  }

  /** Feet on the twig: along its heading (against it as it pushes off), and down. */
  private kickTwig(world: FaunaWorld, bird: Bird, ahead: number, down: number): void {
    const { twigKick, twigPress, boughShare } = bird.flock.cfg;
    const push = ahead * twigKick * this.scale;
    const press = down * twigPress * this.scale;
    world.foliage.shakeTwig(bird.cluster, Math.sin(bird.yaw) * push, press, Math.cos(bird.yaw) * push, boughShare);
  }

  /** Snow comes off the twig under its feet, most where the wood is thick enough to carry much of it. */
  private shakeSnow(world: FaunaWorld, bird: Bird, pieces: readonly [number, number]): void {
    if (this.troupe?.cast !== 'winter' || pieces[1] === 0) return;
    const share = smoothstep(bird.girth, WINTER.shakeFrom[0], WINTER.shakeFrom[1]) * (0.6 + 0.4 * bird.flock.cfg.weight);
    const count = Math.round(randomIn(pieces) * share);
    if (count < 1) return;
    world.foliage.woodAt(bird.cluster, bird.along, P);
    P.y += bird.girth;
    world.events.onBranchSnow(P, N.set(Math.sin(bird.yaw) * 0.12, -0.12, Math.cos(bird.yaw) * 0.12), count);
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
    bird.low = bird.down = bird.wet = bird.pouring = false;
    bird.errand = null;
    this.forget(bird);
    this.swallow(bird);
    const { flock } = bird;
    if (!flock.here) return;
    if (flock.birds.every((other) => other.state === 'away')) {
      flock.here = false;
      flock.left = randomIn(CFG.firstAfter[bird.kind]);
    } else if (bird.nth < this.strength(flock)) {
      // Only it was frightened off: it soon comes back to the others.
      bird.delay = randomIn(CFG.backAfter);
    }
  }

  /**
   * What its wings do in the air. They beat without a break while it is `busy` (taking off, braking,
   * striking) or climbs; level, in bursts, shut in between. A bulbul drops with its wings half drawn in,
   * and levels out again on open, still ones.
   */
  private wingWork(dt: number, bird: Bird, busy: boolean): void {
    const { cfg } = bird.flock;
    const { vel, work } = bird;
    const slope = vel.y / Math.max(vel.length(), 0.1);
    bird.workFor += dt;
    const over = bird.workFor > bird.workTime;
    let next: WingWork = work;
    if (busy || slope > 0.32) next = 'beat';
    else if (work === 'swoop') next = slope > -0.3 ? 'glide' : over ? 'beat' : 'swoop';
    else if (cfg.flight.swoop > 0 && slope < -0.4 && (work === 'shut' || over)) next = 'swoop';
    else if (over) next = work === 'beat' ? 'shut' : 'beat';
    if (next === work) {
      if (over && work === 'beat') bird.workTime = bird.workFor;
      return;
    }
    bird.work = next;
    bird.workFor = 0;
    // On a long way down it puts in a few beats between two swoops.
    const { swoop, glide } = cfg.flight;
    const time = next === 'swoop' ? swoop : next === 'glide' ? glide : next === 'shut' ? cfg.bound * cfg.boundClosed : work === 'swoop' ? 0.6 * swoop : cfg.bound * (1 - cfg.boundClosed);
    bird.workTime = time * (0.8 + Math.random() * 0.45);
  }

  /** It climbs a little on its beating wings, and falls with them shut; `level`: that dies away before it arrives. */
  private bound(dt: number, bird: Bird, level: boolean): void {
    const { work, flock } = bird;
    const { boundClosed, bound } = flock.cfg;
    const cruising = bird.air > 0.3 && !level && bird.workTime < bound;
    const lift = !cruising || work === 'swoop' || work === 'glide' ? 0 : work === 'shut' ? -BOUND.fall : (BOUND.fall * boundClosed) / (1 - boundClosed);
    const pull = level ? 16 : BOUND.pull;
    const damping = level ? 1 : BOUND.damping;
    bird.bobSpeed = (bird.bobSpeed + dt * (lift * this.scale - pull * pull * bird.bob)) / (1 + 2 * damping * pull * dt);
    bird.bob += bird.bobSpeed * dt;
  }

  private fly(dt: number, world: FaunaWorld, bird: Bird): void {
    const { pos, vel, to, flock } = bird;
    const { cfg } = flock;
    if (!bird.leaving) {
      if (!flock.here || !this.atHome) this.flyAway(world, bird);
      // The twig is moving too.
      else if (!bird.spot && !bird.errand && bird.leg >= bird.legs) this.seatOf(world, bird, to);
    }
    if (bird.prey >= 0 && !this.mayflies.isOut(bird.prey)) bird.prey = -1;
    if (bird.prey >= 0 && bird.leg <= bird.strike) this.track(bird);
    bird.air += dt;
    const fishing = bird.errand === 'dive';
    if (bird.leg < bird.legs && bird.age >= bird.until) this.nextLeg(world, bird);
    if (bird.errand === 'dive' && bird.leg >= bird.legs && bird.age < 0.85 * bird.until && this.koiBelow(world, bird, bird.until - bird.age + 0.5 * DIVE.under)) {
      this.abortDive(world, bird);
    }
    // Its new way begins where it was a frame ago.
    if (fishing && !bird.errand) bird.age = dt;
    const direct = bird.legs === 0;
    // Head first after a fish, wings folded back.
    const plunging = bird.errand === 'dive' && bird.leg >= bird.legs;
    const landing = !bird.leaving && bird.errand !== 'bath' && bird.errand !== 'dive' && bird.leg >= bird.legs;
    const pouring = bird.errand === 'pour';
    const striking = bird.prey >= 0 && bird.leg === bird.strike;
    const s = Math.min(1, bird.age / bird.until);
    const T = bird.until;
    this.strayAt(bird, this.shareAt(bird, bird.age), world.time, N);
    const caught = bird.leg > 0 && bird.leg === bird.strike + 1;
    // It brakes and turns to its perch in the last moment, however long the way was.
    const braking = Math.max(0.72, 1 - 0.36 / T);
    const arriving = !bird.leaving && bird.leg >= bird.legs;
    this.wingWork(dt, bird, bird.air < 0.3 || (direct && T < 0.72) || (arriving && !plunging && (s > braking || bird.errand === 'bath')) || (striking && s > 0.4) || (caught && bird.age < 0.2));
    if (plunging) bird.work = 'swoop';
    this.bound(dt, bird, (arriving || striking) && T - bird.age < 0.4);
    N.y += bird.bob;

    if (dt > 0) {
      vel.subVectors(N, pos).divideScalar(dt);
      pos.copy(N);
      bird.size = this.sizeOf(bird, pos.y);
      // It faces where it is going, and its perch as it comes in.
      const flat = Math.hypot(vel.x, vel.z);
      // Climbing or dropping steeply it turns early and calmly to where this leg ends, whichever way it drifts meanwhile.
      const onward = flat / Math.max(vel.length(), 1e-3);
      let steady = bird.air < 0.4 ? 1 : lerp(0.5, 1, smoothstep(onward, 0.3, 0.7));
      if (flat > 0.15 * this.scale) {
        const drift = bird.air < 0.4 ? 1 : smoothstep(onward, 0.25, 0.65);
        const toX = to.x - pos.x;
        const toZ = to.z - pos.z;
        const far = Math.hypot(toX, toZ);
        const ahead = far > 0.35 * this.scale ? (1 - drift) / far : 0;
        if (ahead > 0 || onward > 0.3) bird.yawGoal = Math.atan2((vel.x / flat) * drift + toX * ahead, (vel.z / flat) * drift + toZ * ahead);
      }
      if (landing && !bird.spot && s > braking) {
        // Chosen once: its neighbours may turn meanwhile.
        if (!bird.comingIn) {
          bird.comingIn = true;
          bird.landYaw = pouring && this.shore.pour ? this.shore.pour.heading : this.facing(bird);
        }
        bird.yawGoal = bird.landYaw;
        steady = 1;
      } else if (landing && bird.spot && bird.errand !== 'bath' && s > braking) {
        // Onto a stone: not with its head into the rock.
        if (!bird.comingIn) {
          bird.comingIn = true;
          bird.landYaw = this.clearHeading(bird, bird.spot.surface);
        }
        bird.yawGoal = bird.landYaw;
        steady = 1;
      } else if (striking && s > 0.5) {
        bird.yawGoal = bird.strikeYaw;
        steady = 1;
      }
      bird.nimble = approach(bird.nimble, NIMBLE, 2.2, dt);
      this.turnTo(bird, bird.nimble * steady, dt);
      const settling = landing ? smoothstep(s, braking, 1) : 0;
      // It throws itself up and spreads its tail as it takes an insect, and gets under way again.
      const snatching = striking ? smoothstep(s, 1 - 0.3 / T, 1) : caught ? 1 - smoothstep(bird.age, 0, 0.26) : 0;
      // Breast and feet first into the water.
      const reaching = bird.errand === 'bath' ? smoothstep(s, 0.55, 1) : pouring ? 0.45 * settling : settling;
      const climb = Math.atan2(vel.y, Math.max(flat, 0.5));
      const nose = lerp(clamp(0.08 + climb * 0.6, bird.work === 'swoop' ? -0.6 : -0.35, 0.6), REARS_UP[bird.kind], settling);
      const tipped = plunging ? smoothstep(s, 0, 0.3) : 0;
      this.nod(bird, lerp(lerp(nose, STRIKE_PITCH + 0.12, snatching), Math.max(climb, DIVE_PITCH), tipped), plunging ? 26 : 20, dt);
      this.bank(bird, clamp(-Math.atan((flat * bird.turning.speed) / (BANKING * this.scale)), -0.85, 0.85) * (1 - smoothstep(s, braking - 0.15, 0.85) * (landing ? 1 : 0)), 18, dt);

      // Wings: strongest at the start and while it brakes. The beat itself is never smoothed, or it goes flat.
      const { cruise, exposure } = CFG.stroke;
      const { work } = bird;
      const sailing = work === 'swoop' || work === 'glide';
      const effort = Math.max(settling, snatching, 1 - smoothstep(bird.air, 0.12, 0.45), smoothstep(climb, 0.12, 0.5));
      bird.vigour = approach(bird.vigour, sailing ? 0.06 : lerp(cruise, 1, effort), sailing ? 16 : 12, dt);
      bird.flare = approach(bird.flare, Math.max(settling, 0.6 * snatching), 24, dt);
      const tucked = landing && bird.mate ? 0.8 * bird.tight * smoothstep(bird.age, T - 0.2, T - 0.08) : 0;
      bird.furl = approach(bird.furl, work === 'shut' ? 0.95 : work === 'swoop' ? lerp(SWOOPING, 0.93, tipped) : tucked, work === 'beat' ? 32 : work === 'shut' ? 24 : 15, dt);
      let turned = work === 'shut' ? 0 : dt * cfg.beat * Math.PI * 2 * (0.96 + 0.16 * effort);
      // To sail it finishes its beat, and holds its wings out level.
      if (sailing) turned = Math.min(turned, (WINGS_LEVEL - bird.phase + Math.PI * 2) % (Math.PI * 2));
      bird.phase = work === 'shut' && bird.furl > 0.85 ? WINGS_RISING : (bird.phase + turned) % (Math.PI * 2);
      bird.swing = (turned / dt) * exposure;
      beatWings(bird, bird);
      // Its tail steers: a little fan in a turn, more as it levels out.
      const steering = Math.max(work === 'glide' ? 0.32 : 0, 0.4 * smoothstep(Math.abs(bird.roll), 0.2, 0.7));
      bird.tailFan = approach(bird.tailFan, 0.12 + 0.88 * Math.max(settling, snatching, steering), 16, dt);
      bird.tailPitch = approach(bird.tailPitch, -0.35 * Math.max(settling, 0.8 * snatching) - 0.05, 12, dt);
      // Its legs push it off before they fold, and reach out as it comes down.
      const pushing = bird.leg === 0 && bird.seated > 0.1 ? 1 - smoothstep(bird.air, 0.04, 0.13) : 0;
      bird.stand = approach(bird.stand, Math.max(pushing, smoothstep(reaching, 0.2, 0.8)), 20, dt);
      if (striking) {
        // Its eyes stay on the insect, and its bill is there as it arrives.
        this.aim(bird, this.mayflies.at(bird.prey, F));
        const near = smoothstep(s, 0.3, 0.75);
        bird.gazeYaw = approach(bird.gazeYaw, AIM.yaw * near, 26, dt);
        bird.gazePitch = approach(bird.gazePitch, AIM.pitch * near, 26, dt);
        bird.reach = approach(bird.reach, lerp(0, AIM.reach, smoothstep(s, 1 - 0.16 / T, 1 - 0.02 / T)), 30, dt);
      } else {
        bird.gazeYaw = approach(bird.gazeYaw, clamp(turnBetween(bird.yaw, bird.yawGoal), -0.6, 0.6), 12, dt);
        // Diving, it stretches its neck and its bill leads.
        bird.gazePitch = approach(bird.gazePitch, lerp(0.04 + 0.35 * snatching, bird.pitch, tipped), plunging ? 24 : 12, dt);
      }
      bird.gazeRoll = approach(bird.gazeRoll, -bird.roll * 0.6, 14, dt);
    }
    if (!striking) bird.reach = approach(bird.reach, plunging ? 1 : 0.2, 10, dt);
    this.leanOut(bird, 0, 18, dt);
    bird.tailRise = approach(bird.tailRise, 0, 12, dt);
    this.raiseCrest(bird, 0, 5, dt);
    bird.fluff = approach(bird.fluff, 1, 8, dt);
    bird.seated = approach(bird.seated, 0, 16, dt);
    // Under or over the boughs: that changes only where they do not reach.
    if (bird.low !== bird.down && ((!bird.down && landing) || this.besideBoughs(world, bird))) bird.low = bird.down;

    // White-eyes get out of a bulbul's way before it is there.
    if (bird.chases && landing && !pouring && !bird.spot && T - bird.age < BULLY_AHEAD) this.bully(bird, to);
    if (s < 1) return;
    if (bird.leg < bird.legs) return;
    if (bird.errand === 'bath') this.splashDown(world, bird);
    else if (bird.errand === 'dive') {
      if (this.koiBelow(world, bird, 0.5 * DIVE.under)) this.abortDive(world, bird);
      else this.plunge(world, bird);
    } else if (bird.leaving) this.vanish(bird);
    else if (pouring) this.startHover(bird);
    else if (bird.spot) this.landAtWater(bird);
    else this.land(world, bird);
  }

  /** The heading nearest to its own with which its head is clear of the stone it lands on. */
  private clearHeading(bird: Bird, surface: StoneSurface): number {
    const { yaw, to, size } = bird;
    let clear = yaw;
    let most = -1;
    for (let i = 0; i < 24; i++) {
      const heading = yaw + (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 0.26;
      const x = Math.sin(heading) * size;
      const z = Math.cos(heading) * size;
      const rock = Math.max(surface.heightAt(to.x + 0.26 * x, to.z + 0.26 * z), surface.heightAt(to.x + 0.47 * x, to.z + 0.47 * z) - 0.05 * size);
      if (rock >= to.y - 0.04 * size) continue;
      // Nor into one that stands beside it.
      const room = this.besides(bird, to.x, to.z, heading, 0);
      if (room >= ELBOW_ROOM) return heading;
      if (room <= most) continue;
      most = room;
      clear = heading;
    }
    return clear;
  }

  private land(world: FaunaWorld, bird: Bird): void {
    const { cfg } = bird.flock;
    const { foliage } = world;
    bird.state = 'perch';
    bird.age = bird.landed = bird.tailRise = 0;
    bird.tailSwing = SMALL[bird.kind] ? 0.3 : 0.55;
    bird.tailClock = 0;
    if (bird.kind === 'bulbul') bird.crestUp = 0.9;
    this.kickTwig(world, bird, 1, 1);
    this.shakeSnow(world, bird, WINTER.shake.land);
    if (Math.random() < cfg.landingPetals) {
      foliage.knockPetal(bird.cluster);
      if (bird.kind === 'bulbul' && Math.random() < 0.35) foliage.knockPetal(bird.cluster);
    }
    foliage.woodAt(bird.cluster, bird.along, bird.lastFoot);
    if (bird.mate) return this.rest(bird, bird.mate.until - bird.mate.age);
    bird.hang = Math.random() < cfg.hangChance ? randomIn(cfg.hang) * (Math.random() < 0.5 ? -1 : 1) : 0;
    bird.flowers = Math.round(randomIn(cfg.flowers));
    // As it came in, whatever its neighbours have done since: no turn in the moment it lands.
    const { yawGoal } = bird;
    this.lookAbout(bird);
    bird.yawGoal = yawGoal;
    if (bird.morsel > 0) bird.until = Math.max(bird.until, SWALLOW_TIME);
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
    const near = Math.abs(turnBetween(bird.yaw, across)) < Math.PI / 2 ? across : across + Math.PI;
    const { x, z } = bird.state === 'fly' ? bird.to : bird.pos;
    // The other way round, or slantwise, if a neighbour's head or tail is there.
    let best = near;
    let most = -1;
    for (const off of SLANTS) {
      const room = this.roomToTurn(bird, x, z, near + off, 0);
      if (room <= most) continue;
      most = room;
      best = near + off;
      if (room >= ELBOW_ROOM) break;
    }
    return best;
  }

  /** `besides()`, also on the way there: turning on its feet it must not sweep over a neighbour either. */
  private roomToTurn(bird: Bird, x: number, z: number, yaw: number, lean: number): number {
    let room = this.besides(bird, x, z, yaw, lean);
    if (bird.state !== 'perch') return room;
    const by = turnBetween(bird.yaw, yaw);
    const steps = Math.floor(Math.abs(by) / 0.55);
    for (let i = 1; i <= steps && room >= ELBOW_ROOM; i++) room = Math.min(room, this.besides(bird, x, z, bird.yaw + (by * i) / (steps + 1), 0));
    return room;
  }

  /** How near it comes to its neighbours as it stands at (x, z) facing `yaw`, bill to tail, `lean` farther forward (× their mean length). */
  private besides(bird: Bird, x: number, z: number, yaw: number, lean: number): number {
    const sin = Math.sin(yaw) * bird.size;
    const cos = Math.cos(yaw) * bird.size;
    let least = Infinity;
    for (const other of this.birds) {
      if (other === bird || other === bird.mate || other.state === 'away' || other.leaving || !other.spot !== !bird.spot) continue;
      if (other.state === 'fly' && (other.leg < other.legs || other.errand)) continue;
      const at = other.state === 'fly' ? other.to : other.pos;
      const mean = 0.5 * (bird.size + other.size);
      if (Math.hypot(at.x - x, at.z - z) > 1.6 * mean) continue;
      const otherSin = Math.sin(other.yawGoal);
      const otherCos = Math.cos(other.yawGoal);
      for (let i = 0; i < 5; i++) {
        const along = lerp(TAIL_END[bird.kind], BILL_END[bird.kind] + lean, i / 4);
        const dx = x + sin * along - at.x;
        const dz = z + cos * along - at.z;
        const t = clamp(dx * otherSin + dz * otherCos, TAIL_END[other.kind] * other.size, BILL_END[other.kind] * other.size);
        least = Math.min(least, Math.hypot(dx - otherSin * t, dz - otherCos * t) / mean);
      }
    }
    return least;
  }

  private sit(dt: number, world: FaunaWorld, bird: Bird): void {
    const { foliage } = world;
    if (bird.delay >= 0 && (bird.delay -= dt) <= 0) {
      bird.delay = -1;
      if (!bird.flock.here || !this.atHome) return this.flyAway(world, bird);
      if (this.setOff(world, bird, 0.9)) return;
      return this.flyAway(world, bird);
    }
    if (!this.atHome) {
      // Its bough is gone: up and away from where it was.
      bird.delay = Math.min(bird.delay < 0 ? 0.03 : bird.delay, 0.03);
      return;
    }
    // Not while it is startled or about to leave with the others.
    if (bird.delay < 0 && bird.flock.here) {
      if ((bird.fancy || bird.wish) && (bird.thirst -= dt) <= 0) {
        if (bird.fancy) this.goToPour(world, bird);
        else this.goDown(world, bird);
        if ((bird.state as State) !== 'perch') return;
      }
    }
    if (bird.age > bird.until) this.next(world, bird);
    if (bird.state !== 'perch') return;
    if (bird.spot) return this.stayAtWater(dt, world, bird, bird.spot);

    const pace = bird.mate && bird.act === 'rest' ? this.shuffle(dt, world, bird) : 0;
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
    // To turn round it first stands up straight.
    const upright = bird.act === 'rest' || this.isTurning(bird);
    this.bank(bird, this.backUp(world.bounds, bird, upright ? 0 : bird.hang), 17, dt);

    if (bird.act === 'sip') this.drink(dt, world, bird);
    else if (bird.act === 'watch') this.watch(dt, bird);
    else this.lookRound(dt, bird);
    const spinning = bird.spin >= 0;
    const hop = this.turnOnFeet(dt, bird);
    // The twig feels it come down again.
    if (spinning && bird.spin < 0) this.kickTwig(world, bird, 0, 0.3);

    // Its feet hold the twig, the body stands or hangs off it.
    U.set(-Math.sin(bird.roll) * Math.cos(bird.yaw), Math.cos(bird.roll), Math.sin(bird.roll) * Math.sin(bird.yaw));
    N.copy(P).addScaledVector(U, height + (hop * TURN_HOP.height + pace * SHUFFLE.height) * size);
    N.x += Math.sin(bird.yaw) * bird.lean * size;
    N.z += Math.cos(bird.yaw) * bird.lean * size;
    // The last bit of the flight, then with the twig.
    bird.pos.lerp(N, 1 - Math.exp(-dt * lerp(18, 60, bird.landed = Math.min(1, bird.landed + dt / 0.3))));
    bird.vel.set(0, 0, 0);
    this.hold(dt, bird, hop * TURN_HOP.wings + bird.unrest * (0.35 + 0.3 * wander(world.time * 6, bird.lane + 4)));
  }

  /** Close up to its mate in small steps along the twig, and as far off again before they part. How high it is in its step, 0..1. */
  private shuffle(dt: number, { foliage }: FaunaWorld, bird: Bird): number {
    if (bird.step < 0) {
      const left = (bird.until - bird.age > SHUFFLE.ahead ? bird.nestleAt : bird.partAt) - bird.along;
      if (Math.abs(left) < 0.02 * bird.size || bird.landed < 1 || bird.furl < 1 || this.isTurning(bird)) return 0;
      bird.step = 0;
      bird.stepFrom = bird.along;
      bird.stepTo = bird.along + clamp(left, -SHUFFLE.reach * bird.size, SHUFFLE.reach * bird.size);
    }
    bird.step += dt;
    const s = Math.min(1, bird.step / SHUFFLE.time);
    foliage.woodAt(bird.cluster, bird.along, P);
    bird.along = lerp(bird.stepFrom, bird.stepTo, smoothstep(s, 0, 1));
    foliage.woodAt(bird.cluster, bird.along, Q).sub(P);
    // Its own doing: the twig under it has not moved.
    bird.pos.add(Q);
    bird.lastFoot.add(Q);
    if (bird.step >= SHUFFLE.time + SHUFFLE.pause) bird.step = -1;
    return 4 * s * (1 - s);
  }

  /** Tail, wings, legs and feathers of a bird on its feet; `flutter`: how far the wings are open. */
  private hold(dt: number, bird: Bird, flutter: number): void {
    const { kind } = bird;
    bird.tailClock += dt;
    bird.tailSwing *= Math.exp(-dt * 3.6);
    if (bird.tailSwing < 0.04 && Math.random() < dt * TAIL_FLICKS[kind]) {
      bird.tailSwing = 0.3;
      bird.tailClock = 0;
    }
    const swing = bird.tailSwing * Math.sin(bird.tailClock * (kind === 'jobitaki' ? 36 : SMALL[kind] ? 20 : 13));
    bird.tailPitch = approach(bird.tailPitch, swing - 0.08 - 0.25 * bird.unrest + bird.tailRise, 26, dt);
    bird.tailFan = approach(bird.tailFan, 0.1 + 0.4 * bird.unrest + Math.abs(swing) * 0.5, 9, dt);
    if (bird.furl < WINGS_SHUT) {
      // Just down: the last beats die away as the wings close.
      bird.furl = approach(bird.furl, 1, 15, dt);
      bird.vigour = approach(bird.vigour, 0, 8, dt);
      bird.flare = approach(bird.flare, 0, 9, dt);
      const pace = bird.flock.cfg.beat * 0.85 * Math.PI * 2;
      bird.phase = (bird.phase + dt * pace) % (Math.PI * 2);
      bird.swing = pace * CFG.stroke.exposure;
      beatWings(bird, bird);
    } else {
      bird.furl = 1;
      bird.swing = 0;
      bird.fold = approach(bird.fold, 1 - clamp(flutter, 0, 0.55), 18, dt);
      bird.lift = approach(bird.lift, 0.35, 12, dt);
      bird.twist = approach(bird.twist, 0, 12, dt);
      bird.wrist = approach(bird.wrist, 0, 12, dt);
    }
    bird.stand = approach(bird.stand, 1, 22, dt);
    bird.seated = approach(bird.seated, 1, 9, dt);
    this.raiseCrest(bird, 0.22, 1.1, dt);
    bird.fluff = approach(bird.fluff, PUFFED[kind][bird.act === 'rest' ? 1 : 0], 2.5, dt);
  }

  /** Turns its heading; a bird on its feet does so only for small turns. */
  private turnTo(bird: Bird, rate: number, dt: number): void {
    const { turning } = bird;
    turning.at = bird.yaw;
    let by = turnBetween(bird.yaw, bird.yawGoal);
    // Nearly right round, it stays with the way it has begun to turn.
    if (Math.abs(by) > 2 && by * turning.speed < 0 && Math.abs(turning.speed) > 1) by -= Math.sign(by) * Math.PI * 2;
    bird.yaw = glide(turning, bird.yaw + by, rate, dt);
  }

  private nod(bird: Bird, goal: number, rate: number, dt: number): void {
    bird.nodding.at = bird.pitch;
    // On a steep stone it stands along the slope, its tail clear of the rock behind it.
    bird.pitch = glide(bird.nodding, goal - 0.32 * smoothstep(bird.tailRise, 0.35, 0.95), rate, dt);
  }

  private bank(bird: Bird, goal: number, rate: number, dt: number): void {
    bird.banking.at = bird.roll;
    bird.roll = glide(bird.banking, goal, rate, dt);
  }

  /**
   * `roll`, or as near to it as a sitting bird may come: the viewer looks down on it, and must see its
   * back, not its belly, whichever way it faces and wherever in the view it sits. Upright it always may.
   */
  private backUp({ cameraY, cameraZ }: PondBounds, { pos, yaw, pitch, kind }: Bird, roll: number): number {
    // Seen along its body: so far over, its back squarely faces the viewer.
    const square = Math.atan2(pos.x * Math.cos(yaw) + (cameraZ - pos.z) * Math.sin(yaw), cameraY - pos.y);
    let most = CFG.backToViewer[kind];
    if (kind === 'enaga' || kind === 'kawasemi' || kind === 'jobitaki') {
      const ahead = Math.atan2((cameraZ - pos.z) * Math.cos(yaw) - pos.x * Math.sin(yaw), cameraY - pos.y);
      most *= 1 - smoothstep(Math.abs(ahead + pitch), CFG.tippedToViewer[0], CFG.tippedToViewer[1]);
    }
    return clamp(roll, Math.min(0, square - most), Math.max(0, square + most));
  }

  private leanOut(bird: Bird, goal: number, rate: number, dt: number): void {
    bird.leaning.at = bird.lean;
    bird.lean = glide(bird.leaning, goal, rate, dt);
  }

  /** The crown feathers go up quickly and come down at `rate`. */
  private raiseCrest(bird: Bird, rest: number, rate: number, dt: number): void {
    bird.crestUp = Math.max(0, bird.crestUp - dt * 0.8);
    const goal = Math.max(rest, bird.crestUp);
    bird.crest = approach(bird.crest, goal, goal > bird.crest ? 14 : rate, dt);
  }

  /** Feet that hold on cannot turn far: more than a little it turns with a hop, wings half open. Returns how high it is (0..1). */
  private turnOnFeet(dt: number, bird: Bird): number {
    if (bird.spin < 0) {
      const off = turnBetween(bird.yaw, bird.yawGoal);
      if (Math.abs(off) < TURN_HOP.from) {
        this.turnTo(bird, 16, dt);
        return 0;
      }
      if (bird.landed < JUST_DOWN) {
        // First it comes to rest on its feet.
        bird.turning.speed *= Math.exp(-dt * 22);
        bird.yaw += bird.turning.speed * dt;
        return 0;
      }
      this.spinRound(bird, off, 0);
    }
    bird.spin += dt;
    const s = Math.min(1, bird.spin / bird.spinTime);
    bird.yaw = bird.spinFrom + bird.spinBy * smoothstep(s, 0, 1);
    bird.turning.speed = 0;
    if (s === 1) bird.spin = -1;
    return 4 * s * (1 - s);
  }

  /** Starts to turn by `off` in one hop, or as far as one hop goes; it takes `time`, if given. */
  private spinRound(bird: Bird, off: number, time: number): void {
    bird.spin = 0;
    bird.spinFrom = bird.yaw;
    bird.spinBy = clamp(off, -TURN_HOP.most, TURN_HOP.most);
    bird.spinTime = time || (TURN_HOP.time[bird.kind] * (0.75 + 0.25 * Math.abs(bird.spinBy)));
  }

  /** It has still to turn before it can reach what is ahead. */
  private isTurning(bird: Bird): boolean {
    return bird.spin >= 0 || Math.abs(turnBetween(bird.yaw, bird.yawGoal)) > TURN_HOP.from;
  }

  /** The next thing: a flower, a look round, or on to another twig. */
  private next(world: FaunaWorld, bird: Bird): void {
    if (!bird.flock.here) return this.flyAway(world, bird);
    if (bird.spot) return this.nextAtWater(world, bird, bird.spot);
    if (bird.kind === 'kawasemi') return this.keepWatch(world, bird);
    if (bird.kind === 'jobitaki') {
      // Alone on its twig it only looks about, bowing and shivering its tail, and moves on.
      if (bird.wish || bird.flowers-- > 0 || !this.setOff(world, bird)) this.lookAbout(bird);
      return;
    }
    if (bird.act === 'watch') return this.pounce(world, bird) ? undefined : this.lookAbout(bird);
    if (bird.act === 'look' && this.spy(world, bird)) return;
    if (bird.act === 'look' && bird.flowers > 0 && this.findFlower(world, bird)) {
      bird.flowers--;
      bird.act = 'sip';
      bird.sipped = false;
      bird.age = 0;
      bird.until = 0.22 + randomIn(bird.flock.cfg.sipTime);
      return;
    }
    if (bird.wish || (bird.act === 'sip' && bird.flowers > 0)) return this.lookAbout(bird);
    const cosy = CFG.huddleChance[bird.kind];
    if (cosy > 0 && bird.act !== 'rest' && Math.random() < cosy && (this.joinPair(world, bird) || this.huddle(world, bird))) return;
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
    bird.step = -1;
    bird.tends = false;
    bird.act = 'rest';
    bird.age = 0;
    bird.until = seconds;
    bird.hang = 0;
    bird.glance = 0;
    bird.flowers = 0;
  }

  /** Enaga-dango: a third one squeezes in beside a pair near by that has just settled down. */
  private joinPair(world: FaunaWorld, bird: Bird): boolean {
    if (bird.kind !== 'enaga') return false;
    for (const host of bird.flock.birds) {
      const { mate } = host;
      // Only the one that stayed where it sat has a free side to land on.
      if (host === bird || !mate || mate.mate !== host || host.flanked || host.state !== 'perch' || mate.state !== 'perch') continue;
      if (host.act !== 'rest' || host.partAt !== host.nestleAt || mate.partAt === mate.nestleAt || host.until - host.age < TIME_TO_JOIN) continue;
      if (host.pos.distanceTo(bird.pos) > 2 * this.scale) continue;
      const free = mate.nestleAt > host.along ? -1 : 1;
      if (!this.nestle(world, host, bird, free, host.until - host.age)) continue;
      host.flanked = true;
      return true;
    }
    return false;
  }

  /** Mejiro-oshi: calls the nearest one of its flock to its side. */
  private huddle(world: FaunaWorld, bird: Bird): boolean {
    let mate: Bird | null = null;
    let nearest = 1.5 * this.scale;
    for (const other of bird.flock.birds) {
      if (other === bird || other.state !== 'perch' || other.mate || other.delay >= 0) continue;
      // Nor one that is about to go down to the water, or already there.
      if (other.wish || other.spot || other.fancy) continue;
      const dist = other.pos.distanceTo(bird.pos);
      if (dist < nearest) {
        nearest = dist;
        mate = other;
      }
    }
    if (!mate) return false;
    // It comes down on the side it comes from, if the twig is long enough there.
    world.foliage.woodAt(bird.cluster, bird.along, P, U);
    const near = (mate.pos.x - P.x) * U.x + (mate.pos.z - P.z) * U.z < 0 ? -1 : 1;
    return this.nestle(world, bird, mate, near, 0) || this.nestle(world, bird, mate, -near, 0);
  }

  /** `mate` flies to `bird` and lands on that `side` of it along the twig, to rest there as long as it does (`seconds`; 0: they agree on a time). */
  private nestle(world: FaunaWorld, bird: Bird, mate: Bird, side: number, seconds: number): boolean {
    const gap = CFG.huddleGap[bird.kind] * 0.5 * (bird.size + mate.size);
    // There must be room on the twig to come down beside it with open wings, and the twig must be fairly level.
    const { foliage } = world;
    const [closest, roomy] = CFG.huddleLanding;
    const { cluster, along } = mate;
    const clear = foliage.footing(bird.cluster, bird.along + side * roomy * mate.size, 0.88);
    const room = (side * (clear - bird.along)) / mate.size;
    foliage.woodAt(bird.cluster, bird.along, P);
    foliage.woodAt(bird.cluster, clear, Q);
    if (room < closest || Math.abs(P.y - Q.y) > 0.5 * P.distanceTo(Q) || this.roomAt(Q, mate, bird) < CFG.seatRoom.least) return false;
    mate.cluster = bird.cluster;
    mate.along = clear;
    this.seatOf(world, mate, mate.to);
    mate.legs = 0;
    const crossed = this.layWay(world, mate, 1);
    mate.cluster = cluster;
    mate.along = along;
    if (crossed > ROUND_ITS_MATE) {
      this.seatOf(world, mate, Q);
      return false;
    }
    const joins = seconds > 0;
    if (!joins) seconds = randomIn(CFG.huddleTime[bird.kind]);
    this.leavePerch(world, mate);
    mate.cluster = bird.cluster;
    mate.along = mate.partAt = clear;
    if (!joins) {
      bird.nestleAt = bird.partAt = bird.along;
      this.rest(bird, seconds);
      bird.yawGoal = this.facing(bird);
    }
    // Side by side however they sit across the twig, and however it bends there.
    let apart = gap;
    foliage.woodAt(bird.cluster, bird.along, P);
    for (let j = 0; j < 2; j++) {
      foliage.woodAt(bird.cluster, bird.along + side * apart, Q).sub(P);
      const beside = Math.abs(Q.x * Math.cos(bird.yawGoal) - Q.z * Math.sin(bird.yawGoal));
      apart = clamp((apart * gap) / Math.max(beside, 0.3 * gap), gap, 1.7 * gap);
    }
    mate.nestleAt = bird.along + side * Math.min(apart, room * mate.size);
    this.takeWing(mate);
    mate.mate = bird;
    mate.tight = 1 - smoothstep(room, closest, roomy);
    if (!joins) bird.mate = mate;
    return true;
  }

  /** A flower of its cluster that its bill can reach from here: written to the bird. */
  private findFlower(world: FaunaWorld, bird: Bird): boolean {
    const { foliage } = world;
    const { size, kind } = bird;
    foliage.woodAt(bird.cluster, bird.along, P);
    P.y += standHeight(kind) * size * Math.cos(this.backUp(world.bounds, bird, bird.hang));
    const want = billReach(kind) * size;
    let best = Infinity;
    for (let i = 0; i < 9; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.36 * Math.sqrt(Math.random());
      foliage.flowerAt(bird.cluster, Math.cos(a) * r, Math.sin(a) * r, Q);
      const off = Math.abs(Q.distanceTo(P) - want);
      if (off > want * 0.55) continue;
      // Rather one in front of it than one behind.
      const turn = Math.abs(turnBetween(bird.yaw, Math.atan2(Q.x - P.x, Q.z - P.z)));
      const cost = off + turn * 0.1 * size;
      if (cost >= best) continue;
      // Nor one it could reach only through a neighbour.
      const lean = clamp(Q.distanceTo(P) / size - billReach(kind), 0, leanReach(kind)) + SIP_REACH;
      if (this.roomToTurn(bird, P.x, P.z, Math.atan2(Q.x - P.x, Q.z - P.z), lean) < ELBOW_ROOM) continue;
      best = cost;
      bird.flowerX = Math.cos(a) * r;
      bird.flowerZ = Math.sin(a) * r;
    }
    return best < Infinity;
  }

  /** Turns to its flower, puts its bill in and drinks in small dips. */
  private drink(dt: number, world: FaunaWorld, bird: Bird): void {
    const { size, kind, pos } = bird;
    world.foliage.flowerAt(bird.cluster, bird.flowerX, bird.flowerZ, F);
    D.subVectors(F, pos);
    const flat = Math.hypot(D.x, D.z);
    bird.yawGoal = Math.atan2(D.x, D.z);
    if (this.isTurning(bird)) bird.age = Math.min(bird.age, 0.1);
    const down = Math.atan2(D.y, Math.max(flat, 0.02));
    // An Enaga bows less and stretches its neck more: tail up, it would show its white underside.
    this.nod(bird, clamp(down * 0.7, kind === 'enaga' ? -0.28 : -0.7, 0.35), 17, dt);
    this.leanOut(bird, clamp(D.length() / size - billReach(kind) + 0.02, -leanReach(kind), leanReach(kind)), 17, dt);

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
    const { sipPetals } = bird.flock.cfg;
    this.kickTwig(world, bird, 0.12, 0.12);
    this.shakeSnow(world, bird, WINTER.shake.pick);
    if (world.foliage.inBloom) bird.pollen = Math.min(1, bird.pollen + (1 - bird.pollen) * 0.22);
    if (Math.random() < sipPetals) world.foliage.knockPetal(bird.cluster);
  }

  // ----------------------------------------------------------------------------------------------
  // After insects
  // ----------------------------------------------------------------------------------------------

  /** A bulbul has seen a mayfly dance over the pond, and fixes its eyes on it. */
  private spy(world: FaunaWorld, bird: Bird): boolean {
    const { flock, pos } = bird;
    if (bird.kind !== 'bulbul' || flock.hunt > 0 || bird.wish || bird.mate) return false;
    if (flock.birds.some((other) => other.prey >= 0)) return false;
    const prey = this.mayflies.pick(world.bounds, pos.x, pos.z, 1.3 * this.scale, CFG.hunt.reach * this.scale);
    let clear = prey >= 0;
    if (clear && !bird.low) {
      this.mayflies.at(prey, F);
      bird.legs = 0;
      clear = this.wayOut(world, bird) < CLEAR_RUN;
      bird.legs = 0;
    }
    if (!clear) {
      flock.hunt = 0.5 + Math.random();
      return false;
    }
    bird.prey = prey;
    bird.act = 'watch';
    bird.age = 0;
    bird.until = randomIn(CFG.hunt.watch);
    bird.hang = 0;
    return true;
  }

  /** Off after it; false if it is gone, or there is no twig to come back to. */
  private pounce(world: FaunaWorld, bird: Bird): boolean {
    const { prey, flock } = bird;
    this.forget(bird);
    if (prey < 0 || !this.mayflies.isOut(prey) || !this.setOff(world, bird, 0, prey)) return false;
    // It may have found no good way home, and only moved to another twig.
    flock.hunt = bird.prey >= 0 ? randomIn(CFG.hunt.again) : 0.5 + Math.random();
    return true;
  }

  private forget(bird: Bird): void {
    bird.prey = -1;
    bird.strike = NO_STRIKE;
    // Nothing left to watch.
    if (bird.act === 'watch') bird.act = 'look';
  }

  /** Turns to its prey, follows it with its eyes and crouches to leap. */
  private watch(dt: number, bird: Bird): void {
    const { kind, until } = bird;
    if (!this.mayflies.isOut(bird.prey)) bird.age = Math.max(bird.age, until);
    this.mayflies.at(bird.prey, F);
    bird.yawGoal = Math.atan2(F.x - bird.pos.x, F.z - bird.pos.z);
    if (this.isTurning(bird)) bird.age = Math.min(bird.age, 0.1);
    const crouch = smoothstep(bird.age, until - 0.3, until);
    this.nod(bird, lerp(POSTURE[kind] * 0.7, -0.12, crouch), 16, dt);
    this.leanOut(bird, 0.5 * leanReach(kind) * crouch, 16, dt);
    this.aim(bird, F);
    bird.gazeYaw = approach(bird.gazeYaw, clamp(AIM.yaw, -1.1, 1.1), 14, dt);
    bird.gazePitch = approach(bird.gazePitch, AIM.pitch, 14, dt);
    bird.gazeRoll = approach(bird.gazeRoll, 0.3 * wander(bird.age * 1.6, bird.lane + 6), 10, dt);
    bird.reach = approach(bird.reach, 0.35 + 0.4 * crouch, 9, dt);
    bird.crestUp = Math.max(bird.crestUp, 0.55);
  }

  /**
   * From where it sits out over the pond to a mayfly, round in a curve or a loop and back up beside
   * the boughs, to the seat in `bird.to`: of all ways it tries, the one with the gentlest turns.
   * False if there is no good one.
   */
  private planCatch(world: FaunaWorld, bird: Bird, prey: number): boolean {
    const { bounds } = world;
    const { pos, route } = bird;
    const k = this.scale;
    this.mayflies.at(prey, F);
    if (!bird.low) this.wayOut(world, bird);
    bird.prey = prey;
    bird.strike = bird.legs++;
    const before = bird.strike > 0 ? route[bird.strike - 1] : pos;
    const straight = Math.atan2(F.x - before.x, F.z - before.z);
    const there = (F.z - pondFrustumCenterZAtY(bounds, F.y)) / pondViewScaleAtY(bounds, F.y);
    route[bird.strike].copy(F);
    let best = Infinity;
    let side = 1;
    let home = there;
    let points = 1;
    let reach = 0.85;
    for (let i = 0; i < 56; i++) {
      const turn = i % 2 === 0 ? 1 : -1;
      const seenZ = there + ((i >> 3) - 3) * 0.7 * k;
      const round = 1 + ((i >> 1) % 2);
      const wide = (i >> 2) % 2 === 0 ? 0.85 : 1.25;
      this.layWayHome(world, bird, straight, turn, seenZ, round, wide);
      const cost = this.sharpestTurn(world, bird, best);
      if (cost >= best) continue;
      best = cost;
      side = turn;
      home = seenZ;
      points = round;
      reach = wide;
    }
    if (best > SHARPEST) {
      this.forget(bird);
      bird.legs = 0;
      return false;
    }
    this.layWayHome(world, bird, straight, side, home, points, reach);
    this.track(bird);
    return true;
  }

  /** From its prey (in `F`) round to one side (`turn` ±1) over one or two points, `wide` apart, and up beside the boughs at `seenZ`. */
  private layWayHome(world: FaunaWorld, bird: Bird, straight: number, turn: number, seenZ: number, points: number, wide: number): void {
    const { bounds } = world;
    const { route, size } = bird;
    const k = this.scale;
    bird.legs = bird.strike + 1;
    SPOT.x = F.x;
    SPOT.z = F.z;
    for (let j = 0; j < points; j++) {
      const yaw = straight + turn * (points === 1 ? 1.25 : 0.75 + j * 1.25);
      SPOT.x += Math.sin(yaw) * wide * k;
      SPOT.z += Math.cos(yaw) * wide * k;
      bringInside(bounds, SPOT, 0.5 * size);
      const point = route[bird.legs++].set(SPOT.x, F.y + (0.4 + j * 0.5) * k, SPOT.z);
      this.keepClear(world, point, size);
      SPOT.x = point.x;
      SPOT.z = point.z;
    }
    this.passBoughs(world, bird, WATER.passUp, seenZ);
    bird.strikeYaw = straight + turn * 0.3;
  }

  /**
   * How fast it would have to turn on its way home from its prey (rad/s), and more if it had to climb
   * on the spot or the fountain is in the way. Stops counting at `enough`: such a way is no use.
   */
  private sharpestTurn({ fountain }: FaunaWorld, bird: Bird, enough = Infinity): number {
    const { route, strike, legs, strikeYaw, size, to } = bird;
    const { travelSpeed, flight } = bird.flock.cfg;
    const pace = travelSpeed * this.scale;
    const thrust = 2 * flight.thrust * this.scale;
    const grip = flight.grip * this.scale;
    let from = pace * CFG.hunt.snatch;
    let peak = 0;
    let penalty = 0;
    D.set(Math.sin(strikeYaw), STRIKE_CLIMB, Math.cos(strikeYaw)).setLength(pace * CFG.hunt.snatch);
    for (let i = strike; i < legs; i++) {
      const a = route[i];
      const b = i + 1 < legs ? route[i + 1] : to;
      const wayX = b.x - a.x;
      const wayZ = b.z - a.z;
      const dist = Math.max(a.distanceTo(b), 1e-3);
      const T = dist / pace;
      penalty += 4 * clamp(Math.abs(b.y - a.y) / Math.max(Math.hypot(wayX, wayZ), 0.01) - 1.3, 0, 4);
      if (i + 1 < legs) passing(a, b, i + 2 < legs ? route[i + 2] : to, pace * 0.9, SKIMMING * this.scale, U);
      else U.subVectors(b, a).multiplyScalar((STRAIGHT_IN * pace) / dist);
      for (let j = 0; j <= 8; j++) {
        // Velocity and acceleration on the curve it will fly (`wayAt`), seen from above.
        const s = j / 8;
        const v0 = (6 * s - 6 * s * s) / T;
        const v1 = 3 * s * s - 4 * s + 1;
        const v2 = 3 * s * s - 2 * s;
        const a0 = (6 - 12 * s) / (T * T);
        const a1 = (6 * s - 4) / T;
        const a2 = (6 * s - 2) / T;
        const vx = wayX * v0 + D.x * v1 + U.x * v2;
        const vz = wayZ * v0 + D.z * v1 + U.z * v2;
        const ax = wayX * a0 + D.x * a1 + U.x * a2;
        const az = wayZ * a0 + D.z * a1 + U.z * a2;
        // How much it turns there on its way, and how fast it flies then (`timeWay()`).
        const flat = vx * vx + vz * vz + 0.04 * pace * pace;
        const bends = Math.abs(vx * az - vz * ax) / (flat * Math.sqrt(flat));
        peak = Math.max(peak, bends * Math.min(pace, Math.sqrt(from * from + thrust * s * dist), Math.sqrt(grip / Math.max(bends, 0.01))));
        const share = 3 * s * s - 2 * s * s * s;
        if (fountain && lerp(a.y, b.y, share) <= OBSTACLES_BELOW + 0.3) {
          const p1 = (s - 2 * s * s + s * s * s) * T;
          const p2 = (s * s * s - s * s) * T;
          penalty += (12 * pourLack(fountain, a.x + wayX * share + D.x * p1 + U.x * p2, a.z + wayZ * share + D.z * p1 + U.z * p2, size)) / size;
        }
        if (peak + penalty >= enough) return peak + penalty;
      }
      from = Math.min(pace, Math.sqrt(from * from + thrust * dist));
      D.copy(U);
    }
    return peak + penalty;
  }

  /**
   * From its twig past the edge of the boughs towards the prey in `F`: adds that point to its way, and
   * says how bad the way is (how sharp its bend, and how steep the plunge from there).
   */
  private wayOut(world: FaunaWorld, bird: Bird): number {
    const { bounds } = world;
    const { pos, route, legs } = bird;
    const k = this.scale;
    const there = (F.z - pondFrustumCenterZAtY(bounds, F.y)) / pondViewScaleAtY(bounds, F.y);
    const gate = route[legs];
    let best = Infinity;
    let out = there;
    for (let i = -4; i <= 5; i++) {
      const z = i === 5 ? out : there + i * 0.4 * k;
      this.passBoughs(world, bird, WATER.passDown, z);
      bird.legs = legs;
      const run = Math.hypot(F.x - gate.x, F.z - gate.z) / k;
      const cost = bend(pos, gate, F) * k + 2.5 * Math.max(0, 1.15 - run);
      if (cost >= best) continue;
      best = cost;
      out = z;
    }
    bird.legs++;
    return best;
  }

  /** Where its body has to be for its bill to meet its prey: as it will hold itself there, and in the end as it does. */
  private track(bird: Bird): void {
    const { strike, strikeYaw, size, kind } = bird;
    this.mayflies.at(bird.prey, F);
    const reach = billReach(kind) * size;
    const flat = reach * Math.cos(STRIKE_PITCH);
    const at = bird.route[strike];
    at.set(F.x - Math.sin(strikeYaw) * flat, F.y - Math.sin(STRIKE_PITCH) * reach, F.z - Math.cos(strikeYaw) * flat);
    if (bird.state !== 'fly' || bird.leg !== strike) return;
    this.billOf(bird, N);
    N.subVectors(F, N.sub(bird.pos)).sub(at).clampLength(0, 0.16 * size);
    bird.to.copy(at.addScaledVector(N, smoothstep(bird.age / bird.until, 0.5, 0.9)));
  }

  /** The mayfly in its bill goes where it goes, and is gone with the first toss of its head. */
  private carry(bird: Bird): void {
    const gone = 1 - smoothstep(bird.morsel, 0.62, 0.86);
    if (gone >= 1) return this.swallow(bird);
    // Crosswise at the tip, and up along the bill as it is swallowed.
    this.billOf(bird, F, 1 - gone * 0.5);
    this.mayflies.carry(bird.holds, F, bird.yaw + bird.gazeYaw + 1.25, 1 - gone, !bird.low && bird.pos.y > WATER.passUp);
  }

  private swallow(bird: Bird): void {
    if (bird.holds >= 0) this.mayflies.letGo(bird.holds);
    bird.holds = -1;
  }

  /** Where the tip of its bill is (`share` < 1: farther back along its head). */
  private billOf(bird: Bird, out: THREE.Vector3, share = 1): THREE.Vector3 {
    const { kind, size, pitch, reach } = bird;
    // As `poseBird()` holds the neck and the head on it.
    HEAD_POSE.set(pitch - bird.gazePitch, bird.gazeYaw, bird.gazeRoll);
    TURN.setFromEuler(HEAD_POSE);
    HALF.identity().slerp(TURN, 0.5);
    out.set(0, 0, reach * NECK_STRETCH).applyQuaternion(HALF);
    const [x, y, z] = neckBase(kind);
    U.set(0, 0, headLength(kind) * share).applyQuaternion(TURN);
    out.add(U);
    out.x += x;
    out.y += y;
    out.z += z;
    POSE.set(-pitch, bird.yaw, bird.roll);
    return out.applyQuaternion(TURN.setFromEuler(POSE)).multiplyScalar(size).add(bird.pos);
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
    if (bird.morsel > 0) {
      // It tosses its head up twice to get the insect down.
      bird.morsel = Math.max(0, bird.morsel - dt / SWALLOW_TIME);
      const toss = Math.sin(Math.PI * 2 * bird.morsel);
      bird.glance = 0.1;
      bird.glanceYaw = bird.glanceRoll = 0;
      bird.glancePitch = 0.8 * toss * toss;
    }
    if (bird.glance <= 0) {
      const dice = Math.random();
      const mateSide = this.sideOfMate(bird);
      bird.tends = false;
      if (act === 'rest' && dice < 0.4) {
        // Over its shoulder into the feathers of its back; pressed against its mate, over the free one.
        bird.glanceYaw = (mateSide !== 0 ? -mateSide : Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 0.8);
        // Between two others it only tucks its bill in a little.
        if (bird.flanked) bird.glanceYaw *= 0.2;
        bird.glancePitch = -0.45;
        bird.glanceRoll = 0;
        bird.glance = 0.9 + Math.random() * 1.6;
      } else if (bird.mate && mateSide !== 0 && dice < 0.75 && !bird.mate.tends && Math.abs(bird.mate.gazeYaw) < 0.6) {
        // It preens its mate's cheek, which that one holds out to it.
        bird.tends = true;
        bird.glance = bird.mate.glance = 0.9 + Math.random() * 1.6;
        bird.mate.glanceYaw = 0.25 * mateSide;
        bird.mate.glancePitch = 0.1;
        bird.mate.glanceRoll = 0.35 * mateSide;
      } else {
        bird.glanceYaw = (Math.random() * 2 - 1) * 1.15;
        // Not into its mate's face.
        if (bird.glanceYaw * mateSide > 0) bird.glanceYaw *= 0.3;
        bird.glancePitch = Math.random() * 0.5 - 0.15;
        bird.glanceRoll = (Math.random() * 2 - 1) * 0.6;
        bird.glance = act === 'rest' ? 0.5 + Math.random() * 1.8 : 0.14 + Math.random() * (SMALL[kind] ? 0.4 : 0.7);
        if (kind === 'kawasemi') {
          // It watches the water below, long and still.
          bird.glancePitch -= 0.35;
          bird.glance += 0.5;
        }
      }
    }
    if (bird.tends) this.tendMate(bird);
    const preening = bird.tends || Math.abs(bird.glanceYaw) > 1.4;
    const nibble = preening ? 0.1 * Math.sin(bird.age * 24) : 0;
    // The kingfisher bobs its head as it flicks its tail.
    const bob = kind === 'kawasemi' && act !== 'rest' ? Math.min(1, Math.abs(bird.tailSwing * Math.sin(bird.tailClock * 9)) * 3) : 0;
    bird.gazeYaw = approach(bird.gazeYaw, bird.glanceYaw, 20, dt);
    bird.gazePitch = approach(bird.gazePitch, bird.glancePitch + nibble, 20, dt);
    // Hanging, it keeps its head level.
    bird.gazeRoll = approach(bird.gazeRoll, bird.glanceRoll - clamp(bird.roll * 0.6, -0.9, 0.9), 20, dt);
    bird.reach = approach(bird.reach, bird.tends ? AIM.reach : act === 'rest' ? -0.75 : -0.1 + 0.35 * Math.abs(bird.glancePitch) + bob, bob > 0 ? 18 : 9, dt);
    // A redstart bows, quickly, each time its tail begins to shiver.
    const bow = kind === 'jobitaki' && bird.tailClock < BOW_TIME ? FALL.bow * Math.sin((Math.PI * bird.tailClock) / BOW_TIME) : 0;
    this.nod(bird, POSTURE[kind] * (act === 'rest' ? 0.5 : 1) + 0.12 * bob - bow, 15, dt);
    this.leanOut(bird, 0, 13, dt);
  }

  /** On which side its mate sits pressed against it (+1: its left), 0 without one. */
  private sideOfMate({ mate, pos, yaw, size }: Bird): number {
    if (!mate || mate.state !== 'perch') return 0;
    const dx = mate.pos.x - pos.x;
    const dz = mate.pos.z - pos.z;
    return Math.hypot(dx, dz) < 0.6 * size ? Math.sign(dx * Math.cos(yaw) - dz * Math.sin(yaw)) || 1 : 0;
  }

  /** Its bill to its mate's cheek. */
  private tendMate(bird: Bird): void {
    const { mate } = bird;
    const side = this.sideOfMate(bird);
    if (!mate || side === 0) {
      bird.tends = false;
      return;
    }
    const sin = Math.sin(mate.yaw);
    const cos = Math.cos(mate.yaw);
    const [ahead, up, out] = CHEEK;
    F.set(ahead * sin - side * out * cos, up, ahead * cos + side * out * sin).multiplyScalar(mate.size).add(mate.pos);
    this.aim(bird, F);
    bird.glanceYaw = AIM.yaw;
    bird.glancePitch = AIM.pitch;
    bird.glanceRoll = 0;
  }

  // ----------------------------------------------------------------------------------------------
  // Down at the water
  // ----------------------------------------------------------------------------------------------

  /** The places at the water for the birds that are here. */
  private knowShore(world: FaunaWorld): void {
    if (this.shoreKnown || !this.troupe) return;
    this.shoreKnown = true;
    this.shore.find(world, this.perches, CASTS[this.troupe.cast]);
  }

  /** Some of a flock are thirsty: each picks a place, close to the others. False if there is none now. */
  private callToWater(world: FaunaWorld, flock: Flock): boolean {
    if (world.rain > WATER.rainMax) return false;
    const { shore } = this;
    this.knowShore(world);
    const { kind } = flock;
    if (kind === 'whiteEye' && Math.random() < WATER.bathChance[kind] && this.callToBathe(world, flock)) return true;
    if (kind === 'bulbul' && shore.pour && Math.random() < WATER.pourChance) {
      const bird = flock.birds.find(isIdle);
      if (bird) return (bird.fancy = true);
    }
    let left = Math.round(randomIn(WATER.party[kind]));
    let wait = 0;
    let first: ShoreSpot | null = null;
    for (const bird of flock.birds) {
      if (left === 0) break;
      if (!isIdle(bird)) continue;
      bird.baths = kind === 'bulbul' && Math.random() < WATER.bathChance[kind] ? Math.round(randomIn(WATER.baths[kind])) : 0;
      let best = Infinity;
      let pick: ShoreSpot | null = null;
      for (const spot of shore.spots) {
        if (spot.kind !== kind || !spot.drink || (bird.baths > 0 && !spot.bath) || !shore.isFree(spot, bird, CFG[kind].size[1])) continue;
        if (first && spot.stand.distanceTo(first.stand) > WATER.partyReach) continue;
        // Near ones more often than far ones, and for a party best where there is room for all.
        let room = 1;
        for (const other of shore.spots) {
          if (left > 1 && other !== spot && other.kind === kind && other.drink && !other.taken && other.stand.distanceTo(spot.stand) < WATER.partyReach) room++;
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

  /** Two or three white-eyes go to bathe side by side, at the rim of one boulder. False if there is no such place now. */
  private callToBathe(world: FaunaWorld, flock: Flock): boolean {
    const { shore, perches } = this;
    const size = CFG[flock.kind].size[1];
    const birds = flock.birds.filter(isIdle);
    let party = Math.min(Math.round(randomIn(WATER.party[flock.kind])), birds.length);
    if (party < 2) return false;
    let best = Infinity;
    let rim: ShoreSpot[] = [];
    for (const surface of perches.surfaces) {
      const places = shore.spots.filter(
        (spot) => !spot.drink && spot.surface === surface && shore.isFree(spot, flock, size) && isClearOfPads(world, spot.water.x, spot.water.z, 0.5 * size),
      );
      if (places.length < 2) continue;
      const cost = ((1.2 + places[0].stand.distanceTo(birds[0].pos) / this.scale) * (0.3 + Math.random())) / Math.min(places.length, party);
      if (cost >= best) continue;
      best = cost;
      rim = places;
    }
    if (rim.length === 0) return false;
    party = Math.min(party, rim.length);
    let wait = 0;
    for (let i = 0; i < party; i++) {
      const bird = birds[i];
      shore.take(rim[i], bird, size);
      bird.wish = rim[i];
      bird.thirst = wait;
      bird.baths = Math.round(randomIn(WATER.baths[flock.kind]));
      wait += randomIn(WATER.follow);
    }
    return true;
  }

  /** Whether those who come to bathe with it are there, or one of them is in already. */
  private partyIsThere(bird: Bird): boolean {
    let missing = false;
    for (const other of bird.flock.birds) {
      const place = other.wish ?? other.spot;
      if (other === bird || !place || place.surface !== bird.spot?.surface || place.drink || other.baths === 0) continue;
      if (other.state === 'wash' || other.errand === 'bath' || other.wet) return true;
      if (other.wish || other.state === 'fly') missing = true;
    }
    return !missing;
  }

  /** Gives up its place at the water, or the one it had in mind. */
  private leaveShore(bird: Bird): void {
    if (bird.wish) this.shore.leave(bird.wish);
    if (bird.spot) this.shore.leave(bird.spot);
    bird.wish = bird.spot = null;
    bird.fancy = false;
    bird.thirst = -1;
  }

  /** Down beside the boughs, low over the water, and up to the stone from the open side. */
  private goDown(world: FaunaWorld, bird: Bird): void {
    const { bounds } = world;
    const { wish: spot, to, kind } = bird;
    if (!spot) return;
    const size = this.sizeOf(bird, 0);
    const k = this.scale;
    const { cluster } = bird;
    this.forget(bird);
    to.copy(spot.alight);
    to.y += standHeight(kind) * size;
    bird.cluster = -1;
    bird.legs = 0;
    // From the boughs beside them, from another stone straight on, and from out of view it comes low already.
    if (bird.state !== 'away' && bird.low) this.runOut(bounds, bird);
    else if (bird.state !== 'away') {
      const seenZ = (bird.pos.z - pondFrustumCenterZAtY(bounds, bird.pos.y)) / pondViewScaleAtY(bounds, bird.pos.y);
      this.passBoughs(world, bird, WATER.passDown, lerp(seenZ, to.z, 0.4));
    }
    const from = bird.legs > 0 ? bird.route[0] : bird.pos;
    const skim = WATER.skim[kind] * k;
    const turn = spot.outward + (Math.random() - 0.5) * 0.7;
    const run = (1.1 + Math.random() * 0.5) * k;
    SPOT.x = to.x + Math.sin(turn) * run;
    SPOT.z = to.z + Math.cos(turn) * run;
    bringInside(bounds, SPOT, 0.5 * size);
    this.skimAcross(bounds, bird, from, SPOT.x, SPOT.z, skim);
    bird.route[bird.legs++].set(SPOT.x, skim, SPOT.z);
    const waits = this.mustWait(world, bird);
    bird.cluster = cluster;
    if (waits) {
      bird.thirst = 0.08 + Math.random() * 0.12;
      return;
    }
    bird.wish = null;
    this.leavePerch(world, bird);
    bird.spot = spot;
    bird.cluster = -1;
    bird.down = true;
    bird.atEdge = bird.wet = false;
    bird.gulps = spot.drink ? Math.round(randomIn(WATER.gulps[kind])) : 0;
    bird.pecks = kind === 'jobitaki' ? Math.round(randomIn(FALL.pecks)) : 0;
    bird.waits = spot.drink ? WATER.bathWaits : WATER.partyWaits;
    bird.foothold.copy(spot.alight);
    this.takeWing(bird);
  }

  /** Down beside the boughs to the fountain, and up to its falling water the way it will face there. */
  private goToPour(world: FaunaWorld, bird: Bird): void {
    const { bounds } = world;
    const { pour } = this.shore;
    if (!pour) {
      bird.fancy = false;
      return;
    }
    const { cluster } = bird;
    this.forget(bird);
    bird.cluster = -1;
    bird.to.copy(pour.at);
    bird.legs = 0;
    const seenZ = (bird.pos.z - pondFrustumCenterZAtY(bounds, bird.pos.y)) / pondViewScaleAtY(bounds, bird.pos.y);
    this.passBoughs(world, bird, WATER.passDown, lerp(seenZ, pour.at.z, 0.4));
    const run = 1.15 * this.scale;
    SPOT.x = pour.at.x - Math.sin(pour.heading) * run;
    SPOT.z = pour.at.z - Math.cos(pour.heading) * run;
    bringInside(bounds, SPOT, 0.5 * this.sizeOf(bird, 0));
    this.skimAcross(bounds, bird, bird.route[0], SPOT.x, SPOT.z, WATER.skim[bird.kind] * this.scale);
    bird.route[bird.legs++].set(SPOT.x, pour.at.y + 0.1, SPOT.z);
    const waits = this.mustWait(world, bird);
    bird.cluster = cluster;
    if (waits) {
      bird.thirst = 0.08 + Math.random() * 0.12;
      return;
    }
    this.leavePerch(world, bird);
    bird.cluster = -1;
    bird.errand = 'pour';
    bird.down = true;
    bird.wet = false;
    this.takeWing(bird);
  }

  private startHover(bird: Bird): void {
    bird.state = 'hover';
    bird.pouring = true;
    bird.age = 0;
    bird.gulps = Math.round(randomIn(WATER.pourSips));
    bird.until = HOVER_SETTLE + bird.gulps * WATER.pourSipTime + 0.1;
  }

  /** Hangs in the air beside the falling water, body upright and tail spread, and dips its bill in. */
  private hover(dt: number, world: FaunaWorld, bird: Bird): void {
    const { pour } = this.shore;
    const { pos, vel, to, size, lane, age, flock } = bird;
    const { time, fountain } = world;
    const frightened = bird.delay >= 0 && (bird.delay -= dt) <= 0;
    if (!flock.here || !pour || !fountain) return this.flyAway(world, bird);
    if (frightened || age > bird.until) {
      if (this.setOff(world, bird, frightened ? 0.9 : 0)) return;
      if (frightened) return this.flyAway(world, bird);
      bird.until = age + 0.4;
    }
    if (dt <= 0) return;
    // Never quite still: it holds its place against its own wings.
    N.set(
      to.x + 0.05 * size * wander(time * 2.3, lane + 8),
      to.y + 0.05 * size * wander(time * 1.9, lane + 9),
      to.z + 0.05 * size * wander(time * 2.3, lane + 10),
    );
    const pull = 9;
    vel.addScaledVector(D.subVectors(N, pos), pull * pull * dt).multiplyScalar(1 / (1 + 2 * pull * dt));
    pos.addScaledVector(vel, dt);
    bird.size = this.sizeOf(bird, pos.y);
    bird.yawGoal = pour.heading;
    this.turnTo(bird, 12, dt);
    this.nod(bird, HOVER_PITCH + 0.05 * wander(time * 2.1, lane + 11), 11, dt);
    this.bank(bird, 0.09 * wander(time * 2.4, lane + 12), 12, dt);
    this.leanOut(bird, 0, 18, dt);

    bird.vigour = approach(bird.vigour, 1, 12, dt);
    bird.flare = approach(bird.flare, 0.8, 14, dt);
    bird.furl = approach(bird.furl, 0, 32, dt);
    const pace = flock.cfg.beat * 1.2 * Math.PI * 2;
    bird.phase = (bird.phase + dt * pace) % (Math.PI * 2);
    bird.swing = pace * CFG.stroke.exposure;
    beatWings(bird, bird);
    // The spread tail pumps along with them.
    bird.tailFan = approach(bird.tailFan, 0.92, 14, dt);
    bird.tailPitch = approach(bird.tailPitch, -0.45 + 0.14 * Math.sin(bird.phase), 24, dt);
    bird.stand = approach(bird.stand, 0.35, 12, dt);

    const turn = (age - HOVER_SETTLE) / WATER.pourSipTime;
    const u = turn - Math.floor(turn);
    const inside = turn < 0 || turn >= bird.gulps ? 0 : smoothstep(u, 0.04, 0.3) * (1 - smoothstep(u, 0.6, 0.86));
    this.aim(bird, pour.bill);
    bird.reach = approach(bird.reach, lerp(-0.45, AIM.reach, inside), 22, dt);
    bird.gazeYaw = approach(bird.gazeYaw, AIM.yaw, 18, dt);
    bird.gazePitch = approach(bird.gazePitch, AIM.pitch + 0.4 * (1 - inside), 18, dt);
    bird.gazeRoll = approach(bird.gazeRoll, -bird.roll * 0.8, 14, dt);
    if (inside > 0.7 && Math.random() < WATER.pourDrops * dt) {
      this.spray.throwUp(pour.bill, 0.03, 0.5, 0.7, fountain.flowDirX * 0.5, fountain.flowDirZ * 0.5, 0.75);
    }
    this.raiseCrest(bird, 0.1, 3, dt);
    bird.fluff = approach(bird.fluff, 1, 8, dt);
    bird.seated = approach(bird.seated, 0, 16, dt);
    bird.tailRise = approach(bird.tailRise, 0, 12, dt);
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
  private passBoughs({ bounds, winter }: FaunaWorld, bird: Bird, y: number, seenZ: number): void {
    const z = clamp(seenZ, bounds.topZ * 0.36, bounds.bottomZ * 0.6);
    const reach = pondHalfWidthAtZ(bounds, z);
    const x = Math.min(reach * canopyEdge(bounds, winter > 0.5) + WATER.besideBoughs * this.scale, reach - 0.35 * bird.size);
    const view = pondViewScaleAtY(bounds, y);
    bird.route[bird.legs++].set(x * view, y, pondFrustumCenterZAtY(bounds, y) + z * view);
  }

  /** Whether nothing of a bird is over the boughs, as seen from above. */
  private besideBoughs({ bounds, winter }: FaunaWorld, bird: Bird): boolean {
    const { pos, size } = bird;
    const view = pondViewScaleAtY(bounds, pos.y);
    const seenZ = (pos.z - pondFrustumCenterZAtY(bounds, pos.y)) / view;
    return (pos.x - 0.42 * size) / view > pondHalfWidthAtZ(bounds, seenZ) * canopyEdge(bounds, winter > 0.5);
  }

  /** From the water up into the boughs, to the seat in `bird.to`; one that has yet to come starts low out of view. */
  private planUp(world: FaunaWorld, bird: Bird): void {
    const { bounds } = world;
    const { pos, to, kind } = bird;
    const k = this.scale;
    const view = pondViewScaleAtY(bounds, to.y);
    const seenZ = (to.z - pondFrustumCenterZAtY(bounds, to.y)) / view;
    if (bird.state === 'away') {
      this.lowEdge(bounds, bird, seenZ > 0 ? -1 : 1, pos);
      // Well over the pond before it climbs.
      this.passBoughs(world, bird, WATER.passUp, seenZ);
      const gate = bird.route[--bird.legs];
      SPOT.x = lerp(pos.x, gate.x, this.wide ? 0.55 : 0.5);
      SPOT.z = lerp(pos.z, gate.z, 0.5);
      bringInside(bounds, SPOT, 0.6 * bird.size);
      bird.route[bird.legs++].set(SPOT.x, WATER.skim[kind] * k, SPOT.z);
      this.passBoughs(world, bird, WATER.passUp, seenZ);
      return;
    }
    // Off the stone the way it faces, out over the water; out of a hover it drops away to the side where the boughs are.
    if (bird.state === 'hover') this.veerOff(bounds, bird);
    else this.runOut(bounds, bird);
    const out = bird.route[0];
    this.passBoughs(world, bird, WATER.passUp, seenZ);
    const gate = bird.route[--bird.legs];
    this.skimAcross(bounds, bird, out, gate.x, gate.z, out.y);
    this.passBoughs(world, bird, WATER.passUp, seenZ);
  }

  /** The first point after a stone: ahead of it, low over open water. */
  private runOut(bounds: PondBounds, bird: Bird): void {
    const ahead = 1.15 * this.scale;
    SPOT.x = bird.pos.x + Math.sin(bird.yaw) * ahead;
    SPOT.z = bird.pos.z + Math.cos(bird.yaw) * ahead;
    bringInside(bounds, SPOT, 0.6 * bird.size);
    bird.route[bird.legs++].set(SPOT.x, bird.pos.y + 0.3 * this.scale, SPOT.z);
  }

  /** The first point after a hover: to that side of the falling water where the open pond is. */
  private veerOff(bounds: PondBounds, bird: Bird): void {
    const { pos, yaw } = bird;
    const run = 1.1 * this.scale;
    let best = Infinity;
    let turn = 0;
    for (const side of [-1.9, 1.9]) {
      const dist = Math.hypot(pos.x + Math.sin(yaw + side) * run, pos.z + Math.cos(yaw + side) * run);
      if (dist >= best) continue;
      best = dist;
      turn = side;
    }
    SPOT.x = pos.x + Math.sin(yaw + turn) * run;
    SPOT.z = pos.z + Math.cos(yaw + turn) * run;
    bringInside(bounds, SPOT, 0.6 * bird.size);
    bird.route[bird.legs++].set(SPOT.x, pos.y + 0.15 * this.scale, SPOT.z);
  }

  /** Out of the view low over the water, on the side where no boughs are. */
  private planLowExit(world: FaunaWorld, bird: Bird): void {
    const { bounds } = world;
    const { pos, to } = bird;
    const skim = WATER.skim[bird.kind] * this.scale;
    if (bird.low) {
      this.lowEdge(bounds, bird, Math.cos(bird.yaw) < 0 ? -1 : 1, to);
      if (bird.state === 'perch') this.runOut(bounds, bird);
      else if (bird.state === 'hover') this.veerOff(bounds, bird);
      else if (bird.kind === 'kawasemi') bird.legs = this.levelOut(bird);
      return;
    }
    const seenZ = (pos.z - pondFrustumCenterZAtY(bounds, pos.y)) / pondViewScaleAtY(bounds, pos.y);
    const end = seenZ > 0 ? -1 : 1;
    this.lowEdge(bounds, bird, end, to);
    this.passBoughs(world, bird, WATER.passDown, seenZ);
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
    const own = this.ownShare(bird);
    if (this.wide) pondXZFromNorm(bounds, 1, 0.05 + own * 0.55, SPOT);
    else pondXZFromNorm(bounds, end < 0 ? 0.14 + own * 0.12 : 0.25 + own * 0.35, end, SPOT);
    out.set(
      SPOT.x * view + (this.wide ? beyond : 0),
      y,
      pondFrustumCenterZAtY(bounds, y) + SPOT.z * view + (this.wide ? 0 : end * beyond),
    );
  }

  private landAtWater(bird: Bird): void {
    bird.state = 'perch';
    bird.age = bird.landed = bird.tailRise = 0;
    bird.act = 'look';
    bird.tailSwing = SMALL[bird.kind] ? 0.3 : 0.5;
    bird.tailClock = 0;
    bird.hang = 0;
    bird.unrest = 0;
    bird.atEdge = bird.foothold.distanceToSquared(bird.spot!.stand) < 1e-6;
    bird.errand = null;
    bird.glance = 0;
    // Out of its bath it turns round to the water before it shakes itself.
    if (!bird.spot!.drink) bird.yawGoal = bird.spot!.outward + (Math.random() - 0.5) * 0.5;
    else if (bird.wet) bird.yawGoal = bird.spot!.outward + (Math.random() - 0.5) * 1.2;
    else bird.yawGoal = bird.atEdge ? bird.spot!.outward : bird.yaw;
    bird.until = bird.wet ? 0.34 : randomIn(WATER.waryTime);
    bird.lastFoot.copy(bird.foothold);
    if (bird.kind === 'kawasemi') bird.flowers = Math.round(randomIn(bird.flock.cfg.flowers));
  }

  /** The next thing on its stone: on to the water's edge, a gulp, a look round, a bath, dry its feathers, back to the boughs. */
  private nextAtWater(world: FaunaWorld, bird: Bird, spot: ShoreSpot): void {
    const { act, kind } = bird;
    if (bird.wet) {
      bird.wet = false;
      bird.act = 'shake';
      bird.age = 0;
      bird.until = randomIn(!spot.drink && bird.baths > 0 ? WATER.shakeBetween : WATER.shakeTime);
      return;
    }
    if (act === 'shake' && bird.baths === 0) return this.rest(bird, randomIn(WATER.preenTime));
    if (kind === 'kawasemi') return this.keepWatch(world, bird);
    if (bird.pecks > 0 && !bird.atEdge) {
      // First what there is to eat between the leaves on the stone, looking up after every other bite.
      if (act === 'peck' && Math.random() < 0.5) return this.lookAbout(bird);
      bird.pecks--;
      bird.act = 'peck';
      bird.age = 0;
      bird.until = randomIn(FALL.peckTime);
      bird.yawGoal = this.peckingAt(bird, spot);
      return;
    }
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
      bird.yawGoal = spot.outward;
      bird.age = 0;
      bird.until = randomIn(WATER.gulpTime[kind]);
      return;
    }
    if (bird.baths > 0) {
      if (!spot.drink) {
        if (!bird.atEdge) return this.hopOn(bird, spot);
        // Never at ease: a look round before it goes in again, and nobody goes first alone.
        if (act === 'shake' && Math.random() < 0.7) return this.lookAbout(bird);
        if (bird.waits > 0 && !this.partyIsThere(bird)) {
          bird.waits--;
          return this.lookAbout(bird);
        }
      }
      if (this.bathe(world, bird, spot)) return;
      // Not now: something is in the way.
      if (bird.waits-- > 0) return this.lookAbout(bird);
      bird.baths = 0;
    }
    if (act === 'watch' && this.pounce(world, bird)) return;
    if (act !== 'watch' && this.spy(world, bird)) return;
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
    this.spinRound(bird, turnBetween(bird.yaw, bird.yawGoal), bird.until);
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
    const hop = this.turnOnFeet(dt, bird);
    if (act !== 'hop') {
      height += hop * TURN_HOP.height * size;
      flutter = hop * TURN_HOP.wings;
    }
    if (act === 'gulp') this.gulp(dt, world, bird, spot);
    else if (act === 'peck') this.peck(dt, bird, spot);
    else if (act === 'watch') this.watch(dt, bird);
    else this.lookRound(dt, bird);
    if (act === 'shake') {
      // Feathers on end, it whirls the water off.
      shiver = Math.sin(Math.PI * Math.min(1, age / bird.until));
      flutter = shiver * (0.4 + 0.15 * Math.sin(age * 70));
      bird.fluff = approach(bird.fluff, 1.16, 14, dt);
      bird.crestUp = 1;
      this.shed(bird, WATER.shakeDrops[kind] * shiver * dt, 0.9, 1);
    }
    bird.roll = approach(bird.roll, 0.3 * shiver * Math.sin(age * 78), 60, dt);
    bird.banking.speed = 0;
    this.liftTail(dt, bird, spot);
    N.copy(lastFoot);
    N.x += Math.sin(bird.yaw) * bird.lean * size;
    N.y += height;
    N.z += Math.cos(bird.yaw) * bird.lean * size;
    bird.pos.lerp(N, 1 - Math.exp(-dt * lerp(18, 60, bird.landed = Math.min(1, bird.landed + dt / 0.3))));
    bird.vel.set(0, 0, 0);
    this.hold(dt, bird, flutter);
  }

  /** Where the stone rises behind it, it holds its tail up. */
  private liftTail(dt: number, bird: Bird, { surface }: ShoreSpot): void {
    const { pos, size, yaw, pitch, kind } = bird;
    const long = TAIL_TIP[kind];
    const back = -long * size * Math.cos(pitch);
    const top = surface.heightAt(pos.x + Math.sin(yaw) * back, pos.z + Math.cos(yaw) * back);
    const lack = top + 0.04 * size - (pos.y - Math.sin(pitch) * long * size);
    bird.tailRise = approach(bird.tailRise, clamp(lack / (TAIL_LENGTH[kind] * size), 0, 1), 17, dt);
  }

  /** A way to face in which the stone lies level in front of its feet. */
  private peckingAt({ yaw, lastFoot, size }: Bird, { surface }: ShoreSpot): number {
    for (let i = 0; i < 6; i++) {
      const heading = yaw + (Math.random() - 0.5) * 2.4;
      const ground = surface.heightAt(lastFoot.x + Math.sin(heading) * PECK_AHEAD * size, lastFoot.z + Math.cos(heading) * PECK_AHEAD * size);
      if (Math.abs(ground - lastFoot.y) < 0.12 * size) return heading;
    }
    return yaw;
  }

  /** One quick bite off the stone, and up again. */
  private peck(dt: number, bird: Bird, { surface }: ShoreSpot): void {
    const { kind, until, size, lastFoot, yaw } = bird;
    if (this.isTurning(bird)) bird.age = Math.min(bird.age, 0.02);
    const t = bird.age;
    const down = smoothstep(t, 0.04, 0.2) * (1 - smoothstep(t, until - 0.26, until - 0.06));
    this.nod(bird, lerp(POSTURE[kind], -0.5, down), 28, dt);
    this.leanOut(bird, leanReach(kind) * 0.5 * down, 25, dt);
    F.set(lastFoot.x + Math.sin(yaw) * PECK_AHEAD * size, 0, lastFoot.z + Math.cos(yaw) * PECK_AHEAD * size);
    F.y = Math.max(surface.heightAt(F.x, F.z), lastFoot.y - 0.12 * size) + 0.015 * size;
    this.aim(bird, F);
    bird.reach = approach(bird.reach, lerp(-0.1, AIM.reach, down), 24, dt);
    bird.gazeYaw = approach(bird.gazeYaw, AIM.yaw * down, 20, dt);
    bird.gazePitch = approach(bird.gazePitch, AIM.pitch * down, 20, dt);
    bird.gazeRoll = approach(bird.gazeRoll, 0, 10, dt);
  }

  /** Bends down, dips its bill in, then lifts its head high to let the water run down. */
  private gulp(dt: number, world: FaunaWorld, bird: Bird, spot: ShoreSpot): void {
    const { kind, until, size } = bird;
    if (this.isTurning(bird)) bird.age = Math.min(bird.age, 0.02);
    const t = bird.age;
    const full = until * 0.46;
    const down = smoothstep(t, 0, 0.26) * (1 - smoothstep(t, full, full + 0.24));
    const inside = smoothstep(t, 0.16, 0.32) * (1 - smoothstep(t, full, full + 0.14));
    const up = smoothstep(t, full + 0.14, full + 0.4) * (1 - smoothstep(t, until - 0.2, until));
    // The higher it stands above the water, the deeper it bows.
    const bow = 0.36 + 0.3 * clamp(spot.stand.y / (0.2 * size), 0, 1);
    this.nod(bird, lerp(POSTURE[kind] * 0.8, -bow, down) + 0.2 * up, 28, dt);
    this.leanOut(bird, leanReach(kind) * down, 25, dt);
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
    if (!spot.drink) return this.hopIn(world, bird, spot);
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
    bird.errand = 'bath';
    this.launch(world, bird, 1);
    return true;
  }

  /** From the rim into the water right in front of it, if nobody is in its way there. */
  private hopIn(world: FaunaWorld, bird: Bird, { surface, stand, water }: ShoreSpot): boolean {
    const { size, to } = bird;
    for (let i = 0; i < 8; i++) {
      const x = water.x + (Math.random() - 0.5) * 0.3 * size;
      const z = water.z + (Math.random() - 0.5) * 0.3 * size;
      const heading = Math.atan2(x - stand.x, z - stand.z);
      if (!isPool(world, surface, x, z, heading, size) || !isClearOfPads(world, x, z, 0.4 * size)) continue;
      if (this.roomFromKoi(world, x, z, WATER.koiDepth) < 0.3 * size) continue;
      const crowded = this.birds.some((other) => {
        if (other === bird || (other.state !== 'wash' && other.errand !== 'bath')) return false;
        const place = other.state === 'wash' ? other.pos : other.to;
        return Math.hypot(place.x - x, place.z - z) < 0.68 * size;
      });
      if (crowded) continue;
      to.set(x, 0.07 * size, z);
      bird.legs = 0;
      bird.errand = 'bath';
      this.launch(world, bird, 1);
      return true;
    }
    return false;
  }

  /** How far (x, z) is from every koi above `deepest`, tail to where its head will be `ahead` seconds from now (while the bird is in the water). */
  private roomFromKoi({ koi, koiSpeed }: FaunaWorld, x: number, z: number, deepest: number, ahead: number = WATER.koiAhead): number {
    let room = Infinity;
    for (let i = 0; i < koiSpeed.length; i++) {
      const head = koi[i * 2];
      const body = koi[i * 2 + 1];
      if (head.w <= 0 || Math.max(head.y, body.y) < deepest) continue;
      const dx = head.x - body.x;
      const dz = head.z - body.z;
      const half = Math.hypot(dx, dz) || 1;
      const onward = 1 + (koiSpeed[i] * ahead) / half;
      // From the body (0) to the head (1), on along its way, and back to the tail.
      const t = THREE.MathUtils.clamp(((x - body.x) * dx + (z - body.z) * dz) / (half * half), -2.3, onward);
      room = Math.min(room, Math.hypot(x - body.x - dx * t, z - body.z - dz * t) - body.w);
    }
    return room;
  }

  /** Into the water, breast and feet first. */
  private splashDown(world: FaunaWorld, bird: Bird): void {
    const { pos, vel, size, kind } = bird;
    const { events } = world;
    bird.state = 'wash';
    bird.age = 0;
    bird.until = randomIn(WATER.washTime[kind]);
    bird.waits = Math.max(bird.waits, 4);
    bird.errand = null;
    bird.wet = true;
    bird.baths--;
    vel.y *= 0.4;
    const heavy = kind === 'bulbul' ? 1 : 0.3;
    events.onSplash(pos.x, pos.z, WATER.bathSplash[kind], 0.3 * heavy, false);
    events.onBubbles(pos.x, pos.z, 1.2 * heavy);
    events.onPlop(pos.x, pos.z, 0.5 * heavy);
    const up = kind === 'bulbul' ? 2.3 : 1.5;
    for (let i = 0; i < WATER.bathDrops[kind]; i++) {
      this.spray.throwUp(pos, 0.2 * size, 0.48 * up, up, vel.x * 0.35, vel.z * 0.35, 0.6 + 0.4 * heavy);
    }
  }

  /**
   * Half under, it slides on a little, beats the water with its wings and is out again. A white-eye
   * stays a moment longer: it ducks its head and breast and throws the water over its back, wings
   * half open and trembling, and turns to the rim before it hops out.
   */
  private wash(dt: number, world: FaunaWorld, bird: Bird): void {
    if (bird.kind === 'kawasemi') return this.surface(dt, world, bird);
    const { pos, vel, size, age, kind, foothold } = bird;
    const small = kind === 'whiteEye';
    if (bird.delay >= 0 && (bird.delay -= dt) <= 0) {
      // Frightened, it goes straight up out of the water and back to the boughs.
      if (!bird.flock.here || !this.setOff(world, bird, 0.9)) this.flyAway(world, bird);
      return;
    }
    if (dt > 0) {
      // How far its head is under; up again before it leaves.
      const leaving = small ? smoothstep(age, bird.until - 0.22, bird.until) : 0;
      const duck = small ? (0.5 - 0.5 * Math.cos(age * WATER.ducks * Math.PI * 2)) * (1 - leaving) : 0;
      vel.multiplyScalar(Math.exp(-dt * WATER.washDrag[kind]));
      pos.x += vel.x * dt;
      pos.z += vel.z * dt;
      pos.y = approach(pos.y + vel.y * dt, (small ? lerp(-0.045 - 0.04 * duck, 0.03, leaving) : 0.015) * size, 16, dt);
      this.nod(bird, small ? lerp(0.24, -0.26, duck) : 0.16, 20, dt);
      this.bank(bird, (small ? 0.16 : 0.3) * Math.sin(age * 34), 45, dt);
      if (small && age > bird.until - 0.32 && age - dt <= bird.until - 0.32) {
        // It turns half to the stone, and the rest of the way in the air.
        const home = turnBetween(bird.yaw, Math.atan2(foothold.x - pos.x, foothold.z - pos.z));
        bird.yawGoal = bird.yaw + Math.sign(home) * Math.max(Math.abs(home) - 1.15, 0);
      }
      this.turnTo(bird, 14, dt);
      const pace = bird.flock.cfg.beat * (small ? 1.25 : 1.35) * Math.PI * 2;
      // Half open and trembling in the water, spread only as it lifts off.
      bird.vigour = approach(bird.vigour, small ? lerp(lerp(0.42, 0.3, duck), 0.9, leaving) : 0.62, 14, dt);
      bird.flare = approach(bird.flare, small ? lerp(0.15, 0.5, leaving) : 1, 18, dt);
      bird.furl = approach(bird.furl, small ? lerp(lerp(0.6, 0.7, duck), 0.15, leaving) : 0.22, 18, dt);
      bird.phase = (bird.phase + dt * pace) % (Math.PI * 2);
      bird.swing = pace * CFG.stroke.exposure;
      beatWings(bird, bird);
      bird.tailFan = approach(bird.tailFan, 0.8, 14, dt);
      bird.tailPitch = approach(bird.tailPitch, 0.1, 12, dt);
      bird.gazePitch = approach(bird.gazePitch, small ? lerp(0.42, -0.8, duck) : 0.3, small ? 22 : 14, dt);
      bird.gazeYaw = approach(bird.gazeYaw, 0, 12, dt);
      bird.gazeRoll = approach(bird.gazeRoll, 0, 12, dt);
      bird.crestUp = 0.8;
      this.raiseCrest(bird, 0, 9, dt);
      bird.fluff = approach(bird.fluff, small ? 1.12 : 1.08, 10, dt);
      bird.stand = approach(bird.stand, 0.6, 12, dt);
      // Most of the water flies as the head comes up again.
      this.shed(bird, WATER.washDrops[kind] * (small ? 0.4 + 1.2 * (1 - duck) : 1) * dt, small ? 0.9 : 1.3, small ? 1.5 : 2, small ? 0.75 : 0.85);
      if (Math.floor(age / 0.15) !== Math.floor((age - dt) / 0.15) && age < bird.until - 0.05) {
        world.events.onSplash(pos.x + (Math.random() - 0.5) * 0.3 * size, pos.z + (Math.random() - 0.5) * 0.3 * size, WATER.washSplash[kind], 0, false);
      }
    }
    if (age < bird.until) return;
    if (!bird.flock.here || !bird.spot) return this.flyAway(world, bird);
    foothold.copy(bird.spot.drink ? bird.spot.alight : bird.spot.stand);
    bird.to.copy(foothold);
    bird.to.y += standHeight(kind) * size;
    bird.legs = 0;
    this.launch(world, bird, 0.95);
  }

  // ----------------------------------------------------------------------------------------------
  // The kingfisher
  // ----------------------------------------------------------------------------------------------

  /** On its lookout: it dives when small fish are near, else looks round again, and at last moves on to another stone or twig. */
  private keepWatch(world: FaunaWorld, bird: Bird): void {
    const { flock } = bird;
    if (bird.spot && flock.hunt <= 0) {
      const off = this.goFishing(world, bird);
      flock.hunt = randomIn(off ? DIVE.again : DIVE.retry);
      if (off) return;
    }
    if (bird.wish || bird.flowers-- > 0) return this.scan(bird);
    if (Math.random() < DIVE.stoneChance && this.pickLookout(world, bird)) {
      this.goDown(world, bird);
      if (bird.state === 'fly') return;
      return this.scan(bird);
    }
    if (!this.setOff(world, bird)) this.scan(bird);
  }

  /** Looks about; on a stone it now and then turns to another part of the water. */
  private scan(bird: Bird): void {
    const { spot } = bird;
    this.lookAbout(bird);
    if (!spot || Math.random() > 0.35) return;
    const heading = spot.outward + (Math.random() - 0.5) * 1.5;
    const ahead = 0.4 * bird.size;
    const { x, y, z } = bird.lastFoot;
    if (spot.surface.heightAt(x + Math.sin(heading) * ahead, z + Math.cos(heading) * ahead) < y + 0.06 * bird.size) bird.yawGoal = heading;
  }

  /** Another boulder to watch from, kept for it: `bird.wish`. */
  private pickLookout(world: FaunaWorld, bird: Bird): boolean {
    const { shore } = this;
    const size = CFG.kawasemi.size[1];
    this.knowShore(world);
    let best = Infinity;
    let pick: ShoreSpot | null = null;
    for (const spot of shore.spots) {
      if (spot.kind !== 'kawasemi' || spot === bird.spot || !shore.isFree(spot, bird, size)) continue;
      const cost = (1.5 + spot.stand.distanceTo(bird.pos) / this.scale) * (0.3 + Math.random());
      if (cost >= best) continue;
      best = cost;
      pick = spot;
    }
    if (!pick) return false;
    shore.take(pick, bird, size);
    bird.wish = pick;
    bird.thirst = 0;
    return true;
  }

  /** Mostly it comes in straight to a stone, fast and low over the water. */
  private comeToStone(world: FaunaWorld, bird: Bird): boolean {
    if (bird.kind !== 'kawasemi' || Math.random() > DIVE.stoneChance || !this.pickLookout(world, bird)) return false;
    this.lowEdge(world.bounds, bird, bird.wish!.stand.z > 0 ? -1 : 1, bird.pos);
    this.goDown(world, bird);
    return true;
  }

  /**
   * After one of the small fish: up from its stone and over, then straight down. Only into open water, clear
   * of ice, stones, pads, the falling water and every koi. False if there is no such place near a fish now.
   */
  private goFishing(world: FaunaWorld, bird: Bird): boolean {
    const { bounds, fountain, ice } = world;
    const { pos, to, size, route } = bird;
    const k = this.scale;
    let best = Infinity;
    for (let i = 0; i < 24; i++) {
      const fish = this.shoals.oneOf(Math.random());
      if (!fish) return false;
      const x = fish.x + (Math.random() - 0.5) * 0.5;
      const z = fish.z + (Math.random() - 0.5) * 0.5;
      const far = Math.hypot(x - pos.x, z - pos.z);
      if (far < DIVE.reach[0] * k || far > DIVE.reach[1] * k) continue;
      if (viewInset(bounds, x, z) < 0.75 * size || underBoughs(bounds, x, z)) continue;
      if (!Perches.isOpenWater(world, x, z, 0.6 * size) || (ice.at(x, z)?.depth ?? -1) > -DIVE.iceRoom) continue;
      if (fountain && Math.hypot(x - fountain.impactX, z - fountain.impactZ) < fountain.plungeRadius + DIVE.pourRoom) continue;
      if (this.roomFromKoi(world, x, z, DIVE.koiDepth) < DIVE.koiRoom + DIVE.koiSpare) continue;
      // Rather after one near the surface, and not right across the pond.
      const cost = far / k - fish.y * 1.5;
      if (cost >= best) continue;
      best = cost;
      to.set(x, DIVE_FROM * size, z);
    }
    if (best === Infinity) return false;
    // It rises steeply and turns over just short of the place.
    const far = Math.hypot(to.x - pos.x, to.z - pos.z);
    const back = (0.42 * k) / far;
    route[0].set(lerp(to.x, pos.x, back), Math.max(DIVE.rise * k, pos.y + 0.6 * k), lerp(to.z, pos.z, back));
    bird.legs = 1;
    bird.errand = 'dive';
    this.launch(world, bird, 1);
    return true;
  }

  /** Whether a koi comes too near the place it dives into within so many seconds. */
  private koiBelow(world: FaunaWorld, { goal }: Bird, seconds: number): boolean {
    return this.roomFromKoi(world, goal.x, goal.z, DIVE.koiDepth, seconds) < DIVE.koiRoom;
  }

  /**
   * A koi or a pad has come where it dives: it opens its wings, levels out over the water, wheels round
   * and flies back to its lookout, which was kept for it. Soon it tries again.
   */
  private abortDive(world: FaunaWorld, bird: Bird): void {
    const { flock, spot, pos, to, route, goal, size, foothold } = bird;
    bird.errand = null;
    flock.hunt = randomIn(DIVE.retry);
    if (!flock.here || !spot) return this.flyAway(world, bird);
    foothold.copy(spot.stand);
    to.copy(foothold);
    to.y += standHeight(bird.kind) * size;
    bird.legs = this.levelOut(bird);
    const at = bird.legs > 0 ? route[0] : pos;
    // Round to the side with more room.
    const far = Math.max(Math.hypot(goal.x - foothold.x, goal.z - foothold.z), 1e-3);
    const x = (WHEEL * this.scale * (goal.x - foothold.x)) / far;
    const z = (WHEEL * this.scale * (goal.z - foothold.z)) / far;
    const wheel = route[bird.legs++];
    let most = -Infinity;
    for (let side = -1; side <= 1; side += 2) {
      const atX = at.x + x - z * side;
      const atZ = at.z + z + x * side;
      const room = underBoughs(world.bounds, atX, atZ) ? -1 : viewInset(world.bounds, atX, atZ);
      if (room <= most) continue;
      most = room;
      wheel.set(atX, lerp(at.y, to.y, 0.4), atZ);
    }
    this.launch(world, bird, 1);
  }

  /**
   * Dropping steeply it first levels out over the water, straight on and in as wide an arc as its height
   * and its speed ask for: that is the first point of its way (1; 0 if it need not).
   */
  private levelOut({ pos, vel, route, size, flock }: Bird): number {
    const flat = Math.hypot(vel.x, vel.z);
    const speed = Math.hypot(flat, vel.y);
    if (flat < 1e-3 || -vel.y < 0.5 * speed) return 0;
    const drop = 1 - flat / speed;
    const low = LEVEL_AT * size;
    const arc = Math.min(Math.max(pos.y - low, 0) / drop, (speed * speed) / (flock.cfg.flight.grip * this.scale));
    const on = Math.max((arc * -vel.y) / speed, 0.65 * size) / flat;
    route[0].set(pos.x + vel.x * on, Math.max(pos.y - arc * drop, low), pos.z + vel.z * on);
    return 1;
  }

  /**
   * Whichever way it dropped, its new way never leads into the water. A curve like this one stays between its
   * ends and the ends of their tangents (/ 3), so the first is only made short enough; its speed is kept (`startSpeed`).
   */
  private pullOut({ from, fromVel, bow, size }: Bird): void {
    const drop = -fromVel.y * bow;
    const most = 3 * Math.max(from.y - PULL_OUT * size, 0.01 * size);
    if (drop > most) fromVel.multiplyScalar(most / drop);
  }

  /** Head first into the water: a crisp splash, and small fish scatter. */
  private plunge(world: FaunaWorld, bird: Bird): void {
    const { pos, vel, size } = bird;
    const { events } = world;
    bird.state = 'wash';
    bird.age = 0;
    bird.until = DIVE.under * (0.9 + Math.random() * 0.2);
    bird.errand = null;
    bird.wet = true;
    events.onSplash(pos.x, pos.z, WATER.bathSplash.kawasemi, 0.4, false);
    events.onBubbles(pos.x, pos.z, 1.8);
    events.onPlop(pos.x, pos.z, 0.6);
    this.shoals.startle(pos.x, -0.4, pos.z, DIVE.fright);
    F.copy(pos).setY(0.02);
    for (let i = 0; i < WATER.bathDrops.kawasemi; i++) this.spray.throwUp(F, 0.1 * size, 0.75, 2.4, vel.x * 0.12, vel.z * 0.12, 0.85);
  }

  /** Under water: it shoots on a little way, turns up, opens its wings and breaks through the surface toward its stone. */
  private surface(dt: number, world: FaunaWorld, bird: Bird): void {
    const { pos, vel, size, foothold } = bird;
    const s = Math.min(1, bird.age / bird.until);
    if (dt > 0) {
      vel.multiplyScalar(Math.exp(-dt * 6));
      const y = DIVE_FROM * size * (1 - s) ** 3 - DIVE.depth * Math.sin(Math.PI * s) ** 0.8;
      vel.y = (y - pos.y) / dt;
      pos.x += vel.x * dt;
      pos.z += vel.z * dt;
      pos.y = y;
      const up = smoothstep(s, 0.3, 0.8);
      this.nod(bird, lerp(DIVE_PITCH, 0.85, up), 22, dt);
      this.bank(bird, 0, 14, dt);
      if (s > 0.35) bird.yawGoal = Math.atan2(foothold.x - pos.x, foothold.z - pos.z);
      this.turnTo(bird, 15, dt);
      const open = smoothstep(s, 0.6, 0.95);
      const pace = bird.flock.cfg.beat * 1.1 * Math.PI * 2;
      bird.vigour = approach(bird.vigour, open, 20, dt);
      bird.flare = approach(bird.flare, 0.6 * open, 18, dt);
      bird.furl = approach(bird.furl, 0.95 * (1 - open), 26, dt);
      bird.phase = open > 0 ? (bird.phase + dt * pace) % (Math.PI * 2) : WINGS_RISING;
      bird.swing = open * pace * CFG.stroke.exposure;
      beatWings(bird, bird);
      bird.tailFan = approach(bird.tailFan, 0.6 * open, 14, dt);
      bird.tailPitch = approach(bird.tailPitch, 0, 12, dt);
      bird.gazePitch = approach(bird.gazePitch, lerp(bird.pitch, 0.3, up), 20, dt);
      bird.gazeYaw = approach(bird.gazeYaw, 0, 12, dt);
      bird.gazeRoll = approach(bird.gazeRoll, 0, 12, dt);
      bird.reach = approach(bird.reach, 1 - up, 14, dt);
      bird.stand = approach(bird.stand, 0, 12, dt);
      this.leanOut(bird, 0, 18, dt);
    }
    if (s < 1) return;
    vel.y = 0;
    world.events.onSplash(pos.x, pos.z, WATER.washSplash.kawasemi, 0.1, false);
    F.copy(pos).setY(0.02);
    for (let i = 0; i < 0.6 * WATER.bathDrops.kawasemi; i++) this.spray.throwUp(F, 0.25 * size, 0.55, 1.7, 0, 0, 0.75);
    if (!bird.flock.here || !bird.spot) return this.flyAway(world, bird);
    foothold.copy(bird.spot.stand);
    bird.to.copy(foothold);
    bird.to.y += standHeight(bird.kind) * size;
    bird.legs = 0;
    this.launch(world, bird, 0.8);
  }

  /** Drops flung off its feathers: on average `count`. */
  private shed(bird: Bird, count: number, out: number, up: number, size = 0.85): void {
    const whole = Math.floor(count + Math.random());
    for (let i = 0; i < whole; i++) this.spray.throwUp(bird.pos, 0.3 * bird.size, out, up, 0, 0, size);
  }

  // ----------------------------------------------------------------------------------------------
  // Where to go
  // ----------------------------------------------------------------------------------------------

  /** How far a place in the boughs is from where anybody else sits or will sit (× the mean length of the two). */
  private roomAt(at: Readonly<THREE.Vector3>, bird: Bird, except: Bird | null): number {
    const size = this.sizeOf(bird);
    let room = Infinity;
    for (const other of this.birds) {
      if (other === bird || other === except || other.state === 'away' || other.leaving) continue;
      // One that is chased off is gone before the other is there.
      if (bird.chases && other.kind === 'whiteEye' && other.state === 'perch') continue;
      const place = other.state !== 'fly' ? other.pos : other.leg < other.legs ? other.goal : other.to;
      let dist = Math.hypot(place.x - at.x, place.z - at.z);
      // One that rests pressed against its mate will want the place back where it came down.
      if (other.mate && other.partAt !== other.nestleAt) dist = Math.min(dist, Math.hypot(other.to.x - at.x, other.to.z - at.z));
      room = Math.min(room, dist / (0.5 * (size + this.sizeOf(other))));
    }
    return room;
  }

  /** Where on the twig of its cluster it will sit: a little to one side of the flowers, where there is room for all of it. */
  private takeSeat({ foliage }: FaunaWorld, bird: Bird): number {
    const { cluster, flock } = bird;
    const side = Math.random() < 0.5 ? -1 : 1;
    const off = (0.06 + Math.random() * 0.1) * this.scale;
    const farthest = flock.cfg.foothold * (0.75 + Math.random() * 0.25);
    // The first side with room enough, else the better one.
    let seat = 0;
    let most = -1;
    for (let i = 0; i < 3 && most < CFG.seatRoom.wanted; i++) {
      const at = i < 2 ? foliage.footing(cluster, (i === 0 ? side : -side) * off, farthest) : foliage.footing(cluster, 0, flock.cfg.foothold);
      const room = this.roomAt(foliage.woodAt(cluster, at, P), bird, null);
      if (room <= most) continue;
      most = room;
      seat = at;
    }
    return seat;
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
    if (bird.kind === 'bulbul' && !arriving && far === 0 && Math.random() < CFG.bullyChance) {
      prey = this.birds.find((other) => other.kind === 'whiteEye' && other.state === 'perch' && !other.spot) ?? null;
    }
    bird.chases = prey !== null;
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
      if (bird.kind === 'kawasemi') cost += 0.9 * Math.max(0, P.y - 3.8);
      if (bird.visited.includes(i)) cost += 0.8 * k;
      if (cost >= best) continue;
      const room = this.roomAt(P, bird, null);
      if (room < CFG.seatRoom.least) continue;
      cost += 2.5 * k * Math.max(0, CFG.seatRoom.wanted - room);
      if (cost >= best) continue;
      best = cost;
      chosen = i;
    }
    return chosen;
  }

  /** White-eyes near the perch a bulbul comes to make way. */
  private bully(bird: Bird, at: Readonly<THREE.Vector3>): void {
    for (const other of this.birds) {
      if (other.kind !== 'whiteEye' || other.state !== 'perch' || other.delay >= 0) continue;
      if (Math.hypot(other.pos.x - at.x, other.pos.z - at.z) > CFG.bullyReach * this.scale) continue;
      other.delay = 0.02 + Math.random() * 0.2;
      bird.crestUp = 1;
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Seen from above
  // ----------------------------------------------------------------------------------------------

  private castShadow(world: FaunaWorld, bird: Bird, shadows: FaunaShadows): void {
    const { pos, size } = bird;
    if (bird.spot && bird.state === 'perch') {
      const { lastFoot } = bird;
      bird.spot.surface.restOn(lastFoot.x, lastFoot.z, 0.12 * size, N, -0.12);
      const lifted = Math.max(0, pos.y - lastFoot.y - standHeight(bird.kind) * size);
      shadows.addContact(lastFoot, N, bird.yaw, size * 0.72, size * 0.42, 0.03 + lifted, 0.7 * bird.seated);
      // On snow and ice its shadow lies beside it.
      if (this.troupe?.cast === 'winter') shadows.addContact(lastFoot, N, bird.yaw, size * 1.05, size * 0.66, ON_SNOW * size + lifted, 0.8 * bird.seated);
    }
    const near = 1 - smoothstep(pos.y, 0.3, 3.2);
    const strength = lerp(CFG.floorShadow, CFG.lowShadow, near) * (1 - bird.seated);
    if (strength < 0.01 || viewInsetAtHeight(world.bounds, pos.x, pos.y, pos.z) < -size) return;
    const span = lerp(1.25, 0.4, bird.fold);
    shadows.addFloor(world, pos.x, pos.y, pos.z, bird.yaw, size * 0.8, size * span, strength);
  }
}

/** How sharply the way from `a` past `b` to `c` bends, as seen from above: the angle over the length of its shorter part. */
function bend(a: Readonly<THREE.Vector3>, b: Readonly<THREE.Vector3>, c: Readonly<THREE.Vector3>): number {
  const inX = b.x - a.x;
  const inZ = b.z - a.z;
  const outX = c.x - b.x;
  const outZ = c.z - b.z;
  const angle = Math.abs(turnBetween(Math.atan2(inX, inZ), Math.atan2(outX, outZ)));
  return angle / Math.max(Math.min(Math.hypot(inX, inZ), Math.hypot(outX, outZ)), 0.05);
}

/**
 * How a bird passes `at` on its way from `from` to `next`, at `speed`: between the two directions, level
 * where it skims the water (below `low`), and never steeper than 45°. Written to `out`.
 */
function passing(
  from: Readonly<THREE.Vector3>,
  at: Readonly<THREE.Vector3>,
  next: Readonly<THREE.Vector3>,
  speed: number,
  low: number,
  out: THREE.Vector3,
): void {
  out.subVectors(at, from).normalize().add(ONWARD.subVectors(next, at).normalize());
  let flat = Math.hypot(out.x, out.z);
  if (flat < 0.2) {
    // Straight back: it swings round to one side.
    out.x += ONWARD.z * 0.5;
    out.z -= ONWARD.x * 0.5;
    flat = Math.hypot(out.x, out.z);
  }
  out.y = at.y < low ? 0 : clamp(out.y, -flat, flat);
  out.setLength(Math.max(speed, 1e-3));
}

/** Busy with nothing that keeps it from going down to the water. */
const isIdle = (bird: Bird): boolean =>
  bird.state !== 'away' && !bird.leaving && !bird.spot && !bird.wish && !bird.fancy && !bird.errand && !bird.mate && bird.prey < 0 && bird.morsel <= 0 && bird.delay < 0;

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
    mate: null,
    nestleAt: 0,
    partAt: 0,
    tight: 0,
    tends: false,
    flanked: false,
    step: -1,
    stepFrom: 0,
    stepTo: 0,
    pos: vector(),
    twig: vector(),
    lastFoot: vector(),
    girth: 0,
    from: vector(),
    fromVel: vector(),
    to: vector(),
    toVel: vector(),
    vel: vector(),
    route: [vector(), vector(), vector(), vector(), vector()],
    legs: 0,
    leg: 0,
    goal: vector(),
    pace: 0,
    air: 0,
    bow: 0,
    startSpeed: 0,
    endSpeed: 0,
    gone: new Float32Array(WAY_STEPS + 1),
    speeds: new Float32Array(WAY_STEPS + 1),
    times: new Float32Array(WAY_STEPS + 1),
    work: 'beat',
    workFor: 0,
    workTime: 0,
    bob: 0,
    bobSpeed: 0,
    thirst: -1,
    wish: null,
    spot: null,
    fancy: false,
    down: false,
    low: false,
    atEdge: false,
    gulps: 0,
    pecks: 0,
    baths: 0,
    waits: 0,
    errand: null,
    wet: false,
    foothold: vector(),
    prey: -1,
    strike: NO_STRIKE,
    strikeYaw: 0,
    comingIn: false,
    landYaw: 0,
    holds: -1,
    morsel: 0,
    pouring: false,
    nimble: NIMBLE,
    hopFrom: vector(),
    hopTo: vector(),
    detour: vector(),
    detourAt: 0.5,
    liftAt: 0.5,
    aside: vector(),
    asideAt: 0.5,
    waited: 0,
    chases: false,
    landed: 0,
    spin: -1,
    spinTime: 0,
    spinFrom: 0,
    spinBy: 0,
    turning: { at: 0, speed: 0 },
    nodding: { at: 0, speed: 0 },
    banking: { at: 0, speed: 0 },
    leaning: { at: 0, speed: 0 },
    crestUp: 0,
    tailRise: 0,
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

/** Rises from 0 to 1 at `at` and sinks to 0 again, without a corner. */
const bump = (s: number, at: number): number => (s < at ? smoothstep(s, 0, at) : 1 - smoothstep(s, at, 1));

/** How much too near a flying bird of length `size` at `at` is to `other` at `place`: 0 clear .. 1 right through its middle. */
function tooNear(size: number, at: Readonly<THREE.Vector3>, other: Bird, place: Readonly<THREE.Vector3>): number {
  const { air, wings, body, half } = CFG.flightRoom;
  let dx = at.x - place.x;
  let dz = at.z - place.z;
  let want = air * 0.5 * (size + other.size);
  if (other.state === 'perch') {
    // One that sits has its wings shut: only its body, bill to tail, is in the way of the other's wings.
    want = wings * size + body * other.size;
    const sin = Math.sin(other.yaw);
    const cos = Math.cos(other.yaw);
    const along = clamp(dx * sin + dz * cos, -half * other.size, half * other.size);
    dx -= sin * along;
    dz -= cos * along;
  }
  return Math.max(0, 1 - Math.hypot(dx, at.y - place.y, dz) / want);
}

/** How far (x, z) is too near to the falling water or the stones of the fountain, 0 if clear; the way out goes to `OUTWARD`. */
function pourLack(fountain: FountainDisturbance, x: number, z: number, size: number): number {
  const { flowDirX, flowDirZ, stoneCenterX, stoneCenterZ, stoneRadius, impactX, impactZ } = fountain;
  let most = 0;
  for (let i = 0; i < 2; i++) {
    // The water falls a little way out from the spout to where it strikes.
    const midX = i === 0 ? impactX - flowDirX * 0.15 : stoneCenterX;
    const midZ = i === 0 ? impactZ - flowDirZ * 0.15 : stoneCenterZ;
    const dx = x - midX;
    const dz = z - midZ;
    const lack = (i === 0 ? POUR_ROOM : stoneRadius * 0.9) + 0.5 * size - Math.hypot(dx, dz);
    if (lack <= most) continue;
    most = lack;
    // Rather round the front, where the pond is open.
    const ox = dx + flowDirX * 0.3;
    const oz = dz + flowDirZ * 0.3;
    const length = Math.hypot(ox, oz) || 1;
    OUTWARD.x = ox / length;
    OUTWARD.z = oz / length;
  }
  return most;
}

/** Where on its way a bird comes nearest to another (share of the leg), and that one's length. */
const CROSSED = { at: 0.5, size: 0 };
const P = new THREE.Vector3();
const Q = new THREE.Vector3();
const D = new THREE.Vector3();
const N = new THREE.Vector3();
const AWAY = { x: 0, z: 0 };
const OUTWARD = { x: 0, z: 0 };
const U = new THREE.Vector3();
const ONWARD = new THREE.Vector3();
const F = new THREE.Vector3();
const TURN = new THREE.Quaternion();
const HALF = new THREE.Quaternion();
/** The body turns in this order (`BirdView`), the head on it in the other (`poseBird()`). */
const POSE = new THREE.Euler(0, 0, 0, 'YZX');
const HEAD_POSE = new THREE.Euler(0, 0, 0, 'YXZ');
const SPOT = { x: 0, z: 0 };
const AIM = { yaw: 0, pitch: 0, reach: 0 };
