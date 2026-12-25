import { POND_CONFIG } from '../config/pondConfig';
import { croakEvery } from '../fauna/faunaWorld';
import fountainUrl from './samples/bamboo-fountain.mp3';
import birdsUrl from './samples/garden-birds.mp3';
import bellUrl from './samples/temple-bell.mp3';

/**
 * Web Audio soundscape for the Japanese koi pond: mostly synthesized, plus three small recordings.
 *
 * Recorded (`samples/`, `POND_CONFIG.sound`), fetched after the first tap and kept offline by the
 * service worker; nothing waits for them, and without them the pond simply sounds as synthesized:
 * - The bamboo fountain, day and night (takes over from the synthesized trickle)
 * - A distant temple bell around sunrise and sunset
 * - Small birds on dry days
 *
 * Synthesizes:
 * - Whisper-soft filtered ambient garden water hush
 * - Delicate water-droplet "plips" when tossed pellets strike the surface
 * - Warm muffled surface "gulp / bloop" resonance when a koi eats a pellet
 * - Frogs calling and plopping into the water, bell crickets on dry autumn nights
 */
const THUNDER_NOISE_SECONDS = 12;
const THUNDER_ENVELOPE_POINTS = 512;
const GULP_NOISE_VARIANTS = 4;
/** Seconds before a recording that could not be fetched is asked for again (at the next tap). */
const RECORDING_RETRY_SECONDS = 30;

const RECORDINGS = { fountain: fountainUrl, bell: bellUrl, birds: birdsUrl } as const;
type RecordingName = keyof typeof RECORDINGS;

/** One playing piece of a recording. */
interface PlayingPiece {
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
  /** Audio clock time at which it is over. */
  ends: number;
}

const between = ([from, to]: readonly [number, number]): number =>
  from + Math.random() * (to - from);

/** True while the temple bell rings (`margin`: solar hours of grace on both sides). */
function bellHour(solarHour: number, margin = 0): boolean {
  return POND_CONFIG.sound.bell.hours.some(
    ([from, to]) => solarHour >= from - margin && solarHour < to + margin,
  );
}

/** How much the birds sing at a solar hour (0..1). */
function birdChorus(solarHour: number): number {
  const { chorus } = POND_CONFIG.sound.birds;
  for (let i = 1; i < chorus.length; i++) {
    const [h0, v0] = chorus[i - 1];
    const [h1, v1] = chorus[i];
    if (solarHour >= h0 && solarHour < h1) return v0 + ((solarHour - h0) / (h1 - h0)) * (v1 - v0);
  }
  return 0;
}

export class PondAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private rainMidGain: GainNode | null = null;
  private rainHighGain: GainNode | null = null;
  private rainHighFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  /** Bell crickets (built when the first dry autumn night comes) and how loudly they sing now (0..1). */
  private cricketGain: GainNode | null = null;
  private cricketLevel = 0;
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
  private readonly recordings: Partial<Record<RecordingName, AudioBuffer>> = {};
  private readonly fetching = new Set<RecordingName>();
  private recordingsRetryAt = 0;
  /** The synthesized trickle, until the recorded fountain takes over. */
  private trickleOut: GainNode | null = null;
  private trickleSources: AudioScheduledSourceNode[] = [];
  private fountainGain: GainNode | null = null;
  private night = 0;
  private fountainNight = 0;
  private bell: PlayingPiece | null = null;
  private bellBus: GainNode | null = null;
  private birds: PlayingPiece | null = null;
  private birdsOffset = 0;
  /** Audio clock times of the next bell stroke and the next birds (negative: not their time). */
  private bellAt = -1;
  private birdsAt = -1;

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
    if (this.ambientStarted) this.fetchRecordings();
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
    if (muted) {
      // No bell or birds the very moment the sound comes back.
      this.bellAt = -1;
      this.birdsAt = -1;
    } else if (this.ambientStarted) {
      this.fetchRecordings();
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

  /**
   * How much the night invites the bell crickets to sing: dark, dry, still and autumn (`spring`: 0
   * autumn .. 1 cherry season, when there are none). Call every frame.
   */
  public setNight(night: number, rain: number, wind: number, spring: number): void {
    this.night = night;
    if (this.ctx && this.fountainGain && Math.abs(night - this.fountainNight) > 0.01) {
      this.fountainNight = night;
      this.fountainGain.gain.setTargetAtTime(this.fountainLevel(), this.ctx.currentTime, 1.5);
    }
    const level =
      Math.max(0, (night - 0.45) / 0.55) *
      Math.max(0, 1 - rain * 6) *
      Math.max(0, Math.min(1, (0.75 - wind) / 0.35)) *
      (1 - spring);
    if (level > 0 && !this.cricketGain) this.startCrickets();
    if (!this.ctx || !this.cricketGain || Math.abs(level - this.cricketLevel) < 0.01) return;
    this.cricketLevel = level;
    this.cricketGain.gain.setTargetAtTime(
      level * POND_CONFIG.fauna.cricketVolume,
      this.ctx.currentTime,
      1.5,
    );
  }

  /**
   * The sounds with a time of their own: the temple bell around sunrise and sunset, birds on dry
   * days, never both at once. When their time is over they fade away. Call every frame.
   */
  public updateGarden(solarHour: number, rain: number, wind: number): void {
    if (!this.ctx || !this.ambientStarted || this.ctx.state !== 'running') return;
    const cfg = POND_CONFIG.sound;
    const now = this.ctx.currentTime;
    if (this.bell && now >= this.bell.ends) this.bell = null;
    if (this.birds && now >= this.birds.ends) this.birds = null;

    // As the minutes pass the last stroke may ring out; only a jump in time cuts it short.
    if (this.bell && !bellHour(solarHour, 0.1)) this.fadeAway(this.bell, now);
    if (!bellHour(solarHour)) this.bellAt = -1;
    else if (this.bellAt < 0 && !this.muted) this.bellAt = now + between(cfg.bell.firstAfter);

    const chorus = rain < cfg.birds.rainMax && wind < cfg.birds.windMax ? birdChorus(solarHour) : 0;
    if (chorus <= 0) {
      this.birdsAt = -1;
      if (this.birds) this.fadeAway(this.birds, now);
    } else if (this.birdsAt < 0 && !this.muted) this.birdsAt = now + between(cfg.birds.firstAfter);

    if (this.bell || this.birds) return;
    if (this.bellAt >= 0 && now >= this.bellAt && this.recordings.bell) {
      this.bell = this.ringBell(this.recordings.bell, now);
      this.bellAt = now + between(cfg.bell.every);
      if (this.birdsAt >= 0) {
        this.birdsAt = Math.max(this.birdsAt, this.bell.ends + cfg.pauseAfterBell);
      }
    } else if (this.birdsAt >= 0 && now >= this.birdsAt && this.recordings.birds) {
      this.birds = this.singBirds(this.recordings.birds, now, chorus);
      const pause = cfg.birds.pauseQuiet + (cfg.birds.pauseBusy - cfg.birds.pauseQuiet) * chorus;
      this.birdsAt = this.birds.ends + pause * (0.7 + Math.random() * 0.6);
    }
  }

  /** One stroke of the temple bell, with its echo off the hills. */
  private ringBell(buffer: AudioBuffer, now: number): PlayingPiece {
    const ctx = this.ctx as AudioContext;
    const cfg = POND_CONFIG.sound.bell;
    if (!this.bellBus) {
      this.bellBus = ctx.createGain();
      const delay = ctx.createDelay(1);
      delay.delayTime.value = cfg.echo.delay;
      const tone = ctx.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = cfg.echo.tone;
      tone.Q.value = 0.5;
      const feedback = ctx.createGain();
      feedback.gain.value = cfg.echo.feedback;
      const wet = ctx.createGain();
      wet.gain.value = cfg.echo.wet;
      this.connectWithPan(this.bellBus, ctx.createGain(), cfg.pan);
      this.bellBus.connect(delay);
      delay.connect(tone);
      tone.connect(feedback);
      feedback.connect(delay);
      this.connectWithPan(tone, wet, -cfg.pan);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = cfg.level;
    source.connect(gain);
    gain.connect(this.bellBus);
    source.start(now);
    return { source, gain, ends: now + buffer.duration };
  }

  /** A piece of the bird recording, somewhere in the trees around the pond. */
  private singBirds(buffer: AudioBuffer, now: number, chorus: number): PlayingPiece {
    const ctx = this.ctx as AudioContext;
    const cfg = POND_CONFIG.sound.birds;
    const length = Math.min(between(cfg.piece), buffer.duration);
    const room = buffer.duration - length;
    // Never nearly the same piece twice in a row.
    let offset = Math.random() * room;
    if (Math.abs(offset - this.birdsOffset) < length * 0.6) offset = (offset + room / 2) % room;
    this.birdsOffset = offset;
    const level = cfg.level * (0.6 + 0.4 * chorus) * (0.75 + Math.random() * 0.25);
    const fade = Math.min(cfg.fade, length / 2);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + fade);
    gain.gain.setValueAtTime(level, now + length - fade);
    gain.gain.linearRampToValueAtTime(0, now + length);
    this.connectWithPan(source, gain, (Math.random() * 2 - 1) * cfg.panMax);
    source.start(now, offset, length);
    return { source, gain, ends: now + length };
  }

  /** Lets a playing piece fade out from wherever it is (once). */
  private fadeAway(piece: PlayingPiece, now: number): void {
    const fade = POND_CONFIG.sound.leaveFade;
    if (piece.ends <= now + fade) return;
    piece.ends = now + fade;
    const { gain } = piece.gain;
    const level = gain.value;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(level, now);
    gain.linearRampToValueAtTime(0, now + fade);
    piece.source.stop(now + fade + 0.05);
  }

  /** Fetches the recordings that are still missing, without anything waiting for them. */
  private fetchRecordings(): void {
    const { ctx } = this;
    if (!ctx || performance.now() < this.recordingsRetryAt) return;
    for (const name of Object.keys(RECORDINGS) as RecordingName[]) {
      if (this.recordings[name] || this.fetching.has(name)) continue;
      this.fetching.add(name);
      void fetch(RECORDINGS[name])
        .then((response) => {
          if (!response.ok) throw new Error(`${response.status}`);
          return response.arrayBuffer();
        })
        .then((data) => ctx.decodeAudioData(data))
        .then((buffer) => {
          if (this.ctx !== ctx) return;
          this.recordings[name] = buffer;
          if (name === 'fountain') this.startFountain(buffer);
        })
        .catch(() => {
          this.recordingsRetryAt = performance.now() + RECORDING_RETRY_SECONDS * 1000;
        })
        .finally(() => this.fetching.delete(name));
    }
  }

  private fountainLevel(): number {
    const { level, nightShare } = POND_CONFIG.sound.fountain;
    return level * (1 + (nightShare - 1) * this.night);
  }

  /** The recorded bamboo fountain takes over from the synthesized trickle, on its spot. */
  private startFountain(recording: AudioBuffer): void {
    if (!this.ctx || this.fountainGain) return;
    const { ctx } = this;
    const now = ctx.currentTime;
    const { fadeIn } = POND_CONFIG.sound.fountain;

    const source = ctx.createBufferSource();
    source.buffer = this.seamlessLoop(recording);
    source.loop = true;
    this.fountainNight = this.night;
    this.fountainGain = ctx.createGain();
    this.fountainGain.gain.setValueAtTime(0, now);
    this.fountainGain.gain.setTargetAtTime(this.fountainLevel(), now, fadeIn / 3);
    this.connectWithPan(source, this.fountainGain, 0.56);
    source.start(now, Math.random() * source.buffer.duration);

    this.trickleOut?.gain.setTargetAtTime(0, now, fadeIn / 3);
    for (const trickle of this.trickleSources) trickle.stop(now + fadeIn * 3);
    this.trickleSources = [];
    this.trickleOut = null;
  }

  /**
   * A copy of a steady recording that loops without a seam: its end is laid over its start with
   * equal power (two stretches of water are unrelated noise), and the MP3's padding is cut off.
   */
  private seamlessLoop(recording: AudioBuffer): AudioBuffer {
    const ctx = this.ctx as AudioContext;
    const { sampleRate, numberOfChannels } = recording;
    const trim = Math.floor(sampleRate * 0.06);
    const fade = Math.floor(sampleRate * 2);
    const length = recording.length - trim * 2 - fade;
    const loop = ctx.createBuffer(numberOfChannels, length, sampleRate);
    for (let c = 0; c < numberOfChannels; c++) {
      const from = recording.getChannelData(c).subarray(trim, recording.length - trim);
      const to = loop.getChannelData(c);
      to.set(from.subarray(0, length));
      for (let i = 0; i < fade; i++) {
        const angle = (i / fade) * Math.PI * 0.5;
        to[i] = from[i] * Math.sin(angle) + from[length + i] * Math.cos(angle);
      }
    }
    return loop;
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

  /** A frog or terrapin drops into the pond: a soft, deep "plop" with a little water in it. */
  public playPlop(panX = 0, intensity = 1): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const base = (250 + Math.random() * 60) / Math.max(0.7, intensity);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base * 1.25, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.62, now + 0.045);
    osc.frequency.exponentialRampToValueAtTime(base * 2.1, now + 0.13);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.085 * intensity, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
    this.connectWithPan(osc, gain, panX);
    osc.start(now);
    osc.stop(now + 0.18);

    const variants = this.ensureGulpNoise();
    const spray = this.ctx.createBufferSource();
    spray.buffer = variants[Math.floor(Math.random() * variants.length)];
    const band = this.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 900 + Math.random() * 500;
    band.Q.value = 0.9;
    const sprayGain = this.ctx.createGain();
    sprayGain.gain.setValueAtTime(0.03 * intensity, now);
    sprayGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    spray.connect(band);
    this.connectWithPan(band, sprayGain, panX);
    spray.start(now);
  }

  /** A pond frog calls: a few short rolling croaks. `voice` (0..1) is the frog's own pitch. */
  public playFrogCall(panX: number, voice: number, croaks: number): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const { ctx } = this;
    const now = ctx.currentTime;
    const length = 0.13;
    const every = croakEvery(voice);

    // A buzzing throat, coloured by the mouth and the swollen vocal sacs.
    const throat = ctx.createOscillator();
    throat.type = 'sawtooth';
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0, now);
    for (let i = 0; i < croaks; i++) {
      const at = now + i * every;
      const swell = 0.7 + 0.3 * Math.sin(((i + 0.7) / croaks) * Math.PI);
      throat.frequency.setValueAtTime(74 + voice * 26, at);
      throat.frequency.linearRampToValueAtTime(92 + voice * 32, at + length * 0.6);
      envelope.gain.setValueAtTime(0, at);
      envelope.gain.linearRampToValueAtTime(swell, at + 0.02);
      envelope.gain.linearRampToValueAtTime(swell * 0.7, at + length * 0.7);
      envelope.gain.linearRampToValueAtTime(0, at + length);
    }
    throat.connect(envelope);
    const out = ctx.createGain();
    out.gain.value = 0.05;
    for (const [frequency, q, level] of [
      [640 + voice * 160, 5, 1],
      [1450 + voice * 350, 7, 0.55],
    ]) {
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = frequency;
      band.Q.value = q;
      const share = ctx.createGain();
      share.gain.value = level;
      envelope.connect(band);
      band.connect(share);
      share.connect(out);
    }
    const soft = ctx.createBiquadFilter();
    soft.type = 'lowpass';
    soft.frequency.value = 2600;
    out.connect(soft);
    this.connectWithPan(soft, ctx.createGain(), panX);
    throat.start(now);
    throat.stop(now + croaks * every + 0.1);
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

  /**
   * Suzumushi: clear ringing trills, one insect near, one further off. Each is a short loop of a
   * high pure tone whose loudness shivers, with irregular rests, so it never beats time.
   */
  private startCrickets(): void {
    if (!this.ctx || !this.masterGain || !this.ambientStarted) return;
    const { ctx } = this;
    this.cricketGain = ctx.createGain();
    this.cricketGain.gain.value = 0;
    this.cricketGain.connect(this.masterGain);
    this.cricketLevel = 0;
    for (const [pitch, shiver, seconds, level, pan] of [
      [4050, 26, 11, 1, -0.62],
      [3780, 23, 13.7, 0.5, 0.35],
    ]) {
      const { sampleRate } = ctx;
      const buffer = ctx.createBuffer(1, Math.floor(sampleRate * seconds), sampleRate);
      const data = buffer.getChannelData(0);
      let at = 0.4;
      while (at < seconds - 2) {
        const length = 0.9 + Math.random() * 0.8;
        const from = Math.floor(at * sampleRate);
        const count = Math.min(Math.floor(length * sampleRate), data.length - from);
        for (let i = 0; i < count; i++) {
          const t = i / sampleRate;
          const s = i / count;
          const swell = Math.sin(Math.PI * Math.min(1, s * 1.35)) ** 0.8 * (1 - s * 0.35);
          const beat = 0.42 + 0.58 * Math.max(0, Math.sin(t * shiver * Math.PI * 2)) ** 2;
          const ring = Math.sin(t * pitch * Math.PI * 2) + 0.18 * Math.sin(t * pitch * 2.01 * Math.PI * 2);
          data[from + i] = ring * Math.max(0, swell) * beat;
        }
        at += length + (Math.random() < 0.3 ? 1.6 + Math.random() * 1.8 : 0.35 + Math.random() * 0.5);
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = level;
      src.connect(gain);
      const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
      if (panner) {
        panner.pan.value = pan;
        gain.connect(panner);
        panner.connect(this.cricketGain);
      } else gain.connect(this.cricketGain);
      src.start(0, Math.random() * seconds);
    }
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

    this.trickleOut = this.ctx.createGain();
    trickleBand.connect(trickleGain);
    trickleGain.connect(this.trickleOut);
    trickleHigh.connect(sparkleGain);
    sparkleGain.connect(this.trickleOut);
    this.connectWithPan(this.trickleOut, this.ctx.createGain(), 0.56);
    trickleSrc.start(0, 1.3);
    this.trickleSources = [trickleSrc, lfo, lfoAmp];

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
