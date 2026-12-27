# Projects

Where projects live, what a project folder holds, where new files go,
files changed outside the editor, how older projects are upgraded, what a
project can hold, and projects kept in a game's own folder. The idea:
[Projects and scenes](../concepts/projects-and-scenes.md); assets:
[Assets](assets.md).

## Projects

Open `http://127.0.0.1:8501/` for the picker: it lists every project under
`~/thirdlight/projects/` and every registered folder project (see [Projects in a game's own folder](#projects-in-a-games-own-folder)), and creates new ones, empty or from a template.
Templates are directories under the engine's `templates/` laid out as a
game folder: `thirdlight/` holds the project's files (`project.json`,
`content.json`, `scenes/`) in the current storage and schema versions, and
`assets/` the files they name (models, their `.tlasset` sidecars, resource
files); a new project gets copies of both with its own id and name, and opens
with no upgrade to run. To change a template, make a project from it, edit
that, and copy its files back. A template may also hold `template.json`
(`name`, `description`, `picture` — a small image the picker shows on the
template's card —, `packs` — engine packs a new project gets, such as
`basic-kit` — and `requiredModules`) and `setup/pack.json`: a pack of asset
files (models, textures, sounds), scripts and commands run once the project
exists (materials, sprite sheets, a voxel world and the buildings on it, the
scene's look). A command's `ref` names the object it makes or the copy of a
prefab it places: `"$ref:<name>"` in a later command stands for its id (so
does the `ref` of each object a `createEntities` makes; objects made
together take a fraction of the time that a command for each takes), and
`"$ref:scene"` stands for the project's start scene. Its scripts are TypeScript files under
`setup/scripts/<script id>/`, listed in the pack as
`scripts: [{behaviorId, displayName, files, ownedTransforms?}]`, and are
published before the commands, so those can put them on objects; the
[libraries](scripting.md#script-libraries-and-json-data) they share are
beside them, under `setup/libraries/<library id>/`, listed as
`libraries: [{libraryId, name, files}]`. Both come with the engine, so nobody
is asked to trust them. What a project has one list of, its tags and its input
actions, a pack names under `needs: {tags, actions}`: those the project lacks
are added to its own, and one of the same name stays as the project has it. A
project made from a template starts with nothing to undo.
Seven ship. Six have no game rules; the seventh, the shooter starter, is a
small game to take apart, whose rules are scripts of the project made from it:

- `templates/starter` ("2D starter"): a side-on level — a ground, three
  boxes, a character with the controller (the arcade movement profile), a
  spawn point, a camera, two lights and a pillar model (it plays as a
  scene). Its scene's default plane is Z at 0, so its bodies stay on the
  plane on the one 3D backend; its setup sets the plane and the profile.
  Its pillar and setup are written by `templates/starter/tools/build-template.mts`.
  Its character is a game-ready skinned model made in Blender (`assets/Character.glb`,
  949 KB: three levels of detail of 4,796 / 2,398 / 958 triangles, a
  capsule `_COL`, a 22-bone skin, 1024² albedo and ORM and a 512² normal
  map in KTX2, clips Idle, Run, Airborne, Walk, Jump and Land in place);
  the controller's capsule collides, not the model.
- `templates/starter-3d` ("3D starter"): 3D physics, the same character with
  a follow / orbit camera on a spawn point, a sun and a gradient sky, and a
  flat 64 m square of voxel ground (the world `ground`, object "Ground")
  whose grass material grows the Basic Kit's Meadow (the kit added from
  `packs/basic-kit` when the project is made), with a gravel material to
  paint paths with ([Voxel worlds](voxel/index.md)). Its setup is written
  by `templates/starter-3d/tools/build-template.mts`.
- `templates/starter-sprites` ("Sprite starter"): pixel-art figures in a lit
  3D world ([Sprites](sprites.md)). A walker with the character controller,
  whose sprite is played by an animator (standing, walking, in the air) and
  faces the way it moves; two people who stand about; trees, bushes, a door
  and windows, a sprite each. The square under them is a voxel world with
  pixel-art textures: a wall with a gateway, a terrace with steps, a house
  (`voxelStructure`). The camera follows at a steady angle and sees through
  what hides the walker; the focus stays on the walker (at high), and sharp
  pixels are on. How it is put together:
  [A scene in this look](sprites.md#a-scene-in-this-look). Its pictures and
  its setup are written by `templates/starter-sprites/tools/build-template.mts`.
- `templates/starter-motion` ("Motion starter"): a walled, tiled yard with a
  climbing course, a ladder of ledges, a square with people to walk into and
  shove, and posts, steps and crates. The starters' character and the people
  move by [motion matching](../guides/motion-matching.md) on 102 clips:
  recorded walks, runs, sidesteps, jumps and pushes, and climbing moves made
  by hand. **M** takes everybody to an ordinary animator with a state for each
  move, and back (a script of the template's). The recordings are from three
  sets under CC BY licences (its `provenance.json`): a game that keeps them
  keeps the credit the HUD shows, or gives it in its own credits. They were
  carried over to the character's skeleton by
  `templates/starter-motion/tools/build-motion.mts`; the climbing moves are the
  climbing starter's, the clips of the other way are made by `build-usual.mts`
  and the setup by `build-template.mts` beside it.
- `templates/starter-climb` ("Climbing starter"): a yard to
  [climb through](../guides/climbing.md): fences to jump over, a terrace, a
  gap to an edge, a tower with a sill round it, a climbing wall, ledges to
  leap between, a lift, and a crate to push to a wall. Its blocks are
  [marked](climbing.md) and their colours say as what. The starters'
  character moves by [motion matching](../guides/motion-matching.md) on 77
  clips: the motion starter's walks, runs and jumps, to be credited as there,
  and 30 moves with the hands. A script of the template's writes on the screen
  what it does. The moves are made by
  `templates/starter-climb/tools/build-clips.mts`, the setup by
  `build-template.mts` beside it.
- `templates/starter-street` ("Street starter"): a street and a square full
  of people who [live there](../guides/townspeople.md) and can be
  [run into](../guides/street.md): they work, shop, talk, sit, light the lamps
  and go home at night, and run from a bang; with children, guards, cows, dogs
  and hens, each with a
  [character body](physics.md#people-and-animals-you-bump-into) set to what
  they do; walls of crates, market stalls, and barrels to let go down a ramp.
  The people, their movements, doors, benches and lamps are copies from the
  pack **Townspeople** (`packs/townspeople`, made by its `tools/`), which any
  project can have (**create ▾** in the project window). The player, and
  whoever is on their way or run into, moves by
  [motion matching](../guides/motion-matching.md) on the motion starter's
  recorded walks, runs and pushes, to be credited as there. A script of the
  template's shoves, throws a firecracker and lets the barrels go. The
  animals, houses, pictures and sounds are made by
  `templates/starter-street/tools/build-template.mts` with the setup.
- `templates/starter-coop` ("Co-op starter"): a short course for one to four
  friends, at [one machine](../guides/co-op.md) or
  [online](../guides/online-coop.md). **Start** on a free gamepad joins and
  **Select** leaves; one picture shows everybody and splits when they part. A
  gate and two bridges stay open while somebody stands on a plate of their
  color, two stones go to and fro, a lift waits for all, and each one's coins
  are counted in their own corner of the screen. Plates, gate, bridges and
  stones are triggers and movers without a script. Four small scripts of the
  template's do the rest: who is on the lift and when everybody is at the
  goal; the glow of a plate, which stays down for somebody who plays alone;
  the signs, each read by whoever is near; and what a character does besides
  walking (its color, back to where it stood after a fall, leaving). All of it
  is written by `templates/starter-coop/tools/build-template.mts`.
- `templates/starter-shooter` ("Shooter starter"): a training course played in
  the first person ([how it is made](../guides/first-person-shooter.md)): a
  range of steel targets, a low opening and a crawl way, a doorway to lean
  round, a boarded door to strike through and a yard with cover, guns that
  fire back, a time and a count of hits at the end. In the player's hands are
  a rifle, a pistol and a knife, [held in the view](scenes-and-cameras.md#an-object-held-in-the-view);
  its body, seen by its shadow, does with them what the player does.
  Eleven scripts and the library they share are its rules; targets and guns
  are prefabs. The guards at its end are copies from the pack **Guards**
  (`packs/guards`, made by its `tools/`), which [any
  project](../guides/guards.md) can have. Its models, pictures and sounds are
  made by scripts too (`templates/starter-shooter/tools/build-assets.mts`), its
  setup by `build-template.mts` beside it.

The engine itself knows no rules of any game: a game's rules are its own
scripts, and games live in their own repositories.

A project directory holds:

- `project.json`: id, name, engine version (schemaVersion 8; a 6 or 7 is
  upgraded on open, an older one is refused, see [Migration notes](migration.md)),
  and `upgrades`: the one-time data upgrades the project has had (`trim-data`:
  old trim paint and COLOR_0 moved, see [Vertex paint](vertex-paint.md); also
  recorded by the edit that adds a project's first trim material; `planes`:
  the move onto the one physics backend, see [Migration
  notes](migration.md#a-side-view-project-moves-onto-planes)), so none runs
  twice;
- `content.json`: the project-wide settings: settings, tags, the scene list
  and the start scenes, the environment (its presets' order), input, the game
  shell, event sounds, modes, the save schema, speakers and dialogue
  settings, the revision and the retry records (a resent command's answer,
  up to 64 KiB each; a larger one, of a command on thousands of files, is
  kept while the project is open only, and so is one the next open could not
  read back; a record whose recorded objects today's scene rules refuse, written before
  the model changed, is dropped on open with a Problems row
  `retry_record_dropped` and never stops the project opening);
- `scenes/<sceneId>.json`: one file per scene, unless it was created in a
  folder of the game folder or moved there (below);
- `sources/sha256/<digest>`: script sources, instance-set buffers and painted
  vertices (and asset versions an older project stored there). A change writes
  a new file; the old one is there for undo until it is
  [cleaned up](#cleaning-up-a-project).

In the game folder (a project in the data root is its own), each asset is a
file with its `.tlasset` sidecar, which holds the asset's record (id, kind,
import settings, labels); each prefab, script (behavior), material, animator,
graph, effect, script library, UI document and theme, dialogue, timeline,
environment preset and [sprite sheet](sprites.md) is its own `<name>.<kind>.json` file, in `assets/<kind>/`
unless moved (the open finds them anywhere in the game folder by their name
and id). A scene may live in the game folder too, as `<name>.scene.json`
(the same format as `scenes/<id>.json`), found by the scene id it holds.

**Where new things go.** The folder chosen in the project
window (the dock's Project tab) (the upload folder's rules: inside the game folder, no hidden folder,
not the project's own files) is where uploads land and a new scene, prefab,
material or other resource is created (`<folder>/<id>.scene.json`,
`<folder>/<id>.<kind>.json`). With "All assets" chosen: scenes go to
`scenes/`, resources to `assets/<kind>/`, uploads to `assets/`. MCP and scripts send `folder`
with the create command (`createScene {name, folder}`,
`setMaterial {material, folder}`, …). A record a command only changes stays
where its file is; undo and redo put a file back where it was.

**Moving files in the editor.** The project window moves assets (with
their `.tlasset` sidecars), resources, scenes and whole folders by drag and
drop or cut and paste, renames and makes folders; each is one command and
one undo (`moveResources`, `renameFolder`, `createFolder`, also over MCP).
Ids never change, so no reference and nothing a build ships changes.

**Files changed outside the editor while it is open** are picked up by the
same file check as assets (on connect, window focus, "check files", MCP
`tl_content_query {target: "integrity", check: true}`): a resource or scene
file moved or renamed is followed (paths are not stored, so no revision); a
file added or copied comes in as one undoable `importResources` command (a
copy of a file whose id the project has gets a new id from its file name; a
copied scene's objects get new ids); a changed resource file is reloaded and
a removed one leaves the project. A scene file changed or removed outside the
editor, a resource file that no longer reads or validates, or one removed
while something uses it pauses the project on that file (accept the disk or
keep the editor's version, as for any external change). A new file that
cannot be read is a Problems row and stays out. At the open, a resource file
that does not read is left out with a Problems row; of two files with one
id, the one named after it is the resource and the other is taken in as a
copy by the first check.

**A lost `.tlasset`** (deleted while the project was closed, dropped by a
merge) is put back when the project opens: from the record cache
(`cache/records/<id>.tlasset`, a copy of every sidecar this machine wrote,
git-ignored) with its id, settings and labels, else, while a scene or
resource still uses the id, by importing the file named for the id again
with default settings. Problems says which (`asset_sidecar_restored`,
`asset_sidecar_rebuilt`). A material texture that neither can put back
does not stop the open: the material draws without it (its file still
names the id) and Problems names the material, the slot and the id
(`material_texture_missing`). Any other id that neither can put back still
stops the open, which names it: put the sidecar back or import the file with
that id.

**Two ids on one file**: when an asset's file is missing and another
asset's file holds exactly the bytes it recorded (a file written over
another asset's, its own removed), Problems says so after the file check
(`asset_ids_share_file`, and the missing file's `sameBytesAs`); point what
uses the missing id at the other one. Both ids stay while the project is
open.

`content.json` and the scene files are indented JSON with every list of
objects written one item per line (one entity, material or retry record per
line), so a diff shows one line per changed item and an edit writes about a
third of the fully indented size. Any JSON reader reads them.

An edit writes only the files it changed. An edit that touches several files
(a new scene: the index plus its file) goes through a small redo journal
(`.thirdlight/journal.json`), so a crash in the middle is completed at the
next open. `.thirdlight/` is process state (ownership, recovery, staging,
derived caches, the journal); it is not part of a backup.

**A damaged file** (cut short by a full disk or a crash of the machine, a
merge left half done) keeps only its own project from opening: the server
starts, and every other project opens. The project list and every command on
that project name the file and the line (`scenes/scene-main.json: not strict
JSON at line 36: unterminated string`), and nothing in the project is
changed. Put back a good copy, from git or from a
[backup](../../deployment.md#backup-and-restore), or correct the file, then
reload the page; the server needs no restart. JSON nested more than 512
levels deep is refused in the same way: no document of a project comes near
it. A voxel world's files are [damaged on their
own](voxel/creating.md#a-damaged-world-file): the project opens round them.

**A project a newer version saved** does not open in an older one if it holds
something the older one does not know. The project list says **needs a newer
version** and what that is (`"climbable"`, `project format 9`); nothing in the
project is changed, and nothing in its files is to be repaired. Open it with
the newer version, or go on with a copy from a backup made before the update:
[Going back to a release](../../deployment.md#going-back-to-a-release).

**Older projects upgrade automatically** the first time the backend opens
them. A v3 project (one `scenes/main.json` envelope) becomes one scene,
"Main" (`scenes/scene-main.json`); the old envelope is kept as
`.thirdlight/migrated-v3/main.json`. The level bounds and a kill height
are dropped: falls are game rules, a project script's (for example a
trigger below the level whose `enter` event a script answers with
`ctx.lifecycle.respawn`). Take a backup first if you want the old files
outside `.thirdlight/`.

**A project older than schemaVersion 6** (from before the asset database,
the engine/game separation or the per-scene looks) does not open with this
engine: open it once with the last engine that upgrades it (see [Migration
notes](migration.md#opening-a-project-with-this-engine-schemaversion-8)),
which writes it back as 7, then open it here.

### Backups

The server backs every project up once an hour while it changes, without
stopping anything. The project list shows when that was last, and **backups**
beside a project opens the list of them:

- **Make a copy** puts the project as it was at that time beside the project,
  under its own name ("My game (backup of Dec 25, 2026, 2:00 PM)") and id. The
  project itself is not touched. This is also the way on from a project with a
  damaged file, or one a newer version saved. A copy starts without the
  server's caches: its first opening takes a little longer.
- **Back up now** makes one that stays until you delete it.
- A project that is not in the data folder any more stands under **Only in
  backups**, and **Bring back** puts it where it was.

When a backup could not be made (the disk is nearly full), the project list
and the project's Problems say why. Where the backups are, how long each one
stays and how to keep them on another disk:
[Deployment](../../deployment.md#backup-and-restore). An agent uses the same
calls with the owner's token: `GET` and `POST
/api/v1/admin/projects/<id>/backups`, and `POST
/api/v1/admin/projects/<id>/backups/restore` with `{"backup": "<id>",
"name": "<name>"}`.

### Cleaning up a project

A change that writes a new file leaves the old one where it is, because undo
may put it back: a stroke of the vertex brush, moved scatter, a new course of
a road, a published script, what was converted of a picture or a model that
has changed since. Once undo cannot need such a file any more, nothing does.
**File → Clean up project…** counts them, says how much room they take, and
deletes them when you say so:

- **Copies from earlier edits** and **converted copies** are deleted for good.
- **Pictures that earlier updates of a model left in the project** are listed
  by file, and stay when you clear their box. They are assets, so they are
  deleted as [any other](assets.md#deleting-assets-prefabs-and-scripts): one
  undo brings them back, so their room is free only when the server opens the
  project a day or more later.

The editor asks by itself when a project keeps a megabyte or more, until
somebody agreed once. From then on the server deletes the copies by itself
each time it opens the project; the pictures it leaves to you.

These stay:

- what the project, a step undo or redo can still take, or any of the
  project's files on the disk names;
- what was written or asked for within the last day;
- the last copy of a file that is gone from the game folder.

Nothing is deleted while a file changed outside the editor waits for your
answer. In a git repository the deleted copies are deleted files to commit,
and its history keeps them: to go back to an older scene by hand, check
`sources/` out of the same commit. A backup keeps the copies it was made with,
and a project made from one asks again.

An agent uses the same calls with the owner's token: `GET
/api/v1/admin/projects/<id>/leftovers` counts, and `POST` to the same address
agrees and deletes the copies. The pictures it lists go with an ordinary
`deleteResources`.

### What a project can hold

A project holds as many assets and resources as a full game needs (the
scale bench's project has 18,000 asset files — 10,000 voice lines, 5,000
textures, 2,000 models — and 5,000 prefabs, 2,000 materials, 300 scenes and
2,000 voiced dialogue lines), and the game loads and frees them as it plays.

- **Assets are files with sidecars** in the game folder, **resources and
  scenes are files** in folders you choose, and the **project window**
  browses, searches (`t:` / `l:`), labels and moves them (see [Assets](assets.md)).
- **Import a folder** of any size in one command with labels on every file
  (**import folder…**, `importAssets`).
- **Labels and addresses** make assets and resources loadable by name:
  scripts load them with `ctx.assets.load(key)` and let them go with
  `ctx.assets.release(handle)` (see [Loading assets by name](scripting.md#loading-assets-by-name-from-scripts)).
- **Audio is one kind** with a load type and preload per file (see [Audio](audio.md)); nothing audio is read at start, and a conversation reads
  its voices a few lines ahead.
- **The game frees what it no longer uses**: each loaded file, model,
  texture, sound and font is held by the scenes, objects, sounds and handles
  that use it and freed when the last one goes (`resources` in
  `tl_game_observe` and Play diagnostics shows what is resident per kind).
- **Large textures stream** their mips inside the texture budget (see
  [Texture streaming](assets.md#texture-streaming)).
- **Play and the export read what they need**: the runtime manifest is about
  2 KB at any size and points to a catalog read in parts (a scene load reads
  its scene and its dependency list); Play serves files from disk, the export
  copies them one at a time.
- One file's size and the runtime's memory are bounded; the number of
  assets and resources is not (see [Engine limits](tuning.md#engine-limits-constants)).

### The engine and the game kept apart

Thirdlight holds generic capabilities only; a game's rules are its own
project scripts (in its own repository when it has one).

- **Start from the 2D starter template**: ground, boxes, a character with the
  controller, a spawn, a camera and lights, no game rules.
- **Build a game from primitives and scripts**: collectibles adding to named
  counters, health on any object with `damaged`/`died` events, patrols,
  hitboxes with contact events and damage, triggers with enter/exit events
  and scene transitions, movers, switches, a camera track, look overrides,
  event sounds, and `ctx.lifecycle` (respawn) with `ctx.scenes` (load,
  unload, reload). What a collected item, a hit or 0 health *means* is
  decided by the project's scripts (see [Gameplay](gameplay.md)). A tested
  example: `tests/integration/m24-primitives` plays a small game made of them
  (a collectible counted in a HUD, a hitbox, a door to a second scene, a
  title screen) through the game host.
- **Menus and HUD** are the game shell's UI documents (title, pause,
  settings, controls, save and load screens, HUDs, the scene list).
- **Saves**: project save slots, save format version 2 (a save can carry
  the loaded scenes, the spawn and where the character stands; see
  [Saves](saves.md)).
- **Input**: named actions only (input frame version 2); the character
  controller reads the actions it names (`moveAction`, `jumpAction`,
  `runAction`; defaults `move`, `jump`, `run`).
- **Local co-op**: up to four players at one machine, each on their own device, joining with a press (see
  [Several players](players.md)); any number of player controllers share the view.
- **Online co-op**: a dedicated server or a player's own, joined from other machines (see
  [Playing together online](playing-online.md)).
- **Removed game data**: a game block, a level flow, enemies, game zones,
  the session camera follow and pickups are refused where a document still
  holds them: the project does not open; the open error names each problem
  and the picker shows the first (… "removed from the engine: build it as
  project scripts"). Rebuild those parts as project scripts on the
  primitives, then open it again.
- The build fails when a package's source uses genre words (coin, enemy,
  checkpoint, score, platformer, …; `tools/check-boundaries.mjs`, with a
  short reviewed allowlist for the refusal text).

## Projects in a game's own folder

A project can live in the game's own folder (its git repository) instead of
the data root. One backend serves all projects; `~/thirdlight/registry.json`
maps each such project id to its folder. The folder holds:

- `thirdlight.json` — the marker: project id, name, the subfolder name and
  the engine pin (version, git commit, lockfile digest);
- `thirdlight/` — the project files (the same layout as above) and a
  `.gitignore` keeping `.thirdlight/` process state out of git. Commit the
  marker and `thirdlight/`.

In the picker, "Folder on the server" under New project creates one (the
folder may not exist yet; it may not overlap the data root or another
project); "Open project folder" registers an existing folder holding a
`thirdlight.json`; "remove" on a folder project forgets it and never touches
its files. A registered folder that goes missing is listed as "folder
unavailable" until it is back. From the shell, with the backend running:

```sh
node tools/project.mjs create ~/projects/my-game --id my-game --name "My game" [--template starter]
node tools/project.mjs register ~/projects/my-game       # an existing folder
node tools/project.mjs unregister my-game                 # files are kept
node tools/project.mjs list
node tools/project.mjs check ~/projects/my-game [--repin] # this engine vs the pin (offline)
node tools/project.mjs skill ~/projects/my-game [--force] # install or update the agent skill (offline)
node tools/project.mjs export ~/projects/my-game --out ~/projects/my-game/build
```

`--origin` and `--token-file` override `http://127.0.0.1:8501` and
`~/thirdlight/owner-token`. The engine pin is advisory in the editor: a
different version or lockfile is shown in the picker and in Problems, a
different commit alone is normal after an upgrade; the project still opens.
`project.mjs export` refuses a version or lockfile mismatch unless
`--force`; `check --repin` records this engine once you have checked the
game. The export is a static directory that needs nothing else.

`create` (from the tool or the picker) also installs the engine's agent skill
into `.claude/skills/thirdlight/`; `check` warns when that copy is missing,
edited, or not the one this engine ships, and `skill` updates it (an edited
copy only with `--force`). See [Working with an AI agent](../getting-started/agents.md).
