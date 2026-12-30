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
  density 15 holds, a cell of density 5 a third of it. Five more optional
  fields: `lit` (0–1, 1 when left out: how much of the colour is drawn by
  the light that reaches it, so lit fog is golden at dusk and dark at night;
  0 keeps a flat colour), `glow` (0–4, 0 when left out: light it gives off
  in its own colour, lighting nothing else), `noiseMetres` (0.5–64 m: the
  size of the detail noise that makes it wispy; left out, smooth),
  `interactive` (true: a walker's passage thins it) and `regrowSeconds`
  (0.5–600 s, 4 when left out: how long a cleared spot takes to fill back).
  The fog draw reads all five (an interactive gas on the medium and high
  quality levels: [Walking through fog](fog.md#walking-through-fog)). Fog
  as a whole:
  [Fog](fog.md).
- **`voxel.fluid`** (only with the use `liquid`): the fluid block, its
  look, waves, flow, foam, caustics, underwater view and sounds, every
  field optional; the editor's Fluid card and its presets (ocean, lake,
  river, swamp, lava, acid) set it: [Fluids](fluids.md).
- **`voxel.dressing`**: the scatter whose plants grow on its surfaces
  (grass, flowers, reeds, pebbles: [Scatter](scatter.md)). A scatter the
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
  `{albedo, normal, orm}` (texture assets: the albedo with the **height in
  its alpha** (white the surface, black `heightDepth` below it; an albedo
  with no alpha channel reads mid height); a
  tangent-space normal map with green up, its alpha unused; occlusion,
  roughness and metalness in R, G and B, and in its alpha the **glow
  mask**, below); floor and ceiling use the wall's when left out. A set
  needs its albedo; a normal or ORM map left out is flat.

  **Voxel textures are KTX2 only.** Each texture a set names must be one
  image in a KTX2 file (Basis Universal, ETC1S or UASTC; not a texture
  array or a cube map) holding its **whole mip chain**, down to 1 × 1. The
  engine never encodes a voxel texture: a build ships the file as it is
  stored, and a page reads only the levels its quality level keeps.
  Binding a set to anything else (a PNG, JPEG or WebP, a KTX2 without its
  levels, an array) is refused by `setMaterial` with the reason. To make
  them: the Studio's Texture Designer renders a material with the
  `thirdlight` packing and KTX2 on (the albedo ETC1S with its height in A,
  normal and ORM UASTC, every level), or KTX-Software's `ktx create` with
  `--levels` down to 1 × 1 (`--encode basis-lz` for the albedo, `uastc`
  for the normal and ORM), or an image imported with a KTX2 [texture import
  encoding](../assets.md#ktx2-textures) (colour for the albedo, normal map,
  data for the ORM: an encode you ask for once at import, never one the
  engine makes on its own).

  **Sizes.** A map's textures may differ in size: each is drawn at its
  own, up to the quality level's detail (a construction tile at its texel
  density). The page's texture slots are as large as the largest texture
  bound, so small textures cost little memory and many of them fit. Author square textures with a power-of-two side (4096 × 4096
  for a 4 × 4 m wall at full detail); one that is not draws its mean colour
  and is named in Problems. No project limit counts materials or sets: a
  world may use all 4,095 material ids.

  **Projects bound to images before.** A project whose sets name PNG, JPEG
  or WebP textures (bound before voxel textures were KTX2 only) opens and
  keeps its data as it is: those materials draw their flat colour, and
  Problems has one line a material and texture saying so, until the
  texture is imported again as a KTX2 (the line then goes). Nothing is
  converted. Play starts with them flat (a `voxel_map_flat` line); an
  export refuses, naming each.

- **Glow**: the material's **Glow colour** (`params.emissive`) and **Glow
  strength** (`params.emissiveIntensity`, 0–16), the same two fields meshes
  use. A voxel surface of a glowing material draws its glow times its colour
  (so it keeps its texture), blended into its neighbours as its colour is,
  and with the [voxel light volume](world.md#light-in-a-voxel-world) (WebGPU) it lights
  the surfaces round it softly: there is no shadow from a glow and no
  highlight (add a lamp for a crisp pool of light). A switchable glow is two
  materials (the lit one an instance of the unlit with its own voxel id and a
  glow): the game changes the cell's material. Past the mesh rings the far
  field draws the glow too, unlit (so a lit landmark or a town at night
  glows from afar): each glowing material's glow times the mean of what it
  draws, the value the light volume takes. Fine bricks and far meshes draw it
  by material; the coarse bricks (2 m and coarser) bake it beside their
  colours, so there a glow takes its surface's hue (a glow colour unlike its
  surface's reads in the surface's) and reaches about one of their samples
  onto the faces beside it (a roof's glow onto the top of its gable wall).
  The far cache is not rebuilt for it. A record edit is live.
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

- **`voxel.climb`** (not with liquid or gas): what a character may do with
  its cells, in the ground and in structures: `{ledges?, walls?, vault?}`,
  hang from their edges (true when left out), climb their sides (false) and
  jump over them (true); without the field they are not marked. In the
  Inspector: **climbable**, and under it the three. A variant changes what
  it says of its parent's. The moves:
  [Climbing and parkour](../climbing.md).
- **`voxel.damage`** (not with liquid or gas): what its built cells turn
  into as they break: `{cracks?, looks?, hole?, edge?, inside?, rubble?}`,
  cracks first, then up to four other voxel materials it is drawn in one
  after the other, then a hole with a ragged edge that shows the wall's
  inside, and the rubble it leaves: [Walls that break in layers](breaking.md).
  Without it they show their kit's damage stages.
- **`voxel.acoustics`** (not with liquid or gas): what its walls do to
  sound, `{muffle?, echo?}`, each 0–1: how much of a sound half a metre of it
  takes, and how well it throws sound back into a room. Left out, both go by
  its density, so brick muffles more than wood without a word
  ([Walls and rooms](../audio.md#walls-and-rooms)).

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
and for a gas its colour, full density, Lit, Glow, Wisp size (`noiseMetres`),
Interactive and Regrow time.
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
world page alike). **Textures stream in by distance**: the textures of the
materials near the camera (and ahead of it when it moves) are loaded into a
pool of slots, smallest mip levels first, so a surface first shows its
material's colour times its texture's average colour, then sharpens; a
texture far away leaves its slot for a nearer one. Each texture in reach
holds a small copy of its colour map (a quarter of the slot's side); the
nearest that the memory allows also hold the whole set (colour, normal and
ORM maps). Of a set only what a picture can show is loaded: at first a
quarter of its side, and the finer levels as the camera comes near one of
its surfaces (4096 × 4096 on a 4 m tile, on a screen of 2560 × 1440: half
its side from about 12 m on, all of it from about 6 m). Beyond about 64 m every material draws its small copy (on screen
it is already smaller than that), with its ORM's average (a metal stays a
metal), the normal and ORM maps fading out between 64 m and 96 m; the far
field draws the small copy too. A material walked away from keeps what it
has while there is room, also when another scene takes over. So hundreds of
4K materials fit, and every material near the camera is as sharp as the
picture can show it as long as the memory holds their sets. Textures load a
little each frame, in bands, so a large one never stalls a frame. Behind a
loading screen the sets of all the project's voxel materials come too, at a
quarter of their side, once those near the camera are in: who lands in the
middle of a city sees it with its textures. The pool's size comes
from the quality level's memory (grown on a machine with more:
[budgets follow the machine](../../concepts/streaming-and-budgets.md)),
never from how many materials a project has: a place where more textures are near than even their small copies fit
draws the rest in their average colours, counted in the worlds' diagnostics (`materialPool`) and
named once in Problems (`voxel_pool_full`). A texture that cannot be drawn
(unreadable, not square, another GPU format) draws its average colour and is
named in Problems (`voxel_map_refused`; a KTX2 that is not square, or whose
side is not a power of two, is also named when bound: `voxel_texture_shape`).
A texture a Play leaves out (not a KTX2) draws its material's flat colour. A scene's ready flag waits for the
near textures, as sharp as they are seen (never ready over flat near
surfaces; a full pool's average colours count as settled). The voxel world page's `?patterns=1` draws the
old test patterns instead.

**Texture detail by quality level.** Author one set, at 1024 texels a
metre (4096 × 4096 for a 4 × 4 m wall). Each quality level draws the
textures near the camera down to its **Surface textures**
(`voxelTexelDensity` on a
[quality level](../../reference/content-blocks-environment.md), 64–4096 in
powers of two; else its lighting tier's: low and medium 512, high 1024
texels a metre), so a 4096² set is drawn from its 2048² level at low and
medium and whole at high, reading only the levels it draws. Changing the
level while the game runs keeps what is drawn: a level of smaller detail
draws the textures already in memory at its own size, fetching nothing
again; one of larger detail fills its larger copies in the background,
smallest levels first, while the old ones still draw, switches to them once
every texture near the camera has its small levels in, then sharpens in
place. No frame draws without textures, and nothing reloads. Play, an export, the Scene view and the voxel world page
(`?quality=low|medium|high`) draw the same way. A build ships each set's
files cut into their mip levels, as it ships any streamed texture.

**Scripts read the records:** `ctx.voxels.materialAt(x, y, z)` gives the
material of the voxel at a point and `ctx.voxels.materialOf(id)` the one a
voxel id is: `{id, materialId, name, use, kit, physical: {profile?,
density, friction, restitution, flowRate?}, gameData, climb,
acoustics: {muffle, echo}}`, as the build ships
it (null where the world is not loaded, the cell is air, or no material
has the id). Use it for footsteps, how much a block takes to break, or
what a liquid does. The engine itself reads none of it: chunk colliders
keep one friction (a triangle-mesh collider has no friction per
triangle).

Next: [Voxel kits](kits.md).
