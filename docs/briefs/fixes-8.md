# Fix batches 8a and 8 — TOP Reborn W19, W17, S1, W20-A

Owner 2026-12-16 (register row; `gap-triage-2026-12-16.md`). The reviewer's rules T1–T10 in the triage page are binding.
8a ships alone first; 8 follows on a fresh branch. Lean: one `tools/gate.sh check` before each merge.

| Row | Request | Builds (rules) | State |
|---|---|---|---|
| 8a.1 | W19 (P0): script part writes refused in Play and exports | T1, T2: `partFor` on v5 model fact rows; test through the real builder, validator and page path | done — fact rows carry `partFor`; page's part table from facts only (`partRigsOf`); real-export test, fails without the fix; browser unverified, ef4343f21 |
| 8.1 | W17: part LODs at first import | T3, T4: `importAssets {…, partFor}`; per-file reject; new files only | done — new models parts before conversion (skinned levels in v1); bone misses rejected alone; known file with another rig `part_for_differs`; HTTP tests; editor dialog has no rig picker, f24b3decc |
| 8.2 | S1: coarse browser/OS on `ctx` | T5, T6: `ctx.system`, shared classifier, "other" in every Play, "desktop" in desktop exports, recording header | done — `classifySystem` (shared), start argument to worker/host/runtime, Play reads other, recording header + replay digests tested; export in a real browser and the desktop build unverified, 23720029b |
| 8.3 | W20-A: instance sets cost only what is in view | T7 profile + counts first, then T8–T10 in the profile's order | done — bench 300 casting sets, ~10 in view: page 35.1 → 5.4 ms, draws 2,534 view + 1,262 shadow → 82 + 36; T8 then T10, T9 (end band, whole-set test); no tile bucket; shadows on receivers unverified by eye, daad20e38, 1c36ee2f0 |

Internal calls (one line each):
- 8a.1: `partRigsOf(content)` moved to `game-host` `runtime-content.ts` and exported, so the test runs the page's own function; it reads `facts` only (v4 builds' facts are their asset rows, which carry `partFor`).
- 8.1: `partBonesRefusal` exported from commands and re-exported by workspace (the backend imports no command code), so the folder import runs the command's own check per file.
- 8.1: a known file whose record names another rig is reported `part_for_differs` in `folderImport.rejected` (a report code, not a command error); the editor's folder import sends no `partFor` (MCP and scripts of the command only).
- 8.2: a recording file is `{start: {system}, frames}` (a bare list from before still reads); `recordingFileParts` in project-model (backend reads it through the limits subpath), `parseRecording` in runtime.
- 8.2: `ctx.system` is non-optional in the typings: a host that gives no families reads `other` (the runtime's fallback); graph nodes Browser and Operating system (string outputs).
- 8.2: ChromeOS reads os `other`; Opera, Samsung Internet, Yandex, UC and Vivaldi read browser `other` (Chromium-based, not Chrome).
- 8.2: "every Play" is proven on the game host Play composes (both threading modes, no families given); the Play page passes none.
- 8.3: "the existing shadow distance" for a casting set is where the key light's maps take casters: across its light from the followed point within √2 × the static map's half side plus a step (`CachedShadowNode.coverHalf`), or that near the eye (lamps' atlas round the view); no cover, no bound.
- 8.3: a set shown but no draw needed keeps its places in the culled table, unlisted (`CopyRowsSource.drawn`): no rewrite of its copies when it comes back.
- 8.3: the end band is defined once beside `objectDrawEndM` (`objectDrawEndBand`); instance sets take it from their scene's one voxel world (`StampedDrawCut.setDrawOf`), asked at each cull (`GpuCopySetOptions.endOf`), so a tier switch moves it.
- 8.3: no `PLANT_TILE_M` bucket: the culler tests each set's whole sphere first (one test for a set out of view, past its end or out of shadow reach); a bucket is phase 60's tile residency.
- 8.3: non-shadow cameras other than the view (probes, reflections) no longer see sets the view does not; no such pass draws copy sets at low.

## 8.3 profile (T7)

Bench `tools/voxel-bench/instance-sets-cli.ts` on staging (`bench-instance-sets`: the 3D starter, 300 sets of 20 copies,
30 models of three levels × two materials, every set casting, round-robin over 8 × 8 tiles of 256 m; the scene's camera
30 m up in the first row looking out: about ten sets in view), `play-start --quality low --render-cpu 60`, 1280 × 720,
30 Hz cap, one play each. Per frame, before (4f2dfc2c1) → after (daad20e38):

| | before | after |
|---|---|---|
| page frame (profiled, no wrappers) | 35.1 ms | 5.4–5.7 ms |
| view passes (two-pass): draws / own ms | 2,534 / 14.9 | 82 / 1.3–1.9 |
| key light dynamic map: draws / full refreshes / node updates / ms | 1,262 / 1,262 / 20.2k / 11.5 | 36 / 36 / 576 / 0.6–0.8 |
| objects walked / of them hidden (view) | 3,692 / 1,119 | 3,692 / 3,571 |
| levels of detail and culling span | 2.1 ms | 0.9–1.1 ms |

Where the cost was: three's per-draw work for draws no copy of which was in view (each set's every level shown to the
view while any block could reach it, and every casting draw to the shadow map), the shadow map's draws each fully
refreshed. Uniform writes were few either way (5–10 a frame); onBeforeRender runs once per drawn object (the `drawn`
counts). A first reading without casting (follow camera, 2 sets' tiles in view) read 15.0 ms, 1,328 view draws. Built in
that order: T8 (draws hidden per pass need), T10 (a set no pass draws is not listed: its selection and parameters
skipped), T9 (end by size, whole-set test). Load 3–11 on the shared host; one play each.
