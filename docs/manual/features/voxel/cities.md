# A city from maps: `importCity`

A city is made from four flat images and one small table: the ground, which
building stands where, how high its roofs are, the surface of every spot, and
a list that gives each building its style. The engine builds the walls,
storeys, windows and roofs from them. Thirdlight Studio makes such a folder; a
script or a paint program can too. Part of the [voxel chapter](index.md).

Put the folder into the game folder, make the materials its table names, then
use a voxel world object's **Import city…** in the Inspector (into a new
world, or into the world the object shows), or over MCP:

`{"op": "importCity", "args": {"world": "town", "folder": "maps/town"}}`
([all of it](../../reference/ops-detail-a-r.md#op-importCity)). The world is
there first (`createVoxelWorld {world: "town"}` makes an empty one).

## The folder

All four images have the same size and cover the same ground. A pixel is one
0.5 m column, the first row is north (−z), the first column west (−x). At most
8192 pixels a side (4 km).

| File | Format | A pixel says |
|---|---|---|
| `ground.png` | 16-bit grey | the height of the ground |
| `buildings.png` | 16-bit grey | the number of the building that stands here, 0 for none |
| `roofs.png` | 16-bit grey | the height of the roof here over the building's ground floor; 0 where there is no building |
| `surface.png` | 8-bit grey | the number of the surface |
| `city.json` | text | what the numbers mean |

```json
{
  "format": 1,
  "metresPerPixel": 0.5,
  "origin": [-256, -256],
  "ground": {"metresPerUnit": 0.01, "offset": 0},
  "roofs": {"metresPerUnit": 0.01},
  "surfaces": {"1": "road", "2": "pavement", "3": "grass"},
  "styles": {
    "office": {
      "groundFloor": 4, "storey": 4, "bay": 4,
      "window": {"width": 3, "height": 2.5, "sill": 1},
      "wall": "office_wall", "glass": "window", "roof": "roof_felt"
    }
  },
  "buildings": [
    {"id": 1, "style": "office", "interior": "closed"},
    {"id": 2, "style": "office", "interior": "open", "door": [412, 233]}
  ]
}
```

| Field | Meaning |
|---|---|
| `origin` | metres: where the north-west corner lies in the world |
| `ground.offset` | metres added to every ground height |
| `surfaces` | the ground's material for each number: a material whose voxel use is terrain |
| `groundFloor`, `storey` | metres, the floor slab included; at least 2.5 |
| `bay` | a window repeats every so many metres along a wall |
| `window` | its width and height, and `sill`, the height of its foot over the start of the storey |
| `wall`, `glass`, `roof` | materials whose voxel use is construction |
| `interior` | `closed`: solid behind its walls; `open`: rooms one can walk into |
| `door` | open buildings: the pixel of the outside wall where the main door stands; left out, the middle of the side with a road nearest in front of it (a surface whose material has "road" or "street" in its name) |

A material is named by its id, or by its name. Every measure of a style, and
the origin, is a multiple of 0.5 m.

**The maps have to agree with the table.** Everything is checked before
anything is written, and a refusal (`city_invalid`) names what is wrong, the
first place and how often: a number the table lacks or a building the map
lacks, a roof without a building or a building without a roof, a roof that is
not `groundFloor` plus whole storeys, ground that is not level under a
building, a material that is not there or has another use, images of another
size or depth. A file that is missing is `city_unreadable`.

## What is built

- **Ground**: each column up to its height in its surface's material, over
  whatever ground the world had there.
- **Foundation**: under each building down past the lowest ground beside it,
  so no gap opens where a street falls away.
- **Walls**: half a metre thick. A tower on a wide base is one building with
  two roof heights, a courtyard a patch of 0 inside a building: their walls
  come from the heights alone.
- **Windows**: whole bays in the middle of every straight stretch of outside
  wall, in each storey. None where another building touches, or where the main
  door would cut into one.
- **Roofs**: flat, the top half metre.
- **In an open building**: a floor in each storey, one door of 1 × 2 m, and
  stairs from floor to floor in its tallest part. The stairs take 2 m by the
  height of the highest storey and 2 m more. The answer's `city.withoutStairs`
  lists the buildings no part of which has that room, `withoutDoor` those with
  no straight wall a door fits in.

Pitched roofs, balconies, inside walls and anything round or turned are not
in the maps: build them by hand, or place them as models.

## Afterwards

The city is one [layer](layers.md) of the world, under the hand edits, roads
and props: what you sculpt, paint or place on it stays when the city is
imported again. A world that was no stack becomes one.

- **Changed maps**: import the folder again. The same layer is written again
  (`layer` names one, for a world with several).
- **Undo** takes one import back as a whole; redo puts it back.
- **Off** in the Layers panel shows the world without the city.
- Walls made of a material that breaks can be shot to pieces
  ([Breaking](breaking.md)) like any wall.

## Far away

Past about 150 m the world is drawn from coarser cells than a window, so
towers lose their windows. The voxel world's **Brick bake** at 0.5 m keeps
them farther out ([Streaming](streaming.md#the-far-field)), for more disk.
Open buildings cost several times the triangles of closed ones: keep `open`
for those a player should enter.

Next: [The world editor](world-editor.md).
