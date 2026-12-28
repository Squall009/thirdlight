# Handoff to Thirdlight Studio, 2026-12-27: voxel materials that break

Asked for by the owner. The page sent to Studio carries a picture of the concrete set (`packs/breakable-concrete`).

**Studio should deliver every building material as a small set: the whole wall, one or two broken walls, what it is made of inside, and its rubble.** The engine does the breaking. It swaps, blends and cuts the materials by itself, so Studio supplies textures and settings and needs no new models.

## What Studio has to change

1. Every graph for a wall, floor or roof gets more outputs beside the whole wall: broken, shattered, inside and rubble. All come from the same recipe and the same seed.
2. Heights are written in metres from one plane. White is the wall’s face in every map of a set. No map is stretched to its own range.
3. Holes follow the 0.5 m build grid, and no two cells look alike.
4. Reinforced concrete paints its steel bars at fixed places, because the engine’s real bars carry on from them.
5. The set-up file makes the extra materials first and the wall that names them last, with its damage settings.
6. A set is checked before it is delivered.
7. The Studio guide says how to make one.

Textures and damage settings can both be made now: the engine’s side is merged since 27 December 2026 (pull requests 103 and 104). **A project needs an engine from that day or later**, because an older one refuses a material that carries damage settings. The edge for sheet metal, `sheet`, needs an engine from 28 December (pull request 110).

## How a wall breaks in the engine

Walls are built of cells of 0.5 m. Each has a strength from 15 (whole) to 0 (gone), and hits lower it. A cell keeps its own material all the way, so to a game it stays concrete. Only what is drawn changes:

| Strength | The cell shows | Drawn with |
| --- | --- | --- |
| 15 | the whole wall | the whole material |
| 14 to 12 | cracks, more of them as it weakens | the engine’s crack pattern, or the kit’s own |
| 11 to 7 | broken: the face is off in places | the broken material |
| 6 to 1 | shattered: little of the face is left | the shattered material |
| 0 | nothing, and rubble lies below | the rubble material |

A hole is not cut out in cubes. The cells round it break along ragged chunks, and the faces of that break show the inside material. In reinforced concrete, real steel bars stick out of the break. The engine makes both the shape and the bars.

Neighbouring cells blend into each other over 0.4 m, and there the surface that stands higher shows. That is why heights matter more here than anywhere else.

## What to make for each building material

Five materials, each with the usual three maps. Only the whole wall and one broken look are required.

The concrete set, the first one built. Its holes differ in size, place and turn, and run on over about half of the cells’ sides.

| Material | Voxel use | Tile | Height depth | What it shows | If left out |
| --- | --- | --- | --- | --- | --- |
| Whole | construction | 4 m | as today, 0.01 to 0.04 m | the wall as Studio makes it today | required |
| Broken | construction | as whole, or a repeat of it up to 4 m | 0.10 m | about 40 % of the face left, holes 1 to 6 cm deep | required |
| Shattered | construction | as broken | 0.10 m | about 10 % of the face left, holes 2 to 7 cm deep | the wall goes from broken to gone |
| Inside | construction | 2 m | 0.04 m | the bare material, freshly broken: no face, no paint, no bars | a break shows the broken material |
| Rubble | terrain | 2 m | 0.12 m | loose pieces lying on the ground, 4 to 17 cm | nothing falls |

- One rubble, and one inside, may serve several walls of the same stuff.
- **Sizes:** the first concrete set has 512 pixels a metre: 2048² for the colour of a 4 m wall, 1024² for its normal and ORM. The engine’s full detail is 1024 pixels a metre, so 4096² for 4 m. The whole wall may use that while the rest stays at half.
- **File size:** the five materials of the concrete set are 8 MB together at 512 pixels a metre.

## Rules for the textures

### One wall in every stage

- **Same place.** Tiles are multiples of 0.5 m. The engine lays each map by its place in the world, so with one tile in all three the same pixel falls on the same spot of the wall. Where the whole wall’s tile is 1 or 2 m, broken and shattered may hold two or four of it: 4 m over a 2 m wall repeats less often. A wall of 3 m keeps 3 m in all three. No other pair fits: 6 m over 3 m drifts by 3.5 cm every 6 m.
- **Same face.** Where a broken map still shows the face, it is the whole wall’s: same colour, same joints, same pores. In the concrete set nine in ten pixels of it differ by no more than 5 of 255 in colour, and nineteen in twenty by less than 2 mm in height.
- **Same plane.** Height is 1 minus depth divided by the height depth, so white is the wall’s face everywhere. A pore 1 mm deep is 0.90 in a whole wall of 0.01 m and 0.99 in a broken one of 0.10 m. A face that sits 5 mm lower in one map draws a line along every seam.
- **Same damage.** Shattered has the holes of broken, wider and deeper. Nothing that was open closes again.

### Holes on the build grid

- The tile’s bottom left corner is a corner of the build grid, so a 4 m tile holds 8 by 8 cells.
- Vary the size, shape, turn and depth of the holes from cell to cell. The same hole in the middle of every cell reads as a grid at once.
- Let some holes run on into the next cell, and keep the face along other sides. A hole that reaches a side is cut off straight where the neighbour is still whole.
- Keep the deepest points just above black and the highest just under white. Cut-off heights show as flat patches.

### Steel bars, in reinforced concrete only

- Bars run both ways every 0.25 m: 0.125 m and 0.375 m from each cell’s corner.
- They are 16 mm thick. The upright ones lie in front with 18 mm of concrete over them, the level ones right behind.
- Broken and shattered show the same bars at the same places. The engine’s real bars leave the concrete there.
- Leave concrete clinging to the bars: over about half of their length in broken, about a tenth in shattered. No bar is bare from end to end.
- In a deep hole, paint the bar halfway down to the floor. A bar that stands high over a deep floor is drawn across the whole wall beside it.

### The three maps

- As today: colour with the height in alpha, normal with green up, and occlusion, roughness and metal in one.
- Make normal and occlusion from the same depths in metres, or light and shape disagree.
- No light, shadow or dirt in the colour.
- KTX2 with every mip level, square, sides a power of two. Colour as ETC1S, the occlusion map as either. **Normal as UASTC**, because ETC1S shows 4 by 4 pixel blocks on broken stone.

## The settings

The damage settings sit on the whole wall and name the other materials. The others carry none.

```json
{"materialId": "yard_wall", "name": "Yard wall", "shader": "standard",
 "params": {"color": "#ffffff"}, "textures": {}, "physical": {"profile": "stone"},
 "voxel": {
   "use": "construction", "tileMetres": 4, "heightDepth": 0.01, "blendMetres": 0.4,
   "surfaces": {"wall": {"albedo": "yard_wall_colour", "normal": "yard_wall_normal", "orm": "yard_wall_orm"}},
   "damage": {
     "looks": [{"material": "yard_wall_broken", "from": 11},
               {"material": "yard_wall_shattered", "from": 6}],
     "edge": "rebar",
     "inside": "yard_wall_inside",
     "rubble": {"material": "yard_wall_rubble", "share": 0.35}}}}
```

| Setting | Meaning | Start with |
| --- | --- | --- |
| `looks` | the broken materials in order, each from which strength down; one to four | broken from 11, shattered from 6 |
| `edge` | how the cells round a hole break: `square`, `ragged`, `rebar` for ragged with steel bars, or `sheet` for torn thin sheets with a hollow between them | `ragged`; `rebar` for reinforced concrete, `sheet` for sheet metal |
| `inside` | the material on the faces of the break; with `sheet`, on the back of the metal | the inside material; for sheet metal plain bare metal, or leave it out and the back shows the broken look |
| `rubble` | what falls, and which share of the broken wall it is | see the next table |
| `cracks` | the highest strength that shows cracks | leave out (14); 0 for metal |
| `hole` | from which strength down hardly anything of the cell is left | leave out |

- `blendMetres` is the same in whole, broken and shattered. Where two materials meet the smaller one counts, so a small value brings the square cells back.
- A painted or tinted wall needs its own broken and shattered colour maps, with the paint only on the face that is left. It can share their normal and ORM.
- Only the wall maps of the inside material are drawn, on broken faces that look every way. Give it no top and bottom, no joints and no large marks.

## Starting values by kind of wall

Concrete and sheet metal have been looked at in the engine, wood by Studio. The other rows are suggestions to start from; judge them by eye.

| Wall | Broken shows | Shattered shows | `edge` | Rubble share |
| --- | --- | --- | --- | --- |
| Reinforced concrete | face off in patches, stones in the concrete, first bars | bars everywhere, deep holes | `rebar` | 0.35 |
| Brick | brick faces and mortar gone in places | whole bricks missing | `ragged` | 0.35 |
| Cut or rubble stone | corners and joints gone | whole stones missing | `ragged` | 0.35 |
| Plaster over brick or stone | plaster off, the wall behind shows | most plaster off, the wall behind broken too | `ragged` | 0.2 |
| Wood | split and splintered boards | boards broken through | `ragged` | 0.1 |
| Metal sheet | dents, creases and scratches, first bare metal | deep creases, bare metal and rust, no holes | `sheet` | none |
| Sloped roof | tiles cracked or slipped | tiles gone, what is under them shows | no effect | 0.2 |

- For metal, set `cracks` to 0: metal does not crack like stone. Paint no hole one could see into: the engine tears the sheet open itself, and a hollow lies behind it.
- Build sheet metal walls one or two cells thick. In a thicker one the solid cells inside show behind the torn front.
- Sloped roofs wear the looks, but the engine does not cut them ragged yet.
- Floors and ceilings take the same set as walls. A material with separate floor or ceiling maps needs them in broken and shattered too.
- A kit’s own damage pieces are not used where the wall breaks `ragged`, `rebar` or `sheet`.

## How to deliver a set

- Finished files and a receipt, as today. The set-up file does the rest.
- Order in the set-up file: import the textures, make inside, rubble, broken and shattered, then the whole wall that names them. A name that does not exist yet is refused.
- For a kit, the wall and roof materials of the kit carry the damage settings. The broken ones need no kit, no build number and no damage pieces.
- Changing a wall that is already in a project: send only the `damage` part for it. The rest of the material stays as it is.
- Names: the wall’s own name with `_broken`, `_shattered`, `_inside` and `_rubble` behind it. If a project already has one of those names, the engine gives it another and keeps the set together.

A wall material cannot be added by itself from the editor today, only as part of a building kit. **Please add building materials as a thing of their own**, one entry for each set, so a project can take a brick wall without a kit.

## Check every set before it goes out

The right column is what the concrete set measures, so the limits are ones a set can meet.

| Check | Limit | Concrete set |
| --- | --- | --- |
| Kept face, colour against the whole wall | 8 of 255 for 9 in 10 pixels | 5 |
| Kept face, height against the whole wall | 2 mm for 19 in 20 pixels | under 2 mm |
| Open in broken but closed again in shattered | none | none |
| Face left in broken | 30 to 50 % | 42 % |
| Face left in shattered | 5 to 15 % | 10 % |
| Deepest points, cut off at black | under 1 % of the map | none in broken or shattered |
| Tile edges | no seam when the map repeats | none |
| Bars, concrete only | at 0.125 and 0.375 m of every cell, within 5 mm | on it |

Then look at one wall of 4 by 3 m with a hole blown in it, from 2 m and from 10 m away. From close by nothing may line up with the cubes. From far off no pattern may repeat from cell to cell.

## Not settled yet

- **Real depth from the height maps.** The engine can move the wall’s surface by its height map since 28 December (pull request 105). It is off until its cost is measured on a real graphics card. Nothing here has to change for it: the plane stays the same and the maps only go inward. Two things help it. Keep most of a surface between 0.8 and 1, and give shapes over 1 cm a slope of 1 to 2 cm instead of a cliff. Depths that looked right so far are 3.5 cm for brick, 5 cm for paving, 8 cm for cut stone and 12 cm for rubble.
- **Nothing here has been seen on a real graphics card yet.** All pictures so far come from a software renderer.

## Studio’s answer of 28 December

Studio accepted all seven changes and has built ten sets. Brick, plaster over brick, stone, blocks, logs and corrugated metal are among them. Studio differs in three places, and **all three are fine for the engine**:

- **Tile:** a wall keeps its 2 or 3 m, and broken and shattered use 4 or 3 m. That is the rule under “Same place”.
- **Edge:** wood breaks `ragged`. Corrugated metal gets `sheet`, the edge Studio asked for.
- **Normal and ORM** have half the pixels of the colour map, as in the concrete set.

Left to do in Studio, for corrugated metal: set `edge` to `sheet` and `cracks` to 0, and take painted holes out of its broken and shattered maps. Its inside material then shows on the back of the metal.
