# Baked light for voxel worlds

Owner decision 2026-12-29 (`decisions/owner-decisions.md`): shadows and indirect light baked per voxel, one bake a
fixed time of day, live light kept for what changes. Two steps; the second starts after the owner has seen the first.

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

## Step 2: near light (waits for the owner)

The same data within the near field, chosen by a project a quality level at a time: the baked sun and indirect light
as the base, the live light volume and the sun's maps only for what moves or was changed (a broken wall, a torch). To be
agreed first with the frame rate work, which changes the light volume. Open: finer samples than the far bricks' 2 m
near walls, and what an edited room falls back to.
