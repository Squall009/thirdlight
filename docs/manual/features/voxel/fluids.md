# Fluids

Water, lava, acid and any other liquid are **fluids**: liquid voxels whose
look and behaviour come from their material. This page says how to make
one, how its flow is set, the world's sea and water table, how fluids move
while a game runs, how far away they are drawn and what each quality tier
draws. What a game does with them (swimming, `ctx.water`, the view under
the surface, effects, sound, your own fluid look) is on
[Fluids in a game](fluids-in-games.md). Part of the
[voxel chapter](index.md).

## Make a fluid

A fluid is a material whose voxel use is `liquid`. Its look and motion are
its **fluid block** (`voxel.fluid`); every field is optional, and one left
out is the engine's default.

- In the editor: **Make a water material**, offered by the world editor
  wherever it asks for a liquid and the project has none (the Fill rail's
  Water tool, a river on the Splines rail), opens the six
  presets; a click makes the material from one. Or give any material the voxel use
  `liquid` in the Inspector.
- Over MCP: `setMaterial` with `voxel: {id, use: "liquid", fluid: {…}}`
  ([`setMaterial`](../../reference/ops-detail-p-w.md#op-setMaterial)).

### The presets

| Preset | What it is |
|---|---|
| Ocean | Deep blue, a half-metre swell over 24 m turned and raised by the wind, wide foam on its shores. |
| Lake | Clear fresh water, the bed seen in the shallows, a breeze's ripple. |
| River | A little murky, ripples stretched along the flow, foam where it runs fast. |
| Swamp | Brown-green, nothing seen past a hand's depth, spreads at a quarter of water's rate. |
| Lava | Opaque, rough, glowing orange; creeps slowly and lights what is round it. |
| Acid | A sickly green with a faint glow, clear enough to see into. |

A preset is a whole block: applying one replaces every field of the block
and the material's colour and glow (`color`, `emissive`,
`emissiveIntensity`); its other params stay. The block keeps the name it
started from (`preset`); a field changed afterwards keeps that name.

### The Fluid card

A liquid material's Inspector shows the **Fluid card** in its voxel
section: the preset picker with Apply, every field of the block in its
group, each with a × that takes it back to the default, and the look's
graph (below). The groups:

- **Look**: deep and shallow colour, `absorption` and `scattering` per
  metre (how fast light fades and how hazy deep water reads), `roughness`,
  `refraction` (how far what lies under it bends), a normal map with its
  `normalScale` and `normalTiling` (repeats a metre), `fresnel`, and `glow`
  (on: the material's emissive is its glow).
- **Waves**: `amplitude` and `wavelength` (metres), `steepness`, `count`
  (0 to 8 directions summed), `windTurn` (how far the wind turns them) and
  `windDrive` (how much its strength raises them: 0 not at all, 1 in
  proportion). With no wind they are flat.
- **Flow**: `speedScale` (scales every flow the fluid gets), `stretch` (how
  far its ripples stretch along the flow), `drift` (a constant drift, x and
  z), `flowRate` (how fast the run-time settle spreads it: water 1, lava
  0.05; absent, its physical profile's).
- **Foam**: `shoreWidth` (metres), `speedThreshold` (a flow faster than this
  foams), `interaction` (how much what moves through it ripples and foams
  it), a foam texture.
- **Caustics**: on, strength and scale (seen under the surface).
- **Underwater**: fog colour, fog density per metre, tint, `muffle` (0 to
  1: how much sound is muffled under it).
- **Sound**: the ambient loops for `still`, `flowing` and `falling` water
  (the project's own audio assets; the engine ships none).

A mesh material of the `water` shader kind draws with the same fluid look:
its params are read as the block's defaults (`color` the deep colour,
`shallowColor`, `opacity`, `normalScale`, `waveScale`, `fresnel`, `flow`).

## Place it

- **Water bodies**: lakes and ponds whose shore follows the ground
  ([Water bodies](water.md)). A body is **finite**: breached by a dig in a
  running game, it drains into what it reaches and stays lower. Its
  **Source** switch makes it refill to its level, as a spring or a lake fed
  from outside.
- **Rivers**: a river spline writes its liquid down its bed
  ([Splines](splines.md)) and flows along its curve. Its surface is drawn
  as a smooth slope down a falling course: neighbouring columns whose water
  stands less than a cell apart meet in one surface, never as terraces; a
  drop of a cell or more is drawn as a fall.
- **Strokes**: a liquid written by `editVoxels` (a `flood` to a level, or
  any stroke with a liquid value: [Edits](edits.md)); such cells follow
  nothing afterwards.
- **The sea and the water table** of a world (below).

## Flow and flow guides

Every fluid's flow is worked out from its cells and the world's records,
never painted per cell and never stored:

- a **flow guide** moves the fluid along its curve: a spline with a `flow`
  section `{speed?, width?, falloff?}` (metres a second, metres across,
  metres past the half width over which it blends out). A river spline is
  one by default (1 m/s, its width, 4 m). Overlapping guides add;
- a surface that is not level (a body draining, a settling spill) flows
  downhill by its slope;
- a fluid pouring over an edge **falls**; its fall points throw mist and
  sound;
- a still body reads exactly zero.

Shaders drag their ripples and foam along it, swimmers are carried by it,
`ctx.water` answers it.

**The Flow rail** of the world editor draws a guide: drag over the water
the way it should flow (Speed, Width and Falloff on the panel). Each drag is
one new spline object with only a `flow` section, and the rail stays in
hand. While it is, arrows over the water round the pointer show the flow
there, read again as the pointer moves and after a guide is laid. Move or
reshape a guide afterwards as any spline.

## The sea and the water table

Both are optional fields of a world's `voxelWorld` component, set in the
world object's Inspector (each on or off, a level and a liquid; the level
also dragged by a ring over the world object) or with `setComponent`
([the component's fields](../../reference/components-rendering-2.md#component-voxelWorld)).

- **The sea** (`sea {level, material}`): the open water connected to the
  world's edge below its level. Its cells are composed where the world is
  read, never stored, so an ocean costs no region files. Ground below the
  level that the sea does not reach stays dry: a polder behind a dike, a
  valley behind a ridge, a cave sealed under the sea bed. A breach a game
  digs fills from the sea while it runs.
- **The water table** (`waterTable {level, material}`): ground the world
  holds that a running game digs open below the level fills with its
  liquid. Open cells the world already has (a dry lake bed, a cave, a pit
  dug in the editor) stay dry. A world may have a sea, a table, both at
  different levels, or neither.

In the editor the table fills nothing unless you ask: the world editor's
**Sculpt** rail has a **Water table: Preview** switch (off by default,
greyed while the world sets no table). With it on, a dig, smooth or
flatten fills what it opened under the table in the same stroke and undo
step, as a game would; with it off you can dig dry basins below the table.

## Fluids moving while the game runs

In Play and in exports, liquid moves (**the settle**): a game that digs a
channel off a lake watches the water run into it and the lake drop by what
moved; a breached body drains; lava creeps at its own rate; a source, a
river and the sea refill; a pit dug under the water table seeps full.

- Liquid runs downhill with momentum: it surges through a breach, runs up
  the far wall, sloshes and comes to rest level within a fill step. A
  `flowRate` under 1 makes it creep. Only sources add or take any.
- **Only near somebody.** Water moves at its full speed within 48 m of a
  player or a view and slower out to 96 m. Farther off it stands still as it
  is, costs nothing, and goes on when somebody comes near. (Where the world
  is loaded less far than that, it stops 16 m inside the loaded part.)
- Only liquid an edit disturbed moves (a `ctx.voxels` edit and what it
  touches, and what the moving water reaches); a world at rest stays as it
  is. The world's edge holds liquid as a wall.
- **Its work has a limit.** It steps 20 times a second of game time and
  moves at most 5,120 columns of half a metre a step, the same at every
  quality level. A bigger flood than that moves slower; it never costs more.
- `ctx.water.at` answers the moving surface and its `flow` as they are, so a
  surge lifts and carries what floats and swims in it.
- Played online, each machine moves the water near the players itself.
- What it moves is written as a `ctx.voxels` edit (the overlay) and saved
  as cells with the game's save; nothing else is saved, and a restored save
  moves on from its cells.
- **In the editor the settle never runs**: water bodies are written again
  exactly when their ground is edited, and a river refills nothing. Dig in
  Play to see water run.

## Far away

Past the detail ring, lakes, rivers and the sea are drawn from the far
cache's **liquid channel**, to the world's edge, in the look they have up
close: the same waves, ripples, colours by depth, foam along the shore,
glow and graph, the bed seen through the shallows and, where the quality
level has it, refraction. The two are blended where they meet: over the last
third of the near water its waves sink to the level surface the far water
is drawn on, each still shown where it was, and then the near water goes
pixel by pixel as the far water comes, so no edge between them shows. While
a world loads, far water stands in for the near water still to come.

Farther out a few waves summed would show as rows from a hill or a cliff.
So the waves bend with the distance, come in groups, and half of their
height goes over to a finer chop, whose own waves are longer the farther
off they are. Both follow the fluid's **Waves** fields and the wind: calm
water stays calm to the horizon.

What far water does not have:

- **Flow.** A river's ripples stand still but for the fluid's `drift`, and
  fast water does not foam.
- **Ripples** of what moves through it: those lie round the camera only.
- **Narrow water.** The channel keeps a surface by columns of 2 m, wider
  ones farther off. Water it does not hold (a brook, a pool under a bridge)
  is drawn near to the ring's end and is gone past it. In a world baked
  finer than 2 m there is no far water where the fine ground is drawn.

The colour follows the water's depth as near water's does: the fluid's
shallow colour over a shelf or a beach, its deep colour over a basin,
blended by the fluid's absorption (the channel keeps each 2 m column's depth
to its bed in quarter metres). The channel is built with the far cache and
rebuilt alone when only liquid changes; a far cache built before far water
had depths is built again once when the world opens. The sea goes on past
the world's region files to the horizon, in the same look, at the sea's
level in its fluid's deep colour, meeting the far water at the world's edge
without a step, and filling the region columns inside the world that hold
no region file. It is drawn only: past the world's region files nothing
swims in it and `ctx.water` finds no water there, so a game bounds play with
a barrier. A world with no sea draws none.

## Quality tiers

What a fluid costs is the lighting tier's (each quality level picks it by
its tier; [Quality levels](../debugging.md#quality-levels)):

| | Low (an integrated GPU) | Medium | High |
|---|---|---|---|
| Refraction (a copy of the scene's colour) | none: the surface blends over what lies under it | at the level's render scale | at the level's render scale |
| Reflections | sky and environment | sky and environment | sky and environment |
| Ripple field round the camera | 16 m | 32 m | 64 m |
| Waves a surface draws | 4 | 8 | 8 |
| Light shafts under water | none | yes | yes |
| Caustics under water | yes | yes | yes |

The ripple field is worked out only while something moved or splashed in it
in the last seconds and a liquid is drawn inside it (a mesh with a water
material counts wherever it is): a game played far from any water pays
nothing for its ripples.

Far water draws at the same terms as near water: the waves, the refraction
and the reflections of its tier. A fluid with more waves than its tier draws
shows its first ones; what a script reads (`ctx.water`, swimming) always
sums all of them, so a game never depends on the player's quality level.
Medium and high have not been measured on their own hardware.

Next: [Fluids in a game](fluids-in-games.md).
