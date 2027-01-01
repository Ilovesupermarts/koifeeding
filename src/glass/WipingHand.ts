import { POND_CONFIG } from '../config/pondConfig';

const CFG = POND_CONFIG.glass.wipe;
const TOUCH = POND_CONFIG.glass.winter.touch;
const BRUSH = POND_CONFIG.glass.winter.snow.brush;

/** Fingers followed at once. */
const FINGERS = 5;

export interface Finger {
  /** Pointer id, or -1 while nobody uses this place. */
  id: number;
  startX: number;
  startY: number;
  moved: boolean;
  /** Its way since `arrive()`. */
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** No longer on the glass, but the end of its way has not been wiped yet. */
  lifted: boolean;
  /** Seconds since it came down. */
  time: number;
  /** Width of its contact (CSS px, 0: the screen does not say). */
  width: number;
  /** While drawing: it slides, or it came down to go on with the drawing. */
  draws: boolean;
  /** It came down on something loose on the window: snow at its edge, or a leaf. */
  onLoose: boolean;
}

/**
 * Tells a hand on the window pane from a finger in the pond. One finger feeds the koi; when two
 * fingers *both* slide over the screen, they lie on the glass and wipe it, from where they first
 * touched it, until the last of them is lifted. Two thumbs tapping at once, or a flick while the
 * other thumb rests on the edge of the phone, are no wipe.
 *
 * On a fogged-up window (`foggy`) there is more: one finger that keeps still breathes on the glass
 * and then draws in the fog, stroke after stroke, as long as the next one follows soon; a whole
 * hand that rests on it leaves its print.
 *
 * A finger that slides over the snow on the frame (`snowAt`) brushes it off: from the start if it
 * came down on it, else as soon as it slides into it or along its edge. (A flick that begins beside
 * the snow and leads away from it still throws feed.) From then on it lies on the glass until it is
 * lifted, wherever it goes. In the same way one that comes down on a wet leaf (`leafAt`) and slides
 * pushes it along.
 *
 * Positions are CSS px from the top left corner of the picture.
 */
export class WipingHand {
  /** All fingers that touch the screen lie in places with an `id` of 0 or more. */
  public readonly fingers: readonly Finger[] = Array.from({ length: FINGERS }, () => ({
    id: -1,
    startX: 0,
    startY: 0,
    moved: false,
    fromX: 0,
    fromY: 0,
    toX: 0,
    toY: 0,
    lifted: false,
    time: 0,
    width: 0,
    draws: false,
    onLoose: false,
  }));

  /** Two fingers lie on the glass, not in the water, and wipe it. */
  public wiping = false;
  /** One finger lies on the glass: it breathes on it, and draws as soon as it slides. */
  public drawing = false;
  /** One finger brushes snow off, or pushes a leaf along. */
  public brushing = false;
  /** There is fog to breathe on and to draw in. */
  public foggy = false;
  /** Is there snow on the window at this point (CSS px), or this close beside it (mm)? */
  public snowAt: (x: number, y: number, beside: number) => boolean = () => false;
  /** Is there a wet leaf on the window at this point (CSS px)? */
  public leafAt: (x: number, y: number) => boolean = () => false;
  private printing = false;
  private printDue = false;
  private nextStroke = 0;

  /** Whatever touches the screen has nothing to do with the pond. */
  public get onGlass(): boolean {
    return this.wiping || this.drawing || this.brushing || this.printing;
  }

  /** @param first No other finger is on the screen: whatever is still noted here was lost. */
  public down(id: number, x: number, y: number, first: boolean, width = 0): void {
    if (first) this.clear();
    const finger = this.fingers.find((f) => f.id < 0);
    if (!finger) return;
    finger.id = id;
    finger.startX = finger.fromX = finger.toX = x;
    finger.startY = finger.fromY = finger.toY = y;
    finger.moved = false;
    finger.lifted = false;
    finger.time = 0;
    finger.width = width;
    // The next stroke of a drawing, or the dot on its i.
    if (this.foggy && this.nextStroke > 0) this.drawing = true;
    finger.draws = this.drawing;
    finger.onLoose = this.snowAt(x, y, 0) || this.leafAt(x, y);
  }

  /** This pointer is a finger on the screen (not a mouse passing over it). */
  public holds(id: number): boolean {
    return this.touching(id) !== undefined;
  }

  public move(id: number, x: number, y: number, width = 0): void {
    const finger = this.touching(id);
    if (!finger) return;
    finger.toX = x;
    finger.toY = y;
    finger.width = Math.max(finger.width, width);
    if (!finger.moved) finger.moved = Math.hypot(x - finger.startX, y - finger.startY) >= CFG.swipePx;
    if (this.drawing && finger.moved) finger.draws = true;
    if (this.wiping) return;
    let sliding = 0;
    for (const f of this.fingers) if (f.id >= 0 && f.moved) sliding++;
    if (sliding < 2) {
      if (this.onGlass || !finger.moved) return;
      this.brushing = finger.onLoose || this.snowAt(x, y, BRUSH.beside);
      return;
    }
    this.wiping = true;
    this.drawing = this.brushing = this.printing = false;
  }

  public up(id: number): void {
    const finger = this.touching(id);
    if (!finger) return;
    if (this.wiping || this.drawing || this.brushing) {
      finger.lifted = true;
      return;
    }
    finger.id = -1;
    if (this.fingers.every((f) => f.id < 0)) this.printing = false;
  }

  /** Time goes by: a finger that keeps still, or a whole hand, turns out to lie on the glass. */
  public wait(dt: number): void {
    if (!this.drawing && this.nextStroke > 0) this.nextStroke -= dt;
    let count = 0;
    let still = 0;
    let longest = 0;
    let shortest = Infinity;
    let widest = 0;
    let onSnow = false;
    for (const finger of this.fingers) {
      if (finger.id < 0) continue;
      finger.time += dt;
      count++;
      if (!finger.moved) still++;
      longest = Math.max(longest, finger.time);
      shortest = Math.min(shortest, finger.time);
      widest = Math.max(widest, finger.width);
      onSnow ||= finger.onLoose;
    }
    if (!this.foggy || count === 0 || this.wiping || this.brushing || this.printing || still < count) return;
    if ((count >= TOUCH.printFingers || widest >= TOUCH.palmPx) && shortest >= TOUCH.printSec) {
      this.printing = this.printDue = true;
      this.drawing = false;
    } else if (!this.drawing && count === 1 && longest >= TOUCH.holdSec) {
      // Snow takes the shape of a finger that is pressed into it.
      if (onSnow) this.brushing = true;
      else this.drawing = true;
    }
  }

  /** A hand has just been laid on the glass (true once). */
  public takePrint(): boolean {
    const due = this.printDue;
    this.printDue = false;
    return due;
  }

  /** The glass has been wiped as far as the fingers have come: their way goes on from there. */
  public arrive(): void {
    if (!this.wiping && !this.drawing && !this.brushing) return;
    let left = 0;
    for (const finger of this.fingers) {
      finger.fromX = finger.toX;
      finger.fromY = finger.toY;
      if (finger.lifted) finger.id = -1;
      if (finger.id >= 0) left++;
    }
    if (left > 0) return;
    if (this.drawing) this.nextStroke = TOUCH.strokeGapSec;
    this.wiping = this.drawing = this.brushing = false;
  }

  /** Forgets all fingers (the app goes into the background). */
  public letGo(): void {
    this.clear();
    this.nextStroke = 0;
  }

  private clear(): void {
    for (const finger of this.fingers) finger.id = -1;
    this.wiping = this.drawing = this.brushing = this.printing = this.printDue = false;
  }

  private touching(id: number): Finger | undefined {
    return this.fingers.find((f) => f.id === id && !f.lifted);
  }
}
