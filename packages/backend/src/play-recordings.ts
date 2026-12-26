/**
 * A play's recordings for tools (`tl_game_control` `recordStart` /
 * `recordStop`): the editor files the text a play page recorded (the
 * frames its steps ran on, `recordingText`: inputs, network events and
 * sends by step) in the game folder, under `.thirdlight/recordings/`, one
 * file a stop, named by the play. The file is the one recording format:
 * a play's `recording` network source serves its server's side, and a
 * playtest reads its input script from it (`recordingInputScript`).
 *
 * - `PUT …/play/:playSessionId/recording` (the recording's text): the
 *   file's game-folder path.
 * - `GET …/play-recording?file=<path>`: the recording's input as a playtest
 *   input script (relay frames by run step: the named actions and the
 *   pointer, every player's, and who came and went), with who was in the
 *   game at its start, how many entries a script cannot send (UI events,
 *   debug commands, dialogue inputs) and the steps it spans.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { NET_SOURCE_RECORDING_MAX_BYTES, netSourcesOf, recordingFileParts, type RosterJoinEntry } from '@thirdlight/project-model/limits';
import { sessionError, type SessionError } from '@thirdlight/protocol';
import { isPlainObject, parseBytesJson } from '@thirdlight/shared';

import { readBody } from './http';
import type { PlayRecord } from './play';

/** The game-folder folder a play's recordings are filed in. */
export const PLAY_RECORDINGS_DIR = '.thirdlight/recordings';

/** What one player does in a script frame. */
interface RecordingScriptInput {
  readonly actions?: Readonly<Record<string, { v: number; x?: number; y?: number; p: string }>>;
  readonly pointer?: Readonly<Record<string, number | boolean>>;
}

/** One frame of a playtest input script, as a recording gives it (relay frame version 2). */
export interface RecordingScriptFrame extends RecordingScriptInput {
  readonly stepOffset: number;
  readonly steps?: number;
  /** What the other players do, by slot. */
  readonly players?: Readonly<Record<string, RecordingScriptInput>>;
  /** Who came, went or drove something else. */
  readonly roster?: readonly unknown[];
}

/** A recording's input as a playtest script. */
export interface RecordingInputScript {
  readonly frames: RecordingScriptFrame[];
  /** The steps the recording spans (its first to its last step). */
  readonly steps: number;
  /** Entries of the recording a script does not send (the run makes them, or a tool sends them otherwise). */
  readonly notReplayed: { readonly ui: number; readonly commands: number; readonly dialogue: number };
}

const PHASES = new Set(['none', 'pressed', 'held', 'released']);
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const isAmount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** The frames of recording text, checked as a list of frames whose steps ascend, and who was in the game at its start (absent: the game's own start); or why not. */
export function recordingFramesOf(text: string): { ok: true; frames: Record<string, unknown>[]; players?: readonly RosterJoinEntry[] } | { ok: false; message: string } {
  let parsed: unknown;
  try {
    parsed = parseBytesJson(text);
  } catch (e) {
    return { ok: false, message: `the recording is not recording JSON (${e instanceof Error ? e.message : String(e)})`.slice(0, 512) };
  }
  // The frames, past the header of start arguments a recording carries (a bare list: one from before it).
  const parts = recordingFileParts(parsed);
  parsed = parts.frames;
  if (!Array.isArray(parsed)) return { ok: false, message: 'a recording is a list of input frames' };
  let last = -1;
  for (let i = 0; i < parsed.length; i += 1) {
    const f = parsed[i] as unknown;
    if (!isPlainObject(f) || !Number.isSafeInteger(f['stepIndex']) || (f['stepIndex'] as number) <= last) return { ok: false, message: `frame ${i} is not an input frame whose stepIndex ascends` };
    last = f['stepIndex'] as number;
  }
  return { ok: true, frames: parsed as Record<string, unknown>[], ...(parts.start?.players !== undefined ? { players: parts.start.players } : {}) };
}

/** A recorded action value as a relay frame's (`{v, x?, y?, p}`, amounts within the relay's ±10). */
function relayAction(a: unknown): { v: number; x?: number; y?: number; p: string } | null {
  if (!isPlainObject(a) || !isAmount(a['v'])) return null;
  const p = typeof a['p'] === 'string' && PHASES.has(a['p']) ? a['p'] : 'none';
  return { v: clamp(a['v'], -10, 10), ...(isAmount(a['x']) ? { x: clamp(a['x'], -10, 10) } : {}), ...(isAmount(a['y']) ? { y: clamp(a['y'], -10, 10) } : {}), p };
}

/** A recorded pointer sample as a relay frame's (its keys, in their ranges). */
function relayPointer(p: unknown): Record<string, number | boolean> | null {
  if (!isPlainObject(p) || !isAmount(p['x']) || !isAmount(p['y'])) return null;
  const out: Record<string, number | boolean> = { x: clamp(p['x'], 0, 1), y: clamp(p['y'], 0, 1) };
  for (const k of ['dx', 'dy', 'wheel']) if (isAmount(p[k]) && p[k] !== 0) out[k] = clamp(p[k], -10, 10);
  for (const k of ['buttons', 'pressed', 'released']) if (Number.isInteger(p[k]) && (p[k] as number) > 0 && (p[k] as number) <= 7) out[k] = p[k] as number;
  for (const k of ['over', 'locked']) if (typeof p[k] === 'boolean') out[k] = p[k];
  return out;
}

/** One player's recorded actions and pointer as a relay frame holds them (absent: at rest). */
function relayInput(f: Readonly<Record<string, unknown>>): RecordingScriptInput {
  const actions: Record<string, { v: number; x?: number; y?: number; p: string }> = {};
  if (isPlainObject(f['actions'])) for (const [name, a] of Object.entries(f['actions'])) {
    const r = relayAction(a);
    if (r !== null) actions[name] = r;
  }
  const pointer = relayPointer(f['pointer']);
  return { ...(Object.keys(actions).length > 0 ? { actions } : {}), ...(pointer !== null ? { pointer } : {}) };
}

/** Input that its relay continuation repeats as it is (no edge, no per-step amount): runs of it merge. */
function steady(f: RecordingScriptInput): boolean {
  if (Object.values(f.actions ?? {}).some((a) => a.p === 'pressed' || a.p === 'released')) return false;
  const p = f.pointer;
  return p === undefined || (p['dx'] === undefined && p['dy'] === undefined && p['wheel'] === undefined && p['pressed'] === undefined && p['released'] === undefined);
}

/**
 * A recording's input as a playtest input script: each step's named actions and pointer at its offset from the
 * recording's first step (a step with neither is neutral, as a script's gap is), runs of the same steady input merged.
 */
export function recordingInputScript(frames: readonly Record<string, unknown>[]): RecordingInputScript {
  const out: (RecordingScriptFrame & { steps: number; readonly key: string })[] = [];
  const notReplayed = { ui: 0, commands: 0, dialogue: 0 };
  const first = (frames[0]?.['stepIndex'] as number | undefined) ?? 0;
  for (const f of frames) {
    notReplayed.ui += Array.isArray(f['ui']) ? f['ui'].filter((e) => !isPlainObject(e) || e['kind'] !== 'restart').length : 0;
    notReplayed.commands += Array.isArray(f['commands']) ? f['commands'].length : 0;
    notReplayed.dialogue += Array.isArray(f['dialogue']) ? f['dialogue'].length : 0;
    const others = isPlainObject(f['players']) ? Object.entries(f['players']).flatMap(([slot, input]) => (isPlainObject(input) ? [[slot, relayInput(input)] as const] : [])).filter(([, input]) => Object.keys(input).length > 0) : [];
    const roster = Array.isArray(f['roster']) && f['roster'].length > 0 ? (f['roster'] as unknown[]) : null;
    const input = { ...relayInput(f), ...(others.length > 0 ? { players: Object.fromEntries(others) } : {}), ...(roster !== null ? { roster } : {}) };
    if (Object.keys(input).length === 0) continue;
    const stepOffset = (f['stepIndex'] as number) - first;
    const key = JSON.stringify(input);
    const prev = out[out.length - 1];
    if (prev !== undefined && prev.stepOffset + prev.steps === stepOffset && prev.key === key && roster === null && [input, ...others.map(([, i]) => i)].every(steady)) prev.steps += 1;
    else out.push({ stepOffset, ...input, steps: 1, key });
  }
  const last = (frames[frames.length - 1]?.['stepIndex'] as number | undefined) ?? first - 1;
  return { frames: out.map(({ key: _key, steps, ...f }) => (steps > 1 ? { ...f, steps } : f)), steps: last - first + 1, notReplayed };
}

/** The next free recording name of a play in the folder (`<playSessionId>-<n>.json`). */
function nextRecordingName(dir: string, playSessionId: string): string {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    names = [];
  }
  let n = 1;
  while (names.includes(`${playSessionId}-${n}.json`)) n += 1;
  return `${playSessionId}-${n}.json`;
}

export interface PlayRecordingRoutesContext {
  readonly sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  readonly sendError: (res: ServerResponse, error: SessionError, statusOverride?: number) => void;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly projectDir: (projectId: string) => string | null;
  /** The project's live play, or null after the play-not-found answer was sent. */
  readonly livePlay: (res: ServerResponse, projectId: string, playSessionId: string) => PlayRecord | null;
}

export function makePlayRecordingRoutes(ctx: PlayRecordingRoutesContext) {
  const { sendJson, sendError, requireAuth, projectDir } = ctx;
  const bad = (res: ServerResponse, message: string, path?: string): void => sendError(res, sessionError('field_value', 'validation', message, path !== undefined ? { path } : {}), 400);

  /** `PUT …/play/:playSessionId/recording`: file a recording's text; the answer names the file. */
  const fileRoute = async (req: IncomingMessage, res: ServerResponse, projectId: string, playSessionId: string): Promise<void> => {
    const authError = requireAuth(req, projectId, false);
    if (authError !== null) return sendError(res, authError);
    if (ctx.livePlay(res, projectId, playSessionId) === null) return;
    const folder = projectDir(projectId);
    if (folder === null) return bad(res, 'the project has no game folder to file a recording in');
    const body = await readBody(req, NET_SOURCE_RECORDING_MAX_BYTES);
    if (!body.ok) return sendError(res, body.error);
    const text = new TextDecoder().decode(body.bytes);
    const checked = recordingFramesOf(text);
    if (!checked.ok) return bad(res, checked.message);
    const dir = join(folder, PLAY_RECORDINGS_DIR);
    mkdirSync(dir, { recursive: true });
    const name = nextRecordingName(dir, playSessionId);
    writeFileSync(join(dir, `.${name}.tmp`), body.bytes);
    renameSync(join(dir, `.${name}.tmp`), join(dir, name));
    sendJson(res, 200, { ok: true, file: `${PLAY_RECORDINGS_DIR}/${name}`, bytes: body.bytes.length, frames: checked.frames.length });
  };

  /** `GET …/play-recording?file=<path>`: a recording in the game folder as a playtest input script. */
  const scriptRoute = (req: IncomingMessage, res: ServerResponse, projectId: string, query: ReadonlyMap<string, string>): void => {
    const authError = requireAuth(req, projectId, false);
    if (authError !== null) return sendError(res, authError);
    // The path rule of a `recording` network source (relative, inside the game folder, a .json file).
    const checked = netSourcesOf({ recording: { source: 'recording', file: query.get('file') ?? '' } });
    if (!checked.ok) return bad(res, `file: ${checked.message}`, '/file');
    const file = (checked.value['recording'] as { file: string }).file;
    const folder = projectDir(projectId);
    if (folder === null) return bad(res, 'the project has no game folder to read a recording from');
    const path = join(folder, file);
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      return bad(res, `no file ${file} in the game folder`, '/file');
    }
    if (size > NET_SOURCE_RECORDING_MAX_BYTES) return bad(res, `the recording is over ${NET_SOURCE_RECORDING_MAX_BYTES} bytes`, '/file');
    const frames = recordingFramesOf(readFileSync(path, 'utf8'));
    if (!frames.ok) return bad(res, `${file}: ${frames.message}`, '/file');
    sendJson(res, 200, { ok: true, file, ...recordingInputScript(frames.frames), ...(frames.players !== undefined ? { players: frames.players } : {}) });
  };

  return { fileRoute, scriptRoute };
}
