# Plan — phase 49h: the second fix pass from the game projects

**Status: PROPOSED 2026-12-05, for the owner. Not started; nothing here is approved.** One branch (`phase-49h`) in the
worktree `~/projects/thirdlight-p45` from `main` after 49g's merge (7f4c8625), merged and deployed at its close on the
owner's word; phase 50 (vegetation) waits until it is done. D-rows from D1050 (block D1050–D1099, reserved at the
approval commit; grep both audit files first).

The owner, 2026-12-05, after 49g: "the game projects engine gap files need reviewed. There were several new problems
documented. One that came up in all of them is the texture material array limitations. Please compile all of them,
see which ones are legit and plan another fix phase."

## 1. Where the gaps come from

Read only, never edited (game repos are hands-off). Copies in `~/.cache/thirdlight-fixpass-2/`:
- **Temporal** `docs/engine-gaps.md` (working copy of 2026-12-05: G19's update, G32–G35 new), `docs/external-issues.md`.
- **Skyforge Tactics** `docs/engine-gaps.md` (committed 2026-12-05: E88–E106 are the voxel-era rows).
- **The demo**: nothing new since 2026-11-30 (answered in 49f).

Each item was checked against main 7f4c8625 (49g merged) by two read-only surveys:
`~/.cache/thirdlight-fixpass-2/survey-textures.md` (the texture and material cluster) and `survey-other.md` (the rest),
with file:line evidence, root causes where found, the smallest generic fix and how it would be proven. **Read both
before building anything.** Of 29 items (G35 and E102 counted once): 13 legit bugs, 6 missing capabilities, 2 that need the owner, 5 already
fixed, 1 not the engine's (as documented), 2 unconfirmed.

## 2. What the surveys found

### 2a. The texture limits (the owner's "came up in all of them")

Three different limits, all hit on the target iGPU:
- **The array join cap (G35, E102, G19)**: a project's voxel sets are joined into one KTX2 array per map in the
  backend, in memory, capped at 256 MiB in the largest level (`ktx2-container.ts` `KTX2_JOIN_LEVEL_BYTES_MAX`): 16 sets
  at 4096², 64 at 2048². The 17th (or 65th) bound set makes all three arrays fail and **every Play fails**
  (`export_scene_invalid`). It is a backend memory bound acting as a per-project cap on voxel sets, against the rule;
  not a GPU limit (WebGPU's default `maxTextureArrayLayers` is 256, and each tier already draws only the levels it
  keeps resident). Next to it: past four 2048² layers every array is encoded layer by layer on **one** encoder thread
  (the 8 GiB service cap), about 11 min for Temporal's 62 sets, re-encoding their ETC1S albedos as UASTC (a second
  lossy step), with no per-layer result kept, so a restart or a full disk starts the build over; the import cache keeps
  every array twice and keeps old generations (about 1 GB of disk a set-list change). Temporal reduced every set to
  2048² by owner decision (62 of 64 layers used).
- **16 sampled textures a shader stage (E88, E105, D699)**: the Intel Gen12 floor. The far shade samples 17 (the far
  field then draws a plain fallback); the see-through cell mask adds 2 textures to every near voxel and kit program,
  pushing them over (the whole voxel world then draws **plain white** on the iGPU, from the first frame, and stays
  white: D699's sticky fallback). No test counts the voxel programs under a real scene (only mesh kinds are counted).
- **Materials that never reach a drawer**: effect textures looked up in the manifest only, never the catalog (E106:
  flipbooks draw 1×1 white, silently); a stamp's colour read from the GLB's own images only, so models with extracted
  textures or a project material stamp white (E91, wider than reported); kit pieces read no emissive (G34); kit pieces
  ignore the cell material's tint, so a burnt instance keeps day edges (E94); the engine's own Blender kit template
  writes kit format 1 without `material` (E95).

### 2b. Play blockers and silent GPU failures

- **E92** Static props are not drawn in Play (the merged draw shows only its shadows), so every stamped prop is
  invisible; cause not traced (the one view/shadow difference is `static-merge.ts`'s draw range). E100 (plants growing
  through props) falls out of it.
- **E97** every ground-cover species starts a 16,384-place pool whatever it holds; 20 species passed the device's
  binding limit and the Play page drew nothing, with no error.
- **E103** 19 effects started in one step (15 with a flickering light) hang the Play page for good; cause not traced.
- **E98** `tl_screenshot` answers a stale or white frame after a GPU failure: the engine never listens to the device's
  uncaptured errors.
- **E104** the production backend restarted three times in 15 min on 2026-12-05 (01:29, 01:31 graceful, 01:44 hard).
  The stopper is not in the readable logs; an OOM kill of the headless Play browser inside the backend's 8 GiB unit
  (`OOMPolicy=stop`) fits best. Engine defects beside it: `tools/start.mjs` exits 0 when the backend dies by a
  signal (systemd then sees a clean stop), and no stop reason is logged.

### 2c. Tools, docs and answers

E89 (`tl_game_observe` withholds UI values when the whole model passes 4 KiB; a bot can't ask for one key), E90 (a
structure opening's `prop` given a model id is dropped silently; the docs never say it is a child object id), E101
(`setDressing`'s follow-up commands: the answer's `stepRevision` is undocumented, so a script's next command is refused
`revision_conflict`), E93 (a script paint of a structure's cells drew the old material once; the game's recheck drew it:
a test first, a fix only if it fails).

### 2d. Missing capabilities

G32 (the far field draws no glow: lit landmarks and night cities are flat colour from afar; runtime only, no format),
E96 (a dressing species can't name one piece of a kit file: a format entry), E99 (a dressing species has no area
condition: a format entry), G33 (curved or tapered construction: a large format and mesher change, nearest planned item
is "large stamps"), E91's first half (a stamped prop collides as 0.5 m cells, so a deck steps: rough collision was
accepted 2026-11-26).

### 2e. Already fixed or not the engine's (answered, not built)

The engine's answers go to `docs/requests/temporal-2026-12-05.md` and `docs/requests/skyforge-tactics-2026-12-05.md`
(49h.0), so each game can close or drop a workaround after its own check:
- **Temporal, fixed on main**: G11, G16, G17, G18, G21–G31 (49f-a/b/c; G26 in 49g; G22 with the note that door objects
  stay out of the walk graph by design); G4, G6, G12 before 49f. G13, G15 are planned for phase 51 (fog). G19's
  re-encode is answered by 49h.1.
- **Skyforge, fixed on main**: E77 (3e80c5a5), E87 (b681d599), E78 (2bcceba2), E48 (extraction, 27.6), E63 (a8ba22f2,
  22344db2). E100 is as documented and goes with E92. Skyforge's older E-rows (E1–E76) were not re-surveyed: most
  predate the voxel merge; the answer page asks the game to re-file what still matters against main.
- **Not the engine's**: the Studio Texture Designer's 4096² crash (Temporal X7, resolved by the art station).

## 3. Format entries (only those the owner picks, §6)

| # | Entry | What changes |
|---|---|---|
| H1 | Per-layer texture files assembled on the GPU (q1 option L) | A build ships each voxel set's own KTX2 per map instead of a joined array per map; the page transcodes each layer into its GPU array. Versioned, add-only in the build manifest; an older build keeps loading its arrays. |
| H2 | A dressing species' optional `piece` (E96) | Names one piece of the species' model file (as scatter rules take `{assetId, piece}`); absent: the whole model. Add-only. |
| H3 | A dressing species' optional `area` condition (E99) | A list of boxes (world metres), each `inside` or `outside`; read by both classes in the same rule pass. Add-only. A painted mask channel is a later step. |

None for anything else in §4: they are run-time, derived, docs or tool changes.

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs. The texture
items come first: they block Play in every game.

| Item | Builds | Proven by |
|---|---|---|
| 49h.0 | **Opening.** three.js check (assess only); the slow list run once; the engine's answer pages for Temporal and Skyforge (§2e); D-block reserved; a **texture-unit count test** of every voxel program (near surface with sets, the volume, the sun field, clusters, decals and the see-through mask; kit pieces; far shade; liquid; gas; ground cover) under the worst scene, recording today's counts (the over-16 ones marked as the targets of 49h.2, not yet a red). | the answer pages; the counts in §9 |
| 49h.1 | **Texture arrays without the join cap** (G35, E102, G19). Option M (default): the join streamed (layer by layer, the file written in parts: memory one layer, not twice the level); the only cap left the device's `maxTextureArrayLayers`, refused at `setMaterial` with a sentence naming it, and named in the materials manual; each layer's encode cached by its digest, encoding and effort, so a restart resumes and a set change re-encodes only the changed layer; a refused write (disk full) named in Problems; old array generations evicted from the import cache. Option L only if the owner picks H1 (q1). | unit (backend, real files): a join of 65 × 2048² layers succeeds with the memory held near one layer (bytes, not time); 257 layers refused with the sentence; `setMaterial` refusing the 257th set; a build killed mid-way encodes only the uncached layers on the next (encoder jobs counted); a world with more than 64 sets drawn in Play (picture) |
| 49h.2 | **Every voxel program within 16 textures** (E88, E105, D699). The far shade out of the clustered local lights (its hits lie past their reach) and its page tables packed; the see-through's cell mask and cut columns in one texture; the cracks folded into the material table if needed; D699's fallback no longer sticky and no longer white (the material table's colour, with its Problems line always). 49h.0's count test turned into the bound (≤ 16 for every voxel program in the worst scene). | unit: the count test green for every voxel program (WGSL built, no GPU); the fallback returns to the full program when the reads drop; pictures: the far field and a see-through camera on the town at low, textured (E105's case) |
| 49h.3 | **Static props drawn in Play** (E92). Traced with a unit test of the static merger driven by the real view culler and a Play camera; the fault fixed; a diagnostics count of merged cells drawn in view against cells; a picture of Static (stamped) props in Play added to the set (none covers it today). E100 checked after. | unit at the merger (the view's draw range covers the members in view; counts); the new picture opened |
| 49h.4 | **GPU failures seen and named** (E97, E98, E103). Ground-cover atlases start at what their first sets need and grow; a pool that would pass the device's binding limit is refused with a Problems row and a diagnostics error naming the cover; the device's uncaptured errors counted and their newest message in diagnostics and Problems; a screenshot answers `screenshot_failed` (or stale, with the frame numbers) after GPU errors or on a blank image; new effect batches built within a per-frame budget (the rest start next frames); the page reports its last frame phase on a watchdog so a hung page names what it was doing. Bound: E103's cause hunted 60 minutes at most; the budget lands whatever is found. | unit: an atlas of N points holds less than 2N plus a block; a pool asked past a fake limit errors instead of growing; the error listener with a fake device; a blank capture fails; 19 effect starts in one update build at most the budget's batches (counts); a bench run of 20 species and 19 effects (recorded) |
| 49h.5 | **Materials reach every drawer** (E106, E91 second half, G34, E94, E95). Effect textures and models found in the catalog as every other reader does, with a Problems line when one can't load; a stamp's colour taken from the model's mapped project material or extracted texture means before its embedded images; kit pieces' glow from their material's emissive with the ORM alpha as the mask (as voxel faces); kit pieces tinted by their cell material's colour (q5); the Blender kit template writing kit format 2 with `material`. | unit: a catalog-only effect texture loads; stamped colours equal the texture means (not white); the kit look carries emissive with the binding count unchanged; the piece colour reads the table; the template's record writer (no Blender) gives `{kitFormat: 2, material}`; pictures: fires in Play, a lit kit strip, day and burnt roof edges |
| 49h.6 | **Tools, answers and the backend's exits** (E89, E90, E101, E104, E93). `tl_game_observe` and `POST /play/<id>/observe` take `uiValues` (keys or dotted paths) fitted in the observation's bound; an opening's dropped `prop` answered with a warning and documented as a child object id; `stepRevision` documented and returned by `tl_command` as the revision to send next; `tools/start.mjs` exits non-zero when the backend dies by a signal it did not forward, the stop's signal logged, a Play lost to a restart answered `play_ended {reason: 'backend_restart'}`; E93's test (a script paint of a structure grid while its level nodes build draws the new material), a fix only if it fails. | unit and HTTP against a real backend for each; the wrapper test with a child that kills itself |
| 49h.7 | **Far-field glow** (G32, if q4 keeps it). A glow palette by look word (glow × strength × the mask's mean, the volume's own rule) drawn as an unlit term by fine bricks and the far mesh; coarse bricks carry a glow share (a baked byte or a small texture; the far bytes recorded in perf-recommendations). Runtime only. | unit at the far palette and the brick bake (a glowing material's word gives its glow, a dark one 0; a mixed brick carries the share); a far picture of a glowing structure at night (new id) |
| 49h.8 | **Dressing fields** (E96, E99, only if q2 approves H2/H3). `piece` on a species (validated, canonicalized field by field, passed to the scatter rule, the large class stamping that piece; the Dressing card's picker lists the file's pieces); `area` boxes (inside/outside) read by both classes, a changed box remaking only its tiles. | project-model round trip keeps both; HTTP command tests; rules unit tests (a point in an excluded box answers why-not `area`); a picture of a card-kit dressing kept off a box |
| 49h.9 | **Stamped props with their own collider** (E91 first half, if q3 keeps it): an object with a `collider` is stamped for light, walk graph, far colour and cover, but its prop cells do not collide (its collider does). | unit with Rapier and a real streamer: a body walks a stamped deck with a collider with no 0.5 m step; one without a collider still rests on the cells |
| 49h.10 | **Close.** Review, fixes, the phase run, the read, the acceptance page, the answer pages updated with what was built; merged on the owner's word. | as every close |

## 5. How this phase is run

As 49g (`voxel-agent-brief.md`, a "49h" section modelled on "49g"): one foreground agent an item with a written brief
that names the surveys' blocks it builds on, one check an item, the generators, build and lint by hand before it, the
slow-list files an item touches run before its check, the lead reads each diff and opens each picture, §3–§6 never
edited by an agent (diffed against the approval commit at the close). Pictures: the baseline is 49g's pack
`~/.cache/thirdlight-pictures/gate-phase-20261205-050956/` (E5 there is a retake); new ids for Static props in Play,
a see-through camera on the town (textured), a world with more than 64 sets, a far glowing structure at night, a
card-kit dressing. Open-ended hunts are bounded in the brief (E92 and E103 trace at most 60–90 minutes). Nothing is
built against a game repo: each case is rebuilt as a neutral fixture. Check the disk (`df`) at the opening: it reached
99 % during 49g.
**Estimate** (agent time): 49h.1 8–12 h (L: 20–30 h), 49h.2 6–10 h, 49h.3 4–8 h, 49h.4 8–12 h, 49h.5 6–8 h, 49h.6
4–6 h, 49h.7 8–14 h, 49h.8 6–10 h, 49h.9 4–6 h, the opening and close 8–10 h.

## 6. Questions for the owner (each with the default that stands if unanswered)

1. **Texture arrays: how far?** Default: **M**: the join streamed so its memory is one layer, the cap only the GPU's
   256 layers an array, encodes cached a layer (a restart resumes), sets still joined and re-encoded in the backend.
   Alternative **L** (format entry H1): each set's own KTX2 shipped and assembled into the array on the page, so no
   backend join, no second lossy encode and no 11-minute first build; about twice the work.
2. **Dressing fields** (E96, E99): a species may name one `piece` of a model file (H2) and keep in or out of `area`
   boxes (H3). Default: **yes, both**.
3. **Stamped props with their own collider** (E91): their prop cells stop colliding so a deck or a bridge walks
   smoothly (a rule, no field; it changes the rough collision accepted 2026-11-26 for these objects only). Default:
   **yes**.
4. **Far-field glow** (G32) in this phase: Default: **yes** (run-time only; the far bricks' GPU memory grows about a
   quarter). **Curved and tapered construction** (G33): Default: **not in 49h**; planned with the "large stamps" item
   after it (a format and mesher change of several days).
5. **Kit pieces tinted by their cell's material** (E94): a burnt material instance burns its edge pieces too; any
   kit whose voxel material's colour is not white changes look. Default: **yes**. (Moving the headless Play browsers
   out of the backend's memory unit, E104's likely cause, is a host change for you; it is noted, not built.)

## 7. Decision log

(empty until the owner answers)

## 8. Progress

| Item | Status |
|---|---|
| 49h.0 | not started |
| 49h.1 | not started |
| 49h.2 | not started |
| 49h.3 | not started |
| 49h.4 | not started |
| 49h.5 | not started |
| 49h.6 | not started |
| 49h.7 | not started |
| 49h.8 | not started |
| 49h.9 | not started |
| 49h.10 | not started |

## 9. Results

(none yet)
