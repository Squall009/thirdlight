# Assets

Everything about files in a project: the asset database and its sidecars,
the project window, the model and texture formats the importer takes,
texture streaming, packed textures and per-layer slots, levels of detail,
job exports from asset tools and deleting. The idea in short:
[Assets (concept)](../concepts/assets.md).

## The asset database: files and sidecars

Every imported file lives in the game folder (a project in the data root is
its own game folder), as Unity keeps files under `Assets/` and Godot under
`res://`. Next to each file is its `<file>.tlasset` sidecar: the asset's
stable id, its kind, its import settings (a KTX2 encode, audio load type and
preload, texture streaming, vertex colours, …), its labels and its address.
Everything refers to the id, so a file moved or renamed together with its
sidecar keeps every reference. Commit the files and the sidecars; there is
no count limit on either.

- **Uploads** (the project window's file picker or drop, MCP
  `tl_content_upload` + `publishAsset`) are written into the folder chosen
  in the project window, or `assets/` (MCP: `publishAsset {folder}`); a name
  already taken gets `-2`, `-3`, … An upload named as a hidden file (a
  leading dot), a `.tlasset` sidecar, a `*.scene.json` or a resource file
  (`<name>.<kind>.json`) is refused: the file check would take it in as
  project data.
- **A file already in the game folder** is imported where it is: project
  window → "from project folder…" (a picker limited to the game folder; hidden
  entries, `.git` and `thirdlight/` are not offered, a symlink out of the
  folder is refused), or MCP `tl_content_query {target: "projectFiles",
  dir}` then `tl_content_upload {projectPath}` and `publishAsset` with the
  returned `sourcePath`.
- **A whole folder** comes in with **import folder…** in the project window (or
  **upload a folder…**, which first copies a folder from your computer into
  the upload folder): every supported file in it and its subfolders becomes
  an asset named after its file (`assets/audio/voice/line-001.ogg` → an asset
  `line-001`; the id is the name made id-safe, `-2`, … when taken), with the
  labels you type put on every one, in one command and one undo
  ([many files at once](#many-files-at-once)). Importing
  a folder again brings its new files; the files already imported whose bytes
  changed (their digest against their asset's version) are imported again as the
  file check does it (new versions, together one undo step of their own;
  `folderImport.reimported`), even when nothing in the folder is new, and only
  unchanged files are skipped; files no importer takes or that an importer
  refuses are listed, never fatal. MCP: `tl_command importAssets {folder, labels?, ktx2?}`; a
  folder from another machine is sent file by file with
  `tl_content_upload {dataBase64, writeTo}` first.
- **What the folder scan reads.** Every file named `<id>.<kind>.json`
  whose kind is a resource kind (`voxelkit`, `material`, …) is read as
  project data, anywhere in the game folder; a file that does not validate
  is left out with a Problems row (`resource_file_invalid`). The scan does
  not enter folders whose name starts with a dot, `node_modules`, or the
  project's own `thirdlight/` files. Keep raw drafts and source records that
  are not project data in a dot-folder (`art/kits/.drafts/`), or name them so
  the part before `.json` is not a kind (`stone.voxelkit-draft.json`).
- **Imported data** (an FBX converted to GLB, a KTX2 encoded from a PNG or
  JPEG, audio and image headers, the project window's thumbnails, the mip
  parts of streamed textures, the file digests) is kept in
  `thirdlight/cache/imported/`, keyed by the file's digest, the importer's
  version and the settings. It is git-ignored and rebuilt when missing, so a
  fresh clone rebuilds it on first use. What was made of a content that is
  gone is removed by a [cleanup](projects.md#cleaning-up-a-project).
- **The file is the truth.** There is no version list per asset: history is
  the game repository's, as in Unity and Godot. The editor checks the files
  when it connects, when its window gets focus back, after an import and on
  "check files" in Problems (MCP `tl_content_query {target: "integrity",
  check: true}`): a file moved with its sidecar is followed, a changed file
  is imported again with its settings, a missing one is looked for by its
  sidecar; what a check takes in is one ordinary undoable command, however
  many files it is, and shows in the change feed. A file whose size and times did not change is not read again
  (the digests are kept in the import cache, so a restart hashes nothing
  unchanged). Play and the export run the same check first. Checks look only
  at the files that changed: the backend watches the open project's folders
  (one watch per folder on Linux, the whole tree on macOS and Windows) and,
  once a check has looked at every file, later checks visit just the assets
  whose file, sidecar or imported data changed since. Whenever the watch may
  have missed something (it failed, the kernel's event queue may have
  overflowed, a folder holding asset files was renamed or removed, after a
  restart) the next check looks at every file again. On Linux each watched
  folder uses one inotify watch (`fs.inotify.max_user_watches`; a project
  with more folders than that is checked in full every time).
  `THIRDLIGHT_FILE_WATCH=off` turns the watch off. After a full check the
  backend also builds the next Play ahead in the background, so a Play of an
  unchanged project starts without deriving anything again.
- **Reads are verified.** Play serves each file from disk at a URL named by
  its digest and hashes it while it is sent; a file changed since the check
  is refused (`asset_source_changed`), checked again and shipped by the next
  Play. The export copies each file the same way into the standalone game
  (`content/sha256/<digest>`), which needs no editor, backend or game folder.
- **Deleting** an asset (`deleteAsset`, refused while anything uses it)
  deletes its file and sidecar; undo puts both back.
- **Labels and addresses.** Any asset or resource may carry labels (`voice`,
  `level-3`: a letter or digit, then letters, digits, `_ - . /`) and one
  address (a name scripts use, unique in the project), set in the project
  window (labels on many items at once), in the Inspector of the chosen item, or with
  `setLabels {items: [{kind, id}], add?, remove?}` and `setAddress {kind, id,
  address | null}` (one command and one undo however many items). An asset or
  resource with an address or a label is **loadable**: Play and the export
  ship it even when no scene uses it, and scripts load it by name (see
  [Loading assets by name](scripting.md#loading-assets-by-name-from-scripts)). A script that names an asset or a
  sprite sheet by id in a string literal while it is not loadable is a Problems row. An asset field
  (`property.assetRef("door-open")`) needs neither: a build takes along what it starts with and what objects set it to.

## The project window

The project window (the dock's **Project** tab) shows the game folder's real folders, as
Unity's Project window and Godot's FileSystem dock: a folder tree (every
folder of the game folder, and folders the project's files are in) and
**All assets** (every asset file wherever it is). A folder shows its
subfolders, then every asset, resource (prefab, material, script, …) and
scene in it, as tiles or rows (the tile-size slider, the sort menu: name,
kind or file, either way) with a breadcrumb. The list is virtualized and
reads the project index in pages, so tens of thousands of items scroll
without loading them; tiles are the import cache's thumbnails (a model's
pieces load when it is chosen, not to draw its tile). Beside its kind an asset
says when it last changed: "today", "Dec 25", "Dec 2025"; its tooltip has the
time and the file.

- **Search** as in Unity: `t:audio`, `t:material`, `t:scene`, Unity's type
  names (`t:AudioClip`, `t:Texture2D`, `t:Prefab`), `l:voice` (several `l:`
  must all match), `f:voxel` (materials with that badge: `mesh`, `voxel`,
  `kit`, `liquid`, `decal`, `graph`, shown on each material's tile; see
  [voxel materials](voxel/materials.md#voxel-materials)), and words of the
  name, id or file in any order, the closest names first unless the sort menu
  says otherwise. From **All assets** the search covers the whole project,
  every kind of item; in a folder, that folder and its subfolders. The kind
  menu writes the `t:` for you. **Ctrl+K** finds items from anywhere in the
  editor, and objects of the scenes too
  ([Finding things](editor.md#finding-things)).
- **Choosing**: click, Ctrl/Cmd-click, Shift-click (a range, also past the
  tiles on screen), Ctrl/Cmd-A. The labels bar labels every chosen asset and
  resource at once; the Inspector sets the chosen item's address and labels.
- **Organizing**: drag items or folders onto a folder, or cut (Ctrl/Cmd-X)
  and paste (Ctrl/Cmd-V); **new folder**, rename a folder (F2). A move is one
  command and one undo (`moveResources`, `renameFolder`, `createFolder`,
  also over MCP): an asset moves with its sidecar, and ids never change, so
  no reference and no built file changes. A taken target is refused.
- **Importing again**: a right-click on a selection or a folder → **Import
  again…** takes in the files that changed, or gives every chosen texture or
  model another import setting ([many files at once](#many-files-at-once)).
- **Deleting**: **Delete** (or **delete** in the bar, or a right-click)
  deletes everything chosen, folders with everything in them, in one command
  and one undo however many files go. To clean up thousands of files: search
  for them (`t:texture old_`) or open their folder, Ctrl/Cmd-A, Delete. More
  than one item, or a folder, is asked about first. What something else still
  uses stays and is listed with what uses it
  ([deleting](#deleting-assets-prefabs-and-scripts)).
- **Opening**: a double-click opens a folder, or the item's editor (a
  material, animator, graph, effect, script or visual script, library, UI
  document or theme, dialogue, timeline) in the editor window; a scene opens
  in the Scene view; a prefab opens in the prefab editor (it alone, edited
  for every copy: [prefabs](../guides/prefabs.md)); a shader material, an
  environment preset or an asset shows in the Inspector.
- **Creating**: **create ▾** (or a right-click on the list) is the Create
  menu for every kind of resource and scenes; the new item is named in place
  and opens in its editor (or the Inspector).
- The folder chosen is where uploads land and new scenes and resources are
  created ([Where new things go](projects.md#projects)).

## Many files at once

Importing, importing again, moving and deleting take any number of files in
one command: one step on the change feed, one undo.

- **Import again…** (a right-click on a selection or a folder in the project
  window) imports what is chosen again: the files that changed, or with a
  setting every file it fits, changed or not. Textures get an encoding
  ([KTX2](#ktx2-textures), or none), models get their images taken out
  ([extraction](#textures-inside-models-extraction-and-sharing)) or
  [levels of detail](#generated-levels-of-detail). MCP: `updateAssets
  {assetIds?, folders?, ktx2?: "none" | "color" | "normal" | "data",
  extractTextures?, generateLods?}`; naming no assets and no folders takes in
  every file that changed or moved on disk, as the file check does.
- **On every core.** Files are read, checked and converted side by side, on a
  thread for every core but one (eight at most); images are encoded on as many
  threads as the spare cores and a quarter of the memory allow (sixteen at
  most). An image many models carry is encoded once. **upload a folder…**
  sends four files at a time.
- **Fair between projects.** One backend serves every project. When several
  import at once, a thread that comes free takes the next file or image of
  the project that has the fewest under way, so one picture imported here
  waits for the images being encoded at that moment, never for all that
  another project has waiting.
- **Editing goes on meanwhile.** The files are worked on first, and edits made
  in that time are applied as usual; the import then goes in after them. The
  status bar of every editor with the project open counts the files
  ("importing files: 38 of 160").
- **One bad file stops nothing.** A file no importer takes, or one saved again
  while it was read, stays as it was and is listed with the reason. The same
  goes for a delete: what something still uses stays, with what uses it.
- **Long work over MCP.** A call that stops waiting answers `still_working`
  with the command's `requestId`: sending the same command with that id again
  waits for the same work and never does it twice. An answer about many files
  lists the first of each kind and says how many there are.

A project of 10,000 files on a machine with four cores: 5,000 files (textures,
models, sounds) import in about 6 s, 5,000 changed ones are taken in in about
4 s, as many moved ones in 3 to 4 s, and 5,000 deleted in half a second
(their undo 1.5 s). Images encoded to KTX2 take far longer: 60 of 512² about
20 s there, on the two threads it has for that. The change itself is written
in one piece, so that a crash leaves the project as it was before or after,
never between: with 5,000 files the backend answers nobody for 1 to 2 s then.

## Supported glTF extensions

GLB is the only model format the game loads. Besides core glTF 2.0 the
importer accepts these extensions (each has a fixture in `fixtures/import-ext`
that imports, and renders in the editor, Play and the export):

- `EXT_texture_webp` (what the Blender pipeline writes), `KHR_texture_transform`,
  `KHR_mesh_quantization`, `KHR_materials_unlit` and the material extensions
  `clearcoat`, `emissive_strength`, `ior`, `sheen`, `specular`, `transmission`
  and `volume`;
- compression: `EXT_meshopt_compression` (the importer decodes it itself and
  checks the decoded data), `KHR_draco_mesh_compression` and
  `KHR_texture_basisu` (KTX2 / Basis Universal GPU textures). Draco and KTX2
  payloads are checked for structure, header and declared sizes at import and
  decoded when the model loads; a stream that does not decode shows in
  Problems ("view") in the editor.

Any other extension is refused at import with `asset_extension_unsupported`,
naming it; an allowlisted extension in a place where it would mean nothing, or
not declared in `extensionsUsed`, is refused too.

Bones and morph targets (shape keys in Blender) move a mesh: a file may have 4
skins of 128 bones each, and a mesh 256 morph targets, so a head with the 52
expressions of face capture and a set of mouth shapes is well inside. A target
may name only the vertices it moves (a sparse accessor, which is how Blender
writes most of them); anything else written that way is refused with
`asset_accessor_unsupported`.

## FBX

An `.fbx` can be imported like a `.glb` (upload, "from project folder…", or
MCP `tl_content_upload` with `dataBase64` or `projectPath`). The backend
converts it with headless Blender (`THIRDLIGHT_BLENDER`, default `blender` on
`PATH`; installing it is part of [running the server](projects.md#projects-in-a-games-own-folder)) into a GLB — Y up, animations kept, textures
embedded — and that GLB goes through the same import profile. The game only
ever loads GLB:

- the converted GLB is kept in the import cache
  (`thirdlight/cache/imported/`), so Play and export need Blender only where
  that is missing (a fresh clone) and it is made again;
- the FBX is recorded as the version's original (`convertedFrom`: checksum,
  size, the Blender version, and its path in the game folder). An FBX in the
  game folder stays where it is, and textures next to it are found by Blender;
  an uploaded one is filed into the game folder;
- a character gets [levels of detail](#generated-levels-of-detail) as one from
  a GLB does; its images stay inside the converted GLB;
- a changed FBX is converted again with its settings, like any changed file.
  Where that fails (there is no Blender), Problems says so and offers
  **Re-import**, and Play and export keep using the previous conversion. A
  missing FBX is only noted;
- up to four conversions run at once (half as many as the machine has cores),
  and each is stopped after 3 minutes; an FBX in the folder may be up to
  128 MB, an upload up to the 32 MB stage limit. Without Blender an FBX import
  fails with `converter_unavailable`; a file Blender cannot convert with
  `conversion_failed` (with Blender's reason).

Animations survive the conversion and play as a GLB's do
([Animation](animation.md)).

The Draco and Basis decoders are three's own (`three@0.187.0`,
`examples/jsm/libs/{draco,basis}`, Apache-2.0). The editor and the Play
preview serve them at `/decoders/`; an export gets a `decoders/` folder (and a
license row in `meta.json`) only when one of its models needs it. Both run in
Web Workers, so the Play preview allows `worker-src blob:`; the Basis
transcoder also builds functions at run time, so a Play whose models carry a
KTX2 texture is served with `'unsafe-eval'` added to its script policy (other
Plays are not); a desktop build's page has it only when the build ships the
Basis transcoder (its scripts still come from the game's folder only).

## KTX2 textures

A texture can be a KTX2 (Basis Universal ETC1S or UASTC, with its mip
levels): it stays compressed on the GPU and is transcoded on the player's
machine (three's Basis transcoder, shipped in an export only when it is
needed), to BC7 on every graphics card that has it (PCs and Macs), else to a
format the card has. Import a `.ktx2` as it is, or let the backend encode a PNG/JPEG on
import: the project window's **texture import encoding** → *KTX2 colour (ETC1S)* for albedo and
emissive art, *KTX2 normal map (UASTC)* for normal maps (MCP:
`tl_content_upload {kind: "texture", ktx2: "color" | "normal"}`, then publish
with the returned `convertedFrom`). An uploaded image keeps only its KTX2: the
publish files the encoded `.ktx2` into the game folder as the asset's own file
(no PNG beside it, no encode setting; re-encoding means uploading the image
again). An image already in the game folder imported with an encoding stays
the asset's source (its KTX2 in the import cache, made again when missing), as
do textures imported that way before. Encoding takes seconds to minutes (a 2048²
normal map about 40 s on the engine's host) in a worker thread; one encode takes up to 12
Mpix, and a larger image (up to 32 Mpix, e.g. an authored 4096² tile) is
encoded in UASTC in stripes and put together, whatever its encoding, without
changing a texel the encoder made. The stripes are separate jobs, so the
encoder's threads share them: a 4096² normal map took about 2.5 min on one
thread and about 50 s on four. The backend leaves two cores free and runs as
many encodes at once as fit a quarter of the memory it may use, sixteen at
most (a service capped at 8 GB: seven of 1024², four of 2048²); WebP sources
and data maps (ORM, masks) stay images (a WebP is decoded with libwebp,
`@jsquash/webp`, pinned, and encoded like a PNG). The selected asset shows
`KTX2 · ETC1S · n mip levels` and, for an image in the game folder, the original it was encoded from. UI
images, portraits and input glyphs are drawn by the page and need a PNG,
JPEG or WebP. The encoder is the pinned `ktx2-encoder` package.
*KTX2 data (UASTC, linear)* is for masks, heights and packed
occlusion/roughness/metalness (MCP `ktx2: "data"`).

A picture may have any size. Compressed formats are made of blocks of 4 × 4
texels, and some browsers (WebGPU without the feature
`texture-compression-unaligned`, and WebGL 2) take a compressed texture only
where its sides are whole blocks: at its full size and, for one that streams, at
each level down to 128 px. Another picture is drawn there from plain pixels, at
four times the graphics memory: a 1920 × 1080 one is among them, as its third level
is 480 × 270. A square one with power-of-two sides stays compressed everywhere.

**Voxel materials' texture sets take KTX2 only**: one image with its whole
mip chain (down to 1 × 1), never an array, shipped as stored, of any square
power-of-two size; a set naming anything else is refused when it is bound,
and one bound before draws flat with a Problems line. A page streams them
into its voxel material pool by distance, smallest levels first, within the
quality level's `voxelMaterials` memory, not the texture budget below
([voxel materials](voxel/materials.md#voxel-materials)).

The page transcodes on background threads: all of the machine's but one while
a game loads (four at least, eight at most), a quarter of them (four at most)
while frames are drawn, so that a texture on its way does not take the time a
frame needs. A thread with nothing to transcode for ten seconds is ended, and
its memory (16 MiB at least) with it; the next texture starts one again.

## Texture streaming

A large KTX2 texture **streams its mips** in Play and the export, as Unity's
mipmap streaming and Unreal's texture streaming pool do: the page first reads
the file's metadata and its mip tail (every level up to 128 px, one small
request), draws with it at once, and reads larger levels one at a time as the
texture's size on screen asks for them, inside the project's **texture
budget** (Project settings → Quality → Rendering → *Texture budget*, `texture_budget_mb`,
1–65,536 MiB, an upper bound; absent, the machine's budget: at least 512 MiB,
Unity's default, which a mid-range laptop's shared GPU memory holds with room
to spare, and up to four times that on a machine that reports more memory). When the budget is full the
least-needed levels go first: levels nothing on screen needs now, then the
textures furthest from the camera. Textures that do not stream count against
the budget but are never dropped; the tails always stay.

Streaming is an import setting of the texture (its `.tlasset`
`importSettings.streaming`; the asset inspector's **stream mips**; MCP
`setAssetOptions {assetId, streaming: true | false | null}`): on by default
for textures over 1024 px, and for texture arrays whose layers together hold
more texels than one 1024² texture. Only a KTX2 mip chain streams: a PNG or JPEG
streams once it is imported with a KTX2 encoding (the encode makes the chain).
A texture array streams as one: a level of every layer at a time, at the size
the nearest object that samples it needs, so layers used in the same places
belong in the same array. With WebGPU the page keeps no copy in memory of the
levels the graphics card has, and
an array's new level, and any that would send more than 4 MiB at once (a
2048² picture's, compressed), goes to the graphics card over several frames and
is drawn once it is whole, so no frame is late for it. The build cuts each streamed KTX2 into parts by
mip level (in the import cache, keyed by the KTX2's digest), and Play and the
export ship the parts instead of the whole file; each part is its own
digest-addressed file, verified by the page and cached by the browser like
any other. The Scene view reads textures whole. Resident texture bytes against
the budget, and each streamed texture's resident and wanted level, are in
`tl_game_observe` and Play diagnostics (`resources.textures`). Streaming is
presentation only: it never touches the simulation.

## Textures inside models: extraction and sharing

**Extract model textures** (the model import setting, on for new models)
turns every image a GLB holds — PNG, JPEG or WebP (`EXT_texture_webp`) —
into a KTX2 texture asset in `<model>_textures/`, encoded by its use (colour,
normal map, data), and the stored model keeps none of them. When a lossless
PNG of the image's name and size lies beside the model (in its folder or
its `textures/`, Blender's export layout), the KTX2 is encoded from that PNG
instead of the lossy copy inside; a PNG of another size is not taken.
Every publish of a model takes the same step: an upload, a folder import,
the file check's re-import of a changed file, and a pack's models.
Deleting the model takes these pictures along
([below](#deleting-assets-prefabs-and-scripts)).

When a changed model comes in again, each picture that changed **takes its old
one's place**: it is the next version of the same texture asset, in the same
file and encoded as that one is set to be, so nothing that names the texture
changes and old pictures do not pile up beside the model. A model and its
pictures come in together or not at all, and one undo brings the old ones
back. The new picture gets a file and a texture of its own where the old one is
no longer only this model's: somebody painted over it since, or another model
that stays as it is draws with it. Pictures that piled up beside a model before
are listed by **File → Clean up project…**
([Cleaning up a project](projects.md#cleaning-up-a-project)).

**A piece that is gone.** An object can show one named piece of a file. When a
new version of the file leaves that piece out, or names it anew, nothing is
drawn at the objects that show it, the rest of the scene is drawn and plays,
and Problems has a line for the piece with the objects and the pieces the file
holds (`model_piece_missing`). It goes when they show another piece, or the
file has it again.

### Characters with several large texture sets

A hero character may bring three or four sets of 4096² pictures. Its GLB may
be up to 1.3 GiB with its geometry and all of its pictures still inside
([`MAX_CONVERTED_SOURCE_BYTES`](../reference/limits-project-model-1.md#limit-max-converted-source-bytes)),
each picture as large as a texture file may be. This needs **Extract model
textures** on: a model that keeps its pictures inside may hold 256 MiB of them
decoded, which is four of 4096², and is refused over that. An FBX keeps its
pictures inside; bring such a character as a GLB.

What it costs, for each 4096² map: 21 MiB of graphics memory at full size, so
sixteen maps (four sets of colour, normal, ORM and one more) take 341 MiB of
the texture budget when the character fills the screen. They stream, so
further away only smaller levels are held, and copies of one character share
them. Encoding takes a minute or more a map, once per picture; the original
stays in the game folder. For many characters at once use smaller sheets that
they share ([starting budgets](../guides/game-assets.md#starting-budgets)).

The project setting **Import → Extract model textures**
(`import_extract_textures`: 0 *New models*, the default; 1 *Every model*)
extracts older imports too: each GLB model still holding images is
extracted where its file is, once per file version, as one undoable
`publishAsset` re-import. While it is 1, Problems lists the models still
holding images and why (`models_hold_images`: no file in the game folder,
converted from FBX, the extraction's own reason). With 0 a model may keep
its images on purpose (`extractTextures: false`).

## Settings a model file brings itself

A GLB can carry its own import settings, so nothing has to be set by hand
after its import (Thirdlight Studio writes them). They are in the glTF
document's top-level `extras`:

```json
{"extras": {"thirdlight": {"import": {
  "version": 1,
  "lod": {"screenSizes": [0.5, 0.25, 0.12], "cullSize": 0.01},
  "capsule": {"radius": 0.3, "height": 1.8, "offset": [0, 0.9, 0]},
  "materials": {"leaves": {"shader": "foliage", "windDistance": 40}}
}}}}
```

- `capsule: {radius, height, offset?}` (metres, from the model's origin) is the
  collision size a player made from the model starts with: a `controller` added
  without a capsule to an object that draws the model, itself or by a direct
  child, takes a copy (at the child's place and scale). `setAssetOptions
  {assetId, capsule | null}` changes it; players that have one keep theirs.
- `lod` becomes the asset's levels-of-detail settings (below).
- `materials` names materials of the file that move in the wind, out to
  `windDistance` metres. Each is bound to the project material
  `foliage-wind-<metres>`, made when the first model asks for it and shared by
  every later one; the file's own textures stay. Change that material and all
  of those plants follow.
- A material of the file may be drawn by a **material graph** the file brings
  (`{"shader": "graph", "name": "Hair", "graph": {nodes, edges}, "parameters":
  [{"key": "colour", "type": "texture", "default": ""}], "textures": {"colour":
  "baseColorTexture"}}`). The graph becomes one project material
  (`graph-<digest>`), shared by every file that brings the same graph, and the
  model gets an [instance](material-graphs.md) of it whose texture parameters
  are the file's own images: `textures` names, for each, the texture slot of the
  file's material. The model must be imported with **extract textures** on (the
  default). When a changed file comes in again, the instance takes its new
  images, unless its textures were changed by hand.

Only a **new** asset takes them (an upload, a file in the game folder, a folder
import). From then on they are the asset's settings like any other, and a
re-import of a changed file leaves them as they are. A setting that is not
valid is left out and reported (`folderImport.settingsIgnored`,
`textureExtraction.settingsIgnored`); the file still comes in. The foliage
material is its own undo step, before the import's. A graph material, its
instance and their binding are commands after it, so the project's revision
then is past the one the import answers; one undo takes them back with it.
All of these materials go again with the last model that wears them
([Deleting](#deleting-assets-prefabs-and-scripts)).

## Packed textures and texture arrays

The project window's **pack texture…** makes one KTX2 from texture assets
already in the project (PNG, JPEG, WebP or KTX2), channel by channel: each layer's R, G, B and A come
from a channel of a texture (or a constant 0 / 128 / 255; "RGBA of…" fills a
layer from one texture), all sources one size; the encoding is colour
(ETC1S, sRGB — alpha stays linear, so a height map fits there), normal map
or data (UASTC). Several layers make a **texture array**, which graph
materials sample by layer (the Sample texture, Normal map and Triplanar
nodes' **layer** input); shader-material slots, skies, cookies, lightmaps,
UI images and effects read plain textures and refuse an array. The asset
shows `KTX2 · … · n layers` and the textures it was packed from. MCP:
`tl_content_upload {pack: {layers: [[{assetId, channel} | {value}, ×4], …],
encoding}}`, then `publishAsset` with the returned `packedFrom`. The encoder
takes at most 12 Mpix across the layers (four layers of 1024²); a single
layer up to 32 Mpix is encoded in UASTC stripes.

KTX2 sources: when every layer is the whole of a UASTC KTX2 and all
share size, mip count and the encoding's colour space (sRGB for colour,
linear for normal map and data), the layers are **joined as stored** — no
texel is decoded or encoded, and no encoder limit applies (up to 256 MiB in
the largest mip level). Otherwise (ETC1S, whose codebook is per file; a size
or mip mismatch; a channel repack such as height into albedo's alpha) a
KTX2 is transcoded to RGBA and the layers are encoded once; where the KTX2
has a lossless original, that PNG is read instead: the PNG it was encoded
from on import (still holding the recorded bytes), or a PNG of the same name
and size beside the KTX2 file **whose sha-256 the KTX2 records** — the
import's recorded digest, or a key/value entry `thirdlight.sourceSha256`
in the KTX2 (the PNG's sha-256 as 64 lowercase hex characters, a
NUL-terminated string) that an asset tool writes when it exports both. A PNG
beside the file that the KTX2 does not tie to itself is not read (it may be
left over from before the KTX2 was exported again): the KTX2 is the source
and the layer counts as re-encoded. `packedFrom.reencoded` says per layer
whether it was encoded again from a lossy KTX2, and the dialog stays open
after a pack to say so. A join also needs the layers to agree on
premultiplied alpha, `KTXorientation` and whether the loader makes the mips
(level count 0); otherwise they are encoded again. A KTX2 level whose
declared size is not its image's is refused before it is decompressed.

## Per-layer texture slots

A graph material's texture parameter that its graph samples as an array
(the height-blended layers template's `albedoHeight`, `normals` and `orm`)
can name **one single-layer texture per layer** instead of a prebuilt array:
in the material's parameters (Material editor) the texture's **slots**
button turns it into a picker per layer (`+` / `−` add and drop the last
layer, **one** goes back to a single texture). MCP: the parameter's
`default` (or an instance's `values` entry) is a list of texture asset ids,
`""` for an empty slot. Each slot names a plain texture (not an array); an
empty slot takes the first filled slot's texture. An object's override of
the parameter is one texture, not slots.

The Scene view, the material preview, Play and the export draw the slots as
one KTX2 array the backend assembles from them — the pack route's rules
(UASTC layers alike joined as stored, others encoded once), each layer the
whole RGBA of its texture, encoded by how the graph reads the parameter (a
Normal map node: normal map; a Sample texture or Triplanar node in linear
colour space: data; otherwise colour). An albedo + height slot texture holds
its height in alpha. The array is made once and kept in the project's import
cache, keyed by the layers' file digests, the digest of the lossless PNG read
in each layer's place (or none) and the encoding: later Plays and exports, a
backend restart and every material naming the same list reuse it, a PNG
that turns up beside a slot's KTX2 later makes the array again, and two hosts
with the same files make the same array. An A/B
trial is a material instance with one slot changed: only that role's array
is assembled again, and the slots it shares with its parent stay one array.
The export ships the assembled arrays (under ids `slots-…`, made from the
array file's digest) and the materials name them; the slot textures ship
only if something else uses them. 4 × 1024²: joined in about 14 ms (UASTC),
encoded in about 9 s (ETC1S); a cached array is found in a few
milliseconds (the layers' files are read and any PNG beside them hashed
first, as both are part of the key). An array past the encoder's 12 Mpix
(four 2048² layers) is encoded a layer at a time and joined (a layer past
12 Mpix itself, such as 4096², in UASTC stripes), a colour one
in UASTC instead of ETC1S (larger: four 2048² albedos make 15 MiB in
18 s on three encoder threads, where three in one ETC1S array make 1.3 MiB
in 11 s). An array that cannot be
made (layers of two sizes) is named in **Problems**, and the view keeps
its stand-in.

## Levels of detail

A model's levels are its `<piece>_LOD0..n` nodes. Where each coarser level
takes over is a **screen size**: the share of the screen height the model's
LOD0 bounding sphere covers, measured for a 50° view (so a camera's lens
does not move it) and scaled with the object's (or copy's) size.

- **Per model** (asset inspector → **LOD switch %**, **cull below %**; MCP
  `setAssetOptions {assetId, lod: {screenSizes?: [...], cullSize?} | null}`,
  stored in the asset record and shown in its `.tlasset` sidecar's import
  settings): `screenSizes` lists where LOD1, LOD2, … take over, largest
  first, each in (0, 1] (absent: where the level's `lodError` says, else 0.08,
  0.03, 0.012, 0.005); `cullSize` is the size below which the model is not drawn
  (absent: never). A model without levels and a cull size is culled as one;
  a model with levels culls its other parts (meshes outside its `_LOD`
  groups) where its first group is culled, as an instance set's copies are.
- **Per level, in the file**: a level's node may say how far its surface lies
  from LOD0's, as a share of the diameter of LOD0's bounding sphere:
  `lodError` in its glTF `extras` (a custom property of the object in
  Blender). It then takes over where that is three quarters of a pixel on a
  screen 1,080 pixels high: 0.005, a centimetre on a model of two metres, at
  14 % of the screen height. Generated levels all say it.
- **Per placement**: the same `lod: {screenSizes?, cullSize?}` on a `model`
  component (Inspector → Model → Levels of detail), on a scatter rule and on a
  dressing species replaces the model's for that object, those copies or
  those plants only (absent: the model's). A piece that shares a file with
  larger pieces (a shrub, a stump or deadwood beside a tree) then switches
  at its own sizes.
- **Project** (Project Settings → Quality → Rendering): **LOD bias** (`lod_bias`,
  0.25–4, default 1) divides every switch point and cull size — 2 keeps every
  level twice as far, 0.5 halves the distances (cheaper); **LOD hysteresis**
  (`lod_hysteresis`, 0–0.5, default 0.1) — a shown level switches back to the
  finer one only that share of its switch distance closer, so a model
  standing at a switch point does not flicker. Both apply in the Scene view,
  Play and the export.
- **How a placed model changes level**: it dissolves. The new level is drawn at
  once and the old one over it, dithered away over a quarter of a second; a
  model that comes nearer than its cull size is dithered in, one that goes past
  it out. A level still swaps between two frames for a model that bones move,
  for a part that is see-through or has several materials, after a cut or a jump of
  the camera (over 10 m in a frame), past 64 parts dissolving at once, and the
  first time a material is dissolved (the program for it is then built in the
  background). The page flag `?modelFade=off` turns the dissolve off, to compare
  pictures and frame times. Copies of an [instance set](instance-sets.md) have a
  fade of their own.

## Generated levels of detail

**Generate LODs** (a model import setting: `publishAsset {…, generateLods}`
or `importAssets {folder, generateLods}`) gives a model without authored
`<piece>_LOD<n>` levels coarser ones, whether its file is a GLB or an
[FBX](#fbx). A new model that bones move gets them unless its import says
`generateLods: false`, since characters are what a scene holds by the dozen;
any other model gets them when the import says `true`; an import again keeps
what the model has until it says otherwise.

- **How many**: 50 %, 25 % and 12.5 % of the triangles, and for a dense mesh
  half as many again and again, down to about 500 (meshoptimizer's
  simplifier; a level of half the triangles may move the surface by at most
  1 % of the mesh's size, one of a quarter by 2 % and so on, and the levels
  stop early where the shape would suffer).
- **When they take over**: as soon as the difference is too small to see. Each
  says how far it is from the full mesh (`lodError`,
  [Levels of detail](#levels-of-detail)); the model's own **LOD switch %** goes
  before that. The starter's character with generated levels would be drawn
  with 2,398 of its 4,796 triangles from 7.5 m, 1,198 from 20 m and 598 from
  43 m. A level the next one could always stand in for is not made.
- **Bodies that bend** are simplified in bent poses, so an arm or a tail keeps
  the rows of vertices it folds along, and their levels say how far off they
  are bent. A level keeps the vertices, their weights and the skin; only the
  triangles change.
- **Faces** are simplified for what each of their morph targets makes of them
  too, so a mouth that is shut at rest keeps the rows it opens along, and every
  level has all the targets. A made-up head of 19,580 triangles with 53 of them
  was never more than 0.4 mm off at a quarter of its triangles, whichever was
  at work.
- **In the file**: each mesh node becomes `<name>_LOD0` with `<name>_LOD1…`
  beside it, sharing its vertex data, so nothing is simplified at load. The
  triangles, LOD0's too, are put in an order that has the graphics card work
  out fewer vertices. The stored model is converted (`convertedFrom.lods`
  lists the shares; the file in the game folder is unchanged); an import again
  and a rebuilt import cache make the levels again.
- **What gets none**: a model with authored levels; nodes that are animated
  themselves, have children or hold compressed geometry. The result's
  `textureExtraction.lods` says what was made (triangles per level, the largest
  error) and what was skipped.

## Character parts (Part for)

A model asset can be marked a **part** of another model, its rig: a skinned
mesh made on that rig's skeleton (a chest, boots, a weapon) that a character
wears in a slot of its `parts` component
([Character parts](animation.md#character-parts)). Choose the part's asset in
the project window and set **part for rig of** to the rig (MCP
`setAssetOptions {assetId, partFor: rigAssetId | null}`; stored in the asset
record and the `.tlasset` sidecar, as **clips for rig of** is). It is refused
naming the asset itself, a rig that is itself a part or an animation file, on
an animation file, and when the part is skinned to bones the rig lacks
(`part_bones_missing`, the bones named beside the field). A part worn in a
slot cannot be unmarked; a part with no skinned mesh is named
`part_not_skinned` when worn. The slot picker lists a rig's parts (MCP:
`tl_content_query` index with `partFor`).

Import records each skin's joint names (in skin order, then joint order) with
the model's version, so the check needs no file read; a file imported before
that is refused until imported again. A GLB with bones and no mesh (a
skeleton-only rig several bodies can share) imports as a model: its bones are
its skin's, or with no skin its nodes in file order, bound at their rest pose.
A part gets [generated levels](#generated-levels-of-detail) like any model
with bones. A folder of new parts comes in as parts from the start:
`importAssets {folder, partFor: rigAssetId}` makes every new model of the
folder a part of that rig. A model whose bones the rig
lacks is rejected alone (`part_bones_missing` in the result's
`folderImport.rejected`) and not imported; a file already imported keeps its
record's **part for**, and one whose record names another rig is rejected and
left as it is (`part_for_differs`). A part's bind is checked against the rig's when Play or an export is
built (`part_bind_mismatch` in Problems and the export's warnings).

## Distance-field bricks (lighting shape)

Every imported model also gets **distance-field bricks**: a sparse signed
distance field of its render geometry (level 0, without `_COL` and `_OCC`
nodes), one set per top-level piece, made right after the import and kept
in the import cache under the file's digest (a build makes them if the cache
lacks them). The lighting tracer traces imported models by them.
Samples lie at least 32 and at most 128 to the model's longest side, else
10 cm apart, in bricks of 8 × 8 × 8 cells that store a byte per sample, and
only bricks the surface passes through hold samples (the starter character,
4,796 triangles: 19 KB, made in about 0.14 s). Play and the export ship them
only for models a scene places **static** (the object's static flag), as a buffer the model's catalog row
names (`bricks`); a model placed movable ships none.

The same import spreads **surfels** over each piece, at the field's sample
spacing: one per occupied cell and facing (both sides of a thin wall keep
their own), in nested levels so a coarser cache page takes a prefix of them,
each with its point's UV1 when the model has a second UV set. They say where
the surface cache keeps a static model's light: in its UV1 page when it has
UV1, else on the surfels themselves, so no model needs an unwrap. They ride
in the bricks file (the starter character: 1,116 surfels, the file 28 KB,
both made in about 0.17 s).

Standard-shader project materials share one prepared texture per (texture,
colour space, wrap, UV channel, tiling and offset) across every model file
that uses them, freed with the last: one material on 14 model files holds
one copy of its texture on the GPU (the streamed texture's `copies` in
`resources.textures`).

## Occluder stand-ins (`_OCC`)

A model's `<piece>_OCC` node is an **occluder stand-in**: a simple mesh that
occlusion culling counts as solid where the model's own surfaces write no
solid depth (a cut-out hedge, glass) or are too detailed to be worth it.
With culling on it is drawn into the view's depth only, after the opaque
surfaces: never in colour, never into a shadow map, a probe or a bake, and
never picked. Keep it inside the model's own surfaces: what it covers counts
as hidden, so what is seen through the hedge's gaps or the glass where it
stands disappears. A stand-in with a vertex outside its piece's LOD0 bounds
(more than 1 mm), or one that covers a place the piece's LOD0 triangles do
not (an opening, a notch, the gap between posts) or stands in front of them,
seen along the axes, is ignored and named in **Problems**
(`model_occluder_ignored`), since it could hide what is seen beside or
through the model. It is left out of the model's bounds, its colliders made from
geometry, its vertex paint and its generated levels.

- **Per model** (MCP `setAssetOptions {assetId, occluder: auto | occ | none}`,
  stored in the asset record and its `.tlasset` sidecar): `auto` (the
  default) counts a piece's `_OCC` nodes where it has any, else its opaque
  surfaces; `occ` only its `_OCC` nodes; `none` nothing (its `_OCC` nodes
  are not drawn at all).
- **Per object**: a box's or model's `occluder: false` keeps it from hiding
  anything (its stand-ins too). Transparent, alpha-tested and double-sided
  materials never count.

The setting, the paths and when culling pays: [Occlusion culling](occlusion.md).

## Job exports from asset tools

An asset tool (an art pipeline, a generator, a hand-made delivery) can hand
over a model as a **job export**: a folder, or a zip of one, holding a GLB and
a `manifest.json` at its root (a zip may wrap it in one top folder). The
engine reads only this shape, never the tool:

```json
{
  "name": "Crate",
  "files": [
    { "path": "crate.glb",   "role": "model",   "digest": "<sha256 hex>" },
    { "path": "preview.png", "role": "preview", "digest": "sha256:<hex>" }
  ],
  "triangles": 1180,
  "lods": [1180, 560, 210]
}
```

- `name` is the asset's suggested name; `files` lists 1–64 files by path
  inside the export, a role (a lowercase word) and the SHA-256 of their bytes.
  Exactly one file has the role `model` and is a `.glb`: it becomes the
  asset. Every listed file must be there with its digest (an incomplete or
  changed export is refused, `content_invalid`); other roles are checked and
  listed, not imported. `triangles` (the model's triangle count) and `lods`
  (triangles per level, LOD0 first) are optional claims: the response puts the
  inspected count next to them and warns when they differ. Other keys are
  ignored and listed back (`ignoredKeys`).
- Route: `POST /api/v1/projects/<id>/content/job-exports/inspect` with
  `{path}` (a folder or `.zip` relative to the game folder) or `{stageId}` (a
  zip uploaded to a stage), `displayName?`. The model goes through the
  ordinary import: from a folder it is referenced in place (the response has
  `sourcePath`), from a zip it is stored like an upload. Nothing is recorded
  until `publishAsset` (the same command as any import), with `sourcePath`
  when given.
- MCP: `tl_content_upload {jobExport: {path: "exports/crate"}}` (or a `.zip`
  path), or `{jobExport: {}, dataBase64: <zip>}`; then `tl_command
  publishAsset`. There is no editor button for it: the project window's
  "from project folder…" still imports the GLB itself.
- Limits: a manifest up to 64 KiB, files up to 128 MB in a folder, an
  uploaded zip up to the 32 MB stage limit; zips are read with stored or
  deflated entries (no zip64, no encryption).

## Deleting assets, prefabs and scripts

Project window → choose an asset or a prefab → **delete** in its Inspector
(MCP: `deleteAsset {assetId}`, `deletePrefab {prefabId}`, the
same commands). A delete is refused while anything uses the record: an
object in any scene (a model, an instance set, an audio source, a pickup
sound, a script property of type asset, a placed prefab copy, a block look),
a prefab, another asset (clips for a rig), a material's texture, a sprite
sheet's image, a UI document, dialogue, a timeline, the shell, or a script
whose source names the id as a string literal (`ctx.spawn("crate")`). The
refusal is `reference_in_use` and lists the uses (scene, path); the editor
shows it under the button. Remove those first (a placed copy is deleted like
any object).
An asset's file and its `.tlasset` leave the game folder with it. Their bytes
are kept aside while the project stays open, so one undo brings it back as it
was.

**A model takes along what its import made for it**, by this delete and by the
one of many below, in the same undo: the pictures the import wrote out of its
file (those of earlier versions of the file too) and their
`<model>_textures/` folder once that is empty; its own instances of the graph
materials the file brought; and the graph or foliage material it shared, with
the last model that wore it. The editor says what went along. What stays:

- whatever something else still uses (a material that another object wears
  stays with its pictures);
- what somebody put there or changed: a picture beside the model or in its
  `textures/`, any other file in the picture folder, a material made or changed
  by hand;
- what may be in use without a reference that says so: a picture or material
  with an address or a label, and a picture a packed texture was made of.

Over MCP such a delete answers as `deleteResources` (its change lists all that
was removed); a model without anything of the kind answers as any other asset
(`removeAsset`).

**Many at once.** `deleteResources {items?: [{kind, id}], folders?:
["assets/old"]}` deletes any number of assets and resources, and folders with
everything the project holds in them: one command, one revision, one undo.
In the project window it is Delete with several items or a folder chosen.

- What something outside the selection still uses stays, and the answer says
  what uses it (`kept`: kind, id and why). Items used only by others of the
  selection go with them, so a level's prefab, its materials and their
  textures go together. What a chosen model takes along (above) is not named
  in `kept` when it stays, for nobody asked for it.
- A scene is not deleted this way (delete it on its own, once it is empty).
- A folder goes when nothing is left in it. A file the project does not track
  (notes, a `.blend`) is never deleted, so its folder stays with it.
- The command is refused (`reference_in_use`) only when nothing of the
  selection can go.
- One undo brings every record, file and folder back as it was, while the
  project stays open.

A script is deleted the same way as an asset: project window → choose the script →
**delete** in its Inspector (or Delete in its context menu; MCP:
`deleteBehavior {behaviorId}`). It is refused while an object in any scene
or a prefab carries it; the script's resource
file leaves the game folder, and one undo brings it back.

**Script trust.** File → Project Settings… → **Script trust** lists every
acknowledged script source (the digest of a script's source or of a script
library version), the revision it was acknowledged at and the published
scripts that use it. **revoke** withdraws one (MCP: `revokeBehaviorTrust
{sourceDigest}`); the next publication of that exact source asks again. It
is refused (`reference_in_use`, naming the scripts) while a published script
was built from that source or against that library version: delete the
script or publish another version first. One undo restores the entry. MCP
reads the list with `tl_content_query target="behaviors" includeTrust:
true`.
