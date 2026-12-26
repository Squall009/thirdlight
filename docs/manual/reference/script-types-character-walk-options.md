# Script API types (from `CharacterWalkOptions`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every declaration the script API reaches, as the runtime declares it (doc comments included), in the order the API reaches them.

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
  readonly rig: 'follow' | 'orbitPoint' | 'topDown' | 'fixed' | 'rail' | 'track' | 'firstPerson';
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
  /** A first person camera: how far it leans now, −1 (left) to 1 (right), as walls leave room. */
  readonly lean?: number;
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

<a id="script-type-net-connection"></a>
## `NetConnection`

```ts
/** A connection a script opened. */
export interface NetConnection {
  /** The connection's number (unique for the play). */
  readonly id: number;
  /** The endpoint id it was opened by. */
  readonly endpoint: string;
  /** 'connecting', 'open', 'closing' or 'closed'. */
  readonly state: NetConnectionState;
  /**
   * Send one binary message (at most 1 MiB). Never blocks: the message leaves at the end of the step. False when
   * the connection is not open, the message is too long, the step's sends would pass the connection's buffer
   * (1 MiB) or the step already made 1,024 sends. `secret` marks a message a recording keeps only the length of
   * (a password).
   */
  send(data: Uint8Array, options?: { readonly secret?: boolean }): boolean;
  /** Close it (an optional code 1000 or 3000–4999 and a reason of up to 123 characters); its `close` event follows. */
  close(code?: number, reason?: string): void;
}
```

<a id="script-type-net-event"></a>
## `NetEvent`

```ts
/** One event as a script reads it. */
export interface NetEvent {
  /** The endpoint id of its connection. */
  readonly endpoint: string;
  /** 'open', 'message', 'close' or 'error'. */
  readonly kind: NetEventKind;
  /** When it arrived (ms on the host's clock). */
  readonly time: number;
  /** A message's bytes (null for the other kinds). */
  readonly data: Uint8Array | null;
  /** A close's code (0 for the other kinds). */
  readonly code: number;
  /** A close's reason or an error's message ('' when none). */
  readonly reason: string;
}
```

<a id="script-type-behavior-net-time"></a>
## `BehaviorNetTime`

```ts
/** `ctx.net.time` — the local clock and the samples of the game's own ping and pong. */
export interface BehaviorNetTime {
  /**
   * This step's local time (ms, the clock events' `time` is on): the stamp a ping carries. Null until a connection
   * was opened.
   * @graphNode skip the clock is fed from code
   */
  now(): number | null;
  /**
   * One round trip of the game's ping: `sent` the local time the ping carried, `server` the server's time in its
   * answer, `received` the answer's arrival (absent: the newest message event of the endpoint this step). False
   * (said in the play log) for numbers that are not a round trip.
   * @graphNode skip the clock is fed from code
   */
  sample(endpoint: string, sent: number, server: number, received?: number): boolean;
}
```

<a id="script-type-behavior-net-objects"></a>
## `BehaviorNetObjects`

```ts
/** `ctx.net.objects` — the objects with a network identity, and what moves the ones with a networked transform. */
export interface BehaviorNetObjects {
  /**
   * The object with this network id in the space, or null.
   * @graphNode skip networked objects are fed from code
   */
  find(space: string, netId: number): string | null;
  /**
   * Feed snapshots (see `NetSnapshotBatch`) to the space's objects with a networked transform; each is drawn its
   * delay behind the server's clock. Returns how many were taken (an unknown id, an object without a networked
   * transform or numbers that are not finite are skipped; said in the play log).
   * @graphNode skip networked objects are fed from code
   */
  snapshots(space: string, batch: NetSnapshotBatch): number;
  /**
   * Give the space's objects paths (see `NetPathBatch`): each follows its points at its speed from its start time
   * on the server's clock, standing on the ground with its transform's `ground`. Returns how many were taken.
   * @graphNode skip networked objects are fed from code
   */
  paths(space: string, batch: NetPathBatch): number;
  /**
   * Move the object the local player drives (a networked transform with `predict`) at once, before its server
   * answers (see `NetPredictMove`): a velocity, or points to walk through at a speed. What its server says later
   * (`snapshots`, `paths`) corrects it. Returns false (said in the play log) for an unknown id, an object that does
   * not predict, or a bad move.
   * @graphNode skip networked objects are fed from code
   */
  predict(space: string, netId: number, move: NetPredictMove): boolean;
  /**
   * Queue copies of a networked prefab (see `NetSpawnBatch`): each comes in with its network id in the space, at its
   * start position and facing, with its own property values, as the step's spawn budget allows (a crowd takes a few
   * steps; `find` names each once it is in). Returns how many were queued (a taken id, a bad entry: skipped, said in
   * the play log).
   * @graphNode skip networked objects are fed from code
   */
  spawn(space: string, batch: NetSpawnBatch): number;
  /**
   * The copies with these network ids leave (at the next step boundary; `find` no longer names them now): a copy
   * without a script waits in its prefab's pool for a later spawn, one with a script is destroyed. No ids: every copy
   * of the space, its pools and its queue go (a map change). Returns how many copies (queued ones included).
   * @graphNode skip networked objects are fed from code
   */
  despawn(space: string, netIds?: ArrayLike<number>): number;
  /**
   * The waypoints reached, arrivals and corrections of the engine's last move (the step before), of one space or of
   * all.
   * @graphNode skip networked objects are fed from code
   */
  events(space?: string): readonly NetObjectEvent[];
}
```

<a id="script-type-net-message-decoder"></a>
## `NetMessageDecoder`

```ts
/** A game's namer of its messages: a short name, or null when it does not know the message. */
export type NetMessageDecoder = (data: Uint8Array, direction: NetMessageDirection) => string | null | undefined;
```

<a id="script-type-behavior-player"></a>
## `BehaviorPlayer`

```ts
/** One player of the game as scripts read them. */
export interface BehaviorPlayer {
  /** Their number, from 1: the same on every machine of the game. */
  readonly slot: number;
  /** A short text that stays one person's when they come back to an online game (`local-1`, … for the players at this machine). */
  readonly id: string;
  /** The name shown for them ('' for none). */
  readonly name: string;
  /** They play on this machine. */
  readonly local: boolean;
  /** The character (or other object) they drive now, or null. */
  readonly entityId: string | null;
  /**
   * Their input this step, as `ctx.input` reads the first local player's.
   * @graphNode skip a script on a player's own character reads that player's input as `ctx.input`
   */
  readonly input: BehaviorInputView;
}
```

<a id="script-type-player-join-options"></a>
## `PlayerJoinOptions`

```ts
/** What `ctx.players.join` takes. */
export interface PlayerJoinOptions {
  /** The name shown for them (up to 32 characters). */
  readonly name?: string;
}
```

<a id="script-type-online-state"></a>
## `OnlineState`

```ts
/** Where a game stands: 'alone': played on this machine only; 'server': it runs the game for others; otherwise a player's machine, on its way in or playing. */
export type OnlineState = 'alone' | 'server' | Exclude<JoinState, 'over'>;
```

<a id="script-type-online-option-value"></a>
## `OnlineOptionValue`

```ts
/** A value of one of the game's options (the project's Online play settings). */
export type OnlineOptionValue = boolean | number | string;
```

<a id="script-type-online-join-options"></a>
## `OnlineJoinOptions`

```ts
/** What `ctx.online.join` takes. */
export interface OnlineJoinOptions {
  readonly password?: string;
  /** The name of the first player at this machine (up to 32 characters; absent: as they are called now). */
  readonly name?: string;
}
```

<a id="script-type-online-host-options"></a>
## `OnlineHostOptions`

```ts
/** What `ctx.online.host` takes; what is absent is as the project has it. */
export interface OnlineHostOptions {
  /** The game's name in the lists of others (absent: the game's own). */
  readonly name?: string;
  /** Who joins has to know it ('' or absent: anybody can). */
  readonly password?: string;
  readonly maxPlayers?: number;
  /** Where others connect (absent: the project's port, or any free one when that is taken). */
  readonly port?: number;
  /** Go on from the last game hosted here, when the game keeps saves (absent: yes). */
  readonly continue?: boolean;
  /** Values of the game's options, by name. */
  readonly options?: Readonly<Record<string, OnlineOptionValue>>;
}
```

<a id="script-type-online-hosted"></a>
## `OnlineHosted`

```ts
/** The game this machine hosts. */
export interface OnlineHosted {
  /** `starting`, `open` (others can join), `failed` (`message` says why). */
  readonly state: 'starting' | 'open' | 'failed';
  readonly port: number;
  readonly message: string;
}
```

<a id="script-type-online-game-found"></a>
## `OnlineGameFound`

```ts
/** A game somebody hosts on the local network. */
export interface OnlineGameFound {
  readonly name: string;
  /** What `ctx.online.join` takes. */
  readonly address: string;
  readonly players: number;
  readonly maxPlayers: number;
  /** It asks for a password. */
  readonly locked: boolean;
  /** It runs the same build of the game: only then can it be joined. */
  readonly fits: boolean;
}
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
/** One UI event of this step (from the input frame), as a script reads it. */
export interface BehaviorUiEvent extends Omit<UiEventRecord, 'secret'> {
  /**
   * A password input's submit: `value` is its text, in this step only (a replay reads as many `*`). Recordings,
   * observations, diagnostics and saves never hold it; keep it out of script state and send it with `{ secret: true }`.
   */
  readonly secret?: true;
  /** Whose it is, by number: the first player at the machine it happened at (1 in a game of one player). A server of an online game hears everybody's. */
  readonly player: number;
}
```
