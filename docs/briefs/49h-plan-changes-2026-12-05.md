# Plan 49h changes, 2026-12-05 (owner)

Decided by the owner on 2026-12-05 in a planning session (thirdlight-83, read only) after a review of the plan and of
49h.1 at 58f822af; sent to the 49h lead and confirmed by the owner in the lead's session the same day ("Yes these are
decisions I made"). The owner's words are quoted where they decide something. Applied to `docs/plan-phase-49h.md` and
`docs/decisions/owner-decisions.md` in one commit.

## Owner decisions (they change the plan's §2f, §3, §4, §6)

**D-A. Voxel textures are KTX2 only; the engine never encodes them.** Owner: "we don't re-encode, we just expect voxel
textures in ktx2 and deny them if they aren't. 30 hours for a project encode is not practical." (4,095 materials × 3
maps at the bench's ~8.9 s a map.)
- Binding a voxel surface set to a texture that is not a single-image KTX2 with a full mip chain is refused at the
  command, with the reason.
- This removes from 49h.1 as built: the image encode path in `voxel-map-files.ts`, `voxel-map-prefetch.ts` and its
  wiring in `backend.ts`, the brightness-derived height, the Play "pending / wait: false" state and
  `textureStandIns`. A build only lists and ships the stored files.
- Existing projects that bind PNG/JPEG/WebP voxel sets: open, keep their data, draw those materials flat, one Problems
  line each, until re-imported as KTX2. No converter. Owner: "acceptable."
- To check and report, not decide: (1) can the Studio (art-factory) export KTX2 with mips and height in the albedo's
  alpha today; (2) which engine-owned sets (3D starter, presets, bench generators, test fixtures) are PNG and need KTX2
  versions; (3) how a KTX2 albedo with no alpha should read height (a per-row "no height" flag reading mid height is a
  suggestion; opaque alpha otherwise reads 1.0, which changes blends).

**D-B. The scale target is the format's width: 4,095 material ids a world** (`MATERIAL_ID_MAX`), not 512. Owner:
"That is the only hard limit." The manifest test, the residency policy test and the bench world use 4,095 (tiny
textures in unit tests).

**D-C. No thumbnail atlas.** A material with no slot draws its mean colour from the material table; once it has a slot
its smallest mips go in first and the table holds a per-slot detail limit, so it sharpens as levels arrive. Owner:
"yes flat colors are fine while streaming in but we need to make sure loading flags still load correctly." So: the
ready flag (49g.4b: near field drawn and lit) must also wait for the near materials' textures to be resident at the
level the tier keeps, must not report ready over flat near materials, and must not hang when the pool is full (a full
pool counts its fallbacks as settled, with the diagnostics count and Problems line). Unit-test both cases.

**D-D. No packing of three maps into two** (10 channels do not fit 8, and a page cannot repack block-compressed
data). Files stay as stored; three pool arrays. The texture units come from named moves instead, to be confirmed by
printing the count test's binding names first: the see-through cell mask and cut columns in one texture; cracks merged
into the material table; the material table, cluster and light tables read as storage buffers where three's node
materials allow it in the fragment stage (check first; WebGL 2 no longer constrains this). The bound names four rows
explicitly: near, near + decals, kit, kit + decals; then far shade and the rest.

**D-E. Order changed.** Owner: "yes."
- 49h-a: 49h.1 reworked per D-A; every voxel program within 16 textures (49h.3 plus D-D, D699's fallback no longer
  sticky or white); 49h.4 Static props in Play; `tools/start.mjs` exit code and stop reason from 49h.7. Close, merge,
  deploy. The close records resident texture bytes and peak Play page memory per tier (every layer is resident until
  the pool lands; E104 points at that page's memory).
- 49h-s (new sub-phase): 49h.2a slot pool and streamer, keyed by (map, texture) not by material id so variants share a
  slot, slot count from the tier's memory capped at the device's 256 layers; D-C's fallbacks; a full pool degrades and
  never fails.
- 49h-b: 49h.5 to 49h.10 as planned, with D-F.

**D-F. 49h.10 becomes an explicit, add-only boolean on the stamped object** (off by default) that stops its prop cells
colliding, instead of the implicit "has a collider" rule. A new format entry (H4). Owner: "agreed."

## Review findings on 49h.1 that survive D-A (fixed in the rework)

1. `voxelMapTextures` drops `assembleVoxelMapArray`'s pending and mismatched counts: flat layers on the page reach
   neither diagnostics nor Problems.
2. Mixed sizes: the array takes the smallest file's kept size (one 512 set pulls every material down); a file with no
   level of exactly that size (1000 × 1000, non-square) draws white; the mip count is the minimum across files. Until
   the pool lands, either keep the one-size rule in the manual (195dd1d4 removed it) or refuse at bind; D-A's
   full-mip-chain rule covers the last.
3. `closureVoxelMaps` refuses the whole build (`export_scene_invalid`) when one texture is bad, e.g. a KTX2 array or
   cube map: in Play that should be a flat layer and a Problems line; only an export refuses.
4. Smaller: the `voxelTextures` manifest block is no longer written or read by a page and should go; mcp-adapter
   `tool-docs.ts` (`textureStandIns`) describes removed behaviour; the editor's voxel views lost their low-res preview;
   H1 was approved as a "versioned" manifest step and built as an unversioned add-only block (logged, fine if the
   owner confirms).

## Added: the large heightmap import crash (owner, 2026-12-05)

Owner: "There is another engine breaking bug that we need to try and add to the other engine session. Importing a
large heightmap over several square km crashes the current backend."
- Verified: `journalctl -u thirdlight.service`, 2026-12-05 16:39:01 UTC: "FATAL ERROR: Ineffective mark-compacts near
  heap limit Allocation failed - JavaScript heap out of memory" (Mark-Compact 2032.1 → 2030.1 MB); back at 16:39:55.
  No log line names the request, so the import is the owner's account, not traced. V8's heap limit (about 2 GB), not
  the unit's 8 GiB cap: ordinary JS objects, not decoded pixels (typed arrays live off-heap).
- Where to look first (hypothesis): `packages/workspace/src/heightmap-import.ts` carries `chunks` as a list of
  [x, y, z] triples for every chunk written in the answer and the undo record (and whatever the change feed and the
  far follow-up gather per chunk, `voxel-far-follow.ts`); the far cache's build over the whole imported box.
  `heightmap-readers.ts`' buffers are off-heap, so less likely.
- A fix holds to: a neutral generated heightmap of the failing size (e.g. 8 km square at 1 m a pixel, 16-bit, made by
  a tool, never a game's file), imported through the command over HTTP against a real backend under the production
  cap, in a memory-capped scope on staging; the import's memory bounded by a window of rows and region tiles, not the
  world's area (the answer and the undo step name a box and region files, the feed tells editors a box to re-read,
  the far build runs as the queued follow-up); a unit test asserting counts (the answer's size does not grow with the
  area; peak retained objects bounded), not time. Placed in 49h-a beside the backend's exit-code work (lead's
  default, owner to confirm), as D1050.
