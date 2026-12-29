/**
 * The script API types (part one): messages, engine events, timers, spawning,
 * saves, debug commands, audio and effects.
 */

import type { DecalComponent } from '@thirdlight/project-model';

import type { DebugCommandArg } from './actions';
import type { HeardEventRecord, NoticeEventRecord } from './sense-api';
import type { WalkEventRecord } from './walker-api';
import type { FluidEventRecord } from './water-api';

/** One message a script sent (`ctx.messages`). */
export interface BehaviorMessage {
  readonly name: string;
  /** The payload (a number, text or true/false), or null when none was sent. */
  readonly value: number | string | boolean | null;
  /** The entity whose script sent it. */
  readonly from: string;
  /** The step it was sent in (scripts see it in the next step). */
  readonly stepIndex: number;
}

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

/** The runtime side of `ctx.messages` (the behavior host fills in sender and receiver). */
export interface BehaviorMessageControl {
  send(from: string, name: unknown, value: unknown, target: unknown): boolean;
  received(to: string, name: unknown): readonly BehaviorMessage[];
  /** Every message sent in the previous step to every script or to `to`, in send order (`onMessage`). */
  all?(to: string): readonly BehaviorMessage[];
}

/**
 * One `ctx.events` entry for a trigger a script owns — the player
 * entered (`enter`) or left (`exit`) it in `stepIndex` (scripts see it in the
 * next step, like signals). A script owns the triggers on its own entity, on
 * the entity's descendants, and those named by its entityRef properties.
 */
export interface TriggerEventRecord {
  readonly type: 'enter' | 'exit';
  /** The trigger's entity id. */
  readonly trigger: string;
  /** The player character that entered or left (a player controller's object; one event each, as a collect event's `by`). */
  readonly by: string;
  readonly stepIndex: number;
}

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

/** A hitbox began or stopped touching another hitbox or the character. */
export interface ContactEventRecord {
  readonly type: 'contact' | 'separate';
  /** This side (a hitbox's object, or the character). */
  readonly entity: string;
  /** The other side. */
  readonly other: string;
  /** Unit vector from this side toward the other at the contact ([0, 0, 0] on separate). */
  readonly normal: readonly [number, number, number];
  readonly stepIndex: number;
}

/** A patroller turned around (at a wall, a ledge, the end of its waypoints, or by a script). */
export interface PatrolEventRecord {
  readonly type: 'turned';
  readonly entity: string;
  readonly reason: 'wall' | 'ledge' | 'end' | 'script';
  /** The direction it walks in now (a unit vector). */
  readonly direction: readonly [number, number, number];
  readonly stepIndex: number;
}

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

/**
 * An object with a physics body hit something, or was hit, harder than its
 * body's `impactSpeed`. What it met gets an event too: a wall, the floor or a
 * player character this one the other way round, another physics body its own
 * (when that one was hit hard enough for it). Somebody with a character body
 * was bumped into, or bumped into somebody: one event for each of the two.
 */
export interface ImpactEventRecord {
  readonly type: 'impact';
  /** The object this event is for: the physics body, the person or animal, or what it met. */
  readonly entity: string;
  /** The other side: an object's id, a player character's, a voxel world's ground as ray hits name it ('' when nothing touches it any more). */
  readonly other: string;
  /** How hard (m/s): how much the speed of the physics body changed, or how fast the two who bumped came together. For a person or an animal that a physics body hit, it is how fast one as heavy as they are would hit as hard: a football hurts little, a barrel a lot. */
  readonly speed: number;
  /** Where they met (world). */
  readonly point: readonly [number, number, number];
  /** Unit vector from the other side toward `entity`. */
  readonly normal: readonly [number, number, number];
  readonly stepIndex: number;
}

export type PrimitiveEventRecord = HealthEventRecord | ContactEventRecord | PatrolEventRecord | WalkEventRecord | NoticeEventRecord | HeardEventRecord | CollectEventRecord | FluidEventRecord | ImpactEventRecord;

/**
 * `ctx.timers` — named timers of one script instance, counted in
 * fixed steps (deterministic: `seconds × fixedStepHz` rounded, at least one
 * step). At most `MAX_TIMERS_PER_INSTANCE` (64) run per instance; a new run
 * (a restart) clears them.
 */
export interface BehaviorTimers {
  /**
   * Fire once, `seconds` from this step. Returns `false` (and changes
   * nothing) when a one-shot timer of that name and length is already
   * running — a script may call it every step; a different length restarts it.
   * @graphNode Start timer
   * @graphLabel name timer
   * @graphDefault seconds 1
   */
  after(name: string, seconds: number): boolean;
  /**
   * Fire every `seconds`, the first time `seconds` from this step. Returns
   * `false` (and changes nothing) when a repeating timer of that name and
   * period is already running.
   * @graphNode Start repeating timer
   * @graphLabel name timer
   * @graphDefault seconds 1
   */
  every(name: string, seconds: number): boolean;
  /**
   * True in the step the timer fires (in every phase of that step).
   * @graphPure
   * @graphNode Timer fired
   * @graphLabel name timer
   */
  fired(name: string): boolean;
  /**
   * Stop a timer; `false` when none of that name was running.
   * @graphNode Cancel timer
   * @graphLabel name timer
   */
  cancel(name: string): boolean;
}

/**
 * `ctx.spawn` / `ctx.destroy` in scripts. A spawn is requested
 * during a step and appears at the next step boundary (deterministic: in
 * request order); the id is returned at once. A new run removes every
 * spawned entity; saves never keep them.
 */
export interface BehaviorSpawnControl {
  /**
   * Copy the project prefab `prefabId` into the running game with its root at
   * `options.position` (`[x, y]` keeps the root's authored z, or `[x, y, z]`),
   * optional `rotation` (quaternion `[x, y, z, w]`) and `scale` (number or
   * `[x, y, z]`). `keepLoaded: true`: the copy survives scene loads,
   * unloads and reloads (as the object flag; writable later on its handle).
   * `properties`: this copy's own values for the script on the prefab's root
   * (keys its declaration has, each as the Inspector would take it; an object
   * property names a live object id), over the prefab's values; a save's
   * `spawned` section keeps them.
   * A prefab with a collider takes any rotation and scale too; a round one
   * (sphere, capsule, cylinder) one scale for all three axes.
   * Returns the new root id (`spawn-<n>`), or `null` when it is refused: an
   * engine limit (`MAX_SPAWNS_PER_STEP` a step, `MAX_LIVE_SPAWNED` alive), an
   * unknown prefab or bad options. The Console says why; the script runs on.
   */
  spawn(prefabId: string, options: { position: readonly number[]; rotation?: readonly number[]; scale?: number | readonly number[]; keepLoaded?: boolean; properties?: Readonly<Record<string, unknown>> }): string | null;
  /**
   * Remove a spawned entity and its children at the next step boundary.
   * `false` when it is already gone (or queued), and for an authored entity
   * (the Console says so): hide that with `ctx.game.setVisible` instead.
   */
  destroy(entityId: string): boolean;
}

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

/** The type of a debug command argument. */
export type DebugCommandArgType = 'number' | 'string' | 'boolean';

/** One declared argument of a debug command. */
export interface DebugCommandArgSpec {
  /** The argument's name (a letter or _, then letters, digits, _ . : -). */
  readonly name: string;
  readonly type: DebugCommandArgType;
  /** May be left out of a call (a call without it has no such key). */
  readonly optional?: boolean;
}

/** How a script declares a debug command (`ctx.debug.command(name, options)`). */
export interface DebugCommandOptions {
  /** One line the console and tools show (at most 120 characters). */
  readonly description?: string;
  /** The arguments in order (at most 8; the console also takes them by position). */
  readonly args?: readonly DebugCommandArgSpec[];
}

/** A registered debug command, as the console and tools list it. */
export interface DebugCommandSpec {
  readonly name: string;
  readonly description: string;
  readonly args: readonly DebugCommandArgSpec[];
}

/** The arguments of one debug command call. */
export type DebugCommandArgs = Readonly<Record<string, DebugCommandArg>>;

/**
 * The registered debug commands and the calls the game ran (the
 * newest last, at most 16): what a playtest needs to reproduce a run (each
 * call is an input-frame entry at its step).
 */
export interface DebugCommandState {
  /** The engine's own (`signal`) first, then those scripts declared. */
  readonly registered: readonly DebugCommandSpec[];
  readonly applied: readonly { readonly stepIndex: number; readonly name: string; readonly args: DebugCommandArgs }[];
  /** Bumped whenever `registered` or `applied` changes. */
  readonly revision: number;
}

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

/** A script sound's end (`ctx.audio.events()`), seen in the step after it happened. */
export interface AudioFinishedEvent {
  readonly kind: 'finished';
  readonly handle: number;
  readonly assetId: string;
  /** `ended`: it played to its end; `stopped`: a script stopped it (after its fade). */
  readonly reason: 'ended' | 'stopped';
}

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

/** Options of `ctx.audio.music`. */
export interface AudioMusicOptions {
  /** What the track belongs to (`object`; see `AudioPlayOptions.owner`): when it goes, the music is released over the track's fade. */
  owner?: 'object' | 'scene' | 'none';
}

/** A script's view of the music (`ctx.audio.musicState()`). */
export interface AudioMusicState {
  /** Who picks the track: the scripts (after `music`), or the host (`flow`: the engine has no level flow, so nothing plays then). */
  readonly owner: 'script' | 'flow';
  /** The scripts' track (null: silence, or the host owns it). */
  readonly track: string | null;
  /** The music duck now (1 = not ducked). */
  readonly duck: number;
}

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
  // The bus unions are written out, not named: the graph editor lists a choice in the order its declaration writes it.
  /**
   * Mix a bus (sfx, music, voice, ui) or the master over them all to `volume` (0–1) over `seconds` (0), on top of the player's volume setting.
   * @graphNode Set bus volume
   * @graphDefault volume 1
   * @graphDefault seconds 0
   */
  setBusVolume(bus: 'sfx' | 'music' | 'voice' | 'ui' | 'master', volume: number, seconds?: number): void;
  /**
   * The scripts' mix of a bus now (1 unless set).
   * @graphNode Bus volume
   * @graphPure
   */
  busVolume(bus: 'sfx' | 'music' | 'voice' | 'ui' | 'master'): number;
  /**
   * Stop every sound on `bus` (sfx, music, voice, ui; every bus when absent) over `fadeSeconds` (0), whoever started it; on the music bus (or every bus) the scripts' music track is released too. Returns how many sounds it stopped.
   * @graphNode Stop all sounds
   * @graphDefault fadeSeconds 0
   */
  stopAll(bus?: 'sfx' | 'music' | 'voice' | 'ui', fadeSeconds?: number): number;
}

/**
 * One request to the renderer's effect player (`ctx.effects`,
 * the `effect` component's signals, gameplay hooks). Presentation only:
 * requests are recorded in step order and taken by the adapter; nothing in
 * the simulation reads them back (replays do not depend on effects).
 */
export interface EffectRequest {
  readonly op: 'play' | 'stop' | 'set';
  /** play and set: the project effect; stop by entity: '' . */
  readonly effectId: string;
  /** play: the new play's handle (> 0); stop: the handle stopped (0 = every play on `entityId`; 0 without an entity: every script play, a run restart's); set: the running play changed. */
  readonly handle: number;
  /** The entity it plays on (it follows the entity), or null (at `position` in world space). */
  readonly entityId: string | null;
  /** World position (no entity), or the offset from the entity (metres). */
  readonly position: readonly [number, number, number];
  /** Overrides of the effect's public parameters (null = none); set: the new values, merged over the play's. */
  readonly params: Readonly<Record<string, number | readonly number[] | string>> | null;
  /** What asked: a script, the entity's `effect` component (its signal), or the engine's fluid effects (`fluid-effects.ts`). The character controller's gameplay hooks were deleted. */
  readonly source: 'script' | 'component' | 'fluid';
  /** A fluid effect's kind and strength (0–1; a splash's is the ring the ripple field stamps). Only on source `fluid`. */
  readonly fluid?: { readonly kind: 'splash' | 'wake' | 'mist'; readonly strength: number };
  /** The step it was asked in (1-based like the step being simulated). */
  readonly stepIndex: number;
}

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
  /**
   * Change public parameters of a running play (`play`'s handle): the values are merged over the play's own, and its next
   * particles read them (a rain's intensity, a fire's size). Refused, with nothing changed, for a handle this run did not
   * hand out, a script stopped, or older than the run's newest `EFFECT_LIVE_HANDLES` plays (`unknown_handle`), a parameter its effect does not expose to objects (`unknown_param`:
   * absent or private), or a value of the wrong type or out of its range, or more than 32 calls in one step (`invalid`). A play that ended by itself takes
   * the change and shows nothing.
   * @graphNode skip the values are named parameters of an effect, which a graph input cannot take yet
   */
  setParams(handle: number, values: Readonly<Record<string, number | readonly number[] | string>>): EffectParamsResult;
}

/** Why `ctx.effects.setParams` changed nothing. */
export type EffectParamsRefusal = 'unknown_handle' | 'unknown_param' | 'invalid';

/** `ctx.effects.setParams`' answer: the parameters changed, or why none was. */
export type EffectParamsResult = { readonly ok: true; readonly changed: number } | { readonly ok: false; readonly reason: EffectParamsRefusal; readonly message: string };

/**
 * One request to the renderer's projected decals (`ctx.decals`).
 * Presentation only, like {@link EffectRequest}: recorded in step order and
 * taken by the adapter; nothing in the simulation reads them back.
 */
export interface DecalRequest {
  /** spawn: a new decal; remove: fade one (or every one on `entityId`) out; clear: a new run, every spawned decal goes. */
  readonly op: 'spawn' | 'remove' | 'clear';
  /** spawn: the new decal's handle (> 0); remove: the handle (0 = every decal spawned on `entityId`). */
  readonly handle: number;
  /** spawn: the prefab it came from. */
  readonly prefabId: string;
  /** The object it sticks to (its position and rotation are then in the object's space), or null (world space). */
  readonly entityId: string | null;
  /** spawn: the prefab's decal, its box scaled; else null. */
  readonly decal: DecalComponent | null;
  /** The box's centre and rotation (its +Z out of the surface: it projects along −Z). */
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  /** Seconds before it fades out (0: until the transient budget makes room). */
  readonly lifetime: number;
  /** The step it was asked in (1-based like the step being simulated). */
  readonly stepIndex: number;
}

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
