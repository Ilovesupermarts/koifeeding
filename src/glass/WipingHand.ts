import { POND_CONFIG } from '../config/pondConfig';

const CFG = POND_CONFIG.glass.wipe;

/** Fingers followed at once. */
const FINGERS = 5;

interface Finger {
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
}

/**
 * Tells a hand on the window pane from a finger in the pond. One finger feeds the koi; when two
 * fingers *both* slide over the screen, they lie on the glass and wipe it, from where they first
 * touched it, until the last of them is lifted. Two thumbs tapping at once, or a flick while the
 * other thumb rests on the edge of the phone, are no wipe.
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
  }));

  /** The fingers lie on the glass, not in the water. */
  public wiping = false;

  /** @param first No other finger is on the screen: whatever is still noted here was lost. */
  public down(id: number, x: number, y: number, first: boolean): void {
    if (first) this.letGo();
    const finger = this.fingers.find((f) => f.id < 0);
    if (!finger) return;
    finger.id = id;
    finger.startX = finger.fromX = finger.toX = x;
    finger.startY = finger.fromY = finger.toY = y;
    finger.moved = false;
    finger.lifted = false;
  }

  /** This pointer is a finger on the screen (not a mouse passing over it). */
  public holds(id: number): boolean {
    return this.touching(id) !== undefined;
  }

  public move(id: number, x: number, y: number): void {
    const finger = this.touching(id);
    if (!finger) return;
    finger.toX = x;
    finger.toY = y;
    if (!finger.moved) finger.moved = Math.hypot(x - finger.startX, y - finger.startY) >= CFG.swipePx;
    if (this.wiping) return;
    let sliding = 0;
    for (const f of this.fingers) if (f.id >= 0 && f.moved) sliding++;
    this.wiping = sliding >= 2;
  }

  public up(id: number): void {
    const finger = this.touching(id);
    if (!finger) return;
    if (this.wiping) finger.lifted = true;
    else finger.id = -1;
  }

  /** The glass has been wiped as far as the fingers have come: their way goes on from there. */
  public arrive(): void {
    if (!this.wiping) return;
    let left = 0;
    for (const finger of this.fingers) {
      finger.fromX = finger.toX;
      finger.fromY = finger.toY;
      if (finger.lifted) finger.id = -1;
      if (finger.id >= 0) left++;
    }
    this.wiping = left > 0;
  }

  /** Forgets all fingers (the app goes into the background). */
  public letGo(): void {
    for (const finger of this.fingers) finger.id = -1;
    this.wiping = false;
  }

  private touching(id: number): Finger | undefined {
    return this.fingers.find((f) => f.id === id && !f.lifted);
  }
}
