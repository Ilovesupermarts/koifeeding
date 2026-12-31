import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { SnowUniforms } from '../pond/SnowCaps';
import type { AtmosphereState } from '../types/pond';
import type { OverheadLightUniforms } from '../utils/overheadLightGlsl';
import { paintCondensation } from './condensation';
import { WindowFog } from './WindowFog';
import { WindowIcicles } from './WindowIcicles';
import { WindowSnow } from './WindowSnow';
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
  public readonly icicles: WindowIcicles;
  public readonly snow: WindowSnow;
  /** What lies outside, drawn over the picture in this order. */
  public readonly outside = new THREE.Scene();
  /** For the pane's shader. */
  public readonly fogLight = new THREE.Color();

  /** 0: another season .. 1. Fog, snow and ice come and go with it. */
  public presence = 0;
  private active = false;
  private cold = 0.5;
  private snowStrength = 0;
  private lee = 1;
  private width = 0;
  private height = 0;
  private size = 1;
  private readonly uSize = { value: 1 };
  private readonly uPixel = { value: 0.1 };
  private readonly uMelt = { value: 0 };
  private readonly strip = new THREE.BufferGeometry();
  private readonly iceMaterial: THREE.ShaderMaterial;
  private readonly tmpColor = new THREE.Color();
  /** Mist scatters blue best: lantern light in it is paler than the lanterns. */
  private readonly moonlit = new THREE.Color(...FOG.lanternTint);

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
    };
    this.icicles = new WindowIcicles(uniforms);
    this.snow = new WindowSnow(uniforms);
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
    [ice, this.icicles.falling, this.snow.mesh].forEach((mesh, order) => {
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
    const reach = this.icicles.reach;
    this.strip.dispose();
    this.strip.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, width, 0, 0, 0, reach, 0, width, reach, 0], 3),
    );
    this.strip.setIndex([0, 1, 2, 2, 1, 3]);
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
  }

  public update(dt: number): void {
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
      this.snow.begin();
    }
    if (!winter) return;
    this.fog.step(dt, this.level, lerp(FOG.pace[0], FOG.pace[1], this.cold));
    this.icicles.step(dt, this.cold);
    this.snow.step(dt, this.snowStrength);
  }

  /** How thick the fog gets now (share). */
  private get level(): number {
    return lerp(FOG.level[0], FOG.level[1], this.cold);
  }

  public write(): void {
    this.icicles.write(this.presence);
    this.snow.write(this.presence);
  }

  /** Takes everything off the GPU but the shaders. */
  public release(): void {
    this.fog.dispose();
    this.droplets.dispose();
    this.icicles.release();
    this.snow.release();
    this.strip.dispose();
  }

  public dispose(): void {
    this.release();
    this.icicles.dispose();
    this.snow.dispose();
    this.iceMaterial.dispose();
  }
}
