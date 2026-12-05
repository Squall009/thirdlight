# Plan — phase 49h: the second fix pass from the game projects

**Status: APPROVED 2026-12-05 by the owner: §6 q1 and q4 answered the same day ("I agree with all of this"), q2,
q3 and q5 at the handoff ("The default for those three questions are fine": yes to each; H1, H2 and H3 approved).
49h-a building.** Two sub-phases, each on its own branch
in the worktree `~/projects/thirdlight-p45` made from `phase-49h` (this plan on main 7f4c8625): **49h-a**, voxel
material textures streamed by material (the texture cluster, which blocks Play in every game), then **49h-b**, the
rest; each merged into main and deployed at its close on the owner's word. Phase 50 (vegetation) waits until both are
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

## 3. Format entries (only those the owner picks, §6)

| # | Entry | What changes |
|---|---|---|
| H1 | Voxel material textures shipped by material (§2f; owner agreed 2026-12-05) | A build ships each voxel material's own KTX2 a map (as imported, never re-encoded) and lists them in its manifest with their sizes and levels, instead of one joined array a map; the page assembles a slot pool. Versioned, add-only step of the build manifest; the project's stored texture assets are unchanged. Any packing of the maps (2f.5) is the page's, derived, not stored. |
| H2 | A dressing species' optional `piece` (E96) | Names one piece of the species' model file (as scatter rules take `{assetId, piece}`); absent: the whole model. Add-only. |
| H3 | A dressing species' optional `area` condition (E99) | A list of boxes (world metres), each `inside` or `outside`; read by both classes in the same rule pass. Add-only. A painted mask channel is a later step. |

None for anything else in §4: they are run-time, derived, docs or tool changes.

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs.

### 49h-a — voxel material textures streamed by material (branch `phase-49h-a`)

| Item | Builds | Proven by |
|---|---|---|
| 49h.0 | **Opening.** three.js check (assess only); `df` (the disk reached 99 % in 49g); the slow list run once; the engine's answer pages for Temporal and Skyforge (§2e, and what 49h will build); a **texture-unit count test** of every voxel program (near surface with sets, the volume, the sun field, clusters, decals and the see-through mask; kit pieces; far shade; liquid; gas; ground cover) under the worst scene, recording today's counts (the over-16 ones are 49h.2b's and 49h.3's targets, not yet a red). The before: Play start and first build time with 62 sets (a neutral bench project of that size), the import cache's disk, the near pictures. | the answer pages; the counts and the before in §9 |
| 49h.1 | **Material sets encoded once, shipped by material** (H1; G35, E102, G19). The backend encodes each material's maps once at import (KTX2 kept as given, never re-encoded), cached by digest; no join, no project-wide array; a refused write (disk full) named in Problems; old array files evicted from the import cache; the build manifest's H1 step lists each material's files, sizes and levels; the exporter ships them; the materials manual drops the one-size rule and the set limits, naming the real bounds (the tier's pool, 256 layers a pool). | unit (backend, real files): 512 materials' sets import and build with no join and no second encode (encoder jobs counted); a changed material re-encodes itself alone; a restart mid-build resumes; the manifest round trip; an export served statically lists and serves the per-material files (the boot check's export) |
| 49h.2a | **The slot pool and its streamer.** A GPU slot array a map, its slot count from the tier's texture budget (capped by the device's layers); the material table pointing at a slot (or the thumbnail); requests from the materials the near chunks hold, by distance, prefetched along the travel direction; least-recently-near eviction; layers transcoded in a worker and uploaded a mip at a time; a full pool falls back to thumbnails with a diagnostics count and a Problems note, never a failure; diagnostics: resident, wanted, misses, uploads a second. The Scene view and Play use the same path. | unit (Node): the residency policy over chunk material lists (a world of 512 materials, a moving eye: wanted ⊆ resident within the pool, eviction order, prefetch ahead; counts, no time); the transcode and upload with real files in a worker; a bench world of 512 materials (neutral, generated) plays at low with Play starting and the pool holding the near materials; a 150 m/s travel run recording misses and thumbnail time (recorded, never a gate) |
| 49h.2b | **Thumbnails and the 16-texture budget.** The 128² colour thumbnail atlas of every material, always resident, drawn while a material streams in or when the pool is full; the maps packed so the voxel programs stay within 16 textures with the atlas (49h.0's count test now a bound for the near voxel and kit programs); D699's fallback no longer sticky and no longer white. | unit: the count test ≤ 16 for near voxel and kit programs in the worst scene (WGSL built, no GPU); the atlas holds 4,095 thumbnails within 8192²; pictures: the town at low and medium, a 512-material world near and at 200 m, a streaming-in sequence of stills (motion unverified) |
| 49h-a close | Review, fixes, the phase run, the read against 49g's pack, the acceptance page, merged on the owner's word. | as every close |

### 49h-b — the rest (branch `phase-49h-b`, from main after 49h-a's merge)

| Item | Builds | Proven by |
|---|---|---|
| 49h.3 | **Every other voxel program within 16 textures** (E88, E105). The far shade out of the clustered local lights (its hits lie past their reach) and its page tables packed; the see-through's cell mask and cut columns in one texture; the count test a bound for every voxel program. | unit: the count test green for all voxel programs; pictures: the far field and a see-through camera on the town at low, textured (E105's case) |
| 49h.4 | **Static props drawn in Play** (E92). Traced with a unit test of the static merger driven by the real view culler and a Play camera; the fault fixed; a diagnostics count of merged cells drawn in view against cells; a picture of Static (stamped) props in Play added to the set. E100 checked after. Bound: 90 minutes of tracing. | unit at the merger (the view's draw range covers the members in view; counts); the new picture opened |
| 49h.5 | **GPU failures seen and named** (E97, E98, E103). Ground-cover atlases start at what their first sets need and grow; a pool that would pass the device's binding limit is refused with a Problems row and a diagnostics error naming the cover; the device's uncaptured errors counted with their newest message in diagnostics and Problems; a screenshot answers `screenshot_failed` (or stale, with the frame numbers) after GPU errors or on a blank image; new effect batches built within a per-frame budget; the page reports its last frame phase on a watchdog. Bound: E103's cause hunted 60 minutes at most; the budget lands whatever is found. | unit: an atlas of N points holds less than 2N plus a block; a pool asked past a fake limit errors instead of growing; the error listener with a fake device; a blank capture fails; 19 effect starts in one update build at most the budget's batches (counts); a bench run of 20 species and 19 effects (recorded) |
| 49h.6 | **Materials reach every drawer** (E106, E91 second half, G34, E94, E95). Effect textures and models found in the catalog as every other reader does, with a Problems line when one can't load; a stamp's colour from the model's mapped project material or extracted texture means before its embedded images; kit pieces' glow from their material's emissive with the ORM alpha as the mask; kit pieces tinted by their cell material's colour (q5); the Blender kit template writing kit format 2 with `material`. | unit: a catalog-only effect texture loads; stamped colours equal the texture means (not white); the kit look carries emissive with the binding count unchanged; the piece colour reads the table; the template's record writer gives `{kitFormat: 2, material}`; pictures: fires in Play, a lit kit strip, day and burnt roof edges |
| 49h.7 | **Tools, answers and the backend's exits** (E89, E90, E101, E104, E93). `tl_game_observe` and `POST /play/<id>/observe` take `uiValues` fitted in the observation's bound; an opening's dropped `prop` answered with a warning and documented as a child object id; `stepRevision` documented and returned by `tl_command` as the revision to send next; `tools/start.mjs` exits non-zero when the backend dies by a signal it did not forward, the stop's signal logged, a Play lost to a restart answered `play_ended {reason: 'backend_restart'}`; E93's test, a fix only if it fails. | unit and HTTP against a real backend for each; the wrapper test with a child that kills itself |
| 49h.8 | **Far-field glow** (G32; owner 2026-12-05: yes). A glow palette by look word (glow × strength × the mask's mean) drawn as an unlit term by fine bricks and the far mesh; coarse bricks carry a glow share; the far bytes recorded in perf-recommendations. Run-time only. | unit at the far palette and the brick bake; a far picture of a glowing structure at night (new id) |
| 49h.9 | **Dressing fields** (E96, E99, only if q2 approves H2/H3). `piece` on a species (validated, canonicalized field by field, passed to the scatter rule, the large class stamping that piece; the Dressing card lists the file's pieces); `area` boxes (inside/outside) read by both classes, a changed box remaking only its tiles. | project-model round trip; HTTP command tests; rules unit tests (why-not `area`); a picture of a card-kit dressing kept off a box |
| 49h.10 | **Stamped props with their own collider** (E91 first half, if q3 keeps it): an object with a `collider` is stamped for light, walk graph, far colour and cover, but its prop cells do not collide. | unit with Rapier and a real streamer: a body walks a stamped deck with a collider with no 0.5 m step; one without still rests on the cells |
| 49h-b close | Review, fixes, the phase run, the read, the acceptance page, the answer pages updated with what was built; merged on the owner's word. | as every close |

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

## 8. Progress

| Item | Status |
|---|---|
| 49h.0 | DONE 2026-12-05: three 0.187.0 newest; df 20 G free; slow list 29 files 321 tests green; answer pages for Temporal and Skyforge; voxel texture-unit ratchet test (over 16 today: near surface 18, +decals 20, kit +decals 17, far shade 20); 62 × 2048² bench sets build 1,657 s on 1 encoder thread, cache 254 MB. §9 |
| 49h.1 | DONE 2026-12-05: H1 built: each voxel set's texture one KTX2 a map, made once (KTX2 as stored), encodes started at binding; builds list `voxelMaterialMaps`; pages make arrays from the files (one helper, mip parts); no join, stand-ins gone. 62 × 2048² sets: 1,035 s (was 1,657), 208 MB (was 254). Check GREEN 385 s. §9 |
| 49h.2a | not started |
| 49h.2b | not started |
| 49h-a close | not started |
| 49h.3 | not started |
| 49h.4 | not started |
| 49h.5 | not started |
| 49h.6 | not started |
| 49h.7 | not started |
| 49h.8 | not started |
| 49h.9 | not started |
| 49h.10 | not started |
| 49h-b close | not started |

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
