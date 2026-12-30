# Material groups: break up a repeating texture

A large stretch painted, stamped or imported in one material shows its
texture again and again. A **material group** mixes that material with as many
others as you name, each over its own percentage of the surface, in natural
patches: one command for a whole world, however large. Part of the
[voxel chapter](index.md).

## One call

```json
{"op": "setMaterialGroups", "args": {"world": "main", "groups": [
  {"material": 2, "members": [
    {"material": 7, "percent": 25, "patchM": 16},
    {"material": 8, "percent": 20, "patchM": 10},
    {"material": 9, "percent": 8, "patchM": 5}
  ]}
]}}
```

Material 2 is the one already on the ground. It keeps what the members leave
(here 47 %). Nothing has to be painted again, and no area named: every cell
of material 2 in the world takes part.

| Field | What it is |
|---|---|
| `groups` | every group of the world, whole: a group left out is taken away, `[]` takes all away |
| `material` | the voxel id of the material to break up; one group each |
| `members` | the materials mixed in, any number; their percentages add up to 100 at most |
| `percent` | the share of the group's surface this member covers |
| `patchM` | about how wide its patches are, in metres (1–512; 12 when left out) |
| `seed` | beside `world`: another number, another arrangement (absent: the one it has) |

The answer comes at once; the ground follows as the world compiles, round the
camera first. It is one undo step.

## It stays live

The groups are a [layer](layers.md) of the world over every other but the
props, so nothing painted is lost:

- **Go on painting the first material.** Whatever is painted, stamped, dug or
  imported in it later is broken up too ([cities](cities.md) and heightmaps
  included). A member painted by hand stays where it was painted.
- **Change a percentage** and that member's patches grow or shrink where they
  are. Another member added or taken away leaves the rest where they were,
  but where they overlap.
- **Switch the layer off** (`setVoxelLayer`, the eye in the Layers panel) to
  see the plain ground. Taking the groups away gives it back.

In the editor: **Layers → Material groups** in the world edit mode.

## An authoring tool only

A group is not a material and has no id of its own. Every voxel holds the id
of an ordinary material of the project, the painted one or a member, in the
compiled world, in Play and in an export. So digging, damage, footsteps,
sounds, plants, climbing and [`ctx.voxels`](scripting.md) meet each cell as
the material it shows. The groups themselves never ship. A rule of your game
that asks for one id (grass that burns) should ask for the members it means
too.

## Choosing the members

- **Close relatives hide the repeat best**: two or three grasses of like
  colour and brightness, then a little of something else (bare earth,
  stones). Members that differ strongly read as camouflage.
- **Mix the patch sizes.** Large patches (15–40 m) of the near relatives
  break the pattern to the horizon; small ones (3–6 m) of the odd material
  break it underfoot. Small patches lie on top of large ones.
- **Five to ten members** suit a map of kilometres; two or three suit a yard.
- **Set `blendMetres`** of the materials to 0.5 for soft edges
  ([materials](materials.md)).
- **Plants follow the material.** A member grows its own
  [scatter](scatter.md), or nothing: give the grasses of a group the same
  `voxel.dressing`.
- **To keep some ground plain**, paint it in an instance of the material (its
  own voxel id) that no group names.

## Buildings

A group on a wall's material breaks up the walls written in the world's own
grid: cities, walls built by hand. The patches run round corners and up the
wall. Use members of the same brick size and
[`tileMetres`](materials.md), so the courses meet.

A [structure](structures.md) has a grid of its own, and its own groups:

```json
{"materialGroups": {"seed": 3, "groups": [
  {"material": 20, "members": [{"material": 21, "percent": 15, "patchM": 3}]}
]}}
```

in its `voxelStructure` component. Give two like buildings different seeds.
Hand edits of the structure stay as painted.

## What it costs

- **No more triangles and no more draws**: the mix is written into the
  voxels as ordinary materials when the world compiles. A game does no work
  for it, and an export ships plain voxels.
- **The surface shader** reads one texture set where a cell and its
  neighbours are one material and a second one in the blend between two.
  A patch's edge is such a blend. Larger patches have less edge.
- **Texture memory** is the members' own texture sets: a map that uses them
  anyway pays nothing new.

## Limits

- The mix reaches 1 m into the ground. A game that digs deeper finds the
  first material below.
- Liquids and gases take no part.
- Percentages hold over a large surface. A yard smaller than a few patches
  may have more or less of a member.
- Voxel ids are not checked against the project's materials: an id no
  material has draws in a flat colour.

Next: [Structures](structures.md).
