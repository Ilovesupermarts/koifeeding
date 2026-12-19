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
Sculpted dark-olive riverbed at `y = -2.25` rendered via a multi-scale Voronoi river-stone & mossy silt patina fragment shader with delicate dual-layer cellular Voronoi caustics, plus `16` softly depth-blended mossy perimeter boulders.

### `KoiGeometry`, `KoiTextureGenerator`, `KoiMaterial` (`src/koi/`)
- `createKoiGeometry()` — Builds one shared spline-skinning `BufferGeometry` with 36×20 body mesh, swept-back gossamer pectoral fins, subtle tucked pelvic fins, dorsal crest, 12×10 forked caudal ribbon, mouth barbels, and vertex attributes `aSpine`, `aFinMask`, `aFinSide`, `aFinSpan`.
- `createKoiShadowGeometry()` — Builds a matching `aSpine`-driven curved shadow ribbon.
- `generateKoiTexture(variety, seed)` & `createKoiScaleNormalMap()` — Deterministic `512×512` `CanvasTexture` generator supporting 8 Nishikigoi varieties (`kohaku`, `sanke`, `showa`, `tancho`, `yamabuki`, `platinum`, `kiUtsuri`, `asagi`) with soft *sashi* scale-feathered marking edges, diamond scale reticulation, gossamer fin rays, plus a shared micro-scale tangent-space normal map.
- `createKoiMaterial(...)` & `createKoiShadowMaterial(...)` — Custom `ShaderMaterial`s evaluating world-space Catmull-Rom splines across `uniform vec3 uSpinePos[12]`:
  - **Vertex uniforms:** `uSpinePos[12]`, `uScale`, `uFinFold` (pectoral sweep/flare), `uFinRowPhase`, `uTailFlutterPhase`.
  - **Fragment lighting:** Micro-scale normal perturbation, cylindrical flank rolloff, subtle subsurface rim warmth, wet/metallic specular sheen, Voronoi underwater caustics, and rich Beer-Lambert dark-olive pond turbidity (`1 - exp(-depth * 1.08)`).

### `KoiSystem` (`src/koi/KoiSystem.ts`)
Pre-allocates 10 koi (6–10 visible). Each koi maintains a 12-joint world-space `baseSpine[0..11]` solved via distance-constrained follow-the-leader kinematics with anatomically graded vertebral stiffness (firm skull, supple torso, fluid tail) and max-angle bend clamping so tight turns form natural living C-curves and S-curves. A burst-and-glide subcarangiform wave is layered perpendicular to the spine into `renderSpine[0..11]`, shared directly with both the koi mesh and its curved pond-bed shadow.
- `cruise`: Alternating tranquil coasting glides and gentle tail bursts, soft schooling, separation, and organic bank turns.
- `approach`: Detects landed pellets within `senseRadius`, folds pectorals slightly, accelerates, and rises smoothly out of murky depth toward `feedDepth` (`-0.07`).
- `feed`: Applies subtle surface suction to pull the target pellet inward right before gulping, triggers concentric splash ripple + gulp bubbles + audio.
- `dive`: Graceful `1.4–2.9 s` return to deeper dark-olive cruising depth.

Public methods: `setCount(n)`, `getActivePositions()`, `update(...)`, `applyMood(mood, lerp)`, `dispose()`.

### `PelletSystem` (`src/food/PelletSystem.ts`)
Single `InstancedMesh` (capacity `90`) for toasted-tan floating food pellets.
- `scatter(worldX, worldZ, count?)` — Spawns 3–6 pellets (or `1` during finger drag) with staggered `airHeight` so splashes ripple sequentially over ~70–210 ms.
- `consume(pelletId)` — Removes eaten pellet immediately.
- Uneaten pellets drift slowly on subtle circular pond currents, soak/swell slightly, and dissolve after `42 s`.

### `PondFoliage` (`src/foliage/PondFoliage.ts`)
Splits rendering into `surfaceGroup` (Pass 2, crisp on top of water) and `shadowGroup` (Pass 1, refracted on pond bed):
- **Lily pads (`8`):** Edge-clustered with cupped rims, procedural V-notch radial venation textures, two water-lily flowers, and damped spring stem tethers.
- **Autumn leaves (`5` ginkgo + `6` momiji):** Procedurally painted fan-shaped golden ginkgo and 7-lobed crimson/amber maple leaves drifting along slow toroidal pond eddies and nudged by taps/koi wakes.

### `BubbleSystem` (`src/effects/BubbleSystem.ts`) & `PondAudio` (`src/audio/PondAudio.ts`)
- `BubbleSystem.spawnGulpBurst(x, z, intensity)` — Spawns 3–6 pooled translucent ring bubbles that swell and pop in `0.75–1.9 s`.
- `PondAudio` — Web Audio synthesizer unlocked on first pointer gesture (`unlock()`). Generates looping pink-noise ambient garden water hush, upward-chirp water droplet *plips* (`playPelletSplash`), and resonant bubble-cavity + filtered splash *gulps* (`playKoiGulp`) with stereo panning based on pond X coordinate.

---

## 3. Extending the App (Common Tasks)

- **Add a new lighting mood:** Add a key to `MoodId` in `src/types/pond.ts`, add its `MoodPreset` entry to `MOOD_PRESETS` and `MOOD_ORDER` in `src/config/pondConfig.ts` — `HudOverlay` picks it up automatically.
- **Add a new koi variety:** Add the variety name to `KoiVariety` (`src/types/pond.ts`), add its base palette & marking branch in `generateKoiTexture()` (`src/koi/KoiTextureGenerator.ts`), and include it in `DEFAULT_KOI_ROSTER`.
- **Tune realism/feel:** All ripple damping, refraction intensity, koi cruising speeds, feeding distances, and foliage counts live in `src/config/pondConfig.ts`.
