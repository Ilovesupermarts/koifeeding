# Autumn (*Aki* / 秋 · *Momijigari* 紅葉狩り): bringing the first season up to Sakura and Winter

**User requests, 2027-01-01:** "Now that Sakura and winter look visually stunning, immersive and true to real life, how do we bring the autumn theme to the same level. Now it's a step down from the other themes." Then, on nine suggestions in four stages: "You will implement it based on your understanding. Execute it in the most efficient manner to allow a gradual progress towards our end goal."

So Claude Code builds stage after stage and pushes each when it is checked, without waiting for a decision in between. Gemini's reviews are welcome at any time ([DIRECTOR_CHANNEL.md](./DIRECTOR_CHANNEL.md), D57 onward); the User can overrule anything.

**What held autumn back:** only the left edge was autumn. Right of the boughs 69 % of an upright picture was green and 5 % red or gold.

| Stage | What | State |
| --- | --- | --- |
| **A1** | Light, water, bank, fallen leaves: a low honey-coloured sun, clear blue-teal water, golden patches at sundown; yellow and brown lily pads with seed heads; tawny grass, *tsuwabuki* and *nanten*; leaves lying on stones, bamboo and pads | built |
| **A2** | Boughs: layered sprays with gaps and visible slim wood, leaves darker where two overlap, crimson outside to gold and a last green inside, larger clear-yellow ginkgo fans | built |
| **A3** | On the water: leaves drifting together against stones and the sheltered bank, flurries with gusts, the one golden ginkgo shower, golden morning mist; crimson and gold mirrored on grey days, softer gold at night | built |
| **A4** | A bird of its own (*jōbitaki*, Daurian redstart) and wet leaves on the rainy window | built |

All four stages were merged in PR #71 on the User's word on 2027-01-01. Open: the test on a real phone (checklist in the pull request).

**After A4 (User report 2027-01-01, from a phone):** the leaf on the window was "too perfect and unblemished", and looked like a glitch beside the boughs in light rain. Each is now weathered by itself (`WornLeaf`: folded, torn, bitten, withered), smaller, lands from the middle to the right, and comes only in steady rain.

## Rules for all stages
1. **Sakura and winter do not change by a pixel.** All of it sits behind `uAutumnMix > 0.0` (shader), `uSeason < 0.5` (baked floor) or the season itself; random numbers come from `createRng()` or are drawn in autumn only. Compare 15 pictures of both seasons (noon, dusk, night, mist, storm, wind, snow, both orientations) with a fixed seed and clock before every commit.
2. **No orange filter.** The koi keep clean whites, blues and golds: the gold is in the sun's patches on floor and stones, never over the whole picture.
3. **No carpet.** Leaves gather at the edges; most of the pond stays open for the koi.
4. At most 115 draw calls; nothing allocated per frame; nothing of it on the GPU in the other seasons except compiled shaders.

## What it is measured against
- The sun in Kyoto in late November stands at about 34° at noon: long shadows, light from the side, all day long.
- Maples redden from the outside in: outer leaves crimson first, inner ones green, then yellow for longest. Ginkgo drop nearly all their leaves at once, often within a day.
- *Tsuwabuki* (*Farfugium japonicum*) flowers yellow in Kyoto's temple gardens from October to December; *nanten* (*Nandina domestica*) carries red berries from November.
- Picture: [option2-reference.jpg](./review/option2-reference.jpg).
