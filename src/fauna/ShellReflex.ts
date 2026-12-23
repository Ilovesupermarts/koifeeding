import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { approach, randomIn } from './faunaWorld';

const CFG = POND_CONFIG.fauna.terrapins.fright;

/** Drawn in so far that only snout and eyes show at the shell's rim. */
const PEEK = 0.62;
/** A run for the water is made with the head half in. */
const ON_THE_RUN = 0.42;
/** Jolts closer together than this are one event (seconds): a handful of pellets, a tap and its splash. */
const ONE_EVENT = 1.5;

/**
 * What a terrapin does with its head when something gives it a jolt: head and neck snap back into
 * the shell and the legs fold in, it sits tight, peeks out with only snout and eyes, and when all
 * stays quiet stretches out again, much more slowly than it went in. Frights add up and are
 * forgotten slowly; once they get on its nerves it would rather be in the water (`hadEnough`).
 */
export class ShellReflex {
  /** Head and legs as they are now (`TerrapinPose.drawn` and `.fold`). */
  public drawn = 0;
  public fold = 0;

  /** How fast the head is moving in (+) or out. */
  private pull = 0;
  /** How far in the last fright sent it, and seconds until it peeks and until it comes out. */
  private depth = 0;
  private tight = 0;
  private peek = 0;
  /** Seconds since it was last frightened anew, and how badly it was. */
  private since = 99;
  private worst = 0;
  private unease = 0;
  private uneaseBefore = 0;
  private nerve = 1;

  /** Settled in a new place: how much it will put up with here. */
  public settle(): void {
    this.nerve = randomIn(CFG.nerve);
  }

  /** `force` 0..1. `threat`: worth fleeing from in the end. `lasting`: scales how long it stays in. */
  public jolt(force: number, threat: boolean, lasting = 1): void {
    if (force < 0.1) return;
    // The rest of the same handful of pellets frightens it no more than the first.
    const anew = this.since > ONE_EVENT;
    if (!anew && force <= this.worst) return;
    this.worst = force;
    if (anew) {
      this.uneaseBefore = this.unease;
      this.since = 0;
    }
    const depth = THREE.MathUtils.lerp(0.45, 1, THREE.MathUtils.smoothstep(force, 0.15, 0.6));
    this.depth = this.hiding ? Math.max(this.depth, depth) : depth;
    const tight = THREE.MathUtils.lerp(CFG.hideTime[0], CFG.hideTime[1], force) * (0.7 + Math.random() * 0.6);
    this.tight = Math.max(this.tight, tight * lasting);
    this.peek = randomIn(CFG.peekTime) * lasting;
    if (threat) this.unease = Math.max(this.unease, this.uneaseBefore + force);
  }

  /** Still frightened: sitting tight or peeking out. */
  public get hiding(): boolean {
    return this.tight > 0 || this.peek > 0;
  }

  /** Off it goes, after a moment frozen in its shell. */
  public get hadEnough(): boolean {
    return this.unease > this.nerve && this.since > CFG.freezeTime;
  }

  /** `rest`: how far in it carries its head when at ease. `running`: it needs its legs. */
  public update(dt: number, rest: number, running: boolean): void {
    this.since += dt;
    this.unease *= Math.exp(-dt / CFG.forgetTime);
    if (this.tight > 0) this.tight -= dt;
    else if (this.peek > 0) this.peek -= dt;

    let wish = this.tight > 0 ? this.depth : this.peek > 0 ? Math.min(this.depth, PEEK) : 0;
    if (running) wish = Math.min(wish, ON_THE_RUN);
    const scared = wish > rest && wish > this.drawn;
    const off = Math.max(wish, rest) - this.drawn;
    // In within a tenth of a second when scared; out, or in for a nap, at its leisure.
    const pull = scared ? off * 26 : THREE.MathUtils.clamp(off * 1.8, -CFG.outSpeed, CFG.napSpeed);
    this.pull = approach(this.pull, pull, scared ? 90 : 6, dt);
    this.drawn = THREE.MathUtils.clamp(this.drawn + this.pull * dt, 0, scared ? wish : 1);

    // The legs follow the head in, and unfold only once it is out and has looked about.
    const folded = running ? 0 : this.hiding ? THREE.MathUtils.smoothstep(this.depth, 0.6, 0.95) : 0;
    if (folded > this.fold) this.fold = approach(this.fold, folded, 16, dt);
    else if (running || this.drawn < PEEK * 0.6) this.fold = Math.max(folded, this.fold - dt * (running ? 4 : 0.45));
  }
}
