import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f, OVERHEAD_LIGHT_GLSL } from '../utils/overheadLightGlsl';
import { SNOW_GLSL, SNOW_GLOW } from '../utils/snowShadingGlsl';
import { CELL_HASH_GLSL } from '../utils/underwaterShadingGlsl';
import { DOME, EDGE, REACH } from './dropField';

const { fog: FOG, frost: FROST, snow: SNOW, icicles: ICE } = POND_CONFIG.glass.winter;
const WINTER = POND_CONFIG.winter;

/**
 * For `PANE_FRAGMENT`: the picture through a fogged-up window. Fine drops scatter the light: what
 * still comes straight through is sharp, the rest is a blur, some of it from far around, under a
 * veil of the light outside.
 */
export const FOG_GLSL = /* glsl */ `
  // Four places (a, b) and their weight (that of a) that give a cubic B-spline: no diamonds, no steps.
  void spline(vec2 at, vec2 size, out vec2 a, out vec2 b, out vec2 g0) {
    vec2 p = at * size - 0.5;
    vec2 i = floor(p);
    vec2 t = p - i;
    vec2 t2 = t * t;
    vec2 t3 = t2 * t;
    vec2 w0 = (1.0 - 3.0 * t + 3.0 * t2 - t3) / 6.0;
    vec2 w1 = (4.0 - 6.0 * t2 + 3.0 * t3) / 6.0;
    vec2 w3 = t3 / 6.0;
    g0 = w0 + w1;
    a = (i - 0.5 + w1 / g0) / size;
    b = (i + 1.5 + w3 / (1.0 - g0)) / size;
  }

  float fogAt(vec2 at) {
    vec2 a, b, g0;
    spline(at, vec2(textureSize(uFog, 0)), a, b, g0);
    return mix(
      mix(texture(uFog, b).r, texture(uFog, vec2(a.x, b.y)).r, g0.x),
      mix(texture(uFog, vec2(b.x, a.y)).r, texture(uFog, a).r, g0.x), g0.y);
  }

  // The small picture at one of its mip levels.
  vec3 softView(vec2 at, float level) {
    vec2 a, b, g0;
    spline(at, vec2(textureSize(uView, int(level))), a, b, g0);
    vec2 g1 = 1.0 - g0;
    return (textureLod(uView, vec2(a.x, a.y), level).rgb * g0.x + textureLod(uView, vec2(b.x, a.y), level).rgb * g1.x) * g0.y
      + (textureLod(uView, vec2(a.x, b.y), level).rgb * g0.x + textureLod(uView, vec2(b.x, b.y), level).rgb * g1.x) * g1.y;
  }

  // The grid it is kept on is coarser than the edge of a wiped lane: that is as sharp as skin on
  // glass, and made of single droplets, there or gone.
  float crisp(vec2 at, vec2 mm, float thick) {
    vec2 o = 1.5 / vec2(textureSize(uFog, 0));
    vec4 round = vec4(texture(uFog, at + vec2(o.x, 0.0)).r, texture(uFog, at - vec2(o.x, 0.0)).r,
      texture(uFog, at + vec2(0.0, o.y)).r, texture(uFog, at - vec2(0.0, o.y)).r);
    float over = thick - dot(round, vec4(0.25));
    float grit = texture(uDroplets, vec2(mm.y, mm.x) / ${f(FOG.droplets.tile)} + 0.37).b - 0.5;
    float drawn = thick + over * ${f(FOG.crisp)} + grit * min(abs(over) * 3.0, 0.16);
    // Never clearer or thicker than what lies round it, or an old track keeps a dark outline as it fogs up.
    return clamp(drawn, min(thick, min(min(round.x, round.y), min(round.z, round.w))), max(thick, max(max(round.x, round.y), max(round.z, round.w))));
  }

  // Every droplet is a lens of its own, far too small to show a picture: together they give a smooth,
  // soft blur of all that lies behind them, and up close a fine beading, dark above, light below.
  // "open": 0 where snow lies against the glass.
  vec3 throughFog(vec3 sharp, float open, vec2 mm) {
    vec2 at = vec2(vUv.x, 1.0 - vUv.y);
    float thick = crisp(at, mm, fogAt(at)) * uFogged;
    // Fog blurs what lies behind the glass, not the ice and the snow that touch it.
    thick *= 1.0 - 0.8 * smoothstep(${f(EDGE * 0.6)}, ${f(EDGE * 1.3)}, texture(uDrops, vUv).b);
    thick *= mix(${f(SNOW.veiled)}, 1.0, open);
    vec4 crust = vec4(1.0, 0.0, 0.5, 0.5);
    float ice = 0.0;
    float film = 0.0;
    if (uFrost > 0.0) {
      // What fingers have thawed goes from the thinnest needles on.
      float left = texture(uFog, at).g;
      crust = texture(uCrystals, at);
      float came = smoothstep(crust.r - 0.012, crust.r + 0.03, uFrost);
      ice = came * smoothstep(0.02, 0.45, crust.g - 1.15 * (1.0 - left));
      // Ice draws the damp out of the air round it: no droplets stand between its needles.
      // Between them the finest crystals make a white breath on the glass.
      vec4 round = textureLod(uCrystals, at, 3.0);
      film = smoothstep(0.03, 0.42, round.g) * smoothstep(round.r - 0.2, round.r + 0.05, uFrost) * left;
      thick *= 1.0 - 0.9 * film;
    }
    if (thick < 0.004 && film <= 0.0 && ice <= 0.0) return sharp;
    vec4 bead = texture(uDroplets, vec2(mm.x, -mm.y) / ${f(FOG.droplets.tile)});
    float hidden = 1.0 - exp(-${f(FOG.hides)} * thick);
    vec3 near = mix(softView(vUv, ${f(FOG.blur[0])}), softView(vUv, ${f(FOG.blur[1])}), smoothstep(0.3, 1.0, thick));
    vec3 far = softView(vUv, ${f(FOG.blurFar)});
    vec3 soft = mix(near, far, ${f(FOG.far)});
    soft = mix(soft, uFogLight, thick * ${f(FOG.veil)});

    // There from a certain thickness on: at the edge of a wiped lane whole droplets are missing.
    float there = bead.b * smoothstep(bead.a - 0.05, bead.a + 0.05, thick);
    vec2 lean = bead.rg * 2.0 - 1.0; // y down the pane
    vec3 shown = textureLod(uView, vUv - vec2(lean.x * uPane.y / uPane.x, -lean.y) * ${f(FOG.droplets.bend)}, 3.0).rgb;
    shown = mix(mix(soft, shown, 0.35), uFogLight, thick * ${f(FOG.veil)} * 0.35);
    float light = lean.y;
    shown *= 1.0 + ${f(FOG.droplets.shade)} * min(light, 0.0);
    shown += (uFogLight * 0.6 + soft * 0.4) * ${f(FOG.droplets.gleam)} * max(light, 0.0) * max(light, 0.0);
    vec3 color = mix(mix(sharp, soft, hidden), shown, there);
    if (film > 0.0 || ice > 0.0) {
      // Fine ridges of clear ice, white where they are many: the light behind them, scattered, and
      // that of moon and lanterns on their flanks.
      vec2 flank = crust.ba * 2.0 - 1.0;
      float toLight = dot(flank, vec2(-0.5, -0.87));
      vec3 glow = mix(near, far, 0.6);
      // White ice before white snow: only its shimmer is left.
      float seen = mix(${f(FROST.onSnow)}, 1.0, open);
      color = mix(color, glow * 0.45 + far * 0.2 + uFrostLight * 0.7, film * ${f(FROST.veil)} * seen);
      // Thin ice is a grey breath; thick crystals stand out, bright on the side that faces the light.
      float lit = pow(clamp(0.5 + 0.55 * toLight, 1e-4, 1.0), 1.4);
      vec3 crystal = glow * 0.7 + uFrostLight * (0.22 + (0.5 + ${f(FROST.bright)} * crust.g * crust.g) * (0.3 + 1.5 * lit));
      // Here and there a facet flashes.
      float glint = texture(uNoiseTex, mm / 9.0).r * texture(uNoiseTex, mm / 5.3 + 0.4).b;
      crystal += uFrostLight * 6.0 * smoothstep(0.4, 0.6, glint) * max(toLight, 0.0) * crust.g;
      color = mix(color, crystal, ice * (0.3 + 0.7 * min(crust.g * 1.6, 1.0)) * seen);
    }
    return color;
  }
`;

// ---- Ice, into the drop map ---------------------------------------------------------------------

/** One icicle: its field and the cube of its height, for the drop map's third and fourth channel. */
export const ICICLE_VERTEX = /* glsl */ `
  attribute vec4 aRoot; // x of its middle, length, half width at the root and at the tip (mm)
  attribute vec3 aGrown; // how far it leans per mm, its own number (0..1), size of the pane
  attribute vec4 aCut;  // a piece snapped off: from where on (mm; 0: whole), how far it has come, how it is turned
  uniform vec2 uPane;   // mm
  varying vec2 vAt;     // from its root (mm)
  flat varying vec4 vRoot;
  flat varying vec3 vGrown;
  flat varying float vFrom;
  void main() {
    vRoot = aRoot;
    vFrom = aCut.x;
    vGrown = aGrown;
    float wide = (aRoot.z * 1.75 + 0.6 * aGrown.z) * ${f(REACH)};
    vAt.x = position.x * wide + (position.y * 0.5 + 0.5) * aRoot.y * aGrown.x;
    vAt.y = mix(aCut.x > 0.0 ? aCut.x - 1.5 : -1.0, aRoot.y + aRoot.w * ${f(REACH)}, position.y * 0.5 + 0.5);
    vec2 middle = vec2(0.0, 0.5 * (aCut.x + aRoot.y));
    vec2 off = vAt - middle;
    float c = cos(aCut.w);
    float s = sin(aCut.w);
    vec2 at = (vec2(aRoot.x, 0.0) + middle + aCut.yz + vec2(off.x * c - off.y * s, off.x * s + off.y * c)) / uPane;
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
  }
`;

export const ICICLE_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vAt;
  flat varying vec4 vRoot;
  flat varying vec3 vGrown;
  flat varying float vFrom;
  void main() {
    float down = max(vAt.y, 0.0);
    float share = clamp(down / vRoot.y, 0.0, 1.0);
    float size = vGrown.z;
    float mark = vGrown.y * 40.0;
    // Water that froze on its way down: rings, never quite even, and a root that widens into the sheet.
    float wide = mix(vRoot.z, vRoot.w, pow(max(share, 1.0e-5), 0.8)) + vRoot.z * 0.6 * exp(-down / (1.9 * size));
    float turn = down / size;
    float ring = sin(turn * ${f((2 * Math.PI) / ICE.ringLength)} + mark + 1.6 * sin(turn * 0.83 + mark)) + 0.6 * sin(turn * 1.31 + mark * 2.0);
    wide *= 1.0 + ${f(ICE.rings)} * ring * smoothstep(0.0, 5.0, turn) * (1.0 - 0.5 * share);
    float middle = vGrown.x * down + (sin(turn * 0.36 + mark) - sin(mark)) * 0.16 * size * share;
    float across = vAt.x - middle;
    float past = max(vAt.y - vRoot.y, 0.0);
    float r2 = (across * across + past * past) / (wide * wide);
    if (vFrom > 0.0) {
      // Where it has snapped off: a slanting, splintered break.
      float chip = abs(fract(across / size * 1.3 + mark) - 0.5) * 0.9 + abs(fract(across / size * 3.1 + mark * 1.7) - 0.5) * 0.45;
      float above = max(vFrom - vAt.y + across * 0.7 + chip * size, 0.0);
      r2 += 14.0 * above * above / (wide * wide);
    }
    float field = max(1.0 - r2 * ${f(1 / REACH ** 2)}, 0.0);
    // Round like a candle, with a flat or two along it.
    float height = 2.0 * wide * sqrt(max(${f(DOME ** 2)} - r2, 0.0)) * (0.92 + 0.08 * sin(across / wide * 5.0 + mark));
    gl_FragColor = vec4(0.0, 0.0, field * field, height * height * height);
  }
`;

/** The sheet of ice under the upper frame. */
export const ICE_SHEET_VERTEX = /* glsl */ `
  attribute float aDepth; // mm
  uniform vec2 uPane;
  varying vec2 vMm;
  varying float vDepth;
  void main() {
    vMm = position.xy;
    vDepth = aDepth;
    vec2 at = position.xy / uPane;
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
  }
`;

export const ICE_SHEET_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uNoiseTex;
  varying vec2 vMm;
  varying float vDepth;
  void main() {
    float down = max(vMm.y, 0.0) / max(vDepth, 0.05);
    float r2 = down * down;
    float field = max(1.0 - r2 * ${f(1 / REACH ** 2)}, 0.0);
    // It ran down as water and froze in folds.
    float fold = texture2D(uNoiseTex, vec2(vMm.x / 120.0, vMm.y / 260.0)).g * 0.7 + texture2D(uNoiseTex, vec2(vMm.x / 83.0, vMm.y / 70.0) + 0.2).b * 0.3;
    float height = 2.0 * min(vDepth, 3.0) * (0.55 + 0.4 * fold) * sqrt(max(${f(DOME ** 2)} - r2, 0.0));
    gl_FragColor = vec4(0.0, 0.0, field * field, height * height * height);
  }
`;

// ---- What lies outside the window, into the picture -----------------------------------------------

/** For all of it: positions in mm on the pane. */
export const OUTSIDE_VERTEX = /* glsl */ `
  uniform vec2 uPane;
  varying vec2 vMm;
  varying vec2 vUv;
  void main() {
    vMm = position.xy;
    vec2 at = position.xy / uPane;
    vUv = vec2(at.x, 1.0 - at.y);
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
  }
`;

/**
 * The ice, seen: a thick clear lens in front of the garden, dark and glassy in the shaft, bright
 * along its edges, with a thin line of light down it, milky where it hangs from the frame.
 */
export const ICE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uDrops;
  uniform sampler2D uView;
  uniform sampler2D uNoiseTex;
  uniform vec2 uTexel;    // of the drop map
  uniform vec2 uPane;     // mm
  uniform vec2 uMapPerMm;
  uniform float uReach;
  uniform float uMelt;    // how wet it is (0..1)
  uniform float uSize;    // of the pane
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform vec3 uSky;
  varying vec2 vMm;
  varying vec2 vUv;
  ${OVERHEAD_LIGHT_GLSL}
  ${CELL_HASH_GLSL}
  ${SNOW_GLSL}

  vec2 ice(vec2 at) {
    vec2 map = texture2D(uDrops, at).ba;
    return vec2(map.r, map.g > 0.0 ? 0.5 * pow(max(map.g, 1.0e-12), 1.0 / 3.0) : 0.0);
  }

  void main() {
    vec2 here = ice(vUv);
    if (here.r < ${f(EDGE * 0.5)}) discard;
    vec2 e = ice(vUv + vec2(uTexel.x, 0.0));
    vec2 w = ice(vUv - vec2(uTexel.x, 0.0));
    vec2 n = ice(vUv + vec2(0.0, uTexel.y));
    vec2 s = ice(vUv - vec2(0.0, uTexel.y));
    float soft = max(length(vec2(e.r - w.r, n.r - s.r)) * 0.5 / uMapPerMm.y, 0.002);
    float solid = smoothstep(${f(EDGE)} - soft, ${f(EDGE)} + soft, here.r);
    if (solid <= 0.0) discard;

    vec2 slope = vec2(e.g - w.g, n.g - s.g) * (0.5 * uMapPerMm.x);
    vec2 mm = vMm / uSize;
    // Its skin is a little uneven.
    slope += (texture2D(uNoiseTex, mm / vec2(17.0, 33.0)).ga - 0.5) * 0.18;
    float steep = length(slope);
    vec2 toMiddle = slope / max(steep, 1.0e-4);
    vec3 normal = normalize(vec3(-slope, 1.0));

    // Light goes in on one side and out on the other, bent twice toward the thick of it.
    float sinIn = steep / sqrt(1.0 + steep * steep);
    float bend = tan(min(2.0 * (asin(sinIn) - asin(sinIn / ${f(ICE.refraction)})), 1.25));
    vec2 seen = vUv + toMiddle * vec2(min(uPane.y / uPane.x, 1.15), 1.0) * (bend * uReach * ${f(ICE.shift)});
    vec3 color = texture2DLodEXT(uView, seen, 1.6 + 1.5 * sinIn).rgb;
    float thick = here.g / uSize;
    color *= exp(-vec3(0.2, 0.09, 0.06) * thick);

    // Air frozen in as the ice grew: pale threads in its core, along the way the water took.
    vec3 lit = snowLight(vec3(0.0, 0.35, 0.94), 0.35, uAmbient, uSun, 1.0, ${SNOW_GLOW});
    float thread = texture2D(uNoiseTex, vec2(mm.x / 13.0, mm.y / 95.0)).b * 0.65 + texture2D(uNoiseTex, vec2(mm.x / 7.0, mm.y / 41.0) + 0.3).b * 0.35;
    // (In the shafts only: in the sheet above them they would stand side by side like a barcode.)
    float shaft = smoothstep(${f(ICE.sheet * 1.1)}, ${f(ICE.sheet * 2.4)}, mm.y);
    float air = smoothstep(0.52, 0.78, thread) * smoothstep(0.25, 1.0, thick) * shaft * ${f(ICE.streaks)};
    // (Turned against each other, or the squares of the noise show.)
    float cloud = 0.5 * (texture2D(uNoiseTex, mat2(0.829, 0.559, -0.559, 0.829) * mm / 37.0 + 0.7).g + texture2D(uNoiseTex, mat2(0.454, -0.891, 0.891, 0.454) * mm / 19.0).b);
    float milk = (1.0 - smoothstep(1.0, 8.0 + 5.0 * cloud, mm.y)) * smoothstep(0.1, 0.9, cloud) * ${f(ICE.milk)} * smoothstep(0.0, 0.8, thick);
    color = mix(color, lit * (0.72 + 0.28 * normal.y), clamp(air + milk, 0.0, 0.85));

    // Its edges mirror the sky, and a narrow light runs down it.
    float graze = clamp(1.0 - normal.z, 0.0, 1.0);
    vec3 shine = uAmbient * 0.62 + uSun * 0.2 + uSky * 0.09;
    color += shine * ${f(ICE.rim)} * pow(max(graze * 1.55, 1.0e-5), ${f(ICE.rimSharpness)});
    float facing = max(dot(normal, normalize(vec3(-0.42, 0.3, 0.86))), 1.0e-5);
    float back = max(dot(normal, normalize(vec3(0.62, -0.1, 0.78))), 1.0e-5);
    float gloss = mix(60.0, 130.0, uMelt);
    color += shine * ${f(ICE.line)} * (pow(facing, gloss) * 1.7 + pow(back, 42.0) * 0.22);
    gl_FragColor = vec4(color, solid);
  }
`;

/** A drop that has let go of its icicle: in the picture for a few frames, drawn out by its speed. */
export const FALLING_VERTEX = /* glsl */ `
  attribute vec4 aDrop; // middle (mm), radius, half length of its streak
  uniform vec2 uPane;
  varying vec2 vAt;
  varying vec2 vUv;
  flat varying vec2 vSize;
  void main() {
    vSize = aDrop.zw;
    vAt = position.xy * vec2(aDrop.z, aDrop.z + aDrop.w);
    vec2 at = (aDrop.xy + vAt) / uPane;
    vUv = vec2(at.x, 1.0 - at.y);
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
  }
`;

export const FALLING_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uView;
  uniform vec3 uAmbient;
  varying vec2 vAt;
  varying vec2 vUv;
  flat varying vec2 vSize;
  void main() {
    float along = max(abs(vAt.y) - vSize.y, 0.0);
    float r = length(vec2(vAt.x, along)) / vSize.x;
    if (r >= 1.0) discard;
    // Over the time of one picture it is in many places: each gets a little of it.
    float share = clamp(1.6 * vSize.x / (vSize.x + vSize.y), 0.0, 1.0);
    vec3 color = texture2DLodEXT(uView, vec2(vUv.x, 1.0 - vUv.y), 3.0).rgb;
    color = mix(color, uAmbient * 0.55, smoothstep(0.35, 0.95, r) * 0.7);
    gl_FragColor = vec4(color, (1.0 - smoothstep(0.75, 1.0, r)) * share);
  }
`;

/** Snow on the frame: `aDepth` is how far a point lies inside its outline when it is as deep as can be. */
export const SNOW_VERTEX = /* glsl */ `
  uniform vec2 uPane;
  varying vec2 vMm;
  void main() {
    vMm = position.xy;
    vec2 at = position.xy / uPane;
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
  }
`;

/** Packed snow against the glass, for all of it that `WindowSnow` draws. Needs `uNoiseTex`, `uAmbient` and `uSun`. */
const PACKED_SNOW_GLSL = /* glsl */ `
  ${OVERHEAD_LIGHT_GLSL}
  ${CELL_HASH_GLSL}
  ${SNOW_GLSL}

  // Lumps (mm) that shape its outline and its surface: x large ones, y all of them, z only the grain.
  // (Turned against each other, or the squares of the noise show.)
  vec3 lumps(vec2 mm) {
    vec2 a = mat2(0.829, 0.559, -0.559, 0.829) * mm;
    vec2 b = mat2(0.454, -0.891, 0.891, 0.454) * mm;
    vec4 broad = texture2D(uNoiseTex, a / 57.0);
    vec4 mid = texture2D(uNoiseTex, b / 23.0 + vec2(0.37, 0.11));
    vec4 fine = texture2D(uNoiseTex, a / 8.5 + vec2(0.13, 0.71));
    float large = (broad.g - 0.5) * ${f(SNOW.lumps)} + (mid.g - 0.5) * ${f(SNOW.lumps * 0.42)};
    float small = (mid.b - 0.5) * ${f(SNOW.crumbs)} + (fine.g - 0.5) * ${f(SNOW.crumbs * 0.55)} + (fine.b - 0.5) * ${f(SNOW.crumbs * 0.4)};
    return vec3(large, large + small, fine.b - 0.5);
  }

  // Packed snow that breaks parts along short cracks that meet in corners (mm).
  float cracks(vec2 mm) {
    float wide = texture2D(uNoiseTex, mat2(0.829, 0.559, -0.559, 0.829) * mm / 27.0 + vec2(0.61, 0.27)).g - 0.5;
    float close = texture2D(uNoiseTex, mat2(0.454, -0.891, 0.891, 0.454) * mm / 13.0 + vec2(0.2, 0.83)).g - 0.5;
    // Blunt corners: a sharp one would leave threads of snow standing.
    return (0.12 - sqrt(wide * wide + 0.0018)) * 6.0 + (0.12 - sqrt(close * close + 0.003)) * 3.0;
  }

  // It faces the viewer, away from the sky: it is lit by what comes over its crest and through it, and
  // that light has no hard edge. Deep inside it is bluer, and by night the lanterns reach only its rim.
  vec3 windowSnow(vec3 n, vec3 sunDir, float open, float deep) {
    vec3 up = normalize(n + vec3(0.0, ${f(SNOW.lift)}, 0.0));
    float wrap = mix(${f(SNOW.through)}, 1.0, smoothstep(-0.35, 1.0, dot(up, sunDir)));
    vec3 col = snowLight(up, wrap, uAmbient, uSun, open, ${SNOW_GLOW});
    return col * mix(vec3(1.0), vec3(0.56, 0.78, 0.98), uNight * (0.35 + 0.65 * deep));
  }

  // Its surface at a point (mm) "deep" inside, "lies" mm behind its rim; "grow": which way it gets deeper;
  // "grain": how much of its grain is seen (1: all).
  vec3 packedSnow(vec2 mm, vec3 here, vec2 grow, float deep, float lies, float grain, vec3 sunDir) {
    const float STEP = 0.34;
    vec3 east = lumps(mm + vec2(STEP, 0.0)) * grain;
    vec3 south = lumps(mm + vec2(0.0, STEP)) * grain;
    vec2 rough = vec2(east.y - here.y, south.y - here.y) / STEP;
    vec2 rolls = vec2(east.x - here.x, south.x - here.x) / STEP;
    // A round lip over the glass, behind it rolling, packed snow.
    float lip = clamp(lies / ${f(SNOW.lip)}, 0.0, 1.0);
    float rise = (1.0 - lip) / sqrt(max(1.0 - (1.0 - lip) * (1.0 - lip), 0.05)) * ${f(SNOW.lipRise)};
    float body = smoothstep(2.0, 14.0, deep);
    vec2 slope = (grow + rolls + rough * 0.25) * rise + rolls * (${f(SNOW.relief)} * (1.0 - 0.72 * body)) + rough * ${f(SNOW.grain)} + grow * 0.22 * (1.0 - smoothstep(2.0, 7.0, deep));
    vec3 n = normalize(vec3(-slope.x, slope.y, 1.0));

    // Pressed against the glass it lies in its own shade; its crest and its thin rim have the light.
    float inside = 1.0 - exp(-deep / 4.0);
    vec3 col = windowSnow(n, sunDir, 1.0 - 0.2 * inside, inside);
    col += (uAmbient * 0.5 + uSun * 0.3) * vec3(0.9, 0.97, 1.05) * exp(-deep / 0.9) * ${f(SNOW.rim)};
    // The sky falls on the crest of a drift and shines a little way into it; below, it leans on the glass in its own shade.
    float crest = smoothstep(0.2, 0.9, grow.y);
    col *= 1.0 + ${f(SNOW.crest)} * crest * exp(-deep / ${f(SNOW.crestReach)});
    col *= mix(vec3(1.0), vec3(${SNOW.shade.map(f).join(', ')}), 1.0 - exp(-max(deep - 1.5, 0.0) / ${f(SNOW.shadeReach)}));
    // Flakes and crumbs pressed flat against the glass, and the hollows between them.
    float flakes = texture2D(uNoiseTex, mat2(0.454, -0.891, 0.891, 0.454) * mm / 6.1 + 0.3).b - 0.5;
    col *= 1.0 - vec3(${WINTER.caps.pits.map(f).join(', ')}) * clamp(-(here.z + flakes) * 1.5, 0.0, 1.0) * ${f(SNOW.pits)} * grain * (1.0 - 0.6 * body);
    col += snowSparkle(mm * 0.034, n.xzy, vec3(0.0, 1.0, 0.0), sunDir.xzy) * (uSun * 0.6 + uLampColor * (uLampLevel * ${f(WINTER.snow.sparkleLamp)}));
    return col;
  }
`;

export const SNOW_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uNoiseTex;
  uniform float uRetreat;  // mm it lies back while another season comes or goes
  uniform float uSize;     // of the pane
  uniform float uPixel;    // mm
  uniform vec2 uPane;
  uniform sampler2D uDrops;
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform sampler2D uWorn; // SnowField: r how deep this lies in the snow (mm), g how broken it is, b crushed snow on the glass
  uniform vec2 uWornSize;  // mm on a phone
  varying vec2 vMm;
  ${PACKED_SNOW_GLSL}
  void main() {
    vec2 mm = vMm / uSize;
    vec2 at = mm / uWornSize;
    vec4 worn = texture2D(uWorn, at);
    if (worn.r - uRetreat < ${f(-(SNOW.stuckReach + (SNOW.lumps + SNOW.crumbs) * 0.8))} && worn.b <= 0.0) discard;
    vec2 e = ${f(SNOW.brush.cell)} / uWornSize;
    vec2 grow = vec2(
      texture2D(uWorn, at + vec2(e.x, 0.0)).r - texture2D(uWorn, at - vec2(e.x, 0.0)).r,
      texture2D(uWorn, at + vec2(0.0, e.y)).r - texture2D(uWorn, at - vec2(0.0, e.y)).r) * ${f(0.5 / SNOW.brush.cell)};
    vec3 here = lumps(mm);
    // Packed snow does not part along a clean line: it breaks off in lumps and corners.
    float torn = smoothstep(0.5, 1.0, worn.g);
    // Where flakes come to rest on it, its crest is soft.
    float soft = smoothstep(0.45, 0.95, grow.y) * (1.0 - smoothstep(0.1, 0.4, worn.g));
    float deep = worn.r - uRetreat + here.y * (1.0 - ${f(SNOW.softCrest)} * soft) + torn * (cracks(mm) - here.x * 0.6 - here.y * 0.3);
    vec3 sunDir = slantedSun(uShadowDir);
    float wiped = smoothstep(0.2, 0.8, worn.g) * (1.0 - smoothstep(-1.2, 0.4, worn.r));
    // Only at the very rim do cracks go right through. Further in there is more snow behind them, so there
    // they are soft grooves in its shade: a hole would show fogged-up glass, like flat grey chips.
    float behind = worn.r - uRetreat - ${f(SNOW.brush.behind)} + here.y * 0.6;
    float groove = torn * smoothstep(0.0, 1.6, behind - deep);
    deep = mix(deep, max(deep, behind), min(torn * 4.0, 1.0));
    // Snow that has been moved holds together: its rough edge neither leaves scraps hovering beside it nor
    // tears holes into a heap that has just come to lie.
    float lies = worn.r - uRetreat;
    float close = max(lies, (lies + mix(${f(SNOW.brush.ragged[0])}, ${f(SNOW.brush.ragged[1])}, torn)) * 1.5);
    deep = mix(deep, clamp(deep, min(lies, lies * 1.4 - ${f(SNOW.brush.ragged[2])}), close), min(worn.g * 6.0, 1.0));
    if (deep < 0.0 && worn.b > 0.0) {
      // Crushed snow that the finger has smeared over the glass: a thin, grainy film in streaks that melts away.
      float grit = texture2D(uNoiseTex, mat2(0.829, 0.559, -0.559, 0.829) * mm / 11.0).b * 0.5 + texture2D(uNoiseTex, mat2(0.454, -0.891, 0.891, 0.454) * mm / 7.0).b * 0.5;
      float smear = smoothstep(0.05, 0.95, worn.b) * (0.62 + 0.38 * smoothstep(0.3, 0.7, grit)) * ${f(SNOW.brush.smearCover)};
      if (smear > 0.01) {
        vec3 n = normalize(vec3((grit - 0.5) * 1.2, 0.35, 1.0));
        gl_FragColor = vec4(windowSnow(n, sunDir, 1.0, 0.0) * 0.92, smear);
        return;
      }
    }

    if (deep < 0.0) {
      // Flakes that the wind has stuck to the glass, fewer the farther from the rim.
      float far = -deep / ${f(SNOW.stuckReach)} + 0.75 * wiped;
      if (far >= 1.0) discard;
      vec2 cell = floor(mm / ${f(SNOW.stuckCell)});
      vec2 dice = hash22(cell);
      vec2 other = hash22(cell + 87.0);
      // They cling where others cling already: in swarms, with bare glass between.
      float swarm = texture2D(uNoiseTex, mm / 31.0 + 0.6).b;
      if (dice.x < 0.42 + 0.75 * sqrt(far) - 0.6 * (swarm - 0.5)) discard;
      // None on the ice under the upper frame: it is wet.
      if (texture2D(uDrops, vec2(vMm.x, uPane.y - vMm.y) / uPane).b > ${f(EDGE * 0.4)}) discard;
      float r = mix(0.12, 0.42, other.x * other.x * other.x) * (1.0 - 0.5 * far) * ${f(SNOW.stuckCell)};
      vec2 off = mm - (cell + 0.5 + (vec2(dice.y, other.y) - 0.5) * 0.4) * ${f(SNOW.stuckCell)};
      // Broken crystals, each lying its own way: long one way, short the other, ragged all round.
      float c = cos(other.y * 6.2832);
      float s = sin(other.y * 6.2832);
      vec2 own = vec2(off.x * c + off.y * s, (off.y * c - off.x * s) * mix(1.0, 2.1, dice.y));
      float d = length(own) + here.z * 0.6 + (texture2D(uNoiseTex, mm / 3.7).a - 0.5) * 0.5;
      float cover = 1.0 - smoothstep(r - 0.14 - uPixel / uSize, r + uPixel / uSize, d);
      if (cover <= 0.0) discard;
      vec3 n = normalize(vec3(off.x, 0.45 * r - off.y, r));
      gl_FragColor = vec4(windowSnow(n, sunDir, 1.0, 0.0), cover * mix(0.45, 0.85, other.x));
      return;
    }

    vec3 col = packedSnow(mm, here, grow, deep, deep, 1.0, sunDir);
    col *= 1.0 - (1.0 - vec3(${SNOW.shade.map(f).join(', ')})) * (${f(SNOW.brush.groove)} * groove);
    float edge = max(0.42, 1.5 * uPixel / uSize);
    gl_FragColor = vec4(col, smoothstep(0.0, edge, deep));
  }
`;

// ---- Snow that has been brushed off ---------------------------------------------------------------

/** Clods, added up in a map: r their field (an outline at `EDGE`), gb how far their grain has come from where it was, a how solid they look. */
export const CLOD_VERTEX = /* glsl */ `
  attribute vec4 aSpot; // middle (mm on a phone), radius, 1: part of a whole piece .. 0 .. -1: one with the snow it has come to lie in
  attribute vec4 aWay;  // half of the streak it draws in one picture, how far it has come from where it lay
  uniform vec2 uPane;   // mm
  uniform float uSize;  // of the pane
  varying vec2 vAt;     // from its middle
  flat varying vec4 vSpot;
  flat varying vec4 vWay;
  void main() {
    vSpot = aSpot;
    vWay = aWay;
    vAt = position.xy * (aSpot.z * ${f(REACH * 1.4)} + abs(aWay.xy));
    vec2 at = (aSpot.xy + vAt) * uSize / uPane;
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
  }
`;

export const CLOD_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uNoiseTex;
  varying vec2 vAt;
  flat varying vec4 vSpot;
  flat varying vec4 vWay;
  void main() {
    float way2 = dot(vWay.xy, vWay.xy);
    vec2 off = vAt - vWay.xy * (way2 > 1.0e-5 ? clamp(dot(vAt, vWay.xy) / way2, -1.0, 1.0) : 0.0);
    // Broken snow is never round.
    vec2 home = vSpot.xy + vAt - vWay.zw;
    float lump = texture2D(uNoiseTex, home / (vSpot.z * 13.0 + 6.0)).g + 0.5 * texture2D(uNoiseTex, home / 7.0 + 0.4).b - 0.75;
    float whole = max(vSpot.w, 0.0);
    float r = max(vSpot.z * (1.0 + 0.95 * lump * (1.0 - whole)), 0.01) * ${f(REACH)};
    float w = max(1.0 - dot(off, off) / (r * r), 0.0);
    w *= w;
    // Over the time of one picture it is in many places: each gets a little of it.
    float solid = clamp(1.5 * vSpot.z / (vSpot.z + sqrt(way2)), 0.0, 1.0) * min(1.0 + vSpot.w, 1.0);
    gl_FragColor = vec4(1.0, vWay.zw, solid + whole) * w;
  }
`;

/** That map, seen as snow. */
export const LOOSE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uNoiseTex;
  uniform sampler2D uClods;
  uniform vec2 uClodTexel;
  uniform sampler2D uWorn;
  uniform vec2 uWornSize;
  uniform float uRetreat;
  uniform float uSize;
  uniform float uPixel;
  uniform vec2 uPane;
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  varying vec2 vMm;
  varying vec2 vUv;
  ${PACKED_SNOW_GLSL}

  void main() {
    vec4 clods = texture2D(uClods, vUv);
    vec2 mm = vMm / uSize;
    vec3 sunDir = slantedSun(uShadowDir);
    vec3 col = vec3(0.0);
    float cover = 0.0;
    vec2 home = mm - clods.gb / max(clods.r, 1.0e-3);
    float beside = texture2D(uWorn, mm / uWornSize).r - uRetreat;
    if (clods.r > ${f(EDGE * 0.2)}) {
      float state = clods.a / clods.r;
      float whole = clamp(state - 1.0, 0.0, 1.0);
      vec2 mmPerTexel = uClodTexel * uPane / uSize;
      vec2 e = uClodTexel * 2.0;
      vec3 across = (texture2D(uClods, vUv + vec2(e.x, 0.0)).rgb - texture2D(uClods, vUv - vec2(e.x, 0.0)).rgb) / (4.0 * mmPerTexel.x);
      vec3 down = (texture2D(uClods, vUv - vec2(0.0, e.y)).rgb - texture2D(uClods, vUv + vec2(0.0, e.y)).rgb) / (4.0 * mmPerTexel.y);
      vec2 lean = vec2(across.r, down.r);
      // Where clods from different places meet, the grain they bring along is squeezed into lines: there it
      // gives way to that of the place where it is. (Measured in the map, never with "fwidth": that knows
      // only blocks of 2 by 2 pixels, and they show.)
      vec2 moved = mm - home;
      float strain = length(vec4(across.gb - moved * across.r, down.gb - moved * down.r)) / clods.r;
      float grain = 1.0 - smoothstep(${f(SNOW.brush.strained[0])}, ${f(SNOW.brush.strained[1])}, strain);
      vec3 own = lumps(home);
      vec3 local = lumps(mm);
      vec3 here = mix(local, own, grain);
      // Against snow that still lies there it packs close, without a gap or a dark crease between the two.
      float joins = smoothstep(-${f(SNOW.brush.joins)}, 0.0, beside) * (1.0 - whole);
      float field = clods.r - ${f(EDGE)} * (1.0 - 0.75 * joins) + here.y * 0.3 + cracks(home) * 0.2 * whole;
      // How deep it lay before it came loose, as long as the piece is whole.
      vec4 worn = texture2D(uWorn, home / uWornSize);
      vec2 cell = ${f(SNOW.brush.cell)} / uWornSize;
      vec2 grew = vec2(texture2D(uWorn, home / uWornSize + vec2(cell.x, 0.0)).a - worn.a, texture2D(uWorn, home / uWornSize + vec2(0.0, cell.y)).a - worn.a) / ${f(SNOW.brush.cell)};
      float lay = worn.a - uRetreat + here.y;
      float deep = mix(field, min(field * 1.7, lay), whole);
      if (deep > 0.0) {
        // Clods bulge, with dark gaps between them.
        vec2 grow = mix(lean * 0.75, grew, whole);
        float lies = mix(field * 2.6, min(lay, field * 5.0), whole);
        float inner = mix(0.6 + field, lay, whole);
        // (One melts into the other: a switch from pixel to pixel shows as specks.)
        if (grain > 0.0) col = packedSnow(home, own, grow, inner, lies, 1.0, sunDir) * grain;
        if (grain < 1.0) col += packedSnow(mm, local, grow, inner, lies, 0.75, sunDir) * (1.0 - grain);
        col *= mix(mix(0.66, 1.0, smoothstep(0.0, 0.62, field)), 1.0, max(whole, 0.6 * joins));
        cover = smoothstep(0.0, max(0.3, 1.5 * uPixel / uSize), deep) * min(state, 1.0);
      }
    }
    // On snow that still lies there they cast a soft shade downward.
    float shade = 0.0;
    if (cover < 1.0) {
      vec4 above = texture2D(uClods, vUv + vec2(0.0, 0.9 * uSize / uPane.y));
      shade = 0.42 * smoothstep(0.03, 0.5, above.r) * clamp(above.a / max(above.r, 1.0e-4), 0.0, 1.0) * smoothstep(-0.3, 0.8, beside) * (1.0 - 0.5 * uNight);
    }
    float all = cover + (1.0 - cover) * shade;
    if (all < 0.004) discard;
    gl_FragColor = vec4((col * cover + uAmbient * vec3(0.05, 0.07, 0.1) * (1.0 - cover) * shade) / all, all);
  }
`;

/** Powder in the air, on the finished picture. */
export const POWDER_VERTEX = /* glsl */ `
  attribute vec4 aSpot;  // middle (mm on a phone), half of the streak it draws in one picture
  attribute vec3 aState; // radius, strength, 0..1: a number of its own
  uniform vec2 uPane;
  uniform float uSize;
  uniform float uPixel;
  varying vec2 vAt;
  flat varying vec4 vGrain; // streak, radius, strength
  flat varying float vOwn;
  void main() {
    // Never finer than a pixel, but fainter.
    float r = max(aState.x, 0.75 * uPixel / uSize);
    float streak = length(aSpot.zw);
    vOwn = aState.z;
    vGrain = vec4(aSpot.zw, r, aState.y * min(aState.x / r, 1.0) * clamp(1.8 * r / (r + streak), 0.0, 1.0));
    vAt = position.xy * (r + abs(aSpot.zw));
    vec2 at = (aSpot.xy + vAt) * uSize / uPane;
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
  }
`;

export const POWDER_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform vec3 uFrostLight;
  uniform sampler2D uNoiseTex;
  varying vec2 vAt;
  flat varying vec4 vGrain;
  flat varying float vOwn;
  void main() {
    float way2 = dot(vGrain.xy, vGrain.xy);
    float along = way2 > 1.0e-6 ? clamp(dot(vAt, vGrain.xy) / way2, -1.0, 1.0) : 0.0;
    float d = length(vAt - vGrain.xy * along) / vGrain.z;
    float cover;
    float light = 1.0;
    if (vGrain.z > 1.0) {
      // A breath of the finest dust: denser here, thinner there, without an outline.
      vec2 at = vAt / vGrain.z + vOwn * 17.0;
      float dense = texture2D(uNoiseTex, at * 0.11).g * 0.65 + texture2D(uNoiseTex, at.yx * 0.23).b * 0.35;
      cover = exp(-3.6 * d * d) * clamp(3.0 - 3.0 * d, 0.0, 1.0) * smoothstep(0.12, 0.8, dense) * 1.6;
    } else {
      // A crumb is as crooked as a clod, lit from above; a grain is only a spark.
      float crumb = smoothstep(0.13, 0.2, vGrain.z);
      d += crumb * (texture2D(uNoiseTex, vAt / (vGrain.z * 9.0) + vOwn * 31.0).g - 0.45) * 0.9;
      cover = (1.0 - smoothstep(mix(0.1, 0.62, crumb), 1.0, d)) * (1.0 - 0.65 * along * along);
      light = 1.0 - crumb * (0.24 + 0.3 * clamp(vAt.y / vGrain.z + 0.2, -0.3, 1.0));
    }
    cover *= vGrain.w;
    if (cover < 0.003) discard;
    gl_FragColor = vec4((uAmbient * 0.85 + uSun * 0.35 + uFrostLight * 1.2) * light, min(cover, 1.0));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;
