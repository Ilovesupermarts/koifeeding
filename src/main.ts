import './styles/main.css';
import { PondEngine } from './core/PondEngine';
import { HudOverlay } from './ui/HudOverlay';

const appRoot = document.getElementById('pond-root');
if (!appRoot) {
  throw new Error('Missing #pond-root container element.');
}

let hud: HudOverlay | null = null;
const engine = new PondEngine(appRoot, {
  onFirstInteract: () => hud?.dismissHint(),
});
hud = new HudOverlay(engine);

// Clean disposal for Vite HMR during co-development.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    hud?.dispose();
    engine.dispose();
  });
}
