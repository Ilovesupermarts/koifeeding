import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondHabitat } from '../pond/PondHabitat';
import type { ShoreIce } from '../pond/ShoreIce';
import type { ShorelineBoulders } from '../pond/ShorelineBoulders';
import type { AtmosphereState, FountainDisturbance, ForageNibbleEvent, PondBounds } from '../types/pond';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { CanopyBirds } from './CanopyBirds';
import { Dragonflies } from './Dragonflies';
import { FaunaShadows } from './FaunaShadows';
import { FishShoals } from './FishShoals';
import { Frogs } from './Frogs';
import { Mayflies } from './Mayflies';
import { Perches } from './perches';
import { PondSnails } from './PondSnails';
import { Terrapins } from './Terrapins';
import { WaterStriders } from './WaterStriders';
import type { FaunaLight } from './faunaShading';
import type { BlossomHost, FaunaWorld, PadHost, PondFaunaEvents } from './faunaWorld';

const CFG = POND_CONFIG.fauna;
const FRIGHT = CFG.terrapins.fright;

/**
 * The pond's animals besides the koi. They share one picture of their surroundings (`FaunaWorld`),
 * one set of light uniforms and the shadow layers; each species lives in its own class.
 */
export class PondFauna {
  /** Everything under water, for the underwater scene. */
  public readonly underwaterGroup = new THREE.Group();
  /** Everything above the water, for the surface scene. */
  public readonly surfaceGroup = new THREE.Group();

  private readonly world: FaunaWorld;
  private readonly light: FaunaLight;
  private readonly shadows: FaunaShadows;
  private readonly perches = new Perches();
  private readonly shoals: FishShoals;
  private readonly frogs: Frogs;
  private readonly terrapins: Terrapins;
  private readonly dragonflies: Dragonflies;
  private readonly mayflies: Mayflies;
  private readonly birds: CanopyBirds;
  private readonly striders: WaterStriders;
  private readonly snails: PondSnails;
  private readonly lastKoi: THREE.Vector3[] = [];
  /** The animals of the warm seasons, under and above the water: frogs, terrapins, skaters, dragonflies, mayflies. */
  private readonly warmBelow = new THREE.Group();
  private readonly warmAbove = new THREE.Group();
  /** They sleep through the winter, out of sight: nothing drawn, no place taken, no random number used. */
  private asleep = false;
  /** The snow on the boulders as the birds' ground knows it. */
  private snowOnStones: THREE.BufferGeometry | null = null;
  private firstFrame = true;

  constructor(
    bounds: PondBounds,
    habitat: PondHabitat,
    foliage: PadHost & BlossomHost,
    shading: UnderwaterShadingUniforms,
    private readonly boulders: ShorelineBoulders,
    ice: Pick<ShoreIce, 'at'>,
    koiSpheres: readonly THREE.Vector4[],
    events: PondFaunaEvents,
    /** Whether the GPU can render to half floats, and samples per pixel of off-screen pictures. */
    hdr: boolean,
    samples: number,
  ) {
    this.world = {
      bounds,
      habitat,
      foliage,
      events: {
        ...events,
        // Something heavy drops into the water: the terrapins near by draw in their heads.
        onPlop: (x, z, intensity) => {
          events.onPlop(x, z, intensity);
          this.terrapins.jolt(x, z, Math.min(0.75 * intensity, 0.8), FRIGHT.reach, true);
        },
      },
      fountain: null,
      koi: koiSpheres,
      koiSpeed: new Float32Array(Math.ceil(koiSpheres.length / 2)),
      swimmers: CFG.terrapins.sizes.map(() => new THREE.Vector4()),
      time: 0,
      solarHour: 12,
      sunElevation: 1,
      night: 0,
      rain: 0,
      snow: 0,
      ice,
      wind: 0,
      windDirX: 1,
      windDirZ: 0,
      cloud: 0,
      spring: 0,
      winter: 0,
    };
    for (let i = 0; i < this.world.koiSpeed.length; i++) this.lastKoi.push(new THREE.Vector3());
    this.light = {
      uAmbient: boulders.material.uniforms.uAmbient,
      uSun: boulders.material.uniforms.uSun,
      uExposure: { value: 1 },
    };
    const most = (counts: readonly number[]): number => Math.max(...counts);
    const fish = CFG.shoals.schools.reduce((sum, school) => sum + most(school.count), 0);
    const sitters = most(CFG.frogs.count) + most(CFG.terrapins.count);
    this.shadows = new FaunaShadows(
      fish + sitters + most(CFG.dragonflies.count) + most(CFG.striders.count) + most(CFG.birds.whiteEye.count) + most(CFG.birds.bulbul.count),
      sitters + most(CFG.dragonflies.count) + 2 * (most(CFG.birds.whiteEye.count) + most(CFG.birds.bulbul.count)),
    );
    this.shoals = new FishShoals(shading, this.light);
    this.frogs = new Frogs(this.perches, shading, this.light);
    this.terrapins = new Terrapins(this.perches, this.world.swimmers, shading, this.light);
    this.dragonflies = new Dragonflies(this.perches, shading, this.light, hdr, samples);
    this.mayflies = new Mayflies(shading, this.light);
    this.birds = new CanopyBirds(this.perches, this.mayflies, this.shoals, shading, this.light, hdr, samples);
    this.striders = new WaterStriders(shading, this.light);
    this.snails = new PondSnails(shading, this.light);
    this.warmBelow.add(this.frogs.skin.sunkenMesh, this.terrapins.skin.sunkenMesh);
    this.underwaterGroup.add(this.shadows.floor, this.snails.mesh, this.shoals.mesh, this.warmBelow);
    this.warmAbove.add(
      this.striders.mesh,
      this.frogs.skin.surfaceMesh,
      this.terrapins.skin.surfaceMesh,
      this.dragonflies.view.group,
      this.mayflies.mesh,
    );
    this.surfaceGroup.add(this.shadows.contact, this.warmAbove, this.birds.group);
  }

  public applyMood(atm: AtmosphereState): void {
    const { world } = this;
    world.solarHour = atm.solarHour;
    world.sunElevation = atm.sunElevation;
    world.night = atm.nightFactor;
    world.rain = atm.rainStrength;
    world.snow = atm.snowStrength;
    world.wind = atm.windStrength;
    world.windDirX = atm.windDirX;
    world.windDirZ = atm.windDirZ;
    world.cloud = atm.cloudCover;
    world.spring = atm.sakuraMix;
    world.winter = atm.winterMix;
    this.dragonflies.view.dress(atm.sakuraMix);
    this.light.uExposure.value = atm.exposure;
    this.birds.applyMood(atm);
    this.shadows.applyAtmosphere(atm);
  }

  /** Something splashed into the water: `reach` is how far off animals take fright. */
  public startle(x: number, z: number, reach: number): void {
    this.shoals.startle(x, 0, z, reach);
    this.frogs.startle(x, z, reach);
    this.terrapins.jolt(x, z, Math.min(1, 0.25 + reach * 0.85), FRIGHT.reach, true);
    this.dragonflies.startle(x, z, reach);
    this.birds.startle(this.world, x, z, CFG.birds.startleReach);
    if (!this.asleep) this.striders.startle(x, z, reach);
  }

  /** Your hand comes down to the water or sweeps across it: only the terrapins look up that much, and birds right under it. */
  public onHand(x: number, z: number): void {
    this.terrapins.jolt(x, z, 1, FRIGHT.reach, true);
    this.birds.startle(this.world, x, z, CFG.birds.startleReach);
  }

  /** A leaf touches down. */
  public onLeafDown(x: number, z: number): void {
    this.terrapins.jolt(x, z, 0.35, FRIGHT.smallReach, false);
  }

  /** Terrapins in the water (0 radius: none), for the koi to steer round. */
  public get swimmers(): readonly THREE.Vector4[] {
    return this.world.swimmers;
  }

  /** A grazing koi stirs up food. */
  public onForageNibble(e: Readonly<ForageNibbleEvent>): void {
    if (e.kind !== 'plant') this.shoals.onStirred(this.world, e.x, e.y, e.z);
  }

  /** A koi takes a pellet at the surface. */
  public onKoiGulp(x: number, z: number): void {
    this.shoals.onFed(this.world, x, z);
    this.terrapins.jolt(x, z, 0.45, FRIGHT.smallReach, false);
    this.birds.onKoiGulp(x, z);
  }

  /** Height of the boulder at (x, z), -Infinity where there is none: rain splashes on it. */
  public stoneAt(x: number, z: number): number {
    let top = -Infinity;
    for (const surface of this.perches.surfaces) top = Math.max(top, surface.heightAt(x, z));
    return top;
  }

  /** After koi, foliage and habitat have moved. */
  public update(dt: number, time: number, bounds: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    const { world } = this;
    world.time = time;
    world.bounds = bounds;
    world.fountain = fountain;
    this.measureKoi(dt);
    const moved = this.perches.refresh(world);
    this.dressStones(moved);
    const winter = world.winter > 0.5;
    if (winter && !this.asleep) this.fallAsleep();
    const awake = !winter;
    if (awake && (moved || this.asleep)) {
      // The terrapins first: few stones are broad enough for them.
      this.terrapins.settle(world);
      this.frogs.settle(world);
      this.dragonflies.settle(world);
    }
    this.asleep = winter;
    if (moved) {
      this.mayflies.clear();
      this.birds.settle();
    }
    // The first frame draws them in winter too, so that their shaders compile at start-up.
    this.warmBelow.visible = this.warmAbove.visible = awake || this.firstFrame;
    this.firstFrame = false;
    this.shadows.begin();
    this.shoals.update(dt, world, this.shadows);
    if (awake) {
      this.frogs.update(dt, world, this.shadows);
      this.terrapins.update(dt, world, this.shadows);
      this.striders.update(dt, world, this.shadows);
      this.dragonflies.update(dt, world, this.shadows);
      this.mayflies.update(dt, world);
    }
    this.birds.update(dt, world, this.shadows);
    if (awake) this.mayflies.show(world.bounds);
    this.snails.update(dt, world);
    this.shadows.end();
  }

  /** Winter: birds stand on top of the snow and on the ice, wherever these lie now. */
  private dressStones(moved: boolean): void {
    const { snowMesh, snowLight } = this.boulders;
    const geometry = snowMesh.visible ? snowMesh.geometry : null;
    if (geometry === this.snowOnStones && !(moved && geometry)) return;
    this.snowOnStones = geometry;
    this.perches.dress(geometry && { geometry, depth: snowLight.uSnowAccum }, geometry && this.world.ice);
  }

  /** Everyone gives up its place; `settle()` finds them new ones when the winter is over. */
  private fallAsleep(): void {
    this.frogs.sleep();
    this.terrapins.sleep();
    this.dragonflies.sleep();
    this.striders.sleep();
    this.mayflies.clear();
  }

  /** Off-screen pictures the surface pass needs; once a frame, before the two passes. */
  public renderPictures(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    this.dragonflies.view.render(renderer, camera, !this.asleep);
    this.birds.renderPictures(renderer, camera);
  }

  public dispose(): void {
    this.shadows.dispose();
    this.shoals.dispose();
    this.frogs.dispose();
    this.terrapins.dispose();
    this.striders.dispose();
    this.dragonflies.dispose();
    this.mayflies.dispose();
    this.birds.dispose();
    this.snails.dispose();
  }

  private measureKoi(dt: number): void {
    const { koi, koiSpeed } = this.world;
    for (let i = 0; i < koiSpeed.length; i++) {
      const head = koi[i * 2];
      const last = this.lastKoi[i];
      const speed = Math.hypot(head.x - last.x, head.z - last.z) / Math.max(dt, 1e-3);
      // One that has just joined the pond has not dashed there.
      koiSpeed[i] = head.w > 0 && speed < 8 ? koiSpeed[i] + (speed - koiSpeed[i]) * Math.min(1, dt * 8) : 0;
      last.set(head.x, head.y, head.z);
    }
  }
}
