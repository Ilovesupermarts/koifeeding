# Option 2 Visual Direction — Phased Implementation Roadmap & Director Spec

> **Co-Development Workflow:** **Gemini** acts as **Director** (design, architecture, phase specs, visual review). **Claude Code** acts as **Implementer** (writes & verifies code, captures headless Chromium screenshots for Director/User review, updates docs per the Co-Development Protocol).
>
> **Important:** Implement **one phase at a time**. Complete the active phase, verify it thoroughly, update the docs (`docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `README.md` as affected), and pause for Director + User review before starting the next phase.

> **State on 2026-12-25: finished.** Every phase below is approved and in `main` (PR #26). The specs stay as the record of what was asked; they no longer describe the pond everywhere. After PR #26 the User asked for changes that replace parts of them. **Do not restore these from the specs:**
>
> | Spec below | What holds now | Since |
> | :--- | :--- | :--- |
> | Phase 2: branches on springs, "3-tier wind physics" | Boughs, twigs and leaves follow irregular wind without rebound (Contract 10) | PR #27 |
> | Phases 4C, 4D: fountain stream, foam rings and strands | Clear water that bends the live picture of the pond, sheets and drops (Contract 2) | PR #28 |
> | Phase 3 and D12: lily pads in fixed pockets | Pads drift freely over the whole pond (Contract 11) | PR #30 |
> | Phases 4A–4C and D16: dark, crisp koi shadows | Soft shadows without an outline (Contract 8) | PR #33 |
> | Phases 4A–4G: "night koi-show" wall lights, night palette unchanged, koi by far the brightest | One even overhead light that follows how dark it is; lantern amber over indigo water at night; koi below the reflections (Contract 7) | PRs #39, #40, #43, #44 |
> | Phase 4C: canopy reflected as a dark tint | A true mirror image of the crowns over the pond, on dark days and at night (Contract 7) | PR #42 |
>
> New work gets a new spec. The report on PRs #27–#44 and the open decisions are in [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md).

---

## Visual North Star (Option 2 Mockup)

The User selected **Option 2** (high-canopy shallow depth-of-field overhanging branches + standing-edge perspective + natural shoreline stonework + sleek smoked-glass HUD):

1. **Subtle Standing-Over-Pond Perspective:** Instead of a rigidly flat 90° orthographic-like plan view, a gentle ~11° forward tilt from the near edge reveals 3D side relief on mossy boulders, the bamboo *kakehi* spout and pouring water arc, layered koi depth, and strong vertical parallax between high-canopy branches and the sunlit pond floor.
2. **High-Canopy Shallow Depth-of-Field Overhanging Branches:** Overhanging Japanese maple (*momiji*) boughs in the upper-left and golden ginkgo (*ichō*) + maple boughs in the lower-left protrude from the left edge closer to the camera, rendered in lush thin-lens foreground bokeh (matching `FallingLeaves`), swaying hierarchically with live weather wind and shedding leaves directly from twig tips into the pond while casting swaying dappled shadows onto the bed below.
3. **Natural Shoreline Elements & Lush Habitat:** Emergent water-worn mossy boulders framing the top edge (extending left from the bamboo fountain) and left shoreline beneath the canopy, bankside greenery tucked around the fountain stones, lush underwater eelgrass tufts, and naturally pocketed lily pads framing an open central feeding pool.
4. **Option 2 Smoked-Glass Minimal HUD:** Clean neutral dark frosted-glass top-left location/weather pill (legible over blurred canopy leaves) and vertically stacked circular dark-glass bottom-right buttons (audio waveform + settings).

---

## Phase Overview

| Phase | Scope | Status |
| :--- | :--- | :--- |
| **Phase 1** | **Subtle Standing-Over-Pond Perspective & Frustum-Accurate Bounds** | **Approved** (2026-12-22, D1–D6 answered in `docs/DIRECTOR_CHANNEL.md`) |
| **Phase 2** | **Pre-Phase-2 Glare Tuning (D5) + Overhanging Maple & Ginkgo Branches, 3-Tier Wind Physics, Bokeh & Live Leaf Shedding** | **Approved** (2026-12-22, D7–D9 answered in `docs/DIRECTOR_CHANNEL.md`) |
| **Phase 3** | **Emergent Mossy Shoreline Boulders, Bank Greenery, Landscape Fountain Framing (D3), Lily-Pad Pockets & Rotation (D6) + Landscape Detach Share (D9)** | **Approved** (2026-12-22, D10–D12 answered in `docs/DIRECTOR_CHANNEL.md`) |
| **Phase 4** | **4A–4G Complete (`20°` standing tilt, tall bamboo spout, calm portrait floor, dark koi shadows, boulders, dappled caustics, compact pads/buds, smoked-glass HUD, botanical leaf paintings, silky layered DoF & thick peak-*kōyō* canopy)** | **Approved** (2026-12-23, D26 in `docs/DIRECTOR_CHANNEL.md` — merged in PR #26, User phone test on the live site) |

---

## Phase 1 Specification — Subtle Standing-Over-Pond Perspective & Frustum-Accurate Bounds

> **Status: APPROVED (2026-12-22).** See [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md) (D1–D6) for recorded decisions. Differences from the spec accepted as part of Phase 1:
> 1. **Added:** `WaterSurface` now divides the screen UV by `w` per fragment. The old per-vertex divide is only right for a straight-down camera; under the tilt it misplaced the whole refracted image and smeared the bottom and side edges.
> 2. **Tuned (step 6):** fountain insets are now portrait `0.30 / 0.44`, landscape `0.48 / 0.61` (X / Z), so the standpipe and stones stay in view.
> 3. **Step 8:** side-entry leaves use the exact `topZ` / `bottomZ` edge instead of `halfHeight` (same result at zero tilt).
> 4. **Step 11:** the flick range limit (`distanceToBounds()`) follows the trapezoid's slanted sides.
> 5. **Step 5:** `uHalfSize` was left as `(halfWidth, halfHeight)`; the far edge did not look over-darkened.

### Objective
Upgrade the camera from pure straight-down `(0, 10.6, 0)` to a subtle standing-edge angle (`11°` forward tilt from vertical, still centered on `(0, 0, 0)`) and make every bounds- or camera-dependent subsystem mathematically frustum-accurate in both portrait and landscape—establishing clean, reusable frustum helpers for Phases 2 & 3.

### Strict Non-Goals for Phase 1
- **Do NOT** add overhanging branches or canopy shadows yet (Phase 2).
- **Do NOT** add emergent above-water shoreline boulders or restyle lily pads/habitat aesthetics yet (Phase 3).
- **Do NOT** change HUD layout, icons, or CSS yet (Phase 4).

---

### Exact Implementation Steps

#### 1. Camera Configuration — `src/config/pondConfig.ts`
Update the top-level camera parameters in `POND_CONFIG`:
- Update the file header comment (`src/config/pondConfig.ts:3-9`) to reflect the tilted standing-over-pond camera (currently stale at `y = +13.5`).
- Set:
  ```ts
  /** Camera vertical height above the water surface (world units). */
  cameraHeight: 10.4,
  /**
   * Forward tilt from straight-down vertical (degrees; 0 = pure top-down).
   * Positions the viewer at the near (+Z) edge leaning slightly over the pond looking at (0, 0, 0),
   * revealing 3D boulder relief, bamboo spout angle, and vertical parallax without distorting feeding.
   */
  cameraTiltDeg: 11,
  /** Camera vertical field-of-view in degrees (natural standing eye perspective over a real garden pond). */
  cameraFov: 42,
  ```
- **Why these exact values:** With `cameraHeight = 10.4` and `cameraTiltDeg = 11`, `cameraZ = Math.tan(11°) * 10.4 ≈ 2.022`, so the camera-to-origin distance is `√(10.4² + 2.022²) ≈ 10.595` (virtually identical apparent koi/pond scale to the prior `10.6`).
- On `y = 0` with `fov = 42°`:
  - Far (top of screen, `-Z`) visible edge: `topZ = cameraZ - cameraY * tan(11° + 21°) ≈ -4.48`.
  - Near (bottom of screen, `+Z`) visible edge: `bottomZ = cameraZ + cameraY * tan(21° - 11°) ≈ +3.86`.
  - On `y = -2.65` (pond bed), the far top edge reaches `z ≈ -6.14` (and `~1.42×` center half-width). Overscan rules below account for this with margin.

#### 2. Extend `PondBounds` — `src/types/pond.ts`
Keep `halfWidth`, `halfHeight`, and `bedDepth` for backward compatibility, and add exact frustum-on-water and camera fields:
```ts
export interface PondBounds {
  /** Visible half-width on y = 0 through the screen centre (z = 0). */
  readonly halfWidth: number;
  /** Average visible half-height on y = 0: `(bottomZ - topZ) * 0.5`. */
  readonly halfHeight: number;
  readonly bedDepth: number;
  /** World Z of the far (top of screen, -Z) visible water edge on y = 0. */
  readonly topZ: number;
  /** World Z of the near (bottom of screen, +Z) visible water edge on y = 0. */
  readonly bottomZ: number;
  /** Visible half-width on y = 0 along the far (top) screen edge (`z = topZ`). */
  readonly topHalfWidth: number;
  /** Visible half-width on y = 0 along the near (bottom) screen edge (`z = bottomZ`). */
  readonly bottomHalfWidth: number;
  /** Live camera world Y and Z (camera sits at `(0, cameraY, cameraZ)` looking at `(0, 0, 0)`). */
  readonly cameraY: number;
  readonly cameraZ: number;
}
```

#### 3. Shared Frustum Helpers — `src/utils/pondFrustum.ts` *(new pure utility)*
Create a tiny, zero-allocation helper module reused by Phase 1 subsystems AND Phase 2/3 (`OverhangingBranches`, emergent shoreline boulders). Export:
1. `pondZFromNorm(bounds: PondBounds, v: number): number`
   - Piecewise-linear anchored at origin (`v = 0 → 0`, `v = -1 → bounds.topZ`, `v = +1 → bounds.bottomZ`):
     ```ts
     return v < 0 ? -v * bounds.topZ : v * bounds.bottomZ;
     ```
   - Reduces identically to `v * bounds.halfHeight` when `cameraTiltDeg === 0`.
2. `pondHalfWidthAtZ(bounds: PondBounds, z: number): number`
   - Because the camera sits at `(0, cameraY, cameraZ)` with horizontal right axis `(+1, 0, 0)`, the frustum half-width on `y = 0` is **mathematically exact** linear interpolation in `z` between `(bounds.topZ, bounds.topHalfWidth)` and `(bounds.bottomZ, bounds.bottomHalfWidth)`:
     ```ts
     const spanZ = Math.max(bounds.bottomZ - bounds.topZ, 1e-4);
     const t = (z - bounds.topZ) / spanZ;
     return Math.max(
       bounds.bottomHalfWidth * 0.5,
       bounds.topHalfWidth + (bounds.bottomHalfWidth - bounds.topHalfWidth) * t,
     );
     ```
3. `pondXZFromNorm(bounds: PondBounds, u: number, v: number, out = { x: 0, z: 0 }): { x: number; z: number }`
   - Maps normalized `u, v ∈ [-1, 1]` onto the visible trapezoid on `y = 0`:
     ```ts
     const z = pondZFromNorm(bounds, v);
     out.x = u * pondHalfWidthAtZ(bounds, z);
     out.z = z;
     return out;
     ```
4. `pondFrustumCenterZAtY(bounds: PondBounds, y: number): number`
   - World `Z` where the camera's centre ray `(0, cameraY, cameraZ) → (0, 0, 0)` crosses horizontal plane `y`:
     ```ts
     return bounds.cameraZ * (y / Math.max(bounds.cameraY, 1e-4));
     ```
5. `pondViewScaleAtY(bounds: PondBounds, y: number): number`
   - Linear cross-section scale of the frustum at height `y` relative to `y = 0`:
     ```ts
     return Math.max(0.02, 1 - y / Math.max(bounds.cameraY, 1e-4));
     ```
   - *(Note for Phase 2: any screen point at height `y` has `z ∈ [centerZ + topZ * scale, centerZ + bottomZ * scale]` and half-width `halfWidthAtZ(z0) * scale`, giving exact left-edge branch anchoring for free!)*

#### 4. Camera Setup, Trapezoid `computePondBounds()`, Overscan & Wall Lights — `src/core/PondEngine.ts`
- **Camera setup (lines ~243-251):**
  ```ts
  const tiltRad = THREE.MathUtils.degToRad(POND_CONFIG.cameraTiltDeg);
  const cameraY = POND_CONFIG.cameraHeight;
  const cameraZ = Math.tan(tiltRad) * cameraY;
  this.camera = new THREE.PerspectiveCamera(POND_CONFIG.cameraFov, width / height, 0.5, 40);
  if (tiltRad < 1e-4) {
    this.camera.up.set(0, 0, -1);
  } else {
    this.camera.up.set(0, 1, 0);
  }
  this.camera.position.set(0, cameraY, cameraZ);
  this.camera.lookAt(0, 0, 0);
  this.camera.updateProjectionMatrix();
  this.camera.updateMatrixWorld(true);
  ```
  - Double-check screen orientation: with `cameraZ > 0` and `up = (0, 1, 0)`, forward is `(0, -cos t, -sin t)`, right is `F × up = (+1, 0, 0)`, and screen-up is `(0, +sin t, -cos t)`. So `-Z` remains screen-top, `+Z` screen-bottom, `-X` left, `+X` right — zero axis flips.
- **`computePondBounds()` (lines ~655-664):**
  - Replace the straight-down trig formula with exact ray-plane intersections against `this.waterPlane` (`y = 0`) using `this.raycaster` (calling `this.camera.updateMatrixWorld(true)` first; call after `this.camera.updateProjectionMatrix()` on resize too!):
    - Intersect NDC `(+1, +1)` → `topHalfWidth = Math.abs(hit.x)`, `topZ = hit.z`.
    - Intersect NDC `(+1, -1)` → `bottomHalfWidth = Math.abs(hit.x)`, `bottomZ = hit.z`.
    - Intersect NDC `(+1, 0)` → `halfWidth = Math.abs(hit.x)`.
    - `halfHeight = (bottomZ - topZ) * 0.5`.
    - Include `bedDepth: POND_CONFIG.bedDepth`, `cameraY: this.camera.position.y`, `cameraZ: this.camera.position.z`.
  - Keep a defensive fallback to the trig values only if an intersection somehow returns `null` (cannot happen for `tiltDeg < 90 - fov/2`).
- **Water plane & ripple overscan (lines ~254-255 & ~877-878):**
  - Change from `this.bounds.halfWidth * 2.15` / `this.bounds.halfHeight * 2.15` to:
    ```ts
    this.waterSpanX = Math.max(this.bounds.topHalfWidth, this.bounds.bottomHalfWidth) * 2.25;
    this.waterSpanZ = Math.max(Math.abs(this.bounds.topZ), Math.abs(this.bounds.bottomZ)) * 2.25;
    ```
  - **Keep `WaterSurface` and `RippleSimulation` centred at `(0, 0)`!** That preserves `worldToRippleUv()` (`u = x / waterSpanX + 0.5`, `v = 0.5 - z / waterSpanZ`), `underwaterShadingGlsl.ts` (`liveRippleCaustic`), and square-in-world ripple texels untouched, while comfortably covering the widened far `-Z` edge with generous refraction overscan.
- **Perimeter night-lighting fixtures (`syncUnderwaterLightPositions`, lines ~1415-1430):**
  - Replace `ax * halfWidth`, `az * halfHeight` with `pondXZFromNorm(this.bounds, ax, az)` so all 6 recessed wall fixtures sit cleanly against the visible pond walls (including the first fixture beside the corner fountain).
- **Audio pan (`onPelletSplash` line ~1305, `onKoiGulp` line ~1362):**
  - Divide by `Math.max(pondHalfWidthAtZ(this.bounds, z), 1)` for accurate stereo panning across the trapezoid.

#### 5. Pond Bed Overscan — `src/pond/PondBed.ts`
- At `y = -2.65`, the tilted top-of-screen ray hits `z ≈ -6.14` (and wider X), which is close to the old `halfHeight * 3.1` half-span (`±6.46`) when refraction shifts UV.
- Update `floorSpanX` / `floorSpanZ` (lines ~263-264 and ~299-300) to size from `waterSpanX * 1.7` and `waterSpanZ * 1.7` (≈ `3.82×` the max visible half-extent, keeping constructor and `resize()` signatures unchanged!), and bump `createFloorGeometry` segments from `40, 40` to `44, 44`.
- Check `bankShadeAt(vec2 xz)` in `src/utils/underwaterShadingGlsl.ts` (line 222): uses `uHalfSize`; keeping `uHalfSize` as `(bounds.halfWidth, bounds.halfHeight)` continues to darken edges softly without clipping or seam issues (verify visually at the far `-Z` top edge; if the far edge looks slightly over-darkened because `|topZ| > halfHeight`, pass `max(|topZ|, |bottomZ|)` or `(topHalfWidth, |topZ|)` as `uHalfSize` or adjust slightly).

#### 6. Top-Right Bamboo Fountain Anchor — `src/fountain/JapaneseFountain.ts`
- In `resize(bounds)` (lines ~425-455):
  - Currently anchors to `bounds.halfWidth - insetX`, `-bounds.halfHeight + insetZ`, which under an `11°` tilt would pull the fountain **inward** away from the true top-right corner `(bounds.topHalfWidth, bounds.topZ)` by ~0.35 units!
  - Update to:
    ```ts
    this.anchorX = bounds.topHalfWidth - insetX;
    this.anchorZ = bounds.topZ + insetZ;
    ```
  - Verify `aspect` calculation uses `bounds.halfWidth / Math.max(bounds.halfHeight, 0.01)` (unchanged) and confirm in portrait (`390×844`) and landscape (`844×390`) screenshots that the corner boulders, vertical *tsuka* bamboo standpipe, beveled *kakehi* spout, and pouring water stream sit tucked right into the top-right corner with zero floating gap behind the stones! Adjust `insetX`/`insetZ` slightly if needed.

#### 7. Habitat Layout & Grazing/Hiding Spots — `src/pond/PondHabitat.ts`
- **Feature stones (`rebuild`, lines ~151-157) and plant beds (lines ~205-219):**
  - Replace `u * hw`, `v * hh` with `pondXZFromNorm(bounds, u, v)` so feature clusters and plant beds stay evenly framed across the visible trapezoid from top edge to bottom edge.
- **Cobbles (lines ~160-170):**
  - Sample `v = rng() * 2 - 1`, `u = rng() * 2 - 1` scaled by `1.05`, mapped via `pondXZFromNorm`.
- **Bank stones (lines ~172-203):**
  - Place along the **trapezoid perimeter** expanded by `cfg.bankStoneNormOffset` (`1.16`):
    - Top edge at `z = bounds.topZ * off`, `x ∈ [-bounds.topHalfWidth * off, +bounds.topHalfWidth * off]`.
    - Bottom edge at `z = bounds.bottomZ * off`, `x ∈ [-bounds.bottomHalfWidth * off, +bounds.bottomHalfWidth * off]`.
    - Left & right slanted edges connecting those 4 corners!
    - *(This keeps the submerged bank stones lined cleanly outside the actual tilted view edges.)*
- **`buildSpots(bounds, fountain)` (lines ~310-318):**
  - Replace symmetric `Math.abs(x) < marginX && Math.abs(z) < marginZ` with trapezoid margins matching `KoiSystem`:
    - `minZ = Math.min(-1.45, bounds.topZ * 0.80) * 0.94`
    - `maxZ = Math.max(1.45, bounds.bottomZ * 0.80) * 0.94`
    - `maxX = Math.max(1.05, pondHalfWidthAtZ(bounds, z) * 0.80) * 0.94`
    - `inside(x, z)` checks `z > minZ && z < maxZ && Math.abs(x) < maxX` (plus existing fountain clearances).

#### 8. Camera-Relative Falling Leaves — `src/foliage/FallingLeaves.ts`
- **`syncLeaf()` (lines ~407-481):**
  - Line 409 & 416: replace `POND_CONFIG.cameraHeight` and `(p.x, p.y - cameraY, p.z)` with:
    ```ts
    const { cameraY, cameraZ } = this.host.bounds;
    const view = this.tmpView.set(p.x, p.y - cameraY, p.z - cameraZ).normalize();
    ```
  - Line 453-455 (`uBlur`): keep thin-lens blur strictly `0` for `p.y <= cfg.focusDepth` (Contract 9 — zero touchdown pop!):
    ```ts
    const blur =
      cfg.lensAperture *
      THREE.MathUtils.clamp((p.y - cfg.focusDepth) / (cameraY - cfg.focusDepth), 0, 1);
    ```
  - Line 464-468 (near-camera fade): use actual 3D Euclidean distance from the camera so a leaf approaching `(0, cameraY, cameraZ)` fades cleanly before clipping the `0.5` near plane:
    ```ts
    const distFromCamera = Math.hypot(p.x, cameraY - p.y, p.z - cameraZ);
    leaf.material.opacity = THREE.MathUtils.smoothstep(
      distFromCamera,
      cfg.nearFadeStart,
      cfg.nearFadeEnd,
    );
    ```
- **`spawn()` (lines ~345-385):**
  - Target landing point (`lines 349-353`):
    - Sample `targetZ = pondZFromNorm(bounds, (Math.random() * 2 - 1) * 0.84)` and `targetX = (Math.random() * 2 - 1) * pondHalfWidthAtZ(bounds, targetZ) * 0.84`.
  - Near-lens start (`lines 360-366`):
    - Clamp `y` safely below `bounds.cameraY - 0.7` (since `cameraHeight` changed `10.6 → 10.4`, also check `nearStartYMin/Max` in `pondConfig.ts` — e.g. `8.9..9.5` so leaves stay nicely above `nearFadeStart = 0.75` from `cameraY = 10.4`!).
    - Centre the spawn frustum at height `y` around `(0, pondFrustumCenterZAtY(bounds, y))`:
      ```ts
      const view = pondViewScaleAtY(bounds, y);
      const centerZ = pondFrustumCenterZAtY(bounds, y);
      const localZ = pondZFromNorm(bounds, Math.random() * 2 - 1) * view * 1.1;
      z = centerZ + localZ;
      x = (Math.random() * 2 - 1) * pondHalfWidthAtZ(bounds, localZ / Math.max(view * 1.1, 1e-4)) * view * 1.1;
      ```
  - Side-entry start (`lines 366-382`):
    - Offset `z` by `+ pondFrustumCenterZAtY(bounds, y)` and use `bounds.topHalfWidth`/`bounds.halfHeight` scaled by `pondViewScaleAtY(bounds, y)` so leaves blow in from just outside the actual tilted screen edge!

#### 9. Floating Foliage & Lily Pads — `src/foliage/PondFoliage.ts`
- **`onLeafLanded` (lines ~244-247):**
  - Replace symmetric `Math.abs(position.x) > halfWidth + 0.4 || Math.abs(position.z) > halfHeight + 0.4` with:
    ```ts
    const hwAtZ = pondHalfWidthAtZ(this.bounds, position.z);
    if (
      Math.abs(position.x) > hwAtZ + 0.4 ||
      position.z < this.bounds.topZ - 0.4 ||
      position.z > this.bounds.bottomZ + 0.4
    ) {
      return;
    }
    ```
- **Wrap / culling bounds (`update` lines ~458-459, `567`, `sinkOldestLeaf` lines ~1023-1024):**
  - Use `bounds.topZ - 0.95` / `bounds.bottomZ + 0.95` for Z wrap, and `pondHalfWidthAtZ(bounds, leaf.position.y)` for X bounds so leaves never vanish prematurely along the wider far `-Z` edge.
- **Lily pad initial placement (`buildLilyPads`, lines ~1125-1145) & initial autumn leaves (`buildAutumnLeaves`, lines ~1405-1437):**
  - Map cluster `[nx, nz]` via `pondXZFromNorm` (with the existing minimum floor sizes for very narrow screens), and update `approxFountainX = bounds.topHalfWidth - 0.55`, `approxFountainZ = bounds.topZ + 0.55`.

#### 10. Rain & Storm Coverage — `src/weather/WeatherEffects.ts`
- **Raindrop spawn target (lines ~661-664):**
  ```ts
  const targetZ = pondZFromNorm(bounds, (Math.random() * 2 - 1) * 1.04);
  const targetX = (Math.random() * 2 - 1) * pondHalfWidthAtZ(bounds, targetZ) * 1.04;
  ```
- **Raindrop impact check (line ~558):**
  ```ts
  const hwAtZ = pondHalfWidthAtZ(bounds, d.z);
  if (Math.abs(d.x) <= hwAtZ * 1.06 && d.z >= bounds.topZ * 1.06 && d.z <= bounds.bottomZ * 1.06) {
  ```
- *(Ensures no dry band along the deeper `-Z` top edge during drizzle/rain/storms!)*

#### 11. Koi & Pellet Bounds + View Vector — `src/koi/KoiSystem.ts`, `src/koi/KoiMaterial.ts`, `src/food/PelletSystem.ts`
- **`src/koi/KoiMaterial.ts` (line 249):**
  - Replace hardcoded `vec3 V = normalize(vec3(0.0, 1.0, 0.05));` with:
    ```glsl
    vec3 V = normalize(cameraPosition - vWorldPos);
    ```
  - Gives koi physically consistent scale sheen, glassy eye catchlights, and night sheen under the tilted perspective.
- **`src/koi/KoiSystem.ts`:**
  - Steering margins (`lines ~303-304` and all references to `marginX`/`marginZ` in `update()` / `canStartRest()`): use `minZ = Math.min(-1.45, bounds.topZ * 0.80)`, `maxZ = Math.max(1.45, bounds.bottomZ * 0.80)`, and `marginX = Math.max(1.05, pondHalfWidthAtZ(bounds, snout.z) * 0.80)`.
  - Hard clamp (`lines ~1053-1056`): `hardX = pondHalfWidthAtZ(bounds, snout.z) + 1.5`, `snout.z` clamped to `[bounds.topZ - 1.5, bounds.bottomZ + 1.5]`.
  - Initial koi spawn (`lines ~1557-1558`): use `pondXZFromNorm` or `topZ`/`bottomZ`.
- **`src/food/PelletSystem.ts`:**
  - `flick()` (`lines ~248-300`): clamp `originZ` and `targetZ` against `[bounds.topZ * 0.87, bounds.bottomZ * 0.87]` (and `* 0.91` for target) and X against `pondHalfWidthAtZ(bounds, z) * 0.87` / `0.91`.
  - `update()` (`lines ~350-351`): keep floating pellets inside `[bounds.topZ * 0.94, bounds.bottomZ * 0.94]` and `±pondHalfWidthAtZ(bounds, p.position.z) * 0.94`.

---

### Critical Invariants to Preserve (Contracts 1–9)
- Water surface remains strictly at `y = 0`; pond bed at `y = -POND_CONFIG.bedDepth` (`-2.65`).
- `RippleSimulation` stays square-in-world texels, centred at `(0, 0)`, with lossless resize. Ripples must stay round in world space from top edge to bottom edge.
- `screenToWaterWorld()` uses `THREE.Raycaster` against `y = 0` — verify zero pointer offset anywhere on screen.
- `FallingLeaves` MUST reach `y = 0` with `uBlur === 0` and match floating leaves seamlessly (Contract 9).
- Zero procedural `hash21` / `fract(sin(...))` added (Contract 6).
- Zero per-frame heap allocations in `update()` loops (pass/reuse scratch objects if calling `pondXZFromNorm`).
- `CLAUDE.md` and `GEMINI.md` updated identically (Contract 1 camera description + new `src/utils/pondFrustum.ts` in module map).

---

### Verification & Director Review Checklist for Phase 1
Before stopping for Director + User review, Claude Code must verify and report:
1. **Build:** `npm run typecheck && npm run build` passes with zero errors or new warnings.
2. **Zero-tilt identity check:** Verify mathematically (or via quick script) that setting `cameraTiltDeg = 0` makes `pondZFromNorm`, `pondHalfWidthAtZ`, `pondFrustumCenterZAtY`, and `computePondBounds` match the previous straight-down equations identically.
3. **Headless Chromium visual checks** (capture & inspect screenshots at both **portrait `390×844`** and **landscape `844×390`**, seeded `Math.random`):
   - **Midday Clear (12:45):** Confirm natural standing-edge 3D relief on the top-right bamboo fountain & stones, crisp open water with **zero dark border gaps or refraction edge bleed** along the far top (`-Z`) edge (both water surface and pond bed), and round concentric ripples.
   - **Rain / Thunderstorm:** Confirm raindrops and impact rings cover the entire top edge with no dry strip.
   - **Night (22:00):** Confirm all 6 recessed perimeter wall fixtures wash the visible walls evenly with no floating seam.
   - **Interactive sanity check:** Simulate taps near all 4 corners (top-left, top-right near fountain, bottom-left, bottom-right) and confirm pellets land accurately at the tapped screen coordinates; confirm falling leaves enter smoothly, sharpen to `0` blur at `y = 0`, and land cleanly without popping or disappearing near the top edge.
   - **Resize / Rotation check:** Resize `390×844 → 844×390 → 390×844` and confirm zero console/page errors, intact ripples, re-anchored fountain, and rebuilt habitat.
4. **Docs updated in the same commit:** `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, and mark Phase 1 status in this file (`docs/OPTION2_ROADMAP.md`) as **Implemented — Awaiting Director Review**.

---

## Pre-Phase-2 Prep (Decision D5) — Midday Clear Sun-Glare Tuning

> **Execute as a small, focused commit right before Phase 2** (no separate Director stop needed — include 12:45 Clear in the Phase 2 contact sheets so D5 and Phase 2 are reviewed together).

### Problem Observed in Phase 1 Contact Sheets
At **12:45 Clear**, `sunDir` is nearly overhead and aligns closely with `viewDir` across the pond centre, pushing `ndothMacro`/`ndothMicro`/`ndothGlint ≈ 1.0`. In `src/water/WaterSurface.ts` (lines ~304–349):
- `ggxRippleRibbon = ggxDistribution(ndothMicro, specRough) * 0.024` (with `specRough ≈ 0.048`, `ggx(1, 0.048) ≈ 138`) + `rippleSpecGain` baseline (`0.22`) pushes broad calm meso-swells to `2.0–2.8` HDR.
- `ggxNeedle` + `sharpCrestPinpoint` with `glitterMask` calm baseline (`0.28`) + `totalSlope` (`0.65`) pushes calm water to `3.0–4.6` HDR.
- Because `UnrealBloomPass` threshold is `1.04`, those broad calm-water highlights bloom into a giant white cloud covering ~50–60 % of the koi.

### Exact Tuning Target (`src/water/WaterSurface.ts`)
1. **Separate calm swells from active ripple crests:**
   - Lower the calm-water floor on `rippleSpecGain` (`0.22` → `~0.05–0.07`) and keep active `rippleSlope` as the main driver so calm water stays transparent jade-teal while fountain rings, koi wakes, rain rings, and pellet splashes still catch crisp sky/sun glints.
   - Lower the calm-water floor on `glitterMask` (`0.28` → `~0.03–0.05`) and reduce the `totalSlope` (`mesoBreezeGrad`) contribution (`0.65` → `~0.18–0.25`) so gentle background swells only produce sparse, delicate pinpoints instead of solid glare sheets.
2. **Keep broad specular ribbon below bloom threshold at high sun:**
   - Scale down `ggxRippleRibbon` (`0.024` → `~0.011–0.014`) and `ggxSoftSheen` (`0.015` → `~0.006–0.008`) and cap `liquidSpec` (e.g. `min(0.95, ...)` instead of `2.8` on clear/high-sun water, or scale down when `sunDir.y > 0.65`) so broad swells never trigger `UnrealBloomPass` (`1.04`).
   - Tighten `diamondGlitter` (`ggxNeedle` `0.0085` → `~0.0035`, `sharpCrestPinpoint` exponent tighter / gain `3.6` → `~1.8–2.2`, cap `min(2.2, ...)`) so bloom fires **selectively** on crisp individual ripple-crest sparkles, not wide patches.
3. **Preserve other lighting states:**
   - Sunset/dawn grazing golden warmth (lower `sunDir.y`), overcast/rain diffused sky sheen (`diffusedGlare`), and night koi-show/moonlight glints must remain natural and balanced.
4. **Acceptance criterion:** In 12:45 Clear screenshots (portrait & landscape), **every koi, mossy stone, and golden sun caustic across the pond centre is clearly legible** (comparable to Overcast and the Option 2 mockup), with only fine sparkling highlights on the fountain rings and wave crests.

---

## Phase 2 Specification — Overhanging Maple & Ginkgo Branches, 3-Tier Wind Physics, Shallow-DoF Bokeh & Live Leaf Shedding

> **Status: APPROVED (2026-12-22).** See [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md) (D7–D9) for recorded decisions. Refinements accepted as part of Phase 2:
> 1. **Leaves:** one array texture (`THREE.DataArrayTexture`, 5 leaves × 2 blur tiers) and one `InstancedMesh` sorted by height, instead of one mesh per tier. `createBokehLeafTexture()` therefore takes all leaves and both radii (`8` and `12` px). Same one fetch per pixel, one draw call fewer.
> 2. **Wood:** camera-facing ribbons with the lens blur computed exactly per pixel, instead of tubes with an `N·V` edge fade.
> 3. **Leaf size:** `0.46–0.70`, smaller than other falling leaves (D8).
> 4. **Added for a seamless hand-over:** the detachment also carries `shade`; the falling leaf keeps the canopy's backlight, shade and baked blur and eases them out; canopy leaves have the standard material's sun sheen; leaves that cover no other leaf are likelier to fall.
> 5. **Added to hold the 30 % / 20 % limits in a storm:** `swayRoom`, which limits the total sway toward the pond.
> 6. **Tuned:** `shadowOpacityMax 0.36`, larger shade clusters, lower flutter, slower gust fronts. A falling leaf above the canopy (`y > 7.1`) draws in front of it.
> 7. The `windy` preset's real wind strength is `0.86` (the text below assumes ≈ `0.55`) and `clear` is `0.16`.
> **Reference:** Option 2 visual mockup (high-canopy overhanging maple & ginkgo boughs hugging the left margin in lush foreground bokeh, casting dappled shadows below and shedding leaves that sharpen as they fall onto the pond).

### Objective
Add living overhanging Japanese maple (*momiji*) and golden ginkgo (*ichō*) tree branches protruding from the **left edge** of the screen at high canopy height (`y ≈ 5.5–7.2`), rendered in photographic shallow depth-of-field bokeh at **60 fps on mobile (1 texture fetch/pixel)**, animated by **real-world 3-tier coupled wind physics**, shedding leaves directly from swaying twig tips into the existing `FallingLeaves` aerodynamic simulation, and casting swaying dappled shadows onto the pond floor below.

### Strict Non-Goals for Phase 2
- **Do NOT** add emergent above-water shoreline boulders, bank greenery, or re-lay lily pads yet (Phase 3 — including D3 landscape fountain framing and D6 lily-pad rotation).
- **Do NOT** modify HUD layout, button stacking, icons, or CSS yet (Phase 4).

---

### Exact Implementation Steps

#### 1. Extract & Share Leaf Canvases + Pre-Convolved Bokeh Textures — `src/foliage/leafTexture.ts` & `src/foliage/PondFoliage.ts`
To guarantee zero color/shape mismatch between canopy leaves, falling leaves, and floating leaves—and **1 texture fetch per pixel** for ~120 overlapping canopy leaves:
- Move the procedural leaf canvas painters out of `PondFoliage.ts` into `src/foliage/leafTexture.ts` (exported):
  - `paintGinkgoLeafCanvas(lightGold: string, deepGold: string): HTMLCanvasElement`
  - `paintMomijiLeafCanvas(brightRed: string, deepRed: string): HTMLCanvasElement`
  - `PondFoliage.createLeafTextures()` calls these painters and passes the resulting canvases to `createLeafTextureFromCanvas()` (existing sharp mipmapped textures unchanged) **and** retains/passes the painted canvases to `OverhangingBranches` (so canvases are painted once at startup).
- Add `createBokehLeafTexture(srcCanvas: HTMLCanvasElement, blurRadiusPx: number): THREE.DataTexture` in `src/foliage/leafTexture.ts`:
  - Renders `srcCanvas` centered into a `256×256` padded scratch canvas (scaled to `~0.76` of the frame so the blur disc never clips against the UV edges!).
  - Performs a **pure-JS premultiplied-alpha bokeh blur** on the pixel buffer (e.g., 2-pass separable Gaussian or a disc kernel on a `128×128` downsampled working buffer; **do NOT rely on `ctx.filter`** because iOS/older WebKit support is inconsistent and black-edge fringes occur without premultiplication).
  - Unpremultiplies RGB where `a > 0` and fills transparent texels (`a < 8`) with the leaf's mean colour (same fringe-free technique as `createLeafTextureFromCanvas`), returning a `THREE.DataTexture` (`SRGBColorSpace`, `LinearMipmapLinearFilter`, `LinearFilter`, `generateMipmaps = true`).
  - Pre-bake **2 depth-tier bokeh textures per variant** matching `FallingLeaves`'s thin-lens blur formula (`lensAperture * (y - focusDepth) / (cameraY - focusDepth)`):
    - **Tier 0 (outer/lower twig tips, `y ≈ 5.5–6.1`):** soft bokeh (`blurRadiusPx ≈ 6–8` on the `128` working grid — gently blurred edges, leaf lobes/ginkgo fans clearly recognizable).
    - **Tier 1 (inner/upper canopy closer to lens, `y ≈ 6.2–7.2`):** lush foreground bokeh (`blurRadiusPx ≈ 11–14` — creamy glowing Option 2 bokeh framing the screen margin).
- Add `createCanopyShadowClusterTexture(canvases: readonly HTMLCanvasElement[]): THREE.DataTexture` (or `CanvasTexture`) in `src/foliage/leafTexture.ts`:
  - Stamps 4–5 rotated leaves + thin twig strokes into a `128×128` soft silhouette canvas and applies a soft penumbra blur (pre-blurred sun shadow for high-altitude branches) — reused across all dappled canopy shadow instances in `underwaterScene`.

#### 2. Configuration Block — `src/config/pondConfig.ts`
Add `POND_CONFIG.foliage.branches` with all tunable parameters centralized:
- Canopy elevation range: `heightMin: 5.5`, `heightMax: 7.1` (tier split at `blurTierSplitY: 6.15`).
- Portrait & landscape max inward reach: `portraitReachFrac: 0.30`, `landscapeReachFrac: 0.20`, `maxReachWorldAtY: 1.65` (so wide screens don't stretch giant branches across the pond).
- Leaf sizing & density: `leafCountTarget` (~`105–135` total across all boughs, kept crisp and light on mobile fill-rate), `momijiScaleMin/Max`, `ginkgoScaleMin/Max`, `quadPadScale` (accounts for the `0.76` canvas inset padding so canopy leaves match `LEAF_PLANE_SIZE` in world units when they detach!).
- 3-tier wind tuning:
  - `calmBreezeAmp`: subtle breathing sway even when `windStrength ≈ 0.08` (`clear` weather).
  - `boughFreqMin/Max` (`0.34–0.52` Hz), `boughDamping` (`0.40`), `boughBendGain` (tip deflection scales quadratically `s²` with `windStrength` + gust).
  - `twigFreqMin/Max` (`0.82–1.30` Hz), `twigLagGain`, `twigBendGain`.
  - `leafFlutterFreqMin/Max` (`1.6–2.9` Hz), `leafFlutterAmpCalm`, `leafFlutterAmpWind`.
  - `gustIntervalMin/Max` (`4.5–11.5` s, shorter in wind), `gustDurationMin/Max` (`1.8–4.2` s), `gustStrengthWindGain`.
- Detachment & regrowth:
  - `branchDetachShare: 0.72` (fraction of `FallingLeaves.spawn()` calls that detach directly from a visible swaying branch leaf; remaining `0.28` keep existing off-screen / near-lens spawns).
  - `detachCooldownSec: 18` (minimum wait before a detached socket starts budding back), `regrowDurationSec: 28` (slow smooth scale-in `0 → 1` so branches stay full over long sessions).
  - `gustRecoilKick`: brief subtle recoil impulse on the twig when a leaf snaps free.
- Canopy shadow & lighting:
  - `shadowOpacityMax: 0.34` (scaled by `directLightStrength * (1 - cloudCover * 0.72) * (1 - nightFactor)`), `shadowSunReachScale: 0.24`, `backlitTranslucency: 0.42`, `nightRimGain: 0.55`.

#### 3. Hierarchical Branch Architecture & Wind Simulation — `src/foliage/OverhangingBranches.ts` *(new module)*
Build a self-contained, zero-per-frame-allocation module owned by `PondFoliage`:
- **Public API:**
  - `public readonly surfaceGroup = new THREE.Group()` (Pass 2, added to `PondFoliage.surfaceGroup`).
  - `public readonly shadowGroup = new THREE.Group()` (Pass 1, added to `PondFoliage.shadowGroup`).
  - `constructor(bounds: PondBounds, leafCanvases: Readonly<Record<LeafKind, readonly HTMLCanvasElement[]>>, mood: MoodPreset, underwaterLightPositions: readonly THREE.Vector3[], noiseTexture: THREE.Texture)`
  - `resize(bounds: PondBounds): void` — re-anchors all boughs to the new left frustum edge (portrait ↔ landscape) cleanly without leaking GPU resources.
  - `setWind(strength: number, dirX: number, dirZ: number): void`
  - `applyMood(mood: MoodPreset, lerpFactor?: number): void`
  - `setLightningFlash(flash: number): void`
  - `update(dt: number, elapsedTime: number, bounds: PondBounds): void`
  - `tryDetachLeaf(preferredKind?: LeafKind): Readonly<BranchLeafDetachment> | null` — returns a reused scratch object `{ kind, variant, scale, position, velocity, quaternion, branchZone: 'upper' | 'lower' }`, hides the detached canopy leaf, and applies a small recoil impulse to its twig.
  - `dispose(): void`
- **Option 2 Left-Edge Composition (4 seeded boughs, deterministic PRNG):**
  1. **Upper-left primary Japanese maple (*momiji*):** Anchored off the upper-left edge (`u = -1.08`, `v = -0.82`, root `y = 6.95` sloping gently to tip `y = 5.85`), arching inward and slightly downward (`+X, +Z`), bearing 4–5 forked secondary twigs and ~45 crimson/vermilion/warm-orange maple leaves (with a slight golden-amber leaf accent mixed in).
  2. **Upper-left companion maple shoot:** Anchored slightly lower (`u = -1.08`, `v = -0.52`, root `y = 6.55` → tip `y = 5.65`), extending gracefully inward with 3 twigs and ~25 maple leaves, framing the upper-left pond corner while keeping the centre completely open.
  3. *(Open mid-left breathing pocket around `v ∈ [-0.15, +0.20]` — koi and left stones remain clearly visible between upper and lower boughs, matching Option 2!)*
  4. **Lower-left golden ginkgo (*ichō*) bough:** Anchored off the lower-left edge (`u = -1.08`, `v = +0.58`, root `y = 6.35` → tip `y = 5.55`), arching gently up-right (`+X, -Z`) with 3–4 twigs and ~30 golden fan-shaped ginkgo leaves.
  5. **Lower-left crimson maple accent bough:** Anchored slightly higher/overlapping (`u = -1.08`, `v = +0.76`, root `y = 6.85` → tip `y = 5.95`), curving inward with 2–3 twigs and ~22 vivid scarlet maple leaves layered naturally above the ginkgo fans (mirroring Option 2's warm red+gold lower-left cluster!).
  - Anchor every bough root using `pondFrustum.ts`:
    - `z0 = pondZFromNorm(bounds, v)`
    - `scale = pondViewScaleAtY(bounds, rootY)`
    - `rootX = u * pondHalfWidthAtZ(bounds, z0) * scale`
    - `rootZ = pondFrustumCenterZAtY(bounds, rootY) + z0 * scale`
  - Ensure no bough ever protrudes past `30%` width in portrait or `20%` width in landscape (`Math.min(visibleWidthAtY * reachFrac, maxReachWorldAtY)`).
- **Wood / Bark Geometry & Soft Bokeh Silhouette:**
  - Build a single merged `BufferGeometry` (`DynamicDrawUsage` on `position`/`normal`, ~400–600 vertices total across all boughs & forked twigs) deformed on CPU each frame from the live 3-tier skeletal nodes (`< 0.05 ms/frame`).
  - Tapering dark weathered bark (`ShaderMaterial` in `surfaceScene`, `transparent: true`, `depthWrite: false` or alpha-feathered edges, `renderOrder = 28`):
    - Samples shared `uNoiseTex` (Contract 6 — **zero** `hash21`) for subtle bark grain.
    - Soft optical bokeh edge fade (`smoothstep(0.0, edgeSoftness, abs(dot(N, V)))` scaled by the vertex's height tier) so limbs and fine twigs read with matching photographic depth of field rather than razor-sharp polygons next to blurred leaves!
    - Lit by sun diffuse, ambient fill, `NIGHT_LIGHTING_GLSL` soft underglow from the left wall fixtures at night, and `uLightningFlash`.
- **Leaf Instances & Backlit Translucency Shader:**
  - Group canopy leaves by `(kind, variant, blurTier)` into compact `InstancedMesh`es (or a single texture atlas → 2 `InstancedMesh`es, one per blur tier, `frustumCulled = false`, `depthWrite: false`, `transparent: true`, `renderOrder = 29` for Tier 0 lower tips and `30` for Tier 1 upper bokeh).
  - **1 texture fetch per pixel** sampling the pre-convolved bokeh leaf textures!
  - Fragment shader:
    - Samples bokeh texture, discards `a < 0.01`.
    - Supports `LEAF_UNDERSIDE_GLSL` when tilted underside-up.
    - **Warm backlit translucency** (Option 2 signature look): sunlight filtering through translucent autumn leaves (`backlit = uSunColor * leafAlbedo * uDirectLightStrength * backlitTranslucency * (0.55 + 0.45 * skyWrap)`), dimmed smoothly on overcast/rain/dusk and dropping to `0` at night.
    - **Night lighting (`NIGHT_LIGHTING_GLSL`):** subtle upward aqua-warm catchlight on lower leaves near the left perimeter fixtures (`nightRimGain`), keeping upper canopy a rich dark nighttime silhouette so the lit koi stay the star.
    - **Lightning:** brief cool rim gleam via `uLightningFlash`.
    - Linear HDR output (no manual gamma encoding — Contract 2).
- **3-Tier Coupled Wind Physics (Real Tree Feel):**
  - Maintain a traveling **gust field** (`gustWave(x, z, elapsedTime)`) along `(windDirX, windDirZ)`: combines 2–3 incommensurate slow swells + intermittent stochastic gusts (more frequent & stronger as `windStrength` rises from `0.08` clear → `0.55` windy → `0.85+` storm), so upper-left and lower-left boughs sway organically out of phase rather than moving as a single rigid block.
  - **Tier 1 (Primary bough):** 2nd-order damped spring (`sway`, `swayVel`) driven by wind force along `windDir` + gust surge; node deflection scales as `s²` (cantilever beam: anchored root moves `0`, tip swings smoothly with subtle vertical lift/dip).
  - **Tier 2 (Secondary twigs):** Each twig has its own faster damped spring (`twigSway`, `twigVel`) inheriting its parent anchor's live position, tangent, and velocity plus higher-frequency lateral flex & gentle twist.
  - **Tier 3 (Individual leaves):** Each leaf sits at its live twig socket, adding rapid petiole pitch/roll/yaw flutter (`sin/cos` harmonics scaled by `windStrength` + instantaneous gust) and leaning slightly downwind during strong gusts. Compute each socket's instantaneous world velocity `(pos - prevPos) / dt` (only on detachment or lazily tracked on twig tips) so detached leaves inherit true twig momentum!
- **Swaying Dappled Canopy Shadows (`shadowGroup`, Pass 1):**
  - One `InstancedMesh` (`renderOrder = 2`, `frustumCulled = false`, `transparent: true`, `depthWrite: false`) with ~16–24 dappled shadow clusters mapped 1-to-1 to the secondary twigs and bough tips, using `createCanopyShadowClusterTexture`.
  - Every frame, project each twig's live swaying world `(x, y, z)` along `(sunOffsetX, sunOffsetZ)` onto `y = -bounds.bedDepth + 0.11` with reach `(bounds.bedDepth + y) * shadowSunReachScale`.
  - Modulate shadow material opacity smoothly by `shadowOpacityMax * clamp(directLightStrength, 0, 1) * (1 - cloudCover * 0.72) * (1 - nightFactor)` so crisp dappled shadows dance on the pond bed in midday sun and dissolve naturally in overcast, rain, and night.

#### 4. Seamless Live Leaf Detachment — `src/foliage/FallingLeaves.ts`, `src/foliage/leafFlight.ts`, `src/foliage/PondFoliage.ts`
- **`src/foliage/leafFlight.ts`:**
  - Extend `launch(...)` with optional `initialVelocity?: THREE.Vector3` and `initialQuaternion?: THREE.Quaternion` parameters:
    - When provided (detaching from a branch), initialize `this.quaternion.copy(initialQuaternion)` and `this.velocity.copy(initialVelocity)` (adding only a tiny gentle downward release nudge so the leaf peels naturally off the twig with zero visual pop!).
    - When omitted (off-screen/near-lens spawn), preserve existing random pose/velocity behavior identically.
- **`src/foliage/FallingLeaves.ts`:**
  - Extend `FallingLeafHost` with optional `tryDetachBranchLeaf?: (preferredKind?: LeafKind) => Readonly<BranchLeafDetachment> | null`.
  - In `spawn()`:
    - With probability `POND_CONFIG.foliage.branches.branchDetachShare` (`0.72`), call `host.tryDetachBranchLeaf?.()`.
    - When a branch leaf detaches:
      - Copy its exact `kind`, `variant`, `scale`, starting `position`, `velocity`, and `quaternion`!
      - **Pond-wide landing distribution (addressing Claude's Phase 1 `+X/+Z` drift note):**
        - If `branchZone === 'upper'` (upper-left maple), pick an open-water landing target over `u ∈ [-0.45, +0.78]`, `v ∈ [-0.76, +0.40]` via `pondXZFromNorm` (so leaves gently glide across the upper and central pond, not all piled at the bottom-left!).
        - If `branchZone === 'lower'` (lower-left ginkgo/maple), pick an open-water landing target over `u ∈ [-0.45, +0.75]`, `v ∈ [-0.15, +0.76]`.
      - Call `leaf.flight.launch(pos.x, pos.y, pos.z, targetX, targetZ, velocity, quaternion)`.
      - Immediately call `syncLeaf(leaf, elapsedTime)` on the spawn frame so the leaf renders on the exact frame the canopy leaf hides (zero 1-frame blink!).
    - Keep `renderOrder` layering coherent: falling leaves above `y > 0.28` use `21 + p.y` (so a leaf detached at `y = 5.8` draws at `26.8`, neatly **beneath** twigs `28` and bokeh canopy leaves `29–30`, emerging naturally from under the foliage as it drops!).
- **`src/foliage/PondFoliage.ts` & `src/core/PondEngine.ts`:**
  - Update `PondFoliage` constructor to accept `underwaterLightPositions: readonly THREE.Vector3[]` and `noiseTexture: THREE.Texture`.
  - Instantiate `this.branches = new OverhangingBranches(...)`, add `this.branches.surfaceGroup` to `this.surfaceGroup` and `this.branches.shadowGroup` to `this.shadowGroup`.
  - Add `PondFoliage.resize(bounds: PondBounds)` (forwards to `this.branches.resize(bounds)`) and call it from `PondEngine.applyResize()`.
  - Add `PondFoliage.setLightningFlash(flash: number)` (forwards to `this.branches.setLightningFlash(flash)`) and call it from `PondEngine.stepSimulation()`.
  - Forward `setWind(...)`, `applyMood(...)`, `update(...)`, and `dispose()` to `this.branches`.
  - Implement `tryDetachBranchLeaf` on `PondFoliage` (fulfilling `FallingLeafHost`).

---

### Critical Invariants to Preserve (Contracts 1–9)
- **Zero GLSL `hash21` / `fract(sin(...))`** in any new branch/leaf/shadow shader (Contract 6 — use shared `uNoiseTex` only).
- **1 texture fetch per pixel** for all overhanging canopy leaves (startup pre-convolved bokeh textures; never a 24-tap loop on ~120 leaves).
- **Zero per-frame heap allocations** inside `OverhangingBranches.update()` and `tryDetachLeaf()` (reuse scratch vectors/quaternions/matrices).
- **Clean `dispose()`** of every new `BufferGeometry`, `Material`, and `DataTexture` (HMR & rotation leak check = 0 leaked resources).
- **Unobstructed interaction & water:** Branches stay strictly in the left margin (`≤ 30%` portrait, `≤ 20%` landscape), never covering the centre feeding pool, top-right bamboo fountain, or bottom-right HUD buttons; taps underneath the blurred canopy still hit the water plane cleanly (`OverhangingBranches` is not raycast).
- **Touchdown invariant (Contract 9):** Every detached branch leaf reaches `y = 0` with `uBlur === 0`, `LEAF_CURL`, and zero pop into floating leaves.
- **Docs in sync:** Update `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `README.md`, and identically update `CLAUDE.md` & `GEMINI.md` (module map + new Contract 10 *Overhanging Branches*).

---

### Verification & Director Review Checklist for Phase 2
Before stopping for Director + User review, Claude Code must verify and report in `docs/DIRECTOR_CHANNEL.md`:
1. **Build:** `npm run typecheck && npm run build` passes cleanly (record bundle size / precache KiB).
2. **D5 Midday Glare Check:** Confirm 12:45 Clear water is crystal clear with all central koi, stones, and caustics legible (no broad white bloom clouds hiding koi), while preserving crisp pinpoint sparkle on fountain rings and wave crests.
3. **Headless Chromium Visual Contact Sheets** (save to `docs/review/phase2-portrait.jpg` and `docs/review/phase2-landscape.jpg`, seeded `Math.random`):
   - **Portrait (`390×844`):** 12:45 Clear (verifying D5 + sunlit backlit maple/ginkgo bokeh + dappled bed shadows), 12:45 Windy (visible branch lean & detached mid-air leaves), 12:45 Overcast (soft shadows faded), 12:45 Storm (strong lean + rain + lightning compatibility), and 22:00 Night (dark atmospheric canopy with subtle left-fixture underglow, koi still the bright hero).
   - **Landscape (`844×390`):** 12:45 Clear, Windy, Storm, Night — confirming branches stay gracefully tucked on the left margin (≤ 20% width), never floating disconnected or crowding the pond.
4. **Detachment & Wind Simulation Checks (scripted in headless Chromium):**
   - Run 20 simulated minutes across `clear` and `windy`: verify `~65–80%` of falling leaves detach directly from live branch sockets, zero 1-frame blinks/pops, `100%` arrive at `y = 0` with `uBlur === 0`, landing distribution covers upper, mid, and lower pond (no bottom-left pile-up), and canopy leaves regrow smoothly so branches never stay bare.
   - Verify wind-strength response: tip displacement and leaf flutter amplitude are visibly calmer in `clear` (`windStrength ≈ 0.08`) than in `windy` (`≈ 0.55`) and `thunderstorm` (`≈ 0.85+`), with upper and lower boughs moving out of phase (not rigidly locked).
   - Verify `390×844 → 844×390 → 390×844` rotation re-anchors branches cleanly and `dispose()` leaves 0 leaked geometries/textures/materials.
   - Report draw call count added by `OverhangingBranches` (target: ≤ 10 draw calls total for wood + leaves + shadows).
5. **Docs & Director Channel:** Update `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `README.md`, mark Phase 2 as **Implemented — Awaiting Director Review** in `docs/OPTION2_ROADMAP.md`, post Phase 2 report + screenshots + any open decisions in `docs/DIRECTOR_CHANNEL.md`, and set `**Waiting on:** Gemini`.

---

## Phase 3 Specification — Emergent Mossy Shoreline Boulders, Bank Greenery, Landscape Fountain Framing (D3), Lily-Pad Pockets & Rotation (D6) + Landscape Detach Share (D9)

> **Status: APPROVED (2026-12-22).** See [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md) (D10–D12) for recorded decisions. Refinements accepted as part of Phase 3:
>
> **Differences from the spec below:**
> - *Waterline cut:* `PondRocks` closes the boulders with a flat lid at `y = 0` instead of discarding above `0.015`, so refraction never looks into a hollow stone.
> - *Koi:* boulders are left out of `floorHeightAt()`, which would have lifted koi out of the water over them; spine joints are pushed out sideways instead (`pushOutOfShoreline()`).
> - *Shapes:* a dedicated `createShorelineRockShape()` (crown, flared lumpy flank, radius per depth) shares its carving with `createRockShape()`.
> - *Layout:* a `'portrait' | 'landscape'` tag replaces `landscapeOnly?`. Landscape has 10 boulders, some further in (`|u|` 0.95–0.99), because its sides are seen at a slant and the crowns would fall outside the view.
> - *D3:* the landscape insets are `0.95 / 0.86`, not `0.56–0.64 / 0.66–0.74`: at those values the post was still cut off. Boulders close the corner behind it.
> - *Lily pads:* in portrait the cove sits at `u -0.40..-0.04`, because the required gaps to the fountain's plunge leave no room further right; cove pads are smaller.
> - *D9:* the lower share alone gave only 6 % in the right-hand quarter, so in landscape the other leaves also aim centre-right and start nearer their target.
> - *Rain haze (not in the spec):* the haze layer cut through the boulders with a hard edge; it now veils boulders and fountain evenly.
> **Reference:** Option 2 visual mockup (water-worn mossy granite shoreline boulders emerging along the top bank beside the bamboo fountain and in the open mid-left shoreline window beneath the canopy, soft emerald bankside fern/grass tufts tucked behind the top-right fountain stonework, naturally pocketed lily pads framing the open central pool, and lush swaying eelgrass tufts beside the stones).

### Objective
Enrich the pond's natural shoreline stonework, bankside vegetation, and floating lily-pad framing to match Option 2's organic Kyoto garden sanctuary—while resolving **D3** (landscape fountain framing backed by shoreline stones), **D6** (lily pads re-laying cleanly on viewport resize/rotation), and **D9** (lowering `branchDetachShare` in landscape so leaves drift naturally into the wide right half)—all within **+2 draw calls** and zero new `hash21` or per-frame allocations.

### Strict Non-Goals for Phase 3
- **Do NOT** change HUD layout, glass palette, button stacking, or icons yet (Phase 4 — note User confirmed **no pause button**, so Phase 4 will stay Audio waveform + Settings).
- **Do NOT** add new high-canopy branches (Phase 2 is complete and approved).

---

### Exact Implementation Steps

#### 1. Emergent Shoreline Boulders Layout & Solid Obstacles — `src/config/pondConfig.ts`, `src/types/pond.ts`, `src/pond/PondHabitat.ts`
Reuse `PondHabitat` and `createRockShape()` (`src/pond/rockGeometry.ts`) so emergent shoreline stones share the exact same resize/version lifecycle, underwater footing rendering, and koi/pellet/leaf obstacle system:
- **Extend `PondRock['kind']` (`src/types/pond.ts`):**
  - `'feature' | 'cobble' | 'bank' | 'shoreline'`
  - Add a lightweight zero-allocation collider interface (or reuse `{ x: number; z: number; radius: number }`) exposed by `PondHabitat`:
    - `public getShorelineColliders(): ReadonlyArray<{ x: number; z: number; radius: number }>` (waterline footprint radius at `y = 0`, rebuilt inside `rebuild()`).
- **Add `POND_CONFIG.habitat.shoreline` (`src/config/pondConfig.ts`):**
  - Normalized shoreline boulder definitions `[u, v, radius, emergentHeight, mossiness, seed, landscapeOnly?]` placed cleanly around the visible pond trapezoid via `pondXZFromNorm(bounds, u, v)`:
    1. **Top-bank boulders extending left from the bamboo fountain (also sealing the top-right corner behind the fountain for D3!):**
       - 2–3 broad, water-worn granite boulders hugging the far top edge (`v ≈ -0.97..-1.03`, `u ≈ +0.18..+0.68`, `radius ≈ 0.42–0.65`, `emergentHeight ≈ 0.24–0.42` above `y = 0`, `mossiness 0.65–0.90`), plus 1 shoulder stone tucked just behind/right of the fountain (`u ≈ +0.98..+1.03`, `v ≈ -0.58..-0.44`, `radius ≈ 0.36–0.48`, `emergentHeight ≈ 0.20–0.32`), respecting the fountain's **pouring plunge zone** (`impactX/Z + plungeRadius`) while seamlessly tucking up against the fountain's corner stonework!
       - *(Keep `u < 0.05` at the top-left clear of tall stones so the top-left location badge and Option 2's top-center-left lily pad cove stay open.)*
    2. **Open mid-left shoreline boulder pair (Option 2 signature!):**
       - Placed right in the open left-edge window Claude noted (`v ∈ [-0.18, +0.24]`, between the upper maple bough and lower ginkgo/maple cluster!):
       - Primary broad mossy boulder (`u ≈ -0.99`, `v ≈ +0.06`, `radius ≈ 0.46–0.56`, `emergentHeight ≈ 0.26–0.38`, `mossiness 0.85`), paired with a slightly smaller half-submerged companion shoulder (`u ≈ -1.02`, `v ≈ -0.14`, `radius ≈ 0.34–0.44`, `emergentHeight ≈ 0.16–0.24`, `mossiness 0.75`).
    3. **Lower-left edge accent boulder:**
       - Low mossy corner boulder (`u ≈ -0.88..-0.96`, `v ≈ +0.86..+0.96`, `radius ≈ 0.40–0.52`, `emergentHeight ≈ 0.20–0.30`, `mossiness 0.80`) peeking softly beneath the blurred golden ginkgo cluster (matching Option 2's lower-left rock).
    4. **Subtle lower-right / far-right bank stones:**
       - 1 low mossy shoulder rock along the right edge (`u ≈ +1.01`, `v ≈ +0.18`, `radius ≈ 0.34–0.44`, `emergentHeight ≈ 0.14–0.22`, `mossiness 0.70`) and 1 subtle bottom-edge stone (`u ≈ +0.12`, `v ≈ +1.02`, `radius ≈ 0.36`, `emergentHeight ≈ 0.14`) — keeping the central feeding oval and bottom-right lily-pad/HUD corner completely uncluttered!
  - **Geometry height calculation in `PondHabitat.ts`:**
    - Each `shoreline` rock sits on the pond floor (`baseY = bedHeightAt(x, z)`) with total height `totalHeight = -baseY + emergentHeight` (`≈ 2.8–3.1` units, rising cleanly through `y = 0` to `topY = emergentHeight`), built via `createRockShape(seed, radius, totalHeight, 3)` (tweak vertical shaping or slightly broader submerged flare so the stone looks firmly rooted to the pond bed rather than like a vertical pillar; e.g., build with `radius` and gentle outward taper below `y = 0`!).
    - Compute the exact **waterline radius** at `y = 0` (max `hypot(x, z)` among vertices near `y ∈ [-0.15, +0.15]`, falling back to `radius * 0.85`) and store it in `shorelineColliders`!
    - **Spot exclusion in `PondHabitat.buildSpots()`:** Exclude `kind === 'shoreline'` from `moss` grazing spots (since their tops are dry above `y = 0`!) and make sure no `silt`/`plant`/`shelter` spot falls inside any shoreline stone's footprint (`radius + 0.35`).
    - **Koi obstacle avoidance:** `KoiSystem` already iterates `habitat.rocks` and skips only `kind === 'cobble'`; confirm `kind === 'shoreline'` participates in stone steering & `floorHeightAt()` so koi naturally swim smoothly around every emergent boulder's submerged flank and never clip through them!

#### 2. Split Rendering for Shoreline Boulders (Contract 2: Pass 1 Underwater + Pass 2 Emergent Caps) — `src/pond/PondRocks.ts` & `src/pond/ShorelineBoulders.ts` *(new lightweight 1-draw-call surface renderer)*
- **Pass 1 (`underwaterScene` — 0 extra draw calls!):**
  - `PondRocks.syncGeometry()` already merges `habitat.rocks` into one static underwater mesh using `UNDERWATER_SHADING_GLSL`.
  - For `kind === 'shoreline'` vertices inside `PondRocks`, keep them in `PondRocks.mesh` (clamping or clipping rendered fragments with `if (vWorldPos.y > 0.015) discard;` in `ROCK_FRAGMENT` — cheap 1-line check!) so `WaterSurface` refracts the entire submerged mossy boulder base with live ripple caustics and `PondBed` draws contact shade/sun shadows around its foot (include `shoreline` rocks in `PondBed`'s `uRocks` uniform array up to `MAX_BED_ROCKS = 28`, prioritizing `shoreline` + `feature` stones before `cobble`s!).
- **Pass 2 (`surfaceScene` — +1 draw call!):**
  - New `src/pond/ShorelineBoulders.ts`: merges the emergent portions of all `kind === 'shoreline'` stones from `PondHabitat` into **1 single static `BufferGeometry`** (rebuilt only when `habitat.version` changes, `renderOrder = 14`, same layer as `JapaneseFountain` stonework, `frustumCulled = false`).
  - Custom `ShaderMaterial` (Linear HDR output, Contract 2; shared `uNoiseTex`, Contract 6 — zero `hash21`; includes `NIGHT_LIGHTING_GLSL`, Contract 7):
    - In fragment shader: `if (vWorldPos.y < -0.015) discard;` so it meets the water surface cleanly with zero submerged bleed or z-fighting.
    - **Triplanar weathered granite grain + mineral flecks + crevice `vOcc`** matching `PondRocks` so the submerged footing and emergent rock read as one continuous boulder across the waterline!
    - **Dark glossy wet waterline rim (`0.0 <= y <= 0.095`):** Smoothstep wet factor darkens rock albedo (`× 0.58`), tightens specular highlight (wet granite sheen catching sun & sky), and adds a subtle meniscus darkening right at `y ≈ 0` so the stone looks genuinely seated in the water.
    - **Lush velvety emerald moss (`koke`) on dry upper crowns (`y > 0.06`):** Patchy moss driven by `N.y`, `texFbm` from `uNoiseTex`, and `vStone.a` (`mossiness`), matching `JapaneseFountain`'s rich velvet moss tone (slightly brighter/warmer emerald on sunlit domes, deeper olive in crevices).
    - **Lighting:** Directional sun diffuse + hemisphere sky/ambient fill + subtle wet specular + `NIGHT_LIGHTING_GLSL` soft wall-fixture illumination on faces turned toward the pond + `uLightningFlash`.
  - Mounted in `PondEngine` (`this.surfaceScene.add(this.shorelineBoulders.mesh)`), updated on `applyAtmosphere()`, `setLightningFlash()`, `resize()` (`syncGeometry()` after `habitat.resize()`), and cleanly disposed in `PondEngine.dispose()`.

#### 3. Landscape Fountain Framing (Decision D3) & Bankside Greenery Behind Fountain — `src/fountain/JapaneseFountain.ts`
- **D3 Landscape Framing:**
  - In `JapaneseFountain.resize(bounds)`, now that emergent shoreline boulders wrap naturally along the top-right bank behind the fountain, refine the landscape insets (e.g., `insetX` / `insetZ` pulled slightly further into the corner view — around `0.56–0.64 / 0.66–0.74`, tuned visually in headless Chromium!) so the bamboo standpipe (*tsuka*), *shuro-nawa* dark twine cross-lashing, beveled *kakehi* spout, and mossy boulders all read clearly in landscape without exposing a bare water gap behind the corner stones!
  - Verify portrait framing (`0.30 / 0.44`) remains as crisp as Phase 2.
- **Bankside Fern / Grass Greenery Tufts (+1 draw call):**
  - Inside `JapaneseFountain` (`surfaceRoot`, Pass 2, `renderOrder = 14`, merged into **1 single `BufferGeometry`**), add 2–3 small natural clusters of arching dark-emerald Japanese garden bank grass / mondo-grass / small fern fronds tucked into the crevices behind and beside the upper fountain stones (`y ≈ 0.22–0.52`, echoing the lush green foliage peeking out of the top-right corner in Option 2!).
  - Give the blades a subtle wind-driven vertex sway (accepting `windStrength`/`windDir` or `elapsedTime` already passed to `JapaneseFountain.update()`, using simple trig + `uNoiseTex`-free harmonic sway) and react to `surfaceSun`, `surfaceAmbient`, `surfaceUpLights`, and `uLightningFlash`.

#### 4. Option 2 Lily-Pad Pockets & Rotation Re-Layout (Decision D6) + Solid Shoreline Collisions — `src/foliage/PondFoliage.ts`, `src/food/PelletSystem.ts`, `src/core/PondEngine.ts`
- **Option 2 Lily-Pad Pockets (`POND_CONFIG.foliage` / `PondFoliage.ts`):**
  - Update the lily-pad cluster layout to match Option 2's balanced open-water framing (keeping 8 pads with 2 subtle lotus buds):
    - **Top-center-left cove (3 pads + 1 bud):** `nx ∈ [-0.14, +0.16]`, `nz ∈ [-0.82, -0.66]` — nestled cleanly in the sunlit water between the upper-left maple canopy and the top-right bamboo fountain (visible and unobstructed instead of buried under the upper-left canopy!).
    - **Bottom-right corner pocket (4 pads + 1 bud):** `nx ∈ [+0.56, +0.90]`, `nz ∈ [+0.62, +0.90]` — framing the bottom-right corner gracefully beneath the future stacked HUD icons.
    - **Far-right accent pad (1 small pad):** `nx ≈ +0.86`, `nz ≈ -0.08` (or `+0.26` clear of the right shoulder stone) — leaves the central oval and left shoreline boulder window completely open!
- **D6 Rotation / Resize Re-Layout:**
  - Extract lily-pad anchor computation into `layoutLilyPads(bounds, fountain, shorelineColliders)` called in the constructor **and** inside `PondFoliage.resize(bounds, fountain, shorelineColliders)`!
  - During layout:
    1. Map each pad's `[nx, nz]` via `pondXZFromNorm(bounds, nx, nz)` (using the existing `spreadX/spreadZ` guard only where appropriate so pads stay gracefully framed in both portrait and landscape).
    2. Run relaxation passes separating overlapping pads AND pushing every pad anchor cleanly outside `fountain.stoneCenter` (`stoneRadius + pad.radius + 0.14`), `fountain.impact` (`plungeRadius + pad.radius + 0.18`), and every emergent `shorelineCollider` (`col.radius + pad.radius + 0.12`).
    3. Update `pad.anchorX/Z`, reset `offsetX/Z` & `velX/Z` to `0`, and sync `pad.worldX/Z` + `lilyPadColliders` immediately (reusing all existing pad meshes, materials, and geometries — zero allocations/leaks!).
- **Shoreline Boulder Obstacles for Floating Leaves & Pellets:**
  - Pass `this.habitat.getShorelineColliders()` into:
    - `PondFoliage.update(..., shorelineColliders)` & `PondFoliage.isOpenWater(...)`: drifting autumn leaves collide and glide smoothly off emergent shoreline stones (same inelastic water-damped contact solver already used for `fountain.stoneCenter`!), and `FallingLeaves` won't target the middle of a dry rock!
    - `PelletSystem.update(..., shorelineColliders)`: airborne pellets landing on an emergent shoreline rock ricochet gently off into the water, and floating pellets deflect softly around the rock's waterline rim (reusing the existing fountain-stone deflection logic!).

#### 5. Habitat Plant Alignment & Landscape Detach Share (Decision D9) — `src/config/pondConfig.ts`, `src/foliage/FallingLeaves.ts`
- **Eelgrass & Plant Beds (`POND_CONFIG.habitat.plants`):**
  - Audit plant bed normalized coordinates against the new emergent shoreline boulders so zero eelgrass/hornwort beds spawn trapped inside a shoreline rock; position 2 lush eelgrass tufts right beside the mid-left emergent boulder pocket and bottom-right edge (echoing Option 2's crisp swaying grass tufts next to the left and lower-right stones!).
- **D9 Landscape Detach Share (`POND_CONFIG.foliage.branches` + `FallingLeaves.ts`):**
  - Add `branchDetachShareLandscape: 0.52` alongside `branchDetachShare: 0.72`.
  - In `FallingLeaves.spawn()`, choose `branchDetachShareLandscape` when `bounds.halfWidth > bounds.halfHeight` (landscape), else `branchDetachShare` (portrait), so the wide right half of landscape screens receives natural autumn leaves drifting in from off-screen trees while portrait retains `72%` canopy shedding!

---

### Critical Invariants to Preserve (Contracts 1–10)
- **Contract 2 (Pass split):** Emergent shoreline boulder caps and bankside greenery go in `surfaceScene` (Pass 2, `renderOrder = 14`); submerged boulder footings and bed shadows stay in `underwaterScene` (Pass 1, `PondRocks` + `PondBed`). Both output Linear HDR.
- **Contract 6 (Mobile-safe noise):** Zero GLSL `hash21` or `fract(sin(...))` in `ShorelineBoulders.ts` or bankside greenery — use shared `uNoiseTex` only.
- **Contract 7 (Night lighting):** `ShorelineBoulders.ts` includes `NIGHT_LIGHTING_GLSL` and loops to `NIGHT_LIGHT_COUNT`; emergent boulders stay subtly lit near walls so the glowing koi remain brightest at night.
- **Contract 8 (Habitat):** Resize order in `PondEngine.applyResize()` stays `fountain.resize()` → `habitat.resize()` → `pondBed.resize()` → `shorelineBoulders.syncGeometry()` → `foliage.resize(bounds, fountainState, habitat.getShorelineColliders())`.
- **Draw call budget:** Target **≤ +2 draw calls** (1 merged emergent shoreline boulder mesh + 1 merged fountain bankside greenery mesh).
- **Zero leaks & zero per-frame allocations:** Reused `shorelineColliders` array, clean `dispose()` on `ShorelineBoulders` and fountain greenery.
- **Docs in sync:** Update `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `README.md`, and identically update `CLAUDE.md` & `GEMINI.md` (module map + Contract 2/8 notes).

---

### Verification & Director Review Checklist for Phase 3
Before stopping for Director + User review, Claude Code must verify and report in `docs/DIRECTOR_CHANNEL.md`:
1. **Build:** `npm run typecheck && npm run build` passes cleanly (record bundle size / precache KiB).
2. **Headless Chromium Visual Contact Sheets** (save to `docs/review/phase3-portrait.jpg` and `docs/review/phase3-landscape.jpg`, seeded `Math.random`):
   - **Portrait (`390×844`):** 12:45 Clear, 12:45 Overcast, 12:45 Storm, 22:00 Night — confirming mossy emergent top-bank & mid-left boulders with crisp dark wet waterline rims (no seam/z-fighting with water), bankside greenery behind the bamboo fountain, unobstructed top-center-left & bottom-right lily-pad pockets, and subtle night wall illumination.
   - **Landscape (`844×390`):** 12:45 Clear, 12:45 Windy, 12:45 Storm, 22:00 Night — confirming **D3** (fountain standpipe, lashing, spout, and boulders cleanly framed with shoreline rocks sealing the corner behind it, zero bare gap) and balanced pad pockets.
3. **Functional & Physics Checks (scripted in headless Chromium):**
   - **D6 Rotation check (`390×844 → 844×390 → 390×844`):** Verify lily pads re-lay cleanly to the new orientation's pockets, zero pad-boulder or pad-fountain overlaps, and 0 leaked geometries/textures/materials on rotation or `dispose()`.
   - **Obstacle checks:** Verify over simulated minutes that (a) koi snouts and spine joints never clip into any emergent shoreline boulder (`0` penetrations), (b) floating autumn leaves deflect smoothly around emergent boulders, and (c) pellets tossed onto an emergent boulder bounce back into the water.
   - **D9 Landscape leaf spread:** Verify over 20 simulated minutes in landscape that right-hand quarter landings rise meaningfully above Phase 2's 3–4 % while portrait retains ~70 % branch detachment.
   - **Draw call count:** Report total draw calls vs Phase 2's 170 (target ≤ 172).
4. **Docs & Director Channel:** Update `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `README.md`, mark Phase 3 as **Implemented — Awaiting Director Review** in `docs/OPTION2_ROADMAP.md`, post Phase 3 report + screenshots + any open decisions in `docs/DIRECTOR_CHANNEL.md`, and set `**Waiting on:** Gemini`.

---

## Phase 4 Specification — Option 2 Visual Art-Direction Revamp (4A) + Smoked-Glass Minimal HUD (4B)

> **Status: APPROVED (2026-12-22): Phase 4B (HUD) with D13; Phase 4A through Phase 4C and the phases after it.** See [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md) (D13–D15) and the [Phase 4C Specification](#phase-4c-specification--visual-alignment-pass-side-by-side-against-docsreviewoption2-referencejpg) below, comparing side-by-side against [docs/review/option2-reference.jpg](./review/option2-reference.jpg).
>
> **Differences from the spec below:**
> - *Fountain stones:* they wear the shoreline boulders' shader (`attachStoneMaterial()`), merged into one mesh, instead of a repainted `createMossyGraniteTexture()`: same granite, moss, wet rim and night wash, and fewer draw calls.
> - *Submerged flanks:* the pale granite is stained dark within `0.75` units below the waterline; left pale, the big flanks glowed at night.
> - *Koi shadows:* they lay flat at the mean floor height and were hidden wherever the floor rises. They now follow the floor, and keep a small slant at noon so they show beside the fish.
> - *Night:* lily pads lose half their light at night (`lilyPadNightDim`), so the new bright green stays below the koi.
> - *Branches:* `woodBlurScale 0.55` sharpens the twigs; 118 leaves instead of 126; detach shares `0.75` / `0.53` keep the approved mix.
> - *Rosettes:* one small dark rosette is kept beside a stone, as the spec allows. The optional `WaterSurface` canopy bias was not done.
> - *HUD:* tighter panel rows on small upright phones, the hint is raised at `≤ 370px`, and `.hud-controls` itself lets taps through (only the buttons catch them).
>
> **Recommended Commit Split:** Land **Phase 4A** (Visual Art-Direction Revamp + D11 storm haze) as one clean commit and **Phase 4B** (Option 2 Smoked-Glass HUD) as a second clean commit on `claude/jolly-hawking-hkf9br`, then produce one unified pair of contact sheets (`docs/review/phase4-portrait.jpg` & `docs/review/phase4-landscape.jpg`) for final Director + User review.
> **Visual North Star:** Compare directly against the Option 2 reference screenshot: sunlit pale-grey weathered granite boulders with patchy olive moss and dark wet waterline collars, a bold sunlit warm-olive bamboo *kakehi* spout with cream beveled interior, warm sunlit olive-emerald spring water with bold golden-white Voronoi caustics and darker grounded koi shadows, fresh sunlit spring-green veined lily pads with cupped rose-cream lotus buds, deep forest-green arching grass tufts beside boulders (no neon starburst rosettes), airier maple & ginkgo bokeh with clearer outer leaves and slender dark twigs, and warm smoked-charcoal glass HUD with vertically stacked bottom-right Audio waveform + Settings buttons (**no pause button**).

---

### Part 4A — Visual Art-Direction Revamp (Closing Every Remaining Gap to Option 2)

#### 1. Sunlit Pale-Grey Weathered Granite Boulders & Fountain Stonework — `src/pond/ShorelineBoulders.ts`, `src/pond/PondHabitat.ts`, `src/pond/PondRocks.ts`, `src/fountain/JapaneseFountain.ts`, `src/config/pondConfig.ts`
In `phase3-portrait.jpg`, emergent shoreline boulders read as very dark olive-black mounds because `ShorelineBoulders.ts` multiplies dark `STONE_COLORS` by `0.31831` (`1/π`) under heavy dark moss, while `JapaneseFountain` uses small smooth dark balls.
- **Bright sunlit weathered pale-grey granite (`PondHabitat.ts` + `ShorelineBoulders.ts`):**
  - Give `kind === 'shoreline'` stones a dedicated lighter warm-granite palette in `PondHabitat.ts` (e.g., `[0xb2afa5, 0xa8a397, 0x9b9990, 0xbdb9ae, 0x9e9587]` instead of dark `0x46484a..0x7a6550`), keeping submerged `feature` / `cobble` stones warm sunlit olive-grey/tan so right-bank river cobbles read clearly through the water!
  - In `ShorelineBoulders.ts`:
    - Lift sunlit granite radiance (e.g., scale diffuse light appropriately — removing or compensating the dark `0.31831` crush so sunlit boulder faces reach warm pale grey `~0.42–0.58` linear while crevice `vOcc` drops to deep dark charcoal `~0.10–0.16`, creating crisp sunlit-stone-vs-deep-crevice contrast like the reference!).
    - Make moss **patchy & sunlit** rather than blanketing the whole crown: tighten the moss coverage threshold so ~55–65 % of each boulder's sunlit pale-grey granite stays clearly visible, and shift `mossColor` toward natural sunlit olive-emerald (`vec3(0.09, 0.16, 0.035)` → `vec3(0.24, 0.34, 0.08)` linear) so it catches daylight warmly instead of looking black-green!
    - Keep the **dark glossy wet waterline rim** (`wetDarken`, meniscus darkening, tight sun glint) high-contrast against the pale dry granite crown above it—this wet-vs-dry contrast is what makes shoreline boulders look photorealistic!
    - Verify night lighting (`NIGHT_LIGHTING_GLSL`): ensure the brighter stone albedo doesn't make boulders brighter than the koi at night (scale `nightWashGain`/`nightKeyFill` down slightly if needed so night boulders stay moody and koi stay brightest).
- **Fountain Stonework (`JapaneseFountain.ts` `buildStoneBank()`):**
  - Upgrade `createMossyGraniteTexture()` & `dryStoneMat` / `wetStoneMat` to match the exact **sunlit pale-grey weathered granite + crisp dark crevices + warm sunlit olive moss cushions** of `ShorelineBoulders` (replacing the dark smooth spheres!), and sculpt slightly bolder, rugged boulders cradling the thicker bamboo spout so the fountain rocks and adjacent `ShorelineBoulders` read as one continuous garden stone bank!
- **Submerged right-bank cobbles (`PondHabitat.ts`, `PondRocks.ts`):**
  - Add a few warm olive-brown rounded river cobbles (`kind === 'cobble'` or low feature stones) along the right-hand submerged floor (`u ≈ +0.62..+0.92`, `v ≈ -0.15..+0.55`) catching bright sun caustics, echoing the smooth submerged stones along the right bank of the Option 2 reference.

#### 2. Stout, Sunlit Warm-Olive Bamboo *Kakehi* Spout — `src/fountain/JapaneseFountain.ts`
In `phase3-portrait.jpg`, the bamboo spout (`spoutOuterR = 0.056`) looks too thin and dark compared to the reference's bold, sunlit bamboo culm.
- **Thicker, bolder culm proportions (`buildBambooKakehi()`):**
  - Increase `spoutOuterR` from `0.056` → `~0.096–0.105` and `spoutInnerR` from `0.044` → `~0.076–0.084` (~`1.75×` wider!), with proportional culm knuckle rings (`spoutNodeGeo`), proportional vertical standpipe/lashing (or tucked naturally across the rugged corner boulders), and a slightly more generous beveled open cut lip so the **warm cream-tan hollow bamboo interior** is clearly visible from the 11° standing view!
  - Warm up `createBambooTexture()` from dark forest-green to **sunlit warm olive-bamboo** (`#7d9646` / `#647c34` with fine pale vertical bamboo fibers and crisp pale/dark node rings) and `createBambooInnerTexture()` to crisp **warm cream-tan** (`#d9c89a` → `#b69e6a`).
  - Scale the pouring water stream width slightly (`~1.25×` at exit, tapering organically as gravity accelerates it) and keep the stream translucent sparkling glass (avoiding a solid flat opaque white stick!) pouring into a delicate lacy aerated foam ring.
  - Re-verify `localImpactZ`, `anchorX/Z`, and both portrait & landscape framing so the thicker spout stays tucked cleanly into the top-right corner with zero clipping or gap behind it.

#### 3. Warm Sunlit Olive-Emerald Daytime Water, Bolder Caustics, Grounded Koi Shadows & D11 Thinner Storm Haze — `src/weather/PondAtmosphere.ts`, `src/pond/PondBed.ts`, `src/koi/KoiMaterial.ts`, `src/config/pondConfig.ts`
- **Warm olive-emerald spring water (daytime only — `PondAtmosphere.ts`):**
  - Shift the **Morning (`8.8`)** and **Midday (`12.8`)** keyframes (and afternoon equivalent) slightly warmer from cool cyan-teal (`0x0f444c` / `0x267a78`) toward Option 2's **crystal olive-emerald garden spring water** (e.g., Midday `waterDeep: 0x133b33`, `waterShallow: 0x2f6f58`, `background: 0x10332d`, `sunColor: 0xfff8e6`; Morning `waterDeep: 0x143931`, `waterShallow: 0x2d6852`).
  - Keep **Evening, Dusk, and Night** keyframes cool indigo-teal so the designed night koi-show lighting remains unchanged!
- **Bolder sunlit Voronoi caustic web & sun-vs-shade contrast (`PondBed.ts`, `PondRocks.ts`):**
  - In `PondBed.ts` (line 185), raise the sunlit ambient Voronoi caustic contribution from `ambientC * 0.15` → `ambientC * 0.38–0.44` (keeping `liveCaustic * 0.85` crisp on ripples!) and slightly boost `PondRocks` ambient caustics (`0.2` → `0.34`) so the sunlit pond floor and submerged right-bank cobbles display Option 2's iconic luminous golden-white water caustic net in clear midday sun!
  - Slightly strengthen bank & boulder shade contrast (`bankShade` + boulder `sunShadow`) so the sunlit open centre glows vividly against darker mossy banks.
- **Darker, well-defined grounded koi cast shadows (`KoiMaterial.ts`):**
  - In `SHADOW_VERTEX` (`KoiMaterial.ts:390`), raise cast shadow opacity from `clamp(0.56 - heightAboveBed * 0.13, 0.16, 0.52)` → `clamp(0.72 - heightAboveBed * 0.11, 0.34, 0.68)` and pass a `uShadowStrength` uniform driven by `clamp(directLightStrength, 0.15, 1.0) * (1.0 - cloudCover * 0.55) * (1.0 - nightFactor * 0.65)` (updated in `KoiSystem.applyMood()`) so koi cast crisp, grounded dark shadows on the sunlit bed during clear sun—giving immediate 3D floating depth like Option 2—while softening naturally on overcast/rainy days and at night!
- **D11 Thinner Storm Haze (`src/config/pondConfig.ts`):**
  - Reduce `weather.rainHazeMax` from `0.17` → `0.125` (~26 % thinner) so boulders, bamboo fountain, and koi remain clearly readable during thunderstorms while preserving the seamless, hard-edge-free rain veil.

#### 4. Sunlit Spring-Green Lily Pads, Cupped Lotus Buds & Natural Forest-Green Grass Tufts — `src/foliage/PondFoliage.ts`, `src/pond/WaterPlants.ts`, `src/config/pondConfig.ts`
- **Fresh sunlit spring-green lily pads (`PondFoliage.ts` `createLilyPadTexture()`):**
  - Upgrade the dark olive-brown gradient (`#3e5e2e → #2b4924 → #213a1c`) to **fresh sunlit spring/sage green** matching Option 2:
    - Center `#86b25c` → mid `#669342` → outer `#4d7632`, with subtle reddish-bronze rim tint on the warm variant (`#7a5432`) and crisper pale-sage radial veins (`rgba(182, 214, 134, 0.38)`).
  - **Replace the large flat bright-white 8-point star lotus (`createWaterLilyFlower()`):**
    - Sculpt a smaller, delicate **upright cupped pale-blush/cream lotus bud** (narrower closed/half-open teardrop petals in soft `#f7e8df` / `#d9968c` rose-cream resting gently on the pad, matching Option 2's tiny organic lotus bud instead of a bright white geometric star!).
    - On the bottom-right lily pad pocket, attach the bud to a pad positioned slightly **inward/left** of the bottom-right stacked HUD buttons so the vertically stacked buttons in Phase 4B never cover the blossom in either portrait or landscape!
- **Natural dark-forest arching grass tufts instead of bright lime rosette stars (`WaterPlants.ts`, `pondConfig.ts`):**
  - In `phase3-portrait.jpg`, the 3 `rosette` (`kind 1`) beds look like bright lime-green flat cartoon stars scattered in the open pond floor.
  - Darken and enrich `WaterPlants.ts` tints across eelgrass & rosettes to deep natural **forest-emerald / dark olive sedge** (lowering overly bright neon-lime `glow` in `PLANT_FRAGMENT` line 146 by ~45 % and muting bright lime vertex tints toward rich `#1d3c22`–`#2e522c`), convert or replace the open-center starburst `rosette` beds in `POND_CONFIG.habitat.plants` into lush, slender arching **eelgrass / sedge tufts** nestled tightly beside the mid-left, bottom-left, and lower-right boulders (keeping 1 subtle dark-olive low rosette near a rock edge if desired for grazing variety, never bright neon green in the center!). Ensure `ForageSpot`s still generate cleanly for `plant` grazing.

#### 5. Airier Overhanging Maple & Ginkgo Branches — `src/foliage/OverhangingBranches.ts`, `src/foliage/leafTexture.ts`, `src/config/pondConfig.ts`
In `phase3-portrait.jpg`, the left-margin overhanging leaves look slightly too blurred into dense solid red/yellow patches, with slender woody twigs barely peeking through.
- **Graded crisp-to-soft bokeh matching Option 2 (`leafTexture.ts`, `pondConfig.ts`):**
  - Tighten `OverhangingBranches` pre-convolved bokeh radii (`createBokehLeafTexture`):
    - **Tier 0 (outer/lower tips, `y ≈ 5.5–6.1`):** reduce blur from `8 px` → `~3.5–4.5 px` so outer 7-lobed *momiji* stars and scalloped golden *ichō* fans remain clearly recognizable botanical silhouettes with just a soft photographic edge!
    - **Tier 1 (inner/upper leaves closest to lens, `y ≈ 6.2–7.1`):** reduce blur from `12 px` → `~8–9 px` so foreground leaves stay dreamy bokeh without turning into featureless blobs.
  - Slightly increase visibility & contrast of the **slender dark-bark forked twigs** lacing through the clusters (slightly crisper wood ribbon width/opacity + clearer forks) and give outer leaves slightly more airy spacing so sunlight, water, and dark shadows peek naturally between leaves—while strictly keeping the `≤ 30 %` portrait / `≤ 20 %` landscape reach limits and seamless detachment hand-over (`FallingLeaves` matches the updated Tier-0/1 blur cleanly!).
  - *(Optional polish if cheap/clean):* slightly enhance the subtle dark canopy-reflection pocket along the shaded left edge in `WaterSurface.ts` (`perimeterCanopy` biased slightly left) to echo the dark reflected foliage on the water beneath the left boughs in Option 2.

---

### Part 4B — Option 2 Smoked-Glass Minimal HUD (`src/ui/HudOverlay.ts`, `src/styles/main.css`)

> **User preference confirmed:** **NO pause button.** Bottom-right controls stay **Audio** (top) + **Settings** (bottom), stacked vertically in sleek smoked-glass circles.

#### 1. Warm Smoked-Charcoal Glass Palette — `src/styles/main.css`
Update the HUD glass custom properties in `:root` from cool dark teal (`rgba(14, 38, 42, 0.52)`) to Option 2's **neutral warm smoked-charcoal glass**:
- `--glass-bg: rgba(24, 24, 22, 0.44);`
- `--glass-bg-hover: rgba(34, 34, 31, 0.62);`
- `--glass-border: rgba(255, 252, 244, 0.22);`
- `--text-primary: rgba(252, 251, 248, 0.95);`
- `--text-muted: rgba(232, 232, 226, 0.74);`
- Increase `backdrop-filter: blur(14px)` (with `-webkit-backdrop-filter: blur(14px)`) and add a delicate subtle shadow (`0 2px 10px rgba(0, 0, 0, 0.22)`) on `.hud-location-badge` and `.hud-icon-btn` so they read cleanly over both bright sunlit water and dark blurred maple foliage!
- Keep `--safe-top` (`PondStatusBar`) untouched and intact (Conventions: never replace `var(--safe-top)` with `env(safe-area-inset-top)` directly!).

#### 2. Top-Left Location & Weather Pill — `src/ui/HudOverlay.ts`, `src/styles/main.css`
- Keep all existing functionality (location pin, city name, weather icon, live temp / weather label, live/custom status dot, tap to open settings).
- Refine styling toward Option 2: slightly crisper neutral-white pin icon (`color: var(--text-primary)` with opacity `0.9` instead of warm yellow so it harmonizes with the clean white typography), balanced `padding: 0.46rem 0.86rem`, clean dot separator, and smooth contrast across noon, overcast, storm, and night.

#### 3. Vertically Stacked Bottom-Right Circular Controls — `src/ui/HudOverlay.ts`, `src/styles/main.css`
- Change `.hud-controls` from horizontal row to **vertical stack**:
  ```css
  .hud-controls {
    position: absolute;
    right: calc(1rem + env(safe-area-inset-right, 0px));
    bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    pointer-events: auto;
  }
  ```
- **Top button (`#btn-sound`) — Audio Waveform Icon:**
  - Replace the speaker cone SVG in `renderSoundIcon(muted)` with Option 2's sleek **5-bar vertical audio waveform SVG** (`viewBox="0 0 24 24"`, symmetric rounded vertical bars of heights `4, 9, 14, 9, 4` centred on `y = 12`, `stroke-width="1.85"`, `stroke-linecap="round"`).
  - When **muted**, show a clean muted state (flattened/shortened quiet bars + delicate diagonal slash, slightly reduced opacity) so mute vs live sound is unmistakable at a glance!
- **Bottom button (`#btn-menu`) — Minimal Settings Icon (NO pause button):**
  - Keep it wired to `this.toggleMenu()` opening `#pond-settings-panel` (live/custom time, weather, koi school count).
  - Style with a refined minimal circular sliders / sun-settings SVG matching the exact `1.75–1.85` stroke weight and visual delicacy of the waveform icon above it.
- **Responsive Popover & Feeding Hint Adjustment (`src/styles/main.css`):**
  - Because `.hud-controls` is now `42px` wide × `93px` tall (`42 + 9 + 42`) instead of `92px` wide × `42px` tall:
    - **Portrait (`#pond-settings-panel`):** Position neatly to the **left of** or **above** the stacked buttons (`right: calc(1rem + 42px + 0.65rem + env(safe-area-inset-right, 0px))` on wider screens, or `bottom: calc(1rem + 93px + 0.7rem + env(safe-area-inset-bottom, 0px))` on narrow portrait phones `≤ 420px` so the `296px` panel never gets cramped horizontally — verify `max-height` still clears the top-left badge and `--safe-top` with zero overlap!).
    - **Short landscape (`@media (orientation: landscape) and (max-height: 540px)`):** Update the horizontal clearance next to the corner buttons from `92px` → `42px` (`right: calc(1rem + 42px + 0.65rem + ...)`), giving the two-column landscape settings panel an extra `50px` of breathing room!
    - **Feeding hint (`.pond-hint`):** Because the stacked buttons only take `42px` on the right edge, verify `.pond-hint` stays cleanly centred at the bottom without colliding with the stacked buttons even on `320px` / `375px` / `390px` portrait screens (use `max-width: calc(100vw - 2rem - 56px)` or sit slightly higher only below `360px` if needed). Also tone `.pond-hint` to the same warm smoked-charcoal glass palette.

---

### Critical Invariants to Preserve (Contracts 1–10)
- **Zero GLSL `hash21` / `fract(sin(...))`** anywhere (Contract 6).
- **Draw-call budget:** Phase 4A/4B must add **0** net new draw calls (same `≤ 166` draw calls as Phase 3; still 1 texture fetch/pixel for canopy leaves).
- **Night koi-show lighting preserved (Contract 7):** Brighter daytime granite, bamboo, lily pads, and olive-emerald water must **not** brighten the night bed/boulders above the glowing koi—verify 22:00 Night explicitly!
- **System bars convention intact:** Never call `requestFullscreen`; top-edge UI uses `var(--safe-top)`.
- **Touchdown invariant (Contract 9):** Detached leaves still match updated Tier-0/1 canopy bokeh and arrive at `y = 0` with `uBlur === 0` and zero hand-over pop.
- **Zero console/page errors, zero leaked GPU resources, strict `npm run typecheck && npm run build`.**

---

### Verification & Director Review Checklist for Phase 4
Before stopping for final Director + User review, Claude Code must verify and report in `docs/DIRECTOR_CHANNEL.md`:
1. **Build:** `npm run typecheck && npm run build` passes cleanly (record precache KiB and main bundle size).
2. **Headless Chromium Visual Contact Sheets** (save to `docs/review/phase4-portrait.jpg` and `docs/review/phase4-landscape.jpg`, seeded `Math.random`):
   - **Portrait (`390×844`):** 12:45 Clear (side-by-side comparison vs Option 2 reference!), 12:45 Overcast, 12:45 Storm (verifying D11 thinner storm haze), 17:45 Sunset (verifying warm evening transition), and 22:00 Night (verifying koi remain brightest hero).
   - **Landscape (`844×390`):** 12:45 Clear, 12:45 Windy, 12:45 Storm, 22:00 Night — confirming stacked HUD buttons never cover the lotus bud, stout bamboo spout + pale granite boulders look cohesive, and landscape settings panel fits cleanly.
   - **HUD Popover check (`docs/review/phase4-hud.jpg`):** Capture settings panel open in portrait (`390×844` and narrow `320×568`) and short landscape (`844×390`), plus muted vs unmuted waveform icon state — confirm zero overlap with top-left badge, zero overlap with stacked buttons, zero scrollbar in landscape, and clean dismissal on water tap / Escape without throwing food.
3. **Regression checks:**
   - Hand-over mean diff for updated Tier-0/1 canopy blur (`OverhangingBranches` → `FallingLeaves`) stays `< 1.0 / 255` with 0 blinks.
   - Draw call count stays `≤ 166` (0 added draw calls).
   - Rotation & dispose: 0 leaked geometries/textures/materials.
4. **Docs & Director Channel:** Update `docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `README.md`, mark Phase 4 as **Implemented — Awaiting Director Review** in `docs/OPTION2_ROADMAP.md`, post Phase 4 report + screenshots + any open decisions in `docs/DIRECTOR_CHANNEL.md`, and set `**Waiting on:** Gemini`.

---

## Phase 4C Specification — Visual Alignment Pass (Side-by-Side Against `docs/review/option2-reference.jpg`)

> **Status: Core visuals APPROVED (shadows, boulders, caustics, pads/buds, night balance, 114/115 draw calls); Perspective & DoF refinement → Phase 4D below (2026-12-22).** See [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md) (D16–D18). Differences from the spec:
> - **Shadows:** the linear colour was only one cause. The noon sky sheen on the water, soft edges and the view angle hid them too, so `WaterSurface` sheen is lower under a clear high sun and shadows follow the line of sight. Opacity is `clamp(0.92 − 0.05 h, 0.62, 0.86)`, a little above the spec's `0.50–0.80`.
> - **Leaves:** the spec's larger leaves (`0.58–0.84`) covered 16–23 % of the screen width each and merged into blobs. In the reference they are about 11 %, so there are more, smaller ones: 152 at `0.36–0.58`.
> - **Reach:** `portraitReachFrac` is `0.5`, not `0.44`: that limit includes storm sway, and calm leaf tips would have stopped near 32 %.
> - **Twigs:** `woodBlurScale 0.15` instead of `0.35`, so they stay thin and dark.
> - **Fountain:** the standpipe is removed rather than hidden, and three big stones replace five.
> - **Lily pads:** about `0.6×` instead of `0.8×`, close to the reference; the single pad on the right joined the top cluster.
> - **Extra:** brighter and greener daytime floor, thinner water plants, more ferns behind the culm, and height-skewed moss noise (no streaks on boulder flanks).
> - **Pause button:** the reference shows one, but it stays out, as the User decided.
> **Reference image in repo:** Open and compare **[docs/review/option2-reference.jpg](./review/option2-reference.jpg)** directly side-by-side against your `12:45 Clear` portrait render!
> **Keep intact:** Phase 4B HUD (`phase4-hud.jpg`, already approved), draw call count (`≤ 128`), night koi-show balance (koi brightest), D11 storm haze, D6 rotation, D9 landscape landings, and zero `hash21`.

### 1. Fix Missing / Invisible Koi Cast Shadows (Linear HDR Root-Cause Bug) — `src/koi/KoiMaterial.ts`, `src/config/pondConfig.ts`
- **Root cause:** `SHADOW_FRAGMENT` (`src/koi/KoiMaterial.ts:410`) outputs `gl_FragColor = vec4(0.014, 0.042, 0.046, alpha)` in **Linear HDR**. In sRGB, `0.046^(1/2.2) ≈ 63/255` medium slate-teal—nearly the same brightness as the sunlit pond floor (`~0.05–0.08` linear)—so alpha-blending it over the bed barely darkens the floor (~10 %), making shadows visually vanish!
- **Fix:**
  1. Set shadow RGB in `SHADOW_FRAGMENT` to **true near-black deep shadow in Linear space**: `vec3(0.0006, 0.0020, 0.0022)` (or use `THREE.MultiplyBlending` darkening the bed by `1 - alpha * 0.72` so it cleanly removes both sunlit silt AND bright caustics underneath each koi!).
  2. Strengthen daytime opacity in `SHADOW_VERTEX`: `vOpacity = clamp(0.84 - heightAboveBed * 0.09, 0.50, 0.80) * uShadowStrength` (still fades smoothly on overcast/night via `uShadowStrength`).
  3. Tighten edge falloff so the fish silhouette (snout, torso, pectoral fins, curved tail) stays clearly legible on the sunlit bed rather than dissolving into a wide faint smear:
     `float edgeSoft = smoothstep(1.0, max(0.24, 0.66 - vSoftness * 0.38), across);`
  4. Offset clearly down-right in midday sun (`POND_CONFIG.koi.shadowSlant`: `[0.38, 0.34]`, and raise `uBedY + 0.085` above `bedUndulation` so undulating slopes never clip the shadow ribbon).
- **Acceptance criterion:** In `12:45 Clear` (portrait & landscape), **every swimming koi casts an unmistakable dark fish-shaped shadow offset down-right on the pond bed** (just like `docs/review/option2-reference.jpg`), softening naturally in Overcast and fading away at Night.

### 2. Overhanging Branches — Sweeping Option 2 Placement, Graded DoF & Reflected Water Canopy — `src/foliage/OverhangingBranches.ts`, `src/config/pondConfig.ts`, `src/water/WaterSurface.ts`
Compare the left side of `phase4-portrait.jpg` against `docs/review/option2-reference.jpg`: currently all 4 boughs are compressed into a narrow vertical curtain (`0–18%` width) of small mushy red/yellow smudges.
- **Sweeping diagonal placement & composition (matching `option2-reference.jpg`):**
  - **Upper-left Japanese maple (*momiji*):** Expand portrait inward reach (`portraitReachFrac`: `0.30 → 0.44`, `landscapeReachFrac`: `0.20 → 0.24`, `maxReachWorldAtY`: `1.65 → 2.05`, keeping the open central feeding pond and top-right fountain completely clear!).
    - Arch the top primary maple bough diagonally **across the top-left corner** (`rootV: -0.96 → tipV: -0.78` reaching behind/past the location pill toward `u ≈ -0.05`!) and sweep the second maple bough diagonally downward-right (`rootV: -0.68 → tipV: -0.34`, curving gracefully out to `~42%` width with 2–3 airy stray outer maple tips floating over the open water!).
  - **Open mid-left boulder window (`v ≈ -0.26..+0.18`):** Keep completely clear between upper and lower clusters so the large pale-grey mossy mid-left boulders sit in full view!
  - **Lower-left golden ginkgo (*ichō*) + crimson maple bouquet (`v ≈ +0.20..+1.0`):**
    - Sweep a **golden ginkgo bough** cleanly out into the mid-lower left (`rootV: +0.38 → tipV: +0.24`, fanning upward-right across `~32–36%` width), layer a **vivid scarlet/coral maple bough** sweeping diagonally below it (`rootV: +0.64 → tipV: +0.52`, reaching `~38–42%` width), and tuck a **bottom-left golden ginkgo spray** (`rootV: +0.92 → tipV: +0.86`) over the bottom-left boulder!
- **Crisp-to-Soft Graded Depth of Field (fix the blurry red/yellow blob look!):**
  - Lower `blurRadiusPx` from `[4, 8.5]` → **`[1.5, 6.5]`**!
    - **Tier 0 (outer/lower tips, `y < blurTierSplitY`):** nearly crisp (`1.5 px` soft optical edge) so you can **clearly see individual 7-lobed maple stars and scalloped golden ginkgo fans** against the water!
    - **Tier 1 (inner/upper foreground leaves closest to lens):** soft creamy photographic bokeh (`6.5 px`), framing the very edge and corners.
  - Make leaves **larger and airier** (fewer clumped tiny blobs!): `leafCountTarget`: `118 → ~88–94`, `momijiScaleMin/Max`: `0.58–0.84` (was `0.46–0.70`), `ginkgoScaleMin/Max`: `0.54–0.74` (was `0.46–0.62`), with wider twig-fork spread and warmer sunlit scarlet/coral/amber color contrast between neighboring maple leaves (matching `option2-reference.jpg`'s luminous orange-red-crimson variety!).
  - Make the slender dark espresso woody boughs & forked twigs clearly legible (`woodBlurScale`: `0.55 → 0.35`, slightly richer dark woody contrast) threading organically through the top-left and lower-left clusters.
  - Ensure `FallingLeaves` hand-over blur & scale remain matched to the new Tier-0/1 radii (`< 1.0/255` diff, 0 blinks).
- **Dark canopy reflection on the shaded left water (`WaterSurface.ts`):**
  - Bias `perimeterCanopy` softly along the upper-left & lower-left margins (or add a gentle dark olive-teal reflection pocket beneath the overhanging boughs) so the water beneath the left branches carries the subtle dark reflected foliage sheen seen in `option2-reference.jpg`.

### 3. Crystal-Clear Fountain Water Stream, Diagonal Bamboo Spout & Bold Top/Left Granite Boulders — `src/fountain/JapaneseFountain.ts`, `src/config/pondConfig.ts`
Compare top-right and left margins of `phase4-portrait.jpg` against `docs/review/option2-reference.jpg`:
- **Translucent glass pouring water stream (fix the solid opaque white rod!):**
  - In `JapaneseFountain.ts` `STREAM_FRAGMENT`: lower opaque whiteness (`bodyAlpha` base `0.24 → ~0.10`, `aeratedTint` mix weight reduced ~50 %, max `alpha` `0.88 → ~0.62`), letting the dark water & stone show cleanly through the middle of the stream while crisp Fresnel rims and sparkling specular filaments gleam brightly—just like the crystal-clear water ribbon in `option2-reference.jpg`!
  - Soften `FOAM_FRAGMENT` into a **delicate lacy ring of tiny aerated bubbles** radiating outward from the plunge rather than a solid opaque white cotton blob!
- **Diagonal sunlit olive-green bamboo *kakehi* spout:**
  - In portrait (`JapaneseFountain.ts` `resize`), angle the spout closer to Option 2's diagonal (`yaw`: `-0.60 → -0.76`) and pull it slightly more into the top-right corner view so **2–3 vivid warm-olive green bamboo segments with crisp dark-rimmed culm rings + the wide open beveled hollow mouth** read boldly right over the giant corner boulder (hiding or tucking the vertical standpipe cleanly behind the corner boulder/greenery, as in `option2-reference.jpg` where the stout bamboo pipe emerges cleanly from the top-right greenery across the rocks!).
- **Bolder, larger rugged pale-grey granite boulders (`POND_CONFIG.habitat.shoreline` + `JapaneseFountain` corner stones):**
  - Pull the key framing boulders slightly further into view and scale them up ~`1.25–1.35×` so they visually anchor the scene like `option2-reference.jpg`:
    - **Top bank (`portrait`):** 2 big rugged pale-grey granite boulders framing the top edge (`v ≈ -0.92..-0.96`, `radius ≈ 0.56–0.72`, `emergentHeight ≈ 0.34–0.44`) leading right into the massive boulder under the bamboo spout, plus a chunky right-side shoulder boulder just below the spout (`u ≈ +0.92`, `v ≈ -0.50`, `radius ≈ 0.54`).
    - **Mid-left pair (`portrait`):** Pull slightly inward (`u ≈ -0.88..-0.92`, `v ≈ -0.14..+0.12`, `radius ≈ 0.60–0.68`, `emergentHeight ≈ 0.36–0.42`) so the two sunlit pale-grey mossy rocks visibly anchor the open mid-left window!
    - **Lower-left corner (`portrait`):** Bigger sunlit pale-grey mossy boulder (`u ≈ -0.82`, `v ≈ +0.88`, `radius ≈ 0.64`) peeking clearly behind the blurred golden ginkgo cluster!
  - Re-verify koi/leaf/pellet collision clearance with the slightly larger boulders (`0` penetrations / `0` stuck pellets).

### 4. Organic Dappled Caustic Patches (D14 = C) & Sun-vs-Shade Contrast — `src/pond/PondBed.ts`, `src/pond/PondRocks.ts`
- **D14 = C:** Break the uniform Voronoi caustic spiderweb in `PondBed.ts` into **organic sunlit patches vs calm shaded pockets**:
  - Modulate `ambientC` by a large-scale dappled sunlight mask (`texFbm` at ~`0.18–0.24` world frequency + `smoothstep(0.32, 0.72, ...)`), strongly damped in `bankShade`, boulder shadows, and under the left overhanging canopy (`u < -0.35`), and tune sunlit `ambientC` peak to `~0.30` (down from uniform `0.38`) so landscape noon water shows sparkling sunlit pockets without competing with the koi!
- **Higher sun-vs-shade floor contrast:** Slightly deepen `bankShade` and boulder `sunShadow` around the pond edges and left canopy (`mix(1.06, 0.48, bankShade)`) so the warm sunlit central water pops against deep moody emerald-shaded edges like `option2-reference.jpg`.

### 5. Delicate Teardrop Lotus Buds & Tighter Lily-Pad Clusters — `src/foliage/PondFoliage.ts`, `src/config/pondConfig.ts`
- Replace the large flat pink circular blossom (`createWaterLilyFlower`) with a **tiny, slender upright teardrop lotus bud** (~`0.45×` the current diameter, narrow vertical pale-cream/soft-blush closed bud tucked discreetly near the pad edge/between pads, matching the tiny bud in `option2-reference.jpg`!).
- Slightly tighten lily pad scale (`~0.80×` of current) in both the top-center-left cove (3–4 compact sunlit spring-green pads nestled together) and bottom-right corner pocket (4 compact pads), keeping the stacked bottom-right HUD buttons clear of the bud.

---

### Verification & Director Review Checklist for Phase 4C
1. **Build:** `npm run typecheck && npm run build` passes cleanly.
2. **Side-by-side comparison against `docs/review/option2-reference.jpg`:** Save new contact sheets to `docs/review/phase4c-portrait.jpg` (12:45 Clear, Overcast, Storm, 17:45 Sunset, 22:00 Night) and `docs/review/phase4c-landscape.jpg` (12:45 Clear, Windy, Storm, 22:00 Night) and verify:
   - Crisp, unmistakable dark fish-shaped koi shadows on the sunlit floor in 12:45 Clear (both orientations), softening in Overcast and gone/faint at Night.
   - Sweeping upper-left maple + lower-left ginkgo/maple boughs with crisp outer Tier-0 leaf silhouettes, creamy Tier-1 edge bokeh, clearly visible dark twigs, and open mid-left boulder window.
   - Crystal-translucent fountain water stream + lacy foam ring + diagonal warm-olive bamboo spout + bold pale-grey granite boulders framing top & left margins.
   - Organic dappled caustic patches (no uniform spiderweb in landscape) + tiny slender lotus buds.
   - Night koi-show lighting still keeps koi brightest (no boulder/lily-pad blowouts) and draw calls remain `≤ 132`.
   - Zero koi penetrations, zero stuck pellets, zero leaf hand-over blinks (`< 1.0/255` diff), zero leaked resources on rotation/dispose.
3. **Update docs & report in `docs/DIRECTOR_CHANNEL.md`**, setting `**Waiting on:** Gemini`.

---

## Phase 4D Specification — Standing Perspective, Elevated Bamboo Spout & Consistent Optical DoF

> **Status: Camera (`20°`), tall bamboo spout, corner greenery, calm portrait floor (D18) & 113 draw calls APPROVED; Canopy-only DoF layering fix → Phase 4E below (2026-12-22).** See [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md) (D19–D21). Differences from the spec:
> - **Oval ripples:** the fountain's rings foreshorten to 0.86 : 1 in portrait and 0.85 : 1 in landscape, not `~0.75 : 1`. A 20° tilt cannot give more at that spot; even the far edge only reaches 0.81.
> - **Leaves:** 176 instead of 152, and 1.25× larger in landscape, because lower leaves look smaller. `maxReachWorldAtY` grew to 2.9 so the canopy still reaches the approved width.
> - **Hand-over blur:** `FallingLeaves` takes the blur the leaf was drawn with (`blurPx`, from its resting height) instead of recomputing it from its height at that moment, which would differ slightly while the leaf sways.
> - **Boulders:** from 20° the submerged flanks looked like pillars, so they flare less (`footFlare 0.42`) and end in dark silt. Three top boulders per orientation were moved.
> - **Fountain position:** insets are `[0.5, 1.36]` in portrait and `[1.95, 1.62]` in landscape, where the taller spout would otherwise be cut off at the right edge.
> - **Portrait stones (D18):** all 16 feature stones have their own portrait positions, and cobbles stay out of the middle too. Portrait spot counts are the same as in Phase 4C (18 grazing, 7 hiding).
> - **Landscape spots:** the stones there are unchanged, but the new view shifts them slightly: 45 grazing and 11 hiding spots instead of 48 and 12.
> - **Draw calls:** the bamboo's node rings are now one mesh, which saves 3.
> **Reference image:** Compare side-by-side against **[docs/review/option2-reference.jpg](./review/option2-reference.jpg)**.
> **Keep intact:** Everything approved in Phase 4B & 4C — warm smoked-glass HUD (untouched), dark grounded koi shadows, sunlit pale-grey granite boulders & mossy rims, dappled caustics (D14 = C), compact lily pads + slender teardrop buds, night koi-show balance (`koi ~140–165` vs bed `< 45`), D11 storm haze, D17 portrait branch reach (`0.50`), draw calls (`≤ 120`), and zero `hash21`.

### 1. True Standing-Over-Pond Perspective (`cameraTiltDeg`: `11° → ~20°`) — `src/config/pondConfig.ts`, `src/core/PondEngine.ts`
- **Why `11°` still reads top-down:** At `11°`, `cos(11°) = 0.982` (only `1.8 %` vertical foreshortening at pond center), so ripples look nearly circular and boulders/bamboo are viewed straight onto their tops.
- **Change:** Increase `POND_CONFIG.cameraTiltDeg` from `11` to **`20`** (acceptable tuning window: `19–21°`, keeping `cameraHeight = 10.4` and `cameraFov = 42°`).
  - At `20°` tilt, center depression is `70°` down into the water, top ray is `49°` down (still pure pond + bank, zero sky/horizon), bottom ray is `-1°` (looking right down by the viewer's feet), `topHalfWidth / bottomHalfWidth ≈ 1.325`, and fountain splash ripples foreshorten naturally into `~0.75:1` horizontal ovals just like `option2-reference.jpg`!
- **Tilt regression checks to adjust cleanly for `20°`:**
  1. **Far-edge coverage:** Confirm `WaterSurface`, `PondBed` floor mesh, and `RippleSimulation` span still cover every visible pixel (including deep pond bed at `y = -bedDepth` at the far top corners in both portrait and landscape) with zero clipped/background edge gaps.
  2. **Top-bank framing:** Taller emergent objects near `-Z` shift slightly higher on screen at `20°` — re-tune `POND_CONFIG.fountain.insetPortrait` / `insetLandscape` and top shoreline boulder `v` positions slightly if needed so the bamboo spout and top granite boulders stay framed right at the top bank like `option2-reference.jpg` (never pushed off the top edge!).
  3. **Midday glare (D5):** Because grazing angle toward the far bank increases slightly from `32°` to `41°`, verify `12:45 Clear` near-white glare stays `< 0.5 %` and koi + shadows stay crystal clear across the upper pond.
  4. **Touch/raycast accuracy:** Verify tap/flick raycasts to `y = 0` stay exact (`0 px` error) in both orientations.

### 2. Elevated, Steeper Bamboo *Kakehi* Spout & Taller Falling Water Jet — `src/fountain/JapaneseFountain.ts`, `src/config/pondConfig.ts`
- **Root cause:** In Phase 4C, `spoutGroup.position.y = 0.6`, `rotation.x = 0.132` (`7.5°`), and `lipY = 0.40` made the bamboo tube sit almost flat and low against the water, which was the biggest giveaway of a top-down angle.
- **Fix (match `option2-reference.jpg`'s top-right corner):**
  1. **Elevate & steepen the culm:** Raise `spoutGroup.position.y` to **`~1.05–1.18`** and increase downward slope `spoutGroup.rotation.x` from `0.132` (`7.5°`) to **`~0.30–0.36`** (`17–21°`), placing the beveled mouth lip at **`lipY ≈ 0.72–0.80`** above `y = 0` (`ΔZ = localImpactZ - localSpoutTipZ ≈ 0.48–0.56`).
  2. **Graceful taller parabolic water drop:** Update `createParabolicStreamGeometry()` to start cleanly inside the steeper beveled trough and fall from `lipY ≈ 0.72–0.80` down into the plunge zone (`y = -0.025`). Seen under the `20°` camera tilt, the water column now reads as an unmistakable **tall, curving crystal-glass stream** dropping from an elevated diagonal spout into foreshortened oval ripples below!
  3. **Supporting corner boulders & fuller greenery:** Raise the supporting corner granite boulders slightly so the elevated culm rests solidly on stone (never floating), and thicken/expand the lush dark mondo-grass & fern tufts tucked behind and around the culm (`POND_CONFIG.fountain.greenery`) to match `option2-reference.jpg`'s rich dark green corner backdrop.
  4. **Softer lacy foam ring:** Slightly soften `FOAM_FRAGMENT` and trim oversized droplet specks so the plunge collar reads as a delicate lacy aerated ring rather than scattered bright dots.

### 3. Consistent, Continuous Optical Depth of Field for Leaves & Branches — `src/foliage/OverhangingBranches.ts`, `src/foliage/leafTexture.ts`, `src/foliage/FallingLeaves.ts`, `src/config/pondConfig.ts`
- **Root causes of inconsistent DoF in Phase 4C:**
  1. **Hard 2-tier cliff:** `tier = leaf.pos.y < blurTierSplitY ? 0 : 1` with `blurRadiusPx = [1.5, 6.5]` jumps **4.3×** across `y = 6.4`, placing razor-sharp cutout leaves directly beside mushy blurry blobs on the exact same twig.
  2. **Wood-vs-leaf mismatch:** `woodBlurScale = 0.15` renders razor-sharp dark vector twigs straight through heavily blurred `6.5 px` foreground leaves (especially jarring in Storm and Sunset).
  3. **Thin depth slab (`y = 5.6..6.95`):** Leaves at nearly identical apparent scale had wildly different blur.
- **Fix (physically unified, zero added draw calls):**
  1. **4 continuously interpolated bokeh tiers (zero hard cliff!):**
     - Replace 2-tier `blurRadiusPx: [1.5, 6.5]` with **4 monotonically spaced tiers**, e.g. **`blurRadiusPx: [1.6, 3.0, 5.2, 8.2]`** (stored in the same `DataArrayTexture` — `20` layers total, still **1 draw call**; check `BOKEH_LEAF_INSET` e.g. `0.72` so the `8.2 px` bokeh disc never clips at quad borders).
     - Expand `aLeaf` from `vec2` to **`vec3`**: `(variantIndex, shade, blurTierFloat)` where `blurTierFloat ∈ [0, 3]` is computed smoothly from each leaf's actual height `y` via a single continuous helper `canopyBlurPxAt(y)` (linearly/physically mapping `heightMin → 1.6 px` up to `heightMax → 8.2 px`, inverted into continuous tier index `blurTierFloat`).
     - In `LEAF_FRAGMENT`, sample `floor(vBlurTier)` and `ceil(vBlurTier)` from `uLeaves` (**2 cheap fetches**, same draw call) and blend in **premultiplied alpha space** (`pm = mix(vec4(c0.rgb * c0.a, c0.a), vec4(c1.rgb * c1.a, c1.a), frac); leaf = vec4(pm.rgb / max(pm.a, 1e-4), pm.a)`) — guaranteeing **100 % smooth, continuous optical DoF** with zero edge halo and zero step jump between neighboring leaves!
  2. **True 3D canopy depth layering (`heightMin: 3.8`, `heightMax: 7.4`):**
     - Spread the 5 boughs across genuine vertical depth (`y ≈ 3.8–7.4`):
       - **Lower / outer twigs sweeping over the open water** (`y ≈ 3.8–5.0`, reaching up to `portraitReachFrac = 0.50` per D17 = A): gently soft (`~1.6–2.6 px`), showing delicate 7-lobed maple stars and golden ginkgo fans cleanly against the pond.
       - **Mid-canopy** (`y ≈ 5.0–6.2`): smooth progressive softening (`~3.0–5.0 px`).
       - **Closest foreground edge & corner sprays** (`y ≈ 6.2–7.4`, tucked nearer the left/top-left/bottom-left edge): naturally larger by perspective AND smoothly melting into creamy foreground bokeh (`~5.5–8.2 px`) just like `option2-reference.jpg`!
  3. **Lock wood blur to the exact same optical CoC curve as leaves (no more razor-sharp twigs in bokeh!):**
     - Remove the mismatched `woodBlurScale = 0.15` override. In `OverhangingBranches.writeStrandAttributes()`, derive each wood vertex's blur radius directly from the **same `canopyBlurPxAt(y)` optical curve** (converted to world units via the same leaf-scale CoC factor, `woodBlurMatch ≈ 0.85–1.0`).
     - Slightly thicken primary bough/twig radii (`bough radius ~0.018–0.026` tapering to slender `0.008–0.011` outer tips) so lower outer twigs (`y ≈ 4.0–5.0`) remain crisp, dark, and organically readable while high foreground boughs (`y ≈ 6.5–7.4`) defocus in exact lockstep with their attached bokeh leaves!
  4. **Seamless `FallingLeaves` hand-over:**
     - Update `FallingLeaves.launchFromBranch()` to compute `baked = canopyBlurPxAt(shed.position.y)` (continuous, replacing the old 2-tier ternary) so detached leaves keep `< 1.0 / 255` mean diff and `0` blinks across all heights.

### 4. Calm Portrait Mid-Pond Floor (D18 = B) — `src/config/pondConfig.ts`, `src/pond/PondHabitat.ts`
- In **portrait only** (keeping landscape untouched), nudge the central mid-pond feature stones (`POND_CONFIG.habitat.rocks` / `PondHabitat` layout) outward toward the pond edges/banks so the open central sunlit water has a calm, uncluttered emerald bed — letting every koi's dark cast shadow read cleanly without breaking up over mid-pond rocks (matching `option2-reference.jpg`).
- Preserve the **exact same count of `ForageSpot` and `ShelterSpot` spots** and verify zero overlap with shoreline boulders or koi paths.

---

### Verification & Director Review Checklist for Phase 4D
1. **Build:** `npm run typecheck && npm run build` passes cleanly (record precache KiB and bundle size).
2. **Side-by-side contact sheets (`docs/review/phase4d-portrait.jpg` & `docs/review/phase4d-landscape.jpg`):**
   - Each sheet starts with `option2-reference.jpg` side-by-side against `12:45 Clear`, followed by Overcast, Storm, Sunset (portrait) / Windy, Storm (landscape), and 22:00 Night.
   - Verify **unmistakable standing perspective**: foreshortened oval fountain ripples, clearly elevated & steeply angled bamboo spout with a tall curving glassy water drop, and visible boulder/bank depth relief.
   - Verify **consistent, photographic DoF**: smooth blur gradient from lower outer leaves (`~1.6–2.6 px`) through mid-canopy to creamy foreground bokeh (`~6–8.2 px`), with **zero** sharp-vs-blurry step jumps on any twig and **zero** razor-sharp vector twigs slicing through blurred leaves (check Storm panel explicitly!).
   - Verify **D18 = B**: open calm portrait floor showing crisp, unbroken koi cast shadows across the center.
3. **Regression checks:**
   - Zero uncovered far-corner pixels at `20°` tilt (portrait + landscape + extreme aspect ratios), exact `0 px` tap raycast accuracy, midday clear near-white glare `< 0.5 %`.
   - Leaf hand-over mean diff `< 1.0 / 255`, `0` blinks, every leaf lands sharp.
   - Draw calls `≤ 120`, night koi-show balance intact (koi brightest), `0` koi boulder penetrations, `0` stuck pellets, `0` leaked resources on rotation/dispose, `0` console errors.
4. **Docs & Director Channel:** Update `CLAUDE.md` & `GEMINI.md` (Contract 1 `cameraTiltDeg` & `cameraZ` values, keeping them identical except line 1), `docs/ARCHITECTURE.md`, `docs/PROGRESS.md`, `README.md`, post Phase 4D report + screenshots + any open decisions in `docs/DIRECTOR_CHANNEL.md`, and set `**Waiting on:** Gemini`.

---

## Phase 4E Specification — Canopy-Only Clean Layered Branches & Cohesive Depth of Field

> **Status: Layered anti-random-blur structure APPROVED; Leaf artwork, translucency & silky softness → Phase 4F below (2026-12-22).** See [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md) (D22–D23). Differences from the spec:
> - **Leaf size:** maple `0.60–0.80` and ginkgo `0.50–0.64` instead of `0.46–0.62` and `0.40–0.52`. At the spec's size, 112 leaves read as small scattered specks; in the reference each leaf is about twice as wide on screen.
> - **Twigs:** `0.24–0.44` long instead of `0.40–0.68`, still scaled by `pondViewScaleAtY()`. Longer ones reached into the neighbouring sprays.
> - **Fans instead of even spacing:** leaves gather near the twig ends and may touch.
> - **Added `band`:** each spray's twigs keep to their own stretch of the bank, so gold and red stay apart and the corner sprigs cannot wander up or down the edge.
> - **Corner leaves:** `foregroundLeafScale 0.76` (the spec's optional cap was `0.78`), so they fit their short reach.
> - **Blur:** the sweeping boughs get `1.2–1.9 px`, a little over the spec's `1.6` at the highest leaves near the edge; the curve itself is the spec's.
> **Scope lock:** Touch **ONLY** `src/foliage/OverhangingBranches.ts` and `POND_CONFIG.foliage.branches` in `src/config/pondConfig.ts` (do **not** modify `PondEngine`, `JapaneseFountain`, `PondHabitat`, `PondBed`, `KoiSystem`, `WaterSurface`, or `HudOverlay` — Phase 4D's camera, spout, floor, shadows, boulders, caustics, night balance, and HUD are all **APPROVED**).
> **Reference image:** Compare side-by-side against **[docs/review/option2-reference.jpg](./review/option2-reference.jpg)**.

### Why Phase 4D's Canopy Looked Messy & Randomly Blurred (Exact Root Causes)
1. **Steep vertical plunge per bough (`rootY 7.35 → tipY 4.1`, `ΔY = 3.25`):** Every bough plunged 3+ units straight down across the entire `1.6 → 8.2 px` blur span, so twigs from the high blurry half (`y ≈ 6.5`) and twigs from the low crisp half (`y ≈ 4.2`) overlapped in the **same tight screen clusters** — mixing blurry red/yellow smudges directly beside razor-sharp leaves!
2. **Perspective magnification bug on fixed-length twigs (`layOut()` lines 889–903):** Fixed world-unit twigs (`0.40–0.68`) sprouting from high roots (`y ≈ 6.5`, `viewScale = 0.375`) project **`1.6×` wider on screen** (`1.73` water units) than twigs at low tips (`y ≈ 4.1`, `viewScale = 0.606`, `1.07` water units). As a result, heavily blurred high twigs literally poked **further right over the open pond** than the crisp low tips!
3. **Cluttered density (`176` leaves):** 176 overlapping leaves packed across colliding depths read like messy confetti instead of `option2-reference.jpg`'s clean, airy Japanese maple & ginkgo sprays.

### Exact Phase 4E Fix (3 Clean Rules — Still 3 Draw Calls, Faster Mobile FPS!)

#### 1. Nearly Horizontal, Depth-Separated Bough Layers (Zero Random Sharp/Blurry Mixing!)
Replace the 5 steep-diving boughs with **two clean optical depth planes**, where every single bough is **nearly horizontal** (`|rootY - tipY| ≤ 0.35`, and twig vertical droop `≤ 0.10`!) so **every leaf and twig on a given spray shares one cohesive, uniform focus**:

- **Layer A — 5 Main Sweeping Mid-Canopy Boughs (`y ≈ 3.85–4.35`, cohesive gentle softness `~1.0–1.8 px` blur):**
  These form the graceful, airy maple & ginkgo sprays sweeping over the pond (leaving the mid-left boulder window `v ≈ -0.26..+0.18` open):
  1. **Upper-left top maple** (`zone: 'upper'`, `rootV: -0.96 → tipV: -0.78`, **`rootY: 4.35 → tipY: 4.05`**, `tipReach: 0.96`, `leaves: ~22`, `twigs: 5`): arches across the top-left corner behind the badge.
  2. **Upper-left sweeping maple** (`zone: 'upper'`, `rootV: -0.68 → tipV: -0.34`, **`rootY: 4.15 → tipY: 3.85`**, `tipReach: 0.94`, `leaves: ~22`, `twigs: 5`): sweeps gracefully down-right over the open water with airy maple stars & visible dark forked twigs.
  3. **Mid-lower golden ginkgo** (`zone: 'lower'`, `rootV: 0.36 → tipV: 0.22`, **`rootY: 4.10 → tipY: 3.85`**, `tipReach: 0.72`, `leaves: ~16`, `twigs: 4`): cohesive golden ginkgo fan cluster — **zero** blurry smudges poking into the open mid-left window!
  4. **Lower-left scarlet maple** (`zone: 'lower'`, `rootV: 0.64 → tipV: 0.50`, **`rootY: 4.25 → tipY: 3.95`**, `tipReach: 0.90`, `leaves: ~20`, `twigs: 5`): cohesive vivid crimson/coral maple spray — **zero** blurry blobs mixed inside the crisp maple stars!
  5. **Bottom-left golden ginkgo** (`zone: 'lower'`, `rootV: 0.92 → tipV: 0.84`, **`rootY: 4.35 → tipY: 4.10`**, `tipReach: 0.82`, `leaves: ~14`, `twigs: 3`): clean golden fans framing the bottom-left boulder.

- **Layer B — ONLY 2 Short, Sparse Foreground Bokeh Corner Sprigs (`y ≈ 6.6–6.9`, creamy foreground bokeh `~5.8–7.6 px` blur, tucked STRICTLY into the near-left corners!):**
  These replicate `option2-reference.jpg`'s authentic macro-foreground corner bokeh (visibly larger because they are close to the lens, framing ONLY the extreme edge/corners, **never** reaching over the mid-pond sprays or open water!):
  6. **Top-left corner foreground bokeh maple** (`zone: 'upper'`, `rootV: -0.98 → tipV: -0.76`, **`rootY: 6.90 → tipY: 6.65`**, **strictly short `tipReach: 0.34`** of reach, `leaves: ~9`, `twigs: 2`, crimson/coral momiji): stays tightly tucked in the extreme top-left corner behind/beside the location pill, never hanging down over the upper-left koi!
  7. **Bottom-left corner foreground bokeh ginkgo/maple** (`zone: 'lower'`, `rootV: 0.96 → tipV: 0.76`, **`rootY: 6.90 → tipY: 6.65`**, **strictly short `tipReach: 0.38`** of reach, `leaves: ~9`, `twigs: 2`, golden ginkgo + warm maple): stays tightly tucked over the extreme bottom-left corner boulder, giving creamy near-lens depth framing just like `option2-reference.jpg`!

- **Enforce strict per-bough reach clamp for Layer B:** Clamp Layer B twigs and leaves to **`bough.spec.tipReach * reachAt(edge)`** (NOT the full canopy `reachAt(edge)`!) so a foreground bokeh twig or leaf can **never** wander past its corner reach out over Layer A's crisp sprays or the open water!

#### 2. Scale Twig Lengths by `pondViewScaleAtY(bounds, y)` (Fixes the `1.6×` High-Twig Projection Bug!)
- In `OverhangingBranches.layOut()` (line 889), multiply twig `length` by `pondViewScaleAtY(this.bounds, a.y) / pondViewScaleAtY(this.bounds, CFG.heightMin)` (or define twig length in **water-plane projected units** multiplied by `pondViewScaleAtY(this.bounds, a.y)`):
  - Now twigs at `y = 6.7` and twigs at `y = 4.0` have predictable, proportional screen-space reach — high bokeh twigs can **never** shoot `1.6×` further across the screen than low crisp twigs!
- Keep twig vertical drop tiny (`between(0.01, 0.09)` instead of `0.02..0.24`), so every twig stays in its bough's cohesive optical focus plane.

#### 3. Airier Botanical Composition (~108–118 Leaves Instead of Cluttered 176!) & Tuned Blur Curve
- Reduce `leafCountTarget` from **`176` → `~112`** (`94` across the 5 main Layer-A sprays + `18` across the 2 Layer-B foreground corner sprigs — ~36 % fewer canopy quads for cleaner look **and** better phone FPS!).
- Slightly refine Layer-A leaf sizing (`momijiScaleMin/Max: 0.46–0.62`, `ginkgoScaleMin/Max: 0.40–0.52`; Layer-B leaves at `y ≈ 6.7` automatically appear `~1.7×` larger in perspective, or apply a gentle `0.78×` scale cap on `y > 6.0` if any single corner bokeh leaf feels oversized) so every Layer-A maple star and ginkgo fan reads clearly with graceful open water gaps and slender dark forks between them!
- Tune `blurRadiusPx`: **`[1.2, 2.8, 5.2, 7.6]`** across `heightMin: 3.8` → `heightMax: 7.0`:
  - Layer A (`y = 3.85–4.35`) sits cleanly at **`~1.2–1.6 px`** (crisp, natural optical softness — NOT harsh 0-px digital stickers, NOT blurry smudges!).
  - Layer B (`y = 6.65–6.90`) sits cleanly at **`~6.6–7.4 px`** (creamy foreground corner bokeh!).
  - Keep the exact same 4-tier continuous `canopyBlurPxAt(y)` shader interpolation, `woodBlurMatch`, and `FallingLeaves` continuous hand-over blur (`< 1.0 / 255` diff, `0` blinks).

---

### Verification & Director Review Checklist for Phase 4E
1. **Build:** `npm run typecheck && npm run build` passes cleanly.
2. **Side-by-side contact sheets (`docs/review/phase4e-portrait.jpg` & `docs/review/phase4e-landscape.jpg`):**
   - Each starts with `option2-reference.jpg` side-by-side against `12:45 Clear`, followed by Overcast, Storm, Sunset (portrait) / Windy, Storm (landscape), and 22:00 Night.
   - **Explicitly inspect the 3 problem zones from Phase 4D:**
     1. Upper-left maple spray over water: cohesive crisp-soft focus across the whole spray, zero random blurry smears hanging down over the koi!
     2. Mid-left ginkgo edge bordering the open boulder window: clean golden fans, zero blurry smudge poking out into open water!
     3. Lower-left scarlet maple spray beside the koi: cohesive red maple stars with slender dark twigs & airy gaps, zero random blurry blobs mixed into the clump!
   - Confirm creamy foreground bokeh (`~6.6–7.4 px`, visibly larger leaves) frames **only** the extreme top-left & bottom-left corners cleanly like `option2-reference.jpg`.
   - Confirm Storm and Night panels stay clean (no sharp vector twigs cutting through blurred corner leaves, night koi still brightest).
3. **Regression checks:**
   - Leaf hand-over mean diff `< 1.0 / 255`, `0` blinks, every leaf lands sharp; branch detach share stays `~70–75 %` portrait / `~50 %` landscape; storm reach stays `≤ 50 %` portrait / `≤ 24 %` landscape.
   - Draw calls remain `≤ 115` (`0` added), `0` leaked resources on rotation/dispose, `0` console errors.
4. **Docs & Director Channel:** Update `docs/PROGRESS.md`, `docs/DIRECTOR_CHANNEL.md` (report + `phase4e-*.jpg` + any open decision), mark Phase 4E implemented in `docs/OPTION2_ROADMAP.md`, and set `**Waiting on:** Gemini`.

---

## Phase 4F Specification — Botanical Leaf Realism, Backlit Translucency & Silky Optical Softness

> **Status: Leaf paintings, backlit glow & silky softness APPROVED; Density, larger scale & peak-*kōyō* warmth → Phase 4G below (2026-12-22).** See [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md) (D24–D25). Differences from the spec:
> - **Maple lobes:** about as wide as before at their broadest (`0.072` against `0.074` of the leaf) instead of `0.72 ×`, but they now taper to long points and are divided more deeply. At the spec's width they looked spindly once blurred; the reference's lobes are fuller.
> - **Colours:** the two reds are slightly cooler and the three golds slightly darker than the listed values, because the render came out more orange and brighter than the reference when measured.
> - **Backlight:** the spec's formula, with `backlitTranslucency` lowered from `0.42` to `0.3`: it passes more light than the old one and washed the reds out.
> - **Ginkgo pleats:** 11 broad ones instead of many fine ones, which the soft focus erased.
> - **Leaves:** 136, with 13 in the corner sprigs (was 18) and the rest on the sweeping boughs. Blur there reaches `2.7 px` near the roots, on the spec's own curve.
> - **Added:** leaves that would hang edge-on to the viewer are levelled a little (the wider droop and roll had made slivers in landscape).
> - **Outside "palettes only" in `PondFoliage.ts`:** the contact circles of floating leaves were refitted to the new, slimmer shapes, or leaves would have pushed each other across a visible gap.
> **Scope lock (foliage-only):** Touch **ONLY** `src/foliage/leafTexture.ts`, `src/foliage/PondFoliage.ts` (leaf canvas palettes only), `src/foliage/OverhangingBranches.ts`, `src/foliage/FallingLeaves.ts` (only if `CANOPY_LIGHT_GLSL` / hand-over needs matching), and `POND_CONFIG.foliage.branches` in `src/config/pondConfig.ts`. **Do NOT touch** `PondEngine`, `JapaneseFountain`, `PondHabitat`, `PondBed`, `KoiSystem`, `WaterSurface`, or `HudOverlay`.
> **Reference image:** Zoom directly into the left-side maple & ginkgo foliage of **[docs/review/option2-reference.jpg](./review/option2-reference.jpg)** and compare leaf-for-leaf!

### Why Phase 4E's Leaves Still Looked Vastly Different From `option2-reference.jpg`
Phase 4E fixed the random-blur & crossing-twig bug, which made the remaining gap crystal clear:
1. **Flat clip-art leaf painting (`leafTexture.ts` + `PondFoliage.ts`):** Our *momiji* are chunky sawtooth red triangles with flat matte fills, and our *ginkgo* are oversized solid yellow Pac-Man wedges — vs `option2-reference.jpg`'s slender, deeply divided acuminate Japanese maple lobes with 3D midrib fold shading & rich coral/crimson/amber gradients, and delicate narrower pleated warm honey-gold ginkgo fans clustered in botanical rosettes.
2. **Opaque matte paper-cutout lighting (`LEAF_FRAGMENT`):** Leaves lack warm backlit subsurface translucency glowing through thin sunlit blades and deep shadowed crimson/mahogany interior volume behind the front leaves.
3. **Sub-pixel razor-sharp Layer A (`1.2 px` = `< 0.6 CSS px`) vs mushy corner blobs (`7.3 px`) + horizontal zebra-stripe `band` gaps:** Hanging leaves look like razor-sharp stickers pasted onto the pond rather than softly elevated overhead foliage, and rigid `band` limits carve empty horizontal stripes across the upper-left maple and lower-left sprays.

---

### 1. Painterly Botanical *Momiji* & *Ginkgo* Leaf Artwork — `src/foliage/leafTexture.ts`, `src/foliage/PondFoliage.ts`
Upgrade both leaf painters (`256×256` — or `320×320` if helpful for crisper lobe tips — feeding floating, falling, and canopy leaves alike, `0` added draw calls!):

#### A. Japanese Maple (*Momiji / Acer palmatum*) — `paintMomijiLeafCanvas()`
- **Graceful slender deeply-incised silhouette (kill the chunky sawtooth star look!):**
  - Narrower, longer tapering **7 lobes** divided deeply almost to the palmate center (`~18 %` palmate web radius, NOT a chunky fat center), with **long slender acuminate needle-tips** (`width` ~`0.72×` of current, tapering smoothly to a fine pointed tip) and **gentle natural micro-serration** (finer, subtler edge teeth using 24–28 smooth steps instead of 14 jagged sawtooth spikes!).
  - Add a tiny deterministic per-variant organic lobe bend/asymmetry (passing an optional `seed` or variant index) so neighboring maple leaves don't look like cloned rubber stamps.
- **3D folded-lobe shading & multi-tone painterly gradient (kill the flat matte fill!):**
  - Paint each lobe in **two halves along its midrib** (one half slightly warmer/brighter catching sunlit sky, the opposite half ~12–18 % deeper velvety crimson/ruby) so every single lobe has real 3D crease relief!
  - Multi-stop organic color blend from a **warm translucent backlit coral/amber inner blade** out toward **richer ruby-crimson & subtly bronzed tips**, plus a tiny **olive-crimson stem junction** (`petiole` slender & tapering).
  - Paint **delicate luminous central midribs** (pale translucent salmon-gold/warm-rose near the base, darkening toward the tips) + **subtle fine branching secondary feather veins** across each lobe, plus gentle organic mottled pigment variation (soft semi-transparent blotches so no leaf is a flat gradient!).
- **Option 2 Momiji palette (`PondFoliage.ts` — 4 rich autumn variants instead of 3 flat reds!):**
  1. **Glowing rose-coral / salmon-scarlet** (sunlit translucent hero maple: warm coral-pink/salmon center `#e4725e` → scarlet mid `#bc362e` → deep ruby tips `#741b1d`),
  2. **Deep classic *momiji* crimson** (`#b52e2a` → `#83191b` → `#4a0d11`),
  3. **Sunlit autumn vermilion-amber** (warm glowing orange-gold center `#e39a4e` → fiery burnt-orange `#c6552c` → crimson tips `#7e2219`),
  4. **Shaded wine-burgundy / dark russet** (`#7d2125` → `#511318` → `#2e090c` — adds rich dark-crimson interior depth when mixed ~18–22 % into the canopy!).

#### B. Japanese Ginkgo (*Ichō / Ginkgo biloba*) — `paintGinkgoLeafCanvas()`
- **Delicate narrower pleated fan silhouette (kill the giant flat yellow Pac-Man look!):**
  - Narrower, more graceful fan spread (`halfAngle ≈ 0.80–0.86` instead of huge `1.06`), gently concave graceful side margins sweeping cleanly from a slender sage-amber petiole, a **softer organic central bilobed cleft**, and a **delicately ruffled/scalloped upper rim** (organic subtle asymmetry per variant!).
- **Accordion fan pleats & warm antique honey-gold shading:**
  - Paint **radiating accordion-like light & shadow pleats** from the stem base (soft alternating sunlit pale-gold ridges and warm honey-ochre/olive-shaded valleys) so every fan looks thin, papery, and 3D-corrugated instead of a flat yellow sticker!
  - Soft **warm olive-amber stem base** blending smoothly into **translucent warm honey-gold / antique ochre** blades with delicately warm toasted-ochre outer margins and fine dichotomous radiating veins.
- **Option 2 Ginkgo palette (`PondFoliage.ts` — 3 warm honey-ochre variants instead of flat canary yellow):**
  1. **Warm honey-gold** (`#d9ad5b` light → `#ab7d34` deep),
  2. **Antique ochre-olive** (`#c59648` light → `#8b6528` deep — soft muted autumn warmth!),
  3. **Sunlit pale amber-gold** (`#e3bc6e` light → `#b88636` deep).

---

### 2. Backlit Subsurface Translucency & Rich 3D Canopy Depth Shading — `src/foliage/OverhangingBranches.ts` (`LEAF_FRAGMENT`, `CANOPY_LIGHT_GLSL`)
- **Warm backlit subsurface glow (replace flat washed-out backlight!):**
  - In `LEAF_FRAGMENT`, compute a **saturated, edge-boosted subsurface transmission term** when the sun is out (`uCanopySun`): thin autumn leaves transmit rich saturated warm light (`vec3 trans = pow(max(albedo, 0.001), vec3(0.75)) * vec3(1.22, 0.86, 0.56)`), stronger toward the thinner outer blade (`0.65 + 0.55 * length(vLeafPlane)`) and modulated by `vShade` so **sunlit front/outer leaves glow like real backlit autumn silk** while **shaded interior leaves stay deep, velvety, saturated crimson & ochre** (never muddy or flat)!
  - Keep the exact same backlight curve shared with `FallingLeaves` via `CANOPY_LIGHT_GLSL` so hand-over diff stays `< 1.0 / 255`.
- **Richer layered canopy volume (kill the 2D sticker-sheet flatness!):**
  - Strengthen interior self-occlusion (`canopyShadeMax`: `0.60 → ~0.72`) and slightly widen leaf 3D pose variation (`droop: 0.08..0.78`, `roll: -0.58..0.58`, stronger curved-blade lighting normal) so neighboring leaves catch sunlight at subtly different angles — creating crisp dark-crimson shadowed pockets behind glowing translucent coral-red & honey-gold front leaves just like `option2-reference.jpg`!
  - Keep night balance untouched (at night `uCanopySun = 0`, so night canopy stays dark & silhouette-like while koi glow brightest).

---

### 3. Silky Photographic Optical Softness, Smaller Ginkgo Rosettes (D23) & Continuous Organic Framing — `src/foliage/OverhangingBranches.ts`, `src/config/pondConfig.ts`
- **Silky photographic softness (fix sub-pixel sharp stickers vs mushy corner blobs):**
  - Update `blurRadiusPx` from `[1.2, 2.8, 5.2, 7.6]` → **`[2.0, 3.4, 5.0, 6.6]`** across `heightMin: 3.8` → `heightMax: 7.0`.
  - Layer A (`y ≈ 3.85–4.50`) now sits at **`~2.0–2.6 px`** — every slender 7-lobed maple star and pleated ginkgo fan remains unmistakably legible, **yet has silky, natural overhead lens softness** so it immediately floats *above* the razor-sharp water & koi instead of looking like flat stickers pasted onto the pond!
  - Layer B (`y ≈ 6.50–6.85`, still strictly corner-clamped!) sits at **`~5.8–6.4 px`** — creamy foreground corner bokeh without feeling disconnected from Layer A!
- **D23 Split sizing & botanical ginkgo rosettes:**
  - **Momiji:** Keep bold graceful sizing **`momijiScaleMin/Max: 0.58–0.78`** (looks airy & elegant with the new slender deeply-incised lobes!).
  - **Ginkgo:** Shrink to delicate **`ginkgoScaleMin/Max: 0.38–0.50`** and tighten twig-end fan clustering on ginkgo boughs so 3–5 small pleated golden fans radiate naturally in tight **rosette whorls** along slender twigs (matching `option2-reference.jpg`'s delicate clustered ginkgo fans instead of big scattered yellow slices!).
- **Eliminate artificial zebra-stripe `band` gaps while preserving Phase 4E's clean focus separation:**
  - Keep Phase 4E's anti-random-blur discipline (nearly horizontal boughs, `pondViewScaleAtY`-scaled twigs, corner-clamped Layer-B sprigs, and open mid-left boulder window `v ≈ -0.22..+0.14`!).
  - Allow the two **upper-left maple boughs** to overlap organically across `v = -1.02..-0.24` (with `~128–136` total leaves across the canopy, including ~20 % darker wine-burgundy backing leaves slightly lower/behind) so the top-left reads as **one lush, continuous cascading Japanese maple bough** with 2–3 airy sunlit outer leaves floating over the water — NO empty horizontal stripe between Bough 0 and Bough 1!
  - Similarly let the lower-left **ginkgo (`v = +0.16..+0.50`)**, **scarlet maple (`v = +0.44..+0.82`)**, and **bottom-left ginkgo (`v = +0.76..+1.02`)** nestle organically right against each other without artificial blank gaps, while keeping Layer-B corner sprigs strictly tucked in the top-left and bottom-left corners!

---

### Verification & Director Review Checklist for Phase 4F
1. **Build:** `npm run typecheck && npm run build` passes cleanly (record precache KiB and bundle size).
2. **Side-by-side contact sheets (`docs/review/phase4f-portrait.jpg` & `docs/review/phase4f-landscape.jpg`):**
   - Each starts with `option2-reference.jpg` side-by-side against `12:45 Clear`, PLUS include a **zoomed-in left-canopy comparison strip** (or clear high-res side-by-side) so both Director and User can inspect maple lobe delicacy, 3D crease shading, backlit glow, ginkgo fan size/pleats, silky optical softness, and corner bokeh directly against `option2-reference.jpg`!
   - Also check Overcast, Storm, Sunset, and 22:00 Night panels (verify night koi stay brightest and Storm silhouettes look natural).
3. **Regression checks:**
   - Zero random sharp-vs-blurry mixing inside any spray (Phase 4E invariant intact!).
   - Leaf hand-over mean diff `< 1.0 / 255`, `0` blinks, every leaf lands sharp; branch reach `≤ 50 %` portrait / `≤ 24 %` landscape in storm.
   - Draw calls remain `≤ 115` (`0` added — note adding a 4th momiji + 3rd ginkgo canvas only adds `2 × 4 = 8` array layers inside the same single `DataArrayTexture`), `0` leaked resources on rotation/dispose, `0` console errors.
4. **Docs & Director Channel:** Update `docs/PROGRESS.md`, `docs/DIRECTOR_CHANNEL.md` (report + `phase4f-*.jpg` + any open decision), mark Phase 4F implemented in `docs/OPTION2_ROADMAP.md`, and set `**Waiting on:** Gemini`.

---

## Phase 4G Specification — Thick Peak *Kōyō* (`紅葉`) Foliage Density & Warm Sunlit Tapestry

> **Status: APPROVED (2026-12-23) — All Option 2 phases complete, merged in PR #26.** See [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md) (D26). Accepted differences from the spec:
> - **Leaf spacing (`room`):** `0.21` at the bank rising to `0.3` at the canopy's outer edge instead of a flat `0.24`, so the tips stay airier; `0.2` instead of `0.15` inside a ginkgo whorl, where the fans otherwise stacked like coins. Backing leaves use `0.15` as asked.
> - **Ginkgo whorls:** three nodes of four as asked, but filled side by side (3, 2 and 1 fans on a twig of six). Filled one after another, the third node would never have been reached. The fans also spread less widely, or they closed into rosettes in landscape.
> - **Boulder window:** the second maple bough and its band end a little higher and the ginkgo band starts a little lower, because the larger leaves had begun to close the gap.
> - **Reach:** twigs end slightly earlier (`BLADE_HALF`), since the larger leaves passed the landscape limit by 0.1 % in a storm.
> - **Bottom corner sprig:** its maple leaves are amber instead of crimson, which had read as a dark red smear.
> - **Colours:** the coral, amber and burgundy palettes in `PondFoliage.ts` are slightly warmer (the optional part). Falling and floating leaves share them.
> **Scope lock:** Touch **ONLY** `src/foliage/OverhangingBranches.ts`, `POND_CONFIG.foliage.branches` in `src/config/pondConfig.ts`, and (optionally) minor warm hex accents in `src/foliage/PondFoliage.ts`. Keep Phase 4F's leaf painting shapes (`leafTexture.ts`), silky optical softness (`blurRadiusPx: [2.0, 3.4, 5.0, 6.6]`), anti-random-blur 2-layer structure, and everything outside the canopy (`PondEngine`, `JapaneseFountain`, `PondHabitat`, `PondBed`, `KoiSystem`, `WaterSurface`, `HudOverlay`) **100 % untouched**!
> **Reference image:** Compare both full-frame AND enlarged left-bank crops against **[docs/review/option2-reference.jpg](./review/option2-reference.jpg)** — target **lush, thick Kyoto peak-*kōyō* foliage**, not sparse twiggy branches!

### 1. Real Leaf-on-Leaf Overlapping Along Full Twigs — `src/foliage/OverhangingBranches.ts`
- **Fix the spacing push-apart (`spaceLeaves()`, line 1091):**
  - Slender 7-lobed maple quads are ~60 % transparent space between lobes, so `room = 0.45` pushed leaves far apart and carved big empty water holes along the branches.
  - Lower `room` from `0.45` → **`0.24`** for normal leaves and `0.27` → **`0.15`** for backing leaves & ginkgo whorls so adjacent leaves **overlap naturally like real shingled autumn foliage** — covering the main boughs thickly while letting water breathe cleanly through the airy outer tips!
- **Clothe the full twig length (no bare black sticks!):**
  - In `spaceLeaves()`, populate maple leaves across **`t = 0.08..1.0`** (was `0.25..1.0`) and add a **3rd whorl node** on ginkgo twigs (**`WHORL_SIZE = 4`**, **`WHORL_NODES = [0.96, 0.62, 0.28]`**, was `3` at `[0.96, 0.4]`) so twigs are richly clothed in foliage from base to tip, with only organic glimpses of slender dark wood peeking through!

### 2. Peak-*Kōyō* Leaf Density & Screen Presence (D25 = B) — `src/config/pondConfig.ts`, `src/foliage/OverhangingBranches.ts`
- **Leaf count (`leafCountTarget`): `136` → `~210`** (`~186` across the 5 sweeping boughs + `~24` across the 2 corner bokeh sprigs — still **1 single `InstancedMesh` draw call**, `0` added draw calls!):
  - Upper-left maple cascade (Boughs 0 & 1): `~92` leaves total (`46 + 46`, `7` twigs each) — thick, lush peak-*kōyō* crimson/coral/amber canopy cascading across the upper-left corner!
  - Mid-lower golden ginkgo bouquet (Bough 2): `~40` pleated honey-gold fans (`6` twigs, dense overlapping whorls) — a full, lush golden bouquet!
  - Lower-left scarlet/coral maple (Bough 3): `~36` leaves (`6` twigs) — rich overlapping maple spray!
  - Bottom-left golden ginkgo (Bough 4): `~24` leaves (`5` twigs) — full golden framing!
  - Foreground corner bokeh sprigs (Boughs 5 & 6): `~11` top-left maple + `~11` bottom-left ginkgo/maple (still strictly corner-clamped so they frame only the near-left corners with creamy bokeh!).
- **Larger, fuller leaf scale (matching `option2-reference.jpg`'s enlarged crops!):**
  - **Momiji:** `momijiScaleMin/Max`: `0.58–0.78` → **`0.78–1.06`** (~`1.35×` larger, matching `Reference, upper left` & `lower left (enlarged)`!).
  - **Ginkgo:** `ginkgoScaleMin/Max`: `0.38–0.50` → **`0.46–0.60`** (still distinctly finer/smaller than maple, yet plump enough to build a thick golden fan bouquet!).
  - **Landscape:** `landscapeLeafScale`: `1.25` → **`1.48`** so landscape stops looking like sparse dots on twigs and reads just as thick and peak-*kōyō* as portrait!
  - Check `maxReachWorldAtY` & `boughReach` so storm reach stays within the approved **`≤ 50 %` portrait / `≤ 24 %` landscape** bounds (the larger leaves still frame the open central koi pond generously!).

### 3. Warmer Peak-*Kōyō* Sunlit Tapestry (No Black Holes Inside Thick Foliage) — `src/config/pondConfig.ts`, `src/foliage/OverhangingBranches.ts`, `src/foliage/PondFoliage.ts`
- **Keep the dense interior glowing warm crimson instead of pitch-black:**
  - Lower `canopyShadeMax` from `0.72` → **`0.52`** (now that 210 larger leaves overlap heavily, `0.72` would crush interior leaves to black; `0.52` keeps the shadowed core a rich, velvety deep autumn crimson-burgundy just like `option2-reference.jpg`!).
- **Warmer Kyoto *kōyō* maple mix on the sweeping boughs:**
  - Increase luminous **coral-rose** (variant 0: `~40 %`) and **golden-peach / warm amber-orange** (variant 2: `~28 %`) alongside **crimson** (variant 1: `~18 %`) and **warm wine-burgundy backing** (variant 3: `~14 %`, slightly warmed so shaded leaves glow burgundy rather than black).
  - Keep night koi-show balance intact (`uCanopySun = 0` at night, koi still brightest!).

---

### Verification & Director Review Checklist for Phase 4G
1. **Build:** `npm run typecheck && npm run build` passes cleanly (record precache KiB and bundle size).
2. **Side-by-side contact sheets (`docs/review/phase4g-portrait.jpg` & `docs/review/phase4g-landscape.jpg`):**
   - Each starts with `option2-reference.jpg` side-by-side against `12:45 Clear`, followed by the enlarged upper-left & lower-left comparison strip, plus Overcast, Storm, Sunset (portrait) / Windy, Storm (landscape), and 22:00 Night.
   - Verify **lush, thick peak-*kōyō* foliage** in **both portrait AND landscape**: main boughs richly clothed in overlapping glowing rose-coral/amber/crimson maple & thick golden ginkgo whorls (no sparse bare twigs or black interior holes), while preserving the open mid-left boulder window and generous open center water for feeding koi!
3. **Regression checks:**
   - Zero random sharp-vs-blurry mixing inside any spray; silky softness (`2.0–2.7 px` sweeping / `5.8–6.3 px` corner sprigs) intact.
   - Leaf hand-over mean diff `< 1.0 / 255`, `0` blinks, every leaf lands sharp; storm reach `≤ 50 %` portrait / `≤ 24 %` landscape.
   - Draw calls remain `≤ 115` (`0` added), night koi-show balance intact (koi brightest), `0` leaked resources on rotation/dispose, `0` console errors.
4. **Docs & Director Channel:** Update `docs/PROGRESS.md`, `docs/DIRECTOR_CHANNEL.md` (report + `phase4g-*.jpg` + D26 approval for phone test & PR), mark Phase 4G implemented in `docs/OPTION2_ROADMAP.md`, and set `**Waiting on:** Gemini`.
