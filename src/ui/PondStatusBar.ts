/** Chrome/Android only; not in TypeScript's DOM library. */
interface BatteryManagerLike extends EventTarget {
  readonly level: number;
  readonly charging: boolean;
}

const BATTERY_EVENTS = ['levelchange', 'chargingchange'] as const;
const FILLED_CLASS = 'pond-fills-screen';

/**
 * The phone's time and battery, drawn straight onto the pond.
 *
 * The installed app launches with the system bars hidden (manifest `display: 'fullscreen'`), so
 * Android shows no clock. This draws one in the strip beside the camera cutout, but only while
 * the pond really covers that strip: Chrome leaves it as a black bar outside the page unless
 * `chrome://flags/#web-app-short-edges-cutout-mode` is enabled, and a page can't change that.
 * In a browser tab the phone's own status bar is visible, so nothing is drawn.
 */
export class PondStatusBar {
  private readonly root = document.createElement('div');
  private readonly timeEl = document.createElement('time');
  private readonly batteryEl = document.createElement('span');
  private readonly fullscreenQuery = window.matchMedia('(display-mode: fullscreen)');
  private readonly timeFormat = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
  private battery: BatteryManagerLike | null = null;
  private clockTimer = 0;
  private disposed = false;

  constructor() {
    this.root.className = 'pond-status';
    this.root.hidden = true;
    this.batteryEl.className = 'pond-status__battery';
    this.batteryEl.hidden = true;
    this.batteryEl.innerHTML = `
      <span class="pond-status__percent"></span>
      <svg width="11" height="17" viewBox="0 0 11 17" aria-hidden="true">
        <path d="M4 0h3v1.6H4z" fill="currentColor"></path>
        <rect x="0.6" y="2.1" width="9.8" height="14.3" rx="2" fill="none" stroke="currentColor" stroke-width="1.2"></rect>
        <rect class="pond-status__level" x="2.1" width="6.8" rx="0.8" fill="currentColor"></rect>
        <path class="pond-status__bolt" d="M6.4 4.6 3 10h2.2l-.7 3.9L8 8.5H5.7z"></path>
      </svg>
    `;
    this.root.append(this.timeEl, this.batteryEl);
    document.body.appendChild(this.root);

    this.fullscreenQuery.addEventListener('change', this.syncVisibility);
    window.addEventListener('resize', this.syncVisibility);
    document.addEventListener('visibilitychange', this.tickClock);
    this.syncVisibility();
    this.tickClock();
    void this.connectBattery();
  }

  public dispose(): void {
    this.disposed = true;
    window.clearTimeout(this.clockTimer);
    this.fullscreenQuery.removeEventListener('change', this.syncVisibility);
    window.removeEventListener('resize', this.syncVisibility);
    document.removeEventListener('visibilitychange', this.tickClock);
    for (const type of BATTERY_EVENTS) this.battery?.removeEventListener(type, this.renderBattery);
    document.documentElement.classList.remove(FILLED_CLASS);
    this.root.remove();
  }

  /** Shown only without system bars and with the page reaching the screen's top edge. */
  private readonly syncVisibility = (): void => {
    // With the strip left black, the page is shorter than the screen by the strip's height.
    const fills =
      this.fullscreenQuery.matches && window.innerHeight >= window.screen.height - 1;
    this.root.hidden = !fills;
    document.documentElement.classList.toggle(FILLED_CLASS, fills);
  };

  /** Repaints the clock now and again just after each minute turns (paused while hidden). */
  private readonly tickClock = (): void => {
    window.clearTimeout(this.clockTimer);
    if (document.visibilityState === 'hidden') return;
    const now = new Date();
    // Like Android's own clock: the locale's 12/24-hour style, without AM/PM.
    this.timeEl.textContent = this.timeFormat
      .formatToParts(now)
      .filter((part) => part.type !== 'dayPeriod')
      .map((part) => part.value)
      .join('')
      .trim();
    this.clockTimer = window.setTimeout(this.tickClock, 60_050 - (now.getTime() % 60_000));
  };

  private async connectBattery(): Promise<void> {
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
    try {
      const battery = await nav.getBattery?.();
      if (!battery || this.disposed) return;
      this.battery = battery;
      for (const type of BATTERY_EVENTS) battery.addEventListener(type, this.renderBattery);
      this.renderBattery();
    } catch {
      // Not available (insecure origin, privacy setting): show the time alone.
    }
  }

  private readonly renderBattery = (): void => {
    if (!this.battery) return;
    const { level, charging } = this.battery;
    const percent = `${Math.round(level * 100)}%`;
    const height = 11.3 * Math.min(Math.max(level, 0), 1);
    const levelEl = this.batteryEl.querySelector('.pond-status__level');
    levelEl?.setAttribute('height', height.toFixed(2));
    levelEl?.setAttribute('y', (14.9 - height).toFixed(2));
    (this.batteryEl.querySelector('.pond-status__percent') as HTMLElement).textContent = percent;
    this.batteryEl.classList.toggle('pond-status__battery--charging', charging);
    this.batteryEl.hidden = false;
  };
}
