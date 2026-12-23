# Koi Pond — Meditative Japanese Koi Feeding PWA

A realistic, therapeutic Japanese garden koi pond, seen as if standing at the water's edge and leaning slightly over it, designed as an installable mobile Progressive Web App (PWA) using **Three.js**, custom **GLSL shaders**, and **procedural Web Audio**.

## Features

- **Real-Time Location, Time & Weather Atmosphere:** Automatically resolves your local city/area, sunrise/sunset, and current live weather (with graceful IP & offline timezone fallbacks) and displays a subtle smoked-glass **location + weather badge** in the top-left corner. Continuous 24-hour solar/lunar lighting adjusts water glare direction, sharpness, and sky reflections from dawn through midday, sunset, evening, and night.
- **Dynamic Weather Conditions (Snow Excluded):** Supports **Clear**, **Partly Cloudy** (drifting overhead cloud shadows), **Overcast**, **Mist** (drifting low-lying garden fog veil), **Windy** (directional wave chop & brisker leaf/pellet drift), **Drizzle**, **Rain**, **Heavy Rain**, and **Thunderstorm** (periodic sheet lightning flashes & distant rolling thunder). In rain, visible 3D raindrop streaks fall onto the surface, creating beaded splash crowns and strength-scaled concentric GPU ripples right where each drop lands. Each rain level looks distinct: a drizzle is a scattering of fine, faint drops and tiny rings (≈ 12 drops/s), while heavy rain and storms pit the whole surface with rings (≈ 110–150 drops/s), fall in long wind-slanted streaks and draw a grey rain curtain over the pond.
- **Designed Night Koi Lighting:** As sunset fades into evening and night, the pond switches to deliberate koi-show lighting: a colour-true neutral-white key from above brings out each koi's reds, golds, whites and metallic sheen wherever it swims, recessed fixtures in the pond walls wash soft light across the stones near the edges and catch the koi's flanks and fins as aqua-white rim light, and the bed stays dark so the koi glow against it. The fixtures also light the lily pads, autumn leaves, fountain stones and stream, falling rain and evening mist.
- **Sunlit Crystal Jade-Teal Garden Pond:** Clear spring pond with dappled sunlight caustics, rendered in a linear HDR pipeline with selective bloom on sun glints and evening underwater glow.
- **Natural Pond Floor:** A living pond bed instead of a tiled mosaic: soft silt and sand drifts, scattered pebbles and gravel, a few waterlogged sunken leaves, water-worn stones with patchy moss and algae (in loose clusters, half-buried cobbles and bank stones along the walls), and beds of water plants — eelgrass ribbons, sedge tufts and feathery hornwort — swaying in a slow current, cast with stone shadows and sunlight caustics, and lit by the wall fixtures at night.
- **Corner Japanese Bamboo Fountain (*Kakehi*):** Rugged mossy granite stones and a long, stout, slant-cut green bamboo spout sloping down from the top-right corner between lush ferns and grass, high above the water. A strong, steady stream curves down and throws up thin sheets of clear water that tear into sparkling drops (the water really bends the picture of the pond behind it and mirrors the sky), radiating concentric ripples, riverbed caustics, micro-bubbles, and a gentle outward current that pushes pellets, leaves, and koi.
- **Real-World GPU Water Ripples:** A GPU wave simulation (~`512²` cells, shaped to the screen so ripples stay round in portrait and landscape). The fountain's plunging stream and a feeding koi's gulp send out a natural train of concentric rings (wide outer rings, tighter inner rings, calm centre), while lightweight things stay true to their weight: a landing pellet or spray droplet leaves one to three faint, fine rings, and each raindrop a single small ring that fades quickly. Ring crests refract the pond floor and focus crisp caustic light lines onto the stones. Ripples only appear where something touches the water.
- **Calm, Lifelike Nishikigoi (6–10 Koi):** Spline-skinned 3D koi with bead eyes, an opening mouth, barbels, fan fins and a long forked tail, in 11 varieties (*Kohaku, Showa, Taisho Sanke, Tancho, Shiro Utsuri, Shiro Bekko, Yamabuki Ogon, Platinum Ogon, Asagi, Goshiki, Ki Utsuri*), with depth-based water clarity, pond-bed shadows, and natural reactions to the fountain's splash disturbance and oxygenated outflow. Like real koi they don't swim nonstop: every so often one coasts to a stop and hovers almost motionless — pectoral fins sculling, an occasional lazy tail stroke — usually for 5–30 seconds and sometimes a minute or two, often settling near another resting koi. They graze too: a koi drifts down, tips its head and pecks at the moss on a stone, nibbles water plants (the leaves tug and shake) or sifts the silt (raising little silt clouds), then moves on. To rest they like to hide — lying along a stone or tucked in among the weeds — especially after dark, when they rest more often, longer and lower in the water. They swim round the stones rather than through them. Food wakes them at once.
- **Natural Feeding Interaction:** Tap to toss a small cluster of pellets, **flick** to throw 4–8 pellets further across the pond (distance follows flick length), or drag slowly to trail feed. Pellets fly in 3D arcs, bounce off lily pads, fountain stones and boulders, land with gentle, fine ripples, and float and bob on passing waves and currents. Koi notice them, rise, tilt their heads up, suck the pellet into their mouth and swallow, then glide back down.
- **Mossy Shoreline Boulders:** Pale granite boulders rise out of the pond along its edge, with patches of olive moss on their crowns and a dark wet rim where the ripples lap. Koi swim round them, leaves drift past and pellets bounce off into the water. Grass and ferns sway among the stones beside the bamboo fountain.
- **Overhanging Maple & Ginkgo Branches:** Thick peak-autumn maple and golden ginkgo boughs reach over the pond's left edge, with pointed, folded maple stars in coral, amber, crimson and burgundy lying over each other, and small pleated ginkgo fans in whorls along slender twigs. They hang in gentle soft focus above the sharp water, framed by a few large blurred leaves close to the viewer in the left corners, and glow where the sun shines through. Limbs, twigs and leaves each sway in the live wind as gusts pass, dapple the pond floor with moving shade, let go of leaves one by one and slowly grow new ones.
- **Falling Autumn Leaves:** Every so often a ginkgo or maple leaf comes loose, most of them from the overhanging branches in plain view — sometimes several in a gust, more often on windy days. Leaves from the trees above appear large and softly out of focus right in front of the screen. Each one sways, glides, stalls and spirals down on real leaf aerodynamics (no two falls alike), coming into focus as it nears the water. It touches down with one faint ring, flops flat and joins the drifting leaves; one that lands on a lily pad slips off gently. Leaves that have floated for a long time get waterlogged and sink slowly out of sight.
- **Botanical Surface Foliage:** Spring-green veined lily pads (*suiren*) with slender cream-and-blush lotus buds, gathered in quiet pockets around the open water in portrait and landscape alike, plus drifting golden autumn *ichō* (ginkgo) and crimson *momiji* (Japanese maple) leaves riding a coherent pond current and weather breeze that gently pivot and glide past one another, lily pad rims, and fountain stones on real blade-to-blade contact, responding softly to splashes, fountain outflow, and koi wakes.
- **Offline Procedural Soundscape:** Synthesized Web Audio ambient water, spatialized bamboo fountain trickle, intensity-scaled rainfall patter, garden wind hush, distant rolling thunder, droplet pellet *plips*, and soft koi *gulps* (zero audio downloads). The soundscape pauses when you switch away from the app or lock the screen, and resumes when you return.
- **Custom Timing & Weather Settings:** Open settings (or tap the corner location badge) to switch between **Live Local Time & Weather** and custom **24-hour Time of Day** (slider + Dawn/Morning/Noon/Sunset/Evening/Night presets) or any of the 9 **Weather** conditions, and adjust koi count (6–10, remembered along with sound on/off). On short landscape screens the settings fit in two columns beside the corner buttons; tapping the water or pressing Escape closes them (without throwing food). Switching time or weather glides smoothly — the sun travels the clock through dusk, clouds gather before rain thickens, lamps warm gradually, and audio fades rather than snapping.

- **Smooth & Battery-Friendly on Phones:** Renders at up to 60 fps (high-refresh screens no longer render twice the frames), lowers resolution a step only if a device can't keep up (and restores it when it can), smooths edges on lower-density screens, and keeps ripples intact when entering full screen or rotating the phone.

## Quick Start

Live PWA (deployed automatically via GitHub Pages on push to `main`):
https://ilovesupermarts.github.io/koifeeding/

Or run locally:

```bash
npm install
npm run dev
```

Open the local URL on your phone (same Wi-Fi network) or desktop browser, and tap **"Add to Home Screen"** to install as a full-screen offline PWA (the installed app hides the status bar and navigation buttons; in a browser tab the browser's own bars stay).

The installed Android app draws the time and battery on the water, since the phone's own status bar is hidden, and fades the pond into the dark strip that Chrome keeps beside the camera. No settings needed.

## Scripts

- `npm run dev` — Start Vite dev server (`--host` enabled for mobile device testing)
- `npm run typecheck` — Run strict TypeScript validation
- `npm run build` — Typecheck and create production PWA build in `dist/`
- `npm run preview` — Serve the production build locally

## Documentation

- [CLAUDE.md](./CLAUDE.md) / [GEMINI.md](./GEMINI.md) — Co-development guide for Claude Code and Gemini (identical content): module map, rendering/coordinate contracts, and conventions
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — Detailed technical documentation of modules, functions, shaders, and the koi AI state machine
- [docs/PROGRESS.md](./docs/PROGRESS.md) — Shared changelog and current-state snapshot
