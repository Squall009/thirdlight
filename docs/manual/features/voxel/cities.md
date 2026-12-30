# Cities from maps

A city can be built from flat images, as a landscape is from a heightmap:
four maps say where the ground, the buildings and the streets are, and a
small table says what the numbers in them mean and how each building looks.
The engine makes the walls, storeys, windows and roofs. Part of the
[voxel chapter](index.md); the stack it sits in is [Layers](layers.md).

## Import one

In the Inspector, a voxel world object's **Import city…**:

1. **Into**: a new world, or this one (its ground is replaced where the maps
   reach, and whole outside them).
2. **Maps**: the folder in the game folder that holds them (**Pick…** takes
   the folder of any of its pictures).
3. A material for each name the table uses. A project material of that name
   is chosen already (`office_wall`, `Office wall` and `office-wall` are one
   name).
4. **Under the ground**: what lies a metre below the streets.
5. **Windows from far**: on, the world's distance is stored at half a metre
   and distant towers keep their windows. It sets the object's *Brick bake*.

What was built is shown after, with anything in the maps that looked
unintended. The import is one undo step.

**A changed city is imported again** from the same folder: its layer is
built anew, with the materials, the place and the ground it had, and what you
sculpted, painted or placed by hand stays on top. Another folder adds a second
city.

## Over MCP: `importCity`

`{"op": "importCity", "args": {"world": "town", "folder":
"maps/town"}}`, with `materials {name: voxel id}`, `under`, `origin [x, z]`
and `layer` where needed
([`importCity`](../../reference/ops-detail-a-p.md#op-importCity)).
`queryVoxels {city: {folder}}` reads the table first and names the material
each name would take. Set the `voxelWorld`'s `bakeLevel` to `0.5` for distant
windows.

## The maps

One folder a city. All four images have one size and cover the same ground:
a pixel is 0.5 m, the first row is north (−z), the first column west (−x).

| File | Format | A pixel says |
|---|---|---|
| `ground.png` | 16-bit grey | the ground's height |
| `buildings.png` | 16-bit grey | the number of the building standing there (0: none) |
| `roofs.png` | 16-bit grey | the roof's height there over its building's ground floor (0: no building) |
| `surface.png` | 8-bit grey | the number of the ground's surface |
| `city.json` | text | what the numbers mean |

At most 8192 pixels (4 km) a side. The numbers are names, so the images are
exact: no smoothing, no resizing, no JPEG. A tower on a wider base is one
number with two roof heights; a courtyard is a patch of 0 inside a building.

## The table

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

| Field | What it is |
|---|---|
| `origin` | where the north-west corner lies in the world (metres) |
| `ground.offset` | metres added to every ground height |
| `surfaces` | the ground material of each number; it reaches a metre down |
| `groundFloor`, `storey` | heights in metres, the floor's half metre included (2.5 m or more) |
| `bay` | a window repeats every so many metres along a straight wall, the row of them centred on it |
| `window` | its width, height and the height of its foot over the floor |
| `wall`, `glass`, `roof` | material names |
| `interior` | `closed` (the default): solid behind its walls. `open`: floors, stairs and air, and a door |
| `door` | the pixel of the outside wall the door of an open building stands at; left out, the middle of the wall nearest a surface named a road or a street |

Metres are multiples of 0.5.

## What is built

- **The ground**, its top cell filled to its share, so a slope is soft.
- **A building** on one level: the highest ground under it, a foundation
  filling what lies lower.
- **Walls** half a metre thick round every part, corners whole. A ground
  floor's windows are shop windows, from half a metre up to a metre under the
  next floor. No window where another building stands against the wall.
- **Roofs** with a parapet of a metre.
- **An open building's** floors at each storey and a door 2 m wide and 2.5 m
  high; a ground floor window the door would cut is left out. **Stairs** lead
  from floor to floor in its tallest part, two lanes side by side. They take
  2 m by the height of the highest storey and 2 m more, inside the walls; a
  building without that room keeps its floors, and the import names it. Rooms
  are not made: build walls by hand, or place a [structure](structures.md).

The cells are a layer of the world itself, not structures, so a city of
hundreds of buildings streams as ground does, and a building breaks where its
wall's material does ([Breaking](breaking.md)).

## Maps that build well

Streets run north–south and east–west (a slanted wall is steps of half a
metre); corners lie on whole metres; the ground is level under each building;
a roof is the ground floor and whole storeys high; most buildings are closed
(an open one costs about four times the triangles). A map that breaks one of
these is built all the same and the import says which buildings it is about. It
is refused, with nothing changed, when the images differ in size, a number has
no row in the table, or a name has no material.
