# Graph: Script function (part 2, from Scenes)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Script function node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

<a id="graph-behavior-function--scenes"></a>
## Scenes

- [Load scene](graph-behavior-3.md#node-behavior--api-scenes-load) (`api.scenes.load`, as in `behavior`): Request a load; it completes at a later step boundary, and its transition ends once the scene is ready (see `waitReady`). Loading or loaded ⇒ no-op, except that a load of a loaded scene not yet ready holds the view faded out until it is.
- [Unload scene](graph-behavior-3.md#node-behavior--api-scenes-unload) (`api.scenes.unload`, as in `behavior`): Request an unload at the next step boundary. Unloaded ⇒ no-op.
- [Reload scene](graph-behavior-3.md#node-behavior--api-scenes-reload) (`api.scenes.reload`, as in `behavior`): Request a reload at the next step boundary: the scene's objects return as authored (where it was loaded), the copies its objects spawned go, its scripts start over (as at a run restart), its sounds stop. Kept objects, `ctx.save`, the counters and the other scenes stay as they are; its players come back where it puts them. An unloaded scene loads; a loading one ⇒ no-op.
- [Scene status](graph-behavior-3.md#node-behavior--api-scenes-status) (`api.scenes.status`, as in `behavior`): Where a scene is in its load cycle.
- [Loaded scenes](graph-behavior-3.md#node-behavior--api-scenes-loaded) (`api.scenes.loaded`, as in `behavior`): The loaded scene ids, in load order.
- [Scene ready](graph-behavior-3.md#node-behavior--api-scenes-ready) (`api.scenes.ready`, as in `behavior`): Whether a scene is ready, after it is loaded: the voxel worlds its objects name are drawn round the camera's focus (every chunk within 16 m drawn at full detail and shown by the page in a frame it presented, not only sent), their light round the camera has settled (the light volume's bricks within about 8 m lit; nothing to wait for where the quality level draws no volume), they collide under every
- [Loading scenes](graph-behavior-3.md#node-behavior--api-scenes-loading) (`api.scenes.loading`, as in `behavior`): The scenes being loaded (asked for, not yet in), in request order.
- [Scene transition](graph-behavior-3.md#node-behavior--api-scenes-transition) (`api.scenes.transition`, as in `behavior`): The scene transition in progress (its scene, `out` while the view fades out, `loading` while the scene loads and until it is ready), or null: a loading screen shown while this is non-null lifts on a drawn scene.
- [Active scene](graph-behavior-3.md#node-behavior--api-scenes-active) (`api.scenes.active`, as in `behavior`): The active scene: its sky, fog, post-processing and wind are the look (the first start scene at first; a transition that unloads it makes its scene active).
- [Set active scene](graph-behavior-3.md#node-behavior--api-scenes-set-active) (`api.scenes.setActive`, as in `behavior`): Make a loaded scene the active one: its look blends in over `blend` seconds (0: at once). Applies with the step.

<a id="graph-behavior-function--input"></a>
## Input

- [Input value](graph-behavior-3.md#node-behavior--api-input-value) (`api.input.value`, as in `behavior`): A button 0/1, a 1D axis −1..1, a 2D axis's length; 0 for an unknown name.
- [Input vector](graph-behavior-3.md#node-behavior--api-input-vector) (`api.input.vector`, as in `behavior`): A 2D axis as [x, y] ([value, 0] for others).
- [Input pressed](graph-behavior-3.md#node-behavior--api-input-pressed) (`api.input.pressed`, as in `behavior`): Pressed in this step.
- [Input released](graph-behavior-3.md#node-behavior--api-input-released) (`api.input.released`, as in `behavior`): Released in this step.
- [Input held](graph-behavior-3.md#node-behavior--api-input-held) (`api.input.held`, as in `behavior`): Down this step (pressed or held).
- [Pointer](graph-behavior-3.md#node-behavior--api-input-pointer) (`api.input.pointer`, as in `behavior`): The pointer this step — where it is in the view (x, y 0–1 from the top left), how far it moved since the last step, the wheel, whether it is over the view (and entered or left it this step), whether the cursor is locked and whether it is over a UI element (`overUi`: a click there went to the UI); null before the pointer is first seen.
- [Pointer pressed](graph-behavior-3.md#node-behavior--api-input-pointer-pressed) (`api.input.pointerPressed`, as in `behavior`): A pointer button (default left) went down this step — a click.
- [Pointer released](graph-behavior-3.md#node-behavior--api-input-pointer-released) (`api.input.pointerReleased`, as in `behavior`): A pointer button (default left) went up this step.
- [Pointer held](graph-behavior-3.md#node-behavior--api-input-pointer-held) (`api.input.pointerHeld`, as in `behavior`): A pointer button (default left) is down this step.
- [Any button pressed](graph-behavior-3.md#node-behavior--api-input-any-pressed) (`api.input.anyPressed`, as in `behavior`): Any key, mouse or pad button that went down this step, bound to an action or not — its device (keyboard, mouse, gamepad) and code (a key's code such as `KeyK` or `Space`, `left`/`right`/`middle`, `button0`…), or null. A key or pad button before a mouse button when several went down.
- [Set cursor](graph-behavior-3.md#node-behavior--api-input-set-cursor) (`api.input.setCursor`, as in `behavior`): Ask for a free or a locked cursor (locked: hidden and held in the view — its movement still counts); 'auto' goes back to the active input map's setting. Takes effect after the step (the player may have to click the view once before the browser locks it).
- [Using gamepad](graph-behavior-3.md#node-behavior--api-input-using-gamepad) (`api.input.usingGamepad`, as in `behavior`): The player used a gamepad last (else the keyboard or mouse).
- [Page hidden](graph-behavior-3.md#node-behavior--api-input-page-hidden) (`api.input.pageHidden`, as in `behavior`): The game's page is hidden (another tab, the window minimised): the game keeps stepping at the project's hidden step rate and draws nothing. The change arrives as input, at the step it happened (a replay sees it there too).
- [Action glyph label](graph-behavior-3.md#node-behavior--api-input-glyph-label) (`api.input.glyphLabel`, as in `behavior`): An action's glyph label for the device used last ('' when it has no binding there) — e.g. "Space", "A", "Cross".
- [Action glyph icon](graph-behavior-3.md#node-behavior--api-input-glyph-icon) (`api.input.glyphIcon`, as in `behavior`): An action's glyph icon id for the device used last ('' when it has no binding there) — e.g. key, pad-south, mouse-left.
- [Rebinding](graph-behavior-3.md#node-behavior--api-input-rebinding) (`api.input.rebinding`, as in `behavior`): The rebind listening for input now (action, binding index, part), or null.
- [Cancel rebind](graph-behavior-3.md#node-behavior--api-input-cancel-rebind) (`api.input.cancelRebind`, as in `behavior`): Stop listening for a rebind.
- [Reset bindings](graph-behavior-3.md#node-behavior--api-input-reset-bindings) (`api.input.resetBindings`, as in `behavior`): Reset one action's bindings (or all, without a name) to the project's defaults.
- [Use binding profile](graph-behavior-3.md#node-behavior--api-input-use-binding-profile) (`api.input.useBindingProfile`, as in `behavior`): Use another player profile's saved bindings (a name of 1–32 letters, digits, _ or -; 'default' first).
- [Binding profile](graph-behavior-3.md#node-behavior--api-input-binding-profile) (`api.input.bindingProfile`, as in `behavior`): The player profile whose bindings are in effect.

<a id="graph-behavior-function--animator"></a>
## Animator

- [Set animator parameter](graph-behavior-3.md#node-behavior--api-animator-set) (`api.animator.set`, as in `behavior`): Set a float/int/bool parameter; false for an unknown name or a wrong type. An empty entity means this object.
- [Set animator trigger](graph-behavior-3.md#node-behavior--api-animator-trigger) (`api.animator.trigger`, as in `behavior`): Set a trigger (it resets when a transition uses it). An empty entity means this object.
- [Animator parameter](graph-behavior-3.md#node-behavior--api-animator-get) (`api.animator.get`, as in `behavior`): A parameter's value (undefined for an unknown name). An empty entity means this object.
- [Animator state](graph-behavior-3.md#node-behavior--api-animator-state) (`api.animator.state`, as in `behavior`): The current state's name (of the base layer, or of override layer `layer` — 1 is the first). An empty entity means this object.
- [Play animator state](graph-behavior-3.md#node-behavior--api-animator-play) (`api.animator.play`, as in `behavior`): Go to a state by name over `fade` seconds (0: at once; a sprite's states always change at once), on layer `layer` (0: the base layer, 1 the first override layer), the state starting at normalized time `time` (0–1 of its length; 0: its beginning). False for an unknown state or layer, or a time below 0. An empty entity means this object.
- [Set look target](graph-behavior-3.md#node-behavior--api-animator-set-look-target) (`api.animator.setLookTarget`, as in `behavior`): The object the look-at constraint turns the head toward (its origin), or null for nothing (the head turns back at its turn speed). False when the animator has no look-at. An empty entity means this object.
- [Set look point](graph-behavior-3.md#node-behavior--api-animator-set-look-point) (`api.animator.setLookPoint`, as in `behavior`): A world point [x, y, z] the look-at constraint turns the head toward (in place of a target object). False when the animator has no look-at or the point is not three finite numbers. An empty entity means this object.
- [Set look weight](graph-behavior-3.md#node-behavior--api-animator-set-look-weight) (`api.animator.setLookWeight`, as in `behavior`): The look-at constraint's weight (0–1; 0: the clip pose alone — the head turns back at its turn speed). False when the animator has no look-at or the weight is outside 0–1. An empty entity means this object.
- [Set animation speed](graph-behavior-3.md#node-behavior--api-animator-set-speed) (`api.animator.setSpeed`, as in `behavior`): Set this animator's playback speed (× every clip and crossfade; 1 as authored, 0.5 half speed, 0 holds the pose; 0–10). False for a value outside 0–10. An empty entity means this object.
- [Animation speed](graph-behavior-3.md#node-behavior--api-animator-speed) (`api.animator.speed`, as in `behavior`): This animator's playback speed. An empty entity means this object.
- [Set morph weight](graph-behavior-3.md#node-behavior--api-animator-set-morph) (`api.animator.setMorph`, as in `behavior`): Set a morph target's weight (0–1) by its name in the model (over the controller's parameter binding of that target, if any). An empty entity means this object.
- [Morph weight](graph-behavior-3.md#node-behavior--api-animator-morph) (`api.animator.morph`, as in `behavior`): A morph target's weight now (0 when nothing sets it). An empty entity means this object.

<a id="graph-behavior-function--sprite"></a>
## Sprite

- [Play sprite animation](graph-behavior-3.md#node-behavior--api-sprite-play) (`api.sprite.play`, as in `behavior`): Play an animation of its sheet from the start. The one that plays already goes on, unless `restart` starts it again. Without a name it goes on where it was held, or starts again when it had ended. What waited in the queue goes. False when the sheet has no such animation: the picture stays. An empty entity means this object.
- [Queue sprite animation](graph-behavior-3.md#node-behavior--api-sprite-queue) (`api.sprite.queue`, as in `behavior`): Play an animation when the one that plays now reaches its end (a looping one: the end of this round), after those that wait already; at once while nothing plays. False when the sheet has no such animation. An empty entity means this object.
- [Hold sprite picture](graph-behavior-3.md#node-behavior--api-sprite-stop) (`api.sprite.stop`, as in `behavior`): Hold the picture it shows. `play()` goes on from there. An empty entity means this object.
- [Show sprite frame](graph-behavior-3.md#node-behavior--api-sprite-show) (`api.sprite.show`, as in `behavior`): Show one frame of its sheet instead of an animation, until one is played (an item's picture, a lever's other side). An empty entity means this object.
- [Set sprite speed](graph-behavior-3.md#node-behavior--api-sprite-set-speed) (`api.sprite.setSpeed`, as in `behavior`): Set the playback speed: 1 as the sheet has it, 0 holds the picture. False for a value outside 0–10. An empty entity means this object.
- [Sprite speed](graph-behavior-4.md#node-behavior--api-sprite-speed) (`api.sprite.speed`, as in `behavior`): The playback speed. An empty entity means this object.
- [Set sprite direction](graph-behavior-4.md#node-behavior--api-sprite-set-direction) (`api.sprite.setDirection`, as in `behavior`): Where the figure faces: `object` (as its object is turned), `movement` (the way it last moved), or one side every view sees: `front`, `front-right`, `right`, `back-right`, `back`, `back-left`, `left`, `front-left`. False for another word. An empty entity means this object.
- [Turn sprite to](graph-behavior-4.md#node-behavior--api-sprite-face) (`api.sprite.face`, as in `behavior`): Turn the figure to a direction on the ground (world x and z, any length), until `setDirection` says otherwise. Every view shows the side it then sees. False for 0, 0. An empty entity means this object.
- [Set sprite sheet](graph-behavior-4.md#node-behavior--api-sprite-set-sheet) (`api.sprite.setSheet`, as in `behavior`): Show another sprite sheet (another costume): it goes on in the animation of the same name, else at the start of that sheet's first. False when the game has no such sheet. An empty entity means this object.
- [Sprite sheet](graph-behavior-4.md#node-behavior--api-sprite-sheet) (`api.sprite.sheet`, as in `behavior`): The id of the sprite sheet it shows. An empty entity means this object.
- [Sprite animation](graph-behavior-4.md#node-behavior--api-sprite-animation) (`api.sprite.animation`, as in `behavior`): The name of its animation ("" while it shows one frame). An empty entity means this object.
- [Sprite step](graph-behavior-4.md#node-behavior--api-sprite-step) (`api.sprite.step`, as in `behavior`): Which step of its animation shows, from 0. An empty entity means this object.
- [Sprite time](graph-behavior-4.md#node-behavior--api-sprite-time) (`api.sprite.time`, as in `behavior`): Seconds into its animation, as at speed 1. An empty entity means this object.
- [Sprite playing](graph-behavior-4.md#node-behavior--api-sprite-playing) (`api.sprite.playing`, as in `behavior`): Whether its animation plays: false once one that does not loop has reached its end, while it is held, and while one frame shows. An empty entity means this object.

<a id="graph-behavior-function--timers"></a>
## Timers

- [Start timer](graph-behavior-4.md#node-behavior--api-timers-after) (`api.timers.after`, as in `behavior`): Fire once, `seconds` from this step. Returns `false` (and changes nothing) when a one-shot timer of that name and length is already running — a script may call it every step; a different length restarts it.
- [Start repeating timer](graph-behavior-4.md#node-behavior--api-timers-every) (`api.timers.every`, as in `behavior`): Fire every `seconds`, the first time `seconds` from this step. Returns `false` (and changes nothing) when a repeating timer of that name and period is already running.
- [Timer fired](graph-behavior-4.md#node-behavior--api-timers-fired) (`api.timers.fired`, as in `behavior`): True in the step the timer fires (in every phase of that step).
- [Cancel timer](graph-behavior-4.md#node-behavior--api-timers-cancel) (`api.timers.cancel`, as in `behavior`): Stop a timer; `false` when none of that name was running.

<a id="graph-behavior-function--signals"></a>
## Signals

- [Emit signal](graph-behavior-4.md#node-behavior--api-signals-emit) (`api.signals.emit`, as in `behavior`): Send a named signal; switches, doors and scripts see it in the next step.
- [Signal received](graph-behavior-4.md#node-behavior--api-signals-on) (`api.signals.on`, as in `behavior`): Emitted in the previous step (by a switch, a trigger or a script).

<a id="graph-behavior-function--messages"></a>
## Messages

- [Send message](graph-behavior-4.md#node-behavior--api-messages-send) (`api.messages.send`, as in `behavior`): Send a message (name: 1–64 letters, digits or _ . : -) with an optional value (a number, text of at most 256 characters or true/false) to every script, or only to the scripts on entity `target`. `false` when it is refused (a bad name or value, or the step's limit).
- [Messages received](graph-behavior-4.md#node-behavior--api-messages-received) (`api.messages.received`, as in `behavior`): The messages of that name sent in the previous step to every script or to this entity, in send order.

<a id="graph-behavior-function--game"></a>
## Game

- [Counter value](graph-behavior-4.md#node-behavior--api-game-counter) (`api.game.counter`, as in `behavior`): The current value of one of the run's counters (0 when it was never added to).
- [Add to counter](graph-behavior-4.md#node-behavior--api-game-add) (`api.game.add`, as in `behavior`): Add to one of the run's named counters; HUD documents read them (`$flow.counters.<name>`). A name is a letter or _, then up to 31 letters, digits or _ (what a save keeps): any other name is refused (false, one Problems line) and no counter changes.
- [Player health](graph-behavior-4.md#node-behavior--api-game-health) (`api.game.health`, as in `behavior`): A player character's health (a controller's object: `entityId`, absent: the first player controller), or null when it has none. An empty entity means this object.
- [Set visible](graph-behavior-4.md#node-behavior--api-game-set-visible) (`api.game.setVisible`, as in `behavior`): Show or hide an entity (and its children) until the next run; it still collides and triggers. An empty entity means this object.

<a id="graph-behavior-function--health"></a>
## Health

- [Health of](graph-behavior-4.md#node-behavior--api-health-get) (`api.health.get`, as in `behavior`): The object's health now, or null when it has no Health component. An empty entity means this object.
- [Damage](graph-behavior-4.md#node-behavior--api-health-damage) (`api.health.damage`, as in `behavior`): Take `amount` (> 0) from the object's health, not below 0 (a `damaged` event, and `died` when it reaches 0). `source` names what did it (an object id or any text). False without health, when it is already at 0, or for a bad amount. An empty entity means this object.
- [Heal](graph-behavior-4.md#node-behavior--api-health-heal) (`api.health.heal`, as in `behavior`): Give `amount` (> 0) back, not above its maximum (a `healed` event). False without health, at its maximum, or for a bad amount. An empty entity means this object.
- [Health events](graph-behavior-4.md#node-behavior--api-health-events) (`api.health.events`, as in `behavior`): Every object's health events of the previous step (damaged, healed, died), in the order they happened.

<a id="graph-behavior-function--patrol"></a>
## Patrol

- [Patrol state](graph-behavior-4.md#node-behavior--api-patrol-get) (`api.patrol.get`, as in `behavior`): The way a patroller walks now (a unit vector) and whether it walks at all; null for an object without a patrol. An empty entity means this object.
- [Set patrol active](graph-behavior-4.md#node-behavior--api-patrol-set-active) (`api.patrol.setActive`, as in `behavior`): Stop a patroller where it is, or let it walk on. False for an object without a patrol. An empty entity means this object.
- [Turn patroller](graph-behavior-4.md#node-behavior--api-patrol-turn) (`api.patrol.turn`, as in `behavior`): Turn a patroller around now (a `turned` event). False for an object without a patrol, or a waypoint loop (it only goes forward). An empty entity means this object.

<a id="graph-behavior-function--hitbox"></a>
## Hitbox

- [Set hitbox active](graph-behavior-4.md#node-behavior--api-hitbox-set-active) (`api.hitbox.setActive`, as in `behavior`): Switch a hitbox off (it touches nothing: its contacts end) or on again. False for an object without a hitbox. An empty entity means this object.
- [Touching](graph-behavior-4.md#node-behavior--api-hitbox-touching) (`api.hitbox.touching`, as in `behavior`): The objects a hitbox (or the character) touches now, sorted by id. An empty entity means this object.

<a id="graph-behavior-function--collectible"></a>
## Collectible

- [Is collected](graph-behavior-4.md#node-behavior--api-collectible-collected) (`api.collectible.collected`, as in `behavior`): Whether a collectible has been collected (and not come back yet). An empty entity means this object.
- [Restore collectible](graph-behavior-4.md#node-behavior--api-collectible-restore) (`api.collectible.restore`, as in `behavior`): Bring a collected collectible back now (shown, collectable again; a `restored` event). False when it is not collected. An empty entity means this object.

<a id="graph-behavior-function--body"></a>
## Body

- [Body motion](graph-behavior-4.md#node-behavior--api-body-get) (`api.body.get`, as in `behavior`): How an object with a physics body or a character body moves now, what it weighs and whether it is at rest, or null when it is neither. An empty entity means this object.
- [Push body](graph-behavior-4.md#node-behavior--api-body-push) (`api.body.push`, as in `behavior`): Push an object with a physics body by `impulse` [x, y, z] in kg·m/s (a 20 kg crate pushed with 100 goes 5 m/s faster), at the world point `at` (what is hit off its middle turns; absent: its middle). An impulse of 0 only wakes it. Somebody with a character body staggers with it and catches themselves (an adult pushed with 300 goes 4 m/s and stops after 1.8 m). False when it is neither, does not giv An empty entity means this object.
- [Set body velocity](graph-behavior-4.md#node-behavior--api-body-set-velocity) (`api.body.setVelocity`, as in `behavior`): Give an object with a physics body a velocity [x, y, z] (m/s), and a spin (rad/s about each world axis; absent: it keeps its own) — a throw. False when it is no loose body, stands over ground that is not loaded, or for a bad vector. An empty entity means this object.
- [Place body at](graph-behavior-4.md#node-behavior--api-body-place) (`api.body.place`, as in `behavior`): Put an object with a physics body at `position` [x, y, z] (m, in the world), at rest, turned as `rotation` (a quaternion [x, y, z, w]; absent: as it is). False when it is no loose body or for a bad point. An empty entity means this object.
- [Blast](graph-behavior-4.md#node-behavior--api-body-blast) (`api.body.blast`, as in `behavior`): Throw everything loose within `radius` metres away from a point — an explosion, a shock wave: objects with a physics body, people and animals with a character body, and player characters. `speed` (m/s) is what a thing of 100 kg right at the centre gets; it fades to nothing at `radius`, and lighter things fly faster, heavier ones slower. `lift` (0–1; absent: 0.3) is how much of the throw goes up, s
- [Set body active](graph-behavior-4.md#node-behavior--api-body-set-active) (`api.body.setActive`, as in `behavior`): Switch bumping off for an object with a character body (one who lies on the ground or is carried: everybody walks through it, and it does not walk back to where it belongs) or on again. A saved game keeps it. False for an object without a character body. An empty entity means this object.

<a id="graph-behavior-function--character"></a>
## Character

- [Character impulse](graph-behavior-4.md#node-behavior--api-character-impulse) (`api.character.impulse`, as in `behavior`): Add `velocity` [x, y, z] (m/s, each at most 100 either way) to a player character's velocity at its next move (`entityId`, absent: the first player controller) — a push, a launch, a knock back or a bounce; its own acceleration then brings it back to what the input asks. A positive y lifts it off the ground. Impulses in one step add up. False without that character or for a bad vector. An empty entity means this object.
- [Let go of ledge](graph-behavior-4.md#node-behavior--api-character-let-go) (`api.character.letGo`, as in `behavior`): Have a player character let go of the ledge or wall it holds, at its next move (`entityId`, absent: the first player controller): it falls from where it is, and holds nothing for a moment. A game's own rule for how long hands hold (stamina, a wet rope) calls it; what it holds is in `ctx.physics.characterState().parkour`. A character that holds nothing is not changed. False without that character. An empty entity means this object.
- [Place character at](graph-behavior-4.md#node-behavior--api-character-place) (`api.character.place`, as in `behavior`): Put a player character at `position` [x, y, z] (m; on a plane, its coordinate along the plane's normal is the plane's) from rest, facing `facing` degrees about +Y (0 faces +Z, 90 faces +X; absent: it keeps its way) — a `character_place` after this step's intent phase (called in a later phase: the next step's). It ends a walk under way. False without that character or for a bad point. An empty entity means this object.
- [Walk character to](graph-behavior-4.md#node-behavior--api-character-walk-to) (`api.character.walkTo`, as in `behavior`): Have a player character's own controller walk it to `position` (its acceleration, collisions, slopes and animator speed as with the player's input; the player's input does not move it meanwhile): on the ground plane (the mark's height is where the ground is). It slows down near the mark and arrives within `arrive` m (absent: 0.1), then turns to `facing` degrees if given. A walk that gets no closer An empty entity means this object.
- [Character walk state](graph-behavior-4.md#node-behavior--api-character-walk-state) (`api.character.walkState`, as in `behavior`): A walk's state: walking, arrived, blocked (it got no closer), stopped (a new walk, a placement, `stop` or the end of its scene), or null for an unknown handle.
- [Stop character walk](graph-behavior-4.md#node-behavior--api-character-stop) (`api.character.stop`, as in `behavior`): Stop a player character's walk where it is. False when it was not walking. An empty entity means this object.
- [Turn character](graph-behavior-4.md#node-behavior--api-character-turn) (`api.character.turn`, as in `behavior`): Turn a player character to `facing` degrees about +Y (0 faces +Z, 90 faces +X) at its controller's turn speed. False without that character. An empty entity means this object.
- [Enable character control](graph-behavior-4.md#node-behavior--api-character-set-enabled) (`api.character.setEnabled`, as in `behavior`): Switch a player character's controller off (it stays where it is: no input, no gravity — a cutscene, a dialogue) or back on; a `character_enable`. Lasts until changed or the run restarts. False without that character. An empty entity means this object.
- [Set character stance](graph-behavior-4.md#node-behavior--api-character-set-stance) (`api.character.setStance`, as in `behavior`): Put a player character in a stance its controller has — standing, crouched or lying down — as if its input had switched it on: it lasts until its stance keys, a jump or another call changes it (a stance key held meanwhile counts again once it was let go). It gets up only where it has room; until then it stays low and keeps trying. `ctx.physics.characterState` reads its stance and height. False wit An empty entity means this object.
- [Set character plane](graph-behavior-4.md#node-behavior--api-character-set-plane) (`api.character.setPlane`, as in `behavior`): Lock a player character (`entityId`, absent or null: the first player controller) to an axis-aligned plane — `{ axis: 'x' | 'z', origin }` — or free it (null), at the next step boundary: it snaps onto the plane and from then on walks, jumps and is pushed only along it; freed, it moves in all three axes again from where it is. The same as `ctx.physics.setPlane` on its object. Lasts until changed or An empty entity means this object.

<a id="graph-behavior-function--look"></a>
## Look

- [Set look](graph-behavior-4.md#node-behavior--api-look-set) (`api.look.set`, as in `behavior`): Give an object (and every mesh under it) a look override — a glow (emissive colour and intensity) and/or a tint — replacing any it had, until cleared or a new run. False for an object not loaded or a bad value. An empty entity means this object.
- [Clear look](graph-behavior-4.md#node-behavior--api-look-clear) (`api.look.clear`, as in `behavior`): Give an object its own look back. False when it had no override. An empty entity means this object.
- [Look of](graph-behavior-4.md#node-behavior--api-look-get) (`api.look.get`, as in `behavior`): The object's look override now, or null when it has none. An empty entity means this object.

<a id="graph-behavior-function--audio"></a>
## Audio

- [Play sound](graph-behavior-4.md#node-behavior--api-audio-play) (`api.audio.play`, as in `behavior`): Play an audio asset of any length (volume 0–1). Returns its handle (0 when refused: a bad id, more than 32 plays in one step or 64 sounds alive). The sound belongs to the script's object: it stops (fading out over `fadeOut` seconds, 0) when the object leaves the game — its scene unloads or reloads; `owner: 'scene'` ties it to the object's scene instead, `owner: 'none'` to nothing. Options: `loop`, An empty entity means this object.
- [Stop sound](graph-behavior-4.md#node-behavior--api-audio-stop) (`api.audio.stop`, as in `behavior`): Stop a sound, fading out over `fadeSeconds` (0: now). Its finished event (reason "stopped") arrives in the step after the fade ends.
- [Fade sound](graph-behavior-4.md#node-behavior--api-audio-fade) (`api.audio.fade`, as in `behavior`): Fade a sound's volume to `to` (0–1) over `seconds` (linear, whole steps).
- [Set sound volume](graph-behavior-4.md#node-behavior--api-audio-set-volume) (`api.audio.setVolume`, as in `behavior`): Set a sound's volume (0–1) now.
- [Set sound pitch](graph-behavior-5.md#node-behavior--api-audio-set-pitch) (`api.audio.setPitch`, as in `behavior`): Set a sound's pitch — its playback rate, 0.25–4 (1: as recorded; it plays faster or slower too).
- [Set sound loop](graph-behavior-5.md#node-behavior--api-audio-set-loop) (`api.audio.setLoop`, as in `behavior`): Loop a sound or let it end at the end of its clip.
- [Sound playing](graph-behavior-5.md#node-behavior--api-audio-playing) (`api.audio.playing`, as in `behavior`): Whether a sound is still playing (its finished event has not happened).
- [Sound volume](graph-behavior-5.md#node-behavior--api-audio-volume-of) (`api.audio.volumeOf`, as in `behavior`): A sound's volume now (its fade included; 0 when it is not playing).
- [Sound finished](graph-behavior-5.md#node-behavior--api-audio-finished) (`api.audio.finished`, as in `behavior`): True in the step after a sound finished (it ended or was stopped).
- [Set music](graph-behavior-5.md#node-behavior--api-audio-music) (`api.audio.music`, as in `behavior`): Play an audio asset as the music track (looped), crossfading over `fadeSeconds` (1); null fades to silence. The scripts then own the music until `releaseMusic`. The track belongs to the script's object (`options.owner`: `scene`, `none`): when that goes, the music is released over the same fade.
- [Release music](graph-behavior-5.md#node-behavior--api-audio-release-music) (`api.audio.releaseMusic`, as in `behavior`): Give the music back to the host (silence: the engine has no level-flow music), crossfading over `fadeSeconds` (1).
- [Play stinger](graph-behavior-5.md#node-behavior--api-audio-stinger) (`api.audio.stinger`, as in `behavior`): Play a stinger (a short musical phrase) once over the music: the track ducks to `duck` (0.3) while it plays and comes back after it, both over `fade` seconds (0.25). Returns its handle.
- [Duck music](graph-behavior-5.md#node-behavior--api-audio-duck) (`api.audio.duck`, as in `behavior`): Duck the music to `level` (0–1; 0.3) over `seconds` (0.25) until `unduck`. The deepest duck alive wins (a stinger's, dialogue voice's).
- [Unduck music](graph-behavior-5.md#node-behavior--api-audio-unduck) (`api.audio.unduck`, as in `behavior`): End the script's music duck over `seconds` (0.25).
- [Music state](graph-behavior-5.md#node-behavior--api-audio-music-state) (`api.audio.musicState`, as in `behavior`): Who picks the music (the scripts or the host), the scripts' track and the duck now.
- [Set bus volume](graph-behavior-5.md#node-behavior--api-audio-set-bus-volume) (`api.audio.setBusVolume`, as in `behavior`): Mix a bus (sfx, music, voice, ui) or the master over them all to `volume` (0–1) over `seconds` (0), on top of the player's volume setting.
- [Bus volume](graph-behavior-5.md#node-behavior--api-audio-bus-volume) (`api.audio.busVolume`, as in `behavior`): The scripts' mix of a bus now (1 unless set).
- [Stop all sounds](graph-behavior-5.md#node-behavior--api-audio-stop-all) (`api.audio.stopAll`, as in `behavior`): Stop every sound on `bus` (sfx, music, voice, ui; every bus when absent) over `fadeSeconds` (0), whoever started it; on the music bus (or every bus) the scripts' music track is released too. Returns how many sounds it stopped.

<a id="graph-behavior-function--effects"></a>
## Effects

- [Play effect](graph-behavior-5.md#node-behavior--api-effects-play) (`api.effects.play`, as in `behavior`): Play a project effect (particles) once: on `entityId` (it follows the object; `position` is then an offset from it) or, without one, at `position` in world metres. `params` override its public parameters. Returns a handle for `stop`, or 0 when refused (a bad id, more than 32 plays in one step). An empty entity means this object.
- [Stop effect](graph-behavior-5.md#node-behavior--api-effects-stop) (`api.effects.stop`, as in `behavior`): Stop spawning: a play's handle, or an object's id (every effect playing on it, its effect component included). Living particles finish their lifetimes.

<a id="graph-behavior-function--decals"></a>
## Decals

- [Spawn decal](graph-behavior-5.md#node-behavior--api-decals-spawn) (`api.decals.spawn`, as in `behavior`): Leave a projected decal (a bullet hole, a footprint, a scorch mark): the `decal` of prefab `prefabId` (its first object carrying one), centred on `position` (world metres) and facing out of the surface along `normal` (it projects back along it; absent: up), turned `angle` degrees about the normal, its box scaled by `scale`. With `entityId` it sticks to that object (`position` and `normal` in the o An empty entity means this object.
- [Remove decal](graph-behavior-5.md#node-behavior--api-decals-remove) (`api.decals.remove`, as in `behavior`): Fade spawned decals out now: a spawn's handle, or an object's id (every decal spawned on it).

<a id="graph-behavior-function--save"></a>
## Save

- [Saved value](graph-behavior-5.md#node-behavior--api-save-get) (`api.save.get`, as in `behavior`): The value kept under `key` (undefined when there is none).
- [Save value](graph-behavior-5.md#node-behavior--api-save-set) (`api.save.set`, as in `behavior`): Keep a value under `key`; `false` when it does not fit (a bad key, 64 keys, 4 KB).
- [Remove saved value](graph-behavior-5.md#node-behavior--api-save-remove) (`api.save.remove`, as in `behavior`): Forget the value under `key`.
- [Saved keys](graph-behavior-5.md#node-behavior--api-save-keys) (`api.save.keys`, as in `behavior`): The keys of the kept values.

<a id="graph-behavior-function--splines"></a>
## Splines

- [Spline length](graph-behavior-5.md#node-behavior--api-splines-length) (`api.splines.length`, as in `behavior`): Metres along an object's spline (null when the object carries none or is not loaded). An empty entity means this object.
- [Spline point at](graph-behavior-5.md#node-behavior--api-splines-at) (`api.splines.at`, as in `behavior`): The place and cross-section `distance` metres along an object's spline (clamped to its ends; a closed one wraps), or null without one. An empty entity means this object.
- [Nearest on spline](graph-behavior-5.md#node-behavior--api-splines-nearest) (`api.splines.nearest`, as in `behavior`): The nearest place on an object's spline to a world position (`level`: measured across the ground, x and z only), or null without one. An empty entity means this object.

<a id="graph-behavior-function--voxels"></a>
## Voxels

- [Worlds](graph-behavior-5.md#node-behavior--api-voxels-worlds) (`api.voxels.worlds`, as in `behavior`): The loaded worlds' names, in load order.
- [Voxels changes](graph-behavior-5.md#node-behavior--api-voxels-changes) (`api.voxels.changes`, as in `behavior`): The changes swapped in since the previous step, every world's, in swap order.
- [Voxels waits](graph-behavior-5.md#node-behavior--api-voxels-waits) (`api.voxels.waits`, as in `behavior`): The `whenResident` waits answered at this step's start.
- [Voxels saves](graph-behavior-5.md#node-behavior--api-voxels-saves) (`api.voxels.saves`, as in `behavior`): The saves (`save()`) answered at this step's start.
- [Voxels paths](graph-behavior-5.md#node-behavior--api-voxels-paths) (`api.voxels.paths`, as in `behavior`): The paths (`findPath`) answered at this step's start, in the order asked.
- [Voxels reaches](graph-behavior-5.md#node-behavior--api-voxels-reaches) (`api.voxels.reaches`, as in `behavior`): The reaches (`reach`) answered at this step's start, in the order asked.
- [Voxels mismatches](graph-behavior-5.md#node-behavior--api-voxels-mismatches) (`api.voxels.mismatches`, as in `behavior`): The restored chunks found made on other world files than now, since the previous step, and whether the save was kept there.
- [Voxel at](graph-behavior-5.md#node-behavior--api-voxels-get) (`api.voxels.get`, as in `behavior`): The voxel at a world position, or null where the world is not loaded there (never air for that). Inside a structure: its voxel where its cell is not air, else the world's own.
- [Light coverage at](graph-behavior-5.md#node-behavior--api-voxels-coverage-at) (`api.voxels.coverageAt`, as in `behavior`): How much of the light a cell at a world position blocks, 0 (open) to 1 (solid): the world's own voxels joined with the props marked `affectsLighting` standing in it (never part of the voxels, never saved). In a structure's cell that is not air, the structure's own coverage. Null where the world is not loaded there, or the cell's piece is not built yet.
- [Save voxel changes](graph-behavior-5.md#node-behavior--api-voxels-save) (`api.voxels.save`, as in `behavior`): Make a save of the game's changes to the world (its structures' too): returns the save's id, answered in `ctx.voxels.saves` at a later step with the save's bytes (and the same as text for a save document).

<a id="graph-behavior-function--camera"></a>
## Camera

- [Activate camera](graph-behavior-5.md#node-behavior--api-camera-activate) (`api.camera.activate`, as in `behavior`): Enable a virtual camera and bring it in front of the cameras of its priority (it goes live unless a higher priority is enabled). `false` when there is no such camera.
- [Deactivate camera](graph-behavior-5.md#node-behavior--api-camera-deactivate) (`api.camera.deactivate`, as in `behavior`): Disable a virtual camera (the view blends to the next one, or to the default pose when none is left).
- [Set camera priority](graph-behavior-5.md#node-behavior--api-camera-set-priority) (`api.camera.setPriority`, as in `behavior`): Set a camera's priority (−1000–1000; the enabled camera with the highest is live).
- [Set camera target](graph-behavior-5.md#node-behavior--api-camera-set-target) (`api.camera.setTarget`, as in `behavior`): Point a camera at another target entity ('' for none). An empty entity means this object.
- [Set camera rig](graph-behavior-5.md#node-behavior--api-camera-set) (`api.camera.set`, as in `behavior`): Set a camera's rig values (each optional): distance, yaw, pitch (kept within its pitch limits), progress and railSpeed of a rail camera, field of view, letterbox, the orbit point, the target offset, how fast it turns (rotateSpeed: degrees a second at full input; pointerSpeed: degrees for 100 pixels of mouse movement), and a first person camera's lean (−1 left to 1 right; null gives it back to its
- [Turn camera](graph-behavior-5.md#node-behavior--api-camera-turn) (`api.camera.turn`, as in `behavior`): Turn a camera by whole steps (an orbit-a-point camera: its turn step; positive turns left).
- [Shake camera](graph-behavior-5.md#node-behavior--api-camera-shake) (`api.camera.shake`, as in `behavior`): Shake the view: up to `amplitude` metres (and `rotation` degrees), `frequency` times a second (default 8), fading out over `seconds`. Seeded: the same run shakes the same way (`seed` picks another pattern).
- [Kick camera](graph-behavior-5.md#node-behavior--api-camera-kick) (`api.camera.kick`, as in `behavior`): Kick the view and let it swing back within `seconds` (default 0.3): a shot's recoil, a blow. `up`, `side` (to the right) and `roll` (tilted to the right) are degrees at its height, an eighth of the way in. Kicks add up. What a script aims through the view (`screenToRay`) goes where the kicked view looks. For a recoil the player has to pull back down, turn the camera itself too (`set` its pitch). `
- [Set see-through](graph-behavior-5.md#node-behavior--api-camera-set-see-through) (`api.camera.setSeeThrough`, as in `behavior`): Change see-through (each field optional; the rest stay as the project or an earlier call set them): what stands between the camera and a subject thins to a dither in a soft circle round it. Whether it is on is the live camera's choice (its occlusion mode) until a call names `enabled`, which then holds over every camera; `enabled: null` gives it back to the cameras. `subjects` are entity ids (as ma
- [Live camera](graph-behavior-5.md#node-behavior--api-camera-live) (`api.camera.live`, as in `behavior`): The live virtual camera, or null while none is (the view holds the default pose).
- [Camera blending](graph-behavior-5.md#node-behavior--api-camera-blending) (`api.camera.blending`, as in `behavior`): A blend between two cameras is in progress.
- [Camera state](graph-behavior-5.md#node-behavior--api-camera-get) (`api.camera.get`, as in `behavior`): A virtual camera's live rig values, or null when there is no such camera.
- [World to screen](graph-behavior-5.md#node-behavior--api-camera-world-to-screen) (`api.camera.worldToScreen`, as in `behavior`): Where a world point appears on screen (x, y 0–1 from the top left), how far in front of the camera it is, and whether it is in view.
- [Screen to ray](graph-behavior-5.md#node-behavior--api-camera-screen-to-ray) (`api.camera.screenToRay`, as in `behavior`): The ray from the camera through a screen point (x, y 0–1 from the top left): its origin and unit direction.

<a id="graph-behavior-function--sockets"></a>
## Sockets

- [Attach to socket](graph-behavior-5.md#node-behavior--api-sockets-attach) (`api.sockets.attach`, as in `behavior`): Attach an object to a node of the target's model, with an optional offset in the node's space (position [x, y, z], rotation quaternion [x, y, z, w], scale [x, y, z]). Without a target the object's own Socket component is used. False (and a warning in the play log) when refused: an unknown object, target or node, a loop, or a physics body. An empty entity means this object.
- [Detach from socket](graph-behavior-5.md#node-behavior--api-sockets-detach) (`api.sockets.detach`, as in `behavior`): Detach an object from its socket: it stays where the node left it (keepWorld, the default) or snaps back to its transform from before the attach. False when it was not attached. An empty entity means this object.
- [Socket of](graph-behavior-5.md#node-behavior--api-sockets-attached-to) (`api.sockets.attachedTo`, as in `behavior`): The socket an object rides on (the target object and the node's name), or null. An empty entity means this object.
- [Node pose](graph-behavior-5.md#node-behavior--api-sockets-node-pose) (`api.sockets.nodePose`, as in `behavior`): A node's world position and rotation now (the target's model posed by its animator), or null when the target, its model or the node is missing — e.g. where a muzzle or a hand is.
