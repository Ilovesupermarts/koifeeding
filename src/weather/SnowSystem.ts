import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { ShoreIce } from '../pond/ShoreIce';
import type { AtmosphereState, PondBounds, PondSeason, ShorelineCollider } from '../types/pond';
import type { SnowUniforms } from '../pond/SnowCaps';
import { createRng } from '../pond/rockGeometry';
import { CANOPY_ORDER, LENS_DISC_GLSL, lensBlurAt, lensFadeAt } from '../utils/lens';
import { glslFloat as f, OVERHEAD_LIGHT_GLSL } from '../utils/overheadLightGlsl';
import { pondNormFromXZ, pondXZFromNorm } from '../utils/pondFrustum';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';
import { createSnowflakeTexture, FLAKE_LAYERS, FLAKE_SHARE } from './snowflakeTexture';

const CFG = POND_CONFIG.winter.snowfall;
const DEPTH = POND_CONFIG.winter.snow;
/** Room for the flakes in view, those just outside it, and those melting. */
const FLAKES = Math.ceil(CFG.count[CFG.count.length - 1][1] * 1.5);
const CAPACITY = FLAKES + CFG.shed.max;
/** Wind is asked for again every so many frames per flake: it changes slowly. */
const WIND_EVERY = 4;
/** Share of its size by which a flake widens its disc out of focus. */
const CORE = 0.45;
/** Height at which a flake touches the water (over the two flat lily pads, too). */
const TOUCH = 0.03;

const FLAKE_VERTEX = /* glsl */ `
  attribute vec4 aPlace; // middle, and its radius (world units)
  attribute vec4 aLook; // layer, turn, opacity, blur of the lens
  attribute vec4 aShape; // tipped away: how narrow and which way; light it catches; 1 for powder
  varying vec2 vPlane;
  varying vec4 vDisc;
  varying vec2 vTurn;
  varying vec4 vLook;
  varying vec4 vShape;
  varying float vSize;
  ${LENS_DISC_GLSL}

  void main() {
    vec3 sight = normalize(aPlace.xyz - cameraPosition);
    // Out of focus: the lens' disc, wider by what the flake itself measures.
    vDisc = lensDisc(sight, aLook.w + ${f(CORE)} * aPlace.w);
    vPlane = position.xz * (lensReach(vDisc) + aPlace.w * ${f(1 / FLAKE_SHARE - CORE)});
    vTurn = vec2(cos(aLook.y), sin(aLook.y));
    vLook = aLook;
    vShape = aShape;
    vSize = aPlace.w;
    gl_Position = projectionMatrix * viewMatrix * vec4(aPlace.xyz + vec3(vPlane.x, 0.0, vPlane.y), 1.0);
  }
`;

const FLAKE_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2DArray uFlakes;
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  ${OVERHEAD_LIGHT_GLSL}
  varying vec2 vPlane;
  varying vec4 vDisc;
  varying vec2 vTurn;
  varying vec4 vLook;
  varying vec4 vShape;
  varying float vSize;

  void main() {
    // Tipped away from the viewer it is narrower one way; turned about its own middle.
    vec2 tip = vec2(cos(vShape.y), sin(vShape.y));
    vec2 q = vec2(dot(vPlane, tip) / vShape.x, dot(vPlane, vec2(-tip.y, tip.x)));
    q = mat2(vTurn.x, -vTurn.y, vTurn.y, vTurn.x) * q / vSize;

    // In focus: the crystal itself. The lens' small blurs come out of the coarser pictures of it ...
    float blur = vLook.w / vSize;
    vec2 at = 0.5 + q * ${f(0.5 * FLAKE_SHARE)};
    float texels = max(length(fwidth(q)) * 0.7, blur * 1.3) * ${f(64 * FLAKE_SHARE)};
    float crystal = textureLod(uFlakes, vec3(at, vLook.x), clamp(log2(max(texels, 1.0)), 0.0, 4.0)).r;
    vec2 beyond = abs(at - 0.5);
    crystal *= 1.0 - smoothstep(0.46, 0.5, max(beyond.x, beyond.y));

    // ... and far out of focus only the round disc of the lens is left, as soft at its rim as the
    // flake is wide, and the paler the wider its light is spread.
    float det = vDisc.x * vDisc.w - vDisc.y * vDisc.z;
    vec2 d = vec2(vDisc.w * vPlane.x - vDisc.z * vPlane.y, vDisc.x * vPlane.y - vDisc.y * vPlane.x) / (abs(det) > 1e-9 ? det : 1e-9);
    float r = length(d);
    float soft = clamp(0.8 / (blur + ${f(CORE)}), 0.12, 1.0);
    float disc = 1.0 - smoothstep(1.0 - 0.95 * soft, 1.0 + 0.45 * soft, r);
    // A faint brighter rim, as an open lens draws it.
    disc *= mix(1.0, 0.82 + 0.3 * smoothstep(0.35, 0.95, r), clamp(blur * 0.5 - 0.6, 0.0, 1.0) * (1.0 - vShape.w));
    disc *= min(1.0, pow(${f(CFG.bokehFull)} / max(blur, 0.01), ${f(CFG.bokehFade)}));

    float alpha = mix(crystal, disc, smoothstep(0.12, 0.42, blur) * (1.0 - vShape.w)) * vLook.z;
    if (alpha < 0.004) discard;

    // White in any light; the lit side of the garden's own snow.
    vec3 light = uAmbient * ${f(CFG.sky)} + uSun * ${f(CFG.sun)} + lampLight(vec3(0.0, 1.0, 0.0)) * (LAMP_SURFACE * ${f(CFG.lamp)});
    gl_FragColor = vec4(light * vec3(0.95, 0.975, 1.0) * vShape.z, alpha);
  }
`;

/** What the snow meets on its way, and what it does there. */
export interface SnowWorld {
  windAt(x: number, z: number): number;
  /** A place on the snowy boughs by random numbers: 0..1 which twig, `along` it -0.5..0.5 (`null`: there is none). */
  snowyWood(dice: number, along: number, out: THREE.Vector3): THREE.Vector3 | null;
  readonly boulders: readonly ShorelineCollider[];
  readonly ice: Pick<ShoreIce, 'at'>;
  /** A thick flake touched the open water. */
  onDimple(x: number, z: number): void;
}

const enum State {
  Gone,
  Falling,
  /** Lies on water, ice or a stone and melts, or becomes part of the snow there. */
  Melting,
  /** Powder shaken from a bough. */
  Powder,
}

/** One flake or puff. */
interface Flake {
  state: State;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  layer: number;
  clump: boolean;
  /** Its middle is in view. */
  seen: boolean;
  fall: number;
  turn: number;
  spin: number;
  wind: number;
  lane: number;
  phase: number;
  /** Seconds since it began to melt, or was shaken loose, and how long that lasts. */
  age: number;
  life: number;
  alpha: number;
  /** Powder: how much wider it grows. */
  spread: number;
}

/**
 * Falling snow (*yuki*) and the powder a gust shakes from the boughs (*yuki-oroshi*). Every flake
 * sinks and flutters on its own in the garden's wind, is as soft as the one lens makes it at its
 * height, and dissolves on the water without a ring. Two draw calls: under the boughs and over them.
 *
 * Also knows how deep the snow lies (`depth`): it grows while it snows and settles again afterwards.
 */
export class SnowSystem {
  public readonly group = new THREE.Group();
  /** `winter.snow.settled` in dry weather .. 1 after a while of heavy snow. */
  public depth: number = DEPTH.settled;

  private readonly material: THREE.ShaderMaterial;
  private readonly buckets: { readonly mesh: THREE.InstancedMesh; readonly attributes: readonly THREE.InstancedBufferAttribute[] }[];
  private readonly flakes: Flake[];
  private readonly rng = createRng(2203);
  private winter = false;
  private wanted = 0;
  private strength = 0;
  /** Speed of the air at wind 1, and how many flakes are clumps: a blizzard sweeps along faster and is thicker. */
  private airSpeed: number = CFG.windSpeed;
  private clumps: number = CFG.clumpShare;
  private windX = 1;
  private windZ = 0;
  private due = 0;
  private frame = 0;
  private time = 0;
  /** Seconds a gust still shakes the boughs, and how strongly. */
  private shaking = 0;
  private gust = 0;
  private shedDue = 0;
  private fresh = true;
  private readonly spot = { x: 0, z: 0 };
  private readonly norm = { u: 0, v: 0 };
  private readonly wood = new THREE.Vector3();
  private readonly push = new THREE.Vector3();

  constructor(shared: UnderwaterShadingUniforms, light: SnowUniforms, private readonly world: SnowWorld) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: FLAKE_VERTEX,
      fragmentShader: FLAKE_FRAGMENT,
      uniforms: { ...shared, uAmbient: light.uAmbient, uSun: light.uSun, uFlakes: { value: null } },
      transparent: true,
      depthWrite: false,
    });
    this.flakes = Array.from({ length: CAPACITY }, () => ({
      state: State.Gone, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0, layer: 0, clump: false, seen: false, fall: 1,
      turn: 0, spin: 0, wind: 0, lane: 0, phase: 0, age: 0, life: 1, alpha: 1, spread: 1,
    }));
    this.buckets = [CANOPY_ORDER.snowBelow, CANOPY_ORDER.snowAbove].map((order) => {
      const geometry = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
      const attributes = ['aPlace', 'aLook', 'aShape'].map((name) => {
        const attribute = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
        attribute.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute(name, attribute);
        return attribute;
      });
      const mesh = new THREE.InstancedMesh(geometry, this.material, CAPACITY);
      mesh.renderOrder = order;
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.count = 0;
      this.group.add(mesh);
      return { mesh, attributes };
    });
  }

  /** It snows in winter only: for the rest of the year there are neither pictures nor flakes. */
  public setSeason(season: PondSeason): void {
    const { uFlakes } = this.material.uniforms;
    const winter = season === 'winter';
    if (this.winter === winter) return;
    this.winter = winter;
    this.fresh = true;
    for (const flake of this.flakes) flake.state = State.Gone;
    this.shaking = this.due = 0;
    if (winter) {
      uFlakes.value = createSnowflakeTexture();
      return;
    }
    (uFlakes.value as THREE.Texture | null)?.dispose();
    uFlakes.value = null;
    this.release();
  }

  public applyAtmosphere(atm: AtmosphereState): void {
    this.strength = atm.snowStrength;
    this.windX = atm.windDirX;
    this.windZ = atm.windDirZ;
    this.wanted = Math.round(flakesFor(atm.snowStrength));
    const { from, windSpeed, clumpShare } = CFG.blizzard;
    const blizzard = THREE.MathUtils.smoothstep(atm.snowStrength, from, 1);
    this.airSpeed = THREE.MathUtils.lerp(CFG.windSpeed, windSpeed, blizzard);
    this.clumps = THREE.MathUtils.lerp(CFG.clumpShare, clumpShare, blizzard);
  }

  /** Flakes in the air, how many of them are in view, and pieces of powder (for tests). */
  public get airborne(): { flakes: number; inView: number; powder: number } {
    let flakes = 0;
    let inView = 0;
    let powder = 0;
    for (const { state, seen } of this.flakes) {
      if (state === State.Falling) {
        flakes++;
        if (seen) inView++;
      } else if (state === State.Powder) powder++;
    }
    return { flakes, inView, powder };
  }

  /** A gust has reached the boughs (0..1): while it passes, snow comes off them in puffs. */
  public onGust(strength: number): void {
    if (!this.winter) return;
    this.gust = Math.max(strength, this.shaking > 0 ? this.gust : 0);
    this.shaking = CFG.shed.gustSec;
  }

  /** Snow comes off a bough at `pos` in `count` puffs and crumbs that start out with `vel`. */
  public shedSnowFromBranch(pos: Readonly<THREE.Vector3>, vel: Readonly<THREE.Vector3>, count: number): void {
    const { rng } = this;
    const { grain, crumb: crumbs, veil, veilAlpha, veilSpread, share, life, scatter } = CFG.shed;
    for (let n = 0; n < count; n++) {
      const flake = this.free(FLAKES, CAPACITY);
      if (!flake) return;
      // Nearly all of it single grains that glitter, some crumbs, and a breath of the finest dust between them.
      const kind = rng();
      const dust = kind < share.veil;
      const crumb = !dust && kind < share.veil + share.crumb;
      flake.state = State.Powder;
      flake.x = pos.x + (rng() - 0.5) * scatter;
      flake.y = pos.y - rng() * 0.04;
      flake.z = pos.z + (rng() - 0.5) * scatter;
      flake.vx = vel.x + (rng() - 0.5) * 0.35;
      flake.vy = vel.y - (crumb ? 0.2 : 0);
      flake.vz = vel.z + (rng() - 0.5) * 0.35;
      flake.clump = crumb;
      flake.layer = dust ? FLAKE_LAYERS.powder : crumb ? FLAKE_LAYERS.clumps[n % 2] : FLAKE_LAYERS.crystals[n % 3];
      flake.size = pick(rng, dust ? veil : crumb ? crumbs : grain);
      flake.fall = crumb ? 1.4 + rng() * 0.9 : dust ? 0.3 + rng() * 0.3 : 0.45 + rng() * 0.75;
      flake.turn = rng() * 6.283;
      flake.spin = (rng() - 0.5) * 1.4;
      flake.lane = Math.floor(rng() * 9);
      flake.phase = rng() * 100;
      flake.age = 0;
      flake.life = pick(rng, life) * (crumb ? 1.6 : 1);
      flake.alpha = dust ? pick(rng, veilAlpha) : crumb ? 0.55 : 0.14 + 0.5 * rng() ** 1.5;
      flake.spread = dust ? pick(rng, veilSpread) : 1;
      flake.wind = this.world.windAt(flake.x, flake.z);
    }
  }

  public update(delta: number, bounds: PondBounds): void {
    if (!this.winter) return;
    const dt = Math.min(delta, 0.05);
    this.time += dt;
    this.frame++;
    this.settle(delta);
    this.shake(dt);
    this.snow(dt, bounds);
    for (let i = 0; i < CAPACITY; i++) {
      const flake = this.flakes[i];
      if (flake.state === State.Gone) continue;
      if ((i + this.frame) % WIND_EVERY === 0) flake.wind = this.world.windAt(flake.x, flake.z);
      if (flake.state === State.Falling) this.fly(flake, dt, bounds);
      else if (flake.state === State.Powder) this.blow(flake, dt);
      else {
        flake.age += dt;
        if (flake.age >= flake.life) flake.state = State.Gone;
      }
    }
    this.draw(bounds);
    this.fresh = false;
  }

  /** Takes the flakes off the GPU (uploaded again next winter). */
  private release(): void {
    for (const { mesh } of this.buckets) {
      mesh.visible = false;
      mesh.geometry.dispose();
      mesh.dispose();
    }
  }

  public dispose(): void {
    this.release();
    (this.material.uniforms.uFlakes.value as THREE.Texture | null)?.dispose();
    this.material.dispose();
  }

  /** The snow lies deeper the longer it falls. */
  private settle(delta: number): void {
    const share = THREE.MathUtils.smoothstep(this.strength, 0, CFG.deepFrom);
    const goal = THREE.MathUtils.lerp(DEPTH.settled, 1, share);
    if (this.fresh) this.depth = goal;
    const step = (goal > this.depth ? CFG.growPerMinute : CFG.settlePerMinute) * (delta / 60);
    this.depth += THREE.MathUtils.clamp(goal - this.depth, -step, step);
  }

  /** While a gust passes, here and there a stretch of wood lets go of its snow. */
  private shake(dt: number): void {
    if (this.shaking <= 0) return;
    this.shaking -= dt;
    const { places, pieces, throwSpeed } = CFG.shed;
    this.shedDue += (places * this.gust * dt) / CFG.shed.gustSec;
    while (this.shedDue >= 1) {
      this.shedDue--;
      // It comes loose all along a stretch of one twig.
      const twig = this.rng();
      const count = Math.round(pick(this.rng, pieces) * (0.4 + 0.6 * this.gust));
      for (let n = 0; n < count; n += 2) {
        const at = this.world.snowyWood(twig, this.rng() - 0.5, this.wood);
        if (!at) break;
        const speed = throwSpeed * this.world.windAt(at.x, at.z);
        this.shedSnowFromBranch(at, this.push.set(this.windX * speed, -0.1, this.windZ * speed), 2);
      }
    }
  }

  /** Keeps as many flakes in view as belong to the weather. */
  private snow(dt: number, bounds: PondBounds): void {
    let inView = 0;
    for (let i = 0; i < FLAKES; i++) if (this.flakes[i].state === State.Falling && this.flakes[i].seen) inView++;
    const missing = this.wanted - inView;
    if (missing <= 0) {
      this.due = 0;
      return;
    }
    // When the app opens in snow, it is snowing already. Later they come in as fast as they leave:
    // they reach the water, and the stronger the wind, the sooner it carries them out at the sides.
    if (this.fresh) {
      for (let n = 0; n < missing; n++) this.begin(bounds, true);
      return;
    }
    const wind = this.world.windAt(0, 0) * this.airSpeed;
    const across = Math.abs(this.windX) / (2 * bounds.halfWidth) + Math.abs(this.windZ) / (bounds.bottomZ - bounds.topZ);
    this.due = Math.min(this.due + this.wanted * CFG.refill * (1 / CFG.fallSec + wind * across) * dt, missing);
    for (; this.due >= 1; this.due--) this.begin(bounds, false);
  }

  /**
   * A new flake: anywhere in view (`midway`), or where one would come into view. The view widens
   * downwards, so most come in through its sides, more of them on the windward side.
   */
  private begin(bounds: PondBounds, midway: boolean): void {
    const flake = this.free(0, FLAKES);
    if (!flake) return;
    const { rng, spot } = this;
    const { cameraY, cameraZ, halfWidth, topZ, bottomZ } = bounds;
    const clump = rng() < this.clumps;
    // Large ones are rare; clumps sink faster than single crystals.
    const heft = rng() ** 1.6;
    flake.clump = clump;
    flake.layer = clump ? FLAKE_LAYERS.clumps[Math.floor(rng() * 2)] : FLAKE_LAYERS.crystals[Math.floor(rng() * 3)];
    const grown = THREE.MathUtils.lerp(1, CFG.landscapeSize, THREE.MathUtils.smoothstep(halfWidth / bounds.halfHeight, 0.7, 1.6));
    flake.size = pick(() => heft, clump ? CFG.clumpSize : CFG.size) * grown;
    flake.fall = THREE.MathUtils.lerp(CFG.fallSpeed[0], CFG.fallSpeed[1], clump ? 0.45 + 0.55 * heft : 0.65 * heft + 0.1 * rng());

    const top = 1 - CFG.top / cameraY;
    let s: number;
    let u = rng() * 2 - 1;
    let v = rng() * 2 - 1;
    if (midway) {
      s = Math.cbrt(THREE.MathUtils.lerp(top ** 3, 1, rng()));
    } else {
      s = Math.sqrt(THREE.MathUtils.lerp(top ** 2, 1, rng()));
      const wind = this.world.windAt(0, 0) * this.airSpeed;
      const wx = this.windX * wind;
      const wz = this.windZ * wind;
      const halfHeight = 0.5 * (bottomZ - topZ);
      const inFrom = (across: number, half: number): number => Math.max(0, across + (flake.fall * half) / cameraY);
      const left = inFrom(wx, halfWidth) * halfHeight;
      const right = inFrom(-wx, halfWidth) * halfHeight;
      const far = inFrom(wz, halfHeight) * halfWidth;
      const near = inFrom(-wz, halfHeight) * halfWidth;
      const above = (flake.fall * 2 * halfWidth * halfHeight * top * top) / cameraY;
      let dice = rng() * (left + right + far + near + above);
      const edge = 1.03;
      if ((dice -= above) < 0) s = top;
      else if ((dice -= left) < 0) u = -edge;
      else if ((dice -= right) < 0) u = edge;
      else if ((dice -= far) < 0) v = -edge;
      else v = edge;
    }
    const y = cameraY * (1 - s);
    // Out of focus it is wider: further out by as much.
    const wide = lensBlurAt(bounds, y, 0) / s;
    pondXZFromNorm(bounds, u, v, spot);
    spot.x += Math.abs(u) > 1 ? Math.sign(u) * wide : 0;
    spot.z += Math.abs(v) > 1 ? Math.sign(v) * wide : 0;
    flake.x = spot.x * s;
    flake.y = y;
    flake.z = cameraZ + (spot.z - cameraZ) * s;
    flake.state = State.Falling;
    flake.seen = midway;
    flake.turn = rng() * 6.283;
    flake.spin = (rng() - 0.5) * 2.2;
    flake.lane = Math.floor(rng() * 9);
    flake.phase = rng() * 200;
    flake.wind = this.world.windAt(flake.x, flake.z);
    flake.vx = this.windX * flake.wind * this.airSpeed;
    flake.vz = this.windZ * flake.wind * this.airSpeed;
    flake.vy = -flake.fall;
    flake.age = 0;
    flake.alpha = 1;
    flake.spread = 1;
  }

  /** Sinks at its own speed, swings from side to side and goes along with the wind. */
  private fly(flake: Flake, dt: number, bounds: PondBounds): void {
    const t = this.time * CFG.flutterRate * (0.8 + 0.4 * flake.fall) + flake.phase;
    const sway = CFG.flutter * (flake.clump ? 0.8 : 1.15) * (0.6 + 0.8 * Math.min(flake.wind, 1));
    // Close to the water there is hardly any wind.
    const air = 0.45 + 0.55 * Math.min(flake.y / 1.2, 1);
    const wind = flake.wind * this.airSpeed * air;
    const grip = 1 - Math.exp(-CFG.airGrip * dt);
    flake.vx += (this.windX * wind + wander(t, flake.lane) * sway - flake.vx) * grip;
    flake.vz += (this.windZ * wind + wander(t + 37, flake.lane + 1) * sway - flake.vz) * grip;
    // It stalls and slips: swinging sideways it sinks more slowly. Eddies lift it a little.
    const lift = 0.22 * wander(t * 0.8 + 71, flake.lane + 2) * (0.5 + flake.wind);
    flake.vy += (-flake.fall * (1 + 0.25 * wander(t * 1.3, flake.lane + 3)) + lift - flake.vy) * grip;
    flake.x += flake.vx * dt;
    flake.y += flake.vy * dt;
    flake.z += flake.vz * dt;
    flake.turn += flake.spin * dt;

    // Out of view for good?
    const s = bounds.cameraY / Math.max(bounds.cameraY - flake.y, 0.2);
    pondNormFromXZ(bounds, flake.x * s, bounds.cameraZ + (flake.z - bounds.cameraZ) * s, this.norm);
    const { u, v } = this.norm;
    flake.seen = Math.abs(u) <= 1 && Math.abs(v) <= 1;
    const wide = 1.12 + (lensBlurAt(bounds, flake.y, flake.z) * s) / bounds.halfWidth;
    if (Math.abs(u) > wide || Math.abs(v) > wide) {
      flake.state = State.Gone;
      return;
    }

    if (flake.y > 1.4) return;
    for (const { x, z, radius, height } of this.world.boulders) {
      const off = ((flake.x - x) ** 2 + (flake.z - z) ** 2) / (radius * radius);
      if (off < 1 && flake.y < height * Math.sqrt(1 - off)) {
        // Snow to snow: it is simply part of it now.
        this.melt(flake, 0.35);
        return;
      }
    }
    if (flake.y > TOUCH) return;
    flake.y = TOUCH;
    const ice = this.world.ice.at(flake.x, flake.z);
    if (ice && ice.depth > 0) {
      this.melt(flake, pick(this.rng, CFG.onIceSec));
      return;
    }
    this.melt(flake, pick(this.rng, CFG.meltSec));
    if (flake.clump && flake.size > CFG.dimpleFrom * CFG.clumpSize[1] && this.rng() < CFG.dimpleShare) {
      this.world.onDimple(flake.x, flake.z);
    }
  }

  private melt(flake: Flake, seconds: number): void {
    flake.state = State.Melting;
    flake.age = 0;
    flake.life = seconds;
  }

  /** Powder is carried off by the gust, spreads and thins out; crumbs drop out of it. */
  private blow(flake: Flake, dt: number): void {
    flake.age += dt;
    const t = this.time * 0.9 + flake.phase;
    // The lighter a grain, the further it is carried: they string out into a drift.
    const speed = flake.wind * CFG.shed.windSpeed * (flake.clump ? 0.4 : 1.75 - flake.fall);
    const grip = 1 - Math.exp(-(flake.clump ? 1.4 : 2.6) * dt);
    flake.vx += (this.windX * speed + wander(t, flake.lane) * 0.3 - flake.vx) * grip;
    flake.vz += (this.windZ * speed + wander(t + 53, flake.lane + 1) * 0.3 - flake.vz) * grip;
    flake.vy += (-flake.fall + 0.14 * wander(t * 1.2, flake.lane + 2) - flake.vy) * grip;
    flake.x += flake.vx * dt;
    flake.y += flake.vy * dt;
    flake.z += flake.vz * dt;
    flake.turn += flake.spin * dt;
    if (flake.age >= flake.life) flake.state = State.Gone;
    else if (flake.y <= TOUCH) {
      flake.y = TOUCH;
      flake.size *= THREE.MathUtils.lerp(1, flake.spread, flake.age / flake.life);
      this.melt(flake, pick(this.rng, CFG.meltSec));
    }
  }

  private free(from: number, to: number): Flake | null {
    for (let i = from; i < to; i++) if (this.flakes[i].state === State.Gone) return this.flakes[i];
    return null;
  }

  private draw(bounds: PondBounds): void {
    const [below, above] = this.buckets;
    below.mesh.count = above.mesh.count = 0;
    for (const flake of this.flakes) {
      if (flake.state === State.Gone) continue;
      const { mesh, attributes } = flake.y > CFG.boughTop ? above : below;
      const k = mesh.count++;
      let alpha = flake.alpha * lensFadeAt(bounds, flake.x, flake.y, flake.z);
      let size = flake.size;
      let glow = 1;
      if (flake.state === State.Melting) {
        // It goes soft from its points inward.
        const left = 1 - flake.age / flake.life;
        alpha *= left * (2 - left);
        size *= 0.65 + 0.35 * left;
      } else if (flake.state === State.Powder) {
        const done = flake.age / flake.life;
        size *= THREE.MathUtils.lerp(1, flake.spread, Math.sqrt(done));
        alpha *= flake.clump ? Math.min(1, 4 * (1 - done)) : (1 - done) ** 1.6 * Math.min(1, flake.age * 9);
      }
      // A flat crystal rocks as it sinks, and flashes when it lies just right.
      const rock = this.time * 0.9 + flake.phase;
      const flat = flake.clump || flake.layer === FLAKE_LAYERS.powder ? 1 : Math.cos(1.05 * wander(rock, flake.lane + 4));
      const blur = lensBlurAt(bounds, flake.y, flake.z);
      const powder = flake.state === State.Powder && flake.layer !== FLAKE_LAYERS.powder;
      // The lens spreads the little light of a grain over its whole disc: hardly a breath up there, a spark down here.
      const pale = powder ? Math.min(1, size / (0.4 * size + blur)) ** CFG.shed.fine : 1;
      alpha *= pale;
      if (flake.layer < 3) {
        // Grains of powder tumble faster, and glitter.
        const caught = THREE.MathUtils.smoothstep(wander(rock * (powder ? 5 : 1.7), flake.lane + 5), 0.55, 0.9);
        glow += caught * (powder ? CFG.shed.glitter * pale * pale : CFG.flash);
        if (powder) alpha *= 0.7 + 0.3 * caught;
      }
      const [place, look, shape] = attributes;
      place.setXYZW(k, flake.x, flake.y, flake.z, size);
      look.setXYZW(k, flake.layer, flake.turn, alpha, blur);
      shape.setXYZW(k, Math.max(flat, 0.42), wander(rock * 0.4, flake.lane + 6) * 3, glow, flake.layer === FLAKE_LAYERS.powder ? 1 : 0);
    }
    for (const { mesh, attributes } of this.buckets) {
      // Drawn once empty, so that its shader is ready before the first flake falls.
      mesh.visible = mesh.count > 0 || this.fresh;
      if (mesh.count === 0) continue;
      for (const attribute of attributes) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, mesh.count * 4);
        attribute.needsUpdate = true;
      }
    }
  }
}

/** Flakes in view for a strength of snowfall. */
function flakesFor(strength: number): number {
  const steps = CFG.count;
  if (strength <= 0.01) return 0;
  for (let i = 1; i < steps.length; i++) {
    const [s0, n0] = steps[i - 1];
    const [s1, n1] = steps[i];
    if (strength <= s1) return THREE.MathUtils.lerp(n0, n1, (strength - s0) / (s1 - s0));
  }
  return FLAKES;
}

function pick(rng: () => number, [from, to]: readonly [number, number]): number {
  return from + (to - from) * rng();
}
