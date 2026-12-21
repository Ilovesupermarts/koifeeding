import './styles/main.css';
import { PondEngine } from './core/PondEngine';
import { HudOverlay } from './ui/HudOverlay';
import { ImmersiveMode } from './ui/ImmersiveMode';

const appRoot = document.getElementById('pond-root');
if (!appRoot) {
  throw new Error('Missing #pond-root container element.');
}

let hud: HudOverlay | null = null;
const engine = new PondEngine(appRoot, {
  onFirstInteract: () => hud?.dismissHint(),
  // A tap on the water while settings are open only closes them.
  shouldIgnorePointer: () => hud?.isMenuOpen ?? false,
});
// Hide the status bar & navigation buttons while the pond is in use.
const immersive = new ImmersiveMode();
hud = new HudOverlay(engine, immersive);

// Clean disposal for Vite HMR during co-development.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    hud?.dispose();
    immersive.dispose();
    engine.dispose();
  });
}
