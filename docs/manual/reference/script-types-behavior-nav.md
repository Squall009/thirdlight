# Script API types (from `BehaviorNav`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every declaration the script API reaches, as the runtime declares it (doc comments included), in the order the API reaches them.

<a id="script-type-behavior-nav"></a>
## `BehaviorNav`

```ts
/**
 * Finding one's way over what is solid in the level: the colliders of the scenes, voxel worlds, movers at rest and
 * crates that lie still. Doors that shut, crates that are pushed in the way and walls that come down are taken in as
 * they happen. People and animals are in nobody's way: they walk round each other.
 *
 * Nothing is prepared or saved: the floors are read around where somebody asks about them, a little every step.
 */
export interface BehaviorNav {
  /**
   * Asks for a way a walker goes from `from` to `to` (world metres; the floor under a point, down to 2 m, is meant).
   * Returns the question's id, answered in `ctx.nav.paths` at a later step: most within a few steps, the first ones in
   * a level after about half a second (two or three in a very crowded one). It leads through every gap the walker fits
   * through, up and down stairs and slopes it can climb, keeps some room to walls where there is room, and is at most
   * a few per cent longer than the shortest.
   * @graphNode skip a way's points are a list, which a graph output cannot take yet
   */
  findPath(from: readonly [number, number, number], to: readonly [number, number, number], options?: NavPathOptions): number;
  /**
   * The ways (`findPath`) answered at this step's start, in the order asked.
   * @graphNode skip a way is an object, which a graph output cannot take yet
   */
  readonly paths: readonly NavPathAnswer[];
  /**
   * Asks for places somebody at `from` can go to (world metres): the nearest by the way there, unless the options say
   * otherwise. With them it finds cover: out of sight of those one hides from, and where one sees them after a step
   * aside. Returns the question's id, answered in `ctx.nav.places` at a later step, most within a few tenths of a second.
   * @graphNode skip the options and the places found are objects and lists, which a graph cannot take yet
   */
  findPlaces(from: readonly [number, number, number], options?: NavPlacesOptions): number;
  /**
   * The places (`findPlaces`) found by this step's start, in the order asked.
   * @graphNode skip places are objects, which a graph output cannot take yet
   */
  readonly places: readonly NavPlacesAnswer[];
  /**
   * The place nearest to a point where a walker can stand, at most `within` metres away (default 2, at most 5), on
   * the floor. Null when there is none, or the floor there has not been read yet: the first time somebody asks about
   * a place that takes a few steps. `radius` and `height` are the walker's, as for `findPath`.
   * @graphNode Nearest place to stand
   * @graphPure
   */
  nearest(point: readonly [number, number, number], within?: number, radius?: number, height?: number): readonly [number, number, number] | null;
  /**
   * Whether a walker gets from one point to another going straight: no wall, no ledge and nothing it does not fit
   * past in between (false also as long as the floor there has not been read). `radius` and `height` are the walker's,
   * as for `findPath`.
   * @graphNode Can walk straight
   * @graphPure
   */
  straight(from: readonly [number, number, number], to: readonly [number, number, number], radius?: number, height?: number): boolean;
}
```

<a id="script-type-behavior-walker"></a>
## `BehaviorWalker`

```ts
/**
 * Walkers: objects that go to places by themselves (the `walker` component).
 * One is sent somewhere once; it finds the way round walls, through doors and
 * up stairs, goes round those who stand and walk there, and looks for another
 * way when a door shuts before it. Every call answers false for an object
 * that is none.
 */
export interface BehaviorWalker {
  /**
   * Sends a walker to a point (world metres; the floor under it, down to 2 m, is meant). `speed` (m/s): its own when
   * absent. `within` (m, default 0.1): this near is near enough. When it is there `ctx.events` has `arrived`, when
   * there is no way there `blocked`.
   *
   * Sent again to a place that moves (who it follows), it changes its way as it goes: a script may do so every step.
   * A patrol of its own stops; `ctx.patrol.setActive(entityId, true)` takes it up again.
   * @graphNode Walk to
   */
  go(entityId: string, to: readonly [number, number, number], speed?: number, within?: number): boolean;
  /**
   * A walker stops where it is, and its patrol too.
   * @graphNode Stop walking
   */
  stop(entityId: string): boolean;
  /**
   * A walker faces a point (world metres), standing or walking, until it is told to face something else: call it every
   * step for something that moves. Without a point it faces where it goes again, and stays as it is while it stands.
   * @graphNode Face a point
   */
  face(entityId: string, at?: readonly [number, number, number] | null): boolean;
  /**
   * Ground a walker rather goes round from its next way on (at most 8 rounds, as for `ctx.nav.findPath`; an empty list:
   * none): where a fight is, or in front of who is on guard.
   * @graphNode skip a round is an object, which a graph input cannot take yet
   */
  avoid(entityId: string, rounds: readonly NavAvoid[]): boolean;
  /**
   * What a walker does now (null: the object is none).
   * @graphNode Walker state
   * @graphPure
   */
  get(entityId: string): WalkerState | null;
}
```

<a id="script-type-behavior-senses"></a>
## `BehaviorSenses`

```ts
/**
 * Those who notice others by themselves (the `senses` component): whom they
 * see and how sure they are, what they hear, and where they saw or heard
 * somebody last. `ctx.events` has `noticed` when one comes to see somebody
 * and is sure of it, `lost` when they are out of sight, `forgotten` when one
 * has not seen or heard them for as long as one remembers, and `heard` for a
 * noise. What they do then is up to your scripts.
 *
 * Whoever looks out does so ten times a second. Every call answers false or
 * null for an object without the component.
 */
export interface BehaviorSenses {
  /**
   * Whom somebody has on their mind most (null: nobody): the nearest of those it sees and has noticed, else whom it
   * noticed and saw or heard last, else whom it is surest of.
   * @graphNode Whom somebody has noticed
   * @graphPure
   */
  best(entityId: string): SensedOther | null;
  /**
   * What somebody knows of one other (null: nothing).
   * @graphNode What somebody knows of another
   * @graphPure
   */
  of(entityId: string, other: string): SensedOther | null;
  /**
   * All it knows of, in the order `best` goes by.
   * @graphNode skip a list of objects, which a graph output cannot take yet
   */
  all(entityId: string): readonly SensedOther[];
  /**
   * Somebody or something makes a noise at a point (world metres), which carries `reach` metres: who has the component
   * and is nearer hears it, one with sharp ears from further away. Walls take half of that, unless one sees where it
   * comes from. `name` says what it was (at most 64 characters), `from` who made it: whoever looks out for them knows
   * then where they are, without being sure.
   * @graphNode Make a noise
   */
  noise(at: readonly [number, number, number], reach: number, name?: string, from?: string): boolean;
  /**
   * Somebody is told of somebody: where they are (their place now when `at` is absent), and how sure that is (0 to 1,
   * default 1). A guard who has noticed somebody tells the others.
   * @graphNode Tell of somebody
   */
  tell(entityId: string, other: string, at?: readonly [number, number, number] | null, sure?: number): boolean;
  /**
   * Somebody forgets somebody, or everybody. No event tells of it.
   * @graphNode Forget somebody
   */
  forget(entityId: string, other?: string): boolean;
  /**
   * Somebody looks at a point (world metres), as far as they turn their head (75° to each side), until they are told to
   * look at another one; without a point they look where they face again. Their model does not turn its head by itself:
   * an animator's look-at does.
   * @graphNode Look at a point
   */
  look(entityId: string, at?: readonly [number, number, number] | null): boolean;
  /**
   * Any object, with the component or not, is so tall just now (m; without a height as tall as its body again): who
   * crouches or lies shows less of themselves, and sees from lower down. A player's height is known by itself.
   * @graphNode Be as tall as
   */
  crouch(entityId: string, height?: number | null): boolean;
  /**
   * How easily any object is noticed (0 to 10, 1 at first): in the dark or in a bush less, in a bright light more. At 0
   * nobody sees it.
   * @graphNode Be easy to notice
   */
  visible(entityId: string, ease: number): boolean;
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
   * Every object's fluid enter and leave events of the previous step, in order (characters, gravity bodies and other objects with an interactor).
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
 *
 * Where each player at the machine has their own picture
 * (`content.players.screen`), a script on a player's character (or anything
 * under it) changes and reads that player's view, and the coordinates are
 * those of their part of the screen; every other script changes all of them
 * and reads the first player's. `ctx.players.get(2).camera` is one player's
 * from anywhere.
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
   * Set a camera's rig values (each optional): distance, yaw, pitch (kept within its pitch limits), progress and railSpeed of a rail camera, field of view, letterbox, the orbit point, the target offset, how fast it turns (rotateSpeed: degrees a second at full input; pointerSpeed: degrees for 100 pixels of mouse movement), and a first person camera's lean (−1 left to 1 right; null gives it back to its lean action).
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
      rotateSpeed?: number;
      tiltSpeed?: number;
      pointerSpeed?: number;
      lean?: number | null;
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
   * Kick the view and let it swing back within `seconds` (default 0.3): a shot's recoil, a blow. `up`, `side` (to the right) and `roll` (tilted to the right) are degrees at its height, an eighth of the way in. Kicks add up. What a script aims through the view (`screenToRay`) goes where the kicked view looks. For a recoil the player has to pull back down, turn the camera itself too (`set` its pitch). `false` for a wrong argument.
   * @graphNode Kick camera
   * @graphDefault up 1
   * @graphDefault side 0
   * @graphDefault seconds 0.3
   * @graphDefault roll 0
   */
  kick(up: number, side?: number, seconds?: number, roll?: number): boolean;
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

<a id="script-type-behavior-parts"></a>
## `BehaviorParts`

```ts
/**
 * `ctx.parts` — the parts a character wears (a chest, boots, a weapon): skinned meshes made for its model (the
 * rig), moved by its animator. A change shows once the part has loaded (the old part stays drawn until then, and
 * the animation never restarts); load a part ahead with `ctx.assets.load(partId)` to have it ready.
 */
export interface BehaviorParts {
  /**
   * Wear a part in a slot of an object (its model is the rig; the part's "Part for" names that model). True when
   * accepted (`get` reads it back at once); false and a warning in the play log when refused: an unknown object,
   * an object without a model, a slot name that is not an identifier (or past the slots an object may have), or an
   * asset that is not a part of this rig.
   * @graphNode Wear part
   * @graphLabel entityId object
   * @graphAsset assetId model
   */
  set(entityId: string, slot: string, assetId: string): boolean;
  /**
   * Empty a slot (the object wears nothing there). False and a warning in the play log for an unknown object, an
   * object without a model or a bad slot name.
   * @graphNode Take off part
   * @graphLabel entityId object
   */
  clear(entityId: string, slot: string): boolean;
  /**
   * The part worn in a slot now (what was last set, loaded or not), or null when the slot is empty or the object
   * unknown.
   * @graphPure
   * @graphNode Part worn
   * @graphLabel entityId object
   */
  get(entityId: string, slot: string): string | null;
  /**
   * Every slot of an object and the part worn in it (null: empty); empty for an unknown object.
   * @graphNode skip a map of slots; read one with Part worn
   */
  slots(entityId: string): Readonly<Record<string, string | null>>;
  /**
   * Many slot writes at once (a crowd dressed in one step; `assetId` null empties the slot), each checked as `set`
   * and `clear` check it. Returns how many were accepted.
   * @graphNode skip a list of writes; use Wear part in a loop
   */
  setMany(batch: readonly { readonly entityId: string; readonly slot: string; readonly assetId: string | null }[]): number;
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

<a id="script-type-behavior-net"></a>
## `BehaviorNet`

```ts
/**
 * `ctx.net` — connections to the project's network endpoints. Events arrive as input: `events()` lists this
 * step's in the order they arrived; a script that keeps a connection reads its `state`.
 */
export interface BehaviorNet {
  /**
   * Open a connection to an endpoint by its id (one of the project's network endpoints), or return the endpoint's
   * connection while it is connecting or open. `url`: the address, only for an endpoint whose address the player
   * chooses (a server the player typed; absent: the endpoint's default). The engine accepts wss:// (in Play also
   * ws:// to localhost or 127.0.0.1); another address arrives as an `error` and a `close` naming the rule. Null (said
   * in the play log) for an id the project does not declare, a url for an endpoint with a fixed address, a url that
   * is not a string, or another url while the endpoint's connection is connecting or open (close it first).
   * @graphNode skip a connection is used from code
   */
  open(endpoint: string, options?: { readonly url?: string }): NetConnection | null;
  /**
   * The endpoint's latest connection (any state), or null when none was opened.
   * @graphNode skip a connection is used from code
   */
  connection(endpoint: string): NetConnection | null;
  /**
   * This step's events (of one endpoint, or of all), in the order they arrived.
   * @graphNode skip events carry bytes; read them from code
   */
  events(endpoint?: string): readonly NetEvent[];
  /** The local clock and the round trips that feed each endpoint's estimate of its server's clock. */
  readonly time: BehaviorNetTime;
  /** The objects with a network identity (`netObject`), and the snapshots and paths that move them. */
  readonly objects: BehaviorNetObjects;
  /**
   * The endpoint's server time now (ms on the server's clock: this step's local time plus the smoothed offset), or
   * null before its first sample.
   * @graphNode skip the clock is fed from code
   */
  serverTime(endpoint: string): number | null;
  /**
   * The endpoint's smoothed round trip (ms), or null before its first sample.
   * @graphNode skip the clock is fed from code
   */
  rtt(endpoint: string): number | null;
  /**
   * Name the endpoint's messages for tools (the message list of a game observation, the playtest's waits): `decode`
   * is given each message's bytes and direction ('in' or 'out') as it is received or sent and returns a short name,
   * or null. Null removes it. A secret send is never shown to it. False for an undeclared endpoint.
   * @graphNode skip a decoder is code
   */
  decoder(endpoint: string, decode: NetMessageDecoder | null): boolean;
}
```

<a id="script-type-behavior-players"></a>
## `BehaviorPlayers`

```ts
/**
 * `ctx.players` — who plays the game: the players at this machine and, in an
 * online game, everybody else's. A game without player settings has one
 * player, who drives its player controllers.
 *
 * A script on a player's character (or on anything under it) reads that
 * player's input as `ctx.input`, and a call of it that names no player
 * (`ctx.character.impulse(v)`, `ctx.lifecycle.respawn()`) means that
 * character, its `ctx.camera` is the view that player looks through and its
 * `ctx.ui` what that player sees: a character's script needs no word about
 * who plays it. Every other script reads the first local player's input (whoever
 * has been at this machine longest), means the first player's character, moves
 * every player's view and tells everybody what it publishes.
 */
export interface BehaviorPlayers {
  /**
   * Everybody in the game, by number.
   * @graphNode skip a list of players; a graph reads Player count and Player
   */
  readonly list: readonly BehaviorPlayer[];
  /**
   * The players at this machine, who has been here longest first (none on a dedicated server). So `local[0]` is the first
   * player: the keyboard and the mouse are theirs, and a script on nobody's character reads their input.
   * @graphNode skip a list of players; a graph reads Player count and Player
   */
  readonly local: readonly BehaviorPlayer[];
  /**
   * How many are in the game now.
   * @graphNode Player count
   */
  readonly count: number;
  /**
   * The most players the game takes (the project's Players settings; 1 without them).
   * @graphNode Most players
   */
  readonly max: number;
  /**
   * Who came into the game since the last step; their character is there already.
   * @graphNode skip a list of players; a graph uses On player
   */
  readonly joined: readonly BehaviorPlayer[];
  /**
   * Who left the game since the last step (their `entityId` is the character they had; a copy made for them is gone).
   * @graphNode skip a list of players; a graph uses On player
   */
  readonly left: readonly BehaviorPlayer[];
  /**
   * The player with this number, or null while nobody has it.
   * @graphPure
   * @graphNode Player
   * @graphLabel slot player
   * @graphDefault slot 1
   */
  get(slot: number): BehaviorPlayer | null;
  /**
   * The player who drives an object, or whose character it hangs under, or null.
   * @graphPure
   * @graphNode Player of object
   */
  of(entityId: string): BehaviorPlayer | null;
  /**
   * The player whose character is nearest to a place (`[x, y, z]`), or null while nobody has one.
   * @graphPure
   * @graphNode Nearest player
   */
  nearest(position: readonly number[]): BehaviorPlayer | null;
  /**
   * Another player joins at this machine, at the start of the next step: they get the character placed for their number
   * or a copy of the project's character prefab, and the first gamepad nobody plays with that they press. Their number,
   * or 0 when nobody can join (the machine or the game is full; the play log says so).
   * @graphNode Join player
   */
  join(options?: PlayerJoinOptions): number;
  /**
   * A player leaves, at the start of the next step (false: nobody has that number).
   * @graphNode Remove player
   * @graphLabel slot player
   * @graphDefault slot 1
   */
  leave(slot: number): boolean;
  /**
   * A player drives this object from the next step on (a vehicle, another character), or none (null); false: nobody has
   * that number. A script on the object then reads that player's input, and a camera that follows a player follows it.
   * @graphNode Drive object
   * @graphLabel slot player
   * @graphDefault slot 1
   */
  drive(slot: number, entityId: string | null): boolean;
}
```

<a id="script-type-behavior-online"></a>
## `BehaviorOnline`

```ts
/**
 * `ctx.online` — playing with others over a network. One machine is the
 * server: a program of its own, or the one a player's game starts beside
 * itself when they host. Everybody else joins it, the player who hosts too.
 *
 * Every machine runs the game. What an object with the Sharing component (or
 * one that has it by itself: a character, a mover, something with health) is
 * and does is decided on one machine and shown on all of them; its script
 * runs there. A script on any other object runs on every machine.
 */
export interface BehaviorOnline {
  /**
   * How this machine plays: `alone` (no server), `server` (it runs the game and nobody plays at it), `connecting`,
   * `loading`, `in` (it plays on a server) or `lost` (the connection is gone and tried again).
   * @graphNode Online state
   */
  readonly state: OnlineState;
  /**
   * The server's name and its words to whoever joins (null while on none).
   * @graphNode Server
   */
  readonly server: { readonly name: string; readonly message: string } | null;
  /**
   * The way to the server and back, in milliseconds (null while not on one).
   * @graphNode Ping
   */
  readonly ping: number | null;
  /**
   * Why the last game online ended, or could not be joined (null: it did not, or the player left): a short word and a
   * sentence for the player.
   * @graphNode Why online ended
   */
  readonly ended: { readonly code: string; readonly message: string } | null;
  /**
   * The value of one of the game's options, as whoever runs the server set it (alone: its default; null: there is no such option).
   * @graphPure
   * @graphNode Game option
   * @graphLabel id option
   */
  option(id: string): OnlineOptionValue | null;
  /**
   * Join a server by its address (`192.168.1.20`, `play.example.com:27750`): this machine's game starts over as the server's. False: it cannot be tried.
   * @graphNode Join server
   */
  join(address: string, options?: OnlineJoinOptions): boolean;
  /**
   * Leave the server: the game is this machine's own again, from its start. Whoever hosts closes the game for everybody.
   * @graphNode Leave server
   */
  leave(): void;
  /**
   * This game can host others (a desktop build; a page in a browser cannot).
   * @graphNode Can host
   */
  readonly canHost: boolean;
  /**
   * Host this game on the network and join it. False: this machine cannot.
   * @graphNode Host game
   */
  host(options?: OnlineHostOptions): boolean;
  /**
   * The game this machine hosts (null: none).
   * @graphNode Hosted game
   */
  readonly hosted: OnlineHosted | null;
  /**
   * Look for games on the local network, or stop looking; `games` has what was found. False: this machine cannot.
   * @graphNode Look for games
   * @graphDefault on true
   */
  find(on: boolean): boolean;
  /**
   * The games found on the local network, by name.
   * @graphNode skip a list; a script lists them
   */
  readonly games: readonly OnlineGameFound[];
  /**
   * What this script puts on the screen or plays from here on, until its next step, is for this player's machine only
   * (0: for whoever it is for anyway): `showTo(event.player)`, then `ctx.ui.show('shop')`. Where several play at that
   * machine, the interface's values, the documents each of them has and the camera are this player's alone. False: nobody
   * has that number, and it is for nobody. In a game on one machine it changes nothing.
   * @graphNode Show to player
   * @graphLabel slot player
   * @graphDefault slot 1
   */
  showTo(slot: number): boolean;
}
```

<a id="script-type-behavior-ui"></a>
## `BehaviorUi`

```ts
/**
 * `ctx.ui` — the project UI. Scripts publish view-model values
 * that UI documents bind to (`{ "bind": "hud.hp" }`, `{hud.hp}` in a text),
 * show and hide documents, and read the UI events of the step (clicks,
 * submits, focus changes: part of the input frame, so replays hold). The
 * game host draws the documents; the view model and the shown documents are
 * simulation state.
 *
 * In a game with several players a script on a player's character (or on
 * anything under it) publishes for that player alone, and shows and hides
 * what each player has in their own part of the screen (a document's
 * `perPlayer`) for them alone. Every other script does it for everybody, in
 * place of what any of them had there. A player without a value of their own
 * sees everybody's; `player.ui` is one player's from any script.
 */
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
   * Set a text input's text (cut to its `maxLength`), shown at once, while the field is being typed in too (the caret goes to the end); it raises no change event. `index` names the list item the input is in. A password takes only `''` (clearing it). `false` for an unknown document, a bad widget id or index, or a text longer than 256 characters. Presentation only: not in the digest, and a replay sets it again.
   * @graphNode Set UI input text
   * @graphLabel docId document
   * @graphLabel widgetId widget
   * @graphLabel index list item
   */
  setText(docId: string, widgetId: string, text: string, index?: number): boolean;
  /**
   * Ask the host to fetch and decode UI texture assets ahead of use so screens open without pop-in or stylesheet churn. Returns `false` for a non-list, more than 64 entries, or an invalid asset id. Presentation only: not in the digest.
   * @graphNode skip takes a list of asset ids
   */
  preloadImages(assetIds: readonly string[]): boolean;
  /**
   * The view the UI is drawn over: its size in CSS px, its aspect (width / height) and the device pixels per CSS px. Read from the page each frame (not simulation state: a replay in another window reads that window's); 1280 × 720 at 1 until the page reported it.
   * @graphPure
   * @graphNode UI view
   */
  view(): BehaviorUiView;
  /**
   * The UI events of this step (clicks, submits, an input's changes, cancels and keys, drags and drops, focus changes, shows and hides), in order. One of a player's own document has their number as `player`; the scripts of the other players' characters do not get it.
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
  /** The texture budget (bytes): the machine's, under the setting texture_budget_mb where set (an upper bound). */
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
  /**
   * How far the shaders the page builds ahead have come: a loading or title screen can show a bar of `done` over
   * `total` and let the player go on before it is full; the rest are then built while the game runs, one now and
   * then, each perhaps a late frame.
   */
  readonly prepared: BehaviorStatsPrepared;
  /** The window the times are measured over (ms). */
  readonly windowMs: number;
  /**
   * Whether the page's sound is on (reported again as soon as it changes): `locked` until the browser lets it start
   * (an editor's Play starts it at once; an exported page opened cold needs the player's first click, tap or key),
   * `unlocked` once it plays, `blocked` when the browser refused it or there is no output device, `unsupported`
   * without Web Audio. A title screen can say "press any key" while it is `locked`.
   */
  readonly audio: BehaviorStatsAudio;
  /**
   * Each network endpoint's latest connection: state, round trip, messages and bytes each way, events waiting
   * (counted by the simulation, not the page; empty before a connection opens).
   * @graphNode skip connections are read from code
   */
  readonly net: readonly NetLinkStats[];
}
```
