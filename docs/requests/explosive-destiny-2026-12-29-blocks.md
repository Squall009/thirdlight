# Answer to Explosive Destiny, 2026-12-29: loading the city faster, and trees that collide

**Built.** It needs an engine that holds the pull request this file came with.

## The city's blocks in one command

`importVoxels {world, file}` writes finished blocks from one file of the game folder, in one undo step. The file and a
short example that writes it: the manual's "Edits, undo, copy and paste", "Finished blocks from a file".

- Tried with this game's own `cityBoxes()`: 685,208 boxes, a 13.7 MB file, in 20 seconds; the undo took 5.
- **What you have to change.** `tools/build-game.mjs` writes the boxes to a file and sends the one command after the land
  is made, in place of the masked fills and `set`s. Give the boxes in the order they are laid now: later ones win.
- Shapes, roles and air (doorways, cellars) are per box. A material the project does not have refuses the whole file.

## Trees by stamping

Stamped trees already collide, stop bullets and light, and are drawn by levels of detail with no object or body each. The
game does not use them yet: its woods are instance sets with trunk bodies of their own.

- Make one scatter (`setDressing`) with the six trees as `large` species (`piece` picks one tree of a file that holds two)
  and name it on a material that is painted nowhere, so only your own places grow.
- `plantsAdd {world, file}` places them from a JSON list `[{dressing, species, at, yaw, scale}, …]`: the exact places of
  `woods.ts`, so the match server's own trunks still agree on where they stand.
- Tried with all 20,145 trees and this game's models: just under 2 minutes in one step, the undo 42 seconds.
- Then drop the instance sets and the trunk bodies.

**What is different.** A stamped trunk collides as whole blocks of 0.5 m, so it is a little thicker than it looks. If the
match server keeps its thinner round trunks, a shot that just grazes a tree can count there and be stopped on screen: let
it read the world's blocks, or widen its trunks to match.

**Not tried.** How the city plays with 20,145 stamped trees: frame rate, and how they look from far away.
