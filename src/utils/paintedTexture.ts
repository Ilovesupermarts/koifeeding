import * as THREE from 'three';

/**
 * Turns a finished 2D canvas painting into a texture that owns its pixels, and frees the canvas.
 *
 * Use this instead of `THREE.CanvasTexture`. While the app is in the background the phone may
 * take the GPU away. The browser then restores WebGL and Three.js uploads every texture again,
 * but a 2D canvas lives on the GPU too and comes back blank: whatever was painted on it turns
 * invisible (koi, lily pads) or black (frogs, terrapins, bamboo). Pixels in ordinary memory
 * survive.
 *
 * The canvas is empty afterwards, so read anything else you need from it first.
 */
export function createPaintedTexture(canvas: HTMLCanvasElement): THREE.Texture {
  const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = 0;
  canvas.height = 0;
  const texture = new THREE.Texture(pixels);
  texture.needsUpdate = true;
  return texture;
}
