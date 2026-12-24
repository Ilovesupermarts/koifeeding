import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset } from '../types/pond';
import { OVERHEAD_LIGHT_GLSL, glslFloat as f, type OverheadLightUniforms } from '../utils/overheadLightGlsl';
import { createPaintedTexture } from '../utils/paintedTexture';
import { createLitFoliageTexture } from './litFoliageTexture';

const OL = POND_CONFIG.overheadLight;
const LF = OL.mirroredFoliage;
const GL = OL.glare;
const WG = POND_CONFIG.waterGlare;

const WATER_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec4 vClipPos;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vClipPos = projectionMatrix * viewMatrix * worldPosition;
    gl_Position = vClipPos;
  }
`;

const WATER_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform sampler2D uUnderwaterMap;
  uniform sampler2D uRippleMap;
  #if RIPPLE_DERIV
  // Grid-resolution (height, Scharr gx, Scharr gy, curvature) from RippleSimulation.
  uniform sampler2D uRippleDeriv;
  #endif
  uniform sampler2D uEnvReflectMap;
  uniform sampler2D uLitFoliage;
  uniform sampler2D uNoiseTex;
  uniform vec2 uRippleTexel;
  uniform float uRippleEncoded;
  uniform float uTime;
  uniform float uRefractionStrength;
  uniform float uRippleNormalStrength;
  uniform float uRingGlare;
  uniform vec2 uRefractAspect;
  uniform float uDispersionBase;
  uniform float uDispersionRipple;
  uniform float uReflectionStrength;
  uniform float uGlitterStrength;
  uniform float uDirectLightStrength;
  uniform float uGlareRoughness;
  uniform float uCloudCover;
  uniform float uCloudShadowStrength;
  uniform float uWindStrength;
  uniform vec2 uWindDir;
  uniform vec2 uEnvOffset;
  uniform vec2 uCloudOffset;
  uniform vec2 uWaveAdvect;
  uniform float uWavePhase;
  // Lookups of the noise texture per world unit for the light's glare: its swells, its patches.
  uniform vec2 uGlareScale;
  uniform float uLightningFlash;
  ${OVERHEAD_LIGHT_GLSL}
  uniform vec3 uSkyReflectColor;
  uniform vec3 uCanopyReflectColor;
  uniform vec3 uWaterShallowColor;
  uniform vec3 uWaterDeepColor;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;

  varying vec2 vUv;
  varying vec4 vClipPos;
  varying vec3 vWorldPos;

  const float PI = 3.14159265359;

  float sampleRipple(vec2 uv) {
    float raw = texture2D(uRippleMap, clamp(uv, 0.002, 0.998)).r;
    return mix(raw, (raw - 0.5) * 2.0, uRippleEncoded);
  }

  // Soft large-scale drifting overhead cloud patches (0 = cloud shadow, 1 = sunlit opening).
  // Samples C2-smooth seamless periodic uNoiseTex with integer (-1, -2) uCloudOffset multipliers
  // so modulo-1 wrapping and weather transitions are completely seam-free on all mobile GPUs.
  float cloudLightMask(vec2 p) {
    vec2 q1 = p * 0.022 - uCloudOffset;
    vec2 q2 = p * 0.044 - uCloudOffset * 2.0 + vec2(0.31, -0.17);
    vec4 c1 = texture2D(uNoiseTex, q1);
    vec4 c2 = texture2D(uNoiseTex, q2);
    float cloud = c1.r * 0.48 + c1.a * 0.24 + c2.g * 0.20 + c2.b * 0.08;
    float openSky = smoothstep(0.32, 0.74, cloud);
    return mix(1.0, 0.36 + 0.64 * openSky, uCloudShadowStrength);
  }

  // Mesoscale organic Gerstner-like pond breeze swells (scaled & smoothly advected by live wind).
  vec2 mesoBreezeGrad(vec2 p, float phase) {
    float windAmp = 0.78 + uWindStrength * 1.45;
    vec2 adv = p - uWaveAdvect * 0.85;
    vec2 warp = vec2(
      sin(adv.y * 0.62 + phase * 0.28),
      cos(adv.x * 0.56 - phase * 0.24)
    ) * 0.34;
    vec2 q = adv + warp;

    vec2 g = vec2(0.0);
    float w1 = dot(q, vec2(1.55, 1.05)) + phase * 0.72;
    float w2 = dot(q, vec2(-1.28, 2.05)) - phase * 0.58;
    float w3 = dot(q, vec2(2.85, -1.75)) + phase * 0.96;
    float w4 = dot(q, vec2(-2.40, -2.55)) + phase * 0.82;
    float w5 = dot(q, vec2(4.10, 2.20)) - phase * 1.18;
    float w6 = dot(q, vec2(-3.75, 3.30)) + phase * 1.05;

    // Subtle trochoidal crest sharpening + directional wind wave train.
    g += vec2(1.55, 1.05) * (cos(w1) + 0.20 * cos(2.0 * w1)) * 0.0062;
    g += vec2(-1.28, 2.05) * (cos(w2) + 0.18 * cos(2.0 * w2)) * 0.0052;
    g += vec2(2.85, -1.75) * cos(w3) * 0.0038;
    g += vec2(-2.40, -2.55) * cos(w4) * 0.0031;
    g += vec2(4.10, 2.20) * cos(w5) * 0.0022;
    g += vec2(-3.75, 3.30) * cos(w6) * 0.0019;

    // Directional wind gusts add coherent cross-pond swells when breezy/stormy.
    float wWind = dot(p - uWaveAdvect * 1.6, uWindDir * 3.4) - phase * 1.9;
    g += uWindDir * (cos(wWind) + 0.25 * cos(2.0 * wWind)) * (0.011 * uWindStrength);

    return g * windAmp;
  }

  // Fine continuous capillary wavelets (multi-directional interference creates organic liquid glints).
  vec2 capillaryGrad(vec2 p, float phase) {
    float capAmp = 0.80 + uWindStrength * 1.55;
    vec2 adv = p - uWaveAdvect * 1.25;
    vec2 warp = vec2(
      sin(adv.x * 1.9 - adv.y * 1.4 + phase * 0.55),
      cos(adv.x * 1.5 + adv.y * 2.1 - phase * 0.48)
    ) * 0.16;
    vec2 q = adv + warp;

    vec2 g = vec2(0.0);
    float c1 = dot(q, vec2(6.8, 4.9)) + phase * 1.65;
    float c2 = dot(q, vec2(-5.7, 7.8)) - phase * 1.42;
    float c3 = dot(q, vec2(10.6, -8.1)) + phase * 2.05;
    float c4 = dot(q, vec2(-9.4, -10.8)) - phase * 1.84;
    float c5 = dot(q, vec2(15.2, 11.4)) + phase * 2.45;
    float c6 = dot(q, vec2(-14.1, 13.6)) - phase * 2.22;

    g += vec2(6.8, 4.9) * cos(c1) * 0.0036;
    g += vec2(-5.7, 7.8) * cos(c2) * 0.0032;
    g += vec2(10.6, -8.1) * cos(c3) * 0.0023;
    g += vec2(-9.4, -10.8) * cos(c4) * 0.0020;
    g += vec2(15.2, 11.4) * cos(c5) * 0.0014;
    g += vec2(-14.1, 13.6) * cos(c6) * 0.0012;
    return g * capAmp;
  }

  // Physically-based GGX / Trowbridge-Reitz normal distribution function.
  float ggxDistribution(float ndoth, float roughness) {
    float a = roughness * roughness;
    float a2 = a * a;
    float denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    return a2 / max(PI * denom * denom, 0.0001);
  }

  // The lit-up maples round the pond, mirrored in the dark water: each pixel looks up along its
  // mirrored line of sight to where that meets the foliage, so ripples and swells break the picture
  // up. Thick over the banks, a few sprays reaching out over the middle.
  vec3 mirroredFoliage(vec2 screenUv, vec2 slope, vec3 viewDir) {
    vec3 up = reflect(-viewDir, normalize(vec3(slope.x, 1.0, slope.y)));
    vec2 at = vWorldPos.xz + up.xz / max(up.y, 0.3) * ${f(LF.height)};
    vec2 e = 1.0 - pow(abs(screenUv * 2.0 - 1.0), vec2(2.0));
    float bank = 1.0 - max(e.x, 0.0) * max(e.y, 0.0);
    float sprays = texture2D(uNoiseTex, at * 0.045 + 0.17).r;
    float cover = smoothstep(0.42, 0.95, bank * 0.3 + (sprays - 0.5) * 1.3 + ${f(LF.cover)});
    return texture2D(uLitFoliage, at * ${f(1 / LF.tile)}, ${f(LF.blur)}).rgb * cover;
  }

  void main() {
    // Divided per pixel: w varies across the tilted plane, so a per-vertex divide would misplace
    // the refracted underwater image.
    vec2 screenUv = vClipPos.xy / vClipPos.w * 0.5 + 0.5;

    // 1. Sample 3x3 Scharr gradient from the isotropic GPU wave solver (square texels in world space).
    //    Gradients are the world-space normal tilt (-dh/dx, -dh/dz). Ripple UV v grows toward -Z
    //    (v = 0.5 - z / span), so -dh/dz = +dh/dv: the "up" (+v) samples come first in gy.
  #if RIPPLE_DERIV
    // Precomputed once per frame at grid resolution (one fetch instead of nine per pixel).
    // Bilinear sampling of the stencils equals the stencils on bilinear heights.
    vec4 rippleD = texture2D(uRippleDeriv, clamp(vUv, 0.002, 0.998));
    float hC = rippleD.r;
    float gx = rippleD.g;
    float gy = rippleD.b;
    float waveCurv = rippleD.a;
  #else
    vec2 tx = vec2(uRippleTexel.x, 0.0);
    vec2 ty = vec2(0.0, uRippleTexel.y);

    float hC  = sampleRipple(vUv);
    float hL  = sampleRipple(vUv - tx);
    float hR  = sampleRipple(vUv + tx);
    float hD  = sampleRipple(vUv - ty);
    float hU  = sampleRipple(vUv + ty);
    float hTL = sampleRipple(vUv - tx + ty);
    float hTR = sampleRipple(vUv + tx + ty);
    float hBL = sampleRipple(vUv - tx - ty);
    float hBR = sampleRipple(vUv + tx - ty);

    // Rotationally invariant Scharr filter yields smooth circular concentric highlights.
    // Gradients are the world-space normal tilt (-dh/dx, -dh/dz). Ripple UV v grows toward -Z
    // (v = 0.5 - z / span), so -dh/dz = +dh/dv: the "up" (+v) samples come first in gy.
    float gx = (3.0 * hTL + 10.0 * hL + 3.0 * hBL) - (3.0 * hTR + 10.0 * hR + 3.0 * hBR);
    float gy = (3.0 * hTL + 10.0 * hU + 3.0 * hTR) - (3.0 * hBL + 10.0 * hD + 3.0 * hBR);
    float waveCurv = (0.20 * (hL + hR + hD + hU) + 0.05 * (hTL + hTR + hBL + hBR)) - hC;
  #endif

    vec2 rippleGrad = clamp(vec2(gx, gy) * uRippleNormalStrength, vec2(-0.6), vec2(0.6));
    vec2 mesoGrad = mesoBreezeGrad(vWorldPos.xz, uWavePhase);
    vec2 capGrad = capillaryGrad(vWorldPos.xz, uWavePhase);

    vec2 macroGrad = rippleGrad + mesoGrad;
    vec2 microGrad = macroGrad + capGrad;
    // Ultra-fine glint normal amplifies capillary wavelet slope slightly for sharp liquid sparkles.
    vec2 glintGrad = rippleGrad * 1.15 + mesoGrad * 1.65 + capGrad * 2.15;

    vec3 macroNormal = normalize(vec3(macroGrad.x, 1.0, macroGrad.y));
    vec3 microNormal = normalize(vec3(microGrad.x, 1.0, microGrad.y));
    vec3 glintNormal = normalize(vec3(glintGrad.x, 1.0, glintGrad.y));

    float rippleSlope = length(rippleGrad);
    float totalSlope = length(macroGrad);

    // 2. Chromatic-dispersion optical refraction of the linear HDR underwater pond pass.
    //    A view ray entering a tilted surface bends against the normal's tilt, so the floor is
    //    sampled at -normal.xz in world space. Screen up is world -Z, hence (-n.x, +n.z) on screen.
    //    uRefractAspect keeps the shift the same world length on both screen axes (round rings).
    vec2 baseRefract = vec2(-macroNormal.x, macroNormal.z) * uRefractAspect * uRefractionStrength;
    float dispersion = uDispersionBase + smoothstep(0.03, 0.42, rippleSlope) * uDispersionRipple;
    vec2 uvR = clamp(screenUv + baseRefract * (1.0 + dispersion), 0.001, 0.999);
    vec2 uvG = clamp(screenUv + baseRefract, 0.001, 0.999);
    vec2 uvB = clamp(screenUv + baseRefract * (1.0 - dispersion), 0.001, 0.999);

    vec3 underwater = vec3(
      texture2D(uUnderwaterMap, uvR).r,
      texture2D(uUnderwaterMap, uvG).g,
      texture2D(uUnderwaterMap, uvB).b
    );

    // Physical optical wave-crest focusing & lensing modulation.
    float lensing = 1.0 + clamp(waveCurv * 1.6, -0.08, 0.12);
    underwater *= lensing;

    // 3. True 3D perspective Fresnel mirror reflection of sunlit/moonlit/cloudy sky & garden canopy.
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 sunDir = normalize(uSunDir);
    vec3 reflectDir = reflect(-viewDir, microNormal);

    float ndotv = clamp(dot(microNormal, viewDir), 0.0, 1.0);
    // Physical water Schlick Fresnel (IOR = 1.333 -> F0 = 0.0204).
    float fresnel = 0.0204 + 0.9796 * pow(1.0 - ndotv, 5.0);

    // Sample the 100% seamlessly tileable sky/cloud dome using hardware RepeatWrapping (never fract()
    // in shader, which breaks mipmap derivatives and creates a 1px seam line on wrap boundaries).
    vec2 envUv = screenUv * 0.78 + vec2(0.11)
      + reflectDir.xz * 0.34
      - uEnvOffset;
    vec4 envSample = texture2D(uEnvReflectMap, envUv);

    // Soft overhanging garden canopy framing anchored organically around the pond perimeter
    // (swaying gently with the breeze rather than sliding across the center of the water).
    vec2 edgeCoord = (screenUv - 0.5) * 2.0 + reflectDir.xz * 0.18;
    float edgeNoise = texture2D(uNoiseTex, edgeCoord * 0.15 + vec2(sin(uTime * 0.18) * 0.02, cos(uTime * 0.15) * 0.02)).g;
    float perimeterCanopy = smoothstep(0.68, 1.32, length(edgeCoord) + (edgeNoise - 0.5) * 0.38) * 0.56;
    float skyOpen = clamp(envSample.r * (1.0 - perimeterCanopy), 0.0, 1.0);

    // Sky openness (skyOpen), sunlit warm canopy dapple (G), fluffy bright cloud radiance (B).
    // Higher cloud cover flattens blue-sky/cloud contrast into a smooth diffused overcast sheet.
    float cloudUniform = mix(0.74 + 0.44 * envSample.b, 0.96, uCloudCover * 0.85);
    vec3 skyTint = uSkyReflectColor * cloudUniform;
    vec3 canopyTint = mix(uCanopyReflectColor, uSunColor * 0.48, envSample.g * 0.42 * (1.0 - uCloudCover * 0.72));
    vec3 envColor = mix(canopyTint, skyTint, skyOpen);

    // The boughs over the left bank mirrored in the water: broken dark foliage, rocking with the
    // ripples. It hides some of the pond below, as a dark reflection does.
    float leftBank = 1.0 - smoothstep(0.02, 0.34, screenUv.x + (edgeNoise - 0.5) * 0.3);
    float leaves = texture2D(uNoiseTex, vWorldPos.xz * 0.36 + reflectDir.xz * 0.5).g;
    float mirroredBough = leftBank * smoothstep(0.34, 0.62, leaves) * uDirectLightStrength * (1.0 - uCloudCover * 0.5);
    underwater *= mix(vec3(1.0), vec3(0.55, 0.62, 0.60), mirroredBough);
    envColor = mix(envColor, uCanopyReflectColor * 0.35, mirroredBough);

    // Distant thunderstorm sheet-lightning briefly illuminates the reflected sky dome.
    vec3 lightningTint = vec3(0.76, 0.86, 1.08);
    envColor += lightningTint * uLightningFlash * (0.55 + 0.85 * skyOpen);

    // Clear glassy reflection. Seen from straight above, Fresnel keeps water mostly transparent;
    // only a faint extra sky sheen rides on ripple walls (a strong boost paints rings as white tubes).
    float rippleMirrorBoost = smoothstep(0.03, 0.40, rippleSlope) * 0.16
                            + smoothstep(0.020, 0.14, totalSlope) * 0.05;
    // Under a high sun the sky sheen on calm water fades: it lay like milk over the floor and hid
    // the koi shadows.
    float highSun = smoothstep(${f(WG.highSunStart)}, ${f(WG.highSunFull)}, sunDir.y);
    float calmSheen = mix(0.055 + fresnel * 1.40, ${f(WG.highSunCalmSheen)}, highSun * uDirectLightStrength * (1.0 - uCloudCover));
    float reflFactor = clamp((max(calmSheen, 0.0) + rippleMirrorBoost) * uReflectionStrength, 0.0, 0.48);

    // 4. Translucent subsurface water scatter (luminous jade/aqua glow inside backlit ripple crests).
    float cloudMask = cloudLightMask(vWorldPos.xz);
    float canopyLightMask = (0.36 + 0.64 * skyOpen) * cloudMask;
    vec3 sssHalf = normalize(sunDir + macroNormal * 0.52);
    float sssForward = pow(clamp(dot(viewDir, -sssHalf), 0.0, 1.0), 2.5);
    float crestEnergy = clamp(hC * 1.2 + rippleSlope * 0.35, 0.0, 1.0);
    vec3 sssColor = mix(uWaterDeepColor, uWaterShallowColor, 0.80) * uSunColor;
    vec3 subsurface = sssColor * (0.03 + sssForward * 0.18 + crestEnergy * 0.07) * canopyLightMask * (0.35 + 0.65 * uDirectLightStrength);

    // 4b. The overhead light on the water: calm water lets it through to the pond below, and only
    //     the crests of rings and wakes catch it, most on the walls facing it. Wherever they are:
    //     a mirrored lamp would lie on the water as a bright spot.
    float crest = clamp(rippleSlope * 2.6 + max(0.0, hC * 4.5), 0.0, 1.4);
    float lampFacing = dot(rippleGrad, normalize(LAMP_DIR.xz)) / max(rippleSlope, 0.02) * 0.5 + 0.5;
    vec3 lampCrest = uLampColor * (uLampLevel * crest * (0.3 + 0.7 * lampFacing) * ${f(OL.waterCrestGain)});

    // 4c. The night of the illumination: glowing maples mirrored all round the pond.
    vec3 mirrored = vec3(0.0);
    if (uLampWarmth > 0.0) {
      // Hardly seen over a bright koi, as with any reflection: it would look painted on its skin.
      float dark = 1.0 - smoothstep(0.05, 0.24, max(underwater.r, underwater.g));
      mirrored = mirroredFoliage(screenUv, rippleGrad + mesoGrad * ${f(LF.swell)} + capGrad * ${f(LF.shimmer)}, viewDir)
        * uLampColor * (uLampLevel * uLampWarmth * mix(0.12, 1.0, dark) * ${f(LF.gain)});
    }

    // 4d. Glare of the overhead light: the slopes leaning toward it mirror it, as thin liquid
    //     ribbons on the swells and bright arcs on rings and wakes. It is as wide as the pond, so
    //     only the slope counts, never the place: no mirrored lamp.
    vec3 lampGlare = vec3(0.0);
    if (uLampLevel > 0.0) {
      // Two swells crossing each other, rocked by the breeze and pushed about by ripples.
      vec2 q = vWorldPos.xz + (mesoGrad * ${f(GL.rock)} + capGrad * ${f(GL.tremble)}) / (0.8 + uWindStrength * 1.5) + rippleGrad * 1.2;
      q = vec2(q.x, q.y * ${f(GL.stretch)}) * uGlareScale.x;
      vec4 swellA = texture2D(uNoiseTex, q + uEnvOffset * 2.0);
      vec4 swellB = texture2D(uNoiseTex, vec2(q.x * 0.83 - q.y * 0.56, q.x * 0.56 + q.y * 0.83) - uEnvOffset * 3.0 + 0.37);
      vec2 slope = vec2(swellA.a - swellB.a, swellA.r - swellB.g) * ${f(GL.swellSlope)};
      // It gathers in drifting patches of breeze; rings and wakes always show it.
      float breeze = smoothstep(0.34, 0.74, texture2D(uNoiseTex, (vWorldPos.xz + mesoGrad * 9.0) * uGlareScale.y - uCloudOffset).r);
      breeze = max(breeze, smoothstep(0.02, 0.10, rippleSlope) * 0.8);
      // Toward the light within a narrow band, sideways within a wide one: streaks with thin ends.
      float lean = slope.x + dot(rippleGrad, normalize(LAMP_DIR.xz)) - ${f(GL.lean)};
      // Never thinner than a pixel, or a steep swell breaks the streak into dots.
      float fine = fwidth(lean);
      float width2 = ${f(GL.glintWidth ** 2)} + fine * fine * 0.7;
      lean *= lean;
      float streak = sqrt(${f(GL.glintWidth ** 2)} / width2) * exp(-lean / width2 - slope.y * slope.y / mix(${f(GL.streakWidth[0] ** 2)}, ${f(GL.streakWidth[1] ** 2)}, breeze));
      float sheen = exp(-lean * ${f(1 / GL.sheenWidth ** 2)});
      float glare = streak * ${f(GL.glintGain)} * mix(${f(GL.calm)}, 1.0, breeze) + sheen * ${f(GL.sheenGain)} * breeze;
      // Faint over a bright koi: it must not look painted on its skin.
      float bright = smoothstep(0.05, 0.24, max(underwater.r, underwater.g));
      lampGlare = uLampColor * (uLampLevel * glare * (1.0 - bright * uNight * ${f(GL.koiClear)}));
    }

    // 5. Time- & weather-responsive water glare (GGX specular ribbon + sun/moon diamond glitter).
    //    Clear sunny midday -> tight blazing glints; sunset -> warm golden grazing glare;
    //    overcast/mist/rain -> soft diffused broad sky glare; night -> cool delicate moonlight glint.
    vec3 halfVec = normalize(sunDir + viewDir);
    float ndothMacro = max(dot(macroNormal, halfVec), 0.0);
    float ndothMicro = max(dot(microNormal, halfVec), 0.0);
    float ndothGlint = max(dot(glintNormal, halfVec), 0.0);

    // Near noon the sun stands almost behind the viewer and every gentle swell mirrors it: hold
    // the broad glare below the bloom threshold so only ripple crests sparkle.
    float specRough = uGlareRoughness;
    float softRough = clamp(uGlareRoughness * 2.6, 0.14, 0.42);
    float ggxRippleRibbon = ggxDistribution(ndothMicro, specRough) * ${f(WG.ribbonGain)};
    float ggxSoftSheen    = ggxDistribution(ndothMacro, softRough) * (${f(WG.sheenGain)} + uCloudCover * 0.014);
    // Calm swells stay transparent; ripple slope (rings, wakes, splashes) drives the glare.
    float rippleSpecGain  = ${f(WG.calmSpecFloor)} + smoothstep(0.010, 0.32, rippleSlope) * 1.60;
    vec3 directTint = mix(uSunColor, uSkyReflectColor, uCloudCover * 0.55);
    vec3 liquidSpec = directTint * min(
      mix(2.8, ${f(WG.highSunSpecCap)}, highSun),
      (ggxRippleRibbon * uDirectLightStrength + ggxSoftSheen * (0.45 + 0.55 * uDirectLightStrength))
        * rippleSpecGain
        * canopyLightMask
    );

    // Broad overcast/rainy sky-glare sheen on ripple ridges even when direct sunlight is blocked.
    float diffusedGlare = smoothstep(0.015, 0.24, rippleSlope + totalSlope * 0.35)
                        * uCloudCover
                        * (0.11 + fresnel * 0.42);
    liquidSpec += uSkyReflectColor * diffusedGlare * (0.55 + 0.45 * skyOpen);

    // Lightning flash sharp water-crest glare!
    if (uLightningFlash > 0.005) {
      float flashGlare = (0.14 + rippleSlope * 1.55 + totalSlope * 0.65) * uLightningFlash;
      liquidSpec += lightningTint * flashGlare * 0.95;
    }

    // Razor-sharp continuous capillary diamond glints (HDR spikes > 1.1 trigger selective bloom!).
    float glintRough = clamp(uGlareRoughness * 0.42, 0.018, 0.068);
    float ggxNeedle = ggxDistribution(ndothGlint, glintRough) * ${f(WG.needleGain)};
    float sharpCrestPinpoint = pow(ndothGlint, mix(${f(WG.pinpointExponent)}, 95.0, uCloudCover)) * (${f(WG.pinpointGain)} * (1.0 - uCloudCover * 0.72));
    float shimmerMod = 0.55 + 0.45 * sin(
      dot(vWorldPos.xz, vec2(11.3, -9.7)) + uTime * 3.2 + hC * 18.0
    ) * cos(
      dot(vWorldPos.xz, vec2(-8.9, -12.1)) - uTime * 2.7
    );
    float glitterMask = (${f(WG.calmGlitterFloor)} + smoothstep(0.012, 0.28, rippleSlope) * 0.90 + smoothstep(0.03, 0.16, totalSlope) * ${f(WG.swellGlitterGain)})
                      * canopyLightMask
                      * uGlitterStrength
                      * (0.25 + 0.75 * uDirectLightStrength);
    vec3 sparkleTint = mix(uSunColor, vec3(1.0, 0.99, 0.95), 0.42);
    vec3 diamondGlitter = sparkleTint * min(${f(WG.glitterCap)}, (ggxNeedle + sharpCrestPinpoint * shimmerMod) * glitterMask);

    // Subtle crisp aerated meniscus highlight on energetic splashes, rain impacts, and feeding gulps.
    float crestMeniscus = smoothstep(0.22, 0.65, rippleSlope) * clamp(-waveCurv * 6.5 + 0.45, 0.0, 1.0);
    vec3 meniscusRim = mix(uSkyReflectColor, uSunColor, 0.52 * uDirectLightStrength)
                     * crestMeniscus * 0.08 * (0.45 + 0.55 * canopyLightMask);

    // Ring walls facing the bright sky (toward the sun/moon side) catch a thin band of sky glare,
    // the opposite walls mirror the darker canopy: rings read as smooth rounded ridges.
    vec2 glareDir = normalize(uSunDir.xz + vec2(0.0001));
    float wallFacing = dot(rippleGrad, glareDir);
    float glareLight = smoothstep(0.035, 0.16, wallFacing);
    float glareShade = smoothstep(0.035, 0.16, -wallFacing);
    vec3 ringGlare = mix(uSkyReflectColor, uSunColor, 0.35 * uDirectLightStrength)
                   * glareLight * uRingGlare * (0.48 + 0.52 * canopyLightMask);

    // 6. Final linear HDR composite (tone-mapped & gamma-encoded in OutputPass).
    vec3 color = mix(underwater + subsurface + lampCrest, envColor, reflFactor);
    color *= 1.0 - glareShade * 0.22 * uRingGlare;
    // Bright leaves outshine the dark water they are mirrored in: crimson and gold, never pink.
    color *= 1.0 - vec3(0.35, 0.6, 0.8) * smoothstep(0.0, 0.14, mirrored.r);
    color += mirrored + lampGlare + liquidSpec + diamondGlitter + meniscusRim + ringGlare;

    gl_FragColor = vec4(color, 1.0);
  }
`;

/**
 * Photorealistic interactive water surface mesh at y = 0.
 * Combines Scharr-filtered normals from `RippleSimulation`, wind-driven Gerstner breeze swells,
 * high-frequency capillary shimmer, chromatic-dispersion refraction, subsurface jade scatter,
 * the overhead light on ripple crests, Schlick Fresnel reflection of a seamlessly tileable
 * 1024x1024 sky/cloud dome + perimeter garden canopy framing, weather/time-responsive GGX
 * specular glare, and HDR micro-facet diamond sun/moon glitter.
 */
export class WaterSurface {
  public readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly envReflectTexture: THREE.Texture;
  private readonly litFoliageTexture = createLitFoliageTexture();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpVec = new THREE.Vector3();

  constructor(
    width: number,
    height: number,
    underwaterTexture: THREE.Texture,
    rippleTexture: THREE.Texture,
    rippleTexel: THREE.Vector2,
    rippleEncoded: boolean,
    mood: MoodPreset,
    overheadLight: OverheadLightUniforms,
    noiseTexture: THREE.Texture,
    sharedCloudOffset: THREE.Vector2 = new THREE.Vector2(),
    sharedEnvOffset: THREE.Vector2 = new THREE.Vector2(),
    sharedWaveAdvect: THREE.Vector2 = new THREE.Vector2(),
  ) {
    const geometry = new THREE.PlaneGeometry(width, height, 1, 1);
    geometry.rotateX(-Math.PI / 2);

    this.envReflectTexture = this.createGardenCanopyReflectionMap();

    this.material = new THREE.ShaderMaterial({
      vertexShader: WATER_VERTEX,
      fragmentShader: WATER_FRAGMENT,
      defines: { RIPPLE_DERIV: 0 },
      uniforms: {
        uUnderwaterMap: { value: underwaterTexture },
        uRippleMap: { value: rippleTexture },
        uRippleDeriv: { value: null },
        uEnvReflectMap: { value: this.envReflectTexture },
        uLitFoliage: { value: this.litFoliageTexture },
        uNoiseTex: { value: noiseTexture },
        // Shared by reference with RippleSimulation, which updates it in place on resize.
        uRippleTexel: { value: rippleTexel },
        uRippleEncoded: { value: rippleEncoded ? 1.0 : 0.0 },
        uTime: { value: 0 },
        uRefractionStrength: { value: POND_CONFIG.ripple.refractionStrength },
        uRippleNormalStrength: { value: POND_CONFIG.ripple.normalStrength },
        uRingGlare: { value: POND_CONFIG.ripple.ringGlare },
        uRefractAspect: { value: WaterSurface.refractAspect(width, height, new THREE.Vector2()) },
        uDispersionBase: { value: POND_CONFIG.ripple.dispersionBase },
        uDispersionRipple: { value: POND_CONFIG.ripple.dispersionRipple },
        uReflectionStrength: { value: mood.reflectionStrength },
        uGlitterStrength: { value: mood.glitterStrength },
        uDirectLightStrength: { value: 1.0 },
        uGlareRoughness: { value: 0.052 },
        uCloudCover: { value: 0.15 },
        uCloudShadowStrength: { value: 0.15 },
        uWindStrength: { value: 0.2 },
        uWindDir: { value: new THREE.Vector2(0.7, 0.7) },
        // Continuously dt-integrated drift offsets (shared with PondEngine / PondBed) so
        // changing wind/weather never causes UV/phase jumps or seams.
        uEnvOffset: { value: sharedEnvOffset },
        uCloudOffset: { value: sharedCloudOffset },
        uWaveAdvect: { value: sharedWaveAdvect },
        uWavePhase: { value: 0 },
        uGlareScale: { value: WaterSurface.glareScale(width, height, new THREE.Vector2()) },
        uLightningFlash: { value: 0.0 },
        ...overheadLight,
        uSkyReflectColor: { value: new THREE.Color(mood.skyReflectColor) },
        uCanopyReflectColor: { value: new THREE.Color(mood.canopyReflectColor) },
        uWaterShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
        uWaterDeepColor: { value: new THREE.Color(mood.waterDeepColor) },
        uSunColor: { value: new THREE.Color(mood.sunColor) },
        uSunDir: { value: new THREE.Vector3(...mood.sunDirection).normalize() },
      },
      depthWrite: false,
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.position.y = 0;
    this.mesh.renderOrder = 10;
  }

  public resize(width: number, height: number): void {
    this.mesh.geometry.dispose();
    const nextGeo = new THREE.PlaneGeometry(width, height, 1, 1);
    nextGeo.rotateX(-Math.PI / 2);
    this.mesh.geometry = nextGeo;
    WaterSurface.refractAspect(width, height, this.material.uniforms.uRefractAspect.value as THREE.Vector2);
    WaterSurface.glareScale(width, height, this.material.uniforms.uGlareScale.value as THREE.Vector2);
  }

  /** The noise's A channel holds 12 cells per tile, its R channel 8: cell sizes in world units. */
  private static glareScale(width: number, height: number, out: THREE.Vector2): THREE.Vector2 {
    const o = width > height ? 1 : 0;
    return out.set(1 / (12 * GL.swellSize[o]), 1 / (8 * GL.patch[o]));
  }

  /**
   * Screen-UV scale that turns a world-space refraction shift into equal on-screen lengths on
   * both axes. The water plane's span ratio is `aspect · cos(tilt)` (`PondEngine.waterSpanFor`):
   * the screen's aspect with the tilted camera's foreshortening along Z.
   */
  private static refractAspect(width: number, height: number, out: THREE.Vector2): THREE.Vector2 {
    const shorter = Math.min(width, height);
    return out.set(shorter / Math.max(width, 0.001), shorter / Math.max(height, 0.001));
  }

  /**
   * Reads the ripple slope & curvature from RippleSimulation's grid-resolution derivative
   * texture (one fetch per pixel instead of nine). Not used in UnsignedByte-encoded mode.
   */
  public useRippleDerivatives(derivTexture: THREE.Texture): void {
    this.material.uniforms.uRippleDeriv.value = derivTexture;
    this.material.defines.RIPPLE_DERIV = 1;
    this.material.needsUpdate = true;
  }

  public setUnderwaterTexture(texture: THREE.Texture): void {
    this.material.uniforms.uUnderwaterMap.value = texture;
  }

  public update(
    elapsedTime: number,
    rippleTexture: THREE.Texture,
    lightningFlash = 0,
    wavePhase = elapsedTime,
  ): void {
    this.material.uniforms.uTime.value = elapsedTime;
    this.material.uniforms.uRippleMap.value = rippleTexture;
    this.material.uniforms.uLightningFlash.value = lightningFlash;
    this.material.uniforms.uWavePhase.value = wavePhase;
  }

  public applyMood(mood: MoodPreset, lerpFactor = 1): void {
    const u = this.material.uniforms;
    (u.uSkyReflectColor.value as THREE.Color).lerp(this.tmpColor.setHex(mood.skyReflectColor), lerpFactor);
    (u.uCanopyReflectColor.value as THREE.Color).lerp(this.tmpColor.setHex(mood.canopyReflectColor), lerpFactor);
    (u.uWaterShallowColor.value as THREE.Color).lerp(this.tmpColor.setHex(mood.waterShallowColor), lerpFactor);
    (u.uWaterDeepColor.value as THREE.Color).lerp(this.tmpColor.setHex(mood.waterDeepColor), lerpFactor);
    (u.uSunColor.value as THREE.Color).lerp(this.tmpColor.setHex(mood.sunColor), lerpFactor);
    (u.uSunDir.value as THREE.Vector3)
      .lerp(this.tmpVec.set(...mood.sunDirection).normalize(), lerpFactor)
      .normalize();
    u.uReflectionStrength.value = THREE.MathUtils.lerp(
      u.uReflectionStrength.value as number,
      mood.reflectionStrength,
      lerpFactor,
    );
    u.uGlitterStrength.value = THREE.MathUtils.lerp(
      u.uGlitterStrength.value as number,
      mood.glitterStrength,
      lerpFactor,
    );

    // Apply extended time/weather uniforms whenever an AtmosphereState is passed.
    if ('glareRoughness' in mood) {
      const atm = mood as import('../types/pond').AtmosphereState;
      u.uDirectLightStrength.value = THREE.MathUtils.lerp(
        u.uDirectLightStrength.value as number,
        atm.directLightStrength,
        lerpFactor,
      );
      u.uGlareRoughness.value = THREE.MathUtils.lerp(
        u.uGlareRoughness.value as number,
        atm.glareRoughness,
        lerpFactor,
      );
      u.uCloudCover.value = THREE.MathUtils.lerp(
        u.uCloudCover.value as number,
        atm.cloudCover,
        lerpFactor,
      );
      u.uCloudShadowStrength.value = THREE.MathUtils.lerp(
        u.uCloudShadowStrength.value as number,
        atm.cloudShadowStrength,
        lerpFactor,
      );
      u.uWindStrength.value = THREE.MathUtils.lerp(
        u.uWindStrength.value as number,
        atm.windStrength,
        lerpFactor,
      );
      const windDir = u.uWindDir.value as THREE.Vector2;
      windDir.x = THREE.MathUtils.lerp(windDir.x, atm.windDirX, lerpFactor);
      windDir.y = THREE.MathUtils.lerp(windDir.y, atm.windDirZ, lerpFactor);
      if (windDir.lengthSq() > 0.0001) windDir.normalize();
    }
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.envReflectTexture.dispose();
    this.litFoliageTexture.dispose();
  }

  /**
   * Generates a **100% seamlessly tileable** 1024x1024 sky, drifting cumulus cloud, and subtle
   * sun-dappled canopy reflection texture.
   *
   * Every soft radial-gradient puff is stamped across all 3x3 periodic toroidal offsets
   * (`-size, 0, +size`) with zero `ctx.filter` edge clamping, so opposite edges match pixel-for-pixel
   * and `RepeatWrapping` never produces vertical or horizontal cutoff seams at any wind offset.
   *
   * Channels:
   * - R: open sky (1 = open sky, lower = soft dappled canopy shade)
   * - G: warm sun-dappled translucent leaf canopy accents
   * - B: soft cumulus cloud & sky-zenith luminance variation
   */
  private createGardenCanopyReflectionMap(): THREE.Texture {
    const size = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    // Uniform periodic open-sky base (zero edge gradient discontinuity).
    ctx.fillStyle = 'rgb(246, 22, 202)';
    ctx.fillRect(0, 0, size, size);

    let seed = 9021;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const stampRadialPeriodic = (
      cx: number,
      cy: number,
      r: number,
      stops: readonly (readonly [number, string])[],
    ) => {
      for (let oy = -1; oy <= 1; oy++) {
        const py = cy + oy * size;
        if (py + r < 0 || py - r > size) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const px = cx + ox * size;
          if (px + r < 0 || px - r > size) continue;
          const g = ctx.createRadialGradient(px, py, 0, px, py, r);
          for (const [offset, color] of stops) {
            g.addColorStop(offset, color);
          }
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    // 1. Soft luminous cumulus cloud puffs drifting seamlessly across the open sky.
    for (let i = 0; i < 42; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const r = 115 + rand() * 195;
      const peak = 0.24 + rand() * 0.16;
      stampRadialPeriodic(cx, cy, r, [
        [0, `rgba(255, 24, 255, ${peak.toFixed(3)})`],
        [0.52, `rgba(255, 20, 242, ${(peak * 0.44).toFixed(3)})`],
        [1, 'rgba(255, 18, 228, 0)'],
      ]);
    }

    // 2. Delicate, airy dappled sky-depth pockets & subtle high canopy dappling (no hard seams).
    for (let i = 0; i < 28; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const r = 68 + rand() * 115;
      const warmAccent = rand() < 0.48 ? 196 : 44;
      const alpha = 0.14 + rand() * 0.16;
      stampRadialPeriodic(cx, cy, r, [
        [0, `rgba(52, ${warmAccent}, 84, ${alpha.toFixed(3)})`],
        [0.55, `rgba(74, ${warmAccent}, 102, ${(alpha * 0.42).toFixed(3)})`],
        [1, `rgba(74, ${warmAccent}, 102, 0)`],
      ]);
    }

    const tex = createPaintedTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }
}
