# Water bodies

A **water body** is a lake or pond whose water the backend writes as liquid
voxels: from its object (the seed, a point inside the basin) through the
open cells under its level, bounded by the ground and its reach. Its shore
follows the ground: dig a bank back and the water follows in the same undo
step. Part of the [voxel chapter](index.md).

## Make one in the editor

- The world editor's **Fill** rail, **Water** (L): pick a liquid, press on a
  point in a basin and drag the level ([Fill](world-editor.md#fill)).
- Or **+ Add component → Water body** in the Inspector on a root object of
  the scene: the scene's voxel world, the object's height as the level and
  the project's first liquid material. Its **Level** has a height handle in
  the Scene view.
- Change its level, liquid and reach in the Inspector; move the object to
  move the seed. Where it leaks is marked in the view.

## A water body: `waterBody`

All its fields:
[`waterBody`](../../reference/components-rendering-2.md#component-waterBody).
Its object is a root object of the scene that holds its world's
`voxelWorld` object, its position the seed.

- **Water bodies follow a stroke.** A stroke inside a water body's reach
  (a `waterBody` object: a seed, a `level` in metres, a liquid `material`,
  a `reach`, default 256 m) also writes the body's water in the same
  stroke, after the edit: dig a bank back and the shore follows, and one
  undo takes back the dig and the water together. The answer's `water`
  names the cells' `box`, `chunks` and `parts` (the liquid part alone) and
  each body's state (`filled`; `breached` with the places it leaks, the
  basin then holding no water: nothing is ever written past the reach;
  `seed_blocked` when the object stands in solid ground). Making, changing,
  moving or deleting a body (`createEntity`, `setComponent`,
  `setTransform`, `deleteEntity`), or a structure inside its reach, writes
  its water as part of that command's one undo step; deleting a body takes
  its water with it. The world's route answers each body's state under
  `bodies`. Exports ship the water and the body's record (its level, seed,
  reach, material and `source`); nothing regenerates while a game runs, but
  the run-time settle moves its water when a game digs it open
  ([Fluids](fluids.md#fluids-moving-while-the-game-runs)).
- **`source`** (default false): a body is finite, so a breach a game digs
  drains it into what it reaches; a source refills to its level, as a
  spring or a lake fed from outside (the Inspector's **Source** switch).

## A pond without a body: a flood

A `flood` stroke fills a hollow with water once, to a level: its cells are
ordinary voxels and follow nothing afterwards
([Flood](edits.md#edits-editvoxels)). For a lake whose shore follows the
ground, make a water body. A river's mouth inside a body's reach is written
as the body's water at its level ([Splines](splines.md)).

A body's look, waves, flow and sound are its liquid material's
([Fluids](fluids.md)); swimming, `ctx.water` and the view under the
surface: [Fluids in a game](fluids-in-games.md).

Next: [Fluids](fluids.md).
