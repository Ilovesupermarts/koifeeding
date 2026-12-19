# Development Progress Log

Shared changelog for **all co-developers** (Claude Code, Gemini, and humans).
Newest entries go **at the top** of the log. Every feature, fix, or refactor must add an entry here in the same commit as the code change.

## How to log an entry

```md
### YYYY-MM-DD — <short title>  (<agent: Claude Code | Gemini | Human>, branch `<branch>`)
- **What:** user-visible / behavioral change.
- **Files:** key files touched.
- **Contracts:** any change to the invariants in CLAUDE.md / GEMINI.md / docs/ARCHITECTURE.md (or "none").
- **Verification:** `npm run typecheck` / `npm run build` result, devices tested.
- **Follow-ups:** open issues or ideas left for the next session.
```

---

## Current State (snapshot — keep this section updated)

- **Last verified build:** 2026-12-19, `npm run build` ✅ (typecheck + Vite bundle + PWA `generateSW`, 14 precache entries ≈ 593 KiB).
- **Deployment:** GitHub Pages via `.github/workflows/deploy-pages.yml`.
- **Koi:** 10 pre-allocated (6–10 visible), 11 varieties in `KoiVariety` (`kohaku`, `showa`, `sanke`, `tancho`, `shiroUtsuri`, `shiroBekko`, `yamabuki`, `platinum`, `asagi`, `goshiki`, `kiUtsuri`).
- **Pond bed:** `y = -POND_CONFIG.bedDepth` (`-2.65`).
- **Known gaps / ideas:** none recorded yet — add them here.

---

## Log

### 2026-12-19 — Co-development docs set up  (Claude Code, branch `claude/blissful-wright-8ln50c`)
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
