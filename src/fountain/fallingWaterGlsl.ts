import { POND_CONFIG } from '../config/pondConfig';
import { OVERHEAD_LIGHT_GLSL, glslFloat as f } from '../utils/overheadLightGlsl';

/**
 * Shaders of the fountain's water: the pour, the boiling patch it strikes, the sheets it throws
 * up and the drops and spray they break into. All share one optical model: clear water bends the
 * live picture of the pond behind it and mirrors sky and garden; it only turns white where it
 * holds air.
 */
const CFG = POND_CONFIG.fountain;
const ICE = POND_CONFIG.winter.icicles;

const WATER_OPTICS_GLSL = /* glsl */ `
  uniform sampler2D uNoiseTex;
  uniform sampler2D uPond; // linear HDR picture of everything under water
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uSkyReflectColor;
  uniform vec3 uGardenColor;
  uniform vec3 uWaterShallowColor;
  uniform float uGlitterStrength;
  ${OVERHEAD_LIGHT_GLSL}
  uniform float uLightningFlash;

  // The koi stay the brightest thing in the pond at night.
  float nightDim() {
    return 1.0 - ${f(CFG.nightDim)} * uNight;
  }

  // The pond behind this pixel, displaced on screen by water that leans by 'lean' from the way it
  // would face if it let the light straight through. Never pass a whole normal: the camera is
  // tilted, so even level water would then show the koi beneath it a few pixels off their place,
  // and they would jump at its edge.
  vec3 pondThrough(vec3 lean, float bend) {
    vec2 size = vec2(textureSize(uPond, 0));
    vec2 shift = -(viewMatrix * vec4(lean, 0.0)).xy * bend * vec2(size.y / size.x, 1.0);
    return texture2D(uPond, clamp(gl_FragCoord.xy / size + shift, 0.002, 0.998)).rgb;
  }

  // Lean of a jet or a drop: a lens, straight through where it faces the viewer.
  vec3 lensLean(vec3 n, vec3 v) {
    return n - v * dot(n, v);
  }

  // What the water mirrors: bright broken sky overhead, dark garden round the horizon. This hard
  // contrast is what makes moving water look wet.
  vec3 surroundings(vec3 r) {
    float leaves = texture2D(uNoiseTex, r.xz * 0.42 + 0.31).r;
    float open = r.y + (leaves - 0.5) * 0.75;
    // Wider where the mirrored picture is finer than a pixel, or it would flicker as dots.
    float blur = fwidth(open);
    float sky = smoothstep(0.3 - blur, 0.62 + blur, open);
    vec3 above = uSkyReflectColor * (0.72 + 0.5 * leaves);
    // On the night of the illumination it mirrors lit-up trees, not the sky.
    above = mix(above, uLampColor * (0.7 * uLampLevel * leaves), 0.75 * uLampWarmth);
    vec3 seen = mix(uGardenColor * 0.45, above, sky);
    return seen * nightDim() + vec3(0.76, 0.86, 1.08) * uLightningFlash * (0.2 + sky);
  }

  float mirrorShare(float ndotv) {
    return 0.0204 + 0.9796 * pow(1.0 - clamp(ndotv, 0.0, 0.99999), 5.0);
  }

  // Glint of the sun (or moon), and of the overhead light.
  vec3 glint(vec3 n, vec3 v, float sharpness) {
    float sun = pow(max(dot(n, normalize(normalize(uSunDir) + v)), 1e-5), sharpness);
    float lamp = pow(max(dot(n, normalize(LAMP_DIR + v)), 1e-5), sharpness);
    return uSunColor * sun * (0.9 + 1.3 * uGlitterStrength) * nightDim()
      + uLampColor * (lamp * uLampLevel * mix(0.35, 1.2, uLampWarmth));
  }

  // Water full of air: lit like snow, with cool shade on the side turned away from the sun.
  vec3 airyWater(vec3 n, float shade) {
    float sun = clamp(dot(n, normalize(uSunDir)) * 0.6 + 0.4, 0.0, 1.0);
    vec3 lit = uSunColor * sun * 0.62 + uSkyReflectColor * (0.34 + 0.2 * n.y);
    vec3 deep = mix(uWaterShallowColor * 0.9, uSkyReflectColor * 0.55, 0.5);
    vec3 seen = mix(deep, lit, shade) * nightDim();
    // Lit gold for the night illumination.
    return seen * (1.0 - 0.5 * uLampWarmth) + lampLight(n) * mix(0.16, 0.55, uLampWarmth) * shade
      + vec3(0.76, 0.86, 1.08) * uLightningFlash * 0.45;
  }

  vec3 noiseTilt(vec2 uv, float reach) {
    float c = texture2D(uNoiseTex, uv).r;
    return vec3(
      c - texture2D(uNoiseTex, uv + vec2(reach, 0.0)).r,
      c - texture2D(uNoiseTex, uv + vec2(0.0, reach)).r,
      c);
  }
`;

// ------------------------------------------------------------------------------------------------
// The pour
// ------------------------------------------------------------------------------------------------

export const STREAM_VERTEX = /* glsl */ `
  uniform sampler2D uNoiseTex;
  uniform float uFlow;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vRound; // the jet's own roundness, without its swells

  // Swells carried down with the water, growing as it falls. The jet never sways or changes length.
  float swell(vec2 at) {
    float fine = texture2D(uNoiseTex, vec2(at.x * 2.0, at.y * 0.5 - uFlow)).g - 0.5;
    float broad = texture2D(uNoiseTex, vec2(at.x + 0.4, at.y * 0.5 - uFlow + 0.3)).r - 0.5;
    float fall = smoothstep(0.2, 1.0, at.y);
    return (broad * 0.03 + fine * 0.016) * (0.2 + 1.1 * fall) * smoothstep(0.12, 0.3, at.y);
  }

  void main() {
    vUv = uv;
    vec3 pos = position + normal * swell(uv);
    // Ridges along the jet catch the light: tilt the normal by the swell's slope round the jet.
    float slope = (swell(uv + vec2(0.05, 0.0)) - swell(uv - vec2(0.05, 0.0))) / 0.04;
    vec3 around = normalize(cross(vec3(0.0, 0.35, 1.0), normal) + vec3(1e-4));
    vec4 world = modelMatrix * vec4(pos, 1.0);
    vWorldPos = world.xyz;
    vNormal = mat3(modelMatrix) * normalize(normal - around * slope);
    vRound = mat3(modelMatrix) * normal;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

export const STREAM_FRAGMENT = /* glsl */ `
  precision highp float;
  // Distance the water has run (0..1, wraps): grows steadily, so the pour only ever runs down.
  uniform float uFlow;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vRound; // the jet's own roundness, without its swells
  ${WATER_OPTICS_GLSL}

  void main() {
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 smoothN = normalize(vNormal);
    if (dot(smoothN, v) < 0.0) smoothN = -smoothN;

    // Threads drawn out along the stream. Offsets are whole multiples of uFlow: no seam at its wrap.
    vec2 run = vec2(vUv.x, vUv.y * 0.5 - uFlow);
    vec3 ridge = noiseTilt(vec2(run.x * 3.0, run.y), 0.03);
    vec3 thread = noiseTilt(vec2(run.x * 5.0 + 0.23, run.y + 0.37), 0.03);
    vec3 side = normalize(cross(v, vec3(0.0, 1.0, 0.0)));
    float facing = dot(normalize(vRound), v);
    // Threads run together at the outline, where they would only flicker.
    float tilt = (ridge.x * 2.3 + thread.x * 1.5) * smoothstep(0.05, 0.6, facing);
    vec3 n = normalize(smoothN + side * tilt + v * 0.12 + vec3(0.0, ridge.y * 1.1, 0.0));

    float ndotv = dot(n, v);
    float mirror = mirrorShare(ndotv);
    // Clear water: the pond bent through it, a little of its light lost, and the sky on its skin.
    vec3 clear = pondThrough(lensLean(n, v), 0.05) * vec3(0.9, 0.97, 0.96) + uWaterShallowColor * 0.05 * nightDim();
    clear = mix(clear, surroundings(reflect(-v, n)), clamp(mirror * 1.6 + 0.06, 0.0, 0.92));

    // It leaves the spout as glass and takes in air as it falls, first along the threads.
    float fall = smoothstep(0.22, 1.0, vUv.y);
    float threads = ridge.z * 0.5 + thread.z * 0.3
      + texture2D(uNoiseTex, vec2(run.x * 2.0 + 0.61, run.y + 0.71)).b * 0.2;
    float onset = mix(0.5, 0.29, fall);
    float air = smoothstep(onset, onset + 0.22, threads) * mix(0.65, 0.95, fall);
    air = mix(air, 0.9, smoothstep(0.7, 1.0, vUv.y + (threads - 0.5) * 0.35) * 0.85);
    vec3 color = mix(clear, airyWater(n, 0.45 + 0.55 * smoothstep(0.3, 0.7, threads)), air);
    color += glint(n, v, 150.0) * 0.8 * (1.0 - air * 0.7) + glint(n, v, 40.0) * 0.1;

    // Softened over one pixel at the outline. Inside the spout the bamboo shows through.
    float rim = facing * abs(facing);
    float outline = clamp(rim / max(2.4 * fwidth(rim), 1e-4), 0.0, 1.0) * smoothstep(0.02, 0.4, facing);
    float inSpout = 1.0 - smoothstep(0.16, 0.27, vUv.y);
    float alpha = outline * smoothstep(0.0, 0.12, vUv.y) * mix(1.0, 0.3 + 0.5 * air + mirror, inSpout);
    // Its foot breaks up in the white water instead of ending in a line.
    alpha *= 1.0 - smoothstep(0.86, 0.99, vUv.y + (threads - 0.5) * 0.3);
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 1.0));
  }
`;

// ------------------------------------------------------------------------------------------------
// The boiling patch round the plunge
// ------------------------------------------------------------------------------------------------

export const BOIL_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vAxisX;
  varying vec3 vAxisZ;

  void main() {
    vUv = uv;
    vAxisX = mat3(modelMatrix) * vec3(1.0, 0.0, 0.0);
    vAxisZ = mat3(modelMatrix) * vec3(0.0, 0.0, 1.0);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

export const BOIL_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uFoam;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vAxisX;
  varying vec3 vAxisZ;
  ${WATER_OPTICS_GLSL}

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    p.y -= 0.06;
    float r = length(p);
    if (r > 0.98) discard;
    vec3 v = normalize(cameraPosition - vWorldPos);

    // Two copies of the pattern swell outward in turn, each unseen while it starts over: the water
    // always spreads from the jet, without any ring or seam.
    vec2 age = fract(vec2(uTime * 0.9, uTime * 0.9 + 0.5));
    vec2 w = 1.0 - abs(age * 2.0 - 1.0);
    vec2 q1 = p * (0.6 - 0.3 * age.x) + vec2(0.13, 0.71);
    vec2 q2 = p * (0.6 - 0.3 * age.y) + vec2(0.57, 0.29);
    vec3 big = noiseTilt(q1, 0.02) * w.x + noiseTilt(q2, 0.02) * w.y;
    vec3 small = noiseTilt(q1 * 2.6, 0.02) * w.x + noiseTilt(q2 * 2.6, 0.02) * w.y;
    float grain = texture2D(uNoiseTex, q1 * 9.0).b * w.x + texture2D(uNoiseTex, q2 * 9.0).b * w.y;

    // Heaving, broken water: it bends the pond and breaks up the mirrored sky.
    float heave = exp(-r * r * 5.0);
    vec3 fine = noiseTilt(q1 * 6.0, 0.02) * w.x + noiseTilt(q2 * 6.0, 0.02) * w.y;
    vec2 slope = (big.xy * 2.2 + small.xy * 2.4 + fine.xy * 1.5) * heave;
    vec3 n = normalize(vec3(0.0, 1.0, 0.0) + vAxisX * slope.x - vAxisZ * slope.y);
    // As strongly as the water around it, so a koi passing under its edge stays in one piece.
    vec3 water = pondThrough(n - vec3(0.0, 1.0, 0.0), ${f(POND_CONFIG.ripple.refractionStrength)});

    // Bubbles driven under the surface: a pale, soft cloud deep in the green.
    float plume = exp(-r * r * 9.0) * (0.5 + 0.9 * big.z);
    water = mix(water, mix(uWaterShallowColor * 1.35, uSkyReflectColor, 0.4) * nightDim(), clamp(plume * 0.42, 0.0, 0.42));
    water = mix(water, surroundings(reflect(-v, n)), clamp(mirrorShare(dot(n, v)) * 1.4 + length(slope) * 0.07, 0.0, 0.35));
    water += glint(n, v, 420.0) * heave * smoothstep(0.5, 0.72, fine.z) * 0.6;

    // Foam where most air comes up: clumps of fine bubbles, thinning out as they drift away.
    float reach = min(exp(-r * r * 11.0) * uFoam, 1.0);
    float lumps = big.z * 0.45 + small.z * 0.3 + grain * 0.25;
    float edge = 0.8 - 0.5 * reach;
    float foam = smoothstep(edge, edge + 0.16, lumps) * smoothstep(0.03, 0.35, reach);
    foam *= 0.55 + 0.45 * smoothstep(0.35, 0.6, grain);
    vec3 color = mix(water, airyWater(n, 0.35 + 0.65 * smoothstep(0.35, 0.65, small.z)), foam * 0.88);

    gl_FragColor = vec4(color, max(smoothstep(0.03, 0.3, heave), foam) * (1.0 - smoothstep(0.7, 0.98, r)));
  }
`;

// ------------------------------------------------------------------------------------------------
// Sheets of water thrown up round the jet
// ------------------------------------------------------------------------------------------------

/**
 * One instance is one gush: a strip of the ring round the jet, thrown out for a short while. Row
 * v = 1 left first (the rim), v = 0 last (the foot), and each then flies on its own: the sheet
 * rises, leans out, thins and falls exactly as thrown water does.
 */
export const SHEET_VERTEX = /* glsl */ `
  uniform sampler2D uNoiseTex;
  uniform float uImpactZ;
  attribute vec4 aGush; // direction, half width (radians), speed up, speed out
  attribute vec3 aGushTime; // seconds since it began, seconds it lasts, seed
  varying vec2 vAt;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vLife; // 0..1 share of its flight, seed

  vec3 thrown(vec2 at) {
    float across = at.x * 2.0 - 1.0;
    float angle = aGush.x + across * aGush.y;
    float flown = max(aGushTime.x - (1.0 - at.y) * aGushTime.y, 0.0);
    // Uneven push along the strip: the rim runs out into fingers.
    float push = texture2D(uNoiseTex, vec2(at.x * 0.16 + aGushTime.z, aGushTime.z * 3.7)).r;
    float finger = texture2D(uNoiseTex, vec2(at.x * 0.5 + aGushTime.z * 5.1, aGushTime.z)).g;
    float share = (0.45 + 0.6 * push + 0.5 * finger * at.y) * sqrt(max(1.0 - across * across, 0.0));
    float up = aGush.z * share;
    float along = aGush.w * (0.55 + 0.6 * push);
    float radius = ${f(CFG.streamRadius * 0.95)} + along * flown;
    float y = max(up * flown - 4.9 * flown * flown, -0.02);
    return vec3(cos(angle) * radius, y, uImpactZ + sin(angle) * radius + 0.12 * flown);
  }

  void main() {
    vAt = uv;
    vec3 pos = thrown(uv);
    vec3 du = thrown(uv + vec2(0.02, 0.0)) - thrown(uv - vec2(0.02, 0.0));
    vec3 dv = thrown(uv + vec2(0.0, 0.04)) - thrown(uv - vec2(0.0, 0.04));
    vec4 world = modelMatrix * vec4(pos, 1.0);
    vWorldPos = world.xyz;
    vNormal = mat3(modelMatrix) * (cross(du, dv) + vec3(0.0, 1e-7, 0.0));
    vLife = vec2(clamp(aGushTime.x / (aGushTime.y + aGush.z * 0.2041), 0.0, 1.0), aGushTime.z);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

export const SHEET_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vAt;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vLife;
  ${WATER_OPTICS_GLSL}

  void main() {
    if (vWorldPos.y < 0.004) discard;
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 n = normalize(vNormal);
    if (dot(n, v) < 0.0) n = -n;

    // Wrinkles stretched along the throw, and the holes that open as the sheet thins.
    vec2 at = vec2(vAt.x * 0.42, vAt.y * 0.2 - vLife.x * 0.12) + vec2(vLife.y * 4.3, vLife.y * 9.1);
    vec3 wrinkle = noiseTilt(at, 0.012);
    float film = wrinkle.z * 0.62 + texture2D(uNoiseTex, at * 2.7).g * 0.38;
    float tear = mix(0.14, 0.62, vLife.x) - (1.0 - vAt.y) * 0.1;
    float whole = film - tear;
    float mask = smoothstep(0.0, 0.05, whole);
    // Water pulled back by its own skin gathers into beads along every edge.
    float bead = 1.0 - smoothstep(0.02, 0.13, whole);
    bead = max(bead, smoothstep(0.8, 0.97, vAt.y));
    mask *= (1.0 - smoothstep(0.95, 1.0, vAt.y)) * smoothstep(0.0, 0.06, vAt.x) * (1.0 - smoothstep(0.94, 1.0, vAt.x));
    mask *= (1.0 - smoothstep(0.82, 1.0, vLife.x)) * smoothstep(0.004, 0.02, vWorldPos.y);
    if (mask < 0.01) discard;

    // A film is as thin as glass: whichever way it stands, only its wrinkles bend the light.
    vec3 sheetN = n;
    n = normalize(n + vec3(wrinkle.x, 0.0, wrinkle.y) * 5.0);
    float mirror = mirrorShare(dot(n, v));
    vec3 clear = pondThrough(n - sheetN, 0.04) * 0.97;
    clear = mix(clear, surroundings(reflect(-v, n)), clamp(mirror * 1.5 + 0.1, 0.0, 0.95));
    float air = clamp(bead * (0.45 + 0.55 * film) + smoothstep(0.45, 0.7, film) * 0.45, 0.0, 0.9);
    vec3 color = mix(clear, airyWater(n, 0.5 + 0.5 * film), air) + glint(n, v, 180.0);

    // The film itself is nearly invisible; its skin and its beads are what one sees.
    float seen = clamp(0.3 + mirror * 1.2 + bead * 0.6 + air * 0.5, 0.0, 1.0);
    gl_FragColor = vec4(color, mask * seen);
  }
`;

// ------------------------------------------------------------------------------------------------
// Drops, torn water and mist
// ------------------------------------------------------------------------------------------------

/** Camera-facing sprites stretched along their flight. Kind: 0 = drop, 1 = torn water, 2 = mist. */
export const SPRAY_VERTEX = /* glsl */ `
  attribute vec4 aPlace; // position in the fountain's own axes, radius
  attribute vec4 aFlight; // velocity, kind
  attribute vec2 aAge; // 0 = thrown up .. 1 = fallen back, seed
  varying vec2 vP;
  varying vec3 vSide;
  varying vec3 vAlong;
  varying vec3 vView;
  varying float vKind;
  varying vec2 vAge;

  void main() {
    vec3 centre = (modelMatrix * vec4(aPlace.xyz, 1.0)).xyz;
    vec3 velocity = mat3(modelMatrix) * aFlight.xyz;
    vec3 view = normalize(cameraPosition - centre);
    vec3 along = velocity - view * dot(velocity, view);
    float speed = length(along);
    along = speed > 1e-3 ? along / speed : vec3(0.0, 0.0, -1.0);
    float size = aPlace.w;
    vec2 halfSize = vec2(size);
    // Drops smear by the distance flown while the eye takes them in; torn water is drawn out.
    if (aFlight.w < 0.5) halfSize.y += speed * 0.009;
    else if (aFlight.w < 1.5) halfSize = vec2(size * (0.7 + 0.7 * aAge.x), size * (1.2 + speed * 0.6));
    else halfSize *= 0.7 + 1.1 * aAge.x;
    vP = position.xy * 2.0;
    vSide = cross(along, view);
    vAlong = along;
    vView = view;
    vKind = aFlight.w;
    vAge = aAge;
    vec3 world = centre + vSide * vP.x * halfSize.x + along * vP.y * halfSize.y;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

export const SPRAY_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vP;
  varying vec3 vSide;
  varying vec3 vAlong;
  varying vec3 vView;
  varying float vKind;
  varying vec2 vAge;
  ${WATER_OPTICS_GLSL}

  void main() {
    float r2 = dot(vP, vP);
    if (r2 > 1.0) discard;
    vec3 v = normalize(vView);
    vec3 n = normalize(vSide * vP.x + vAlong * vP.y + v * sqrt(1.0 - r2));
    vec3 color;
    float alpha;

    if (vKind < 0.5) {
      // A bead of clear water is a lens: it shows the pond upside down, the sky round its rim, a
      // hard glint on the sunny side and the gathered sunlight on the far one.
      float mirror = mirrorShare(dot(n, v));
      color = pondThrough(lensLean(n, v), 0.11) * 1.15 + uSkyReflectColor * (0.1 + 0.16 * n.y) * nightDim();
      color = mix(color, surroundings(reflect(-v, n)), clamp(mirror * 0.8 + 0.1, 0.0, 0.8));
      vec3 sun = normalize(uSunDir);
      vec3 across = sun - v * dot(sun, v);
      float gathered = pow(clamp(dot(n, normalize(v * 0.75 - across)), 1e-5, 1.0), 9.0);
      vec3 light = uSunColor * gathered * 0.75 * nightDim() + glint(n, v, 45.0) * 1.5;
      color += light;
      // Its middle lets through whatever is behind it, white water included.
      alpha = (1.0 - smoothstep(0.6, 1.0, r2)) * clamp(0.3 + 0.35 * r2 + dot(light, vec3(0.5)), 0.0, 1.0);
    } else if (vKind < 1.5) {
      // Torn water: a tattered handful, clear where thin and white where it is full of air.
      float taper = mix(1.0, 0.45, vP.y * 0.5 + 0.5);
      float body = (1.0 - smoothstep(0.3, 1.0, vP.x * vP.x / (taper * taper))) * (1.0 - smoothstep(0.5, 1.0, vP.y * vP.y));
      vec2 at = vec2(vP.x * 0.17, vP.y * 0.1 - vAge.x * 0.1) + vec2(vAge.y, vAge.y * 7.31);
      vec3 torn = noiseTilt(at, 0.015);
      float film = torn.z * 0.6 + texture2D(uNoiseTex, at * 3.0).g * 0.4;
      float hole = 0.27 + 0.45 * vAge.x;
      float water = body * smoothstep(hole, hole + 0.14, film);
      n = normalize(n * 0.6 + vSide * torn.x * 9.0 + vAlong * torn.y * 9.0 + v * 0.35);
      vec3 clear = mix(pondThrough(lensLean(n, v), 0.05), surroundings(reflect(-v, n)), clamp(mirrorShare(dot(n, v)) * 1.5 + 0.12, 0.0, 0.95));
      float air = smoothstep(hole + 0.02, hole + 0.3, film) * 0.72;
      color = mix(clear, airyWater(n, 0.3 + 0.7 * film), air) + glint(n, v, 90.0) * 0.8;
      alpha = water * 0.8 * smoothstep(0.0, 0.1, vAge.x) * (1.0 - smoothstep(0.6, 1.0, vAge.x));
    } else {
      // Mist too fine to see drop by drop: a breath of light that drifts off.
      float wisp = texture2D(uNoiseTex, vP * 0.14 + vec2(vAge.y, vAge.y * 3.7)).r;
      color = airyWater(vec3(0.0, 1.0, 0.0), 1.0);
      alpha = (1.0 - r2) * (1.0 - r2) * smoothstep(0.38, 0.8, wisp) * 0.11
        * smoothstep(0.0, 0.25, vAge.x) * (1.0 - smoothstep(0.3, 1.0, vAge.x));
    }
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

// ------------------------------------------------------------------------------------------------
// Icicles (winter)
// ------------------------------------------------------------------------------------------------

export const ICICLE_VERTEX = /* glsl */ `
  uniform sampler2D uPond; // as fine as the screen
  attribute vec3 aIce; // 0 at its root .. 1 at its tip, seed, radius here (world units)
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vIce;
  varying vec2 vThin; // its radius in pixels as drawn, and as it is

  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    // A needle ends finer than a pixel. It is drawn a pixel wide to its tip and fades out instead,
    // or it would break up into dots; half a pixel more leaves room for a soft outline.
    float pixel = 2.0 * (projectionMatrix * viewMatrix * world).w / (projectionMatrix[1][1] * float(textureSize(uPond, 0).y));
    vThin = vec2(max(aIce.z / pixel, 0.6) + 0.5, aIce.z / pixel);
    vNormal = mat3(modelMatrix) * normal;
    world.xyz += vNormal * (vThin.x * pixel - aIce.z);
    vWorldPos = world.xyz;
    vIce = aIce.xy;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

/**
 * Clear ice, with the optics of the water it froze from: a dark, glassy shaft that lets the wet stone
 * show through, drawn by its bright edges and the light caught in it. Frosted only where it began.
 * It is a few pixels wide: whatever is narrower than one is widened to one and dimmed.
 */
export const ICICLE_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vIce;
  varying vec2 vThin;
  ${WATER_OPTICS_GLSL}

  // An upright rod gathers light from any height into one thin line down its length, where it faces
  // halfway between the light and the viewer. 'across': place on the shaft (-1 .. 1).
  float lineOfLight(float across, vec3 side, vec3 v, vec3 l) {
    vec2 h = l.xz / max(length(l.xz), 1e-3) + v.xz / max(length(v.xz), 1e-3);
    float off = (across - dot(h / max(length(h), 1e-3), side.xz)) * vThin.x;
    float width = max(${f(ICE.lineWidth)} * vThin.x, 0.7);
    return exp(-off * off / (width * width)) * min(${f(ICE.lineWidth)} * vThin.x / width + 0.35, 1.0);
  }

  void main() {
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 n = normalize(vNormal);
    vec3 side = vec3(v.z, 0.0, -v.x) / max(length(v.xz), 1e-4);
    float across = clamp(dot(n, side), -1.0, 1.0);
    vec3 sky = uSkyReflectColor * nightDim() + uLampColor * uLampLevel;

    vec3 color = pondThrough(lensLean(n, v), ${f(ICE.bend)}) * vec3(0.9, 0.97, 1.0);
    // Along its edges the whole sky is bent into a narrow bright seam.
    float outer = min(abs(across) + 0.5 / vThin.x, 1.0);
    float facing = length(v.xz) * sqrt(1.0 - outer * outer);
    float rim = pow(max(1.0 - facing, 1e-5), ${f(ICE.rimSharpness)});
    color = mix(color, surroundings(reflect(-v, n)), clamp(mirrorShare(min(facing, 0.999)), 0.0, 0.5));
    color += sky * (${f(ICE.rim)} * rim);

    // Air frozen in where it began: a frosted collar.
    float air = texture2D(uNoiseTex, vec2(vIce.y * 7.3, vIce.x * 0.6 + vIce.y)).g;
    float milk = ${f(ICE.milk)} * (1.0 - smoothstep(${f(ICE.collar * 0.35)}, ${f(ICE.collar)}, vIce.x + (air - 0.5) * 0.08));
    color = mix(color, airyWater(n, 0.8), milk);

    vec3 sunward = normalize(uSunDir) + vec3(${f(-POND_CONFIG.koi.shadowSlant[0])}, 0.0, ${f(-POND_CONFIG.koi.shadowSlant[1])});
    vec3 light = uSunColor * (lineOfLight(across, side, v, sunward) * nightDim());
    light += uLampColor * (lineOfLight(across, side, v, LAMP_DIR) * uLampLevel);
    // Stronger here and weaker there, by the rings that drop after drop has left.
    light *= ${f(ICE.line)} * (0.35 + 0.9 * smoothstep(0.3, 0.7, air));
    color += light;

    float seen = clamp(${f(ICE.body)} + rim * ${f(ICE.edge)} + milk * 0.75 + dot(light, vec3(0.3)), 0.0, 1.0);
    // Soft outline, and less of it where it is finer than a pixel.
    seen *= clamp((1.0 - abs(across)) * vThin.x, 0.0, 1.0) * min(vThin.y / 0.6, 1.0);
    gl_FragColor = vec4(color, seen);
  }
`;
