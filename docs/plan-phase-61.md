# Plan — phase 61: crowd drawing performance pass

**Status: DONE + merged + deployed 2026-12-17 (51ac6920; one check green, 684 s; 61.5 dropped). APPROVED by the owner 2026-12-17 with all four §8 defaults; reviewed 2026-12-17 (the Reviewer verdict below §9, binding: its rules Q1–Q14 win over §3 and §5).** Written from a read of
`main` at `a6bbfd0b6` (fix batch 9 merged and deployed; phase 60 merged). TOP Reborn's W18 (worn parts drawn
instanced across characters) and W23 (held instance sets' page CPU, and set loading in a fast flight). The triage
reviewer's rules T13–T15 (`docs/briefs/gap-triage-2026-12-16.md`) bind W18. Lean run (owner 2026-12-10): one
`tools/gate.sh check` before the merge; no close review, acceptance page, pictures or perf rounds.

## 1. Where this comes from

Both requests are CPU spent per object drawn, not per thing seen.

- **W18.** Every worn part is its own skinned draw per material per pass (`docs/manual/features/animation.md`
  "Cost"). TOP's bench, 48 characters of 6 parts, low, 30 Hz: parts `draws` 291, frame `drawCalls` 444, CPU 8.3 ms,
  GPU 3.8 ms. CPU grows about 0.17 ms and 6–9 draws a character; a city event holds 100–150 players.
  **Acceptance:** the same bench at 150 characters (four rigs, about 40 parts a rig): parts `draws` at most the
  distinct (part, level, material) in view, not 900; poses unchanged in screenshots; CPU frame within 1.5× of the
  48-character bench.
- **W23.** After phase 60 the total no longer costs, but each held set does: about 0.05 ms of page CPU a set a
  frame. At Argent's fountain on medium, 271 held sets of 133 models cost about 15 ms (page CPU 23.5 ms with the
  sets, 8.6 without; 560 table rows, 282 lists, 143 draws). In a 2.3 km flight at 100 m/s, sets arriving inside their
  end (`late` +20 to +90 a flight) come with frames of 100–485 ms at medium. **Acceptance:** Argent's fountain on
  medium within 3 ms of the same view without the sets; the flight with no frame over the interval plus 10 ms on low
  and medium.

What they share: a draw is made per owner (a character's part mesh, a set's model mesh), so three's per-draw work
(walk, render list, render object refresh, bindings, encode) runs per owner per pass. The answer for both is the one
the automatic batches already give static meshes: **a draw per distinct content (geometry, material, level, shadow
flags), its instances drawn from a shared pool**, owners only adding entries. No new instance path: characters join
the batches' kind of row and sets share their model's rows, both on §6 row 6.

Expected size: about 7.5 days as written (§5); about 9.5 days after the review (verdict Q14), less what 61.1 drops.

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| A worn part is one `SkinnedMesh` per primitive on the character's one skeleton; geometry prepared once per (part, rig) and shared; materials shared clones per resource material | `character-parts.ts` `layout`, `materialOf`; `model-parts.ts` `wearPartMesh`; `models.ts:617` `sharedMaterialClones` | Characters wearing one part already share geometry and material: the batch key holds |
| One LOD per character over rig and parts; one sphere a character on every skinned mesh, so it is culled whole | `character-lod.ts`; `character-parts.ts` (`CHARACTER_SPHERE_MARGIN`) | The per-character cull T15 asks for exists; the level is part of the key |
| Counters `{characters, worn, draws, skeletonUpdates, culled, drawnByLevel}` | `character-parts.ts` `counters()` | The test and bench counts; `draws` gains instanced/alone |
| Automatic batches: one instanced draw per batch key, members parked on `BATCHED_LAYER`. The key is already exported (`batchKeyParts`, `batchKey`) and holds more than first written here: geometry, material, cast, receive, light layers, local lights, room, decal layers and order, occluder marks, see-through, surface-cache slot, and for geometry of 256 triangles or more (`BATCH_DETAILED_TRIANGLES`) the member's 64 m world cell (corrected by the review); a member refused when skinned, has per-object material values, is a see-through subject, has its own material copy | `batching.ts` header, `batchRefusal` (`:163` "skinned") | W18 is lifting the `skinned` refusal for members on the palette pool; the refusals that stay are the "per-entity state" T15 names |
| Batches draw through instance-matrix columns on a plain `Mesh`, applied in the wrapped `setupPosition`; velocity uses the current matrix only ("no previous copy") | `attribute-instancing.ts:1-40`, `:235` | Moving characters need previous columns and a previous palette for motion vectors (T15) |
| three r187 skinning reads one skeleton's `boneMatrices` (`referenceBuffer`), previous ones for velocity; `skinning(mesh)` is exported but takes one `SkinnedMesh`; the arithmetic (`getSkinnedPosition`) is module-private | `node_modules/three/src/nodes/accessors/Skinning.js:65`, `:102`, `:168`, `:234` | Instanced skinning is our TSL with three's arithmetic, inside the listed hook (T13) |
| The copy rows: one selection dispatch, one outputs and one rows dispatch for every listed set already (`renderer.compute([select, outputs, rows])`) | `copy-rows.ts` `run` | "One culling dispatch for all held sets" is true today; the cost is elsewhere |
| Per set, per frame on the page: `GpuCopySet.cull` (sphere, a loop over blocks, a loop over lists, each draw's `visible`); `CopyRowsTable.list`, `writeData`, `writeFloats` (16 world floats and 14 parameters a selection, compared); the occlusion `update` walk over meshes | `copies-gpu.ts:787-940`; `copy-rows.ts:427-750`; `occlusion-instances.ts:537-585` | Linear in held sets even when nothing changed |
| Per draw, per pass in three: each set's mesh per level is its own row and draw; a row's revision bump forces a full render object refresh | `copies-gpu.ts:244` `refreshOnCopiesChange`; `copy-rows-draw.ts` | 560 rows at the fountain, of which 143 are shown: `cull` hides a draw no pass needs, and three leaves a hidden mesh at its `visible` test, so three's per-draw work is on the 143, the page's own on the 271 sets and 560 rows (corrected by the review). Sharing a model's rows cuts rows by at most sets ÷ models (271 ÷ 133, about 2) there |
| A set attaches the moment its model and buffer are ready: `createInstance`, `prepareCopies`, `buildGpuCopySet`, `applyMaterials`, all in that callback; the sets of a model whose buffers are already read and that the residency wants attach in that one frame, a set whose buffer comes later attaches when it comes (corrected by the review) | `models.ts:1119-1139` `attachInstanceSet`, `:998` `holdAsset` | W23's arrival hitches: no slice spends it |
| Phase 60's hold rule: end + 32 m of the eye or of the lead point (`FocusMotion`, `STREAM_PREFETCH_SECONDS` 1 s, capped at `PLANT_TILE_M`) | `instance-set-residency.ts`; `voxel/src/stream-reads.ts:23` | At 100 m/s the lead is 100 m; arrivals that take longer are `late` |
| The arbiter's 19 slices; `scatterBuild` (props, page, 4 ms) already spends the making of stored scatter's copy sets; stored scatter spends it by the clock (`performance.now()` against `frameSliceMs`, at least one set a frame); `netSpawn` spends by a counted cost a copy, for replays on the simulation; the arbiter keeps no account of what a slice's users spent (corrected by the review) | `shared/src/frame-arbiter.ts`; `stored-scatter.ts:389` | Set arrivals reuse `scatterBuild` and the counted-cost rule; no new slice |
| A new model's draws are warmed hidden, never holding the present | `program-warmer.ts:121` `hiddenWarmDraw` | A set joining a model already drawn needs no program at all |
| The benches: `crowd-cli.ts` (`one`, `five`, `parts`: 150 characters of the same five parts), `instance-sets-cli.ts` (300 sets, 30 models, `--fly` at 150 m/s), `play-start --render-cpu N` (per pass: walked, drawn, refresh full/shared, uniform writes, buffer writes) | `tools/voxel-bench/` | 61.1 extends them; no new harness |

## 3. The design (foundations: §6 row 6 the culled-instance table and its batches; row 7 the arbiter's `scatterBuild` slice and the resident-bytes readings; phase 60's tile index)

- **One draw key, defined once.** It exists: `batchKeyParts` and `batchKey`, exported by `batching.ts` (corrected by the
  review; Q2). Skinned members ask it; nothing is copied or renamed.
- **The palette pool (W18).** One storage buffer of bone matrices for every character drawn instanced
  (`skin-palettes.ts`). A character takes a base at its first draw and keeps it for its life (T14); a freed base is
  reused. Once a frame, after the animators and world matrices, each character writes its palette: bone world times
  inverse bind, relative to the character's draw frame (the same numbers three's `Skeleton.update` makes, moved into
  that frame). One upload a frame (one update range over the written span). The previous frame's palette is kept for
  motion vectors. A character past the buffer's device limit draws as today, counted.
- **Skinned batch members (W18).** A part mesh (and a rig's own skin, T15) of a character on the pool is a batch
  member like a static mesh: key = `drawKeyOf` of the level's mesh. Its instance carries its world matrix (the
  columns), its previous matrix, and its palette base. The vertex stage skins from the pool in our own TSL (three's
  arithmetic), inside the `setupPosition` wrap `attribute-instancing.ts` already holds (T13; checklist row edited in
  the same commit; no compute skinning). A member with per-entity state stays alone, as `batchRefusal` names it today:
  per-object material values (scripts' run-time values), a see-through subject, its own material copy (editor
  highlight, a look override). Characters are culled per pass on the CPU by their one sphere, so draws per pass are at most the distinct (part,
  level, material, shadow) in that pass (T15). (Corrected by the review: a batch's view-cull puts the members in view
  first and the view draws those; every other camera, a shadow map, draws every member. Batches have no
  shadow-candidate cut. Verdict Q5.)
- **Shared model rows (W23 (1)).** Held sets of one model with nothing of their own (same piece, material mapping,
  shadow flags, LOD tuning, end and impostor; no paint) are one source of the copy-rows table: each set keeps its copy
  places in the pools, and the model's outputs (a list a mesh level) and rows are shared. Draws = distinct (model mesh,
  level) shown, not sets × meshes. The shared draws live under one holder a model in the realization, not under a
  set's entity holder. A set with paint or its own materials keeps its own rows, as today.
- **Per-set page work bounded (W23 (1)).** The page tests phase 60's tiles first: a tile wholly out of the view and of
  the key light's shadow cover skips its sets; a set in a visited tile does today's sphere test. Selection headers and
  floats are written only for sets whose world, end or listing changed (they are static by phase 60's rule). One
  selection dispatch for all, as today.
- **Arrivals within a slice (W23 (2)).** A held set whose model and buffer are ready goes into an arrival queue,
  nearest to the lead point first. The queue spends the `scatterBuild` slice by a counted cost (copies prepared and
  meshes made, as `netSpawn` counts), at least one set a frame. A set joining a model already drawn adds only its
  copies' places (no instance, no program, no render object). A model's first set is warmed hidden as today. The hold
  rule and the lead point are phase 60's, unchanged.
- **Counted.** Parts counters gain `instanced` (draws), `alone` (meshes, with reasons) and `palettes`;
  `lod.instances.sets` gains `rows`, `shared` and `queued`. The pool's bytes are a reading under an existing budget id
  (R6).
- **Editor and Play alike.** One realization. In the editor a selected character or set has its own material copy
  (the highlight) and is drawn alone while selected; picking a copy maps a shared draw's instance back to its set.

## 4. Format additions

None. No stored field, command, manifest or export change. Diagnostics only (F1): the counters in §3.

## 5. Items (the contract)

Unit tests in Node at the boundary each item changes; counts, never time. Built in this order; any item the "before"
profile shows to cost nothing is dropped and logged (T7's rule).

| Item | Builds | Proven by | Days |
|---|---|---|---|
| 61.0 | **Opening.** three.js check: `npm view three version` (0.187.0 on 2026-12-17, the pinned version: nothing to assess); `df -h /`; D1650–D1699 reserved for `phase-61`. | Results | 0.1 |
| 61.1 | **Benches and the "before".** `crowd-cli --variant pool`: four rigs (the figure's chain scaled and recoloured), about 40 parts a rig over six slots, random gear from a seed, half running, every other in the same clip group; `--count 48` and `150`. `instance-sets-cli --dense`: TOP's shape, about 270 sets of about 130 models of 2 to 28 primitives held round the start view, one a model a 256 m tile; `--fly` at 100 m/s, 150 m up, 2.3 km. Then `play-start --render-cpu 60` at low and medium (medium "unverified on target hardware"): per pass walked, drawn, refresh full/shared, uniform and buffer writes, the parts and sets counters; the per-set and per-skinned-draw page cost split into owner cull, table writes and three's per-draw work. | Results (§11); the benches' own tests where they have them | 0.9 |
| 61.2 | `drawKeyOf` out of `batching.ts`, in its own commit. | unit: the batches' tests unchanged and green; the key's cases (same geometry and material, other cast, other light layers) | 0.25 |
| 61.3 | Shared model rows: one copy-rows source a model for its sharable held sets; the model's draw holder; a set's own rows when it has paint or its own materials; picking maps an instance to its set. | unit (the 60.4 fixture: 300 sets, 30 models, on disk): rows = distinct (model mesh, level) shown; a set painted keeps its own; copies listed per level equal the unshared drawing's (the selection's counts read back from the same views); a set let go removes only its places; `copyOf` returns the right set and copy | 1.5 |
| 61.4 | Per-set page work bounded: the tile skip; headers and floats written only for changed sets. | unit: at a view with 10 of 300 sets near, set visits a frame ≤ sets in visited tiles; a still frame writes no selection data; a caster behind the camera in the shadow cover still listed; a moved holder written again | 0.5 |
| 61.5 | Arrivals within `scatterBuild` by counted cost, nearest to the lead point first; joining sets add places only. | unit (fake clock): 40 sets ready in one frame attach over frames, each frame's counted cost within the slice and at least one set; order by distance to the lead; a set let go while queued never attaches; a second set of a drawn model makes no instance and no render object; `late` 0 at 100 m/s with reads within 1 s | 1 |
| 61.6 | The palette pool (`skin-palettes.ts`): bases for life, one write a frame, one upload range, previous palette, the device limit. | unit: palettes for a real skinned GLB (`tests/support/skinned-figures`) equal three's `Skeleton.update` moved into the draw frame for random poses; a base stable while others leave; a freed base reused; one update range a frame; over the limit, the character counted alone | 0.75 |
| 61.7 | Skinned batch members: the `skinned` refusal lifted for pool members; instance columns plus previous columns plus palette base; the TSL skinning in the listed hook; per-pass CPU cull; warmer kind for the new program; checklist row. | unit: 150 pool characters → groups = distinct (part mesh, level, material, cast); draws per pass ≤ the distinct in that pass (culled characters unlisted); a character with run-time values, a see-through subject or a selection drawn alone with its reason; a vertex skinned by the JS form of the shader's arithmetic equals three's `applyBoneTransform`; storage buffers per stage within `STAGE_STORAGE_BUFFERS` | 2 |
| 61.8 | Counters (F1) in diagnostics, `tl_diagnostics` and the Profiler tab's rows; the pool's bytes as a reading. | unit: counters follow 61.3 and 61.7's fixtures; the reading rises and falls with characters, 0 after unload | 0.25 |
| 61.9 | Docs: `voxel-engine.md` §6 rows 6 and 7; `animation.md` "Cost"; the instance sets page; the register's defaults (§8); the "after" (61.1's runs again) and one crowd shot opened against the before. | the docs check; Results | 0.5 |
| — | One `tools/gate.sh check` before the merge. | gate | 0.25 |

## 6. The benches (recorded, never gating)

- **Crowd** (`run.mjs crowd place --variant pool --count 48|150`, `scene-shots --measure`, `play-start --render-cpu
  60`): parts `draws`, frame draw calls, skeleton updates, palette bytes, page CPU and GPU ms at low; medium reported
  as pass shares. TOP's ratio: CPU at 150 within 1.5× of 48.
- **Held sets** (`run.mjs instance-sets --dense`, fixed view): page CPU with the sets and with their group inactive,
  rows, lists, draws, set visits a frame, at low and medium.
- **Flight** (`--dense --fly`, 100 m/s): frames over the interval plus 10 ms, `late`, `queued` at its peak, worst
  frame's spans, at low and medium.
- At the display cap (30 Hz), staging in a capped scope, host load written beside each run. Before and after side by
  side in §11; data in `~/.cache/thirdlight-voxel-bench/p61/`.

## 7. Risks

- **Per-entity state is common.** If TOP's characters carry run-time values (a hit flash) or a look override, they
  draw alone and W18's count is not met. Counted by reason (`alone`); a later step may move such values into the
  instance data.
- **Motion vectors.** A wrong previous palette or matrix ghosts under the temporal upscale. Checked by the arithmetic
  test and the crowd shot; ghosting in motion is "unverified" until seen in Play.
- **Palette upload.** 150 characters of about 60 bones are about 0.6 MiB a frame, twice with the previous copy. The
  matrix work is today's `Skeleton.update`, moved, not added.
- **The flight's hitches may not be sets.** If the profile puts the 100–485 ms frames in model parsing, texture
  upload or pipeline builds, 61.5 alone will not meet W23 (2); the cause is written in §11 and a D-row opened.
- **Shared rows churn.** A set arriving or leaving changes its model's outputs; in a flight that is several a second.
  The pools' ranges are reused, not regrown; counted.
- **Medium on this host.** W23's acceptance is TOP's reading at medium on this host; medium and high frame times here
  are "unverified on target hardware".

## 8. Owner decisions (what he would notice in a game)

1. **A prop set that arrives late in a fast flight.** Default: it fades in on the copies' own dither (about a third of
   a second), never pops. Alternative: it appears at once.
2. **What loads first when the camera outruns the loading.** Default: the props nearest where the camera is heading.
   Alternative: the largest props first (landmarks before pebbles).
3. **Far characters' animation.** Default: every character animates every frame, as today. Alternative: characters
   past a distance animate at half rate (cheaper in a big crowd; a slight stutter on far walkers).
4. **Character shadows in a crowd.** Default: every character in the shadow reach casts, as today. Alternative:
   only the nearest few dozen cast.

## 9. Questions for the independent reviewer (architecture and format)

- **R1 — palette layout and limits.** (a) a `mat4` a bone, relative to the character's draw frame, world in the
  instance columns — default; (b) 3 × 4 affine (48 B); (c) world space with the camera-relative offset. Previous
  palette as a second buffer copied each frame (default) or a ring index. Capacity grown as the table's pools, bounded
  by `maxStorageBufferBindingSize`; past it a character draws alone.
- **R2 — the skinned instanced draw.** (a) batch members with a palette-base column and previous columns, our TSL in
  `attribute-instancing.ts`'s listed `setupPosition` wrap — default (T13); (b) a path of their own. three's
  `getSkinnedPosition` is private: we write the same arithmetic. Is a JS port of it, tested against
  `applyBoneTransform`, enough proof without a GPU?
- **R3 — per-entity state.** The refusals that keep a character alone are `batchRefusal`'s list, one definition
  (default). Should a character's run-time values move into instance data now, or later?
- **R4 — merged culling across sets.** (a) sets of one model share outputs and rows, keep their own places and
  selections — default; (b) sets merged into one source (their copies in one range). Who owns the shared draws: one
  holder a model in the realization (default).
- **R5 — the page's skip.** The tile index of phase 60 as the first test (default), or a sphere tree over held sets.
- **R6 — budgets.** Arrivals spend `scatterBuild` by a counted cost (default) or a slice id of their own; the lead
  point stays `STREAM_PREFETCH_SECONDS` (default) or grows with the queue's wait. The palette pool's bytes count under
  `sceneObjects` (default) or a new reading id.

## Reviewer verdict (2026-12-17, binding)

Approved with changes. Read against `main` at `5f94f775f`. Where a rule differs from §3, §5 or §9, the rule wins.
Wrong claims about today's code are corrected in place in §2 and §3 (marked "corrected by the review").

- **Q1 (R1) — the palette is three's own numbers, in world space.** A `mat4` a bone; the pool holds each character's
  `skeleton.boneMatrices` (bone world × inverse bind) copied after one `skeleton.update()` a character a frame. Not
  the character-frame form of §3: three's `bindMatrixInverse` only undoes the mesh's world, so the world-space sum is
  three's draw exactly, with no matrix product a bone added and the precision static batches' world columns have.
  One buffer of two halves (this frame, last frame) and one frame uniform naming the current half: one upload range a
  frame (T14), and the bindings never swap (a swapped buffer would refresh every skinned draw in full each frame). A
  character not written last frame writes both halves (no motion). Grown by `grownCapacity` to the device's binding
  limit; past it a character draws alone, counted. No count cap. 3 × 4 is not taken (the bytes stay three's).
- **Q2 (61.2) — nothing to move.** `batchKeyParts` and `batchKey` are the one key and are exported. 61.2 becomes: a
  skinned member leaves the key's 64 m world cell out (a part of 256 triangles or more would otherwise split by cell
  and regroup as its wearer walks, and W18's count would not hold). Tests: the cell left out for skinned members only.
- **Q3 (R2) — batch members (a); no second path.** A skinned group's geometry carries `skinIndex` and `skinWeight`,
  so its layout, and its program, is its own. In the listed `setupPosition` wrap, a build with columns and skin
  attributes skins position, normal and tangent from the pool and does not apply the columns to them; the previous
  position reads the other half. The columns stay the member's world matrix (the order, the counts and the table's
  spheres read them). The palette base rides in a free fourth-row float of the columns, as the paint and surface
  slots do: no previous columns and no second instanced buffer (a device guarantees 16 vertex attributes). The bind
  matrix is a group value (prepared once a part and rig); a member whose bind differs draws alone, reason `bind`. A
  skinned group culls by the largest character sphere of its members, never the geometry's bind sphere.
- **Q4 (R2) — proof.** A JS port tested against `applyBoneTransform` proves the port, not the shader: not enough alone.
  Required: (i) 61.6's pool floats equal `skeleton.boneMatrices` for random poses; (ii) a skinned group's programs
  built in Node (as the stored-WGSL tests build): the colour, shadow and culled-table vertex stages read the pool at
  base + joint, the velocity build reads the other half, storage buffers within `STAGE_STORAGE_BUFFERS`; (iii) the
  bench's crowd at 48, batched and forced alone, two shots opened side by side (TOP's "poses unchanged"). Ghosting in
  motion stays "unverified" until seen in Play.
- **Q5 (T15) — the bound, as batches cull today.** The view draws at most the distinct keys in view; a shadow camera
  draws every casting group with all its members. No shadow-candidate list for batches in this phase. 61.7's test
  asserts these two counts, not "the distinct in that pass" for shadow maps.
- **Q6 (R3) — later.** Run-time values, morph targets, a see-through subject and an own material copy stay refusals.
  61.8's `alone` by reason is the evidence; values move into instance data only after TOP reports its reasons.
- **Q7 (R4, 61.3) — conditional, and larger than written.** Built only if 61.1 shows (rows today − rows shared) × the
  measured cost a row is 3 ms or more at the dense bench's fixed view; else dropped and logged. If built: (a), sets keep
  their places, state and selections, and several selections append to one output; (b) is refused (T12). What §3 left
  out: a row draw reads its set's `copies` and `stateAt` bases and places copies by its own mesh's world matrix
  (`copy-rows-draw.ts`), so a shared draw needs pool-absolute slots in its lists and one frame. A set shares only
  when its holder's world is rigid with a uniform scale; its copies are then written composed with it into the
  model holder's frame (place, turn and scale compose exactly) and written again when the holder moves. A shared
  output's range is the sharers' counts summed, grown by `grownCapacity`, never refitted a set. One holder a model.
- **Q8 (R5, 61.4) — the tile skip is expected to be dropped; no sphere tree.** `wholeUnneeded` is already one sphere a
  set, and held sets lie round the eye (a 256 m tile under the eye is never wholly out of view and shadow cover).
  Built only if 61.1 shows that sphere pass. The other half stays and is the item: selection data at a fixed place a
  set (today packed in listing order, so a set leaving shifts every later one and rewrites them), and whatever per-set
  work 61.1 names in `GpuCopySet.cull` on a moving view (its block loops run for every set each frame the view moves).
- **Q9 (R6, 61.5) — `scatterBuild`, by the clock, one allowance.** No new slice. Spent as stored scatter spends it
  (a set is 2 to 28 primitives: one counted constant bounds nothing, and nothing on the page replays). Both users draw
  on one allowance a frame: the second to run gets what the first left (one small account beside the slice in
  `three-adapter`, no second constant). At least one set a frame. The lead point stays `STREAM_PREFETCH_SECONDS`. The
  pool's bytes read under `sceneObjects`. The test "`late` 0 with reads within 1 s" on a fake clock confirms its own
  fixture: dropped; `late` and the queue's peak come from the flight bench, before and after (a queue adds wait and
  can raise `late`: reported).
- **Q10 — W23 (2) cannot be met as written; what 61.1 measures to decide 61.5.** TOP's table: the flight's worst frame
  with the props off is 73 ms on both tiers, over the interval plus 10 ms with no set held. This phase's target is
  "with the sets no worse than without" (worst frame, frames over the bound, same flight). 61.1 lists every frame
  over the bound in the dense flight, sets on and off, its spans split into: asset read, parse and prepare on the
  page; attach a set (`createInstance`, `prepareCopies`, `buildGpuCopySet`, `applyMaterials`); pool or selection
  buffers grown and the selection kernels built again (`copy-rows.ts` `run`: a grown `data` or `floats`, or a new
  pool id, drops them); render and compute pipeline builds; texture uploads; three's first render objects of new
  draws; sets let go. 61.5 is built for the share attach shows; growth is fixed by growing ahead within 61.5; the
  rest are D-rows, and the answer to TOP names them.
- **Q11 — W23 (1), what 61.1 splits.** At the fixed view: `GpuCopySet.cull` over the sets; `CopyRowsTable` `list`,
  `writeData`, `writeFloats`; the table's write and flushes; three per pass on the shown draws (walk, list, full
  refreshes, bindings, encode). If three's work on the shown draws is the larger share, sharing at most halves it at
  Argent (271 sets, 133 models) and "within 3 ms" is not met here: say so in Results and to TOP; no further
  mechanism is invented inside this phase.
- **Q12 — hooks.** None new. Only the `setupPosition` wrap of `attribute-instancing.ts` (its checklist row edited in
  61.7's commit) and the device limits already listed. No call of three's `skinning()` on a stand-in mesh, no patch
  of `Skeleton`, no write to `previousBoneMatrices`.
- **Q13 — order.** 61.0, 61.1, then W18 (61.6, 61.7: independent of the profile), then the W23 items 61.1 keeps. A
  pool character whose every mesh is batched is no longer updated by three's draw: the pool's one `update()` is it
  (`skeletonUpdates` stays one a character).
- **Q14 — estimates.** 61.2 0.1; 61.3 2.5 if built; 61.4 0.75; 61.5 1; 61.7 3 (normal and tangent, the shadow and
  culled-table programs, the group sphere, the warmer kind, the editor's selection); the rest as written: about
  9.5 days, less what 61.1 drops.
- **Owner decisions (§8).** The four stand; each is something he would see. The alternatives of 3 and 4 are not in the
  estimate. He is told, not asked: a fast flight still hitches with the props off (Q10), so 61 cannot end that.

## 10. Progress

| Item | State |
|---|---|
| 61.0 | done — three 0.187.0 is npm's latest and the pinned version: nothing to assess; `df -h /` 22 GB free; D1650–D1699 reserved (lead) |
| 61.1 | done — benches `crowd --variant pool`, `instance-sets --dense [--fly]`, `play-start --cpu-profile`; before in §11; D1650, D1651 opened, 14177a47b |
| 61.3 | done — shared model rows (`copy-share.ts`, table shares); members parked out of three's walks; `?shareRows=off`; 10 tests; dense low walked 6,342 → 3,198, drawn 2,400 → 1,971, page busy 24.0–29.3 → 20.8–22.1 ms, flight over-bound 52–69 → 21–24 frames; medium busy even (§11); D1652, D1653 fixed; d62b89141, 2f9958ee3, 8ead6e757, 56b597a2d |
| 61.4 | done — selection data at a set's own places (still frame writes 0); cull caches block spheres, tests blocks only where the set's sphere crosses, asks its end only on a stamp change; 4 tests; flight cull 1.05 → 0.94 ms, fixed view even (§11); 05909ab29, 002001d41 |
| 61.5 | dropped (Q10): attaching is 1.7 % (low) and 1.0 % (medium) of the over-bound flight time and takes 4 of 118 and 1 of 88 frames under; the arrival costs are three's first render objects (D1651) and the stats read (D1650) |
| 61.2 | done — `BatchKeyParts.skinned`; `batchKey` leaves the 64 m cell out for skinned members and keys them apart (`K`); `splitsByCell` decides the cell once; key test, 41a333286 |
| 61.6 | done — `skin-palettes.ts` (three-adapter): two halves + frame uniform, bases for life, one range a frame, grown to the binding limit, alone past it, bytes under `sceneObjects`; not drawn yet (61.7); 4 tests on a real skinned GLB |
| 61.7 | done — pool characters' parts drawn instanced (palette base in float 7, skinned in the listed `setupPosition` hook, group cull by the largest character sphere); alone by reason in `counters()`; warmer kind; `?skinBatching=off`; 4 tests; crowd 150 low 26.2 → 12.4 ms (§11), 52546eeb4 |
| 61.8 | done — parts `instanced`/`alone`/`aloneBy`/`palettes`, sets `rows`/`shared` in diagnostics, `tl_game_observe` docs and the Profiler tab; the pool's buffer goes with its last character (`sceneObjects` 0 after unload); 3 tests; eb08ba796 |
| 61.9 | done — crowd 48 batched vs `?skinBatching=off` alternated: even (7.9 vs 6.9–7.7 ms), D1654 opened, no fix; 150 low 11.3–12.1 vs 18.7–22.2 ms, 150/48 1.48×; docs (voxel-engine §6 rows 6–7, animation Cost, instance sets sharing); §11 after table; §8 defaults 1, 2 not built; cf367d08d |
| D1654 | done — skinned groups batch from two members (`BATCH_MIN_SKINNED_GROUP`); parts draws = distinct parts (48: 137, 150: 159); 48 page 6.6 vs 7.8–8.5 ms off, 150 9.0–11.5 vs 20–23 (§11); 2 tests; 10bc7612b |

Builder's calls (61.1): the pool crowd's "running" is the rig's walk clip at 1.5× and its second clip group a second
clip file a rig (`clipsFor`); the dense strip is 3 × 11 tiles of 30 sets (990 sets, 18 copies, models of one level);
the page splits come from the browser's sampling profiler (no engine counter or span added); rows shared is estimated
from the held sets' model sharing (1,033 of 2,081 meshes) applied to the shown rows.

Builder's calls (61.3 follow-up): a member's own meshes are parked in the render graph (the batcher's parking) while
its share draws, and a drawable marked drawn elsewhere is listed parked; a set's copies in view leave out blocks past
their end on the table's path too (the lists' path already did), so the probe counts fewer than before 61.3 (1,355)
at the same view, shared or not; the shared draws' wind mark is set before their programs are built.

Builder's calls (61.7): the editor's selection is an outline overlay (no material copy), so a selected character
stays batched; a look override (own material copy) draws alone as `own material`; the palette base rides the culled
marker's float 7 (batches never cull per instance by marker); a group's bind is the first bind noted for its geometry
and a member with another goes alone (`bind`); the pool is written only for characters with a batched mesh; the
`skin-palettes` refresh rule joins the existing `setupObserver` hook; the new counters reach diagnostics through
`partsDiagnostics`' spread (61.8 names them).

Builder's calls (61.4, 61.8): a set's end band is re-asked when its scene's draw revision moves (a world realized or
released, the quality level changed), not on time; a dead chunk points at the one empty header at place 0; a grown
table writes everything once into its new buffers; the palette pool's buffer is dropped (not kept at its size) when
its last character leaves, so `sceneObjects` reads 0 after an unload; `palettes` counts the pool's characters across
realizations.

## 11. Results

**61.0 (2026-12-17).** `npm view three version` 0.187.0, the pinned version: no release to assess. `df -h /`: 22 GB
free of 126. D1650–D1699 reserved for `phase-61` in the audit list.

**61.1 before (`phase-61` at bf894646d + the bench commit).** Staging (10G unit), each run `play-start --plays 1
--render-cpu 60 --cpu-profile` in an 8G scope, 1280 × 720, 30 Hz cap; medium "unverified on target hardware"; host
load 4–9 (shared). Page ms: the profiler's page frame, no wrappers; draws a frame over all passes. Data:
`~/.cache/thirdlight-voxel-bench/p61/` (`crowd{48,150}-{low,medium}.json`, `dense-{on,off}-{low,medium}.json`, the
flights' `.cpuprofile`).

| crowd (`--variant pool`, 4 rigs, 160 parts) | 48 low | 150 low | 48 medium | 150 medium |
|---|---|---|---|---|
| parts `draws` / skeleton updates / culled | 288 / 48 / 0 | 900 / 150 / 0 | 288 / 48 / 0 | 900 / 150 / 0 |
| draws a frame (colour + shadow), all refreshed in full | 289 + 288 | 901 + 900 | 289 + 288 | 901 + 900 |
| page ms (draw submit / shadow map / animation poses) | 9.4 (4.5 / 2.9 / 1.1) | 26.2 (11.4 / 8.6 / 4.2) | 8.7 | 36.1 (12.5 / 9.2 / 4.7) |

At 150 low the profile puts 26.5 of 32.8 busy ms (under the profiler) in three's `_renderObjectDirect` (about 15 µs a
skinned draw a pass), the parts' own work 0.7 ms, no owner cull (none culled). CPU at 150 is 2.8× the 48 bench (W18
asks 1.5×). GPU time was not read in this before.

| held sets (`--dense`: 270 held of 990, 130 models, fixed view) | low on / off | medium on / off |
|---|---|---|
| page ms | 22.5 / 1.8 | 30.7 / 2.1 |
| rows / lists / sets in the table; copies in view | 797 / 101 / 270; 1,355 | same |
| objects walked (hidden; set draws) / drawn (two-pass colour + shadow) | 6,342 (3,904; 6,243) / 1,596 + 797 | same |
| full refreshes / uniform writes / buffer writes | 806 (797 shadow) / 4.1 / 7.9 | 809 / 6.5 / 16.7 |
| `GpuCopySet.cull` / `InstanceOcclusion.update` (list, run: writeData + writeFloats, writeTable) | 0.32 / 0.83 (0.38, 0.20: 0.07 + 0.12, 0.16) | 0.43 / 0.98 (0.41, 0.26, 0.21) |
| three's `_renderScene` (with the profiler) | 22.6 of 26.1 busy | 28.8 of 32.8 busy |

So the sets cost 20.7 ms (low) and 28.6 ms (medium), 0.026 and 0.036 ms a row; the page's own per-set work (cull and
table) is about 1.2 ms of it, three's work on the shown draws the rest (Q11). Sharing a model's rows (1,033 of the
held 2,081 meshes are distinct) at most halves the draws: about 10 ms back at low, 14 at medium, with sets still
about 10 ms over the view without them.

| flight (`--dense --fly`: 150 m up, 100 m/s, 2.3 km) | low on / off | medium on / off |
|---|---|---|
| page ms mean / worst (first run) | 30.8 / 91.1 · 2.4 / 11.8 | 39.6 / 130 · 2.7 / 15.1 |
| animation frames over 43.3 ms (profiled run) / worst | 118 of 784 / 183 · 1 (GC) / 44 | 88 of 766 / 197 · 0 |
| held sets on the way / `late` a flight | 180–360 / +266 | 180–360 / +268 |
| over-bound time: three's draws / other page / first render objects / GC / attach / programs / parse | 61 / 17 / 8.1 / 4.1 / 1.7 / 2.0 / 0.3 % | 65 / 19 / 8.2 / 2.4 / 1.0 / 1.2 / 0.5 % |
| over-bound frames left without: attach / all arrival work / + the stats read (D1650) | 114 / 95 / 77 | 87 / 55 / 35 |

The flight's frames over the bound are mostly its steady cost (the view at 150 m holds 180–360 sets); no pool growth
or kernel rebuild showed. `GpuCopySet.cull` on the moving view is 1.0 ms (low) and 0.92 ms (medium) a frame: its
block loops 0.41–0.47, `AdapterModels.instanceEnd` asked every set every frame 0.35, `pickBlockLevels` 0.08–0.10,
the sphere test (`wholeUnneeded`) 0.016. Every set that arrives in flight is `late` (+266 a flight; TOP saw +20 to +90).

**61.3 after (`phase-61` at 2f9958ee3).** Same staging, scope and command, `dense` low. From about 03:30 a play
session of the production backend (its headless browser) held the host's GPU: the sets-off run's page frame was
274 ms (1.8 before), 53 frames in the 24 s flight (733 before), and a sets-off shot came back white like the sets-on
ones. Only counts are comparable; page ms, the flight's frames over the bound and the worst frame are not recorded
(unverified), nor medium. Data: `dense-on-low-after.json`, `dense-off-low-after.json`.

| dense held sets, low, fixed view | before | after 61.3 |
|---|---|---|
| rows / lists / sets in the table | 797 / 101 / 270 | 654 / 82 / 270 |
| drawn (two-pass colour + shadow); full refreshes | 1,596 + 797; 806 | 1,310 + 654; 663 |
| objects walked (hidden; set draws) | 6,342 (3,904; 6,243) | 9,441 (7,432; 9,342) |
| program objects / geometries / uniform buffers | 58 / 1,997 / 4,825 | 76 / 930 / 2,148 |
| copies in view (frame probe) | 1,355 | 531 (D1653) |

Rows fall 18 %, not the estimated half: of 270 held sets of 130 models few share a model in view. The walk grows by
the members' hidden own meshes (they stay in the scene). With sharing the scene missed its 30 s ready wait "waiting for
programs" in 4 of 5 runs, a sharing-off build in 1 of 1 (D1652). Shots: before, the props field (grey blocks on a
white ground under a pale sky); after, white, as is the sets-off shot of the same hour: nothing seen.

**61.3 after, re-measured (`phase-61` at 8ead6e757 and 56b597a2d).** Staging, 8G scope, same command, the same
build with `?shareRows=off` as its own before (the bench's new `--page-flags`). Low runs on a quiet GPU (no other
browser, load 1.6–3.6 at start); the medium pair ran with production's headless play browser open (it began at the
end of the sharing run's flight and stayed through the sharing-off run, the GPU at 0 MHz when that run started).
Page busy ms is the CPU profiler's (`busyMsPerFrame`); the span frame (the table's "page ms" before) swung 16.7–39.2
between two identical sharing runs, so it is given in brackets only. Data: `dense-on-{low,medium}-share*.json`,
`dense-on-{low,medium}-shareoff*.json`.

| dense held sets, fixed view | low: shared / off | medium: shared / off |
|---|---|---|
| rows / lists (270 sets, 130 models) | 654 / 82 · 797 / 101 | same |
| drawn colour + shadow; full refreshes | 1,310 + 654; 663 · 1,596 + 797; 806 | 1,310 + 654; 666 · 1,596 + 797; 809 |
| objects walked (hidden) | 3,198 (1,189) · 6,342 (3,904) | 3,207 · 6,351 |
| geometries / uniform buffers / programs | 930 / 2,139 / 58 · 1,997 / 4,825–5,637 / 58 | 930 / 2,147 / 66 · 1,997 / 5,646 / 66 |
| page busy ms (three's `_renderScene`) [span frame] | 20.8, 22.1 (17.6, 18.6) [39.2, 16.7] · 29.3, 24.0 (25.8, 20.9) [21.8, 19.6] | 32.7 (28.1) [26.5] · 32.8 (29.1) [31.0] |
| copies in view (frame probe, D1653 fixed) / the table's read-back | 486 / 415 · 486 / 415 | same |
| draws built ahead (`copies`) / background compiles; ready within 30 s | 767 / 48–49; 2 of 2 · 1,551 / 97; 2 of 2 | 767 / 49; 1 of 1 · 1,551 / 97; 1 of 1 |
| flight: page ms mean / frames over 43.3 ms (profiled run) / worst | 20.3, 21.6 / 21 of 914, 24 of 923 / 144, 162 · 36.3, 26.2 / 69 of 541, 52 of 818 / 226, 268 | 32.7 / 46 of 530 / 238 · 45.0 / 120 of 416 / 217 |

At low the shared rows take about a quarter off the page's busy time at the fixed view (three's draws 17.6–18.6
against 20.9–25.8 ms) and most of the flight's frames over the bound; at medium the fixed view is even (32.7 against
32.8 ms busy) while the flight's frames over the bound fall from 120 to 46; why medium's fixed view gains nothing
was not split. Sets off (61.1 before): 1.8 ms, so the sets still cost about 15–20 ms at low. Shots: the fixed view
shared and with `?shareRows=off` (`dense-on-{low,medium}-share{,off}-shots/play-1.png`) show the same props field,
grey blocks with small coloured parts on a white ground under a pale sky, the same blocks in the same places and
colours at both levels; no shadows read on the ground in any of them.

**61.7 after (`phase-61` at 52546eeb4).** Same staging, scope and command (`--pin-quality`); low only. Data:
`crowd{48,150}-low-after.json`, shots `crowd48-near-{batched,alone}/start.png` (`?skinBatching=off`).

| crowd low | 48 before / after | 150 before / after |
|---|---|---|
| parts draws (instanced + alone, all `no partner`) | 288 / 231 (17 + 214) | 900 / 221 (121 + 100) |
| draws a frame (colour + shadow), all refreshed in full | 580 / 466 | 1,804 / 446 |
| page ms (draw submit / shadow map / animation poses) | 9.4 / 11.2 (5.2 / 3.2 / 1.3) | 26.2 / 12.4 (4.1 / 2.5 / 3.9) |

At 48 a part mesh has about two wearers (12 characters a rig, about seven pieces a slot), so few groups reach the
batch minimum: draws fall a fifth and the page did not get cheaper (11.2 against 9.4 ms on a shared host; not
separated from host load). At 150, 3.1× the characters cost 1.1× the 48 page (W18 asks 1.5×). The two near shots,
batched and alone, show the same figures, pieces, colours and seams (the boot and waist gaps are in both, so the
asset's); poses differ only by clip time. Ghosting in motion (previous positions) was not looked at: unverified.

**61.4 after (`phase-61` at 002001d41).** Staging, 8G scope, the same command, `dense` low, sets on then off (the
bench's `instance-sets --dense --sets off|on`). No other browser at the sets-on run (load 3.0–3.8); production's
headless play browser started during the sets-off run (load 4.2–4.9). Page busy ms is the profiler's. The flight's
cull is its profiled run's split a 30 Hz frame slot. Data: `dense-on-low-614b.json`, `dense-off-low-614.json` (the
first, `dense-on-low-614.json`, ran the build before the cull's square-root change, with production's browser open).

| dense held sets, low | after 61.3 | after 61.4 (sets on · off) |
|---|---|---|
| page busy ms, fixed view | 20.8, 22.1 | 20.1 (18.7 the first run) · 2.6 |
| `GpuCopySet.cull`, fixed view / flight | 0.32 / 1.0 (61.1) | 0.41 (0.34) / 0.94 (1.05) · 0 |
| selection writes a frame (data u32 / floats), fixed view / flight samples | all, every run | 0 / 0 · 0–269 / 0–87 (mean 5–12 floats) |
| flight: frames / page ms mean / over 43.3 ms (profiled) / worst | 914–923 / 20.3–21.6 / 21–24 / 144–162 | 728–733 / 16.8–18.8 / 24 of 1,362 / 155 · 731 / 2.2 / 0 / 0 |

A still frame writes no selection data; in flight only arriving or moving sets write theirs. The moving view's cull
falls about 10 % (asking each set's end every frame is gone: once a run); its block loops remain, so the cull is still
about 0.9 ms a frame at 270 held sets. The fixed-view busy times move within the runs' spread. Shot: the sets-on fixed
view shows the same props field as 61.3's.

**61.9 crowd, same build, same hour (`phase-61` at a1c19c903).** Staging, 8G scope, `play-start --plays 1
--render-cpu 60 --cpu-profile --pin-quality`, `crowd --variant pool`, batched and `?skinBatching=off` alternated
(on, off, on, off) between 08:27 and 09:02; production's headless play browser was open the whole time (started
08:14); load 2.2–11.1 at the starts (11.1 at the first). Page ms is the profiled spans' frame (`profiledPlain`, as
the tables above); busy is the CPU profiler's. Data: `c48-ab-{on,off}{1,2}.json`, `c150-ab-{on,off}{1,2}.json`,
`c150-medium-on.json`.

| crowd | 48 low batched / off | 150 low batched / off | 150 medium batched |
|---|---|---|---|
| parts draws (instanced + alone) | 231 (17 + 214 `no partner`) / 288 | 221 (121 + 100 `no partner`) / 900 | 221 (121 + 100) |
| draws a frame (colour + shadow) | 466 / 580 | 446 / 1,804 | 446 |
| page ms (two runs each) | 7.92, 7.88 / 7.73, 6.87 | 11.30, 12.11 / 22.20, 18.75 | 10.54 |
| profiler busy ms | 9.41, 9.98 / 10.74, 8.47 | 13.92, 14.01 / 28.27, 23.32 | 24.81 |
| three's `_renderScene` / character parts files | 7.07, 7.39 / 8.37, 6.42 · 0.49, 0.52 / 0.17 | 7.52, 7.32 / 22.77, 18.47 · 1.86, 1.79 / 0.73, 0.69 | 12.47 · 3.25 |

At 48 batching is even with off: the batched runs sit 0.15–1.05 ms above off's in page ms and 1.3 below to 1.5 above
in busy, inside the two off runs' own spread (0.9 and 2.3 ms). Its own work, about 0.4 ms (palettes written for all
48 characters, as each wears at least one batched part: 0.14; the groups' sphere and columns; the per-pass cull),
equals what 57 fewer draws a pass save in three. 61.7's 11.2 against 9.4 ms was two hours apart on a busier host
(load 8.3 against 7.6). Nothing to fix by a small change; D1654 holds the measured truth and the open question (a key
needs four wearers to batch, so 214 of 288 parts at 48 and 100 of 900 at 150 draw alone). Medium is unverified on
target hardware; its busy time is inflated by the profiler (page ms 10.5, against 36.1 before).

**D1654 after: skinned groups from two members (`phase-61` at 10bc7612b).** `BATCH_MIN_SKINNED_GROUP` 2 beside
`BATCH_MIN_GROUP` 4 (still geometry keeps four). Same staging, 8G scope and command as 61.9, batched and
`?skinBatching=off` alternated (48 on, off; 150 on, off; twice) between 09:19 and 09:54; production's headless play
browser open the whole time (started 08:14); load 3.5–6.9 at the starts. Data: `c{48,150}-min2-{on,off}{1,2}.json`.

| crowd low | 48 batched / off | 150 batched / off |
|---|---|---|
| parts draws (instanced + alone) | 137 (85 + 52 `no partner`) / 288 | 159 (154 + 5 `no partner`) / 900 |
| draws a frame (colour + shadow) | 278 / 580 | 322 / 1,804 |
| page ms (two runs each) | 6.67, 6.61 / 7.75, 8.45 | 11.53, 9.05 / 22.94, 20.03 |
| profiler busy ms | 8.14, 8.06 / 10.25, 9.83 | 12.82, 11.74 / 23.11, 22.46 |
| three's `_renderScene` / character parts files | 5.53, 5.47 / 7.87, 7.44 · 0.59, 0.50 / 0.15 | 5.57, 5.78 / 18.37, 17.94 · 2.01, 1.64 / 0.64, 0.60 |

The draws now equal the distinct parts (137 at 48, 159 at 150; the alone ones are parts one character wears). At 48
batching now saves: page 6.6 against 7.8–8.5 ms, busy 8.1 against 9.8–10.3, both runs below both off runs (61.9's
minimum of four was even). At 150 the page is about half of off's. The batches' own work grows a little (character
parts 0.5–0.6 ms at 48, 1.6–2.0 at 150) and is repaid by three's draws (2.0–2.4 ms at 48, 12–13 at 150). Regrouping
churn: a skinned key has no world cell, so characters walking out of view and back regroup nothing (unit test:
`regroupsTotal` unchanged); the bench reads no batcher counter. 150/48 batched: page 10.29 / 6.64 = 1.55×, busy
12.28 / 8.10 = 1.52×, since the 48 bench fell further than the 150. Medium not run (unverified on target hardware).

**61.9 after, for TOP's acceptance.** Bench readings on this host (TOP's own benches are TOP's to read). Crowd from
the same-hour runs above; held sets from 61.3's and 61.4's runs (low after 61.4, medium after 61.3, sets off from the
61.1 before at medium). GPU time was not read.

| Request | Acceptance line | Reading | Verdict |
|---|---|---|---|
| W18 | parts `draws` at most the distinct (part, level, material) in view, not 900 | after D1654 (skinned groups from two): 159 a pass at 150 (154 batches + 5 parts worn once), the crowd's 159 distinct parts; 61.9 read 221 | met (159 vs 159; was 900) |
| W18 | poses unchanged in screenshots | 61.7's near shots batched and `?skinBatching=off`: the same figures, pieces, colours and seams; poses differ only by clip time. Ghosting in motion not looked at | met for stills; motion unverified |
| W18 | CPU frame at 150 within 1.5× of the 48 bench | low, batched: page 11.70 / 7.90 ms = 1.48×; busy 13.97 / 9.70 = 1.44× (before: 2.8×). After D1654: page 10.29 / 6.64 = 1.55×, busy 12.28 / 8.10 = 1.52× (both benches cheaper, the 48 more) | met at 61.9 (1.48×); 1.52–1.55× after D1654 |
| W23 (1) | the fountain's view on medium within 3 ms of the same view without the sets | dense bench, fixed view, busy ms: low 20.1 with sets against 2.6 without (+17.5); medium 32.7 against 2.1 page ms without (+30.6, unverified on target hardware) | not met (+17.5 low, +30.6 medium) |
| W23 (2) | the flight with no frame over the interval + 10 ms (43.3 ms) on low and medium | sets on: low 24 of 1,362 profiled frames over, worst 155 ms; medium 46 of 530, worst 238 ms. Sets off: 0 over at low (after 61.4) and at medium (61.1) | not met (24 low, 46 medium; were 118 and 88) |

What is left of W23 is three's per-draw work on the shown rows (about 15–20 ms at low at the fixed view) and the
first render objects of arriving draws (D1651); the stats read (D1650) costs frames over the bound twice a second.

**The register's defaults (§8).** 1 (a late set fades in on its dither) and 2 (props nearest the heading load first)
were not built: both were 61.5's, dropped by Q10's rule (attaching was 1–2 % of the over-bound flight time). Phase
60's behaviour stands: a set attaches in the frame its model and buffer are ready, appearing at once inside its end
(`late`), in the order they become ready. 3 and 4 (every character animates every frame; every character in shadow
reach casts) are today's behaviour, unchanged.

## 12. Left out

- Compute skinning (T13).
- Morph targets on instanced characters (they stay alone).
- Animation at a lower rate for far characters (owner decision 3's alternative, if chosen, is its own item).
- Merging sets in stored data or across models.
- Moving model parsing off the page, if the profile shows it (a D-row, then its own item).
