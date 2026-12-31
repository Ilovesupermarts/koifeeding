import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { SnowUniforms } from '../pond/SnowCaps';
import type { AtmosphereState } from '../types/pond';
import type { OverheadLightUniforms } from '../utils/overheadLightGlsl';
import { paintCondensation } from './condensation';
import { GlassFlakes, GRAIN, type FlakeHost } from './GlassFlakes';
import { layHand } from './handPrint';
import type { PaneSounds } from './paneSounds';
import type { BrushHost, Plough } from './LooseSnow';
import type { Fingertip, PaneWater } from './PaneWater';
import { WindowFog } from './WindowFog';
import { WindowFrost } from './WindowFrost';
import { WindowIcicles, type IceHost } from './WindowIcicles';
import { WindowSnow, type SnowHost } from './WindowSnow';
import type { WipingHand } from './WipingHand';
import { ICE_FRAGMENT, OUTSIDE_VERTEX } from './winterPaneShaders';

const CFG = POND_CONFIG.glass;
const FOG = CFG.winter.fog;

const { lerp, clamp, smoothstep } = THREE.MathUtils;

/** A texture that repeats without a seam and has nothing on it yet. */
function tile(): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  return texture;
}

/** What the winter's shaders share with the pane (`RainOnGlass`). */
export interface PaneUniforms {
  [name: string]: THREE.IUniform;
  uPane: THREE.IUniform<THREE.Vector2>;
  uDrops: THREE.IUniform<THREE.Texture>;
  uView: THREE.IUniform<THREE.Texture>;
  uNoiseTex: THREE.IUniform<THREE.Texture>;
  uTexel: THREE.IUniform<THREE.Vector2>;
  uMapPerMm: THREE.IUniform<THREE.Vector2>;
  uReach: THREE.IUniform<number>;
  uSky: THREE.IUniform<THREE.Color>;
}

/**
 * The window in winter: snow and icicles on its frame outside (`outside`, drawn into the finished
 * picture before the pane), and the fog that condenses on it inside (`fog`, for the pane's shader).
 * So the fog lies in front of the snow, and wiping it off makes both pond and icicles clear again.
 */
export class WinterPane {
  public readonly fog = new WindowFog();
  /** What the fog is made of, for the pane's shader (painted when the first winter comes). */
  public readonly droplets = tile();
  /** Frost flowers on the inside, for the pane's shader too. */
  public readonly frost = new WindowFrost();
  public readonly icicles: WindowIcicles;
  public readonly snow: WindowSnow;
  /** What lies outside, drawn over the picture in this order. */
  public readonly outside = new THREE.Scene();
  public readonly flakes: GlassFlakes;
  /** What touches the glass and is not blurred by the fog: drawn over the finished pane. */
  public readonly onGlass = new THREE.Scene();
  /** For the pane's shader. */
  public readonly fogLight = new THREE.Color();
  public readonly frostLight = new THREE.Color();

  /** 0: another season .. 1. Fog, snow and ice come and go with it. */
  public presence = 0;
  private active = false;
  private cold = 0.5;
  private chill = 0;
  private snowStrength = 0;
  private lee = 1;
  private width = 0;
  private height = 0;
  private size = 1;
  public sounds: PaneSounds | null = null;
  private water: PaneWater | null = null;
  private readonly uSize = { value: 1 };
  private readonly uPixel = { value: 0.1 };
  private readonly uMelt = { value: 0 };
  private readonly strip = new THREE.BufferGeometry();
  private readonly iceMaterial: THREE.ShaderMaterial;
  private readonly tmpColor = new THREE.Color();
  /** Mist scatters blue best: lantern light in it is paler than the lanterns. */
  private readonly moonlit = new THREE.Color(...FOG.lanternTint);
  private readonly flakeHost: FlakeHost = {
    drip: (x, y, water) => this.water?.drip(x, y, water),
    coverAt: (x, y) => (this.snow.liesAt(x, y) ? 1 : 0),
    tick: (at, strength) => this.sounds?.glassTick(at, strength),
  };
  private readonly iceHost: IceHost = {
    sillAt: (x) => this.snow.sillAt(x),
    landed: (x, y, size) => this.land(x, y, 0.25 + 0.4 * size, 7, 9),
  };
  private readonly snowHost: SnowHost = {
    torn: (x, top, bottom) => {
      const inward = x > 0 ? x - 3 * this.size : 3 * this.size;
      const long = bottom - top;
      this.flakes.burst(GRAIN.snow, 12, inward, (top + bottom) / 2, 6 * this.size, long, 90);
      // The glass behind it is wet.
      for (let k = 0; k < 3; k++) this.water?.drip(inward + (k - 1) * 1.7 * this.size, top + long * (0.3 + 0.27 * k), 0.8 + 0.7 * k);
      this.sounds?.snowSlide(x / this.width, 0.9);
    },
    landed: (x, y, size) => this.land(x > 0 ? x - 5 * this.size : 5 * this.size, y, 0.6 + 0.4 * size, 16, 14),
  };

  /** Fingers in the snow, in mm on a phone. */
  private readonly ploughs: Plough[] = [];
  private readonly brushHost: BrushHost = {
    brushed: (amount) => {
      this.brushedOff = amount;
    },
    slides: (x, length) => this.sounds?.snowSlide((x * this.size) / this.width, 0.35 + length / 60),
    landed: (x, _y, strength) => this.sounds?.snowThump((x * this.size) / this.width, 0.15 + 0.75 * strength),
    melted: (x, y, water) => this.water?.drip(x * this.size, y * this.size, water),
  };
  private brushedOff = 0;

  constructor(pane: PaneUniforms, light: SnowUniforms, private readonly overheadLight: OverheadLightUniforms) {
    const uniforms: Record<string, THREE.IUniform> = {
      ...overheadLight,
      uPane: pane.uPane,
      uDrops: pane.uDrops,
      uView: pane.uView,
      uNoiseTex: pane.uNoiseTex,
      uTexel: pane.uTexel,
      uMapPerMm: pane.uMapPerMm,
      uReach: pane.uReach,
      uSky: pane.uSky,
      uAmbient: light.uAmbient,
      uSun: light.uSun,
      uSize: this.uSize,
      uPixel: this.uPixel,
      uMelt: this.uMelt,
      uFrostLight: { value: this.frostLight },
    };
    this.icicles = new WindowIcicles(uniforms);
    this.snow = new WindowSnow(uniforms);
    this.flakes = new GlassFlakes(uniforms);
    this.snow.over.renderOrder = -1;
    this.onGlass.add(this.snow.over, this.snow.loose.powder, this.flakes.mesh);
    this.iceMaterial = new THREE.ShaderMaterial({
      vertexShader: OUTSIDE_VERTEX,
      fragmentShader: ICE_FRAGMENT,
      uniforms,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    const ice = new THREE.Mesh(this.strip, this.iceMaterial);
    ice.frustumCulled = false;
    [ice, this.icicles.falling, this.snow.slab, this.snow.mesh, this.snow.loose.mesh].forEach((mesh, order) => {
      mesh.renderOrder = order;
      this.outside.add(mesh);
    });
  }

  /** It is winter, or was a moment ago. */
  public get shown(): boolean {
    return this.active;
  }

  /** Size of the pane and of a pixel of the picture (mm), and how much larger than a phone's the pane is. */
  public resize(width: number, height: number, pixel: number, size: number): void {
    this.uPixel.value = pixel;
    if (Math.abs(width - this.width) + Math.abs(height - this.height) < 0.5) return;
    this.width = width;
    this.height = height;
    this.size = this.uSize.value = size;
    // In the other seasons it is laid out when the first winter comes.
    if (this.active) this.layOut();
  }

  private layOut(): void {
    const { width, height, size } = this;
    if (this.droplets.image.width === 1) {
      this.droplets.dispose();
      this.droplets.image = paintCondensation();
      this.droplets.needsUpdate = true;
    }
    this.icicles.resize(width, height, size);
    this.snow.resize(width, height, size, this.lee);
    this.fog.resize(width, height, (x, y) => this.snow.coverAt(x, y));
    this.frost.resize(width, height);
    this.flakes.resize(width, height, size);
    const reach = this.icicles.reach;
    this.strip.dispose();
    this.strip.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, width, 0, 0, 0, reach, 0, width, reach, 0, ...new Array(12).fill(0)], 3),
    );
    // The second one follows icicles that have been snapped off.
    this.strip.setIndex([0, 1, 2, 2, 1, 3, 4, 5, 6, 6, 5, 7]);
  }

  public applyAtmosphere(atm: Readonly<AtmosphereState>): void {
    this.presence = atm.winterMix;
    this.snowStrength = atm.snowStrength;
    this.lee = clamp(atm.windDirX * 1.4, -1, 1);
    const sun = smoothstep(atm.sunElevation, 0.05, 0.85) * (1 - atm.cloudCover);
    this.cold = clamp(
      0.5 + 0.35 * atm.nightFactor + 0.3 * atm.snowStrength + 0.2 * atm.winterFogStrength + 0.12 * atm.cloudCover - 0.48 * sun,
      0,
      1,
    );
    this.uMelt.value = 1 - this.cold;
    // Nothing keeps the warmth of the garden under a clear night sky.
    this.chill = smoothstep(atm.nightFactor, 0.6, 1) * (1 - CFG.winter.frost.clouds * atm.cloudCover);
    const { uLampColor, uLampLevel, uNight } = this.overheadLight;
    // The drops scatter every colour alike: of a pink or an orange sky only a breath is left.
    const { r, g, b } = this.tmpColor.setHex(atm.skyReflectColor);
    const pale = 0.21 * r + 0.72 * g + 0.07 * b;
    this.fogLight
      .setRGB(...FOG.pearl)
      .multiplyScalar(pale)
      .lerp(this.tmpColor, FOG.skyTint)
      .multiplyScalar(FOG.sky * Math.max(atm.skyLight, 0) ** 0.8 * (1 - 0.85 * uNight.value))
      .add(this.tmpColor.copy(uLampColor.value).multiply(this.moonlit).multiplyScalar(FOG.lantern * uLampLevel.value * uNight.value));
    // Moonlight and the glow of the lanterns, caught by crystals.
    this.frostLight
      .setRGB(...CFG.winter.frost.moon)
      .multiplyScalar(uNight.value)
      .add(this.tmpColor.copy(uLampColor.value).multiplyScalar(CFG.winter.frost.lantern * uLampLevel.value))
      .add(this.fogLight);
  }

  /** `wind`: across the middle of the pane (m/s). */
  public update(dt: number, water: PaneWater, wind: number): void {
    this.water = water;
    const winter = this.presence > 0;
    if (winter !== this.active) {
      this.active = winter;
      if (!winter) {
        this.release();
        return;
      }
      this.layOut();
      this.fog.begin(this.level);
      this.icicles.begin();
      this.frost.begin(this.chill);
      this.snow.begin();
      this.flakes.begin();
    }
    if (!winter) return;
    this.fog.step(dt, this.level, lerp(FOG.pace[0], FOG.pace[1], this.cold));
    this.icicles.step(dt, this.cold, this.iceHost);
    this.frost.step(dt, this.chill);
    this.snow.step(dt, this.snowStrength, 1 - smoothstep(this.cold, 0.1, 0.34), this.snowHost);
    this.flakes.step(dt, this.snowStrength, this.cold, wind * 1000, this.flakeHost);
  }

  /**
   * Fingers slide over the window (mm): the snow on their way is brushed off. Called every frame,
   * for what they have brushed off goes on falling. Returns how fast snow is coming off right now
   * (mm² on a phone per second).
   */
  public brush(dt: number, tips: readonly Fingertip[], radius: number, wind: number): number {
    if (!this.active) return 0;
    const { size, ploughs } = this;
    for (let k = 0; k < tips.length; k++) {
      const tip = tips[k];
      const plough = (ploughs[k] ??= { down: false, fromX: 0, fromY: 0, toX: 0, toY: 0 });
      plough.down = tip.down;
      plough.fromX = tip.fromX / size;
      plough.fromY = tip.fromY / size;
      plough.toX = tip.toX / size;
      plough.toY = tip.toY / size;
    }
    for (let k = tips.length; k < ploughs.length; k++) ploughs[k].down = false;
    this.brushedOff = 0;
    this.snow.brush(dt, ploughs, radius / size, this.snowStrength, 1 - this.cold, (wind * 1000) / size, this.brushHost);
    return this.brushedOff;
  }

  /** Does a finger at this point (mm) touch the snow on the frame, or miss it by no more than this (mm on a phone)? */
  public snowUnder(x: number, y: number, beside: number): boolean {
    return this.active && this.presence > 0.5 && this.snow.isUnder(x, y, beside);
  }

  /** How thick the fog gets now (share). */
  private get level(): number {
    return lerp(FOG.level[0], FOG.level[1], this.cold);
  }

  /** A hand has been laid on the glass: its print stays in the fog, with a bead of water under its firmest spots. */
  public print(hand: WipingHand, mmPerPx: number, water: PaneWater): void {
    const print = layHand(hand.fingers, mmPerPx, CFG.winter.touch.palmPx);
    for (const { x, y } of print.drips) if (this.fog.amountAt(x, y) > 0) water.drip(x, y, 0.16);
    this.fog.press(print);
  }

  /** Something has come down on the sill: snow flies up. */
  private land(x: number, y: number, strength: number, crumbs: number, wide: number): void {
    this.flakes.burst(GRAIN.snow, crumbs, x, y - 1, wide * this.size, 1.5, 260 * strength);
    this.sounds?.snowThump(x / this.width, strength);
  }

  /** A fingertip taps the glass (mm): is there an icicle that snaps off? */
  public tap(x: number, y: number): boolean {
    if (!this.active || this.presence < 0.99) return false;
    const broken = this.icicles.breakAt(x, y);
    if (!broken) return false;
    this.flakes.burst(GRAIN.ice, 9, broken.x, broken.y, 2.5 * this.size, 1.5, 170);
    this.sounds?.iceCrack(broken.x / this.width, broken.size);
    return true;
  }

  public write(): void {
    this.icicles.write(this.presence);
    const { x, y, z, w } = this.icicles.looseBox;
    const strip = this.strip.getAttribute('position') as THREE.BufferAttribute;
    if (z > x || strip.getX(7) > 0) {
      const top = Math.max(y, this.icicles.reach);
      const bottom = Math.max(w, top);
      [x, z, x, z].forEach((at, k) => strip.setXYZ(4 + k, at, k < 2 ? top : bottom, 0));
      strip.needsUpdate = true;
    }
    this.snow.write(this.presence);
    this.flakes.write(this.presence);
  }

  /** Takes everything off the GPU but the shaders. */
  public release(): void {
    this.fog.dispose();
    this.frost.dispose();
    this.droplets.dispose();
    this.icicles.release();
    this.snow.release();
    this.flakes.release();
    this.strip.dispose();
  }

  public dispose(): void {
    this.release();
    this.icicles.dispose();
    this.snow.dispose();
    this.flakes.dispose();
    this.iceMaterial.dispose();
  }
}
