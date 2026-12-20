# Architecture & Implementation Reference

This document summarizes how each subsystem works, its public API, and the shader uniforms connecting the rendering passes.

---

## 1. Frame Lifecycle (`src/core/PondEngine.ts`)

Each `requestAnimationFrame` executes two phases:

1. **`stepSimulation(dt)`**
   - Smoothly interpolates active lighting `MoodPreset` across `PondBed`, `KoiSystem`, `WaterSurface`, `JapaneseFountain`, and Three.js lights.
   - Steps `JapaneseFountain.update()`: animates the parabolic pouring water stream, aerated plunge foam crown, and 40 ballistic 3D splash droplets; emits organic net-zero splash pulses (`RippleSimulation.addSplash` + `PelletSystem.addSurfaceWave`) and aerated micro-bubbles (`BubbleSystem.spawnFountainBubble`), exposing a zero-allocation `FountainDisturbance` snapshot.
   - Steps `PelletSystem.update()`: integrates 3D ballistic arcs (gravity, air drag, tumbling, lily-pad & fountain-stone ricochets; shallow skips are off by default, `pellets.skipChance = 0`), damped buoyancy springs, capillary & expanding surface-wave coupling, fountain outflow current & plunge turbulence, koi wake swirl, and pairwise pellet collisions/meniscus clustering. On water impact or skip, injects impact-scaled ripples into `RippleSimulation`, registers expanding surface wave rings, spawns occasional splash micro-bubbles, nudges nearby foliage, and plays impact-scaled `PondAudio.playPelletSplash()`.
   - Steps `KoiSystem.update()`: updates koi AI, steering, corner fountain stone avoidance, depth-attenuated outflow buffeting, shallow plunge startle/ducking & bold-koi oxygenated-edge curiosity, depth glide, spine phase, pond-bed shadows, surface wakes, and pellet consumption (`BubbleSystem.spawnGulpBurst()` + `PelletSystem.addSurfaceWave()` + `PondAudio.playKoiGulp()`).
   - Steps `PondFoliage.update()`, `BubbleSystem.update()`, `PondBed.update()`, and fixed-timestep `RippleSimulation.update()`.
2. **`renderFrame()`**
   - **Pass 1:** Renders `underwaterScene` into linear HDR `underwaterTarget` (`HalfFloatType` when supported, else `UnsignedByteType`) — `PondBed`, `JapaneseFountain.underwaterGroup`, `PondFoliage.shadowGroup`, `KoiSystem.group`.
   - **Pass 2:** Renders `surfaceScene` through `EffectComposer` (`RenderPass` → selective HDR `UnrealBloomPass` → `OutputPass` with `ACESFilmicToneMapping` + sRGB output). `WaterSurface` refracts `underwaterTarget.texture` with chromatic RGB dispersion driven by `RippleSimulation.texture`, followed by `PelletSystem.shadowMesh`, `PondFoliage.surfaceGroup`, `JapaneseFountain.surfaceGroup`, `PelletSystem.mesh`, and `BubbleSystem.mesh`.

Pointer gestures (`PondEngine`):
- **Tap** (`< 20 px` travel): tosses a 3–6 pellet cluster in a short natural airborne arc onto the tap spot; landing pellets generate the ripples.
- **Flick** (`>= 20 px` travel released before slow-drag mode): calls `flickFeed(...)` to launch 4–8 pellets further across the pond in the flick direction, scaling throw distance, arc height, and scatter fan with flick length (plus a slight release-speed bonus).
- **Slow drag** (held `>= 580 ms` while moving slowly `< 240 px/s` after `>= 18 px`): trails gentle finger wakes and drops single pellets along the path.

Mobile battery protections:
- Pixel ratio capped at `POND_CONFIG.maxPixelRatio` (`2.0`).
- Simulation pauses automatically when `document.hidden === true`.

---

## 2. Subsystem API Reference

### `RippleSimulation` (`src/water/RippleSimulation.ts`)
GPU 2D wave-equation solver using a **9-point 4th-order isotropic Laplacian** (`lap = 0.20*(L+R+U+D) + 0.05*(TL+TR+BL+BR) - current`, `next = (2*current - previous + waveC2*lap) * damping`) across two ping-pong render targets for circular concentric wave fronts.
- **Aspect-fitted grid:** the grid holds about `resolution²` (`512²`) texels shaped to the water plane's aspect (`gridX = round(512·√(spanX/spanZ))`, `gridY = round(512/√(spanX/spanZ))`, each clamped to `[64, maxGridSize = 1024]`), so each texel is square in world space. A square grid stretched over a portrait pond turned every ring into a tall ellipse.
- Constructor: `new RippleSimulation(renderer, waterSpanX, waterSpanZ)`; `resize(renderer, waterSpanX, waterSpanZ)` re-fits the grid (reallocates & clears only when its texel dimensions change).
- `texelSize` — UV size of one texel (`1/gridX, 1/gridY`). The same `Vector2` instance is updated in place and shared as `uRippleTexel` by `WaterSurface` and `PondBed`. `texelWorldSize` — world size of one texel (used for the analytical pellet wave speed).
- `addSplash(u, v, size, strength)` — Starts a **splash source** (pellet landings, koi gulps/tail flicks, fountain stream plunge pulses & droplets, and skips if `pellets.skipChance > 0`): a small Gaussian piston (`sourceRadiusTexels = 2.6`) that pulses for `durationSteps · (0.7 + 0.3·size)` fixed steps. Its displacement `g(s) = A·(env(s)·sin(phase(s)) − dip(s))` starts and ends at zero (impact dimple `impactDip` over `impactTime`, then a chirped oscillation from `startFrequency` to `endFrequency` cycles/step, both `/√size`); only `g(s₁) − g(s₀)` is injected per step, so a splash adds **no net water** (otherwise the 2D wave equation leaves a slowly fading glassy mound at the centre) and each wave is weighted by its frequency. Result: a train of 4–5 rings, wide-spaced and soft outside, tighter and stronger inside, calm centre once settled. Up to `maxSources = 24`; extra splashes fall back to `addDrop`. Pellet landings use the gentle `ripple.pelletSplash` values (size `0.6 + 0.12·energy`, strength `0.085 + 0.06·energy`: a few faint, fine rings); fountain plunge pulses use `fountain.splashSizeMin..Max` (`0.68..0.90`) and `fountain.splashStrengthMin..Max` (`0.080..0.122`) every `0.32–0.48 s`; koi gulps stay stronger.
- `addDrop(u, v, radius, strength)` — Enqueues a single-step **smooth dimple** (`env²`, `env = 0.5 + 0.5·cos(πd/r)`) in water UV coordinates `[0..1]` for wakes and finger drags; sharp ringed profiles seed grid-scale (squarish) noise. The effective radius is `radius × impulseRadiusScale` (`0.62`). `radius` is a fraction of `√(spanX·spanZ)` and the distance is aspect-corrected (`uSpanNorm`), so drops are round in world space. Up to `28` impulses are injected per `1/60 s` fixed step.
- `update(renderer, deltaSeconds)` — Advances up to 3 fixed steps per frame.
- `clear(renderer)` — Resets both ping-pong buffers to calm water.
- `isEncoded` — `true` if the WebGL context fell back from `HalfFloatType` to biased `UnsignedByteType`.

### `WaterSurface` (`src/water/WaterSurface.ts`)
Full-pond linear HDR water plane at `y = 0` (`overscan = 2.15×` half-bounds to eliminate refraction edge bleed).
- Constructor: `new WaterSurface(width, height, underwaterTexture, rippleTexture, rippleTexel, rippleEncoded, mood)`.
- Ripple normals: Scharr gradient gives the world-space tilt `(-dh/dx, -dh/dz)`; since ripple `v` grows toward world `-Z`, the `+v` ("up") samples come first in the Z gradient.
- Ring glare: walls tilted toward the sun side catch a thin sky-glare band and opposite walls darken slightly (`ringGlare = 0.18`), so rings read as rounded ridges without turning into one-sided crescents.
- Ripple shading is deliberately subtle so rings read as thin lines, not glassy tubes: gradient gain `ripple.normalStrength` (`0.21`, tilt clamped to `±0.6`), a small ripple sky-sheen boost (`≤ 0.16`), ripple specular gain `≤ 1.6×`, glitter ripple boost `0.9`, low crest subsurface glow, meniscus rim, and curvature lensing (`±0.08..0.12`).
- Refraction samples the underwater pass at `vec2(-n.x, +n.z) · uRefractAspect · uRefractionStrength` (the view ray bends against the normal's tilt; screen up is world `-Z`). `uRefractAspect = (min(w,h)/w, min(w,h)/h)` keeps the shift the same world length on both screen axes. Chromatic split is `dispersionBase + dispersionRipple · smoothstep(slope)` (`0.015 + 0.025`).
- Key uniforms: `uUnderwaterMap`, `uRippleMap`, `uEnvReflectMap`, `uRippleTexel`, `uRippleEncoded`, `uRippleNormalStrength`, `uRingGlare`, `uRefractionStrength`, `uRefractAspect`, `uDispersionBase`, `uDispersionRipple`, `uReflectionStrength`, `uGlitterStrength`, `uSkyReflectColor`, `uCanopyReflectColor`, `uWaterShallowColor`, `uWaterDeepColor`, `uSunColor`, `uSunDir`.
- Uses rotationally invariant 3×3 Scharr heightfield normals + 6-wave trochoidal breeze swells + 6-wave fine capillary shimmer, chromatic RGB-dispersed underwater refraction with wave-curvature lensing, subsurface jade/aqua crest scatter, true `cameraPosition` Schlick Fresnel (`F0 = 0.0204`) reflection of a `1024×1024` sunlit sky/cloud/canopy dome, and dual-regime GGX liquid specular ribbons + HDR wave-crest sun glitter (picked up by selective `UnrealBloomPass`).

### `PondBed` (`src/pond/PondBed.ts`)
Sculpted sun-dappled Japanese spring riverbed at `y = -POND_CONFIG.bedDepth` (`-2.65`) rendered via a multi-scale mineral river-stone & sand shader with dappled chromatic Voronoi caustics, **live GPU ripple-projected caustics** (re-evaluating wave curvature from `uRippleMap` with the solver's isotropic 9-point weights, with a faint `0.35`-texel colour split). The ripple is sampled where the camera's line of sight to the floor point crosses `y = 0`, plus a small shift along the sunlight (`causticSunShift = 0.03` × depth × sun slope), so on screen the floor rings sit right under the surface rings and the pellet that made them (the old full slanted-sun projection put them ~0.85 units to one side). Each ring crest acts as a lens: brightness goes as `1 / max(1 − causticFocus·curvature, 0.12) − 1` (clamped to `3`, × `causticGain`), giving crisp bright lines over crests while the defocused gaps dim the floor by up to `causticDim`. `16` sculpted mood-harmonized boulders line the submerged perimeter.
- Key uniforms: `uRippleMap`, `uRippleTexel` (shared with `RippleSimulation`), `uRippleEncoded`, `uWaterSpan`, `uCausticStrength` (per mood), `uCausticFocus`, `uCausticGain`, `uCausticDim`, `uCausticSunShift`, `uSunDir`, `uSunColor`, `uDeepColor`, `uShallowColor`, `uHalfSize`, `uTime`.
- Constructor: `new PondBed(halfWidth, halfHeight, waterSpanX, waterSpanZ, rippleTexture, rippleTexel, rippleEncoded, mood)`.
- `update(elapsedTime, rippleTexture)` & `resize(halfWidth, halfHeight, waterSpanX, waterSpanZ)` keep live ripple-caustic projection synchronized with the water plane.

### `JapaneseFountain` (`src/fountain/JapaneseFountain.ts`)
Traditional Japanese garden bamboo spout (*kakehi*) nestled in water-worn mossy river stones in the **top-right corner (`+X, -Z`)**, clear of the bottom-right HUD and primary mobile touch area and balancing the lotus-blossom lily pad clusters.
- Constructor: `new JapaneseFountain(bounds, mood)`.
- **Rendering split:**
  - `underwaterGroup` (Pass 1): submerged mood-tinted stone footings (`renderOrder = 5`) and sun-offset pond-bed shadows (`renderOrder = 1`) for the stone bank and overhanging spout, naturally refracted by the fountain's own outgoing ripples.
  - `surfaceGroup` (Pass 2): 5 water-worn indexed river boulders + velvet *koke* moss cushions, vertical bamboo standpipe (*tsuka*), *shuro-nawa* dark palm-fiber cross-lashing, beveled *kakehi* bamboo spout (`renderOrder = 14`), animated aerated plunge foam crown (`renderOrder = 15`), gravity-driven parabolic translucent crystal water stream (`renderOrder = 16`), and `40` pooled 3D ballistic splash droplets (`InstancedMesh`, `renderOrder = 17`, `frustumCulled = false`).
- **Linear HDR shaders:** Stream (`uTime`, `uFlowIntensity`, `uGlitterStrength`, `uSunColor`, `uSunDir`, `uSkyReflectColor`, `uWaterShallowColor`, `uWaterDeepColor`), foam crown (`uTime`, `uFlowIntensity`, `uGlitterStrength`, `uSunColor`, `uSkyReflectColor`, `uWaterShallowColor`), and droplets (`uSunColor`, `uSunDir`, `uSkyReflectColor`, `uGlitterStrength`) match `WaterSurface` Schlick Fresnel & GGX glitter optics across all 4 moods.
- **Public API:** `getState()` (zero-allocation `FountainDisturbance` snapshot), `resize(bounds)` (re-anchors cleanly for portrait vs landscape aspect), `update(dt, elapsedTime, callbacks)` (emits net-zero chirped splash pulses every `0.32–0.48 s`, occasional satellite droplet ripples, and aerated bubbles), `applyMood(mood, lerpFactor)`, `dispose()`.

### `KoiGeometry`, `KoiTextureGenerator`, `KoiMaterial` (`src/koi/`)
- `createKoiGeometry()` — Builds one shared Nishikigoi spline-skinning `BufferGeometry` (`KOI_UNIT_LENGTH = 1.78`, body spans `aSpine 0..0.69`): 60×28 fusiform body from monotone-cubic width/height profiles (rounded protruding lips with a soft crease, broad head, full shoulders, slender peduncle) with normals computed from the true 3D surface; protruding bead eyes (12×18 spheres, painted pupil/iris patch); a mouth disc that opens into a dark "O" via `uMouthOpen`; forward-sweeping barbels; radiating-ray fan pectoral & pelvic fins; a long (≈35% of length), forked caudal fin built **upright** (upper/lower lobe in local `y`) with straight rays fanning from the peduncle, rolled about the body axis by `KOI_CAUDAL_ROLL` in the shader so it reads top-down as a narrow forked streamer, as real koi do; and a faint dorsal crest. Vertex attributes `aSpine`, `aFinMask`, `aFinSide` (part tag, see `KOI_PART`), `aFinSpan`.
- `createKoiShadowGeometry()` — Builds a matching `aSpine`-driven curved shadow ribbon.
- `generateKoiTexture(variety, seed)` & `createKoiScaleNormalMap()` — Deterministic `1024×1024` `CanvasTexture` generator (body, eye/mouth/barbel detail patches, translucent edge-faded fins) supporting all 11 Nishikigoi varieties (`kohaku`, `showa`, `sanke`, `tancho`, `shiroUtsuri`, `shiroBekko`, `yamabuki`, `platinum`, `asagi`, `goshiki`, `kiUtsuri`) with crisp *kiwa* markings, fine, soft aspect-compensated carp scales (faint edges + sheen, per-scale jitter; normal relief fades with on-screen size), netted *amime* dorsal blankets, clean head details, and variety-specific pectoral/caudal/pelvic/dorsal fins, plus an aligned micro-scale & fin-ray tangent-space normal map.
- `createKoiMaterial(...)` & `createKoiShadowMaterial(...)` — Custom `ShaderMaterial`s evaluating world-space Catmull-Rom splines across `uniform vec3 uSpinePos[12]`:
  - **Vertex uniforms:** `uSpinePos[12]`, `uScale`, `uFinFold` (pectoral/pelvic fold-back, caudal lobe closing), `uFinRowPhase` (fan paddling), `uTailFlutterPhase` (caudal roll twist, lagging lateral flutter + lobe ripple), `uMouthOpen` (mouth disc scale + lip pout; `KoiSystem` drives it with breathing, rhythmic suction near food, and a gape pulse on each gulp).
  - **Fragment depth & emergence optics:** Per-fragment water depth drives clear spring-water spectral Beer-Lambert transmittance (`exp(-depth * vec3(0.42, 0.20, 0.16))`), gentler turbidity scatter (`1 - exp(-depth * 0.54)`, capped at `56%`), depth-attenuated specular highlights (`exp(-depth * 2.5)`), sunlit Voronoi caustics across submerged backs, and a vivid wet-meniscus emergence gloss when rising above `y = -0.36`.

### `KoiSystem` (`src/koi/KoiSystem.ts`)
Pre-allocates 10 koi (6–10 visible) distributed across **3 distinct depth tiers** (deep lurkers `-1.92..-1.45`, mid-water `-1.25..-0.78`, shallow `-0.68..-0.34`). Each koi maintains a 12-joint world-space `baseSpine[0..11]` solved via distance-constrained follow-the-leader kinematics with anatomically graded vertebral stiffness, max-angle bend clamping, and gradual Y-trailing so ascending koi visibly pitch nose-first out of the murky depths. Enforces 3D vertical passing clearance and updates `mesh.renderOrder` every frame by average spine depth so koi layer cleanly over/under one another.
- `cruise`: Alternating tranquil coasting glides and gentle tail bursts within each fish's depth tier, soft schooling, 3D separation, and organic bank turns.
- `approach`: Detects landed pellets within `senseRadius`, folds pectorals, accelerates, progressively climbs toward the surface, and generates bow-wave and alternating tail-vortex surface disturbance once its snout is shallower than `koi.surfaceWakeDepth` (`0.14`). Deeper koi (cruising or rushing) never disturb the surface, so no ripple appears without a visible cause.
- `feed` (within `1.25` of the pellet): slows down to line its mouth up under the pellet, tilts its head up (`headPitch` → `eatPitch` per front segment, so the open mouth faces out of the water like a real koi taking food), opens its mouth wide, and applies gentle surface suction. A koi closing on its own pellet (`< 0.75`) skips the duck-under passing nudge so it can reach the surface. When the snout is within `captureDistance × scale` and above `y = -0.11`, it grabs the pellet (`pellet.capturedBy = koi.id`).
- `eat`: hovers almost still at the surface, head fully up, pectorals flared as brakes, heading held steady. Over `suckDuration` (`0.42 s`) the pellet is drawn into the mouth opening (`computeMouthPosition`, the same spine frame as the shader), shrinking and dipping past the lips (`pellet.swallow` 0 → 1). Then `consume()` + a multi-point gulp splash (suction ring + lip collar + tail flick) + surface bubbles + gulp audio at the mouth. The mouth snaps shut with a couple of soft chewing pulses over `swallowHold` (`0.32 s`).
- `dive`: Graceful `1.6–3.4 s` nose-first return to the fish's preferred depth tier.
- **Fountain disturbance reactions (`fountain?: Readonly<FountainDisturbance>`):**
  - Keeps clear of the corner stone bank at all depths (`stoneRadius + 0.58` steering avoidance + `stoneRadius + 0.14` snout cushion).
  - Feels depth-attenuated outward outflow drift, elevated `swimEffort`, and subtle lateral heading buffeting inside `disturbanceRadius` (`2.35`).
  - Shallow koi (`snout.y > -0.86`) brushing the turbulent `plungeRadius` (`0.88`) startle briefly (`fountainStartleTimer`), duck deeper beneath the aeration, and veer away with a brisk tail burst.
  - Bold cruising koi (`boldness > 0.52`) occasionally glide along the sunlit oxygenated outer ripple fringe (`fountainInspectTimer`) before meandering back into open water (immediately yielding to feeding whenever pellets appear).

Public methods: `setCount(n)`, `getActivePositions()`, `update(..., fountain?)`, `applyMood(mood, lerp)`, `dispose()`.

### `PelletSystem` (`src/food/PelletSystem.ts`)
Paired `InstancedMesh`es (capacity `90`): toasted-tan floating food pellets (`mesh`, `renderOrder = 14`) and sun-offset soft water-surface shadows (`shadowMesh`, `renderOrder = 11`, custom instanced alpha shader so airborne height reads cleanly from above). Constructed with `new PelletSystem(mood)`.
- `scatter(worldX, worldZ, count?)` — Spawns 3–6 pellets (or `1` during slow drag) with short 3D ballistic arcs and tumbling.
- `flick(startX, startZ, releaseX, releaseZ, releaseSpeedWorld, bounds, count?)` — Launches 4–8 pellets along the flick direction; throw distance, arc apex, and lateral fan scale with flick length (with analytical air-drag targeting and bank-safe clamping). Skips are disabled by default (`skipChance = 0`): light pellets don't skip like stones, and a skip left a ring where the pellet no longer was.
- `addSurfaceWave(worldX, worldZ, strength, speed?)` — Registers an expanding analytical wave ring (24-slot pool synced to GPU ripple CFL speed) so passing splash/gulp/wake/fountain ripples lift, tilt, and push nearby floating pellets.
- `update(dt, elapsedTime, bounds, waveSpeed, koiPositions, lilyPads, onSplash, fountain?)` — Steps 3D ballistics, lily-pad & fountain-stone rim ricochets/deflection, water-entry plunge & damped spring buoyancy, a short horizontal surface skid (≤ `entrySkidMaxSpeed`, so pellets stay at the centre of their own ripples) with linear+quadratic drag, capillary breeze + ring wave coupling, fountain outflow current (`outflowSpeed = 0.92`) & plunge-zone bobbing turbulence, koi flank wake swirl, and pairwise soft collisions + delicate meniscus clustering; emits `PelletSplashEvent` on each skip/landing.
- `consume(pelletId)` — Removes a pellet once a koi has swallowed it.
- Pellets with `capturedBy !== null` are held in a koi's suction: no drift, aging, or recycling; `KoiSystem` drives their position into the mouth and their `swallow` progress (render scale shrinks by `1 - 0.6·swallow²`, shadow fades out).
- Both pellet `InstancedMesh`es (and the bubble & fountain droplet meshes) set `frustumCulled = false`, because three.js caches an instanced bounding sphere computed while the mesh is still empty.
- Uneaten pellets drift on shifting pond currents, soak/swell slightly, and dissolve after `42 s`.

### `PondFoliage` (`src/foliage/PondFoliage.ts`)
Splits rendering into `surfaceGroup` (Pass 2, crisp on top of water) and `shadowGroup` (Pass 1, refracted on pond bed):
- **Lily pads (`8`):** Edge-clustered with cupped rims, procedural V-notch radial venation textures, two water-lily flowers (top-left & bottom-right), damped spring stem tethers (the right-edge pad sits downstream at `(0.86, -0.18)` clear of the top-right fountain and gently sways on its ripples), relaxed non-overlapping initial cluster anchors (`lilyPadCollisionRadius = 0.505`), soft pairwise pad-to-pad rim cushioning, and zero-allocation `getLilyPadColliders()` for pellet rim deflection.
- **Autumn leaves (`5` ginkgo + `6` momiji):** Procedurally painted fan-shaped golden ginkgo (`7`-circle `GINKGO_SHAPE`) and 7-lobed crimson/amber maple (`14`-circle `MOMIJI_SHAPE`) leaves spawned clear of pads, stones, and one another. Leaves ride a spatially coherent pond surface flow field plus a gentle individual wind-catch heading (`courseAngle`), damped by `leafWaterDrag` (`1.35`) and `leafAngularDrag` (`2.6`). A `leafCollisionIterations` (`4`) solver transforms each leaf's rotated sub-circles (zero per-frame allocations) so leaves only interact when actual painted blades/lobes touch—resolving leaf-to-leaf, leaf-to-lily-pad (with subtle reciprocal pad sway), and leaf-to-fountain-stone contacts via near-inelastic water-damped 2D rigid-body impulses (`leafRestitution = 0.08`, wet friction `leafContactFriction = 0.22`, zero artificial repulsion) with real off-center pivoting torque (`τ = r × J`) and gentle heading adaptation (`leafCourseBlend = 0.45`).

### `BubbleSystem` (`src/effects/BubbleSystem.ts`) & `PondAudio` (`src/audio/PondAudio.ts`)
- `BubbleSystem` (pool capacity `144`): `spawnGulpBurst(x, z, intensity)` spawns 5–9 translucent ring bubbles on koi gulps; `spawnSplashMicro(x, z, intensity)` adds 1–2 fleeting micro-bubbles on energetic flick landings; `spawnFountainBubble(x, z, dirX, dirZ, intensity)` emits fine aerated micro-bubbles drifting away from the fountain plunge collar.
- `PondAudio` — Web Audio synthesizer unlocked on first pointer gesture (`unlock()`). Generates looping pink-noise ambient garden water hush + a subtle spatialized bamboo fountain water trickle (`panX = 0.56`, dual bandpass-filtered noise with slow LFO flow modulation), impact-scaled upward-chirp water droplet *plips* (`playPelletSplash(panX, intensity)`), and resonant bubble-cavity + filtered splash *gulps* (`playKoiGulp`) with stereo panning based on pond X coordinate.

### `ImmersiveMode` (`src/ui/ImmersiveMode.ts`)
Hides the phone's status (notification) bar and system navigation buttons while the pond is in use.
- **Installed PWA:** the manifest (`vite.config.ts`) declares `display: 'fullscreen'` with `display_override: ['fullscreen', 'standalone']`, so Android launches the app without system bars; `isActive` reports this via `(display-mode: fullscreen)` and no request is made.
- **In the browser:** the Fullscreen API needs transient user activation. Capture-phase listeners on `pointerdown`, `pointerup`, `touchend`, `click` and `keydown` call `documentElement.requestFullscreen({ navigationUI: 'hide' })` only while `navigator.userActivation.isActive` (engines grant activation on different events), guarded against duplicate in-flight requests. `Escape`/`F11` never re-request.
- **Leaving full screen** (back gesture / Esc): the next tap on the pond re-enters it, unless the user switched it off with the HUD's *Full Screen* switch (`setEnabled(false)`, persisted in `localStorage['koi-pond:immersive']`). Elements marked `data-immersive-toggle` are ignored by the gesture listener.
- **iPhone Safari** has no element Fullscreen API: `isSupported === false` and the HUD hides the switch (Add to Home Screen gives the standalone, bar-light view).

---

## 3. Extending the App (Common Tasks)

- **Add a new lighting mood:** Add a key to `MoodId` in `src/types/pond.ts`, add its `MoodPreset` entry to `MOOD_PRESETS` and `MOOD_ORDER` in `src/config/pondConfig.ts` — `HudOverlay` picks it up automatically.
- **Add a new koi variety:** Add the variety name to `KoiVariety` (`src/types/pond.ts`), add its base palette & marking branch in `generateKoiTexture()` (`src/koi/KoiTextureGenerator.ts`), and include it in `DEFAULT_KOI_ROSTER`.
- **Tune realism/feel:** All ripple damping, refraction intensity, koi cruising speeds, feeding distances, and foliage counts live in `src/config/pondConfig.ts`.
