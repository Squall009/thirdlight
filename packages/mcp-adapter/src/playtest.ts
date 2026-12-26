/**
 * The headless play-test runner — a client of the same `/api/v1`
 * play surface as the editor and MCP (play start, the input exercise relay,
 * the observation, diagnostics), shared by `tl_playtest` and the
 * `tools/playtest.mjs` CLI. It ships no game knowledge: what a run does comes
 * from an input script (relay frames, input frame version 2) or from a driver
 * the project supplies, and what it reports from an observation spec.
 *
 * A run is the game from its start: the first exercise restarts it (the
 * replay: start scenes, every object as authored, the start's variables set
 * again), so every run of a play-test begins alike whatever ran before.
 * Every exercise asks for `hold`: the game holds right after its last step
 * and the next exercise begins at exactly the following step, so a long
 * script split into several exercises, an observation in the middle of a
 * run and a driver that decides step by step are all step-exact, whatever
 * the wall-clock time between calls. The game runs at its real step rate
 * while an exercise runs (a minute of play takes a minute).
 *
 * Each run reports the run digest (`tl_game_observe` `run`) at the end and
 * at each requested step; runs with the same input must agree (the same
 * digest at the same run step), in the simulation worker and on a single
 * thread alike — the result says whether they did.
 *
 * Pure: no Node builtins (the MCP adapter's boundary). The caller supplies
 * the backend client and, for a driver, the loaded function.
 */
import { INPUT_RELAY_MAX_BODY_BYTES, INPUT_RELAY_MAX_FRAMES, INPUT_RELAY_MAX_STEPS, parseRelayOthers, parseRelayPart, parseRelayText, parseRelayUiEdges, uiValuesProblem } from '@thirdlight/protocol';
import { startingRoster, UI_INPUT_MAX_CHARS } from '@thirdlight/project-model/limits';

import type { BackendClient, BackendResponse } from './backend-client';
import { isPlainObject } from '@thirdlight/shared';

// The CLI (tools/playtest.mjs) loads this module's build (dist/mcp-adapter/playtest.mjs) and needs a client too.
export { BackendClient } from './backend-client';

/** One frame of an input script: a relay frame whose `stepOffset` counts from the run's first step (0). */
export interface PlaytestFrame {
  readonly stepOffset: number;
  readonly steps?: number;
  readonly actions?: Readonly<Record<string, unknown>>;
  readonly pointer?: Readonly<Record<string, unknown>>;
  readonly gamepad?: Readonly<Record<string, unknown>>;
  readonly ui?: readonly string[];
  /** What the other players do while the frame holds, by number (`{ actions?, gamepad?, pointer? }` each; one it does not list is at rest). */
  readonly players?: Readonly<Record<string, unknown>>;
  /** Who joins, leaves or drives something (`{ op: 'join', slot, name? }`, `{ op: 'leave', slot }`, `{ op: 'drive', slot, entityId }`), from the step after the frame's first on. */
  readonly roster?: readonly unknown[];
  /** Text typed into the focused UI text input on the frame's first step (the run reports `typed`, never the text). */
  readonly text?: string;
  /**
   * A wait (it covers no step of the script): the run steps on, neutral, until a network message the game's decoder
   * names `name` arrives (from `endpoint`, any when absent), at most `maxSteps` (default 1,200); the frames after it
   * count from where the wait ended.
   */
  readonly waitNet?: PlaytestNetWait;
}

/** An input script's wait for a network message by the name the game's decoder (`ctx.net.decoder`) gives it. */
export interface PlaytestNetWait {
  readonly name: string;
  readonly endpoint?: string;
  readonly maxSteps?: number;
}

/** What each run reports. */
export interface PlaytestObserveSpec {
  /** Dot paths into the `tl_game_observe` document (default: state, player, counters, scenes, ui.values). */
  readonly fields?: readonly string[];
  /** Input scripts: also observe right after these run steps (1 = after the run's first step); at most 64. */
  readonly atSteps?: readonly number[];
  /** Also read this object's running script values (the observation's `behaviors`). */
  readonly entityId?: string;
  /** Every observation holds these top-level keys of the UI view model in `ui.values` whatever the whole model's size (as `tl_game_observe`'s `uiValues`). */
  readonly uiValues?: readonly string[];
}

/** What one driver observation asks for besides the spec's. */
export interface PlaytestDriverObserveOptions {
  /** These top-level keys of the UI view model in `ui.values` (instead of the spec's `observe.uiValues`), whatever the whole model's size. */
  readonly uiValues?: readonly string[];
}

/** The game as a driver sees it (one run). */
export interface PlaytestDriverGame {
  /** 1-based run number within its threading mode. */
  readonly run: number;
  /** The threading mode asked for ('project': the project's own setting). */
  readonly threads: PlaytestThreads;
  /** The observation now. Before the run's first `step`, the run starts with one neutral step and holds after it. */
  observe(options?: PlaytestDriverObserveOptions): Promise<Record<string, unknown>>;
  /** Apply these frames from the next step (the first call restarts the game first), hold after them, and return the observation there. */
  step(frames: readonly PlaytestFrame[]): Promise<Record<string, unknown>>;
  /** `n` neutral steps (no action, no pointer, the pad at rest), then the observation. */
  wait(steps: number, options?: PlaytestDriverObserveOptions): Promise<Record<string, unknown>>;
  /** A line for the result's `log` (at most 64 lines of 256 characters). */
  log(message: string): void;
}

/** A driver: the project's own code that plays the game through `game` and returns what it found (JSON). */
export type PlaytestDriver = (game: PlaytestDriverGame) => Promise<unknown> | unknown;

export type PlaytestThreads = 'project' | 'worker' | 'single';

export interface PlaytestSpec {
  /** Start at this scene (with the start scenes; the character at its first spawn). */
  readonly sceneId?: string;
  /** Start in this game mode. */
  readonly mode?: string;
  /** Who is there when each run begins: how many players at this machine, or each (`[{ slot, name? }]`); absent: as the project's player settings say (a recording's: as it began). */
  readonly players?: unknown;
  /** Script variables (ctx.save) at the start and at every restart. */
  readonly variables?: Readonly<Record<string, unknown>>;
  /** Where the simulation runs: the project's setting, a worker, the page's main thread, or both one after the other (default 'project'). */
  readonly threads?: PlaytestThreads | 'both';
  /** Runs per threading mode (1-8, default 2). */
  readonly runs?: number;
  /** The network link conditions of every run (delay, jitter, bandwidth, a forced disconnect; seeded: each run the same). */
  readonly link?: Readonly<Record<string, unknown>>;
  /** Where each endpoint connects (live, a recording, a mock server script; the play start's `net`). */
  readonly net?: Readonly<Record<string, unknown>>;
  /** Each run also reports the newest network messages at its end (the observation's `netMessages`). */
  readonly netLog?: boolean;
  /** The input script (or a driver, or a recording). */
  readonly frames?: readonly PlaytestFrame[];
  /**
   * A play's recording in the game folder (`tl_game_control` recordStop's file) as the input script: its named
   * actions and pointer at their run steps, for as many steps as it spans. Its server's side is the `net` source
   * `{source: "recording", file}`.
   */
  readonly recording?: string;
  readonly driver?: PlaytestDriver;
  /** A name for the driver in the result (its path). */
  readonly driverName?: string;
  readonly observe?: PlaytestObserveSpec;
  /** The whole play-test's bound (ms; default 10 minutes, at most 1 hour). */
  readonly timeoutMs?: number;
}

export interface PlaytestObservation {
  readonly runStep: number;
  readonly digest: string;
  readonly fields: Record<string, unknown>;
}

export interface PlaytestRun {
  readonly threads: PlaytestThreads;
  readonly run: number;
  /** Where the simulation ran (the observation's `simulation.mode`). */
  readonly simulation: string | null;
  readonly playSessionId: string;
  /** Observations at the requested steps, then the run's end (input scripts); the end (drivers). */
  readonly observations: PlaytestObservation[];
  /** The run digest after the run's last step. */
  readonly runStep: number;
  readonly digest: string;
  /** A driver's result. */
  readonly result?: unknown;
  /** A driver run: how many exercises it made and a digest of the run digests after each (runs that played alike agree). */
  readonly trace?: { readonly exercises: number; readonly digest: string; readonly typed?: number };
  /** Characters the run's frames typed into UI text inputs (absent: none; never the text). */
  readonly typed?: number;
  readonly log?: string[];
  /** An input script's network waits: the name waited for and the steps it took. */
  readonly waits?: { readonly name: string; readonly steps: number }[];
  /** The newest network messages at the run's end (`netLog`). */
  readonly netMessages?: unknown;
  /** Script errors and logs the play reported (the first 16; `errorCount` all). */
  readonly errors: unknown[];
  readonly errorCount: number;
}

export interface PlaytestResult {
  readonly ok: true;
  readonly projectId: string;
  readonly start: { sceneId?: string; mode?: string; variables?: Readonly<Record<string, unknown>> };
  readonly input: { kind: 'frames'; frames: number; steps: number; exercises: number } | { kind: 'driver'; name: string };
  /** The recording the input script came from, and its entries a script does not send (UI events, debug commands, dialogue inputs). */
  readonly recording?: { readonly file: string; readonly notReplayed: Readonly<Record<string, number>> };
  readonly runs: PlaytestRun[];
  /** Every run agrees: the same digest at every observed run step (and, for drivers, at every step call). */
  readonly deterministic: boolean;
  readonly mismatches: string[];
  readonly durationMs: number;
}

export interface PlaytestFailure {
  readonly ok: false;
  readonly error: { readonly code: string; readonly message: string; readonly detail?: unknown };
  /** The runs finished before the failure. */
  readonly runs?: PlaytestRun[];
}

/** The play routes the runner uses (one project). */
export interface PlaytestBackend {
  startPlay(body: Record<string, unknown>): Promise<BackendResponse>;
  stopPlay(playSessionId: string): Promise<BackendResponse>;
  inputRelay(playSessionId: string, body: Record<string, unknown>, timeoutMs: number): Promise<BackendResponse>;
  gameObserve(playSessionId: string, body: Record<string, unknown>): Promise<BackendResponse>;
  diagnostics(playSessionId: string): Promise<BackendResponse>;
  /** A recording in the game folder as an input script (`{frames, steps, notReplayed}`). */
  recordingScript?(file: string): Promise<BackendResponse>;
}

/** The runner's backend over a `BackendClient` (each relay waits as long as the backend may: 10 s + its span at 30 steps a second). */
export function playtestBackend(client: BackendClient, projectId: string): PlaytestBackend {
  return {
    startPlay: (body) => client.withTimeout(60_000).startPlay(projectId, body),
    stopPlay: (id) => client.stopPlay(projectId, id),
    inputRelay: (id, body, timeoutMs) => client.withTimeout(timeoutMs).inputRelay(projectId, id, body),
    gameObserve: (id, body) => client.gameObserve(projectId, id, body),
    diagnostics: (id) => client.diagnostics(projectId, id),
    recordingScript: (file) => client.playRecordingScript(projectId, file),
  };
}

/** A spec whose input is a recording, with the recording's input script as its frames (covering the steps it spans). */
async function withRecordingScript(backend: PlaytestBackend, spec: PlaytestSpec): Promise<{ ok: true; spec: PlaytestSpec; recording: NonNullable<PlaytestResult['recording']> } | PlaytestFailure> {
  const invalid = (message: string): PlaytestFailure => ({ ok: false, error: { code: 'playtest_invalid', message } });
  if (spec.frames !== undefined || spec.driver !== undefined) return invalid('give an input script (frames), a driver or a recording, one of them');
  if (typeof spec.recording !== 'string' || spec.recording.length === 0) return invalid('recording must be a recording\'s path in the game folder');
  if (backend.recordingScript === undefined) return invalid('this backend reads no recordings');
  const res = await backend.recordingScript(spec.recording);
  const body = isPlainObject(res.body) ? res.body : {};
  if (body['ok'] !== true || !Array.isArray(body['frames']) || typeof body['steps'] !== 'number') {
    const e = backendError('recording', res);
    return { ok: false, error: { code: e.code, message: e.message } };
  }
  const frames = body['frames'] as PlaytestFrame[];
  const steps = Math.max(1, body['steps']);
  const end = frames.reduce((n, f) => Math.max(n, f.stepOffset + (f.steps ?? 1)), 0);
  // The run lasts as long as the recording: a neutral last step where its input ended before.
  const script = end < steps ? [...frames, { stepOffset: steps - 1 }] : frames;
  return { ok: true, spec: { ...spec, frames: script, ...(spec.players === undefined && body['players'] !== undefined ? { players: body['players'] } : {}) }, recording: { file: spec.recording, notReplayed: isPlainObject(body['notReplayed']) ? (body['notReplayed'] as Record<string, number>) : {} } };
}

// ---- limits -------------------------------------------------------------------

export const PLAYTEST_MAX_RUNS = 8;
/** An input script covers at most an hour at 120 steps a second. */
export const PLAYTEST_MAX_SCRIPT_STEPS = 432_000;
export const PLAYTEST_MAX_SCRIPT_FRAMES = 20_000;
export const PLAYTEST_MAX_AT_STEPS = 64;
const DEFAULT_FIELDS = ['state', 'player', 'counters', 'scenes', 'ui.values'];
const MAX_FIELDS = 32;
const MAX_LOG_LINES = 64;
const MAX_RESULT_CHARS = 65_536;
const DEFAULT_TIMEOUT_MS = 600_000;
const MAX_TIMEOUT_MS = 3_600_000;
/** A relay body stays under the backend's bound with room for the envelope. */
const CHUNK_BODY_BUDGET = INPUT_RELAY_MAX_BODY_BYTES - 512;
const FRAME_FIELDS = ['stepOffset', 'steps', 'actions', 'pointer', 'gamepad', 'ui', 'text', 'players', 'roster', 'waitNet'];
/** A network wait's default and largest bound (steps), and the neutral steps run between its looks at the messages. */
const NET_WAIT_DEFAULT_STEPS = 1200;
const NET_WAIT_CHUNK_STEPS = 12;
/** The span a frame covers (a wait covers none). */
const spanOf = (f: PlaytestFrame): number => (f.waitNet !== undefined ? 0 : (f.steps ?? 1));

type Check<T> = { ok: true; value: T } | { ok: false; message: string };

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Check one frame's shape (the backend checks the values again). `where` names it in messages. */
function checkFrame(raw: unknown, where: string): Check<PlaytestFrame> {
  if (!isPlainObject(raw)) return { ok: false, message: `${where} must be an object` };
  for (const k of Object.keys(raw)) if (!FRAME_FIELDS.includes(k)) return { ok: false, message: `${where}.${k} is not a frame field (${FRAME_FIELDS.join(', ')})` };
  if (!isInt(raw['stepOffset']) || raw['stepOffset'] < 0) return { ok: false, message: `${where}.stepOffset must be an integer >= 0` };
  const steps = raw['steps'];
  if (steps !== undefined && (!isInt(steps) || steps < 1 || steps > INPUT_RELAY_MAX_STEPS)) return { ok: false, message: `${where}.steps must be an integer 1-${INPUT_RELAY_MAX_STEPS}` };
  for (const part of [parseRelayPart(raw), parseRelayOthers(raw)]) if (!part.ok) return { ok: false, message: `${where}${part.path.replaceAll('/', '.')}: ${part.reason}` };
  if (raw['ui'] !== undefined && parseRelayUiEdges(raw['ui']) === null) return { ok: false, message: `${where}.ui must be 1-8 of up, down, left, right, submit, cancel, pause` };
  if (raw['text'] !== undefined && parseRelayText(raw['text']) === null) return { ok: false, message: `${where}.text must be 1-${UI_INPUT_MAX_CHARS} characters` };
  const w = raw['waitNet'];
  if (w !== undefined) {
    const shape = `${where}.waitNet must be { name (1-64 characters), endpoint?, maxSteps? (1-${PLAYTEST_MAX_SCRIPT_STEPS}) } on a frame of its own (stepOffset only)`;
    if (Object.keys(raw).length !== 2 || !isPlainObject(w) || Object.keys(w).some((k) => !['name', 'endpoint', 'maxSteps'].includes(k))) return { ok: false, message: shape };
    if (typeof w['name'] !== 'string' || w['name'].length < 1 || w['name'].length > 64 || (w['endpoint'] !== undefined && typeof w['endpoint'] !== 'string')) return { ok: false, message: shape };
    if (w['maxSteps'] !== undefined && (!isInt(w['maxSteps']) || w['maxSteps'] < 1 || w['maxSteps'] > PLAYTEST_MAX_SCRIPT_STEPS)) return { ok: false, message: shape };
  }
  return { ok: true, value: raw as unknown as PlaytestFrame };
}

/** Check a frame list: ascending, no overlap. Returns the frames and where the last ends. */
export function checkFrames(raw: unknown, what: string, maxFrames: number, maxSteps: number): Check<{ frames: PlaytestFrame[]; end: number }> {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > maxFrames) return { ok: false, message: `${what} must be a list of 1-${maxFrames} frames` };
  const frames: PlaytestFrame[] = [];
  let end = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const f = checkFrame(raw[i], `${what}[${i}]`);
    if (!f.ok) return f;
    if (f.value.stepOffset < end) return { ok: false, message: `${what}[${i}] starts at step ${f.value.stepOffset}, inside the frame before it (which ends at ${end}): frames are ascending and do not overlap` };
    end = f.value.stepOffset + spanOf(f.value);
    if (end > maxSteps) return { ok: false, message: `${what} covers at most ${maxSteps} steps` };
    frames.push(f.value);
  }
  return { ok: true, value: { frames, end } };
}

/** One exercise of a split script: frames re-based to its first step, `length` steps in all. */
export interface ScriptChunk {
  readonly start: number;
  readonly length: number;
  readonly frames: PlaytestFrame[];
  /** Observe after it (a requested step or the script's end). */
  readonly observe: boolean;
}

/**
 * Split an input script into exercises the relay takes (at most 7,200 steps,
 * 600 frames and its body bound each), ending at every requested observation
 * step and at the script's end. Splits fall between frames (never inside a
 * run-length frame); a stretch with no frame is sent as an empty frame, which
 * is exactly a gap (neutral). A pad or pointer button held from one frame
 * into the next starts again after a split (each exercise's pad and pointer
 * start at rest), as they would after a gap.
 */
export function splitScript(frames: readonly PlaytestFrame[], atSteps: readonly number[]): Check<ScriptChunk[]> {
  // The run ends after its last frame, or at the last observation step when that is later (neutral steps up to it).
  const scriptEnd = Math.max(frames.reduce((n, f) => Math.max(n, f.stepOffset + (f.steps ?? 1)), 0), ...atSteps);
  const stops = [...new Set([...atSteps, scriptEnd])].sort((a, b) => a - b);
  const total = stops[stops.length - 1]!;
  for (const s of atSteps) {
    const inside = frames.find((f) => f.stepOffset < s && s < f.stepOffset + (f.steps ?? 1));
    if (inside !== undefined) return { ok: false, message: `observe.atSteps ${s} falls inside the frame at step ${inside.stepOffset} (steps ${inside.steps ?? 1}): observe where no frame is held, or split that frame` };
  }
  const chunks: ScriptChunk[] = [];
  let at = 0;
  let i = 0;
  while (at < total) {
    const stop = stops.find((s) => s > at)!;
    let end = Math.min(stop, at + INPUT_RELAY_MAX_STEPS);
    const out: PlaytestFrame[] = [];
    let bytes = 64;
    let j = i;
    // Take the frames that start before `end`, while they fit (one slot kept for a trailing gap).
    for (; j < frames.length && frames[j]!.stepOffset < end; j += 1) {
      const f = frames[j]!;
      const fEnd = f.stepOffset + (f.steps ?? 1);
      const size = JSON.stringify(f).length + 1;
      if (fEnd > end || out.length >= INPUT_RELAY_MAX_FRAMES - 1 || bytes + size > CHUNK_BODY_BUDGET) {
        // This frame does not fit here: the exercise ends where it starts (or, when it is the first, it fits by itself: <= 7200 steps).
        if (f.stepOffset > at) end = f.stepOffset;
        else if (out.length === 0) {
          out.push({ ...f, stepOffset: 0 });
          end = fEnd;
          j += 1;
        }
        break;
      }
      out.push({ ...f, stepOffset: f.stepOffset - at });
      bytes += size;
    }
    i = j;
    const last = out.length === 0 ? 0 : out[out.length - 1]!.stepOffset + (out[out.length - 1]!.steps ?? 1);
    // A trailing stretch without frames is an empty frame (a gap) so the exercise ends at `end`.
    if (last < end - at) out.push({ stepOffset: last, steps: end - at - last });
    chunks.push({ start: at, length: end - at, frames: out, observe: stops.includes(end) });
    at = end;
  }
  return { ok: true, value: chunks };
}

/** A stretch of an input script between network waits: its exercises, then the wait that ends it (none: the script's end). */
export interface ScriptSegment {
  readonly chunks: ScriptChunk[];
  readonly wait?: PlaytestNetWait;
}

/**
 * Split an input script at its network waits: each stretch is split as `splitScript` does (observing at the
 * requested steps inside it, counted as the script counts them: a wait takes none), then waits. The last stretch
 * ends the run (observed at its end). A wait comes after the run's first step (the first exercise restarts the game).
 */
export function splitWaits(frames: readonly PlaytestFrame[], atSteps: readonly number[]): Check<ScriptSegment[]> {
  const waits = frames.filter((f) => f.waitNet !== undefined);
  if (waits.length > 0 && waits[0]!.stepOffset < 1) return { ok: false, message: 'a waitNet frame comes after the run\'s first step (stepOffset 1 or more): the first exercise restarts the game' };
  const out: ScriptSegment[] = [];
  let from = 0;
  const stretch = (to: number | null): Check<ScriptChunk[]> => {
    const fs = frames.filter((f) => f.waitNet === undefined && f.stepOffset >= from && (to === null || f.stepOffset < to)).map((f) => ({ ...f, stepOffset: f.stepOffset - from }));
    const at = atSteps.filter((s) => s > from && (to === null || s <= to)).map((s) => s - from);
    if (to === null) return fs.length === 0 && at.length === 0 ? { ok: true, value: [] } : splitScript(fs, at);
    if (to === from) return { ok: true, value: [] };
    const split = splitScript(fs, [...at, to - from]);
    return split.ok ? { ok: true, value: split.value.map((c) => ({ ...c, observe: at.includes(c.start + c.length) })) } : split;
  };
  for (const w of waits) {
    const chunks = stretch(w.stepOffset);
    if (!chunks.ok) return chunks;
    out.push({ chunks: chunks.value, wait: w.waitNet! });
    from = w.stepOffset;
  }
  const end = stretch(null);
  if (!end.ok) return end;
  out.push({ chunks: end.value });
  return { ok: true, value: out };
}

/** Read a dot path of an observation (null when absent). */
export function pickPath(doc: unknown, path: string): unknown {
  let v: unknown = doc;
  for (const k of path.split('.')) {
    if (!isPlainObject(v) && !Array.isArray(v)) return null;
    v = (v as Record<string, unknown>)[k];
    if (v === undefined) return null;
  }
  return v;
}

/** Check a spec (everything but the driver function). */
export function checkPlaytestSpec(spec: PlaytestSpec): Check<{ threads: PlaytestThreads[]; runs: number; frames: PlaytestFrame[] | null; atSteps: number[]; fields: string[]; timeoutMs: number }> {
  const hasFrames = spec.frames !== undefined;
  const hasDriver = spec.driver !== undefined;
  if (hasFrames === hasDriver) return { ok: false, message: 'give an input script (frames) or a driver, not both' };
  const t = spec.threads ?? 'project';
  if (!['project', 'worker', 'single', 'both'].includes(t)) return { ok: false, message: 'threads must be project, worker, single or both' };
  const threads: PlaytestThreads[] = t === 'both' ? ['worker', 'single'] : [t as PlaytestThreads];
  const runs = spec.runs ?? 2;
  if (!isInt(runs) || runs < 1 || runs > PLAYTEST_MAX_RUNS) return { ok: false, message: `runs must be 1-${PLAYTEST_MAX_RUNS}` };
  let frames: PlaytestFrame[] | null = null;
  if (hasFrames) {
    const f = checkFrames(spec.frames, 'frames', PLAYTEST_MAX_SCRIPT_FRAMES, PLAYTEST_MAX_SCRIPT_STEPS);
    if (!f.ok) return f;
    frames = f.value.frames;
  }
  const o = spec.observe ?? {};
  if (!isPlainObject(o)) return { ok: false, message: 'observe must be an object { fields?, atSteps?, entityId?, uiValues? }' };
  for (const k of Object.keys(o)) if (!['fields', 'atSteps', 'entityId', 'uiValues'].includes(k)) return { ok: false, message: `observe.${k} is not an observe field (fields, atSteps, entityId, uiValues)` };
  const fields = o.fields ?? DEFAULT_FIELDS;
  if (!Array.isArray(fields) || fields.length > MAX_FIELDS || fields.some((p) => typeof p !== 'string' || !/^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/.test(p))) {
    return { ok: false, message: `observe.fields must be at most ${MAX_FIELDS} dot paths into the tl_game_observe document (e.g. "player", "ui.values", "run.digest")` };
  }
  const atSteps = o.atSteps ?? [];
  if (!Array.isArray(atSteps) || atSteps.length > PLAYTEST_MAX_AT_STEPS || atSteps.some((s) => !isInt(s) || s < 1 || s > PLAYTEST_MAX_SCRIPT_STEPS)) {
    return { ok: false, message: `observe.atSteps must be at most ${PLAYTEST_MAX_AT_STEPS} run steps 1-${PLAYTEST_MAX_SCRIPT_STEPS}` };
  }
  if (atSteps.length > 0 && hasDriver) return { ok: false, message: 'observe.atSteps goes with an input script (a driver observes where it wants)' };
  if (o.entityId !== undefined && (typeof o.entityId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(o.entityId))) return { ok: false, message: 'observe.entityId must be an entity id' };
  const uiKeys = o.uiValues === undefined ? null : uiValuesProblem(o.uiValues);
  if (uiKeys !== null) return { ok: false, message: `observe.${uiKeys}` };
  const timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!isInt(timeoutMs) || timeoutMs < 10_000 || timeoutMs > MAX_TIMEOUT_MS) return { ok: false, message: `timeoutMs must be 10000-${MAX_TIMEOUT_MS}` };
  const there = spec.players === undefined ? null : startingRoster(spec.players);
  if (there !== null && !there.ok) return { ok: false, message: `players: ${there.message}` };
  if (spec.variables !== undefined && !isPlainObject(spec.variables)) return { ok: false, message: 'variables must be an object {key: JSON value}' };
  if (spec.net !== undefined && !isPlainObject(spec.net)) return { ok: false, message: 'net must be an object { endpointId: { source: live | recording | mock, ... } } (the backend checks each source)' };
  if (spec.netLog !== undefined && typeof spec.netLog !== 'boolean') return { ok: false, message: 'netLog must be true or false' };
  if (spec.link !== undefined && !isPlainObject(spec.link)) return { ok: false, message: 'link must be an object { delayMs?, jitterMs?, bandwidthBytesPerSecond?, disconnectAfterS?, seed? }' };
  return { ok: true, value: { threads, runs, frames, atSteps: [...atSteps].sort((a, b) => a - b), fields: [...fields], timeoutMs } };
}

class PlaytestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

/** 32-bit FNV-1a in two lanes over text (a driver run's trace of run digests). */
class TextHash {
  private a = 0x811c9dc5;
  private b = 0x050c5d1f;
  text(s: string): void {
    for (let i = 0; i <= s.length; i += 1) {
      const c = i === s.length ? 0x0a : s.charCodeAt(i) & 0xff;
      this.a = Math.imul(this.a ^ c, 0x01000193) >>> 0;
      this.b = Math.imul(this.b ^ c, 0x01000193) >>> 0;
    }
  }
  hex(): string {
    return this.a.toString(16).padStart(8, '0') + this.b.toString(16).padStart(8, '0');
  }
}

function backendError(what: string, res: BackendResponse): PlaytestError {
  const body = isPlainObject(res.body) ? res.body : {};
  const e = isPlainObject(body['error']) ? body['error'] : {};
  const code = typeof e['code'] === 'string' ? e['code'] : `http_${res.status}`;
  const message = typeof e['message'] === 'string' ? e['message'] : `status ${res.status}`;
  return new PlaytestError(code, `${what}: ${message}`, body);
}

/** The run digest block of an observation. */
interface RunBlock {
  runStep: number;
  digest: string;
  lastInput?: { toStep: number; runStep: number; digest: string; held?: boolean };
}

/** Run a play-test. Never throws: a failure is `{ ok: false, error }` (with the runs finished before it). */
export async function runPlaytest(backend: PlaytestBackend, projectId: string, asked: PlaytestSpec): Promise<PlaytestResult | PlaytestFailure> {
  const fromRecording = asked.recording !== undefined ? await withRecordingScript(backend, asked) : null;
  if (fromRecording !== null && !fromRecording.ok) return fromRecording;
  const spec = fromRecording?.spec ?? asked;
  const checked = checkPlaytestSpec(spec);
  if (!checked.ok) return { ok: false, error: { code: 'playtest_invalid', message: checked.message } };
  const { threads, runs, frames, atSteps, fields, timeoutMs } = checked.value;
  let segments: ScriptSegment[] = [];
  if (frames !== null) {
    const split = splitWaits(frames, atSteps);
    if (!split.ok) return { ok: false, error: { code: 'playtest_invalid', message: split.message } };
    segments = split.value;
  }
  const chunks = segments.flatMap((g) => g.chunks);
  const began = Date.now();
  const deadline = began + timeoutMs;
  const left = (): number => deadline - Date.now();
  const done: PlaytestRun[] = [];
  const entity = spec.observe?.entityId;

  const specUiValues = spec.observe?.uiValues;
  /** A driver call's options: its own `uiValues`, else the spec's. */
  const uiValuesOf = (options: PlaytestDriverObserveOptions | undefined): readonly string[] | undefined => {
    if (options === undefined) return specUiValues;
    if (!isPlainObject(options)) throw new PlaytestError('playtest_driver_options', 'an observe or wait option is an object {uiValues?}');
    for (const k of Object.keys(options)) if (k !== 'uiValues') throw new PlaytestError('playtest_driver_options', `${k} is not an observe option (uiValues)`);
    const keys = options['uiValues'];
    if (keys === undefined) return specUiValues;
    const problem = uiValuesProblem(keys);
    if (problem !== null) throw new PlaytestError('playtest_driver_options', problem);
    return keys as readonly string[];
  };
  const observe = async (playSessionId: string, uiValues: readonly string[] | undefined = specUiValues): Promise<Record<string, unknown>> => {
    const res = await backend.gameObserve(playSessionId, { ...(entity !== undefined ? { entityId: entity } : {}), ...(uiValues !== undefined ? { uiValues: [...uiValues] } : {}) });
    if (!isPlainObject(res.body) || res.body['ok'] !== true) throw backendError('observe', res);
    return res.body;
  };
  const runOf = (o: Record<string, unknown>): RunBlock => {
    const r = o['run'];
    if (!isPlainObject(r) || typeof r['digest'] !== 'string') throw new PlaytestError('playtest_no_digest', 'the observation carries no run digest (an engine without run digests?)');
    return r as unknown as RunBlock;
  };
  const pick = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(fields.map((p) => [p, pickPath(o, p)]));

  /** A failed run's error (the observation's `error`; its source line is in the play's diagnostics). */
  const gameFailed = (o: Record<string, unknown>, when: string): PlaytestError => {
    const e = isPlainObject(o['error']) ? o['error'] : {};
    return new PlaytestError('playtest_game_failed', `the game failed ${when}: ${String(e['code'] ?? 'failed')}: ${String(e['message'] ?? '')}`.slice(0, 512), { error: e });
  };

  /** Characters the current run's exercises typed (their results' `typed`). */
  const counts = { typed: 0 };
  /** One exercise with hold; resolves with the observation once the game holds right after its last step. */
  const exercise = async (playSessionId: string, fs: readonly PlaytestFrame[], restart: boolean, uiValues: readonly string[] | undefined = specUiValues): Promise<Record<string, unknown>> => {
    const span = fs.reduce((n, f) => Math.max(n, f.stepOffset + (f.steps ?? 1)), 0);
    const wait = 15_000 + Math.ceil((span / 30) * 1000);
    if (left() < wait) throw new PlaytestError('playtest_timeout', `the play-test ran out of time (timeoutMs ${timeoutMs})`);
    const body = { mode: 'exclusive-test', frames: fs, hold: true, ...(restart ? { restart: true } : {}) };
    const res = await backend.inputRelay(playSessionId, body, wait);
    if (!isPlainObject(res.body) || res.body['ok'] !== true) {
      // An exercise whose run failed never completes (its relay times out): the error that stopped the run is the answer.
      const o = await backend.gameObserve(playSessionId, {});
      if (isPlainObject(o.body) && o.body['ok'] === true && o.body['state'] === 'failed') throw gameFailed(o.body, 'during the run');
      throw backendError('input exercise', res);
    }
    const to = Number(res.body['appliedToStep']);
    counts.typed += typeof res.body['typed'] === 'number' ? res.body['typed'] : 0;
    // The digest is taken right after the last step, where the game then holds.
    const until = Date.now() + 10_000;
    for (;;) {
      const o = await observe(playSessionId, uiValues);
      const r = runOf(o);
      if (r.lastInput !== undefined && r.lastInput.toStep === to && r.lastInput.held === true) return o;
      // A failed run never steps again: say why now instead of waiting for a hold that cannot come.
      if (o['state'] === 'failed') throw gameFailed(o, 'during the run');
      if (Date.now() > until) throw new PlaytestError('playtest_hold_lost', `the game did not hold after step ${to} (another exercise or the debugger let it go?)`, { run: r });
      await sleep(25);
    }
  };

  /** The newest network messages (the observation's `netMessages`; none: an empty list). */
  const netMessagesOf = async (playSessionId: string): Promise<{ total: number; messages: { seq: number; direction: string; endpoint: string; name?: string }[] }> => {
    const res = await backend.gameObserve(playSessionId, { sections: ['netMessages'] });
    const m = isPlainObject(res.body) ? res.body['netMessages'] : undefined;
    return isPlainObject(m) && typeof m['total'] === 'number' && Array.isArray(m['messages']) ? (m as never) : { total: 0, messages: [] };
  };
  /**
   * Step on, neutral, until a message the game names `w.name` has arrived after message `after` (looking every few
   * steps; one already there ends it at once): the steps it took and the message's place, which the next wait counts from.
   */
  const waitNet = async (playSessionId: string, w: PlaytestNetWait, after: number, observation: Record<string, unknown>): Promise<{ steps: number; seq: number; observation: Record<string, unknown> }> => {
    const max = w.maxSteps ?? NET_WAIT_DEFAULT_STEPS;
    for (let steps = 0; ; ) {
      const { messages } = await netMessagesOf(playSessionId);
      const hit = messages.find((e) => e.seq > after && e.direction === 'in' && e.name === w.name && (w.endpoint === undefined || e.endpoint === w.endpoint));
      if (hit !== undefined) return { steps, seq: hit.seq, observation };
      if (steps >= max) throw new PlaytestError('playtest_net_wait', `no network message named "${w.name}"${w.endpoint !== undefined ? ` from ${w.endpoint}` : ''} arrived within ${max} steps (is the game's ctx.net.decoder naming it?)`);
      const n = Math.min(NET_WAIT_CHUNK_STEPS, max - steps);
      observation = await exercise(playSessionId, [{ stepOffset: 0, steps: n }], false);
      steps += n;
    }
  };

  const errorsOf = async (playSessionId: string): Promise<{ errors: unknown[]; errorCount: number }> => {
    const res = await backend.diagnostics(playSessionId);
    const d = isPlainObject(res.body) ? res.body['diagnostics'] : undefined;
    const rt = isPlainObject(d) ? d['runtime'] : undefined;
    const list = isPlainObject(rt) && Array.isArray(rt['errors']) ? (rt['errors'] as unknown[]) : [];
    return { errors: list.slice(0, 16), errorCount: list.length };
  };

  for (const mode of threads) {
    const options: Record<string, unknown> = { demo: false };
    if (spec.sceneId !== undefined) options['sceneId'] = spec.sceneId;
    if (spec.mode !== undefined) options['mode'] = spec.mode;
    if (spec.players !== undefined) options['players'] = spec.players;
    if (spec.variables !== undefined) options['variables'] = spec.variables;
    if (mode !== 'project') options['threads'] = mode;
    if (spec.link !== undefined) options['link'] = spec.link;
    if (spec.net !== undefined) options['net'] = spec.net;
    const started = await backend.startPlay({ options });
    if (!isPlainObject(started.body) || started.body['ok'] !== true) {
      const e = backendError('play start', started);
      return { ok: false, error: { code: e.code, message: e.message, detail: e.detail }, runs: done };
    }
    const playSessionId = String(started.body['playSessionId']);
    try {
      // Wait for the game to run (the headless editor may be opening; the page loads the game).
      let first: Record<string, unknown> | null = null;
      while (first === null) {
        if (left() < 0) throw new PlaytestError('playtest_timeout', 'the play did not start running in time');
        const res = await backend.gameObserve(playSessionId, {});
        if (isPlainObject(res.body) && res.body['ok'] === true) {
          if (res.body['state'] === 'running') first = res.body;
          else if (res.body['state'] === 'failed') throw gameFailed(res.body, 'before the play-test began');
          else if (res.body['state'] === 'paused') throw new PlaytestError('playtest_paused', 'the game starts paused (a title screen or a pause screen holds it): a run restarts the game and needs it running; start past it (sceneId) or give the shell no title screen for the test');
        } else if (isPlainObject(res.body) && isPlainObject(res.body['error']) && (res.body['error']['code'] === 'play_not_found' || res.body['error']['code'] === 'play_ended')) {
          throw backendError('the play ended before it ran', res);
        }
        if (first === null) await sleep(200);
      }
      const simulation = isPlainObject(first['simulation']) && typeof first['simulation']['mode'] === 'string' ? first['simulation']['mode'] : null;
      for (let run = 1; run <= runs; run += 1) {
        const observations: PlaytestObservation[] = [];
        let last: Record<string, unknown> | null = null;
        let result: unknown;
        const log: string[] = [];
        let driverTrace: { exercises: number; digest: string; typed?: number } | null = null;
        const waits: { name: string; steps: number }[] = [];
        counts.typed = 0;
        if (frames !== null) {
          let first = true;
          // A wait counts the messages that arrived after the run began (or after the message the wait before it saw).
          let seen = segments.length > 1 ? (await netMessagesOf(playSessionId)).total : 0;
          for (const seg of segments) {
            for (const chunk of seg.chunks) {
              last = await exercise(playSessionId, chunk.frames, first);
              first = false;
              // The run step as the game counts it (a restart inside the run, e.g. a shell's New game, counts from there).
              const r = runOf(last);
              if (chunk.observe) observations.push({ runStep: r.lastInput!.runStep, digest: r.lastInput!.digest, fields: pick(last) });
            }
            if (seg.wait === undefined) continue;
            const w = await waitNet(playSessionId, seg.wait, seen, last!);
            waits.push({ name: seg.wait.name, steps: w.steps });
            seen = w.seq;
            last = w.observation;
          }
          // A script that ends on a wait is observed where the wait ended.
          if (segments.at(-1)!.chunks.length === 0) {
            const r = runOf(last!);
            observations.push({ runStep: r.lastInput!.runStep, digest: r.lastInput!.digest, fields: pick(last!) });
          }
        } else {
          let started = false;
          let steps = 0;
          const trace = { exercises: 0, hash: new TextHash() };
          const stepWith = async (fs: readonly PlaytestFrame[], uiValues?: readonly string[]): Promise<Record<string, unknown>> => {
            const f = checkFrames(fs, 'step frames', INPUT_RELAY_MAX_FRAMES, INPUT_RELAY_MAX_STEPS);
            if (!f.ok) throw new PlaytestError('playtest_driver_frames', f.message);
            steps += f.value.end;
            if (steps > PLAYTEST_MAX_SCRIPT_STEPS) throw new PlaytestError('playtest_driver_frames', `a driver run covers at most ${PLAYTEST_MAX_SCRIPT_STEPS} steps`);
            last = await exercise(playSessionId, f.value.frames, !started, uiValues ?? specUiValues);
            started = true;
            const r = runOf(last);
            trace.exercises += 1;
            trace.hash.text(`${r.lastInput!.runStep}:${r.lastInput!.digest}`);
            return last;
          };
          const game: PlaytestDriverGame = {
            run,
            threads: mode,
            observe: async (options) => {
              const uiValues = uiValuesOf(options);
              return started ? observe(playSessionId, uiValues) : stepWith([{ stepOffset: 0 }], uiValues);
            },
            step: (fs) => stepWith(fs),
            wait: async (n, options) => {
              if (!isInt(n) || n < 1 || n > INPUT_RELAY_MAX_STEPS) throw new PlaytestError('playtest_driver_frames', `wait takes 1-${INPUT_RELAY_MAX_STEPS} steps`);
              return stepWith([{ stepOffset: 0, steps: n }], uiValuesOf(options));
            },
            log: (m) => {
              if (log.length < MAX_LOG_LINES) log.push(String(m).slice(0, 256));
            },
          };
          try {
            result = await spec.driver!(game);
          } catch (e) {
            if (e instanceof PlaytestError) throw e;
            throw new PlaytestError('playtest_driver_failed', `the driver threw: ${e instanceof Error ? e.message : String(e)}`.slice(0, 512));
          }
          if (result !== undefined) {
            let text: string | undefined;
            try {
              text = JSON.stringify(result);
            } catch {
              text = undefined;
            }
            if (text === undefined) result = null;
            else if (text.length > MAX_RESULT_CHARS) throw new PlaytestError('playtest_driver_result', `the driver's result is larger than ${MAX_RESULT_CHARS} characters of JSON`);
            else result = JSON.parse(text) as unknown;
          }
          if (!started) await stepWith([{ stepOffset: 0 }]);
          const r = runOf(last!);
          observations.push({ runStep: r.lastInput!.runStep, digest: r.lastInput!.digest, fields: pick(last!) });
          driverTrace = { exercises: trace.exercises, digest: trace.hash.hex(), ...(counts.typed > 0 ? { typed: counts.typed } : {}) };
        }
        const end = runOf(last!);
        const errs = await errorsOf(playSessionId);
        const netMessages = spec.netLog === true ? await netMessagesOf(playSessionId) : undefined;
        done.push({
          threads: mode,
          run,
          simulation,
          playSessionId,
          observations,
          runStep: end.lastInput!.runStep,
          digest: end.lastInput!.digest,
          ...(frames === null ? { result: result ?? null, log, ...(driverTrace !== null ? { trace: driverTrace } : {}) } : {}),
          ...(waits.length > 0 ? { waits } : {}),
          ...(counts.typed > 0 ? { typed: counts.typed } : {}),
          ...(netMessages !== undefined ? { netMessages } : {}),
          ...errs,
        });
      }
    } catch (e) {
      await backend.stopPlay(playSessionId).catch(() => undefined);
      const err = e instanceof PlaytestError ? e : new PlaytestError('playtest_failed', e instanceof Error ? e.message : String(e));
      return { ok: false, error: { code: err.code, message: err.message, ...(err.detail !== undefined ? { detail: err.detail } : {}) }, runs: done };
    }
    await backend.stopPlay(playSessionId).catch(() => undefined);
  }

  // Every run against the first: the same digests at the same run steps.
  const mismatches: string[] = [];
  const base = done[0]!;
  for (const r of done.slice(1)) {
    const name = `${r.threads} run ${r.run}`;
    if (r.observations.length !== base.observations.length) mismatches.push(`${name}: ${r.observations.length} observations, the first run ${base.observations.length}`);
    const n = Math.min(r.observations.length, base.observations.length);
    for (let i = 0; i < n; i += 1) {
      const a = base.observations[i]!;
      const b = r.observations[i]!;
      if (a.runStep !== b.runStep || a.digest !== b.digest) {
        mismatches.push(`${name}: at run step ${b.runStep} digest ${b.digest}, the first run at ${a.runStep} ${a.digest}`);
        break;
      }
    }
    if (base.trace !== undefined && r.trace !== undefined && (base.trace.exercises !== r.trace.exercises || base.trace.digest !== r.trace.digest)) {
      mismatches.push(`${name}: the driver's steps went otherwise (${r.trace.exercises} exercises, trace ${r.trace.digest}; the first run ${base.trace.exercises}, ${base.trace.digest})`);
    }
  }
  const input: PlaytestResult['input'] =
    frames !== null ? { kind: 'frames', frames: frames.length, steps: chunks.reduce((n, c) => n + c.length, 0), exercises: chunks.length } : { kind: 'driver', name: spec.driverName ?? 'driver' };
  return {
    ok: true,
    projectId,
    start: { ...(spec.sceneId !== undefined ? { sceneId: spec.sceneId } : {}), ...(spec.mode !== undefined ? { mode: spec.mode } : {}), ...(spec.variables !== undefined ? { variables: spec.variables } : {}) },
    input,
    ...(fromRecording !== null ? { recording: fromRecording.recording } : {}),
    runs: done,
    deterministic: mismatches.length === 0,
    mismatches,
    durationMs: Date.now() - began,
  };
}
