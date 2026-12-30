# Request from Explosive Destiny, 2026-12-30: stamped plants that break

Dan wants everything that is built on the map to be breakable. Walls, roofs and every kind of ground are by now (the game's
[pull request 68](https://github.com/Squall009/explosive-destiny/pull/68)). What stands on the map as one piece is not, and that needs the engine.

**Checked against** `main` at `c1b1ba477`, by reading code and manual; nothing was run for this request.

## What happens now

Kiosks, boathouses, site cabins, fences, containers and some 27,000 trees stand on the map as large plants (`plantsAdd`), because thousands of
objects cost too much. The player blows up a house, and the fence in front of it does not have a scratch. Only what is an object of its own breaks:
the trees and cars of the old city block.

- `plantsErase`, `plantsMove` and `plantsRestore` are editor commands. `ctx.voxels` has nothing for plants, so a script can neither find one nor
  take it out.
- `ctx.voxels.dig` leaves the model in the picture: what is drawn comes from the list of plants, which no edit in a running game changes.
- **One thing to look at:** the game's note says that a dug plant also stays as an obstacle. From the code we would expect a dig of the plant's own
  cells to empty them. Either way a script cannot tell which cells are a plant's.

## What we ask for

For scripts, while the game runs:

1. **Find:** which plants stand within a radius of a spot, and which one a ray or a voxel hit belongs to. For each: a lasting id, species, place, turn, scale.
2. **Take out and put back:** one plant by its id. Its drawing, cells, collision, light and paths change together.
3. **Swap (best):** the same place with another piece of the same model, `whole` for `stump`, or `whole` for `wrecked`. A fence that loses one
   panel and a tree that leaves its stump both come from this.
4. **Kept with the voxel edits:** in `ctx.voxels.save()`, for a tile that is loaded later, and small enough to send to a player who joins late.

It must hold for many at once: a large charge takes a dozen plants in one step. The match server is plain Node and decides every hit, so the ids have
to be the same on every machine and readable from the exported game.

**Done when** a script takes out a fence and swaps a tree for its stump in an exported game, a player walks and shoots through the gap, both are still
gone after walking 500 m away and back, and a save brings them back as they were left.

Any game with a forest and an axe needs the same. The game's own note is section 32 of its `docs/feedback/thirdlight.md`.
