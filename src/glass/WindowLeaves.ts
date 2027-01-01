import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { LoosePaintings } from '../foliage/leafTexture';
import type { LeafPaintings } from '../foliage/FallingLeaves';
import { createRng } from '../pond/rockGeometry';
import { dirtOn, type Fingertip, type PaneWater } from './PaneWater';
import { LEAF_FILM_FRAGMENT, LEAF_FILM_VERTEX, WINDOW_LEAF_FRAGMENT, WINDOW_LEAF_VERTEX } from './windowLeafShaders';

const CFG = POND_CONFIG.glass.leaves;
const MOST = Math.max(...CFG.most);
/** The outline of a painting is kept as this many rays from its middle. */
const RAYS = 48;
/** Length of a finger's step (mm) for which a leaf it drags is moved on in one piece. */
const DRAG_STEP = 1.2;
/** So much of its film a leaf keeps however far it slides; that only dries. */
const FILM_LEFT = 0.05;

const { clamp, lerp, smoothstep } = THREE.MathUtils;

interface WindowLeaf {
  /** Place among the season's paintings; -1: this one is free. */
  layer: number;
  /** Middle of its painting on the pane (mm), and how far it is turned (radians, clockwise). */
  x: number;
  y: number;
  turn: number;
  speedX: number;
  speedY: number;
  spin: number;
  /** Side of its whole painting (mm); negative: its back is turned to the glass. */
  size: number;
  /** Where the film under it is thinnest and holds it (shares of its size, in its own axes). */
  pinX: number;
  pinY: number;
  /** Water under it (0 dry .. 1 afloat), and what it has gathered and not let go yet (mm³). */
  film: number;
  water: number;
  mark: number;
  /** Seconds since it came flying; its way begins this far off (mm). */
  age: number;
  fromX: number;
  fromY: number;
  /** Dry, it has come off the glass and falls. */
  off: boolean;
}

/**
 * Autumn: in rain and wind now and then a wet leaf is blown against the window and stays there. The
 * film of water between it and the glass holds it: it lies still, creeps down by fits and starts as
 * more water gets under it, turns about the spot where the film is thinnest, and slides out of view
 * at the sill. What runs into it runs off its lowest tip. A finger that is laid on it takes it
 * along, off the window if it likes. When the rain is over and the film has dried, it falls off.
 *
 * It touches the pane, so like the drops it is always sharp. Its film goes into the map of the
 * drops (`film`); the leaf itself lies over the finished pane (`mesh`).
 */
export class WindowLeaves {
  public readonly film: THREE.Mesh;
  public readonly scene = new THREE.Scene();

  private readonly leaves: WindowLeaf[] = Array.from({ length: MOST }, () => ({
    layer: -1,
    x: 0,
    y: 0,
    turn: 0,
    speedX: 0,
    speedY: 0,
    spin: 0,
    size: 1,
    pinX: 0,
    pinY: 0,
    film: 0,
    water: 0,
    mark: 0,
    age: 0,
    fromX: 0,
    fromY: 0,
    off: false,
  }));
  private readonly quad = new THREE.InstancedBufferGeometry();
  /** Middle (mm) and the leaf's own axis across it, as long as half its side; the other axis, layer and mark; blur and film. */
  private readonly place = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 4), 4);
  private readonly axis = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 4), 4);
  private readonly state = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 2), 2);
  private readonly filmMaterial: THREE.ShaderMaterial;
  private readonly leafMaterial: THREE.ShaderMaterial;
  private readonly rng = createRng(5113);
  private width = 1;
  private height = 1;
  private comesIn = 0;
  private raining = false;
  /** Outline of each layer (`RAYS` radii, shares of its size), worked out from the paintings when a leaf comes. */
  private outlines: Float32Array = new Float32Array(0);
  private outlinedFor: THREE.Texture | null = null;
  /** The leaf that is being asked about (`covers()`). */
  private asked: WindowLeaf = this.leaves[0];

  /**
   * @param loose The season's loose leaves (`PondFoliage.loosePaintings`), shared with all that fall and float.
   * @param paintings Which of them are maple leaves now.
   * @param shared `uPane`, `uView`, `uSky`, `uNoiseTex` of the pane.
   */
  constructor(
    private readonly loose: LoosePaintings,
    private readonly paintings: () => LeafPaintings,
    shared: Record<string, THREE.IUniform>,
  ) {
    this.quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    this.quad.setIndex([0, 1, 2, 2, 1, 3]);
    this.quad.setAttribute('aPlace', this.place.setUsage(THREE.DynamicDrawUsage));
    this.quad.setAttribute('aAxis', this.axis.setUsage(THREE.DynamicDrawUsage));
    this.quad.setAttribute('aState', this.state.setUsage(THREE.DynamicDrawUsage));
    this.quad.instanceCount = 0;
    const flat = { side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true };
    const { uLoose } = loose;
    this.filmMaterial = new THREE.ShaderMaterial({
      vertexShader: LEAF_FILM_VERTEX,
      fragmentShader: LEAF_FILM_FRAGMENT,
      uniforms: { uPane: shared.uPane, uLoose },
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      ...flat,
    });
    this.leafMaterial = new THREE.ShaderMaterial({
      vertexShader: WINDOW_LEAF_VERTEX,
      fragmentShader: WINDOW_LEAF_FRAGMENT,
      uniforms: { ...shared, uLoose },
      ...flat,
    });
    this.film = new THREE.Mesh(this.quad, this.filmMaterial);
    this.film.frustumCulled = false;
    const mesh = new THREE.Mesh(this.quad, this.leafMaterial);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** No leaf is on the window or on its way to it. */
  public get none(): boolean {
    return this.leaves.every((leaf) => leaf.layer < 0);
  }

  /** The pane has this size (mm) now: each leaf keeps its place on it. */
  public resize(width: number, height: number): void {
    for (const leaf of this.leaves) {
      leaf.x *= width / this.width;
      leaf.y *= height / this.height;
    }
    this.width = width;
    this.height = height;
  }

  public clear(): void {
    for (const leaf of this.leaves) leaf.layer = -1;
    this.raining = false;
  }

  /** Is there a leaf at this point of the pane (mm)? */
  public isAt(x: number, y: number): boolean {
    return this.leafAt(x, y) !== null;
  }

  /** `rain`: its strength (0..1), 0 outside autumn; `windX`, `windY`: along the pane (m/s). */
  public step(dt: number, rain: number, windX: number, windY: number, water: PaneWater): void {
    if (dt <= 0) return;
    this.wait(dt, rain, windX);
    for (const leaf of this.leaves) {
      if (leaf.layer < 0) continue;
      const before = leaf.age;
      leaf.age += dt;
      if (leaf.age < CFG.fliesSec) continue;
      if (before < CFG.fliesSec) this.strike(leaf, water);
      if (leaf.off) this.fall(leaf, windX, dt);
      else this.creep(leaf, rain, windX, windY, water, dt);
      const beyond = Math.abs(leaf.size) * 0.5;
      if (leaf.y > this.height + beyond || leaf.y < -beyond || leaf.x < -beyond || leaf.x > this.width + beyond) leaf.layer = -1;
    }
  }

  private wait(dt: number, rain: number, windX: number): void {
    const { rng } = this;
    if (rain < CFG.rainFrom) {
      this.raining = false;
      return;
    }
    if (!this.raining) {
      this.raining = true;
      this.comesIn = between(CFG.first, rng());
    }
    // A storm tears more of them off.
    this.comesIn -= dt * (0.5 + rain);
    if (this.comesIn > 0) return;
    this.comesIn = between(CFG.every, rng());
    const most = rain < CFG.heavyFrom ? CFG.most[0] : CFG.most[1];
    if (this.leaves.filter((leaf) => leaf.layer >= 0).length < most) this.come(windX);
  }

  private come(windX: number): void {
    const { rng } = this;
    const leaf = this.leaves.find(({ layer }) => layer < 0);
    const { layers, variants } = this.paintings();
    const kind = rng() < CFG.ginkgoShare ? 'ginkgo' : 'momiji';
    if (!leaf || variants[kind] === 0) return;
    this.outline();
    // To the side of the middle, where the koi are, and not beside another one.
    for (let tries = 0; tries < 6; tries++) {
      const u = between(CFG.across, rng());
      leaf.x = (rng() < CFG.leftShare ? u : 1 - u) * this.width;
      leaf.y = between(CFG.down, rng()) * this.height;
      if (!this.leaves.some((o) => o !== leaf && o.layer >= 0 && Math.hypot(o.x - leaf.x, o.y - leaf.y) < CFG.size[1])) break;
    }
    leaf.layer = layers[kind] + Math.floor(rng() * variants[kind]);
    leaf.size = between(CFG.size, rng()) * (rng() < 0.5 ? -1 : 1);
    leaf.turn = (rng() - 0.5) * 5;
    leaf.speedX = leaf.speedY = leaf.spin = 0;
    leaf.film = 0.75;
    leaf.water = 0;
    leaf.mark = rng();
    leaf.age = 0;
    leaf.fromX = -Math.sign(windX || 1) * between(CFG.fliesMm, rng());
    leaf.fromY = -0.7 * between(CFG.fliesMm, rng());
    leaf.off = false;
    this.pin(leaf);
  }

  /** The film is thinnest at another spot now. */
  private pin(leaf: WindowLeaf): void {
    leaf.pinX = (this.rng() - 0.5) * 2 * CFG.pinAside;
    leaf.pinY = (this.rng() - 0.5) * 2 * CFG.pinAside;
  }

  /** It claps against the wet glass: water sprays out round it. */
  private strike(leaf: WindowLeaf, water: PaneWater): void {
    this.soak(leaf, water);
    for (let i = 0; i < CFG.strikeDrops; i++) {
      const ray = Math.floor(this.rng() * RAYS);
      const [x, y] = this.rimAt(leaf, ray, 1 + 1.2 * this.rng());
      const r = between(CFG.strikeDropRadius, this.rng());
      water.drip(x, y, 1.6 * r ** 3);
    }
  }

  private creep(leaf: WindowLeaf, rain: number, windX: number, windY: number, water: PaneWater, dt: number): void {
    // Rain and what runs down the glass get under it; it drains, and dries once the rain is over.
    const taken = this.soak(leaf, water);
    leaf.water += taken;
    leaf.film += taken * CFG.filmPerMm3 + (rain * CFG.filmInRain - (rain > 0.02 ? leaf.film / CFG.drainSec : 1 / CFG.drySec)) * dt;
    leaf.film = clamp(leaf.film, 0, 1);
    if (leaf.film === 0) {
      leaf.off = true;
      return;
    }

    const size = Math.abs(leaf.size);
    const pullX = windX * CFG.windPull;
    const pullY = 1 + windY * CFG.windPull;
    const pull = Math.hypot(pullX, pullY);
    // Dirt holds it here more, there less; once it slides it goes on more easily.
    const moving = Math.hypot(leaf.speedX, leaf.speedY) > 0.3;
    const grip = lerp(CFG.gripDry, CFG.gripWet, leaf.film) * (1 + CFG.gripDirt * dirtOn(leaf.x, leaf.y)) * (moving ? CFG.gripSliding : 1);
    const speed = Math.max(pull - grip, 0) * CFG.speed;
    const ease = 1 - Math.exp(-dt / (moving && speed === 0 ? 0.35 : 0.9));
    leaf.speedX += ((speed * pullX) / pull - leaf.speedX) * ease;
    leaf.speedY += ((speed * pullY) / pull - leaf.speedY) * ease;
    // It hangs from where it is held, and swings round until that spot is right above its middle.
    const c = Math.cos(leaf.turn);
    const s = Math.sin(leaf.turn);
    const side = leaf.pinX * c - leaf.pinY * s;
    const spin = (-side * leaf.speedY * CFG.swing) / size;
    leaf.spin += (spin - leaf.spin) * ease;
    const went = Math.hypot(leaf.speedX, leaf.speedY) * dt;
    leaf.x += leaf.speedX * dt;
    leaf.y += leaf.speedY * dt;
    leaf.turn += leaf.spin * dt;
    // It leaves some of its water behind on the glass, and is held somewhere else each time.
    if (leaf.film > FILM_LEFT) leaf.film = Math.max(leaf.film - went * CFG.filmPerMm, FILM_LEFT);
    if (went > 0 && this.rng() < went / CFG.pinEveryMm) this.pin(leaf);
    this.runOff(leaf, water);
  }

  /** What has gathered at it hangs on its lowest tip, and runs on from there. */
  private runOff(leaf: WindowLeaf, water: PaneWater): void {
    if (leaf.water < CFG.runsOffMm3) return;
    let low = 0;
    let lowest = -Infinity;
    for (let ray = 0; ray < RAYS; ray++) {
      const y = this.rimAt(leaf, ray, 0)[1];
      if (y <= lowest) continue;
      lowest = y;
      low = ray;
    }
    const [x, y] = this.rimAt(leaf, low, 0);
    water.drip(x, y + CFG.tipDropBelow, leaf.water);
    leaf.water = 0;
  }

  /** Dry, it has let go: it drops away from the glass, blown along by the wind. */
  private fall(leaf: WindowLeaf, windX: number, dt: number): void {
    leaf.speedY += (CFG.fallSpeed - leaf.speedY) * (1 - Math.exp(-dt / 0.3));
    leaf.speedX += (windX * 30 - leaf.speedX) * (1 - Math.exp(-dt / 0.3));
    leaf.spin += (1.6 * (leaf.mark - 0.5) * 4 - leaf.spin) * (1 - Math.exp(-dt / 0.2));
    leaf.x += leaf.speedX * dt;
    leaf.y += leaf.speedY * dt;
    leaf.turn += leaf.spin * dt;
    leaf.film = -1;
  }

  /**
   * Fingertips of this radius (mm) slide over the glass. One that lies on a leaf takes it along: the
   * film under the rest of it holds back, so that it turns and trails behind the finger.
   */
  public drag(dt: number, tips: readonly Fingertip[], radius: number): void {
    if (this.none) return;
    for (const tip of tips) {
      if (!tip.down) continue;
      const wayX = tip.toX - tip.fromX;
      const wayY = tip.toY - tip.fromY;
      const steps = Math.max(Math.ceil(Math.hypot(wayX, wayY) / DRAG_STEP), 1);
      const stepX = wayX / steps;
      const stepY = wayY / steps;
      for (let i = 0; i < steps; i++) {
        const x = tip.fromX + stepX * i;
        const y = tip.fromY + stepY * i;
        const leaf = this.leafAt(x, y) ?? this.leafAt(x + Math.sign(stepX) * radius * 0.6, y + Math.sign(stepY) * radius * 0.6);
        if (!leaf || leaf.off) continue;
        const rx = x - leaf.x;
        const ry = y - leaf.y;
        const inertia = (Math.abs(leaf.size) * CFG.gyration) ** 2;
        const turn = (rx * stepY - ry * stepX) / (inertia + rx * rx + ry * ry);
        leaf.x += stepX + turn * ry;
        leaf.y += stepY - turn * rx;
        leaf.turn += turn;
        leaf.film = Math.max(leaf.film, CFG.filmUnderFinger);
        if (dt > 0) {
          // It glides on a little when the finger is lifted.
          const share = Math.min(CFG.glidesOn / dt, 12);
          leaf.speedX = stepX * steps * share;
          leaf.speedY = stepY * steps * share;
          leaf.spin = 0;
        }
      }
    }
  }

  /** Drops under it flow into its film: how much water that is (mm³). */
  private soak(leaf: WindowLeaf, water: PaneWater): number {
    this.asked = leaf;
    return water.soakUp(leaf.x, leaf.y, Math.abs(leaf.size) * 0.5, this.covers);
  }

  private readonly covers = (x: number, y: number): boolean => this.isOn(this.asked, x, y);

  private leafAt(x: number, y: number): WindowLeaf | null {
    for (const leaf of this.leaves) if (leaf.layer >= 0 && leaf.age >= CFG.fliesSec && this.isOn(leaf, x, y)) return leaf;
    return null;
  }

  private isOn(leaf: WindowLeaf, x: number, y: number): boolean {
    const dx = (x - leaf.x) / Math.abs(leaf.size);
    const dy = (y - leaf.y) / Math.abs(leaf.size);
    const r = Math.hypot(dx, dy);
    if (r > 0.5) return false;
    let angle = Math.atan2(dy, dx) - leaf.turn;
    if (leaf.size < 0) angle = Math.PI - angle;
    const ray = Math.round((angle / (Math.PI * 2)) * RAYS);
    return r < this.outlines[leaf.layer * RAYS + (((ray % RAYS) + RAYS) % RAYS)];
  }

  /** The end of a ray on the pane, `beyond` mm outside the leaf. */
  private rimAt(leaf: WindowLeaf, ray: number, beyond: number): readonly [number, number] {
    const own = (ray / RAYS) * Math.PI * 2;
    const angle = (leaf.size < 0 ? Math.PI - own : own) + leaf.turn;
    const r = this.outlines[leaf.layer * RAYS + ray] * Math.abs(leaf.size) + beyond;
    RIM[0] = leaf.x + Math.cos(angle) * r;
    RIM[1] = leaf.y + Math.sin(angle) * r;
    return RIM;
  }

  /** Measures the paintings: how far each reaches from its middle, all round. */
  private outline(): void {
    const texture = this.loose.uLoose.value;
    if (this.outlinedFor === texture) return;
    this.outlinedFor = texture;
    const { data, width, height, depth } = texture.image as { data: Uint8Array; width: number; height: number; depth: number };
    this.outlines = new Float32Array(depth * RAYS);
    for (let layer = 0; layer < depth; layer++) {
      for (let ray = 0; ray < RAYS; ray++) {
        const angle = (ray / RAYS) * Math.PI * 2;
        let reach = 0;
        for (let r = 0; r < 0.5; r += 1 / width) {
          const col = Math.floor((0.5 + Math.cos(angle) * r) * (width - 1));
          const row = Math.floor((0.5 + Math.sin(angle) * r) * (height - 1));
          if (data[(layer * height * width + row * width + col) * 4 + 3] > 100) reach = r;
        }
        this.outlines[layer * RAYS + ray] = reach;
      }
    }
  }

  /** Sends them to the GPU. */
  public write(): void {
    const place = this.place.array as Float32Array;
    const axis = this.axis.array as Float32Array;
    const state = this.state.array as Float32Array;
    let n = 0;
    for (const leaf of this.leaves) {
      if (leaf.layer < 0) continue;
      // On its way in, it is further off, turned half away and not yet in focus; then it claps flat.
      const far = clamp(1 - leaf.age / CFG.fliesSec, 0, 1);
      const settles = clamp(1 - (leaf.age - CFG.fliesSec) / 0.3, 0, 1) * (far > 0 ? 0 : 1);
      const scale = Math.abs(leaf.size) * 0.5 * (1 - 0.35 * far + 0.035 * settles * Math.cos(settles * 16));
      const turn = leaf.turn + far * 2.2 * (leaf.mark - 0.5);
      const c = Math.cos(turn);
      const s = Math.sin(turn);
      const wide = scale * Math.sign(leaf.size) * (1 - 0.3 * far);
      const tall = scale * (1 - 0.65 * smoothstep(far, 0, 0.8));
      place[n * 4] = leaf.x + leaf.fromX * far * far;
      place[n * 4 + 1] = leaf.y + leaf.fromY * far * far;
      place[n * 4 + 2] = c * wide;
      place[n * 4 + 3] = s * wide;
      axis[n * 4] = -s * tall;
      axis[n * 4 + 1] = c * tall;
      axis[n * 4 + 2] = leaf.layer;
      axis[n * 4 + 3] = leaf.mark;
      state[n * 2] = leaf.off ? 0.25 : far;
      state[n * 2 + 1] = far > 0 ? -1 : leaf.film;
      n++;
    }
    this.quad.instanceCount = n;
    for (const attribute of [this.place, this.axis, this.state]) attribute.needsUpdate = n > 0;
  }

  public dispose(): void {
    this.quad.dispose();
    this.filmMaterial.dispose();
    this.leafMaterial.dispose();
  }
}

const RIM: [number, number] = [0, 0];

const between = ([min, max]: readonly [number, number], share: number): number => lerp(min, max, share);
