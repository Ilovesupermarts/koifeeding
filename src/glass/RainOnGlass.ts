import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { POND_CONFIG } from '../config/pondConfig';
import type { LeafPaintings } from '../foliage/FallingLeaves';
import type { LoosePaintings } from '../foliage/leafTexture';
import type { SnowUniforms } from '../pond/SnowCaps';
import type { AtmosphereState, PondBounds } from '../types/pond';
import type { OverheadLightUniforms } from '../utils/overheadLightGlsl';
import { pondXZFromNorm } from '../utils/pondFrustum';
import { wander } from '../utils/wander';
import {
  DROP_FRAGMENT,
  DROP_VERTEX,
  FULLSCREEN_VERTEX,
  PANE_FRAGMENT,
  PANE_VERTEX,
  TRAIL_FRAGMENT,
  TRAIL_VERTEX,
  VIEW_FRAGMENT,
} from './paneShaders';
import type { PaneSounds } from './paneSounds';
import { PaneWater, type Fingertip, type PaneWeather } from './PaneWater';
import { MAX_TRAIL_PIECES, type TrailPicture } from './Rivulets';
import type { WipingHand } from './WipingHand';
import { WindowLeaves } from './WindowLeaves';
import { WinterPane, type PaneUniforms } from './WinterPane';

const CFG = POND_CONFIG.glass;

/** Points across and down the pane at which the wind of the garden is read every frame. */
const WIND_COLS = 4;
const WIND_ROWS = 4;

/**
 * Rain on the window between the viewer and the pond. The screen is the pane, so its water is
 * always sharp, in front of everything, and runs toward the lower edge of the screen.
 *
 * `PaneWater` moves the drops; this draws them into a map and shows the finished picture through
 * them. It takes the place of the composer's `OutputPass` while there is water on the glass
 * (`wet`); a dry pane costs nothing and leaves the picture untouched. In winter the window fogs up,
 * and snow and icicles gather on its frame (`WinterPane`): then it is in place all the time. In
 * autumn's rain wet leaves stick to it (`WindowLeaves`).
 */
export class RainOnGlass extends Pass {
  private readonly water = new PaneWater();

  private readonly dropTarget: THREE.WebGLRenderTarget;
  private readonly viewTarget: THREE.WebGLRenderTarget;
  private readonly dropScene = new THREE.Scene();
  private readonly dropCamera = new THREE.Camera();
  private readonly quad = new THREE.InstancedBufferGeometry();
  private readonly spot: THREE.InstancedBufferAttribute;
  private readonly shape: THREE.InstancedBufferAttribute;
  private readonly lean: THREE.InstancedBufferAttribute;
  private readonly perDrop: readonly THREE.InstancedBufferAttribute[];
  private readonly strip = new THREE.InstancedBufferGeometry();
  private readonly perPiece: readonly THREE.InstancedBufferAttribute[];
  private readonly trailPicture: TrailPicture;
  private readonly dropMaterial: THREE.ShaderMaterial;
  private readonly trailMaterial: THREE.ShaderMaterial;
  private readonly viewMaterial: THREE.ShaderMaterial;
  private readonly paneMaterial: THREE.RawShaderMaterial;
  /** The same, seen through fog. */
  private readonly foggedMaterial: THREE.RawShaderMaterial;
  private readonly winter: WinterPane;
  private readonly leaves: WindowLeaves;
  /** How hard it rains on an autumn garden (0..1). */
  private autumnRain = 0;
  private readonly fullScreen = new FullScreenQuad();

  private readonly windX = new Float32Array(WIND_COLS * WIND_ROWS);
  private readonly windY = new Float32Array(WIND_COLS * WIND_ROWS);
  private windTime = 0;
  private readonly spotOnPond = { x: 0, z: 0 };
  private readonly tmpColor = new THREE.Color();
  private readonly clearColor = new THREE.Color();
  private compiled = false;
  /** Millimetres of the pane per CSS px, and the fingers on it, in millimetres. */
  private mmPerPx = 1;
  private readonly tips: Fingertip[] = [];

  private readonly weather: PaneWeather = {
    rainRate: 0,
    catchShare: 0,
    drySec: CFG.drySec,
    windAt: (x, y, out) => {
      const u = THREE.MathUtils.clamp(x / this.water.width, 0, 1) * (WIND_COLS - 1);
      const v = THREE.MathUtils.clamp(y / this.water.height, 0, 1) * (WIND_ROWS - 1);
      const col = Math.min(Math.floor(u), WIND_COLS - 2);
      const row = Math.min(Math.floor(v), WIND_ROWS - 2);
      const fu = u - col;
      const fv = v - row;
      const at = row * WIND_COLS + col;
      const a = (1 - fu) * (1 - fv);
      const b = fu * (1 - fv);
      const c = (1 - fu) * fv;
      const d = fu * fv;
      out.x = this.windX[at] * a + this.windX[at + 1] * b + this.windX[at + WIND_COLS] * c + this.windX[at + WIND_COLS + 1] * d;
      out.y = this.windY[at] * a + this.windY[at + 1] * b + this.windY[at + WIND_COLS] * c + this.windY[at + WIND_COLS + 1] * d;
    },
  };

  /** @param supported Half-float render targets: without them the glass stays dry. */
  constructor(
    camera: THREE.PerspectiveCamera,
    private readonly overheadLight: OverheadLightUniforms,
    noiseTexture: THREE.Texture,
    public readonly supported: boolean,
    snowLight: SnowUniforms,
    loose: LoosePaintings,
    paintings: () => LeafPaintings,
  ) {
    super();
    // Draws to the canvas like `OutputPass`: the composer's second buffer is never needed.
    this.needsSwap = false;

    this.dropTarget = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    });
    this.viewTarget = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      // What lies beside the screen is more garden.
      wrapS: THREE.MirroredRepeatWrapping,
      wrapT: THREE.MirroredRepeatWrapping,
      generateMipmaps: true,
      depthBuffer: false,
    });

    const perInstance = (count: number, size: number): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(new Float32Array(count * size), size).setUsage(THREE.DynamicDrawUsage);
    this.spot = perInstance(CFG.maxDrops, 4);
    this.shape = perInstance(CFG.maxDrops, 4);
    this.lean = perInstance(CFG.maxDrops, 2);
    this.perDrop = [this.spot, this.shape, this.lean];
    const corners = new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3);
    this.quad.setAttribute('position', corners);
    this.quad.setIndex([0, 1, 2, 2, 1, 3]);
    this.quad.setAttribute('aSpot', this.spot);
    this.quad.setAttribute('aShape', this.shape);
    this.quad.setAttribute('aLean', this.lean);
    this.quad.instanceCount = 0;

    const from = perInstance(MAX_TRAIL_PIECES, 4);
    const to = perInstance(MAX_TRAIL_PIECES, 4);
    const girth = perInstance(MAX_TRAIL_PIECES, 4);
    const phase = perInstance(MAX_TRAIL_PIECES, 4);
    this.perPiece = [from, to, girth, phase];
    this.trailPicture = {
      from: from.array as Float32Array,
      to: to.array as Float32Array,
      girth: girth.array as Float32Array,
      phase: phase.array as Float32Array,
    };
    this.strip.setAttribute('position', corners);
    this.strip.setIndex([0, 1, 2, 2, 1, 3]);
    this.strip.setAttribute('aFrom', from);
    this.strip.setAttribute('aTo', to);
    this.strip.setAttribute('aGirth', girth);
    this.strip.setAttribute('aPhase', phase);
    this.strip.instanceCount = 0;

    const pane = { value: new THREE.Vector2(1, 1) };
    const adding = (vertexShader: string, fragmentShader: string): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        uniforms: { uPane: pane },
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        transparent: true,
      });
    this.dropMaterial = adding(DROP_VERTEX, DROP_FRAGMENT);
    this.trailMaterial = adding(TRAIL_VERTEX, TRAIL_FRAGMENT);
    for (const water of [new THREE.Mesh(this.quad, this.dropMaterial), new THREE.Mesh(this.strip, this.trailMaterial)]) {
      water.frustumCulled = false;
      this.dropScene.add(water);
    }

    this.viewMaterial = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: VIEW_FRAGMENT,
      uniforms: { tDiffuse: { value: null }, uStep: { value: new THREE.Vector2() } },
      depthTest: false,
      depthWrite: false,
    });
    const uniforms = {
      tDiffuse: { value: null },
      uDrops: { value: this.dropTarget.texture },
      uView: { value: this.viewTarget.texture },
      uNoiseTex: { value: noiseTexture },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uPane: pane,
      uMapPerMm: { value: new THREE.Vector2(1, 1) },
      uReach: { value: 0.5 / Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5) },
      uSky: { value: new THREE.Color() },
      uBank: { value: new THREE.Color() },
      toneMappingExposure: { value: 1 },
    } satisfies PaneUniforms;
    const seenThrough = (more: Record<string, THREE.IUniform>, defines: Record<string, string>): THREE.RawShaderMaterial =>
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: PANE_VERTEX,
        fragmentShader: PANE_FRAGMENT,
        defines,
        uniforms: { ...uniforms, ...more },
        depthTest: false,
        depthWrite: false,
      });
    this.paneMaterial = seenThrough({}, {});
    this.winter = new WinterPane(uniforms, snowLight, overheadLight);
    this.foggedMaterial = seenThrough(
      {
        uFog: { value: this.winter.fog.texture },
        uDroplets: { value: this.winter.droplets },
        uFogLight: { value: this.winter.fogLight },
        uFogged: { value: 0 },
        uCrystals: { value: this.winter.frost.texture },
        uFrost: { value: 0 },
        uFrostLight: { value: this.winter.frostLight },
      },
      { WINTER: '' },
    );
    this.leaves = new WindowLeaves(loose, paintings, uniforms);
    this.dropScene.add(this.winter.icicles.ice, this.leaves.film);
  }

  /** There is water, fog or snow on the pane, or its shaders still have to be compiled (first frame). */
  public get wet(): boolean {
    return this.supported && (!this.compiled || !this.water.isDry || this.winter.shown || !this.leaves.none);
  }

  /** Who makes the sounds heard at the window in winter. */
  public set sounds(sounds: PaneSounds) {
    this.winter.sounds = sounds;
  }

  /** Is there snow on the window at this point (CSS pixels), or this close beside it (mm on a phone)? */
  public readonly snowAt = (x: number, y: number, beside: number): boolean =>
    this.supported && this.winter.snowUnder(x * this.mmPerPx, y * this.mmPerPx, beside);

  /** Is there a wet leaf on the window at this point (CSS pixels)? */
  public readonly leafAt = (x: number, y: number): boolean => this.leaves.isAt(x * this.mmPerPx, y * this.mmPerPx);

  /** Another season: its leaves are not those on the window. */
  public dropLeaves(): void {
    this.leaves.clear();
  }

  /** One finger taps the window (CSS pixels): true if that broke off an icicle, and is not for the pond. */
  public tap(x: number, y: number): boolean {
    return this.supported && this.winter.tap(x * this.mmPerPx, y * this.mmPerPx);
  }

  public applyAtmosphere(atm: Readonly<AtmosphereState>): void {
    const { look, rain } = CFG;
    const water = atm.rainStrength;
    this.autumnRain = atm.autumnMix > 0.5 ? water : 0;
    this.weather.rainRate = water > 0.004 ? rain.rateMax * water ** rain.rateExponent : 0;
    this.weather.catchShare = rain.catchCalm + rain.catchWind * atm.windStrength;
    // Dry air, drizzle (strength 0.28), rain (0.62) and more.
    const { lerp, smoothstep } = THREE.MathUtils;
    const drizzle = lerp(CFG.drySec, CFG.drySecInDrizzle, smoothstep(water, 0.02, 0.16));
    this.weather.drySec = lerp(drizzle, CFG.drySecInRain, smoothstep(water, 0.3, 0.6));
    // Damp air at a fogged-up window.
    if (atm.winterMix > 0.5) this.weather.drySec = Math.max(this.weather.drySec, CFG.winter.fog.drySec);

    // Above the far bank the sky, at night the lit-up garden; toward the viewer it is dark.
    const { uLampColor, uLampLevel, uNight } = this.overheadLight;
    const uniforms = this.paneMaterial.uniforms;
    const sky = (uniforms.uSky.value as THREE.Color).setHex(atm.skyReflectColor);
    sky.multiplyScalar(look.sky * THREE.MathUtils.lerp(atm.skyLight, 0.5, uNight.value));
    sky.add(this.tmpColor.copy(uLampColor.value).multiplyScalar(uLampLevel.value * uNight.value * 0.4));
    (uniforms.uBank.value as THREE.Color).copy(sky).multiplyScalar(look.bank);
    this.winter.applyAtmosphere(atm);
  }

  /**
   * `windAt`: the wind of the garden (`PondFoliage.windAt()`), whose gusts also shake the boughs.
   * `hand`: fingers that may be wiping the glass.
   */
  public update(
    dt: number,
    bounds: PondBounds,
    atm: Readonly<AtmosphereState>,
    windAt: (x: number, z: number) => number,
    hand: WipingHand,
  ): void {
    if (this.supported) this.winter.update(dt, this.water, this.windX[(WIND_ROWS >> 1) * WIND_COLS + (WIND_COLS >> 1)]);
    hand.foggy = this.supported && this.winter.presence > 0.5;
    hand.wait(dt);
    this.water.fog = this.winter.shown ? this.winter.fog : null;
    if (!this.supported || (this.weather.rainRate === 0 && this.water.isDry && !this.winter.shown && this.leaves.none)) {
      hand.arrive();
      return;
    }
    this.blow(dt, bounds, atm, windAt);
    if (this.winter.shown) this.touch(hand, dt);
    const slides = hand.wiping || hand.drawing || hand.brushing;
    if (slides) this.wipe(hand);
    if (this.winter.shown) this.brush(hand, dt, slides);
    const { leaves, tips } = this;
    if (this.autumnRain > 0 || !leaves.none) {
      const middle = (WIND_ROWS >> 1) * WIND_COLS + (WIND_COLS >> 1);
      leaves.step(dt, this.autumnRain, this.windX[middle], this.windY[middle], this.water);
      if (slides) leaves.drag(dt, tips, this.fingertip(hand));
    }
    hand.arrive();
    this.water.step(dt, this.weather);
  }

  /** What fingers do to a cold window besides wiping it: breath, warmth, a print. */
  private touch(hand: WipingHand, dt: number): void {
    const { touch } = CFG.winter;
    if (hand.takePrint()) this.winter.print(hand, this.mmPerPx, this.water);
    if (!hand.onGlass) return;
    const radius = (hand.drawing ? touch.drawPx : CFG.wipe.fingerPx) * this.mmPerPx;
    for (const finger of hand.fingers) {
      if (finger.id < 0) continue;
      const x = finger.toX * this.mmPerPx;
      const y = finger.toY * this.mmPerPx;
      this.winter.fog.warm(x, y, radius, dt);
      if (hand.drawing && !finger.draws) {
        if (finger.time - dt < touch.holdSec) this.winter.sounds?.glassBreath(x / this.water.width);
        this.winter.fog.breathe(x, y, Math.min((finger.time - touch.holdSec) / touch.breathSpreads, 1), dt);
      }
    }
  }

  private wipe(hand: WipingHand): void {
    for (let k = 0; k < hand.fingers.length; k++) {
      const finger = hand.fingers[k];
      const tip = (this.tips[k] ??= { down: false, fromX: 0, fromY: 0, toX: 0, toY: 0, smear: 0, streakIn: 0, gathered: 0 });
      // While it only breathes on the glass it does not touch it yet.
      tip.down = finger.id >= 0 && (hand.wiping || hand.brushing || finger.draws);
      if (!tip.down) continue;
      tip.fromX = finger.fromX * this.mmPerPx;
      tip.fromY = finger.fromY * this.mmPerPx;
      tip.toX = finger.toX * this.mmPerPx;
      tip.toY = finger.toY * this.mmPerPx;
    }
    const { touch } = CFG.winter;
    this.water.wipe(this.tips, this.fingertip(hand), hand.drawing ? 1 : touch.oilWiped);
  }

  /** Radius (mm) of a finger that slides over the glass. */
  private fingertip(hand: WipingHand): number {
    const { touch, snow } = CFG.winter;
    return (hand.wiping ? CFG.wipe.fingerPx : hand.drawing ? touch.drawPx : snow.brush.fingerPx) * this.mmPerPx;
  }

  /** Whatever slides over the glass takes the snow on the frame along, and is heard. */
  private brush(hand: WipingHand, dt: number, slides: boolean): void {
    const { winter, tips } = this;
    if (!slides) for (const tip of tips) tip.down = false;
    const wind = this.windX[(WIND_ROWS >> 1) * WIND_COLS + (WIND_COLS >> 1)];
    const comesOff = winter.brush(dt, tips, this.fingertip(hand), wind);
    let fastest: Fingertip | null = null;
    let farthest = 0;
    for (const tip of tips) {
      const way = tip.down ? Math.hypot(tip.toX - tip.fromX, tip.toY - tip.fromY) : 0;
      if (way <= farthest) continue;
      farthest = way;
      fastest = tip;
    }
    if (!fastest || dt <= 0) return;
    const at = fastest.toX / this.water.width;
    const snow = Math.min(comesOff / 900, 1);
    if (snow > 0.02) winter.sounds?.snowBrush(at, farthest / dt, snow);
    // Snow under the finger mutes the glass.
    if (snow < 0.3) winter.sounds?.glassRub(at, farthest / dt, Math.max(winter.fog.amountAt(fastest.toX, fastest.toY), snow * 3));
  }

  /** Reads the wind over the part of the garden that is seen through each part of the pane. */
  private blow(
    dt: number,
    bounds: PondBounds,
    atm: Readonly<AtmosphereState>,
    windAt: (x: number, z: number) => number,
  ): void {
    const { metresPerSecond, limit, upDownShare, eddies, eddyPace } = CFG.wind;
    this.windTime += dt * eddyPace;
    for (let row = 0; row < WIND_ROWS; row++) {
      for (let col = 0; col < WIND_COLS; col++) {
        const u = (col / (WIND_COLS - 1)) * 2 - 1;
        const v = (row / (WIND_ROWS - 1)) * 2 - 1;
        const at = pondXZFromNorm(bounds, u, v, this.spotOnPond);
        const speed = windAt(at.x, at.z) * metresPerSecond;
        // It slides along the glass; what blows at it is thrown aside in puffs.
        const puff = eddies * wander(this.windTime + u * 0.35 - v * 0.5, 5);
        const i = row * WIND_COLS + col;
        const x = speed * (atm.windDirX + puff);
        const y = speed * upDownShare * (atm.windDirZ + eddies * wander(this.windTime * 1.3 + v * 0.4, 6));
        const slowed = 1 / Math.sqrt(1 + (x * x + y * y) / (limit * limit));
        this.windX[i] = x * slowed;
        this.windY[i] = y * slowed;
      }
    }
  }

  /** Size of the picture in device pixels (called by the composer). */
  public override setSize(width: number, height: number): void {
    if (!this.supported) return;
    const { look, shortSideMm, shortSideMaxMm, phonePx } = CFG;
    const pixelRatio = this.pixelRatio;
    const short = Math.min(width, height) / pixelRatio;
    const shortMm = Math.min(shortSideMm * Math.sqrt(Math.max(short / phonePx, 0.7)), shortSideMaxMm);
    const pixelsPerMm = (short * pixelRatio) / shortMm;
    const paneW = width / pixelsPerMm;
    const paneH = height / pixelsPerMm;
    this.mmPerPx = pixelRatio / pixelsPerMm;
    if (Math.abs(paneW - this.water.width) + Math.abs(paneH - this.water.height) > 0.5) {
      this.water.resize(paneW, paneH);
      this.leaves.resize(paneW, paneH);
    }
    const scale = Math.min(look.mapScale / pixelRatio, 1);
    const mapW = Math.max(2, Math.round(width * scale));
    const mapH = Math.max(2, Math.round(height * scale));
    this.dropTarget.setSize(mapW, mapH);
    this.viewTarget.setSize(Math.max(2, Math.round((look.viewHeight * width) / height)), look.viewHeight);

    this.winter.resize(paneW, paneH, 1 / pixelsPerMm, shortMm / shortSideMm);
    this.winter.snow.loose.setMapSize(mapW, mapH);

    const uniforms = this.paneMaterial.uniforms;
    (uniforms.uPane.value as THREE.Vector2).set(paneW, paneH);
    (uniforms.uTexel.value as THREE.Vector2).set(1 / mapW, 1 / mapH);
    (uniforms.uMapPerMm.value as THREE.Vector2).set(mapH / paneH, height / mapH);
    (this.viewMaterial.uniforms.uStep.value as THREE.Vector2).set(
      0.25 / this.viewTarget.width,
      0.25 / this.viewTarget.height,
    );
  }

  /** Device pixels per CSS pixel: set before the composer is resized. */
  public pixelRatio = 1;

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    const { winter } = this;
    const first = !this.compiled;
    this.compiled = true;
    this.writeDrops();
    winter.icicles.ice.visible = winter.shown || first;
    const leafy = first || !this.leaves.none;
    this.leaves.film.visible = leafy;
    if (leafy) this.leaves.write();
    if (winter.shown) winter.write();
    // Drops and clods add up from nothing, whatever colour the pond is cleared to.
    renderer.getClearColor(this.clearColor);
    const clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = true;
    renderer.setRenderTarget(this.dropTarget);
    renderer.render(this.dropScene, this.dropCamera);
    if (winter.shown || first) winter.snow.loose.draw(renderer);
    renderer.autoClear = autoClear;
    renderer.setClearColor(this.clearColor, clearAlpha);

    this.drawView(renderer, readBuffer);
    const pane = winter.shown ? this.foggedMaterial : this.paneMaterial;
    pane.uniforms.tDiffuse.value = readBuffer.texture;
    pane.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;
    if (first) this.compileOther(renderer, winter.shown ? this.paneMaterial : this.foggedMaterial);
    if (winter.shown) {
      // Snow and icicles belong to the picture that fog and drops show: the ice needs the small copy
      // without them, the pane the one with them.
      this.foggedMaterial.uniforms.uFogged.value = winter.presence;
      this.foggedMaterial.uniforms.uFrost.value = winter.frost.shown * winter.presence;
      renderer.autoClear = false;
      renderer.setRenderTarget(readBuffer);
      renderer.render(winter.outside, this.dropCamera);
      renderer.autoClear = autoClear;
      this.drawView(renderer, readBuffer);
    }

    this.fullScreen.material = pane;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fullScreen.render(renderer);
    if (winter.shown || first) {
      // What clings to the glass itself lies in front of the fog (the first time only its shader is compiled).
      renderer.autoClear = false;
      renderer.render(winter.onGlass, this.dropCamera);
      renderer.autoClear = autoClear;
      if (!winter.shown) winter.release();
    }
    if (leafy) {
      renderer.autoClear = false;
      renderer.render(this.leaves.scene, this.dropCamera);
      renderer.autoClear = autoClear;
    }
  }

  private drawView(renderer: THREE.WebGLRenderer, picture: THREE.WebGLRenderTarget): void {
    this.viewMaterial.uniforms.tDiffuse.value = picture.texture;
    this.fullScreen.material = this.viewMaterial;
    renderer.setRenderTarget(this.viewTarget);
    this.fullScreen.render(renderer);
  }

  /** Compiles what this season does not need, so that the first winter (or rain) comes without a hitch. */
  private compileOther(renderer: THREE.WebGLRenderer, pane: THREE.RawShaderMaterial): void {
    const nowhere = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    renderer.setRenderTarget(nowhere);
    this.fullScreen.material = pane;
    this.fullScreen.render(renderer);
    if (!this.winter.shown) {
      renderer.render(this.winter.outside, this.dropCamera);
      this.winter.release();
    }
    nowhere.dispose();
  }

  private writeDrops(): void {
    const w = this.water;
    const spot = this.spot.array as Float32Array;
    const shape = this.shape.array as Float32Array;
    const lean = this.lean.array as Float32Array;
    let n = 0;
    for (let i = 0; i < w.used; i++) {
      if (!w.isDrop(i)) continue;
      const tail = w.tail[i];
      const longer = Math.exp(w.stretch[i]);
      const spread = 1 + w.wobble[i];
      const half = w.halfWidth(i, w.shown[i]) * spread;
      spot[n * 4] = w.x[i];
      spot[n * 4 + 1] = w.y[i];
      spot[n * 4 + 2] = w.dirX[i];
      spot[n * 4 + 3] = w.dirY[i];
      shape[n * 4] = half * longer;
      shape[n * 4 + 1] = half * longer * (1 + tail);
      shape[n * 4 + 2] = half;
      shape[n * 4 + 3] = 1 / (spread * spread * spread);
      lean[n * 2] = w.leanX[i];
      lean[n * 2 + 1] = w.leanY[i];
      n++;
    }
    this.quad.instanceCount = n;
    send(this.perDrop, n);
    this.strip.instanceCount = w.rivulets.draw(this.trailPicture);
    send(this.perPiece, this.strip.instanceCount);
  }

  public override dispose(): void {
    this.dropTarget.dispose();
    this.viewTarget.dispose();
    this.quad.dispose();
    this.strip.dispose();
    this.dropMaterial.dispose();
    this.trailMaterial.dispose();
    this.viewMaterial.dispose();
    this.paneMaterial.dispose();
    this.foggedMaterial.dispose();
    this.winter.dispose();
    this.leaves.dispose();
    this.fullScreen.dispose();
  }
}

/** Sends the first `count` entries of each buffer to the GPU. */
function send(attributes: readonly THREE.InstancedBufferAttribute[], count: number): void {
  if (count === 0) return;
  for (const attribute of attributes) {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * attribute.itemSize);
    attribute.needsUpdate = true;
  }
}
