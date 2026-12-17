# Plan — phase 62: prop sets' shadows, refresh and programs (walking hitches, fixes 1–4)

**Status: APPROVED by the owner 2026-12-17 with all four defaults. Reviewed (verdict after §9, binding).** Written
from a read of branch `perf-hitches` at `3ada9fae3` (main at `3cc4a767f`, phase 61 merged and deployed, plus the
investigation's bench, brief and D1700–D1703). The branch is renamed `phase-62` when the phase starts. The owner chose
fixes 1–4 of `docs/briefs/perf-hitches-2026-12-17.md` (owner 2026-12-17); fix 5 (fewer set draws) is left out (§12).
One small item is added: a profile capture that needs no keyboard. Lean run (owner 2026-12-10): one
`tools/gate.sh check` before the merge; no close review, acceptance page, pictures or perf rounds.

## 1. Where this comes from

TOP Reborn's desktop export on low cannot hold 30 Hz while walking and turning. The brief measured a TOP-shaped export
on this host (Iris Xe, 1280 × 720, low, 30 Hz cap; `tools/voxel-bench/top-shaped-cli.ts`). It is not streaming. It is
a steady cost per held instance set, plus small arrival spikes.

- **Town, page ms a frame (budget 33.3).** All on: town-walk 49.6, town-turn 57.7. Sets casting no shadow: 36.2 and
  38.8. Sets static (the cached static map): 42.0 and 41.9. Props off: 11.0. Open land: 7.6–9.
- **Where the 38.6 ms of the sets go.** Main passes about 14.6; the dynamic sun shadow map about 13.4; culling and
  levels about 2.6. Inside the first two, three's per-draw `needsRefresh` (`NodeMaterialObserver.equals`, the motion
  vectors' wrap) is 147 ms a second, about 7 ms a frame: set meshes are not three-static (D1700).
- **Static map redraws while turning (D1702).** With the sets static, turning draws the static map again in 224 of
  913 frames (walking: 204 of 1,886), 12–14 ms each, worst 97 ms. This is why "sets static" gave back only 7.6 ms.
- **Arrival spikes (D1701).** The sets' shadow-pass node programs are built in drawn frames as sets arrive: 473 on a
  150 s edge walk, 1,128 arriving in the town. The edge walk loses 0.30 s (export) in 150 s: 16 intervals over, worst
  67–117 ms. A walk back after the sets let go builds them again (15 frames over).
- **Exported start (D1703).** Every exported start throws 16 `ReferenceError`s from `game-page.ts`. Play throws none.

**Aim (corrected by the review).** Fix 1 gives back up to about 13 ms (the 36.2 ms reading is its bound). Fix 2's 7 ms
is counted inside the main passes and the shadow pass together, and fix 1 already removes the shadow pass's share: what
is left for fix 2 is the main passes' share, about 3–4.5 ms, less for draws three refreshes fully whatever `static` says
(Q4). The town goes from about 50 ms to about 32–33 ms on this host: at the 33.3 ms interval, not under it, and a frame
that draws the static map again goes over. Fix 5 (left out) is the next 5–8 ms. Fix 3 aims at no set
program built in a drawn frame after ready, on a first visit or a revisit. Fix 4 aims at zero page errors at an
exported start.

Expected size: about 7 days (§5; the review's Q9).

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| The key light's shadow is two maps: a static map drawn only when what it shows changed, and a dynamic map drawn every frame with the static depths copied in (`ShadowUnderlay`) | `three-adapter` `cached-shadow.ts` header, `CachedShadowNode.updateBefore` | Fix 1 needs no new shadow path: sets move from one map to the other |
| A static redraw has four counted causes: `turn`, `step`, `change`, `other` (`StaticMapSchedule`, `diagnostics().staticBy`). `change` comes from three places: the revision moved (`revision.value`), the dynamic pass met a static caster the static map does not hold (`d.missed`), or a held caster's material or version changed (`DrawnCasters.changed()`) | `cached-shadow.ts:595`, `:179`; `shadow-casters.ts:126` | `change` is not split today: the trace (62.2) splits it |
| The static and dynamic passes see only what three's walk sees: an object with `visible` false is skipped before the pass's filter | `cached-shadow.ts` `PassShadowNode.getShadowRenderObjectFunction`; three r187 `Renderer._projectObject` | A set draw hidden when the static map was drawn is not in it |
| A set draw is shown only while its cull wants it. With table rows (WebGPU) a draw is wanted when the view sees a block or a block is a shadow candidate; the "every block for a cached static map" term is off for rows (`!rows && …`). A shared draw is shown while one member wants it | `copies-gpu.ts:1036` `setWanted`, `:1097` `wholeUnneeded`; `copy-share.ts` `setWant` | Turning the camera shows set draws the static map was drawn without. The dynamic pass meets them, sets `missed`, and the static map is drawn again. This is the leading hypothesis for D1702 |
| A static set attaching bumps the revision "anywhere" (not within reach); a share of static members that changes (a member added, removed or moved) bumps it "anywhere" too | `adapter.ts:385` (`attached`), `:390` (`sharedChanged`); `copy-share.ts` `touched` | Every arrival of a static set redraws the static map wherever it lands |
| `DrawnCasters.changed()` walks every caster the static map holds, every frame, comparing material and version | `shadow-casters.ts:126`; span "key light static map check" | With about 800 set draws static, this walk is itself a per-frame cost |
| A set is static only if its entity is marked static (`markStatic`: `STATIC_KEY` on plain meshes). Sets of an unmarked entity (TOP's case) cast into the dynamic map every frame | `static-merge.ts:86` `markStatic`, `:97` `staticScopeOf`; `shadow-casters.ts:69` `isStaticCaster` | Fix 1 makes sets static casters by default |
| A static map pass draws a row with every copy of the set at its most detailed level (`staticAll`, `r.cap` instances, no indirect) | `occlusion-instances.ts:384` `drawCopies`; `copies-gpu.ts:563` `listOf(…, staticAll)`; `copy-rows-draw.ts` header | The static path for sets exists and is drawn with a 'static' camera kind already |
| The residency knows which sets move by themselves (`movesByItself`) and notices a holder moved by a script (its world compared at the next focus) | `instance-set-residency.ts` header, `InstanceResidencyHost` | The one rule for "a set never moves": no second test |
| three r187 `Object3D.static`: `NodeMaterialObserver.needsRefresh` returns early for a static object, skipping `equals` (world matrix, material version and properties, geometry attributes and index, lights). It still answers SHARED once per render id, FULL on an output target change and on disposed attributes. `RenderObject.needsUpdate` (the cache key) is not skipped (the static test there is commented out) | `node_modules/three/src/materials/nodes/manager/NodeMaterialObserver.js:1118`; `renderers/common/RenderObject.js:999`; `core/Object3D.js:359` | (corrected by the review) Static skips `equals` only, and only for a draw whose observer reaches it: `hasNode` (a material with any node property, such as the wind's `positionNode`), `hasAnimation`, dynamic instancing, a first draw and a velocity target answer FULL before the static test (`:1075`). Still seen by three for a static object: a material swap and a version bump or geometry change that moves the cache key (`RenderObjects.get`, `RenderObjects.js:156`, a new render object). No longer seen: the world matrix, material property values and texture transforms (with or without a version bump, when the key stays), attribute versions, index and draw range, the lights' shadow map size and spot map, the scene environment (texture, intensity, rotation) |
| A NONE refresh skips `updateBefore`, `updateForRender` and the bindings: object-group uniforms (`onObjectUpdate`) keep their last values | three r187 `Renderer._renderObjectDirect` (`:4074`) | Every per-object input of a set draw must be constant or covered by a refresh rule |
| Our rules wrap the observer's answer after three's, in one fixed order (`culled-copies`, `skin-palettes`, `gpu-copies`, `copy-rows`, `surface-table`, `see-through`). The `copy-rows` rule answers FULL when a row draw's pools, base, list, mode, output or state place changed | `observer-refresh.ts`; `copy-rows-draw.ts:203` `refreshOnRowChange`; checklist row `observer-refresh.ts` | A static row draw keeps its own refreshes through the existing hook; no new private hook is needed |
| The motion vectors wrap `NodeMaterialObserver.prototype.needsRefresh` (asked without velocity, then FULL kept one frame) | `motion-vectors.ts:207` `installMotionRefresh` | Its cost is three's `equals` underneath: static removes it too |
| A tiled set arriving is hidden until its programs are built (`hiddenWarmDraw`, kind `copies`), compiled alone with `compileAsync(…, objects)` into the view's target | `program-warmer.ts:121`, `:165` `warmShownModels`; `environment-nodes.ts:987` `compileIntoTarget`; `copies-gpu.ts` `warmDraw` | Colour programs are warmed; shadow programs are not |
| The cached shadow node draws nothing during a precompile (`isPreCompiling`); three's `compileAsync` runs `updateBefore` per item but our node returns | `cached-shadow.ts:582`; `shadow-casters.ts:284`; checklist row `cached-shadow.ts` | A set's shadow-pass program is built in the first drawn frame that casts it (D1701, D1553 "compileAsync draws no shadow map") |
| A voxel world warms its shadow programs by held draws shown in the scene (`inScene`), on the shadow cameras' layer, kept until the view goes | `voxel-warm.ts:15-21`, `:111` | (corrected by the review) Not a proven pattern: D1553 ("compileAsync draws no shadow map") and D1701 (voxel shadow programs built after ready) say this path does not build shadow programs today. 62.5 traces it first (Q6) |
| Builds, pipelines and programs no object uses are kept 10 s (`RELEASED_BUILD_KEEP_MS`), then released | `node-builds.ts:38` `installBuildReuse` | Why a revisit after the sets let go builds again: the keep is the place to extend, not a second cache |
| `game-page.ts` makes the voxel worlds with `() => adapterRef.current` at line 1181; `adapterRef` is declared at line 1304. Between them the page awaits the asset preload (1238), the spline blobs (1249) and the worker's start (1255), while the worker already posts voxel batches. Their handlers call the getter: `eye`, `residency`, `scene`, `cover`, `warm`, `renderer`, `fluid`, `lamps` | `game-host/src/game-page.ts:961` `pageVoxelWorlds`, `:1181`, `:1304` | Each throw drops what that message carried. A dropped `warm` call would leave voxel programs unwarmed (the 5–7 voxel and crowd programs D1701 saw after ready) |
| The desktop shell reads `flags.txt` beside the program and the command line (`planSwitches`; `tl-` names are shell flags), sets the user-data folder per project (`shellUserDataDir`), and builds the game URL (`gameUrlFor`) | `desktop-shell/src/switches.ts`, `shell-config.ts`, `policy.ts:22`, `main.ts` | A capture flag fits the existing flag path; Steam's launch options reach the command line |
| The overlay's Save capture makes a capture (`makeProfileCapture`, `profileCaptureText`, `profileCaptureFileName`) and hands it to the browser as a download | `game-host/src/stats-overlay.ts:111`, `:164`; `profile-capture.ts` | The page has a capture already; only the trigger and the file's place are missing |

## 3. The design (foundations: the key light's cached shadow; §6 row 6, the culled-instance table and its shares; row 7, the profiler; the one program warmer and precompile gate; `node-builds.ts`'s build keep)

No new budget, window, instance path or cache.

- **Sets are static casters by default (fix 1, D1700).** An instance set's draws, and its model's shared draws, cast
  into the cached static map unless the residency's one rule says the set moves: `movesByItself`, or a script moved its
  holder (seen by the set's cull, which already compares its world each frame). A set that moved casts into the
  dynamic map until it has been still for `MERGE_QUIET_MS` (the static merge's quiet time), then rejoins the static
  map. The test is `isStaticCaster`'s existing `STATIC_CASTER_KEY`; no second test.
- **The static map holds every static set draw in its reach (D1702).** While the static map is drawn, every static set
  draw whose set reaches the map is shown for that pass, whatever the view's cull says. The draws come back to their
  cull's answer after. This is what `withEmptyInstanceDraws` already does for attribute-instanced batches. Then a turn
  shows no static caster the map lacks, and `missed` stays false. A row draw in a static pass draws `r.cap` copies at
  its most detailed level, as today.
- **When the static map is drawn again for sets.** A set arriving within the map's reach casts through the dynamic map
  until the map's next drawing for any cause (step, turn, change). It does not draw the map by itself. A set let go
  within its reach draws the map again once (its shadow must go). A static set's attach and a share's change report
  where they happened (`touched` with the set's sphere), not "anywhere". The per-frame `DrawnCasters.changed()` walk
  is replaced for set draws by the version the set reports when it changes (material swapped, paint, rebuilt).
- **Three-static set draws (fix 2).** Every set draw and shared draw is made with `object.static = true` (public in
  r187). Three then skips `equals`. What three would have seen, we report: one more rule in `observer-refresh.ts`'s
  fixed order (`static-draws`), answering FULL in the pass after a draw's change stamp moved. The stamp moves on: a
  material swapped or its version bumped (a script's value, the editor's highlight copy, a texture arriving), the
  wind's still mark changed, the holder's world moved, an attribute added or removed. A set rebuilt for paint, an
  impostor or LOD tuning is a new object (`replaceInstanceSet`) and needs nothing. A quality change rekeys lit
  programs through the cache key, which static does not skip. The `copy-rows` rule stays as it is. No new private hook.
- **A set's programs built when it attaches, and kept (fix 3, D1701).** The warm draw a set hands the warmer (kind
  `copies`) also names its shadow programs: one held shadow draw a program key, built in a held frame off the drawn
  ones, the way `voxel-warm.ts` builds the voxel shadow programs (62.5 traces how that path reaches a shadow pass and
  reuses it). A set joining a model already drawn needs no warm, as today. The builds and programs a set used are kept
  in `node-builds.ts`'s keep while their scene is loaded, not 10 s: a revisit reuses them. They go with the scene.
- **The start's order (fix 4, D1703).** `adapterRef` is declared before the voxel worlds are made. A worker message
  that needs the adapter before it exists is applied when it does, or dropped and counted (`droppedBeforeAdapter`);
  none throws.
- **A capture without a keyboard.** A shell flag `--tl-capture=<seconds>` (in `flags.txt` or Steam's launch options)
  adds `capture=<seconds>` to the game URL. A page with it (desktop or web) records the profiler from ready, and every
  `<seconds>` writes the window just ended as one capture (`makeProfileCapture`, frames over the interval plus 10 ms
  listed with their spans). In the desktop shell, a capture's download is saved without a dialog into
  `<user data>/captures/`; any other download keeps today's handling. On the web it is an ordinary download.
- **Counted (F1).** `staticBy` gains `missed`, `within`, `anywhere` and `look` (the parts of `change`); sets gain
  `staticCasters` and `dynamicCasters`; the warmer's `handed` gains `copies-shadow`; the build keep gains `pinned`;
  the page gains `droppedBeforeAdapter`; the capture writes `captures`.
- **Editor and Play alike.** One realization. The editor's selection draws an outline overlay (no material copy); a
  look override bumps the stamp.

## 4. Format additions

None stored. No command, manifest or export field. The shell flag `--tl-capture` and the page's `capture` query are
run-time switches, not stored data. Diagnostics only (F1): the counters in §3.

## 5. Items (the contract)

Unit tests in Node at the boundary each item changes; counts, never time. Built in this order. Each fix has a page
flag for the same-hour A/B (`?setShadows=dynamic`, `?setStatic=off`, `?warmSetShadows=off`), as 61's `?shareRows=off`.

| Item | Builds | Proven by | Days |
|---|---|---|---|
| 62.0 | **Opening.** three.js check: `npm view three version` (0.187.0 pinned); a newer release's notes read against `docs/three-upgrade-checklist.md`, the rows `cached-shadow.ts`, `observer-refresh.ts`, `motion-vectors.ts`, `program-warmer.ts`, `node-builds.ts` first; assessment in §11, no update. `df -h /`. Branch renamed `phase-62`. New rows take D1704+ in the perf-hitches block. | Results | 0.1 |
| 62.1 | **D1703.** `adapterRef` declared before `pageVoxelWorlds`; a handler needing the adapter before it exists is applied once it does or dropped and counted. Trace: what each of the 16 lost messages carried (by handler), written to §11 and D1703. | unit: a page started with a worker that posts voxel batches during the asset preload: 0 page errors; every `warm` handed before the adapter reaches the warmer; `droppedBeforeAdapter` counts the rest (2 tests) | 0.25 |
| 62.2 | **D1702 traced.** `staticBy` split (`missed`, `within`, `anywhere`, `look`); then `top-shaped measure --routes town-turn,town-walk` with the sets static, the split read. The cause is named in §11 and D1702. A cause other than `missed` gets its own fix inside 62.3 or a D-row. | unit: a static set field turning in place under a fixed sun counts its redraws by part (`missed` while today's cull hides draws) (1 test); bench (§6) | 0.5 |
| 62.3 | **Sets in the static map (fix 1).** Static by default by the residency's rule; moved sets dynamic until quiet; static draws shown for the static pass; arrival waits for the next drawing; let-go within reach draws once; attach and share changes `touched`, not anywhere; set versions instead of the per-frame walk. | unit (the 60.4 fixture: 300 sets, 30 models, on disk): sets static unless self-moving; a 360° turn in 10° steps draws the static map 0 times after the first; an arrival within reach draws no map until the next step, and is held by it after; a let-go within reach draws once; a holder moved leaves and returns after the quiet time; shared draws static only when all members are (6 tests) | 1.5 |
| 62.4 | **Three-static set draws (fix 2).** `static` on set and shared draws; the `static-draws` rule and its change stamp; checklist row `observer-refresh.ts` edited in the same commit. Every per-object input of a set draw's colour and shadow builds listed and each shown constant or covered. | unit: three's own r187 observer answers NONE for a static draw whose material version moved, and the rule answers FULL in that pass and NONE after; a material swap, a wind mark change and a holder move each give one FULL a pass; a set rebuilt for paint or an impostor is a new render object; the colour and shadow builds of a row draw (built in Node, as the stored-WGSL tests build) have no object-group uniform outside the listed ones (5 tests) | 1 |
| 62.5 | done — warm + pin, then the ruling's Q11–Q13 (shadow sources by look, set shadow keys by source, per-set release), 5541b8398; Q15 met, warm stays on: sets' shadow programs after ready 0 (off 1–2), 4 shadow groups a walk (was 105), set wait 0.14 s (off 0.14), town burst 2.9–3.4 s (off 3.1–4.1); fd42b1ce1, 46f08a1f4 |
| 62.6 | **Capture without a keyboard.** Shell flag `--tl-capture=<s>` (file or command line) → `capture=<s>` in the URL; the page's windowed capture; the shell saves capture downloads into `<user data>/captures/`, nothing else. Manual: the desktop export guide's "Taking a capture". | unit: the flag from `flags.txt` and from the command line reaches the URL, a bad value is a problem line; the save rule maps a capture's name into the folder and leaves another download alone; with a fake clock, a 60 s flag writes one capture a window, long frames listed, none without the flag (4 tests) | 0.5 |
| 62.7 | **After and docs.** §6's runs again, the same hour as their flag-off runs; `voxel-engine.md` (§6 row 6, the warmer paragraph; the key light's static map for sets); the instance sets page's cost; the register's defaults (§8); D1700–D1703 closed or narrowed with readings. | the docs check; Results | 0.5 |
| — | One `tools/gate.sh check` before the merge. | gate | 0.25 |

## 6. The bench (recorded, never gating)

- `top-shaped measure --dir <export>` (export served statically, the backend stopped), low, 1280 × 720, at the 30 Hz
  cap; routes `open-walk`, `town-walk`, `town-turn`, `town-again`, `edge-walk`, `edge-again`. The world as the brief
  composed it (`top-shaped compose`, sets not marked static).
- Before: the brief's readings (11:12–12:05 on 2026-12-17). After: each fix with its flag on and off, alternated in
  the same hour (`--page-flags`), so a shared GPU or host load hits both sides alike. Host load, `gpuProcesses` and
  `playtests` written beside each run.
- Read: page ms a frame and frames over the cap; spans "key light static shadow map", "key light dynamic shadow map",
  "key light static map check", two-pass first and second render; `staticBy` by part; refresh full/shared/none a pass
  (`play-start --render-cpu` counters); programs after ready by material and pass; page errors at start.
- `--cpu-profile` on one town-walk per side: `NodeManager.needsRefresh` and `equals` ms a second before and after.
- One medium town-walk after, "unverified on target hardware".
- Data in `~/.cache/thirdlight-voxel-bench/p62/`. One capture taken with `--tl-capture=60` on the desktop build is
  opened and read (62.6), to show the file lands and parses.

## 7. Risks

- **The cause of D1702 may not be `missed`.** The split names it. If it is the material walk (`look`) or the anywhere
  bumps, 62.3's parts that remove them carry it; if something else, a D-row and the reading in §11.
- **Static redraw cost grows.** All sets in the static map make its redraw larger (every copy at its most detailed
  level). A redraw at a step or a sun turn may cost more than today's 12–14 ms. It is rarer: counted by cause, and the
  worst frame reported.
- **A stale shadow.** An arrival waits for the next drawing, so its shadow comes from the dynamic map meanwhile: no gap.
  A let-go draws once: no ghost. A missed stamp (fix 2) would show as a wrong material or a prop drawn at its old
  place; each stamp source has a test.
- **Hooks.** Static relies on r187's observer early return and on `needsUpdate` not being skipped. Both are named in
  the checklist row; a three that changes either shows as a stale draw, not an error.
- **Memory of kept programs.** Builds pinned while the scene is loaded grow with the models a walk meets. Counted
  (`pinned`) and reported; textures are not kept by it.
- **The aim may not be met.** Fixes 1 and 2 are estimates from A/B switches that did not exist as built. If the town is
  still over 33.3 ms, §11 says so and fix 5 is the answer.

## 8. Owner decisions (what he would notice in a game)

1. **Prop shadows under a moving sun.** Default: props' shadows move with the sun in the same small steps as the
   ground and houses (0.25° at low, approved 2026-12-10). Alternative: they keep moving every frame (no gain from fix 1).
2. **A new kind of prop coming into view.** Default: it appears once its shaders are ready, a few frames later (about
   0.1–0.3 s at a walk), with no stutter. Alternative: it appears at once with a short stutter, as today.
3. **Walking back into a place you left.** Default: no stutter on the way back; the game keeps the props' shaders while
   the map is loaded, using a little more memory. Alternative: they are let go after 10 s, as today.
4. **Taking a capture on the Steam container.** Default: add `--tl-capture=60` to the game's launch options in Steam
   (or as a line in `flags.txt` beside the game). The game then writes one capture a minute while it runs, into the
   game's user-data folder, `captures/` (Linux and the Deck: `~/.config/Thirdlight/<project>/captures/`;
   Windows: `%APPDATA%\Thirdlight\<project>\captures\`). Alternative: a pad chord (hold both sticks and Select for 2 s) saves the last
   minute.

## 9. Questions for the independent reviewer (architecture)

- **R1 — static and dynamic split for sets.** (a) every set static unless the residency's rule says it moves, a moved
  set dynamic until `MERGE_QUIET_MS` of stillness — default; (b) sets static only when their entity is marked static,
  as today. Shared draws static only when every member is (default) or always (they never move).
- **R2 — what the static pass draws.** (a) every static set draw in the map's reach shown for the static pass and put
  back after, as `withEmptyInstanceDraws` does — default; (b) static set draws kept visible with zero instances in the
  view's passes (three's per-draw work comes back); (c) the static pass walks its own list of static casters.
- **R3 — invalidation rules.** An arrival within reach waits for the next drawing and casts dynamically meanwhile
  (default), or draws the map at once. A let-go within reach draws once (default), or waits. Attach and share changes
  as `touched` with the set's sphere (default). The per-frame `DrawnCasters.changed()` walk replaced for set draws by
  reported versions (default), or kept.
- **R4 — three's `static` and its refresh.** Is r187's skip (the `equals` early return; SHARED once a render id; FULL on
  target change and disposed attributes; cache key still checked) read right? (a) a `static-draws` rule in the
  observer's fixed order with a change stamp — default; (b) `static` set false for one frame after a change (public,
  no rule). Are the stamp's sources complete: material swap or version, wind's still mark, world moved, attribute
  set changed; paint, impostor and LOD rebuilds as new objects; quality changes through the cache key?
- **R5 — warming shadow programs, and keeping them.** (a) the set's warm draw names held shadow draws, built the way
  `voxel-warm.ts` builds voxel shadows — default; (b) a precompile of a shadow camera's pass through
  `drawIntoOwnTarget` with three's shadow material; (c) the cached node allowed to draw inside a precompile. Kept:
  builds pinned in `node-builds.ts`'s keep while the scene is loaded (default), or warm-only draws kept per program key.
- **R6 — the capture trigger.** A shell flag and a URL query, captures written in windows, saved by the shell's
  download handler into the user-data folder (default); or a preload bridge writing files; or a pad chord on the
  page's input. Should the shell save a capture download by its file name and type alone, and leave every other download as it is?

## Reviewer verdict (2026-12-17, binding)

**Approved with the rules below; they win over §3 and §5 where they differ.** The scope (fixes 1–4 and the capture) is
right and nothing is added to it. Three wrong claims are corrected in place (§1 Aim; §2 rows "three r187
`Object3D.static`" and `voxel-warm.ts`). No new budget, window, instance or shadow path is proposed, and none is
allowed: sets move between the two existing maps, the refresh goes through the one observer hook, the warm through the
one warmer. No new private three hook: `Object3D.static` and Electron's `will-download` are public.

- **Q1 (R1: (a), with one limit).** Every set is a static caster unless the residency's rule says it moves; a moved set
  is dynamic until `MERGE_QUIET_MS`; a shared draw is static only when every member is. `isStaticCaster` stays the one
  test, so a material that moves its own vertices (wind) keeps casting into the dynamic map every frame, as today. That
  is not changed here. `dynamicCasters` is counted by reason (moved, own-shadow material, waiting for the map), and the
  bench says how many of its props carry wind: with none, its gain is an upper bound for TOP's foliage, and §11 says so.
- **Q2 (R2: (a)).** Static set draws are shown for the static pass and put back, through the set
  `withEmptyInstanceDraws` already keeps (one "shown for the static pass" registry, not a second list beside it). Only
  draws whose set sphere meets the static light's frustum (the test `roll()` uses) are shown. (b) brings three's
  per-draw work back; (c) needs a private walk. Neither is built.
- **Q3 (R3).** Attach and share changes as `touched` with the set's sphere: yes. A let-go within reach draws once: yes.
  An arrival within reach never draws the map by itself, but it may not wait without end: a camera standing still under
  a fixed sun (a fast travel into a town) would leave every arrived set in the dynamic map, which is today's cost.
  Arrivals use the revision's existing `hold`: the map is drawn once when no set has attached within reach for
  `MERGE_QUIET_MS`, or at the next drawing, whichever is first. The per-frame walk over every drawn caster goes for set
  draws, replaced by one poll a frame over the distinct materials held static sets wear (identity and `shadowLookOf`,
  about 130 against about 800 draws); a swap is reported by the set. No writer has to remember to report a texture
  arriving or a graph compiled again.
- **Q4 (R4: read right in part, see the corrected row; (a)).** The `static-draws` rule in the existing hook, innermost
  (it stands in for three's own compare, so the feature rules wrap it). Before anything is built, 62.4 counts the town's
  set draws by refresh answer and by cause in each pass: three (`hasNode`, velocity, `equals`) and each rule. A draw
  that is FULL every frame because of `hasNode` or a rule gains nothing from `static`; that count is written to §11 and
  the aim restated from it. If one rule answers FULL every frame for a value that could be compared or shared, fixing
  that rule is inside 62.4 (it is the cheap gain `Bindings.updateForRender`'s 94 ms/s points at); anything larger is a
  D-row. The stamp's sources in §3 are not complete. Added: a material property value or texture transform written
  without a cache-key change (the engine's material writers stamp: script values, the editor's edits, the streamer's
  texture swap), an attribute's version, the index or draw range, the key light's shadow map size (a quality change:
  not in the cache key), the scene environment (texture, intensity, rotation). The last two are one stamp for all
  static draws. Under a target holding motion vectors the rule answers FULL in the pass the stamp moved **and in the
  render object's next pass**: the rules sit outside `motion-vectors.ts`'s wrap, and one FULL alone leaves the previous
  matrix a frame old for good (a smear on a moved prop). A test covers it. (b) is not built: toggling `static` for a
  frame is not exact per pass.
- **Q5 (hooks).** The checklist row `observer-refresh.ts` is edited in 62.4's commit and names what `static` relies on:
  the order of the early returns in `needsRefresh` (`:1075`, `:1118`), `RenderObject.needsUpdate` unskipped (`:999`) and
  `RenderObjects.get`'s version test (`:156`).
- **Q6 (R5).** 62.5 starts with the trace, before any design: after 62.1's fix (a dropped `warm` may be the cause), are
  the voxel shadow programs built after ready 0? If yes, (a) as written. If no, the held shadow draws are built by a
  real pass of the cached node's two pass nodes over the held draws alone (zero copies, nothing written to the maps), in
  a held frame, by one function in the warmer that serves `voxel-shadow`, `voxel-depth` and `copies-shadow` alike. (c),
  the cached node drawing its maps inside a precompile, is not built (the checklist row says why), and (b) builds
  another program than the pass draws. Whichever path: the pipeline is built off the drawn frames too, or §11 says that
  it is not. Kept: a pin on `node-builds.ts`'s existing keep entry (a reason not to release it, let go with the scene),
  not a second map of builds and not held draws (they would keep the materials' textures).
- **Q7 (R6: flag and query; the shell's download handler; no preload bridge, no pad chord).** Safety, all tested in
  62.6: the handler is installed only when the shell was started with the flag, and without it downloads are as today.
  A download is saved only if its URL is a `blob:` of the game's own origin and its name matches
  `profileCaptureFileName`'s pattern exactly (one exported pattern, in game-host). The saved path is `<user
  data>/captures/` plus that base name, never a path from the page. The folder keeps the newest 30 captures (one
  constant in desktop-shell) and the older ones are deleted, so a game left running does not fill the disk. Nothing is
  sent anywhere, and the shell's request policy is not widened. A bad value or one under 10 s is a problem line and
  no capture. The capture's own frame is marked in the file. The desktop reading in §6 is "unverified on device" unless
  the Electron build was really run.
- **Q8 (tests).** 62.2's test proves the split's bookkeeping, not today's defect, and is not left asserting `missed`
  after 62.3. 62.3's turn test runs the real `CachedShadowNode` with the real set cull deciding `visible`; a test that
  sets `visible` by hand does not count. 62.5's "hands draws to the warmer" tests do not prove a program: add one where
  the set's real shadow draw and its warm draw have the same build cache key in the pass's context (built in Node), and
  the bench's count stays the proof of record. 62.1: every message that needs the adapter is queued in order and applied
  when it exists; none is dropped, and `droppedBeforeAdapter` is not built.
- **Q9 (aim and estimates).** The aim is the corrected one: about 32–33 ms, at the cap. 62.2 also reports, for
  town-walk, the redraws by `step` alone and the static map's ms with every set in it; 62.7 reports frames over the cap
  apart for frames that drew the static map. If those frames are what is left of the hitches, D1702 is narrowed to that
  with its reading and fix 5 stays the answer; no item is added. Days: 62.3 2 (the hold and the poll), 62.4 1.5 (the
  count first), 62.5 2 (the trace first), the others as written: about 7.
- **Q10 (owner decisions).** The four stand, each something he would notice; none is added. Decision 2's wording: a new
  prop already waits for its colour shaders today, and the default adds the shadow shaders to that wait. Decision 4
  gains "the game keeps the last 30 captures".

## Reviewer ruling on 62.5 (2026-12-18, binding)

**Keep 62.5, change it (Q11–Q14), then decide the default from the bench (Q15).** The warm is not what is slow: the
key is. three r187 builds a shadow pass's colour node per source material (`Renderer._getShadowNodes`: a fresh
`reference('map', …)` or `colorNode.a` for any material with a map or a colour node, opaque or not), and a node's cache
key holds its id, so every material instance is its own shadow program: about 930 builds for about 12 looks, 4 ms each,
built again on a revisit. The longer wait and the missed default 3 both come from that. No fix 5, no new item.

- **Q11 (the shadow key: fixed in this phase, inside 62.5).** One function, `shadowSourceOf(material)`, wraps three's
  own function inside `PassShadowNode.getShadowRenderObjectFunction` for the drawn pass and the warm pass alike (the
  warm returns `base` bare today: both go through the wrap, or their keys part). It swaps the `material` argument
  handed to `renderer.renderObject` (public; `object.material` is untouched, so `DrawnCasters`, the static-draws rule
  and the build's name stay as they are). **Plain** (no `alphaTest`, `alphaHash`, `alphaToCoverage`, `alphaMap`, not
  transparent or transmissive, no position, depth, cast-shadow or mask node, no displacement; the engine never sets
  `shadowMap.transmitted`): one shared source per `side` and `shadowSide`, with no map and no colour node, kept with
  the renderer; three then adds no node, and all plain looks share the shadow material's own key per vertex layout.
  **Cutout** (`alphaTest` > 0 with a map, nothing else from the list): one source per map texture, `alphaTest` and
  sides, held in a `WeakMap` on the texture (no cap, goes with the texture). **Anything else** (wind, graphs with
  alpha, masks): the material itself, as today, counted (`shadowSources: plain, cutout, own`). No private hook is
  added; the checklist row `cached-shadow.ts` names what the swap relies on (`renderObject`'s override block and
  `_getShadowNodes` reading only the handed material). The list above is checked against that block line by line.
- **Q12 (what the warmer hands).** A set's shadow draws are named by shadow source and vertex layout in the warm's
  `built` keys: a set whose sources are built hands no shadow draw and shows with its colour. A presenting shadow group
  is **one** draw (a build of about 4 ms in a frame that presents; four made a 12–17 ms frame, which is why the long
  frames did not fall); held stand-in groups keep four. Two named constants, each with its reason.
- **Q13 (per-set release: built now).** A batch is one warm draw, not one frame's: a set shows when its own groups are
  built. The gate already builds in the order handed, so nothing else changes. About twenty lines and one test.
- **Q14 (the departures from Q6).** (1) Frames present while a hidden set's shadow group builds: **accepted**. Q6
  asked for builds off the drawn frames' passes, the set is in none, and held frames cost more than they saved; the
  price is main-thread time in a presented frame, which Q12 bounds. (2) Groups of four: **rejected** for presenting
  groups (Q12). (3) The gate reporting each group and the warmer showing in turn: **accepted**, narrowed by Q13.
  Stand-ins receiving shadows and the pin on set draws only: accepted. The pin now meets default 3 for plain looks (the
  key no longer names an instance); a cutout whose texture was let go is built again, hidden, before it shows.
- **Q15 (done, and the default).** Tests, added to `set-shadow-warm.test.ts`: 30 sets of 12 plain looks build as many
  shadow programs as there are distinct sides and layouts, not sets × materials; a set let go and made again with new
  material instances hands 0 shadow draws and builds 0 shadow programs; two cutout textures give two keys, the same
  texture on two instances one; a wind material keeps its own; the warm draw and the drawn draw share the key through
  the wrap; a burst of sets shows each when its own groups are built. Bench, alternated with `?warmSetShadows=off` in
  the same hour: sets' shadow programs after ready 0 on edge-walk, edge-again, town; shadow groups a walk about the
  count of new sources (tens, not 105), 0 on edge-again for plain looks; a set's wait at the edge within 0.1 s of off
  and at most about 0.35 s mean; the town burst within a tenth of off; intervals over the cap + 10 ms no worse than
  off. **Met: the warm stays on.** **Not met: `warmSetShadows` is off by default, the code and the pin stay behind the
  flag, the Q11 swap stays on by itself** (it cuts the builds a drawn frame makes from about 930 to about 12 with no
  wait), and D1701 is narrowed with the reading. One more bench round, no third design.
- **What the owner is told (default 2 and 3).** If met: "a new kind of prop appears about 0.2–0.35 s after it comes in
  range, as today; its shadow shaders no longer build in a drawn frame; walking back builds nothing for solid props."
  In both cases, said plainly: this host measured **no fewer long frames** from it; the town's stutter is the main
  passes' draw count (fix 5) and the static map's steps (D1704), not these shaders. "No stutter" is not claimed.
  Whether Iris Xe feels the removed builds is unverified on target hardware. Size: about one day.

## 10. Progress

| Item | State |
|---|---|
| 62.0 | done — three 0.187.0 is the newest (pinned), nothing to assess; disk 43 GB free; branch `phase-62` |
| 62.1 | done — batches before the adapter queued in order, applied when it is made; export start 16 errors → 0; voxel programs after ready 3 → 4 (62.5 takes Q6's "no" path), 277355404 |
| 62.2 | done — `staticBy` split (missed, within, anywhere, look); town-turn with sets static: 217 of 217 redraws `missed`; town-walk 203 (38 step alone, 102 missed, 60 within, 9 anywhere); D1702 open for 62.3, c0b081ba8 |
| 62.3 | done — sets static casters unless moving; static pass shows hidden ones in reach; arrivals held till quiet; turn: 3 redraws, 0 missed (was 217 missed); page 42–43 vs 51–60 ms (`?setShadows=dynamic`), fd59ffff6 |
| 62.4 | done — counted first: set draws answer NONE (three's `equals`), no rule FULL every frame; set draws three-static, `static-draws` rule innermost; refresh 126–140 → 60 ms/s; town page 37–39 vs 40–42 ms (`?setStatic=off`), a4939d4ac |
| 62.5 | done — set and voxel shadow programs built by a real pass at attach, pinned while loaded; after ready per walk: edge 473 → 3 (0 shadow), town 1,549 → 14 (0 sets', 0 voxel); frame times within noise; sets wait 0.2 → 0.7–0.9 s at the edge (D1701 fixed), fd42b1ce1, 46f08a1f4 |
| 62.6 | not started |
| 62.7 | not started |

## 11. Results

- **62.0 (2026-12-17).** `npm view three version` 0.187.0, the pinned version: no newer release, nothing to assess. `df -h /` 43 GB free of 126. Branch `phase-62`.
- **62.1 (2026-12-17, D1703).** `adapterRef` is declared before `pageVoxelWorlds`; a voxel batch that arrives while the adapter is null waits in the page's voxel worlds and is applied, in order, when the adapter is made (`adapterReady`) or before the next batch; none is dropped, no counter. Test `tests/game-page-voxels.test.ts` (2, the page's worker boundary with the real `VoxelWorldDraws`; fails without the queue). It sits in root `tests/` because game-host's boundary forbids three in its own files. Trace: all 16 errors were one stack, the draws' batch `step` asking `scene` (`pumpWithin`, from `receive` and the rAF tick); the head batch stayed waiting and was retried each frame, so no batch was lost; what each throw cut was the rest of that tick (grids, sun, volume, fog) and the rAF loop until the next batch. Export, low, edge-walk (14:20–14:26, load 4–5.6, 1 GPU process, no playtest; `~/.cache/thirdlight-voxel-bench/p62/export-low-62.1-{before,after}.json`; the bench now reads `programsAfterReady` from the export page): page errors 16 → 0; programs after ready 473 → 474: sets' shadow (mat0–mat11) 469 → 469, crowd colour 1 → 1, voxel 3 → 4 (1-blend colour and shadow, 2-axis shadow; after also 2-axis colour). Voxel shadow programs still build after ready: 62.5 takes the verdict's Q6 "no" path (a real pass of the cached node's pass nodes over the held draws). Intervals over 24 → 15, page mean 13.9 → 13.3 ms (one run each, noise level).
- **62.2 (2026-12-17, D1702 traced).** `staticBy` gains `missed`, `within`, `anywhere` and `look` (the parts of `change`, each counted apart; `change` counts a draw once). The node's check is one function (`checkStaticCasters`); the holder walk (`look`) runs only when nothing else draws the map that frame, as before. Test (static-shadow-redraws.test.ts, 1 new): it proves the split's bookkeeping only (each part, two parts in a frame, a held miss), not the defect. Export, low, sets marked static (`top-shaped variant --static on`, exported, then set back off), 14:31–14:33, load 7–9, production's play browser on the GPU (gpuProcesses 2 with ours, playtests 1); `~/.cache/thirdlight-voxel-bench/p62/export-low-62.2-static.json`. **town-turn** (30 s): the static map drawn in 217 of 931 frames, all `missed` (turn 0, step 0, within 0, anywhere 0, look 0): turning shows set draws the view's cull hid when the map was drawn, the dynamic pass meets them and asks again (§2's leading hypothesis, confirmed). **town-walk** (60 s): 203 of 1,787 frames: step 43 (38 of them step alone), change 165 (missed 102, within 60, anywhere 9, look 0). Static map draw 14.1 ms mean (worst 100.7) turning, 13.2 ms (worst 31.1) walking; page own mean 44.0 and 42.6 ms. That cost is the map with the sets the view showed when drawn, not with every set in reach: the cost with every set in it is only measurable once 62.3 shows them for the static pass, and 62.7 reports it. So 62.3's "shown for the static pass" removes `missed`; its `touched`-with-sphere and arrival hold address `within` and `anywhere`; the 38 step-alone draws a minute stay (one every 1.6 s at a walk, about 13 ms each). D1702 stays open.

- **62.3 (2026-12-17, fix 1, D1702).** Built as the verdict's Q1–Q3: `set-static-cast.ts` (a set casts into the static map unless it moves by itself or its holder moved within `MERGE_QUIET_MS`, casts a shadow its material does not move, and its copies are placed in the table's pools; it reports arrivals and leaves with its sphere, never anywhere); a model's shared draws are static only while every member is; the static pass shows hidden static set draws whose sphere meets its frustum through `withEmptyInstanceDraws`' one registry, and the dynamic pass leaves out a static caster past the static map's reach; arrivals take the revision's `hold` until no arrival within reach for `MERGE_QUIET_MS` or the map's next drawing (a drawing takes every change so far); `DrawnCasters` polls the distinct materials self-reporting draws wear. Copy rows keep a static set placed (not listed) for the static pass while it lies in the shadow cover. Counted: `shadowMaps.waiting`, `lod.instances.sets.casters` (static, moved, ownShadow, unplaced: eligible but not placed, outside the cover or not taken yet). Page flag `?setShadows=dynamic` (main's behaviour for unmarked sets). Tests `set-static-shadow.test.ts` (7, real copy sets, table, view culler and `CachedShadowNode`; the pass is three's walk on a renderer that draws nothing): a 360° follow-camera turn in 10° steps draws the map 0 times once settled, 0 missed, every set in reach drawn with every copy (the same sets with today's static marks: missed > 0); an arrival within reach draws once after the quiet time and casts dynamically till then; a let-go within reach once, past reach none; a wind set dynamic (`ownShadow`); a self-moving set never static, a moved holder leaves once and returns once after the quiet; shared draws static only while every member is. Internal calls: arrivals count under `within`; a static set's attach and a static share's change no longer bump "anywhere" (adapter). Bench (export `garner@r4052`, low, 1280 × 720, 30 Hz; 15:04–15:14 alternated on/off/on/off; load 6–10; production's TOP playtest browser on the GPU throughout, gpuProcesses 1 + ours; `~/.cache/thirdlight-voxel-bench/p62/export-low-62.3-{on,off}-{1,2}.json`). **town-turn** (30 s): static redraws 3 and 3 (all `within`, 0 `missed`; off: 0, its sets are dynamic); page own mean 42.0 / 43.3 ms against 60.3 / 50.9 off; dynamic map span 2.4 / 2.5 against 15.8 / 12.9 ms; frames over 33.3 ms 845 of 980 / 842 of 948 (3 of them drew the static map) against all 650 / 779 of 781; intervals over cap + 10 ms 112 / 174 against 427 / 369, time lost 2.8 / 3.8 s against 12.4 / 7.7 s. **town-walk** (60 s): static redraws 101 / 100 = step 42 / 41, within 59 / 59, missed 2 / 2 (off: 97 / 97, within 58 / 57: the `within` redraws are not the sets', D1704); the static map with every set in reach costs 16.5 / 17.3 ms a drawing (worst 49) against 3.4 / 3.1 without the sets; frames that drew it own 58 / 60 ms, all over the cap; page own mean 40.9 / 41.1 against 53.0 / 49.2; frames over 33.3 ms 1,470 of 1,904 / 1,491 of 1,891 (101 / 100 of them static-map frames) against 1,399 of 1,399 / 1,510 of 1,526; intervals over 273 / 271 against 757 / 647. Casting draws held: 2,084 static, 304 unplaced (outside the cover), 0 moved, 0 own-shadow: the bench's props carry no wind, so this gain is an upper bound for TOP's foliage. The page is still about 41–43 ms, over 33.3: fix 2 (62.4) and fix 5 are the rest. D1702 fixed (turning: 0 `missed`).

- **62.4 (2026-12-17, fix 2, D1700).** **Counted first** (Q4; `top-shaped measure --refresh-causes N`, new: each render object's answer by pass, kind of draw and first cause in three's order; export at 62.3, low, town, 300 frames, 15:23, load 5, production's TOP playtest browser on the GPU; `~/.cache/thirdlight-voxel-bench/p62/export-low-62.4-causes-before.json`). Main pass (one key for the two-pass renders, motion target): set row draws 1,692 a frame turning / 1,393 walking answer NONE through three's full compare (`equals`), about 7 a frame FULL (first draws, a change, the motion vectors' one more); no rule answers FULL every frame for a set draw. Sets answer FULL only in the static map's pass (`hasNode`: the shadow material has nodes; 17–60 a frame, only in frames that draw it). FULL every pass by `hasNode`, not set draws: voxel surfaces about 80, kit pieces 40, far liquid 8, far bricks 13–15, dynamic-shadow draws 55–75 (voxel and kit shadow materials, the crowd's skinned parts): `static` changes nothing for them (perf-recommendations row 61). So the 94 ms/s of `Bindings.updateForRender` the brief read was the sets' dynamic-shadow draws (shadow material, `hasNode`), which 62.3 moved into the static map; what `static` can still give is the main passes' `equals`, 91 ms/s self (126–140 inclusive with the motion wrap) at 62.3. Aim restated: about 2–3 ms. **Built:** set draws (`copies-gpu.ts`) and shared draws (`copy-share.ts`) made with three's public `static` (`markStaticDraw`; not a set that moves by itself; `?setStatic=off` leaves them to three); the `static-draws` rule (`static-draws.ts`) innermost in `observer-refresh.ts`'s order, asked of every set and row build; its record per render object compares what `equals` did: world matrix per draw; per material once a frame its `refreshUniforms` fields (three's list) with textures' identity, version, disposal and transform, and `material.version`; per geometry once a frame its attributes' buffers and versions, index and draw range; per render the lights' shadow map sizes and spot maps and the scene's environment (texture, version, intensity, rotation); the target's size. A change answers FULL once, and once more in the draw's next pass under a motion target. The frame driver ticks `staticDrawsFrame()` before its passes (no tick: looked at once a render). Per-object inputs of a set row draw, each covered: its world (`modelWorldMatrix`, the rule), its last world for motion (`ObjectMotionNode`, the rule's second FULL), its row's pools, base, list, mode and output (`copy-rows` rule), a texture-path draw's copies and list (`gpu-copies` rule), its part's local matrix (`uLocal`, fixed for the draw), see-through bits and the surface table (their rules), the wind's still mark (an attribute added or removed: the geometry poll, and `material.needsUpdate`). Internal calls: material values polled once a frame (no writer has to stamp: script values, editor edits and texture swaps alike) rather than stamped by each writer; the plan's fifth test (a row build's object-group uniforms listed from the built WGSL) not built, the list above is from reading the builds. Tests `static-draws.test.ts` (4, real copy sets, three r187's real observer from their builds with the engine's rules): a still static set gets FULL only on its first pass (two under a motion target), a self-moving set is not static; each of 11 changes (material value, material version, a texture given, attribute version, index, draw range, shadow map size, environment, environment intensity, target size, holder moved) gives exactly one FULL, where three's own observer gives none for a value change, a version bump or a move; a move or a value under a motion target gives two; a wind set (a `positionNode`) is FULL every pass, as three's own. **Bench** (export, low, 1280 × 720, 30 Hz; 15:40–16:02 alternated off/on, load 6–8 (10.7 in on-1's turn), production's TOP playtest browser on the GPU throughout (gpuProcesses 2 with ours, playtests 1); `~/.cache/thirdlight-voxel-bench/p62/export-low-62.4-{on,off}-{1,2,3}.json`, `-on-walkprofile.json`, `-causes-after.json`). Refresh, CPU profile: the rule's wrapper with three's answer inside 126 (turn) / 126 (walk) ms/s off against 62 / 59 on; `equals` self 91 → 6 ms/s; the rule's own cost (`pollMaterial` 21–23, `changedSince` 18 self). Page own mean, town-turn off 41.8 / 39.8 / 41.7 against on 46.4 (load 10.7) / 37.4 / 38.8; town-walk off 43.0 / 40.0 / 42.3 against on 40.0 / 38.1 / 39.5 (39.9 profiled); steady mean walk 36.3 / 35.3 / 36.4 against 35.3 / 34.1 / 34.9. Frames over 33.3 ms, walk: 722 / 525 / 687 of about 1,800–1,950 off against 528 / 431 / 509 on (100–103 of each the static map's frames, 58–64 ms own); turn 339 / 267 / 344 against 396 / 165 / 216. About 2–3 ms a frame given back, the town at about 38–40 ms: still over 33.3; fix 5 (left out) is the rest. After (`-causes-after.json`): set rows 1,697 / 1,442 a frame NONE, static. D1700 narrowed (the refresh's share).

- **D1704 (2026-12-17, traced, narrowed).** **Counted first**: `staticBy` gains `withinBy` (each `within` drawing by who reported a change in reach: `voxel chunk`, `voxel node`, `voxel seam`, `voxel pieces`, `portal`, `set left`, `set arrived`, `share`, `mesh`) and `stepAlong` (steps that moved the map along the light only). Export at 62.4 + the counts, low, town-walk, 16:10 (load 10, production's browser on the GPU; `~/.cache/thirdlight-voxel-bench/p62/export-low-d1704-trace-1.json`): 102 drawings = step 42 (9 along only), within 59, missed 3; within by source: voxel node 58, seam 44, chunk 36, set arrived 3 (a drawing counts under each source it had). No character, cover or far-field source: the 59 are voxel draws swapped as the camera walks (by the ring constants, level 0 ↔ 1 at about 45 m at low, and their seams), each reported with its node's whole box (a level-1 node is a 32 m cube grown 1 m); the sun's slant carries a cube's top about 14 m across the map, so a swap 45 m out met the static map's reach (32.7 m) though its ground did not (inferred, not traced change by change: the drawn meshes' boxes alone, below, take `within` from 58 to 13–14). **Steps are as expected**: the light's square is 52 m (extent 24 + margin 2, half 26 m) on a 1024² map at low, a 5.08 cm texel; the static map steps 13 m (256 texels) and is 1,288 texels (65.4 m) wide. Walking 300 m a minute on the route's heading under the bench sun (0.4, −1, −0.3) crosses 240 m across one axis of the light, 161 m across the other and 80 m along it: 18.5 + 12.4 + 6.2 ≈ 37 grid lines a minute, and the ground's rise moves the point along the light too (0.89 a metre): 42 measured. **Built** (`cached-shadow.ts`, `shadow-casters.ts`, `voxel-chunk-view.ts`): a voxel draw's change carries, beside its sphere (the shadow atlas's, unchanged), the box of its drawn meshes (surface, caster, liquid; grown 1 m for pieces and by the relief depth; the node's box when it draws no mesh or for a pieces rebuild), and the static map tests the box; a change within reach is kept, and asked in the frame's draw, after the maps are placed, whether the dynamic square (its side planes, 1 m pad) takes texels there: the static map's rim outside the square is read by nothing, so a change there waits for the square or the map's next drawing, which takes it (a step, as the walk goes on); along the light the static map's place is the point's own whenever it is placed, kept until the point leaves its depth window (half a step, the existing pad), not snapped to the step's grid (it moves nothing in the map's texels). `?staticReach=sphere` is the old rule (spheres, every change in reach, the depth place on the grid), `box` boxes without the wait. Internal calls: the square's pad 1 m (the box already grows 1 m); kept changes go with the next drawing or at the revision's existing cap (4,096, counted as anywhere). Tests: `static-map-reach.test.ts` (3, the real `CachedShadowNode` and revision in the adapter's frame order): a change under the rim draws nothing until the point walks 4 m toward it, then once (`withinBy` voxel node 1), where `box` and `sphere` draw at once; a waiting change goes with a step and a change past the reach never waits; a walk along the light wobbling ±0.6 m round the grid's half-step line places the map twice (one `stepAlong`) against 39 times on the grid, the point always within half a step of its depth place. `voxel-chunk-view.test.ts` (1 new, the real view): a chunk shown and taken away reports its ground-and-wall box (7 m up) and the chunk's sphere; a map reaching only above 8 m is not drawn (the sphere alone would). **Bench** (export, low, 1280 × 720, 30 Hz, town-walk 60 s; 16:29–16:34 alternated square, sphere, square, sphere; load 7.7–11.4; production's browser on the GPU in the first pair (gpuProcesses 2), gone in the second (1); `export-low-d1704-{sq,sp}-{1,2}.json`). Static drawings 53 / 49 against 102 / 99: step 33 / 31 (along 0 / 0) against 43 / 42 (along 10 / 9); within 14 / 13 (node 9 / 9, seam 10 / 10, chunk 3 / 2, set arrived 4 / 3) against 58 / 58; missed 6 / 7 against 3 / 3 (set casters arriving between the fewer drawings, each met by the dynamic pass, draw it). A drawing 25.5 / 25.2 ms against 21.5 / 19.0 (a step's drawing the dearer, not traced); its frames own 66.5 / 66.4 against 65.6 / 57.5 ms. Page own mean 40.9 / 38.7 against 40.7 / 35.8 ms (steady 35.7 / 33.7 against 35.4 / 33.1); frames over 33.3 ms 1,467 of 1,892 / 1,287 of 1,905 against 1,434 of 1,904 / 1,203 of 2,096; intervals over the cap + 10 ms 282 / 248 against 299 / 144. Page time not changed beyond this host's noise: the static map's frames are about 50 of the 1,300–1,450 frames a minute over the cap (fix 5's main passes are the rest). **What stays, and its fix (a design change, not built):** the 31–33 steps a minute across the light, each a drawing of the whole 1,288² map with every set in reach (25 ms, 66 ms frames). The fix is to scroll the static map at a step: the grid is whole texels, so the overlap (80 % of the map for a one-axis step, 64 % for two) is copied into a second static target with the texel offset and the depth moved between the two places (the underlay's quad and arithmetic, `ShadowUnderlay`), and only the uncovered strips are drawn, by the static pass through a camera cut to each strip (the map's own target, its viewport and scissor: public API), the casters met by the strip's frustum alone (the static pass's reach test); a change within reach could take the same partial drawing (its box's footprint). Size: 2–3 days (two targets ping-ponged, +6.6 MB at low; the strip camera and pass; tests that the scrolled map equals a whole drawing texel for texel, in Node). Gain, estimated, not measured: a step's drawing to about 6–9 ms (a strip's share of the casters plus one quad), about 0.5 s of page time a minute (≈ 0.3 ms a frame), and the 31 step frames a minute from about 66 to about 50 ms own, still over the cap. D1704 stays open with this reading.

- **62.5 (2026-12-17, fix 3, D1701, D1553).** **Path.** Q6's "no" path: 62.1's export still built voxel shadow programs after ready (3–4), so held draws' shadow programs are built by one function, `CachedShadowNode.warmCasters`: a real pass of the static and dynamic pass nodes (`PassShadowNode.warm`) over the held draws alone, in a scene that borrows the frame scene's `userData` (a set adopts the culled-instance table at that first draw, as in a drawn frame, so the warm builds with the table's row attribute), into a 1×1 target with each map's formats (the render context key is formats, MRT and camera kind, so the build and pipeline keys are the real ones), inside `buildingAhead` (marked ahead, not a frame build). It serves `voxel-shadow`, `voxel-depth` and `copies-shadow` (the copies draw's casting meshes, one a program key). Pipelines and programs are made in that pass too, before the frame's own passes in the same task. The voxel shadow stand-ins now receive shadows as real chunks do (`receiveShadow` was false: a different key, the likely reason they built after ready). Kept: `pinBuilds` on `node-builds.ts`'s keep (`pin` on each held entry, set draws only, released on scene let-go with the 10 s keep from then); `?warmSetShadows=off` turns off both. **Internal calls** (logged here): (1) a hidden set's shadow group lets its frame present, against Q6's "in a held frame": the set is in no pass of that frame, and the held version (v1, groups of 1) left 465 of 4,562 edge-walk frames unpresented (4,097 drawn vs 4,509 off), intervals over cap+10 31 vs 14, worst 133 vs 83 ms, sets waiting 2.8 s; voxel stand-ins (shown while held) still hold the present. (2) `WARM_SHADOW_GROUP_DRAWS` 4: a group costs 12.5–16.8 ms (gate `shadowMs`/`shadowGroups`), about 4 ms a draw. (3) the gate builds shadow and background groups in the order handed and reports each built; the warmer shows a frame's held draws once their own groups are built and every earlier frame's have shown (it used to wait for the gate to be idle). Readings added: programs after ready count the frames they fell in (`frames`), the warmer reports held sets' wait to show (`setsShown`), the gate `shadowMs`; `top-shaped measure` records them (`warm`). **Tests** (`set-shadow-warm.test.ts`, 4, a real `WebGPURenderer` node manager in Node, the real `CachedShadowNode`, gate, warmer and `InstanceOcclusion`): a set of an unbuilt two-material model hands 2 colour and 2 casting draws, its shadow groups built in presented frames while it stays hidden, shown only after both kinds, a second set of the model hands none and shows at once, two new models a frame apart show in turn (the first while the gate still builds the second's); the warm draw and the real shadow draw share the build key, the warmed set's first drawn frame builds 0 shadow programs (an unwarmed one builds >0), and the warmed set adopted the table; a stand-in group holds the present, a set's does not; pinned builds are kept past 25 s after let-go and a re-made set builds no colour program, then released 10 s after unpin. `programs-after-ready.test.ts` counts frames. **Bench** (export, low, garner@r4052, `?warmSetShadows=off` as before, 17:17–18:27, load 3.5–10, production's browser on the GPU in several runs, another session's headless browser from 18:13; `~/.cache/thirdlight-voxel-bench/p62/export-low-62.5-*.json`; readings are cumulative from page start, a revisit's are the difference). Edge, pairs at the final code's shape (v3 17:41–17:53, v5 18:15–18:27), on vs off: programs after ready per 150 s walk 3 / 1 (0 shadow) vs 473 / 471 (469–471 sets' shadow, 1–2 voxel shadow); frames with builds the same counts; worst interval 167 / 67 and 100 / 67 vs 100 / 67 and 100 / 117 ms; intervals over cap+10 43 / 20 and 11 / 46 vs 25 / 14 and 46 / 46 (no difference past the host's noise); a set's wait from hand-over to shown, mean 0.68–0.90 s (max 1.0–1.2) vs 0.19–0.22 s (max 0.3); 105 shadow groups a walk, 1.3–1.8 s of warm in all. Revisit (`edge-again`): 787 builds pinned, 101 shadow groups again (a set let go releases its resource, its material instances are re-made and a textured material's shadow key is per instance: the pin keeps colour builds and pipelines, not those), 1 program after ready. Town, pairs 17:59–18:12 (v3, v4): after ready 1,549 (1,543 shadow) vs 14 (9 shadow: kit piece cell tint 6, crowd parts 3; 0 sets', 0 voxel shadow), town-again +58 vs +1; over cap+10 141 / 64 and 82 / 54 on vs 144 / 67 and 76 / 55 off; page mean 31.7 / 29.4 and 30.4 / 29.2 vs 34.3 / 29.8 and 29.9 / 29.0 ms: the town's frames over the cap are not these builds. Sets' wait including the load's burst (130 sets in about one frame) 9.5–9.9 s mean vs 3.2–3.5 s (233 shadow groups, one a frame, 3.4 s of warm); the 5 sets arriving on town-again 0.54 vs 0.13 s. v5's town run (18:13) read load 9.9 and is not used. So: no program built in a drawn frame for a set's or a voxel world's shadow, no measurable frame-time gain on this host, and a set shows 0.5–0.7 s later as it arrives (owner default 2), several seconds later in a load's burst.

- **62.5, the ruling's Q11–Q15 (2026-12-17, D1701, D1553).** **Built** (5541b8398): `shadow-source.ts`: one function, `shadowSourceOf(material, renderer)`, hands three's shadow render-object function each caster's shadow source; `PassShadowNode` wraps three's function once (`withShadowSources`) and both its drawn pass and its warm pass go through the wrap. Plain (none of `allowOverride` false, `alphaHash`, `alphaToCoverage`, `alphaMap`, transparent, `transmission`, `transmissionNode`, `backdropNode`, a position, cast-shadow position, depth, cast-shadow or mask node, `displacementMap`; no `alphaTest`): one source per `side` and `shadowSide` a renderer (no map, no colour node). Cutout (`alphaTest` > 0 with a map and no colour node, nothing else from the list): one source per map texture, `alphaTest` and sides, in a `WeakMap` on the texture. Anything else: the material itself. Counted in `shadowMaps.shadowSources` (plain and cutout sources made, own materials met). The checklist row `cached-shadow.ts` names what the swap relies on (the override block's reads of the handed material and `_getShadowNodes`', checked line by line against r187's `Renderer.js`; `onBeforeRender`/`onAfterRender` are handed the source, no engine hook reads it in a shadow pass). The warmer keys a set's casting draws by shadow source and vertex layout (`shadowKeyOf`): a set whose keys are built hands no shadow draw; a set shadow group is `WARM_SET_SHADOW_GROUP_DRAWS` = 1 draw (presents), a stand-in group `WARM_SHADOW_GROUP_DRAWS` = 4 (held). Q13: each held draw waits for its own groups and for the group another draw is building for a key it skipped, and shows once they are built (no frame batches); colour groups are handed before the sets' shadow groups so the gate builds in that order. Internal calls: a key whose group was given up on counts as built when the gate goes idle (builds at its first draw, as before); `shadowBuilt` is the warmer's for its life (as the colour keys are), so after a scene is let go and its pin's 10 s pass, a new set of a built plain key builds its shadow program in a drawn frame once (1 program, not one a material). **Tests** (`set-shadow-warm.test.ts`, 5 new, 9 in all; the real `WebGPURenderer` node manager in Node, the real `CachedShadowNode`, gate, warmer and copy sets): 30 sets of 12 plain looks (6 front-sided, 6 double-sided, new instances each) build as many shadow programs in drawn frames as the first two sets (one a side) did, at most 2 a map, with at most 2 plain sources made; a set let go and made again with new material instances hands 0 shadow draws to the warmer and builds 0 shadow programs (pinned); two cutout textures give two keys and two builds, the same texture on two instances one key and no second build; a wind material is its own source, each instance its own key and build; in a burst of three sets the one sharing the first's key shows with the first, a frame before the second's key is built. The earlier tests now use a plain and a cutout look (two shadow keys) and cutouts for the warm-key comparison. Files run: 21 (warm, node-builds, copies-gpu, copy-share, shadow, static, precompile) 113 tests, 5 more shadow-pass files 36 tests; build, lint, docs green. **Bench** (one round; export `garner@r4052` with this code, low, 1280 × 720, 30 Hz, alternated with `?warmSetShadows=off`, 18:46–19:09; edge on load 2.2–2.6 with no other browser on the GPU, edge off load 2.4–9.6 (another session's GPU process from its middle); town pair 1 load 8–9 with production's TOP playtest browser on the GPU (gpuProcesses 1, playtests 1), pair 2 load 4–6, none at its end; `~/.cache/thirdlight-voxel-bench/p62/export-low-62.5q11-{on,off}-{edge-1,town-1,town-2}.json`; readings cumulative from page start). On vs off: **sets' shadow programs after ready** edge-walk 0 vs 1, edge-again 0 vs 1 (+0), town-walk 0 / 0 vs 2 / 2, town-again +0 vs +0 (the Q11 swap alone took the off side from 469–471 and 1,543 to 1–2: `mat0`, one a plain source); all programs after ready edge 2 / 3 vs 5 / 6, town 19 / 15 vs 20 / 21 (kit piece cell tint 6 shadow 4 colour and 3 crowd parts' shadow on both sides; off adds voxel surface shadows 2–3, so the stand-ins' warm still takes those). **Shadow groups** 4 a walk (1 a set's, `copies-shadow` handed 1; the rest voxel stand-ins), 195–372 ms of warm in all, against 105 and 1.3–1.8 s before Q11; 0 more on edge-again and town-again. **A set's wait** from hand-over to shown, edge 139 ms mean (max 283) vs 135 (242); edge-again 129 vs 130. **Town burst** (130 sets at load): 3,433 / 2,925 ms mean vs 4,094 / 3,111 (max 5.9 / 5.5 s vs 7.3 / 5.4 s), against 9.5–9.9 s before Q11. **Intervals over the cap + 10 ms** edge-walk 7 vs 7, edge-again 27 vs 59; town-walk 136 / 76 vs 399 / 83, town-again 95 / 98 vs 337 / 71 (pair 1's off ran at load 8 with production's browser on the GPU: page own 41.6 vs 33.3 ms; pair 2: 29.9 / 33.8 vs 29.3 / 29.2 ms, the noise of this host). **Worst interval** edge 83.3 / 66.6 vs 66.7 / 83.4 ms; town 83.4 / 100 and 100.1 / 83.4 vs 166.6 / 133.3 and 66.8 / 100.1 ms. Page errors 0 on all. **Q15: met** (sets' shadow programs after ready 0 on edge-walk, edge-again and town; shadow groups 4, not 105, 0 on the revisits; the wait within 0.1 s of off and under 0.35 s; the town burst under off's; intervals over no worse than off past the host's noise): **the warm stays on.** What the owner is told: a new kind of prop appears about 0.1–0.3 s after it comes in range, as with it off; its shadow shaders no longer build in a drawn frame; walking back builds nothing for solid props. This host measured no fewer long frames from it: the town's stutter is the main passes' draw count (fix 5) and the static map's steps (D1704), not these shaders; "no stutter" is not claimed, and whether Iris Xe feels the removed builds is unverified on target hardware.

## 12. Left out

- Fix 5: fewer set draws in the main passes (a model's rows and lists merged across sets into one draw per model and
  level; far sets' shadows and small far props dropped by distance). Its own later item.
- The main passes' per-draw cost beyond three's refresh (D1700's 14.6 ms share less what static gives back).
- Frame stats reading the diagnostics twice a second (D1650) and first render objects of arriving draws (D1651).
- Electron's own frame pacing, and medium and high on target hardware.
- A pad chord for the capture (owner decision 4's alternative, if chosen, is its own item).
