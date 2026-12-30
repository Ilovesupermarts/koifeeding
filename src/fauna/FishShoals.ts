import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import type { UnderwaterShadingUniforms } from '../utils/underwaterShadingGlsl';
import { pondHalfWidthAtZ, pondXZFromNorm } from '../utils/pondFrustum';
import { wander } from '../utils/wander';
import { PondHabitat } from '../pond/PondHabitat';
import { CreatureBuilder, type Ring } from './creatureMesh';
import { FAUNA_LIGHT_GLSL, faunaUniforms, type FaunaLight } from './faunaShading';
import type { FaunaShadows } from './FaunaShadows';
import { approach, bringInside, randomIn, steerClear, turnBetween, viewInset, type FaunaWorld, type Steer } from './faunaWorld';

const CFG = POND_CONFIG.fauna.shoals;

const VERTEX = /* glsl */ `
  attribute vec4 aPart;   // x: fin (0 body .. 1 edge), y: side of a paired fin, w: eye
  attribute vec4 aSwim;   // tail-beat phase, beat amplitude, bend, fins spread
  attribute vec3 aBack;
  attribute vec3 aFlank;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vLocal;
  varying vec3 vBack;
  varying vec3 vFlank;
  varying vec2 vPart;
  void main() {
    vec3 p = position;
    float s = 0.5 - p.z;
    p.x += aPart.y * aSwim.w * 0.05 * aPart.x;
    // The stiff head leads, the wave grows towards the tail.
    float swing = sin(aSwim.x - s * 4.4) * aSwim.y * (0.05 + s * s);
    float slope = cos(aSwim.x - s * 4.4) * -4.4 * aSwim.y * (0.05 + s * s) + aSwim.z * 2.0 * s;
    p.x += swing + aSwim.z * s * s;
    vec3 n = normalize(vec3(normal.x, normal.y, normal.z + normal.x * slope));
    vec4 world = instanceMatrix * vec4(p, 1.0);
    vWorldPos = world.xyz;
    vNormal = mat3(instanceMatrix) * n;
    vLocal = position;
    vBack = aBack;
    vFlank = aFlank;
    vPart = vec2(aPart.x, aPart.w);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  ${FAUNA_LIGHT_GLSL}
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vLocal;
  varying vec3 vBack;
  varying vec3 vFlank;
  varying vec2 vPart;
  void main() {
    if (vWorldPos.y > 0.0) discard;
    vec3 N = normalize(vNormal);
    if (!gl_FrontFacing) N = -N;
    // Dark back, silvery flank: seen from above only when the fish turns.
    float side = smoothstep(0.030, -0.012, vLocal.y);
    vec3 albedo = mix(vBack, vFlank, side);
    // Fine scales, and a dark line along the back.
    float grain = texture2D(uNoiseTex, vec2(vLocal.z * 0.9, vLocal.x * 1.7)).g;
    albedo *= 0.78 + 0.44 * grain;
    albedo *= 1.0 - 0.32 * smoothstep(0.016, 0.0, abs(vLocal.x)) * (1.0 - side);
    float fin = vPart.x;
    albedo = mix(albedo, mix(vFlank, vBack, 0.6) * 0.62, step(0.02, fin));
    albedo = mix(albedo, vec3(0.012), vPart.y);
    vec3 col = sunkenLight(albedo, vWorldPos, N, 1.0, 0.5);
    // Scales flash like small mirrors as a flank catches the sky.
    vec3 V = normalize(cameraPosition - vWorldPos);
    float mirror = pow(max(dot(N, normalize(uSunDir + V)), 1e-5), 9.0) * smoothstep(0.35, 0.95, side);
    col += vFlank * uSunColor * mirror * (1.0 - fin) * 0.75 * uExposure * exp(vWorldPos.y * 0.55)
         * (1.0 - 0.8 * uNight);
    float alpha = 1.0 - smoothstep(0.0, 1.0, fin) * 0.72;
    gl_FragColor = vec4(col, alpha);
  }
`;

type Mood = 'roam' | 'graze' | 'follow' | 'hide' | 'crumbs' | 'rest';

interface Fish {
  readonly length: number;
  readonly lane: number;
  readonly pos: THREE.Vector3;
  readonly vel: THREE.Vector3;
  yaw: number;
  pitch: number;
  roll: number;
  bend: number;
  phase: number;
  beat: number;
  /** 0 calm .. 1 bolting. */
  alarm: number;
  /** Seconds until it picks at something again, and how far it is tipped down (0..1). */
  pickIn: number;
  picking: number;
}

interface Shoal {
  readonly fish: Fish[];
  readonly goal: THREE.Vector3;
  mood: Mood;
  /** Seconds left in this mood. */
  left: number;
  /** Rock it picks at (-1 none): not steered round. */
  rockId: number;
  /** Just frightened: looks for the nearest cover in the next frame. */
  seeksCover: boolean;
  readonly middle: THREE.Vector3;
}

/**
 * Shoals of small fish. Each fish steers for itself: it keeps to its shoal, off its neighbours, out
 * of the way of koi and round the stones. The shoal roams, picks at mossy stones, plants and silt,
 * comes for what a grazing koi stirs up or a feeding one leaves over, hides when frightened and
 * hangs near cover at night. One draw call for all.
 */
export class FishShoals {
  public readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly shoals: Shoal[] = [];
  private readonly swim: THREE.InstancedBufferAttribute;
  private readonly back: THREE.InstancedBufferAttribute;
  private readonly flank: THREE.InstancedBufferAttribute;
  private readonly steer: Steer = { x: 0, z: 0 };
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly scale = new THREE.Vector3();
  private readonly spot = { x: 0, z: 0 };
  private version = -1;

  constructor(shading: UnderwaterShadingUniforms, light: FaunaLight) {
    const capacity = CFG.schools.reduce((sum, s) => sum + Math.max(...s.count), 0);
    const geo = FishShoals.createGeometry();
    const attribute = (size: number): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
    this.swim = attribute(4);
    this.back = attribute(3);
    this.flank = attribute(3);
    geo.setAttribute('aSwim', this.swim);
    geo.setAttribute('aBack', this.back);
    geo.setAttribute('aFlank', this.flank);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: faunaUniforms(shading, light),
      transparent: true,
      depthWrite: true,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    // Before the koi (20 + depth), so one gliding over the shoal hides it.
    this.mesh.renderOrder = 19;
    CFG.schools.forEach(() =>
      this.shoals.push({
        fish: [],
        goal: new THREE.Vector3(),
        middle: new THREE.Vector3(),
        mood: 'roam',
        left: 0,
        rockId: -1,
        seeksCover: false,
      }),
    );
  }

  /** Puts the shoals into the pond, or fits them to a new layout. */
  private layout(world: FaunaWorld): void {
    this.version = world.habitat.version;
    const { bounds } = world;
    const wide = bounds.halfWidth > bounds.halfHeight ? 1 : 0;
    const color = new THREE.Color();
    let at = 0;
    this.shoals.forEach((shoal, k) => {
      const school = CFG.schools[k];
      if (shoal.fish.length === 0) this.pickGoal(world, shoal, k);
      while (shoal.fish.length > school.count[wide]) shoal.fish.pop();
      while (shoal.fish.length < school.count[wide]) {
        const i = shoal.fish.length;
        const pos = new THREE.Vector3(
          shoal.goal.x + (Math.random() - 0.5) * 0.9,
          randomIn(school.depth),
          shoal.goal.z + (Math.random() - 0.5) * 0.9,
        );
        shoal.fish.push({
          length: randomIn(school.size),
          lane: 40 + k * 60 + i * 3,
          pos,
          vel: new THREE.Vector3(),
          yaw: Math.random() * Math.PI * 2,
          pitch: 0,
          roll: 0,
          bend: 0,
          phase: Math.random() * 6.28,
          beat: 0.05,
          alarm: 0,
          pickIn: Math.random() * 4,
          picking: 0,
        });
      }
      for (const fish of shoal.fish) {
        const { pos } = fish;
        const reach = pondHalfWidthAtZ(bounds, pos.z) - 0.1;
        pos.z = THREE.MathUtils.clamp(pos.z, bounds.topZ + 0.1, bounds.bottomZ - 0.1);
        pos.x = THREE.MathUtils.clamp(pos.x, -reach, reach);
        for (const inst of world.habitat.rocks) {
          const r = PondHabitat.radiusAt(inst, pos.y) + 0.06;
          const dx = pos.x - inst.rock.x;
          const dz = pos.z - inst.rock.z;
          const dist = Math.hypot(dx, dz) || 1e-3;
          if (inst.rock.topY < pos.y || dist > r) continue;
          pos.x = inst.rock.x + (dx / dist) * r;
          pos.z = inst.rock.z + (dz / dist) * r;
        }
        // No two of a shoal are quite the same shade.
        const shade = 0.86 + ((fish.lane * 0.37) % 1) * 0.28;
        color.set(school.back).multiplyScalar(shade);
        this.back.setXYZ(at, color.r, color.g, color.b);
        color.set(school.flank).multiplyScalar(shade);
        this.flank.setXYZ(at, color.r, color.g, color.b);
        at++;
      }
      shoal.left = 0;
      shoal.rockId = -1;
    });
    this.mesh.count = at;
    this.back.needsUpdate = true;
    this.flank.needsUpdate = true;
  }

  /** A splash or something large rushing by: every fish in reach bolts away from it. */
  public startle(x: number, y: number, z: number, reach: number): void {
    for (const shoal of this.shoals) {
      let scared = 0;
      for (const fish of shoal.fish) {
        const dx = fish.pos.x - x;
        const dz = fish.pos.z - z;
        const dist = Math.hypot(dx, fish.pos.y - y, dz);
        if (dist > reach) continue;
        const away = Math.hypot(dx, dz) || 1e-3;
        const fright = 1 - dist / reach;
        fish.alarm = Math.max(fish.alarm, 0.35 + fright);
        const kick = CFG.fleeSpeed * 0.5 * fright;
        fish.vel.x += (dx / away) * kick;
        fish.vel.z += (dz / away) * kick;
        scared++;
      }
      if (scared > shoal.fish.length * 0.3) this.hide(shoal);
    }
  }

  /** One of the small fish (`dice`: 0..1), as a kingfisher sees it from above; null if there are none. */
  public oneOf(dice: number): Readonly<THREE.Vector3> | null {
    let left = Math.floor(dice * this.shoals.reduce((sum, { fish }) => sum + fish.length, 0));
    for (const { fish } of this.shoals) {
      if (left < fish.length) return fish[left].pos;
      left -= fish.length;
    }
    return null;
  }

  /** A koi grazes here: silt and algae drift up, and the nearest shoal may come to pick through it. */
  public onStirred(world: FaunaWorld, x: number, y: number, z: number): void {
    if (Math.random() > CFG.followChance || world.night > 0.6) return;
    this.call(1, 'follow', x, Math.max(y, world.habitat.floorHeightAt(x, z)) + 0.16, z, CFG.followReach, randomIn(CFG.followTime));
  }

  /** Koi are feeding here: the surface fish come for the crumbs. */
  public onFed(world: FaunaWorld, x: number, z: number): void {
    if (world.night > 0.6) return;
    this.call(0, 'crumbs', x, -0.22, z, 4, 5);
  }

  private call(from: number, mood: Mood, x: number, y: number, z: number, reach: number, time: number): void {
    let best: Shoal | null = null;
    let bestDist = reach;
    for (let k = from; k < (mood === 'crumbs' ? 1 : this.shoals.length); k++) {
      const shoal = this.shoals[k];
      if (shoal.fish.length === 0 || shoal.mood === 'hide') continue;
      const dist = Math.hypot(shoal.middle.x - x, shoal.middle.z - z);
      if (dist < bestDist) {
        bestDist = dist;
        best = shoal;
      }
    }
    if (!best) return;
    best.mood = mood;
    best.left = time;
    best.rockId = -1;
    best.goal.set(x, y, z);
  }

  private hide(shoal: Shoal): void {
    if (shoal.mood === 'hide') return;
    shoal.mood = 'hide';
    shoal.left = randomIn(CFG.hideTime);
    shoal.rockId = -1;
    shoal.seeksCover = true;
  }

  private pickGoal(world: FaunaWorld, shoal: Shoal, k: number): void {
    const { bounds, habitat } = world;
    const { goal } = shoal;
    const depth = CFG.schools[k].depth;
    shoal.rockId = -1;
    if (world.night > 0.55) shoal.mood = 'rest';
    // In the cold they mostly hang about in shelter.
    else if (world.winter > 0.5 && Math.random() < CFG.winter.shelter) shoal.mood = 'rest';
    // The surface fish pick at the floor less often.
    else shoal.mood = Math.random() < (k === 0 ? 0.25 : 0.55) ? 'graze' : 'roam';
    if (shoal.mood === 'graze' && habitat.forageSpots.length > 0) {
      const spot = habitat.forageSpots[Math.floor(Math.random() * habitat.forageSpots.length)];
      if (viewInset(bounds, spot.position.x, spot.position.z) > 0.3) {
        goal.copy(spot.position);
        goal.y += 0.14;
        shoal.rockId = spot.kind === 'moss' ? spot.ownerId : -1;
        shoal.left = randomIn(CFG.grazeTime);
        return;
      }
      shoal.mood = 'roam';
    }
    if (shoal.mood === 'rest' && habitat.plantBeds.length > 0) {
      // Loosely gathered beside the plants, hardly moving.
      const bed = habitat.plantBeds[(k + Math.floor(Math.random() * 2)) % habitat.plantBeds.length];
      const toMiddle = Math.hypot(bed.x, bed.z) || 1;
      goal.set(bed.x - (bed.x / toMiddle) * 0.5, 0, bed.z - (bed.z / toMiddle) * 0.5);
      goal.y = THREE.MathUtils.lerp(depth[0], habitat.floorHeightAt(goal.x, goal.z) + 0.3, 0.7);
      shoal.left = 40 + Math.random() * 60;
      return;
    }
    for (let tries = 0; tries < 8; tries++) {
      pondXZFromNorm(bounds, (Math.random() * 2 - 1) * 0.78, (Math.random() * 2 - 1) * 0.8, this.spot);
      if (Math.hypot(this.spot.x - goal.x, this.spot.z - goal.z) < 1.4) continue;
      if (habitat.floorHeightAt(this.spot.x, this.spot.z) > depth[0] - 0.1) continue;
      break;
    }
    goal.set(this.spot.x, randomIn(depth), this.spot.z);
    shoal.left = randomIn(CFG.roamTime);
  }

  /** The nearest stone or plant bed to dart to, on the side away from the trouble. */
  private pickCover(world: FaunaWorld, shoal: Shoal): void {
    let best = Infinity;
    const { x, z } = shoal.middle;
    for (const bed of world.habitat.plantBeds) {
      const dist = Math.hypot(bed.x - x, bed.z - z);
      if (dist < best && viewInset(world.bounds, bed.x, bed.z) > 0.2) {
        best = dist;
        shoal.goal.set(bed.x, world.habitat.floorHeightAt(bed.x, bed.z) + 0.22, bed.z);
      }
    }
    for (const spot of world.habitat.shelterSpots) {
      const p = spot.position;
      const dist = Math.hypot(p.x - x, p.z - z);
      if (dist < best) {
        best = dist;
        shoal.goal.set(p.x, world.habitat.floorHeightAt(p.x, p.z) + 0.2, p.z);
      }
    }
    shoal.seeksCover = false;
  }

  public update(dt: number, world: FaunaWorld, shadows: FaunaShadows): void {
    if (this.version !== world.habitat.version) this.layout(world);
    let at = 0;
    this.shoals.forEach((shoal, k) => {
      if (shoal.fish.length === 0) return;
      shoal.left -= dt;
      shoal.middle.set(0, 0, 0);
      for (const fish of shoal.fish) shoal.middle.add(fish.pos);
      shoal.middle.divideScalar(shoal.fish.length);
      if (shoal.seeksCover) this.pickCover(world, shoal);
      if (shoal.left <= 0) this.pickGoal(world, shoal, k);
      for (const fish of shoal.fish) {
        this.move(dt, world, shoal, fish);
        this.draw(at++, fish, world, shadows);
      }
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    this.swim.needsUpdate = true;
  }

  private move(dt: number, world: FaunaWorld, shoal: Shoal, fish: Fish): void {
    const { pos, vel, length } = fish;
    const { habitat, time } = world;
    const calm = shoal.mood === 'graze' || shoal.mood === 'rest' || shoal.mood === 'follow' || shoal.mood === 'crumbs';
    const cold = world.winter > 0.5 ? CFG.winter.cruise : 1;
    const cruise = THREE.MathUtils.lerp(CFG.cruiseSpeed, CFG.restSpeed, world.night * 0.85) * (0.8 + 1.4 * length) * cold;

    // Its own drifting place in the shoal, looser while feeding.
    const spread = length * CFG.spread * (calm ? 1.15 : 0.85);
    const t = time * (calm ? 0.16 : 0.09);
    bringInside(world.bounds, shoal.goal, Math.min(0.75, spread * 0.8));
    const gx = shoal.goal.x + wander(t, fish.lane) * spread;
    const gz = shoal.goal.z + wander(t, fish.lane + 1) * spread;
    let wishX = gx - pos.x;
    let wishZ = gz - pos.z;
    const away = Math.hypot(wishX, wishZ);
    // Small fish swim in spurts: on, then gliding.
    const spurt = 0.62 + 0.5 * Math.max(-0.7, wander(time * 0.9, fish.lane + 2));
    let speed = cruise * spurt * Math.min(1, away / 0.35 + 0.06);
    if (shoal.mood === 'hide') speed = Math.max(speed, CFG.cruiseSpeed * 2.4 * Math.min(1, away / 0.4));
    if (away > 1e-3) {
      wishX /= away;
      wishZ /= away;
    }

    const fx = Math.sin(fish.yaw);
    const fz = Math.cos(fish.yaw);
    const out = this.steer;
    out.x = wishX;
    out.z = wishZ;

    // Neighbours: keep off each other, and swim the same way.
    const room = length * CFG.spacing;
    let withX = 0;
    let withZ = 0;
    let crowd = 0;
    for (const other of shoal.fish) {
      if (other === fish) continue;
      const dx = pos.x - other.pos.x;
      const dz = pos.z - other.pos.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > room * room * 5) continue;
      const dist = Math.sqrt(distSq) || 1e-3;
      withX += other.vel.x;
      withZ += other.vel.z;
      if (dist > room || Math.abs(pos.y - other.pos.y) > 0.2) continue;
      const push = (1 - dist / room) * 1.8;
      out.x += (dx / dist) * push;
      out.z += (dz / dist) * push;
      crowd = Math.max(crowd, 1 - dist / room);
      if (other.alarm > fish.alarm + 0.3) fish.alarm += (other.alarm - fish.alarm) * 0.3 * Math.min(1, dt * 12);
    }
    if (!calm) {
      out.x += withX * 0.5;
      out.z += withZ * 0.5;
    }

    // Koi: always give way, and bolt from one that rushes in.
    let duck = 0;
    for (let i = 0; i < world.koi.length; i++) {
      const koi = world.koi[i];
      if (koi.w <= 0) continue;
      const dx = pos.x - koi.x;
      const dz = pos.z - koi.z;
      const dy = pos.y - koi.y;
      const reach = koi.w + CFG.koiRoom + length * 0.5;
      const rushing = world.koiSpeed[i >> 1] > CFG.koiScareSpeed;
      const dist = Math.hypot(dx, dy * 1.5, dz);
      if (dist > reach * (rushing ? 2 : 1)) continue;
      const flat = Math.hypot(dx, dz) || 1e-3;
      const near = 1 - dist / (reach * (rushing ? 2 : 1));
      out.x += (dx / flat) * near * 5;
      out.z += (dz / flat) * near * 5;
      speed = Math.max(speed, CFG.cruiseSpeed * (0.6 + near * 2.2));
      duck += Math.sign(dy || 1) * near;
      if (rushing) fish.alarm = Math.max(fish.alarm, near * 1.3);
    }
    for (const other of world.swimmers) {
      if (other.w <= 0) continue;
      const dx = pos.x - other.x;
      const dz = pos.z - other.z;
      const reach = other.w + CFG.koiRoom * 0.7;
      const dist = Math.hypot(dx, pos.y - other.y, dz);
      if (dist > reach) continue;
      const flat = Math.hypot(dx, dz) || 1e-3;
      const near = 1 - dist / reach;
      out.x += (dx / flat) * near * 4;
      out.z += (dz / flat) * near * 4;
      speed = Math.max(speed, CFG.cruiseSpeed * near * 2);
    }
    if (fish.alarm > 0.75 && shoal.mood !== 'hide' && Math.random() < dt * 4) this.hide(shoal);

    steerClear(world, pos.x, pos.y, pos.z, fx, fz, 0.16 + length * 0.5, out, shoal.rockId);
    const wish = Math.hypot(out.x, out.z);
    speed = Math.max(speed, crowd * 0.12, CFG.fleeSpeed * Math.min(1, fish.alarm));
    if (wish > 1.4) speed = Math.max(speed, CFG.cruiseSpeed * Math.min(1, (wish - 1) * 0.5));
    fish.alarm = Math.max(0, fish.alarm - dt * 0.75);

    // Depth: with the shoal, over what lies below, ducking under or over koi.
    const floor = habitat.floorHeightAt(pos.x, pos.z) + length * 0.42;
    const ahead = habitat.floorHeightAt(pos.x + fx * 0.3, pos.z + fz * 0.3) + length * 0.42;
    const ceiling = -0.09 - length * 0.3;
    let wishY = shoal.goal.y + wander(time * 0.13, fish.lane + 1) * (calm ? 0.07 : 0.16) + duck * 0.5;
    wishY -= fish.alarm * 0.3;

    // Picks at stones, plants and silt: tips down, touches, backs off.
    fish.pickIn -= dt;
    if (fish.pickIn <= 0) {
      if (calm && shoal.mood !== 'rest' && fish.alarm < 0.1 && away < spread * 1.6) {
        fish.picking = 1;
        fish.pickIn = 1.2 + Math.random() * 4.5;
      } else fish.pickIn = 1;
    }
    const pick = Math.sin(Math.PI * Math.min(1, fish.picking)) * (shoal.mood === 'crumbs' ? -1 : 1);
    fish.picking = Math.max(0, fish.picking - dt * 1.5);
    if (shoal.mood !== 'crumbs' && calm) wishY = Math.min(wishY, floor + 0.12) - pick * 0.09;
    else if (shoal.mood === 'crumbs') wishY -= pick * 0.08;
    wishY = THREE.MathUtils.clamp(wishY, Math.min(Math.max(floor, ahead), ceiling), ceiling);

    // It can only swim the way it points: turn first, then go.
    const scale = wish > 1e-4 ? speed / wish : 0;
    const targetX = out.x * scale;
    const targetZ = out.z * scale;
    const grip = (fish.alarm > 0.2 ? CFG.fleeAccel : CFG.calmAccel) * dt;
    const ax = targetX - vel.x;
    const az = targetZ - vel.z;
    const change = Math.hypot(ax, az);
    const share = change > grip ? grip / change : 1;
    vel.x += ax * share;
    vel.z += az * share;
    vel.y = approach(vel.y, THREE.MathUtils.clamp((wishY - pos.y) * 1.8, -0.55, 0.55), 5, dt);
    this.keepOffStones(world, fish, dt);
    pos.addScaledVector(vel, dt);
    if (pos.y > ceiling) pos.y = approach(pos.y, ceiling, 6, dt);

    const going = Math.hypot(vel.x, vel.z);
    let turn = 0;
    if (going > 0.015) {
      const rate = 2.2 + going * 9;
      turn = THREE.MathUtils.clamp(
        turnBetween(fish.yaw, Math.atan2(vel.x, vel.z)) * Math.min(1, dt * rate),
        -9 * dt,
        9 * dt,
      );
      fish.yaw += turn;
    }
    const turning = turn / Math.max(dt, 1e-4);
    fish.bend = approach(fish.bend, THREE.MathUtils.clamp(-turning * 0.07, -0.3, 0.3), 10, dt);
    fish.roll = approach(fish.roll, THREE.MathUtils.clamp(-turning * 0.22 + pick * wander(time * 2, fish.lane) * 0.7, -0.85, 0.85), 8, dt);
    fish.pitch = approach(fish.pitch, THREE.MathUtils.clamp(-vel.y * 1.1 / (0.25 + going), -0.6, 0.6) + pick * 0.75, 7, dt);
    const effort = Math.min(1, change / 2 + going * 0.7 + Math.abs(turning) * 0.06);
    fish.beat = approach(fish.beat, 0.035 + effort * 0.19, 9, dt);
    // The faster it swims, the faster the tail beats (added up, so it never runs backwards).
    fish.phase = (fish.phase + dt * (5 + (going * 9) / (length * 4 + 0.2) + effort * 12)) % (Math.PI * 2);
  }

  /** Takes the speed into a stone out of its motion, and slides it off one it has touched. */
  private keepOffStones(world: FaunaWorld, fish: Fish, dt: number): void {
    const { pos, vel, length } = fish;
    for (const inst of world.habitat.rocks) {
      const { rock } = inst;
      if (rock.topY < pos.y + length * 0.15) continue;
      const dx = pos.x - rock.x;
      const dz = pos.z - rock.z;
      const reach = PondHabitat.radiusAt(inst, pos.y) + length * 0.3;
      const distSq = dx * dx + dz * dz;
      if (distSq > reach * reach) continue;
      const dist = Math.sqrt(distSq) || 1e-3;
      const nx = dx / dist;
      const nz = dz / dist;
      const into = -(vel.x * nx + vel.z * nz);
      const leave = Math.min(0.6, (reach - dist) * 6);
      if (into > -leave) {
        const fix = (into + leave) * Math.min(1, dt * 25);
        vel.x += nx * fix;
        vel.z += nz * fix;
      }
    }
  }

  private draw(at: number, fish: Fish, world: FaunaWorld, shadows: FaunaShadows): void {
    const { pos, length } = fish;
    this.quaternion.setFromEuler(this.euler.set(fish.pitch, fish.yaw, fish.roll));
    this.matrix.compose(pos, this.quaternion, this.scale.setScalar(length));
    this.mesh.setMatrixAt(at, this.matrix);
    this.swim.setXYZW(at, fish.phase, fish.beat, fish.bend, 0.5 + 0.5 * Math.sin(world.time * 5 + fish.lane));
    shadows.addFloor(world, pos.x, pos.y, pos.z, fish.yaw, length * 1.05, length * 0.36, 0.5);
  }

  public dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }

  /** Slim minnow of length 1 swimming along +z, with a forked tail and see-through fins. */
  private static createGeometry(): THREE.BufferGeometry {
    const white = (): readonly [number, number] => [0, 0];
    const body = new THREE.Color(0, 1, 0);
    const eye = new THREE.Color(0, 1, 0);
    const rings: Ring[] = [
      { z: 0.5, w: 0.012, top: 0.01, bottom: 0.012 },
      { z: 0.465, w: 0.034, top: 0.03, bottom: 0.034 },
      { z: 0.4, w: 0.054, top: 0.056, bottom: 0.056 },
      { z: 0.29, w: 0.069, top: 0.08, bottom: 0.082 },
      { z: 0.14, w: 0.072, top: 0.09, bottom: 0.1 },
      { z: -0.03, w: 0.058, top: 0.078, bottom: 0.088 },
      { z: -0.17, w: 0.036, top: 0.056, bottom: 0.056 },
      { z: -0.27, w: 0.02, top: 0.038, bottom: 0.036 },
      { z: -0.32, w: 0.011, top: 0.036, bottom: 0.034 },
    ];
    const builder = new CreatureBuilder().loft(rings, 9, { bone: 0, uv: white, tint: body, gloss: 0 });
    for (const side of [-1, 1]) {
      builder.ball(side * 0.05, 0.02, 0.415, 0.013, 0.02, 0.022, 6, { bone: 1, uv: white, tint: eye, gloss: 1 });
    }
    const model = builder.build();
    const positions = Array.from(model.positions);
    const normals = Array.from(model.normals);
    const parts: number[] = [];
    for (let i = 0; i < model.bones.length; i++) parts.push(0, 0, 0, model.bones[i]);
    const indices = model.indices.slice();
    /** A thin fin from its root points to its outer edge (x, y, z, how far out). */
    const fin = (points: ReadonlyArray<readonly [number, number, number, number]>, normal: readonly [number, number, number], side = 0): void => {
      const first = positions.length / 3;
      for (const [x, y, z, reach] of points) {
        positions.push(x, y, z);
        normals.push(...normal);
        parts.push(reach, side, 0, 0);
      }
      // Wound so that the front faces along the normal on both sides of the body.
      for (let i = 1; i + 1 < points.length; i++) {
        if (side > 0) indices.push(first, first + i + 1, first + i);
        else indices.push(first, first + i, first + i + 1);
      }
    };
    // Tail: upright, tipped a little so it still shows from above.
    fin([[0, 0, -0.3, 0.05], [0.012, 0.115, -0.5, 0.75], [0.006, 0.02, -0.42, 0.5], [0, -0.02, -0.42, 0.5], [-0.012, -0.11, -0.5, 0.75]], [1, 0.25, 0]);
    fin([[0, 0.07, 0.09, 0.05], [0.018, 0.17, 0.01, 0.7], [0.014, 0.14, -0.06, 0.8], [0, 0.066, -0.05, 0.05]], [1, 0.3, 0]);
    for (const side of [-1, 1]) {
      fin([[side * 0.055, -0.02, 0.27, 0.05], [side * 0.15, -0.035, 0.2, 0.7], [side * 0.13, -0.04, 0.13, 0.85], [side * 0.055, -0.03, 0.21, 0.05]], [0, 1, 0], side);
      fin([[side * 0.04, -0.07, 0.03, 0.05], [side * 0.1, -0.09, -0.04, 0.8], [side * 0.03, -0.075, -0.05, 0.1]], [0, 1, 0], side);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 4));
    geo.setIndex(indices);
    return geo;
  }
}
