# Scatter: what grows on a voxel material

A **scatter** says what grows on the ground of a voxel world: grass,
flowers, reeds, pebbles. A voxel material names one scatter, and wherever
that material is the surface, the scatter's plants appear by its rules.
Its ground **cover** is never placed by hand and nothing of it is stored: it
is made again from the voxels whenever the ground is sculpted, painted or
flooded, in the editor's Scene view, in Play and in an exported game alike.
Its **large** species (trees, bushes, rocks) are placed by the editor,
stored by tile and stamped into the world ([Large species](#large-species)).

Stored names keep the older word **dressing**: the file `assets/dressings/<id>.dressing.json`, the material's `voxel.dressing`, the fields (`dressingId`, `dressingFormat`), the ops `setDressing` and `deleteDressing`, the type `DressingDef` and the Problems codes; the editor, this manual and the tool texts say scatter.

What a voxel world and a voxel material are: [What a voxel world is](world.md) and [Voxel materials](materials.md).
The mode that sculpts and paints the ground, and reads the rules at a
point: [The world editor](world-editor.md).

## The short way: the Basic Kit's meadow

A new project has no plants and no scatter. The engine's Basic Kit brings
a starter set:

1. **Create → Basic Kit** in the Project window. Among its items are four
   plant models (`basic-grass`, `basic-flower`, `basic-reed`,
   `basic-pebbles`) and three scatters: **Meadow**, **Shore** and
   **Gravel**.
2. Select the scene's voxel world object and press **Edit world**.
3. On **Sculpt** (Add) or **Paint**, an empty palette offers **Make a grass
   material**: a plain green ground material that names the Meadow. The
   **Rules** rail offers the same for **Shore** and **Gravel**.
4. Add or paint ground with it. Grass grows on it under open sky; flowers in
   patches and along the edge of another material (a path); reeds where
   water stands 5 to 70 cm deep on it.

The kit brings no voxel material of its own, because a voxel material's id
belongs to the project (two materials with one id are refused). That is why
step 3 makes one. Through the API the same is one
[`setMaterial`](../../reference/ops-detail-s-w.md#op-setMaterial):

```json
{"op": "setMaterial", "args": {"material": {"materialId": "grass", "name": "Grass",
  "shader": "standard", "params": {"color": "#6f8f45"}, "textures": {},
  "voxel": {"id": 3, "use": "terrain", "dressing": "basic-meadow"}}}}
```

| Scatter | Meant for | What it grows |
|---|---|---|
| **Meadow** (`basic-meadow`) | a grass ground | grass (7 clumps a m²) on dry ground under open sky, thinning on slopes over 40°; flowers in soft patches and within 1.5 m of another material's edge, never within 2 m of a building; reeds where water is 5–70 cm deep |
| **Shore** (`basic-shore`) | a bank of sand or mud | reeds in the shallows, pebbles in patches at the waterline, thin grass on the dry part |
| **Gravel** (`basic-gravel`) | a road or a yard | pebbles in patches, grass tufts within about a metre of its edge |

The four plants are small on purpose (42, 39, 42 and 45 triangles up close,
3 to 7 far off, one 128 px colour texture between them, no collision): they
are placeholders to build with, and a project replaces them with its own
models.

## A scatter

A scatter is its own file (`assets/dressings/<id>.dressing.json`) and an
item of the Project window. It is an **ordered list of species**. One
species:

| Field | What it is |
|---|---|
| `model` | the model asset placed |
| `piece` | one piece of the model's file (the name of its `<piece>_LOD0` node without the suffix); left out: the whole file. One kit file of fifteen foliage cards dresses the ground a card at a time, a species a card |
| `class` | `cover`: small plants made near the camera (this page). `large`: trees, bushes, boulders, placed by the editor and stamped into the world ([Large species](#large-species)) |
| `density` | candidates a square metre (0.0001–100). Each is kept where every condition holds; where a condition fades, that share of them |
| `spacing` | metres kept between this species' own plants (0: none; a cover species at most 8, a large one at most 100) |
| `clearOthers` | metres other species' plants keep from this species' plants (0: none; a cover species at most 8, a large one at most 100): [Keeping species apart](#keeping-species-apart) |
| `scale` | `[min, max]`: each plant's random size |
| `yaw` | each plant is turned about up by a random angle from 0 to this (360 when left out) |
| `align` | 0 stands upright, 1 stands square on a slope (cover only: a large plant stands upright) |
| `hang` | cover only: `+x`, `-x`, `+z` or `-z`, the model's axis turned to point down the slope under each plant ([Hanging down a slope](#hanging-down-a-slope)); with it `yaw` is a spread round the fall line (0 when left out) |
| `float` | cover only: `true` stands each plant on the surface of the water over its ground, level ([Floating on water](#floating-on-water)) |
| `sink` | metres each plant is lowered into its ground (0 when left out; a large plant's foot is placed lowered, so its tiles are made again) |
| `seed` | another whole number gives other positions, sizes and turns |
| `conditions` | where it grows (below). None: on every surface of the materials naming the scatter |
| `coverDistance` | cover only: metres from the camera the cover reaches, thinning out to nothing there (40 when left out) |
| `castShadow` | large only: its plants cast the sun's shadow (off when left out; ground cover never casts) |
| `shadowDistance` | large only, with `castShadow`: only plants within this many metres of the camera cast (left out: every drawn plant). The card writes 40 when it turns shadows on |
| `blobShadow` | large only: a soft dark disc of this radius (metres) on the ground under each plant near the camera (none when left out) |
| `impostorSize` | large only: a plant smaller on screen than this share of the view's height draws as an impostor, a flat picture of the model (left out: its model all the way) |
| `bendAway` | how readily the plants give way to a passing interactor, a factor on its push (0: never; 1 when left out) |
| `lod` | the plants' own `{screenSizes?, cullSize?}` in place of their model's (as `setAssetOptions` takes them; left out: the model's): a shrub sharing a tree's file switches at its own sizes |

**What an impostor costs, and what you see.** An impostor is opt-in: a species
without `impostorSize` draws its model's levels as far as plants are drawn (its
last level kept, not culled at the model's cull size). With
it, the page bakes one atlas a model (about 10.7 MiB of GPU memory: two 1,024²
textures with their mips) the first time a plant of it is drawn, once the model's
textures have arrived, spread over a few frames; until it is baked the plants
keep their model. The atlases share the quality level's **impostors** memory
budget (48 MiB at low, 80 at medium, 120 at high: four, seven and eleven
models at once). An atlas no plant draws and no species asks for any more (its
model swapped, the species gone) is let go, its memory with it. A model past the
budget is not baked, its plants keep their model's last level, and a problem line
says so (`impostor_budget`, once; the page's diagnostics count it); it is baked
once an atlas is let go or the quality level gives more room. Each far plant then costs two
triangles. Close to its switch an impostor reads softer and a little paler than
the model (it is a picture of the model from the nearest of 64 directions); set
`impostorSize` small enough that the switch lies where the tree is a few dozen
pixels tall.

Each drawing field left out draws as before the field existed. A field of
the other class is refused, saying why (`coverDistance` on a large species,
a shadow, disc or impostor size on a cover species). Changing only how a
large species is drawn (all of these but `sink`) makes no plant tile again.

Every field of the record:
[`DressingDef`](../../reference/types-a-f.md#type-dressing-def).

**A species grows only on materials that name its scatter.** A species
with no `material` condition grows on all of them; that is how the kit's
scatters work in any project. The `material` condition narrows it further
(of the materials naming the scatter, only these ids).

**A scatter is shared.** Every material that names it grows by it, and a
change to it changes them all at once.

**The order matters to positions, and to ties.** A species' place in the
list picks where its candidates fall, so moving an entry up or down, or
removing one before it, moves its plants. Species give way to each other
only by their `clearOthers` ([Keeping species apart](#keeping-species-apart)),
where the list's order settles a tie.

### Keeping species apart

`spacing` keeps a species' own plants apart; `clearOthers` keeps **other**
species' plants off it: no grass inside a trunk, bushes a few metres from the
trees, flowers out of the reeds.

- Two plants of different species closer than the **larger** of their two
  `clearOthers`: the one whose species keeps more stays, the other is not
  placed. Equal: the earlier species stays (large before cover, then the
  scatters by id, then the list's order). Grass at 0 and a tree at 1.5:
  no grass within 1.5 m of a tree.
- Each plant is judged against the other species' plants as that species'
  own rules place them, not after they gave way themselves: a bush cleared
  by a tree still keeps grass off where it would have stood. This keeps
  every place decided by its own neighbourhood, whatever is made first.
- Between scatters too: a meadow's grass gives way to a wood's trees on
  the next material.
- **Cover and large plants**: a large plant always stays (it is placed in
  the editor and stamped). Cover reads where it stands from the world's
  cells: the **solid cells** its model's stamp leaves (its `_COL` parts: the
  trunk), and keeps off them by the larger of the two distances, measured
  from the cells. A tree model without `_COL` parts leaves no solid cells:
  give it a trunk collider. A hand-placed object of the same model, stamped,
  keeps cover off the same way.
- Large plants among themselves: measured between their places across the
  ground.

```json
{"model": "oak", "class": "large", "density": 0.02, "spacing": 6, "clearOthers": 1.5}
```

## The eleven conditions

Each is checked against the surface under a candidate: the top of ground, a
cave's floor, a storey's floor, a roof. A condition left out is "any".

| Condition | Form | Reads |
|---|---|---|
| `material` | a list of voxel material ids | the surface cell's material |
| `role` | a list of `terrain`, `wall`, `floor`, `roof`, `foundation`, `stair`, `pillar` | what the surface cell is |
| `slope` | a range, degrees | 0 level to 90; a wall standing beside the ground does not count as slope |
| `height` | a range, metres | the surface's height in the world |
| `sky` | `true` or `false` | `true`: nothing solid over it; `false`: under cover (a cave, a room) |
| `wetness` | a range, 0–7 | the painted wetness |
| `waterDepth` | a range, metres | water standing on the surface; 0 dry |
| `materialEdge` | a range, metres, 0–8 | distance to the nearest surface of another material |
| `construction` | a range, metres, 0–8 | distance to the nearest wall, floor or building |
| `noise` | a range over 0–1, with `scale` (m) and `seed` | a patchy pattern across the ground; it stays put when the ground is sculpted |
| `area` | a list of boxes `{grow, min, max}` in world metres, `grow` `inside` or `outside` | where the surface is: it grows only in its `inside` boxes (when it has any) and never in an `outside` box |

A **range** is `{min?, max?, fade?}`. Inside it the condition holds fully.
With a `fade`, it falls off over that many units past an end instead of
stopping dead, which thins the plants there instead of ending them at a
line. The two distances are searched 8 m out: a value of 8 means "none
within 8 m".

Three things to know:

- **Leave `waterDepth` out and the species also grows under a lake.** Grass
  wants `{"max": 0}`.
- **Do not fade a water depth's lower end**: `{"min": 0.05, "fade": 0.1}`
  puts half the reeds on the dry bank.
- The distances are measured along the surface the plant stands on, not
  through the air: a cave's floor does not read the meadow over it.
- **An `area` box is a place, not a fade**: a point is in it or not (its
  faces count as in), at the surface's own height, so a box over a hill's
  top leaves its foot growing. Keep a tactics board, a farm plot or a quest
  clearing free of trees with one `outside` box over it (a metre past its
  edge), instead of erasing plants one by one:

  ```json
  "conditions": {"area": [{"grow": "outside", "min": [96, -10, 40], "max": [114, 40, 58]}]}
  ```

  Changing only a large species' boxes makes again only the 256 m plant
  tiles the old and new boxes reach; giving a species its first `inside`
  box (or taking its last) changes where it grows everywhere, so every tile
  of its ground is made again. A painted mask is not there yet: boxes only.

## Recipes

Each is one species entry.

Grass on open, dry ground, thinning out on steep slopes:

```json
{"model": "basic-grass", "class": "cover", "density": 7, "scale": [0.75, 1.3], "align": 0.3,
 "conditions": {"slope": {"max": 40, "fade": 10}, "sky": true, "waterDepth": {"max": 0}}}
```

Reeds in the shallows:

```json
{"model": "basic-reed", "class": "cover", "density": 3, "spacing": 0.3,
 "conditions": {"waterDepth": {"min": 0.05, "max": 0.7}}}
```

Moss on a cave's wet floor (paint the wetness with the world editor):

```json
{"model": "moss", "class": "cover", "density": 5,
 "conditions": {"sky": false, "wetness": {"min": 3}}}
```

Flowers at a path's verge, not against a house:

```json
{"model": "basic-flower", "class": "cover", "density": 2, "spacing": 0.35,
 "conditions": {"sky": true, "waterDepth": {"max": 0}, "materialEdge": {"max": 1.5, "fade": 0.5}, "construction": {"min": 2}}}
```

A fringe of weeds where a wall meets the ground:

```json
{"model": "weeds", "class": "cover", "density": 6,
 "conditions": {"role": ["terrain"], "construction": {"max": 1}}}
```

Vines hanging down a cliff (the model a strand running along its `-z` from its origin):

```json
{"model": "vine", "class": "cover", "density": 3, "align": 1, "hang": "-z", "yaw": 20,
 "conditions": {"slope": {"min": 60}}}
```

Clover in patches about 8 m across:

```json
{"model": "clover", "class": "cover", "density": 4,
 "conditions": {"sky": true, "noise": {"min": 0.6, "fade": 0.1, "scale": 8, "seed": 2}}}
```

## Hanging down a slope

A vine, a curtain of moss or an icicle should fall down a cliff, not point
every way. `hang` names the model's axis that points down the **fall line**
(the way water would run down the ground under the plant):

- With `align` 1 the plant stands square on the face and the axis lies
  along it, pointing down: a strand modelled along `-z` from its origin,
  hung by `-z`, runs down the cliff from where it grows.
- With `align` 0 the plant stands upright and the axis points downhill
  across the ground (a fallen-leaf drift, a scree fan).
- `yaw` becomes a spread: each plant is turned off the fall line by up to
  half of it either way (`"yaw": 20`: ±10°). Left out, every plant points
  straight down.
- Level ground has no fall line (under about a degree): plants there turn at
  random, a whole turn.

On the card: **hang by** under **lean**; with it set, **turn** reads
**spread**.

## Floating on water

Lily pads, duckweed, floating leaves and litter lie on the water, not on the
bed under it. With `"float": true` a cover plant whose ground has liquid
standing on it stands on that liquid's surface, level (its `align` has no
slope to lean to there). Its conditions are still the bed's: `waterDepth`
picks how deep the water under it is, so `{"min": 0.3, "max": 1.5}` keeps
lilies off the shallows and out of the deep middle. On dry ground (where a
species' conditions let it grow there) it stands on the ground as any plant.

```json
{"model": "lily", "class": "cover", "density": 2, "spacing": 0.6, "float": true,
 "conditions": {"waterDepth": {"min": 0.3, "max": 1.5}}}
```

The water's surface is the level its cells hold (a cell's fill, in
fifteenths of a cell), and a moving river's waves are not followed (a plant
sits on the still level). `sink` lowers it into the water (a pad half under: 0.02).

## Sparser, denser, different: variants

How much grows is the material's, not the brush's. To have the same ground
grow less, more or other plants, make a **material instance** of it with a
voxel id of its own and give the instance another scatter. Paint with the
variant where the meadow should be thin. A variant that names no scatter
grows what its parent grows. It cannot name "nothing": give it a scatter
with no species.

## In the editor

**The Scatter card** is on a material's Inspector, under **Voxel use**
(select the material in the Project window). It shows for ground and
construction materials, not for a liquid or a gas.

- **scatter**: pick one, or **new** to make an empty one and name it here,
  or "nothing grows" to clear it. On a variant the empty choice is "the
  parent's".
- **name**, and under it who shares the scatter.
- **Each species** is a folded line (its model, class, density and how many
  conditions it has) with **↑**, **↓** and **remove**. Unfolded: its model,
  its **piece** (shown when the model's file holds several pieces: one of
  them, or the whole file; picking another model goes back to the whole
  file), its **levels** (read from the model's file: the triangles each
  `_LOD<n>` level draws, where each after the first takes over for a copy at
  scale 1, and the last level against the count advised for its class; see
  [Problems for a species' model](#problems-for-a-species-model)), class,
  density, spacing, scale, turn, lean and seed, then **How it
  is drawn** (sink and bend away; a cover species' reach; a large species'
  **casts shadow**, its **shadow within** distance, **blob shadow** and
  **impostor size**: an empty field is the default; changing the class drops
  the other class's fields), then **Where it grows**: ticks for materials and roles, a choice for the sky, a row of
  **min, max, fade** for each range (the noise also has its scale and seed),
  and **Area**: **add box** adds a 16 m box round the world's origin, kept
  out of; type its corners (x, y, z in metres) and choose **kept out of** or
  **grows only in**; **remove** takes it off. An emptied field is an open
  end; a condition with every field empty is off.
- **add species**: pick a model.
- A scatter is **deleted** in the Project window (select it, **delete**).
  It is refused while a material still names it: clear that material's
  scatter first.

There is no Apply and no preview window: each change is one command and one
undo step, and the Scene view grows the cover again as it arrives. Cover
shows within about 40 m of where the view looks, so work close.

**The Rules rail** of the [world editor](world-editor.md#rules) answers "why
is nothing growing here": move over the ground and it lists every species of
that material's scatter as growing (with its share) or not, with the
condition that fails and the number read there.

## Through the API

The same commands, with `tl_command` over MCP:

- [`setDressing`](../../reference/ops-detail-s-w.md#op-setDressing)
  `{dressing}` creates or replaces one scatter, whole:

  ```json
  {"op": "setDressing", "args": {"dressing": {"dressingFormat": 1, "dressingId": "heath", "name": "Heath",
    "species": [{"model": "basic-grass", "class": "cover", "density": 3,
                 "conditions": {"sky": true, "waterDepth": {"max": 0}}}]}}}
  ```

- A material names it with [`setMaterial`](../../reference/ops-detail-s-w.md#op-setMaterial):
  `"voxel": {"id": 3, "use": "terrain", "dressing": "heath"}`. A scatter
  the project lacks is refused (`dressing_missing`), and so is one on a
  liquid or a gas.
- **The first time a large species' model is named** (by `setDressing`, or
  by `setMaterial` naming a scatter that holds it), the backend makes its
  two stamp materials (`mat-<model>-solid` and `-cover`, voxel materials
  with the next free ids, flat colours from the model) and its stamp
  settings (`setAssetOptions` with `voxelStamp`), each a command of its
  own run after yours in the same undo step. The answer lists them in
  `followed` and gives `stepRevision`, the revision after them: **send your
  next command at `stepRevision`** (MCP's `tl_command` answers it as
  `nextExpectedRevision`); one sent at the answer's `revision` is refused
  `revision_conflict`.
- [`deleteDressing`](../../reference/ops-detail-a-r.md#op-deleteDressing)
  `{dressingId}`: refused while a material names it; clear the material's
  field first.
- Read them with `tl_content_query` or `queryGameConfig` (`dressings`,
  and each material's `voxel.dressing`).
- The Basic Kit is added with `POST /api/v1/projects/<id>/packs/basic-kit`
  (the editor's Create → Basic Kit): one undo step.

A script reads the numbers a rule reads with
[`ctx.voxels.surfaceAt`](scripting.md#surfaces-surfaceat)
(`{ distances: true }` for the two distances).

## Which to use

Use the editor to tune: density and conditions are judged by eye, with the
Scene view growing each change and the Rules rail explaining a bare spot.
Use the API to copy scatters between projects or to write many species
from data.

## What cover does and does not do

- **It is drawn near the camera only**: within 40 m (a species'
  `coverDistance`; never past the quality level's cover reach). From 60 % of
  that reach it thins and each clump shrinks, to nothing at the reach: no
  full-sized clump stands at the line.
- **Past it the ground takes the cover's colour.** The ground of a material
  whose scatter grows cover is tinted toward the cover's mean colour by as
  much as the clumps have thinned away, the whole tint at the reach and
  everywhere farther (far terrain included), so a meadow keeps its colour
  where its grass ends. Only at shallow view angles: seen from above or on
  a hillside facing you the ground keeps its own green (the plants would not
  hide it there), and the farthest terrain (the coarsest far bricks) is never
  tinted. The colour is read from the species' models as drawn
  (a mapped material's colour and texture, else the file's own; the texture
  where the model's UVs fall, so plants sharing one atlas each keep their
  own colour), weighed by
  how much ground each species covers (density, no more than its spacing
  lets stand, × the area the model's triangles hide seen from above × its mean size²; at most the whole
  ground). Conditions are not weighed: a species that grows in patches counts
  as if it grew everywhere. Nothing is stored; edit a species and the tint
  follows the next time the page reads its cover. `?coverTint=off` on a
  page's address leaves the ground untinted, to compare.
- **It keeps clear of static props.** An object marked **Static** that has a
  model keeps the plants out of its box (its collider, else its model's
  bounds). An object not marked Static is grown over. A tree model with no
  collider clears its whole crown's footprint: give it a trunk collider.
- **It grows on structures too.** A structure's floors, stairs and roofs
  grow by their materials' scatters as the ground does (a ruined floor's
  chips and moss, a roof's lichen), in the structure's own grid: the plants
  stand and turn with the structure, and move with it in the editor. The
  world's ground under a structure's floor grows nothing (the structure
  closes it). Its `large` species grow on the world's ground only (not yet on
  a structure's floors).
- **It follows edits**: sculpt, paint, flood or drain, and the plants of
  the chunks round the edit are made again.
- It does not collide, and it casts no shadow (it receives them; a cover
  species cannot be given one). Plants
  wearing a foliage material sway in the scene's wind and part round
  interactors ([Wind](../environment.md#wind), [Foliage gives way to
  interactors](../environment.md#foliage-gives-way-to-interactors)).
- A species' `model` is not refused when it is missing (deleting a model a
  scatter names is not refused either): that species grows nothing, and
  Problems lists it ([below](#problems-for-a-species-model)). Its `piece` is
  checked when it is set: a piece the model's file does not hold is refused,
  naming the file's pieces. A model imported again without that piece keeps
  the scatter as it is, grows nothing of that species until another piece
  is chosen, and Problems lists it.
- **A blade seen from behind is shaded darker** than one seen from the
  front, so a clump has light and dark blades whatever its colours. This is
  how the foliage material lights a two-sided face today.
- Where cover is first drawn the page can stall for a moment (a long frame
  as the first plants of a place arrive).
- `large` species are not cover: see [Large species](#large-species).

## Large species

A species of class `large` (a tree, a bush, a boulder) grows by the same
fields and the same eleven conditions as cover, but it is not made near the
camera: the editor **places** its plants on the world's ground and
**stamps** each one into the world's cells, as a static prop is stamped
([Stamped props](props-and-plants.md#stamped-props)). Walkers go round a trunk,
bodies rest on a rock, light stops at a trunk and passes partly through a
crown, ground cover keeps off its foot, and from far off it is part of the
far field in its two stamp materials' colours. **No plant is a scene
object**: a large world holds them by the hundred thousand.

- **Where they grow**: on the ground of every material naming the scatter
  where the conditions hold, one candidate a `1 / density` m², none within
  `spacing` of another of its species (up to 100 m), each its own size and
  turn from `scale` and `yaw`; never on a hand-placed prop's foot. A plant
  stands upright.
- **When they are made again**: a change of a scatter's large species, or of
  which scatter a material names, makes again the 256 m tiles where that
  material lies (a cover-only change makes none); a sculpt, paint or
  structure change makes again the tiles round it. Each belongs to the step
  of the command that caused it, on the one undo line, and is made just
  after the command answers.
- **By hand**: the world editor's **Plants** rail
  ([world editor](world-editor.md#plants)) picks one, moves it, deletes it,
  restores it or adds one of a species, and its **Grow** and **Clear**
  brushes grow a species in, or take every plant out, round a click; a hand
  edit is kept through every later regeneration (an edit whose plant is gone
  is kept and reported).
- **How hand edits last**: an erase (by Delete or Clear) holds the plant's
  candidate, so the rules never grow it again while the candidate stands,
  through any change of the ground, the conditions or the sizes. A change of
  the species' `density` or `seed`, or of its place in the scatter's list,
  moves its candidates: the erases then name none (kept and reported as
  misfits) and the new plants stand where the rules put them; clear them
  again. An added plant (by Add or Grow) is the hand's alone: no rule change
  takes it away or moves it, and the rules' plants are not kept clear of it
  (a new rule plant may stand beside it: Clear takes either).
- **Grow** (`plantsAdd` with a `radius`): the species' own candidates in the
  brush (its density, spacing, size and turn ranges, its sink), on ground
  whose material names its scatter, its conditions not asked; none within
  its `spacing` of a plant of its species standing, or within the larger
  `clearOthers` of another species'. Each is stored as an added plant. Where
  the rules' plants already stand it adds nothing. It keeps off the plants,
  not off a hand-placed prop's foot.
- **Drawn** as models, by their levels of detail, wherever their cells are not
  drawn: to the mesh rings' end on a world baked to 2 m, to the detail reach on
  one baked finer ([Stamped props](props-and-plants.md#stamped-props)), their
  last level (or impostor) kept to their end by size, faded in time where their
  cells take over; beyond it their cells are drawn. They
  cast no sun shadow unless the species' `castShadow` is on (then only
  within its `shadowDistance` of the camera), may have a `blobShadow` disc
  under each plant, and draw as impostors below their `impostorSize`.
- **A piece**: a species naming one piece of a file is stamped from that
  piece alone (its levels and its own `_COL`), standing where the file
  places it: model each piece of a kit at the file's origin.
- **Its model** wants `_COL` collision parts (the trunk, the stems, the
  rock): those are its whole cells; the rest (leaves) are partly covered
  cells. The Basic Kit's tree, bush and rock are made so; its **Woodland**
  scatter grows them with grass (name it on a grass-like ground material).

## Budget

Cover is cheap a plant and costly in number. The engine's guide for the
lowest quality level is at most about 100,000 clumps and 1.2 million
triangles in view. The Meadow and Gravel on the engine's test town draw
about 6,000 clumps and 77,000 triangles in view there. To stay inside:

- Give a cover model **levels** (`_LOD0`, `_LOD1`, `_LOD2` nodes): most
  clumps in view draw the far ones. A few dozen triangles up close and a
  handful far off is the starter plants' measure.
- Keep the **total density** of a scatter's cover species near 10 a m² or
  under.
- A model for cover has **no collision node** and one small texture.

### Problems for a species' model

Every scatter's species is checked against its model's current file when
the project opens and after each change, and Problems lists (the line names
the scatter, the species' place in its list and the model):

| Code | When | What to do |
|---|---|---|
| `dressing_model_missing` | the model is not in the project (deleted, or a mistyped id), its file cannot be read as a model, or it holds no piece of the name the species places: the species grows nothing | import the model again, or pick another model or piece |
| `dressing_model_one_level` | the model (or piece) has one level only (no `_LOD<n>` nodes) and it is over the advised count for its class's last level (a cheaper single level, a grass card, is no row): every copy draws all its triangles out to the reach | add levels to the file, or import it with generated levels |
| `dressing_model_triangles` | its last level is over the count advised for its class: **12** triangles for cover, **300** for large plants (the low tier's ground-cover guide above; a forest's few hundred trees at their last level) | a lighter last level; this is advice, never a refusal |

A line goes as soon as its cause does: the model imported again (an undo of
its deletion too), the species changed, or the scatter deleted. The
Scatter card shows the same levels and the advised count on each species.

Species cost GPU memory by the plants they hold near the camera, not by their
number: a species holds places for its plants (rounded up to blocks of 256,
grown as they arrive, given back as they go), times its model's levels. Many
species are fine; what the device cannot bind is refused by name in Problems
(`copy_pool_limit`) and that species is not drawn, never a black frame
([GPU errors, stalled frames and pool limits](../debugging.md#gpu-errors-stalled-frames-and-pool-limits)).

Next: [The world map, cut-aways and views](map-and-views.md).
