# Architecture & Implementation Reference

This document summarizes how each subsystem works, its public API, and the shader uniforms connecting the rendering passes.

---

## 1. Frame Lifecycle (`src/core/PondEngine.ts`)

Each `requestAnimationFrame` executes two phases:

1. **`stepSimulation(dt)`**
   - Smoothly interpolates active lighting `MoodPreset` across `PondBed`, `KoiSystem`, `WaterSurface`, and Three.js lights.
   - Steps `PelletSystem.update()`: integrates airborne drops; on landing (`airHeight <= 0`), triggers a ripple impulse (`-0.22`) and `PondAudio.playPelletSplash()`.
   - Steps `KoiSystem.update()`: updates koi AI, steering, depth glide, spine phase, pond-bed shadows, surface wakes, and pellet consumption (`BubbleSystem.spawnGulpBurst()` + `PondAudio.playKoiGulp()`).
   - Steps `PondFoliage.update()`, `BubbleSystem.update()`, `PondBed.update()`, and fixed-timestep `RippleSimulation.update()`.
2. **`renderFrame()`**
   - **Pass 1:** Renders `underwaterScene` into `underwaterTarget` (`WebGLRenderTarget`).
   - **Pass 2:** Renders `surfaceScene` to the screen framebuffer. `WaterSurface` samples `underwaterTarget.texture` displaced by live normals from `RippleSimulation.texture`.

Mobile battery protections:
- Pixel ratio capped at `POND_CONFIG.maxPixelRatio` (`2.0`).
- Simulation pauses automatically when `document.hidden === true`.

---

## 2. Subsystem API Reference

### `RippleSimulation` (`src/water/RippleSimulation.ts`)
GPU 2D wave-equation solver (`h_next = (2 * avg(neighbors) - h_prev) * damping`) using two `384×384` ping-pong render targets.
- `addDrop(u, v, radius, strength)` — Enqueues a wave impulse in water UV coordinates `[0..1]`. Up to `20` impulses are injected per `1/60 s` fixed step.
- `update(renderer, deltaSeconds)` — Advances up to 3 fixed steps per frame.
- `clear(renderer)` — Resets both ping-pong buffers to calm water.
- `isEncoded` — `true` if the WebGL context fell back from `HalfFloatType` to biased `UnsignedByteType`.

### `WaterSurface` (`src/water/WaterSurface.ts`)
Full-pond plane at `y = 0` (`overscan = 2.15×` half-bounds to eliminate refraction edge bleed).
- Key uniforms: `uUnderwaterMap`, `uRippleMap`, `uEnvReflectMap`, `uRippleTexel`, `uRippleEncoded`, `uRefractionStrength`, `uReflectionStrength`, `uSkyReflectColor`, `uCanopyReflectColor`, `uSunColor`, `uSunDir`.
- Uses 3×3 Sobel-smoothed heightfield normals + 4-wave capillary breeze motion, subtle refractive brightness modulation on wave curvature, Schlick Fresnel mirror reflection of a procedural overhanging Japanese garden sky/canopy map (`512×512`), and canopy-masked sun glints.

### `PondBed` (`src/pond/PondBed.ts`)
Sculpted dark-olive riverbed at `y = -POND_CONFIG.bedDepth` (`-2.65`) rendered via a multi-scale Voronoi river-stone & mossy silt patina fragment shader with delicate dual-layer cellular Voronoi caustics, plus `16` softly depth-blended mossy perimeter boulders.

### `KoiGeometry`, `KoiTextureGenerator`, `KoiMaterial` (`src/koi/`)
- `createKoiGeometry()` — Builds one shared Nishikigoi spline-skinning `BufferGeometry` (`KOI_UNIT_LENGTH = 1.78`, body spans `aSpine 0..0.69`): 60×28 fusiform body from monotone-cubic width/height profiles (rounded protruding lips with a soft crease, broad head, full shoulders, slender peduncle) with normals computed from the true 3D surface; protruding bead eyes (12×18 spheres, painted pupil/iris patch); a mouth disc that opens into a dark "O" via `uMouthOpen`; forward-sweeping barbels; radiating-ray fan pectoral & pelvic fins; a long (≈35% of length), forked caudal fin built **upright** (upper/lower lobe in local `y`) with straight rays fanning from the peduncle, rolled about the body axis by `KOI_CAUDAL_ROLL` in the shader so it reads top-down as a narrow forked streamer, as real koi do; and a faint dorsal crest. Vertex attributes `aSpine`, `aFinMask`, `aFinSide` (part tag, see `KOI_PART`), `aFinSpan`.
- `createKoiShadowGeometry()` — Builds a matching `aSpine`-driven curved shadow ribbon.
- `generateKoiTexture(variety, seed)` & `createKoiScaleNormalMap()` — Deterministic `1024×1024` `CanvasTexture` generator (body, eye/mouth/barbel detail patches, translucent edge-faded fins) supporting all 11 Nishikigoi varieties (`kohaku`, `showa`, `sanke`, `tancho`, `shiroUtsuri`, `shiroBekko`, `yamabuki`, `platinum`, `asagi`, `goshiki`, `kiUtsuri`) with crisp *kiwa* markings, fine, soft aspect-compensated carp scales (faint edges + sheen, per-scale jitter; normal relief fades with on-screen size), netted *amime* dorsal blankets, clean head details, and variety-specific pectoral/caudal/pelvic/dorsal fins, plus an aligned micro-scale & fin-ray tangent-space normal map.
- `createKoiMaterial(...)` & `createKoiShadowMaterial(...)` — Custom `ShaderMaterial`s evaluating world-space Catmull-Rom splines across `uniform vec3 uSpinePos[12]`:
  - **Vertex uniforms:** `uSpinePos[12]`, `uScale`, `uFinFold` (pectoral/pelvic fold-back, caudal lobe closing), `uFinRowPhase` (fan paddling), `uTailFlutterPhase` (caudal roll twist, lagging lateral flutter + lobe ripple), `uMouthOpen` (mouth disc scale + lip pout; `KoiSystem` drives it with breathing, rhythmic suction near food, and a gape pulse on each gulp).
  - **Fragment depth & emergence optics:** Per-fragment water depth drives Mie-style contrast/saturation softening at depth, depth-attenuated specular highlights (`exp(-depth * 3.1)`), strong Beer-Lambert dark-olive turbidity (`1 - exp(-depth * 1.38)`, up to `89%` veiled in deep water), and a vivid wet-meniscus emergence gloss when rising above `y = -0.36`.

### `KoiSystem` (`src/koi/KoiSystem.ts`)
Pre-allocates 10 koi (6–10 visible) distributed across **3 distinct depth tiers** (deep lurkers `-1.92..-1.45`, mid-water `-1.25..-0.78`, shallow `-0.68..-0.34`). Each koi maintains a 12-joint world-space `baseSpine[0..11]` solved via distance-constrained follow-the-leader kinematics with anatomically graded vertebral stiffness, max-angle bend clamping, and gradual Y-trailing so ascending koi visibly pitch nose-first out of the murky depths. Enforces 3D vertical passing clearance and updates `mesh.renderOrder` every frame by average spine depth so koi layer cleanly over/under one another.
- `cruise`: Alternating tranquil coasting glides and gentle tail bursts within each fish's depth tier, soft schooling, 3D separation, and organic bank turns.
- `approach`: Detects landed pellets within `senseRadius`, folds pectorals, accelerates, progressively climbs toward the surface (emitting subsurface upwelling wakes from `y > -0.88`), and generates strong bow-wave and alternating tail-vortex surface disturbance near `y = 0`.
- `feed` (within `1.25` of the pellet): slows down to line its mouth up under the pellet, tilts its head up (`headPitch` → `eatPitch` per front segment, so the open mouth faces out of the water like a real koi taking food), opens its mouth wide, and applies gentle surface suction. A koi closing on its own pellet (`< 0.75`) skips the duck-under passing nudge so it can reach the surface. When the snout is within `captureDistance × scale` and above `y = -0.11`, it grabs the pellet (`pellet.capturedBy = koi.id`).
- `eat`: hovers almost still at the surface, head fully up, pectorals flared as brakes, heading held steady. Over `suckDuration` (`0.42 s`) the pellet is drawn into the mouth opening (`computeMouthPosition`, the same spine frame as the shader), shrinking and dipping past the lips (`pellet.swallow` 0 → 1). Then `consume()` + a multi-point gulp splash (suction ring + lip collar + tail flick) + surface bubbles + gulp audio at the mouth. The mouth snaps shut with a couple of soft chewing pulses over `swallowHold` (`0.32 s`).
- `dive`: Graceful `1.6–3.4 s` nose-first return to the fish's preferred depth tier.

Public methods: `setCount(n)`, `getActivePositions()`, `update(...)`, `applyMood(mood, lerp)`, `dispose()`.

### `PelletSystem` (`src/food/PelletSystem.ts`)
Single `InstancedMesh` (capacity `90`) for toasted-tan floating food pellets.
- `scatter(worldX, worldZ, count?)` — Spawns 3–6 pellets (or `1` during finger drag) with staggered `airHeight` so splashes ripple sequentially over ~70–210 ms.
- `consume(pelletId)` — Removes a pellet once a koi has swallowed it.
- Pellets with `capturedBy !== null` are held in a koi's suction: no drift, aging, or recycling; `KoiSystem` drives their position into the mouth and their `swallow` progress (render scale shrinks by `1 - 0.6·swallow²`).
- The pellet `InstancedMesh` (and the bubble mesh) set `frustumCulled = false`, because three.js caches an instanced bounding sphere computed while the mesh is still empty.
- Uneaten pellets drift slowly on subtle circular pond currents, soak/swell slightly, and dissolve after `42 s`.

### `PondFoliage` (`src/foliage/PondFoliage.ts`)
Splits rendering into `surfaceGroup` (Pass 2, crisp on top of water) and `shadowGroup` (Pass 1, refracted on pond bed):
- **Lily pads (`8`):** Edge-clustered with cupped rims, procedural V-notch radial venation textures, two water-lily flowers, and damped spring stem tethers.
- **Autumn leaves (`5` ginkgo + `6` momiji):** Procedurally painted fan-shaped golden ginkgo and 7-lobed crimson/amber maple leaves drifting along slow toroidal pond eddies and nudged by taps/koi wakes.

### `BubbleSystem` (`src/effects/BubbleSystem.ts`) & `PondAudio` (`src/audio/PondAudio.ts`)
- `BubbleSystem.spawnGulpBurst(x, z, intensity)` — Spawns 3–6 pooled translucent ring bubbles that swell and pop in `0.75–1.9 s`.
- `PondAudio` — Web Audio synthesizer unlocked on first pointer gesture (`unlock()`). Generates looping pink-noise ambient garden water hush, upward-chirp water droplet *plips* (`playPelletSplash`), and resonant bubble-cavity + filtered splash *gulps* (`playKoiGulp`) with stereo panning based on pond X coordinate.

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
