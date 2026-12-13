# Thirdlight → TOP Reborn Client: answer to C1 (2026-12-13)

The engine's answer to the client's `docs/engine-gap.md` row C1 (characters built from skinned parts on one
skeleton, swapped at run time). Built in phase 57 (`docs/plan-phase-57.md`, branch `phase-57`; merged into main and
deployed after its check). Thirdlight never edits the client's repo; the client updates its own table after its own
check. Every item has unit tests (real GLB files generated in code, real backends over HTTP, real workers); nothing
below was run in the client's project, so "unverified" marks what only a browser or your files show.

## C1 — built: check, then close

**Shape.** A character is an object with a `model` (the **rig**: any skinned model, or a skeleton-only GLB that
several bodies can share) and a **`parts`** component: `slots: {<slot>: {asset: <part assetId> | null,
castShadow?: false}}`. Slot names are yours (`chest`, `boots`: a letter, then letters, digits or `_`); at most 32 a
character; any part of the rig fits any slot. A part is a model asset marked **part for rig of** the rig
(`setAssetOptions {assetId, partFor: rigAssetId | null}`). Its bones bind to the rig's by name; its own clips are
ignored; the rig's animator moves every part in the same frame (one skeleton a character: no frame of lag).

**The bind rule (your converter's output).** Every bone a part is skinned to must exist in the rig, else marking it
is refused `part_bones_missing`, naming the first bones (up to 8) and the count; it is never reparented to a nearest
bone. A part's inverse binds may differ from the rig's by **one common transform** (the whole bind moved, turned or
scaled): it is fitted. Where no single transform fits every joint (relative tolerance 1e-3) the part is
`part_bind_mismatch`, naming the worst bone: in Problems at the Play and export build, in the play log, and not
drawn. Joint names are recorded at import: a part or rig imported before this phase is refused until imported again.

**The API.**
- Scripts: `ctx.parts.set(entityId, slot, assetId)`, `.clear(entityId, slot)`, `.get(entityId, slot)`,
  `.slots(entityId)`, `.setMany([{entityId, slot, assetId | null}])` (a crowd in one step; returns the count
  accepted). Not `ctx.parts(id).set(…)` as the request sketched: one face, the object named in each call. A refused
  write returns false with a play-log warning. `ctx.entity(id).set('parts', {slots: {…}})` writes too. Visual
  scripts: Wear part, Take off part, Part worn.
- Never blocks: `get` returns the new id at once; the page loads the part on first use, keeps the old part drawn
  until the new one is ready, then swaps in one frame; the animator never restarts. No ready event comes back into
  the step: preload with `ctx.assets.load(partId)` and read the handle's state when a swap must show the next frame.
- `model.skeleton: 'shared'` (off by default) puts a model's own skinned meshes on one skeleton without parts;
  characters wearing parts always use one. Today's skinned models are unchanged.
- Slots are simulation state: replays, saves and the run digest carry them; a restart returns the authored slots.
  No network sync component: set parts from your own messages.
- Prefabs: their slots are each copy's defaults; a copy's slot override survives prefab edits of other slots;
  spawned, networked and pooled copies wear the prefab's slots.
- LOD and culling: one level switch over the rig and its parts (levels = the most any of them has; level k = each
  one's level k or its last), at the rig asset's `lod` switch points, and one cull sphere a character (bind bounds
  plus a quarter of its radius): parts change level and are culled together, never alone.
- Per slot: shadows off (`castShadow: false`); materials by the part's own mapping, then the object's `materials`
  and run-time swaps. Sockets keep working on the rig's bones.
- Export: every part whose `partFor` names a shipped rig ships; a part is fetched once from the build on first use
  (150 wearers: one fetch).
- `tl_game_observe` → `parts`: characters, worn, drawnByLevel, loading, culled, skeletonUpdates, draws, failures.
- Manual: `features/animation#character-parts`, `features/assets#character-parts-part-for`, `concepts/prefabs`.

**The bench (acceptance 4).** This host's Iris Xe (the engine's floor GPU; a shared box, so a baseline), low tier,
1280×720 drawn at 853×480 with TAAU upscaling, 30 Hz cap. Generated figures on one 22-joint chain, 1,320 triangles a
character in each variant, clips at random starts; (c) half walking, half idle.

| | (a) 150 × 1 mesh | (b) 150 × 5 separate objects | (c) 150 × 5 parts on one rig |
|---|---|---|---|
| Frame median / p90 / worst (ms) | 33.3 / 34.4 / 36.3 | 33.2 / 35.6 / 47.5 | 33.3 / 35.5 / 57.8 |
| Page thread ms a frame | 4.69 | 18.74 | 11.61 |
| — animation poses | 1.91 | 7.31 | 1.82 |
| GPU frame ms | 4.35 | 9.37 | 7.34 |
| Draws (scene + shadow) | 304 | 1,504 | 1,504 |
| Skeleton updates a frame | 150 | 750 | 150 |
| Bone buffer writes a frame | 450 | 2,250 | 2,250 (0.95 ms page thread) |

30 Hz holds at the median; the tail misses (p90 35.5 ms). One skeleton a character brings the pose work back to a
single mesh's, but **parts share geometry and material and are not instanced**: each worn part is a skinned draw per
material per pass, 750 draws for 150 × 5 before shadows (1,504 with them), and three r187 uploads the bone buffer per
part mesh per pass. The request's "a part's draw stays instanceable across objects" is not met: instanced parts, a
shared bone buffer and skinning once a frame for all passes are noted for a later crowd-drawing phase. Turn shadows
off on small slots and use the rig's LOD and cull size to keep a town's cost down.

**Acceptance.**
1. Unit: a seam vertex shared by a part and the body skins to the same place after a posed clip (within 1e-5 m),
   also for a part exported with a scaled or rotated bind. Picture (bench, one still): five parts on a skeleton-only
   rig, bent by walk and idle, show no gap at any seam. **Unverified:** your case as written, a chest worn over a body
   mesh with clips, in a browser.
2. Unit: a swap mid-clip leaves the mixer's action time and the animator player unchanged. **Unverified** in a
   browser.
3. Unit: `clear` empties the slot; an unknown bone is refused `part_bones_missing` naming it, and a part worn without
   being marked draws nothing and is named (`part_not_for_rig`).
4. The table above; `tl_game_observe` shows the draws and skeleton updates.

**Limits.** A clip that carries a character far from its bind pose (root motion, a long leap) can leave the cull
sphere and be culled while on screen. Parts come from the build only (no world-on-demand fetch, N9, held). No
per-slot material overrides beyond the object's mapping; no morph targets on parts driven by the rig.
