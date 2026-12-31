import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { dirtOn } from './PaneWater';
import type { SnowField } from './SnowField';

const SNOW = POND_CONFIG.glass.winter.snow;
const CFG = SNOW.fresh;

/** Flakes on their way down, and lying on the crest, at once. */
const MAX_FALLING = 40;
const MAX_LYING = 72;
/** Seconds in which a flake that has come down on a steep slope rolls on. */
const ROLLS_SEC = 0.28;
/** Seconds for which a picture is exposed, and longest half of a streak (mm). */
const EXPOSURE = 0.005;
const STREAK = 0.34;
/** mm over the crest where a flake comes straight down. */
const CALM = 7;

const { clamp, lerp, smoothstep } = THREE.MathUtils;

interface Flake {
  /** 0: none, 1: falls, 2: lies on the snow. */
  state: 0 | 1 | 2;
  x: number;
  y: number;
  speedX: number;
  speedY: number;
  radius: number;
  area: number;
  age: number;
  life: number;
  mark: number;
  /** Where it came down, and where it will lie. */
  fromX: number;
  toX: number;
}

/**
 * Snow that falls onto the sill of the window, flake by flake: each one comes down past the glass,
 * stirred by the wind, lies on the crest of the drift for a while and sinks in. Together they are
 * all the drift ever grows by: as many come down as it takes at the pace of real snowfall, and none
 * in dry weather. Where the ground is steep a flake rolls on, so hollows and lanes fill up first.
 *
 * Millimetres on a phone.
 */
export class FreshSnow {
  public readonly mesh: THREE.Mesh;

  private readonly flakes: Flake[] = Array.from({ length: MAX_FALLING + MAX_LYING }, () => ({
    state: 0,
    x: 0,
    y: 0,
    speedX: 0,
    speedY: 0,
    radius: 0,
    area: 0,
    age: 0,
    life: 1,
    mark: 0,
    fromX: 0,
    toX: 0,
  }));
  private falling = 0;
  private lying = 0;
  private owed = 0;
  private nextArea = 0.3;
  private smokes = 0;
  private time = 0;
  private readonly rng = createRng(7331);
  private readonly quad = new THREE.InstancedBufferGeometry();
  private readonly spot = new THREE.InstancedBufferAttribute(new Float32Array((MAX_FALLING + MAX_LYING) * 4), 4).setUsage(THREE.DynamicDrawUsage);
  private readonly state = new THREE.InstancedBufferAttribute(new Float32Array((MAX_FALLING + MAX_LYING) * 3), 3).setUsage(THREE.DynamicDrawUsage);

  /** `material`: that of the powder (`LooseSnow`). `lumps`: how far the outline that is drawn stands above the field's (mm). */
  constructor(material: THREE.Material, private readonly field: SnowField, private readonly lumps: (x: number, y: number) => number) {
    this.quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    this.quad.setIndex([0, 1, 2, 2, 1, 3]);
    this.quad.setAttribute('aSpot', this.spot);
    this.quad.setAttribute('aState', this.state);
    this.quad.instanceCount = 0;
    this.mesh = new THREE.Mesh(this.quad, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  public clear(): void {
    for (const flake of this.flakes) flake.state = 0;
    this.falling = this.lying = 0;
    this.owed = 0;
  }

  /** mm² of snow that come down per second. */
  private paceAt(snowStrength: number): number {
    const steps = CFG.perMinute;
    let pace = steps[steps.length - 1][1];
    for (let k = 1; k < steps.length; k++) {
      const [from, slow] = steps[k - 1];
      const [to, fast] = steps[k];
      if (snowStrength > to) continue;
      pace = lerp(slow, fast, clamp((snowStrength - from) / (to - from), 0, 1));
      break;
    }
    const { field } = this;
    const packs = 1 + (field.mean / (CFG.packsAt * field.height)) ** CFG.packsBy;
    return ((pace / 60) * field.width) / packs;
  }

  /** `wind`: across the pane (mm/s); `smoke` hears of each grain that the wind takes off the crest. */
  public step(dt: number, snowStrength: number, wind: number, smoke: (x: number, y: number) => void): void {
    this.time += dt;
    const { rng, field } = this;
    if (snowStrength > 0.02) {
      this.owed += this.paceAt(snowStrength) * dt;
      for (let k = 0; k < 4 && this.owed > this.nextArea; k++) {
        if (!this.launch(wind)) break;
        this.owed -= this.nextArea;
        this.nextArea = lerp(CFG.flake[0], CFG.flake[1], rng() ** 1.6);
      }
    }
    for (const flake of this.flakes) {
      if (flake.state === 0) continue;
      flake.age += dt;
      if (flake.state === 1) this.fall(flake, dt, wind);
      else this.lie(flake);
    }

    // In a strong wind the crest smokes.
    const storms = smoothstep(Math.abs(wind) / 1000, CFG.smokesFrom, 1.3) * smoothstep(snowStrength, 0.3, 1);
    this.smokes += dt * CFG.smokes * storms;
    if (this.smokes < 1) return;
    this.smokes -= 1;
    const x = rng() * field.width;
    // It is taken where the ground faces the wind.
    if ((field.driftAt(clamp(x + Math.sign(wind) * 2, 0, field.width)) - field.driftAt(x)) * 0.5 < 0.5 * rng() - 0.35) return;
    if (field.driftAt(x) > 1) smoke(x, this.crestAt(x));
  }

  private launch(wind: number): boolean {
    if (this.falling >= MAX_FALLING) return false;
    const flake = this.flakes.find((f) => f.state === 0);
    if (!flake) return false;
    const { rng, field } = this;
    const large = Math.sqrt((this.nextArea - CFG.flake[0]) / (CFG.flake[1] - CFG.flake[0]));
    flake.state = 1;
    flake.radius = lerp(CFG.radius[0], CFG.radius[1], large);
    flake.area = this.nextArea;
    flake.speedY = lerp(CFG.falls[0], CFG.falls[1], 0.35 * large + 0.65 * rng());
    flake.speedX = wind * CFG.drifts;
    flake.y = -1 - 3 * rng();
    // It starts as far upwind as the wind will carry it.
    flake.toX = field.placeOf(rng);
    flake.x = flake.toX - (flake.speedX * (field.height - field.driftAt(flake.toX))) / flake.speedY;
    flake.age = 0;
    flake.mark = rng();
    this.falling++;
    return true;
  }

  private fall(flake: Flake, dt: number, wind: number): void {
    const { field, time } = this;
    const lane = flake.mark * 90;
    const airX = wind * CFG.drifts + CFG.stirred * dirtOn(flake.x * 0.12 + lane, flake.y * 0.09 - time * 1.7);
    const airY = 0.4 * CFG.stirred * dirtOn(flake.y * 0.1 + lane, flake.x * 0.1 + time * 1.3);
    flake.speedX += (airX - flake.speedX) * Math.min(dt * 5, 1);
    // Over the drift the air flows along it: a flake comes down where the wind has room for it. (Without
    // that, every crest would catch what is meant for the hollow behind it, and grow into a tooth.)
    const above = this.crestAt(flake.toX) - CALM - flake.y;
    const aims = above > 0 ? flake.speedX * 0.3 + (0.7 * (flake.toX - flake.x) * flake.speedY) / Math.max(above, 6) : (flake.toX - flake.x) * 9;
    flake.x += lerp(flake.speedX, clamp(aims, -260, 260), smoothstep(-above, -60, -5)) * dt;
    flake.y += (flake.speedY + airY) * dt;
    if (flake.y < this.crestAt(clamp(flake.x, 0, field.width)) - flake.radius * 0.5) return;
    // It has come down.
    const x = field.restingPlace(Math.abs(flake.x - flake.toX) < 4 ? flake.x : flake.toX);
    field.raise(x, flake.area);
    this.falling--;
    if (this.lying >= MAX_LYING) {
      flake.state = 0;
      return;
    }
    this.lying++;
    flake.state = 2;
    flake.fromX = flake.x;
    flake.toX = x;
    flake.speedX = flake.speedY = 0;
    flake.age = 0;
    flake.life = lerp(CFG.liesSec[0], CFG.liesSec[1], this.rng());
  }

  private lie(flake: Flake): void {
    if (flake.age > flake.life) {
      flake.state = 0;
      this.lying--;
      return;
    }
    if (flake.age < ROLLS_SEC + 0.05) {
      const t = Math.min(flake.age / ROLLS_SEC, 1);
      flake.x = lerp(flake.fromX, flake.toX, 1 - (1 - t) * (1 - t));
    }
    // It sinks in, and others come down on it.
    const sinks = flake.radius * (1.5 * smoothstep(flake.age / flake.life, 0.15, 1) - 0.45);
    const y = this.crestAt(flake.x) + sinks;
    // A finger has taken away what it lay on.
    if (y > this.field.height - 0.2 || (flake.age > ROLLS_SEC + 0.05 && Math.abs(y - flake.y) > 1)) flake.age = flake.life;
    flake.y = y;
  }

  /** Where the snow on the sill is seen to begin (mm from the top): its lumps stand out over the field's smooth edge. */
  private crestAt(x: number): number {
    const { field } = this;
    const smooth = field.height - field.driftAt(x);
    let y = smooth;
    for (let k = 0; k < 3; k++) y = lerp(y, smooth - this.lumps(x, y), 0.7);
    return Math.min(y, field.height);
  }

  /** `presence`: 0 (no winter) .. 1. */
  public write(presence: number): void {
    const spot = this.spot.array as Float32Array;
    const state = this.state.array as Float32Array;
    let n = 0;
    for (const flake of this.flakes) {
      if (flake.state === 0) continue;
      const fast = Math.hypot(flake.speedX, flake.speedY);
      const streak = Math.min(EXPOSURE * 0.5, STREAK / Math.max(fast, 1));
      spot[n * 4] = flake.x;
      spot[n * 4 + 1] = flake.y;
      spot[n * 4 + 2] = flake.speedX * streak;
      spot[n * 4 + 3] = flake.speedY * streak;
      const done = flake.age / flake.life;
      state[n * 3] = flake.radius;
      state[n * 3 + 1] = presence * (flake.state === 1 ? 0.85 : 0.85 * (1 - smoothstep(done, 0.55, 1)));
      state[n * 3 + 2] = flake.mark;
      n++;
    }
    this.quad.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n === 0) return;
    for (const attribute of [this.spot, this.state]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, n * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }

  public release(): void {
    this.clear();
    this.quad.instanceCount = 0;
    this.mesh.visible = false;
    this.quad.dispose();
  }
}
