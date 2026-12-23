import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { pondFrustumCenterZAtY, pondHalfWidthAtZ, pondViewScaleAtY, pondXZFromNorm } from '../utils/pondFrustum';
import { wander } from '../utils/wander';
import { CreatureBuilder } from './creatureMesh';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';
import type { FaunaShadows } from './FaunaShadows';
import { approach, randomIn, turnBetween, viewInsetAtHeight, type FaunaWorld } from './faunaWorld';
import { Perches } from './perches';

const CFG = POND_CONFIG.fauna.dragonflies;
/** Wings beat far faster than the screen refreshes: each is drawn this many times, spread over a beat. */
const GHOSTS = 3;
const BEATS_PER_SECOND = 31;
/** Autumn darters are red, the skimmer powder blue. */
const COLORS = [0xb8341a, 0x6f8fa6, 0xc24a1e] as const;

const VERTEX = /* glsl */ `
  attribute vec4 aPart;   // x: side of a wing (0: body), y: hind wing, z: ghost, w: shade of the body
  attribute vec4 aFlight; // beat phase, beat amplitude, perched, tail curl
  attribute vec3 aColor;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec2 vUv;
  varying vec3 vPart;
  void main() {
    vec3 p = position;
    vec3 n = normal;
    if (aPart.x != 0.0) {
      float beat = aFlight.x + aPart.y * 2.1 + aPart.z * 2.0944;
      // Beating, or held out flat and a little forward while it sits.
      float angle = sin(beat) * aFlight.y - aFlight.z * 0.16;
      float twist = cos(beat) * aFlight.y * 0.5;
      float span = abs(p.x);
      float sweep = aFlight.z * 0.22 * (1.0 - aPart.y * 0.6);
      float c = cos(angle);
      float s = sin(angle);
      p = vec3(aPart.x * span * c, p.y + span * s + p.z * twist * 0.4, p.z + span * sweep + 0.27 - aPart.y * 0.075);
      n = normalize(vec3(-aPart.x * s, c, -twist * 0.6));
    } else {
      // The slim abdomen curls down to dip its tip.
      float tail = max(0.0, 0.18 - p.z);
      p.y -= aFlight.w * tail * tail * 1.3;
    }
    vec4 world = instanceMatrix * vec4(p, 1.0);
    vWorldPos = world.xyz;
    vNormal = mat3(instanceMatrix) * n;
    vColor = aColor * aPart.w;
    vUv = uv;
    // Ghosts merge into a single wing when it holds still.
    vPart = vec3(abs(aPart.x), aPart.z, mix(${(1 / GHOSTS).toFixed(4)}, step(aPart.z, 0.5), 1.0 - smoothstep(0.0, 0.25, aFlight.y)));
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  ${FAUNA_LIGHT_GLSL}
  uniform sampler2D uWing;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec2 vUv;
  varying vec3 vPart;
  void main() {
    vec3 N = normalize(vNormal);
    if (!gl_FrontFacing) N = -N;
    if (vPart.x < 0.5) {
      // Rings along the abdomen.
      float ring = smoothstep(0.35, 0.5, abs(fract(vUv.y * 9.0) - 0.5)) * vUv.x;
      gl_FragColor = vec4(dryLight(vColor * (1.0 - 0.45 * ring), vWorldPos, N, 1.0, 0.8), 1.0);
      return;
    }
    vec4 wing = texture2D(uWing, vUv);
    float alpha = wing.a * vPart.z;
    if (alpha < 0.004) discard;
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(normalize(uSunDir) + V);
    // Clear membrane: a glint of sun and a breath of sky.
    float glint = pow(max(dot(N, H), 0.0), 48.0);
    vec3 col = wing.rgb * (uAmbient * 0.3 + uSun * 0.12) + uSun * glint * 0.1 * vec3(1.0, 0.97, 0.9);
    gl_FragColor = vec4(col, min(1.0, alpha * (1.0 + glint * 0.7)));
  }
`;

type Flight = 'away' | 'fly' | 'hover' | 'perch' | 'dip';

interface Dragonfly {
  readonly who: number;
  readonly size: number;
  readonly lane: number;
  readonly pos: THREE.Vector3;
  readonly vel: THREE.Vector3;
  readonly goal: THREE.Vector3;
  state: Flight;
  age: number;
  until: number;
  speed: number;
  yaw: number;
  yawGoal: number;
  pitch: number;
  roll: number;
  phase: number;
  beat: number;
  still: number;
  curl: number;
  /** Perch it flies to or sits on: pad with a lotus bud, or a boulder. */
  pad: number;
  boulder: number;
  /** Tail dips left before it flies on. */
  dips: number;
  leaving: boolean;
}

/**
 * Dragonflies over the pond on dry, light days without much wind: they hover on the spot, dart to
 * the next, patrol, chase each other, dip their tails into the water and rest on the lotus buds and
 * boulders. When the weather turns or the sun gets low they fly off. One draw call for all.
 */
export class Dragonflies {
  public readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly wing: THREE.CanvasTexture;
  private readonly flies: Dragonfly[] = [];
  private readonly flight: THREE.InstancedBufferAttribute;
  private readonly spot = { x: 0, z: 0 };
  private readonly wish = new THREE.Vector3();
  private readonly tip = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly scale = new THREE.Vector3();
  private compiled = false;

  constructor(
    private readonly perches: Perches,
    shading: UnderwaterShadingUniforms,
    light: FaunaLight,
  ) {
    const count = Math.max(...CFG.count);
    const geo = Dragonflies.createGeometry();
    this.flight = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aFlight', this.flight);
    const colors = new Float32Array(count * 3);
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) color.set(COLORS[i % COLORS.length]).toArray(colors, i * 3);
    geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 3));
    this.wing = Dragonflies.paintWing();
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: faunaUniforms(shading, light, { uWing: { value: this.wing } }),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.material, count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    // Over everything on the water, among the falling leaves and under the boughs.
    this.mesh.renderOrder = 22.5;
    for (let i = 0; i < count; i++) {
      this.flies.push({
        who: i,
        size: THREE.MathUtils.lerp(CFG.size[0], CFG.size[1], (i * 0.618) % 1),
        lane: 500 + i * 7,
        pos: new THREE.Vector3(0, 1, -40),
        vel: new THREE.Vector3(),
        goal: new THREE.Vector3(),
        state: 'away',
        age: 0,
        until: 1 + i * 5 * Math.random(),
        speed: 1,
        yaw: 0,
        yawGoal: 0,
        pitch: 0,
        roll: 0,
        phase: Math.random() * 6,
        beat: 1,
        still: 0,
        curl: 0,
        pad: -1,
        boulder: -1,
        dips: 0,
        leaving: false,
      });
    }
  }

  /** How many are out in this weather and light (0 .. all). */
  private static wanted(world: FaunaWorld): number {
    if (world.rain > CFG.rainMax || world.wind > CFG.windMax) return 0;
    const wide = world.bounds.halfWidth > world.bounds.halfHeight ? 1 : 0;
    const light = THREE.MathUtils.smoothstep(world.sunElevation, CFG.sunFrom, CFG.sunFull);
    return light <= 0 ? 0 : Math.ceil(CFG.count[wide] * light * (1 - 0.6 * world.cloud));
  }

  /** The boulders have been laid out anew. */
  public settle(): void {
    for (const fly of this.flies) {
      fly.boulder = -1;
      fly.pad = -1;
      if (fly.state === 'perch') this.enter(fly, 'hover', 0.5);
    }
  }

  /** A splash close by puts a resting one up. */
  public startle(x: number, z: number, reach: number): void {
    for (const fly of this.flies) {
      if (fly.state === 'perch' && Math.hypot(fly.pos.x - x, fly.pos.z - z) < reach + 0.4) fly.until = fly.age;
    }
  }

  public update(dt: number, world: FaunaWorld, shadows: FaunaShadows): void {
    const wanted = Dragonflies.wanted(world);
    let at = 0;
    for (const fly of this.flies) {
      fly.age += dt;
      if (fly.who >= wanted && !fly.leaving && fly.state !== 'away') this.flyOff(world, fly);
      this.decide(world, fly, wanted);
      if (fly.state === 'away') continue;
      this.fly(dt, world, fly);
      this.draw(at++, world, fly, shadows);
    }
    this.mesh.count = at;
    this.mesh.visible = at > 0 || !this.compiled;
    this.compiled = true;
    if (at === 0) return;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.flight.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.wing.dispose();
  }

  private enter(fly: Dragonfly, state: Flight, until: number): void {
    fly.state = state;
    fly.age = 0;
    fly.until = until;
  }

  private decide(world: FaunaWorld, fly: Dragonfly, wanted: number): void {
    switch (fly.state) {
      case 'away':
        if (fly.who < wanted && fly.age > fly.until) this.flyIn(world, fly);
        return;
      case 'fly': {
        if (fly.pad >= 0 && !this.budOf(world, fly)) {
          fly.pad = -1;
          return this.roam(world, fly);
        }
        const left = fly.pos.distanceTo(fly.goal);
        if (fly.leaving) {
          if (left < 0.4) {
            fly.leaving = false;
            this.enter(fly, 'away', randomIn(CFG.awayTime));
          }
          return;
        }
        if (fly.pad >= 0 || fly.boulder >= 0) {
          if (left < 0.035) {
            fly.yawGoal = fly.yaw;
            this.enter(fly, 'perch', randomIn(CFG.perchTime));
          }
        } else if (left < 0.12) {
          fly.yawGoal = fly.yaw + (Math.random() - 0.5) * 1.2;
          this.enter(fly, fly.dips > 0 ? 'dip' : 'hover', randomIn(CFG.hoverTime));
        }
        return;
      }
      case 'hover':
        // Another one comes too close: off after it.
        for (const other of this.flies) {
          if (other === fly || other.state === 'away' || other.state === 'perch') continue;
          if (fly.age > 0.6 && fly.pos.distanceTo(other.pos) < 0.7) {
            fly.goal.copy(other.goal).add(this.wish.set(Math.random() - 0.5, 0.15, Math.random() - 0.5));
            this.keepInView(world, fly.goal);
            fly.speed = CFG.dartSpeed;
            return this.enter(fly, 'fly', 0);
          }
        }
        if (fly.age > fly.until) this.roam(world, fly);
        return;
      case 'perch':
        if (fly.age > fly.until || (fly.pad >= 0 && !this.budOf(world, fly))) {
          fly.pad = -1;
          fly.boulder = -1;
          // It often comes back to the same place after a short round.
          this.roam(world, fly);
        }
        return;
      case 'dip':
        this.dip(world, fly);
        return;
    }
  }

  /** The lotus bud it is heading for or sits on, while that is in view: written to `goal`. */
  private budOf(world: FaunaWorld, fly: Dragonfly): boolean {
    if (!world.foliage.budTip(fly.pad, this.tip) || world.foliage.padInset(fly.pad) < 0.1) return false;
    fly.goal.copy(this.tip);
    fly.goal.y += 0.09 * fly.size;
    return true;
  }

  private keepInView(world: FaunaWorld, p: THREE.Vector3): void {
    const { bounds } = world;
    p.y = THREE.MathUtils.clamp(p.y, CFG.height[0], CFG.height[1]);
    const scale = pondViewScaleAtY(bounds, p.y);
    const shift = pondFrustumCenterZAtY(bounds, p.y);
    p.z = THREE.MathUtils.clamp(p.z, bounds.topZ * scale * 0.86 + shift, bounds.bottomZ * scale * 0.86 + shift);
    const reach = pondHalfWidthAtZ(bounds, (p.z - shift) / scale) * scale * 0.86;
    p.x = THREE.MathUtils.clamp(p.x, -reach, reach);
  }

  /** A place outside the view at the side nearest to `p`. */
  private outside(world: FaunaWorld, p: THREE.Vector3): void {
    const { bounds } = world;
    const wide = Math.max(bounds.topHalfWidth, bounds.halfWidth);
    const side = Math.random() < 0.5 ? -1 : 1;
    if (Math.random() < 0.55) p.set(side * (wide + 1.2), 1.2 + Math.random(), (Math.random() - 0.5) * bounds.halfHeight);
    else p.set((Math.random() - 0.5) * wide * 1.4, 1.2 + Math.random() * 0.6, bounds.topZ - 1.4);
  }

  private flyIn(world: FaunaWorld, fly: Dragonfly): void {
    this.outside(world, fly.pos);
    fly.vel.set(0, 0, 0);
    fly.pad = -1;
    fly.boulder = -1;
    this.roam(world, fly);
    fly.yaw = Math.atan2(fly.goal.x - fly.pos.x, fly.goal.z - fly.pos.z);
  }

  private flyOff(world: FaunaWorld, fly: Dragonfly): void {
    fly.leaving = true;
    fly.pad = -1;
    fly.boulder = -1;
    fly.dips = 0;
    this.outside(world, fly.goal);
    fly.speed = CFG.dartSpeed * 0.8;
    this.enter(fly, 'fly', 0);
  }

  /** Next: a perch, a place to dip, or a point in the air. */
  private roam(world: FaunaWorld, fly: Dragonfly): void {
    const { bounds } = world;
    fly.pad = -1;
    fly.boulder = -1;
    fly.dips = 0;
    fly.speed = Math.random() < 0.45 ? CFG.dartSpeed : CFG.cruiseSpeed;
    if (Math.random() < CFG.perchChance && this.findPerch(world, fly)) return this.enter(fly, 'fly', 0);
    for (let tries = 0; tries < 6; tries++) {
      pondXZFromNorm(bounds, (Math.random() * 2 - 1) * 0.85, (Math.random() * 2 - 1) * 0.85, this.spot);
      fly.goal.set(this.spot.x, randomIn(CFG.height), this.spot.z);
      if (fly.goal.distanceTo(fly.pos) > 0.7) break;
    }
    if (Math.random() < CFG.dipChance && Perches.isOpenWater(world, this.spot.x, this.spot.z, 0.2)) {
      fly.dips = 1 + Math.floor(Math.random() * 3);
      fly.goal.y = 0.34;
      this.enter(fly, 'fly', 0);
      return;
    }
    this.keepInView(world, fly.goal);
    this.enter(fly, 'fly', 0);
  }

  private findPerch(world: FaunaWorld, fly: Dragonfly): boolean {
    const taken = (pad: number, boulder: number): boolean =>
      this.flies.some((other) => other !== fly && ((pad >= 0 && other.pad === pad) || (boulder >= 0 && other.boulder === boulder)));
    const pads = world.foliage.pads.length;
    const { boulders } = this.perches;
    const from = Math.floor(Math.random() * (pads + boulders.length));
    for (let k = 0; k < pads + boulders.length; k++) {
      const i = (from + k) % (pads + boulders.length);
      if (i < pads) {
        if (this.perches.padSitters[i] || taken(i, -1)) continue;
        fly.pad = i;
        if (this.budOf(world, fly)) return true;
        fly.pad = -1;
      } else {
        const boulder = boulders[i - pads];
        if (boulder.sitter || !boulder.frog || taken(-1, i - pads)) continue;
        fly.boulder = i - pads;
        fly.goal.copy(boulder.frog.position);
        fly.goal.y += 0.13 * fly.size;
        return true;
      }
    }
    return false;
  }

  /** Bobs down and touches the water with the tip of its tail, a few times. */
  private dip(world: FaunaWorld, fly: Dragonfly): void {
    const beat = 0.8;
    const share = (fly.age % beat) / beat;
    const down = Math.sin(Math.PI * Math.min(1, share * 1.25)) ** 2;
    fly.goal.y = 0.34 - down * 0.24;
    const count = Math.floor((fly.age + beat * 0.6) / beat);
    if (count > fly.until && fly.pos.y < 0.18) {
      fly.until = count;
      const back = 0.42 * fly.size;
      world.events.onSplash(fly.pos.x - Math.sin(fly.yaw) * back, fly.pos.z - Math.cos(fly.yaw) * back, CFG.dipSplash, 0, true);
    }
    if (fly.age > fly.dips * beat) {
      fly.dips = 0;
      this.enter(fly, 'hover', 0.4 + Math.random());
      fly.goal.y = randomIn(CFG.height);
      this.keepInView(world, fly.goal);
    }
  }

  private fly(dt: number, world: FaunaWorld, fly: Dragonfly): void {
    const { pos, vel, goal } = fly;
    const seated = fly.state === 'perch';
    if (seated) {
      // Sitting, it rocks with its bud.
      vel.set(0, 0, 0);
      pos.lerp(goal, 1 - Math.exp(-dt * 14));
      fly.beat = approach(fly.beat, 0, 7, dt);
      fly.still = approach(fly.still, 1, 4, dt);
      if (Math.random() < dt * 0.12) fly.yawGoal += (Math.random() - 0.5) * 0.8;
      fly.yaw += turnBetween(fly.yaw, fly.yawGoal) * Math.min(1, dt * 7);
      fly.pitch = approach(fly.pitch, 0.12, 4, dt);
      fly.roll = approach(fly.roll, 0, 5, dt);
      fly.curl = approach(fly.curl, 0, 4, dt);
      return;
    }
    fly.beat = approach(fly.beat, 0.62, 12, dt);
    fly.still = approach(fly.still, 0, 9, dt);
    fly.phase = (fly.phase + dt * BEATS_PER_SECOND * Math.PI * 2) % (Math.PI * 2);

    const { wish } = this;
    wish.subVectors(goal, pos);
    const hovering = fly.state !== 'fly';
    if (hovering) {
      const t = world.time * 0.7;
      wish.x += 0.05 * wander(t, fly.lane);
      wish.y += 0.04 * wander(t, fly.lane + 1);
      wish.z += 0.05 * wander(t, fly.lane + 2);
    }
    const left = wish.length();
    const landing = fly.pad >= 0 || fly.boulder >= 0;
    // Fast between two points, braking hard, and gently down onto a perch.
    const speed = Math.min(hovering ? 1.4 : fly.speed, left * (landing ? 2.6 : 4.5) + 0.02);
    if (left > 1e-4) wish.multiplyScalar(speed / left);
    if (!hovering && !landing) {
      const weave = Math.min(1, left) * 0.35;
      wish.x += weave * wander(world.time * 1.1, fly.lane + 3);
      wish.z += weave * wander(world.time * 1.1, fly.lane + 4);
    }
    wish.sub(vel);
    const change = wish.length();
    const most = CFG.accel * dt;
    if (change > most) wish.multiplyScalar(most / change);
    vel.add(wish);
    pos.addScaledVector(vel, dt);

    const flat = Math.hypot(vel.x, vel.z);
    if (flat > 0.25) fly.yawGoal = Math.atan2(vel.x, vel.z);
    else if (hovering && Math.random() < dt * 0.5) fly.yawGoal += (Math.random() - 0.5) * 1.8;
    const turn = THREE.MathUtils.clamp(turnBetween(fly.yaw, fly.yawGoal) * Math.min(1, dt * 9), -10 * dt, 10 * dt);
    fly.yaw += turn;
    // It leans into its turns and tips forward to get going.
    const push = dt > 0 ? (wish.x * Math.sin(fly.yaw) + wish.z * Math.cos(fly.yaw)) / dt : 0;
    fly.pitch = approach(fly.pitch, THREE.MathUtils.clamp(0.1 - push * 0.035 - flat * 0.04, -0.5, 0.45), 8, dt);
    fly.roll = approach(fly.roll, THREE.MathUtils.clamp((-turn / Math.max(dt, 1e-4)) * 0.09, -0.7, 0.7), 8, dt);
    fly.curl = approach(fly.curl, fly.state === 'dip' ? 1 : 0, 5, dt);
  }

  private draw(at: number, world: FaunaWorld, fly: Dragonfly, shadows: FaunaShadows): void {
    const { pos, size } = fly;
    this.quaternion.setFromEuler(this.euler.set(-fly.pitch, fly.yaw, fly.roll));
    this.matrix.compose(pos, this.quaternion, this.scale.setScalar(size));
    this.mesh.setMatrixAt(at, this.matrix);
    this.flight.setXYZW(at, fly.phase, fly.beat, fly.still, fly.curl);
    // `aColor` stays with the instance, so the flying ones must keep their places.
    if (at !== fly.who) this.swapColor(at, fly.who);
    const seat = fly.boulder >= 0 ? this.perches.boulders[fly.boulder]?.frog : null;
    if (seat && fly.state === 'perch') {
      shadows.addContact(seat.position, seat.normal, fly.yaw, size * 1.1, size * 1.3, 0.05, 0.4 * fly.still);
    } else if (viewInsetAtHeight(world.bounds, pos.x, pos.y, pos.z) > -0.3) {
      shadows.addFloor(world, pos.x, pos.y, pos.z, fly.yaw, size * 1.1, size * 0.8, 0.24);
    }
  }

  private swapColor(at: number, who: number): void {
    const color = this.mesh.geometry.attributes.aColor as THREE.InstancedBufferAttribute;
    COLOR.set(COLORS[who % COLORS.length]);
    if (color.getX(at) === COLOR.r) return;
    color.setXYZ(at, COLOR.r, COLOR.g, COLOR.b);
    color.needsUpdate = true;
  }

  /** Body of length 1 along +z, and four wings (each drawn `GHOSTS` times). */
  private static createGeometry(): THREE.BufferGeometry {
    const plain = (_x: number, _y: number, z: number): readonly [number, number] => [z < 0.16 ? 1 : 0, z];
    const shade = (v: number): THREE.Color => new THREE.Color(v, v, v);
    const body = new CreatureBuilder()
      // Abdomen, thorax, and the head with its two huge eyes.
      .loft(
        [
          { z: -0.5, w: 0.012, top: 0.012 },
          { z: -0.46, w: 0.022, top: 0.02 },
          { z: -0.2, w: 0.025, top: 0.024 },
          { z: 0.04, w: 0.021, top: 0.022 },
          { z: 0.13, w: 0.033, top: 0.035 },
          { z: 0.18, w: 0.03, top: 0.034 },
        ],
        8,
        { bone: 0, uv: plain, tint: shade(1) },
      )
      .ball(0, 0.004, 0.27, 0.055, 0.062, 0.12, 9, { bone: 0, uv: plain, tint: shade(0.62) })
      .ball(-0.03, 0.006, 0.415, 0.04, 0.038, 0.045, 8, { bone: 0, uv: plain, tint: shade(0.42) })
      .ball(0.03, 0.006, 0.415, 0.04, 0.038, 0.045, 8, { bone: 0, uv: plain, tint: shade(0.42) })
      .build();
    const positions = Array.from(body.positions);
    const normals = Array.from(body.normals);
    const uvs = Array.from(body.uvs);
    const parts: number[] = [];
    for (let i = 0; i < body.bones.length; i++) parts.push(0, 0, 0, body.tints[i * 4]);
    const indices = body.indices.slice();
    for (let ghost = 0; ghost < GHOSTS; ghost++) {
      for (const hind of [0, 1]) {
        for (const side of [-1, 1]) {
          const first = positions.length / 3;
          const span = hind ? 0.6 : 0.64;
          const chord = hind ? 0.2 : 0.155;
          for (let i = 0; i <= 3; i++) {
            const s = i / 3;
            for (const edge of [0, 1]) {
              positions.push(side * (0.03 + s * span), 0.045, (0.34 - edge) * chord);
              normals.push(0, 1, 0);
              uvs.push(s, 1 - hind * 0.5 - edge * 0.5);
              parts.push(side, hind, ghost, 1);
            }
          }
          for (let i = 0; i < 3; i++) {
            const a = first + i * 2;
            indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
          }
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 4));
    geo.setIndex(indices);
    return geo;
  }

  /** Fore wing (upper half) and hind wing: a clear membrane, dark veins and a wing spot. */
  private static paintWing(): THREE.CanvasTexture {
    const w = 256;
    const h = 64;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h * 2;
    const ctx = canvas.getContext('2d')!;
    for (const hind of [0, 1]) {
      const top = hind * h;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(2, top + 18);
      ctx.bezierCurveTo(70, top + 3, 190, top + 2, 244, top + 14);
      ctx.bezierCurveTo(256, top + 22, 250, top + 40, 226, top + 48);
      if (hind) ctx.bezierCurveTo(150, top + 62, 50, top + 66, 6, top + 34);
      else ctx.bezierCurveTo(150, top + 60, 60, top + 50, 4, top + 28);
      ctx.closePath();
      ctx.fillStyle = 'rgba(222,232,236,0.3)';
      ctx.fill();
      ctx.clip();
      // Amber at the root.
      const root = ctx.createLinearGradient(0, 0, 60, 0);
      root.addColorStop(0, 'rgba(190,120,40,0.55)');
      root.addColorStop(1, 'rgba(190,120,40,0)');
      ctx.fillStyle = root;
      ctx.fillRect(0, top, 60, h);
      ctx.strokeStyle = 'rgba(38,30,22,0.62)';
      for (let i = 0; i < 6; i++) {
        ctx.lineWidth = i === 0 ? 3.4 : 1.5;
        ctx.beginPath();
        ctx.moveTo(2, top + 20 + i * 2);
        ctx.bezierCurveTo(80, top + 6 + i * 9, 180, top + 6 + i * 9, 250, top + 16 + i * 7);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(38,30,22,0.34)';
      ctx.lineWidth = 1;
      for (let x = 12; x < 250; x += 9) {
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x + 7, top + h);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(70,34,18,0.95)';
      ctx.fillRect(196, top + 6, 22, 7);
      ctx.restore();
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 2;
    return texture;
  }
}

const COLOR = new THREE.Color();
