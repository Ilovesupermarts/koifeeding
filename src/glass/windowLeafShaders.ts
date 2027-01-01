import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/overheadLightGlsl';

const LOOK = POND_CONFIG.glass.leaves.look;

const PLACED = /* glsl */ `
  attribute vec4 aPlace; // middle (mm), half of its width along its own first axis (mm)
  attribute vec4 aAxis;  // half of its height along the other; layer, mark (0..1)
  attribute vec2 aState; // how far it is out of focus (0..1), water under it (-1: none, it is not on the glass)
  uniform vec2 uPane;    // mm
  varying vec2 vLeaf;
  flat varying vec4 vKind; // layer, mark, blur, film
  vec2 placed() {
    vLeaf = position.xy * 0.5 + 0.5;
    vKind = vec4(aAxis.zw, aState);
    vec2 at = (aPlace.xy + aPlace.zw * position.x + aAxis.xy * position.y) / uPane;
    return vec2(at.x, 1.0 - at.y);
  }
`;

/**
 * The film of water round a leaf on the window, for the drop map (`DROP_FRAGMENT`): it stands out a
 * little past the leaf's rim, so that the pane bends light in it as in any drop, and drops that
 * touch it flow into it.
 */
export const LEAF_FILM_VERTEX = /* glsl */ `
  ${PLACED}
  void main() {
    gl_Position = vec4(placed() * 2.0 - 1.0, 0.0, 1.0);
  }
`;

export const LEAF_FILM_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2DArray uLoose;
  varying vec2 vLeaf;
  flat varying vec4 vKind;
  float cover(vec2 off) {
    return textureLod(uLoose, vec3(vLeaf + off * ${f(LOOK.filmReach)}, vKind.x), 2.5).a;
  }
  void main() {
    if (vKind.w < 0.0) discard;
    // The leaf, a little wider and with all its corners rounded off.
    float near = max(max(cover(vec2(1.0, 0.0)), cover(vec2(-1.0, 0.0))), max(cover(vec2(0.0, 1.0)), cover(vec2(0.0, -1.0))));
    near = max(near, 0.5 * (cover(vec2(0.0)) + near));
    float film = near * (0.55 + 0.45 * vKind.w);
    float field = smoothstep(0.1, 0.75, film);
    float height = ${f(LOOK.filmHeight * 2)} * smoothstep(0.1, 0.95, film);
    gl_FragColor = vec4(field * field, height * height * height, 0.0, 0.0);
  }
`;

/** The leaf itself, over the finished pane. */
export const WINDOW_LEAF_VERTEX = /* glsl */ `
  ${PLACED}
  varying vec2 vUv;
  varying vec2 vMm;
  void main() {
    vUv = placed();
    vMm = vLeaf * 2.0 * length(aPlace.zw);
    gl_Position = vec4(vUv * 2.0 - 1.0, 0.0, 1.0);
  }
`;

/**
 * The sky behind it shines through its blade, which is soaked and deep in colour. Where it lies
 * close against the glass it is darkest and sharp; between there are flat pockets of air, paler,
 * with a fine line of light along their lower rim.
 */
export const WINDOW_LEAF_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2DArray uLoose;
  uniform sampler2D uView;
  uniform sampler2D uNoiseTex;
  uniform vec3 uSky;
  varying vec2 vLeaf;
  varying vec2 vUv;
  varying vec2 vMm;
  flat varying vec4 vKind;

  float gap(vec2 mm) {
    vec2 at = mm / ${f(LOOK.pocketMm)} + vKind.y * 7.0;
    return texture2D(uNoiseTex, at).r * 0.7 + texture2D(uNoiseTex, at * 2.0 + 0.3).g * 0.3;
  }

  void main() {
    float blur = vKind.z;
    vec3 at = vec3(vLeaf, vKind.x);
    vec4 leaf = blur > 0.0 ? textureLod(uLoose, at, blur * 4.5) : texture(uLoose, at);
    float cover = blur > 0.0 ? smoothstep(0.0, mix(1.0, 0.6, blur), leaf.a) * (1.0 - 0.35 * blur) : leaf.a;
    if (cover < 0.004) discard;

    // Little lies right behind it but the garden, out of focus, and the sky above that.
    vec3 garden = textureLod(uView, vUv, 4.0).rgb;
    vec3 light = mix(garden, uSky, ${f(LOOK.skyShare)}) + uSky * 0.02;
    float mean = dot(leaf.rgb, vec3(0.2126, 0.7152, 0.0722));
    vec3 deep = max(mix(vec3(mean), leaf.rgb, ${f(LOOK.saturation)}), 0.0);
    vec3 color = deep * light * ${f(LOOK.through)};

    if (vKind.w >= 0.0) {
      // Pockets of air under it: fewer the more water there is.
      float edge = mix(0.5, 0.68, vKind.w);
      float here = gap(vMm);
      float pocket = smoothstep(edge - 0.02, edge + 0.02, here);
      float below = smoothstep(edge - 0.02, edge + 0.02, gap(vMm + vec2(0.0, 0.25)));
      color *= mix(1.0, ${f(LOOK.pocketPale)}, pocket);
      color += light * ${f(LOOK.pocketHaze)} * pocket;
      color += light * ${f(LOOK.pocketRim)} * max(pocket - below, 0.0);
    }
    gl_FragColor = vec4(color, cover);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;
