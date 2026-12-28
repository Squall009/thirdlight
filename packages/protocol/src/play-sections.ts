/**
 * The parts of a Play answer a tool can ask for alone (`sections` on
 * tl_diagnostics and tl_game_observe), so a big scene's answer can carry
 * just what a check needs, whole, inside its bound. A section is a
 * top-level part of the answer; an observation's header (its identity,
 * step and play state) always comes with it.
 */
import { sessionError, type SessionError } from './errors';
import { checkShape } from './strict';

/** The top-level parts of a Play diagnostics answer. */
export const PLAY_DIAGNOSTICS_SECTIONS = [
  'runtime',
  'renderer',
  'buildId',
  'frameDrops',
  'simulation',
  'framePacing',
  'mode',
  'startTimings',
  'assetReads',
  'catalogReads',
  'resources',
  'audio',
  'frameTimes',
  // The frame watchdog: frames that took seconds or stopped coming, and the phase each was in.
  'watchdog',
  'saves',
  // The frame profile's digest (each thread's ms a frame by category against the tier's budget, counters, the worst
  // spike's spans): only when named, as reading it makes the profile's frames into objects.
  'profile',
  // The GPU measurement per pass category: `gpu` reads its state or last result; `gpuMeasure` starts one (unless one
  // runs: it takes a minute or two and loads the GPU past its cap) and answers its state. Only when named.
  'gpu',
  'gpuMeasure',
] as const;

/** The top-level parts of a game observation besides its header (`GAME_OBSERVATION_HEADER`). */
export const GAME_OBSERVATION_SECTIONS = [
  'run',
  'simulation',
  'player',
  'players',
  // Who is in the game (a project with player settings): number, name, whether at this machine, the object they drive.
  'playing',
  'scenes',
  'loops',
  'camera',
  // Each player's own picture at this machine (a split screen): whose, where on the page, its camera.
  'views',
  'environment',
  'audio',
  'sockets',
  'timeline',
  'pointer',
  'cursor',
  'hidden',
  'inputBindings',
  // What scripts have the players' gamepads do now: how they rumble, what their triggers do.
  'gamepads',
  'counters',
  'health',
  'resources',
  'animators',
  'spawned',
  'renderer',
  'effects',
  // The models with bones and how they are drawn (characters, those drawn, their meshes, batches, meshes drawn alone and
  // why, poses written and bytes uploaded a frame).
  'characters',
  // The parts characters wear (characters, parts and meshes worn, loading, failed; parts drawn by level, characters
  // culled, skeleton updates and skinned draws a frame) and the parts that could not be worn.
  'parts',
  'behaviors',
  'animator',
  'renderedBones',
  'debug',
  'debugCommands',
  'start',
  'saves',
  'ui',
  'dialogue',
  'mode',
  'paused',
  'pausePanel',
  // The graphics settings: the preset drawn, what the player set over it, and the engine's menu while it is open.
  'graphics',
  'shell',
  // The voxel worlds' rooms, their portals and the newest path answers (runtime voxel-observe.ts).
  'voxels',
  // The network connections' counters: state, round trip, messages and bytes each way, events waiting (runtime net-stats.ts).
  'net',
  // The newest network messages each way (time, endpoint, direction, length, first bytes, the game's name): only when named.
  'netMessages',
] as const;

/** Why a `sections` value is refused (it names the valid sections), or null. */
export function playSectionsProblem(value: unknown, valid: readonly string[]): string | null {
  const names = `the sections are: ${valid.join(', ')}`;
  if (!Array.isArray(value) || value.length === 0 || value.length > valid.length) return `sections must be a list of 1-${valid.length} section names; ${names}`;
  const unknown = value.filter((s) => typeof s !== 'string' || !valid.includes(s));
  if (unknown.length > 0) return `unknown section${unknown.length === 1 ? '' : 's'} ${unknown.map((s) => JSON.stringify(s)).join(', ').slice(0, 200)}; ${names}`;
  return null;
}

/** The most UI view model keys an observation may ask for by name (`uiValues`). */
export const GAME_OBSERVE_UI_VALUES_MAX = 16;
/** The longest UI view model key an observation may ask for by name (characters). */
export const GAME_OBSERVE_UI_KEY_MAX_CHARS = 64;

/** Why a `uiValues` value is refused, or null: a list of 1-16 top-level view model keys (1-64 characters each). */
export function uiValuesProblem(value: unknown): string | null {
  const ok = Array.isArray(value) && value.length >= 1 && value.length <= GAME_OBSERVE_UI_VALUES_MAX && value.every((k) => typeof k === 'string' && k.length >= 1 && k.length <= GAME_OBSERVE_UI_KEY_MAX_CHARS);
  return ok ? null : `uiValues must be a list of 1-${GAME_OBSERVE_UI_VALUES_MAX} keys of the UI view model (top-level names, 1-${GAME_OBSERVE_UI_KEY_MAX_CHARS} characters each)`;
}

/** The answer with only the `header` parts and the asked `sections` (the whole answer without `sections`). */
export function pickPlaySections(answer: Record<string, unknown>, sections: readonly string[] | undefined, header: readonly string[] = []): Record<string, unknown> {
  if (sections === undefined) return answer;
  const wanted = new Set([...header, ...sections]);
  return Object.fromEntries(Object.entries(answer).filter(([k]) => wanted.has(k)));
}

export interface DiagnosticsRequest {
  /** Only these parts of the diagnostics (all of them when absent). */
  sections?: string[];
}

/** Parse the Play diagnostics request body `{ sections? }`. */
export function parseDiagnosticsRequest(value: unknown): { ok: true; request: DiagnosticsRequest } | { ok: false; error: SessionError } {
  const shape = checkShape(value ?? {}, '', new Map([['sections', `a list of section names (${PLAY_DIAGNOSTICS_SECTIONS.join(', ')})`]]), []);
  if (!shape.ok) return { ok: false, error: shape.error };
  return sectionsField(shape.value, PLAY_DIAGNOSTICS_SECTIONS, (sections) => ({ ok: true, request: sections !== undefined ? { sections } : {} }));
}

/** The body's optional `sections` checked against `valid`, handed to `then`. */
export function sectionsField<T>(body: Record<string, unknown>, valid: readonly string[], then: (sections: string[] | undefined) => { ok: true; request: T }): { ok: true; request: T } | { ok: false; error: SessionError } {
  if (body['sections'] === undefined) return then(undefined);
  const problem = playSectionsProblem(body['sections'], valid);
  if (problem !== null) return { ok: false, error: sessionError('field_value', 'validation', problem, { path: '/sections', expected: valid.join(', ') }) };
  return then([...new Set(body['sections'] as string[])]);
}
