import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import type { AtmosphereState, PondBounds, PondSeason } from '../types/pond';
import { airborneOrder, lensBlurAt } from '../utils/lens';
import { lampColorInto, type OverheadLightUniforms } from '../utils/overheadLightGlsl';
import { pondFrustumCenterZAtY, pondHalfWidthAtZ, pondViewScaleAtY, pondZFromNorm } from '../utils/pondFrustum';
import { wander } from '../utils/wander';
import {
  BAMBOO_FRAGMENT,
  BAMBOO_PART,
  BAMBOO_VERTEX,
  BambooSheet,
  BLADE_SLENDER,
  paintBambooSprayCanvas,
} from './bambooShading';
import { createCanopyShadowClusterTexture } from './leafTexture';
import type { WetLeafUniforms } from './leafWetness';

const CFG = POND_CONFIG.foliage.bamboo;

/** The garden's wind as the boughs feel it (`OverhangingBranches`): all that hangs over the pond shares it. */
export interface GardenWind {
  /** Wind at a point now, gusts and lulls included. */
  windAt(x: number, z: number): number;
  /** Average wind as foliage answers to it, where it blows to, and the clock of its eddies. */
  readonly breeze: number;
  readonly windDirX: number;
  readonly windDirZ: number;
  readonly eddyTime: number;
}

/** The grove stands on the banks of a wide pond only. */
export const bambooStands = (bounds: PondBounds): boolean => bounds.halfWidth > bounds.halfHeight;

type Seen = readonly [u: number, v: number, y: number];

/** One cane, as it is seen: normalized place on the screen, and height over the water. */
interface CaneSpec {
  /** Where it comes into view (outside the picture), and where its tip hangs. */
  readonly root: Seen;
  readonly tip: Seen;
  /** How far it bows sideways (normalized screen height, + to the right of its way), and up in its middle. */
  readonly bow: number;
  readonly arch: number;
  /** Radius where it comes into view, and share of the whole cane that lies out of view before that. */
  readonly radius: number;
  readonly hidden: number;
  readonly internodes: number;
  /** First node that carries foliage. */
  readonly bare: number;
  /** Green (0) to sun-yellowed (1). */
  readonly age: number;
}

/**
 * Two layers, each drawn in one go. The low canes hang out from behind the stones close to the water,
 * the high ones arch over them. No two run parallel, and the tips end at uneven heights: a fringe
 * of equal canes would look like a comb.
 */
const LOW: readonly CaneSpec[] = [
  { root: [-0.56, -1.14, 1.9], tip: [-0.37, -0.8, 1.3], bow: 0.04, arch: 0.35, radius: 0.04, hidden: 0.4, internodes: 6, bare: 1, age: 0.2 },
  { root: [-0.27, -1.14, 1.8], tip: [-0.43, -0.84, 1.3], bow: -0.04, arch: 0.3, radius: 0.036, hidden: 0.4, internodes: 6, bare: 2, age: 0.5 },
  { root: [0.1, -1.14, 1.9], tip: [-0.05, -0.83, 1.2], bow: -0.04, arch: 0.3, radius: 0.036, hidden: 0.4, internodes: 6, bare: 2, age: 0.1 },
  { root: [0.03, -1.14, 1.8], tip: [0.17, -0.8, 1.3], bow: 0.04, arch: 0.3, radius: 0.036, hidden: 0.4, internodes: 6, bare: 2, age: 0.35 },
  { root: [-1.1, -0.44, 2.2], tip: [-0.68, -0.21, 1.5], bow: -0.05, arch: 0.35, radius: 0.04, hidden: 0.4, internodes: 7, bare: 2, age: 0.25 },
  { root: [-1.1, 0.36, 2.2], tip: [-0.67, 0.2, 1.5], bow: 0.05, arch: 0.35, radius: 0.04, hidden: 0.4, internodes: 7, bare: 2, age: 0.1 },
];

const HIGH: readonly CaneSpec[] = [
  { root: [-0.74, -1.12, 3.3], tip: [-0.52, -0.5, 2.7], bow: 0.05, arch: 0.4, radius: 0.05, hidden: 0.45, internodes: 9, bare: 2, age: 0.15 },
  { root: [-0.66, -1.12, 3.5], tip: [-0.32, -0.7, 2.7], bow: 0.06, arch: 0.45, radius: 0.062, hidden: 0.45, internodes: 9, bare: 3, age: 0.7 },
  { root: [-0.33, -1.14, 3.3], tip: [-0.46, -0.76, 2.8], bow: -0.04, arch: 0.35, radius: 0.046, hidden: 0.45, internodes: 7, bare: 2, age: 0.1 },
  { root: [-0.24, -1.12, 3.6], tip: [0.05, -0.7, 2.7], bow: 0.05, arch: 0.45, radius: 0.064, hidden: 0.45, internodes: 9, bare: 4, age: 0.35 },
  { root: [0.24, -1.14, 3.3], tip: [0.09, -0.78, 2.8], bow: -0.04, arch: 0.35, radius: 0.046, hidden: 0.45, internodes: 7, bare: 2, age: 0.2 },
  { root: [0.15, -1.14, 3.4], tip: [0.35, -0.82, 2.8], bow: 0.03, arch: 0.35, radius: 0.05, hidden: 0.45, internodes: 7, bare: 3, age: 0.05 },
  { root: [-1.08, 0.66, 3.2], tip: [-0.57, 0.43, 2.5], bow: 0.05, arch: 0.4, radius: 0.05, hidden: 0.45, internodes: 8, bare: 3, age: 0.4 },
  { root: [-1.08, 1.0, 3.2], tip: [-0.58, 0.8, 2.5], bow: 0.06, arch: 0.4, radius: 0.05, hidden: 0.45, internodes: 8, bare: 3, age: 0.15 },
];

const LAYERS = [LOW, HIGH] as const;

/** Pieces of the curve a cane is measured along. */
const CURVE_STEPS = 48;
/** How a rod that tapers bends: its slope at `s` (0 in the ground .. 1 tip) when it nods, and when its tip whips. */
const nod = (s: number): number => s ** 1.2;
const whip = (s: number): number => s * (2.6 * s * s - 1.3);
/** How far a place is moved by all the slope below it (integral of `nod`). */
const nodShift = (s: number): number => s ** 2.2 / 2.2;

interface Leaf {
  readonly twig: Twig;
  /** Place on its twig (0..1). */
  readonly at: number;
  readonly length: number;
  readonly hue: number;
  readonly own: number;
  /** Turn about its own length, how much it curves down, and its own beat. */
  readonly roll: number;
  readonly curl: number;
  readonly rate: number;
  readonly phase: number;
  /** How it is turned away from its twig (x: sideways, y: up); its resting direction and live middle (world). */
  readonly turn: THREE.Vector2;
  readonly rest: THREE.Vector3;
  readonly middle: THREE.Vector3;
  /** Tapped down by a raindrop: slope, and how fast it changes. */
  tap: number;
  tapVel: number;
  slot: number;
  shade: number;
}

interface Twig {
  readonly cane: Cane;
  readonly node: number;
  readonly terminal: boolean;
  readonly own: number;
  readonly omega: number;
  readonly phase: number;
  readonly length: number;
  readonly radius: number;
  /** How it is turned away from its cane (x: sideways, y: up), and its resting direction. */
  readonly turn: THREE.Vector2;
  readonly rest: THREE.Vector3;
  /** Live: where it starts and ends, and its direction. */
  readonly foot: THREE.Vector3;
  readonly tip: THREE.Vector3;
  readonly way: THREE.Vector3;
  readonly bend: THREE.Vector3;
  readonly bendVel: THREE.Vector3;
  wind: number;
  slot: number;
  shade: number;
}

interface Cane {
  readonly spec: CaneSpec;
  /** Which of the two layers it is drawn with. */
  readonly layer: number;
  /** Resting nodes and the live ones (xyz), and the directions of the internodes between them. */
  readonly rest: Float32Array;
  readonly live: Float32Array;
  readonly restWay: Float32Array;
  readonly liveWay: Float32Array;
  /** Length and radius at each node (the last length is 0). */
  readonly lengths: Float32Array;
  readonly radii: Float32Array;
  readonly slots: Int32Array;
  readonly shades: Float32Array;
  readonly omega: number;
  readonly phase: number;
  /** Length of the whole cane, from the ground up. */
  length: number;
  /** Slopes at its tip: nodding (y: up and down) and whipping, and how fast they change. */
  readonly nod: THREE.Vector3;
  readonly nodVel: THREE.Vector3;
  readonly whip: THREE.Vector3;
  readonly whipVel: THREE.Vector3;
  /** Rain clinging to it (0 dry .. 1 as much as it holds). */
  load: number;
}

const A = new THREE.Vector3();
const B = new THREE.Vector3();
const C = new THREE.Vector3();
const WAY = new THREE.Vector3();
const FACE = new THREE.Vector3();
const RIGHT = new THREE.Vector3();
const SIGHT = new THREE.Vector3();
const QUAT = new THREE.Quaternion();
const MATRIX = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * A bamboo grove on the far and the left bank of the wide pond: canes arching out over the water, with
 * twigs at their nodes and fans of slender leaves on them. Its light, lens blur, night glow and
 * raindrops are those of the boughs beside it, and so is the wind; only the way it moves is bamboo's
 * own. The canes are elastic rods (`swing()`): they nod, whip, spring back and bow under rain. The
 * twigs follow a beat later, and the leaves stream, quiver and are tapped by raindrops.
 *
 * Two draw calls (`surfaceGroup`: low and high canes, every internode, twig and leaf an instance in
 * order of distance, so canes and leaves truly cover each other) and one for its shade on the pond
 * floor (`shadowGroup`). In portrait there is no grove: it is hidden and costs nothing.
 */
export class BambooGrove {
  public readonly surfaceGroup = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  private readonly canes: Cane[] = [];
  private readonly twigs: Twig[] = [];
  private readonly leaves: Leaf[] = [];
  private readonly sheets: readonly BambooSheet[];
  private readonly material: THREE.ShaderMaterial;
  private readonly shadowMaterial: THREE.MeshBasicMaterial;
  private readonly shadowTexture: THREE.DataTexture;
  private readonly shadowGeometry: THREE.PlaneGeometry;
  private readonly shadowMesh: THREE.InstancedMesh;
  /** Twigs that throw the shade. */
  private readonly shading: Twig[] = [];

  private bounds: PondBounds;
  private season: PondSeason;
  private standing = false;
  /** Clock of the quivering leaves: runs faster the harder it blows. */
  private quiverTime = 0;
  private rain = 0;
  private mist = 0;
  private started = false;
  private shadowOffsetX = 0;
  private shadowOffsetZ = 0;
  private readonly sunColor = new THREE.Color();
  private sunIntensity = 1;
  private flash = 0;
  private readonly tmpColor = new THREE.Color();

  /** `dropLayer`: painting on which rain beads lie on its leaves (`LeafWetness`). */
  constructor(
    bounds: PondBounds,
    season: PondSeason,
    private readonly wind: GardenWind,
    overheadLight: OverheadLightUniforms,
    noiseTexture: THREE.Texture,
    wet: WetLeafUniforms,
    dropLayer: number,
  ) {
    this.bounds = bounds;
    this.season = season;
    this.material = new THREE.ShaderMaterial({
      vertexShader: BAMBOO_VERTEX,
      fragmentShader: BAMBOO_FRAGMENT,
      uniforms: {
        ...overheadLight,
        ...wet,
        uNoiseTex: { value: noiseTexture },
        uDropLayer: { value: dropLayer },
        uCanopySun: { value: new THREE.Color() },
        uCanopyTint: { value: new THREE.Vector3(...CFG.backlightTint) },
        uShadeTint: { value: new THREE.Vector3(...CFG.shadeTint) },
        uAmbient: { value: new THREE.Color() },
        uSun: { value: new THREE.Color() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uLightningFlash: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    // Drawn as what flies at their height: birds and dragonflies pass over them and under them.
    this.sheets = [airborneOrder(2.1), airborneOrder(3.6)].map(
      (order, layer) => new BambooSheet(this.material, this.grow(LAYERS[layer], layer), order),
    );
    for (const { mesh } of this.sheets) this.surfaceGroup.add(mesh);

    this.shading = this.twigs.filter(({ node, terminal }) => terminal || node % 2 === 0);
    this.shadowTexture = createCanopyShadowClusterTexture([paintBambooSprayCanvas()], CFG.shadowBlurPx);
    this.shadowMaterial = new THREE.MeshBasicMaterial({ map: this.shadowTexture, transparent: true, opacity: 0, depthWrite: false });
    this.shadowGeometry = new THREE.PlaneGeometry(1, 1);
    this.shadowGeometry.rotateX(-Math.PI / 2);
    this.shadowMesh = new THREE.InstancedMesh(this.shadowGeometry, this.shadowMaterial, this.shading.length);
    this.shadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.renderOrder = 2;
    this.shadowGroup.add(this.shadowMesh);
    this.resize(bounds);
  }

  /** In spring more of its leaves are yellow. */
  public setSeason(season: PondSeason, dropLayer: number): void {
    this.season = season;
    this.material.uniforms.uDropLayer.value = dropLayer;
    if (this.standing) this.writeLooks();
  }

  public resize(bounds: PondBounds): void {
    this.bounds = bounds;
    const stood = this.standing;
    this.standing = bambooStands(bounds);
    this.surfaceGroup.visible = this.shadowGroup.visible = this.standing;
    if (!this.standing) return;
    if (!stood) this.settle();
    this.layOut();
    this.pose();
    // Where everything hangs comes first, then what covers what.
    this.write();
    this.sort();
    this.writeLooks();
    this.write();
  }

  public applyMood(atm: AtmosphereState): void {
    [this.shadowOffsetX, this.shadowOffsetZ] = atm.shadowOffset;
    this.rain = atm.rainStrength;
    this.mist = atm.mistStrength;
    if (!this.started) {
      this.started = true;
      this.settle();
    }
    const u = this.material.uniforms;
    (u.uAmbient.value as THREE.Color).setHex(atm.ambientLightColor).multiplyScalar(atm.ambientLightIntensity);
    this.sunColor.setHex(atm.sunColor);
    this.sunIntensity = atm.sunLightIntensity;
    (u.uSunDir.value as THREE.Vector3).set(...atm.sunDirection).normalize();
    this.syncSun();
    const sunny =
      THREE.MathUtils.clamp(atm.directLightStrength, 0, 1) * (1 - atm.cloudCover * 0.72) * (1 - atm.nightFactor);
    (u.uCanopySun.value as THREE.Color)
      .setHex(atm.sunColor)
      .multiplyScalar(sunny * CFG.backlight)
      .add(lampColorInto(this.tmpColor, atm).multiplyScalar(atm.lampLevel * atm.lampWarmth * CFG.leafGlow));
    this.shadowMaterial.opacity = CFG.shadowOpacityMax * atm.shadowStrength;
    this.shadowMesh.visible = this.shadowMaterial.opacity > 0.004;
  }

  public setLightningFlash(flash: number): void {
    if (flash === this.flash) return;
    this.flash = flash;
    this.material.uniforms.uLightningFlash.value = flash;
    this.syncSun();
  }

  /** Call after the boughs, whose wind it shares. */
  public update(dt: number): void {
    if (!this.standing || dt <= 0) return;
    this.quiverTime += dt * (CFG.quiverRateCalm + CFG.quiverRateWind * this.wind.breeze);
    for (const cane of this.canes) this.swing(cane, dt);
    this.tapLeaves(dt);
    for (const twig of this.twigs) this.swingTwig(twig, dt);
    this.pose();
    this.write();
  }

  public dispose(): void {
    for (const sheet of this.sheets) sheet.dispose();
    this.material.dispose();
    this.shadowMesh.dispose();
    this.shadowGeometry.dispose();
    this.shadowTexture.dispose();
    this.shadowMaterial.dispose();
  }

  // --------------------------------------------------------------------------------------------
  // Structure
  // --------------------------------------------------------------------------------------------

  /** Decides what grows on the canes of one layer (seeded: always the same grove). Returns how many pieces that is. */
  private grow(specs: readonly CaneSpec[], layer: number): number {
    const rng = createRng(5381 + 3930 * layer);
    const between = (a: number, b: number): number => a + (b - a) * rng();
    let pieces = 0;
    for (const spec of specs) {
      const nodes = spec.internodes + 1;
      const cane: Cane = {
        spec,
        layer,
        rest: new Float32Array(nodes * 3),
        live: new Float32Array(nodes * 3),
        restWay: new Float32Array(nodes * 3),
        liveWay: new Float32Array(nodes * 3),
        lengths: new Float32Array(nodes),
        radii: new Float32Array(nodes),
        slots: new Int32Array(nodes),
        shades: new Float32Array(nodes),
        omega: Math.PI * 2 * between(...CFG.swayHz),
        phase: between(0, 40),
        length: 1,
        nod: new THREE.Vector3(),
        nodVel: new THREE.Vector3(),
        whip: new THREE.Vector3(),
        whipVel: new THREE.Vector3(),
        load: 0,
      };
      this.canes.push(cane);
      pieces += spec.internodes;
      let side = rng() < 0.5 ? -1 : 1;
      for (let node = spec.bare; node <= spec.internodes; node++) {
        const terminal = node === spec.internodes;
        const along = (node - spec.bare) / Math.max(spec.internodes - spec.bare, 1);
        // Two branches spring from most nodes, a longer and a shorter one; at the next node they change sides.
        const branches = !terminal && rng() < 0.62 ? 2 : 1;
        for (let k = 0; k < branches; k++) {
          const twig: Twig = {
            cane,
            node,
            terminal,
            own: rng(),
            omega: Math.PI * 2 * between(...CFG.twigHz),
            phase: between(0, 40),
            length: THREE.MathUtils.lerp(...CFG.twigLength, along) * between(0.78, 1.18) * (k === 1 ? 0.7 : 1),
            radius: terminal ? CFG.tipRadius * 0.8 : between(0.0062, 0.0085),
            turn: new THREE.Vector2(
              terminal ? between(-0.12, 0.12) : side * (k === 0 ? 1 : -0.85) * between(0.5, 0.98),
              between(-0.22, 0.12),
            ),
            rest: new THREE.Vector3(),
            foot: new THREE.Vector3(),
            tip: new THREE.Vector3(),
            way: new THREE.Vector3(),
            bend: new THREE.Vector3(),
            bendVel: new THREE.Vector3(),
            wind: 0,
            slot: 0,
            shade: 1,
          };
          this.twigs.push(twig);
          // A fan of leaves ends the twig, a few more sit left and right of it.
          const fan = terminal ? 5 : rng() < 0.5 ? 4 : 3;
          const beside = k === 1 ? 2 : rng() < 0.6 ? 4 : 3;
          pieces += 1 + fan + beside;
          for (let i = 0; i < fan + beside; i++) {
            const inFan = i < fan;
            const spread = inFan
              ? ((i + 0.5) / fan - 0.5) * 1.75 + between(-0.14, 0.14)
              : (i % 2 === 0 ? 1 : -1) * between(0.55, 1.05);
            this.leaves.push({
              twig,
              at: inFan ? between(0.93, 1) : 0.3 + (0.58 * (i - fan + rng() * 0.7)) / beside,
              length: between(...CFG.leafLength) * (inFan ? 1 : 0.88) * (1 - 0.13 * Math.abs(spread)),
              hue: rng(),
              own: rng(),
              roll: between(-0.5, 0.5),
              curl: between(0.16, 0.5),
              rate: between(0.75, 1.3),
              phase: between(0, 60),
              turn: new THREE.Vector2(spread, between(-0.62, -0.12)),
              rest: new THREE.Vector3(),
              middle: new THREE.Vector3(),
              tap: 0,
              tapVel: 0,
              slot: 0,
              shade: 1,
            });
          }
        }
        side = -side;
      }
    }
    return pieces;
  }

  /** Screen position (normalized) and height -> world, following the tilted view exactly. */
  private toWorld([u, v, y]: Seen, out: THREE.Vector3): THREE.Vector3 {
    const z0 = pondZFromNorm(this.bounds, v);
    const scale = pondViewScaleAtY(this.bounds, y);
    return out.set(
      u * pondHalfWidthAtZ(this.bounds, z0) * scale,
      y,
      pondFrustumCenterZAtY(this.bounds, y) + z0 * scale,
    );
  }

  /** Places the resting canes, twigs and leaves for the current view. */
  private layOut(): void {
    const curve = new Float32Array((CURVE_STEPS + 1) * 3);
    const way = new Float32Array(CURVE_STEPS + 1);
    for (const cane of this.canes) {
      const { spec, rest, restWay, lengths, radii } = cane;
      const { root, tip, internodes: count } = spec;
      this.toWorld(root, A);
      this.toWorld(tip, B);
      this.toWorld([(root[0] + tip[0]) / 2, (root[1] + tip[1]) / 2, Math.max(root[2], tip[2]) + spec.arch], C);
      // Sideways to its way, as it is seen.
      const chord = Math.hypot(B.x - A.x, B.z - A.z) || 1;
      const bow = spec.bow * this.bounds.halfHeight;
      C.x += ((A.z - B.z) / chord) * -bow;
      C.z += ((B.x - A.x) / chord) * -bow;
      for (let i = 0; i <= CURVE_STEPS; i++) {
        const s = i / CURVE_STEPS;
        const [a, c, b] = [(1 - s) * (1 - s), 2 * s * (1 - s), s * s];
        curve[i * 3] = A.x * a + C.x * c + B.x * b;
        curve[i * 3 + 1] = A.y * a + C.y * c + B.y * b;
        curve[i * 3 + 2] = A.z * a + C.z * c + B.z * b;
        const k = (i - 1) * 3;
        way[i] = i === 0 ? 0 : way[i - 1] + Math.hypot(curve[i * 3] - curve[k], curve[i * 3 + 1] - curve[k + 1], curve[i * 3 + 2] - curve[k + 2]);
      }
      const visible = way[CURVE_STEPS];
      cane.length = visible / (1 - spec.hidden);
      // Nodes ever closer together toward the tip.
      const share = (i: number): number => 1 + ((CFG.internodeTaper - 1) * i) / Math.max(count - 1, 1);
      let total = 0;
      for (let i = 0; i < count; i++) total += share(i);
      let at = 0;
      let step = 0;
      for (let i = 0; i <= count; i++) {
        const goal = Math.min(at / total, 1) * visible;
        while (step < CURVE_STEPS - 1 && way[step + 1] < goal) step++;
        const w = (goal - way[step]) / Math.max(way[step + 1] - way[step], 1e-6);
        for (let k = 0; k < 3; k++) rest[i * 3 + k] = curve[step * 3 + k] + (curve[step * 3 + 3 + k] - curve[step * 3 + k]) * w;
        radii[i] = THREE.MathUtils.lerp(spec.radius, CFG.tipRadius, (i / count) ** 1.15);
        at += share(i);
      }
      for (let i = 0; i < count; i++) {
        A.fromArray(rest, i * 3);
        B.fromArray(rest, i * 3 + 3).sub(A);
        lengths[i] = B.length();
        B.divideScalar(lengths[i]).toArray(restWay, i * 3);
      }
      restWay.copyWithin(count * 3, (count - 1) * 3, count * 3);
    }
    for (const { cane, node, turn, rest } of this.twigs) branchOff(A.fromArray(cane.restWay, node * 3), turn, rest);
    for (const { twig, turn, rest } of this.leaves) branchOff(twig.rest, turn, rest);
  }

  /** What lies farther from the viewer draws first; what lies below others gets less light. */
  private sort(): void {
    const { cameraY, cameraZ } = this.bounds;
    interface Piece {
      readonly x: number;
      readonly y: number;
      readonly z: number;
      readonly reach: number;
      readonly away: number;
      readonly place: (slot: number, shade: number) => void;
    }
    this.sheets.forEach((_, layer) => {
      const pieces: Piece[] = [];
      const add = (x: number, y: number, z: number, reach: number, place: Piece['place']): void => {
        pieces.push({ x, y, z, reach, away: Math.hypot(x, y - cameraY, z - cameraZ), place });
      };
      for (const cane of this.canes) {
        if (cane.layer !== layer) continue;
        const { live, spec, slots, shades } = cane;
        for (let i = 0; i < spec.internodes; i++) {
          const k = i * 3;
          add((live[k] + live[k + 3]) / 2, (live[k + 1] + live[k + 4]) / 2, (live[k + 2] + live[k + 5]) / 2, 0, (slot, shade) => {
            slots[i] = slot;
            shades[i] = shade;
          });
        }
      }
      for (const twig of this.twigs) {
        if (twig.cane.layer !== layer) continue;
        A.addVectors(twig.foot, twig.tip).multiplyScalar(0.5);
        add(A.x, A.y, A.z, 0, (slot, shade) => {
          twig.slot = slot;
          twig.shade = shade;
        });
      }
      for (const leaf of this.leaves) {
        if (leaf.twig.cane.layer !== layer) continue;
        const { x, y, z } = leaf.middle;
        add(x, y, z, leaf.length * 0.36, (slot, shade) => {
          leaf.slot = slot;
          leaf.shade = shade;
        });
      }
      pieces.sort((p, q) => q.away - p.away);
      // Leaves of the high canes shade the low ones too.
      const over = this.leaves.map(({ middle, length }) => ({ x: middle.x, y: middle.y, z: middle.z, reach: length * 0.36 }));
      pieces.forEach(({ x, y, z, reach, place }, slot) => {
        let above = 0;
        for (const other of over) {
          if (other.y <= y + 1e-4) continue;
          above += Math.max(1 - Math.hypot(other.x - x, other.z - z) / (reach + other.reach + 0.05), 0);
        }
        place(slot, 1 - CFG.shadeMax * (1 - Math.exp(-0.42 * above)));
      });
    });
  }

  // --------------------------------------------------------------------------------------------
  // Motion
  // --------------------------------------------------------------------------------------------

  private loadGoal(): number {
    return Math.max(this.rain > 0.004 ? this.rain ** 0.6 : 0, CFG.mistLoad * this.mist);
  }

  /** It comes into view in the rain: it has been raining on it for a while. */
  private settle(): void {
    for (const cane of this.canes) {
      cane.load = this.loadGoal();
      cane.nod.set(0, -CFG.bowMax * cane.load, 0);
      cane.nodVel.set(0, 0, 0);
    }
  }

  /** One cane in the wind and under the rain: two damped swings of an elastic rod. */
  private swing(cane: Cane, dt: number): void {
    const { wind } = this;
    const { live, spec, omega, phase, nod: tilt, nodVel, whip: lash, whipVel } = cane;
    const last = spec.internodes * 3;
    const force = wind.windAt(live[last], live[last + 2]) * (1 + 0.25 * wander(wind.eddyTime * 0.6 + phase, 11));

    // Water gathers on it, is shaken off by gusts and dries.
    const goal = this.loadGoal();
    const time = goal > cane.load ? CFG.soakTime / Math.max(this.rain, this.mist * 0.4, 0.12) : CFG.dryTime;
    cane.load += (goal - cane.load) * (1 - Math.exp(-dt / time));
    if (force > CFG.shedWind) cane.load *= Math.exp(-CFG.shedRate * (force - CFG.shedWind) * dt);

    const push = (force - CFG.steadyWindShare * wind.breeze) * CFG.swayGain;
    const side = force * 0.42 * CFG.swayGain * wander(wind.eddyTime * 0.42 + phase, 12);
    const bent = CFG.swayMax * Math.tanh(push / CFG.swayMax);
    const damping = CFG.damping + CFG.dampingWind * force;
    // Laden with water it swings slower.
    const pace = omega / Math.sqrt(1 + 0.55 * cane.load);
    // Pressed down by the wind on its crown, it bobs a little too.
    const down = -CFG.bowMax * cane.load - 0.3 * Math.abs(bent) * (1 + 0.6 * wander(wind.eddyTime * 0.8 + phase, 13));
    A.set(wind.windDirX * bent - wind.windDirZ * side, down, wind.windDirZ * bent + wind.windDirX * side);
    ring(tilt, nodVel, A, pace, damping, dt);

    const flick = force * CFG.whipGain * 2.2;
    const along = wander(wind.eddyTime * 1.9 + phase, 14) * flick;
    const across = wander(wind.eddyTime * 1.6 + phase, 15) * flick * 0.6;
    A.set(wind.windDirX * along - wind.windDirZ * across, 0.4 * across, wind.windDirZ * along + wind.windDirX * across);
    ring(lash, whipVel, A, pace * CFG.whipRatio, CFG.whipDamping, dt);
  }

  private swingTwig(twig: Twig, dt: number): void {
    const { wind } = this;
    const { cane, tip, phase, bend, bendVel } = twig;
    // Eddies run through the grove downwind, so its foliage moves in waves.
    const t = wind.eddyTime + phase * 0.04;
    twig.wind = wind.windAt(tip.x, tip.z) * Math.max(1 + 0.5 * wander(t * 1.2 + phase * 0.3, 16), 0);
    const push = CFG.twigMax * Math.tanh(((twig.wind - CFG.steadyWindShare * wind.breeze) * CFG.twigGain) / CFG.twigMax);
    const side = twig.wind * 0.5 * CFG.twigGain * wander(t * 0.9 + phase, 17);
    A.set(
      wind.windDirX * push - wind.windDirZ * side,
      -CFG.twigSag * cane.load + 0.25 * twig.wind * CFG.twigGain * wander(t * 1.4 + phase, 18),
      wind.windDirZ * push + wind.windDirX * side,
    );
    ring(bend, bendVel, A, twig.omega / Math.sqrt(1 + 0.4 * cane.load), CFG.twigDamping, dt);
  }

  /** Raindrops tap single leaves down; they spring back. */
  private tapLeaves(dt: number): void {
    const { leaves } = this;
    for (let left = CFG.tapsPerSecond * this.rain * this.rain * dt; left > 0; left--) {
      if (Math.random() >= left) continue;
      const leaf = leaves[Math.floor(Math.random() * leaves.length)];
      leaf.tapVel -= CFG.tapKick * (0.5 + Math.random());
      leaf.twig.bendVel.y -= 0.14 * CFG.tapKick * Math.random();
    }
    const omega = Math.PI * 2 * CFG.tapHz;
    const kept = Math.exp(-2 * CFG.tapDamping * omega * dt);
    for (const leaf of leaves) {
      if (leaf.tap === 0 && leaf.tapVel === 0) continue;
      leaf.tapVel = (leaf.tapVel - omega * omega * leaf.tap * dt) * kept;
      leaf.tap += leaf.tapVel * dt;
      if (Math.abs(leaf.tap) + Math.abs(leaf.tapVel) < 1e-3) leaf.tap = leaf.tapVel = 0;
    }
  }

  /** Bends canes and twigs by their present swing. Every internode only turns, so nothing is stretched. */
  private pose(): void {
    for (const cane of this.canes) {
      const { spec, rest, live, restWay, liveWay, lengths, nod: tilt, whip: lash } = cane;
      const { hidden, internodes: count } = spec;
      // The part out of view has already moved where the cane comes into it.
      const moved = nodShift(hidden) * cane.length;
      let x = rest[0] + tilt.x * moved;
      let y = rest[1] + tilt.y * moved * 0.5;
      let z = rest[2] + tilt.z * moved;
      let run = 0;
      const visible = cane.length * (1 - hidden);
      for (let i = 0; i <= count; i++) {
        const k = i * 3;
        live[k] = x;
        live[k + 1] = y;
        live[k + 2] = z;
        const s = hidden + (1 - hidden) * Math.min((run + 0.5 * lengths[i]) / visible, 1);
        const n = nod(s);
        const w = whip(s);
        WAY.fromArray(restWay, k);
        WAY.x += tilt.x * n + lash.x * w;
        WAY.y += tilt.y * n + lash.y * w;
        WAY.z += tilt.z * n + lash.z * w;
        WAY.normalize().toArray(liveWay, k);
        x += WAY.x * lengths[i];
        y += WAY.y * lengths[i];
        z += WAY.z * lengths[i];
        run += lengths[i];
      }
    }
    for (const twig of this.twigs) {
      const { cane, node, rest, foot, tip, way, bend, length } = twig;
      const k = node * 3;
      foot.fromArray(cane.live, k);
      // It turns with the cane it grows on.
      way.copy(rest).add(A.fromArray(cane.liveWay, k)).sub(B.fromArray(cane.restWay, k)).add(bend).normalize();
      tip.copy(foot).addScaledVector(way, length);
    }
  }

  // --------------------------------------------------------------------------------------------
  // Drawing
  // --------------------------------------------------------------------------------------------

  /** What stays as it is until the grove is laid out anew: colour, kind and light of every piece. */
  private writeLooks(): void {
    const yellow = CFG.yellowShare[this.season];
    for (const { spec, layer, slots, shades } of this.canes) {
      const sheet = this.sheets[layer];
      for (let i = 0; i < spec.internodes; i++) {
        const at = slots[i] * 4;
        sheet.begin[at + 3] = BAMBOO_PART.internode;
        sheet.end[at + 3] = (spec.age * 7.3 + i * 0.37) % 1;
        sheet.face[at + 3] = shades[i];
        sheet.look[at + 2] = spec.age;
        sheet.look[at + 3] = 0;
      }
    }
    for (const { cane, node, slot, shade, own, terminal } of this.twigs) {
      const { layer, radii, spec } = cane;
      const sheet = this.sheets[layer];
      const at = slot * 4;
      sheet.begin[at + 3] = BAMBOO_PART.twig;
      sheet.end[at + 3] = own;
      sheet.face[at + 3] = shade;
      sheet.look[at + 2] = 0.3 + 0.5 * spec.age;
      sheet.look[at + 3] = terminal ? 0 : radii[node];
    }
    for (const { twig, slot, shade, hue, own } of this.leaves) {
      const sheet = this.sheets[twig.cane.layer];
      const at = slot * 4;
      sheet.begin[at + 3] = BAMBOO_PART.leaf;
      sheet.end[at + 3] = own;
      sheet.face[at + 3] = shade;
      // Straw for a few, all shades of green for the rest.
      sheet.look[at + 2] = hue < yellow ? 0.9 + 0.1 * own : 0.8 * hue;
      sheet.look[at + 3] = 0;
    }
  }

  private write(): void {
    const { bounds, wind, quiverTime } = this;
    const { cameraY, cameraZ } = bounds;
    for (const { spec, layer, slots, live, liveWay, lengths, radii } of this.canes) {
      const sheet = this.sheets[layer];
      const { internodes: count } = spec;
      for (let i = 0; i < count; i++) {
        const at = slots[i] * 4;
        const k = i * 3;
        put(sheet.from, at, live[k], live[k + 1], live[k + 2], radii[i]);
        put(sheet.to, at, live[k + 3], live[k + 4], live[k + 5], radii[i + 1]);
        // At a node both internodes run the same way, or their edges would not meet.
        const before = Math.max(k - 3, 0);
        const after = Math.min(k + 3, (count - 1) * 3);
        for (let c = 0; c < 3; c++) {
          sheet.begin[at + c] = 0.5 * (liveWay[before + c] + liveWay[k + c]) * lengths[i];
          sheet.end[at + c] = 0.5 * (liveWay[k + c] + liveWay[after + c]) * lengths[i];
        }
        sheet.look[at] = lensBlurAt(bounds, live[k + 1], live[k + 2]);
        sheet.look[at + 1] = lensBlurAt(bounds, live[k + 4], live[k + 5]);
      }
    }
    for (const { cane, slot, foot, tip, way, rest, length, radius } of this.twigs) {
      const sheet = this.sheets[cane.layer];
      const at = slot * 4;
      put(sheet.from, at, foot.x, foot.y, foot.z, radius);
      put(sheet.to, at, tip.x, tip.y, tip.z, radius * 0.45);
      // Bent more toward its tip: it sets out nearer its resting direction.
      A.copy(way).lerp(rest, 0.4).normalize().multiplyScalar(length);
      B.copy(way).multiplyScalar(2).sub(rest).normalize().multiplyScalar(length);
      A.toArray(sheet.begin, at);
      B.toArray(sheet.end, at);
      sheet.look[at] = lensBlurAt(bounds, foot.y, foot.z);
      sheet.look[at + 1] = lensBlurAt(bounds, tip.y, tip.z);
    }
    for (const leaf of this.leaves) {
      const { twig, length, rate, phase, middle, slot } = leaf;
      const { layer, load } = twig.cane;
      const sheet = this.sheets[layer];
      const at = slot * 4;
      const t = quiverTime * rate + phase;
      const amp = Math.min(CFG.quiverCalm + CFG.quiverWind * twig.wind, CFG.quiverMax);
      const flap = amp * wander(t * 1.1, 19);
      const waggle = 0.55 * amp * wander(t * 0.8, 20);
      const stream = Math.min(twig.wind * CFG.leafStream * (0.8 + 0.4 * leaf.own), CFG.leafStreamMax);

      WAY.copy(leaf.rest).add(twig.way).sub(twig.rest);
      const { x: headX, z: headZ } = WAY;
      // Blown against the way it grows, a leaf swings round to one side on its stalk; it does not fold back.
      const against = Math.max(-(headX * wind.windDirX + headZ * wind.windDirZ), 0) * stream;
      const blown = stream - 0.6 * against;
      const round = (leaf.own < 0.5 ? -1.1 : 1.1) * against;
      WAY.x += wind.windDirX * blown - wind.windDirZ * round - headZ * waggle;
      WAY.y += flap + leaf.tap - CFG.leafSag * load;
      WAY.z += wind.windDirZ * blown + wind.windDirX * round + headX * waggle;
      // One that points straight away from the viewer would shrink to a dot: it hangs only so steeply.
      const level = Math.hypot(WAY.x, WAY.z);
      WAY.y = Math.max(WAY.y, 0) + CFG.steepest * level * Math.tanh(Math.min(WAY.y, 0) / (CFG.steepest * level + 1e-4));
      WAY.normalize();
      A.copy(twig.foot).lerp(twig.tip, leaf.at);
      SIGHT.set(-A.x, cameraY - A.y, cameraZ - A.z).normalize();

      // Its face: up, rolled a little to one side. Turned about its own length it yields ever more the
      // farther it is from facing the viewer (`turnMost` at most), so it never shows its edge.
      FACE.copy(UP).addScaledVector(WAY, -WAY.y);
      RIGHT.crossVectors(WAY, FACE);
      const roll = leaf.roll + 1.5 * amp * wander(t * 1.35, 21);
      FACE.multiplyScalar(Math.cos(roll)).addScaledVector(RIGHT, Math.sin(roll));
      SIGHT.addScaledVector(WAY, -WAY.dot(SIGHT)).normalize();
      RIGHT.crossVectors(WAY, SIGHT);
      const turned = CFG.turnMost * FACE.dot(RIGHT);
      FACE.copy(SIGHT).multiplyScalar(Math.cos(turned)).addScaledVector(RIGHT, Math.sin(turned));

      // Curved: it sets out higher and hangs at its tip, which the wind carries on.
      const curl = leaf.curl * (1 + 0.5 * load) - 0.5 * flap;
      const flown = 0.3 * stream;
      C.copy(A).addScaledVector(WAY, length);
      middle.copy(A).lerp(C, 0.5);
      put(sheet.from, at, A.x, A.y, A.z, BLADE_SLENDER * length);
      put(sheet.to, at, C.x, C.y, C.z, 0);
      sheet.begin[at] = (WAY.x - wind.windDirX * flown) * length;
      sheet.begin[at + 1] = (WAY.y + curl) * length;
      sheet.begin[at + 2] = (WAY.z - wind.windDirZ * flown) * length;
      sheet.end[at] = (WAY.x + wind.windDirX * flown) * length;
      sheet.end[at + 1] = (WAY.y - curl) * length;
      sheet.end[at + 2] = (WAY.z + wind.windDirZ * flown) * length;
      sheet.face[at] = FACE.x;
      sheet.face[at + 1] = FACE.y;
      sheet.face[at + 2] = FACE.z;
      sheet.look[at] = lensBlurAt(bounds, A.y, A.z);
      sheet.look[at + 1] = lensBlurAt(bounds, C.y, C.z);
    }
    for (const sheet of this.sheets) sheet.flush();
    if (this.shadowMesh.visible) this.writeShade();
  }

  /** Its shade on the floor, laid out along the viewer's line of sight like that of the boughs. */
  private writeShade(): void {
    const { bedDepth: bed, cameraY, cameraZ } = this.bounds;
    const [slantX, slantZ] = POND_CONFIG.koi.shadowSlant;
    const { shadowSunReachScale } = POND_CONFIG.foliage.branches;
    for (let i = 0; i < this.shading.length; i++) {
      const { foot, tip, way } = this.shading[i];
      A.addVectors(foot, tip).multiplyScalar(0.5);
      const reach = (bed + A.y) * shadowSunReachScale;
      const follow = (cameraY + bed) / (cameraY - A.y);
      QUAT.setFromAxisAngle(UP, Math.atan2(-way.x, -way.z));
      A.set(
        A.x * follow + (this.shadowOffsetX + slantX) * reach,
        -bed + 0.11,
        cameraZ + (A.z - cameraZ) * follow + (this.shadowOffsetZ + slantZ) * reach,
      );
      this.shadowMesh.setMatrixAt(i, MATRIX.compose(A, QUAT, B.setScalar(CFG.shadowClusterSize)));
    }
    this.shadowMesh.instanceMatrix.needsUpdate = true;
  }

  private syncSun(): void {
    // Matches the surface scene's sun light, which brightens with lightning.
    (this.material.uniforms.uSun.value as THREE.Color)
      .copy(this.sunColor)
      .multiplyScalar(this.sunIntensity + this.flash * 1.45);
  }
}

/** Direction of something that grows on wood running `along`: turned to its side by `turn.x`, sloping by `turn.y`. */
function branchOff(along: THREE.Vector3, turn: THREE.Vector2, out: THREE.Vector3): void {
  const heading = Math.atan2(along.z, along.x) + turn.x;
  out.set(Math.cos(heading), 0.45 * along.y + turn.y, Math.sin(heading)).normalize();
}

const put = (to: Float32Array, at: number, x: number, y: number, z: number, w: number): void => {
  to[at] = x;
  to[at + 1] = y;
  to[at + 2] = z;
  to[at + 3] = w;
};

/** A swing with too little damping to stop at once: it overshoots its goal and settles in a few beats. */
function ring(at: THREE.Vector3, vel: THREE.Vector3, goal: THREE.Vector3, omega: number, damping: number, dt: number): void {
  const pull = omega * omega * dt;
  const kept = Math.exp(-2 * damping * omega * dt);
  vel.x = (vel.x + (goal.x - at.x) * pull) * kept;
  vel.y = (vel.y + (goal.y - at.y) * pull) * kept;
  vel.z = (vel.z + (goal.z - at.z) * pull) * kept;
  at.addScaledVector(vel, dt);
}
