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

## 3. Format entries

**None required.** Every radius stays resolved from the world's levels and the quality level, as today. Optional
add-only fields, built only on the owner's word (§6 q4): a fade band or a cover reach on `voxelWorld.levels`, a cover
scale on a quality level, a draw reach on a model or a species.

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs.

| Item | Builds | Proven by |
|---|---|---|
| 52.0 | **Opening.** three.js check (assess only); `df`; the slow list once; the GPU measure split by ring (level 0, level 1–2 meshes, fine bricks, coarse bricks, stamped models and plants, cover) on the profiler's existing pass list; four or five **hand-over cameras** added to the picture set (at the cut, at the level 1 edge, at the mesh rings' end, a cover edge); the size of the both-or-neither band counted on a stand of stamped props; D945 traced (a ring seam or not). | the per-ring shares and the band's size in §9; the new pictures opened |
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

## 8. Progress

| Item | Status |
|---|---|
| 52.0 | not started |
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
