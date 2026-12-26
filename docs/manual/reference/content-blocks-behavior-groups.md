# Content documents (behaviorGroups to behaviors)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The project's content blocks and their fields. Paths with `[]` are list items and `{}` map values.

<a id="content-behaviorGroups"></a>
## behaviorGroups — Behavior groups

Names an object's behavior can belong to (its Behavior group component); a game mode lists the groups that tick while it is active.

- In every project: no
- Written by: [`setBehaviorGroups`](ops-detail-r-w.md#op-setBehaviorGroups)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `behaviorGroups` | list of string, identifier, 1–32 chars, distinct | `[]` |  | **Behavior groups.** The group names. |

<a id="content-shell"></a>
## shell — Game shell

The menus around the game and its HUD, drawn with the project's UI documents: a title before play, pause, settings, controls (rebinding) and the save and load screens (project saves), the HUD shown while playing, and the game's scenes in order.

- In every project: no
- Written by: [`setShell`](ops-detail-r-w.md#op-setShell)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `screens` | object |  |  | **Screens.** The UI document drawn for each shell screen. Its buttons use the engine actions: resume, continue, back, open a screen, save or load a slot, set a setting, rebind, next scene (deprecated), load, unload or reload a scene. |
| `screens.title` | uiDocument id |  |  | **Title.** Shown before play (the game waits behind it); absent: the game starts at once. |
| `screens.pause` | uiDocument id |  |  | **Pause.** Shown while paused (absent: the engine's pause panel, with Resume only). |
| `screens.settings` | uiDocument id |  |  | **Settings.** Opened by the settings or open action (volumes, quality). |
| `screens.controls` | uiDocument id |  |  | **Controls.** The rebinding screen (rebind actions; $flow.input lists the actions and their keys). |
| `screens.save` | uiDocument id |  |  | **Save.** Save slots (project saves; $flow.saves lists them). |
| `screens.load` | uiDocument id |  |  | **Load.** Load slots (project saves). |
| `simulate` | object |  |  | **While shown.** What runs under each screen: the engine pause (no steps), or the scripts outside behavior groups (physics and grouped scripts held) — a title or menu its scripts animate. |
| `simulate.title` | enum: `pause`, `scripts` | `"pause"` |  | **Title.** What runs while the title screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.pause` | enum: `pause`, `scripts` | `"pause"` |  | **Pause.** What runs while the pause screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.settings` | enum: `pause`, `scripts` | `"pause"` |  | **Settings.** What runs while the settings screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.controls` | enum: `pause`, `scripts` | `"pause"` |  | **Controls.** What runs while the controls screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.save` | enum: `pause`, `scripts` | `"pause"` |  | **Save.** What runs while the save screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.load` | enum: `pause`, `scripts` | `"pause"` |  | **Load.** What runs while the load screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `hud` | list of uiDocument id, distinct |  |  | **HUD.** UI documents shown while the game plays (hidden behind the menus); bind to $flow.counters, $flow.health, $flow.prompts or script values. As many as the game needs, drawn in list order (later ones on top). |
| `scenes` | list of objects |  |  | **Scene list.** The game's scenes in order, each with the spawn a kept player arrives at when it loads. Next scene (deprecated) moves along it. |
| `scenes[].scene` | scene id |  |  | **Scene.** A scene of the project. (required) |
| `scenes[].spawn` | object id (with `playerSpawn`), any scene |  |  | **Spawn.** The player spawn the character starts at (in that scene; absent: it stays where it is). |
| `scenes[].fade` | number |  | 0 – 5, step 0.05 | **Fade.** Seconds the view fades out before a move to this scene and back in after it (absent or 0: no fade; the previous scene stays in view until this one is drawn). |
| `scenes[].fadeColor` | color |  |  | **Fade colour.** The colour the view fades to (absent: black). |
| `pause` | bool | `true` |  | **Pause allowed.** The pause input opens the pause screen. |
| `status` | bool | `false` |  | **Status line.** A small debug line: the shell screen, the listed scene and the input prompts. |

<a id="content-eventCues"></a>
## eventCues — Event sounds

Sounds the game plays when a signal is sent or an event happens (a trigger entered, something collected, damaged, touched…), by name.

- In every project: no
- Written by: [`setEventCues`](ops-detail-r-w.md#op-setEventCues)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `eventCues` | list of objects | `[]` |  | **Event sounds.** One row per signal or event that plays a sound. |
| `eventCues[].on` | enum: `signal`, `event` | `"signal"` |  | **On.** A signal (by its name) or an event scripts see in ctx.events (by its type: enter, exit, collected, damaged, died, contact…, or an animator clip event's name). (required) |
| `eventCues[].name` | string, 1–64 chars | `"trigger"` |  | **Name.** The signal's name, or the event's type or name. (required) |
| `eventCues[].entity` | object id, any scene |  |  | **Object.** Only this object's events (absent: any object's). (applies when `on` is `event`) |
| `eventCues[].assetId` | asset id (audio) |  |  | **Sound.** The audio asset played. (required) |
| `eventCues[].volume` | number | `1` | 0 – 1, step 0.05 | **Volume.** How loud (0–1). |
| `eventCues[].bus` | enum: `sfx`, `music`, `voice`, `ui` | `"sfx"` |  | **Bus.** The mixer bus it plays on. |
| `eventCues[].maxLateMs` | int | `500` | 0 – 60000, step 1, ms | **Late by at most.** When its file is not loaded yet, it still starts this long after the event; later it is dropped. |

<a id="content-uiThemes"></a>
## uiThemes — UI themes

Named styles and icons UI documents share.

- In every project: no
- Written by: [`setUiTheme`](ops-detail-r-w.md#op-setUiTheme), [`deleteUiTheme`](ops-detail-a-r.md#op-deleteUiTheme)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `uiThemes` | list of JSON: `UiTheme` ([UiTheme](types-s-w.md#type-ui-theme)) | `[]` |  | **UI themes.** The project's themes (each its own file). |

<a id="content-dialogues"></a>
## dialogues — Dialogues

Conversations: node graphs of lines (speaker, expression, text, voice clip), choices, conditions and effects, signals and jumps.

- In every project: no
- Written by: [`setDialogue`](ops-detail-r-w.md#op-setDialogue), [`deleteDialogue`](ops-detail-a-r.md#op-deleteDialogue), [`graphEdit`](ops-detail-a-r.md#op-graphEdit)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `dialogues` | list of JSON: `DialogueDocument` ([DialogueDocument](types-a-f.md#type-dialogue-document)) | `[]` |  | **Dialogues.** The project's conversations (each its own file). |

<a id="content-speakers"></a>
## speakers — Speakers

Who speaks in conversations: name, name-plate colour, portraits per expression, voice profile, text blip.

- In every project: no
- Written by: [`setSpeaker`](ops-detail-r-w.md#op-setSpeaker), [`deleteSpeaker`](ops-detail-a-r.md#op-deleteSpeaker)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `speakers` | list of JSON: `DialogueSpeaker` ([DialogueSpeaker](types-a-f.md#type-dialogue-speaker)) | `[]` |  | **Speakers.** The project's speakers. |

<a id="content-dialogueSettings"></a>
## dialogueSettings — Dialogue settings

Text speed, auto-advance and its delay, the music/SFX duck under a voice, the backlog length, the dialogue UI document and theme.

- In every project: no
- Written by: [`setDialogueSettings`](ops-detail-r-w.md#op-setDialogueSettings)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `value` | JSON: `DialogueSettings` ([DialogueSettings](types-a-f.md#type-dialogue-settings)) |  |  | **Dialogue settings.** { textSpeed? (chars/s, 0 instant), autoAdvance?, autoDelay? (s), duck? (0–1), backlog? (1–100), document? (uiDocumentId), theme? (uiThemeId), voiceMaxLateMs? (ms a voice whose file is not loaded may still start late; 1000) }. (written by a tool) |

<a id="content-timelines"></a>
## timelines — Timelines

Sequences of camera cuts, moves, animation, sound, dialogue, effects, signals and fades on a time ruler, played by scripts or signals.

- In every project: no
- Written by: [`setTimeline`](ops-detail-r-w.md#op-setTimeline), [`deleteTimeline`](ops-detail-a-r.md#op-deleteTimeline)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `timelines` | list of JSON: `TimelineAsset` ([TimelineAsset](types-s-w.md#type-timeline-asset)) | `[]` |  | **Timelines.** The project's timelines (each its own file). |

<a id="content-graphs"></a>
## graphs — Graphs

Standalone node graphs, edited in the graph editor.

- In every project: no
- Written by: [`setGraph`](ops-detail-r-w.md#op-setGraph), [`deleteGraph`](ops-detail-a-r.md#op-deleteGraph), [`graphEdit`](ops-detail-a-r.md#op-graphEdit)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `graphs` | list of JSON: `GraphDocument` ([GraphDocument](types-f-p.md#type-graph-document)) | `[]` |  | **Graphs.** The project's graphs (each its own file). |

<a id="content-tags"></a>
## tags — Tags

Named tag bits objects carry.

- In every project: no
- Written by: [`setTags`](ops-detail-r-w.md#op-setTags)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `tags` | list of objects, ≤ 32 items | `[]` |  | **Tags.** Up to 32 tags. |
| `tags[].bit` | int |  | 0 – 31, step 1 | **Bit.** The bit (0–31). (required) |
| `tags[].name` | string, identifier, 1–32 chars |  |  | **Name.** A letter, then letters, digits, _ or - (unique ignoring case). (required; format identifier) |

<a id="content-loadable"></a>
## loadable — Loadable resources

The resources (prefabs, materials, dialogue, …) a script may load by address or label; Play and export ship them even when no scene uses them.

- In every project: no
- Written by: [`setLabels`](ops-detail-r-w.md#op-setLabels), [`setAddress`](ops-detail-r-w.md#op-setAddress)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `loadable` | list of objects | `[]` |  | **Loadable resources.** One entry per resource with an address or labels. |
| `loadable[].kind` | enum: `prefab`, `behavior`, `material`, `animator`, `graph`, `effect`, `library`, `ui`, `uitheme`, `dialogue`, `timeline`, `envpreset`, `spritesheet` | `"prefab"` |  | **Kind.** The resource kind. (required) |
| `loadable[].id` | string, id, 1–64 chars |  |  | **Id.** The resource id. (required; format id) |
| `loadable[].address` | string, 1–128 chars |  |  | **Address.** The one name a script loads it by (unique in the project). |
| `loadable[].labels` | list of string, 1–64 chars, ≥ 1 items, distinct |  |  | **Labels.** Names a script loads it by, with everything else carrying them (ascending). |

<a id="content-collisionLayers"></a>
## collisionLayers — Collision layers

Named collision layers colliders are in and script queries filter by (3D; "default" is implicit).

- In every project: no
- Written by: [`setCollisionLayers`](ops-detail-r-w.md#op-setCollisionLayers)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `collisionLayers` | list of string, identifier, 1–32 chars, ≤ 15 items, distinct | `[]` |  | **Collision layers.** Up to 15 names ("default" is implicit). |

<a id="content-lightLayers"></a>
## lightLayers — Light layers

Names of the light layers by number (editor labels: objects, lights and scripts use the layer masks).

- In every project: no
- Written by: [`setLightLayers`](ops-detail-r-w.md#op-setLightLayers)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `lightLayers` | list of string, ≤ 32 chars, ≤ 8 items | `[]` |  | **Light layers.** Up to 8 names, the first naming layer 1 ("" leaves one unnamed). |

<a id="content-netEndpoints"></a>
## netEndpoints — Network endpoints

The servers the game may connect to. A script opens a connection by the id (ctx.net.open); Play connects to the Play address when there is one; an export writes the addresses to network.json beside index.html (editable on the server without exporting again).

- In every project: no
- Written by: [`setNetEndpoints`](ops-detail-r-w.md#op-setNetEndpoints)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `netEndpoints` | list of objects | `[]` |  | **Network endpoints.** One entry per server, unique ids. |
| `netEndpoints[].id` | string, 1–32 chars |  |  | **Id.** What a script opens it by: a lower-case letter, then lower-case letters, digits, _ or -. (required) |
| `netEndpoints[].url` | string, ≥ 1 chars |  |  | **Address.** The wss:// address an exported game connects to (up to 512 characters; no user name, password, query or fragment). Required unless the player chooses the address; then the default. |
| `netEndpoints[].playUrl` | string, ≥ 1 chars |  |  | **Play address.** The address Play connects to instead (wss://, or ws:// for localhost and private addresses; up to 512 characters). |
| `netEndpoints[].address` | enum: `player` |  |  | **Player chooses.** player: the game passes the address the player typed to ctx.net.open(id, { url }) (wss://; in Play also ws:// to localhost or 127.0.0.1); the addresses above are then only its default. Absent: the declared address is the one. |

<a id="content-players"></a>
## players — Players

How many people play the game together and how they come in. Every player reads the same input actions on their own device and drives the character placed for them (its Player number) or a copy of the Character prefab. Absent: a game of one player.

- In every project: no
- Written by: [`setPlayers`](ops-detail-r-w.md#op-setPlayers)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `max` | int | `2` | 1 – 64, step 1 | **Most players.** The most players in one game, every machine counted. (required) |
| `local` | int |  | 1 – 4, step 1 | **On one machine.** The most players on one machine, each on their own devices (absent: as many as the game takes, up to 4). |
| `start` | int | `1` | 0 – 4, step 1 | **At the start.** How many players are there on this machine when the game starts (0: nobody until somebody joins). |
| `join` | enum: `press`, `script` | `"press"` |  | **Others join.** How further players come in on this machine: with a press on a gamepad nobody plays with, or only when a script or a menu says so (ctx.players.join). (choices: `press` = By pressing a button, `script` = By script or menu) |
| `joinAction` | string, identifier, 1–32 chars |  |  | **Join action.** The input action whose press joins on a device nobody plays with (absent: a gamepad's Start button). (format identifier) |
| `character` | prefab id |  |  | **Character.** The prefab a joining player plays as when no character is placed for them (its root has a player controller). |
| `arrive` | enum: `beside`, `spawn` | `"beside"` |  | **Appears.** Where a player who joins appears: beside a player who is already there, or at the active player spawn. (choices: `beside` = Beside another player, `spawn` = At the player spawn) |
| `unplayed` | enum: `away`, `stay` | `"away"` |  | **Nobody plays it.** What a placed character does while its player is not in the game: it is not there either, or it stands where it is and scripts can move it (a companion the game plays until a friend joins). (choices: `away` = It is not in the game, `stay` = It stays, scripts can move it) |
| `screen` | object |  |  | **Screen.** How the players of one machine share its screen (absent: one picture for all of them). |
| `screen.mode` | enum: `shared`, `split` | `"shared"` |  | **Pictures.** One picture for everybody at the machine, which follows the first player, or a picture for each player through their own camera: a camera that follows a player's character follows each one's own. (choices: `shared` = One for everybody, `split` = Split screen, one each) |
| `screen.two` | enum: `sideBySide`, `stacked` | `"sideBySide"` |  | **Two players.** How the screen is parted for two players. Each one's HUD is drawn in their part, whether they share a picture or not. (choices: `sideBySide` = Side by side, `stacked` = One above the other) |
| `screen.three` | enum: `firstWide`, `quarters`, `sideBySide`, `stacked` | `"firstWide"` |  | **Three players.** How the screen is parted for three players (with a quarter each, the last quarter stays empty). (choices: `firstWide` = The first on top, the others below, `quarters` = A quarter each, `sideBySide` = Side by side, `stacked` = One above the other) |
| `screen.four` | enum: `quarters`, `sideBySide`, `stacked` | `"quarters"` |  | **Four players.** How the screen is parted for four players. (choices: `quarters` = A quarter each, `sideBySide` = Side by side, `stacked` = One above the other) |
| `screen.line` | int | `4` | 0 – 64, step 1, px | **Line.** The width of the line between two pictures (0: none). |
| `screen.lineColor` | color | `"#000000"` |  | **Line color.** The color of the line between the pictures. |

<a id="content-saveSchema"></a>
## saveSchema — Project saves

The project save document (its version and migrations), the slot count, the engine state every save includes, the slot picture and the settings document the game writes.

- In every project: no
- Written by: [`setSaveSchema`](ops-detail-r-w.md#op-setSaveSchema)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `version` | int |  | 1 – 1000000, step 1 | **Version.** The save document's schema version (older saves are migrated on load). (required) |
| `slots` | int |  | 1 – 99, step 1 | **Slots.** Numbered save slots (engine limit 99). (required) |
| `migrations` | list of objects |  |  | **Migrations.** For each older version, the script function (ctx.saves.migration) that upgrades a document by one version. |
| `migrations[]` | object |  |  | **Migration.** One upgrade step. (rules: one migration per version; from < version) |
| `migrations[].from` | int |  | ≥ 1, step 1 | **From version.** The version it upgrades from (to from + 1; below the schema version). (required) |
| `migrations[].name` | string, 1–64 chars |  |  | **Function.** The name a script registers with ctx.saves.migration. (required) |
| `sections` | list of enum: `grid`, `materials`, `spawned`, `storage`, `environment`, `dialogue`, `components`, `world`, ≤ 8 items |  |  | **Included state.** Engine state every save includes: block cells, material values, spawned objects, script storage, the environment blend, dialogue variables and seen lines, objects' health, collectibles, patrols, hitboxes and where loose objects lie, and where the play stands (world: the loaded scenes and the player's place, which a load moves the game to). |
| `legacyWorld` | bool | `true` |  | **Always save the world.** Without world in the sections, false keeps no world in a save (the game restores scenes and its player itself); absent or true keeps the deprecated always-on world. |
| `thumbnail` | object |  |  | **Slot picture.** The size and format of a slot's picture of the view (absent: 256 × 144 JPEG). |
| `thumbnail.width` | int |  | 16 – 512, step 1 | **Width.** Pixels. (required) |
| `thumbnail.height` | int |  | 16 – 512, step 1 | **Height.** Pixels. (required) |
| `thumbnail.format` | enum: `jpeg`, `webp` |  |  | **Format.** JPEG or WebP. (required) |
| `thumbnail.quality` | number |  | 0.1 – 1, step 0.05 | **Quality.** Encoder quality. |
| `settings` | list of JSON: `SettingsField` ([SettingsField](types-p-s.md#type-settings-field)) |  |  | **Settings document.** The fields the game's settings screen writes (ctx.saves.setSetting): { key, type: bool\|number\|string\|enum, default, label?, min?, max?, values?, engine?: music\|sfx\|ui\|quality\|frameRateCap }. |

<a id="content-settings"></a>
## settings — Gameplay settings

Gravity, run speed, jump, slopes, and the engine settings (step rate, sound voices, music fade, animation blend).

- In every project: yes
- Written by: [`setSettings`](ops-detail-r-w.md#op-setSettings)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `gravity_y` | number | `-19.62` | -100 – -1, step 0.1, m/s² | **Gravity.** gravity_y (m/s^2). |
| `run_speed` | number | `4` | > 0, ≤ 50, step 0.1, m/s | **Run speed.** run_speed (m/s). |
| `jump_velocity` | number | `7` | 0 – 50, step 0.1, m/s | **Jump velocity.** jump_velocity (m/s). |
| `max_fall_speed` | number | `-30` | ≥ -100, < 0, step 0.1, m/s | **Max fall speed.** max_fall_speed (m/s). |
| `max_slope_climb_deg` | number | `45` | 0 – 89.9, step 0.1, deg | **Max slope climb.** max_slope_climb_deg (degrees). |
| `min_slope_slide_deg` | number | `30` | 0 – 89.9, step 0.1, deg | **Min slope slide.** min_slope_slide_deg (degrees). |
| `fixed_step_hz` | int (one of 60, 120, 240) | `120` | step 1, Hz | **Fixed step.** Simulation steps per second (60, 120 or 240). Timings in seconds keep their length; replays are recorded at one rate. |
| `bump_range_m` | number | `60` | 10 – 10000, step 5, m | **Bumping range.** How far from a player or a camera (metres along the ground) people, animals and loose objects still push each other. Farther away people walk through each other, an object that rolls on and on comes to a stop after a while, and neither costs anything, so a level can hold thousands of them. Raise it for a game that looks closely at what is far away (a telescope, a map from above). |
| `audio_voices` | int | `8` | 1 – 32, step 1, voices | **Sound voices.** How many sound effects play at once (a new one is dropped while all are busy; at most 32). |
| `music_fade_s` | number | `1` | 0 – 10, step 0.1, s | **Music fade.** Seconds a music change crossfades (0: cut). |
| `animation_crossfade_s` | number | `0.2` | 0 – 2, step 0.1, s | **Animation blend.** Seconds a model blends between its idle, run and airborne animations (animator transitions set their own). |
| `render_backend` | int (one of 1 = Auto (WebGPU, else WebGL 2), 2 = WebGPU, 3 = WebGL 2) | `1` | step 1 | **Renderer.** Which backend draws the game and the Scene view: WebGPU where the browser has it (else WebGL 2), WebGPU, or WebGL 2. WebGPU needs https or localhost. A page URL flag ?renderer=auto\|webgpu\|webgl2 overrides it. |
| `sim_thread` | int (one of 1 = Worker (off the main thread), 2 = Main thread) | `1` | step 1 | **Simulation thread.** Where the game simulation (physics, gameplay, scripts) runs in Play and the export: a worker (the page thread only draws and reads input) or the page's main thread. Results are identical. A page URL flag ?threads=off\|on overrides it. |
| `debug_console` | int (one of 0 = Off, 1 = On) | `0` | step 1 | **Debug console in export.** Whether an exported game has the debug console (the ` key: the project's debug commands). Play always has it. Leave it off for a release build. |
| `random_seed` | int | `0` | 0 – 4294967295, step 1 | **Random seed.** The seed of the scripts' random numbers (ctx.random) and of animators' random start times: the same seed gives the same numbers in every run, replay and export; change it to get a different, still repeatable, sequence (0 to 4294967295). |
| `depth_buffer` | int (one of 1 = Standard, 2 = Logarithmic (far vistas), 3 = Reversed Z (far vistas)) | `1` | step 1 | **Depth precision.** How depth is stored: standard, logarithmic or reversed Z. The last two keep close objects sharp while scenery kilometres away still draws in the right order (pair with a large camera far plane). Reversed Z needs WebGPU or a WebGL 2 browser with EXT_clip_control (else standard). |
| `instance_chunk_m` | number | `32` | 1 – 4096, step 0.1, m | **Instance chunk size.** Instance sets are culled in square chunks of about this size (m), each hidden when out of view. Smaller: finer culling (the draws stay one per mesh and level). A set can set its own. |
| `audio_spatial` | int (one of 0 = Automatic (side view: by distance to the player, else panned), 1 = By distance to the player (X), 2 = Panned (listener on the camera)) | `0` | step 1 | **Audio sources.** How audio sources are heard: by their X distance to the player (the side-view default, no panning) or through a panner with the listener on the active camera (the default otherwise: left/right panning and each source's distance model). Script sounds with a position are always panned. |
| `texture_budget_mb` | int |  | 1 – 65536, step 1, MiB | **Texture budget.** An upper bound on the GPU memory (MiB) for textures in Play and the export: the budget follows the machine (512 MiB on the smallest, more where it reports more memory) and never passes this. Streamed textures (large KTX2 textures; per texture in its import settings) load the detail their size on screen needs inside it; when it is full, the least-needed detail is dropped first. |
| `camera_fov_deg` | number | `60` | 1 – 179, step 0.1, deg | **Field of view.** The vertical field of view of every camera that does not set its own (and of the view while no camera is live). |
| `camera_near_m` | number | `0.1` | 0.001 – 100000, step 0.1, m | **Near plane.** Nothing closer than this is drawn, for every camera that does not set its own near plane. |
| `camera_far_m` | number | `100` | 0.01 – 10000000, step 0.1, m | **Far plane.** Nothing farther than this is drawn, for every camera that does not set its own far plane (beyond the near plane). Where a voxel world draws, the far plane is at least the detailed ground's reach (and its far field draws past it). |
| `import_extract_textures` | int (one of 0 = New models, 1 = Every model (older imports too)) | `0` | step 1 | **Extract model textures.** Which models have the images inside their files taken out into compressed (KTX2) texture assets they share: new imports only, or every model — older imports are then extracted where their GLB file is, and Problems lists any model still holding images. |
| `stats_overlay` | int (one of 0 = Off, 1 = Shown (F3 hides it), 2 = Hidden until F3) | `0` | step 1 | **Stats overlay.** A small box over the game with fps, frame, CPU and GPU times (average and worst), draw calls, triangles, texture memory against the budget, geometry, objects and the quality level, in Play and the export. F3 shows and hides it when on. Scripts read the same numbers in ctx.stats, UI documents in $flow.stats. |
| `hidden_step_hz` | int | `2` | 1 – 30, step 1, Hz | **Hidden page rate.** Frames a second the game runs while its page is hidden (another tab, minimised): it draws nothing but keeps stepping and reading its network connections. Each hidden frame catches up the game time since the last one, so the game keeps pace with real time while hidden; on return nothing is played out in a burst (1 to 30). |
| `frame_rate_cap` | int (one of 0 = None (the display's rate), 30 = 30 fps, 60 = 60 fps, 120 = 120 fps) | `0` | step 1 | **Frame-rate cap.** The most frames per second Play and the export draw (none: the display's rate). Game time is unaffected: the simulation keeps its fixed step. A player's settings field bound to frameRateCap, the UI action setSetting frameRateCap and scripts (ctx.display.setFrameRateCap) change it while the game runs; a page URL flag ?frameRateCap=30\|60\|120\|none overrides it. |
| `lod_bias` | number | `1` | 0.25 – 4, step 0.1, × | **LOD bias.** Scales where every model switches to its coarser levels and stops being drawn: 2 keeps each level twice as far, 0.5 switches at half the distance (cheaper). Each model sets its own switch points in its import settings. |
| `lod_hysteresis` | number | `0.1` | 0 – 0.5, step 0.1 | **LOD hysteresis.** A model switches back to its finer level only this share of the switch distance closer than where it switched, so one standing at a switch point does not flicker. |
| `ambient_occlusion` | int (one of 0 = Off, 1 = SSAO (fast, half resolution), 2 = GTAO (quality)) | `2` | step 1 | **Ambient occlusion.** The kind of ambient occlusion drawn where a scene's look turns it on (Post → Ambient occlusion). It darkens only the indirect light (ambient, sky and probe light) in creases and corners, never the sun or per-pixel lamps. SSAO is the fast one new projects start with; GTAO is darker and more exact, at about twice the cost, and what a project draws when it does not set this. A player's settings field bound to ambientOcclusion overrides it. |
| `render_scale` | number | `1` | 0.5 – 1, step 0.1, × | **Render scale.** The share of the screen's resolution Play and the export draw the 3D view at (0.5–1), upscaled to the screen with AMD FSR 1 (edge-adaptive upscaling and sharpening). 0.75 draws about half the pixels. The Scene view always draws at full resolution. A player's settings field bound to renderScale overrides it. No effect while sharp pixels are on. |
| `dynamic_resolution` | int (one of 0 = Off, 1 = On) | `0` | step 1 | **Dynamic resolution.** Lowers the render scale (down to 0.5) while the GPU takes longer than a frame (the frame-rate cap, else 60 fps) and raises it again, up to the render scale, when it has room. It changes slowly and waits longer after a change that did not hold, so it does not flicker. A player's settings field bound to dynamicResolution overrides it. No effect while sharp pixels are on. |
| `sharp_pixels` | int (one of 0 = Off, 1 = On) | `0` | step 1 | **Sharp pixels.** Draws every pixel at every quality level, for sprites and pixel art: full render scale, no temporal anti-aliasing and no dynamic resolution, whatever the project, the level or the player sets for those, and on a scaled display (125 %, 150 %) a whole number of the display's own pixels for each one drawn. The edges of the 3D world stay smooth; sprites are left as drawn. Low and Medium then draw 2.25 times the pixels, so check the frame rate on the slowest machine the game is for. A player's settings field bound to sharpPixels overrides it. |
| `occlusion_culling` | int (one of 0 = Off, 1 = Auto, 2 = On) | `1` | step 1 | **Occlusion culling.** Leaves out of the view what walls, hills and other solid objects hide (the picture stays the same). On: a depth pyramid on WebGPU; WebGL 2 culls nothing. Auto (unset): on only where a voxel far field draws; elsewhere turn it on where you measure a gain. Shadows always draw everything. A quality level may set its own; ?occlusion=off\|hiz pins a path. |
| `voxel_piece_seed` | int | `0` | 0 – 4294967295, step 1 | **Voxel detail seed.** Which of a voxel kit slot's meshes each edge, corner and roof-edge piece draws, and how it is jittered, follow this number and the piece's place in the world: every scene draws the same on every load. Change it for another arrangement of the same kit meshes. |
| `voxel_workers` | int | `12` | 1 – 12, step 1 | **Voxel workers.** The most background threads a page of the game uses to load and build its voxel worlds (Play and the export). Unset, the machine's threads less three, at most 12; this only lowers that, never raises it. The open worlds share them. |
| `see_through` | int (one of 0 = Off, 1 = On) | `0` | step 1 | **See-through.** What stands between the camera and a subject (the camera's target, or the objects a script names with ctx.camera.setSeeThrough) thins to a dither in a soft circle round it, so rooms and paths behind walls stay readable. Only what stands between the camera and the subject fades (and only above half the subject's height over its feet): walls behind or beside it and floors never do. Each virtual camera chooses it with its Occlusion; On makes it the choice of the cameras that make none (and builds the mask at load). Objects opt out with their See-through field. Scripts turn it on and off while the game runs; a page URL flag ?seethrough=on\|off overrides it. |
| `see_through_radius` | number | `0.2` | 0 – 1, step 0.05 | **See-through radius.** The circle's radius as a share of the view's height (never smaller than covers the subject's body). |
| `see_through_softness` | number | `0.4` | 0 – 1, step 0.05 | **See-through softness.** The share of the radius over which the circle's edge softens (0: a hard edge). |
| `see_through_max_fade` | number | `0.75` | 0 – 0.95, step 0.05 | **See-through max fade.** How far what is in front thins at most (up to 0.95): it stays a dither, never vanishes. |
| `see_through_depth_margin_m` | number | `0.25` | 0 – 100, step 0.05, m | **See-through depth margin.** Metres a placed model's surface must be nearer the camera than the subject's body, along its own view ray, to fade (a table the subject stands at stays solid); a voxel world's cells take none. |
| `see_through_fade_s` | number | `0.25` | 0 – 10, step 0.05, s | **See-through fade time.** Seconds the fade takes to ease in or out round a subject (0: at once). |
| `see_through_padding_m` | number | `0.3` | 0 – 10, step 0.05, m | **See-through padding.** Metres the space from the camera to the subject's body is widened by when the engine looks for what stands in front: a larger padding also fades pieces just beside that line. |

<a id="content-scenes"></a>
## scenes — Scenes

The project's scenes.

- In every project: yes
- Written by: [`createScene`](ops-detail-a-r.md#op-createScene), [`renameScene`](ops-detail-a-r.md#op-renameScene), [`deleteScene`](ops-detail-a-r.md#op-deleteScene)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `scenes` | list of objects, ≥ 1 items |  |  | **Scenes.** At least one scene. (required) |
| `scenes[].sceneId` | string, id, 1–64 chars |  |  | **Id.** The stable scene id. (required; written by a tool; format id) |
| `scenes[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the scene list. (required; format name) |

<a id="content-startScenes"></a>
## startScenes — Start scenes

The scenes loaded when the game starts (without a flow).

- In every project: yes
- Written by: [`setStartScenes`](ops-detail-r-w.md#op-setStartScenes)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `startScenes` | list of scene id, ≥ 1 items, distinct |  |  | **Start scenes.** At least one scene. (required) |

<a id="content-assets"></a>
## assets — Assets

Imported models, audio, textures and fonts (their versions are written by the importer).

- In every project: yes
- Written by: [`publishAsset`](ops-detail-a-r.md#op-publishAsset), [`setAssetOptions`](ops-detail-r-w.md#op-setAssetOptions), [`deleteAsset`](ops-detail-a-r.md#op-deleteAsset), [`deleteResources`](ops-detail-a-r.md#op-deleteResources), [`importAssets`](ops-detail-a-r.md#op-importAssets), [`updateAssets`](ops-detail-r-w.md#op-updateAssets), [`setLabels`](ops-detail-r-w.md#op-setLabels), [`setAddress`](ops-detail-r-w.md#op-setAddress)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `assets` | list of objects |  |  | **Assets.** The asset catalog. (required) |
| `assets[].assetId` | string, id, 1–64 chars |  |  | **Id.** The stable asset id. (required; written by a tool; format id) |
| `assets[].kind` | enum: `model`, `audio`, `texture`, `font` |  |  | **Kind.** Model, audio, texture or font. (required; written by a tool) |
| `assets[].displayName` | string, name, 1–128 chars |  |  | **Name.** Shown in the asset browser. (required; written by a tool; format name) |
| `assets[].currentVersion` | int |  | ≥ 1, step 1 | **Version.** The current version (the last). (required; written by a tool) |
| `assets[].versions` | list of JSON, ≥ 1 items |  |  | **Versions.** Every imported version (append-only, written by the importer). (required; written by a tool) |
| `assets[].vertexColors` | enum: `data`, `tint`, `trim` | `"data"` |  | **Vertex colours.** Data: COLOR_0 feeds shaders (wind weights). Tint: multiplies the colour. Trim data: authored for a trim sheet (R occlusion, B wetness), moved off COLOR_0 as it loads. (applies when `kind` is `model`; stored only when not the default) |
| `assets[].materials` | map materialSlot → material id, 1–32 entries |  |  | **Default materials.** Material slot → project material, for every placement. (applies when `kind` is `model`) |
| `assets[].extractTextures` | bool | `false` |  | **Extract textures.** Import setting: the file's images become texture assets the model draws with (they count and stream like any texture). Set when the model is imported or re-imported. (applies when `kind` is `model`; stored only when not the default; written by a tool) |
| `assets[].textures` | map key → asset id (texture), 1–64 entries |  |  | **Extracted textures.** The file's image index → the texture asset it was extracted into (written by the importer). (applies when `kind` is `model`) |
| `assets[].occluder` | enum: `auto`, `occ`, `none` | `"auto"` |  | **Occluder.** Import setting: what of the model hides what is behind it for occlusion culling. Auto: its _OCC nodes when it has any, else its opaque surfaces; occ: only its _OCC nodes; none: nothing. (applies when `kind` is `model`; stored only when not the default) |
| `assets[].clipsFor` | asset id (model) |  |  | **Clips for.** An animation-only file: its clips play on this model's rig. (applies when `kind` is `model`) |
| `assets[].partFor` | asset id (model) |  |  | **Part for.** A part (a chest, boots, a weapon) of this model's rig: worn in an object's Parts slots, bound to the rig's bones by name. Every bone of the part must be in the rig. (applies when `kind` is `model`) |
| `assets[].labels` | list of string, 1–64 chars, ≥ 1 items, distinct |  |  | **Labels.** Names a script may load the asset by, with every other asset carrying them (ascending; set with setLabels). (written by a tool) |
| `assets[].address` | string, 1–128 chars |  |  | **Address.** The one name a script may load the asset by (unique in the project; set with setAddress). (written by a tool) |

<a id="content-prefabs"></a>
## prefabs — Prefabs

Captured object groups placed as linked copies: a copy follows its prefab except what it overrides.

- In every project: yes
- Written by: [`createPrefab`](ops-detail-a-r.md#op-createPrefab), [`updatePrefab`](ops-detail-r-w.md#op-updatePrefab), [`instantiatePrefab`](ops-detail-a-r.md#op-instantiatePrefab), [`deletePrefab`](ops-detail-a-r.md#op-deletePrefab), [`createPrefabVariant`](ops-detail-a-r.md#op-createPrefabVariant), [`applyPrefabOverrides`](ops-detail-a-r.md#op-applyPrefabOverrides)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `prefabs` | list of objects |  |  | **Prefabs.** The project's prefabs (each its own file). (required) |
| `prefabs[].prefabId` | string, id, 1–64 chars |  |  | **Id.** The stable prefab id. (required; written by a tool; format id) |
| `prefabs[].displayName` | string, name, 1–128 chars |  |  | **Name.** Shown in the prefab list. (required; written by a tool; format name) |
| `prefabs[].createdRevision` | int |  | ≥ 0, step 1 | **Created at.** The project revision it was captured at. (required; written by a tool) |
| `prefabs[].updatedRevision` | int |  | ≥ 0, step 1 | **Updated at.** The revision its contents last changed at (updatePrefab, applyPrefabOverrides). (written by a tool) |
| `prefabs[].nextLocalNumber` | int |  | ≥ 1, step 1 | **Next part number.** The least number a new part's local id takes; a dropped part's id is never given to another part. (written by a tool) |
| `prefabs[].entityCount` | int |  | 1 – 1024, step 1 | **Objects.** How many objects it holds (derived). (required; written by a tool) |
| `prefabs[].depth` | int |  | ≥ 1, step 1 | **Depth.** Hierarchy depth (derived). (required; written by a tool) |
| `prefabs[].entities` | list of objects, 1–1024 items |  |  | **Objects.** 1–1024 objects, parents first. (required; written by a tool) |
| `prefabs[].entities[].localId` | string, id, 1–64 chars |  |  | **Local id.** The id inside the prefab. (required; written by a tool; format id) |
| `prefabs[].entities[].name` | string, name, 1–128 chars |  |  | **Name.** The object name. (written by a tool; format name) |
| `prefabs[].entities[].parentLocalId` | string, id, 1–64 chars |  |  | **Parent.** The parent inside the prefab (none: a root). (may be null; written by a tool; format id) |
| `prefabs[].entities[].tags` | int |  | 0 – 4294967295, step 1 | **Tags.** The tag bits each copy carries (a 32-bit mask). (written by a tool) |
| `prefabs[].entities[].components` | components (50 kinds) |  |  | **Components.** The prefab component vocabulary. (required; written by a tool; allowed: `transform`, `model`, `box`, `behavior`, `collider`, `controller`, `playerSpawn`, `light`, `surface`, `modelAnimation`, `materials`, `fogVolume`, `animator`, `mover`, `trigger`, `switch`, `health`, `audioSource`, `faceMovement`, `collectible`, `patrol`, `hitbox`, `climbVolume`, `gravity`, `netObject`, `netTransform`, `climbable`, `ledge`, `materialParams`, `effect`, `virtualCamera`, `cameraPath`, `blockFootprint`, `socketAttach`, `behaviorGroup`, `cameraRegion`, `probeVolume`, `spline`, `architecture`, `decal`, `windZone`, `interactor`, `voxelPortal`, `parts`, `sprite`, `physicsBody`, `viewAttach`, `characterBody`, `walker`, `senses`) |

<a id="content-behaviors"></a>
## behaviors — Behaviors

Published scripts and their declared properties.

- In every project: yes
- Written by: [`publishBehavior`](ops-detail-a-r.md#op-publishBehavior), [`deleteBehavior`](ops-detail-a-r.md#op-deleteBehavior)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `behaviors` | list of objects |  |  | **Behaviors.** The project's scripts (each its own file). (required) |
| `behaviors[].behaviorId` | string, id, 1–64 chars |  |  | **Id.** The stable behavior id. (required; written by a tool; format id) |
| `behaviors[].displayName` | string, name, 1–128 chars |  |  | **Name.** Shown in pickers. (required; format name) |
| `behaviors[].declaration` | object |  |  | **Declaration.** The properties objects set. (required) |
| `behaviors[].declaration.properties` | list of objects |  |  | **Properties.** The declared properties (none or more; the declaration is at most 32768 bytes). (required) |
| `behaviors[].declaration.properties[]` | object |  |  | **Property.** A property the script declares (shown per object). (rules: min ≤ max; the default fits the type and its limits.) |
| `behaviors[].declaration.properties[].key` | string, identifier, 1–64 chars |  |  | **Key.** The property key the script reads (a lowercase letter, then lowercase letters, digits or _). (required; format identifier) |
| `behaviors[].declaration.properties[].label` | string, 1–64 chars |  |  | **Label.** Shown in the Inspector. (required) |
| `behaviors[].declaration.properties[].type` | enum: `number`, `boolean`, `string`, `enum`, `vec3`, `entityRef`, `assetRef` | `"number"` |  | **Type.** The value type. (required; choices: `number` = Number, `boolean` = Boolean, `string` = String, `enum` = Enum, `vec3` = Vector, `entityRef` = Object, `assetRef` = Asset) |
| `behaviors[].declaration.properties[].default` | JSON (typed by propertyType) |  |  | **Default.** The value when an object sets none (of the declared type). (required) |
| `behaviors[].declaration.properties[].min` | number |  | -1000000000000 – 1000000000000 | **Min.** Smallest number. (applies when `type` is `number`) |
| `behaviors[].declaration.properties[].max` | number |  | -1000000000000 – 1000000000000 | **Max.** Largest number. (applies when `type` is `number`) |
| `behaviors[].declaration.properties[].step` | number |  | > 0, ≤ 1000000 | **Step.** Increment of the number field. (applies when `type` is `number`) |
| `behaviors[].declaration.properties[].maxLength` | int | `256` | 1 – 1024, step 1 | **Max length.** Longest string (default 256). (applies when `type` is `string`) |
| `behaviors[].declaration.properties[].values` | list of string, 1–64 chars, 1–32 items, distinct |  |  | **Values.** 1–32 choices. (required; applies when `type` is `enum`) |
| `behaviors[].declaration.properties[].bounds` | object |  |  | **Bounds.** Per-axis limits of a vector. (applies when `type` is `vec3`; rules: min ≤ max per axis) |
| `behaviors[].declaration.properties[].bounds.min` | vec3 [x, y, z] |  | -1000000 – 1000000 | **Min.** Smallest per axis. (required) |
| `behaviors[].declaration.properties[].bounds.max` | vec3 [x, y, z] |  | -1000000 – 1000000 | **Max.** Largest per axis. (required) |
| `behaviors[].declaration.properties[].visibility` | enum: `public`, `private` | `"public"` |  | **Visibility.** Public: shown in the Inspector of every object with this script and set per object. Private: not shown, not settable; the script reads the default. |
| `behaviors[].declaration.properties[].group` | string, 1–64 chars |  |  | **Group.** The Inspector section the property is listed in. |
| `behaviors[].declaration.properties[].header` | string, 1–64 chars |  |  | **Header.** A heading shown above the property in the Inspector. |
| `behaviors[].declaration.properties[].tooltip` | string, 1–256 chars |  |  | **Tooltip.** The help shown when hovering the property. |
| `behaviors[].source` | JSON |  |  | **Source.** The compiled source record (written by the behavior build; none: declaration only). (required; may be null; written by a tool) |
| `behaviors[].publishedRevision` | int |  | ≥ 0, step 1 | **Published at.** The project revision it was published at. (required; written by a tool) |
