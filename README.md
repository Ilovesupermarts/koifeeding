# Koi Pond — Meditative Japanese Koi Feeding PWA

A realistic, therapeutic top-down Japanese garden koi pond designed as an installable mobile Progressive Web App (PWA) using **Three.js**, custom **GLSL shaders**, and **procedural Web Audio**.

## Features

- **Deep Dark-Olive Garden Pond:** Sculpted mossy pond floor with subtle animated underwater caustics and instanced submerged river stones so luminous Nishikigoi markings pop naturally.
- **Interactive GPU Water Ripples:** Real-time `256×256` ping-pong wave-equation heightfield driving live UV refraction, subtle chromatic dispersion, overhanging canopy Fresnel reflections, and sunlit wave glints.
- **Calm, Lifelike Nishikigoi (6–10 Koi):** Procedurally sculpted 3D koi with silky pectoral/pelvic/dorsal/caudal fins, 8 traditional varieties (*Kohaku, Tancho, Taisho Sanke, Showa, Yamabuki Ogon, Platinum Ogon, Ki Utsuri, Asagi*), GPU traveling S-wave spine swimming, depth-based water color absorption, and depth-separated pond-bed shadows.
- **Natural Feeding Interaction:** Tap anywhere to toss a small staggered cluster of floating pellets (or drag gently to trail feed). Koi detect nearby splashes, smoothly turn and rise toward the surface, gulp pellets with localized ripples and tiny surface bubbles, then glide back down.
- **Botanical Surface Foliage:** Corner-framed floating lily pads (*suiren*) with water-lily blossoms plus drifting golden autumn *ichō* (ginkgo) and crimson *momiji* (Japanese maple) leaves that respond gently to taps and koi wakes.
- **Offline Procedural Soundscape:** Synthesized Web Audio ambient garden water stillness, water-droplet pellet *plips*, and soft muffled koi *gulps* (no external audio downloads).
- **4 Curated Atmospheres:** *Zen Overcast*, *Morning Sun*, *Autumn Gold*, and *Evening Lantern*.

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

- [CLAUDE.md](./CLAUDE.md) — Concise co-development reference, shader/UV contracts, and coding conventions
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — Detailed technical documentation of modules, functions, shaders, and AI state machine
