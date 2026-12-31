import { glslFloat as f } from '../utils/overheadLightGlsl';
import { POND_CONFIG } from '../config/pondConfig';
import { DOME, EDGE, REACH } from './dropField';
import { DROP_HEIGHT } from './PaneWater';
import { FOG_GLSL } from './winterPaneShaders';

const LOOK = POND_CONFIG.glass.look;

/**
 * Drop map: every drop adds its field (r: drops whose fields overlap grow a neck and flow together)
 * and the cube of its height (g, half millimetres). The cube root of that sum is the height of the
 * water: where drops overlap the higher one shows, without a crease, and one that is being
 * swallowed does not stand out of the other as a second dome. In winter the ice outside the window
 * adds up in the same way in the other two channels (`ON_ICE`: a drop of water on an icicle).
 */
export const DROP_VERTEX = /* glsl */ `
  attribute vec4 aSpot;  // middle (mm), unit vector toward its head
  attribute vec4 aShape; // half length ahead and behind, half width (mm), height over a resting drop's
  attribute vec2 aLean;  // which way the water bulges
  uniform vec2 uPane;    // mm
  varying vec2 vAt;      // across and along the drop (mm)
  flat varying vec4 vShape;
  flat varying vec2 vLean;
  void main() {
    vAt = vec2(position.x * aShape.z, position.y > 0.0 ? aShape.x : -aShape.y) * ${f(REACH)};
    vShape = aShape;
    vec2 along = aSpot.zw;
    vec2 across = vec2(-along.y, along.x);
    vLean = vec2(dot(aLean, across), dot(aLean, along));
    vec2 at = (aSpot.xy + across * vAt.x + along * vAt.y) / uPane;
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
  }
`;

export const DROP_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vAt;
  flat varying vec4 vShape;
  flat varying vec2 vLean;
  void main() {
    // Round head, tail drawn out to a thread. The one passes into the other without a kink, which
    // would show as a line across the picture in the drop.
    float behind = clamp(-vAt.y / vShape.y, 0.0, 1.0);
    float slim = mix(1.0, clamp(vShape.x / vShape.y * 1.15, 0.3, 1.0), smoothstep(0.0, 0.9, behind));
    float reach = mix(vShape.y, vShape.x, smoothstep(-0.9, 0.9, vAt.y / vShape.x));
    vec2 p = vec2(vAt.x / (vShape.z * slim), vAt.y / reach);
    vec2 side = vec2(p.x, vAt.y / vShape.x);
    side /= 1.0 + 0.5 * abs(side);
    float r2 = dot(p, p);
    float field = max(1.0 - r2 * ${f(1 / REACH ** 2)}, 0.0);
    // A dome, thicker on the side its water is pulled to. It goes on under the glass a little, past
    // the farthest lobe of a ragged outline: a drop that ended inside its rim would have a flat lip.
    float dome = ${f(DOME ** 2)} - r2;
    float height = dome > 0.0
      ? dome * ${f(DROP_HEIGHT)} * vShape.z * slim * vShape.w * (1.0 + 0.45 * dot(side, vLean))
      : 0.0;
    height *= 2.0;
    #ifdef ON_ICE
      gl_FragColor = vec4(0.0, 0.0, field * field, height * height * height);
    #else
      gl_FragColor = vec4(field * field, height * height * height, 0.0, 0.0);
    #endif
  }
`;

/**
 * A piece of the trail behind a running drop, for the same map: pieces share their ends, so their
 * fields neither overlap nor leave a gap, and the strand bends with the way the drop has taken.
 */
export const TRAIL_VERTEX = /* glsl */ `
  attribute vec4 aFrom;  // middle at its start (mm), unit vector across it
  attribute vec4 aTo;    // and at its end
  attribute vec4 aGirth; // half widths (mm), how far it has necked
  attribute vec4 aPhase; // quarters of the way from one neck to the next, height over half width
  uniform vec2 uPane;    // mm
  varying float vAcross; // mm
  varying vec2 vGirth;
  varying vec2 vPhase;
  void main() {
    float end = position.y * 0.5 + 0.5;
    vec4 at = mix(aFrom, aTo, end);
    vGirth = mix(aGirth.xz, aGirth.yw, end);
    vPhase = mix(aPhase.xz, aPhase.yw, end);
    // A belly is up to 1.42 times as wide as the even strand.
    vAcross = position.x * vGirth.x * ${f(REACH * 1.45)};
    vec2 spot = (at.xy + at.zw * vAcross) / uPane;
    gl_Position = vec4(spot.x * 2.0 - 1.0, 1.0 - spot.y * 2.0, 0.0, 1.0);
  }
`;

export const TRAIL_FRAGMENT = /* glsl */ `
  precision highp float;
  varying float vAcross;
  varying vec2 vGirth;
  varying vec2 vPhase;
  void main() {
    // Same water in a belly as in the even strand it draws together from.
    float wide = vGirth.x * sqrt(max(1.0 - vGirth.y * cos(vPhase.x * ${f(Math.PI / 2)}), 0.0));
    float s = vAcross / max(wide, 1.0e-3);
    float r2 = s * s;
    float field = max(1.0 - r2 * ${f(1 / REACH ** 2)}, 0.0);
    // Where it is thinner than a pixel it goes, instead of flickering.
    field *= smoothstep(0.03, 0.12, wide);
    // A flat film between two steep rims. A narrow one is round, and so are the beads it ends in.
    float level = 1.0 - r2 * abs(s) * ${f(1 / DOME ** 3)};
    float bead = 1.0 - r2 * ${f(1 / DOME ** 2)};
    float height = 2.0 * max(mix(bead, level, (1.0 - vGirth.y) * smoothstep(0.4, 1.2, wide)), 0.0) * vPhase.y * smoothstep(0.1, 0.6, wide) * wide;
    gl_FragColor = vec4(field * field, height * height * height, 0.0, 0.0);
  }
`;

/** Small copy of the picture for the drops, which show all of the pond at once. */
export const VIEW_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform vec2 uStep;
  varying vec2 vUv;
  vec3 tap(vec2 at) {
    vec3 c = texture2D(tDiffuse, vUv + at * uStep).rgb;
    float v = c.r + c.g + c.b;
    // Its mip levels would spread one pixel that is not a number over every drop.
    return v >= 0.0 && v < 1.0e5 ? min(c, vec3(6.0)) : vec3(0.0);
  }
  void main() {
    gl_FragColor = vec4(0.25 * (tap(vec2(-1.0)) + tap(vec2(1.0, -1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0))), 1.0);
  }
`;

/** For `PANE_FRAGMENT`, which brings its own tone mapping (GLSL 3, raw). */
export const PANE_VERTEX = /* glsl */ `
  in vec3 position;
  in vec2 uv;
  out vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * The finished picture seen through the wet pane, with the tone mapping and colour encoding of
 * three's `OutputPass`, which it stands in for while there is water on the glass.
 *
 * A drop is a lens: light leaves the water bent toward its thick middle by Snell's law, so each drop
 * shows the whole garden small and upside down, with the sky in its lower rim and the near bank in
 * its upper one, and mirrors like a prism where it is too steep for light to get out.
 */
export const PANE_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2D;
  uniform sampler2D tDiffuse;
  uniform sampler2D uDrops;
  uniform sampler2D uView;
  uniform sampler2D uNoiseTex;
  uniform vec2 uTexel;       // of the drop map
  uniform vec2 uPane;        // mm
  uniform vec2 uMapPerMm;    // texels of the drop map per mm; pixels of the picture per texel
  uniform float uReach;      // picture heights per tangent of the angle of view
  uniform vec3 uSky;         // light from above the far bank, and from the near one
  uniform vec3 uBank;
  #ifdef WINTER
    uniform sampler2D uFog;  // thickness; its first row is the top of the pane
    uniform sampler2D uDroplets; // the droplets it is made of
    uniform vec3 uFogLight;  // what it catches of the light outside
    uniform float uFogged;   // it comes and goes with the season (0..1)
    uniform sampler2D uCrystals; // frost flowers: when, how thick, lean (first row: top of the pane)
    uniform float uFrost;    // how far they have come (0..1)
    uniform vec3 uFrostLight;
  #endif
  in vec2 vUv;
  out vec4 outColor;

  #include <tonemapping_pars_fragment>
  #include <colorspace_pars_fragment>

  // Field and height (mm) of the water. A power of 0 is not a number on some phones. The base is held up
  // below anything the filtered map gives: at 1e-5 the thin rims of the drops would stand higher.
  vec2 water(vec2 map) {
    return vec2(map.r, map.g > 0.0 ? 0.5 * pow(max(map.g, 1e-12), 1.0 / 3.0) : 0.0);
  }

  const vec2 SKYWARD = vec2(${f(LOOK.skyAside / Math.hypot(LOOK.skyAside, 1))}, ${f(1 / Math.hypot(LOOK.skyAside, 1))});

  vec3 throughDrop(vec2 slope, float curve) {
    float steep = length(slope);
    vec2 toMiddle = slope / max(steep, 1.0e-4);
    float sinIn = steep / sqrt(1.0 + steep * steep);
    float sinOut = min(sinIn * ${f(LOOK.refraction)}, 1.0);
    // Steeper than light can leave the water, it bends no less than at that limit.
    float bend = tan(asin(sinOut) - asin(min(sinIn, ${f(1 / LOOK.refraction)})));
    // Upright screens show little of the garden's width: no farther aside than one more of it.
    vec2 seen = vUv + toMiddle * vec2(min(uPane.y / uPane.x, 1.15), 1.0) * (bend * uReach);

    // All of the pond in a few pixels: take it from the matching mip level.
    float shrink = ${f((LOOK.refraction - 1) * LOOK.viewHeight)} * uReach * curve / (uMapPerMm.x * uMapPerMm.y);
    float lod = clamp(log2(max(shrink, 1.0)) + ${f(LOOK.soften)}, 0.0, 6.0);
    vec3 color = textureLod(uView, seen, lod).rgb;
    // A flat film is as clear as the glass: what lies behind it is only shifted a little.
    float level = (1.0 - smoothstep(0.03, 0.13, bend)) * (1.0 - smoothstep(0.3, 0.75, curve));
    if (level > 0.0) color = mix(color, texture(tDiffuse, vUv + toMiddle * min(bend * uReach, 0.005)).rgb, level);
    // Some of what lies right behind it comes through too, most in tiny drops in front of something
    // brighter than what they show: with nothing but the whole dark pond in them they would lie on a
    // white koi like specks of dirt. In front of dark water it is their picture that makes them seen.
    vec3 behind = textureLod(uView, vUv, ${f(LOOK.behindBlur)}).rgb;
    float tiny = smoothstep(${f(LOOK.tinyFrom)}, ${f(LOOK.tinyFull)}, curve);
    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
    float paler = dot(behind, LUMA) / max(dot(color, LUMA), 1.0e-3);
    tiny *= (1.0 - level) * mix(${f(LOOK.clearOnDark)}, 1.0, smoothstep(1.0, 2.0, paler));
    color = mix(color, behind, mix(${f(LOOK.behindLarge)} * (1.0 - level), ${f(LOOK.behindTiny)}, tiny));
    float dark = mix(1.0, ${f(LOOK.darkTiny)}, tiny);

    // Far beyond the picture there is sky on the one side and the dark near bank on the other.
    float up = dot(toMiddle, SKYWARD) * bend;
    color = mix(color, uSky, smoothstep(${f(LOOK.skyFrom)}, ${f(LOOK.skyFull)}, up) * 0.9);
    color = mix(color, uBank, smoothstep(${f(LOOK.bankFrom)}, ${f(LOOK.bankFull)}, -up) * 0.8 * dark);

    // What does not get out of the water is mirrored back toward the dark room.
    float cosOut = sqrt(max(1.0 - sinOut * sinOut, 0.0));
    float graze = 1.0 - cosOut;
    float mirrored = 0.02 + 0.98 * graze * graze * graze * graze * graze;
    color = mix(color, uBank, mirrored * 0.8 * dark);
    return color;
  }

  #ifdef WINTER
  ${FOG_GLSL}
  #endif

  void main() {
    vec4 color = texture(tDiffuse, vUv);

    // Dirt on the glass pulls the water out of shape, always the same way in the same place.
    vec2 mm = vUv * uPane;
    vec4 dirt = texture(uNoiseTex, mm / ${f(LOOK.warpTile)});
    vec2 at = vUv + (vec2(dirt.g + 0.5 * dirt.b, dirt.a - 0.5 * dirt.b + 0.5) - 0.75) * ${f(LOOK.warp * 2)} / uPane;
    #ifdef WINTER
      float open = clamp(color.a, 0.0, 1.0); // (snow has left its mark there)
      color.rgb = throughFog(color.rgb, open, mm);
      color.a = 1.0;
    #endif
    vec2 here = texture(uDrops, at).rg;
    if (here.r > ${f(EDGE * 0.45)}) {
      vec2 e = water(texture(uDrops, at + vec2(uTexel.x, 0.0)).rg);
      vec2 w = water(texture(uDrops, at - vec2(uTexel.x, 0.0)).rg);
      vec2 n = water(texture(uDrops, at + vec2(0.0, uTexel.y)).rg);
      vec2 s = water(texture(uDrops, at - vec2(0.0, uTexel.y)).rg);
      // The rim catches on it too.
      float fine = dirt.r * 0.4 + texture(uNoiseTex, mm / 21.0 + 0.37).b * 0.6;
      float edge = ${f(EDGE)} * (1.0 + ${f(LOOK.ragged)} * (fine * 2.0 - 1.0));
      float soft = max(length(vec2(e.r - w.r, n.r - s.r)) * 0.5 / uMapPerMm.y, 0.002);
      float wet = smoothstep(edge - soft, edge + soft, here.r);
      #ifdef WINTER
        // Snow against the glass fills the whole drop with its white: only a trace of the drop is seen.
        wet *= mix(${f(POND_CONFIG.glass.winter.snow.dropsOn)}, 1.0, open);
      #endif
      if (wet > 0.0) {
        vec2 slope = vec2(e.g - w.g, n.g - s.g) * (0.5 * uMapPerMm.x);
        float curve = abs(e.g + w.g + n.g + s.g - 4.0 * water(here).g) * 0.5 * uMapPerMm.x * uMapPerMm.x;
        color.rgb = mix(color.rgb, throughDrop(slope, curve), wet);
      }
    }

    color.rgb = ACESFilmicToneMapping(color.rgb);
    outColor = sRGBTransferOETF(color);
  }
`;
