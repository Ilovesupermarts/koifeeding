import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';
import type { AtmosphereState, PondBounds } from '../types/pond';
import { CANOPY_ORDER, lensBlurLine, lensFadeAt } from '../utils/lens';
import { glslFloat as f, OVERHEAD_LIGHT_GLSL, type OverheadLightUniforms } from '../utils/overheadLightGlsl';
import { pondHalfWidthAtZ } from '../utils/pondFrustum';
import type { RainRings } from './RainRings';

const CFG = POND_CONFIG.weather.rain;
const RING = POND_CONFIG.weather;
const GLASS_RAIN = POND_CONFIG.glass.rain;
/** World units per metre, and radius (world units) of a drop of 1 mm diameter. */
const UNITS = 1 / POND_CONFIG.waterWaves.metresPerUnit;
const RADIUS = 0.0005 * UNITS;
const [SMALLEST, LARGEST] = CFG.diameter;
const FASTEST = fallSpeed(LARGEST);
/** Drops above this height are drawn in front of the boughs. */
const BOUGH_TOP = POND_CONFIG.winter.snowfall.boughTop;
/** Below this height a drop may meet a stone, a pad or a leaf. */
const GROUND_FROM = 1.3;
const FLOATS_FROM = 0.07;
/** The rain reaches this much further than the view (share of it). */
const MARGIN = 0.04;
/** Farthest (world units) from the view at which a slanting drop may be bound to land. */
const SLANT_MAX = 7;
/** Numbers kept per drop: place (3), velocity (3), diameter, height at which it leaves the view, phase, light, pace of its trembling. */
const DROP = 11;
/** Numbers kept per splash: place (3), size, age, life, seed, kind, strength. */
const SPLASH = 9;

/** Light on falling water: the sky it mirrors and the bright rim it bends round itself, no white of its own. */
const RAIN_LIGHT_GLSL = /* glsl */ `
  uniform vec3 uSkyColor;
  uniform vec3 uSunColor;
  uniform float uLightningFlash;
  ${OVERHEAD_LIGHT_GLSL}

  vec3 rainLight() {
    // It gathers light from nearly the whole sky: hardly any colour is left in it.
    vec3 sky = mix(uSkyColor, vec3(dot(uSkyColor, vec3(0.25, 0.6, 0.15))), ${f(CFG.grey)});
    return sky * ${f(CFG.sky)}
      + uSunColor * (uSkyLight * ${f(CFG.sun)})
      + uLampColor * (uLampLevel * uNight * ${f(CFG.lamp)})
      + vec3(0.75, 0.86, 1.08) * (uLightningFlash * 0.8);
  }
`;

const STREAK_VERTEX = /* glsl */ `
  attribute vec4 aHead; // where the drop is at the end of the exposure, and its radius
  attribute vec4 aTail; // where it was at the beginning, and the blur of the lens there
  attribute vec4 aLook; // phase and pace of its trembling, light it catches, opacity
  uniform vec2 uHalfView; // half the picture in device pixels
  varying vec2 vAt;       // across (-1..1) and along (pixels) the streak
  varying vec2 vSize;     // length and half width in pixels
  varying vec4 vLook;

  void main() {
    vec4 head = projectionMatrix * viewMatrix * vec4(aHead.xyz, 1.0);
    vec4 tail = projectionMatrix * viewMatrix * vec4(aTail.xyz, 1.0);
    head.w = max(head.w, 0.2);
    tail.w = max(tail.w, 0.2);
    vec2 h = head.xy / head.w * uHalfView;
    vec2 t = tail.xy / tail.w * uHalfView;
    vec2 way = h - t;
    float len = length(way);
    vec2 along = len > 0.01 ? way / len : vec2(0.0, 1.0);

    // Pixels per world unit at the drop: near the lens it is large, and out of focus.
    float scale = projectionMatrix[1][1] * uHalfView.y / (0.5 * (head.w + tail.w));
    float real = aHead.w * scale;
    float half_ = max(real + aTail.w * scale, ${f(CFG.thinnest)});

    // A drop is in one spot only for a moment: the longer the stretch it is smeared over and the
    // wider the lens spreads it, the paler it gets. Seen from above it hardly moves on the picture
    // where it falls away from the eye, and is the clearer for it.
    float full = length(aHead.xyz - aTail.xyz) * scale;
    float smear = clamp(full / (len + 2.0 * half_), 0.3, 3.0);
    float cover = ${f(CFG.opacity)} * pow(real / half_, ${f(CFG.pale)}) * smear;

    float side = position.x;
    float end = position.y;
    float reach = half_ + 1.0;
    vec2 at = mix(t, h, end) + along * ((end * 2.0 - 1.0) * reach) + vec2(-along.y, along.x) * (side * reach);
    vAt = vec2(side * reach / half_, mix(-reach, len + reach, end));
    vSize = vec2(len, half_);
    vLook = vec4(aLook.xyz, min(cover, ${f(CFG.opacityMax)}) * aLook.w);
    gl_Position = vec4(at / uHalfView, mix(tail.z / tail.w, head.z / head.w, end), 1.0);
  }
`;

const STREAK_FRAGMENT = /* glsl */ `
  precision highp float;
  ${RAIN_LIGHT_GLSL}
  varying vec2 vAt;
  varying vec2 vSize;
  varying vec4 vLook;

  void main() {
    float across = clamp(1.0 - vAt.x * vAt.x, 0.0, 1.0);
    // As bright at its head as at its tail: only the ends are soft.
    float soft = vSize.y + 0.12 * vSize.x;
    float along = smoothstep(-vSize.y, soft, vAt.y) * smoothstep(-vSize.y, soft, vSize.x - vAt.y);
    float t = clamp(vAt.y / max(vSize.x, 1.0), 0.0, 1.0);
    // The light smeared along it breaks up into brighter and darker stretches, as the drop trembles.
    float a = 0.5 + 0.5 * sin(vLook.x + vLook.y * t);
    float b = 0.5 + 0.5 * sin(vLook.x * 2.7 + vLook.y * 0.43 * t);
    float tremble = mix(1.0, 0.3 + 1.9 * a * a * (0.35 + 0.65 * b), mix(${f(CFG.tremble[0])}, ${f(CFG.tremble[1])}, uNight) * smoothstep(3.0, 14.0, vSize.x));
    float alpha = across * across * along * tremble * vLook.w;
    if (alpha < 0.003) discard;
    gl_FragColor = vec4(rainLight() * vLook.z, min(alpha, 1.0));
  }
`;

const SPLASH_VERTEX = /* glsl */ `
  attribute vec4 aSpot;  // where the drop struck, and size of its splash (world units)
  attribute vec4 aState; // how much of it is over (0..1), seed, 1 on something solid, strength
  uniform vec2 uHalfView;
  varying vec2 vP;       // from the middle, in sizes of the splash
  varying vec4 vState;
  varying vec2 vUp;      // how far something one size higher seems shifted
  varying float vPixel;  // a device pixel in sizes of the splash
  varying vec4 vFlung[5]; // the drops thrown up: where each was a moment ago, and where it is

  const float HIGH = 3.4;

  // Where one of the drops thrown up is at time t of the splash.
  vec2 thrown(float n, float t) {
    float a = aState.y + n * 1.257 + 0.7 * sin(aState.y * 3.0 + n * 2.3);
    float far = 0.5 + (0.9 + 0.7 * sin(aState.y * 5.0 + n * 4.1)) * t * 1.7;
    float high = 4.0 * t * (1.0 - t) * (1.5 + 1.2 * sin(aState.y * 7.0 + n * 1.9));
    return vec2(cos(a), sin(a)) * far + vUp * max(high, 0.0);
  }

  void main() {
    vUp = (aSpot.xz - cameraPosition.xz) / max(cameraPosition.y - aSpot.y, 1.0);
    vState = aState;
    for (int i = 0; i < 5; i++) {
      vFlung[i] = vec4(thrown(float(i), max(aState.x - ${f(CFG.splashSmear)}, 0.0)), thrown(float(i), aState.x));
    }
    vec4 at = projectionMatrix * viewMatrix * vec4(aSpot.xyz, 1.0);
    vPixel = at.w / (projectionMatrix[1][1] * uHalfView.y * aSpot.w);
    // It spreads: no larger than it is by now.
    float wide = 1.1 + 2.7 * aState.x + vPixel;
    vec2 p = position.xz * (vec2(wide) + abs(vUp) * HIGH * 0.5) + vUp * HIGH * 0.5;
    vP = p;
    at = projectionMatrix * viewMatrix * vec4(aSpot.xyz + vec3(p.x, 0.0, p.y) * aSpot.w, 1.0);
    // On a stone it lies on uneven ground: only what is well in front may hide it.
    at.z -= 0.004 * aState.z * at.w;
    gl_Position = at;
  }
`;

const SPLASH_FRAGMENT = /* glsl */ `
  precision highp float;
  ${RAIN_LIGHT_GLSL}
  varying vec2 vP;
  varying vec4 vState;
  varying vec2 vUp;
  varying float vPixel;
  varying vec4 vFlung[5];

  // Water flung from a to b while the picture was taken, as thick as r: a soft smear, the paler the
  // longer it is. One finer than a pixel is drawn wider, and paler.
  float flung(vec2 a, vec2 b, float r) {
    vec2 way = b - a;
    float len = length(way);
    float seen = max(r, 1.1 * vPixel);
    float t = clamp(dot(vP - a, way) / max(len * len, 1e-5), 0.0, 1.0);
    vec2 off = (vP - a - way * t) / seen;
    return exp(-dot(off, off)) * (r / seen) * (2.5 * r / (len + 2.5 * r));
  }

  void main() {
    float t = vState.x;
    float seed = vState.y;
    float water = 1.0 - vState.z;
    float lit = 0.0;

    // Where it struck the water bursts into a soft tuft, uneven all round and leaning with its height,
    // that spreads and thins out.
    float left = 1.0 - t;
    vec2 q = vP - vUp * (1.5 * t * (1.4 - t));
    float wide = max(0.3 + 0.75 * sqrt(t), 1.1 * vPixel);
    float r = length(q);
    float a = atan(q.y, q.x + 1e-5);
    float torn = 0.55 + 0.45 * sin(a * 2.0 + seed * 9.0 + r * 2.0) * sin(a * 5.0 - seed * 4.0 - r * 3.0);
    float dense = min((0.3 + 0.4 * t) / wide, 1.0);
    // It follows the drop that made it: seen in the same picture, they are a pin with a round head.
    float born = smoothstep(0.0, 0.1, t);
    lit += exp(-r * r / (wide * wide)) * mix(1.0, torn, smoothstep(0.1, 0.7, r)) * dense * born * exp(-t * 4.2) * left * 1.4;

    // Out of that of a large drop others are flung up and out and fall back, too quick to be seen as
    // drops. As long as they are still one with the tuft they add nothing to it, or it is a flat white
    // lump, and never do all of them show: five together are a small flower.
    float heavy = smoothstep(0.5, 0.95, vState.w / ${f(CFG.splashOpacity)});
    float fade = smoothstep(0.2, 0.42, t) * (1.0 - smoothstep(0.45, 0.85, t)) * mix(0.15, 0.85, heavy);
    for (int i = 0; i < 5; i++) {
      lit += flung(vFlung[i].xy, vFlung[i].zw, 0.17) * max(0.15 + 0.95 * sin(seed * 5.0 + float(i) * 3.7), 0.0) * fade;
    }

    float dark = 0.0;
    if (water > 0.5) {
      // The dent it leaves in the water ...
      float rim = 0.5 + 0.9 * t;
      dark = (1.0 - smoothstep(0.3 * rim, rim, length(vP))) * smoothstep(0.1, 0.35, t) * (1.0 - smoothstep(0.55, 1.0, t)) * 0.3;
      // ... closes, and out of that of a large drop a thread of water shoots up.
      float s = clamp((t - 0.45) / 0.55, 0.0, 1.0);
      vec2 tip = vUp * (4.0 * s * (1.0 - s) * 2.4);
      lit += flung(tip * 0.2, tip, 0.26) * step(0.001, s) * (1.0 - smoothstep(0.6, 1.0, s)) * 0.8 * heavy;
    }

    lit = (1.0 - exp(-1.15 * lit)) * vState.w;
    dark *= vState.w * (1.0 - lit);
    float alpha = lit + dark;
    if (alpha < 0.006) discard;
    gl_FragColor = vec4(rainLight() * (${f(CFG.splashLight)} * lit / alpha), alpha);
  }
`;

/** What falling rain needs to know of the garden, and what it does there. */
export interface RainWorld {
  /** The garden's wind at a point. */
  windAt: (x: number, z: number) => number;
  /** Height of a boulder or of the fountain's stones at (x, z), -Infinity where there is none. */
  stoneAt: (x: number, z: number) => number;
  /**
   * Height at which a drop strikes a lily pad or leaf at (x, z), `null` over open water. `energy`
   * (0.35..1) is how hard it hits; 0 for a fine drop that moves nothing.
   */
  catchRain: (x: number, z: number, energy: number) => number | null;
  /**
   * One of the larger drops has struck open water at (x, z) and leaves a ring. `durationScale` is
   * how long that rings in this rain; `isHeavy` marks the few whose side effects (pellets rocking,
   * bubbles, leaves nudged) are wanted, a steady number however dense the rain is.
   */
  onRainImpact: (x: number, z: number, size: number, strength: number, isHeavy: boolean, durationScale: number) => void;
}

/**
 * Rain falling into the pond, as a camera sees it from above. There is no white in it: a raindrop
 * is a tiny clear lens, too fast to be seen as anything but a thin, faint streak where it catches
 * the sky. What makes it rain are the numbers of them, their different sizes, speeds and distances,
 * and the splashes: a soft, torn tuft, a few flung drops and a thread of water shooting up.
 *
 * Seen in perspective all of them run from one vanishing point, straight below the camera in still
 * air and further downwind the more they slant: long fleeting streaks near the lens, short ones
 * down at the water. Three draw calls: drops under the boughs, drops over them, and splashes.
 */
export class FallingRain {
  public readonly group = new THREE.Group();

  private readonly uniforms: Record<string, THREE.IUniform>;
  private readonly streaks: { readonly mesh: THREE.InstancedMesh; readonly attributes: readonly THREE.InstancedBufferAttribute[] }[];
  private readonly streakMaterial: THREE.ShaderMaterial;
  private readonly splashMesh: THREE.InstancedMesh;
  private readonly splashMaterial: THREE.ShaderMaterial;
  private readonly splashAttributes: readonly THREE.InstancedBufferAttribute[];

  private readonly drops = new Float32Array(CFG.maxDrops * DROP);
  private dropCount = 0;
  private readonly splashes = new Float32Array(CFG.maxSplashes * SPLASH);
  private splashCount = 0;

  private readonly rng = createRng(6151);
  private strength = 0;
  /** This rain: slope of its drop sizes (1/mm), drops and rings per second, and the smallest drop that rings (mm). */
  private slope = 4;
  private landings = 0;
  private rings = 0;
  private ringFrom: number = LARGEST;
  /** The smallest that leaves a fine ring (mm). */
  private fineFrom: number = LARGEST;
  private windX = 1;
  private windZ = 0;
  /** Exposure of this frame: never shorter than the frame itself, or falling drops would leave gaps. */
  private exposure: number = CFG.exposure;
  private due = 0;
  private fresh = true;
  /** 0 on an upright screen .. 1 on a wide one. */
  private wide = 0;
  private readonly blur = { at: 0, perY: 0, perZ: 0, most: 0 };

  constructor(
    atmosphere: AtmosphereState,
    overheadLight: OverheadLightUniforms,
    private readonly fineRings: RainRings,
  ) {
    this.uniforms = {
      uSkyColor: { value: new THREE.Color(atmosphere.skyReflectColor) },
      uSunColor: { value: new THREE.Color(atmosphere.sunColor) },
      uLightningFlash: { value: 0 },
      uHalfView: { value: new THREE.Vector2(1, 1) },
    };
    const uniforms = { ...this.uniforms, ...overheadLight };
    this.streakMaterial = new THREE.ShaderMaterial({
      vertexShader: STREAK_VERTEX,
      fragmentShader: STREAK_FRAGMENT,
      uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.splashMaterial = new THREE.ShaderMaterial({
      vertexShader: SPLASH_VERTEX,
      fragmentShader: SPLASH_FRAGMENT,
      uniforms,
      transparent: true,
      depthWrite: false,
    });

    this.streaks = [CANOPY_ORDER.snowBelow, CANOPY_ORDER.snowAbove].map((order) => {
      // Across -1..1, along 0..1.
      const geometry = new THREE.PlaneGeometry(2, 1).translate(0, 0.5, 0);
      return this.build(geometry, this.streakMaterial, CFG.maxDrops, order, ['aHead', 'aTail', 'aLook']);
    });
    const splash = this.build(
      new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2),
      this.splashMaterial,
      CFG.maxSplashes,
      16,
      ['aSpot', 'aState'],
    );
    this.splashMesh = splash.mesh;
    this.splashAttributes = splash.attributes;
  }

  public set lightning(flash: number) {
    this.uniforms.uLightningFlash.value = flash;
  }

  public applyAtmosphere(atm: AtmosphereState): void {
    if (atm.rainStrength !== this.strength) this.measure(atm.rainStrength);
    this.windX = atm.windDirX;
    this.windZ = atm.windDirZ;
    // While it clears up, the last of the rain still falls from its own dark cloud: lit by the sky
    // that opens behind it, a storm's drops would flash up white before they are gone.
    const sky = (this.uniforms.uSkyColor.value as THREE.Color).setHex(atm.skyReflectColor);
    const light = sky.r * 0.25 + sky.g * 0.6 + sky.b * 0.15;
    sky.multiplyScalar(Math.min(1, (CFG.skyMost[0] + (CFG.skyMost[1] - CFG.skyMost[0]) * atm.rainStrength) / Math.max(light, 0.01)));
    (this.uniforms.uSunColor.value as THREE.Color).setHex(atm.sunColor);
  }

  /** What kind of rain it is at this strength. */
  private measure(strength: number): void {
    this.strength = strength;
    if (strength <= 0) return;
    // Marshall-Palmer, as on the window pane: the harder it rains, the larger the drops.
    const slope = 4.1 * (GLASS_RAIN.rateMax * strength ** GLASS_RAIN.rateExponent) ** -0.21;
    this.slope = slope;
    this.landings = CFG.landings * strength ** CFG.landingsExponent;
    this.rings = CFG.rings * strength ** CFG.ringsExponent;
    this.ringFrom = sizeOfLargest(this.rings / this.landings, slope);
    this.fineFrom = sizeOfLargest((CFG.fineRings.perSecond * strength ** CFG.fineRings.exponent) / this.landings, slope);
  }

  /** Drops in the air and splashes (for tests). */
  public get count(): { drops: number; splashes: number; rings: number } {
    return { drops: this.dropCount, splashes: this.splashCount, rings: this.fineRings.count };
  }

  public update(dt: number, bounds: PondBounds, world: RainWorld): void {
    if (dt > 0) {
      this.wide = THREE.MathUtils.smoothstep(bounds.halfWidth / bounds.halfHeight, 0.7, 1.6);
      lensBlurLine(bounds, this.blur);
      const wanted = Math.max(CFG.exposure * THREE.MathUtils.lerp(1, CFG.wide.exposure, this.wide), dt);
      this.exposure += (wanted - this.exposure) * 0.25;
      this.exposure = Math.max(this.exposure, dt);
      this.ageSplashes(dt);
      this.fall(dt, bounds, world);
      this.pour(dt, bounds, world);
      this.fineRings.update(dt, this.size);
    }
    this.drawSplashes();
    this.fresh = false;
  }

  /** How much larger rain is drawn on a wide screen, which shows the pond from further off. */
  public get size(): number {
    return 1 + (CFG.wide.size - 1) * this.wide;
  }

  public dispose(): void {
    for (const { mesh } of this.streaks) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
    this.splashMesh.geometry.dispose();
    this.splashMesh.dispose();
    this.streakMaterial.dispose();
    this.splashMaterial.dispose();
  }

  private build(
    geometry: THREE.BufferGeometry,
    material: THREE.ShaderMaterial,
    capacity: number,
    order: number,
    names: readonly string[],
  ): { mesh: THREE.InstancedMesh; attributes: THREE.InstancedBufferAttribute[] } {
    const attributes = names.map((name) => {
      const attribute = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
      attribute.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
      return attribute;
    });
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.onBeforeRender = (renderer) => {
      renderer.getCurrentViewport(VIEWPORT);
      (this.uniforms.uHalfView.value as THREE.Vector2).set(VIEWPORT.z * 0.5, VIEWPORT.w * 0.5);
    };
    this.group.add(mesh);
    return { mesh, attributes };
  }

  /** New drops for this frame. */
  private pour(dt: number, bounds: PondBounds, world: RainWorld): void {
    if (this.strength <= 0.004) {
      this.due = 0;
      return;
    }
    const { rng, slope } = this;
    const { cameraY, cameraZ, topZ, bottomZ, topHalfWidth, bottomHalfWidth } = bounds;
    const half = Math.max(topHalfWidth, bottomHalfWidth) * (1 + MARGIN);
    const depth = bottomZ - topZ;
    const far = topZ - depth * 0.5 * MARGIN;
    const near = bottomZ + depth * 0.5 * MARGIN;

    const landings = this.landings * THREE.MathUtils.lerp(1, CFG.wide.landings, this.wide);

    // A drop that slants may cross the view and land outside it: rain falls on a wider field, all
    // the way to the vanishing point of the slowest drops. Those that never come into view are left out.
    const air = world.windAt(0, (topZ + bottomZ) * 0.5) * CFG.windSpeed;
    const slant = Math.min((air / fallSpeed(SMALLEST)) * cameraY, SLANT_MAX + half);
    const x0 = Math.min(-half, this.windX * slant);
    const x1 = Math.max(half, this.windX * slant);
    const z0 = Math.min(far, Math.min(cameraZ + this.windZ * slant, near));
    const z1 = Math.max(near, cameraZ + this.windZ * slant);
    this.due += (landings * dt * (x1 - x0) * (z1 - z0)) / ((topHalfWidth + bottomHalfWidth) * depth);

    for (; this.due >= 1; this.due--) {
      if (this.dropCount >= CFG.maxDrops) {
        this.due = 0;
        return;
      }
      // How many of a size land follows from how many there are in the air, and how fast they fall.
      let diameter: number;
      let speed: number;
      do {
        diameter = SMALLEST - Math.log(1 - rng()) / slope;
        speed = fallSpeed(diameter);
      } while (diameter > LARGEST || rng() * FASTEST > speed);

      const x = x0 + (x1 - x0) * rng();
      const z = z0 + (z1 - z0) * rng();
      const lean = (world.windAt(x, z) * CFG.windSpeed * (0.9 + 0.2 * rng())) / speed;
      const leanX = this.windX * lean;
      const leanZ = this.windZ * lean;

      // On the picture a drop runs from far out straight towards the vanishing point of its fall and
      // ends where it lands: at height y it is seen at `land + away × y / (cameraY - y)`.
      const awayX = x - leanX * cameraY;
      const awayZ = z - cameraZ - leanZ * cameraY;
      const into = Math.min(leavesAt(x, awayX, -half, half), leavesAt(z, awayZ, far, near));
      const out = Math.max(entersAt(x, awayX, -half, half), entersAt(z, awayZ, far, near), 0);
      if (into <= out) continue;
      const top = Math.min((cameraY * into) / (1 + into), CFG.top);
      const bottom = (cameraY * out) / (1 + out);
      if (top <= bottom) continue;

      const fall = speed * UNITS;
      // Somewhere on the way it covers in one frame, or rain comes down in layers.
      const y = top + fall * dt * rng();
      const k = this.dropCount++ * DROP;
      const { drops } = this;
      drops[k] = x - leanX * y;
      drops[k + 1] = y;
      drops[k + 2] = z - leanZ * y;
      drops[k + 3] = leanX * fall;
      drops[k + 4] = -fall;
      drops[k + 5] = leanZ * fall;
      drops[k + 6] = diameter;
      drops[k + 7] = bottom;
      drops[k + 8] = rng() * 6.283;
      // Some catch more of the sky than others.
      drops[k + 9] = 0.65 + 0.75 * rng() * rng() + 0.2 * rng();
      // The smaller, the faster it trembles (2 mm: some 120 times a second).
      drops[k + 10] = Math.min(2130 / diameter ** 1.5, 900);
    }
  }

  /** Everything falls on; what has arrived splashes. Draws the streaks as it goes. */
  private fall(dt: number, bounds: PondBounds, world: RainWorld): void {
    const { drops } = this;
    for (const { mesh } of this.streaks) mesh.count = 0;
    for (let i = 0; i < this.dropCount; i++) {
      const k = i * DROP;
      const vx = drops[k + 3];
      const vy = drops[k + 4];
      const vz = drops[k + 5];
      let x = drops[k] + vx * dt;
      let y = drops[k + 1] + vy * dt;
      let z = drops[k + 2] + vz * dt;
      const bottom = drops[k + 7];
      let gone = bottom > 0.01 && y < bottom;
      if (!gone && y < GROUND_FROM) {
        let ground = world.stoneAt(x, z);
        const stone = y <= ground && ground > 0.02;
        if (stone || y <= FLOATS_FROM) {
          // Back up its way to the very spot where it struck.
          const back = (Math.max(stone ? ground : 0, 0) - y) / vy;
          x += vx * back;
          z += vz * back;
          ground = this.land(x, z, stone ? ground : null, drops[k + 6], bounds, world);
          y = ground;
          gone = true;
        }
      }
      drops[k] = x;
      drops[k + 1] = y;
      drops[k + 2] = z;
      this.drawStreak(k, bounds);
      if (gone) {
        // The last one takes its place, and is still to come.
        this.dropCount--;
        if (i < this.dropCount) drops.copyWithin(k, this.dropCount * DROP, (this.dropCount + 1) * DROP);
        i--;
      }
    }
    for (const { mesh, attributes } of this.streaks) {
      // Drawn once empty, so that the shader is ready before the first drop falls.
      mesh.visible = mesh.count > 0 || this.fresh;
      send(attributes, mesh.count);
    }
  }

  private drawStreak(k: number, bounds: PondBounds): void {
    const { drops, exposure, blur } = this;
    const x = drops[k];
    const y = drops[k + 1];
    const z = drops[k + 2];
    const { mesh, attributes } = this.streaks[y > BOUGH_TOP ? 1 : 0];
    const n = mesh.count++ * 4;
    const head = attributes[0].array;
    const tail = attributes[1].array;
    const look = attributes[2].array;
    head[n] = x;
    head[n + 1] = y;
    head[n + 2] = z;
    head[n + 3] = drops[k + 6] * RADIUS * this.size;
    tail[n] = x - drops[k + 3] * exposure;
    tail[n + 1] = y - drops[k + 4] * exposure;
    tail[n + 2] = z - drops[k + 5] * exposure;
    tail[n + 3] = Math.min(Math.max(blur.at + blur.perY * y + blur.perZ * z, 0), blur.most);
    // The bright and dark places stay where they are while the drop falls past them.
    const pace = drops[k + 10];
    look[n] = drops[k + 8] + (y / drops[k + 4]) * pace;
    look[n + 1] = pace * exposure;
    look[n + 2] = drops[k + 9];
    look[n + 3] = y > 5 ? lensFadeAt(bounds, x, y, z) : 1;
  }

  /** A drop has come down at (x, z): on a boulder at height `stone`, a pad, a leaf or the water. Returns the height. */
  private land(x: number, z: number, stone: number | null, diameter: number, bounds: PondBounds, world: RainWorld): number {
    const { rng, strength } = this;
    const inView = Math.abs(x) <= pondHalfWidthAtZ(bounds, z) * 1.06 && z >= bounds.topZ * 1.06 && z <= bounds.bottomZ * 1.06;
    if (!inView) return stone ?? 0;
    if (stone !== null) {
      this.splash(x, stone + 0.01, z, diameter, true);
      return stone;
    }
    // Only the largest drops leave a ring, and push what they hit.
    const large = diameter >= this.ringFrom;
    const energy = large ? 0.35 + 0.65 * Math.min((diameter - this.ringFrom) * this.slope * 0.5, 1) : 0;
    const caughtAt = world.catchRain(x, z, energy);
    if (caughtAt !== null) {
      this.splash(x, caughtAt, z, diameter, true);
      return caughtAt;
    }
    this.splash(x, 0.012, z, diameter, false);
    if (diameter >= this.fineFrom) this.fineRings.add(x, z, Math.min((diameter - this.fineFrom) * this.slope * 0.4, 1));
    if (!large) return 0;
    const blend = (from: number, to: number, byRain: number): number =>
      THREE.MathUtils.lerp(from, to, strength * byRain + energy * (1 - byRain));
    world.onRainImpact(
      x,
      z,
      blend(RING.rainSplashSizeMin, RING.rainSplashSizeMax, 0.72),
      blend(RING.rainSplashStrengthMin, RING.rainSplashStrengthMax, 0.7),
      strength > 0.55 && energy > 0.72 && rng() < Math.min(1, 40 / Math.max(this.rings, 1)),
      THREE.MathUtils.lerp(
        RING.rainSplashDurationScale,
        RING.rainSplashDurationScaleHeavy,
        THREE.MathUtils.smoothstep(strength, 0.3, 1),
      ),
    );
    return 0;
  }

  private splash(x: number, y: number, z: number, diameter: number, solid: boolean): void {
    if (this.splashCount >= CFG.maxSplashes) return;
    const { rng, splashes } = this;
    const k = this.splashCount++ * SPLASH;
    const heft = Math.min((diameter - SMALLEST) / 3, 1);
    splashes[k] = x;
    splashes[k + 1] = y;
    splashes[k + 2] = z;
    splashes[k + 3] = CFG.splashSize * diameter * (0.85 + 0.3 * rng()) * (solid ? 0.8 : 1) * this.size;
    splashes[k + 4] = 0;
    splashes[k + 5] = THREE.MathUtils.lerp(CFG.splashLife[0], CFG.splashLife[1], heft) * (0.85 + 0.3 * rng()) * (solid ? 0.7 : 1);
    splashes[k + 6] = rng() * 6.283;
    splashes[k + 7] = solid ? 1 : 0;
    splashes[k + 8] = CFG.splashOpacity * THREE.MathUtils.lerp(0.42, 1, heft) * (0.7 + 0.3 * rng());
  }

  private ageSplashes(dt: number): void {
    const { splashes } = this;
    for (let i = 0; i < this.splashCount; i++) {
      const k = i * SPLASH;
      splashes[k + 4] += dt;
      if (splashes[k + 4] < splashes[k + 5]) continue;
      this.splashCount--;
      if (i < this.splashCount) splashes.copyWithin(k, this.splashCount * SPLASH, (this.splashCount + 1) * SPLASH);
      i--;
    }
  }

  private drawSplashes(): void {
    const { splashes, splashMesh } = this;
    const [spot, state] = this.splashAttributes;
    for (let i = 0; i < this.splashCount; i++) {
      const k = i * SPLASH;
      spot.setXYZW(i, splashes[k], splashes[k + 1], splashes[k + 2], splashes[k + 3]);
      state.setXYZW(i, splashes[k + 4] / splashes[k + 5], splashes[k + 6], splashes[k + 7], splashes[k + 8]);
    }
    splashMesh.count = this.splashCount;
    splashMesh.visible = this.splashCount > 0 || this.fresh;
    send(this.splashAttributes, this.splashCount);
  }
}

const VIEWPORT = new THREE.Vector4();

/** Hands the first `count` entries to the GPU. */
function send(attributes: readonly THREE.InstancedBufferAttribute[], count: number): void {
  if (count === 0) return;
  for (const attribute of attributes) {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * 4);
    attribute.needsUpdate = true;
  }
}

/** Drops of this diameter (mm) and more that land, up to a factor: how many there are times how fast they fall. */
function landingFrom(diameter: number, slope: number): number {
  return (9.65 * Math.exp(-slope * diameter)) / slope - (10.3 * Math.exp(-(slope + 0.6) * diameter)) / (slope + 0.6);
}

/** The size (mm) from which on this share of all the drops that land are. */
function sizeOfLargest(share: number, slope: number): number {
  const all = landingFrom(SMALLEST, slope) - landingFrom(LARGEST, slope);
  let low = SMALLEST;
  let high = LARGEST;
  for (let i = 0; i < 14; i++) {
    const middle = (low + high) / 2;
    if ((landingFrom(middle, slope) - landingFrom(LARGEST, slope)) / all > share) low = middle;
    else high = middle;
  }
  return high;
}

/** How many times `way` it takes from `at` to get out of `low..high` for good, and into it. */
function leavesAt(at: number, way: number, low: number, high: number): number {
  if (Math.abs(way) < 1e-6) return at < low || at > high ? -1 : Infinity;
  return Math.max((low - at) / way, (high - at) / way);
}

function entersAt(at: number, way: number, low: number, high: number): number {
  return Math.abs(way) < 1e-6 ? 0 : Math.min((low - at) / way, (high - at) / way);
}

/** Speed (m/s) at which a raindrop of this diameter (mm) falls (Atlas, Srivastava & Sekhon 1973). */
function fallSpeed(diameter: number): number {
  return 9.65 - 10.3 * Math.exp(-0.6 * diameter);
}
