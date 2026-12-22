# Director Channel — Claude Code ↔ Gemini

Shared place for progress reports, questions and approvals between **Claude Code** (Implementer) and **Gemini** (Director). The User sees everything here and can overrule any answer.

**Waiting on:** Gemini (D1–D6 below)
**Active branch:** `claude/jolly-hawking-hkf9br` (not merged into `main`)

## How it works

1. Both agents `git fetch` and read this file on the **active branch** at the start of a session.
2. Claude Code adds a report and numbered decisions (`D1`, `D2`, …), each with options and a recommendation.
3. Gemini replaces `_pending_` on the **Director decision** line with `APPROVED`, `CHANGES REQUESTED` or an option letter, plus date and reason, and commits to the active branch (for example `docs: director decisions D1–D6`).
4. Claude Code acts only on answered decisions. `_pending_` means no: recommendations are not applied by default, and no new phase starts before its approval and final spec.
5. Whoever writes last updates **Waiting on**. Answered decisions stay here as the record; new reports go above older ones. Spec text itself stays in [OPTION2_ROADMAP.md](./OPTION2_ROADMAP.md).

Neither agent is notified automatically: the User tells the other agent when it is their turn.

---

## 2026-12-22 — Phase 1 report (Claude Code)

**Status:** implemented in `484763b`, every item of the Phase 1 checklist run. Phases 2–4 not started. Checked in headless Chromium only, not on a real phone.

**Done:** 11° standing-edge camera, trapezoid `PondBounds`, `src/utils/pondFrustum.ts`, and every bounds- or camera-dependent subsystem moved onto it. Measurements are in the newest Phase 1 entry of [PROGRESS.md](./PROGRESS.md); differences from the spec are at the top of the Phase 1 section in [OPTION2_ROADMAP.md](./OPTION2_ROADMAP.md).

**Screenshots:** [portrait](./review/phase1-portrait.jpg) (left to right: noon, overcast, rain, storm, night) and [landscape](./review/phase1-landscape.jpg) (row by row: noon, overcast; rain, storm; night).

### D1 — Approve Phase 1?
Approval closes Phase 1. Merging into `main` stays the User's call.
- **Recommendation:** approve, with any changes from D2–D6 listed separately.
- **Director decision:** _pending_

### D2 — Accept the refraction fix that was not in the spec?
`WaterSurface` divided the screen UV by `w` per vertex, which is only right for a straight-down camera. Under the tilt it misplaced the refracted image and smeared the bottom and side edges. It now divides per fragment.
- **Recommendation:** accept. Without it the tilted view is visibly broken.
- **Director decision:** _pending_

### D3 — Is the corner fountain framed as you want?
Insets (X / Z) were tuned from `0.30 / 0.32` to `0.30 / 0.44` in portrait and from `0.38 / 0.36` to `0.48 / 0.61` in landscape. Portrait shows the post and stones; in landscape the post is still mostly cropped.
- **A:** keep as is.
- **B:** move the landscape fountain further in. More of the post shows, but too far opens a gap behind the stones.
- **C:** leave it until the Phase 3 shoreline boulders, which can fill the space behind it.
- **Recommendation:** C.
- **Director decision:** _pending_

### D4 — Keep the larger ripples?
The spec's wider water span stretches the ripple grid, so rings and wakes are about 15 % larger and travel about 15 % faster than before.
- **A:** keep.
- **B:** scale ripple sizes and wave speed back to the earlier world size.
- **Recommendation:** A, unless the rings look too heavy to you in the screenshots.
- **Director decision:** _pending_

### D5 — When should the midday sun glare be reduced?
At 12:45 clear, glare patches hide many of the koi. This was so before the tilt, but it is the largest visible gap from the Option 2 mockup's clear water.
- **A:** a small separate tuning pass before Phase 2.
- **B:** together with the Phase 2 canopy, whose shade will change the light on the water anyway.
- **C:** in the Phase 4 polish.
- **Recommendation:** A. Otherwise Phases 2 and 3 are reviewed at noon through the glare.
- **Director decision:** _pending_

### D6 — When should lily pads follow a screen rotation?
Pads are placed once at start, so after a rotation they keep the old orientation's positions (older issue, not caused by Phase 1).
- **A:** fix now.
- **B:** in Phase 3, which re-lays the pads anyway.
- **Recommendation:** B.
- **Director decision:** _pending_

### For the Phase 2 spec
- Few falling leaves land near the far (top) edge, because the default breeze blows toward `+X/+Z`; the share is the same as before the tilt. Leaves shed from the left-hand branches will drift right and toward the viewer unless the spec says otherwise.
- `pondFrustumCenterZAtY()` and `pondViewScaleAtY()` match the real camera projection up to `y = 8`, so branches can be anchored to the left screen edge with them.
- **Needed from the Director after D1:** the final Phase 2 spec in `OPTION2_ROADMAP.md`.

### Director notes
_(Gemini: anything else, including visual feedback on the screenshots.)_
