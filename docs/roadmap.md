# Thirdlight roadmap

The order of the phases since 14 and the principles every phase follows (owner decisions from 2026-09-24 on).
Each phase's status is in `docs/STATUS.md`. Where a plan leaves a choice open, the session takes the plan's default
(or the most generic sound choice), records it in that plan's decision log as "default chosen, owner to confirm",
and moves on; unanswered defaults count as approved (owner, 2026-10-26; `docs/decisions/owner-defaults.md`).

## Principles (apply to every phase)

1. **Generic, never demo-shaped.** Every feature, component, field and
   default is designed for all potential projects (any genre: platformer,
   top-down, puzzle, 3D walker…), not for Sprout or Beacon Reach. A default
   is an engine default with a genre-neutral reason written next to it
   (e.g. "1.8 m: an adult human"), never a value fitted to the demo.
   Tests use neutral fixtures. Sprout is a consumer: its own values live
   in its own project data and scripts. When an existing default turns out to be demo-shaped,
   fix it and log it. This covers **API shape and dimensionality**, not only
   values: a port, library or data model that only works in 2D, on one axis
   or for one genre is demo-shaped even when every default is neutral
   (the 2D-only simulation found in 2026-09-26 was this; phase 23).
1b. **Capabilities, never game rules** (owner, 2026-09-27, strict). Before
   adding a component, block, field or API, ask: would a game in a
   different genre use it unchanged? If it encodes what the game *is*
   (winning and losing, lives, currencies, scores, enemy behaviour, level
   order), it is project code. It goes in the game's own repo as scripts or
   shared libraries, built on engine primitives. Neutral defaults do not
   make a game rule generic. The engine never reads a game repo, and game
   repos are not engine test fixtures (`archive/plans/plan-phase-24.md`).
2. **Everything that affects the game is an object in the editor.** Any
   data the game reads can be seen, selected and edited in the editor —
   Inspector fields, and Scene-view handles for anything with a size, range,
   direction or path. No engine value a designer would tune stays a hidden
   constant: it becomes data with an engine default (engine *limits* that
   protect the runtime — budgets, caps — may stay constants, documented).
3. **One mutation path.** The backend owns project state; the editor, MCP
   and scripts-at-edit-time use the same commands (AGENTS.md).
4. **The runtime never imports editor code**, exports run without the
   editor, determinism and replays hold (a data default equal to the old
   constant keeps every recorded replay valid).
5. **Renderer target: WebGPU** (owner decisions 2026-11-10, 2026-11-25).
   Shading is authored once (three.js TSL/node materials). Rendering work is
   designed, built, tested and measured on WebGPU; WebGL 2 is no longer
   checked or kept working.
6. **Observed, not claimed.** Visual/audio results are "owner look pending"
   unless observed in pixels by a test.
7. **Performance first, with soft targets** (owner, 2026-10-03; targets
   2026-11-10). The floor GPU (Intel Iris Xe) runs the low tier at 720p with
   upscaling, capped at 30 Hz; streaming keeps a world around a camera at
   150 m/s, coverage first. Every item is measured at the display's cap,
   never uncapped. A phase's performance targets guide the design; a missed target is
   recorded with its cause and a follow-up, never a reason to throw away
   working progress.

## Order

| Phase | Plan | What |
|---|---|---|
| 14 | `archive/plans/plan-phase-14.md` | Character collider as data with Scene handles; phase 9 leftovers |
| 15 | `archive/plans/plan-phase-15.md` | Everything editable: component descriptors, generic Inspector, handles for every sized/ranged field, tuning values as data, script property visibility (public/private) |
| 16 | `archive/plans/plan-phase-16.md` | Graph editor framework; centre workspace tabs; Animator and the script editor move there |
| 17 | `archive/plans/plan-phase-17.md` | Renderer: WebGPU with WebGL2 fallback (three WebGPURenderer + TSL) |
| 18 | `archive/plans/plan-phase-18.md` | Material node graph (was planned as phase 13) |
| 19 | `archive/plans/plan-phase-19.md` | Visual scripting (blueprint-style graphs compiled to behavior modules) |
| 20 | `archive/plans/plan-phase-20.md` | Visual effects graph on GPU compute (CPU/WebGL2 fallback) |
| 21 | `archive/plans/plan-phase-21.md` | Performance and memory pass |
| 22 | `archive/plans/plan-phase-22.md` | Multithreading: simulation worker, optional render worker |
| 23 | `archive/plans/plan-phase-23.md` | 3D game foundations: 3D physics and character controller, cameras, pointer and 3D queries, block layers, project UI, game modes, dialogue, sequencer, audio, saves (gap list from the Skyforge Tactics dogfooding project) |
| 24 | `archive/plans/plan-phase-24.md` | Engine/game separation: tests off Sprout, neutral starter, modules from the manifest, generic primitives, genre layer and Beacon Reach deleted, a vocabulary guard (`docs/audit-engine-game-separation.md`) |
| 25 | `archive/plans/plan-phase-25.md` | Requests from Sprout and Skyforge Tactics: bugs, scale limits, lights per scene, generic component access and shared libraries, movement, test tools, terrain, a project window with folders, faster Play start and scene loads |
| 26 | `archive/plans/plan-phase-26.md` | Asset scale and streaming: no per-project asset count caps, a Unity/Godot-style asset database (files with sidecars, resources as files), one audio kind, addresses and labels, refcounted runtime loading, texture streaming, the editor at thousands of assets |
| 27 | `archive/plans/plan-phase-27.md` | Editor layout (owner, 2026-09-30): first Skyforge's upgrade gaps E46–E51 (screenshots of real scenes, messages in physics-holding modes, missing files, re-import reports, replay answers, textures inside models; owner, 2026-10-01), then full-window editors with the one Inspector, Project Settings as one window, Lighting and Environment from the Window menu, a small dock, environment per scene, icons and a visual pass |
| 28 | `archive/plans/plan-phase-28.md` | Requests from Sprout and Skyforge Tactics, second batch (owner, 2026-10-02): small defects, script sounds owned by their object, a fixed effect-light pool, an engine-owned view with keep-loaded objects instead of start scenes, `ctx.scenes.reload` with the engine's run restart and new game deprecated, no behavior property cap, world transforms, runtime material swap, game UI (sounds, cover scaling, bindable offset and opacity), animation (blend speeds, start times, look-at), compound and offset colliders, WebP to KTX2, shared textures, `ctx.stats` |
| 28c | `archive/plans/plan-phase-28c.md` | Performance baseline (owner, 2026-10-04, after the verdict): three.js gets only what is drawn, LOD attaches one level, matrices only for what moved, the Scene view on Play's render path, the simulation one frame behind, a frame cap |
| 28b | `archive/plans/plan-phase-28b.md` | Immediate block and texture fixes (owner, 2026-10-03): square cells (D52), texture arrays packed from KTX2 textures and per-slot layers, world-aligned block UVs in metres with box mapping, per-layer settings on the layered material, bulk block meshing off the frame, block undo and footprint leftovers |
| 29 | `archive/plans/plan-phase-29.md` | Scalable lighting: probes baked from static objects for every 3D object, cached static shadows with dynamic casters on top, light layers, per-vertex local lights, effect lights on the GPU, AO and render scale, measured at 1080p on an iGPU |
| 30 | `archive/plans/plan-phase-30.md` | Level building (owner, 2026-10-03): blocks completed (binary chunks, per-chunk undo, no cell caps, a mesh simplifier, live blocks, edge pieces, auto-connect, side-face paint, interiors, kit swaps), terrain (heightfield tiles, CDLOD, heightfield collision, one baked rule system for materials and scatter on blocks and terrain, GPU ground cover, impostors, splines for roads, paths and rivers, edit layers, stamps, erosion, tile streaming) and the handoff between them (matching heights, one material and lighting across the seam, a surface query, height fog); soft targets at 1080p on an iGPU |
| 31 | `archive/plans/plan-phase-31.md` | Documentation and AI onboarding: a generated reference, a manual with how-to guides, `tl_docs` and MCP instructions, a Thirdlight skill installed into game folders, a hand-built dogfood project |
| 32 | `archive/plans/plan-phase-32.md` | Decals and trim-sheet materials (owner, 2026-09-29; scene depth as a material input, added 2026-10-01 from Skyforge's playtest, is built in 30.14 for river shorelines and reused here for projected decals): a decal material mode for mesh decals in GLBs (blend over the surface, depth offset, per-channel albedo/normal/roughness), projected decals evaluated in the material (Godot-style), static `DecalGeometry` placement in the editor, and painting mesh vertex colours in the editor with 25.21's brush; paint is a per-copy stream the shader reads by instance and vertex index, so painted copies stay in their instanced draw (Unity's additional vertex streams); `specular` on the graph `pbr` output (Skyforge E63, added 2026-10-02) |
| 33 | `archive/plans/plan-phase-33.md` | Occlusion culling (owner, 2026-09-29): measured first (perf classes for open and occluded views); GPU Hi-Z culling on WebGPU (depth pyramid from the last frame, a compute pass tests chunks, batches and instances and writes indirect draw counts, two passes so nothing pops in late; Unity 6 GPU occlusion culling, Unreal HZB); occlusion queries per chunk or large object on WebGL 2 (Godot-style CPU occluders only if measurements need them); static objects and terrain occlude by default, an optional `_OCC` occluder node per model; runs after phase 37 |
| 34 | `archive/plans/plan-phase-34.md` | Level editors (owner, 2026-10-12): an icon per object type, a full-screen edit mode on the live Scene view showing only the edited object, one brush kit for every brush, noise-masked paint, a layer palette, the terrain editor; runs before 33 |
| 35 | `archive/plans/plan-phase-35.md` | One layered surface material for terrain, blocks, walls and props (trim and tiling layers, wetness), material types that declare what they read, height in albedo alpha, the vertex paint editor, the decal editor and atlas |
| 36 | `archive/plans/plan-phase-36.md` | The block editor, kits as one item with a kit editor and an engine Basic Kit, the trim sheet spec with real-height trims, a 3D starter template |
| 37 | `archive/plans/plan-phase-37.md` | Level editor polish (owner, 2026-10-16): tools can be deselected (Navigate), docked collapsible panels, no white blocks while textures encode, a fast cold decal atlas; runs before 33 |
| 38 | `archive/plans/plan-phase-38.md` | Requests from Sprout, Skyforge Tactics and Temporal, third batch (owner, 2026-10-21): scripts that fail alone, type-checked publish, Play tools that keep errors, a character timeline track, prefab updates, 2D block collision; `ctx.scenes.load`/`unload` the one way to change levels |
| 39 | `docs/plan-phase-39.md` | See-through around subjects (owner, 2026-10-21, from Temporal G7): a dithered circle around each subject through whatever is in front of it, above its feet only, every object by default |
| 39b | `docs/plan-phase-39b.md` | Consolidation (owner, 2026-10-21, from the maintainability assessment): unit-size rule, the large roots split, gate within budget, defect statuses, owner decisions applied |
| 39c | `docs/plan-phase-39c.md` | Linked prefabs (owner, 2026-10-22): overrides, edit mode, nesting, variants, unpack, player prefabs |
| 40 | `docs/plan-phase-40.md` | Ground cover at scale and wind (owner, 2026-10-21): GPU-driven cover on any surface, global wind with zones, bending from subjects; a 1 km² meadow at 60 Hz on the Iris Xe |
| 41 | `docs/plan-phase-41.md` | One physics backend (owner, 2026-10-21): 2D as a switchable plane constraint, the 2D backend removed |
| 42 | `docs/plan-phase-42.md` | Unified lighting (owner, 2026-10-22), on a branch after 41: one surface radiance cache for every static surface (direct light from every light kind with traced soft shadows, bounced light, emissive, a new `area` light), probes per room through portals, reflections from the same tracer, updates only where something changed, TAAU on an integrated GPU; the bake is the same system saved, drawn on WebGL 2
| 43 | `docs/plan-phase-43.md` | Clustered forward lighting (owner, 2026-10-26), after 42: our own per-cluster light lists (points, spots, `area`), local-light shadows from one shadow atlas sized by a per-tier budget; lights reaching moving objects and pixel-rate highlights beside 42's surface cache; lifts the 16 per-pixel local lights (D204) |
| 44 | `docs/plan-phase-44.md` | Consolidation (owner, 2026-10-26): the global audit's findings G1–G22 (`docs/audit-2026-10-26-global.md`), helpers with one home and a redefinition check, caps lifted, splits, a docs reset; no new features |
| 44b | (owner draft) | Camera (owner, 2026-10-28): occlusion modes chosen per camera, adaptive exposure, the bloom fix |
| 45–49 | `docs/plan-phase-45.md` | Voxel world (owner, 2026-10-28): one 0.5 m voxel world replaces block layers, terrain and generated architecture; formats first (45), then core (46a–d), structures and tools (47a–c), migration and merge (48a–c), water (49); the Iris Xe is the floor tier |
| 46f | `docs/plan-phase-46f.md` | Shared foundations (owner, 2026-11-12), before 46e: a frame profiler with one budget table and frame arbiter, the interaction field on a camera-following window helper, trees and ground cover in the culled-instance table, one undo for scene and voxels, the cheap merges of `docs/research/duplication-audit.md` |

The voxel programme's order from 46d-c on (owner, 2026-11-12; it replaces `docs/plan-phase-45.md` §4's order;
what each sits on: `docs/architecture/voxel-engine.md` §6):

1. **46f Shared foundations** (`docs/plan-phase-46f.md`).
2. **46e Lighting**: opens with one occupancy grid walk and open-region labelling; the surface cache against a
   voxel light volume decided with the profiler; rooms as a derived "enclosed open region" for light, cut-away
   and audio; connectivity culling only if it measures better than the depth pyramid; the walk graph on a
   generic A* core.
3. **47a Structures**: regenerated structures (a definition → voxels + overrides) for buildings and for road,
   path and river splines; **water bodies** as definitions (seed, level, liquid material) whose liquid voxels
   are regenerated when the ground in their reach is edited, in the editor only, bounded and flagged when
   breached, with a plain liquid look; the regenerate step is what a later run-time settle calls.
4. **47b World edit mode** (`docs/plan-phase-47b.md`): one mode on the brush kit in the Scene view; fields derived from voxels; the
   height-based fill for water and fog; the fog role and fog painting with a plain look; material dressing,
   scatter rules and vegetation rules as one item.
5. **47p Props in the world** (owner, 2026-11-26; plan `docs/plan-phase-47p.md`, approved 2026-11-29; props in a structure grid stamped into its lattice): a `prop` role as one more
   row of the role traits table; stamps voxelized from models at import; a prop's voxels as a generated overlay
   over the base world (composed where the editor reads chunks, flattened at export, never authored voxels);
   rule-placed large plants (the dressing's large class) and hand-placed large static objects stamped alike; the
   near mesher skips prop cells and the object's own model is drawn, while light, paths and collision read the
   cells and the far bake includes them, so forests and rocks show in the far bricks. Collision from the voxels,
   rough, for now. No fade between model and brick: a known limitation until the rings phase.
   **Owner, 2026-11-27: the dressing's classes differ by where they are placed.** Cover is run-time placement only
   and never writes voxels (it receives light, force and wind and contributes to none; optional shadow casting, off
   by default). The large class stays in the same dressing asset and is placed by its rules in the editor, at edit
   time, each plant stamped as a hand-placed prop is. A turned prop is stamped by sampling its import-time stamp
   into the world's cells (accepted: a cell off at the edges; thin parts need a rule). Rule-placed large plants
   are a generated set with overrides (as structures are), never scene objects; stamping honours each plant's
   own scale (the dressing's scale range), which the plan proves on small scales and thin trunks.
   Its plan opens with what 47b's review found the role traits table still lacks for this row (plan-47b §8, the
   review's note 12): light stop, walkers and collision carried apart from "drawn as a body" in the level-0
   derive, a mip kind for "not drawn near, kept far", and whether a prop's cells close the sky for dressing rules.
6. **47c**: the world map as the far field seen from above; MCP; manual (plan `docs/plan-phase-47c.md`, approved 2026-11-29).
7. **48**: retirement of block layers, heightfield terrain and generated architecture, and the merge to main. **No
   converters or migration helper** (owner, 2026-11-30): a project holding the removed systems opens with each removed
   component reported and its data left untouched, and is broken until it is rebuilt in the voxel workflow in its own
   repo (plan `docs/plan-phase-48.md`, approved 2026-11-30 as written); voxel splines stay on today's writer (their move onto 47p's
   overlay is noted for after the merge: plan-48 §10 q1). The owner's demo project (real art, the stress scene) comes in
   after the merge, built on the merged version.
8. **49 Water**: the liquid derive, surface shader, flow, falls, queries and buoyancy; far-node side channels.
   Widened by the owner 2026-11-30: drop-in fluids by material (lava too; flow known to custom shaders), a run-time
   settle, underwater, ripples and wind-driven waves, optional caustics, every default overridable per fluid (plan
   `docs/plan-phase-49.md`, approved 2026-11-30 with the sea and a water table split). The demo project runs beside it.
8b. **49f Fix pass from the game projects** (owner, 2026-12-02; plan `docs/plan-phase-49f.md`, APPROVED 2026-12-02; done 2026-12-03): the demo's
   and Temporal's engine gaps checked against the merged engine: small fixes, bodies and walk graphs in structure
   grids, world delete and rename, Play start under texture encoding, and the larger items the owner takes in.
8c. **49g Lighting** (after 49f-c; plan `docs/plan-phase-49g.md`, APPROVED 2026-12-04 with the defaults, done 2026-12-05, from 49f.6's diagnosis
   `docs/research/lighting-diagnosis-49f.md`): the light volume's settle and blotches fixed, direct light and
   shadows only at low (G26), a level's `voxelLight` (L1), and the ready flag waiting for the world and its light
   (49g.4b); no bake, no screen-space hybrid.
8d. **49h Second fix pass from the game projects** (after 49g; done 2026-12-06; plan `docs/plan-phase-49h.md`, APPROVED 2026-12-05 from
   Temporal's and Skyforge's new gaps, all defaults; changed by the owner the same day): 49h-a voxel material files
   KTX2 only (never encoded), every voxel program within 16 textures, Static props drawn in Play, the backend's exits
   and the large heightmap import (D1050); 49h-s the slot pool and its streamer (4,095 materials, mean colours while
   streaming); 49h-b GPU failures named, materials reaching every drawer, tools and answers, far-field glow,
   dressing `piece` and `area`; curved construction left for large stamps.
9. **53.0 Measure first** (owner, 2026-12-06; plan `docs/plan-phase-53.md`, APPROVED 2026-12-06 with its
   defaults): the simulation thread's 77 ms traced, the post stack made readable (D661), the report in rounds with
   its spread, a travel run, a Play start and a memory table by entry as the baseline 10–13 measure against.
10. **50 Vegetation rendering** (plan `docs/plan-phase-50.md`, APPROVED 2026-12-06 with its defaults; done 2026-12-07): LODs; impostors only if 47p's bricks do not carry the middle distance (decided
   from pictures of the demo scene).
11. **51 Fog** (plan `docs/plan-phase-51.md`, APPROVED 2026-12-07 with its defaults; done 2026-12-08, froxels cut): lit fog in the fog node, the slab march, the interactive ground fog on the interaction field;
    painted fog seen at distance (the far channel of 49); froxels last.
    **51b** (owner's acceptance-51 answers; plan `docs/plan-phase-51b.md`, approved 2026-12-08 by the reviewer): fog
    lit by every light type, and a structure's own fog (D1200); done 2026-12-08.
12. **52 Draw rings and LODs** (owner, 2026-11-26): the ring radii, LOD stages and smooth fades between model,
    mesh ring and brick for terrain, props and plants; ground cover past the detail ring; tuned on the demo
    scene's real assets. Plan `docs/plan-phase-52.md` APPROVED 2026-12-09 by the reviewer (the owner's delegate):
    models and impostors through the mesh rings, cover's colour past the ring, D1151 (format 6); the detail ring's
    fade into bricks not built; done 2026-12-09, merged.
13. **The rest of 53: post-stack performance**, then the performance pass over the whole voxel world from the
    numbers every phase recorded (it also revisits occlusion culling on WebGPU: D282, D286), starting from the
    measured list in `docs/perf-recommendations.md` and 53.0's baseline; last, so it covers 50–52's features
    (owner, 2026-12-06). Plan re-approved 2026-12-10 by the owner's delegate (the reviewer), with 53.0c (D1305),
    53.0d (the phase run's length) and 53.0e (D1304) first; run to the merge without stops.
14. **54 Networking** (owner, 2026-12-08; plan `docs/plan-phase-54.md`, APPROVED 2026-12-09): a client's side of a game whose
    authority is a server the engine does not know. 54a a connection scripts use, messages delivered into the
    step and recorded, a hidden tab, the clock; 54b networked objects as components an object opts into
    (`netObject`, `netTransform`: interpolation, paths, prediction, bulk spawn); 54c diagnostics and playtests
    against a recorded or mock server. From the TOP Reborn client's requests N1–N14
    (`docs/requests/top-reborn-client-2026-12-08.md`). DONE + merged 2026-12-11.
15. **56 Layers and biomes** (owner, 2026-12-11; plan `docs/plan-phase-56.md`, APPROVED 2026-12-11): one layer stack per world compiled to voxels, biomes on it. Before 55. DONE + merged 2026-12-12 (56a e00aa0ed, 56b 52efb456); 56.7 (stamp layer) moved to noted for after.
16. **Fix batch 3** (owner, 2026-12-12; `docs/briefs/fixes-3.md`): the barrier role for player bounds (W1), servers a
    player types (U4), import fixes and the small asks from TOP Reborn, Temporal, Skyforge and the demo. DONE + merged 2026-12-12 (ed82ff62).
17. **Fix batch 4** (owner, 2026-12-12; `docs/briefs/fixes-4.md`): the sea to the horizon, far water by depth, a pad
    keyboard, the coarse-to-fine collision hand-over. DONE + merged 2026-12-13 (89aef4a1).
18. **57 Swappable character parts** (owner, 2026-12-12; TOP Reborn C1; plan `docs/plan-phase-57.md`, APPROVED 2026-12-13): skinned
    parts from separate files on one rig, swapped by script. DONE + merged 2026-12-13 (8c80e749). Then stop for the owner.
19. **58 Desktop export** (owner, 2026-12-13; plan `docs/plan-phase-58.md`, APPROVED 2026-12-13): a desktop build of a web export in
    Electron, Windows (portable zip) and Linux (tar.gz, also the Steam Deck as a non-Steam game); no macOS (Mac players
    use the browser). From the export dialog and the admin export route (not MCP); old builds pruned. DONE + merged 2026-12-13 (4ecb7781).
20. **Fix batch 5** (owner, 2026-12-13; `docs/briefs/fixes-5.md`): TOP Reborn's pad and keyboard focus bugs
    (U11–U13), the axis glyph text, decals that report what they mark, an export that says it needs WebGPU. DONE + merged 2026-12-13 (f8da12ca).
21. **Fix batch 6** (owner, 2026-12-14; `docs/briefs/fixes-6.md`): TOP Reborn's UI requests U5–U10 and T1 (forms,
    seams, clip and scroll, volumes, drag and drop, atlas images, driver view-model values). DONE + merged + deployed 2026-12-14 (dacf1688).
22. **Fix batch 7** (owner, 2026-12-15; `docs/briefs/fixes-7.md`): kit pieces that move with the camera (W11), camera
    and barriers (W10), job ids (W9), Problems clear (P5), pad button style (I-8), Play decals (D1). DONE + merged + deployed 2026-12-15 (f55c1030); W11, D1b open.
23. **59 Streaming without hitches** (owner, 2026-12-15; plan `docs/plan-phase-59.md`, APPROVED 2026-12-15 with its §7b defaults): TOP's W12–W16. DONE + merged + deployed 2026-12-15 (ac511bc3); D1553 (quality holds give up at 3 s on this host) open.
24. **Fix batches 8a and 8** (owner, 2026-12-16; `docs/briefs/fixes-8.md`, triage `docs/briefs/gap-triage-2026-12-16.md`): TOP's W19 (8a, a01f8ead), W17, S1, W20-A (8, df573f97): DONE + merged + deployed 2026-12-16.
25. **60 Instance sets by tile** (owner, 2026-12-16; `docs/plan-phase-60.md`): TOP's W20-B and set impostors. DONE + merged + deployed 2026-12-16 (8c1526cd).
26. **Fix batch 9** (owner, 2026-12-16; `docs/briefs/fixes-9.md`): building a large world fast: a materials image in the heightmap import, a whole-world column check (`queryVoxels {columns}`); W21 declined. DONE + merged + deployed 2026-12-16 (59c5a865).
27. **Fix batch 10** (owner, 2026-12-17; `docs/briefs/fixes-10.md`): TOP's W22, a far-work pause that holds through a scripted build. DONE + merged + deployed 2026-12-17 (5f94f775).
28. **61 Crowd drawing performance pass** (TOP W18 + W23; `docs/plan-phase-61.md`, approved 2026-12-17): instanced worn parts, held sets' page cost, set arrivals in a fast flight. DONE + merged + deployed 2026-12-17 (51ac6920).
29. **62 Prop hitches in exports** (owner, 2026-12-17; investigation `docs/briefs/perf-hitches-2026-12-17.md`, plan `docs/plan-phase-62.md`, approved 2026-12-17): props into the static shadow map, three's static flag, shadow sources by look, set shadow programs built ahead and kept, D1703, a keyboard-free capture (`--tl-capture=60`). DONE + merged + deployed 2026-12-17 (394ccd70). Next for hitches: fix 5 (fewer set draws, D1700) and the map steps (D1704); on the owner's word.
30. **63 The frame on Steam-CT** (owner, 2026-12-18; plan `docs/plan-phase-63.md`, reviewed): the owner's captures show a CPU-bound page (GPU idle), the 30 Hz cap not holding (frames of 1 and 2 refreshes), ~4–5 ms fixed a scene render, characters' poses 4.5 ms; pacer fix, spans + CPU profile, unseen characters' poses skipped; tests on this host (same hardware). DONE + merged + deployed 2026-12-18 (cd7e094ae).
31. **64 Quit, fewer set draws, static map steps** (owner, 2026-12-18; plan `docs/plan-phase-64.md`, reviewed, approved with changes): U15 quit (`quit` action, `ctx.app.quit()`), fix 5 (D1751/D1700: one render object a material group), D1704 (the static map shifted at a step). DONE 2026-12-19 (`phase-64`): U15 proven under Xvfb, fix 5 −1.77 ms first render (pool 2.88 MB), static shift −0.50 ms (`inStrip: 0`, D1800 open for overlap `aSky` patch).
32. **65 Sprites in a 3D world** (owner; plan `docs/plan-phase-65.md`, split by the owner 2026-12-24, reviewed, built and merged 2026-12-25, all its parts in a row): 65.0 a proof in pictures drawn without the owner's hardware; 65a a working sprite (import, place, animate, light, export); 65b the workflow (editor, animator states and timeline, focus and camera step, a starter). What it costs on a graphics card is to be measured. Its five other items are in the noted list below.
- **Held by the owner 2026-12-12**: G33 curved/tapered construction. **55 Worlds and content on demand: not
  needed (owner 2026-12-13)**: a web export already fetches each region file from its server only when the camera
  first reaches it, so a player downloads what they visit and a published change costs only the changed files; a whole-
  world download and store would be a large download and wasted on every change. TOP has 3 large maps and small
  dungeons loaded one at a time (not 52 large ones); a desktop build carries its worlds. Cursed Night's requests are set aside for now.

**The order sticks through 48 and the merge to main, which is the priority; nothing is inserted before it**
(owner, 2026-11-26). Noted for after the merge (add a line here, do not start it):
- **Music loop points and pixel UI** (was 65.8; owner, 2026-12-24: a small batch when a game needs it; S): start and end on
  an audio asset, gapless, for long tracks too (audio loops whole files, and tracks over 60 s stream through a media
  element); a nearest-scaling option for UI images and styles, 9-slice included, and a whole-number UI scale (the 9-slice
  canvas smooths today). Done when the loop has no gap at the join and UI texels are even at whole scales.
- **Screen transitions** (was 65.9; owner, 2026-12-24, as above; M, changes the renderer): a wipe driven by a greyscale mask
  a project may supply, a mosaic and a dissolve between the old and the new picture, for scene loads, mode switches and
  timelines (today: a plain colour fade). Done when each kind runs over a load with no empty or stale frame.
- **String tables** (was 65.10; owner, 2026-12-24, as above; M): a table per language for dialogue ids and UI text keys, a
  fallback language, a script lookup and a report of missing entries (dialogue lines have ids for it, no table reads
  them). Done when the language switches at run time and missing entries are listed.
- **Coverage-keeping mips** (was 65.11, D1300; owner, 2026-12-24, as above; S): fine cut-outs vanish with distance, leaves
  and far sprites alike. Done when a 45 % mask keeps its coverage down the mip chain.
- **Moving bodies on paths** (was 65.12; owner, 2026-12-24, as above; M, lowest priority): an optional set of moving discs a
  path query avoids; `findPath` stays voxels only, and games can steer round bodies today. Done when two walkers pass
  each other in a corridor wide enough for both.
- TOP's U15 (2026-12-17): a game can quit itself (engine action `quit`, `ctx.app.quit()` after saves, `canQuit` false in Play and browsers); waits for the owner.
- **Render bundles for the GPU-culled draws, pass-aware** (59e.1, plan-59 §9 and Results 59e.0): 94–95 % of the settled demo's main-pass draws are GPU-culled indirect draws and the draws are about three quarters of its 7–12 ms, but three r187 gives the two-pass frame's renders one render context, so a `BundleGroup` would replay the first render's set in the second; needs per-render bundle groups and the instanced occluders' two lists kept apart, checked in pictures. Also seen: the dynamic shadow map walks 1,786 objects and lists 384 to draw 37.
- **Cutting the other long voxel jobs** (59a.3): mip downsamples (224 ms), level ≥ 1 derives (200 ms), `voxel-cover` (up to 756 ms) and seams (81 ms) still run whole on one worker; each needs a job field (octants, sections at a level, quarter footprints, face strips): a protocol step for the reviewer. They delay streaming, not frames.
- **A structure grid's barrier cells and the camera** (fixes-7 C1): a world's ground keeps barrier boxes in bodies the camera looks through; a structure grid's bodies (`SectionBodies.ofStructure`) still hold them with its drawn cells, so a camera pulls in before a barrier stamped in a grid. A second kind of body there, as the world's has, is all it takes.
- **UI forms and pointer, what fixes-6 left** (reviewer's verdict 16, 2026-12-14): key modifiers on an input's `keys` (Shift+Tab); a `blur` event; wheel scrolling of a clipped box (the game sets `scroll` today); drag groups (which targets take which sources; any drop target of the document takes any drag today); an image `rect` with `slice` (a 9-sliced atlas cell).
- **A reusable player app** (owner, 2026-12-13; plan-58 §10): one installed Electron player that opens any plain web export (a folder or a zip), so a desktop build need not carry Electron each time; also AppImage, a Windows `.exe` icon and signing.
- **A crowd-drawing phase** (57.11, owner's default 57 §7b Q5): 150 characters × 5 parts hold 30 Hz at the median at low on the Iris Xe, but the tail misses and the page thread is 11.6 ms: still 1,504 draws and 2,250 bone buffer writes a frame (one a part mesh a pass). Instanced parts (one part drawn across many characters), a shared bone buffer and compute skinning once a frame for all passes (plan-57 §10).
- **`voxel-layer-biome.test.ts` and `voxel-far-fine.test.ts` sit at their 30 s timeout** (57.1, 57.2): about 25 s alone, they time out among 100 files run together; a cached world or a split would keep them off the edge.
- **The interaction field's GPU time on its own, and a scripted mover's body** (fixes-3 D6, D5): `renderer.interaction.pageTime` is the page's time of the field's stage; its GPU time is measured only together with the particles (one hide in the GPU measurement); and a scripted mover (an `interactor` without a body) is followed in fluids by its origin, with no way to name its depth or size.
- **A layered world's media tail and overlay, what 56.9 left** (56.9): Problems naming hand-placed props left floating or buried by a change below them; the lake re-fill and the overlay's plant write run bounded to the dirty box but on the backend's thread, not a worker; a structure grid's stroke in a layered world follows no body; Play's start ring is the Scene view's camera, not the player's spawn (56.12).
- **The large-plant brushes' edges** (fixes-2 S5): Grow keeps off standing plants but not off a hand-placed prop's foot (the rules' growth does), and Grow and Clear act once a click (no dragged stroke); an erase holds a candidate key, so a change of a species' density, seed or place in its list leaves brushed erases as misfits.
- **A Play started from a recording, and the crowd bench** (54.17, fixes-3 N12): a tool records a Play and a playtest takes its actions and pointer as its script and its server side as a `recording` source, but a Play cannot yet start from a recording as its whole input (UI events, debug commands, dialogue inputs step for step: the exact replay the engine runs in Node); the CLI `tools/playtest.mjs` has no `--recording`. A restart keeps the scripts' open connections (no new open). The crowd bench of 100/250/500 drawn networked characters (54.15) was not run either.
- **What 53 left of the demo, the phase run and the draw rings** (53, 2026-12-10; D1305, D1304 fixed): the phase run is about 70 minutes with the cached forest, cover and water worlds (the target 45 not reached; a forest world rebuild costs about 12 minutes when its placement code changes); a script's on-screen check uses the lens's far plane, not the raised one (D1350); the demo's main thread at low is over its 8.33 ms render row with occlusion on (perf row 22: the second render's instanced occluders encoded in both passes).
- **Draw rings' loose ends still open** (52's close review, after 53): a fading model casts no shadow; the pieces' end is measured from the camera, not the streamer's focus; a copy chain clamped to 30 levels whose group culls takes its 30th level as the cull; cut-out leaf masks thin in their mips (D1300); far crowns paler than their models, impostors darker; L5's left hillside a shade softer; `nearReachOf` runs every frame outside a profiler span. (53 took the editor streamer's level, the fade at a world's open, the fade regroups and far cache sizes.)
- **L33's camera sits at the lake's level** (53.0d, D1352 superseded): the waves put the eye above or below the surface by the moment the picture is taken, so L33 flips between the lake and its underside run to run; move the camera off the waving level or fix the wave time for pictures.
- **See-through's program cost** (53.2, D950, perf row 54): every armed program pays a discard and the mask's code (about 1.1 ms at a room camera at low) even where no subject can reach its draw; a second program per material without the mask, built ahead, for those draws.
- **The GPU measure's ballast** (53.2): the ×2 growth can pass the point where frame times stop arriving (256 → 512 units at lroom-above), and then the run reads nothing (`ballast 4096 × null`, also seen in 53.5). An aim from the fit's intercept of about 0 ms leaves `near` a lower bound. A gentler growth that stops at a window without frames, and an aim from at least 20 ms, both measured fine in 53.2 (temporary, not committed).
- **A grids bench on structure objects** (53.4): the 150 m/s flight across the town of grids (47a.5b's 223.9 ms frame, perf row 7) cannot be retaken: `town-grids` deletes a world's grid folders and the bench's `?voxelGrids=` placements are not drawn since structures became scene objects; a bench placing the 131 houses as `voxelStructure` objects by commands on a linked copy (and removing them) would retake it.
- **Edit time's rest** (53.7): a cache of each tile's materials (so a first material change remakes only the tiles that hold it; the 12 s cold read), and a command that rebuilds a world's prop overlays whole from the records (D858's other half: needs a new world op).
- **The fog march's CPU reference shares its steps but not its loop** (51's close review): a parity test needs the CPU TSL helper to run loops with breaks and texture reads, or the march's loop written once for both.
- **A fog volume lit by a lamp inside it shows its box** (51b.2, D1250): its light is read once a pixel at the middle of the ray's fog, so a lamp within the box draws its edges as creases and its far face as a brighter panel; a few lamp reads along the span (as the march's steps) would smooth it.
- **A structure's fog past the density window, and world fog in a box's open air** (51b.3): a structure grid's gas is drawn by the march's window only (the far fog's channel holds the world's gas), so it is not seen past about 32 m at low; and the window gives a grid's whole box to that grid, so world fog is cut under its eaves and in its open parts too (a box, not the building's shape).
- **The fog editor's edges** (51b.5): a world Fill (a fog flood) whose cells reach a structure's box says nothing (only a fog brush stroke does); a fog body's drawn box follows a gizmo drag when the move lands, not while dragging; the structure editor has no Drain and no fog body tool of its own (a body is laid in the world editor and moved into the house).
- **Fog's lamp read against its CPU twin, and stacked fog volumes** (51b's close review): the GPU lamp read (cone, cube face, area rule, shadow) and `fogLampsOf` are two hand-kept copies, the tests check the twin only (one source over `ScalarOps` would prove both); a lamp in a far fog volume is not dimmed by a nearer volume's fog.
- **Fog lit by every light type, and a structure's fog its own** (owner, acceptance 51, 2026-12-08): lamps, point, spot and area lights light fog by default; world fog is not drawn inside a structure grid, which shows only the fog placed in its own grid (as props), so one area has separate indoor and outdoor looks (D1200). Built as **51b** (plan `docs/plan-phase-51b.md`, done 2026-12-08, merged).
- **Large stamps as a world feature** (owner, 2026-11-29): place a coarse geometry (a box, a span, a tower's shape) with a
  voxel material in the world and the backend builds the voxels under it, an easy way to lay towers, bridges, cliffs
  and the like; it is also where the model stamp's size cap is revisited (47p.3: at most 2²⁴ cells of 0.125 m, about a
  32 m cube, so a larger model is not stamped today).
- **Edit-time costs of props and plants** (owner, 2026-11-29: after the merge, kept here so no session loses them):
  D860 (a large species added to a widely used material makes nearly every plant tile again inside the command:
  minutes on the 8 km town; background making must keep the one undo step); every step in a project with plants reads
  every tile list and places every plant for the overlay's diff, and a first growth of a 1 km² forest takes about
  5.2 s of the writer in one step (47p.6); every command in a project holding a stamped object goes through the
  structures' path, its scenes read before and after (D797's cost, 47p.4); a material or dressing change still remakes
  every tile where a changed material lies (47p.8's D857 fix: 12 s for a first change on the town); the overlay is
  written only as a step's difference and nothing rebuilds it whole (D858).
- From 47p.6: a step in a project whose worlds grow plants reads every tile list and places every plant for the overlay's diff (a cache by the files' stamps and placements kept between steps); a first growth of a 1 km² forest stamps 3,195 plants in one step (5.2 s of the writer); every tile is made again on any change of the large table, not only the tiles of the material changed; a structure grid's hand edit and a prop in a grid make no tile again or keep no plant off; a list removed by hand comes back only with its tile's next generation; plants stand upright (a species' `align` unread); two dressings' species at one place in their lists share candidates (as cover's do); `plantsAdd` checks no dressing or species exists.
- From 47p.5: a stamped object's model cut is by the camera's distance across the ground against the world's level-0 ring, while the levels are chosen a chunk at a time round the focus: near the edge both or neither can show for a chunk's width (the rings phase owns the hand-over); a model's first stamp materials can take an id a world's cells hold with no record (D855); code-made test models put specks on kit edges in the cover run (D856); Play's diagnostics answer outgrows its 16 KiB bound once a scene holds a few more models, and its trim drops the voxel world's row first (the bench now asks the runtime section alone); a build's content closure carries a model row's settings field by field (it dropped `voxelStamp`, and drops `occluder`).
- From 47p.4: a project holding a stamped object sends every command through the structures' path (its scenes read before and after, as D797); a save made in Play in the editor is made against composed chunks, its entries' hashes not yet checked against an export's flattened files; a files check, a folder import and other paths that run commands themselves are followed for a model's re-import only (from the feed's `publishAsset` change, after the answer); an export's flattened regions are written into the project's `cache/voxel-flat/` each time.
- From 47p.3: a model's stamp holds at most 2²⁴ cells of 0.125 m (about a 32 m cube): a larger model is not stamped and the import log says so (a sparse or coarser stamp for cliffs and large rocks); `tools/gate.sh check --failed` cannot rerun a boot check that failed at load ("No tests found"); the voxel package's import cycle makes its index's export order matter (`structure-stamp.ts` reads `prop-coverage.ts`'s constant at load); leaf textures in KTX2 or WebP through the stamp's alpha (only PNG tested).
- From 47p.2: a stroke may still write role `prop` into the base world (a command-level refusal would keep prop cells generated only); D854 closed as the expected render (owner, 2026-11-29).
- From 53.7: the overlay write of a town-wide plant change holds the backend's thread for about 40–55 s (every
  placement compared and resampled at once), and an undo after it waits behind the far rebuild under the new trees
  (over 10 min, the far follow-up over 35 min); the material list cache (§3) was not built.
- From 53.6: at high on the cached bench forest the memory table reads rows over their budgets (voxelWalk 64.5 of
  16 MiB inside the forest, walkGraph 26.6 of 16, regionStitch 8.3 of 8); the streamed textures' decoded levels kept
  on the page (about 128 MiB on the town at low, perf row 36) and the far bricks' samples (12.5–55 MiB) not released.
- From 53.0d: `tests/perf/scale-generate.test.ts` leaves a `~/.cache/tl-scale-gen-*` folder a run (1,402 of them,
  370 MB on 2026-12-10): its temp folder is never removed or not under the run's TMPDIR.
- From 53.5: the page's GPU measurement intermittently returns no reading (`ballast 4096 × null`: the ballast never
  makes the frame miss) at the town's and the bench forest's cameras, on either culling path, more often with it
  off.
- From 53's close review: `nearReachOf` (voxel-world-draws.ts) runs every frame, allocating its far list and updating
  every far root's parents' matrices, outside any profiler span (cheap now).
- From 53's close review: `tools/voxel-bench/gpu-pass-tally.ts` times passes with timestamp queries of its own beside the
  profiler's pass list: a bench-only device trace for diagnosis, never a reading a later item builds on.
- A general unification of structure grids, props and splines into one authoring workflow (they already share
  "a definition generates voxels, hand edits are overrides"; storage differs because a turned building keeps its
  own lattice).
- **Lighting revisited as a whole** (owner, 2026-11-27): after it has been used in a real scene and seen in motion.
  Until then the lighting pictures are a baseline, not a defect list: specks (D808's kind, the one fault the owner
  sees in many shots), blotchy indirect light, dark rooms, the cave's slow settle (D852) and the rest wait here.
- From 47b (2026-11-26), not built: the level-0 derive carries light stop, walkers and collision apart from "drawn
  as a body", so a role can differ per column (47p's plan needs it for the `prop` row); the role check also scans
  `tools/voxel-bench`;
  why Play in the editor takes about 95 s to settle on the town (D835); a script that declares more than 32 debug
  commands gets an error, not a log line.
- From 47b.2: the reference generator keeps a page's name when it splits one by size (a rename broke 13 manual
  links); a stroke's material use is checked against the role it writes, liquid and gas alike; `ALL_DERIVED_PARTS`
  named for what it is (what a derive builds), and the flags beside the part bits allocated in one place.
- From 47b.3: a strength for the smooth and flatten brushes; a smooth in three dimensions for overhangs and cave
  walls; a flood wider than one stroke's work bound (about 60 m of reach); flood, smooth and flatten on
  `ctx.voxels`; a nesting bound in the strict JSON parser (D836).
- From 47b.4: the surface fields' two distances as a walk along the ground rather than a cone over one row a
  column; a values-only read of the chunk the derive already holds (about half the fields job's time is reading
  chunks); far fields for more than one node column at a time (the rings phase); sky as a share rather than yes/no.
- From 47b.5: the ground changing while a brush is dragged (joined undo steps or a local preview: today one
  command at the release); a wetness-only paint and a noise mask on the command (each a command field); a brush
  cursor that follows the ground's height; a menu or toolbar entry for the world mode.
- From 47b.6: the brush mode that writes a gas into open cells at a density and erases gas only now exists
  (47b.12: `gas` and `degas`, G7; D838 fixed), and so does a fog body that follows ground edits (47b.13, G8);
  a preview of what a fill would cover before the release;
  a starter voxel material set a kit can carry (voxel ids given when the kit is added).
- From 47b.7: a far side for free-standing fog (D841: a second depth for the hull, or 51's march); a fog colour
  that follows the scene's light or exposure; a density view of a bank's inner cells; the fog's and the eye
  layer's cost measured on a quiet machine.
- From 47b.8: in a dressing, a yaw range that starts past 0, a sink for cover species, priority or exclusion
  between species, "no dressing" on a variant, a clearance radius a prop (each a format field); a dressing that
  names a missing model listed in Problems (D843); an icon of its own for the dressing kind.
- From 47b.9: a cover distance, a shadow and a bend a species (format fields); the cover path handed the scene
  and its row programs made before the first draw (D844: a 949 ms hitch where cover is first drawn); a backend
  stop that lets the far cache's follow-up land (D845); structure stamps in the Scene view, so its cover round a
  house matches a game's (D846); an edit's cell box at the cover stream, so a stroke re-makes fewer columns; cover
  on a structure's own floors.
- From 47b.10: foliage shading that keeps a model's normal on its back faces (D847: starter blades seen from
  behind shade dark and blue); a kit's new contents reaching a project that already holds the kit; whether undoing
  a pack's add removes its files (D848); a dressing editor of its own and an overlay of where a condition holds;
  starter flowers and clumps with more variety.
- 47b.12 the fog brush: built after 47b's phase run: tried by hand after the merge. From it: a soft-rimmed fog
  patch reads in the plain look as steps of pale cubes at its rim (the gas draw's faces between density levels);
  the fog brush's ball fills every open cell it covers, a cave under thin ground too (a footprint over the
  surface would keep it out).
- 47b.13 the fog body: built after 47b's phase run: tried by hand after the merge. From it: a box handle for a fog
  body in the Scene view (resize and move by its faces; today the Inspector's fields and the object's gizmo); a
  fog body turned with its object (rotation is not read); a cell count or state in its Inspector section; whether
  a body should own fog of its gas painted inside its box (today it does: an erase there is written back); the
  water bodies' export test reads the manifest and `content/` only, while scenes ship in `scene.json` and
  `scenes/` (it would not see a record shipped; found when the fog body's twin of it was broken on purpose); the
  Fill panel's one Density slider shared by the fog brush and the fog body; `gate.sh check --failed` calls a failed
  file order-dependent when its own text is unchanged, though the docs it reads were the cause and were fixed.
- 51.2 lit fog: lamps (the clustered lights) do not light fog; low's flat term leaves out the environment map's
  diffuse light; with the volume the hull's ambient, read at its quads' corners, shows faint steps on a bank's soft
  top (the march replaces the hull); a fog volume's soft side edge draws a pale curve on the ground; fog volumes'
  share of `post` not resolved on this host.
- 51.3 the density window: structure grids' gas is not in it (their frames are their own); a window meeting more
  than 255 gases in its life draws the rest as its last slot (counted); its fill in Play not timed.
- 51.4 the slab march: structure grids' gas is no longer drawn (D1200); the gas part's quads are still derived but
  drawn by nothing (dropping them is a derived step); the material table's GPU gas blocks are read by nothing on the
  GPU (the march reads the table's entry on the CPU); the standalone voxel world page draws no fog (no post stack); the
  march's cost in Play not resolved on this host, and headroom outside the bank with `&voxelGas=off` got no GPU frame
  times in 3 runs of 3 (not explained).
- 51.6 far fog: a gas-only edit's far rebuild reads every chunk of its node columns up to level 8 (21,504 for the
  220 × 140 m bench bank, 1.5–1.7 s); the far fog reads no depth (a hill inside a coarse column is fogged through);
  a bank at 2 km draws as a small pale rectangle (D1202); a far bank's blend is by columns, its boxes rectangles.
- From 49h.4 (2026-12-05): E92 (Static props unseen in Play) not reproduced with neutral fixtures; if Skyforge's
  `viewDrawn` count shows it on 49h-a, trace with its case rebuilt as a fixture (its models' LOD levels, `trim-sheet`).
- From 49h.3 (2026-12-05): the light tables (LTC tables, cookie atlas) and the decals' records are still textures
  (the records could be a storage buffer, as the clusters' lists now are); a plain copy fallback of a textured
  material whose base colour is white still draws white (a material mean colour would need its texture read back).
- From 47c (2026-11-30): a whole-world plant summary on the plants route, so the map shows plant density everywhere
  (today only the tiles already read); a structure drawn as its outline at whole-world map zoom (a dot today); the far
  brick pool giving bytes back when the view needs fewer, and the Scene view's far-walk copies (about 70 MB on the town)
  built only while the map is open (D871); the cut-away leaving a gable's overhanging verges standing (D866); a
  structure grid made or moved in the editor reaching a running Play before its next start; a game's edit racing an
  editor change's re-read (D864); the Select rail's mirror across z (MCP has it); a length or landing on a stair
  flight (a record field); old `tl_docs` topic names answering for moved manual pages; `tools/gate-failed.mjs` counting
  the data files a test reads as its change.
- From 48's plan (2026-11-30): voxel splines onto 47p's generated overlay (a format entry: "air here" apart from
  "nothing here", overrides for a hand edit on a road); a 2D level tool, if wanted; room culling from voxel regions and
  portals (the performance pass, with D282, D286); phase 42's lighting stack beyond the retired scene kinds (the
  lighting revisit).
- From 48.5: the 3D starter's card picture taken in Play (a Scene view crop today); an edge to the starter's ground
  (the player can walk off its 64 m square); the perf benches `meadow-run` and `pipe` rebuilt on the voxel starter; a
  voxel world op in a pack added to an existing project, as one undo step with the rest.
- From 48.7: E6's settle under the town's flying camera (owner: a performance note, `perf-recommendations.md` row 49);
  the editor showing a pack add's skipped commands;
  a store for exported clipped decals; E14 framed so the player and flowers show; staging's far cache current before a
  picture run without a 24-minute rebuild (D865).
- From 49a.0: staging's backend at its 6 GB picture cap was killed by memory during a whole far-cache rebuild of the
  town (it finished at 10 GB in 25 min); D865 again after the water bench's undos (the far route rebuilt it); the world
  map screen E12 makes its own water material where the bench's recorded water (id 5) would do.
- From 49a.2: a sea mask column with no ground under it (a void region) composes sea through every row of the far
  build (a 2-region test world took 112 s a build before a sea bed was added); the fine bake had ignored structure
  grids and now keys on grids and sea; a structure moved or regenerated that flips the sea is built by the far
  rebuild but not named on the feed; the editor's page shows a moved sea only once the far route answers after the
  change (the gathered rebuild).
- From 49a.3: every loaded world reads every loaded scene's flow guides (a guide is not kept to its scene's world);
  a structure grid's liquid flows by its slope and falls only (its streams get no guides); a river's bank and a
  water body's bank on one cell: the later write's wetness stands, and the river's next rewrite leaves that cell alone
  and reports it; a bank fades with height only (a wide beach is wet a cell deep).
- From 49a.4: a surface wider than the settle's level search (1,024 cells of a row) can rest a step or two off level
  near a breach; a sea cell the settle wakes at the world's edge pours off it (nothing stands past the edge), as a
  river's open end spills once woken; a restore resumes from the first key, so a save taken while a tick carried
  cells, or a slow liquid's rate phase, can settle a step apart from an unbroken run; the settle's wet banks never
  dry (a drained lake's bank stays wet) and are not saved unless a game saves wetness; a tick's derive requests make
  it pass its 2 ms slice on this host (`overSlice`); a structure grid's liquid does not settle (world grid only).
- From 49a.5: the waves read the engine's gust noise; a scene's own `wind.noise` texture would need its pixels on the
  simulation thread (today it bends foliage only).
- From 49a.6: floating bodies (buoyancy and drag for loose objects) are not built; `ctx.water` reads the world grid's liquid only (a
  structure grid's is not read); a swimmer has no animation state of its own (the animator reads `swimming` only
  through `characterState`); the scene wind's hop from the page to the simulation worker has no Node test (no test
  runs the worker with voxel ports); the fluid events are not saved (an object in a fluid at a load is reported going
  in again).
- From 49b (2026-12-02): a fluid's own switch to turn off or replace its splash, wake and mist (a W1 field: owner stop,
  engine defaults on); per quality level fluid settings (stored in the project: owner stop; by tier only today);
  caustics on shallow ground seen from above (a per-column liquid height on the GPU; cut by §7's order); the sea to the
  horizon past the world's edge (cut); the eye in mesh (`water` kind) water; the page's fluid clock from the
  simulation's step clock (D911); a water mask for the ripple field (a walker beside the water ripples it); a Play
  picture at a fall for the mist; a whole-view flow overlay (arrows show round the pointer); the `flowArrows` worker
  message's unit test; far water in fine nodes and the mesh fallback; a river's far water under the 1 m near ring
  (D922: build those nodes' channel or draw water in the ring); the Scene view idling with water in view (D918); liquid
  tops cut on the main thread (D921); runs with no GPU reading (D923); ponds seen from above (D927, a look question).
- From 49f-a (2026-12-02): a running Play swaps in a voxel map's texture arrays when they land (it draws mean colours
  until the next Play; perf row 51) and counts settle later with more, smaller swaps (perf row 52); previews held for
  an array never made stay in memory for the process's life; the play-start bench records `textureStandIns`; the
  in-thread stand-in encode logs "Encoding slice N" lines; X1's scan of every region file when an id is left out is
  unmeasured (49f-b's large imported worlds); the roof-lift "inside" rule (whole cells) rechecked with 49f.9's soft
  terrain; region stitching given the walk graph's stranded-section rule (D928, maybe with 49f.15); a deleted world's
  files freed only by a later backend's delete or rename; trigger transitions waiting for `ready` (a stored trigger
  field: owner); the light volume re-staled by a level flip under a moving camera (49g; E6's settle race, D835);
  `walk.test.ts` and `fbx.test.ts` may leave the slow list; `fluid-physics.test.ts`'s ambience reset hides a falls loop
  0.5 m off; `tl_play_start`'s `startProgress` on a timeout has no test; an item touching a slow-list file runs that
  file before its check (49f-a's phase run found two such reds).
- From 49f-b (2026-12-02): cells still seen at material edges (D942: the surface shader blends materials a cell at a
  time), on the river's sloped bank band (D944), down a fall (D936: a liquid top is one height a quad), on beaches
  gentler than the bank's 3-cell reach (D935: the derive pad), as the near/far tint step (D937) and the far bands' last
  trace (a far rebake to the smooth surface), and as the rock texture's 2 m tiles (D946); a per-material softness (a
  stored field: owner); an editor button for `rewriteSplines`; an import's row window bounded in rows, not bytes, and its
  tile rows run on the backend's thread; why L41 once did not settle; D945's dotted specks on L37; a role bit in the far
  look words so the far soft normal asks the role traits table; the sea's far build still about 50 s on a small world
  (perf row 53); the port's re-sweep skips a collider's stricter slope limit.
- From 49f-c (2026-12-03): see-through on cells costs up to ~4 ms more on one camera at low (D950, perf row 54);
  floor seams (a third row and finder); a kit material's emissive map on pieces; D947 (the Scene view does not redraw
  kit pieces when the named material's maps change); E22's framing moved by the yard's earlier screens; a very large
  hall's cut can use the whole read budget; `cellsTruncated` missing from the bench's page stamp; the picture benches'
  refused re-publishes in E6's Problems (bench noise).
- From 49g (2026-12-05, its close review): a sun or sky jump scales every slot's light, lamps' bounce too, so a
  lamp-lit room at a noon → night switch goes dark and comes back over its settle (the coarse cap does the same to lamp
  light read from coarse levels at night); a slot taken anew keeps its last owner's sun records until its first update
  (a phantom patch for an update, unmeasured); "settled round a moving eye" also passes an edit's or a lamp's stale
  bricks in the window's edge rows; constants sized to the bench (`VOLUME_SUN_REACH_BRICKS` 2, `SCENE_READY_NEAR_M`
  16) worth a register line; D1000 (the stand-in at `indoorShare` 0.2 draws an unlit room at the street's shade) and
  D1001 (the cave's ring at low where the cover turns) are owner questions.
- From the 49h-a close: the profiler's memory report leaves out the voxel material arrays (the page's texture count misses them); done in 49h.2a (the pool's arrays are the report's `voxelMaterials` row).
- From 49h.2a: (the slots at the largest file's edge: done in 49h.2a, the town 33.6 MB of arrays.) The backend's
  Problems log keeps one line a kind and play, so a second refused voxel texture is not named there (the first is,
  and diagnostics count them all). The means come about 120 pairs a second (one RGBA worker; 16 in flight barely
  helped): a 4,095-material world knows every mean after about 34 s, the near ones first. The coverage bench's hole
  count reads a flat world's ground as the lowest (807 of 809 frames on `bench-sets-4095`): not a measure there. The editor's views and the voxel world page read
  whole files for the means (no head-part route there). The Scene view's screens do not wait for the pool's near
  textures (Play's pictures do).
- From the 49h-s close review: one GPU format a map, the first file's (on ASTC or ETC2 devices a project mixing UASTC
  and ETC1S loses one, by load order); the slot count assumes a byte a texel (a device on the RGBA fallback holds 4×
  its memory row) and a grow by copy holds both arrays at once; the frame's upload writes at least one level (16 MiB
  of a 4096² BC7 level 0 at high in one frame); per-frame work in the pool (`writes.shift()` and `filter` on long
  queues, the residency ranked three times with a sort, `stats` built each frame); the means' reads have no stall
  timeout (a slot's load has: 30 s).
- From 49h.1: layered graph materials' slot lists still join arrays in the backend, under the 256 MiB join cap
  (voxel sets no longer do).
- From 49h.1r: a build ships a voxel texture twice in its catalog (the texture asset itself, whole, as every material
  texture ships, and its `vmap-` row's mip parts, at the same digest), so an export holds the file and its parts; the
  no view has a quick first draw from the smallest levels (the Scene view's was removed at the 49h-a close: the map
  route answers whole files, so it read every file whole first; a head-part route would bring it back).
- From the 49h-a close: a test of the texture-unit guard's fallback ending with three's own `RenderObjects` and the
  voxel surface's see-through toggled (proven against a fake renderer only); the liquid with a normal map in the
  worst-scene texture-unit bound; a list's older array generation made before a backend restart stays in the import
  cache (generations are known per run).
- From the 49h-a close (L33): the waterline camera's eye stands on the still surface, so the waves pick its side each run;
  an eye a few centimetres over (or under) it would make the picture the same from phase to phase. Each `light-shots` run's
  refused `publishBehavior` of the flight camera stays a Problems row on staging (one a run).
- From 49h.11: an 8 km heightmap import (1 m, 600 m of relief) takes about 20 min in one request (the write); the
  far cache's whole build after an import was not measured at that size.
- From 49h.5: a bench way to start many effects mid-play (a debug command or control action that emits a signal), so
  E103's cue (19 effects started at once after a settle) can be measured as the game hit it (the bench starts them at
  load); a watchdog for a page whose own thread never returns from a task (an out-of-page reader: a worker the frame
  posts its phase to, read by the backend's headless browser); the cover's ring path (pages) still only lengthens
  when its atlas packs down.
- From 49h.6: a Scene view keeps drawing a kit's pieces with the look they were built with when the kit's material's glow
  or textures change (a colour change draws at once, through the table); a stamp's partial cover (a cut-out's mean alpha)
  still reads the model file's own image, which a model imported with its images extracted holds as a one-texel stand-in
  (its cards stamp opaque).
- From 49h.7: E93's level-node case: a Node world run with no page draws structure grids (and the world) at level 0
  only, so no test reaches a paint while a grid's level nodes build (Skyforge's report); a plain `play_not_found` for
  plays that ended normally and `play_ended` only for a restart (one code for both would be clearer, a breaking answer
  change); the stamp materials a large species' model gets still made as follow-up commands (Skyforge asked for one
  revision; `stepRevision`/`nextExpectedRevision` answer it).
- From 49h.8: a coarse far brick's glow in the glow's own hue (a second byte or a glow colour a brick) and kept off
  the faces beside it, if the owner finds the 2 m spread or the surface's hue wrong at a distance.
- From 49h.9: a Problems line for a dressing species whose piece its model's re-import dropped (it grows nothing, said
  nowhere); the near cover made again only round a changed area box (today any dressing change remakes every near
  column); a box drawn and dragged in the Scene view (the card types corners); a painted mask channel (H3's later
  step); the dressings descriptor's and render spec's stale "large: placed by no engine code yet".
- From 49h.10: a stamped object's own cells exactly (today the cells in its model's bounds pass, another object's
  cells inside them too), and bounds for a piece of a model file (it keeps colliding as cells).
- From the 49h-b close: every world is given every stamped object's pass box, so two voxel worlds that overlap in
  space would let one world's deck pass the other's cells (a box given only to the world its scene names);
  `.live-plays.json` is written synchronously through one fixed `.tmp` name, which two backends sharing a data folder
  would race (a unique temporary name); game-page's `pageEffectsOption` hands the effects both the start's rows and
  the catalog's lookup, which already holds those rows (one lookup, as `pageAssetBytes` reads); E106's catalog-only
  effect texture is not built by any project effect in a v5 build (every effect is a project-wide root, so its
  textures are start rows, L54's `fireSheetBuild`): a picture of that path needs a case that reaches it, else the
  lookup's unit test stands for it.
- From 48.6: the editor's instance brush onto a voxel world's ground (it lands only on objects with a collider);
  the decal-clip mesh encode and decode in project-model, used only by their test (or used again if a decal store
  comes back);
  the perf classes built on the retired systems (village, level, meadow, look) rebuilt on voxels; type doc comments
  still naming block layers or terrain (`ScatterRule`'s conditions, lightmap chunk entries); the editor's
  "Height-blended layers (painted terrain)" label; `body-suspension.ts`'s comment naming `SimWorldStream`.
- From 47p.0: the Scene view's keep-clear change test still joins every box and id into one string a sync
  (`scene-voxels.ts` `syncClear`; the cover stream diffs by id now).
- From 47p.7: a change of what the worlds grow remakes every plant tile before the command answers (D857: minutes on
  the 8 km town); large plants cast no key-light shadow; Play reads a world's plants once (no feed); a step that
  changes plants but no overlay cell names no tile on the feed; the bench's woods sit outside the cover run.
- From 47p.8: the Stamp section's preview of a model's whole and partial cells (cut); a material list a tile kept
  beside the plant lists (a new stored file: the backend reads every region's palettes once a backend, 12 s on the
  town); the transform gizmo for a plant (its foot is dragged over the ground today); a starter-ground button for
  the Woodland; a rock-heavy dressing (the kit's rock is rare in the Woodland); the kit rock's texture is blocky
  close up (512² over many small UV islands); plants cast no shadow (47p.7).
- From 53.0 (2026-12-06): the mist's and the ambient sound's fall sweeps still read every cell of a box row a step,
  liquid or not (9.4 k cells a step for the mist; 16.6 k more for sound where a liquid names one): a chunk with no
  liquid skipped whole (a per-chunk liquid flag the streamer keeps) would make them free away from water (53.4's
  streaming item); the profiler keeps 128 spans a frame and drops the outer spans first, so a busy frame's span list
  under-reads (`spans.sim` read against the category rows, which count every span).
- From 53.0 part B (2026-12-06): the post category leaves the motion target's write out (it is in every scene draw;
  53.1's share for it needs a scene pass without it, every scene program built again each way); one headroom round
  in four gave no GPU reading (D923 again); three rounds do not fit one 540 s call, so a later run either goes
  detached like the phase run or merges one-round runs as 53.0 did.
- From 53.0 part C (2026-12-06): the simulation thread at high is 95–102 ms a frame again, all in the streamer
  (`voxel streaming` 46–58 ms, the workers saturated over 4,392 far nodes), medium 21–65 ms (53.4's); at 150 m/s
  low misses 58–60 frames a minute against 13.7 at 47a.13, full detail 6.3–7.0 s against 4.9 (53.4's); far GPU at
  high 377.9 of its 384 MiB on the town (53.6's); the bench's `play-start --quality` only labels its result (the
  page draws the project's quality, which `headroom` sets and leaves), and medium and high headroom need 7 G and
  9 G scopes; post at high reads nothing past its resolution (53.1's).
- From 50.0 (2026-12-06): stored copies (plants, stamped models) have no GPU pass hide, so their cost sits in the
  frame's remainder, not in `near`; painting a large species' ground costs about 19 s a stroke of 341 chunks (the bench
  forest's km²: 30 strokes, 9.6 min to place, 8.9 min to undo); light-shots' after-measurement picture check flags a
  camera whose trees sway (0.93 % at `forest-inside`).
- From 50.1 (2026-12-06): a species cannot stop its stamped cells colliding (H4 `stampNoCollide` reaches placed
  objects only; a format entry, decision-50.1 q4); the copy rows' read-back keeps the last counts once no copy is drawn
  (a camera with no plants reports the previous one's); the phase run's forest pictures take about 25 of the picture
  command's 30 minutes a run; the impostor bake ran on the low ring camera's first frames and its GPU reading failed.
- From 50.2 (2026-12-07): no picture shows a species' near shadows or blob discs (proven by row counts only: the bench
  woods and forest set none); a species with `castShadow` and no `shadowDistance` casts into the cached static map,
  which is drawn again as plants come and go at the detail reach (the card always writes a distance).
- From 50.4 (2026-12-07): an impostor's first bake step builds its programs on a drawn frame (6–13 ms in the editor,
  over the 2 ms slice; the program warmer could build them ahead); an atlas is not baked again when its materials
  change (the page's life); the impostor lacks the foliage's subsurface glow and reads paler and softer than the model
  at its hand-over (E30); the bench forest with a species' `impostorSize` at 100 m (low and medium) was not taken.
- From 50.5 (2026-12-07): crowns are lost from the far levels by the mip rule (D1151); V2 (the far hold for cover
  cells, a far-cache step) waits for the owner, else 52's models past the ring; stamps made before the opaque-texel
  colour keep their colours until re-stamped.
- From 50.6 (2026-12-07): on 53.0's travel line cover is never drawn in flight (the camera is high; level 0 only after
  the stop), so no run measures cover's first draw in motion; the table takes a species again at each growth of its
  atlas (18–22 takes for five species over a settle; reserving from the sets held would hold more pool places); the
  precompile that builds cover's rows holds the present while it runs (not measured: the travel recorder counts the
  page's frames, not presents); the 3D starter's meadow and every foliage material now shade back faces as fronts.
- From 50.7 (2026-12-07): placed models' levels (the render graph's LODs) and the CPU instance sets still build the
  wind term on a level past the reach; a view zoomed out (camera zoom under 1) draws a still level nearer than the
  reach; whether an impostor's bake catches the model mid-sway was not read.
- From 53.1 (2026-12-10): the fog march with the eye inside a bank is 2.4–2.7 ms at low (kept; a cheaper march at
  low would be a tier value with L24 as its picture); fog volumes were not read at low (neither the town nor the demo
  holds a fog box); E10 taken alone does not settle: its page opens before the screen makes the mist, and the world
  mode then shows "No gas voxel material" (whether the editor misses a material made while it is open was not
  traced); taken after E8 it settles.
- From fix batch 2 (S1, 2026-12-11): a dressing's `large` species on a structure's floors (trees in a courtyard,
  bushes in a ruin). Cover grows there; large plants are stored by 256 m world tile and stamped into the world grid,
  so a structure's would need a plant list per structure grid in its own frame (a format of its own, stamped into
  the grid and made again when the structure is regenerated): a format change, not a fix.

Research inputs for 47–51: `docs/research/` (derived fields and shared tools, water, fog, vegetation, the
duplication audit). Independent of the order, for an idle session: the liquid shader on today's river spline,
lit fog volumes in the fog node, impostor atlases as asset data.

Also future:
- **Engine-hosted multiplayer** (owner, 2026-12-08; taken up 2026-12-26; each line in `docs/plan-phase-54.md` §10):
  local co-op is in work (several players on one simulation are built, `manual/features/players.md`; next each
  player's own part of the screen, joined while they are together), and so is online co-op: replication (authority as
  an add-only field on `netObject`, the engine syncing state itself), interest, a headless server export (the
  simulation in Node), hosted games that clients list and join, more transports, reconciliation, a server's defences.
- **Bodies that interact** (owner, 2026-12-01 and 2026-12-26): crates, barrels and balls that fall, stack and are pushed,
  people and animals that give way, stagger and go back when they are bumped into, and the two together (they shove
  crates and go round them, barrels bowl them over) are in the engine (the `physicsBody` and `characterBody`
  components, `manual/features/physics.md`), paid for only near a player or a view. Left of the physics pass:
  buoyancy and drag in fluids, joints, ragdolls, people who weigh on what they stand on.
- **The owner's own dogfood pass**: building a small game from the docs alone (deferred from 31.8).
- The one walk graph for blocks and terrain (owner, 2026-10-22) is the voxel world's hierarchical walk graph
  (46e); the lighting phase after 41 became phases 42 and 43.
- From fix batch 1 (F9, Temporal G40): a fog or water body owning the gas or liquid in its box (its rewrite
  replaces any gas there, its removal clears it); the voxel panel's paint with an `only` material list.
- From fix batch 1 (F10, Temporal G43): a Problems row for a stamp id inside a range a project marks reserved (the
  engine has no reserved ranges; stamps now count down from 4095).
- From fix batch 1 (F13, Temporal G51): far water drawn as a slope (the far liquid channel's rectangles are flat, so a
  river past the detail ring still steps at 2 m columns); `waterDepth` bands and lily depths reading the drawn slope
  rather than the cells' fill steps.
- From 56.14: a far build that takes unchanged region columns still starts a world's fine bake (0.5 m, 1 m) from
  nothing (its baked columns could be taken by key too); the editor's buttons to pause or cancel a whole far build
  (the route has them; the Inspector shows them for the fine bake only).
- From 56.10: each plant run reads the project's whole plant set (every tile's list) to diff the overlay, so a
  world-wide change's runs each read it once; a per-tile read would bound it to the run's tiles.
- From 56.7 (moved, 56 ran long): the stamp layer: stamped shapes kept as placement records (shape, cell, quarter
  turn, mirror, add or dig) folded as `editVoxels`' `stamp` kind writes them, so a placed stamp can be moved, turned
  or deleted later; a stamp into a sculpt layer works today, frozen where it landed.
- From 56.20's fix (ring 4 s, ground 37 s on 1 km): measure the rule change on 10 km; the far follow's rebuild is one
  thread at ~60 ms a chunk column (a 1 km world-wide change: ~3.5 min of far after the ground), so spread its brick
  rebake over the far threads; the batch write (decode, tail, staged write) is the main thread's ~0.1 s a batch, the
  next limit past ~100 columns a second; the open compile after the far build landing fix is unmeasured.
- From W1 (fix batch 3): water and fog under a barrier: a cell holds one value, so the level fill, the sea and fog do
  not enter a barrier cell today; bounds standing in water need a second field (or a flag) a cell, a format step.
- From 62.5: a textured material's shadow program is keyed per material instance (three's shadow nodes reference
  the material's `map` by node), so the TOP-shaped town builds about 930 shadow programs where about 12 looks would
  do, again on every revisit (its resource re-makes the materials); sharing a look's material instance across assets
  and sets, or keeping it past let-go, would cut both the warm's 1.3–3.4 s and the sets' wait. A load's burst of sets
  waits for every one of its groups (9.5 s mean in the town): per-set release within a frame's batch. Still built
  after ready: kit piece (cell tint) 6 shadow and 4 colour, crowd parts 4, voxel colour 1–3.

- From 63.3: characters in the view's frustum but past their model's cull size or the drawing's end are posed (the
  seen test does not ask the levels of detail, picked later in the frame from the pose's own matrices); on the
  town walk 54 of 70 are posed a frame, the crowd lying up to 300 m ahead along the route (how many of them draw
  nothing was not counted). Asking the character's level from its entity's place in the test would skip those.

Phase 13 (material node graph) moved to phase 18, after the renderer phase,
because the graph compiles to TSL (owner decision, 2026-09-24).

## How every phase is worked

`AGENTS.md` holds the work rules: tiered gates, commits, the phase review, docs, sizes. A phase is done when its
"done when" holds, its STATUS row says done and `docs/manual` describes what a user can now do.
