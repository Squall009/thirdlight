# Walls that break in layers

**Goal:** a built wall that shows how badly it is hit: first cracks, then
broken through to its reinforcement, then shattered, then a hole with a
ragged edge and rubble under it. It works for any voxel material of the use
`construction` or `terrain` that builds something: walls, floors, roofs,
pillars, stairs.

A built cell's shape is its **integrity**: 15 whole, 1–14 damaged, 0 gone.
What lowers it is the game ([`ctx.voxels.damage`](#hit-it-from-a-script));
what it looks like on the way down is the material's:

| Integrity | With the settings below | Drawn |
|---|---|---|
| 15 | whole | its own look, with its [kit](kits.md)'s edge pieces |
| 14–12 | cracks | its own look under a crack overlay, stronger the lower |
| 11–7 | the first look | another voxel material: concrete with some of its steel bare |
| 6–1 | the last look | a third one: little skin left, the bars standing free |
| 0 | gone | a hole; part of it lies on the ground as rubble |

A material that says nothing of this breaks as its kit does: cracks, then a
hole with debris on the faces round it
([the kit's damage stages](kits.md)).

## The shortest way: the pack Breakable Concrete

In the project window, **create ▾ → Breakable Concrete: a voxel wall that
breaks in layers (ready-made)** adds five materials and their textures (about
8 MB; an agent: `tl_content_upload {addPack: "breakable-concrete"}`). Build a
wall in **Breakable concrete** and hit it from a script: the other four are
what it breaks into, what is inside it, and its rubble. They are the
project's own copies, so change them freely.

## Set it up on a material of your own

Select the material: the Inspector's voxel section has them under
**Breaking** (left empty, a field takes the value shown in it: the default, or
the parent's for a variant):

- **breaks into**: a voxel material, and under it **from integrity**, the
  integrity it is worn from. It is drawn there instead of the material's own
  look and [blends](materials.md) into the cells beside it as any two voxel
  materials do: over the smaller of their blend distances, the higher surface
  in front. Pick a worse one under **then into**; there may be four, each
  from a lower integrity than the one before it.
- **cracks from integrity**: where the cracks start, above the first look
  (14; 0 shows none).
- **hole from integrity**: from there down hardly anything is left of the
  cell although it still stands (0: never, so the last look stays until the
  cell is gone).
- **broken edge** and **inside**: how what is left of it ends round a hole,
  and what shows there: [below](#the-edge-of-a-hole).
- **rubble** and **rubble share**: the voxel material a broken cell leaves
  as ground, and how much of its volume (0.35: the rest is dust and what
  flew away).

An agent sets the same with `setMaterial`:

```json
{ "damage": { "looks": [ { "material": "my-wall-broken", "from": 11 }, { "material": "my-wall-shattered", "from": 6 } ],
              "edge": "rebar", "inside": "my-wall-inside",
              "rubble": { "material": "my-wall-rubble" } } }
```

under the material's `voxel`. The materials it names must be there first. A
variant takes its parent's fields one by one: a painted concrete breaks as
the bare one does, and may name only another first look.

**The cell stays what it is.** Only its picture is another material's:
`ctx.voxels.get` still answers concrete, characters that find their own way
go round it until it is gone, and raising its integrity mends it. While it
wears a look it loses its kit's edge pieces.

## The edge of a hole

What is left of the damaged cells round a hole need not be cubes. **broken
edge** (`edge`) says how it ends:

- **ragged chunks** (`ragged`; what a material that breaks into something
  takes when the field is empty): the cells are cut along chunks a third of a
  cell wide. The lower a cell's integrity, the less of it stands, and the
  break runs on a little into the whole cells beside it, so the line of the
  grid does not show. Chips that hang on nothing are taken away; a larger
  block cut off between two holes stays.
- **ragged chunks with steel bars** (`rebar`): the same, and bars stand out
  of the break, every quarter of a metre both ways: some sheared off, some
  bent, some still crossing a gap. For reinforced concrete.
- **torn thin sheets** (`sheet`): for sheet metal. What is left of the wall
  is hollow: a thin sheet on each of its open sides and nothing between them,
  so through the torn front one looks into the wall and at the back of the
  sheet behind. The sheets end in torn edges, bent out of the wall in larger
  and smaller flaps. In a wall two cells thick each layer has its sheets; in
  one thicker than that the solid cells inside show behind the torn front.
  Set **cracks from integrity** to 0 with it: the crack overlay is that of
  stone.
- **square cells** (`square`; what a material without looks takes): the
  cells' own cubes, for a wall that comes apart in blocks.

**inside** is the voxel material the broken faces show: what the wall is made
of, freshly broken. Its wall textures are drawn on every side of the break.
Left empty it is the first look; a material of its own looks better, for a
look with holes and bars painted on it shows them again on every facet. Of
torn sheets it is what their backs show, and there the first look does well.

**What looks open is open.** A ray (`ctx.voxels.raycast`, a click) goes
through where the break is open and meets what is left of the wall. Bodies
and `ctx.physics.raycast` meet it in boxes a quarter of a metre wide, so a
player climbs through a hole that is wide enough and a bullet flies through a
smaller one. The bars and the flaps of a torn sheet are only drawn: nothing
catches on them. Light still goes by the cell: it falls in through one worn
down past half.

A material may have such an edge and no looks: its cells keep their own
picture under the full crack overlay where [its kit](kits.md) would show a
hole.

## Hit it from a script

`ctx.voxels.damage(region, {amount, falloff?, rubble?})` takes integrity
from every built cell of a [region](scripting.md#positions-and-regions-are-world-metres),
in the world and in its structures, however they are turned:

```ts
// A rifle shot: four of them break a cell.
ctx.voxels.damage({ at: [hit.x, hit.y, hit.z] }, { amount: 4 });

// A bomb: everything within a metre and a half is gone, the wall is worn out to three metres.
const r = ctx.voxels.damage({ center: [x, y, z], radius: 3 }, { amount: 30 });
if (r.ok && r.broken > 0) ctx.ui?.set('walls', r.broken);
```

- **`amount`**: 15 breaks a whole cell at once.
- **`falloff`** (in a ball): how much weaker it is at the rim than in the
  middle, 1 when left out (nothing is left at the rim), 0 the same
  everywhere. An `amount` over 15 breaks farther out: 30 breaks to half the
  radius.
- **`rubble: false`** leaves none (a wall that is vaporised, not broken).

It answers what it did: `{ok, edit, cells, damaged, broken}`, or why it was
refused ([as every change](scripting.md#change-set-dig-damage-paint)). Three things
come with it that `set` and `dig` leave to you:

- **The rim.** The cells round every one that breaks wear at least their last
  look, so a hole is never cut out of a whole wall and always has cells to
  break ragged.
- **The rubble** falls out to the open sides, rolls off like a heap and lies
  as ground: on the floor of a house, on both sides of a wall, down a ledge.
  It is there at once; nothing is simulated. Rubble that lay on what breaks
  falls on. It can be walked on, and dug or painted as any ground. The ground
  right under it turns to rubble too, so that a thin layer is seen.
- **Ground, water, openings and objects** in the region lose nothing: dig
  the crater with `dig`.

In an online game the server alone works out a hit and tells everybody the
cells it changed ([block worlds online](../playing-online.md#block-worlds)).

## Textures that break well

The maps are those of [any voxel material](materials.md); what makes a
broken look belong to its wall:

- **The same place.** The wall and its broken looks have the same tile in
  metres, a multiple of 0.5 m, so a texel of each lies on the same spot.
  Where the wall's is 1, 2 or 4 m the looks may have twice or four times
  that: they hold several of its tiles and repeat less often. No other
  multiple fits, for a tile that does not go into 512 m is drawn a hair
  larger or smaller: 3 m looks slide along a wall of 1.5 m.
- **The same skin.** Where the broken map still has a whole surface, it is
  the wall's: its colour, its joints, and the same depth **in metres** (the
  grey differs, as their height depths do). A skin 5 mm lower draws a line
  along every seam.
- **The same holes, larger.** The next look widens and deepens the holes of
  the one before it: a hit makes a hole grow.
- **A hole in every cell, no two alike.** Any cell may be the one that is
  hit. Holes of one size in the middle of each cell read as a row of
  windows: vary place, size and turn, and let some run on into the next cell.
  Keep skin along the other sides: beside a whole cell the wall's face wins,
  and a hole that runs up to that side is cut off straight.
- **Nothing that stands high over a deep hole.** The blend shows what is
  higher first: a bar in front of a deep hole would be drawn across the whole
  wall beside it. Lay it nearer to the floor of the hole.
- **Bars where the engine's are.** With `rebar` the bars leave the break at
  0.125 m and 0.375 m of every cell, both ways, 27 mm under the face: paint
  them there and they run on out of the painted holes.
- **An inside that is only stone.** No face, no paint, no bars: it is seen on
  facets that look every way.
- **Sheet metal without holes.** With `sheet` the engine tears the wall open
  itself, and behind it lies a hollow: paint dents, creases, bare metal and
  rust, and no hole one could see into.
- **Sharp colours, smaller shapes.** The normal and the ORM map may have half
  the pixels of the colour map, as the ready-made concrete's do: it makes
  the download smaller.

`packs/breakable-concrete/tools/concrete-maps.mts` makes the concrete's maps
that way, with the reason for each choice.

## Good to know

- Damage shows in the nearest ring only (64 m by default), as a kit's pieces
  do: farther off a damaged cell is drawn whole and a broken one is gone.
- A ragged edge costs more than a square one: where a bomb went off, the
  16 m of world round it had three times the triangles, with bars or torn
  sheets four times, and took about 8 ms longer to build in the background.
  What is only cracked costs nothing more.
- A game's damage is kept in its [saves](scripting.md#save-and-restore)
  like every other change.
