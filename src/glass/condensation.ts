import * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';
import { createRng } from '../pond/rockGeometry';

const CFG = POND_CONFIG.glass.winter.fog.droplets;

/** Eight points round a circle. */
const RIM = Array.from({ length: 8 }, (_, k) => [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)] as const);

/**
 * The droplets that fog is made of, packed as vapour packs them on cold glass: the oldest, nearly
 * equal in size, stand shoulder to shoulder, and in every gap between them younger ones have
 * formed, down to those too small to see. One seamless tile of `CFG.tile` mm, kept in memory.
 *
 * r, g: which way the surface leans (0.5: level; y runs down the pane), b: covered by a droplet,
 * a: how thick the fog has to be for that droplet to be there (1 between them).
 */
export function paintCondensation(): { data: Uint8Array; width: number; height: number } {
  const { tile, pixels: size, contact, lobes } = CFG;
  const rng = createRng(9151);
  const per = size / tile;
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = data[i + 1] = 128;
    data[i + 3] = 255;
  }

  /** Is there room for a droplet? Asked at its middle and along its rim: whatever stands there is no smaller than it. */
  const taken = (x: number, y: number): boolean =>
    data[(((Math.floor(y * per) + size) % size) * size + ((Math.floor(x * per) + size) % size)) * 4 + 2] > 90;
  const isFree = (x: number, y: number, r: number): boolean => {
    if (taken(x, y)) return false;
    for (let k = 0; k < 8; k++) if (taken(x + r * RIM[k][0], y + r * RIM[k][1])) return false;
    return true;
  };

  const draw = (x: number, y: number, r: number, needs: number): void => {
    // Dirt holds the rim here and lets it creep there: none is a perfect circle. (Nobody sees it on
    // the smallest.)
    const plain = r < 0.1;
    const a = plain ? 0 : lobes * (0.4 + rng());
    const b = plain ? 0 : lobes * 0.6 * rng();
    const turnA = rng() * Math.PI;
    const turnB = rng() * Math.PI;
    const reach = r * (1 + a + b) + 1 / per;
    const from = Math.floor((x - reach) * per);
    const to = Math.ceil((x + reach) * per);
    const top = Math.floor((y - reach) * per);
    const bottom = Math.ceil((y + reach) * per);
    for (let row = top; row <= bottom; row++) {
      for (let col = from; col <= to; col++) {
        const dx = (col + 0.5) / per - x;
        const dy = (row + 0.5) / per - y;
        const angle = plain ? 0 : Math.atan2(dy, dx);
        const rim = plain ? r : r * (1 + a * Math.cos(2 * (angle - turnA)) + b * Math.cos(3 * (angle - turnB)));
        const d = Math.hypot(dx, dy);
        const cover = THREE.MathUtils.clamp((rim - d) * per + 0.5, 0, 1);
        const at = (((row + size) % size) * size + ((col + size) % size)) * 4;
        if (cover * 255 <= data[at + 2]) continue;
        // The cap of a ball that meets the glass at `contact`.
        const lean = (Math.min(d / rim, 1) * contact) / Math.max(d, 1e-6);
        data[at] = Math.round(128 + 127 * dx * lean);
        data[at + 1] = Math.round(128 + 127 * dy * lean);
        data[at + 2] = Math.round(255 * cover);
        data[at + 3] = Math.round(255 * needs);
      }
    }
  };

  // The largest first: what comes later has to make do with the gaps.
  for (const { radius, count, needs } of CFG.sizes) {
    const wanted = Math.round(count * tile * tile);
    const radii = Array.from({ length: wanted }, () => radius[0] + (radius[1] - radius[0]) * rng() ** 1.4).sort((p, q) => q - p);
    for (const r of radii) {
      for (let tries = 0; tries < 14; tries++) {
        const x = rng() * tile;
        const y = rng() * tile;
        if (!isFree(x, y, r)) continue;
        draw(x, y, r, needs[0] + (needs[1] - needs[0]) * rng());
        break;
      }
    }
  }

  return { data, width: size, height: size };
}
