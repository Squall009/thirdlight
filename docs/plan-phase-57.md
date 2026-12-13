# Plan — phase 57: swappable character parts on one rig

**Status: DONE + MERGED + DEPLOYED 2026-12-13 (8c80e749). APPROVED 2026-12-13 by the owner (§7b defaults stand; the shared skeleton an option, P5).** Written from a read of main `07fb56c0` (56 merged; fix
batches 3 and 4 run before this phase, roadmap items 16–17) and of the TOP Reborn client's request C1
(`~/projects/top-reborn-client/docs/engine-gap.md:517-563`, read only). The format and architecture questions (§7a)
go to the independent reviewer, the owner's delegate for them (register 2026-12-07); the owner answers only §7b.
Lean run rules apply when it is built (owner 2026-12-10): one `tools/gate.sh check` before the merge, no close review,
acceptance page or phase run. After it the work stops for the owner (register 2026-12-12).

## 1. Where this comes from

TOP Reborn (P0, milestone M1): a character is a body plus parts (head, hair, face, chest, gloves, boots, weapon), each
a skinned mesh in its own GLB, authored on the body type's skeleton. The server sends each character's look and
changes it whenever gear changes; a town shows a hundred or more at once. The client's converter already writes one
GLB per part plus animation-only GLBs (`engine-gap.md:560-562`). Until this lands the client can only show a few
looks baked offline into one mesh.

What it asks: a rig and a slot list on an object; parts bound to the rig's bones by name, no animation of their own;
one animator drives them all with no frame of lag between parts; scripts set, clear and read parts, the change shows
when loaded and never restarts the animator; prefabs name default parts; a part with bones the rig lacks gets a named,
documented result; sockets keep working; per part its materials, shadows on/off and LODs, the object's LOD switching
all parts together; one bone palette per character; a bench of 150 characters × 5 parts walking with different clips,
numbers stated in the answer.

Generic beyond TOP: character creators, dress-up, any game with visible equipment.

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| A model object draws one GLB instance; its clone gets its bones through `SkeletonUtils.clone` | `three-adapter/src/gltf-loader.ts:348-351` | The rig instance exists per object; parts bind to its bones |
| `SkeletonUtils.clone` gives **every** cloned skinned mesh its own `Skeleton` copy | `node_modules/three/examples/jsm/utils/SkeletonUtils.js:413-423` | Today a rig of three meshes already computes three palettes; one palette per character is new work, not a setting |
| three r187 WebGPU skinning updates a skeleton once a frame (keyed by skeleton), but reads `skeleton.boneMatrices` through `referenceBuffer('skeleton.boneMatrices')` at object scope, whose `Buffer.update()` returns true unconditionally: the bone buffer is **written per drawn mesh per pass**; with motion vectors on (`needsPreviousData`; low uses upscaling) a second buffer (`previousBoneMatrices`) is written too | `node_modules/three/build/three.tsl.js:24719-24749`, `:24824-24840`, `:24902-24930` | Sharing one `Skeleton` gives one palette computation, not one upload: five parts write five (or ten) buffers a character a pass. 57.0 measures what that costs at low with upscaling |
| `bones.length` is in the render object cache key | `node_modules/three/build/three.webgpu.js:6072-6074` | One palette size per rig means one shader variant per material across all its parts and characters (an argument for R3) |
| The animator pose is simulation state; the page plays it with one `AnimationMixer` per instance; the player is rebuilt only when the object's instance changes | `runtime/src/animator-system.ts:159-171`, `three-adapter/src/animator-player.ts:77-78`, `adapter-models.ts:139-157` | A part swap that keeps the rig instance never touches the animator or the mixer: no restart by construction |
| Clips of another file bind by bone name (`clipsFor` on the asset record, checked in content, loaded on first ask and held by the entity) | `project-model/src/content-assets.ts:87`, `content.ts:911-916`, `three-adapter/src/models.ts:1321-1337`, `commands/src/asset-options-ops.ts:9-12,69-72` | The marker for "a part of rig X" follows `clipsFor` field for field: `partFor` |
| Import caps skins (4 a file, 128 joints a skin); a file with no meshes is refused unless it is animation-only | `asset-pipeline/src/limits.ts:52-53`, `inspect.ts:405-427`, `inspect-glb-state.ts:146-158` | Part files pass as they are; a skeleton-only rig file is refused today |
| Asset metrics hold counts only, no joint names | `project-model/src/types-v2.ts:318-333` | A pure command cannot check a part's bones against its rig without a stored joint list (§7a R2) |
| Generated LODs skip skinned nodes, though a level only adds a new index list and keeps the vertex data | `backend/src/glb-lods.ts:7-15,189-190` | Skinned parts can get generated levels with their skin intact |
| A model's LODs are `THREE.LOD` groups the render graph keeps as data and switches with the shared rule; bones stay outside the cull groups | `three-adapter/src/pieces.ts:215-252`, `lod-switch.ts:36`, `render-graph.ts:534-560`, `shared/src/lod-level.ts:49` | One LOD switch per character, parts joining its levels, needs no second rule |
| The render graph takes an entity's subtree in with `show`/`hide` and treats any skinned subtree as animated | `render-graph.ts:440-481` | A part is one more `sub` under the entity's node |
| Skinned meshes are never batched, never static shadow casters, never faded, never decal or see-through targets | `batching.ts:163`, `shadow-casters.ts:73`, `part-fades.ts:54`, `projected-decals.ts:81`, `see-through.ts:664` | Each part is a draw per material per pass; 150 × 5 is 750 draws before shadows |
| Material swaps are simulation state read by the page each frame, and cross the worker in its frame | `runtime/src/entity-access.ts:268-283`, `three-adapter/src/adapter-frame.ts:73,440`, `game-host/src/sim-state.ts:274`, `sim-remote.ts:520` | Part slots travel the same road; no second channel |
| Script asset loads leave the step as requests; the host's answer comes back as recorded input of a later step | `runtime/src/asset-handles.ts:1-24,41` | At most 64 answers a frame: too narrow for a crowd's parts, so parts answer nothing back; a game preloads with `ctx.assets.load` |
| Sockets pose attachments on the rig in the simulation from rig data the closure ships | `runtime/src/sockets.ts:1-21,32`, `exporter/src/content-closure.ts:1288-1311` | Parts change nothing the simulation poses; sockets keep working; part files must stay out of the shipped rigs |
| The closure ships every asset id its roots name (strings scanned), and a model's material map | `project-model/src/catalog-dependencies.ts:56-84` | Slots named in components ship by themselves; parts a script names need a rule (§3e) |
| Export model rows are read as scenes load (`rowOf`, `findRow`) | `three-adapter/src/models.ts:157-167` | Parts load on first use from the build's own files; phase 55 (held) is not needed |
| Components are added last in the v4 registry so stored bytes do not move; prefabs list the components they carry | `project-model/src/scene-v3.ts:167`, `blocks.ts:755-772`, `content-prefabs.ts:89` | The add-only step for `parts` |
| The Inspector's descriptors have keyed maps with a key source and an entry bound, and asset pickers | `descriptor-components.ts:878-885`, `descriptor-content.ts:766` | The slot card needs no custom panel |
| Units at their ratchet: `createModelsRealization` 973 lines, `RuntimeInstance` 142 members, `buildContentClosureM3` 551, `startGamePage` 447 | `tools/size-ratchet.json:10,12,20,29` | Parts code goes in new modules; none of these grows |
| A skinned test figure is generated in code (a joint chain, an idle clip) | `tools/perf/village-assets.ts:390-399` | Test and bench part GLBs are generated, never stored in git (register 2026-12-12) |
| Nothing measures skinned characters drawn in a crowd (54.15 proved counts, not frames) | `docs/plan-phase-54.md:286,340-348` | 57.0 records a before; 57.11 the after |

## 3. The design

Foundations it sits on (design page §6 and its shared list): the one scene realizer and its models realization, the
render graph, the LOD rule (`lodLevelOf` / `pickLodLevel`), the content closure, the asset-load answer path, the
material mapping and swaps, the descriptor Inspector, the budget table and profiler (row 7). Nothing second is built:
no second loader, mixer, LOD rule, closure, picker or load channel.

### 3a. Data

- **`partFor`** on a model asset record: the rig asset this file is a part of (add-only, beside `clipsFor`; refused on
  a non-model, on itself, on a rig that is itself a part or clips-only). A part's own clips are ignored.
- **`skin`** in a skinned model version's import record: the joint names of each skin, in skin order (add-only;
  absent on files imported before, filled by a re-inspect on first need).
- **`parts`** component on an object that has `model` (the rig): `slots: { [slot]: { asset: string | null,
  castShadow?: false } }`. Slot names are the game's (`chest`, `boots`); any part of the rig fits any slot. Appended
  last in `V4_REGISTRY`; canonicalized field by field; an entry count bound defined once in project-model
  (`PARTS_MAX_SLOTS`, §7a R1). A prefab carries it like any component: its slots are the defaults.
- The rig is any skinned model, its body meshes drawn as now. A skeleton-only file (no mesh) is accepted as a model
  so one skeleton asset can be shared by several bodies: `partFor` names one rig, so bodies that are themselves parts
  of a skeleton asset share one wardrobe. A mesh-less rig's bones come from the file's skin if it has one, else from
  its nodes in file order with inverse binds from the rest pose; three builds no `Skeleton` for such a file, so
  `model-parts.ts` builds it.

### 3b. The bone check

A part's joints must all exist in the rig by name. At `setAssetOptions { partFor }` the command compares the stored
joint lists and refuses `part_bones_missing`, naming the first bones (up to 8) and the count. The bind pose is checked
where the bytes are: the closure build (Play and export) and the page's prepare apply the **common-transform rule**:
solve one matrix C with IBM_part[i] = IBM_rig[i]·C for every joint of the part, and put C in the part mesh's
`bindMatrix`, so a part exported with its whole bind moved, turned or scaled still fits. Only when no single C fits
every joint within a relative tolerance is it `part_bind_mismatch`, naming the worst bone, listed in Problems, and
that part is not drawn. Default for the open choice of the request: **refused, never silently reparented** (§7b Q2).

### 3c. One palette, parts bound to it

- **The shared skeleton is an option (owner 2026-12-13), never the only path.** A character's `model` component
  gains `skeleton?: 'shared'`; absent, its skinned meshes keep their own skeleton copies exactly as today (the same
  code runs). A character that wears parts uses the shared skeleton whatever the field says (parts bind to it). Any
  other skinned model, with its own separate skeleton, is placed in the same scene as before.
- A rig instance with the shared skeleton gets **one `THREE.Skeleton`** in the rig's bone order; its own skinned meshes are rebound to it
  (undoing the per-mesh copies of `SkeletonUtils.js:413`). For a rig with several skins the palette is the union of
  their joints, skin by skin in skin order, then joint order; a bone that has two different inverse binds inside the
  rig gets two entries. One palette size per rig keeps one shader variant per material (§2).
- A part is prepared once per (part asset, rig asset): its `JOINTS_0` remapped by name into the rig's palette order
  in a shared geometry, its common transform C solved (§3b) into its `bindMatrix`, its materials resolved as any
  model's. A part on a character is one `SkinnedMesh` per primitive sharing that geometry and material, bound to the
  character's skeleton. The part file's own bones are never cloned.
- The part goes under the entity's node as its own subtree (`render-graph.ts` `show` / `hide`); the rig instance,
  the animator player and its mixer stay as they are, so a swap keeps the pose and the normalized time.
- **One bounding sphere per character** (the rig's bind bounds joined with its parts', with a margin), given to every
  part mesh, so all parts are culled together and never one alone.
- Materials: the part asset's default mapping, then the object's `materials` component and run-time swaps by source
  material name, as for the rig's own meshes. Shadows per slot (`castShadow`).
- While a new part loads, the old part stays drawn and is replaced in one frame when the new one is ready (§7b Q1).
- Code: `three-adapter/src/model-parts.ts` (new); the realization reaches it through one call, with lines moved out
  of `createModelsRealization` first so the unit does not grow.

### 3d. LOD together

The render graph keys a switch on one `THREE.LOD` (`sw.lod`, `render-graph.ts:440-481`, `:534-560`). A character
gets **one `THREE.LOD`** over the rig and its worn parts: its level count is the max over the rig and the worn parts,
level k holds each one's level min(k, its levels − 1), its distances come from the rig asset's `lod` settings on the
character's sphere, and the cull size culls the whole character. A swap that changes the level count rebuilds that
LOD. 57.0 confirms the render graph does this with its one rule; if it cannot, the phase stops and goes back to the
reviewer. A part's levels are authored `_LOD<n>` nodes or generated ones (the `glb-lods.ts` skip lifted for skinned
nodes of assets with `partFor` only: same vertices and skin, new index lists; other skinned models are unchanged at
reimport).

### 3e. Run time, scripts, export

- **Simulation state**: the slot map per object, set from the component at load, changed by scripts. Slot writes
  live in entity access's written fields beside the material `swaps` (`runtime/src/entity-access.ts:680-700`), and
  share their digest (absent while nothing is written, so every other digest is unchanged), their save (saved as swaps
  are, in the components section's `fields`), their reset on a run restart and their road through the worker frame.
  `runtime/src/parts.ts` holds only the `ctx.parts` face and its validation.
- **`ctx.parts`**: `set(entityId, slot, assetId)`, `clear(entityId, slot)`, `get(entityId, slot)`,
  `slots(entityId)`, `setMany(batch)` for a crowd. `set` never blocks: `get` returns the new id at once; false and a
  play-log warning when refused (unknown object, no rig, not a part of this rig, bad slot name). Graph nodes for visual
  scripts.
- **Loading**: the page loads a set part on first use; there is no ready event and no answer back into the step (the
  asset answers' `MAX_FRAME_ASSET_ANSWERS` = 64, `asset-handles.ts:41`, would spread a 750-part crowd over about 12
  frames). A game that wants a part ready before it is worn preloads it with `ctx.assets.load(partId)` and reads the
  handle's state. A part that fails is named in the play log, in the realization's `failures()` and in
  `tl_game_observe`.
- **Export**: slots named in components ship by the scan; every part whose `partFor` names a shipped rig ships too
  (the closure's follow table, as material maps are followed), so a script may set any part of a shipped rig. Part
  files are left out of the shipped rigs. Parts are fetched and prepared on first use from the build's files and held
  while any object wears them.
- Network: no sync component. A game sets parts from its own messages; a pooled networked copy keeps its parts until
  set again.

## 4. Format additions (add-only; reviewed)

| # | What | Where | Version step |
|---|---|---|---|
| P1 | `partFor` on a model asset record | `content.assets`, manifest rows, the `.tlasset` sidecar | none: absent = not a part (as `clipsFor`) |
| P2 | `skin: [{ joints: string[] }]` on a skinned model version's import record | `content.assets[].versions[]` | none: absent = not recorded yet |
| P3 | `parts` component `{ slots }` | scenes and prefabs | none: appended last in `V4_REGISTRY`, every stored entity's canonical bytes unchanged |
| P5 | `skeleton?: 'shared'` on the `model` component (owner 2026-12-13) | scenes and prefabs | none: absent = today's per-mesh skeletons, canonical bytes unchanged; the canonicalizer keeps it field by field |
| P4 | A skeleton-only GLB (no mesh) accepted as a model, so one skeleton asset can serve several bodies; its bones from its skin, else its nodes in file order with rest-pose inverse binds | import inspection | none: a file refused before now passes; nothing stored changes |

## 5. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs. Tests use
real GLB files generated in code (a body and parts on one skeleton, from `village-assets.ts`'s figure builder moved
into a shared test-support module), real backends over HTTP and real workers; they assert counts and bytes, never
time.

| Item | Builds | Proven by |
|---|---|---|
| 57.0 | **Opening.** three.js check (assess only, against `three-upgrade-checklist.md`); `df` before and after; D-block reserved. §2 confirmed: the descriptor map's fit for slots; the render graph can hold one `THREE.LOD` per character over the rig and its parts with its one rule (§3d; if it cannot, stop and go back to the reviewer). **Before bench** at low, 720p with upscaling, 30 Hz cap, on the Iris Xe: (a) 150 one-mesh characters; (b) 150 × 5 separate skinned objects each with its own animator (today's only way to show five parts). Frame, GPU and main-thread times, draws, skeleton updates, and what the per-mesh, per-pass bone buffer writes (and the previous-bone buffer with motion vectors) cost there. Bench files under the cache folder. | the counts and the bench table in Results; recorded, never a gate |
| 57.1 | **Formats and commands** (P1–P3). `partFor` through every place `clipsFor` goes (record, canonical form, manifest rows, sidecar, editor projection); `skin` on import records; the `parts` component, canonicalizer, `PARTS_MAX_SLOTS`, prefab list. `setAssetOptions { partFor }` with the joint check; `parts` refused when a slot names an asset that is not a part of the object's rig. | unit over HTTP: a part with a bone the rig lacks refused `part_bones_missing` naming it; a part of another rig refused in a slot; canonical bytes of an existing scene unchanged; each field kept by the canonicalizer; undo restores the record |
| 57.2 | **Import** (P2, P4). The joint lists recorded by a pure reader beside `readModelRig` (`project-model/src/model-rig.ts`); skeleton-only rig files accepted (bones from the skin, else nodes in file order with rest-pose inverse binds); generated LODs for skinned nodes of assets with `partFor` only. | unit on real files: the recorded joints equal the file's skin; a skeleton-only file with a skin and one without (nodes only) both import, and the second's bones are its nodes in file order with inverse binds equal to the inverse rest pose; a file with nothing is still refused; a skinned part gets `_LOD1…` levels that keep `JOINTS_0`/`WEIGHTS_0` and the skin index, triangle counts falling by the ratios; a skinned model without `partFor` reimports byte for byte as before |
| 57.3 | **One palette** (§3c, first half). An option, not a change to every character: `model.skeleton: 'shared'` (P5), and every character wearing parts. Such a rig instance's skinned meshes on one `Skeleton` (several skins: the union in skin order, then joint order; a bone with two inverse binds two entries); a skeleton-only rig's `Skeleton` built by `model-parts.ts`; the per-(part, rig) prepare with the joint remap; the common transform C solved into the part's `bindMatrix`. | unit in Node with three: every skinned mesh of a rig instance of three meshes has the identical skeleton object (the per-frame update count is read on the real renderer in 57.11 and observe); a part whose joints are in another order skins a shared seam vertex to the same position as the body's after a posed clip (`applyBoneTransform`, within 1e-5 m); a part exported with a scaled or rotated bind skins the seam vertex to the body's position; a part whose binds no single C fits fails `part_bind_mismatch` naming the bone; a character without the option and without parts keeps one skeleton per skinned mesh as today (count), beside a shared one in the same scene |
| 57.4 | **Parts on a character** (§3c, rest). `model-parts.ts`: add and remove part meshes under the entity node, the one sphere, materials and swaps, `castShadow`, old part kept until the new one is ready, held and released with the asset. | unit: a swap mid-clip leaves the mixer's action time and the animator player unchanged (same object); 150 characters wearing one part share one geometry (count); 1,000 swaps return the ownership ledger to its start; every part mesh carries the character's sphere; a part with an unknown bone draws nothing and is listed in `failures()` |
| 57.5 | **LOD together** (§3d). One `THREE.LOD` per character: levels = max over the rig and worn parts, level k = each one's level min(k, its levels − 1), distances from the rig asset's `lod` settings on the character's sphere, rebuilt when a swap changes the level count; the cull size culls them all. | unit: the render graph holds one switch for a character of five parts; at a switch distance every part changes level in the same frame; a part with one level stays at it; wearing a part with more levels than the rig adds levels, taking it off removes them; a culled character draws no part |
| 57.6 | **Simulation and `ctx.parts`** (§3e). Slot writes in entity access's written fields beside `swaps` (digest, save, reset, worker frame shared); `parts.ts` with the `ctx.parts` face, validation and graph nodes; the page loads on first use; failures to the play log, `failures()` and observe; `ctx.assets.load(partId)` documented for preloading. | unit, real runtime and worker: a recorded run with swaps replays with equal digests; a save holds the slots as it holds swaps and a load wears them again; a restart returns the authored slots; 600 sets in one step (150 × 4) accepted; refusals named; a socket on the hand bone rides unchanged through a swap; no digest change for a scene without parts written |
| 57.7 | **Prefabs and spawns.** A prefab's slots as defaults; a linked placement's slot override; spawned and networked bulk-spawned copies start with the prefab's slots; a pooled copy keeps its own. | unit: 400 networked spawns of a prefab wear its parts (counts); an override survives a prefab edit of another slot |
| 57.8 | **Editor.** The Parts card (slot map, a picker listing only parts of the object's rig, the shadow toggle); the asset's "Part for" field beside "Clips for" with the joint refusal shown; parts drawn in the Scene view; a slot change is one undo. | unit on the session model: the picker lists the rig's parts only; a change sends one command and undo restores it; a pick on a part selects its object. Look **unverified** until the owner uses it |
| 57.9 | **MCP and observe.** `tl_docs` `component.parts` and `ctx.parts` from the generated reference; a `parts` section in `tl_game_observe`: characters with parts, parts drawn by level, loading, failed, skeleton updates and draws. | unit over MCP against a real backend: a slot set by `tl_command`, then observed in Play with the counts matching |
| 57.10 | **Export.** Parts of shipped rigs in the closure; part files out of the shipped rigs; the bind check in the closure build into Problems; first-use fetch from the build's files. | unit: an export holds every part of its rig and no rig rows for parts; a static server (backend stopped) answers one fetch of a part for 150 characters setting it (counted); the export scan unchanged |
| 57.11 | **The crowd bench** (C1 acceptance 4). 150 characters × 5 parts, clips walk and idle at random starts, at low, 720p, 30 Hz cap, Iris Xe, beside 57.0's (a) and (b); the bone buffer writes a frame counted with their main-thread and GPU share; skeleton updates a frame read on the real renderer; one picture opened to see a chest deforming with the body and no gap (acceptance 1). | the numbers in Results and the answer; the picture's read; never a gate |
| 57.12 | **Docs and answer.** Manual `features/animation.md` (parts), `features/assets.md` (Part for), `concepts/prefabs.md`; the generated reference; the design page's shared list gains the bone palette; the register row; `docs/requests/top-reborn-client-<date>.md` answering C1 with the bench numbers, stating that parts share geometry and material but are not instanced (750 draws for 150 × 5, before shadows), and the bind rule (one common transform from the body's bind allowed, else refused naming the bone). | the docs check |

## 6. How this phase is run

One branch `phase-57` from main after fix batch 4; merged after one `tools/gate.sh check` (lean run). No file passes
2,000 lines and no ratchet unit grows (§2 last rows): parts code lives in `model-parts.ts` (three-adapter),
`parts.ts` (runtime, reached through the existing entity access, so `RuntimeInstance` gains no member) and
`closure-parts.ts` (exporter). Bench files are generated into the cache folder and deleted at the close.

**Estimate** (agent time, unmeasured): 45–70 h. Largest: 57.3, 57.4, 57.6. Gate time: about six checks. Disk: the
bench's files are a few MB.

## 7. Questions

### 7a. For the independent reviewer (format and architecture; its verdict is followed)

1. **R1 — the data shape.** Default: a `parts` component on the rig object plus `partFor` on the part's asset
   record, the slot names free, `PARTS_MAX_SLOTS` = 32 as an engine limit on the component's size (draws a character
   costs, not a sample's count). Alternative: slots as a field on `model`; or slot names declared on the rig asset.
2. **R2 — where the bone check reads.** Default: joint names stored at import (P2) so the command stays pure; bind
   poses compared where the bytes are (closure build, page prepare), not stored. Alternative: store each joint's
   inverse bind matrix too (about 8 KB of JSON a part version) and check everything in the command.
3. **R3 — one palette by rebinding** (changed by the reviewer). One `Skeleton` per rig instance in the rig's palette
   order (several skins: union in skin order, then joint order; a bone with two inverse binds gets two entries), each
   part's `JOINTS_0` remapped once per (part, rig). The bind rule is the common transform: one matrix C with
   IBM_part[i] = IBM_rig[i]·C for all joints, put in the part mesh's `bindMatrix`; `part_bind_mismatch` only when no
   single C fits, at a relative tolerance. One palette size per rig also keeps one shader variant per material
   (`bones.length` in the render object cache key, §2).
4. **R4 — parts as simulation state** (changed by the reviewer). Slot writes in entity access's written fields beside
   `swaps`, sharing their digest, save, reset and worker frame. No ready event and no answer back into the step (64
   answers a frame would spread a crowd over about 12 frames); games preload with `ctx.assets.load(partId)`; failures
   go to the play log, `failures()` and observe.
5. **R5 — the skinning cost path** (changed by the reviewer). three's vertex skinning per pass, with its bone buffer
   written per drawn mesh per pass (and the previous-bone buffer with motion vectors), as a known cost. No shared
   bone buffer node in this phase; 57.11 reports the write count and its main-thread and GPU share; a shared bone
   buffer or instanced skinning is noted for later (§10).

Reviewed 2026-12-12 by the independent reviewer: R1, R2 accepted; R3–R5 changed as above.

### 7b. For the owner (what he would notice in a game; the default stands if unanswered)

1. **While a new part loads.** Default: the character keeps its old part, then wears the new one in one frame; no
   bare slot, no pop of the whole character.
2. **A part with a bone the body lacks.** Default: refused when it is linked to the body, with a message naming the
   bones; it never shows half-stiff in a game.
3. **Shadows of parts.** Default: every part casts a shadow; a slot can turn it off (small parts, to save time).
4. **What the export carries.** Default: every part made for a body the game uses ships with the game, so the
   server may dress anyone in anything; the export grows by the wardrobe's size.
5. **If 150 dressed characters miss 30 Hz on the Iris Xe at low.** Default: the numbers go in the answer to TOP and
   a crowd-drawing phase (instanced parts) is noted for later; this phase does not lower quality on its own.

## 8. Risks

- **Bone uploads per part.** three r187 writes the bone buffer per drawn mesh per pass (`referenceBuffer(
  'skeleton.boneMatrices')` at object scope; `Buffer.update()` returns true unconditionally), plus `previousBoneMatrices`
  when motion vectors are on (`needsPreviousData`; low uses upscaling): five parts are five or ten writes a character
  a pass. 57.0 measures its cost at low with upscaling; 57.11 reports it; the fix is noted for later (§10).
- **Draw count.** 750 skinned draws plus shadow passes, none batched; the floor GPU may not hold 30 Hz. Recorded,
  not gated; LOD cull and per-slot shadows are the levers this phase gives.
- **Converter output.** A part whose whole bind is moved, turned or scaled from the body's still fits (one common
  transform); a part whose joints differ from the body's in different ways is refused; the answer to TOP says so
  plainly, with the bone named.
- **Bounds.** A long weapon swung far from the body could leave the shared sphere; the margin covers the bind bounds
  of all parts, and a part past it is still culled with the character, never alone.
- **Root motion and large clips.** A clip that carries the character far from its bind pose (root motion, a long
  leap or roll) can leave the bind-pose sphere, and the whole character is culled while still on screen. The margin
  covers ordinary clips; a clip past it is named in the answer, and a sphere that follows the root bone is the fix.
- **A third shipping rule.** Following from a shipped rig back to every asset whose `partFor` names it is a new,
  reverse follow beside the string scan and the material maps; it can ship more than a game uses (§7b Q4).
- **Leaks on swaps.** Thousands of swaps in a long session: 57.4 counts the ledger back to its start.
- **Ratchet units.** Four large units sit on today's paths; growing any fails the build, so new modules come first.

## 9. Decision log

- 2026-12-12 (lead): plan drafted from the read in §2; C1 only; lean run rules; stops for the owner after it.
- 2026-12-12 (reviewer): reviewed 2026-12-12 by the independent reviewer: R1, R2 accepted; R3–R5 changed as above
  (§7a). Applied: r187's per-mesh bone writes as fact; the common-transform bind rule; the palette for several skins;
  skeleton-only rigs defined; slots in entity access's written fields and saved; no ready event; no shared bone buffer
  node; the one `THREE.LOD` mechanism; generated skinned LODs for parts only; the part preview moved to §10.

- 2026-12-13 (owner): the shared skeleton is an option (`model.skeleton: 'shared'`, P5), off by default; today's
  per-mesh skeletons stay the default path and run unchanged; separate-skeleton skinned models keep working beside
  shared ones in one scene; parts always use the shared one. §7b answers pending.
- 2026-12-13 (owner): plan APPROVED; all five §7b defaults stand; build it.
- 57.0: the before bench runs on staging with `scene-shots` (its meter needs a voxel world: the bench project has an empty one) and a new `crowd` placer; no ground, so the frame is the characters, sky and post.
- 57.0: (b) uses five 264-triangle figures so its triangles equal (a)'s: the difference is meshes, skeletons and mixers, not geometry.
- 57.1: `setAssetOptions { partFor }` refuses `field_value` ("reimport it") when the part or rig version has no recorded `skin`, instead of reading the file again in a command.
- 57.1: `MODEL_MAX_SKINS`/`MODEL_MAX_SKIN_JOINTS` moved to project-model's limits (the format owns them); asset-pipeline re-exports them through `@thirdlight/project-model/limits`.
- 57.1: the skinned figure builder moved from `tools/perf/village-assets.ts` to `tests/support/skinned-figures.ts` (chain names, part ranges, skin order); `VILLAGE_VERSION` 3 so the cached village is made again.
- 57.1: a slot's `asset` is required and nullable (an empty slot is `null`); `castShadow` is stored only when false; a worn part's `partFor` cannot be cleared (the slot check refuses it).
- 57.2: `skin` comes from the inspection proposal (asset-pipeline reads it through the new `@thirdlight/project-model/model-rig` value subpath, its own commit); each publish path copies it; an MCP agent passes the proposal's `skin` as it does `metrics`.
- 57.2: a model import header cached before skins were recorded (no `skin` list) is inspected again once; a model header now always holds the list (empty: no bones).
- 57.2: a skeleton-only file is any mesh-less file with at least one node (bones alone, or with clips); its bones over 128 are refused by the skin joint cap; an unreadable inverse bind accessor (compressed) leaves the joints recorded and the binds to the page.
- 57.2: a part's generated levels share the import cache key of the same file's unskinned conversion (`convertedFrom` unchanged); a `partFor` change does not remake levels until the next reimport.
- 57.3: the option reaches the realization as `modelShared`: a model with `skeleton: 'shared'` or any object carrying `parts` (every slot empty too, so a first part never makes the rig again).
- 57.3: palette entries are (bone, inverse bind within `PART_BIND_TOLERANCE` = 1e-3 relative); a mesh off palette order draws a geometry copy made once per (geometry, joint map), freed with the geometry.
- 57.3: C is solved from the part's first joint (each palette entry of its name tried) and checked on every joint; each part mesh gets its own C.
- 57.3: the loader marks each skinned mesh's skin index and reads a skeleton file's skins (`LoadedGlb.skins`); `fileRoot()` gives a part's parsed hierarchy, so its bones are never cloned.
- 57.3: a part file's unskinned meshes are not worn; a part with no skinned mesh is refused `part_not_skinned`.
- 57.3: the role-controller attach moved out of `createModelsRealization` (971 → 939 lines) to make room for the parts call.
- 57.4: worn parts hang in a `parts` group under the rig instance's root (not beside it): they come and go with the rig, and their mapping goes on after the rig's, whose apply walks the instance.
- 57.4: the realization's road is `setParts(entityId, slots)` and `partsCounters()` (57.6 drives it); a rig attached before it had slots is shared then.
- 57.4: a new part that cannot be worn takes the old one off (the slot draws nothing); a slot naming another rig's part fails `part_not_for_rig` at the page.
- 57.4: the one sphere goes on the body's skinned meshes too, `CHARACTER_SPHERE_MARGIN` = 0.25 of its radius; the shared material copies moved out of `createModelsRealization` (939 → 926).
- 57.5: `character-lod.ts`; every parts holder gets the one LOD (one level when nothing has more), made again whenever a part comes, goes or changes; the rig's skinned meshes leave its file's LOD groups (a group left drawing nothing goes, the bones it held put back in place).
- 57.5: switch points use the bind-pose radius of rig and parts (the margin is for the cull sphere only); a part's levels are its file's `_LOD<n>` pieces; a one-level member is drawn by copies (same geometry, material, skeleton) at the coarser levels.
- 57.6: the written slots live in `RuntimeParts` (`runtime/src/parts.ts`) owned by entity access (`access.parts`), so `RuntimeInstance` gains no member; they reach the renderer as `WrittenVisuals.parts` (a revision and the written map), over the worker frame as `parts`.
- 57.6: `parts.slots` is script-writable too (`ctx.entity(id).set('parts', { slots: { slot: { asset, castShadow? } | null } })`, queued as any set, null back to authored); `ctx.parts` writes apply at once; the script access pin moved.
- 57.6: the runtime checks parts against `partRigs` (part → rig) in the snapshot, built by the page from the build's model rows' `partFor`; without the table every part is refused (as swaps without `materialIds`).
- 57.6: the page's `PartWritesSync` hands a changed object authored-then-written slots; part failures go once to the play's problems (`partProblem`), with `parts` in the adapter diagnostics and `tl_game_observe` (failures, at most 16 listed); 57.9 widens that section.
- 57.7: prefabs, spawns and pools needed no new path: a copy's document carries the prefab's `parts` (the page realizes spawned copies from it), a linked override is the slot's own path (`components/parts/slots/<slot>/asset`), and a pooled copy is switched off, not removed, so its written slots stay.
- 57.8: the slot picker asks the index for `partFor: <rig>` (a new `queryIndex` filter over the rig's referrers), from the descriptor's `partOfModel` on the slot's asset field; a new slot starts empty (`asset: null`), never at the first model.
- 57.8: a slot edit alone is worn in place in the Scene view (`partsOnlyChange`, the rig, its pose and animator kept); any other change makes the object again as before. The model card's Skeleton field is the descriptor's (57.1), no custom panel.
- 57.8: "Part for" shows the backend's refusal beside the field (`part_bones_missing`: the bones named); no editor-side bone read.
- 57.9: the observe `parts` block gains `drawnByLevel`, `culled`, `skeletonUpdates`, `draws`, read from each character's one LOD at the level the render graph attached (before the view's frustum culling); `partsDiagnostics` composes the block for the diagnostics and the observation alike.
- 57.9: the MCP test's page is the build's rows and files realized in Node and answering the relay through the stub editor (no browser): `tl_command` → `tl_play_start` → `tl_game_observe` over the real backend and MCP handler.
- 57.9: `tl_content_query` index takes `partFor` (the editor picker's filter); the generated reference was regenerated (component.parts, ctx.parts).
- 57.10: the rig → parts follow is in the captured view (`captureContentViewV3`, beside the loadable include), so Play and the export ship the same parts; `closure-parts.ts` holds the build's bind check, cached by the two files' digests (4,096 pairs kept).
- 57.10: the bind rule moved to project-model (`part-binds.ts`: `solvePartBind`, `partBindProblem`, `PART_BIND_TOLERANCE`); the page's prepare calls it, so the build and the page apply one rule.
- 57.11: the bench's parts variant is a skeleton-only rig and five parts that are spans of one chain (no body under them), so its triangles equal (a)'s and (b)'s; the tally's `writeBuffer` by size times the call itself (bone buffers are the 1,408 B writes).
- 57.12: no new register row: the owner's 2026-12-13 rows already hold the option and the defaults, and 57.11's result is the Q5 default applied.
- 57.7: fixed the v4 content check refusing `partFor` (and `clipsFor`) whenever the assets were unchanged (an `else` meant for v3 also ran on v4): `createPrefab` in a project with a part was refused.

## Progress

| Item | State |
|---|---|
| 57.0 | done — three r187 latest (nothing to assess), D1400–D1449 reserved, §2 confirmed, before bench (a)/(b) in Results, f0ba84ae7 |
| 57.1 | done — `partFor`, `skin`, `parts`, `model.skeleton`; `part_bones_missing`; slot rig check; 4 HTTP + 6 unit tests, 6040c04ff |
| 57.2 | done — `readModelSkins`; proposals and every publish path carry `skin`; skeleton-only GLBs import; part LODs keep the skin; 6 tests, 456396056 |
| 57.3 | done — `model.skeleton: 'shared'` and parts holders on one `Skeleton` (union palette), part prepare with joint remap and common C; 8 tests, 9ca7b56f6 |
| 57.4 | done — `character-parts.ts`: worn parts on the rig's skeleton, shared geometry, one sphere, materials, `castShadow`, old part kept while loading, holders; 6 tests, 6b901b722 |
| 57.5 | done — `character-lod.ts`: one `THREE.LOD` per character (levels = max, level k = min(k, n − 1)), rig `lod` settings on its radius, cull culls all; 4 tests; frames on the renderer unverified (57.11), d81113af7 |
| 57.6 | done — `ctx.parts` (set, clear, get, slots, setMany; graph nodes), slots in entity access's written fields (digest, save, reset, worker frame), page sync, failures to problems/observe; 3 tests (page+worker), 0ef3e44ed |
| 57.7 | done — prefab slots as defaults, slot overrides survive prefab edits, spawned/networked/pooled copies wear their slots (no new path); v4 `partFor`/`clipsFor` check fix; 2 tests (runtime+page, HTTP), 00292e38f |
| 57.8 | done — slot picker of the rig's parts only (`queryIndex partFor`), empty new slot, "Part for" field with the refusal shown, slot edits worn in place in the Scene view, picks on parts select the object; 4 tests (HTTP + Node); look unverified, 3f6f4b27f |
| 57.9 | done — `tl_docs` component.parts/ctx.parts (reference regenerated), observe `parts` with drawnByLevel, culled, skeletonUpdates, draws; index `partFor` over MCP; 2 tests (MCP + real backend), b9cfc5e6e |
| 57.10 | done — every part of a shipped rig ships (captured view), parts out of the simulation's rigs, the bind check (`part-binds.ts`, one rule with the page) into export warnings and Play Problems; static serve: 150 wearers, 1 fetch; 3 tests, 7ebf40d64 |
| 57.11 | done — 150 × 5 parts at low/720p/30 Hz: median 33.3 ms, page 11.6 ms (b: 18.7), poses 1.8 ms, 1,504 draws, 150 skeleton updates, 2,250 bone writes; no seam gap seen; 42120aa81 |
| 57.12 | done — manual (animation: parts and the shared skeleton option; assets: Part for; prefabs), reference current, design page §6 gains the bone palette, register unchanged (owner rows stand), answer `requests/top-reborn-client-2026-12-13.md`; ee8807d02 |

## Results

### 57.0 — opening (2026-12-13)

- **three.js**: pinned 0.187.0; `npm view three` newest 0.187.0 (2026-10-30): nothing to assess against
  `three-upgrade-checklist.md`, no update. `df -h /`: 30 G free before and after.
- **D-block**: D1400–D1449 reserved for `phase-57` in `docs/audit-2026-09-22.md`.
- **§2 confirmed.** The descriptor `map` (`descriptor-components.ts:889`: `keyFormat`, `maxEntries`, an `obj` value
  with a `ref` and a `bool`) holds the slot card as is. The render graph takes any `THREE.LOD` in a shown subtree as
  one switch (`render-graph.ts:760-771`): every level's object is walked with its gate, so a level group holding
  the rig's meshes and each worn part's level is switched by `pickLodLevel` on the one `sw.lod` (`:558`); a level
  group is watched (`watch`, `:836`), so a part mesh added into a level later is taken in under that level's gate;
  a change of level count is a `hide` + `show` of the LOD subtree. One `THREE.LOD` per character fits the one rule.
- **Before bench** (this host's Iris Xe, the floor GPU, a shared box: a baseline, not a gate). `run.mjs crowd place`
  (new, `tools/voxel-bench/crowd-cli.ts`: a folder project on staging under the cache folder, an empty voxel world,
  removed whole after) measured by `run.mjs scene-shots --measure --pass-tally 30` at low, 1280×720 (drawn 853×480,
  TAAU), the 30 Hz cap, vsync. Generated figures: (a) 150 one-mesh characters (1,320 triangles, 22 joints, idle
  clip at random starts); (b) 150 × 5 separate skinned objects, each its own animator (five 264-triangle figures on
  the same chain: the same 396,015 triangles a frame as (a)).

| | (a) 150 × 1 | (b) 150 × 5 |
|---|---|---|
| Presented frame median / p90 / worst (ms) | 33.3 / 34.4 / 36.3 | 33.2 / 35.6 / 47.5 |
| Page thread ms a frame (all) | 4.69 | 18.74 |
| — animation poses (mixers, skeletons) | 1.91 | 7.31 |
| — draw submit (scene pass) | 1.42 | 5.72 |
| — key light shadow map (submit) | 1.12 | 5.31 |
| Simulation thread ms a frame | 0.22 | 0.80 |
| GPU frame (measure, ballast) ms; shadows; post | 4.35; 0.76; 1.28 | 9.37; 2.51; 1.89 |
| Draws a frame (scene + shadow) | 304 (151 + 150) | 1,504 (751 + 750) |
| Skinned meshes = skeleton updates a frame | 150 | 750 |
| `writeBuffer` calls / bytes a frame | 451 / 634 kB | 2,251 / 3.17 MB |

  The buffer writes are three a skinned mesh a frame (the bone buffer for the shadow pass and the scene pass, and
  the previous bones for the motion vectors TAAU needs), ~1.4 kB each (22 bones): five meshes a character are five
  times the uploads, the submit and the poses. (b) still holds 30 Hz at the median but its page thread takes 56 % of
  the frame and its tail misses. The pass tally's GPU (4.2–5.7 ms) and the ballast measure differ; both kept.

### 57.11 — the crowd bench (2026-12-13)

- Run as 57.0's: `run.mjs crowd place --variant parts` (new variant: a skeleton-only 22-joint rig with clips idle and
  walk; five parts, boots, legs, chest, shoulders, head, each a span of the chain, together (a)'s 1,320 triangles; 150
  objects each with `parts` and an animator, half walking and half idle, random starts), measured by `scene-shots
  --measure --pass-tally 30` at low, 1280×720 (drawn 853×480, TAAU), 30 Hz cap, vsync, on staging; the project removed
  after. The pass tally now also counts `writeBuffer` calls by size with the page-thread ms inside them.

| | (a) 150 × 1 | (b) 150 × 5 objects | (c) 150 × 5 parts |
|---|---|---|---|
| Presented frame median / p90 / worst (ms) | 33.3 / 34.4 / 36.3 | 33.2 / 35.6 / 47.5 | 33.3 / 35.5 / 57.8 |
| Page thread ms a frame (all) | 4.69 | 18.74 | 11.61 |
| — animation poses (mixers, skeletons) | 1.91 | 7.31 | 1.82 |
| — draw submit (scene pass) | 1.42 | 5.72 | 5.65 |
| — key light shadow map (submit) | 1.12 | 5.31 | 3.70 |
| Simulation thread ms a frame | 0.22 | 0.80 | 0.17 |
| GPU frame (measure, ballast) ms; shadows; post | 4.35; 0.76; 1.28 | 9.37; 2.51; 1.89 | 7.34; 2.99; 1.20 |
| Draws a frame (scene + shadow) | 304 (151 + 150) | 1,504 (751 + 750) | 1,504 (751 + 750) |
| Skeleton updates a frame | 150 | 750 | 150 (750 part meshes) |
| `writeBuffer` calls / bytes a frame | 451 / 634 kB | 2,251 / 3.17 MB | 2,251 / 3.17 MB |
| — bone buffers (1,408 B) / page ms inside them | — | — | 2,250 / 0.95 |

  Skeleton updates are the page's parts counter (`skeletonUpdates`, distinct skeletons of the drawn characters, read
  live in the WebGPU Play); the poses span fell to (a)'s, which agrees. The bone buffer is still written per part
  mesh per pass (scene, shadow, previous bones for TAAU): 750 × 3, as R5 said; one shared skeleton saves the pose
  work, not the uploads. 30 Hz holds at the median; the tail misses (p90 35.5 ms, one 57.8 ms frame), the page thread
  is 35 % of the frame, draws and their submit are (b)'s: a crowd-drawing phase is noted for after (roadmap). The GPU
  measure is noisy on this shared box (pass tally GPU 4.03 ms); both kept.
- **Picture** (one still, the camera 2.2 m in front of the front row, `crowd camera --near`): the five parts read as
  five colour bands on each figure; figures bent by their clips (walk and idle at different phases) bend through the
  seams, and no seam shows a gap, crack or step: the sky never shows through between chest and legs or chest and
  shoulders, the outline runs on across each band. What it does not show: these parts meet ring to ring on one
  chain; a chest worn over a body mesh (a garment over skin) is not in this bench. The base colours read paler than
  set (the head grey, not skin); the frame is soft from the 853×480 upscale.

## 10. Left out, noted for later

- Many NPCs reusing one animation: characters sharing one pose (one skeleton or baked animation for a crowd),
  beyond one skeleton per character (owner 2026-12-13 named large NPC crowds as the shared skeleton's use).

- A shared bone buffer or instanced skinning (one part drawn across many characters), with a
  `three-upgrade-checklist.md` entry for the three hooks it needs; compute skinning once a frame for all passes (R5;
  a crowd phase if 57.11 asks for it).
- A part previewed on its rig in the asset preview.
- Animation at a lower rate for far characters.
- Per-slot material overrides beyond the object's mapping; morph targets on parts driven by the rig's animator.
- A sync component for looks (`netParts`) when engine-hosted multiplayer arrives (plan 54 §10 M2).
- Parts fetched from outside the build (worlds and content on demand, phase 55, held by the owner).
