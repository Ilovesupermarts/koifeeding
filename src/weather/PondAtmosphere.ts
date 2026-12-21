import * as THREE from 'three';
import { WEATHER_OPTIONS } from '../config/pondConfig';
import type { AtmosphereState, MoodId, WeatherCondition } from '../types/pond';

interface TimePaletteKeyframe {
  /** Normalized phase across the 24h day mapped via local sunrise/sunset. */
  readonly hour: number;
  readonly label: string;
  readonly jpLabel: string;
  readonly waterDeep: THREE.Color;
  readonly waterShallow: THREE.Color;
  readonly skyReflect: THREE.Color;
  readonly canopyReflect: THREE.Color;
  readonly sunColor: THREE.Color;
  readonly ambientColor: THREE.Color;
  readonly background: THREE.Color;
  readonly causticBase: number;
  readonly reflectionBase: number;
  readonly glitterBase: number;
  readonly exposureBase: number;
  readonly directLightBase: number;
  readonly ambientIntensity: number;
  readonly sunIntensity: number;
  readonly underwaterLight: number;
  readonly nightFactor: number;
}

const KEYFRAMES: readonly TimePaletteKeyframe[] = [
  {
    hour: 0.0,
    label: 'Midnight',
    jpLabel: '深夜',
    waterDeep: new THREE.Color(0x061521),
    waterShallow: new THREE.Color(0x0f2d3b),
    skyReflect: new THREE.Color(0x3a5b7a),
    canopyReflect: new THREE.Color(0x0e1f27),
    sunColor: new THREE.Color(0xbfd8f5), // Cool silver moonlight
    ambientColor: new THREE.Color(0x466b85),
    background: new THREE.Color(0x05111b),
    causticBase: 0.16,
    reflectionBase: 0.34,
    glitterBase: 0.34,
    exposureBase: 0.90,
    directLightBase: 0.30,
    ambientIntensity: 0.56,
    sunIntensity: 0.48,
    underwaterLight: 1.0,
    nightFactor: 1.0,
  },
  {
    hour: 4.5,
    label: 'Pre-Dawn',
    jpLabel: '暁',
    waterDeep: new THREE.Color(0x081a28),
    waterShallow: new THREE.Color(0x153545),
    skyReflect: new THREE.Color(0x5b6c8d),
    canopyReflect: new THREE.Color(0x132630),
    sunColor: new THREE.Color(0xdcc2d8),
    ambientColor: new THREE.Color(0x667896),
    background: new THREE.Color(0x071520),
    causticBase: 0.18,
    reflectionBase: 0.35,
    glitterBase: 0.36,
    exposureBase: 0.92,
    directLightBase: 0.34,
    ambientIntensity: 0.60,
    sunIntensity: 0.56,
    underwaterLight: 0.85,
    nightFactor: 0.85,
  },
  {
    hour: 6.0,
    label: 'Dawn',
    jpLabel: '黎明',
    waterDeep: new THREE.Color(0x12323d),
    waterShallow: new THREE.Color(0x275d60),
    skyReflect: new THREE.Color(0xf2c6ae),
    canopyReflect: new THREE.Color(0x304a42),
    sunColor: new THREE.Color(0xffcfa2),
    ambientColor: new THREE.Color(0xd5c0b8),
    background: new THREE.Color(0x0f2a33),
    causticBase: 0.42,
    reflectionBase: 0.40,
    glitterBase: 0.88,
    exposureBase: 1.00,
    directLightBase: 0.84,
    ambientIntensity: 0.78,
    sunIntensity: 1.08,
    underwaterLight: 0.30,
    nightFactor: 0.25,
  },
  {
    hour: 8.8,
    label: 'Morning',
    jpLabel: '朝陽',
    waterDeep: new THREE.Color(0x113d42),
    waterShallow: new THREE.Color(0x266f6c),
    skyReflect: new THREE.Color(0xcceafa),
    canopyReflect: new THREE.Color(0x2a5a42),
    sunColor: new THREE.Color(0xfff5dc),
    ambientColor: new THREE.Color(0xcde6e4),
    background: new THREE.Color(0x0f3338),
    causticBase: 0.62,
    reflectionBase: 0.36,
    glitterBase: 1.06,
    exposureBase: 1.05,
    directLightBase: 1.05,
    ambientIntensity: 0.94,
    sunIntensity: 1.38,
    underwaterLight: 0.0,
    nightFactor: 0.0,
  },
  {
    hour: 12.8,
    label: 'Midday',
    jpLabel: '正午',
    waterDeep: new THREE.Color(0x0f444c),
    waterShallow: new THREE.Color(0x267a78),
    skyReflect: new THREE.Color(0xdbf3ff),
    canopyReflect: new THREE.Color(0x2b6246),
    sunColor: new THREE.Color(0xfffdf2),
    ambientColor: new THREE.Color(0xdaf1f0),
    background: new THREE.Color(0x0d3a42),
    causticBase: 0.74,
    reflectionBase: 0.34,
    glitterBase: 1.24,
    exposureBase: 1.08,
    directLightBase: 1.22,
    ambientIntensity: 1.02,
    sunIntensity: 1.54,
    underwaterLight: 0.0,
    nightFactor: 0.0,
  },
  {
    hour: 15.8,
    label: 'Afternoon',
    jpLabel: '午後',
    waterDeep: new THREE.Color(0x123e42),
    waterShallow: new THREE.Color(0x286b64),
    skyReflect: new THREE.Color(0xdfeaf2),
    canopyReflect: new THREE.Color(0x34593d),
    sunColor: new THREE.Color(0xffecc4),
    ambientColor: new THREE.Color(0xd4e2d8),
    background: new THREE.Color(0x103438),
    causticBase: 0.64,
    reflectionBase: 0.37,
    glitterBase: 1.12,
    exposureBase: 1.05,
    directLightBase: 1.08,
    ambientIntensity: 0.95,
    sunIntensity: 1.40,
    underwaterLight: 0.0,
    nightFactor: 0.0,
  },
  {
    hour: 17.8,
    label: 'Sunset',
    jpLabel: '夕暮れ',
    waterDeep: new THREE.Color(0x14333b),
    waterShallow: new THREE.Color(0x2c5a55),
    skyReflect: new THREE.Color(0xf6be8e),
    canopyReflect: new THREE.Color(0x5b3724),
    sunColor: new THREE.Color(0xffb56b),
    ambientColor: new THREE.Color(0xd6b092),
    background: new THREE.Color(0x102830),
    causticBase: 0.52,
    reflectionBase: 0.42,
    glitterBase: 1.18,
    exposureBase: 1.02,
    directLightBase: 0.96,
    ambientIntensity: 0.78,
    sunIntensity: 1.22,
    underwaterLight: 0.34,
    nightFactor: 0.22,
  },
  {
    hour: 19.3,
    label: 'Evening',
    jpLabel: '宵灯り',
    waterDeep: new THREE.Color(0x0b2230),
    waterShallow: new THREE.Color(0x18414f),
    skyReflect: new THREE.Color(0x5a7798),
    canopyReflect: new THREE.Color(0x182d38),
    sunColor: new THREE.Color(0xffbe74),
    ambientColor: new THREE.Color(0x6c86a0),
    background: new THREE.Color(0x091b27),
    causticBase: 0.28,
    reflectionBase: 0.37,
    glitterBase: 0.62,
    exposureBase: 0.95,
    directLightBase: 0.48,
    ambientIntensity: 0.56,
    sunIntensity: 0.70,
    underwaterLight: 0.92,
    nightFactor: 0.74,
  },
  {
    hour: 21.2,
    label: 'Night',
    jpLabel: '夜',
    waterDeep: new THREE.Color(0x061622),
    waterShallow: new THREE.Color(0x102f3d),
    skyReflect: new THREE.Color(0x3d5e7e),
    canopyReflect: new THREE.Color(0x0f2029),
    sunColor: new THREE.Color(0xc2dbf7),
    ambientColor: new THREE.Color(0x496d88),
    background: new THREE.Color(0x05121c),
    causticBase: 0.16,
    reflectionBase: 0.34,
    glitterBase: 0.36,
    exposureBase: 0.91,
    directLightBase: 0.32,
    ambientIntensity: 0.58,
    sunIntensity: 0.50,
    underwaterLight: 1.02,
    nightFactor: 0.98,
  },
  {
    hour: 24.0,
    label: 'Midnight',
    jpLabel: '深夜',
    waterDeep: new THREE.Color(0x061521),
    waterShallow: new THREE.Color(0x0f2d3b),
    skyReflect: new THREE.Color(0x3a5b7a),
    canopyReflect: new THREE.Color(0x0e1f27),
    sunColor: new THREE.Color(0xbfd8f5), // Cool silver moonlight
    ambientColor: new THREE.Color(0x466b85),
    background: new THREE.Color(0x05111b),
    causticBase: 0.16,
    reflectionBase: 0.34,
    glitterBase: 0.34,
    exposureBase: 0.90,
    directLightBase: 0.30,
    ambientIntensity: 0.56,
    sunIntensity: 0.48,
    underwaterLight: 1.0,
    nightFactor: 1.0,
  },
];

interface WeatherModifier {
  readonly cloudCover: number;
  readonly cloudShadow: number;
  readonly directMult: number;
  readonly glitterMult: number;
  readonly causticMult: number;
  readonly reflectionMult: number;
  readonly glareRoughness: number;
  readonly exposureMult: number;
  readonly skyDesat: number;
  readonly skyTintHex: number;
  readonly skyTintWeight: number;
  readonly waterDarken: number;
  readonly rainStrength: number;
  readonly mistStrength: number;
  readonly windStrength: number;
  readonly thunderStrength: number;
  readonly koiDepthBias: number;
}

const WEATHER_MODIFIERS: Record<WeatherCondition, WeatherModifier> = {
  clear: {
    cloudCover: 0.08,
    cloudShadow: 0.06,
    directMult: 1.08,
    glitterMult: 1.12,
    causticMult: 1.08,
    reflectionMult: 1.0,
    glareRoughness: 0.048,
    exposureMult: 1.02,
    skyDesat: 0.0,
    skyTintHex: 0xffffff,
    skyTintWeight: 0.0,
    waterDarken: 1.0,
    rainStrength: 0.0,
    mistStrength: 0.0,
    windStrength: 0.16,
    thunderStrength: 0.0,
    koiDepthBias: 0.0,
  },
  partlyCloudy: {
    cloudCover: 0.42,
    cloudShadow: 0.62,
    directMult: 0.88,
    glitterMult: 0.84,
    causticMult: 0.86,
    reflectionMult: 1.02,
    glareRoughness: 0.068,
    exposureMult: 1.0,
    skyDesat: 0.12,
    skyTintHex: 0xdbe6ec,
    skyTintWeight: 0.14,
    waterDarken: 0.97,
    rainStrength: 0.0,
    mistStrength: 0.0,
    windStrength: 0.24,
    thunderStrength: 0.0,
    koiDepthBias: 0.0,
  },
  overcast: {
    cloudCover: 0.90,
    cloudShadow: 0.22,
    directMult: 0.34,
    glitterMult: 0.28,
    causticMult: 0.34,
    reflectionMult: 1.08,
    glareRoughness: 0.145,
    exposureMult: 0.96,
    skyDesat: 0.46,
    skyTintHex: 0xc2d0d6,
    skyTintWeight: 0.42,
    waterDarken: 0.90,
    rainStrength: 0.0,
    mistStrength: 0.06,
    windStrength: 0.26,
    thunderStrength: 0.0,
    koiDepthBias: -0.02,
  },
  mist: {
    cloudCover: 0.78,
    cloudShadow: 0.14,
    directMult: 0.30,
    glitterMult: 0.22,
    causticMult: 0.26,
    reflectionMult: 1.12,
    glareRoughness: 0.165,
    exposureMult: 0.97,
    skyDesat: 0.52,
    skyTintHex: 0xd6e6e8,
    skyTintWeight: 0.50,
    waterDarken: 0.94,
    rainStrength: 0.0,
    mistStrength: 0.86,
    windStrength: 0.14,
    thunderStrength: 0.0,
    koiDepthBias: 0.0,
  },
  windy: {
    cloudCover: 0.34,
    cloudShadow: 0.42,
    directMult: 0.94,
    glitterMult: 1.04,
    causticMult: 0.82,
    reflectionMult: 1.05,
    glareRoughness: 0.075,
    exposureMult: 1.0,
    skyDesat: 0.08,
    skyTintHex: 0xd2e6ef,
    skyTintWeight: 0.12,
    waterDarken: 0.96,
    rainStrength: 0.0,
    mistStrength: 0.0,
    windStrength: 0.86,
    thunderStrength: 0.0,
    koiDepthBias: -0.04,
  },
  drizzle: {
    cloudCover: 0.88,
    cloudShadow: 0.20,
    directMult: 0.28,
    glitterMult: 0.26,
    causticMult: 0.28,
    reflectionMult: 1.08,
    glareRoughness: 0.15,
    exposureMult: 0.94,
    skyDesat: 0.50,
    skyTintHex: 0xb6c8d0,
    skyTintWeight: 0.46,
    waterDarken: 0.87,
    rainStrength: 0.28,
    mistStrength: 0.20,
    windStrength: 0.30,
    thunderStrength: 0.0,
    koiDepthBias: -0.05,
  },
  rain: {
    cloudCover: 0.95,
    cloudShadow: 0.18,
    directMult: 0.22,
    glitterMult: 0.22,
    causticMult: 0.22,
    reflectionMult: 1.12,
    glareRoughness: 0.16,
    exposureMult: 0.90,
    skyDesat: 0.58,
    skyTintHex: 0x9db4c0,
    skyTintWeight: 0.54,
    waterDarken: 0.82,
    rainStrength: 0.62,
    mistStrength: 0.26,
    windStrength: 0.46,
    thunderStrength: 0.0,
    koiDepthBias: -0.10,
  },
  heavyRain: {
    cloudCover: 1.0,
    cloudShadow: 0.14,
    directMult: 0.16,
    glitterMult: 0.18,
    causticMult: 0.16,
    reflectionMult: 1.14,
    glareRoughness: 0.175,
    exposureMult: 0.85,
    skyDesat: 0.64,
    skyTintHex: 0x829ba8,
    skyTintWeight: 0.60,
    waterDarken: 0.76,
    rainStrength: 0.92,
    mistStrength: 0.38,
    windStrength: 0.68,
    thunderStrength: 0.0,
    koiDepthBias: -0.16,
  },
  thunderstorm: {
    cloudCover: 1.0,
    cloudShadow: 0.16,
    directMult: 0.14,
    glitterMult: 0.16,
    causticMult: 0.14,
    reflectionMult: 1.16,
    glareRoughness: 0.18,
    exposureMult: 0.80,
    skyDesat: 0.68,
    skyTintHex: 0x5c7284,
    skyTintWeight: 0.66,
    waterDarken: 0.68,
    rainStrength: 1.0,
    mistStrength: 0.34,
    windStrength: 0.92,
    thunderStrength: 1.0,
    koiDepthBias: -0.22,
  },
};

const tmpWaterDeep = new THREE.Color();
const tmpWaterShallow = new THREE.Color();
const tmpSky = new THREE.Color();
const tmpCanopy = new THREE.Color();
const tmpSun = new THREE.Color();
const tmpAmbient = new THREE.Color();
const tmpBg = new THREE.Color();
const tmpTint = new THREE.Color();
const tmpGray = new THREE.Color();

export interface AtmosphereInputs {
  /** Local decimal hours in [0, 24). */
  readonly timeHours: number;
  readonly weather: WeatherCondition;
  readonly sunriseHour?: number;
  readonly sunsetHour?: number;
  /** Optional live wind speed (km/h) to enrich breeze chop when in live mode. */
  readonly liveWindSpeedKmh?: number;
  /** Optional meteorological wind direction in degrees. */
  readonly windDirectionDeg?: number;
}

/**
 * Evaluates a physically grounded, smoothly continuous `AtmosphereState` from any local time of day
 * (0..24 h), local sunrise/sunset, and weather condition.
 *
 * - Daytime sun arcs East -> high Zenith -> West so water glare direction, shadow offsets, and
 *   specular sharpness shift naturally across the hours.
 * - Weather conditions shape glare roughness, cloud shadows, sky tone, rain strength, mist veil,
 *   wind chop, and lightning energy.
 * - Evening and night smoothly activate warm underwater pond illumination shining up from the bed.
 */
export function evaluateAtmosphere(inputs: AtmosphereInputs): AtmosphereState {
  const timeHours = ((inputs.timeHours % 24) + 24) % 24;
  const sunrise = THREE.MathUtils.clamp(inputs.sunriseHour ?? 6.25, 4.0, 8.5);
  const sunset = THREE.MathUtils.clamp(inputs.sunsetHour ?? 18.75, 15.5, 22.0);

  // Warp actual clock time slightly onto our canonical sunrise (6.0) / sunset (18.0) timeline
  // so dawn & golden-hour lighting align accurately with the user's real season & latitude!
  const canonicalHour = mapToCanonicalSolarHour(timeHours, sunrise, sunset);

  // Find bracketing keyframes.
  let a = KEYFRAMES[0];
  let b = KEYFRAMES[KEYFRAMES.length - 1];
  for (let i = 0; i < KEYFRAMES.length - 1; i++) {
    if (canonicalHour >= KEYFRAMES[i].hour && canonicalHour <= KEYFRAMES[i + 1].hour) {
      a = KEYFRAMES[i];
      b = KEYFRAMES[i + 1];
      break;
    }
  }
  const span = Math.max(0.0001, b.hour - a.hour);
  const rawT = THREE.MathUtils.clamp((canonicalHour - a.hour) / span, 0, 1);
  // Smoothstep easing prevents abrupt derivative kinks across dawn/dusk transitions.
  const t = rawT * rawT * (3 - 2 * rawT);

  tmpWaterDeep.copy(a.waterDeep).lerp(b.waterDeep, t);
  tmpWaterShallow.copy(a.waterShallow).lerp(b.waterShallow, t);
  tmpSky.copy(a.skyReflect).lerp(b.skyReflect, t);
  tmpCanopy.copy(a.canopyReflect).lerp(b.canopyReflect, t);
  tmpSun.copy(a.sunColor).lerp(b.sunColor, t);
  tmpAmbient.copy(a.ambientColor).lerp(b.ambientColor, t);
  tmpBg.copy(a.background).lerp(b.background, t);

  const nightFactor = THREE.MathUtils.lerp(a.nightFactor, b.nightFactor, t);
  const mod = WEATHER_MODIFIERS[inputs.weather];

  // Blend sky & water colors with weather mood (darker storm tint at night stays cohesive).
  tmpTint.setHex(mod.skyTintHex);
  if (nightFactor > 0.01) {
    tmpTint.multiplyScalar(THREE.MathUtils.lerp(1.0, 0.42, nightFactor));
  }
  if (mod.skyDesat > 0) {
    const luma = tmpSky.r * 0.299 + tmpSky.g * 0.587 + tmpSky.b * 0.114;
    tmpGray.setRGB(luma, luma, luma);
    tmpSky.lerp(tmpGray, mod.skyDesat);
  }
  tmpSky.lerp(tmpTint, mod.skyTintWeight);

  // Under cloudy/rainy skies, direct sun tint softens toward cool sky color.
  tmpSun.lerp(tmpSky, THREE.MathUtils.clamp(mod.cloudCover * 0.48, 0, 0.58));

  tmpWaterDeep.multiplyScalar(mod.waterDarken);
  tmpWaterShallow.multiplyScalar(THREE.MathUtils.lerp(1.0, mod.waterDarken, 0.85));
  tmpCanopy.multiplyScalar(THREE.MathUtils.lerp(1.0, mod.waterDarken, 0.72));
  tmpBg.multiplyScalar(mod.waterDarken);
  tmpAmbient.lerp(tmpTint, mod.skyTintWeight * 0.55);

  // Compute continuous 3D solar (day) / lunar (night) light direction.
  const dayLen = Math.max(4, sunset - sunrise);
  const dayProgress = (timeHours - sunrise) / dayLen; // 0 at sunrise, 0.5 at solar noon, 1 at sunset
  let sunElevation: number;
  let dirX: number;
  let dirY: number;
  let dirZ: number;

  if (dayProgress >= -0.06 && dayProgress <= 1.06) {
    const clampedP = THREE.MathUtils.clamp(dayProgress, 0, 1);
    const arc = clampedP * Math.PI;
    sunElevation = Math.sin(arc); // 0 at horizon -> 1 at solar noon
    // East (+X, -Z) -> high noon (near overhead, slightly south) -> West (-X, +Z)
    dirX = Math.cos(arc) * 0.68;
    dirY = 0.44 + sunElevation * 0.52;
    dirZ = -0.44 + clampedP * 0.54;
  } else {
    // Nighttime moonlight gently arcs across the sky from a calm high-oblique angle.
    const nightPhase = (canonicalHour / 24) * Math.PI * 2;
    sunElevation = -0.35 - 0.45 * Math.cos(nightPhase);
    dirX = -0.34 + Math.sin(nightPhase) * 0.18;
    dirY = 0.72;
    dirZ = 0.48;
  }
  const dirLen = Math.hypot(dirX, dirY, dirZ) || 1;
  dirX /= dirLen;
  dirY /= dirLen;
  dirZ /= dirLen;

  // Dawn/early-morning dew adds a delicate touch of mist even on calm days.
  const dawnDew =
    canonicalHour >= 5.0 && canonicalHour <= 7.2
      ? Math.sin(((canonicalHour - 5.0) / 2.2) * Math.PI) * 0.12
      : 0;
  const mistStrength = THREE.MathUtils.clamp(
    Math.max(mod.mistStrength, dawnDew * (1 - mod.rainStrength)),
    0,
    1,
  );

  // Wind combines weather condition baseline + live meteorological wind speed when provided.
  const liveWindNorm =
    typeof inputs.liveWindSpeedKmh === 'number'
      ? THREE.MathUtils.clamp(inputs.liveWindSpeedKmh / 34, 0, 1)
      : mod.windStrength;
  const windStrength = THREE.MathUtils.clamp(
    Math.max(mod.windStrength, liveWindNorm * 0.78),
    0.08,
    1.0,
  );
  const windRad = THREE.MathUtils.degToRad((inputs.windDirectionDeg ?? 225) + 180);
  const windDirX = Math.sin(windRad);
  const windDirZ = Math.cos(windRad);

  // Underwater illumination turns on automatically through sunset -> evening -> night,
  // and gains a little extra presence on very dark stormy evenings!
  const baseUnderwaterLight = THREE.MathUtils.lerp(a.underwaterLight, b.underwaterLight, t);
  const stormEveningBoost = mod.thunderStrength * 0.18 * (0.25 + 0.75 * nightFactor);
  const underwaterLightIntensity = THREE.MathUtils.clamp(
    baseUnderwaterLight + stormEveningBoost,
    0,
    1.22,
  );

  // Warm golden-amber lantern tone at dusk, shifting softly to rich warm ivory-gold in deep night.
  const underwaterLightColor = nightFactor > 0.78 ? 0xffc67c : 0xffb357;

  const directLightStrength =
    THREE.MathUtils.lerp(a.directLightBase, b.directLightBase, t) * mod.directMult;
  const causticStrength =
    THREE.MathUtils.lerp(a.causticBase, b.causticBase, t) * mod.causticMult;
  const reflectionStrength = THREE.MathUtils.clamp(
    THREE.MathUtils.lerp(a.reflectionBase, b.reflectionBase, t) * mod.reflectionMult,
    0.22,
    0.54,
  );
  const glitterStrength =
    THREE.MathUtils.lerp(a.glitterBase, b.glitterBase, t) * mod.glitterMult;
  const exposure = THREE.MathUtils.clamp(
    THREE.MathUtils.lerp(a.exposureBase, b.exposureBase, t) * mod.exposureMult,
    0.72,
    1.16,
  );
  const ambientLightIntensity =
    THREE.MathUtils.lerp(a.ambientIntensity, b.ambientIntensity, t) *
    THREE.MathUtils.lerp(1.0, 0.84, mod.cloudCover * 0.5 + mod.rainStrength * 0.35);
  const sunLightIntensity =
    THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, t) *
    THREE.MathUtils.lerp(1.0, mod.directMult, 0.82);

  // Keep bloom crisp for sun glints by day and soft warm underwater pond glow by night!
  const bloomStrength = THREE.MathUtils.clamp(
    0.34 * glitterStrength + underwaterLightIntensity * 0.24,
    0.10,
    0.56,
  );

  // Rougher glare at overcast/rain or very low sun angles; tight sparkling glare in clear sun.
  const glareRoughness = THREE.MathUtils.clamp(
    mod.glareRoughness + (1 - Math.max(0, sunElevation)) * 0.022 * (1 - nightFactor),
    0.042,
    0.19,
  );

  // Map a MoodId tag for legacy compatibility.
  let moodId: MoodId = 'morning';
  if (nightFactor >= 0.45) {
    moodId = 'lantern';
  } else if (inputs.weather === 'overcast' || inputs.weather === 'mist' || mod.rainStrength > 0) {
    moodId = 'overcast';
  } else if (canonicalHour >= 16.2 && canonicalHour < 18.8) {
    moodId = 'autumn';
  }

  const weatherMeta = WEATHER_OPTIONS.find((w) => w.id === inputs.weather);
  const periodLabel = getTimePeriodLabel(canonicalHour);

  return {
    id: moodId,
    label: `${periodLabel.label} · ${weatherMeta?.shortLabel ?? 'Clear'}`,
    jpLabel: `${periodLabel.jpLabel}・${weatherMeta?.jpLabel ?? '晴'}`,
    waterDeepColor: tmpWaterDeep.getHex(),
    waterShallowColor: tmpWaterShallow.getHex(),
    skyReflectColor: tmpSky.getHex(),
    canopyReflectColor: tmpCanopy.getHex(),
    sunColor: tmpSun.getHex(),
    sunDirection: [dirX, dirY, dirZ],
    causticStrength,
    reflectionStrength,
    glitterStrength,
    exposure,
    backgroundColor: tmpBg.getHex(),
    timeHours,
    weather: inputs.weather,
    sunElevation,
    nightFactor,
    directLightStrength,
    glareRoughness,
    cloudCover: mod.cloudCover,
    cloudShadowStrength: mod.cloudShadow * (1 - nightFactor * 0.75),
    rainStrength: mod.rainStrength,
    mistStrength,
    windStrength,
    windDirX,
    windDirZ,
    thunderStrength: mod.thunderStrength,
    underwaterLightIntensity,
    underwaterLightColor,
    ambientLightColor: tmpAmbient.getHex(),
    ambientLightIntensity,
    sunLightIntensity,
    bloomStrength,
    koiDepthBias: mod.koiDepthBias,
  };
}

/**
 * Maps real clock hours against local sunrise/sunset onto our canonical 0..24 solar timeline
 * (where 6.0 = sunrise, 12.0 = solar noon, 18.0 = sunset).
 */
function mapToCanonicalSolarHour(hour: number, sunrise: number, sunset: number): number {
  if (hour >= sunrise && hour <= sunset) {
    const dayT = (hour - sunrise) / Math.max(0.5, sunset - sunrise);
    return 6.0 + dayT * 12.0;
  }
  const nightDuration = 24 - (sunset - sunrise);
  const sinceSunset = hour > sunset ? hour - sunset : hour + (24 - sunset);
  const nightT = sinceSunset / Math.max(0.5, nightDuration);
  return (18.0 + nightT * 12.0) % 24;
}

export function getTimePeriodLabel(hours: number): { label: string; jpLabel: string } {
  const h = ((hours % 24) + 24) % 24;
  if (h >= 5.0 && h < 7.0) return { label: 'Dawn', jpLabel: '黎明' };
  if (h >= 7.0 && h < 11.25) return { label: 'Morning', jpLabel: '朝' };
  if (h >= 11.25 && h < 14.75) return { label: 'Midday', jpLabel: '正午' };
  if (h >= 14.75 && h < 17.0) return { label: 'Afternoon', jpLabel: '午後' };
  if (h >= 17.0 && h < 18.75) return { label: 'Sunset', jpLabel: '夕暮れ' };
  if (h >= 18.75 && h < 21.0) return { label: 'Evening', jpLabel: '宵' };
  return { label: 'Night', jpLabel: '夜' };
}

/** Helper mapping legacy MoodId presets onto representative (timeHours, weather) pairs. */
export function moodIdToEnvironment(moodId: MoodId): {
  timeHours: number;
  weather: WeatherCondition;
} {
  switch (moodId) {
    case 'morning':
      return { timeHours: 9.0, weather: 'clear' };
    case 'overcast':
      return { timeHours: 10.5, weather: 'mist' };
    case 'autumn':
      return { timeHours: 17.4, weather: 'partlyCloudy' };
    case 'lantern':
      return { timeHours: 20.0, weather: 'clear' };
  }
}
