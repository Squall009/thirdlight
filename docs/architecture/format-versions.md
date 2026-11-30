# Format versions — the register

Every stored or exchanged format with a version number, where the number lives, and what it was last raised
for where that is recorded. A phase that raises one edits its row in the same commit and writes the owner's note
where the format is an owner hard stop (the voxel formats: `voxel-format-spec.md`, `voxel-render-spec.md`,
`voxel-kit-format.md`). "—" in the last column: not traced when this page was written (2026-11-13); see
`git log -S` on the constant.

## Voxel world

| Format | Constant (package/file) | Value | Last raised for |
|---|---|---|---|
| Voxel world record | `VOXEL_WORLD_FORMAT` (workspace/voxel-world-manifest.ts) | 3 | structure grids listed in the manifest, F2 (47a.1; owner 2026-11-20); the prop overlays listed within it (`props: { regions }` beside the world grid's regions and in a grid's entry, absent where a lattice has none; files in `props/` and `grid-<id>/props/`, region file v2, prop values only), P3 (47p.2; owner 2026-11-29): add-only, no step; written from the records by the backend and read composed, a structure grid's entry may hold an overlay alone, flattened into an export's region files (47p.4) |
| Region file | `REGION_FORMAT_VERSION` (voxel/region-file.ts) | 2 | — |
| Palette codec | `PALETTE_CODEC_VERSION` (voxel/palette-codec.ts) | 2 | value v2 (45.10a) |
| Edit command | `VOXEL_EDIT_VERSION` (voxel/edit-command.ts) | 4 | v3: the `flood` kind, the brush modes `smooth` and `flatten`, a `paint` that keeps each cell's role, G4 (47b.3; owner 2026-11-26); the gas brush modes `gas` and `degas` with `density`, G7 (47b.12; owner 2026-11-27). v4: the `copy` kind, C2 (47c.4; owner 2026-11-29). Add-only: versions 2 and 3 are read as written (`VOXEL_EDIT_VERSIONS`); no command is stored, so no upgrade step |
| Undo record | `UNDO_RECORD_VERSION` (voxel/undo-store.ts) | 2 | — |
| Save file / base form codec | `SAVE_FORMAT_VERSION`, `BASE_FORM_CODEC_VERSION` (voxel/save-file.ts) | 2 / 2 | — |
| Structure overrides | `OVERRIDE_FORMAT_VERSION` (voxel/structure-overrides.ts) | 2 | from draft to used, F3 (47a.3; owner 2026-11-20); its layout also holds what a world-grid structure replaced, F5 (`voxels/<world>/structures/<object id>.tlvo`, before and written; 47a.11) |
| Building generator (a structure record's `generator`, F1) | `BUILDING_GENERATOR_VERSION` (voxel/structures/building.ts) | 1 | the first building generator (47a.3) |
| Derived data (never stored; a version of the rules) | `DERIVED_FORMAT_VERSION` (voxel/derived-data.ts) | 36 | the prop role (P1): no surface near, a collision box and walk block where whole, light by coverage with its cells in `light.undrawn`, a body at the coarser levels held by the mip kind `far` (P1b) (47p.1–47p.2; owner 2026-11-29); 35: the gas part built (a section's gas faces as quads with the density behind them, and its runs), G6 (47b.7; owner 2026-11-26); 34: the gas role open to every output, its mip rule, and three entries of the derived list (surface fields, the gas part, cover points), G1, G2, G6 (47b.2) |
| Piece table | `PIECE_TABLE_FORMAT` (voxel/piece-table.ts) | 5 | — |
| Far cache | `FAR_CACHE_FORMAT` (voxel/far-tree.ts) | 3 | the bake level: fine levels by region (46d.26) |
| Baked bricks blob | `FAR_BRICKS_BLOB_VERSION` (voxel/far-bricks-baked.ts) | 1 | — |
| Distance bricks | `DISTANCE_BRICKS_VERSION` (project-model/distance-bricks.ts) | 2 | — |
| Prop stamp (an import product, never in a project's files, never shipped) | `PROP_STAMP_VERSION` (voxel/prop-stamp.ts) | 1 | P2 (47p.3; owner 2026-11-29): a box of 0.125 m cells in the model's frame, a byte a cell (cover 4 bits, solid, part), made per model file after import and kept in the import cache by the file's digest; `voxel-format-spec.md` §3.2 *The prop stamp* |
| Stream job | `STREAM_JOB_VERSION` (voxel/stream-job.ts) | 1 | — |
| Voxel kit | `VOXEL_KIT_FORMAT` (project-model/voxel-kit.ts) | 1 | kit format 1 (46c) |
| Large-plant set (a world's `plants/`: a tile's list, the overrides) | `PLANTS_FORMAT` (project-model/large-plants.ts) | 1 | P6 (47p.6; owner 2026-11-29): `tile_<tx>_<tz>.json` a 256 m tile's generated plants (species, candidate key, place, yaw, scale), stored and rebuildable; `overrides.json` (erased, moved, added; authoring data, never shipped); `voxel-format-spec.md` §3.2 *The large-plant set* |
| Dressing asset | `DRESSING_FORMAT` (project-model/dressing.ts) | 1 | format 1: an ordered list of species entries (model, class, density, spacing, scale, yaw, align, seed, conditions), G5 (47b.8; owner 2026-11-26). Field by field: `voxel-render-spec.md` §1 *The dressing asset* |

Voxel values and stores are upgraded by the `liftVersion` chain in `@thirdlight/voxel`; proposals waiting for the
owner are listed in `docs/decisions/owner-decisions.md`.

**The voxel value's roles** are not a version: `VOXEL_ROLE_COUNT` (voxel/record.ts) is 12 since the `prop` role, value
11 of the existing role bits (P1, 47p.2; owner 2026-11-29), 11 since the `gas` role, value 10 (G1, 47b.2; owner
2026-11-26). Record value form 2 and every stored version above stand: a world written before either holds no such
value and reads as before; a build before it refuses a world that holds one.

## Project, content and protocol

| Format | Constant (package/file) | Value |
|---|---|---|
| Project schema | `PROJECT_SCHEMA_VERSION` (project-model/project-schema.ts) | 8 (the `voxelStructure` component, F1, added within it: add-only, 47a.4; owner 2026-11-20. The `voxelPortal` component, F4, added within it: add-only, 47a.7; owner 2026-11-20: `voxelPortal: { open: false, stops: { light: true, sight: true, walk: true } }` on a prop standing in a structure's opening as the structure's child, the opening's record naming it (`openings[].prop`); open or shut is state, never voxels; a pane of glass stops no light; a script flips `open` and a game saves it as any written field; no door behaviour in the engine; a share of light passed is not in it (D741). The `waterBody` component, F6, added within it: add-only, 47a.10; owner 2026-11-20: `waterBody: { world, level, material, reach }` (level in metres, the liquid's material id, reach in metres, default 256), the seed the object's own position; its liquid voxels written by the level fill from the seed through every non-solid cell below the level, bounded by solid voxels and the reach, the top cells at their partial fill (16 levels); a body owns the liquid of its material connected to its seed (regenerate clears it and fills again, no cell list stored, liquid painted against it becomes part of it); in the editor a ground edit or a structure regenerated inside its reach writes it again in the same undo step (ground, buildings, water, R41); a breach writes nothing past the bound and is flagged (a warning on the object, a marker where it leaks), reported, never stored; exports ship the liquid voxels, never the record; nothing regenerates at run time. The `spline` component's `voxels` section, F5, added within it: add-only, 47a.11; owner 2026-11-20: `voxels: { kind: "road" | "path" | "river", material, bed?: { material, depth }, shoulder?: { width, slope }, clear?: height }` (the surface or a river's liquid material; what lies under a road, a river's bed material and depth; how the sides meet the ground; air cleared above); the per-point width that exists is used and a river's surface follows the spline's height; the heightfield `terrain` section is untouched; the record of what it replaced is spec §3.5's, authoring data, never exported. The voxel material use `gas` and its look `voxel.gas: { color?, density? }`, G3, added within it: add-only, 47b.2; owner 2026-11-26: a fourth `voxel.use` beside construction, terrain and liquid, with two fields for the plain look, the colour and the full density per metre (render spec §1). Dressings, G5, added by a recorded step of 8 named `dressing` (`upgrade-schema-8.ts`), 47b.8; owner 2026-11-26: the resource kind `dressing` (`content.dressings`, a file each) and a voxel material's `voxel.dressing`; the step changes no document, and a project's `upgrades` list gains its name on the next open (render spec §1 *The dressing asset*). The `fogBody` component, G8, added within it: add-only, 47b.13; owner 2026-11-29: `fogBody: { world, size: [width, height, depth], material, density, fade }` (metres; the gas's material id; density 1–15; fade in metres, default 1, 0 a hard box) on a root object of its world's scene, the object's position the box's bottom centre, the box axis-aligned on the world grid (rotation and scale not read); its gas voxels are the open cells inside the box (air, or the gas of a body whose box holds the cell; never ground, built cells, openings, liquids or another gas), each at round(density × min(1, d / fade)), d the metres from the cell's middle to the nearest of the four sides and the top (the bottom is not faded); two bodies over a cell: the denser wins, never a sum; the body owns its gas material's cells in its box (fog of that gas painted there is its own); written by the backend from the record a chunk at a time, outside a stroke's undo budget, as a `writeFog` stroke after the water's in the scene edit's undo step, and again when the record or the object changes (deleted: its gas goes) and when a stroke, structure, spline or water is written inside its box; never contained, so never a leak; the world grid alone; exports ship the gas voxels, never the record; nothing regenerates at run time. The model component's `stamp` (boolean; `false` keeps a Static object out of the prop overlays) and a model asset's `voxelStamp: { solid?, cover? }` (the voxel material ids its stamped cells carry, made by its first stamp), P5 and P4, added within it: add-only, 47p.4; owner 2026-11-29; `voxel-format-spec.md` §3.2) |
| Content storage | `CONTENT_STORAGE_VERSION` (workspace/store-v4.ts) | 5 |
| Asset sidecar | `SIDECAR_FORMAT` (workspace/asset-files.ts) | 3 |
| Resource file | `RESOURCE_FORMAT` (workspace/resource-files.ts) | 1 |
| Runtime content manifest | `RUNTIME_CONTENT_MANIFEST_VERSION_5` (project-model/manifest-v5.ts) | 5 (a world row's `grids`, F2, added within it: add-only, 47a.4; the catalog block `dressings`, G5, added within it: add-only, 47b.8; a world row's `plants`, P6, the large plants with overrides applied: add-only, 47p.7; a model asset row's `voxelStamp` (its stamp materials, shipped only where the import cache holds the model's stamp; P4 approved it on the asset record, the owner is asked on 47p's acceptance page about the runtime row): add-only, 47p.5, 47p.9) |
| Game save | `PROJECT_SAVE_FORMAT_VERSION` (project-model/save-schema.ts) | 2 |
| Binary container | `BINARY_CONTAINER_VERSION` (project-model/binary-container.ts) | 1 |
| Decal clip | `DECAL_CLIP_VERSION` (project-model/decal-clip.ts) | 1 |
| Surface light bake | `SURFACE_BAKE_VERSION` (three-adapter/surface-bake-file.ts) | 1 |
| Action frames (replays) | `ACTION_FRAME_VERSION` (runtime/actions.ts) | 2 |
| Editor bridge | `BRIDGE_VERSION` (protocol/bridge.ts) | 2 |
| Behaviour API / game host API | `BEHAVIOR_API_VERSION`, `GAME_HOST_API_VERSION` | 1 / 1 |
| Ownership store, retry record | `OWNERSHIP_STORAGE_VERSION`, `RETRY_RECORD_VERSION` (workspace) | 1 / 2 |

Retiring with phase 48: `BLOCK_CHUNK_BINARY_VERSION` 4, `ARCHITECTURE_GENERATOR_VERSION` 4.
