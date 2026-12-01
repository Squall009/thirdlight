# Script API types (from `BehaviorSignals`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every declaration the script API reaches, as the runtime declares it (doc comments included), in the order the API reaches them.

<a id="script-type-behavior-signals"></a>
## `BehaviorSignals`

```ts
/** `ctx.signals`. */
export interface BehaviorSignals {
  /**
   * Send a named signal; switches, doors and scripts see it in the next step.
   * @graphNode Emit signal
   * @graphLabel name signal
   */
  emit(name: string): void;
  /**
   * Emitted in the previous step (by a switch, a trigger or a script).
   * @graphPure
   * @graphNode Signal received
   * @graphLabel name signal
   */
  on(name: string): boolean;
}
```

<a id="script-type-behavior-messages"></a>
## `BehaviorMessages`

```ts
/**
 * `ctx.messages` — named messages between scripts with an
 * optional value, to every script or to the scripts of one entity. Like
 * signals, a message sent in a step is seen in the next step (in send order);
 * at most `MAX_MESSAGES_PER_STEP` (256) are sent per step and a new run
 * clears them.
 */
export interface BehaviorMessages {
  /**
   * Send a message (name: 1–64 letters, digits or _ . : -) with an optional
   * value (a number, text of at most 256 characters or true/false) to every
   * script, or only to the scripts on entity `target`. `false` when it is
   * refused (a bad name or value, or the step's limit).
   * @graphNode Send message
   * @graphLabel name message
   * @graphLabel target to entity (empty: every script)
   */
  send(name: string, value?: number | string | boolean, target?: string): boolean;
  /**
   * The messages of that name sent in the previous step to every script or to this entity, in send order.
   * @graphPure
   * @graphNode Messages received
   * @graphLabel name message
   */
  received(name: string): readonly BehaviorMessage[];
}
```

<a id="script-type-behavior-game-state"></a>
## `BehaviorGameState`

```ts
/** `ctx.game`. */
export interface BehaviorGameState {
  /**
   * The current value of one of the run's counters (0 when it was never added to).
   * @graphPure
   * @graphNode Counter value
   * @graphLabel name counter
   */
  counter(name: string): number;
  /**
   * Add to one of the run's named counters; HUD documents read them (`$flow.counters.<name>`).
   * A name is a letter or _, then up to 31 letters, digits or _ (what a save keeps): any other
   * name is refused (false, one Problems line) and no counter changes.
   * @graphNode Add to counter
   * @graphLabel name counter
   * @graphDefault amount 1
   */
  add(name: string, amount: number): boolean;
  /**
   * A player character's health (a controller's object: `entityId`, absent: the first player controller), or null when it has none.
   * @graphPure
   * @graphNode Player health
   * @graphLabel entityId player
   */
  health(entityId?: string): { current: number; max: number } | null;
  /**
   * Show or hide an entity (and its children) until the next run; it still collides and triggers.
   * @graphNode Set visible
   * @graphDefault visible true
   */
  setVisible(entityId: string, visible: boolean): void;
}
```

<a id="script-type-behavior-health"></a>
## `BehaviorHealth`

```ts
/**
 * `ctx.health` — the health of any object with a Health
 * component. Changes apply at once (a later `get` in the same step sees them);
 * each is an event (`damaged`, `healed`, and `died` when it reaches 0) that
 * scripts owning the object read in the next step's `ctx.events` (all of them:
 * `events()`). What reaching 0 means is the game's rule: the engine only
 * reports it.
 */
export interface BehaviorHealth {
  /**
   * The object's health now, or null when it has no Health component.
   * @graphPure
   * @graphNode Health of
   * @graphLabel entityId object
   */
  get(entityId: string): { current: number; max: number } | null;
  /**
   * Take `amount` (> 0) from the object's health, not below 0 (a `damaged` event, and `died` when it reaches 0). `source` names what did it (an object id or any text). False without health, when it is already at 0, or for a bad amount.
   * @graphNode Damage
   * @graphLabel entityId object
   * @graphDefault amount 1
   */
  damage(entityId: string, amount: number, source?: string): boolean;
  /**
   * Give `amount` (> 0) back, not above its maximum (a `healed` event). False without health, at its maximum, or for a bad amount.
   * @graphNode Heal
   * @graphLabel entityId object
   * @graphDefault amount 1
   */
  heal(entityId: string, amount: number): boolean;
  /**
   * Every object's health events of the previous step (damaged, healed, died), in the order they happened.
   * @graphPure
   * @graphNode Health events
   */
  events(): readonly HealthEventRecord[];
}
```

<a id="script-type-behavior-patrol"></a>
## `BehaviorPatrol`

```ts
/** `ctx.patrol` — objects with a Patrol component. */
export interface BehaviorPatrol {
  /**
   * The way a patroller walks now (a unit vector) and whether it walks at all; null for an object without a patrol.
   * @graphPure
   * @graphNode Patrol state
   * @graphLabel entityId object
   */
  get(entityId: string): { direction: readonly [number, number, number]; active: boolean } | null;
  /**
   * Stop a patroller where it is, or let it walk on. False for an object without a patrol.
   * @graphNode Set patrol active
   * @graphLabel entityId object
   * @graphDefault active true
   */
  setActive(entityId: string, active: boolean): boolean;
  /**
   * Turn a patroller around now (a `turned` event). False for an object without a patrol, or a waypoint loop (it only goes forward).
   * @graphNode Turn patroller
   * @graphLabel entityId object
   */
  turn(entityId: string): boolean;
}
```

<a id="script-type-behavior-hitbox"></a>
## `BehaviorHitbox`

```ts
/** `ctx.hitbox` — objects with a Hitbox component. */
export interface BehaviorHitbox {
  /**
   * Switch a hitbox off (it touches nothing: its contacts end) or on again. False for an object without a hitbox.
   * @graphNode Set hitbox active
   * @graphLabel entityId object
   * @graphDefault active true
   */
  setActive(entityId: string, active: boolean): boolean;
  /**
   * The objects a hitbox (or the character) touches now, sorted by id.
   * @graphPure
   * @graphNode Touching
   * @graphLabel entityId object
   */
  touching(entityId: string): readonly string[];
}
```

<a id="script-type-behavior-collectible"></a>
## `BehaviorCollectible`

```ts
/** `ctx.collectible` — objects with a Collectible component. */
export interface BehaviorCollectible {
  /**
   * Whether a collectible has been collected (and not come back yet).
   * @graphPure
   * @graphNode Is collected
   * @graphLabel entityId object
   */
  collected(entityId: string): boolean;
  /**
   * Bring a collected collectible back now (shown, collectable again; a `restored` event). False when it is not collected.
   * @graphNode Restore collectible
   * @graphLabel entityId object
   */
  restore(entityId: string): boolean;
}
```

<a id="script-type-behavior-character"></a>
## `BehaviorCharacter`

```ts
/** `ctx.character` — the player characters (the objects with a Character controller; several in local co-op): push, place, walk, turn and switch them off and on. */
export interface BehaviorCharacter {
  /**
   * Add `velocity` [x, y, z] (m/s, each at most 100 either way) to a player character's velocity at its next move (`entityId`, absent: the first player controller) — a push, a launch, a knock back or a bounce; its own acceleration then brings it back to what the input asks. A positive y lifts it off the ground. Impulses in one step add up. False without that character or for a bad vector.
   * @graphNode Character impulse
   * @graphLabel velocity velocity
   * @graphLabel entityId player
   */
  impulse(velocity: readonly [number, number, number], entityId?: string): boolean;
  /**
   * Put a player character at `position` [x, y, z] (m; on a plane, its coordinate along the plane's normal is the plane's) from rest, facing `facing` degrees about +Y (0 faces +Z, 90 faces +X; absent: it keeps its way) — a `character_place` after this step's intent phase (called in a later phase: the next step's). It ends a walk under way. False without that character or for a bad point.
   * @graphNode Place character at
   * @graphLabel entityId player
   */
  place(position: readonly [number, number, number], facing?: number, entityId?: string): boolean;
  /**
   * Have a player character's own controller walk it to `position` (its acceleration, collisions, slopes and animator speed as with the player's input; the player's input does not move it meanwhile): on the ground plane (the mark's height is where the ground is). It slows down near the mark and arrives within `arrive` m (absent: 0.1), then turns to `facing` degrees if given. A walk that gets no closer for a second is blocked and ends there. Returns the walk's handle for `walkState` (0 when refused: no such character, a bad point). A new walk, a placement or `stop` ends the one under way.
   * @graphNode Walk character to
   * @graphLabel entityId player
   */
  walkTo(position: readonly [number, number, number], options?: CharacterWalkOptions): number;
  /**
   * A walk's state: walking, arrived, blocked (it got no closer), stopped (a new walk, a placement, `stop` or the end of its scene), or null for an unknown handle.
   * @graphPure
   * @graphNode Character walk state
   */
  walkState(handle: number): 'walking' | 'arrived' | 'blocked' | 'stopped' | null;
  /**
   * Stop a player character's walk where it is. False when it was not walking.
   * @graphNode Stop character walk
   * @graphLabel entityId player
   */
  stop(entityId?: string): boolean;
  /**
   * Turn a player character to `facing` degrees about +Y (0 faces +Z, 90 faces +X) at its controller's turn speed. False without that character.
   * @graphNode Turn character
   * @graphLabel entityId player
   */
  turn(facing: number, entityId?: string): boolean;
  /**
   * Switch a player character's controller off (it stays where it is: no input, no gravity — a cutscene, a dialogue) or back on; a `character_enable`. Lasts until changed or the run restarts. False without that character.
   * @graphNode Enable character control
   * @graphLabel entityId player
   */
  setEnabled(enabled: boolean, entityId?: string): boolean;
  /**
   * Lock a player character (`entityId`, absent or null: the first player controller) to an axis-aligned plane — `{ axis: 'x' | 'z', origin }` — or free it (null), at the next step boundary: it snaps onto the plane and from then on walks, jumps and is pushed only along it; freed, it moves in all three axes again from where it is. The same as `ctx.physics.setPlane` on its object. Lasts until changed or the run restarts. False without that character, a 3D world or for a bad plane.
   * @graphNode Set character plane
   * @graphLabel entityId player
   * @graphDefault axis z
   */
  setPlane(entityId: string | null | undefined, plane: { axis: 'x' | 'z'; origin: number } | null): boolean;
}
```

<a id="script-type-behavior-look"></a>
## `BehaviorLook`

```ts
/** `ctx.look` — per-object look overrides the renderer applies (both renderers). */
export interface BehaviorLook {
  /**
   * Give an object (and every mesh under it) a look override — a glow (emissive colour and intensity) and/or a tint — replacing any it had, until cleared or a new run. False for an object not loaded or a bad value.
   * @graphNode Set look
   * @graphLabel entityId object
   */
  set(entityId: string, look: BehaviorLookValue): boolean;
  /**
   * Give an object its own look back. False when it had no override.
   * @graphNode Clear look
   * @graphLabel entityId object
   */
  clear(entityId: string): boolean;
  /**
   * The object's look override now, or null when it has none.
   * @graphPure
   * @graphNode Look of
   * @graphLabel entityId object
   */
  get(entityId: string): BehaviorLookValue | null;
}
```

<a id="script-type-behavior-audio"></a>
## `BehaviorAudio`

```ts
/**
 * `ctx.audio`. Playback handles, music control and
 * positional sound — what scripts ask for is simulation state (handles,
 * volumes, fades, finished events replay identically); the page's audio
 * engine plays it.
 */
export interface BehaviorAudio {
  /**
   * Play an audio asset of any length (volume 0–1). Returns its handle (0 when refused: a bad id, more than 32 plays in one step or 64 sounds alive). The sound belongs to the script's object: it stops (fading out over `fadeOut` seconds, 0) when the object leaves the game — its scene unloads or reloads; `owner: 'scene'` ties it to the object's scene instead, `owner: 'none'` to nothing. Options: `loop`, `pitch` (playback rate 0.25–4), `bus` (sfx, music, voice, ui), `fadeIn` seconds; positional with `entityId` (it follows the entity) and/or `position` (world metres, or the offset from the entity), fading by `distanceModel` (linear, inverse, exponential), `refDistance` (2 m), `maxDistance` (30 m) and `rolloff` (1); `maxLateMs` (500): a sound whose file is not ready yet starts when it is, or is dropped once it would start later than this.
   * @graphNode Play sound
   * @graphLabel assetId sound
   * @graphAsset assetId audio
   * @graphDefault volume 1
   */
  play(assetId: string, options?: AudioPlayOptions): number;
  /**
   * Stop a sound, fading out over `fadeSeconds` (0: now). Its finished event (reason "stopped") arrives in the step after the fade ends.
   * @graphNode Stop sound
   * @graphDefault fadeSeconds 0
   */
  stop(handle: number, fadeSeconds?: number): void;
  /**
   * Fade a sound's volume to `to` (0–1) over `seconds` (linear, whole steps).
   * @graphNode Fade sound
   * @graphDefault to 0
   * @graphDefault seconds 1
   */
  fade(handle: number, to: number, seconds: number): void;
  /**
   * Set a sound's volume (0–1) now.
   * @graphNode Set sound volume
   * @graphDefault volume 1
   */
  setVolume(handle: number, volume: number): void;
  /**
   * Set a sound's pitch — its playback rate, 0.25–4 (1: as recorded; it plays faster or slower too).
   * @graphNode Set sound pitch
   * @graphDefault pitch 1
   */
  setPitch(handle: number, pitch: number): void;
  /**
   * Loop a sound or let it end at the end of its clip.
   * @graphNode Set sound loop
   */
  setLoop(handle: number, loop: boolean): void;
  /**
   * Whether a sound is still playing (its finished event has not happened).
   * @graphNode Sound playing
   * @graphPure
   */
  playing(handle: number): boolean;
  /**
   * A sound's volume now (its fade included; 0 when it is not playing).
   * @graphNode Sound volume
   * @graphPure
   */
  volumeOf(handle: number): number;
  /**
   * True in the step after a sound finished (it ended or was stopped).
   * @graphNode Sound finished
   * @graphPure
   */
  finished(handle: number): boolean;
  /**
   * The sounds that finished in the previous step (handle, asset, reason "ended" or "stopped").
   * @graphNode skip a list of records; the Sound finished node checks one handle
   */
  events(): readonly AudioFinishedEvent[];
  /**
   * Play an audio asset as the music track (looped), crossfading over `fadeSeconds` (1); null fades to silence. The scripts then own the music until `releaseMusic`. The track belongs to the script's object (`options.owner`: `scene`, `none`): when that goes, the music is released over the same fade.
   * @graphNode Set music
   * @graphLabel assetId track
   * @graphAsset assetId audio
   * @graphDefault fadeSeconds 1
   */
  music(assetId: string | null, fadeSeconds?: number, options?: AudioMusicOptions): void;
  /**
   * Give the music back to the host (silence: the engine has no level-flow music), crossfading over `fadeSeconds` (1).
   * @graphNode Release music
   * @graphDefault fadeSeconds 1
   */
  releaseMusic(fadeSeconds?: number): void;
  /**
   * Play a stinger (a short musical phrase) once over the music: the track ducks to `duck` (0.3) while it plays and comes back after it, both over `fade` seconds (0.25). Returns its handle.
   * @graphNode Play stinger
   * @graphLabel assetId sound
   * @graphAsset assetId audio
   */
  stinger(assetId: string, options?: AudioStingerOptions): number;
  /**
   * Duck the music to `level` (0–1; 0.3) over `seconds` (0.25) until `unduck`. The deepest duck alive wins (a stinger's, dialogue voice's).
   * @graphNode Duck music
   * @graphDefault level 0.3
   * @graphDefault seconds 0.25
   */
  duck(level: number, seconds?: number): void;
  /**
   * End the script's music duck over `seconds` (0.25).
   * @graphNode Unduck music
   * @graphDefault seconds 0.25
   */
  unduck(seconds?: number): void;
  /**
   * Who picks the music (the scripts or the host), the scripts' track and the duck now.
   * @graphNode Music state
   * @graphPure
   */
  musicState(): AudioMusicState;
  /**
   * Mix a bus (sfx, music, voice, ui) to `volume` (0–1) over `seconds` (0), on top of the player's volume setting.
   * @graphNode Set bus volume
   * @graphDefault volume 1
   * @graphDefault seconds 0
   */
  setBusVolume(bus: 'sfx' | 'music' | 'voice' | 'ui', volume: number, seconds?: number): void;
  /**
   * The scripts' mix of a bus now (1 unless set).
   * @graphNode Bus volume
   * @graphPure
   */
  busVolume(bus: 'sfx' | 'music' | 'voice' | 'ui'): number;
  /**
   * Stop every sound on `bus` (sfx, music, voice, ui; every bus when absent) over `fadeSeconds` (0), whoever started it; on the music bus (or every bus) the scripts' music track is released too. Returns how many sounds it stopped.
   * @graphNode Stop all sounds
   * @graphDefault fadeSeconds 0
   */
  stopAll(bus?: 'sfx' | 'music' | 'voice' | 'ui', fadeSeconds?: number): number;
}
```

<a id="script-type-behavior-effects"></a>
## `BehaviorEffects`

```ts
/** `ctx.effects` — play visual effects (presentation only, never part of the simulation). */
export interface BehaviorEffects {
  /**
   * Play a project effect (particles) once: on `entityId` (it follows the object; `position` is then an offset from it) or, without one, at `position` in world metres. `params` override its public parameters. Returns a handle for `stop`, or 0 when refused (a bad id, more than 32 plays in one step).
   * @graphNode Play effect
   * @graphLabel effectId effect
   */
  play(effectId: string, options?: { position?: readonly number[]; entityId?: string; params?: Readonly<Record<string, number | readonly number[] | string>> }): number;
  /**
   * Stop spawning: a play's handle, or an object's id (every effect playing on it, its effect component included). Living particles finish their lifetimes.
   * @graphNode Stop effect
   */
  stop(target: number | string): void;
}
```

<a id="script-type-behavior-decals"></a>
## `BehaviorDecals`

```ts
/** `ctx.decals` — marks scripts leave on surfaces (presentation only, never part of the simulation). */
export interface BehaviorDecals {
  /**
   * Leave a projected decal (a bullet hole, a footprint, a scorch mark): the `decal` of prefab `prefabId` (its first object carrying one), centred on `position` (world metres) and facing out of the surface along `normal` (it projects back along it; absent: up), turned `angle` degrees about the normal, its box scaled by `scale`. With `entityId` it sticks to that object (`position` and `normal` in the object's own space) and goes with it. It fades out after `lifetime` seconds (absent: when the transient budget, `DECAL_TRANSIENT_BUDGET` decals, needs its place: the oldest fade first). Returns a handle for `remove`, or 0 when refused (a prefab without a projected decal, more than 32 spawns in one step).
   * @graphNode Spawn decal
   * @graphLabel prefabId prefab
   */
  spawn(prefabId: string, options?: { position?: readonly number[]; normal?: readonly number[]; angle?: number; scale?: number; lifetime?: number; entityId?: string }): number;
  /**
   * Fade spawned decals out now: a spawn's handle, or an object's id (every decal spawned on it).
   * @graphNode Remove decal
   */
  remove(target: number | string): void;
}
```

<a id="script-type-behavior-save"></a>
## `BehaviorSave`

```ts
/** `ctx.save` — values a script keeps in the player's save (≤ 64 keys, ≤ 4 KB each as JSON). */
export interface BehaviorSave {
  /**
   * The value kept under `key` (undefined when there is none).
   * @graphPure
   * @graphNode Saved value
   */
  get(key: string): unknown;
  /**
   * Keep a value under `key`; `false` when it does not fit (a bad key, 64 keys, 4 KB).
   * @graphNode Save value
   */
  set(key: string, value: unknown): boolean;
  /**
   * Forget the value under `key`.
   * @graphNode Remove saved value
   */
  remove(key: string): void;
  /**
   * The keys of the kept values.
   * @graphPure
   * @graphNode Saved keys
   */
  keys(): string[];
}
```

<a id="script-type-behavior-debug"></a>
## `BehaviorDebug`

```ts
/**
 * `ctx.debug` — project debug commands (a test or debug tool, the
 * in-game console and `tl_game_control` run them). A command runs inside the
 * simulation step as part of the step's input, so a recording replays it.
 */
export interface BehaviorDebug {
  /**
   * Declare the debug command `name` (the first declaration fixes its
   * arguments; calling it again every step is how a script listens) and get
   * the calls made to it in this step — in the `intent` phase; the other
   * phases see none. With `handler`, it also runs once per call, right here.
   * Every script instance that declares the command receives each call.
   * Engine limits: 32 commands per game; a second declaration with other
   * arguments throws.
   * @graphNode skip a debug command is declared in code (typed arguments, an optional handler)
   */
  command(name: string, options?: DebugCommandOptions, handler?: (args: DebugCommandArgs) => void): readonly DebugCommandArgs[];
}
```

<a id="script-type-behavior-splines"></a>
## `BehaviorSplines`

```ts
/**
 * The splines of the loaded scenes (objects carrying `spline`), in the world
 * as their objects were placed.
 */
export interface BehaviorSplines {
  /**
   * Metres along an object's spline (null when the object carries none or is not loaded).
   * @graphPure
   * @graphNode Spline length
   */
  length(entityId: string): number | null;
  /**
   * The place and cross-section `distance` metres along an object's spline (clamped to its ends; a closed one wraps), or null without one.
   * @graphPure
   * @graphNode Spline point at
   */
  at(entityId: string, distance: number): SplinePose | null;
  /**
   * The nearest place on an object's spline to a world position (`level`: measured across the ground, x and z only), or null without one.
   * @graphPure
   * @graphNode Nearest on spline
   */
  nearest(entityId: string, position: readonly [number, number, number], options?: { level?: boolean }): SplineNearestInfo | null;
}
```

<a id="script-type-behavior-voxels"></a>
## `BehaviorVoxels`

```ts
/**
 * The voxel worlds of the loaded scenes (`ctx.voxels`). Its own reads and
 * changes act on the first world loaded; `world(name)` reaches the others.
 */
export interface BehaviorVoxels extends Omit<BehaviorVoxelWorld, 'name'> {
  /** The loaded worlds' names, in load order. */
  worlds(): readonly string[];
  /**
   * A loaded world by name (null: no loaded scene names it).
   * @graphNode skip a world handle; the voxel nodes act on the first world loaded
   */
  world(name: string): BehaviorVoxelWorld | null;
  /** The changes swapped in since the previous step, every world's, in swap order. */
  readonly changes: readonly VoxelChange[];
  /** The `whenResident` waits answered at this step's start. */
  readonly waits: readonly VoxelWaitAnswer[];
  /** The saves (`save()`) answered at this step's start. */
  readonly saves: readonly VoxelSaveAnswer[];
  /** The paths (`findPath`) answered at this step's start, in the order asked. */
  readonly paths: readonly VoxelPathAnswer[];
  /** The reaches (`reach`) answered at this step's start, in the order asked. */
  readonly reaches: readonly VoxelReachAnswer[];
  /** The restored chunks found made on other world files than now, since the previous step, and whether the save was kept there. */
  readonly mismatches: readonly VoxelMismatch[];
}
```

<a id="script-type-behavior-water"></a>
## `BehaviorWater`

```ts
/**
 * The fluids of the loaded voxel worlds: depth, surface height (with the waves the fluid draws), flow and the fluid at
 * a point, the first surface a ray crosses, and the objects that went in or came out. Reads give null where no world
 * is loaded there or no fluid is near.
 */
export interface BehaviorWater {
  /**
   * The fluid at a world position: in it, or under it within 4 m through open air (a point over a lake reads the lake
   * with a negative depth). Null where neither, or where the world is not loaded.
   * @graphNode skip a fluid's answer is an object, which a graph output cannot take yet
   */
  at(x: number, y: number, z: number): WaterAt | null;
  /**
   * The first fluid surface (with its waves) a ray from `origin` along `direction` crosses within `maxDistance`
   * metres (at most 256), from above or below. Null: none.
   * @graphNode skip a hit is an object, which a graph output cannot take yet
   */
  raycast(origin: readonly [number, number, number], direction: readonly [number, number, number], maxDistance: number): WaterHit | null;
  /**
   * Every object's fluid enter and leave events of the previous step, in order (characters and gravity bodies).
   * @graphNode skip events are a list, which a graph output cannot take yet
   */
  events(): readonly FluidEventRecord[];
}
```

<a id="script-type-behavior-intent"></a>
## `BehaviorIntent`

```ts
export type BehaviorIntent = ControlMoveIntent | ControlJumpIntent | TransformIntent | PoseIntent | RespawnIntent | CharacterMoveIntent | CharacterPlaceIntent | CharacterEnableIntent;
```

<a id="script-type-behavior-log-level"></a>
## `BehaviorLogLevel`

```ts
/** The `ctx.log` levels. */
export type BehaviorLogLevel = 'info' | 'warn' | 'error';
```

<a id="script-type-behavior-camera"></a>
## `BehaviorCamera`

```ts
/**
 * `ctx.camera` — the virtual cameras (the `virtualCamera`
 * component): which is live, their rig values, shake and screen↔world
 * projection. Changes take effect at the end of the step (the camera brain
 * resolves the live camera after every script has run); reads and the
 * projection use the camera as resolved at the end of the previous step.
 * The projection uses normalized screen coordinates — x 0 (left) to 1
 * (right), y 0 (top) to 1 (bottom) — and the viewport aspect the host
 * reports.
 */
export interface BehaviorCamera {
  /**
   * Enable a virtual camera and bring it in front of the cameras of its priority (it goes live unless a higher priority is enabled). `false` when there is no such camera.
   * @graphNode Activate camera
   * @graphLabel cameraId camera
   */
  activate(cameraId: string, options?: CameraBlendOptions): boolean;
  /**
   * Disable a virtual camera (the view blends to the next one, or to the default pose when none is left).
   * @graphNode Deactivate camera
   * @graphLabel cameraId camera
   */
  deactivate(cameraId: string, options?: CameraBlendOptions): boolean;
  /**
   * Set a camera's priority (−1000–1000; the enabled camera with the highest is live).
   * @graphNode Set camera priority
   * @graphLabel cameraId camera
   */
  setPriority(cameraId: string, priority: number): boolean;
  /**
   * Point a camera at another target entity ('' for none).
   * @graphNode Set camera target
   * @graphLabel cameraId camera
   * @graphLabel entityId target
   */
  setTarget(cameraId: string, entityId: string): boolean;
  /**
   * Set a camera's rig values (each optional): distance, yaw, pitch (kept within its pitch limits), progress and railSpeed of a rail camera, field of view, letterbox, the orbit point, the target offset.
   * @graphNode Set camera rig
   * @graphLabel cameraId camera
   */
  set(
    cameraId: string,
    params: {
      distance?: number;
      yaw?: number;
      pitch?: number;
      progress?: number;
      railSpeed?: number;
      fovY?: number;
      letterbox?: number;
      point?: readonly number[];
      targetOffset?: readonly number[];
    },
  ): boolean;
  /**
   * Turn a camera by whole steps (an orbit-a-point camera: its turn step; positive turns left).
   * @graphNode Turn camera
   * @graphLabel cameraId camera
   * @graphDefault steps 1
   */
  turn(cameraId: string, steps: number): boolean;
  /**
   * Shake the view: up to `amplitude` metres (and `rotation` degrees), `frequency` times a second (default 8), fading out over `seconds`. Seeded: the same run shakes the same way (`seed` picks another pattern).
   * @graphNode Shake camera
   * @graphDefault amplitude 0.2
   * @graphDefault seconds 0.5
   * @graphDefault frequency 8
   * @graphDefault rotation 0
   * @graphDefault seed 0
   */
  shake(amplitude: number, seconds: number, frequency?: number, rotation?: number, seed?: number): void;
  /**
   * Change see-through (each field optional; the rest stay as the project or an earlier call set them): what stands between the camera and a subject thins to a dither in a soft circle round it. Whether it is on is the live camera's choice (its occlusion mode) until a call names `enabled`, which then holds over every camera; `enabled: null` gives it back to the cameras. `subjects` are entity ids (as many as you like; the view fades round the nearest few); null or an empty list goes back to the live camera's target. Radius and softness are shares of the view's height and of the radius, maxFade stays below 1, depthMargin is metres nearer the camera than the subject's body along each pixel's own view ray, fadeTime seconds, padding the metres the camera-to-body volume is widened by when the subject's occluders are found (only what stands in that volume fades). Lasts until the next call or a new run. `false` (nothing changed) for a wrong argument.
   * @graphNode Set see-through
   * @graphDefault enabled true
   */
  setSeeThrough(params: { enabled?: boolean | null; subjects?: readonly string[] | null; radius?: number; softness?: number; maxFade?: number; depthMargin?: number; fadeTime?: number; padding?: number }): boolean;
  /**
   * The live virtual camera, or null while none is (the view holds the default pose).
   * @graphPure
   * @graphNode Live camera
   */
  live(): string | null;
  /**
   * A blend between two cameras is in progress.
   * @graphPure
   * @graphNode Camera blending
   */
  blending(): boolean;
  /**
   * A virtual camera's live rig values, or null when there is no such camera.
   * @graphPure
   * @graphNode Camera state
   * @graphLabel cameraId camera
   */
  get(cameraId: string): BehaviorCameraState | null;
  /**
   * Where a world point appears on screen (x, y 0–1 from the top left), how far in front of the camera it is, and whether it is in view.
   * @graphPure
   * @graphNode World to screen
   */
  worldToScreen(position: readonly number[]): { x: number; y: number; depth: number; onScreen: boolean };
  /**
   * The ray from the camera through a screen point (x, y 0–1 from the top left): its origin and unit direction.
   * @graphPure
   * @graphNode Screen to ray
   * @graphDefault x 0.5
   * @graphDefault y 0.5
   */
  screenToRay(x: number, y: number): { origin: readonly [number, number, number]; direction: readonly [number, number, number] };
}
```

<a id="script-type-behavior-sockets"></a>
## `BehaviorSockets`

```ts
/**
 * `ctx.sockets` — objects riding on named nodes (bones or any
 * node) of other objects' models. The simulation places an attached object
 * at the end of every step, after the animators, so it follows the target's
 * animation in Play, the worker and the export alike.
 */
export interface BehaviorSockets {
  /**
   * Attach an object to a node of the target's model, with an optional offset in the node's space (position [x, y, z], rotation quaternion [x, y, z, w], scale [x, y, z]). Without a target the object's own Socket component is used. False (and a warning in the play log) when refused: an unknown object, target or node, a loop, or a physics body.
   * @graphNode Attach to socket
   * @graphLabel entityId object
   * @graphLabel targetId target
   * @graphLabel node node
   */
  attach(entityId: string, targetId?: string, node?: string, position?: readonly number[], rotation?: readonly number[], scale?: readonly number[]): boolean;
  /**
   * Detach an object from its socket: it stays where the node left it (keepWorld, the default) or snaps back to its transform from before the attach. False when it was not attached.
   * @graphNode Detach from socket
   * @graphLabel entityId object
   * @graphDefault keepWorld true
   */
  detach(entityId: string, keepWorld?: boolean): boolean;
  /**
   * The socket an object rides on (the target object and the node's name), or null.
   * @graphPure
   * @graphNode Socket of
   * @graphLabel entityId object
   */
  attachedTo(entityId: string): { readonly target: string; readonly nodeName: string } | null;
  /**
   * A node's world position and rotation now (the target's model posed by its animator), or null when the target, its model or the node is missing — e.g. where a muzzle or a hand is.
   * @graphPure
   * @graphNode Node pose
   * @graphLabel targetId target
   * @graphLabel node node
   */
  nodePose(targetId: string, node: string): { readonly position: readonly [number, number, number]; readonly rotation: readonly [number, number, number, number] } | null;
}
```

<a id="script-type-behavior-materials"></a>
## `BehaviorMaterials`

```ts
/**
 * `ctx.materials` — graph-material parameters per object while the game runs.
 * `param` is a parameter key of the object's graph materials (public ones
 * only); `materialId` limits a call to one of its materials. Writes are
 * refused (`false`) for an object that wears no graph material with that
 * parameter, a value that does not fit the parameter (type, range, a texture
 * outside the game), or at the engine limit of 4,096 writes per step.
 */
export interface BehaviorMaterials {
  /**
   * Set a parameter on one object: a number (float), 2–4 numbers (vec2–4), "#rrggbb" (colour) or a texture asset id of the game ("" for none). Other objects wearing the material keep their values. False when refused.
   * @graphNode Set material parameter
   * @graphLabel param parameter
   * @graphLabel materialId material
   */
  set(entityId: string, param: string, value: unknown, materialId?: string): boolean;
  /**
   * A parameter's value on an object now: what a script set, else the object's authored override, else the material's default (null: no such parameter, or a data parameter).
   * @graphPure
   * @graphNode Material parameter
   * @graphLabel param parameter
   * @graphLabel materialId material
   */
  get(entityId: string, param: string, materialId?: string): unknown;
  /**
   * Put a parameter (or, without one, every parameter scripts set) of an object back to its authored value; a data parameter back to its starting cells.
   * @graphNode Reset material parameter
   * @graphLabel param parameter
   * @graphLabel materialId material
   */
  reset(entityId: string, param?: string, materialId?: string): boolean;
  /**
   * Write a rectangle of cells of a data parameter: x, y, width, height in cells (cell [0, 0] sits at UV (0, 0)); bytes = RGBA 0–255 per cell, row by row from y (width × height × 4 numbers). False when refused (outside the grid, wrong length).
   * @graphNode Write material data
   * @graphLabel param parameter
   * @graphLabel materialId material
   * @graphDefault w 1
   * @graphDefault h 1
   * @graphType bytes list
   */
  setData(entityId: string, param: string, x: number, y: number, w: number, h: number, bytes: readonly number[], materialId?: string): boolean;
  /**
   * One cell of a data parameter on an object as [r, g, b, a] (0–255), or null (no such parameter or cell).
   * @graphPure
   * @graphNode Material data cell
   * @graphLabel param parameter
   * @graphLabel materialId material
   */
  getData(entityId: string, param: string, x: number, y: number, materialId?: string): number[] | null;
}
```

<a id="script-type-behavior-saves"></a>
## `BehaviorSaves`

```ts
/**
 * `ctx.saves` — the project's save document and its slots, and the project
 * settings document. Requires a save schema in the project (Project → Saves);
 * without one every call answers false / empty.
 */
export interface BehaviorSaves {
  /**
   * The save document's schema version (0: the project declares no save schema).
   * @graphPure
   * @graphNode Save version
   */
  readonly version: number;
  /**
   * How many slots the game offers.
   * @graphPure
   * @graphNode Save slot count
   */
  readonly slotCount: number;
  /**
   * Replace the project's save document (any JSON value); false when it is not JSON or larger than 1 MiB.
   * @graphNode Write save document
   */
  write(doc: unknown): boolean;
  /**
   * The project's save document (a copy; null before one is written or loaded).
   * @graphPure
   * @graphNode Save document
   */
  read(): unknown;
  /**
   * Save to a slot at the end of this step (the document and the engine sections of the schema);
   * the outcome arrives in `results()`. `meta.meta`: the game's own fields for the slot card (names → texts; the record at most 4 KiB as JSON).
   * False for a slot the game does not have or a meta that does not fit.
   * @graphNode Save to slot
   */
  save(slot: number, meta?: SaveMeta): boolean;
  /**
   * Load a slot: when storage answers, the document is migrated and restored at the end of that step
   * (the outcome in `results()`).
   * @graphNode Load slot
   */
  load(slot: number): boolean;
  /**
   * Delete a slot (the outcome in `results()`).
   * @graphNode Delete slot
   */
  delete(slot: number): boolean;
  /**
   * The used slots with what they show (title, chapter, location, play time, when, picture, the game's own `meta` fields).
   * @graphPure
   * @graphNode Save slots
   */
  slots(): readonly SaveSlotInfo[];
  /**
   * Whether the slot list has arrived from storage (it is empty before).
   * @graphPure
   * @graphNode Save slots ready
   */
  ready(): boolean;
  /**
   * The outcomes that arrived this step (saves, loads and deletes).
   * @graphPure
   * @graphNode Save results
   */
  results(): readonly SaveResult[];
  /**
   * The player's storage: whether the browser keeps the game's saves under disk pressure (`persisted`, asked for
   * at the first save) and the site's `usage` and `quota` in bytes; null where the browser does not say.
   * @graphPure
   * @graphNode Save storage
   */
  storage(): SaveStorageInfo;
  /**
   * Play time in seconds (restored with a loaded save).
   * @graphPure
   * @graphNode Play time
   */
  playSeconds(): number;
  /**
   * Register the migration a save schema names: `migrate(doc, fromVersion)` returns the document one
   * version later. Call it every step (or once at the start); the last registration counts.
   * @graphNode skip a migration is a function (code)
   */
  migration(name: string, migrate: (doc: unknown, fromVersion: number) => unknown): boolean;
  /**
   * A value of the project settings document (its default until the player changes it).
   * @graphPure
   * @graphNode Setting
   */
  setting(key: string): boolean | number | string | null;
  /**
   * The whole project settings document (a copy).
   * @graphPure
   * @graphNode Settings document
   */
  settings(): Record<string, boolean | number | string>;
  /**
   * Change a value of the project settings document (kept in the player's browser; an engine setting
   * it drives — volume, quality — applies at once). False when the key is unknown or the value does not fit.
   * @graphNode Set setting
   */
  setSetting(key: string, value: boolean | number | string): boolean;
}
```

<a id="script-type-behavior-assets"></a>
## `BehaviorAssets`

```ts
/**
 * `ctx.assets` — load assets by id, address or label and let them go.
 * A load answers at once with a handle; the assets arrive while the game
 * plays (the simulation never waits) and the handle's state says when they
 * are ready. Release every handle you load: what it holds stays in memory
 * until then.
 */
export interface BehaviorAssets {
  /**
   * Start loading the asset or resource with this id or address, or every one with this label.
   * Returns the handle (0 when the key is not an id, an address or a label). The state is 'loading'
   * until the assets are ready, a later step.
   * @graphNode Load assets
   * @graphLabel key id, address or label
   */
  load(key: string): number;
  /**
   * Let go of what a handle loaded (a handle still loading is let go once it arrives). False for an unknown or released handle.
   * @graphNode Release assets
   */
  release(handle: number): boolean;
  /**
   * A handle's state: 'loading', 'ready', 'failed', or null for an unknown or released handle.
   * @graphPure
   * @graphNode Assets state
   */
  state(handle: number): AssetHandleState | null;
  /**
   * True once a handle's assets are loaded.
   * @graphPure
   * @graphNode Assets ready
   */
  ready(handle: number): boolean;
  /**
   * The ids a ready handle loaded (the assets and resources its key named, in id order); empty otherwise.
   * @graphNode skip a list of ids; read a known id with Assets ready
   */
  ids(handle: number): readonly string[];
  /**
   * Why a failed handle failed ('' otherwise).
   * @graphPure
   * @graphNode Assets error
   */
  error(handle: number): string;
}
```

<a id="script-type-behavior-ui"></a>
## `BehaviorUi`

```ts
export interface BehaviorUi {
  /**
   * Publish a value at a view-model path ("hud.hp", "party.0.name"): a number, text (≤ 1024), true/false, null, a list (≤ 256) or an object (≤ 64 keys). `false` for a bad path or value, or past the view model's 64 KiB.
   * @graphNode Set UI value
   */
  set(path: string, value: unknown): boolean;
  /**
   * The published value at a path (null when there is none).
   * @graphPure
   * @graphNode UI value
   */
  get(path: string): unknown;
  /**
   * Remove a path from the view model (`false` when it was not there).
   * @graphNode Clear UI value
   */
  clear(path: string): boolean;
  /**
   * Show a UI document (on top of its layer; `layer` and `modal` override the document's). `false` when there is no such document.
   * @graphNode Show UI
   * @graphLabel docId document
   */
  show(docId: string, options?: { layer?: number; modal?: boolean }): boolean;
  /**
   * Hide a shown UI document (`false` when it was not shown).
   * @graphNode Hide UI
   * @graphLabel docId document
   */
  hide(docId: string): boolean;
  /**
   * The document is shown.
   * @graphPure
   * @graphNode UI shown
   * @graphLabel docId document
   */
  isShown(docId: string): boolean;
  /**
   * Play a tween of a document (on a widget, or the whole document). Presentation only.
   * @graphNode Play UI tween
   * @graphLabel docId document
   */
  play(docId: string, tween: string, widgetId?: string): boolean;
  /**
   * Move the keyboard/gamepad focus to a widget of a shown document; `index` names the list item the widget is in (absent: the first such widget). `false` for an unknown document, a bad widget id or index.
   * @graphNode Focus UI widget
   * @graphLabel docId document
   * @graphLabel widgetId widget
   * @graphLabel index list item
   */
  focus(docId: string, widgetId: string, index?: number): boolean;
  /**
   * The view the UI is drawn over: its size in CSS px, its aspect (width / height) and the device pixels per CSS px. Read from the page each frame (not simulation state: a replay in another window reads that window's); 1280 × 720 at 1 until the page reported it.
   * @graphPure
   * @graphNode UI view
   */
  view(): BehaviorUiView;
  /**
   * The UI events of this step (clicks, submits, focus changes, shows and hides), in order.
   * @graphPure
   * @graphNode UI events
   */
  events(): readonly BehaviorUiEvent[];
  /**
   * The first UI event of this step with this name (a button's or an input's event), or null.
   * @graphPure
   * @graphNode UI event
   */
  event(name: string): BehaviorUiEvent | null;
}
```

<a id="script-type-behavior-stats"></a>
## `BehaviorStats`

```ts
/**
 * `ctx.stats` (and `$flow.stats` in UI documents): how the game runs on this
 * device, measured by the page over its last stats window. Presentation, not
 * simulation state: not in the digest or a save; a replay on another device
 * reads that device's. All zero until the first window ends.
 */
export interface BehaviorStats {
  /** Frames drawn per second over the window. */
  readonly fps: number;
  /** The time from one frame to the next (ms). */
  readonly frameMs: BehaviorStatsTime;
  /** The page thread's work per frame (ms): the simulation's steps when it runs on the page, the frame's host work and the draw calls' submission. */
  readonly cpuMs: BehaviorStatsTime;
  /** The GPU's time per frame (ms) from timestamp queries; null where the browser or GPU has none (not measured). */
  readonly gpuMs: BehaviorStatsTime | null;
  /** Draw calls of the last frame. */
  readonly drawCalls: number;
  /** Triangles of the last frame. */
  readonly triangles: number;
  /** Texture bytes resident on the GPU (streamed and fixed, images inside models included). */
  readonly textureBytes: number;
  /** The texture budget (bytes; the setting texture_budget_mb). */
  readonly textureBudgetBytes: number;
  /** Geometry bytes of the loaded models. */
  readonly geometryBytes: number;
  /** Objects in the simulation. */
  readonly entities: number;
  /** The quality level drawn: its id ("low", "medium", "high", or one of the project's own levels). */
  readonly quality: string;
  /** The frame-rate cap the page draws under (30, 60 or 120 fps), or null for none (the display's rate). */
  readonly frameRateCap: number | null;
  /** Occlusion culling in the last frame (the project's occlusion_culling setting, its quality level's). */
  readonly occlusion: BehaviorStatsOcclusion;
  /** The lighting drawn: its tier, live or saved, settled (reported again as soon as it changes). */
  readonly lighting: BehaviorStatsLighting;
  /** The window the times are measured over (ms). */
  readonly windowMs: number;
}
```

<a id="script-type-behavior-display"></a>
## `BehaviorDisplay`

```ts
/**
 * `ctx.display`: the frame-rate cap — the most frames per second the page
 * draws, so a game that needs no more than 30 or 60 does not drain a phone's
 * battery at the display's 120 Hz. Game time is unaffected (the simulation
 * keeps its fixed step). Presentation, not simulation state: not in the
 * digest or a save; a game keeps a player's choice in its settings document
 * (a settings field bound to `frameRateCap`). Starts at the project's
 * `frame_rate_cap` setting.
 */
export interface BehaviorDisplay {
  /**
   * The cap in frames per second (30, 60 or 120), or null for none (the display's rate).
   * @graphNode Frame-rate cap
   */
  readonly frameRateCap: number | null;
  /**
   * Cap the frame rate at 30, 60 or 120 fps, or null (or 0) for none (the display's rate); false for any other value (nothing changes).
   * @graphNode Set frame-rate cap
   */
  setFrameRateCap(fps: number | null): boolean;
}
```
