# Winter (*Fuyu* / 冬 · *Yukimi* 雪見) Season — Phased Implementation Roadmap & Director Spec

> **Co-Development Workflow:** **Gemini** acts as **Director** (design, ecology, architecture, phase specs, visual review). **Claude Code** acts as **Implementer** (writes & verifies code, captures headless Chromium screenshots for Director/User review, updates docs per the Co-Development Protocol).
>
> **Important:** Implement **one phase at a time** (Director decision **D40** in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md)). Complete the active phase, verify every checklist gate (including **zero regression on BOTH the Autumn and Sakura PR #61 baselines**), update the affected docs (`docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `README.md`), and pause for Director + User visual review before starting the next phase.

> **After the four phases (User request 2026-12-31, merged in PR #64):** the window pane itself now shows winter: it fogs up and is wiped clear with two fingers, snow gathers round its edges, and icicles grow from its upper frame. One can breathe on it and draw, leave a hand print and snap off an icicle; frost, melting flakes and sliding snow come by themselves. Since a second User request of the same day one finger brushes the snow off the frame (**D54**, merged in PR #65), and since a third the snow gathers on the sill flake by flake, at a real pace, and obeys its weight (**D55**, on `claude/awesome-rubin-d8icl3`). That goes beyond the "cold-glass" item of Phase W2. The rules are in Contract 15, the details in [ARCHITECTURE.md](./ARCHITECTURE.md) (*The Window in Winter*), the report under **D53** in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md).

---

## Executive Director Decision: 4 Focused, Visually-Gated Phases (`W1 → W2 → W3 → W4`)

Bringing a realistic, photorealistic Japanese winter garden koi pond (*Yukimi* 雪見 — inspired by Kyoto Arashiyama, Ginkaku-ji, Kifune Shrine & Kenroku-en in January) up to the exact **post-PR #61 Sakura visual bar** (`docs/review/sakura-s3-portrait.jpg`, `canopy-3d.jpg`, `sakura-birds-portrait.jpg`, `sakura-birds-water.jpg`, `rain-on-glass.jpg`) demands four distinct Three.js visual crafts:

1. **Sculpted 3D Winter Landscape & Bare Architecture (Phase W1):** 3-level bare gnarled winter trees (limbs → secondary twigs → fine tertiary winter sprigs) crested with pillowed 3D snow ridges inside the unified thin-lens DoF, **real extruded 3D snow cushions** on every shoreline boulder & corner fountain stone (with wet dark waterline melt collars & frosted winter granite), snow-crested bamboo *kakehi* + 3D translucent crystal icicles (*tsurara*), frost-tipped evergreen bank grass/ferns, dormant winter pond floor & recessed water plants, sparse weathered hibernating lily pads (zero lotus buds), and the 3-season HUD switcher (`Autumn` / `Sakura` / `Winter`).
2. **Winter Optics, Atmospheric Fog & 3D Snowfall (Phase W2):** Refractive translucent frosted **shore ice (*usu-gōri* 薄氷)** hugging calm perimeter boulders with koi gliding visibly **underneath** it, **multi-layer 3D parallax volumetric early-morning pond fog (*asagiri* 朝霧 / *kearashi* 気嵐)** curling over the water with Mie golden-dawn scattering & clear koi viewing windows, **3D aerodynamic thin-lens bokeh falling snow (*yuki* / *botan-yuki*)** across 4 snow intensities (depth-bucketed behind & in front of the bare boughs!), wind- & bird-triggered **branch snow-shedding (*yuki-oroshi*)**, and cold-pane snow-melt droplets on `RainOnGlass`.
3. ***Yukimi* (雪見) Lighting, Reflections, Cold-Water Koi & Winter Soundscape (Phase W3):** Full 24-hour winter atmosphere (`Dawn` golden-lit morning steam → crisp `Noon` sparkling snow & cerulean snow shadows → silver `Overcast` → candlelit *Yukimi* `Night`), dedicated `512²` winter bare-snow-bough `gardenAboveTexture` mirrored across rippling midnight-indigo water (honoring **Contract 7: 0 % darkened/smudged koi skin**!), serene cold-water koi pacing (still responsive to feeding), snow-hushed acoustic soundscape (`PondAudio`), and full GPU context-restore & UnsignedByte verification.
4. **Living Winter Pond Ecosystem & Birds (Phase W4):** Authentic winter dormancy (*frogs, terrapins, dragonflies, pond skaters & mayflies hibernating/absent; quiet deep fish shoals & slow snails*), paired with **two iconic Japanese winter pond birds** crafted to the exact 3D feathered-bone standard of Sakura's white-eyes & bulbuls (`birdModel.ts`, `BirdView.ts`, `CanopyBirds.ts`, Contract 12):
   - ***Enaga / Shima-enaga* (Long-tailed Tit — "Snow Fairy" 雪の妖精):** lively flock of 3–5 puffed-up white-headed, jet-black-and-rose-winged, long-tailed winter birds flitting through bare snowy twigs, knocking down sparkling snow puffs (*yuki-oroshi*), huddling tightly shoulder-to-shoulder on cold limbs (*enaga-dango*), and fluttering down to boulder rims to drink.
   - ***Kawasemi* (Japanese Kingfisher — *Alcedo atthis*, the "Flying Jewel" 翡翠):** solitary iridescent cobalt-turquoise and burnt-chestnut kingfisher perching on bare lower boughs & snow-capped boulders, skimming arrow-straight over misty winter water, and executing occasional crisp plunge-dives with water spray & concentric ripples near the minnow shoals.

Executing in **4 gated phases** guarantees:
1. **True Three.js photorealism — never flat paint or screen-space sprites:** 3D pillowed boulder snow meshes, 3D fluted crystal icicles, refractive frosted shore-ice shelves, multi-layer 3D parallax steam fog, 3-level dendritic bare trees with analytical cylindrical snow caps, 3D thin-lens bokeh snow, and feathered 3D winter birds.
2. **Zero regression on Autumn or Sakura:** Every phase explicitly verifies pixel/behavioral invariance for both `season === 'autumn'` and `season === 'sakura'`.
3. **Strict mobile GPU & VRAM discipline:** Total draw calls stay **≤ 115** (and actually drop below Sakura's storm peak because bare winter trees have no 190-cluster 3D blossom sheets and frogs/terrapins/dragonflies/skaters/mayflies hibernate!), cold startup only builds the **active** season's geometries/textures, and cycling `Autumn → Sakura → Winter → Autumn` leaks **0** geometries/textures/render targets.

---

## Visual North Stars

- **Early Winter Morning Fog, Bare Snow Trees, Shore Ice, Boulders & Winter Birds (*Asagiri*):** [docs/review/winter-morning-reference.jpg](./review/winter-morning-reference.jpg)
- **Midday Snowfall, Thin-Lens Bokeh Flakes & 3D Snow Accumulation (*Yukimi* Snowfall):** [docs/review/winter-snow-reference.jpg](./review/winter-snow-reference.jpg) *(note: follow `winter-morning-reference.jpg`'s sparse 2 dark hibernating pads, NOT dense pad clusters)*
- **Nighttime *Yukimi* (雪見) Snow-Lantern Illumination & Reflections:** [docs/review/winter-night-reference.jpg](./review/winter-night-reference.jpg) (paired side-by-side with [docs/review/sakura-night-reference.jpg](./review/sakura-night-reference.jpg))

### Core Aesthetic & Ecological Principles (Non-Negotiable)
1. **Identical optical language & camera craft:** Same `20°` standing-edge perspective (`PondBounds` / `pondFrustum.ts`), crystal-cold mineral slate-jade winter pond water (ultra-clear, NEVER muddy brown and NEVER neon cyan!), top-right granite & bamboo *kakehi* fountain with refracting stream, soft koi shadows, and warm smoked-glass HUD.
2. **Photorealistic snow physics & colour science — never flat `#ffffff` paint or muddy grey shadows:**
   - Fresh snow has **real 3D thickness and soft pillowed overhangs** on boulders, bamboo, and upper branch crests — never flat white paint glued to rock normals!
   - **Snow shadows are ALWAYS cool sky-cerulean / periwinkle by day (`#7aa0d0`) and deep sapphire at night (`#283e72`), NEVER neutral grey or black.** Lit crowns carry delicate warm winter-sun ivory (`#fffaf4`) or warm candlelit snow-lantern ivory-gold at night (`#ffe0b8`) without clipping featureless white under ACES Filmic.
   - **Micro-crystal snow sparkle:** Subtle view-dependent ice-crystal pinpoints (power-of-2 integer `mod256` hash per Contract 6 — zero mobile seams!) catch winter sunlight and evening lantern light across fresh boulder snow pillows.
   - **Melt physics:** Running water and ripples keep snow melted back cleanly! Every boulder shows a **dark wet granite collar** between the waterline and the tucked snow pillow, and the fountain plunge zone melts snow off the splash-washed rock face below the spout.
3. **One unified thin-lens camera (`src/utils/lens.ts`, Contract 9):**
   - Bare overhanging limbs, fine tertiary winter twigs, snow ridges on wood, falling snowflakes, branch-shed snow puffs, and winter birds ALL obey `lensBlurAt(bounds, y, z)` and circular `lensDisc()` projection. High foreground snow-laden twigs and snowflakes bloom into creamy circular bokeh while sharpening monotonically to `0.00 px` at `y = 0`.
4. **Authentic Winter Weather Mapping (No Broken 3×3 HUD Grid!):**
   - Keep the exact 9 `WeatherCondition` IDs so compact upright phones (`320 × 568`) and landscape phones (`667 × 375`) preserve **0 px scroll** and Autumn/Sakura stay untouched.
   - In `season === 'winter'`, the 4 precipitation conditions become **4 distinct winter snow intensities** (with crisp monochrome snowflake icons & labels in the HUD and top-left badge):
     - `drizzle` → **Flurries** (*Koyuki* 小雪, `snowStrength = 0.28`): sparse, slow crystalline flakes
     - `rain` → **Snow** (*Yuki* 雪, `snowStrength = 0.62`): classic serene Kyoto snowfall
     - `heavyRain` → **Heavy Snow** (*Ōyuki* / *Botan-yuki* 大雪, `snowStrength = 0.86`): lush, dense cottony clumps
     - `thunderstorm` → **Blizzard** (*Fubuki* 吹雪, `snowStrength = 1.0`): slanting wind-driven snow squall, strong gusts, frequent branch spindrift, muted distant winter-gale rumble (no summer lightning flash spam — or ultra-rare hushed thundersnow flash at `0.2×` rate)
   - In `WeatherService.ts`, keep Open-Meteo WMO snow codes (`71–77`, `85–86`) cleanly mapped: map light/moderate/heavy snow codes to `drizzle` / `rain` / `heavyRain` when `season === 'winter'` (or store raw snow flag / keep Autumn & Sakura mapping them gently to `mist` as before — wait: passing `season` or resolving snow codes cleanly in `PondEngine` keeps `WeatherService` pure and leaves Autumn & Sakura 100 % unchanged!).
   - In Winter, `rainStrength = 0` during snow (zero liquid raindrop streaks and zero violent rain splash crowns on the pond!).
5. **Authentic *Kisetsukan* (季節感 — living seasonal ecology):**
   - **Koi stay vivid, visible, and joyful to feed:** They glide more serenely and slightly deeper in chilled winter water, glowing like crimson/gold/white lacquer against deep slate-jade water and white snow, yet rise gracefully whenever the user taps or flicks pellets.
   - **Warm-season flora/fauna rest in winter:** Only 2 sparse weathered hibernating lily pads (zero lotus buds), dormant compact submerged water plants, zero dragonflies/mayflies/skaters/frogs/terrapins/crickets — giving center stage to winter's quiet fish shoals, slow snails, *Enaga* snow-fairy flocks, and the solitary *Kawasemi* kingfisher!

---

## Phase Overview

| Phase | Scope | Visual Review Gate | Status |
| :--- | :--- | :--- | :--- |
| **Phase W1** | **Winter Season Foundation, 3-Segment HUD, 3-Level Bare Snow-Laden Overhanging Trees, 3D Extruded Boulder & Fountain Snow Caps, Bamboo Snow & 3D Crystal Icicles, Frosted Bank Greenery, Dormant Floor/Plants & Hibernating Pads** | Portrait & Landscape Clear Noon + enlarged crops of bare snow-laden 3-tier boughs (thin-lens DoF), 3D boulder snow cushions & melt rims, bamboo snow + icicles, dormant floor/pads + HUD fit (`320×568`, `390×844`, `667×375`) + Autumn & Sakura pixel-invariance + 6× 3-season toggle zero-leak audit | **APPROVED (D44, 2026-12-30)** |
| **Phase W2** | **Warm-Season Fauna Hibernation (D42), Refractive Translucent Shore Ice (*Usu-gōri*), Volumetric Rising Early-Morning Pond Haze & Steam Fog (*Asagiri* / *Kearashi*), 3D Thin-Lens Falling Snow (*Yuki* / *Botan-yuki*), Branch Snow-Shedding (*Yuki-oroshi*) & Cold-Glass Snow-Melt Beads** | Dawn/Morning fog progression (`05:45`, `07:30`, `09:30`, `12:45`) vs `winter-morning-reference.jpg`, 4-tier snowfall sequence (`Flurries`/`Snow`/`Heavy Snow`/`Blizzard`) vs `winter-snow-reference.jpg`, koi visible beneath frosted shore ice, branch gust spindrift, warm-season animals absent in winter + draw-call (`≤ 115`) & DoF audit | **APPROVED (D46, 2026-12-30)** |
| **Phase W3** | ***Yukimi* (雪見) Night Snow-Lantern Illumination, Mirrored Bare Snow-Bough Water Reflections (Day, Dark Days & Night), Winter 24h Atmosphere, Calm Cold-Water Koi & Snow-Hushed Soundscape** *(PR held off `main` until at least W3 is approved — D43)* | Full 24h & weather matrix (`Dawn`, `Morning`, `Noon`, `Overcast`, `Mist`, `Snow`, `Heavy Snow`, `Blizzard`, `Sunset`, `Evening`, `Night`) in Portrait & Landscape vs `winter-night-reference.jpg` + Contract 7 clean koi skin audit + GPU crash/restore & UnsignedByte audit | **APPROVED (D47, 2026-12-30)** |
| **Phase W4** | **Visual Craft Elevation (W4a, D48) & Living Winter Pond Ecosystem (W4b): *Enaga* ("Snow Fairy" Long-tailed Tit) Flock, Solitary *Kawasemi* (Japanese Kingfisher) & Calm Overwintering Fish Shoals** | W4a polish before/after (`winter-w4-polish.jpg`) + behavioral review sheets (`winter-w4-birds.jpg`, portrait & landscape): reshaped mid-left boulders, calligraphic long bare boughs, clear cold water, glassy non-halo ice; *Enaga* huddling, twig spindrift & shore drinking; *Kawasemi* perching, arrow-flight & plunge-diving; calm deep overwintering shoals + Contract 12 backs-up & zero-collision audit | **APPROVED (D49, 2026-12-30)** |

---

## Phase W1 Specification — Winter Foundation, 3D Bare Snow-Laden Trees, 3D Sculpted Boulder & Fountain Snow Caps, Crystal Icicles, Dormant Pond Bed/Pads & 3-Season HUD

### Objective
Extend `PondSeason` cleanly to `'autumn' | 'sakura' | 'winter'` with zero regression on Autumn or Sakura, deliver the **3-segment Season HUD** (plus winter weather labels/icons in Winter mode), and build the complete **3D winter landscape architecture**: gnarled 3-level bare snow-crested overhanging trees, real 3D pillowed snow cushions on all shoreline & fountain boulders, snow-topped bamboo spout with 3D translucent crystal icicles, frost-dusted evergreen bank foliage, dormant winter pond bed & compact submerged water plants, and sparse weathered hibernating lily pads — proving museum-grade 3D craft, thin-lens DoF parity, cool cerulean snow shading, and zero memory leaks before Phase W2 adds shore ice, volumetric morning fog, and falling snow.

### Strict Scope Lock for Phase W1
- **DO implement in Phase W1:**
  - `PondSeason = 'autumn' | 'sakura' | 'winter'` in `src/types/pond.ts`, `SEASON_OPTIONS` + `POND_CONFIG.winter` / `foliage.winterBranches` in `src/config/pondConfig.ts`, and `PondEngine.setSeason()` + persistence validation.
  - **3-level Bare Snow-Laden Overhanging Trees** in `src/foliage/OverhangingBranches.ts` (`BOUGHS_WINTER`, `LOOKS.winter`, tertiary winter `subtwigs`, analytical cylindrical 3D pillowed snow ridges in `WOOD_FRAGMENT` with exact `discShare()` thin-lens blur, tiny dormant winter buds, lacy bare-branch pond-bed shadows, and virtual winter wood-perch anchors ready for Phase W4 birds!).
  - **Real 3D Sculpted Snow Caps (`src/pond/SnowCaps.ts` — new file)** on both `ShorelineBoulders` and `JapaneseFountain` corner stones (thick pillowed 3D extruded mesh lifted off upward boulder faces, tucked rounded skirt, cool cerulean subsurface shadow scattering, `mod256` micro-crystal sunlight sparkle, splash-zone melt carving around fountain plunge, dynamic `uSnowAccum` scale), PLUS subtle `uWinterMix` granite frost / wet snow-melt rim darkening in `ShorelineBoulders.ts` (zero change when `uWinterMix == 0`!).
  - **Winter Bamboo *Kakehi* Snow Ridge, 3D Crystal Icicles (*Tsurara*) & Frosted Bank Greenery** in `src/fountain/JapaneseFountain.ts` (`setSeason(season)` / `setWinterMix(mix)`): sculpted 3D pillowed snow cushion atop the bamboo culm (clear of the wet pouring lip), 3–5 tiny fluted 3D translucent icicles beneath the beveled lip using `uPond` refraction + sky Fresnel glint, and winter-deepened frost-tipped bank mondo grass & ferns (all strictly hidden & zero-cost in Autumn & Sakura!).
  - **Dormant Winter Pond Floor, Recessed Water Plants & Sparse Hibernating Lily Pads:**
    - `PondBed.ts`: `uSeason` supports `2.0` (winter): receding algae film, cool clean mineral silt & pebbles, very sparse darkened waterlogged old-leaf remnants (`0.28` alpha, dark charcoal-umber).
    - `WaterPlants.ts`: `uWinterMix` uniform gently compacts blade height (`~0.76×` vertex scale) and shifts tints toward muted winter olive-bronze (zero rebuild, 100 % unchanged at `uWinterMix == 0`).
    - `PondFoliage.ts`: Winter hibernating lily pad mode — keeps all 8 pads allocated for seamless season toggles, displays only **2 sparse weathered dark olive-sepia pads** (`scale ~0.72×`, **zero lotus buds!**) while cleanly hiding the other 6 (skipped by drift, collision, shadows, and `PadHost` perches while in Winter!), and spawns **0 autumn leaves and 0 sakura petals** afloat/airborne/sunken in Winter (no stray maple leaves or cherry petals on the snowy pond!).
  - **HUD 3-Season Switcher & Winter Weather Labels (`src/ui/HudOverlay.ts`, `src/styles/main.css`):**
    - 3-segment pill (`Autumn` / `Sakura` / `Winter`) with crisp `12×12` monochrome snowflake SVG & frost ice-blue active accent (`#b8e0f8`).
    - When `season === 'winter'`, update the 4 precipitation chips' icons & labels in place (`Flurries`, `Snow`, `Heavy Snow`, `Blizzard`) and badge text cleanly (still bound to `drizzle`, `rain`, `heavyRain`, `thunderstorm`), while verifying `320×568`, `390×844`, and `667×375` fit with **0 px scroll**!
- **Do NOT implement in Phase W1 (saved for W2–W4):**
  - **Do NOT** build `ShoreIce.ts` (translucent rim ice), `WinterFog.ts` (multi-layer early-morning fog), `SnowSystem.ts` (3D falling snow & branch spindrift), or cold-glass `RainOnGlass` changes yet (Phase W2).
  - **Do NOT** change `WaterSurface.ts` *Yukimi* reflections, `gardenAboveTexture.ts`, `PondAtmosphere.ts` night *Yukimi* palette (beyond exposing a clean `winterMix` spring ready for W1's `uWinterMix` uniforms!), `overheadLightGlsl.ts`, `KoiSystem.ts` cold-water pacing, or `PondAudio.ts` yet (Phase W3). *(Keep Autumn & Sakura lighting/audio 100 % identical; in W1 `winterMix` may smoothly drive `ShorelineBoulders`, `WaterPlants`, `SnowCaps`, and `JapaneseFountain` winter materials while W3 tunes the full 24h winter light/reflection/audio curves.)*
  - **Do NOT** build *Enaga* / *Kawasemi* birds or change `PondFauna` hibernation yet (Phase W4 — except ensure `CanopyBirds` and `Mayflies` stay inactive in Winter just as in Autumn!).

---

### Exact Implementation Steps (Phase W1)

#### 1. Season Type, Blend Weight & Config — `src/types/pond.ts`, `src/weather/PondAtmosphere.ts`, `src/config/pondConfig.ts`
- In `src/types/pond.ts`:
  - Update `export type PondSeason = 'autumn' | 'sakura' | 'winter';`
  - Add `readonly winterMix: number;` to `AtmosphereState` (`0` in autumn/sakura, gliding to `1` in winter via `AtmosphereBlender`'s `seasonSmoothSec`, mirroring `sakuraMix`!).
- In `src/weather/PondAtmosphere.ts`:
  - Add `private readonly winterMix: DampedScalar;` to `AtmosphereBlender` (added to `this.springs`, initialized `initialInputs.season === 'winter' ? 1 : 0`, stepped toward `targetInputs.season === 'winter' ? 1 : 0` with `tCfg.seasonSmoothSec`). Expose `winterMix` on `AtmosphereState`. *(Leave all palette/lighting curves untouched until Phase W3 so W1 isolates geometry & shading cleanly!)*
- In `src/config/pondConfig.ts`:
  - Extend `SEASON_OPTIONS`:
    ```ts
    export const SEASON_OPTIONS: ReadonlyArray<{
      readonly id: PondSeason;
      readonly label: string;
      readonly jpLabel: string;
    }> = [
      { id: 'autumn', label: 'Autumn', jpLabel: '紅葉' },
      { id: 'sakura', label: 'Sakura', jpLabel: '桜' },
      { id: 'winter', label: 'Winter', jpLabel: '冬' },
    ];
    ```
  - Add a clean `POND_CONFIG.winter` section (and `POND_CONFIG.foliage.winterBranches`) holding all tunable snow-cap thicknesses, cerulean shadow tints, sparkle strength, bare-tree subtwig counts/gnarl, icicle parameters, dormant pad scale, and water-plant winter shrink — zero magic numbers buried in shaders or classes!

#### 2. 3-Level Bare Snow-Laden Overhanging Trees — `src/foliage/OverhangingBranches.ts`
Preserve **100 % of Contract 10** (left margin only, 2 flat layers `y 3.85–4.35` & foreground corner sprigs `y 6.6–6.85`, mid-left boulder window `v -0.22..0.14`, reach limits `≤ 50 %` portrait / `≤ 24 %` landscape, `easeInward()`, unified `lensBlurAt()`, irregular travelling wind via `windAt()` + `wander()` + `follow()`, bird bounce `spring()`):
- **Add `BOUGHS_WINTER` & `LOOKS.winter`:**
  - Keep the exact 7-bough 2-layer framing so composition & open mid-left boulder window match `winter-morning-reference.jpg` and `sakura-reference.jpg`.
  - **Sculpted Bare Japanese Maple (*Iroha-momiji*) Wood Architecture:**
    - Thicker, sculptural dark winter limbs (`radius ~0.026–0.036`, gnarl `0.030`, subtle mossy/silvery lichen mottle on dark damp charcoal-umber bark `barkDark: [0.022, 0.020, 0.022]`, `barkLight: [0.095, 0.088, 0.084]`).
    - **Third generation of fine winter twigs (`subtwigs`):** Because no leaves hide the branches, each side twig (and leader) grows **2–4 delicate forked tertiary winter sprigs** (`SUBTWIG_NODES = 5`, tapering cleanly from `0.55×` parent twig radius down to `0.0028` hairline tips, grown with room/reach checks via the same `growTwig()` discipline so zero twigs fold backward or cross the reach limit!).
    - Subtwigs inherit their parent twig's live position, wind sway, and bird bounce seamlessly with zero per-frame allocations!
    - **Foreground corner sprigs (boughs 5 & 6):** Draw apart (`sprigsApart: true`, `renderOrder 30.6`) so Phase W4 winter birds (`30`) fly naturally between the lower bare boughs and the creamy-bokeh foreground snowy sprigs!
    - **Zero leaf sheet draw calls in Winter (`count = 0`):** Do not allocate or render an empty `FoliageSheet` / `DataArrayTexture` in Winter — saving 1–2 draw calls and startup baking time! *(Wait: add tiny dormant crimson-umber winter buds either as delicate nodal swellings on the twig tips or in a tiny optional 1-draw-call bud pass only if visually needed; the sculpted forked snow-crested wood itself is the hero!)*
- **Analytical 3D Pillowed Snow Ridges on Bare Wood (`WOOD_FRAGMENT` & `WOOD_VERTEX`):**
  - Add uniform `uBranchSnow` (`0` in Autumn & Sakura → **bit-for-bit identical existing `WOOD_FRAGMENT`**; `~0.85` settled snow in Winter, later modulated up to `1.0` during snowfall in W2!).
  - Pass one extra per-vertex attribute (or pack into existing strand data / `aSnow`: `[snowThickness, slopeCarry]`, where `snowThickness` is thicker on flatter horizontal sections and branch forks/crotches, tapering organically into broken snow tufts on steeper and thinner outer twigs, and `0` on near-vertical downward drops!).
  - **In `WOOD_FRAGMENT` when `uBranchSnow > 0.0`:**
    1. Know which side of the camera-facing ribbon points **world-up (`+Y`) / skyward** (`float upDot = dot(normalize(vSide), vec3(0.0, 1.0, 0.0))` — wait: from our 20° tilted camera, `+Y` projects toward `-Z`/screen-top on horizontal branches! Computing the exact projected world-up offset `upSide = dot(normalize(vSide), normalize(vec3(0.0, 1.0, 0.0) - vViewDir_unit * vViewDir_unit.y))` gives the exact side of every limb/twig that faces the sky!).
    2. **Widen the upper silhouette organically with a pillowed snow ridge** (`snowH = aSnow.x * uBranchSnow * pillowNoise`, expanding the upper edge of `edges` smoothly so thick snow physically *mounds above* the dark bark cylinder instead of merely coloring the bark white — while STILL going through the exact same `discShare((edge - d) / blur)` thin-lens blur formula so foreground twigs & their snow cushions melt together into creamy optical bokeh with **zero crisp border**!).
    3. Reconstruct a soft rounded **pillow snow normal `nSnow`** over the snow cap region (rolling smoothly from `n` at the snow-bark contact line up toward `+Y` along the rounded ridge), and shade it with:
       - Sunlit creamy-white crown (`vec3(0.95, 0.97, 1.0)` × `uSun` wrap diffuse)
       - **Cool periwinkle/cerulean snow-shadow subsurface tint** (`vec3(0.50, 0.64, 0.85)`) on shaded flanks & crevices (never grey!)
       - Crisp **dark wet bark underside** contrasting starkly beneath the bright white snow cap (this dark-bark-under-white-snow silhouette is what makes `winter-morning-reference.jpg` and `winter-night-reference.jpg` look 100 % real!)
       - Soft warm overhead light (`lampLight(nSnow)`) so night *Yukimi* illumination in W3 glows immediately!
       - Subtle `mod256` ice-crystal snow sparkle on sharp (`blur < 0.015`) sunlit snow ridges!
- **Bare-Branch Pond-Bed Shadows (`OverhangingBranches`):**
  - When `season === 'winter'`, paint a crisp, airy **bare forked-twig silhouette cluster texture** for `shadowTexture` (replacing leafy blobs with delicate lacy winter branch shadows on the sunlit pond bed, at calibrated lighter `shadowOpacity: 0.34`).
- **Virtual Winter Perch Anchors (`BlossomHost` readiness for W4):**
  - Populate a list of firm wood-perch anchor points along the 5 lower winter boughs & thicker secondary twigs (matching `BlossomHost`'s `clusterCount`, `woodAt()`, `footing()`, `girthAt()`, `bearWeight()`, `shakeTwig()`) — while returning `0` flowers so Sakura birds stay completely inactive in Winter (`world.spring === 0`), and Phase W4's *Enaga* & *Kawasemi* can immediately perch on and bounce the snowy bare boughs!

#### 3. Real 3D Extruded Snow Caps on Shoreline & Fountain Boulders — `src/pond/SnowCaps.ts` *(new file)* & `src/pond/ShorelineBoulders.ts`
- **Dedicated `SnowCaps` Geometry Builder (`src/pond/SnowCaps.ts`):**
  - Exports a pure Three.js geometry generator `buildSnowCapGeometry(sources, options)` + shared `createSnowCapMaterial(sharedUniforms, lightUniforms)`:
    - Takes each boulder's world-space (or fountain-local) `BufferGeometry`, transform, and melt exclusion zones (`minY = CFG.wetLine + 0.045`, optional fountain plunge exclusion sphere around `(impactX, impactZ)` so splash spray naturally clears snow off the wet plunge face!).
    - **How to generate true 3D pillowed snow cushions (zero paper-thin floating cards!):**
      1. Evaluate a smooth, organic **snow-load field `load(p, N)`** at every vertex of the stone mesh:
         - Requires upward slope: `slope = smoothstep(0.32, 0.72, N.y)`
         - Requires clearance above wet waterline: `dry = smoothstep(minY, minY + 0.14, worldP.y + raggedNoise)`
         - Modulated by smooth deterministic 3D drift noise (`drift = 0.65 + 0.35 * fbm(worldP * 2.4)`) so snow mounds thicker in natural pillows & rock hollows and thins organically toward ridges.
         - Carved smoothly to `0` near the fountain splash zone (`smoothstep(plungeR * 0.75, plungeR * 1.35, distToPlunge)`).
      2. For every stone triangle where at least one vertex has `load > 0.02`:
         - Subdivide triangles straddling the contour boundary once (1-level midpoint refinement on boundary tris only — keeps triangle count low while making the snow-edge curve velvety smooth, zero jagged triangle sawteeth!).
         - Lift each snow vertex along `mix(N, +Y, 0.74)` by `thickness * Math.pow(load, 0.62)` (`thickness ≈ 0.085–0.135` world units on broad boulders!) — notice `load^0.62` creates a **real physical rounded pillow lip** that rises steeply off the granite edge and domes gently across the top!
         - Keep boundary vertices (`load === 0`) tucked `-0.006` slightly *into* the granite surface so there is **zero light gap or floating seam** from any camera angle!
         - Store per-vertex attributes: `aSnowEdge` (`load` `0..1`, for rock-contact AO & edge feathering) and `aOcc` (inherited crevice occlusion from the stone beneath).
         - Recompute smooth vertex normals on the extruded pillow mesh!
  - **Custom Three.js Physically-Inspired Snow Shader (`SNOW_CAP_FRAGMENT`):**
    - Uses shared `UnderwaterShadingUniforms` (sun, clouds, `uNoiseTex`, overhead light) + `uAmbient` / `uSun` synced identically to `ShorelineBoulders`!
    - **Soft pillowed micro-relief:** Perturb `N` gently with fine blown-snow drift ripples from `uNoiseTex`.
    - **Photorealistic snow illumination (NO muddy grey shadows, NO clipped flat white):**
      - Sun wrap diffuse: `float wrap = clamp((dot(n, slanted) + 0.25) / 1.25, 0.0, 1.0);`
      - **Subsurface ice-blue shadow tint:** `vec3 shadowTint = mix(vec3(0.52, 0.66, 0.88), vec3(0.20, 0.30, 0.56), uNight);`
      - Blend diffuse sky ambient + cool subsurface bounce in shadow (`mix(shadowTint * 0.78, vec3(1.0), wrap)`) + crisp sunlit crown (`uSun * wrap * cloudMask`).
      - **Micro-facet diamond snow sparkle (Contract 6 bit-exact `mod256` hash!):** project world position into fine crystal cells (`p * 68.0`), compute random crystal normal per cell, evaluate tight specular glint `pow(max(dot(crystalN, H), 0.0), 48.0)` gated by `smoothstep(0.92, 0.99, sparkleHash)` and sunlit/lamplit energy — subtle, poetic pinpoint glints on fresh snow, never noisy static!
      - **Tucked contact shadow:** gentle darkening (`mix(0.76, 1.0, smoothstep(0.0, 0.22, vSnowEdge))`) right along the pillow lip where snow meets dark granite, plus soft `aOcc` crevice shading.
      - **Overhead light (`lampLight(n) * LAMP_SURFACE`):** warm snow-lantern glow at night with cool sapphire undersides.
      - **Dynamic depth scaling (`uSnowAccum`):** smoothly scales vertical displacement in vertex shader (`0.72` in crisp Clear winter → `1.0` in Heavy Snow) with zero geometry rebuild!
  - **Draw-call cost:** **1 draw call** for all shoreline boulders (`ShorelineBoulders.snowMesh`, `renderOrder = 14.2`) + **1 draw call** for the 3 corner fountain boulders (`JapaneseFountain.snowMesh`, `renderOrder = 14.2`), both `visible = false` and undisposed/unallocated (or rebuilt only in Winter, disposed cleanly on leaving Winter) so Autumn & Sakura pay **0 draw calls and 0 VRAM**!
- **Winter Granite Polish in `ShorelineBoulders.ts` (`BOULDER_FRAGMENT`):**
  - Add uniform `uWinterMix` (`0` in Autumn & Sakura → **bit-for-bit identical existing shader!**).
  - When `uWinterMix > 0.0`:
    - Shift velvet moss subtly toward deeper dormant winter olive-emerald (`mossColor`) with faint frosty rime edging on exposed upper moss tips (`smoothstep(0.65, 0.92, N.y)`).
    - Slightly deepen the wet melt-water collar right around the snow-cap skirt so dark wet granite contrasts vividly against bright white snow pillows!

#### 4. Winter Bamboo *Kakehi*, 3D Translucent Crystal Icicles & Frosted Bank Greenery — `src/fountain/JapaneseFountain.ts`
Add `public setSeason(season: PondSeason): void` and `public setWinterMix(mix: number, snowAccum?: number): void` to `JapaneseFountain`:
- **1. Sculpted 3D Snow Cushion on the Bamboo *Kakehi* Culm:**
  - Build a smooth rounded 3D pillow ridge mesh hugging the upper crest (`theta ∈ [-55°, +55°]` around `+Y`) of the bamboo spout from the bank root down to `~0.16` units behind the beveled pouring lip (stopping smoothly short of the wet mouth where flowing water melts it!), gently dipping around the bamboo culm knuckles (`BAMBOO_NODES`), wearing the shared `SnowCaps` snow shader (`renderOrder = 14.3`)!
- **2. 3D Fluted Translucent Crystal Icicles (*Tsurara* 氷柱):**
  - Build **4 tiny, varied, organically fluted 3D crystal icicle cones** (`length 0.08–0.19` world units, slim radius `0.008–0.015` tapering to needle tips with gentle organic drip-ring undulations along their length) hanging **strictly vertically in world space** (compensating for `SPOUT_SLOPE`!) right beneath the lower lip of the bamboo spout (2–3 small icicles) and 1–2 tiny icicles along the overhanging edge of the corner boulder beside the splash!
  - Custom lightweight **Crystal Ice Shader (`ICICLE_FRAGMENT`, 1 merged draw call, `renderOrder = 16.5`):**
    - Samples `uPond` (`underwaterTarget`) with slight refractive offset (`pondThrough()` pattern from `fallingWaterGlsl.ts`, Contract 2!) so each icicle is genuinely **glass-clear crystal**, NOT solid white plastic!
    - Strong grazing Fresnel sky reflection + tight sunlit/lamplit crystal specular rim glint + subtle frosted milky root where ice fuses to wet bamboo/stone!
- **3. Frosted Evergreen Bank Greenery:**
  - Add `uWinterMix` uniform to `this.greeneryUniforms` in `JapaneseFountain.ts`'s `onBeforeCompile` shader: when `uWinterMix > 0`, deepen mondo grass & fern greens slightly toward hardy winter pine-emerald and add subtle crisp hoarfrost rime whitening on upper blade tips (`smoothstep(0.55, 1.0, tipLit)` × `uWinterMix`) — matching `winter-morning-reference.jpg`!
- **Zero Autumn/Sakura cost:** Bamboo snow cap, boulder snow cap, and icicle meshes are `visible = false` (and built lazily / disposed cleanly on season switch) whenever `season !== 'winter'`!

#### 5. Dormant Pond Floor, Recessed Water Plants & Sparse Hibernating Lily Pads
- **`src/pond/PondBed.ts`:**
  - Update `uSeason` encoding cleanly: `0.0` = Autumn, `1.0` = Sakura, `2.0` = Winter (`setSeason()` sets `0 / 1 / 2` and `floorBakeDirty = true`).
  - In `STATIC_FLOOR_FRAGMENT`:
    - Keep `uSeason < 0.5` (Autumn) and `0.5 <= uSeason < 1.5` (Sakura) **bit-for-bit identical**!
    - For `uSeason >= 1.5` (Winter): dial back warm green floor `algaeMask` by `~60 %` (crisp winter clarity), shift silt subtly cooler mineral olive-slate (`mix(albedo, albedo * vec3(0.86, 0.94, 1.02), 0.35)`), and paint very sparse, darkened waterlogged old winter leaf remnants (`sunkenLeaf()`, muted charcoal-umber `vec3(0.09, 0.08, 0.065)` at `0.28` alpha so the river pebbles & clean silt stand out starkly under the vivid koi!).
- **`src/pond/WaterPlants.ts`:**
  - Add `uWinterMix` uniform (updated via `PondBed.applyMood(atm)`):
    - Vertex shader: gently compact height above root (`p.y = aRoot.y + (p.y - aRoot.y) * mix(1.0, 0.74, uWinterMix)`) and slow sway slightly (`mix(1.0, 0.75, uWinterMix)`).
    - Fragment shader: desaturate & cool bright tips gently toward dormant winter olive-bronze (`mix(albedo, albedo * vec3(0.66, 0.68, 0.56), uWinterMix * 0.55)`).
    - At `uWinterMix == 0` (Autumn & Sakura), reduces identically to existing math!
- **`src/foliage/PondFoliage.ts` & `src/foliage/seasonLeaves.ts`:**
  - Add `winter` entry to `PAD_PAINTINGS` (dark weathered hibernating olive-sepia / russet-edged winter pads with muted veins, `bronze` decay accent, zero bright lime) and `SEASON_LEAVES.winter` (`afloat: [0, 0]`, `falling.maxAirborne: 0`, `falling.maxFloating: 0`, `sunken.maxLeaves: 0` — zero maple leaves and zero sakura petals floating or sinking in Winter!).
  - **Hibernating Lily Pad Visibility (`PondFoliage.ts`):**
    - Keep all 8 pads allocated in `this.lilyPads` so toggling `Winter → Autumn/Sakura` restores all 8 pads seamlessly at their exact positions with zero leak!
    - In Winter, activate only **2 sparse hibernating pads** (e.g. indices `2` and `6` — small calm edge pads, scaled `~0.72×`, **with lotus flower buds strictly hidden!**); set `mesh.visible = false` on the other 6 pads, skip them in `poseLilyPads()`, `padShadows`, `LilyPadDrift` collisions, `catchRain()`, and `PadHost` (`padInset` returns `-10` for hidden pads so nothing interacts with them!).
    - Result: wide, open crystalline winter pond water just like `winter-morning-reference.jpg`, with 2 quiet weathered hibernating pads anchoring the seasonal realism!

#### 6. 3-Season HUD Switcher & Winter Weather Labels — `src/ui/HudOverlay.ts`, `src/styles/main.css`
- Update `SEASON_ICONS` in `HudOverlay.ts` to include crisp `12×12` monochrome inline SVG for `'winter'` (6-pointed geometric snow crystal — never emoji!).
- Style `.hud-segmented__btn--winter.hud-segmented__btn--active` with refined winter ice-blue (`#b8e0f8`, `rgba(184, 224, 248, 0.20)` fill, `rgba(184, 224, 248, 0.48)` border).
- Tighten `.hud-segmented__btn` spacing slightly so **all 3 segments (`Autumn`, `Sakura`, `Winter`) sit on one crisp row** without wrapping or overflowing `296px` panel width or `320×568` / `667×375` viewports!
- Add winter-aware weather display metadata (`WINTER_WEATHER_LABELS` / `renderWeatherSvg(id, isNight, isWinter)`): when `season === 'winter'`, `drizzle` / `rain` / `heavyRain` / `thunderstorm` display crisp snowflake/squall SVGs and labels **`Flurries` / `Snow` / `Heavy Snow` / `Blizzard`** in both the 3×3 Weather grid and the top-left Location & Weather badge (while Autumn & Sakura stay 100 % identical!).

---

### Phase W1 Verification Checklist (Required Before Pausing for Director Review)
1. **Build & Types:** `npm run typecheck` and `npm run build` pass cleanly with zero warnings/errors.
2. **Autumn & Sakura Zero-Regression Check:** Capture `Autumn 12:45 Clear` and `Sakura 12:45 Clear` (Portrait) with fixed seed/clock against `main` (`b65eb66`) — confirm **0 differing pixels** (or explain any non-zero delta strictly).
3. **Winter Visual Review Sheets (`docs/review/winter-w1-portrait.jpg` & `docs/review/winter-w1-landscape.jpg`):**
   - Portrait sheet: side-by-side of `docs/review/winter-morning-reference.jpg` vs live `Winter 12:45 Clear`, PLUS **enlarged crops** of:
     - Upper-left & lower-left 3-level bare snow-laden overhanging boughs & fine tertiary twigs (verifying dark wet bark beneath bright pillowed snow ridges, cool cerulean snow shadows, zero floating twigs/stumps, and creamy unified thin-lens DoF on foreground corner sprigs!)
     - Shoreline boulders & top-right fountain corner (verifying **real 3D extruded pillowed snow cushions** with rounded overhangs, dark wet waterline melt collars, splash-cleared fountain rock, snow ridge along bamboo *kakehi*, 3–5 clear refractive 3D crystal icicles, and frost-tipped evergreen bank grass/ferns!)
     - Pond bed & water (verifying clean winter silt/pebbles, compact dormant water plants, 2 weathered hibernating pads with zero lotus buds, lacy bare-branch floor shadows, and zero autumn leaves or sakura petals!)
   - Landscape sheet: full `Winter 12:45 Clear` + enlarged left-bank & fountain crops confirming `≤ 24 %` storm canopy reach (`≤ 50 %` portrait) and clean boulder snow caps on all 10 landscape boulders.
   - HUD fit sheet (`docs/review/winter-w1-hud.jpg`): open settings panel at `390×844`, `320×568`, and `667×375` showing 3-segment Season bar (`Autumn` / `Sakura` / `Winter`) and winter Weather grid (`Flurries` / `Snow` / `Heavy Snow` / `Blizzard`) with **0 px scroll**.
4. **Live 3-Season Toggle & Zero-Leak Audit:** Cycle `Autumn → Sakura → Winter → Autumn → Winter → Sakura → Autumn` (6+ switches) + 4 orientation resizes in headless Chromium: confirm `renderer.info.memory.geometries` and `textures` return to exact baseline, `0` console/GL errors, lily pads return intact to all 8 positions, and `localStorage` restores `winter` directly on reload with zero flash.
5. **Performance & Startup Timing:** Report draw calls & startup/switch latency in Winter vs Autumn vs Sakura.
6. **Docs:** Update `docs/PROGRESS.md` and post Phase W1 report + numbered decisions in `docs/DIRECTOR_CHANNEL.md`. **Pause for Director review before starting Phase W2.**

---

## Phase W2 Specification — Warm-Season Fauna Hibernation, Refractive Translucent Shore Ice (*Usu-gōri*), Volumetric Multi-Layer Early-Morning Pond Fog (*Asagiri*), 3D Thin-Lens Falling Snow (*Yuki* / *Botan-yuki*), Branch Snow-Shedding (*Yuki-oroshi*) & Cold-Glass Snow-Melt Beads

> **Status:** **APPROVED (D46, 2026-12-30)** in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md). Phase W3 is now unlocked.
>
> **Gate:** **UNLOCKED (D44, 2026-12-30)** — Phase W1 is `APPROVED` in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md). Claude Code may implement Phase W2 on `claude/relaxed-dijkstra-u15v6c` (keep off `main` / no PR yet per D43).

### Objective
Silence the warm-season pond life at the start of winter (D42) so frogs, terrapins, dragonflies, pond skaters, and mayflies do not share the scene with snow, shore ice, and morning steam, then bring winter's **signature three-dimensional atmospheric and optical magic** to life using Three.js to its fullest: translucent frosted shore ice where koi glide visibly beneath the crystal shelves, luminous multi-layer parallax early-morning pond steam fog curling off the cold water, true 3D thin-lens bokeh falling snow across all 4 snow intensities (passing behind AND in front of the snow-laden bare boughs), wind-shaken branch snow spindrift (*yuki-oroshi*), and gentle cold-pane snow-melt drops on `RainOnGlass`.

### Strict Scope Lock for Phase W2
- **DO implement in Phase W2:**
  1. **Warm-Season Fauna Hibernation (D42 = `A`) — `src/fauna/PondFauna.ts` & warm-season species modules:**
     - Add `winter: number` (`0..1` from `atm.winterMix`) to `FaunaWorld`.
     - When `world.winter > 0.5`:
       - **Hibernating / Absent (0 draw calls, 0 random draws, 0 boulder or pad perches occupied!):** `Frogs`, `Terrapins`, `Dragonflies`, `WaterStriders`, and `Mayflies` stay cleanly hidden/hibernating (freeing every shoreline boulder perch & rim and avoiding frogs/terrapins sitting on snow caps or dragonflies flying in snow, while releasing `Dragonflies`'s offscreen `LensPictures` cleanly!).
       - `FishShoals` and `PondSnails` remain active (calm overwintering pace tuning stays in Phase W4 alongside the winter birds).
     - On switching back to Autumn or Sakura, every warm-season species resumes cleanly with zero stale perch locks or memory leaks!
  2. **Refractive Translucent Shore Ice (*Usu-gōri* 薄氷) — `src/pond/ShoreIce.ts` *(new file)*:**
     - Dynamically generated around calm shoreline boulders & quiet left/top/bottom pond margins on init & `resize()` (strictly excluded within `fountain.plungeRadius * 2.2` around the moving waterfall plunge, keeping `≥ 72 %` of the central feeding pool completely open water!).
     - Built as 1 merged world-space mesh at `y = 0.004` (`renderOrder = 11`, right after `WaterSurface` and before `ShorelineBoulders`!) with organic scalloped collar skirts wrapping `0.18–0.46` world units off the calm boulder rims (`aEdge`: `0` outer melted water edge → `1` frozen rock-contact collar).
     - **Photorealistic Refractive Frosted Ice Shader (`SHORE_ICE_FRAGMENT`):**
       - Samples live HDR `uUnderwaterMap` (using per-fragment `vClipPos.xy / vClipPos.w`, Contract 1!) through a **5-tap frosted crystal blur** + crystalline normal refraction (`uNoiseTex`) so **koi swimming under the shelf stay softly visible and vividly colored right through the frosted glass** (matching `winter-morning-reference.jpg`!).
       - Organic fractal-warped scalloped edge with a **milky-white crystallized frost-feathered lip**, delicate internal hairline fracture glints, tiny trapped white micro-bubbles, crisp grazing Fresnel sky reflection, and subtle snow-crust accumulation near the rock contact (`aEdge > 0.72`).
       - Gently thins/clears slightly at warm sunny Midday and crispens at Dawn/Night/Snowfall (`uIceFrost`).
       - **Clean feeding & physics:** `PelletSystem` gently deflects/slides any pellet landing on a shore-ice shelf outward onto open water (zero trapped unreachable pellets!), while koi swim freely **underneath** the ice with zero obstruction!
       - **0 cost in Autumn & Sakura** (`visible = false`, geometry built only in Winter & disposed cleanly on leaving Winter).
  3. **Volumetric Rising Early-Morning Pond Haze & Steam Fog (*Asagiri* / *Kearashi*) — `src/weather/WinterFog.ts` *(new file, or owned by `WeatherEffects`)*:**
     - Add `readonly winterFogStrength: number;` to `AtmosphereState` (computed cleanly in `PondAtmosphere.ts` via `hourCurve` × `winterMix`):
       - Peaks richly during **Winter Pre-Dawn, Dawn, and Early Morning (`solarHour 4.5–9.2`, peaking `~0.85` at `06:00–07:45`)** on clear/cloudy/misty mornings!
       - Burns off organically toward crisp sunny midday (`~0.06` Clear Noon, `~0.20` Overcast), lingers lightly at Dusk/Night (`~0.26`), swells richly in `Mist` (`~0.95`), and thins smoothly in strong wind (`windStrength > 0.65`) as gusts shear steam away.
     - **Two-part 3D Rising Pond Steam & Haze Architecture (at most 2 `InstancedMesh` draw calls, `renderOrder 19.2–19.4`, `depthTest: false`):**
       - **Part A — Low Curling Haze Strata (1 `InstancedMesh`, 3 stacked layers at `y = 0.08, 0.34, 0.72`):** wind-sheared parallax layers (`uFogOffsets`, wrapped mod `1.0` with integer multipliers per Contract 6!) sampling dual-octave domain-warped seamless C² `uNoiseTex` to form **sinuous curling mist banks with clear dark-water breathing windows over the koi** (NEVER uniform grey mud!).
       - **Part B — Buoyant Rising Steam Plumes (1 `InstancedMesh`, ~24–36 soft vertical/view-tilted rising wisp ribbons & curling vapor puffs lifting cleanly off the open water from `y = 0.02 → 1.35`, fading in gently at the water surface, expanding and curling upward in the chilly breeze with `wander()` turbulence, and dissolving softly as they rise — strongest over open water and subtly concentrated near the churned waterfall splash):** under the 20° tilted camera, this gives an unmistakable, photorealistic sense of **warm-pond morning haze visibly rising up off the water** rather than flat horizontal fog!
     - **Anisotropic Mie forward scattering & lens integration:** Low Dawn/Morning sun (`dot(viewDir, sunDir)`) illuminates rising plume rims in warm luminous pearl-gold & soft winter-apricot (matching `winter-morning-reference.jpg`), transitioning to crisp silver-white in Morning sun and subtle soft lantern pearl at Night; upper plumes soften cleanly toward the lens without any hard quad edges.
     - **0 cost in Autumn & Sakura** (`visible = false` when `winterFogStrength < 0.003`).
  4. **3D Aerodynamic Thin-Lens Falling Snow (*Yuki* / *Botan-yuki*) & Branch Snow-Shedding (*Yuki-oroshi*) — `src/weather/SnowSystem.ts` *(new file)*:**
     - Expose `readonly snowStrength: number;` on `AtmosphereState`: in Winter, precipitation weather routes into `snowStrength` (`0.28 / 0.62 / 0.86 / 1.0` for `Flurries / Snow / Heavy Snow / Blizzard`) while `rainStrength = 0` (so ZERO liquid rain streaks or rain crowns appear in Winter!).
     - Paint a crisp memory-backed `DataArrayTexture` (Contract 13!) of **6 snow particle layers** (`128×128` each): 3 translucent 6-fold dendritic crystals, 2 irregular soft clumped *botan-yuki* flakes, and 1 delicate powdery *yuki-oroshi* snow-puff mote.
     - **2 depth-bucketed `InstancedMesh`es (`belowCanopy: renderOrder 25`, `aboveCanopy: renderOrder 31`, hidden when empty — at most 2 draw calls!):**
       - Up to `~280` active flakes in Blizzard (`~45` Flurries, `~120` Snow, `~210` Heavy Snow), falling slowly (`0.55–1.35` units/s) with true 3D aerodynamic flutter (`wander()`) + live travelling wind advection from `OverhangingBranches.windAt()`.
       - **Exact Unified Thin-Lens DoF (`lensBlurAt(bounds, y, z)` + `lensDisc()`):** flakes high near the camera (`y = 4.8–8.2`) blossom into **luminous silky round circular bokeh discs** (matching `winter-snow-reference.jpg` and `winter-night-reference.jpg`!), sharpening monotonically to razor-crisp tiny flakes at `y = 0` with zero quad clipping and zero oval squash under the 20° tilt!
       - **Water touchdown & melt:** flakes reaching `y = 0` over open water dissolve softly over `0.25–0.45 s` (no liquid splash crowns!); only large *botan-yuki* flakes emit whisper-faint ambient micro-dimples (`strength ~0.004`, `durationScale 0.28`, `isAmbient: true`).
       - **Branch Snow-Shedding (*Yuki-oroshi*):** hook `OverhangingBranches.takeGust()` (and expose `shedSnowFromBranch(pos, vel, count)` for Phase W4 birds!) so strong wind gusts on Clear/Windy/Snowy days visibly shake loose delicate drifting puffs of sparkling snow powder directly from the swaying bare boughs!
     - **Dynamic Boulder & Branch Snow Depth:** gently scale `SnowCaps` & `WOOD_FRAGMENT` `uSnowAccum` (`0.76` Clear → `1.0` Heavy Snow/Blizzard) as snowfall persists.
  5. **Cold Window Pane Interaction (`src/glass/RainOnGlass.ts`):**
     - Since `rainStrength = 0` in Winter, liquid rainstorm sheets naturally stay off. During Winter snowfall (`snowStrength > 0.15`), feed a gentle, calm snow-melt rate (`~0.18 × snowStrength` equivalent drizzle rate, zero aggressive streaks!) into `RainOnGlass` so sparse cold melt-beads gently collect on the glass during snowfalls and wipe cleanly with two fingers (Contract 15!), staying completely dry on Clear/Morning Fog winter days!
- **Do NOT implement in Phase W2 (saved for W3 & W4):**
  - **Do NOT** change `gardenAboveTexture.ts`, `WaterSurface.ts` *Yukimi* night reflection formulas, `PondAtmosphere.ts` full 24h winter color keyframes, `overheadLightGlsl.ts` winter lantern colors, `KoiSystem.ts` winter pacing, `PondAudio.ts` winter soundscape (Phase W3), or winter birds / overwintering shoal pace tuning (Phase W4).

### Phase W2 Verification Checklist (Required Before Pausing for Director Review)
1. **Build & Types:** `npm run typecheck` and `npm run build` pass cleanly.
2. **Warm-Season Hibernation Check (D42):** Confirm `Frogs`, `Terrapins`, `Dragonflies`, `WaterStriders`, and `Mayflies` draw `0` instances & occupy `0` perches in Winter (`Dragonflies` `LensPictures` released), `FishShoals` & `PondSnails` remain active, and switching back to Autumn/Sakura restores every warm-season species cleanly with zero stale locks.
3. **Early Morning Fog & Shore Ice Review (`docs/review/winter-w2-morning.jpg`):**
   - Time strip (`05:45 Dawn`, `07:15 Morning`, `09:30 Late Morning`, `12:45 Clear Noon`) in Portrait & Landscape side-by-side with `winter-morning-reference.jpg`, proving luminous golden-tinted curling steam tendrils with clear koi viewing windows that burn off gracefully by noon.
   - Enlarged crop of **Refractive Translucent Shore Ice (*Usu-gōri*)** showing a koi gliding visibly **beneath** the frosted crystalline shelf, scalloped white frost lip, clear open water around the fountain plunge, and zero stuck pellets.
4. **Snowfall & Thin-Lens DoF Review (`docs/review/winter-w2-snow.jpg`):**
   - 4-intensity strip (`Flurries`, `Snow`, `Heavy Snow`, `Blizzard`) side-by-side with `winter-snow-reference.jpg`, PLUS multi-frame motion strip showing snowflakes passing both **behind and in front of** bare snow-laden boughs, circular bokeh discs near the lens sharpening monotonically to `y = 0`, zero liquid rain streaks/crowns, and wind-gust *yuki-oroshi* snow puffs shedding off swaying branches on a `Clear/Windy` day.
5. **Performance & Parity Audit:** Total draw calls **≤ 115** in Winter Blizzard; Autumn & Sakura pixel-identical to Phase W1; `0` invalid pixels (Contract 2), `0` console/GL errors, constant `renderer.info.memory` across 6× 3-season toggles & resizes.
6. **Docs:** Update `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, and post Phase W2 report in `docs/DIRECTOR_CHANNEL.md`. **Pause for Director review before starting Phase W3.**

---

## Phase W3 Specification — *Yukimi* (雪見) Night Snow-Lantern Illumination, Mirrored Bare Snow-Bough Water Reflections, Winter 24h Atmosphere, Calm Cold-Water Koi & Snow-Hushed Soundscape

> **Gate:** **UNLOCKED (D46, 2026-12-30)** — Phase W2 is `APPROVED` in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md).
> **Status:** **APPROVED (D47, 2026-12-30)** in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md). Phase W4 is now unlocked.
> **Release gate (D43 = `A`; done, merged in PR #62):** Keep the Winter branch off `main` until at least Phase W3 is approved (so users never see snow without winter lighting/reflections/sound). After W3 approval, the User decides whether to open a PR and ship W1–W3 or hold until Phase W4's winter birds are ready.

### Objective
Unify all 24 hours and all 9 weather conditions of the Winter theme into one cohesive Kyoto *Yukimi* masterpiece — crisp mineral winter water clarity by day, glowing golden-rose Dawn mist, poetic ink-wash silver Overcast, breathtaking **candlelit snow-lantern *Yukimi* night illumination** reflecting bare snow-crested boughs in velvety midnight water while koi swim cleanly beneath (Contract 7), serene cold-water koi pacing, snow-hushed acoustic serenity, and bulletproof GPU context-restore survival.

### Strict Scope Lock for Phase W3
- **DO implement in Phase W3:**
  1. **Winter 24-Hour Atmosphere & *Yukimi* Overhead Light (`PondAtmosphere.ts`, `overheadLightGlsl.ts`, `OverhangingBranches.ts`, `pondConfig.ts`):**
     - Add `WINTER` palette keyframes in `PondAtmosphere.ts` (blended smoothly by `winterMix`, leaving `Autumn` and `SPRING` 100 % unchanged!):
       - **Water palette:** ultra-clear mineral slate-jade by day (`waterDeep ~0x0e2c30`, `waterShallow ~0x214f4d`), deep velvety winter midnight-navy at night (`0x05091d` / `0x111f46`).
       - **Sky & Sun:** pale golden-apricot low Dawn sun (`0xffd8b4`), crisp porcelain-azure winter Midday (`0xd4ecfc` sky, `0xfff8ee` clean white-ivory sun), steel-silver Overcast/Snow (`0xc8d8e4`), pale rose-violet winter Sunset (`0xeeb8a8`), deep crystal indigo Night.
       - **Cool blue-white winter snow-storm light:** neutralize autumn's brownish/warm-amber rain & storm cast when `winterMix > 0` (both sky/ambient and daytime overhead light in `Snow` / `Heavy Snow` / `Blizzard`), so heavy winter snowfall reads as crisp cool silver-blue rather than muddy brown-grey autumn storm light.
       - **Subtle winter mist boost at Dawn:** keep clear daytime water bright and crisp while letting Dawn/Morning fog shine luminously.
     - Add `POND_CONFIG.overheadLight.winter`:
       - `nightColor: 0xffe0b8` (warm candlelit Japanese *yukimi-dōrō* snow-lantern ivory-gold — keeps fresh snow glowing softly warm ivory, cool sapphire in snow crevices, and koi whites pure white!)
       - `nightDeepColor: 0x4c68b8` (velvety winter sapphire-indigo on the floor)
       - `snowGlow: 0.32` (calibrated so snow ridges on overhanging night boughs and boulders glow luminously under ACES + Bloom without ever clipping to flat `#ffffff`!; also tune night branch-snow brightness in `OverhangingBranches.ts` per D41 non-blocking note so night snow on boughs matches boulder caps instead of dropping dim/brown!)
       - `waterMirror`: winter-tuned `glow`, `leaves` (snow-crested bare boughs), and `backlit` gains matching `docs/review/winter-night-reference.jpg`.
     - Update `lampTintInto()` in `overheadLightGlsl.ts` to blend cleanly across `autumn`, `sakura` (`sakuraMix`), and `winter` (`winterMix`) — bit-for-bit identical when `winterMix == 0`!
  2. **Mirrored Bare Snow-Crested Boughs (`src/water/gardenAboveTexture.ts` & `src/water/WaterSurface.ts`):**
     - Add `CROWNS.winter` & `CROWN_BLUE.winter` (`[0.52, 0.54]` for clean snow-white / cool-blue snow reconstruction!) in `gardenAboveTexture.ts`:
       - Instead of leaves/blossoms, paint **interlacing bare gnarled dark winter limbs & fine forked twigs topped with bright luminous white-silver snow ridges** + broad open winter sky/lantern gaps + darker bare background branches!
     - Update `WaterSurface.ts`:
       - Add `uWinterMix` uniform (`0..1` from `AtmosphereState.winterMix`).
       - In `gardenLight()`: when `uWinterMix > 0`, mirror **crisp silver-white winter sky openings and snow-dusted bare branch silhouettes by day (Overcast/Snow)**, and **warm ivory-gold *Yukimi* lantern openings framed by glowing snow-lined dark boughs over midnight-indigo rippling water at night** (matching `docs/review/winter-night-reference.jpg`!).
       - **Strict Contract 7 Koi Skin Invariance:** Reflections run smoothly over the koi adding soft light ONLY — **0 % darkened or smudged koi pixels** by day or night! Left-bank `mirroredBough` leaves koi strictly untouched (`(1.0 - koi)`).
  3. **Calm Cold-Water Koi Serenity (`src/koi/KoiSystem.ts`):**
     - Read `atm.winterMix` smoothly in `KoiSystem`:
       - Calm cruising speed glides to `~0.72×`, rest pauses lengthen gently (`~1.35×` duration, `~1.25×` rest chance), and calm cruising depth shifts subtly deeper (`-0.18` units) beneath the cold surface & shore ice.
       - **Feeding overrides immediately:** Tapping or flicking pellets still wakes koi eagerly into `approach → feed → eat → dive` with full joyful responsiveness!
  4. **Winter Snow-Hushed Soundscape (`src/audio/PondAudio.ts`):**
     - Pass `winterMix` & `snowStrength` into `PondAudio`:
       - **Zero rain audio during snow** (`rainStrength = 0` already silences rain beds cleanly!).
       - **Acoustic snow hush (*Yuki-no-seijaku*):** Fresh snow absorbs high frequencies in real life — lower `farMistFilter` softly with `snowStrength` + `winterFogStrength`, so the world feels intimately hushed while the **bamboo *kakehi* fountain & distant temple bell** ring clear and serene!
       - **Bare-branch winter breeze (NO leafy rustle!):** In Winter, replace leafy `leaf-rustle.mp3` gusts with a soft, airy, synthesized whistling/sighing breeze through bare winter wood (`farBus`/`midBus` bandpass pink-noise gust).
       - **Zero crickets (`suzumushi`) and zero frogs** in Winter!
       - **Sparse crisp winter birdsong:** Greatly lower birdsong frequency (`~0.35×` rate, hushed during snow & heavy fog, zero spring dawn chorus) — leaving space for the winter stillness and temple bell.
     - Keep all offline synthesis fallbacks complete with **0 mandatory new MB of MP3 bloat**!
  5. **WMO Snow Weather Code Mapping (`src/weather/WeatherService.ts` / `PondEngine.ts`):**
     - *(Already completed in Phase W2 via `snowfallOf()` & `PondEngine.weatherOutside` — keep intact and verified!)*
- **Do NOT implement in Phase W3 (saved for W4):**
  - **Do NOT** add *Enaga* or *Kawasemi* birds or overwintering `FishShoals` pace tuning yet (Phase W4; warm-season fauna hibernation is already in place from Phase W2 per D42).

### Phase W3 Verification Checklist (Required Before Pausing for Director Review)
1. **Build & Types:** `npm run typecheck` and `npm run build` pass cleanly; report bundle & precache delta.
2. **Autumn & Sakura Zero-Regression Check:** Verify Autumn & Sakura `12:45 Clear`, `12:45 Storm`, and `22:00 Night` match `main` (`b65eb66`).
3. **Full Winter 24h & Weather Visual Matrix (`docs/review/winter-w3-portrait.jpg` & `docs/review/winter-w3-landscape.jpg`):**
   - Side-by-side of `docs/review/winter-night-reference.jpg` vs live `Winter 22:00 Night` (+ `Sakura 22:00 Night` and `Autumn 22:00 Night` beside it!).
   - Full progression in Portrait & Landscape: `06:15 Dawn`, `08:00 Morning`, `12:45 Clear`, `12:45 Overcast`, `12:45 Mist`, `12:45 Snow`, `12:45 Heavy Snow`, `12:45 Blizzard`, `17:30 Sunset`, `19:45 Evening`, `22:00 Night` (Clear & Snow).
   - **Contract 7 Koi Skin Audit (Winter Night & Overcast):** Measure koi pixels with vs without `gardenLight()` — confirm **0 % darkened/smudged koi pixels**, pure clean white koi under `0xffe0b8` *Yukimi* light, and luminous non-clipped snow pillows!
4. **Robustness & Mobile Parity Audit:**
   - 6× rapid 3-season cycles (`Autumn ↔ Sakura ↔ Winter`) + 4× orientation rotations: exact constant `renderer.info.memory.geometries` / `textures`, `0` console/GL errors.
   - Real GPU crash/restore (`Browser.crashGpuProcess` / `WEBGL_lose_context` + restore) in Winter mode: 3D snow caps, shore ice, icicles, bare snow boughs, winter floor bake, snowflakes, and *Yukimi* mirrored boughs all recover 100 % intact!
   - UnsignedByte fallback mode check in Winter `Dawn`, `Snow`, and `Night`: zero shader errors.
5. **Docs:** Update `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, and post Phase W3 report in `docs/DIRECTOR_CHANNEL.md`. **Pause for Director review before starting Phase W4.**

---

## Phase W4 Specification — Visual Craft Elevation (W4a, D48) & Living Winter Pond Ecosystem (W4b): *Enaga* Flock, Solitary *Kawasemi* Kingfisher & Overwintering Swimmers

> **Status:** **APPROVED (D49, 2026-12-30)** — W4a (D48) and W4b are signed off on `claude/relaxed-dijkstra-u15v6c` in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md). All four Winter phases are complete and were merged into `main` in [PR #62](https://github.com/Ilovesupermarts/koifeeding/pull/62) on the User's word on 2026-12-30 (D43).
>
> **Gate:** **CLOSED / COMPLETE (D49, 2026-12-30)** — Merged in PR #62. The four pre-existing cross-season faults (D50 = `A`) and the kingfisher that breaks off its dive over a koi (D51 = `B`) were merged in PR #63.

### Objective
1. **W4a — Visual Craft & Sakura-Parity Elevation (D48):** Fix the two flaws spotted by the User (weird step-shaped mid-left portrait rocks + short/stubby bare winter branches) and close the remaining aesthetic gap between Winter and Sakura (`sakura-s2-portrait.jpg` / `sakura-birds-portrait.jpg`) + `winter-morning-reference.jpg` (crystal-clear cold mineral water & rich evergreen anchors, glassy crystalline non-halo shore ice, sculpted snow-cap light/shadow relief, sleek velvety night ice/water).
2. **W4b — Living Winter Pond Ecosystem:** Complete the winter ecosystem to the exact biological authenticity and 3D animation standard of Sakura's white-eyes & bulbuls (PRs #51–#61): tune overwintering minnow shoals & snails below, while **flocks of *Enaga* ("Snow Fairies")** bring playful warmth to the lengthened snow-laden bare boughs and a **solitary iridescent *Kawasemi* (Japanese Kingfisher)** perches on the reshaped mid-left snow boulder and hunts over the misty winter water.

### Strict Scope Lock for Phase W4
- **DO implement first in Phase W4a (Visual Craft & Sakura-Parity — D48):**
  1. **Reshape Mid-Left Portrait Boulders (`src/config/pondConfig.ts` — `habitat.shoreline.boulders`, Director-approved cross-season fix):**
     - Replace the two portrait mid-left boulder seeds (`[-0.9, 0.13, 0.66, 0.4, 0.65, 65, 'portrait']` and `[-0.92, -0.16, 0.6, 0.38, 0.6, 66, 'portrait']`), whose plane cuts in `carveStone()` create an unnatural diagonal step/doorstop (`65`) and pinched angular wedge (`66`).
     - Select organically rounded weathered granite shapes matching the sculptural quality of the top boulders (`71` & `62`) so snow cushions wrap naturally over them in Winter AND frogs/terrapins/perches (`Perches`, `ShoreSpots`, `OpenWater`, koi clearance) remain completely natural in Autumn & Sakura. *(All other boulders and all other Autumn/Sakura rendering remain unchanged.)*
  2. **Longer, Slenderer, Calligraphic Bare Winter Branches (`src/foliage/OverhangingBranches.ts`, `src/config/pondConfig.ts` — Winter-only):**
     - Give `CanopyLook` winter-specific horizontal reach (`portraitReachFrac` ~`0.64–0.68`, `landscapeReachFrac` ~`0.30–0.34`, `maxReachWorldAtY` ~`3.5–3.7`) and sweeping `BOUGHS_WINTER` `tipReach` (`0.94–1.0` on main boughs, ~`0.45–0.50` on corner sprigs) while preserving the mid-left boulder window and central koi viewing corridor.
     - Lengthen winter leaders, side twigs, and fine sprigs (`leaderStretch` ~`1.3–1.4`, `twigStretch` ~`1.45–1.55`, longer `sprigLength`) while **slendering & tapering** the wood (trim `BOUGHS_WINTER` limb radii closer to `0.024–0.030`, finer `tip` ~`0.0020`, `wood.landscape` ~`1.08`).
     - **Calligraphic bark-vs-snow contrast:** Taper `snowCover` much lower on thin outer twigs/sprigs (`~[0.95, 0.08]`, lighter `snowPerRadius` ~`0.82`) so thicker limbs hold sculpted lumpy wind-drifted snow while delicate bare dark charcoal-bark outer sprigs with tiny crimson-umber buds extend cleanly out over the water like `winter-morning-reference.jpg`.
  3. **Crystal-Clear Cold Mineral Daytime Water & Rich Dark Evergreen Anchors (Winter-only — `pondConfig.ts`, `PondAtmosphere.ts`, `underwaterShadingGlsl.ts`, `WaterPlants.ts`, `JapaneseFountain.ts`):**
     - Eliminate the flat/chalky grey-green wash in Clear & Morning daytime winter water: reduce `winter.water.fade` from `0.36` to ~`0.16–0.20` with a cleaner cold mineral teal-jade tint, preserve crisp bright sunlit caustic webs and bold koi shadows on Clear/Morning days, and keep deep shaded stone pockets around the banks.
     - Keep winter bank greenery (`winter.greenery`) and dormant submerged tufts (`winter.plants`) **rich, deep winter-evergreen** (forest/pine green with crisp silver hoarfrost ONLY on sunlit tips, never washed-out khaki-grey) and keep the 2 dormant lily pads crisp rich olive-bronze so white snow, dark wet granite, deep evergreen, and vibrant koi sing with Sakura-level color craft.
  4. **Glassy, Crystalline, Non-Halo `ShoreIce` (Winter-only — `src/pond/ShoreIce.ts`, `src/config/pondConfig.ts`):**
     - Cut broad interior milkiness & heavy blur (`milk`, `blur`) so thin *usu-gōri* ice reads as razor-clear pane glass revealing dark water, stones, and koi cleanly beneath; focus bright white frost into **delicate scalloped melted lips (`lip`), crisp hairline cracks (`cracks`), and sparse tiny trapped bubbles (`bubbles`)**.
     - Break up symmetrical "paper-doily / halo" collars around individual boulders (make boulder collars organic & asymmetric — thinner/melted back on exposed open-water faces, fuller in sheltered notches & along the left bank).
     - **Night ice restraint:** Strongly damp `ShoreIce` ambient whiteness/sheen under `uNight` so `22:00 Night` ice reads as **sleek dark glassy midnight-indigo with subtle warm lantern glints along its scalloped lip**, never grey outlines encircling the boulders!
  5. **Sculpted Snow-Cap Relief, Calm Night Water Focus & Airy Foreground Snow Bokeh (`SnowCaps.ts`, `WaterSurface.ts`, `SnowSystem.ts`, `pondConfig.ts`):**
     - Slightly sharpen warm-sun crest vs crisp glacier-blue shadow modeling on boulder snow caps + maintain a rich dark wet-granite band below the snow rim so caps have tangible 3D weight.
     - Keep lower-pond night reflections slightly calmer/velvetier (with dark glassy night ice) so warm lantern glow and pure white koi dominate `22:00 Night` like `winter-night-reference.jpg`.
     - Ensure foreground lens-blurred snowflakes stay airy and gossamer-soft (never hard opaque discs).

- **DO implement next in Phase W4b (Living Winter Ecosystem, built on W4a's boulders & perches):**
  1. **Calm Overwintering Swimmers (`src/fauna/FishShoals.ts`, `src/fauna/PondSnails.ts`):**
     - Building on `FaunaWorld.winter` and warm-season hibernation already shipped in Phase W2 (D42):
       - **`FishShoals`:** slow peacefully (`~0.58×` cruise speed, favoring deeper stone/plant shelter, still darting smoothly when startled by a kingfisher dive or koi rush!).
       - **`PondSnails`:** creep gently and slowly on submerged rocks.
     - Keep Autumn & Sakura shoal/snail behavior bit-for-bit unchanged when `world.winter <= 0.5`.
  2. **3D Feathered Winter Bird Models & Painted Plumage (`src/fauna/birdModel.ts`, `src/fauna/BirdView.ts`):**
     - Extend `BirdKind` to `'whiteEye' | 'bulbul' | 'enaga' | 'kawasemi'` — lazily painting/holding ONLY the active season's bird textures/meshes (disposed cleanly on season switch, **0 Autumn cost, 0 Sakura regression!**; update `BirdView.render()` gating from `world.spring > 0.01` to `world.spring > 0.01 || world.winter > 0.01` so its `LensPictures` GPU sheet is active in Sakura & Winter and released cleanly in Autumn!), using the exact proven `CreatureBuilder` + multi-bone feathered wing/tail rig + inlaid eyes (`addCheekPatch()`, never bulging frog-eyes!) + exposure-woven beating wing blur (`WEAVE_DISC`) + `LensPictures` 2-layer draw (`renderOrder 30` over bare boughs, behind foreground corner snow sprigs `30.6`; `airborneOrder(y)` below boughs & at water)!
     - **Species A — *Enaga / Shima-enaga* (`enaga`, Japanese Long-tailed Tit — "Snow Fairy"):**
       - *Proportions:* Adorable round, winter-puffed compact body (`body` rings ~`1.18×` fuller than `whiteEye`!), tiny stubby black bill (`bill: [0.044, 0.015, 0.008]`), pure snow-white puffed head & crown with subtle warm cream cheek shade and bright glossy black inlaid eyes, **bold jet-black upper back/mantle & primary wings contrasted with distinctive dusty-rose/vinaceous scapular shoulders & crisp white wing-bar edging**, and an iconic **extra-long slender graduated black-and-white tail (`tail: 0.54`)**!
       - *Readability from 20° top-down + lens blur:* The high-contrast triad of **snow-white head + glossy black wings/rose shoulders + long streaming black-and-white tail** reads unmistakably both against snow-laden twigs and gliding over dark winter water!
     - **Species B — *Kawasemi* (`kawasemi`, Common / Japanese Kingfisher — "Flying Jewel"):**
       - *Proportions:* Compact muscular torso, proportionally large crested-smooth head, **signature long straight dagger-sharp dark-slate bill (`bill: [0.185, 0.022, 0.002]`)**, short stubby cobalt tail (`tail: 0.19`), short bright coral-orange feet!
       - *Plumage:* **Electric iridescent cobalt-turquoise dorsal stripe & finely speckled cerulean crown**, deep rich teal-cobalt wings with tiny turquoise covert dots, **fiery burnt-chestnut ear patches & flanks**, crisp white throat & neck-side flash! Unmistakable living jewel from above against white snow, dark bare boughs, and cold slate-jade water!
  3. **Authentic Winter Bird Behaviors (`src/fauna/CanopyBirds.ts` / `WinterBirds.ts` sharing Contract 12 flight & perch physics):**
     - **W1–W3 Integration Hooks (use what is already built):**
       - Add `snow: number` (`atm.snowStrength`) and `ice: Pick<ShoreIce, 'at'>` to `FaunaWorld` (plus an `onBranchSnow(pos, vel, count)` callback on `PondFaunaEvents` wired to `SnowSystem.shedSnowFromBranch()`).
       - Use `OverhangingBranches`'s existing `BlossomHost` bare-wood `seats` (`inBloom === false`, `clusterCount > 0`, `woodAt()`, `girthAt()`, `bearWeight()`, `shakeTwig()`): Sakura birds continue gating on `inBloom`, while winter birds activate when `world.winter > 0.5 && blossoms.clusterCount > 0`.
     - **Weather & hour rules:** Visit during calm/mild winter daylight (`solarHour 7.0–16.5`, `night < 0.15`, `world.snow <= 0.35` — i.e. Clear, Partly Cloudy, Overcast, Morning Mist, and light Flurries — and `windStrength <= 0.45`; shelter away during Heavy Snow, Blizzard, strong gales, and Night!).
     - ***Enaga* Flock (`count: [3, 4]` portrait / `[4, 5]` landscape):**
       - Flits energetically from bare snowy twig to bare snowy twig along `OverhangingBranches`'s lengthened winter wood anchors, visibly **bouncing the twigs (`bearWeight()` / `shakeTwig()`)** and **shaking loose fine shimmering snow spindrift via `onBranchSnow` → `SnowSystem.shedSnowFromBranch()`** whenever one lands or takes off!
       - **Signature winter *Enaga-dango* huddling:** Frequently shuffles tightly shoulder-to-shoulder in cozy pairs or trios along a bare snowy limb, puffing feathers slightly against the chill (respecting Contract 12's `huddleLanding` + `shuffle()` + `backUp()` so no bird ever appears belly-up or intersects a neighbor!).
       - **Shore drinking:** 2–3 birds flutter down together to drink from **unfrozen boulder rims (`ShoreSpots` where open water is within bill reach, clear of the fountain plunge) OR the scalloped outer melted edge of `ShoreIce` (`y = 0.004`, standing on solid shore ice facing open water)** so they always have reachable drinking spots even when calm boulders are ringed by shore ice!
     - **Solitary *Kawasemi* Kingfisher (`count: [1, 1]`):**
       - Arrives **alone** in fast, arrow-straight low skimming flight (`timeWay()` aerodynamics, rapid beating wings) over the misty winter water!
       - Perches patiently on a **lower bare overhanging twig** or atop a **snow-capped shoreline boulder** (`Perches` / `ShoreSpots` — lifting its perched feet cleanly onto the snow cap surface so coral-orange feet are not buried inside the 3D `SnowCaps` cushion!), bobbing its head & tail gently as it scans the minnow shoals (`FishShoals`) below.
       - **Signature Plunge-Dive (`dive` errand, rare treat ~every 35–70 s when open water is clear!):**
         - Picks a verified open-water plunge point near a fish shoal — strictly clear of shoreline boulders, `ShoreIce` (`ice.at(x, z)` depth `< -0.25` so it never dives into ice!), fountain plunge, lily pads, and koi!
         - Launches cleanly into a steep, streamlined plunge (`wings folded back along torso`), enters `y = 0` with a crisp splash (`onSplash`, `onBubbles`, `onPlop`, `WaterSpray` crystal droplets, startling nearby `FishShoals`!), emerges cleanly back out of the water in `~0.45 s` straight up to its boulder or bare branch perch, shakes sparkling water droplets from its iridescent feathers (`shake` + `WaterSpray`), and preens!
         - Strictly respects every bird rule in Contract 12: `backUp()`, `roundOthers()` collision-free planned routes, `besideBoughs()` layer crossing, `clearHeading()` on stones, startles away cleanly if tapped or if a koi gulps nearby!
- **Final Documentation Sync:** Update `CLAUDE.md`, `GEMINI.md` (strictly content-identical apart from title!), `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`, and `README.md` with Winter's module map, contracts, and user-facing features.

### Phase W4 Verification Checklist (Final Approval Gate)
1. **Build & Types:** `npm run typecheck` and `npm run build` pass cleanly; report final bundle & precache size.
2. **W4a Visual Polish Before/After Sheet (`docs/review/winter-w4-polish.jpg`):**
   - Before (`be04387`) vs After comparisons in Portrait & Landscape proving:
     - Reshaped mid-left portrait boulders (shown in **Winter, Sakura, and Autumn** so the intentional D48 boulder upgrade is verified across all three seasons, including perches/turtles/frogs!).
     - Lengthened, slendered calligraphic bare branches with dark outer twigs & winter buds beside `winter-morning-reference.jpg`.
     - Crystal-clear cold mineral daytime water (`08:00 Morning` & `12:45 Clear`) with richer dark evergreens and vivid koi beside `sakura-s2-portrait.jpg` and `winter-morning-reference.jpg`.
     - Glassier, sharper, non-halo `ShoreIce` by day (`12:45 Clear`) AND sleek dark glassy ice at `22:00 Night` beside `winter-night-reference.jpg`.
3. **Winter Bird & Ecosystem Visual Sheets (`docs/review/winter-w4-portrait.jpg`, `winter-w4-landscape.jpg`, `winter-w4-birds.jpg`):**
   - Multi-frame behavioral strips proving:
     - *Enaga* flock perching backs-up on the lengthened bare snow-laden twigs, bouncing wood, shaking loose *yuki-oroshi* snow spindrift, huddling shoulder-to-shoulder (*enaga-dango*), and drinking at boulder rims / melted ice edges.
     - *Kawasemi* kingfisher perching on bare bough & reshaped snow boulder (feet cleanly on snow surface!), skimming low over misty winter water, executing a clean plunge-dive (`entry → splash + spray + ripples → exit → perch shake`) clear of boulders/ice/koi!
   - Enlarged plumage close-ups of both *Enaga* and *Kawasemi* confirming bold readable top-down silhouettes, inlaid eyes (no bulging frog-eyes), feathered wing weave (no dotted grid), and **0 % belly-up perching (`backUp()` verified across 10+ runs, belly share ≤ 25 %)**.
4. **Ecosystem & Zero-Regression Audit:**
   - Confirm frogs, terrapins, dragonflies, water striders, and mayflies draw `0` instances & occupy `0` perches in Winter; fish shoals & snails remain calm and active; switching back to Sakura/Autumn restores all warm-weather fauna & Sakura birds cleanly!
   - Verify bird-to-bird separation (`roundOthers()`), `≤ 115` draw calls in Winter with full flock + kingfisher + snow + morning fog + shore ice + 3D snow caps, constant `renderer.info.memory` over 6× 3-season cycles, and `0` console/GL errors.
   - Verify Autumn & Sakura parity against `main` (`d1f869f`) — noting that **only** the two reshaped mid-left portrait boulders (D48) may differ in portrait, and landscape Autumn & Sakura remain **0 differing pixels**!
5. **Docs:** Sync `CLAUDE.md`, `GEMINI.md`, `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`, `README.md`, and post final Phase W4 report in `docs/DIRECTOR_CHANNEL.md`.
