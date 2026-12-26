# Script API types (from `PointerSample`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every declaration the script API reaches, as the runtime declares it (doc comments included), in the order the API reaches them.

<a id="script-type-pointer-sample"></a>
## `PointerSample`

```ts
/**
 * One pointer sample. Positions are fractions of the game view
 * (x 0 left → 1 right, y 0 top → 1 bottom — the camera's screen
 * coordinates), quantized to 1e-4; with a locked cursor the position is the
 * view's centre and only the movement counts. Buttons are bits: 1 left,
 * 2 right, 4 middle.
 */
export interface PointerSample {
  readonly x: number;
  readonly y: number;
  /** Movement since the last sample, as fractions of the view's width / height (y down); absent 0. */
  readonly dx?: number;
  readonly dy?: number;
  /** Wheel notches since the last sample (positive towards the user); absent 0. */
  readonly wheel?: number;
  /** Buttons held now (bits); absent 0. */
  readonly buttons?: number;
  /** Buttons that went down / up since the last sample (a click between two samples sets both); absent 0. The runtime also derives them from `buttons`. */
  readonly pressed?: number;
  readonly released?: number;
  /** The pointer is over the game view; absent true. */
  readonly over?: boolean;
  /** The cursor is locked (hidden, held in the view); absent false. */
  readonly locked?: boolean;
  /**
   * The pointer is over a UI element that takes it (a project UI
   * document's button, input or modal backdrop, the engine pause panel) — a
   * press there went to the UI, not the game; absent false.
   */
  readonly overUi?: boolean;
}
```

<a id="script-type-input-press"></a>
## `InputPress`

```ts
/**
 * A button that went down (`ctx.input.anyPressed()`): its device and code —
 * a key's `KeyboardEvent.code` (`KeyK`, `Space`), a mouse button (`left`,
 * `right`, `middle`) or a standard-layout pad button (`button0` … `button31`).
 */
export interface InputPress {
  readonly device: 'keyboard' | 'mouse' | 'gamepad';
  readonly code: string;
}
```

<a id="script-type-debug-command-call"></a>
## `DebugCommandCall`

```ts
/** One debug command call carried by an input frame. */
export interface DebugCommandCall {
  /** The command a script registered (`ctx.debug.command(name, …)`). */
  readonly name: string;
  /** Its arguments by name: numbers, text (≤ 256 characters) or true/false. */
  readonly args: Readonly<Record<string, DebugCommandArg>>;
}
```

<a id="script-type-save-event"></a>
## `SaveEvent`

```ts
/**
 * One storage entry of an input frame (the host's answer to a request, or the
 * slot list): part of the input, so a recording replays it.
 */
export type SaveEvent =
  | { readonly kind: 'slots'; readonly slots: readonly SaveSlotInfo[] }
  | { readonly kind: 'saved'; readonly slot: number; readonly ok: boolean; readonly reason?: string; readonly code?: SaveStorageCode }
  | { readonly kind: 'deleted'; readonly slot: number; readonly ok: boolean; readonly reason?: string; readonly code?: SaveStorageCode }
  | { readonly kind: 'loaded'; readonly slot: number; readonly ok: boolean; readonly reason?: string; readonly save?: ProjectSaveFile; readonly code?: SaveStorageCode }
  /** The settings document was not kept (it still applies for this session). */
  | { readonly kind: 'settings'; readonly ok: false; readonly reason: string; readonly code: SaveStorageCode }
  | ({ readonly kind: 'storage' } & SaveStorageInfo);
```

<a id="script-type-input-status-entry"></a>
## `InputStatusEntry`

```ts
/** The frame entry (every field optional; sent when it changed). */
export interface InputStatusEntry {
  readonly device?: InputDeviceStatus;
  readonly actions?: readonly InputActionStatus[];
  readonly events?: readonly InputRebindEvent[];
  /** The player profile whose bindings are in effect. */
  readonly profile?: string;
  /** The game's page was hidden (true: another tab, minimised) or shown again (false); sent when it changes. */
  readonly hidden?: boolean;
}
```

<a id="script-type-dialogue-input-record"></a>
## `DialogueInputRecord`

```ts
/** One dialogue input carried by an input frame (from the dialogue UI's buttons, a tool, a test). */
export interface DialogueInputRecord {
  readonly kind: DialogueInputKind;
  /** choose: the option's index among those shown. */
  readonly index?: number;
}
```

<a id="script-type-asset-handle-answer"></a>
## `AssetHandleAnswer`

```ts
/** The host's answer to one load: part of the input, so a recording replays it. */
export interface AssetHandleAnswer {
  readonly handle: number;
  readonly ok: boolean;
  /** The ids of the assets and resources the key named (ok only). */
  readonly assets?: readonly string[];
  /** Why the load failed (not ok only). */
  readonly message?: string;
}
```

<a id="script-type-net-event-record"></a>
## `NetEventRecord`

```ts
/** One network event as input (`ActionFrame.net`): the connection, the kind, the arrival time (ms, the host's clock). */
export interface NetEventRecord {
  /** The connection (`NetConnection.id`). */
  readonly c: number;
  readonly k: NetEventKind;
  /** When it arrived (ms on the host's clock). */
  readonly t: number;
  /** A message's bytes (message only). */
  readonly d?: Uint8Array;
  /** A close's code (close only). */
  readonly code?: number;
  /** A close's reason or an error's message. */
  readonly reason?: string;
}
```

<a id="script-type-net-sent-record"></a>
## `NetSentRecord`

```ts
/**
 * One message a step sent, as a recording keeps it (`ActionFrame.netSent`):
 * the connection, the length and the bytes, or for a secret send (a
 * password) the length only — a secret's bytes are never stored.
 */
export interface NetSentRecord {
  /** The connection (`NetConnection.id`). */
  readonly c: number;
  /** The message's length (bytes). */
  readonly n: number;
  /** The bytes (absent for a secret send). */
  readonly d?: Uint8Array;
  /** A secret send: only its length is kept. */
  readonly s?: true;
}
```

<a id="script-type-jump-phase"></a>
## `JumpPhase`

```ts
/** The four jump phases. */
export type JumpPhase = 'none' | 'pressed' | 'held' | 'released';
```

<a id="script-type-intent-transform-write"></a>
## `IntentTransformWrite`

```ts
/** One committed transform write in commit order. */
export interface IntentTransformWrite {
  moduleId: string;
  entityId: string;
  position: { x?: number; y?: number; z?: number };
}
```

<a id="script-type-controller-stance"></a>
## `ControllerStance`

```ts
export type ControllerStance = (typeof CONTROLLER_STANCES)[number];
```

<a id="script-type-controller-intents"></a>
## `ControllerIntents`

```ts
/** One player controller's channels of a step (the `IntentSet` fields a controller reads). */
export interface ControllerIntents {
  readonly move: number | null;
  readonly jump: JumpPhase | null;
  readonly moveY?: number | null;
  readonly characterMove?: { readonly x: number; readonly z: number; readonly run: boolean } | null;
  readonly characterPlace?: { readonly x: number; readonly y: number; readonly z: number } | null;
  readonly characterEnabled?: boolean | null;
  readonly characterStance?: ControllerStance | null;
  readonly impulse?: { readonly x: number; readonly y: number; readonly z: number };
  readonly characterYaw?: number;
  readonly inputHeld?: boolean;
}
```

<a id="script-type-vec2"></a>
## `Vec2`

```ts
export interface Vec2 {
  x: number;
  y: number;
}
```

<a id="script-type-character-move-result3-d"></a>
## `CharacterMoveResult3D`

```ts
/** The port's per-step character result. */
export interface CharacterMoveResult3D {
  requested: PhysicsVec3;
  applied: PhysicsVec3;
  position: PhysicsVec3;
  grounded: boolean;
  supportNormal: PhysicsVec3;
  contacts: { ground: boolean; wall: boolean; head: boolean; steepSlope: boolean };
  /** Which way each wall it ran into faces (length 1; the one it met first comes first). Absent: it ran into none. */
  walls?: readonly PhysicsVec3[];
  snapped: boolean;
  groundEntityId?: string | null;
  /** How far a moving (kinematic) body moved into the character this step; the correction may exceed the request by this much. */
  kinematicSlack?: number;
}
```

<a id="script-type-physics-plane"></a>
## `PhysicsPlane`

```ts
/**
 * The plane a body is locked to: its normal's world axis (X or Z) and where
 * it lies along that axis (m). The project model's `plane` field.
 */
export type PhysicsPlane = PlaneLock;
```

<a id="script-type-physics-query-filter"></a>
## `PhysicsQueryFilter`

```ts
/** Which objects a 3D query sees (every part optional; absent: all colliders). */
export interface PhysicsQueryFilter {
  /** Only objects carrying at least one of these tags. */
  tags?: readonly string[];
  /** Only colliders in at least one of these collision layers ("default": colliders that list no layers). */
  layers?: readonly string[];
  /** Objects to skip (their ids). */
  exclude?: readonly string[];
}
```

<a id="script-type-raycast-hit"></a>
## `RaycastHit`

```ts
/** A ray hit on the caller's plane (`raycast` with {x, y}): the object, the distance and the surface normal in the plane. */
export interface RaycastHit {
  entityId: string;
  distance: number;
  normal: Vec2;
}
```

<a id="script-type-physics-hit"></a>
## `PhysicsHit`

```ts
/** A 3D ray or pick hit. */
export interface PhysicsHit {
  /** The object whose collider was hit. */
  entityId: string;
  /** Where the ray hit [x, y, z]. */
  point: [number, number, number];
  /** The surface normal there [x, y, z] (unit). */
  normal: [number, number, number];
  /** Metres from the ray's origin. */
  distance: number;
}
```

<a id="script-type-character-state3-d"></a>
## `CharacterState3D`

```ts
/** The 3D player character's state (`ctx.physics.characterState`). */
export interface CharacterState3D {
  /** Its origin (m). */
  readonly position: PhysicsVec3;
  /** How fast it moved in the last step (m/s; its actual motion, collisions included). */
  readonly velocity: PhysicsVec3;
  /** Standing on something. */
  readonly grounded: boolean;
  /** What it touched: ground, a wall, its head, a slope too steep to walk. */
  readonly contacts: { readonly ground: boolean; readonly wall: boolean; readonly head: boolean; readonly steepSlope: boolean };
  /** The normal of what it stands on (up when in the air). */
  readonly supportNormal: PhysicsVec3;
  /** The object it stands on, or null. */
  readonly groundEntityId: string | null;
  /** Its controller is on (a script may switch it off). */
  readonly enabled: boolean;
  /** Climbing onto a ledge (input is ignored until it is up). */
  readonly climbing: boolean;
  /** It swims (in a fluid deep enough: its controller's swim depth). */
  readonly swimming: boolean;
  /** Whether it stands, crouches or lies down (its controller's stances; from the step it starts to change). */
  readonly stance: 'stand' | 'crouch' | 'prone';
  /** How tall it is now (m): its capsule's whole height, lower while it crouches or lies down, its feet in place. */
  readonly height: number;
  /** The way it faces, in degrees about the up axis (0: +Z). */
  readonly facing: number;
}
```

<a id="script-type-world-transform-options"></a>
## `WorldTransformOptions`

```ts
/** `ctx.world.transform` options: the space the transform is read in (default `local`, to the parent). */
export interface WorldTransformOptions {
  space?: 'local' | 'world';
}
```

<a id="script-type-scene-load-options"></a>
## `SceneLoadOptions`

```ts
/**
 * Options of one scene load. `at` offsets the scene's root
 * entities (world units). Loads are keyed by scene id today; the batch shape
 * leaves room for keyed, repeated (instanced) loads of one scene later.
 */
export interface SceneLoadOptions {
  at?: readonly [number, number, number];
  /**
   * Scenes unloaded when this one is in (a transition). They
   * stay drawn until the loaded scene replaces them in the same step, so the
   * view never shows an empty world.
   */
  unload?: readonly string[];
  /** Seconds the view fades out before the swap and back in after it (0–5; absent: 0, no fade). */
  fade?: number;
  /** The fade's colour ("#rrggbb"; absent: black). */
  fadeColor?: string;
  /**
   * Whether the load is a transition that ends only once the scene is ready (`ctx.scenes.ready`): its voxel worlds
   * drawn and presented by the page round the camera, their light there settled, colliding round the players, their
   * far field in view, their shaders built. Until then `ctx.scenes.transition()` stays non-null in its `loading` phase (the scene is in, its
   * unloads done) and the view stays faded out, so a loading screen bound to the transition lifts on a drawn scene;
   * after `SCENE_READY_WAIT_S` (30 s of game time) it ends anyway and says so (a `scene_ready_timeout` problem and a
   * warning naming what was still waited for). On a scene already loaded and not yet ready it holds the view the same
   * way. Absent: true (every load waits, as the start scenes at Play's start and a trigger's transition do); `false`:
   * the transition ends as the scene arrives (a scene loaded in the background, nothing to hide).
   */
  waitReady?: boolean;
}
```

<a id="script-type-scene-status"></a>
## `SceneStatus`

```ts
/** Where a scene is in its load cycle. */
export type SceneStatus = 'unloaded' | 'loading' | 'loaded';
```

<a id="script-type-scene-transition-view"></a>
## `SceneTransitionView`

```ts
/**
 * A scene transition in progress (a load, a trigger's scene transition, a move along the shell's scene list, the
 * start scenes at a run's start): the scene it waits for, and where it is — `out` while the view fades out, `loading`
 * while the scene is read, prepared and drawn (until it is ready, unless the load said `waitReady: false`).
 */
export interface SceneTransitionView {
  readonly scene: string;
  /** `out` while the view fades out, `loading` while the scene is read, prepared and drawn (until it is ready). */
  readonly phase: 'out' | 'loading';
  /** How far the view has faded out (0–1; 1 for a transition without a fade). */
  readonly fade: number;
  /** The fade's length (seconds; 0: none) and colour. */
  readonly seconds: number;
  readonly color: string;
  /** The scenes it unloads once its scene is in. */
  readonly unload: readonly string[];
}
```

<a id="script-type-scene-activate-options"></a>
## `SceneActivateOptions`

```ts
/** `ctx.scenes.setActive` options: the look's blend (seconds, 0–600) and its easing. */
export interface SceneActivateOptions {
  blend?: number;
  easing?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';
}
```

<a id="script-type-behavior-pointer"></a>
## `BehaviorPointer`

```ts
/** The pointer as a script reads it (`ctx.input.pointer()`). */
export interface BehaviorPointer {
  /** 0 (left) – 1 (right) of the view; the centre while the cursor is locked. */
  readonly x: number;
  /** 0 (top) – 1 (bottom) of the view. */
  readonly y: number;
  /** Movement since the last step as fractions of the view's width / height (y down). */
  readonly dx: number;
  readonly dy: number;
  /** Wheel notches since the last step (positive towards the user). */
  readonly wheel: number;
  /** Over the game view. */
  readonly over: boolean;
  /** It came over the view / left it this step. */
  readonly entered: boolean;
  readonly left: boolean;
  /** The cursor is locked (hidden, held in the view). */
  readonly locked: boolean;
  /**
   * Over a UI element that takes the pointer (a project UI
   * button, input or modal backdrop, the engine pause panel) — a click there
   * went to the UI, so a game ignores world clicks while it is true.
   */
  readonly overUi: boolean;
}
```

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
/** How an object with a physics body moves (`ctx.body.get`). */
export interface BodyMotion {
  /** m/s. */
  readonly velocity: readonly [number, number, number];
  /** rad/s about each world axis. */
  readonly spin: readonly [number, number, number];
  /** kg (its parts' included). */
  readonly weight: number;
  /** It came to rest: nothing moves it until something touches it. */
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
  /** The player controller's object (absent: the first). */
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
   * player controllers; absent: the first, so a one-player game never names it).
   * @graphNode skip the node drives the first player controller (scripts may name another)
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
