# Scripting

What a TypeScript script can declare and call beyond the basics: its
properties, shared libraries and JSON data, timers, trigger events and
messages, callbacks, reading and writing components, spawning prefabs,
loading assets by name, random numbers, the ground at a point, and the
Console. The step model: [Scripts and the step model](../concepts/scripts-and-the-step-model.md);
step by step: [the script guide](../guides/scripts.md); every `ctx` member:
[Script API](../reference/script-api.md); the editor tab:
[Script editor](editor.md#script-editor); where scripts run:
[Simulation thread](physics.md#simulation-thread-worker).

## Script properties: public and private

A script declares the properties objects give it (`ctx.properties.<key>`):
number, boolean, text, choice (enum), vector, object or asset. Each one is
**public** (the default) or **private**, like Unity's public/private
fields:

- **Public**: shown in the Inspector of every object carrying the script
  and set per object there (or with `setBehaviorProperties`). Optional
  `group` (the Inspector section it is listed in), `header` (a heading
  above it) and `tooltip` (hover help).
- **Private**: not shown and not settable per object or per prefab copy
  (refused with `property_private`); the script always reads the declared
  default. A property made private later keeps any old per-object value
  in the file, unused, until that object's properties are next set.
- An object stores only the public values it sets; a key added to a script
  in use reads its default until set.
- There is no count limit: a script declares as many properties as fit in
  32 KiB (`MAX_DECLARATION_BYTES`, the declaration as 2-space JSON). A
  larger one is refused with `limits_exceeded` (`limit: declaration_bytes`)
  naming its size — declare fewer or shorter properties (shorter labels,
  tooltips, choices).

Declare them in File → Project Settings… → **Scripts**: "+ New behavior" (or select a
behavior) opens the declaration editor — key, label, type, default,
visibility, group, header, tooltip and the type's limits (min/max/step,
max length, choices, vector bounds) — and one save publishes the whole
declaration (one undo step). Saving keeps the behavior's published
source.

Or declare them in the script itself, in `src/index.ts`:

```ts
export const properties = {
  speed: property.number(3, { min: 0, group: 'Movement', tooltip: 'Metres per second' }),
  secret: property.private.number(1),
  mode: property.enum('walk', { values: ['walk', 'run'] }),
};
```

`property[.public|.private].<number|boolean|string|enum|vec3|entityRef|assetRef>(default, options?)`
with literal values; options: label (default: the key in words), min, max,
step, maxLength, values, bounds, group, header, tooltip. The compiler reads
it without running the code and publishes it as the declaration: **the code
wins** over any JSON declaration sent with the source (the source route then
needs none), so the two cannot drift. Such a declaration shows read-only in
Project Settings → Scripts, and a JSON `declaration-update` of it is refused
(`behavior_declaration_mismatch`, reason `declared_in_code`): change the
source. The source still publishes into an existing behavior record. A
script without that export keeps using its JSON declaration.

**Play debug view**: while Play runs, selecting an object that carries a
script shows under the Inspector the values its running script reads —
public and private — read-only, refreshed twice a second (read from the
running game over the game-observe relay; the editor runs no game code).
`tl_game_observe {entityId}` returns the same values as `behaviors`.

## Script libraries and JSON data

- **Libraries** are shared TypeScript (and JSON) every script of the
  project can use: the project window's Create → **Script library** makes one from a
  name (its id is the name in lower case, e.g. "Scoring" → `scoring`),
  renames, deletes and opens it. Its tab is the code editor: `src/index.ts`
  is what scripts import — `import { points } from '@lib/scoring';` — and
  **+ File** adds more modules or `.json` data (`import table from
  './table.json'`). The draft compiles after a short pause (or Ctrl+S);
  problems are marked in the code. **Save** stores the changed files (one
  undo step) and recompiles every published script that imports the
  library in the same step; the first save that changes a library such
  scripts use asks for the trust acknowledgment of the new version (like
  publishing a script). **Save and play** (**Ctrl+Enter**) saves and starts
  the game with it. If a script no longer compiles against the change,
  the save is refused and the message names the script. Unsaved edits are
  kept in this browser, as a script's [unpublished
  ones](editor.md#script-editor) are. A library a
  published script imports cannot be deleted.
- A library may import other libraries (`@lib/<id>`); a cycle between
  libraries or an import of a library that does not exist is a compile
  error. Bounds: 16 files and 256 KiB per library, 64 KiB per
  file, as many libraries as the project needs (a save of more than ~64 KiB of changed text goes in several
  patches, below).
- Scripts may also keep `.json` files in their own source and import them
  the same way.
- MCP: `tl_command` `setScriptLibrary {libraryId, name?, files?: [{path,
  text|null}]}` (text null removes a file; other files are kept) and
  `deleteScriptLibrary {libraryId}`; the libraries are in
  `tl_content_query target="game"` (`scriptLibraries`).
- **Shared modules.** Each library is compiled once into its
  own minified, tree-shaken module (`libraries/<digest>.js`; code no export
  reaches is dropped) that scripts import instead of carrying a copy. Play
  (worker and page) and exports load each library once, so a library's
  top-level variables are shared by every script that imports it (keep
  per-object state in the script's state, not in library variables). An
  import of a name the library does not export is a compile error.
  Exports ship the modules next to the scripts; scripts published by
  older engines need no republish.
- **Several libraries or large edits at once.** The Libraries
  tab lists the libraries with unsaved edits; **Save all** commits them in
  one step (one undo), recompiling each script that imports any of them
  once. A library save larger than one request (the 64 KiB command cap) is
  sent in several patches and committed once the same way. MCP:
  `tl_command` op `stageScriptLibrary {stageId?, libraryId, name?, files?}`
  (a file may come in pieces: `{path, text, append: true}`; no revision)
  answers a `stageId`; `commitScriptLibraryStage {stageId}` commits the
  stage (its answer's `libraryStage` names the scripts compiled);
  `{stageId, discard: true}` drops one. Stages live until the backend
  restarts (at most 8 per project).

## Timers and trigger events in scripts

- `ctx.timers.after(name, seconds)` fires once, `ctx.timers.every(name,
  seconds)` repeatedly; `ctx.timers.fired(name)` is true in the step the
  timer fires; `ctx.timers.cancel(name)` stops it. Timers count fixed steps
  (seconds × the step rate, rounded, at least one step), so a replay fires
  them in the same steps. Calling `after`/`every` again with the same length
  while it runs changes nothing (a script may call `every` every step);
  another length restarts it; to restart the same one, cancel it first.
  Each script instance (each object carrying the script) has its own
  timers, at most 64 running; a new run (start, replay, the next level)
  clears them. A bad name (1–64 letters, digits, `_ . : -`) or length
  (0–3600 s) or a 65th timer is a script error: that script instance is
  switched off for the rest of the run.
- `ctx.events` also lists `{ type: "enter" | "exit", trigger: id, stepIndex }`
  when the player entered or left a trigger the script owns, in the step
  after (like signals). A script owns the triggers on its own object, on
  objects below it in the hierarchy, and the triggers named by its
  entity-reference properties. Every entry and exit is reported, even for a
  trigger whose signal is "only once". (Animator clip events stay in the
  same list; they have `name` and `clip` instead of `type`.)

A timed door, for example: a script on the door with a "sensor" entity
property naming a trigger; on its `enter` event `ctx.timers.after("open",
1)`; when `fired("open")` it hides the door (`ctx.game.setVisible`) and
starts `after("close", 4)`, which shows it again.

- `ctx.messages.send(name, value?, target?)` sends a named
  message (name like a timer name; value a number, text of at most 256
  characters or true/false) to every script, or only to the scripts on the
  entity `target`; `ctx.messages.received(name)` lists, in send order, the
  messages of that name sent in the previous step to everyone or to this
  object (`{ name, value, from, stepIndex }`). At most 256 messages per step
  (`send` returns false beyond, or for a bad name/value); a new run clears
  them. A behavior may declare no property at all.

## Callbacks on a script

- Besides `step(state, ctx)` (optional), a script's `export default` may
  have callbacks: `onEnable(state, ctx)` (the object is in the game and on:
  its first step, a scene load, a spawned copy, and each time it is switched
  on again), `onDisable` (switched off, itself or an object above it, or
  leaving), `onDestroy` (it left the game: destroyed, its scene unloaded, or
  [its player left](players.md#who-drives-which-character); not on a restart),
  and with the event as the
  second argument `onTriggerEnter`/`onTriggerExit` (triggers the script owns),
  `onContact` (its hitboxes: `type` contact or separate), `onImpact` (a
  [loose object](physics.md#loose-objects-crates-barrels-balls) hit
  something, or something loose hit this object; a
  [character](physics.md#people-and-animals-you-bump-into) bumped into another), `onWalk`
  (a [walker](walkers.md) arrived or is blocked), `onNotice` and `onHear` (what
  somebody with [senses](senses.md) saw, lost, forgot and heard), `onMessage`
  (messages to every script or to this object), `onUiEvent` (the step's UI
  events) and `onAnimatorEvent` (clip events of animators it owns).
- They run inside the step's intent phase, before the script's `step`, in a
  fixed order: leaving objects' onDisable/onDestroy first, then per script
  onEnable/onDisable, triggers, contacts, impacts, walks, notices, noises, messages,
  UI events, animator events. `ctx.events`, `ctx.messages.received` and `ctx.ui.events()` still
  list the same events. Page, worker and replays run them alike.
- The script editor completes the callbacks inside `export default { … }`
  and the fields of their event parameter. Visual scripts have **On enable**,
  **On disable**, **On destroy**, **On contact**, **On impact**, **On walk**, **On
  notice**, **On hear** and **On UI event** (category Events).

## Reading and writing any component: `ctx.entity`

- `ctx.entity(id)` is one loaded object (an object property's value, a
  spawned copy's id, `ctx.entityId`; null for no id or an object that is not
  loaded). `.get(component)` is a read-only snapshot of the component's
  fields as they stood at the start of the step (`'object'`: the object's
  own id, name, parentId, active, visible, static and tags); null when the
  object has no such component. Which fields scripts read is marked in the
  component descriptors (`queryGameConfig`: `scriptReadable`) and belongs to
  the project schema.
- `.set(component, patch)` writes fields while the game runs; the writes of
  a step are applied at its end, in script order, identically in the page,
  the simulation worker and a replay. Writable (`runtimeWritable`):
  - `object`: `active` — off, the object and its children are not drawn,
    collide with nothing, fire no trigger or switch and do not tick (scripts,
    movers, patrols, hitboxes, collectibles, animators, audio sources); on
    again, everything comes back where the object is. `visible` — drawn or
    not (the state `ctx.game.setVisible` uses). Not for the camera, the
    character or objects above them, nor static objects. An object switched
    off in the editor is still not in the game.
  - `transform`: `position`, `rotation`, `scale` of any object that is not a
    collider, the camera, static, or moved every step by its mover,
    patrol, socket or facing — no `ownedTransforms` needed. A loose object
    is moved with [`ctx.body`](physics.md#loose-objects-crates-barrels-balls).
  - `light`: `color`, `intensity`, `range` (point and spot); presets blend
    from the written values. `lightMask` and `shadowCasterMask` ([light
    layers](lighting.md#light-layers)).
  - `mover`: `speed` and `active` (the Inspector's **Moving** switch: a
    mover that is off holds where it is, still solid).
  - `materialParams`: `{ materialId: { parameter: value } }` for the graph
    materials the object wears (`null`: back to the authored value).
  - `materials`: `{ slot: materialId }` swaps which project material a slot
    wears (a model's source material name, or `*` for every slot; `null`:
    back to the authored one) on a model, a box or an instance set, static
    objects included. Any material the game ships may be named: one an
    object or a timeline uses, or one with an address or a label. The
    simulation has the swap at the end of the step; the picture keeps what
    the object wore until the new material's textures are loaded (decoded
    and held in the resource manager), then puts it on — never a half-loaded
    material. `get('materials')` reads the mapping with the swaps over it.
    A timeline swaps with a **Material swap** key.
  Any other field is refused: the answer `{ok, field, code, message}` names
  it, nothing of the patch is written, and the refusal shows in the Console
  and `tl_diagnostics` (`entity_write`). A field two scripts write in one
  step takes the later write; the conflict is reported there too. A new run
  puts every written field back; a save's `components` section keeps them.
- Object properties of a script (type object, `entityRef`) are pickers of
  the scene's objects in the Inspector. In a spawned prefab copy they name
  the copy's own objects.
- `ctx.emit({ kind: 'character_place', position: [x, y, z] })` works free and
  on a plane (there the part along the normal is the plane's): the
  character is placed from rest in that step. An optional `facing`
  (degrees about +Y, 0 facing +Z, what `ctx.physics.characterState().facing`
  reads; on a Z plane 90 faces right and −90 left) turns it as it is
  placed; without it it keeps facing as it was.
- Visual scripts have the same as nodes: **Get component** and **Set
  component** (category Entity).
- `ctx.shell` (`nextScene()`, `sceneIndex()`, `sceneCount()`; the Shell
  nodes) is deprecated: change levels with `ctx.scenes.load` / `unload` and
  pick the look with `ctx.scenes.setActive` (see
  [Migration notes](migration.md#moving-along-the-shells-scene-list-deprecated)).

## Spawning prefabs from scripts

A script can put copies of a project prefab into the running game (never
into the project): projectiles, dropped coins, falling crates, enemies from
a spawner. Make the prefab as usual (GameObject → **Create prefab from
selection**, see [the prefab guide](../guides/prefabs.md)); a prefab keeps
any component a scene object can carry (colliders, materials, animators,
scripts, the gameplay blocks, a player controller, cameras, lights), so a
copy collides, is collected, patrols or flies like the original. A spawn
uses the prefab as assembled, nested copies and variants included, and a
spawned prefab with a player controller is one more player. What the scene
keeps (instance sets, vertex paint, folders, voxel worlds, structures,
water and fog bodies) never
goes into a prefab ([Prefabs](../concepts/prefabs.md#what-can-be-in-a-prefab)).

- `ctx.spawn(prefabId, { position, rotation?, scale? })` — `position` is
  `[x, y]` (the root keeps the prefab's own z) or `[x, y, z]`; `rotation` a
  quaternion `[x, y, z, w]`, `scale` a number or `[x, y, z]`. A prefab with
  a collider or a physics body takes both too: the copy collides at that
  angle and size from its first step, so one box prefab can be every size of
  debris (a loose body without a `mass` of its own weighs what its size
  makes it). Only a round collider (sphere, capsule, cylinder, or a compound
  with one) needs the same scale on all three axes. It returns the new root
  id (`spawn-1`, `spawn-2`, …; never reused while the game runs) at once; the copy appears at
  the next step. Children keep their places under the root, and a script
  property that names an object of the prefab points at the copy's object.
  `properties: {key: value}` gives this copy its own values for the script
  on the prefab's root (keys its declaration has, values it accepts; an
  object property names a live object id); the rest keep the prefab's. A
  key the script does not declare, a private one or a value it refuses
  refuses the spawn, like bad options. A save's `spawned` section keeps them.
- `ctx.destroy(id)` removes a spawned object and its children at the next
  step (`false` if it is already gone). Objects placed in the editor cannot
  be destroyed (`false`, and a line in the Console); hide them with
  `ctx.game.setVisible`.
- Engine limits: 64 spawns per step and 16,384 spawned objects alive (one
  scene's entity capacity); past
  them `ctx.spawn` returns `null` and the runtime diagnostics record one
  `spawn_refused` line.
- A refused spawn does not stop the script: an unknown prefab, bad options or
  a size the physics cannot build also return `null`. The Console and
  `tl_diagnostics` say why, with the line of the script that asked (once for
  each different reason, however often it is asked). Check for `null` before
  using the id.
- A new run (start, replay, the next level) removes every spawned object.
  Scripts keep running before the run starts, so spawn once the game is
  playing (or spawn again when your object is gone). A save keeps spawned
  objects only when its schema lists the `spawned` section.
- A spawned object's own script runs. To let it move its object, list
  `"@self"` in the script's `ownedTransforms` (the source container): every
  object carrying that script — placed in the editor or spawned — may then
  write its own transform and pose with `ctx.emit({ kind: "transform",
  entityId: ctx.entityId, position: { x } })` in the transform phase (never
  another object's; not on the camera, the player controller or a mover's
  object with a collider). Its collider goes along and pushes characters as
  a mover does. To turn an object where it is, emit `{ kind: "pose",
  entityId: ctx.entityId, quaternion: [x, y, z, w] }`. A mover or a patrol
  component moves objects too.

`tl_game_observe` reports `spawned: { count, ids }` (the first 64 ids). Play
and the export carry the project's prefabs with the game.

## Loading assets by name from scripts

A scene's objects load what they use with the scene. A script that needs
assets no loaded scene uses (a level's props before it opens, a boss's
models, a set of voice lines) loads them by name and lets them go when it is
done, as Unity's Addressables do. Give the assets (or prefabs, materials) an
address or a label first (project window or Inspector; `setLabels`,
`setAddress`): only what has one ships for scripts.

- `ctx.assets.load(key)` takes an address, an asset or resource id, or a
  label (every asset and resource with that label), in that order, and
  returns a handle (a number; 0 when the key is not a name at all). The game
  never waits: the handle is `loading` until the assets are read, parsed and
  decoded, a later step.
- `ctx.assets.state(handle)` is `loading`, `ready` or `failed` (null once
  released); `ready(handle)`, `ids(handle)` (what the key named) and
  `error(handle)` (why it failed, e.g. nothing is named that).
- `ctx.assets.release(handle)` lets the assets go; they leave memory once
  nothing else (a scene, a spawned object, a playing sound) uses them.
  Release every handle you load. A prefab loaded by handle spawns at once
  with its models and textures already in memory.
- The answer arrives as the game's input at the step it came, so a recording
  of the input replays it the same however long the loads take then, and the
  simulation worker sees it at the same step.
- A handle still open when a run ends (a restart, the shell's new game) is
  released then and reported: the script log says which, and
  `tl_game_observe` / Play diagnostics list it under `resources.notReleased`.
  `resources.open` lists the handles open now; one still open when Play
  stops is named in the page console.

Visual scripts have Load assets, Release assets, Assets state, Assets ready
and Assets error nodes.

## Random numbers, finding objects and facing

- `ctx.random` gives each object's script its own seeded random numbers:
  `next()` (0 up to 1), `range(min, max)`, `int(min, max)` (both ends
  included), `chance(p)` and `pick(list)` (`undefined` for an empty list).
  `ctx.random.stream(name)` is an independent stream of that object (same
  API, without `stream`; names like timer names, at most 64 per object):
  draws from one never shift another, so adding a loot roll does not change
  how an enemy moves. The numbers come from the project setting **Random
  seed** (Project settings → Gameplay → Engine, `random_seed`, 0–4294967295, default 0)
  mixed with the script, the object and the stream name, so every run,
  replay, Play in the worker or on the main thread, and the export draw the
  same numbers; change the seed to reshuffle every choice of the game at
  once. A new run (start, replay) starts every stream over. Never use
  `Math.random` in a script — a replay could not repeat it. Visual scripts
  have the same numbers as the **Seeded random / range / integer / chance**
  nodes (with a "(stream)" variant taking a stream name).
- `ctx.world.find(name)` is the id of the first loaded object with exactly
  that name (or `undefined`), `ctx.world.findAll(name)` all of them and
  `ctx.world.withComponent(kind)` every object carrying a component of that
  kind (`"light"`, `"collider"`, `"behavior"`, …) — in load order (the start
  scene as authored, then loaded scenes and spawned copies as they came).
  Nodes: Find object by name, Find objects by name, Find objects with
  component.
- Transform and pose intents take a rotation as a quaternion or a direction
  besides angles: `{ kind: "pose", entityId, quaternion: [x, y, z, w] }`
  (normalized for you), or `facing: [x, y, z]` — the object's forward (+Z,
  the glTF forward) points that way, its top towards `up` (default
  `[0, 1, 0]`; straight up or down leans the top away from / towards +Z).
  A `transform` intent may carry the same `quaternion` or `facing`/`up`
  after its `position` to move and turn in one intent. One rotation form per
  intent (angles, quaternion or facing); an all-zero vector or an `up`
  parallel to `facing` is refused (`ctx.emit` returns `false`). These fields
  are for code scripts; the Pose object and Move object nodes do not take
  them.

## The ground at a point

A voxel world answers what ground is at a world point — for footsteps,
effects, decals and placing things — through `ctx.voxels.surfaceAt`, and
tools and MCP through `tl_content_query target="voxels"`; both read the same
cells ([Voxel scripting: surfaces](voxel/scripting.md#surfaces-surfaceat)).
The older `ctx.surface` (block layers and terrain) was removed with them
([Retired level systems](migration.md#retired-level-systems)).

## The player's browser and system: `ctx.system`

`ctx.system` names the browser and operating system the game runs on, by
family only, so a game can label a device to its player (a remembered
sign-in listed as "Firefox on Linux"): `ctx.system.browser` is `"Chrome"`,
`"Firefox"`, `"Safari"`, `"Edge"`, `"desktop"` (the desktop build) or
`"other"`; `ctx.system.os` is `"Windows"`, `"macOS"`, `"Linux"`, `"Android"`,
`"iOS"` or `"other"` (an iPad that asks for desktop pages reads `"iOS"`). It
is read-only and frozen, read once when the game starts and the same on every
step; no version or other detail is there, and the browser's user-agent text
never reaches scripts, logs or recordings. **Every Play** (the editor, MCP,
playtests, headless) reads `"other"` for both; only an exported game reads
the player's own. It is not simulation state (not in the step digest or a
save); a recording keeps it in its header, so a replay reads what the
recorded run read. Visual scripts: the **Browser** and **Operating system**
nodes.

## The Console: script logs and errors at their source lines

- The **Console** tab (bottom dock) lists the running Play's `ctx.log`
  lines and script errors with the file, line and column in the project's
  own sources — the script's or the library's (`@lib/tally ·
  src/index.ts:15:9`), and for an error the script frames it came through.
  A location opens the Script or Library tab with the cursor on that line.
  It refreshes about once a second while shown and keeps the last Play's
  entries after it stops.
- `tl_diagnostics` carries the same: each entry of `runtime.errors` with a
  compiled position (`at`, `frames`) also has `source` (and `sources`)
  `{behaviorId | libraryId, path, line, column}`. Exports carry no source
  maps or sources; an exported game's errors keep their compiled positions.
- The same row many times (an error from many copies of an object, a line
  logged every step) is one row with its count (`×16`) and step range; see
  [Diagnostics and observations that fit](play-tools.md#diagnostics-and-observations-that-fit).
- A script error switches off only the script that threw, on that object;
  the game runs on, so check the Console (or Problems) even when the game
  looks right. See
  [Scripts and the step model](../concepts/scripts-and-the-step-model.md).
