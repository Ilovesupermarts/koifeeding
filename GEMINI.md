# GEMINI.md — Co-Development Guide

This repository is a meditative **Japanese Koi Feeding PWA**, seen standing over the pond's edge (a 20° tilt from straight down), built with **Three.js + TypeScript + Vite (`vite-plugin-pwa`)**.
It is designed for **mobile-first portrait & landscape play**: calm sunlit crystal jade-teal Japanese garden pond, 6–10 serene Nishikigoi koi, a corner mossy-stone & bamboo *kakehi* fountain with pouring water and splash disturbances, lily pads drifting with wind and current, autumn *ichō* (ginkgo) and *momiji* (Japanese maple) leaves fluttering down from above and drifting on the water, a natural pond floor (silt, gravel, sunken leaves, mossy stones and swaying water plants) where koi graze and hide, a living pond of frogs, terrapins, shoals of small fish, dragonflies, pond skaters and snails, GPU water ripples with photorealistic sunlight glitter & live floor caustics, and a Web Audio soundscape by time of day.

---

## Commands

```bash
npm install        # Install dependencies
npm run dev        # Start local dev server (0.0.0.0 for LAN mobile testing)
npm run typecheck  # Strict TypeScript check (tsc --noEmit)
npm run build      # Typecheck + production bundle + PWA Service Worker (dist/)
npm run preview    # Preview built PWA locally
```

---

## Architecture & Module Map

```text
src/
├── main.ts                      # Entry point: mounts PondEngine + HudOverlay + PondStatusBar + Vite HMR disposal
├── config/pondConfig.ts         # Single source of truth for all tunable constants, WEATHER_OPTIONS, TIME_PRESETS & MoodPreset palettes
├── types/pond.ts                # Shared TS interfaces (MoodPreset, AtmosphereState, WeatherCondition, LiveLocationWeather, EnvironmentSettings, KoiVariety, Pellet, RippleImpulse, FountainDisturbance, PondRock, ShorelineCollider, ForageSpot, ShelterSpot, ForageNibbleEvent, PondBounds)
├── core/PondEngine.ts           # Linear HDR 2-pass + selective bloom renderer (MSAA HDR targets), 60 fps frame cap & adaptive resolution, live weather/time orchestration, the overhead light's shared uniforms, raycasting & resize
├── utils/noiseTexture.ts        # Shared 256x256 RGBA seamless periodic C² quintic noise DataTexture (eliminates mobile GPU GLSL hash cutoff seams)
├── utils/paintedTexture.ts     # `createPaintedTexture(canvas)`: textures from 2D canvas paintings that keep their pixels in memory, so they survive the phone taking the GPU away (Contract 13)
├── utils/wander.ts              # `wander(x, lane)`: smooth random motion without a beat (wind, leaf stir, eddies)
├── utils/lens.ts                # The viewer's eye for everything airborne: `lensBlurAt()`, `lensFadeAt()`, `airborneOrder()` (falling leaves & dragonflies)
├── utils/pondFrustum.ts         # Pure helpers for the tilted view: normalized position <-> visible water trapezoid, half-width at z, view centre & scale at height y
├── utils/overheadLightGlsl.ts   # The overhead light: shared uniforms (`uLampLevel`, `uLampShare`, `uSkyLight`, `uLampColor`, `uLampDeepColor`, `uLampWarmth`, `uNight`, `uShadowDir`), `LAMP_DIRECTION`, `lampColorInto()` & GLSL `lampLight(n)`, `lampLightBelow(n, depth)`, `LAMP_SURFACE`
├── utils/underwaterShadingGlsl.ts # Shared uniforms (`UnderwaterShadingUniforms`) + GLSL for everything on the pond floor (bed, stones, plants): mod256 hash, texFbm, caustics, cloud shadow, `floorDayLight()` water veil
├── weather/
│   ├── WeatherService.ts        # Live geolocation (GPS -> GeoJS/ipwho.is IP -> timezone fallback) + Open-Meteo weather fetcher & localStorage cache
│   ├── PondAtmosphere.ts        # Continuous 24-hour solar/lunar + weather glare, cloud shadow, wind, rain, mist, how dark it is (`darkness`, `skyLight`), overhead-light level & colour (`lampLevel`, `lampWarmth`) & the one shadow direction and strength evaluator + critically damped AtmosphereBlender (smooth time/weather transitions)
│   └── WeatherEffects.ts        # Instanced 3D falling raindrop streaks, impact splash crowns, rain-curtain haze, drifting pond mist & thunderstorm lightning (density, streaks, rings & haze all scale with rain strength)
├── water/
│   ├── RippleSimulation.ts      # ~512² aspect-fitted (square-texel) 9-point isotropic GPU wave solver (64 splash slots w/ 12 reserved interactive, HalfFloat -> UnsignedByte fallback, grid-res derivative texture, wave field kept across resize)
│   ├── WaterSurface.ts          # Scharr-normal GGX refractive/glittering water plane (dynamic time/weather glare, cloud cover, the garden above mirrored in it) + 1024x1024 sky/canopy dome
│   ├── WaterWaves.ts            # The breeze's ripples: 36 waves (+ 16 fine facets) at natural speeds & cat's paws, drawn once per frame into one tilt map that refraction, mirror image & sparkle share
│   └── gardenAboveTexture.ts    # Seamless painting of the crowns over the pond (lit leaves, cover, brightness behind them): what the water mirrors
├── pond/
│   ├── PondBed.ts               # Natural floor shader (silt, sand drifts, algae film, sparse pebbles & gravel, sunken leaves, stone contact shade & shadows, mulm under plants) + caustics, cloud shadows & the overhead light; owns PondRocks & WaterPlants and their shared uniforms
│   ├── PondHabitat.ts           # Floor habitat layout & queries: feature stones, shoreline boulders (+ waterline colliders), cobbles, bank stones, plant beds, koi grazing (`ForageSpot`) & hiding (`ShelterSpot`) spots, `floorHeightAt()`; re-laid on resize
│   ├── OpenWater.ts             # `OpenWater`: the way back to open water round the boulders and the fountain's stones, for koi (grid, rebuilt with the habitat)
│   ├── PondRocks.ts             # Merged water-worn stones: grain, mineral flecks, patchy moss & algae on lit faces, silted feet, caustics & the overhead light; its material is also worn by the fountain's sunken stones
│   ├── ShorelineBoulders.ts     # Dry crowns of the shoreline boulders in the surface pass: granite, dark wet waterline rim, patchy moss, the overhead light (1 draw call); its material is also worn by the fountain's stones
│   ├── stoneShadingGlsl.ts      # `weatheredStone()` GLSL shared by PondRocks & ShorelineBoulders so grain runs on across the waterline
│   ├── WaterPlants.ts           # Eelgrass ribbons & sedge tufts, an arrowhead rosette & hornwort whorls swaying in a slow current, laid over by the undercurrent, parted by koi bodies, tugged by nibbling koi
│   ├── UnderwaterCurrent.ts     # Periodic surge along the floor (scheduling, front, strength & shear at a spot) that sweeps sunken leaves out of view; `uSurge` for the plants
│   └── rockGeometry.ts          # Seeded PRNG + FBM-warped, plane-cut, half-buried stone shapes with crevice occlusion; shoreline boulders rising through the surface
├── fountain/
│   ├── JapaneseFountain.ts      # Top-right corner stout bamboo kakehi fountain, rugged granite stones (merged; `attachStoneMaterials()`), the pour, the patch it churns, sheets, drops & mist thrown up where it strikes, & swaying bank grass and ferns
│   └── fallingWaterGlsl.ts      # Shaders of the fountain's water, sharing one optical model (`WATER_OPTICS_GLSL`): refracts the live `underwaterTarget`, mirrors sky & garden, white only where it holds air
├── koi/
│   ├── KoiGeometry.ts           # Spline-skinned 3D koi mesh (body, gossamer fins, barbels)
│   ├── KoiTextureGenerator.ts   # Crisp 1024x1024 Nishikigoi painter (11 varieties) + aligned scale normal map
│   ├── KoiMaterial.ts           # 12-joint Catmull-Rom world-space spine shader, scale normals, spectral clarity, the overhead light (whites stay white at night, wet sheen, glowing fins, night vibrance)
│   ├── KoiShadows.ts            # Soft floor shadows of all koi: blurred distance to each body line, no outline (1 draw call)
│   └── KoiSystem.ts             # Follow-the-leader 12-joint spine kinematics, burst-and-glide swimming, natural rest/hover pauses (longer & deeper at night), grazing on moss/plants/silt (`forage`), hiding beside stones & in weeds (`shelter`), stone avoidance & floor clamping, fountain reactions, rain depth bias & calm AI
├── food/
│   └── PelletSystem.ts          # Instanced tap/flick/drag koi-esa pellets with 3D ballistics, buoyancy, fountain outflow, wind drift, wave coupling & shadows
├── foliage/
│   ├── PondFoliage.ts           # Mottled lily pads (+ lotus buds) & autumn ginkgo/momiji drifting with current + weather wind; two-stage touchdown ripples, rocking, rain caught by pads & leaves, soaking & going under; owns all other foliage classes
│   ├── lilyPadDrift.ts          # `LilyPadDrift`: free motion of the lily pads (current, gusts, fountain outflow, koi & splash pushes, steering round stones, loose rafts, floating back in upwind)
│   ├── surfaceFlow.ts           # `surfaceFlowAt()`: the pond's surface current, shared by pads and floating leaves
│   ├── leafWetness.ts           # `LeafWetness` (how wet, pool level, drop map) & `WET_LEAF_GLSL`: rain beads on every leaf and pad
│   ├── lilyPadPools.ts          # Rain pools on each lily pad: gather, run to the low side, ring under drops, dry up
│   ├── LeafShadows.ts           # Floor shadows of all loose leaves (falling, floating, sunken) in one draw call
│   ├── OverhangingBranches.ts   # Out-of-focus maple & ginkgo boughs over the left edge: irregular travelling wind that bends boughs & twigs and swings, turns & flutters each leaf on its stem, live leaf shedding & regrowth, dappled floor shade
│   ├── FallingLeaves.ts         # Leaves falling from the branches & from above: random/gust scheduling, lens-blur (depth of field) leaf shader, pond-bed shadow, touchdown hand-over
│   ├── leafFlight.ts            # 3D light-plate flight physics (flutter, glide, stall, spiral, tumble) for one falling leaf
│   ├── SinkingLeaves.ts         # Leaves under water (1 InstancedMesh): wet half of an awash leaf, sinking, resting on the floor, stirred by koi, swept out by the undercurrent
│   ├── sunkenLeafMotion.ts      # Thin-disc physics in water: rocks down, lies flat, is rolled and flipped along by the surge
│   └── leafTexture.ts           # Leaf painters (4 folded maple & 3 pleated ginkgo variants), colour-bled mipmapped leaf textures, pre-blurred (bokeh) canopy leaves & shade clusters, shared underside & canopy-light shading
├── fauna/
│   ├── PondFauna.ts             # Owns the pond's animals: shared `FaunaWorld` (bounds, habitat, pads, koi, weather, light), update order, startles, scene groups
│   ├── faunaWorld.ts            # `FaunaWorld`, `PondFaunaEvents`, `PadHost` & shared helpers (`steerClear()`, `giveWayToKoi()`, `keepOffBoulders()`, `viewInset()`, `layOn()`)
│   ├── faunaShading.ts          # `FAUNA_LIGHT_GLSL`: `dryLight()` above & `sunkenLight()` below the water, on the floor's shared uniforms
│   ├── creatureMesh.ts          # `CreatureBuilder` (loft/ball/fan/grid) & `CreatureSkin`: all animals of a species in one CPU-posed mesh, drawn above and below y = 0
│   ├── perches.ts, StoneSurface.ts # Places to sit on boulders & pads (`Perches`), and the exact height & slope of one stone
│   ├── FaunaShadows.ts          # Floor shadows & contact shadows of all animals (2 draw calls)
│   ├── FishShoals.ts            # Small shoals (himedaka, gudgeon, bitterling): roam, graze, follow grazing koi, hide, pick crumbs, rest at night (1 draw call)
│   ├── Frogs.ts, frogModel.ts   # Pond frogs: sit, leap from pad to pad & stone, plunge, kick-swim, float with the eyes out, climb out, call
│   ├── Terrapins.ts, terrapinModel.ts # Ishigame terrapins: bask on a boulder, slide in, swim & forage, breathe with the head out, haul out
│   ├── ShellReflex.ts           # A terrapin's head: snaps into the shell when jolted, peeks out, stretches out again slowly; enough frights send it into the water
│   ├── Dragonflies.ts           # Dragonflies on dry, light, calm days: wandering courses from the water up to the lens and down again, hover, dart, chase, dip their tail, rest on lotus buds & boulders
│   ├── DragonflyView.ts         # Draws them through the leaves' lens: models into a small off-screen strip (`PondFauna.renderPictures()`), then blurred quads (at most 3 draw calls)
│   ├── WaterStriders.ts         # Pond skaters rowing over the surface with six-dot floor shadows; rain drives them off (1 draw call)
│   └── PondSnails.ts            # Pond snails creeping over the mossy stones (1 draw call)
├── effects/
│   ├── BubbleSystem.ts          # Pooled translucent surface gulp, splash, rain & fountain micro-bubbles (InstancedMesh)
│   └── DebrisPuffSystem.ts      # Pooled silt clouds & algae flecks stirred up by grazing koi (InstancedMesh, underwater pass)
├── audio/
│   ├── PondAudio.ts             # Web Audio soundscape: synthesized (ambient water hush, rain patter, garden wind, distant thunder, pellet plips, koi gulps, frog calls & plops, bell crickets at night) plus three recordings by time of day (bamboo fountain, temple bell, birds)
│   └── samples/                 # The three recordings (MP3) & README with sources, licences and how they were made
├── ui/HudOverlay.ts             # Ultra-minimal Zen HUD (top-left location/weather badge, fade-away hint, stacked waveform sound toggle & settings buttons, live/custom timing & weather & count popover)
├── ui/PondStatusBar.ts          # Time & battery drawn on the water while the installed app hides the system bars; fades the pond's edge into Chrome's black camera strip, and asks Chrome for that strip again after switching apps
└── styles/main.css              # Mobile-first safe-area CSS, touch-action locks, warm smoked-glass HUD & location badge
```

---

## Critical Rendering & Coordinate Contracts

Maintain these invariants when modifying shaders, geometry, or systems:

1. **World Coordinate System**
   - Water surface is strictly at `y = 0`.
   - Pond bed lies around `y = -POND_CONFIG.bedDepth` (`-2.65`).
   - Camera stands at the near (`+Z`) edge at `(0, 10.4, 3.79)` (`cameraHeight`, `z = tan(cameraTiltDeg) · cameraHeight`), looking at `(0, 0, 0)` with a `20°` forward tilt from straight down and `FOV = 42°` (3D relief on stones & bamboo, depth parallax between deep and surface koi). Screen up is world `-Z`, screen right is `+X`.
   - The visible water is a **trapezoid**, wider and further from the centre along the far (top) edge. `PondBounds` (`topZ`, `bottomZ`, `topHalfWidth`, `bottomHalfWidth`, `cameraY`, `cameraZ`, plus centre `halfWidth` and average `halfHeight`) is computed by exact ray-plane intersections on init and resize. Never test or place things with `±halfWidth` / `±halfHeight`: use `src/utils/pondFrustum.ts` (`pondXZFromNorm()` and its inverse `pondNormFromXZ()`, `pondZFromNorm()`, `pondHalfWidthAtZ()`; `pondFrustumCenterZAtY()` & `pondViewScaleAtY()` above or below the water). With `cameraTiltDeg = 0` they reduce to the straight-down rectangle; keep it that way.
   - The water plane and ripple grid stay centred at `(0, 0)`; their span is `2.25 ×` the furthest visible edge per axis. View-dependent shading uses `cameraPosition`, never a hard-coded up vector, and screen UVs are divided by `w` **per fragment** (`w` varies across the tilted plane).

2. **Linear HDR Two-Pass + Selective Bloom Pipeline (`PondEngine.renderFrame`)**
   - **Pass 1 (`underwaterScene` -> linear HDR `underwaterTarget`):** `PondBed.group` (the natural floor, `PondRocks` and `WaterPlants`, all sharing `UnderwaterShadingUniforms`: live `uRippleMap` caustics, drifting cloud shadows & the overhead light), `DebrisPuffSystem.mesh`, `JapaneseFountain.underwaterGroup` (submerged stone footings & pond-bed shadows), `PondFoliage.shadowGroup` (leaf & pad shadows, dappled branch shade, plus the sinking, resting and swept leaves of `SinkingLeaves`), `KoiSystem.group`, `PondFauna.underwaterGroup` (snails, shoals, floor shadows, the wet part of frogs & terrapins). There are no Three.js lights in this scene: every material works out its light in its shader.
   - **Pass 2 (`surfaceScene` -> `EffectComposer`: `RenderPass` -> `UnrealBloomPass` -> `OutputPass`):** `WaterSurface` (refracts `underwaterTarget` with chromatic RGB dispersion, time/weather-responsive GGX specular glare, cloud cover, the garden above and the light between its leaves mirrored in it, and HDR wave-crest glitter using `RippleSimulation.texture` + `WaterWaves.target` + `uEnvReflectMap`), `PelletSystem.shadowMesh`, then `PondFoliage.surfaceGroup` (pads, floating and falling leaves, overhanging branches), `ShorelineBoulders.mesh` (dry boulder crowns, `renderOrder 14`), `JapaneseFountain.surfaceGroup` (mossy stones, bank greenery, bamboo *kakehi*, Linear HDR pouring stream, churned foam & the splash thrown up by it), `PelletSystem.mesh`, `BubbleSystem.mesh`, `WeatherEffects.group` (3D falling raindrops, impact splash crowns, drifting mist veil), `PondFauna.surfaceGroup` (skaters `renderOrder 11.5`, contact shadows, dry frogs & terrapins `15.5`, dragonflies `airborneOrder(y)` like the falling leaves), lit by an `AmbientLight`, the sun's and the overhead light's `DirectionalLight`. `OutputPass` performs single-pass `ACESFilmicToneMapping` + linear-to-sRGB encoding.
   - The fountain's water samples `underwaterTarget` too (`uPond`, set in the constructor and `setUnderwaterTexture()`). That picture holds only what is under water, so water drawn in front of other surface objects must stay partly transparent. `pondThrough(lean, bend)` takes how far the water *leans* from letting light straight through, never a whole normal: the camera is tilted, so level water would show a koi beneath it several pixels off its place. Where that water lies in the surface (the churned patch), bend as strongly as `WaterSurface` (`ripple.refractionStrength`).
   - *Rule:* Anything **under** water (or shadows cast on the pond floor) goes into `underwaterScene`. Anything floating **on top** of water (or falling/drifting in air above `y = 0`) goes into `surfaceScene` (`y > 0`) so water refraction doesn't distort dry floating leaves/pellets/rain. Custom fragment shaders in both passes output linear HDR values (do not manually gamma-encode).

3. **Koi 12-Joint Spine Skinning, Depth Layering & Texture Contract**
   - Each koi mesh sits at world origin `(0, 0, 0)` with `frustumCulled = false`; all vertices are deformed directly into world space along `uniform vec3 uSpinePos[12]` (snout `0` -> tail tip `11`) via Catmull-Rom interpolation in `KoiMaterial.ts`.
   - Because all koi meshes share world origin `(0, 0, 0)`, `KoiSystem.update()` dynamically assigns `koi.mesh.renderOrder = 20 + Math.round((avgY + 3.0) * 100)` every frame so deeper koi always draw before shallower koi, paired with 3D vertical passing separation so koi glide cleanly over/under one another without clipping.
   - `KoiSystem.ts` solves `baseSpine[0..11]` via follow-the-leader distance constraints with anatomically graded vertebral stiffness, angular bend limits, and gradual Y-trailing (nose pitches upward first when rising to feed), then writes `renderSpine[0..11]` (adding perpendicular subcarangiform wave undulation) shared by the koi mesh and its floor shadow (`KoiShadows`).
   - Grazing tips the head down (`headDip` bends the front segments by `POND_CONFIG.koi.forage.grazePitch`, the mirror of `eatPitch`). Every spine joint stays above `PondHabitat.floorHeightAt()` (floor or stone) by `koi.floorClearanceSnout` / `floorClearanceBody`, checked at the joint's final position and corrected at `koi.motion.liftRate`, so a stone rim lifts the body instead of snapping it; koi steer round stones that reach their depth (`rockClearance`, `rockLookAhead`) except the one they graze or hide beside.
   - **Nothing about a koi may jump between frames** (`POND_CONFIG.koi.motion`): climbs, shoves, currents and station-keeping ease in, a koi hanging still turns slowly, and `applyBodyInertia()` limits how fast any drawn joint changes speed. New position corrections must be continuous: slide from where the joint was, never "push to the nearest way out". A grazing koi keeps its heading (over its spot, "toward the spot" has no direction). Limits that differ between calm and hurried koi are blended by `koi.hurry`, never switched. Contact with stones is soft: pass a `cushion` to `slideAlongShoreline()`. A joint bent too far straightens gradually (`bendRecover*`), and the head turns only as far as the neck allows.
   - **A koi must never be lost:** time only moves forward. `stepSimulation()` skips a frame without time (`dt` 0: two frames with one timestamp, or a clock just reset on returning to the app), because a speed is a distance over time and one `0 / 0` spreads from koi to koi, pads and animals until all are gone for good. Never divide by `dt` unguarded. `KoiSystem.reviveIfLost()` is only the safety net: if it warns in the console, find the cause. On a resize every koi keeps its place on the screen (`KoiSystem.resize()`), clear of the re-laid stones.
   - **Koi must never be steered through a stone:** a pull toward the middle of the pond wedges a koi behind a boulder, where it swims on the spot for minutes. Lead it back with `habitat.openWater` (`distanceAt()`, `wayFrom()`), which goes round the stones.
   - Custom vertex attributes required by `KoiMaterial.ts`:
     - `aSpine`: `0.0` (snout) -> `1.0` (caudal tail tip)
     - `aFinMask`: `0.0` (opaque body) -> `1.0` (gossamer translucent fin)
     - `aFinSide` (part tag, `KOI_PART` in `KoiGeometry.ts`): `0.0` body/barbels, `±1.0` pectoral fans, `±0.8` pelvic fans (sign = side), `0.25` dorsal crest, `0.5` caudal fin, `2.0` mouth disc (scaled by `uMouthOpen`), `3.0` eyes
     - `aFinSpan`: `0.0` (fin root) -> `1.0` (outer edge; drives dynamic braking flare & folding via `uFinFold`; caudal stores actual ray length fraction)
   - UV layout shared by `KoiGeometry.ts` & `KoiTextureGenerator.ts` (`flipY = false`):
     - `v ∈ [0.03, 0.72]`: body dorsal/flanks (`u = 0.5` is dorsal spine; seam hidden under belly).
     - `v ∈ [0.722, 0.758]`, `u < 0.25`: eye / mouth-interior / barbel detail patches (`KOI_DETAIL_UV`).
     - `v ∈ [0.76, 0.99]`: fin band (`0.768` root -> `0.982` gossamer edge, alpha fades toward the edge).

4. **Ripple Simulation Compatibility (`RippleSimulation.ts`)**
   - Always probe HalfFloat FBO completeness on startup; when unavailable, `isEncoded === true` switches `RippleSimulation`, `PondBed`, and `WaterSurface` to `[0..1]` biased UnsignedByte encoding (`raw * 2.0 - 1.0`) and falls back HDR render targets to `UnsignedByteType`.
   - Never inject impulses faster than `maxImpulsesPerStep` without batching; `worldToRippleUv` accounts for the `-PI/2` X-rotation of `WaterSurface` (`v = 0.5 - z / waterSpanZ`). Keep `PondEngine`'s analytical `PelletSystem` wave speed synced with `sqrt(0.3 * waveC2)` texels per fixed step (`× RippleSimulation.texelWorldSize`).
   - In HalfFloat mode `WaterSurface` reads height, Scharr slope and curvature from `RippleSimulation.derivativeTexture` (one fetch; `RIPPLE_DERIV` define) — keep its stencils identical to the fallback path in `WATER_FRAGMENT`. Grid precomputes are only exact for whole-texel offsets (`PondBed`'s 1.2-texel caustic stencil stays per pixel). `RippleSimulation.resize()` carries the wave field and live sources over to the new grid at the same world positions.
   - Ripples must stay round in world space on any screen shape: the ripple grid is fitted to the water plane's aspect so texels are square (`RippleSimulation.resize()` on every resize), impulse radii are measured in aspect-corrected units, and shaders read the shared `RippleSimulation.texelSize` as `uRippleTexel` (never `1 / resolution`). Because `v` runs toward world `-Z`, a world-space Z gradient is `+dh/dv`; screen-space refraction offsets must be scaled per axis (`uRefractAspect`).
   - Splashes (pellet landings, koi gulps, fountain stream plunge pulses & droplets, and falling raindrop impacts) go through `addSplash()`: zero-sum chirped sources that radiate natural ring trains (`maxSources = 64`, with `reservedInteractiveSlots = 12` so ambient rain splashes with `{ isAmbient: true }` never starve user/koi/fountain splashes; when the rain pool is full a new raindrop ring is skipped, never by cutting a live source short). Any new splash-type source must inject only displacement *differences* (net zero water) or it leaves a fading glassy mound. Match ripple energy to the object's weight: lightweight items (pellets, raindrops, spray droplets, leaves) use low strength and a short `durationScale` from `pondConfig.ts` (shortening alone makes the first ring sharper). `addDrop()` is for wakes/drags (smooth dimple, no ringed profile).
   - Never animate a shader with `time * rate` when the rate varies: the pattern runs backwards, worse the longer the app is open. Add up the distance on the CPU and wrap it (`JapaneseFountain`'s `uFlow`).
   - Ripples need a visible cause: something touching the water (the pouring bamboo fountain stream & splash droplets, a visible falling raindrop striking `y = 0` (one caught by a pad or leaf makes none: `catchRain()`), a landing pellet, a falling leaf touching down or a soaked one slipping under, the finger in a slow drag, a koi whose snout is within `POND_CONFIG.koi.surfaceWakeDepth` of the surface, or an animal touching it: a frog or terrapin going in or coming up, a skater's stroke, a dragonfly's tail). Never emit surface ripples from submerged koi.

5. **Feeding Contract (`KoiSystem.ts` ↔ `PelletSystem.ts`)**
   - Koi never delete a pellet on proximity. A koi in `feed` slows under its pellet with its head tilting up (`headPitch` bends the front spine segments by `POND_CONFIG.koi.eatPitch`), then grabs it within `captureDistance` once its lips reach the surface: `pellet.capturedBy = koi.id` and the koi enters `eat`.
   - While `capturedBy !== null`, `PelletSystem` does not drift, age, or recycle the pellet; `KoiSystem` moves it into the mouth (`computeMouthPosition`) and raises `pellet.swallow` from 0 to 1 (the pellet shrinks) over `suckDuration`. Only then does it call `consume()` and fire the gulp. Pellets held by a koi that stops eating are released at the start of `KoiSystem.update()`.
   - The pellet (`mesh` & `shadowMesh`), bubble, debris puff, fountain droplet, and weather raindrop/splash-crown `InstancedMesh`es use `frustumCulled = false` (their cached bounding sphere is computed while empty).
   - Food beats everything: a grazing (`forage`), hiding (`shelter`) or resting koi that senses a pellet leaves its spot at once (`leaveHabitatSpot()` frees `ForageSpot`/`ShelterSpot.occupant`).

8. **Pond Floor Habitat (`PondHabitat`, `PondBed`, `PondRocks`, `WaterPlants`)**
   - Layout lives in `POND_CONFIG.habitat` with positions normalized to the visible pond trapezoid (`pondXZFromNorm()`), sizes in world units, optionally for one orientation only (in portrait the feature stones line the sides and `calmFloorPortrait` keeps cobbles out of the middle); `PondHabitat.resize(bounds, fountainState)` re-lays it (after `JapaneseFountain.resize()`, before `PondBed.resize()`) and bumps `version`, which makes renderers rebuild their merged geometry and `KoiSystem` drop spots from the old layout. Stones keep `fountainClearance` from the corner fountain; spots stay inside the koi steering margins and outside the fountain's disturbance.
   - Floor materials share one `UnderwaterShadingUniforms` object owned by `PondBed` (update it once; never copy values per material) and include `UNDERWATER_SHADING_GLSL`; stones and plants are opaque and drawn before the floor (`renderOrder` 3/4 vs 8) so hidden floor pixels are depth-rejected.
   - **Shoreline boulders** (`habitat.shoreline`, kind `'shoreline'`) stand on the floor and rise out of the water. `PondRocks` draws them up to a flat lid at `y = 0`, `ShorelineBoulders` draws the crowns above it; both use `weatheredStone()` and the floor's uniforms. They are obstacles **sideways only**: `rockHeightAt()` / `floorHeightAt()` leave them out (a koi must never be lifted over one), koi joints go through `slideAlongShoreline(from, p, clearance)`, and pellets, floating & falling leaves and lily pads use `getShorelineColliders()`. Resize order: `fountain` → `habitat` → `pondBed` → `shorelineBoulders.syncGeometry()` → `foliage`.
   - A ground plane change must go through `bedUndulation()` (shared by the floor mesh and `PondHabitat.bedHeightAt()`) so koi clamping matches what is drawn; the koi shadow shader (`KoiShadows` `VERTEX`) holds a GLSL copy of it.
   - The undercurrent's build-up behind its front (`UnderwaterCurrent.strengthAt()`) is copied in the plants' vertex shader: change both together. `PondEngine` steps `pondBed.current` before the foliage.
   - Shadows on the floor are offset by the light that holds now (`AtmosphereState.shadowOffset`, Contract 7) **and** laid out along the viewer's line of sight (`KoiShadows.update()`, `FaunaShadows`, branch shade): a straight-down projection hides them under the fish or drops them in mid-pond. Koi and animal shadows share one soft look (User request 2026-12-23, replacing the crisp koi shadows of Phase 4B–4C): dark in the middle, fading out without an outline. Do not draw them as a ribbon along the spine: it folds into dark lines in tight bends. Their colour is linear, so keep it near black. Surface sheen veils the floor: keep calm water nearly mirror-free under a clear high sun (`waterGlare.highSunCalmSheen`).

6. **Mobile-Safe Shader Noise & Seamless UV Wrapping (`src/utils/noiseTexture.ts`)**
   - **Never use procedural `fract(p * vec2(127.1, 311.7))` or `fract(sin(...) * 43758.5453)` hashes in GLSL:** Mobile GPU compilers (Adreno/Mali/ANGLE) inline and FMA-distribute `(i + 1.0) * c`, turning 1-ULP rounding differences into sharp cell-boundary step jumps (axis-aligned and rotated cutoff seams across mist, clouds, water, and pond bed).
   - **Continuous noise / FBM:** Sample the shared `256×256` RGBA periodic C² quintic `DataTexture` (`createSeamlessNoiseTexture()`, bound as `uNoiseTex` with `RepeatWrapping` + `LinearFilter`, owned & disposed by `PondEngine`) instead of GLSL value-noise loops.
   - **Voronoi cell hashes (`underwaterShadingGlsl` for bed/stones/plants, `KoiMaterial`):** Use only bit-exact power-of-2 integer-polynomial `mod256` hashes (`0.00390625 = 2^-8`, intermediates exact integers `<< 2^24`).
   - **Drift offsets & texture tiling:** Wrap `dt`-integrated UV drift offsets (`envDriftOffset`, `cloudDriftOffset`, `uMistOffset1/2`) modulo `1.0`, use strictly integer multipliers on wrapped offsets in GLSL, and never wrap `RepeatWrapping` textures with shader `fract()` (preserves hardware mipmap derivatives).

7. **Overhead Light (`POND_CONFIG.overheadLight`, `src/utils/overheadLightGlsl.ts`)** (User request 2026-12-24; it replaced the wall fixtures of the night koi-show lighting)
   - **One broad, soft light from above, the same everywhere.** What a surface gets depends only on the way it faces and the water above it (`lampLight(n)`, `lampLightBelow(n, depth)`), never on its place in the pond. No spotlights, beams, pools, `PointLight`s, wall fixtures or mirrored lamp spots on the water, and nothing that darkens the edges while it is on (`evenness`).
   - **Its strength follows how dark it is** (User request 2026-12-24): `darkness = 1 − (1 − nightFactor) × daylight` (`daylight` per weather in `WEATHER_MODIFIERS`) drives `lampLevel` without steps: off on a clear day, faint under a grey sky, stronger in rain and storm, full at night. Darker weather or a later hour must never give less of it, and no two kinds of weather may look alike. Never tie it to the clock or to `nightFactor` alone.
   - **Dark days must look dark:** the light must not make up for the daylight that clouds take away. Multiply the daylight part of a shader by `uSkyLight` (weather) and dim it by `uNight` (hour); `uLampLevel` is the light's output and `uLampShare` how far shadows and shade are its own instead of the sun's. Do not use one for another.
   - **One shadow for everything:** `AtmosphereState.shadowDirection`, `shadowOffset` and `shadowStrength` (`uShadowDir` in GLSL) glide from the sun's to the overhead light's. Every shadow on the floor (koi, animals, pads, leaves, boughs, stones, pebbles, fountain, pellets) uses them; never compute an offset from `sunDirection`.
   - **Day and night must look clearly different** (User request 2026-12-24: the colours and mood of Japan's autumn night illuminations). By day the light is neutral white (`color`), with a trace of the night's colours in rain and storm (`dayWarmth`). From sunset it turns into a *momiji* light-up as `lampWarmth` goes to 1: lantern amber above and just under the water (`nightColor`), deep indigo on the floor (`nightDeepColor`, `nightSkyTint`, the evening and night `KEYFRAMES`), leaves glowing red and gold (`leafGlow`), and lit-up maples mirrored in the dark water (`waterMirror`). Never bring neutral light, green water or grey haze back into the night. Anything that belongs to this look is scaled by `uLampWarmth`, so clear days stay as they are.
   - **The light glares on the water as a mirror image** (User requests 2026-12-24, `waterMirror`; they rejected the first version, "white bands jiggling around the surface": photorealism is the goal). The glare is what real water shows: the sky, or the light, shining through the gaps between the trees over the pond. Every pixel follows its mirrored line of sight up to the painted crowns (`gardenAboveTexture.ts`), at the strength water mirrors at that angle (Fresnel). White sky between dark leaves by day, lantern gold behind crimson leaves at night, as strong as `uLampLevel`, none on clear days. Never draw glare from noise bands, streaks or slope thresholds again: if it is not the picture of something, it does not belong on the water.
   - **One water surface:** refraction, mirror image, sparkle and rings all read the same tilt (`WaterWaves` + `RippleSimulation`). Never give one of them waves of its own, and never move waves by sliding a texture. Keep the longest waves off the screen's axes, or the mirror image breaks into boxes, and `calmSlope` low, or it breaks into confetti.
   - The openings are never lamps: irregular, with leaves in front of each and distant trees across it, no round spot.
   - **The koi swim under all of it, with clean skin** (User feedback 2026-12-24, two sides of one rule: "The kois look like swimming on top of the reflections and glare instead of swimming below it", then "The reflections look like scum and dirt on the kois body"). The mirror image runs on over the koi without a break at the fish's outline, but there it **only ever adds light**: never darken, stain or multiply a koi by anything mirrored (by day too), or it looks like dirt. Over a koi it is soft (`koiSoft`: the eye is on the fish, the garden far out of focus), with no hard leaf shapes on the skin, and at night the faint leaf light is raised on pale skin (`koiGlint`). What puts the koi under the water is their own light: no glossy highlight (`koiSheenGain`), never brighter than the lit leaves above the water (`koiGain`), and dimmer, more indigo and more veiled the deeper they swim (`koiDepthAbsorb`, `koiIndigo`, `koiVeilClear`).
   - **`underwaterTarget`'s alpha is the koi's silhouette:** `1` everywhere, wiped to `0` where a koi is (`KoiMaterial`'s alpha blending, fins in proportion). Koi are drawn last in that scene: anything drawn over them must blend normally, and nothing else there may leave alpha below `1`.
   - The uniforms are one shared object owned by `PondEngine` (`...overheadLight` in a material's uniforms): never copy or set them per material. The standard materials above the water get the same light from `PondEngine.surfaceLamp` (`surfaceIntensity`); custom surface shaders multiply by `LAMP_SURFACE` to match it (both include `nightSurfaceGain`).
   - Thin blades that show either side are lit from both (`abs(N.y)` in `WaterPlants`), or half of them turn black at night. The koi take only a trace of the amber (`koiWarmth`): their cooler light sets them apart from the amber things above the water, whites, blues and golds stay clean, and they stay brighter than the floor.

9. **Falling Leaves (`POND_CONFIG.foliage.falling`, `FallingLeaves`, `leafFlight`, `SinkingLeaves`)**
   - A leaf's life: `FallingLeaves` slot (airborne) → `PondFoliage.onLeafLanded()` creates a floating `DriftingLeafItem` → awash (its dry part drawn by the floating material, its wet part by a `SinkingLeaves` slot in the underwater scene, both cut at `y = 0`: the water plane writes no depth) → sinking → resting on the floor → swept out of view by the undercurrent (`habitat.undercurrent`), or removed when it drifts out of view afloat. Leaves arrive forever, so keep both counts bounded (`falling.maxFloating`, `sunken.maxLeaves`); the undercurrent comes sooner when the floor is crowded.
   - **Touchdown ripples start at the leaf's outline**, never under its middle, where they die before they clear it: `contactSplash` at the edge that touches first, then `flopSplash` at `flopPoints` places as the blade slaps down.
   - Sunken leaves move by `SunkenLeafMotion`'s disc physics (drag, shear, eddies), never by scripted flips. Whatever moves them aside (stones, boulders) must ease, not snap.
   - The path comes from `LeafFlight`'s plate aerodynamics, never from scripted sine offsets; only the *air* around the leaf (breeze, swirl, guidance toward the landing spot, fountain avoidance) may be steered.
   - Focus is on the water: the blur disc is `lensAperture` at the camera and shrinks linearly to 0 at `focusDepth`. Projection, blur, near fade and draw order come from `src/utils/lens.ts` with the live `PondBounds`, shared with the dragonflies. A leaf must reach `y = 0` with zero blur, `LEAF_CURL` curl and the same texture, roughness and underside shading (`leafUnderside()`) as the floating material, or the hand-over pops.
   - Falling leaves are drawn on a camera-facing (horizontal) quad with the tilted, curled leaf projected in the fragment shader; each slot has its own material (uniforms), all sharing one program (`customProgramCacheKey`), compiled in the first frame.
   - **Rain on leaves:** floating, falling and canopy leaves and pads all call `wetLeaf()` with the same drop map (`LeafWetness`), so beads survive every hand-over. Guard it with `uWetness > 0.0`: dry weather must cost nothing. Bead light is scaled by the leaf's shade, or a dark canopy turns into white polka dots.
   - A leaf that lands on a pad or another leaf is `settling`: lifted on top and slid off gently (`landingSlideRate`) with no contact impulses until its overlap is gone.

10. **Overhanging Branches (`POND_CONFIG.foliage.branches`, `OverhangingBranches`)**
   - Boughs hang over the **left margin only**, in **two flat layers** that share no spray: five sweeping boughs at `y 3.8–4.4` (gently soft) and two short `foreground` sprigs at `y 6.5–6.9` (creamy), held in the top-left and bottom-left corners by their own `tipReach`. Never let a bough dive from one layer to the other (|root − tip| ≤ 0.35), and scale twig lengths with `pondViewScaleAtY()`, or soft leaves land beside sharp ones. Each spray's twigs keep to its `band` along the bank: neighbours may overlap a little, but `v -0.22..0.14` stays open for the mid-left boulders (in landscape the larger leaf tips reach to about `-0.16` and `0.12`). `spaceLeaves()` shingles leaves over each other along the whole twig (`SHINGLE_ROOM_*`, `BACKING_ROOM`, `WHORL_ROOM`): raising those shares brings back bare twigs, and `canopyShadeMax` must stay low enough that the thick inside is deep red, not black. Leaf edges stay within `portraitReachFrac` (50 %) / `landscapeReachFrac` (24 %) of the visible width in any wind. Rest poses keep `portraitSwayRoom` / `landscapeSwayRoom` free and `easeInward()` limits the *total* inward displacement; never add a sway that bypasses it. Everything is anchored with `pondFrustum` helpers and re-laid by `resize()` without rebuilding GPU buffers.
   - **Sway is wind, not springs:** limbs follow `windAt()` through near-critically damped `follow()` (ratio ≥ 0.85: no rebound), every irregular motion comes from `wander()` (never a bare `sin(time)`, which reads as a beat), and every amplitude is multiplied by the wind felt on the spot, so it grows with `windStrength` and dies away in still air.
   - One depth-of-field curve, `canopyBlurPxAt(y)`, sets the blur of leaves, wood **and** a shed leaf's hand-over: never give one of them its own blur. Canopy leaves cost **two texture fetches per pixel** (a third, the drop map, only while they are wet): the blur is pre-baked at 4 heights (`createBokehLeafTexture()`, one array layer per blur tier and leaf) and the two nearest tiers are mixed with premultiplied alpha. Wood is camera-facing ribbons whose blur is computed exactly in the shader (`woodBlurMatch` of a leaf's blur at that height). No `ctx.filter`, no blur loops, 3 draw calls in total.
   - A shed leaf must not change as it lets go: `tryDetachLeaf()` returns its exact pose, momentum, scale, shade and blur, and `FallingLeaves` draws it in the same frame. Canopy leaves and airborne leaves share `CANOPY_LIGHT_GLSL` (`canopyBacklight()` takes the leaf's own colour, painted position, normal and shade), the curled normal and the standard material's sun sheen; change one side only together with the other. The canopy's light and baked blur ease out in flight and are gone at `canopyGlowFadeY`, so Contract 9's touchdown still holds.
   - The painted leaves in `leafTexture.ts` feed canopy, falling, floating and sinking leaves alike. When a silhouette changes, refit `GINKGO_SHAPE` / `MOMIJI_SHAPE` in `PondFoliage.ts` to it, or floating leaves push each other across a visible gap.
   - `PondFoliage.update()` steps the branches **before** the falling leaves. Draw order: wood `28`, canopy leaves `29`, airborne leaves `21 + y` below `heightMax` (behind the canopy) and `24 + y` above it (in front).
   - `update()` and `tryDetachLeaf()` allocate nothing; the detachment object is reused, so read it at once.

11. **Drifting Lily Pads (`POND_CONFIG.foliage.lilyPadDrift`, `LilyPadDrift`)**
   - Pads are **never tied to a place**: `foliage.lilyPads` is only where they float when the app opens. Speed and direction come from the live weather and the pond itself: `surfaceFlowAt()` (the same water as the floating leaves, with a little of the undercurrent), `OverhangingBranches.windAt()` (the same gusts that shake the boughs), the fountain's outflow, koi near the surface and splashes. Do not give pads a wind or current of their own that leaves and boughs do not feel, except their small private eddies.
   - Everything acts through velocity (`waterGrip`, `cushion`), so a pad never jumps. The one exception is a pad fully out of view: `floatBackIn()` puts it just outside another edge where the drift leads in, clear of stones and pads. A pad's shadow lies further inside the view than the pad, so it fades by `insetOf()` before that happens.
   - Pads stay clear of boulders, the fountain's stones and the falling stream (`plungeRadius`): the flow is bent round them (`steerRound()`), and pads pressed into a pocket are led out by an eddy (`leavePocket()`) together with the pads lying against them. After changing speeds or boulders, simulate several minutes with wind from all sides: no pad should hang in one spot for minutes.
   - A resize keeps each pad at its place on the screen (normalized to the pond trapezoid) and moves it only where it would overlap something.
   - A pad's yaw turns freely: read `pad.yaw`, never `mesh.rotation.y`; tilt it with `floatPose()` (world axes).

12. **Pond Animals (`POND_CONFIG.fauna`, `src/fauna/`)**
   - Every animal reads the pond only through `FaunaWorld` and acts on it only through `PondFaunaEvents` and `PadHost` (pads dip and rock under a frog). `PondFauna.update()` runs after koi and foliage have moved; koi see swimming terrapins through `KoiSystem.companions`, fish and frogs see koi through the plants' `koiSphereSlots`.
   - **Crossing the waterline:** frogs and terrapins are drawn by `CreatureSkin` in both scenes from one geometry and cut at `y = 0`. Keep their colour equal just above and just below it: change `dryLight()` and `sunkenLight()` together.
   - Perches come from `Perches`, rebuilt when `habitat.version` changes; one animal per pad or boulder (`sitter`, `padSitters`). Free a place on every way out of it. Nobody sits under the left boughs or behind the HUD's location badge.
   - The same motion rule as for koi: positions change through velocity, animals coming off a boulder are eased clear with `keepOffBoulders()` (never call `slideAlongShoreline()` with full clearance from inside an outline). The only sharp changes are real ones: a frog's take-off, a skater's stroke, a fleeing fish, a terrapin's head snapping in.
   - **Jolts:** anything sudden near a terrapin goes through `Terrapins.jolt()` (your finger via `PondFauna.onHand()`, splashes, dives, gulps, leaves touching down) and `ShellReflex` alone moves `pose.drawn` / `pose.fold`; the states only say how far in the head rests. Its neck comes out from *below* the shell's rim: keep it there, or the head cannot slide in without cutting through the shell.
   - Weather and hour decide who is out: dragonflies need sun, little wind and no rain; terrapins bask only in sun; frogs are livelier in the evening and in rain; shoals and terrapins rest at night; skaters leave in rain; bell crickets sing on dry nights. The season is autumn: no fireflies.
   - **Dragonflies never fly straight:** `Dragonflies.steer()` turns a wandering course (`wander()`, sudden veers) and plans a height (`low`, `mid`, `near` the lens); only perches and tail dips pull towards a point. Speeds shrink with the view (`nearPace()`) and climbs follow the line of sight, so nothing whizzes past the lens or slides out of view. They cross the boughs' heights only right of them (`canopyEdge()`), and one at a time comes to the lens. Their blur is the leaves' curve times `lensShare`.
   - Numbers stay small (`count` per species is [portrait, landscape]) and koi stay the main thing: under water they get less of the overhead light (`lampGain 0.4`) than the koi (`koiGain 0.62`). The whole system may cost at most 12 draw calls, allocates nothing per frame, and hides passes with nothing in them (first frame excepted, so shaders compile at start-up).

13. **Losing the GPU (`PondEngine.onContextRestored()`, `src/utils/paintedTexture.ts`)**
   - While the app is in the background the phone may end the browser's GPU process. On return the browser restores WebGL and Three.js uploads everything again from memory, but **2D canvases come back blank**. Never give a canvas to the GPU (`THREE.CanvasTexture`): paint it, then call `createPaintedTexture(canvas)`, which copies the pixels into memory and frees the canvas.
   - Anything that exists only on the GPU (a render target filled once, not every frame) must be filled again in `onContextRestored()`, as the ripple grid is.
   - Test it with a real crash: the DevTools command `Browser.crashGpuProcess` in Chromium with `--enable-gpu-rasterization`. `WEBGL_lose_context` leaves the canvases intact and hides the problem.

---

## Mobile Performance Guidelines

- Keep `renderer.setPixelRatio` capped at `POND_CONFIG.maxPixelRatio` (`2.0`). Only `PondEngine`'s adaptive resolution lowers it (`POND_CONFIG.performance`: one `0.25` step at a time after sustained slow frames, floor `0.75 × maxPixelRatio`, undone if it doesn't help); rendering is capped at `performance.maxFrameRate` (`60`) fps on high-refresh screens, so all motion must stay `dt`-based.
- The canvas has `antialias: false` (only a full-screen quad reaches it); anti-aliasing comes from multisampled offscreen HDR targets (`performance.msaaSamples` below `msaaMaxPixelRatio`). New offscreen passes should follow the same rule.
- Never re-apply a settled atmosphere every frame: gate on `AtmosphereBlender.changed` (or mark `atmosphereDirty`).
- Simulation callbacks passed into `update()` calls are created once as class fields, never as per-frame closures.
- Reuse shared geometries and `InstancedMesh` for stones, pellets, and bubbles—avoid per-frame allocations in `update()` loops.
- Dispose every `BufferGeometry`, `Material`, `Texture`, and `WebGLRenderTarget` inside each subsystem's `dispose()` method (HMR relies on clean teardown).
- Any new audio cue must stay inside `PondAudio.ts` and never load blocking network assets so offline PWA support stays intact.
- Recordings are allowed (User decision, 2026-12-23): MP3 in `src/audio/samples` with a line in its README, imported in `PondAudio.ts`, fetched after the first tap (`fetchRecordings()`), precached by the service worker (`mp3` in `vite.config.ts`). The pond must sound complete without them.
- **Every sound belongs to its time of day** (User rule): give it hours in `POND_CONFIG.sound` as `AtmosphereState.solarHour` (6 = sunrise, 18 = sunset where the user is), never clock hours, and read the *target* atmosphere, not the blended one, which sweeps through other hours on a time change. When its time or weather ends it fades out. Occasional sounds never play over each other (`updateGarden()`).

---

## Conventions

- TypeScript strict mode (`noUnusedLocals`, `noUnusedParameters`) must pass via `npm run typecheck`.
- **System bars:** never call the Fullscreen API (`requestFullscreen`): the browser then shows its own "to exit full screen…" notice, which a page cannot suppress. Keep the manifest at `display: 'fullscreen'` (the only setting that hides Android's navigation bar; `'standalone'` brings it back). Position top-edge UI with `var(--safe-top)`, never `env(safe-area-inset-top)` directly, so it clears the pond-drawn clock. Keep `viewport-fit=cover` in `index.html`: `PondStatusBar` briefly switches it to `auto` and back to win back the camera strip, and always leaves it at `cover`. The app is shared by link: never rely on users changing browser flags or phone settings.
- Centralize magic numbers and visual tuning palettes in `src/config/pondConfig.ts`.
- See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for detailed subsystem behavior, AI state transitions, and shader uniform tables.

---

## Co-Development Protocol (Claude Code + Gemini)

This app is co-developed by **Claude Code** (reads `CLAUDE.md`) and **Gemini** (reads `GEMINI.md`). Both agents must stay in sync:

1. **Start of session:** read this file, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md` (its "Current State" and the newest Log entries are the latest development), [docs/DIRECTOR_CHANNEL.md](./docs/DIRECTOR_CHANNEL.md) on the active branch it names (progress reports and decisions waiting for an answer), and [docs/OPTION2_ROADMAP.md](./docs/OPTION2_ROADMAP.md) (the finished Option 2 specs: Gemini directs, Claude Code implements one phase at a time; the table at its top lists what later User requests replaced, so do not restore it from there); run `git status`, `git log -n 10 --oneline`, `git show --stat HEAD`, and `git fetch` to pick up the other agent's work.
2. **Every change updates every affected doc, in the same commit as the code** — the other agent only knows what the docs say:
   - [docs/PROGRESS.md](./docs/PROGRESS.md): a dated entry at the top of the Log (agent, branch, what, files, contract changes, verification, follow-ups) and a refreshed "Current State" snapshot (lasting follow-ups go under "Known gaps").
   - `docs/ARCHITECTURE.md`: any change to a module's behavior, API, constructor, shader uniforms, config values or AI states.
   - `CLAUDE.md` **and** `GEMINI.md`: any change to the module map, contracts, commands, conventions or this protocol — the same edit in both (they must stay content-identical apart from their title line).
   - `README.md`: any user-visible feature change.
   - Quote numbers from `src/config/pondConfig.ts`, not from memory, and remove statements the change makes stale.
3. **When a PR merges:** tag its Log entries `→ merged in PR #<n>, <sha>` and keep "Current State" in step with `main` (which PRs it includes).
4. Run `npm run build` before committing and record the result in the progress entry.
5. **Decisions go through [docs/DIRECTOR_CHANNEL.md](./docs/DIRECTOR_CHANNEL.md):** Claude Code posts reports and numbered decisions there, Gemini answers on each **Director decision** line and commits. `_pending_` means not approved. The User can overrule any answer.
