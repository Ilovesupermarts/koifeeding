import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { dirtOn } from './PaneWater';
import { CLOD_FRAGMENT, CLOD_VERTEX, LOOSE_FRAGMENT, OUTSIDE_VERTEX, POWDER_FRAGMENT, POWDER_VERTEX } from './winterPaneShaders';
import { PACKED_SNOW, type SnowField } from './SnowField';

const { brush: BRUSH, slide: SLIDE } = POND_CONFIG.glass.winter.snow;

/** Clods, bonds between them, and grains of powder at once. */
const MAX_CLODS = 520;
const MAX_BONDS = 900;
const MAX_POWDER = 900;
/** Places at a torn edge that go on trickling. */
const MAX_TRICKLES = 48;
/** Clods that have come to rest and are sinking into the snow under them. */
const MAX_LAID = 160;
/** Cells that are remembered of those a finger clears in one go: its clods come from there. */
const MAX_TAKEN = 16;
/** Longest step of the physics (s). */
const STEP = 1 / 120;
/** Seconds for which a picture is exposed. */
const EXPOSURE = 0.005;
/** Longest half of a streak that a grain of powder draws (mm). */
const GRAIN_STREAK = 0.3;
/** Room between the clods of a piece that comes off whole (mm), and how large they are. */
const PIECE_ROOM = 1.35;
const PIECE_CLOD = 0.95;
const PIECE_FILLS = 0.78;
/** Cells in which neighbours are looked up (mm): no two clods that touch are further apart. */
const LOOKUP = 4.8;

const { clamp, lerp, smoothstep } = THREE.MathUtils;

/** A fingertip on its way through the snow (mm on a phone). */
export interface Plough {
  down: boolean;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

interface Fingertip {
  down: boolean;
  x: number;
  y: number;
  /** Up to where it has cleared the glass, and how long its way was. */
  atX: number;
  atY: number;
  gone: number;
  speedX: number;
  speedY: number;
  /** How far it has dug itself in (0..1), and its radius so far (mm). */
  pressed: number;
  radius: number;
  /** Snow it has pushed out of the drift to its left and right that has not come to lie there yet (mm²). */
  leftOf: number;
  rightOf: number;
}

/** What brushed-off snow does to the rest of the window (mm on a phone). */
export interface BrushHost {
  /** So much snow is being pushed off (mm² per second). */
  brushed(amount: number): void;
  /** A piece has let go of the glass. */
  slides(x: number, length: number): void;
  /** Clods have come down on snow: how hard (0..1). */
  landed(x: number, y: number, strength: number): void;
  /** Water (mm³) left on the glass. */
  melted(x: number, y: number, water: number): void;
}

/**
 * Snow that a finger has pushed off the frame. It is made of clods that press against each other
 * and cling together: they pile up in front of the finger, spill off to its sides, and fall down
 * the pane, crumbling as they go. What lands on snow sinks in as the heap rises round it, what does
 * not falls out of view. Snow pushed along the sill bulges up in front of the finger, as much as it
 * has pushed so far, and most of it tumbles over the outer edge. Snow higher up that has lost its hold
 * slides after them in one piece and breaks up as it lands. Fine powder flies off wherever snow
 * breaks, hangs in the air and drifts away with the wind.
 *
 * All clods are added up in one map (`draw()`), so that they are one mass where they touch, with
 * the grain each of them had where it came from; `mesh` shows that map as snow.
 */
export class LooseSnow {
  /** The clods as snow (goes with what lies outside the window), and the powder in the air (drawn over the finished pane). */
  public readonly mesh: THREE.Mesh;
  public readonly powder: THREE.Mesh;

  private count = 0;
  private readonly x = new Float32Array(MAX_CLODS);
  private readonly y = new Float32Array(MAX_CLODS);
  private readonly wasX = new Float32Array(MAX_CLODS);
  private readonly wasY = new Float32Array(MAX_CLODS);
  private readonly speedX = new Float32Array(MAX_CLODS);
  private readonly speedY = new Float32Array(MAX_CLODS);
  private readonly radius = new Float32Array(MAX_CLODS);
  /** Where its grain comes from: it is painted as the snow there was. */
  private readonly homeX = new Float32Array(MAX_CLODS);
  private readonly homeY = new Float32Array(MAX_CLODS);
  private readonly mark = new Float32Array(MAX_CLODS);
  private readonly age = new Float32Array(MAX_CLODS);
  /** Seconds it has lain still, and seconds it will cling to the glass (below 0: it does not). */
  private readonly still = new Float32Array(MAX_CLODS);
  private readonly clings = new Float32Array(MAX_CLODS);
  /** 1: part of a piece that is still whole .. 0: a clod on its own. */
  private readonly whole = new Float32Array(MAX_CLODS);
  private readonly bonds = new Uint8Array(MAX_CLODS);
  /** Seconds until this part of a piece lets go of the glass. */
  private readonly held = new Float32Array(MAX_CLODS);
  /** Seconds for which its piece creeps before it slides. */
  private readonly creeps = new Float32Array(MAX_CLODS);
  /** How much of the room it takes up it fills once it lies still (share of its radius). */
  private readonly fills = new Float32Array(MAX_CLODS);
  /** 1: it has gone over the outer edge of the sill, and falls out of view in front of the drift. */
  private readonly over = new Uint8Array(MAX_CLODS);
  /** 1: it has come down on snow. */
  private readonly landed = new Uint8Array(MAX_CLODS);
  /** Something holds it up (this step). */
  private readonly onSnow = new Uint8Array(MAX_CLODS);
  private readonly perClod: readonly (Float32Array | Uint8Array)[] = [
    this.x, this.y, this.wasX, this.wasY, this.speedX, this.speedY, this.radius, this.homeX, this.homeY,
    this.mark, this.age, this.still, this.clings, this.whole, this.bonds, this.held, this.creeps, this.fills, this.over, this.landed, this.onSnow,
  ];

  /** Clods at rest: where, how large, where their grain comes from, seconds since, and how far each sinks in (mm). */
  private laidCount = 0;
  private readonly laid = {
    x: new Float32Array(MAX_LAID),
    y: new Float32Array(MAX_LAID),
    radius: new Float32Array(MAX_LAID),
    homeX: new Float32Array(MAX_LAID),
    homeY: new Float32Array(MAX_LAID),
    age: new Float32Array(MAX_LAID),
    sinks: new Float32Array(MAX_LAID),
  };
  private readonly perLaid: readonly Float32Array[] = Object.values(this.laid);

  private bondCount = 0;
  private readonly bondA = new Uint16Array(MAX_BONDS);
  private readonly bondB = new Uint16Array(MAX_BONDS);
  private readonly bondLength = new Float32Array(MAX_BONDS);

  private lookupCols = 1;
  private lookupRows = 1;
  private first = new Int16Array(1);
  private readonly next = new Int16Array(MAX_CLODS);

  private grains = 0;
  private readonly grain = {
    x: new Float32Array(MAX_POWDER),
    y: new Float32Array(MAX_POWDER),
    speedX: new Float32Array(MAX_POWDER),
    speedY: new Float32Array(MAX_POWDER),
    size: new Float32Array(MAX_POWDER),
    sinks: new Float32Array(MAX_POWDER),
    age: new Float32Array(MAX_POWDER),
    life: new Float32Array(MAX_POWDER),
    own: new Float32Array(MAX_POWDER),
  };
  private readonly perGrain: readonly Float32Array[] = Object.values(this.grain);

  /** Where an edge has just been torn (mm), and how long ago (s). */
  private readonly torn = { x: new Float32Array(MAX_TRICKLES), y: new Float32Array(MAX_TRICKLES), age: new Float32Array(MAX_TRICKLES).fill(99), next: 0 };

  private readonly rng = createRng(6173);
  private width = 1;
  private height = 1;
  private time = 0;
  private owed = 0;
  private nextRadius = 1;
  /** Cells just cleared, one of a few picked at random. */
  private takenArea = 0;
  /** So much of it lay on the sill (mm²). */
  private takenDrift = 0;
  /** Of the snow of the drift: the share that a finger moving up carries along on it, and the share that tumbles over the sill. */
  private carried = 0;
  private spilt = 0;
  private takenCells = 0;
  private readonly takenX = new Float32Array(MAX_TAKEN);
  private readonly takenY = new Float32Array(MAX_TAKEN);
  private readonly take = (x: number, y: number, area: number, firm: number): void => {
    this.takenArea += area;
    // The drift tumbles over the sill, is carried up or bulges up beside the finger (`push()`); the crust breaks into clods.
    if (this.field.wasDrift(x, y)) {
      this.takenDrift += area;
      this.owed += area * (this.spilt + this.carried);
    } else this.owed += area * BRUSH.bulk[firm];
    const slot = this.takenCells++;
    const k = slot < MAX_TAKEN ? slot : Math.floor(this.rng() * (slot + 1));
    if (k >= MAX_TAKEN) return;
    this.takenX[k] = x;
    this.takenY[k] = y;
  };
  private readonly fingers: Fingertip[] = [];
  /** For each side: height of the lower end of the snow that was looked at last, and a piece that will let go there. */
  private readonly ends = [
    { bottom: -1, due: -1, chance: 1 },
    { bottom: -1, due: -1, chance: 1 },
  ];
  private lookIn = 0;
  private isLooking = false;
  private crumbles = false;
  private looksUntil = -1;
  private readonly impact = { x: 0, y: 0, strength: 0, wait: 0 };

  private readonly quad = new THREE.InstancedBufferGeometry();
  private readonly spot = perInstance(MAX_CLODS + MAX_LAID, 4);
  private readonly way = perInstance(MAX_CLODS + MAX_LAID, 4);
  private readonly clodBuffers = [this.spot, this.way];
  private readonly clodScene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly clodMaterial: THREE.ShaderMaterial;
  private readonly target: THREE.WebGLRenderTarget;
  private readonly box = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private readonly dust = new THREE.InstancedBufferGeometry();
  private readonly dustSpot = perInstance(MAX_POWDER, 4);
  private readonly dustState = perInstance(MAX_POWDER, 3);
  private readonly dustBuffers = [this.dustSpot, this.dustState];
  public readonly powderMaterial: THREE.ShaderMaterial;
  private compiled = false;

  constructor(shared: Record<string, THREE.IUniform>, private readonly field: SnowField) {
    this.target = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    });
    const corners = new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3);
    this.quad.setAttribute('position', corners);
    this.quad.setIndex([0, 1, 2, 2, 1, 3]);
    this.quad.setAttribute('aSpot', this.spot);
    this.quad.setAttribute('aWay', this.way);
    this.quad.instanceCount = 0;
    this.clodMaterial = new THREE.ShaderMaterial({
      vertexShader: CLOD_VERTEX,
      fragmentShader: CLOD_FRAGMENT,
      uniforms: { uPane: shared.uPane, uSize: shared.uSize, uNoiseTex: shared.uNoiseTex },
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    const clods = new THREE.Mesh(this.quad, this.clodMaterial);
    clods.frustumCulled = false;
    this.clodScene.add(clods);

    this.box.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
    this.box.setIndex([0, 1, 2, 2, 1, 3]);
    this.material = new THREE.ShaderMaterial({
      vertexShader: OUTSIDE_VERTEX,
      fragmentShader: LOOSE_FRAGMENT,
      uniforms: { ...shared, uClods: { value: this.target.texture }, uClodTexel: { value: new THREE.Vector2(1, 1) } },
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      // It touches the glass like the snow it comes from: the fog does not blur it (`WindowSnow`).
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      // Where only a little of it is there, the fog stays: it would show the dark pond instead of snow.
      blendEquationAlpha: THREE.ReverseSubtractEquation,
      blendSrcAlpha: THREE.SrcAlphaFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    this.mesh = new THREE.Mesh(this.box, this.material);
    this.mesh.frustumCulled = false;

    this.dust.setAttribute('position', corners);
    this.dust.setIndex([0, 1, 2, 2, 1, 3]);
    this.dust.setAttribute('aSpot', this.dustSpot);
    this.dust.setAttribute('aState', this.dustState);
    this.dust.instanceCount = 0;
    this.powderMaterial = new THREE.ShaderMaterial({
      vertexShader: POWDER_VERTEX,
      fragmentShader: POWDER_FRAGMENT,
      uniforms: shared,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.powder = new THREE.Mesh(this.dust, this.powderMaterial);
    this.powder.frustumCulled = false;
  }

  public resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.lookupCols = Math.ceil(width / LOOKUP) + 2;
    this.lookupRows = Math.ceil(height / LOOKUP) + 4;
    this.first = new Int16Array(this.lookupCols * this.lookupRows);
    this.clear();
  }

  /** Size of the map (texels). */
  public setMapSize(width: number, height: number): void {
    this.target.setSize(width, height);
    (this.material.uniforms.uClodTexel.value as THREE.Vector2).set(1 / width, 1 / height);
  }

  public clear(): void {
    this.count = this.bondCount = this.grains = this.laidCount = 0;
    this.owed = 0;
    this.crumbles = false;
    for (const finger of this.fingers) finger.leftOf = finger.rightOf = 0;
    this.nextRadius = this.anyRadius();
    this.looksUntil = -1;
    this.torn.age.fill(99);
    for (const end of this.ends) {
      end.bottom = end.due = -1;
      end.chance = 1;
    }
  }

  /** How many clods there are. */
  public get clods(): number {
    return this.count;
  }

  /** Is there anything to do at all? */
  public get busy(): boolean {
    return this.count > 0 || this.grains > 0 || this.laidCount > 0 || this.time < this.looksUntil;
  }

  // ---- Coming loose --------------------------------------------------------------------------

  /** Most clods are small, a few are not. */
  private anyRadius(): number {
    const [min, max] = BRUSH.clod;
    return min + (max - min) * this.rng() ** 1.7;
  }

  private add(x: number, y: number, radius: number, speedX: number, speedY: number): number {
    if (this.count >= MAX_CLODS) return -1;
    const i = this.count++;
    this.x[i] = this.wasX[i] = this.homeX[i] = x;
    this.y[i] = this.wasY[i] = this.homeY[i] = y;
    this.speedX[i] = speedX;
    this.speedY[i] = speedY;
    this.radius[i] = radius;
    this.mark[i] = this.rng();
    this.fills[i] = 1;
    this.age[i] = this.still[i] = this.whole[i] = this.held[i] = this.creeps[i] = 0;
    this.bonds[i] = this.onSnow[i] = this.over[i] = this.landed[i] = 0;
    const [least, most] = BRUSH.sticksSec;
    this.clings[i] = radius < BRUSH.sticksTo && this.rng() < BRUSH.sticks ? least + (most - least) * this.rng() ** 2 : -1;
    return i;
  }

  /** The last one takes its place. */
  private remove(i: number): void {
    const last = --this.count;
    for (const list of this.perClod) list[i] = list[last];
    for (let b = this.bondCount - 1; b >= 0; b--) {
      if (this.bondA[b] === i || this.bondB[b] === i) this.breakBond(b, i);
      else {
        if (this.bondA[b] === last) this.bondA[b] = i;
        if (this.bondB[b] === last) this.bondB[b] = i;
      }
    }
  }

  /** `gone`: a clod that no longer counts its bonds. */
  private breakBond(b: number, gone = -1): void {
    const one = this.bondA[b];
    const other = this.bondB[b];
    if (one !== gone && this.bonds[one] > 0) this.bonds[one]--;
    if (other !== gone && this.bonds[other] > 0) this.bonds[other]--;
    const last = --this.bondCount;
    this.bondA[b] = this.bondA[last];
    this.bondB[b] = this.bondB[last];
    this.bondLength[b] = this.bondLength[last];
  }

  /** What has just been cleared becomes clods. Those that go over the sill drop where they lay, and are only drawn along a little. */
  private crumble(finger: Fingertip): void {
    if (this.takenCells === 0) return;
    const cells = Math.min(this.takenCells, MAX_TAKEN);
    const { rng } = this;
    const falls = this.spilt * this.takenDrift;
    const stirred = falls + this.carried * this.takenDrift + (this.takenArea - this.takenDrift) * BRUSH.bulk[PACKED_SNOW];
    const goesOver = falls / Math.max(stirred, 1e-6);
    for (let k = 0; k < 24; k++) {
      const over = rng() < goesOver;
      const area = Math.PI * this.nextRadius * this.nextRadius * (over ? 1.8 : 1);
      if (this.owed < area) break;
      this.owed -= area;
      const from = Math.floor(rng() * cells);
      const follows = over ? 0.15 + 0.3 * rng() : 0.35 + 0.5 * rng();
      const i = this.add(
        this.takenX[from] + (rng() - 0.5) * 0.8,
        this.takenY[from] + (rng() - 0.5) * 0.8,
        // What falls off the sill falls in lumps.
        this.nextRadius * (over ? 1.35 : 1),
        finger.speedX * follows + (rng() - 0.5) * 36,
        Math.max(finger.speedY * follows, over ? -30 : -400) + (rng() - 0.5) * 36,
      );
      if (i >= 0 && over) this.over[i] = 1;
      this.nextRadius = this.anyRadius();
    }
    const puff = this.takenArea * BRUSH.powder;
    for (let k = Math.floor(puff + rng()); k > 0; k--) {
      const from = Math.floor(rng() * cells);
      this.blow(this.takenX[from], this.takenY[from], 1.6, finger.speedX * 0.6, finger.speedY * 0.6 - 20, 80);
    }
    // What stays goes to where the finger pushes it: in front of it, or to both sides when it moves up or down.
    const stays = this.takenDrift * (1 - this.spilt - this.carried);
    const speed = Math.hypot(finger.speedX, finger.speedY);
    const right = 0.5 + 0.5 * (speed > 1 ? finger.speedX / speed : 0);
    finger.leftOf += stays * (1 - right);
    finger.rightOf += stays * right;
  }

  /** The drift bulges up beside a finger by as much as it has pushed there. */
  private push(finger: Fingertip): void {
    const { rng } = this;
    const wide = BRUSH.bulge * (0.85 + 0.3 * rng());
    for (let side = -1; side <= 1; side += 2) {
      const area = side < 0 ? finger.leftOf : finger.rightOf;
      if (area < 0.4) continue;
      // Where the frame leaves no room, it comes loose again.
      if (!this.field.heap(finger.x + side * (finger.radius + 1.2), side, area, wide)) this.owed += area;
      if (side < 0) finger.leftOf = 0;
      else finger.rightOf = 0;
    }
  }

  /** Snow has been torn off below this point: some of what is left there goes on trickling. */
  private tear(x: number, y: number): void {
    const { torn } = this;
    torn.x[torn.next] = x;
    torn.y[torn.next] = y;
    torn.age[torn.next] = 0;
    torn.next = (torn.next + 1) % MAX_TRICKLES;
  }

  private trickle(dt: number): void {
    const { torn, rng, field } = this;
    for (let k = 0; k < MAX_TRICKLES; k++) {
      if (torn.age[k] > BRUSH.tricklesSec * 5) continue;
      torn.age[k] += dt;
      if (rng() > dt * BRUSH.trickles * 1.5 * Math.exp(-torn.age[k] / BRUSH.tricklesSec)) continue;
      // Down from the lowest snow there is above the gap.
      const x = torn.x[k] + (rng() - 0.5) * 1.6;
      let y = torn.y[k] + 2.5;
      while (y > torn.y[k] - 4 && field.near(x, y) <= 0) y -= 0.6;
      if (field.near(x, y) <= 0 || field.near(x, y + 1.8) > 0) continue;
      if (rng() < 0.22) this.add(x, y + 0.5, 0.42 + 0.3 * rng() ** 2, 0, 20);
      for (let n = 0; n < 3; n++) this.blow(x, y + 0.4, 0.6, 0, 25, 25);
    }
  }

  /** A grain of powder, a crumb or a breath of dust flies up. */
  private blow(x: number, y: number, wide: number, speedX: number, speedY: number, scatter: number): void {
    const { rng, grain } = this;
    // Once there are as many as there can be, one makes room for another.
    const i = this.grains < MAX_POWDER ? this.grains++ : Math.floor(rng() * MAX_POWDER);
    const toward = rng() * 2 * Math.PI;
    const fast = scatter * rng();
    grain.x[i] = x + (rng() - 0.5) * wide * 2;
    grain.y[i] = y + (rng() - 0.5) * wide * 2;
    grain.speedX[i] = speedX * (0.4 + 0.8 * rng()) + Math.cos(toward) * fast;
    grain.speedY[i] = speedY * (0.4 + 0.8 * rng()) + Math.sin(toward) * fast;
    const kind = rng();
    const large = rng() ** 3;
    if (kind < BRUSH.dust.share) {
      grain.size[i] = lerp(BRUSH.dust.radius[0], BRUSH.dust.radius[1], rng());
      grain.sinks[i] = BRUSH.sinks[0] * (0.8 + 1.2 * rng());
    } else if (kind < BRUSH.dust.share + BRUSH.crumbs.share) {
      grain.size[i] = lerp(BRUSH.crumbs.radius[0], BRUSH.crumbs.radius[1], large);
      grain.sinks[i] = lerp(BRUSH.crumbs.falls[0], BRUSH.crumbs.falls[1], large * 0.6 + 0.4 * rng());
    } else {
      grain.size[i] = lerp(0.055, 0.15, large);
      grain.sinks[i] = lerp(BRUSH.sinks[0], BRUSH.sinks[1], large * 0.5 + 0.5 * rng());
    }
    grain.age[i] = 0;
    grain.life[i] = 0.5 + 1.9 * rng();
    grain.own[i] = rng();
  }

  // ---- Pieces that lose their hold -----------------------------------------------------------

  /** Is there snow at the frame itself, at this height? */
  private heldAt(side: number, y: number): boolean {
    return this.field.near(side === 0 ? 0.6 : this.width - 0.6, y) > 0.7;
  }

  /** A cell of snow (mm²) that nothing holds up any more crumbles where it hangs. */
  private readonly fall = (x: number, y: number, area: number, firm: number): void => {
    const isDrift = this.field.wasDrift(x, y);
    this.owed += area * (isDrift ? 1 : BRUSH.bulk[firm]);
    const wants = Math.PI * this.nextRadius * this.nextRadius;
    if (this.owed < wants) return;
    this.owed -= wants;
    const i = this.add(x, y, this.nextRadius, (this.rng() - 0.5) * 20, 10 * this.rng());
    if (i >= 0 && isDrift && this.rng() < BRUSH.cavesOver) this.over[i] = 1;
    this.nextRadius = this.anyRadius();
  };

  /** Looks up each side for snow with nothing under it, and makes up its mind when it lets go. */
  private look(mild: number): void {
    const { field, rng } = this;
    for (let side = 0; side < 2; side++) {
      const end = this.ends[side];
      if (end.due >= 0) continue;
      let bare = 0;
      for (let y = this.height - 1; y > 8; y -= 1) {
        if (!this.heldAt(side, y)) {
          if (field.isBare(side === 0 ? 0.6 : this.width - 0.6, y)) bare++;
          continue;
        }
        const enough = bare >= BRUSH.gap;
        bare = 0;
        if (!enough || Math.abs(y - end.bottom) < 2.5) continue;
        // Decided once for each edge.
        end.bottom = y;
        const chance = lerp(BRUSH.letsGo[0], BRUSH.letsGo[1], mild) * end.chance;
        end.chance *= BRUSH.next;
        if (rng() < chance) end.due = this.time + lerp(BRUSH.holds[0], BRUSH.holds[1], rng());
        break;
      }
    }
  }

  /** The snow above a gap comes off in one piece, from its lower end on. */
  private letGo(side: number, host: BrushHost): void {
    const bottom = this.ends[side].bottom + 1;
    const [least, most] = BRUSH.piece;
    const long = least + (most - least) * this.rng();
    let top = bottom;
    while (top > 6 && bottom - top < long && this.heldAt(side, top - 1)) top -= 1;
    if (bottom - top < 4 || !this.comeOff(side, top, bottom, 0)) return;
    host.slides(side === 0 ? 0 : this.width, bottom - top);
  }

  /**
   * The snow between two heights comes off one side as a piece: it creeps for so long (s), then it
   * slides down and breaks up where it lands. Returns whether there was any.
   */
  public comeOff(side: number, top: number, bottom: number, creepSec: number): boolean {
    const { field, rng, width } = this;
    const wide = SLIDE.wide;
    const seed = rng() * 60;
    const edge = (x: number): number => 1.5 * dirtOn(x * 0.7 + seed, seed);
    const start = this.count;
    // Packed like cells in a honeycomb.
    const rowRoom = PIECE_ROOM * 0.866;
    for (let row = 0; row * rowRoom < bottom - top + 5; row++) {
      const y = bottom + 2.5 - row * rowRoom;
      for (let col = 0; col * PIECE_ROOM < wide; col++) {
        const inward = (col + (row % 2) * 0.5) * PIECE_ROOM + 0.2;
        const x = side === 0 ? inward : width - inward;
        const deep = Math.min(field.depthAt(x, y), y - top - edge(x));
        if (deep < 0.25) continue;
        const i = this.add(x + (rng() - 0.5) * 0.24, y + (rng() - 0.5) * 0.24, PIECE_CLOD * (0.92 + 0.16 * rng()), 0, 0);
        if (i < 0) break;
        this.whole[i] = 1;
        this.clings[i] = -1;
        // The crack runs up from below, faster than the eye can follow: the plate goes as a whole.
        this.held[i] = 0.16 + (bottom - y) / 420 + creepSec;
        this.creeps[i] = creepSec;
        this.fills[i] = PIECE_FILLS;
        if (rng() < SLIDE.overSill) this.over[i] = 1;
      }
    }
    if (this.count === start) return false;
    for (let a = start; a < this.count; a++) {
      for (let b = a + 1; b < this.count && this.bondCount < MAX_BONDS; b++) {
        const far = Math.hypot(this.x[a] - this.x[b], this.y[a] - this.y[b]);
        if (far > PIECE_ROOM * 1.32) continue;
        this.bondA[this.bondCount] = a;
        this.bondB[this.bondCount] = b;
        this.bondLength[this.bondCount++] = far;
        this.bonds[a]++;
        this.bonds[b]++;
      }
    }
    field.tearOff(side, top, bottom, wide, edge);
    for (let k = 0; k < 9; k++) this.tear(side === 0 ? k : width - k, top + edge(side === 0 ? k : width - k));
    for (let k = 0; k < 40; k++) {
      const x = 7 * rng();
      this.blow(side === 0 ? x : width - x, k < 26 ? top + 1 : bottom, 1, 0, 0, 60);
    }
    this.looksUntil = this.time + 3 + creepSec;
    return true;
  }

  /** The wind blows a grain off the crest of the drift (mm/s). */
  public smoke(x: number, y: number, wind: number): void {
    this.blow(x, y - 0.4, 0.7, wind * 0.09, -26, 34);
  }

  // ---- Moving --------------------------------------------------------------------------------

  /** `wind`: across the pane (mm/s). `mild`: 0 hard frost .. 1 the sun is out. `tips`: fingers on the glass. */
  public step(dt: number, tips: readonly Plough[], radius: number, wind: number, mild: number, host: BrushHost): void {
    let farthest = 0;
    let any = false;
    for (let k = 0; k < tips.length; k++) {
      const tip = tips[k];
      const finger = (this.fingers[k] ??= { down: false, x: 0, y: 0, atX: 0, atY: 0, gone: 0, speedX: 0, speedY: 0, pressed: 0, radius: 0, leftOf: 0, rightOf: 0 });
      if (!finger.down) finger.gone = finger.pressed = 0;
      finger.down = tip.down;
      if (!tip.down) continue;
      any = true;
      finger.x = finger.atX = tip.fromX;
      finger.y = finger.atY = tip.fromY;
      farthest = Math.max(farthest, Math.hypot(tip.toX - tip.fromX, tip.toY - tip.fromY));
    }
    for (let k = tips.length; k < this.fingers.length; k++) this.fingers[k].down = false;
    if (dt <= 0 || (!any && !this.busy)) return;

    const steps = clamp(Math.max(Math.ceil(dt / STEP), Math.ceil(farthest / (radius * 0.3))), 1, 14);
    const h = dt / steps;
    let brushed = 0;
    for (let s = 1; s <= steps; s++) {
      this.time += h;
      for (let k = 0; k < tips.length; k++) {
        const finger = this.fingers[k];
        if (!finger.down) continue;
        const tip = tips[k];
        const x = lerp(tip.fromX, tip.toX, s / steps);
        const y = lerp(tip.fromY, tip.toY, s / steps);
        // Snow in a hurry keeps its speed, but nothing is as fast as a flick of the finger.
        const speed = Math.hypot(x - finger.x, y - finger.y) / h;
        const share = speed > 0 ? Math.min(speed, 900) / speed / h : 0;
        finger.speedX = (x - finger.x) * share;
        finger.speedY = (y - finger.y) * share;
        finger.x = x;
        finger.y = y;
        // It digs itself in as it slides: it never stamps out a hole all at once.
        finger.pressed = Math.min(finger.pressed + (speed * h) / (radius * BRUSH.digsIn[0]) + h / BRUSH.digsIn[1], 1);
        finger.radius = radius * lerp(BRUSH.digsIn[2], 1, smoothstep(finger.pressed, 0, 1));
        const moved = Math.hypot(x - finger.atX, y - finger.atY);
        if (moved < 0.45 && s < steps) continue;
        if (this.nearSnow(finger.atX, finger.atY, x, y, finger.radius) || this.field.isSmeared(x, y)) {
          this.takenArea = this.takenDrift = this.takenCells = 0;
          const up = Math.max(-finger.speedY / Math.max(Math.hypot(finger.speedX, finger.speedY), 1), 0);
          this.carried = BRUSH.carries * up;
          this.spilt = BRUSH.overSill * (1 - this.carried);
          this.field.brush(finger.atX, finger.atY, x, y, finger.gone, finger.radius, this.take);
          this.crumble(finger);
          if (this.takenArea > 0) {
            brushed += this.takenArea;
            for (let n = 0; n < 3; n++) this.tear(x + (n - 1) * finger.radius * 0.6, y - finger.radius * (n === 1 ? 1 : 0.8));
            for (const end of this.ends) end.chance = 1;
            this.looksUntil = this.time + 2;
          }
        }
        finger.gone += moved;
        finger.atX = x;
        finger.atY = y;
      }
      this.move(h);
    }
    for (const finger of this.fingers) if (finger.leftOf + finger.rightOf > 0) this.push(finger);
    if (brushed > 0) host.brushed(brushed / dt);

    this.lookIn -= dt;
    if (this.lookIn <= 0 && this.time < this.looksUntil) {
      this.look(mild);
      this.isLooking = this.crumbles || !this.isLooking;
      if (this.isLooking) this.crumbles = this.field.weigh(this.fall);
      else this.field.slump();
      // Where it caves in, bit after bit follows.
      this.lookIn = this.crumbles ? 0.045 : 0.16;
    }
    for (let side = 0; side < 2; side++) {
      const end = this.ends[side];
      if (end.due < 0 || this.time < end.due) continue;
      end.due = -1;
      this.letGo(side, host);
    }
    this.settle(dt, host);
    this.sink(dt);
    this.trickle(dt);
    this.drift(dt, wind);
  }

  private nearSnow(x0: number, y0: number, x1: number, y1: number, radius: number): boolean {
    for (let k = 0; k < 9; k++) {
      const reach = k === 8 ? 0 : radius + 1;
      const x = Math.cos(k * 0.7854) * reach;
      const y = Math.sin(k * 0.7854) * reach;
      if (this.field.near(x1 + x, y1 + y) > -1 || this.field.near((x0 + x1) / 2 + x, (y0 + y1) / 2 + y) > -1) return true;
    }
    return false;
  }

  private move(h: number): void {
    const { x, y, wasX, wasY, speedX, speedY, whole, held, bonds, age, clings } = this;
    for (let i = 0; i < this.count; i++) {
      age[i] += h;
      wasX[i] = x[i];
      wasY[i] = y[i];
      this.onSnow[i] = 0;
      whole[i] = bonds[i] > 1 ? whole[i] : Math.max(whole[i] - h * 4, 0);
      if (held[i] > 0) {
        // It gives by a hair, sticks, and gives again, before it goes.
        held[i] -= h;
        speedX[i] = 0;
        speedY[i] = held[i] < 0.12 ? 9 : this.creepAt(age[i], this.creeps[i]);
      } else if (clings[i] > 0 && age[i] > 0.12 && Math.hypot(speedX[i], speedY[i]) < 50) {
        clings[i] -= h;
        speedX[i] = speedY[i] = 0;
        continue;
      } else {
        // The glass holds more here, less there: a stream of snow is drawn out as it falls.
        const holds = 0.72 + 0.7 * this.mark[i];
        const drag = lerp((BRUSH.drag * holds) / Math.sqrt(Math.max(this.radius[i], 0.35)), BRUSH.pieceDrag, whole[i]);
        speedY[i] += BRUSH.pull * h;
        const slows = 1 / (1 + drag * h);
        speedX[i] *= slows;
        speedY[i] *= slows;
      }
      x[i] += speedX[i] * h;
      y[i] += speedY[i] * h;
    }
    this.sortIn();
    for (let round = 0; round < 2; round++) {
      // A plate of packed snow is stiff.
      this.pullBonds();
      this.pullBonds();
      this.press();
      this.meetFingers(h);
      this.meetSnow(h);
    }
    for (let i = 0; i < this.count; i++) {
      if (clings[i] > 0 && speedX[i] === 0 && speedY[i] === 0 && x[i] === wasX[i] && y[i] === wasY[i]) continue;
      speedX[i] = (x[i] - wasX[i]) / h;
      speedY[i] = (y[i] - wasY[i]) / h;
      const fast = Math.hypot(speedX[i], speedY[i]);
      if (fast > 900) {
        speedX[i] *= 900 / fast;
        speedY[i] *= 900 / fast;
      }
      if (fast > 60) clings[i] = this.age[i] > 0.5 ? -1 : clings[i];
    }
    this.cling(h);
  }

  /** By fits and starts, a little faster each time (mm/s): the whole piece at once. */
  private creepAt(age: number, sec: number): number {
    if (sec <= 0 || age > sec) return 0;
    const t = age / sec;
    return ((2 * SLIDE.creep) / sec) * t * (1 + 0.95 * Math.sin(age * 7.5));
  }

  private sortIn(): void {
    this.first.fill(-1);
    for (let i = 0; i < this.count; i++) {
      const cell = this.cellOf(this.x[i], this.y[i]);
      this.next[i] = this.first[cell];
      this.first[cell] = i;
    }
  }

  private cellOf(x: number, y: number): number {
    const col = clamp(Math.floor(x / LOOKUP) + 1, 0, this.lookupCols - 1);
    const row = clamp(Math.floor(y / LOOKUP) + 1, 0, this.lookupRows - 1);
    return row * this.lookupCols + col;
  }

  /** Calls `meet` for each two clods that may touch. */
  private pairs(meet: (a: number, b: number) => void): void {
    const { lookupCols, lookupRows, first, next } = this;
    for (let row = 0; row < lookupRows; row++) {
      for (let col = 0; col < lookupCols; col++) {
        const cell = row * lookupCols + col;
        for (let a = first[cell]; a >= 0; a = next[a]) {
          for (let b = next[a]; b >= 0; b = next[b]) meet(a, b);
          if (col + 1 < lookupCols) for (let b = first[cell + 1]; b >= 0; b = next[b]) meet(a, b);
          if (row + 1 >= lookupRows) continue;
          for (let c = Math.max(col - 1, 0); c <= Math.min(col + 1, lookupCols - 1); c++) {
            for (let b = first[cell + lookupCols + c - col]; b >= 0; b = next[b]) meet(a, b);
          }
        }
      }
    }
  }

  private pullBonds(): void {
    const { x, y } = this;
    for (let k = this.bondCount - 1; k >= 0; k--) {
      const a = this.bondA[k];
      const b = this.bondB[k];
      const dx = x[b] - x[a];
      const dy = y[b] - y[a];
      const far = Math.max(Math.hypot(dx, dy), 1e-4);
      const off = far - this.bondLength[k];
      if (Math.abs(off) > this.bondLength[k] * BRUSH.tears * (0.7 + 0.6 * this.mark[a])) {
        this.breakBond(k);
        if (this.rng() < 0.7) this.blow((x[a] + x[b]) / 2, (y[a] + y[b]) / 2, 0.4, this.speedX[a] * 0.6, this.speedY[a] * 0.6, 70);
        continue;
      }
      // What still holds on to the glass does not follow.
      const heldA = this.held[a] > 0.12 ? 0 : 1;
      const heldB = this.held[b] > 0.12 ? 0 : 1;
      if (heldA + heldB === 0) continue;
      const push = (off / far / (heldA + heldB)) * 0.9;
      x[a] += dx * push * heldA;
      y[a] += dy * push * heldA;
      x[b] -= dx * push * heldB;
      y[b] -= dy * push * heldB;
    }
  }

  private press(): void {
    this.pairs(this.pressPair);
  }

  /** Two clods give way to each other. */
  private readonly pressPair = (a: number, b: number): void => {
    const { x, y, radius } = this;
    if (this.over[a] !== this.over[b]) return;
    const dx = x[b] - x[a];
    const dy = y[b] - y[a];
    // They are no marbles: they sit into each other.
    const room = (radius[a] + radius[b]) * 0.74;
    const far2 = dx * dx + dy * dy;
    if (far2 >= room * room) return;
    // Crumbs that stick to the glass are swept along by larger ones, and hold nothing up.
    if (radius[a] > BRUSH.sticksTo) this.clings[b] = -1;
    if (radius[b] > BRUSH.sticksTo) this.clings[a] = -1;
    const far = Math.max(Math.sqrt(far2), 1e-3);
    const heavyA = radius[a] * radius[a];
    const heavyB = radius[b] * radius[b];
    const push = ((room - far) / far) * 0.55;
    const shareA = this.held[a] > 0.12 ? 0 : this.held[b] > 0.12 ? 1 : heavyB / (heavyA + heavyB);
    const shareB = this.held[b] > 0.12 ? 0 : this.held[a] > 0.12 ? 1 : heavyA / (heavyA + heavyB);
    x[a] -= dx * push * shareA;
    y[a] -= dy * push * shareA;
    x[b] += dx * push * shareB;
    y[b] += dy * push * shareB;
    this.onSnow[a] |= this.onSnow[b] & 1 && dy > 0 ? 1 : 0;
    this.onSnow[b] |= this.onSnow[a] & 1 && dy < 0 ? 1 : 0;
  };

  /** Damp snow clings: what touches takes on each other's speed. */
  private cling(h: number): void {
    this.clingShare = 1 - (1 - BRUSH.cling) ** (h / STEP);
    this.pairs(this.clingPair);
  }
  private clingShare = 0;
  private readonly clingPair = (a: number, b: number): void => {
    const { x, y, speedX, speedY, radius, clings } = this;
    if (this.over[a] !== this.over[b]) return;
    const reach = (radius[a] + radius[b]) * 0.96;
    const dx = x[b] - x[a];
    const dy = y[b] - y[a];
    if (dx * dx + dy * dy > reach * reach || this.held[a] > 0 || this.held[b] > 0 || clings[a] > 0 || clings[b] > 0) return;
    const heavyA = radius[a] * radius[a];
    const heavyB = radius[b] * radius[b];
    // It is brittle: what is drawn apart fast comes apart, all the more once it falls freely.
    const apart = Math.hypot(speedX[b] - speedX[a], speedY[b] - speedY[a]);
    const falls = Math.min(speedY[a], speedY[b]);
    const share = (this.clingShare * Math.max(1 - apart / 150, 0) * (1 - 0.8 * smoothstep(falls, 70, 240))) / (heavyA + heavyB);
    const vx = (speedX[b] - speedX[a]) * share;
    const vy = (speedY[b] - speedY[a]) * share;
    speedX[a] += vx * heavyB;
    speedY[a] += vy * heavyB;
    speedX[b] -= vx * heavyA;
    speedY[b] -= vy * heavyA;
  };

  /** A finger is solid: snow is pushed out from under it, the shortest way, and goes along with it. */
  private meetFingers(h: number): void {
    const { x, y, wasX, wasY, clings } = this;
    for (const finger of this.fingers) {
      if (!finger.down) continue;
      const { radius } = finger;
      // It pushes, it does not explode.
      const most = (Math.hypot(finger.speedX, finger.speedY) + BRUSH.pushes) * h;
      for (let i = 0; i < this.count; i++) {
        // What tumbles over the sill has the finger behind it.
        if (this.over[i] === 1) continue;
        const dx = x[i] - finger.x;
        const dy = y[i] - finger.y;
        const room = radius * 0.94 + this.radius[i] * 0.55;
        const far2 = dx * dx + dy * dy;
        if (far2 >= room * room) continue;
        const far = Math.max(Math.sqrt(far2), 1e-3);
        this.held[i] = 0;
        clings[i] = -1;
        this.still[i] = 0;
        const push = Math.min(room - far, most) / far;
        x[i] += dx * push;
        y[i] += dy * push;
        // It drags along the skin.
        const alongX = finger.speedX * h - (x[i] - wasX[i]);
        const alongY = finger.speedY * h - (y[i] - wasY[i]);
        const out = (alongX * dx + alongY * dy) / far;
        x[i] += (alongX - (out * dx) / far) * BRUSH.grip;
        y[i] += (alongY - (out * dy) / far) * BRUSH.grip;
        // Clods in front of a finger roll over: their grain runs on through them.
        const rolls = 0.35;
        this.homeX[i] -= (x[i] - wasX[i]) * rolls * (1 - this.whole[i]) * 0.5;
        this.homeY[i] -= (y[i] - wasY[i]) * rolls * (1 - this.whole[i]) * 0.5;
      }
    }
  }

  /** Snow that lies still holds up what falls on it. */
  private meetSnow(h: number): void {
    const { field, x, y, wasX, wasY, radius } = this;
    for (let i = 0; i < this.count; i++) {
      // The snow a piece has come out of is no obstacle to it.
      if (this.held[i] > 0 || this.over[i] === 1 || field.near(x[i], y[i]) < -2) continue;
      const deep = field.depthAt(x[i], y[i]) + radius[i] * 0.35;
      if (deep <= 0) continue;
      const e = 0.7;
      let nx = field.depthAt(x[i] - e, y[i]) - field.depthAt(x[i] + e, y[i]);
      let ny = field.depthAt(x[i], y[i] - e) - field.depthAt(x[i], y[i] + e);
      const steep = Math.hypot(nx, ny);
      if (steep < 0.05) {
        nx = 0;
        ny = -1;
      } else {
        nx /= steep;
        ny /= steep;
      }
      const into = -((x[i] - wasX[i]) * nx + (y[i] - wasY[i]) * ny);
      const intoSpeed = into / h;
      // It stops there. Where the snow itself has risen under it, it is lifted along as slowly as one sees
      // that snow rise: thrown out in one go, whole heaps would jump each time something lands beside them.
      const out = Math.min(deep, Math.max(into, 0) + BRUSH.grows * 1.5 * h);
      if (intoSpeed > 90 && ny < -0.3) {
        this.hits(x[i], y[i], intoSpeed, radius[i]);
        // It bounces, and some of it goes on over the edge of the sill.
        if (this.landed[i] === 0 && field.wasDrift(x[i], y[i] + radius[i] + 1) && this.rng() < BRUSH.tumbles) {
          this.over[i] = 1;
          continue;
        }
        this.landed[i] = 1;
      }
      x[i] += nx * out;
      y[i] += ny * out;
      // Snow on snow hardly slides.
      const moveX = x[i] - wasX[i];
      const moveY = y[i] - wasY[i];
      const along = moveX * -ny + moveY * nx;
      const holds = ny < -0.35 ? 0.42 : 0.05;
      x[i] -= -ny * along * holds;
      y[i] -= nx * along * holds;
      if (ny < -0.35) this.onSnow[i] = 1;
    }
  }

  private hits(x: number, y: number, speed: number, radius: number): void {
    const { impact } = this;
    const hard = (speed / 350) * radius * radius * 0.16;
    if (hard > 0.05 && this.rng() < 0.5) this.blow(x, y, 1, 0, -30, 100);
    impact.strength = Math.min(impact.strength + hard, 1);
    impact.x = x;
    impact.y = y;
  }

  /** What lies still becomes part of the snow under it, or melts on the glass; what has fallen out of view is gone. */
  private settle(dt: number, host: BrushHost): void {
    const { x, y, speedX, speedY, radius, still, age, rng } = this;
    for (let i = this.count - 1; i >= 0; i--) {
      if (y[i] > this.height + 8 || x[i] < -9 || x[i] > this.width + 9 || !(radius[i] > 0)) {
        this.remove(i);
        continue;
      }
      const fast = Math.hypot(speedX[i], speedY[i]);
      still[i] = fast < 22 && this.held[i] <= 0 ? still[i] + dt : 0;
      if (this.onSnow[i] && still[i] > 0.14 + 0.25 * this.mark[i]) {
        this.lay(i);
        this.remove(i);
        continue;
      }
      if (!this.onSnow[i] && still[i] > 0.5 && radius[i] < 1 && this.clings[i] > 0) {
        // On bare glass a crumb melts where it sticks.
        radius[i] -= dt * 0.035;
        if (radius[i] < 0.2) {
          host.melted(x[i], y[i], 0.05);
          this.remove(i);
          continue;
        }
      }
      // A clod sheds grains as it falls, and loses crumbs.
      if (fast > 90 && this.held[i] <= 0) {
        const sheds = BRUSH.sheds * dt * radius[i] * Math.min(fast / 300, 1) * (1 - 0.7 * this.whole[i]);
        if (rng() < sheds) this.blow(x[i], y[i] - radius[i] * 0.6, radius[i], speedX[i] * 0.7, speedY[i] * 0.65, 45);
      }
      if (fast > 130 && radius[i] > 0.85 && this.whole[i] < 0.1 && rng() < dt * 2.6 * radius[i]) {
        const crumb = 0.3 + 0.28 * rng();
        const side = rng() < 0.5 ? -1 : 1;
        const c = this.add(x[i] + side * radius[i] * 0.9, y[i] - radius[i] * 0.4, crumb, speedX[i] + side * 55 * rng(), speedY[i] * 0.75);
        if (c >= 0) {
          this.over[c] = this.over[i];
          this.homeX[c] = this.homeX[i] + side;
          this.homeY[c] = this.homeY[i];
        }
        radius[i] = Math.sqrt(Math.max(radius[i] * radius[i] - crumb * crumb * 1.3, 0.16));
        this.blow(x[i], y[i], radius[i], speedX[i] * 0.5, speedY[i] * 0.5, 50);
      }
      // Pressed together long enough, two are one.
      if (age[i] > 0.25 && fast < 220 && radius[i] < 0.75 && this.whole[i] === 0) this.pressInto(i);
    }
    const { impact } = this;
    impact.wait -= dt;
    if (impact.strength > 0.12 && impact.wait <= 0) {
      host.landed(impact.x, impact.y, impact.strength);
      impact.strength = 0;
      impact.wait = 0.11;
    }
    impact.strength *= Math.exp(-dt * 9);
  }

  /** It has come to rest: from now on the snow under it rises, and it sinks in. */
  private lay(i: number): void {
    const { field, laid } = this;
    const x = this.x[i];
    const y = this.y[i];
    const radius = this.radius[i] * this.fills[i];
    const over = field.height - field.driftAt(x) - y;
    const isOnDrift = over > -radius * 2 && over < radius * 2;
    // On the drift it becomes part of one mound, anywhere else it stays a lump.
    if (isOnDrift) field.strew(x, Math.PI * radius * radius * BRUSH.settles, radius * BRUSH.spreads + 1.4);
    else field.pile(x, y, radius);
    if (this.laidCount >= MAX_LAID) return;
    const k = this.laidCount++;
    laid.x[k] = x;
    laid.y[k] = y;
    laid.radius[k] = this.radius[i];
    laid.homeX[k] = this.homeX[i];
    laid.homeY[k] = this.homeY[i];
    laid.age[k] = 0;
    laid.sinks[k] = isOnDrift ? Math.max(over, 0) + radius * 1.2 : 0;
  }

  /** Clods at rest sink in, and are gone once they are one with the snow round them (at once where a finger comes by). */
  private sink(dt: number): void {
    const { laid } = this;
    for (let k = this.laidCount - 1; k >= 0; k--) {
      laid.age[k] += dt;
      if (laid.age[k] < BRUSH.sinksSec && !this.isUnderFinger(laid.x[k], laid.y[k])) continue;
      const last = --this.laidCount;
      for (const list of this.perLaid) list[k] = list[last];
    }
  }

  private isUnderFinger(x: number, y: number): boolean {
    for (const finger of this.fingers) if (finger.down && (x - finger.x) ** 2 + (y - finger.y) ** 2 < finger.radius ** 2) return true;
    return false;
  }

  /** Fingers make snowballs: a small clod held tight against a larger one becomes part of it. */
  private pressInto(i: number): void {
    const cell = this.cellOf(this.x[i], this.y[i]);
    for (let b = this.first[cell]; b >= 0 && b < this.count; b = this.next[b]) {
      if (b === i || this.over[b] !== this.over[i] || this.radius[b] < this.radius[i] || this.radius[b] > BRUSH.pressed || this.whole[b] > 0) continue;
      const far = Math.hypot(this.x[b] - this.x[i], this.y[b] - this.y[i]);
      if (far > this.radius[b] * 0.8) continue;
      this.radius[b] = Math.min(Math.sqrt(this.radius[b] ** 2 + this.radius[i] ** 2 * 0.8), BRUSH.pressed);
      // Only a crumb is light enough to stick to the glass.
      if (this.radius[b] > BRUSH.sticksTo) this.clings[b] = -1;
      this.remove(i);
      return;
    }
  }

  /** Powder is so light that it goes where the air goes. */
  private drift(dt: number, wind: number): void {
    const { grain } = this;
    for (let i = this.grains - 1; i >= 0; i--) {
      grain.age[i] += dt;
      const x = grain.x[i];
      const y = grain.y[i];
      if (grain.age[i] > grain.life[i] || y > this.height + 3) {
        const last = --this.grains;
        for (const list of this.perGrain) list[i] = list[last];
        continue;
      }
      let airX = wind * BRUSH.drifts + 45 * dirtOn(x * 0.16 + this.time * 1.1, y * 0.16 + 30);
      let airY = grain.sinks[i] + 32 * dirtOn(x * 0.16 + 70, y * 0.16 - this.time * 1.4);
      for (const finger of this.fingers) {
        if (!finger.down) continue;
        const near = Math.exp(-((x - finger.x) ** 2 + (y - finger.y) ** 2) / 70);
        airX += finger.speedX * 0.4 * near;
        airY += finger.speedY * 0.4 * near;
      }
      const follows = 1 - Math.exp(-dt * lerp(8, 4, Math.min(grain.size[i] * 5, 1)));
      grain.speedX[i] += (airX - grain.speedX[i]) * follows;
      grain.speedY[i] += (airY - grain.speedY[i]) * follows;
      grain.x[i] += grain.speedX[i] * dt;
      grain.y[i] += grain.speedY[i] * dt;
    }
  }

  // ---- Drawing -------------------------------------------------------------------------------

  /** `presence`: 0 (no winter) .. 1. */
  public write(presence: number): void {
    const { count, grains, grain } = this;
    const spot = this.spot.array as Float32Array;
    const way = this.way.array as Float32Array;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (let i = 0; i < count; i++) {
      const r = this.radius[i] * smoothstep(this.age[i], -0.02, this.whole[i] > 0 ? 0 : 0.05);
      const streakX = this.speedX[i] * EXPOSURE * 0.5;
      const streakY = this.speedY[i] * EXPOSURE * 0.5;
      const reach = r * 2 + Math.abs(streakX) + Math.abs(streakY);
      const x = this.x[i];
      const y = this.y[i];
      left = Math.min(left, x - reach);
      right = Math.max(right, x + reach);
      top = Math.min(top, y - reach);
      bottom = Math.max(bottom, y + reach);
      spot[i * 4] = x;
      spot[i * 4 + 1] = y;
      spot[i * 4 + 2] = r;
      spot[i * 4 + 3] = this.whole[i];
      way[i * 4] = streakX;
      way[i * 4 + 1] = streakY;
      way[i * 4 + 2] = x - this.homeX[i];
      way[i * 4 + 3] = y - this.homeY[i];
    }
    const { laid, laidCount } = this;
    for (let k = 0; k < laidCount; k++) {
      const i = count + k;
      const t = laid.age[k] / BRUSH.sinksSec;
      const r = laid.radius[k];
      const x = laid.x[k];
      const y = laid.y[k] + laid.sinks[k] * smoothstep(t, 0, 1);
      left = Math.min(left, x - r * 2);
      right = Math.max(right, x + r * 2);
      top = Math.min(top, y - r * 2);
      bottom = Math.max(bottom, y + r * 2);
      spot[i * 4] = x;
      spot[i * 4 + 1] = y;
      spot[i * 4 + 2] = r;
      // Below 0: how far it has become one with the snow it lies in.
      spot[i * 4 + 3] = -smoothstep(t, 0.4, 1);
      way[i * 4] = way[i * 4 + 1] = 0;
      way[i * 4 + 2] = laid.x[k] - laid.homeX[k];
      way[i * 4 + 3] = y - laid.homeY[k];
    }
    const drawn = count + laidCount;
    this.quad.instanceCount = drawn;
    send(this.clodBuffers, drawn);
    const size = (this.material.uniforms.uSize.value as number) ?? 1;
    const box = this.box.getAttribute('position') as THREE.BufferAttribute;
    if (drawn > 0) {
      for (let k = 0; k < 4; k++) box.setXYZ(k, (k % 2 === 0 ? left : right) * size, (k < 2 ? top : bottom) * size, 0);
      box.needsUpdate = true;
    }
    this.mesh.visible = drawn > 0 || !this.compiled;

    const place = this.dustSpot.array as Float32Array;
    const state = this.dustState.array as Float32Array;
    for (let i = 0; i < grains; i++) {
      place[i * 4] = grain.x[i];
      place[i * 4 + 1] = grain.y[i];
      const fast = Math.hypot(grain.speedX[i], grain.speedY[i]);
      const streak = Math.min(EXPOSURE * 0.5, GRAIN_STREAK / Math.max(fast, 1));
      place[i * 4 + 2] = grain.speedX[i] * streak;
      place[i * 4 + 3] = grain.speedY[i] * streak;
      const t = grain.age[i] / grain.life[i];
      const isDust = grain.size[i] > 1;
      // Dust spreads as it hangs in the air.
      state[i * 3] = grain.size[i] * (isDust ? 1 + 0.7 * t : 1);
      state[i * 3 + 2] = grain.own[i];
      state[i * 3 + 1] = presence * smoothstep(grain.age[i], 0, isDust ? 0.12 : 0.03) * (1 - t * t) * (isDust ? BRUSH.dust.alpha : 1);
    }
    this.dust.instanceCount = grains;
    send(this.dustBuffers, grains);
    this.powder.visible = grains > 0 || !this.compiled;
  }

  /** Adds the clods up in their map. (The first time only its shaders are compiled.) */
  public draw(renderer: THREE.WebGLRenderer): void {
    if (this.count + this.laidCount === 0 && this.compiled) return;
    this.compiled = true;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.clodScene, this.camera);
  }

  public release(): void {
    this.clear();
    this.quad.instanceCount = this.dust.instanceCount = 0;
    this.quad.dispose();
    this.dust.dispose();
    this.box.dispose();
    this.target.dispose();
  }

  public dispose(): void {
    this.release();
    this.clodMaterial.dispose();
    this.material.dispose();
    this.powderMaterial.dispose();
  }
}

function perInstance(count: number, size: number): THREE.InstancedBufferAttribute {
  return new THREE.InstancedBufferAttribute(new Float32Array(count * size), size).setUsage(THREE.DynamicDrawUsage);
}

/** Sends the first `count` entries of each buffer to the GPU. */
function send(attributes: readonly THREE.InstancedBufferAttribute[], count: number): void {
  if (count === 0) return;
  for (const attribute of attributes) {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * attribute.itemSize);
    attribute.needsUpdate = true;
  }
}
