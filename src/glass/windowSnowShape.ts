import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';

const SNOW = POND_CONFIG.glass.winter.snow;
const { sill: SILL, wide: WIDE, drift: DRIFT, crust: CRUST, fillet: FILLET } = SNOW;

const { lerp, clamp } = THREE.MathUtils;

/** How the wind lays snow on the window (mm on a phone, from the top left corner). */
export interface SnowShape {
  /** Mean height of the drift on the sill when winter begins. */
  readonly sill: number;
  /** Height of the drift along the sill, on average 1: where most of the snow comes down. */
  drift(x: number): number;
  /** How far the crust stuck to the glass reaches in from the left and right frame at a height, and down from the upper one (below 0: bare glass). */
  left(y: number): number;
  right(y: number): number;
  lintel(x: number): number;
}

/** The larger of two, with the corner between them filled up. */
export function join(a: number, b: number): number {
  const near = Math.max(FILLET - Math.abs(a - b), 0);
  return Math.max(a, b) + (near * near) / (4 * FILLET);
}

/** How far a crust that reached in so far (mm) does once the wind has packed `on` mm more onto it: snow sticks to snow, glass that was bare stays bare. */
export const packedCrust = (reach: number, on: number): number => reach + on * clamp(0.3 + reach * 0.45, 0, 1);

/** For a pane of w × h mm; `lee`: the side the wind blows to (-1 left, 1 right). */
export function shapeOf(w: number, h: number, lee: number): SnowShape {
  const rng = createRng(w > h ? 1553 : 1429);
  const values = Array.from({ length: 256 }, () => rng() * 2 - 1);
  const noise = (at: number, lane: number): number => {
    const i = Math.floor(at);
    const t = at - i;
    const s = t * t * t * (t * (t * 6 - 15) + 10);
    return lerp(values[(i + lane * 61) & 255], values[(i + 1 + lane * 61) & 255], s);
  };
  const share = w > h ? WIDE : 1;
  const blows = Math.abs(lee);
  const raw = (x: number): number => {
    const toLee = clamp(lee < 0 ? 1 - x / w : x / w, 0, 1);
    return (
      1 +
      DRIFT.lee * blows * toLee ** DRIFT.climbs +
      DRIFT.corner * Math.exp(-(((toLee * w) / DRIFT.cornerReach) ** 1.4)) +
      DRIFT.waves * (0.75 * noise(x / DRIFT.waveLength + 20, 0) + 0.25 * noise((x * 2.6) / DRIFT.waveLength + 20, 1))
    );
  };
  let mean = 0;
  for (let k = 0; k < 64; k++) mean += raw(((k + 0.5) / 64) * w) / 64;
  const drift = (x: number): number => raw(x) / mean;

  /** Pads of snow with bare glass between them. */
  const pads = (at: number, lane: number, bare: number): number => {
    const n = 0.5 + 0.5 * (0.75 * noise(at / CRUST.padLength + 40, lane) + 0.25 * noise((at * 2.3) / CRUST.padLength + 40, lane + 1));
    return n > bare ? ((n - bare) / (1 - bare)) ** 0.6 : (n - bare) * CRUST.gaps;
  };
  const side = (y: number, x: number, lane: number, onLee: number): number => {
    const above = Math.max(h - share * SILL * drift(x) - y, 0);
    // (It ends below 0: there is bare glass above it.)
    const foot = (CRUST.foot + 4) * Math.exp(-((above / CRUST.footReach) ** 1.2)) - 4;
    // It carries its own weight: the higher up, the less of it holds.
    const up = clamp(above / h, 0, 1);
    const pad = pads(y, lane, lerp(CRUST.bare[0], CRUST.bare[1], up));
    return share * (1 + CRUST.lee * onLee) * join(foot, pad > 0 ? CRUST.pads * pad * (1 - CRUST.thins * up) : pad);
  };
  return {
    sill: share * SILL,
    drift,
    left: (y) => side(y, 0, 2, Math.max(-lee, 0)),
    right: (y) => side(y, w, 11, Math.max(lee, 0)),
    lintel: (x) => {
      const pad = pads(x, 6, CRUST.bare[0]);
      return share * (CRUST.lintel + CRUST.lintelPads * Math.max(pad, -1));
    },
  };
}
