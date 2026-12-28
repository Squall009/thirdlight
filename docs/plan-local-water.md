# Plan: water that moves, near the player only

**Status: built 2026-12-28; its cost on a real graphics card and on the Iris Xe is not measured yet** (owner 2026-12-28: "put water simulation on your work list. We need
it to be performant, limited per frame work and localized only. I don't want to pay for water moving a km away.").

Read as: water that flows, floods, drains, surges and sloshes where a game opens the ground or a wall, with the wakes and
splashes there already are. Waves on open water stay the fluid shader's; they cost nothing here.

## 1. What was there

The settle (phase 49) moved whole fill steps from cell to cell. A tick was bounded in cells, not in what it cost:

- A dam burst between two halves of an 80 m basin cost 24 ms a tick at the median and 125 ms at most, against its slice of
  2 ms: each cell a step off level searched up to 1,024 cells round it for a place to put one step. It still moved after
  150 s of game time.
- Nothing asked how far away the water was: it moved wherever the world was loaded.
- Water had no momentum: it spread like syrup, and never ran up a wall or swung back.
- Each tick could write, and so derive and draw again, every chunk it touched, 20 times a second.

## 2. Part 1: the flow (built)

Shallow water over the voxel columns (`voxel/src/water/settle.ts`): spans (a column's open run and how deep it stands)
joined by pipes that keep their speed. Levels, holes in walls, floors over floors and tunnels under pressure all go
through the same two things.

| Asked for | How |
|---|---|
| Localized | At the full rate within 48 m of a player or a view, a quarter of it out to 96 m (less where less of the world is loaded), frozen beyond: cells written, nothing held, no work. It goes on when somebody comes back |
| Limited work a frame | A tick (20 a second) moves at most 5,120 columns, reads 16,384 cells and writes 2 chunk columns, each at most 5 times a second. More water than that moves slower, never dearer |
| Performant | Water at rest sleeps by 4 m tiles; tiles that hardly move take every fourth turn. What a tick reads lies side by side in arrays |

The same dam, same machine (a shared 4-core container, not the target): 1.7 ms a tick at the median, 5 ms at most.

What a game notices: `ctx.water` answers the moving surface and its speed as they are held, so a surge carries bodies and
swimmers. Depth is exact while held; cells stand within a step of it, so a flood let go and picked up again may be up to
half a step (1.7 cm) a column off.

Limits, by choice:

- Water stands on its floor within a column at once, so a fall has no time in the air (its sides and mist are drawn as
  before).
- Past the reach water is a wall to the water that moves: a lake longer than that drains only as far as it reaches.
- Online, each machine moves its own water round the players it knows, as it did before.

## 3. Part 2: the picture (built)

The cells are written 5 times a second in steps of 3.3 cm, so a surge would be drawn in steps. The page gets the held
surface of the tiles that moved (heights, at most what a tick moved) into one table of 256 × 256 columns round the eye
(0.5 MB on the graphics card), and the near water's vertices are raised to it, gliding between ticks, with their slope
from it. No mesh is made for it and no pass runs; a page with no moving water sends and uploads nothing.

Pictures of a dam breaking in an exported game (software graphics, 800 × 450) showed two things to put right:

- **Water that changed while playing was drawn in the wrong place.** The mesh that replaces a chunk's water alone was
  never put where its chunk stands, so all of it was drawn at the world's origin. Older than this work.
- **A foam line across the flood** where its surface stepped down a row of cells, taken for a shore. It is none now.

Left as it is: a flood's front on flat ground follows the half-metre columns, so its edge is drawn in small teeth.

## 4. To be measured by the owner

Its cost on a real graphics card and on the Iris Xe's processor. Nothing here has run on either.
