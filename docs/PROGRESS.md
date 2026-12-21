# Development Progress Log

Shared changelog for **all co-developers** (Claude Code, Gemini, and humans).
Newest entries go **at the top** of the log. Every feature, fix, or refactor must add an entry here in the same commit as the code change.

## How to log an entry

```md
### YYYY-MM-DD — <short title>  (<agent: Claude Code | Gemini | Human>, branch `<branch>`) → merged in PR #<n>, `<sha>`
- **What:** user-visible / behavioral change.
- **Files:** key files touched.
- **Contracts:** any change to the invariants in CLAUDE.md / GEMINI.md / docs/ARCHITECTURE.md (or "none").
- **Verification:** `npm run typecheck` / `npm run build` result, devices tested.
- **Follow-ups:** open issues or ideas left for the next session.
```

Add the `→ merged in PR #<n>, <sha>` tag when the PR merges (or in the PR itself once its number is known). Also add lasting follow-ups to "Known gaps" below.

---

## Current State (snapshot — keep this section updated)

- **Last verified build:** 2026-12-21, `npm run build` ✅ (typecheck + Vite bundle + PWA `generateSW`, 14 precache entries ≈ 766.46 KiB). `main` includes PRs #1–#14.
- **Deployment:** GitHub Pages via `.github/workflows/deploy-pages.yml`.
- **Live Location, 24h Time & Weather (`WeatherService`, `PondAtmosphere`, `WeatherEffects`):** Resolves user's current city/area, sunrise/sunset, and live weather via GPS + BigDataCloud reverse geocoding, GeoJS/ipwho.is IP fallback, and Open-Meteo (with graceful offline IANA timezone fallback), cached in `localStorage['koi-pond:weather-cache-v1']` and refreshed every `15 min`. Displays a subtle frosted-glass **top-left Location & Weather badge** (`#btn-location-weather`) showing location pin icon, city name, dynamic day/night weather icon, temperature (live) + weather label, and live/custom dot. Evaluates continuous 24-hour solar/lunar lighting & 9 weather conditions (`clear`, `partlyCloudy`, `overcast`, `mist`, `windy`, `drizzle`, `rain`, `heavyRain`, `thunderstorm` — snow excluded). Settings popover lets the user toggle **Live Local Time & Weather** or customize **Time of Day** (24h slider + 6 presets) and **Weather** (`localStorage['koi-pond:environment-v1']`).
- **Water, Glare & Evening Underwater Illumination:** Linear HDR pipeline (`HalfFloatType` targets + selective `UnrealBloomPass` + `OutputPass` ACES Filmic sRGB). `RippleSimulation` runs a 9-point isotropic Laplacian wave solver on an aspect-fitted grid of ~`512²` square-in-world texels (`maxSources = 36`, `reservedInteractiveSlots = 12` so ambient rain splashes never starve pellet/koi/fountain splashes). `WaterSurface` adapts GGX glare roughness, specular sharpness, diamond glitter, drifting overhead cloud shadows, wind-driven Gerstner/capillary chop, and storm lightning flashes to both time of day and weather. At evening and night, 3 localized recessed warm underwater pond lamps (`POND_CONFIG.weather.underwaterLightAnchors`) illuminate the riverbed pebbles, passing koi (warm flanks & translucent fins), backlit ripples through the meniscus, and cast warm upward glow (`surfaceUpLights` + shader glow) onto above-water lily pads, autumn leaves, fountain stonework/stream/foam, falling raindrops, and mist.
- **Corner Japanese Fountain (`JapaneseFountain`):** Anchored in the top-right (`+X, -Z`) corner, clear of both the top-left location badge and bottom-right HUD, with water-worn mossy river boulders, submerged stone footings & pond-bed shadows (Pass 1), segmented bamboo standpipe (*tsuka*), *shuro-nawa* lashing, beveled bamboo *kakehi* spout, translucent Linear HDR pouring water stream, aerated plunge foam crown, and 40 ballistic 3D splash droplets (Pass 2), catching warm evening underwater illumination from beneath.
- **Koi:** 10 pre-allocated (6–10 visible), `KOI_UNIT_LENGTH = 1.78`, 11 varieties in `KoiVariety`, swimming through clear spectral Beer-Lambert depth attenuation with evening underwater uplight illumination, fountain reactions, and a slight calm cruising depth bias (`koiDepthBias`) during heavy rain/storms. Koi only disturb the surface when their snout is within `koi.surfaceWakeDepth` (`0.14`).
- **Feed & gestures:** Tap, **Flick** (`skipChance = 0`), or slow drag. Floating pellets bob on capillary/splash waves, drift gently with live weather wind (`setWind`) and fountain outflow, and are sucked into koi mouths (`approach` → `feed` → `eat` → `dive`).
- **Surface foliage (`PondFoliage`):** 8 tethered lily pads (`lilyPadCollisionRadius = 0.505`) swaying gently in wind gusts and 11 drifting autumn leaves (5 ginkgo, 6 momiji) riding the pond current + weather breeze with exact rotated multi-circle silhouettes and water-damped rigid-body contact.
- **Audio (`PondAudio`):** 100% offline procedural Web Audio adding intensity-scaled rainfall patter, garden wind hush, and delayed distant rolling thunder alongside ambient water hush, spatialized bamboo fountain trickle, pellet plips, and koi gulps.
- **Pond bed:** `y = -POND_CONFIG.bedDepth` (`-2.65`).
- **Immersive:** status bar & navigation buttons hidden while in use (manifest `display: fullscreen`; in-browser Fullscreen API on first tap; *Full Screen* switch in settings, hidden on iPhone Safari).
- **Known gaps / ideas:**
  - Nothing since PR #7 (including the bamboo fountain, leaf physics, and live weather/rain/underwater-light system) has been checked on a real phone: frame rate (bloom + 36 splash sources + 220 raindrops + 72 splash crowns + fountain droplets), audio mix for rain/wind/thunder vs fountain trickle, and mobile GPS geolocation prompt flow.
  - Rotating the device clears in-flight ripples (the ripple grid is reallocated).
  - `PondBed` floor geometry is built from the initial bounds and not rebuilt on resize.
  - Feeding is a little slower since bites take time (`suckDuration` / `swallowHold`).

---

## Log

### 2026-12-21 — Merge audit: tag PRs #11, #13, #14  (Claude Code, branch `claude/jolly-archimedes-j94jlm`)
- **What:** Checked every remote branch against `main`. All of them (`claude/blissful-wright-8ln50c`, `claude/hopeful-brown-ozm5ou`, `claude/eager-dijkstra-30s1ue`, `claude/eloquent-pasteur-jeel10`, `claude/trusting-heisenberg-eo6dj8`) point exactly at the head of a PR that was squash-merged (#2–#5, #10), so no code is waiting to be merged; they only look "ahead" because squash merges create new commits. Added the missing merge SHAs to the PR #11, #13 and #14 log entries.
- **Files:** `docs/PROGRESS.md`.
- **Contracts:** none.
- **Verification:** `npm run build` ✅ (14 precache entries ≈ 766.46 KiB).
- **Follow-ups:** The merged branches listed above can be deleted from GitHub.

### 2026-12-21 — Real-time location, 24h lighting/glare, dynamic weather effects & evening underwater illumination  (Gemini, branch `gemini/live-weather-lighting`) → merged in PR #14, `947a349`
- **What:** Added real-time location-aware timing and weather conditions across the entire pond, dynamic time/weather water glare, visible falling rain & strength-scaled ripples, evening/night upward underwater illumination, and full settings customization (excluding snow):
  - **Live Location & Weather (`WeatherService`):** Resolves user's city/area, sunrise/sunset, and current live weather via Browser Geolocation + BigDataCloud reverse geocoding, GeoJS / ipwho.is IP fallback, and Open-Meteo (with offline IANA timezone fallback and `localStorage` caching). Snow WMO codes are gracefully mapped to serene `mist`.
  - **Top-Left Corner Location & Weather Badge + Settings (`HudOverlay`, `main.css`):** Added a matte frosted-glass corner badge (`#btn-location-weather`) in the unobstructed top-left corner displaying a location pin icon, current city name, dynamic day/night weather SVG icon, live temperature + weather label, and live/custom indicator dot. Upgraded the settings popover with **Live Local Time & Weather** sync + refresh button, a smooth **24-hour Time of Day** slider + 6 quick presets (`Dawn`, `Morning`, `Noon`, `Sunset`, `Evening`, `Night`), and 9 **Weather** chips (`Clear`, `Partly Cloudy`, `Overcast`, `Mist`, `Windy`, `Drizzle`, `Rain`, `Heavy Rain`, `Thunderstorm` — no snow), persisted in `localStorage['koi-pond:environment-v1']`. Automatically suppresses the bottom feed-hint pill while the popover is open.
  - **Continuous 24-Hour Lighting & Glare (`PondAtmosphere`, `WaterSurface`, `PondBed`):** Replaced static mood-only lighting with a continuous 24h solar/lunar + weather evaluator. Water glare direction tracks the sun/moon arc, GGX roughness shifts from sharp midday diamond glints to broad diffused overcast/rain sky sheen, drifting cloud shadows glide across water and riverbed in `partlyCloudy`, and `windy`/storm conditions amplify directional Gerstner swells, capillary chop, and foliage/pellet breeze drift.
  - **Visible Falling Rain, Splash Crowns, Mist & Thunderstorm (`WeatherEffects`, `RippleSimulation`, `PondAudio`):** Added pooled 3D falling raindrop streaks (`220`) and beaded meniscus impact crowns (`72`) hitting `y = 0` to inject zero-sum chirped rain ripples scaled to drizzle/rain/heavy-rain/storm intensity (`RippleSimulation` `maxSources` raised `24 → 36` with `12` reserved interactive slots so rain never starves feeding/fountain splashes). Added a drifting procedural pond mist veil (`mist`, rain spray, dawn dew), thunderstorm double-flicker sheet lightning flashes, and procedural Web Audio rainfall patter, garden breeze hush, and delayed distant rolling thunder.
  - **Evening & Night Underwater Pond Illumination (`PondBed`, `KoiMaterial`, `WaterSurface`, `JapaneseFountain`, `PondEngine`):** Added 3 localized warm golden-amber submerged pond uplights (`POND_CONFIG.weather.underwaterLightAnchors`) that automatically illuminate through sunset → evening → night: glowing warmly on the riverbed pebbles, bathing passing koi flanks and gossamer fins from below, shining up through the water meniscus to backlight ripples, and casting warm upward light (`surfaceUpLights` + shader glow) onto above-water lily pads, autumn leaves, mossy fountain boulders, pouring stream/foam, falling rain streaks, and evening mist.
- **Files:** `src/weather/WeatherService.ts` (new), `src/weather/PondAtmosphere.ts` (new), `src/weather/WeatherEffects.ts` (new), `src/types/pond.ts`, `src/config/pondConfig.ts`, `src/core/PondEngine.ts`, `src/water/RippleSimulation.ts`, `src/water/WaterSurface.ts`, `src/pond/PondBed.ts`, `src/koi/KoiMaterial.ts`, `src/koi/KoiSystem.ts`, `src/fountain/JapaneseFountain.ts`, `src/foliage/PondFoliage.ts`, `src/food/PelletSystem.ts`, `src/audio/PondAudio.ts`, `src/ui/HudOverlay.ts`, `src/styles/main.css`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`, `CLAUDE.md`, `GEMINI.md`, `README.md`.
- **Contracts:** New `WeatherCondition`, `TimePresetId`, `LiveLocationWeather`, `EnvironmentSettings`, and `AtmosphereState` (extends `MoodPreset`) types; `POND_CONFIG.weather`, `WEATHER_OPTIONS`, `TIME_PRESETS`, and `ripple.splash.maxSources` (`24 → 36`) / `reservedInteractiveSlots` (`12`). `RippleSimulation.addSplash()` accepts optional `{ isAmbient?, durationScale? }`. `WaterSurface`, `PondBed`, `KoiMaterial`, and `KoiSystem` accept shared `underwaterLightPositions: readonly THREE.Vector3[]` and extended atmosphere/lightning uniforms; `PondFoliage` and `PelletSystem` add `setWind()`. `WeatherEffects` instanced raindrop & splash-crown meshes set `frustumCulled = false`.
- **Verification:**
  - `npm run typecheck && npm run build` ✅ (14 precache entries ≈ 766.46 KiB).
  - Live headless browser QA against clean `vite preview` (`430×932` portrait): zero console/WebGL errors; verified live GeoJS + Open-Meteo location & weather resolution (`Singapore · 27°C · Overcast`), unobstructed top-left corner badge, non-overlapping settings popover (with feed-hint suppression, 24h slider, 6 time presets, 9 non-snow weather conditions, Reset to Live), Noon Clear glare & tap feeding, Evening Rain falling drop streaks + splash crowns + concentric rain ripples + localized warm golden underwater light pools over deep midnight-teal water, and Night Mist softly illuminated from below.
- **Follow-ups:** Check mobile GPU frame rate in Heavy Rain / Thunderstorm on a physical phone, verify browser GPS prompt flow on iOS/Android, and balance procedural rain/wind/thunder audio levels against the bamboo fountain trickle on phone speakers.

### 2026-12-20 — Realistic water-damped floating leaf contact (exact silhouettes, no invisible repulsion)  (Gemini, branch `gemini/realistic-leaf-contact`) → merged in PR #13, `e6f88ab`
- **What:** Fixed momiji (and ginkgo) leaves repelling each other across empty water without touching, and replaced springy bounce impulses with real-world floating-leaf physics:
  - **Exact rotated multi-circle silhouettes (`PondFoliage`):** Replaced single oversized bounding circles (`0.195` momiji / `0.205` ginkgo, which left huge empty water gaps between maple lobes and above/below ginkgo fans) with pre-allocated world-space sub-circles fitted strictly inside each leaf's painted contour (`14`-circle `MOMIJI_SHAPE` hugging all 7 maple lobes + palm, `7`-circle `GINKGO_SHAPE` hugging the golden fan wedge and cleft) behind a fast bounding-radius broadphase. Tightened `lilyPadCollisionRadius` from `0.52` to `0.505` to match the painted green rim.
  - **Water-damped 2D rigid-body contact (no repulsion):** Removed the artificial `leafDeflectionImpulse` repulsion floor and lowered `leafRestitution` (`0.48 → 0.08`). Impulses now fire strictly when touching lobes/wings have negative closing velocity (`vn < 0`), solving true 2D rigid-body linear + angular contact (`v_contact = v + ω × r`, wet friction `leafContactFriction = 0.22`, flat-leaf gyration radius `0.105·scale`) at the exact touching lobe/wing point so leaves gently pivot around the contact point, nudge each other smoothly, and glide past one another, lily pad rims, and fountain stones.
  - **Coherent pond current & clean wraps:** Replaced independent per-leaf motor drift with a spatially smooth pond surface flow field plus subtle wind-catch drift (`courseSpeed = 0.02–0.036`, `leafWaterDrag = 1.35`, `leafAngularDrag = 2.6`, `leafCourseBlend = 0.45`), and kept off-screen toroidal wraps clear of other off-screen leaves.
- **Files:** `src/foliage/PondFoliage.ts`, `src/config/pondConfig.ts`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`, `README.md`.
- **Contracts:** none (`PondFoliage` public API unchanged). `POND_CONFIG.foliage` replaces `ginkgoCollisionRadius`, `momijiCollisionRadius`, `leafDeflectionImpulse`, `leafSpinFromCollision` with `leafContactFriction` (`0.22`), adjusts `lilyPadCollisionRadius` (`0.505`), `leafRestitution` (`0.08`), `leafCourseBlend` (`0.45`), `leafWaterDrag` (`1.35`), `leafAngularDrag` (`2.6`), `leafCollisionIterations` (`4`).
- **Verification:**
  - `npm run typecheck && npm run build` ✅ (14 precache entries ≈ 696.11 KiB).
  - Automated realistic contact suite across portrait (`430×932`) and landscape (`932×430`): verified near-miss momiji leaves (`dist = 0.307`, `lobeGap = 0.0576`) experience zero repulsion (`relSpeed = 0.00010`), close ginkgo fans (`0.24·scale`) have no invisible halo (`lobeGap = 0.0376`), off-center momiji lobe contact touches cleanly (`maxOverlap = 0.00000`) with zero speed spike (`0.236 ≤ 0.240`), natural push (`0.081`), and gentle off-center pivot (`0.125 rad/s`), and 120 s (7,200-frame) stress runs hold `maxSubOv = 0.00002`, `maxPadOv = 0.00000`, `maxStoneOv = 0.00000`, `0` NaNs.
- **Follow-ups:** Visually observe long idle drift sessions on a physical phone to confirm the calm current pace and lobe-pivot feel.

### 2026-12-20 — Floating leaf & lily-pad collisions with watery deflection and course changes  (Gemini, branch `gemini/floating-leaf-collisions`) → merged in PR #12, `b7c61b8`
- **What:** Fixed floating leaves passing through each other (and through lily pads) on the water surface:
  - **Leaf-to-leaf collisions (`PondFoliage`):** Added a 3-iteration collision solver (`leafCollisionIterations = 3`) using visual-envelope radii (`ginkgoCollisionRadius = 0.205`, `momijiCollisionRadius = 0.195`) and area-weighted mass (`scale²`). Colliding autumn leaves separate cleanly without overlapping, rebound with soft watery elasticity (`leafRestitution = 0.48`) and glancing side-slip (`leafDeflectionImpulse = 0.055`), pick up realistic damped yaw spin from off-center contact (`leafSpinFromCollision = 1.65`, `leafAngularDrag = 1.6`), and redirect their persistent drift heading (`courseAngle`, `leafCourseBlend = 0.85`) so they visibly change course and glide apart rather than grinding or passing through each other.
  - **Leaf-to-lily-pad & leaf-to-fountain-stone deflection:** Autumn leaves collide cleanly at lily pad rims (`lilyPadCollisionRadius = 0.52`), deflect and change course around the pad, spin slightly from rim contact, and impart a gentle reciprocal sway to the tethered lily pad. Fountain stone contacts now also use each leaf's collision radius and smoothly redirect course and spin around the corner boulders.
  - **Non-overlapping lily pad clusters & spawns:** Relaxed initial lily pad cluster anchors in `buildLilyPads` so adjacent pads nestle cleanly edge-to-edge on narrow portrait screens instead of clipping, added soft pairwise lily-pad-to-lily-pad rim collisions during `update()`, and updated `buildAutumnLeaves` to spawn leaves clear of other leaves, lily pads, and fountain stonework.
- **Files:** `src/foliage/PondFoliage.ts`, `src/config/pondConfig.ts`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`, `README.md`.
- **Contracts:** none (public `PondFoliage` API unchanged). `POND_CONFIG.foliage` adds `ginkgoCollisionRadius`, `momijiCollisionRadius`, `lilyPadCollisionRadius`, `leafRestitution`, `leafDeflectionImpulse`, `leafCourseBlend`, `leafSpinFromCollision`, `leafWaterDrag`, `leafAngularDrag`, `leafCollisionIterations`.
- **Verification:**
  - `npm run typecheck && npm run build` ✅ (14 precache entries ≈ 693.30 KiB).
  - Automated 120 s (7,200-frame) physics simulation across both portrait (`430×932`) and landscape (`932×430`) bounds with forced head-on leaf collisions, leaf-into-lily-pad hits, koi wakes, fountain outflow, and periodic taps: zero initial overlaps, zero pass-throughs, clear post-collision course turns (`67°–175°`), max overlap `≤ 0.00036` across 7,200 frames, and `0` NaNs.
  - Live headless browser verification against `vite preview` at `430×932` portrait (initial view + post-tap scatter): zero console/page errors; verified non-overlapping corner lily pad clusters and cleanly separated floating ginkgo & momiji leaves.
- **Follow-ups:** Tune `leafDeflectionImpulse` or `leafRestitution` if desired after viewing long idle drift sessions on a physical phone.

### 2026-12-20 — Corner Japanese bamboo fountain (*kakehi*), pouring water disturbance & koi reactions  (Gemini, branch `gemini/japanese-bamboo-fountain`) → merged in PR #11, `6a39652`
- **What:** Added a traditional Japanese garden bamboo fountain (*kakehi*) in the **top-right (`+X, -Z`) corner** — balancing the lotus-blossom lily pad clusters while staying completely clear of the bottom-right HUD and mobile thumb feeding zone:
  - **Authentic Japanese craftsmanship (`JapaneseFountain`):** Smooth water-worn mossy river boulders (`SphereGeometry` organic sculpting + granite/moss procedural textures), velvet *koke* moss cushions, submerged mood-tinted stone footings & sun-offset pond-bed shadows in Pass 1 (refracted by outgoing ripples), vertical bamboo standpipe (*tsuka*), dark palm-fiber twine cross-lashing (*shuro-nawa*), and a diagonally beveled green bamboo spout (*kakehi*) with pale inner cavity. Repositions smoothly for portrait and landscape aspect ratios on `resize()`.
  - **Realistic Linear HDR water effects:** Parabolic gravity-driven pouring water stream (`P0 + v0·t + ½g·t²`) with continuity thinning, traveling Plateau-Rayleigh surface ripples, crystal-glass translucency, Schlick Fresnel rims, internal rushing filaments, and GGX sun glitter matching `WaterSurface` across all 4 moods; animated aerated plunge foam crown at `y = 0.016`; and `40` pooled 3D ballistic splash droplets (`InstancedMesh`) arcing around the impact collar.
  - **Physical surface disturbance:** Emits organic net-zero chirped ripple pulses (`0.32–0.48 s`, size `0.68–0.90`, strength `0.080–0.122`) and occasional satellite droplet micro-splashes through `RippleSimulation.addSplash()` (so outgoing rings cast live focused caustics on the riverbed without forming a glassy centre mound), registers analytical wave rings in `PelletSystem`, spawns aerated micro-bubbles (`BubbleSystem.spawnFountainBubble`, pool raised `96 → 144`), drives an outward surface current (`outflowSpeed = 0.92`) pushing nearby pellets & drifting autumn leaves, bounces airborne pellets off corner stones, repositions the single top-right lily pad downstream to `(0.86, -0.18)`, and adds a subtle spatialized bamboo water trickle (`panX = 0.56`) to `PondAudio`.
  - **Koi reactions (`KoiSystem`):** Koi steer clear of the corner stone cluster at all depths, feel depth-attenuated outward current drift & turbulence buffeting inside `disturbanceRadius` (`2.35`), startle briefly / duck deeper / veer away if shallow (`snout.y > -0.86`) inside `plungeRadius` (`0.88`), and bold cruising koi (`boldness > 0.52`) occasionally glide along the sunlit oxygenated outer ripple fringe before meandering back into open water.
- **Files:** `src/fountain/JapaneseFountain.ts` (new), `src/config/pondConfig.ts`, `src/types/pond.ts`, `src/core/PondEngine.ts`, `src/koi/KoiSystem.ts`, `src/food/PelletSystem.ts`, `src/foliage/PondFoliage.ts`, `src/effects/BubbleSystem.ts`, `src/audio/PondAudio.ts`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`, `CLAUDE.md`, `GEMINI.md`, `README.md`.
- **Contracts:** New `FountainDisturbance` type and `POND_CONFIG.fountain` block. `JapaneseFountain` splits `underwaterGroup` (Pass 1) and `surfaceGroup` (Pass 2); its droplet `InstancedMesh` uses `frustumCulled = false`. `KoiSystem.update`, `PelletSystem.update`, and `PondFoliage.update` accept optional trailing `fountain?: Readonly<FountainDisturbance>`. `BubbleSystem` pool `96 → 144` and adds `spawnFountainBubble()`.
- **Verification:**
  - `npm run build` ✅ (`tsc --noEmit` + Vite production bundle + PWA `generateSW`, 14 precache entries ≈ 687.78 KiB).
  - Live browser visual inspection against `vite preview` at `430×932` portrait across Morning Sun, Evening Lantern, and post-feed scatter near the fountain: zero console errors; verified translucent crystal stream, water-worn mossy boulders, beveled bamboo spout, airy plunge foam & 3D droplets, round concentric ripples & floor caustics, and koi swirling/reacting smoothly around the disturbance zone. (Landscape `capturePage` timed out in the headless webview while page interactions succeeded.)
- **Follow-ups:** Check fountain trickle audio mix, mobile GPU frame rate with 40 droplets + foam/stream shaders, and desktop landscape visual framing on a physical phone/browser.

### 2026-12-20 — Documentation audit & docs-always-current protocol  (Claude Code, branch `claude/trusting-heisenberg-eo6dj8`) → merged in PR #10
- **What:** Brought all docs in line with the code after PRs #7–#9:
  - `README.md` still described the first release (dark-olive pond, `256×256` ripples, 8 varieties, a "Zen Overcast" mood, no flick or full screen). It now matches the current app and links GEMINI.md and PROGRESS.md.
  - Fixed this file's "Current State" snapshot: a garbled water sentence, mentions of pellet skips and entry skids, the build size, and the empty known-gaps list (now filled from open follow-ups).
  - `docs/ARCHITECTURE.md`: corrected the ripple dispersion value (`0.025`), added missing `WaterSurface` uniforms, added a `PondBed` uniform list, repaired a broken sentence, and noted that skips are off.
  - `CLAUDE.md` / `GEMINI.md`: dropped "skips" from the splash rule and added the "ripples need a visible cause" rule to contract 4 (kept identical apart from the title).
  - **Protocol (user request: every change must update all docs so Gemini always knows the latest development):** the Co-Development Protocol now also requires keeping `README.md`, `docs/ARCHITECTURE.md` and both agent guides current with every change (not just contract changes), tagging each log entry with the PR/commit that merged it, and keeping "Current State" in step with `main`. All existing log entries are now tagged with their PR and merge commit.
- **Files:** `README.md`, `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`.
- **Contracts:** documents the existing koi surface-wake rule as an invariant (no code change).
- **Verification:** `npm run build` ✅ (14 precache entries ≈ 654 KiB); every value quoted in the edited docs was checked against `src/config/pondConfig.ts` and the shaders.
- **Follow-ups:** none.

### 2026-12-20 — Gentle pellet ripples, no skips, no causeless ripples  (Claude Code, branch `claude/trusting-heisenberg-eo6dj8`) → merged in PR #9, `15ae6dc`
- **What:** Three ripple problems the user reported, each confirmed by logging every ripple the simulation receives (temporary debug hook in a dev build, not committed):
  - **Flicked pellets' ripples away from the pellet:** fast flicked pellets skipped once 52% of the time. The ring formed at the skip point while the pellet hopped on ~0.4–0.7 units. Skips are now off (`pellets.skipChance = 0`; light pellets don't skip). The earlier skid fix holds: pellets moved ≤ 0.01 units in the 1 s after landing.
  - **Ripples too aggressive:** pellet landings used almost koi-gulp strength (size 0.85–1.27, strength 0.2–0.42). They now use `ripple.pelletSplash` (size 0.6–0.77, strength 0.085–0.17): a few faint, fine rings. The analytical rocking wave on nearby pellets was reduced to match. Koi gulps are unchanged.
  - **Ripples with no event:** koi shallower than 0.38 emitted surface wakes, and the shallow cruising layer sits at 0.35, so quietly cruising koi dripped ripples constantly (12 events in 20 s idle on a low-fps headless run; ~9/s per shallow koi at 60 fps). Approaching koi also fired subsurface "upwelling" drops down to 0.85 deep. Wakes now need the snout within `koi.surfaceWakeDepth = 0.14` of the surface, and the upwelling branch is removed. Idle: 0 events in 20 s. During feeding every drop came from a koi at the surface (snout ≥ −0.14, `feed`/`eat`).
- **Files:** `src/config/pondConfig.ts`, `src/core/PondEngine.ts`, `src/food/PelletSystem.ts`, `src/koi/KoiSystem.ts`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`.
- **Contracts:** none. Config adds `pellets.skipChance`, `ripple.pelletSplash.*`, `koi.surfaceWakeDepth`.
- **Verification:**
  - `npm run build` ✅ (14 precache entries ≈ 654 KiB).
  - Instrumented headless Chromium runs: 20 s idle and a 9 s feeding run, logging every ripple with the nearest koi's state/depth, plus pellet drift after landing.
  - Visual: 2× tap close-ups and a flick filmed at 0.9/1.5/2.3 s. No page or console errors.
- **Follow-ups:** If pellet ripples feel too faint on a real phone, raise `ripple.pelletSplash.strength`.

### 2026-12-20 — Ripples start where pellets land  (Claude Code, branch `claude/trusting-heisenberg-eo6dj8`) → merged in PR #9, `15ae6dc`
- **What:** Ripples appeared to start beside the pellets. Two causes:
  - **Floor caustics were projected along slanted sunlight** onto a floor ~2.65 deep, so each splash's bright floor rings (the most visible part of a ripple since the previous change) landed ~0.85 units down-left of the pellet (Morning Sun), and perspective shrank the deep floor toward the screen centre. The floor shader now samples the ripple where the camera's line of sight crosses the surface, keeping only a small sun shift (`ripple.causticSunShift = 0.03`), so floor rings sit under the surface rings and the pellet.
  - **Pellets skidded after landing:** they kept 34% of their flight speed (cap 2.2 units/s), sliding up to ~0.57 units after a flick, away from their ring's centre. Now `entrySkidRetention 0.04` with a new `entrySkidMaxSpeed 0.3` cap (≤ ~0.15 units), as real pellets stop almost at once.
- **Files:** `src/pond/PondBed.ts`, `src/food/PelletSystem.ts`, `src/config/pondConfig.ts`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`.
- **Contracts:** none. Config adds `ripple.causticSunShift`, `pellets.entrySkidMaxSpeed`; `pellets.entrySkidRetention 0.34 → 0.04`.
- **Verification:**
  - `npm run build` ✅ (14 precache entries ≈ 654 KiB).
  - Headless Chromium against `vite preview` at 430×932: a flick filmed at 0.9 / 1.5 / 2.3 s before vs. after (pellets went from the edge of their rings, with floor rings offset down-left, to the ring centres), plus 2× tap close-ups at 0.7 s and 1.5 s.
- **Follow-ups:** Pellets still drift slowly afterwards with the pond current and koi wakes (intended).

### 2026-12-20 — Ripples modelled on real reference photos  (Claude Code, branch `claude/trusting-heisenberg-eo6dj8`) → merged in PR #8, `717ff53`
- **What:** Reworked ripples against the user's reference photos of real drop ripples (two oblique, one top-down into a sunlit teal pool):
  - **Ring trains from splash sources:** pellet landings, skips and koi gulps now start a short-lived pulsing source instead of a single impulse. The source's wavelength falls over its life, so each splash leaves 4–5 rings: wide-spaced and soft outside, tighter and stronger inside, then a calm centre (references 1–3). Prototyped in NumPy first; the old single ringed impulse filled the centre with squarish grid noise.
  - **No glassy beads:** sources inject only the change of a zero-at-both-ends displacement curve, so splashes add no net water. Before this, the 2D wave equation left a slowly fading mound that rendered as a glass bead at each splash centre.
  - **Lens-focused floor caustics:** ring crests now focus sunlight as lenses (`1 / (1 − focus·curvature)`), drawing crisp bright lines on the stones with slightly dimmer gaps, like the top-down reference.
  - **Rounded ridges:** walls facing the sun side catch a thin glare band and opposite walls darken a little, so rings read as smooth ridges (references 1–2), kept subtle so they don't become crescents.
  - Single drops (koi wakes, finger drags) use a smooth dimple, so wakes no longer seed grid noise.
- **Files:** `src/water/RippleSimulation.ts`, `src/water/WaterSurface.ts`, `src/pond/PondBed.ts`, `src/core/PondEngine.ts`, `src/config/pondConfig.ts`, `src/types/pond.ts`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `docs/PROGRESS.md`.
- **Contracts:** new `RippleSimulation.addSplash(u, v, size, strength)` and `RippleSplashSource` type; `PondEngine.injectWorldSplash()` for pellet splashes/skips and koi wake events with `|strength| ≥ 0.12`. `addDrop` profile is now a smooth dimple. Config: `ripple.impulseRings` removed; adds `ripple.splash.*`, `causticFocus`, `causticGain`, `causticDim`, `ringGlare`. New splash rule in CLAUDE.md/GEMINI.md contract 4.
- **Verification:**
  - `npm run build` ✅ (14 precache entries ≈ 653 KiB).
  - NumPy prototype of the solver (old impulse vs. chirped source) to choose source timing and frequencies.
  - Headless Chromium against `vite preview`: 2× close-ups 0.7 s and 1.5 s after a tap, full 430×932 portrait frames at 0.9 s and 3 s, and 932×430 landscape; no page or console errors.
- **Follow-ups:** Verify on a real phone, including frame rate (the solver now loops over 24 source slots per texel). Tune `ripple.splash.gain`, `causticFocus` and `ringGlare` there if rings look too strong or too faint.

### 2026-12-20 — Thin, realistic ripple rings  (Claude Code, branch `claude/trusting-heisenberg-eo6dj8`) → merged in PR #8, `717ff53`
- **What:** Ripples looked like thick, glassy white tubes with rainbow halos, not like real pond ripples. Now each pellet or koi disturbance spreads as a train of fine, thin concentric rings that show mainly as a light refraction wobble with thin sky/sun highlights, and as thin caustic lines on the pond floor.
  - **Finer waves:** drops are smaller (`impulseRadiusScale 0.62`) and launch a ringed packet (`impulseRings 1.8` crests per radius, squared cosine envelope) instead of a wide dimple + one collar, so wavelengths are ~3× shorter. Going much shorter made rings turn squarish at the grid limit, so 1.8 was chosen over 2.2.
  - **Subtler shading:** ripple gradient gain `0.26 → 0.21` (now `ripple.normalStrength`, tilt clamp `0.9 → 0.6`); ripple sky-sheen boost `0.48 → 0.16` (this was the main "white tube" source); ripple specular gain `3.2 → 1.6`; glitter ripple boost `2.4 → 0.9`; crest subsurface glow `0.24 → 0.07`; meniscus rim `0.30 → 0.08`; lensing `±0.15..0.25 → ±0.08..0.12`; ripple colour split `0.05 → 0.025`.
  - **Floor caustics:** colour split `2.8 → 0.35` texels (no more rainbow halos), and curvature uses the solver's isotropic 9-point weights so fine rings focus into round lines.
- **Files:** `src/water/RippleSimulation.ts`, `src/water/WaterSurface.ts`, `src/pond/PondBed.ts`, `src/config/pondConfig.ts`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`.
- **Contracts:** none changed. Config adds `ripple.impulseRadiusScale`, `ripple.impulseRings`, `ripple.normalStrength`; `addDrop` radii are multiplied by `impulseRadiusScale` in the shader (call sites unchanged).
- **Verification:**
  - `npm run build` ✅ (14 precache entries ≈ 651 KiB).
  - Headless Chromium against `vite preview`: 2× close-ups 0.7 s and 1.5 s after a tap at 430×932 (before vs. after), full portrait frame, and 932×430 landscape; no page or console errors.
- **Follow-ups:** Check on a real phone (thin rings may need `normalStrength` nudged up on small/dim screens). Koi wakes use the same finer packets; watch whether rushing wakes now read as too faint.

### 2026-12-20 — Round, undistorted ripples on any screen shape  (Claude Code, branch `claude/trusting-heisenberg-eo6dj8`) → merged in PR #8, `717ff53`
- **What:** Ripples looked distorted on phones: in portrait every ring was a tall oval (about 2:1), with heavy rainbow fringes and lighting that didn't match the ring shape. Causes and fixes:
  - **Stretched grid:** the ripple solver used a square `512×512` grid stretched over a tall water plane, so each texel was ~2× taller than wide and waves travelled ~2× further vertically. The grid is now fitted to the water plane's aspect (≈`512²` texels total, e.g. `347×755` on a 430×932 phone) so texels are square in world space, and it is re-fitted on resize/rotation.
  - **Oval drops:** impulse radii were measured in raw UV; they are now measured in aspect-corrected units so each drop starts round.
  - **Flipped Z normal:** the Scharr gradient's Z component had the wrong sign (ripple `v` runs toward world `-Z`), so sun highlights and reflections sat on the wrong side of ring crests top-to-bottom versus left-to-right. Fixed.
  - **Stretched refraction:** the refraction offset was added in screen UV without aspect correction, bending the floor ~2× more vertically than horizontally in portrait. It is now scaled per axis (`uRefractAspect`) and follows the physical direction (against the normal's tilt).
  - **Rainbow fringes:** chromatic split reduced from `0.04 + 0.14` to `0.015 + 0.05` (now `POND_CONFIG.ripple.dispersionBase` / `dispersionRipple`).
  - Bed ripple-caustic chromatic offset now flips the sun's Z for ripple UV; analytical pellet wave speed uses the real world texel size.
- **Files:** `src/water/RippleSimulation.ts`, `src/water/WaterSurface.ts`, `src/pond/PondBed.ts`, `src/core/PondEngine.ts`, `src/config/pondConfig.ts`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `docs/PROGRESS.md`.
- **Contracts:** `new RippleSimulation(renderer, waterSpanX, waterSpanZ)`; new `resize(renderer, spanX, spanZ)`, `texelSize` (shared `Vector2`, updated in place) and `texelWorldSize`. `WaterSurface` and `PondBed` constructors take `rippleTexel` after `rippleTexture` and use it as `uRippleTexel`. `addDrop` radius is a fraction of `√(spanX·spanZ)`. Config adds `ripple.maxGridSize`, `ripple.dispersionBase`, `ripple.dispersionRipple`. New ripple-roundness rule in CLAUDE.md/GEMINI.md contract 4.
- **Verification:**
  - `npm run build` ✅ (14 precache entries ≈ 650 KiB).
  - Headless Chromium against `vite preview`, before/after at 430×932 portrait (rings went from ~2:1 ovals to circles) and 932×430 landscape (circles); no page or console errors.
- **Follow-ups:** Rotating the device clears in-flight ripples (the grid is reallocated). `PondBed` floor geometry is still built from the initial bounds and not rebuilt on resize (pre-existing).

### 2026-12-20 — Uplifted spring pond palettes & photorealistic glittering water/ripples  (Gemini, branch `gemini/uplifted-pond-realistic-water`) → merged in PR #7, `336a455`
- **What:** Transformed the pond atmosphere from dark murky olive into a calm, sunlit, crystal-clear Japanese spring garden pond and upgraded water optics and ripple realism across the entire Three.js rendering stack:
  - **Linear HDR + Selective Bloom Pipeline (`PondEngine`):** Fixed the previous custom-shader linear-to-sRGB gamma crush (which made dark pond colors appear near-black) by moving Pass 1 (`underwaterTarget`) and Pass 2 (`EffectComposer` → `RenderPass` → `UnrealBloomPass` → `OutputPass`) into a unified Linear HDR pipeline with ACES Filmic tone mapping and mood-modulated selective bloom (`threshold: 1.06`) that makes only bright wave-crest sun glints sparkle cleanly.
  - **Uplifted Inviting Moods (`pondConfig`, `index.html`, `main.css`, `vite.config.ts`):** Switched default landing mood to **Morning Sun (`朝陽`)** in serene crystal jade-teal, and uplifted **Misty Jade (`静寂の翡翠`)**, **Autumn Gold (`秋陽`)**, and **Evening Lantern (`宵灯り`)** with matching PWA/CSS theme colors.
  - **Isotropic 512×512 Ripple Physics (`RippleSimulation`):** Upgraded from `384×384` 4-neighbor finite differences to a `512×512` **9-point 4th-order isotropic Laplacian** (`waveC2: 1.65`, `damping: 0.991`) with ringed meniscus collar impulses so every droplet splash and koi wake expands in silky, perfectly circular concentric wave trains (synced with `PelletSystem` analytical wave speed).
  - **Photorealistic Glittering Water Shader (`WaterSurface`):** Replaced Sobel/Blinn-Phong shading with 3×3 Scharr heightfield normals, 6-wave trochoidal breeze swells + 6-wave continuous capillary wavelets, chromatic RGB-dispersed refraction + wave-curvature lensing, translucent subsurface jade crest scatter, true `cameraPosition` Schlick Fresnel reflections against an upgraded `1024×1024` sunlit sky/cloud/canopy dome, and continuous GGX liquid specular ribbons + HDR wave-crest sun glitter.
  - **Live Ripple-Projected Riverbed Caustics & Clear Koi Optics (`PondBed`, `KoiMaterial`):** Bound `RippleSimulation.texture` into `PondBed` so every splash and koi wake projects live chromatic refracted caustic rings across natural multi-mineral river stones and sculpted mood-tinted perimeter boulders, paired with softer dappled ambient caustics and gentler spectral Beer-Lambert depth clarity on swimming koi.
- **Files:** `src/config/pondConfig.ts`, `src/types/pond.ts`, `src/water/RippleSimulation.ts`, `src/water/WaterSurface.ts`, `src/pond/PondBed.ts`, `src/koi/KoiMaterial.ts`, `src/core/PondEngine.ts`, `index.html`, `src/styles/main.css`, `vite.config.ts`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `docs/PROGRESS.md`.
- **Contracts:** `MoodPreset` adds `glitterStrength: number`; default mood is `'morning'`. `POND_CONFIG.ripple` resolution `384` → `512`, adds `waveC2: 1.65`. `PondBed` constructor adds `(waterSpanX, waterSpanZ, rippleTexture, rippleEncoded)` and `update()`/`resize()` accept live ripple texture and water span. Pass 2 renders via `EffectComposer` (`RenderPass` → `UnrealBloomPass` → `OutputPass`). Updated `docs/ARCHITECTURE.md`, `CLAUDE.md`, and `GEMINI.md`.
- **Verification:**
  - `npm run build` ✅ (`tsc --noEmit` + Vite production bundle + PWA `generateSW`, 14 precache entries ≈ 648 KiB).
  - Live headless browser visual inspection across clean preview origin (`960×540` & `640×360`): zero console/WebGL errors; visually verified calm Morning Sun, concentric tap/flick ripples with wave-crest liquid glitter & chromatic refraction, koi feeding wakes, Autumn Gold, and Evening Lantern golden shimmer.
- **Follow-ups:** Check mobile GPU frame rates with `UnrealBloomPass` on mid-range Android/iOS hardware and tune bloom/glitter intensity if needed.

### 2026-12-20 — Real-world feed physics & length-scaled flick throwing  (Gemini, branch `gemini/feed-physics-flick`) → merged in PR #6, `43fb3f3`
- **What:** Replaced static vertical pellet drops with physical 3D feed behavior and added a flick-to-throw gesture:
  - **Flick gesture (`PondEngine` + `PelletSystem.flick`):** Swiping and releasing (`>= 20 px`) launches 4–8 pellets along the flick direction; throw distance, arc apex, and lateral hand-toss fan scale with flick length (with a slight release-speed bonus and bank-safe clamping). Quick taps (`< 20 px`) toss a gentle 3–6 pellet cluster; slow holds (`>= 580 ms` after `>= 18 px` at low speed) still enter finger-in-water drag mode. Updated the initial Zen hint to "Tap or flick to scatter feed".
  - **Airborne 3D ballistics & drop shadows:** True 3D projectile arcs with gravity (`12.6`), horizontal aerodynamic drag (`0.38`), 3D tumbling, bank ricochets, lily-pad rim bounces, and sun-offset soft water-surface shadows (`PelletSystem.shadowMesh`) so flight height reads clearly from the top-down camera. Fast low flicked pellets occasionally skip once across the meniscus.
  - **Landing ripples & splash response:** Every pellet landing or skip injects a crisp impact-scaled concentric ripple into `RippleSimulation`, emits an expanding analytical surface wave ring, nudges nearby foliage, spawns fleeting micro-bubbles on energetic impacts, and plays impact-scaled droplet plips (`PondAudio.playPelletSplash`).
  - **Living floating physics:** Water entry now plunges and settles via a damped buoyancy spring plus residual forward skid with linear + quadratic hydrodynamic drag. Floating pellets bob and rock on capillary breeze waves and GPU-speed-matched expanding wave rings (from splashes, koi gulps, and surface wakes), swirl gently in shallow koi wakes, slide around lily pads, softly bounce apart on collision, and exhibit subtle Cheerios-effect meniscus clustering on calm water.
- **Files:** `src/food/PelletSystem.ts`, `src/core/PondEngine.ts`, `src/config/pondConfig.ts`, `src/types/pond.ts`, `src/foliage/PondFoliage.ts`, `src/effects/BubbleSystem.ts`, `src/audio/PondAudio.ts`, `src/ui/HudOverlay.ts`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `docs/PROGRESS.md`.
- **Contracts:** `PelletSystem` constructor now takes `(mood: MoodPreset)`, exposes `shadowMesh` (`renderOrder = 11`, mounted in Pass 2 `surfaceScene`, `frustumCulled = false`), adds `flick()` and `addSurfaceWave()`, and updates `update()` signature to emit `PelletSplashEvent` with wave/koi/lily-pad inputs. `Pellet` adds `bobOffset`, `bobVelocity`, `skips`, `rotation`, `angularVelocity`; new `PelletSplashEvent` type. `PondEngine` adds `flickFeed()`. `PondFoliage` exposes `getLilyPadColliders()` and intensity-scaled `applyTapImpulse()`. `BubbleSystem` adds `spawnSplashMicro()`. `PondAudio.playPelletSplash()` accepts optional `intensity`. Updated `docs/ARCHITECTURE.md`, `GEMINI.md`, and `CLAUDE.md`.
- **Verification:**
  - `npm run build` ✅ (strict `tsc --noEmit` + Vite production bundle + PWA `generateSW`, 14 precache entries ≈ 619 KiB).
  - Live headless browser verification against `vite preview` (1280×712): zero console/page errors; confirmed updated hint, tap scatter & dismissal, proportional throw distance from short (180 px) to long (250–500 px) flicks, concentric landing ripples, surface pellet bobbing/drifting, and koi turning to eat landed pellets.
- **Follow-ups:** Test flick feel, throw distance gain (`flickLengthGain`), and shallow-skip frequency on a physical mobile touch screen (portrait & landscape) and tune in `POND_CONFIG.pellets` if needed.

### 2026-12-20 — Hide status bar & navigation buttons while in use  (Claude Code, branch `claude/eloquent-pasteur-jeel10`) → merged in PR #5, `ddc31db`
- **What:** The phone's notification bar and navigation buttons are now hidden while the pond is in use.
  - Installed PWA: the manifest uses `display: 'fullscreen'` (with `display_override: ['fullscreen', 'standalone']`), so Android launches it without system bars.
  - In the browser: the first tap (or key press) enters full screen through the Fullscreen API with `navigationUI: 'hide'`. If the user leaves full screen with the back gesture, the next tap on the pond re-enters it.
  - A new *Full Screen* on/off switch in the settings popover turns this off (remembered in `localStorage`). It is hidden where the browser has no element Fullscreen API (iPhone Safari).
- **Files:** `src/ui/ImmersiveMode.ts` (new), `src/ui/HudOverlay.ts`, `src/main.ts`, `src/styles/main.css`, `vite.config.ts`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`.
- **Contracts:** `HudOverlay` constructor now takes `(engine, immersive)`. Manifest `display` changed from `standalone` to `fullscreen`. Module map updated in CLAUDE.md/GEMINI.md.
- **Verification:**
  - `npm run build` ✅ (14 precache entries ≈ 607 KiB); manifest contains `display: fullscreen` and `display_override`.
  - Headless Chromium as a Pixel 7 against `vite preview`: a pond tap enters full screen; after exiting, the next tap re-enters; the switch turns it off (and taps then leave it off) and back on; no page errors.
- **Follow-ups:** Check on a real Android device (browser and installed PWA). Already-installed copies pick up the new manifest `display` only when Chrome refreshes the WebAPK, which can take a while or need a reinstall. iOS cannot hide its status bar from a web page.

### 2026-12-20 — Koi really eat: head-up suction feeding  (Claude Code, branch `claude/eager-dijkstra-30s1ue`) → merged in PR #4, `66b28e4`
- **What:** Pellets used to vanish as soon as a koi's snout got within ~0.28 units, even while the koi was still under water. Now a koi actually eats:
  - **Feed:** it slows down under the pellet, rises, and tilts its head up so the open mouth faces out of the water, as in the user's reference photo.
  - **Eat:** suction grabs the pellet once the lips reach the surface. Over 0.42 s the pellet is drawn into the mouth, shrinking and dipping past the lips. Then the koi swallows: gulp ripples, bubbles and sound come from the mouth, and the mouth snaps shut with a couple of chewing pulses.
  - **Dive:** it holds its head up briefly, then dives away.
  - **Crowding fix:** a koi closing in on its own pellet no longer ducks under neighbors, so crowded koi still reach the surface.
  - **Culling fix:** pellets and bubbles no longer get frustum-culled when the pond centre nears a frustum plane (stale empty instanced bounding sphere). This was latent at the default camera.
- **Files:** `src/koi/KoiSystem.ts`, `src/food/PelletSystem.ts`, `src/effects/BubbleSystem.ts`, `src/types/pond.ts`, `src/config/pondConfig.ts`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`.
- **Contracts:** new `eat` koi state. `Pellet` gains `capturedBy` and `swallow`, and `PelletSystem` leaves captured pellets to `KoiSystem`. The spine solver applies `headPitch` × `eatPitch` to the front segments and now keeps each segment's 3D length (a pitched head is foreshortened from above). Config: `gulpDistance` replaced by `captureDistance`, `suckDuration`, `swallowHold`, `eatSnoutY`, `eatPitch`. New "Feeding Contract" section in CLAUDE.md/GEMINI.md.
- **Verification:**
  - `npm run build` ✅.
  - Headless Chromium, stepping the simulation frame by frame: close-ups of the full sequence (approach → head up and mouth open → pellet drawn into the mouth → swallow and bubbles), plus the default 430×932 camera.
  - 60 s stress run with 24 pellets, including `setCount(6)` mid-feed: all pellets eaten, no koi stuck, max 0.73 s in `eat`.
- **Follow-ups:** Feeding is a bit slower than before, because each bite now takes time. Tune `suckDuration` / `swallowHold` if it feels sluggish on device.

### 2026-12-19 — Fine, soft koi scales (no more armour-plate look)  (Claude Code, branch `claude/hopeful-brown-ozm5ou`) → merged in PR #3, `7a3b7af`
- **What:** The scales read like armadillo plates: large cells, thick dark outlines, strong raised domes in the normal map, and perfectly regular rows. Changes:
  - Smaller, roughly round scales (30×17 px lattice ≈ 0.026 world units, ~33 rows), sized from the body's u/v world scale.
  - Faint, soft edge shadows plus a gentle sheen on each scale, varied slightly per scale by a shared deterministic jitter so the color texture and normal map stay aligned.
  - Rows fade in behind the gills instead of starting at a hard line.
  - Much gentler normal-map relief (body bump 0.42 → 0.2).
  - Relief fades further when scales shrink below a pixel on screen (`fwidth`), so koi look like smooth, wet skin at normal pond zoom.
  - Asagi/Goshiki net lines thinned to match.
- **Files:** `src/koi/KoiTextureGenerator.ts`, `src/koi/KoiMaterial.ts`.
- **Contracts:** none.
- **Verification:** `npm run build` ✅; headless Chromium preview close-ups (Sanke, Kohaku, Showa, Platinum, Asagi) and the full app at 430×932 (2× crop).
- **Follow-ups:** none.

### 2026-12-19 — Caudal fin rebuilt upright (correct top-down perspective)  (Claude Code, branch `claude/hopeful-brown-ozm5ou`) → merged in PR #3, `7a3b7af`
- **What:** The tail had been modelled as a flat horizontal fan (like a whale fluke). A koi's tail fin is upright, with an upper and a lower lobe, so from above it should read as a narrow forked streamer, as in the user's references. Rebuilt the caudal fin as an upright fin rolled about the body axis by `KOI_CAUDAL_ROLL` (0.6 rad, twisting ±0.12 rad with each stroke) so the fork shows from above. It keeps the lagging lateral flutter and the independent lobe ripple, and the lobes close slightly on fast rushes. Lobe height 0.03→0.20, fork center at 60% length. The pond-bed shadow under the tail is now a narrow streak.
- **Files:** `src/koi/KoiGeometry.ts`, `src/koi/KoiMaterial.ts`.
- **Contracts:** caudal vertices (`aFinSide = 0.5`) now store the signed vertical lobe height in local `y` (+ upper lobe); the shader applies the roll. New export `KOI_CAUDAL_ROLL`. ARCHITECTURE.md updated.
- **Verification:** `npm run build` ✅; headless Chromium preview close-ups at two tail-stroke phases, plus the full app at 430×932.
- **Follow-ups:** none.

### 2026-12-19 — Reference-faithful koi anatomy: head, eyes, mouth, fins & flowing tail  (Claude Code, branch `claude/hopeful-brown-ozm5ou`) → merged in PR #3, `7a3b7af`
- **What:** Reshaped the koi to match the user's reference images. Slimmer, longer body (about 4.2:1) built from monotone-cubic profiles (no flat spots in the outline), with a rounded protruding mouth that flows into a broad head. New 3D bead eyes that bulge past the head outline so they read from above (painted pupil, gold/silver iris, glossy catchlight). The mouth opens into a dark "O" with pouting lips (`uMouthOpen`), driven by breathing, rhythmic suction near food, and a gape on each gulp. Barbels now sweep forward from the lip corners. Pectoral/pelvic fins are rounded fans with radiating rays. The caudal fin is long (≈35% of length), deeply forked, with flared lobes and a lagging flutter and lobe ripple. All fins fade to sheer, see-through edges with a pale rim. The dorsal crest is now a faint ridge. The peduncle tapers into the tail root.
- **Files:** `src/koi/KoiGeometry.ts`, `src/koi/KoiMaterial.ts`, `src/koi/KoiTextureGenerator.ts`, `src/koi/KoiSystem.ts`.
- **Contracts:** `KOI_UNIT_LENGTH` 1.62 → 1.78; body ends at `aSpine 0.69` (was 0.775). `aFinSide` is now a part tag (`KOI_PART`: body 0, pectoral ±1, pelvic ±0.8, dorsal 0.25, caudal 0.5, mouth 2, eye 3). New `uMouthOpen` uniform. New UV detail strip `v ∈ [0.722, 0.758]`, `u < 0.25` (`KOI_DETAIL_UV`). CLAUDE.md, GEMINI.md, and ARCHITECTURE.md updated.
- **Verification:** `npm run build` ✅. Checked with headless Chromium renders: a close-up preview of several varieties on black, plus the full app at 430×932 idle and while feeding.
- **Follow-ups:** Mouth opening is subtle at normal phone zoom; an optional close-up/inspect mode would show the head detail better. Still not tested on a real mobile GPU.

### 2026-12-19 — Co-development docs set up  (Claude Code, branch `claude/blissful-wright-8ln50c`) → merged in PR #2, `baaf510`
- **What:** Added this shared `docs/PROGRESS.md` log and `GEMINI.md` (mirror of `CLAUDE.md`) so Claude Code and Gemini work from the same instructions and history. Added a "Co-Development Protocol" section to `CLAUDE.md`. Fixed stale facts in `docs/ARCHITECTURE.md` (pond bed depth `-2.25` → `-2.65`; variety count 10 → 11).
- **Files:** `docs/PROGRESS.md`, `GEMINI.md`, `CLAUDE.md`, `docs/ARCHITECTURE.md`.
- **Contracts:** none (docs only).
- **Verification:** `npm run build` ✅.
- **Follow-ups:** none.

### 2026-12-20 — Koi silhouette, fins & reference Nishikigoi varieties  (`a2f6e79`, PR #1)
- **What:** Redesigned koi silhouette (rounded carp snout, broad shoulders), paddle pectorals, visible pelvic fins, dorsal crest, forked caudal tail, barbels, per-fin UV sub-regions; rewrote `KoiTextureGenerator` for reference varieties with crisp *kiwa* edges and *amime* netting.
- **Files:** `src/koi/KoiGeometry.ts`, `KoiMaterial.ts`, `KoiSystem.ts`, `KoiTextureGenerator.ts`, `src/config/pondConfig.ts`, `src/types/pond.ts`.

### 2026-12-19 — Streamlined koi, 3D depth separation, emergence & feeding wakes  (`a107bdb`)
- **What:** 3 depth tiers, per-frame `renderOrder` by spine depth, vertical passing clearance, nose-first rising, wet-meniscus emergence gloss, bow-wave/tail-vortex feeding wakes.

### 2026-12-19 — GitHub Pages deployment  (`e1318b2`)
- **What:** CI workflow that builds and deploys the PWA to GitHub Pages.

### 2026-12-19 — Initial meditative koi pond PWA  (`d60bd8a`)
- **What:** Three.js + TS + Vite PWA: 2-pass renderer, GPU ripple sim, refractive water, Voronoi pond bed, spine-skinned koi, pellets, foliage, bubbles, procedural audio, Zen HUD.
