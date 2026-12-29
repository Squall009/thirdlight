# Script API types (from `InputDeviceStatus`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every declaration the script API reaches, as the runtime declares it (doc comments included), in the order the API reaches them.

<a id="script-type-input-device-status"></a>
## `InputDeviceStatus`

```ts
/** The device the player used last (a key, the mouse, or a gamepad button or stick). */
export interface InputDeviceStatus {
  readonly kind: InputDeviceKind;
  /** The gamepad's id as the browser reports it (clipped to 64 characters); absent for the keyboard and mouse. */
  readonly id?: string;
  /** The gamepad family its labels show: the player's pad style when one is chosen, else the detected one (absent for the keyboard and mouse). */
  readonly family?: GamepadFamily;
  /** The family detected from the pad's id, while the player's pad style forces another one's labels (a gamepad only). */
  readonly detectedFamily?: GamepadFamily;
  /** No gamepad is there for this player now: theirs was unplugged, or they have pressed nothing on one yet (the next free gamepad a button is pressed on is theirs). */
  readonly missing?: true;
  /** What the gamepad can do past its buttons and sticks: shake (`ctx.input.rumble`), push back with its triggers (`setTriggerResistance`, …), tell of the fingers on its touchpad (`touches`). */
  readonly rumble?: true;
  readonly triggers?: true;
  readonly touchpad?: true;
  /** It could do more than it does: the game may use it directly once the player allows it (a button with the engine action `connectPad`). */
  readonly connectable?: true;
  /** The browser is about to ask the player for it, or waits for a click or a key to do so (a gamepad's button is neither). */
  readonly connecting?: true;
  /** It could not be used directly the last time that was tried. */
  readonly connectFailed?: true;
}
```

<a id="script-type-input-action-status"></a>
## `InputActionStatus`

```ts
/** One project action with the player's current bindings. */
export interface InputActionStatus {
  readonly name: string;
  readonly type: 'button' | 'axis1d' | 'axis2d';
  /** gameplay, ui or one of the project's own input maps. */
  readonly map: string;
  readonly bindings: readonly InputBindingStatus[];
  /** The player changed this action's bindings (they differ from the project's). */
  readonly changed?: boolean;
}
```

<a id="script-type-input-device-kind"></a>
## `InputDeviceKind`

```ts
/** The device the player used last: keyboard and mouse are one device. */
export type InputDeviceKind = 'keyboardMouse' | 'gamepad';
```

<a id="script-type-input-glyph"></a>
## `InputGlyph`

```ts
/**
 * What to show for a binding: a label a player reads ("Space", "A", "Cross",
 * "Left button"), an icon id of the engine's generic glyph set (`key`,
 * `pad-south`, `mouse-left`, …) and the project's own image when it has one.
 * A composite binding (two or four keys) also lists its parts.
 */
export interface InputGlyph {
  readonly label: string;
  readonly icon: string;
  readonly image?: string;
  readonly parts?: readonly InputGlyphPart[];
}
```

<a id="script-type-input-rebind-event"></a>
## `InputRebindEvent`

```ts
/**
 * What became of a binding request: a rebind `started` (listening),
 * `rebound`, `cancelled` (the cancel key), `timeout`, `refused` (it does not
 * fit the action, or it conflicts under the refuse policy — `conflicts` says
 * with what), `reset`, or the player `profile` changed.
 */
export interface InputRebindEvent {
  readonly type: 'started' | 'rebound' | 'cancelled' | 'timeout' | 'refused' | 'reset' | 'profile';
  readonly action?: string;
  readonly index?: number;
  readonly part?: InputBindingPart;
  /** The new binding's label (rebound). */
  readonly label?: string;
  readonly reason?: string;
  readonly conflicts?: readonly InputBindingConflict[];
  /** The bindings of these actions moved to make room (swap policy). */
  readonly swapped?: readonly string[];
  readonly profile?: string;
}
```

<a id="script-type-input-rebind-target"></a>
## `InputRebindTarget`

```ts
/** A rebind's target: an action, which of its bindings and (composites) which part. */
export interface InputRebindTarget {
  readonly action: string;
  readonly index: number;
  readonly part?: InputBindingPart;
}
```

<a id="script-type-input-rebind-options"></a>
## `InputRebindOptions`

```ts
/** Options of a listen-for-input rebind (`ctx.input.rebind`). */
export interface InputRebindOptions {
  /** Which of the action's bindings (its index in `bindings()`); absent: the first one of the device. */
  readonly index?: number;
  /** A composite binding's part (negative/positive, up/down/left/right). */
  readonly part?: InputBindingPart;
  /** The device to listen to (absent: the device used last). Keyboard and mouse listen together. */
  readonly device?: InputDeviceKind;
  /** When the input is already used in the same map: swap (default), refuse or allow. */
  readonly policy?: RebindConflictPolicy;
  /** The key that cancels listening (a KeyboardEvent.code; default Escape). */
  readonly cancelKey?: string;
  /** Seconds to listen before giving up (default 10; 1–60). */
  readonly timeout?: number;
}
```

<a id="script-type-health-event-record"></a>
## `HealthEventRecord`

```ts
/** A change of an object's health (seen in the step after it happened). */
export interface HealthEventRecord {
  readonly type: 'damaged' | 'healed' | 'died';
  /** The object whose health changed. */
  readonly entity: string;
  /** damaged/healed: how much it changed (died: 0). */
  readonly amount: number;
  /** Its health after the change. */
  readonly current: number;
  /** What caused it (an object id, or any text a script passed; '' when none). */
  readonly source: string;
  readonly stepIndex: number;
}
```

<a id="script-type-patrol-event-record"></a>
## `PatrolEventRecord`

```ts
/** A patroller turned around (at a wall, a ledge, the end of its waypoints, or by a script). */
export interface PatrolEventRecord {
  readonly type: 'turned';
  readonly entity: string;
  readonly reason: 'wall' | 'ledge' | 'end' | 'script';
  /** The direction it walks in now (a unit vector). */
  readonly direction: readonly [number, number, number];
  readonly stepIndex: number;
}
```

<a id="script-type-collect-event-record"></a>
## `CollectEventRecord`

```ts
/** A collectible was collected (by the character) or came back. */
export interface CollectEventRecord {
  readonly type: 'collected' | 'restored';
  readonly entity: string;
  readonly counter: string;
  /** collected: what it added (restored: 0). */
  readonly amount: number;
  /** collected: the object that collected it ('' on restored). */
  readonly by: string;
  readonly stepIndex: number;
}
```

<a id="script-type-fluid-event-record"></a>
## `FluidEventRecord`

```ts
/**
 * A body or character went into a fluid or came out of it (seen in the step after it happened, in `ctx.events` of
 * the scripts owning the object and in `ctx.water.events()`). Its lowest point is what crosses: a character's feet,
 * a gravity body's underside, the origin of another object with an `interactor` (what scripts move); it counts as in a tenth of a metre under the cells' level and out a tenth over it, so a
 * body bobbing at the surface does not go in and out.
 */
export interface FluidEventRecord {
  readonly type: 'fluidEnter' | 'fluidLeave';
  /** The object. */
  readonly entity: string;
  /** The fluid's voxel material id. */
  readonly material: number;
  /** Where it crossed: its lowest point's x and z, the surface's height with the waves (world metres). */
  readonly point: readonly [number, number, number];
  /** Its speed along Y as it crossed (m/s; negative: falling in). */
  readonly speed: number;
  readonly stepIndex: number;
}
```

<a id="script-type-behavior-random-stream"></a>
## `BehaviorRandomStream`

```ts
/**
 * One seeded random number stream (`ctx.random`, `ctx.random.stream(name)`).
 * Replay-safe: the numbers come from the project's `random_seed` setting mixed with the
 * script id, the object's id and the stream name, and advance only when drawn — a replay,
 * the simulation worker and the page all draw the same numbers. Each new run starts over.
 */
export interface BehaviorRandomStream {
  /**
   * A number in [0, 1) (a multiple of 2^-32).
   * @graphNode Seeded random
   */
  next(): number;
  /**
   * A number in [min, max).
   * @graphNode Seeded random range
   * @graphDefault max 1
   */
  range(min: number, max: number): number;
  /**
   * A whole number from `min` to `max`, both included (the bounds are rounded inward).
   * @graphNode Seeded random integer
   * @graphDefault max 6
   */
  int(min: number, max: number): number;
  /**
   * True with probability `p` (0: never, 1: always).
   * @graphNode Seeded chance
   * @graphDefault p 0.5
   */
  chance(p: number): boolean;
  /**
   * One item of `list` chosen evenly, or `undefined` when it is empty.
   * @graphNode skip a list's random item is Seeded random integer with the list's Get item
   */
  pick<T>(list: readonly T[]): T | undefined;
}
```

<a id="script-type-body-motion"></a>
## `BodyMotion`

```ts
/** How an object with a physics body or a character body moves (`ctx.body.get`). */
export interface BodyMotion {
  /** m/s. */
  readonly velocity: readonly [number, number, number];
  /** rad/s about each world axis. */
  readonly spin: readonly [number, number, number];
  /** kg (its parts' included). */
  readonly weight: number;
  /** It came to rest: nothing moves it until something touches it (a person: nobody pushes it, and it stands where it belongs). */
  readonly asleep: boolean;
}
```

<a id="script-type-character-walk-options"></a>
## `CharacterWalkOptions`

```ts
/** `ctx.character.walkTo`'s options. */
export interface CharacterWalkOptions {
  /** At the run speed. */
  run?: boolean;
  /** How near the mark counts as arrived (m, 0.01–100; absent: 0.1). */
  arrive?: number;
  /** Degrees about +Y to face once arrived (absent: as it walked in). */
  facing?: number;
  /** The player controller's object (absent: this script's own character, else the first player's). */
  entityId?: string;
}
```

<a id="script-type-behavior-look-value"></a>
## `BehaviorLookValue`

```ts
/**
 * A look override (`ctx.look.set`): an emissive glow and a tint
 * multiplied into the object's own colour, on every mesh under the object.
 */
export interface BehaviorLookValue {
  /** The glow colour ('#rrggbb'). */
  emissive?: string;
  /** How strongly it glows (0–4; absent with a glow colour: 1). */
  emissiveIntensity?: number;
  /** A colour ('#rrggbb') multiplied into the object's own colour. */
  tint?: string;
}
```

<a id="script-type-audio-play-options"></a>
## `AudioPlayOptions`

```ts
/** Options of `ctx.audio.play`. */
export interface AudioPlayOptions {
  /** 0–1 (1). */
  volume?: number;
  /** Loop until stopped (false). */
  loop?: boolean;
  /** Playback rate, 0.25–4 (1: as recorded; 2: an octave up and twice as fast). */
  pitch?: number;
  /** The bus (sfx). */
  bus?: 'sfx' | 'music' | 'voice' | 'ui';
  /** Seconds to fade in from silence (0). */
  fadeIn?: number;
  /** Positional: follow this entity (`position` is then an offset from it). */
  entityId?: string;
  /** Positional: world position in metres (or the offset from `entityId`). */
  position?: readonly number[];
  /** Positional: linear, inverse or exponential (linear). */
  distanceModel?: 'linear' | 'inverse' | 'exponential';
  /** Positional: full volume within this distance, m (2). */
  refDistance?: number;
  /** Positional: silent (linear) or no more fading (others) beyond this distance, m (30). */
  maxDistance?: number;
  /** Positional: how fast it fades (1). */
  rolloff?: number;
  /**
   * Positional: how muffled it is, 0 (never: a sound that is to be heard
   * through walls) to 1, whatever lies in between. Absent: walls, closed
   * doors and what else has a collider between it and the listener muffle it,
   * and it opens up as they do.
   */
  muffle?: number;
  /**
   * How much of it the place the listener is in echoes, 0–1. Absent: 1 for a
   * sound with `position` or `entityId`, 0 for one without (a menu, a radio
   * in the player's ear); 1 gives the player's own shot the room's echo.
   */
  echo?: number;
  /**
   * How late it may still start, in ms (500): a sound whose file is not
   * ready when it is played starts when it is, unless that is later than
   * this; then it is dropped (the audio observation says which happened).
   * 0: now or never. The simulation's timing never waits for it.
   */
  maxLateMs?: number;
  /**
   * What the sound belongs to (`object`): it stops when the script's object
   * leaves the game (its scene unloads or reloads, a spawned copy is
   * destroyed); `scene`: when the object's scene unloads or reloads (a
   * spawned copy's: with the copy); `none`: it plays until stopped.
   */
  owner?: 'object' | 'scene' | 'none';
  /** Seconds it fades out over when its owner stops it (0). */
  fadeOut?: number;
}
```

<a id="script-type-audio-finished-event"></a>
## `AudioFinishedEvent`

```ts
/** A script sound's end (`ctx.audio.events()`), seen in the step after it happened. */
export interface AudioFinishedEvent {
  readonly kind: 'finished';
  readonly handle: number;
  readonly assetId: string;
  /** `ended`: it played to its end; `stopped`: a script stopped it (after its fade). */
  readonly reason: 'ended' | 'stopped';
}
```

<a id="script-type-audio-music-options"></a>
## `AudioMusicOptions`

```ts
/** Options of `ctx.audio.music`. */
export interface AudioMusicOptions {
  /** What the track belongs to (`object`; see `AudioPlayOptions.owner`): when it goes, the music is released over the track's fade. */
  owner?: 'object' | 'scene' | 'none';
}
```

<a id="script-type-audio-stinger-options"></a>
## `AudioStingerOptions`

```ts
/** Options of `ctx.audio.stinger`. */
export interface AudioStingerOptions {
  /** 0–1 (1). */
  volume?: number;
  /** The music's level under it, 0–1 (0.3). */
  duck?: number;
  /** Seconds to duck and to come back (0.25). */
  fade?: number;
  /** How late it may still start, in ms (500; see `AudioPlayOptions.maxLateMs`). */
  maxLateMs?: number;
  /** What it belongs to (`object`; see `AudioPlayOptions.owner`). */
  owner?: 'object' | 'scene' | 'none';
  /** Seconds it fades out over when its owner stops it (0). */
  fadeOut?: number;
}
```

<a id="script-type-audio-music-state"></a>
## `AudioMusicState`

```ts
/** A script's view of the music (`ctx.audio.musicState()`). */
export interface AudioMusicState {
  /** Who picks the track: the scripts (after `music`), or the host (`flow`: the engine has no level flow, so nothing plays then). */
  readonly owner: 'script' | 'flow';
  /** The scripts' track (null: silence, or the host owns it). */
  readonly track: string | null;
  /** The music duck now (1 = not ducked). */
  readonly duck: number;
}
```

<a id="script-type-effect-params-result"></a>
## `EffectParamsResult`

```ts
/** `ctx.effects.setParams`' answer: the parameters changed, or why none was. */
export type EffectParamsResult = { readonly ok: true; readonly changed: number } | { readonly ok: false; readonly reason: EffectParamsRefusal; readonly message: string };
```

<a id="script-type-debug-command-options"></a>
## `DebugCommandOptions`

```ts
/** How a script declares a debug command (`ctx.debug.command(name, options)`). */
export interface DebugCommandOptions {
  /** One line the console and tools show (at most 120 characters). */
  readonly description?: string;
  /** The arguments in order (at most 8; the console also takes them by position). */
  readonly args?: readonly DebugCommandArgSpec[];
}
```

<a id="script-type-debug-command-args"></a>
## `DebugCommandArgs`

```ts
/** The arguments of one debug command call. */
export type DebugCommandArgs = Readonly<Record<string, DebugCommandArg>>;
```

<a id="script-type-spline-pose"></a>
## `SplinePose`

```ts
/** A place on a spline and its cross-section (world metres, unit vectors). */
export interface SplinePose {
  /** Metres along the curve from its start (wrapped on a closed curve, clamped on an open one). */
  readonly distance: number;
  readonly position: readonly [number, number, number];
  /** Along the curve. */
  readonly tangent: readonly [number, number, number];
  /** Across to the right, turned by the roll. */
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
  /** Metres across, and degrees of roll. */
  readonly width: number;
  readonly roll: number;
}
```

<a id="script-type-spline-nearest-info"></a>
## `SplineNearestInfo`

```ts
/** The nearest place on a spline to a point. */
export interface SplineNearestInfo {
  /** Metres along the curve. */
  readonly distance: number;
  readonly position: readonly [number, number, number];
  /** Metres from the point to the curve. */
  readonly offset: number;
}
```

<a id="script-type-behavior-voxel-world"></a>
## `BehaviorVoxelWorld`

```ts
/** One voxel world of the loaded scenes. */
export interface BehaviorVoxelWorld {
  /** The world's name (its `voxelWorld` component's `world`). */
  readonly name: string;
  /**
   * The voxel at a world position, or null where the world is not loaded there (never air for that). Inside a
   * structure: its voxel where its cell is not air, else the world's own.
   * @graphPure
   * @graphNode Voxel at
   */
  get(x: number, y: number, z: number): VoxelValue | null;
  /**
   * How much of the light a cell at a world position blocks, 0 (open) to 1 (solid): the world's own voxels joined
   * with the props marked `affectsLighting` standing in it (never part of the voxels, never saved). In a structure's
   * cell that is not air, the structure's own coverage. Null where the world is not loaded there, or the cell's piece
   * is not built yet.
   * @graphPure
   * @graphNode Light coverage at
   */
  coverageAt(x: number, y: number, z: number): number | null;
  /**
   * The first voxel a ray meets from `origin` along `direction` (metres; any length) within `maxDistance` metres,
   * or null. The ray steps from cell face to cell face (never between two cells that touch only by an edge); past
   * the full-detail ring it continues through the coarser levels and the far field drawn, so a ray toward a
   * distant mountain still meets it (`far`, cells of 2 m and more there). What stops it is `options.stop`:
   * `solid` (default: a voxel drawn as a body, what a pick hits) or `light` (one that blocks light: half covered or
   * more). Liquid, openings and air never stop it; where nothing is loaded it passes as through air. Structures are
   * met exactly, each in its own turned grid: `grid` names the one met (0: the world's own cells), `cell` its cell in
   * that grid, `normal` the face in world space.
   * @graphNode skip a ray's origin and direction are points, which a graph input cannot take yet
   */
  raycast(origin: readonly [number, number, number], direction: readonly [number, number, number], maxDistance: number, options?: VoxelRayOptions): VoxelRayHit | null;
  /**
   * The open region the cell at a world position is in: its id, whether it is enclosed, its volume (m³), whether the
   * cell is under open sky, and its portals (door and window openings), and the structure whose box holds the point
   * (`grid`). Null where the cell is solid, or the world is not loaded there or its regions are not stitched yet (a
   * moment after a chunk arrives or an edit lands).
   * @graphNode skip a region is an object, which a graph output cannot take yet
   */
  regionAt(x: number, y: number, z: number): VoxelRegionInfo | null;
  /**
   * The portals (door and window openings) of a region by its id (`regionAt`'s), each with its box and the regions
   * it joins; of a portal's id, that portal. Empty when the id is not a region now (an edit split or joined it).
   * @graphNode skip a portal list is a list of objects, which a graph output cannot take yet
   */
  portalsOf(regionId: number): readonly VoxelPortalInfo[];
  /**
   * Asks for a way a walker can go from `from` to `to` (world metres: where it stands or its middle; the standing
   * place under it, to 2 m, or beside it, is taken). Returns the query's id, answered in `ctx.voxels.paths` at a
   * later step: its waypoints, length and how it ended. Walks over standing places (free cells on what supports, as
   * tall and as wide as the walker), one cell (0.5 m) up or down a step (stairs), round corners (never across one);
   * through doorways, not props; into and out of structures by their doors.
   * @graphNode skip a path's points are a list, which a graph output cannot take yet
   */
  findPath(from: readonly [number, number, number], to: readonly [number, number, number], options?: VoxelWalkOptions): number;
  /**
   * Asks for every place a walker can stand within `maxDistance` metres walked from `from`, structures' rooms
   * through their doors included. Returns the query's id,
   * answered in `ctx.voxels.reaches` at a later step: how many, their box and floor area (with `points: true`, each
   * place's middle at its floor).
   * @graphNode skip a reach's answer is an object, which a graph output cannot take yet
   */
  reach(from: readonly [number, number, number], maxDistance: number, options?: VoxelWalkOptions & { readonly points?: boolean }): number;
  /**
   * The surface at a world position and what the voxels say of it: the surface the point is on, in or up to 2 m over
   * (open air; any depth of water or gas, so a swimmer reads the bed). A structure's surface under the point answers
   * before the world's own (`grid`). Null where there is no surface there, or the world is not loaded there (with
   * `distances`, anywhere within 8 m).
   * @graphNode skip a surface is an object, which a graph output cannot take yet
   */
  surfaceAt(x: number, y: number, z: number, options?: VoxelSurfaceOptions): VoxelSurface | null;
  /**
   * The material record of the voxel at a world position (null where the world is not loaded there, the cell is air,
   * or its id has no material record in the build).
   * @graphNode skip a material record is an object, which a graph output cannot take yet
   */
  materialAt(x: number, y: number, z: number): VoxelMaterialInfo | null;
  /**
   * The material record a voxel material id is (null: no material in the build has that id).
   * @graphNode skip a material record is an object, which a graph output cannot take yet
   */
  materialOf(id: number): VoxelMaterialInfo | null;
  /**
   * Write a voxel into every cell of a region (readable at once; meshes and colliders follow in one swap): a
   * structure's cells there that are not air take it in the structure, the world's own cells everywhere else (none
   * inside a structure's solid cell).
   * @graphNode skip a region is a point, a box or a ball, which a graph input cannot take yet
   */
  set(region: VoxelRegion, voxel: VoxelWrite): VoxelEditResult;
  /**
   * Empty every cell of a region to air: the world's own cells and every structure's whose centres lie in it (a dig
   * through a house's wall into the ground opens both).
   * @graphNode skip a region is a point, a box or a ball, which a graph input cannot take yet
   */
  dig(region: VoxelRegion): VoxelEditResult;
  /**
   * Hit what is built in a region: every built voxel there loses integrity and shows its material's next look
   * (cracks, then what it breaks through), one with none left is gone, the voxels round it are worn too, and its
   * rubble falls to the ground under it. Ground, water and openings are left as they are.
   * @graphNode skip a region is a point, a box or a ball, which a graph input cannot take yet
   */
  damage(region: VoxelRegion, hit: VoxelHit): VoxelDamageResult;
  /**
   * Change the material or wetness of the non-air cells of a region (the world's and every structure's), keeping their
   * shape and role (only shader data changes).
   * @graphNode skip a region is a point, a box or a ball, which a graph input cannot take yet
   */
  paint(region: VoxelRegion, paint: VoxelPaint): VoxelEditResult;
  /**
   * Whether every cell of a region is loaded (reads give values, changes are accepted).
   * @graphNode skip a region is a point, a box or a ball, which a graph input cannot take yet
   */
  isResident(region: VoxelRegion): boolean;
  /**
   * Waits for every cell of a region to be loaded: returns the wait's id, answered in `ctx.voxels.waits`
   * at a later step's start (resident, or not when the world unloaded first).
   * @graphNode skip a region is a point, a box or a ball, which a graph input cannot take yet
   */
  whenResident(region: VoxelRegion): number;
  /**
   * Which fields of the game's changes a save keeps (the world's `savedFields` until set; each run starts
   * with them again). False when the list names something else.
   * @graphNode skip a field list is a list of names, which a graph input cannot take yet
   */
  setSavedFields(fields: readonly VoxelField[]): boolean;
  /**
   * The distances the world streams with now (metres, the quality level applied).
   * @graphNode skip the distances are an object, which a graph output cannot take yet
   */
  rings(): VoxelRings;
  /**
   * Change the world's distances while the game runs (merged into its scene's; null: back to the scene's own).
   * Applied without a reload: the levels drawn change in one swap, chunks past a smaller load ring go.
   * @graphNode skip the distances are an object, which a graph input cannot take yet
   */
  setRings(change: VoxelRingChange | null): VoxelRingsResult;
  /**
   * Make a save of the game's changes to the world (its structures' too): returns the save's id, answered in
   * `ctx.voxels.saves` at a later step with the save's bytes (and the same as text for a save document).
   * @graphNode Save voxel changes
   */
  save(): number;
  /**
   * Restore a save (its bytes, or its text) in place of the game's changes: loaded cells read it at once,
   * the rest as they load. `onMismatch`: what wins where the world's files changed since the save (a structure's too;
   * the pieces of a structure the world no longer holds are reported and left out).
   * @graphNode skip a save is bytes, which a graph input cannot take
   */
  restore(save: Uint8Array | string, onMismatch: VoxelMismatchChoice): VoxelRestoreResult;
}
```

<a id="script-type-voxel-change"></a>
## `VoxelChange`

```ts
/** A change whose meshes, colliders and shader data were swapped in, or pieces of a world that arrived or left since the previous step. */
export interface VoxelChange {
  readonly world: string;
  readonly kind: VoxelChangeKind;
  /** The id the change's call answered with (0: a `loaded` or `unloaded` entry, which no call made). */
  readonly edit: number;
  /** The world's pieces whose derived data the swap replaced, or that arrived or left (each one's box; a structure's pieces as world boxes). */
  readonly chunks: readonly VoxelBox[];
  /** Meshes and colliders stand: only the shader data (a change of material or wetness) or the liquid's faces (a change only between air and liquid, or of a liquid's fill or material) were replaced. False on `loaded` and `unloaded`. */
  readonly shaderOnly: boolean;
}
```

<a id="script-type-voxel-wait-answer"></a>
## `VoxelWaitAnswer`

```ts
/** A `whenResident` wait's answer. */
export interface VoxelWaitAnswer {
  readonly wait: number;
  /** True: the region is loaded; false: its world unloaded first (or the region was not one). */
  readonly resident: boolean;
}
```

<a id="script-type-voxel-save-answer"></a>
## `VoxelSaveAnswer`

```ts
/** A `save()` answered. */
export interface VoxelSaveAnswer {
  readonly save: number;
  readonly world: string;
  readonly ok: boolean;
  /** The save (null when it failed): give it back to `restore`. */
  readonly bytes: Uint8Array | null;
  /** The same bytes as base64 text, for a save document (which holds JSON only); `restore` takes it too. */
  readonly text: string | null;
  /** The changed pieces of the world it holds. */
  readonly chunks: number;
  /** Why it failed. */
  readonly message?: string;
}
```

<a id="script-type-voxel-path-answer"></a>
## `VoxelPathAnswer`

```ts
/** A `findPath` answered (in `ctx.voxels.paths` at a later step). */
export interface VoxelPathAnswer {
  /** The id `findPath` returned. */
  readonly path: number;
  readonly world: string;
  readonly status: VoxelPathStatus;
  /**
   * Present (true) when the query read chunks whose walk was not made yet after waiting its bound: an answer asked
   * just after an edit waits for the edit to be in the walk (a few steps) and starts over; under edits that never stop
   * it answers from the world as it was, saying so here.
   */
  readonly stale?: true;
  /** Why nothing was walked: no place to stand near the start (`from`) or the end (`to`), a malformed point or option (`invalid`), no voxel world loaded (`no_world`). */
  readonly reason?: 'from' | 'to' | 'invalid' | 'no_world';
  /**
   * Its way as waypoints (world metres), start to end: each the middle of a standing cell at its floor, where the way
   * turns (a straight run is one segment; corners are kept, not pulled tight).
   */
  readonly points: readonly (readonly [number, number, number])[];
  /** Its length (m) along the cells walked. */
  readonly length: number;
  /** Places searched for it, steps it was served over and its ms in them. */
  readonly searched: number;
  readonly steps: number;
  readonly ms: number;
}
```

<a id="script-type-voxel-reach-answer"></a>
## `VoxelReachAnswer`

```ts
/** A `reach` answered (in `ctx.voxels.reaches` at a later step): the places a walker can stand within the distance. */
export interface VoxelReachAnswer {
  /** The id `reach` returned. */
  readonly reach: number;
  readonly world: string;
  /** `found`: every way within the distance is known; `unknown`: some way may go on into chunks not loaded yet; `unreachable`: no place to stand near the start. */
  readonly status: 'found' | 'unreachable' | 'unknown';
  readonly reason?: 'from' | 'invalid' | 'no_world';
  /** Present (true) as a path's {@link VoxelPathAnswer.stale}. */
  readonly stale?: true;
  /** The places (standing cells of 0.5 × 0.5 m) and the floor area they cover (m²). */
  readonly count: number;
  readonly area: number;
  /** The box of the places (their cells, world metres; null: none). */
  readonly bounds: VoxelBox | null;
  /** Each place's middle at its floor (world metres), when asked for (`points: true`), else null. */
  readonly points: readonly (readonly [number, number, number])[] | null;
  readonly searched: number;
  readonly steps: number;
  readonly ms: number;
}
```

<a id="script-type-voxel-mismatch"></a>
## `VoxelMismatch`

```ts
/** A restored piece of the world whose files changed since its save. */
export interface VoxelMismatch {
  readonly world: string;
  /**
   * Whose piece: 0 the world's own cells, else a structure's grid id. A piece of a structure the running world does
   * not hold (removed since the save) is reported and never applied (`kept` false): there are no cells to put it in.
   */
  readonly grid: number;
  /** The piece's box in world metres (a structure's turned box's bounds; of a structure not held, its box in its own grid's metres). */
  readonly chunk: VoxelBox;
  /** True: the player's cells were kept over the new files (`save`); false: the new files stand (`base`). */
  readonly kept: boolean;
}
```

<a id="script-type-nav-path-options"></a>
## `NavPathOptions`

```ts
/** Who walks, and how. */
export interface NavPathOptions {
  /** Half the walker's width (m, 0.15 to 1.5; default 0.3): it goes through a gap twice as wide, and no narrower one. */
  readonly radius?: number;
  /** How tall it is (m, 0.3 to 8; default 1.8), taken up to the next tenth: what hangs lower than this over a floor is in its way. */
  readonly height?: number;
  /** Ground to rather go round (at most 8): in front of who is on guard, where a fight is, round somebody to come at from behind. */
  readonly avoid?: readonly NavAvoid[];
}
```

<a id="script-type-nav-path-answer"></a>
## `NavPathAnswer`

```ts
/** A `findPath` answered (in `ctx.nav.paths` at a later step). */
export interface NavPathAnswer {
  /** The id `findPath` returned. */
  readonly path: number;
  readonly status: NavPathStatus;
  /**
   * Why there is no way, or none to the very point: there is no floor to stand on near the start (`from`) or the end
   * (`to`), a malformed point or option (`invalid`), too many ways asked for at once (`busy`), or no 3D physics world,
   * whose colliders are what one walks on (`no_physics`).
   */
  readonly reason?: 'from' | 'to' | 'invalid' | 'busy' | 'no_physics';
  /** Where it turns (world metres, on the floor), start to end: between two of them one walks straight. */
  readonly points: readonly (readonly [number, number, number])[];
  /** How long it is (m). */
  readonly length: number;
}
```

<a id="script-type-nav-places-options"></a>
## `NavPlacesOptions`

```ts
/** What a place to go to is to be like. */
export interface NavPlacesOptions {
  /** Half the width of who goes there, and how tall it is (m), as for `findPath`. */
  readonly radius?: number;
  readonly height?: number;
  /** No way to a place is longer (m; default 15, at most 50). */
  readonly within?: number;
  /** So many places at most (default 1, at most 16) ... */
  readonly count?: number;
  /** ... and so far from each other at least (m, default 1.5). */
  readonly gap?: number;
  /** Nobody who stands there is seen from these points (at most 8; world metres): the eyes of those one hides from. */
  readonly hiddenFrom?: readonly (readonly [number, number, number])[];
  /** How tall one is while one hides (m; default `height`): crouched, so that a low wall is enough. */
  readonly low?: number;
  /** All of these points (at most 8) are seen by one who stands there upright, or who hides there and takes a step aside. */
  readonly sees?: readonly (readonly [number, number, number])[];
  /** How high one's eyes are (m over the floor; default 0.93 of `height`). */
  readonly eyes?: number;
  /** No place is in one of these rounds (at most 16): where others stand or are going to, and too near to somebody. */
  readonly apart?: readonly { readonly at: readonly [number, number, number]; readonly radius: number }[];
  /** Only places on one side of a point: from `of` toward `toward`, and so many degrees round that way (1 to 360). To come at somebody from the side, or from behind. */
  readonly side?: { readonly of: readonly [number, number, number]; readonly toward: readonly [number, number, number]; readonly degrees: number };
  /** Ground the ways there rather go round (at most 8), as for `findPath`. */
  readonly avoid?: readonly NavAvoid[];
  /** The nearest first (`near`, the default), or any of them by chance (`any`): where somebody goes who strolls about. */
  readonly order?: 'near' | 'any';
}
```

<a id="script-type-nav-places-answer"></a>
## `NavPlacesAnswer`

```ts
/** A `findPlaces` answered (in `ctx.nav.places` at a later step). */
export interface NavPlacesAnswer {
  /** The id `findPlaces` returned. */
  readonly search: number;
  /** What was found, the nearest first (empty: there is no such place, or `reason` says why nobody looked). */
  readonly places: readonly NavPlace[];
  /** As for a way: there is no floor to stand on where one is (`from`), a malformed point or option, too many questions at once, or no 3D physics world. */
  readonly reason?: 'from' | 'invalid' | 'busy' | 'no_physics';
}
```

<a id="script-type-nav-avoid"></a>
## `NavAvoid`

```ts
/** Ground a way goes round where it can. */
export interface NavAvoid {
  /** Its middle. */
  readonly at: readonly [number, number, number];
  /** How far from its middle it reaches (m). */
  readonly radius: number;
  /** How much longer the way round may be: a metre through its middle counts as so many metres more, less toward its rim. */
  readonly cost: number;
}
```

<a id="script-type-walker-state"></a>
## `WalkerState`

```ts
/** What a walker does (`ctx.walker.get`). */
export interface WalkerState {
  readonly status: WalkStatus;
  /** m/s: how fast it walks now. */
  readonly speed: number;
  /** m: how far it still is along its way (null: it is on none, or its way is being looked for). */
  readonly left: number | null;
  /** Where it was sent last (null: nowhere). */
  readonly to: readonly [number, number, number] | null;
}
```

<a id="script-type-sensed-other"></a>
## `SensedOther`

```ts
/** What somebody knows of somebody else. */
export interface SensedOther {
  /** Who it is. */
  readonly other: string;
  /** Whether it sees them now. */
  readonly seen: boolean;
  /**
   * How sure it is that they are there (0 to 1). At 1 it has noticed them. Less is a glimpse, or something it heard:
   * enough to look that way, or to go and see.
   */
  readonly sure: number;
  /** Where their feet are (world metres): now, as long as it sees them, else where it saw or heard them last. */
  readonly at: readonly [number, number, number];
  /** m: how tall they were when it saw them last (0: it never has). */
  readonly height: number;
  /** The point of them that shows best, or was the last that did (world metres): the head of somebody behind a low wall. */
  readonly point: readonly [number, number, number];
  /** m/s: how fast they went when it saw them last. */
  readonly velocity: readonly [number, number, number];
  /** s: how long ago it saw or heard them last, or was told of them (0: it sees them). */
  readonly since: number;
  /** How it came to know where they are. */
  readonly by: 'sight' | 'hearing' | 'told';
  /** How much of them shows (0 to 1). */
  readonly share: number;
}
```

<a id="script-type-water-at"></a>
## `WaterAt`

```ts
/** The fluid at a point (`ctx.water.at`). */
export interface WaterAt {
  /** The point is under the surface (the waves included). */
  readonly inFluid: boolean;
  /** The fluid's voxel material id (`ctx.voxels.materialOf` names it). */
  readonly material: number;
  /** The surface's height over the point with the waves the fluid draws (world metres). */
  readonly surfaceY: number;
  /** The surface's height as the cells hold it, without waves (world metres). */
  readonly stillY: number;
  /** How far the point is under the surface (metres; negative: over it). */
  readonly depth: number;
  /** The bottom of the fluid in the point's column (world metres): its bed. */
  readonly bedY: number;
  /** The fluid's flow at the surface over the point (m/s, x, y, z; y is 0 but in a fall). */
  readonly flow: readonly [number, number, number];
  /** Its speed (m/s). */
  readonly speed: number;
  /** The surface's normal there with the waves (unit). */
  readonly normal: readonly [number, number, number];
  /** The fluid's density (kg/m³, its material's physics). */
  readonly density: number;
}
```

<a id="script-type-water-hit"></a>
## `WaterHit`

```ts
/** The first fluid surface a ray crosses (`ctx.water.raycast`). */
export interface WaterHit {
  /** Where it crosses (world metres). */
  readonly point: readonly [number, number, number];
  /** The surface's normal there with the waves (unit, up out of the fluid). */
  readonly normal: readonly [number, number, number];
  /** Metres along the ray. */
  readonly distance: number;
  readonly material: number;
  /** The ray came up out of the fluid (it started under the surface). */
  readonly fromBelow: boolean;
}
```

<a id="script-type-control-move-intent"></a>
## `ControlMoveIntent`

```ts
/**
 * `−1 ≤ value ≤ 1`, quantized at commit.
 * @graphNode Control move
 * @graphPhase intent
 */
export interface ControlMoveIntent {
  kind: 'control_move';
  /**
   * The player controller it drives — its object's id (a game with several
   * player controllers; absent: this script's own character, else the first,
   * so a one-player game never names it).
   * @graphNode skip the node drives its script's own character, else the first player controller (scripts may name another)
   */
  entityId?: string;
  value: number;
  /**
   * The move vector's second axis (forward, like a stick pushed up;
   * −1..1) — a 3D character walks along (value, y) as along the move input,
   * relative to the camera. Absent: 0.
   * @graphNode skip the node sets the move along one axis (scripts may pass y)
   */
  y?: number;
}
```

<a id="script-type-control-jump-intent"></a>
## `ControlJumpIntent`

```ts
/**
 * One `JumpPhase` value.
 * @graphNode Control jump
 * @graphPhase intent
 */
export interface ControlJumpIntent {
  kind: 'control_jump';
  /**
   * The player controller it drives — its object's id (a game with several
   * player controllers; absent: this script's own character, else the first,
   * so a one-player game never names it).
   * @graphNode skip the node drives its script's own character, else the first player controller (scripts may name another)
   */
  entityId?: string;
  value: JumpPhase;
}
```

<a id="script-type-transform-intent"></a>
## `TransformIntent`

```ts
/**
 * A position write on ONE owned entity axis set.
 * It may also set the rotation, as a `quaternion` or a `facing`
 * direction (fields in the order kind, entityId, position, quaternion, facing, up).
 * @graphNode Move object
 * @graphPhase transform
 */
export interface TransformIntent {
  kind: 'transform';
  entityId: string;
  position: { x?: number; y?: number; z?: number };
  /**
   * The rotation as a quaternion [x, y, z, w] (normalized when applied; not all zero).
   * One rotation form per intent.
   * @graphNode skip a quaternion is set by scripts; the node takes angles
   */
  quaternion?: readonly [number, number, number, number];
  /**
   * Turn the entity so its forward axis (+Z, the glTF forward) points along
   * this direction [x, y, z] (not all zero), its top towards `up`. One rotation form per intent.
   * @graphNode skip a facing is set by scripts; the node takes angles
   */
  facing?: readonly [number, number, number];
  /**
   * With `facing`, the direction the entity's top (+Y) leans towards
   * (default [0, 1, 0]; must not be parallel to `facing`).
   * @graphNode skip a facing is set by scripts; the node takes angles
   */
  up?: readonly [number, number, number];
}
```

<a id="script-type-pose-intent"></a>
## `PoseIntent`

```ts
/**
 * An owned entity's rotation (degrees: yaw about +Y,
 * pitch about +X, roll about +Z, applied yaw · pitch · roll; missing axes are
 * 0) and/or scale (one number, or [x, y, z]) — transform phase only, visual
 * (colliders keep their shape). Fields in the order kind, entityId,
 * rotation, scale; at least one of rotation and scale.
 * The rotation may instead be a `quaternion` or a `facing`
 * direction (order kind, entityId, rotation, quaternion, facing, up, scale;
 * exactly one of rotation, quaternion and facing when turning).
 * @graphNode Pose object
 * @graphPhase transform
 */
export interface PoseIntent {
  kind: 'pose';
  entityId: string;
  rotation?: { yaw?: number; pitch?: number; roll?: number };
  /**
   * The rotation as a quaternion [x, y, z, w] (normalized when applied; not all zero).
   * One rotation form per intent.
   * @graphNode skip a quaternion is set by scripts; the node takes angles
   */
  quaternion?: readonly [number, number, number, number];
  /**
   * Turn the entity so its forward axis (+Z, the glTF forward) points along
   * this direction [x, y, z] (not all zero), its top towards `up`. One rotation form per intent.
   * @graphNode skip a facing is set by scripts; the node takes angles
   */
  facing?: readonly [number, number, number];
  /**
   * With `facing`, the direction the entity's top (+Y) leans towards
   * (default [0, 1, 0]; must not be parallel to `facing`).
   * @graphNode skip a facing is set by scripts; the node takes angles
   */
  up?: readonly [number, number, number];
  scale?: number | [number, number, number];
}
```

<a id="script-type-respawn-intent"></a>
## `RespawnIntent`

```ts
/**
 * Kill the player (intent phase; ignored unless the run is playing).
 * @graphNode Respawn player
 * @graphPhase intent
 */
export interface RespawnIntent {
  kind: 'respawn';
  /**
   * The player controller it drives — its object's id (a game with several
   * player controllers; absent: this script's own character, else the first,
   * so a one-player game never names it).
   * @graphNode skip the node drives its script's own character, else the first player controller (scripts may name another)
   */
  entityId?: string;
}
```

<a id="script-type-character-move-intent"></a>
## `CharacterMoveIntent`

```ts
/**
 * Walk the player character this step along a
 * world direction on the ground (x, z; a length above 1 counts as 1 — its
 * length scales the walk speed), replacing the move input; `run` uses the run
 * speed. Intent phase.
 * @graphNode Walk character
 * @graphPhase intent
 */
export interface CharacterMoveIntent {
  kind: 'character_move';
  /**
   * The player controller it drives — its object's id (a game with several
   * player controllers; absent: this script's own character, else the first,
   * so a one-player game never names it).
   * @graphNode skip the node drives its script's own character, else the first player controller (scripts may name another)
   */
  entityId?: string;
  x: number;
  z: number;
  run?: boolean;
}
```

<a id="script-type-character-place-intent"></a>
## `CharacterPlaceIntent`

```ts
/**
 * Teleport the player character (its origin) to a point,
 * stopping its motion; it falls from there. Intent phase; it takes effect
 * before the controller runs in the same step, with the placement of scene
 * arrivals and respawns (from rest: velocity and jump reset); a character
 * on a plane is placed on it.
 * @graphNode Place character
 * @graphPhase intent
 */
export interface CharacterPlaceIntent {
  kind: 'character_place';
  /**
   * The player controller it drives — its object's id (a game with several
   * player controllers; absent: this script's own character, else the first,
   * so a one-player game never names it).
   * @graphNode skip the node drives its script's own character, else the first player controller (scripts may name another)
   */
  entityId?: string;
  /** Where its origin goes, [x, y, z] (m; on a plane, its coordinate along the plane's normal is the plane's). */
  position: readonly [number, number, number];
  /**
   * The way it faces once placed, in degrees about +Y (0 faces
   * +Z) — what `ctx.physics.characterState().facing` reads, so a saved facing
   * restores. Absent: it keeps facing as it was.
   */
  facing?: number;
}
```

<a id="script-type-character-enable-intent"></a>
## `CharacterEnableIntent`

```ts
/**
 * Switch the character controller off (the
 * character stays where it is: no input, no gravity — a cutscene or a
 * dialogue) or back on. Lasts until changed or
 * the run restarts. Intent phase.
 * @graphNode Enable character
 * @graphPhase intent
 */
export interface CharacterEnableIntent {
  kind: 'character_enable';
  /**
   * The player controller it drives — its object's id (a game with several
   * player controllers; absent: this script's own character, else the first,
   * so a one-player game never names it).
   * @graphNode skip the node drives its script's own character, else the first player controller (scripts may name another)
   */
  entityId?: string;
  enabled: boolean;
}
```
