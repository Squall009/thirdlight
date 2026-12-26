/**
 * What a server tells of the whole game beside its objects: the players and
 * the scenes. Read as another machine's words: checked for their shape.
 */
import { MAX_TRANSITION_FADE } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

import { FADE_COLOR_RE } from '../scene-control';
import { readPlayers, type OnlinePlayer } from './messages';
import { WireError } from './wire';

/** A player, and the object they drive (its number in the table; 0: none). */
export interface PlayerNews extends OnlinePlayer {
  readonly ref: number;
}

/** A scene that is in on the server, or on its way in. Short keys: this travels at every change. */
export interface SceneNews {
  /** Its number, and which time it is in (this one counted). */
  readonly s: number;
  readonly n: number;
  /** Where it was put (absent: where it was authored). */
  readonly at?: readonly [number, number, number] | undefined;
  /** It comes in with a transition: the seconds of its fade and the colour. (What it takes the place of is not in the list any more.) */
  readonly t?: { readonly f: number; readonly c: string } | undefined;
}

export interface ScenesNews {
  readonly in: readonly SceneNews[];
  /** The kept objects whose scene is gone (their numbers). */
  readonly kept: readonly number[];
  /** The scene whose look is shown (its number; -1: none), and the entry of the scene list the run is at. */
  readonly active: number;
  readonly listed: number;
  /** The player spawn respawns use ('': the first one). */
  readonly spawn: string;
}

const bad = (what: string): never => {
  throw new WireError(what);
};
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= -1;

export function readPlayersNews(v: unknown): readonly PlayerNews[] {
  const players = readPlayers(v);
  return players.map((p, i) => {
    const ref = (v as { ref?: unknown }[])[i]!.ref;
    return { ...p, ref: Number.isSafeInteger(ref) && (ref as number) > 0 ? (ref as number) : 0 };
  });
}

export function readScenesNews(v: unknown): ScenesNews {
  if (!isPlainObject(v) || !Array.isArray(v['in']) || !Array.isArray(v['kept']) || !v['kept'].every(whole) || !whole(v['active']) || !whole(v['listed']) || typeof v['spawn'] !== 'string') return bad('scenes news is { in, kept, active, listed, spawn }');
  return { in: v['in'].map(readSceneNews), kept: v['kept'], active: v['active'], listed: v['listed'], spawn: v['spawn'] };
}

function readSceneNews(v: unknown): SceneNews {
  if (!isPlainObject(v) || !whole(v['s']) || !whole(v['n'])) return bad('a scene is { s, n, at?, t? }');
  const { at, t } = v;
  if (at !== undefined && (!Array.isArray(at) || at.length !== 3 || !at.every((x) => typeof x === 'number' && Number.isFinite(x)))) return bad('a scene is put at [x, y, z]');
  if (t !== undefined && (!isPlainObject(t) || typeof t['f'] !== 'number' || !(t['f'] >= 0 && t['f'] <= MAX_TRANSITION_FADE) || typeof t['c'] !== 'string' || !FADE_COLOR_RE.test(t['c']))) return bad('a transition is { f, c }');
  return { s: v['s'], n: v['n'], ...(at !== undefined ? { at: at as unknown as readonly [number, number, number] } : {}), ...(t !== undefined ? { t: t as unknown as NonNullable<SceneNews['t']> } : {}) };
}
