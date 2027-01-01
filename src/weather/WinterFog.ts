import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { ShoreIce } from '../pond/ShoreIce';
import type { SnowUniforms } from '../pond/SnowCaps';
import { createRng } from '../pond/rockGeometry';
import type { AtmosphereState, FountainDisturbance, PondBounds, ShorelineCollider } from '../types/pond';
import { glslFloat as f, OVERHEAD_LIGHT_GLSL } from '../utils/overheadLightGlsl';
import { pondHalfWidthAtZ, pondXZFromNorm } from '../utils/pondFrustum';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';

const CFG = POND_CONFIG.winter.fog;
const { haze: HAZE, steam: STEAM } = CFG;
const MIST = POND_CONFIG.autumn.mist;
const LAYERS = HAZE.heights.length;
const GRID_X = 44;
const GRID_Z = 32;
/** Steps along a rising wisp. */
const STEPS = 12;

/** How vapour takes light: scattered onward, so it glows most where one looks towards the sun through it. */
const VAPOUR_LIGHT_GLSL = /* glsl */ `
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform vec3 uSunDir;
  uniform sampler2D uNoiseTex;
  uniform float uFog;
  uniform float uAutumnMix;
  ${OVERHEAD_LIGHT_GLSL}

  // 'rim': how much of the sun gets through to this side of it (0 deep in its own shade .. 1).
  vec3 vapourLight(vec3 at, float rim) {
    vec3 ray = normalize(at - cameraPosition);
    float g = ${f(CFG.forward)};
    float towards = dot(ray, normalize(uSunDir));
    float phase = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * towards, 0.05), 1.5);
    // A low sun shines through a long way of it: pearl gold and apricot. A high one leaves it silver.
    float low = 1.0 - smoothstep(${f(CFG.goldUnder[0])}, ${f(CFG.goldUnder[1])}, uSunDir.y);
    vec3 gold = mix(vec3(1.0), vec3(${CFG.gold.map(f).join(', ')}), low);
    vec3 day = uAmbient * ${f(CFG.sky)} * mix(vec3(1.0), gold, 0.5) + uSun * gold * (${f(CFG.sun)} * phase * mix(0.35, 1.5, rim));
    if (uAutumnMix > 0.0) {
      // Autumn's sun is honey-coloured already: in the haze it pales to a veil of light.
      vec3 veil = mix(day, vec3(dot(day, vec3(0.3, 0.55, 0.15))) * vec3(${MIST.gold.map(f).join(', ')}), ${f(MIST.pale)}) * ${f(MIST.light)};
      day = mix(day, veil, uAutumnMix);
    }
    // At night only the garden's light is in it: pearl, with a breath of the light's own colour.
    vec3 lamp = lampLight(vec3(0.0, 1.0, 0.0));
    lamp = mix(lamp, vec3(dot(lamp, vec3(0.3, 0.55, 0.15))) * vec3(0.93, 0.97, 1.08), ${f(CFG.pearl)});
    return day + lamp * (LAMP_SURFACE * ${f(CFG.lamp)} * mix(0.75, 1.15, rim));
  }
`;

/** How much a koi is right under `p` as the viewer sees it (0..1): vapour thins there, so the fish stays clear. */
const OVER_KOI_GLSL = /* glsl */ `
  uniform vec4 uKoiSpheres[KOI_SLOTS];

  float overKoi(vec3 p) {
    float koi = 0.0;
    for (int i = 0; i < KOI_SLOTS; i++) {
      vec4 k = uKoiSpheres[i];
      if (k.w <= 0.0) continue;
      vec2 seen = mix(cameraPosition.xz, k.xz, (cameraPosition.y - p.y) / (cameraPosition.y - k.y));
      koi = max(koi, 1.0 - smoothstep(${f(CFG.koiRoom[0])}, ${f(CFG.koiRoom[1])}, distance(seen, p.xz)));
    }
    return koi;
  }
`;

const HAZE_VERTEX = /* glsl */ `
  attribute float aStone; // height of the stone standing there (0: none)
  attribute vec2 aLayer; // its height, and its number
  uniform vec4 uTrapezoid; // the water in view: half width far and near, z far and near
  ${OVER_KOI_GLSL}
  varying vec3 vWorldPos;
  varying float vLayer;
  varying float vRoom;

  void main() {
    // The visible pond, carried up to the layer's height along the lines of sight.
    float t = 0.5 + 0.5 * position.z;
    vec3 water = vec3(position.x * mix(uTrapezoid.x, uTrapezoid.y, t), 0.0, mix(uTrapezoid.z, uTrapezoid.w, t));
    vec3 p = mix(water, cameraPosition, aLayer.x / cameraPosition.y);
    vWorldPos = p;
    vLayer = aLayer.y;

    // It opens over the koi, and flows round the stones that rise above it.
    vRoom = (1.0 - ${f(HAZE.koiClear)} * overKoi(p)) * (1.0 - 0.8 * smoothstep(p.y - 0.12, p.y + 0.12, aStone) * step(0.01, aStone));
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

const HAZE_FRAGMENT = /* glsl */ `
  precision highp float;
  ${VAPOUR_LIGHT_GLSL}
  uniform vec2 uFogOffsets[${LAYERS}];
  uniform float uGrain; // finer or coarser, so that it looks alike however much of the pond is in view
  varying vec3 vWorldPos;
  varying float vLayer;
  varying float vRoom;

  // The banks: broad swells with smaller ones on them, drawn out where they curl round one another.
  // No lines anywhere: a ridge drawn along the noise reads as combed hair.
  float banks(vec2 p, vec2 off, vec4 broad, vec2 curl) {
    vec4 fine = texture2D(uNoiseTex, vec2(0.31 * p.x - 0.95 * p.y, 0.95 * p.x + 0.31 * p.y) * vec2(0.056, 0.084) - off * 2.0 + curl);
    float body = 0.52 * broad.r + 0.3 * fine.r + 0.18 * fine.g;
    return smoothstep(${f(HAZE.open[0])}, ${f(HAZE.open[1])}, body) * (0.62 + 0.38 * smoothstep(0.15, 0.85, 0.6 * fine.g + 0.4 * fine.b));
  }

  void main() {
    int layer = int(vLayer + 0.5);
    vec2 off = layer == 0 ? uFogOffsets[0] : layer == 1 ? uFogOffsets[1] : uFogOffsets[2];
    vec2 p = vWorldPos.xz * uGrain + vLayer * vec2(13.7, -8.3);
    vec4 broad = texture2D(uNoiseTex, vec2(0.86 * p.x + 0.5 * p.y, 0.86 * p.y - 0.5 * p.x) * 0.045 - off);
    vec2 curl = (broad.ga - 0.5) * ${f(HAZE.curl)};
    float density = banks(p, off, broad, curl);
    float alpha = density * vRoom * uFog * ${f(HAZE.opacity)} * (1.0 - 0.16 * vLayer);
    if (alpha < 0.003) discard;

    // Less of it on the side of the sun: that side is lit.
    vec2 sunward = uSunDir.xz / max(length(uSunDir.xz), 1e-3);
    float before = banks(p + sunward * 0.3, off, broad, curl);
    float rim = clamp(0.45 + (density - before) * 1.5, 0.0, 1.0);
    gl_FragColor = vec4(vapourLight(vWorldPos, rim), min(alpha, ${f(HAZE.most)}));
  }
`;

const STEAM_VERTEX = /* glsl */ `
  attribute vec4 aFoot; // x, z where it leaves the water, its height, its width
  attribute vec4 aDrift; // how far its top leans over (x, z), how it curls, and how strong it is
  attribute vec4 aGrain; // place in the noise (x), way it has risen through it, age 0..1
  varying vec3 vWorldPos;
  varying vec2 vAt; // across it -1..1, and up it 0..1
  varying vec2 vCloud; // the same as far apart as they look: its billows are as wide as they are long
  varying vec4 vGrain;
  varying float vStrength;
  varying float vSunSide;
  varying float vAside; // 0 where one looks along the plume, 1 where it is seen from the side
  uniform vec3 uSunDir;
  uniform float uGrain;
  ${OVER_KOI_GLSL}

  void main() {
    float h = position.y;
    float over = h * sqrt(h + 1e-4);
    float swing = sin(h * 3.4 + aGrain.x * 40.0) * h * aDrift.z;
    vec2 lean = aDrift.xy;
    vec2 across = vec2(-lean.y, lean.x) / max(length(lean), 1e-3);
    vec3 p = vec3(aFoot.x, ${f(STEAM.from)}, aFoot.y) + vec3(lean.x * over, aFoot.z * h, lean.y * over);
    p.xz += across * swing;
    vec3 along = vec3(lean.x, aFoot.z, lean.y);
    vec3 side = cross(along, normalize(cameraPosition - p));
    float tall = length(side); // as the viewer sees it
    vAside = tall / max(length(along), 1e-3);
    side /= max(tall, 1e-3);
    // It leaves the water as a breath and billows out as it climbs, never wider than it looks tall.
    float wide = position.x * min(aFoot.w, ${f(STEAM.slim)} * tall) * (0.5 + 0.85 * sqrt(h + 1e-4)) * (0.65 + 0.35 * smoothstep(0.05, 0.6, aGrain.z));
    p += side * wide;
    vWorldPos = p;
    vAt = vec2(position.x, h);
    vCloud = vec2(wide, h * tall) * uGrain;
    vGrain = aGrain;
    vStrength = aDrift.w * (1.0 - ${f(STEAM.koiClear)} * overKoi(p));
    vSunSide = dot(side, normalize(uSunDir)) * position.x;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

const STEAM_FRAGMENT = /* glsl */ `
  precision highp float;
  ${VAPOUR_LIGHT_GLSL}
  varying vec3 vWorldPos;
  varying vec2 vAt;
  varying vec2 vCloud;
  varying vec4 vGrain;
  varying float vStrength;
  varying float vSunSide;
  varying float vAside;

  void main() {
    // A cloud, not strands: round billows of three sizes, folded over one another, climbing through the plume.
    vec2 at = vCloud * ${f(STEAM.billow)};
    vec4 slow = texture2D(uNoiseTex, at * 0.5 + vec2(vGrain.x, vGrain.x * 3.0 - vGrain.y));
    vec2 fold = (slow.ga - 0.5) * ${f(STEAM.fold)};
    vec4 fine = texture2D(uNoiseTex, at + vec2(vGrain.x * 5.0, -2.0 * vGrain.y) + fold);
    float cloud = 0.34 * slow.r + 0.36 * fine.r + 0.2 * fine.g + 0.1 * fine.b;

    // Thick in the middle, its outline eaten away by the billows, the more the higher and older it is.
    float h = vAt.y;
    float age = vGrain.z;
    float middle = 1.0 - smoothstep(0.0, 1.0, abs(vAt.x) + ${f(STEAM.ragged)} * (slow.b - 0.5) * (1.0 - vAt.x * vAt.x));
    float torn = 0.3 + 0.12 * h + 0.2 * smoothstep(0.45, 1.0, age);
    float body = middle * smoothstep(torn - 0.06, torn + 0.32, cloud + 0.14 * middle) * (1.0 - smoothstep(0.7, 1.0, abs(vAt.x)));

    // It climbs off the water, lets go of it, and dissolves.
    float front = 1.0 - smoothstep(-0.6, 0.0, h - 1.6 * smoothstep(0.0, 0.62, age));
    float loose = smoothstep(-0.02, 0.45, h - 0.95 * smoothstep(0.5, 1.0, age));
    float ends = smoothstep(0.0, 0.25, h) * (1.0 - smoothstep(0.45, 1.0, h));
    // Thin while it is young, and where one looks along it: there it would pile up into a solid blob.
    float thin = (0.35 + 0.65 * smoothstep(0.1, 0.55, age)) * smoothstep(0.04, 0.5, vAside);
    float alpha = body * front * loose * ends * thin * vStrength * uFog * ${f(STEAM.opacity)};
    if (alpha < 0.003) discard;

    float rim = clamp(0.5 + 0.5 * vSunSide + 1.8 * (cloud - 0.5), 0.0, 1.0);
    gl_FragColor = vec4(vapourLight(vWorldPos, rim), alpha);
  }
`;

interface Wisp {
  x: number;
  z: number;
  height: number;
  width: number;
  curl: number;
  strength: number;
  grain: number;
  risen: number;
  speed: number;
  /** Which way it leans of its own accord. */
  leanX: number;
  leanZ: number;
  age: number;
  life: number;
  lane: number;
}

/**
 * Haze and steam over the pond on winter mornings (*asagiri*, *kearashi*), and a golden, thinner
 * one in autumn: the water is warmer than the air. Two draw calls: three low banks that drift over one another with the wind and leave dark
 * water open between them, and wisps of steam that rise off the open water, curl over and dissolve.
 */
export class WinterFog {
  public readonly group = new THREE.Group();
  private readonly haze: THREE.InstancedMesh;
  private readonly steam: THREE.InstancedMesh;
  private readonly hazeMaterial: THREE.ShaderMaterial;
  private readonly steamMaterial: THREE.ShaderMaterial;
  private readonly stone: THREE.BufferAttribute;
  private readonly steamData: readonly THREE.InstancedBufferAttribute[];
  private readonly offsets = HAZE.heights.map((_, i) => new THREE.Vector2(0.17 + i * 0.31, 0.59 - i * 0.23));
  private readonly fog: THREE.IUniform<number> = { value: 0 };
  private readonly grain: THREE.IUniform<number> = { value: 1 };
  private readonly wisps: Wisp[];
  private readonly rng = createRng(3307);
  private readonly spot = { x: 0, z: 0 };
  private time = 0;
  private wide = 0;
  private windX = 1;
  private windZ = 0;
  private wind = 0;

  constructor(
    shared: UnderwaterShadingUniforms,
    light: SnowUniforms,
    koiSpheres: THREE.Vector4[],
    private readonly boulders: readonly ShorelineCollider[],
    private readonly ice: Pick<ShoreIce, 'at'>,
  ) {
    const uniforms = { ...shared, uAmbient: light.uAmbient, uSun: light.uSun, uFog: this.fog, uGrain: this.grain, uKoiSpheres: { value: koiSpheres } };
    const options = { transparent: true, depthWrite: false, depthTest: false, defines: { KOI_SLOTS: koiSpheres.length } } as const;
    this.hazeMaterial = new THREE.ShaderMaterial({
      ...options,
      vertexShader: HAZE_VERTEX,
      fragmentShader: HAZE_FRAGMENT,
      uniforms: {
        ...uniforms,
        uTrapezoid: { value: new THREE.Vector4() },
        uFogOffsets: { value: this.offsets },
      },
    });
    const sheet = new THREE.PlaneGeometry(2, 2, GRID_X, GRID_Z).rotateX(-Math.PI / 2);
    this.stone = new THREE.BufferAttribute(new Float32Array(sheet.attributes.position.count), 1);
    sheet.setAttribute('aStone', this.stone);
    sheet.setAttribute(
      'aLayer',
      new THREE.InstancedBufferAttribute(Float32Array.from(HAZE.heights.flatMap((y, i) => [y, i])), 2),
    );
    this.haze = new THREE.InstancedMesh(sheet, this.hazeMaterial, LAYERS);
    this.haze.renderOrder = 19.2;

    this.steamMaterial = new THREE.ShaderMaterial({
      ...options,
      side: THREE.DoubleSide,
      vertexShader: STEAM_VERTEX,
      fragmentShader: STEAM_FRAGMENT,
      uniforms,
    });
    const ribbon = new THREE.PlaneGeometry(2, 1, 4, STEPS).translate(0, 0.5, 0);
    this.steamData = ['aFoot', 'aDrift', 'aGrain'].map((name) => {
      const attribute = new THREE.InstancedBufferAttribute(new Float32Array(STEAM.count * 4), 4);
      attribute.setUsage(THREE.DynamicDrawUsage);
      ribbon.setAttribute(name, attribute);
      return attribute;
    });
    this.steam = new THREE.InstancedMesh(ribbon, this.steamMaterial, STEAM.count);
    this.steam.renderOrder = 19.4;

    this.wisps = Array.from({ length: STEAM.count }, (_, i) => ({
      x: 0, z: 0, height: 0, width: 0, curl: 0, strength: 0, grain: 0, risen: 0, speed: 0, leanX: 0, leanZ: 0, age: -1, life: 1, lane: i,
    }));
    for (const mesh of [this.haze, this.steam]) {
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
    this.group.visible = false;
  }

  public applyAtmosphere(atm: AtmosphereState): void {
    this.fog.value = atm.winterFogStrength + atm.autumnHazeStrength;
    const visible = this.fog.value >= 0.003;
    // It is over: nothing of it stays on the GPU (uploaded again next time).
    if (this.group.visible && !visible) this.release();
    this.group.visible = visible;
    this.wind = atm.windStrength;
    this.windX = atm.windDirX;
    this.windZ = atm.windDirZ;
  }

  /** After the pond was laid out anew: which part of it is in view, and where stones stand in the haze. */
  public resize(bounds: PondBounds): void {
    const { topHalfWidth, bottomHalfWidth, topZ, bottomZ } = bounds;
    const trapezoid = this.hazeMaterial.uniforms.uTrapezoid.value as THREE.Vector4;
    const beyond = 1.03;
    trapezoid.set(topHalfWidth * beyond, bottomHalfWidth * beyond, topZ * beyond, bottomZ * beyond);
    // On a wide screen the pond is smaller: broader swells and wisps, or they shrink to hairs.
    this.wide = THREE.MathUtils.smoothstep(bounds.halfWidth / bounds.halfHeight, 0.7, 1.7);
    this.grain.value = THREE.MathUtils.lerp(1, HAZE.landscapeGrain, this.wide);
    const { position } = this.haze.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      const t = 0.5 + 0.5 * position.getZ(i);
      const x = position.getX(i) * THREE.MathUtils.lerp(trapezoid.x, trapezoid.y, t);
      const z = THREE.MathUtils.lerp(trapezoid.z, trapezoid.w, t);
      let height = 0;
      for (const stone of this.boulders) {
        const off = Math.hypot(x - stone.x, z - stone.z) / (stone.radius * 1.15);
        if (off < 1) height = Math.max(height, (stone.height + 0.2) * Math.sqrt(1 - off * off));
      }
      this.stone.setX(i, height);
    }
    this.stone.needsUpdate = true;
    for (const wisp of this.wisps) wisp.age = -1;
  }

  public update(delta: number, bounds: PondBounds, fountain: Readonly<FountainDisturbance>): void {
    if (!this.group.visible) return;
    const dt = Math.min(delta, 0.05);
    this.time += dt;
    this.offsets.forEach((offset, i) => {
      // The higher, the faster: the banks shear over one another. Even in still air they creep.
      const speed = HAZE.drift * (0.25 + this.wind) * (1 + 0.55 * i);
      const creep = HAZE.drift * 0.35;
      offset.x = wrap(offset.x + (this.windX * speed + creep * wander(this.time * 0.05, i)) * dt);
      offset.y = wrap(offset.y + (this.windZ * speed + creep * wander(this.time * 0.05 + 40, i)) * dt);
    });

    const [foot, drift, grain] = this.steamData;
    this.wisps.forEach((wisp, i) => {
      // The first ones are under way already.
      if (wisp.age < 0) this.leave(wisp, bounds, fountain, this.rng());
      wisp.age += dt / wisp.life;
      if (wisp.age >= 1) this.leave(wisp, bounds, fountain, 0);
      wisp.risen = wrap(wisp.risen + wisp.speed * dt);
      wisp.x += this.windX * this.wind * STEAM.footDrift * dt;
      wisp.z += this.windZ * this.wind * STEAM.footDrift * dt;
      const breath = STEAM.lean * this.wind * (1 + 0.35 * wander(this.time * 0.3 + wisp.lane * 7, 2));
      const aside = 0.16 * wander(this.time * 0.22 + wisp.lane * 11, 3);
      foot.setXYZW(i, wisp.x, wisp.z, wisp.height, wisp.width);
      drift.setXYZW(
        i,
        this.windX * breath - this.windZ * aside + wisp.leanX,
        this.windZ * breath + this.windX * aside + wisp.leanZ,
        wisp.curl * wander(this.time * 0.35 + wisp.lane * 5, 4),
        wisp.strength * Math.min(1, wisp.age * 8, (1 - wisp.age) * 2.4),
      );
      grain.setXYZW(i, wisp.grain, wisp.risen, wisp.age, 0);
    });
    for (const attribute of this.steamData) attribute.needsUpdate = true;
  }

  private release(): void {
    for (const mesh of [this.haze, this.steam]) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
  }

  public dispose(): void {
    this.release();
    this.hazeMaterial.dispose();
    this.steamMaterial.dispose();
  }

  /** A new wisp leaves the open water somewhere, now and then where the falling water churns it. */
  private leave(wisp: Wisp, bounds: PondBounds, fountain: Readonly<FountainDisturbance>, age: number): void {
    const { rng, spot } = this;
    const between = ([a, b]: readonly [number, number]): number => a + (b - a) * rng();
    const churned = rng() < STEAM.plungeShare;
    for (let attempt = 0; attempt < 10; attempt++) {
      if (churned) {
        const angle = rng() * Math.PI * 2;
        const off = fountain.plungeRadius * (0.35 + 0.7 * rng());
        spot.x = fountain.impactX + Math.cos(angle) * off;
        spot.z = fountain.impactZ + Math.sin(angle) * off;
      } else {
        pondXZFromNorm(bounds, (rng() * 2 - 1) * 0.94, (rng() * 2 - 1) * 0.96, spot);
      }
      if (this.isOpen(spot.x, spot.z, bounds)) break;
    }
    wisp.x = spot.x;
    wisp.z = spot.z;
    // Those at the plunge stay small, or they would veil the falling water.
    const grown = churned ? 1 : THREE.MathUtils.lerp(1, STEAM.landscapeSize, this.wide);
    const tall = rng();
    wisp.height = STEAM.height[0] + (STEAM.height[1] - STEAM.height[0]) * tall;
    wisp.width = between(STEAM.width) * (0.8 + 0.4 * tall) * grown;
    wisp.curl = between(STEAM.curl);
    wisp.strength = 0.6 + 0.4 * rng();
    wisp.grain = rng();
    wisp.risen = rng();
    wisp.speed = between(STEAM.rise);
    // Each goes its own way, a little more away from the viewer than towards: one would look straight down on it.
    const way = rng() * Math.PI * 2;
    const far = STEAM.stray * Math.sqrt(rng());
    wisp.leanX = Math.sin(way) * far * grown;
    wisp.leanZ = (Math.cos(way) * far - STEAM.leanAway) * grown;
    wisp.life = between(STEAM.life);
    wisp.age = age;
  }

  private isOpen(x: number, z: number, bounds: PondBounds): boolean {
    const ice = this.ice.at(x, z);
    if ((ice && ice.depth > -0.1) || Math.abs(x) > pondHalfWidthAtZ(bounds, z)) return false;
    return this.boulders.every((stone) => Math.hypot(x - stone.x, z - stone.z) > stone.radius + 0.1);
  }
}

function wrap(value: number): number {
  return ((value % 1) + 1) % 1;
}
