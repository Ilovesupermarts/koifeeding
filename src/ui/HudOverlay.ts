import { POND_CONFIG, TIME_PRESETS, WEATHER_OPTIONS } from '../config/pondConfig';
import type { PondEngine, PondEnvironmentSnapshot } from '../core/PondEngine';
import type { WeatherCondition } from '../types/pond';
import { getTimePeriodLabel } from '../weather/PondAtmosphere';
import { formatDecimalHours } from '../weather/WeatherService';
import type { ImmersiveMode } from './ImmersiveMode';

/**
 * Minimalist, Zen-inspired HUD overlay keeping the pond water serene and unobstructed.
 *
 * Includes:
 * - Top-left frosted-glass Location & Weather corner badge (location pin, city name, weather icon & condition)
 * - A gentle first-load prompt that dissolves permanently after the first tap on the water
 * - Bottom-right matte-glass controls: audio mute toggle + settings popover
 * - Settings popover: Live Local sync, 24h Time of Day slider & quick presets, 9 Weather conditions
 *   (snow excluded), Koi School count (6–10), and Full Screen switch (where supported)
 */
export class HudOverlay {
  private readonly root: HTMLElement;
  private readonly locationBadgeBtn: HTMLButtonElement;
  private readonly locationNameEl: HTMLElement;
  private readonly weatherIconEl: HTMLElement;
  private readonly weatherTextEl: HTMLElement;
  private readonly liveDotEl: HTMLElement;

  private readonly hintEl: HTMLElement;
  private readonly soundBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly panelEl: HTMLElement;
  private readonly liveSyncBtn: HTMLButtonElement;
  private readonly refreshLocBtn: HTMLButtonElement;
  private readonly timeReadoutEl: HTMLElement;
  private readonly timeSliderEl: HTMLInputElement;
  private readonly timePresetButtons = new Map<number, HTMLButtonElement>();
  private readonly weatherReadoutEl: HTMLElement;
  private readonly weatherButtons = new Map<WeatherCondition, HTMLButtonElement>();
  private readonly countValueEl: HTMLElement;
  private readonly koiMinusBtn: HTMLButtonElement;
  private readonly koiPlusBtn: HTMLButtonElement;
  private readonly immersiveBtn: HTMLButtonElement | null = null;

  private readonly unsubscribeImmersive: (() => void) | null = null;
  private readonly unsubscribeEnv: () => void;
  private readonly clockTickTimer: number;
  private menuOpen = false;

  constructor(
    private readonly engine: PondEngine,
    private readonly immersive: ImmersiveMode,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'hud-root';

    // 1. Top-left subtle corner Location & Weather badge.
    this.locationBadgeBtn = document.createElement('button');
    this.locationBadgeBtn.id = 'btn-location-weather';
    this.locationBadgeBtn.type = 'button';
    this.locationBadgeBtn.className = 'hud-location-badge';
    this.locationBadgeBtn.setAttribute('aria-label', 'Current location and weather. Tap to customize.');
    this.locationBadgeBtn.innerHTML = `
      <span class="hud-loc__pin" aria-hidden="true">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path>
          <circle cx="12" cy="10" r="3"></circle>
        </svg>
      </span>
      <span class="hud-loc__name" id="hud-location-name">Garden Pond</span>
      <span class="hud-loc__dot" aria-hidden="true"></span>
      <span class="hud-loc__weather-icon" aria-hidden="true"></span>
      <span class="hud-loc__weather-text" id="hud-weather-text">Clear</span>
      <span class="hud-loc__live-dot" aria-hidden="true"></span>
    `;
    this.locationNameEl = this.locationBadgeBtn.querySelector('.hud-loc__name') as HTMLElement;
    this.weatherIconEl = this.locationBadgeBtn.querySelector('.hud-loc__weather-icon') as HTMLElement;
    this.weatherTextEl = this.locationBadgeBtn.querySelector('.hud-loc__weather-text') as HTMLElement;
    this.liveDotEl = this.locationBadgeBtn.querySelector('.hud-loc__live-dot') as HTMLElement;
    this.locationBadgeBtn.addEventListener('click', () => this.toggleMenu());

    // 2. Quiet fade-away whisper prompt for first-time visitors.
    this.hintEl = document.createElement('div');
    this.hintEl.className = 'pond-hint';
    this.hintEl.setAttribute('aria-live', 'polite');
    this.hintEl.innerHTML = `
      <span class="pond-hint__jp">タップやフリックで餌をまく</span>
      <span class="pond-hint__en">Tap or flick to scatter feed</span>
    `;

    // 3. Subtle frosted-glass bottom-right corner controls.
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
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4"></circle>
        <path d="M12 3v2M12 19v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M3 12h2M19 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
      </svg>
    `;
    this.menuBtn.addEventListener('click', () => this.toggleMenu());

    controls.append(this.soundBtn, this.menuBtn);

    // 4. Compact settings popover: Live sync, Timing, Weather, Koi School, Full Screen.
    this.panelEl = document.createElement('section');
    this.panelEl.id = 'pond-settings-panel';
    this.panelEl.className = 'hud-panel';
    this.panelEl.setAttribute('aria-label', 'Pond settings');
    this.panelEl.hidden = true;

    // 4a. Live Location & Weather sync header
    const liveRow = document.createElement('div');
    liveRow.className = 'hud-live-row';

    this.liveSyncBtn = document.createElement('button');
    this.liveSyncBtn.id = 'btn-env-live';
    this.liveSyncBtn.type = 'button';
    this.liveSyncBtn.className = 'hud-live-btn';
    this.liveSyncBtn.innerHTML = `
      <span class="hud-live-btn__dot" aria-hidden="true"></span>
      <span class="hud-live-btn__text">Live Local Time &amp; Weather</span>
    `;
    this.liveSyncBtn.addEventListener('click', () => {
      this.engine.resetToLive();
    });

    this.refreshLocBtn = document.createElement('button');
    this.refreshLocBtn.id = 'btn-refresh-location';
    this.refreshLocBtn.type = 'button';
    this.refreshLocBtn.className = 'hud-mini-btn';
    this.refreshLocBtn.setAttribute('aria-label', 'Refresh current location and weather');
    this.refreshLocBtn.title = 'Refresh location';
    this.refreshLocBtn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-2.64-6.36"></path>
        <polyline points="21 3 21 9 15 9"></polyline>
      </svg>
    `;
    this.refreshLocBtn.addEventListener('click', () => {
      this.refreshLocBtn.classList.add('hud-mini-btn--spin');
      void this.engine.refreshLocation().finally(() => {
        window.setTimeout(() => this.refreshLocBtn.classList.remove('hud-mini-btn--spin'), 450);
      });
    });

    liveRow.append(this.liveSyncBtn, this.refreshLocBtn);

    // 4b. Time of Day customization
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

    // 4c. Weather customization (snow excluded)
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

    const weatherGrid = document.createElement('div');
    weatherGrid.className = 'hud-chip-grid hud-chip-grid--3';

    for (const opt of WEATHER_OPTIONS) {
      const btn = document.createElement('button');
      btn.id = `btn-weather-${opt.id}`;
      btn.type = 'button';
      btn.className = 'hud-chip-btn hud-weather-btn';
      btn.innerHTML = `
        <span class="hud-weather-btn__icon" aria-hidden="true">${renderWeatherSvg(opt.id, false)}</span>
        <span class="hud-chip-btn__title">${opt.shortLabel}</span>
      `;
      btn.addEventListener('click', () => {
        this.engine.setCustomWeather(opt.id);
      });
      this.weatherButtons.set(opt.id, btn);
      weatherGrid.appendChild(btn);
    }

    weatherSection.append(weatherHeader, weatherGrid);

    // 4d. Koi School count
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

    this.panelEl.append(liveRow, timeSection, weatherSection, koiRow);

    // 4e. Immersive full screen switch (hides the status bar & navigation buttons).
    if (this.immersive.isSupported) {
      const fsRow = document.createElement('div');
      fsRow.className = 'hud-koi-row hud-fs-row';

      const fsLabel = document.createElement('span');
      fsLabel.className = 'hud-panel__label';
      fsLabel.textContent = 'Full Screen';

      const fsBtn = document.createElement('button');
      fsBtn.id = 'btn-fullscreen';
      fsBtn.type = 'button';
      fsBtn.className = 'hud-switch';
      fsBtn.dataset.immersiveToggle = '';
      fsBtn.setAttribute('role', 'switch');
      fsBtn.setAttribute('aria-label', 'Hide status bar and navigation buttons');
      fsBtn.innerHTML = '<span class="hud-switch__thumb" aria-hidden="true"></span>';
      fsBtn.addEventListener('click', () => {
        this.immersive.setEnabled(!this.immersive.isEnabled);
        this.renderImmersiveSwitch();
      });

      fsRow.append(fsLabel, fsBtn);
      this.panelEl.appendChild(fsRow);
      this.immersiveBtn = fsBtn;
      this.unsubscribeImmersive = this.immersive.onChange(() => this.renderImmersiveSwitch());
      this.renderImmersiveSwitch();
    }

    this.root.append(this.locationBadgeBtn, this.hintEl, this.panelEl, controls);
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
  }

  public dispose(): void {
    window.removeEventListener('pointerdown', this.onOutsidePointerDown);
    window.removeEventListener('keydown', this.onKeyDown);
    window.clearInterval(this.clockTickTimer);
    this.unsubscribeImmersive?.();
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
    this.locationBadgeBtn.classList.toggle('hud-location-badge--active', open);
    this.hintEl.classList.toggle('pond-hint--suppressed', open);
  }

  private renderImmersiveSwitch(): void {
    if (!this.immersiveBtn) return;
    const on = this.immersive.isEnabled;
    this.immersiveBtn.setAttribute('aria-checked', String(on));
    this.immersiveBtn.classList.toggle('hud-switch--on', on);
  }

  private syncEnvironmentUI(snapshot: PondEnvironmentSnapshot): void {
    const { settings, live, atmosphere } = snapshot;
    const isAllLive = settings.timeMode === 'live' && settings.weatherMode === 'live';
    const isNight = atmosphere.nightFactor >= 0.55;
    const activeWeatherMeta = WEATHER_OPTIONS.find((w) => w.id === atmosphere.weather);
    const weatherShort = activeWeatherMeta?.label ?? 'Clear';
    const timeStr = formatDecimalHours(atmosphere.timeHours);
    const period = getTimePeriodLabel(atmosphere.timeHours);

    // 1. Update top-left corner Location & Weather badge.
    this.locationNameEl.textContent = live.locationName;
    this.weatherIconEl.innerHTML = renderWeatherSvg(atmosphere.weather, isNight);

    const tempPart =
      settings.weatherMode === 'live' && live.temperatureC !== null
        ? `${live.temperatureC}°C · `
        : '';
    this.weatherTextEl.textContent = `${tempPart}${weatherShort}`;
    this.liveDotEl.classList.toggle('hud-loc__live-dot--custom', !isAllLive);
    this.locationBadgeBtn.title = isAllLive
      ? `${live.locationName} · ${timeStr} · ${weatherShort} (Live)`
      : `${live.locationName} · ${timeStr} · ${weatherShort} (Custom)`;

    // 2. Live sync button state.
    this.liveSyncBtn.classList.toggle('hud-live-btn--active', isAllLive);
    this.liveSyncBtn.setAttribute('aria-pressed', String(isAllLive));

    // 3. Time slider & quick presets.
    const snappedSlider = Math.round(atmosphere.timeHours * 4) / 4;
    if (document.activeElement !== this.timeSliderEl) {
      this.timeSliderEl.value = String(Math.min(23.75, Math.max(0, snappedSlider)));
    }
    this.timeReadoutEl.textContent =
      settings.timeMode === 'live'
        ? `Live · ${timeStr} ${period.label}`
        : `${timeStr} · ${period.label}`;

    for (const [presetHours, btn] of this.timePresetButtons) {
      const active =
        settings.timeMode === 'custom' && Math.abs(settings.customTimeHours - presetHours) < 0.35;
      btn.classList.toggle('hud-chip-btn--active', active);
    }

    // 4. Weather chips.
    this.weatherReadoutEl.textContent =
      settings.weatherMode === 'live' ? `Live · ${weatherShort}` : weatherShort;
    for (const [id, btn] of this.weatherButtons) {
      btn.classList.toggle('hud-chip-btn--active', id === atmosphere.weather);
    }
  }

  private renderSoundIcon(muted: boolean): void {
    this.soundBtn.setAttribute('aria-pressed', String(!muted));
    this.soundBtn.innerHTML = muted
      ? `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M11 5L6 9H2v6h4l5 4V5z"></path>
          <line x1="22" y1="9" x2="16" y2="15"></line>
          <line x1="16" y1="9" x2="22" y2="15"></line>
        </svg>
      `
      : `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M11 5L6 9H2v6h4l5 4V5z"></path>
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
        </svg>
      `;
  }
}

/** Crisp minimalist inline SVG icons for each supported pond weather condition (no snow). */
function renderWeatherSvg(weather: WeatherCondition, isNight: boolean): string {
  switch (weather) {
    case 'clear':
      return isNight
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path></svg>`;
    case 'partlyCloudy':
      return isNight
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 8 8 6.5 6.5 0 0 1-1.3.4"></path><path d="M16 19H7a4 4 0 1 1 .9-7.9A5 5 0 0 1 17.5 13a3 3 0 0 1-1.5 6Z"></path></svg>`
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v2M4.93 4.93l1.41 1.41M20 12h2M19.07 4.93l-1.41 1.41M15.95 11.65a4 4 0 0 0-7.45-2.06"></path><path d="M17 19H7a4 4 0 1 1 .8-7.92A4.5 4.5 0 0 1 16.5 13a3 3 0 0 1 .5 6Z"></path></svg>`;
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
