/**
 * Pure procedural Web Audio API soundscape for the Japanese koi pond.
 * Requires zero external MP3/WAV assets so the PWA works 100% offline.
 *
 * Synthesizes:
 * - Whisper-soft filtered ambient garden water hush
 * - Delicate water-droplet "plips" when tossed pellets strike the surface
 * - Warm muffled surface "gulp / bloop" resonance when a koi eats a pellet
 */
export class PondAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambientStarted = false;
  private muted = false;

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

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    if (!this.ambientStarted && !this.muted) {
      this.startAmbientWater();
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

    // 2. Subtle soft splash burst (bandpass-filtered short noise).
    const noiseLen = Math.floor(this.ctx.sampleRate * 0.14);
    const buffer = this.ctx.createBuffer(1, noiseLen, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (noiseLen * 0.35));
    }

    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = buffer;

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
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }

  /** Very gentle looping pink-noise garden water hush (barely audible, deeply calming). */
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
