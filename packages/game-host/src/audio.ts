/**
 * @thirdlight/game-host — the injected browser audio owner, exported from
 * the `.` entry next to `createGameHost`.
 *
 * Binding surface: `GameCueEvent`, `GameAudioStatus`,
 * `GameAudioOwner` (registerCue / submit / unlock / setMuted / setHidden /
 * status / dispose), `GameAudioError` (closed codes: audio_decode_failed,
 * audio_unsupported, audio_disposed, audio_invalid_bytes; message ≤ 256
 * chars, log-safe).
 *
 * Normative rules realized here:
 *  1. Bytes in, by the host's reader — registerCue takes a Uint8Array the
 *     host obtained via the verified read, and the host's `source` gives
 *     each file's load settings and verified bytes. No fetch, XHR, data:
 *     string or base64 anywhere in this module; the one URL is a streamed
 *     file's, handed to a media element the page's factory makes
 *     (audio-loading.ts). Cue events carry assetId only.
 *  2. Decode is bounded and asynchronous — decodeAudioData on a COPY of the
 *     supplied bytes; a failure is a bounded per-cue diagnostic, never a
 *     throw across the host boundary; bytes are never mutated.
 *  3. Voice cap — at most AUDIO_MAX_VOICES = 8 concurrent voices; a new cue
 *     when all 8 are busy is dropped with a bounded `voice_cap` diagnostic,
 *     never queued; every voice is released on ended/stop.
 *  4. Dedupe by run/event identity — each id plays at most once per owner;
 *     the current runId's ids are kept; a runId change clears them
 *     (an event never refires on re-entry).
 *  5. Stale async work is cancelled — a runId change (stop/replay) and
 *     dispose() mark every in-flight decode and pending voice stale; a
 *     decode that resolves afterwards is discarded, never played; a cue
 *     from a previous run is never replayed into a new run.
 *  6. Suspend on hidden/stop — setHidden(true) suspends the owned context;
 *     setHidden(false) attempts resume() only when already unlocked; a
 *     rejected resume degrades to blocked status, not an error.
 *  7. The browser decides the unlock — unlock() is asked by the host once at
 *     the game's start and again on each trusted activating event until the
 *     sound runs (audio-unlock.ts); the browser starts the context or
 *     refuses, and a refusal is a soft state the next ask may lift. The
 *     owner never trusts anything by itself and never unlocks on
 *     registerCue/submit. Gameplay never waits for audio.
 *  8. Close on dispose — dispose() closes exactly the contexts it created,
 *     once; the second call returns alreadyDisposed; closing is synchronous
 *     with respect to public state (after dispose, every other method
 *     returns audio_disposed / disposed).
 *  9. Never a server sound device — this module is the browser entry; the
 *     pure runtime never constructs an AudioContext, never imports this
 *     owner and never sees bytes.
 *
 * Determinism: the owner reads no clock, no timer and no global audio
 * state — the environment is the injected `contextFactory` (rule 7 seam),
 * and every observation in the tests is a public state transition or the
 * bounded diagnostic log. The additive `diagnostics()` method is the
 * owner's bounded log surface (the contract's failure table names "one
 * bounded diagnostic is recorded" as behavior; the 8 binding interface
 * members are exactly the contracted set and are unchanged by this
 * additive read-only method).
 */

import { AUDIO_MAX_LATE_MS_DEFAULT, clipMessage, createResourceManager, type ResourceManager } from '@thirdlight/runtime';
import { AUDIO_VOICE_CAP, AUDIO_VOICES_DEFAULT, distanceGain, listenerRelative } from '@thirdlight/runtime';

import { makeMixerGraph, type MixerGraph } from './audio-buses';
import { createAudioLoader, type AudioAssetSource, type AudioLoadType, type LoaderContextLike, type MediaElementLike, type Playable, type StreamValue } from './audio-loading';

export type { AudioAssetSource, AudioLoadType, MediaElementLike } from './audio-loading';

/**
 * Rule 3 — the concurrent voice cap: the default of the project's
 * `audio_voices` setting (`maxVoices`), which may go up to `AUDIO_VOICE_LIMIT`.
 */
export const AUDIO_MAX_VOICES = AUDIO_VOICES_DEFAULT;
/** The engine limit on concurrent voices (`audio_voices` at most). */
export const AUDIO_VOICE_LIMIT = AUDIO_VOICE_CAP;
/** The bounded diagnostic ring size (drop-oldest). */
export const AUDIO_MAX_DIAGNOSTICS = 64;

/**
 * One cue event: a registered sound to play at most once per run. The id is
 * the dedupe key (a caller's convention, e.g. `${runId}/${kind}/${stepIndex}`);
 * `kind` is the caller's label (diagnostics only).
 */
export interface GameCueEvent {
  readonly id: string;
  readonly kind: string;
  readonly assetId: string;
  readonly runId: string;
  readonly stepIndex: number;
}

export type GameAudioStatus =
  | { readonly state: 'unsupported'; readonly reason: 'no_audio_context' }
  | { readonly state: 'blocked'; readonly reason: 'autoplay_denied' | 'no_device' }
  | { readonly state: 'ready'; readonly muted: boolean; readonly unlocked: boolean }
  | { readonly state: 'disposed' };

export interface GameAudioError {
  readonly code:
    | 'audio_decode_failed'
    | 'audio_unsupported'
    | 'audio_disposed'
    | 'audio_invalid_bytes';
  /** ≤ 256 chars, log-safe. */
  readonly message: string;
}

/** The owner's bounded diagnostic log codes (additive surface — the closed
 * GameAudioError codes plus the behavioral diagnostics the contract's
 * failure table and rules 3/5 name). */
export type GameAudioDiagnosticCode =
  | 'audio_decode_failed'
  | 'audio_invalid_bytes'
  | 'audio_unsupported'
  | 'voice_cap'
  | 'stale_work_discarded'
  | 'cue_skipped'
  | 'late_dropped'
  | 'suspend_failed';

export interface GameAudioDiagnostic {
  readonly code: GameAudioDiagnosticCode;
  readonly assetId: string | null;
  /** ≤ 256 chars, log-safe. */
  readonly message: string;
}

/** The injected Web Audio surface — structural (the owner never imports DOM
 * types or `window`; the browser entry's guarded factory satisfies it). */
export interface AudioBufferLike {
  readonly duration: number;
  readonly sampleRate: number;
  readonly length: number;
}

export interface AudioNodeLike {
  connect(target: AudioNodeLike): void;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: { value: number; setValueAtTime?(v: number, t: number): void; linearRampToValueAtTime?(v: number, t: number): void; cancelScheduledValues?(t: number): void };
  disconnect?(): void;
}

export interface BufferSourceLike {
  buffer: AudioBufferLike | null;
  onended: (() => void) | null;
  connect(target: AudioNodeLike): void;
  start(): void;
  stop(when?: number): void;
  /** Music loops. */
  loop?: boolean;
  /** Pitch (the playback rate). */
  readonly playbackRate?: { value: number };
}

/** An automatable parameter (Web Audio AudioParam). */
export interface AudioParamLike {
  value: number;
}

/** The positional sound's panner (Web Audio PannerNode). */
export interface PannerNodeLike extends AudioNodeLike {
  panningModel: string;
  distanceModel: string;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  readonly positionX?: AudioParamLike;
  readonly positionY?: AudioParamLike;
  readonly positionZ?: AudioParamLike;
  setPosition?(x: number, y: number, z: number): void;
  disconnect?(): void;
}

/** The context's listener (Web Audio AudioListener). */
export interface AudioListenerLike {
  readonly positionX?: AudioParamLike;
  readonly positionY?: AudioParamLike;
  readonly positionZ?: AudioParamLike;
  readonly forwardX?: AudioParamLike;
  readonly forwardY?: AudioParamLike;
  readonly forwardZ?: AudioParamLike;
  readonly upX?: AudioParamLike;
  readonly upY?: AudioParamLike;
  readonly upZ?: AudioParamLike;
  setPosition?(x: number, y: number, z: number): void;
  setOrientation?(x: number, y: number, z: number, ux: number, uy: number, uz: number): void;
}

export interface AudioContextLike {
  readonly state: 'suspended' | 'running' | 'closed';
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  decodeAudioData(data: ArrayBuffer): Promise<AudioBufferLike>;
  createBufferSource(): BufferSourceLike;
  createGain(): GainNodeLike;
  readonly destination: AudioNodeLike;
  /** A streamed file's element in the graph (absent: streams play as decode-while-playing). */
  createMediaElementSource?(element: MediaElementLike): AudioNodeLike & { disconnect?(): void };
  /** The clock the music crossfades on (absent: gains jump). */
  readonly currentTime?: number;
  /** Positional sound (absent: positional sounds play unpanned). */
  createPanner?(): PannerNodeLike;
  readonly listener?: AudioListenerLike;
}

/** The mixer buses (`ui`, the menu sounds; `voice`, dialogue). */
export type AudioBus = 'master' | 'music' | 'sfx' | 'ui' | 'voice';

/**
 * The panning model of every positional sound. Equal-power:
 * the same on every browser (HRTF's impulse responses differ per browser),
 * cheap enough for every voice at once, and right on speakers as well as
 * headphones.
 */
export const AUDIO_PANNING_MODEL = 'equalpower';

/** Voices listed in the audio observation (a tl_game_observe document stays within 16 KiB). */
export const AUDIO_OBSERVED_VOICES = 24;

/** How a positional sound fades (the simulation's `AudioSpatial`). */
export interface AudioSpatialLike {
  readonly distanceModel: 'linear' | 'inverse' | 'exponential';
  readonly refDistance: number;
  readonly maxDistance: number;
  readonly rolloff: number;
}

/** One command of the simulation's audio intent log (runtime `AudioCommand`, structurally). */
export type AudioCommandLike =
  | { readonly op: 'play'; readonly stepIndex: number; readonly handle: number; readonly assetId: string; readonly bus: 'sfx' | 'music' | 'voice' | 'ui'; readonly volume: number; readonly loop: boolean; readonly pitch: number; readonly fadeIn: number; readonly stinger?: true; readonly entityId?: string; readonly position?: readonly [number, number, number]; readonly spatial?: AudioSpatialLike; readonly maxLateMs?: number }
  | { readonly op: 'stop'; readonly stepIndex: number; readonly handle: number; readonly fade: number }
  | { readonly op: 'fade'; readonly stepIndex: number; readonly handle: number; readonly to: number; readonly seconds: number }
  | { readonly op: 'set'; readonly stepIndex: number; readonly handle: number; readonly volume?: number; readonly pitch?: number; readonly loop?: boolean }
  | { readonly op: 'music'; readonly stepIndex: number; readonly assetId: string | null; readonly fade: number; readonly release?: true }
  | { readonly op: 'duck'; readonly stepIndex: number; readonly level: number; readonly seconds: number; readonly bus?: 'sfx' }
  | { readonly op: 'bus'; readonly stepIndex: number; readonly bus: 'sfx' | 'music' | 'voice' | 'ui'; readonly volume: number; readonly seconds: number }
  | { readonly op: 'reset'; readonly stepIndex: number };

/** One live voice as the Web Audio graph has it (observation; not what is heard). */
export interface AudioVoiceInfo {
  /** A script sound's handle (0: an audio source's loop, see `key`). */
  readonly handle: number;
  readonly key?: string;
  readonly assetId: string;
  readonly bus: 'sfx' | 'music' | 'voice' | 'ui';
  /** `pending`: waiting for its bytes or the sound unlock; `stopping`: fading out. */
  readonly state: 'playing' | 'pending' | 'stopping';
  readonly loop: boolean;
  /** The voice gain node's value now (fades included). */
  readonly gain: number;
  /** The source's playback rate. */
  readonly rate: number;
  /** A script sound that started late: how long after its play command (ms; absent: at once). */
  readonly lateMs?: number;
  /** Positional: the panner's stereo pan for the listener (−1 left … 1 right) and its distance gain. */
  readonly pan?: number;
  readonly distanceGain?: number;
  readonly distance?: number;
  readonly position?: readonly [number, number, number];
}

/** The audio observation (voices, music, buses, listener). */
export interface AudioObservation {
  /** The first `AUDIO_OBSERVED_VOICES` voices (the observation stays bounded). */
  readonly voices: readonly AudioVoiceInfo[];
  /** Every live voice (script sounds and panned audio sources). */
  readonly voiceCount: number;
  readonly music: { readonly owner: 'script' | 'host'; readonly assetId: string | null; readonly playing: boolean; readonly duck: number };
  /** The SFX duck node's value now (a dialogue voice ducks effects; 1 = not ducked). */
  readonly sfxDuck: number;
  /** Each bus gain node's value (the player's volume × the scripts' mix). */
  readonly buses: Readonly<Record<'sfx' | 'music' | 'voice' | 'ui', number>>;
  readonly listener: { readonly position: readonly [number, number, number]; readonly rotation: readonly [number, number, number, number] } | null;
  readonly panningModel: string;
  /** The owner's newest diagnostics (at most 3, each ≤ 256 chars, log-safe). */
  readonly diagnostics: readonly string[];
  /**
   * Script sounds whose file was not ready when played: how many started
   * late (and the latest lateness) and how many were dropped past their
   * bound, with the newest outcomes (at most `AUDIO_OBSERVED_LATE`).
   */
  readonly late: AudioLateReport;
}

/** Late outcomes listed in the observation. */
export const AUDIO_OBSERVED_LATE = 8;

/** What happened to script sounds that were not ready when played. */
export interface AudioLateReport {
  /** Started after their play command (the file was read or decoded first). */
  readonly started: number;
  /** Dropped: not ready within their bound. */
  readonly dropped: number;
  readonly recent: readonly AudioLateOutcome[];
}

export interface AudioLateOutcome {
  readonly handle: number;
  readonly assetId: string;
  readonly outcome: 'started' | 'dropped';
  /** How late it started, or how long it had waited when dropped (ms). */
  readonly lateMs: number;
  /** The caller's bound (ms). */
  readonly maxLateMs: number;
  /** Dropped: what it waited for (its file, or the player's first gesture that turns sound on). */
  readonly waitedFor?: 'file' | 'unlock';
}
/** Sounds the audio report lists one by one (the rest are only counted). */
export const AUDIO_REPORT_LISTED = 8;
/** The newest notes and late outcomes the audio report carries. */
export const AUDIO_REPORT_NOTES = 4;

/** Why a sound did not play (the audio report counts each). */
export type AudioSkipReason = 'muted' | 'locked' | 'not_ready' | 'decode_failed' | 'not_registered' | 'voice_cap' | 'context_closed' | 'stale_run';

/**
 * The audio block of Play diagnostics: whether sound can play and why not,
 * what plays now, and the sounds that did not play or started late, with
 * why — what a silent Play needs to be explained.
 */
export interface AudioReport {
  readonly unlock: {
    /**
     * locked: no sound until the player's first key press or click in the
     * game; unlocked: sound plays; blocked: the browser refused (autoplay
     * policy, no output device); unsupported: no Web Audio here.
     */
    readonly state: 'locked' | 'unlocked' | 'blocked' | 'unsupported' | 'disposed';
    readonly reason?: 'waiting_for_gesture' | 'autoplay_denied' | 'no_device' | 'no_audio_context';
    /** The AudioContext's state (none: not created yet — it is made on the first gesture). */
    readonly context: 'none' | 'suspended' | 'running' | 'closed';
    readonly muted: boolean;
    /** The page is hidden (sound pauses until it shows again). */
    readonly hidden: boolean;
  };
  readonly playing: {
    /** The wanted track, whether it sounds, and what it waits for when it does not. */
    readonly music: { readonly assetId: string | null; readonly playing: boolean; readonly waitingFor?: 'unlock' | 'muted' | 'file' };
    /** Sounding now: one-shots and script sounds (by bus), loops. */
    readonly voices: number;
    readonly byBus: Readonly<Record<'sfx' | 'ui' | 'voice' | 'music', number>>;
    readonly loops: number;
    /** Script sounds waiting to start (their file, or the unlock). */
    readonly pending: number;
    /** The first `AUDIO_REPORT_LISTED` of them. */
    readonly list: readonly { readonly assetId: string; readonly bus: 'sfx' | 'ui' | 'voice' | 'music'; readonly kind: 'sound' | 'loop' | 'music'; readonly state: 'playing' | 'pending' | 'stopping' }[];
  };
  /** Sounds started since the play began, by bus (music: tracks started). */
  readonly started: Readonly<Record<'sfx' | 'ui' | 'voice' | 'music', number>>;
  /** Sounds that did not play since the play began, by why (only reasons that happened). */
  readonly skipped: Readonly<Partial<Record<AudioSkipReason, number>>>;
  /** Script sounds that started late or were dropped as too late (the newest `AUDIO_REPORT_NOTES`). */
  readonly late: AudioLateReport;
  /** The newest notes, each saying which sound and why (at most `AUDIO_REPORT_NOTES`). */
  readonly notes: readonly string[];
}

/** Names each owner's holders apart in a shared resource manager. */
let ownerSerial = 0;
/** One-shot sounds' holder names. */
let soundSerial = 0;
/** The holder of the files given to the owner directly (registerCue, registerMusic). */
const REGISTERED = 'registered';

export interface GameAudioOwnerConfig {
  /**
   * The environment's AudioContext producer, injected by the browser entry.
   * Invoked on each `unlock()` until it yields a context; the owner then
   * creates exactly ONE context (never on registerCue or submit: the host
   * asks at the game's start and on activating events). Returning `null`
   * reports status `unsupported`/`no_audio_context` (the game plays
   * silently; a later gesture may retry with a recovered environment).
   */
  readonly contextFactory?: () => AudioContextLike | null;
  /** The project's `audio_voices` (1–32; absent: `AUDIO_MAX_VOICES`). */
  readonly maxVoices?: number;
  /**
   * The page's resource manager: every file's bytes, decoded buffer and
   * stream are held there (see audio-loading.ts). Absent: a manager of the
   * owner's own.
   */
  readonly resources?: ResourceManager;
  /** Each audio file's load settings and verified bytes (the host's catalog); absent: only registered files play. */
  readonly source?: (assetId: string) => Promise<AudioAssetSource | undefined>;
  /** A media element for a streamed file (the browser page's; absent: streams play as decode-while-playing). */
  readonly createMediaElement?: () => MediaElementLike | null;
  /** A millisecond clock for the lateness bound (absent: `performance.now`). */
  readonly now?: () => number;
  /**
   * Told once, the first time a sound is dropped because every voice is
   * busy (`voice_cap`): the author sees it in Play's Problems; later drops
   * are only counted (`skipped.voice_cap`).
   */
  readonly onProblem?: (code: 'voice_cap', message: string) => void;
}

interface Voice {
  readonly source: PlaySource;
  readonly assetId: string;
  readonly bus: 'sfx' | 'ui';
  /** True once the source fired onended (stop() must not be called again —
   * real Web Audio throws InvalidStateNode on stop-after-ender). */
  ended: boolean;
  released: boolean;
  /** What it holds its buffer as (a sound decoded when played). */
  holder?: string;
}

/** The owner (the audio owner interface + the additive `diagnostics()` read). */
export interface GameAudioOwner {
  registerCue(
    assetId: string,
    bytes: Uint8Array,
  ): { ok: true } | { ok: false; error: GameAudioError };
  submit(events: readonly GameCueEvent[]): { ok: true } | { ok: false; error: GameAudioError };
  unlock(): Promise<GameAudioStatus>;
  setMuted(muted: boolean): GameAudioStatus;
  setHidden(hidden: boolean): GameAudioStatus;
  status(): GameAudioStatus;
  dispose(): { readonly ok: true; readonly alreadyDisposed?: true };
  /** Additive observation surface (not a binding owner member): the bounded
   * diagnostic ring, newest last. */
  diagnostics(): readonly GameAudioDiagnostic[];
  /** The audio block of Play diagnostics (unlock state, what plays, what did not and why). */
  report?(): AudioReport;
  /** Additive observation surface (the host observation's
   * `sound.voices`): the live concurrent voice count (0..8). */
  liveVoices(): number;
  /** Register a music track (decoded when it first plays). */
  registerMusic?(assetId: string, bytes: Uint8Array): { ok: true } | { ok: false; error: GameAudioError };
  /** Loop a track (null: silence), crossfading from the current one. */
  playMusic?(assetId: string | null, fadeSeconds?: number): void;
  /** A bus volume, 0–1. */
  setVolume?(bus: AudioBus, value: number): void;
  volumes?(): Readonly<Record<AudioBus, number>>;
  /** The wanted track, whether it sounds, and the music bus gain node's value. */
  musicStatus?(): { readonly assetId: string | null; readonly playing: boolean; readonly gain: number };
  /**
   * A one-shot sound (a registered cue) at a volume (a script's
   * ctx.audio.play). `bus` 'ui' plays it on the menu-sound bus
   * (default 'sfx').
   */
  playSound?(assetId: string, volume: number, bus?: 'sfx' | 'ui'): boolean;
  /** One-shot sounds started per bus since creation (observation). */
  soundsPlayed?(): Readonly<Record<'sfx' | 'ui', number>>;
  /** A looping emitter (an audio source) at a gain; null stops it. */
  setLoop?(key: string, assetId: string | null, gain: number): void;
  /** The live loops (key → gain), for observation. */
  loops?(): Readonly<Record<string, number>>;
  /**
   * Execute one command of the simulation's audio intent log
   * (handles, fades, pitch, loop, music, stingers, duck, bus mix, reset).
   */
  command?(c: AudioCommandLike): void;
  /**
   * Once per frame — the listener (the active camera's pose; null:
   * unchanged) and where each positional voice's entity is now (null: gone,
   * the voice stays where it was). Also starts voices waiting for bytes.
   */
  spatialFrame?(listener: { readonly position: readonly number[]; readonly rotation: readonly number[] } | null, positionOf: (entityId: string) => readonly number[] | null): void;
  /** The listener's fluid's muffle (its `underwater.muffle`; null: the listener is in none): the sfx and voice buses' low-pass. */
  setMuffle?(muffle: number | null): void;
  /** A positional loop (an audio source in the panner model) — `setLoop` with a place. */
  setSpatialLoop?(key: string, assetId: string | null, gain: number, position: readonly number[], spatial: AudioSpatialLike): void;
  /** The audio observation, or null before scripts used audio and while nothing positional plays. */
  observeAudio?(): AudioObservation | null;
  /**
   * Load what `holder` keeps of a file ahead of its plays: a scene's preload,
   * dialogue lines read ahead (by its load type). `decode`: a file decoded
   * while playing is decoded now too (a play that is about to come).
   */
  holdAudio?(assetId: string, holder: string, decode?: boolean): void;
  /** Let go of what `holder` holds (a scene unloaded, lines no longer ahead). */
  releaseAudio?(holder: string): void;
  /** The holders a sound's first play keeps its file for (the scenes loaded now; empty: the whole play). */
  setAudioScope?(holders: readonly string[]): void;
}

/**
 * One playing sound in the graph: a buffer source, or a streamed file's
 * element (its node in the graph; start/stop/loop/rate on the element).
 */
interface PlaySource {
  readonly node: AudioNodeLike;
  onended: (() => void) | null;
  loop: boolean;
  rate: number;
  start(): void;
  /** Stop now, or at the context time `when` (after a fade). */
  stop(when?: number): void;
  /**
   * A stream's element plays on while the context is suspended (its clock is
   * its own): hidden pauses it and visible plays it on, so it resumes in place
   * like a buffer source. Absent for buffer sources (the context holds them).
   */
  hold?(paused: boolean): void;
}

function bufferPlay(ctx: AudioContextLike, buffer: AudioBufferLike): PlaySource {
  const s = ctx.createBufferSource();
  s.buffer = buffer;
  return {
    node: s,
    get onended() {
      return s.onended;
    },
    set onended(f) {
      s.onended = f;
    },
    get loop() {
      return s.loop === true;
    },
    set loop(v) {
      s.loop = v;
    },
    get rate() {
      return s.playbackRate?.value ?? 1;
    },
    set rate(v) {
      if (s.playbackRate !== undefined) s.playbackRate.value = v;
    },
    start: () => s.start(),
    stop: (when) => (when === undefined ? s.stop() : s.stop(when)),
  };
}

function streamPlay(ctx: AudioContextLike, v: StreamValue): PlaySource {
  const el = v.element;
  let ended: (() => void) | null = null;
  const onEnded = (): void => {
    if (!el.loop) ended?.();
  };
  el.addEventListener('ended', onEnded);
  // The rate changes the pitch too, as a buffer source's does.
  el.preservesPitch = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  return {
    node: v.node as AudioNodeLike,
    hold: (paused) => {
      if (stopped) return;
      if (paused) el.pause();
      else void el.play().catch(() => undefined);
    },
    get onended() {
      return ended;
    },
    set onended(f) {
      ended = f;
    },
    get loop() {
      return el.loop;
    },
    set loop(x) {
      el.loop = x;
    },
    get rate() {
      return el.playbackRate;
    },
    set rate(x) {
      el.playbackRate = x;
    },
    start: () => {
      // After the unlock gesture the page has the user activation the autoplay policy asks for.
      void el.play().catch(() => ended?.());
    },
    stop: (when) => {
      const now = ctx.currentTime;
      stopped = true;
      if (when === undefined || now === undefined || when <= now) {
        el.pause();
        return;
      }
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => el.pause(), (when - now) * 1000);
    },
  };
}


export function createGameAudioOwner(config: GameAudioOwnerConfig = {}): GameAudioOwner {
  const factory = config.contextFactory;
  const maxVoices =
    typeof config.maxVoices === 'number' && Number.isFinite(config.maxVoices)
      ? Math.max(1, Math.min(AUDIO_VOICE_LIMIT, Math.floor(config.maxVoices)))
      : AUDIO_MAX_VOICES;
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  const now = config.now ?? (() => (perf !== undefined ? perf.now() : 0));

  let disposed = false;
  let context: AudioContextLike | null = null;
  let contextCreated = false; // the factory has produced the (only) context
  let unlocked = false;
  let muted = false;
  let hidden = false;
  let blockedReason: 'autoplay_denied' | 'no_device' | null = null;
  /** The last gesture's context factory made none (no Web Audio; a later gesture retries). */
  let noContext = false;
  /** Sounds started by bus, and sounds that did not play by why, since the owner was made (the audio report). */
  const startedBy: Record<'sfx' | 'ui' | 'voice' | 'music', number> = { sfx: 0, ui: 0, voice: 0, music: 0 };
  const skippedBy: Partial<Record<AudioSkipReason, number>> = {};

  /** Bumped by a runId change and by dispose() (rule 5: a cue of an old run is never played into a new one). */
  let activeRunId: string | null = null;
  const playedIds = new Set<string>();
  const voices = new Set<Voice>();
  const diagnostics: GameAudioDiagnostic[] = [];
  // Buses (created with the context) and music.
  const volumes: Record<AudioBus, number> = { master: 1, music: 0.8, sfx: 1, ui: 1, voice: 1 };
  const played: Record<'sfx' | 'ui', number> = { sfx: 0, ui: 0 };
  let buses: Record<AudioBus, GainNodeLike> | null = null;
  /** The graph the buses are in (with the listener's filter), and the listener's fluid's muffle (null: in none). */
  let mixer: MixerGraph | null = null;
  let muffle: number | null = null;
  /** The music duck, between the tracks and the music bus. */
  let duckNode: GainNodeLike | null = null;
  let duckLevel = 1;
  /** The SFX duck (a dialogue voice ducks effects) — a factor of the SFX bus gain (no extra node: the graph stays as it was). */
  let sfxDuckLevel = 1;
  /** The scripts' mix per bus (each bus gain = the player's volume × this). */
  const mix: Record<'sfx' | 'music' | 'voice' | 'ui', number> = { sfx: 1, music: 1, voice: 1, ui: 1 };
  const resources: ResourceManager = config.resources ?? createResourceManager({ schedule: (run) => queueMicrotask(run) });
  ownerSerial += 1;
  const holderPrefix = `audio${ownerSerial}/`;
  /** Every file's bytes, buffers and streams, by load type, in the resource manager. */
  const loader = createAudioLoader({
    resources,
    prefix: holderPrefix,
    ...(config.source !== undefined ? { source: config.source } : {}),
    ...(config.createMediaElement !== undefined ? { createMediaElement: config.createMediaElement } : {}),
    onReady: () => {
      if (disposed) return;
      pumpPending();
      if (wantedMusic !== null && (track === null || track.assetId !== wantedMusic)) syncMusic();
    },
    onFailed: (assetId, message) => diag('audio_decode_failed', assetId, `${assetId} could not be read or decoded (${message}); the game plays without it`),
  });
  /** What a play for `holder` gets now; nothing is decoded or read while muted. */
  const playable = (assetId: string, holder: string): Playable => (muted ? 'wait' : loader.playable(assetId, holder));
  const letGo = (holder: string): void => loader.release(holder);

  /** The host's track (`playMusic`) and the scripts' (undefined: the host owns the music). */
  let hostMusic: string | null = null;
  let scriptMusic: string | null | undefined = undefined;
  let wantedMusic: string | null = null;
  let wantedFade = 1;
  let track: { assetId: string; source: PlaySource; gain: GainNodeLike } | null = null;
  let trackSerial = 0;

  const busGain = (bus: Exclude<AudioBus, 'master'>): number => volumes[bus] * mix[bus] * (bus === 'sfx' ? sfxDuckLevel : 1);

  function ensureBuses(ctx: AudioContextLike): Record<AudioBus, GainNodeLike> {
    if (buses !== null) return buses;
    mixer = makeMixerGraph(ctx, { master: muted ? 0 : volumes.master, music: busGain('music'), sfx: busGain('sfx'), ui: busGain('ui'), voice: busGain('voice'), duck: duckLevel }, muffle);
    duckNode = mixer.duck;
    buses = mixer.buses;
    return buses;
  }

  function ramp(g: GainNodeLike, to: number, seconds: number, ctx: AudioContextLike): void {
    const t = ctx.currentTime;
    if (t === undefined || g.gain.linearRampToValueAtTime === undefined || seconds <= 0) {
      g.gain.value = to;
      return;
    }
    g.gain.cancelScheduledValues?.(t);
    g.gain.setValueAtTime?.(g.gain.value, t);
    g.gain.linearRampToValueAtTime(to, t + seconds);
  }

  /** A playing source for what `playable` gave. */
  const sourceOf = (ctx: AudioContextLike, p: Exclude<Playable, 'wait' | 'failed'>): PlaySource => (p.kind === 'buffer' ? bufferPlay(ctx, p.buffer as AudioBufferLike) : streamPlay(ctx, p.stream));

  // Looping emitters (audio sources) by key.
  const loopVoices = new Map<string, { assetId: string; source: PlaySource; gain: GainNodeLike }>();
  const loopGains = new Map<string, number>();
  /** Positional loops' panners and places (key → ...). */
  const loopSpatial = new Map<string, { panner: PannerNodeLike | null; position: [number, number, number]; spatial: AudioSpatialLike }>();

  // ---- Script sounds by handle ----------------------------------
  interface HandleVoice {
    readonly handle: number;
    readonly assetId: string;
    readonly bus: 'sfx' | 'music' | 'voice' | 'ui';
    readonly stinger: boolean;
    loop: boolean;
    pitch: number;
    /** The volume the simulation has now (applied as is when a pending voice starts). */
    volume: number;
    fadeIn: number;
    source: PlaySource | null;
    gain: GainNodeLike | null;
    panner: PannerNodeLike | null;
    readonly entityId: string | null;
    /** The offset from the entity, or the world position. */
    readonly offset: readonly [number, number, number] | null;
    readonly spatial: AudioSpatialLike | null;
    /** Where it is now (positional). */
    world: [number, number, number] | null;
    stopping: boolean;
    /** When its play command arrived (the owner's clock, ms) and how late it may start. */
    readonly askedAt: number;
    readonly maxLateMs: number;
    /** How late it started (ms). */
    lateMs: number;
  }
  const handleVoices = new Map<number, HandleVoice>();
  let audioUsed = false;
  let listenerPose: { position: [number, number, number]; rotation: [number, number, number, number] } | null = null;
  const late = { started: 0, dropped: 0, recent: [] as AudioLateOutcome[] };
  const noteLate = (o: AudioLateOutcome): void => {
    if (o.outcome === 'started') late.started += 1;
    else late.dropped += 1;
    late.recent.push(o);
    if (late.recent.length > AUDIO_OBSERVED_LATE) late.recent.shift();
  };

  const clamp01 = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

  function setParam(p: AudioParamLike | undefined, v: number): boolean {
    if (p === undefined) return false;
    p.value = v;
    return true;
  }

  function placePanner(panner: PannerNodeLike, at: readonly number[]): void {
    const ok = setParam(panner.positionX, at[0]!) && setParam(panner.positionY, at[1]!) && setParam(panner.positionZ, at[2]!);
    if (!ok) panner.setPosition?.(at[0]!, at[1]!, at[2]!);
  }

  function makePanner(ctx: AudioContextLike, spatial: AudioSpatialLike, at: readonly number[]): PannerNodeLike | null {
    if (ctx.createPanner === undefined) return null;
    const p = ctx.createPanner();
    p.panningModel = AUDIO_PANNING_MODEL;
    p.distanceModel = spatial.distanceModel;
    p.refDistance = spatial.refDistance;
    p.maxDistance = spatial.maxDistance;
    p.rolloffFactor = spatial.rolloff;
    placePanner(p, at);
    return p;
  }

  function applyListener(ctx: AudioContextLike): void {
    const l = ctx.listener;
    if (l === undefined || listenerPose === null) return;
    const [px, py, pz] = listenerPose.position;
    const [x, y, z, w] = listenerPose.rotation;
    // Forward = q·(0, 0, −1), up = q·(0, 1, 0) (a camera looks down −Z).
    const fx = -(2 * (x * z + w * y));
    const fy = -(2 * (y * z - w * x));
    const fz = -(1 - 2 * (x * x + y * y));
    const ux = 2 * (x * y - w * z);
    const uy = 1 - 2 * (x * x + z * z);
    const uz = 2 * (y * z + w * x);
    const posOk = setParam(l.positionX, px) && setParam(l.positionY, py) && setParam(l.positionZ, pz);
    if (!posOk) l.setPosition?.(px, py, pz);
    const oriOk = setParam(l.forwardX, fx) && setParam(l.forwardY, fy) && setParam(l.forwardZ, fz) && setParam(l.upX, ux) && setParam(l.upY, uy) && setParam(l.upZ, uz);
    if (!oriOk) l.setOrientation?.(fx, fy, fz, ux, uy, uz);
  }

  function startedHandleVoices(): number {
    let n = 0;
    for (const v of handleVoices.values()) if (v.source !== null) n += 1;
    return n;
  }

  /** Start a pending voice when it can (unlocked, its file ready, a free voice). */
  function tryStart(v: HandleVoice, atOnce = false): 'started' | 'wait' | 'drop' {
    if (disposed || context === null || !unlocked || context.state === 'closed') return 'wait';
    const p = playable(v.assetId, `voice:${v.handle}`);
    if (p === 'failed') {
      diag('cue_skipped', v.assetId, `sound ${v.handle} (${v.assetId}) skipped: its file could not be read or decoded`, 'decode_failed');
      return 'drop';
    }
    if (p === 'wait') return 'wait';
    if (voices.size + startedHandleVoices() >= maxVoices) {
      diag('voice_cap', v.assetId, `sound ${v.handle} (${v.assetId}) dropped: ${maxVoices} voices busy`, 'voice_cap');
      return 'drop';
    }
    const ctx = context;
    const source = sourceOf(ctx, p);
    source.loop = v.loop;
    source.rate = v.pitch;
    const gain = ctx.createGain();
    source.node.connect(gain);
    let out: AudioNodeLike = gain;
    if (v.spatial !== null && v.world !== null) {
      v.panner = makePanner(ctx, v.spatial, v.world);
      if (v.panner !== null) {
        gain.connect(v.panner);
        out = v.panner;
      }
    }
    out.connect(ensureBuses(ctx)[v.bus]);
    // Started by its own play command: on time; else as late as its file made it.
    v.lateMs = atOnce ? 0 : Math.max(0, Math.round(now() - v.askedAt));
    if (v.fadeIn > 0 && v.lateMs === 0) {
      gain.gain.value = 0;
      ramp(gain, v.volume, v.fadeIn, ctx);
    } else gain.gain.value = v.volume;
    source.onended = () => {
      if (handleVoices.get(v.handle) === v) releaseHandle(v, false);
    };
    source.start();
    v.source = source;
    v.gain = gain;
    if (v.bus === 'sfx' || v.bus === 'ui') played[v.bus] += 1;
    startedBy[v.bus] += 1;
    if (v.lateMs > 0) noteLate({ handle: v.handle, assetId: v.assetId, outcome: 'started', lateMs: v.lateMs, maxLateMs: v.maxLateMs });
    return 'started';
  }

  function releaseHandle(v: HandleVoice, stop: boolean): void {
    forgetHandle(v);
    if (v.source !== null) {
      v.source.onended = null;
      if (stop) {
        try {
          v.source.stop();
        } catch {
          // already ended
        }
      }
    }
    v.gain?.disconnect?.();
    v.panner?.disconnect?.();
  }

  /** A handle's voice is gone (ended, stopped or dropped): its file is no longer held for it. */
  function forgetHandle(v: HandleVoice): void {
    if (handleVoices.get(v.handle) === v) handleVoices.delete(v.handle);
    letGo(`voice:${v.handle}`);
  }

  /** Start the voices whose file became ready; drop a one-shot later than its bound (a loop waits: it plays on). */
  function pumpPending(): void {
    for (const v of [...handleVoices.values()]) {
      if (v.source !== null || v.stopping) continue;
      const r = tryStart(v);
      if (r === 'drop') forgetHandle(v);
      else if (r === 'wait' && !v.loop && now() - v.askedAt > v.maxLateMs) dropLate(v);
    }
  }

  /** A one-shot not ready within its bound: dropped, and the observation says so. */
  function dropLate(v: HandleVoice): void {
    const waited = Math.round(now() - v.askedAt);
    const waitedFor = context === null || !unlocked ? 'unlock' : 'file';
    diag('late_dropped', v.assetId, `sound ${v.handle} (${v.assetId}) dropped: not ready within its ${v.maxLateMs} ms (${waitedFor === 'unlock' ? 'sound is off until the player’s first key or click' : 'its file was still loading'})`, waitedFor === 'unlock' ? 'locked' : 'not_ready');
    noteLate({ handle: v.handle, assetId: v.assetId, outcome: 'dropped', lateMs: waited, maxLateMs: v.maxLateMs, waitedFor });
    forgetHandle(v);
  }

  function setDuck(level: number, seconds: number, bus?: 'sfx'): void {
    if (bus === 'sfx') {
      sfxDuckLevel = clamp01(level);
      if (buses !== null && context !== null) ramp(buses.sfx, busGain('sfx'), seconds, context);
      return;
    }
    duckLevel = clamp01(level);
    if (duckNode !== null && context !== null) ramp(duckNode, duckLevel, seconds, context);
  }

  function setMix(bus: 'sfx' | 'music' | 'voice' | 'ui', v: number, seconds: number): void {
    mix[bus] = clamp01(v);
    if (buses !== null && context !== null) ramp(buses[bus], busGain(bus), seconds, context);
  }

  function refreshWantedMusic(fade: number): void {
    const next = scriptMusic !== undefined ? scriptMusic : hostMusic;
    if (next !== wantedMusic) letGo('wanted');
    wantedMusic = next;
    wantedFade = Math.max(0, Math.min(10, fade));
    syncMusic();
  }

  function executeCommand(c: AudioCommandLike): void {
    audioUsed = true;
    switch (c.op) {
      case 'play': {
        if (handleVoices.has(c.handle)) return;
        if (muted) {
          // Nothing plays while muted.
          diag('cue_skipped', c.assetId, `sound ${c.handle} (${c.assetId}) skipped: muted`, 'muted');
          return;
        }
        const positional = c.spatial !== undefined;
        const offset = positional ? ([...(c.position ?? [0, 0, 0])] as [number, number, number]) : null;
        const v: HandleVoice = {
          handle: c.handle,
          assetId: c.assetId,
          bus: c.bus,
          stinger: c.stinger === true,
          loop: c.loop,
          pitch: c.pitch,
          volume: clamp01(c.volume),
          fadeIn: Math.max(0, c.fadeIn),
          source: null,
          gain: null,
          panner: null,
          entityId: positional && c.entityId !== undefined ? c.entityId : null,
          offset,
          spatial: c.spatial ?? null,
          // An entity-bound voice is placed by the next spatialFrame; until then at its offset.
          world: offset !== null ? [offset[0], offset[1], offset[2]] : null,
          stopping: false,
          askedAt: now(),
          maxLateMs: typeof c.maxLateMs === 'number' && Number.isFinite(c.maxLateMs) ? Math.max(0, c.maxLateMs) : AUDIO_MAX_LATE_MS_DEFAULT,
          lateMs: 0,
        };
        handleVoices.set(v.handle, v);
        const r = tryStart(v, true);
        if (r === 'drop') forgetHandle(v);
        else if (r === 'wait' && !v.loop && v.maxLateMs === 0) dropLate(v);
        return;
      }
      case 'stop': {
        const v = handleVoices.get(c.handle);
        if (v === undefined) return;
        if (v.source === null || v.gain === null || context === null || c.fade <= 0 || context.currentTime === undefined) {
          releaseHandle(v, true);
          return;
        }
        v.stopping = true;
        ramp(v.gain, 0, c.fade, context);
        try {
          v.source.stop(context.currentTime + c.fade);
        } catch {
          releaseHandle(v, true);
        }
        return;
      }
      case 'fade': {
        const v = handleVoices.get(c.handle);
        if (v === undefined) return;
        v.volume = clamp01(c.to);
        if (v.gain !== null && context !== null) ramp(v.gain, v.volume, c.seconds, context);
        return;
      }
      case 'set': {
        const v = handleVoices.get(c.handle);
        if (v === undefined) return;
        if (c.volume !== undefined) {
          v.volume = clamp01(c.volume);
          if (v.gain !== null && context !== null) ramp(v.gain, v.volume, 0, context);
        }
        if (c.pitch !== undefined) {
          v.pitch = c.pitch;
          if (v.source !== null) v.source.rate = c.pitch;
        }
        if (c.loop !== undefined) {
          v.loop = c.loop;
          if (v.source !== null) v.source.loop = c.loop;
        }
        return;
      }
      case 'music':
        scriptMusic = c.release === true ? undefined : c.assetId;
        refreshWantedMusic(c.fade);
        return;
      case 'duck':
        setDuck(c.level, c.seconds, c.bus);
        return;
      case 'bus':
        setMix(c.bus, c.volume, c.seconds);
        return;
      case 'reset':
        for (const v of [...handleVoices.values()]) releaseHandle(v, true);
        setDuck(1, 0);
        setDuck(1, 0, 'sfx');
        for (const b of ['sfx', 'music', 'voice', 'ui'] as const) setMix(b, 1, 0);
        if (scriptMusic !== undefined) {
          scriptMusic = undefined;
          refreshWantedMusic(wantedFade);
        }
        return;
    }
  }

  const r4 = (x: number): number => Math.round(x * 10000) / 10000;

  function pannerPosition(p: PannerNodeLike | null): [number, number, number] | null {
    if (p === null || p.positionX === undefined || p.positionY === undefined || p.positionZ === undefined) return null;
    return [p.positionX.value, p.positionY.value, p.positionZ.value];
  }

  /** The pan and distance gain the panner gives a source at `at` for the listener (computed from the graph's parameters). */
  function spatialInfo(spatial: AudioSpatialLike, panner: PannerNodeLike | null, at: readonly [number, number, number]): { pan: number; distanceGain: number; distance: number; position: readonly [number, number, number] } {
    const s: AudioSpatialLike = panner !== null ? { distanceModel: panner.distanceModel as AudioSpatialLike['distanceModel'], refDistance: panner.refDistance, maxDistance: panner.maxDistance, rolloff: panner.rolloffFactor } : spatial;
    const rel = listenerRelative(listenerPose?.position ?? [0, 0, 0], listenerPose?.rotation ?? [0, 0, 0, 1], at);
    return { pan: r4(rel.pan), distanceGain: r4(distanceGain(s, rel.distance)), distance: r4(rel.distance), position: [r4(at[0]), r4(at[1]), r4(at[2])] };
  }

  function voiceInfo(v: HandleVoice): AudioVoiceInfo {
    const base = {
      handle: v.handle,
      assetId: v.assetId,
      bus: v.bus,
      state: v.source === null ? ('pending' as const) : v.stopping ? ('stopping' as const) : ('playing' as const),
      loop: v.loop,
      gain: r4(v.gain !== null ? v.gain.gain.value : 0),
      rate: r4(v.source !== null ? v.source.rate : v.pitch),
      ...(v.source !== null && v.lateMs > 0 ? { lateMs: v.lateMs } : {}),
    };
    const at = pannerPosition(v.panner) ?? v.world;
    if (v.spatial === null || at === null) return base;
    return { ...base, ...spatialInfo(v.spatial, v.panner, at) };
  }

  function stopLoop(key: string): void {
    letGo(`loop:${key}`);
    const v = loopVoices.get(key);
    if (v === undefined) return;
    loopVoices.delete(key);
    try {
      v.source.stop();
    } catch {
      // already stopped
    }
    v.gain.disconnect?.();
    const sp = loopSpatial.get(key);
    sp?.panner?.disconnect?.();
    if (sp !== undefined) sp.panner = null;
  }

  function stopTrack(fadeSeconds: number): void {
    const t = track;
    track = null;
    if (t === null) return;
    const holder = `track:${trackSerial}`;
    if (context === null) {
      letGo(holder);
      return;
    }
    ramp(t.gain, 0, fadeSeconds, context);
    const stop = (): void => {
      try {
        t.source.stop();
      } catch {
        // already stopped
      }
      t.gain.disconnect?.();
      // The old track holds its file until it is silent.
      letGo(holder);
    };
    if (fadeSeconds > 0 && context.currentTime !== undefined) setTimeout(stop, fadeSeconds * 1000 + 50);
    else stop();
  }

  /** Start the wanted track once the context is unlocked and its file ready (a track waits as long as it takes). */
  function syncMusic(): void {
    if (disposed || context === null || !unlocked) return;
    const ctx = context;
    if (track !== null && track.assetId === wantedMusic) return;
    if (wantedMusic === null) {
      stopTrack(wantedFade);
      return;
    }
    // Held by the wanted track while it loads; the playing track takes it over.
    const p = playable(wantedMusic, 'wanted');
    if (p === 'failed') {
      stopTrack(wantedFade);
      return;
    }
    if (p === 'wait') return; // the load's end (or the next frame) syncs again
    stopTrack(wantedFade);
    trackSerial += 1;
    // The track holds its file until it stops; a stream's element moves over with it.
    if (p.kind === 'buffer') {
      loader.playable(wantedMusic, `track:${trackSerial}`);
      letGo('wanted');
    } else loader.adopt('wanted', `track:${trackSerial}`);
    const bus = ensureBuses(ctx);
    const source = sourceOf(ctx, p);
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.node.connect(gain);
    gain.connect(duckNode ?? bus.music);
    ramp(gain, 1, wantedFade, ctx);
    source.start();
    startedBy.music += 1;
    track = { assetId: wantedMusic, source, gain };
  }

  /** A diagnostic; `why` counts a sound that did not play (the audio report). */
  function diag(code: GameAudioDiagnosticCode, assetId: string | null, message: string, why?: AudioSkipReason): void {
    if (why !== undefined) skippedBy[why] = (skippedBy[why] ?? 0) + 1;
    if (why === 'voice_cap' && skippedBy.voice_cap === 1) {
      config.onProblem?.(
        'voice_cap',
        `${clipMessage(message)}. More sounds play at once than the project's Sound voices setting (audio_voices, ${maxVoices}) allows, so later sounds are dropped: stop sounds that are no longer needed (loops a scene started stop with their object), or raise the setting. Further drops in this Play are only counted (Play diagnostics: audio.skipped.voice_cap).`,
      );
    }
    diagnostics.push({ code, assetId, message: clipMessage(message) });
    if (diagnostics.length > AUDIO_MAX_DIAGNOSTICS) diagnostics.shift();
  }

  function error(code: GameAudioError['code'], message: string): { ok: false; error: GameAudioError } {
    return { ok: false, error: { code, message: clipMessage(message) } };
  }

  function releaseVoice(voice: Voice): void {
    if (voice.released) return;
    voice.released = true;
    voices.delete(voice);
    if (voice.holder !== undefined) letGo(voice.holder);
    voice.source.onended = null;
    if (!voice.ended) {
      try {
        voice.source.stop();
      } catch {
        // A source that already stopped/failed: the slot is released either
        // way (rule 3 — every voice is released exactly once).
      }
    }
  }

  function stopAllVoices(): void {
    for (const voice of [...voices]) releaseVoice(voice);
  }

  /** A one-shot through the cue path or playSound: a buffer or stream on `bus`, held for `holder` until it ends. */
  function startOneShot(ctx: AudioContextLike, p: Exclude<Playable, 'wait' | 'failed'>, assetId: string, volume: number, bus: 'sfx' | 'ui', holder: string): void {
    const source = sourceOf(ctx, p);
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1, volume));
    source.node.connect(gain);
    gain.connect(ensureBuses(ctx)[bus]);
    const voice: Voice = { source, assetId, bus, ended: false, released: false, holder };
    startedBy[bus] += 1;
    source.onended = () => {
      voice.ended = true;
      releaseVoice(voice);
    };
    // A suspended (hidden) context keeps the graph paused: no sound
    // while hidden, and resume continues in place — no fast-forward,
    // no replay (rule 6).
    source.start();
    voices.add(voice);
  }

  function unlockReport(): AudioReport['unlock'] {
    const contextState = context === null ? 'none' : context.state;
    const base = { context: contextState, muted, hidden } as const;
    if (disposed) return { state: 'disposed', ...base };
    if (!factory || noContext) return { state: 'unsupported', reason: 'no_audio_context', ...base };
    if (context !== null && context.state === 'closed') return { state: 'blocked', reason: 'no_device', ...base };
    if (unlocked) return { state: 'unlocked', ...base };
    if (blockedReason !== null) return { state: 'blocked', reason: blockedReason, ...base };
    return { state: 'locked', reason: 'waiting_for_gesture', ...base };
  }

  function audioReport(): AudioReport {
    type Row = AudioReport['playing']['list'][number];
    const list: Row[] = [];
    const byBus = { sfx: 0, ui: 0, voice: 0, music: 0 };
    let pending = 0;
    const add = (row: Row): void => {
      if (list.length < AUDIO_REPORT_LISTED) list.push(row);
    };
    if (track !== null) {
      byBus.music += 1;
      add({ assetId: track.assetId, bus: 'music', kind: 'music', state: 'playing' });
    }
    for (const v of voices) {
      byBus[v.bus] += 1;
      add({ assetId: v.assetId, bus: v.bus, kind: 'sound', state: 'playing' });
    }
    for (const v of handleVoices.values()) {
      if (v.source === null) pending += 1;
      else byBus[v.bus] += 1;
      add({ assetId: v.assetId, bus: v.bus, kind: v.loop ? 'loop' : 'sound', state: v.source === null ? 'pending' : v.stopping ? 'stopping' : 'playing' });
    }
    for (const v of loopVoices.values()) add({ assetId: v.assetId, bus: 'sfx', kind: 'loop', state: 'playing' });
    const musicPlaying = track !== null && track.assetId === wantedMusic;
    const waitingFor = wantedMusic === null || musicPlaying ? undefined : context === null || !unlocked ? 'unlock' : muted ? 'muted' : 'file';
    return {
      unlock: unlockReport(),
      playing: {
        music: { assetId: wantedMusic, playing: musicPlaying, ...(waitingFor !== undefined ? { waitingFor } : {}) },
        voices: voices.size + startedHandleVoices(),
        byBus,
        loops: loopVoices.size,
        pending,
        list,
      },
      started: { ...startedBy },
      skipped: { ...skippedBy },
      late: { started: late.started, dropped: late.dropped, recent: late.recent.slice(-AUDIO_REPORT_NOTES) },
      notes: diagnostics.slice(-AUDIO_REPORT_NOTES).map((d) => `${d.code}: ${d.message}`),
    };
  }

  function currentStatus(): GameAudioStatus {
    if (disposed) return { state: 'disposed' };
    if (context) {
      if (context.state === 'closed') {
        // The environment took the device away after creation.
        return { state: 'blocked', reason: 'no_device' };
      }
      if (unlocked && (context.state === 'running' || hidden)) {
        // Ready. A hidden (suspended) context is a normal paused state, not
        // a policy denial — the owner is unlocked and resumes in place when
        // visible again (rule 6: no fast-forward, no replay).
        return { state: 'ready', muted, unlocked: true };
      }
      // A context exists but is not running-and-unlocked: an autoplay
      // denial (blockedReason set by a rejected resume) or the honest
      // pre-gesture state. Rule 6: a rejected resume degrades to blocked,
      // not an error.
      return { state: 'blocked', reason: blockedReason ?? 'autoplay_denied' };
    }
    if (!factory) return { state: 'unsupported', reason: 'no_audio_context' };
    // Honest pre-gesture state: an autoplay policy would deny resume()
    // before a real local gesture (autoplay denial → blocked).
    return { state: 'blocked', reason: 'autoplay_denied' };
  }

  const register = (assetId: string, bytes: Uint8Array, loadType: AudioLoadType, what: string): { ok: true } | { ok: false; error: GameAudioError } => {
    if (disposed) return error('audio_disposed', `${what} after dispose`);
    if (!assetId || typeof assetId !== 'string') return error('audio_invalid_bytes', 'assetId must be a non-empty string');
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) return error('audio_invalid_bytes', 'the bytes must be a non-empty Uint8Array (bytes in only — rule 1)');
    loader.register(assetId, loadType, bytes, REGISTERED);
    return { ok: true };
  };

  return {
    registerCue(assetId, bytes) {
      // Decoded as soon as there is a context (a cue must not wait for the first submit after unlock).
      return register(assetId, bytes, 'decode-on-load', 'registerCue');
    },
    submit(events) {
      if (disposed) return error('audio_disposed', 'submit after dispose');
      if (events.length === 0) return { ok: true };
      // A committed view is a single run: the submit adopts the runId of its
      // first event. Any later event with a different runId is a late cue
      // from an old run — never replayed into the new run (rule 5).
      const runId = events[0]!.runId;
      if (activeRunId !== null && activeRunId !== runId) {
        // stop()/replay() — a run change: every voice stops (rule 5) and the
        // dedupe set clears (rule 4). A decoded file stays: it is the file's, not the run's.
        stopAllVoices();
        playedIds.clear();
        diag('stale_work_discarded', null, `run changed (${activeRunId} -> ${runId}); voices stopped, dedupe cleared`);
      }
      activeRunId = runId;

      for (const event of events) {
        if (event.runId !== runId) {
          diag('stale_work_discarded', event.assetId, `event ${event.id} is from a different run; skipped, never played into the new run`, 'stale_run');
          continue;
        }
        if (playedIds.has(event.id)) continue; // rule 4: at most once — no-op
        playedIds.add(event.id); // a dropped cue is not replayed (no queue)
        if (muted) {
          diag('cue_skipped', event.assetId, `cue ${event.id} (${event.assetId}) skipped: muted (nothing is decoded or played)`, 'muted');
          continue;
        }
        if (!context || !unlocked) {
          diag('cue_skipped', event.assetId, `cue ${event.id} (${event.assetId}) skipped: sound off (${currentStatus().state}), the game continues`, 'locked');
          continue;
        }
        const ctx = context;
        if (ctx.state === 'closed') {
          diag('cue_skipped', event.assetId, `cue ${event.id} (${event.assetId}) skipped: context closed`, 'context_closed');
          continue;
        }
        if (loader.loadTypeOf(event.assetId) === undefined) {
          diag('cue_skipped', event.assetId, `cue ${event.id} (${event.assetId}) skipped: asset not registered (the host registers every referenced cue's bytes at load)`, 'not_registered');
          continue;
        }
        soundSerial += 1;
        const holder = `cue:${soundSerial}`;
        const p = loader.playable(event.assetId, holder);
        if (p === 'wait' || p === 'failed') {
          letGo(holder);
          diag('cue_skipped', event.assetId, `cue ${event.id} (${event.assetId}) skipped: asset ${p === 'failed' ? 'decode failed' : 'still decoding'}`, p === 'failed' ? 'decode_failed' : 'not_ready');
          continue;
        }
        if (voices.size >= maxVoices) {
          letGo(holder);
          diag('voice_cap', event.assetId, `cue ${event.id} (${event.assetId}) dropped: ${maxVoices} voices busy (voice_cap — never queued)`, 'voice_cap');
          continue;
        }
        startOneShot(ctx, p, event.assetId, 1, 'sfx', holder);
      }
      return { ok: true };
    },

    async unlock() {
      if (disposed) return currentStatus();
      const alreadyRunning = unlocked && context !== null && context.state === 'running';
      if (alreadyRunning) return currentStatus();
      if (!factory) return currentStatus(); // unsupported, forever (no Web Audio)
      if (!contextCreated) {
        // Rule 7: the only creation point — an ask from the host (at start, or on an activating event).
        const created = factory();
        if (!created) {
          // Absent AudioContext / no device → soft sound-off; the factory is not consumed: a later ask retries.
          noContext = true;
          return { state: 'unsupported', reason: 'no_audio_context' };
        }
        contextCreated = true;
        noContext = false;
        context = created;
        if (context.state === 'closed') {
          // Created but immediately closed: the environment has no usable
          // output device → soft blocked (no_device), never an error.
          blockedReason = 'no_device';
          return { state: 'blocked', reason: 'no_device' };
        }
      }
      const ctx = context;
      if (!ctx) return currentStatus(); // unreachable: created above unless already created
      const wasUnlocked = unlocked;
      try {
        // A disallowed resume may stay pending until an allowed ask settles them all: the first through unlocks.
        await ctx.resume();
      } catch {
        // Autoplay policy denial / no device: soft blocked, not an error (rule 7). A later ask may retry.
        if (!unlocked) blockedReason = 'autoplay_denied';
        return currentStatus();
      }
      if (disposed || (!wasUnlocked && unlocked)) return currentStatus();
      unlocked = true;
      blockedReason = null;
      ensureBuses(ctx);
      // Decode what was held to be decoded on load before the gesture (the first cue must not wait).
      if (!muted) loader.contextReady(ctx as unknown as LoaderContextLike);
      syncMusic();
      pumpPending();
      if (hidden && ctx.state === 'running') {
        try {
          await ctx.suspend();
        } catch {
          diag('suspend_failed', null, 'suspend after unlock (hidden) rejected');
        }
      }
      return currentStatus();
    },

    setMuted(next) {
      if (disposed) return currentStatus();
      if (muted === next) return currentStatus();
      muted = next;
      if (buses !== null) buses.master.gain.value = muted ? 0 : volumes.master;
      if (muted) {
        // Nothing is decoded or played while muted — current voices stop now.
        loader.pause();
        stopAllVoices();
        diag('cue_skipped', null, 'muted: current voices stopped, nothing decoded or played');
      } else if (context && unlocked) {
        // Unmute: decode what was deferred while muted.
        loader.contextReady(context as unknown as LoaderContextLike);
      }
      return currentStatus();
    },

    setHidden(next) {
      if (disposed) return currentStatus();
      hidden = next;
      const ctx = context;
      if (ctx && unlocked) {
        for (const src of [...[...voices].map((x) => x.source), ...[...handleVoices.values()].map((x) => x.source), ...[...loopVoices.values()].map((x) => x.source), track?.source ?? null]) src?.hold?.(next);
        if (next) {
          ctx.suspend().catch(() => diag('suspend_failed', null, 'suspend (hidden) rejected; no sound while hidden is best-effort'));
        } else {
          // Rule 6: resume ONLY when already unlocked — and a rejected
          // resume degrades to blocked, not an error.
          ctx
            .resume()
            .then(() => {
              if (!disposed && unlocked) blockedReason = null;
            })
            .catch(() => {
              if (!disposed && unlocked) {
                blockedReason = 'autoplay_denied';
                diag('suspend_failed', null, 'resume (visible) rejected; status degraded to blocked, not an error');
              }
            });
        }
      }
      return currentStatus();
    },

    status() {
      return currentStatus();
    },

    dispose() {
      if (disposed) return { ok: true, alreadyDisposed: true };
      disposed = true;
      stopAllVoices();
      stopTrack(0);
      for (const v of [...handleVoices.values()]) releaseHandle(v, true);
      for (const key of [...loopVoices.keys()]) stopLoop(key);
      // Every file this owner held goes (a manager of its own with it).
      loader.dispose();
      if (config.resources === undefined) resources.dispose();
      if (context) {
        // Rule 8: close exactly the contexts THIS owner created, once.
        context.close().catch(() => {
          // Already-closed / device-gone contexts: public state is
          // disposed either way (closing is synchronous w.r.t. it).
        });
        context = null;
      }
      return { ok: true };
    },

    diagnostics() {
      return diagnostics.slice();
    },

    liveVoices() {
      return voices.size + startedHandleVoices();
    },

    registerMusic(assetId, bytes) {
      const r = register(assetId, bytes, 'decode-while-playing', 'registerMusic');
      if (r.ok && wantedMusic === assetId) syncMusic();
      return r;
    },

    playMusic(assetId, fadeSeconds = 1) {
      if (disposed) return;
      // The host's track; a script holding the music keeps it until it releases.
      hostMusic = assetId;
      if (scriptMusic !== undefined) return;
      refreshWantedMusic(fadeSeconds);
    },

    setVolume(bus, value) {
      if (disposed) return;
      const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1));
      volumes[bus] = v;
      if (buses === null) return;
      if (bus === 'master') buses.master.gain.value = muted ? 0 : v;
      else buses[bus].gain.value = busGain(bus);
    },

    volumes() {
      return { ...volumes };
    },

    playSound(assetId, volume, bus = 'sfx') {
      if (disposed) return false;
      const off: AudioSkipReason | null = muted ? 'muted' : context === null || !unlocked ? 'locked' : context.state === 'closed' ? 'context_closed' : null;
      if (off !== null) {
        diag('cue_skipped', assetId, `sound ${assetId} skipped: ${off === 'locked' ? 'sound is off until the player’s first key or click' : off.replace('_', ' ')}`, off);
        return false;
      }
      if (voices.size >= maxVoices) {
        diag('voice_cap', assetId, `sound ${assetId} dropped: ${maxVoices} voices busy`, 'voice_cap');
        return false;
      }
      // A sound not ready is not played now; its load goes on for the next ask.
      const p = playable(assetId, `decode:${assetId}`);
      if (p === 'wait' || p === 'failed') {
        diag('cue_skipped', assetId, `sound ${assetId} skipped: ${p === 'failed' ? 'its file could not be read or decoded' : 'its file was still loading'}`, p === 'failed' ? 'decode_failed' : 'not_ready');
        return false;
      }
      soundSerial += 1;
      const holder = `sound:${soundSerial}`;
      if (p.kind === 'buffer') {
        loader.playable(assetId, holder);
        letGo(`decode:${assetId}`);
      } else loader.adopt(`decode:${assetId}`, holder);
      startOneShot(context!, p, assetId, volume, bus === 'ui' ? 'ui' : 'sfx', holder);
      played[bus === 'ui' ? 'ui' : 'sfx'] += 1;
      return true;
    },

    setLoop(key, assetId, gain) {
      if (disposed) return;
      const g = Math.max(0, Math.min(1, Number.isFinite(gain) ? gain : 0));
      if (assetId === null) {
        stopLoop(key);
        loopGains.delete(key);
        loopSpatial.delete(key);
        return;
      }
      loopGains.set(key, g);
      const live = loopVoices.get(key);
      if (live !== undefined && live.assetId === assetId) {
        live.gain.gain.value = g;
        return;
      }
      if (live !== undefined) stopLoop(key);
      if (context === null || !unlocked || loopVoices.size >= 16) return;
      // A loop waits as long as its file takes (the next frame's call starts it).
      const p = playable(assetId, `loop:${key}`);
      if (p === 'wait' || p === 'failed') return;
      const ctx = context;
      const source = sourceOf(ctx, p);
      source.loop = true;
      const gainNode = ctx.createGain();
      gainNode.gain.value = g;
      source.node.connect(gainNode);
      // A positional loop (the panner model) goes through its panner.
      const sp = loopSpatial.get(key);
      if (sp !== undefined) {
        sp.panner = makePanner(ctx, sp.spatial, sp.position);
        if (sp.panner !== null) {
          gainNode.connect(sp.panner);
          sp.panner.connect(ensureBuses(ctx).sfx);
        } else gainNode.connect(ensureBuses(ctx).sfx);
      } else gainNode.connect(ensureBuses(ctx).sfx);
      source.start();
      startedBy.sfx += 1;
      loopVoices.set(key, { assetId, source, gain: gainNode });
    },

    setSpatialLoop(key, assetId, gain, position, spatial) {
      if (disposed) return;
      if (assetId === null) {
        this.setLoop!(key, null, 0);
        return;
      }
      const at: [number, number, number] = [position[0] ?? 0, position[1] ?? 0, position[2] ?? 0];
      const sp = loopSpatial.get(key);
      if (sp === undefined) loopSpatial.set(key, { panner: null, position: at, spatial });
      else {
        sp.position = at;
        sp.spatial = spatial;
        if (sp.panner !== null) {
          placePanner(sp.panner, at);
          sp.panner.distanceModel = spatial.distanceModel;
          sp.panner.refDistance = spatial.refDistance;
          sp.panner.maxDistance = spatial.maxDistance;
          sp.panner.rolloffFactor = spatial.rolloff;
        }
      }
      this.setLoop!(key, assetId, gain);
    },

    command(c) {
      if (disposed) return;
      executeCommand(c);
    },

    setMuffle(m) {
      muffle = m;
      mixer?.setMuffle(m);
    },
    spatialFrame(listener, positionOf) {
      if (disposed) return;
      if (listener !== null) {
        listenerPose = {
          position: [listener.position[0] ?? 0, listener.position[1] ?? 0, listener.position[2] ?? 0],
          rotation: [listener.rotation[0] ?? 0, listener.rotation[1] ?? 0, listener.rotation[2] ?? 0, listener.rotation[3] ?? 1],
        };
        if (context !== null) applyListener(context);
      }
      for (const v of handleVoices.values()) {
        if (v.entityId === null || v.offset === null) continue;
        const p = positionOf(v.entityId);
        if (p === null) continue;
        v.world = [p[0]! + v.offset[0], p[1]! + v.offset[1], p[2]! + v.offset[2]];
        if (v.panner !== null) placePanner(v.panner, v.world);
      }
      pumpPending();
      // A script's track that waited for its file.
      if (wantedMusic !== null && (track === null || track.assetId !== wantedMusic)) syncMusic();
    },

    observeAudio() {
      if (!audioUsed && loopSpatial.size === 0) return null;
      const out: AudioVoiceInfo[] = [...handleVoices.values()].map(voiceInfo);
      for (const [key, sp] of loopSpatial) {
        const live = loopVoices.get(key);
        if (live === undefined) continue;
        out.push({
          handle: 0,
          key,
          assetId: live.assetId,
          bus: 'sfx',
          state: 'playing',
          loop: true,
          gain: r4(live.gain.gain.value),
          rate: r4(live.source.rate),
          ...spatialInfo(sp.spatial, sp.panner, pannerPosition(sp.panner) ?? sp.position),
        });
      }
      const b = buses;
      return {
        voices: out.slice(0, AUDIO_OBSERVED_VOICES),
        voiceCount: out.length,
        music: { owner: scriptMusic !== undefined ? 'script' : 'host', assetId: wantedMusic, playing: track !== null && track.assetId === wantedMusic, duck: r4(duckNode !== null ? duckNode.gain.value : duckLevel) },
        sfxDuck: r4(sfxDuckLevel),
        buses: {
          sfx: r4(b !== null ? b.sfx.gain.value : busGain('sfx')),
          music: r4(b !== null ? b.music.gain.value : busGain('music')),
          voice: r4(b !== null ? b.voice.gain.value : busGain('voice')),
          ui: r4(b !== null ? b.ui.gain.value : busGain('ui')),
        },
        listener: listenerPose === null ? null : { position: [r4(listenerPose.position[0]), r4(listenerPose.position[1]), r4(listenerPose.position[2])], rotation: [r4(listenerPose.rotation[0]), r4(listenerPose.rotation[1]), r4(listenerPose.rotation[2]), r4(listenerPose.rotation[3])] },
        panningModel: AUDIO_PANNING_MODEL,
        // The newest bounded diagnostics (a sound that stays pending says why).
        diagnostics: diagnostics.slice(-3).map((d) => `${d.code}: ${d.message}`),
        late: { started: late.started, dropped: late.dropped, recent: [...late.recent] },
      };
    },

    report() {
      return audioReport();
    },

    soundsPlayed() {
      return { ...played };
    },

    loops() {
      return Object.fromEntries([...loopVoices.entries()].map(([k, v]) => [k, v.gain.gain.value]));
    },

    musicStatus() {
      return { assetId: wantedMusic, playing: track !== null && track.assetId === wantedMusic, gain: buses !== null ? buses.music.gain.value : volumes.music };
    },

    holdAudio(assetId, holder, decode) {
      if (!disposed) loader.hold(assetId, holder, decode === true && !muted);
    },

    releaseAudio(holder) {
      letGo(holder);
    },

    setAudioScope(holders) {
      loader.setScope(holders);
    },
  };
}
