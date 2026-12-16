# Fix batch 9 — building a large world fast (TOP garner)

Owner 2026-12-16 (register row). TOP's 4 × 4 km map took ~3.5 h of tile builds plus ~70 min of checks: each tile's
`importHeightmap` closes the world, re-floods the whole sea and starts a whole far build; materials are applied as one
import or masked paint fill per material; the check asks 262k columns as 256 queries of 1,024 points. A whole map in one
import is already supported (8192² pixels). This batch makes ground and materials one command and the check fast.
Lean: one `tools/gate.sh check` before the merge. The independent reviewer's verdict below is binding.

| Row | What | State |
|---|---|---|
| 9.1 | B: per-column materials in the same import (`importHeightmap`, and the heightmap start of `createVoxelWorld`) | done — `materials: {image, depth?}` on the import and the heightmap start (a world that is no stack), 5 HTTP tests, 43f524e3b |
| 9.2 | C: a fast whole-world check (column heights/materials over a box in bulk) | done — `queryVoxels {columns}` (≤ 1,048,576; MCP ≤ 16,384), a chunk column read as one box by the surface fields' block form; bench (8,192² map): 0.8–1.6 s a 1M-column call, ~1.1 µs a column (was 74–165 s), whole map 74 s in 64 calls (was ~1.8 h), a 512² tile 0.1–0.4 s; 7 HTTP tests, a6f7799ce, 7c67b8de8 |

Declined: W21 (sea past region files: no voxels, no bed, no collision). Not now: import without closing the world.

## The independent reviewer's verdict (2026-12-16, binding)

**9.1 approve with changes (~1 day).** B1 `materials: {image, depth?}` add-only on `importHeightmap` and the `heightmap`
start of `createVoxelWorld`, through `parseHeightmapSpec`/`HEIGHTMAP_FIELDS` field by field. B2 the image a game-folder
file by path, opened by the same `HeightmapOpen` readers (raw reuses the heights' `size`). B3 a sample is a voxel
material id (1…`MATERIAL_ID_MAX`; 0 = the import's `material`); no palette. B4 integer lossless formats only (PNG 8/16,
integer TIFF, BMP, PGM, raw 16); others `materials_unreadable`. B5 same pixel size as the heights, same `origin` and
`metresPerPixel`; else `materials_size`. B6 nearest pixel to a column's centre, never mixed. B7 one pass collects the
distinct values before any write; each must pass `terrainMaterialRefusal`, else refused naming the value at
`/args/materials/image`; no-data pixels unchecked. B8 the material fills the surface cell (partial included) down to
`depth`; below is `material`. B9 `depth` default 4 m, 0.5–32 m in 0.5 m steps, constants beside `HEIGHTMAP_PASS_ROWS`.
B10 no-data columns untouched. B11 undo/redo, aside files, release, one far build and one sea flood unchanged. B12 the
answer gains `materials: {"<id>": columns}`. B13 a layered world refuses with `materials_layered` (Left out). B14 the
editor dialog unchanged (Left out); MCP tool docs and the manual gain the argument. B15 a second `RowWindow` on the
same rows. B16 HTTP tests: two-material counts match `queryVoxels`; below depth = base; 0 = base; unknown and
non-terrain ids refused with region hashes unchanged; size mismatch refused; no-data byte-equal; undo/redo hashes;
layered refused; the heightmap start equals an import into an empty world.

**9.2 approve option (a) with changes (~0.5 day); lifting the cap and reading region files refused.** C1 `queryVoxels`
gains `columns: {min: [x, z], max: [x, z], step}` parsed by `heightGrid` with its own cap; `heights` unchanged. C2
`QUERY_COLUMNS_MAX = 1 << 20` beside `QUERY_POINTS_MAX`, over it `too_many_columns` naming nx × nz and the cap; step a
multiple of 0.5 m. C3 answer `columns: {min, step, nx, nz, order: 'z-then-x', height f32 (NaN), cell i16 (−32768),
material u16 (0), role u8, shape u8, over u8 (role above the top cell), water f32 (NaN)}`, each a base64 little-endian
array. C4 values from the same `WorldRead.topY`/`cell`/`surface` as a point (overlay, structures, water); no second
reader. C5 walk one region tile at a time, no per-column lists or string keys, inside `queued`. C6 damaged columns
hold none values, `damaged: <count>`; `revision` as today. C7 MCP through the same tool, the adapter refusing over
16,384 columns (constant once in mcp-adapter), pointing to HTTP. C8 HTTP tests: N columns (across a region border, a
structure, water, a no-ground column, an overlay prop) equal N point answers field by field and `heights` on a small
box; `over` equals the point read above; cap + 1 refused, the cap accepted (counts only); a damaged region counted.

## The reviewer's verdict on 9.2's speed (2026-12-16, binding; after the bench: 74–165 s per 1M-column call)

C9 `readColumns` uses the kernel's block form (`surfaceTable`, `surfaceTop`, `surfaceFieldsOf` in voxel
`surface-fields.ts`); no new kernel, no region bytes read outside `RegionWorld`. C10 `WorldRead.columnBlock(cx, cz):
SurfaceCells | null` for one 32 × 32 chunk column (no ring): layers from the highest non-absent chunk down via
`store.chunkForm` (absent skipped, uniform filled without decode, stored read once), stopping when every column has its
top or at the span's bottom; the overlay composed (`composePropValue`) only where its chunk exists; chunk state in a
flat per-tile array; `releaseTile` stays. C11 walk tile → chunk column → asked columns; per column the row from
`surfaceTop`, cell/material/role/shape from `values[row]`, `over` from `values[row + 1]`, height and water from
`surfaceFieldsOf(…, false)`. C12 `columnBlock` returns null (those columns take today's point path) where a loaded
structure's `worldBox` overlaps, a needed chunk is unreadable, or fewer than 16 asked columns fall in it. C13 the point
path is not rewritten (only `span`'s top may tighten to the highest non-absent chunk). C14 no neighbours; slope is never
exported from `columns`. C15 C8's test gains a partial top cell, a chunk-border column, a top on a chunk's last row, an
overlay prop in a block, a structure column beside a block column, step 16 m; a count test (flat 512² tile, no
structures): point-path columns 0, cells visited ≤ 96 a column, stored chunks read ≤ 3 a chunk column, each region file
loaded at most once, none outside the tile. C16 HTTP/MCP shape unchanged. Accepted difference: beside a damaged file a
column answers its own values; `damaged` counts only columns whose own cells are unreadable. The sea: neither points nor
columns compose it today (a D-row; when fixed, once in `value()` for both). Target about 1 µs a column; rerun
`tools/voxel-bench/garner-import-cli.ts`; over 5 µs, profile before adding anything.

Internal calls (one line each):
- 9.1: a heightmap start with `materials` writes a world that is no stack (grid + manifest, as an empty world plus an import); a `layers` start refuses it `materials_layered` (validation), an import into a layered world `materials_layered` (conflict).
- 9.1: a materials image no reader opens is `materials_unreadable` too; a value outside 1 … `MATERIAL_ID_MAX` (a signed TIFF's negative) is `material_not_found` naming it.
- 9.1: constants `HEIGHTMAP_MATERIALS_DEPTH_M` (4), `HEIGHTMAP_MATERIALS_DEPTH_MAX_M` (32), `HEIGHTMAP_MATERIALS_FORMATS` beside `HEIGHTMAP_PASS_ROWS`; the shallowest depth is `VOXEL_SIZE_M`.
- 9.1: the answer's `materials` sits at the top of the command answer, beside `heightmap`; a chunk is written uniform only when it lies under every column's material depth.
- 9.2: `cell` is the top cell's row as the point read's `cell.cell[1]` (a structure's own row over a house); `water` is the surface's `water.top`; `damaged` is always in the answer (0 when none); none values are exported as `COLUMN_NO_CELL`.
- 9.2: a column whose surface reads a neighbour in a damaged file counts as damaged, as its point read does.
- 9.2: a listed region file that cannot be read now spans its tile's rows by its name (the point read said air there before, not `damaged`).
- 9.2: the MCP cap is `MCP_QUERY_COLUMNS_MAX` in mcp-adapter tools.ts, counting the grid as the backend does.
- 9.2 speed: a chunk column's box keeps at most 16 chunk layers (`COLUMN_BLOCK_LAYERS_MAX`); ground spread over more takes the point read. Absent layers under the lowest read are left out of the box.
- 9.2 speed: the box's cells come from a new `PaletteStore.chunkValues(cx, cy, cz, out)` (a chunk's record values decoded once); no new kernel.
- 9.2 speed: accepted difference (reviewer): a column beside a damaged file answers its own values; the test's damaged count went from 13 × 8 to 12 × 8.
- 9.2 speed: the counters (`ColumnCounts`: point and box columns, chunk columns, box cells, stored chunks and their most a chunk column) are summed on `VoxelQueries.counters`, reached by tests through `backend._test.voxelQueries`.
- 9.2 speed: D879 opened (queryVoxels reads no sea), not fixed in this batch.
- check red, grid-walk "still deriving": test-only; a path query's wait is bounded in serves (`WALK_QUERY_WAIT_SERVES`, 90) and the rig served every ~5 ms, so a loaded host spent the bound before the house's results landed (answer `unreachable` `from` `stale`, reproduced at 95 held serves); the rig now steps unserved until the house is made, then proves the answer within the bound. No product change.

Left out:
- B13: layered worlds take no materials image (refused `materials_layered`).
- B14: the editor's **Import heightmap…** dialog is unchanged (MCP and HTTP only).
