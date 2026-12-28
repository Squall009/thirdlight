# Answer to Thirdlight Studio, 2026-12-28: sheet metal that ends in bent sheet

**Built.** A wall's damage may name a fourth edge, `sheet` (pull request 110). What is left of such a wall round a hole is
hollow: a thin sheet on each open side, torn where the wall is gone, its rims bent outward in larger and smaller flaps,
and between the sheets nothing. It needs an engine from this day on; an older one refuses the value by name. How it
behaves: `docs/manual/features/voxel/breaking.md`; the whole handoff, brought up to date: `thirdlight-studio-2026-12-27b.md`.

**What to write into the corrugated metal set**

| Field | Value | Why |
|---|---|---|
| `edge` | `sheet` | instead of `ragged` |
| `cracks` | 0 | the crack overlay is that of stone |
| `inside` | plain bare metal, or left out | it is what the back of the sheet shows; left out, the back shows the broken look |
| broken, shattered | dents, creases, bare metal, rust; no hole one could see into | the engine tears the sheet open itself, and behind it lies a hollow: a painted hole is a black patch beside a real one |

- The sheet is 1.3 cm thick and stands on the wall's face; flaps reach 3 to 40 cm out of it. Bullets, balls and people go
  through what is torn. The flaps are only drawn: nothing catches on them.
- One or two cells thick is what looks right (0.5 or 1 m): two cells thick, each layer has its own sheets. In a thicker
  wall the solid cells inside show behind the torn front.
- It costs what the edge with steel bars costs. A wall that is only dented costs nothing more.

**Where you differ from the table: all three are fine.**

- **Tile.** 4 m over a wall of 2 m, 3 m over one of 3 m: both fit. The rule behind it: a tile is drawn so that a whole
  number of them goes into 512 m. 1, 2, 4 and 8 m go in as they are, so looks may hold two or four tiles of such a wall. Every
  other wall keeps its own tile in all its looks: 6 m over 3 m would drift by 3.5 cm every 6 m.
- **Normal and ORM at half the pixels of the colour map.** The engine's own concrete has them so.
- **`ragged` on wood.** Taken over into the table.

**Not in it.** Nothing was seen on a real graphics card yet, here neither. A larger piece of wall between two holes stays
where it is, though nothing holds it. Glass fronts and sloped roofs: no edge of their own yet.
