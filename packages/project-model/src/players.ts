/**
 * The players of a game, as project data (`content.players`; absent: a game
 * of one player).
 *
 * Every player has a **slot**, a number from 1 that is the same on every
 * machine of the game. A player controller names the slot that drives it
 * (its `player` field; absent: slot 1). A placed character waits outside the
 * game until its player joins (unless `unplayed` says otherwise); a player
 * whose slot has no placed character plays as a copy of the `character`
 * prefab.
 *
 * - `max`: the most players in one game, every machine counted.
 * - `local`: the most players on one machine (absent: as many as `max`, up
 *   to `MAX_LOCAL_PLAYERS`).
 * - `start`: how many are there on this machine when the game starts
 *   (absent: 1; 0: nobody until somebody joins, for a game that opens on a
 *   "press a button to join" screen).
 * - `join`: how the others come in. `press` (absent): a press of the join
 *   input on a gamepad nobody plays with; `script`: only when a script or a
 *   menu says so.
 * - `joinAction`: the input action whose press joins (absent: a gamepad's
 *   Start button).
 * - `character`: the prefab a player without a placed character plays as.
 * - `arrive`: where a player who joins appears: beside a player who is
 *   already there (`beside`, absent), or at the active player spawn (`spawn`).
 * - `unplayed`: what a placed character does while nobody plays it. `away`
 *   (absent): it is not in the game; `stay`: it stands where it is and
 *   scripts can move it (the companion the game plays until a friend joins).
 * - `screen`: how the players of one machine share its screen
 *   (player-screens.ts; absent: one picture for all of them).
 *
 * All players read the same input actions, each on their own devices, so a
 * game made for one player needs no second set of actions.
 *
 * Pure: no I/O.
 */
import type { ModelErrorV2 } from './errors';
import { canonicalPlayerScreen, resolvePlayerScreen, validatePlayerScreen, type PlayerScreen, type ResolvedPlayerScreen } from './player-screens';
import { fieldMissing, fieldType, fieldValue, ID_RE, isPlainObject, pointerSegment, unexpectedField, withFound } from './validate';

/**
 * Engine limit: players in one game, every machine counted. Each player's
 * input is part of the step's input and is checked every step, so the number
 * is bounded; 64 is a full server of a large co-op or arena game.
 */
export const MAX_PLAYERS = 64;
/**
 * Engine limit: players on one machine. A browser gives a page four gamepads
 * (`INPUT_PAD_SLOTS`), and a quarter of the screen is the smallest view a
 * player can still read.
 */
export const MAX_LOCAL_PLAYERS = 4;

/** How further players come in on a machine. */
export const PLAYER_JOIN_WAYS = ['press', 'script'] as const;
export type PlayerJoinWay = (typeof PLAYER_JOIN_WAYS)[number];
/** Where a player who joins appears. */
export const PLAYER_ARRIVE_PLACES = ['beside', 'spawn'] as const;
export type PlayerArrivePlace = (typeof PLAYER_ARRIVE_PLACES)[number];
/** What a placed character does while nobody plays it. */
export const PLAYER_UNPLAYED_WAYS = ['away', 'stay'] as const;
export type PlayerUnplayed = (typeof PLAYER_UNPLAYED_WAYS)[number];

/** `content.players` (see the module header). */
export interface PlayersConfig {
  max: number;
  local?: number;
  start?: number;
  join?: PlayerJoinWay;
  joinAction?: string;
  character?: string;
  arrive?: PlayerArrivePlace;
  unplayed?: PlayerUnplayed;
  screen?: PlayerScreen;
}

/** The players block with every absent field at its default. */
export interface ResolvedPlayers {
  readonly max: number;
  readonly local: number;
  readonly start: number;
  readonly join: PlayerJoinWay;
  /** The action whose press joins (null: a gamepad's Start button). */
  readonly joinAction: string | null;
  /** The prefab of a player without a placed character (null: such a player has no character). */
  readonly character: string | null;
  readonly arrive: PlayerArrivePlace;
  readonly unplayed: PlayerUnplayed;
  readonly screen: ResolvedPlayerScreen;
}

export const PLAYERS_FIELDS = ['max', 'local', 'start', 'join', 'joinAction', 'character', 'arrive', 'unplayed', 'screen'] as const;

const ACTION_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

const isSlotCount = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Whether a value is a player's slot (1 to `MAX_PLAYERS`). */
export function isPlayerSlot(v: unknown): v is number {
  return isSlotCount(v, 1, MAX_PLAYERS);
}

/** The most players a block allows on one machine. */
function localOf(p: { max: number; local?: number }): number {
  return Math.min(p.local ?? MAX_LOCAL_PLAYERS, p.max, MAX_LOCAL_PLAYERS);
}

/** Validate `content.players` (the prefab it names is checked against the project: `validatePlayersReferences`). */
export function validatePlayers(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) {
    errors.push(fieldType(path, v, `object { ${PLAYERS_FIELDS.join(', ')} } (max required)`));
    return;
  }
  for (const k of Object.keys(v)) if (!(PLAYERS_FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, PLAYERS_FIELDS.join(', ')));
  const max = v['max'];
  if (max === undefined) errors.push(fieldMissing(`${path}/max`, 'max'));
  else if (!isSlotCount(max, 1, MAX_PLAYERS)) errors.push(fieldValue(`${path}/max`, max, `an integer 1-${MAX_PLAYERS}`, 'the most players in one game'));
  const most = isSlotCount(max, 1, MAX_PLAYERS) ? Math.min(max, MAX_LOCAL_PLAYERS) : MAX_LOCAL_PLAYERS;
  const local = v['local'];
  if (local !== undefined && !isSlotCount(local, 1, most)) errors.push(fieldValue(`${path}/local`, local, `an integer 1-${most}`, `the most players on one machine (at most ${MAX_LOCAL_PLAYERS}, and no more than max)`));
  const there = isSlotCount(local, 1, most) ? local : most;
  const start = v['start'];
  if (start !== undefined && !isSlotCount(start, 0, there)) errors.push(fieldValue(`${path}/start`, start, `an integer 0-${there}`, 'the players on this machine when the game starts (no more than local)'));
  const join = v['join'];
  if (join !== undefined && !(PLAYER_JOIN_WAYS as readonly unknown[]).includes(join)) errors.push(fieldValue(`${path}/join`, join, PLAYER_JOIN_WAYS.join(' | '), 'how further players come in'));
  const joinAction = v['joinAction'];
  if (joinAction !== undefined && (typeof joinAction !== 'string' || !ACTION_RE.test(joinAction))) errors.push(fieldValue(`${path}/joinAction`, joinAction, 'an input action name (a letter or _, then up to 31 letters, digits or _)', 'joinAction names the input action whose press joins'));
  const character = v['character'];
  if (character !== undefined && (typeof character !== 'string' || !ID_RE.test(character))) errors.push(fieldValue(`${path}/character`, character, 'a prefabId', 'character names the prefab a joining player plays as'));
  const arrive = v['arrive'];
  if (arrive !== undefined && !(PLAYER_ARRIVE_PLACES as readonly unknown[]).includes(arrive)) errors.push(fieldValue(`${path}/arrive`, arrive, PLAYER_ARRIVE_PLACES.join(' | '), 'where a joining player appears'));
  const unplayed = v['unplayed'];
  if (unplayed !== undefined && !(PLAYER_UNPLAYED_WAYS as readonly unknown[]).includes(unplayed)) errors.push(fieldValue(`${path}/unplayed`, unplayed, PLAYER_UNPLAYED_WAYS.join(' | '), 'what a placed character does while nobody plays it'));
  if (v['screen'] !== undefined) validatePlayerScreen(v['screen'], `${path}/screen`, errors);
}

/** The prefab `content.players` names exists and is a player (its root has a controller). */
export function validatePlayersReferences(content: Record<string, unknown>, errors: ModelErrorV2[]): void {
  const players = content['players'];
  if (!isPlainObject(players) || typeof players['character'] !== 'string') return;
  const id = players['character'];
  const prefabs = Array.isArray(content['prefabs']) ? (content['prefabs'] as unknown[]) : [];
  const def = prefabs.find((p) => isPlainObject(p) && p['prefabId'] === id) as { entities?: { components?: Record<string, unknown> }[] } | undefined;
  if (def === undefined) errors.push(withFound({ code: 'reference_missing', path: '/players/character', message: `no prefab "${id}" in this project`, expected: 'a prefabId' } as ModelErrorV2, id));
  else if (def.entities?.[0]?.components?.['controller'] === undefined) errors.push(withFound({ code: 'reference_missing', path: '/players/character', message: `prefab "${id}" is no player: its root has no player controller`, expected: 'a prefab whose root has a player controller' } as ModelErrorV2, id));
}

/** The canonical block, rebuilt field by field. */
export function canonicalPlayers(p: PlayersConfig): PlayersConfig {
  const out: Record<string, unknown> = {};
  for (const k of PLAYERS_FIELDS) if (p[k] !== undefined) out[k] = k === 'screen' ? canonicalPlayerScreen(p.screen!) : p[k];
  return out as unknown as PlayersConfig;
}

/** A block with every absent field at its default. */
export function resolvePlayers(p: PlayersConfig): ResolvedPlayers {
  const local = localOf(p);
  return Object.freeze({
    max: p.max,
    local,
    start: Math.min(p.start ?? 1, local),
    join: p.join ?? 'press',
    joinAction: p.joinAction ?? null,
    character: p.character ?? null,
    arrive: p.arrive ?? 'beside',
    unplayed: p.unplayed ?? 'away',
    screen: resolvePlayerScreen(p.screen),
  });
}

/** The slot of the player who drives a controller (absent: the first). */
export function controllerPlayerOf(controller: unknown): number {
  const v = isPlainObject(controller) ? controller['player'] : undefined;
  return isPlayerSlot(v) ? v : 1;
}
