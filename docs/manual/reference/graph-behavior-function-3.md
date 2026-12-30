# Graph: Script function (part 3, from Senses)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Script function node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

<a id="graph-behavior-function--senses"></a>
## Senses

- [Whom somebody has noticed](graph-behavior-5.md#node-behavior--api-senses-best) (`api.senses.best`, as in `behavior`): Whom somebody has on their mind most (null: nobody): the nearest of those it sees and has noticed, else whom it noticed and saw or heard last, else whom it is surest of. An empty entity means this object.
- [What somebody knows of another](graph-behavior-5.md#node-behavior--api-senses-of) (`api.senses.of`, as in `behavior`): What somebody knows of one other (null: nothing). An empty entity means this object.
- [Make a noise](graph-behavior-5.md#node-behavior--api-senses-noise) (`api.senses.noise`, as in `behavior`): Somebody or something makes a noise at a point (world metres), which carries `reach` metres: who has the component and is nearer hears it, one with sharp ears from further away. Walls take half of that, unless one sees where it comes from. `name` says what it was (at most 64 characters), `from` who made it: whoever looks out for them knows then where they are, without being sure.
- [Tell of somebody](graph-behavior-5.md#node-behavior--api-senses-tell) (`api.senses.tell`, as in `behavior`): Somebody is told of somebody: where they are (their place now when `at` is absent), and how sure that is (0 to 1, default 1). A guard who has noticed somebody tells the others. An empty entity means this object.
- [Forget somebody](graph-behavior-6.md#node-behavior--api-senses-forget) (`api.senses.forget`, as in `behavior`): Somebody forgets somebody, or everybody. No event tells of it. An empty entity means this object.
- [Look at a point](graph-behavior-6.md#node-behavior--api-senses-look) (`api.senses.look`, as in `behavior`): Somebody looks at a point (world metres), as far as they turn their head (75° to each side), until they are told to look at another one; without a point they look where they face again. Their model does not turn its head by itself: an animator's look-at does. An empty entity means this object.
- [Be as tall as](graph-behavior-6.md#node-behavior--api-senses-crouch) (`api.senses.crouch`, as in `behavior`): Any object, with the component or not, is so tall just now (m; without a height as tall as its body again): who crouches or lies shows less of themselves, and sees from lower down. A player's height is known by itself. An empty entity means this object.
- [Be easy to notice](graph-behavior-6.md#node-behavior--api-senses-visible) (`api.senses.visible`, as in `behavior`): How easily any object is noticed (0 to 10, 1 at first): in the dark or in a bush less, in a bright light more. At 0 nobody sees it. An empty entity means this object.

<a id="graph-behavior-function--camera"></a>
## Camera

- [Activate camera](graph-behavior-6.md#node-behavior--api-camera-activate) (`api.camera.activate`, as in `behavior`): Enable a virtual camera and bring it in front of the cameras of its priority (it goes live unless a higher priority is enabled). `false` when there is no such camera.
- [Deactivate camera](graph-behavior-6.md#node-behavior--api-camera-deactivate) (`api.camera.deactivate`, as in `behavior`): Disable a virtual camera (the view blends to the next one, or to the default pose when none is left).
- [Set camera priority](graph-behavior-6.md#node-behavior--api-camera-set-priority) (`api.camera.setPriority`, as in `behavior`): Set a camera's priority (−1000–1000; the enabled camera with the highest is live).
- [Set camera target](graph-behavior-6.md#node-behavior--api-camera-set-target) (`api.camera.setTarget`, as in `behavior`): Point a camera at another target entity ('' for none). An empty entity means this object.
- [Set camera rig](graph-behavior-6.md#node-behavior--api-camera-set) (`api.camera.set`, as in `behavior`): Set a camera's rig values (each optional): distance, yaw, pitch (kept within its pitch limits), progress and railSpeed of a rail camera, field of view, letterbox, the orbit point, the target offset, how fast it turns (rotateSpeed: degrees a second at full input; pointerSpeed: degrees for 100 pixels of mouse movement), and a first person camera's lean (−1 left to 1 right; null gives it back to its
- [Turn camera](graph-behavior-6.md#node-behavior--api-camera-turn) (`api.camera.turn`, as in `behavior`): Turn a camera by whole steps (an orbit-a-point camera: its turn step; positive turns left).
- [Shake camera](graph-behavior-6.md#node-behavior--api-camera-shake) (`api.camera.shake`, as in `behavior`): Shake the view: up to `amplitude` metres (and `rotation` degrees), `frequency` times a second (default 8), fading out over `seconds`. Seeded: the same run shakes the same way (`seed` picks another pattern).
- [Kick camera](graph-behavior-6.md#node-behavior--api-camera-kick) (`api.camera.kick`, as in `behavior`): Kick the view and let it swing back within `seconds` (default 0.3): a shot's recoil, a blow. `up`, `side` (to the right) and `roll` (tilted to the right) are degrees at its height, an eighth of the way in. Kicks add up. What a script aims through the view (`screenToRay`) goes where the kicked view looks. For a recoil the player has to pull back down, turn the camera itself too (`set` its pitch). `
- [Set see-through](graph-behavior-6.md#node-behavior--api-camera-set-see-through) (`api.camera.setSeeThrough`, as in `behavior`): Change see-through (each field optional; the rest stay as the project or an earlier call set them): what stands between the camera and a subject thins to a dither in a soft circle round it. Whether it is on is the live camera's choice (its occlusion mode) until a call names `enabled`, which then holds over every camera; `enabled: null` gives it back to the cameras. `subjects` are entity ids (as ma
- [Live camera](graph-behavior-6.md#node-behavior--api-camera-live) (`api.camera.live`, as in `behavior`): The live virtual camera, or null while none is (the view holds the default pose).
- [Camera blending](graph-behavior-6.md#node-behavior--api-camera-blending) (`api.camera.blending`, as in `behavior`): A blend between two cameras is in progress.
- [Camera state](graph-behavior-6.md#node-behavior--api-camera-get) (`api.camera.get`, as in `behavior`): A virtual camera's live rig values, or null when there is no such camera.
- [World to screen](graph-behavior-6.md#node-behavior--api-camera-world-to-screen) (`api.camera.worldToScreen`, as in `behavior`): Where a world point appears on screen (x, y 0–1 from the top left), how far in front of the camera it is, and whether it is in view.
- [Screen to ray](graph-behavior-6.md#node-behavior--api-camera-screen-to-ray) (`api.camera.screenToRay`, as in `behavior`): The ray from the camera through a screen point (x, y 0–1 from the top left): its origin and unit direction.

<a id="graph-behavior-function--sockets"></a>
## Sockets

- [Attach to socket](graph-behavior-6.md#node-behavior--api-sockets-attach) (`api.sockets.attach`, as in `behavior`): Attach an object to a node of the target's model, with an optional offset in the node's space (position [x, y, z], rotation quaternion [x, y, z, w], scale [x, y, z]). Without a target the object's own Socket component is used. False (and a warning in the play log) when refused: an unknown object, target or node, a loop, or a physics body. An empty entity means this object.
- [Detach from socket](graph-behavior-6.md#node-behavior--api-sockets-detach) (`api.sockets.detach`, as in `behavior`): Detach an object from its socket: it stays where the node left it (keepWorld, the default) or snaps back to its transform from before the attach. False when it was not attached. An empty entity means this object.
- [Socket of](graph-behavior-6.md#node-behavior--api-sockets-attached-to) (`api.sockets.attachedTo`, as in `behavior`): The socket an object rides on (the target object and the node's name), or null. An empty entity means this object.
- [Node pose](graph-behavior-6.md#node-behavior--api-sockets-node-pose) (`api.sockets.nodePose`, as in `behavior`): A node's world position and rotation now (the target's model posed by its animator), or null when the target, its model or the node is missing — e.g. where a muzzle or a hand is.

<a id="graph-behavior-function--materials"></a>
## Materials

- [Set material parameter](graph-behavior-6.md#node-behavior--api-materials-set) (`api.materials.set`, as in `behavior`): Set a parameter on one object: a number (float), 2–4 numbers (vec2–4), "#rrggbb" (colour) or a texture asset id of the game ("" for none). Other objects wearing the material keep their values. False when refused. An empty entity means this object.
- [Material parameter](graph-behavior-6.md#node-behavior--api-materials-get) (`api.materials.get`, as in `behavior`): A parameter's value on an object now: what a script set, else the object's authored override, else the material's default (null: no such parameter, or a data parameter). An empty entity means this object.
- [Reset material parameter](graph-behavior-6.md#node-behavior--api-materials-reset) (`api.materials.reset`, as in `behavior`): Put a parameter (or, without one, every parameter scripts set) of an object back to its authored value; a data parameter back to its starting cells. An empty entity means this object.
- [Write material data](graph-behavior-6.md#node-behavior--api-materials-set-data) (`api.materials.setData`, as in `behavior`): Write a rectangle of cells of a data parameter: x, y, width, height in cells (cell [0, 0] sits at UV (0, 0)); bytes = RGBA 0–255 per cell, row by row from y (width × height × 4 numbers). False when refused (outside the grid, wrong length). An empty entity means this object.
- [Material data cell](graph-behavior-6.md#node-behavior--api-materials-get-data) (`api.materials.getData`, as in `behavior`): One cell of a data parameter on an object as [r, g, b, a] (0–255), or null (no such parameter or cell). An empty entity means this object.

<a id="graph-behavior-function--parts"></a>
## Parts

- [Wear part](graph-behavior-6.md#node-behavior--api-parts-set) (`api.parts.set`, as in `behavior`): Wear a part in a slot of an object (its model is the rig; the part's "Part for" names that model). True when accepted (`get` reads it back at once); false and a warning in the play log when refused: an unknown object, an object without a model, a slot name that is not an identifier (or past the slots an object may have), or an asset that is not a part of this rig. An empty entity means this object.
- [Take off part](graph-behavior-6.md#node-behavior--api-parts-clear) (`api.parts.clear`, as in `behavior`): Empty a slot (the object wears nothing there). False and a warning in the play log for an unknown object, an object without a model or a bad slot name. An empty entity means this object.
- [Part worn](graph-behavior-6.md#node-behavior--api-parts-get) (`api.parts.get`, as in `behavior`): The part worn in a slot now (what was last set, loaded or not), or null when the slot is empty or the object unknown. An empty entity means this object.

<a id="graph-behavior-function--saves"></a>
## Saves

- [Save version](graph-behavior-6.md#node-behavior--api-saves-version) (`api.saves.version`, as in `behavior`): The save document's schema version (0: the project declares no save schema).
- [Save slot count](graph-behavior-6.md#node-behavior--api-saves-slot-count) (`api.saves.slotCount`, as in `behavior`): How many slots the game offers.
- [Write save document](graph-behavior-6.md#node-behavior--api-saves-write) (`api.saves.write`, as in `behavior`): Replace the project's save document (any JSON value); false when it is not JSON or larger than 1 MiB.
- [Save document](graph-behavior-6.md#node-behavior--api-saves-read) (`api.saves.read`, as in `behavior`): The project's save document (a copy; null before one is written or loaded).
- [Save to slot](graph-behavior-6.md#node-behavior--api-saves-save) (`api.saves.save`, as in `behavior`): Save to a slot at the end of this step (the document and the engine sections of the schema); the outcome arrives in `results()`. `meta.meta`: the game's own fields for the slot card (names → texts; the record at most 4 KiB as JSON). False for a slot the game does not have or a meta that does not fit.
- [Load slot](graph-behavior-6.md#node-behavior--api-saves-load) (`api.saves.load`, as in `behavior`): Load a slot: when storage answers, the document is migrated and restored at the end of that step (the outcome in `results()`).
- [Delete slot](graph-behavior-6.md#node-behavior--api-saves-delete) (`api.saves.delete`, as in `behavior`): Delete a slot (the outcome in `results()`).
- [Save slots](graph-behavior-6.md#node-behavior--api-saves-slots) (`api.saves.slots`, as in `behavior`): The used slots with what they show (title, chapter, location, play time, when, picture, the game's own `meta` fields).
- [Save slots ready](graph-behavior-6.md#node-behavior--api-saves-ready) (`api.saves.ready`, as in `behavior`): Whether the slot list has arrived from storage (it is empty before).
- [Save results](graph-behavior-6.md#node-behavior--api-saves-results) (`api.saves.results`, as in `behavior`): The outcomes that arrived this step (saves, loads and deletes).
- [Save storage](graph-behavior-6.md#node-behavior--api-saves-storage) (`api.saves.storage`, as in `behavior`): The player's storage: whether the browser keeps the game's saves under disk pressure (`persisted`, asked for at the first save) and the site's `usage` and `quota` in bytes; null where the browser does not say.
- [Play time](graph-behavior-6.md#node-behavior--api-saves-play-seconds) (`api.saves.playSeconds`, as in `behavior`): Play time in seconds (restored with a loaded save).
- [Setting](graph-behavior-6.md#node-behavior--api-saves-setting) (`api.saves.setting`, as in `behavior`): A value of the project settings document (its default until the player changes it).
- [Settings document](graph-behavior-6.md#node-behavior--api-saves-settings) (`api.saves.settings`, as in `behavior`): The whole project settings document (a copy).
- [Set setting](graph-behavior-6.md#node-behavior--api-saves-set-setting) (`api.saves.setSetting`, as in `behavior`): Change a value of the project settings document (kept in the player's browser; an engine setting it drives — volume, quality — applies at once). False when the key is unknown or the value does not fit.

<a id="graph-behavior-function--assets"></a>
## Assets

- [Load assets](graph-behavior-6.md#node-behavior--api-assets-load) (`api.assets.load`, as in `behavior`): Start loading the asset or resource with this id or address, or every one with this label. Returns the handle (0 when the key is not an id, an address or a label). The state is 'loading' until the assets are ready, a later step.
- [Release assets](graph-behavior-6.md#node-behavior--api-assets-release) (`api.assets.release`, as in `behavior`): Let go of what a handle loaded (a handle still loading is let go once it arrives). False for an unknown or released handle.
- [Assets state](graph-behavior-6.md#node-behavior--api-assets-state) (`api.assets.state`, as in `behavior`): A handle's state: 'loading', 'ready', 'failed', or null for an unknown or released handle.
- [Assets ready](graph-behavior-6.md#node-behavior--api-assets-ready) (`api.assets.ready`, as in `behavior`): True once a handle's assets are loaded.
- [Assets error](graph-behavior-6.md#node-behavior--api-assets-error) (`api.assets.error`, as in `behavior`): Why a failed handle failed ('' otherwise).

<a id="graph-behavior-function--players"></a>
## Players

- [Player count](graph-behavior-6.md#node-behavior--api-players-count) (`api.players.count`, as in `behavior`): How many are in the game now.
- [Most players](graph-behavior-6.md#node-behavior--api-players-max) (`api.players.max`, as in `behavior`): The most players the game takes (the project's Players settings; 1 without them).
- [Player](graph-behavior-6.md#node-behavior--api-players-get) (`api.players.get`, as in `behavior`): The player with this number, or null while nobody has it.
- [Player of object](graph-behavior-6.md#node-behavior--api-players-of) (`api.players.of`, as in `behavior`): The player who drives an object, or whose character it hangs under, or null. An empty entity means this object.
- [Nearest player](graph-behavior-6.md#node-behavior--api-players-nearest) (`api.players.nearest`, as in `behavior`): The player whose character is nearest to a place (`[x, y, z]`), or null while nobody has one.
- [Join player](graph-behavior-6.md#node-behavior--api-players-join) (`api.players.join`, as in `behavior`): Another player joins at this machine, at the start of the next step: they get the character placed for their number or a copy of the project's character prefab, and the first gamepad nobody plays with that they press. Their number, or 0 when nobody can join (the machine or the game is full; the play log says so).
- [Remove player](graph-behavior-6.md#node-behavior--api-players-leave) (`api.players.leave`, as in `behavior`): A player leaves, at the start of the next step (false: nobody has that number).
- [Drive object](graph-behavior-6.md#node-behavior--api-players-drive) (`api.players.drive`, as in `behavior`): A player drives this object from the next step on (a vehicle, another character), or none (null); false: nobody has that number. A script on the object then reads that player's input, and a camera that follows a player follows it. An empty entity means this object.

<a id="graph-behavior-function--online"></a>
## Online

- [Online state](graph-behavior-6.md#node-behavior--api-online-state) (`api.online.state`, as in `behavior`): How this machine plays: `alone` (no server), `server` (it runs the game and nobody plays at it), `connecting`, `loading`, `in` (it plays on a server) or `lost` (the connection is gone and tried again).
- [Server](graph-behavior-6.md#node-behavior--api-online-server) (`api.online.server`, as in `behavior`): The server's name and its words to whoever joins (null while on none).
- [Ping](graph-behavior-6.md#node-behavior--api-online-ping) (`api.online.ping`, as in `behavior`): The way to the server and back, in milliseconds (null while not on one).
- [Why online ended](graph-behavior-6.md#node-behavior--api-online-ended) (`api.online.ended`, as in `behavior`): Why the last game online ended, or could not be joined (null: it did not, or the player left): a short word and a sentence for the player.
- [Game option](graph-behavior-6.md#node-behavior--api-online-option) (`api.online.option`, as in `behavior`): The value of one of the game's options, as whoever runs the server set it (alone: its default; null: there is no such option).
- [Join server](graph-behavior-6.md#node-behavior--api-online-join) (`api.online.join`, as in `behavior`): Join a server by its address (`192.168.1.20`, `play.example.com:27750`): this machine's game starts over as the server's. False: it cannot be tried.
- [Leave server](graph-behavior-6.md#node-behavior--api-online-leave) (`api.online.leave`, as in `behavior`): Leave the server: the game is this machine's own again, from its start. Whoever hosts closes the game for everybody.
- [Can host](graph-behavior-6.md#node-behavior--api-online-can-host) (`api.online.canHost`, as in `behavior`): This game can host others (a desktop build; a page in a browser cannot).
- [Host game](graph-behavior-7.md#node-behavior--api-online-host) (`api.online.host`, as in `behavior`): Host this game on the network and join it. False: this machine cannot.
- [Hosted game](graph-behavior-7.md#node-behavior--api-online-hosted) (`api.online.hosted`, as in `behavior`): The game this machine hosts (null: none).
- [Look for games](graph-behavior-7.md#node-behavior--api-online-find) (`api.online.find`, as in `behavior`): Look for games on the local network, or stop looking; `games` has what was found. False: this machine cannot.
- [Show to player](graph-behavior-7.md#node-behavior--api-online-show-to) (`api.online.showTo`, as in `behavior`): What this script puts on the screen or plays from here on, until its next step, is for this player's machine only (0: for whoever it is for anyway): `showTo(event.player)`, then `ctx.ui.show('shop')`. Where several play at that machine, the interface's values, the documents each of them has and the camera are this player's alone. False: nobody has that number, and it is for nobody. In a game on on

<a id="graph-behavior-function--ui"></a>
## UI

- [Set UI value](graph-behavior-7.md#node-behavior--api-ui-set) (`api.ui.set`, as in `behavior`): Publish a value at a view-model path ("hud.hp", "party.0.name"): a number, text (≤ 1024), true/false, null, a list (≤ 256) or an object (≤ 64 keys). `false` for a bad path or value, or past the view model's 64 KiB.
- [UI value](graph-behavior-7.md#node-behavior--api-ui-get) (`api.ui.get`, as in `behavior`): The published value at a path (null when there is none).
- [Clear UI value](graph-behavior-7.md#node-behavior--api-ui-clear) (`api.ui.clear`, as in `behavior`): Remove a path from the view model (`false` when it was not there).
- [Show UI](graph-behavior-7.md#node-behavior--api-ui-show) (`api.ui.show`, as in `behavior`): Show a UI document (on top of its layer; `layer` and `modal` override the document's). `false` when there is no such document.
- [Hide UI](graph-behavior-7.md#node-behavior--api-ui-hide) (`api.ui.hide`, as in `behavior`): Hide a shown UI document (`false` when it was not shown).
- [UI shown](graph-behavior-7.md#node-behavior--api-ui-is-shown) (`api.ui.isShown`, as in `behavior`): The document is shown.
- [Play UI tween](graph-behavior-7.md#node-behavior--api-ui-play) (`api.ui.play`, as in `behavior`): Play a tween of a document (on a widget, or the whole document). Presentation only.
- [Focus UI widget](graph-behavior-7.md#node-behavior--api-ui-focus) (`api.ui.focus`, as in `behavior`): Move the keyboard/gamepad focus to a widget of a shown document; `index` names the list item the widget is in (absent: the first such widget). `false` for an unknown document, a bad widget id or index.
- [Set UI input text](graph-behavior-7.md#node-behavior--api-ui-set-text) (`api.ui.setText`, as in `behavior`): Set a text input's text (cut to its `maxLength`), shown at once, while the field is being typed in too (the caret goes to the end); it raises no change event. `index` names the list item the input is in. A password takes only `''` (clearing it). `false` for an unknown document, a bad widget id or index, or a text longer than 256 characters. Presentation only: not in the digest, and a replay sets i
- [UI view](graph-behavior-7.md#node-behavior--api-ui-view) (`api.ui.view`, as in `behavior`): The view the UI is drawn over: its size in CSS px, its aspect (width / height) and the device pixels per CSS px. Read from the page each frame (not simulation state: a replay in another window reads that window's); 1280 × 720 at 1 until the page reported it.
- [UI events](graph-behavior-7.md#node-behavior--api-ui-events) (`api.ui.events`, as in `behavior`): The UI events of this step (clicks, submits, an input's changes, cancels and keys, drags and drops, focus changes, shows and hides), in order. One of a player's own document has their number as `player`; the scripts of the other players' characters do not get it.
- [UI event](graph-behavior-7.md#node-behavior--api-ui-event) (`api.ui.event`, as in `behavior`): The first UI event of this step with this name (a button's or an input's event), or null.

<a id="graph-behavior-function--stats"></a>
## Stats

- [Stats fps](graph-behavior-7.md#node-behavior--api-stats-fps) (`api.stats.fps`, as in `behavior`): Frames drawn per second over the window.
- [Stats frame ms](graph-behavior-7.md#node-behavior--api-stats-frame-ms) (`api.stats.frameMs`, as in `behavior`): The time from one frame to the next (ms).
- [Stats cpu ms](graph-behavior-7.md#node-behavior--api-stats-cpu-ms) (`api.stats.cpuMs`, as in `behavior`): The page thread's work per frame (ms): the simulation's steps when it runs on the page, the frame's host work and the draw calls' submission.
- [Stats gpu ms](graph-behavior-7.md#node-behavior--api-stats-gpu-ms) (`api.stats.gpuMs`, as in `behavior`): The GPU's time per frame (ms) from timestamp queries; null where the browser or GPU has none (not measured).
- [Stats draw calls](graph-behavior-7.md#node-behavior--api-stats-draw-calls) (`api.stats.drawCalls`, as in `behavior`): Draw calls of the last frame.
- [Stats triangles](graph-behavior-7.md#node-behavior--api-stats-triangles) (`api.stats.triangles`, as in `behavior`): Triangles of the last frame.
- [Stats texture bytes](graph-behavior-7.md#node-behavior--api-stats-texture-bytes) (`api.stats.textureBytes`, as in `behavior`): Texture bytes resident on the GPU (streamed and fixed, images inside models included).
- [Stats texture budget bytes](graph-behavior-7.md#node-behavior--api-stats-texture-budget-bytes) (`api.stats.textureBudgetBytes`, as in `behavior`): The texture budget (bytes): the machine's, under the setting texture_budget_mb where set (an upper bound).
- [Stats geometry bytes](graph-behavior-7.md#node-behavior--api-stats-geometry-bytes) (`api.stats.geometryBytes`, as in `behavior`): Geometry bytes of the loaded models.
- [Stats entities](graph-behavior-7.md#node-behavior--api-stats-entities) (`api.stats.entities`, as in `behavior`): Objects in the simulation.
- [Stats quality](graph-behavior-7.md#node-behavior--api-stats-quality) (`api.stats.quality`, as in `behavior`): The quality level drawn: its id ("low", "medium", "high", or one of the project's own levels).
- [Stats frame rate cap](graph-behavior-7.md#node-behavior--api-stats-frame-rate-cap) (`api.stats.frameRateCap`, as in `behavior`): The frame-rate cap the page draws under (30, 60 or 120 fps), or null for none (the display's rate).
- [Stats occlusion](graph-behavior-7.md#node-behavior--api-stats-occlusion) (`api.stats.occlusion`, as in `behavior`): Occlusion culling in the last frame (the project's occlusion_culling setting, its quality level's).
- [Stats lighting](graph-behavior-7.md#node-behavior--api-stats-lighting) (`api.stats.lighting`, as in `behavior`): The lighting drawn: its tier, live or saved, settled (reported again as soon as it changes).
- [Stats prepared](graph-behavior-7.md#node-behavior--api-stats-prepared) (`api.stats.prepared`, as in `behavior`): How far the shaders the page builds ahead have come: a loading or title screen can show a bar of `done` over `total` and let the player go on before it is full; the rest are then built while the game runs, one now and then, each perhaps a late frame.
- [Stats shaders](graph-behavior-7.md#node-behavior--api-stats-shaders) (`api.stats.shaders`, as in `behavior`): How far the compile a script asked for is (`ctx.app.compileShaders()`): a start menu waits for `ready`.
- [Stats window ms](graph-behavior-7.md#node-behavior--api-stats-window-ms) (`api.stats.windowMs`, as in `behavior`): The window the times are measured over (ms).
- [Stats audio](graph-behavior-7.md#node-behavior--api-stats-audio) (`api.stats.audio`, as in `behavior`): Whether the page's sound is on (reported again as soon as it changes): `locked` until the browser lets it start (an editor's Play starts it at once; an exported page opened cold needs the player's first click, tap or key), `unlocked` once it plays, `blocked` when the browser refused it or there is no output device, `unsupported` without Web Audio. A title screen can say "press any key" while it is

<a id="graph-behavior-function--display"></a>
## Display

- [Frame-rate cap](graph-behavior-7.md#node-behavior--api-display-frame-rate-cap) (`api.display.frameRateCap`, as in `behavior`): The cap in frames per second (30, 60 or 120), or null for none (the display's rate).
- [Set frame-rate cap](graph-behavior-7.md#node-behavior--api-display-set-frame-rate-cap) (`api.display.setFrameRateCap`, as in `behavior`): Cap the frame rate at 30, 60 or 120 fps, or null (or 0) for none (the display's rate); false for any other value (nothing changes).

<a id="graph-behavior-function--system"></a>
## System

- [Browser](graph-behavior-7.md#node-behavior--api-system-browser) (`api.system.browser`, as in `behavior`): `'Chrome'`, `'Firefox'`, `'Safari'`, `'Edge'`, `'desktop'` (the desktop build) or `'other'`.
- [Operating system](graph-behavior-7.md#node-behavior--api-system-os) (`api.system.os`, as in `behavior`): `'Windows'`, `'macOS'`, `'Linux'`, `'Android'`, `'iOS'` or `'other'`.

<a id="graph-behavior-function--app"></a>
## App

- [Can quit](graph-behavior-7.md#node-behavior--api-app-can-quit) (`api.app.canQuit`, as in `behavior`): True only on a desktop build outside Play.
- [Compile all shaders](graph-behavior-7.md#node-behavior--api-app-compile-shaders) (`api.app.compileShaders`, as in `behavior`): Compile every shader of the game now, for the quality level drawn, instead of each when it is first seen: for a title or loading screen. The page works through the list its export ships (and what this machine met beyond it in earlier runs), on the browser's own threads; `ctx.stats.shaders` says how far it is, exactly. Asked once, it also covers a quality level chosen later. In the editor's Play th

<a id="graph-behavior-function--lighting"></a>
## Lighting

- [Lighting tier](graph-behavior-7.md#node-behavior--api-lighting-tier) (`api.lighting.tier`, as in `behavior`): The lighting tier: 'low' (saved light only, always on WebGL 2), 'medium' or 'high' (live).
- [Lighting live](graph-behavior-7.md#node-behavior--api-lighting-live) (`api.lighting.live`, as in `behavior`): The static surfaces' light is computed live on this device.
- [Lighting settled](graph-behavior-7.md#node-behavior--api-lighting-settled) (`api.lighting.settled`, as in `behavior`): The lighting has caught up (live: nothing left to light again; saved: the saved light read).
- [Lighting just settled](graph-behavior-7.md#node-behavior--api-lighting-just-settled) (`api.lighting.justSettled`, as in `behavior`): True in the first step after the lighting settled (the event: a loading screen may lift then); false in every other step.

<a id="graph-behavior-function--dialogue"></a>
## Dialogue

- [Start dialogue](graph-behavior-7.md#node-behavior--api-dialogue-start) (`api.dialogue.start`, as in `behavior`): Start a conversation (at its Start, a named entry, or any node); bindings are values its lines and conditions read as $name. Returns the conversation number, or 0 (unknown dialogue, entry or node, or one is running).
- [Stop dialogue](graph-behavior-7.md#node-behavior--api-dialogue-stop) (`api.dialogue.stop`, as in `behavior`): End the running conversation.
- [Dialogue running](graph-behavior-7.md#node-behavior--api-dialogue-is-running) (`api.dialogue.isRunning`, as in `behavior`): A conversation is running (this one, when given).
- [Dialogue state](graph-behavior-7.md#node-behavior--api-dialogue-current) (`api.dialogue.current`, as in `behavior`): The conversation now (null when none).
- [Advance dialogue](graph-behavior-7.md#node-behavior--api-dialogue-advance) (`api.dialogue.advance`, as in `behavior`): Advance: reveal the rest of the line, or go on after it.
- [Choose option](graph-behavior-7.md#node-behavior--api-dialogue-choose) (`api.dialogue.choose`, as in `behavior`): Pick an option of the choice shown (0 = the first shown).
- [Resume dialogue](graph-behavior-7.md#node-behavior--api-dialogue-resume) (`api.dialogue.resume`, as in `behavior`): Continue after a Signal node that waits.
- [Set dialogue skip](graph-behavior-7.md#node-behavior--api-dialogue-set-skip) (`api.dialogue.setSkip`, as in `behavior`): Skip lines already seen (until an unseen line or a choice).
- [Set dialogue auto](graph-behavior-7.md#node-behavior--api-dialogue-set-auto) (`api.dialogue.setAuto`, as in `behavior`): The player's auto-advance (null: the project's setting).
- [Set text speed](graph-behavior-7.md#node-behavior--api-dialogue-set-text-speed) (`api.dialogue.setTextSpeed`, as in `behavior`): The player's text speed in characters per second (0: whole lines at once; null: the project's setting).
- [Dialogue events](graph-behavior-7.md#node-behavior--api-dialogue-events) (`api.dialogue.events`, as in `behavior`): The dialogue events of the previous step (line starts and ends, choices, picks, signals, starts and ends), in order.
- [Dialogue event](graph-behavior-7.md#node-behavior--api-dialogue-event) (`api.dialogue.event`, as in `behavior`): The first dialogue event of the previous step of this kind (and signal name), or null.
- [Dialogue variable](graph-behavior-7.md#node-behavior--api-dialogue-get) (`api.dialogue.get`, as in `behavior`): A dialogue variable (null when unset).
- [Set dialogue variable](graph-behavior-7.md#node-behavior--api-dialogue-set) (`api.dialogue.set`, as in `behavior`): Set a dialogue variable (conditions and effects read and write them); false for a bad name or value.
- [Line seen](graph-behavior-7.md#node-behavior--api-dialogue-seen) (`api.dialogue.seen`, as in `behavior`): The line (or option) was seen: "dialogueId/nodeId".

<a id="graph-behavior-function--modes"></a>
## Modes

- [Current mode](graph-behavior-7.md#node-behavior--api-modes-current) (`api.modes.current`, as in `behavior`): The current game mode ('' when the project has none).
- [Previous mode](graph-behavior-7.md#node-behavior--api-modes-previous) (`api.modes.previous`, as in `behavior`): The mode before the current one ('' at the start of a run).
- [Mode is](graph-behavior-7.md#node-behavior--api-modes-is) (`api.modes.is`, as in `behavior`): The current mode is this one.
- [Switch mode](graph-behavior-7.md#node-behavior--api-modes-switch) (`api.modes.switch`, as in `behavior`): Switch to a game mode at the next step (its input maps, camera, UI documents and ticking groups together; no scene load). `false` for a mode the project does not have or a bad transition.
- [Mode events](graph-behavior-7.md#node-behavior--api-modes-events) (`api.modes.events`, as in `behavior`): This step's enter and exit events (the step a switch applied in), in order.
- [Mode entered](graph-behavior-7.md#node-behavior--api-modes-entered) (`api.modes.entered`, as in `behavior`): A mode was entered this step (this one, or any when empty).
- [Mode exited](graph-behavior-7.md#node-behavior--api-modes-exited) (`api.modes.exited`, as in `behavior`): A mode ended this step (this one, or any when empty).
- [Time in mode](graph-behavior-7.md#node-behavior--api-modes-time) (`api.modes.time`, as in `behavior`): Seconds since the current mode was entered.

<a id="graph-behavior-function--lifecycle"></a>
## Lifecycle

- [Respawn player](graph-behavior-7.md#node-behavior--api-lifecycle-respawn) (`api.lifecycle.respawn`, as in `behavior`): Move a player character (a controller's object: `entityId`, absent: this script's own character, else the first player's) to a player spawn and stop it, facing the spawn's Yaw when it has one — the active spawn, or the one named (which becomes the active one). Applied after this step's intent phase (a later phase: the next step). `false` without that character or for an unknown spawn. An empty entity means this object.
- [Set spawn point](graph-behavior-7.md#node-behavior--api-lifecycle-set-spawn) (`api.lifecycle.setSpawn`, as in `behavior`): Make a player spawn (an object with the Player spawn component) the one respawn uses.
- [Spawn point](graph-behavior-7.md#node-behavior--api-lifecycle-spawn-point) (`api.lifecycle.spawnPoint`, as in `behavior`): The active player spawn ('' when there is none: respawn then uses where the player started).
- [Restart run (deprecated)](graph-behavior-7.md#node-behavior--api-lifecycle-restart) (`api.lifecycle.restart`, as in `behavior`): Deprecated: the engine does not know what a run restart is. Restarts the run at the next step (scenes, objects, scripts, cameras, UI and the start mode as at the start) and writes one Problems line per Play; reload scenes with `ctx.scenes.reload` and reset what the game keeps itself.

<a id="graph-behavior-function--timeline"></a>
## Timeline

- [Play timeline](graph-behavior-7.md#node-behavior--api-timeline-play) (`api.timeline.play`, as in `behavior`): Play a timeline, binding its slots to objects (`{ slot: entityId }`; unbound slots use the timeline's defaults). Returns its handle (0 when refused: no such timeline, or 8 already playing).
- [Pause timeline](graph-behavior-7.md#node-behavior--api-timeline-pause) (`api.timeline.pause`, as in `behavior`): Pause a playing timeline (it holds its current state).
- [Resume timeline](graph-behavior-7.md#node-behavior--api-timeline-resume) (`api.timeline.resume`, as in `behavior`): Resume a paused timeline.
- [Stop timeline](graph-behavior-7.md#node-behavior--api-timeline-stop) (`api.timeline.stop`, as in `behavior`): Stop a timeline where it is (no end states: the sounds and effects it started stop, the cameras go back).
- [Skip timeline](graph-behavior-7.md#node-behavior--api-timeline-skip) (`api.timeline.skip`, as in `behavior`): Skip to the end: every track's end state at once (cameras, transforms, music, activation; remaining signals fire unless a key says drop).
- [Seek timeline](graph-behavior-7.md#node-behavior--api-timeline-seek) (`api.timeline.seek`, as in `behavior`): Jump to a time (seconds): the moves, fades and cameras there; keys in between do not fire.
- [Timeline state](graph-behavior-7.md#node-behavior--api-timeline-state) (`api.timeline.state`, as in `behavior`): A play's state: playing, paused, waiting (for input or a dialogue), ended (recently), or null.
- [Timeline time](graph-behavior-7.md#node-behavior--api-timeline-time) (`api.timeline.time`, as in `behavior`): A play's time in seconds (counted in fixed steps).
- [Timeline playing](graph-behavior-7.md#node-behavior--api-timeline-is-playing) (`api.timeline.isPlaying`, as in `behavior`): Whether any play of this timeline is running.
- [Timeline ended](graph-behavior-7.md#node-behavior--api-timeline-ended) (`api.timeline.ended`, as in `behavior`): True in the step after a play ended (finished, skipped or stopped).
- [Timeline marker](graph-behavior-7.md#node-behavior--api-timeline-marker) (`api.timeline.marker`, as in `behavior`): True in the step after a marker with this name was reached (of the play `handle`, or of any play when 0).

<a id="graph-behavior-function--environment"></a>
## Environment

- [Set environment](graph-behavior-7.md#node-behavior--api-environment-set) (`api.environment.set`, as in `behavior`): Switch to a preset ('' = the base look), blending over `blend` seconds from the look now (an interrupted blend continues from where it is). False when there is no such preset or an option is refused.
- [Blend environments](graph-behavior-7.md#node-behavior--api-environment-blend) (`api.environment.blend`, as in `behavior`): Hold a mix of two presets: t = 0 shows a, 1 shows b (a timeline or a script drives t; '' = the base look). Stops a running blend.
- [Environment state](graph-behavior-7.md#node-behavior--api-environment-state) (`api.environment.state`, as in `behavior`): The preset the last change went to ('' = the base look), how far its blend is (0–1) and whether one is running.
- [Environment weight](graph-behavior-7.md#node-behavior--api-environment-weight) (`api.environment.weight`, as in `behavior`): How much of a preset is in the look now (0–1; '' = the base look).
- [Environment presets](graph-behavior-7.md#node-behavior--api-environment-presets) (`api.environment.presets`, as in `behavior`): The project's environment preset ids.
- [Set wind](graph-behavior-7.md#node-behavior--api-environment-set-wind) (`api.environment.setWind`, as in `behavior`): Change the scene's global wind: any of its fields (direction [x, z], strength, gust, gustFrequency, turbulence, speed m/s, scale m, noise texture), added to the last change's, blending over `blend` seconds; null goes back to the scene's own wind. Wind zones keep laying their values over it. False when a value or an option is refused.

<a id="graph-behavior-function--entity"></a>
## Entity

- [Get component](graph-behavior-8.md#node-behavior--api-entity-get) (`api.entity.get`, as in `behavior`): A read-only snapshot of a component's script-readable fields as they stood at the start of the step (`'object'`: the object's own fields — id, name, parentId, active, visible, static, tags). Null when the object has no such component (`'materialParams'`: when it wears no graph material with public parameters). A component scripts cannot read throws. An empty entity means this object.
- [Set component](graph-behavior-8.md#node-behavior--api-entity-set) (`api.entity.set`, as in `behavior`): Write fields of a component, applied at the end of the step (in script order; a later write of the same field wins and the conflict is reported in diagnostics). Writable now: object `active` and `visible`, transform `position`/`rotation`/`scale` (not a physics body, the camera or a static object), light `color`/`intensity`/`range`, mover `speed`/`active`, `materialParams` ({ material: { parameter: An empty entity means this object.

<a id="graph-behavior-function--shell"></a>
## Shell

- [Next scene (deprecated)](graph-behavior-8.md#node-behavior--api-shell-next-scene) (`api.shell.nextScene`, as in `behavior`): Deprecated (one Problems line per Play): moves to the next entry of the shell's scene list at the next step boundary, as the shell's `nextScene` UI action (the previous listed scene unloads unless it is a start scene, the entry's scene loads, the character arrives at its spawn). False when the list has no next entry; a second call in the same step asks for the same move.
- [Scene list entry (deprecated)](graph-behavior-8.md#node-behavior--api-shell-scene-index) (`api.shell.sceneIndex`, as in `behavior`): Deprecated (one Problems line per Play): the scene list entry the run is at (-1: none); only the list's own moves change it.
- [Scene list length (deprecated)](graph-behavior-8.md#node-behavior--api-shell-scene-count) (`api.shell.sceneCount`, as in `behavior`): Deprecated (one Problems line per Play): how many entries the shell's scene list has (0: none).
