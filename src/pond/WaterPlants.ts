import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { glslFloat as f } from '../utils/overheadLightGlsl';
import { UNDERWATER_SHADING_GLSL, type UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { createRng } from './rockGeometry';
import { PLANT_KIND, type PlantBed, type PondHabitat } from './PondHabitat';
import type { UnderwaterCurrent } from './UnderwaterCurrent';

const OL = POND_CONFIG.overheadLight;
/** Two body spheres per koi (front and middle of the body) push leaves aside. */
export const PLANT_KOI_SPHERES = POND_CONFIG.koi.maxCount * 2;
const NIBBLE_SLOTS = 4;
const SURGE = POND_CONFIG.habitat.undercurrent;
const WINTER = POND_CONFIG.winter.plants;
const AUTUMN = POND_CONFIG.autumn.plants;

/** Part tags stored in `aBlade.z`. */
const PART = { ribbon: 0, rosetteLeaf: 1, stem: 2, whorl: 3 } as const;

const PLANT_VERTEX = /* glsl */ `
  #define KOI_SPHERES ${PLANT_KOI_SPHERES}
  #define NIBBLE_SLOTS ${NIBBLE_SLOTS}
  attribute vec3 aRoot;
  attribute vec4 aBlade;   // t along the plant (0 root .. 1 tip), flexibility, part tag, random
  attribute vec3 aTint;

  uniform float uTime;
  uniform vec2 uCurrentDir;
  uniform float uSwayAmp;
  uniform float uPushGain;
  uniform float uWinterMix;
  uniform vec4 uSurge; // undercurrent: direction, way its front has come, strength
  uniform vec4 uKoiSpheres[KOI_SPHERES];
  uniform vec4 uNibbles[NIBBLE_SLOTS];

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying vec3 vTint;
  varying vec2 vBlade;
  varying float vPart;

  void main() {
    vec3 p = position;
    float t = aBlade.x;
    float bend = t * t * aBlade.y;
    // Winter: died back, lower and stiffer.
    if (uWinterMix > 0.0) {
      p.y = aRoot.y + (p.y - aRoot.y) * mix(1.0, ${f(WINTER.height)}, uWinterMix);
      bend *= mix(1.0, ${f(WINTER.sway)}, uWinterMix);
    }
    float h = max(p.y - aRoot.y, 0.0);

    // Slow underwater current: a steady lean with a long, lazy sway and a little flutter.
    float ph = uTime * 0.55 + aBlade.w * 6.2831 + aRoot.x * 0.6 + aRoot.z * 0.45;
    vec2 cross = vec2(-uCurrentDir.y, uCurrentDir.x);
    vec2 disp = (uCurrentDir * (0.45 + 0.55 * sin(ph)) + cross * sin(ph * 1.63 + 1.3) * 0.55) * uSwayAmp * bend;
    disp += cross * sin(uTime * 2.3 + aBlade.w * 17.0) * 0.008 * bend;

    // A surge of the undercurrent lays the plant over as its front passes (same build-up as
    // \`UnderwaterCurrent.strengthAt()\`) and sets it trembling.
    float surge = uSurge.w * smoothstep(0.0, ${f(SURGE.riseLength)}, uSurge.z - dot(aRoot.xz, uSurge.xy));
    vec2 surgeCross = vec2(-uSurge.y, uSurge.x);
    float lean = 0.85 + 0.15 * sin(uTime * 2.9 + aBlade.w * 6.2831 - dot(aRoot.xz, uSurge.xy) * 1.7);
    disp += (uSurge.xy * lean * ${f(SURGE.plantLean)} + surgeCross * sin(uTime * 5.3 + aBlade.w * 23.0) * 0.03) * surge * bend;

    // Koi swimming through the bed push the leaves aside.
    for (int i = 0; i < KOI_SPHERES; i++) {
      vec4 s = uKoiSpheres[i];
      vec3 d = p - s.xyz;
      float dist = length(d);
      if (s.w > 0.0 && dist < s.w) {
        vec2 away = d.xz / max(length(d.xz), 0.02);
        disp += away * (s.w - dist) * uPushGain * (0.25 + 0.75 * t) * min(1.0, aBlade.y + 0.3);
      }
    }

    // A nibbling koi tugs the leaves it grazes toward its mouth and shakes them.
    for (int i = 0; i < NIBBLE_SLOTS; i++) {
      vec4 n = uNibbles[i];
      vec3 d = n.xyz - p;
      float w = exp(-dot(d, d) * 18.0) * n.w;
      disp += d.xz * w * 1.6 + cross * sin(uTime * 31.0 + aBlade.w * 9.0) * w * 0.05;
    }

    // Bending keeps the leaf length: the more it is pushed over, the lower its tip.
    float dl = length(disp);
    p.xz += disp;
    p.y -= min(dl * dl / max(2.0 * h, 0.06), h * 0.55);

    vWorldPos = p;
    vNormal = normal;
    vUv = uv;
    vTint = aTint;
    vBlade = aBlade.xw;
    vPart = aBlade.z;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

const PLANT_FRAGMENT = /* glsl */ `
  precision highp float;
  ${UNDERWATER_SHADING_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying vec3 vTint;
  varying vec2 vBlade;
  varying float vPart;

  void main() {
    vec3 p = vWorldPos;
    float t = vBlade.x;
    vec3 albedo = vTint;
    float thin = 0.5;

    if (vPart > 2.5) {
      // Hornwort whorl: a ring of forked, needle-fine leaves around the stem node.
      vec2 q = vUv;
      float r = length(q);
      if (r > 1.0) discard;
      float a = atan(q.y, q.x) + vBlade.y * 6.2831;
      float spoke = abs(fract(a * 1.432394) - 0.5) * 2.0; // 9 needles
      float width = mix(0.5, 0.12, r);
      if (spoke * r > width * 0.55 || r < 0.08 && spoke > 0.9) discard;
      albedo *= 0.85 + 0.35 * r;
      thin = 0.75;
    } else if (vPart > 1.5) {
      albedo *= 0.75;
      thin = 0.2;
    } else if (vPart > 0.5) {
      // Arrowhead leaf: paler midrib and veins, darker margins.
      float across = abs(vUv.x);
      albedo *= 1.0 + 0.35 * (1.0 - smoothstep(0.0, 0.12, across)) - 0.22 * smoothstep(0.6, 1.0, across);
      albedo *= 0.94 + 0.08 * sin(vUv.y * 40.0 + across * 12.0);
      thin = 0.45;
    } else {
      // Eelgrass ribbon: fine parallel veins, paler translucent tips, browned old ends.
      float across = abs(vUv.x);
      albedo *= 0.92 + 0.1 * sin(across * 18.0);
      albedo = mix(albedo, albedo * vec3(1.25, 1.18, 0.75), smoothstep(0.7, 1.0, t) * 0.5);
      albedo = mix(albedo, vec3(0.13, 0.1, 0.04), smoothstep(0.82, 1.0, t) * step(0.6, vBlade.y) * 0.55);
      thin = 0.65;
    }

    if (uAutumnMix > 0.0) {
      // The older leaves have turned, from their tips down.
      float turned = smoothstep(0.55, 1.05, vBlade.y * 0.75 + t * 0.55) * ${f(AUTUMN.turned)};
      albedo = mix(albedo, mix(albedo * vec3(${AUTUMN.tint.map(f).join(', ')}), vec3(${AUTUMN.straw.map(f).join(', ')}), turned), uAutumnMix);
    }
    if (uWinterMix > 0.0) albedo = mix(albedo, albedo * vec3(${WINTER.tint.map(f).join(', ')}), uWinterMix * ${f(WINTER.tintMix)});

    vec3 N = normalize(gl_FrontFacing ? vNormal : -vNormal);
    // Leaves are lit from either side; mostly by the bright water above.
    vec3 Nlit = normalize(N + vec3(0.0, 0.8, 0.0));
    float ao = mix(0.42, 1.0, smoothstep(0.0, 0.55, t));
    // Dimmer at night so the lit koi stay the brightest thing in the pond.
    vec3 col = floorDayLight(albedo, p, Nlit, ao, 0.6) * mix(1.0, 0.6, uNight);

    float cloud = cloudSunMaskAt(p.xz);
    col *= mix(1.0, cloud, 0.45);
    float bank = bankShadeAt(p.xz);
    col *= mix(1.04, 0.7, bank);

    // Sunlight shining through the thin leaves (stronger toward the tips) and dancing caustics.
    float liveDim;
    vec3 live = liveRippleCaustic(p, liveDim);
    float sunUp = clamp(normalize(uSunDir).y, 0.0, 1.0);
    vec3 glow = albedo * uSunColor * thin * (0.14 + 0.3 * t) * sunUp * cloud * (0.2 + uCausticStrength);
    vec3 caustic = (vec3(ambientCaustic(p)) * 0.2 + live * 0.7) * uSunColor * uCausticStrength * (0.3 + 0.7 * t) * cloud * 0.8;
    col = col * mix(1.0, liveDim, 0.5) + glow + caustic * albedo * 3.0;

    col += albedo * ao * lampLightBelow(vec3(N.x, abs(N.y), N.z), -p.y) * ${f(OL.plantGain)};

    col += vec3(0.45, 0.62, 0.82) * uLightningFlash * 0.1 * t;
    gl_FragColor = vec4(col, 1.0);
  }
`;

class PlantGeometryBuilder {
  public readonly pos: number[] = [];
  public readonly nrm: number[] = [];
  public readonly uv: number[] = [];
  public readonly root: number[] = [];
  public readonly blade: number[] = [];
  public readonly tint: number[] = [];
  public readonly index: number[] = [];

  public get vertexCount(): number {
    return this.pos.length / 3;
  }

  public vertex(
    p: THREE.Vector3,
    n: THREE.Vector3,
    u: number,
    v: number,
    root: THREE.Vector3,
    t: number,
    flex: number,
    part: number,
    rand: number,
    tint: THREE.Color,
  ): number {
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.root.push(root.x, root.y, root.z);
    this.blade.push(t, flex, part, rand);
    this.tint.push(tint.r, tint.g, tint.b);
    return this.vertexCount - 1;
  }

  public build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute('aRoot', new THREE.Float32BufferAttribute(this.root, 3));
    geo.setAttribute('aBlade', new THREE.Float32BufferAttribute(this.blade, 4));
    geo.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 3));
    geo.setIndex(this.index);
    return geo;
  }
}

/**
 * Submerged water plants growing from the pond floor (`PondHabitat.plantBeds`): tall eelgrass
 * ribbons leaning over in the current, low arrowhead rosettes and bushy hornwort stems with
 * feathery needle whorls. One static world-space mesh; the vertex shader sways the leaves in a
 * slow current, lays them over when the undercurrent surges (`UnderwaterCurrent`), parts them
 * around koi swimming through and tugs those a koi nibbles at.
 */
export class WaterPlants {
  public readonly mesh: THREE.Mesh;
  public readonly material: THREE.ShaderMaterial;
  private readonly koiSpheres: THREE.Vector4[] = [];
  private readonly nibbles: THREE.Vector4[] = [];
  private builtVersion = -1;
  private windStrength = 0;

  constructor(
    private readonly habitat: PondHabitat,
    shared: UnderwaterShadingUniforms,
    current: UnderwaterCurrent,
  ) {
    for (let i = 0; i < PLANT_KOI_SPHERES; i++) this.koiSpheres.push(new THREE.Vector4(0, 0, 0, 0));
    for (let i = 0; i < NIBBLE_SLOTS; i++) this.nibbles.push(new THREE.Vector4(0, -10, 0, 0));
    const cfg = POND_CONFIG.habitat;
    this.material = new THREE.ShaderMaterial({
      vertexShader: PLANT_VERTEX,
      fragmentShader: PLANT_FRAGMENT,
      uniforms: {
        ...shared,
        ...current.uniforms,
        uCurrentDir: { value: new THREE.Vector2(...SURGE.direction).normalize() },
        uSwayAmp: { value: cfg.swayAmplitude },
        uPushGain: { value: cfg.koiPushGain },
        uKoiSpheres: { value: this.koiSpheres },
        uNibbles: { value: this.nibbles },
      },
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.syncGeometry();
  }

  /** Body spheres (xyz, radius; radius 0 = unused) the leaves part around; filled by `KoiSystem`. */
  public get koiSphereSlots(): THREE.Vector4[] {
    return this.koiSpheres;
  }

  /** A koi nibbling at (x, y, z): leaves nearby are tugged toward its mouth and shaken. */
  public addNibble(x: number, y: number, z: number, strength: number): void {
    let slot = this.nibbles[0];
    for (const n of this.nibbles) if (n.w < slot.w) slot = n;
    slot.set(x, y, z, Math.max(strength, 0));
  }

  public setWind(strength: number): void {
    this.windStrength = strength;
  }

  public update(dt: number): void {
    const cfg = POND_CONFIG.habitat;
    const decay = Math.exp(-cfg.nibbleDecay * dt);
    for (const n of this.nibbles) n.w *= decay;
    this.material.uniforms.uSwayAmp.value = cfg.swayAmplitude + cfg.swayWind * this.windStrength;
    this.syncGeometry();
  }

  public syncGeometry(): void {
    if (this.builtVersion === this.habitat.version) return;
    this.builtVersion = this.habitat.version;
    const b = new PlantGeometryBuilder();
    const current = this.material.uniforms.uCurrentDir.value as THREE.Vector2;
    for (const bed of this.habitat.plantBeds) {
      if (bed.kind === PLANT_KIND.eelgrass) WaterPlants.buildEelgrass(b, bed, current, this.habitat);
      else if (bed.kind === PLANT_KIND.rosette) WaterPlants.buildRosette(b, bed);
      else WaterPlants.buildHornwort(b, bed, this.habitat);
    }
    this.mesh.geometry.dispose();
    this.mesh.geometry = b.build();
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }

  private static readonly tmpP = new THREE.Vector3();
  private static readonly tmpN = new THREE.Vector3();
  private static readonly tmpRoot = new THREE.Vector3();
  private static readonly tmpTan = new THREE.Vector3();
  private static readonly tmpSide = new THREE.Vector3();
  private static readonly tmpColor = new THREE.Color();

  /** Tall strap leaves rising from the floor and leaning over with the current. */
  private static buildEelgrass(
    b: PlantGeometryBuilder,
    bed: PlantBed,
    current: THREE.Vector2,
    habitat: PondHabitat,
  ): void {
    const rng = createRng(bed.seed);
    const blades = POND_CONFIG.habitat.eelgrassBlades;
    const segs = 10;
    const P = WaterPlants.tmpP;
    const N = WaterPlants.tmpN;
    const root = WaterPlants.tmpRoot;
    const tan = WaterPlants.tmpTan;
    const side = WaterPlants.tmpSide;
    const tint = WaterPlants.tmpColor;
    const baseAngle = Math.atan2(current.x, current.y);
    for (let k = 0; k < blades; k++) {
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt(rng()) * bed.radius;
      const rx = bed.x + Math.cos(a) * d;
      const rz = bed.z + Math.sin(a) * d;
      root.set(rx, habitat.bedHeightAt(rx, rz) - 0.02, rz);
      const length = bed.height * (0.55 + rng() * 0.6);
      const width = 0.024 + rng() * 0.018;
      const lean = baseAngle + (rng() - 0.5) * 1.8;
      const lx = Math.sin(lean);
      const lz = Math.cos(lean);
      const th0 = 0.08 + rng() * 0.25;
      const th1 = 0.75 + rng() * 0.7;
      const rand = rng();
      const old = rng();
      tint.setRGB(
        THREE.MathUtils.lerp(0.024, 0.07, old * old),
        THREE.MathUtils.lerp(0.068, 0.07, old * old) * (0.85 + rng() * 0.3),
        THREE.MathUtils.lerp(0.022, 0.024, old),
      );
      side.set(-lz, 0, lx);
      P.copy(root);
      const step = length / segs;
      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const th = th0 + (th1 - th0) * Math.pow(t, 1.6);
        tan.set(lx * Math.sin(th), Math.cos(th), lz * Math.sin(th));
        N.crossVectors(side, tan).normalize();
        if (N.y < 0) N.negate();
        const w = width * (1 - 0.2 * t) * (t > 0.9 ? Math.max(0.05, (1 - t) / 0.1) : 1);
        const p0 = P.clone().addScaledVector(side, -w * 0.5);
        const p1 = P.clone().addScaledVector(side, w * 0.5);
        const i0 = b.vertex(p0, N, -1, t, root, t, 1, PART.ribbon, rand, tint);
        b.vertex(p1, N, 1, t, root, t, 1, PART.ribbon, rand, tint);
        if (s > 0) b.index.push(i0 - 2, i0 - 1, i0, i0 - 1, i0 + 1, i0);
        P.addScaledVector(tan, step);
      }
    }
  }

  /** Low rosette of arching arrowhead leaves, star-shaped seen from above. */
  private static buildRosette(b: PlantGeometryBuilder, bed: PlantBed): void {
    const rng = createRng(bed.seed);
    const leaves = POND_CONFIG.habitat.rosetteLeaves;
    const segs = 7;
    const P = WaterPlants.tmpP;
    const N = WaterPlants.tmpN;
    const root = WaterPlants.tmpRoot;
    const side = WaterPlants.tmpSide;
    const tint = WaterPlants.tmpColor;
    root.set(bed.x, bed.baseY - 0.02, bed.z);
    for (let k = 0; k < leaves; k++) {
      const a = (k / leaves) * Math.PI * 2 + (rng() - 0.5) * 0.45;
      const ux = Math.cos(a);
      const uz = Math.sin(a);
      side.set(-uz, 0, ux);
      const L = bed.radius * (0.65 + rng() * 0.45);
      const H = bed.height * (0.6 + rng() * 0.5);
      const W = L * (0.2 + rng() * 0.08);
      const rand = rng();
      tint.setRGB(0.032 + rng() * 0.02, 0.085 + rng() * 0.03, 0.026 + rng() * 0.012);
      const first = b.vertexCount;
      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const r = t * L;
        const y = H * Math.sin(Math.min(1, t * 1.2) * Math.PI * 0.72) - H * Math.max(0, t - 0.6) * 0.9;
        const w = W * Math.pow(Math.sin(Math.PI * Math.min(t, 0.999)), 0.75) * (0.2 + 0.8 * THREE.MathUtils.smoothstep(t, 0.08, 0.35));
        P.set(bed.x + ux * r, bed.baseY + y, bed.z + uz * r);
        const slope = Math.cos(Math.min(1, t * 1.2) * Math.PI * 0.72) * 0.5;
        N.set(-ux * slope, 1, -uz * slope).normalize();
        const fold = w * 0.18;
        b.vertex(P.clone().addScaledVector(side, -w).setY(P.y - fold), N, -1, t, root, t, 0.35, PART.rosetteLeaf, rand, tint);
        b.vertex(P, N, 0, t, root, t, 0.35, PART.rosetteLeaf, rand, tint);
        b.vertex(P.clone().addScaledVector(side, w).setY(P.y - fold), N, 1, t, root, t, 0.35, PART.rosetteLeaf, rand, tint);
      }
      for (let s = 0; s < segs; s++) {
        const i = first + s * 3;
        b.index.push(i, i + 3, i + 1, i + 1, i + 3, i + 4, i + 1, i + 4, i + 2, i + 2, i + 4, i + 5);
      }
    }
  }

  /** Bushy stems with whorls of fine needle leaves (fox-tail tops seen from above). */
  private static buildHornwort(b: PlantGeometryBuilder, bed: PlantBed, habitat: PondHabitat): void {
    const rng = createRng(bed.seed);
    const stems = POND_CONFIG.habitat.hornwortStems;
    const P = WaterPlants.tmpP;
    const N = WaterPlants.tmpN;
    const root = WaterPlants.tmpRoot;
    const tan = WaterPlants.tmpTan;
    const side = WaterPlants.tmpSide;
    const tint = WaterPlants.tmpColor;
    const up = new THREE.Vector3(0, 1, 0);
    for (let k = 0; k < stems; k++) {
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt(rng()) * bed.radius;
      const rx = bed.x + Math.cos(a) * d;
      const rz = bed.z + Math.sin(a) * d;
      root.set(rx, habitat.bedHeightAt(rx, rz) - 0.02, rz);
      const length = bed.height * (0.55 + rng() * 0.5);
      const lean = rng() * Math.PI * 2;
      const tilt = 0.08 + rng() * 0.3;
      const rand = rng();
      tint.setRGB(0.02 + rng() * 0.012, 0.054 + rng() * 0.022, 0.02 + rng() * 0.01);
      const segs = 8;
      P.copy(root);
      side.set(-Math.cos(lean), 0, Math.sin(lean));
      const stemPts: THREE.Vector3[] = [];
      // Thin stem ribbon.
      for (let s = 0; s <= segs; s++) {
        stemPts.push(P.clone());
        const t = s / segs;
        const th = tilt * (0.4 + t);
        tan.set(Math.sin(lean) * Math.sin(th), Math.cos(th), Math.cos(lean) * Math.sin(th));
        const i0 = b.vertex(P.clone().addScaledVector(side, -0.008), up, -1, t, root, t, 0.9, PART.stem, rand, tint);
        b.vertex(P.clone().addScaledVector(side, 0.008), up, 1, t, root, t, 0.9, PART.stem, rand, tint);
        if (s > 0) b.index.push(i0 - 2, i0 - 1, i0, i0 - 1, i0 + 1, i0);
        P.addScaledVector(tan, length / segs);
      }
      // Needle whorls up the stem, denser and fuller toward the top.
      const whorls = Math.max(5, Math.round(length / 0.065));
      for (let w = 0; w < whorls; w++) {
        const t = 0.12 + (w / (whorls - 1)) * 0.88;
        // Position along the (slightly curved) stem.
        const fs = Math.min(segs - 1e-4, t * segs);
        const si = Math.floor(fs);
        const node = stemPts[si].clone().lerp(stemPts[si + 1], fs - si);
        const cx = node.x;
        const cy = node.y;
        const cz = node.z;
        const size = 0.055 + 0.04 * Math.sin(Math.PI * Math.min(1, t * 1.15)) + rng() * 0.015;
        const spin = rng();
        N.set(0, 1, 0);
        const ca = Math.cos(spin * 6.28);
        const sa = Math.sin(spin * 6.28);
        const first = b.vertexCount;
        for (const [qx, qz] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ]) {
          const ox = (qx * ca - qz * sa) * size;
          const oz = (qx * sa + qz * ca) * size;
          P.set(cx + ox, cy + (qx + qz) * size * 0.08, cz + oz);
          b.vertex(P, N, qx, qz, root, t, 0.9, PART.whorl, rand + w * 0.37, tint);
        }
        b.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
      }
    }
  }
}
