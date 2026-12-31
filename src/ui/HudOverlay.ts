import {
  POND_CONFIG,
  SEASON_OPTIONS,
  TIME_PRESETS,
  WEATHER_OPTIONS,
  WINTER_WEATHER_LABELS,
  type WeatherOptionMeta,
} from '../config/pondConfig';
import type { PondEngine, PondEnvironmentSnapshot } from '../core/PondEngine';
import type { PondSeason, WeatherCondition } from '../types/pond';
import { formatDecimalHours } from '../utils/clock';
import { getTimePeriodLabel } from '../weather/PondAtmosphere';

/** What somebody has already found out about the window in winter: its hint is never shown again on this device. */
const WIPED_STORAGE_KEY = 'koi-pond:has-wiped-v1';
const DRAWN_STORAGE_KEY = 'koi-pond:has-drawn-v1';
/** Milliseconds after the first wipe (or the first tap) until the hint about drawing, and how long it stays. */
const DRAW_HINT_AFTER = 14000;
const DRAW_HINT_STAYS = 12000;

function isKnown(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function remember(key: string): void {
  try {
    localStorage.setItem(key, '1');
  } catch {
    // Private browsing: shown again next time.
  }
}

/**
 * Minimalist, Zen-inspired HUD overlay keeping the pond water serene and unobstructed.
 *
 * Includes:
 * - A gentle first-load prompt that dissolves permanently after the first tap on the water; in winter
 *   another one after it, until two fingers have wiped the window for the first time, and later, for a
 *   moment, one that tells how to draw on it
 * - Bottom-right smoked-glass column: sound waveform toggle above the settings popover button
 * - Settings popover: Live Local Time, 24h Time of Day slider & quick presets, 9 Weather conditions
 *   (in winter snow instead of rain), garden Season (Autumn / Sakura / Winter), and Koi School count (6–10)
 */
export class HudOverlay {
  private readonly root: HTMLElement;
  private readonly hintEl: HTMLElement;
  /** In winter, once: that two fingers wipe the fogged-up window. */
  private readonly wipeHintEl: HTMLElement;
  /** Later, for a moment: that a finger held still breathes on the glass and can draw. */
  private readonly drawHintEl: HTMLElement;
  private readonly soundBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly panelEl: HTMLElement;
  private readonly liveTimeBtn: HTMLButtonElement;
  private readonly timeReadoutEl: HTMLElement;
  private readonly timeSliderEl: HTMLInputElement;
  private readonly timePresetButtons = new Map<number, HTMLButtonElement>();
  private readonly weatherReadoutEl: HTMLElement;
  private readonly weatherButtons = new Map<WeatherCondition, HTMLButtonElement>();
  private readonly seasonButtons = new Map<PondSeason, HTMLButtonElement>();
  private readonly countValueEl: HTMLElement;
  private readonly koiMinusBtn: HTMLButtonElement;
  private readonly koiPlusBtn: HTMLButtonElement;

  private readonly unsubscribeEnv: () => void;
  private readonly clockTickTimer: number;
  private menuOpen = false;
  private seasonTimer = 0;
  private readonly weatherGridEl = document.createElement('div');
  /** Whether the weather chips read as snow. */
  private snowChips = false;
  private hintDone = false;
  private hasWiped = isKnown(WIPED_STORAGE_KEY);
  private hasDrawn = isKnown(DRAWN_STORAGE_KEY);
  private drawHintTimer = 0;
  private drawHintDue = false;

  constructor(private readonly engine: PondEngine) {
    this.root = document.createElement('div');
    this.root.className = 'hud-root';

    // 1. Quiet fade-away whisper prompt for first-time visitors.
    this.hintEl = document.createElement('div');
    this.hintEl.className = 'pond-hint';
    this.hintEl.setAttribute('aria-live', 'polite');
    this.hintEl.innerHTML = `
      <span class="pond-hint__jp">タップやフリックで餌をまく</span>
      <span class="pond-hint__en">Tap or flick to scatter feed</span>
    `;
    this.wipeHintEl = document.createElement('div');
    this.wipeHintEl.className = 'pond-hint pond-hint--later pond-hint--hidden';
    this.wipeHintEl.setAttribute('aria-live', 'polite');
    this.drawHintEl = document.createElement('div');
    this.drawHintEl.className = 'pond-hint pond-hint--hidden';
    this.drawHintEl.setAttribute('aria-live', 'polite');

    // 2. Smoked-glass buttons stacked in the bottom-right corner.
    const controls = document.createElement('div');
    controls.className = 'hud-controls';

    this.soundBtn = document.createElement('button');
    this.soundBtn.id = 'btn-sound';
    this.soundBtn.type = 'button';
    this.soundBtn.className = 'hud-icon-btn';
    this.soundBtn.setAttribute('aria-label', 'Toggle pond audio');
    this.renderSoundIcon(this.engine.isMuted);
    this.soundBtn.addEventListener('click', () => {
      const muted = this.engine.toggleMute();
      this.renderSoundIcon(muted);
    });

    this.menuBtn = document.createElement('button');
    this.menuBtn.id = 'btn-menu';
    this.menuBtn.type = 'button';
    this.menuBtn.className = 'hud-icon-btn';
    this.menuBtn.setAttribute('aria-label', 'Pond weather and lighting settings');
    this.menuBtn.setAttribute('aria-expanded', 'false');
    this.menuBtn.innerHTML = `
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 8h7.4M18.6 8H20M4 16h1.4M12.6 16H20"></path>
        <circle cx="15" cy="8" r="2.7"></circle>
        <circle cx="9" cy="16" r="2.7"></circle>
      </svg>
    `;
    this.menuBtn.addEventListener('click', () => this.toggleMenu());

    controls.append(this.soundBtn, this.menuBtn);

    // 3. Compact settings popover: Live time, Timing, Weather, Season, Koi School.
    this.panelEl = document.createElement('section');
    this.panelEl.id = 'pond-settings-panel';
    this.panelEl.className = 'hud-panel';
    this.panelEl.setAttribute('aria-label', 'Pond settings');
    this.panelEl.hidden = true;

    // 3a. The clock of this device
    const liveRow = document.createElement('div');
    liveRow.className = 'hud-live-row';

    this.liveTimeBtn = document.createElement('button');
    this.liveTimeBtn.id = 'btn-time-live';
    this.liveTimeBtn.type = 'button';
    this.liveTimeBtn.className = 'hud-live-btn';
    this.liveTimeBtn.innerHTML = `
      <span class="hud-live-btn__dot" aria-hidden="true"></span>
      <span class="hud-live-btn__text">Live Local Time</span>
    `;
    this.liveTimeBtn.addEventListener('click', () => this.engine.setTimeMode('live'));
    liveRow.append(this.liveTimeBtn);

    // 3b. Time of Day customization
    const timeSection = document.createElement('div');
    timeSection.className = 'hud-section hud-section--time';

    const timeHeader = document.createElement('div');
    timeHeader.className = 'hud-section__header';

    const timeLabel = document.createElement('span');
    timeLabel.className = 'hud-panel__label';
    timeLabel.textContent = 'Time of Day';

    this.timeReadoutEl = document.createElement('span');
    this.timeReadoutEl.id = 'hud-time-readout';
    this.timeReadoutEl.className = 'hud-section__value';

    timeHeader.append(timeLabel, this.timeReadoutEl);

    this.timeSliderEl = document.createElement('input');
    this.timeSliderEl.id = 'input-time-slider';
    this.timeSliderEl.type = 'range';
    this.timeSliderEl.className = 'hud-slider';
    this.timeSliderEl.min = '0';
    this.timeSliderEl.max = '23.75';
    this.timeSliderEl.step = '0.25';
    this.timeSliderEl.setAttribute('aria-label', 'Customize time of day');
    this.timeSliderEl.addEventListener('input', () => {
      this.engine.setCustomTime(Number(this.timeSliderEl.value), 'scrub');
    });

    const timePresetGrid = document.createElement('div');
    timePresetGrid.className = 'hud-chip-grid hud-chip-grid--3';

    for (const preset of TIME_PRESETS) {
      const btn = document.createElement('button');
      btn.id = `btn-time-${preset.id}`;
      btn.type = 'button';
      btn.className = 'hud-chip-btn';
      btn.innerHTML = `<span class="hud-chip-btn__title">${preset.label}</span>`;
      btn.addEventListener('click', () => {
        this.engine.setCustomTime(preset.hours, 'preset');
      });
      this.timePresetButtons.set(preset.hours, btn);
      timePresetGrid.appendChild(btn);
    }

    timeSection.append(timeHeader, this.timeSliderEl, timePresetGrid);

    // 3c. Weather customization
    const weatherSection = document.createElement('div');
    weatherSection.className = 'hud-section hud-section--weather';

    const weatherHeader = document.createElement('div');
    weatherHeader.className = 'hud-section__header';

    const weatherLabel = document.createElement('span');
    weatherLabel.className = 'hud-panel__label';
    weatherLabel.textContent = 'Weather';

    this.weatherReadoutEl = document.createElement('span');
    this.weatherReadoutEl.id = 'hud-weather-readout';
    this.weatherReadoutEl.className = 'hud-section__value';

    weatherHeader.append(weatherLabel, this.weatherReadoutEl);

    const weatherGrid = this.weatherGridEl;
    weatherGrid.className = 'hud-chip-grid hud-chip-grid--3';

    for (const opt of WEATHER_OPTIONS) {
      const btn = document.createElement('button');
      btn.id = `btn-weather-${opt.id}`;
      btn.type = 'button';
      btn.className = 'hud-chip-btn hud-weather-btn';
      btn.addEventListener('click', () => {
        this.engine.setWeather(opt.id);
      });
      this.weatherButtons.set(opt.id, btn);
      weatherGrid.appendChild(btn);
    }

    this.renderWeatherChips(false);
    weatherSection.append(weatherHeader, weatherGrid);

    // 3d. Garden season
    const seasonRow = document.createElement('div');
    seasonRow.className = 'hud-koi-row hud-season-row';

    const seasonLabel = document.createElement('span');
    seasonLabel.className = 'hud-panel__label';
    seasonLabel.textContent = 'Season';

    const seasonGroup = document.createElement('div');
    seasonGroup.className = 'hud-segmented';
    seasonGroup.setAttribute('role', 'group');
    seasonGroup.setAttribute('aria-label', 'Season');
    for (const { id, label, jpLabel } of SEASON_OPTIONS) {
      const btn = document.createElement('button');
      btn.id = `btn-season-${id}`;
      btn.type = 'button';
      btn.className = `hud-segmented__btn hud-segmented__btn--${id}`;
      btn.title = `${label} · ${jpLabel}`;
      btn.innerHTML = `${SEASON_ICONS[id]}<span>${label}</span>`;
      btn.addEventListener('click', () => this.chooseSeason(id));
      this.seasonButtons.set(id, btn);
      seasonGroup.appendChild(btn);
    }
    seasonRow.append(seasonLabel, seasonGroup);

    // 3e. Koi School count
    const koiRow = document.createElement('div');
    koiRow.className = 'hud-koi-row hud-koi-row--count';

    const koiLabel = document.createElement('span');
    koiLabel.className = 'hud-panel__label';
    koiLabel.textContent = 'Koi School';

    const stepper = document.createElement('div');
    stepper.className = 'hud-stepper';

    const minusBtn = document.createElement('button');
    minusBtn.id = 'btn-koi-minus';
    minusBtn.type = 'button';
    minusBtn.className = 'hud-step-btn';
    minusBtn.setAttribute('aria-label', 'Decrease koi count');
    minusBtn.textContent = '−';

    this.countValueEl = document.createElement('span');
    this.countValueEl.id = 'koi-count-value';
    this.countValueEl.className = 'hud-step-value';
    this.countValueEl.textContent = String(this.engine.koiCount);

    const plusBtn = document.createElement('button');
    plusBtn.id = 'btn-koi-plus';
    plusBtn.type = 'button';
    plusBtn.className = 'hud-step-btn';
    plusBtn.setAttribute('aria-label', 'Increase koi count');
    plusBtn.textContent = '+';

    minusBtn.addEventListener('click', () => {
      const next = Math.max(POND_CONFIG.koi.minCount, this.engine.koiCount - 1);
      this.engine.setKoiCount(next);
      this.renderKoiCount();
    });

    plusBtn.addEventListener('click', () => {
      const next = Math.min(POND_CONFIG.koi.maxCount, this.engine.koiCount + 1);
      this.engine.setKoiCount(next);
      this.renderKoiCount();
    });
    this.koiMinusBtn = minusBtn;
    this.koiPlusBtn = plusBtn;

    stepper.append(minusBtn, this.countValueEl, plusBtn);
    koiRow.append(koiLabel, stepper);
    this.renderKoiCount();

    this.panelEl.append(liveRow, timeSection, weatherSection, seasonRow, koiRow);

    this.root.append(this.hintEl, this.wipeHintEl, this.drawHintEl, this.panelEl, controls);
    document.body.appendChild(this.root);

    this.unsubscribeEnv = this.engine.onEnvironmentChange((snapshot) => {
      this.syncEnvironmentUI(snapshot);
    });

    // Keep live time readout crisp every 30 s while in Live time mode.
    this.clockTickTimer = window.setInterval(() => {
      const snap = this.engine.getEnvironmentState();
      if (snap.settings.timeMode === 'live') {
        this.syncEnvironmentUI(snap);
      }
    }, 30_000);

    // Close settings popover smoothly if user taps back onto the water (that tap doesn't feed:
    // PondEngine asks `isMenuOpen` first), or presses Escape.
    window.addEventListener('pointerdown', this.onOutsidePointerDown, { passive: true });
    window.addEventListener('keydown', this.onKeyDown);
  }

  /** True while the settings popover is open. */
  public get isMenuOpen(): boolean {
    return this.menuOpen;
  }

  /** Permanently fades away the initial feeding whisper hint after first interaction. */
  public dismissHint(): void {
    this.hintEl.classList.add('pond-hint--hidden');
    this.hintDone = true;
    this.renderWindowHints();
  }

  /** They have found out how to wipe the window: never shown again on this device. */
  public dismissWipeHint(): void {
    if (this.hasWiped) return;
    this.hasWiped = true;
    remember(WIPED_STORAGE_KEY);
    this.renderWindowHints();
  }

  /** They have drawn on the window: never shown again on this device. */
  public dismissDrawHint(): void {
    if (this.hasDrawn) return;
    this.hasDrawn = true;
    remember(DRAWN_STORAGE_KEY);
    this.renderWindowHints();
  }

  /** The window fogs up in winter: says once how to wipe it, when the feeding hint has gone, and later how to draw on it. */
  private renderWindowHints(): void {
    const foggy = this.hintDone && this.snowChips && this.engine.windowFogsUp;
    const wipes = navigator.maxTouchPoints > 1;
    const due = foggy && !this.hasWiped && wipes;
    if (foggy && !this.hasDrawn && !due && this.drawHintTimer === 0) {
      this.drawHintTimer = window.setTimeout(() => {
        this.drawHintDue = true;
        this.renderWindowHints();
        this.drawHintTimer = window.setTimeout(() => {
          this.drawHintDue = false;
          this.renderWindowHints();
        }, DRAW_HINT_STAYS);
      }, DRAW_HINT_AFTER);
    }
    const draws = foggy && !this.hasDrawn && this.drawHintDue;
    if (draws && !this.drawHintEl.childElementCount) {
      this.drawHintEl.innerHTML = `
        <span class="pond-hint__jp">指を長くあてて、曇りに描く</span>
        <span class="pond-hint__en">Hold a finger still, then draw in the fog</span>
      `;
    }
    this.drawHintEl.classList.toggle('pond-hint--hidden', !draws);
    if (due && !this.wipeHintEl.childElementCount) {
      this.wipeHintEl.innerHTML = `
        <span class="pond-hint__jp">二本指で窓の曇りをぬぐう</span>
        <span class="pond-hint__en">Wipe the window with two fingers</span>
      `;
    }
    this.wipeHintEl.classList.toggle('pond-hint--hidden', !due);
  }

  public dispose(): void {
    window.removeEventListener('pointerdown', this.onOutsidePointerDown);
    window.removeEventListener('keydown', this.onKeyDown);
    window.clearInterval(this.clockTickTimer);
    window.clearTimeout(this.seasonTimer);
    window.clearTimeout(this.drawHintTimer);
    this.unsubscribeEnv();
    this.root.remove();
  }

  private readonly onOutsidePointerDown = (e: PointerEvent): void => {
    if (!this.menuOpen) return;
    if (!(e.target as HTMLElement | null)?.closest('.hud-root')) {
      this.setMenuOpen(false);
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.menuOpen) return;
    const focusWasInside = this.panelEl.contains(document.activeElement);
    this.setMenuOpen(false);
    if (focusWasInside) this.menuBtn.focus();
  };

  /** Marks the choice at once; the garden is repainted right after that has been drawn. */
  private chooseSeason(season: PondSeason): void {
    this.renderSeason(season);
    window.clearTimeout(this.seasonTimer);
    this.seasonTimer = window.setTimeout(() => this.engine.setSeason(season), 50);
  }

  private renderSeason(season: PondSeason): void {
    for (const [id, btn] of this.seasonButtons) {
      btn.classList.toggle('hud-segmented__btn--active', id === season);
      btn.setAttribute('aria-pressed', String(id === season));
    }
  }

  /** Icons and names of the weather chips: rain, or in winter snow. */
  private renderWeatherChips(snow: boolean): void {
    this.snowChips = snow;
    this.weatherGridEl.classList.toggle('hud-chip-grid--snow', snow);
    this.renderWindowHints();
    for (const [id, btn] of this.weatherButtons) {
      btn.innerHTML = `
        <span class="hud-weather-btn__icon" aria-hidden="true">${renderWeatherSvg(id, snow)}</span>
        <span class="hud-chip-btn__title">${weatherNames(id, snow)?.shortLabel ?? ''}</span>
      `;
    }
  }

  private renderKoiCount(): void {
    const count = this.engine.koiCount;
    this.countValueEl.textContent = String(count);
    this.koiMinusBtn.disabled = count <= POND_CONFIG.koi.minCount;
    this.koiPlusBtn.disabled = count >= POND_CONFIG.koi.maxCount;
  }

  private toggleMenu(): void {
    this.setMenuOpen(!this.menuOpen);
  }

  private setMenuOpen(open: boolean): void {
    this.menuOpen = open;
    this.panelEl.hidden = !open;
    this.menuBtn.setAttribute('aria-expanded', String(open));
    this.menuBtn.classList.toggle('hud-icon-btn--active', open);
    this.hintEl.classList.toggle('pond-hint--suppressed', open);
    this.wipeHintEl.classList.toggle('pond-hint--suppressed', open);
    this.drawHintEl.classList.toggle('pond-hint--suppressed', open);
  }

  private syncEnvironmentUI(snapshot: PondEnvironmentSnapshot): void {
    const { settings, atmosphere } = snapshot;
    const isLiveTime = settings.timeMode === 'live';
    const isWinter = settings.season === 'winter';
    const timeStr = formatDecimalHours(atmosphere.timeHours);
    const period = getTimePeriodLabel(atmosphere.timeHours);

    // 1. Live time button.
    this.liveTimeBtn.classList.toggle('hud-live-btn--active', isLiveTime);
    this.liveTimeBtn.setAttribute('aria-pressed', String(isLiveTime));

    // 2. Time slider & quick presets.
    const snappedSlider = Math.round(atmosphere.timeHours * 4) / 4;
    if (document.activeElement !== this.timeSliderEl) {
      this.timeSliderEl.value = String(Math.min(23.75, Math.max(0, snappedSlider)));
    }
    this.timeReadoutEl.textContent =
      isLiveTime
        ? `Live · ${timeStr} ${period.label}`
        : `${timeStr} · ${period.label}`;

    for (const [presetHours, btn] of this.timePresetButtons) {
      const active =
        !isLiveTime && Math.abs(settings.customTimeHours - presetHours) < 0.35;
      btn.classList.toggle('hud-chip-btn--active', active);
    }

    // 3. Weather chips.
    if (isWinter !== this.snowChips) this.renderWeatherChips(isWinter);
    this.weatherReadoutEl.textContent = weatherNames(settings.weather, isWinter)?.label ?? '';
    for (const [id, btn] of this.weatherButtons) {
      btn.classList.toggle('hud-chip-btn--active', id === settings.weather);
    }

    // 4. Season.
    this.renderSeason(settings.season);
  }

  /** Five-bar sound wave; muted, the bars sink and a slash crosses them. */
  private renderSoundIcon(muted: boolean): void {
    const bars = (muted ? [2, 4, 6, 4, 2] : [4, 9, 14, 9, 4])
      .map((height, i) => `M${4 + i * 4} ${12 - height / 2}v${height}`)
      .join('');
    this.soundBtn.setAttribute('aria-pressed', String(!muted));
    this.soundBtn.classList.toggle('hud-icon-btn--muted', muted);
    this.soundBtn.innerHTML = `
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" aria-hidden="true">
        <path d="${bars}"></path>
        ${muted ? '<path d="M4.5 19.5l15-15"></path>' : ''}
      </svg>
    `;
  }
}

/** Maple leaf, notched cherry blossom and snow crystal, in the button's own colour. */
const SEASON_ICONS: Readonly<Record<PondSeason, string>> = {
  autumn:
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9.3 15.9L6.7 16.6L8.3 14.4L7 14.1L5.8 13.5L2.1 11.6L6.2 10.8L7.5 10.6L6.3 9L4.5 4.7L8.6 6.9L10.2 8.2L10.3 5.8L12 1L13.7 5.8L13.8 8.2L15.4 6.9L19.5 4.7L17.7 9L16.5 10.6L17.8 10.8L21.9 11.6L18.2 13.5L17 14.1L15.7 14.4L17.3 16.6L14.7 15.9L12.8 16.6L12.6 23.4L11.4 23.4L11.2 16.6Z"></path></svg>',
  sakura:
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 10.3C8 7.9 5.8 3.8 9.8 1.6L12 3.4L14.2 1.6C18.2 3.8 16 7.9 12 10.3ZM14 11.8C15.1 7.2 18.3 3.9 21.6 7L20.6 9.6L22.9 11.1C22.1 15.6 17.5 14.8 14 11.8ZM13.2 14.1C17.9 13.7 22.1 15.8 20.1 19.8L17.3 19.7L16.6 22.4C12.1 23 11.5 18.4 13.2 14.1ZM10.8 14.1C12.5 18.4 11.9 23 7.4 22.4L6.7 19.7L3.9 19.8C1.9 15.8 6.1 13.7 10.8 14.1ZM10 11.8C6.5 14.8 1.9 15.6 1.1 11.1L3.4 9.6L2.4 7C5.7 3.9 8.9 7.2 10 11.8Z"></path></svg>',
  winter:
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M3.34 7l17.32 10M3.34 17l17.32-10M9.2 3.6L12 6.4l2.8-2.8M9.2 20.4l2.8-2.8 2.8 2.8M3.4 11.2l3.8-1-1-3.8M20.6 12.8l-3.8 1 1 3.8M6.2 17.6l1-3.8-3.8-1M17.8 6.4l-1 3.8 3.8 1"></path></svg>',
};

/** What a kind of weather is called: in winter the wet ones are snow. */
function weatherNames(
  weather: WeatherCondition,
  isWinter: boolean,
): Pick<WeatherOptionMeta, 'label' | 'shortLabel'> | undefined {
  return (isWinter ? WINTER_WEATHER_LABELS[weather] : undefined) ?? WEATHER_OPTIONS.find((w) => w.id === weather);
}

/** Winter's snow, from a few flakes to a squall, in place of the four kinds of rain. */
const SNOW_ICONS: Readonly<Partial<Record<WeatherCondition, string>>> = {
  drizzle: '<path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"></path><path stroke-width="2.4" d="M8.5 18.5h.01M13 21h.01M16 17.5h.01"></path>',
  rain: '<path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"></path><path stroke-width="2.4" d="M8 16.5h.01M8 21h.01M12 18.5h.01M16 16.5h.01M16 21h.01"></path>',
  heavyRain:
    '<path d="M12 2.5v19M3.77 7.25l16.46 9.5M3.77 16.75l16.46-9.5M9.4 4.4L12 7l2.6-2.6M9.4 19.6L12 17l2.6 2.6M3.6 11.1l3.5-1-.9-3.5M20.4 12.9l-3.5 1 .9 3.5M6.2 17.4l.9-3.5-3.5-1M17.8 6.6l-.9 3.5 3.5 1"></path>',
  thunderstorm:
    '<path d="M3 8.5h10.5a2.6 2.6 0 1 0-2.5-3.3M3 13h15.5a2.6 2.6 0 1 1-2.5 3.3"></path><path stroke-width="2.4" d="M4.5 18h.01M9 20.5h.01M10.5 16.7h.01M18.5 7.5h.01"></path>',
};

/** Crisp minimalist inline SVG icons for each supported pond weather condition. */
function renderWeatherSvg(weather: WeatherCondition, isWinter: boolean): string {
  const snow = isWinter ? SNOW_ICONS[weather] : undefined;
  if (snow) {
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${snow}</svg>`;
  }
  switch (weather) {
    case 'clear':
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path></svg>`;
    case 'partlyCloudy':
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v2M4.93 4.93l1.41 1.41M20 12h2M19.07 4.93l-1.41 1.41M15.95 11.65a4 4 0 0 0-7.45-2.06"></path><path d="M17 19H7a4 4 0 1 1 .8-7.92A4.5 4.5 0 0 1 16.5 13a3 3 0 0 1 .5 6Z"></path></svg>`;
    case 'overcast':
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"></path></svg>`;
    case 'mist':
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h14M5 12h16M3 16h12M7 20h10"></path></svg>`;
    case 'windy':
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2"></path><path d="M9.6 4.6A2 2 0 1 1 11 8H2"></path><path d="M12.6 19.4A2 2 0 1 0 14 16H2"></path></svg>`;
    case 'drizzle':
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"></path><path d="M8 19v1M12 20v1M16 19v1"></path></svg>`;
    case 'rain':
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"></path><path d="M8 16l-1 4M12 16l-1 4M16 16l-1 4"></path></svg>`;
    case 'heavyRain':
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"></path><path d="M7 15l-1.5 5M11 15l-1.5 5M15 15l-1.5 5M18.5 15l-1.2 4"></path></svg>`;
    case 'thunderstorm':
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16.326A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 .5 8.973"></path><path d="m13 12-3 5h4l-3 5"></path></svg>`;
  }
}
