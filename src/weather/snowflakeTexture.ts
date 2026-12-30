import * as THREE from 'three';
import { createRng } from '../pond/rockGeometry';

const SIZE = 128;
/** Layers: ice crystals, clumps of several stuck together (*botan-yuki*), and a wisp of powder. */
export const FLAKE_LAYERS = { crystals: [0, 1, 2], clumps: [3, 4], powder: 5 } as const;
/** Share of the picture's half side a flake reaches out to: the rest is room for its blur. */
export const FLAKE_SHARE = 0.86;

type Rng = () => number;
type Ctx = CanvasRenderingContext2D;

/** One of a crystal's six arms, growing along +x from the middle: a rib with paired side branches. */
function drawArm(ctx: Ctx, reach: number, branches: readonly (readonly [number, number])[], width: number): void {
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(reach, 0);
  ctx.stroke();
  ctx.lineWidth = width * 0.72;
  for (const [at, length] of branches) {
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(at * reach, 0);
      ctx.lineTo(at * reach + Math.cos(Math.PI / 3) * length * reach, side * Math.sin(Math.PI / 3) * length * reach);
      ctx.stroke();
    }
  }
}

function drawCrystal(ctx: Ctx, kind: number, reach: number, rng: Rng): void {
  // Star with a small plate, sectored plate with short points, feathery fern.
  const plate = [0.24, 0.52, 0.15][kind];
  const width = [6.4, 6.0, 5.0][kind];
  const branches = (
    [
      [[0.42, 0.3], [0.66, 0.26], [0.86, 0.12]],
      [[0.6, 0.22], [0.82, 0.16]],
      [[0.28, 0.34], [0.44, 0.36], [0.6, 0.3], [0.75, 0.2], [0.88, 0.1]],
    ] as const
  )[kind];
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.beginPath();
  for (let i = 0; i < 6; i++) ctx.lineTo(Math.cos((i * Math.PI) / 3) * plate * reach, Math.sin((i * Math.PI) / 3) * plate * reach);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 3);
    // No two arms are quite alike.
    drawArm(ctx, reach * (0.93 + 0.07 * rng()), branches, width);
    ctx.restore();
  }
}

/**
 * The falling snow's pictures, one per layer (`FLAKE_LAYERS`), as coverage only: white and light
 * come from the shader. Kept in memory, not on a canvas (Contract 13).
 */
export function createSnowflakeTexture(): THREE.DataArrayTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const rng = createRng(6113);
  const reach = (SIZE / 2) * FLAKE_SHARE;
  const data = new Uint8Array(SIZE * SIZE * 6);
  ctx.lineCap = 'round';

  for (let layer = 0; layer < 6; layer++) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.setTransform(1, 0, 0, 1, SIZE / 2, SIZE / 2);
    if (layer < 3) {
      drawCrystal(ctx, layer, reach, rng);
    } else if (layer < 5) {
      // A clump: broken crystals hanging together at random, thick in the middle, ragged outside.
      for (let i = 0; i < 26; i++) {
        const angle = rng() * Math.PI * 2;
        const off = Math.sqrt(rng()) * reach * (layer === 3 ? 0.6 : 0.52);
        const size = reach * (0.16 + rng() * 0.26);
        const x = Math.cos(angle) * off * (layer === 3 ? 1.1 : 0.8);
        const y = Math.sin(angle) * off * (layer === 3 ? 0.74 : 1.1);
        const lump = ctx.createRadialGradient(x, y, 0, x, y, size);
        lump.addColorStop(0, `rgba(255,255,255,${0.4 + rng() * 0.3})`);
        lump.addColorStop(0.6, 'rgba(255,255,255,0.26)');
        lump.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = lump;
        ctx.fillRect(-SIZE / 2, -SIZE / 2, SIZE, SIZE);
        if (i % 2) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rng() * 6.3);
        drawCrystal(ctx, i % 3, size * 0.9, rng);
        ctx.restore();
      }
    } else {
      // Powder: thin wisps that wind past one another with gaps between them, and single grains. No round cloud.
      for (let i = 0; i < 9; i++) {
        let angle = rng() * Math.PI * 2;
        let x = Math.cos(angle) * reach * 0.55 * rng();
        let y = Math.sin(angle) * reach * 0.42 * rng();
        angle = rng() * Math.PI * 2;
        for (let step = 0; step < 16; step++) {
          const size = 4 + 7 * rng();
          const alpha = 0.17 * Math.sin((Math.PI * (step + 1)) / 17) * Math.max(0, 1 - Math.hypot(x, y) / (0.86 * reach));
          const puff = ctx.createRadialGradient(x, y, 0, x, y, size);
          puff.addColorStop(0, `rgba(255,255,255,${alpha})`);
          puff.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = puff;
          ctx.fillRect(x - size, y - size, 2 * size, 2 * size);
          angle += (rng() - 0.5) * 1.1;
          x += Math.cos(angle) * 4.2;
          y += Math.sin(angle) * 4.2;
        }
      }
      for (let i = 0; i < 70; i++) {
        const angle = rng() * Math.PI * 2;
        const off = reach * 0.94 * rng() ** 0.7;
        ctx.fillStyle = `rgba(255,255,255,${(0.2 + 0.5 * rng()) * (1 - off / reach)})`;
        ctx.beginPath();
        ctx.arc(Math.cos(angle) * off, Math.sin(angle) * off, 0.7 + rng() * 1.1, 0, 6.3);
        ctx.fill();
      }
    }
    const pixels = ctx.getImageData(0, 0, SIZE, SIZE).data;
    for (let i = 0; i < SIZE * SIZE; i++) data[layer * SIZE * SIZE + i] = pixels[i * 4 + 3];
  }
  canvas.width = canvas.height = 0;

  const texture = new THREE.DataArrayTexture(data, SIZE, SIZE, 6);
  texture.format = THREE.RedFormat;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
