# Cherry Blossom (*Sakura* / 桜) Season — Phased Implementation Roadmap & Director Spec

> **Co-Development Workflow:** **Gemini** acts as **Director** (design, architecture, phase specs, visual review). **Claude Code** acts as **Implementer** (writes & verifies code, captures headless Chromium screenshots for Director/User review, updates docs per the Co-Development Protocol).
>
> **Important:** Implement **one phase at a time** (Director decision **D30** in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md)). Complete the active phase, verify every checklist gate (including **zero regression on the Autumn PR #46 baseline**), update the docs (`docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `README.md` as affected), and pause for Director + User visual review before starting the next phase.

---

## Executive Director Decision: 3 Focused Phases (Not One Go)

Translating the approved Autumn (*kōyō*) visual bar (`docs/review/pr44-portrait.jpg`, `docs/review/phase4g-portrait.jpg`) to Cherry Blossom (*Somei-Yoshino* / *hanami* & *yozakura*) touches four distinct visual crafts: (1) botanical 2D blossom painting + translucent canopy optics + cherry bark, (2) real-life individual petal detachment + lightweight aerodynamics + instanced *hanaikada* surface rafts + sinking petals, and (3) *yozakura* night illumination + mirrored cherry-blossom water reflections + seasonal atmosphere/audio/fauna.

Executing in **3 focused, visually gated phases** (instead of one monolithic PR) guarantees:
1. **Zero visual drop-off vs. Autumn:** Just as Option 2 Phases 4F–4G proved, botanical artwork, backlit translucency (especially keeping pale white/pink petals dimensional instead of clipping to flat white or muddy grey), and 2-layer thin-lens DoF must be verified in enlarged crops before layering airborne flurries and night reflections on top.
2. **Zero regression on the approved Autumn baseline (PR #46):** Every phase explicitly asserts pixel/visual invariance for `season === 'autumn'`.
3. **Clean mobile GPU & VRAM discipline:** Draw calls stay **≤ 115** (in fact *lower* than Autumn once floating & airborne leaves/petals are instanced in Phase S2), cold startup only bakes the **active** season, and live switching leaks **0** geometries/textures.

---

## Visual North Stars

- **Daytime Peak-Bloom *Hanami* Reference:** [docs/review/sakura-reference.jpg](./review/sakura-reference.jpg) (paired side-by-side with [docs/review/option2-reference.jpg](./review/option2-reference.jpg) and [docs/review/pr44-portrait.jpg](./review/pr44-portrait.jpg))
- **Nighttime *Yozakura* (夜桜) Illumination Reference:** [docs/review/sakura-night-reference.jpg](./review/sakura-night-reference.jpg) (paired side-by-side with `Now, 22:00 Night` in [docs/review/pr44-portrait.jpg](./review/pr44-portrait.jpg) and [docs/review/pr44-landscape.jpg](./review/pr44-landscape.jpg))

### Core Aesthetic Principles (Non-Negotiable)
1. **Identical optical language & camera craft:** Same `20°` standing-edge perspective, crystal sunlit jade-teal spring pond water (NEVER dyed pink!), top-right mossy granite boulders & clear refracting bamboo *kakehi*, soft koi shadows, drifting lily pads, pond fauna, and neutral smoked-glass HUD.
2. **True botanical *Somei-Yoshino* (*Prunus × yedoensis*) artistry — never clip-art pink circles:**
   - Overhanging canopy consists of dense, billowy **umbel clusters (*hana-busa* 花房)** of 2–4 five-petaled blossoms on slender dark-crimson/olive pedicels, plump unopened rose-pink buds (*tsubomi*) in dark burgundy calyces, dark purplish-mahogany gnarled cherry boughs with subtle horizontal bark lenticels (*himoku*), and only sparse hints (~12–15%) of tender bronze-olive/spring-green young leaf tips (*wakaba*).
   - Every blossom petal has the authentic **obovate heart contour with a crisp central V-notch (*sakura-kire*)**, subtle 3D concave cup shading, delicate translucent radial veins, pale rose-pink claw fading to luminous shell-pink and porcelain-ivory rim, and a **deep crimson-rose floral cup with radiating stamens & golden-ochre pollen anthers** — those dark rose centers & golden dots are what keep pale blossoms visually crisp and readable even at `2.0–6.6 px` lens blur!
   - **No flat-white blowout & no dirty-grey shadows:** Pale sakura blossoms have ~3× higher diffuse reflectance than crimson maples. Shaded inner canopy layers shift softly toward **velvety dusky rose-lavender / plum-blush** (never muddy grey/black!), and daytime backlight & night glow are calibrated so petals glow translucently under ACES Filmic without clipping to featureless `#ffffff`.
3. **Real-life cherry blossom behavior (*hanafubuki* 花吹雪 & *hanaikada* 花筏):**
   - Unlike autumn (where an entire leaf detaches from a twig), wind shakes loose **individual notched sakura petals (*hanabira*)** directly out of the swaying blossom clusters on the overhanging branches (plus a rare ~5% intact whole 5-petal blossom, and petals drifting in from trees higher above / upwind).
   - Petals fall **buoyantly and slowly** on pure 3D thin-plate aerodynamics (`LeafFlight`, zero scripted sine paths — honoring Contract 9!), catching travelling gusts in poetic staggered **mini-flurries of 3–7 petals** during wind gusts, coming smoothly from creamy lens bokeh into razor-sharp focus at `y = 0`, touching down with feather-light micro-ripples, gathering via gentle meniscus attraction into drifting **flower rafts (*hanaikada*)** that swirl apart around koi wakes / fountain outflow / taps, beading in rain, and eventually turning softly translucent blush-ivory as they soak and sink onto the pond floor.
4. **Authentic Kyoto *Yozakura* (夜桜) at Night — never neon pink:**
   - Inspired by Kyoto Maruyama Park / Kiyomizu-dera: deep velvety midnight ink-indigo water, soft warm moonlit-ivory / whisper-blush overhead lantern light (`0xffe4dc`) above water turning sapphire-indigo (`0x627ad6`) toward the floor, glowing luminous shell-pink & pearl-white blossoms reflected organically across the rippling dark mirror water with warm pearl-champagne sky gaps — while koi swim visibly **beneath** the reflections with pure crisp whites and clean unstained skin (Contract 7).

---

## Phase Overview

| Phase | Scope | Visual Review Gate | Status |
| :--- | :--- | :--- | :--- |
| **Phase S1** | **Season State & HUD Switcher, Botanical *Somei-Yoshino* Blossom Paintings, Overhanging Cherry Canopy (DoF, Cherry Bark, Sway, Backlight, Dappled Shade), Spring Lily Pads & Spring Baked Floor** | Enlarged left-bank crops & full Portrait/Landscape Clear Noon against `sakura-reference.jpg` + Autumn pixel-invariance check + HUD fit check (`320×568` & `667×375`) | **Approved (D31; fold `clusterCountTarget: 190` into S2)** |
| **Phase S2** | **Real-Life Cherry Petal Shedding (*Hanafubuki*), Instanced Airborne & Floating Petals/Leaves, Lightweight Petal Aerodynamics, *Hanaikada* Floating Rafts, Petal Rain Wetness, Translucent Sinking Petals & Unified Real-World Thin-Lens DoF** | Multi-frame gust flurry sequence, unified thin-lens DoF & monotonic hand-over audit, *hanaikada* floating rafts, Rain & sunken petals in Portrait & Landscape + draw-call (`≤ 115`) & zero-leak toggle check | **Approved (D32; fold D33, D34 & stateless blur revert into S3)** |
| **Phase S3** | ***Yozakura* (夜桜) Night Illumination, Mirrored Sakura Water Reflections (Day, Dark Days & Night), Spring Atmosphere Polish, Seasonal Audio/Fauna (*Suzumushi* & Spring Dragonflies) & Full Live-Switch / GPU-Restore Verification** | Full weather/time matrix (`Clear`, `Overcast`, `Rain`, `Storm`, `Sunset`, `Evening`, `Night`) in Portrait & Landscape against `sakura-night-reference.jpg` + `pr44-*` + GPU crash/restore & 6× toggle memory audit | **Approved (D35; D36 fix applied, open as PR #47, waiting for the User's phone test)** |

---

## Phase S1 Specification — Season Architecture, HUD Switcher, Botanical Cherry Blossom Artwork & Overhanging Sakura Canopy

### Objective
Build the clean, zero-leak `PondSeason = 'autumn' | 'sakura'` foundation and HUD Season switch, keep `autumn` **100 % visually unchanged**, and deliver the complete, museum-grade **overhanging *Somei-Yoshino* cherry blossom canopy**, fresh spring lily pads, and spring baked pond bed — proving botanical craft, optical DoF parity, backlit glow, cherry bark, and natural travelling wind sway in Clear daylight before Phase S2 introduces petal-shedding physics.

### Strict Scope Lock for Phase S1
- **DO implement in Phase S1:**
  - `PondSeason` type, `EnvironmentSettings.season` persistence, `PondEngine.setSeason()`, and compact HUD Season switcher (`HudOverlay.ts`, `main.css`).
  - `src/foliage/sakuraTexture.ts`: all 7 botanical canopy cherry-blossom cluster/bud canvases (plus the 5 loose petal/blossom canvases ready for S2, OR placeholder-clean separation — see Step 4 below; in S1, while floating/falling autumn leaves are swapped out in Sakura mode, S1 may either keep S2's full petal aerodynamics/instancing out and use the new painted sakura petals on the existing `FallingLeaves`/`PondFoliage`/`SinkingLeaves` paths as a clean temporary bridge with zero autumn maple/ginkgo leaves visible in Sakura mode, OR pause maple/ginkgo in Sakura — **better:** wire the new painted sakura petal/blossom textures cleanly into the existing foliage arrays in S1 so switching to Sakura immediately shows ZERO autumn maple/ginkgo leaves anywhere on the pond, while keeping all instancing, *hanafubuki* gust shedding, lightweight petal flight physics, *hanaikada* rafts, and feather-light micro-ripples strictly scoped to **Phase S2**!).
  - `OverhangingBranches.ts`: full Sakura overhanging canopy (7 blossom-cluster variants, gnarled dark cherry bark with horizontal lenticels, cool-rose inner canopy shading, sakura backlit translucency tint, sakura dappled floor shade, identical 2-layer DoF & travelling wind sway, live `setSeason()` rebuild with clean GPU disposal).
  - `PondFoliage.ts`: fresh spring lily pad paintings (no autumn-bronze decay) in Sakura mode, live `setSeason()` texture swap without moving/resetting drifting lily pads!
  - `PondBed.ts`: `uSeason` uniform in `STATIC_FLOOR_FRAGMENT` so spring silt replaces baked autumn maple/ginkgo floor leaves with subtle sparse silt-dusted pale blush/ivory fallen petals, re-baked via `floorBakeDirty`.
- **Do NOT implement in Phase S1 (saved for S2 & S3):**
  - **Do NOT** refactor `FallingLeaves` or floating leaves into `InstancedMesh`, change `LeafFlight` aerodynamics, add *hanafubuki* petal detachment from blossom clusters, or add *hanaikada* petal gathering yet (Phase S2).
  - **Do NOT** change `WaterSurface.ts` `gardenLight()`, `gardenAboveTexture.ts`, `PondAtmosphere.ts` night *yozakura* lighting, `overheadLightGlsl.ts`, `PondAudio.ts`, or `PondFauna.ts` yet (Phase S3).
  - **Do NOT** touch `KoiSystem`, `KoiMaterial`, `JapaneseFountain`, `PondHabitat`, `PondRocks`, `ShorelineBoulders`, `WaterPlants`, `RippleSimulation`, `WaterWaves`, `PelletSystem`, `WeatherEffects`, or `PondStatusBar`.

---

### Exact Implementation Steps (Phase S1)

#### 1. Season Type & Settings — `src/types/pond.ts`
- Export:
  ```ts
  /** Active garden season theme: peak-kōyō autumn or Somei-Yoshino cherry blossom spring. */
  export type PondSeason = 'autumn' | 'sakura';
  ```
- Extend `EnvironmentSettings`:
  ```ts
  export interface EnvironmentSettings {
    readonly timeMode: 'live' | 'custom';
    /** Custom local time in decimal hours [0, 24). */
    readonly customTimeHours: number;
    readonly weatherMode: 'live' | 'custom';
    readonly customWeather: WeatherCondition;
    /** Active seasonal theme (independent of Live Local Time & Weather sync). */
    readonly season: PondSeason;
  }
  ```

#### 2. Central Sakura Config — `src/config/pondConfig.ts`
Add `sakura` configuration blocks alongside existing autumn settings (never mutating any autumn constant!):
- Under `POND_CONFIG.foliage`:
  ```ts
  /**
   * Overhanging Somei-Yoshino cherry blossom canopy overrides (shares `branches` height range,
   * 2-layer bokeh curve `blurRadiusPx`, reach limits, and travelling wind physics).
   */
  sakuraBranches: {
    /** Total blossom clusters across all 7 boughs (1 InstancedMesh draw call, matching Autumn's density). */
    clusterCountTarget: 220,
    /** Cluster scale (× LEAF_PLANE_SIZE) for main flower sprays vs smaller bud/spur sprays. */
    clusterScaleMin: 0.84,
    clusterScaleMax: 1.14,
    spurScaleMin: 0.62,
    spurScaleMax: 0.84,
    foregroundScale: 0.78,
    landscapeScale: 1.46,
    /**
     * Calibrated lower than Autumn's 0.30 because pale white/pink petals have ~3× higher
     * reflectance than crimson maples: keeps petals luminous without clipping to flat white.
     */
    backlitTranslucency: 0.19,
    /** Warm-cool sunlit sakura transmission tint (never turns white blossoms orange/yellow). */
    backlightTint: [1.08, 0.94, 0.99] as readonly [number, number, number],
    /** Inner canopy shading depth (blends toward velvety rose-lavender instead of neutral grey). */
    canopyShadeMax: 0.44,
    /** Soft inner-shadow tint for shaded under-clusters (keeps clouds rosy, never muddy grey). */
    shadeTint: [0.64, 0.46, 0.56] as readonly [number, number, number],
    /** Translucent blossoms cast slightly airier dappled sun shade than dense maple leaves. */
    shadowOpacityMax: 0.42,
    /** Dark purplish-mahogany cherry bark tones & subtle horizontal lenticel contrast. */
    barkDark: [0.026, 0.015, 0.018] as readonly [number, number, number],
    barkLight: [0.098, 0.060, 0.066] as readonly [number, number, number],
    lenticelTint: [0.19, 0.13, 0.135] as readonly [number, number, number],
    lenticelStrength: 0.42,
  },
  ```
- Export a tiny `SEASON_OPTIONS` metadata array (mirroring `WEATHER_OPTIONS` / `TIME_PRESETS`):
  ```ts
  export const SEASON_OPTIONS: ReadonlyArray<{
    readonly id: PondSeason;
    readonly label: string;
    readonly jpLabel: string;
  }> = [
    { id: 'autumn', label: 'Autumn', jpLabel: '紅葉' },
    { id: 'sakura', label: 'Sakura', jpLabel: '桜' },
  ];
  ```

#### 3. Season Orchestration & Persistence — `src/core/PondEngine.ts`
- In `loadEnvironmentSettings()`: default `season: 'autumn'`; validate `parsed.season === 'sakura' ? 'sakura' : 'autumn'` so existing saved settings upgrade cleanly without resetting anything.
- Pass `this.envSettings.season` into `PondBed` (or call `this.pondBed.setSeason(season)` on init) and `PondFoliage` constructor so **ONLY the active season's textures are baked on startup** (zero doubled startup time or VRAM!).
- Add public getter `public get season(): PondSeason { return this.envSettings.season; }` and public method:
  ```ts
  public setSeason(season: PondSeason): void {
    if (season === this.envSettings.season) return;
    this.envSettings = { ...this.envSettings, season };
    this.saveEnvironmentSettings();
    this.pondBed.setSeason(season);
    this.foliage.setSeason(season, this.targetAtmosphere);
    this.atmosphereDirty = true;
    this.refreshAtmosphere(true);
  }
  ```
- **Invariant:** `resetToLive()` MUST preserve `this.envSettings.season` (only resets `timeMode: 'live'` and `weatherMode: 'live'`). `setMood()` MUST also preserve `this.envSettings.season`.

#### 4. Botanical Cherry Blossom Painting Module — `src/foliage/sakuraTexture.ts` *(new file)*
Follow the **exact 2D painting craft and pure-JS principles** of `src/foliage/leafTexture.ts` (`256×256` canvases, seeded `createRng`, `strokeTapered`, `curvePoints`, zero `ctx.filter`, zero external images, Contract 13 memory-backed textures via `createLeafTextureFromCanvas` / `createBokehLeafTexture` / `createLeafArrayTexture`):

Implement two cleanly separated painters:

##### A. Canopy Blossom Cluster Painter — `paintSakuraClusterCanvases(): HTMLCanvasElement[]` (returns **7 canvases**, matching Autumn's exact `7 × 4 = 28` bokeh array layer count!)
Helper primitives inside `sakuraTexture.ts`:
- **`paintSakuraPetal(ctx, cx, cy, angle, length, width, palette, cupLight, rng)`**:
  - Draws one true *Somei-Yoshino* obovate petal radiating from `(cx, cy)` along `angle`: narrow tapered base (*claw*), gently swelling rounded shoulders, and a **distinct organic central V-notch (*sakura-kire*)** at the tip (softened via polygon smoothing passes like `paintGinkgoLeafCanvas` so no sharp digital corners exist).
  - Fills with radial/linear pigment gradient from `palette.claw` (soft rose-pink base) → `palette.mid` (translucent shell-pink) → `palette.rim` (luminous porcelain-ivory edge).
  - Clips to the petal and paints:
    1. **3D concave cup relief**: directional highlight on the sunlit petal half (`rgba(255, 250, 252, ...)`), gentle cool-rose shadow tucked into the concave inner cup and shaded flank (`rgba(168, 92, 122, ...)`).
    2. **Fine translucent branching veins**: 5–7 ultra-delicate curved lines fanning from claw to rim (`rgba(210, 124, 152, 0.14)` paired with pale highlight stroke).
    3. **Soft translucent edge definition**: subtle `1.4 px` rose-blush rim stroke so overlapping white/pale petals clearly separate against one another even at `2.0–3.4 px` lens blur!
- **`paintSakuraFlower(ctx, cx, cy, radius, tiltScaleY, tiltAngle, palette, rng, showCalyx)`**:
  - Optionally paints the dark burgundy-crimson 5-lobed calyx (*gaku* `#5c2230`) & slender olive-crimson pedicel peeking behind tilted/3/4 flowers.
  - Draws **5 overlapping notched petals** around `(cx, cy)` with subtle organic angle/length jitter (`±6%`), soft inter-petal drop shadows where one petal overlaps its neighbor, and gentle foreshortening (`scale(1, tiltScaleY)`) for 3/4-angled flowers.
  - Paints the **botanical floral center (*shibe*)**:
    - Deep crimson-rose recessed floral cup/throat (`#882644` → `#c95a7e` radial gradient) — critical visual anchor!
    - 14–18 delicate radiating hair-thin filaments (`rgba(255, 224, 232, 0.72)`) tipped with tiny warm golden-ochre/amber pollen anthers (`#e8b854` with subtle dark shadow dot beneath each) + a pale sage-cream central pistil tip.
- **`paintSakuraBud(ctx, cx, cy, angle, size, rng)`**:
  - Plump teardrop unopened *tsubomi* bud in rich rose-pink (`#d45d82` → `#f2a8c0`) cradled at its base by a crisp 5-pointed dark burgundy-olive calyx (`#5a2630` → `#6e3c36`) on a slender curved pedicel.
- **`paintYoungSakuraLeaf(ctx, cx, cy, angle, length, rng)`**:
  - Small folded elliptical serrated spring cherry leaf (*wakaba*) in warm copper-olive / fresh spring green (`#7a8d46` center, `#9a5c44` young bronze-rose tip) with a fine pale midrib — used **sparingly** only in Variant 4!

Now paint the **7 distinct `256×256` Canopy Variants** (every cluster's pedicel bundle meets the spur base at `(cx, size * 0.90)` so `STEM_END = 0.44` attaches cleanly to the cherry twig!):
1. **Variant 0 (Hero Sunlit 3-Blossom *Hana-busa*):** 3 open blossoms (1 large face-on hero + 2 overlapping 3/4 blossoms) on fine dark-crimson pedicels; porcelain-blush palette (`claw: '#eb94b0'`, `mid: '#fce2eb'`, `rim: '#fff8fa'`).
2. **Variant 1 (Lush 4-Blossom Full-Bloom Bouquet + Bud):** 3 overlapping open blossoms (front bright + back slightly cooler blush) + 1 plump rose bud emerging outward; soft sakura pink palette (`claw: '#df7b9d'`, `mid: '#f8d0df'`, `rim: '#fff2f6'`).
3. **Variant 2 (Airy Tip Spray — 2 Tilted Blossoms + 2 Plump Buds):** lighter, gracefully extended spray showing dark crimson calyces, curved pedicels, 2 angled blossoms and 2 rose-pink buds — gives airy natural silhouette at outer branch tips just like `sakura-reference.jpg`.
4. **Variant 3 (Shaded Inner-Canopy Backing Cluster — `BACKING_SAKURA = 3`):** fuller 4-blossom cluster painted in **cooler, deeper velvety dusky-rose & shaded orchid-blush tones** (`claw: '#9e4d6c'`, `mid: '#cfa0b3'`, `rim: '#e6c6d4'`, deep plum-crimson centers `#662038`), hanging behind the sunlit clusters (`BACKING_HANG`) to provide lush rosy 3D canopy volume without black holes!
5. **Variant 4 (Twin Blossom + Sparse *Wakaba* Young Leaf Tip):** 2 crisp sunlit blossoms tucked beside 1–2 tiny folded copper-olive spring leaf tips (used on ~12–15 % of twigs near the bank/lower boughs for natural botanical contrast).
6. **Variant 5 (Porcelain-White Sun-Kissed Twin Blossom):** 2 bright, delicately overlapping near-white blossoms (`claw: '#f2b0c4'`, `mid: '#fff0f5'`, `rim: '#ffffff'`) with crisp rose-gold stamens — adds sparkling highlights along sunlit upper boughs.
7. **Variant 6 (Rosy Bud & Half-Open Spur Cluster):** 1 half-open cupped sakura flower + 3 plump rich-rose *tsubomi* buds in dark burgundy calyces — used on short spurs and foreground corner sprigs so the creamy bokeh corners carry rich warm rose tones instead of washing out to flat white!

##### B. Individual Shedding Petal & Rare Blossom Painter — `paintSakuraLooseCanvases(): { petal: HTMLCanvasElement[]; blossom: HTMLCanvasElement[] }`
- **`petal` (4 variants, `256×256`, centered nicely on the plane with stem/claw toward `+y` bottom so orientation matches `LEAF_PLANE_SIZE`):**
  - Each draws ONE macro-quality single notched *hanabira* petal filling ~62 % of the canvas height (so at petal world scales it remains crisp with zero clipping and generous alpha margin for mipmaps/bokeh):
    1. Porcelain Blush (`#e892ae` → `#fde2ec` → `#fff7fa`)
    2. Soft Sakura Pink (`#dc7b9c` → `#f6c2d4` → `#fce8f0`)
    3. Sunlit Ivory-Cream (`#ebb0be` → `#fae3ea` → `#fffaf8`)
    4. Deep Rose-Blush (`#cc6586` → `#ec9db8` → `#f7cedc`)
  - Painted with authentic 3D concave boat-cup shading, delicate central *sakura-kire* V-notch, subtle longitudinal translucent veins, and slightly asymmetric natural curves per variant.
- **`blossom` (1 variant, `256×256`):**
  - One crisp, intact 5-petaled fallen cherry blossom face-on with deep crimson-rose floral throat and tiny golden stamens (matches the occasional intact floating flower near the lily pads in `sakura-reference.jpg`).

#### 5. Shared Canopy Backlight Tint — `src/foliage/leafTexture.ts`
- Extend `CanopyLightUniforms` with `uCanopyTint: { value: THREE.Vector3 }` (initialized to Autumn's `(1.22, 0.86, 0.56)` so Autumn is bit-for-bit identical!).
- Update `CANOPY_LIGHT_GLSL`:
  ```glsl
  uniform vec3 uCanopySun;
  uniform vec3 uCanopyTint;

  vec3 canopyBacklight(vec3 albedo, vec2 plane, vec3 n, float shade) {
    vec3 through = pow(max(albedo, vec3(0.001)), vec3(0.75)) * uCanopyTint;
    float thin = 0.65 + 0.55 * min(length(plane), 0.6);
    return uCanopySun * through * (thin * shade * (0.55 + 0.45 * (0.5 + 0.5 * n.y)));
  }
  ```

#### 6. Overhanging Cherry Blossom Branches — `src/foliage/OverhangingBranches.ts`
Preserve **100 % of Contract 10** (left margin only, 2 flat depth layers `y 3.85–4.35` & `y 6.6–6.85`, mid-left boulder window `v -0.22..0.14`, reach limits `50%` portrait / `24%` landscape, `easeInward()`, `canopyBlurPxAt()` single DoF curve, irregular travelling wind via `windAt()` + `wander()` + critically damped `follow()`, 3 draw calls total):
- **Season-aware bough composition (`BOUGHS_AUTUMN` unchanged vs `BOUGHS_SAKURA`):**
  - Keep the exact same 7-bough 2-layer architecture (5 sweeping boughs + 2 foreground corner sprigs, keeping the mid-left boulder window clear!) so the visual rhythm, framing, and open feeding pool match `sakura-reference.jpg` and `pr44-*` in both portrait and landscape!
  - In `BOUGHS_SAKURA`:
    - Upper cascade (boughs 0 & 1): lush overhanging cherry boughs richly weighted toward Variants 0, 1, 2, 5 + backing Variant 3 (`~18%`) + a delicate touch of Variant 6 buds & Variant 4 (~8% near the bank).
    - Lower-left boughs (boughs 2, 3, 4): sweeping & spurred cherry branches (Variant 0/1/2/5/6 + backing Variant 3 + ~14% Variant 4 subtle *wakaba* accents) nestled naturally around the lower-left boulders just like `sakura-reference.jpg`.
    - Foreground corner sprigs (boughs 5 & 6): creamy bokeh top-left & bottom-left blossom & bud sprigs (richer pink Variants 1, 6, 0 so foreground bokeh glows warm translucent blush instead of bland white!).
    - Give cherry boughs slightly more organic cherry-branch gnarl (`0.026` vs `0.018` in `layOut()` when `season === 'sakura'`) so gnarled dark cherry limbs peek gracefully between the sunlit blossom clusters as in `sakura-reference.jpg`!
- **Cherry Bark in `WOOD_FRAGMENT`:**
  - Add uniforms `uBarkDark`, `uBarkLight`, `uLenticelTint`, `uLenticelStrength` to `woodMaterial`:
    - Autumn: `(0.030, 0.019, 0.014)`, `(0.112, 0.076, 0.054)`, `uLenticelStrength = 0.0` (100% identical!).
    - Sakura: `POND_CONFIG.foliage.sakuraBranches.barkDark/barkLight/lenticelTint/lenticelStrength`. Compute subtle horizontal lenticel bands across `vStrand.x` gated by `smoothstep(0.010, 0.018, radius)` and softened by blur (`1.0 / (1.0 + blur / max(radius, 0.005))`) so thicker cherry boughs show authentic transverse lenticels while blurred fine twigs remain velvety smooth.
- **Rosy Inner Canopy Shade in `LEAF_FRAGMENT`:**
  - Add uniform `uShadeTint` (`vec3(0.0)` in Autumn → keeps exact `color * vShade`; `sakuraBranches.shadeTint` in Sakura):
    ```glsl
    vec3 shadeFactor = mix(vec3(vShade), mix(uShadeTint, vec3(1.0), vShade), uSeason);
    vec3 color = (albedo * light + glow + sheen) * shadeFactor;
    ```
    Notice when `uSeason == 0.0` this reduces identically to `(albedo * light + glow + sheen) * vShade` (zero Autumn change!), while in Sakura shaded inner clusters glide smoothly into velvety dusty rose-lavender!
- **Live `setSeason(season, leafCanvases, atm)`:**
  - Cleanly disposes old `leafTexture` and `shadowTexture`, rebuilds `createBokehLeafTexture(canvases, CFG.blurRadiusPx)` and `createCanopyShadowClusterTexture(shadowSource, CFG.shadowBlurPx)`, re-populates `boughs/twigs/leaves` (or re-assigns foliage species/scales/backing & re-runs `layOut()`, `writeStrandAttributes()`, `pose()`, `sortLeaves()`, `writeInstances()`, ensuring GPU buffer sizes handle the max count cleanly with zero leaks!), updates lighting/bark uniforms, and re-applies `applyMood(atm)`.
  - **Double-check:** `leafMesh`, `woodGeometry`, and `shadowMesh` buffer capacities must fit `max(autumnCount, sakuraCount)` (or be cleanly disposed & recreated on season switch — disposing & recreating is totally fine if every old `BufferGeometry`, `DataArrayTexture`, `DataTexture`, and `InstancedMesh` is explicitly disposed; verify `renderer.info.memory` stays constant across repeated switches!).

#### 7. Spring Lily Pads & Clean Seasonal Bridge in `PondFoliage.ts`
- **Lily pads (`paintLilyPadCanvas`):**
  - Autumn: keep `paintLilyPadCanvas(false)` & `paintLilyPadCanvas(true)` 100% unchanged!
  - Sakura (Spring): paint two fresh spring variants (`springFresh` & `springTender`) — bright, dewy young jade/emerald greens (`#92bc68` → `#699648` → `#497434`, soft fresh olive-green outer rim `rgba(74, 112, 46, 0.30)`, zero dead autumn-bronze blotches!).
  - On `PondFoliage.setSeason(season, atm)`:
    - Swap lily pad textures in place on each existing `pad.pools.material.map` (disposing old pad textures!) while keeping every pad's live `x, z, velX, velZ, yaw, rocking` intact — pads never teleport on a season toggle!
    - Rebuild `LeafWetness` drop map cleanly for the new season's canvases (disposing the old `uDropMap`!).
    - In Phase S1, swap loose leaf canvases/textures/materials & sunken leaf texture to the newly painted Sakura petals/blossoms (and clear/respawn current floating & sunken leaves cleanly into the active season so zero maple/ginkgo leaves ever float under cherry branches!). *Phase S2 will then upgrade floating/airborne leaves to instanced rendering + real-life petal shedding + lightweight petal flight + hanaikada rafts.*
    - Update `LeafKind` cleanly so TypeScript stays strictly typed across both seasons (e.g. `export type LeafKind = 'ginkgo' | 'momiji' | 'sakuraPetal' | 'sakuraBlossom';` or a clean `SeasonalFoliageAsset` mapping).

#### 8. Spring Pond Bed Silt Bake — `src/pond/PondBed.ts`
- Add `uSeason: { value: 0.0 }` to `staticFloorMaterial.uniforms`.
- In `STATIC_FLOOR_FRAGMENT`, keep `sunkenLeaf()` 100% unchanged when `uSeason < 0.5`. When `uSeason >= 0.5`, paint sparse, subtle, tiny waterlogged spring petals (`sunkenPetal()`, smaller scale `L = 0.075..0.115`, soft notched oval silhouette, muted silt-dusted cream/dusty-blush albedo `vec3(0.24, 0.17, 0.18)` .. `vec3(0.29, 0.23, 0.22)`, blended gently at `0.42` alpha so they read as quiet real floor detritus rather than bright pink confetti!).
- Add `public setSeason(season: PondSeason): void`: updates `uSeason.value` (`season === 'sakura' ? 1.0 : 0.0`) and sets `this.floorBakeDirty = true`.

#### 9. Compact Season Switcher in HUD — `src/ui/HudOverlay.ts` & `src/styles/main.css`
- Keep the serene pond canvas 100% unobstructed: **do NOT add a 3rd floating button on the water.**
- Inside `#pond-settings-panel`, add a clean single-row **Season** control (`hud-season-row`, matching `hud-koi-row`'s compact height):
  - Left: `<span class="hud-panel__label">Season</span>`
  - Right: 2-segment smoked-glass pill group (`#btn-season-autumn` and `#btn-season-sakura`), each with a crisp `13×13` monochrome inline SVG icon (stylized maple leaf for Autumn, delicate 5-petal notched cherry blossom for Sakura — NO platform-inconsistent emoji!) + concise label (`Autumn` / `Sakura`).
  - Active Autumn chip uses existing warm amber highlight (`--accent-warm`); active Sakura chip uses subtle refined sakura blush (`#f6c4d4`, soft `rgba(246, 196, 212, 0.20)` fill, `rgba(246, 196, 212, 0.48)` border).
- **Responsive fit (strict contract!):**
  - In landscape (`@media (orientation: landscape) and (max-height: 540px)`), update `grid-template-areas` to:
    ```css
    grid-template-areas:
      'live weather'
      'time weather'
      'season koi';
    ```
    so Season and Koi School sit cleanly side-by-side on the bottom row with **0 px added panel height**!
  - In compact upright phones (`320 × 568`), keep total panel height fitting cleanly without scroll (same or better than current HUD contract).

---

### Phase S1 Verification Checklist (Required Before Pausing for Director Review)
1. **Build & Types:** `npm run typecheck` and `npm run build` pass cleanly with zero warnings/errors.
2. **Autumn Zero-Regression Check:** Capture `Autumn 12:45 Clear` (Portrait & Landscape) and verify pixel/visual identity against `docs/review/pr44-portrait.jpg` / `pr44-landscape.jpg` (diff report!).
3. **Sakura Visual Review Sheets (`docs/review/sakura-s1-portrait.jpg` & `docs/review/sakura-s1-landscape.jpg`):**
   - Portrait sheet: side-by-side of `docs/review/sakura-reference.jpg` vs live `Sakura 12:45 Clear`, PLUS **enlarged crops of the upper-left and lower-left overhanging cherry boughs** (exactly like `phase4g-portrait.jpg`!) showing:
     - 5-petaled notched blossom geometry, crimson-rose floral centers & golden anthers, buds, sparse *wakaba* accents
     - Gnarled dark cherry bark + subtle horizontal lenticels
     - Silky 2-layer bokeh (`2.0–2.6 px` sweeping boughs, `5.8–6.3 px` foreground corner sprigs, zero random blur mixing)
     - Rosy inner-canopy shadow depth (zero flat grey/black blobs, zero blown-out white clipping)
     - Open mid-left boulder window & fresh spring-green lily pads & spring baked silt floor
   - Landscape sheet: full `Sakura 12:45 Clear` + enlarged left-bank crop verifying `≤ 24 %` storm canopy reach (`≤ 50 %` portrait).
   - HUD panel screenshot (`docs/review/sakura-s1-hud.jpg`): open settings panel on `390×844`, `320×568`, and `667×375` confirming Season switcher legibility and zero unwanted overflow.
4. **Live Toggle & Leak Check:** Toggle Autumn → Sakura → Autumn → Sakura (6 switches) in headless Chromium: `renderer.info.memory.geometries` and `textures` return to exact baseline; `0` console errors; drifting lily pads keep their positions across switches; `localStorage` persistence restores Sakura directly on reload with zero autumn flash.
5. **Startup & Switch Timing:** Report startup bake time in Autumn vs Sakura and single-switch latency in headless Chromium.
6. **Docs:** Update `docs/PROGRESS.md` and post Phase S1 report + numbered decisions in `docs/DIRECTOR_CHANNEL.md`. **Pause for Director review before starting Phase S2.**

---

## Phase S2 Specification — Real-Life Cherry Petal Shedding (*Hanafubuki*), Instanced Petals, *Hanaikada* Rafts, Sinking Petals & Unified Real-World Thin-Lens DoF

> **Gate:** **UNLOCKED (D31, 2026-12-25)** — Phase S1 is `APPROVED` in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md). Fold `foliage.sakuraBranches.clusterCountTarget: 220 → 190` and the **Unified Real-World Thin-Lens DoF** specification below into Phase S2 (keep baked floor petals at `0.42`, current blossom palettes, and all three approved S1 spec additions). Pause for Director review before Phase S3.

### Objective
Deliver authentic, breathtaking real-life cherry blossom behavior — **individual notched petals blown straight off the overhanging cherry blossoms by travelling gusts**, fluttering buoyantly through thin-lens bokeh on true plate aerodynamics, landing with feather-light micro-ripples, gathering into living **flower rafts (*hanaikada*)** that swirl apart around koi and splashes, catching raindrops, and soaking gently to the pond floor — while **unifying all DoF systems onto one physically truthful thin-lens camera** (canopy leaves/clusters, cherry/maple wood, airborne leaves/petals, and dragonflies) and **reducing draw calls** via instanced rendering so even a full 14-petal *hanafubuki* flurry + 44 floating petals stays well within mobile GPU budgets.

### Strict Scope Lock for Phase S2
- **DO implement in Phase S2:**
  - **D31 Phase S1 tweak:** Lower `POND_CONFIG.foliage.sakuraBranches.clusterCountTarget` from `220` → `190`.
  - **Unified Real-World Thin-Lens DoF (both Autumn & Sakura):**
    - `src/utils/lens.ts` & `src/config/pondConfig.ts`: single tilted thin-lens CoC `lensBlurAt(bounds, y, z)` (`lensAperture ≈ 0.040`) measured along the camera's true tilted optical axis (`zOpt`), with `sharpDepth = waterNearZ - focusDepth` so every water landing reaches `0` blur monotonically with zero pop and `cameraTiltDeg = 0` reduces identically to the vertical formula.
    - `src/foliage/OverhangingBranches.ts` & `src/foliage/leafTexture.ts`: scale-compensated per-leaf bokeh tier lookup (`rPx = (worldBlur / (LEAF_PLANE_SIZE * leaf.scale)) * (BOKEH_BLUR_UNIT * BOKEH_LEAF_INSET)`) against non-uniform geometric baked tiers spanning `~1.0–14.8 px` (all within `BOKEH_LEAF_INSET = 0.72`'s `17.92 px` margin); wood reads `lensBlurAt(bounds, y, z)` directly in world units (no `woodBlurMatch` / `foregroundScale` blur distortion).
    - `src/fauna/DragonflyView.ts` & `src/fauna/Dragonflies.ts`: DoF physics unification only — pass `(bounds, pos.y, pos.z)` to `lensBlurAt`, project circular bokeh onto the horizontal quad (`1 / |view.y|` along view azimuth), raise `fauna.dragonflies.lensShare` to `1.0` (single physical lens parity), and cap max dragonfly hover height near the foreground bokeh layer (`~y ≤ 6.2–6.8`) so thin bodies stay gracefully readable instead of dissolving inches from the lens. *(Do NOT alter dragonfly colour livery or frog audio — those stay in Phase S3.)*
  - `OverhangingBranches.ts`: realistic **blossom-to-petal detachment** in Sakura mode (wind-weighted cluster selection, petal launch offset onto an outer flower face inside the cluster, live cluster velocity/shade hand-over, gentle cluster thinning & re-blooming instead of punching a giant empty hole on the first petal, live travelling gust trigger callback/signal for *hanafubuki* petal flurries!).
  - `leafFlight.ts`: parameterized `FlightProfile` (pure 3D thin-plate aerodynamics — zero scripted paths!) with dedicated lightweight **Sakura Petal** profile (`flatFallSpeed: 0.62`, `gravity: 1.9`, `windGain: 1.85`, wider landscape glide, livelier flutter/spiral) and rare **Whole Blossom** profile, keeping Autumn's profile 100 % identical!
  - `FallingLeaves.ts`: upgrade airborne rendering to **depth-bucketed `InstancedMesh`es (`nearWater 13`, `belowCanopy 25`, `aboveCanopy 31`, hidden when empty)** sharing a single `DataArrayTexture` + adaptive `8/16`-tap Vogel-disc bokeh shader with **true circular aperture projection** (`1 / |view.y|` along view azimuth, sized into quad `extent`), exact `lensBlurAt(bounds, y, z)` with `blurCarry` removed (zero detachment jump, strictly monotonic sharpening), whole-blossom ratio lowered to `~5 %`, and upper-air sakura spawns capped below the extreme near-lens greyish-veil zone (`~y ≤ 8.0–8.5`). Supports `maxAirborne = 14` in Sakura (and `5` in Autumn) in **≤ 3 draw calls total** (down from 5)!
  - `PondFoliage.ts`:
    - Upgrade floating leaves/petals to **1 single `InstancedMesh` draw call** using `DataArrayTexture` (saving 10–17 draw calls in Autumn and rendering up to 44 floating sakura petals in 1 draw call!).
    - Exact multi-circle collision silhouettes `SAKURA_PETAL_SHAPE` & `SAKURA_BLOSSOM_SHAPE` fitted tightly to `sakuraTexture.ts`'s painted contours.
    - Subtle **capillary meniscus attraction (*hanaikada* flower rafts)** between nearby floating sakura petals (`petalGatherReach`, `petalGatherPull`, strictly velocity-damped and overridden by koi wakes, fountain outflow, and finger taps!).
    - Feather-light petal touchdown ripples (`contactSplash` strength ~`0.008`, short `durationScale: 0.38`, minimal flop).
    - Raindrop catching/beading (`LeafWetness`) mapped seamlessly across canopy clusters → airborne petals → floating petals!
  - `SinkingLeaves.ts` & `sunkenLeafMotion.ts`: season-aware `uSeason` soak tint (translucent pale blush-ivory instead of dark autumn brown), lighter petal sinking parameters, higher sakura capacity (`maxLeaves: 36`, `restingAtStart: 10`), still **1 draw call**.
- **Do NOT implement in Phase S2 (saved for Phase S3):**
  - **Do NOT** change `WaterSurface.ts`, `gardenAboveTexture.ts`, `PondAtmosphere.ts` night lighting, `overheadLightGlsl.ts`, `PondAudio.ts`, or seasonal fauna livery/behaviour (`PondFauna.setSeason()`, spring dragonfly colours, frog calling).

### Unified Real-World Thin-Lens DoF Math Blueprint
1. **Single tilted optical-axis CoC (`src/utils/lens.ts`):**
   ```ts
   export function lensBlurAt(bounds: PondBounds, y: number, z = pondFrustumCenterZAtY(bounds, y)): number {
     const { lensAperture, focusDepth } = LENS;
     const focusDist = Math.hypot(bounds.cameraY, bounds.cameraZ);
     const zOpt =
       ((bounds.cameraY - y) * bounds.cameraY + (bounds.cameraZ - z) * bounds.cameraZ) / focusDist;
     const waterNearZ =
       (bounds.cameraY * bounds.cameraY + (bounds.cameraZ - bounds.bottomZ) * bounds.cameraZ) /
       focusDist;
     const sharpDepth = Math.max(waterNearZ - focusDepth, 0.5);
     return lensAperture * THREE.MathUtils.clamp((sharpDepth - zOpt) / sharpDepth, 0, 1);
   }
   ```
   - `lensAperture ≈ 0.040` world units ($\approx f/2.8$ standing pond camera): sweeping boughs (`y = 4.10`) render at **`1.11 CSS px`** (top-left, farther) → **`1.86 px`** (mid) → **`2.57 px`** (bottom-left, closer); foreground corner sprigs (`y = 6.75`) render at **`5.3–7.9 CSS px`**; every point on `y = 0` stays `0.00 px` (water-edge real CoC is `< 0.5 px`, well inside depth of field, and `y = -2.65` refracted floor CoC is `< 0.6 px`).
   - Reduces identically to `(y - focusDepth) / (cameraY - focusDepth)` when `cameraTiltDeg = 0` (Contract 1).
2. **Scale-compensated canopy tiers (`OverhangingBranches.ts` + `leafTexture.ts`):**
   - Replace the linear height-only tier lookup in `sortLeaves()` with a world-blur-to-texel-radius lookup:
     `rPx = (lensBlurAt(bounds, leaf.pos.y, leaf.pos.z) / (LEAF_PLANE_SIZE * leaf.scale)) * (BOKEH_BLUR_UNIT * BOKEH_LEAF_INSET)`.
   - Bake non-uniform geometric tiers `blurRadiusPx` covering the full span across all leaf/cluster scales in both orientations (e.g. `[1.0, 2.2, 4.4, 8.4, 14.8]` or 4 tiers `[1.1, 2.8, 6.4, 14.5]`, all strictly `< 17.92 px` inset margin of `BOKEH_LEAF_INSET = 0.72`), interpolating linearly in radius between the two bracketing tiers (`i + (rPx - tier[i]) / (tier[i + 1] - tier[i])`).
   - In `writeStrandAttributes()`, set `blur = lensBlurAt(bounds, yAt(i), zAt(i))` directly per wood vertex (exact optical match with adjacent leaves of any size in both orientations).
   - Every object at the same `(y, z)` — large cluster, small bud spur, maple, ginkgo, wood limb, foreground sprig, falling petal, or dragonfly — now shares **the exact same physical world-space blur disc**, with zero `blurCarry` and zero reverse-blurring!
3. **True circular aperture disc under the `20°` tilt (`FallingLeaves.ts` & `DragonflyView.ts`):**
   - For a horizontal billboard quad at `p` viewed along unit ray `view = normalize(p - cameraPos)` (`view.y < 0`), a circular aperture of radius `R` perpendicular to `view` projects onto the horizontal plane as an ellipse of semi-minor axis `R` perpendicular to `dir = normalize(view.xz)` and semi-major axis `R / |view.y|` along `dir`.
   - Sample Vogel-disc taps at `cos(a) * (perp * R) + sin(a) * (dir * R / |view.y|)` and include `R / |view.y|` in the quad half-extent so blurred discs stay 100 % circular on screen at every tilt angle (`0°–41°`) with zero quad clipping.

### Key Phase S2 Design & Config Blueprint (`POND_CONFIG.foliage.sakuraFalling` & `sakuraSunken`)
- **Wind-coupled *Hanafubuki* scheduling (`FallingLeaves.ts` + `OverhangingBranches.ts`):**
  - Calm air (`windStrength ≈ 0.16`): serene occasional petals (mean pause `~2.4 s`, `1–3` airborne at once, never noisy!).
  - Breezy / Windy / Storm (`windStrength ≥ 0.45`): travelling gusts crossing the boughs shake loose **staggered flurries of 3–7 petals** (`0.12–0.52 s` stagger, up to `14` airborne simultaneously) — ~`72%` portrait / `~58%` landscape detached directly from live swaying overhanging cherry clusters, ~`5%` rare whole 5-petal blossoms, remainder blowing in from upper canopy / upwind across the wide pond (`landscapeGlide: 3.8`, upper-air sakura spawn height capped around `y ≤ 8.0–8.5` so pale petals never linger as a near-lens grey veil).
- **Branch cluster shedding realism (`OverhangingBranches.ts`):**
  - In Sakura mode, each `CanopyLeaf` (cluster) starts with `petalsLeft = 6`.
  - `tryDetachLeaf()` picks an in-view cluster weighted by `bough.force` (so petals visibly tear loose from the exact boughs bending in a passing gust!) and `(1 / (1 + 6 * leaf.covers))`.
  - It returns a `BranchLeafDetachment` of kind `'sakuraPetal'` (95%) or `'sakuraBlossom'` (5%) positioned at `chosen.pos + small outer-flower offset` (within the cluster's radius, in the cluster's local plane), carrying exact live branch velocity + small downwind puff and exact `chosen.shade` (blur comes directly from the shared `lensBlurAt(bounds, y, z)` with zero mismatch!).
  - Decrementing `petalsLeft` gently thins the cluster slightly (`scaleFactor = 0.88 + 0.12 * (petalsLeft / 6)`); only once `petalsLeft === 0` does it enter a brief soft re-bloom cycle (`detachCooldownSec` → `regrowDurationSec`) — keeping the cherry canopy lush (`≥ 92%` visual fullness even in storms) while showing authentic petal shedding!
- **Floating & Sinking Sakura Scales & Physics:**
  - `sakuraPetal` world scale: `0.38–0.52 × LEAF_PLANE_SIZE` (`≈ 0.175–0.24` world units — delicate and true-to-life next to a `1.78`-unit koi and `0.5`-scale lily pads, matching `sakura-reference.jpg`!).
  - `sakuraBlossom` world scale: `0.48–0.60 × LEAF_PLANE_SIZE` (`≈ 0.22–0.28` world units).
  - Floating counts: `initialPetalCount: 24`, `initialBlossomCount: 2`, `maxFloating: 44`, `minFloating: 18`.
  - *Hanaikada* gathering: when two floating petals' centers are within `petalGatherReach = 0.22` (and not `settling` or `awash`), apply a gentle mutually attractive acceleration `petalGatherPull = 0.022` (clamped, zero-allocation, naturally broken up whenever a koi swims near or a tap/fountain wave passes!).
  - **Draw-call target:** Total draw calls in BOTH Autumn and Sakura during peak flurry (`14` airborne petals + `44` floating petals + `36` sunken petals + animals out) **≤ 105** (strictly below the `115` limit and *lower* than pre-S2 Autumn!).

### Phase S2 Verification Checklist (Required Before Pausing for Director Review)
1. **Build & Types:** `npm run typecheck` and `npm run build` pass cleanly.
2. **Unified Real-World DoF Physics Audit (Both Seasons):**
   - Verify **strictly monotonic sharpening** from detachment to `y = 0` (0 reverse-blurring frames across 1,000+ simulated branch-shed leaves/petals in both Autumn and Sakura; `0` detachment blur jump even when a `0.45` petal leaves a `1.0` cluster).
   - Verify **scale-independent canopy blur** at identical `(y, z)` (small ginkgo / sakura spur / large maple / large cluster / adjacent wood limb match in world-space CoC across both portrait and landscape; zero clipping against `BOKEH_LEAF_INSET`).
   - Verify **circular bokeh discs** near the top and bottom of the `20°` tilted frame (no oval squash) and natural tilted-lens depth gradient (bottom-left slightly softer than top-left, `y = 0` strictly `0.00 px`).
   - Verify **dragonflies** match the shared lens (`lensShare: 1.0`, circular bokeh, readable hover height cap).
3. **Autumn Visual Parity Check:** Verify instanced floating + instanced airborne leaves in Autumn preserve `pr44-portrait.jpg`'s non-DoF look (exact curl, underside shading, raindrop beads, zero-pop touchdown, canopy-to-airborne hand-over delta `≤ 1.0`), alongside the improved physical DoF parity on small ginkgos, landscape canopy, and shed leaves.
4. **Sakura Flight & *Hanafubuki* Visual Sheet (`docs/review/sakura-s2-portrait.jpg` & `docs/review/sakura-s2-landscape.jpg`):**
   - Multi-frame strip (`0.0 s`, `+0.6 s`, `+1.2 s`, `+1.8 s`) in `Windy` weather showing petals visibly blowing straight out of swaying cherry boughs (`190` clusters), gliding gracefully across the pond from circular lens bokeh into sharp focus (zero greyish veil near lens), and landing with feather-light micro-ripples.
   - Enlarged water-surface crops showing crisp notched floating petals, *hanaikada* loose clusters beside lily pads (zero invisible-gap repulsion, zero boulder penetration), wet raindrop sheen in `Rain`, and soft translucent sunken petals on the pond bed.
   - Enlarged canopy & Autumn side-by-side strip confirming the `190`-cluster Sakura density and unified physical DoF across small spurs, large clusters, wood, and Autumn ginkgo/maple.
   - Measure: 0 blinks / 0 vanished airborne petals across 1,000+ simulated falls; draw calls reported for Autumn & Sakura in Clear, Windy, and Rain (`≤ 115`); `renderer.info.memory` constant across 6× season toggles & rotations; `0` console errors.
5. **Docs:** Update `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`/`GEMINI.md` (Contract 9, Contract 10, Contract 12 DoF notes), and post Phase S2 report + decisions in `docs/DIRECTOR_CHANNEL.md`. **Pause for Director review before starting Phase S3.**

---

## Phase S3 Specification — *Yozakura* (夜桜) Night Illumination, Mirrored Sakura Reflections, Spring Atmosphere & Seasonal Audio/Fauna

> **Gate:** **UNLOCKED (D32, 2026-12-25)** — Phase S2 is `APPROVED` in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md). Fold **D33 (`B`: dragonfly `near [4.4, 5.2]`, `ceiling 5.4`)**, **D34 (`B`: 1.3× loose Sakura petals/blossoms in landscape, rescaled cleanly on resize)**, and the 1-line revert of `FallingLeaves`'s blur latch (`leaf.blur = Math.min(...)` → stateless `lensBlurAt(bounds, p.y, p.z)`) into Phase S3. Pause for final Director review before opening the PR to `main`.

### Objective
Complete the Cherry Blossom season across **all 24 hours and all 9 weather conditions** so Overcast, Mist, Rain, Storm, Sunset, Dusk, Evening, and **Night (*Yozakura* 夜桜)** achieve the same awe-inspiring Kyoto realism and atmospheric depth as Autumn (`pr44-portrait.jpg`, `pr44-landscape.jpg`), paired with authentic seasonal audio & fauna and rock-solid GPU context-restore survival.

### Strict Scope Lock for Phase S3
- **DO implement in Phase S3:**
  - **D32–D34 Phase S2 follow-ups:** lower dragonfly height to `near: [4.4, 5.2]`, `ceiling: 5.4` (D33), scale loose Sakura petals & blossoms `1.3×` in landscape across airborne/floating/sunken + collision radii + `petalGatherReach` + `resize()` (D34, Autumn unchanged), and revert `FallingLeaves`'s blur history latch to pure stateless `lensBlurAt(bounds, p.y, p.z)`.
  - `src/water/gardenAboveTexture.ts`: `createGardenAboveTexture(season: PondSeason)` — dedicated seamless `512²` Sakura crown tile (gnarled dark cherry boughs + dense pale-pink/porcelain/rose cherry blossom clusters + sky/lantern gaps + distant out-of-focus cherry crowns), keeping Autumn bit-for-bit identical!
  - `src/water/WaterSurface.ts`:
    - `setSeason(season)` swapping `uGardenAbove` (disposing old texture cleanly!) and smoothly updating `uSakuraMix` (0 → 1 from `AtmosphereState.sakuraMix`).
    - Exact blue-channel reconstruction in `gardenLight()` for Sakura (`vec3(r2, g2, mix(g2, r2, 0.45))`) while preserving Autumn's exact `vec3(r2, g2, g2 * 0.2)` when `uSakuraMix == 0`!
    - Authentic ***Yozakura* night illumination reflections** in `gardenLight()` (luminous shell-pink & pearl-white blossoms reflected over dark ink-indigo water with warm pearl-champagne / delicate moonlit-blush sky openings — matching `docs/review/sakura-night-reference.jpg`, NEVER neon magenta and NEVER burnt orange!).
    - Balanced floor-suppression mask under bright *yozakura* reflections (preserving delicate pink/blue channels on the water while strictly keeping `(1.0 - koi)` so **Contract 7 koi skin cleanliness holds 100 %: reflections over koi ONLY add soft light, never darken or smudge koi!**).
    - Airier, subtly pearlescent daytime left-bank cherry bough reflection (`mirroredBough`) in Sakura mode.
  - `src/weather/PondAtmosphere.ts`, `src/utils/overheadLightGlsl.ts`, `src/config/pondConfig.ts`:
    - Add `sakuraMix` critically damped spring (`smoothTime ~0.55 s`) to `AtmosphereBlender` (`0` = autumn, `1` = sakura) and expose `readonly season: PondSeason` & `readonly sakuraMix: number` on `AtmosphereState`.
    - Add `POND_CONFIG.overheadLight.sakura`:
      - `nightColor: 0xffe4dc` (soft warm moonlit-ivory / delicate sakura lantern glow — keeps koi whites pure white, bamboo/stone natural, and cherry blossoms glowing luminescent shell-pink!)
      - `nightDeepColor: 0x627ad6` (velvety midnight sapphire-indigo on the floor)
      - `leafGlow: 0.40` (calibrated specifically for high-albedo white/pink blossoms so *yozakura* clusters glow richly in `OverhangingBranches.applyMood()` without clipping to flat white under ACES + Bloom!)
      - `waterMirror`: sakura-tuned `glow`, `leaves`, and `backlit` gains so night reflections match the elegance of `sakura-night-reference.jpg` without overpowering the koi.
    - Subtle spring atmosphere accents in `PondAtmosphere.ts` (blended by `sakuraMix`): slightly fresher spring-sage `canopyReflect` by day, delicate rose-petal blush on Dawn/Sunset sky reflection, deep twilight indigo-plum `canopyReflect` at night — keeping daytime water crystal jade-teal!
    - Pass `atm` to `lampColorInto()` / `updateOverheadLight()` so `uLampColor` & `uLampDeepColor` glide smoothly between Autumn lantern-amber (`0xffc27a`) and *Yozakura* moonlit-ivory (`0xffe4dc`)!
  - `src/audio/PondAudio.ts`: `setSeason(season)` — bell crickets (*suzumushi*) fade out gracefully in Sakura (spring) season (autumn-only authentic Japanese soundscape!).
  - `src/fauna/PondFauna.ts` & `src/fauna/DragonflyView.ts` (and `Frogs.ts`): `setSeason(season)` — spring dragonflies wear soft pale-azure / spring-emerald livery instead of autumn scarlet *akatombo* darters (keeping `Autumn` unchanged); frogs call subtly more readily on mild spring evenings; still zero fireflies in both seasons (authentic late-March/April *kisetsukan*).
  - `src/core/PondEngine.ts`: wire `waterSurface.setSeason()`, `fauna.setSeason()`, `audio.setSeason()`, and pass `season` in `buildAtmosphereInputs()`; verify `onContextRestored()` recovers cleanly in BOTH Autumn and Sakura!
  - Final documentation sync across `CLAUDE.md`, `GEMINI.md`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`, and `README.md`.

### Phase S3 Verification Checklist (Final Approval Gate)
1. **Build & Types:** `npm run typecheck` and `npm run build` pass cleanly; report bundle & precache delta.
2. **Autumn Zero-Regression Check:** Verify Autumn `12:45 Clear`, `12:45 Storm`, and `22:00 Night` match Phase S2 (`1283090`, plus D33) (diff ≤ 2/255 outside normal animation).
3. **Full Sakura Visual Matrix (`docs/review/sakura-s3-portrait.jpg` & `docs/review/sakura-s3-landscape.jpg`):**
   - Side-by-side of `docs/review/sakura-night-reference.jpg` vs live `Sakura 22:00 Night` (plus `Now, 22:00 Night` Autumn beside it!).
   - Full weather & hour progression in both Portrait & Landscape: `12:45 Clear`, `12:45 Overcast`, `12:45 Rain`, `12:45 Storm`, `17:45 Sunset`, `19:45 Evening`, `22:00 Night`.
   - **Contract 7 Koi Skin Audit at Night & Overcast (Sakura):** Measure koi pixels with vs without `gardenLight()` — confirm **0 % darkened/smudged koi pixels**, clear koi swimming *under* shimmering pink blossom reflections, and clean white koi skin under `0xffe4dc` *yozakura* light!
   - **No Blown-Out Blossoms Audit:** Verify overhanging night blossoms show clear petal structure, crimson centers, and velvety rose-plum inner depth (not clipped flat `#ffffff` blobs).
4. **Robustness & Mobile Parity Audit:**
   - 6× rapid season toggles (`Autumn ↔ Sakura`) + 4× orientation rotations: constant `renderer.info.memory.geometries` / `textures`, `0` console errors.
   - Real GPU crash/restore check (`Browser.crashGpuProcess` / `WEBGL_lose_context` + restore) while in Sakura mode: canopy blossoms, floating/falling/sunken petals, spring lily pads, spring floor bake, and mirrored *yozakura* reflections all recover 100 % intact!
   - UnsignedByte fallback mode check in Sakura `Clear` & `Night`: zero shader errors.
   - Draw calls (`≤ 115`) & frame time comparison vs Autumn in Clear, Storm & Night.
5. **Docs:** Update `CLAUDE.md`, `GEMINI.md` (identical apart from title!), `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`, `README.md`, and post Phase S3 report in `docs/DIRECTOR_CHANNEL.md`.
