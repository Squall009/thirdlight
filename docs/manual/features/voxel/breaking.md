# Walls that break in layers

**Goal:** a built wall that shows how badly it is hit: first cracks, then
broken through to its reinforcement, then shattered, then a hole with rubble
under it. It works for any voxel material of the use `construction` or
`terrain` that builds something: walls, floors, roofs, pillars, stairs.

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
breaks in layers (ready-made)** adds four materials and their textures (about
7 MB; an agent: `tl_content_upload {addPack: "breakable-concrete"}`). Build a
wall in **Breakable concrete** and hit it from a script: the other three are
what it breaks into. They are the project's own copies, so change them
freely.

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
- **hole from integrity**: from there down the cell is not drawn although it
  still stands (0: never, so the last look stays until the cell is gone).
- **rubble** and **rubble share**: the voxel material a broken cell leaves
  as ground, and how much of its volume (0.35: the rest is dust and what
  flew away).

An agent sets the same with `setMaterial`:

```json
{ "damage": { "looks": [ { "material": "my-wall-broken", "from": 11 }, { "material": "my-wall-shattered", "from": 6 } ],
              "rubble": { "material": "my-wall-rubble" } } }
```

under the material's `voxel`. The materials it names must be there first. A
variant takes its parent's fields one by one: a painted concrete breaks as
the bare one does, and may name only another first look.

**The cell stays what it is.** Only its picture is another material's:
`ctx.voxels.get` still answers concrete, it collides and is walked on as a
whole block until it is gone, and raising its integrity mends it. While it
wears a look it loses its kit's edge pieces and is drawn as a plain block.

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
  look, so a hole is never cut out of a whole wall.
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

`packs/breakable-concrete/tools/concrete-maps.mts` makes the concrete's maps
that way, with the reason for each choice.

## Good to know

- Damage shows in the nearest ring only (64 m by default), as a kit's pieces
  do: farther off a damaged cell is drawn whole and a broken one is gone.
- The hole's outline is the grid's: half a metre, or the larger piece that
  broke.
- A game's damage is kept in its [saves](scripting.md#save-and-restore)
  like every other change.
