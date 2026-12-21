# Architecture & Implementation Reference

This document summarizes how each subsystem works, its public API, and the shader uniforms connecting the rendering passes.

---

## 1. Frame Lifecycle (`src/core/PondEngine.ts`)

Each `requestAnimationFrame` executes two phases:

1. **`stepSimulation(dt)`**
   - Periodically refreshes real local time every 15 s when `timeMode === 'live'`. `refreshAtmosphere()` only rebuilds the **target** `AtmosphereInputs` (`buildAtmosphereInputs()`) + target `AtmosphereState` (what the HUD shows instantly) and cancels pending thunder when leaving a storm. Each frame, `atmosphereBlender.step(dt, targetAtmosphereInputs, timeTransitionMode)` (`AtmosphereBlender`) glides the *inputs* (hour along the 24h clock, weather modifier scalars, rain/mist/thunder, wind) with critically damped springs and re-evaluates the full atmosphere, which is then applied with `lerpFactor = 1` to `PondBed`, `KoiSystem`, `WaterSurface`, `JapaneseFountain`, `PondFoliage`, `PelletSystem`, `WeatherEffects`, and Three.js lights (including 3 warm submerged + 3 warm upward-bounce evening/night `PointLight`s), background, exposure and bloom. Audio weather levels (`PondAudio.setWeather`) are re-synced at most every `0.1 s` and the `theme-color` meta every `0.2 s`, only when they change.
   - Steps `WeatherEffects.update()`: advances 3D falling raindrop streaks (`maxRaindrops = 220`), impact splash crowns (`maxSplashCrowns = 72`), drifting pond mist, and thunderstorm double-flicker sheet lightning (`lightningFlash`). Each raindrop impact on `y = 0` fires a strength-scaled zero-sum ambient splash (`RippleSimulation.addSplash` with `{ isAmbient: true, durationScale: 0.56 }`), plus heavy-rain surface wave rocking (`PelletSystem.addSurfaceWave`), occasional micro-bubbles, and gentle foliage tremors; storm flashes trigger delayed rolling thunder (`PondAudio.playThunder`).
   - Steps `JapaneseFountain.update()`: animates the parabolic pouring water stream, aerated plunge foam crown, and 40 ballistic 3D splash droplets; emits organic net-zero splash pulses (`RippleSimulation.addSplash` + `PelletSystem.addSurfaceWave`) and aerated micro-bubbles (`BubbleSystem.spawnFountainBubble`), exposing a zero-allocation `FountainDisturbance` snapshot.
   - Steps `PelletSystem.update()`: integrates 3D ballistic arcs (gravity, air drag, tumbling, lily-pad & fountain-stone ricochets; shallow skips are off by default, `pellets.skipChance = 0`), damped buoyancy springs, capillary & expanding surface-wave coupling, weather wind drift, fountain outflow current & plunge turbulence, koi wake swirl, and pairwise pellet collisions/meniscus clustering. On water impact or skip, injects impact-scaled ripples into `RippleSimulation`, registers expanding surface wave rings, spawns occasional splash micro-bubbles, nudges nearby foliage, and plays impact-scaled `PondAudio.playPelletSplash()`.
   - Steps `KoiSystem.update()`: updates koi AI, steering, corner fountain stone avoidance, depth-attenuated outflow buffeting, shallow plunge startle/ducking & bold-koi oxygenated-edge curiosity, weather rain/storm depth bias (`koiDepthBias`), depth glide, spine phase, pond-bed shadows, surface wakes, and pellet consumption (`BubbleSystem.spawnGulpBurst()` + `PelletSystem.addSurfaceWave()` + `PondAudio.playKoiGulp()`).
   - Steps `PondFoliage.update()`, `BubbleSystem.update()`, `PondBed.update()`, and fixed-timestep `RippleSimulation.update()`.
2. **`renderFrame()`**
   - **Pass 1:** Renders `underwaterScene` into linear HDR `underwaterTarget` (`HalfFloatType` when supported, else `UnsignedByteType`) — `PondBed` (with 3 submerged evening/night pond uplights & cloud shadows), `JapaneseFountain.underwaterGroup`, `PondFoliage.shadowGroup`, `KoiSystem.group`.
   - **Pass 2:** Renders `surfaceScene` through `EffectComposer` (`RenderPass` → selective HDR `UnrealBloomPass` → `OutputPass` with `ACESFilmicToneMapping` + sRGB output). `WaterSurface` refracts `underwaterTarget.texture` with chromatic RGB dispersion, time/weather glare, wind chop, and evening/night underwater lamp up-glow driven by `RippleSimulation.texture`, followed by `PelletSystem.shadowMesh`, `PondFoliage.surfaceGroup`, `JapaneseFountain.surfaceGroup`, `PelletSystem.mesh`, `BubbleSystem.mesh`, and `WeatherEffects.group`.

Pointer gestures (`PondEngine`):
- **Tap** (`< 20 px` travel): tosses a 3–6 pellet cluster in a short natural airborne arc onto the tap spot; landing pellets generate the ripples.
- **Flick** (`>= 20 px` travel released before slow-drag mode): calls `flickFeed(...)` to launch 4–8 pellets further across the pond in the flick direction, scaling throw distance, arc height, and scatter fan with flick length (plus a slight release-speed bonus).
- **Slow drag** (held `>= 580 ms` while moving slowly `< 240 px/s` after `>= 18 px`): trails gentle finger wakes and drops single pellets along the path.

Mobile battery protections:
- Pixel ratio capped at `POND_CONFIG.maxPixelRatio` (`2.0`).
- Simulation pauses automatically when `document.hidden === true`.

---

## 2. Subsystem API Reference

### `WeatherService`, `PondAtmosphere` & `WeatherEffects` (`src/weather/`)
- **`WeatherService` (`src/weather/WeatherService.ts`):** Resolves live user location & weather with zero API keys and graceful offline fallback:
  1. Browser Geolocation (`navigator.geolocation`) + BigDataCloud reverse geocoding;
  2. IP-geolocation fallback (`get.geojs.io` → `ipwho.is`);
  3. Offline IANA timezone city fallback (`Intl.DateTimeFormat().resolvedOptions().timeZone` → e.g. `Singapore` or `Garden Pond`).
  Fetches live weather (`temperature_2m`, `weather_code`, `cloud_cover`, `wind_speed_10m`, `wind_direction_10m`, `precipitation`, `sunrise`, `sunset`) from **Open-Meteo**, caches for 45 min in `localStorage['koi-pond:weather-cache-v1']`, and refreshes every `15 min` (`POND_CONFIG.weather.refreshIntervalMs`). Maps WMO codes into 9 pond weather conditions (`clear`, `partlyCloudy`, `overcast`, `mist`, `windy`, `drizzle`, `rain`, `heavyRain`, `thunderstorm`); snow codes (71–77, 85–86) are excluded and mapped softly to `mist`.
- **`PondAtmosphere` (`src/weather/PondAtmosphere.ts`):** `evaluateAtmosphere(inputs)` continuously interpolates 24-hour solar/lunar lighting keyframes warped to local `sunriseHour`/`sunsetHour`, combining time-of-day sun/moon arc with weather modifiers to output `AtmosphereState` (extending `MoodPreset`) with `directLightStrength`, `glareRoughness`, `cloudCover`, `cloudShadowStrength`, `rainStrength`, `mistStrength`, `windStrength`, `windDirX/Z`, `thunderStrength`, `underwaterLightIntensity`, `underwaterLightColor`, `bloomStrength`, and `koiDepthBias`.
  - Internally `buildWeatherTarget()` + zero-allocation `evaluateInto()`; `evaluateAtmosphere()` is a thin allocating wrapper. The sun/moon `sunDirection`/`sunElevation` are crossfaded with `dayWeight = smoothstep(-0.14, 0.05, p) · (1 − smoothstep(0.95, 1.14, p))` (no hard solar↔lunar switch) and `underwaterLightColor` lerps `0xffb357 → 0xffc67c` via `smoothstep(0.42, 0.92, nightFactor)` (no hard lamp colour switch), so every output is continuous in time and weather.
  - **`AtmosphereBlender`** (`new AtmosphereBlender(initialInputs)`, `current`, `step(dt, targetInputs, timeMode: TimeTransitionMode)`): smooth time/weather transitions. Uses analytical critically damped springs — the hour travels the **shortest arc** around the 24h clock (`Midday → Night` passes through sunset/dusk; an exact 12 h flip goes forward), wind direction blends as an angle, sunrise/sunset hours are damped, and all weather modifier scalars (`cloudCover`, `cloudShadow`, `directMult`, `glitterMult`, `causticMult`, `reflectionMult`, `glareRoughness`, `exposureMult`, `skyDesat`, `skyTint`, `skyTintWeight`, `waterDarken`, `windStrength`, `koiDepthBias`) are blended rather than switched. Smoothing times come from `POND_CONFIG.weather.transition`: `timePresetSmoothSec = 0.72` (`'preset'` jumps, live sync, weather service updates), `timeScrubSmoothSec = 0.14` (`'scrub'` slider dragging stays responsive), `weatherSmoothSec = 0.68`, `precipSmoothSec = 0.82` (rain/mist/thunder), `audioTimeConstantSec = 0.65`.
- **`WeatherEffects` (`src/weather/WeatherEffects.ts`):** Pass 2 surface effects (`frustumCulled = false` on all instanced meshes), constructor `new WeatherEffects(waterSpanX, waterSpanZ, atmosphere, underwaterLightPositions, noiseTexture)`:
  - `rainMesh` (`InstancedMesh`, capacity `220`): tapered 3D falling raindrop streaks oriented along gravity + wind slant, catching sky/sun/lightning gleam and warm upward glow from the evening underwater lamps as they near `y = 0`.
  - `crownMesh` (`InstancedMesh`, capacity `72`): fleeting beaded liquid splash crowns right at each drop's water impact `(x, 0.015, z)`.
  - `mistMesh`: soft domain-warped drifting mist plane at `y = 0.28` (`renderOrder = 19`), sampling the shared `256×256` seamless periodic C² quintic noise texture (`uNoiseTex` from `src/utils/noiseTexture.ts`, hardware `RepeatWrapping` + `LinearFilter`, zero procedural GLSL hash/floor/fract) with modulo-1 wrapped `uMistOffset1/2` (integer `-1.0` multipliers) so mobile GPUs never exhibit cell-boundary cutoff seams. Softly illuminated from below by the underwater pond lamps at evening/night. Visible (and fragments kept) from `mistStrength > 0.002`, so mist fades in/out without a pop.
  - Rain spawn rate is continuous in strength — `dropsPerSecond = rainStrength^1.25 · 43` once `rainStrength > 0.004` — so rain thickens gradually as the blender ramps it (no onset jump).
  - Thunderstorm double-flicker sheet lightning (`lightningIntervalMin..Max = 8.5..18.0 s`) emitting `onThunder(intensity, delaySeconds)` for `PondAudio`. On storm entry the first flash is scheduled `2.2–4.6 s` later (no instant flash on switching), and leaving the storm cancels pending thunder (`PondAudio.cancelPendingThunder()`).

### Shared Seamless Noise Texture (`src/utils/noiseTexture.ts`)
- `createSeamlessNoiseTexture()` builds a single shared `256×256` RGBA `DataTexture` (`RepeatWrapping`, `LinearFilter`, `generateMipmaps = false`, `NoColorSpace`) owned and disposed by `PondEngine` and shared as `uNoiseTex` across `WeatherEffects`, `WaterSurface`, `PondBed`, and `JapaneseFountain`.
- Each channel holds an independent strictly periodic C² quintic value-noise field (`R: 8×8`, `G: 16×16`, `B: 32×32`, `A: 12×12`), eliminating mobile GPU GLSL `hash21` FMA/reassociation cell-boundary discontinuities while reducing fragment ALU cost.

### `RippleSimulation` (`src/water/RippleSimulation.ts`)
GPU 2D wave-equation solver using a **9-point 4th-order isotropic Laplacian** (`lap = 0.20*(L+R+U+D) + 0.05*(TL+TR+BL+BR) - current`, `next = (2*current - previous + waveC2*lap) * damping`) across two ping-pong render targets for circular concentric wave fronts.
- **Aspect-fitted grid:** the grid holds about `resolution²` (`512²`) texels shaped to the water plane's aspect (`gridX = round(512·√(spanX/spanZ))`, `gridY = round(512/√(spanX/spanZ))`, each clamped to `[64, maxGridSize = 1024]`), so each texel is square in world space.
- Constructor: `new RippleSimulation(renderer, waterSpanX, waterSpanZ)`; `resize(renderer, waterSpanX, waterSpanZ)` re-fits the grid (reallocates & clears only when its texel dimensions change).
- `texelSize` — UV size of one texel (`1/gridX, 1/gridY`). The same `Vector2` instance is updated in place and shared as `uRippleTexel` by `WaterSurface` and `PondBed`. `texelWorldSize` — world size of one texel (used for the analytical pellet wave speed).
- `addSplash(u, v, size, strength, options?)` — Starts a **splash source** (pellet landings, koi gulps/tail flicks, fountain stream plunge pulses & droplets, and falling raindrop impacts): a small Gaussian piston (`sourceRadiusTexels = 2.6`) pulsing with a zero-sum chirped waveform. Supports `maxSources = 36` with `reservedInteractiveSlots = 12` so ambient rain splashes (`{ isAmbient: true, durationScale: 0.56 }`) never starve pellet/koi/fountain splashes.
- `addDrop(u, v, radius, strength)` — Enqueues a single-step **smooth dimple** (`env²`, `env = 0.5 + 0.5·cos(πd/r)`) in water UV coordinates `[0..1]` for wakes and finger drags. Up to `28` impulses are injected per `1/60 s` fixed step.
- `update(renderer, deltaSeconds)` — Advances up to 3 fixed steps per frame.
- `clear(renderer)` — Resets both ping-pong buffers to calm water.
- `isEncoded` — `true` if the WebGL context fell back from `HalfFloatType` to biased `UnsignedByteType`.

### `WaterSurface` (`src/water/WaterSurface.ts`)
Full-pond linear HDR water plane at `y = 0` (`overscan = 2.15×` half-bounds to eliminate refraction edge bleed).
- Constructor: `new WaterSurface(width, height, underwaterTexture, rippleTexture, rippleTexel, rippleEncoded, mood, underwaterLightPositions, noiseTexture, sharedCloudOffset?, sharedEnvOffset?, sharedWaveAdvect?)`.
- Ripple normals: Scharr gradient gives the world-space tilt `(-dh/dx, -dh/dz)`; since ripple `v` grows toward world `-Z`, the `+v` ("up") samples come first in the Z gradient.
- **Seamless sky/cloud dome & continuous drift:** `uEnvReflectMap` (`1024×1024`) stamps every radial-gradient cloud puff and dappled canopy cluster across all `3×3` periodic toroidal offsets with zero `ctx.filter` edge clamping, and is sampled directly with hardware `RepeatWrapping` (never `fract()` in GLSL, preserving mipmap derivatives). Perimeter garden canopy framing and drifting cloud shadows sample the shared seamless `uNoiseTex` (with modulo-1 wrapped `uCloudOffset` and integer `-1/-2` multipliers) rather than procedural GLSL `hash21`. All wind/cloud/wave advection uses CPU `dt`-integrated offsets (`uEnvOffset`, `uCloudOffset`, `uWaveAdvect`, `uWavePhase`) so changing weather never jumps or sweeps seams across the water.
- **Time- & weather-responsive glare:** `uSunDir` follows the solar/lunar arc; `uGlareRoughness` shifts from tight sparkling sun glints (`~0.048`) on clear days to broad diffused sky glare (`~0.145–0.18`) under overcast/mist/rain; `uDirectLightStrength` & `uCloudCover` modulate specular ribbons and diamond glitter; `uCloudShadowStrength` drives drifting overhead cloud patches; `uWindStrength`/`uWindDir` scale and steer Gerstner swells and capillary chop; `uLightningFlash` illuminates storm crests.
- **Evening & night underwater up-glow:** Samples `uUnderwaterLightPos[3]` (`uUnderwaterLightIntensity`, `uUnderwaterLightColor`) to project localized warm golden-jade light pools up through the meniscus and backlight passing ripples.
- Key uniforms: `uUnderwaterMap`, `uRippleMap`, `uEnvReflectMap`, `uNoiseTex`, `uRippleTexel`, `uRippleEncoded`, `uRippleNormalStrength`, `uRingGlare`, `uRefractionStrength`, `uRefractAspect`, `uDispersionBase`, `uDispersionRipple`, `uReflectionStrength`, `uGlitterStrength`, `uDirectLightStrength`, `uGlareRoughness`, `uCloudCover`, `uCloudShadowStrength`, `uWindStrength`, `uWindDir`, `uEnvOffset`, `uCloudOffset`, `uWaveAdvect`, `uWavePhase`, `uLightningFlash`, `uUnderwaterLightIntensity`, `uUnderwaterLightColor`, `uUnderwaterLightPos[3]`, `uSkyReflectColor`, `uCanopyReflectColor`, `uWaterShallowColor`, `uWaterDeepColor`, `uSunColor`, `uSunDir`.

### `PondBed` (`src/pond/PondBed.ts`)
Sculpted sun-dappled Japanese spring riverbed at `y = -POND_CONFIG.bedDepth` (`-2.65`) rendered via a multi-scale mineral river-stone & sand shader with dappled chromatic Voronoi caustics (using a bit-exact power-of-2 integer-polynomial `mod256` `hash22`, zero `sin`/`fract` precision drift), `uNoiseTex` sand/moss/dapple & synced cloud shadows (`uCloudOffset`), **live GPU ripple-projected caustics** (re-evaluating wave curvature from `uRippleMap` with the solver's isotropic 9-point weights), thunderstorm flash sheen, and **3 localized evening/night submerged pond uplights** (`POND_CONFIG.weather.underwaterLightAnchors`). `16` sculpted mood-harmonized boulders line the submerged perimeter.
- Key uniforms: `uNoiseTex`, `uRippleMap`, `uRippleTexel` (shared with `RippleSimulation`), `uRippleEncoded`, `uWaterSpan`, `uCausticStrength`, `uCausticFocus`, `uCausticGain`, `uCausticDim`, `uCausticSunShift`, `uCloudShadowStrength`, `uCloudOffset`, `uLightningFlash`, `uUnderwaterLightIntensity`, `uUnderwaterLightColor`, `uUnderwaterLightPos[3]`, `uSunDir`, `uSunColor`, `uDeepColor`, `uShallowColor`, `uHalfSize`, `uTime`.
- Constructor: `new PondBed(halfWidth, halfHeight, waterSpanX, waterSpanZ, rippleTexture, rippleTexel, rippleEncoded, mood, underwaterLightPositions, noiseTexture, sharedCloudOffset?)`.
- `update(elapsedTime, rippleTexture, lightningFlash?)` & `resize(halfWidth, halfHeight, waterSpanX, waterSpanZ)` (automatically rebuilds `floorMesh` geometry if rotation/resize grows beyond the current floor span).

### `JapaneseFountain` (`src/fountain/JapaneseFountain.ts`)
Traditional Japanese garden bamboo spout (*kakehi*) nestled in water-worn mossy river stones in the **top-right corner (`+X, -Z`)**, clear of the top-left location badge, bottom-right HUD, and primary mobile touch area.
- Constructor: `new JapaneseFountain(bounds, mood, noiseTexture)`.
- **Rendering split:**
  - `underwaterGroup` (Pass 1): submerged mood-tinted stone footings (`renderOrder = 5`) and sun-offset pond-bed shadows (`renderOrder = 1`).
  - `surfaceGroup` (Pass 2): 5 water-worn indexed river boulders + velvet *koke* moss cushions, vertical bamboo standpipe (*tsuka*), *shuro-nawa* dark palm-fiber cross-lashing, beveled *kakehi* bamboo spout (`renderOrder = 14`), animated aerated plunge foam crown (`renderOrder = 15`), gravity-driven parabolic translucent crystal water stream (`renderOrder = 16`), and `40` pooled 3D ballistic splash droplets (`InstancedMesh`, `renderOrder = 17`, `frustumCulled = false`).
- **Linear HDR shaders:** Stream and foam crown sample shared `uNoiseTex` (seamlessly wrapped around `angle / 2π` for foam) and accept `uUnderwaterLightIntensity`, `uUnderwaterLightColor`, and `uLightningFlash` in addition to sun/sky/glitter uniforms so the top-right underwater lamp visibly back-illuminates the plunging water and aeration foam at evening and night.
- **Public API:** `getState()`, `resize(bounds)`, `update(dt, elapsedTime, callbacks)`, `applyMood(mood, lerpFactor)`, `setLightningFlash(flash)`, `dispose()`.

### `KoiGeometry`, `KoiTextureGenerator`, `KoiMaterial` (`src/koi/`)
- `createKoiGeometry()` — Shared Nishikigoi spline-skinning `BufferGeometry` (`KOI_UNIT_LENGTH = 1.78`, body spans `aSpine 0..0.69`), protruding bead eyes, opening mouth disc, forward-sweeping barbels, radiating-ray fan pectoral & pelvic fins, upright rolled forked caudal fin (`KOI_CAUDAL_ROLL`), and faint dorsal crest.
- `createKoiShadowGeometry()` — Matching `aSpine`-driven curved shadow ribbon.
- `generateKoiTexture(variety, seed)` & `createKoiScaleNormalMap()` — Deterministic `1024×1024` `CanvasTexture` generator supporting all 11 Nishikigoi varieties + aligned micro-scale & fin-ray normal map.
- `createKoiMaterial(..., underwaterLightPositions)` & `createKoiShadowMaterial(...)` — Custom `ShaderMaterial`s evaluating world-space Catmull-Rom splines across `uniform vec3 uSpinePos[12]`. Fragment shader uses a bit-exact power-of-2 integer-polynomial `mod256` `hash22` for underwater dorsal caustics, localized warm evening/night underwater lamp illumination (`uUnderwaterLightPos[3]`, `uUnderwaterLightIntensity`, `uUnderwaterLightColor`) illuminating koi flanks and translucent gossamer fins from below, plus `uLightningFlash`.

### `KoiSystem` (`src/koi/KoiSystem.ts`)
Pre-allocates 10 koi (6–10 visible) distributed across **3 distinct depth tiers** (deep `-1.92..-1.45`, mid `-1.25..-0.78`, shallow `-0.68..-0.34`), subtly shifted downward by `weatherDepthBias` (`koiDepthBias`) during heavy rain/storms while still rising eagerly to feed.
- States: `cruise`, `approach`, `feed`, `eat`, `dive`.
- Fountain disturbance reactions: corner stone avoidance, depth-attenuated outflow buffeting, shallow plunge startle/ducking, bold-koi outer-fringe curiosity.
- Public methods: `setCount(n)`, `getActivePositions()`, `setLightningFlash(flash)`, `update(..., fountain?)`, `applyMood(mood, lerp)`, `dispose()`.

### `PelletSystem` (`src/food/PelletSystem.ts`)
Paired `InstancedMesh`es (capacity `90`, `frustumCulled = false`): toasted-tan floating pellets (`mesh`, `renderOrder = 14`) and sun-offset water-surface shadows (`shadowMesh`, `renderOrder = 11`).
- `setWind(strength, dirX, dirZ)` adds subtle weather wind drift on floating pellets.
- `scatter(...)`, `flick(...)`, `addSurfaceWave(...)`, `update(...)`, `consume(pelletId)`, `applyMood(mood, lerpFactor = 1)` (shadow offset & tint, zero allocations), `dispose()`.

### `PondFoliage` (`src/foliage/PondFoliage.ts`)
Splits rendering into `surfaceGroup` (Pass 2) and `shadowGroup` (Pass 1):
- **Lily pads (`8`):** Edge-clustered with cupped rims, lotus buds, damped spring stem tethers (swaying gently in weather wind gusts via `setWind(strength, dirX, dirZ)`), non-overlapping cluster anchors (`lilyPadCollisionRadius = 0.505`), and soft pairwise rim cushioning.
- **Autumn leaves (`5` ginkgo + `6` momiji):** Exact rotated multi-circle silhouettes (`GINKGO_SHAPE`, `MOMIJI_SHAPE`), coherent pond surface flow + weather wind drift, and near-inelastic water-damped 2D rigid-body contact (`leafRestitution = 0.08`, `leafContactFriction = 0.22`).
- `applyMood(mood, lerpFactor = 1)` updates tints and the sun-offset shadow direction every frame from the blended atmosphere (zero allocations).

### `BubbleSystem` (`src/effects/BubbleSystem.ts`) & `PondAudio` (`src/audio/PondAudio.ts`)
- `BubbleSystem` (pool capacity `144`): `spawnGulpBurst`, `spawnSplashMicro` (also used for heavy rain impacts), and `spawnFountainBubble`.
- `PondAudio` — Zero-asset procedural Web Audio synthesizer unlocked on first pointer gesture (`unlock()`). Generates ambient garden water hush, spatialized bamboo fountain trickle (`panX = 0.56`), intensity-scaled dual-band **rainfall patter** & LFO-modulated **garden wind hush** (`setWeather(rainStrength, windStrength, timeConstant = POND_CONFIG.weather.transition.audioTimeConstantSec)` — gain ramps via `setTargetAtTime`), delayed low-pass **distant rolling thunder** (`playThunder(intensity, delaySeconds)`; `cancelPendingThunder()` drops scheduled rumbles when the weather leaves a storm), impact-scaled droplet *plips* (`playPelletSplash`), and resonant *gulps* (`playKoiGulp`).

### `HudOverlay` (`src/ui/HudOverlay.ts`) & `ImmersiveMode` (`src/ui/ImmersiveMode.ts`)
- `HudOverlay` mounts:
  - Top-left frosted-glass **Location & Weather badge** (`#btn-location-weather`): location pin icon, city/area name, dynamic day/night weather SVG icon, temperature (when live) + weather label, and live/custom status dot. Clicking opens settings.
  - Bottom-center fade-away feeding hint (automatically suppressed while settings panel is open).
  - Bottom-right audio mute button + settings popover (`#pond-settings-panel`) with **Live Local Time & Weather** sync + refresh button, **24-hour Time of Day** slider (`00:00–23:45`) & 6 presets (`Dawn`, `Morning`, `Noon`, `Sunset`, `Evening`, `Night`), 9 **Weather** chips (`Clear`, `Cloudy`, `Overcast`, `Mist`, `Windy`, `Drizzle`, `Rain`, `Downpour`, `Storm` — snow excluded), **Koi School** stepper (`6–10`), and **Full Screen** switch.
  - User custom/live selections persist in `localStorage['koi-pond:environment-v1']`.
- `ImmersiveMode` hides system status/navigation bars via manifest `display: 'fullscreen'` + gesture-driven Fullscreen API (`localStorage['koi-pond:immersive']`).

---

## 3. Extending the App (Common Tasks)

- **Add a new weather condition:** Add a key to `WeatherCondition` in `src/types/pond.ts`, add metadata to `WEATHER_OPTIONS` in `src/config/pondConfig.ts`, add its lighting/wind/rain/mist modifier in `WEATHER_MODIFIERS` (`src/weather/PondAtmosphere.ts`), map WMO codes in `mapWmoToWeatherCondition` (`src/weather/WeatherService.ts`), and add its inline SVG icon in `renderWeatherSvg` (`src/ui/HudOverlay.ts`).
- **Add a new koi variety:** Add the variety name to `KoiVariety` (`src/types/pond.ts`), add its base palette & marking branch in `generateKoiTexture()` (`src/koi/KoiTextureGenerator.ts`), and include it in `DEFAULT_KOI_ROSTER`.
- **Tune realism/feel:** All ripple damping, refraction intensity, weather rain/mist/underwater-light parameters, koi cruising speeds, feeding distances, and foliage counts live in `src/config/pondConfig.ts`.
