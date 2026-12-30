/**
 * How the ripple grid keeps its heights, for the solver and for every shader that reads them.
 *
 * Half-float targets hold them as they are (R = height, G = height one step before). Phones that
 * cannot draw into half floats get eight-bit targets, where each height takes two channels (RG and
 * BA, coarse and fine byte): with a single byte the slope of a ring has only a few steps, and the
 * rings look like cracked glass. A height is linear in both of its bytes, so the texture unit may
 * filter them, but whatever is read must be unpacked before it is stored again.
 */
export const RIPPLE_STATE_GLSL = /* glsl */ `
  vec2 packHeight(float height) {
    float steps = floor(clamp(height, -1.0, 1.0) * 32767.0 + 32768.5);
    float coarse = floor(steps / 256.0);
    return vec2(coarse, steps - coarse * 256.0) / 255.0;
  }

  float unpackHeight(vec2 bytes) {
    return (dot(bytes, vec2(65280.0, 255.0)) - 32768.0) / 32767.0;
  }

  // Height now and one step before; encoded: 0 half floats, 1 bytes.
  vec4 packState(vec2 heights, float encoded) {
    return mix(vec4(heights, 0.0, 1.0), vec4(packHeight(heights.x), packHeight(heights.y)), encoded);
  }

  vec2 unpackState(vec4 state, float encoded) {
    return mix(state.rg, vec2(unpackHeight(state.rg), unpackHeight(state.ba)), encoded);
  }
`;
