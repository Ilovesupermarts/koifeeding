import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { POND_CONFIG } from '../config/pondConfig';
import type { AtmosphereState, FountainDisturbance, PondBounds, PondSeason } from '../types/pond';
import { StoneSurface, type MappedStone } from '../fauna/StoneSurface';
import { SHORELINE_STONE_COLORS } from '../pond/PondHabitat';
import { createRockShape, type RockShape } from '../pond/rockGeometry';
import { glslFloat as f, type OverheadLightUniforms } from '../utils/overheadLightGlsl';
import { createPaintedTexture } from '../utils/paintedTexture';
import { buildAutumnBank } from './autumnDress';
import { buildFountainSnow, buildIcicles, type StonePart, type WinterDressParts } from './winterDress';
import {
  BOIL_FRAGMENT,
  BOIL_VERTEX,
  ICICLE_FRAGMENT,
  ICICLE_VERTEX,
  SHEET_FRAGMENT,
  SHEET_VERTEX,
  SPRAY_FRAGMENT,
  SPRAY_VERTEX,
  STREAM_FRAGMENT,
  STREAM_VERTEX,
} from './fallingWaterGlsl';

export interface FountainSplashCallbacks {
  /** Primary stream plunge or satellite droplet splash into RippleSimulation + PelletSystem. */
  onSplashPulse: (
    worldX: number,
    worldZ: number,
    size: number,
    strength: number,
    isDroplet: boolean,
  ) => void;
  /** Spawns a fine aerated micro-bubble drifting away from the plunge zone. */
  onBubbleSpawn: (worldX: number, worldZ: number, dirX: number, dirZ: number, intensity: number) => void;
}

interface SplashDroplet {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  scale: number;
  life: number;
  maxLife: number;
  seed: number;
  /** 0 = drop, 1 = torn water, 2 = mist. */
  readonly kind: 0 | 1 | 2;
  rippleEligible: boolean;
}

/** A sheet of water thrown up from one side of the plunge (see `SHEET_VERTEX`). */
interface Gush {
  angle: number;
  halfWidth: number;
  up: number;
  out: number;
  age: number;
  /** Seconds it is fed for, and until its last water has fallen back. */
  feed: number;
  life: number;
  seed: number;
}

const FROST = POND_CONFIG.winter.greenery;
const BANK = POND_CONFIG.autumn.bank;
const v3 = (c: readonly [number, number, number]): string => `vec3(${c.map(f).join(', ')})`;

const GRAVITY = 9.8;
/** Downward slope of the spout toward the water (radians). */
const SPOUT_SLOPE = 0.33;
/** Culm nodes along the spout, as shares of its length from the open mouth. */
const BAMBOO_NODES = [0.24, 0.45, 0.66, 0.87];
/**
 * The bamboo culm in its own axes (+z runs out of its mouth): its length, where its lowest lip
 * ends, its outer radius, and how far the top of the slanted mouth lies behind that lip.
 */
const SPOUT = { length: 2.2, frontZ: 0.84, radius: 0.145, bevel: 0.42 };

/** Merges transformed stones into one mesh with the attributes the pond's stone shaders read. */
class StoneMerger {
  private readonly positions: number[] = [];
  private readonly occ: number[] = [];
  private readonly stone: number[] = [];
  private readonly baseY: number[] = [];
  private readonly indices: number[] = [];
  /** Where each stone's triangles are. */
  public readonly parts: { from: number; count: number }[] = [];

  public add(shape: RockShape, matrix: THREE.Matrix4, color: THREE.Color): void {
    const pos = shape.geometry.attributes.position as THREE.BufferAttribute;
    const index = shape.geometry.index!;
    const first = this.occ.length;
    const p = new THREE.Vector3();
    const foot = matrix.elements[13];
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      this.baseY.push(foot);
      this.positions.push(p.x, p.y, p.z);
      this.occ.push(shape.occlusion[i]);
      this.stone.push(color.r, color.g, color.b, 0.55);
    }
    this.parts.push({ from: this.indices.length, count: index.count });
    for (let i = 0; i < index.count; i++) this.indices.push(first + index.getX(i));
  }

  public build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('aOcc', new THREE.Float32BufferAttribute(this.occ, 1));
    geo.setAttribute('aStone', new THREE.Float32BufferAttribute(this.stone, 4));
    geo.setAttribute('aFrost', new THREE.Float32BufferAttribute(new Float32Array(this.occ.length), 1));
    geo.setAttribute('aBaseY', new THREE.Float32BufferAttribute(this.baseY, 1));
    geo.setIndex(this.indices);
    geo.computeVertexNormals();
    return geo;
  }
}

/**
 * Traditional Japanese garden bamboo fountain (*kakehi* spout nestled in mossy river stones).
 *
 * Placed in the top-right corner (`+X, -Z`), balancing the lotus-blossom lily pad clusters and
 * staying completely clear of the bottom-right HUD and primary mobile feeding touch area.
 *
 * Rendering split (preserves PondEngine 2-pass HDR pipeline):
 * - `underwaterGroup` -> Pass 1 (`underwaterScene`): submerged wet stone footings and
 *   pond-bed shadows cast away from the light (naturally refracted by the fountain's own outgoing ripples).
 * - `surfaceGroup` -> Pass 2 (`surfaceScene`): mossy river boulders, a long bamboo
 *   *kakehi* culm with a slant-cut mouth, parabolic Linear HDR pouring
 *   water stream, animated aerated plunge foam crown, and instanced 3D ballistic splash droplets.
 */
export class JapaneseFountain {
  public readonly surfaceGroup = new THREE.Group();
  public readonly underwaterGroup = new THREE.Group();

  private readonly surfaceRoot = new THREE.Group();
  private readonly underwaterRoot = new THREE.Group();
  private readonly shadowGroup = new THREE.Group();
  private readonly shadowMaterial = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });

  private readonly streamMaterial: THREE.ShaderMaterial;
  private readonly foamMaterial: THREE.ShaderMaterial;
  private readonly dropletMaterial: THREE.ShaderMaterial;
  private readonly sheetMaterial: THREE.ShaderMaterial;
  private readonly water: {
    uNoiseTex: THREE.IUniform<THREE.Texture>;
    uPond: THREE.IUniform<THREE.Texture>;
    uSunColor: THREE.IUniform<THREE.Color>;
    uSunDir: THREE.IUniform<THREE.Vector3>;
    uSkyReflectColor: THREE.IUniform<THREE.Color>;
    uGardenColor: THREE.IUniform<THREE.Color>;
    uWaterShallowColor: THREE.IUniform<THREE.Color>;
    uGlitterStrength: THREE.IUniform<number>;
    uLightningFlash: THREE.IUniform<number>;
  };
  private readonly gushes: Gush[] = [];
  private gushTurn = 0;
  private readonly gushShape: THREE.InstancedBufferAttribute;
  private readonly gushTime: THREE.InstancedBufferAttribute;
  private footingMesh!: THREE.Mesh;
  private readonly splashPlace: THREE.InstancedBufferAttribute;
  private readonly splashFlight: THREE.InstancedBufferAttribute;
  private readonly splashAge: THREE.InstancedBufferAttribute;
  private readonly droplets: SplashDroplet[] = [];

  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpSunCol = new THREE.Color();
  private readonly tmpSkyCol = new THREE.Color();
  private readonly tmpShallowCol = new THREE.Color();
  private readonly tmpUnderCol = new THREE.Color();
  private readonly tmpStoneCol = new THREE.Color();
  private readonly tmpSunDir = new THREE.Vector3();

  /** Local +Z distance from the corner anchor to the exact plunge impact point on y = 0. */
  private readonly localImpactZ = 1.37;
  private readonly localSpoutTipZ = 0.85;
  /** Height of the water's centre line where it leaves the spout's mouth. */
  private readonly localLipY = 0.77;
  private stoneMesh!: THREE.Mesh;
  /** The corner stones one by one, for the snow. */
  private stoneParts: readonly StonePart[] = [];
  /** How high they are at any spot, in the fountain's own axes. */
  private stoneSurface!: StoneSurface<MappedStone>;
  private spoutGroup!: THREE.Group;
  private isPortrait = true;
  /** Snow on stones and bamboo, and icicles: built when winter comes, gone when it leaves. */
  private readonly snowMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private readonly icicleMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private readonly icicleMaterial: THREE.ShaderMaterial;
  /** Autumn: flowers and berries on the bank, built when it comes, gone when it leaves. */
  private readonly autumnBank = new THREE.Mesh(new THREE.BufferGeometry());

  private anchorX = 0;
  private anchorZ = 0;
  private yaw = -0.78;
  private bedDepth: number = POND_CONFIG.bedDepth;
  private shadowOffsetX = 0;
  private shadowOffsetZ = 0;

  private pulseTimer = 0.08;
  private bubbleTimer = 0.14;
  /** How far the water has run down the stream (0..1, wraps). */
  private flowDistance = 0;

  private windStrength = 0.16;
  private windDirX = 0.7;
  private windDirZ = 0.7;
  private readonly greeneryUniforms = {
    uTime: { value: 0 },
    /** Wind in the fountain's own axes (direction x strength). */
    uWind: { value: new THREE.Vector2() },
    /** Hoarfrost on its tips (0 .. 1, `AtmosphereState.winterMix`). */
    uWinterMix: { value: 0 },
    /** Tawny tips (`AtmosphereState.autumnMix`). */
    uAutumnMix: { value: 0 },
  };

  private readonly disturbanceState: FountainDisturbance = {
    stoneCenterX: 0,
    stoneCenterZ: 0,
    stoneRadius: POND_CONFIG.fountain.stoneObstacleRadius,
    impactX: 0,
    impactZ: 0,
    pourX: 0,
    pourY: 0,
    pourZ: 0,
    flowDirX: -0.707,
    flowDirZ: 0.707,
    disturbanceRadius: POND_CONFIG.fountain.disturbanceRadius,
    plungeRadius: POND_CONFIG.fountain.plungeRadius,
    flowIntensity: 1.0,
  };

  constructor(
    bounds: PondBounds,
    mood: AtmosphereState,
    noiseTexture: THREE.Texture,
    underwaterTexture: THREE.Texture,
    overheadLight: OverheadLightUniforms,
  ) {
    this.surfaceGroup.add(this.surfaceRoot);
    this.underwaterGroup.add(this.underwaterRoot);
    this.underwaterGroup.add(this.shadowGroup);

    const sunDir = new THREE.Vector3(...mood.sunDirection).normalize();

    // One set of values for all of the fountain's water: set once, seen by every shader.
    this.water = {
      uNoiseTex: { value: noiseTexture },
      uPond: { value: underwaterTexture },
      uSunColor: { value: new THREE.Color(mood.sunColor) },
      uSunDir: { value: sunDir.clone() },
      uSkyReflectColor: { value: new THREE.Color(mood.skyReflectColor) },
      uGardenColor: { value: new THREE.Color(mood.canopyReflectColor) },
      uWaterShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
      uGlitterStrength: { value: mood.glitterStrength },
      ...overheadLight,
      uLightningFlash: { value: 0 },
    };
    const water = (
      vertexShader: string,
      fragmentShader: string,
      own: Record<string, THREE.IUniform> = {},
    ): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        uniforms: { ...this.water, ...own },
        transparent: true,
        depthWrite: false,
      });
    this.streamMaterial = water(STREAM_VERTEX, STREAM_FRAGMENT, { uFlow: { value: 0 } });
    this.foamMaterial = water(BOIL_VERTEX, BOIL_FRAGMENT, {
      uTime: { value: 0 },
      uFoam: { value: POND_CONFIG.fountain.foamStrength },
    });
    this.dropletMaterial = water(SPRAY_VERTEX, SPRAY_FRAGMENT);
    this.sheetMaterial = water(SHEET_VERTEX, SHEET_FRAGMENT, {
      uImpactZ: { value: this.localImpactZ },
    });
    this.sheetMaterial.side = THREE.DoubleSide;

    this.icicleMaterial = water(ICICLE_VERTEX, ICICLE_FRAGMENT);

    this.disposableMaterials.push(
      this.streamMaterial,
      this.foamMaterial,
      this.dropletMaterial,
      this.sheetMaterial,
      this.icicleMaterial,
    );

    this.buildStoneBank();
    this.buildBambooKakehi();
    this.buildBankGreenery();
    this.buildWaterStreamAndFoam();
    const pieces = POND_CONFIG.fountain.dropletCount + POND_CONFIG.fountain.tongueCount + POND_CONFIG.fountain.mistCount;
    const dynamic = (size: number, count = pieces): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(new Float32Array(count * size), size).setUsage(
        THREE.DynamicDrawUsage,
      );
    this.splashPlace = dynamic(4);
    this.splashFlight = dynamic(4);
    this.splashAge = dynamic(2);
    this.gushShape = dynamic(4, POND_CONFIG.fountain.gushCount);
    this.gushTime = dynamic(3, POND_CONFIG.fountain.gushCount);
    this.buildGushes();
    this.buildSplash(pieces);
    this.buildPondBedShadows();
    this.snowMesh.renderOrder = 14.2;
    this.icicleMesh.material = this.icicleMaterial;
    this.icicleMesh.renderOrder = 16.5;
    this.snowMesh.visible = this.icicleMesh.visible = false;
    this.surfaceRoot.add(this.snowMesh, this.icicleMesh);

    this.resize(bounds);
  }

  /** Zero-allocation read-only world disturbance state for KoiSystem, PelletSystem & PondFoliage. */
  public getState(): Readonly<FountainDisturbance> {
    return this.disturbanceState;
  }

  /** Breeze swaying the bank greenery. */
  public setWind(strength: number, dirX: number, dirZ: number): void {
    this.windStrength = strength;
    this.windDirX = dirX;
    this.windDirZ = dirZ;
  }

  /** Repositions the corner fountain cleanly into the top-right corner on init or viewport resize. */
  public resize(bounds: PondBounds): void {
    this.bedDepth = bounds.bedDepth;
    const aspect = bounds.halfWidth / Math.max(bounds.halfHeight, 0.01);
    const isPortrait = aspect < 0.85;
    if (isPortrait !== this.isPortrait) {
      this.isPortrait = isPortrait;
      if (this.icicleMesh.visible) {
        this.icicleMesh.geometry.dispose();
        this.icicleMesh.geometry = buildIcicles(this.winterParts(), isPortrait);
      }
    }

    // Tuck naturally into the top-right (+X, -Z) corner; aim slightly steeper downward on narrow phones
    // so the spout and splash stay cleanly on the right side without crowding the center line.
    // The tilted view shifts tall parts toward the top of the screen: the Z insets leave room for
    // the raised culm while the stones still run off both screen edges.
    const [insetX, insetZ] = isPortrait
      ? POND_CONFIG.fountain.insetPortrait
      : POND_CONFIG.fountain.insetLandscape;
    this.anchorX = bounds.topHalfWidth - insetX;
    this.anchorZ = bounds.topZ + insetZ;
    this.yaw = isPortrait ? -0.76 : -0.78;

    this.surfaceRoot.position.set(this.anchorX, 0, this.anchorZ);
    this.surfaceRoot.rotation.y = this.yaw;

    this.underwaterRoot.position.set(this.anchorX, 0, this.anchorZ);
    this.underwaterRoot.rotation.y = this.yaw;

    const dirX = Math.sin(this.yaw);
    const dirZ = Math.cos(this.yaw);

    this.disturbanceState.stoneCenterX = this.anchorX;
    this.disturbanceState.stoneCenterZ = this.anchorZ;
    this.disturbanceState.flowDirX = dirX;
    this.disturbanceState.flowDirZ = dirZ;
    this.disturbanceState.impactX = this.anchorX + dirX * this.localImpactZ;
    this.disturbanceState.impactZ = this.anchorZ + dirZ * this.localImpactZ;
    const { vy0, vz, tImpact } = this.fall();
    const t = tImpact * 0.45;
    const out = this.localSpoutTipZ + vz * t;
    this.disturbanceState.pourX = this.anchorX + dirX * out;
    this.disturbanceState.pourY = this.localLipY + vy0 * t - 0.5 * GRAVITY * t * t;
    this.disturbanceState.pourZ = this.anchorZ + dirZ * out;

    this.syncShadowTransform();
  }

  /** Animates pouring stream, foam crown, airborne splash droplets, and emits periodic ripple pulses. */
  public update(
    deltaSeconds: number,
    elapsedTime: number,
    callbacks: FountainSplashCallbacks,
  ): void {
    const dt = Math.min(deltaSeconds, 0.05);
    const cfg = POND_CONFIG.fountain;

    // One steady pour: the distance run is added up (never time × a varying speed, which made the
    // water run backwards) and wrapped.
    this.flowDistance = (this.flowDistance + dt * cfg.streamRunsPerSecond * 0.5) % 1;

    const cosYaw = Math.cos(this.yaw);
    const sinYaw = Math.sin(this.yaw);
    this.greeneryUniforms.uTime.value = elapsedTime;
    this.greeneryUniforms.uWind.value
      .set(this.windDirX * cosYaw - this.windDirZ * sinYaw, this.windDirX * sinYaw + this.windDirZ * cosYaw)
      .multiplyScalar(this.windStrength);

    this.streamMaterial.uniforms.uFlow.value = this.flowDistance;
    this.foamMaterial.uniforms.uTime.value = elapsedTime;

    const dirX = this.disturbanceState.flowDirX;
    const dirZ = this.disturbanceState.flowDirZ;
    const perpX = -dirZ;
    const perpZ = dirX;

    // 1. Periodic organic splash pulses feeding net-zero chirped ring trains into RippleSimulation.
    this.pulseTimer -= dt;
    if (this.pulseTimer <= 0) {
      this.pulseTimer = THREE.MathUtils.lerp(cfg.pulseIntervalMin, cfg.pulseIntervalMax, Math.random());

      // Tiny jitter around the plunge core creates realistic overlapping multi-center ring textures.
      const jitterAlong = (Math.random() - 0.5) * 2 * cfg.pulseScatter;
      const jitterSide = (Math.random() - 0.5) * 2 * cfg.pulseScatter;
      const px = this.disturbanceState.impactX + dirX * jitterAlong + perpX * jitterSide;
      const pz = this.disturbanceState.impactZ + dirZ * jitterAlong + perpZ * jitterSide;

      const size = THREE.MathUtils.lerp(cfg.splashSizeMin, cfg.splashSizeMax, Math.random());
      const strength =
        THREE.MathUtils.lerp(cfg.splashStrengthMin, cfg.splashStrengthMax, Math.random());

      callbacks.onSplashPulse(px, pz, size, strength, false);
    }

    // 2. Aerated micro-bubbles rising from the plunge collar and drifting outward on the current.
    this.bubbleTimer -= dt;
    if (this.bubbleTimer <= 0) {
      this.bubbleTimer = 0.085 + Math.random() * 0.095;
      const spreadA = Math.random() * Math.PI * 2;
      const r = 0.06 + Math.random() * 0.16;
      const bx = this.disturbanceState.impactX + Math.cos(spreadA) * r;
      const bz = this.disturbanceState.impactZ + Math.sin(spreadA) * r;
      callbacks.onBubbleSpawn(bx, bz, dirX, dirZ, 1);
    }

    // 3. Sheets of water thrown up round the jet, each fed for a moment and then falling back.
    for (let i = 0; i < this.gushes.length; i++) {
      const g = this.gushes[i];
      g.age += dt;
      if (g.age >= g.life) this.startGush(g);
      this.gushShape.setXYZW(i, g.angle, g.halfWidth, g.up, g.out);
      this.gushTime.setXYZ(i, g.age, g.feed, g.seed);
    }
    this.gushShape.needsUpdate = true;
    this.gushTime.needsUpdate = true;

    // 4. Drops and torn water flying free, and mist drifting off with the wind.
    const wind = this.greeneryUniforms.uWind.value;
    for (let i = 0; i < this.droplets.length; i++) {
      const d = this.droplets[i];
      d.life += dt;
      if (d.kind === 2) {
        d.vy *= 1 - Math.min(1, dt * 1.6);
        d.vx += (wind.x * 0.5 - d.vx) * Math.min(1, dt * 1.2);
        d.vz += (wind.y * 0.5 - d.vz) * Math.min(1, dt * 1.2);
      } else {
        d.vy -= GRAVITY * dt;
      }
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;

      if ((d.kind !== 2 && d.y <= 0.004) || d.life >= d.maxLife) {
        // Occasional larger satellite droplet landing outside the core sparks a tiny crisp ring.
        if (d.rippleEligible && d.y <= 0.004) {
          const distFromCore = Math.hypot(d.x, d.z - this.localImpactZ);
          if (distFromCore > 0.18 && Math.random() < 0.1) {
            const wx = this.anchorX + Math.cos(this.yaw) * d.x + Math.sin(this.yaw) * d.z;
            const wz = this.anchorZ - Math.sin(this.yaw) * d.x + Math.cos(this.yaw) * d.z;
            callbacks.onSplashPulse(
              wx,
              wz,
              POND_CONFIG.fountain.dropletSplashSize,
              POND_CONFIG.fountain.dropletSplashStrength,
              true,
            );
          }
        }
        this.respawnDroplet(d);
      }

      this.splashPlace.setXYZW(i, d.x, d.y, d.z, d.scale);
      this.splashFlight.setXYZW(i, d.vx, d.vy, d.vz, d.kind);
      this.splashAge.setXY(i, Math.min(d.life / d.maxLife, 1), d.seed);
    }
    this.splashPlace.needsUpdate = true;
    this.splashFlight.needsUpdate = true;
    this.splashAge.needsUpdate = true;
  }

  /** The live picture of the pond that the fountain's clear water bends. */
  public setUnderwaterTexture(texture: THREE.Texture): void {
    this.water.uPond.value = texture;
  }

  /** Smoothly synchronizes stream, foam, droplet, and underwater stone lighting with the active mood. */
  public applyMood(mood: AtmosphereState, lerpFactor = 1): void {
    const sunCol = this.tmpSunCol.setHex(mood.sunColor);
    const sunDir = this.tmpSunDir.set(...mood.sunDirection).normalize();
    const skyCol = this.tmpSkyCol.setHex(mood.skyReflectColor);
    const shallowCol = this.tmpShallowCol.setHex(mood.waterShallowColor);

    const w = this.water;
    w.uSunColor.value.lerp(sunCol, lerpFactor);
    w.uSunDir.value.lerp(sunDir, lerpFactor).normalize();
    w.uSkyReflectColor.value.lerp(skyCol, lerpFactor);
    w.uGardenColor.value.lerp(this.tmpUnderCol.setHex(mood.canopyReflectColor), lerpFactor);
    w.uWaterShallowColor.value.lerp(shallowCol, lerpFactor);
    w.uGlitterStrength.value = THREE.MathUtils.lerp(
      w.uGlitterStrength.value,
      mood.glitterStrength,
      lerpFactor,
    );
    this.setWinterMix(mood.winterMix);
    this.greeneryUniforms.uAutumnMix.value = mood.autumnMix;
    [this.shadowOffsetX, this.shadowOffsetZ] = mood.shadowOffset;
    this.shadowMaterial.opacity = 0.42 * mood.shadowStrength;
    this.syncShadowTransform();
  }

  /**
   * Winter lays snow on the stones and the bamboo and hangs icicles under the spout's lip and the
   * corner boulder's edge. In the other seasons neither of these meshes exists.
   */
  public setSeason(season: PondSeason): void {
    const autumn = season === 'autumn';
    if (this.autumnBank.visible !== autumn) {
      this.autumnBank.geometry.dispose();
      this.autumnBank.geometry = autumn ? buildAutumnBank() : new THREE.BufferGeometry();
      this.autumnBank.visible = autumn;
    }
    const winter = season === 'winter';
    if (this.snowMesh.visible === winter) return;
    this.snowMesh.geometry.dispose();
    this.icicleMesh.geometry.dispose();
    this.snowMesh.geometry = winter ? buildFountainSnow(this.winterParts()) : new THREE.BufferGeometry();
    this.icicleMesh.geometry = winter ? buildIcicles(this.winterParts(), this.isPortrait) : new THREE.BufferGeometry();
    this.snowMesh.visible = this.icicleMesh.visible = winter;
  }

  private winterParts(): WinterDressParts {
    this.spoutGroup.updateMatrix();
    return {
      stones: this.stoneParts,
      spout: { ...SPOUT, nodes: BAMBOO_NODES, matrix: this.spoutGroup.matrix },
      plungeZ: this.localImpactZ,
    };
  }

  /** Height of the corner stones at (x, z), -Infinity beside them: rain splashes on them. */
  public stoneAt(x: number, z: number): number {
    const { flowDirX: sin, flowDirZ: cos } = this.disturbanceState;
    const dx = x - this.anchorX;
    const dz = z - this.anchorZ;
    return this.stoneSurface.heightAt(cos * dx - sin * dz, sin * dx + cos * dz);
  }

  /** The bamboo's crest this far behind its mouth (world), and the way it runs there. */
  public spoutCrest(back: number, out: THREE.Vector3, along: THREE.Vector3): void {
    this.spoutGroup.updateWorldMatrix(true, false);
    out.set(0, SPOUT.radius, SPOUT.frontZ - back).applyMatrix4(this.spoutGroup.matrixWorld);
    along.set(0, 0, 1).transformDirection(this.spoutGroup.matrixWorld);
  }

  /** Hoarfrost on the bank's grass and ferns (0 .. 1). */
  public setWinterMix(mix: number): void {
    this.greeneryUniforms.uWinterMix.value = mix;
  }

  public setLightningFlash(flash: number): void {
    this.water.uLightningFlash.value = flash;
  }

  public dispose(): void {
    this.snowMesh.geometry.dispose();
    this.icicleMesh.geometry.dispose();
    this.autumnBank.geometry.dispose();
    for (const g of this.disposableGeometries) g.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const t of this.disposableTextures) t.dispose();
  }

  // =========================================================================
  // Corner River Stone Bank & Velvet Moss (*Ishigumi* / *Koke*)
  // =========================================================================
  private buildStoneBank(): void {
    // Rugged boulders framing the corner bank and cradling the bamboo post:
    // [x, z, radius x, radius z, height above the water, yaw, seed].
    const boulders: readonly (readonly [number, number, number, number, number, number, number])[] = [
      [0.13, 0.2, 0.78, 0.7, 0.76, 0.4, 11], // the great corner boulder the spout lies on
      [-0.34, -0.62, 0.6, 0.52, 0.86, 1.7, 23], // behind it on the top bank
      [0.72, -0.4, 0.5, 0.46, 0.6, 2.9, 37], // behind it on the right bank
    ];

    const crowns = new StoneMerger();
    const footings = new StoneMerger();
    const place = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    boulders.forEach(([x, z, rx, rz, height, yaw, seed], i) => {
      const stone = createRockShape(seed, 1, 1, 8);
      const color = this.tmpStoneCol.setHex(SHORELINE_STONE_COLORS[i % SHORELINE_STONE_COLORS.length]);
      quat.setFromAxisAngle(up, yaw);
      const lift = -0.03;
      place.compose(
        new THREE.Vector3(x, lift, z),
        quat,
        new THREE.Vector3(rx / stone.footprint, (height - lift) / stone.top, rz / stone.footprint),
      );
      crowns.add(stone, place, color);
      // Matching submerged footing in Pass 1, so the ripples refract the stone's foot.
      place.compose(
        new THREE.Vector3(x * 1.08, -0.5, z * 1.08),
        quat,
        new THREE.Vector3((rx * 1.24) / stone.footprint, 0.58 / stone.top, (rz * 1.24) / stone.footprint),
      );
      footings.add(stone, place, color);
      stone.geometry.dispose();
    });

    const crownGeo = crowns.build();
    const footingGeo = footings.build();
    this.disposableGeometries.push(crownGeo, footingGeo);
    const outline = { geometry: crownGeo, occlusion: crownGeo.attributes.aOcc.array };
    this.stoneParts = crowns.parts.map((part, i) => {
      const [x, z, rx, rz, height] = boulders[i];
      return { ...outline, ...part, x, z, radius: Math.min(rx, rz), height };
    });

    crownGeo.computeBoundingBox();
    const { min, max } = crownGeo.boundingBox!;
    const reach = Math.max(-min.x, max.x, -min.z, max.z);
    this.stoneSurface = new StoneSurface({ rock: { x: 0, z: 0, baseY: 0, radius: reach / 1.45 }, geometry: crownGeo }, 0);

    this.stoneMesh = new THREE.Mesh(crownGeo);
    this.stoneMesh.renderOrder = 14;
    this.stoneMesh.visible = false; // until they get their materials
    this.surfaceRoot.add(this.stoneMesh);

    this.footingMesh = new THREE.Mesh(footingGeo);
    this.footingMesh.renderOrder = 3;
    this.footingMesh.visible = false;
    this.underwaterRoot.add(this.footingMesh);
  }

  /**
   * The corner stones wear the shoreline boulders' granite (and in winter their snow), their sunken
   * feet that of the stones on the floor (owned by `ShorelineBoulders` and `PondRocks`).
   */
  public attachStoneMaterials(crown: THREE.Material, footing: THREE.Material, snow: THREE.Material): void {
    this.snowMesh.material = snow;
    this.stoneMesh.material = crown;
    this.stoneMesh.visible = true;
    this.footingMesh.material = footing;
    this.footingMesh.visible = true;
  }

  // =========================================================================
  // Traditional Japanese Bamboo *Kakehi* Culm
  // =========================================================================
  private buildBambooKakehi(): void {
    const bambooTex = this.createBambooTexture();
    const innerTex = this.createBambooInnerTexture();
    this.disposableTextures.push(bambooTex, innerTex);

    const bambooMat = new THREE.MeshStandardMaterial({
      map: bambooTex,
      roughness: 0.44,
      metalness: 0.03,
    });
    const innerMat = new THREE.MeshStandardMaterial({
      map: innerTex,
      roughness: 0.36,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    this.disposableMaterials.push(bambooMat, innerMat);

    // A long stout culm lying over the corner boulder: it comes out of the greenery beyond the
    // edge of the view and ends in a slant-cut mouth over the water.
    const spoutGroup = new THREE.Group();
    spoutGroup.position.set(0, 1.13, 0.08);
    // Runs down toward the water (local +Z) at about 19 degrees.
    spoutGroup.rotation.x = SPOUT_SLOPE;
    this.surfaceRoot.add(spoutGroup);
    this.spoutGroup = spoutGroup;

    const { length: spoutLen, frontZ: spoutFrontZ, radius: spoutOuterR } = SPOUT;
    const spoutInnerR = 0.118;

    const spoutOuterGeo = this.createBeveledBambooTubeGeometry(spoutOuterR, spoutLen, 32, 20, false);
    const spoutInnerGeo = this.createBeveledBambooTubeGeometry(spoutInnerR, spoutLen, 32, 20, true, spoutOuterR);
    this.disposableGeometries.push(spoutOuterGeo, spoutInnerGeo);

    const spoutOuter = new THREE.Mesh(spoutOuterGeo, bambooMat);
    spoutOuter.position.z = spoutFrontZ - spoutLen / 2;
    spoutOuter.renderOrder = 14;
    spoutGroup.add(spoutOuter);

    const spoutInner = new THREE.Mesh(spoutInnerGeo, innerMat);
    spoutInner.position.z = spoutFrontZ - spoutLen / 2;
    spoutInner.renderOrder = 14;
    spoutGroup.add(spoutInner);

    // Sculpted bamboo culm knuckles (*fushi*) along the spout length.
    const rings = BAMBOO_NODES.map((share) =>
      new THREE.TorusGeometry(spoutOuterR + 0.001, 0.013, 8, 36).translate(0, 0, spoutFrontZ - share * spoutLen),
    );
    const nodesGeo = mergeGeometries(rings);
    for (const ring of rings) ring.dispose();
    this.disposableGeometries.push(nodesGeo);
    const nodes = new THREE.Mesh(nodesGeo, bambooMat);
    nodes.renderOrder = 14;
    spoutGroup.add(nodes);
  }

  // =========================================================================
  // Bank Greenery (Mondo Grass *Ryu-no-hige* & Ferns *Shida*) Among the Stones
  // =========================================================================
  private buildBankGreenery(): void {
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const tips: number[] = [];
    const indices: number[] = [];
    const root = new THREE.Color(0x1c3417);
    const tint = new THREE.Color();
    const p = new THREE.Vector3();
    const side = new THREE.Vector3();
    const n = new THREE.Vector3();

    const vertex = (v: THREE.Vector3, lit: number, tipColor: THREE.Color, bend: number, phase: number): number => {
      positions.push(v.x, v.y, v.z);
      normals.push(n.x, n.y, n.z);
      tint.copy(root).lerp(tipColor, lit);
      colors.push(tint.r, tint.g, tint.b);
      sway.push(bend, phase);
      tips.push(lit);
      return positions.length / 3 - 1;
    };

    for (const [cx, cy, cz, size, seed, kind] of POND_CONFIG.fountain.greenery) {
      let s = seed * 7717;
      const rand = () => {
        s = (s * 16807) % 2147483647;
        return (s - 1) / 2147483646;
      };
      const fern = kind === 1;
      const stems = fern ? 9 : 28;
      for (let k = 0; k < stems; k++) {
        // Stems rise from a small crown, fan out all round and arch over under their own weight.
        const yaw = ((k + rand() * 0.8) / stems) * Math.PI * 2 * (fern ? 1 : 5);
        const outX = Math.cos(yaw);
        const outZ = Math.sin(yaw);
        const length = size * (0.62 + rand() * 0.5);
        const rise = 0.5 + rand() * 0.55;
        const width = (fern ? 0.007 : 0.015) * (0.8 + rand() * 0.5);
        const phase = rand() * Math.PI * 2;
        const crown = rand() * 0.05;
        const tip = new THREE.Color().setHSL(0.26 + rand() * 0.05, 0.46 + rand() * 0.14, 0.13 + rand() * 0.08);
        side.set(-outZ, 0, outX);
        const segments = fern ? 10 : 6;
        let prevA = -1;
        let prevB = -1;
        for (let i = 0; i <= segments; i++) {
          const t = i / segments;
          const reach = crown + length * (0.25 * t + 0.55 * t * t);
          const lift = length * rise * (1.25 * t - 0.95 * t * t);
          p.set(cx + outX * reach, cy + lift, cz + outZ * reach);
          // Lit like a soft cushion: mostly upward, leaning outward with the arch.
          n.set(outX * (0.25 + 0.5 * t), 1, outZ * (0.25 + 0.5 * t)).normalize();
          const w = width * (fern ? 1 - 0.7 * t : 1.05 - t * t);
          const lit = 0.12 + 0.88 * t;
          const bend = t * t * length;
          const a = vertex(this.tmpDir.copy(p).addScaledVector(side, -w), lit, tip, bend, phase);
          const b = vertex(this.tmpDir.copy(p).addScaledVector(side, w), lit, tip, bend, phase);
          if (i > 0) indices.push(prevA, prevB, a, prevB, b, a);
          prevA = a;
          prevB = b;
          if (!fern || i === 0) continue;
          // Paired leaflets, longest a third of the way up the frond.
          const leaflet = length * 0.36 * Math.sin(Math.PI * Math.pow(1 - t * 0.94, 1.4));
          const chord = (length / segments) * 0.42;
          for (const dir of [-1, 1]) {
            const base = vertex(p, lit * 0.7, tip, bend, phase);
            this.tmpDir.copy(p).addScaledVector(side, dir * leaflet * 0.5);
            this.tmpDir.x += outX * (leaflet * 0.12 + chord);
            this.tmpDir.z += outZ * (leaflet * 0.12 + chord);
            const front = vertex(this.tmpDir, lit, tip, bend, phase);
            this.tmpDir.x -= outX * chord * 1.7;
            this.tmpDir.z -= outZ * chord * 1.7;
            const back = vertex(this.tmpDir, lit * 0.8, tip, bend, phase);
            this.tmpDir.copy(p).addScaledVector(side, dir * leaflet);
            this.tmpDir.x += outX * leaflet * 0.3;
            this.tmpDir.y -= leaflet * 0.18;
            this.tmpDir.z += outZ * leaflet * 0.3;
            const end = vertex(this.tmpDir, lit, tip, bend, phase);
            indices.push(base, front, back, front, end, back);
          }
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 2));
    geo.setAttribute('aTip', new THREE.Float32BufferAttribute(tips, 1));
    geo.setIndex(indices);
    this.disposableGeometries.push(geo);

    const { greenerySwayCalm, greenerySwayWind } = POND_CONFIG.fountain;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.68,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.greeneryUniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute vec2 aSway; // how far this point bends (world units), stem phase
          attribute float aTip; // 0 at the root .. 1 at the tip of a blade
          varying float vTip;
          varying float vStem;
          uniform float uTime;
          uniform vec2 uWind;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vTip = aTip;
          vStem = aSway.y;
          float wind = length(uWind);
          vec2 calm = vec2(sin(uTime * 0.9 + aSway.y), cos(uTime * 0.7 + aSway.y * 1.7));
          float gust = 0.6 + 0.4 * sin(uTime * 1.7 + position.x * 2.0) + 0.25 * sin(uTime * 4.3 + aSway.y);
          vec2 push = calm * (${greenerySwayCalm.toFixed(3)} + 0.06 * wind) + uWind * gust * ${(greenerySwayWind * 4).toFixed(3)};
          transformed.xz += push * aSway.x;
          transformed.y -= dot(push, push) * aSway.x * 0.5;`,
        );
      // Thin blades are lit the same from both sides.
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <normal_fragment_begin>',
          '#include <normal_fragment_begin>\n  normal = normalize(vNormal);',
        )
        // Winter: darker, bluer green with hoarfrost on the tips (their colour tells how far out they are).
        .replace(
          '#include <common>',
          '#include <common>\nuniform float uWinterMix;\nuniform float uAutumnMix;\nvarying float vTip;\nvarying float vStem;',
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          if (uAutumnMix > 0.0) {
            // Each stem has turned as far as it has.
            float turned = smoothstep(1.0 - fract(vStem * 2.37) * 1.15, 1.25 - fract(vStem * 2.37) * 0.9, vTip) * ${f(BANK.tawny)};
            diffuseColor.rgb = mix(diffuseColor.rgb, ${v3(BANK.tips)} * (0.6 + 0.5 * vTip), turned * uAutumnMix);
          }
          if (uWinterMix > 0.0) {
            float rime = smoothstep(${f(FROST.rimeFrom)}, 1.0, vTip) * ${f(FROST.rime)};
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb * ${v3(FROST.tint)}, ${v3(FROST.rimeColor)}, rime), uWinterMix);
          }`,
        );
    };
    this.disposableMaterials.push(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 14;
    this.surfaceRoot.add(mesh);
    this.autumnBank.material = mat;
    this.autumnBank.renderOrder = 14;
    this.autumnBank.visible = false;
    this.surfaceRoot.add(this.autumnBank);
  }

  // =========================================================================
  // Parabolic Pouring Water Stream & Aerated Splash Plunge Crown
  // =========================================================================
  private buildWaterStreamAndFoam(): void {
    const streamGeo = this.createParabolicStreamGeometry();
    this.disposableGeometries.push(streamGeo);

    const streamMesh = new THREE.Mesh(streamGeo, this.streamMaterial);
    streamMesh.renderOrder = 16;
    this.surfaceRoot.add(streamMesh);

    // Animated plunge foam crown & aerated splash collar at y = 0.016 right where the jet hits water.
    const foamGeo = new THREE.PlaneGeometry(1.16, 1.22);
    foamGeo.rotateX(-Math.PI / 2);
    this.disposableGeometries.push(foamGeo);

    const foamMesh = new THREE.Mesh(foamGeo, this.foamMaterial);
    foamMesh.position.set(0, 0.016, this.localImpactZ + 0.04);
    foamMesh.renderOrder = 15;
    this.surfaceRoot.add(foamMesh);
  }

  /** How the water leaves the spout's lip (down and outward, units/s), and the seconds it falls. */
  private fall(): { vy0: number; vz: number; tImpact: number } {
    const vy0 = -0.3;
    // Solve lipY + vy0*t - 0.5*g*t^2 = -0.025 (plunge slightly below y=0 for seamless entry).
    const disc = vy0 * vy0 + 2 * GRAVITY * (this.localLipY + 0.025);
    const tImpact = (vy0 + Math.sqrt(disc)) / GRAVITY;
    return { vy0, vz: (this.localImpactZ - this.localSpoutTipZ) / tImpact, tImpact };
  }

  /**
   * Builds a smooth tapered water column that starts inside the beveled bamboo trough,
   * accelerates along a true physical gravity parabola `P(t) = P0 + v0*t + 0.5*g*t^2`,
   * thins smoothly by continuity (`r ~ 1/sqrt(v)`), and flares slightly as it plunges into y = 0.
   */
  private createParabolicStreamGeometry(): THREE.BufferGeometry {
    const lengthSegs = 56;
    const radialSegs = 28;
    const g = GRAVITY;

    // Exit state right at the beveled lip of the bamboo spout.
    const lipZ = this.localSpoutTipZ;
    const lipY = this.localLipY;
    const { vy0, vz, tImpact } = this.fall();

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const v0Mag = Math.hypot(vz, vy0);
    const baseRadius = POND_CONFIG.fountain.streamRadius;

    for (let i = 0; i <= lengthSegs; i++) {
      const s = i / lengthSegs;
      let cy: number;
      let cz: number;
      let tz: number;
      let ty: number;
      let radius: number;

      if (s < 0.22) {
        // Flowing crystal water ribbon cradled inside the beveled open bamboo trough.
        const u = s / 0.22;
        const back = 0.24 * (1 - u);
        cz = lipZ - back * Math.cos(SPOUT_SLOPE);
        cy = lipY + back * Math.sin(SPOUT_SLOPE);
        tz = Math.cos(SPOUT_SLOPE);
        ty = -Math.sin(SPOUT_SLOPE);
        radius = baseRadius * THREE.MathUtils.lerp(0.72, 1.0, u);
      } else {
        // Free-falling parabolic arc under gravity.
        const u = (s - 0.22) / 0.78;
        const t = u * tImpact;
        cz = lipZ + vz * t;
        cy = lipY + vy0 * t - 0.5 * g * t * t;
        const vy = vy0 - g * t;
        const vMag = Math.hypot(vz, vy);
        tz = vz / vMag;
        ty = vy / vMag;
        // Continuity thinning as gravity accelerates the stream + frothy flare right at plunge entry.
        const continuity = Math.sqrt(v0Mag / vMag) ** POND_CONFIG.fountain.streamThinning;
        const plungeFlare = 1.0 + Math.pow(Math.max(0, (u - 0.78) / 0.22), 2.0) * 0.45;
        radius = baseRadius * continuity * plungeFlare;
      }

      // Orthonormal cross-section basis around the tangent (0, ty, tz):
      // right = (1, 0, 0), upPerp = (0, tz, -ty).
      const upY = tz;
      const upZ = -ty;

      // Slightly flatten top inside the trough so water fills the bottom half of the bamboo smoothly.
      // A flat tongue as it leaves the lip, drawn together by its own skin as it falls.
      const gather = THREE.MathUtils.smoothstep(s, 0.2, 0.62);
      const squashY = THREE.MathUtils.lerp(0.55, 0.96, gather);
      const spreadX = THREE.MathUtils.lerp(1.22, 0.92, gather);

      for (let j = 0; j <= radialSegs; j++) {
        const theta = (j / radialSegs) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        const nx = cosT;
        const ny = sinT * upY;
        const nz = sinT * upZ;

        const px = nx * radius * spreadX;
        const py = cy + ny * radius * squashY;
        const pz = cz + nz * radius;

        positions.push(px, py, pz);
        normals.push(nx, ny, nz);
        uvs.push(j / radialSegs, s);
      }
    }

    const row = radialSegs + 1;
    for (let i = 0; i < lengthSegs; i++) {
      for (let j = 0; j < radialSegs; j++) {
        const a = i * row + j;
        const b = a + 1;
        const c = (i + 1) * row + j;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  // =========================================================================
  // Instanced 3D Airborne Splash Droplets
  // =========================================================================
  private buildSplash(pieces: number): void {
    const quad = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setIndex(quad.index);
    geo.setAttribute('position', quad.attributes.position);
    geo.setAttribute('aPlace', this.splashPlace);
    geo.setAttribute('aFlight', this.splashFlight);
    geo.setAttribute('aAge', this.splashAge);
    geo.instanceCount = pieces;
    this.disposableGeometries.push(geo);

    const mesh = new THREE.Mesh(geo, this.dropletMaterial);
    mesh.renderOrder = 17;
    mesh.frustumCulled = false;
    this.surfaceRoot.add(mesh);

    const cfg = POND_CONFIG.fountain;
    for (let i = 0; i < pieces; i++) {
      const d: SplashDroplet = {
        x: 0, y: 0, z: 0, vx: 0, vy: 1, vz: 0, scale: 1, life: 0, maxLife: 1, seed: 0,
        // Mist first, then torn water: the drops are drawn over them.
        kind: i < cfg.mistCount ? 2 : i < cfg.mistCount + cfg.tongueCount ? 1 : 0,
        rippleEligible: false,
      };
      this.respawnDroplet(d);
      // Already in full flow on the first frame.
      const t = Math.random() * d.maxLife * 0.9;
      const g = d.kind === 2 ? 0 : GRAVITY;
      d.life = t;
      d.x += d.vx * t;
      d.z += d.vz * t;
      d.y = Math.max(0.008, d.y + d.vy * t - 0.5 * g * t * t);
      d.vy -= g * t;
      this.droplets.push(d);
    }
  }

  private buildGushes(): void {
    const quad = new THREE.PlaneGeometry(1, 1, 30, 10);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setIndex(quad.index);
    geo.setAttribute('position', quad.attributes.position);
    geo.setAttribute('uv', quad.attributes.uv);
    geo.setAttribute('aGush', this.gushShape);
    geo.setAttribute('aGushTime', this.gushTime);
    geo.instanceCount = POND_CONFIG.fountain.gushCount;
    this.disposableGeometries.push(geo);
    const mesh = new THREE.Mesh(geo, this.sheetMaterial);
    mesh.renderOrder = 17;
    mesh.frustumCulled = false;
    this.surfaceRoot.add(mesh);
    for (let i = 0; i < POND_CONFIG.fountain.gushCount; i++) {
      const g: Gush = { angle: 0, halfWidth: 1, up: 1, out: 1, age: 0, feed: 0.1, life: 1, seed: 0 };
      this.startGush(g);
      g.age = Math.random() * g.life;
      this.gushes.push(g);
    }
  }

  private startGush(g: Gush): void {
    const cfg = POND_CONFIG.fountain;
    // Round the jet by the golden angle, loosely: never twice in a row on the same side.
    this.gushTurn += 2.4 + (Math.random() - 0.5) * 1.2;
    g.angle = this.gushTurn % (Math.PI * 2);
    g.halfWidth = 0.4 + Math.random() * 0.75;
    g.up = THREE.MathUtils.lerp(cfg.gushUpMin, cfg.gushUpMax, Math.random() ** 1.4);
    g.out = 0.22 + Math.random() * 0.36;
    g.feed = 0.07 + Math.random() * 0.1;
    g.life = g.feed + (g.up * 1.55 * 2) / GRAVITY;
    g.age = 0;
    g.seed = Math.random();
  }

  /** Throws a piece of water up: off the torn rim of a sheet, or straight from the plunging jet. */
  private respawnDroplet(d: SplashDroplet): void {
    const cfg = POND_CONFIG.fountain;
    d.life = 0;
    d.seed = Math.random();
    if (d.kind === 2) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.05 + Math.random() * 0.14;
      d.x = Math.cos(a) * r;
      d.z = this.localImpactZ + Math.sin(a) * r;
      d.y = 0.05 + Math.random() * 0.1;
      d.vx = Math.cos(a) * 0.14;
      d.vz = Math.sin(a) * 0.14;
      d.vy = 0.2 + Math.random() * 0.3;
      d.scale = 0.07 + Math.random() * 0.08;
      d.maxLife = 0.8 + Math.random() * 0.9;
      d.rippleEligible = false;
      return;
    }
    // Many fine drops, a few fat ones; torn water in between.
    d.scale = d.kind === 1 ? 0.022 + Math.random() * 0.026 : 0.003 + Math.random() ** 3 * 0.013;
    d.rippleEligible = d.kind === 0 && d.scale > 0.0105;

    const g = this.gushes[Math.floor(Math.random() * this.gushes.length)];
    const flown = g ? g.age : 1;
    const height = g ? g.up * 0.75 * flown - 0.5 * GRAVITY * flown * flown : -1;
    if (g && d.kind === 0 && height > 0.01 && Math.random() < 0.75) {
      const a = g.angle + (Math.random() * 2 - 1) * g.halfWidth * 0.85;
      const out = g.out * (0.8 + Math.random() * 0.5);
      const r = cfg.streamRadius + out * flown;
      d.x = Math.cos(a) * r;
      d.z = this.localImpactZ + Math.sin(a) * r + 0.12 * flown;
      d.y = height;
      d.vx = Math.cos(a) * out;
      d.vz = Math.sin(a) * out + 0.12;
      d.vy = g.up * (0.75 + Math.random() * 0.45) - GRAVITY * flown;
    } else {
      const a = Math.random() * Math.PI * 2;
      const rim = cfg.streamRadius * (0.7 + Math.random() * 0.7);
      d.x = Math.cos(a) * rim;
      d.z = this.localImpactZ + Math.sin(a) * rim;
      d.y = 0.01;
      // Most of it stays low; now and then a drop flies high.
      const top = d.kind === 1 ? cfg.tongueUpMax : cfg.splashUpMax;
      d.vy = THREE.MathUtils.lerp(cfg.splashUpMin, top, Math.random() ** 1.7);
      const out = d.kind === 1 ? 0.14 + Math.random() * 0.26 : 0.18 + Math.random() * 0.55;
      d.vx = Math.cos(a) * out;
      d.vz = Math.sin(a) * out + 0.12;
    }
    d.maxLife = Math.max((d.vy + Math.sqrt(d.vy * d.vy + 2 * GRAVITY * d.y)) / GRAVITY, 0) + 0.02;
  }

  // =========================================================================
  // Pond-Bed Shadows (Pass 1 — Refracted by Outgoing Ripples!)
  // =========================================================================
  private buildPondBedShadows(): void {
    const shadowTex = this.createSoftShadowTexture();
    this.disposableTextures.push(shadowTex);

    const shadowMat = this.shadowMaterial;
    shadowMat.map = shadowTex;
    this.disposableMaterials.push(shadowMat);

    // Corner boulder cluster shadow
    const stoneShadowGeo = new THREE.PlaneGeometry(1.75, 1.55);
    stoneShadowGeo.rotateX(-Math.PI / 2);
    const stoneShadow = new THREE.Mesh(stoneShadowGeo, shadowMat);
    stoneShadow.position.set(0, 0, -0.02);
    stoneShadow.renderOrder = 1;

    // Bamboo spout & arching water-stream shadow projected onto the riverbed
    const spoutShadowGeo = new THREE.PlaneGeometry(0.42, 1.38);
    spoutShadowGeo.rotateX(-Math.PI / 2);
    const spoutShadow = new THREE.Mesh(spoutShadowGeo, shadowMat);
    spoutShadow.position.set(0, 0.005, 0.64);
    spoutShadow.renderOrder = 1;

    this.disposableGeometries.push(stoneShadowGeo, spoutShadowGeo);
    this.shadowGroup.add(stoneShadow, spoutShadow);
  }

  private syncShadowTransform(): void {
    const bedShadowY = -this.bedDepth + 0.095;
    this.shadowGroup.position.set(
      this.anchorX + this.shadowOffsetX * this.bedDepth * 0.34,
      bedShadowY,
      this.anchorZ + this.shadowOffsetZ * this.bedDepth * 0.34,
    );
    this.shadowGroup.rotation.y = this.yaw;
  }

  // =========================================================================
  // Procedural Geometry & Naturalistic Canvas Textures
  // =========================================================================
  /**
   * Builds a hollow cylinder along local Z (`-len/2 .. +len/2`) whose front lip (`+Z`) is sliced
   * diagonally so the top opens into a traditional Japanese bamboo spout trough.
   */
  private createBeveledBambooTubeGeometry(
    radius: number,
    length: number,
    radialSegs: number,
    lengthSegs: number,
    flipNormals: boolean,
    /** Outer radius of the cut face closing the wall at the open lip (inner tube only). */
    rimRadius = 0,
  ): THREE.BufferGeometry {
    const halfLen = length * 0.5;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let j = 0; j <= radialSegs; j++) {
      const u = j / radialSegs;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Diagonal bevel slice at the +Z tip: the upper rim ends `SPOUT.bevel` units before the bottom lip.
      const maxZ = halfLen - (sinT * 0.5 + 0.5) * SPOUT.bevel;
      const minZ = -halfLen;

      for (let i = 0; i <= lengthSegs; i++) {
        const v = i / lengthSegs;
        const z = THREE.MathUtils.lerp(minZ, maxZ, v);
        positions.push(cosT * radius, sinT * radius, z);
        const sign = flipNormals ? -1 : 1;
        normals.push(cosT * sign, sinT * sign, 0);
        // The hollow is shaded by its depth behind the slanted cut, not along the culm.
        uvs.push(u, flipNormals ? 1 - (maxZ - z) / length : (z + halfLen) / length);
      }
    }

    const col = lengthSegs + 1;
    for (let j = 0; j < radialSegs; j++) {
      for (let i = 0; i < lengthSegs; i++) {
        const a = j * col + i;
        const b = a + 1;
        const c = (j + 1) * col + i;
        const d = c + 1;
        if (flipNormals) {
          indices.push(a, b, c, b, d, c);
        } else {
          indices.push(a, c, b, b, c, d);
        }
      }
    }

    // The pale cut face of the bamboo wall round the slanted opening.
    if (rimRadius > 0) {
      const first = positions.length / 3;
      for (let j = 0; j <= radialSegs; j++) {
        const theta = (j / radialSegs) * Math.PI * 2;
        const sinT = Math.sin(theta);
        const z = halfLen - (sinT * 0.5 + 0.5) * SPOUT.bevel + 0.005;
        for (const r of [radius - 0.004, rimRadius + 0.003]) {
          positions.push(Math.cos(theta) * r, sinT * r, z);
          normals.push(0, 0.88, 0.47);
          uvs.push(j / radialSegs, 0.97);
        }
        if (j > 0) {
          const k = first + j * 2;
          indices.push(k - 2, k - 1, k, k - 1, k + 1, k);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  /** Paints aged living Japanese green bamboo (*madake*) with longitudinal fibers and node bands. */
  private createBambooTexture(): THREE.Texture {
    const w = 256;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    // Sun-warmed olive bamboo (the canvas top is the spout's lip: a little darker where it is wet).
    const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
    baseGrad.addColorStop(0.0, '#647c34');
    baseGrad.addColorStop(0.3, '#7d9646');
    baseGrad.addColorStop(0.66, '#869c4c');
    baseGrad.addColorStop(0.88, '#738b3e');
    baseGrad.addColorStop(1.0, '#647c34');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, w, h);

    let seed = 4721;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    // Fine vertical vascular bamboo fibers.
    for (let i = 0; i < 180; i++) {
      const x = rand() * w;
      const bright = rand() > 0.48;
      ctx.fillStyle = bright
        ? `rgba(206, 214, 142, ${0.07 + rand() * 0.1})`
        : `rgba(26, 40, 18, ${0.06 + rand() * 0.1})`;
      ctx.fillRect(x, 0, 1 + rand() * 1.6, h);
    }

    // Subtle organic sun-aged mottling & lichen patina.
    for (let i = 0; i < 24; i++) {
      const cx = rand() * w;
      const cy = rand() * h;
      const r = 14 + rand() * 34;
      const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
      g.addColorStop(0, rand() > 0.5 ? 'rgba(164, 152, 84, 0.14)' : 'rgba(34, 48, 22, 0.18)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }

    // Authentic bamboo culm node bands (pale chalky ring + crisp dark crease).
    for (const ny of BAMBOO_NODES) {
      const y = ny * h;
      ctx.fillStyle = 'rgba(224, 222, 172, 0.55)';
      ctx.fillRect(0, y - 6, w, 5);
      ctx.fillStyle = 'rgba(38, 42, 18, 0.72)';
      ctx.fillRect(0, y - 1, w, 3.5);
      ctx.fillStyle = 'rgba(182, 188, 132, 0.22)';
      ctx.fillRect(0, y + 3, w, 3);
    }

    const tex = createPaintedTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = 4;
    return tex;
  }

  /** Paints the warm pale creamy-tan inner cavity of cut bamboo (*take* trough). */
  private createBambooInnerTexture(): THREE.Texture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createLinearGradient(0, 0, 0, size);
    // Pale where the cut catches the sun, sinking into brown shade inside the culm.
    grad.addColorStop(0.0, '#dccb9c');
    grad.addColorStop(0.035, '#c4ab76');
    grad.addColorStop(0.09, '#86693c');
    grad.addColorStop(0.18, '#33240f');
    grad.addColorStop(1.0, '#1d1408');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = 'rgba(92, 74, 42, 0.12)';
    for (let x = 0; x < size; x += 4) {
      ctx.fillRect(x, 0, 1.5, size);
    }

    const tex = createPaintedTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createSoftShadowTexture(): THREE.Texture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size * 0.48);
    grad.addColorStop(0.0, 'rgba(3, 10, 8, 0.62)');
    grad.addColorStop(0.55, 'rgba(3, 10, 8, 0.36)');
    grad.addColorStop(1.0, 'rgba(3, 10, 8, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    return createPaintedTexture(canvas);
  }
}
