# Thirdlight — Status

Updated 2026-11-30. Current work: **47b is done** (`docs/plan-phase-47b.md`): the world edit mode (Sculpt, Paint, Fill, Splines, Rules), fog as a `gas` role with a plain look, fields derived from voxels, dressing rules and ground cover, a role traits table. Its phase run was green on unit and boot and RED on one picture (L3, the cave: D852). Accepted 2026-11-29 (`archive/briefs/acceptance-47b.md`). Its increment (47b.12 the fog brush, 47b.13 the fog body) is built, to be tried by hand after the merge. **47p (props in the world) is done** (`docs/plan-phase-47p.md`): its phase run was green; accepted 2026-11-29 on its defaults (`archive/briefs/acceptance-47p.md`). **47c (the editor at world scale, MCP, the manual) is done** (`docs/plan-phase-47c.md`): its phase run was green and accepted 2026-11-30 on its defaults (`archive/briefs/acceptance-47c.md`). **48 is done, accepted, merged into `main` and deployed** (2026-11-30, `docs/plan-phase-48.md`): the old level systems are retired; work continues on `main`. Wall-top fill is the one roof path (D829, deployed 2026-11-30). **49 (fluids)**: `docs/plan-phase-49.md` APPROVED 2026-11-30; 49a (data, flow, settle, waves, `ctx.water`, swimming) accepted 2026-12-01 and merged into `main` (`archive/briefs/acceptance-49a.md`); 49b (look, ripples, underwater, far, editor) accepted and merged 2026-12-02 (`archive/briefs/acceptance-49b.md`); a fix pass from the game projects is planned next; the demo scene runs beside it. 47T, 47L and 47a are done and accepted.
After the merge: **wall-top fill is the one roof path**, done 2026-11-30 (79743089, D829): every roof closes onto the wall under it; `wallTopFill` withdrawn.
What the engine is now:
`docs/architecture/voxel-engine.md`; owner decisions: `docs/decisions/owner-decisions.md`; order: `docs/roadmap.md`.

Defects: open rows in `docs/audit-2026-09-22.md`, closed rows in `docs/audit-closed.md` (D-numbers below).
On 2026-11-29 (after 47b.13): 223 open (M 34, L 189; no C or H); closed 630 (442 fixed, 177 superseded, 11 won't fix); next free D854.

Done: its unit tests prove the behaviour, `tools/gate.sh check` is green, and anything visual was looked at in a picture
opened by the agent (else it is "unverified"); the owner then looks and uses the editor by hand (`AGENTS.md`).
The owner reviews by building in the game folders; a problem comes back as a game request or a D-row.

## Phases

| Phase | Goal | Status |
|---|---|---|
| 0 | Commit the work, archive the packet process, reset the docs | done 2026-09-22 |
| 1 | The M1 authoring loop works in a real browser (D1, D4–D8, D14) | done 2026-09-22 |
| 2 | One current schema; every feature reachable through the product (D2, D3, D9, D22–D26) | done 2026-09-22 |
| 3 | The charter's first-release editor features (D15, D16, D27) | done 2026-09-22; multi-select, duplicate and reorder came in 7 and 12 |
| 4 | Beacon Reach playable in editor and export (D10–D13, D20, D28–D30) | done 2026-09-22; Beacon Reach removed in 24 |
| 5 | MCP parity with charter §7 (D18) | done 2026-09-22 |
| 6 | Real M4: templates, independent project, one-command start, backup (D17, D19) | done 2026-09-22 |
| 7, 7b | Unity-like editor layout (docks, menu bar, tiles); theme, logo, icons | done 2026-09-23; layout redone in 27 |
| 8 | Debt: one schema version, `backend.ts` split, no test code in production, unused deps gone (D21) | done 2026-09-24 (`9825bf7c` removed the v1/v2 model) |
| 9 | Towards a real platformer: materials, lighting, baking, rigs, input, physics, game flow, audio — `archive/plans/plan-phase-9.md` | done 2026-09-24 |
| 10 | Projects in the game's own repo (registry, `thirdlight.json` marker, MCP finds the project from its folder) | done 2026-09-23 |
| 11 | Play without the owner's browser (headless Chromium session for MCP) | done 2026-09-24 (as 9.2) |
| 12 | Foundations: folder objects and multi-select, tags, additive scenes | done 2026-09-24 |
| 13 | Material node graph | moved to 18 |
| 14 | Platformer toolset: collider as data with handles, spawn/timers/sensors — `archive/plans/plan-phase-14.md` | done 2026-09-24 |
| 15 | Everything editable: descriptors, generic Inspector, handles, tuning values as data — `archive/plans/plan-phase-15.md` | done 2026-09-24 |
| 16 | Graph editor framework, centre workspace tabs, Animator and script editor — `archive/plans/plan-phase-16.md` | done 2026-09-25 |
| 17 | Renderer: WebGPU with a WebGL 2 fallback, shading in TSL — `archive/plans/plan-phase-17.md` | done 2026-09-25 |
| 18 | Material node graph — `archive/plans/plan-phase-18.md` | done 2026-09-25 |
| 19 | Visual scripting compiled to behavior modules — `archive/plans/plan-phase-19.md` | done 2026-09-25 |
| 20 | Visual effects graph on GPU compute, CPU fallback — `archive/plans/plan-phase-20.md` | done 2026-09-25 |
| 21 | Performance and memory pass, budgets and a harness — `archive/plans/plan-phase-21.md` | done 2026-09-26 |
| 22 | Multithreading: simulation worker, editor workers (render worker not adopted) — `archive/plans/plan-phase-22.md` | done 2026-09-26 |
| 23 | 3D game foundations: 3D physics and controller, cameras, block layers, UI, modes, dialogue, saves — `archive/plans/plan-phase-23.md` | done 2026-09-27 |
| 24 | Engine/game separation: generic capabilities only, genre layer and Beacon Reach removed — `archive/plans/plan-phase-24.md` | done 2026-09-28 |
| 25 | Sprout and Skyforge requests as generic capabilities (TL-*, E18–E40) — `archive/plans/plan-phase-25.md` | done 2026-09-29 |
| 26 | Asset scale and streaming: asset database, no count caps, refcounted loading — `archive/plans/plan-phase-26.md` | done 2026-09-30; open D64, D71, D85–D88 |
| 27 | Editor layout: full-window editors, one Inspector, Project Settings window, icons — `archive/plans/plan-phase-27.md` | done 2026-10-02; open D106, D119 |
| 28 | Sprout and Skyforge requests, second batch (scene reload, keep-loaded objects, UI, animation) — `archive/plans/plan-phase-28.md` | done 2026-10-03; open D138, D146 |
| 28c | Performance baseline: draw only what is seen, simulation one frame behind, frame cap — `archive/plans/plan-phase-28c.md` | done 2026-10-06; open D160, D161, D164–D170 |
| 28b | Block and texture fixes: square cells, KTX2 texture arrays, world UVs — `archive/plans/plan-phase-28b.md` | done 2026-10-06; open D172–D178, D180 |
| 29 | Scalable lighting: probes, cached shadows, light layers, render scale, quality levels — `archive/plans/plan-phase-29.md` | done 2026-10-07; open D185–D190 |
| 30 | Level building: blocks, CDLOD terrain, rules and scatter, splines, streaming, generated architecture — `archive/plans/plan-phase-30.md` | done 2026-10-09; open D197, D202, D205, D207–D217 |
| 31 | Documentation and AI onboarding: the manual, generated reference, `tl_docs`, agent skill — `archive/plans/plan-phase-31.md` | done 2026-10-10; open D230–D233 |
| 32 | Decals and vertex paint — `archive/plans/plan-phase-32.md` | done 2026-10-11; open D236, D239, D242–D245 |
| 33 | Occlusion culling (Hi-Z + indirect draws on WebGPU, queries on WebGL 2; off by default, D282) — `archive/plans/plan-phase-33.md` | done 2026-10-18; open D282–D286, D288 |
| 34 | Level editors: full-screen edit modes, one brush kit, terrain editor — `archive/plans/plan-phase-34.md` | done 2026-10-12; open D254 |
| 35 | One layered surface material, vertex paint editor, decal editor and atlas — `archive/plans/plan-phase-35.md` | done 2026-10-13; open D261, D262, D265, D267; watch D266 |
| 36 | Block editor, kits as one item, Basic Kit, trim sheet spec, 3D starter template — `archive/plans/plan-phase-36.md` | done 2026-10-13; open D269, D271; watch D273 |
| 37 | Level editor polish: Navigate tool, docked panels, no white blocks while encoding — `archive/plans/plan-phase-37.md` | done 2026-10-17; open D275, D276, D278, D280; watch D277 |
| 38 | Sprout, Skyforge and Temporal requests, third batch; `ctx.scenes.load`/`unload` — `archive/plans/plan-phase-38.md` | done 2026-10-21 |
| 39 | See-through around subjects — `docs/plan-phase-39.md` | done 2026-10-22; open D297, D299 |
| 39b | Consolidation: unit-size rule, roots split, defect statuses, owner decisions applied — `docs/plan-phase-39b.md` | done 2026-10-24; open D305 |
| 39c | Linked prefabs: overrides, edit mode, nesting, variants, schema 8 — `docs/plan-phase-39c.md` | done 2026-10-24; open D308, D310 |
| 40 | GPU ground cover on any surface, wind with zones — `docs/plan-phase-40.md` | done 2026-10-25; open D212, D313; watch D319, D320 |
| 41 | One physics backend: Rapier 3D, 2D as a switchable plane — `docs/plan-phase-41.md` | done 2026-10-26; open D328; watch D331 |
| 42 | Unified lighting: surface radiance cache, `area` lights, room probes, TAAU, one bake — `docs/plan-phase-42.md` | done 2026-10-28; open D339 |
| 43 | Clustered forward lighting, shared shadow atlas, 16-light cap lifted — `docs/plan-phase-43.md` | done 2026-10-30; open D400, D405 |
| 44 | Consolidation from the global audit (G1–G22) and a docs reset — `docs/plan-phase-44.md` | done 2026-11-01, owner look pending (e73f0f5a): G1–G22 fixed; @thirdlight/shared + redefinition ratchet 163→26; docs 6.3→4.3 MB; full gate green 30 min |
| 44b | Camera: occlusion modes per camera, adaptive exposure — `docs/plan-phase-44b.md` | done 2026-11-01, owner look pending: pull-in/see-through/none per camera, auto-exposure, bloom after exposure, three r187; D339 fixed; full gate red→fixed; open D427, D429 |
| 45–49 | Voxel world: formats (45), core (46a–e), structures and tools (47a–c), migration and merge (48a–c), water (49) — `docs/plan-phase-45.md` | 45 done 2026-11-02; 46a–46d done 2026-11-03…09 (owner looks pending); 46d-b done 2026-11-11 (owner look pending: acc46d-b); 46d-c done 2026-11-13 (owner look pending: acc46d-c) |
| 46f | Shared foundations: profiler + budget table + frame arbiter, interaction field, trees and cover in the culled table, one undo, cheap merges — `docs/plan-phase-46f.md` | done 2026-11-14, owner look pending (5 questions, plan §10): Profiler tab + overlay, interaction field, copies and cover as culled-table rows, one undo with voxel redo, memory table; open D646, D652, D654–D658 |
| 46e | Lighting, regions and the walk graph: GPU time per pass, one occupancy walk, open regions, voxel shadows, the lighting storage A/B (46e-a); the choice built out, rooms, culling, walk graph (46e-b) — `docs/plan-phase-46e.md` | 46e-a done 2026-11-16: owner chose the volume. 46e-b done 2026-11-20 (volume on per tier; props; rooms; walk graph; D740 open): `archive/briefs/acceptance-46e-b.md` |
| 47a | Structures and water bodies: regenerated structures (buildings on their own grids, road, path and river splines), doors and windows as props with portal state, water bodies that follow ground edits, a plain liquid look — `docs/plan-phase-47a.md` | done 2026-11-24 (47a.0–47a.11, close 47a.13; 47a.12 not built, D741 open); owner look pending: `acc47a`, five questions |
| 47L | The lighting pass (owner 2026-11-24, before 47b): mid-distance specks and missing house parts dated and fixed, light through walls, corners and shut doors, patchy indirect light, partial cells (D741), the 128-lamp scene (D740) — `docs/plan-phase-47l.md` | done; accepted 2026-11-25 (`acc47l`; D810 fixed, WebGL 2 unchecked, D692/D808 accepted, costs on `docs/perf-recommendations.md`) |
| 47T | The test suite reset (owner 2026-11-26, before 47b): unit tests first, a five-test boot check, looks from pictures, performance recorded not gating, cached worlds, a check under 5 min, about one hour of test time a phase — `docs/plan-phase-47t.md` | DONE 2026-11-26: check 39 → 4 min; 180 browser files archived; 355 → 212 open; `acc47t` ACCEPTED (all defaults). 47b not begun |
| 47b | The world edit mode, a role traits table, fields derived from voxels, the level fill as a stroke, fog as a gas role, dressing rules and ground cover — `docs/plan-phase-47b.md` | DONE 2026-11-27 (G1–G6). Phase run red on L3 (D852). Acceptance page published. Increment done 2026-11-29: 47b.12 fog brush (G7), 47b.13 fog body (G8, D850 fixed); to try by hand after the merge. 47p's plan next |
| 47p | Props in the world: a `prop` role, stamps from models at import, a generated prop overlay (world and structure grids), rule-placed large plants as a generated set — `docs/plan-phase-47p.md` | DONE 2026-11-29: phase run GREEN (39 of 39 pictures); `archive/briefs/acceptance-47p.md` on the review page, five questions; D854–D863 (8 open). 47c's plan proposed |
| 47c | The editor at world scale: create a world, MCP reads and an agent guide, Play hears edits (D459), copy and paste of voxel blocks, the world map, cut-aways and voxel views in the Scene view, the stairs tool (D775), one manual chapter — `docs/plan-phase-47c.md` | DONE 2026-11-30: phase run GREEN; accepted 2026-11-30, defaults stand; D864–D871 (5 open) |
| 48 | The old level systems retired (block layers, heightfield terrain, generated architecture; no converters, projects keep their data), the 3D starter on voxels, then the merge to main — `docs/plan-phase-48.md` | DONE 2026-11-30: accepted, merged into main (b66473da) and deployed; 4 of 5 projects open with retired-systems lines (Temporal: stale lock, D878); check on main GREEN |
| 49 | Fluids: water first, lava and the rest by material (a fluid block and graph input, flow, a run-time settle, waves, buoyancy and swimming, ripples, underwater, far water, sea level, presets) — `docs/plan-phase-49.md` | done: 49a merged 2026-12-01, 49b accepted and merged 2026-12-02 |
| 49f | Fix pass from the game projects (the demo's and Temporal's engine gaps) — `docs/plan-phase-49f.md` | DONE 2026-12-03, all three merged on the owner's overnight word: 49f-a (fixes, Play start in 4 s, lighting diagnosed), 49f-b (soft ground, water to the banks, heightmaps), 49f-c (kit materials, seams, see-through on cells; D950 cost open); acceptance defaults stand (2026-12-04) |
| 49g | Lighting from 49f.6's diagnosis: the volume fixed at medium and high, direct light and shadows only at low, ready waits for the world and its light — `docs/plan-phase-49g.md` | DONE 2026-12-05: low direct only (GPU 18.96 → 11.06 ms), volume fixed at medium/high, L1, ready waits for near drawn + lit; run GREEN; acceptance-49g published; D1000, D1001, D835, D1005 open |
| 49h | Second fix pass from the game projects (Temporal, Skyforge): texture arrays, 16-texture voxel programs, Static props in Play, GPU failures, materials, tools — `docs/plan-phase-49h.md` | DONE 2026-12-06: 49h-a, 49h-s, 49h-b merged and deployed (KTX2 by material, slot pool, ≤16 textures, far glow, H2–H4); D1052, D1053 open; acceptances published |
| 50 | Vegetation rendering: plant levels, shadows and impostors selectable and budgeted, a bench forest, decision pictures, a species' model checked, far crowns, cover's first draw, wind by level — `docs/plan-phase-50.md` | DONE 2026-12-07: V1 species fields, impostors opt-in (D1150, D1153 fixed), D843, D844, D847 fixed; run GREEN; acceptance-50 published; merged and deployed; D1151 open |
| 51 | Fog: lit fog, a density window and a slab march (D841), interactive ground fog, far fog in the far cache (D782's gas half), fog volumes lit and script-writable (G13, G15), froxels last — `docs/plan-phase-51.md` | DONE 2026-12-08: lit soft fog (D841), patches, wake, far fog (D782), scripted volumes; froxels cut; run GREEN; acceptance-51 published; merged, deployed; D1200, D1202–D1204 open |
| 51b | Fog lit by every light type (lamps, point, spot, area; shadowed ones not through walls), and a structure's own fog (world fog kept out of a structure's box, the grid's fog drawn; D1200) — `docs/plan-phase-51b.md` | DONE 2026-12-08: lamps light fog (L67), a house's own fog (L68, E32); run GREEN; accepted 2026-12-09 (defaults); merged, deployed; D1251, D1256 open |
| 52 | Draw rings and LODs: one draw table, props and plants as models through the mesh rings, fades, far woods (D1151, format 6), Intel at low — `docs/plan-phase-52.md` | DONE 2026-12-09: merged, deployed; acceptance-52 with 51b; D1300–D1302, D1304, D1305 open (the demo's sheet at low) |
| 53 | The performance pass: 53.0 measure first (now, the baseline), then 50, 51, 52, then 53.1–53.8 (post stack, see-through, lighting read, streaming, occlusion, memory, edit time, Play start) — `docs/plan-phase-53.md` | DONE 2026-12-10: D1305, D1304 fixed (demo at low 34 → 8 ms GPU); phase run 93 → 70 min; accepted 2026-12-10 (defaults); merged, deployed |
| 54 | Networking: a connection scripts use, messages in the step and recorded, networked objects as components (`netObject`, `netTransform`), tools; from the TOP Reborn client's N1–N14 — `docs/plan-phase-54.md` | DONE + MERGED + DEPLOYED 2026-12-11 (lean run, one check): ctx.net, recorded events, netObject/netTransform, paths, prediction, pool, playtest sources; crowd bench not run |
| 56 | Layers: one stack per world (heightmap, biome, spline, sculpt, paint, props) compiled to voxels nearest-first; biomes from a colour map — `docs/plan-phase-56.md` | DONE + MERGED + DEPLOYED 2026-12-12: 56a, 56b (far build bounded, followers batched, heightmap + biome layers, one import, brush); 56.20 rule change 1 km: ring 4 s (was 42–47), ground 37 s; 56.7 stamp layer moved to noted |
| F3, F4 | Fix batches 3 and 4 (owner 2026-12-12): barrier role, any-host servers, import fixes, small asks; sea to horizon, far water depth, pad keyboard, collision hand-over — `docs/briefs/fixes-3.md`, `docs/briefs/fixes-4.md` | F3 DONE + MERGED + DEPLOYED 2026-12-12 (ed82ff62, one check: 5 reds fixed, green); F4 DONE + MERGED + DEPLOYED 2026-12-13 (89aef4a1, one check: 1 red fixed, green) |
| 57 | Swappable character parts on one rig (TOP C1) — `docs/plan-phase-57.md` | DONE + MERGED + DEPLOYED 2026-12-13 (8c80e749, one check: OOM in shared test workers fixed, green); 150 × 5 parts: median 33.3 ms at 30 Hz, p90 35.5; crowd drawing noted for after |
| 58 | Desktop export (Electron): Windows, Linux, Steam Deck — `docs/plan-phase-58.md` | DONE + MERGED + DEPLOYED 2026-12-13 (4ecb7781, one check: 1 red fixed, green); Electron 45.7.0; builds ~160 MB Windows, ~125 MB Linux + game; launch on devices unverified |
| F5 | Fix batch 5 (owner 2026-12-13): TOP Reborn's pad/keyboard focus (U11–U13), axis glyph text, decals reporting what they mark, exports needing WebGPU — `docs/briefs/fixes-5.md` | DONE + MERGED + DEPLOYED 2026-12-13 (f8da12ca, one check green); P5 decal and P6 export ground not reproduced as engine faults (P6: their test routing aborted the voxel workers; now reported) |
| F6 | Fix batch 6 (owner 2026-12-14): TOP Reborn's UI forms (U5), seams (U6), clip and scroll (U7), master/voice volume (U8), drag and drop (U9), atlas images (U10), driver uiValues (T1) — `docs/briefs/fixes-6.md` | DONE + merged + deployed 2026-12-14 (dacf1688) |
| F7 | Fix batch 7 (owner 2026-12-15): kit pieces moving with the camera (W11), camera vs barriers (W10), job ids (W9), Problems clear (P5), pad button style (I-8), Play decals (D1) — `docs/briefs/fixes-7.md` | DONE + merged + deployed 2026-12-15 (f55c1030); W11 (D1500) and D1b not reproduced here, one run asked of TOP |
| 59 | Streaming without hitches (TOP W12–W16): workers, job size, programs before ready, quality change, material streaming, render CPU — `docs/plan-phase-59.md` | DONE + merged + deployed 2026-12-15 (ac511bc3): up to 12 workers, shaders built before ready, uploads in bands, pool kept across quality, quarter albedo class, machine budgets; D1553 open; 59e.1 not built |
| 60 | Instance sets loaded by tile (TOP W20-B) — `docs/plan-phase-60.md` | DONE + merged + deployed 2026-12-16 (8c1526cd): sets held by tile within their draw end (bench: 29 of 300 held at the start view, walked 5,547 → 669), `bounds` filled at a set's next write, set impostors (`impostorSize`); D1600 (Play crash) fixed |
| F9 | Fix batch 9 (owner 2026-12-16): a materials image in the heightmap import (B), a fast whole-world column check `queryVoxels {columns}` (C); W21 declined — `docs/briefs/fixes-9.md` | DONE + merged + deployed 2026-12-16 (59c5a865): 4 km import with materials 130–141 s (+ far cache/sea 246–370 s), whole-map check 74 s; D879 (no sea in queryVoxels) open |
| F10 | Fix batch 10 (owner 2026-12-17): a far-work pause that holds through a scripted build (TOP W22) — `docs/briefs/fixes-10.md` | DONE + merged + deployed 2026-12-17 (5f94f775): kept through import, release, rename; one far build on resume, equal to one from scratch |
| 61 | Crowd drawing performance pass (TOP W18 + W23) — `docs/plan-phase-61.md` | DONE + merged + deployed 2026-12-17 (51ac6920): worn parts batch (150 chars: 900 → 159 draws, page 21 → 10 ms), sets of a model share rows, fixed selection places; W23 not met (sets +17.5 ms at low, flight 24 slow frames vs 118); 61.5 dropped, D1650/D1651 open |
| 62 | Prop hitches in exports (static shadow map for props, three's static flag, shadow sources by look, set shadow programs ahead, D1703, keyboard-free capture) — `docs/plan-phase-62.md` | DONE + merged + deployed 2026-12-17 (394ccd70): town (low, export) 42 → 28–31 ms, frames over cap+10 ~200 → 20–65 a minute; D1701–D1703 fixed; D1700 (main-pass draws, fix 5), D1704 (map steps) open |
| 63 | The frame on Steam-CT (pacer, late copies a frame, unseen characters' poses) — `docs/plan-phase-63.md` | DONE + merged + deployed 2026-12-18 (cd7e094ae): this host (Steam-CT's hardware) town walk page 32–38 → 23 ms, frames of 2 refreshes 75 → 98 %; D1750 fixed; D1751 (fix 5), D1704 open |
| 64 | Quit (U15), fewer set draws (fix 5), static map steps (D1704) — `docs/plan-phase-64.md` | DONE 2026-12-19; 60 Hz perf-loop 2026-12-20 (`b81d3e07d`–`96e394c97`, `garner` low): D1650/D1800 fixed, D1700/D1704/D1751 narrowed (walk 27.87→20.95 ms, over 598→136, p95 16.8; turn 28.07→19.68; edge 11.21; strafe ft 17.83; Windows/high unverified) |
| 64b | Medium @ 30 Hz, hitch budgeting, startup clawback & impostor fix (`10.0.30.111`, Iris Xe) | DONE 2026-12-21 (`fc50a6374`–`fb4706852`): removed 674 MiB false `rigs` (`top-reborn` startup −52–85%, heap −54–90%); budgeted attach/voxels & sliced static shadows (low 60 Hz `p99` 16.8 ms all 5 routes, med 30 Hz `over` 1–2); impostor `consoleErr` 0; Win/high unverified |
| 65 | Sprites in a 3D world (HD-2D) — `docs/plan-phase-65.md` | IN WORK since 2026-12-25 (owner: all parts to the end, no stop after the proof, not waiting for Low 60): 65.0 the proof and 65.1 sprite sheets done; 65.2 the sprite on objects next. Done without direct access to the owner's hardware |
| — | Engine verdict (owner request) — `docs/verdict-2026-10-04.md` | 2026-10-04: keep; the owner resumed feature phases with 28b; open D153, D156 |

Phases 0–43 are owner look pending where visual or audible (see above). A row's open D-rows are the ones it named;
the defect list holds the rest.

## Notes

- Tests: `npm test` (every unit test); `tools/gate.sh check` per green commit (build, lint, the fast unit set, the
  five-test boot check), `tools/gate.sh phase` at a phase's close (AGENTS.md "Tests and the gate").
- Run it: `npm start` (`docs/deployment.md`). One owner token (`~/thirdlight/owner-token`) for the browser, MCP and
  admin routes. The service runs process-level inside the Proxmox LXC (`docs/environment.md`); no containers.
- Project data: game folders registered in the data root (`/home/dadmin/thirdlight/projects/`).
