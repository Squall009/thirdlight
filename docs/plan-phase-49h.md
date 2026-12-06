# Plan — phase 49h: the second fix pass from the game projects

**Status: APPROVED 2026-12-05 by the owner: §6 q1 and q4 answered the same day ("I agree with all of this"), q2,
q3 and q5 at the handoff ("The default for those three questions are fine": yes to each; H1, H2 and H3 approved).
**Changed by the owner the same day** (D-A to D-F, `docs/briefs/49h-plan-changes-2026-12-05.md`; confirmed
in the lead's session: "Yes these are decisions I made"): voxel textures KTX2 only, 4,095 materials, no thumbnail
atlas, no map packing, H4, and three sub-phases. 49h-a building.** Three sub-phases, each on its own branch in the
worktree `~/projects/thirdlight-p45`: **49h-a** (from `phase-49h`, this plan on main 7f4c8625), voxel material files
KTX2 only, every voxel program within 16 textures, Static props in Play, the backend's exits and the large heightmap
import; then **49h-s** (from main after 49h-a's merge), the slot pool and its streamer; then **49h-b**, the rest; each
merged into main and deployed at its close on the owner's word. Phase 50 (vegetation) waits until all three are
done. D-rows from D1050 (block D1050–D1099, reserved at the approval commit; grep both audit files first).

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

### 2f. The texture design the owner agreed (2026-12-05)

The owner asked for the best way forward "for both performance and from a work flow stand point … it needs to scale
to at least 512 different materials or however many we support on the voxel world ids" (the format allows 4,095
material ids a world), streamed over several kilometres. Agreed: **virtualization by material**, not virtual
texturing and not a larger joined array.
- **Why not a larger array**: every layer of today's arrays is resident at once; at 2048² a material's three maps are
  about 16 MiB, so 512 materials would be about 8 GiB. Only materials near the camera can be resident at full detail.
- **Why not virtual texturing**: voxel materials are tiling sets reused everywhere, not unique surfaces; WebGPU has no
  sparse textures, so it would be a software page table (a feedback pass, an indirection read before every sample,
  three of them under triplanar mapping, tile borders): weeks of work and more texture reads against the iGPU's 16, for
  a problem these worlds do not have. Kept in mind only if unique baked terrain textures ever come.
- **The design**:
  1. *One file set a material*, encoded once at import (a KTX2 a map, UASTC or ETC1S kept as given, never re-encoded),
     cached by digest, shipped as is (format entry H1). No project-wide array, no backend join: adding or changing a
     material encodes that material alone, Play starts without a long first build, a restart loses nothing. Sets of
     different sizes are allowed (the cache takes the levels that fit the tier); the one-size rule goes.
  2. *A GPU slot pool a map*, sized by the tier's texture budget, not by the project's material count (rough, unmeasured:
     low ~96 slots at 1024², medium ~64 at 2048², high ~32 at 4096² or 4096² only for the nearest ring; the bound is
     the device's 256 layers an array a pool, never a material count).
  3. *The material table points at a slot*: the shader's existing material id → table → layer read; the streamer asks for
     the materials the near chunks hold, by distance, prefetching along the travel direction (150 m/s), and evicts
     the least recently near; layers transcoded in a worker and uploaded a mip at a time.
  4. *A thumbnail of every material always resident*: a 128² colour atlas (512 materials in one 4096², the format's
     4,095 in 8192²) drawn while a material streams in or when the pool is full (graceful, with a Problems note): a
     blurred real colour, never white or flat. The far field keeps its mean colours.
  5. *Within 16 textures*: the three maps packed into two (or another means the item chooses) so the thumbnail atlas
     costs nothing net; the count test of 49h.0 holds every voxel program to 16.
  Temporal may return to 4096² sets: low and medium draw them at 1024² and 2048² anyway, high draws 4096² near.
- **Changed by the owner 2026-12-05** (D-A to D-D, `docs/briefs/49h-plan-changes-2026-12-05.md`), replacing points 1,
  4 and 5 and the 512 figure:
  1. *KTX2 only, never encoded by the engine* (D-A): binding a voxel surface set to a texture that is not a
     single-image KTX2 with a full mip chain is refused at the command, with the reason; a build lists and ships the
     stored files only. A project that binds PNG, JPEG or WebP sets opens, keeps its data and draws those materials
     flat with one Problems line each until they are re-imported as KTX2 (no converter).
  2. *4,095 materials a world* (D-B, `MATERIAL_ID_MAX`, "the only hard limit"): the target of every test and bench.
  3. *No thumbnail atlas* (D-C): a material with no slot draws its mean colour from the material table; once slotted,
     its smallest mips go in first and a per-slot detail limit in the table lets it sharpen as levels arrive. The
     ready flag waits for the near materials resident at the tier's level, never reports ready over flat near
     materials, and never hangs on a full pool (its fallbacks count as settled, counted and named).
  4. *No packing* (D-D): files stay as stored, three pool arrays; the 16 textures come from named moves (the
     see-through mask and cut columns in one texture, cracks in the material table, tables read as storage buffers
     where three's node materials allow it in the fragment stage), confirmed against the count test's binding names.
  5. *The pool is keyed by (map, texture)*, not by material id, so variants share a slot (D-E).

## 3. Format entries (only those the owner picks, §6)

| # | Entry | What changes |
|---|---|---|
| H1 | Voxel material textures shipped by material (§2f; owner agreed 2026-12-05) | A build ships each voxel material's own KTX2 a map (as imported, never re-encoded) and lists them in its manifest with their sizes and levels, instead of one joined array a map; the page assembles a slot pool. Versioned, add-only step of the build manifest; the project's stored texture assets are unchanged. Any packing of the maps (2f.5) is the page's, derived, not stored. |
| H2 | A dressing species' optional `piece` (E96) | Names one piece of the species' model file (as scatter rules take `{assetId, piece}`); absent: the whole model. Add-only. |
| H3 | A dressing species' optional `area` condition (E99) | A list of boxes (world metres), each `inside` or `outside`; read by both classes in the same rule pass. Add-only. A painted mask channel is a later step. |
| H1 (changed, D-A) | Voxel material textures KTX2 only | A voxel surface set binds only single-image KTX2 textures with a full mip chain; any other is refused at the command with the reason. The build manifest's block lists the stored files as they are; the engine never encodes a voxel texture. Existing bindings of other images are kept, drawn flat and named in Problems. |
| H4 (D-F) | A stamped object's optional "cells do not collide" boolean (E91) | Off by default (absent: the cells collide as today). On: the object is stamped for light, walk graph, far colour and cover, but its prop cells do not collide (its own collider does). Add-only; the field's name chosen by 49h.10 and logged. Replaces q3's implicit "has a collider" rule. |

None for anything else in §4: they are run-time, derived, docs or tool changes.

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs.
Changed by the owner 2026-12-05 (D-E): three sub-phases; 49h.2b is dropped (no thumbnail atlas, no packing: D-C, D-D);
49h.3, 49h.4 and the backend's exits move into 49h-a; the slot pool is its own sub-phase 49h-s.

### 49h-a — voxel material files, 16 textures, Static props, the backend's exits (branch `phase-49h-a`)

| Item | Builds | Proven by |
|---|---|---|
| 49h.0 | **Opening.** three.js check (assess only); `df` (the disk reached 99 % in 49g); the slow list run once; the engine's answer pages for Temporal and Skyforge (§2e, and what 49h will build); a **texture-unit count test** of every voxel program (near surface with sets, the volume, the sun field, clusters, decals and the see-through mask; kit pieces; far shade; liquid; gas; ground cover) under the worst scene, recording today's counts (the over-16 ones are 49h.3's targets, not yet a red). The before: Play start and first build time with 62 sets (a neutral bench project of that size), the import cache's disk, the near pictures. | the answer pages; the counts and the before in §9 |
| 49h.1 | **Material sets shipped by material** (H1; G35, E102, G19), as built before D-A: per-material files, no join, no project-wide array, the manifest's block, the exporter shipping them, the page making its arrays from the files. | as built (§9) |
| 49h.1r | **KTX2 only, and 49h.1's review findings** (D-A). Binding a voxel surface set to a texture that is not a single-image KTX2 with a full mip chain refused at the command with the reason; the image encode path, the encode at binding, the brightness height, Play's pending state and `textureStandIns` removed; a build lists and ships the stored files only. A project binding other images opens, keeps its data, draws those materials flat, one Problems line each (no converter). The findings: a flat layer on the page (pending, mismatched, bad file) counted in diagnostics and named in Problems; mixed sizes held by the one-size rule in the manual until 49h-s, a mismatched set drawn flat and named; one bad texture is a flat layer and a Problems line in Play, only an export refuses; the dead `voxelTextures` block and the tool docs' `textureStandIns` gone; the editor's voxel views' quick first draw from the smallest levels. Reported in §9 first (D-A's checks): whether the Studio exports KTX2 with mips and height in the albedo's alpha; which engine-owned sets (3D starter, presets, bench generators, test fixtures) are images and need KTX2 versions; how a KTX2 albedo with no alpha reads height. | unit (backend, real files): a PNG, a KTX2 without mips and a KTX2 array refused at binding with the reason; a valid KTX2 shipped byte for byte; the manifest round trip at 4,095 materials (tiny files); a project binding a PNG opens, its material flat with one Problems line; a bad texture in Play is a flat layer and a Problems line, the same in an export refuses; the boot check's export |
| 49h.3 | **Every voxel program within 16 textures** (E88, E105, D699; D-D). First the count test prints each program's binding names; then the named moves: the see-through's cell mask and cut columns in one texture; cracks merged into the material table; the material table, cluster and light tables read as storage buffers where three's node materials allow it in the fragment stage (checked first); the far shade out of the clustered local lights (its hits lie past their reach) and its page tables packed. D699's fallback no longer sticky and never white (the material's flat colour). | unit: the count test a bound (≤ 16, no over-list) for near, near + decals, kit, kit + decals, then the far shade and every other voxel program; the fallback clears when the program fits; pictures: the far field and a see-through camera on the town at low, textured (E105's case) |
| 49h.4 | **Static props drawn in Play** (E92). Traced with a unit test of the static merger driven by the real view culler and a Play camera; the fault fixed; a diagnostics count of merged cells drawn in view against cells; a picture of Static (stamped) props in Play added to the set. E100 checked after. Bound: 90 minutes of tracing. | unit at the merger (the view's draw range covers the members in view; counts); the new picture opened |
| 49h.7a | **The backend's exits** (E104's engine half): `tools/start.mjs` exits non-zero when the backend dies by a signal it did not forward; the stop's signal (and a fatal error's kind) logged. | the wrapper test with a child that kills itself |
| 49h.11 | **A large heightmap import does not take the backend down** (D1050; owner 2026-12-05: "Importing a large heightmap over several square km crashes the current backend"; production died of a V8 heap out-of-memory at 16:39:01). Traced on a neutral generated heightmap of the failing size (e.g. 8 km square at 1 m a pixel, 16-bit, made by a tool) through the command over HTTP against a real backend under the production cap, on staging in a capped scope; the import's memory bounded by a window of rows and region tiles, not the world's area (the answer and the undo step name a box and region files, the feed tells editors a box to re-read, the far build runs as the queued follow-up). Bound: 90 minutes of tracing before the fix is chosen. | unit (HTTP, real backend): the answer's and the undo step's size do not grow with the area; retained objects bounded (counts, never time); the 8 km import recorded in §9 |
| 49h-a close | Review, fixes, the phase run, the read against 49g's pack, the acceptance page, merged and deployed. The close records resident texture bytes and peak Play page memory per tier (every layer is resident until 49h-s; E104 points at that page's memory). | as every close |

### 49h-s — the slot pool and its streamer (branch `phase-49h-s`, from main after 49h-a's merge)

| Item | Builds | Proven by |
|---|---|---|
| 49h.2a | **The slot pool and its streamer**, keyed by (map, texture), not material id, so variants share a slot. A GPU slot array a map, its slot count from the tier's memory (capped by the device's 256 layers, never by a material count); the material table pointing at a slot or at the material's mean colour (D-C), with a per-slot detail limit so a slot sharpens as its levels arrive, smallest first; requests from the materials the near chunks hold, by distance, prefetched along the travel direction; least-recently-near eviction; layers transcoded in a worker and uploaded a mip at a time; a full pool degrades to mean colours with a diagnostics count and a Problems note, never a failure; diagnostics: resident, wanted, misses, uploads a second; the ready flag waits for the near materials resident at the tier's level and never hangs on a full pool. The Scene view and Play use the same path. Starts from the work kept on `phase-49h-s-start` (16bb16b9, 76c6d49b), reworked to the (map, texture) key and D-C. | unit (Node): the residency policy over chunk material lists (a world of 4,095 materials, a moving eye: wanted ⊆ resident within the pool, eviction order, prefetch ahead; counts, no time); the transcode and upload with real files in a worker; the ready flag not ready over flat near materials, ready with a full pool; a bench world of 4,095 materials (neutral, generated, tiny KTX2 sets) plays at low with Play starting and the pool holding the near materials; a 150 m/s travel run recording misses and mean-colour time (recorded, never a gate); pictures: the world near and at 200 m, a streaming-in sequence of stills (motion unverified) |
| 49h-s close | Review, fixes, the phase run, the read against 49h-a's pack, the acceptance page, merged and deployed. | as every close |

### 49h-b — the rest (branch `phase-49h-b`, from main after 49h-s's merge)

| Item | Builds | Proven by |
|---|---|---|
| 49h.5 | **GPU failures seen and named** (E97, E98, E103). Ground-cover atlases start at what their first sets need and grow; a pool that would pass the device's binding limit is refused with a Problems row and a diagnostics error naming the cover; the device's uncaptured errors counted with their newest message in diagnostics and Problems; a screenshot answers `screenshot_failed` (or stale, with the frame numbers) after GPU errors or on a blank image; new effect batches built within a per-frame budget; the page reports its last frame phase on a watchdog. Bound: E103's cause hunted 60 minutes at most; the budget lands whatever is found. | unit: an atlas of N points holds less than 2N plus a block; a pool asked past a fake limit errors instead of growing; the error listener with a fake device; a blank capture fails; 19 effect starts in one update build at most the budget's batches (counts); a bench run of 20 species and 19 effects (recorded) |
| 49h.6 | **Materials reach every drawer** (E106, E91 second half, G34, E94, E95). Effect textures and models found in the catalog as every other reader does, with a Problems line when one can't load; a stamp's colour from the model's mapped project material or extracted texture means before its embedded images; kit pieces' glow from their material's emissive with the ORM alpha as the mask; kit pieces tinted by their cell material's colour (q5); the Blender kit template writing kit format 2 with `material`. | unit: a catalog-only effect texture loads; stamped colours equal the texture means (not white); the kit look carries emissive with the binding count unchanged; the piece colour reads the table; the template's record writer gives `{kitFormat: 2, material}`; pictures: fires in Play, a lit kit strip, day and burnt roof edges |
| 49h.7 | **Tools and answers** (E89, E90, E101, E104's Play half, E93). `tl_game_observe` and `POST /play/<id>/observe` take `uiValues` fitted in the observation's bound; an opening's dropped `prop` answered with a warning and documented as a child object id; `stepRevision` documented and returned by `tl_command` as the revision to send next; a Play lost to a restart answered `play_ended {reason: 'backend_restart'}`; E93's test, a fix only if it fails. | unit and HTTP against a real backend for each |
| 49h.8 | **Far-field glow** (G32; owner 2026-12-05: yes). A glow palette by look word (glow × strength × the mask's mean) drawn as an unlit term by fine bricks and the far mesh; coarse bricks carry a glow share; the far bytes recorded in perf-recommendations. Run-time only. | unit at the far palette and the brick bake; a far picture of a glowing structure at night (new id) |
| 49h.9 | **Dressing fields** (E96, E99; H2, H3). `piece` on a species (validated, canonicalized field by field, passed to the scatter rule, the large class stamping that piece; the Dressing card lists the file's pieces); `area` boxes (inside/outside) read by both classes, a changed box remaking only its tiles. | project-model round trip; HTTP command tests; rules unit tests (why-not `area`); a picture of a card-kit dressing kept off a box |
| 49h.10 | **Stamped props that do not collide as cells** (E91 first half; H4, D-F): an object with the H4 flag on is stamped for light, walk graph, far colour and cover, but its prop cells do not collide; off (the default), as today. | unit with Rapier and a real streamer: a body walks a stamped deck with the flag and its collider with no 0.5 m step; one without the flag still rests on the cells; the field's round trip |
| 49h-b close | Review, fixes, the phase run, the read against 49h-s's pack, the acceptance page, the answer pages updated with what was built; merged and deployed. | as every close |

## 5. How this phase is run

As 49g (`voxel-agent-brief.md`, a "49h" section modelled on "49g", and a "49h-b" one at its start): one foreground agent an item with a written brief
that names the surveys' blocks it builds on, one check an item, the generators, build and lint by hand before it, the
slow-list files an item touches run before its check, the lead reads each diff and opens each picture, §3–§6 never
edited by an agent (diffed against the approval commit at the close). Pictures: 49h-a's baseline is 49g's pack
`~/.cache/thirdlight-pictures/gate-phase-20261205-050956/` (E5 there is a retake), 49h-b's is 49h-a's; new ids for a
512-material world (near, 200 m), a streaming-in sequence, Static props in Play, a see-through camera on the town
(textured), a far glowing structure at night, a card-kit dressing. The 512-material world is a neutral bench project
made by a generator (never a game's sets). Open-ended hunts are bounded in the brief (E92 and E103 trace at most 60–90 minutes). Nothing is
built against a game repo: each case is rebuilt as a neutral fixture. Check the disk (`df`) at the opening: it reached
99 % during 49g.
**Estimate** (agent time): 49h-a 30–40 h (49h.1 8–10 h, 49h.2a 12–16 h, 49h.2b 6–8 h, opening and close 6–8 h);
49h-b 40–55 h (49h.3 4–6, 49h.4 4–8, 49h.5 8–12, 49h.6 6–8, 49h.7 4–6, 49h.8 8–14, 49h.9 6–10, 49h.10 4–6, close 6–8).
49h-a is large: its agents commit at every green build and hand off early through progress.txt.
**Changed 2026-12-05 (D-E):** three sub-phases, each with its own close and phase run; 49h-s's pictures read against
49h-a's pack, 49h-b's against 49h-s's. The bench world is 4,095 materials (D-B) with tiny generated KTX2 sets, in
49h-s; 49h-a's new picture ids are the see-through camera on the town, the far field textured and Static props in Play.

## 6. Questions for the owner (each with the default that stands if unanswered)

Answered by the owner 2026-12-05 ("I agree with all of this", after §2f and q4 were explained):
1. **Texture arrays**: virtualization by material (§2f, H1), to at least 512 materials and up to the world's ids;
   not a larger joined array, not virtual texturing. Built first, as 49h-a.
4. **Far-field glow** (G32): **yes**, in 49h-b (run-time only; the far bricks' GPU memory grows about a quarter).
   **Curved and tapered construction** (G33): **not in 49h**; planned with the "large stamps" item after it.

Answered by the owner 2026-12-05 at the handoff ("The default for those three questions are fine"): the defaults,
**yes** to q2 (H2 and H3 approved), q3 and q5:
2. **Dressing fields** (E96, E99): a species may name one `piece` of a model file (H2) and keep in or out of `area`
   boxes (H3). Default: **yes, both**.
3. **Stamped props with their own collider** (E91): their prop cells stop colliding so a deck or a bridge walks
   smoothly (a rule, no field; it changes the rough collision accepted 2026-11-26 for these objects only). Default:
   **yes**.
5. **Kit pieces tinted by their cell's material** (E94): a burnt material instance burns its edge pieces too; any kit
   whose voxel material's colour is not white changes look. Default: **yes**.
Changed by the owner 2026-12-05 (D-A to D-F, `docs/briefs/49h-plan-changes-2026-12-05.md`): q1 stands with §2f's
changes (KTX2 only, 4,095 materials, no thumbnails, no packing, the pool keyed by (map, texture) as 49h-s); q3's
implicit rule is replaced by an explicit add-only flag (H4, D-F); the order is 49h-a, 49h-s, 49h-b (D-E).
Noted, not built: moving the headless Play browsers out of the backend's memory unit (E104's likely cause) is a host
change for the owner.

## 7. Decision log

- 2026-12-05 (owner): q1 virtualization by material (§2f, H1) as 49h-a; q4 far glow yes, curved construction not in
  49h. q2, q3, q5 open until the handoff.
- 2026-12-05 (owner, handoff): q2, q3, q5 the defaults ("The default for those three questions are fine"): H2 and H3
  approved, stamped props with their own collider stop colliding as cells, kit pieces tinted by their cell's material.
  Acceptance 49g's five questions were not answered: their defaults stand (the owner's review model: an unanswered
  default is approved), recorded on that page. Default chosen, owner to confirm.
- 49h.1 (agent): H1 as built: the catalog block `voxelMaterialMaps` (add-only in manifest v5, as `dressings` was), a
  list of rows a (map, texture): shipped id `vmap-<digest>`, width, height, levels, byte length, encoding (uastc,
  etc1s), the voxel ids naming it; each file ships with its mip parts. The `voxelTextures` block is still accepted by
  the manifest's check, no longer written, and no page reads it. Default chosen, owner to confirm.
- 49h.1 (agent): a texture stored as KTX2 ships as stored even when its albedo's A holds no height (it then reads
  flat); an image (PNG, JPEG, WebP) gets the brightness height in its one encode, as the arrays gave it. Before, the
  array re-encoded such a KTX2 (the second lossy step H1 removes). Default chosen, owner to confirm.
- 49h.1 (agent, the lead's change): a map file's encode starts as soon as a material binds its set: after a command
  that can name one (`setMaterial`, `applySurfacePreset`, `importAssets`, `publishAsset`, `batch`) the backend asks, in
  the background, for every (map, texture) its voxel materials name (`voxel-map-prefetch.ts`); the command's answer
  never waits, and a Play started after the encodes finds the files made. Not inside the import itself: which map a
  texture is drawn as is known only once a material names it. Cached by the texture's digest, so once. The first need
  (a Play, an export, the view route) stays the safety for a file not made yet: a Play never waits for one (its
  layers draw their map's constant for that whole Play; `textureStandIns` counts the maps); an export waits. Default
  chosen, owner to confirm.
- 49h.1 (agent): eviction: after each build every assembled array it did not ship leaves the import cache with its mip
  parts (the voxel arrays of before; old generations of layered materials' lists, re-made on demand). Default
  chosen, owner to confirm.

- 2026-12-05 (owner, D-A to D-F, after a review of the plan and 49h.1 in a planning session, confirmed in the lead's
  session): voxel textures KTX2 only, never encoded by the engine; 4,095 materials; no thumbnail atlas; no packing;
  H4 for 49h.10; three sub-phases 49h-a, 49h-s, 49h-b; the large heightmap crash added. Brief:
  `docs/briefs/49h-plan-changes-2026-12-05.md`. Superseded by D-A: 49h.1's defaults "an image gets the brightness
  height in its one encode" and "a map file's encode starts as soon as a material binds its set" (removed in 49h.1r).
- 49h.1r (agent, the lead's defaults on D-A's checks): engine-owned voxel sets are made KTX2 once by a tool: the bench
  generators write KTX2 (`tools/voxel-bench/texture-sets-ktx2.ts`: `textures --import`, `many-sets generate`); test
  fixtures are encoded in their setup (fixture preparation); no shipped engine set binds a texture (the 3D starter's
  voxel materials are flat colours, the presets colour rows), so none needed a KTX2 version. A KTX2 albedo with no
  alpha reads mid height (0.5), derived by the page from the file's DFD (`ktx2HasAlpha`) and marked on its material's
  layer in the table (a quarter the layer's rounding drops; the surface's blend and relief read 0.5 for it); nothing
  stored. Default chosen, owner to confirm.
- 49h.1r (agent): only a (map, texture) the material did not name before is checked at `setMaterial`, so a material
  bound to an image before stays editable (its set draws flat and is named); `setMaterial` is the one command that
  binds a set (`applySurfacePreset` copies colour rows onto an object's `surface`, and there is no `batch` op). One
  size a map until the slot pool: the size most of a map's textures have, a tie the larger; the page draws the others
  flat and the backend names them in Problems by the same rule. Play: a texture that cannot ship is left out of the
  build (`voxel_map_flat`), a page layer that cannot be drawn is flat (`voxel_<map>_flat`, the worlds' `textureFlat`
  counts); only an export refuses. The quick first draw from the smallest levels (16 texels a metre) is the Scene
  view's only (an option, `texturesQuickFirst`): Play's first draw and the voxel world page are unchanged. The
  manifest round trip at 4,095 materials is project-model's capture and read (12,285 rows), not 4,095 commands over
  HTTP (the 4,095-material bench world is 49h-s's). Default chosen, owner to confirm.
- 2026-12-05 (lead): 49h.2a's first commits (16bb16b9, 76c6d49b: the residency policy, the pool budget, the pool) kept
  on branch `phase-49h-s-start` and reverted on `phase-49h-a` (5e5323dc, 16c90f50), not rewritten; 49h-s starts from
  them. The heightmap crash placed in 49h-a as 49h.11 (D1050). Default chosen, owner to confirm.
- 49h.3 (agent): the 16 textures from D-D's moves, no other: tables read by index are read-only storage buffers in
  the fragment stage (three 0.187 binds them there on WebGPU, checked first; none counts as a sampled texture): the
  material table with the crack maps after it in one buffer (D-D's "cracks merged into the material table"), and the
  light clusters' lists (`LIGHT_PATH_TEXTURE_UNITS` 3 → 2); a fragment stage's storage buffers bounded by WebGPU's
  default 8 in the same test. See-through's cell mask and cut columns one 3D texture (the columns in slices after the
  cells'). The far shade takes no clustered local light (its local-light mode `none`: its hits lie past the near
  rings, beyond a local light's reach), as it takes no volume read. The far shade's page tables were not packed: the
  shade reads `pages` alone (`pageBounds` only in the visibility march), so the pack frees nothing there. The light
  tables (the LTC tables and the cookie atlas, filtered) stay a texture. Default chosen, owner to confirm.
- 49h.3 (agent, D699): the texture-unit guard asks a draw's own material first every draw and draws the fallback in
  its place only while its program is refused, so the fallback ends when the program fits again (three builds a new
  program); a material may name its own fallback (`TEXTURE_UNIT_FALLBACK_KEY`): the voxel surface's is a flat program
  of each pixel's two materials' table colours read from the grid alone; any other material falls back to a plain copy
  in its own base colour (a white-tinted textured material still falls back white: none of the voxel programs today).
  The WebGL 2 tests of the clusters' reads removed (owner 2026-11-25). Default chosen, owner to confirm.
- 49h.4 (agent): E92 did not reproduce on 49h-a, so nothing in the merger changed; the count `viewDrawn` (merged
  cells whose view draw holds triangles; a cell not culled for the view counts as drawn) stands beside `cells` in
  Play's diagnostics. L48 is a run of its own (`staticProps`), so the cover run's stand pictures (L27, L28) keep their
  look; its props are stamped (the stand's materials' way, voxel ids 206 and 207) and draw one textured project
  material, and the run reads the far cache after its undo (after one run it was current again within about two
  minutes; after the trace's four runs back to back, about 25 min). Default chosen, owner to confirm.
- 49h-a close (independent review, a fresh read-only agent at ef8683b0): 4 MUST, 7 SHOULD, 4 NOTE; no runtime →
  editor import, no file past 2,000 lines, no history comments, no new per-project cap. Findings and what was done:
  §9 "Close fixes (49h-a)". Not seen in any picture (the owner's eyes): cracks from the storage buffer, D699's flat
  fallback, the Scene view's textured voxels through the map route, a flat layer, a no-alpha albedo at mid height.
- 49h-a close (agent): a change that lists no chunks but `reread: 'box'` crosses the Play bridge as it is (not as
  `whole`): Play reads again what it holds in the box, and every plant tile it holds (the Scene view the same). Default
  chosen, owner to confirm.
- 49h-a close (agent): eviction: a build removes only the voxel arrays of before (the assembled arrays that were cut
  into mip parts; no slot array is now), never "every array this build did not ship"; a list's older generation (the
  same textures, one replaced by a new version) leaves as its next is assembled unless another list holds it (known
  per backend run: a generation made before a restart stays). Supersedes 49h.1's eviction entry. Default chosen,
  owner to confirm.
- 49h-a close (agent): the Scene view's quick first draw removed (the map route answers whole files, so the quick
  array waited for every whole file and the level's array fetched each again); it needs a head-part route (noted for
  after). Supersedes that part of 49h.1r's entry. Default chosen, owner to confirm.
- 49h-a close (agent): one Problems line for a voxel set texture that is not a single-image KTX2: the backend's set
  check (a material and texture); Play's start and page add none for it (the page names only an unreadable file or
  another GPU format). The set check runs on material changes, and on asset changes only while a set is bound. One
  size a map is one helper (`voxelMapSize`: most files, then the larger area, width, height). Default chosen, owner
  to confirm.

- 49h.2a (agents, as built on `phase-49h-s`; the slot size and count superseded by the slot-edge entry below, Play's
  sizing by the 49h-s close's): the pool's budget a memory-table entry `voxelMaterials` (gpu: low and
  medium 1,024 MiB, high 2,048 MiB), its slot one construction tile at the level's texel density (2048² at low and
  medium, 4096² at high: 64 / 64 / 32 slots, counted at a byte a texel), at most the device's array layers (256); the
  arrays start at 4 layers and double by GPU copy as slots fill, so a world of few materials holds few slots' bytes.
  Files laid by their size, no tiling or re-encode: a larger file gives its slot its levels from the slot's size down,
  a smaller one stops at its own (the table's detail limit); one GPU format a map (the first file's), another refused
  `format`; a file not square with a power-of-two side refused `shape` (named in Problems, not refused at binding: a
  binding rule would be a validated field, an owner stop). Table value slot + 1024 × the detail limit (+ a quarter for
  an albedo with no height), −1 none or not resident; normal and ORM slots and each side's albedo mean in their own
  table blocks (10 blocks). Ranking by distance from the eye's path over 1 s ahead; near = 64 m (the ready flag and
  the overflow count); eviction the least recently wanted, never one wanted now; 4 loads in flight; retry 1 s
  doubling to 30 s; 4 MiB of level writes a frame (at least one). Default chosen, owner to confirm.
- 49h.2a (agent, the lead's default for D-C's means): every albedo a material names has its mean at once, without a
  slot: the file's head part (header and the levels of 128² and below) read once a session, transcoded to plain RGBA
  by a second KTX2 loader of one worker (the page's shared loader keeps the GPU format its uploads need; three logs one
  "multiple loaders" warning), averaged on the CPU: the colour at the ≤ 16² level, the glow share (colour × the ORM's
  A) at the 128² level, as the light volume's GPU pass read them from the arrays before (that pass is removed). No
  slot measure refines it (the file's own levels are the same texels). A pair whose ORM does not read keeps a mask of
  1. The editor's views and the voxel world page read whole files for it (no head-part route there; noted for after).
  The volume's bounce colours are given again at most once a second while means arrive (each relights every brick).
  Default chosen, owner to confirm.
- 49h.2a (agent): the ready flag a scene waits for (`nearSettled`) includes the pool: false until the pool is made and
  has looked at a frame's near textures; a near texture settles resident at its finest level, refused, waiting a
  retry, or past a full pool's slots with its mean known. The runtime's wait reason reads "the light round the camera
  and its near textures". Problems: `voxel_map_refused` once a (map, texture) with why, `voxel_pool_full` once a page
  with the count. The one-size rule is gone (`voxelMapSize` and the set check's size line). Default chosen, owner to
  confirm.
- 49h.2a (agent, the lead's defaults; run-time only, nothing stored): the slots' edge is the largest edge of the files
  the pool has opened (the means open every named albedo's head first; a slot load opens its own), rounded to a power
  of two, at most the level's (a construction tile at its texel density), one edge for the three maps (the shader
  measures every read's level in one edge; a map of smaller files leaves its slots' finest levels unwritten). Until a
  file is opened the slots are counted at the level's edge (the fewest); the first file's edge grows them in place; a
  larger file later makes the three arrays again at its edge, every slot refilled smallest levels first. The slot count
  is the tier's `voxelMaterials` memory over a set's bytes at that edge, at most 256 (the town's 1024² files: 256
  slots, 33.6 MB of arrays for its 6 sets; 16² bench files: 256 slots, 0.28 MB). Means are read 16 at a time
  (`MEANS_IN_FLIGHT`; the one RGBA worker bounds them at about 120 a second, 4 gave about 100), the drawn chunks'
  albedos first in the residency's ranking (nearest first), the rest in the order asked; until a texture's mean is
  read its material draws colour × tint × a neutral mid grey (`MEAN_UNKNOWN`, sRGB 128, linear 0.216), never white (a
  side with no set keeps white: its look's colour). Default chosen, owner to confirm.

- 49h-s close review (an independent agent, read only, at 8f4271cd; `~/.cache/thirdlight-phase49h/work/close-s/review.md`):
  1 MUST, 7 SHOULD, 6 NOTE; clean on imports, sizes, history comments, caps, the pool's keying and stored fields.
  Fixed: MUST 1 (means without an array), SHOULD 2–6, 8, NOTE 13, 14 (§9 "Close fixes (49h-s)"); SHOULD 7 tried and
  reverted (D1052 open); NOTES 9–12 noted for after in the roadmap. Owner items: streaming-in seen in motion, D1052,
  the near GPU share at low, the defaults below.
- 49h-s close (agent, run-time only, nothing stored): a texture a host never lists (Play's build left it out; the
  editor's map route answers 4xx) is answered `unlisted`: refused at once (`missing`), drawn flat (mean white), never
  fetched again, named where it was left out, not by the pool (in the editor a texture imported as KTX2 after that is
  drawn once the view opens again). Play sizes the slots from the build's map rows before the first write and never
  makes them again in a Play (a larger file is laid in from its level of the slots' size); the editor's views keep
  sizing from the files opened and may remake. A load with no progress for 30 s is let go and retried after the back-off
  (`VOXEL_LOAD_STALL_MS`, counted as `stalls`). The table rewrites only the ids whose values changed and sends their
  six entry ranges; a map with no array writes no layer. The half-level margin in `limitedGrad` (SHOULD 7) was tried
  and reverted: the specks stayed. The second KTX2 loader's warning stays (r187 has no option to silence it; the
  upgrade checklist says it is expected). Default chosen, owner to confirm.

- 49h.5 (agent, run-time only, nothing stored): a cover rule's point atlas starts at one block (256 points), doubles
  when a set does not fit and packs down to the power of two its sets need once they fill a quarter of it or less
  (the texture's row is one block wide until four blocks); the instance pools' limit is the device's
  `maxStorageBufferBindingSize` (and `maxBufferSize`) over a copy's 64 matrix bytes; a copy set asked past it is not
  drawn by the table (retried each frame it is shown), an instanced draw is drawn whole, a draw tested whole is not
  tested; each named once (`copy_pool_limit`, `poolRefused`). GPU errors: `uncapturederror` on the probed device beside
  three's handler, each new message one `gpu_error` Problem; a capture is refused for 2 frames after the newest error
  (`GPU_ERROR_CAPTURE_FRAMES`); blank = every sampled pixel (16² copy) transparent or plain white (one other colour, a
  fade to black, is a picture). Effects: 4 new plays a frame (`EFFECT_PLAY_BUILDS_PER_FRAME`, a play not from the
  pool), the rest wait in order; the watchdog: 2 s (`FRAME_STALL_MS`), a slow frame named by its span of most own
  time, a stop by the open spans or "between frames", one `frame_stalled` Problem a phase, a diagnostics section
  `watchdog`. Default chosen, owner to confirm.

- 49h.6 (agent, run-time only, nothing stored): an effect's texture or model found as every page reader finds an
  asset (the start's rows, then the catalog's `lookup`); one not found, read or decoded draws as before (untextured,
  white; mesh shapes nothing) and is one Problems line (`effect_asset_missing`). A first stamp's colour a material
  slot: the asset's mapping (its name, else `*`) to a project material: its colour × its `map`'s mean; else the texture
  asset its image was extracted into × the file's factor; else the file's own image (a graph material reads its
  shader part's colour and map). Kit glow: the material's `emissive` × `emissiveIntensity` masked by the ORM's alpha
  (a GLB look: its emissive factor only when it has no emissive image); the key holds both. The cell tint: a piece's
  colour × its cell material's table colour (block 0; material 0 untinted), the cell id riding with the wetness in one
  float (wetness + 2 × id), one tinted copy a piece material a surface. The template: `--material` (or `tl_kit`'s
  `material`) writes format 2, else 1. D1051: the surface cache's lookup and the decals' data read-only storage
  buffers (no other move). Pictures: E28/E29 change the kit before the editor opens (a Scene view keeps a piece's
  built look), E22 the day picture beside E29. Default chosen, owner to confirm.
- 49h.6 (agent, q5's look change): the town's kits take their materials' colours: the stone kit on brick (`#d08a70`)
  reads brick red (the window frames and corner strips white before: L12, L47, L48 seen), the log kit on plank
  (`#e8d8c0`) a shade warmer; kits on white materials (stone, timber) unchanged. Default chosen, owner to confirm.
- 49h.7 (agent, answers and tool parameters, nothing a project stores): `uiValues` takes 1-16 top-level view model
  keys (64 characters each), no dotted paths; the asked values are kept whole and the rest of the observation is
  trimmed round them, the largest asked value left out (`too_large`) only when it alone passes the room beside the
  header. A dropped opening `prop` is a warning (`opening_prop_dropped` in a new optional `warnings` list on a
  command's answer), never a refusal (a refusal is a validation change: the owner's). MCP `tl_command` adds
  `nextExpectedRevision` (stepRevision, else revision; none for a voxel world op, whose revision is its world's);
  `revision` keeps its meaning. A Play lost to a restart: the backend writes its live plays' ids to
  `<dataRoot>/.live-plays.json` (the backend's own run-time state, never a project's) whenever one starts, is
  presented or ends (a kill leaves it as it was); the next run reads it once, empties it and answers those ids
  `play_ended` (a new error code, 404, `ended {reason: backend_restart, presented, at}`) for an hour, as long as an
  ended play's record is kept; other ended plays keep `play_not_found`. Default chosen, owner to confirm.

- 49h.8 (agent, run time only, nothing stored or cached on disk changed): the far glow is the light volume's one value
  a material (`volumeLookGlow`, glow × the mean of what its glow draws; one value for every wetness of a word), taken
  at each far palette draw and again when the texture means arrive. Coarse bricks: a fifth baked byte in a separate r8
  store (a fifth channel is not a texture format) holding the glow over the sample's far colour (the channels' sums,
  square-root coded, at most 16 ×, a glow too dim for a step kept at 1), drawn as the filtered colour × the filtered
  ratio, so a coarse glow has its surface colour's hue and spreads about one sample as the colours do; fine bricks and
  the far meshes read their words' glow from a read-only storage buffer (4,096 vec4, 64 KiB a far view). The far
  shade binds 16 textures (was 15) and 2 storage buffers; the far budget (`FAR_GPU_BUDGET_BYTES_BY_TIER`, 384 MiB)
  kept: the town at low holds about 95 MB with it. L55 at 250 m (L16's place): from 600 m and 400 m the glowing roofs
  were under the picture's 5 % voxel share and refused. Default chosen, owner to confirm.
- 49h.9 (agent, within H2 and H3 as worded, add-only in dressing format 1): `area` is the eleventh condition
  (`conditions.area`, named `area` by why-not, checked last), a list of 3D boxes `{grow: inside | outside, min, max}` in
  world metres read at the surface's height, faces in, 1 or 0 (no fade); a point grows where it is in an inside box
  (any, when none is listed) and in no outside box; no box count bound. A bad `piece` is refused by `setDressing`
  (`reference_missing`, the file's pieces named) from the model's current file, only for a (model, piece) the dressing
  did not name before, no Problems line (a re-import without the piece grows nothing of it). A large species' piece is
  stamped alone (cached by digest and piece); its stamp materials stay the model's. A box-only change of a large
  species makes again the tiles of the boxes that came or went; the first inside box or the last one going, the
  material's whole ground. Cover columns are made again whole on any dressing change, as before. Default chosen, owner
  to confirm.
- 49h.10 (agent, within H4 as worded, add-only in project schema 8): the field is the model component's
  `stampNoCollide` (beside `stamp`; true: its cells do not collide; absent or false: as before; `null` clears it). The
  cells left out are the whole prop cells whose middle lies in the object's model's recorded bounds at its world
  transform, grown by half a cell along the box's axes, in the world grid and every structure grid (the cells carry no
  owner, and an export flattens the overlay, so the run time names them by place): another stamped object's cells in
  those bounds pass too; a piece of a model file (no recorded bounds) keeps colliding, with a warning. Read once when
  the object arrives (a static object is not moved while the game runs). The Scene view has no physics: nothing there.
  Default chosen, owner to confirm.

- 49h-b close review (an independent agent, read only, f002b0b9..a4413be7;
  `~/.cache/thirdlight-phase49h/work/close-b/review.md`): 2 MUST, 6 SHOULD, 8 NOTE; clean on formats (H2–H4 as
  worded, add-only, canonicalized), sizes, imports and caps. Fixed: both MUSTs, SHOULD 1–6, the far-shade count, the
  all-white rule (§9 "Close fixes (49h-b)"); NOTES on overlapping worlds, the `.tmp` name, the effects' lookup helper
  noted for after in the roadmap; the owner's items stay on the acceptance page.
- 49h-b close (agent, run-time only, nothing stored): a capture after GPU errors: the first in a run of errors is
  refused (`screenshot_failed`, the frames named); later ones while the same run goes on answer the picture with
  `stale` (why, with the frame numbers; carried by the bridge, the editor's ack and the HTTP answer, bounded at 256
  characters). An all-white frame is blank only while GPU errors are near (chosen over "a frame not drawn", which the
  capture cannot see); all transparent stays blank. A coarse far glow is coded and drawn over the colour with grey
  added up to a channel sum of 3/32 (linear) where the colour is darker, so a black glowing material keeps its glow
  (up to 16 × that floor); a per-channel floor was tried and turned L55's roofs grey-pink (their dark channels × the
  ratio). A stamped object with `stampNoCollide` and no `collider` gets one Problems line
  (`stamp_pass_no_collider`, a check after any change, withdrawn when fixed): a line, not a refusal. The surface
  cache's reading draws get a `surface-table` refresh rule (one full refresh when the lookup's buffer is replaced).
  Default chosen, owner to confirm.

## 8. Progress

| Item | Status |
|---|---|
| 49h.0 | DONE 2026-12-05: three 0.187.0 newest; df 20 G free; slow list 29 files 321 tests green; answer pages for Temporal and Skyforge; voxel texture-unit ratchet test (over 16 today: near surface 18, +decals 20, kit +decals 17, far shade 20); 62 × 2048² bench sets build 1,657 s on 1 encoder thread, cache 254 MB. §9 |
| 49h.1 | DONE 2026-12-05: H1 built: each voxel set's texture one KTX2 a map, made once (KTX2 as stored), encodes started at binding; builds list `voxelMaterialMaps`; pages make arrays from the files (one helper, mip parts); no join, stand-ins gone. 62 × 2048² sets: 1,035 s (was 1,657), 208 MB (was 254). Check GREEN 385 s. §9 |
| 49h.1r | DONE 2026-12-05: voxel sets KTX2 only (a PNG, short chain or array refused at setMaterial); no voxel encode, prefetch or stand-ins; old image sets flat + one Problems line; one size a map, flat layers counted and named; Play flat, export refuses; Scene view quick first draw; no-alpha albedo mid height; bench sets KTX2. Check GREEN 370 s. §9 |
| 49h.3 | DONE 2026-12-05: every voxel program within 16 (near 14, +decals 16, kit 13/15, far 15, liquid 1, gas 2, cover 11; was 18/20/15/17/20/2/3/13): see-through one 3D texture, table + cracks and cluster lists read-only storage buffers, far shade without local lights; test a bound; D699 fallback per draw, the surface's flat table colours; L47 new. Check GREEN 398 s. §9 |
| 49h.4 | DONE 2026-12-05: E92 not reproduced on 49h-a (merger under the real view culler, authored LOD switch, Play pictures of Static props); 49f-c count: Static's surface-cache read put textured/trim past 16 with see-through (fits now, D1051 with decals), guard falls back plain, so not shown as the cause; `viewDrawn`; L48. §9 |
| 49h.7a | DONE 2026-12-05: `tools/start.mjs` exits 128 + the signal when the backend dies by one it did not forward (SIGKILL 137), 0 for a forwarded stop; the wrapper logs the child's end, the backend the signal it closes on and an uncaught error's kind (`uncaughtExceptionMonitor`); wrapper test with real child processes; deployment.md. Check GREEN 394 s. §9 |
| 49h.11 | DONE 2026-12-05: D1050 traced (8 km, 1 m, 0–600 m): the answer, undo step and feed listed every chunk (9.75 M, a 126 MB answer; heap 1,046 MB, 1,285 MB with the undo); now a box and region files (`reread: 'box'`, 340 KB, heap 87 MB, RSS 795 MB, was 2,403); editors re-read the box; HTTP test counts. Check GREEN 394 s. §9 |
| 49h-a close | DONE 2026-12-06: review (4 MUST, 7 SHOULD) fixed; phase run GREEN at cc3fd93d (1,060 files, boot 5, 75/75 pictures, 3,844 s, 11.2 GB); read 51 as before, 21 expected, L33 = main's own look; memory per tier in §9; acceptance-49h-a on the review page with 49g (49f-c archived); merged and deployed |
| 49h.2a | DONE 2026-12-06: pool by (map, texture), slots at the largest file's size within the tier's memory (town 33.6 MB, was 134), smallest mips first, means nearest first (grey, never white), ready flag, Problems through Play's log, one path; 150 m/s run on 4,095 materials: 0 overflow, 5.1 s of 27.6 with a miss; L2, L12, L47 as before, L49–L53 new; D1052 specks. §9 |
| 49h-s close | DONE 2026-12-06: review fixed; first run RED (slow test, fixed in the test) and its pictures specky (D1052 guard); final run GREEN at f1dde643 (1,062 files, boot 5, 80/80 pictures, 3,488 s); read 0 wrong; acceptance-49h-s on the review page with 49h-a (49g archived); merged and deployed |
| 49h.5 | DONE 2026-12-06: cover atlases from one block, grown and packed down; pools refused past the binding limit (copy_pool_limit); GPU errors counted (gpu_error); captures refused after GPU errors or blank; 4 new effect plays a frame; frame watchdog (frame_stalled). Bench, low, 20 species, 19 fires: 34,304 places for 8,050 plants, no hang or GPU error. E103 not found. Check GREEN 378 s. §9 |
| 49h.6 | DONE 2026-12-06: effect assets found in the catalog (effect_asset_missing); stamp colours from mapped material or extracted texture means (white before); kit glow (emissive × ORM alpha, no texture more); pieces tinted by their cell material (table); template kit format 2 + material; D1051 fixed (cache lookup, decal data storage: 18 → 16); L54, E28, E29 new. Check GREEN 372 s. §9 |
| 49h.7 | DONE 2026-12-06: uiValues on tl_game_observe/observe (keys whole, the rest trimmed round them, valuesLeftOut); a dropped opening prop warns opening_prop_dropped, documented as a portal child's id; stepRevision documented, tl_command answers nextExpectedRevision; a Play lost to a restart answers play_ended (.live-plays.json); E93's test passes, no fix. Check GREEN 374 s. §9 |
| 49h.8 | DONE 2026-12-06: far glow: glow palette by material (the volume's rule) drawn unlit by fine bricks and far meshes (storage buffer), coarse bricks baking a glow byte beside their colours (r8 store); far shade 16 textures, 2 buffers; far GPU bytes 80.6 → 95.0 MB (town, low), far pass 3.62 → 3.42 ms; L55 new, L4, L16, L17, L45 as before. Check GREEN 378 s. §9 |
| 49h.9 | DONE 2026-12-06: H2 `piece` (refused when the file lacks it, reference_missing; large class stamps that piece; card lists the file's pieces) and H3 `area` boxes (11th condition, inside/outside, why-not `area`; a box-only change remakes only its tiles: 1 of 2 in the HTTP test); card edits boxes; L56 new, L25, L26 as before. Check GREEN (--failed 35 s). §9 |
| 49h.10 | DONE 2026-12-06: H4 as the model's `stampNoCollide` (add-only; null clears; same value no_change); the collision derive leaves out whole prop cells in the object's model bounds (run-time boxes, world and structure grids); walk graph, light, far, cover unchanged; inspector switch. Rapier + streamer bench. Check RED 381 s (script pin), fixed, --failed GREEN 33 s. §9 |
| 49h-b close | IN PROGRESS 2026-12-06: review done (2 MUST, 6 SHOULD, 8 NOTE); fixes: checklist row, ids out, turned-deck cell test, stamp_pass_no_collider, stale captures, dark far glow floor, lookup refresh rule, L54 build facts (texture a start row), far-shade count; L54, L55 as before; check RED 394 s (socket resets), resend fixed, --failed GREEN 54 s; phase run next. §9 |

## 9. Results

### 49h.0

Run 2026-12-05 15:41–16:45 UTC on this host, branch `phase-49h-a` (from 5daab3d3). Work folder
`~/.cache/thirdlight-phase49h/work/49h.0/` (logs, `build-62.json`, `progress.txt`).

**three.js.** No release newer than the pinned 0.187.0: npm's `latest` is 0.187.0, the version every package pins.
Nothing to assess against `docs/three-upgrade-checklist.md`; three stays at 0.187.0.

**Disk.** `df -h /` at the start: 63 G, 41 G used, 20 G free (67 %). After the bench below: 19 G free.

**Slow list** (`tests/slow-unit-files.json`, 29 files), run once in two parts as 49g.0 did, each in a 10 G scope,
6 workers, `TL_UNIT_SET=slow`: part 1 (far-world, stream-levels, derived, voxel-fluid-formats, stream-speed,
collision: 6 files, 77 tests) GREEN 196 s; part 2 (the other 23 files, 244 tests) GREEN 145 s. Whole list 29 files,
321 tests, green, 341 s. No red.

**Answer pages.** `docs/requests/temporal-2026-12-05.md` and `docs/requests/skyforge-tactics-2026-12-05.md` (§2e: fixed
on main with their commits, not the engine's, what 49h-a and 49h-b build by item, the game's own rechecks; Skyforge
asked to re-file E1–E76 against main).

**Texture units of the voxel programs** (`packages/three-adapter/src/voxel-texture-units.test.ts`). Each program is
drawn by its real view over a real derive (a chunk of ground, a stone wall with a kit, a water pool and a box of mist
through `WORLD_RULES`; a far node's bricks through `VoxelFarView` on a WebGPU-like uploader), built by three with no
GPU and counted from its bindings per stage as the texture-unit guard counts a pipeline's (the guard's counting is now
`stageTexturesOf` in `texture-unit-guard.ts`; `stageTexturesOfMesh` in `test-wgsl.ts`). The worst scene
(`test-worst-scene.ts`, now shared with `lit-texture-units.test.ts`): the sun's shadow with contact shadows and the
sun field's march, the light volume, the clusters (layered, area lights, shadows, cookies), AO and reflections with
their histories, the probes, the environment map, see-through armed (its cell mask and cut columns in every program),
and projected decals on the programs decals reach. Sampled textures, vertex / fragment stage:

| Program | Vertex | Fragment |
|---|---|---|
| near surface (texture sets) | 1 | **18** |
| near surface + decals | 1 | **20** |
| kit pieces (a textured kit material: colour, normal, ORM) | 1 | 15 |
| kit pieces + decals | 1 | **17** |
| liquid (the fluid look at the high tier's terms) | 0 | 2 |
| gas | 1 | 3 |
| far shade | 0 | **20** |
| ground cover (a foliage species at the cover's points) | 8 | 13 |

The test is a ratchet: a program at or under 16 must stay there; the four over today are listed with their counts
(`OVER_TODAY`), may not grow, and the test asks for an entry's removal once its program fits (49h.2b brings the near
surface and kit pieces within 16, 49h.3 the far shade and every other). Not built separately: the cover's row path
(cover-rows.ts draws the same material through instance rows, storage buffers rather than textures, so its fragment
stage is the one counted here); the indoor stand-in light (only where no volume is drawn: it replaces the volume's two
reads, never adds to them). The liquid's look without a material library is the high tier's.

**The before: 62 voxel texture sets at 2048².** A neutral bench project `bench-sets-62` on staging (its data root
`~/thirdlight-staging-p45`), made by `node tools/voxel-bench/run.mjs many-sets generate|bind|build` (parametric:
`--materials`, `--size`, `--seed`; seed 1): 62 materials, each its own albedo-with-height, normal and ORM PNG at
2048² (186 files, 244 MB), imported as they are (`importAssets`) and bound as voxel ids 1–62 (`setMaterial`, wall
sets). Staging ran under an 8 G cap, the production service's (`TL_STAGING_MEM=8G`): `ktx2EncoderThreads` gives **1
encoder thread** there (8 GiB / 4 / 1.25 GiB). The three arrays were asked for at once as a build asks
(`POST …/content/textures/slots`, the closure's lists: albedo colour with height, normal, ORM data):

- **First build: 1,657 s (27.6 min)**, 15:54:48–16:22:25, every array 200, all three finishing within 5 s of each
  other (one encoder thread interleaving 186 layer encodes, about 8.9 s a layer). Arrays: albedo 63.9 MB, normal
  132.4 MB, ORM 66.3 MB. The first client stopped at fetch's 5-minute header wait; the backend went on (an assembly
  is shared), and a second client joined it at 16:00:16 and got the answers: the time is from the first request.
- **Peak memory** of the staging unit: 2.23 GB (MemoryPeak, the import and the build).
- **Import cache after the build**: 254 MB (`du`, the three whole arrays). A Play or export then cuts each into mip
  parts in the cache too (not run here), which the survey measured as about twice.
- Compared with Temporal's case (ETC1S albedo KTX2s, UASTC normal and ORM): here every map is a PNG, so all three
  arrays are encoded layer by layer; in Temporal's only the albedo was (about 11 min). This is the bench's worst case.
- **Play start**: not measured on its own. A Play does not wait for the arrays: it draws stand-ins and asks for them
  in the background (`closure-texture-slots.ts` `arrayOf`), so the wait a game sees is this build.
- **64+ sets refused?** Not tried (a 65-layer array is another 11 min or more of encoding past this measurement's
  bound). From the code (`ktx2-container.ts`): 2048² UASTC is 4 MiB a layer in its largest level, so 64 layers make
  exactly the 256 MiB `KTX2_JOIN_LEVEL_BYTES_MAX` and are joined; the 65th is refused, and the array fails whole.
- Not alone: two runs of the new unit test (8–9 s each) and a type check ran beside the encode; the encoder is one
  thread on a 16-thread host. Recorded, never a bound.
- The bench project and its cache stay on staging for 49h.1 and 49h.2a (delete `projects/bench-sets-62` when done).

**Near pictures for later items.** 49g's pack `~/.cache/thirdlight-pictures/gate-phase-20261205-050956/` is present
(73 pictures, every one settled). Near and town ids there, all at low on the 8 km town: L1–L4, L6, L7, L9–L13, L19–L22
and L42–L46 (the light volume), and the screens E22–E26 (kit material, seams, see-through). No new picture run.

### 49h.1

Run 2026-12-05 16:38–18:20 UTC (two agents: the first to 8f4daa07, the second from there), branch `phase-49h-a`.
Work folder `~/.cache/thirdlight-phase49h/work/49h.1/` (`progress.txt`, the bench's `build-62-b.json`, the pictures).

**Built.** H1 as §3 words it, no other format change.
- *Files made once* (backend `voxel-map-files.ts`): each texture a voxel set names becomes one KTX2 a map: a KTX2
  texture as stored (never encoded again), an image encoded once (the albedo given a brightness height when its A
  holds none), cached in the import cache by the texture's digest; the view route `POST …/content/textures/voxel-map`
  answers the same bytes. A write the disk refuses is named in Problems.
- *Started at binding* (the lead's change to the third §7 default; `voxel-map-prefetch.ts`): after a command that can
  name a set, the backend asks in the background for every (map, texture version) its voxel materials name, once a
  run; the command's answer never waits. The first need (a Play, an export, the route) stays the safety.
- *Shipped by material* (exporter `closure-voxel-maps.ts`): the catalog's `voxelMaterialMaps` block (manifest v5,
  add-only) lists a row a (map, texture) with the shipped id `vmap-<digest>`, size, levels, byte length, encoding and
  the voxel ids; each file ships with its mip parts. No join for voxel sets; `voxelTextures` no longer written. A build
  evicts from the import cache the assembled arrays it did not ship.
- *Arrays made on the page* (three-adapter `voxel-map-arrays.ts`, `voxelMapTextures`; one helper for Play's
  `game-page.ts`, the Scene view's `scene-voxels.ts` and the voxel world page): each layer's file read through its row
  (Play: the catalog's mip parts, only the parts of the levels kept), transcoded alone, its levels laid into one
  compressed array at the smallest layer's size at the level's texel density; a constant or missing layer is a solid
  block of the GPU format (BC7, BC1, BC3, ASTC 4×4, RGBA); every layer resident (49h.2a's pool replaces it). The
  looks ask at the level's density at the next frame (Play and the editor make their draws before their adapter) and
  make the arrays again when the density changes.
- *Gone*: the backend's Play stand-ins for voxel arrays (`standIn`, held previews, `solidKtx2Array`), no caller left.
  The many-sets bench's `build` asks for the map files.

**Shared foundations it sits on.** The content closure (one for Play and export: the files are closure artifacts);
mip parts (`planKtx2Parts`, `buildKtx2Subset`: the files are cut and read as any streamed texture); texture streaming's
source and part reader (`StreamSource`, the catalog's `mipParts`: the page reads only kept levels; the budgeted
streamer itself no longer holds voxel arrays until 49h.2a); the material table (its fourth block of layers, unchanged).

**Tests.** `packages/project-model/src/voxel-material-maps.test.ts` (the block's round trip);
`packages/backend/src/voxel-map-files.test.ts` (real backend, 512 materials: no join, each PNG encoded once since
start, a changed texture alone, a cut build resumes, disk full in Problems); `voxel-map-prefetch.test.ts` (a binding's
answer comes back with the check held, then one encode a map, then the route finds them made: counts);
`tests/voxel-map-arrays.test.ts` (real KTX2s from the backend's encoder, transcoded by three's Basis in Node: layers
of 512² and 256² laid at 256² byte for byte as the files' own levels, the 512² file's level-0 part never read, a lower
density reads the heads alone, constant and missing layers as solid BC7, an odd-format file drawn as its constant);
`voxel-world-looks.test.ts` (asked at the level's density at the frame, made again on a change, the old released);
`play-start.test.ts` and `voxel-world.test.ts` (Play waits for no encode; an export serves the files). Check GREEN at
195dd1d4: 385 s, 1,026 files.

**Numbers (staging, 8 G cap: 1 encoder thread, as 49h.0's before).** `bench-sets-62` (62 × 2048² PNG sets), the
bench's build asking every (map, texture) at once: all files made in **1,035 s** (17:38:11–17:55:26; before: 1,657 s).
166 encodes, not 186: the generator's sets hold 166 distinct images (albedo 62, normal 50, ORM 54) and equal images
share one file. Files in the import cache **207.7 MB** (before: the three arrays 254 MB; those arrays, 262.7 MB, stay
until a build evicts them). Staging's peak memory 1.83 GB (before 2.23 GB). All 186 asked again: 613 ms. One measured
attempt; no perf hunt (better than before).

**Pictures** (`work/49h.1/pictures`, L2 and L12 at low, against 49g's pack). A first take drew every voxel set flat:
the files were made during that Play (its start does not wait, and the page does not take a file made later); a
retake with the files made:
- L2 room with a window. Sees: the plank ceiling, the grey plastered walls and the stone-tile floor textured, the log
  stair, the windows' daylight, the blue box. Wrong: nothing against 49g. Sure: yes (the same picture by eye).
- L12 house from above. Sees: the brick roof textured with its courses, the second house's brick slope, the grass
  ground's texture, the fences. Wrong: 49g's picture has a white pool at the left that this one has not (staging's
  state between the two runs, not a texture). Sure: the textures yes; the pool's cause not checked.

### 49h.1r

Run 2026-12-05 from 18:30 UTC, branch `phase-49h-a` (from 906fce14). Work folder
`~/.cache/thirdlight-phase49h/work/49h.1r/`.

**D-A's checks, reported before building** (read only: the Studio's code in `~/projects/art-factory` at cad6ca9, this
repo's packs, templates, bench tools and tests).
1. *The Studio exports KTX2 with a full mip chain and height in the albedo's alpha today, from the Texture Designer
   only.* `render_texture` with `packing: "thirdlight"` and `ktx2: true` (`studio/service/texdesign/packing.py`
   `THIRDLIGHT`) writes `{name}_albedo_height` as an ETC1S KTX2 with linear height in A (clamped to at least 1/255 so
   the encoder keeps the colour), `{name}_normal` and `{name}_orm` as UASTC (RDO, zstd); every file gets its whole
   chain down to 1×1 (`mip_chain`, made from float values, wrapped, normals renormalised; `ktx create --levels N`).
   It needs KTX-Software's `ktx` on the designer's host (`ktx_available()`). An image made by the generators
   (`generate_image`, `edit_image`) leaves only as PNG or lossless WebP (`export_image`): such a set has to go through
   the Texture Designer (or a person's own `ktx create`/`toktx`) to become KTX2.
2. *No engine-owned set that ships is an image.* The 3D starter's voxel materials (`templates/starter-3d/setup/pack.json`:
   grass, gravel) bind no texture set (flat colours); `applySurfacePreset` copies one of three colour rows onto an
   object's `surface` (`SURFACE_PRESETS`: no textures, and it binds no voxel set: nothing to refuse there); the Basic
   Kit's textures are KTX2 already and none is a voxel set. Images to replace: the bench generators
   (`tools/voxel-bench/textures-cli.ts --import`, the town's six placeholder sets on staging; `many-sets-cli.ts`, the
   62-set bench) and the test fixtures that bind PNG sets over HTTP (`voxel-map-files.test.ts`,
   `voxel-map-prefetch.test.ts`, `tests/integration/play-start`, `tests/integration/voxel-world`). Tests that build
   an array from encoder output with no binding (`tests/voxel-texture-residency.test.ts`,
   `tests/voxel-map-arrays.test.ts`) prepare fixtures, not bindings.
3. *A KTX2 albedo with no alpha.* Basis keeps whether a file has alpha in its DFD (ETC1S: a second slice, the alpha
   one; UASTC: the RGBA channel id); transcoded without it, A reads 1.0, the top of the height, so such a material
   wins every height blend against its neighbours. A transcoded block's alpha cannot be rewritten (BC7's opaque modes
   have none), so a mid height needs the page to know the layer has none and the shader to read 0.5 for it: derived
   from the file, nothing stored (the lead's default).

**Built** (commits 2c75fba8 … 5440bfd4 on `phase-49h-a`). H1 as changed by D-A (§3), no other format change.
- *Refused at binding* (commands `material-ops.ts`, project-model `voxel-set-files.ts`): `setMaterial` refuses a set
  naming a texture that is not a single-image KTX2 with its whole mip chain, read from the texture's recorded facts,
  with the reason (`/args/material/voxel/surfaces`: "the albedo texture "x" is a PNG image, not a KTX2; re-import it
  as a single-image KTX2 with every mip level"). Only a (map, texture) new to the material is checked. `setMaterial`
  is the one binder (`applySurfacePreset` copies colour rows; there is no `batch` op).
- *Removed*: the image encode and the brightness height in `voxel-map-files.ts` (it now reads a stored file's header:
  size, levels, encoding, or why it is no voxel map); `voxel-map-prefetch.ts` and its wiring (archived with its test
  in `archive/removed-49h-1r/`); Play's `textureStandIns`, `slotStandIns`, `noWait`/`pending`; the manifest's
  `voxelTextures` block; `textureStandIns` in the MCP tool docs.
- *Old projects* (backend `voxel-set-problems.ts`): a set naming an image (or a texture imported again as one) keeps
  its data, draws flat and has one Problems line a material and texture (`voxel_texture_not_ktx2`), withdrawn once
  the texture is a KTX2 again; checked at the load and after changes. No converter.
- *Play and export* (exporter `closure-voxel-maps.ts`): Play leaves a texture that cannot ship out of the build and
  names it (`voxel_map_flat`); only an export refuses (`export_scene_invalid`).
- *The page* (three-adapter `voxel-map-arrays.ts`): one size a map until 49h-s (the size most files have, a tie the
  larger; the backend names the others in Problems by the same rule, the manual says so again); a layer missing, of
  another size, unreadable or of another GPU format is flat, listed with why, counted in the worlds' stats
  (`textureFlat`) and in Play named once a map and list (`voxel_<map>_flat`). The Scene view's first arrays come from
  the files' smallest levels (16 texels a metre), the level's following (`texturesQuickFirst`); the voxel world page is
  unchanged (noted for after). A KTX2 albedo with no alpha in its DFD reads mid height (§7).
- *Bench and staging*: `texture-sets-ktx2.ts` makes the placeholder sets KTX2 once; `textures --import` and
  `many-sets generate` write KTX2. Staging's town (`voxel-slice`) was given KTX2 sets with `textures --import 1024` (18
  files encoded in 101 s, 9.5 MB; its 12 voxel materials rebound to them; the old PNG assets stay in the project,
  unbound). `bench-sets-62` still binds its PNG sets (now flat; regenerate with `many-sets generate` when 49h-s needs
  it).

**Tests.** `packages/backend/src/voxel-map-files.test.ts` (rewritten, real backend over HTTP: a PNG, a KTX2 with 1 of 5
levels and a 2-layer KTX2 array refused at binding with the reason; a KTX2 set shipped by the export byte for byte;
a set whose texture became a PNG opens with its data, one Problems line, the export refuses naming it, a KTX2 again
withdraws the line); `tests/integration/play-start/play-start.test.ts` (a Play ships the KTX2 sets byte for byte and
leaves the PNG one out with one `voxel_map_flat` line; the build held by a hook, not by time, so the progress
readings are checked every run); `tests/integration/voxel-world/voxel-world.test.ts` (fixtures KTX2; the files the
export ships are the imported ones byte for byte; the opaque albedo ships opaque);
`packages/project-model/src/voxel-material-maps.test.ts` (the round trip at 4,095 materials, 12,285 rows);
`packages/project-model/src/voxel-set-files.test.ts` (refusals and Problems entries, one size a map);
`tests/voxel-map-arrays.test.ts` (one size a map, flat reasons, the DFD's alpha, the marked layer);
`packages/three-adapter/src/voxel-world-looks.test.ts` (the quick first draw replaced by the level's). Archived:
`voxel-map-prefetch.test.ts`. The slow-list file the shader change reaches (`voxel-light-volume-glow.test.ts`) run
once: 16 green. Check GREEN at 5440bfd4: 370 s, 1,026 files, boot 5 (an earlier check at 4ba01854 was red on the
generated MCP reference alone: regenerated, `--failed` green in 40 s).

**Pictures** (`work/49h.1r/pictures`, L2 and L12 at low, staging's town with its KTX2 sets, against 49g's pack):
- L2 room with a window. Sees: the plank ceiling, the grey plastered walls and the stone-tile floor textured, the log
  stair, the windows, the blue box. Wrong: nothing against 49g. Sure: yes.
- L12 house from above. Sees: the brick roof with its courses, the second house's slope, the grass ground textured,
  the fences. Wrong: 49g's white pool at the left (the bench fog bank, made only in the full day run) is absent, as
  expected; the grass reads a shade paler by eye (cause not checked). Sure: the textures yes.
- Not seen in a picture: an albedo with no alpha (none in the town), a flat layer, the Scene view's quick first draw.

### 49h.3

Run 2026-12-05 from 19:40 UTC, branch `phase-49h-a` (from 7116bbb2). Work folder
`~/.cache/thirdlight-phase49h/work/49h.3/`.

**The binding names first** (the count test prints each program's sampled fragment textures,
`fragmentTextureNamesOf`; told apart by kind, size and data type). Before, at 7116bbb2, under the worst scene:
- *near surface (18)*: see-through cut columns (2D 128×512), see-through cell mask (3D 48×48×192), the voxel grid (3D
  136³), the material table (64×320 float), the three set arrays (albedo, normal, ORM), the crack maps (array 512²),
  three's BRDF table (DFG_LUT), the sun's shadow map, the AO/reflections history (array), the light clusters' lists
  (1024 × n u32), the light tables (LTC 128×64), the local-light shadow atlas (depth), the probes' lookup (1024 × n
  float), the probe atlas (3D), the light volume's pool and index. With decals (20): the decal records and the decal
  pages besides.
- *kit pieces (15; + decals 17)*: the two see-through textures, the kit material's colour, normal and ORM, then the
  lit set from DFG_LUT on (as the near surface's, without the voxel grid, table, sets and cracks).
- *far shade (20)*: the sun field's shade lines, the visibility target, the brick pages (3D 16³), the distance and
  colour bricks (3D 36³ each), the material table, the three set arrays, the near cover (3D), the two see-through
  textures, DFG_LUT, the sun's shadow map, the AO/reflections history, the clusters' lists, the light tables, the
  shadow atlas, the probes' lookup and atlas. The page bounds are not read by the shade (only by the visibility march).
- *liquid (2)*: the two see-through textures. *gas (3)*: the two see-through textures and the scene depth.
  *ground cover (13)*: the two see-through textures, the species' map, then the lit set from DFG_LUT on.

**Three's storage buffers in a fragment stage, checked first.** A tiny build (WGSL, no GPU, the worst scene): a
`MeshStandardNodeMaterial` whose colour reads `storage(attribute, 'vec4', n).toReadOnly().element(i)` binds a
`NodeStorageBuffer` with visibility 2 (the fragment stage alone), `var<storage, read>`, an unsized array, and no
sampled texture: three 0.187 builds it on WebGPU and it does not count against the 16. A buffer swapped on the node
(a grown table) is bound again: three's `Bindings` compares the binding's attribute each draw and makes the bind
group again. A stage's storage buffers are bounded by WebGPU's default 8 (`STAGE_STORAGE_BUFFERS`).

**The moves, smallest first, recounted after each** (fragment stage, under the worst scene; near / near + decals /
kit / kit + decals / far shade / liquid / gas / ground cover):

| Step | Counts |
|---|---|
| before (7116bbb2) | 18 / 20 / 15 / 17 / 20 / 2 / 3 / 13 |
| 1. see-through's cell mask and cut columns one 3D texture (48 × 48 × 224: the columns of a slot's 128² band laid through 8 slices after the 192 of cells, read at texel centres) | 17 / 19 / 14 / 16 / 19 / 1 / 2 / 12 |
| 2. + 3a. the material table and the crack maps one read-only storage buffer (`voxel-material-table.ts`: the table's texels as float bits, then each crack layer four bytes a word; one read a crack texel, then its byte) | 15 / 17 / 14 / 16 / 18 / 1 / 2 / 12 |
| 3b. the light clusters' lists a read-only storage buffer (`cluster-gpu.ts`: the frame's written texels sent as one range) | 14 / 16 / 13 / 15 / 17 / 1 / 2 / 11 |
| 4. the far shade out of the clustered local lights (local-light mode `none`: its light tables and shadow atlas gone, and the lists' buffer) | 14 / 16 / 13 / 15 / 15 / 1 / 2 / 11 |
The names after: *near surface (14)*: the see-through texture, the voxel grid, the three set arrays, DFG_LUT, the sun's
shadow map, the AO/reflections history, the light tables, the shadow atlas, the probes' lookup and atlas, the light
volume's pool and index (+ decals: the decal records and pages, 16). *far shade (15)*: the shade lines, the visibility
target, the pages, the distance and colour bricks, the three set arrays, the near cover, the see-through texture,
DFG_LUT, the sun's shadow map, the AO/reflections history, the probes' lookup and atlas.
Storage buffers a fragment stage binds after: near 2 (table, clusters), kit 1, far shade 1 (the table), cover 1,
liquid and gas 0. The far shade's page tables were not packed (the shade reads `pages` alone; §7). Every program is
within 16 with the moves D-D names; no other move was made.

**D699.** The guard asks each draw's own material first, every draw, and draws the fallback in its place only when
that draw's program was refused (`texture-unit-guard.ts`): once the engine's reads that pushed a program over go
(see-through off, another lighting store), three builds the program again and it draws as itself; nothing sticks. A
material names its own fallback with `TEXTURE_UNIT_FALLBACK_KEY`: the voxel surface's (`flatColourProgram`) is each
pixel's two materials' table colours blended as the full program blends them, read from the grid alone (one texture);
other materials fall back to a plain copy in their own base colour, never the default white of an untextured copy.
Today no voxel program goes over, so the fallback is a safety net.

**Tests.** `voxel-texture-units.test.ts` is the bound (`OVER_TODAY` gone): every voxel program, drawn with its object's
local-light variant, ≤ 16 a stage and ≤ 8 storage buffers a fragment stage, the eight programs named; it prints each
program's names. `voxel-material-table.test.ts` (the buffer's layout: table floats as bits, a crack texel's entry,
word and byte as the shader takes it apart, kept through a new crack list; no texture bound); `see-through-cell-mask.test.ts`
(a change sent as the box of cells and the slices of columns it touched; the GPU's bytes equal the mask's);
`texture-unit-guard.test.ts` (a program past the limit draws its own fallback every draw while past, a plain copy
keeps its colour, not white; told once; back to itself when it fits); `voxel-surface.test.ts` (reads and bindings
recounted: grid and pattern arrays only; the flat fallback binds the grid alone); `region-texture.test.ts` (the
clusters' buffer: whole once, then the written texels as one range, made again when the packing grows);
`cluster-lights.test.ts`, `cluster-heat.test.ts` (the lists a storage buffer, no texture unit; their WebGL 2 tests
removed, owner 2026-11-25); `lit-texture-units.test.ts` (the whole budget with the light path in). Slow-list files
the shader change reaches run once: `voxel-light-volume-glow`, `voxel-light-volume-reference`, `kit-pieces`,
`level-materials`: 31 green. Check GREEN 398 s (`gate-check-20261205-203204`), 1,027 files, boot 5.

**Pictures** (`work/49h.3/pictures`, `pictures-st`, `pictures-l4`, at low on staging's town, far cache current r1737,
against 49g's pack; opened each):
- L2 room with a window. Sees: plank ceiling, plastered walls, stone-tile floor textured, the log stair, the windows,
  the blue box. Wrong: nothing against 49g (the grass through the windows a shade paler, known from 49h.1r). Sure: yes.
- L4 street at night (the clustered lamps, near). Sees: the warm lamps' pools on the fronts, the fence and the grass,
  falloff as before. Wrong: nothing against 49g. Sure: yes.
- L5 far view. Sees: the rows of houses textured, the near rings into the far field, the massif. Wrong: the dirt
  patches on the slopes read pinker than 49g's; a build of 7116bbb2 (this item's three-adapter code taken out) draws
  them the same pink (`pictures-before`), so it comes from 49h.1r's KTX2 re-import of the town's sets (the far colour
  is the table colour × the set's mean), not from the moved reads. Sure: yes.
- L12 house from above. Sees: the brick roof's courses, the neighbour's slope, grass, fences. Wrong: nothing (49g's
  fog pool absent and the paler grass, both known). Sure: yes.
- L16 town from 250 m. Sees: the town's houses as the far field draws them, roofs and walls in their colours. Wrong:
  nothing against 49g by eye. Sure: yes.
- L17 town from 600 m. Sees: the town a patch on the landscape, paths, massif. Wrong: the dirt pinker, as L5 (the
  same in the before build). Sure: yes.
- L47 house from above, see-through (new id, E105's case). Sees: a dithered circle through the roof over the subject,
  the upper floor's planks, then the ground floor's stone tiles and the blue box; every surface textured (brick
  courses, grass, fences, the neighbour's walls); nothing white or flat. Wrong: none seen (no baseline). Sure: yes.
- Not in the list: house-above with `--rooms cut-away` (the cut columns' read), the after build and the before build
  (`cutaway-after`, `cutaway-before`): identical by eye, the house cut over the subject's head with a straight edge,
  its tiles and the box shown. Not seen in a picture: cracks (no damaged block on the town), a program falling back.

**Perf** (the near surface's table and the clusters are on its hot path): headroom bench, low, WebGPU, 1280 × 720,
at the 30 Hz cap, staging 6G, each in a 10G scope, once each. Before (a build of 7116bbb2's three-adapter, load 6.3):
GPU frame 15.91 ms, near 2.81 ms (spread 0.26), far 3.58 ms; page heap 639 MiB, GPU 969 MiB. After (load 7.4): GPU
frame 5.89 ms (the ballast's resolution 0.52 ms), near 2.21 ms (spread 0.51), far 3.13 ms; page heap 630 MiB, GPU
950 MiB. No slowdown seen; the frame's difference is within this shared host's noise (49g's phase run read 11.06 ms
at its close). Recorded, never a bound.

### 49h.4

Run 2026-12-05 20:40–21:45 UTC on this host, branch `phase-49h-a` (from 5d98cbdb). Work
folder `~/.cache/thirdlight-phase49h/work/49h.4`. E92 traced within its bound; **the cause was not found: E92 did not
reproduce on 49h-a**, so nothing was fixed in the merger.

**Trace (what was ruled out).**
- The merger and the view's cull: `static-merge-view.test.ts` drives the batcher with `merging: 'load'` and the real
  `ViewCuller` through Play's frame order (the camera brain's pose without matrices, the projection, the batcher's
  matrix update, the cull, then the draw with the renderer's camera update and the upscale's sub-pixel view offset),
  three Static models of several parts in one material each, over six frames and a turn away and back: each model's
  parts are one merged cell, the view's draw covers exactly the index entries of the members in view (the model
  behind the eye 0), every shadow pass draws all of them. It passes: no empty view draw from the index, the slot
  spheres, the frustum or `onBeforeRender`'s camera test.
- Play in a browser (staging's town, WebGPU on this host, 1280 × 720): Static, stamped neutral props made by code (a
  stall and a crate stack of several parts) on the stand's lot, in four runs: their imported materials at low and at
  medium, one shared project material with colour, normal and ORM images (a trim's case) at low, and the same with
  dense round parts at medium. Every run: `merging` {cells 2, viewDrawn 2, merged 9 (11 with the round parts)},
  `stampedModels` {drawn 2, cut 0}, the props drawn whole in the picture (opened).
- Not the stamp cut (the survey's reading; `cut: 0` in every run) nor occlusion (off).
- What remains, as differences from the game's case: the engine it ran (49f-c 3d81468c: the texture-unit guard's
  fallback has since changed, 49h.3), its art (models with authored LOD levels: here none were made at import, so
  no level switch ran), the `trim-sheet` graph shader, and its headless Play on the game's own scene. Skyforge's
  answer page asks for the new count with the props Static (roadmap "noted for after" names the trace with its case
  rebuilt as a fixture if the count shows it).

**Built.**
- The diagnostics count: `StaticMergeDiagnostics.viewDrawn`, the drawn merged cells whose view draw holds
  triangles (culled for the view with members in it, or not culled for it), beside `cells`; in Play's renderer
  diagnostics under `batching.merging` and on the page's hook (`__tlVoxelPlay.merging()`), which light-shots keeps in
  each shot's JSON. The manual's `?merging=off` line says how to read it.
- The picture L48 (Static props in Play): run `staticProps`, camera `static-props` (`shot48`), the props as a
  stamped set of the bench stand's placing (`placeBenchStand` takes a set: `BENCH_STATIC_PROPS`, with an optional
  project material its models draw with, `setAssetOptions` `materials`), taken out by the undo, then the far cache
  read once. The list's bound 75, accounted for in docs/pictures.md.
- Tests: `static-merge-view.test.ts` (above); `bench-cover.test.ts` places and takes out the props set through the
  commands (one object of each model, Static). Generators changed nothing; build, lint, check-docs by hand; no
  slow-list file touched; `tools/gate.sh check` GREEN at 72346614 in 447 s (1,028 unit files, boot 5).


**Second trace: texture units and levels of detail** (2026-12-05 21:33–22:00 UTC, the lead's hypothesis that a view
program past 16 sampled textures is dropped while the depth-only shadow program draws). Counted on the programs three
builds (WGSL, no GPU) under `worstScene({ voxel: true })` with see-through armed, each map its own texture, at 49h-a
and at 49f-c (`3d81468c`, a throwaway worktree with this scene copied in); script and logs in `work/49h.4`
(`e92-count.test.ts.txt`, `head-count.log`, `old-count.log`). Fragment textures, a Static model reading the surface
cache (its row has a distance field) against the same material non-Static:

| Material, see-through armed | 49f-c: non-Static / Static / Static + decals | 49h-a: the same |
|---|---|---|
| textured project material (colour, normal, ORM, emissive) | 16 / **18** / **20** | 14 / 16 / **18** |
| `trim` material (colour, normal, ORM) | 15 / **17** / **19** | 13 / 15 / **17** |
| graph with every slot | 13 / 15 / **17** | 11 / 13 / 15 |
| the guard's plain fallback | 12 / 14 / 16 | 10 / 12 / 14 |

- (a) On the engine Skyforge ran, with see-through armed, its textured and trim materials fit non-Static and pass 16
  Static: the surface cache read (two textures) is what Static adds, merged or not, which matches its A/B (a stall made
  non-Static drawn at once; the well Static with `stamp: false` still unseen). On 49h-a (49h.3's moves) they fit
  without decals; with decals they still pass (D1051). Not shown: whether Skyforge's run had see-through armed and the
  cache read live (medium lights the cache live), so this is a fitting candidate, not the cause.
- (b) The guard wraps `renderObject`, which every draw passes, a merged cell's as any other; no merged or batched draw
  escapes it. On 49f-c's guard a refused program's object drew its plain fallback from its next draw (the plain copy
  with the cache read fits, 14 to 16), so a prop past the limit would draw plain white, not vanish; nothing found
  explains "nothing drawn" by the guard. On 49h-a the guard's draw path is tested (`texture-unit-guard.test.ts`).
- (c) Authored levels of detail: `static-merge-view.test.ts` now holds a Static model of two parts at two levels, its
  parts listed one by one as the render graph lists them, switched near → far → near under the real `ViewCuller`: the
  view draws the attached level's indices through the same cell every frame, no build. Ruled out.
- Left: Skyforge's count on 49h-a with `?surfaceRead=0` beside it (asked on the answer page); D1051 (decals on a
  Static textured prop) and `lit-texture-units.test.ts` counting the voxel scene with see-through, not done here.
**Pictures** (`work/49h.4/pictures` and `pictures-l2`, low, staging's town, far cache current first, r1737 for L2,
r1753 for L48 after the trace's runs; opened each):
- L48 Static props in Play (new id, nothing before it). Sees: the crate stack's three crates whole in the checkered
  brown material, the stall's four posts, counter, roof board and one melon (the other behind the crates), their
  shadows on the grass, the town and the massif behind; `merging` {cells 2, viewDrawn 2, merged 11}, `stampedModels`
  {drawn 2, cut 0}. Wrong: the stall's thin parts and the melon read dark grey-green and silvery, not the crates'
  checker (likely the code-made parts' UVs on one texel row; not checked). Sure: yes that the props draw.
- L2 room with a window (retake; this item changes no look). Sees: plank ceiling, plastered walls, tiled floor, the
  log stair, the windows, the blue box. Wrong: nothing against 49g's pack. Sure: yes.
- The trace's own shots (`pics-l48-a`, `shots-medium`, `shots-trim-low`, `shots-lod-medium`) were taken while the
  far cache rebuilt, without a far field: the props drawn in each.

**E100** (plants kept off props once props draw): no engine change: a tile's job is handed the hand-placed (stamped,
Static) props' whole cells (`voxel-plants.ts`), as the manual says; with Static props drawn (above) a game can mark
its props Static and the plants keep off them. Not run with large plants round the bench props here.

### 49h.7a

- `tools/start.mjs` `supervise(child)`: forwards SIGINT/SIGTERM and records which; on the child's end logs `start: the
  backend exited with code N` or `was killed by SIG… [(forwarded)]; exiting S` and exits `wrapperExitCode`: the
  child's code; 0 when it died by the forwarded signal; 128 + the signal's number for any other (SIGKILL 137, a V8
  heap OOM's SIGABRT 134), so `Restart=on-failure` restarts a hard death; 1 when neither is known. Before: `code ??
  (signal ? 0 : 1)`, a killed backend was a clean stop to systemd.
- Backend (`index.ts`): the shutdown handler logs `<SIGNAL> received; closing` and `closed (<SIGNAL>)`; an
  `uncaughtExceptionMonitor` logs `fatal <origin>: <name>: <message>` (an unhandled rejection too, as Node turns it
  into one) and leaves Node's default exit unchanged. A V8 heap OOM cannot be caught in the process: the wrapper's line
  is its record.
- Test `tests/start-wrapper.test.ts` (real processes: a wrapper running `supervise` over a node child): a child that
  SIGKILLs itself → status 137 and the log line; a forwarded SIGTERM the child handles → 0, both lines logged; a child
  killed by the forwarded SIGTERM → 0; a child's code passed on; the rule's table. `docs/deployment.md` says where the
  stop's reason is logged.
- Not built (host, owner): moving the headless Play browsers out of the backend's unit (§6); which process the
  01:44 stop killed stays unread (systemd and kernel lines are not readable by this user).

### 49h.11

**Trace** (`node tools/voxel-bench/run.mjs heightmap-import`, new: a generated 8,000² raw 16-bit heightmap of crossed
waves, 1 m a pixel, black 0 m and white 600 m, imported over HTTP into a real backend (dist/ of each build) run with
V8's default heap in a systemd scope capped like the service (MemoryMax 8 G: V8's limit 2,096 MB, as production's
2,032), heap from `--trace-gc`, RSS from VmHWM; `--no-far`, so the far build after the import was not waited for).
Recorded, not a test bound; the host was shared:

| | answer | chunks listed | heap peak, import | heap peak, undo | RSS peak | import | undo |
|---|---|---|---|---|---|---|---|
| before (efc6a00e) | 125.8 MB | 9,750,000 | 1,046 MB | 1,285 MB | 2,403 MB | 1,274 s | 5.7 s, 125.6 MB |
| after | 0.34 MB (3,000 region files) | 0 | 87 MB | 77 MB | 795 MB | 1,200 s | 0.1 s, 0.13 MB |

- Cause: the write (`heightmap-write.ts`) kept a [cx, cy, cz] array for every chunk of the box (the air above the
  surface too), and the import carried it into its answer, the answers kept by request id, its undo record (kept for
  the session), every undo and redo answer, the feed message (one JSON string an editor) and the seam check's map (a
  string key a chunk). It grows with area × height range: 9.75 M chunks here, about 100 B of heap each held, and a
  126 MB JSON string per answer. This run survived at 1.3 GB of the 2 GB heap; a second import, a connected editor or
  a project with seam pairs adds a list (or ten times its size in string keys) each, which fits the production death
  (Mark-Compact 2,032 → 2,030 MB). Not shown: the owner's own image and session; the far build over the whole world
  after an import was not measured (noted for after).
- Fix: the write keeps no per-chunk list; the answer, its undo and redo and `voxelsChanged` carry `chunks: []`,
  `reread: 'box'`, the box and the region files (one a 256 m tile column and stack). An editor's world (`RangeWorld`,
  Scene view, voxel world page) reads again the chunks it holds in the box, and the far nodes over the box from one
  chunk a lowest far node (`farNodeSamples`) once the far cache is current; the seam check scans again whole. The far
  build stays the follow-up it was (built after the import, as after any change). No stored format changed; the
  answer's and feed's `reread` documented (answer type, `VoxelsChangedPayload`, the manual's creating page, MCP docs).
- Tests: `tests/integration/voxel-world/heightmap-import-box.test.ts` (HTTP, real backend, files on disk): a 48 m and
  a 600 m import (156 × the area, over 50 × the chunks written) answer within 64 bytes of each other but for their
  region files, `files` ≤ 2 a tile and < 1 % of the chunks, one region file and ≤ 258 image rows held; both undo steps
  the same; a page holding the world re-reads only its chunks in the box, and the far nodes over it from the samples
  after the rebuild; the feed message carries `reread`. `voxel-heightmap.test.ts` expects the box answer.
- Left: an 8 km import still takes about 20 min in one request (the write itself; noted for after).

### Close fixes (49h-a)

The independent review at ef8683b0 (a fresh read-only agent; its page summarised in §7) found 4 MUST, 7 SHOULD, 4
NOTE. Each fix with its test (unit tests at the boundary; counts, never time):

1. MUST 1, SHOULD 8 (a heightmap import made during a Play was lost in Play): `reread` is one of the bridge's change
   fields (`bridge-voxels.ts`, checked as `'box'`); Play's ports read again the chunks they hold in the box
   (`RangeWorld.follow`, as the editor does), the page and the Scene view read every plant tile they hold again.
   Tests: `voxel-play-edits.test.ts` sends a box change through both bridge ends to Play's ports over a real
   backend: it arrives with `reread`, not `whole`, and exactly the held chunks in the box are read again (counts);
   `heightmap-import-box.test.ts` reads the import's `voxelsChanged` from the backend's real WebSocket feed (it was
   made by the test before); `bridge.test.ts`, `scene-plants.test.ts`.
2. MUST 2 (eviction deleted arrays others still need): a build evicts only the slot arrays that were cut into mip
   parts (the voxel arrays of before); a list's older generation (its textures' versions before) leaves when its next
   is assembled, unless another list holds it; arrays of the same versions (a lossless original came or went) all
   stay. Test (`texture-slots.test.ts`, a real backend): a view's own array and every material's array
   survive an export; a cut array of before goes with its parts; a texture's new version retires the view's old
   array at the view's next request and B's old array at the next build, A's arrays untouched. Two scenes' Play was
   not built as a test: the build no longer evicts by "not shipped", which the view's array proves.
3. MUST 3 (the quick first draw was not quick): removed (`texturesQuickFirst`, `VOXEL_QUICK_TEXEL_DENSITY`); 49h.1r's
   "from the smallest levels" no longer holds; the render spec and the materials manual restated. Test
   (`voxel-map-arrays.test.ts`): an array asks each of its files once; `voxel-world-looks.test.ts` asks each map once
   at the level. A head-part route is noted for after.
4. MUST 4 (the one-size rule copied): `voxelMapSize` in project-model (`voxel-set-files.ts`), used by the backend's
   Problems and the page's arrays; a tie goes to the larger area, then width, then height. Test: 512 × 256 against
   256 × 512 in both orders picks 512 × 256, and the Problems name the 256 × 512 texture in both orders.
5. SHOULD 5 (up to three lines for one image): the start's `voxel_map_flat` leaves out a texture the set check's
   facts refuse; the page's `voxel_<map>_flat` names only `unreadable` and `format`. Test: `play-start.test.ts`
   counts the Problems naming the PNG texture: one (`voxel_texture_not_ktx2`), no `voxel_map_flat`;
   `voxel-map-arrays.test.ts` for the page's line.
6. SHOULD 6: the three-upgrade-checklist row describes the per-draw fallback, `TEXTURE_UNIT_FALLBACK_KEY` and why the
   fallback ends (`RenderObjects.get` makes a new render object when a draw's cache key changed, read in r187's
   source). A test with three's `RenderObjects` and see-through toggled was not added (it needs the voxel surface's
   see-through variant built on a real renderer: more than a small change); the row says it is proven against a
   fake renderer only. Noted for after.
7. SHOULD 9, NOTE 13: format-versions.md says the `voxelTextures` block was removed from v5 (owner, D-A finding 4);
   the stale comments in `texture-slot-routes.ts` and `voxel-map-arrays.ts` corrected.
8. SHOULD 10: the material table's upload names its own range (`addUpdateRange(0, table words)`), so a material-look
   edit no longer sends the crack layers. Test (`voxel-material-table.test.ts`): after an upload, and after two, the
   buffer's update ranges are the table's words alone (r187's `WebGPUAttributeUtils.updateAttribute` writes only an
   attribute's ranges when it has any: read in its source; three's src modules cannot be imported past the boundary
   check).
9. SHOULD 11: the voxel set check runs on material changes, and on asset changes only while a voxel material names a
   set. Test (`voxel-set-problems.test.ts`, counts): no check on asset or scene edits with no set bound; one on a
   material change; asset changes looked at while bound. Its cost at 4,095 materials is 49h-s's bench.
10. SHOULD 7: kit pieces with decals sit at 15 of 16; 49h.6's kit emissive takes them to 16, the edge (49h.6 reruns
    the bound). The liquid in the worst scene has no normal map (one texture more: 2 of 16); not added (its look
    needs a record with a normal map through the fluid library, more than a small change); the omissions are named
    in `voxel-texture-units.test.ts`'s header. Static props' surface-cache read stays D1051.

Gate: `tools/gate.sh check` RED once in 414 s (`texture-originals.test.ts`: the first generation rule retired a
same-version array when its lossless original appeared, so it was made again when the original went); fixed (by
versions), `check --failed` GREEN in 46 s. The slow files the changes reach (`voxel-light-volume-glow`,
`voxel-fluid-formats`) green once by hand (62 s).

NOTE 12 (the refusal is only at bind: an id not imported yet, or a bound KTX2 re-imported as a PNG, passes and ends
flat and named) stands as logged in §7 for the owner. NOTE 14 (the bench's default folder name) left. No look changed:
no picture retaken.

After the phase run (cc3fd93d, GREEN), its read's one "wrong" and its open count (`~/.cache/thirdlight-phase49h/work/close-a2/`):

11. L33 (an opaque grey band over the hill's foot and the far shore, a hard top edge with a thin dark line) is not a
    49h-a regression. The camera's eye stands on the lake's still surface (y −0.5, the water seeded half a metre under
    the rim), so the waves at the eye pick its side each run (49f-c under, 49g over, this pack under). The band is the
    underwater pass's split as designed (`fluid-underwater.ts`: the near plane under the moving surface shows the
    water's underside and fog; the dark line is the waterline): main 7f4c8625's own code (a throwaway worktree, its own
    build, the same staging world and far cache, L29–L33 in order) draws it too, with the band from y ≈ 205–260 down
    to 360 and the same dark line (`main-L29-33/L33-water-line.png`; its 1 s take has the eye over the water). This
    branch at cc3fd93d took L33 twice with the eye only just under (alone, and L29–L33 in order): hill down to the
    shore, the blue strip, the bank (`head-L33/`, `head-L29-33/`). L32 (the eye deep under) matches 49g's. No code
    changed, no D-row (the look follows the design; which side the eye lands on is the bench camera's). Sees: the
    hill, the waterline split across the middle, the bed. Wrong: nothing new against main. Sure: high (both codes
    seen drawing the band; the side is the wave phase, not traced further). The pack's L33 file kept; the takes in
    `<pack>.raw/close-a2/`.
12. Problems on staging's town 10–11 (49g 8–9): the two new rows are `behavior_id_duplicate` ("publishBehavior: a
    behavior record with this id already exists"), the bench's own: every `light-shots` run publishes the flight
    camera's behaviour (`flight-camera.ts`), refused once it exists and caught, and the refusal stays a command row;
    49h-a added two runs (L47 `seeThrough`, L48 `staticProps`): 6 rows in 49g's E16, 8 in this pack's. No KTX2 or
    flat-layer line fires. The Project panel's 58–59 items (40–41): the 18 KTX2 texture assets of 49h.1r's re-import
    beside the 24 PNG ones (stored texture assets unchanged); every set binds the KTX2 (`voxel-grass-albedo-2` …), the
    PNGs are bound by nothing, so no line names them. True rows; nothing changed.

### 49h-a close measurements

Staging's town (project `voxel-slice`, world `far`, far cache current: `far.json` revision 1863 = `world.json` 1863),
in Play (the editor's Play preview), WebGPU, 1280 × 720, each tier at its own cap (low 30 Hz, medium and high 60 Hz),
each run alone in a capped scope (6G; 7G at high), read once the far field had filled (12–26 s). Two runs a tier,
2026-12-06 01:24–01:28 UTC; the second set ran while the production backend's own headless Play browser (not this
bench's) was busy on the same host and GPU. MiB = 2^20 bytes. Medium and high: unverified on target hardware.

| tier | run, load (1 min) | voxel material arrays (albedo + normal + orm) | Play page's GPU textures live / peak | editor page's GPU textures live | page's own texture count | GPU memory (DRM resident) | page JS heap at the read / peak | renderer processes RSS / peak (sum) |
|---|---|---|---|---|---|---|---|---|
| low | 1, 9.40 | 25,166,304 B (24.0 MiB) | 345.6 / 399.0 MiB (46 textures) | 87.1 MiB | not read | 953 MiB | 625 / 695 MiB | 2,538 / 2,546 MiB |
| low | 2, 5.13 | 25,166,304 B | 343.3 / 397.1 MiB (46) | 78.7 MiB | 128.1 MiB (budget 512) | 948 MiB | 628 / 661 MiB | 2,429 / 2,429 MiB |
| medium | 1, 7.08 | 25,166,304 B | 501.7 / 585.3 MiB (61) | 138.5 MiB | not read | 1,231 MiB | 735 / 850 MiB | 2,804 / 2,850 MiB |
| medium | 2, 7.71 | 25,166,304 B | 551.4 / 674.7 MiB (55) | 186.4 MiB | 128.1 MiB (budget 512) | 1,399 MiB | 840 / 840 MiB | 3,047 / 3,048 MiB |
| high | 1, 6.85 | 25,166,304 B | 623.0 / 623.1 MiB (39) | 220.0 MiB | not read | 1,303 MiB | 764 / 764 MiB | 2,594 / 2,595 MiB |
| high | 2, 8.37 | 25,166,304 B | 817.9 / 1,057.5 MiB (51) | 394.4 MiB | 128.1 MiB (budget 512) | 1,919 MiB | 958 / 958 MiB | 3,269 / 3,270 MiB |

Where each number comes from: the arrays and the GPU textures from a count at the WebGPU device (the bench's new
`--memory-tally`, `gpu-texture-tally.ts`: an init script wraps `createTexture`/`destroy` and sizes each live texture
from its format, size, layers, levels and samples; no driver padding); the arrays are its three BC7 1024 × 1024 × 6
layer × 11 level textures (8,388,768 B each: the town's six materials, every level resident at every tier, the
page's `textureTops` 0 for all three maps); "page's own texture count" is the frame stats' `textureBytes` (the
profiler's `textures` row: streamed and fixed textures of the resource manager), which does not count the voxel arrays;
GPU memory is the GPU process's driver-resident count from its DRM fds (the bench's `memory.gpuMiB`, the editor page's
textures included); the heap is `performance.memory.usedJSHeapSize` of the Play frame, read once after the fill and
its peak sampled every 250 ms from the page's start; RSS is `/proc` `VmRSS` and `VmHWM` summed over the browser's
renderer processes (the editor page, the Play frame and their workers). The run-to-run spread at medium and high
(the 3D light and sun textures' sizes at the read follow how far the fill had got) is the host's and the timing's.
Not measured: the `bench-sets-62` project (no voxel world and no bench camera in it to draw; regenerating its sets as
KTX2 would not give it one), so the many-materials figure waits for 49h-s's 4,095-material world.

Commands (staging started with `TL_STAGING_MEM=6G tools/staging.sh start`):

    sudo -n systemd-run --scope --quiet -p MemoryMax=6G -p MemorySwapMax=0 -- sudo -n -u $USER -- \
      env HOME=$HOME PATH=$PATH TMPDIR=$HOME/.cache/tmp/close-a3 node tools/voxel-bench/run.mjs headroom \
      --quality low --rounds 0 --copies none --scales none --memory-tally --tag close-a-low   # medium; high with 7G

The JSON: `~/.cache/tmp/close-a3/out/{low,medium,high}{,-2}.json` (`memory`, `memory.tally`).

### 49h.2a

Built on `phase-49h-s` from main fef9467b (the first agent's 16bb16b9 cherry-picked as 2d9feb40; 76c6d49b rebuilt by
hand to the (map, texture) key: d859c8a5), then 22e5dc25 (means), 737532fb (Problems, memory, ready), 775dfe18 (the
voxel world page, the assembler archived, structure grids). Defaults in §7.

- **The pool.** `voxel-material-pool.ts` (three maps, a `MaterialResidency` each, texture keys interned), `voxel-map-pool.ts`
  (one array a map, grown by copy), `voxel-slot-files.ts` (open, plan, subset), `voxel-material-means.ts` (means),
  `voxel-world-looks.ts` (made at the level's slot size and memory, remade on change; one for Play, the Scene view and
  the voxel world page). 49h-a's `voxel-map-arrays.ts` and its tests (`voxel-map-arrays.test.ts`,
  `voxel-texture-residency.test.ts`: whole arrays under the density cap) archived in `archive/removed-49h-s/`.
- **Tests** (Node, real KTX2 files from the backend's encoder, three's Basis transcoder in a real worker thread, a
  recording GPU queue): `tests/voxel-material-pool.test.ts` (a slot fills smallest level first, its limit 7 → 0; a
  larger file's level-0 part never read, a smaller one stops at its size; variants share a slot; a refused file with
  why; growth by copy; a full pool ready on its fallbacks while a streaming near texture holds the flag; a never-slotted
  texture's table mean equals its file's own 16² level averaged (not white), a flat file's mean its colour, the
  stone's head part alone read; the bounce means equal the table's, a tinted look tint × mean, the glow share about a
  half under a half mask; a page's looks not ready over flat near materials and ready on a full pool with the rest's
  means known); `voxel-world-looks.test.ts` (slot size and memory, a refused texture and a full pool named once,
  a structure grid's uses placed by its root); `voxel-light-volume-near.test.ts` (the draws' `nearSettled` false over
  a set with no pool yet, true with no map files); `voxel-material-residency.test.ts` (4,095 materials, a moving eye).
- **Found by the pictures, fixed (552718a9):** the pool ranked by the relief ring's focus alone, so on a page with no
  relief ring (the town at low) it never framed: Play drew every textured surface flat (L2's first retake: plain
  blue-grey walls, a grey ceiling), while the pictures still settled. Now the draws read the camera's place
  (`SceneAdapter.cameraEye`, the draws' `eye`; Play and the Scene view), and a world picture waits for the pool's near
  textures (`materialPool.ready`) and records its counts.
- **Pictures** (low, WebGPU, 1280 × 720; `node tools/voxel-bench/run.mjs pictures --only L2,L12,L47`, pack
  `~/.cache/thirdlight-phase49h/work/49h.2a/pics3/`, staging's town far cache current: revision 1863 both), read
  against 49h-a's pack (gate-phase-20261205-235012):
  - L2 room window. Sees: the plaster walls, the plank ceiling, the stone floor tiles, the log stair, the blue box,
    textured as in 49h-a's. Wrong: nothing. Sure: high. As before.
  - L12 house from above. Sees: the brick roof's courses, the neighbour's slope and windows, the fences, the grass.
    Wrong: nothing; the bench fog bank's white pool is absent (an `--only` run places no fog). Sure: high. As before.
  - L47 house from above, see-through. Sees: the circle thinned over the blue box, the floor below it, every surface
    textured. Wrong: nothing. Sure: high. As before.
  The pool's counts at those shots: 64 slots of 2048², 18 textures resident (6 sets × 3 maps), 6 means, 0 misses,
  0 overflow, 198 level writes (25.2 MB), arrays 134.2 MB; 2.2 s with a wanted texture not whole and 1.6 s with a
  near albedo on its mean after Play started (the day run).
- **Perf at low, at the cap** (headroom, `--rounds 1`, as the phase run; two attempts, recorded, never a gate): the
  first read no GPU time (its timestamp calibration took no samples); the second: 30 fps, 1 / 89 missed, p50 / p95
  33.1 / 37.8 ms, GPU frame 13.85 ms (49h-a 8.28), near 4.58 (2.01), far 2.85 (3.71), shadows 2.53 (0.69), post 6.1
  (not readable), fluids 0.40 (0.43); page heap 621 MiB (625), GPU memory 1,194 MiB (958; the first attempt 1,228).
  Loads 1.3–2.4 against 9.9 at 49h-a's. Not settled: shadows and post moved as much as near, which the pool does not
  touch, so the near share's rise (the per-map slot reads, the widened derivatives) is unconfirmed. The GPU memory
  rise is in part the slots: the town's files are 1024², laid in 2048² slots at low, so each slot's level 0 (4 MiB a
  layer in BC7) holds nothing: 8 layers × 3 maps grown for 6 sets is 134 MB where 49h-a's 1024² arrays of 6 layers
  were about 25 MB.
- **The 4,095-material bench world (first run, staging; not finished).** Project `bench-sets-4095` on staging (left
  there for the rest of 49h.2a: delete `projects/bench-sets-4095` when done), made by `run.mjs many-sets`:
  `generate --materials 4095 --size 16` (12,285 KTX2s, 7.2 MB, 35 s), `bind` (import 5.5 s, 4,095 `setMaterial`
  270 s), `world` (new: the last material terrain and a flat ground of 1,088 m, 4,094 pillars of 4 × 4 m on a 64 × 64
  grid 16 m apart, 98 s; the world's object and a "Perf far camera"; far cache current at revision 4094). Play at low
  through `light-shots --project bench-sets-4095 --world sets --only sets-near,sets-200m --arrival-shots --arrival-at
  1,2,4` (two new cameras in `lighting-cameras.ts`; pictures in `~/.cache/thirdlight-phase49h/work/49h.2a/sets1/`):
  Play started, both settled (20.3 s, 3 s). Pool at `sets-near`: 64 slots a map of 2048², all resident, 405
  textures a map used by the drawn chunks, 33 near ones past the slots (overflow), 0 misses, 1,950 level writes,
  arrays 1,073.7 MB (the whole low budget: 16² files in 2048² slots), means 1,935 known and 2,160 waiting after
  20 s (about 100 pairs a second: 4 in flight, one RGBA worker), 6.3 s with a wanted texture not whole, 29 s with a
  near albedo on its mean.
  - sets-near. Sees: pillars of many materials, each textured with its own pattern and hue, the near ones crisp, the
    far row in their colours. Wrong: the ground within about 30 m draws black (not traced: the far ground past it is
    brown, the pillars on it are right; the 200 m view's level-0 ground is textured, so the near terrain read at a
    fine footprint is the suspect). Sure: medium.
  - sets-near at 1 s after the move: as at rest, but one pillar at the right edge white (its mean not read yet:
    D-C's "never white" holds only once the near means are read). Sure: high.
  - sets-200m (and at 1 s): the 64 × 64 grid on brown ground, near pillars textured, the rest in their mean colours,
    no white; at 1 s fewer textured. Sure: high.
  Not run yet: the 150 m/s travel, the new ids in the picture list, Problems' `voxel_pool_full` line (not in the
  run's facts).
- **Found by the bench, fixed (the slot reads' level bound):** the near ground's black was the slot reads' detail limit
  bounding the footprint's major axis only: an anisotropic sampler (4×, `TEXTURE_ANISOTROPY`, now owned by
  `voxel-surface-sets.ts`) picks the level of the minor axis (the parallelogram's height) or of the major over 4, so a
  grazing surface read the slot's unwritten finer levels (a 16² file starts at level 7 of a 2048² slot; the town's
  1024² files at level 1, too little to show at its cameras). `limitedGrad` now widens both derivatives alike until the
  sampler's own level is the limit (anisotropy kept). Retaken: `sets-near` (`.../49h.2a/sets4/`): the ground textured
  (its 16² ripples, blurred as such a file is), no black; L1, L2, L12 (`.../49h.2a/pics5/`) as in 49h-a's pack (L1 and
  L2 opened beside the baseline: the same). The white pillar at 1 s was not seen again in this run's 1 s still.

- **Slots at the files' size, means nearest first (06a0b620).** The slots' edge follows the largest file opened, at
  most the level's (§7); a larger file makes the arrays again and the slots refill smallest first. The means are read
  in the residency's ranking, 16 at a time, and a texture with no mean yet draws a neutral mid grey, not white.
  Tests: `tests/voxel-material-pool.test.ts` (a 64² file alone: 64² slots, 8 of them, a 64² chain a layer; a 128² file
  bound and drawn: the arrays made again at 128², 2 slots, the brick refilled levels 7 → 1; a 256² file named: its mean
  read, no second remake; a texture with no mean: the pool's value and the surface table's mean block hold the grey,
  a side with no set white; the first reads in the order asked, the rest nearest first); the Play Problems path
  `tests/voxel-pool-play-problems.test.ts` (a real backend: the page's looks with two slots for four near textures and
  unreadable files say `voxel_pool_full` and `voxel_map_refused`, each line passes the preview bridge's
  `tl.play.problem` check, the editor's relay over the real WebSocket lands both in the Problems log read over HTTP;
  the log keeps one line a kind and play, so one refusal is named there).
- **The 150 m/s travel run** (recorded, never a gate; `run.mjs coverage --project bench-sets-4095 --world sets --line
  "-540,-540;540,540;540,-540;-540,540" --altitude hug --hold 20`, Play at low, WebGPU, 1280 × 720, the 30 Hz cap;
  `~/.cache/thirdlight-phase49h/work/49h.2a/travel/sets4095-hug.json`): 4.13 km in 27.6 s across the 64 × 64 pillar
  grid 5 m over the ground. Pool: 256 slots of 16² a map, 0 remakes, 0 overflow; resident 27 at the start, 623 at the
  stop, 768 after the hold; misses at most 36 in flight (0 at the stop and after); level writes 109 a second on
  average in flight, at most 325; 5.1 s of the 27.6 s with a wanted texture not whole, 1.3 s in the 20 s hold; 3.5 s
  with a near albedo on its mean in flight, 0.5 s in the hold; means 714 known at the start, all 4,095 after 33.6 s
  (about 120 a second). Frames: 809, longest 260 ms, 2 over 100 ms, 109 missed (237 a minute), p95 47 ms (the
  simulation's spikes: gameplay blocks, physics, streaming). Strips at 5, 10, 20 s and 1, 5 s after the stop: the
  ground and the far pillars, no white; far pillars grey-blue in flight (their means not read yet: the grey), each its
  own hue after the stop. The bench's hole count (807 / 809) does not apply here (a flat world's ground is its lowest;
  roadmap note).
- **Pictures at the final code** (staging's town far cache current: revision 1863 both), against 49h-a's pack
  (gate-phase-20261205-235012), opened each with the baseline beside it:
  - L2 room window (`.../49h.2a/pics-final/`). Sees: plaster walls, plank ceiling, stone floor tiles, the log stair,
    the blue box, the windows' view. Wrong: nothing. Sure: high. As before.
  - L12 house from above. Sees: the brick roof's courses, the neighbour's roof and windows, the fences, the grass.
    Wrong: nothing; the fog bank's white pool absent (an `--only` run places none). Sure: high. As before.
  - L47 see-through. Sees: the circle thinned over the blue box, the floor below, every surface textured. Wrong:
    nothing. Sure: high. As before.
  The town's pool there: 256 slots of 1024² (was 64 of 2048²), 18 textures resident, 0 misses, arrays 33.6 MB (was
  134.2 MB), 6 means in 0.41 s.
  New ids (`.../49h.2a/pics-sets/`, the `sets` run, 58 s):
  - L49 many materials near (settled 23.3 s after the move). Sees: pillars each in its own hue and pattern, textured,
    the ground's ripples, no black, no white. Wrong: nothing. Sure: high.
  - L50 from 200 m (settled 3.4 s). Sees: the 64 × 64 grid, the near ten rows textured (stripes; at 2048² slots only
    the nearest few were), the rest in their own mean colours, many hues, no white. Wrong: a few bright specks on two
    near pillars (D1052). Sure: high.
  - L51, L52, L53 streaming in, 1, 2, 4 s after the move. Sees: at 1 s the near pillars textured and a far right one
    in its mean colour, a few far ones not drawn yet; at 2 and 4 s more of the far row, the same near look. Wrong: no
    white; specks on the green pillar's edge at 2 and 4 s (D1052). Sure: medium (stills, no motion seen).
  D1052: the same specks appear with the slot size forced back to 2048² (an experiment, `.../pics-exp2048/`, code
  reverted), so they are not the slot size; not traced.
- **Perf at low, at the cap** (headroom `--rounds 1`, as the phase run; one run, recorded, never a gate; host load
  4.1): 30 fps, 5 / 89 missed, p50 / p95 33.6 / 41.7 ms; GPU frame 8.73 ms (49h-a 8.28, the previous attempt 13.85),
  near 3.27 (2.01, 4.58), far 4.12 (3.71, 2.85), shadows 0.91 (0.69, 2.53), fluids 0.49 (0.43, 0.40), post not
  readable; page heap 554 MiB (625, 621), GPU memory 980 MiB (958, 1,194), fill 10.7 s. The near share stays above
  49h-a's (the per-map slot reads and widened derivatives; unconfirmed on one run), the GPU memory back near 49h-a's.
- **Staging**: `projects/bench-sets-4095` stays for the close's phase run (the `sets` pictures); delete it after.

### Close fixes (49h-s)

The independent review's list (`~/.cache/thirdlight-phase49h/work/close-s/review.md`), each fix tested at its boundary
through the real path (real KTX2s from the backend's encoder, three's Basis transcoder in a worker thread, the page's
`WorldLooks` and a real voxel surface's table; HTTP against a real backend):

- **MUST 1, means with no array (a13a0911).** `WorldLooks.give` hands the values whether arrays exist or not, from the
  pool's first frame (drawn or not); the surface writes every material's means and writes no layer for a map without
  an array. The ready flag needs a near albedo drawn from its slot or its mean known (refused ones included, which the
  residency never ranks). Test: a world whose every file is refused (96², not a power of two) through the looks' give:
  the first frame's table holds the grey, never white; ready stays false while the means are held and turns true once
  read; each material's table mean is its file's colour; no level written. §9's "no white" lines for 49h.2a hold now
  from the first frame, array or not.
- **SHOULD 2 + 3, a texture with no file listed (a13a0911).** Play's source answers `unlisted` for a texture its build
  does not list (and the editor's map routes for a 4xx); the pool refuses it at once (`missing`, settled), the means
  give it a white mean (flat: its material's colour × tint), and neither asks again. Test: a minute of the page's clock
  after ready: the file asked twice (the slot's read and the mean's), ready true, the table's entry layers −1 and mean
  [1, 1, 1], no pool Problems line (named where it was left out).
- **SHOULD 4, no remake mid-Play (a13a0911).** `mapEdge` (Play: the build's map rows' edges) sizes the slots when the
  records come; known edges alone size them, and none is made again after a level is written (`remakeAfterWrite:
  false`). Test: a 64² file near, a 128² far and never drawn, a 256² with no known edge: 128² slots at the first frame
  with nothing written, the 64² at slot level 1, the 256² mean read (its file opened) and later drawn: laid in at slot
  level 0 from its own level 1, 0 remakes, no write wider than 128.
- **SHOULD 5, the table's writes (a13a0911).** The pool lists the ids whose values changed (a level written, a texture
  come or gone, a mean read; every id after `setFaces` or a remake) through a reverse index a map; the surface writes
  those alone and sends the six entry ranges holding them (`VoxelMaterialTable.upload(ranges)`), once a frame; no
  whole-table array is made a frame. Test: 50 materials, two sharing the drawn file: every frame with level writes
  gave once, 2 materials and 12 entries; mean frames at most the 50 named; a frame with nothing changed sends nothing.
- **SHOULD 6, checklist.** `docs/three-upgrade-checklist.md` has rows for `decodeKtx2Rgba`'s stand-in renderer in
  `detectSupport`, `queue.writeTexture` with `mipLevel` into a `CompressedArrayTexture` made with `dataReady = false`, and
  `copyTextureToTexture` a level at a time on compressed arrays; the "multiple active KTX2 loaders" warning is
  documented as expected (r187 counts loaders in a module variable, with no option).
- **SHOULD 7, a margin under the limit (tried, reverted).** `limitedGrad` with half a level kept above the limit where
  the slot is not whole; L50 and L53 retaken on staging's `bench-sets-4095` (`.../close-s/pics-sets-margin/`, crops
  `cmp-L50.png`, `cmp-L53.png`, `cmp-L50-final.png` beside 49h.2a's): the specks stay (fewer on L50's two pillars, as
  many on L53's green one, a different pattern each run), so reverted. Seen once in that run's L52: a pillar still on
  its grey (mean not read, no albedo slot) carrying yellow specks, which points at the normal or ORM slots rather than
  the albedo's levels. D1052 stays open with this.
- **SHOULD 8, shape in Problems (8ab36004).** The backend's set check adds `voxel_texture_shape` for a set KTX2 not
  square or with a non-power-of-two side (a line, the binding kept); the Scene view passes the pool's Problems
  (`onProblem`). HTTP test `tests/integration/play-start/voxel-set-shape.test.ts`: a 128 × 64 and a 96² KTX2 bound,
  one line each with the size and why, none for 64²; both withdrawn when the set names a square file.
- **NOTE 13, a load that never settles (a13a0911).** A slot's load with no progress (file read, a part decoded) for
  30 s is let go: its slot and in-flight place free, the texture retried after its back-off (`stalls` counted). Test:
  one load in flight on a never-resolving file: held 29 s, let go after 30 s, the next texture's load started, the
  stuck one asked again after its back-off. The means' reads have no such timeout (roadmap note).
- **NOTE 14, docs.** `quality-levels.ts`'s pool memory block back above its constant (the cover's block before its
  own), the slot sizes as they are now; §7's first 49h.2a slot entry marked superseded.
- **NOTES 9–12** are noted for after in the roadmap (one GPU format a map, a byte a texel, at least one level a
  frame, per-frame work).
- **Pictures** (build at a13a0911 without the margin; staging's town far cache current, revision 1863 both;
  `.../close-s/pics-town/`, `.../close-s/pics-sets/`, both runs every picture taken and settled), opened beside
  49h.2a's `pics-final` and `pics-sets`:
  - L2 room window. Sees: plaster walls, plank ceiling, stone floor tiles, the log stair, the blue box, the windows'
    view. Wrong: nothing. Sure: high. As before.
  - L12 house from above. Sees: the brick roof's courses, the neighbour's roof and windows, the fences, the grass.
    Wrong: nothing (no fog bank: an `--only` run places none). Sure: high. As before.
  - L47 see-through. Sees: the dithered circle over the blue box and floor, every surface textured. Wrong: nothing.
    Sure: high. As before.
  - L49 many materials near. Sees: the pillars in their own hues and patterns, the ground's ripples. Wrong: nothing.
    Sure: high. As before.
  - L50 from 200 m. Sees: the grid, the near rows striped, farther ones in their mean colours. Wrong: specks on the
    two near pillars as before (D1052). Sure: high.
  - L51, L52 (1 and 2 s after the move). Sees: the near pillars textured, no white anywhere. Wrong: the pillars at the
    right edge (green, blue) are not drawn yet at 1 s and the green one not at 2 s (their chunks; the last run had
    them): world streaming's timing from run to run, not the pool (the margin run's 2 s still had them). Sure: medium.
  - L53 (4 s). Sees: as L49, the green pillar textured; no specks visible at this size in this run. Wrong: nothing.
    Sure: medium (stills).
  The `sets` run's pool counts at the near shot: 256 slots of 16², 0 remakes, 0 stalls, 0 overflow, every mean known
  after 24.2 s (38.7 s in 49h.2a's run), 6.3 s with a miss (11.0), 3.2 s with a near albedo on its mean (5.8); one
  run each, recorded, never a gate.

**The phase run's red and the near pass (second close fix, after the phase run at 4c39af82,
`~/.cache/thirdlight-logs/gate-phase-20261206-051106/`).**

- **Red: `tools/voxel-bench/kit-pieces.test.ts`, the paint test timed out at 30 s** (file 44.5 s, host load peak 23).
  Alone, one worker, capped scope, each once: the test 12,839 ms at 4c39af82 against 12,668 ms at main fef9467b (a
  throwaway worktree), so not 49h-s's per-chunk material lists: the test was slow by itself. Timed by parts: the five
  derives of 16 town chunks 1.9 s, a deep equal (`toEqual`) of every chunk's encoded result 6.4 s, the last step's
  scan of a chunk's whole instance list for each cell 4.2 s. Fixed in the test (1e1ff69f): bytes compared with
  `Buffer.compare` (the chunk named in the message), instances grouped by cell once, repeated instances asserted once.
  Both checks still catch a fault (a shader-data swap left out, a repeated instance planted: red). After: the test
  2,042 ms alone, the file 8.3 s (19.5 s before); its 30 s timeout and the slow list entry kept (the town's
  real-scale derive). Check GREEN 367 s.
- **Near pass, one A B A B set** (low, WebGPU, 1280 × 720, the 30 Hz cap, the gate's headroom bench at HEAD,
  `--rounds 1 --copies none --scales none`, staging's town, far cache revision 1927 = world 1927; staging served from
  4c39af82's dist (A) and fef9467b's (B), each run alone in a capped scope, 06:29–06:44, load 7.3 at the first start,
  1.4–2.0 after; logs `~/.cache/thirdlight-phase49h/work/close-s2/perf-*.log`):

  | run | GPU near (spread) | GPU far (spread) | shadows | frame GPU | resolution |
  |---|---|---|---|---|---|
  | A1 4c39af82 | 3.30 (0.63) | 3.68 (0.37) | 0.68 | 11.09 | 0.34 |
  | B1 fef9467b | 2.17 (0.45) | 2.90 (0.42) | 0.63 | 9.23 | 0.26 |
  | A2 4c39af82 | 2.69 (0.50) | 3.42 (0.76) | 0.98 | 12.86 | 0.15 |
  | B2 fef9467b | 2.48 (0.67) | 2.85 (0.58) | 0.67 | 8.34 | 0.10 |

  The rise holds, smaller than the phase run read: `near` +0.2 to +1.1 ms (A 2.69–3.30, B 2.17–2.48; the ten
  repeats' medians 2.89 against 2.29, about +0.6 ms, +26 %), `far` +0.5 to +0.8 ms (both A over both B), frame GPU
  +1.9 to +4.5 ms; the phase run's 3.18 against 2.01 was read at a resolution of 2.46 ms (load 10.8). Likely cause,
  from the code, not split or fixed: per material read, three more table reads (the normal and ORM layer blocks and
  the side's mean, which the albedo's select reads even where a slot is held), and every near read sampled by
  explicit gradients widened in `limitedGrad` (a determinant, lengths, `log2`, `exp2`), the terrain's nine triplanar
  reads a material were implicit before; the far shade pays the table reads for its two materials. Row 56 of
  `docs/perf-recommendations.md`. One set, recorded, never a gate.

**Third close fix: D1052's specks (on the town since 49h-s, the phase run's read: L4, L11, L13, L14, L19–L23, L25,
L29, L37, L50, L51, L53).** Traced on staging (town far cache 1927 = world 1927; `bench-sets-4095`), each switch one
build and a retake of L14 and L21 (`node tools/voxel-bench/run.mjs pictures --only L14,L21`), crops of the speck
places opened beside 49h-a's pack and the phase pack (`~/.cache/thirdlight-phase49h/work/close-s3/crop-*.png`):

| switch | specks |
|---|---|
| HEAD 474bfadf, twice | yes (both) |
| normal and ORM drawn neutral | none |
| ORM alone neutral (normal read) | none |
| implicit samples in place of `limitedGrad` | none |
| `textureSampleGrad` by the derivatives, no widening | none |
| widening with the table's limit forced to 0 | yes |
| widening only where the estimated level is under the limit | yes |
| the axis projection's derivatives taken before the pick (uniform flow) | yes |
| widened pixels painted magenta | none painted, no specks |

- What this rules out: (a) a read finer than written: the town's slots are whole (18 textures, 198 level writes =
  18 × 11 levels, 1024² files in 1024² slots: every limit 0) and the specks stay with the limit forced to 0; (b) stale
  or unwritten texels and (c) BC7 small levels: the same slots read by the plain derivatives draw clean; (d) the table:
  the limit plays no part (forced 0), and the layers read clean without the widening. The specks are the ORM's
  roughness (bright: white, yellow, blue glints) read through derivatives that passed the widening, at face edges and
  seams (roof ridges, wall ends, window bottoms, lines on far grass). A first guard (the factor picked as 1 on whole
  slots, the read still multiplied) turned the same specks black at the same places: the GPU's result there depends
  on the code's shape, not on the values the widening computes (1 at every pixel the magenta switch tested). Why
  (a derivative or driver fault at those pixels) is not traced: the root cause is not proven.
- **Guard (this commit):** `limitedGrad` reads a slot with limit 0 by its own derivatives in a read of its own (a
  second `textureSampleGrad`, the widened one kept for slots not whole; TSL builds the pick as a branch: one sample a
  pixel). Test: `voxel-surface.test.ts` (each path's WGSL holds one read a map by the derivatives untouched; the
  read counts doubled in text; implicit samples still in uniform flow); red at 474bfadf.
- **Pictures** (`.../close-s3/pictures.raw/`, `.../close-s3/pictures-sets/`; the 15-id run was cut by its 560 s
  bound in the sets run, which was then retaken alone; all taken and settled), each crop opened beside 49h-a's and
  the phase pack's; bench speck counts (white/green/black, clusters) beside the phase pack's:
  - L11 (0/0/0, 0; phase 0). Sees: the fronts from 40 m up, the grass between. Wrong: nothing; the white line across
    the grass gone. Sure: high.
  - L13 (0; phase 0). Sees: the L room and hut from above. Wrong: nothing; the white-yellow-blue patch at the wall
    foot gone. Sure: high.
  - L14 (0/0/0, 0; phase 6/0/0, 1). Sees: the town from 100 m. Wrong: nothing; the plaster wall's end plain. Sure: high.
  - L19 (0). Sees: the reference house at 30 m. Wrong: no specks in the window; through the door a far house's
    wall now shows where 49h-a's showed grass (a chunk drawn there; not traced, not a speck). Sure: medium.
  - L20, L23 (0). Sees: the grass by the house fronts. Wrong: nothing; the dark-green and white dots gone. Sure: high.
  - L21, L22 (0). Sees: the roofs at 100 m and 150 m. Wrong: nothing; the ridges plain. Sure: high.
  - L25, L29, L37 (0). Sees: the stone house's windows, the far shore's grass, the far hill ground. Wrong: nothing;
    the window bottoms and grass rows plain. Sure: high.
  - L4 (0/0/6, 4, as the phase pack). Sees: the lamps' pools at night. Wrong: the far-left speck not found again in
    a crop (dark). Sure: low.
  - L50 (0/0/0, 0). Sees: the grid from 200 m, near pillars striped. Wrong: nothing; the two near pillars plain.
    Sure: high. L51, L53 (1 s, 4 s): the purple pillar plain where the phase pack's carried yellow, blue and red
    specks. Sure: high (stills).
- Check at this commit: RED on `tests/integration/voxel-world/heightmap-import-box.test.ts` alone (fetch ECONNRESET
  from its backend, memory peak 11.2 GB); `--failed`: passed alone, failed in the shared pool (order-dependent; this
  change touches no backend code). Not called green: the next session isolates or fixes it.
- D1052 stays open (cause not proven). Not done: the near pass's cost (a second sample written, one taken) not
  measured; the phase run again next.

**Fourth close fix (49h-s): the check's red, and D1052's derivatives.**

- The red (`heightmap-import-box.test.ts`, fetch ECONNRESET on the undo after the 600 m import and on the redo's
  revision read; `--failed` passed it alone). The backend runs on the test's own thread: the import's far build holds
  the loop (3.2 s at most alone, the import 9.8 s; 17.5 s under 15 busy cores), fetch keeps idle keep-alive sockets
  (three idle at teardown), the server closes one at 5 s, the client at 4 s; after a long hold fetch writes to a
  socket the server's timer closes before it reads it: a reset before any answer, the kind `voxel-sea` and
  `voxel-query` met. No backend death, port clash or shared folder (ports 0, own temp root). Fix: one helper,
  `tests/support/resend.ts` (a query, a GET or a command with a request id sent once more after such a reset), used by
  this file and by the two files' copies it replaces; `tests/test-support.test.ts` proves it on a real server that
  resets (once: answered; twice: surfaces; not resendable: surfaces).
- D1052, the WGSL: the near program's axis paths (construction at every level, terrain from level 1) took `dpdx`
  and `dpdy` inside per-pixel `if`s (three builds `select` as a branch; it writes `diagnostic(off,
  derivative_uniformity)`): `if ( ( nodeVar270 > 0.5 ) ) { nodeVar296 = dpdx( nodeVar291 ); } else { if ( nodeVar278 )
  { nodeVar297 = dpdx( nodeVar280 ); } …` (onBuilt, then the axis); the blend paths took all 38 at the top level.
  Undefined where a quad's pixels part (face edges). Hoisted: every UV's derivatives taken at the top level and
  picked by 0/1 weights (`voxel-surface-sets.ts`); `voxel-surface.test.ts` now refuses a derivative or implicit sample
  in a branch of any path's WGSL (red at 604358e0, green). Not the cause: close-s3's E15 build (`axis15.wgsl`, all ten
  at the top level) kept the specks with the unguarded widening; the guard stays.
- Pictures (`~/.cache/thirdlight-phase49h/work/close-s4/pics`, town far cache 1957 = world 1957), opened, crops
  beside close-s3's HEAD and guard packs:
  - L14. Sees: the town from 100 m. Wrong: nothing; the plaster wall's end plain (HEAD's white specks absent, as
    the guard's). Sure: high.
  - L21. Sees: the reference houses at 100 m. Wrong: nothing on the roofs or the window (HEAD's specks absent); the
    pond's shore band brighter than the guard pack's (water, animated; not a sets read). Sure: high (roofs), medium (pond).
  - L50, L53. Sees: the many-sets grid from 200 m and near. Wrong: nothing; the purple pillar plain, as the guard's.
    Sure: high (stills).
- D1052 stays open: guarded, its GPU cause not found (the non-uniform derivatives ruled out).
- Check at this change: GREEN, 368 s (memory peak 11.9 GB, load peak 13.8).

### 49h.5

- **Built** (f63d740b, a157b0df, 91aa1d7c and the bench commit): `cover-points-gpu.ts` (the atlas from one block,
  `pack()`), `occlusion-instances-rule.ts` (`RangeAllocator.limit`, `poolCopiesLimit`, `PoolRefusals`), `copy-rows.ts`
  (a set refused, its places given back), `gpu-errors.ts` (the listener, `GpuErrorLog`), `capture.ts` (refusal after GPU
  errors, `blankPictureReason`), `effects-start-budget.ts` (starts past the budget wait in order), game-host
  `frame-watchdog.ts` (diagnostics section `watchdog`). Problems: `copy_pool_limit`, `gpu_error`, `frame_stalled`.
- **Tests** (counts, no time): `cover-points-gpu.test.ts` (N points from 1 to 70,000 hold less than 2N + 256 places;
  40 chunk sets under twice the blocks used plus one; packed down with every point kept), `copy-pool-limit.test.ts`
  (an allocator past a fake limit answers -1 and does not grow; a cover set refused, told once, listed again once room
  is made; the culled table reads a fake device's limit and names the refused cover in Problems and diagnostics),
  `gpu-errors.test.ts` (the factory's listener on a fake device, released with the renderer; count, newest, runs,
  once-a-message Problems; a blank capture fails; a capture after GPU errors fails with the frame numbers and is
  answered after quiet frames), `effects-player.test.ts` (19 starts in one step: at most 4 plays and 4 batches built a
  frame, every one playing after 5 frames, in order; waiting starts stopped by handle never play; pooled plays start at
  once), `frame-watchdog.test.ts` (a real span recorder, a fake clock), `bench-cover.test.ts` (the bench data).
- **Bench** (recorded, never a gate; staging, capped scope, low, WebGPU, 1280 × 720, 30 Hz; `run.mjs headroom
  --quality low --cap 30 --meadow --cover --species 20 --fires 19 --lit-fires 15`, the town's grass growing the
  Meadow's plants as 20 species, 19 bench fires (GPU flames, 15 with a light flickering ten times a second) started
  together at the start; `~/.cache/thirdlight-phase49h/work/49h.5/bench/low-s20f19.json`): 17 species rules drawn by the
  table, 8,050 points held in 34,304 places (the old fixed start: 17 × 16,384 = 278,528, computed, not run); the
  instance pools 1,048,576 copies (100.7 MB) against the device's limit of 2,097,152; 0 GPU errors, 0 refused, 0 stalls;
  19 effects playing in 2 batches, 12 pool lights, none waiting; 3 of 89 frames missed at 30 Hz (mean 33.3 ms, p95
  39.8 ms); page heap 657 MiB, GPU 1,087 MiB (low's budget: under). Medium and high not run.
- **E103's hunt** (about 25 minutes of the 60): not reproduced. The bench starts its fires at load (the Play start's
  precompile builds their programs ahead); the game's cue starts them mid-play after a settle, and the bench has no way
  to start effects mid-play from outside (no signal control: noted for after). Ruled out by reading and the bench:
  effect lights build no program (cluster slots; 15 lit fires drew with 12 pool lights and no stall); plays of one
  effect share a batch (19 plays: 2 batches), so 19 starts do not build 19 sets of compute passes; what a new play
  builds alone (its draw buffers, gathers and output materials) is what the budget now spreads over frames. A hang
  from a refused binding (E97's pool past the limit, seen in the same runs) is now refused by name and counted; if
  E103 recurs, `gpu_error`, `frame_stalled` and the watchdog section say where. Cause: not found.
- **Pictures** (the cover's code changed; `run.mjs pictures --only L25,L26`, pack
  `~/.cache/thirdlight-phase49h/work/49h.5/pics`, staging's town far cache current: revision 2025 both), opened beside
  49h-s's pack (`gate-phase-20261206-083413`):
  - L25. Sees: the meadow over the empty lots at noon, the gravel road with flowers along its verge, the houses
    behind. Wrong: nothing; the same clumps, density and fade as the baseline (blades differ only by the wind). Sure: high.
  - L26. Sees: the pond in its stone rim, reeds in the shallows, grass up to the rim. Wrong: nothing; as the baseline
    (the water's ripples differ, animated). Sure: high.
  Not seen in any picture: a refused pool, a GPU error, a stalled frame (no picture makes one).
- **Check** at 91aa1d7c: GREEN, 378 s (memory peak 11.7 GB, load peak 12.1).

### 49h.6

Run 2026-12-06 10:21–11:30 UTC, branch `phase-49h-b` (from 13e1c279). Work folder
`~/.cache/thirdlight-phase49h/work/49h.6/` (progress, pictures).

**Built.**
- *Effect textures and models (E106)*: `effectsOptionFrom` takes the page's catalog lookup (`findRow`; game-page
  `pageEffectsOption`, moved out of `startGamePage`, which shrank 466 → 453 lines) and names an asset it cannot find,
  read or decode once (`effect_asset_missing`). Test: `effects-option.test.ts` (a texture only the catalog lists read
  at the catalog's version and decoded; one in neither, a model's id, unreadable bytes and a failed decode each one
  Problems line, none twice).
- *Stamp colours (E91, second half)*: project-model `stampColourPicks` (the GLB's material name and image index now
  read with its colour) and workspace `PropRecordSource.albedo` reading the mapped material, the extracted texture
  asset, then the file's image. Test: `tests/integration/prop-stamps/stamp-colours.test.ts` (HTTP, real backend and
  files): a crate imported with `extractTextures` stamps its texture's (60, 140, 60), a barrel mapped to a grey
  material with a blue map stamps grey × blue, each within 6 of 255; at the old code both stamped `#ffffff` (run once
  with the old `prop-commands.ts`).
- *Kit glow (G34)*: `VoxelKitLook.emissive`, `kitMaterialKey` with `emissive` and `emissiveIntensity`, the look's
  emission read through the ORM it binds on both paths (authored UV, trim U). Test: `voxel-kit-look.test.ts` (emissive
  = colour × intensity, the key changes with either; each path's fragment textures equal with and without the glow).
- *Cell tint (E94, q5)*: the copy's cell material rides with its wetness (`pieceCellRider`: wetness + 2 × id, exact in
  a float), `pieceMaterialOf` reads it, `voxel-piece-tint.ts` makes one tinted copy of a piece material a surface
  (colour node × the table's block-0 colour), `ChunkKits` draws with it. Tests: `voxel-piece-batches.test.ts` (every
  copy's rider gives the wall's wetness and its material id), `voxel-texture-units.test.ts` (the view's pieces wear the
  tint; tinted and untinted kit programs bind the same textures and the tinted one storage buffer more, the table).
- *Kit template (E95)*: `kit_templates.py` `kit_record` (pure) writes `kitFormat` 2 with `material` when the kit names
  one (`--material`, or `tl_kit`), else 1; the help names the route. Test: `tools/voxel-bench/kit-record-writer.test.ts`
  runs it with the host's Python, no Blender (`python3 -I -B`): format 2 with `material`, valid and canonical to the
  engine's validator; format 1 without.
- *D1051*: the surface cache's lookup (`SurfaceCacheTextures.table`, was an RGBA32UI texture) and the projected decals'
  data (`ProjectedDecals.data`, was a float texture) are read-only storage buffers (no texture unit; grown buffers swap
  the node's value, the old kept as before). `lit-texture-units.test.ts` counts every lit kind under
  `worstScene({ voxel: true })` with see-through armed, moving and Static (the cache read), with decals and without, as a
  bound ≤ 16. Fragment textures (dynamic / cache / decals / cache + decals), before (the four files restored) and after:

| Kind | Before | After |
|---|---|---|
| textured project material (colour, normal, ORM, emissive) | 14 / 16 / 16 / **18** | 14 / 15 / 15 / 16 |
| `trim` | 13 / 15 / 15 / **17** | 13 / 14 / 14 / 15 |
| graph with every slot | 11 / 13 / 13 / 15 | 11 / 12 / 12 / 13 |
| water, skinned, instanced | 14 / 16 / 16 / **18** | 14 / 15 / 15 / 16 |
| layered, lightmapped | 13 / 15 / 15 / **17** | 13 / 14 / 14 / 15 |

  The voxel programs after (fragment textures, storage buffers): near 14, 2; near + decals 15, 3 (was 16); kit
  pieces glowing and tinted 13, 2; kit + decals 14, 3 (was 15); far shade 15, 1; liquid 1; gas 2; ground cover 11.
- Slow-list files the change reaches run once: `kit-pieces`, `kit-cases`, `level-materials` (13 tests) green.

**Pictures** (`work/49h.6/pics-world` L2, L12, L47, L48, L54; `pics-kits2` E22, E28, E29; staging's town far cache
current first, revision 2029 both, 2033 after the runs; opened each, against 49h-s's pack
`gate-phase-20261206-083413`):
- L2 room with a window. Sees: plank ceiling, plastered walls, tiled floor, the log stair, the windows, the blue box.
  Wrong: nothing against the pack. Sure: yes.
- L12 house from above. Sees: the brick roof's courses, the fences, the grass, the neighbour's slope. Wrong: the
  neighbour's window frames, white stone-kit pieces in the pack, now brick red (the stone kit takes its brick's
  `#d08a70`: q5's look change, expected); the pack's white fog pool absent (the phase run's fog, as in earlier item
  retakes). Sure: yes.
- L47 see-through over the house. Sees: the dithered circle, the floor's tiles and the blue box through it, every
  surface textured. Wrong: only the neighbour's frames red, as L12. Sure: yes.
- L48 Static props. Sees: the crate stack and the stall whole in their checkered material, the houses behind. Wrong:
  the tall brick house's window frames and corner strip, white in the pack, now brick (q5, as L12). Sure: yes.
- L54 fires in Play (new id). Sees: two fires of three in view (the third left of the frame) at night, their flames
  soft orange teardrops rising and thinning from the flame sheet, the gravel round them lit warm by the flicker; no
  white squares; the run's problems empty. Wrong: none against a baseline (none); a first take drew the teardrops
  upside down (the sheet's rows read unflipped), fixed before this take. Not checked whether this build listed the
  texture only in its catalog (the unit test holds that case). Sure: yes.
- E22 kit textured by a project material (retake alone). Sees: the yard house's wall top and window reveals dressed by
  the timber sheet's pieces, now darker and reddish (timber × the brick's colour). Wrong: the view is framed otherwise
  than the pack's (taken without the yard's earlier screens, so the editor opened on a smaller yard); compare it with
  E28 and E29 of the same run. Sure: yes.
- E28 a lit kit strip (new id). Sees: every kit piece (the wall-top strip and the window reveals) glowing a pale
  orange over the red brick, the faces between them unlit. Wrong: nothing; every piece glows because the sheet's ORM
  alpha is opaque. A first take showed no glow: the Scene view had built its pieces before the glow was set (noted
  for after); the screen now sets it before the editor opens. Sure: yes.
- E29 burnt kit edges (new id). Sees: E22's view with the walls and the kit pieces on them the same charred grey, the
  pieces' grain still faintly read. Wrong: nothing. Sure: yes.
- Not seen in any picture: an `effect_asset_missing` line, a first stamp's colours (L48's props are drawn as models
  this near), a kit's glow in Play (E28 is the Scene view).

**Check** at 585c7fe0: GREEN, 372 s (1,041 unit files, boot 5; memory peak 10.7 GB, load peak 13.8).

### 49h.7

**Tools and answers** (E89, E90, E101, E104's Play half, E93). Answers and tool parameters only; nothing a project
stores, ships or validates changed. No pictures (nothing drawn changed).
- **E89 UI values by name.** `tl_game_observe` and `POST /play/<id>/observe` take `uiValues` (1-16 top-level keys of
  the UI view model, `GAME_OBSERVE_UI_VALUES_MAX`, 64 characters each), checked at the HTTP body and at the bridge,
  carried by the WS request and the editor's relay to the Play page. The page answers through one protocol helper,
  `fitGameObservationUiValues`: the asked keys in `ui.values` whatever the model's size, `ui.valueKeys` beside them,
  the other parts trimmed round them as `fitGameObservation` trims (its `trimmed` note), and `ui.valuesLeftOut
  [{key, reason absent|too_large, bytes?}]`. Without `uiValues` the 4 KiB whole-model rule is unchanged. Tests:
  `packages/protocol/src/observe-ui-values.test.ts` (a five-screen model of about 10 KiB: `battle` returned whole;
  a 1,200-row debug list trimmed round two asked screens within 16 KiB, the header kept, the bridge passing it; an
  absent key and a too-large value named; the request's refusals at `/uiValues` at the body and the bridge) and
  `tests/integration/m3-content/game-relay.test.ts` (the real stdio MCP over a real backend process: the keys reach
  the editor's WS request and the answer comes back; four malformed lists refused 400 `field_value` at
  `/uiValues` before anything is sent).
- **E90 a dropped opening prop.** `planStructurePropFollows` returns the follow-ups and the `prop` values the command
  itself wrote that named no portal child and were cleared; the command's answer carries them in a new optional
  `warnings` list (`opening_prop_dropped {entityId, openingId, prop, message}`), the command still applied. Type doc
  (`StructureOpening.prop`), `features/voxel/structures` and the tool docs say `prop` is the id of a child object with
  a `voxelPortal` standing in the opening and how one is added. Test: `voxel-structures.test.ts` over HTTP against a
  real backend: a structure made with `prop: "sf-door"` answers the warning and stores no prop; a later edit and the
  copy that names its own leaf answer none.
- **E101 the revision to send next.** `followed` and `stepRevision` documented (`concepts/editor-and-api`,
  `features/voxel/dressing`, the `tl_command` tool docs); MCP `tl_command` answers `nextExpectedRevision`
  (`stepRevision` when the step ran follow-ups, else `revision`; none for a voxel world op). Test:
  `large-plants.test.ts` through MCP (in-memory transport, real backend): the `setMaterial` naming a dressing with a
  new large species answers `followed` setMaterial, setMaterial, setAssetOptions, `stepRevision` = revision + 3 =
  `nextExpectedRevision` = the project's revision; a command at `revision` is refused `revision_conflict`, and the
  test's undo sent at `nextExpectedRevision` is accepted. Seen while testing: the follow-ups come with the material
  naming the dressing (a `setDressing` before any material names it runs none).
- **E104 a Play lost to a restart.** `play-restart.ts`: the backend writes its live plays (id, project, presented)
  to `<dataRoot>/.live-plays.json` from the play manager's start, present and stop (not after its close, so a stop
  of the backend keeps the list; a kill leaves the last one); the next run reads it once at start, empties it, logs
  how many, and `livePlay` (every play route) answers those ids, for their project, `play_ended` (404) with `ended
  {reason: backend_restart, presented, at}` for an hour. Test: `packages/backend/src/play-restart.test.ts`, HTTP
  against real backends on one data folder: the list on disk while a presented play runs; after the backend's close
  the next run answers it `play_ended` on observe, diagnostics, control, screenshot and stop; an unknown id stays
  `play_not_found`; a run after one that held no play no longer answers it as lost; a play not yet presented says
  so, and another project's route does not answer it.
- **E93 a script paint of a structure's cells.** Test first (`tools/voxel-bench/world-host-grids.test.ts`, "a
  script's paint of a structure's cells"): a real runtime with a house grid streamed in real workers and the game
  host's presentation capturing the batches; a script paints the whole house (ball of 4.5 m, material 13) as soon as
  its cells are in; at the batch carrying the paint's swap, every storage chunk of the house's grid drawn holds the
  new material and none the old, and once the grid sends nothing more no draw of it holds the old. **It passes: no
  fix.** Not covered: the house drawn through level nodes (Skyforge's `levels: nodes`): with the focus 21-39 m off,
  `level0: 4` and a 1 m collision ring, this Node run (no page) still drew every chunk, the world's and the grid's,
  at level 0 (levelChanges 0); not hunted further (noted for after).
- Size: `livePlay` moved out of `makePlayRoutes` (831 → 815 lines, ratchet updated), the observe bounding out of
  `bootstrapPreviewM3`, the relay's list reading into one helper in `usePlaySession`.


**Check** at 239152ca: GREEN, 374 s (1,043 unit files, boot 5; memory peak 10.4 GB, load peak 15.3).

### 49h.8

**Far-field glow** (G32). Run time only: no stored, shipped or cached-on-disk format changed (the far cache's look words
and baked files as they were; the glow is baked at upload). Defaults in §7.
- **The palette.** `voxel-far-glow.ts`: `farGlowPalette(look, means)` gives every material's far glow by the light
  volume's own rule (`volumeLookGlow`: glow colour × strength × the mean of what its glow draws, the tint alone before
  the means are known), 0 where it does not glow; `FarBrickPalette` takes it at each draw beside the colours and marks
  a word changed when its colour or its material's glow changed, so resident coarse bricks holding it are baked again;
  the world's draws ask for a draw again when the texture means arrive (`glowChanged`, beside the volume's bounce).
- **Coarse bricks** (`@thirdlight/voxel` far-bricks-shade.ts): `farGlowShare` (the glow over the word's far colour,
  the channels' sums, square-root coded up to `FAR_GLOW_RATIO_MAX` 16), `bakeFarBrickGlow`, `farBakedGlowAt` (the
  shade's read on the CPU); `FAR_BRICK_GLOW_BYTES` 1, `FAR_BRICK_SAMPLE_BYTES` 6, `FAR_BRICK_GPU_BYTES` 3,645 →
  4,374. The atlas's third sample store `glows` (r8, filtered) in step with the distances and colours (one
  `allocate` for the three, the fine builder's too); `FarBrickTextures.glow` = the filtered colour × the filtered
  ratio, returned by `shade` from the same colour read.
- **Fine bricks and far meshes** read their words' glow from `FarGlowTable` (a read-only storage buffer, a vec4 a
  material, sent only when a value changed): `FarFineShade` blends the two heaviest words' glows by their share, the
  far meshes read it a vertex at a time as their colour. The visibility shade, the direct march and the far meshes set
  it as their emissive (unlit, after the light). At low the town draws no fine bricks (`fine` null in the headroom
  run), so only the coarse path is seen in a picture.
- **Texture units** (`voxel-texture-units.test.ts`, the bound unchanged): far shade 0/16 textures, 2 fragment storage
  buffers (was 0/15, 1); every other program as 49h.6.
- **Tests**: `far-bricks-shade.test.ts` (a lamp material's word gives its glow at any wetness, rock 0; a glowing
  word's byte reads back as its glow over its colour within 3 %, past the top 255, a dim glow 1; a brick of rock with
  a lamp strip: every sample's byte its word's share, the lamp samples carrying it, the rock ones 0; the filtered read
  at a lamp sample = colour × ratio, halfway to a rock sample a part of it, at the rock sample none),
  `voxel-far-glow.test.ts` (a glowing record gives glow × strength × its flat colour, a dark and a zero-strength one 0,
  a masked mean scales it; the table sends a palette only when a value changed; the far mesh material carries the
  emissive and `glowChanged` makes the palette stale), `voxel-far-view.test.ts` (the atlas's three regions are
  `FAR_BRICK_GPU_BYTES`; the shade's top-level reads 13 → 14), `bench-far-glow.test.ts`, `picture-list.test.ts`.
- **Far bytes and the far pass** (recorded, never a gate; staging, capped scope, low, WebGPU, 1280 × 720, 30 Hz;
  `run.mjs headroom --quality low --cap 30 --rounds 1 --copies none --scales none`, before at c20609a8 and after at
  881f7430, `~/.cache/thirdlight-phase49h/work/49h.8/perf/low-{before,after}.json`): the same selection both times
  (1,037 nodes, 17,953 bricks at the fill's end); far GPU bytes 80,621,639 → 95,036,082 (+14.4 MB, +17.9 %; the
  visibility target's 8.2 MB unchanged, so the atlas and draws +19.9 %); GPU `far` 3.62 ms (spread 0.43) → 3.42
  (spread 0.31), frame GPU 10.00 → 10.27 ms: no change resolved. Row 57 of `perf-recommendations.md`.
- **Pictures** (`run.mjs pictures --only …`, staging's town far cache current: revision 2033 both), opened beside 49h-s's
  pack (`gate-phase-20261206-083413`):
  - L55 the far glow at night (new id; `~/.cache/thirdlight-phase49h/work/49h.8/pics-l55b`). Sees: the whole town as
    far bricks (no chunk drawn, 1,137 far nodes), every house's roof glowing a warm salmon orange (the roof tile's
    colour, brightened) on a black night, the rows of houses readable by their roofs. Wrong: the glow reaches the top
    of the gable walls under the roofs (stone and plaster gables read a greyer orange, their windows as dark slits),
    and the eaves have a thin grey-white rim: a coarse sample is 2 m, and the glow's ratio is filtered across it onto
    the walls' colours (the coarse glow's documented spread); the hue is the roof's colour, not the glow's own
    `#ffb060` (the coarse glow's documented hue). Takes from 600 m and 400 m were refused (3.9 % voxel share: only the
    glow shows at night), so the camera stands at L16's place. Sure: yes.
  - L4 street at night. Sees: the street at night, the five warm lamps on the fronts, fences and ground. Wrong:
    nothing; as the pack. Sure: yes.
  - L16 town from 250 m. Sees: the town as far bricks by day, roofs, walls and the valley behind. Wrong: nothing; the
    same picture but a few houses at the frame's edges outlined a node level otherwise (the far selection). Sure: yes.
  - L17 town from 600 m. Sees: the town a coherent patch in the valley. Wrong: nothing; as the pack. Sure: yes.
  - L45 street at night, light volume (`pics-vol2`). Sees: L4's street with the volume's bounce, no blotch in the
    pools. Wrong: nothing; as the pack. The first take (`pics-vol`) had two faint blobs on the right house's roof
    slope (a dull red and a dull green, pixel values about 30 of 255) that no earlier pack and the second take have:
    the volume's run-to-run spread, not this item (no glowing material in that run; the far glow is the far field's
    alone). Sure: yes (the blobs: not certain of their cause).
  Not seen in any picture: the fine bricks' glow (no fine bricks at low on the town), a far mesh's glow (the town
  draws bricks), a glow edited live in Play.

**Check** at 881f7430 with this item's docs and bench camera uncommitted: GREEN, 378 s (1,045 unit files, boot 5;
memory peak 11.8 GB, load peak 13.5). The slow-list files the change reaches run before it, green: `far-fine` (the
foreseen fine bytes), `voxel-far-fine`, `voxel-light-volume-glow` (42 s together), `far-world` (147 s).

### 49h.9

**Dressing fields** (E96, E99; H2 and H3 exactly as worded, add-only within dressing format 1; nothing else stored).
Defaults in §7.
- **Schema** (project-model `dressing.ts`): a species' `piece?` (validated as a model object's piece, 1–128
  characters; canonical order `model, piece, class, …`; passed to the scatter rule as `asset: {assetId, piece}`) and
  the condition `area?` (`@thirdlight/voxel` `dressing-rules.ts`: `DressingAreaBox {grow, min, max}`, the eleventh of
  `DRESSING_CONDITIONS`, checked last; `dressingRule` keeps the inside and outside boxes as flat lists; validation
  refuses an empty list, a bad `grow`, a corner not three finite numbers, min past max, an unknown key). Both rebuilt
  field by field by the canonicalizer (boxes in the order given).
- **Commands**: `setDressing` refuses a piece the model's current file does not hold (`reference_missing` at
  `/args/dressing/species/<i>/piece`, the file's pieces named), from the pieces the host reads of each model a species
  names a piece of (workspace `dressing-pieces.ts`, project-model `modelPieceNames`: the adapter's piece rule on the
  GLB's top-level nodes); only a new (model, piece) pair is checked.
- **Runtime**: the large class stamps the piece alone (`buildPropStamp` and `propStampKey` take the piece; the stamp
  cached by the file's digest and the piece; a placement's key names it); the cover and the plants' draws already take
  `{assetId, piece}`. A large species whose boxes alone changed makes again only the tiles of the boxes that came or
  went (`changedLargeAreaBoxes`, grown by the reach); the first inside box or the last one going is the material path.
- **Editor**: the Dressing card's species show a **piece** choice when the model's file holds two or more pieces (from
  the editor's loaded model file; a new model goes back to the whole file) and an **Area** row (add a box, its grow
  side, six corner numbers, remove); the Rules rail names `area` with the box that keeps a point out.
- **Exporter**: nothing changed: the dressings block ships each record as stored.
- **Tests**: `dressing.test.ts` (the round trip keeps both, canonical order, absent stays absent; ten bad forms
  refused; the rule carries the piece), `dressing-rules.test.ts` (eleven conditions; an outside box gives why-not
  `area`, faces in, a box over the ground keeps nothing out, inside boxes, an outside box within one, named after
  material), `large-plants-regrow.test.ts` (a box-only change names its boxes and no material; the first inside box,
  the last one going or any other change is the material's), `large-plants.test.ts` over HTTP against a real backend
  (an outside box on tile (0, 0): one tile made, `tile_0_0.json` alone written, no plant in the box; the box made 3 m
  deeper: one tile, the plants past its reach where they stood; a first inside box: both tiles written, every plant in
  it; three undos give the folder back; a piece `branch` refused naming `"trunk", "crown"`; piece `trunk`: the same 35
  candidate keys, every trunk cell whole, no crown cell over any plant, the record stored with its piece, the undo
  giving the folder back), `dressing-edits.test.ts`, `world-rules.test.ts`, `bench-card-kit.test.ts`,
  `descriptors.test.ts` (the descriptor's `piece` reached).
- **Pictures** (`run.mjs pictures --only …`, staging's town far cache current: revision 2033 both before, 2037 both
  after), opened beside 49h-s's pack (`gate-phase-20261206-083413`):
  - L56 a card kit kept off a box (new id, run `cards`; `~/.cache/thirdlight-phase49h/work/49h.9/pictures2`). Sees:
    the empty lots at noon covered in tall mauve-pink card clumps (the kit's bloom piece), a bare rectangle of grass in
    the middle of the view where the box is, its sides straight, cards on every side of it and nearer the camera; no
    low green or small yellow clumps anywhere (the kit's other two pieces). Wrong: the pink reads mauve under the noon
    light; the first take (`pictures`) drew the cards' cut-out texture (the bench model maker's fixed green mask) and
    hid the pieces' colours, so the kit's cards are opaque in the final take. Sure: yes.
  - L25 the meadow. Sees: grass clumps over the lots, the gravel road with flowers on its verge, the houses. Wrong:
    nothing; the same picture as the pack. Sure: yes.
  - L26 the reeds. Sees: the pond's reeds inside the stone rim, open water in its middle, grass round it. Wrong:
    nothing; as the pack but the water's ripples (its time). Sure: yes.

**Check** at 5bdf8374 with this item's docs, bench and fixes uncommitted: RED, 385 s (1,050 unit files: the
descriptor's new `piece` not reached by a test base, and a manual link the reference's re-split moved; boot 5); both
fixed, `check --failed` GREEN, 35 s. The slow-list file the change reaches ran before it, green: `large-plants-km`
(41 s).

### 49h.10

**Stamped props that do not collide as cells** (E91 first half; H4 exactly as worded, add-only in project schema 8;
nothing else stored or shipped). Defaults in §7.
- **Schema** (project-model): the model component's `stampNoCollide?: boolean` beside `stamp` (`types-v2.ts`,
  validated a boolean in `components.ts`; the model component is stored as sent, so absent stays absent);
  `stampCellsPass` in `model-stamp.ts` (a stamped object with it on). The scripts' read table re-pinned (a new
  optional field, same schema version).
- **Commands**: `setComponent` carries it (`v3.ts` field order; `null` removes it, `content-ops.ts`); the same value
  answers `no_change`; the prop overlay's writer reads nothing of it (its bytes do not move).
- **Voxel** (`collision-pass.ts`): a passing box (a turned box in lattice cells, grown by half a cell along its axes)
  and `collisionForms`, which gives a derive unit's whole prop cells inside a box no form for collision alone;
  `deriveChunk` and `deriveCollision` call it at level 0 from the unit's pieces (`DerivePieces.pass`, carried by the
  derive job's `pass` from the section and collision-only derives' hosts). `VoxelStreamer.setCollisionPass(id, box)`
  derives the resident chunks the old and new box reach again in one group.
- **Runtime**: `RuntimeVoxels` gathers the stamped objects with the flag as they arrive, reads each one's box once
  (`modelBoundsBox`: its model's recorded bounds at its world transform) and hands the list to each world through
  `stampProps`; `WorldPasses` (`collision-passes.ts`) gives it to the world grid's streamer and every structure grid's
  (turned into the grid's frame), and to streamers made later; an object leaving takes its box back.
- **Editor**: the model component's Inspector shows **Stamped cells do not collide** below **Stamped** (the
  descriptor; off by default, omitted when off). No browser test beyond the boot check; nothing drawn changes, so no
  picture.
- **Exporter**: nothing changed: scenes ship their components as stored, and the model rows' bounds already ship.
- **Tests**: `tools/voxel-bench/stamp-pass-collision.test.ts` (region files on disk, a streamer deriving in
  `worker_threads` workers, Rapier through physics-rapier's port, the deck's own 0.2 m box collider): without the flag
  a walker (autostep 0.3 m) is stopped short of the deck by the cells' 0.5 m step and a dropped capsule rests at
  0.5 m on a chunk body; with it, handed before the world streamed or after (the chunks derived again), the walker
  crosses onto the collider and stands at 0.2 m on `deck`, a drop rests at 0.2 m, the ground off the deck as before;
  the sections' navigation and light bytes are the same with and without the flag, the same count of blocking cells
  (over 64), the collision boxes differ. `model-stamp.test.ts` (round trip as stored, absent stays absent, canonical
  twice the same bytes; a non-boolean refused; only stamped objects with it on pass). `voxel-props.test.ts` over HTTP
  against a real backend (set: stored as sent and the world folder's files the same; the same value `no_change`; `1`
  refused; `null` clears it: absent again, the folder the same). `voxel-worlds.test.ts` (each world given the flagged
  Static object's box once, its centre and half extents from its scaled, turned bounds; a plain or non-Static one
  none; taken back when it leaves). `descriptors.test.ts` (the descriptor's field reached).
- **Not built** (noted): an exact per-object cell list (cells of another stamped object inside the bounds pass too,
  documented); a piece of a model file keeps colliding (no recorded bounds).

**Check** at e29ba871 with this item's docs and tests uncommitted: RED, 381 s (1,052 unit files: the scripts' read
table's pinned digest moved with the new optional field; boot 5); re-pinned, `check --failed` GREEN, 33 s. The
slow-list file the change reaches ran before it, green: `tools/voxel-bench/collision.test.ts` (with the item's tests,
53 s).

### Close fixes (49h-b)

The independent review's list (`~/.cache/thirdlight-phase49h/work/close-b/review.md`), each fix tested at its boundary:

- **MUST 1 (e4afdf23).** The three checklist's culled-copies row names `renderer.backend.device.limits` (the copy
  pools' limit) and what breaks if it moves: the limit reads Infinity and a pool past the binding size stops drawing
  with no Problems note.
- **MUST 2 (e4afdf23).** The request ids are out of the three bench headers (the case described); the rest of the
  diff's comments name only picture ids.
- **SHOULD 1 (c0bb995f).** `packages/runtime/src/collision-passes.test.ts`: a deck turned 30° through
  `modelBoundsBox` → `latticePassBox` → `collisionForms`, in the world grid and in a structure grid yawed 20° and
  moved: the cells giving no collision box are exactly those whose cube meets the turned bounds (judged in world
  metres from each cell's corners on the deck's axes; dozens each side, rounding decides under 5 %). It passed as
  built (§9 49h.10's claim holds); with the grid's turn left out of `latticePassBox` it fails.
- **SHOULD 2 (c0bb995f).** `stamp_pass_no_collider`: one Problems line an object whose cells do not collide and that
  has no `collider` (backend `stamp-pass-problems.ts`, after any change, withdrawn when it gets one, the flag goes or
  the object goes). Over HTTP in `voxel-props.test.ts`: the line once; gone with a collider; back with its undo; gone
  when the flag is cleared. The backend may import project-model's `model-stamp` (4c579599, its own commit).
- **SHOULD 3 + the all-white NOTE (c0bb995f).** `GpuErrorLog.captureCheck`: refuse the first capture of a run of
  errors, then `stale`. Tests: `gpu-errors.test.ts` (the log's runs; a capture refused, then the picture marked stale
  with frames 1 to 2, an all-white one in the run refused, quiet frames clean; all white without errors a picture),
  `screenshot-answer.test.ts` (the note through the answer, the UI overlay, the bridge validator and the socket's
  parser; refused on a failed answer at both hops), `play.test.ts` (over HTTP the route answers `stale`).
- **SHOULD 4 (c0bb995f, 06a92245).** `far-bricks-shade.test.ts`: a black and a near-black glowing material's brick
  gives its glow's whole strength back (within the byte's step) where it gave none; colours over the floor, a
  saturated red too, keep their ratio and their colour exactly. The bake (`farGlowShare`, `farBakedGlowAt`) and the
  draw (`voxel-far-brick-field.ts`) share `farGlowColour`'s rule. §7.
- **SHOULD 5 (c0bb995f).** `surface-table-refresh.test.ts`: three's own observer (through `setupObserver` with the
  rules) of an unchanged draw reading the cache: one full refresh when the table outgrows its first 16 rows (a new
  buffer in the lookup's node, twice the rows), none while the buffer is kept; a draw not reading the cache keeps
  three's answers. Without the rule it fails. Checklist row for `surface-cache-read.ts`.
- **SHOULD 6 (06a92245).** The fires run opens the Play build in Node as the page does (`openRuntimeContent` over the
  build's files fetched in the game's frame) and reads the Problems list: v5, the flame texture found by the
  catalog's lookup as a texture, no `effect_asset_missing`; a problem of the run otherwise. Found: the texture is
  **among the start's rows** (every project effect is a project-wide root of a v5 build), so L54 is not E106's
  catalog-only case; that path stays proven by `effects-option.test.ts` only (roadmap note). The bench's and the
  picture list's words that said "only in its catalog" corrected.
- **NOTE, the far-shade bound.** `voxel-texture-units.test.ts` also counts the bricks' direct march (a far view with
  the visibility pass off) and the far meshes: far shade 0/16 (vertex/fragment), 2 buffers; direct march 1/16, 3;
  far meshes 2/11, 1. All within 16.
- **NOTES left** (roadmap, "From the 49h-b close"): overlapping worlds' pass boxes, the fixed `.tmp` name, one lookup
  for the effects. The NOTE on refusing a bad `piece` and the "Needs the owner" items go to the acceptance page.
- **Pictures** (staging's town far cache current, revision 2037 both; `.../close-b/pics54/`, `.../close-b/pics55/`,
  each taken and settled), opened beside 49h.6's `pics-l54` and 49h.8's `pics-l55b`:
  - L54 fires in Play. Sees: two fire clusters of soft orange teardrops, points up, fading toward their tips, the
    ground round them lit warm by their flicker, the dark lot and hills behind. Wrong: the third fire is not seen
    as its own cluster (behind or merged with the right one, as in 49h.6's picture). Sure: high. As before; the run's
    build facts: v5, the texture a start row and in the catalog, no `effect_asset_missing`.
  - L55 far glow at night. Sees: the town's roofs glowing orange in rows on black, gables with eaves' grey rims as
    before. Wrong: what 49h.8's read named (the roof's hue, not `#ffb060`; grey eave rims). Sure: high. As before
    (mean colour of the lit pixels 185, 116, 77 in both). The first take with a per-channel floor showed the roofs
    grey-pink (mean 159, 127, 125): seen, the floor changed, retaken.

**Check** with the fixes and docs uncommitted (at 06a92245): RED, 394 s (1,054 unit files, boot 5):
`heightmap-import-box.test.ts`'s undo after the large import failed with ECONNRESET on its send and on its one send
again (the request after the far build held the test's loop; the next test then found the redo stack empty). Not shown
to come from these fixes (the Problems check after a change reads the content held in memory); `tests/support/resend.ts`
now sends again up to four times while the socket is gone (each reset socket leaves fetch's pool, so a stale second
one is passed over). `check --failed` GREEN, 54 s. No slow-list file was touched.
