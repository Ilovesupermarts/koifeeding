import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { StoneSurface } from '../fauna/StoneSurface';
import type { PondHabitat } from '../pond/PondHabitat';
import { createRng } from '../pond/rockGeometry';
import type { AtmosphereState, FountainDisturbance, PondBounds } from '../types/pond';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import { pondFrustumCenterZAtY, pondHalfWidthAtZ, pondNormFromXZ, pondViewScaleAtY } from '../utils/pondFrustum';
import { LEAF_BEND_GLSL } from './canopyFoliage';
import { LEAF_CURL, LEAF_PLANE_SIZE, type LeafLanding, type LeafPaintings } from './FallingLeaves';
import { LEAF_UNDERSIDE_GLSL, WATERLINE_GLSL, type LoosePaintings } from './leafTexture';
import { WET_LEAF_GLSL, type WetLeafUniforms } from './leafWetness';
import type { BranchLeafDetachment } from './OverhangingBranches';
import { LEAF_SCALES, type LeafKind } from './seasonLeaves';

const CFG = POND_CONFIG.autumn.litter;
const v3 = (c: readonly number[]): string => `vec3(${c.map(f).join(', ')})`;
const UP = new THREE.Vector3(0, 1, 0);

/** What leaves lie on besides the boulders: the corner fountain's stones and its bamboo. */
export interface LitterFountain {
  /** Height of its stones at (x, z), -Infinity beside them. */
  stoneAt(x: number, z: number): number;
  /** Crest of the culm this far behind its mouth; writes the way it runs (towards the water). */
  spoutCrest(back: number, out: THREE.Vector3, along: THREE.Vector3): void;
}

/** A lily pad as a place for leaves. */
export interface LitterPad {
  readonly mesh: THREE.Object3D;
  readonly scale: number;
  readonly afloat: boolean;
}

interface LitterLeaf {
  kind: LeafKind;
  variant: number;
  scale: number;
  /** Where it lies: in the world, or on its pad (x, z in the pad's own units). */
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  /** Shape of its blade (`LEAF_BEND_GLSL`), and how the stone under it is bent. */
  readonly bend: THREE.Vector3;
  readonly ground: THREE.Vector2;
  /** 1 soaked at the waterline .. 0 dry. */
  wet: number;
  /** How far it has browned. */
  old: number;
  flipped: boolean;
  /** Can be lifted by a gust. */
  loose: boolean;
  pad: LitterPad | null;
  /** Came down just now: how far (1 .. 0) it still is in the pose it landed in. */
  settling: number;
  readonly fromPosition: THREE.Vector3;
  readonly fromQuaternion: THREE.Quaternion;
}

type HeightAt = (x: number, z: number) => number;

/**
 * Autumn: fallen leaves lying about the garden. Dry ones, curled, on boulders and the fountain's
 * stones, where it is level or a hollow holds them; dark wet ones stuck to the rock at the
 * waterline; a few on the lily pads, riding along; one or two draped over the bamboo. Crimson under
 * the maples, gold under the ginkgo. Leaves that come down on a stone stay there (`settle()`), and
 * gusts lift others off and carry them onto the pond (`lift()`).
 *
 * Two draw calls: the leaves' soft shadows on what they lie on, and the leaves. In the other seasons
 * there are none.
 */
export class LeafLitter {
  public readonly group = new THREE.Group();

  private readonly leaves: LitterLeaf[] = [];
  /** Those on pads come last, so that only their part of the buffers moves with the water. */
  private riders = 0;
  /** How many lay there when the season began: more may gather, up to `CFG.gathers`. */
  private planned = 0;
  private settling = false;
  private paintings: LeafPaintings | null = null;
  private surfaces: StoneSurface[] = [];
  private disturbance: Readonly<FountainDisturbance> | null = null;
  private bounds!: PondBounds;
  private rng = createRng(1);

  private readonly mesh: THREE.InstancedMesh;
  private readonly shadowMesh: THREE.InstancedMesh;
  private readonly bend: THREE.InstancedBufferAttribute;
  private readonly look: THREE.InstancedBufferAttribute;
  private readonly ground: THREE.InstancedBufferAttribute;
  private readonly shadowLayer: THREE.InstancedBufferAttribute;
  private readonly uStir = { value: 0 };
  private readonly uTime = { value: 0 };
  private readonly uCast = { value: new THREE.Vector2() };
  private readonly uShadow = { value: 0.5 };

  private readonly lifted: BranchLeafDetachment = {
    kind: 'momiji',
    variant: 0,
    scale: 1,
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    bend: new THREE.Vector3(),
    branchZone: 'lower',
    shade: 1,
    emerges: false,
  };
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpTurn = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpAxis = new THREE.Vector3();

  constructor(loose: LoosePaintings, wet: WetLeafUniforms) {
    const attribute = (size: number): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(new Float32Array(CFG.most * size), size);
    this.bend = attribute(4);
    this.look = attribute(4);
    this.ground = attribute(2);
    this.shadowLayer = attribute(1);

    const blade = new THREE.PlaneGeometry(1, 1, 6, 6).rotateX(-Math.PI / 2);
    blade.setAttribute('aBend', this.bend);
    blade.setAttribute('aLook', this.look);
    this.mesh = new THREE.InstancedMesh(blade, createLyingLeafMaterial(loose, wet, this.uStir, this.uTime, false), CFG.most);
    this.mesh.renderOrder = 14.4;

    const patch = new THREE.PlaneGeometry(1.24, 1.24, 4, 4).rotateX(-Math.PI / 2);
    patch.setAttribute('aGround', this.ground);
    patch.setAttribute('aLayer', this.shadowLayer);
    this.shadowMesh = new THREE.InstancedMesh(patch, this.createShadowMaterial(loose), CFG.most);
    // Both lie in the same places.
    this.shadowMesh.instanceMatrix = this.mesh.instanceMatrix;
    this.shadowMesh.renderOrder = 14.3;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (const mesh of [this.shadowMesh, this.mesh]) {
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.group.add(mesh);
    }
  }

  /**
   * Strews the garden's stones and pads anew (new season or layout), or clears them (`paintings`
   * null).
   */
  public strew(
    paintings: LeafPaintings | null,
    bounds: PondBounds,
    habitat: PondHabitat,
    pads: readonly LitterPad[],
    fountain: LitterFountain | null,
    disturbance: Readonly<FountainDisturbance> | null,
  ): void {
    this.paintings = paintings;
    this.bounds = bounds;
    this.disturbance = disturbance;
    this.leaves.length = 0;
    this.riders = 0;
    this.surfaces = [];
    this.settling = false;
    if (paintings) {
      this.rng = createRng(CFG.seed);
      for (const stone of habitat.rocks) {
        if (stone.rock.kind !== 'shoreline') continue;
        const surface = new StoneSurface(stone, -0.3);
        this.surfaces.push(surface);
        const { x, z, radius } = stone.rock;
        this.strewStone((px, pz) => surface.heightAt(px, pz), x, z, radius);
      }
      if (fountain && disturbance) {
        const { stoneCenterX: x, stoneCenterZ: z } = disturbance;
        this.strewStone((px, pz) => fountain.stoneAt(px, pz), x, z, CFG.fountainRadius);
        for (const back of CFG.onBamboo) this.drape(fountain, back);
      }
      // Lowest first: whatever lies on top is drawn last.
      this.leaves.sort((a, b) => a.position.y - b.position.y);
      const before = this.leaves.length;
      this.strewPads(pads);
      this.riders = this.leaves.length - before;
    }
    this.planned = this.leaves.length;
    this.writeAll();
  }

  public update(dt: number, time: number, windStrength: number): void {
    if (this.leaves.length === 0) return;
    this.uTime.value = time % 1000;
    this.uStir.value = CFG.stir * THREE.MathUtils.smoothstep(windStrength, 0.18, 0.9);
    if (this.settling) {
      this.settling = false;
      for (const leaf of this.leaves) {
        if (leaf.settling === 0) continue;
        leaf.settling = Math.max(0, leaf.settling - dt / CFG.settleTime);
        if (leaf.settling > 0) this.settling = true;
      }
      this.poseFrom(0);
    } else if (this.riders > 0) {
      this.poseFrom(this.leaves.length - this.riders);
    }
  }

  public applyAtmosphere(atm: AtmosphereState): void {
    this.uCast.value.set(atm.shadowOffset[0], atm.shadowOffset[1]).multiplyScalar(CFG.shadowCast).clampLength(0, 0.12);
    this.uShadow.value = CFG.shadow * (0.45 + 0.55 * atm.shadowStrength);
  }

  /** A place on a boulder for a falling leaf, above all where the wind has taken some away. */
  public wanted(out: THREE.Vector3): boolean {
    if (!this.paintings || this.surfaces.length === 0) return false;
    if (this.rng() > (this.leaves.length < this.planned ? CFG.refills : CFG.strays)) return false;
    const { rock } = this.surfaces[Math.floor(this.rng() * this.surfaces.length)].stone;
    for (let attempt = 0; attempt < 8; attempt++) {
      const angle = this.rng() * Math.PI * 2;
      const reach = Math.sqrt(this.rng()) * rock.radius * 0.6;
      out.set(rock.x + Math.cos(angle) * reach, 0, rock.z + Math.sin(angle) * reach);
      for (const surface of this.surfaces) {
        if (surface.stone.rock !== rock) continue;
        out.y = surface.restOn(out.x, out.z, 0.12, this.tmpNormal);
        if (out.y > CFG.wetBelow && this.tmpNormal.y > CFG.holdsFrom && this.inView(out.x, out.y, out.z, 0)) return true;
      }
    }
    return false;
  }

  /** A falling leaf has come down on a stone: if it finds a hold there it stays. */
  public settle(landing: Readonly<LeafLanding>, bend: Readonly<THREE.Vector3>): boolean {
    if (!this.paintings || this.leaves.length >= Math.min(this.planned + CFG.gathers, CFG.most)) return false;
    const { x, z } = landing.position;
    const r = landing.scale * LEAF_PLANE_SIZE * 0.3;
    for (const surface of this.surfaces) {
      const y = surface.restOn(x, z, r, this.tmpNormal);
      if (y < CFG.wetBelow || this.tmpNormal.y < CFG.holdsFrom) continue;
      const leaf = this.add(landing.kind, landing.variant, landing.scale, (px, pz) => surface.heightAt(px, pz), x, y, z);
      // It stays lying the way it came down.
      const heading = this.tmpAxis.set(0, 0, 1).applyQuaternion(landing.quaternion);
      leaf.flipped = this.tmpScale.set(0, 1, 0).applyQuaternion(landing.quaternion).y < 0;
      this.lay(leaf, Math.atan2(heading.x, heading.z), 0.12);
      leaf.bend.set(leaf.ground.x + Math.abs(bend.x), leaf.ground.y + Math.abs(bend.y), bend.z);
      leaf.old = 0;
      leaf.settling = 1;
      leaf.fromPosition.copy(landing.position);
      leaf.fromQuaternion.copy(landing.quaternion);
      // Those on pads stay last.
      this.leaves.splice(this.leaves.length - 1 - this.riders, 0, this.leaves.pop()!);
      this.settling = true;
      this.writeAll();
      return true;
    }
    return false;
  }

  /** A gust tears at the leaves: one dry, loose one lets go (`null`: none does). Read it at once. */
  public lift(windX: number, windZ: number, strength: number): Readonly<BranchLeafDetachment> | null {
    const onStones = this.leaves.length - this.riders;
    // Never the last ones: the stones stay strewn.
    if (onStones < this.planned * CFG.keeps || onStones === 0) return null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const i = Math.floor(this.rng() * onStones);
      const leaf = this.leaves[i];
      if (!leaf.loose || leaf.settling > 0) continue;
      const out = this.lifted;
      out.kind = leaf.kind;
      out.variant = leaf.variant;
      out.scale = leaf.scale;
      out.position.copy(leaf.position).y += 0.03;
      out.quaternion.copy(leaf.quaternion);
      if (leaf.flipped) out.quaternion.multiply(FLIP);
      out.bend.copy(leaf.bend);
      const push = (1.1 + 1.5 * strength) * (0.8 + 0.4 * this.rng());
      out.velocity.set(windX * push, 1.5 + 1.3 * this.rng(), windZ * push);
      this.leaves.splice(i, 1);
      this.writeAll();
      return out;
    }
    return null;
  }

  public dispose(): void {
    for (const mesh of [this.mesh, this.shadowMesh]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
  }

  // ---------------------------------------------------------------------------------------------

  private add(kind: LeafKind, variant: number, scale: number, heightAt: HeightAt, x: number, y: number, z: number): LitterLeaf {
    const { rng } = this;
    const leaf: LitterLeaf = {
      kind,
      variant,
      scale,
      position: new THREE.Vector3(x, y, z),
      quaternion: new THREE.Quaternion(),
      bend: new THREE.Vector3(),
      ground: new THREE.Vector2(),
      wet: 0,
      old: rng() ** 2,
      flipped: rng() < CFG.flipped,
      loose: true,
      pad: null,
      settling: 0,
      fromPosition: new THREE.Vector3(),
      fromQuaternion: new THREE.Quaternion(),
    };
    // How the ground falls away under it, along its own axes and across (the same for both: close enough).
    const r = scale * LEAF_PLANE_SIZE * 0.4;
    let around = 0;
    for (let i = 0; i < 6; i++) {
      const h = heightAt(x + Math.cos(i * 1.0472) * r, z + Math.sin(i * 1.0472) * r);
      around += Number.isFinite(h) ? h : y - r;
    }
    const size = scale * LEAF_PLANE_SIZE;
    const falls = THREE.MathUtils.clamp(((around / 6 - heightAt(x, z)) / (r * r)) * size, -0.5, 0.3);
    leaf.ground.setScalar(Number.isFinite(falls) ? falls : 0);
    this.leaves.push(leaf);
    return leaf;
  }

  /** Lays it along the ground whose normal is in `tmpNormal`, a little askew. */
  private lay(leaf: LitterLeaf, heading: number, askew: number): void {
    const { rng } = this;
    const n = this.tmpNormal;
    n.x += (rng() - 0.5) * 2 * askew;
    n.z += (rng() - 0.5) * 2 * askew;
    n.normalize();
    leaf.quaternion.setFromUnitVectors(UP, n).multiply(this.tmpTurn.setFromAxisAngle(UP, heading));
  }

  /** Dry leaves curl up at the rim, one way more than the other. */
  private curl(leaf: LitterLeaf, much: number): void {
    const { rng } = this;
    const curl = LEAF_CURL * LEAF_PLANE_SIZE * much;
    leaf.bend.set(
      leaf.ground.x * 0.8 + curl * (0.4 + 2.2 * rng() ** 2),
      leaf.ground.y * 0.8 + curl * (0.4 + 2.2 * rng() ** 2),
      (rng() - 0.5) * 2.2 * curl,
    );
  }

  /** Maple under the maples, ginkgo under the ginkgo on the near left bank, mixed elsewhere. */
  private pickKind(x: number, z: number): LeafKind {
    const { u, v } = pondNormFromXZ(this.bounds, x, z);
    const underGinkgo = CFG.ginkgoPlaces.some(([pu, pv, reach]) => Math.hypot(u - pu, v - pv) < reach);
    return this.rng() < (underGinkgo ? 0.8 : CFG.ginkgoShare) ? 'ginkgo' : 'momiji';
  }

  private pick(kind: LeafKind): { variant: number; scale: number } {
    const { rng } = this;
    const [smallest, spread] = LEAF_SCALES[kind];
    return {
      variant: Math.floor(rng() * this.paintings!.variants[kind]),
      scale: (smallest + rng() * spread) * CFG.size[0] * THREE.MathUtils.lerp(CFG.size[1], 1, rng()),
    };
  }

  private inView(x: number, y: number, z: number, room: number): boolean {
    const view = pondViewScaleAtY(this.bounds, y);
    const waterZ = (z - pondFrustumCenterZAtY(this.bounds, y)) / view;
    return (
      waterZ > this.bounds.topZ - room &&
      waterZ < this.bounds.bottomZ + room &&
      Math.abs(x / view) < pondHalfWidthAtZ(this.bounds, waterZ) + room
    );
  }

  private strewStone(heightAt: HeightAt, cx: number, cz: number, radius: number): void {
    const { rng, leaves } = this;
    const first = leaves.length;
    const normal = this.tmpNormal;
    const dry = Math.round(CFG.perArea * radius * radius * (0.7 + 0.6 * rng()));
    for (let i = 0; i < dry && leaves.length < CFG.most - 24; i++) {
      let best = -Infinity;
      let bx = 0;
      let bz = 0;
      let by = 0;
      const size = LEAF_PLANE_SIZE * CFG.size[0];
      for (let k = 0; k < CFG.tries; k++) {
        const angle = rng() * Math.PI * 2;
        const reach = Math.sqrt(rng()) * radius * 1.1;
        const x = cx + Math.cos(angle) * reach;
        const z = cz + Math.sin(angle) * reach;
        const y = restOn(heightAt, x, z, size * 0.3, normal, -Infinity);
        if (y < CFG.wetBelow || normal.y < CFG.holdsFrom || !this.inView(x, y, z, 0.15) || this.splashed(x, z)) continue;
        // Hollows hold them, and they come to lie by others, but hardly on top of them.
        let score = normal.y * 1.2 + hollow * 9 + rng() * 0.7;
        for (let j = first; j < leaves.length; j++) {
          const apart = Math.hypot(leaves[j].position.x - x, leaves[j].position.z - z) / size;
          if (apart < 0.62) score -= (0.62 - apart) * 5;
          else if (apart < 1.1) score += 0.22;
        }
        if (score <= best) continue;
        best = score;
        [bx, by, bz] = [x, y, z];
      }
      if (best < 0.45) continue;
      const kind = this.pickKind(bx, bz);
      const { variant, scale } = this.pick(kind);
      const y = restOn(heightAt, bx, bz, scale * LEAF_PLANE_SIZE * 0.3, normal, by);
      const leaf = this.add(kind, variant, scale, heightAt, bx, y + 0.016, bz);
      this.lay(leaf, rng() * Math.PI * 2, 0.16);
      this.curl(leaf, 1);
    }
    // Soaked ones stick to the rock where the water licks at it, half in, half out.
    const soaked = Math.round(CFG.soakedPerRadius * radius * (0.5 + rng()));
    for (let i = 0, misses = 0; i < soaked && misses < 30 && leaves.length < CFG.most - 24; ) {
      const angle = rng() * Math.PI * 2;
      const want = THREE.MathUtils.lerp(0.02, 0.09, rng());
      let at = 0;
      for (let reach = radius * 1.35; reach > radius * 0.4 && at === 0; reach -= 0.02) {
        if (heightAt(cx + Math.cos(angle) * reach, cz + Math.sin(angle) * reach) > want) at = reach;
      }
      const x = cx + Math.cos(angle) * at;
      const z = cz + Math.sin(angle) * at;
      const clear = leaves.every(({ position: p }) => Math.hypot(p.x - x, p.z - z) > 0.3);
      const y = at > 0 ? restOn(heightAt, x, z, 0.1, normal, -0.03) : -Infinity;
      if (y === -Infinity || !clear || normal.y < 0.35 || !this.inView(x, y, z, 0) || this.splashed(x, z)) {
        misses++;
        continue;
      }
      i++;
      const kind = this.pickKind(x, z);
      const { variant, scale } = this.pick(kind);
      const leaf = this.add(kind, variant, scale * 0.92, heightAt, x, y + 0.008, z);
      leaf.wet = 1;
      leaf.loose = false;
      this.lay(leaf, rng() * Math.PI * 2, 0.04);
      leaf.bend.set(leaf.ground.x * 0.9, leaf.ground.y * 0.9, 0);
    }
  }

  /** Nothing stays where the fountain's water strikes. */
  private splashed(x: number, z: number): boolean {
    const d = this.disturbance;
    return d !== null && Math.hypot(x - d.impactX, z - d.impactZ) < d.plungeRadius + 0.25;
  }

  /** One lies across the culm, hanging down on both sides. */
  private drape(fountain: LitterFountain, back: number): void {
    const { tmpPos: at, tmpAxis: along, rng } = this;
    fountain.spoutCrest(back, at, along);
    const kind: LeafKind = 'momiji';
    const { variant, scale } = this.pick(kind);
    const leaf = this.add(kind, variant, scale * 0.9, () => at.y, at.x, at.y + 0.012, at.z);
    leaf.loose = false;
    leaf.flipped = false;
    leaf.ground.set(-0.85, 0);
    leaf.bend.set(-0.8, 0.05, 0.1);
    // Its own z axis (the stem) runs along the culm, upright across it.
    const side = this.tmpScale.crossVectors(UP, along).normalize();
    const up = this.tmpNormal.crossVectors(along, side).normalize();
    leaf.quaternion.setFromRotationMatrix(this.tmpMatrix.makeBasis(side, up, along));
    leaf.quaternion.multiply(this.tmpTurn.setFromAxisAngle(UP, (rng() - 0.5) * 0.5));
  }

  private strewPads(pads: readonly LitterPad[]): void {
    const { rng } = this;
    pads.forEach((pad) => {
      if (!pad.afloat) return;
      const count = rng() < CFG.onPads ? (rng() < 0.3 ? 2 : 1) : 0;
      for (let i = 0; i < count; i++) {
        const angle = rng() * Math.PI * 2;
        const r = 0.12 + 0.2 * rng();
        const kind: LeafKind = rng() < 0.5 ? 'ginkgo' : 'momiji';
        const { variant, scale } = this.pick(kind);
        const leaf = this.add(kind, variant, scale * 0.94, () => 0, Math.cos(angle) * r, 0.022, Math.sin(angle) * r);
        leaf.pad = pad;
        leaf.loose = false;
        this.tmpNormal.copy(UP);
        this.lay(leaf, rng() * Math.PI * 2, 0.06);
        this.curl(leaf, 0.7);
      }
    });
  }

  /** Writes the whole litter into the buffers. */
  private writeAll(): void {
    const count = this.leaves.length;
    this.mesh.count = this.shadowMesh.count = count;
    this.mesh.visible = this.shadowMesh.visible = count > 0;
    if (count === 0) return;
    const { layers } = this.paintings!;
    this.leaves.forEach((leaf, i) => {
      const layer = layers[leaf.kind] + leaf.variant;
      this.bend.setXYZW(i, leaf.bend.x, leaf.bend.y, leaf.bend.z, leaf.loose ? 1 : 0);
      this.look.setXYZW(i, layer, leaf.wet, leaf.old, leaf.flipped ? -1 : 1);
      this.ground.setXY(i, leaf.ground.x, leaf.ground.y);
      this.shadowLayer.setX(i, layer);
    });
    for (const attribute of [this.bend, this.look, this.ground, this.shadowLayer]) attribute.needsUpdate = true;
    this.poseFrom(0);
  }

  private poseFrom(from: number): void {
    const { tmpPos: p, tmpQuat: q } = this;
    for (let i = from; i < this.leaves.length; i++) {
      const leaf = this.leaves[i];
      p.copy(leaf.position);
      q.copy(leaf.quaternion);
      const { pad } = leaf;
      if (pad) {
        p.multiplyScalar(pad.scale).applyQuaternion(pad.mesh.quaternion).add(pad.mesh.position);
        q.premultiply(pad.mesh.quaternion);
      } else if (leaf.settling > 0) {
        const t = leaf.settling * leaf.settling;
        p.lerp(leaf.fromPosition, t);
        q.slerp(leaf.flipped ? this.tmpTurn.copy(leaf.fromQuaternion).multiply(FLIP) : leaf.fromQuaternion, t);
      }
      this.mesh.setMatrixAt(i, this.tmpMatrix.compose(p, q, this.tmpScale.setScalar(leaf.scale * LEAF_PLANE_SIZE)));
    }
    const { instanceMatrix } = this.mesh;
    // (Ranges gather until the next upload, which clears them.)
    if (instanceMatrix.updateRanges.length > 8) {
      instanceMatrix.clearUpdateRanges();
      from = 0;
    }
    instanceMatrix.addUpdateRange(from * 16, (this.leaves.length - from) * 16);
    instanceMatrix.needsUpdate = true;
  }

  /** The leaf's own outline, blurred and slid away from the light, on the ground it lies on. */
  private createShadowMaterial(loose: LoosePaintings): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: { uLoose: loose.uLoose, uCast: this.uCast, uStrength: this.uShadow },
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute vec2 aGround;
        attribute float aLayer;
        uniform vec2 uCast;
        varying vec2 vUv;
        flat varying float vLayer;
        varying float vHeight;
        ${LEAF_BEND_GLSL}
        void main() {
          vec3 p = vec3(position.x, bladeHeight(position.xz, vec3(aGround, 0.0)) - 0.02, position.z);
          float size = length(instanceMatrix[0].xyz);
          vec2 slid = vec2(dot(instanceMatrix[0].xz, uCast), dot(instanceMatrix[2].xz, uCast)) / (size * size);
          vUv = vec2(position.x - slid.x, -(position.z - slid.y)) + 0.5;
          vLayer = aLayer;
          vec4 world = instanceMatrix * vec4(p, 1.0);
          vHeight = world.y;
          gl_Position = projectionMatrix * viewMatrix * world;
          // It lies on the rock, not in it.
          gl_Position.z -= 0.0011 * gl_Position.w;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler2DArray;
        uniform sampler2DArray uLoose;
        uniform float uStrength;
        varying vec2 vUv;
        flat varying float vLayer;
        varying float vHeight;
        void main() {
          float soft = textureLod(uLoose, vec3(clamp(vUv, 0.02, 0.98), vLayer), 4.3).a * 0.6
                     + textureLod(uLoose, vec3(clamp(vUv, 0.02, 0.98), vLayer), 5.3).a * 0.4;
          float a = smoothstep(0.02, 0.85, soft) * uStrength * smoothstep(0.0, 0.02, vHeight);
          if (a < 0.004) discard;
          gl_FragColor = vec4(0.006, 0.006, 0.005, a);
        }
      `,
    });
  }
}

/** Turns a leaf onto its face, stem where it was. */
const FLIP = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);

/** How deep the last spot `restOn()` looked at lies below what is round it. */
let hollow = 0;

/** Height and normal of the ground under something of radius `r` (`StoneSurface.restOn()` for any ground). */
function restOn(heightAt: HeightAt, x: number, z: number, r: number, normal: THREE.Vector3, fallback: number): number {
  let sum = 0;
  let slopeX = 0;
  let slopeZ = 0;
  let highest = -Infinity;
  for (let i = 0; i < 8; i++) {
    const dx = Math.cos((i / 4) * Math.PI) * r;
    const dz = Math.sin((i / 4) * Math.PI) * r;
    const y = Math.max(heightAt(x + dx, z + dz), fallback);
    if (y === -Infinity) return -Infinity;
    sum += y;
    slopeX += y * dx;
    slopeZ += y * dz;
    highest = Math.max(highest, y);
  }
  const middle = Math.max(heightAt(x, z), fallback);
  if (middle === -Infinity) return -Infinity;
  normal.set(-slopeX / (4 * r * r), 1, -slopeZ / (4 * r * r)).normalize();
  hollow = THREE.MathUtils.clamp(sum / 8 - middle, -0.06, 0.06);
  return Math.max(middle, (sum / 8) * 0.7 + highest * 0.3 - 0.01);
}

/** Shade of a floating leaf on those it lies on, in the room round its painting. */
const AFLOAT_SHADE = /* glsl */ `
        float soft = smoothstep(0.06, 0.8, textureLod(uLoose, vec3(leafUv, vLook.x), 3.6).a) * ${f(POND_CONFIG.autumn.drifts.shade)};
        float whole = diffuseColor.a + soft * (1.0 - diffuseColor.a);
        diffuseColor.rgb *= diffuseColor.a / max(whole, 0.01);
        diffuseColor.a = whole;`;

/**
 * Leaves lying on something: painted, bent as the instance says, browned and soaked. `afloat`: on the
 * water, where each also lays a soft shade on whatever lies under its rim.
 */
export function createLyingLeafMaterial(
  loose: LoosePaintings,
  wet: WetLeafUniforms,
  uStir: THREE.IUniform<number>,
  uLitterTime: THREE.IUniform<number>,
  afloat: boolean,
): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    transparent: true,
    depthWrite: false,
    alphaTest: afloat ? 0.01 : 0.14,
    roughness: 0.66,
    metalness: 0,
    side: THREE.DoubleSide,
    forceSinglePass: true,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wet, loose, { uStir, uLitterTime });
    const varyings = /* glsl */ `
      varying vec2 vPlane;
      flat varying vec4 vLook; // painting, wet, old, +1 upper face up (-1 underside)
      varying vec3 vBladeX;
      varying vec3 vBladeZ;
      varying float vLeafHeight;
    `;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBend; // shape of the blade, and how freely its rim stirs in the wind
        attribute vec4 aLook;
        uniform float uStir;
        uniform float uLitterTime;
        ${varyings}
        ${LEAF_BEND_GLSL}`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        /* glsl */ `
        vPlane = position.xz;
        vLook = aLook;
        float stir = uStir * aBend.w * sin(uLitterTime * 9.0 + instanceMatrix[3].x * 7.0 + instanceMatrix[3].z * 11.0 + position.x * 2.0);
        vec3 bend = aBend.xyz + vec3(0.7, 0.5, 0.4) * max(stir, 0.0);
        vec2 blade = onBlade(position.xz, 0.5);
        vec2 slope = bladeSlope(blade, bend);
        vec3 objectNormal = normalize(vec3(-slope.x, 1.0, -slope.y));`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        vec3 transformed = vec3(position.x, bladeHeight(blade, bend), position.z);
        mat3 turn = mat3(normalize(instanceMatrix[0].xyz), normalize(instanceMatrix[1].xyz), normalize(instanceMatrix[2].xyz));
        vBladeX = turn * vec3(1.0, slope.x, 0.0);
        vBladeZ = turn * vec3(0.0, slope.y, 1.0);
        vLeafHeight = (instanceMatrix * vec4(transformed, 1.0)).y;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\n${varyings}\nuniform sampler2DArray uLoose;\nuniform float uLooseWet;\n${LEAF_UNDERSIDE_GLSL}\n${WATERLINE_GLSL}\n${WET_LEAF_GLSL}`,
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        // Lying on its face it is the same leaf, seen from its other side.
        vec2 plane = vec2(vPlane.x * vLook.w, vPlane.y);
        Bead bead = noBead();
        if (uWetness > 0.0) {
          bead = beadOn(plane, uLooseWet + vLook.x, vBladeX * vLook.w, vBladeZ, normalize(vViewPosition * mat3(viewMatrix)), 0.0);
        }
        vec2 leafUv = vec2(plane.x, -plane.y) + 0.5 + vec2(bead.shift.x, -bead.shift.y);
        diffuseColor *= texture(uLoose, vec3(leafUv, vLook.x));
        if (vLeafHeight < -0.002) discard;
        if (vLook.w < 0.0) diffuseColor.rgb = leafUnderside(diffuseColor.rgb);
        // The longer it has lain, the browner; where the water licks at it, dark and glossy.
        float grey = dot(diffuseColor.rgb, vec3(0.4, 0.45, 0.15));
        diffuseColor.rgb = mix(diffuseColor.rgb, grey * ${v3(CFG.brown)}, vLook.z * ${f(CFG.browning)});
        diffuseColor.rgb *= mix(vec3(1.0), ${v3(CFG.soakedTint)}, vLook.y);
        ${afloat ? AFLOAT_SHADE : ''}`,
      )
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = mix(roughness, ${f(CFG.soakedRoughness)}, vLook.y);`)
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        if (uWetness > 0.0) outgoingLight = wetLeaf(outgoingLight, bead, 1.0);
        outgoingLight *= waterlineShade(vLeafHeight);
        diffuseColor.a *= waterlineCut(vLeafHeight);
        #include <opaque_fragment>`,
      );
  };
  material.customProgramCacheKey = () => `leaf-litter-${afloat}`;
  return material;
}
