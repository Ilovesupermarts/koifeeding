import { MOOD_ORDER, MOOD_PRESETS, POND_CONFIG } from '../config/pondConfig';
import type { PondEngine } from '../core/PondEngine';
import type { MoodId } from '../types/pond';
import type { ImmersiveMode } from './ImmersiveMode';

/**
 * Minimalist, Zen-inspired HUD overlay keeping 98%+ of the screen pure unobstructed pond water.
 *
 * Includes:
 * - A gentle first-load prompt that dissolves permanently after the first tap on the water
 * - Two subtle matte-glass corner controls: audio mute toggle + atmosphere/pond-size popover
 * - A "Full screen" switch in the popover (hidden where the browser has no Fullscreen API)
 */
export class HudOverlay {
  private readonly root: HTMLElement;
  private readonly hintEl: HTMLElement;
  private readonly soundBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly panelEl: HTMLElement;
  private readonly countValueEl: HTMLElement;
  private readonly moodButtons = new Map<MoodId, HTMLButtonElement>();
  private readonly immersiveBtn: HTMLButtonElement | null = null;
  private readonly unsubscribeImmersive: (() => void) | null = null;
  private menuOpen = false;

  constructor(
    private readonly engine: PondEngine,
    private readonly immersive: ImmersiveMode,
  ) {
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

    // 2. Subtle frosted-glass corner controls.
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
    this.menuBtn.setAttribute('aria-label', 'Pond atmosphere settings');
    this.menuBtn.setAttribute('aria-expanded', 'false');
    this.menuBtn.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4"></circle>
        <path d="M12 3v2M12 19v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M3 12h2M19 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
      </svg>
    `;
    this.menuBtn.addEventListener('click', () => this.toggleMenu());

    controls.append(this.soundBtn, this.menuBtn);

    // 3. Compact atmosphere & koi school popover.
    this.panelEl = document.createElement('section');
    this.panelEl.id = 'pond-settings-panel';
    this.panelEl.className = 'hud-panel';
    this.panelEl.setAttribute('aria-label', 'Pond settings');
    this.panelEl.hidden = true;

    const moodTitle = document.createElement('div');
    moodTitle.className = 'hud-panel__label';
    moodTitle.textContent = 'Atmosphere';

    const moodGrid = document.createElement('div');
    moodGrid.className = 'hud-mood-grid';

    for (const id of MOOD_ORDER) {
      const preset = MOOD_PRESETS[id];
      const btn = document.createElement('button');
      btn.id = `btn-mood-${id}`;
      btn.type = 'button';
      btn.className = 'hud-mood-btn';
      btn.innerHTML = `
        <span class="hud-mood-btn__title">${preset.label}</span>
        <span class="hud-mood-btn__jp">${preset.jpLabel}</span>
      `;
      btn.addEventListener('click', () => {
        this.engine.setMood(id);
        this.syncActiveMood(id);
      });
      this.moodButtons.set(id, btn);
      moodGrid.appendChild(btn);
    }

    const koiRow = document.createElement('div');
    koiRow.className = 'hud-koi-row';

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
      this.countValueEl.textContent = String(this.engine.koiCount);
    });

    plusBtn.addEventListener('click', () => {
      const next = Math.min(POND_CONFIG.koi.maxCount, this.engine.koiCount + 1);
      this.engine.setKoiCount(next);
      this.countValueEl.textContent = String(this.engine.koiCount);
    });

    stepper.append(minusBtn, this.countValueEl, plusBtn);
    koiRow.append(koiLabel, stepper);

    this.panelEl.append(moodTitle, moodGrid, koiRow);

    // 4. Immersive full screen switch (hides the status bar & navigation buttons).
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
    this.root.append(this.hintEl, this.panelEl, controls);
    document.body.appendChild(this.root);

    this.syncActiveMood(this.engine.mood);

    // Close settings popover smoothly if user taps back onto the water.
    window.addEventListener('pointerdown', this.onOutsidePointerDown, { passive: true });
  }

  /** Permanently fades away the initial feeding whisper hint after first interaction. */
  public dismissHint(): void {
    this.hintEl.classList.add('pond-hint--hidden');
  }

  public dispose(): void {
    window.removeEventListener('pointerdown', this.onOutsidePointerDown);
    this.unsubscribeImmersive?.();
    this.root.remove();
  }

  private readonly onOutsidePointerDown = (e: PointerEvent): void => {
    if (!this.menuOpen) return;
    if (!(e.target as HTMLElement | null)?.closest('.hud-root')) {
      this.setMenuOpen(false);
    }
  };

  private toggleMenu(): void {
    this.setMenuOpen(!this.menuOpen);
  }

  private setMenuOpen(open: boolean): void {
    this.menuOpen = open;
    this.panelEl.hidden = !open;
    this.menuBtn.setAttribute('aria-expanded', String(open));
    this.menuBtn.classList.toggle('hud-icon-btn--active', open);
  }

  private renderImmersiveSwitch(): void {
    if (!this.immersiveBtn) return;
    const on = this.immersive.isEnabled;
    this.immersiveBtn.setAttribute('aria-checked', String(on));
    this.immersiveBtn.classList.toggle('hud-switch--on', on);
  }

  private syncActiveMood(activeId: MoodId): void {
    for (const [id, btn] of this.moodButtons) {
      btn.classList.toggle('hud-mood-btn--active', id === activeId);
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
