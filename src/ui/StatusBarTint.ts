import type * as THREE from 'three';
import { POND_CONFIG } from '../config/pondConfig';

/**
 * Blends the phone's status bar into the pond: keeps `<meta name="theme-color">` equal to the
 * water colour drawn along the top edge of the screen, through every time of day and weather.
 *
 * The installed app runs `standalone` because in `fullscreen` Chrome leaves the camera-cutout
 * strip as a black bar the page can neither draw into nor colour (see `vite.config.ts`).
 *
 * The top pixel rows are copied into a pixel-pack buffer right after a frame is drawn and read
 * back a few frames later, once the GPU has passed a fence, so rendering never waits for it.
 */
export class StatusBarTint {
  private readonly gl: WebGL2RenderingContext;
  private readonly meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  private readonly histogram = new Uint32Array(3 * 256);
  private readonly color: [number, number, number] = [0, 0, 0];
  private readonly applied: [number, number, number] = [-255, -255, -255];
  private hasColor = false;
  private buffer: WebGLBuffer | null;
  private pixels = new Uint8Array(0);
  private pixelBytes = 0;
  private fence: WebGLSync | null = null;
  private lastSampleTime = -Infinity;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.buffer = this.gl.createBuffer();
  }

  /** Call right after a frame is drawn to the canvas (its pixels are gone once the frame ends). */
  public update(elapsedTime: number): void {
    if (!this.meta || !this.buffer) return;
    if (this.fence) {
      this.collectSample(this.fence);
    } else if (elapsedTime - this.lastSampleTime >= POND_CONFIG.statusBar.sampleIntervalSec) {
      this.lastSampleTime = elapsedTime;
      this.requestSample();
    }
  }

  public dispose(): void {
    if (this.fence) this.gl.deleteSync(this.fence);
    this.gl.deleteBuffer(this.buffer);
    this.fence = null;
    this.buffer = null;
  }

  private requestSample(): void {
    const { gl } = this;
    const width = gl.drawingBufferWidth;
    const rows = Math.min(POND_CONFIG.statusBar.sampleRows, gl.drawingBufferHeight);
    const bytes = width * rows * 4;

    // The composer restores the previous render target after drawing to the canvas.
    this.renderer.setRenderTarget(null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    if (bytes !== this.pixelBytes) {
      this.pixelBytes = bytes;
      this.pixels = new Uint8Array(bytes);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
    }
    gl.readPixels(0, gl.drawingBufferHeight - rows, width, rows, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  }

  private collectSample(fence: WebGLSync): void {
    const { gl } = this;
    const status = gl.clientWaitSync(fence, 0, 0);
    if (status === gl.TIMEOUT_EXPIRED) return;
    gl.deleteSync(fence);
    this.fence = null;
    if (status === gl.WAIT_FAILED) return;

    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pixels);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.blendToward();
  }

  /** Moves toward the median edge colour (koi, leaves and glints passing by barely shift it). */
  private blendToward(): void {
    const { pixels, histogram, color, applied } = this;
    const { blend, minChange } = POND_CONFIG.statusBar;
    histogram.fill(0);
    for (let i = 0; i < pixels.length; i += 4) {
      histogram[pixels[i]]++;
      histogram[256 + pixels[i + 1]]++;
      histogram[512 + pixels[i + 2]]++;
    }
    const half = pixels.length / 8;
    let change = 0;
    for (let c = 0; c < 3; c++) {
      let level = 0;
      for (let seen = histogram[c * 256]; seen < half && level < 255; ) {
        level++;
        seen += histogram[c * 256 + level];
      }
      color[c] = this.hasColor ? color[c] + (level - color[c]) * blend : level;
      change = Math.max(change, Math.abs(color[c] - applied[c]));
    }
    this.hasColor = true;
    if (change < minChange) return;
    for (let c = 0; c < 3; c++) applied[c] = color[c];
    const hex = color.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    this.meta?.setAttribute('content', `#${hex}`);
  }
}
