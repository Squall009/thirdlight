# Baked light for voxel worlds

Owner decision 2026-12-29 (`decisions/owner-decisions.md`): shadows and indirect light baked per voxel, one bake a
fixed time of day, live light kept for what changes. Two steps, both built.

## Step 1: the far light (built)

What it does for a game: `manual/features/lighting.md`, "The far light of voxel worlds". How it is made:

- **Stored** beside the far cache in `cache/voxel-light/<world>/`: `light.json` (the bakes: scene, preset, sun, the
  irradiance a full byte stands for, the world's revision) and tiles of 4 × 4 node columns, a node deflated alone
  (`@thirdlight/voxel` `far-light.ts`). Four bytes a stored brick sample: the irradiance as a fourth root of the bake's
  largest (a dark street keeps its steps), and the share of the sun seen. Only levels 2 and up; finer nodes read their
  ancestors'. A node carries the key of the bricks it was made from: another key is drawn without the bake.
- **Traced** (`far-light-trace.ts`) over the world's own 0.5 m cells, 64 rays a sample and three bounces, in tiles of
  128 m on the far cache's worker threads (`packages/workspace/src/voxel-far-light.ts`, `voxel-light-bakes.ts`;
  `POST …/voxels/<world>/light`). Deterministic: the same world and look give the same bytes.
- **The look** is gathered by the Scene view (`voxel-far-light-look.ts`): sun, sky and ambient as one probe, the lamps
  whose mode is baked or mixed (their bounce alone; a lamp's direct light is live), the materials' far colours and
  glows.
- **Drawn** by the far shade (`voxel-far-baked-light.ts`, `voxel-far-visibility.ts`): a page a node says where each
  brick's light lies in a store beside the atlas; the irradiance replaces the flat fill, and the sun's share its
  marched shade (the march is skipped there). Two textures more: the shade binds 16, all WebGPU's default allows, so
  the next one has to share.
- **To compare:** `?farLight=off` on the page (Play's and an export's) draws the far view as without a bake;
  `far.light` in the voxel stats names the bake drawn, its share and what waits.
- **Not covered:** WebGL 2 and far meshes; placed models as casters; a fine node whose changed ancestor is not drawn
  keeps the light from before the edit.

## Step 2: near light (built)

What it does for a game: `manual/features/lighting.md`, "The near light of voxel worlds". The owner agreed on 2026-12-29
after seeing the first. It fills the light volume's 0.5 m bricks instead of the volume tracing them, so everything
that reads the volume stays as it is.

- **Stored** with the far light's bake (`near` in its entry of `light.json`): a file a square of 128 m, a chunk deflated
  alone (`@thirdlight/voxel` `near-light.ts`). A byte of luminance for each face of an open cell with a solid cell
  behind it, a colour a direction for each brick, the fourth root of the share of the bake's `max`.
- **Traced** by the far light's jobs (`near-light-bake.ts`): 32 rays a value, three bounces, smoothed over the
  neighbours on the same surface.
- **Which chunk still fits**: a key over the cells its shader grid has an entry for. The bake makes it from the stored
  cells, the page's worker with each chunk's draw (`ChunkDrawWire.solidKey`), so both say the same without deriving. A
  chunk's light is whole where its key and those of the chunks round it match and none was edited; elsewhere a new
  brick starts from it and is traced. A chunk a structure grid stands in never matches: structures move.
- **Which lamp still fits**: the entry's `nearLamps` against the page's lamps by place, reach, colour and direction.
- **On the page**: `voxel-near-baked-light.ts` reads and holds the chunks round the eye,
  `voxel-light-volume-baked.ts` gives them to the volume's bricks (uploaded to the pool, their history full, so neither
  the update nor the refining lists them). The volume's diagnostics carry `baked`.
- **To compare:** a level's `voxelBakedLight`, or `?farLight=off` for both.
- **Not covered:** the coarse levels; WebGL 2; the low level, which has no volume (it could read the bake directly);
  placed models as casters.
