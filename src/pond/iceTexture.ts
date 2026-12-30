import * as THREE from 'three';
import { createPaintedTexture } from '../utils/paintedTexture';
import { createRng } from './rockGeometry';

const SIZE = 512;

/**
 * What is frozen into thin ice, painted so that it repeats without a seam: red the frost (ferns of
 * crystals over a mottled ground), green hairline cracks, blue trapped air bubbles.
 */
export function createIceTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const rng = createRng(4417);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';

  // Everything is drawn nine times, once per neighbouring tile that could reach into this one.
  const tiled = (x: number, y: number, reach: number, draw: () => void): void => {
    for (const dx of [-SIZE, 0, SIZE]) {
      for (const dy of [-SIZE, 0, SIZE]) {
        const [px, py] = [x + dx, y + dy];
        if (px + reach < 0 || py + reach < 0 || px - reach > SIZE || py - reach > SIZE) continue;
        ctx.save();
        ctx.translate(px, py);
        draw();
        ctx.restore();
      }
    }
  };

  // Mottled ground: thicker and thinner places.
  for (let i = 0; i < 90; i++) {
    const r = 26 + rng() * 60;
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    glow.addColorStop(0, `rgba(255,0,0,${0.05 + rng() * 0.07})`);
    glow.addColorStop(1, 'rgba(255,0,0,0)');
    tiled(rng() * SIZE, rng() * SIZE, r, () => {
      ctx.fillStyle = glow;
      ctx.fillRect(-r, -r, 2 * r, 2 * r);
    });
  }

  // Frost ferns: a bent spine with barbs on both sides, growing shorter towards its tip.
  for (let i = 0; i < 80; i++) {
    const length = 30 + rng() * 80;
    const lean = rng() * Math.PI * 2;
    const bend = (rng() - 0.5) * 1.1;
    const strength = 0.16 + rng() * 0.3;
    const barbs: Array<[number, number, number, number, number]> = [];
    let x = 0;
    let y = 0;
    const steps = Math.round(length / 3.4);
    for (let s = 0; s < steps; s++) {
      const angle = lean + (bend * s) / steps;
      const nx = x + Math.cos(angle) * 3.4;
      const ny = y + Math.sin(angle) * 3.4;
      barbs.push([x, y, nx, ny, 1.5 - s / steps]);
      const reach = length * 0.32 * (1 - s / steps) * (0.5 + 0.5 * rng());
      // Its tip is a single needle.
      for (const side of reach > 5 ? [-1, 1] : []) {
        const barb = angle + side * (0.85 + rng() * 0.25);
        barbs.push([nx, ny, nx + Math.cos(barb) * reach, ny + Math.sin(barb) * reach, 0.9]);
      }
      x = nx;
      y = ny;
    }
    tiled(rng() * SIZE, rng() * SIZE, length * 1.4, () => {
      ctx.strokeStyle = `rgba(255,0,0,${strength})`;
      for (const [ax, ay, bx, by, width] of barbs) {
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
    });
  }

  // Cracks run straight, kink, and fork at an acute angle.
  const crack = (x: number, y: number, angle: number, length: number, width: number, depth: number): void => {
    const path: Array<[number, number]> = [[0, 0]];
    const forks: Array<[number, number, number]> = [];
    let [px, py, way] = [0, 0, angle];
    let left = length;
    while (left > 0) {
      const step = 10 + rng() * 26;
      way += (rng() - 0.5) * 0.9;
      px += Math.cos(way) * step;
      py += Math.sin(way) * step;
      left -= step;
      path.push([px, py]);
      if (depth < 2 && rng() < 0.3) forks.push([px, py, way + (rng() < 0.5 ? -1 : 1) * (0.5 + rng() * 0.5)]);
    }
    tiled(x, y, length * 1.2, () => {
      for (const [spread, alpha] of [[4.5, 0.12], [1, 0.62]] as const) {
        ctx.strokeStyle = `rgba(0,255,0,${alpha * (depth ? 0.7 : 1)})`;
        ctx.lineWidth = width * spread;
        ctx.beginPath();
        path.forEach(([ax, ay], i) => (i ? ctx.lineTo(ax, ay) : ctx.moveTo(ax, ay)));
        ctx.stroke();
      }
    });
    for (const [fx, fy, turn] of forks) crack(x + fx, y + fy, turn, length * (0.25 + rng() * 0.3), width * 0.8, depth + 1);
  };
  for (let i = 0; i < 6; i++) crack(rng() * SIZE, rng() * SIZE, rng() * Math.PI * 2, 130 + rng() * 170, 1.3, 0);

  // Bubbles that rose and froze under the ice, in loose strings: pale discs with a bright rim.
  for (let i = 0; i < 30; i++) {
    let x = rng() * SIZE;
    let y = rng() * SIZE;
    const count = 3 + Math.floor(rng() * 9);
    for (let n = 0; n < count; n++) {
      const r = 1.3 + rng() * rng() * 5.5;
      x += (rng() - 0.5) * 34;
      y += (rng() - 0.5) * 34;
      tiled((x + SIZE) % SIZE, (y + SIZE) % SIZE, r + 2, () => {
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,255,0.28)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,255,0.6)';
        ctx.lineWidth = 0.9;
        ctx.stroke();
      });
    }
  }

  const texture = createPaintedTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  return texture;
}
