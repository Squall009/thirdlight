# Biomes: ground materials by rule

A **biome** says which material a world's ground takes, by rules: rock on
slopes over 40°, sand below the tide line, turf everywhere else. A world's
biome layer says which biome holds where, from a colour map imported with
the heightmap or painted with a brush. Change a rule and the ground follows
over the whole world, round the camera first. Each material then grows its
own [scatter](scatter.md), so a biome's ground brings its plants with it.
Part of the [voxel chapter](index.md); the stack it sits in is
[Layers](layers.md).

## A biome

A biome is a project item (**Create → Biome**, the Project window), stored
in `assets/biomes/<id>.biome.json` and edited on its **Biome card** in the
Inspector:

| Field | What it is |
|---|---|
| Name | what the editor lists |
| Colour | its key colour (`#rrggbb`): the colour a biome map's table offers for it first |
| Depth | how deep its material reaches under the top surface: 0.5 to 16 m in whole cells, 1 m by default |
| Rules | in order, each a ground material and the conditions where it holds; the first rule that holds wins |
| Fallback | the material where no rule holds |

A rule's conditions are the scatter's own ([the eleven
conditions](scatter.md#the-eleven-conditions)), edited with the same rows,
with a `fade` that thins a rule into the next one. A biome with no rule is a
plain material zone: one material wherever its map says.

**What a rule can read.** Rules are answered on the ground the layers under
the biome layer make, before water, wet banks, fog and structures are
written (they come after the stack). So `material`, `role`, `slope`,
`height`, `sky`, `materialEdge`, `noise` and `area` are answered there (a
`material` or `materialEdge` rule reads the ground below the biome layer),
while `wetness`, `waterDepth` and `construction` never could hold: a rule
using one is refused by name (`biome_condition_refused`). A rule's material
must be a ground material: terrain or construction, not a liquid or gas
(`reference_missing`). A biome left naming a material that was deleted is
listed in Problems (`biome_material_missing`) and still edited.

Over MCP: `setBiome {biome}` and `deleteBiome {biomeId}`, each one undo
step ([`BiomeDef`](../../reference/types-a-f.md#type-biome-def)):

```json
{"op": "setBiome", "args": {"biome": {"biomeFormat": 1, "biomeId": "meadow",
 "name": "Meadow", "colour": "#55aa33", "depthM": 1, "fallback": 6,
 "rules": [{"material": 7, "conditions": {"slope": {"min": 40, "fade": 5}}}]}}}
```

## Where a biome holds: the biome layer

A world's **biome layer** keeps a biome id per 1 m column, a grid a 256 m
region. In each column:

1. **The border blend**: within the layer's blend width (12 m) of another
   biome, a column takes the other biome in patches (value noise about 3 m
   across), more often nearer the border, so a border breaks into ragged
   patches of both grounds, softened by the material blend of the shader,
   never a straight line. Columns no biome holds blend the same way.
2. **The rule**: the biome's first rule whose share beats the column's draw
   wins; none: its fallback.
3. **The paint**: the top surface's ground (fill role) cells, down to the
   biome's depth, take that material. A built cell (a wall top) keeps its
   own. Like every 2D layer, it acts on the column's top surface only: under
   an overhang that is the overhang.

A column with no biome, or a biome the project no longer has, passes: the
ground under the layer shows. A mask on the biome layer (the Layers panel's
**Mask**) fades the biome out where it is painted down. Layers above the
biome layer (Hand edits, a paint layer) still win over it.

## One import makes a world

A heightmap and a biome map, imported together, make the whole world: the
heights from one image, the biomes from the other, the materials from the
biomes' rules and the plants from the materials' scatters. In the voxel
world object's **Import heightmap…** ([Create a
world](creating.md#make-a-world-from-a-heightmap)), fill in the heightmap,
then **Biome map**: a colour image of the game folder (PNG, JPEG, WebP, or a
24 or 32-bit BMP), placed as the heightmap is. Its **colour table** lists a
colour and the biome it stands for (rows start from the biomes' key
colours); **Tolerance** is how far (a colour distance, red, green and blue
0–255 each) a pixel may lie from a row's colour and still take its biome
(32 by default). A pixel is read under each 1 m sample's centre, never
mixed: a blend of two colours names no biome.

The answer reports the map: each row's pixels and how many were taken
within the tolerance, and the colours no row took with their pixel counts
(the first 16); those pixels hold no biome. Use a map with hard edges, no
smoothing or anti-aliasing, and one colour a biome.

Over MCP, one command:

```json
{"op": "createVoxelWorld", "args": {"world": "vale", "start": {"kind": "layers",
 "heightmap": {"image": "maps/vale.r16", "size": [2048, 2048], "metresPerPixel": 2,
   "heights": {"metresPerUnit": 0.01}, "origin": [0, 0], "material": 9},
 "biomes": {"image": "maps/vale-biomes.png", "tolerance": 16, "colours": [
   {"colour": "#ff0000", "biome": "meadow"}, {"colour": "#0000ff", "biome": "desert"}]}}}}
```

It makes the stack `[base (empty), heightmap, biomes, Hand edits, Hand
paint, props]`. The heights are written at once; the biomes' ground is
compiled when the world opens, nearest the camera first.

### A map into an existing world: `importBiomeMap`

An existing world
takes a map with `importBiomeMap {world, layer?, image, colours, tolerance?,
metresPerPixel?, origin?}` ([op](../../reference/ops-detail-a-s.md#op-importBiomeMap)):
into the biome layer `layer` names, else the lowest, else a new one above
the highest heightmap layer; placed as the heightmap is unless it says.
Either is one undo step.

## Paint biomes by hand

Select the biome layer in the Layers panel: a **biome** picker appears
(every biome of the project; one the layer's table lacks is added first by
`setVoxelLayer {biomes}`, its own undo step). The Paint rail's brush then
paints the picked biome into the layer's map: a 1 m sample takes it where the
dab covers at least half of it. It edits the map, never a voxel; the compile
writes the ground after it. A brush paints, it never clears: clear with the
layer's mask. A patch narrower than about twice the blend width (24 m) mixes
with the biome round it and shows only in part. Over MCP: `editLayer` with
`"op": "biome"` and `"biome"` an id of the layer's table
([op](../../reference/ops-detail-a-s.md#op-editLayer)).

**Biome here** on the [Rules rail](world-editor.md#rules) reads, for a held
point, the biome the column takes (and whether the blend changed it), the
rule that won and its material, and why each earlier rule did not (its
failing condition with the number read, or "fading here"). Over HTTP: `GET
/api/v1/projects/<project>/voxels/<world>/layers/biome?x=&z=` (world cells).

## When a rule changes

A biome's change (`setBiome`, its undo or a delete) compiles again only the
256 m regions whose biome grids hold that biome, and their neighbours within
the blend's reach; nothing else is touched. The compile goes nearest the
Scene view's camera first: the ground round the camera, then outward to the
world's edge, the plant tiles following the ground in the same order, and
the far field after them in batches. The Layers panel's progress names the
regions left. On a 1 km world (all of it holding the biome) the ground round
the camera changed after about 4 s, the ground and plants of the whole world
in under 40 s and the far field in about 4 minutes, on the engine's shared
test host; a world of kilometres takes proportionally longer
([streaming](streaming.md#the-far-field)).

## Not built

Biomes picked by climate (temperature, moisture); rules on water depth,
wetness or nearness to structures; a biome's own scatter overrides (a biome
gives materials, each material keeps its scatter); a blend width or jitter
set per layer (the engine's defaults, 12 m and 3 m, hold for every layer).

Next: [The world editor](world-editor.md).
