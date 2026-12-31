import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/overheadLightGlsl';

const FLAKES = POND_CONFIG.glass.winter.flakes;

/** Flakes that lie on the glass, and grains that fall past it (`GlassFlakes`), on the finished picture. */
export const FLAKE_VERTEX = /* glsl */ `
  attribute vec4 aPlace; // middle (mm), half its width, turn (a grain: where it flies)
  attribute vec4 aState; // which one it is, how far it has melted (a grain: half length of its streak), strength, kind
  uniform vec2 uPane;    // mm
  varying vec2 vAt;      // from its middle (mm), along its turn
  varying vec2 vUv;
  flat varying vec4 vPlace;
  flat varying vec4 vState;
  void main() {
    vPlace = aPlace;
    vState = aState;
    bool grain = aState.w > 0.5;
    vAt = position.xy * (aPlace.z * 1.25 + vec2(grain ? aState.y : 0.0, 0.0));
    float c = cos(aPlace.w);
    float s = sin(aPlace.w);
    vec2 at = (aPlace.xy + vec2(vAt.x * c - vAt.y * s, vAt.x * s + vAt.y * c)) / uPane;
    vUv = vec2(at.x, 1.0 - at.y);
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
  }
`;

export const FLAKE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uView;
  uniform float uPixel;  // mm
  uniform vec3 uAmbient;
  uniform vec3 uSun;
  uniform vec3 uFrostLight;
  varying vec2 vAt;
  varying vec2 vUv;
  flat varying vec4 vPlace;
  flat varying vec4 vState;

  float dice(float n) { return fract(vState.x * 64.0 * (n + 1.0) + n * 0.37); }

  // x: how far (in half widths) from the ribs of the crystal, less their own width; y: how much light its arm sends back.
  // Six arms on one plan, each with pairs of side branches; no two have grown quite alike, and some are broken.
  vec2 ribs(vec2 p, float shrink, float grown) {
    float r = length(p);
    float sector = mod(floor(atan(p.y, p.x) / 1.0471976 + 0.5) + 6.0, 6.0);
    float a = sector * 1.0471976;
    float own = fract(sector * 0.618034 + vState.x * 37.0);
    float across = p.y * cos(a) - p.x * sin(a);
    vec2 q = vec2(p.x * cos(a) + p.y * sin(a), abs(across));
    float reach = (own < ${f(FLAKES.broken)} ? 0.45 + 0.9 * own : 1.0 - 0.14 * own) * shrink;
    float d = length(vec2(max(q.x - reach, 0.0), q.y)) - (0.05 - 0.026 * min(q.x, 1.0) + grown);
    const vec2 WAY = vec2(0.5, 0.8660254);
    for (int k = 0; k < 5; k++) {
      float n = float(k);
      float at = 0.2 + 0.165 * n + 0.07 * (dice(n) - 0.5);
      if (at > reach) break;
      float uneven = 0.6 + 0.8 * fract(own * 13.0 + n * 0.71 + (across > 0.0 ? 0.43 : 0.0));
      float far = (0.1 + 0.34 * dice(n + 5.0)) * (1.0 - 0.15 * n) * uneven * smoothstep(0.35, 0.8, shrink);
      vec2 o = q - vec2(at, 0.0);
      float along = clamp(dot(o, WAY), 0.0, far);
      d = min(d, length(o - WAY * along) - (0.03 - 0.014 * along / max(far, 0.01) + grown));
    }
    // The plate in its middle, with a rim.
    float plate = q.x * 0.9659 + q.y * 0.2588;
    float wide = 0.12 + 0.22 * dice(9.0) * dice(3.0);
    return vec2(min(d, abs(plate - wide) - 0.022 - grown), own);
  }

  void main() {
    vec3 sky = uAmbient * 0.8 + uSun * 0.3 + uFrostLight * 1.2;
    vec3 behind = textureLod(uView, vUv, 3.0).rgb;
    vec3 color;
    float cover;
    if (vState.w > 0.5) {
      // A grain, smeared over the time of one picture.
      float along = max(abs(vAt.x) - vState.y, 0.0);
      float r = length(vec2(along, vAt.y)) / vPlace.z;
      if (r >= 1.0) discard;
      bool ice = vState.w > 1.5;
      color = ice ? mix(behind, sky, 0.3 + 0.6 * smoothstep(0.3, 0.9, r)) : sky * (0.92 - 0.25 * vAt.y / vPlace.z * 0.5);
      // It is there and gone: the faster, the fainter, and fading at both ends of its way.
      float ends = 1.0 - vAt.x * vAt.x / ((vPlace.z + vState.y) * (vPlace.z + vState.y));
      cover = (1.0 - smoothstep(vState.y > vPlace.z ? 0.1 : 0.6, 1.0, r)) * ends * clamp(1.5 * vPlace.z / (vPlace.z + vState.y), 0.0, 1.0) * (ice ? 0.75 : 0.95);
    } else {
      float melted = vState.y;
      vec2 p = vAt / vPlace.z;
      float pixel = uPixel / vPlace.z;
      // It does not lie flat on the glass: seen from the front one way across it is shorter.
      float tip = dice(12.0) * 3.14159;
      vec2 axis = vec2(cos(tip), sin(tip));
      vec2 level = p + axis * dot(p, axis) * (1.0 / mix(${f(FLAKES.tilt)}, 1.0, dice(14.0)) - 1.0) * (1.0 - smoothstep(0.3, 0.9, melted));
      // The arms draw in from their tips, water rounds every corner, and in the end it is a small drop.
      float shrink = 1.0 - 0.62 * smoothstep(0.0, 0.85, melted);
      float grown = 0.075 * smoothstep(0.0, 0.7, melted);
      vec2 rib = ribs(level, shrink, grown);
      float round = length(p);
      float drop = ${f(FLAKES.drop)};
      float together = smoothstep(0.35, 1.0, melted);
      float inside = mix(-rib.x, drop - round, together);
      float solid = smoothstep(-pixel, pixel * 0.8, inside);
      // Between the ribs lies a film of ice as thin as paper.
      float film = (1.0 - smoothstep(0.15, 0.6, length(level))) * 0.26 * (1.0 - melted);
      if (solid + film <= 0.0) discard;

      // Ribs are round: light on the flank toward the sky, shade on the other.
      float e = max(pixel, 0.02);
      float c = cos(vPlace.w);
      float s = sin(vPlace.w);
      vec2 lean = vec2(ribs(level + vec2(e, 0.0), shrink, grown).x - ribs(level - vec2(e, 0.0), shrink, grown).x, ribs(level + vec2(0.0, e), shrink, grown).x - ribs(level - vec2(0.0, e), shrink, grown).x) / (2.0 * e);
      lean = mix(lean, p / max(round, 1.0e-3), together);
      vec2 onPane = vec2(lean.x * c - lean.y * s, lean.x * s + lean.y * c);
      float toLight = dot(onPane, vec2(-0.45, -0.89));
      float flank = mix(0.8, smoothstep(0.0, drop, round), together);
      // Clear ice: some arms catch the light, through others the garden shows. Its middle is the thickest.
      float bright = 0.45 + 0.75 * rib.y * rib.y + 0.3 * (1.0 - smoothstep(0.1, 0.5, round));
      vec3 ice = mix(behind * 1.15, sky * (0.72 + 0.5 * bright), clamp(0.4 + 0.45 * bright, 0.0, 0.95)) * (1.0 + 0.5 * toLight * flank);
      // What has melted is clear: dark above, bright below, like every drop.
      vec3 water = behind * (1.0 - 0.5 * max(toLight, 0.0)) + sky * 0.6 * smoothstep(0.3, 1.0, -toLight) * flank;
      color = mix(ice, water, smoothstep(0.25, 0.9, melted));
      cover = max(solid * mix(0.6 + 0.35 * bright, 0.94, together), film);
    }
    gl_FragColor = vec4(color, cover * vState.z);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;
