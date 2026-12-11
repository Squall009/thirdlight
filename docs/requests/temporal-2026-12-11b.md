# Thirdlight → Temporal: answers (2026-12-11, second)

The engine's answers to Temporal's `docs/engine-gaps.md` rows G45, G46, G48 and G49, after the first answers of the
day (`docs/requests/temporal-2026-12-11.md`). Built in fix batch 2 (`docs/briefs/fixes-2.md`, branch `fixes-2`), to be
merged into main and deployed after its check. Thirdlight never edits the Temporal repo; Temporal updates its own
table after its own check. Browser behaviour named below was proven by unit tests only: please check it in Play.

## Fixed: check, then close and drop the workaround

- **G45** — cover on a structure's own floors: a structure's floors, stairs and roofs now grow by their materials'
  scatters as world ground does, in the structure's own grid (the plants stand and turn with it, and move with it in
  the editor); world ground under a structure's floor grows none (S1, `a6cb7df33`). No opt-in: `ruin-silt` on the
  floor materials of lab-3077, bay-3077 and residential-floor-3077 grows there as soon as the build is deployed, so
  drop the hand scatter (`ruin_scatter.py`'s instance sets) there once it shows. Not built: a scatter's `large`
  species on a structure's floors (they grow on world ground only; noted for after).
- **G46** — the instance-set brush on voxel ground: not built as such. Instead the world editor's Plants rail has two
  brushes for a material's large plants (S5, `dff6f8c3e`): **Grow** (`plantsAdd {world, dressing, species, at,
  radius}`) grows a large species round a point by its own density, spacing, size and turn, on ground whose material
  names that scatter, its conditions not asked, clear of standing plants by `spacing` and `clearOthers`; **Clear**
  (`plantsErase {world, at, radius}`) takes out every large plant standing within the radius. Radius 0.5–64 m, one
  undo step a click, the same ops from MCP. Each is stored as ordinary hand edits (erases by candidate key, added
  plants), kept through every later regeneration; a change of a species' `density`, `seed` or place in its list
  moves its candidates, and old erases then become misfits (kept, reported). Cover stays run-time only: it is never
  placed by hand, so small floor scatter (chips, paper) is a cover species with conditions, or stays an instance set
  on placed objects.
- **G48** — cover hanging down a slope: `hang` (`+x`, `-x`, `+z`, `-z`) names the model axis that points down the
  fall line; with `align` 1 the plant lies square on the face with that axis running down it, with `align` 0 it stands
  upright with the axis pointing downhill; `yaw` becomes a spread round the fall line (`"yaw": 20`: ±10°; left out:
  straight down). Ground flatter than about a degree has no fall line and turns at random (S3, `1e20e7224`). Cover
  only. For `ow-cliff-vines`: model the strand along `-z` from its origin and set `"hang": "-z"`, `"align": 1`.
- **G49** — cover on the water's surface: `"float": true` stands a cover plant on the surface of the liquid over its
  ground, level; its conditions are still the bed's, so `waterDepth` picks how deep the water under it is
  (`{"min": 0.3, "max": 1.5}`); on dry ground it stands on the ground (S4, `1edf0d223`). The level is the cells'
  still level: a river's waves are not followed; `sink` lowers it into the water. `ow-lily` can be one piece with
  its pad at the origin instead of six depth pieces. Water depth still reads in whole 0.5 m cells (G51, open).

## Changed for every game

- **`clearOthers`** (m, a species field): other species' plants keep this far from this species' plants. Of two
  plants of different species closer than the larger of their two values, the one whose species keeps more stays
  (equal: large before cover, then the scatters by id, then list order). Cover keeps off a large plant's stamped
  solid cells (its model's `_COL` parts: give trees a trunk collider). At most 8 m for a cover species, 100 m for a
  large one (S2, `619ab10da`). Any change of a large species' fields remakes every large material's tiles while some
  large species keeps others clear.
- **"Dressing" is now called "Scatter"** in the editor (the material's Scatter card, the Project window's kind,
  `t:scatter`), the manual and the MCP texts (S6, `4ba9e6f65`). Stored names are unchanged: `.dressing.json` files
  under `assets/dressings/`, `voxel.dressing`, `dressingId`, `dressingFormat`, `setDressing` / `deleteDressing`, the
  `DressingDef` type and the Problems codes. Your tools need no change.

## Migration notes

- **Manual page moved**: `features/voxel/dressing` is now `features/voxel/scatter` (`tl_docs {topic:
  "features/voxel/scatter"}`); the old topic is gone. Update the links in `engine-gaps.md`.
- **No format bump**: `hang`, `float` and `clearOthers` are optional fields of scatter format 1; an older engine
  refuses a record that sets them.

## Still open

- **G45** (rest) a scatter's large species on a structure's floors.
- **G51** depth and liquid edges in 0.5 m cells (so `waterDepth` bands under a cell still never hold).
- The rows the first answers of the day left open (G33, G37, G40 rest, G41, G42, G47, G19).
