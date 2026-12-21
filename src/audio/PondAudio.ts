import { POND_CONFIG } from '../config/pondConfig';

/**
 * Pure procedural Web Audio API soundscape for the Japanese koi pond.
 * Requires zero external MP3/WAV assets so the PWA works 100% offline.
 *
 * Synthesizes:
 * - Whisper-soft filtered ambient garden water hush
 * - Delicate water-droplet "plips" when tossed pellets strike the surface
 * - Warm muffled surface "gulp / bloop" resonance when a koi eats a pellet
 */
const THUNDER_NOISE_SECONDS = 12;
const THUNDER_ENVELOPE_POINTS = 512;
const GULP_NOISE_VARIANTS = 4;

export class PondAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private rainMidGain: GainNode | null = null;
  private rainHighGain: GainNode | null = null;
  private rainHighFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private rainStrength = 0;
  private windStrength = 0.16;
  private ambientStarted = false;
  private muted = false;
  private readonly thunderTimers: number[] = [];
  private backgrounded = false;
  /** Long brown-noise bed shared by every thunder roll (each roll reads a random stretch of it). */
  private thunderNoise: AudioBuffer | null = null;
  /** A few pre-built decaying noise bursts for koi gulps (picked at random). */
  private gulpNoise: AudioBuffer[] = [];
  private readonly thunderEnvelope = new Float32Array(THUNDER_ENVELOPE_POINTS);

  public get isMuted(): boolean {
    return this.muted;
  }

  /**
   * Unlocks or creates the Web Audio context. Must be called inside a user gesture
   * (pointerdown/click) to comply with iOS Safari & mobile Chrome autoplay policies.
   */
  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.75;
      this.masterGain.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended' && !this.backgrounded) {
      void this.ctx.resume();
    }

    if (!this.ambientStarted && !this.muted) {
      this.startAmbientWater();
    }
    this.scheduleNoisePrebuild();
  }

  /**
   * Suspends the whole soundscape while the app is hidden (switched away, screen locked) and
   * resumes it on return. Android Chrome otherwise keeps Web Audio playing in the background.
   */
  public setBackgrounded(hidden: boolean): void {
    this.backgrounded = hidden;
    if (!this.ctx) return;
    if (hidden) {
      this.cancelPendingThunder();
      if (this.ctx.state === 'running') void this.ctx.suspend().catch(() => undefined);
    } else if (this.ctx.state === 'suspended') {
      // May be refused without a user gesture (iOS); the next tap's unlock() resumes it.
      void this.ctx.resume().catch(() => undefined);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.75, now, 0.08);
    }
    if (!muted && this.ctx && !this.ambientStarted) {
      this.startAmbientWater();
    }
  }

  public toggleMute(): boolean {
    this.unlock();
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** Smoothly adjusts procedural rainfall & garden breeze soundscape layers. */
  public setWeather(
    rainStrength: number,
    windStrength: number,
    timeConstant: number = POND_CONFIG.weather.transition.audioTimeConstantSec,
  ): void {
    this.rainStrength = Math.max(0, Math.min(1, rainStrength));
    this.windStrength = Math.max(0, Math.min(1, windStrength));
    if (!this.ctx || !this.ambientStarted) return;

    const now = this.ctx.currentTime;
    const tc = Math.max(0.05, timeConstant);
    const r = this.rainStrength;
    const w = Math.max(0, this.windStrength - 0.22);

    if (this.rainMidGain) {
      this.rainMidGain.gain.setTargetAtTime(r * 0.22, now, tc);
    }
    if (this.rainHighGain) {
      this.rainHighGain.gain.setTargetAtTime(Math.pow(r, 0.85) * 0.095, now, tc);
    }
    if (this.rainHighFilter) {
      this.rainHighFilter.frequency.setTargetAtTime(2400 + r * 1800, now, tc * 1.1);
    }
    if (this.windGain) {
      this.windGain.gain.setTargetAtTime(w * 0.14, now, tc * 1.15);
    }
    if (this.windFilter) {
      this.windFilter.frequency.setTargetAtTime(260 + w * 420, now, tc * 1.15);
    }
  }

  /** Cancels any queued delayed thunder rumbles when switching away from a thunderstorm. */
  public cancelPendingThunder(): void {
    for (const id of this.thunderTimers) {
      window.clearTimeout(id);
    }
    this.thunderTimers.length = 0;
  }

  /** Schedules a soft, meditative distant low-frequency thunder roll after a storm flash. */
  public playThunder(intensity = 0.8, delaySeconds = 1.2): void {
    const id = window.setTimeout(() => {
      const idx = this.thunderTimers.indexOf(id);
      if (idx >= 0) this.thunderTimers.splice(idx, 1);
      this.triggerThunderNow(intensity);
    }, Math.max(0, delaySeconds * 1000));
    this.thunderTimers.push(id);
  }

  private triggerThunderNow(intensity: number): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const duration = 3.2 + Math.random() * 1.4;
    const noise = this.ensureThunderNoise();

    // Organic brown-ish rumbling noise (a random stretch of the shared bed) shaped by the soft
    // dual-peak atmospheric roll envelope times the swell/decay gain, as one smooth gain curve
    // (no per-sample work on the main thread per roll).
    const peak = Math.max(0.001, 0.24 * Math.min(1.1, intensity));
    const attack = 0.28;
    const curve = this.thunderEnvelope;
    const last = curve.length - 1;
    for (let i = 0; i <= last; i++) {
      const t = i / last;
      const sec = t * duration;
      const env =
        Math.pow(Math.sin(Math.min(1, t * 2.8) * Math.PI * 0.5), 1.4) *
        Math.exp(-t * 2.4) *
        (0.72 + 0.28 * Math.sin(t * 15.0 + 0.8));
      const swell =
        sec < attack
          ? 0.0001 + (peak - 0.0001) * (sec / attack)
          : peak * Math.pow(0.0001 / peak, (sec - attack) / (duration - attack));
      curve[i] = env * swell;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = noise;
    const offset = Math.random() * Math.max(0, noise.duration - duration - 0.1);

    const lowpass = this.ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.setValueAtTime(145 + intensity * 65, now);
    lowpass.frequency.exponentialRampToValueAtTime(62, now + duration);

    const gain = this.ctx.createGain();
    // The curve starts at 0 (silent attack), so no setValueAtTime is needed (and some engines
    // reject other automation events overlapping a value curve).
    gain.gain.setValueCurveAtTime(curve, now, duration);

    this.connectWithPan(src, gain, (Math.random() - 0.5) * 0.7);
    src.disconnect();
    src.connect(lowpass);
    lowpass.connect(gain);
    src.start(now, offset, duration + 0.05);
  }

  /** Builds the shared noise buffers during idle time after the first tap (not mid-animation). */
  private scheduleNoisePrebuild(): void {
    if (!this.ctx || (this.thunderNoise && this.gulpNoise.length > 0)) return;
    const build = () => {
      this.ensureGulpNoise();
      this.ensureThunderNoise();
    };
    const idle = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (idle) idle(build, { timeout: 4000 });
    else window.setTimeout(build, 1500);
  }

  private ensureThunderNoise(): AudioBuffer {
    if (this.thunderNoise) return this.thunderNoise;
    const ctx = this.ctx as AudioContext;
    const length = Math.floor(ctx.sampleRate * THUNDER_NOISE_SECONDS);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let acc = 0;
    for (let i = 0; i < length; i++) {
      acc = acc * 0.985 + (Math.random() * 2 - 1) * 0.18;
      data[i] = acc;
    }
    this.thunderNoise = buffer;
    return buffer;
  }

  private ensureGulpNoise(): AudioBuffer[] {
    if (this.gulpNoise.length > 0) return this.gulpNoise;
    const ctx = this.ctx as AudioContext;
    const noiseLen = Math.floor(ctx.sampleRate * 0.14);
    for (let v = 0; v < GULP_NOISE_VARIANTS; v++) {
      const buffer = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (noiseLen * 0.35));
      }
      this.gulpNoise.push(buffer);
    }
    return this.gulpNoise;
  }

  /** Soft water droplet "plip" when a pellet hits the pond surface. */
  public playPelletSplash(panX = 0, intensity = 1): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const clamped = Math.max(0.45, Math.min(intensity, 1.55));

    // Upward resonant chirp simulates the air cavity collapse of a tiny water drop.
    // Faster impacts create a slightly deeper, fuller air cavity; tiny skips sound crisp and high.
    const startFreq = (480 + Math.random() * 240) / (0.85 + clamped * 0.18);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(startFreq * (2.05 + clamped * 0.12), now + 0.058);

    const peakGain = 0.068 * clamped;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08 + clamped * 0.015);

    this.connectWithPan(osc, gain, panX);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  /** Warm, resonant muffled water "bloop / gulp" when a koi eats at the surface. */
  public playKoiGulp(panX = 0, intensity = 1): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;

    // 1. Low-mid water cavity gulp tone.
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const baseFreq = (175 + Math.random() * 55) / Math.max(0.85, Math.min(intensity, 1.25));

    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq * 0.78, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.95, now + 0.095);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.15, now + 0.16);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.14 * Math.min(intensity, 1.2), now + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);

    this.connectWithPan(osc, gain, panX);
    osc.start(now);
    osc.stop(now + 0.2);

    // 2. Subtle soft splash burst (bandpass-filtered short noise, one of a few pre-built bursts).
    const variants = this.ensureGulpNoise();
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = variants[Math.floor(Math.random() * variants.length)];

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(620 + Math.random() * 260, now);
    filter.Q.value = 1.6;

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.setValueAtTime(0.045 * Math.min(intensity, 1.2), now);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

    noiseSrc.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(this.masterGain);
    noiseSrc.start(now);
  }

  public dispose(): void {
    for (const id of this.thunderTimers) {
      window.clearTimeout(id);
    }
    this.thunderTimers.length = 0;
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.thunderNoise = null;
    this.gulpNoise = [];
  }

  /** Very gentle looping pink-noise garden water hush, fountain trickle, rain & breeze layers. */
  private startAmbientWater(): void {
    if (!this.ctx || !this.masterGain || this.ambientStarted) return;
    this.ambientStarted = true;

    const sampleRate = this.ctx.sampleRate;
    const duration = 4;
    const length = sampleRate * duration;
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const out = buffer.getChannelData(0);

    // Paul Kellet pink-noise filter approximation.
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      out[i] = (b0 + b1 + b2 + white * 0.1848) * 0.08;
    }

    // Crossfade loop seam smoothly.
    const fade = Math.floor(sampleRate * 0.25);
    for (let i = 0; i < fade; i++) {
      const t = i / fade;
      out[i] = out[i] * t + out[length - fade + i] * (1 - t);
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const lowpass = this.ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 390;

    const ambientGain = this.ctx.createGain();
    ambientGain.gain.value = 0.08;

    src.connect(lowpass);
    lowpass.connect(ambientGain);
    ambientGain.connect(this.masterGain);
    src.start();

    // Subtle spatialized bamboo fountain water trickle (top-right corner, soft modulated babble).
    const trickleSrc = this.ctx.createBufferSource();
    trickleSrc.buffer = buffer;
    trickleSrc.loop = true;

    const trickleBand = this.ctx.createBiquadFilter();
    trickleBand.type = 'bandpass';
    trickleBand.frequency.value = 1180;
    trickleBand.Q.value = 1.35;

    const trickleHigh = this.ctx.createBiquadFilter();
    trickleHigh.type = 'bandpass';
    trickleHigh.frequency.value = 2650;
    trickleHigh.Q.value = 2.1;

    const trickleGain = this.ctx.createGain();
    trickleGain.gain.value = 0.042;

    // Gentle organic flow modulation so the pouring water breathes like a real garden spout.
    const lfo = this.ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.42;
    const lfoFreqGain = this.ctx.createGain();
    lfoFreqGain.gain.value = 190;
    lfo.connect(lfoFreqGain);
    lfoFreqGain.connect(trickleBand.frequency);
    lfo.start();

    const lfoAmp = this.ctx.createOscillator();
    lfoAmp.type = 'sine';
    lfoAmp.frequency.value = 1.15;
    const lfoAmpGain = this.ctx.createGain();
    lfoAmpGain.gain.value = 0.009;
    lfoAmp.connect(lfoAmpGain);
    lfoAmpGain.connect(trickleGain.gain);
    lfoAmp.start();

    trickleSrc.connect(trickleBand);
    trickleSrc.connect(trickleHigh);

    const sparkleGain = this.ctx.createGain();
    sparkleGain.gain.value = 0.018;

    this.connectWithPan(trickleBand, trickleGain, 0.56);
    this.connectWithPan(trickleHigh, sparkleGain, 0.56);
    trickleSrc.start(0, 1.3);

    // Rain-on-pond procedural bed (warm mid-band rain patter + crisp droplet surface shimmer).
    const rainSrc = this.ctx.createBufferSource();
    rainSrc.buffer = buffer;
    rainSrc.loop = true;

    const rainMidBand = this.ctx.createBiquadFilter();
    rainMidBand.type = 'bandpass';
    rainMidBand.frequency.value = 920;
    rainMidBand.Q.value = 0.72;

    const rainHighBand = this.ctx.createBiquadFilter();
    rainHighBand.type = 'highpass';
    rainHighBand.frequency.value = 2600;
    this.rainHighFilter = rainHighBand;

    this.rainMidGain = this.ctx.createGain();
    this.rainMidGain.gain.value = 0;
    this.rainHighGain = this.ctx.createGain();
    this.rainHighGain.gain.value = 0;

    rainSrc.connect(rainMidBand);
    rainSrc.connect(rainHighBand);
    rainMidBand.connect(this.rainMidGain);
    rainHighBand.connect(this.rainHighGain);
    this.rainMidGain.connect(this.masterGain);
    this.rainHighGain.connect(this.masterGain);
    rainSrc.start(0, 0.7);

    // Garden wind hush through overhanging maple & bamboo foliage.
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = buffer;
    windSrc.loop = true;

    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 360;
    windFilter.Q.value = 1.4;
    this.windFilter = windFilter;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0;

    const windLfo = this.ctx.createOscillator();
    windLfo.type = 'sine';
    windLfo.frequency.value = 0.16;
    const windLfoGain = this.ctx.createGain();
    windLfoGain.gain.value = 110;
    windLfo.connect(windLfoGain);
    windLfoGain.connect(windFilter.frequency);
    windLfo.start();

    windSrc.connect(windFilter);
    windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSrc.start(0, 2.1);

    // Apply any weather state set before audio unlocked.
    this.setWeather(this.rainStrength, this.windStrength);
  }

  private connectWithPan(source: AudioNode, gain: GainNode, panX: number): void {
    if (!this.ctx || !this.masterGain) return;
    source.connect(gain);
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.85, Math.min(0.85, panX));
      gain.connect(panner);
      panner.connect(this.masterGain);
    } else {
      gain.connect(this.masterGain);
    }
  }
}
