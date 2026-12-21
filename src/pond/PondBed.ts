import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { MoodPreset } from '../types/pond';
import { NIGHT_LIGHTING_GLSL, glslFloat as f } from '../utils/nightLightingGlsl';

const NL = POND_CONFIG.nightLighting;

const BED_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormal;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const BED_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform float uCausticStrength;
  uniform float uCausticFocus;
  uniform float uCausticGain;
  uniform float uCausticDim;
  uniform float uCausticSunShift;
  uniform vec2 uHalfSize;
  uniform sampler2D uNoiseTex;
  uniform sampler2D uRippleMap;
  uniform vec2 uRippleTexel;
  uniform float uRippleEncoded;
  uniform vec2 uWaterSpan;
  uniform float uCloudShadowStrength;
  uniform vec2 uCloudOffset;
  uniform float uLightningFlash;
  ${NIGHT_LIGHTING_GLSL}

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormal;

  // Exact power-of-2 integer-polynomial hash (0.00390625 = 2^-8 is bit-exact in binary float,
  // all intermediates stay exact integers << 2^24 -> zero FMA/precision cell-boundary seams).
  float mod256(float x) {
    return x - floor(x * 0.00390625) * 256.0;
  }

  vec2 hash22(vec2 p) {
    float px = mod256(p.x);
    float py = mod256(p.y);
    float u = mod256(2.0 * px * px + 37.0 * px + 17.0);
    float v = mod256(2.0 * py * py + 53.0 * py + 29.0);
    float uvSum = u + v;
    float uvDiff = u - v;
    float m1 = mod256(2.0 * uvSum * uvSum + 71.0 * u + 113.0 * v + 41.0);
    float m2 = mod256(2.0 * uvDiff * uvDiff + 97.0 * v + 43.0 * u + 83.0);
    return vec2(m1, m2) * 0.00390625;
  }

  // Hardware-filtered C2-smooth periodic FBM from shared uNoiseTex (zero grid-cutoff artifacts).
  float texFbm(vec2 p) {
    vec4 s1 = texture2D(uNoiseTex, p * 0.075);
    vec4 s2 = texture2D(uNoiseTex, p * 0.15 + vec2(0.41, 0.27));
    return s1.r * 0.40 + s1.g * 0.30 + s2.g * 0.20 + s2.b * 0.10;
  }

  float sampleRipple(vec2 uv) {
    float raw = texture2D(uRippleMap, clamp(uv, 0.002, 0.998)).r;
    return mix(raw, (raw - 0.5) * 2.0, uRippleEncoded);
  }

  // Smooth river-bed pebble mosaic (Voronoi F1/F2 stone cells + sandy silt crevices).
  // Returns vec3(stoneHeight, stoneIdHash, creviceMask).
  vec3 riverPebbles(vec2 p) {
    vec2 n = floor(p);
    vec2 f = fract(p);

    float md1 = 8.0;
    float md2 = 8.0;
    float cellHash = 0.0;

    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        vec2 r = g + o * 0.78 - f;
        float d = dot(r, r);
        if (d < md1) {
          md2 = md1;
          md1 = d;
          cellHash = o.x;
        } else if (d < md2) {
          md2 = d;
        }
      }
    }

    float edgeDist = sqrt(md2) - sqrt(md1);
    float stoneMask = smoothstep(0.02, 0.24, edgeDist);
    float dome = clamp(1.0 - sqrt(md1) * 1.12, 0.0, 1.0) * stoneMask;
    return vec3(dome, cellHash, stoneMask);
  }

  // Organic fluid Voronoi sunlight caustics with strong liquid domain warping (no hard geometric web).
  float voronoiCaustic(vec2 p, float t) {
    vec2 warp = vec2(
      sin(p.y * 1.65 + t * 0.62) + cos((p.x + p.y) * 0.95 - t * 0.44),
      cos(p.x * 1.55 - t * 0.56) + sin((p.x - p.y) * 0.90 + t * 0.50)
    ) * 0.34;
    p += warp;

    vec2 n = floor(p);
    vec2 f = fract(p);
    float d1 = 8.0;
    float d2 = 8.0;

    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        o = 0.5 + 0.44 * sin(t * 0.84 + 6.2831 * o);
        vec2 r = g + o - f;
        float d = dot(r, r);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    float ridge = clamp(sqrt(d2) - sqrt(d1), 0.0, 1.0);
    return pow(clamp(1.0 - ridge * 2.55, 0.0, 1.0), 3.6);
  }

  // Computes convex wave-crest lensing from the live GPU ripple map at a projected UV.
  float rippleCausticSample(vec2 uv) {
    // Isotropic 9-point curvature (same weights as the solver) so thin, short-wavelength
    // rings focus into round caustic lines instead of squarish grid-aligned ones.
    vec2 tx = vec2(uRippleTexel.x * 1.2, 0.0);
    vec2 ty = vec2(0.0, uRippleTexel.y * 1.2);
    float c = sampleRipple(uv);
    float axial = sampleRipple(uv - tx) + sampleRipple(uv + tx) +
                  sampleRipple(uv - ty) + sampleRipple(uv + ty);
    float diag = sampleRipple(uv - tx - ty) + sampleRipple(uv + tx - ty) +
                 sampleRipple(uv - tx + ty) + sampleRipple(uv + tx + ty);
    return c - (0.20 * axial + 0.05 * diag);
  }

  void main() {
    // 1. Multi-scale sunlit Japanese spring riverbed stones & warm mineral sand.
    vec2 stoneWarp = vec2(texFbm(vWorldPos.xz * 1.1) - 0.5, texFbm(vWorldPos.xz * 1.1 + vec2(5.2, 1.7)) - 0.5) * 0.35;
    vec3 bigStones = riverPebbles(vWorldPos.xz * 1.25 + stoneWarp);
    vec3 smallStones = riverPebbles(vWorldPos.xz * 3.10 + stoneWarp * 0.7 + vec2(4.2, -3.1));
    float sandCover = texFbm(vWorldPos.xz * 0.62);
    float mossPatch = smoothstep(0.46, 0.82, texFbm(vWorldPos.xz * 0.95 + vec2(12.4, 3.7)));

    // Natural mineral palette per pebble (warm river sandstone, cool slate, pale jade quartz)
    // harmonized through clear jade-teal spring water so colorful koi pop effortlessly.
    vec3 mineralWarm = vec3(0.22, 0.21, 0.17);
    vec3 mineralCool = vec3(0.11, 0.19, 0.20);
    vec3 mineralPale = vec3(0.24, 0.28, 0.26);
    vec3 rawStone = mix(mineralCool, mineralWarm, smoothstep(0.18, 0.82, bigStones.y));
    rawStone = mix(rawStone, mineralPale, smoothstep(0.65, 0.96, smallStones.y) * 0.42);

    // Clear water tint & sand-bed base (calm, rich, inviting depth).
    vec3 waterTint = mix(uDeepColor, uShallowColor, 0.42 + 0.34 * sandCover);
    vec3 sandBed = mix(waterTint * 0.74, mineralWarm * 0.36 + waterTint * 0.64, 0.40);
    vec3 tintedStone = mix(waterTint * 0.84, rawStone * (0.38 + waterTint * 1.55), 0.64);

    float pebbleBlend = mix(bigStones.z, smallStones.z, 0.42) * (0.36 + 0.52 * (1.0 - sandCover * 0.7));
    float domeLit = 0.78 + 0.34 * bigStones.x + 0.14 * smallStones.x;
    vec3 floorColor = mix(sandBed * 0.78, tintedStone * domeLit, pebbleBlend);

    // Subtle sunlit emerald moss nestled organically along select cobbles.
    vec3 mossColor = mix(uDeepColor, uShallowColor, 0.65) * vec3(0.74, 1.24, 0.80);
    floorColor = mix(floorColor, mossColor * 0.92, mossPatch * 0.30);

    // Gentle radial pool-of-light shading toward the serene garden edges (never pitch black).
    vec2 normPos = vWorldPos.xz / max(uHalfSize, vec2(0.1));
    float bankShade = smoothstep(0.55, 1.40, length(normPos));
    floorColor *= mix(1.04, 0.66, bankShade);

    // Drifting overhead cloud shadow patches across the pond floor (synced with WaterSurface uCloudOffset).
    vec2 cCloudUv1 = vWorldPos.xz * 0.022 - uCloudOffset;
    vec2 cCloudUv2 = vWorldPos.xz * 0.044 - uCloudOffset * 2.0 + vec2(0.31, -0.17);
    vec4 cc1 = texture2D(uNoiseTex, cCloudUv1);
    vec4 cc2 = texture2D(uNoiseTex, cCloudUv2);
    float cloudPatch = cc1.r * 0.48 + cc1.a * 0.24 + cc2.g * 0.20 + cc2.b * 0.08;
    float cloudSunMask = mix(1.0, 0.42 + 0.58 * smoothstep(0.32, 0.74, cloudPatch), uCloudShadowStrength);
    floorColor *= mix(1.0, cloudSunMask, 0.45);

    // 2. Soft dappled chromatic Voronoi sunlight caustics dancing gently on the riverbed.
    vec2 sunProj = normalize(uSunDir).xz;
    vec2 cDisp = sunProj * 0.028;
    vec2 cUv1 = vWorldPos.xz * 0.72 + vec2(uTime * 0.052, uTime * 0.036);
    vec2 cUv2 = vWorldPos.xz * 1.08 - vec2(uTime * 0.042, -uTime * 0.048);

    float c1R = voronoiCaustic(cUv1 + cDisp, uTime);
    float c1G = voronoiCaustic(cUv1, uTime);
    float c1B = voronoiCaustic(cUv1 - cDisp, uTime);
    float c2G = voronoiCaustic(cUv2, uTime * 1.15);

    // Dappled garden canopy sun-patches so caustics shimmer in organic pools instead of a rigid grid.
    float dapple = 0.38 + 0.62 * smoothstep(0.28, 0.78, texFbm(vWorldPos.xz * 0.36 + vec2(uTime * 0.015, -uTime * 0.012)));

    vec3 ambientCaustic = vec3(
      c1R * 0.56 + c2G * 0.44,
      c1G * 0.56 + c2G * 0.44,
      c1B * 0.56 + c2G * 0.44
    ) * dapple;

    // 3. LIVE interactive ripple-driven chromatic caustics projected from the surface wavefield!
    // Sample the ripple where the camera's line of sight to this floor point crosses the water
    // (y = 0), so on screen the floor rings sit right under the surface rings that cause them,
    // plus a small shift along the sunlight for a hint of physical offset.
    float bedDepth = max(0.2, -vWorldPos.y);
    float viewCross = cameraPosition.y / max(cameraPosition.y - vWorldPos.y, 0.001);
    vec2 viewXZ = cameraPosition.xz + (vWorldPos.xz - cameraPosition.xz) * viewCross;
    vec2 surfaceXZ = viewXZ + (uSunDir.xz / max(uSunDir.y, 0.35)) * bedDepth * uCausticSunShift;
    vec2 rUv = vec2(
      surfaceXZ.x / max(uWaterSpan.x, 0.1) + 0.5,
      0.5 - surfaceXZ.y / max(uWaterSpan.y, 0.1)
    );
    // Ripple UV v runs toward world -Z, so flip the sun's Z when offsetting in ripple UV.
    vec2 rDisp = vec2(sunProj.x, -sunProj.y) * uRippleTexel * 0.35;
    float lensR = rippleCausticSample(rUv + rDisp);
    float lensG = rippleCausticSample(rUv);
    float lensB = rippleCausticSample(rUv - rDisp);

    // Lens focusing: convex crests concentrate sunlight into crisp bright lines on the stones;
    // the light they gather leaves the wider gaps between them slightly dimmer.
    vec3 focusGain = 1.0 / max(1.0 - vec3(lensR, lensG, lensB) * uCausticFocus, vec3(0.12)) - 1.0;
    vec3 liveCaustic = clamp(focusGain, 0.0, 3.0) * uCausticGain;
    float liveDim = 1.0 - clamp(-focusGain.g, 0.0, 1.0) * uCausticDim;

    float lightMask = (1.0 - bankShade * 0.45) * cloudSunMask;
    vec3 totalCaustic = (ambientCaustic * 0.15 + liveCaustic * 0.85) * uSunColor * uCausticStrength * lightMask;

    // 4. Designed evening/night lighting (POND_CONFIG.nightLighting): the recessed perimeter
    //    fixtures graze the stones near the walls in soft overlapping scallops that fade toward
    //    the middle, and a faint overhead key keeps the bed readable but dark, so the lit koi
    //    stand out against it. Stones show their own dry greys and sands, not an amber cast.
    vec3 nightLight = vec3(0.0);
    if (uUnderwaterLightIntensity > 0.005) {
      vec3 stoneAlbedo = mix(mineralWarm * 0.85, rawStone * domeLit, pebbleBlend);
      vec3 wash = vec3(0.0);
      for (int i = 0; i < NIGHT_LIGHT_COUNT; i++) {
        vec3 toLamp;
        vec3 beam = nightFixtureBeam(vWorldPos, uUnderwaterLightPos[i], toLamp);
        // Grazing incidence (squared) and a second falloff keep each fixture's light to a soft
        // scallop on the stones near its wall.
        float incidence = max(toLamp.y, 0.0);
        wash += beam * beam.g * incidence * incidence * 2.0;
      }
      // Surface ripples focus the overhead key into faint moving caustic lines on the stones.
      float keyFill = ${f(NL.bedKeyFill)} * normalize(NIGHT_KEY_DIR).y * (1.0 + liveCaustic.g * 1.4) * liveDim;
      nightLight = stoneAlbedo * uUnderwaterLightColor
                 * (wash * ${f(NL.bedWashGain)} + keyFill) * uUnderwaterLightIntensity;
    }

    // Subtle cool blue-white storm illumination across the riverbed during lightning flashes.
    vec3 lightningBed = vec3(0.45, 0.62, 0.82) * uLightningFlash * (0.12 + 0.18 * liveCaustic.g);

    gl_FragColor = vec4(floorColor * liveDim + totalCaustic + nightLight + lightningBed, 1.0);
  }
`;

/**
 * Serene, sun-dappled Japanese spring garden pond bed.
 * Combines a multi-scale procedural river-stone & mineral-sand shader with dappled chromatic
 * Voronoi sunlight caustics, LIVE ripple-projected surface caustics, drifting cloud shadows,
 * the designed perimeter night-lighting wash, and organic submerged perimeter garden stones.
 */
export class PondBed {
  public readonly group = new THREE.Group();
  private readonly floorMesh: THREE.Mesh;
  private readonly floorMaterial: THREE.ShaderMaterial;
  private readonly bouldersMesh: THREE.InstancedMesh;
  private readonly bouldersMaterial: THREE.MeshStandardMaterial;
  private readonly tmpColor = new THREE.Color();
  private readonly tmpVec = new THREE.Vector3();
  private floorSpanX: number;
  private floorSpanZ: number;

  constructor(
    halfWidth: number,
    halfHeight: number,
    waterSpanX: number,
    waterSpanZ: number,
    rippleTexture: THREE.Texture,
    rippleTexel: THREE.Vector2,
    rippleEncoded: boolean,
    mood: MoodPreset,
    underwaterLightPositions: readonly THREE.Vector3[],
    noiseTexture: THREE.Texture,
    sharedCloudOffset: THREE.Vector2 = new THREE.Vector2(),
  ) {
    const bedY = -POND_CONFIG.bedDepth;

    // 1. Gently undulating natural spring riverbed floor (sized generously for refraction overscan).
    this.floorSpanX = halfWidth * 3.1;
    this.floorSpanZ = halfHeight * 3.1;
    const floorGeo = PondBed.createFloorGeometry(this.floorSpanX, this.floorSpanZ);

    this.floorMaterial = new THREE.ShaderMaterial({
      vertexShader: BED_VERTEX,
      fragmentShader: BED_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uDeepColor: { value: new THREE.Color(mood.waterDeepColor) },
        uShallowColor: { value: new THREE.Color(mood.waterShallowColor) },
        uSunColor: { value: new THREE.Color(mood.sunColor) },
        uSunDir: { value: new THREE.Vector3(...mood.sunDirection).normalize() },
        uCausticStrength: { value: mood.causticStrength },
        uCausticFocus: { value: POND_CONFIG.ripple.causticFocus },
        uCausticGain: { value: POND_CONFIG.ripple.causticGain },
        uCausticDim: { value: POND_CONFIG.ripple.causticDim },
        uCausticSunShift: { value: POND_CONFIG.ripple.causticSunShift },
        uHalfSize: { value: new THREE.Vector2(halfWidth, halfHeight) },
        uNoiseTex: { value: noiseTexture },
        uRippleMap: { value: rippleTexture },
        // Shared by reference with RippleSimulation, which updates it in place on resize.
        uRippleTexel: { value: rippleTexel },
        uRippleEncoded: { value: rippleEncoded ? 1.0 : 0.0 },
        uWaterSpan: { value: new THREE.Vector2(waterSpanX, waterSpanZ) },
        uCloudShadowStrength: { value: 0.15 },
        // Shared by reference with PondEngine so water & riverbed cloud shadows stay synced seamlessly.
        uCloudOffset: { value: sharedCloudOffset },
        uLightningFlash: { value: 0.0 },
        uUnderwaterLightIntensity: { value: 0.0 },
        uUnderwaterLightColor: { value: new THREE.Color(POND_CONFIG.nightLighting.colorDusk) },
        uUnderwaterLightPos: { value: underwaterLightPositions },
      },
    });

    this.floorMesh = new THREE.Mesh(floorGeo, this.floorMaterial);
    this.floorMesh.position.y = bedY;
    this.group.add(this.floorMesh);

    // 2. Sculpted organic submerged perimeter garden boulders nestled into the outer rim.
    const boulderCount = 16;
    const boulderGeo = new THREE.DodecahedronGeometry(0.46, 2);
    const bPos = boulderGeo.attributes.position;
    for (let i = 0; i < bPos.count; i++) {
      const x = bPos.getX(i);
      const y = bPos.getY(i);
      const z = bPos.getZ(i);
      const facet =
        1.0 +
        0.16 * Math.sin(x * 5.2 + z * 3.8) +
        0.10 * Math.cos(y * 6.4 - x * 4.1);
      bPos.setXYZ(i, x * 1.12 * facet, y * 0.44 * facet, z * 0.94 * facet);
    }
    boulderGeo.computeVertexNormals();

    this.bouldersMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(mood.waterDeepColor).lerp(new THREE.Color(0x52736d), 0.38),
      roughness: 0.92,
      metalness: 0.0,
      transparent: true,
      opacity: 0.54,
    });
    this.bouldersMesh = new THREE.InstancedMesh(boulderGeo, this.bouldersMaterial, boulderCount);
    this.populateBoulders(halfWidth, halfHeight, bedY, boulderCount);
    this.group.add(this.bouldersMesh);
  }

  public update(elapsedTime: number, rippleTexture: THREE.Texture, lightningFlash = 0): void {
    this.floorMaterial.uniforms.uTime.value = elapsedTime;
    this.floorMaterial.uniforms.uRippleMap.value = rippleTexture;
    this.floorMaterial.uniforms.uLightningFlash.value = lightningFlash;
  }

  public resize(halfWidth: number, halfHeight: number, waterSpanX: number, waterSpanZ: number): void {
    (this.floorMaterial.uniforms.uHalfSize.value as THREE.Vector2).set(halfWidth, halfHeight);
    (this.floorMaterial.uniforms.uWaterSpan.value as THREE.Vector2).set(waterSpanX, waterSpanZ);

    // Rebuild floor geometry if device rotation / viewport resize expands beyond the current mesh span.
    const neededX = halfWidth * 3.1;
    const neededZ = halfHeight * 3.1;
    if (neededX > this.floorSpanX * 0.96 || neededZ > this.floorSpanZ * 0.96) {
      this.floorSpanX = Math.max(this.floorSpanX, neededX);
      this.floorSpanZ = Math.max(this.floorSpanZ, neededZ);
      this.floorMesh.geometry.dispose();
      this.floorMesh.geometry = PondBed.createFloorGeometry(this.floorSpanX, this.floorSpanZ);
    }
  }

  private static createFloorGeometry(spanX: number, spanZ: number): THREE.PlaneGeometry {
    const floorGeo = new THREE.PlaneGeometry(spanX, spanZ, 28, 28);
    floorGeo.rotateX(-Math.PI / 2);
    const pos = floorGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const undulation =
        Math.sin(x * 0.48) * Math.cos(z * 0.42) * 0.14 + Math.sin(x * 1.1 + z * 0.9) * 0.04;
      pos.setY(i, undulation);
    }
    floorGeo.computeVertexNormals();
    return floorGeo;
  }

  public applyMood(mood: MoodPreset, lerpFactor = 1): void {
    const u = this.floorMaterial.uniforms;
    (u.uDeepColor.value as THREE.Color).lerp(this.tmpColor.setHex(mood.waterDeepColor), lerpFactor);
    (u.uShallowColor.value as THREE.Color).lerp(this.tmpColor.setHex(mood.waterShallowColor), lerpFactor);
    (u.uSunColor.value as THREE.Color).lerp(this.tmpColor.setHex(mood.sunColor), lerpFactor);
    (u.uSunDir.value as THREE.Vector3)
      .lerp(this.tmpVec.set(...mood.sunDirection).normalize(), lerpFactor)
      .normalize();
    u.uCausticStrength.value = THREE.MathUtils.lerp(
      u.uCausticStrength.value as number,
      mood.causticStrength,
      lerpFactor,
    );

    if ('underwaterLightIntensity' in mood) {
      const atm = mood as import('../types/pond').AtmosphereState;
      u.uCloudShadowStrength.value = THREE.MathUtils.lerp(
        u.uCloudShadowStrength.value as number,
        atm.cloudShadowStrength,
        lerpFactor,
      );
      u.uUnderwaterLightIntensity.value = THREE.MathUtils.lerp(
        u.uUnderwaterLightIntensity.value as number,
        atm.underwaterLightIntensity,
        lerpFactor,
      );
      (u.uUnderwaterLightColor.value as THREE.Color).lerp(
        this.tmpColor.setHex(atm.underwaterLightColor),
        lerpFactor,
      );
    }

    this.tmpColor.setHex(mood.waterDeepColor).lerp(PondBed.BOULDER_TINT, 0.38);
    this.bouldersMaterial.color.lerp(this.tmpColor, lerpFactor);
  }

  private static readonly BOULDER_TINT = new THREE.Color(0x52736d);

  public dispose(): void {
    this.floorMesh.geometry.dispose();
    this.floorMaterial.dispose();
    this.bouldersMesh.geometry.dispose();
    this.bouldersMaterial.dispose();
  }

  private populateBoulders(
    halfWidth: number,
    halfHeight: number,
    bedY: number,
    count: number,
  ): void {
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const spanX = Math.max(halfWidth * 1.12, 3.8);
    const spanZ = Math.max(halfHeight * 1.12, 5.4);

    let seed = 4201;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.35;
      const radiusScale = 0.96 + rand() * 0.24;
      const x = Math.cos(angle) * spanX * radiusScale;
      const z = Math.sin(angle) * spanZ * radiusScale;

      const sx = 0.68 + rand() * 0.85;
      const sy = 0.65 + rand() * 0.45;
      const sz = 0.62 + rand() * 0.82;

      dummy.position.set(x, bedY + 0.04, z);
      dummy.rotation.set(rand() * 0.22, rand() * Math.PI * 2, rand() * 0.22);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      this.bouldersMesh.setMatrixAt(i, dummy.matrix);

      // Natural river-stone mineral variation (multiplied with mood-tinted boulder material).
      color.setHex(i % 2 === 0 ? 0x7a918a : 0x8b8a7c).multiplyScalar(0.75 + rand() * 0.26);
      this.bouldersMesh.setColorAt(i, color);
    }

    this.bouldersMesh.instanceMatrix.needsUpdate = true;
    if (this.bouldersMesh.instanceColor) {
      this.bouldersMesh.instanceColor.needsUpdate = true;
    }
  }
}
