# Plan — phase 50: vegetation rendering

**Status: APPROVED 2026-12-06 by the owner ("Continue with phase 50"): §6 q1–q5 stand at their defaults; V1 is
confirmed at 50.1's owner stop before 50.2 builds it, V2 only on the owner's word.** Written from a read-only survey of
main 7f4c8625 (49g merged); re-read against main d0cd9c0e (49h and 53.0 merged) at approval: §2f lists what changed. Nothing
here is built. Roadmap item 9: "LODs; impostors only if 47p's bricks do not carry the middle distance (decided from
pictures of the demo scene)."

## 1. Where this comes from

The survey, with file:line evidence, the open rows and the measurements it asks for:
`~/.cache/thirdlight-plans-50-53/survey-50-vegetation.md`. **Read it before building anything.** Sources it read: the
design page §2 and §3 (ground cover, large plants, the prop overlay), the owner register (2026-11-12 vegetation,
11-26 props and rings, 11-27 dressing), plans 40, 47b and 47p, the performance list, the audit, and the games' gap
files.

This phase is how plants are **drawn**. Where they are placed (dressing rules) is done; where each representation
hands over to the next and how it fades is phase 52 (§2c).

## 2. What the survey found

### 2a. The drawing machinery exists and a species cannot reach it

Large plants already draw through the stored-copies path, which has per-copy LOD with hysteresis and a 0.25 s
cross-fade, near shadows, blob shadows and octahedral impostors (`three-adapter/src/impostor.ts`). A dressing species
has no field that sets any of them (`project-model/src/dressing.ts:276-288`): shadow, cover distance, bend, sink and
impostor size are fixed. A species' model with one level, or none, is not flagged anywhere (D843).

### 2b. The demo scene cannot decide yet

The roadmap decides impostors "from pictures of the demo scene". The demo has no vegetation placed
(`thirdlight-demo/status.md`). So the deciding pictures are taken on a neutral bench forest made by a generator from
the Basic Kit's woodland models, and repeated on the demo when its forest exists.

### 2c. The middle distance is blocked by the cut, not by LODs

Plants and stamped props stop drawing at the level-0 ring (`stamped-draw-cut.ts:43`) and the coarser levels draw their
prop cells (`voxel/src/derived-shader.ts:75`), so any model or impostor drawn farther draws over its own cells. That
hand-over, its fade and the "both or neither" band at the ring's edge belong to phase 52 (its 52.1–52.3). Phase 50
builds only what does not depend on them, and its decision pictures say whether 52 must carry models past the ring at
all.

### 2d. Defects in how plants draw

- **D844** (reported): the first draw of ground cover is a 949 ms frame, with two more over 100 ms at 150 m/s.
- **D847** (reported): blades seen from behind are dark and blue.
- **Thin crowns in the far field** (inferred, not seen): the mip rule may drop a crown that covers under half its
  coarse cell (`voxel-mips.ts:762`); the last read of L28 was "a small pale cluster with green points".
- Plants and cover cast no key-light shadow (verified; cover's is off by the owner's word of 2026-11-27).
- There is no hierarchical tree wind (verified); foliage wind reaches by `windDistance`.

### 2e. Already owned elsewhere

E97 (the 16,384-place pool a species) is 49h.5; E96 and E99 (a species' `piece` and `area`) are 49h.9; E100 goes with
49h.4. Edit-time costs of plants (D857, D860, D858) are phase 53's (53.7).

### 2f. What 49h and 53.0 changed (re-read at approval, main d0cd9c0e; read §4 with it)

- Species fields: a species now has `piece` (H2) and `area` (H3), added within dressing format 1 as add-only fields
  (`project-model/src/dressing.ts`, `SPECIES_FIELDS` at :123); V1's fields go the same way.
- E97 is built (49h.5): the cover's point atlas starts at one block and grows or shrinks by copy; a set past the
  device's limit is refused with `copy_pool_limit` in Problems. The 16,384-place pool is gone. E96 and E99 are built
  (49h.9: H2, H3; a missing `piece` is refused at `setDressing`, a missing model still is not: D843 stands). E100 was
  closed by 49h as needing no engine change.
- D844's 949 ms is from before 49h.5's growing atlas; no travel run with cover exists since (53.0's was plain), so
  50.6 records a fresh before.
- The cover program's textures were counted by 49h.3: 11 of 16, held by a test (50.0 does not count them again). The
  far shade's 16 textures are full since 49h.8's glow: nothing in 50 adds a texture to it (storage buffers instead).
- A stamp's far colour now comes from the mapped material, the extracted texture, then the file's image (49h.6,
  `project-model/src/prop-stamp-build.ts` `materialMeanAlbedo`), still a mean over every texel whatever its alpha:
  50.5's opaque-texel colour builds on that function.
- 53.0's before table (plan-53 §9) is the baseline; 50.0's before adds only what is plants' own. Pictures: the
  baseline is 49h-b's pack `~/.cache/thirdlight-pictures/gate-phase-20261206-143200/`.
- Not covered by V1: `stampNoCollide` (H4) is a scene object's model field, and rule-grown large plants are not scene
  objects, so a species cannot stop its stamped cells colliding. A species field for it would be a format entry: asked
  at 50.1's stop, not built otherwise.
- KTX2-only voxel textures and kit tint and glow do not touch plants (model and impostor textures are not voxel sets).

## 3. Format entries (only those the owner approves, §6)

| # | Entry | What changes |
|---|---|---|
| V1 | A dressing species' optional drawing fields | `castShadow`, `shadowDistance`, `blobShadow`, `bendAway`, `sink`, `coverDistance`, `impostorSize`; each absent means today's fixed value. Add-only, validated and canonicalized field by field, handled as 49h's H2 and H3 were. |
| V2 | The mip rule's hold share for cover cells (only if 50.6's pictures ask for it) | A versioned step of the far cache: a coarse cell holds a `far` body at a lower share of covered cells than half. Rebuilds far caches. |

Nothing else in §4 needs one.

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs.

| Item | Builds | Proven by |
|---|---|---|
| 50.0 | **Opening.** three.js check (assess only); `df`; the slow list run once; this plan re-read against 49h as merged (species fields, the cover pool, texture units of the cover program); a **neutral bench forest** generator (a 1 km² wood of the Basic Kit's woodland models by a dressing, seed and density as arguments, in `tools/voxel-bench`); the before: plants, copies and triangles in view by level, copy-row bytes, the `near` pass share at low at the cap. | the generator's unit test (counts by seed); the before in §9 |
| 50.1 | **The decision pictures.** One forest at the ring's edge, 100 m, 300 m and 1 km, at low and medium, three ways: cells only (today), the models' last level kept to the mesh rings' end, impostors. An owner page with the three side by side and their recorded costs. **Owner stop**: q1 and q2 are answered from it. | the pictures opened and read; the page |
| 50.2 | **Drawing fields on a species** (V1). Stored, validated, canonicalized; passed to the cover's draw and the stored-copies path as the scatter rule passes them; the Dressing card edits them. | project-model round trip; HTTP command tests; counts at the cover's draw and the copies' rows (a species with `castShadow` makes shadow rows, one without makes none); picture L27 |
| 50.3 | **A species' model checked.** A Problems row for a species whose model is missing, has one level, or whose last level is over a triangle count the card shows (closes D843); the Dressing card lists triangles a level. | workspace unit test with real model files; screens E9 and E11 |
| 50.4 | **Impostors for plants** (only if q2 says yes). The impostor atlas as a budget-table entry, its bake spread over frames by the arbiter so none lands on a drawn frame, a look check against the model at its hand-over size. | unit: bake jobs a frame within the arbiter's share (counts); copy-row counts by level; pictures of a tree as model and as impostor at the same size |
| 50.5 | **A forest's far look in cells.** A made crown (a thin sphere of cover cells) through the mips: what share survives each level; a stamp's far colour from its opaque texels, not its cards' transparent ones. V2 only if the crown test shows crowns lost. | voxel unit test on the made crown (cells held a level, counts); the stamp's colour equal to the opaque mean; picture L28 against 49g's |
| 50.6 | **Cover's first draw and back faces** (D844, D847). The cover programs built ahead through the arbiter instead of on the first drawn frame; the blade's back-face shading. | unit: programs built before the first cover draw (counts, no time); a travel run's longest frame recorded; pictures L25, L26 and E9 |
| 50.7 | **Wind by level.** A plant's far levels take the wind's sway only as far as `windDistance` reaches, so a far forest costs no vertex work. | unit at the foliage reach (a level past the reach builds no wind term: WGSL built, no GPU) |
| 50 close | Review by a fresh agent, fixes, the phase run, the read against 49h's pack, the acceptance page; merged on the owner's word. | as every close |

Not in 50: plants past the detail ring and the soft cut (52.2, 52.3); hierarchical tree wind (q5); shadows from
ground cover (the owner's word of 2026-11-27 stands).

## 5. How this phase is run

As 49g and 49h (`docs/briefs/voxel-agent-brief.md`, a "50" section): one foreground agent an item with a written
brief naming the survey's blocks it builds on, one check an item, the lead reads each diff and opens each picture,
§3–§6 never edited by an agent. Foundations named first (design page §6): the culled table and its copy rows, the
budget table and frame arbiter, the dressing asset, the far cache. Pictures: the baseline is 49h's pack; new ids for
the bench forest at four distances.

**Estimate** (agent time, unmeasured): 30–45 h. 50.0 4–6, 50.1 3–5, 50.2 5–7, 50.3 3–4, 50.4 5–8 (if built), 50.5
4–8, 50.6 4–6, 50.7 2–3, close 3–4.

## 6. Questions for the owner (each with the default that stands if unanswered)

1. **Where 50 ends and 52 begins.** Default: as §2c. 50 makes levels, shadows and impostors selectable, budgeted and
   pictured; carrying models past the detail ring and fading the cut are 52's.
2. **Impostors** (after 50.1's pictures). Default: **no** as a default look; they stay an opt-in species field
   (`impostorSize`), and 50.4 is built only if the pictures show cells failing between 100 m and 300 m.
3. **Shadows from large plants.** Default: a species switch (`castShadow`), **off**, near the camera only
   (`shadowDistance`). Ground cover stays without shadows.
4. **Which scene decides.** Default: the neutral bench forest now; the same pictures again on the demo when its
   forest exists, reported as a change against these.
5. **Hierarchical tree wind** (trunk, branch and leaf moving apart). Default: **not in 50**; noted on the roadmap.

## 7. Decision log

- 2026-12-05: plan proposed from the survey; no owner decision yet.
- 2026-12-06 (owner): "Continue with phase 50" after the lead's report of q1–q5 and the stale lines: plan APPROVED,
  every §6 default stands. Read by the lead: V1 is confirmed by the owner at 50.1's stop (it holds q1 and q2), before
  50.2; V2 only on the owner's word; §2f added for what 49h changed (§3–§6 untouched). Branch `phase-50` from main
  d0cd9c0e; D-rows from D1150 (block D1150–D1199).
- 2026-12-06 (50.0, default chosen, owner to confirm): the bench forest is the Basic Kit's Woodland tree alone (its
  conditions, seed 1, the kit's 0.012 a m²; bushes and its grass left out) on a km² of the valley north of the town
  (x −500…500 m, z −1350…−350 m, the floor rising 10 → 120 m), its ground painted by surface-following box strokes from
  `queryVoxels` heights (split to the edit's undo budget) and taken out by the undo, not painted back (the ground under
  it is of several materials); the tree's far colours left to its first stamp, as for any model; a fifth camera,
  `forest-inside` (30 m in), added to the four so the before has models in view; the copy rows' read-back counts
  copies and triangles by level (a diagnostics field, no measure beside it).

- 2026-12-06 (50.1, default chosen, owner to confirm): the three ways are one page-query switch, `?plantsFar=models|impostors`
  (three-adapter `voxel-plants-draw.ts`, passed on to Play by the editor like `?voxelLight=`): plants past the detail
  reach and within the mesh rings' end (the world's load ring at the level drawn, 192 m at low and medium) are drawn by
  a twin of their species' rule whose every copy takes the model's last level, or its impostor (`instanceSetPlan`'s
  `farthestLevel`, a rule id ending `|farthest`; the twin's `impostorSize` only switches the impostor on), and the
  page's plant tiles are read to that reach; the coarse levels' prop cells are left drawn under them (hiding them is a
  derive and far-cache change, 52's). Plants are a GPU pass category of their own, `plants`, in the render row with no
  share of its own (hidden by hiding the world's plant sources in the stored copies). light-shots `--ways` takes several
  quality levels and queries over one placing of the bench data. One round each (a 70-minute run); GPU near, far and
  plants with 3 repeats. Pictures L57–L61 (run `forest`), the list's bound 85 → 90.
- 2026-12-07 (owner, on decision-50.1): "Defaults are fine. Continue until the phase is complete." q1 as §2c (52 carries
  models past the ring); q2 impostors opt-in (`impostorSize`), not the default look; V1 APPROVED (50.2 builds it, add-only
  in dressing format 1); a species collision switch not in 50 (noted for after). Read by the lead (default chosen, owner
  to confirm): q2's condition is met (50.1's L58/L59: cells are specks at 100–300 m), so 50.4 is built, and D1150 (white
  impostors) is fixed inside it; V2 only if 50.5's crown test shows crowns lost, and then as an owner stop. The phase
  runs to its close, then merged and deployed (the owner's "until the phase is complete").

- 2026-12-07 (50.2, default chosen, owner to confirm): V1's fields by class, as the paths read them: `sink` and `bendAway`
  both; `coverDistance` cover; `castShadow`, `shadowDistance`, `blobShadow`, `impostorSize` large. A field of the other
  class is **refused** at `setDressing` (`field_unexpected`, saying why), as format 1 refuses a cover spacing past 8 m
  and the scatter rule refuses `coverDistance` off cover (H2 and H3 have no class-specific field); the card drops them
  on a class change. Order after `conditions` (`sink` after `align`, the rule's). A large `sink` is placed, not drawn:
  the plant's stored foot is lowered (its tiles made again, its cells stamped there); the other drawing fields leave
  the large-plant signature, so changing them makes no tile again. `castShadow` without `shadowDistance` keeps the
  scatter rule's meaning (every drawn plant, cached map); the card writes `FOLIAGE_NEAR_METRES` (40 m) when it turns
  shadows on. A large species' rule no longer carries `cover: true`; `?plantsFar=models`' twin drops the species'
  `impostorSize`.

- 2026-12-07 (50.3, default chosen, owner to confirm): the advised last-level count is by class, defined once in
  project-model (`DRESSING_LAST_LEVEL_TRIANGLES_ADVISED`, `dressing.ts`): **cover 12** (47b's soft target for ground cover
  at low, 1.2 M triangles at 100k clumps in view; no table in code holds a triangle budget) and **large 300** (about 480
  trees at their last level seen from inside the bench forest, 140k triangles). Advice only: a Problems row
  (`dressing_model_triangles`) and the card's line, never a refusal. A one-level model gets the one-level row only (it
  names its triangles). Levels are grouped as the renderer groups them (sibling `_LOD<n>` nodes under any parent; a
  lone `_LOD0` is no group; meshes outside every group count at every level); switch distances on the card are for a
  copy at scale 1 before the project's bias, from the first group's level-0 sphere (the copy rows' rule);
  `lodDistanceForSize` moved to project-model so the card and the renderer share it.

- 2026-12-07 (50.4, default chosen, owner to confirm): the `impostors` memory entry is **48 MiB at low, 80 at medium,
  120 at high** (four, seven and eleven atlases of 10.7 MiB; summed in each tier's GPU total, low still under its
  2,560 MiB target); past it a model is not baked, its plants keep its last level, and an `impostor_budget` problem
  says so (no count of species). The bake's slice `impostorBake` is **2 ms of views a frame, at least one** (category
  props, the page), one model at a time; a bake waits until no texture of the materials it wears is on its way (the
  material library's `texturesArriving`, map slots and graph compiles alike). The look check is a new screen, **E30**
  (the yard's stand, the Basic Kit's tree from 35 m as model and as impostor, the switch at 0.85 of the distance; the
  list's bound 90 → 91).

- 2026-12-07 (50.5, default chosen, owner to confirm): a stamp's far colour is the mean over the texels its material
  draws: a cut-out material's at or over its cutoff (alpha × the factor's), a blended one's weighed by alpha, an opaque
  one's all; a mapped project material's `alphaMode`, `opacity` and `alphaCutoff` where it sets them, else the file's
  (the page builds the project material over the file's); a texture drawn nowhere is read whole. Stamps already made
  keep their colours. V2 not built: the crown test shows crowns lost, so it goes to the owner (§9 "50.5"); no run-time
  route keeps them (§9).

- 2026-12-07 (50.6, default chosen, owner to confirm): cover's programs are built ahead by the **existing program
  warmer** (a precompile, which holds the present while it runs), not by a slice of the arbiter's table: the draws are
  made before they are drawn, which is what the warmer is for, and no voxel draw has an arbiter-paced program build.
  The cover path is handed the page's scene (its culled-instance table takes a species before anything is drawn, so
  the other path's rings are never made on WebGPU); the table takes a species with its first sets, sized by the sets
  of that frame; later growth of the atlas still takes it again (not reserved from the sets held: that would hold
  pool places the view may never reach). Back faces: every foliage material keeps the model's normal on both faces
  (three's flip turned back), the 3D starter's meadow included. The travel run is 53.0's export route with
  `--cover` (an export each, A B A B from the same hour); a build mark carries `ahead` when a precompile made it.

- 2026-12-07 (50.7, default chosen, owner to confirm): a level builds no wind term when every vertex of it is drawn past
  each foliage material it wears: its switch × the set's smallest drawn copy × (1 − the project's hysteresis) × the LOD
  bias, at a camera zoom of 1, less the model's reach at the largest copy (and the widest block where blocks pick);
  the draw carries a marker attribute that keys its program (as the copy rows' marker does), set before the warmer's
  precompile and again only when its materials, the LOD tuning, the world scale or its copies change. A zoom under 1
  is not followed (a still level may then draw nearer than the reach). Cover's levels are marked the same way.

- 2026-12-07 (50 forest, default chosen, owner to confirm): the bench forest's run with impostors uses `impostorSize`
  0.12 (the switch at 75 m at scale 1, 60–93 m over the species' scales, its sphere about 86 px across at 720p), not the dressing
  page's "a few dozen pixels" (about 0.05, 180 m), which lies past every reach drawn today; a way's dressing change is
  `--ways name@tier+impostorSize=S`, one dressing step taken out with the forest.

- 2026-12-07 **Review (phase 50 close)**, by a fresh agent that did not build the phase (ccd12d00..994f528f), against
  the charter and AGENTS.md; fixed by the close-fix agent (§9 "Close fixes"):
  - MUST 1, D1152 (drawn work, not the count): the impostor's material moved its vertices with no declared reach, so
    a set with an impostor level had an unbounded reach and no copy of it was culled by the view or the pyramid, at
    any level. Fixed: the quad declares (√2 − 1) radii at the set's largest copy (the shared `declareVertexReach`,
    which now takes the largest copy scale); D1152 fixed.
  - MUST 2: the `impostors` budget was a lifetime cap (atlases never freed, a refusal never retried). Fixed: an atlas
    no set draws and no species asks for is let go; a refused model is tried again once one more atlas fits (told
    once); one asked for while a swapped model's atlas is still drawn waits for that room instead of being refused.
  - SHOULD 1 and 5: a level marked still did not allow for the cross-fade. Fixed: its nearest is less the way a
    150 m/s camera closes in over one low-tier frame and the 0.25 s fade (42.5 m, `LEVEL_FADE_APPROACH_M`, defined
    once in `wind-reach.ts`; default chosen, owner to confirm); the test drives the shared `lodLevelOf` and the pick
    with its fade below the nearest. A cut or teleport faster than 150 m/s may still see a still level fade nearer.
  - SHOULD 2: no `dressing_model_one_level` row for a single level within its class's advised count (a grass card).
  - SHOULD 3: the stamp's alpha now reads the engine's rule from one place (project-model `material-alpha.ts`): a
    cut-out names its cutoff or takes 0.5, never the file's; a cutoff alone changes nothing (50.5's line above that
    took the file's cutoff, and a lone `alphaCutoff`, is superseded). Left as it was: an `unlit` project material
    with no mode draws opaque while the stamp takes the file's mode (the stamp does not read the shader).
  - SHOULD 4: a D-number in a test's description removed; the phase's diff has no other ids, dates or § in source.
  - NOTES: no new caps (advised triangles are advice, `impostorBake` a real slice, the budget a tier entry), no copies,
    no file past 2,000 lines, ratchet shrank; texture wait, cover first draw, V1 fields, empty textures sound;
    `?plantsFar=` inert by default; the wind mark rescans a set's copies each frame a script moves copies.
  - For the owner's eyes: E30's hand-over at `impostorSize` 0.12 and the bake's look; wind near `windDistance` at
    speed (unverified); large plants lost cover's `cover: true` flag (forests may look different); D847's back faces
    and D844 by hand; D1151 crowns (V2 not built) and L28's far colour; every §7 "owner to confirm" default.

## 8. Progress

| Item | Status |
|---|---|
| 50.0 | done: slow list green (29 files, 321 tests, 381 s); bench forest generator (bench-forest.ts, `run.mjs bench-forest`, light-shots `forest-*`: 6,993 trees on a km², undo leaves the files as they were); before at low in §9 (models only inside the 45 m reach, all LOD0; near 3.42 ms at 100 m, 0.97 ms inside; plants have no pass hide) |
| 50.1 | owner stop: decision-50.1 (docs/briefs/decision-50.1.md, review page). `?plantsFar=` comparison switch (models, impostors), `plants` GPU pass, light-shots `--ways`, L57–L61; one placing, 3 ways × low/medium, 30 pictures read; cells carry the edge only, specks from 100 m; (b) hidden in its cells past 90 m; impostors draw white (D1150); check green |
| 50.2 | done: V1 built (sink, bendAway both; coverDistance cover; castShadow, shadowDistance, blobShadow, impostorSize large; other class refused); to the cover's draw and the copies through the species' rule; Dressing card rows; round trip, HTTP, row-count tests; L27 as 49h-b's; check GREEN after a fix |
| 50.3 | done: Problems rows a species (`dressing_model_missing`, `_one_level`, `_triangles`: last level over 12 cover / 300 large, advice), withdrawn when fixed; D843 fixed; one level reader (project-model `model-levels.ts`) for the check and the Dressing card's levels row (triangles a level, switch distances, the advised count); real-file and HTTP tests; E9, E11 read; check GREEN |
| 50.4 | done: D1150 fixed (the bake drew before the KTX2 maps arrived; it waits for them now); bake spread by the arbiter's `impostorBake` slice (2 ms, mips once), `impostors` memory entry 48/80/120 MiB with an `impostor_budget` fallback to the last level; counts, budget, level and Basic Kit material tests; E30 read; forest shot not taken; check GREEN |
| 50.5 | done: crown test (made shell 3 m: 61/122 cells held at 1 m, 3/38 at 2 m, 0/11 at 4 m; under half cover none) → crowns lost, D1151, V2's case in §9 for the owner (not built); stamp colour from drawn texels (cutoff, alpha), unit + HTTP tests (old: 204,91,204); L28 as 49h-b's; check GREEN |
| 50.6 | done: D844 (cover's table found from the page's scene, no ring, rows taken with their first sets and built by the warmer's precompile: 0 cover programs on drawn frames, 9 and 3 before), D847 (foliage keeps the model's normal on back faces); travel A B A B in §9 (cover only after the stop on 53.0's line); L25, L26, E9 read; check GREEN |
| 50.7 | done: today every level built the wind term (skipped per vertex by distance only); now a level drawn wholly past its foliage's `windDistance` is marked and builds none (three-adapter `wind-reach.ts`, copies and cover rows), a straddling level keeps the fade, the impostor has none; WGSL test, digests unchanged; no look change expected, motion unverified; check GREEN |
| 50 close | DONE 2026-12-07: review 2 MUST + 5 SHOULD fixed; phase run GREEN at ae72324d (4,349 s; 91/91 pictures; read 73 as before, 6 expected, E30 mirrored → D1153 fixed dd802dc2, retaken); acceptance-50 on the review page; merged and deployed on the owner's word. §9 |

## 9. Results

### 50.0

Work folder `~/.cache/thirdlight-phase50/work/50.0/` (logs, `light-shots.json`, the pictures, `progress.txt`).

**Slow list.** `tests/slow-unit-files.json` (29 files) once, two calls in 10 G scopes, 6 workers, `TL_UNIT_SET=slow`:
part 1 (the six largest: 6 files, 77 tests) green 205 s; part 2 (23 files, 244 tests) green 176 s. 321 tests, no red.

**The bench forest** (`tools/voxel-bench/bench-forest.ts`; its unit test `bench-forest.test.ts`). A dressing whose one
large species is the Basic Kit's Woodland tree (`basic-tree`, its conditions, seed and density as arguments), an
instance of the world's grass (voxel id 4020) naming it, and that instance painted over the top cells of a km² of
staging's `voxel-slice` world `far` (the valley north of the town, `BENCH_FOREST_SQUARE` in `lighting-cameras.ts`):
heights read with `queryVoxels` at 8 m (16 reads), one box dab a column centred on its top cell, dabs grouped by the
half height their slope needs (3, 6, 12, 24 cells; steeper ground left), strokes split by 128 m blocks within one
edit's undo budget by the engine's own count (`editChunks`). Placed and taken out:
- by hand: `node tools/voxel-bench/run.mjs bench-forest [--seed N] [--density D] [--out FILE]` (staging running, a
  4 G scope): places, reads the plants of its tiles back, takes it out by the undo and compares the project's files
  (JSON without its revision and command log); light-shots places it for any `forest-*` camera
  (`--forest-seed`, `--forest-density`) and takes it out first after the shots.
- at seed 1, 0.012 a m²: 30 strokes, 23.6 M cells painted, **6,993 trees**; placed in 578 s (about 19 s a stroke), far
  cache 7 s, undo 533 s; after the undo only `content.json` and `voxels/far/world.json` differ, by their revision and
  command log (the kit's files the add wrote are removed, as the bench cover does).
- the test: the dressing through the engine's own tile job on a world written to disk (same seed same plants, seed 8
  others, a quarter of the density 15–45 % of the trees); strokes from a made heights grid of the whole square (each
  accepted whole by `editChunks`, under 1 MiB, every read column painted once, a cliff's columns and an unread one
  left, the same strokes again); the heights reads cover the square within `QUERY_POINTS_MAX`; the cameras' places.

**The cameras** (`FOREST_CAMERAS`, in `LIGHT_CHECK_CAMERAS`; data 50.1's pictures reuse): on the square's middle line
(x 0) looking north, the wood's south edge (z −350 m) at `forest-ring` 45.25 m (the detail reach at low,
`stampedDrawReach`; at medium 64 m, so medium draws its first 19 m as models), `forest-100m`, `forest-300m` (50 m over
the town's middle), `forest-1km` (130 m over the valley's far side), and `forest-inside` (30 m in, 1.7 m up: models in
view). Take them with `light-shots --only forest-ring,forest-100m,forest-300m,forest-1km,forest-inside` (about 32 min:
the forest's placing and undo are 18 of them). **Three ways for 50.1:** the cameras and the forest are fixed, so
"cells only" is today's run as it is; the other two need a run-time switch on the page (the models' last level kept to
the mesh rings' end; impostors) passed by `--query`, and the before here is the "cells only" column.

**Pictures** (opened; one round, low, WebGPU, 1280 × 720, 30 Hz): ring and 100 m: the edge row as blocky cell trees
(dark olive), specks up the valley past it; 300 m: specks only, thin; 1 km: the town in front and no tree told apart
past it; inside: the kit's trees as models to the reach, blocky cell trees past it, the change at 45 m plain. Sure:
yes for what is drawn; whether specks read as a forest is 50.1's question.

**The before at low** (one round; `light-shots.json`):

| Camera | Plants held / drawn / cut | Copies in view (LOD0 / 1 / 2) | Triangles in view | Settled |
|---|---|---|---|---|
| forest-ring | 601 / 0 / 601 | 0 | 0 | 16.6 s |
| forest-100m | 601 / 0 / 601 | 0 | 0 | 6.1 s |
| forest-300m | 0 (tiles past the page's read) | 0 | 0 | 8.7 s |
| forest-1km | 0 | 0 | 0 | 5.9 s |
| forest-inside | 601 / 36 / 565 | 20 (20 / 0 / 0) | 14,360 | 13.4 s |

- Every tree drawn as a model is at LOD0 (the reach, 45 m, ends before the tree's first switch); levels 1 and 2 are
  never drawn today. The copy rows' table is 640–704 B (selection data and counters; the copies' places are the
  pools', no memory entry of their own); 2 sets, 36 copies, 12 rows, 6 lists inside.
- GPU at low (light-shots `--gpu`, 5 repeats each): `forest-100m` frame 10.26 ms, near 3.42 ms (33 %, spread 0.18),
  far 2.59, shadows 1.08, post 1.31; `forest-inside` frame 7.21 ms, near 0.97 ms (13.5 %, spread 0.07), far 1.23,
  shadows 0.91, post 1.34. **The plants' own draw is in no category** (stored copies have no pass hide): at
  `forest-inside` the frame's remainder past the four is 2.76 ms, at 100 m 1.86 ms. 50.1 prices models against cells
  only once a hide (`plants`) is registered for the copy rows.
- The run lists one problem: at `forest-inside` the picture after the GPU measurement differs by 0.93 % (0.92 % 10 s
  later), most likely the trees' sway (not checked by eye).
- Medium not run: each forest run is 32 min, 18 of them placing and taking out; 50.1 takes medium with its pictures.

**Gate.** The three generators, build and lint green; `tools/gate.sh check` GREEN at 88a38904 (363 s; 1,053 unit files,
boot 5 of 5; log `~/.cache/thirdlight-logs/gate-check-20261206-222920`).


### 50.1

Work folder `~/.cache/thirdlight-phase50/work/50.1/` (`forest.log`, `forest/light-shots.json`, the pictures by way in
`forest/<way>/`, the pack `pack/` with its `read.md`, `progress.txt`). Owner page: `docs/briefs/decision-50.1.md`, on
the review page with the pack.

**The switches** (default chosen, §7). `?plantsFar=models` or `?plantsFar=impostors` on the editor page (passed on to
Play) draws plants past the detail reach out to the mesh rings' end (192 m at low and at medium: the load ring) by a
twin rule a species, every copy at the model's last level or at its impostor; absent, nothing changes (the plant
lists, rules, sets and the tile reader's reach are today's, a test holds it). The coarse levels' prop cells still draw
under them. **The `plants` GPU pass**: the world's plant sources hidden in the stored copies (their selection compute is
the culled table's, not hidden). light-shots `--ways name@quality&query;…` takes every way in one placing.

**The run** (staging, `voxel-slice` world `far`, WebGPU, 1280 × 720, a 7 G scope; one placing of the bench forest at
seed 1: 6,993 trees in 9.4 min, taken out by 33 undo steps; 6 ways × 5 cameras; about 70 min): every shot settled;
the only problems listed are the known after-measurement change at `forest-inside` (0.53–0.99 %, the trees' sway,
as 50.0). Staging's project after the undo: `content.json` equal but its revision and command log, the world's
`world.json` its revision only, the scene's file its revision and log (5 entities, the camera's behaviour back), the
light-shots camera behaviour republished (as every run), the backend's own claim files. One round each tier, the GPU
measurement of `near`, `far` and `plants` with 3 repeats (two measured attempts were not made: the forest's 19 minutes
of placing and removing a run).

**Costs** (plants held / drawn within the reach / drawn past it; copies and triangles in view from the copy rows'
read-back; GPU ms median ± spread, `*` under the reading's resolution; low at 30 Hz, medium at 60 Hz, medium
unverified on target hardware). At 300 m and 1 km no plant is drawn in any way (the wood lies past 192 m); the copy
rows' counts there are the previous camera's (the read-back is not repeated once nothing is drawn), so they are left out.

| Way, tier | Camera | Plants | In view (L0 / L2) | Triangles | GPU frame | near | far | plants |
|---|---|---|---|---|---|---|---|---|
| a low | ring | 601 / 0 / 0 | 0 | 0 | 22.12 | 1.78 ± 6.21* | 1.90 ± 4.49* | absent |
| b low | ring | 1,550 / 0 / 299 | 238 (0 / 238) | 28,560 | 25.12 | 1.75 ± 3.33* | 2.10 ± 0.14 | 0.64 ± 0.05 |
| c low | ring | 1,550 / 0 / 299 | 299 (0 / 299) | 598 | failed | failed | failed | failed |
| a low | 100 m | 601 / 0 / 0 | 0 | 0 | 10.65 | 3.42 ± 0.05 | 2.71 ± 0.18 | absent |
| b low | 100 m | 601 / 0 / 161 | 158 (0 / 158) | 18,960 | 10.55 | 3.44 ± 0.17 | 2.94 ± 0.12 | 0.26 ± 0.08 |
| c low | 100 m | 601 / 0 / 161 | 161 (0 / 161) | 322 | 10.34 | 3.24 ± 0.14 | 2.99 ± 0.10 | 0.24 ± 0.28* |
| a low | 300 m | 0 | — | — | 7.74 | 0.90 ± 0.24 | 3.46 ± 0.12 | absent |
| a low | 1 km | 0 | — | — | 6.39 | 0.03 ± 0.05* | 3.86 ± 0.03 | absent |
| a low | inside | 601 / 36 / 0 | 20 (20 / 0) | 14,360 | 7.62 | 1.08 ± 0.04 | 1.23 ± 0.10 | −0.08 ± 0.19* |
| b low | inside | 1,550 / 36 / 476 | 284 (20 / 264) | 46,040 | 8.49 | 1.40 ± 0.11 | 1.21 ± 0.12 | 0.51 ± 0.08 |
| c low | inside | 1,550 / 36 / 476 | 496 (20 / 476) | 15,312 | 7.27 | 0.82 ± 0.08 | 1.48 ± 0.17 | 0.06 ± 0.06* |
| a medium | ring | 601 / 8 / 0 | 8 (8 / 0) | 5,744 | 14.71 | 4.88 ± 0.42 | 3.06 ± 0.28 | 0.30 ± 0.07* |
| b medium | ring | 1,550 / 8 / 291 | 238 (8 / 230) | 33,344 | 14.60 | 4.91 ± 0.07 | 2.61 ± 0.42 | 1.03 ± 0.23 |
| c medium | ring | 1,550 / 8 / 291 | 299 (8 / 291) | 6,326 | 22.79 | 5.01 ± 0.44 | 2.45 ± 0.43 | 0.63 ± 0.43 |
| a medium | 100 m | 601 / 0 / 0 | 0 | 0 | 17.24 | 7.85 ± 0.28 | 3.35 ± 0.62 | absent |
| b medium | 100 m | 601 / 0 / 161 | 158 (0 / 158) | 18,960 | 17.28 | 8.04 ± 0.43 | 3.38 ± 0.29 | 0.74 ± 0.34 |
| c medium | 100 m | 601 / 0 / 161 | 161 (0 / 161) | 322 | 16.83 | 8.16 ± 0.56 | 3.17 ± 0.26 | 0.09 ± 0.15* |
| a medium | 300 m | 0 | — | — | 10.25 | 1.07 ± 0.10 | 4.47 ± 0.33 | absent |
| a medium | 1 km | 0 | — | — | 7.22 | 0.03 ± 0.04* | 5.31 ± 0.07 | absent |
| a medium | inside | 601 / 72 / 0 | 40 (40 / 0) | 28,720 | 13.67 | 2.92 ± 0.30 | 1.22 ± 0.43 | 1.24 ± 0.15 |
| b medium | inside | 1,550 / 72 / 440 | 291 (47 / 244) | 63,026 | 13.80 | 3.23 ± 0.37 | 1.43 ± 0.14 | 1.38 ± 0.59 |
| c medium | inside | 1,550 / 72 / 440 | 480 (40 / 440) | 29,600 | 12.98 | 3.42 ± 0.17 | 1.22 ± 0.37 | 1.13 ± 0.22 |

- (b) and (c) at 300 m and 1 km: GPU frame 7.67 / 6.36 (b low), 6.88 / 25.2 (c low: an outlier, the ballast's unit
  read at 0.053 ms against 0.127 elsewhere), 11.07 / 7.19 (b medium), 10.76 / 7.33 ms (c medium); the pictures are (a)'s.
- The low ring camera's readings are noisy (`near` spread 6.21 and 3.33 ms; the frame 22–25 ms against 10.6 at 100 m)
  and (c)'s failed outright (the frame's GPU time read null, the ballast at its ceiling of 4,096 units): the impostor
  bake ran on that camera's first frames. Not repeated (one round).
- Copy rows' table: 640–704 B (a), 704–1,408 B (b, c). The impostor atlas: 11,184,811 B (10.7 MiB) for the one tree
  model, two RGBA8 1,024² targets with mips; baked in 15.1 ms (low) and 30 ms (medium) on the page's thread.
- The tree's levels: LOD0 about 718 triangles in view a copy, LOD2 120; the impostor 2. In (c) the impostor takes
  level 2's place (the plan drops levels past its switch).

**Pictures** (opened, each one; low and medium; `pack/read.md` has every read). L57–L61 are (a) at low, the ids the
phase run takes (`run forest`).

| Id | Sees | Wrong | Sure |
|---|---|---|---|
| L57 ring (a) | the edge row as dark olive blocky cell trees 45–60 m off, specks up the valley | specks past the first row; the row blocky and darker than the tree | high |
| L57 b low / b medium | the kit's trees as models in the edge row (medium: across about 50 m) | the blocky cells drawn round each model | high |
| L57 c low / c medium | white tree-shaped impostors among the cells | white (D1150); cells round them | high |
| L57 a medium | 8 models in front (the 64 m reach), cell trees behind | the pop line from models to cells | high |
| L58 100 m (a, a medium) | one band of blocky cell trees 100–150 m, specks beyond | no tree past about 150 m | high |
| L58 b low / b medium | as (a), two or three model crowns at the band's front | the models hidden inside their bigger cells | high |
| L58 c low / c medium | white impostor tips on the cell trees, one whole white tree (medium) | white (D1150), mostly hidden | high |
| L59 300 m (all) | sparse dark specks on the floor and slopes (denser at medium); b and c as a | specks, not a wood; small dark marks near the frame's bottom at medium, not traced | high (medium: medium) |
| L60 1 km (all) | the town in front, the valley green | no forest at low; a faint darker patch at medium | high |
| L61 inside (a, a medium) | models to the reach (45 m, 64 m), cell trees behind | the plain change line | high |
| L61 b low / b medium | LOD2 models continue past the reach | cells between and behind them | high |
| L61 c low / c medium | models to the reach, white impostors past it | white (D1150) | high |

**What they show** (for q1 and q2, the owner's): cells read as trees only in the first 40–50 m past the ring; from
about 100 m the wood is specks, at 300 m thin specks, at 1 km nothing at low. The last model level drawn past the ring
reads as trees near the ring and is lost inside the coarser cells from about 90 m, so models past the ring only help
once the cells under them are hidden (52's hand-over). Impostors cannot be judged (white, D1150); their cost is
small (2 triangles a tree, 11.2 MB of atlas a model). The band past 192 m, where the wood turns to specks, is cells in
every way: neither switch reaches it.

**D-rows**: D1150 (impostors draw white on a voxel world page).

**Gate.** The three generators, build and lint green; `tools/gate.sh check` GREEN at 08794cde (365 s; 1,053 unit files,
boot 5 of 5; log `~/.cache/thirdlight-logs/gate-check-20261207-000330`). Test time: that check and the touched unit files.


### 50.2

Work folder `~/.cache/thirdlight-phase50/work/50.2/` (`progress.txt`, the L27 pack `pictures/`).

**V1** (add-only within dressing format 1, `project-model/src/dressing.ts`): a species' `sink` (after `align`) and,
after `conditions`, `castShadow`, `shadowDistance`, `blobShadow`, `impostorSize`, `coverDistance`, `bendAway`; each
absent is the path's earlier fixed value; bounds are the scatter rule's (`SCATTER_LIMITS`, `INTERACTOR_LIMITS`);
canonical form drops `sink` 0, `castShadow: false`, `bendAway` 1. Classes and refusals as §7 (`DRESSING_LARGE_FIELDS`,
`DRESSING_COVER_FIELDS`). **Where each reaches the draw**: `dressingSpeciesRule` carries them; a cover species' rule
goes with its points (the cover job) to `VoxelCover` → `CoverGpu`/`CoverRows` (`coverDistance` the plan's reach and
the rows' thinning, `sink` the row's height, `bendAway` the row draw's bend); a large species' rule is
`plantSpeciesRules` → `StoredScatter` (near-shadow draws within `shadowDistance`, the blob set, the impostor store asked
by `impostorSize`, `bendAway`); a large `sink` lowers the plant's foot in `largePlantsOfTile` (stored, stamped). The
descriptor (MCP/tl_docs reference, regenerated) and the Dressing card's **How it is drawn** rows edit them.

**Tests**: project-model `dressing.test.ts` (round trip with every field of both classes, key order; refusals of each
field's bound and of each other-class field; the rules), `large-plants-regrow.test.ts` (drawing fields make no tile
again, `sink` does; `sink` lowers every foot of the same plants); three-adapter `voxel-plants-draw.test.ts` (a species
with `castShadow`/`shadowDistance` 40: 3 rows, one near-shadow draw, `nearReach` 40, one casting mesh; without: 3 rows,
none, null, none; `blobShadow` a second 3-row set; `bendAway` 0.25 on the row draws, default 1; the impostor store asked
for the model only with `impostorSize`), `voxel-cover.test.ts` (`coverDistance` 20: the rows' reach 20, none listed
20–26 m off, some within; default 40 lists some at 20–26 m; `sink` 0.1 rows at 4.4 m; bend 0.3); editor
`dressing-edits.test.ts` (each field set and cleared, shadows on at 40 m and off, a class change drops the other
class's fields); `tests/integration/voxel-world/large-plants.test.ts` over HTTP against a real backend (every large
field and a cover species' fields stored as sent with no file changed; each other-class field and a bound refused,
nothing written; `sink` 0.25: both tiles made again, the same plants 0.25 m lower; three undos give the files and the
record back). The slow-list file `large-plants-km.test.ts` green once (41 s).

**Picture** (opened; staging, low, WebGPU, 1280 × 720, 140 s):

| Id | Sees | Wrong | Sure |
|---|---|---|---|
| L27 | as 49h-b's: the stamped trees and rock, the rule-grown trees behind, meadow and flowers to the trunks | nothing new: blade and flower places differ a little (the sway); no change from the fields (absent) | high |

**Gate.** The three generators, build and lint green; `tools/gate.sh check` at 95e1c9d9 RED (370 s; 1,051 of 1,053 unit
files, boot 5 of 5): the descriptor probe reached no base for the seven fields (fixed: the class fields carry
`when: class`, `shadowDistance` also `castShadow`, and a cover base probes the cover's) and the reference's page split
moved, breaking 12 manual links (repointed to the anchors' pages); `check --failed` GREEN (76 s; log
`~/.cache/thirdlight-logs/gate-check-20261207-035238`), the 18 descriptor and reference unit files green. Test time:
that check, its failed run, the slow-list file and the touched unit files.

### 50.3

Work folder `~/.cache/thirdlight-phase50/work/50.3/` (`progress.txt`, the pictures `pictures/`, `pictures.raw/`).

**The rows** (workspace `dressing-models.ts` `dressingModelRows`; in Problems by the backend's
`dressing-model-problems.ts`, on load and a moment after any change, a line withdrawn when its cause goes; a model
version's levels are read once). Each names the dressing, the species' place and the model:
- `dressing_model_missing`: `Dressing "Woods" (woods), species 2: its model "gone" is not in the project, so it grows
  nothing; import the model again or pick another` (also a file that cannot be read as a model, and a piece the file
  no longer holds). Deleting the model is not refused; the undo brings it back and the line goes (D843 fixed).
- `dressing_model_one_level`: `…: its model "x" has one level only (no _LOD<n> nodes), so every copy draws all 288
  triangles out to the reach; add levels to the file or import it with generated levels`.
- `dressing_model_triangles`: `…: the last level (LOD1) of its model "x" is 760 triangles, over the 300 advised for a
  large plant's last level, which most copies draw (advice, not a limit)`; the count by class (cover 12, large 300, §7).

**The levels** (project-model `model-levels.ts`: `modelLevelFacts` on `readModelGeometry`, the kit check's and stamps'
reader; `modelLevelSwitchDistances` by `lodScreenSizesFor` and `lodDistanceForSize`, moved from three-adapter into
`model-lod.ts`). The Basic Kit's tree reads 718 / 318 / 120 triangles, LOD1 from 96 m and LOD2 from 255 m at scale 1
(past the 45 m reach at low: as 50.0 found, its far levels are never drawn today); the grass clump 42 / 15 / 3, from
9.1 m and 24 m. No Basic Kit plant gets a row.

**The card**: a **levels** row under the piece (triangles a level, where each takes over, the last level against its
class's advised count, or "the model is missing or cannot be read"), read through `ModelFiles.levels` with the same
reader; the asset's own screen sizes from its import settings.

**Tests**: `tests/integration/dressing-models/dressing-model-check.test.ts`: real files on disk (the Basic Kit's
`basic-tree.glb`, a one-level shrub and a heavy two-level model made by code): levels read (the tree whole and as its
piece, a missing piece empty, not a GLB null; switch points 8/3 apart, a model's own sizes halve them); the rows for
missing / one level / over the count and none for the tree; a second check opens no file; after the fixes (the model
imported, levels added as new versions) no row and only the new versions read; the tree as cover over cover's 12; a
missing piece. Over HTTP against a real backend: the three rows in `/problems`, `deleteAsset` of the tree not refused
and its row listed, the undo withdrawing it, every species changed to the tree withdrawing all. Editor
`dressing-edits.test.ts` (the card's lines: three levels, over, cover's own count, one level, nothing drawn). The
slow-list file `large-plants-km.test.ts` green once (42 s).

**Pictures** (opened; `run.mjs pictures --only E9,E11`, a fresh backend's yard; taken alone, so the yard lacks E7, E8
and E10's hill, hollows and fog that 49h-b's pack shows):

| Id | Sees | Wrong | Sure |
|---|---|---|---|
| E9 | as 49h-b's: the meadow, the card naming Meadow, the grass clump open; new: its levels row, "LOD0 42 · LOD1 15 · LOD2 3", from 9.1 m and 24 m, within the 12 advised | nothing new; the hierarchy and Problems count differ only by the steps not taken | high |
| E11 | as 49h-b's: the stand (trees, bushes), the card with the tree open; new: "LOD0 718 · LOD1 318 · LOD2 120", from 96 m and 255 m, within the 300 advised | nothing new; no Problems line (the Basic Kit's models pass) | high |

**Gate.** The three generators, build and lint green; `tools/gate.sh check` GREEN at f6edb715 (368 s; 1,054 unit files,
boot 5 of 5; log `~/.cache/thirdlight-logs/gate-check-20261207-041428`). Test time: that check, the slow-list file and
the touched unit files.

### 50.4

Work folder `~/.cache/thirdlight-phase50/work/50.4/` (`progress.txt`, the E30 runs `pictures-1`…`pictures-3` with their
raw folders, the read pictures in `pictures/`).

**D1150's cause.** The bake dressed the model's meshes with their mapped project materials (the kit's bark and leaves:
colour `#ffffff` times the colour map) and drew all 64 views at once on the first frame the model was loaded. A
material's map is put on when its KTX2 texture arrives (`loadSlot`); before that it draws its colour alone, so a bake
asked for as the page loads drew white × white, and the atlas kept it for the page's life. **Fix**: the material
library counts the textures still on their way to each built material (`material-texture-arrivals.ts`; a graph
material by its compile's `pending`) and answers `texturesArriving(root)`; the store waits while it is true. Seen on
the page (E30's reload, the species already asking for its impostor): the bake waited 6 and 10 frames for them
(`texturesWaited`), then drew the tree green. Two picture attempts: the first (the impostor asked after the model had
drawn, its textures in) could not tell the cause; the second, with the reload, did. The forest pictures' white trees
were not taken again.

**The bake over frames** (`ImpostorBake`, three-adapter `impostor.ts`): the views are drawn a few a frame into their
viewports until the arbiter's new `impostorBake` slice (2 ms, page, props) is used, at least one a frame, one model at
a time; the target is cleared at the first step and its mips are made once, with the last view (before, they were
made again after each of the 64 views). The plants keep their model level until the quad is there (the store's
waiters, unchanged). **The budget**: the store registers its atlases' bytes under the new `impostors` entry
(`residentBytes`, so the page's memory report has its row); a model whose atlas would pass the level's entry
(`memoryBudgetBytes`) is not baked and its plants keep its last level, with an `impostor_budget` problem (game pages'
`onProblem`) and `overBudget` in the diagnostics.

**Tests** (three-adapter `impostor.test.ts`, no GPU): the slice's views a frame by counts with a stepped clock (0.5 ms
a view: 4 a frame, 16 frames; 0.3 ms: 7; 5 ms: 1, 64 frames), one clear, mips made with the last view only, the
waiters told once; the Basic Kit's own bark and leaves (from its pack) through the real material library with a
texture held back: nothing drawn while it is on its way, then every view with the colour map bound; without the wait
(the old store) every view drawn at once with no map; the budget (one atlas baked, the next refused with one
`impostor_budget` line, the bytes under `impostors` in `residentBytes`, gone at dispose); a species with
`impostorSize` (its switch at 80 m) lists its six far copies in the impostor level once baked and at its model's last
level before, one without lists none there. project-model `quality-levels.test.ts` (the entry by tier, the GPU sums),
game-host `page-memory.test.ts` (the row read from the threads), shared `profiler.test.ts` (the slice).

**Numbers** (the E30 runs on the editor page, medium tier, WebGPU, 1600 × 900; the editor draws on demand, so these
are observations, not a measurement at the cap; medium unverified on target hardware): one atlas 11,184,811 B (10.7
MiB, two RGBA8 1,024² targets with mips) of the 80 MiB entry; a bake 9.5–20 ms of the page's thread in all, over 3–6
frames, its longest step 6.2–12.9 ms (the first: its programs built; one view cannot be split). Plants' GPU time and
the bake at low's 30 Hz cap are not measured: the forest run was not made.

**Picture** (opened; `run.mjs pictures --only E30`, a fresh backend's yard, the stand grown):

| Id | Sees | Wrong | Sure |
|---|---|---|---|
| E30 | left the Woodland tree at 35 m as its model (faceted green crown, dark trunk), right the same tree as its impostor (size 0.299, switch at 30 m): green crown and grey-brown trunk, same place and height | the impostor's crown about a tenth wider, paler and softer (three frames blended), its trunk thinner and lighter with the fork showing; no white, no box | high |
| E30 reload (raw) | the stand from about 45 m after a fresh load, both trees green | nothing wrong seen at that size | medium (small) |

**Not done**: the bench forest at 100 m with a species' `impostorSize` (low and medium): not run (a 70-minute
placing); noted on the roadmap. Staging was started and stopped by the picture command only; no forest placed.

**Gate.** The three generators, build and lint green; the slow-list file `large-plants-km.test.ts` green once (40 s);
`tools/gate.sh check` GREEN at 02b42908 (367 s; 1,055 unit files, boot 5 of 5; log
`~/.cache/thirdlight-logs/gate-check-20261207-045216`). Test time: that check, the slow-list file, the touched unit
files and three E30 runs (about 20 s each).

### 50.5

Work folder `~/.cache/thirdlight-phase50/work/50.5/` (`progress.txt`, the L28 pack `pictures/` with its raw folder, the
crop against 49h-b's `l28-crop.png`).

**A crown through the mips** (`voxel/src/crown-mips.test.ts`: a made crown of a stamped object's cells, centred off
the cell grid, taken up levels 1–3 by `downsampleMip`; cells held against the coarse cells the crown passes through):

| Crown (0.5 m cells) | Level 0 | 1 m (L1) | 2 m (L2) | 4 m (L3) |
|---|---|---|---|---|
| shell 3 m across its radius, one cell deep, cover 14 | 376 | 61 / 122 (50 %) | 3 / 38 (8 %) | 0 / 11 |
| the same at cover 7 (under half: sparse cards) | 376 | 0 / 122 | 0 / 38 | 0 / 11 |
| filled ball of the same size, cover 14 | 902 | 118 / 161 (73 %) | 14 / 39 (36 %) | 1 / 11 (9 %) |

Not in the test (one exploration run, the same code): a shell 4 m across 107/225, 5/62, 0/24; a shell two cells deep
93/143, 12/39, 1/11; real stamps through the resampler at one placement: the Basic Kit tree (185 cells) 12, 1, 0; the
bench stand's test tree with leaf cards cut to half (342) 32, 4, 0; with a dense crown (216) 23, 1, 0.

**Why**: a coarse cell is held for a body drawn only far where 4 of its 8 cells are the body's at half cover or more
(`MIP_FAR_HOLD_SHAPE`), and is then whole: a majority vote that keeps a crown's volume, not its outline. A one-cell
shell crosses most parents in one to three cells, so it thins at 1 m and is gone by 4 m; leaf cells under half cover
never count. **Verdict: crowns are lost** at 2 m and 4 m cells, where a forest 100–300 m off is drawn: each tree a cell
or none, the specks of 50.1's L58/L59. D1151.

**V2's case (an owner stop; not built).** The table value is the far hold in `voxel-mips.ts`: 4 of 8 cells at shape ≥ 8.
Trial rules, measured by a local edit not committed (L1 / L2 / L3 cells held):

| Rule | Made shell (of 122 / 38 / 11) | Filled ball (of 161 / 39 / 11) | Basic Kit tree | Card tree | Dense tree |
|---|---|---|---|---|---|
| today: 4 of 8 at ≥ 8 | 61 / 3 / 0 | 118 / 14 / 1 | 12 / 1 / 0 | 32 / 4 / 0 | 23 / 1 / 0 |
| 3 of 8 at any cover | 71 / 13 / 3 | 125 / 18 / 3 | 27 / 4 / 0 | 53 / 8 / 0 | 32 / 5 / 0 |
| 2 of 8 at any cover | 94 / 23 / 6 | 142 / 25 / 6 | 39 / 8 / 0 | 64 / 12 / 4 | 47 / 12 / 4 |

- **What it costs**: the far bricks at the bake level and above are baked into each world's far cache, so the step is a
  version step of the far cache: every world's far cache built again (355 MB at 2 m, 1.36 GB at 1 m, 5.0 GB at 0.5 m
  on the 8 km test world) and an export's far data with it. A lower hold grows what it keeps (a cell held by 2 of 8 is
  drawn whole); limited to partly covered cells (shape under full, the stamp's cover cells) it leaves rocks and trunks
  as today.
- **What a picture would gain** (not taken: it needs the step): L58/L59 a wood of crown blobs instead of specks (at
  2 m about a third to a half of a crown's cells instead of one in ten; at 4 m some instead of none); L28 the card
  tree's crown kept past the rings.
- **No run-time route**: the run-time levels are only those finer than the bake (2 m by default), and the crowns are lost
  at the baked levels; a rule changed at run time alone would leave the baked levels as they are and differ from them
  at the bake level. The other route is drawing models or impostors past the ring (50.1's switches), 52's hand-over.

**The stamp's colour** (project-model `prop-stamp-build.ts`): `materialMeanAlbedo` weighs each texel by how much of it
the material draws (`texelOpacity`, shared with the cover's `materialMeanAlpha`): cut out, the texels at or over the
cutoff; blended, by alpha; opaque, all; a texture drawn nowhere is read whole. `stampColourPicks` carries the alpha the
page draws with: a mapped project material's `alphaMode`, `opacity` and `alphaCutoff` where set, else the file's
(`ModelColourSource.alpha`). **Tests**: `prop-stamp-colour.test.ts` (30 green texels and 70 clear magenta: the
cut-out's colour the green exactly, the opaque reading the mean of all; the cutoff's edge; the factor's alpha; blended
by alpha; none drawn; the picks' alpha mapped, unset and unmapped; 3 of its 6 tests fail on the old code); the HTTP test
`stamp-colours.test.ts` gains a hedge whose cut-out texture holds magenta in its clear texels (`TestMaterial.clear`):
its stamp (60, 140, 60) within 6, the old code (204, 91, 204); its two cases pass unchanged (their texels are opaque or
the clear ones the same colour). **Which pictures change**: none today. The Basic Kit's leaves are opaque in the file
and their project material sets no alpha mode (every texel counts, as before); the bench stand's card tree's clear
texels are its opaque colour; stamps already made (staging's town) keep their materials. A model whose cut-out
texels hold another colour changes at its first stamp.

**Picture** (opened, with a 4× crop of the stand stacked over 49h-b's; staging, low, WebGPU, 1280 × 720, 99 s):

| Id | Sees | Wrong | Sure |
|---|---|---|---|
| L28 | as 49h-b's: the town from 150 m, the stand a small pale cluster with tan and one mint point and dark specks | nothing new; no crown told apart in the cluster (inferred: D1151, the card tree's cells under half cover) | high |

L59 not taken: neither change is seen there (the colour rule changes no Basic Kit stamp; the mip rule is unchanged).

**Gate.** The three generators, build and lint green; the slow-list file `large-plants-km.test.ts` green once (12 s);
`tools/gate.sh check` GREEN at b7714e80 (374 s; 1,057 unit files, boot 5 of 5; log
`~/.cache/thirdlight-logs/gate-check-20261207-051302`). Test time: that check, the slow-list file, the touched unit
files and one L28 run (99 s).

### 50.6

Work folder `~/.cache/thirdlight-phase50/work/50.6/` (`progress.txt`, the flights `Ap1`…`Bp2` `.json`/`.log`, the
exports `exportA2` (before) and `exportB2` (after), the pictures `pictures/` with `pictures.raw/`, `fly.sh`).

**D844's cause, as it is now.** On WebGPU each cover species was first drawn by the point-set path's rings (cover-gpu):
a ring with points drew, and built its own program (three keys a ring draw's program by its mesh: 4–5 rings a
species), on the frame it appeared; its draw then offered the scene's culled-instance table to the species' rows,
which took over the next frame and built their programs on that drawn frame (their programs are shared by material
and layout). Rings that listed no point were held for the warmer's precompile; the others and every row draw were
built in drawn frames. **Fix** (three-adapter `cover-gpu.ts`, `cover-rows.ts`, `adapter-level.ts`): the path is handed
the page's scene, so the rows find the table before anything is drawn and no ring is made; the table takes a species
with its first sets (sized by that frame's sets, not one block); on that take the rows' draws go to the program warmer,
which shows them to a precompile before any frame draws them, and asks none for a draw whose material and layout were
built (`programKeyOf`, shared with the stored copies' warm draws).

**D847's fix** (three-adapter `foliage-nodes.ts`): three turns a two-sided material's normal round on a back face (its
normal map's tangent frame with it); the foliage program sets `normalNode` to `negateOnBackSide(materialNormal)`, which
turns it back, so both faces shade with the model's (mapped) normal. The foliage's stored WGSL digests move
(`6f085aa2c03ad1c3`, columns `7da5760b4809e967`).

**Tests**: `cover-first-draw.test.ts` (the real cover view, voxel cover and program warmer in the adapter's frame
order; a draw shown on a presented frame whose program no precompile built counts as built on a drawn frame): cover
arriving over three batches, two models: 2 programs built ahead in 2 precompiles, 0 on drawn frames, no ring; three
sets in one frame are one take; without the scene and the warmer rings are made and programs built on drawn frames
(the old code: 2 on drawn frames, the test red). `foliage-back-face.test.ts` (the fragment WGSL, no GPU; each value's
sign with `front_facing` followed through the program's products): the shaded normal does not turn with the face for
foliage with and without a normal map, and turns for a plain two-sided material (the old foliage program: turns, red).
`cover-rows.test.ts` rewritten for the take with the first set and a take counter. The bench: the travel recorder keeps
the engine's build marks; coverage reports builds a drawn frame made and those made ahead, by phase, cover's alone, and
the cover path at the end. **Bench defect fixed**: `coverage --export --cover` set the console after placing the cover,
so the cover's undo met that setting and stopped (staging was left with the cover; taken out by hand: the five steps
undone, the kit's 14 new files removed, the setting and the restored scene put back as found; checked: no `basic-`
record in the content, the kit folder's 20 files as before).

**Travel at 150 m/s** (an export each of staging's `voxel-slice` with the bench cover, 53.0's line, low at its 30 Hz
cap, WebGPU, 1280 × 720, each flight alone in a 10 G scope; A = 982cb048's cover code with the build marks, B = the
fix; A B A B in one hour, each round ended 05:58, 06:00, 06:02, 06:04 UTC):

| | A 1 | B 1 | A 2 | B 2 | 53.0 (plain, G1 / G2) |
|---|---|---|---|---|---|
| longest page frame in flight; frames over 100 ms | 132.6; 1 | 123.8; 1 | 127.7; 3 | 123.9; 3 | 109.8; 1 / 92.6; 0 |
| missed a minute; flight p95 (ms) | 47.6; 38.6 | 32.0; 38.2 | 27.4; 37.5 | 39.3; 38.0 | 57.6; 39.8 / 59.5; 39.5 |
| full detail; nothing pending after the stop (s) | 5.48; 10.22 | 5.72; 9.89 | 5.87; 10.37 | 4.48; 10.34 | 6.97; 11.91 / 6.27; 12.17 |
| falls of 34: through the true ground; onto lower ground; holes | 0; 2; 0 | 0; 0; 0 | 0; 1; 0 | 0; 1; 0 | 0; 0; 0 / 0; 1; 1 |
| cover programs built on drawn frames (ms; worst frame they fell in) | 9 (81; 102 ms) | **0** | 3 (28; 61 ms) | **0** | — |
| cover programs built ahead by a precompile | 10 | 3 | 22 | 3 | — |
| ring programs built | 16 | 0 | 22 | 0 | — |
| the table's takes, five species | not counted | 18 | not counted | 22 | — |

- **Cover is not drawn in flight on this line** (the camera flies high; level 0 and so cover come only after the
  stop): no program of cover's is built in flight either way, and the flight's numbers differ within their round to
  round spread. The 949 ms of 47b.9 (Play, cover at the flight's start) did not come back before the fix. Cover's
  first draw is 1.4–1.8 s after the stop: there the fix takes 9 and 3 builds (81 and 28 ms of the page's thread, frames
  of up to 102 and 61 ms) off drawn frames. The A rounds differ in how many rings were held for a precompile (10 and
  22) by how many listed no point when made.
- The precompile holds the present while it runs (the warmer's rule); the recorder counts the page's frames, not
  presents, so that hold is not in these numbers (noted for after). The pipeline marks' `ahead` read the wrong argument
  in both exports' builds (fixed after: three's last); their counts are left out.
- Two measured attempts: the hunt took one pair of exports without the build marks' flag (A 106.2 / B 143.0 ms longest,
  the B code then built its 3 rows' programs, flagged or not unknown), then this pair.

**Pictures** (opened; `run.mjs pictures --only L25,L26,E9`, staging and a fresh yard, low, WebGPU; against 49h-b's pack;
the cover run's bench cover taken out by its undo, checked as above):

| Id | Sees | Wrong | Sure |
|---|---|---|---|
| L25 | the meadow and the gravel road across the lots as 49h-b's; the grass one sage green throughout: the dark blue-grey blades mixed through 49h-b's meadow (its back faces, D847) are gone | the near grass reads a little paler and flatter than 49h-b's, which the dark blades gave depth; nothing else changed | high |
| L26 | the pond with its reeds inside the stone rim, grass to the rim, as 49h-b's; the grass blades now all green, the blue-grey ones gone | nothing new | high |
| E9 | the yard's meadow from above, the card naming Meadow with its levels row (50.3's), as 49h-b's; the blades a little more even in colour, fewer dark strands | at this height the change is small; the hierarchy and Problems differ only by the steps not taken (taken alone) | medium |

**Gate.** The three generators, build and lint green; the touched unit files (15 in three-adapter's cover, copies,
foliage, material and scatter files, the digest files) and the slow-list file `large-plants-km.test.ts` green once
(13 s); `tools/gate.sh check` GREEN at c189dc09 (370 s; 1,059 unit files, boot 5 of 5; log
`~/.cache/thirdlight-logs/gate-check-20261207-060959`). Test time: that check, the slow-list file, the touched unit
files, six flights (about 2 min each), four exports and one picture run (60 s).

### 50.7

Work folder `~/.cache/thirdlight-phase50/work/50.7/` (`progress.txt`).

**What was true.** The foliage program (three-adapter `foliage-nodes.ts`) built the wind term into every level's
program: a vertex past `windDistance` skipped it by a branch on its distance, so a far level still paid for the
distance and the branch per vertex, and its program carried the wind field's samples and the sway. The impostor's quad
wears its own material (`impostorMesh`), which never had a wind term.

**What changed** (three-adapter `wind-reach.ts`, `foliage-nodes.ts`, `copies-gpu.ts`, `cover-rows.ts`): a foliage
material records its reach; each level's draw of a stored-copies set and of cover's rows works out the nearest metres
any vertex of it is drawn at (`levelNearestMetres`: the level's switch × the smallest drawn copy × (1 − hysteresis) ×
the LOD bias, less the model's reach at the largest copy and, where blocks pick, the widest block) and, when that lies
at or past every foliage material's reach it wears (`standsStill`; a reach of 0 never), marks its geometry with
`tlWindStill`. The foliage program reads the mark and builds no wind term (the fade, the field sample, the sway and its
motion-vector twin); its declared vertex reach is then the interaction field's only. The mark keys the program as the
copy rows' marker does; it is set in the draw's `onBeforeRender` and in the warm draw's `wanted` (so the precompile of
50.6 builds the marked program), and worked out again only when the draw's materials, the LOD tuning's revision, the
world scale or the copies change. A level drawn on both sides of the reach keeps today's term and fade. Copies shrunk
to nothing (hidden) do not count. Not followed: a camera zoom under 1 (§7).

**For the Basic Kit** (leaves and cover at 40 m): the tree's LOD1 (from 96 m at scale 1) and LOD2 (255 m) are past the
reach at the species' scale range (0.8–1.25, the model's reach 5.8 m: LOD1's nearest vertex at about 62 m) and are
marked; its LOD0 and the grass clump's levels (9.1 m, 24 m) straddle it and keep the
term. Inside the bench forest only LOD0 draws (50.0), so today's frames do not change; the far levels drawn with
`?plantsFar=models` (50.1) and the impostors build no wind.

**Test** `foliage-wind-reach.test.ts` (8; WGSL built, no GPU; the wind term counted in the vertex stage as the sway's
sines, the reach's smoothstep and the texture samples): a three-level tree (switches 30 and 120) dressed with leaves of
reach 40, marked as the warmer marks it: level 2 (from about 107 m) builds no sines and no fade and fewer samples, level
1 (from about 27 m) keeps them as level 0; the impostor's quad is never marked and has none; reach 0 keeps the term
everywhere; a reach of 150, or one copy at a third of the size, keeps it; a hidden copy does not; a third of the LOD
bias gives the far program the term back at its next draw. The nearest-metres arithmetic and the still rule alone. The
stored WGSL digests did not move (an unmarked draw's program is as before): the copies, copy-rows, cover, foliage,
impostor, scatter and digest files green (25 files).

**Pictures**: none taken: no look change expected near (the marked levels are drawn only past the reach, where the
fade already stood them still); motion unverified. **Numbers**: none measured.

**Gate.** The three generators (no change), check-docs, build and lint green; the touched unit files green once;
`tools/gate.sh check` GREEN at 45c72089 (367 s; 1,060 unit files, boot 5 of 5; log
`~/.cache/thirdlight-logs/gate-check-20261207-062943`). Test time: that check and the touched files.

### 50 forest with impostors (before the close)

Work folder `~/.cache/thirdlight-phase50/work/50-forest/` (`forest.log`, `forest/light-shots.json`, the pictures by way
in `forest/<way>/`, the pack `pack/` with its `read.md` (not published), `progress.txt`).

**The argument** (79350c2c): the bench forest's species takes an `impostorSize` (`bench-forest --impostor-size S`,
light-shots `--forest-impostor-size S`, and a way's own `--ways i-low@low+impostorSize=0.12`: set by `setDressing`
before that way's Play, a drawing field, so no plant tile is made again; each change is one more dressing step, taken
out with the forest by the same undo). Unit cases: the dressing written carries the field through the format's check,
its canonical form and the species' rule, absent when not given, the format's bounds refused; the ways' syntax.

**The size chosen: 0.12** (default chosen, §7). The switch is where the model's level-0 sphere covers that share of the
view's height (`radius / (tan 25° × size)`; E30's 0.299 at 30 m gives the tree's 8.97 m): 75 m at scale 1, 60–93 m over
the species' scales 0.8–1.25, the 60–90 m asked for; at 720p its sphere is then about 86 px across. The dressing page's
advice ("a few dozen pixels tall") would put it near 0.05 (about 180 m), past every reach drawn today.

**The run** (staging, `voxel-slice` world `far`, WebGPU, 1280 × 720, alone in a 7 G unit; one placing of the bench
forest at seed 1: 6,993 trees; ways a-low, i-low, a-medium, i-medium in that order, `--gpu-only near,far,plants`
with 3 repeats, `--edits 0`; one round each; 50 min in all, placing and taking out included). Every shot settled; the
only problems are the known after-measurement change at `forest-inside` (0.52–1.01 %, the trees' sway). Taken out by
36 undo steps (33 of the forest, 3 dressing changes). Staging's project after: `content.json`, the world's
`world.json` and the scene's file equal but their revision and command log; the light-shots camera behaviour
republished (every run); no file added or removed. Staging started for the run and stopped after.

**Numbers** (plants held / drawn within the reach; copies in view at level 0 / the impostor's level and triangles from
the copy rows' read-back; GPU ms median ± spread, `*` under the reading's resolution; low at 30 Hz, medium at 60 Hz,
medium unverified on target hardware). At 100 m, 300 m and 1 km no plant is drawn in any way; the copy rows' counts
there are the previous camera's (not read again), so they are left out.

| Camera | Way, tier | Plants | In view (L0 / imp) | Triangles | GPU frame | near | far | plants | Atlas, bake |
|---|---|---|---|---|---|---|---|---|---|
| ring | a low | 601 / 0 | 0 | 0 | 12.44 | 1.63 ± 2.77* | 2.04 ± 4.65* | absent | none |
| ring | i low | 601 / 0 | 0 | 0 | 11.07 | 1.75 ± 1.00 | 1.95 ± 2.61* | absent | none (no plant drawn) |
| 100 m | a low | 601 / 0 | — | — | 9.52 | 3.37 ± 0.03 | 2.74 ± 0.14 | absent | none |
| 100 m | i low | 601 / 0 | — | — | 10.54 | 3.51 ± 0.07 | 2.61 ± 0.18 | absent | none |
| 300 m | a low | 0 | — | — | 7.59 | 1.23 ± 0.05 | 3.62 ± 0.12 | absent | none |
| 300 m | i low | 0 | — | — | 7.94 | 1.03 ± 0.08 | 3.30 ± 0.11 | absent | none |
| 1 km | a low | 0 | — | — | 6.08 | 0.04 ± 0.03* | 3.88 ± 0.05 | absent | none |
| 1 km | i low | 0 | — | — | 5.85 | −0.02 ± 0.05* | 3.75 ± 0.06 | absent | none |
| inside | a low | 601 / 36 | 20 (20 / —) | 14,360 | 6.84 | 0.78 ± 0.10 | 1.24 ± 0.06 | 0.00 ± 0.31* | none |
| inside | i low | 601 / 36 | 36 (36 / 0) | 25,848 | 7.79 | 0.96 ± 0.16 | 1.09 ± 0.16 | 0.01 ± 0.05* | 11,184,811 B; 5 frames, 13.6 ms, step ≤ 6.4 ms |
| ring | a medium | 601 / 8 | 8 (8 / —) | 5,744 | 16.67 | 4.60 ± 0.22 | 2.70 ± 0.27 | 0.55 ± 0.37 | none |
| ring | i medium | 601 / 8 | 8 (8 / 0) | 5,744 | 15.96 | 5.50 ± 0.56 | 2.95 ± 0.18 | 0.26 ± 0.35* | 11,184,811 B; 6 frames, 22 ms, step ≤ 11.4 ms |
| 100 m | a medium | 601 / 0 | — | — | 16.36 | 7.91 ± 0.12 | 3.62 ± 0.24 | absent | none |
| 100 m | i medium | 601 / 0 | — | — | 16.95 | 8.53 ± 0.45 | 3.70 ± 0.20 | absent | as above |
| 300 m | a medium | 0 | — | — | 10.38 | 1.65 ± 0.28 | 4.58 ± 0.31 | absent | none |
| 300 m | i medium | 0 | — | — | 10.01 | 1.94 ± 0.16 | 4.47 ± 0.03 | absent | as above |
| 1 km | a medium | 0 | — | — | 6.85 | 0.04 ± 0.23* | 5.45 ± 0.06 | absent | none |
| 1 km | i medium | 0 | — | — | 7.29 | 0.04 ± 0.01* | 5.26 ± 0.03 | absent | as above |
| inside | a medium | 601 / 72 | 40 (40 / —) | 28,720 | 12.59 | 2.92 ± 0.14 | 1.74 ± 0.20 | 1.13 ± 0.12 | none |
| inside | i medium | 601 / 72 | 72 (65 / 7) | 46,684 | 13.26 | 3.27 ± 0.05 | 1.63 ± 0.23 | 0.89 ± 0.30 | as above |

- The impostor level costs 2 triangles a copy (7 copies, 14 triangles). The atlas (two RGBA8 1,024² targets with mips)
  is 10.7 MiB of the tier's `impostors` entry (48 MiB low, 80 medium), nothing over budget. The bake is made the first
  time a plant of the species draws, whether or not any copy is past the switch: at low it baked at `forest-inside`
  (texture wait 1 frame) and no impostor was ever drawn. The longest step at medium (11.4 ms, the first: its programs
  built) is most of a 60 Hz frame on the page's thread, once.
- The copy rows count every listed copy in view in (i) (36/36 low, 72/72 medium) against 20/36 and 40/72 in (a), for
  the same trees in the same pictures; (i)'s level-0 triangles in view are +80 % (low) and +62 % (medium). The GPU
  readings do not show it at this size (`plants` under or near their resolution; `near` at medium inside 3.27 against
  2.92, one round). Not traced: whether the impostor's group changes the copies' frustum cut. A question for the lead.
- Missed frames: the page profile's spike count reads 8 of 120 page frames in every shot, both ways and tiers; 8 is
  the most it keeps, so it is saturated and gives no count. No number is claimed.
- The low ring camera's readings are noisy again (spreads 1–4.7 ms; the frame 11–12 ms against 9.5–10.5 at 100 m), as
  in 50.1. A single round: the differences between (a) and (i) at 100 m, 300 m and 1 km (no plant drawn in either) are
  this run's noise, 0.2–0.6 ms in `near`.

**Pictures** (opened, each one; `pack/read.md` has every read; ids L57–L61, a at low the phase run's):

| Id | Sees | Wrong | Sure |
|---|---|---|---|
| L57 ring, a and i low | the edge row as dark olive blocky cell trees 45–60 m off, specks up the valley; (i) the same picture | specks past the first row (as 50.1) | high |
| L57 ring, a and i medium | eight models at the edge inside the 64 m reach, cells behind; (i) the same eight models, no impostor | the line from models to cells | high |
| L58 100 m, all four | one band of blocky cell trees 100–150 m off, specks beyond; (i) as (a) | no tree past about 150 m | high |
| L59 300 m, all four | sparse dark specks (denser at medium); (i) as (a) | specks, not a wood | high |
| L60 1 km, all four | the town, the valley green, at medium a faint darker patch; (i) as (a) | no forest told apart | high |
| L61 inside, a and i low | models to the 45 m reach, cell trees behind; (i) the same trees, all models | the change line at the reach | high |
| L61 inside, a medium | models to the 64 m reach, cell trees behind | the change line | high |
| L61 inside, i medium | as (a), and the farthest small trees (two seen, about 60 m off) as impostors: same place and size, coloured | the impostors paler and bluish-grey, softer, trunks thinner: a visible colour step against the models beside them (`crop-inside-medium-a-over-i.png`) | high |

**What this means.** Plants are drawn as models or impostors only out to the detail reach (45.25 m at low, 64 m at
medium); past it the coarse levels' cells draw the wood (the hand-over is 52's). A switch at 60–93 m lies past the whole
reach at low, so (i) at low draws exactly (a) and only pays the atlas (10.7 MiB) and its bake; at medium it reaches
only the last few metres of the reach (7 of 72 copies inside the forest). At 100 m, 300 m and 1 km (i) can show
nothing: the nearest tree there is past the reach (at 300 m and 1 km past the page's plant read too), so the cells
carry the wood in both ways, as specks from about 150 m. What impostors would give at those distances (2 triangles a
tree, 50.1's (c) with colour) needs 52's carrying of plants past the reach; today's evidence for them is E30 and this
medium inside picture: coloured, softer and paler than the model at the switch.

**Gate.** Build, lint and the two touched bench test files (`bench-forest.test.ts`, `lighting-cameras.test.ts`: 23
tests) green; `node tools/check-docs.mjs` green; no `tools/gate.sh check` (the close runs one). Test time: those files
and the one forest run (50 min).

### Close fixes

Work folder `~/.cache/thirdlight-phase50/work/50-close/` (the review, `progress.txt`). Each fix has a unit test at the
boundary it changes that fails on the old code (checked by putting the old line back):

- **D1152, the impostor's reach** (805db21a): `impostor.ts` declares the quad's reach, `vertex-reach.ts` hands a
  declared reach the set's largest copy scale (`copies-gpu.ts`, from its blocks). Test (`impostor.test.ts`): the
  baked set's reach is (√2 − 1) × the model's radius, the corners lie in the grown sphere, and by the pass's own test
  the six copies behind a camera are out of view, the six ahead in it (before: no reach, every copy in view).
- **The impostors' budget** (8557ba71): `ImpostorStore.hold` (a set drawing the quad), `update(wanted)` lets go of an
  atlas no set holds and no rule asks for, retries `over` models while one more atlas fits, keeps a refused model's
  waiters and tells the author once; `StoredScatter` takes the quad when a set is made and lets go when it is dropped.
  Tests: a species' model swapped five times on a one-atlas budget gets each impostor, one atlas held, the memory
  report equal to it, no problem told, none held once the species asks for none; refused then a tier with room bakes
  and tells its waiter; a model asked for while a let-go atlas is still drawn waits, then bakes. Manual
  (dressing.md), the limit's comment and the design page say it.
- **Wind mark and the fade** (4b19fee0): `levelNearestMetres` less `LEVEL_FADE_APPROACH_M`. Test
  (`foliage-wind-reach.test.ts`): `lodLevelOf` under the nearest never gives the level for any current level or
  scale; an approach at 150 m/s, 30 picks a second, through `selectCopy` lists the level (drawn or fading) no nearer
  than the nearest, and nearer than the nearest worked out before. The existing WGSL cases are unchanged.
- **One-level row** (a4392679): `dressing-models.ts`. Test (real files): a 6-triangle card as cover and as large has
  no row; a 760-triangle one-level model has one (the test's shrub made 760 triangles: 288 is within large's 300).
- **Stamp alpha** (31507e9e): `projectMaterialAlpha`, `MATERIAL_ALPHA_CUTOFF_DEFAULT` (also the schema's and the
  layered surface's default). Test (`material-library.test.ts`): six project materials over a file cut-out at 0.3;
  the material the library builds and the stamp's alpha agree for each.
- **No history in source**: the review's D-number in `impostor.test.ts` gone; the phase's diff grepped for ids, dates
  and § in source and tests: none other.

**Gate.** The three generators, `npm run build` (one size ratchet entry shrank), `npm run lint` and each touched
helper's tests green; `node tools/check-docs.mjs` green; `tools/gate.sh check` GREEN at 31507e9e (371 s; 1,060 unit
files, boot 5 of 5; log `~/.cache/thirdlight-logs/gate-check-20261207-080410`). Not run: the phase run (the lead's).

**D1153, the impostor mirrored** (dd802dc2; found in the phase run's E30: the crown matched the mirrored model
0.93, the model 0.11). Cause: the quad's atlas read turned the whole atlas's v, but WebGPU's viewports and texture
rows run from the top and three does not flip a render target's v under WGSL, so it read frame n − 1 − j, drawn from
the view direction with x and z swapped: the model mirrored, right only along the x = z diagonal (50.4's camera
angle, 0.89). Fix: v turned within the frame (`impostorAtlasUv`, the shader's `at`). Test (`impostor.test.ts`): CPU
twins of the frame basis and the atlas read, against the real bake's recorded cameras and viewports, for 120 view
directions all round (5 heights × 24 turns), each of the three frames blended: the frame read was drawn from its own
direction, its right and up are the bake camera's, and four model points land where the bake drew them; with the old
read put back it fails (896 px off). E30 retaken (`~/.cache/thirdlight-phase50/work/50-d1153/pictures`, opened): the
impostor's crown and trunk face as the model's; crown columns correlate 0.94 with the model, −0.44 with it mirrored.
`npm run build`, `npm run lint`, the impostor, foliage-wind-reach, instancing and voxel-plants-draw tests green;
`tools/gate.sh check` GREEN (363 s; 1,060 unit files, boot 5 of 5; log
`~/.cache/thirdlight-logs/gate-check-20261207-093900`).

### Close (phase run and read)

Phase run `gate-phase-20261207-081117` at ae72324d GREEN: build, lint, units 1,089 files, boot 5, perf three rounds
(30 fps, 0/89 missed, GPU frame 11.31 ms (9.18–11.7), near 4.4, far 3.33, shadows 1.63, post 0.62, page heap 658 MiB,
GPU 1,043 MiB), pictures 91 of 91 settled; 4,349 s, memory peak 12.0 GB. Read (a reader that did not build 50, against
49h-b's pack): 73 as before; 6 expected (D847's grass on L25, L26, L27, E14; the card's levels row on E9, E11); 5 the
Problems count +2 on staging's town (E6, E12, E16, E20, E27; the lines not identified); 1 better (L51's slab not
seen, one take); new ids L57–L61 holding their known look (D1151), E30 wrong (the impostor mirrored: D1153). D1153
fixed after the run in impostor code only (dd802dc2, check GREEN 363 s), E30 retaken and opened by the lead (as the
model; the pack's E30 is the retake, its read.md says so); the run was not repeated (acceptance q5). Acceptance:
`archive/briefs/acceptance-50.md`, on the review page with 49h-b (49h-s's acceptance archived). Test time about
2 h 20 min (ten checks, one `--failed`, the phase run).
