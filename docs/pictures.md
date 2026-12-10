# The picture set

How a phase's looks are judged: a fixed list of pictures taken by one command, opened by an agent who writes
what it sees and what is wrong, then looked at by the owner. No pixel percentages, no timing bounds: a picture is
read, never measured against a threshold.

## The list

`tools/voxel-bench/picture-list.ts` is the one list: each picture's id (the same from phase to phase), title and
one line of what to look for.

- **L1–L56, world pictures**: the lighting bench's reference cameras and rooms (`lighting-cameras.ts`) on the
  8 km town of staging's `voxel-slice` project (world `far`, staged once by `run.mjs far-world`; nothing is
  generated per run), low tier, WebGPU, 1280 × 720, at the tier's cap. Four `light-shots` runs: the day run
  (two lit props, the L-shaped room) and the lamps run (128 lamps). **L23 and L24** are the fog bank
  (`bench-fog.ts`): a hollow dug into the town's empty lot beside the room camera's house and filled with a gas
  material by one `flood` stroke with a fade, written through the commands before Play and taken out after by
  the project's undo (the world's files end as they were); L23 from 17 m off and 6 m up, L24 from inside the
  bank, 1.7 m over the hollow's floor, looking up at its rim. Their facts hold the gas as drawn (the density
  window, whether the eye stood in gas) and what the bench wrote. **L62** is a fog body standing free on the empty
  lot west of the meadow camera (`BENCH_FOG_BODIES`, placed with the bench fog and undone first), its near corner from 4 m
  off at eye height: its side and top thin into the open air. **L64–L66** are the far bank (`BENCH_FOG_BODIES.far`, a run of
  their own, `farFog`: a soft fog body 220 × 140 m, up to 16 m deep, thinning over 14 m, 30 % of its ground clear in 24 m patches, south of the town, placed with the bench fog
  and undone first): L64 from 300 m south and 80 m up, L65 from 2 km east and 600 m up (both past the density window:
  the far fog's boxes), L66 from 20 m off its east end looking along it, where the march hands it to the far fog at
  the window's edge. Bench takes `fog-far-300-b` and `fog-far-2km-b` are their second angles. **L67 is a lamp in mist at night** (a run of its own,
  `fogLamps`: the bench fog with `BENCH_FOG_LAMPS`, two of the street lamps' lights standing in the bank's mist 3 m over the
  hollow's floor, the west one shadowed and the east one not, placed with the lamps and taken out after), from 16 m
  north-east and 2.5 m over the lot; bench take `fog-lamp-b` is its second angle (17 m south-west). Takes
  `fog-house-night` and `fog-house-night-b` (not in the list) put an unshadowed lamp in the room camera's house beside
  the bank (`BENCH_HOUSE_LAMP`): the mist outside its wall lit through it. **L68 is indoor fog beside different outdoor fog** (a run of its own, `fogIndoor`:
  `bench-indoor-fog.ts`, a generated one-storey house with a window and a door placed by commands on the empty lot
  west of the room camera's house, its rooms filled with a warm orange smoke by one gas stroke in the house's own grid,
  and the bench mist round it as a fog body in the world grid, placed after the bench fog and undone first; a shadowed
  street lamp in the room, `BENCH_INDOOR_FOG_LAMP`, lit at night only), at noon from 17 m east-south-east; bench take `fog-indoor-b` looks in through its door from 4 m off at eye height, and `fog-indoor-night` and
  `fog-indoor-b-night` are the two at night, the smoke lit by the lamp. **L25 and L26** are the bench cover
  (`bench-cover.ts`), in a third run of their own (`cover`: the other runs' pictures keep the bare ground they
  have had from phase to phase): the engine's Basic Kit added to the project (its four starter plants and its
  dressings), the kit's Meadow set on the town's grass and its Gravel on the town's gravel, a gravel road painted
  across the town's three empty lots and a shelf of ground set under a pond's rim, all through the commands before
  Play and taken out after by the project's undo, newest first (the strokes, the two materials, the kit; the files
  the kit's add wrote are removed, and the far cache is read once so it is current when the backend stops); L25
  the meadow from 2.4 m up with the road across it, L26 the pond's reeds from 8.5 m off. Their run's own JSON
  (`<pack>.raw/cover/light-shots.json`) holds the cover as the page's cover path holds it (species, sets, points)
  and the count of clumps and triangles the view drew. **L27 and L28** are the bench stand (`bench-stand.ts`), in
  the same cover run after the cover is placed: three models made by code with `_COL` parts (the test tree with a
  dense crown, the same with leaf cards cut to 40 %, a rock) written into `assets/bench-stand/` and imported, then
  six trees and four rocks made Static on the empty lot (5, 6) by `createEntity` (each model's first stamp makes
  its two stamp materials in the same undo step), so their cells are the world's prop overlay; taken out by the
  project's undo before the cover is (and the folder removed). **The rule-grown woods beside it** are placed by
  the cover run itself, first (`placeStandWoods`: a tree model made by code imported into `assets/bench-woods/`
  with its stamp materials, a dressing whose one large species is that tree, an instance of the town's grass naming
  it, one paint of the patch x −28 … −16 m, z −8 … 2 m; the large-plant set grows four trees there, stamped and drawn
  as stored copies, never scene objects; naming the dressing takes about 12 s since D857's fix), and taken out by
  commands of their own after every undo-taken part (the patch painted back to grass, the rest deleted, the far
  cache read so its rebuild lands before the backend stops). `node tools/voxel-bench/run.mjs stand-woods
  place|remove` does the same by hand (and takes out what a stopped run left). L27 a tree and a rock
  from 6 m off with the rule-grown trees behind them (models, cover round their feet), L28 the whole stand from 150 m
  west, 45° down (past the detail reach: its cells in the stamp materials' colours). The run's JSON holds what each
  `createEntity` answered of its props (`benchCover.stand`) and the page's drawn and cut stamped models and plants
  (`stampedModels`, `plants`). **L29–L36 are the water cameras** (`bench-water.ts`), in a fourth run of their own
  (`water`): a lake (a bowl dug into the flat ground east of the town by one dig stroke and a water body seeded in it
  half a metre under its rim), a river spline over the flat ground south of it, a river spline laid down the steep
  face of the slope further east (the fall) and a trench dug beside the reference house's north wall filled with a
  bench lava (a liquid material with an emissive colour) by one `flood` stroke, all through the commands before Play
  and taken out after by the project's undo, newest first, the lava material deleted and the far cache read so its
  rebuild lands. The water is the worlds' own (voxel id 5, the record `run.mjs textures --water` gives staging's
  project: the town's ponds, the hilly world's lakes and the caves' pools are id 5 too). L29 the lake from 17 m off at
  noon, L30 the river from over its start, L31 the fall from beside the slope, L32 the eye under the lake looking up,
  L33 the eye on the lake's surface, L34 the lava trench at night, lit by a lamp the bench lays in the yard beside it (`LAVA_LAMP`: no liquid glows before
  the fluid shader); L35 and L36 the world's sea (set at 24 m on the
  world's object, `BENCH_SEA`, from 49a.2) over a valley whose floor runs out of the world at its west edge 15–22 m
  up, from its side and from 660 m off and 140 m up; setting it builds again the far cache's chunks of the sea's columns. The run's JSON holds what the bench wrote
  (`benchWater`). **L37–L39 are natural ground close**, where the terrain mesher's look is judged: L37 the rolling
  hills east of the town from 2.5 m over their slope (day run), L38 the bench lake's dug north bank from 2 m off its
  rim (water run), L39 the dug cave's mouth on its hillside from 9 m out (day run); nothing is placed for them.
  **L40–L41 are shores close** (water run), where the water's reach to its banks is judged: L40 the bench river's
  east bank from 4.5 m off its middle looking downstream, L41 a town pond (lot (6, 4), without the cover run's shelf or
  reeds) from over its water down onto its east waterline under the stone rim.
  **L42–L46 are lighting cameras with the light volume on** (two runs of their own, `dayVolume` and `lampsVolume`:
  the day and lamps runs' bench data with `--query '&voxelLight=volume'`, the page's switch a quality level's
  `voxelLight` lays over its tier): low draws direct light only (its tier, from 49g.5), so L1–L4 and L7 no longer show
  the volume medium and high draw (the settle, the bounce, the blotches). Taken at low with the volume on rather than
  at medium, so each stands beside the same camera of the packs before 49g.5 with only the volume's own changes
  between them. L42 the street at noon (L1's camera), L43 the room with a window (L2's), L44 the cave (L3's), L45 the
  street at night (L4's), L46 the many-lamps room (L7's).
  **L47 is see-through on the town** (a run of its own, `seeThrough`: the day run's bench data with `--rooms
  see-through`, the bench subject in the room camera's house and the camera's occlusion see-through): L12's camera,
  every voxel program built with the see-through mask over the town's textured sets (E105's case on the iGPU).
  **L48 is Static props in Play** (a run of its own, `staticProps`: bench-stand.ts `BENCH_STATIC_PROPS`): a market
  stall and a crate stack made by code, each a model of several parts, both drawing one project material with colour,
  normal and ORM images made by code (a shared trim's case), one object of each made Static (and stamped) on the
  stand's lot by `createEntity`, so static batching merges each model's parts into one draw; taken out by the
  project's undo, then the far cache read so its rebuild lands. The shot's JSON holds the page's `merging` (cells, `viewDrawn`: cells whose view
  draw holds triangles, merged members) beside `stampedModels`.
  **L49–L53 are many materials** (a run of its own, `sets`, on staging's `bench-sets-4095` project, world `sets`,
  made once by `run.mjs many-sets` generate, bind and world: 4,095 voxel materials, each its own 16² KTX2 set, a
  pillar each on a 64 × 64 grid 16 m apart): L49 among the pillars and L50 from 200 m, settled (the pool's near
  textures in); L51–L52–L53 the near camera 1, 2 and 4 s after its move (`--arrival-shots --arrival-at 1,2,4`),
  stills of the streaming-in before the view settles (taken is all they need; a still shows no motion). The shots'
  JSON holds the pool's counts (`materialPool`). The project stays on staging for the phase run; it is engine-owned
  bench data, never a game's.
  **L54 is fires in Play** (a run of its own, `fires`: bench-fire-sheet.ts): a flame sheet made by code (4 × 4 frames)
  imported as a texture asset, a fire effect whose additive billboards read it over each flame's life, three fires on
  the static props' empty lot, at night from L48's place; taken out by the project's undo (the folder removed). The
  shot's JSON holds what was placed (`benchCover.fireSheet`) and where the Play build holds the texture
  (`fireSheetBuild`: the build opened as the page opens it; a project effect's texture is among the start's rows, and
  the catalog's lookup finds it); not a v5 build, a texture the lookup does not find, or an `effect_asset_missing`
  Problems line is a problem of the run.
  **L55 is the far glow at night** (a run of its own, `farGlow`: bench-far-glow.ts): the town's roof tile material
  given a warm glow (`#ffb060` × 3) by one `setMaterial` before Play and taken back by the project's undo (a record
  edit: no voxel written, the far cache not rebuilt), seen at night from L16's place (250 m east, 88 m up), where the
  whole town is the far field's; at night nothing but the glow shows there (from 600 m the roofs filled too little of
  the frame to count as voxels). The shot's JSON holds what was set (`benchCover.farGlow`).
  **L56 is a card kit kept off a box** (a run of its own, `cards`: bench-card-kit.ts): one model file of three card
  pieces made by code (a low wide green `fern`, a small yellow `tuft`, a tall pink `bloom`, opaque, each at the
  file's origin) imported into `assets/bench-card-kit/`, a dressing whose one cover species names the `bloom` piece
  and keeps out of an `outside` area box (x −63 … −55, z 1.5 … 8.5 m on the empty lots), and the town's grass naming
  it; seen at noon from 2.2 m up south-east of the box. Only pink clumps grow (the kit's other pieces never), none in
  the box. Taken out by the project's undo (the folder removed); no voxel is written. The shot's JSON holds what was
  placed (`benchCover.cardKit`).
  **L57–L61 are the bench forest** (a run of its own, `forest`: bench-forest.ts): a dressing whose one large species
  is the Basic Kit's Woodland tree (seed 1, the kit's 0.012 a m²) named by an instance of the world's grass painted
  over a km² of the valley north of the town (x −500 … 500, z −1,350 … −350 m), about 7,000 trees, seen at noon from
  the wood's south edge at the detail reach (L57), 100 m (L58), 300 m (L59), 1 km (L60) and from 30 m inside it (L61).
  The picture run takes it from its cached bench world (`bench-town-forest`, below, "Cached bench worlds"); placing
  it there once took about 30 minutes in 52's run, where placing and undoing it on the town took 1,800 s a run. The shot's JSON holds the plants held, drawn and cut and the copy rows by level.
  **L69–L73 are the hand-over cameras** (52): one at each edge where a ring hands to the next at low, the edge in the
  frame's middle: the stamped stand (`cover` run) from 43 m east and 45 m up across the stamped-prop cut (L69); the
  town down the street between rows 4 and 5 from 130 m east, 20 m up, across the level-1 edge at 128 m (L70); the town
  from 190 m north and 30 m up across the mesh rings' end at 192 m (L71); the bench meadow (`cover` run) along its
  diagonal from 1.8 m up, its cover ending at 40 m (L72); the same street from its west end at eye height, the kit
  pieces ending at the detail reach (L73). The demo's own hand-over takes are bench takes, not in the list.
- **E1–E27, editor screens**, 1600 × 900: the editor with a scene, structure mode, a water body, a spline road (a
  fresh backend's made yard), the voxel world page and Play with the Profiler (staging's town), and the world mode
  (E7, on the yard: a hill raised, smoothed and painted there by the strokes the mode's brush sends, then one
  Add stroke dragged with the real pointer; the view before that drag is kept beside it in the raw folder as
  `screen-world-mode-before-drag.png`, and the picture's facts say what the drag did), its Fill rail (E8, after
  E7: two hollows dug by commands, a gas material made; then with the real pointer one stroke of the fog brush (one
  `gas` brush command at the panel's density and soft rim, its dabs the points), a
  fog fill of the far hollow with its level dragged down, and a fill of the near hollow, which a trench breaches, so
  it is refused and its leak marked. The facts hold each command's answer and the Scene view's gas as drawn; the
  same view with the panel's fog view switched to Density is kept beside it in the raw folder as
  `screen-world-fill-density.png`), and the Dressing card (E9, last on the yard: the Basic Kit added, the yard's
  grass naming its Meadow and the lane's road its Gravel, the lane framed, the grass material chosen in the
  Project window so its Inspector's Dressing card stands beside the Scene view. After the picture, with the real
  pointer: the grass's density typed lower on the card, the material's dressing cleared in the card's picker and
  picked again, and the world mode's Rules rail reading a point of the meadow, kept in the raw folder as
  `screen-dressing-card-rules.png`; the facts say what the Scene view's cover did at each step and what the
  rail listed), and a fog body (E10, after E9: a third hollow dug by a command, the mist made if the project has
  none; then with the real pointer on the Fill rail, the Fog body tool, its height, density and fade typed into the
  panel, one drag from the hollow's floor to the grass beyond it, which is one `createEntity` of the body; the mode
  closed and the body selected, its Inspector section beside the view. The facts hold the drag's cells, the
  answer, the record as stored and the Scene view's gas as drawn), and a grown stand (E11, after E10: the Basic Kit's
  Woodland named by a ground material and a patch north of the house painted with it, the large set growing trees and
  bushes there; the view framed on the patch and the material's Dressing card beside it with its tree species open.
  After the picture, with the real pointer on the world mode's Plants rail: one plant picked and deleted with the
  Delete key, one pressed and dragged over the ground, kept in the raw folder as `screen-large-plants-edited.png`; the
  facts hold the plants grown, what each gesture picked and its result, and the plants after), and the world map
  (E12, on staging's town after E5 and E6, `world-map-screen.ts`: three marker objects laid by commands, a house, a
  fog body in the bench mist and a water body whose level stands under the ground so it writes nothing; the editor
  opened at `?quality=low`, Map switched on with M and settled by the far field's counts standing still, the whole
  town in view. Then with the real pointer a drag across the map, its frames timed, and one click on the town's far
  side, the view settled where it landed, kept in the raw folder as `screen-world-map-jumped.png`; after it three
  small dig strokes 4 km apart read the backend's residency. Everything laid is taken out by the project's undo,
  newest first, and the far cache is read once after. The facts hold the far nodes drawn and their GPU bytes, the
  markers by kind, the pose before and after the jump, the pan's frame intervals and each residency read), and a cut-away house (E13, last on the yard after E11, `cutawayScreen` in `editor-screens.ts`: a box of a
  person's size laid in the house's ground-floor room by a command; the house's structure mode opened and, with the
  real pointer on the Stairs column's Draw tool, one flight dragged across the room's middle on the ground floor;
  the mode closed, the box selected, and the View menu's Cut-away preview switched on with the real pointer: the
  room seen with what stands over the box's head round it left out, as Play cuts it. The same view with View →
  Voxels → Regions is kept in the raw folder as `screen-voxel-regions.png`, and the drag's ghost before the release
  as `screen-stairs-drag.png`; the facts hold the drag's cells, the tool's command and answer, the stairs as stored
  and the cut boxes the view holds (`data-see-through`)), and a new project from the 3D starter (E14, `starterScreen`
  in `editor-screens.ts`, on a fresh backend of its own: the project made from `templates/starter-3d` as the
  Projects page makes it, the editor opened on it, the player selected and framed, backed off six wheel steps, and
  the picture taken once the Meadow's cover has grown on the starter's grass and its world is settled; the facts
  hold the Hierarchy's rows, the cover as drawn and the project's Problems), and a project holding the removed level
  systems (E15, `retiredScreen`, on a fresh backend of its own: a copy of `tests/fixtures/retired-systems` put in
  place of a new project of the same id while the backend is stopped, the editor opened on it and the Problems tab
  shown once a `retired-systems` line is in it; the facts hold the Hierarchy's rows and the project's
  `retired-systems` lines), and a walker wading in Play (E16, on staging's town after E6, `wadingScreen` in
  `editor-screens.ts`: the bench water's lake laid by its two commands, a walker (a box of a person's size with the
  3D character controller) made in its west shallows, about 0.6 m deep, and a follow camera on it above every other
  camera, and the fluids' engine effects (the Basic Kit's splash, wake and mist) set where the project lacks them; the
  editor opened, Play started and settled as E6's, then the walker walked forward into the lake (W held 1.5 s) and the
  picture of the editor with Play taken while it walks (its ripples and wake; motion itself is unverified in a still);
  then Play stopped
  and everything taken out by the project's undo, newest first, the far cache read once after; the facts hold what
  was laid), a walker's wake in a fog bank (E31, on staging's town after E16, `fog-wake-screen.ts`: the bench fog
  body `edge` laid with the bench mist made interactive for the run (a 30 s regrow), a walker (E16's box with the
  controller) in the bank's corner toward −x, −z and a follow camera on it; Play started with `&fogInteractive=on` (low
  runs no interactive fog by default) and settled as E6's, the walker walked across the bank (W held 4 s) and the
  picture taken 0.5 s after it stopped; then again from high over its path (kept beside it, `-above`), Play started
  again; everything taken out by the project's undo and the bench fog's own; a still: motion is unverified), a fog body
  in a turned house (E32, `fogBodyHouseScreen`, last of the yard's on a page of its own: a one-storey house 8 × 6 m
  made turned 30° in the yard's south-west corner and a fog body made as a root object in its room, by commands; the
  body selected and framed, the pointer moved off the gizmo; its outline of the cells it writes on the house's axes and
  the Inspector's lattice line; the facts hold the line's text and the stored places), the Fluid card (E17, `fluidCardScreen`, after the yard's others on a page of its own: the lake framed,
  the water material shown from the Project window, the Lake preset picked and applied with the real pointer, the
  Waves group opened beside Look), the Flow rail (E18, `flowRailScreen`, on a page of its own: the world mode on
  the lake, its Flow rail's Guide tool, a guide dragged with the real pointer across the water west to east, then the
  pointer moved over the water until the arrows round it are drawn; the facts hold the drag, the stored spline and
  the arrows' count), a world made from a heightmap (E19, `heightmap-screen.ts`, on staging after E6: a neutral 16-bit
  heightmap of rolling hills, 512 pixels of 1 m, 0 to 60 m, written into a folder of its own in the project and made a
  new world by `createVoxelWorld`'s heightmap start in the town ground's material, its far cache waited for, then shown
  on the voxel world page from the south-west and settled by the page's own settle), the same world's ground up close
  (E21, the same page looked from 30 m at the ground of the image's middle, settled again, so the near surface and the
  far field behind it can be judged) and the Import heightmap… form
  (E20, after E19: the editor on the town, its voxel world object selected, the form filled with the same image and
  placement and its preview read; not sent). Then the world is taken out by the project's undo (its folder removed)
  and the image's folder deleted; the facts hold the create's answer (its box, cells, files and the write's counts)
  and the preview's text. The Scene view keeps drawing a fluid (its motion); its settle signal does not count those
  frames. A kit textured by a project material (E22, last on the made yard, `kit-material-screen.ts`): the bench
  stone kit's model (placeholder pieces with UVs and no image) and a placeholder timber sheet's three PNG maps
  imported into the yard's project from files, a project material wearing the maps, a kit (the stone kit's slots)
  naming that material, and the house's brick, roof and stone materials naming the kit; the house framed and the
  picture taken once the Scene view's stamp says the kit's material loaded its sheet (the facts hold the kit's and
  materials' states). Material seams on a wainscot wall (E23, after E22, `kit-seam-screen.ts`): an L of wall laid
  free in the yard by `editVoxels` fills (panelling under plaster, a tiled panel set into the long arm), a dado rail
  made in code (one placeholder GLB, 18 triangles, no image) imported from a file and a seam kit filling both seam
  slots with it (the vertical by a rotation), named by the panelling's and the tile's materials (never the house's);
  an object made at the wall's middle framed, the picture taken once the Scene view settled. See-through on the
  yard's house (E24–E26, `seeThroughScreens`, one page of their own): a box of a person's size laid in the
  ground-floor room by a command, selected, framed and backed off four wheel steps, the toolbar's see-through preview
  switched on with the real pointer; E26 as framed (the two-storey house, no cut-away), then the view orbited with
  real left drags to look down at about 55° (E24) and about 10° (E25); each taken once the box's fade eased in with
  cells chosen for it (the facts hold the pitch and the cell counts). E27 is E6 with the light volume on at low (the
  editor opened with `&voxelLight=volume`, which Play is passed): the orbiting Perf camera's light settled while it
  moves, where the volume's settle race showed (D835); not settled in its bound is that race. E28 and E29 are E22's
  view with the kit's look changed for the picture and set back after (`kitLookScreen`, kit-material-screen.ts
  `benchKitLook`, the change made before the editor opens): E28 the kit's material glowing (emissive `#ff8a30` × 3,
  its sheet's ORM alpha opaque, so every piece), E29 the house's three kit-dressed materials' colour charred
  (`#3a3430`, as a burnt instance's): the pieces darken with the faces they dress. E22 is the day picture beside it. E7, E8, E9, E10, E11,
  E22 and E23 each open the editor anew (a browser context of their own), so each frames its view
  from the editor's opening view whichever screens were taken before it; E1–E4 share one page, each framed from
  the one before.

Every picture waits for the engine's own settle signals: streaming still, nothing pending in the simulation, no
texture level loading, the voxel material pool's near textures resident (or on their means) and the light volume
settled (world pictures); the Scene view's worlds and grids settled
with no frame wanted, the page's `settle`, or Play's counts still and the light volume settled (screens). A
picture that does not settle in time is kept as `<id>-…-UNSETTLED.png` and listed "did not settle: <what>".

Changing the list: add an entry (a new id, never a reused one), keep it about 30 pictures (the owner's default; 36 with 47b.7's two, 47b.9's two, 47b.10's one and 47b.13's one; 38 with 47p.5's two, 39 with 47p.8's E11, 40 with 47c.5's E12, 41 with 47c.7's E13, 42 with 48.5's E14, 43 with 48.6's E15, 52 with 49a.0's water cameras L29–L36 and E16, 54 with 49b.4's E17 and E18, 57 with 49f.9's natural ground L37–L39, the plan's new cameras for the hills, a bank and a cave, 59 with 49f.10's shores L40 and L41, a river bank and a pond shore, 61 with 49f.11's E19 and E20, a world from a heightmap and its form, 62 with 49f.9's E21, that world's ground up close, 63 with 49f.13's E22, a kit textured by a project material, 64 with 49f.14's E23, material seams on a wainscot wall, 67 with 49f.15's E24–E26, see-through from a steep and a level camera and in a two-storey house, 73 with the 49g close's L42–L46 and E27, the lighting cameras and E6 with the light volume on, since low draws none, 74 with 49h.3's L47, see-through on the textured town, 75 with 49h.4's L48, Static props in Play, 80 with 49h.2a's L49–L53, the 4,095-material world near, from 200 m and three stills of it streaming in, 83 with 49h.6's L54, E28 and E29, fires in Play, a lit kit strip and burnt kit edges, 84 with 49h.8's L55, the far glow at night, 85 with 49h.9's L56, a card kit's one piece kept off a box, 90 with 50.1's L57–L61, the bench forest from its five cameras, 91 with 50.4's E30, a tree as model and as impostor, 92 with 51.4's L62, a free-standing fog body's edge up close, 93 with 51.5's E31, a walker's wake in a fog bank, 96 with 51.6's L64–L66, a wide fog bank at 300 m and 2 km and at the density window's edge, 97 with 51b.1's L67, a lamp in mist at night, 98 with 51b.3's L68, indoor fog beside different outdoor fog, 99 with 51b.5's E32, a fog body in a turned house, 104 with 52.0's L69–L73, the hand-over cameras at the stamped-prop cut, the level-1 edge, the mesh rings' end, a cover edge and a street's far end),
and say in the phase's results what was added or dropped.

## Running it

```
tools/gate.sh start pictures; tools/gate.sh wait     # alone, detached (the whole set: about an hour)
tools/gate.sh start pictures --only L57,L58; tools/gate.sh wait   # some pictures alone
tools/gate.sh start phase; tools/gate.sh wait        # the phase run: the pictures its change needs, after the perf report
tools/gate.sh start phase --pictures all; tools/gate.sh wait      # the phase run with the whole set
```

**Pictures by what changed.** The phase run gives the picture command the paths its branch changed since the merge
base with `main` (`git diff --name-only`, `--changed FILE`), and `tools/voxel-bench/picture-areas.ts` picks the
pictures they need from one table: documentation, tests (`*.test.ts` and the like), the MCP adapter, the protocol,
the exporter's scan and the tools other than the benches take none; the package paths an area owns (a folder or an
exact list, never a word in a name; a file the shared material, shader, surface or stream code reads is never an
area's) take its pictures (fog, fluids, plants and cover, see-through, the light volume, effects, material sets, the
editor's screens); **every other
path under `packages/`, the lockfile and the picture code itself are the renderer's shared paths and take the whole
set**, as does a branch with no difference. A wrong guess costs minutes, never a missed picture. The choice and its
reason are in the run's summary (`pictures chosen: …`), in `pictures.json` (`choice`) and the README. A picture not
taken is in `pictures.json` as `not taken: untouched` (not red, not counted as failed); the read's skeleton names
those in one line and the review page says "as the previous pack" for them.

`TL_PICTURES_DIR=DIR` puts the pack in `DIR/<run>/` (default `~/.cache/thirdlight-pictures/<run>/`). The command
itself is `node tools/voxel-bench/run.mjs pictures --out DIR [--only L1,E2] [--changed FILE]` inside a capped scope. It needs the
GPU: on a host without one it takes nothing (software rendering is not the product's look). It starts staging
when staging is not running and stops it after; nothing is left running.

**Cached bench worlds.** The forest, cover (meadow, road, reeds, stand) and water runs take from bench projects of
their own in staging's data root, `bench-town-forest`, `bench-town-cover` and `bench-town-water` beside
`bench-sets-4095` (`tools/voxel-bench/bench-world.ts`): a copy of `voxel-slice` whose unchanged files are hard links,
the bench placed once by the same bench code with no undo, the far cache read, and a `bench-world.json` holding its
key (the bench and its options, a digest of its placement modules' code with the packages left out, the engine's
stored-format versions, a digest of the town's voxel files). The run passes `--project <world> --bench-world <run>`
to light-shots, which then places and undoes nothing of that bench; `node tools/voxel-bench/run.mjs bench-world
forest|cover|water [--rebuild]` makes one, and the picture command makes a missing or stale one first (a world that
cannot be made leaves the run to place and undo on the town, as before). The backend writes every file under a
project as a new file renamed into place, so a placement replaces the bench project's link and never writes the
town; the copy leaves out what is written in place (`.thirdlight/`, `cache/voxel-undo`) and writes the files naming
the project (`project.json`, `content.json`, the scenes) anew. One folder a bench (a new key replaces it); the three
hold at most 2 GB of their own bytes together, and none is made under 4 GB free. Engine code is not in the key: a
cached world is a project saved by an earlier build, which the engine opens anyway; an engine change to what a
placement writes, without a stored-format bump, is served the stale world until `--rebuild`, so rebuild after one. A run that changes a world's drawing fields (`--ways …+impostorSize`) places its own forest.
Every run's place, take and undo seconds are in `pictures.json` (`runSeconds`).

The pack: one PNG a picture (`L01-street-noon.png` …), `pictures.json` (id, title, what to look for, file, settle
state, the bench's speck count for world pictures, capture facts), `README.md`, `perf-report.md` (the newest phase
performance report beside the one before it) and `read.md`, the skeleton of the read. The benches' own output
(every picture they took, their JSON and logs) is in `<pack>.raw/`.

A picture that could not be taken or did not settle within its timeout (120 s a screen, `SETTLE_MS` in
`editor-screens.ts`; a world picture's camera light-shots' `--timeout`, 180 s by default) turns `pictures` and
the phase run RED: the run could not do its job. Besides the timeouts that only catch a hang (a unit test's 30 s,
the boot check's start timeouts), that settle timeout is the only time-dependent red in the suite: no unit test
and no boot test asserts a wall time. What a picture shows never turns anything red.

## The read

The agent opens every picture (the Read tool shows images) and fills `read.md`, one block a picture:

```
## L4 — Street at night
Sees: one or two plain sentences of what is actually in the picture.
Wrong: what looks wrong (light leaks, specks, banding, black or empty areas, half-loaded or missing textures,
       wrong scale, UI overlapping), or "nothing seen".
Sure: high / medium / low, and why when not high.
Against the previous pack: as before
```

The last line is the verdict the review page flags by (`tools/review/add-phase.mjs` `readsWrong`), and it starts with
exactly one of six phrases, optionally followed by a few words in brackets: `as before`, `changed, expected`,
`changed, better`, `new id: holds` (not flagged), or `changed, worse`, `new id: wrong` (flagged). Anything else is
flagged too, so an unexplained change ("changed (Problems +2)") stays in front of the owner. A picture that looks as
it did is `as before` with "Wrong: nothing seen."; a read without the verdict line falls back to its Wrong line, where
only "nothing seen", "nothing new", "nothing wrong", "as before" and "the known look" are not flagged.

Then five lines at the top: how many pictures, how many with something wrong, the three things most worth the
owner's eye.

**The set is a baseline for deviation** (owner, 2026-11-27). The reader opens each picture beside the previous
phase's of the same id and reports what CHANGED: a picture that looks as it did is "as before" in one line, whatever
it shows, and nothing in it is listed as wrong or filed again. Only a change for the worse, a new picture's own
faults, or something the owner has named gets a Wrong line and a D-row. The reader does not know how a scene was
set up (what is a bench's hollow, a stand-in model, an unfinished look): "cannot tell if intended" is not a
finding. Lighting above all is left alone until the owner says otherwise: nobody has used it in a game or seen it
in motion, and its revisit is on the roadmap's after-the-merge list.

The honesty rule: write what the picture shows, not what the code should produce. Never "looks correct" without
saying what was looked at. "Cannot tell" with the reason is an answer. A read is a first pass for the owner, not
a verdict. The speck count beside a world picture is a recorded number for comparing one camera across phases,
never a pass or fail.

A defect seen gets a D-row in `docs/audit-2026-09-22.md` naming the picture's id; it is not fixed in the read.

## The review page

The owner's page shows two phases, the one being worked on and the one before it, nothing else; each in one
fixed form he can answer with yes or no. One tool builds it, `tools/review/add-phase.mjs` (unit test beside it):

```
node tools/review/add-phase.mjs <phase> --pictures <pack dir>                 # a phase's picture set
node tools/review/add-phase.mjs <phase> --acceptance docs/briefs/acceptance-<phase>.md   # its acceptance text
node tools/review/add-phase.mjs <phase> --title "<title>"                      # rename a section
```

`<phase>` is the phase id in lower case (`47t`); every part of a phase goes under it, in one section. The parts
are copied into `~/.cache/thirdlight-owner-review/<phase>/` (`--root DIR` for another root), so the page needs
nothing outside its folder. Adding a third phase drops the oldest: its section leaves the page and its folder
under the root is deleted (only there; it prints the megabytes freed). The acceptance text stays in the repo; when
it is two phases old it moves to `archive/briefs/` with `git mv`.

A section reads, in this order: **What changed** (the acceptance text's list), **Pictures** (the pack's pictures,
those whose read says something is wrong or that did not settle first and marked, each with its Sees, Wrong and
Sure; a click opens the full picture), **What is wrong** (the read's summary and the acceptance text's list),
**Numbers** (the perf report's table, the picture run's time, the acceptance text's list), **Questions**. A part
not given shows "not provided"; nothing is filled in.

The acceptance text's form (other sections may follow; the page links the whole text as "full text"):

```
# 47T — the test suite reset

## What changed
- at most five lines

## What is wrong
- the new D-rows and what the owner should know is broken

## Numbers
- the check's and the phase run's times, anything measured

## Questions
1. The question in one or two sentences. Default: what stands if he does not answer.
2. … at most five, each with "Default:"; an answered one adds "Answer: …"
```

The tool refuses a text with more than five "What changed" lines, more than five questions or a question without
its default.

The page is served by `python3 -m http.server 8766` in `~/.cache/thirdlight-owner-review` (started with
`setsid nohup`; it does not survive a restart), at `review.html` (and `index.html`): check `curl -s -o /dev/null
-w '%{http_code}' http://localhost:8766/review.html` answers 200, then that one picture's URL opens.
