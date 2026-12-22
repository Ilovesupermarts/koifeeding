/**
 * Shared GLSL for weathered stone (`PondRocks` under water, `ShorelineBoulders` above it), so a
 * boulder's grain runs on unbroken across the waterline. Needs `uNoiseTex` and `texFbm()` from
 * `UNDERWATER_SHADING_GLSL`.
 */
export const WEATHERED_STONE_GLSL = /* glsl */ `
  // Grain blended over three projections, with light and dark mineral flecks.
  vec3 weatheredStone(vec3 p, vec3 N, vec3 base) {
    // Squared weights: a projection seen edge-on would smear into streaks down steep flanks.
    vec3 an = N * N;
    an /= (an.x + an.y + an.z);
    float grain = texFbm(p.xz * 7.0) * an.y + texFbm(p.zy * 7.0 + 3.1) * an.x + texFbm(p.xy * 7.0 - 1.7) * an.z;
    vec4 fl = texture2D(uNoiseTex, p.xz * 1.9 + vec2(p.y * 0.7, -p.y * 0.5));
    float fine = texFbm(vec2(p.x + p.y * 0.6, p.z - p.y * 0.8) * 21.0);
    vec3 stone = base * (0.68 + 0.64 * grain) * (0.72 + 0.56 * fine) * 1.18;
    stone = mix(stone, stone * 1.32, smoothstep(0.74, 0.92, fl.a) * 0.6);
    return mix(stone, stone * 0.62, smoothstep(0.78, 0.95, fl.b) * 0.5);
  }
`;
