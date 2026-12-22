/** Chrome/Android only; not in TypeScript's DOM library. */
interface BatteryManagerLike extends EventTarget {
  readonly level: number;
  readonly charging: boolean;
}

const BATTERY_EVENTS = ['levelchange', 'chargingchange'] as const;
const ACTIVE_CLASS = 'pond-status-active';
/** Set on the root element for the screen side where Chrome left the camera strip black. */
const STRIP_CLASSES = {
  top: 'pond-strip-top',
  left: 'pond-strip-left',
  right: 'pond-strip-right',
} as const;
/** A larger gap (CSS px) between page and screen is split screen or a window, not a camera strip. */
const MAX_STRIP_PX = 64;

/**
 * The phone's time and battery, drawn straight onto the pond.
 *
 * The installed app launches with the system bars hidden (manifest `display: 'fullscreen'`), so
 * Android shows no clock. Chrome also keeps the page out of the strip beside the camera cutout
 * and paints it near-black; a page can neither draw there nor colour it. The pond's edge then
 * fades into that strip (`.pond-strip-*` in main.css), so it reads as shade at the pond's rim
 * rather than a bar. Where Chrome does let the page cover the strip, the water simply fills it.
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

    this.fullscreenQuery.addEventListener('change', this.syncLayout);
    window.addEventListener('resize', this.syncLayout);
    document.addEventListener('visibilitychange', this.tickClock);
    this.syncLayout();
    this.tickClock();
    void this.connectBattery();
  }

  public dispose(): void {
    this.disposed = true;
    window.clearTimeout(this.clockTimer);
    this.fullscreenQuery.removeEventListener('change', this.syncLayout);
    window.removeEventListener('resize', this.syncLayout);
    document.removeEventListener('visibilitychange', this.tickClock);
    for (const type of BATTERY_EVENTS) this.battery?.removeEventListener(type, this.renderBattery);
    document.documentElement.classList.remove(ACTIVE_CLASS, ...Object.values(STRIP_CLASSES));
    this.root.remove();
  }

  /** Shows the clock while the system bars are hidden, and fades the edge beside a black strip. */
  private readonly syncLayout = (): void => {
    const gapY = window.screen.height - window.innerHeight;
    const gapX = window.screen.width - window.innerWidth;
    const active =
      this.fullscreenQuery.matches && gapY <= MAX_STRIP_PX && gapX <= MAX_STRIP_PX;
    // Turned a quarter one way the camera is on the left, the other way on the right.
    const side = window.screen.orientation?.angle === 270 ? 'right' : 'left';
    const strip = !active ? null : gapY > 1 ? 'top' : gapX > 1 ? side : null;

    this.root.hidden = !active;
    const { classList } = document.documentElement;
    classList.toggle(ACTIVE_CLASS, active);
    for (const key of ['top', 'left', 'right'] as const) {
      classList.toggle(STRIP_CLASSES[key], key === strip);
    }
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
