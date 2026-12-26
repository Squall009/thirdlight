/**
 * What the machines of an online game say to each other beside the news of
 * its objects: who somebody is, that they are in or refused, the time, a new
 * run, the end. One byte says what a message is; these are JSON after it (the
 * news is not), so a field can come later without breaking the rest.
 */
import { isPlayerSlot, MAX_LOCAL_PLAYERS } from '@thirdlight/project-model';
import { isPlainObject, sha256HexOfText } from '@thirdlight/shared';

import { WireError, WireReader, WireWriter } from './wire';

/** Both sides have to speak the same one. */
export const ONLINE_PROTOCOL = 1;
/** Where a server takes players' connections, beside whatever else its address answers. */
export const ONLINE_PATH = '/play';
/** A player's name, at its longest (characters). */
export const PLAYER_NAME_MAX = 32;
/** The longest message a player's machine may send that is not yet let in (bytes). */
export const HELLO_MAX_BYTES = 4096;

export const MSG = Object.freeze({ hello: 1, welcome: 2, refused: 3, ready: 4, news: 5, ping: 6, pong: 7, run: 8, bye: 9, say: 10 });
/** The longest words a server says to everybody (characters). */
export const SAY_MAX = 256;

/** A player's machine introduces itself. */
export interface Hello {
  readonly protocol: number;
  /** What the game is made of: both sides must have the same. */
  readonly build: string;
  /** The machine's own stable id: the same player gets their place back with it. */
  readonly id: string;
  readonly names: readonly string[];
  readonly password: string;
  /** Its clock now (ms): the welcome tells how long the way took. */
  readonly at: number;
}

/** Why somebody is not let in, or is out. */
export type RefusalCode = 'protocol' | 'build' | 'password' | 'full' | 'banned' | 'kicked' | 'closed' | 'elsewhere' | 'invalid' | 'slow';

export interface Refusal {
  readonly code: RefusalCode;
  readonly message: string;
}

/** A player in the game, on whatever machine. */
export interface OnlinePlayer {
  readonly slot: number;
  readonly name: string;
  /** The same for the same player every time (`publicId`: never what their machine says of itself). */
  readonly id: string;
  readonly machine: number;
}

/** The server lets a machine in. */
export interface Welcome {
  readonly machine: number;
  readonly players: readonly OnlinePlayer[];
  /** The server's name and its message for whoever joins. */
  readonly name: string;
  readonly message: string;
  /** The game's options as this server has them. */
  readonly options: Readonly<Record<string, unknown>>;
  /** Times a second news goes out. */
  readonly sendHz: number;
  /** The run it joins (see `Ready`) and the scenes to load for it. */
  readonly run: number;
  readonly scenes: unknown;
  /** The first spawn number this machine may use. */
  readonly serial: number;
  /** The hello's `at`, when it came and when this left, on the server's clock (ms). */
  readonly at: number;
  readonly came: number;
  readonly left: number;
}

/** A machine has these scenes of the run loaded (a scene's number, and which time it was loaded). */
export interface Ready {
  readonly run: number;
  readonly scenes: readonly (readonly [number, number])[];
}

/** The time a machine asks for, and the way there and back as it measured it last (ms; null: not yet). */
export interface Ping {
  readonly at: number;
  readonly rtt: number | null;
}

export interface Pong {
  readonly at: number;
  readonly came: number;
  readonly left: number;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A name as others see it: no control characters, no doubled spaces, not too long. */
export function cleanName(v: string): string {
  return [...v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, PLAYER_NAME_MAX).join('').trim();
}

export function encodeMessage(kind: number, body: unknown): Uint8Array {
  const w = new WireWriter(256);
  w.u8(kind);
  w.json(body);
  return w.take();
}

const bad = (what: string): never => {
  throw new WireError(what);
};

export function readHello(r: WireReader): Hello {
  const v = r.json();
  if (!isPlainObject(v)) return bad('a hello is an object');
  const names = v['names'];
  if (!Array.isArray(names) || names.length < 1 || names.length > MAX_LOCAL_PLAYERS || !names.every((n) => typeof n === 'string')) return bad(`a hello names 1 to ${MAX_LOCAL_PLAYERS} players`);
  if (!finite(v['protocol']) || typeof v['build'] !== 'string' || typeof v['id'] !== 'string' || !ID_RE.test(v['id']) || typeof v['password'] !== 'string' || !finite(v['at'])) return bad('a hello lacks something');
  return { protocol: v['protocol'], build: v['build'], id: v['id'], names: (names as string[]).map(cleanName), password: v['password'], at: v['at'] };
}

export function readReady(r: WireReader): Ready {
  const v = r.json();
  const scenes = isPlainObject(v) ? v['scenes'] : undefined;
  if (!isPlainObject(v) || !Number.isSafeInteger(v['run']) || !Array.isArray(scenes) || !scenes.every((s) => Array.isArray(s) && s.length === 2 && s.every((n) => Number.isSafeInteger(n) && (n as number) >= 0))) return bad('a ready is { run, scenes }');
  return { run: v['run'] as number, scenes: scenes as [number, number][] };
}

/** What a server says is taken at its word but for its shape: a player chose to trust it. */
export function readWelcome(r: WireReader): Welcome {
  const v = r.json();
  if (!isPlainObject(v) || !Number.isSafeInteger(v['machine']) || !Array.isArray(v['players']) || !finite(v['sendHz']) || !Number.isSafeInteger(v['run']) || !Number.isSafeInteger(v['serial']) || !finite(v['at']) || !finite(v['came']) || !finite(v['left'])) return bad('a welcome lacks something');
  return {
    machine: v['machine'] as number,
    players: readPlayers(v['players']),
    name: textOf(v['name']),
    message: textOf(v['message']),
    options: isPlainObject(v['options']) ? v['options'] : {},
    sendHz: Math.max(1, Math.min(120, v['sendHz'])),
    run: v['run'] as number,
    scenes: v['scenes'],
    serial: v['serial'] as number,
    at: v['at'],
    came: v['came'],
    left: v['left'],
  };
}

export function readPlayers(v: unknown): OnlinePlayer[] {
  if (!Array.isArray(v)) return bad('players are a list');
  return v.map((p: unknown) => {
    if (!isPlainObject(p) || !isPlayerSlot(p['slot']) || typeof p['name'] !== 'string' || typeof p['id'] !== 'string' || !Number.isSafeInteger(p['machine'])) return bad('a player is { slot, name, id, machine }');
    return Object.freeze({ slot: p['slot'], name: cleanName(p['name']), id: p['id'], machine: p['machine'] as number });
  });
}

export function readRefusal(r: WireReader): Refusal {
  const v = r.json();
  return isPlainObject(v) ? { code: textOf(v['code']) as RefusalCode, message: textOf(v['message']) } : { code: 'closed', message: '' };
}

/** What others know a player by: their machine's own id gives their place back to whoever has it, so it is told to nobody. */
export function publicId(own: string): string {
  return sha256HexOfText(own).slice(0, 24);
}

export function readPing(r: WireReader): Ping {
  const v = r.json();
  if (!isPlainObject(v) || !finite(v['at'])) return bad('a ping is { at, rtt }');
  return { at: v['at'], rtt: finite(v['rtt']) ? Math.max(0, v['rtt']) : null };
}

/** What a server says to everybody. */
export function readSay(r: WireReader): string {
  const v = r.json();
  return isPlainObject(v) ? textOf(v['text']).slice(0, SAY_MAX) : '';
}

export function readTimes(r: WireReader): Pong {
  const v = r.json();
  if (!isPlainObject(v) || !finite(v['at'])) return bad('a pong is { at, came, left }');
  return { at: v['at'], came: finite(v['came']) ? v['came'] : 0, left: finite(v['left']) ? v['left'] : 0 };
}

const textOf = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 1000) : '');
