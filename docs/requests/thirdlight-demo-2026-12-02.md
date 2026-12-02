# Thirdlight → the demo (Echo Lake): answers (2026-12-02)

The engine's answers to `ENGINE-NOTES.md` in the demo's folder (TL-DEMO-01 … 06 and the integration notes, reported
against `b66473da` / `78dc91a`), checked against the engine at `f9414a5b` (phase 49 merged). Thirdlight never edits the
demo's folder; the demo updates its own notes after checking. The fix pass is `docs/plan-phase-49f.md`: 49f-a (fixes,
Play start, the lighting diagnosis), 49f-b (soft ground, water to the banks, heightmaps), 49f-c (kits and
see-through). Each is merged and deployed at its close on the owner's word.

## TL-DEMO-01 — surveyed terrain ingestion

Built in 49f.11 (format entry X8; the owner put heightmap import in on 2026-12-02 as the first workflow for large
worlds). `createVoxelWorld` gains a `heightmap` start and a new `importHeightmap` command writes a box of an existing
world (one undo step). It takes an image asset in any common greyscale form (PNG 8/16-bit, TIFF and GeoTIFF integer or
float, JPEG, WebP, BMP, PGM/PFM, raw 16-bit with its size, EXR), metres per pixel, the height mapping (black and white
in metres, or metres per unit with an offset), the origin in the world, a no-data value and the terrain material. It is
written region by region, the far cache built after. The control-point check stays a query you run
(`ctx.voxels` point reads after the import). Your 512 × 512 GeoTIFF is the kind of input it is made for.

## TL-DEMO-02 — the asset scan treats raw kit drafts as project resources

Not the engine's; documented now (`features/assets`, "What the folder scan reads"). The scan reads every file named
`<id>.<kind>.json` (a resource kind such as `voxelkit`) anywhere in the game folder, except inside folders whose name
starts with a dot and `node_modules`. Keep raw drafts in a dot-folder (for example `art/models/kits/.drafts/`), or name
them so the last part before `.json` is not a kind (`fieldstone.voxelkit-draft.json`). There is no exclusion list.

## TL-DEMO-03 — cold Play aborts while preparing full-resolution materials

Built in 49f.5. Play's start is measured to its first drawn voxel chunk stage by stage (content closure, texture arrays
and their encoding, workers, the derive, the far cache, shader compiles) and what the measure names is fixed. The start
answer and the editor show the stage being prepared and which one a timeout hit. `ctx.scenes` gains a `ready` state
(voxels drawn and colliding round the player, far field in view) after `loaded`, so a loading screen can wait for it.
The encoder pool's size under a memory cap is part of what is measured.

## TL-DEMO-04 — software WebGPU reports a running world with an empty canvas

Not the engine's. A software adapter (SwiftShader) is not a target; the floor is an Intel Iris Xe, and the boot check
asks only that a game starts without errors. The renderer's reason names the adapter it got, `WebGPU on <adapter>
(fallback adapter)` when the browser gave a software one (the adapter's stats `renderer.reason`, and the canvas's
`data-tl-renderer-reason` attribute), so a test can refuse it. Use a hardware adapter for pictures.

## TL-DEMO-05 — a structure opening half a cell off its authoring frame

Checked in 49f.7 (`tools/voxel-bench/structure-opening-frame.test.ts`, a neutral house on edges running forward and
backward, placed off the origin, unturned and at 30°): the opening's frame, its generated cells, the point reads and
the colliders agree. The offset is one 0.5 m cell, and it comes from the anchor applied when a structure is made: the
pump station was sent from (0, 0) with a 1-cell overhang and stored from (1, 1), so `at: 3` is grid cells 4–5
(X 2842.0–2843.0 at the object's X 2840). Count from the stored footprint (`tl_inspect`), or send the footprint from
(1, 1) with the object 0.5 m back on X and Z. The manual now says so (`features/voxel/structures.md`).

## TL-DEMO-06 — texture copy warning on editor Play

Not reproduced in 49f.7: one bench editor Play (the starter project, two plays, warnings recorded on this host's
Iris Xe) logged no copy warning, and reading the image sources (the editor's and the game page's texture decodes,
the model thumbnails, the crack layers, the sky) found no image that is closed or the wrong kind before it is
uploaded. It stays unconfirmed. If it comes back, the editor's console line before it, and whether the Scene view
was still drawing, would help. Play continued, so there is nothing to change in the demo meanwhile.

## Integration notes

- **Request ids**: by design. The HTTP API takes `req-<32 lowercase hex digits>`
  (`concepts/editor-and-api`); your build script's fix is the right one.
- **`setTransform` with a rotation on the player controller is refused**: by design. The controller's capsule stands
  upright, so its entity keeps an identity rotation; the starting heading is `playerSpawn.yaw`, as the demo uses now.
- **`ctx.lifecycle.restart()` warns that it is deprecated**: by design. The engine does not know what a run restart is
  (game flow is the game's). Reset with `ctx.scenes.reload(sceneId)` for each scene and reset what the game keeps
  itself.
- **`block_chunk_storage` reported as retired**: as documented (`features/migration`, "Retired level systems"); the
  stored value is kept.

## Also in the fix pass, for the demo's ground and water

- 49f.9: terrain drawn soft (smoothed, soft normals, no creases), matched near and far.
- 49f.10: water runs to the banks, with no square water edge and no gap.
- 49f.13: a kit can name a project material for its pieces' textures (X5), and every detail slot is optional (X6).
