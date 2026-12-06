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

## 8. Progress

| Item | Status |
|---|---|
| 50.0 | not started |
| 50.1 | not started |
| 50.2 | not started |
| 50.3 | not started |
| 50.4 | not started (built only on q2) |
| 50.5 | not started |
| 50.6 | not started |
| 50.7 | not started |
| 50 close | not started |

## 9. Results

Nothing yet.
