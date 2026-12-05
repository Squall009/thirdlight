# Voxel materials

A voxel material is an ordinary project material with a **`voxel`** part:
the same record dresses a prop and a wall, so there is one oak, not an
"oak (prop)" and an "oak (voxel)".

- **`voxel.id`** (1–4,095): the voxel material id cells store. Every world
  of the project shares the ids; two materials with one id are refused
  (`voxel_id_taken`). A `setMaterial` may leave it out: the material keeps
  the id it already has, else it gets the smallest id no material and no
  world cell holds; the stored record always holds its id, and the answer
  names it (`change.next.voxel.id`).
- **`voxel.use`**: `construction` (grid-anchored tiles, 4 × 4 m by
  default), `terrain` (projected from three axes, 2 m), `liquid` or `gas`
  (fog, smoke: the material of cells with the gas role).
- **`voxel.gas`** (only with the use `gas`): `{color?, density?}`, the
  gas's colour (`"#rrggbb"`, lower case; white when left out) and its
  **full density** per metre (0–8, 0.5 when left out): what a cell of
  density 15 holds, a cell of density 5 a third of it. Fog as a whole:
  [Fog](fog.md).
- **`voxel.fluid`** (only with the use `liquid`): the fluid block, its
  look, waves, flow, foam, caustics, underwater view and sounds, every
  field optional; the editor's Fluid card and its presets (ocean, lake,
  river, swamp, lava, acid) set it: [Fluids](fluids.md).
- **`voxel.dressing`**: the dressing whose plants grow on its surfaces
  (grass, flowers, reeds, pebbles: [Dressing](dressing.md)). A dressing the
  project lacks is refused (`dressing_missing`); a liquid or a gas names
  none. An instance names its own, or grows its parent's.
- **`voxel.kit`**: the voxel kit whose pieces its edges draw (a kit the
  project has: `kit_missing` otherwise, and deleting a kit a material names
  is refused). A liquid or a gas has no kit. A material without one draws plain
  voxel edges.
- **`voxel.tileMetres`** (0.5–64 m) and **`voxel.heightDepth`** (0–0.25 m,
  the depth between its height map's white and black: sand shallow, rock
  deep). Where two materials meet, the one whose surface stands higher in
  metres shows (rock tops break through sand, sand fills rock's cracks), so
  a deep material wins over a shallow one with the same map values.
- **`voxel.blendMetres`** (0–0.5 m; absent: the world's **Material blend**,
  0.25 m by default): how far it blends into a neighbouring material. Where
  two meet the smaller wins, from both sides, so cut stone stays crisp beside
  soft grass; 0 draws hard cell lines. The Inspector's voxel section has it
  as **blend m**. A change is live and remeshes nothing.
- **`voxel.surfaces`**: `{wall, floor, ceiling}` texture sets, each
  `{albedo, normal, orm}` (plain texture assets: the albedo with the
  **height in its alpha** (white the surface, black `heightDepth` below it;
  an albedo without one gets a height from its brightness, as on
  [layered surfaces](../../guides/height-in-alpha.md)); a tangent-space normal
  map with green up, its alpha unused; occlusion, roughness and metalness in
  R, G and B, and in its alpha the **glow mask**, below); floor and ceiling use the wall's when left out. A set needs its albedo; a normal or ORM map left out is
  flat. Sets may be of different sizes: a construction tile is authored at
  4096 × 4096 for its 4 × 4 m wall, the image's top up the wall, and a
  smaller set draws at its own size. Each texture is made into its file once
  (a KTX2 kept as it is, an image encoded once, starting as soon as a
  material names it) and a build ships it as its own file: adding or
  changing a material makes only its own files, never a project-wide
  array. The real bounds are the page's: every set of a world draws from
  one array a map of at most 256 layers (the GPU's), the quality level's
  texel density sets how large it is kept, and no project limit counts
  materials or sets.

- **Glow**: the material's **Glow colour** (`params.emissive`) and **Glow
  strength** (`params.emissiveIntensity`, 0–16), the same two fields meshes
  use. A voxel surface of a glowing material draws its glow times its colour
  (so it keeps its texture), blended into its neighbours as its colour is,
  and with the [voxel light volume](world.md#light-in-a-voxel-world) (WebGPU) it lights
  the surfaces round it softly: there is no shadow from a glow and no
  highlight (add a lamp for a crisp pool of light). A switchable glow is two
  materials (the lit one an instance of the unlit with its own voxel id and a
  glow): the game changes the cell's material. Nothing glows past the mesh
  rings (the far field). A record edit is live.
- **Glow mask**: to make only parts of a surface glow (the cracks of a lava
  rock, the lit panes of a window texture), put the mask in the alpha of the
  occlusion-roughness-metal map: white glows fully, black not at all, grey
  in between (linear). An ORM image without alpha, a set without an ORM map
  and a material without a set glow whole. The mask changes only what is
  drawn (and so the bloom); the light the glow gives the room is its glow
  times the mean of what it draws, which the engine measures from the
  textures when they load (never set by hand), so a finer or coarser mask
  with the same mean lights the room the same. Paint the mask so it tiles
  like the rest of the map (an edge left white on one side and black on the
  other draws a thin glowing line at the tile's seam); a sharp mask costs
  more file bytes (a crack mask with hard edges +19 % on a 1024² ORM) and no
  GPU memory where the GPU takes BC7 (the arrays' format with or without
  alpha).

Any material may also carry **`physical`** (a profile and the numbers it
changes: `density` kg/m³, `friction`, `restitution`, `flowRate` for
liquids) and **`gameData`** (any JSON the game reads, such as a footstep
sound or block health; the engine never reads it). **Physical profiles**
hold the shared numbers: the engine has earth, glass, lava, metal, stone,
water and wood; `setMaterialProfile {profile: {profileId, name, density?,
friction?, restitution?, flowRate?, gameData?}}` adds the project's own (one
with an engine profile's id overrides it field by field) and
`deleteMaterialProfile {profileId}` removes one. A number a material leaves
out is its profile's, else density 1000, friction 0.5, restitution 0. A
build ships each material's physics with its profile's numbers filled in.

**Variants** are material instances: an instance takes its parent's
physics, game data and voxel fields and changes any. A voxel variant gives
its own `voxel: {id, …}` (an id is never inherited); an instance without a
`voxel` part is a mesh-only variant.

All of it goes through `setMaterial` (the editor, MCP's `tl_command` and
scripts send the same command; one undo).

**In the editor**, the material's Inspector has a **Voxel use** section:
its badges, the use (none, construction, terrain, liquid, gas; on an instance,
"a variant" with the parent's use), the voxel id (a new voxel material gets
the smallest free one), the kit, the tile in metres and the height depth,
and for a gas its colour and full density.
Wall, floor and ceiling texture sets are set over the API for now. The
project window shows each material's **badges**: `mesh` (draws on meshes),
`voxel` (has a voxel use: voxel tools list it), `kit` (its edges draw a
kit's pieces), `liquid`, `decal`, `graph` (a node graph that compiles its
own shader). Search with **`f:<badge>`** to list the materials that have it
(`f:voxel`, `f:kit stone`; several narrow it); MCP's index query takes
`badges: [...]`.

**What the world draws.** Each voxel id draws as its material record says:
its texture sets, its colour (the material's `color`: it tints the sets;
leave it out, or white, to draw them as authored), its tile (`tileMetres`,
on walls and terrain alike; a tile that does not divide the 512 m texture
phase is drawn at the nearest one that does, 3 m as 2.994 m) and its relief
depth. Construction faces looking up draw the floor set, faces looking down
the ceiling set, every other face (walls, roof slopes) the wall set, laid
on the build grid so a course at 2 m sits at 2 m on every wall; terrain
draws its wall set from three axes. Neighbouring materials blend in the
shader, their normal maps too. An id no material names, or a material
without sets, draws a flat colour (its stand-in's, or its `color`). A
material edit rewrites the world's material table only: nothing is derived,
meshed or uploaded again (the Scene view, Play, an export and the voxel
world page alike); a changed texture set makes the arrays again, and the
world keeps drawing the old ones until the new ones are there. A Play
started while a set's file is still being made draws that set's surfaces
in their flat colour for that Play; the next Play draws it. The voxel
world page's `?patterns=1` draws the old test patterns instead.

**Texture detail by quality level.** Author one set, at 1024 texels a
metre (4096 × 4096 for a 4 × 4 m wall). Each quality level keeps the arrays
resident down to its **Voxel texel density** (`voxelTexelDensity` on a
[quality level](../../reference/content-blocks-environment.md), 64–4096 in
powers of two; else its lighting tier's: low 256, medium 512, high 1024
texels a metre), so a 4096² set is drawn from its 1024², 2048² or 4096²
level. The page makes each array at that level from the sets' files,
reading only the levels it keeps, every layer resident; changing the level
while the game runs makes them again at the new one, drawing the old ones
until they are there, without a reload. Play, an export, the Scene view and
the voxel world page (`?quality=low|medium|high`) make them the same way. A
build ships each set's files cut into their mip levels, as it ships any
streamed texture.

**Scripts read the records:** `ctx.voxels.materialAt(x, y, z)` gives the
material of the voxel at a point and `ctx.voxels.materialOf(id)` the one a
voxel id is: `{id, materialId, name, use, kit, physical: {profile?,
density, friction, restitution, flowRate?}, gameData}`, as the build ships
it (null where the world is not loaded, the cell is air, or no material
has the id). Use it for footsteps, how much a block takes to break, or
what a liquid does. The engine itself reads none of it: chunk colliders
keep one friction (a triangle-mesh collider has no friction per
triangle).

Next: [Voxel kits](kits.md).
