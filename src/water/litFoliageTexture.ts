import * as THREE from 'three';
import { paintGinkgoLeafCanvas, paintMomijiLeafCanvas } from '../foliage/leafTexture';
import { createRng } from '../pond/rockGeometry';
import { createPaintedTexture } from '../utils/paintedTexture';

const SIZE = 512;

/** One layer of the trees, back to front: leaves, their size (share of the tile) and brightness. */
const LAYERS = [
  { leaves: 150, size: [0.085, 0.12], shade: 0.66 },
  { leaves: 120, size: [0.09, 0.13], shade: 0.42 },
  { leaves: 85, size: [0.095, 0.14], shade: 0 },
] as const;

/**
 * The trees round the pond on the night of the illumination, as the water mirrors them: lit-up
 * maple and ginkgo leaves in sprays against a black sky. It holds light, not surfaces: black means
 * nothing is mirrored there. Tiles without a seam (`RepeatWrapping`).
 */
export function createLitFoliageTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, SIZE, SIZE);

  // Crimson leads, with vermilion and gold among it, as on a hillside of maples.
  const kinds = [
    paintMomijiLeafCanvas({ centre: '#ff8f3c', mid: '#ee3c1c', tip: '#b01a10' }, 0),
    paintMomijiLeafCanvas({ centre: '#ee5426', mid: '#c62414', tip: '#7c100a' }, 1),
    paintMomijiLeafCanvas({ centre: '#ffc766', mid: '#f27a26', tip: '#c23a16' }, 2),
    paintGinkgoLeafCanvas({ light: '#ffc958', deep: '#c98526' }, 0),
  ];
  const rng = createRng(2417);
  const between = (a: number, b: number): number => a + (b - a) * rng();

  // Sprays: leaves gather round points strung along a few twigs, and the sky shows between them.
  const sprays = Array.from({ length: 13 }, () => ({
    x: rng() * SIZE,
    y: rng() * SIZE,
    turn: rng() * Math.PI,
    // Trees keep to their own colour: mostly red ones, here and there a golden one.
    kind: [0, 0, 1, 2, 2, 3, 3][Math.floor(rng() * 7)],
  }));

  for (const layer of LAYERS) {
    for (let i = 0; i < layer.leaves; i++) {
      const spray = sprays[i % sprays.length];
      const along = between(-1, 1) * SIZE * 0.17;
      const beside = between(-1, 1) * between(0, 1) * SIZE * 0.09;
      const x = spray.x + Math.cos(spray.turn) * along - Math.sin(spray.turn) * beside;
      const y = spray.y + Math.sin(spray.turn) * along + Math.cos(spray.turn) * beside;
      const side = SIZE * between(layer.size[0], layer.size[1]);
      const kind = rng() < 0.75 || spray.kind === 3 ? spray.kind : Math.floor(rng() * 3);
      const turn = rng() * Math.PI * 2;
      const squash = between(0.6, 1);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const px = (((x % SIZE) + SIZE) % SIZE) + ox * SIZE;
          const py = (((y % SIZE) + SIZE) % SIZE) + oy * SIZE;
          if (px < -side || px > SIZE + side || py < -side || py > SIZE + side) continue;
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(turn);
          ctx.scale(1, squash);
          ctx.drawImage(kinds[kind], -side / 2, -side / 2, side, side);
          ctx.restore();
        }
      }
    }
    // Leaves further back stand in the shade of those in front.
    ctx.fillStyle = `rgba(0, 0, 0, ${layer.shade})`;
    ctx.fillRect(0, 0, SIZE, SIZE);
  }

  const tex = createPaintedTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}
