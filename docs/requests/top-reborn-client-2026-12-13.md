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

---

# Fix batch 5: U11, U12, U13, the U2 note, D1 and the export's ground

Built on the engine's branch `fixes-5` (`docs/briefs/fixes-5.md`), to be merged into main and deployed after its check.
Each fix has unit tests at the host, input or renderer boundary; nothing below was run in your project, so
"unverified" marks what only your browser runs show.

## U11 — built: check, then close

The host reads the UI's menu edges (pad, keys, and the relayed presses of `tl_input_exercise` / play-tests) every
host frame, and drops them while no document has the focus: a press belongs to what had the focus when it went
down. Before, they were read only while a document was focused, so a walk's stick edges queued (relayed) or the
pad's held state went stale (physical), and the first B after a walk landed late or was lost.

**Timing:** `onCancel` is raised in the step **after** the press (a relayed edge reaches the UI at the host frame
after its step, as a key's does), not in the press's own step as the request asked. It is every time: the unit
test is your acceptance (20 B presses, each after a stick walk, give 20 `onCancel` events, each one step after its
press). Your `ctx.input.pressed('cancel')` fallback sees the press one step earlier than the event.
**Unverified:** a real pad in your exported game.

## U12 — built: check, then close

An A (or any `ui`-map submit) already held when a document opens and focuses a button does not click it; the next
press after the release clicks once. Tests: your acceptance (A held 10 steps, a modal shown and focused at step 2:
no click; a later press: one), on the virtual (relayed) pad and the physical pad. U1's `withoutConfirm` (a confirm the
UI used kept from the game's actions until released) stays: this is its mirror. Your 0.25 s drop in `@lib/topnpc`
can go. **Unverified:** the 150 ms hold in your exported game.

## U13 — built: check, then close

A text field gives the keyboard back to the game: after an `input` widget's Enter or Escape blur (the focus going
nowhere), a keyboard, pad or script (`ctx.ui.focus`) move of the UI focus away from a typing field, or the focused
field removed or hidden, the game canvas takes the page's focus, so bound keys work the next step without a click.
A pointer hovering another widget does not take the focus from a field you are typing in. Test: type, Enter, then a
key bound to a gameplay action is pressed the next step with no click (also after a script focus move and the
document hidden). This also covers the chat note under U12: Enter sends, and the next Enter reaches your binding.
**Unverified:** your chat line and login form in the browser.

## U2 note — built: check, then close

`{action:look_x}` in a UI text names the stick on a pad: "Right stick" (your acceptance "Right stick Camera"); on
keyboard and mouse it stays "Mouse X". The bindings, the controls screen and `ctx.input.glyph('look_x')` keep the
axis ("Right stick X"), so the director's strip of " X" / " Y" is still needed only where you build hints from
`ctx.input.glyph`; with `{action:…}` it is not. Test over the host (Mouse X, then Right stick after a pad use).

## D1 — not reproduced in Play; the diagnostic you asked for is built

**Built:** `tl_diagnostics` → `renderer.projectedDecals` gains `marking`, `markingNothing` and `reach` (each decal,
those marking nothing first, up to 64): `id` (`#<handle>` for a spawned one), `handle`, `on` (the object it sticks
to), `receivers` `{voxel, instances, meshes}` (visible surfaces that take decals whose bounds meet the decal's box
in a decal layer it marks: voxel chunk and kit-piece draws, instance sets, other meshes such as boxes) and `reason`
when it marks nothing:
- `no_receiver_in_box`: nothing that takes decals stands in its box (wrong height, or the ground not streamed in);
- `receiver_not_in_layers`: something does, but in no layer it marks (a skinned mesh is in none);
- `page_layer_empty`: no image or value to mark with, or an image layer the bound pages lack;
- `image_not_arrived` / `unplaced`: not drawn yet (its albedo on its way) / its images on another page array.
It is read on demand when diagnostics are asked for, with the same bounds and layer test a draw uses; it counts
receivers, not pixels (a receiver whose bounds meet the box but whose surface lies outside it still counts).
Unit-tested by counts (both rings of your scene, a decal in empty air, one over a skinned mesh, one with a layer
mask, one with every channel off, one whose image has not arrived).

**Your acceptance, reproduced** in a throwaway project here: a voxel floor and a 3 m instance-set tile on it, a box
on each, a 1.7 m ring decal (albedo + emission, from a prefab) stuck to each box by
`ctx.decals.spawn('ring', {entityId: ctx.entityId, position: [0, -0.6, 0], normal: [0, 1, 0]})`, Play in Chromium
(WebGPU, Iris Xe). Four Plays (two, then the ring's image re-imported under the same asset id in another colour, two
more): both rings showed in every picture, the re-imported image from the first Play after it; each time
`reach` gave the ring on the voxel floor `{voxel: 4, instances: 0, meshes: 1}` and the one on the tile
`{voxel: 4, instances: 1, meshes: 1}`, `markingNothing: 0`. The same project exported showed both rings too.
**What to read in your failing runs:** `renderer.projectedDecals.reach` for the ring's handle. A `reason` names why it
marks nothing; `reason: null` with receivers while the ring is not seen is a draw-side defect: send us that entry,
`decals` and a picture. Not reproduced here, so your faint/missing runs stay **unverified**.

## The exported game draws no voxel ground — cause found in the harness; the engine now says so

**Reproduced** by serving the export as `tools/playtest/frontend-shots.mjs` does (every request answered by
`page.route` under an https origin and a path prefix, a silent 404 on a miss): models and instance sets drew,
the voxel world drew nothing (`data-tl-draws` 8 against 17 served normally, `chunks` 0). The voxel worlds' workers
(`js/voxel-worker.js`) are started by the simulation worker, a worker started by a worker, and Playwright's
`page.route` does not see that request: Chromium aborted it (`net::ERR_ABORTED`; under your real Play origin it would
go to that host instead of your export folder). In our run of your route its handler never saw that request (no 404 was logged for it).
Every other file loads: your content types, the `content/sha256/` files and the COOP/COEP headers are right
(`crossOriginIsolated` true).

**Engine defect fixed:** the voxel worker pool started a worker that failed again without end (8,357 requests in
8 s, silently). A pool whose workers fail before answering anything now stops after three tries a worker, and the
voxel world raises the Problem `voxel_workers_failed`; an export prints it as a console warning:
`[thirdlight] voxel world "<world>" draws no ground: its 4 worker(s) never started (12 failed before answering
anything): <…>/js/voxel-worker.js did not load or failed as it started (is it served, as JavaScript, to the thread
that starts it?)`. Test: real workers (a missing script, one that throws as it starts: the pool stops; one that
answered and then crashes: replaced every time).

**What to do:** serve the export folder with a real static HTTP server (any that answers files with
`text/javascript` for `.js` and sends `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`), as the engine's boot check does, and point the page at it (a
`localhost` address is a secure context, so WebGPU starts). If the game server's proxy needs the Play origin, put the
static server behind it rather than `page.route`. **Log:** console warnings and errors starting `[thirdlight]`,
`requestfailed` (with the URL), and `__tlVoxelPlay.stats().worlds[<world>].chunks`. **Unverified:** whether your
missing instance paving had the same cause (instance sets drew under the same route here; paving made of voxel kit
pieces would come from the voxel workers too).

Found on the way: a **desktop build** (served by its shell) got no KTX2 texture, so a decal counted as drawn marked
nothing: the shell's content security policy kept three's Basis transcoder from running. It now allows it
(`'unsafe-eval'`, scripts still only from the game's folder); seen fixed through the shell's handler in Chromium
(both rings drawn), the Electron window itself not run. The web export has no such policy and was not affected.

## P4 (from the D1 read) — WebGPU only for exports

An exported game now starts only where WebGPU starts. Without it (no `navigator.gpu`, not a secure context, no
adapter, a device that will not start) the page shows **"This game needs WebGPU: <the browser's reason>."** and starts
nothing, instead of falling back to WebGL 2 and drawing voxel worlds without their fine detail. Where WebGPU starts,
the project's Renderer setting and `?renderer=webgl2` on `index.html` can still choose WebGL 2 (an explicit choice);
Play and the editor still fall back as before. Tests: the start check without `navigator.gpu` (secure or not), with
no adapter, with a failing device, with a working one. **Unverified:** the message in a browser without WebGPU.
