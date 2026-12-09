# Plan — phase 52: draw rings and LODs

**Status: PROPOSED 2026-12-05, waiting for the owner.** Written from a read-only survey of main 7f4c8625 (49g
merged). Nothing here is built. Roadmap item 11 (owner, 2026-11-26), numbered 52 here: "the ring radii, LOD stages
and smooth fades between model, mesh ring and brick for terrain, props and plants; ground cover past the detail
ring; tuned on the demo scene's real assets."

## 1. Where this comes from

The survey, with file:line evidence, the open rows and the measurements it asks for:
`~/.cache/thirdlight-plans-50-53/survey-52-rings.md`. **Read it before building anything.** Sources it read: the
design page §3 and §6, the owner register (2026-11-11 travel, 11-12 the bake level, 11-26 rings, "mesh rings not
retired yet", "detail-piece LODs deferred"), the streaming and bake briefs, plan 46d, the performance list, the audit
and the picture list.

## 2. What the survey found

### 2a. Every distance today

Read from constants in code; low and high are arithmetic on them, not measurements.

| Distance | Low | Medium | High | Defined at |
|---|---|---|---|---|
| Load / unload radius | 192 / 224 m | 192 / 224 m | 271.5 / 316.8 m | `voxel/src/stream-ring.ts:39`, `:124` |
| Collision radius | 33.9 m | 48 m | 67.9 m | `stream-ring.ts:47`, `:112` |
| Level 0 (the detail ring; kit pieces; cover's host) | 45.3 m | 64 m | 90.5 m | `stream-ring.ts:84`, `world-streamer.ts:64` |
| Level 1 mesh edge (level 2 runs to the load ring) | 128 m | 128 m | 181 m | same |
| Level hysteresis | 8 m | 8 m | 8 m | `stream-ring.ts:84` (unscaled) |
| Stamped model and plant cut | level 0 | level 0 | level 0 | `three-adapter/src/stamped-draw-cut.ts:37-51` |
| Ground cover reach | 40 m, thinning from 24 m | same | same | `project-model/src/scatter.ts:156`, `cover-placement.ts:50` |
| Far brick error | 8 px | 4 px | 3 px | `voxel/src/far-field.ts:78` |
| Baked 0.5 m bricks held to | 156 m | 156 m | 156 m | `far-fine.ts:73` |
| Read ring, world baked to 0.5 m | 125 m | 144 m | 170.5 m | `stream-lod.ts:151` |

### 2b. Gaps (verified in code unless marked)

- **Radii outside the one resolver.** The far error, the baked hold, cover's reach, the fade share and the
  hysteresis are separate constants in three packages. Cover's 40 m sits inside low's 45.3 m only by coincidence.
- **No fade between representations.** Model to cells, level 0 to 1 to 2, mesh ring to brick and the kit pieces' end
  are all whole swaps. What exists to build on: the shared `dither-fade.ts`, the copy rows' 0.25 s cross-fade, and
  the fine bricks' fade from texture to palette.
- **The cut and the level choice disagree** (inferred from code, not seen in a picture). Level 0 is chosen for each
  32 m level-1 node by its box's distance to several foci (`lod-select.ts:202`); the cut is a circle round the
  camera. In a band up to about 45 m past the ring a prop can be drawn by neither; above 40 m/s, where level 0 is
  held back, by both. The design page says "a chunk's width".
- Kit pieces are level 0 only (`derived-mesh.ts:183`); cover is made only for columns drawn at level 0
  (`cover-stream.ts:15`).
- The far selection uses a nominal view (720 rows, 60°); no host passes the real one.
- The GPU measure splits only `near` and `far`, not by ring, so nothing here can be costed yet.
- No picture of the set stands at the cut distance.
- Reported only (open rows the phase reads again at its opening): D830, D937, D945, D844, D871, D922, D462, D468,
  D585, D594, D601, D613, D620, D628, D629, D631, D632, D634.

### 2c. Owner notes 2026-12-07 (after phase 50; the plan's re-read against main builds them into §3–§6)

Phase 50 (merged e880c2e5) showed how a forest reads past the detail ring: the bench forest's trees are blocky cells
just past the ring, specks from about 100 m and gone past about 150 m (L57–L61; plan-50 §9 "50.1", D1151). The owner,
after reading it:

- **Impostors are a dedicated part of 52** ("impostors are absolutely necessary to bridge that gap"). Each tier gets
  three plant rings, chosen with the others in 52.1's one authority: **model** (near), an **impostor band**, then the
  **far voxels**. Inside the impostor band the stamped prop cells under a drawn impostor are not drawn (else both
  draw, as 50.1's `?plantsFar=` comparison showed), the same rule 52.2/52.3 make for model to cells.
- **The band's far end follows the plant's size**, not one fixed distance: a large tree keeps its cells to coarser
  levels and can hand over to the voxels sooner; a small tree or bush needs impostors farther out. (This touches q4's
  default "no distance of an asset's own": a band from the model's size is a derived value, not a stored field; say
  which at the re-read.)
- **Tree size matters to every far reading.** The Basic Kit tree is small (3.7 × 5.1 m at scale 1, the species 0.8–1.25):
  a worst case. 52's pictures and tuning use a realistic tree too (15–25 m, made by code in tools/voxel-bench beside the
  Basic Kit one, or the demo's forest when it exists), and report both.
- **The far keep rule for stamped props** (D1151): a coarse cell keeps a prop only where 4 of its 8 cells are prop
  cells at half cover or more, drawn whole, each level from the eroded level below (`voxel/src/voxel-mips.ts:759`),
  which loses thin crowns: the Basic Kit tree 185 → 12 → 1 → 0 cells at 1, 2, 4 m. Proposed fix, untested: decide each
  coarse cell from the level-0 coverage under it (not the level below) and draw it at that density, not whole. A
  far-cache format step: **an owner question at the re-read** (with a before/after of both tree sizes at 100 m, 300 m,
  1 km), not built without the owner's word. It sets how early voxels can take over and so how long (and how costly in
  memory) the impostor band is.
- **What 50 left to build on**: impostors are an opt-in species field (`impostorSize`), baked over frames by the
  arbiter's `impostorBake` slice within the per-tier `impostors` memory entry (48 / 80 / 120 MiB, released when
  unused); plants are drawn as models or impostors only out to the detail reach today (the cut at level 0); the bench
  forest (`tools/voxel-bench/bench-forest.ts`, `--impostor-size`, light-shots `--ways`) and the comparison switch
  `?plantsFar=models|impostors` (to the mesh rings' end, a bench switch only); a `plants` GPU category.

## 3. Format entries

**None required.** Every radius stays resolved from the world's levels and the quality level, as today. Optional
add-only fields, built only on the owner's word (§6 q4): a fade band or a cover reach on `voxelWorld.levels`, a cover
scale on a quality level, a draw reach on a model or a species.

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs.

| Item | Builds | Proven by |
|---|---|---|
| 52.0 | **Opening.** three.js check (assess only); `df`; the slow list once; the GPU measure split by ring (level 0, level 1–2 meshes, fine bricks, coarse bricks, stamped models and plants, cover) on the profiler's existing pass list; four or five **hand-over cameras** added to the picture set (at the cut, at the level 1 edge, at the mesh rings' end, a cover edge), and the same on a copy of the demo scene (§5); the size of the both-or-neither band counted on a stand of stamped props; D945 traced (a ring seam or not). | the per-ring shares and the band's size in §9; the new pictures opened |
| 52.0b | **Low on the floor GPU, and the demo's 3 fps** (owner, 2026-12-09; quick). The device rule (project-model `quality-device.ts`) starts Intel integrated GPUs at **low**, as the floor GPU's tier is (it chose medium; Apple and AMD APUs keep medium); the manual's device list follows. Then the demo scene (`thirdlight-demo`, read only) measured once at low and at the level the device picks, at the cap: the frame, the GPU categories and the page's threads, and the cause of its ~3 fps named (a D-row) before 52.0's ring split is read against it. | unit: the rule's table gives low for an Intel integrated adapter and keeps the others; the demo's numbers and the named cause in §9 |
| 52.1 | **One authority for every distance.** `resolveVoxelWorld` answers a resolved `draw` block (every row of §2a's table); the cut, the plants, cover's reach, the fine fade and the hysteresis read it and their own constants go. | unit: one resolver call gives every radius a tier; the redefinition check finds no second copy; cover's reach follows the detail ring at each tier |
| 52.2 | **The cut follows the level choice.** A stamped model or plant is cut by the batch's own `levelZero` mask (`chunk-batch.ts:158`), not by the camera's distance, so exactly one of model or cells draws. | unit at a real batch: exactly one of the two for each object across node edges, with a second focus and with detail held back at speed (counts) |
| 52.3 | **Model to cells, faded.** The model kept one band past the level-0 edge and dithered out over its opaque cells (the shared dither fade); the band's width from 52.1. | unit: the band's rows carry a fade term and none outside it; a picture pair at the cut; **motion unverified** |
| 52.4 | **Detail ring to bricks, faded.** On worlds baked to 0.5 m or 1 m: the near cover's edge overlap widened to a band and the near surface dithered out over the bricks under it. | unit at the near cover's edge (the band's width, the far march only inside it: counts); pictures at the ring's edge; the band's GPU cost recorded |
| 52.5 | **Kit pieces' end.** Pieces thinned by rank and dithered out over the last band through the instance table; no piece LODs (deferred by the owner, 2026-11-11). | unit: pieces drawn by rank against distance (counts); picture of a street's far end |
| 52.6 | **Ground cover past the detail ring** (q3). Cover's reach from the resolver; a sparse outer share where voxels are resident; the far colour of a covered material tinted toward its cover's mean colour so a meadow does not change colour at the ring. | unit: points by distance band (counts), the tint equal to the cover's mean; pictures of a meadow across the ring; clumps, triangles and page time at 40, 64 and 96 m recorded |
| 52.7 | **The far selection's real view.** Hosts pass their pixels per radian to the far selection, or the design page states the error is nominal. | unit: a 1440-row view picks finer bricks than a 720-row one at one distance |
| 52.8 | **Tuning on real assets.** With the per-ring shares of 52.0: the bands and reaches set at low within its frame, on the bench forest of phase 50 and on the demo when it holds real art; recorded for medium and high as pass shares, "unverified on target hardware". | the recorded shares before and after; the hand-over pictures read against 52.0's |
| 52 close | Review by a fresh agent, fixes, the phase run, the read, the acceptance page; merged on the owner's word. | as every close |

Not in 52 (q2): fades between the mesh rings (levels 1 and 2). A true cross-dissolve there doubles the band's
triangles (20–30 h); the mesh rings keep whole swaps and are used only by worlds baked to 2 m.

## 5. How this phase is run

As 49g and 49h (`docs/briefs/voxel-agent-brief.md`, a "52" section). Foundations named first (design page §6): the
level resolver (`resolveVoxelWorld`, `worldLevelRings`), the culled table and instance rows, the shared dither fade,
the near cover (`FarCover`), the profiler's pass list and the budget table. No new window, budget or instance path.
**Stills cannot settle pops or stipple under the temporal upscale**: each fade is proven by counts and a picture
pair, and stays "motion unverified" until the owner flies it by hand; the acceptance page says so for each.

**The demo scene is the look's test scene** (owner, 2026-12-09), beside the bench town and forest. The demo project
(`~/projects/thirdlight-demo`) is a game repo: never opened, edited or built in place. 52.0 makes one copy of it on
disk (`~/.cache/thirdlight-phase52/demo-copy/`, without its `art/` sources, `backups/` and `benchmarks/`; `df` first,
the copy's size recorded) and opens only the copy (staging or a fresh backend), refreshed only if the demo's repo
changes. On the copy 52.0 places the same hand-over cameras as on the town (at the cut, the level-1 edge, the mesh
rings' end, a cover edge, a stand of its real trees), at low, two angles each, plus a still over the demo's own
start view: these are bench takes in the work folder (not the fixed picture list), opened and read as every look
picture. Every look item (52.3–52.6) retakes them beside its town pictures, 52.8 tunes on them, and the close takes
them once more for the acceptance page. The demo's frame at low is measured at 52.0b and at the close against it.

**Estimate** (agent time, unmeasured): 65–100 h. 52.0 8–12, 52.1 4–6, 52.2 6–10, 52.3 10–16, 52.4 16–24, 52.5 6–10,
52.6 12–18, 52.7 2–3, 52.8 10–16, close 6–8. It is the largest of the four; 52.4 is the natural place to split it in
two if wanted.

## 6. Questions for the owner (each with the default that stands if unanswered)

1. **The fade's look.** Default: **dither**, not alpha blending (no sorting, no second pass; the temporal upscale
   softens the stipple at 0.667 render scale, to be seen in motion).
2. **Fades between the mesh rings.** Default: **no**. Fades are built for model to cells and for the detail ring to
   bricks; the mesh rings keep whole swaps, and the demo is tuned on a 0.5 m bake.
3. **Ground cover past the ring.** Default: sparse plants where voxels are resident, plus the far colour's tint; no
   far cover geometry.
4. **Distances of its own for an asset.** Default: **none** this phase: one resolved reach a world and tier.
5. **Low's spare frame time.** Default: the 45 m detail ring stays; the time goes to the fade bands and cover's
   outer share.

## 7. Decision log

- 2026-12-05: plan proposed from the survey; no owner decision yet.
- 2026-12-07 (owner, after phase 50): impostors are a dedicated part of 52 (model → impostor band → far voxels a tier, cells under an impostor not drawn, the band by the plant's size); realistic tree sizes beside the Basic Kit tree; the far keep rule for props (D1151) put to the owner at the re-read. §2c. The plan is still not approved.

- 2026-12-09 (owner): a quick item 52.0b added after the opening: Intel integrated GPUs start at low (the device rule put the floor GPU at medium), and the demo scene's ~3 fps measured and its cause named.

- 2026-12-09 (owner): the demo scene is the look's test scene beside the bench (§5): a copy on disk, hand-over cameras on it from 52.0, retaken by every look item and at the close.

## 8. Progress

| Item | Status |
|---|---|
| 52.0 | not started |
| 52.0b | not started |
| 52.1 | not started |
| 52.2 | not started |
| 52.3 | not started |
| 52.4 | not started |
| 52.5 | not started |
| 52.6 | not started |
| 52.7 | not started |
| 52.8 | not started |
| 52 close | not started |

## 9. Results

Nothing yet.
