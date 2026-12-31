import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import { FLAKE_FRAGMENT, FLAKE_VERTEX } from './glassFlakeShaders';

const CFG = POND_CONFIG.glass.winter.flakes;

const MAX_FLAKES = 40;
const MAX_GRAINS = 56;
/** mm/s², and seconds for which a picture is exposed. */
const GRAVITY = 9810;
const EXPOSURE = 0.012;

const { lerp, smoothstep } = THREE.MathUtils;

/** What a small thing that falls past the window is made of. */
export const GRAIN = { snow: 1, ice: 2 } as const;

interface Flake {
  x: number;
  y: number;
  /** Half its width (mm); 0: this place is free. */
  size: number;
  turn: number;
  /** Which crystal it is (0..1). */
  mark: number;
  age: number;
  /** Seconds until it begins to melt. */
  stays: number;
}

interface Grain {
  x: number;
  y: number;
  speedX: number;
  speedY: number;
  size: number;
  mark: number;
  kind: number;
  age: number;
}

/** What the flakes need to know of the rest of the window. */
export interface FlakeHost {
  /** Water (mm³) that a melted flake leaves on the glass. */
  drip(x: number, y: number, water: number): void;
  /** Snow lies on the glass here (0..1). */
  coverAt(x: number, y: number): number;
  /** A hard grain has hit the glass at this share of its width. */
  tick(at: number, strength: number): void;
}

/**
 * Snowflakes that land on the window. Each clings to the glass for a moment with its six arms in
 * plain sight, then melts from the tips inward, draws itself together and is a drop of water. They
 * touch the pane, so the fog on it does not blur them: they are drawn over it.
 *
 * Also here, because they are drawn the same way: hard grains that the storm throws against the
 * glass (*arare*), and the crumbs of snow and splinters of ice that come loose from its frame.
 */
export class GlassFlakes {
  public readonly mesh: THREE.Mesh;

  private readonly flakes: Flake[] = Array.from({ length: MAX_FLAKES }, () => ({
    x: 0,
    y: 0,
    size: 0,
    turn: 0,
    mark: 0,
    age: 0,
    stays: 0,
  }));
  private readonly grains: Grain[] = Array.from({ length: MAX_GRAINS }, () => ({
    x: 0,
    y: 0,
    speedX: 0,
    speedY: 0,
    size: 0,
    mark: 0,
    kind: GRAIN.snow,
    age: 0,
  }));
  private readonly quad = new THREE.InstancedBufferGeometry();
  private readonly place = new THREE.InstancedBufferAttribute(new Float32Array((MAX_FLAKES + MAX_GRAINS) * 4), 4);
  private readonly state = new THREE.InstancedBufferAttribute(new Float32Array((MAX_FLAKES + MAX_GRAINS) * 4), 4);
  private readonly material: THREE.ShaderMaterial;
  private readonly rng = createRng(9241);
  private width = 1;
  private height = 1;
  private size = 1;
  private landIn = 0;
  private hitIn = 0;

  /** @param shared `uPane`, `uPixel`, `uSize`, `uView`, `uFrostLight`, `uAmbient` and `uSun` of the window. */
  constructor(shared: Record<string, THREE.IUniform>) {
    this.quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    this.quad.setIndex([0, 1, 2, 2, 1, 3]);
    this.quad.setAttribute('aPlace', this.place.setUsage(THREE.DynamicDrawUsage));
    this.quad.setAttribute('aState', this.state.setUsage(THREE.DynamicDrawUsage));
    this.quad.instanceCount = 0;
    this.material = new THREE.ShaderMaterial({
      vertexShader: FLAKE_VERTEX,
      fragmentShader: FLAKE_FRAGMENT,
      uniforms: shared,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.mesh = new THREE.Mesh(this.quad, this.material);
    this.mesh.frustumCulled = false;
  }

  public resize(width: number, height: number, size: number): void {
    this.width = width;
    this.height = height;
    this.size = size;
  }

  public begin(): void {
    for (const flake of this.flakes) flake.size = 0;
    for (const grain of this.grains) grain.size = 0;
  }

  /** `cold`: 0 a mild, sunny noon .. 1 a blizzard or a frosty night; `wind`: across the pane (mm/s). */
  public step(dt: number, snowStrength: number, cold: number, wind: number, host: FlakeHost): void {
    const { rng } = this;
    if (snowStrength > 0.05) {
      this.landIn -= dt * CFG.perSecond * snowStrength ** CFG.rateExponent * this.size;
      if (this.landIn <= 0) {
        this.landIn = -Math.log(1 - rng());
        this.land(cold, host);
      }
    }
    const hail = smoothstep(snowStrength, CFG.hail.from, 1);
    if (hail > 0) {
      this.hitIn -= dt * CFG.hail.perSecond * hail;
      if (this.hitIn <= 0) {
        // The storm throws them in handfuls.
        this.hitIn = rng() < 0.55 ? 0.12 + 0.3 * rng() : -1.4 * Math.log(1 - rng());
        this.hit(wind, host);
      }
    }

    for (const flake of this.flakes) {
      if (flake.size === 0) continue;
      flake.age += dt;
      if (flake.age < flake.stays + CFG.meltSec + CFG.fadeSec) continue;
      flake.size = 0;
    }
    for (const flake of this.flakes) {
      // The drop is there when the flake has drawn itself together, just before it is gone.
      const melted = flake.age - flake.stays - CFG.meltSec;
      if (flake.size > 0 && melted >= 0 && melted - dt < 0) host.drip(flake.x, flake.y, this.waterIn(flake));
    }
    for (const grain of this.grains) {
      if (grain.size === 0) continue;
      grain.age += dt;
      if (grain.age < 0) continue;
      grain.speedY += GRAVITY * CFG.fall * dt;
      grain.x += grain.speedX * dt;
      grain.y += grain.speedY * dt;
      if (grain.y > this.height + 5 || grain.age > 1.5) grain.size = 0;
    }
  }

  private waterIn(flake: Flake): number {
    return CFG.water * (flake.size / CFG.size[1]) ** 2;
  }

  /** A flake settles on the glass, often with another that it met on its way. */
  private land(cold: number, host: FlakeHost): void {
    const { rng, size } = this;
    let x = rng() * this.width;
    let y = rng() * this.height;
    const count = rng() < CFG.together ? 2 : 1;
    for (let k = 0; k < count; k++) {
      if (host.coverAt(x, y) > 0.15) return;
      const flake = this.flakes.find((f) => f.size === 0);
      if (!flake) return;
      flake.x = x;
      flake.y = y;
      flake.size = lerp(CFG.size[0], CFG.size[1], rng() ** 1.3) * (k > 0 ? 0.75 : 1) * Math.sqrt(size);
      flake.turn = rng() * Math.PI;
      flake.mark = rng();
      flake.age = 0;
      flake.stays = lerp(CFG.stays[0], CFG.stays[1], cold) * (0.5 + rng());
      const toward = rng() * 2 * Math.PI;
      x += Math.cos(toward) * flake.size * 1.2;
      y += Math.sin(toward) * flake.size * 1.2;
    }
  }

  /** A hard grain hits the glass and bounces off. */
  private hit(wind: number, host: FlakeHost): void {
    const { rng } = this;
    const x = rng() * this.width;
    const strength = 0.35 + 0.65 * rng();
    this.throw(GRAIN.snow, x, rng() * this.height * 0.8, wind * 0.05 + (rng() - 0.5) * 240, -260 * rng(), CFG.hail.size * (0.6 + 0.7 * strength), 0.045);
    host.tick(x / this.width, strength);
  }

  /** Something small falls past the glass (mm, mm/s), after it has clung to it for a moment. */
  public throw(kind: number, x: number, y: number, speedX: number, speedY: number, size: number, clings = 0): void {
    const grain = this.grains.find((g) => g.size === 0);
    if (!grain) return;
    grain.kind = kind;
    grain.x = x;
    grain.y = y;
    grain.speedX = speedX;
    grain.speedY = speedY;
    grain.size = size * this.size;
    grain.mark = this.rng();
    grain.age = -clings;
  }

  /** Crumbs that come loose all over a stretch of the frame. */
  public burst(kind: number, count: number, x: number, y: number, wide: number, high: number, speed: number): void {
    const { rng } = this;
    for (let k = 0; k < count; k++) {
      this.throw(
        kind,
        x + (rng() - 0.5) * wide,
        y + (rng() - 0.5) * high,
        (rng() - 0.5) * speed * 2,
        (rng() - 0.6) * speed,
        CFG.crumb * (0.35 + 0.9 * rng() ** 2),
        0.06 * rng(),
      );
    }
  }

  public write(presence: number): void {
    const place = this.place.array as Float32Array;
    const state = this.state.array as Float32Array;
    let n = 0;
    for (const { x, y, size, turn, mark, age, stays } of this.flakes) {
      if (size === 0) continue;
      const melted = Math.max(age - stays, 0) / CFG.meltSec;
      place[n * 4] = x;
      place[n * 4 + 1] = y;
      place[n * 4 + 2] = size;
      place[n * 4 + 3] = turn;
      state[n * 4] = mark;
      state[n * 4 + 1] = Math.min(melted, 1);
      state[n * 4 + 2] = presence * smoothstep(age, 0, 0.07) * (1 - smoothstep(age - stays - CFG.meltSec, 0, CFG.fadeSec));
      state[n * 4 + 3] = 0;
      n++;
    }
    for (const { x, y, speedX, speedY, size, mark, kind, age } of this.grains) {
      if (size === 0) continue;
      const speed = age < 0 ? 0 : Math.hypot(speedX, speedY);
      place[n * 4] = x;
      place[n * 4 + 1] = y;
      place[n * 4 + 2] = size;
      place[n * 4 + 3] = Math.atan2(speedY, speedX);
      state[n * 4] = mark;
      state[n * 4 + 1] = (speed * EXPOSURE) / 2;
      state[n * 4 + 2] = presence * (1 - smoothstep(age, 1, 1.5));
      state[n * 4 + 3] = kind;
      n++;
    }
    this.quad.instanceCount = n;
    if (n === 0) return;
    for (const attribute of [this.place, this.state]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, n * 4);
      attribute.needsUpdate = true;
    }
  }

  /** Takes its buffers off the GPU (sent again when next drawn). */
  public release(): void {
    this.quad.dispose();
    this.quad.instanceCount = 0;
  }

  public dispose(): void {
    this.release();
    this.material.dispose();
  }
}
