/**
 * Immersive full screen: hides the phone's status (notification) bar and the
 * system navigation buttons while the pond is in use.
 *
 * - Installed PWA (Android): the manifest's `display: 'fullscreen'` already
 *   launches without system bars, so nothing is requested here.
 * - In the browser: the Fullscreen API needs a user gesture, so the first
 *   tap/key press requests it (`navigationUI: 'hide'`). If the user leaves
 *   full screen with the back gesture, the next tap on the pond re-enters it,
 *   unless they turned it off in the settings panel (remembered).
 * - iPhone Safari has no element Fullscreen API: `isSupported` is false and
 *   the HUD hides the toggle. Adding to the Home Screen is the iOS route.
 */

const STORAGE_KEY = 'koi-pond:immersive';

/**
 * Browsers grant user activation on different events (spec: pointerup/touchend
 * for touch, pointerdown for mouse; some engines on pointerdown or click), so
 * listen to all of them and request only while activation is live.
 */
const GESTURE_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const;

type WebkitDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: (options?: FullscreenOptions) => Promise<void> | void;
};

export class ImmersiveMode {
  /** True when the browser can enter element full screen (false on iPhone Safari). */
  public readonly isSupported: boolean;
  private enabled: boolean;
  private readonly listeners = new Set<(active: boolean) => void>();
  private requestPending = false;

  constructor() {
    const doc = document as WebkitDocument;
    this.isSupported = Boolean(doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled);
    this.enabled = readPreference();

    // Capture phase so taps on the pond and on HUD buttons both count.
    for (const type of GESTURE_EVENTS) {
      window.addEventListener(type, this.onUserGesture, { capture: true, passive: true });
    }
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', this.onFullscreenChange);
  }

  /** Whether immersive full screen is wanted (user preference). */
  public get isEnabled(): boolean {
    return this.enabled;
  }

  /** Whether the page is currently shown without system bars. */
  public get isActive(): boolean {
    return fullscreenElement() !== null || isLaunchedFullscreen();
  }

  /** Turns the preference on or off. Must be called from a user gesture to enter. */
  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    writePreference(enabled);
    if (enabled) {
      this.enter();
    } else if (fullscreenElement() !== null) {
      const doc = document as WebkitDocument;
      const exit = doc.exitFullscreen?.bind(doc) ?? doc.webkitExitFullscreen?.bind(doc);
      void Promise.resolve(exit?.()).catch(() => undefined);
    }
  }

  /** Subscribe to active-state changes; returns an unsubscribe function. */
  public onChange(listener: (active: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public dispose(): void {
    for (const type of GESTURE_EVENTS) {
      window.removeEventListener(type, this.onUserGesture, { capture: true });
    }
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', this.onFullscreenChange);
    this.listeners.clear();
  }

  private readonly onUserGesture = (e: Event): void => {
    if (!this.enabled) return;
    // Esc is the browser's own "leave full screen" key: never fight it.
    if (e instanceof KeyboardEvent && (e.key === 'Escape' || e.key === 'F11')) return;
    // The settings toggle drives full screen itself.
    if ((e.target as HTMLElement | null)?.closest?.('[data-immersive-toggle]')) return;
    this.enter();
  };

  private readonly onFullscreenChange = (): void => {
    const active = this.isActive;
    for (const listener of this.listeners) listener(active);
  };

  private enter(): void {
    if (!this.isSupported || this.requestPending || this.isActive) return;
    if (document.visibilityState !== 'visible') return;
    // Without live activation the request would only reject; wait for a gesture that has it.
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    const root = document.documentElement as WebkitElement;
    const options: FullscreenOptions = { navigationUI: 'hide' };
    const request = root.requestFullscreen?.bind(root) ?? root.webkitRequestFullscreen?.bind(root);
    // Rejections (no transient activation, permissions policy) are harmless:
    // the next gesture simply tries again.
    this.requestPending = true;
    void Promise.resolve(request?.(options))
      .catch(() => undefined)
      .finally(() => {
        this.requestPending = false;
      });
  }
}

function fullscreenElement(): Element | null {
  const doc = document as WebkitDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

/** Launched by the OS without system bars (installed PWA with `display: fullscreen`). */
function isLaunchedFullscreen(): boolean {
  return window.matchMedia?.('(display-mode: fullscreen)').matches === true && fullscreenElement() === null;
}

function readPreference(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

function writePreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Private mode / storage disabled: preference lasts for this session only.
  }
}
