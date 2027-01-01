import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset, PondSeason } from '../types/pond';
import { OVERHEAD_LIGHT_GLSL, glslFloat as f, type OverheadLightUniforms } from '../utils/overheadLightGlsl';
import { createPaintedTexture } from '../utils/paintedTexture';
import { RIPPLE_STATE_GLSL } from '../utils/rippleStateGlsl';
import type { RainRingUniforms } from '../weather/RainRings';
import { createGardenAboveTexture, CROWN_BLUE } from './gardenAboveTexture';

const OL = POND_CONFIG.overheadLight;
const WM = POND_CONFIG.waterMirror;
const SM = OL.sakura.waterMirror;
const SNOWY = OL.winter.waterMirror;
const FALL_MIRROR = POND_CONFIG.autumn.mirror;
const FALL = POND_CONFIG.autumn.water;

const WG = POND_CONFIG.waterGlare;
const FR = POND_CONFIG.weather.rain.fineRings;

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
  uniform sampler2D uGardenAbove;
  uniform vec2 uCrownBlue; // blue of its leaves, from their red and green
  uniform float uSakuraMix; // 0 autumn .. 1 cherry season
  uniform float uWinterMix; // 0 .. 1 winter
  uniform float uAutumnMix; // 0 .. 1 autumn
  uniform sampler2D uWaves;
  uniform sampler2D uRainRings; // tilt of the fine rings of rain, as seen on the screen (RainRings)
  uniform float uRainRingsOn; // 0 dry .. 1 while there are any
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
  uniform vec2 uEnvOffset;
  uniform vec2 uCloudOffset;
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

  ${RIPPLE_STATE_GLSL}

  float sampleRipple(vec2 uv) {
    return unpackState(texture2D(uRippleMap, clamp(uv, 0.002, 0.998)), uRippleEncoded).r;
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

  // Physically-based GGX / Trowbridge-Reitz normal distribution function.
  float ggxDistribution(float ndoth, float roughness) {
    float a = roughness * roughness;
    float a2 = a * a;
    float denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    return a2 / max(PI * denom * denom, 0.0001);
  }

  // A value of the autumn garden, or of the cherry garden.
  #define SEASON(autumn, sakura) mix(autumn, sakura, uSakuraMix)

  // Colour of the leaves or blossoms there, times their cover (crowns = the painting).
  vec3 crownColor(vec4 crowns) {
    vec2 rg = crowns.rg * crowns.rg;
    return vec3(rg, dot(rg, uCrownBlue));
  }

  // The light in the garden above at a place among the crowns.
  // "koi": how much of a koi lies under it.
  vec3 gardenLight(vec2 at, vec4 crowns, float koi) {
    float gap = 1.0 - crowns.a;
    // Trees stand in groups, with dark, clear water between their images (turned lookups: no grid shows).
    float grove = texture2D(uNoiseTex, vec2(at.x * 0.83 + at.y * 0.56, at.y * 0.83 - at.x * 0.56) * 0.036 + 0.43).r * 0.66
                + texture2D(uNoiseTex, vec2(at.x * 0.45 - at.y * 0.89, at.y * 0.45 + at.x * 0.89) * 0.061 + 0.2).r * 0.34;
    grove = smoothstep(0.34, 0.62, grove);
    vec3 leaf = crownColor(crowns);
    // By day the sky and the light stand in the gaps, the trees dark against them.
    float open = smoothstep(${f(WM.open[0])}, ${f(WM.open[1])}, crowns.b) * (0.5 + 0.8 * crowns.b * crowns.b);
    // (No leaves hide the rims of the openings in winter: there the sky pales gradually.)
    if (uWinterMix > 0.0) open = mix(open, smoothstep(0.02, 0.8, crowns.b) * (0.6 + 1.1 * crowns.b), uWinterMix);
    vec3 light = (uSkyReflectColor * (${f(WM.sky)} * uLampShare) + uLampColor * (${f(WM.lamp)} * uLampLevel))
      * (gap * open * mix(0.35, 1.0, grove) * (1.0 - uNight));
    // Blossoms are never dark: the sky shines through them, softly.
    light += leaf * uSkyReflectColor
      * (${f(WM.sky * SM.dayBlossom)} * uLampShare * mix(0.35, 1.0, grove) * (1.0 - uNight) * uSakuraMix);
    // By night the sky is dark, and the light glows behind the trees, with the leaves in front of
    // it lit through: creamy gold where it is strongest, sinking through orange to deep red. In the
    // cherry season it is champagne, sinking to a dusky blush.
    float glow = crowns.b * mix(0.25, 1.0, grove) * uNight;
    glow *= glow;
    vec3 shine = vec3(glow, glow * min(0.4 + glow, 1.3), glow * min(0.05 + glow * 1.2, 1.7));
    float strong = min(glow * 1.6, 1.0);
    shine = SEASON(shine, glow * vec3(1.0, 0.78 + 0.26 * strong, 0.74 + 0.04 * strong));
    // Strength of the openings, of the light through the leaves, and of the leaves lit from below.
    vec3 gains = SEASON(vec3(${f(WM.glow)}, ${f(WM.glow * WM.backlit)}, ${f(WM.leaves)}), vec3(${f(SM.glow)}, ${f(SM.glow * SM.backlit)}, ${f(SM.leaves)}));
    if (uWinterMix > 0.0) {
      // Winter: nothing but bare wood and snow. By day snow clouds stand white between the boughs,
      // and the snow along them is a little dimmer than the sky. By night lantern light, ivory gold
      // where it is strongest, shines between dark limbs and picks out the snow on them.
      light += leaf * (uSkyReflectColor * uLampShare + uLampColor * (0.5 * uLampLevel))
        * (${f(WM.sky * SNOWY.daySnow)} * mix(0.35, 1.0, grove) * (1.0 - uNight) * uWinterMix);
      shine = mix(shine, glow * vec3(1.0, 0.72 + 0.3 * strong, 0.42 + 0.6 * strong), uWinterMix);
      gains = mix(gains, vec3(${f(SNOWY.glow)}, ${f(SNOWY.glow * SNOWY.backlit)}, ${f(SNOWY.leaves)}), uWinterMix);
    }
    if (uAutumnMix > 0.0) {
      // Autumn: more maples stand behind the openings, smaller, turned and out of focus, so that no
      // gap is ever one flat patch of light. By grey daylight all of them show their colours.
      vec4 further = texture2D(uGardenAbove, vec2(at.x * 0.6 - at.y * 0.8, at.y * 0.6 + at.x * 0.8) * ${f(FALL_MIRROR.farScale / WM.tile)} + 0.31, ${f(FALL_MIRROR.farBlur)});
      vec3 farLeaf = crownColor(further);
      float hides = ${f(FALL_MIRROR.farHides)} * smoothstep(0.04, 0.5, further.a);
      float day = uLampShare * mix(0.35, 1.0, grove) * (1.0 - uNight) * ${f(WM.sky)};
      light *= mix(1.0, ${f(FALL_MIRROR.daySky)} * (1.0 - hides), uAutumnMix);
      light += (leaf + farLeaf * (gap * ${f(FALL_MIRROR.farLeaves)})) * uSkyReflectColor
        * (day * ${f(FALL_MIRROR.dayLeaves)} * mix(1.0, ${f(FALL_MIRROR.onKoi)}, koi) * uAutumnMix);
      shine *= mix(1.0, ${f(FALL_MIRROR.nightGlow)} * (1.0 - hides), uAutumnMix);
      shine += farLeaf * (crowns.b * mix(0.4, 1.0, grove) * uNight * ${f(FALL_MIRROR.farNight)} * uAutumnMix);
    }
    light += uLampColor * (uLampLevel * uLampWarmth) * (shine * (gap * gains.x)
      + leaf * (glow * gains.y + mix(0.12, 1.0, grove) * gains.z));
    return light;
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
    // The sun glints on the larger waves only: on hundreds of small rings of rain it is a white flicker.
    vec2 sunGrad = rippleGrad;
    // Rain's small rings, too fine for the grid, are part of the same surface.
    if (uRainRingsOn > 0.0) rippleGrad = clamp(rippleGrad + texture2D(uRainRings, screenUv).rg, vec2(-0.6), vec2(0.6));
    // The breeze's ripples (WaterWaves), and the finer facets that only the sun's glitter sees.
    vec4 waves = texture2D(uWaves, vUv);
    vec2 waveTilt = mix(waves.rg, (waves.rg - 0.5) * 0.5, uRippleEncoded);
    vec2 facets = mix(waves.ba, waves.ba - 0.5, uRippleEncoded);

    vec2 macroGrad = rippleGrad + waveTilt;
    vec2 glintGrad = sunGrad * 1.15 + waveTilt * 1.65 + facets;

    vec3 macroNormal = normalize(vec3(macroGrad.x, 1.0, macroGrad.y));
    vec3 glintNormal = normalize(vec3(glintGrad.x, 1.0, glintGrad.y));

    float rippleSlope = length(rippleGrad);
    float totalSlope = length(macroGrad);
    vec3 sunNormal = macroNormal;
    float sunSlope = rippleSlope;
    float sunTotal = totalSlope;
    // Slope as the sheen of the sky sees it. In rain only the walls of a ring that face the open sky
    // mirror it: lit evenly all round, the many small ones look like drawn targets.
    float sheenSlope = rippleSlope;
    float sheenTotal = totalSlope;
    if (uRainRingsOn > 0.0) {
      float facing = 0.5 + 0.5 * dot(rippleGrad, normalize(uSunDir.xz + vec2(0.0001))) / max(rippleSlope, 0.02);
      sheenSlope *= mix(1.0, mix(${f(FR.sheen[0])}, ${f(FR.sheen[1])}, facing * facing), uRainRingsOn);
      sheenTotal = max(totalSlope - rippleSlope + sheenSlope, 0.0);
      sunNormal = normalize(vec3(sunGrad.x + waveTilt.x, 1.0, sunGrad.y + waveTilt.y));
      sunSlope = length(sunGrad);
      sunTotal = length(sunGrad + waveTilt);
    }

    // 2. Chromatic-dispersion optical refraction of the linear HDR underwater pond pass.
    //    A view ray entering a tilted surface bends against the normal's tilt, so the floor is
    //    sampled at -normal.xz in world space. Screen up is world -Z, hence (-n.x, +n.z) on screen.
    //    uRefractAspect keeps the shift the same world length on both screen axes (round rings).
    vec2 baseRefract = vec2(-macroNormal.x, macroNormal.z) * uRefractAspect * uRefractionStrength;
    float dispersion = uDispersionBase + smoothstep(0.03, 0.42, rippleSlope) * uDispersionRipple;
    vec2 uvR = clamp(screenUv + baseRefract * (1.0 + dispersion), 0.001, 0.999);
    vec2 uvG = clamp(screenUv + baseRefract, 0.001, 0.999);
    vec2 uvB = clamp(screenUv + baseRefract * (1.0 - dispersion), 0.001, 0.999);

    vec4 below = texture2D(uUnderwaterMap, uvG);
    vec3 underwater = vec3(texture2D(uUnderwaterMap, uvR).r, below.g, texture2D(uUnderwaterMap, uvB).b);
    // Where a koi swims here (KoiMaterial wipes the picture's alpha under it).
    float koi = clamp(1.0 - below.a, 0.0, 1.0);

    // Physical optical wave-crest focusing & lensing modulation.
    float lensing = 1.0 + clamp(waveCurv * 1.6, -0.08, 0.12);
    underwater *= lensing;

    // 3. True 3D perspective Fresnel mirror reflection of sunlit/moonlit/cloudy sky & garden canopy.
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 sunDir = normalize(uSunDir);
    vec3 reflectDir = reflect(-viewDir, macroNormal);

    float ndotv = clamp(dot(macroNormal, viewDir), 0.0, 1.0);
    // Physical water Schlick Fresnel (IOR = 1.333 -> F0 = 0.0204).
    float fresnel = 0.0204 + 0.9796 * pow(max(1.0 - ndotv, 1e-5), 5.0);

    // Sample the 100% seamlessly tileable sky/cloud dome using hardware RepeatWrapping (never fract()
    // in shader, which breaks mipmap derivatives and creates a 1px seam line on wrap boundaries).
    vec2 envUv = screenUv * 0.78 + vec2(0.11)
      + reflectDir.xz * 0.34
      - uEnvOffset;
    vec4 envSample = texture2D(uEnvReflectMap, envUv);

    // What hangs over the pond, along the mirrored line of sight: each pixel looks up from the water
    // to where that line meets the crowns, so every ripple bends the picture as real water does.
    // Wind softens it: ripples too fine to draw ruffle the water. Over a koi the eye is on the fish
    // and the garden far out of focus: soft light glides over it, and no outline looks like a mark.
    vec2 overhead = vWorldPos.xz + reflectDir.xz / max(reflectDir.y, 0.3) * ${f(WM.height)};
    vec4 crowns = texture2D(uGardenAbove, overhead * ${f(1 / WM.tile)}, ${f(WM.blur)} + uWindStrength * ${f(WM.ruffledBlur)} + koi * ${f(WM.koiSoft)} + uAutumnMix * uNight * ${f(FALL_MIRROR.nightSoft)});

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
    // ripples. It hides some of the pond below, as a dark reflection does, but never a koi. Cherry
    // boughs are airy and pale: they hide little, and lie on the water as a pearly sheen.
    float leftBank = 1.0 - smoothstep(0.02, 0.34, screenUv.x + (edgeNoise - 0.5) * 0.3);
    float mirroredBough = leftBank * crowns.a * uDirectLightStrength * (1.0 - uCloudCover * 0.5);
    vec3 blossom = crownColor(crowns) * uSkyReflectColor * uSakuraMix;
    float hidden = mirroredBough * (1.0 - koi);
    vec3 throughBough = SEASON(vec3(0.55, 0.62, 0.60), vec3(0.80, 0.78, 0.80));
    if (uWinterMix > 0.0) {
      throughBough = mix(throughBough, vec3(0.70, 0.73, 0.76), uWinterMix);
      hidden *= mix(1.0, ${f(SNOWY.hides)}, uWinterMix);
      blossom += crownColor(crowns) * uSkyReflectColor * (${f(SNOWY.sheen / SM.sheen)} * uWinterMix);
    }
    underwater *= mix(vec3(1.0), throughBough, hidden);
    envColor = mix(envColor, uCanopyReflectColor * 0.35 + blossom * 0.5, hidden);

    // Distant thunderstorm sheet-lightning briefly illuminates the reflected sky dome.
    vec3 lightningTint = vec3(0.76, 0.86, 1.08);
    envColor += lightningTint * uLightningFlash * (0.55 + 0.85 * skyOpen);

    // Clear glassy reflection. Seen from straight above, Fresnel keeps water mostly transparent;
    // only a faint extra sky sheen rides on ripple walls (a strong boost paints rings as white tubes).
    float rippleMirrorBoost = smoothstep(0.03, 0.40, sheenSlope) * 0.16
                            + smoothstep(0.020, 0.14, sheenTotal) * 0.05;
    // Under a high sun the sky sheen on calm water fades: it lay like milk over the floor and hid
    // the koi shadows.
    float highSun = smoothstep(${f(WG.highSunStart)}, ${f(WG.highSunFull)}, sunDir.y);
    // Autumn's sun never climbs that high, but the water is as clear.
    if (uAutumnMix > 0.0) highSun = mix(highSun, smoothstep(${f(FALL.clearFrom)}, ${f(FALL.clearFull)}, sunDir.y), uAutumnMix);
    float calmSheen = mix(0.055 + fresnel * 1.40, ${f(WG.highSunCalmSheen)}, highSun * uDirectLightStrength * (1.0 - uCloudCover));
    // Where the garden above is mirrored (4c), no even veil lies on the water as well.
    calmSheen *= 1.0 - 0.75 * uLampShare;
    float reflFactor = clamp((max(calmSheen, 0.0) + rippleMirrorBoost) * uReflectionStrength, 0.0, 0.48);

    // 4. Translucent subsurface water scatter (luminous jade/aqua glow inside backlit ripple crests).
    float cloudMask = cloudLightMask(vWorldPos.xz);
    float canopyLightMask = (0.36 + 0.64 * skyOpen) * cloudMask;
    vec3 sssHalf = normalize(sunDir + macroNormal * 0.52);
    float sssForward = pow(clamp(dot(viewDir, -sssHalf), 1e-5, 1.0), 2.5);
    float crestEnergy = clamp(hC * 1.2 + rippleSlope * 0.35, 0.0, 1.0);
    vec3 sssColor = mix(uWaterDeepColor, uWaterShallowColor, 0.80) * uSunColor;
    vec3 subsurface = sssColor * (0.03 + sssForward * 0.18 + crestEnergy * 0.07) * canopyLightMask * (0.35 + 0.65 * uDirectLightStrength);

    // 4b. The overhead light on the water: calm water lets it through to the pond below, and only
    //     the crests of rings and wakes catch it, most on the walls facing it. Wherever they are:
    //     a mirrored lamp would lie on the water as a bright spot.
    float crest = clamp(sheenSlope * 2.6 + max(0.0, hC * 4.5), 0.0, 1.4);
    float lampFacing = dot(rippleGrad, normalize(LAMP_DIR.xz)) / max(rippleSlope, 0.02) * 0.5 + 0.5;
    vec3 lampCrest = uLampColor * (uLampLevel * crest * (0.3 + 0.7 * lampFacing) * ${f(OL.waterCrestGain)});

    // 4c. The garden above, mirrored: the sky or the overhead light through the gaps between the
    //     trees, and at night the lit-up leaves themselves.
    //     The picture runs on over the koi. At night the faint light of the leaves is raised there,
    //     or it would be lost on pale skin and seem to end at the fish's outline (black stays black).
    vec3 mirrored = vec3(0.0);
    if (uLampShare > 0.001 || uLampLevel > 0.001) {
      mirrored = fresnel * gardenLight(overhead, crowns, koi);
      if (uWinterMix > 0.0) {
        mirrored *= mix(1.0, mix(${f(SNOWY.velvet[0])}, 1.0, smoothstep(${f(SNOWY.velvet[1])}, ${f(SNOWY.velvet[2])}, screenUv.y)), uWinterMix * uNight);
      }
      mirrored *= 1.0 + koi * uNight * ${f(WM.koiGlint)} * smoothstep(0.05, 0.35, max(underwater.r, underwater.g))
        * (1.0 - smoothstep(0.05, 0.3, mirrored.r));
    }

    // 5. Time- & weather-responsive water glare (GGX specular ribbon + sun/moon diamond glitter).
    //    Clear sunny midday -> tight blazing glints; sunset -> warm golden grazing glare;
    //    overcast/mist/rain -> soft diffused broad sky glare; night -> cool delicate moonlight glint.
    vec3 halfVec = normalize(sunDir + viewDir);
    float ndothMacro = max(dot(sunNormal, halfVec), 0.0);
    float ndothGlint = max(dot(glintNormal, halfVec), 1e-5);

    // Near noon the sun stands almost behind the viewer and every gentle swell mirrors it: hold
    // the broad glare below the bloom threshold so only ripple crests sparkle.
    float specRough = uGlareRoughness;
    float softRough = clamp(uGlareRoughness * 2.6, 0.14, 0.42);
    float ggxRippleRibbon = ggxDistribution(ndothMacro, specRough) * ${f(WG.ribbonGain)};
    float ggxSoftSheen    = ggxDistribution(ndothMacro, softRough) * (${f(WG.sheenGain)} + uCloudCover * 0.014);
    // Calm swells stay transparent; ripple slope (rings, wakes, splashes) drives the glare.
    float rippleSpecGain  = ${f(WG.calmSpecFloor)} + smoothstep(0.010, 0.32, sunSlope) * 1.60;
    vec3 directTint = mix(uSunColor, uSkyReflectColor, uCloudCover * 0.55);
    vec3 liquidSpec = directTint * min(
      mix(2.8, ${f(WG.highSunSpecCap)}, highSun),
      (ggxRippleRibbon * uDirectLightStrength + ggxSoftSheen * (0.45 + 0.55 * uDirectLightStrength))
        * rippleSpecGain
        * canopyLightMask
    );

    // Broad overcast/rainy sky-glare sheen on ripple ridges even when direct sunlight is blocked.
    float diffusedGlare = smoothstep(0.015, 0.24, sheenSlope + sheenTotal * 0.35)
                        * uCloudCover
                        * (0.11 + fresnel * 0.42);
    liquidSpec += uSkyReflectColor * diffusedGlare * (0.55 + 0.45 * skyOpen);

    // Lightning flash sharp water-crest glare!
    if (uLightningFlash > 0.005) {
      float flashGlare = (0.14 + sheenSlope * 1.55 + sheenTotal * 0.65) * uLightningFlash;
      liquidSpec += lightningTint * flashGlare * 0.95;
    }

    // Razor-sharp continuous capillary diamond glints (HDR spikes > 1.1 trigger selective bloom!).
    float glintRough = clamp(uGlareRoughness * 0.42, 0.018, 0.068);
    float ggxNeedle = ggxDistribution(ndothGlint, glintRough) * ${f(WG.needleGain)};
    float sharpCrestPinpoint = pow(ndothGlint, mix(${f(WG.pinpointExponent)}, 95.0, uCloudCover)) * (${f(WG.pinpointGain)} * (1.0 - uCloudCover * 0.72));
    float glitterMask = (${f(WG.calmGlitterFloor)} + smoothstep(0.012, 0.28, sunSlope) * 0.90 + smoothstep(0.03, 0.16, sunTotal) * ${f(WG.swellGlitterGain)})
                      * canopyLightMask
                      * uGlitterStrength
                      * (0.25 + 0.75 * uDirectLightStrength);
    vec3 sparkleTint = mix(uSunColor, vec3(1.0, 0.99, 0.95), 0.42);
    vec3 diamondGlitter = sparkleTint * min(${f(WG.glitterCap)}, (ggxNeedle + sharpCrestPinpoint * 0.6) * glitterMask);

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
    // The lit-up leaves outshine the dark floor below them: crimson and gold, never pink (blossoms
    // take its colours away evenly, or they would turn orange). On a koi a
    // reflection only ever adds its light: anything darker than the skin looks like dirt on it.
    vec3 outshone = SEASON(vec3(0.4, 0.76, 0.86), vec3(0.6, 0.68, 0.74));
    if (uWinterMix > 0.0) outshone = mix(outshone, vec3(0.6, 0.66, 0.7), uWinterMix);
    color *= 1.0 - outshone * (uLampWarmth * smoothstep(0.0, ${f(WM.cover)}, mirrored.r) * (1.0 - koi));
    color += blossom * (mirroredBough * ${f(SM.sheen)});
    color += mirrored + liquidSpec + diamondGlitter + meniscusRim + ringGlare;

    gl_FragColor = vec4(color, 1.0);
  }
`;

/**
 * Photorealistic interactive water surface mesh at y = 0.
 * Combines Scharr-filtered normals from `RippleSimulation` with the breeze's ripples of `WaterWaves`,
 * chromatic-dispersion refraction, subsurface jade scatter, the overhead light on ripple crests,
 * the garden above mirrored along each pixel's true line of sight, Schlick Fresnel reflection of a
 * seamlessly tileable 1024x1024 sky/cloud dome + perimeter canopy framing, weather/time-responsive GGX
 * specular glare, and HDR micro-facet diamond sun/moon glitter.
 */
export class WaterSurface {
  public readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly envReflectTexture: THREE.Texture;
  private gardenAboveTexture: THREE.Texture;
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
    season: PondSeason,
    overheadLight: OverheadLightUniforms,
    noiseTexture: THREE.Texture,
    waves: THREE.Texture,
    rainRings: RainRingUniforms,
    sharedCloudOffset: THREE.Vector2 = new THREE.Vector2(),
    sharedEnvOffset: THREE.Vector2 = new THREE.Vector2(),
  ) {
    const geometry = new THREE.PlaneGeometry(width, height, 1, 1);
    geometry.rotateX(-Math.PI / 2);

    this.envReflectTexture = this.createGardenCanopyReflectionMap();
    this.gardenAboveTexture = createGardenAboveTexture(season);

    this.material = new THREE.ShaderMaterial({
      vertexShader: WATER_VERTEX,
      fragmentShader: WATER_FRAGMENT,
      defines: { RIPPLE_DERIV: 0 },
      uniforms: {
        uUnderwaterMap: { value: underwaterTexture },
        uRippleMap: { value: rippleTexture },
        uRippleDeriv: { value: null },
        uEnvReflectMap: { value: this.envReflectTexture },
        uGardenAbove: { value: this.gardenAboveTexture },
        uCrownBlue: { value: new THREE.Vector2(...CROWN_BLUE[season]) },
        uSakuraMix: { value: season === 'sakura' ? 1 : 0 },
        uWinterMix: { value: season === 'winter' ? 1 : 0 },
        uAutumnMix: { value: season === 'autumn' ? 1 : 0 },
        uWaves: { value: waves },
        ...rainRings,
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
        // Continuously dt-integrated drift offsets (shared with PondEngine / PondBed) so
        // changing wind/weather never causes UV/phase jumps or seams.
        uEnvOffset: { value: sharedEnvOffset },
        uCloudOffset: { value: sharedCloudOffset },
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

  /** Other trees over the pond; their light follows with `AtmosphereState.sakuraMix` and `winterMix`. */
  public setSeason(season: PondSeason): void {
    this.gardenAboveTexture.dispose();
    this.gardenAboveTexture = createGardenAboveTexture(season);
    this.material.uniforms.uGardenAbove.value = this.gardenAboveTexture;
    (this.material.uniforms.uCrownBlue.value as THREE.Vector2).set(...CROWN_BLUE[season]);
  }

  public setUnderwaterTexture(texture: THREE.Texture): void {
    this.material.uniforms.uUnderwaterMap.value = texture;
  }

  public update(
    elapsedTime: number,
    rippleTexture: THREE.Texture,
    lightningFlash = 0,
  ): void {
    this.material.uniforms.uTime.value = elapsedTime;
    this.material.uniforms.uRippleMap.value = rippleTexture;
    this.material.uniforms.uLightningFlash.value = lightningFlash;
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
      u.uSakuraMix.value = atm.sakuraMix;
      u.uWinterMix.value = atm.winterMix;
      u.uAutumnMix.value = atm.autumnMix;
    }
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.envReflectTexture.dispose();
    this.gardenAboveTexture.dispose();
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
    const size = 512;
    const scale = size / 1024;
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
      const r = (115 + rand() * 195) * scale;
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
      const r = (68 + rand() * 115) * scale;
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
