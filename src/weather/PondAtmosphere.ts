import * as THREE from 'three';
import { POND_CONFIG, WEATHER_OPTIONS } from '../config/pondConfig';
import type { AtmosphereState, MoodId, PondSeason, WeatherCondition } from '../types/pond';
import { hourCurve } from '../utils/hourCurve';
import { LAMP_DIRECTION } from '../utils/overheadLightGlsl';

interface TimePaletteKeyframe {
  /** Hour on the solar timeline (6 = sunrise, 18 = sunset). */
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
  readonly nightFactor: number;
}

const KEYFRAMES: readonly TimePaletteKeyframe[] = [
  {
    hour: 0.0,
    label: 'Midnight',
    jpLabel: '深夜',
    waterDeep: new THREE.Color(0x060a22),
    waterShallow: new THREE.Color(0x15224c),
    skyReflect: new THREE.Color(0x3a4a94),
    canopyReflect: new THREE.Color(0x35110f),
    sunColor: new THREE.Color(0xb4c4ff),
    ambientColor: new THREE.Color(0x4a5aa0),
    background: new THREE.Color(0x070b22),
    causticBase: 0.16,
    reflectionBase: 0.34,
    glitterBase: 0.34,
    exposureBase: 0.90,
    directLightBase: 0.30,
    ambientIntensity: 0.56,
    sunIntensity: 0.48,
    nightFactor: 1.0,
  },
  {
    hour: 4.5,
    label: 'Pre-Dawn',
    jpLabel: '暁',
    waterDeep: new THREE.Color(0x09122c),
    waterShallow: new THREE.Color(0x1a2d5c),
    skyReflect: new THREE.Color(0x6468a4),
    canopyReflect: new THREE.Color(0x2c1a20),
    sunColor: new THREE.Color(0xdcc2d8),
    ambientColor: new THREE.Color(0x6670a4),
    background: new THREE.Color(0x0a122c),
    causticBase: 0.18,
    reflectionBase: 0.35,
    glitterBase: 0.36,
    exposureBase: 0.92,
    directLightBase: 0.34,
    ambientIntensity: 0.60,
    sunIntensity: 0.56,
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
    nightFactor: 0.25,
  },
  {
    hour: 8.8,
    label: 'Morning',
    jpLabel: '朝陽',
    waterDeep: new THREE.Color(0x143931),
    waterShallow: new THREE.Color(0x2d6852),
    skyReflect: new THREE.Color(0xcceafa),
    canopyReflect: new THREE.Color(0x2a5a42),
    sunColor: new THREE.Color(0xfff5dc),
    ambientColor: new THREE.Color(0xcde6e4),
    background: new THREE.Color(0x10302a),
    causticBase: 0.62,
    reflectionBase: 0.36,
    glitterBase: 1.06,
    exposureBase: 1.05,
    directLightBase: 1.05,
    ambientIntensity: 0.94,
    sunIntensity: 1.38,
    nightFactor: 0.0,
  },
  {
    hour: 12.8,
    label: 'Midday',
    jpLabel: '正午',
    waterDeep: new THREE.Color(0x133b33),
    waterShallow: new THREE.Color(0x2f6f58),
    skyReflect: new THREE.Color(0xdbf3ff),
    canopyReflect: new THREE.Color(0x2b6246),
    sunColor: new THREE.Color(0xfff8e6),
    ambientColor: new THREE.Color(0xdaf1f0),
    background: new THREE.Color(0x10332d),
    causticBase: 0.74,
    reflectionBase: 0.34,
    glitterBase: 1.24,
    exposureBase: 1.08,
    directLightBase: 1.22,
    ambientIntensity: 1.02,
    sunIntensity: 1.54,
    nightFactor: 0.0,
  },
  {
    hour: 15.8,
    label: 'Afternoon',
    jpLabel: '午後',
    waterDeep: new THREE.Color(0x153a31),
    waterShallow: new THREE.Color(0x2f654e),
    skyReflect: new THREE.Color(0xdfeaf2),
    canopyReflect: new THREE.Color(0x34593d),
    sunColor: new THREE.Color(0xffecc4),
    ambientColor: new THREE.Color(0xd4e2d8),
    background: new THREE.Color(0x11312a),
    causticBase: 0.64,
    reflectionBase: 0.37,
    glitterBase: 1.12,
    exposureBase: 1.05,
    directLightBase: 1.08,
    ambientIntensity: 0.95,
    sunIntensity: 1.40,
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
    nightFactor: 0.22,
  },
  {
    // The blue hour: the garden's illumination has just been lit.
    hour: 18.5,
    label: 'Dusk',
    jpLabel: '夕闇',
    waterDeep: new THREE.Color(0x0e1c40),
    waterShallow: new THREE.Color(0x223a72),
    skyReflect: new THREE.Color(0x7c74b4),
    canopyReflect: new THREE.Color(0x4a211a),
    sunColor: new THREE.Color(0xffa878),
    ambientColor: new THREE.Color(0x8a86b8),
    background: new THREE.Color(0x0c1838),
    causticBase: 0.18,
    reflectionBase: 0.39,
    glitterBase: 0.8,
    exposureBase: 0.97,
    directLightBase: 0.6,
    ambientIntensity: 0.6,
    sunIntensity: 0.76,
    nightFactor: 0.54,
  },
  {
    hour: 19.3,
    label: 'Evening',
    jpLabel: '宵灯り',
    waterDeep: new THREE.Color(0x0a1330),
    waterShallow: new THREE.Color(0x1b2d64),
    skyReflect: new THREE.Color(0x6268b0),
    canopyReflect: new THREE.Color(0x421c18),
    sunColor: new THREE.Color(0xffbe74),
    ambientColor: new THREE.Color(0x6c74b0),
    background: new THREE.Color(0x0b1430),
    causticBase: 0.16,
    reflectionBase: 0.37,
    glitterBase: 0.62,
    exposureBase: 0.95,
    directLightBase: 0.48,
    ambientIntensity: 0.56,
    sunIntensity: 0.70,
    nightFactor: 0.74,
  },
  {
    hour: 21.2,
    label: 'Night',
    jpLabel: '夜',
    waterDeep: new THREE.Color(0x060a22),
    waterShallow: new THREE.Color(0x15224c),
    skyReflect: new THREE.Color(0x3a4a94),
    canopyReflect: new THREE.Color(0x35110f),
    sunColor: new THREE.Color(0xb4c4ff),
    ambientColor: new THREE.Color(0x4a5aa0),
    background: new THREE.Color(0x070b22),
    causticBase: 0.16,
    reflectionBase: 0.34,
    glitterBase: 0.36,
    exposureBase: 0.91,
    directLightBase: 0.32,
    ambientIntensity: 0.58,
    sunIntensity: 0.50,
    nightFactor: 0.98,
  },
  {
    hour: 24.0,
    label: 'Midnight',
    jpLabel: '深夜',
    waterDeep: new THREE.Color(0x060a22),
    waterShallow: new THREE.Color(0x15224c),
    skyReflect: new THREE.Color(0x3a4a94),
    canopyReflect: new THREE.Color(0x35110f),
    sunColor: new THREE.Color(0xb4c4ff),
    ambientColor: new THREE.Color(0x4a5aa0),
    background: new THREE.Color(0x070b22),
    causticBase: 0.16,
    reflectionBase: 0.34,
    glitterBase: 0.34,
    exposureBase: 0.90,
    directLightBase: 0.30,
    ambientIntensity: 0.56,
    sunIntensity: 0.48,
    nightFactor: 1.0,
  },
];

/**
 * What the garden and the sky lend the water in the cherry season instead, one entry for each of the
 * `KEYFRAMES`: fresh sage green by day, petal blush at dawn and sunset, indigo-plum at night.
 * `[canopyReflect, skyReflect, sunColor]`: a low sun is rosier than in autumn, or the pale blossoms
 * would turn orange in it. The water's own colours stay as they are.
 */
const SPRING: readonly (readonly [THREE.Color, THREE.Color, THREE.Color])[] = (
  [
    [0x1c1630, 0x3a4a94, 0xb4c4ff], // midnight
    [0x241e38, 0x7270a8, 0xdcc2d8],
    [0x3c5048, 0xf4c6be, 0xffd6be], // dawn
    [0x35684a, 0xcceafa, 0xfff5dc],
    [0x38704c, 0xdbf3ff, 0xfff8e6], // midday
    [0x3e6847, 0xe2ebf3, 0xffeccc],
    [0x5a4050, 0xf6bca4, 0xffc8a6], // sunset
    [0x35264a, 0x8a78b8, 0xffbea4],
    [0x2a2044, 0x666ab2, 0xffd2c0],
    [0x1c1630, 0x3a4a94, 0xb4c4ff], // night
    [0x1c1630, 0x3a4a94, 0xb4c4ff],
  ] as const
).map(([canopy, sky, sun]) => [new THREE.Color(canopy), new THREE.Color(sky), new THREE.Color(sun)] as const);

/**
 * The colours of a winter day, one entry for each of the `KEYFRAMES`: cold, clear water of slate
 * jade under a pale sky, apricot gold on the snow at sunrise, a rosy dusk, and nights of midnight
 * blue. Bare trees take the place of the green (and at night of the red) in the mirror image.
 */
const WINTER: readonly WinterPalette[] = (
  [
    // deep water, shallow, trees, sky, sun or moon, light all round, background
    [0x05091d, 0x111f46, 0x14141f, 0x35468c, 0xc2ceff, 0x4c5ea4, 0x050919], // midnight
    [0x081128, 0x182b56, 0x20222e, 0x666fa6, 0xe4c8c4, 0x6874a6, 0x081026],
    [0x0f2a38, 0x244d58, 0x3c4048, 0xf4ccb0, 0xffd8b4, 0xd8c2b4, 0x0d2430], // dawn
    [0x0b2a33, 0x1c4f57, 0x36474a, 0xcfe7f8, 0xfff2e0, 0xcde0ea, 0x0b2429],
    [0x0b2b33, 0x1a5056, 0x354a4c, 0xd4ecfc, 0xfff8ee, 0xd8ebf3, 0x0b2528], // midday
    [0x0c2a34, 0x1e4a54, 0x3a474a, 0xdbe7f1, 0xffefd8, 0xd3dfe6, 0x0c242a],
    [0x10283a, 0x27455a, 0x3a3a48, 0xeeb8a8, 0xffc8a4, 0xc8aeb2, 0x0d2030], // sunset
    [0x0b173a, 0x1d3266, 0x2c2632, 0x7c78b8, 0xffbca0, 0x868abc, 0x0a1432],
    [0x081029, 0x16285a, 0x201e2a, 0x5c68b0, 0xffd2a8, 0x6c78b4, 0x090f29],
    [0x05091d, 0x111f46, 0x14141f, 0x35468c, 0xc2ceff, 0x4c5ea4, 0x050919], // night
    [0x05091d, 0x111f46, 0x14141f, 0x35468c, 0xc2ceff, 0x4c5ea4, 0x050919],
  ] as const
).map(paletteOf);

/**
 * The colours of a late-November day in Kyoto, one entry for each of the `KEYFRAMES`, in the order of
 * `WINTER`: deep blue-teal water, against which red and gold stand out, russet instead of green trees
 * in its mirror, and a sun that stays low and honey-coloured all day. From dusk to dawn the garden's
 * own illumination takes over, in the colours of the `KEYFRAMES`.
 */
const AUTUMN: readonly WinterPalette[] = (
  [
    [0x060a22, 0x15224c, 0x35110f, 0x3a4a94, 0xb4c4ff, 0x4a5aa0, 0x070b22], // midnight
    [0x09122c, 0x1a2d5c, 0x2c1a20, 0x6468a4, 0xdcc2d8, 0x6670a4, 0x0a122c],
    [0x0d3242, 0x20606c, 0x4e3430, 0xf8c49c, 0xffc890, 0xdabda6, 0x0e2833], // dawn
    [0x0a3742, 0x1d666e, 0x5c3c22, 0xd2e6f4, 0xffe6ba, 0xdcdccc, 0x0d2b33],
    [0x093844, 0x1b6a72, 0x5f4224, 0xd8ecf8, 0xffecc6, 0xe2e0d0, 0x0c2c35], // midday
    [0x0b3542, 0x20626c, 0x65391f, 0xf2dfc4, 0xffd89c, 0xe2d2b6, 0x0d2a33],
    [0x0f2f44, 0x255768, 0x6b2f1a, 0xffb47c, 0xffa050, 0xdca684, 0x0e2433], // sunset
    [0x0e1c40, 0x223a72, 0x4a211a, 0x7c74b4, 0xffa878, 0x8a86b8, 0x0c1838],
    [0x0a1330, 0x1b2d64, 0x421c18, 0x6268b0, 0xffbe74, 0x6c74b0, 0x0b1430],
    [0x060a22, 0x15224c, 0x35110f, 0x3a4a94, 0xb4c4ff, 0x4a5aa0, 0x070b22], // night
    [0x060a22, 0x15224c, 0x35110f, 0x3a4a94, 0xb4c4ff, 0x4a5aa0, 0x070b22],
  ] as const
).map(paletteOf);

type WinterPalette = Readonly<
  Record<'deep' | 'shallow' | 'canopy' | 'sky' | 'sun' | 'ambient' | 'background', Readonly<THREE.Color>>
>;

/** Snow clouds are steel and silver, and paler than rain clouds: the snow below lights them. */
const SNOW_CLOUD: Readonly<THREE.Color> = new THREE.Color(0xc8d8e4);
const SNOW_CLOUD_BRIGHTNESS = brightness(SNOW_CLOUD);
/** What the water turns to under them. */
const SNOW_WATER_DEEP: Readonly<THREE.Color> = new THREE.Color(0x102a40);
const SNOW_WATER_SHALLOW: Readonly<THREE.Color> = new THREE.Color(0x284762);

function brightness(c: Readonly<THREE.Color>): number {
  return c.r * 0.299 + c.g * 0.587 + c.b * 0.114;
}

function paletteOf([deep, shallow, canopy, sky, sun, ambient, background]: readonly [
  number, number, number, number, number, number, number,
]): WinterPalette {
  return {
    deep: new THREE.Color(deep),
    shallow: new THREE.Color(shallow),
    canopy: new THREE.Color(canopy),
    sky: new THREE.Color(sky),
    sun: new THREE.Color(sun),
    ambient: new THREE.Color(ambient),
    background: new THREE.Color(background),
  };
}

/** Moves `out` to the colour a season's table has between two keyframes. */
function toward(
  table: readonly WinterPalette[],
  out: THREE.Color,
  part: keyof WinterPalette,
  from: number,
  t: number,
  mix: number,
): void {
  out.lerp(tmpTint.copy(table[from][part]).lerp(table[from + 1][part], t), mix);
}

interface WeatherModifier {
  readonly cloudCover: number;
  readonly cloudShadow: number;
  /** Daylight that gets through the clouds (1 clear sky .. 0 none). */
  readonly daylight: number;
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
    daylight: 1.0,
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
    daylight: 0.95,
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
    daylight: 0.7,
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
    daylight: 0.78,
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
    daylight: 0.96,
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
    daylight: 0.6,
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
    daylight: 0.48,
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
    daylight: 0.36,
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
    rainStrength: 0.86,
    mistStrength: 0.38,
    windStrength: 0.68,
    thunderStrength: 0.0,
    koiDepthBias: -0.16,
  },
  thunderstorm: {
    cloudCover: 1.0,
    cloudShadow: 0.16,
    daylight: 0.25,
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
  readonly season: PondSeason;
}

const { sunriseHour: SUNRISE, sunsetHour: SUNSET, windFromDeg } = POND_CONFIG.weather;
/** Where the wind blows to. */
const WIND_ANGLE = THREE.MathUtils.degToRad(windFromDeg + 180);
const WIND_DIR_X = Math.sin(WIND_ANGLE);
const WIND_DIR_Z = Math.cos(WIND_ANGLE);

export type TimeTransitionMode = 'preset' | 'scrub';

interface ContinuousWeatherState {
  cloudCover: number;
  cloudShadow: number;
  daylight: number;
  directMult: number;
  glitterMult: number;
  causticMult: number;
  reflectionMult: number;
  glareRoughness: number;
  exposureMult: number;
  skyDesat: number;
  skyTintR: number;
  skyTintG: number;
  skyTintB: number;
  skyTintWeight: number;
  waterDarken: number;
  rainStrength: number;
  mistStrength: number;
  windStrength: number;
  thunderStrength: number;
  koiDepthBias: number;
}

interface MutableAtmosphereState {
  id: MoodId;
  label: string;
  jpLabel: string;
  waterDeepColor: number;
  waterShallowColor: number;
  skyReflectColor: number;
  canopyReflectColor: number;
  sunColor: number;
  sunDirection: [number, number, number];
  causticStrength: number;
  reflectionStrength: number;
  glitterStrength: number;
  exposure: number;
  backgroundColor: number;
  timeHours: number;
  solarHour: number;
  weather: WeatherCondition;
  season: PondSeason;
  sakuraMix: number;
  winterMix: number;
  autumnMix: number;
  sunElevation: number;
  nightFactor: number;
  directLightStrength: number;
  glareRoughness: number;
  cloudCover: number;
  cloudShadowStrength: number;
  rainStrength: number;
  snowStrength: number;
  winterFogStrength: number;
  autumnHazeStrength: number;
  mistStrength: number;
  windStrength: number;
  windDirX: number;
  windDirZ: number;
  thunderStrength: number;
  darkness: number;
  skyLight: number;
  lampLevel: number;
  lampShare: number;
  lampWarmth: number;
  shadowDirection: [number, number, number];
  shadowOffset: [number, number];
  shadowStrength: number;
  ambientLightColor: number;
  ambientLightIntensity: number;
  sunLightIntensity: number;
  bloomStrength: number;
  koiDepthBias: number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(0.0001, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Haze and steam over the cold pond on a winter's day: thick from before dawn into the morning, gone
 * by noon, a breath of it at night. It hangs on under a closed sky, fills the pond in mist and is
 * torn off by strong wind.
 */
function winterFog(solarHour: number, w: Readonly<ContinuousWeatherState>): number {
  const cfg = POND_CONFIG.winter.fog;
  const overcast = cfg.overcast * smoothstep(0.42, 0.9, w.cloudCover);
  const mist = cfg.mist * smoothstep(0.38, 0.86, w.mistStrength);
  const torn = 1 - cfg.windTears * smoothstep(cfg.windFrom, 1, w.windStrength);
  return Math.max(hourCurve(cfg.hours, solarHour), overcast, mist) * torn;
}

/** Autumn mornings: the pond still holds the warmth of the summer. Not in rain, and torn off by wind. */
function autumnHaze(solarHour: number, w: Readonly<ContinuousWeatherState>): number {
  const { hours, mist } = POND_CONFIG.autumn.mist;
  const { windTears, windFrom } = POND_CONFIG.winter.fog;
  const torn = 1 - windTears * smoothstep(windFrom * 0.6, 0.8, w.windStrength);
  return Math.max(hourCurve(hours, solarHour), mist * smoothstep(0.38, 0.86, w.mistStrength)) * torn * (1 - smoothstep(0.02, 0.2, w.rainStrength));
}

function buildWeatherTarget(inputs: AtmosphereInputs, out: ContinuousWeatherState): void {
  const mod = WEATHER_MODIFIERS[inputs.weather];
  tmpTint.setHex(mod.skyTintHex);
  out.cloudCover = mod.cloudCover;
  out.cloudShadow = mod.cloudShadow;
  out.daylight = mod.daylight;
  out.directMult = mod.directMult;
  out.glitterMult = mod.glitterMult;
  out.causticMult = mod.causticMult;
  out.reflectionMult = mod.reflectionMult;
  out.glareRoughness = mod.glareRoughness;
  out.exposureMult = mod.exposureMult;
  out.skyDesat = mod.skyDesat;
  out.skyTintR = tmpTint.r;
  out.skyTintG = tmpTint.g;
  out.skyTintB = tmpTint.b;
  out.skyTintWeight = mod.skyTintWeight;
  out.waterDarken = mod.waterDarken;
  out.rainStrength = mod.rainStrength;
  out.mistStrength = mod.mistStrength;
  out.windStrength = mod.windStrength;
  out.thunderStrength = mod.thunderStrength;
  out.koiDepthBias = mod.koiDepthBias;
}

function evaluateInto(
  timeHoursRaw: number,
  weatherTag: WeatherCondition,
  season: PondSeason,
  sakuraMix: number,
  winterMix: number,
  w: Readonly<ContinuousWeatherState>,
  out: MutableAtmosphereState,
): AtmosphereState {
  const timeHours = ((timeHoursRaw % 24) + 24) % 24;

  // Clock time on the canonical timeline of the keyframes: sunrise at 6.0, sunset at 18.0.
  const canonicalHour = toSolarHour(timeHours);

  // Find bracketing keyframes.
  let from = 0;
  for (let i = 0; i < KEYFRAMES.length - 1; i++) {
    if (canonicalHour >= KEYFRAMES[i].hour && canonicalHour <= KEYFRAMES[i + 1].hour) {
      from = i;
      break;
    }
  }
  const a = KEYFRAMES[from];
  const b = KEYFRAMES[from + 1];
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
  const autumnMix = Math.max(0, 1 - sakuraMix - winterMix);
  if (autumnMix > 0) {
    toward(AUTUMN, tmpWaterDeep, 'deep', from, t, autumnMix);
    toward(AUTUMN, tmpWaterShallow, 'shallow', from, t, autumnMix);
    toward(AUTUMN, tmpCanopy, 'canopy', from, t, autumnMix);
    toward(AUTUMN, tmpSky, 'sky', from, t, autumnMix);
    toward(AUTUMN, tmpSun, 'sun', from, t, autumnMix);
    toward(AUTUMN, tmpAmbient, 'ambient', from, t, autumnMix);
    toward(AUTUMN, tmpBg, 'background', from, t, autumnMix);
  }
  if (sakuraMix > 0) {
    const [canopyA, skyA, sunA] = SPRING[from];
    const [canopyB, skyB, sunB] = SPRING[from + 1];
    tmpCanopy.lerp(tmpTint.copy(canopyA).lerp(canopyB, t), sakuraMix);
    tmpSky.lerp(tmpTint.copy(skyA).lerp(skyB, t), sakuraMix);
    tmpSun.lerp(tmpTint.copy(sunA).lerp(sunB, t), sakuraMix);
  }
  if (winterMix > 0) {
    toward(WINTER, tmpWaterDeep, 'deep', from, t, winterMix);
    toward(WINTER, tmpWaterShallow, 'shallow', from, t, winterMix);
    toward(WINTER, tmpCanopy, 'canopy', from, t, winterMix);
    toward(WINTER, tmpSky, 'sky', from, t, winterMix);
    toward(WINTER, tmpSun, 'sun', from, t, winterMix);
    toward(WINTER, tmpAmbient, 'ambient', from, t, winterMix);
    toward(WINTER, tmpBg, 'background', from, t, winterMix);
    const clouded = winterMix * smoothstep(0.45, 1, w.cloudCover) * (1 - THREE.MathUtils.lerp(a.nightFactor, b.nightFactor, t));
    tmpWaterDeep.lerp(SNOW_WATER_DEEP, clouded * 0.85);
    tmpWaterShallow.lerp(SNOW_WATER_SHALLOW, clouded * 0.85);
  }

  const nightFactor = THREE.MathUtils.lerp(a.nightFactor, b.nightFactor, t);

  // Blend sky & water colors with weather mood (darker storm tint at night stays cohesive).
  tmpTint.setRGB(w.skyTintR, w.skyTintG, w.skyTintB);
  if (winterMix > 0) {
    const pale = (brightness(tmpTint) / SNOW_CLOUD_BRIGHTNESS) ** 0.6;
    tmpTint.lerp(tmpGray.copy(SNOW_CLOUD).multiplyScalar(pale), winterMix);
  }
  if (nightFactor > 0.01) {
    tmpTint.multiplyScalar(THREE.MathUtils.lerp(1.0, 0.42, nightFactor));
    // Clouds and rain stay indigo at night, not grey.
    tmpTint.r *= THREE.MathUtils.lerp(1.0, 0.55, nightFactor);
    tmpTint.g *= THREE.MathUtils.lerp(1.0, 0.68, nightFactor);
  }
  if (w.skyDesat > 0) {
    const luma = tmpSky.r * 0.299 + tmpSky.g * 0.587 + tmpSky.b * 0.114;
    tmpGray.setRGB(luma, luma, luma);
    tmpSky.lerp(tmpGray, w.skyDesat);
  }
  tmpSky.lerp(tmpTint, w.skyTintWeight);

  // Under cloudy/rainy skies, direct sun tint softens toward cool sky color.
  tmpSun.lerp(tmpSky, THREE.MathUtils.clamp(w.cloudCover * 0.48, 0, 0.58));

  // Daylight itself fades with the weather, in the sky the water mirrors too. At night the clouds
  // make no difference to it.
  const skyLight = THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(POND_CONFIG.overheadLight.skyLightMin, 1, w.daylight),
    1,
    nightFactor,
  );
  tmpSky.multiplyScalar(skyLight);

  tmpWaterDeep.multiplyScalar(w.waterDarken);
  tmpWaterShallow.multiplyScalar(THREE.MathUtils.lerp(1.0, w.waterDarken, 0.85));
  tmpCanopy.multiplyScalar(THREE.MathUtils.lerp(1.0, w.waterDarken, 0.72));
  tmpBg.multiplyScalar(w.waterDarken);
  tmpAmbient.lerp(tmpTint, w.skyTintWeight * 0.55);

  // Compute C1-continuous 3D solar (day) <-> lunar (night) light direction with smooth twilight crossfade.
  const dayLen = Math.max(4, SUNSET - SUNRISE);
  const dayProgress = (timeHours - SUNRISE) / dayLen; // 0 at sunrise, 0.5 at solar noon, 1 at sunset
  const clampedP = THREE.MathUtils.clamp(dayProgress, 0, 1);
  const arc = clampedP * Math.PI;
  const solarElev = Math.sin(arc);
  let solarX = Math.cos(arc) * 0.68;
  let solarY = 0.44 + solarElev * 0.52;
  let solarZ = -0.44 + clampedP * 0.54;
  if (autumnMix > 0) {
    // Late in the year the sun stays low over the far bank: long shadows and light from the side.
    const low = POND_CONFIG.autumn.sun;
    solarX = THREE.MathUtils.lerp(solarX, Math.cos(arc) * low.across + low.aside, autumnMix);
    solarY = THREE.MathUtils.lerp(solarY, low.height[0] + solarElev * (low.height[1] - low.height[0]), autumnMix);
    solarZ = THREE.MathUtils.lerp(solarZ, THREE.MathUtils.lerp(low.behind[0], low.behind[1], clampedP), autumnMix);
  }

  const nightPhase = (canonicalHour / 24) * Math.PI * 2;
  const lunarElev = -0.35 - 0.45 * Math.cos(nightPhase);
  const lunarX = -0.34 + Math.sin(nightPhase) * 0.18;
  const lunarY = 0.72;
  const lunarZ = 0.48;

  // Smoothly crossfade between solar and lunar vectors across dawn & dusk twilight so shadows never jump.
  const dayWeight =
    smoothstep(-0.14, 0.05, dayProgress) * (1 - smoothstep(0.95, 1.14, dayProgress));
  const sunElevation = THREE.MathUtils.lerp(lunarElev, solarElev, dayWeight);
  let dirX = THREE.MathUtils.lerp(lunarX, solarX, dayWeight);
  let dirY = THREE.MathUtils.lerp(lunarY, solarY, dayWeight);
  let dirZ = THREE.MathUtils.lerp(lunarZ, solarZ, dayWeight);
  const dirLen = Math.hypot(dirX, dirY, dirZ) || 1;
  dirX /= dirLen;
  dirY /= dirLen;
  dirZ /= dirLen;

  // Dawn/early-morning dew adds a delicate touch of mist even on calm days.
  const dawnDew =
    canonicalHour >= 5.0 && canonicalHour <= 7.2
      ? Math.sin(((canonicalHour - 5.0) / 2.2) * Math.PI) * THREE.MathUtils.lerp(0.12, 0.17, winterMix)
      : 0;
  const mistStrength = THREE.MathUtils.clamp(
    Math.max(w.mistStrength, dawnDew * (1 - w.rainStrength)),
    0,
    1,
  );

  const directLightStrength =
    THREE.MathUtils.lerp(a.directLightBase, b.directLightBase, t) * w.directMult;

  // How dark it is, whether clouds or dusk take the daylight away. The overhead light answers in
  // step: faint under a pale grey sky, stronger in rain, stronger still in a storm, full at night.
  const lamp = POND_CONFIG.overheadLight;
  const darkness = 1 - (1 - nightFactor) * w.daylight;
  const lampLevel =
    Math.max(0, (darkness - lamp.darknessOff) / (1 - lamp.darknessOff)) ** lamp.darknessCurve;
  // The colours of the night illumination: all of them after sunset, a trace on dark days.
  const nightWarmth = smoothstep(lamp.nightColorFrom, lamp.nightColorFull, nightFactor);
  const dayWarmth =
    THREE.MathUtils.lerp(lamp.dayWarmth, lamp.winter.dayWarmth, winterMix) *
    smoothstep(lamp.dayWarmthFrom, lamp.dayWarmthFull, darkness);
  const lampWarmth = THREE.MathUtils.lerp(dayWarmth, 1, nightWarmth);
  // Without direct sun, shadows and shade are those of the overhead light, however strong it is.
  const directDaylight = (1 - nightFactor) * Math.min(1, w.directMult);
  const lampShare = 1 - smoothstep(lamp.daylightFull, lamp.daylightOff, directDaylight);
  // Sun shadows fade with cloud and dusk while the overhead light's own take over from them.
  const sunShadow =
    THREE.MathUtils.clamp(directLightStrength, 0.15, 1) *
    (1 - w.cloudCover * 0.55) *
    (1 - nightFactor * 0.65) *
    // A low sun leaves more of the sky's light in the shade.
    THREE.MathUtils.lerp(1, POND_CONFIG.autumn.sun.shade, autumnMix);
  const shadowStrength = THREE.MathUtils.lerp(sunShadow, lamp.shadowStrength, lampShare);
  const castX = THREE.MathUtils.lerp(dirX, LAMP_DIRECTION.x, lampShare);
  const castY = THREE.MathUtils.lerp(dirY, LAMP_DIRECTION.y, lampShare);
  const castZ = THREE.MathUtils.lerp(dirZ, LAMP_DIRECTION.z, lampShare);
  const castLen = Math.hypot(castX, castY, castZ) || 1;
  const causticStrength = THREE.MathUtils.lerp(a.causticBase, b.causticBase, t) * w.causticMult;
  const reflectionStrength = THREE.MathUtils.clamp(
    THREE.MathUtils.lerp(a.reflectionBase, b.reflectionBase, t) * w.reflectionMult,
    0.22,
    0.54,
  );
  const glitterStrength = THREE.MathUtils.lerp(a.glitterBase, b.glitterBase, t) * w.glitterMult;
  const exposure = THREE.MathUtils.clamp(
    THREE.MathUtils.lerp(a.exposureBase, b.exposureBase, t) * w.exposureMult,
    0.72,
    1.16,
  );
  const ambientLightIntensity =
    THREE.MathUtils.lerp(a.ambientIntensity, b.ambientIntensity, t) *
    THREE.MathUtils.lerp(1.0, 0.84, w.cloudCover * 0.5 + w.rainStrength * 0.35) *
    skyLight;
  const sunLightIntensity =
    THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, t) *
    THREE.MathUtils.lerp(1.0, w.directMult, 0.82);

  // Keep bloom crisp for sun glints by day and a soft glow round the lit koi by night.
  const bloomStrength = THREE.MathUtils.clamp(
    0.34 * glitterStrength + lampLevel * nightFactor * 0.2,
    0.10,
    0.56,
  );

  // Rougher glare at overcast/rain or very low sun angles; tight sparkling glare in clear sun.
  const glareRoughness = THREE.MathUtils.clamp(
    w.glareRoughness + (1 - Math.max(0, sunElevation)) * 0.022 * (1 - nightFactor),
    0.042,
    0.19,
  );

  // Map a MoodId tag for legacy compatibility.
  let moodId: MoodId = 'morning';
  if (nightFactor >= 0.45) {
    moodId = 'lantern';
  } else if (
    weatherTag === 'overcast' ||
    weatherTag === 'mist' ||
    w.rainStrength > 0.05
  ) {
    moodId = 'overcast';
  } else if (canonicalHour >= 16.2 && canonicalHour < 18.8) {
    moodId = 'autumn';
  }

  const weatherMeta = WEATHER_OPTIONS.find((opt) => opt.id === weatherTag);
  const periodLabel = getTimePeriodLabel(canonicalHour);

  out.id = moodId;
  out.label = `${periodLabel.label} · ${weatherMeta?.shortLabel ?? 'Clear'}`;
  out.jpLabel = `${periodLabel.jpLabel}・${weatherMeta?.jpLabel ?? '晴'}`;
  out.waterDeepColor = tmpWaterDeep.getHex();
  out.waterShallowColor = tmpWaterShallow.getHex();
  out.skyReflectColor = tmpSky.getHex();
  out.canopyReflectColor = tmpCanopy.getHex();
  out.sunColor = tmpSun.getHex();
  out.sunDirection[0] = dirX;
  out.sunDirection[1] = dirY;
  out.sunDirection[2] = dirZ;
  out.causticStrength = causticStrength;
  out.reflectionStrength = reflectionStrength;
  out.glitterStrength = glitterStrength;
  out.exposure = exposure;
  out.backgroundColor = tmpBg.getHex();
  out.timeHours = timeHours;
  out.solarHour = canonicalHour;
  out.weather = weatherTag;
  out.season = season;
  out.sakuraMix = sakuraMix;
  out.winterMix = winterMix;
  out.autumnMix = autumnMix;
  out.sunElevation = sunElevation;
  out.nightFactor = nightFactor;
  out.directLightStrength = directLightStrength;
  out.glareRoughness = glareRoughness;
  out.cloudCover = w.cloudCover;
  out.cloudShadowStrength = w.cloudShadow * (1 - nightFactor * 0.75);
  // What falls in winter is snow, and there is no lightning in it.
  out.rainStrength = w.rainStrength * (1 - winterMix);
  out.snowStrength = w.rainStrength * winterMix;
  out.winterFogStrength = winterMix > 0 ? winterMix * winterFog(canonicalHour, w) : 0;
  out.autumnHazeStrength = autumnMix > 0 ? autumnMix * autumnHaze(canonicalHour, w) : 0;
  out.mistStrength = mistStrength;
  out.windStrength = w.windStrength;
  out.windDirX = WIND_DIR_X;
  out.windDirZ = WIND_DIR_Z;
  out.thunderStrength = w.thunderStrength * (1 - winterMix);
  out.darkness = darkness;
  out.skyLight = skyLight;
  out.lampLevel = lampLevel;
  out.lampShare = lampShare;
  out.lampWarmth = lampWarmth;
  out.shadowDirection[0] = castX / castLen;
  out.shadowDirection[1] = castY / castLen;
  out.shadowDirection[2] = castZ / castLen;
  out.shadowOffset[0] = -castX / Math.max(castY, 0.25);
  out.shadowOffset[1] = -castZ / Math.max(castY, 0.25);
  out.shadowStrength = shadowStrength;
  out.ambientLightColor = tmpAmbient.getHex();
  out.ambientLightIntensity = ambientLightIntensity;
  out.sunLightIntensity = (sunLightIntensity) * THREE.MathUtils.lerp(1, POND_CONFIG.autumn.sun.strength, autumnMix * (1 - nightFactor));
  out.bloomStrength = bloomStrength;
  out.koiDepthBias = w.koiDepthBias;
  return out;
}

const tmpInstantWeather: ContinuousWeatherState = {
  cloudCover: 0,
  cloudShadow: 0,
  daylight: 1,
  directMult: 1,
  glitterMult: 1,
  causticMult: 1,
  reflectionMult: 1,
  glareRoughness: 0.05,
  exposureMult: 1,
  skyDesat: 0,
  skyTintR: 1,
  skyTintG: 1,
  skyTintB: 1,
  skyTintWeight: 0,
  waterDarken: 1,
  rainStrength: 0,
  mistStrength: 0,
  windStrength: 0.16,
  thunderStrength: 0,
  koiDepthBias: 0,
};

function createEmptyAtmosphere(): MutableAtmosphereState {
  return {
    id: 'morning',
    label: 'Morning · Clear',
    jpLabel: '朝・晴',
    waterDeepColor: 0x113d42,
    waterShallowColor: 0x266f6c,
    skyReflectColor: 0xcceafa,
    canopyReflectColor: 0x2a5a42,
    sunColor: 0xfff5dc,
    sunDirection: [0.3, 0.9, -0.2],
    causticStrength: 0.62,
    reflectionStrength: 0.36,
    glitterStrength: 1.06,
    exposure: 1.05,
    backgroundColor: 0x0f3338,
    timeHours: 9,
    solarHour: 9,
    weather: 'clear',
    season: 'autumn',
    sakuraMix: 0,
    winterMix: 0,
    autumnMix: 1,
    sunElevation: 0.7,
    nightFactor: 0,
    directLightStrength: 1,
    glareRoughness: 0.05,
    cloudCover: 0.08,
    cloudShadowStrength: 0.06,
    rainStrength: 0,
    snowStrength: 0,
    winterFogStrength: 0,
    autumnHazeStrength: 0,
    mistStrength: 0,
    windStrength: 0.16,
    windDirX: 0.707,
    windDirZ: 0.707,
    thunderStrength: 0,
    darkness: 0,
    skyLight: 1,
    lampLevel: 0,
    lampShare: 0,
    lampWarmth: 0,
    shadowDirection: [0.3, 0.9, -0.2],
    shadowOffset: [-0.33, 0.22],
    shadowStrength: 1,
    ambientLightColor: 0xcde6e4,
    ambientLightIntensity: 0.94,
    sunLightIntensity: 1.38,
    bloomStrength: 0.36,
    koiDepthBias: 0,
  };
}

/**
 * Evaluates a physically grounded, smoothly continuous `AtmosphereState` from any local time of day
 * (0..24 h), weather condition and season.
 *
 * - Daytime sun arcs East -> high Zenith -> West and crossfades smoothly into moonlight across
 *   twilight so glare direction and shadow offsets never jump.
 * - Weather conditions shape glare roughness, cloud shadows, sky tone, rain strength, mist veil,
 *   wind chop, and lightning energy.
 * - The overhead light (`POND_CONFIG.overheadLight`) dims up as daylight fails under heavy cloud, in
 *   mist and rain, at dusk and at night, and its soft shadows take over from the sun's.
 */
export function evaluateAtmosphere(inputs: AtmosphereInputs): AtmosphereState {
  buildWeatherTarget(inputs, tmpInstantWeather);
  return evaluateInto(
    inputs.timeHours,
    inputs.weather,
    inputs.season,
    inputs.season === 'sakura' ? 1 : 0,
    inputs.season === 'winter' ? 1 : 0,
    tmpInstantWeather,
    createEmptyAtmosphere(),
  );
}

interface DampedScalar {
  value: number;
  velocity: number;
}

function makeDamped(value: number): DampedScalar {
  return { value, velocity: 0 };
}

/** Analytical critically damped spring step (C1 continuous velocity, zero overshoot). */
function stepDamped(state: DampedScalar, target: number, smoothTime: number, dt: number): number {
  const safeTime = Math.max(0.001, smoothTime);
  const omega = 2 / safeTime;
  const x = omega * dt;
  const exp = Math.exp(-x);
  const delta = state.value - target;
  const temp = (state.velocity + omega * delta) * dt;
  state.velocity = (state.velocity - omega * temp) * exp;
  state.value = target + (delta + temp) * exp;
  if (Math.abs(state.value - target) < 1e-5 && Math.abs(state.velocity) < 1e-5) {
    state.value = target;
    state.velocity = 0;
  }
  return state.value;
}

/** Circular 24-hour critically damped spring following the shortest arc across midnight. */
function stepDampedHours(
  state: DampedScalar,
  targetHours: number,
  smoothTime: number,
  dt: number,
): number {
  const current = ((state.value % 24) + 24) % 24;
  const target = ((targetHours % 24) + 24) % 24;
  let signedDelta = ((target - current + 36) % 24) - 12;
  // Treat an exact 12-hour flip (e.g. Noon -> Midnight) as moving forward through golden sunset.
  if (Math.abs(signedDelta + 12) < 1e-4) signedDelta = 12;
  state.value = current;
  stepDamped(state, current + signedDelta, smoothTime, dt);
  state.value = ((state.value % 24) + 24) % 24;
  return state.value;
}

/**
 * Zero-allocation critically damped continuous transition engine for pond time & weather.
 *
 * - Switching time presets glides the solar hour along the shortest 24h arc (e.g. Midday -> Night
 *   breathes naturally through golden Sunset & the overhead light dimming up) with zero jerk
 *   and seamless mid-flight retargeting when clicking rapidly.
 * - Switching weather stages clouds/glare/sky slightly ahead of rainfall & mist so storms gather
 *   and clear organically across every synchronized subsystem (shaders, lights, shadows, audio).
 */
export class AtmosphereBlender {
  private readonly timeHours: DampedScalar;

  /** 0 autumn .. 1 cherry season. */
  private readonly sakuraMix: DampedScalar;
  /** 0 autumn or cherry season .. 1 winter. */
  private readonly winterMix: DampedScalar;

  private readonly cloudCover: DampedScalar;
  private readonly cloudShadow: DampedScalar;
  private readonly daylight: DampedScalar;
  private readonly directMult: DampedScalar;
  private readonly glitterMult: DampedScalar;
  private readonly causticMult: DampedScalar;
  private readonly reflectionMult: DampedScalar;
  private readonly glareRoughness: DampedScalar;
  private readonly exposureMult: DampedScalar;
  private readonly skyDesat: DampedScalar;
  private readonly skyTintR: DampedScalar;
  private readonly skyTintG: DampedScalar;
  private readonly skyTintB: DampedScalar;
  private readonly skyTintWeight: DampedScalar;
  private readonly waterDarken: DampedScalar;
  private readonly rainStrength: DampedScalar;
  private readonly mistStrength: DampedScalar;
  private readonly windStrength: DampedScalar;
  private readonly thunderStrength: DampedScalar;
  private readonly koiDepthBias: DampedScalar;

  private readonly targetWeather: ContinuousWeatherState = { ...tmpInstantWeather };
  private readonly currentWeather: ContinuousWeatherState = { ...tmpInstantWeather };
  private readonly output: MutableAtmosphereState = createEmptyAtmosphere();
  /** Every spring, for the at-rest check. */
  private readonly springs: DampedScalar[];
  private wasAtRest = false;
  private lastWeather: WeatherCondition | null = null;
  private changedLastStep = true;

  constructor(initialInputs: AtmosphereInputs) {
    buildWeatherTarget(initialInputs, this.targetWeather);
    Object.assign(this.currentWeather, this.targetWeather);

    this.timeHours = makeDamped(((initialInputs.timeHours % 24) + 24) % 24);
    this.sakuraMix = makeDamped(initialInputs.season === 'sakura' ? 1 : 0);
    this.winterMix = makeDamped(initialInputs.season === 'winter' ? 1 : 0);

    const w = this.currentWeather;
    this.cloudCover = makeDamped(w.cloudCover);
    this.cloudShadow = makeDamped(w.cloudShadow);
    this.daylight = makeDamped(w.daylight);
    this.directMult = makeDamped(w.directMult);
    this.glitterMult = makeDamped(w.glitterMult);
    this.causticMult = makeDamped(w.causticMult);
    this.reflectionMult = makeDamped(w.reflectionMult);
    this.glareRoughness = makeDamped(w.glareRoughness);
    this.exposureMult = makeDamped(w.exposureMult);
    this.skyDesat = makeDamped(w.skyDesat);
    this.skyTintR = makeDamped(w.skyTintR);
    this.skyTintG = makeDamped(w.skyTintG);
    this.skyTintB = makeDamped(w.skyTintB);
    this.skyTintWeight = makeDamped(w.skyTintWeight);
    this.waterDarken = makeDamped(w.waterDarken);
    this.rainStrength = makeDamped(w.rainStrength);
    this.mistStrength = makeDamped(w.mistStrength);
    this.windStrength = makeDamped(w.windStrength);
    this.thunderStrength = makeDamped(w.thunderStrength);
    this.koiDepthBias = makeDamped(w.koiDepthBias);
    this.springs = [
      this.timeHours, this.sakuraMix, this.winterMix,
      this.cloudCover, this.cloudShadow, this.daylight, this.directMult, this.glitterMult, this.causticMult,
      this.reflectionMult, this.glareRoughness, this.exposureMult, this.skyDesat,
      this.skyTintR, this.skyTintG, this.skyTintB, this.skyTintWeight, this.waterDarken,
      this.rainStrength, this.mistStrength, this.windStrength, this.thunderStrength,
      this.koiDepthBias,
    ];

    evaluateInto(
      this.timeHours.value,
      initialInputs.weather,
      initialInputs.season,
      this.sakuraMix.value,
      this.winterMix.value,
      this.currentWeather,
      this.output,
    );
  }

  public get current(): AtmosphereState {
    return this.output;
  }

  /**
   * False when the last `step()` returned exactly the same atmosphere as the step before
   * (every spring at rest on its target, same weather): callers can skip re-applying it.
   */
  public get changed(): boolean {
    return this.changedLastStep;
  }

  public step(
    dt: number,
    targetInputs: AtmosphereInputs,
    timeMode: TimeTransitionMode = 'preset',
  ): AtmosphereState {
    const tCfg = POND_CONFIG.weather.transition;
    const timeSmooth = timeMode === 'scrub' ? tCfg.timeScrubSmoothSec : tCfg.timePresetSmoothSec;
    const weatherSmooth = tCfg.weatherSmoothSec;
    const precipSmooth = tCfg.precipSmoothSec;

    buildWeatherTarget(targetInputs, this.targetWeather);
    const tgt = this.targetWeather;
    const cur = this.currentWeather;

    const curHour = stepDampedHours(this.timeHours, targetInputs.timeHours, timeSmooth, dt);

    const curSakura = stepDamped(
      this.sakuraMix,
      targetInputs.season === 'sakura' ? 1 : 0,
      tCfg.seasonSmoothSec,
      dt,
    );
    const curWinter = stepDamped(
      this.winterMix,
      targetInputs.season === 'winter' ? 1 : 0,
      tCfg.seasonSmoothSec,
      dt,
    );

    cur.cloudCover = stepDamped(this.cloudCover, tgt.cloudCover, weatherSmooth, dt);
    cur.cloudShadow = stepDamped(this.cloudShadow, tgt.cloudShadow, weatherSmooth, dt);
    cur.daylight = stepDamped(this.daylight, tgt.daylight, weatherSmooth, dt);
    cur.directMult = stepDamped(this.directMult, tgt.directMult, weatherSmooth, dt);
    cur.glitterMult = stepDamped(this.glitterMult, tgt.glitterMult, weatherSmooth, dt);
    cur.causticMult = stepDamped(this.causticMult, tgt.causticMult, weatherSmooth, dt);
    cur.reflectionMult = stepDamped(this.reflectionMult, tgt.reflectionMult, weatherSmooth, dt);
    cur.glareRoughness = stepDamped(this.glareRoughness, tgt.glareRoughness, weatherSmooth, dt);
    cur.exposureMult = stepDamped(this.exposureMult, tgt.exposureMult, weatherSmooth, dt);
    cur.skyDesat = stepDamped(this.skyDesat, tgt.skyDesat, weatherSmooth, dt);
    cur.skyTintR = stepDamped(this.skyTintR, tgt.skyTintR, weatherSmooth, dt);
    cur.skyTintG = stepDamped(this.skyTintG, tgt.skyTintG, weatherSmooth, dt);
    cur.skyTintB = stepDamped(this.skyTintB, tgt.skyTintB, weatherSmooth, dt);
    cur.skyTintWeight = stepDamped(this.skyTintWeight, tgt.skyTintWeight, weatherSmooth, dt);
    cur.waterDarken = stepDamped(this.waterDarken, tgt.waterDarken, weatherSmooth, dt);
    cur.windStrength = stepDamped(this.windStrength, tgt.windStrength, weatherSmooth, dt);
    cur.koiDepthBias = stepDamped(this.koiDepthBias, tgt.koiDepthBias, weatherSmooth, dt);

    // Rain, mist & thunder glide slightly more gently so sky & clouds lead precipitation naturally.
    cur.rainStrength = THREE.MathUtils.clamp(
      stepDamped(this.rainStrength, tgt.rainStrength, precipSmooth, dt),
      0,
      1,
    );
    cur.mistStrength = THREE.MathUtils.clamp(
      stepDamped(this.mistStrength, tgt.mistStrength, precipSmooth, dt),
      0,
      1,
    );
    cur.thunderStrength = THREE.MathUtils.clamp(
      stepDamped(this.thunderStrength, tgt.thunderStrength, precipSmooth, dt),
      0,
      1,
    );

    // Every spring snaps exactly onto its target (velocity 0) once it is within 1e-5, so two
    // consecutive at-rest steps with the same weather evaluate to an identical atmosphere.
    let atRest = true;
    for (let i = 0; i < this.springs.length; i++) {
      if (this.springs[i].velocity !== 0) {
        atRest = false;
        break;
      }
    }
    const sameWeather = targetInputs.weather === this.lastWeather;
    if (atRest && this.wasAtRest && sameWeather) {
      this.changedLastStep = false;
      return this.output;
    }
    this.wasAtRest = atRest;
    this.lastWeather = targetInputs.weather;
    this.changedLastStep = true;

    return evaluateInto(
      curHour,
      targetInputs.weather,
      targetInputs.season,
      curSakura,
      curWinter,
      cur,
      this.output,
    );
  }
}

/** Clock hours on the canonical 0..24 solar timeline (6.0 = sunrise, 12.0 = solar noon, 18.0 = sunset). */
function toSolarHour(hour: number): number {
  const daylight = SUNSET - SUNRISE;
  if (hour >= SUNRISE && hour <= SUNSET) return 6.0 + ((hour - SUNRISE) / daylight) * 12.0;
  const sinceSunset = hour > SUNSET ? hour - SUNSET : hour + (24 - SUNSET);
  return (18.0 + (sinceSunset / (24 - daylight)) * 12.0) % 24;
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
