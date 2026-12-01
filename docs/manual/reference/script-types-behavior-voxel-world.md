# Script API types (from `BehaviorVoxelWorld`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every declaration the script API reaches, as the runtime declares it (doc comments included), in the order the API reaches them.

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
/** A change whose meshes, colliders and shader data were swapped in. */
export interface VoxelChange {
  readonly world: string;
  /** The id the change's call answered with. */
  readonly edit: number;
  /** The world's pieces whose derived data the swap replaced (each one's box). */
  readonly chunks: readonly VoxelBox[];
  /** Meshes and colliders stand: only the shader data (a change of material or wetness) or the liquid's faces (a change only between air and liquid, or of a liquid's fill or material) were replaced. */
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

<a id="script-type-fluid-event-record"></a>
## `FluidEventRecord`

```ts
/**
 * A body or character went into a fluid or came out of it (seen in the step after it happened, in `ctx.events` of
 * the scripts owning the object and in `ctx.water.events()`). Its lowest point is what crosses: a character's feet,
 * a gravity body's underside; it counts as in a tenth of a metre under the cells' level and out a tenth over it, so a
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
   * player controllers; absent: the first, so a one-player game never names it).
   * @graphNode skip the node drives the first player controller (scripts may name another)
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
   * player controllers; absent: the first, so a one-player game never names it).
   * @graphNode skip the node drives the first player controller (scripts may name another)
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
   * player controllers; absent: the first, so a one-player game never names it).
   * @graphNode skip the node drives the first player controller (scripts may name another)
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
   * player controllers; absent: the first, so a one-player game never names it).
   * @graphNode skip the node drives the first player controller (scripts may name another)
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
   * player controllers; absent: the first, so a one-player game never names it).
   * @graphNode skip the node drives the first player controller (scripts may name another)
   */
  entityId?: string;
  enabled: boolean;
}
```

<a id="script-type-camera-blend-options"></a>
## `CameraBlendOptions`

```ts
/** A blend a script names for the camera change it makes (absent: the camera's own). */
export interface CameraBlendOptions {
  /** `cut`, `linear` or `eased`. */
  blend?: 'cut' | 'linear' | 'eased';
  /** Seconds (0–30). */
  time?: number;
}
```

<a id="script-type-behavior-camera-state"></a>
## `BehaviorCameraState`

```ts
/** A virtual camera's live rig values (`ctx.camera.get`). */
export interface BehaviorCameraState {
  readonly rig: 'follow' | 'orbitPoint' | 'topDown' | 'fixed' | 'rail';
  readonly enabled: boolean;
  readonly priority: number;
  /** It is the live camera. */
  readonly live: boolean;
  /** The target entity ('' for none). */
  readonly target: string;
  readonly distance: number;
  /** Degrees (a snapped rig: the step it turns to). */
  readonly yaw: number;
  readonly pitch: number;
  /** A rail camera's place along its path (0–1). */
  readonly progress: number;
  readonly railSpeed: number;
  readonly fovY: number;
  readonly letterbox: number;
}
```

<a id="script-type-save-meta"></a>
## `SaveMeta`

```ts
/** What a save shows in the slot list (`ctx.saves.save(slot, meta)`). */
export interface SaveMeta {
  /** A title for the slot (up to 128 characters). */
  title?: string;
  /** The chapter (up to 128 characters). */
  chapter?: string;
  /** The location (up to 128 characters). */
  location?: string;
  /** Keep a small picture of the view with the slot. */
  thumbnail?: boolean;
  /** The game's own fields for the slot card (at most 8 names → texts of up to 128 characters), returned by `slots()`. */
  meta?: Readonly<Record<string, string>>;
}
```

<a id="script-type-save-slot-info"></a>
## `SaveSlotInfo`

```ts
/** One used slot as the slot list shows it (`ctx.saves.slots()`). */
export interface SaveSlotInfo {
  /** The slot number (1 – the project's slot count). */
  readonly slot: number;
  /** The texts the game gave when it saved (empty when none). */
  readonly title: string;
  readonly chapter: string;
  readonly location: string;
  /** Play time in seconds when it was saved. */
  readonly playSeconds: number;
  /** When it was saved (ISO 8601, the player's clock). */
  readonly savedAt: string;
  /** The save document's schema version. */
  readonly version: number;
  /** The size of the stored document (bytes of JSON). */
  readonly bytes: number;
  /** Whether the slot has a picture of the view. */
  readonly thumbnail: boolean;
  /** The game's own fields the save gave (`meta`: names → texts within `SAVE_LIMITS.metaBytes`; {} when none). */
  readonly meta: Readonly<Record<string, string>>;
  /** Set when the stored slot cannot be read (it is never loaded). */
  readonly damaged?: string;
}
```

<a id="script-type-save-result"></a>
## `SaveResult`

```ts
/** The outcome of one save, load or delete, or a settings document storage refused (`ctx.saves.results()`). */
export interface SaveResult {
  readonly op: 'save' | 'load' | 'delete' | 'settings';
  /** The slot (0: a document given at the start, e.g. by `tl_play_start`, and the settings document). */
  readonly slot: number;
  readonly ok: boolean;
  /** Why it failed. */
  readonly reason?: string;
  /** Set when the player's storage refused it. */
  readonly code?: SaveStorageCode;
}
```

<a id="script-type-save-storage-info"></a>
## `SaveStorageInfo`

```ts
/**
 * The player's storage as the browser reports it (`ctx.saves.storage()`):
 * whether it keeps the game's data under disk pressure (asked for at the
 * first save), and the site's usage and quota in bytes. Null where unknown
 * (no storage manager, or not answered yet).
 */
export interface SaveStorageInfo {
  readonly persisted: boolean | null;
  readonly usage: number | null;
  readonly quota: number | null;
}
```

<a id="script-type-asset-handle-state"></a>
## `AssetHandleState`

```ts
/** A handle's state as a script reads it. */
export type AssetHandleState = 'loading' | 'ready' | 'failed';
```

<a id="script-type-behavior-ui-view"></a>
## `BehaviorUiView`

```ts
/** `ctx.ui.view()`: the view the UI is drawn over. */
export interface BehaviorUiView {
  /** CSS px. */
  readonly width: number;
  readonly height: number;
  /** width / height. */
  readonly aspect: number;
  /** Device pixels per CSS px. */
  readonly pixelRatio: number;
}
```

<a id="script-type-behavior-ui-event"></a>
## `BehaviorUiEvent`

```ts
/** One UI event of this step (from the input frame). */
export interface BehaviorUiEvent {
  /** click (a button's event action), submit (an input), focus (the focus moved to `widget`), custom, show, hide, toggle; mode (a mode action: `value` is the mode), restart (the engine's restart), scene (the game shell's move along its scene list: `value` is the entry), reload / load / unload (a scene engine action: `value` is the scene), hold (a shell screen holding play). */
  readonly kind: 'click' | 'submit' | 'focus' | 'custom' | 'show' | 'hide' | 'toggle' | 'mode' | 'restart' | 'scene' | 'reload' | 'load' | 'unload' | 'hold';
  /** The UI document it happened in. */
  readonly doc: string;
  /** The widget ('' for none). */
  readonly widget: string;
  /** The event name ('' for focus, show, hide). */
  readonly name: string;
  /** The value the action carried (or the submitted text). */
  readonly value?: number | string | boolean | null;
  /** The list item it came from. */
  readonly index?: number;
}
```

<a id="script-type-behavior-stats-time"></a>
## `BehaviorStatsTime`

```ts
/** A frame time over the stats window: the mean and the slowest frame, in ms. */
export interface BehaviorStatsTime {
  readonly avg: number;
  readonly worst: number;
}
```

<a id="script-type-behavior-stats-occlusion"></a>
## `BehaviorStatsOcclusion`

```ts
/** Occlusion culling in the last frame: what hidden draws the view left out. */
export interface BehaviorStatsOcclusion {
  /** The path it culls on: 'hiz' (a depth pyramid on the GPU, WebGPU) or 'off'. */
  readonly path: 'off' | 'hiz';
  /** Draws tested against what is in front of them. */
  readonly tested: number;
  /** Draws left out of the view because something in front hides them. */
  readonly culled: number;
}
```

<a id="script-type-behavior-stats-lighting"></a>
## `BehaviorStatsLighting`

```ts
/** The lighting the page draws, as `ctx.stats.lighting` reports it. */
export interface BehaviorStatsLighting {
  /** The quality level's lighting tier: low (saved light only, always on WebGL 2), medium or high (live). */
  readonly tier: 'low' | 'medium' | 'high';
  /** Whether the static surfaces' light is computed live on this device. */
  readonly live: boolean;
  /** Whether it has caught up: live, nothing left to light again; saved, the saved light read. */
  readonly settled: boolean;
}
```

<a id="script-type-dialogue-variable-value"></a>
## `DialogueVariableValue`

```ts
/** A value of a dialogue variable or binding. */
export type DialogueVariableValue = number | string | boolean | null;
```

<a id="script-type-behavior-dialogue-state"></a>
## `BehaviorDialogueState`

```ts
/** The conversation now. */
export interface BehaviorDialogueState {
  readonly conversation: number;
  readonly dialogueId: string;
  readonly nodeId: string;
  /** line, choice, signal (waiting for resume), wait. */
  readonly kind: 'line' | 'choice' | 'signal' | 'wait';
  readonly speaker: string;
  /** The line as shown (rich text; '' when not on a line). */
  readonly text: string;
  /** Visible characters of the line so far, and in all. */
  readonly revealed: number;
  readonly total: number;
  /** The options shown, in order (a choice), as their texts. */
  readonly options: readonly string[];
}
```

<a id="script-type-behavior-dialogue-event"></a>
## `BehaviorDialogueEvent`

```ts
/** One dialogue event (seen by scripts in the step after it happened). */
export interface BehaviorDialogueEvent {
  /** start, lineStart, lineEnd, choice (options shown), chosen, signal, end. */
  readonly kind: 'start' | 'lineStart' | 'lineEnd' | 'choice' | 'chosen' | 'signal' | 'end';
  /** The conversation (the number `start` returned). */
  readonly conversation: number;
  readonly dialogueId: string;
  /** The node (a line, a choice, a signal; '' for start/end). */
  readonly nodeId: string;
  /** lineStart: the speaker id ('' for narration). */
  readonly speaker: string;
  /** lineStart: the line as shown (rich text); chosen: the option's text. */
  readonly text: string;
  /** signal: its name; end: why (end, stopped, loop). */
  readonly name: string;
  /** signal: its value. */
  readonly value: string;
  /** chosen: the option's index among those shown; else -1. */
  readonly index: number;
}
```

<a id="script-type-behavior-dialogue-history-entry"></a>
## `BehaviorDialogueHistoryEntry`

```ts
/** One line (or a chosen option) in the backlog. */
export interface BehaviorDialogueHistoryEntry {
  readonly dialogueId: string;
  readonly nodeId: string;
  readonly speaker: string;
  /** The speaker's display name ('' for narration or a chosen option). */
  readonly name: string;
  readonly text: string;
  /** A line, or the option the player picked. */
  readonly choice: boolean;
}
```

<a id="script-type-behavior-mode-transition"></a>
## `BehaviorModeTransition`

```ts
/** How a switch looks (absent fields: the target mode's own transition, then the camera's blend). */
export interface BehaviorModeTransition {
  /** The camera blend into the mode's camera: cut, linear or eased. */
  blend?: 'cut' | 'linear' | 'eased';
  /** Seconds of the camera blend (0–30). */
  blendTime?: number;
  /** A UI document shown from the switch for `fadeTime` seconds (its show/hide tweens make the fade). */
  fade?: string;
  /** Seconds the fade document stays (0.05–10; default 0.5). */
  fadeTime?: number;
}
```

<a id="script-type-behavior-mode-event"></a>
## `BehaviorModeEvent`

```ts
/** One enter or exit of a game mode switch (`ctx.modes.events()`). */
export interface BehaviorModeEvent {
  /** enter (the mode became current) or exit (it ended). */
  readonly kind: 'enter' | 'exit';
  /** The mode entered or left. */
  readonly mode: string;
  /** The mode on the other side of the switch ('' at a run start). */
  readonly other: string;
}
```

<a id="script-type-behavior-timeline-event"></a>
## `BehaviorTimelineEvent`

```ts
/** One timeline event (seen in the step after it happened). */
export interface BehaviorTimelineEvent {
  /** started, ended or marker (a marker of the timeline was reached). */
  readonly kind: 'started' | 'ended' | 'marker';
  readonly handle: number;
  /** The timeline's id. */
  readonly timeline: string;
  /** marker: its name ('' otherwise). */
  readonly name: string;
  /** ended: finished, skipped or stopped ('' otherwise). */
  readonly reason: '' | 'finished' | 'skipped' | 'stopped';
  readonly stepIndex: number;
}
```

<a id="script-type-environment-change-options"></a>
## `EnvironmentChangeOptions`

```ts
/** How a change to an environment preset happens (`ctx.environment.set`). */
export interface EnvironmentChangeOptions {
  /** Seconds the blend takes (0–600; 0 or absent: at once). */
  blend?: number;
  /** How the blend progresses. */
  easing?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';
  /** Per-field changes over the preset: { sky?, fog?, post?, lights?, lightmap? }, each merged over the preset's (a light list adds entries). */
  override?: { readonly [part: string]: unknown };
}
```

<a id="script-type-wind-change"></a>
## `WindChange`

```ts
/** A change of the global wind (`ctx.environment.setWind`): any of the wind's fields. */
export interface WindChange {
  /** Horizontal direction [x, z], each -1–1, not both 0. */
  direction?: readonly [number, number];
  /** Base strength (0–10; 0: still air). */
  strength?: number;
  /** Extra strength at the gust pattern's peaks (0–10). */
  gust?: number;
  /** Gusts per second (0–10): the pattern's speed when `speed` is not given. */
  gustFrequency?: number;
  /** Small-scale variation (0–1). */
  turbulence?: number;
  /** Metres per second the gust pattern travels (0–100). */
  speed?: number;
  /** Metres the gust pattern spans (0.5–10000). */
  scale?: number;
  /** A texture asset id: the gust pattern (its red channel). */
  noise?: string;
}
```

<a id="script-type-entity-write-result"></a>
## `EntityWriteResult`

```ts
/** What `set` answers: queued (`ok`), or refused with the field and why. */
export interface EntityWriteResult {
  readonly ok: boolean;
  /** The refused field (`light.type`), or the component ('' when queued). */
  readonly field: string;
  /** Why it was refused ('' when queued). */
  readonly code: EntityWriteCode | '';
  readonly message: string;
}
```

<a id="script-type-ui-event-kind"></a>
## `UiEventKind`

```ts
/** What a UI event is. */
export type UiEventKind = 'click' | 'submit' | 'focus' | 'custom' | 'show' | 'hide' | 'toggle' | 'mode' | 'restart' | 'scene' | 'reload' | 'load' | 'unload' | 'hold';
```

<a id="script-type-declared-property"></a>
## `DeclaredProperty`

```ts
export interface DeclaredProperty {
  key: string;
  label: string;
  type: PropertyType;
  default: PropertyValue;
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  values?: string[];
  bounds?: PropertyBounds;
  /**
   * Who may see and set the property. `public` (the default; the
   * canonical form omits it) is shown in the Inspector of every object
   * carrying the behavior and overridable per object; `private` is neither
   * shown nor overridable — the script always reads `default`.
   */
  visibility?: PropertyVisibility;
  /** The Inspector section the property is listed in (1–64 characters). */
  group?: string;
  /** A heading shown above the property in the Inspector (1–64 characters). */
  header?: string;
  /** The hover help of the property's field (1–256 characters). */
  tooltip?: string;
}
```

<a id="script-type-debug-command-arg"></a>
## `DebugCommandArg`

```ts
export type DebugCommandArg = number | string | boolean;
```

<a id="script-type-save-storage-code"></a>
## `SaveStorageCode`

```ts
export type SaveStorageCode = (typeof SAVE_STORAGE_CODES)[number];
```

<a id="script-type-project-save-file"></a>
## `ProjectSaveFile`

```ts
/** A stored save document (the whole body of a slot; also what `tl_play_start` accepts as `save`). */
export interface ProjectSaveFile {
  readonly format: 'thirdlight.save';
  readonly formatVersion?: number;
  /** The project document's schema version. */
  readonly version: number;
  readonly playSeconds?: number;
  /** The project's own document. */
  readonly doc: unknown;
  /** Engine state the schema opts into. */
  readonly sections?: Readonly<Partial<Record<SaveSection, unknown>>>;
  /** Format version 2: where the play stands (absent when the game that saved it does not keep it). */
  readonly world?: WorldSave;
}
```

<a id="script-type-dialogue-input-kind"></a>
## `DialogueInputKind`

```ts
export type DialogueInputKind = 'advance' | 'choose' | 'skip' | 'auto' | 'backlog';
```

<a id="script-type-physics-vec3"></a>
## `PhysicsVec3`

```ts
/** A 3D vector (m). */
export interface PhysicsVec3 {
  x: number;
  y: number;
  z: number;
}
```

<a id="script-type-plane-lock"></a>
## `PlaneLock`

```ts
/** A plane: its normal's world axis and where it lies along that axis (m). */
export interface PlaneLock {
  axis: PlaneAxis;
  origin: number;
}
```

<a id="script-type-gamepad-family"></a>
## `GamepadFamily`

```ts
/** The gamepad families glyphs distinguish (from the pad's id; `generic` when unknown). */
export type GamepadFamily = 'xbox' | 'playstation' | 'switch' | 'generic';
```

<a id="script-type-input-binding-status"></a>
## `InputBindingStatus`

```ts
/** One binding of an action as scripts see it (its position in `bindings` is the index rebinding addresses). */
export interface InputBindingStatus extends InputGlyph {
  readonly device: InputBindingDevice;
  /** The binding kind (key, gamepadButton, keys1d, pointerButton, …). */
  readonly kind: string;
  /** Hold instead of tap: seconds the binding must be held. */
  readonly hold?: number;
}
```

<a id="script-type-input-glyph-part"></a>
## `InputGlyphPart`

```ts
/** One part of a composite binding's glyph. */
export interface InputGlyphPart {
  readonly part: InputBindingPart;
  readonly label: string;
  readonly icon: string;
  /** The project's own image (a texture asset id), when it overrides the icon. */
  readonly image?: string;
}
```

<a id="script-type-input-binding-part"></a>
## `InputBindingPart`

```ts
/** A composite binding's part (two keys/buttons: negative, positive; four keys: up, down, left, right). */
export type InputBindingPart = 'negative' | 'positive' | 'up' | 'down' | 'left' | 'right';
```

<a id="script-type-input-binding-conflict"></a>
## `InputBindingConflict`

```ts
/** An action binding that uses the same input as a new binding. */
export interface InputBindingConflict {
  readonly action: string;
  readonly index: number;
  readonly part?: InputBindingPart;
}
```

<a id="script-type-rebind-conflict-policy"></a>
## `RebindConflictPolicy`

```ts
/** What happens when a new binding's input is already used by another action of the same map. */
export type RebindConflictPolicy = 'swap' | 'refuse' | 'allow';
```

<a id="script-type-debug-command-arg-spec"></a>
## `DebugCommandArgSpec`

```ts
/** One declared argument of a debug command. */
export interface DebugCommandArgSpec {
  /** The argument's name (a letter or _, then letters, digits, _ . : -). */
  readonly name: string;
  readonly type: DebugCommandArgType;
  /** May be left out of a call (a call without it has no such key). */
  readonly optional?: boolean;
}
```

<a id="script-type-voxel-value"></a>
## `VoxelValue`

```ts
/** A voxel as scripts read and write it. */
export interface VoxelValue {
  /** Material id (0: air). */
  readonly material: number;
  /** Role (0: air): what the voxel is to meshing and collision (ground, wall, beam, …). */
  readonly role: number;
  /** Fill level, 0 (empty) to 15 (full). */
  readonly shape: number;
  /** Wetness, 0 (dry) to 7. */
  readonly wetness: number;
}
```

<a id="script-type-voxel-ray-options"></a>
## `VoxelRayOptions`

```ts
/** What stops a ray (`raycast`): a voxel drawn as a body (`solid`), or one that blocks light (`light`). */
export interface VoxelRayOptions {
  readonly stop?: 'solid' | 'light';
}
```

<a id="script-type-voxel-ray-hit"></a>
## `VoxelRayHit`

```ts
/** Where a ray met the world. */
export interface VoxelRayHit {
  /** Metres from the origin to where the ray enters the voxel. */
  readonly distance: number;
  /** That point (world metres). */
  readonly point: readonly [number, number, number];
  /** The centre of the voxel hit (world metres): `get`, `dig` and `set` at it act on that voxel. */
  readonly at: readonly [number, number, number];
  /** The face entered, as its outward normal (0, 0, 0: the ray started inside). */
  readonly normal: readonly [number, number, number];
  /** The voxel (null: met in the coarser levels or the far field, which hold no single voxel). */
  readonly voxel: VoxelValue | null;
  /** Met in the far field or a coarser level than full detail. */
  readonly far: boolean;
  /** Whose cells it met: 0 the world's own, else the structure's grid id (its object's `voxelStructure.grid`). */
  readonly grid: number;
  /** The cell met, in that grid's own cells (a structure's are turned with it: `at` is the same cell in world metres). */
  readonly cell: readonly [number, number, number];
}
```

<a id="script-type-voxel-region-info"></a>
## `VoxelRegionInfo`

```ts
/**
 * The open region a cell is in (`regionAt`): connected open cells (not drawn as a body: air, liquid, rails and
 * posts; joined across cell faces, never by an edge alone), or a portal (the cells of a door or window opening,
 * which separate the regions either side of it).
 */
export interface VoxelRegionInfo {
  /** The region's id: the same while the region does not change (it is joined or split by an edit, or grows as chunks load). */
  readonly id: number;
  /** The cell is in an opening (a portal between regions), not in a region. */
  readonly portal: boolean;
  /**
   * Nothing of the region is under open sky, it reaches no space that is not loaded yet, and not the world's
   * edge: a room whose openings are its only ways out. A region reaching a chunk not loaded is never enclosed.
   */
  readonly enclosed: boolean;
  /** The region reaches no space that is not loaded yet (false: it may continue there). */
  readonly complete: boolean;
  /** The region's volume in m³ (the loaded part of it while not complete). */
  readonly volume: number;
  /** This cell is under open sky: no solid voxel above it in its column (as far as the world is loaded). */
  readonly sky: boolean;
  /** Some cell of the region is under open sky. */
  readonly seesSky: boolean;
  /** A region: the portals (openings) on its boundary; a portal: the regions it joins. */
  readonly portals: number;
  /** A room, the outdoors, a portal, or not known yet ({@link VoxelRegionKind}). */
  readonly kind: VoxelRegionKind;
  /**
   * The structure whose box (of its cells that are not air, in its own turned grid) holds the point: its grid id (0:
   * none). A room inside a building names the building's grid; the region itself is the world's (the structure is
   * stamped into the world's regions).
   */
  readonly grid: number;
  /** The box its cells fill (world metres; the loaded part while not complete). */
  readonly bounds: VoxelBox;
  /** Its surface against solid voxels in m² (cell faces of 0.25 m²; door and window openings are not surface). */
  readonly surface: number;
  /**
   * Its mean free path in metres, 4 × volume / surface: the mean distance sound travels between two reflections in
   * it (Sabine's room estimate; 0 with no surface). A 4 × 3 × 5 m room: 2.55 m.
   */
  readonly meanFreePath: number;
}
```

<a id="script-type-voxel-portal-info"></a>
## `VoxelPortalInfo`

```ts
/** A door or window opening (`portalsOf`): its box and the regions it joins. */
export interface VoxelPortalInfo {
  /** The portal's id (its cells read as this in `regionAt`, with `portal` true). */
  readonly id: number;
  /** The box its opening cells fill (world metres). */
  readonly bounds: VoxelBox;
  /** Its opening's area across: the cells it holds × 0.125 m³ (its volume, m³). */
  readonly volume: number;
  /** The regions it joins (ids, ascending): a door between a room and the outdoors names both. */
  readonly regions: readonly number[];
  /**
   * The prop standing in it with a `voxelPortal` (a door, a pane), its object's id, and its state: `open`, and what
   * it `stops` while shut (light, sight, walkers). Absent: nothing stands in it (an open hole).
   */
  readonly prop?: string;
  readonly open?: boolean;
  readonly stops?: { readonly light: boolean; readonly sight: boolean; readonly walk: boolean };
}
```
