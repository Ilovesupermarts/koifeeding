import { POND_CONFIG } from '../config/pondConfig';
import { croakEvery } from '../fauna/faunaWorld';
import type { PaneSounds } from '../glass/paneSounds';
import { hourCurve } from '../utils/hourCurve';

/**
 * Web Audio sound stage for the Japanese koi pond: three acoustic depth buses (close tactile water,
 * mid-field pond & weather, far-field garden with mist low-pass), adaptive synthesis fallback, and
 * automatic drop-in MP3 recordings (`src/audio/samples/*.mp3`, precached offline by Workbox).
 *
 * Recordings are fetched after the first tap; nothing waits for them, and without any recording the
 * pond remains acoustically complete via synthesis:
 * - Fountain & water: `bamboo-fountain.mp3`, `fountain-trickle.mp3`, `water-lap.mp3`, `water-drop.mp3`, `water-plop.mp3`
 * - Weather & canopy: `rain-drizzle.mp3`, `rain-leaves.mp3`, `rain-heavy.mp3`, `wind-trees.mp3`, `leaf-rustle.mp3`, `thunder-rolls.mp3`
 * - Garden wildlife & bell: `temple-bell.mp3`, `garden-birds.mp3`, `birds-dawn.mp3`, `birds-morning.mp3`,
 *   `birds-day.mp3`, `birds-spring.mp3`, `crickets-night.mp3`, `frog-call.mp3`
 */
const THUNDER_NOISE_SECONDS = 12;
const THUNDER_ENVELOPE_POINTS = 512;
const GULP_NOISE_VARIANTS = 4;
/** Seconds before a recording that could not be fetched is asked for again (at the next tap). */
const RECORDING_RETRY_SECONDS = 30;

/**
 * Vite scans `src/audio/samples/*.mp3` at build time and bundles only the MP3s that actually exist
 * on disk (zero 404s for optional drop-in slots, automatic Workbox precaching as files are added).
 */
const BUNDLED_SAMPLES = import.meta.glob<string>('./samples/*.mp3', {
  eager: true,
  import: 'default',
});

const SAMPLE_FILES = {
  fountain: './samples/bamboo-fountain.mp3',
  fountainTrickle: './samples/fountain-trickle.mp3',
  bell: './samples/temple-bell.mp3',
  birds: './samples/garden-birds.mp3',
  birdsDawn: './samples/birds-dawn.mp3',
  birdsMorning: './samples/birds-morning.mp3',
  birdsDay: './samples/birds-day.mp3',
  birdsSpring: './samples/birds-spring.mp3',
  cricketsNight: './samples/crickets-night.mp3',
  frogCall: './samples/frog-call.mp3',
  rainDrizzle: './samples/rain-drizzle.mp3',
  rainLeaves: './samples/rain-leaves.mp3',
  rainHeavy: './samples/rain-heavy.mp3',
  windTrees: './samples/wind-trees.mp3',
  leafRustle: './samples/leaf-rustle.mp3',
  thunderRolls: './samples/thunder-rolls.mp3',
  waterLap: './samples/water-lap.mp3',
  waterDrop: './samples/water-drop.mp3',
  waterPlop: './samples/water-plop.mp3',
} as const;

type RecordingName = keyof typeof SAMPLE_FILES;

const RECORDING_ORDER: readonly RecordingName[] = [
  'fountain',
  'fountainTrickle',
  'waterLap',
  'bell',
  'birds',
  'birdsDawn',
  'birdsMorning',
  'birdsDay',
  'birdsSpring',
  'cricketsNight',
  'frogCall',
  'rainDrizzle',
  'rainLeaves',
  'rainHeavy',
  'windTrees',
  'leafRustle',
  'thunderRolls',
  'waterDrop',
  'waterPlop',
];

/** Fingers sliding over the window: runs on silently between two strokes, for a while. */
interface RubVoice {
  readonly sources: readonly AudioScheduledSourceNode[];
  readonly rush: BiquadFilterNode;
  readonly rushGain: GainNode;
  readonly tone: OscillatorNode;
  readonly toneBand: BiquadFilterNode;
  readonly toneGain: GainNode;
  readonly pan: StereoPannerNode | null;
  usedAt: number;
}

/** One playing piece of a recording. */
interface PlayingPiece {
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
  /** Audio clock time at which it is over. */
  ends: number;
}

const between = ([from, to]: readonly [number, number]): number =>
  from + Math.random() * (to - from);

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp01((x - edge0) / Math.max(0.0001, edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/** True while the temple bell rings (`margin`: solar hours of grace on both sides). */
function bellHour(solarHour: number, margin = 0): boolean {
  return POND_CONFIG.sound.bell.hours.some(
    ([from, to]) => solarHour >= from - margin && solarHour < to + margin,
  );
}

/** Three-tier rain blend matching visual tiers: drizzle (0.28), rain (0.62), heavy (0.86), storm (1.0). */
function rainTierWeights(r: number): readonly [drizzle: number, leaves: number, heavy: number] {
  if (r <= 0.002) return [0, 0, 0];
  const drizzle = clamp01(r / 0.3) * (1 - 0.35 * smoothstep(0.65, 1.0, r));
  const leaves = smoothstep(0.18, 0.62, r) * (1 - 0.25 * smoothstep(0.86, 1.0, r));
  const heavy = smoothstep(0.48, 0.96, r);
  return [drizzle, leaves, heavy];
}

export class PondAudio implements PaneSounds {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  /** Three acoustic depth planes: horizon (mist-filtered), pond perimeter, and close tactile surface. */
  private farBus: GainNode | null = null;
  private farMistFilter: BiquadFilterNode | null = null;
  private midBus: GainNode | null = null;
  private closeBus: GainNode | null = null;

  /** Shared looping pink-noise buffer powering ambient water, rain, wind, gusts & drag swishes. */
  private pinkNoise: AudioBuffer | null = null;

  /** Synthesized rain tiers (smoothly ducked out if matching recorded rain loops are present). */
  private rainLowGain: GainNode | null = null;
  private rainMidGain: GainNode | null = null;
  private rainHighGain: GainNode | null = null;
  private rainHighFilter: BiquadFilterNode | null = null;
  /** Recorded rain-tier loop gains (created lazily if matching MP3s are present). */
  private rainDrizzleLoopGain: GainNode | null = null;
  private rainLeavesLoopGain: GainNode | null = null;
  private rainHeavyLoopGain: GainNode | null = null;

  /** Garden breeze bed (synthesized fallback + optional recorded `wind-trees.mp3` loop). */
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windLoopGain: GainNode | null = null;
  /** Gentle shoreline water-lap bed (`water-lap.mp3`), breathing with breeze. */
  private waterLapLoopGain: GainNode | null = null;

  /** Bell crickets (built when the first dry autumn night comes) + recorded `crickets-night.mp3`. */
  private cricketGain: GainNode | null = null;
  private cricketsLoopGain: GainNode | null = null;
  private cricketLevel = 0;

  private rainStrength = 0;
  private windStrength = 0.16;
  private mistStrength = 0;
  /** How far it is winter, how hard it snows, and how thick the winter fog lies (0..1 each). */
  private winter = 0;
  private snowStrength = 0;
  private fogStrength = 0;
  private ambientStarted = false;
  private muted = false;
  private readonly thunderTimers: number[] = [];
  private backgrounded = false;
  /** Long brown-noise bed shared by every synthesized thunder roll. */
  private thunderNoise: AudioBuffer | null = null;
  /** A few pre-built decaying noise bursts for koi gulps, plops & pad raindrops. */
  private gulpNoise: AudioBuffer[] = [];
  private readonly thunderEnvelope = new Float32Array(THUNDER_ENVELOPE_POINTS);

  private readonly recordings: Partial<Record<RecordingName, AudioBuffer>> = {};
  private readonly fetching = new Set<RecordingName>();
  private recordingsRetryAt = 0;

  /** The synthesized trickle, until the recorded fountain takes over. */
  private trickleOut: GainNode | null = null;
  private trickleSources: AudioScheduledSourceNode[] = [];
  private fountainGain: GainNode | null = null;
  private fountainTrickleGain: GainNode | null = null;
  private night = 0;
  private fountainFactor = -1;

  private bell: PlayingPiece | null = null;
  private bellBus: GainNode | null = null;
  private birds: PlayingPiece | null = null;
  private birdsOffset = 0;
  private rustleOffset = 0;
  private thunderOffset = 0;
  /** Audio clock times of the next bell stroke and the next birds (negative: not their time). */
  private bellAt = -1;
  private birdsAt = -1;
  /** Audio clock throttles for frequent tactile events. */
  private lastGustAt = -10;
  private lastPadDropAt = -10;
  private lastDragSwishAt = -10;
  private lastBrushAt = -10;
  private lastTickAt = -10;
  private rubVoice: RubVoice | null = null;
  /** How well the finger grips the glass right now (0 slides .. 1 squeaks), and until when. */
  private rubGrip = 0;
  private rubGripUntil = 0;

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

      const ctx = new AudioCtx();
      this.ctx = ctx;

      // Transparent safety limiter prevents mobile speaker clipping during storm + feeding peaks.
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -10;
      limiter.knee.value = 18;
      limiter.ratio.value = 3;
      limiter.attack.value = 0.015;
      limiter.release.value = 0.25;
      limiter.connect(ctx.destination);

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.75;
      master.connect(limiter);
      this.masterGain = master;

      // Depth buses: Far (mist/rain atmospheric LPF), Mid (fountain, rain, gusts, frogs), Close (touch).
      const farMistFilter = ctx.createBiquadFilter();
      farMistFilter.type = 'lowpass';
      farMistFilter.frequency.value = POND_CONFIG.sound.atmosphere.clearCutoffHz;
      farMistFilter.Q.value = 0.65;
      farMistFilter.connect(master);
      this.farMistFilter = farMistFilter;

      const farBus = ctx.createGain();
      farBus.connect(farMistFilter);
      this.farBus = farBus;

      const midBus = ctx.createGain();
      midBus.connect(master);
      this.midBus = midBus;

      const closeBus = ctx.createGain();
      closeBus.connect(master);
      this.closeBus = closeBus;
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

  /**
   * Winter's share in the sound: bare trees instead of leaves in the wind, and a garden hushed by
   * falling snow and fog. Heard from the next `setWeather()` on.
   */
  public setWinter(winterMix: number, snowStrength: number, fogStrength: number): void {
    this.winter = clamp01(winterMix);
    this.snowStrength = clamp01(snowStrength);
    this.fogStrength = clamp01(fogStrength);
  }

  /**
   * Smoothly adjusts 3-tier rainfall, garden breeze, storm fountain ducking, and the far-field
   * mist/rain acoustic low-pass filter.
   */
  public setWeather(
    rainStrength: number,
    windStrength: number,
    mistStrength = this.mistStrength,
    timeConstant: number = POND_CONFIG.weather.transition.audioTimeConstantSec,
  ): void {
    this.rainStrength = clamp01(rainStrength);
    this.windStrength = clamp01(windStrength);
    this.mistStrength = clamp01(mistStrength);
    if (!this.ctx || !this.ambientStarted) return;

    const now = this.ctx.currentTime;
    const tc = Math.max(0.05, timeConstant);
    const r = this.rainStrength;
    const w = Math.max(0, this.windStrength - 0.22);
    const m = this.mistStrength;
    const [drizzleW, leavesW, heavyW] = rainTierWeights(r);
    const rainCfg = POND_CONFIG.sound.rain;

    // Recorded rain tiers take over their respective bands when present.
    const hasDrizzle = this.rainDrizzleLoopGain !== null;
    const hasLeaves = this.rainLeavesLoopGain !== null;
    const hasHeavy = this.rainHeavyLoopGain !== null;

    if (this.rainDrizzleLoopGain) {
      this.rainDrizzleLoopGain.gain.setTargetAtTime(drizzleW * rainCfg.drizzleLevel, now, tc);
    }
    if (this.rainLeavesLoopGain) {
      this.rainLeavesLoopGain.gain.setTargetAtTime(leavesW * rainCfg.leavesLevel, now, tc);
    }
    if (this.rainHeavyLoopGain) {
      this.rainHeavyLoopGain.gain.setTargetAtTime(heavyW * rainCfg.heavyLevel, now, tc);
    }

    // Synthesized 3-band rain fallback fills whichever tiers have no recording loaded yet.
    const lowSynth = hasHeavy ? 0 : heavyW * 0.14 + leavesW * 0.04;
    const midSynth = hasLeaves && hasDrizzle ? 0 : (hasLeaves ? drizzleW * 0.11 : r * 0.22);
    const highSynth =
      hasDrizzle && hasLeaves && hasHeavy
        ? 0
        : Math.pow(r, 0.85) * (hasDrizzle ? 0.045 : 0.095);

    if (this.rainLowGain) {
      this.rainLowGain.gain.setTargetAtTime(lowSynth, now, tc * 1.1);
    }
    if (this.rainMidGain) {
      this.rainMidGain.gain.setTargetAtTime(midSynth, now, tc);
    }
    if (this.rainHighGain) {
      this.rainHighGain.gain.setTargetAtTime(highSynth, now, tc);
    }
    if (this.rainHighFilter) {
      this.rainHighFilter.frequency.setTargetAtTime(2400 + r * 1800, now, tc * 1.1);
    }

    // Garden breeze bed (recorded loop when present, else LFO-swept bandpass pink noise).
    const bare = POND_CONFIG.sound.wind.bare;
    if (this.windLoopGain) {
      this.windLoopGain.gain.setTargetAtTime(
        Math.pow(w / 0.78, 0.9) * POND_CONFIG.sound.wind.bedLevel * (1 + (bare.bedShare - 1) * this.winter),
        now,
        tc * 1.15,
      );
    }
    if (this.windGain) {
      const synthWind = (this.windLoopGain ? 0 : w * 0.14) * (1 - this.winter) + w * bare.synthBed * this.winter;
      this.windGain.gain.setTargetAtTime(synthWind, now, tc * 1.15);
    }
    if (this.windFilter) {
      // Dry wind sounds slightly airier through foliage than damp storm air.
      const dryness = 1 - r * 0.35;
      this.windFilter.frequency.setTargetAtTime(260 + w * 460 * dryness, now, tc * 1.15);
    }

    // Shoreline water-lap bed: subtle calm water motion that grows with breeze and yields to downpours.
    if (this.waterLapLoopGain) {
      const lapCfg = POND_CONFIG.sound.waterLap;
      const rainMask = 1 - smoothstep(0.35, 0.88, r);
      const lapTarget = (lapCfg.baseLevel + this.windStrength * lapCfg.windGain) * rainMask;
      this.waterLapLoopGain.gain.setTargetAtTime(lapTarget, now, tc * 1.2);
    }

    // Atmospheric low-pass on far-field sounds: mist & heavy rain noticeably soften distant highs.
    if (this.farMistFilter) {
      const atmCfg = POND_CONFIG.sound.atmosphere;
      const mistCut =
        atmCfg.clearCutoffHz * Math.pow(atmCfg.mistCutoffHz / atmCfg.clearCutoffHz, m);
      const rainCut =
        atmCfg.clearCutoffHz * Math.pow(atmCfg.rainCutoffHz / atmCfg.clearCutoffHz, r * 0.9);
      const snowCut =
        atmCfg.clearCutoffHz * Math.pow(atmCfg.snowCutoffHz / atmCfg.clearCutoffHz, this.snowStrength ** 0.5);
      const fogCut =
        atmCfg.clearCutoffHz * Math.pow(atmCfg.winterFogCutoffHz / atmCfg.clearCutoffHz, this.fogStrength);
      this.farMistFilter.frequency.setTargetAtTime(Math.min(mistCut, rainCut, snowCut, fogCut), now, tc * 1.1);
    }

    this.syncFountainLevel(tc * 1.2);
  }

  /**
   * How much the night invites the crickets to sing: dark, dry, still and autumn (`otherSeason`: 0
   * autumn .. 1 cherry season or winter, when there are none). Call every frame.
   */
  public setNight(night: number, rain: number, wind: number, otherSeason: number): void {
    this.night = night;
    this.syncFountainLevel(1.5);
    const level =
      Math.max(0, (night - 0.45) / 0.55) *
      Math.max(0, 1 - rain * 6) *
      Math.max(0, Math.min(1, (0.75 - wind) / 0.35)) *
      Math.max(0, 1 - otherSeason);
    if (level > 0 && !this.cricketGain) this.startCrickets();
    if (!this.ctx || Math.abs(level - this.cricketLevel) < 0.01) return;
    this.cricketLevel = level;
    this.syncCricketLevels(1.5);
  }

  private syncCricketLevels(timeConstant: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const cfg = POND_CONFIG.sound.crickets;
    const hasBed = this.cricketsLoopGain !== null;
    if (this.cricketsLoopGain) {
      this.cricketsLoopGain.gain.setTargetAtTime(
        this.cricketLevel * cfg.bedLevel,
        now,
        timeConstant,
      );
    }
    if (this.cricketGain) {
      const suzumushiShare = hasBed ? cfg.suzumushiShareWithBed : 1;
      this.cricketGain.gain.setTargetAtTime(
        this.cricketLevel * POND_CONFIG.fauna.cricketVolume * suzumushiShare,
        now,
        timeConstant,
      );
    }
  }

  /**
   * The sounds with a time of their own: the temple bell around sunrise and sunset, birds on dry
   * days, never both at once. When their time is over they fade away. Call every frame.
   */
  public updateGarden(
    solarHour: number,
    rain: number,
    wind: number,
    mist = 0,
    sakuraMix = 0,
    winterMix = 0,
    winterFog = 0,
  ): void {
    if (!this.ctx || !this.ambientStarted || this.ctx.state !== 'running') return;
    const cfg = POND_CONFIG.sound;
    const now = this.ctx.currentTime;
    if (this.bell && now >= this.bell.ends) this.bell = null;
    if (this.birds && now >= this.birds.ends) this.birds = null;
    this.restRub(now);

    // As the minutes pass the last stroke may ring out; only a jump in time cuts it short.
    if (this.bell && !bellHour(solarHour, 0.1)) this.fadeAway(this.bell, now);
    if (!bellHour(solarHour)) this.bellAt = -1;
    else if (this.bellAt < 0 && !this.muted) this.bellAt = now + between(cfg.bell.firstAfter);

    let chorus = rain < cfg.birds.rainMax && wind < cfg.birds.windMax ? hourCurve(cfg.birds.chorus, solarHour) : 0;
    const inWinter = winterMix > 0.5;
    if (inWinter) {
      const { fogHush } = cfg.birds.winter;
      chorus *= 1 - smoothstep(fogHush[0], fogHush[1], winterFog);
      if (chorus < 0.05) chorus = 0;
    }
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
    } else if (this.birdsAt >= 0 && now >= this.birdsAt) {
      const picked = inWinter ? this.pickWinterBird() : this.pickBirdRecording(solarHour, sakuraMix);
      if (!picked) return;
      const share = inWinter ? cfg.birds.winter.level : 1;
      this.birds = this.singBirds(picked.buffer, now, chorus, mist, picked.fullPhrase, share);
      const mistStretch = 1 + clamp01(mist) * 0.45;
      let pause =
        (cfg.birds.pauseQuiet + (cfg.birds.pauseBusy - cfg.birds.pauseQuiet) * chorus) *
        mistStretch;
      // A third as often: the piece itself does not get any longer.
      if (inWinter) pause += (this.birds.ends - now + pause) * (1 / cfg.birds.winter.rate - 1);
      this.birdsAt = this.birds.ends + pause * (0.7 + Math.random() * 0.6);
    }
  }

  /** Winter: mostly the wren's clear solo phrases, seldom a few garden birds; no chorus of dawn or spring. */
  private pickWinterBird(): { buffer: AudioBuffer; fullPhrase: boolean } | null {
    const r = this.recordings;
    const buffer = Math.random() < 0.72 ? (r.birdsDay ?? r.birds) : (r.birds ?? r.birdsDay);
    return buffer ? { buffer, fullPhrase: false } : null;
  }

  /** Selects the birdsong recording that best fits the current solar hour and season. */
  private pickBirdRecording(
    solarHour: number,
    sakuraMix: number,
  ): { buffer: AudioBuffer; fullPhrase: boolean } | null {
    const r = this.recordings;
    // In Sakura season, sprinkle in solo spring songbird melodies in full phrases.
    if (
      sakuraMix > 0.35 &&
      r.birdsSpring &&
      Math.random() < POND_CONFIG.sound.birds.sakuraSpringShare * sakuraMix
    ) {
      return { buffer: r.birdsSpring, fullPhrase: true };
    }

    const roll = Math.random();
    let preferred: AudioBuffer | undefined;
    if (solarHour < 7.75) {
      // Early dawn chorus -> morning birds -> general garden birds.
      preferred =
        roll < 0.65
          ? (r.birdsDawn ?? r.birdsMorning ?? r.birds)
          : roll < 0.9
            ? (r.birdsMorning ?? r.birdsDawn ?? r.birds)
            : (r.birds ?? r.birdsDawn);
    } else if (solarHour < 11.25) {
      // Crisp morning birdsong + existing garden-birds chorus.
      preferred =
        roll < 0.5
          ? (r.birdsMorning ?? r.birds ?? r.birdsDawn)
          : roll < 0.85
            ? (r.birds ?? r.birdsMorning)
            : (r.birdsDawn ?? r.birdsMorning ?? r.birds);
    } else {
      // Midday & afternoon: sparse solo wren phrases alternating with gentle garden birds.
      preferred =
        roll < 0.6
          ? (r.birdsDay ?? r.birds ?? r.birdsMorning)
          : (r.birds ?? r.birdsDay ?? r.birdsMorning);
    }

    const fallback = preferred ?? r.birds ?? r.birdsMorning ?? r.birdsDawn ?? r.birdsDay ?? r.birdsSpring;
    return fallback ? { buffer: fallback, fullPhrase: fallback === r.birdsSpring } : null;
  }

  /**
   * Left-panned foliage rustle swell synced to a travelling gust hitting `OverhangingBranches`.
   * Uses `leaf-rustle.mp3` when present, else a seasonal multi-band fluttered synthesis fallback.
   */
  public playLeafRustle(strength: number, sakuraMix = 0, winterMix = 0): void {
    if (this.muted || !this.ctx || !this.midBus || this.ctx.state !== 'running') return;
    const cfg = POND_CONFIG.sound.wind;
    const s = clamp01(strength);
    if (s < cfg.gustMinStrength) return;

    const now = this.ctx.currentTime;
    if (now - this.lastGustAt < cfg.gustCooldownSec) return;
    this.lastGustAt = now;
    if (winterMix > 0.5) {
      this.playBareGust(s, now);
      return;
    }

    const duration = between(cfg.gustDuration);
    const pan = cfg.gustPan + (Math.random() - 0.5) * 0.16;
    const level = cfg.gustLevel * (0.35 + 0.65 * s) * (1 - this.rainStrength * 0.35);

    const recorded = this.recordings.leafRustle;
    if (recorded && recorded.duration > 0.5) {
      const length = Math.min(duration, recorded.duration);
      const room = Math.max(0, recorded.duration - length);
      let offset = Math.random() * room;
      if (room > length && Math.abs(offset - this.rustleOffset) < length * 0.5) {
        offset = (offset + room * 0.5) % room;
      }
      this.rustleOffset = offset;

      const src = this.ctx.createBufferSource();
      src.buffer = recorded;
      // Autumn's crisp maple/ginkgo leaves rustle slightly higher; cherry blossoms whisper softer.
      src.playbackRate.value = (1.03 - sakuraMix * 0.08) * (0.95 + Math.random() * 0.1);

      const gain = this.ctx.createGain();
      const attack = length * 0.32;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(level, now + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + length);

      this.connectWithPan(src, gain, pan, this.midBus);
      src.start(now, offset, length + 0.05);
      return;
    }

    // Synthesized canopy leaf-rustle swell: crisp high-mid autumn foliage vs airy spring whisper.
    if (!this.pinkNoise) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoise;
    src.loop = true;

    const bodyBand = this.ctx.createBiquadFilter();
    bodyBand.type = 'bandpass';
    bodyBand.frequency.value = 2150 - sakuraMix * 550 + (Math.random() - 0.5) * 280;
    bodyBand.Q.value = 1.4;

    const shimmerBand = this.ctx.createBiquadFilter();
    shimmerBand.type = 'bandpass';
    shimmerBand.frequency.value = 4100 - sakuraMix * 950 + (Math.random() - 0.5) * 350;
    shimmerBand.Q.value = 1.8;

    const shimmerGain = this.ctx.createGain();
    shimmerGain.gain.value = 0.52 - sakuraMix * 0.16;

    // Irregular leaf-flutter shimmer via slow LFO modulating the body filter frequency.
    const flutter = this.ctx.createOscillator();
    flutter.type = 'sine';
    flutter.frequency.value = 2.6 + Math.random() * 2.2;
    const flutterDepth = this.ctx.createGain();
    flutterDepth.gain.value = 340 * (0.6 + 0.4 * s);
    flutter.connect(flutterDepth);
    flutterDepth.connect(bodyBand.frequency);

    const mix = this.ctx.createGain();
    const env = this.ctx.createGain();
    const peak = level * 0.72;
    const attack = duration * 0.34;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(bodyBand);
    src.connect(shimmerBand);
    bodyBand.connect(mix);
    shimmerBand.connect(shimmerGain);
    shimmerGain.connect(mix);
    this.connectWithPan(mix, env, pan, this.midBus);

    src.start(now, Math.random() * this.pinkNoise.duration, duration + 0.08);
    flutter.start(now);
    flutter.stop(now + duration + 0.08);
  }

  /** A winter gust: a soft sigh through bare boughs that rises and sinks, with a thin whistle on the twigs. */
  private playBareGust(strength: number, now: number): void {
    if (!this.ctx || !this.pinkNoise) return;
    const { ctx } = this;
    const { bare, gustPan } = POND_CONFIG.sound.wind;
    const duration = between(bare.duration);
    const crest = now + duration * (0.36 + Math.random() * 0.14);
    const end = now + duration;
    const src = ctx.createBufferSource();
    src.buffer = this.pinkNoise;
    src.loop = true;

    /** One band of the noise; its pitch follows the wind up and down again. */
    const band = ([low, high]: readonly [number, number], q: number, share: number, pan: number): void => {
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = q;
      const top = low + (high - low) * (0.45 + 0.55 * strength) * (0.9 + Math.random() * 0.2);
      filter.frequency.setValueAtTime(low, now);
      filter.frequency.linearRampToValueAtTime(top, crest);
      filter.frequency.linearRampToValueAtTime(low * 0.92, end);
      const gain = ctx.createGain();
      const level = bare.level * share * (0.35 + 0.65 * strength);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(level * 0.55, now + (crest - now) * 0.6);
      gain.gain.linearRampToValueAtTime(level, crest);
      gain.gain.linearRampToValueAtTime(level * 0.4, crest + (end - crest) * 0.5);
      gain.gain.linearRampToValueAtTime(0.0001, end);
      src.connect(filter);
      this.connectWithPan(filter, gain, pan, this.midBus ?? this.masterGain!);
    };
    band(bare.sigh, bare.sighQ, 1, gustPan + (Math.random() - 0.5) * 0.2);
    // Only a stronger gust whistles.
    const whistle = bare.whistleShare * smoothstep(0.35, 0.9, strength);
    if (whistle > 0.01) band(bare.whistle, bare.whistleQ, whistle, gustPan * 0.6);

    src.start(now, Math.random() * this.pinkNoise.duration, duration + 0.08);
  }

  /**
   * Soft organic tap when a visible falling raindrop strikes a floating lily pad or leaf
   * (`WeatherEffects` -> `catchRain`). Distinctly warmer/duller than open-water pellet plips.
   */
  public playPadRaindrop(panX: number, energy = 0.8): void {
    if (this.muted || !this.ctx || !this.closeBus || this.ctx.state !== 'running') return;
    // In a downpour the continuous rain bed already dominates; keep individual pad taps for drizzle/rain.
    const mask = 1 - smoothstep(0.62, 0.92, this.rainStrength);
    if (mask <= 0.05) return;

    const cfg = POND_CONFIG.sound.rain;
    const now = this.ctx.currentTime;
    if (now - this.lastPadDropAt < cfg.padDropMinIntervalSec) return;
    this.lastPadDropAt = now;

    const e = Math.max(0.35, Math.min(1.25, energy));
    const drop = this.recordings.waterDrop;
    if (drop) {
      const src = this.ctx.createBufferSource();
      src.buffer = drop;
      src.playbackRate.value = (0.72 + Math.random() * 0.34) / Math.sqrt(e);

      const warmth = this.ctx.createBiquadFilter();
      warmth.type = 'lowpass';
      warmth.frequency.value = 1150 + Math.random() * 450;
      warmth.Q.value = 0.8;

      const gain = this.ctx.createGain();
      gain.gain.value =
        POND_CONFIG.sound.tactile.padDropSampleLevel * e * mask * (0.65 + Math.random() * 0.35);

      src.connect(warmth);
      this.connectWithPan(warmth, gain, panX, this.closeBus);
      src.start(now);
      return;
    }

    const variants = this.ensureGulpNoise();
    const src = this.ctx.createBufferSource();
    src.buffer = variants[Math.floor(Math.random() * variants.length)];

    const band = this.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 720 + Math.random() * 520;
    band.Q.value = 2.4;

    const gain = this.ctx.createGain();
    const peak = cfg.padDropLevel * e * mask * (0.65 + Math.random() * 0.35);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

    src.connect(band);
    this.connectWithPan(band, gain, panX, this.closeBus);
    src.start(now, 0, 0.065);
  }

  /** Feather-soft spatialized water swish when dragging a finger slowly through the pond. */
  public playDragSwish(panX: number, worldSpeed: number): void {
    if (this.muted || !this.ctx || !this.closeBus || this.ctx.state !== 'running') {
      return;
    }
    const lapBuffer = this.recordings.waterLap ?? this.pinkNoise;
    if (!lapBuffer) return;
    if (worldSpeed < 0.15) return;

    const cfg = POND_CONFIG.sound.dragSwish;
    const now = this.ctx.currentTime;
    if (now - this.lastDragSwishAt < cfg.minIntervalSec) return;
    this.lastDragSwishAt = now;

    const speedNorm = clamp01((worldSpeed - 0.15) / 2.2);
    const dur = cfg.durationSec;
    const src = this.ctx.createBufferSource();
    src.buffer = lapBuffer;
    src.loop = true;

    const band = this.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.setValueAtTime(420 + speedNorm * 420, now);
    band.frequency.exponentialRampToValueAtTime(300 + speedNorm * 240, now + dur);
    band.Q.value = this.recordings.waterLap ? 1.0 : 1.6;

    const gain = this.ctx.createGain();
    const peak = cfg.level * (this.recordings.waterLap ? 1.45 : 1) * (0.35 + 0.65 * speedNorm);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.045);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(band);
    this.connectWithPan(band, gain, panX, this.closeBus);
    src.start(now, Math.random() * Math.max(0.1, lapBuffer.duration - dur), dur + 0.04);
  }

  // ---- The window in winter --------------------------------------------------------------------

  /** The running context, or null if nothing may be heard at the window now. */
  private get atWindow(): AudioContext | null {
    return !this.muted && this.closeBus && this.pinkNoise && this.ctx?.state === 'running' ? this.ctx : null;
  }

  /** A piece of filtered noise at the window; `at`: 0 left .. 1 right. */
  private hiss(
    at: number,
    { type, hz, q, level, attack, length, delay = 0 }: {
      type: BiquadFilterType;
      hz: readonly [number, number];
      q: number;
      level: number;
      attack: number;
      length: number;
      delay?: number;
    },
  ): void {
    const ctx = this.atWindow;
    if (!ctx || !this.pinkNoise) return;
    const start = ctx.currentTime + delay;
    const source = ctx.createBufferSource();
    source.buffer = this.pinkNoise;
    source.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(hz[0], start);
    filter.frequency.exponentialRampToValueAtTime(hz[1], start + length);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(level, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    source.connect(filter);
    this.connectWithPan(filter, gain, (at * 2 - 1) * POND_CONFIG.sound.window.pan, this.closeBus!);
    source.start(start, Math.random() * this.pinkNoise.duration, length + 0.02);
  }

  /** A tone that dies away at the window. */
  private ping(at: number, hz: readonly [number, number], level: number, length: number, delay = 0): void {
    const ctx = this.atWindow;
    if (!ctx) return;
    const start = ctx.currentTime + delay;
    const tone = ctx.createOscillator();
    tone.frequency.setValueAtTime(hz[0], start);
    tone.frequency.exponentialRampToValueAtTime(hz[1], start + length);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(level, start + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    this.connectWithPan(tone, gain, (at * 2 - 1) * POND_CONFIG.sound.window.pan, this.closeBus!);
    tone.start(start);
    tone.stop(start + length + 0.02);
  }

  /** A hard grain of snow hits the pane: a dry click, and the glass answers. */
  public glassTick(at: number, strength: number): void {
    const { level, ring, minIntervalSec } = POND_CONFIG.sound.window.tick;
    const ctx = this.atWindow;
    if (!ctx || ctx.currentTime - this.lastTickAt < minIntervalSec) return;
    this.lastTickAt = ctx.currentTime;
    const pitch = between(ring);
    const loud = level * strength * strength;
    this.hiss(at, { type: 'highpass', hz: [3600, 2800], q: 0.7, level: loud * 2.4, attack: 0.001, length: 0.011 });
    this.ping(at, [pitch, pitch * 0.985], loud * 0.42, 0.028 + 0.02 * Math.random());
  }

  /** An icicle snaps: two or three sharp cracks, the ring of the ice, and splinters after it. */
  public iceCrack(at: number, size: number): void {
    const { level, ring } = POND_CONFIG.sound.window.crack;
    const root = ring[1] + (ring[0] - ring[1]) * Math.min(size, 1);
    for (let k = 0; k < 3; k++) {
      const delay = k === 0 ? 0 : 0.008 * k + 0.014 * Math.random();
      this.hiss(at, { type: 'bandpass', hz: [root * 0.9, root * 0.6], q: 1.1, level: level * (2.6 - 0.8 * k), attack: 0.001, length: 0.02, delay });
    }
    // Partials of a bar that is free at one end: they do not fit together as those of a string do.
    [1, 1.47, 2.09].forEach((times, k) => this.ping(at, [root * times, root * times * 0.996], level * (0.5 - 0.14 * k), 0.17 - 0.04 * k));
    for (let k = 0; k < 4; k++) {
      const pitch = root * (1.2 + Math.random());
      this.ping(at, [pitch, pitch * 0.99], level * 0.12 * Math.random(), 0.05, 0.1 + 0.32 * Math.random());
    }
  }

  /** Wet snow lets go of the pane and slides down. */
  public snowSlide(at: number, seconds: number): void {
    const { level } = POND_CONFIG.sound.window.slide;
    this.hiss(at, { type: 'bandpass', hz: [760, 330], q: 0.8, level, attack: seconds * 0.35, length: seconds });
    this.hiss(at, { type: 'highpass', hz: [2600, 2000], q: 0.5, level: level * 0.2, attack: seconds * 0.2, length: seconds * 0.9 });
  }

  /** Something lands in the snow on the sill: soft, without any ring. */
  public snowThump(at: number, strength: number): void {
    const { level } = POND_CONFIG.sound.window.thump;
    this.ping(at, [170, 72], level * strength, 0.15);
    this.hiss(at, { type: 'lowpass', hz: [900, 240], q: 0.6, level: level * 0.8 * strength, attack: 0.006, length: 0.15 });
  }

  /**
   * A finger ploughs through the snow on the frame (called while it does): many small crunches close
   * together, duller the more snow it pushes, and the creak of snow that is pressed.
   */
  public snowBrush(at: number, speed: number, amount: number): void {
    const { level, creak, pitch, fullSpeed, minIntervalSec } = POND_CONFIG.sound.window.brush;
    const ctx = this.atWindow;
    if (!ctx || ctx.currentTime - this.lastBrushAt < minIntervalSec) return;
    this.lastBrushAt = ctx.currentTime;
    const fast = clamp01(speed / fullSpeed);
    const loud = level * Math.sqrt(amount) * (0.35 + 0.65 * fast) * (0.7 + 0.6 * Math.random());
    const top = 2600 - 1300 * amount + 900 * fast;
    this.hiss(at, { type: 'bandpass', hz: [top, top * 0.7], q: 0.7, level: loud, attack: 0.012, length: 0.13 });
    this.hiss(at, { type: 'lowpass', hz: [620, 380], q: 0.6, level: loud * 0.7, attack: 0.01, length: 0.12 });
    if (Math.random() < 0.3 * amount) {
      const tone = between(pitch);
      this.hiss(at, { type: 'bandpass', hz: [tone, tone * (0.86 + 0.3 * Math.random())], q: 9, level: creak * amount * 6, attack: 0.008, length: 0.07 });
    }
  }

  /** Somebody breathes on the pane: a long soft *hah*. */
  public glassBreath(at: number): void {
    const { level, durationSec } = POND_CONFIG.sound.window.breath;
    this.hiss(at, { type: 'bandpass', hz: [820, 560], q: 1.1, level, attack: 0.22, length: durationSec });
    this.hiss(at, { type: 'bandpass', hz: [2300, 1700], q: 1.6, level: level * 0.4, attack: 0.3, length: durationSec * 0.9 });
  }

  /**
   * Fingers slide over the pane (called while they do): water rushes along with them, and where the
   * glass is wiped clean the skin sticks and slips, now and then, and squeaks.
   */
  public glassRub(at: number, speed: number, wet: number): void {
    const ctx = this.atWindow;
    if (!ctx) return;
    const { rub, pan } = POND_CONFIG.sound.window;
    const { level, squeak, pitch, fullSpeed } = rub;
    const now = ctx.currentTime;
    const voice = (this.rubVoice ??= this.startRub(ctx));
    voice.usedAt = now;
    const fast = clamp01(speed / fullSpeed);
    if (now > this.rubGripUntil) {
      this.rubGripUntil = now + 0.09 + 0.3 * Math.random();
      this.rubGrip = Math.random() < 0.4 ? 0.4 + 0.6 * Math.random() : 0;
    }
    // Neither a creeping finger nor a rushing one squeaks, and no wet one.
    const grips = this.rubGrip * (1 - smoothstep(0.12, 0.5, wet)) * smoothstep(0.08, 0.25, fast) * (1 - 0.6 * smoothstep(0.6, 1, fast));
    const swell = (param: AudioParam, to: number, rise: number): void => {
      param.cancelScheduledValues(now);
      param.setTargetAtTime(to, now, rise);
      param.setTargetAtTime(0, now + 0.07, 0.04);
    };
    swell(voice.rushGain.gain, level * Math.sqrt(fast) * (0.55 + 0.45 * wet), 0.03);
    swell(voice.toneGain.gain, squeak * grips, 0.012);
    voice.rush.frequency.setTargetAtTime(700 + 1500 * fast, now, 0.05);
    const tone = (pitch[0] + (pitch[1] - pitch[0]) * fast) * (0.9 + 0.2 * this.rubGrip) * (0.985 + 0.03 * Math.random());
    voice.tone.frequency.setTargetAtTime(tone, now, 0.018);
    voice.toneBand.frequency.setTargetAtTime(tone * 2.1, now, 0.03);
    voice.pan?.pan.setTargetAtTime((at * 2 - 1) * pan, now, 0.05);
  }

  private startRub(ctx: AudioContext): RubVoice {
    const noise = ctx.createBufferSource();
    noise.buffer = this.pinkNoise;
    noise.loop = true;
    const rush = ctx.createBiquadFilter();
    rush.type = 'bandpass';
    rush.Q.value = 0.9;
    const rushGain = ctx.createGain();
    rushGain.gain.value = 0;
    // Skin that sticks and slips many times a second: a saw, through the narrow voice of the pane.
    const tone = ctx.createOscillator();
    tone.type = 'sawtooth';
    const toneBand = ctx.createBiquadFilter();
    toneBand.type = 'bandpass';
    toneBand.Q.value = 3.2;
    const toneGain = ctx.createGain();
    toneGain.gain.value = 0;
    const pan = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    const out: AudioNode = pan ?? this.closeBus!;
    pan?.connect(this.closeBus!);
    noise.connect(rush).connect(rushGain).connect(out);
    tone.connect(toneBand).connect(toneGain).connect(out);
    noise.start(0, Math.random());
    tone.start();
    return { sources: [noise, tone], rush, rushGain, tone, toneBand, toneGain, pan, usedAt: ctx.currentTime };
  }

  /** Lets go of the voice for sliding fingers once it has rested for a while. */
  private restRub(now: number): void {
    const voice = this.rubVoice;
    if (!voice || now - voice.usedAt < POND_CONFIG.sound.window.rub.restSec) return;
    this.rubVoice = null;
    for (const source of voice.sources) source.stop();
    for (const node of [voice.rushGain, voice.toneGain, voice.pan]) node?.disconnect();
  }

  /** One stroke of the temple bell, with lower-mid phone warmth and its echo off the hills. */
  private ringBell(buffer: AudioBuffer, now: number): PlayingPiece {
    const ctx = this.ctx as AudioContext;
    const cfg = POND_CONFIG.sound.bell;
    const bus = this.farBus ?? this.masterGain!;
    if (!this.bellBus) {
      this.bellBus = ctx.createGain();

      // Gentle lower-mid warmth so the 1532 bronze overtones remain audible on phone speakers.
      const warmth = ctx.createBiquadFilter();
      warmth.type = 'peaking';
      warmth.frequency.value = cfg.warmth.frequency;
      warmth.Q.value = cfg.warmth.q;
      warmth.gain.value = cfg.warmth.gainDb;
      this.bellBus.connect(warmth);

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
      this.connectWithPan(warmth, ctx.createGain(), cfg.pan, bus);
      warmth.connect(delay);
      delay.connect(tone);
      tone.connect(feedback);
      feedback.connect(delay);
      this.connectWithPan(tone, wet, -cfg.pan, bus);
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

  /** A piece of a bird recording, somewhere in the trees around the pond. */
  private singBirds(
    buffer: AudioBuffer,
    now: number,
    chorus: number,
    mist: number,
    fullPhrase = false,
    share = 1,
  ): PlayingPiece {
    const ctx = this.ctx as AudioContext;
    const cfg = POND_CONFIG.sound.birds;
    const length = fullPhrase ? buffer.duration : Math.min(between(cfg.piece), buffer.duration);
    const room = fullPhrase ? 0 : Math.max(0, buffer.duration - length);
    // Never nearly the same piece twice in a row.
    let offset = fullPhrase ? 0 : Math.random() * room;
    if (!fullPhrase && room > 0 && Math.abs(offset - this.birdsOffset) < length * 0.6) {
      offset = (offset + room / 2) % room;
    }
    if (!fullPhrase) this.birdsOffset = offset;
    const mistScale = 1 - clamp01(mist) * (1 - cfg.mistQuietShare);
    const level = cfg.level * share * mistScale * (0.6 + 0.4 * chorus) * (0.75 + Math.random() * 0.25);
    const fade = fullPhrase ? Math.min(0.18, length * 0.2) : Math.min(cfg.fade, length / 2);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + fade);
    gain.gain.setValueAtTime(level, now + length - fade);
    gain.gain.linearRampToValueAtTime(0, now + length);
    this.connectWithPan(
      source,
      gain,
      (Math.random() * 2 - 1) * cfg.panMax,
      this.farBus ?? this.masterGain!,
    );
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

  /** Fetches the bundled recordings that are still missing, without anything waiting for them. */
  private fetchRecordings(): void {
    const { ctx } = this;
    if (!ctx || performance.now() < this.recordingsRetryAt) return;
    for (const name of RECORDING_ORDER) {
      const url = BUNDLED_SAMPLES[SAMPLE_FILES[name]];
      if (!url || this.recordings[name] || this.fetching.has(name)) continue;
      this.fetching.add(name);
      void fetch(url)
        .then((response) => {
          if (!response.ok) throw new Error(`${response.status}`);
          return response.arrayBuffer();
        })
        .then((data) => ctx.decodeAudioData(data))
        .then((buffer) => {
          if (this.ctx !== ctx) return;
          this.recordings[name] = buffer;
          this.onRecordingReady(name, buffer);
        })
        .catch(() => {
          this.recordingsRetryAt = performance.now() + RECORDING_RETRY_SECONDS * 1000;
        })
        .finally(() => this.fetching.delete(name));
    }
  }

  /** Activates continuous recorded layers as soon as they finish decoding. */
  private onRecordingReady(name: RecordingName, buffer: AudioBuffer): void {
    if (name === 'fountain') {
      this.startFountain(buffer);
      return;
    }
    if (name === 'fountainTrickle' && !this.fountainTrickleGain) {
      this.startFountainTrickle(buffer);
      return;
    }
    if (name === 'waterLap' && !this.waterLapLoopGain) {
      this.waterLapLoopGain = this.startLoopBed(buffer, this.midBus ?? this.masterGain!);
      this.setWeather(
        this.rainStrength,
        this.windStrength,
        this.mistStrength,
        POND_CONFIG.sound.waterLap.fadeIn,
      );
    } else if (name === 'cricketsNight' && !this.cricketsLoopGain) {
      this.cricketsLoopGain = this.startLoopBed(buffer, this.farBus ?? this.masterGain!);
      this.syncCricketLevels(POND_CONFIG.sound.crickets.fadeIn);
    } else if (name === 'rainDrizzle' && !this.rainDrizzleLoopGain) {
      this.rainDrizzleLoopGain = this.startLoopBed(buffer, this.midBus ?? this.masterGain!);
      this.setWeather(
        this.rainStrength,
        this.windStrength,
        this.mistStrength,
        POND_CONFIG.sound.rain.fadeIn,
      );
    } else if (name === 'rainLeaves' && !this.rainLeavesLoopGain) {
      this.rainLeavesLoopGain = this.startLoopBed(buffer, this.midBus ?? this.masterGain!);
      this.setWeather(
        this.rainStrength,
        this.windStrength,
        this.mistStrength,
        POND_CONFIG.sound.rain.fadeIn,
      );
    } else if (name === 'rainHeavy' && !this.rainHeavyLoopGain) {
      this.rainHeavyLoopGain = this.startLoopBed(buffer, this.midBus ?? this.masterGain!);
      this.setWeather(
        this.rainStrength,
        this.windStrength,
        this.mistStrength,
        POND_CONFIG.sound.rain.fadeIn,
      );
    } else if (name === 'windTrees' && !this.windLoopGain) {
      this.windLoopGain = this.startLoopBed(buffer, this.farBus ?? this.masterGain!);
      this.setWeather(
        this.rainStrength,
        this.windStrength,
        this.mistStrength,
        POND_CONFIG.sound.wind.fadeIn,
      );
    }
  }

  /** Starts a seamless looping bed (rain, wind, water lap or night crickets) at 0 gain. */
  private startLoopBed(recording: AudioBuffer, bus: AudioNode): GainNode | null {
    if (!this.ctx) return null;
    const source = this.ctx.createBufferSource();
    source.buffer = this.seamlessLoop(recording);
    source.loop = true;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    source.connect(gain);
    gain.connect(bus);
    source.start(this.ctx.currentTime, Math.random() * source.buffer.duration);
    return gain;
  }

  /** Combined night + storm fountain loudness scale (0..1 of base level). */
  private fountainScale(): number {
    const { nightShare, stormShare } = POND_CONFIG.sound.fountain;
    const nightScale = 1 + (nightShare - 1) * this.night;
    const stormScale = 1 + (stormShare - 1) * smoothstep(0.45, 1.0, this.rainStrength);
    return nightScale * stormScale;
  }

  private syncFountainLevel(timeConstant: number, force = false): void {
    if (!this.ctx) return;
    const scale = this.fountainScale();
    if (!force && Math.abs(scale - this.fountainFactor) < 0.01) return;
    this.fountainFactor = scale;
    const now = this.ctx.currentTime;
    const cfg = POND_CONFIG.sound.fountain;
    if (this.fountainGain) {
      this.fountainGain.gain.setTargetAtTime(cfg.level * scale, now, timeConstant);
    }
    if (this.fountainTrickleGain) {
      // Complements `bamboo-fountain.mp3` softly; takes full level automatically if primary is absent.
      const share = this.fountainGain ? cfg.trickleShare : 1;
      this.fountainTrickleGain.gain.setTargetAtTime(cfg.level * share * scale, now, timeConstant);
    }
    if (!this.fountainGain && !this.fountainTrickleGain && this.trickleOut) {
      this.trickleOut.gain.setTargetAtTime(scale, now, timeConstant);
    }
  }

  /** The recorded bamboo fountain takes over from the synthesized trickle, on its spot. */
  private startFountain(recording: AudioBuffer): void {
    if (!this.ctx || this.fountainGain) return;
    const { ctx } = this;
    const now = ctx.currentTime;
    const { level, fadeIn, pan } = POND_CONFIG.sound.fountain;

    const source = ctx.createBufferSource();
    source.buffer = this.seamlessLoop(recording);
    source.loop = true;
    this.fountainFactor = this.fountainScale();
    this.fountainGain = ctx.createGain();
    this.fountainGain.gain.setValueAtTime(0, now);
    this.fountainGain.gain.setTargetAtTime(level * this.fountainFactor, now, fadeIn / 3);
    this.connectWithPan(source, this.fountainGain, pan, this.midBus ?? this.masterGain!);
    source.start(now, Math.random() * source.buffer.duration);

    this.retireSynthTrickle(fadeIn);
    this.syncFountainLevel(fadeIn / 3, true);
  }

  /** Delicate sparkling water-trickle complement (`fountain-trickle.mp3`, CC0) at the spout corner. */
  private startFountainTrickle(recording: AudioBuffer): void {
    if (!this.ctx || this.fountainTrickleGain) return;
    const { ctx } = this;
    const now = ctx.currentTime;
    const { level, trickleShare, fadeIn, pan } = POND_CONFIG.sound.fountain;

    const source = ctx.createBufferSource();
    source.buffer = this.seamlessLoop(recording);
    source.loop = true;

    const sparkle = ctx.createBiquadFilter();
    sparkle.type = 'highpass';
    sparkle.frequency.value = 1100;
    sparkle.Q.value = 0.6;
    source.connect(sparkle);

    this.fountainFactor = this.fountainScale();
    const share = this.fountainGain ? trickleShare : 1;
    this.fountainTrickleGain = ctx.createGain();
    this.fountainTrickleGain.gain.setValueAtTime(0, now);
    this.fountainTrickleGain.gain.setTargetAtTime(
      level * share * this.fountainFactor,
      now,
      fadeIn / 3,
    );
    this.connectWithPan(
      sparkle,
      this.fountainTrickleGain,
      Math.min(0.85, pan + 0.04),
      this.midBus ?? this.masterGain!,
    );
    source.start(now, Math.random() * source.buffer.duration);
    this.retireSynthTrickle(fadeIn);
  }

  private retireSynthTrickle(fadeIn: number): void {
    if (!this.ctx || !this.trickleOut) return;
    const now = this.ctx.currentTime;
    this.trickleOut.gain.setTargetAtTime(0, now, fadeIn / 3);
    for (const trickle of this.trickleSources) trickle.stop(now + fadeIn * 3);
    this.trickleSources = [];
    this.trickleOut = null;
  }

  /**
   * A copy of a steady recording that loops without a seam: its end is laid over its start with
   * equal power (two stretches of water/rain/wind are unrelated noise), and MP3 padding is cut off.
   */
  private seamlessLoop(recording: AudioBuffer): AudioBuffer {
    const ctx = this.ctx as AudioContext;
    const { sampleRate, numberOfChannels } = recording;
    const trim = Math.min(Math.floor(sampleRate * 0.06), Math.floor(recording.length * 0.05));
    const usable = recording.length - trim * 2;
    const fade = Math.min(Math.floor(sampleRate * 2), Math.floor(usable * 0.25));
    const length = Math.max(1, usable - fade);
    const loop = ctx.createBuffer(numberOfChannels, length, sampleRate);
    for (let c = 0; c < numberOfChannels; c++) {
      const from = recording.getChannelData(c).subarray(trim, trim + usable);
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
    const bus = this.farBus ?? this.masterGain;
    const cfg = POND_CONFIG.sound.thunder;
    const pan = (Math.random() * 2 - 1) * cfg.panMax;

    // Recorded distant thunder rolls take over cleanly when `thunder-rolls.mp3` is bundled.
    const recorded = this.recordings.thunderRolls;
    if (recorded && recorded.duration > 1.5) {
      const slice = Math.min(between(cfg.sliceSeconds), recorded.duration);
      const room = Math.max(0, recorded.duration - slice);
      // Bright flashes catch the crisp clap-to-roll onset; dimmer flashes stay in the distant rumble tail.
      let offset: number;
      if (intensity > 0.72) {
        offset = Math.random() * Math.min(0.9, room);
      } else {
        const tailStart = Math.min(4.2, room * 0.45);
        offset = tailStart + Math.random() * Math.max(0, room - tailStart);
        if (room > slice && Math.abs(offset - this.thunderOffset) < slice * 0.4) {
          offset = tailStart + ((offset - tailStart + (room - tailStart) * 0.5) % Math.max(0.1, room - tailStart));
        }
      }
      this.thunderOffset = offset;

      const src = this.ctx.createBufferSource();
      src.buffer = recorded;
      src.playbackRate.value = 0.94 + Math.random() * 0.12;

      const gain = this.ctx.createGain();
      const peak = cfg.level * Math.min(1.15, Math.max(0.35, intensity));
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak, now + 0.35);
      gain.gain.setValueAtTime(peak * 0.85, now + slice * 0.45);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + slice);

      this.connectWithPan(src, gain, pan, bus);
      src.start(now, offset, slice + 0.08);
      return;
    }

    // Synthesized fallback: deep sub-rumble + subtle lower-mid harmonic body for phone speakers.
    const duration = 3.2 + Math.random() * 1.4;
    const noise = this.ensureThunderNoise();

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

    // Parallel mid-bass body lets distant thunder register warmly on small smartphone speakers.
    const midBody = this.ctx.createBiquadFilter();
    midBody.type = 'bandpass';
    midBody.frequency.setValueAtTime(215 + intensity * 45, now);
    midBody.frequency.exponentialRampToValueAtTime(130, now + duration);
    midBody.Q.value = 1.1;

    const midBodyGain = this.ctx.createGain();
    midBodyGain.gain.value = 0.38;

    const sum = this.ctx.createGain();
    const gain = this.ctx.createGain();
    gain.gain.setValueCurveAtTime(curve, now, duration);

    src.connect(lowpass);
    lowpass.connect(sum);
    src.connect(midBody);
    midBody.connect(midBodyGain);
    midBodyGain.connect(sum);
    this.connectWithPan(sum, gain, pan, bus);
    src.start(now, offset, duration + 0.05);
  }

  /** Builds the shared noise buffers during idle time after the first tap (not mid-animation). */
  private scheduleNoisePrebuild(): void {
    if (!this.ctx || (this.thunderNoise && this.gulpNoise.length > 0)) return;
    const build = () => {
      this.ensureGulpNoise();
      this.ensureThunderNoise();
    };
    const idle = (
      window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }
    ).requestIdleCallback;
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
    const bus = this.closeBus ?? this.masterGain;
    const clamped = Math.max(0.45, Math.min(intensity, 1.55));
    const drop = this.recordings.waterDrop;

    if (drop) {
      const src = this.ctx.createBufferSource();
      src.buffer = drop;
      src.playbackRate.value = (0.94 + Math.random() * 0.26) / (0.88 + clamped * 0.14);
      const dropGain = this.ctx.createGain();
      dropGain.gain.value = POND_CONFIG.sound.tactile.pelletDropLevel * clamped;
      this.connectWithPan(src, dropGain, panX, bus);
      src.start(now);
    }

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    // Upward resonant chirp simulates the air cavity collapse of a tiny water drop (softened when sampled drop is present).
    const startFreq = (480 + Math.random() * 240) / (0.85 + clamped * 0.18);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(startFreq * (2.05 + clamped * 0.12), now + 0.058);

    const peakGain = (drop ? 0.036 : 0.068) * clamped;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08 + clamped * 0.015);

    this.connectWithPan(osc, gain, panX, bus);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  /** Warm, resonant muffled water "bloop / gulp" when a koi eats at the surface. */
  public playKoiGulp(panX = 0, intensity = 1): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const bus = this.closeBus ?? this.masterGain;
    const scale = Math.min(intensity, 1.2);

    // 1. Low-mid water cavity gulp tone.
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const baseFreq = (175 + Math.random() * 55) / Math.max(0.85, Math.min(intensity, 1.25));

    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq * 0.78, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.95, now + 0.095);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.15, now + 0.16);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.13 * scale, now + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);

    this.connectWithPan(osc, gain, panX, bus);
    osc.start(now);
    osc.stop(now + 0.2);

    // 2. Organic water surface plop layer (`water-plop.mp3` when present, else filtered noise burst).
    const plop = this.recordings.waterPlop;
    if (plop && plop.duration > 0.4) {
      const slot = Math.floor(Math.random() * 3);
      const offset = Math.min(slot * 0.45 + 0.02, Math.max(0, plop.duration - 0.35));
      const src = this.ctx.createBufferSource();
      src.buffer = plop;
      src.playbackRate.value = 0.88 + Math.random() * 0.2;

      const lowpass = this.ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 820 + Math.random() * 240;
      lowpass.Q.value = 0.8;

      const plopGain = this.ctx.createGain();
      plopGain.gain.value = POND_CONFIG.sound.tactile.gulpPlopLevel * scale;
      src.connect(lowpass);
      this.connectWithPan(lowpass, plopGain, panX, bus);
      src.start(now, offset, 0.36);
      return;
    }

    const variants = this.ensureGulpNoise();
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = variants[Math.floor(Math.random() * variants.length)];

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(620 + Math.random() * 260, now);
    filter.Q.value = 1.6;

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.setValueAtTime(0.045 * scale, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

    noiseSrc.connect(filter);
    this.connectWithPan(filter, noiseGain, panX, bus);
    noiseSrc.start(now);
  }

  /** A frog or terrapin drops into the pond: a soft, deep "plop" with a little water in it. */
  public playPlop(panX = 0, intensity = 1): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const bus = this.closeBus ?? this.masterGain;
    const clamped = Math.max(0.55, Math.min(intensity, 1.35));
    const plop = this.recordings.waterPlop;

    if (plop && plop.duration > 0.4) {
      const slot = Math.floor(Math.random() * 3);
      const offset = Math.min(slot * 0.45 + 0.02, Math.max(0, plop.duration - 0.4));
      const src = this.ctx.createBufferSource();
      src.buffer = plop;
      src.playbackRate.value = (0.94 + Math.random() * 0.2) / Math.sqrt(clamped);

      const plopGain = this.ctx.createGain();
      plopGain.gain.value = POND_CONFIG.sound.tactile.plopSampleLevel * clamped;
      this.connectWithPan(src, plopGain, panX, bus);
      src.start(now, offset, 0.42);
      return;
    }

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
    this.connectWithPan(osc, gain, panX, bus);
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
    this.connectWithPan(band, sprayGain, panX, bus);
    spray.start(now);
  }

  /** A pond frog calls: a few short rolling croaks. `voice` (0..1) is the frog's own pitch. */
  public playFrogCall(panX: number, voice: number, croaks: number): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const { ctx } = this;
    const now = ctx.currentTime;
    const every = croakEvery(voice);
    const bus = this.midBus ?? this.masterGain;

    // Sampled tree-frog croaks (`frog-call.mp3`, 3 isolated slots) synced to each visual throat pulse.
    const recorded = this.recordings.frogCall;
    if (recorded && recorded.duration > 0.45) {
      const cfg = POND_CONFIG.sound.frogs;
      const startSlot = Math.floor(Math.random() * cfg.slotCount);
      const rate = 0.86 + voice * 0.28;
      for (let i = 0; i < croaks; i++) {
        const at = now + i * every;
        const slot = (startSlot + i) % cfg.slotCount;
        const offset = Math.min(slot * cfg.slotSeconds + 0.02, Math.max(0, recorded.duration - 0.44));
        const swell = 0.72 + 0.28 * Math.sin(((i + 0.7) / Math.max(1, croaks)) * Math.PI);

        const src = ctx.createBufferSource();
        src.buffer = recorded;
        src.playbackRate.value = rate * (0.97 + Math.random() * 0.06);

        const gain = ctx.createGain();
        gain.gain.value = cfg.sampleLevel * swell;
        this.connectWithPan(src, gain, panX, bus);
        src.start(at, offset, cfg.slotSeconds - 0.03);
      }
      return;
    }

    const length = 0.13;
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
    this.connectWithPan(soft, ctx.createGain(), panX, bus);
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
    this.masterGain = null;
    this.farBus = null;
    this.farMistFilter = null;
    this.midBus = null;
    this.closeBus = null;
    this.pinkNoise = null;
    this.rainLowGain = null;
    this.rainMidGain = null;
    this.rainHighGain = null;
    this.rainHighFilter = null;
    this.rainDrizzleLoopGain = null;
    this.rainLeavesLoopGain = null;
    this.rainHeavyLoopGain = null;
    this.windGain = null;
    this.windFilter = null;
    this.windLoopGain = null;
    this.waterLapLoopGain = null;
    this.cricketGain = null;
    this.cricketsLoopGain = null;
    this.trickleOut = null;
    this.trickleSources = [];
    this.rubVoice = null;
    this.fountainGain = null;
    this.fountainTrickleGain = null;
    this.bellBus = null;
    this.bell = null;
    this.birds = null;
    this.thunderNoise = null;
    this.gulpNoise = [];
    this.ambientStarted = false;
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
    this.cricketGain.connect(this.farBus ?? this.masterGain);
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
          const ring =
            Math.sin(t * pitch * Math.PI * 2) + 0.18 * Math.sin(t * pitch * 2.01 * Math.PI * 2);
          data[from + i] = ring * Math.max(0, swell) * beat;
        }
        at +=
          length + (Math.random() < 0.3 ? 1.6 + Math.random() * 1.8 : 0.35 + Math.random() * 0.5);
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

  /** Very gentle looping pink-noise garden water hush, fountain trickle, 3-band rain & breeze. */
  private startAmbientWater(): void {
    if (!this.ctx || !this.masterGain || this.ambientStarted) return;
    this.ambientStarted = true;

    const midBus = this.midBus ?? this.masterGain;
    const farBus = this.farBus ?? this.masterGain;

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
    this.pinkNoise = buffer;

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
    ambientGain.connect(midBus);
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
    this.fountainFactor = this.fountainScale();
    this.trickleOut.gain.value = this.fountainFactor;
    trickleBand.connect(trickleGain);
    trickleGain.connect(this.trickleOut);
    trickleHigh.connect(sparkleGain);
    sparkleGain.connect(this.trickleOut);
    this.connectWithPan(
      this.trickleOut,
      this.ctx.createGain(),
      POND_CONFIG.sound.fountain.pan,
      midBus,
    );
    trickleSrc.start(0, 1.3);
    this.trickleSources = [trickleSrc, lfo, lfoAmp];

    // Rain-on-pond procedural bed (deep downpour body + warm mid patter + crisp droplet shimmer).
    const rainSrc = this.ctx.createBufferSource();
    rainSrc.buffer = buffer;
    rainSrc.loop = true;

    const rainLowBand = this.ctx.createBiquadFilter();
    rainLowBand.type = 'bandpass';
    rainLowBand.frequency.value = 340;
    rainLowBand.Q.value = 0.6;

    const rainMidBand = this.ctx.createBiquadFilter();
    rainMidBand.type = 'bandpass';
    rainMidBand.frequency.value = 920;
    rainMidBand.Q.value = 0.72;

    const rainHighBand = this.ctx.createBiquadFilter();
    rainHighBand.type = 'highpass';
    rainHighBand.frequency.value = 2600;
    this.rainHighFilter = rainHighBand;

    this.rainLowGain = this.ctx.createGain();
    this.rainLowGain.gain.value = 0;
    this.rainMidGain = this.ctx.createGain();
    this.rainMidGain.gain.value = 0;
    this.rainHighGain = this.ctx.createGain();
    this.rainHighGain.gain.value = 0;

    rainSrc.connect(rainLowBand);
    rainSrc.connect(rainMidBand);
    rainSrc.connect(rainHighBand);
    rainLowBand.connect(this.rainLowGain);
    rainMidBand.connect(this.rainMidGain);
    rainHighBand.connect(this.rainHighGain);
    this.rainLowGain.connect(midBus);
    this.rainMidGain.connect(midBus);
    this.rainHighGain.connect(midBus);
    rainSrc.start(0, 0.7);

    // Garden wind hush through overhanging maple & cherry foliage (far bus).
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
    this.windGain.connect(farBus);
    windSrc.start(0, 2.1);

    // Apply any weather state set before audio unlocked.
    this.setWeather(this.rainStrength, this.windStrength, this.mistStrength);
  }

  private connectWithPan(
    source: AudioNode,
    gain: GainNode,
    panX: number,
    destination?: AudioNode,
  ): void {
    const dest = destination ?? this.masterGain;
    if (!this.ctx || !dest) return;
    source.connect(gain);
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.85, Math.min(0.85, panX));
      gain.connect(panner);
      panner.connect(dest);
    } else {
      gain.connect(dest);
    }
  }
}
