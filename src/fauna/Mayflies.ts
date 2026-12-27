import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { PondBounds } from '../types/pond';
import { airborneOrder, CANOPY_ORDER, lensBlurAt } from '../utils/lens';
import { pondHalfWidthAtZ } from '../utils/pondFrustum';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { wander } from '../utils/wander';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';
import { approach, canopyEdge, randomIn, viewInset, type FaunaWorld } from './faunaWorld';

const CFG = POND_CONFIG.fauna.mayflies;
const { lerp, smoothstep } = THREE.MathUtils;
/** Half the side of the quad one is drawn on. */
const REACH = CFG.body * 0.5 + CFG.tail;

/** Each faces the viewer, turned the way it flies. */
const VERTEX = /* glsl */ `
  attribute vec4 aFly;  // middle, how much of it there is
  attribute vec3 aHold; // heading, how far its wings are up, blur of the lens
  varying vec3 vWorldPos;
  varying vec2 vAt;
  varying vec3 vHold;
  void main() {
    vec3 sight = normalize(aFly.xyz - cameraPosition);
    vec3 right = normalize(cross(sight, vec3(0.0, 0.0, -1.0)));
    vec3 up = cross(right, sight);
    float reach = ${REACH.toFixed(4)} + aHold.z;
    vec2 at = position.xy * reach;
    float s = sin(aHold.x);
    float c = -cos(aHold.x);
    // Its own axes: x to its side, y ahead.
    vAt = vec2(at.x * c - at.y * s, at.x * s + at.y * c);
    vHold = vec3(aFly.w, aHold.y, aHold.z);
    vWorldPos = aFly.xyz + right * at.x + up * at.y;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  ${FAUNA_LIGHT_GLSL}
  varying vec3 vWorldPos;
  varying vec2 vAt;
  varying vec3 vHold;
  // How much of a pixel an ellipse covers whose edge is spread over soft: one thinner than that grows faint.
  float covers(vec2 p, vec2 r, float soft) {
    vec2 wide = r + soft * 0.5;
    float d = (length(p / wide) - 1.0) * min(wide.x, wide.y);
    return (1.0 - smoothstep(-soft, soft, d)) * (r.x / wide.x) * (r.y / wide.y);
  }
  void main() {
    // Never 0: smoothstep() between two equal edges may be anything, even no number.
    float soft = max(max(vHold.z, length(vec2(dFdx(vAt.x), dFdy(vAt.x))) * 0.75), 1e-4);
    vec2 p = vec2(abs(vAt.x), vAt.y);
    float body = covers(p, vec2(0.0062, ${(CFG.body * 0.5).toFixed(4)}), soft);
    // Three threads for a tail.
    float back = -p.y - ${(CFG.body * 0.42).toFixed(4)};
    float along = smoothstep(0.0, 0.006, back) * (1.0 - smoothstep(${(CFG.tail * 0.5).toFixed(4)}, ${CFG.tail.toFixed(4)}, back));
    float tail = along * max(covers(vec2(p.x, 0.0), vec2(0.0016, 1.0), soft), covers(vec2(p.x - back * 0.3, 0.0), vec2(0.0016, 1.0), soft));
    // Clear wings catch the light: three-cornered, swept back, blurred outward while they beat; edge-on as they are held up on the way down.
    float span = ${CFG.wing.toFixed(4)} * mix(1.0, 0.42, vHold.y);
    vec2 w = p - vec2(0.003, 0.011);
    w = vec2(w.x * 0.94 - w.y * 0.34, w.x * 0.34 + w.y * 0.94) / span;
    float edge = soft / span;
    float deep = 0.04 + 0.44 * smoothstep(0.0, 0.8, w.x);
    float wing = smoothstep(-edge, edge, w.x) * (1.0 - smoothstep(0.82 - edge, 1.0 + edge, w.x + 0.35 * abs(w.y)));
    wing *= (1.0 - smoothstep(-edge, edge, w.y - 0.07)) * (1.0 - smoothstep(-edge, edge, -w.y - deep));
    wing *= mix(0.62 - 0.3 * clamp(w.x, 0.0, 1.0), 0.8, vHold.y);
    vec3 up = vec3(0.0, 1.0, 0.0);
    vec3 dark = dryLight(vec3(0.23, 0.15, 0.07), vWorldPos, up, 1.0, 0.0);
    vec3 pale = dryLight(vec3(0.93, 0.9, 0.78), vWorldPos, up, 1.0, 0.0);
    float solid = max(body, tail * 0.7);
    float a = solid + wing * (1.0 - solid);
    if (a < 0.004) discard;
    gl_FragColor = vec4((dark * solid + pale * wing * (1.0 - solid)) / a, a * vHold.x);
  }
`;

interface Mayfly {
  /** Its own stream of `wander()`, and its pace in the dance. */
  readonly lane: number;
  readonly beat: number;
  /** Seconds until it rises (< 0: it is out), and since then. */
  wait: number;
  age: number;
  riseTime: number;
  /** Where it left the water, off the middle of the swarm. */
  fromX: number;
  fromZ: number;
  phase: number;
  /** How much of it is there: fades as it flies off. */
  shown: number;
  readonly pos: THREE.Vector3;
  yaw: number;
  wings: number;
  /** A bird has it in its bill. */
  held: boolean;
  /** Blown aside by a bird that passes. */
  readonly aside: THREE.Vector3;
  readonly push: THREE.Vector3;
}

/**
 * A few mayflies over the open pond on mild days of the cherry season. They rise from the water one
 * after another and dance in a loose swarm: a quick flutter up, a slow fall on raised wings. When
 * the weather turns or their time is up they scatter. 1 draw call, hidden without any.
 */
export class Mayflies {
  public readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly flies: Mayfly[] = [];
  private readonly fly: THREE.InstancedBufferAttribute;
  private readonly hold: THREE.InstancedBufferAttribute;
  private readonly middle = new THREE.Vector3();
  private here = false;
  private left = -1;
  private shown = false;
  private inBoughs = false;

  constructor(shading: UnderwaterShadingUniforms, light: FaunaLight) {
    for (let i = 0; i < CFG.count; i++) {
      this.flies.push({
        lane: 860 + i * 7,
        beat: lerp(CFG.beat[0], CFG.beat[1], (i * 0.618) % 1),
        wait: -1,
        age: 0,
        riseTime: 1,
        fromX: 0,
        fromZ: 0,
        phase: (i * 0.377) % 1,
        shown: 0,
        pos: new THREE.Vector3(),
        yaw: 0,
        wings: 0,
        held: false,
        aside: new THREE.Vector3(),
        push: new THREE.Vector3(),
      });
    }
    this.fly = new THREE.InstancedBufferAttribute(new Float32Array(CFG.count * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.hold = new THREE.InstancedBufferAttribute(new Float32Array(CFG.count * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    quad.setIndex([0, 1, 2, 2, 1, 3]);
    quad.setAttribute('aFly', this.fly);
    quad.setAttribute('aHold', this.hold);
    quad.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: faunaUniforms(shading, light),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(quad, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = airborneOrder(CFG.height[0]);
  }

  /** One that dances in full view between `near` and `far` from (x, z), -1 if there is none. */
  public pick(bounds: PondBounds, x: number, z: number, near: number, far: number): number {
    let chosen = -1;
    let best = 0;
    for (let i = 0; i < this.flies.length; i++) {
      const fly = this.flies[i];
      const { pos } = fly;
      if (!this.isOut(i) || fly.age < fly.riseTime || viewInset(bounds, pos.x, pos.z) < 0.4) continue;
      const dist = Math.hypot(pos.x - x, pos.z - z);
      if (dist < near || dist > far) continue;
      const luck = 0.2 + Math.random();
      if (luck <= best) continue;
      best = luck;
      chosen = i;
    }
    return chosen;
  }

  /** It is there to be caught. */
  public isOut(index: number): boolean {
    const fly = this.flies[index];
    return this.here && fly !== undefined && !fly.held && fly.wait < 0 && fly.shown > 0.5;
  }

  /** Where one is, written to `out`. */
  public at(index: number, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.flies[index].pos);
  }

  /** Caught: from now on it goes where the bird does (`carry()`), until it is swallowed (`letGo()`). */
  public take(index: number): void {
    this.flies[index].held = true;
  }

  /** In a bill: where, which way it lies, how much of it still shows, and whether that is among the boughs. */
  public carry(index: number, at: Readonly<THREE.Vector3>, yaw: number, shown: number, high: boolean): void {
    const fly = this.flies[index];
    fly.pos.copy(at);
    fly.yaw = yaw;
    fly.wings = 1;
    fly.shown = shown;
    if (high) this.inBoughs = true;
  }

  /** Another one rises in its place. */
  public letGo(index: number): void {
    const fly = this.flies[index];
    fly.held = false;
    this.rise(fly, 3 + Math.random() * 6);
  }

  /** Air stirred by a bird at `at`: those near it are blown aside, but not the one it is after (`prey`). */
  public stir(dt: number, at: Readonly<THREE.Vector3>, vel: Readonly<THREE.Vector3>, reach: number, prey: number): void {
    if (!this.here) return;
    for (const fly of this.flies) {
      const { pos, push } = fly;
      if (fly.held || fly === this.flies[prey]) continue;
      const dist = pos.distanceTo(at);
      if (dist > reach) continue;
      const share = dt * 7 * (1 - dist / reach);
      push.addScaledVector(vel, share * 0.35);
      if (dist > 0.05) push.addScaledVector(D.subVectors(pos, at), (share * 1.2) / dist);
    }
  }

  /** Nobody is out any more, as the picture changes. */
  public clear(): void {
    this.here = false;
    this.left = -1;
    for (const fly of this.flies) {
      if (fly.held) continue;
      fly.wait = -1;
      fly.shown = 0;
    }
  }

  public update(dt: number, world: FaunaWorld): void {
    this.inBoughs = false;
    // In autumn there are none, and nothing here draws a random number.
    if (world.spring < 0.5 && !this.here && !this.flies.some(isThere)) return;
    this.lead(dt, world);
    for (const fly of this.flies) {
      if (fly.held || (fly.wait >= 0 && this.here && (fly.wait -= dt) >= 0)) continue;
      if (fly.wait >= 0 || (!this.here && fly.shown <= 0)) continue;
      this.dance(dt, world, fly);
      if (fly.shown < 0.01 && !this.here) fly.shown = 0;
    }
  }

  /** Shows them where they are now, once the birds have moved. */
  public show(bounds: PondBounds): void {
    const { mesh } = this;
    let count = 0;
    for (const { pos, yaw, wings, shown, wait, held } of this.flies) {
      if (shown < 0.01 || (wait >= 0 && !held)) continue;
      this.fly.setXYZW(count, pos.x, pos.y, pos.z, shown);
      this.hold.setXYZ(count, yaw, wings, lensBlurAt(bounds, pos.y, pos.z));
      count++;
    }
    this.fly.needsUpdate = this.hold.needsUpdate = count > 0;
    // One that a bird has brought home lies over the blossoms, as its bill does.
    mesh.renderOrder = this.inBoughs ? CANOPY_ORDER.held : airborneOrder(CFG.height[0]);
    mesh.geometry.instanceCount = count;
    // The first frame draws it even empty, so that its shader compiles at start-up.
    mesh.visible = count > 0 || !this.shown;
    this.shown = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }

  /** The swarm comes and goes with the weather and the hour. */
  private lead(dt: number, world: FaunaWorld): void {
    const { solarHour, wind, rain, night, spring } = world;
    const mild = spring > 0.5 && night < 0.3 && solarHour > CFG.hours[0] && solarHour < CFG.hours[1] && wind < CFG.windMax && rain < CFG.rainMax;
    if (!mild) {
      this.here = false;
      this.left = -1;
      return;
    }
    if (this.left < 0) this.left = 1 + Math.random() * 3;
    this.left -= dt;
    if (this.left > 0) return;
    if (this.here) {
      this.here = false;
      this.left = randomIn(CFG.away);
      return;
    }
    if (this.flies.some(isThere) || !this.findPlace(world)) {
      this.left = 2;
      return;
    }
    this.here = true;
    this.left = randomIn(CFG.stay);
    let wait = 0;
    for (const fly of this.flies) {
      if (!fly.held) this.rise(fly, wait);
      wait += randomIn(CFG.follow);
    }
  }

  private rise(fly: Mayfly, wait: number): void {
    fly.wait = wait;
    fly.age = 0;
    fly.riseTime = randomIn(CFG.riseTime);
    const a = Math.random() * Math.PI * 2;
    const r = 0.5 * Math.sqrt(Math.random());
    fly.fromX = Math.cos(a) * r;
    fly.fromZ = Math.sin(a) * r;
    fly.aside.set(0, 0, 0);
    fly.push.set(0, 0, 0);
    fly.shown = 0;
  }

  /** Open water beside the boughs, clear of the fountain's spray. */
  private findPlace({ bounds, fountain, habitat }: FaunaWorld): boolean {
    for (let i = 0; i < 12; i++) {
      const z = lerp(bounds.topZ * 0.42, bounds.bottomZ * 0.55, Math.random());
      const half = pondHalfWidthAtZ(bounds, z);
      const edge = half * canopyEdge(bounds);
      // Room for a bird between them and the boughs.
      const near = edge + 0.9 + 0.22 * Math.min(half - edge, 6);
      const x = lerp(near, Math.max(near, Math.min(near + 1.6, half - 0.55)), Math.random());
      if (x > half - 0.4) continue;
      if (fountain && Math.hypot(x - fountain.impactX, z - fountain.impactZ) < 1.7) continue;
      if (habitat.rocks.some(({ rock }) => rock.kind === 'shoreline' && Math.hypot(x - rock.x, z - rock.z) < rock.radius * 0.8 + 0.3)) continue;
      this.middle.set(x, randomIn(CFG.height), z);
      return true;
    }
    return false;
  }

  private dance(dt: number, world: FaunaWorld, fly: Mayfly): void {
    const { middle } = this;
    const { pos, lane, aside, push } = fly;
    fly.age += dt;
    fly.phase = (fly.phase + dt * fly.beat) % 1;
    // Quickly up, slowly down.
    const { rising } = CFG;
    const up = fly.phase < rising;
    const height = up ? smoothstep(fly.phase, 0, rising) : 1 - smoothstep(fly.phase, rising, 1);
    const t = world.time;
    const risen = smoothstep(fly.age, 0, fly.riseTime);
    const lift = 1 - (1 - risen) * (1 - risen);
    push.multiplyScalar(Math.exp(-dt * 2.4));
    aside.addScaledVector(push, dt).multiplyScalar(Math.exp(-dt * 0.8));
    const swayX = 0.16 * wander(t * 0.21, 850);
    const swayZ = 0.16 * wander(t * 0.21, 851);
    pos.set(
      middle.x + lerp(fly.fromX, CFG.stray * wander(t * 0.55, lane), risen) + swayX + aside.x,
      lerp(0.03, middle.y + 0.5 * CFG.stray * wander(t * 0.3, lane + 2) + CFG.dance * (height - 0.5), lift) + aside.y,
      middle.z + lerp(fly.fromZ, CFG.stray * wander(t * 0.55, lane + 1), risen) + swayZ + aside.z,
    );
    pos.y = Math.max(pos.y, 0.03);
    // They hang into the wind, turning a little.
    const into = world.wind > 0.02 ? Math.atan2(-world.windDirX, -world.windDirZ) : 0;
    fly.yaw = into + 0.9 * wander(t * 0.5, lane + 3);
    fly.wings = approach(fly.wings, up || risen < 0.9 ? 0 : 1, 12, dt);
    // Out of the water, and off and away.
    if (this.here) fly.shown = Math.min(1, smoothstep(fly.age, 0, 0.9));
    else fly.shown = Math.max(0, fly.shown - dt / 1.6);
    if (!this.here) push.addScaledVector(D.set(pos.x - middle.x, 0.25, pos.z - middle.z), dt * 3);
  }
}

const isThere = (fly: Mayfly): boolean => fly.shown > 0 && !fly.held;
const D = new THREE.Vector3();
