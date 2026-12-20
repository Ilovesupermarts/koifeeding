# Koi Pond — Meditative Japanese Koi Feeding PWA

A realistic, therapeutic top-down Japanese garden koi pond designed as an installable mobile Progressive Web App (PWA) using **Three.js**, custom **GLSL shaders**, and **procedural Web Audio**.

## Features

- **Sunlit Crystal Jade-Teal Garden Pond:** Clear spring pond over mineral river stones and sculpted perimeter boulders, with dappled sunlight caustics, rendered in a linear HDR pipeline with selective bloom on sun glints.
- **Corner Japanese Bamboo Fountain (*Kakehi*):** Water-worn mossy river stones and a beveled green bamboo spout lashed with *shuro-nawa* twine in the top-right corner. A translucent parabolic water stream pours continuously into a boiling aerated splash collar with 3D droplets, radiating round concentric ripples, riverbed caustics, micro-bubbles, and a gentle outward current that pushes pellets, leaves, and koi.
- **Real-World GPU Water Ripples:** A GPU wave simulation (~`512²` cells, shaped to the screen so ripples stay round in portrait and landscape). Each fountain plunge pulse, pellet landing, or koi gulp sends out a natural train of concentric rings: wide outer rings, tighter inner rings, calm centre. Ring crests refract the pond floor and focus crisp caustic light lines onto the stones. Ripples only appear where something touches the water.
- **Calm, Lifelike Nishikigoi (6–10 Koi):** Spline-skinned 3D koi with bead eyes, an opening mouth, barbels, fan fins and a long forked tail, in 11 varieties (*Kohaku, Showa, Taisho Sanke, Tancho, Shiro Utsuri, Shiro Bekko, Yamabuki Ogon, Platinum Ogon, Asagi, Goshiki, Ki Utsuri*), with depth-based water clarity, pond-bed shadows, and natural reactions to the fountain's splash disturbance and oxygenated outflow.
- **Natural Feeding Interaction:** Tap to toss a small cluster of pellets, **flick** to throw 4–8 pellets further across the pond (distance follows flick length), or drag slowly to trail feed. Pellets fly in 3D arcs, bounce off lily pads and fountain stones, land with gentle, fine ripples, and float and bob on passing waves and currents. Koi notice them, rise, tilt their heads up, suck the pellet into their mouth and swallow, then glide back down.
- **Botanical Surface Foliage:** Floating lily pads (*suiren*) with lotus buds, plus drifting golden autumn *ichō* (ginkgo) and crimson *momiji* (Japanese maple) leaves riding a coherent pond current that gently pivot and glide past one another, lily pad rims, and fountain stones on real blade-to-blade contact, responding softly to splashes, fountain outflow, and koi wakes.
- **Offline Procedural Soundscape:** Synthesized Web Audio ambient water, spatialized bamboo fountain trickle, droplet pellet *plips*, and soft koi *gulps* (no audio downloads).
- **4 Curated Atmospheres:** *Morning Sun* (default), *Misty Jade*, *Autumn Gold*, and *Evening Lantern*.
- **Immersive Full Screen:** The status bar and navigation buttons hide while the pond is in use (installed PWA opens full screen; in the browser the first tap enters full screen). Can be turned off in settings.

## Quick Start

Live PWA (deployed automatically via GitHub Pages on push to `main`):
https://ilovesupermarts.github.io/koifeeding/

Or run locally:

```bash
npm install
npm run dev
```

Open the local URL on your phone (same Wi-Fi network) or desktop browser, and tap **"Add to Home Screen"** to install as a full-screen offline PWA.

## Scripts

- `npm run dev` — Start Vite dev server (`--host` enabled for mobile device testing)
- `npm run typecheck` — Run strict TypeScript validation
- `npm run build` — Typecheck and create production PWA build in `dist/`
- `npm run preview` — Serve the production build locally

## Documentation

- [CLAUDE.md](./CLAUDE.md) / [GEMINI.md](./GEMINI.md) — Co-development guide for Claude Code and Gemini (identical content): module map, rendering/coordinate contracts, and conventions
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — Detailed technical documentation of modules, functions, shaders, and the koi AI state machine
- [docs/PROGRESS.md](./docs/PROGRESS.md) — Shared changelog and current-state snapshot
