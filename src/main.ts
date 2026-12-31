import './styles/main.css';
import { PondEngine } from './core/PondEngine';
import { HudOverlay } from './ui/HudOverlay';
import { PondStatusBar } from './ui/PondStatusBar';

const appRoot = document.getElementById('pond-root');
if (!appRoot) {
  throw new Error('Missing #pond-root container element.');
}

let hud: HudOverlay | null = null;
const engine = new PondEngine(appRoot, {
  onFirstInteract: () => hud?.dismissHint(),
  onWipe: () => hud?.dismissWipeHint(),
  onDraw: () => hud?.dismissDrawHint(),
  // A tap on the water while settings are open only closes them.
  shouldIgnorePointer: () => hud?.isMenuOpen ?? false,
});
hud = new HudOverlay(engine);
const statusBar = new PondStatusBar();

// Clean disposal for Vite HMR during co-development.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    hud?.dispose();
    statusBar.dispose();
    engine.dispose();
  });
}
