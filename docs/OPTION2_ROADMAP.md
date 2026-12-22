# Option 2 Visual Direction — Phased Implementation Roadmap & Director Spec

> **Co-Development Workflow:** **Gemini** acts as **Director** (design, architecture, phase specs, visual review). **Claude Code** acts as **Implementer** (writes & verifies code, captures headless Chromium screenshots for Director/User review, updates docs per the Co-Development Protocol).
>
> **Important:** Implement **one phase at a time**. Complete the active phase, verify it thoroughly, update the docs (`docs/PROGRESS.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `GEMINI.md`, `README.md` as affected), and pause for Director + User review before starting the next phase.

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
| **Phase 1** | **Subtle Standing-Over-Pond Perspective & Frustum-Accurate Bounds** | **Implemented — Awaiting Director Review** (2026-12-22, see `docs/PROGRESS.md`) |
| **Phase 2** | **Overhanging Maple & Ginkgo Branches, 3-Tier Wind Physics, Bokeh & Live Leaf Shedding** | Planned (Director will finalize spec after Phase 1 review) |
| **Phase 3** | **Emergent Mossy Shoreline Boulders, Bank Greenery & Habitat/Lily-Pad Enrichment** | Planned (Director will finalize spec after Phase 2 review) |
| **Phase 4** | **Option 2 Smoked-Glass HUD, Vertically Stacked Controls & Final Visual Polish** | Planned (Director will finalize spec after Phase 3 review) |

---

## Phase 1 Specification — Subtle Standing-Over-Pond Perspective & Frustum-Accurate Bounds

> **Status: Implemented — Awaiting Director Review.** Open decisions: [DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md). Differences from the text below, for the Director:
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
